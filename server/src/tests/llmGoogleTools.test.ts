// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import type { RPCToolCallContent } from "../../../shared/llm/request.ts";
import type { RequestContext } from "../llm/context.ts";
import { collectStreamingText } from "../llm/outer.ts";
import { requestChatDataMain } from "../llm/request.ts";
import { createTransport } from "../llm/transport.ts";
import { createAdapterRuns, json, prompt, ROLL_DICE, sse, type Recorded } from "./llmProviderAdaptersHarness.ts";
import { jobSpec, makeRecords } from "./llmRequestsHarness.ts";

const { run } = createAdapterRuns({ next: 0 });
const candidate = (parts: unknown[]) => ({ candidates: [{ content: { parts } }] });
const done = candidate([{ text: "Done" }]);
const formats = [
    { useStreaming: false, mode: "buffered", action: "generateContent" },
    { useStreaming: true, mode: "SSE", action: "streamGenerateContent" },
] as const;

function toolTurn(calls: Recorded["calls"]) {
    expect(calls).toHaveLength(2);
    return (calls[1].body as { contents: unknown[] }).contents.slice(-2);
}

it.each([
    { stored: '{"sides":6}', expected: { sides: 6 } },
    { stored: "", expected: {} },
    { stored: "invalid", expected: undefined },
    { stored: "[]", expected: undefined },
])(
    "converts remembered OpenAI arguments $stored into a Gemini object or skips the exchange",
    async ({ stored, expected }) => {
        const { calls, toolCalls } = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "roll" },
                    { role: "assistant", content: "<tool_call>old</tool_call>done" },
                    { role: "user", content: "continue" },
                ],
            },
            known: {
                old: { call: { name: "rollDice", id: "old", arg: stored }, response: [{ type: "text", text: "4" }] },
            },
            tools: [ROLL_DICE],
            upstream: () => json(done),
        });
        expect(toolCalls).toEqual([]);
        expect(calls).toHaveLength(1);
        const { contents } = calls[0].body as { contents: unknown[] };
        if (expected) {
            expect(contents.slice(1, 3)).toEqual([
                { role: "model", parts: [{ functionCall: { name: "rollDice", args: expected } }] },
                { role: "user", parts: [{ functionResponse: { name: "rollDice", response: { data: 4 } } }] },
            ]);
        } else {
            expect(contents).toHaveLength(3);
            expect(contents[1]).toEqual({ role: "model", parts: [{ text: "done" }] });
        }
    },
);

it("sends a raw JSON Schema with its null values intact", async () => {
    const answer = { type: ["string", "null"], default: null, examples: [null] };
    const none = { const: null };
    const { calls, result } = await run({
        settings: {
            preset: {
                aiModel: "gemini-2.5-flash",
                jsonSchemaEnabled: true,
                jsonSchema: JSON.stringify({ type: "object", properties: { answer, none } }),
            },
        },
        arg: prompt(),
        upstream: () => json(done),
    });
    expect(result).toMatchObject({ type: "success", result: "Done" });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toHaveProperty("generation_config.response_schema", {
        type: "object",
        properties: { answer, none },
    });
});

