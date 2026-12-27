// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { MessageTokenUsage } from "../../../shared/llm/usage.ts";
import type { RequestContext } from "../llm/context.ts";
import { collectStreamingText } from "../llm/outer.ts";
import { requestChatDataMain } from "../llm/request.ts";
import { createTransport } from "../llm/transport.ts";
import { LuaRunEndedError } from "../lua/runEnded.ts";
import { contextAssembly } from "./assembleHarness.ts";
import {
    type CannedResponse,
    chat,
    createAdapterRuns,
    json,
    prompt,
    ROLL_DICE,
    sse,
} from "./llmProviderAdaptersHarness.ts";
import { jobSpec, makeRecords } from "./llmRequestsHarness.ts";

// Focused OpenAI Chat adapter contract tests: structured permanent vs retryable failure
// classification across initial and tool-follow-up paths, multi-block tool text serialization,
// GPT-5 sampling normalization, DeepSeek V4 root reasoning effort, OpenRouter cache_control
// translation, streaming usage capture, tool-loop cancellation, and tool-call pairing.

const ids = { next: 0 };
const { run } = createAdapterRuns(ids);

beforeEach(() => {
    ids.next = 0;
});

afterEach(() => {
    vi.useRealTimers();
});

/** The shared run answers every tool call and reports no usage; this one takes the tool and collects the usage. */
function chatRequest(options: {
    useStreaming: boolean;
    upstream: (index: number) => CannedResponse;
    call?: RequestContext["tools"]["call"];
    signal?: AbortSignal;
}) {
    const { useStreaming, upstream, signal = new AbortController().signal } = options;
    const { spec, alerts } = jobSpec(makeRecords());
    const bodies: { messages: any[] }[] = [];
    const usage: MessageTokenUsage[] = [];
    const ctx: RequestContext = {
        db: { ...spec.loaded.db, useStreaming, requestRetrys: 0 },
        signal,
        tools: {
            call: options.call ?? (async () => [{ type: "text", text: "4" }]),
            encode: async () => "",
            decode: async () => undefined,
        },
        transport: createTransport({
            signal,
            log() {},
            fetchImpl: async (_input, init) => {
                const body = init?.body;
                bodies.push(JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array)));
                const answer = upstream(bodies.length - 1);
                return new Response(answer.body, answer);
            },
        }),
        reportUsage: (entry) => usage.push(entry),
        selectedCharacterName: "Cara",
        speakerName: null,
        userName: "Uma",
        alertError: (message) => spec.alertError(String(message)),
        redactText: (text) => text,
        tokenizeNum: async () => [],
        strongBan: async (_text, bias) => bias,
        parseCbs: async (text) => text,
        inlays: spec.inlays,
        intercept: async (body) => body,
        supportsInlayImage: () => false,
        getModelInfo: (id) => resolveModelInfo(id),
        vertexAccessToken: async () => "",
        registerClaudeObserver() {},
    };
    const finished = (async () => {
        const response = await requestChatDataMain({ ...prompt(), useStreaming, tools: [ROLL_DICE] }, "model", ctx);
        if (response.type === "streaming") return collectStreamingText(response.result);
        expect(response.type).toBe("success");
        return response.result;
    })();
    return { bodies, usage, alerts, finished };
}

/** One provider answer that asks for `calls`, in the requested transport. */
const toolRound = (useStreaming: boolean, calls: Record<string, unknown>[]) =>
    useStreaming
        ? sse([{ choices: [{ delta: { tool_calls: calls.map((call, index) => ({ index, ...call })) } }] }, "[DONE]"])
        : chat("", { tool_calls: calls });
const textRound = (useStreaming: boolean, text: string) =>
    useStreaming ? sse([{ choices: [{ delta: { content: text } }] }, "[DONE]"]) : chat(text);

describe("OpenAI Chat permanent vs retryable failure classification", () => {
    const cases = [
        {
            name: "HTTP 401 authentication error",
            status: 401,
            payload: { error: { message: "bad key", type: "authentication_error" } },
            permanent: true,
        },
        {
            name: "HTTP 400 invalid request",
            status: 400,
            payload: { error: { message: "bad parameter", code: "invalid_request_error" } },
            permanent: true,
        },
        {
            name: "HTTP 429 exhausted quota overrides retryable 429",
            status: 429,
            payload: { error: { message: "quota reached", code: "insufficient_quota" } },
            permanent: true,
        },
        {
            name: "HTTP 429 transient rate limit stays retryable",
            status: 429,
            payload: { error: { message: "slow down", code: "rate_limit_exceeded" } },
            permanent: false,
        },
        {
            name: "HTTP 503 service unavailable stays retryable",
            status: 503,
            payload: { error: { message: "overloaded" } },
            permanent: false,
        },
    ];

    it.each(cases)(
        "classifies initial buffered and streaming handshakes for $name",
        async ({ status, payload, permanent }) => {
            for (const useStreaming of [false, true]) {
                const recorded = await run({
                    settings: { providers: { requestRetrys: 0, useStreaming } },
                    arg: { ...prompt(), useStreaming },
                    upstream: () => json(payload, status),
                });
                expect(recorded.calls).toHaveLength(1);
                expect(recorded.result).toMatchObject({ type: "fail" });
                expect((recorded.result as { noRetry?: boolean }).noRetry).toBe(permanent ? true : undefined);
            }
        },
    );

    it("propagates buffered tool follow-up permanent failures instead of converting them to success", async () => {
        const call = { id: "call_1", type: "function", function: { name: "rollDice", arguments: '{"sides":6}' } };
        const recorded = await run({
            settings: { providers: { requestRetrys: 2 } },
            arg: { ...prompt(), rememberToolUsage: true },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: (req) => {
                const body = req.body as { messages: Array<{ role: string }> };
                if (body.messages.some((m) => m.role === "tool")) {
                    return json({ error: { message: "invalid context", code: "context_length_exceeded" } }, 400);
                }
                return chat("Rolling...", { tool_calls: [call] });
            },
        });

        expect(recorded.calls).toHaveLength(2);
        expect(recorded.result).toEqual({
            type: "fail",
            result: "Error: error in request:invalid context",
            noRetry: true,
        });
        expect(recorded.alerts).toEqual([]);
    });
});

