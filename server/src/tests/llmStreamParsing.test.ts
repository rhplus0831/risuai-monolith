// @vitest-environment node
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { RequestArgs, StreamResponseChunk, ToolDescriptor } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import type { RequestContext } from "../llm/context.ts";
import { requestChatDataMain } from "../llm/request.ts";
import { loadRequestDb } from "../llm/settings.ts";
import { createTransport } from "../llm/transport.ts";

// Exercise the public adapter boundary with real transport and explicit upstream reads.
// Oracles below are the SSE/delta contract, not captures of the current implementation.
const encoder = new TextEncoder();
const openai = (text: string) => ({ choices: [{ index: 0, delta: { content: text } }] });
const gemini = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });
const anthropic = (text: string) => ({ type: "content_block_delta", delta: { type: "text_delta", text } });
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
/** The event that names why the answer ended. */
const openaiEnd = (finish_reason: unknown) => ({ choices: [{ index: 0, delta: {}, finish_reason }] });
const geminiEnd = (finishReason: unknown) => ({ candidates: [{ finishReason }] });
const anthropicEnd = (stop_reason: unknown) => ({ type: "message_delta", delta: { stop_reason } });
const providers = [
    { name: "OpenAI", modelId: "gpt4o", event: openai, end: openaiEnd, limit: "length" },
    { name: "Google", modelId: "gemini-2.5-flash", event: gemini, end: geminiEnd, limit: "MAX_TOKENS" },
    { name: "Vertex", modelId: "gemini-2.5-flash-vertex", event: gemini, end: geminiEnd, limit: "MAX_TOKENS" },
    {
        name: "Anthropic",
        modelId: "claude-3-5-sonnet-latest",
        event: anthropic,
        end: anthropicEnd,
        limit: "max_tokens",
    },
];
const echo: ToolDescriptor = { name: "echo", description: "Echo a value", inputSchema: {} };
const callDelta = (args: string, first = true) => ({
    index: 0,
    ...(first
        ? { id: "call-1", type: "function", function: { name: "echo", arguments: args } }
        : {
              function: { arguments: args },
          }),
});

function response(chunks: (string | Uint8Array)[]) {
    let next = 0;
    return new Response(
        new ReadableStream<Uint8Array>({
            pull(controller) {
                if (next === chunks.length) return controller.close();
                const chunk = chunks[next++];
                controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
            },
        }),
        { headers: { "content-type": "text/event-stream" } },
    );
}

type Options = {
    arg?: Partial<RequestArgs>;
    genTime?: number;
    saveSignatures?: boolean;
    profile?: Record<string, unknown>;
    tools?: ToolDescriptor[];
    controller?: AbortController;
    saveSignature?: RequestContext["inlays"]["saveSignature"];
};

async function start(modelId: string, upstream: (round: number) => Response, options: Options = {}) {
    const records: Record<string, unknown> = {
        providers: normalizeProviders({
            useStreaming: true,
            genTime: options.genTime ?? 1,
            requestRetrys: 0,
            streamGeminiThoughts: false,
            saveSignatures: options.saveSignatures ?? false,
        }),
        llmSecrets: normalizeLlmSecrets({
            openAIKey: "fake-openai",
            claudeAPIKey: "fake-claude",
            google: { accessToken: "fake-google", projectId: "test-project" },
            vertexClientEmail: "test@example.test",
            vertexPrivateKey: "fake-private-key",
        }),
        customModels: [],
        credentials: [],
        presets: normalizePresets([{ id: "p", name: "Prompt", maxResponse: 500 }]),
        modelProfiles: normalizeModelProfiles([{ id: "main", name: "Connection", modelId, ...options.profile }]),
        modelPresets: normalizeModelPresets([{ id: "m", name: "Model", mainSlot: { profileId: "main" } }]),
        personas: normalizePersonas([{ id: "u", name: "User" }]),
    };
    const loaded = loadRequestDb(
        {
            withdrawals: () => 0,
            readRefs: (refs: { kind: { name: string }; id: string }[]) => ({
                items: refs.map((ref) => ({
                    kind: ref.kind.name,
                    id: ref.id,
                    revision: null,
                    data: records[ref.kind.name] ?? null,
                })),
            }),
        } as never,
        { get: (name: string) => ({ name }) } as never,
        {
            presetId: "p",
            modelPresetId: "m",
            personaId: "u",
            selectedPersonaId: "u",
            selectedCharacterId: null,
            speakerId: null,
        },
    );
    const { db } = loaded;
    const controller = options.controller ?? new AbortController();
    const requests: Record<string, any>[] = [];
    const transport = createTransport({
        signal: controller.signal,
        log: () => {},
        fetchImpl: async (_input, init) => {
            const body = init?.body;
            requests.push(JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body as Uint8Array)));
            return upstream(requests.length);
        },
    });
    const call = vi.fn<RequestContext["tools"]["call"]>(async () => [{ type: "text", text: "tool-result" }]);
    // vi.fn observes rejected promises itself. Record manually so removing the adapter's
    // rejection handler really exposes an unhandled rejection to the test runner.
    const signatures: Parameters<RequestContext["inlays"]["saveSignature"]>[] = [];
    const saveSignature: RequestContext["inlays"]["saveSignature"] = (...args) => {
        signatures.push(args);
        return (options.saveSignature ?? (async (id) => id))(...args);
    };
    const intercept = vi.fn<RequestContext["intercept"]>(async (body) => body);
    const parseCbs = vi.fn<RequestContext["parseCbs"]>(async (text) => text);
    const ctx: RequestContext = {
        db,
        selectedCharacterName: null,
        speakerName: null,
        userName: "User",
        signal: controller.signal,
        transport,
        alertError: () => {},
        redactText: (text) => text.replaceAll("fake-claude", "[REDACTED]"),
        tokenizeNum: async () => [7],
        strongBan: async (_text, bias) => bias,
        parseCbs,
        tools: { call, encode: async () => "<tool_call>call-1</tool_call>", decode: async () => undefined },
        inlays: { saveSignature, writeImage: async (image) => image.id, setAsset: async () => {} },
        intercept,
        supportsInlayImage: () => false,
        getModelInfo: (id, profile = db) =>
            resolveModelInfo(id, {
                enableCustomFlags: profile.enableCustomFlags,
                customFlags: profile.customFlags,
                customModels: db.customModels,
            }),
        vertexAccessToken: async () => "fake-vertex",
        registerClaudeObserver: () => {},
    };
    const result = await requestChatDataMain(
        {
            formated: [{ role: "user", content: "Hello" }],
            bias: {},
            useStreaming: true,
            ...options.arg,
            tools: options.tools ?? [],
        },
        "model",
        ctx,
    );
    if (result.type !== "streaming") throw new Error(`Expected a stream: ${JSON.stringify(result)}`);
    return {
        stream: result.result as ReadableStream<StreamResponseChunk>,
        requests,
        call,
        signatures,
        intercept,
        parseCbs,
        controller,
    };
}