describe.each([
    { aiModel: "gemini-2.5-flash", host: "generativelanguage.googleapis.com" },
    { aiModel: "gemini-2.5-flash-vertex", host: "us-central1-aiplatform.googleapis.com" },
])("$aiModel tool continuations", ({ aiModel, host }) => {
    describe.each(formats)("$mode", ({ useStreaming, action }) => {
        it.each([false, true])(
            "keeps ordered signed parts with simplifiedToolUse=%s and signature saving off",
            async (simplifiedToolUse) => {
                const unsigned = { text: "Rolling. " };
                const signed = { text: "Rolling again.", thoughtSignature: "sig-text" };
                const first = {
                    functionCall: { id: "fc-1", name: "rollDice", args: { sides: 6 } },
                    thoughtSignature: "sig-first",
                };
                const signatureOnly = { thoughtSignature: "sig-only" };
                const second = {
                    functionCall: { id: "fc-2", name: "rollDice", args: { sides: 20 } },
                    thoughtSignature: "sig-second",
                };
                const parts = [unsigned, signed, first, signatureOnly, second];
                let requests = 0;
                const recorded = await run({
                    settings: {
                        preset: { aiModel },
                        providers: {
                            useStreaming,
                            simplifiedToolUse,
                            saveSignatures: false,
                            vertexRegion: "us-central1",
                        },
                        secrets: {
                            vertexClientEmail: "svc@proj.iam.gserviceaccount.com",
                            vertexPrivateKey: "test-key",
                        },
                    },
                    arg: { ...prompt(), useStreaming },
                    tools: [ROLL_DICE],
                    toolAnswer: [{ type: "text", text: "4" }],
                    upstream: () => {
                        if (requests++ > 0) return useStreaming ? sse([done]) : json(done);
                        return useStreaming
                            ? sse([candidate(parts.slice(0, 2)), candidate(parts.slice(2))])
                            : json(candidate(parts));
                    },
                });
                expect(toolTurn(recorded.calls)).toStrictEqual([
                    { role: "model", parts: simplifiedToolUse ? [signed, first, signatureOnly, second] : parts },
                    {
                        role: "user",
                        parts: ["fc-1", "fc-2"].map((id) => ({
                            functionResponse: { id, name: "rollDice", response: { data: 4 } },
                        })),
                    },
                ]);
                for (const { url } of recorded.calls) {
                    const endpoint = new URL(url);
                    expect(endpoint.host).toBe(host);
                    expect(endpoint.pathname.endsWith(`:${action}`)).toBe(true);
                }
                expect(recorded.inlays).toEqual([]);
                if (useStreaming) {
                    expect(recorded.chunks.at(-1)).toMatchObject({ "0": expect.stringContaining("Done") });
                } else {
                    expect(recorded.result).toMatchObject({ type: "success", result: expect.stringContaining("Done") });
                }
            },
        );
    });
});

// The adapter harness returns canned tool results. Inject the tool callbacks here to exercise failures.
function toolRequest(parts: unknown[], useStreaming: boolean, tools: RequestContext["tools"], signal: AbortSignal) {
    const records = makeRecords({
        preset: { aiModel: "gemini-2.5-flash" },
        secrets: { google: { accessToken: "test-key" } },
    });
    const { spec } = jobSpec(records);
    const calls: Recorded["calls"] = [];
    const ctx: RequestContext = {
        db: { ...spec.loaded.db, useStreaming, saveSignatures: false, requestRetrys: 0 },
        signal,
        tools,
        transport: createTransport({
            signal,
            log() {},
            fetchImpl: async (input, init) => {
                const first = calls.length === 0;
                const body =
                    typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array);
                calls.push({ url: String(input), method: init?.method ?? "GET", headers: {}, body: JSON.parse(body) });
                const answer = first ? candidate(parts) : done;
                const canned = useStreaming ? sse([answer]) : json(answer);
                return new Response(canned.body, canned);
            },
        }),
        selectedCharacterName: "Cara",
        speakerName: null,
        userName: "Uma",
        alertError: (message) => spec.alertError(String(message)),
        redactText: (value) => value,
        tokenizeNum: async () => [],
        strongBan: async (_text, bias) => bias,
        parseCbs: async (value) => value,
        inlays: spec.inlays,
        intercept: async (value) => value,
        supportsInlayImage: () => false,
        getModelInfo: (id) => resolveModelInfo(id),
        vertexAccessToken: async () => "",
        registerClaudeObserver() {},
    };
    const finished = (async () => {
        const response = await requestChatDataMain({ ...prompt(), useStreaming, tools: [ROLL_DICE] }, "model", ctx);
        if (response.type === "streaming") {
            return collectStreamingText(response.result);
        }
        expect(response.type).toBe("success");
        return response.result;
    })();
    return { calls, finished };
}

const noRecords = {
    encode: async () => "",
    decode: async () => undefined,
};

