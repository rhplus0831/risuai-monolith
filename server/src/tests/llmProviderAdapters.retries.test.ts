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

const activeRequests = new Set<AbortController>();

/** The scripted transport returns each reply synchronously. Once it has answered a follow-up,
 * drain its response handlers at the current fake time before checking the retry boundary. */
function followUpClock<S extends { followUps: number }>(state: S, controller = new AbortController()) {
    activeRequests.add(controller);
    let release!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
        release = resolve;
    });
    controller.signal.addEventListener("abort", release, { once: true });
    function answered() {
        release();
        return ++state.followUps;
    }
    async function waiting() {
        await firstResponse;
        controller.signal.throwIfAborted();
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.getTimerCount(), "expected a retry wait after the scripted response").toBeGreaterThan(0);
        return state.followUps;
    }
    function track<T>(pending: Promise<T>) {
        const finish = () => {
            activeRequests.delete(controller);
            controller.signal.removeEventListener("abort", release);
            release();
        };
        void pending.then(finish, finish);
        return { state, pending, waiting };
    }
    return { controller, answered, track };
}

async function expectRetryDelays(waiting: () => Promise<number>) {
    for (const [followUps, delay] of [
        [1, 1000],
        [2, 2000],
        [3, 4000],
    ]) {
        expect(await waiting()).toBe(followUps);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(await waiting()).toBe(followUps);
        await vi.advanceTimersByTimeAsync(1);
    }
    expect(vi.getTimerCount()).toBe(0);
}

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
    for (const controller of activeRequests) controller.abort();
    activeRequests.clear();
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
    const FUNCTION_CALL = { functionCall: { id: "fc-1", name: "rollDice", args: { sides: 6 } } };
    const busy = () => json({ error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }, 429);

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    /** A tool round trip whose follow-up request fails `failures` times, then answers. */
    function roundTrip(streaming: boolean, failures: number, controller?: AbortController) {
        const clock = followUpClock({ followUps: 0 }, controller);
        const pending = run({
            settings: {
                preset: { aiModel: "gemini-2.5-flash" },
                providers: { requestRetrys: 3, ...(streaming ? { useStreaming: true } : {}) },
            },
            arg: { ...prompt(), useStreaming: streaming },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            controller: clock.controller,
            upstream: (call) => {
                if (!JSON.stringify(call.body).includes("functionResponse")) {
                    const first = { candidates: [{ content: { parts: [FUNCTION_CALL] } }] };
                    return streaming ? sse([first]) : json(first);
                }
                if (clock.answered() <= failures) {
                    return busy();
                }
                const answer = { candidates: [{ content: { parts: [{ text: "rolled a 4" }] } }] };
                return streaming ? sse([answer]) : json(answer);
            },
        });
        return clock.track(pending);
    }

    for (const streaming of [false, true]) {
        const label = streaming ? "streaming" : "buffered";

        it(`waits 1, 2, then 4 s before each retry (${label})`, async () => {
            const { pending, waiting } = roundTrip(streaming, 3);
            await expectRetryDelays(waiting);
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
    // adapter, buffered and streaming.
    const busy = () => json({ error: { message: "Rate limit reached", type: "rate_limit_error" } }, 429);
    const CHAT_CALL = { id: "call_1", type: "function", function: { name: "rollDice", arguments: '{"sides":6}' } };
    const RESPONSES_CALL = { type: "function_call", call_id: "fc_1", name: "rollDice", arguments: '{"sides":6}' };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    it("retries streaming tool replies without Content-Type and fails with the last body when retries are exhausted", async () => {
        const clock = followUpClock({ followUps: 0 });
        const pending = run({
            controller: clock.controller,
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
                return { status: 200, body: `Missing Content-Type on tool attempt ${clock.answered()}` };
            },
        });
        const { state, waiting } = clock.track(pending);

        for (const [attempt, delay] of [
            [1, 1000],
            [2, 2000],
        ]) {
            expect(await waiting()).toBe(attempt);
            await vi.advanceTimersByTimeAsync(delay);
        }

        expect(vi.getTimerCount()).toBe(0);
        await expect(pending).rejects.toEqual(new Error("Missing Content-Type on tool attempt 3"));
        expect(state.followUps).toBe(3);
    });

    /** A tool round trip whose follow-up request fails `failures` times, then answers. */
    function roundTrip(
        format: "chat" | "responses",
        streaming: boolean,
        failures: number,
        controller?: AbortController,
        failResponse: () => ReturnType<typeof json> = busy,
    ) {
        const clock = followUpClock({ followUps: 0 }, controller);
        const pending = run({
            settings: {
                preset: format === "responses" ? { customAPIFormat: LLMFormat.OpenAIResponseAPI } : {},
                providers: { requestRetrys: 3, ...(streaming ? { useStreaming: true } : {}) },
            },
            arg: { ...prompt(), useStreaming: streaming },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            controller: clock.controller,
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
                if (clock.answered() <= failures) {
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
        });
        return clock.track(pending);
    }

    for (const format of ["chat", "responses"] as const) {
        for (const streaming of [false, true]) {
            const label = `${format === "chat" ? "Chat" : "Responses"}, ${streaming ? "streaming" : "buffered"}`;

            it(`waits 1, 2, then 4 s before each retry (${label})`, async () => {
                const { pending, waiting } = roundTrip(format, streaming, 3);
                await expectRetryDelays(waiting);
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

function runToolFollowUpOuter(
    provider: "anthropic" | "responses",
    options: {
        requestRetrys: number;
        antiServerOverloads?: boolean;
        minResponseLengthModel?: number;
        controller?: AbortController;
        arg?: Partial<RequestArgs>;
        upstream: (call: { body: unknown }, followUpCount: number) => ReturnType<typeof json>;
    },
) {
    const state = {
        outerAttempts: 0,
        followUps: 0,
        upstreamCalls: [] as unknown[],
        allToolCalls: [] as unknown[],
    };
    const reportRetry = vi.fn();
    const clock = followUpClock(state, options.controller);
    const { controller } = clock;
    const providers = normalizeProviders({
        requestRetrys: options.requestRetrys,
        antiServerOverloads: options.antiServerOverloads ?? false,
        minResponseLengthModel: options.minResponseLengthModel ?? 0,
    });
    const followUpMarker = provider === "anthropic" ? "tool_result" : "function_call_output";
    const preset: Settings["preset"] =
        provider === "anthropic"
            ? { aiModel: "claude-sonnet-4-5-20250929" }
            : { customAPIFormat: LLMFormat.OpenAIResponseAPI };

    const pending = runOuterRequest({ ...prompt(), ...options.arg }, "model", {
        db: providers,
        signal: controller.signal,
        reportRetry,
        attempt: async (arg) => {
            state.outerAttempts += 1;
            const recorded = await run({
                settings: {
                    preset,
                    providers: {
                        requestRetrys: options.requestRetrys,
                        antiServerOverloads: options.antiServerOverloads ?? false,
                    },
                },
                arg: provider === "responses" ? { ...arg, useStreaming: false } : arg,
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                controller,
                reportRetry,
                upstream: (call) => {
                    state.upstreamCalls.push(call.body);
                    if (JSON.stringify(call.body).includes(followUpMarker)) {
                        clock.answered();
                    }
                    return options.upstream(call, state.followUps);
                },
            });
            state.allToolCalls.push(...recorded.toolCalls);
            return recorded.result as requestDataResponse;
        },
    });
    return { ...clock.track(pending), reportRetry };
}

const ANTHROPIC_TOOL_1 = { type: "tool_use", id: "tool-1", name: "rollDice", input: { sides: 6 } };
const ANTHROPIC_TOOL_2 = { type: "tool_use", id: "tool-2", name: "rollDice", input: { sides: 20 } };
const responsesCallItem = (callId: string, sides: number) => ({
    type: "function_call",
    call_id: callId,
    name: "rollDice",
    arguments: JSON.stringify({ sides }),
});

describe.each([
    {
        label: "Anthropic",
        provider: "anthropic" as const,
        id1: "tool-1",
        id2: "tool-2",
        round1: () => json({ content: [ANTHROPIC_TOOL_1] }),
        round2: () => json({ content: [ANTHROPIC_TOOL_2] }),
        finalReply: () => json({ content: [{ type: "text", text: "both rolled" }] }),
        expectedMultiRound: "both rolled",
        fail1: () => json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529),
        fail2: () => json({ error: { type: "api_error", message: "Internal error" } }, 500),
    },
    {
        label: "OpenAI Responses",
        provider: "responses" as const,
        id1: "fc_1",
        id2: "fc_2",
        round1: () =>
            json({
                status: "completed",
                output: [
                    { type: "message", content: [{ type: "output_text", text: "Step 1" }] },
                    responsesCallItem("fc_1", 6),
                ],
            }),
        round2: () =>
            json({
                status: "completed",
                output: [
                    { type: "message", content: [{ type: "output_text", text: "Step 2" }] },
                    responsesCallItem("fc_2", 20),
                ],
            }),
        finalReply: () =>
            json({
                status: "completed",
                output: [{ type: "message", content: [{ type: "output_text", text: "Done" }] }],
            }),
        expectedMultiRound: "Step 1\n\nStep 2\n\nDone",
        fail1: () => json({ error: { message: "Rate limit reached", type: "rate_limit_error" } }, 429),
        fail2: () => json({ error: { message: "Rate limit reached", type: "rate_limit_error" } }, 429),
    },
])(
    "$label buffered tool follow-up exhaustion and multi-round retries",
    ({ provider, id1, id2, round1, round2, finalReply, expectedMultiRound, fail1, fail2 }) => {
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        });

        it("returns noRetry on single-round buffered follow-up exhaustion without outer re-send", async () => {
            const { state, reportRetry, pending, waiting } = runToolFollowUpOuter(provider, {
                requestRetrys: 2,
                minResponseLengthModel: 10,
                upstream: (call) => (!JSON.stringify(call.body).includes(id1) ? round1() : fail1()),
            });

            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await waiting()).toBe(2);
            await vi.advanceTimersByTimeAsync(2000);

            expect(await pending).toMatchObject({ type: "fail", noRetry: true });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
            expect(state.upstreamCalls).toHaveLength(4);
            expect(reportRetry).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("recovers across a two-round tool chain without re-running tools", async () => {
            let round1Calls = 0;
            let round2Calls = 0;
            const { state, reportRetry, pending, waiting } = runToolFollowUpOuter(provider, {
                requestRetrys: 1,
                arg: { rememberToolUsage: false },
                upstream: (call) => {
                    const body = JSON.stringify(call.body);
                    if (!body.includes(id1)) return round1();
                    if (!body.includes(id2)) {
                        return ++round1Calls === 1 ? fail1() : round2();
                    }
                    return ++round2Calls === 1 ? fail2() : finalReply();
                },
            });

            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await waiting()).toBe(3);
            await vi.advanceTimersByTimeAsync(1000);

            expect(await pending).toEqual({ type: "success", result: expectedMultiRound });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([
                { name: "rollDice", args: { sides: 6 } },
                { name: "rollDice", args: { sides: 20 } },
            ]);
            expect(state.upstreamCalls).toHaveLength(5);
            expect(reportRetry).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("stops with noRetry on Round 2 exhaustion without re-running earlier rounds", async () => {
            let round1Calls = 0;
            const { state, reportRetry, pending, waiting } = runToolFollowUpOuter(provider, {
                requestRetrys: 1,
                upstream: (call) => {
                    const body = JSON.stringify(call.body);
                    if (!body.includes(id1)) return round1();
                    if (!body.includes(id2)) {
                        return ++round1Calls === 1 ? fail1() : round2();
                    }
                    return fail2();
                },
            });

            expect(await waiting()).toBe(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(await waiting()).toBe(3);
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
        });
    },
);

describe("Anthropic buffered tool follow-up status matrix and abort", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    const transientStatuses = [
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
    ];

    it.each(transientStatuses)(
        "recovers from transient $name follow-ups with 1s/2s/4s backoff without re-running tools",
        async ({ failResponse }) => {
            const { state, reportRetry, pending, waiting } = runToolFollowUpOuter("anthropic", {
                requestRetrys: 3,
                minResponseLengthModel: 5,
                upstream: (_call, followUps) => {
                    if (followUps === 0) return json({ content: [ANTHROPIC_TOOL_1] });
                    if (followUps <= 3) return failResponse();
                    return json({ content: [{ type: "text", text: "rolled a 4" }] });
                },
            });

            await expectRetryDelays(waiting);

            expect(await pending).toEqual({ type: "success", result: "rolled a 4" });
            expect(state.outerAttempts).toBe(1);
            expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
            expect(state.upstreamCalls).toHaveLength(5);
            expect(reportRetry).toHaveBeenCalledTimes(3);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it.each(transientStatuses)(
        "returns noRetry when $name follow-ups exhaust retries without outer re-send",
        async ({ failResponse, expectOverload }) => {
            const { state, reportRetry, pending, waiting } = runToolFollowUpOuter("anthropic", {
                requestRetrys: 2,
                antiServerOverloads: true,
                minResponseLengthModel: 10,
                upstream: (_call, followUps) =>
                    followUps === 0 ? json({ content: [ANTHROPIC_TOOL_1] }) : failResponse(),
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

    it("does not run the tool again when the text kept from before it is refused as too short", async () => {
        let runs = 0;
        const { state, pending, waiting } = runToolFollowUpOuter("anthropic", {
            requestRetrys: 1,
            minResponseLengthModel: 200,
            arg: { rememberToolUsage: false },
            upstream: (call) => {
                if (!JSON.stringify(call.body).includes("tool_result")) {
                    runs += 1;
                    return json({ content: [{ type: "text", text: "Let me roll." }, ANTHROPIC_TOOL_1] });
                }
                // A second run would get its answer.
                return runs === 1
                    ? json({ error: { type: "api_error", message: "Internal error" } }, 500)
                    : json({ content: [{ type: "text", text: "You rolled a 4. ".repeat(20) }] });
            },
        });

        expect(await waiting()).toBe(1);
        await vi.advanceTimersByTimeAsync(1000);
        const result = await pending;

        expect(state.allToolCalls).toHaveLength(1);
        expect(state.upstreamCalls).toHaveLength(3);
        expect(result).toMatchObject({ type: "fail", result: expect.stringContaining("(12 < 200)") });
    });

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
        const { state, reportRetry, pending } = runToolFollowUpOuter("anthropic", {
            requestRetrys: 3,
            upstream: (_call, followUps) => (followUps === 0 ? json({ content: [ANTHROPIC_TOOL_1] }) : failResponse()),
        });

        expect(await pending).toMatchObject({ type: "fail", noRetry: true });
        expect(state.outerAttempts).toBe(1);
        expect(state.allToolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
        expect(state.upstreamCalls).toHaveLength(2);
        expect(reportRetry).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops follow-up retries immediately on abort", async () => {
        const controller = new AbortController();
        const { state, pending, waiting } = runToolFollowUpOuter("anthropic", {
            requestRetrys: 3,
            controller,
            upstream: (_call, followUps) =>
                followUps === 0
                    ? json({ content: [ANTHROPIC_TOOL_1] })
                    : json({ error: { type: "overloaded_error", message: "Overloaded" } }, 529),
        });

        expect(await waiting()).toBe(1);
        controller.abort();
        expect(await pending).toEqual({ type: "fail", result: "Aborted" });
        expect(state.outerAttempts).toBe(1);
        expect(state.followUps).toBe(1);
        expect(state.upstreamCalls).toHaveLength(2);
        expect(state.allToolCalls).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
    });
});