describe.each([
    { label: "Chat", format: LLMFormat.OpenAICompatible },
    { label: "Responses", format: LLMFormat.OpenAIResponseAPI },
])("OpenAI $label remembered tool arguments", ({ format }) => {
    it.each([
        { stored: { sides: 6 }, expected: '{"sides":6}' },
        { stored: '{ "sides": 6 }', expected: '{ "sides": 6 }' },
        { stored: "", expected: "{}" },
    ])("sends $stored as one JSON string and pairs the result", async ({ stored, expected }) => {
        const { calls, toolCalls } = await run({
            settings: { preset: { customAPIFormat: format } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "roll" },
                    { role: "assistant", content: "<tool_call>old</tool_call>" },
                    { role: "user", content: "continue" },
                ],
            },
            known: {
                old: { call: { name: "rollDice", id: "old", arg: stored }, response: [{ type: "text", text: "4" }] },
            },
            tools: [ROLL_DICE],
            upstream: () =>
                format === LLMFormat.OpenAICompatible ? chat("done") : json({ status: "completed", output: [] }),
        });
        expect(toolCalls).toEqual([]);
        expect(calls).toHaveLength(1);
        if (format === LLMFormat.OpenAICompatible) {
            expect(calls[0].body).toHaveProperty("messages.1.tool_calls.0.function.arguments", expected);
            expect(calls[0].body).toHaveProperty("messages.2", { role: "tool", content: "4", tool_call_id: "old" });
        } else {
            expect(calls[0].body).toHaveProperty("input.1.arguments", expected);
            expect(calls[0].body).toHaveProperty("input.2", {
                type: "function_call_output",
                call_id: "old",
                output: "4",
            });
        }
    });
});

describe("OpenAI Chat literal markers and empty arguments", () => {
    it("preserves system and user tags, images and tag-only messages even when a marker is known", async () => {
        const system = "Examples use <tool_call> and other tags.";
        const literal = "<tool_call>old</tool_call>";
        const example = "See <tool_call>literal</tool_call> for details.";
        const image = "data:image/png;base64,AAAA";
        const { calls } = await run({
            settings: { preset: { aiModel: "gpt41" } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "system", content: system },
                    { role: "user", content: literal },
                    { role: "user", content: example, multimodals: [{ type: "image", base64: image }] },
                ],
            },
            known: { old: { call: { name: "rollDice", id: "old", arg: {} }, response: [{ type: "text", text: "4" }] } },
            upstream: () => chat("done"),
        });
        expect(calls[0].body).toHaveProperty("messages", [
            { role: "system", content: system },
            { role: "user", content: literal },
            {
                role: "user",
                content: [
                    { type: "image_url", image_url: { url: image, detail: "low" } },
                    { type: "text", text: example },
                ],
            },
        ]);
    });

    it.each([false, true])(
        "answers an empty-argument tool call before the follow-up (streaming=%s)",
        async (useStreaming) => {
            const tool = { name: "clock", description: "time", inputSchema: { type: "object", properties: {} } };
            const call = { id: "clock-1", type: "function", function: { name: tool.name, arguments: "" } };
            let sends = 0;
            const { calls, toolCalls, records } = await run({
                settings: { providers: { useStreaming } },
                arg: { ...prompt(), useStreaming, rememberToolUsage: true },
                tools: [tool],
                toolAnswer: [{ type: "text", text: "noon" }],
                upstream: () => {
                    if (++sends === 1)
                        return useStreaming
                            ? sse([{ choices: [{ delta: { tool_calls: [{ index: 0, ...call }] } }] }, "[DONE]"])
                            : chat("", { tool_calls: [call] });
                    return useStreaming ? sse([{ choices: [{ delta: { content: "done" } }] }, "[DONE]"]) : chat("done");
                },
            });
            expect(toolCalls).toEqual([{ name: "clock", args: {} }]);
            expect(calls).toHaveLength(2);
            const messages = (calls[1].body as { messages: unknown[] }).messages;
            expect(messages.at(-2)).toMatchObject({
                role: "assistant",
                tool_calls: [{ id: "clock-1", function: { arguments: "{}" } }],
            });
            expect(messages.at(-1)).toEqual({ role: "tool", tool_call_id: "clock-1", content: "noon" });
            expect(records).toMatchObject([{ call: { arg: "{}" } }]);
        },
    );
});

