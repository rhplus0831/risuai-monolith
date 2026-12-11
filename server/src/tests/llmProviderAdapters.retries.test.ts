// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { RequestArgs } from "../../../shared/llm/request.ts";
import type { RequestContext } from "../llm/context.ts";
import { requestChatDataOuter as runOuterRequest } from "../llm/outer.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import {
    ANTHROPIC_MESSAGES,
    chat,
    createAdapterRuns,
    GOOGLE_BODY,
    json,
    prompt,
    ROLL_DICE,
    type Settings,
    sse,
} from "./llmProviderAdaptersHarness.ts";

// Provider retry behavior, whitespace-only system prompts, and Gemini signature inlays.

/** The deterministic ids: the adapters name inlays through `node:crypto`'s `randomUUID`. */
const ids = vi.hoisted(() => ({ next: 0 }));
const nextId = () => `id-${++ids.next}`;
vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    const randomUUID = () => nextId();
    return { ...actual, default: { ...actual, randomUUID }, randomUUID };
});

const { run } = createAdapterRuns(ids);

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

// PocketRisu's shared-code fixes that applied here (`docs/reports/surveys/pocketrisu-fix-crosscheck.md`).
describe("a whitespace-only system prompt (crosscheck row 2)", () => {
    const blankSystem = (): RequestArgs => ({
        ...prompt(),
        formated: [{ role: "system", content: " \n\t " }, ...prompt().formated.slice(1)],
    });

    it("is left out of the Anthropic body, which would carry an empty `system`", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" } },
            arg: blankSystem(),
            upstream: () => json({ content: [{ type: "text", text: "claude says" }] }),
        });
        expect(recorded.calls).toHaveLength(1);
        expect(recorded.calls[0].body).not.toHaveProperty("system");
        expect((recorded.calls[0].body as { messages: unknown }).messages).toEqual(ANTHROPIC_MESSAGES);
    });

    it("is left out of the Google body, which would carry a blank `systemInstruction`", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: blankSystem(),
            upstream: () => json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
        });
        const { systemInstruction: _, ...rest } = GOOGLE_BODY;
        expect(recorded.calls.map((call) => call.body)).toEqual([rest]);
    });
});

describe("Gemini signature inlays", () => {
    const model = "gemini-2.5-flash";
    const enabled: Settings = { preset: { aiModel: model }, providers: { saveSignatures: true } };
    const reply = (parts: unknown[]) => json({ candidates: [{ content: { parts } }] });
    const signature = (token: string) => ({
        source: model,
        sourceFormat: LLMFormat.GoogleCloud,
        signatures: [{ type: "text", content: token }],
    });

    it("saves the buffered provider token after JSON extraction and replays the store's raw JSON only while enabled", async () => {
        const saved = await run({
            settings: enabled,
            arg: { ...prompt(), schema: "interface Answer {\n  answer: string\n}", extractJson: "answer" },
            upstream: () => reply([{ text: '{"answer":"Hello"}', thoughtSignature: "opaque-token+/=" }]),
        });
        expect(saved.inlays).toEqual([{ kind: "signature", id: "id-1", signature: signature("opaque-token+/=") }]);
        expect(saved.result).toEqual({ type: "success", result: "Hello{{inlayeddata::id-1}}" });

        // The assembly boundary's signature multimodal contains the store's raw JSON text,
        // despite the field's historical name `base64`. This is a save-then-replay adapter test.
        const stored = saved.inlays[0] as { signature: Parameters<RequestContext["inlays"]["saveSignature"]>[1] };
        for (const saveSignatures of [true, false]) {
            const replayed = await run({
                settings: { ...enabled, providers: { saveSignatures } },
                arg: {
                    bias: {},
                    useStreaming: false,
                    formated: [
                        { role: "user", content: "Hello" },
                        {
                            role: "assistant",
                            content: "Hello",
                            multimodals: [{ type: "signature", base64: JSON.stringify(stored.signature) }],
                        },
                        { role: "user", content: "Continue" },
                    ],
                },
                upstream: () => reply([{ text: "Next", thoughtSignature: "next-token" }]),
            });
            expect(replayed.calls).toHaveLength(1);
            expect(replayed.calls[0].body).toMatchObject({
                contents: [
                    { role: "user", parts: [{ text: "Hello" }] },
                    {
                        role: "model",
                        parts: [
                            { text: "Hello" },
                            ...(saveSignatures ? [{ thought: true, thoughtSignature: "opaque-token+/=" }] : []),
                        ],
                    },
                    { role: "user", parts: [{ text: "Continue" }] },
                ],
            });
            expect(replayed.result).toEqual({
                type: "success",
                result: saveSignatures ? "Next{{inlayeddata::id-1}}" : "Next",
            });
            expect(replayed.inlays).toEqual(
                saveSignatures ? [{ kind: "signature", id: "id-1", signature: signature("next-token") }] : [],
            );
        }
    });

    it("appends signature-only buffered parts after all reply text without marking an unrelated part", async () => {
        const recorded = await run({
            settings: enabled,
            arg: prompt(),
            upstream: () =>
                reply([
                    { thoughtSignature: "leading-token" },
                    { text: "First" },
                    { text: "", thoughtSignature: "empty-text-token" },
                    { text: "Last" },
                ]),
        });
        expect(recorded.inlays).toEqual([
            { kind: "signature", id: "id-1", signature: signature("leading-token") },
            { kind: "signature", id: "id-2", signature: signature("empty-text-token") },
        ]);
        expect(recorded.result).toEqual({
            type: "success",
            result: "First\n\nLast{{inlayeddata::id-1}}{{inlayeddata::id-2}}",
        });
    });

    it("still fails an otherwise empty buffered reply containing only a signature", async () => {
        const recorded = await run({
            settings: enabled,
            arg: prompt(),
            upstream: () => reply([{ thoughtSignature: "lonely-token" }]),
        });
        expect(recorded.result).toMatchObject({ type: "fail", result: expect.stringContaining("Got empty response") });
    });

    it("skips malformed stored signature JSON while preserving the message and valid signature", async () => {
        const recorded = await run({
            settings: enabled,
            arg: {
                bias: {},
                useStreaming: false,
                formated: [
                    { role: "user", content: "Hello" },
                    {
                        role: "assistant",
                        content: "Previous answer",
                        multimodals: [
                            { type: "signature", base64: "{broken-json" },
                            { type: "signature", base64: JSON.stringify(signature("valid-token")) },
                        ],
                    },
                    { role: "user", content: "Continue" },
                ],
            },
            upstream: () => reply([{ text: "Continued" }]),
        });
        expect(recorded.result).toEqual({ type: "success", result: "Continued" });
        expect(recorded.calls).toHaveLength(1);
        expect(recorded.calls[0].body).toMatchObject({
            contents: [
                { role: "user", parts: [{ text: "Hello" }] },
                {
                    role: "model",
                    parts: [{ text: "Previous answer" }, { thought: true, thoughtSignature: "valid-token" }],
                },
                { role: "user", parts: [{ text: "Continue" }] },
            ],
        });
    });
});