describe.each(formats)("Google function responses ($mode)", ({ useStreaming }) => {
    it.each([true, false])("returns each result in call order with provider IDs=%s", async (withIds) => {
        const results = [
            { blocks: ["first", '{"answer":2}'], response: { data: ["first", { answer: 2 }] } },
            { blocks: ["4"], response: { data: 4 } },
            { blocks: ['{"ok":true}'], response: { data: { ok: true } } },
            { blocks: ["plain text"], response: { data: "plain text" } },
            { blocks: [], response: { error: "No response from tool." } },
            { blocks: null, response: { error: "Tool call failed: dice jammed" } },
            { blocks: null, name: "missing", response: { error: "Tool missing not found." } },
        ];
        const parts = results.map(({ name }, index) => ({
            functionCall: {
                ...(withIds ? { id: `call-${index}` } : {}),
                name: name ?? "rollDice",
                args: { sides: index + 1 },
            },
        }));
        const attempt = vi.fn();
        const call = vi.fn(async (_name: string, args: unknown): Promise<RPCToolCallContent[]> => {
            const { sides } = args as { sides: number };
            const blocks = results[sides - 1].blocks;
            if (!blocks) throw new Error("dice jammed");
            return blocks.map((text) => ({ type: "text", text }));
        });
        const { calls, finished } = toolRequest(
            parts,
            useStreaming,
            { ...noRecords, attempt, call },
            new AbortController().signal,
        );
        expect(await finished).toContain("Done");
        expect(toolTurn(calls)[1]).toStrictEqual({
            role: "user",
            parts: results.map(({ response }, index) => {
                const { args: _args, ...identity } = parts[index].functionCall;
                return { functionResponse: { ...identity, response } };
            }),
        });
        expect(attempt).toHaveBeenCalledTimes(results.length);
        expect(call.mock.calls).toEqual(
            parts.slice(0, -1).map(({ functionCall }) => [functionCall.name, functionCall.args]),
        );
    });

    it.each(["abort", "fatal tool error", "budget before lookup"] as const)(
        "propagates %s without sending a tool response",
        async (failure) => {
            const controller = new AbortController();
            const error =
                failure === "abort"
                    ? new DOMException("Stopped", "AbortError")
                    : Object.assign(new Error("Tool budget exhausted"), { noRetry: true });
            const attempt = vi.fn(() => {
                if (failure === "budget before lookup") throw error;
            });
            const call = vi.fn(async () => {
                if (failure === "abort") controller.abort(error);
                throw error;
            });
            const name = failure === "budget before lookup" ? "missing" : "rollDice";
            const { calls, finished } = toolRequest(
                [{ functionCall: { name, args: { sides: 6 } } }],
                useStreaming,
                { ...noRecords, attempt, call },
                controller.signal,
            );
            await expect(finished).rejects.toBe(error);
            expect(attempt).toHaveBeenCalledOnce();
            expect(call).toHaveBeenCalledTimes(failure === "budget before lookup" ? 0 : 1);
            expect(calls).toHaveLength(1);
        },
    );
});