describe.each([
    { mode: "buffered", useStreaming: false },
    { mode: "streaming", useStreaming: true },
])("OpenAI Chat tool loop ($mode)", ({ useStreaming }) => {
    const roll = (id: string | undefined, sides: number) => ({
        ...(id ? { id } : {}),
        type: "function",
        function: { name: "rollDice", arguments: JSON.stringify({ sides }) },
    });

    it.each([
        { failure: "an aborted request", round: 1 },
        { failure: "an aborted request", round: 2 },
        { failure: "an ended Lua run", round: 1 },
        { failure: "an ended Lua run", round: 2 },
    ])("stops on $failure in tool round $round", async ({ failure, round }) => {
        const controller = new AbortController();
        // A job aborts with its own reason, which need not be named AbortError.
        const error = failure === "an ended Lua run" ? new LuaRunEndedError() : new Error("The job ended");
        let runs = 0;
        const { bodies, alerts, finished } = chatRequest({
            useStreaming,
            signal: controller.signal,
            upstream: (index) =>
                index < round ? toolRound(useStreaming, [roll(`call-${index}`, 6)]) : textRound(useStreaming, "done"),
            call: async () => {
                if (++runs < round) return [{ type: "text", text: "4" }];
                if (failure === "an aborted request") controller.abort(error);
                throw error;
            },
        });
        await expect(finished).rejects.toBe(error);
        expect(runs).toBe(round);
        expect(bodies).toHaveLength(round);
        expect(alerts).toEqual([]);
    });

    it("answers the model with a tool's own error", async () => {
        const { bodies, finished } = chatRequest({
            useStreaming,
            upstream: (index) =>
                index === 0 ? toolRound(useStreaming, [roll("call-1", 6)]) : textRound(useStreaming, "done"),
            call: async () => {
                throw new Error("dice jammed");
            },
        });
        expect(await finished).toContain("done");
        expect(bodies).toHaveLength(2);
        expect(bodies[1].messages.at(-1)).toEqual({
            role: "tool",
            tool_call_id: "call-1",
            content: expect.stringContaining("dice jammed"),
        });
    });

    it("answers every call under one id, also calls without an id and malformed ones", async () => {
        const malformed = "Tool call failed: malformed tool call payload";
        const requested = [
            { call: roll(undefined, 6), content: "4" },
            { call: { id: "nameless", type: "function", function: { arguments: "{}" } }, content: malformed },
            { call: roll("provided", 8), content: "4" },
            { call: roll(undefined, 20), content: "4" },
            // A streamed call without arguments is a parameterless call.
            ...(useStreaming
                ? []
                : [{ call: { id: "argless", type: "function", function: { name: "rollDice" } }, content: malformed }]),
        ];
        let sends = 0;
        const { calls, toolCalls } = await run({
            settings: { providers: { useStreaming } },
            arg: { ...prompt(), useStreaming },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: () =>
                ++sends === 1
                    ? toolRound(
                          useStreaming,
                          requested.map(({ call }) => call),
                      )
                    : textRound(useStreaming, "done"),
        });
        expect(toolCalls).toEqual([6, 8, 20].map((sides) => ({ name: "rollDice", args: { sides } })));
        expect(calls).toHaveLength(2);
        const { messages } = calls[1].body as { messages: any[] };
        const assistant = messages.findIndex((message) => message.tool_calls);
        const ids: string[] = messages[assistant].tool_calls.map((call: { id: string }) => call.id);
        expect(ids).toEqual(requested.map(({ call }) => ("id" in call ? call.id : expect.stringMatching(/./))));
        expect(new Set(ids).size).toBe(requested.length);
        expect(messages.slice(assistant + 1)).toEqual(
            requested.map(({ content }, index) => ({ role: "tool", tool_call_id: ids[index], content })),
        );
    });
});

describe.each([
    { label: "Chat", format: LLMFormat.OpenAICompatible },
    { label: "Responses", format: LLMFormat.OpenAIResponseAPI },
])("OpenAI $label unsupported media", ({ format }) => {
    const endRule = (role: "user" | "bot" | "system") => ({
        id: "language",
        enabled: true,
        modes: ["model"],
        position: "end",
        prompt: { type: "plain", type2: "normal", role, text: "Answer in Korean." },
    });
    const audio = { type: "audio" as const, base64: "data:audio/mpeg;base64,BBBB" };

    const okUpstream = () =>
        format === LLMFormat.OpenAICompatible ? chat("ok") : json({ status: "completed", output_text: "ok" });

    it.each([
        { label: "audio alone", text: "", later: false, refuse: true },
        { label: "captioned audio", text: "Describe this", later: false, refuse: false },
        { label: "a later reply", text: "", later: true, refuse: false },
    ])("checks $label before Send Chat as System and an end rule", async ({ text, later, refuse }) => {
        const preset = {
            aiModel: "reverse_proxy",
            customAPIFormat: format,
            enableCustomFlags: true,
            customFlags: [LLMFlags.hasImageInput],
        };
        const { formated } = await contextAssembly({
            db: preset,
            maxContext: 4096,
            messages: [
                { chatId: "u", data: text + "{{inlay::audio}}" },
                ...(later ? [{ chatId: "a", data: "Done.", role: "char" as const }] : []),
            ],
            readInlay: async () => ({ type: audio.type, data: audio.base64 }),
            promptSettings: { sendChatAsSystem: true },
        }).run();
        const { calls, result } = await run({
            settings: { preset, providers: { requestInterceptions: [endRule("user")] } },
            arg: { ...prompt(), formated },
            upstream: okUpstream,
        });
        expect(calls).toHaveLength(refuse ? 0 : 1);
        expect(result).toMatchObject(
            refuse
                ? { type: "fail", result: expect.stringContaining("audio"), noRetry: true }
                : { type: "success", result: "ok" },
        );
    });

    it.each([
        { label: "a user end rule", content: "", endRole: "user" as const },
        { label: "a bot end rule", content: "", endRole: "bot" as const },
        { label: "a merged system end rule", content: "", endRole: "system" as const, mergeSystem: true },
        { label: "whitespace text and a trailing system message", content: " ", trailingSystem: true },
    ])(
        "refuses an unsupported audio-only turn with $label",
        async ({ content, endRole, mergeSystem, trailingSystem }) => {
            const { calls, result } = await run({
                settings: {
                    preset: {
                        customAPIFormat: format,
                        ...(mergeSystem
                            ? { enableCustomFlags: true, customFlags: [LLMFlags.requiresAlternateRole] }
                            : {}),
                    },
                    ...(endRole ? { providers: { requestInterceptions: [endRule(endRole)] } } : {}),
                },
                arg: {
                    ...prompt(),
                    formated: [
                        { role: "user", content: "What day is it?" },
                        { role: "assistant", content: "Friday." },
                        { role: "user", content, multimodals: [audio] },
                        ...(trailingSystem ? [{ role: "system" as const, content: "Be brief." }] : []),
                    ],
                },
                upstream: () => chat("unexpected"),
            });
            expect(calls).toHaveLength(0);
            expect(result).toMatchObject({ type: "fail", result: expect.stringContaining("audio"), noRetry: true });
        },
    );

    it("keeps supported media and the end rule after an earlier audio-only turn", async () => {
        const isChat = format === LLMFormat.OpenAICompatible;
        const attachment = isChat
            ? { type: "image" as const, base64: "data:image/png;base64,AAAA" }
            : { type: "audio" as const, base64: "data:application/pdf;base64,AAAA" };
        const { calls } = await run({
            settings: { preset: { customAPIFormat: format }, providers: { requestInterceptions: [endRule("user")] } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "", multimodals: [audio] },
                    { role: "user", content: "", multimodals: [audio, attachment] },
                ],
            },
            upstream: () => (isChat ? chat("done") : json({ status: "completed", output: [] })),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty(
            isChat ? "messages.0.content.0.image_url.url" : "input.0.content.0.file_data",
            attachment.base64,
        );
        expect(calls[0].body).toHaveProperty(
            isChat ? "messages.1.content" : "input.1.content.0.text",
            "Answer in Korean.",
        );
    });

    it("keeps text and images without serializing audio, video or thought signatures", async () => {
        const image = "data:image/png;base64,AAAA";
        const video = { type: "video" as const, base64: "data:video/mp4;base64,CCCC" };
        const { calls } = await run({
            settings: { preset: { customAPIFormat: format } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "audio only", multimodals: [audio] },
                    { role: "user", content: "", multimodals: [video] },
                    {
                        role: "user",
                        content: "image",
                        multimodals: [
                            video,
                            { type: "image", base64: image },
                            audio,
                            { type: "signature", base64: "private" },
                        ],
                    },
                ],
            },
            upstream: () =>
                format === LLMFormat.OpenAICompatible ? chat("done") : json({ status: "completed", output: [] }),
        });
        expect(calls).toHaveLength(1);
        if (format === LLMFormat.OpenAICompatible) {
            expect(calls[0].body).toHaveProperty("messages", [
                { role: "user", content: "audio only" },
                {
                    role: "user",
                    content: [
                        { type: "image_url", image_url: { url: image, detail: "low" } },
                        { type: "text", text: "image" },
                    ],
                },
            ]);
        } else {
            expect(calls[0].body).toHaveProperty("input", [
                { role: "user", content: [{ type: "input_text", text: "audio only" }] },
                {
                    role: "user",
                    content: [
                        { type: "input_text", text: "image" },
                        { type: "input_image", image_url: image, detail: "low" },
                    ],
                },
            ]);
        }
    });

    it.each([
        { file: "an address", base64: "https://files.example/cat.png?text=secret" },
        { file: "an address that only a URL parser reads", base64: "\u0001h\nttps://files.example/cat.png" },
        { file: "an object with an address", base64: { url: "https://files.example/cat.png" } },
    ])("leaves out a picture that is $file and keeps those that are data", async ({ base64 }) => {
        const pictures = ["data:image/png;base64,AAAA", "//uQxAAAAAAA"];
        const { calls } = await run({
            settings: { preset: { customAPIFormat: format } },
            arg: {
                ...prompt(),
                formated: [
                    {
                        role: "user",
                        content: "look",
                        multimodals: [base64 as string, ...pictures].map((data) => ({ type: "image", base64: data })),
                    },
                ],
            },
            upstream: () =>
                format === LLMFormat.OpenAICompatible ? chat("done") : json({ status: "completed", output: [] }),
        });
        expect(calls).toHaveLength(1);
        if (format === LLMFormat.OpenAICompatible) {
            expect(calls[0].body).toHaveProperty("messages.0.content", [
                ...pictures.map((url) => ({ type: "image_url", image_url: { url, detail: "low" } })),
                { type: "text", text: "look" },
            ]);
        } else {
            expect(calls[0].body).toHaveProperty("input.0.content", [
                { type: "input_text", text: "look" },
                ...pictures.map((image_url) => ({ type: "input_image", image_url, detail: "low" })),
            ]);
        }
    });
});