describe("the Gemini retries after a tool call (crosscheck row 3)", () => {
    // The clock is fake (the waits), the I/O real: `settle` gives the request real turns, with no
    // wall-clock bound, until the condition holds.
    const settle = async (done: () => boolean) => {
        while (!done()) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const FUNCTION_CALL = { functionCall: { id: "fc-1", name: "rollDice", args: { sides: 6 } } };
    const busy = () => json({ error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }, 429);

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** A tool round trip whose follow-up request fails `failures` times, then answers. */
    function roundTrip(streaming: boolean, failures: number, controller?: AbortController) {
        const state = { followUps: 0, ended: false };
        const pending = run({
            settings: {
                preset: { aiModel: "gemini-2.5-flash" },
                providers: { requestRetrys: 3, ...(streaming ? { useStreaming: true } : {}) },
            },
            arg: { ...prompt(), useStreaming: streaming },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            controller,
            upstream: (call) => {
                if (!JSON.stringify(call.body).includes("functionResponse")) {
                    const first = { candidates: [{ content: { parts: [FUNCTION_CALL] } }] };
                    return streaming ? sse([first]) : json(first);
                }
                state.followUps += 1;
                if (state.followUps <= failures) {
                    return busy();
                }
                const answer = { candidates: [{ content: { parts: [{ text: "rolled a 4" }] } }] };
                return streaming ? sse([answer]) : json(answer);
            },
        }).finally(() => {
            state.ended = true;
        });
        /** Runs until the next wait is armed (or the request ended): the follow-ups sent so far. */
        const waiting = async () => {
            await settle(() => state.ended || vi.getTimerCount() > 0);
            return state.followUps;
        };
        return { state, pending, waiting };
    }

    for (const streaming of [false, true]) {
        const label = streaming ? "streaming" : "buffered";

        it(`waits 1, 2, then 4 s before each retry (${label})`, async () => {
            const { pending, waiting } = roundTrip(streaming, 3);
            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(999);
            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1999);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(await waiting()).toBe(3);
            await vi.advanceTimersByTimeAsync(3999);
            expect(await waiting()).toBe(3);
            await vi.advanceTimersByTimeAsync(1);
            const recorded = await pending;
            expect(recorded.calls).toHaveLength(5);
            expect(recorded.alerts).toEqual([]);
            const text = streaming ? JSON.stringify(recorded.chunks.at(-1)) : JSON.stringify(recorded.result);
            expect(text).toContain("rolled a 4");
        });

        it(`sends nothing more once Stop ends a wait (${label})`, async () => {
            const controller = new AbortController();
            const { state, pending, waiting } = roundTrip(streaming, 3, controller);
            expect(await waiting()).toBe(1);
            controller.abort();
            const recorded = await pending;
            expect(state.followUps).toBe(1);
            expect(recorded.calls).toHaveLength(2);
            expect(vi.getTimerCount()).toBe(0);
        });
    }
});

