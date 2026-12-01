// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { RequestArgs } from "../../../shared/llm/request.ts";
import type { RequestContext } from "../llm/context.ts";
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

describe("the Gemini overload re-request (crosscheck side finding)", () => {
    // `antiServerOverloads` re-sends a request Gemini answered `RESOURCE_EXHAUSTED`: at most
    // `requestRetrys` times, each after the backoff, and Stop ends it; before, without a wait or a bound.
    const settle = async (done: () => boolean) => {
        while (!done()) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
    const busy = () => json({ error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }, 429);

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** A request Gemini answers busy `failures` times, then with text. */
    function overloaded(options: {
        failures: number;
        retries?: number;
        anti?: boolean;
        streaming?: boolean;
        controller?: AbortController;
        reportRetry?: RequestContext["reportRetry"];
    }) {
        const { failures, retries = 2, anti = true, streaming = false, controller } = options;
        const state = { sent: 0, ended: false };
        const pending = run({
            settings: {
                preset: { aiModel: "gemini-2.5-flash" },
                providers: {
                    requestRetrys: retries,
                    antiServerOverloads: anti,
                    ...(streaming ? { useStreaming: true } : {}),
                },
            },
            arg: { ...prompt(), useStreaming: streaming },
            controller,
            reportRetry: options.reportRetry,
            upstream: () => {
                state.sent += 1;
                if (state.sent <= failures) {
                    return busy();
                }
                const answer = { candidates: [{ content: { parts: [{ text: "ok now" }] } }] };
                return streaming ? sse([answer]) : json(answer);
            },
        }).finally(() => {
            state.ended = true;
        });
        const waiting = async () => {
            await settle(() => state.ended || vi.getTimerCount() > 0);
            return state.sent;
        };
        return { state, pending, waiting };
    }

    for (const streaming of [false, true]) {
        const label = streaming ? "streaming" : "buffered";

        it(`re-sends after 1 s, then 2 s, and gives up as the original failure once requestRetrys is used (${label})`, async () => {
            const { pending, waiting } = overloaded({ failures: 10, retries: 2, streaming });
            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(999);
            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1999);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(1);
            const recorded = await pending;
            expect(recorded.calls).toHaveLength(3);
            expect(recorded.result).toMatchObject({ type: "fail", failByServerError: true });
            expect(JSON.stringify(recorded.result)).toContain("RESOURCE_EXHAUSTED");
            expect(vi.getTimerCount()).toBe(0);
        });
    }

    it("reports one overload resend when its delay ends, before the second provider request", async () => {
        const reportRetry = vi.fn(() => {
            expect(state.sent).toBe(1);
        });
        const { state, pending, waiting } = overloaded({ failures: 1, reportRetry });
        expect(await waiting()).toBe(1);
        expect(reportRetry).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(999);
        expect(reportRetry).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        const recorded = await pending;
        expect(recorded.calls).toHaveLength(2);
        expect(recorded.result).toEqual({ type: "success", result: "ok now" });
        expect(reportRetry).toHaveBeenCalledTimes(1);
    });

    it("answers from the re-request that gets through", async () => {
        const { pending, waiting } = overloaded({ failures: 1, retries: 2 });
        expect(await waiting()).toBe(1);
        await vi.advanceTimersByTimeAsync(1000);
        const recorded = await pending;
        expect(recorded.calls).toHaveLength(2);
        expect(recorded.result).toEqual({ type: "success", result: "ok now" });
    });

    it("sends once with the setting off, or with no retries", async () => {
        const off = await overloaded({ failures: 10, retries: 2, anti: false }).pending;
        expect(off.calls).toHaveLength(1);
        expect(off.result).toMatchObject({ type: "fail", failByServerError: true });
        const none = await overloaded({ failures: 10, retries: 0 }).pending;
        expect(none.calls).toHaveLength(1);
        expect(none.result).toMatchObject({ type: "fail", failByServerError: true });
        expect(vi.getTimerCount()).toBe(0);
    });

    it("sends nothing more once Stop ends the wait", async () => {
        const controller = new AbortController();
        const { pending, waiting } = overloaded({ failures: 10, retries: 2, controller });
        expect(await waiting()).toBe(1);
        controller.abort();
        const recorded = await pending;
        expect(recorded.calls).toHaveLength(1);
        expect(recorded.result).toMatchObject({ type: "fail", failByServerError: true });
        expect(vi.getTimerCount()).toBe(0);
    });
});