describe("Google permanent vs retryable failure classification", () => {
    it("marks initial buffered and streaming HTTP 400/403 responses with noRetry while keeping 429 and RESOURCE_EXHAUSTED retryable", async () => {
        for (const useStreaming of [false, true]) {
            for (const status of [400, 403]) {
                const permanent = await run({
                    settings: { preset: { aiModel: "gemini-2.5-flash" }, providers: { useStreaming } },
                    arg: { ...prompt(), useStreaming },
                    upstream: () =>
                        json({ error: { code: status, message: "Rejected", status: "INVALID_ARGUMENT" } }, status),
                });
                expect(permanent.calls).toHaveLength(1);
                expect(permanent.result).toMatchObject({ type: "fail", noRetry: true });
            }

            const exhausted = await run({
                settings: { preset: { aiModel: "gemini-2.5-flash" }, providers: { useStreaming } },
                arg: { ...prompt(), useStreaming },
                upstream: () =>
                    json({ error: { code: 429, message: "Rate limit", status: "RESOURCE_EXHAUSTED" } }, 429),
            });
            expect(exhausted.calls).toHaveLength(1);
            expect(exhausted.result).toMatchObject({ type: "fail", failByServerError: true });
            expect((exhausted.result as { noRetry?: boolean }).noRetry).toBeUndefined();
        }
    });

    it.each(formats)(
        "stops $mode tool follow-ups immediately on permanent 400/403 while draining error bodies and still retries 500/429",
        async ({ useStreaming }) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
                let permanentCalls = 0;
                const permanent = await run({
                    settings: {
                        preset: { aiModel: "gemini-2.5-flash" },
                        providers: { useStreaming, requestRetrys: 3, saveSignatures: false },
                    },
                    arg: { ...prompt(), useStreaming, rememberToolUsage: false },
                    tools: [ROLL_DICE],
                    toolAnswer: [{ type: "text", text: "4" }],
                    upstream: () => {
                        if (permanentCalls++ === 0) {
                            const first = candidate([
                                { text: "Rolling." },
                                { functionCall: { name: "rollDice", args: { sides: 6 } } },
                            ]);
                            return useStreaming ? sse([first]) : json(first);
                        }
                        return json({ error: { code: 400, message: "Bad tool output" } }, 400);
                    },
                });
                expect(permanentCalls).toBe(2);
                expect(permanent.alerts).toContain("Failed to fetch model response after tool execution");

                let transientCalls = 0;
                const transientPromise = run({
                    settings: {
                        preset: { aiModel: "gemini-2.5-flash" },
                        providers: { useStreaming, requestRetrys: 2, saveSignatures: false },
                    },
                    arg: { ...prompt(), useStreaming },
                    tools: [ROLL_DICE],
                    toolAnswer: [{ type: "text", text: "4" }],
                    upstream: () => {
                        const index = transientCalls++;
                        if (index === 0) {
                            const first = candidate([
                                { text: "Rolling." },
                                { functionCall: { name: "rollDice", args: { sides: 6 } } },
                            ]);
                            return useStreaming ? sse([first]) : json(first);
                        }
                        if (index === 1) {
                            return json({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, 429);
                        }
                        return useStreaming ? sse([done]) : json(done);
                    },
                });
                await vi.runAllTimersAsync();
                const transient = await transientPromise;
                expect(transientCalls).toBe(3);
                expect(transient.alerts).toEqual([]);
            } finally {
                vi.useRealTimers();
            }
        },
    );

    it("drains non-200 streaming tool follow-up error bodies and stops when structured error status is permanent", async () => {
        const records = makeRecords({
            preset: { aiModel: "gemini-2.5-flash" },
            secrets: { google: { accessToken: "test-key" } },
        });
        const { spec } = jobSpec(records);
        const signal = new AbortController().signal;
        let fetchCount = 0;
        let drained = false;
        const ctx: RequestContext = {
            db: { ...spec.loaded.db, useStreaming: true, saveSignatures: false, requestRetrys: 3 },
            signal,
            tools: {
                ...noRecords,
                call: async () => [{ type: "text", text: "4" }],
            },
            transport: createTransport({
                signal,
                log() {},
                fetchImpl: async () => {
                    if (fetchCount++ === 0) {
                        const first = sse([candidate([{ functionCall: { name: "rollDice", args: { sides: 6 } } }])]);
                        return new Response(first.body, first);
                    }
                    const stream = new ReadableStream<Uint8Array>({
                        pull(controller) {
                            drained = true;
                            controller.enqueue(
                                new TextEncoder().encode(
                                    JSON.stringify({ error: { status: 403, code: "permission_denied" } }),
                                ),
                            );
                            controller.close();
                        },
                    });
                    return new Response(stream, { status: 500 });
                },
            }),
            selectedCharacterName: "Cara",
            speakerName: null,
            userName: "Uma",
            alertError: () => {},
            redactText: (value) => value,
            tokenizeNum: async () => [],
            strongBan: async (_text, bias) => bias,
            parseCbs: async (value) => value,
            inlays: spec.inlays,
            intercept: async (value) => value,
            supportsInlayImage: () => false,
            getModelInfo: (id) => resolveModelInfo(id),
            vertexAccessToken: async () => "",
            registerClaudeObserver() {},
        };
        const response = await requestChatDataMain(
            { ...prompt(), useStreaming: true, rememberToolUsage: false, tools: [ROLL_DICE] },
            "model",
            ctx,
        );
        expect(response.type).toBe("streaming");
        if (response.type === "streaming") {
            await collectStreamingText(response.result);
        }
        expect(fetchCount).toBe(2);
        expect(drained).toBe(true);
    });
});