async function drain(stream: ReadableStream<StreamResponseChunk>) {
    const chunks: StreamResponseChunk[] = [];
    for await (const chunk of stream) chunks.push(structuredClone(chunk));
    for (const chunk of chunks) expect(chunk).toHaveProperty("0", expect.any(String));
    return chunks;
}

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
    vi.stubGlobal(
        "fetch",
        vi.fn(() => {
            throw new Error("Unexpected real network call");
        }),
    );
});
afterEach(async () => {
    await setImmediate();
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(unhandled).toEqual([]);
});

// Every chunk of KoboldCpp names it. It gives the limit as the reason after a stop string too, and counts the answer
// in the last chunk, or not at all.
it.each([
    {
        name: "OpenAI",
        modelId: "gpt4o",
        chunks: (model: string, count?: number) => [
            { model, ...openai("Half a sen") },
            { model, ...openaiEnd("length") },
            ...(count === undefined ? [] : [{ model, choices: [], usage: { completion_tokens: count } }]),
        ],
    },
    {
        name: "Anthropic",
        modelId: "claude-3-5-sonnet-latest",
        chunks: (model: string, output_tokens?: number) => [
            { type: "message_start", message: { model, usage: { input_tokens: 812, output_tokens: 0 } } },
            anthropic("Half a sen"),
            { ...anthropicEnd("max_tokens"), usage: { output_tokens } },
        ],
    },
])("$name SSE believes the limit of KoboldCpp only when its count reached it", async ({ modelId, chunks }) => {
    const last = async (model: string, count?: number) => {
        const { stream } = await start(modelId, () => response(chunks(model, count).map(frame)));
        return (await drain(stream)).at(-1);
    };
    for (const count of [undefined, 9]) {
        expect(await last("koboldcpp/mythomax", count), String(count)).not.toHaveProperty("__endReason");
    }
    expect(await last("koboldcpp/mythomax", 500)).toHaveProperty("__endReason", "length");
    expect(await last("mythomax", 9)).toHaveProperty("__endReason", "length");
});