describe("OpenAI Chat multi-block tool text serialization", () => {
    it.each([false, true])(
        "joins all text tool blocks with newlines and preserves remembered blocks (streaming=%s)",
        async (useStreaming) => {
            const call = {
                id: "call_multi",
                type: "function",
                function: { name: "rollDice", arguments: '{"sides":6}' },
            };
            const recorded = await run({
                settings: { providers: { useStreaming } },
                arg: { ...prompt(), useStreaming, rememberToolUsage: true },
                tools: [ROLL_DICE],
                toolAnswer: [
                    { type: "text", text: "first" },
                    { type: "image", data: "base64img", mimeType: "image/png" },
                    { type: "text", text: "second" },
                ] as unknown as { type: "text"; text: string }[],
                upstream: (req) => {
                    const body = req.body as { messages: Array<{ role: string }> };
                    const isFollowUp = body.messages.some((m) => m.role === "tool");
                    if (!isFollowUp) {
                        return useStreaming
                            ? sse([{ choices: [{ delta: { tool_calls: [{ index: 0, ...call }] } }] }, "[DONE]"])
                            : chat("", { tool_calls: [call] });
                    }
                    return useStreaming ? sse([{ choices: [{ delta: { content: "done" } }] }, "[DONE]"]) : chat("done");
                },
            });

            expect(recorded.calls).toHaveLength(2);
            const followUpBody = recorded.calls[1].body as {
                messages: Array<{ role: string; content: string; tool_call_id?: string }>;
            };
            const toolMsg = followUpBody.messages.find((m) => m.role === "tool");
            expect(toolMsg).toEqual({
                role: "tool",
                content: "first\nsecond",
                tool_call_id: "call_multi",
            });
            expect(recorded.records).toEqual([
                {
                    call: { id: "call_multi", name: "rollDice", arg: '{"sides":6}' },
                    response: [
                        { type: "text", text: "first" },
                        { type: "text", text: "second" },
                    ],
                },
            ]);
        },
    );
});