describe("the OpenAI and Responses retries after a tool call (crosscheck side finding)", () => {
    // The same backoff as the Gemini loops, in the four OpenAI loops: the Chat and the Responses
    // adapter, buffered and streaming. Fake clock for the waits, real I/O turns through `settle`.
    const settle = async (done: () => boolean) => {
        while (!done()) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const busy = () => json({ error: { message: "Rate limit reached", type: "rate_limit_error" } }, 429);
    const CHAT_CALL = { id: "call_1", type: "function", function: { name: "rollDice", arguments: '{"sides":6}' } };
    const RESPONSES_CALL = { type: "function_call", call_id: "fc_1", name: "rollDice", arguments: '{"sides":6}' };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("retries streaming tool replies without Content-Type and fails with the last body when retries are exhausted", async () => {
        let followUps = 0;
        let ended = false;
        const pending = run({
            settings: { providers: { useStreaming: true, requestRetrys: 2 } },
            arg: { ...prompt(), useStreaming: true },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: (call) => {
                if (!JSON.stringify(call.body).includes("tool_call_id")) {
                    return sse([
                        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...CHAT_CALL }] } }] },
                        "[DONE]",
                    ]);
                }
                followUps += 1;
                return { status: 200, body: `Missing Content-Type on tool attempt ${followUps}` };
            },
        })
            .then(
                (result) => ({ result }),
                (error: unknown) => ({ error }),
            )
            .finally(() => {
                ended = true;
            });

        for (const [attempt, delay] of [
            [1, 1000],
            [2, 2000],
        ]) {
            await settle(() => ended || vi.getTimerCount() > 0);
            expect(followUps).toBe(attempt);
            await vi.advanceTimersByTimeAsync(delay);
        }

        await settle(() => ended || vi.getTimerCount() > 0);
        expect(vi.getTimerCount()).toBe(0);
        expect(await pending).toEqual({ error: new Error("Missing Content-Type on tool attempt 3") });
        expect(followUps).toBe(3);
    });

    /** A tool round trip whose follow-up request fails `failures` times, then answers. */
    function roundTrip(
        format: "chat" | "responses",
        streaming: boolean,
        failures: number,
        controller?: AbortController,
        failResponse: () => ReturnType<typeof json> = busy,
    ) {
        const state = { followUps: 0, ended: false };
        const pending = run({
            settings: {
                preset: format === "responses" ? { customAPIFormat: LLMFormat.OpenAIResponseAPI } : {},
                providers: { requestRetrys: 3, ...(streaming ? { useStreaming: true } : {}) },
            },
            arg: { ...prompt(), useStreaming: streaming },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            controller,
            upstream: (call) => {
                const body = JSON.stringify(call.body);
                const followUp =
                    format === "chat" ? body.includes("tool_call_id") : body.includes("function_call_output");
                if (!followUp) {
                    if (format === "chat") {
                        return streaming
                            ? sse([{ choices: [{ delta: { tool_calls: [{ index: 0, ...CHAT_CALL }] } }] }, "[DONE]"])
                            : chat("", { tool_calls: [CHAT_CALL] });
                    }
                    const first = { status: "completed", output: [RESPONSES_CALL] };
                    return streaming ? sse([{ type: "response.completed", response: first }, "[DONE]"]) : json(first);
                }
                state.followUps += 1;
                if (state.followUps <= failures) {
                    return failResponse();
                }
                if (format === "chat") {
                    return streaming
                        ? sse([{ choices: [{ delta: { content: "rolled a 4" } }] }, "[DONE]"])
                        : chat("rolled a 4");
                }
                const answer = {
                    status: "completed",
                    output: [{ type: "message", content: [{ type: "output_text", text: "rolled a 4" }] }],
                };
                return streaming ? sse([{ type: "response.completed", response: answer }, "[DONE]"]) : json(answer);
            },
        }).finally(() => {
            state.ended = true;
        });
        /** Runs until the next wait is armed (or the request ended): the follow-ups sent so far. */
        const waiting = async () => {
            await settle(() => state.ended || vi.getTimerCount() > 0);
            return state.followUps;
        };
        return { state, pending, waiting };
    }

    for (const format of ["chat", "responses"] as const) {
        for (const streaming of [false, true]) {
            const label = `${format === "chat" ? "Chat" : "Responses"}, ${streaming ? "streaming" : "buffered"}`;

            it(`waits 1, 2, then 4 s before each retry (${label})`, async () => {
                const { pending, waiting } = roundTrip(format, streaming, 3);
                expect(await waiting()).toBe(1);
                await vi.advanceTimersByTimeAsync(999);
                expect(await waiting()).toBe(1);
                await vi.advanceTimersByTimeAsync(1);
                expect(await waiting()).toBe(2);
                await vi.advanceTimersByTimeAsync(1999);
                expect(await waiting()).toBe(2);
                await vi.advanceTimersByTimeAsync(1);
                expect(await waiting()).toBe(3);
                await vi.advanceTimersByTimeAsync(3999);
                expect(await waiting()).toBe(3);
                await vi.advanceTimersByTimeAsync(1);
                const recorded = await pending;
                expect(recorded.calls).toHaveLength(5);
                expect(recorded.alerts).toEqual([]);
                const text = streaming ? JSON.stringify(recorded.chunks.at(-1)) : JSON.stringify(recorded.result);
                expect(text).toContain("rolled a 4");
            });

            it(`sends nothing more once Stop ends a wait (${label})`, async () => {
                const controller = new AbortController();
                const { state, pending, waiting } = roundTrip(format, streaming, 3, controller);
                expect(await waiting()).toBe(1);
                controller.abort();
                const recorded = await pending;
                expect(state.followUps).toBe(1);
                expect(recorded.calls).toHaveLength(2);
                expect(vi.getTimerCount()).toBe(0);
            });

            it(`bypasses backoff and stops immediately on permanent follow-up failures (${label})`, async () => {
                const permanentResponses = [
                    () => json({ error: { message: "bad key", type: "authentication_error" } }, 401),
                    () => json({ error: { message: "bad param", code: "invalid_request_error" } }, 400),
                    () => json({ error: { message: "quota spent", code: "insufficient_quota" } }, 429),
                ];
                for (const permanent of permanentResponses) {
                    const { state, pending } = roundTrip(format, streaming, 3, undefined, permanent);
                    if (streaming) {
                        await expect(pending).rejects.toMatchObject({ noRetry: true });
                    } else {
                        const recorded = await pending;
                        expect(recorded.result).toMatchObject({ type: "fail", noRetry: true });
                        expect(recorded.calls).toHaveLength(2);
                    }
                    expect(state.followUps).toBe(1);
                    expect(vi.getTimerCount()).toBe(0);
                }
            });
        }
    }
});