describe.each(providers)("$name SSE", ({ modelId, event, end, limit }) => {
    it("marks an answer cut off at the token limit and no other end", async () => {
        const last = async (...reasons: unknown[]) => {
            const { stream } = await start(modelId, () =>
                response([frame(event("Half a sen")), ...reasons.map((reason) => frame(end(reason)))]),
            );
            return (await drain(stream)).at(-1);
        };
        expect(await last(limit)).toEqual({ "0": "Half a sen", __endReason: "length" });
        // A later event that names nothing takes nothing back.
        expect(await last(limit, null)).toEqual({ "0": "Half a sen", __endReason: "length" });
        for (const reason of [undefined, null, "", "stop", "eos", 0, {}]) {
            expect(await last(reason), String(reason)).toEqual({ "0": "Half a sen" });
        }
    });

    it("parses each event once and emits one cumulative snapshot per applicable read", async () => {
        const raw = JSON.stringify(event("x"));
        const wire = frame(event("x"));
        const count = 24;
        // One read, one event per read, two events per read, and one byte per read.
        const layouts = [
            { chunks: [wire.repeat(count)], step: count },
            { chunks: Array(count).fill(wire), step: 1 },
            { chunks: Array(count / 2).fill(wire.repeat(2)), step: 2 },
            { chunks: Array.from(encoder.encode(wire.repeat(count)), (byte) => Uint8Array.of(byte)), step: 1 },
        ];
        const parse = JSON.parse;
        for (const { chunks, step } of layouts) {
            let parses = 0;
            const spy = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
                if (text === raw) parses++;
                return parse(text, reviver);
            });
            try {
                const run = await start(modelId, () => response(chunks));
                const snapshots = await drain(run.stream);
                expect(parses, `exact frame parses for ${chunks.length} reads`).toBe(count);
                expect(snapshots.map((chunk) => chunk["0"])).toEqual(
                    Array.from({ length: count / step }, (_, i) => "x".repeat((i + 1) * step)),
                );
            } finally {
                spy.mockRestore();
            }
        }
    });

    it("skips only malformed lines and accepts compact data, CRLF, and both EOF endings", async () => {
        for (const ending of ["\n", "", "\r"]) {
            const run = await start(modelId, () =>
                response([
                    frame({}),
                    `: keepalive\nevent: message\nid: ignored\n${frame(event("A"))}data: {broken\n` +
                        `data:${JSON.stringify(event("B"))}\r\n` +
                        `data:${JSON.stringify(event("C"))}${ending}`,
                ]),
            );
            // Event framing holds the unterminated second event until EOF while still isolating the malformed line.
            expect((await drain(run.stream)).map((chunk) => chunk["0"])).toEqual(["", "A", "ABC"]);
        }
    });

    it("joins multiple data lines belonging to one SSE event", async () => {
        const raw = JSON.stringify(event("Hi"));
        // Split at a JSON structural delimiter so the joined payload remains valid JSON (newlines are invalid inside strings).
        const split = raw.indexOf(":") + 1;
        const run = await start(modelId, () =>
            response([`data: ${raw.slice(0, split)}\ndata: ${raw.slice(split)}\n\n`]),
        );
        expect((await drain(run.stream)).map((chunk) => chunk["0"])).toEqual(["Hi"]);
    });

    it("preserves UTF-8 characters across every byte split inside a character", async () => {
        const text = "한글🙂";
        const bytes = encoder.encode(frame(event(text)));
        // A continuation byte identifies every possible cut inside a UTF-8 character.
        const cuts = Array.from(bytes.keys()).filter((i) => (bytes[i] & 0xc0) === 0x80);
        for (const cut of cuts) {
            const run = await start(modelId, () => response([bytes.slice(0, cut), bytes.slice(cut)]));
            expect(await drain(run.stream), `byte split ${cut}`).toEqual([{ "0": text }]);
        }
    });
});

it.each([
    {
        name: "OpenAI",
        modelId: "gpt4o",
        call: { choices: [{ index: 0, delta: { tool_calls: [callDelta("{}")] }, finish_reason: "length" }] },
        answer: (reason: string) => ({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: reason }] }),
        limit: "length",
    },
    {
        name: "Google",
        modelId: "gemini-2.5-flash",
        call: {
            candidates: [
                { content: { parts: [{ functionCall: { name: "echo", args: {} } }] }, finishReason: "MAX_TOKENS" },
            ],
        },
        answer: (reason: string) => ({
            candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: reason }],
        }),
        limit: "MAX_TOKENS",
    },
])("$name takes the end reason of the round after a tool call", async ({ modelId, call, answer, limit }) => {
    const last = async (reason: string) => {
        const { stream } = await start(modelId, (round) => response([frame(round === 1 ? call : answer(reason))]), {
            tools: [echo],
        });
        return (await drain(stream)).at(-1);
    };
    expect(await last("STOP")).toEqual({ "0": expect.stringMatching(/done$/) });
    expect(await last(limit)).toEqual({ "0": expect.stringMatching(/done$/), __endReason: "length" });
});

it("does not replay stale OpenAI tool calls or end reason when the post-tool stream is empty", async () => {
    const rounds: number[] = [];
    const { stream } = await start(
        "gpt4o",
        (round) => {
            rounds.push(round);
            return response(
                round === 1
                    ? [
                          frame({
                              choices: [
                                  { index: 0, delta: { tool_calls: [callDelta("{}")] }, finish_reason: "length" },
                              ],
                          }),
                      ]
                    : [": empty follow-up\n\n"],
            );
        },
        { tools: [echo] },
    );
    const snapshots = await drain(stream);
    expect(rounds).toEqual([1, 2]);
    expect(snapshots.at(-1)).not.toHaveProperty("__endReason");
    expect(snapshots.at(-1)).not.toHaveProperty("__tool_calls");
});