describe("GPT-5 Chat sampling normalization", () => {
    it("strips temperature, top_p, and logprobs whenever reasoning is active, including minimal", async () => {
        const cases = [
            { model: "gpt-5", reasoningEffort: 2, expectedEffort: "high", keepsSampling: false },
            { model: "gpt-5", reasoningEffort: -1, expectedEffort: "minimal", keepsSampling: false },
            { model: "gpt-5.2", reasoningEffort: 2, expectedEffort: "high", keepsSampling: false },
            { model: "gpt-5.2", reasoningEffort: -1, expectedEffort: "none", keepsSampling: true },
            { model: "gpt-5.4-pro", reasoningEffort: -1, expectedEffort: "medium", keepsSampling: false },
            { model: "gpt-5-chat-latest", reasoningEffort: 2, expectedEffort: undefined, keepsSampling: true },
        ] as const;

        for (const { model, reasoningEffort, expectedEffort, keepsSampling } of cases) {
            const recorded = await run({
                settings: {
                    preset: {
                        aiModel: model,
                        reasonEffort: reasoningEffort,
                        temperature: 75,
                        top_p: 0.85,
                    },
                    providers: {
                        applyAdditionalParamsToAll: true,
                        additionalParams: [
                            ["logprobs", "true"],
                            ["top_logprobs", "2"],
                        ],
                    },
                },
                arg: prompt(),
                upstream: () => chat("ok"),
            });

            const sent = recorded.calls[0].body as Record<string, unknown>;
            expect(sent.reasoning_effort, `${model} effort=${reasoningEffort}`).toBe(expectedEffort);
            if (keepsSampling) {
                expect(sent.temperature).toBe(0.75);
                expect(sent.top_p).toBe(0.85);
                expect(sent.logprobs).toBe(true);
                expect(sent.top_logprobs).toBe(2);
            } else {
                expect(sent.temperature).toBeUndefined();
                expect(sent.top_p).toBeUndefined();
                expect(sent.logprobs).toBeUndefined();
                expect(sent.top_logprobs).toBeUndefined();
            }
        }
    });

    it("resolves GPT-5 wire model on proxies while preserving deliberate proxy parameter overrides", async () => {
        const strippedProxy = await run({
            settings: {
                preset: {
                    aiModel: "reverse_proxy",
                    customProxyRequestModel: "openai/gpt-5",
                    temperature: 70,
                    top_p: 0.9,
                },
            },
            arg: prompt(),
            upstream: () => chat("ok"),
        });
        const strippedBody = strippedProxy.calls[0].body as Record<string, unknown>;
        expect(strippedBody.temperature).toBeUndefined();
        expect(strippedBody.top_p).toBeUndefined();

        const overriddenProxy = await run({
            settings: {
                preset: {
                    aiModel: "reverse_proxy",
                    customProxyRequestModel: "gpt-5",
                    temperature: 70,
                    top_p: 0.9,
                },
                providers: {
                    additionalParams: [
                        ["temperature", "0.4"],
                        ["top_p", "0.6"],
                        ["logprobs", "true"],
                    ],
                },
            },
            arg: prompt(),
            upstream: () => chat("ok"),
        });
        const overriddenBody = overriddenProxy.calls[0].body as Record<string, unknown>;
        expect(overriddenBody.temperature).toBe(0.4);
        expect(overriddenBody.top_p).toBe(0.6);
        expect(overriddenBody.logprobs).toBe(true);
    });
});

describe("DeepSeek V4 thinking and root reasoning_effort", () => {
    it("emits root reasoning_effort with sampling suppressed when enabled and omits stale effort when disabled", async () => {
        const enabled = await run({
            settings: {
                preset: {
                    aiModel: "deepseek-v4-pro",
                    deepseekThinkingType: "enabled",
                    deepseekReasoningEffort: "high",
                    temperature: 80,
                    top_p: 0.9,
                },
                secrets: { OaiCompAPIKeys: { deepseek: "ds-key" } },
            },
            arg: prompt(),
            upstream: (req) => {
                const body = req.body as Record<string, any>;
                if (body.thinking && "reasoning_effort" in body.thinking) {
                    return json({ error: { message: "nested reasoning_effort rejected" } }, 400);
                }
                return chat("thoughtful answer");
            },
        });
        expect(enabled.result).toEqual({ type: "success", result: "thoughtful answer" });
        const enabledBody = enabled.calls[0].body as Record<string, any>;
        expect(enabledBody.thinking).toEqual({ type: "enabled" });
        expect(enabledBody.reasoning_effort).toBe("high");
        expect(enabledBody.temperature).toBeUndefined();
        expect(enabledBody.top_p).toBeUndefined();

        const disabled = await run({
            settings: {
                preset: {
                    aiModel: "deepseek-v4-pro",
                    deepseekThinkingType: "disabled",
                    deepseekReasoningEffort: "high",
                    temperature: 80,
                },
                secrets: { OaiCompAPIKeys: { deepseek: "ds-key" } },
            },
            arg: prompt(),
            upstream: () => chat("direct answer"),
        });
        expect(disabled.result).toEqual({ type: "success", result: "direct answer" });
        const disabledBody = disabled.calls[0].body as Record<string, any>;
        expect(disabledBody.thinking).toEqual({ type: "disabled" });
        expect(disabledBody.reasoning_effort).toBeUndefined();
        expect(disabledBody.temperature).toBe(0.8);
    });
});