describe("Gemini overload retries", () => {
    const busy = () => json({ error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }, 429);
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"] });
    });

    it.each([false, true])(
        "returns RESOURCE_EXHAUSTED immediately to the outer retry owner with streaming=%s",
        async (streaming) => {
            const reportRetry = vi.fn();
            const recorded = await run({
                settings: {
                    preset: { aiModel: "gemini-2.5-flash" },
                    providers: { requestRetrys: 2, antiServerOverloads: true, useStreaming: streaming },
                },
                arg: { ...prompt(), useStreaming: streaming },
                reportRetry,
                upstream: busy,
            });
            expect(recorded.calls).toHaveLength(1);
            expect(recorded.result).toMatchObject({ type: "fail", failByServerError: true });
            expect(JSON.stringify(recorded.result)).toContain("RESOURCE_EXHAUSTED");
            expect(reportRetry).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it.each([
        { anti: true, retries: 2, attempts: 5 },
        { anti: false, retries: 2, attempts: 3 },
        { anti: true, retries: 0, attempts: 1 },
        { anti: false, retries: 0, attempts: 1 },
    ])(
        "uses only the outer overload budget: anti=$anti, retries=$retries gives $attempts POSTs",
        async ({ anti, retries, attempts }) => {
            const posts: string[] = [];
            const reportRetry = vi.fn();
            const pending = runOuterRequest(prompt(), "model", {
                db: normalizeProviders({ requestRetrys: retries, antiServerOverloads: anti }),
                signal: new AbortController().signal,
                reportRetry,
                attempt: async (arg) => {
                    const recorded = await run({
                        settings: {
                            preset: { aiModel: "gemini-2.5-flash" },
                            providers: { requestRetrys: retries, antiServerOverloads: anti },
                        },
                        arg,
                        upstream: (call) => {
                            posts.push(call.method);
                            return busy();
                        },
                    });
                    return recorded.result as requestDataResponse;
                },
            });
            await vi.runAllTimersAsync();
            expect(await pending).toMatchObject({ type: "fail", failByServerError: true });
            expect(posts).toEqual(Array(attempts).fill("POST"));
            expect(reportRetry).toHaveBeenCalledTimes(attempts - 1);
            expect(vi.getTimerCount()).toBe(0);
        },
    );
});