describe("OpenAI deltas and tool metadata", () => {
    it("accumulates legacy OpenAI choices containing only text", async () => {
        const { stream } = await start("gpt4o", () =>
            response([frame({ choices: [{ text: "Hel" }] }), frame({ choices: [{ text: "lo" }] })]),
        );
        expect((await drain(stream)).map((chunk) => chunk["0"])).toEqual(["Hel", "Hello"]);
    });

    it("preserves every multi-generation choice as cumulative text through the stream wrapper", async () => {
        const run = await start(
            "gpt4o",
            () =>
                response([
                    frame({
                        choices: [
                            { index: 0, delta: { content: "First" } },
                            { index: 1, delta: { content: "Second" } },
                            { index: 2, delta: { content: "Third" } },
                        ],
                    }),
                    frame({
                        choices: [
                            { index: 2, delta: { content: " answer." } },
                            { index: 0, delta: { content: " candidate." } },
                            { index: 1, delta: { content: " alternative." } },
                        ],
                    }),
                ]),
            { genTime: 3 },
        );

        expect(run.requests).toEqual([expect.objectContaining({ n: 3, stream: true })]);
        expect(await drain(run.stream)).toEqual([
            { "0": "First", "1": "Second", "2": "Third" },
            { "0": "First candidate.", "1": "Second alternative.", "2": "Third answer." },
        ]);
    });

    it.each([
        {
            name: "an error-only event",
            before: [],
            event: { error: { message: "Provider refused the request" } },
        },
        {
            name: "an OpenRouter error with choices after partial text",
            before: [frame(openai("Partial answer"))],
            event: {
                error: { message: "Provider refused the request" },
                choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
            },
        },
    ])(
        "fails with the provider message for $name instead of accepting an incomplete answer",
        async ({ before, event }) => {
            const run = await start("gpt4o", () => response([...before, frame(event), "data: [DONE]\n\n"]));

            await expect(drain(run.stream)).rejects.toThrow("Provider refused the request");
        },
    );

    it.each(["reasoning", "reasoning_content"])(
        "concatenates overlapping content, %s, and tool arguments",
        async (reasoningKey) => {
            const delta = (text: string, args: string, first: boolean) =>
                frame({
                    choices: [
                        {
                            index: 0,
                            delta: {
                                content: text,
                                [reasoningKey]: text,
                                tool_calls: [callDelta(args, first)],
                            },
                        },
                    ],
                });
            const run = await start(
                "gpt4o",
                (round) =>
                    response(
                        round === 1
                            ? [delta("a", "1", true), delta("ab", "12", false), "data: [DONE]\n\n"]
                            : [frame(openai("finished"))],
                    ),
                { arg: { rememberToolUsage: false }, tools: [echo] },
            );
            const chunks = await drain(run.stream);
            expect(chunks.slice(0, 2)).toEqual([
                { "0": "<Thoughts>\na\n</Thoughts>\na" },
                { "0": "<Thoughts>\naab\n</Thoughts>\naab" },
            ]);
            expect(run.call.mock.calls).toEqual([["echo", 112]]);
            expect(run.requests).toHaveLength(2);
            expect(run.requests[1].messages.at(-2)).toEqual({
                role: "assistant",
                content: "aab",
                tool_calls: [{ id: "call-1", type: "function", function: { name: "echo", arguments: "112" } }],
            });
            // The follow-up answer continues the stream (its joining is the tool wrapper's, not the parser's).
            expect(chunks.at(-1)?.["0"]).toMatch(/^<Thoughts>\naab\n<\/Thoughts>\naab[\s\S]*finished$/);
        },
    );

    it("keeps reasoning in the reply and out of later assistant text across tool rounds", async () => {
        const text = "Literal <Thoughts>quoted</Thoughts> text";
        const run = await start(
            "gpt4o",
            (round) => {
                if (round === 3) return response([frame(openai("done"))]);
                const delta = {
                    content: text,
                    reasoning: `plan ${round}`,
                    tool_calls: [{ ...callDelta("{}"), id: `call-${round}` }],
                };
                return response([frame({ choices: [{ delta }] })]);
            },
            { arg: { rememberToolUsage: false }, tools: [echo] },
        );
        const chunks = await drain(run.stream);
        expect(chunks.at(-1)?.["0"]).toMatch(/plan 1[\s\S]*plan 2[\s\S]*done$/);
        const replayed = run.requests.flatMap(({ messages }) =>
            messages.filter((message: { role: string }) => message.role === "assistant"),
        );
        expect(replayed.map((message) => message.content)).toEqual([text, text, text]);
        for (const message of replayed) expect(message).not.toHaveProperty("reasoning_content");
    });

    it.each([
        { source: "inline", fields: { content: "<think>plan</think>reply" }, answer: "reply" },
        {
            source: "structured",
            fields: { reasoning_content: "plan", content: "Literal <Thoughts>quoted</Thoughts> text" },
            answer: "Literal <Thoughts>quoted</Thoughts> text",
        },
    ])("replays $source DeepSeek reasoning separately without changing the answer", async ({ fields, answer }) => {
        const delta = { ...fields, tool_calls: [callDelta("{}")] };
        const run = await start(
            "gpt4o",
            (round) => response([frame(round === 1 ? { choices: [{ delta }] } : openai("done"))]),
            {
                tools: [echo],
                profile: {
                    enableCustomFlags: true,
                    customFlags: [LLMFlags.deepSeekThinkingInput, LLMFlags.deepSeekThinkingOutput],
                },
            },
        );
        expect((await drain(run.stream))[0]).toEqual({ "0": "<Thoughts>\nplan\n</Thoughts>\n" + answer });
        expect(run.requests[1].messages.at(-2)).toMatchObject({ content: answer, reasoning_content: "plan" });
    });

    it("extracts a streamed JSON answer across partial reads, finish, usage and DONE", async () => {
        const parts = ['{"answer":"', "one", " two", " three", '"}'];
        const usage = { completion_tokens: 5 };
        const run = await start(
            "gpt4o",
            () =>
                response([
                    ...parts.map((part) => frame(openai(part))),
                    frame({ choices: [{ finish_reason: "stop" }] }),
                    frame({ usage }),
                    "data: [DONE]\n\n",
                ]),
            { arg: { schema: '{"type":"object"}', extractJson: "answer" } },
        );
        const chunks = await drain(run.stream);
        expect(chunks[2]).toEqual({ "0": '{"answer":"one two' });
        expect(chunks[4]).toEqual({ "0": "one two three" });
        expect(chunks.at(-1)).toEqual({ "0": "one two three", __usage: JSON.stringify(usage) });
        expect(run.parseCbs).toHaveBeenCalledTimes(1);
    });

    it("extracts fenced and array choices independently and invalidates changed text", async () => {
        const first = '[{"answer":"one"}]';
        const second = '```json\n[{"answer":"two"}]\n```';
        const run = await start(
            "gpt4o",
            () =>
                response([
                    frame({ choices: [first, second].map((content, index) => ({ index, delta: { content } })) }),
                    frame(openai(" continued ")),
                ]),
            { genTime: 2, arg: { schema: '{"type":"array"}', extractJson: "0.answer" } },
        );
        expect(await drain(run.stream)).toEqual([
            { "0": "one", "1": "two" },
            { "0": first + " continued", "1": "two" },
        ]);
        expect(run.parseCbs).toHaveBeenCalledTimes(2);
    });

    it("extracts JSON text while preserving tool-call metadata", async () => {
        const run = await start(
            "gpt4o",
            (round) =>
                response([
                    round === 1
                        ? frame({
                              choices: [
                                  {
                                      index: 0,
                                      delta: {
                                          content: '{"answer":"visible"}',
                                          tool_calls: [callDelta("{}")],
                                      },
                                  },
                              ],
                          })
                        : frame(openai('{"answer":"done"}')),
                ]),
            {
                arg: {
                    schema: '{"type":"object","properties":{"answer":{"type":"string"}}}',
                    extractJson: "answer",
                    rememberToolUsage: false,
                },
                tools: [echo],
            },
        );
        const chunks = await drain(run.stream);
        expect(chunks[0]).toEqual({ "0": "visible" });
        expect(chunks.at(-1)?.["0"]).toMatch(/^visible[\s\S]*done$/);
        expect(run.call.mock.calls).toEqual([["echo", {}]]);
        expect(run.requests).toHaveLength(2);
        expect(run.requests[1].messages.at(-2)).toEqual({
            role: "assistant",
            content: "visible",
            tool_calls: [{ id: "call-1", type: "function", function: { name: "echo", arguments: "{}" } }],
        });
    });

    it("keeps tool-only answers from a DeepSeek think-tag model", async () => {
        const run = await start(
            "gpt4o",
            (round) =>
                response([
                    round === 1
                        ? frame({
                              choices: [
                                  {
                                      index: 0,
                                      delta: {
                                          tool_calls: [callDelta("{}")],
                                      },
                                  },
                              ],
                          })
                        : frame(openai("done")),
                ]),
            {
                tools: [echo],
                profile: { enableCustomFlags: true, customFlags: [LLMFlags.deepSeekThinkingOutput] },
            },
        );
        const chunks = await drain(run.stream);
        expect(chunks[0]).toEqual({ "0": "" });
        expect(chunks.at(-1)).toEqual({ "0": "done" });
        expect(run.call.mock.calls).toEqual([["echo", {}]]);
        expect(run.requests).toHaveLength(2);
        expect(run.requests[1].messages.at(-2).tool_calls).toEqual([
            { id: "call-1", type: "function", function: { name: "echo", arguments: "{}" } },
        ]);
    });
});