describe("OpenRouter Chat cache_control translation", () => {
    it("caps OpenRouter cache markers after remembered tools and overrides on buffered and streaming sends", async () => {
        for (const useStreaming of [false, true]) {
            for (const rootMarker of [false, true]) {
                let requests = 0;
                const toolCall = {
                    id: "new-call",
                    type: "function",
                    function: { name: "rollDice", arguments: '{"sides":6}' },
                };
                const recorded = await run({
                    settings: {
                        preset: { aiModel: "openrouter", openrouterRequestModel: "anthropic/claude-sonnet-4.5" },
                        secrets: { openrouterKey: "or-key" },
                        providers: {
                            useStreaming,
                            applyAdditionalParamsToAll: true,
                            additionalParams: rootMarker ? [["cache_control", 'json::{"type":"ephemeral"}']] : [],
                        },
                    },
                    arg: {
                        ...prompt(),
                        useStreaming,
                        formated: [
                            { role: "system", content: "Stable", cachePoint: true },
                            { role: "user", content: "Old user", cachePoint: true },
                            { role: "assistant", content: "Old answer", cachePoint: true },
                            { role: "user", content: "Recent user", cachePoint: true },
                            {
                                role: "assistant",
                                content: "Before replay<tool_call>old</tool_call>After replay",
                                cachePoint: true,
                            },
                            { role: "user", content: "Latest", cachePoint: true },
                        ],
                    },
                    tools: [ROLL_DICE],
                    known: {
                        old: {
                            call: { id: "old-call", name: "rollDice", arg: { sides: 6 } },
                            response: [{ type: "text", text: "4" }],
                        },
                    },
                    toolAnswer: [{ type: "text", text: "4" }],
                    upstream: () => {
                        if (++requests === 1)
                            return useStreaming
                                ? sse([{ choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }] }, "[DONE]"])
                                : chat("Rolling", { tool_calls: [toolCall] });
                        return useStreaming
                            ? sse([{ choices: [{ delta: { content: "done" } }] }, "[DONE]"])
                            : chat("done");
                    },
                });
                expect(recorded.calls).toHaveLength(2);
                expect(recorded.toolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
                for (const call of recorded.calls) {
                    const body = call.body as any;
                    const blocks = body.messages.flatMap((message: any) =>
                        Array.isArray(message.content) ? message.content : [],
                    );
                    const marked = blocks.filter((block: any) => block.cache_control);
                    expect(marked.map((block: any) => block.text)).toEqual(
                        rootMarker
                            ? ["Stable", "After replay", "Latest"]
                            : ["Stable", "Recent user", "After replay", "Latest"],
                    );
                    expect(marked.length + Number(!!body.cache_control)).toBe(4);
                    expect(body.cache_control).toEqual(rootMarker ? { type: "ephemeral" } : undefined);
                    const replay = body.messages.find((message: any) => message.tool_call_id === "old-call");
                    expect(replay).toEqual({ role: "tool", content: "4", tool_call_id: "old-call" });
                    expect(
                        body.messages.find((message: any) => message.tool_calls?.[0]?.id === "old-call").content,
                    ).toBe("Before replay");
                }
            }
        }
    });

    it("translates cachePoint into cache_control on OpenRouter Chat and strips it on ordinary OpenAI", async () => {
        const markedPrompt = () => ({
            ...prompt(),
            formated: [
                { role: "system" as const, content: "Long system prompt", cachePoint: true },
                {
                    role: "user" as const,
                    content: "Look at this image",
                    multimodals: [{ type: "image" as const, base64: "data:image/png;base64,abc" }],
                    cachePoint: true,
                },
                { role: "user" as const, content: "Unmarked follow-up" },
            ],
        });

        const openrouter = await run({
            settings: {
                preset: { aiModel: "openrouter", openrouterRequestModel: "anthropic/claude-sonnet-4.5" },
                secrets: { openrouterKey: "or-key" },
            },
            arg: markedPrompt(),
            upstream: () => chat("cached"),
        });
        const orMessages = (openrouter.calls[0].body as { messages: any[] }).messages;
        expect(orMessages).toEqual([
            {
                role: "system",
                content: [{ type: "text", text: "Long system prompt", cache_control: { type: "ephemeral" } }],
            },
            {
                role: "user",
                content: [
                    { type: "image_url", image_url: { url: "data:image/png;base64,abc", detail: "low" } },
                    { type: "text", text: "Look at this image", cache_control: { type: "ephemeral" } },
                ],
            },
            { role: "user", content: "Unmarked follow-up" },
        ]);
        expect(JSON.stringify(orMessages)).not.toContain("cachePoint");

        const openai = await run({
            settings: { preset: { aiModel: "gpt41" } },
            arg: markedPrompt(),
            upstream: () => chat("plain"),
        });
        const oaiMessages = (openai.calls[0].body as { messages: any[] }).messages;
        expect(oaiMessages[0]).toEqual({ role: "system", content: "Long system prompt" });
        expect(JSON.stringify(oaiMessages)).not.toContain("cache_control");
        expect(JSON.stringify(oaiMessages)).not.toContain("cachePoint");
    });
});