describe("Anthropic buffered tool follow-up retries", () => {
    const settle = async (done: () => boolean) => {
        while (!done()) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const TOOL_USE_1 = { type: "tool_use", id: "tool-1", name: "rollDice", input: { sides: 6 } };
    const TOOL_USE_2 = { type: "tool_use", id: "tool-2", name: "rollDice", input: { sides: 20 } };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function runAnthropicOuter(options: {
        requestRetrys: number;
        antiServerOverloads?: boolean;
        minResponseLengthModel?: number;
        controller?: AbortController;
        upstream: (call: { body: unknown }, followUpCount: number) => ReturnType<typeof json>;
    }) {
        const state = {
            outerAttempts: 0,
            followUps: 0,
            ended: false,
            upstreamCalls: [] as unknown[],
            allToolCalls: [] as unknown[],
        };
        const reportRetry = vi.fn();
        const controller = options.controller ?? new AbortController();
        const providers = normalizeProviders({
            requestRetrys: options.requestRetrys,
            antiServerOverloads: options.antiServerOverloads ?? false,
            minResponseLengthModel: options.minResponseLengthModel ?? 0,
        });
        const pending = runOuterRequest(prompt(), "model", {
            db: providers,
            signal: controller.signal,
            reportRetry,
            attempt: async (arg) => {
                state.outerAttempts += 1;
                const recorded = await run({
                    settings: {
                        preset: { aiModel: "claude-sonnet-4-5-20250929" },
                        providers: {
                            requestRetrys: options.requestRetrys,
                            antiServerOverloads: options.antiServerOverloads ?? false,
                        },
                    },
                    arg,
                    tools: [ROLL_DICE],
                    toolAnswer: [{ type: "text", text: "4" }],
                    controller,
                    reportRetry,
                    upstream: (call) => {
                        state.upstreamCalls.push(call.body);
                        const bodyText = JSON.stringify(call.body);
                        if (bodyText.includes("tool_result")) {
                            state.followUps += 1;
                        }
                        return options.upstream(call, state.followUps);
                    },
                });
                state.allToolCalls.push(...recorded.toolCalls);
                return recorded.result as requestDataResponse;
            },
        }).finally(() => {
            state.ended = true;
        });

        const waiting = async () => {
            await settle(() => state.ended || vi.getTimerCount() > 0);
            return state.followUps;
        };

        return { state, reportRetry, pending, waiting };
    }

    it.each([
        {
            name: "529 overloaded",
            failResponse: () => json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529),
        },
        {
            name: "500 api_error",
            failResponse: () => json({ error: { type: "api_error", message: "Internal error" } }, 500),
        },
        {
            name: "200 empty content",
            failResponse: () => json({ content: [] }, 200),
        },
    ])(
        "recovers from transient $name follow-ups with 1s/2s/4s backoff without re-running tools",
        async ({ failResponse }) => {
            const { state, reportRetry, pending, waiting } = runAnthropicOuter({
                requestRetrys: 3,
                minResponseLengthModel: 5,
                upstream: (_call, followUps) => {
                    if (followUps === 0) return json({ content: [TOOL_USE_1] });
                    if (followUps <= 3) return failResponse();
                    return json({ content: [{ type: "text", text: "rolled a 4" }] });
                },
            });

            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(999);
            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1999);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(await waiting()).toBe(3);
            await vi.advanceTimersByTimeAsync(3999);
            expect(await waiting()).toBe(3);
            await vi.advanceTimersByTimeAsync(1);

            const result = await pending;
            expect(result).toEqual({ type: "success", result: "rolled a 4" });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
            expect(state.upstreamCalls).toHaveLength(5);
            expect(reportRetry).toHaveBeenCalledTimes(3);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it.each([
        {
            name: "529 overloaded",
            failResponse: () => json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529),
            expectOverload: true,
        },
        {
            name: "500 api_error",
            failResponse: () => json({ error: { type: "api_error", message: "Internal error" } }, 500),
            expectOverload: false,
        },
        {
            name: "200 empty content",
            failResponse: () => json({ content: [] }, 200),
            expectOverload: false,
        },
    ])(
        "returns noRetry when $name follow-ups exhaust retries without outer re-send",
        async ({ failResponse, expectOverload }) => {
            const { state, reportRetry, pending, waiting } = runAnthropicOuter({
                requestRetrys: 2,
                antiServerOverloads: true,
                minResponseLengthModel: 10,
                upstream: (_call, followUps) => {
                    if (followUps === 0) return json({ content: [TOOL_USE_1] });
                    return failResponse();
                },
            });

            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(2000);

            const result = await pending;
            expect(result).toMatchObject({ type: "fail", noRetry: true });
            if (expectOverload) {
                expect(result).toMatchObject({ failByServerError: true });
            }
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
            expect(state.upstreamCalls).toHaveLength(4);
            expect(reportRetry).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it.each([
        {
            name: "400 invalid_request_error",
            failResponse: () => json({ error: { type: "invalid_request_error", message: "bad param" } }, 400),
        },
        {
            name: "401 authentication_error",
            failResponse: () => json({ error: { type: "authentication_error", message: "bad key" } }, 401),
        },
        {
            name: "429 insufficient_quota",
            failResponse: () => json({ error: { type: "insufficient_quota", message: "quota spent" } }, 429),
        },
    ])("stops immediately with noRetry on permanent follow-up $name", async ({ failResponse }) => {
        const { state, reportRetry, pending } = runAnthropicOuter({
            requestRetrys: 3,
            upstream: (_call, followUps) => {
                if (followUps === 0) return json({ content: [TOOL_USE_1] });
                return failResponse();
            },
        });

        const result = await pending;
        expect(result).toMatchObject({ type: "fail", noRetry: true });
        expect(state.outerAttempts).toBe(1);
        expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
        expect(state.upstreamCalls).toHaveLength(2);
        expect(reportRetry).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops follow-up retries immediately on abort in both direct and outer calls", async () => {
        // Direct call returns `{ type: "fail", noRetry: true }` and stops fetching.
        {
            const controller = new AbortController();
            const state = { followUps: 0, ended: false };
            const pending = run({
                settings: {
                    preset: { aiModel: "claude-sonnet-4-5-20250929" },
                    providers: { requestRetrys: 3 },
                },
                arg: prompt(),
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                controller,
                upstream: (call) => {
                    if (!JSON.stringify(call.body).includes("tool_result")) {
                        return json({ content: [TOOL_USE_1] });
                    }
                    state.followUps += 1;
                    return json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529);
                },
            }).finally(() => {
                state.ended = true;
            });

            await settle(() => state.ended || vi.getTimerCount() > 0);
            expect(state.followUps).toBe(1);
            controller.abort();
            const recorded = await pending;
            expect(recorded.result).toMatchObject({ type: "fail", noRetry: true });
            expect(recorded.calls).toHaveLength(2);
            expect(recorded.toolCalls).toHaveLength(1);
            expect(vi.getTimerCount()).toBe(0);
        }

        // Outer call ends cleanly with `Aborted` without running another outer attempt.
        {
            const controller = new AbortController();
            const { state, pending, waiting } = runAnthropicOuter({
                requestRetrys: 3,
                controller,
                upstream: (_call, followUps) => {
                    if (followUps === 0) return json({ content: [TOOL_USE_1] });
                    return json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529);
                },
            });

            expect(await waiting()).toBe(1);
            controller.abort();
            const result = await pending;
            expect(result).toEqual({ type: "fail", result: "Aborted" });
            expect(state.outerAttempts).toBe(1);
            expect(state.followUps).toBe(1);
            expect(state.upstreamCalls).toHaveLength(2);
            expect(state.allToolCalls).toHaveLength(1);
            expect(vi.getTimerCount()).toBe(0);
        }
    });

    it("handles multi-round tool chains across transient failures and Round 2 exhaustion", async () => {
        // Part A: Round 1 recovers after 529, Round 2 recovers after 500 -> both tools run once.
        {
            let round1Calls = 0;
            let round2Calls = 0;
            const { state, reportRetry, pending } = runAnthropicOuter({
                requestRetrys: 2,
                upstream: (call) => {
                    const body = JSON.stringify(call.body);
                    if (!body.includes("tool-1")) {
                        return json({ content: [TOOL_USE_1] });
                    }
                    if (!body.includes("tool-2")) {
                        round1Calls += 1;
                        if (round1Calls === 1) {
                            return json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529);
                        }
                        return json({ content: [TOOL_USE_2] });
                    }
                    round2Calls += 1;
                    if (round2Calls === 1) {
                        return json({ error: { type: "api_error", message: "Internal error" } }, 500);
                    }
                    return json({ content: [{ type: "text", text: "both rolled" }] });
                },
            });

            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);
            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);

            expect(await pending).toEqual({ type: "success", result: "both rolled" });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([
                { name: "rollDice", args: { sides: 6 } },
                { name: "rollDice", args: { sides: 20 } },
            ]);
            expect(state.upstreamCalls).toHaveLength(5);
            expect(reportRetry).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        }

        // Part B: Round 2 exhausts retries -> returns `noRetry: true` without re-running Round 0/1.
        {
            let round1Calls = 0;
            const { state, reportRetry, pending } = runAnthropicOuter({
                requestRetrys: 1,
                upstream: (call) => {
                    const body = JSON.stringify(call.body);
                    if (!body.includes("tool-1")) {
                        return json({ content: [TOOL_USE_1] });
                    }
                    if (!body.includes("tool-2")) {
                        round1Calls += 1;
                        if (round1Calls === 1) {
                            return json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529);
                        }
                        return json({ content: [TOOL_USE_2] });
                    }
                    return json({ error: { type: "api_error", message: "Still failing" } }, 500);
                },
            });

            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);
            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);

            expect(await pending).toMatchObject({ type: "fail", noRetry: true });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([
                { name: "rollDice", args: { sides: 6 } },
                { name: "rollDice", args: { sides: 20 } },
            ]);
            expect(state.upstreamCalls).toHaveLength(5);
            expect(reportRetry).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        }
    });

    it("delegates Round 0 failures to requestChatDataOuter with abortSignal propagation", async () => {
        // Direct run returns Round 0 overload without internal retries or noRetry.
        {
            const reportRetry = vi.fn();
            const recorded = await run({
                settings: {
                    preset: { aiModel: "claude-sonnet-4-5-20250929" },
                    providers: { requestRetrys: 2, antiServerOverloads: true },
                },
                arg: prompt(),
                tools: [ROLL_DICE],
                reportRetry,
                upstream: () => json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529),
            });
            expect(recorded.calls).toHaveLength(1);
            expect(recorded.result).toMatchObject({ type: "fail", failByServerError: true });
            expect((recorded.result as requestDataResponse & { noRetry?: boolean }).noRetry).toBeUndefined();
            expect(reportRetry).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        }

        // Round 0 transient 529 retries via outer loop up to `requestRetrys` and recovers on call 3.
        {
            let calls = 0;
            const { state, reportRetry, pending } = runAnthropicOuter({
                requestRetrys: 2,
                antiServerOverloads: false,
                upstream: () => {
                    calls += 1;
                    if (calls <= 2) {
                        return json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529);
                    }
                    return json({ content: [{ type: "text", text: "ok" }] });
                },
            });
            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);
            await settle(() => state.ended || vi.getTimerCount() > 0);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await pending).toEqual({ type: "success", result: "ok" });
            expect(state.outerAttempts).toBe(3);
            expect(state.upstreamCalls).toHaveLength(3);
            expect(reportRetry).toHaveBeenCalledTimes(2);
        }

        // Round 0 permanent 401 carries `noRetry: true` so the outer loop stops immediately.
        {
            const { state, reportRetry, pending } = runAnthropicOuter({
                requestRetrys: 2,
                upstream: () => json({ error: { type: "authentication_error", message: "bad key" } }, 401),
            });
            expect(await pending).toMatchObject({ type: "fail", noRetry: true });
            expect(state.outerAttempts).toBe(1);
            expect(state.upstreamCalls).toHaveLength(1);
            expect(reportRetry).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        }
    });
});