describe("Gemini final state", () => {
    it("stores streaming thought and empty-text signature tokens only with provider saving enabled", async () => {
        for (const saveSignatures of [true, false]) {
            const run = await start(
                "gemini-2.5-flash",
                () =>
                    response([
                        frame({
                            candidates: [
                                {
                                    content: {
                                        parts: [
                                            {
                                                text: "Consider the question",
                                                thought: true,
                                                thoughtSignature: "thought-token+/=",
                                            },
                                        ],
                                    },
                                },
                            ],
                        }),
                        frame({
                            candidates: [{ content: { parts: [{ text: "", thoughtSignature: "empty-token+/=" }] } }],
                        }),
                        frame(gemini("Answer")),
                    ]),
                { saveSignatures },
            );
            const chunks = await drain(run.stream);
            expect(run.signatures.map(([, signature]) => signature)).toEqual(
                saveSignatures
                    ? [
                          {
                              source: "gemini-2.5-flash",
                              sourceFormat: LLMFormat.GoogleCloud,
                              signatures: [{ type: "text", content: "thought-token+/=" }],
                          },
                          {
                              source: "gemini-2.5-flash",
                              sourceFormat: LLMFormat.GoogleCloud,
                              signatures: [{ type: "text", content: "empty-token+/=" }],
                          },
                      ]
                    : [],
            );
            const markers = run.signatures.map(([id]) => `{{inlayeddata::${id}}}`);
            const thought = "<Thoughts>\n\nConsider the question\n\n</Thoughts>\n\n";
            expect(chunks).toEqual([
                { "0": thought + (markers[0] ?? "") },
                { "0": thought + markers.join("") },
                { "0": thought + markers.join("") + "Answer" },
            ]);
        }
    });

    it("extracts streamed JSON before appending signature markers in their original order", async () => {
        const run = await start(
            "gemini-2.5-flash",
            () =>
                response([
                    frame({
                        candidates: [
                            { content: { parts: [{ text: '{"answer":"', thoughtSignature: "first-token+/=" }] } },
                        ],
                    }),
                    frame({
                        candidates: [{ content: { parts: [{ text: "", thoughtSignature: "empty-token+/=" }] } }],
                    }),
                    frame(gemini('visible"}')),
                ]),
            {
                saveSignatures: true,
                arg: { schema: '{"type":"object","properties":{"answer":{"type":"string"}}}', extractJson: "answer" },
            },
        );
        const chunks = await drain(run.stream);
        expect(run.signatures.map(([, signature]) => signature.signatures)).toEqual([
            [{ type: "text", content: "first-token+/=" }],
            [{ type: "text", content: "empty-token+/=" }],
        ]);
        const markers = run.signatures.map(([id]) => `{{inlayeddata::${id}}}`);
        expect(chunks.at(-1)).toEqual({ "0": "visible" + markers.join("") });
    });

    it("keeps raw text and function tokens in the streaming tool follow-up without inlay markers in its text", async () => {
        const run = await start(
            "gemini-2.5-flash",
            (round) =>
                response(
                    round === 1
                        ? [
                              frame({
                                  candidates: [
                                      {
                                          content: {
                                              parts: [
                                                  { text: "Checking", thoughtSignature: "text-token+/=" },
                                                  {
                                                      functionCall: { name: "echo", args: { value: "one" } },
                                                      thoughtSignature: "function-token+/=",
                                                  },
                                                  { functionCall: { name: "echo", args: { value: "two" } } },
                                              ],
                                          },
                                      },
                                  ],
                              }),
                          ]
                        : [frame(gemini("Done"))],
                ),
            { arg: { rememberToolUsage: false }, saveSignatures: true, tools: [echo] },
        );
        const chunks = await drain(run.stream);
        expect(run.signatures.map(([, signature]) => signature)).toEqual([
            {
                source: "gemini-2.5-flash",
                sourceFormat: LLMFormat.GoogleCloud,
                signatures: [{ type: "text", content: "text-token+/=" }],
            },
            {
                source: "gemini-2.5-flash",
                sourceFormat: LLMFormat.GoogleCloud,
                signatures: [{ type: "function", content: "function-token+/=" }],
            },
        ]);
        expect(run.requests).toHaveLength(2);
        expect(run.requests[1].contents.at(-2)).toEqual({
            role: "model",
            parts: [
                { text: "Checking", thoughtSignature: "text-token+/=" },
                { functionCall: { name: "echo", args: { value: "one" } }, thoughtSignature: "function-token+/=" },
                { functionCall: { name: "echo", args: { value: "two" } } },
            ],
        });
        expect(run.call.mock.calls).toEqual([
            ["echo", { value: "one" }],
            ["echo", { value: "two" }],
        ]);
        for (const [id] of run.signatures) expect(chunks.at(-1)?.["0"]).toContain(`{{inlayeddata::${id}}}`);
        expect(chunks.at(-1)?.["0"]).toMatch(/Done$/);
    });

    it("preserves a signed function call through the tool round trip", async () => {
        const run = await start(
            "gemini-2.5-flash",
            (round) =>
                response(
                    round === 1
                        ? [
                              frame({
                                  candidates: [
                                      {
                                          content: {
                                              parts: [
                                                  {
                                                      functionCall: { name: "echo", args: { value: "kept" } },
                                                      thoughtSignature: "function-sign",
                                                  },
                                              ],
                                          },
                                      },
                                  ],
                              }),
                              // A subsequent read must not save the earlier function's signature again.
                              frame({ usageMetadata: { totalTokenCount: 9 } }),
                          ]
                        : [frame(gemini("done"))],
                ),
            { arg: { rememberToolUsage: false }, tools: [echo], saveSignatures: true },
        );
        const chunks = await drain(run.stream);
        expect(run.signatures).toHaveLength(1);
        const marker = `{{inlayeddata::${run.signatures[0][0]}}}`;
        expect(run.signatures[0][1]).toEqual({
            source: "gemini-2.5-flash",
            sourceFormat: LLMFormat.GoogleCloud,
            signatures: [{ type: "function", content: "function-sign" }],
        });
        expect(run.requests).toHaveLength(2);
        expect(run.requests[1].contents.at(-2)).toEqual({
            role: "model",
            parts: [{ functionCall: { name: "echo", args: { value: "kept" } }, thoughtSignature: "function-sign" }],
        });
        expect(run.requests[1].contents.at(-1)).toStrictEqual({
            role: "user",
            parts: [{ functionResponse: { name: "echo", response: { data: "tool-result" } } }],
        });
        expect(run.call.mock.calls).toEqual([["echo", { value: "kept" }]]);
        expect(chunks.at(-1)?.["0"]).toMatch(/done$/);
        expect(chunks.at(-1)?.["0"].startsWith(marker)).toBe(true);
    });

    it("emits events preceding DONE in the same read and ignores later events", async () => {
        const run = await start("gemini-2.5-flash", () =>
            response([frame(gemini("A")) + frame(gemini("B")) + "data: [DONE]\n\n" + frame(gemini("ignored"))]),
        );
        expect(await drain(run.stream)).toEqual([{ "0": "AB" }]);
        expect(run.intercept.mock.calls).toEqual([[expect.objectContaining({ "0": "AB" }), "meta_gemini_stream"]]);
    });

    it.each(["fulfilled", "rejected"])(
        "saves each signature part once with a %s save and preserves thoughts",
        async (outcome) => {
            const run = await start(
                "gemini-2.5-flash",
                () =>
                    response([
                        frame({
                            candidates: [
                                {
                                    content: {
                                        parts: [{ text: "think", thought: true, thoughtSignature: "thought-sign" }],
                                    },
                                },
                            ],
                        }),
                        frame({
                            candidates: [{ content: { parts: [{ text: "A", thoughtSignature: "answer-sign" }] } }],
                        }),
                        frame(gemini("B")),
                    ]),
                {
                    saveSignatures: true,
                    saveSignature: async (id) => {
                        if (outcome === "rejected") throw new Error("signature store unavailable");
                        return id;
                    },
                },
            );
            const chunks = await drain(run.stream);
            // Let a missing rejection handler surface within this test (Vitest fails on unhandled rejections).
            await setImmediate();
            expect(run.signatures).toHaveLength(2);
            const [first, second] = run.signatures.map(([id]) => `{{inlayeddata::${id}}}`);
            const thought = "<Thoughts>\n\nthink\n\n</Thoughts>\n\n";
            expect(chunks).toEqual([
                { "0": thought + first },
                { "0": thought + first + "A" + second },
                { "0": thought + first + "A" + second + "B" },
            ]);
            expect(run.signatures.map(([, signature]) => signature)).toEqual([
                {
                    source: "gemini-2.5-flash",
                    sourceFormat: LLMFormat.GoogleCloud,
                    signatures: [{ type: "text", content: "thought-sign" }],
                },
                {
                    source: "gemini-2.5-flash",
                    sourceFormat: LLMFormat.GoogleCloud,
                    signatures: [{ type: "text", content: "answer-sign" }],
                },
            ]);
            expect(run.intercept.mock.calls).toEqual([
                [
                    expect.objectContaining({
                        "0": first + "A" + second + "B",
                        __thoughts: "think",
                        __last_thought: "",
                        __sign_text: "answer-sign",
                    }),
                    "meta_gemini_stream",
                ],
            ]);
        },
    );

    it.each([
        ["usageMetadata", { promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 }],
        ["modelStatus", { state: "ready" }],
    ])("keeps a standalone %s line in the final metadata intercept", async (key, value) => {
        const run = await start("gemini-2.5-flash", () => response([frame({ [key]: value })]));
        expect(await drain(run.stream)).toEqual([{ "0": "" }]);
        expect(run.intercept.mock.calls).toEqual([
            [
                expect.objectContaining({
                    "0": "",
                    [`__${key}`]: JSON.stringify(value),
                }),
                "meta_gemini_stream",
            ],
        ]);
    });
});