describe("OpenAI Chat streaming usage", () => {
    /** Chunks that each carry the cumulative usage so far, as `continuous_usage_stats` sends them. */
    const counted = (prompt_tokens: number, deltas: Record<string, unknown>[]) =>
        deltas.map((delta, index) => ({
            choices: [{ delta }],
            usage: {
                prompt_tokens,
                completion_tokens: index + 1,
                total_tokens: prompt_tokens + index + 1,
                cost: (index + 1) / 4,
            },
        }));
    const text = ["a", "b", "c"].map((content) => ({ content }));

    it.each([
        { ending: "[DONE]", frames: ["[DONE]"], error: null },
        { ending: "plain EOF", frames: [], error: null },
        { ending: "a provider error", frames: [{ error: { message: "upstream broke" } }], error: "upstream broke" },
    ])("reports the last cumulative usage once when the stream ends with $ending", async ({ frames, error }) => {
        const { usage, finished } = chatRequest({
            useStreaming: true,
            upstream: () => sse([...counted(10, text), ...frames]),
        });
        if (error) await expect(finished).rejects.toThrow(error);
        else expect(await finished).toBe("abc");
        expect(usage).toMatchObject([
            { inputTokens: 10, outputTokens: 3, totalTokens: 13, calls: 1, providerCostUsd: 0.75 },
        ]);
    });

    it("reports usage once for a tool call and once for its follow-up", async () => {
        const call = { id: "call-1", type: "function", function: { name: "rollDice", arguments: '{"sides":6}' } };
        const { usage, finished } = chatRequest({
            useStreaming: true,
            upstream: (index) =>
                sse([
                    ...(index === 0
                        ? counted(10, [{ content: "Rolling." }, { tool_calls: [{ index: 0, ...call }] }])
                        : counted(20, text)),
                    "[DONE]",
                ]),
        });
        expect(await finished).toContain("abc");
        expect(usage).toMatchObject([
            { inputTokens: 10, outputTokens: 2 },
            { inputTokens: 20, outputTokens: 3 },
        ]);
    });

    it("requests stream_options.include_usage on supported routes, preserves other options, and captures usage-only chunks", async () => {
        const recorded = await run({
            settings: {
                preset: { aiModel: "gpt41" },
                providers: {
                    useStreaming: true,
                    applyAdditionalParamsToAll: true,
                    additionalParams: [["stream_options.continuous_usage_stats", "true"]],
                },
            },
            arg: { ...prompt(), useStreaming: true },
            upstream: () =>
                sse([
                    { choices: [{ index: 0, delta: { content: "Hello" } }] },
                    { choices: [{ index: 0, delta: { content: " world" } }] },
                    {
                        choices: [],
                        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
                    },
                    "[DONE]",
                ]),
        });

        const sentBody = recorded.calls[0].body as Record<string, any>;
        expect(sentBody.stream).toBe(true);
        expect(sentBody.stream_options).toEqual({
            include_usage: true,
            continuous_usage_stats: true,
        });
        expect(recorded.chunks.at(-1)).toMatchObject({
            "0": "Hello world",
            __usage: JSON.stringify({ prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 }),
        });

        // Unknown custom proxy or Ooba mode keeps its wire contract without injecting stream_options.
        const customProxy = await run({
            settings: {
                preset: { aiModel: "reverse_proxy", customAPIFormat: LLMFormat.OpenAICompatible },
                providers: { useStreaming: true },
            },
            arg: { ...prompt(), useStreaming: true },
            upstream: () => sse([{ choices: [{ index: 0, delta: { content: "hi" } }] }, "[DONE]"]),
        });
        expect((customProxy.calls[0].body as Record<string, any>).stream_options).toBeUndefined();
    });

    it("wraps buffered reasoning once when reasoning_content or <think> tags co-occur with message.reasoning", async () => {
        const withReasoningContent = await run({
            settings: {},
            arg: prompt(),
            upstream: () =>
                json({
                    choices: [
                        {
                            message: {
                                content: "Final answer",
                                reasoning_content: "Primary reasoning",
                                reasoning: "Duplicate reasoning",
                            },
                        },
                    ],
                }),
        });
        expect(withReasoningContent.result).toEqual({
            type: "success",
            result: "<Thoughts>\nPrimary reasoning\n</Thoughts>\nFinal answer",
        });

        const withThinkTag = await run({
            settings: {
                preset: { aiModel: "deepseek-v4-pro" },
                secrets: { OaiCompAPIKeys: { deepseek: "ds-key" } },
            },
            arg: prompt(),
            upstream: () =>
                json({
                    choices: [
                        {
                            message: {
                                content: "<think>Inline reasoning</think>Final answer",
                                reasoning: "Duplicate reasoning",
                            },
                        },
                    ],
                }),
        });
        expect(withThinkTag.result).toEqual({
            type: "success",
            result: "<Thoughts>\nInline reasoning\n</Thoughts>\nFinal answer",
        });

        const reasoningOnly = await run({
            settings: {},
            arg: prompt(),
            upstream: () =>
                json({
                    choices: [{ message: { content: "Final answer", reasoning: "OpenRouter reasoning" } }],
                }),
        });
        expect(reasoningOnly.result).toEqual({
            type: "success",
            result: "<Thoughts>\nOpenRouter reasoning\n</Thoughts>\nFinal answer",
        });
    });

    it("supports DeepSeek low reasoning_effort at the top level", async () => {
        const res = await run({
            settings: {
                preset: {
                    aiModel: "deepseek-v4-pro",
                    deepseekThinkingType: "enabled",
                    deepseekReasoningEffort: "low",
                },
                secrets: { OaiCompAPIKeys: { deepseek: "ds-key" } },
            },
            arg: prompt(),
            upstream: () => chat("concise answer"),
        });
        expect(res.result).toEqual({ type: "success", result: "concise answer" });
        expect((res.calls[0].body as Record<string, any>).reasoning_effort).toBe("low");
        expect((res.calls[0].body as Record<string, any>).thinking).toEqual({ type: "enabled" });
    });
});