describe("OpenAI Responses buffered tool follow-up exhaustion and multi-round retries", () => {
    const settle = async (done: () => boolean) => {
        while (!done()) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const busy = () => json({ error: { message: "Rate limit reached", type: "rate_limit_error" } }, 429);
    const callItem = (callId: string, sides: number) => ({
        type: "function_call",
        call_id: callId,
        name: "rollDice",
        arguments: JSON.stringify({ sides }),
    });

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function runResponsesOuter(options: {
        requestRetrys: number;
        minResponseLengthModel?: number;
        upstream: (call: { body: unknown }) => ReturnType<typeof json>;
    }) {
        const state = {
            outerAttempts: 0,
            followUps: 0,
            ended: false,
            upstreamCalls: [] as unknown[],
            allToolCalls: [] as unknown[],
        };
        const reportRetry = vi.fn();
        const controller = new AbortController();
        const providers = normalizeProviders({
            requestRetrys: options.requestRetrys,
            minResponseLengthModel: options.minResponseLengthModel ?? 0,
        });
        const pending = runOuterRequest(prompt(), "model", {
            db: providers,
            signal: controller.signal,
            reportRetry,
            attempt: async (arg) => {
                state.outerAttempts += 1;
                const recorded = await run({
                    settings: {
                        preset: { customAPIFormat: LLMFormat.OpenAIResponseAPI },
                        providers: { requestRetrys: options.requestRetrys },
                    },
                    arg: { ...arg, useStreaming: false },
                    tools: [ROLL_DICE],
                    toolAnswer: [{ type: "text", text: "4" }],
                    controller,
                    reportRetry,
                    upstream: (call) => {
                        state.upstreamCalls.push(call.body);
                        if (JSON.stringify(call.body).includes("function_call_output")) {
                            state.followUps += 1;
                        }
                        return options.upstream(call);
                    },
                });
                state.allToolCalls.push(...recorded.toolCalls);
                return recorded.result as requestDataResponse;
            },
        }).finally(() => {
            state.ended = true;
        });

        return { state, reportRetry, pending };
    }

    it("returns noRetry on single-round buffered follow-up exhaustion without outer re-send", async () => {
        const { state, reportRetry, pending } = runResponsesOuter({
            requestRetrys: 2,
            minResponseLengthModel: 10,
            upstream: (call) => {
                if (!JSON.stringify(call.body).includes("fc_1")) {
                    return json({ status: "completed", output: [callItem("fc_1", 6)] });
                }
                return busy();
            },
        });

        await settle(() => state.ended || vi.getTimerCount() > 0);
        expect(state.followUps).toBe(1);
        await vi.advanceTimersByTimeAsync(1000);
        await settle(() => state.ended || vi.getTimerCount() > 0);
        expect(state.followUps).toBe(2);
        await vi.advanceTimersByTimeAsync(2000);

        const result = await pending;
        expect(result).toMatchObject({ type: "fail", noRetry: true });
        expect(state.outerAttempts).toBe(1);
        expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
        expect(state.upstreamCalls).toHaveLength(4);
        expect(reportRetry).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops cleanly on Round 2 follow-up exhaustion without retrying Round 1 or re-running tools", async () => {
        const { state, reportRetry, pending } = runResponsesOuter({
            requestRetrys: 1,
            upstream: (call) => {
                const body = JSON.stringify(call.body);
                if (!body.includes("fc_1")) {
                    return json({ status: "completed", output: [callItem("fc_1", 6)] });
                }
                if (!body.includes("fc_2")) {
                    return json({ status: "completed", output: [callItem("fc_2", 20)] });
                }
                return busy();
            },
        });

        await settle(() => state.ended || vi.getTimerCount() > 0);
        await vi.advanceTimersByTimeAsync(1000);

        const result = await pending;
        expect(result).toMatchObject({ type: "fail", noRetry: true });
        expect(state.outerAttempts).toBe(1);
        expect(state.allToolCalls).toEqual([
            { name: "rollDice", args: { sides: 6 } },
            { name: "rollDice", args: { sides: 20 } },
        ]);
        expect(state.upstreamCalls).toHaveLength(4);
        expect(reportRetry).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("recovers across a two-round tool chain while preserving assistant text prefixes", async () => {
        let round1Calls = 0;
        let round2Calls = 0;
        const { state, reportRetry, pending } = runResponsesOuter({
            requestRetrys: 1,
            upstream: (call) => {
                const body = JSON.stringify(call.body);
                if (!body.includes("fc_1")) {
                    return json({
                        status: "completed",
                        output: [
                            { type: "message", content: [{ type: "output_text", text: "Step 1" }] },
                            callItem("fc_1", 6),
                        ],
                    });
                }
                if (!body.includes("fc_2")) {
                    round1Calls += 1;
                    if (round1Calls === 1) return busy();
                    return json({
                        status: "completed",
                        output: [
                            { type: "message", content: [{ type: "output_text", text: "Step 2" }] },
                            callItem("fc_2", 20),
                        ],
                    });
                }
                round2Calls += 1;
                if (round2Calls === 1) return busy();
                return json({
                    status: "completed",
                    output: [{ type: "message", content: [{ type: "output_text", text: "Done" }] }],
                });
            },
        });

        await settle(() => state.ended || vi.getTimerCount() > 0);
        await vi.advanceTimersByTimeAsync(1000);
        await settle(() => state.ended || vi.getTimerCount() > 0);
        await vi.advanceTimersByTimeAsync(1000);

        expect(await pending).toEqual({ type: "success", result: "Step 1\n\nStep 2\n\nDone" });
        expect(state.outerAttempts).toBe(1);
        expect(state.allToolCalls).toEqual([
            { name: "rollDice", args: { sides: 6 } },
            { name: "rollDice", args: { sides: 20 } },
        ]);
        expect(state.upstreamCalls).toHaveLength(5);
        expect(reportRetry).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });
});