describe("Anthropic stream lifecycle", () => {
    const modelId = "claude-3-5-sonnet-latest";
    it("closes Thoughts exactly once when a read ends after the first text event", async () => {
        const run = await start(modelId, () =>
            response([
                frame({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "think" } }) +
                    frame(anthropic("A")),
                frame(anthropic("B")),
            ]),
        );
        expect(await drain(run.stream)).toEqual([
            { "0": "<Thoughts>\nthink</Thoughts>\n\nA" },
            { "0": "<Thoughts>\nthink</Thoughts>\n\nAB" },
        ]);
    });

    it("errors on an upstream body failure without waiting for an abort", async () => {
        let upstream!: ReadableStreamDefaultController<Uint8Array>;
        const controller = new AbortController();
        const run = await start(
            modelId,
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(body) {
                            upstream = body;
                            body.enqueue(encoder.encode(frame(anthropic("partial"))));
                        },
                    }),
                ),
            { controller },
        );
        const reader = run.stream.getReader();
        expect(await reader.read()).toEqual({ done: false, value: { "0": "partial" } });
        try {
            // Nothing aborts the request: a failure that surfaced only on an abort would never settle.
            const reading = reader.read().then(
                () => "unexpected success",
                (error) => error.message,
            );
            upstream.error(new Error("synthetic upstream socket reset"));
            expect(await reading).toBe("synthetic upstream socket reset");
            expect(controller.signal.aborted).toBe(false);
        } finally {
            controller.abort();
            await reader.cancel().catch(() => {});
        }
    });

    it("cancels the upstream body when the returned stream is cancelled", async () => {
        const cancel = vi.fn();
        const run = await start(
            modelId,
            () =>
                new Response(
                    new ReadableStream<Uint8Array>({
                        start(body) {
                            body.enqueue(encoder.encode(frame(anthropic("partial"))));
                        },
                        cancel,
                    }),
                ),
        );
        const reader = run.stream.getReader();
        expect((await reader.read()).value).toEqual({ "0": "partial" });
        await reader.cancel("consumer stopped");
        await setImmediate();
        expect(cancel.mock.calls).toEqual([["consumer stopped"]]);
    });

    it("renders a redacted overload error without making another upstream request", async () => {
        const run = await start(modelId, (round) =>
            response([
                round === 1
                    ? frame({ type: "error", error: { message: "overload for fake-claude" } })
                    : frame(anthropic("unexpected retry")),
            ]),
        );
        expect(await drain(run.stream)).toEqual([{ "0": "Error:overload for [REDACTED]" }]);
        expect(run.requests).toHaveLength(1);
    });

    it("cancels an accepted Claude batch once with a live independent signal on Stop and halts polling", async () => {
        const controller = new AbortController();
        const seen: { url: string; method: string; body: string; aborted: boolean }[] = [];
        const intercept = vi.fn<RequestContext["intercept"]>(async (body) => body);
        const onFirstByte = vi.fn();
        const transport = createTransport({
            signal: controller.signal,
            log: () => {},
            intercept,
            onFirstByte,
            fetchImpl: async (input, init) => {
                const url = String(input);
                const method = init?.method ?? "GET";
                const raw = init?.body;
                const body =
                    typeof raw === "string" ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : "";
                const aborted = init?.signal?.aborted ?? false;
                seen.push({ url, method, body, aborted });
                if (aborted) throw new DOMException("aborted", "AbortError");
                if (url.endsWith("/batches")) {
                    return new Response(JSON.stringify({ id: "batch-42" }), { status: 200 });
                }
                if (url.endsWith("/batches/batch-42/cancel")) {
                    return new Response(JSON.stringify({ id: "batch-42", processing_status: "canceling" }), {
                        status: 200,
                    });
                }
                throw new Error(`Unexpected poll after Stop: ${method} ${url}`);
            },
        });

        const records: Record<string, unknown> = {
            providers: normalizeProviders({ claudeBatching: true, requestRetrys: 0 }),
            llmSecrets: normalizeLlmSecrets({ claudeAPIKey: "fake-claude" }),
            customModels: [],
            credentials: [],
            presets: normalizePresets([{ id: "p", name: "Prompt", maxResponse: 500 }]),
            modelProfiles: normalizeModelProfiles([{ id: "main", name: "Connection", modelId }]),
            modelPresets: normalizeModelPresets([{ id: "m", name: "Model", mainSlot: { profileId: "main" } }]),
            personas: normalizePersonas([{ id: "u", name: "User" }]),
        };
        const { db } = loadRequestDb(
            {
                withdrawals: () => 0,
                readRefs: (refs: { kind: { name: string }; id: string }[]) => ({
                    items: refs.map((ref) => ({
                        kind: ref.kind.name,
                        id: ref.id,
                        revision: null,
                        data: records[ref.kind.name] ?? null,
                    })),
                }),
            } as never,
            { get: (name: string) => ({ name }) } as never,
            {
                presetId: "p",
                modelPresetId: "m",
                personaId: "u",
                selectedPersonaId: "u",
                selectedCharacterId: null,
                speakerId: null,
            },
        );

        const result = await requestChatDataMain(
            { formated: [{ role: "user", content: "Hello" }], bias: {}, useStreaming: true },
            "model",
            {
                db,
                selectedCharacterName: null,
                speakerName: null,
                userName: "User",
                signal: controller.signal,
                transport,
                alertError: () => {},
                redactText: (text) => text,
                tokenizeNum: async () => [7],
                strongBan: async (_text, bias) => bias,
                parseCbs: async (text) => text,
                tools: { call: async () => [], encode: async () => "", decode: async () => undefined },
                inlays: {
                    saveSignature: async (id) => id,
                    writeImage: async (image) => image.id,
                    setAsset: async () => {},
                },
                intercept,
                supportsInlayImage: () => false,
                getModelInfo: (id, profile = db) =>
                    resolveModelInfo(id, {
                        enableCustomFlags: profile.enableCustomFlags,
                        customFlags: profile.customFlags,
                        customModels: db.customModels,
                    }),
                vertexAccessToken: async () => "fake-vertex",
                registerClaudeObserver: () => {},
            },
        );
        expect(result.type).toBe("streaming");
        const stream = result.result as ReadableStream<StreamResponseChunk>;

        // Stop right after batch acceptance: cancellation must survive request abort without polling.
        controller.abort();
        expect(await drain(stream)).toEqual([]);
        await setImmediate();

        expect(seen).toEqual([
            {
                url: "https://api.anthropic.com/v1/messages/batches",
                method: "POST",
                body: expect.any(String),
                aborted: false,
            },
            {
                url: "https://api.anthropic.com/v1/messages/batches/batch-42/cancel",
                method: "POST",
                body: "{}",
                aborted: false,
            },
        ]);
        // Cleanup mode skips request interception and first-byte generation hooks.
        expect(intercept).toHaveBeenCalledTimes(1);
        expect(onFirstByte).not.toHaveBeenCalled();
    });
});

it.each(providers.slice(0, 2))(
    "$name does not replay tool calls after an empty follow-up body",
    async ({ modelId, name }) => {
        const event =
            name === "OpenAI"
                ? { choices: [{ index: 0, delta: { tool_calls: [callDelta("{}")] } }] }
                : { candidates: [{ content: { parts: [{ functionCall: { name: "echo", args: {} } }] } }] };
        const run = await start(
            modelId,
            (round) => {
                if (round === 1) return response([frame(event)]);
                if (round === 2) return response([]);
                // A broken parser must fail the assertions, not loop forever in the test.
                return new Response("unexpected repeated tool round", { status: 500 });
            },
            { tools: [echo] },
        );
        const chunks = await drain(run.stream);
        expect(run.call.mock.calls).toEqual([["echo", {}]]);
        expect(run.requests).toHaveLength(2);
        expect(chunks.at(-1)).toEqual({ "0": "" });
    },
);