describe("OpenAI GPT-5.6 models, max effort, and explicit caching", () => {
    it("resolves reasoning_effort max on GPT-5.6 and falls back to xhigh on GPT-5.5", async () => {
        const gpt56 = await run({
            settings: { preset: { aiModel: "gpt-5.6", reasonEffort: 4 } },
            arg: prompt(),
            upstream: () => chat("ok"),
        });
        expect((gpt56.calls[0].body as Record<string, any>).reasoning_effort).toBe("max");

        const gpt55 = await run({
            settings: { preset: { aiModel: "gpt-5.5", reasonEffort: 4 } },
            arg: prompt(),
            upstream: () => chat("ok"),
        });
        expect((gpt55.calls[0].body as Record<string, any>).reasoning_effort).toBe("xhigh");
    });

    it("emits explicit prompt_cache_breakpoint and chatRef prompt_cache_key without leaking hints", async () => {
        const markedPrompt = () => ({
            ...prompt(),
            chatId: "turn-gen-id",
            chatRef: { chaId: "char-1", chatId: "chat-session-123" },
            formated: [
                { role: "system" as const, content: "Stable instructions", cachePoint: true, cacheBlock: true },
                { role: "user" as const, content: "Turn 1", cachePoint: true, cacheYield: true },
                { role: "user" as const, content: "Latest" },
            ],
        });

        const direct = await run({
            settings: { preset: { aiModel: "gpt-5.6" } },
            arg: markedPrompt(),
            upstream: () => chat("cached"),
        });
        const directBody = direct.calls[0].body as Record<string, any>;
        expect(directBody.prompt_cache_key).toBe("chat-session-123");
        expect(directBody.messages).toEqual([
            {
                role: "developer",
                content: [
                    {
                        type: "text",
                        text: "Stable instructions",
                        prompt_cache_breakpoint: { mode: "explicit" },
                    },
                ],
            },
            {
                role: "user",
                content: [
                    {
                        type: "text",
                        text: "Turn 1",
                        prompt_cache_breakpoint: { mode: "explicit" },
                    },
                ],
            },
            { role: "user", content: "Latest" },
        ]);
        expect(JSON.stringify(directBody)).not.toMatch(/cachePoint|cacheBlock|cacheYield|cache_control/);

        const withoutRef = await run({
            settings: { preset: { aiModel: "gpt-5.6" } },
            arg: { ...markedPrompt(), chatRef: undefined },
            upstream: () => chat("cached"),
        });
        expect((withoutRef.calls[0].body as Record<string, any>).prompt_cache_key).toBeUndefined();

        const overridden = await run({
            settings: {
                preset: { aiModel: "gpt-5.6" },
                providers: { applyAdditionalParamsToAll: true, additionalParams: [["prompt_cache_key", "custom-key"]] },
            },
            arg: markedPrompt(),
            upstream: () => chat("cached"),
        });
        expect((overridden.calls[0].body as Record<string, any>).prompt_cache_key).toBe("custom-key");

        const cleared = await run({
            settings: {
                preset: { aiModel: "gpt-5.6" },
                providers: { applyAdditionalParamsToAll: true, additionalParams: [["prompt_cache_key", "{{none}}"]] },
            },
            arg: markedPrompt(),
            upstream: () => chat("cached"),
        });
        expect((cleared.calls[0].body as Record<string, any>).prompt_cache_key).toBeUndefined();
    });

    it("keeps OpenRouter GPT-5.6 on cache_control only and skips instruct prompt caching", async () => {
        const openrouter = await run({
            settings: {
                preset: { aiModel: "openrouter", openrouterRequestModel: "openai/gpt-5.6" },
                secrets: { openrouterKey: "or-key" },
            },
            arg: {
                ...prompt(),
                chatRef: { chaId: "char-1", chatId: "chat-or-1" },
                formated: [
                    { role: "system" as const, content: "Stable", cachePoint: true, cacheBlock: true },
                    { role: "user" as const, content: "Hello", cachePoint: true, cacheYield: true },
                ],
            },
            upstream: () => chat("ok"),
        });
        const orBody = openrouter.calls[0].body as Record<string, any>;
        expect(orBody.prompt_cache_key).toBeUndefined();
        expect(JSON.stringify(orBody)).not.toMatch(/prompt_cache_breakpoint|cachePoint|cacheBlock|cacheYield/);
        expect(JSON.stringify(orBody)).toContain("cache_control");

        const instruct = await run({
            settings: {
                preset: { aiModel: "openrouter", openrouterRequestModel: "openai/gpt-5.6", useInstructPrompt: true },
                secrets: { openrouterKey: "or-key" },
            },
            arg: {
                ...prompt(),
                chatRef: { chaId: "char-1", chatId: "chat-or-2" },
                formated: [
                    { role: "system" as const, content: "Stable", cachePoint: true },
                    { role: "user" as const, content: "Hello" },
                ],
            },
            upstream: () => chat("ok"),
        });
        const instructBody = instruct.calls[0].body as Record<string, any>;
        expect(instructBody.messages).toBeUndefined();
        expect(instructBody.prompt_cache_key).toBeUndefined();
        expect(JSON.stringify(instructBody)).not.toMatch(/prompt_cache_breakpoint|cachePoint|cacheBlock|cacheYield/);
    });
});

describe("Kimi K3 preserved thinking (flag 29)", () => {
    it("preserves historical assistant reasoning_content across all turns and streamed tool loops", async () => {
        const customModel = {
            id: "xcustom:::kimi-k3",
            internalId: "kimi-k3",
            name: "Kimi K3",
            url: "https://api.moonshot.cn/v1/chat/completions",
            format: 0,
            flags: [29],
            tokenizer: 0,
            key: "kimi-key",
            params: "",
        };

        const history = await run({
            settings: {
                preset: { aiModel: "xcustom:::kimi-k3" },
                customModels: [customModel],
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "First question" },
                    { role: "assistant", content: "First answer", thoughts: ["First reasoning"] },
                    { role: "user", content: "Second question" },
                    { role: "assistant", content: "Second answer", thoughts: ["Second reasoning"] },
                    { role: "user", content: "Continue" },
                ],
            },
            upstream: () => chat("ok"),
        });
        const historyBody = history.calls[0].body as Record<string, any>;
        expect(historyBody.messages).toEqual([
            { role: "user", content: "First question" },
            { role: "assistant", content: "First answer", reasoning_content: "First reasoning" },
            { role: "user", content: "Second question" },
            { role: "assistant", content: "Second answer", reasoning_content: "Second reasoning" },
            { role: "user", content: "Continue" },
        ]);
        expect(historyBody).not.toHaveProperty("thinking");

        let round = 0;
        const streamed = await run({
            settings: {
                preset: { aiModel: "xcustom:::kimi-k3" },
                customModels: [customModel],
                providers: { useStreaming: true },
            },
            arg: { ...prompt(), useStreaming: true },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "6" }],
            upstream: () =>
                ++round === 1
                    ? sse([
                          { choices: [{ delta: { reasoning_content: "Need to roll." } }] },
                          {
                              choices: [
                                  {
                                      delta: {
                                          tool_calls: [
                                              {
                                                  index: 0,
                                                  id: "call_1",
                                                  function: { name: "rollDice", arguments: '{"sides":6}' },
                                              },
                                          ],
                                      },
                                  },
                              ],
                          },
                          "[DONE]",
                      ])
                    : sse([{ choices: [{ delta: { content: "Rolled 6" } }] }, "[DONE]"]),
        });
        expect(streamed.calls).toHaveLength(2);
        const followupMessages = (streamed.calls[1].body as Record<string, any>).messages;
        expect(followupMessages).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    role: "assistant",
                    reasoning_content: "Need to roll.",
                    tool_calls: [expect.objectContaining({ id: "call_1" })],
                }),
                expect.objectContaining({
                    role: "tool",
                    content: "6",
                    tool_call_id: "call_1",
                }),
            ]),
        );
    });
});
