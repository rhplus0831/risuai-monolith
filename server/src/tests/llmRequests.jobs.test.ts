// @vitest-environment node
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { LLMFlags, LLMFormat, type LLMModel, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import type {
    LlmRequestEvent,
    RPCToolCallContent,
    StreamResponseChunk,
    ToolCallRecord,
    ToolDescriptor,
} from "../../../shared/llm/request.ts";
import { type CallbackResult, MAX_PROVIDER_TEXT_CHARS } from "../../../shared/jobs.ts";
import { normalizeModelPresets, normalizeModelProfiles } from "../../../shared/presets.ts";
import { normalizeChatMeta } from "../data/chats.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import { failureOf } from "../jobs/generationJobs.ts";
import type { JobChannel } from "../jobs/channel.ts";
import {
    JobRequestError,
    type JobRequestSpec,
    type LlmRequestsOptions,
    type RequestObserver,
} from "../llm/requests.ts";
import type { requestDataResponse } from "../llm/request.ts";
import { messages } from "../llm/messages.ts";
import { collectStreamingText, requestChatDataOuter } from "../llm/outer.ts";
import { loadRequestDb, tokenScopeFor } from "../llm/settings.ts";
import { watchFirstByte } from "../llm/transport.ts";
import { LuaRunEndedError } from "../lua/runEnded.ts";
import { waitFor } from "./testSupport.ts";
import {
    afterTool,
    body,
    chat,
    fakeStore,
    harness,
    heldSse,
    JOB_TARGETS,
    jobSpec,
    json,
    kinds,
    makeRecords,
    noTools,
    PROVIDER,
    readAll,
    type Records,
    run,
    SECRET,
    sse,
    terminal,
    types,
    type Upstream,
    UUID,
} from "./llmRequestsHarness.ts";

// In-process job requests, MCP tools, failure reporting, child interceptors, plugin providers,
// and the request observer.

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("a job's in-process request (runInJob)", () => {
    it.each([
        { format: LLMFormat.Anthropic, streaming: true },
        { format: LLMFormat.GoogleCloud, streaming: true },
        { format: LLMFormat.GoogleCloud, streaming: false },
    ])(
        "retries a failed provider connection for format $format (streaming=$streaming)",
        async ({ format, streaming }) => {
            const records = makeRecords({ preset: { customAPIFormat: format } });
            records.providers = normalizeProviders({ useStreaming: streaming, requestRetrys: 1 });
            const { spec } = jobSpec(records, { streaming });
            const { registry, calls } = harness(records, (_call, index) => {
                if (index === 0) throw new TypeError("fetch failed");
                if (format === LLMFormat.Anthropic) {
                    return sse([
                        JSON.stringify({
                            type: "content_block_delta",
                            delta: { type: "text_delta", text: "Claude reply" },
                        }),
                        JSON.stringify({ type: "message_stop" }),
                    ]);
                }
                const text = streaming ? "Gemini stream" : "Gemini buffered";
                const answer = { candidates: [{ content: { parts: [{ text }] } }] };
                return streaming ? sse([JSON.stringify(answer)]) : json(answer);
            });
            const reportRetry = vi.fn();
            try {
                const response = await requestChatDataOuter(spec.arg, spec.mode, {
                    db: spec.loaded.db,
                    signal: spec.signal,
                    reportRetry,
                    attempt: (arg) => registry.runInJob({ ...spec, arg }),
                });
                expect(calls).toHaveLength(2);
                expect(reportRetry).toHaveBeenCalledTimes(1);
                expect(response.type).toBe(streaming ? "streaming" : "success");
                if (response.type === "streaming") {
                    expect(await collectStreamingText(response.result)).toBe(
                        format === LLMFormat.Anthropic ? "Claude reply" : "Gemini stream",
                    );
                } else {
                    expect(response.result).toBe("Gemini buffered");
                }
                expect(registry.liveCount()).toBe(0);
            } finally {
                await registry.dispose();
            }
        },
    );

    it("keeps cancellations and permanent provider failures terminal even if fetch throws", async () => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.GoogleCloud } });
        for (const error of [
            new DOMException("cancelled", "AbortError"),
            Object.assign(new Error("permanent"), { noRetry: true }),
            Object.assign(new Error("refused"), { status: 403 }),
        ]) {
            const { registry, calls } = harness(records, () => {
                throw error;
            });
            try {
                expect(await registry.runInJob(jobSpec(records).spec)).toMatchObject({ type: "fail", noRetry: true });
                expect(calls).toHaveLength(1);
            } finally {
                await registry.dispose();
            }
        }
    });

    it("sends the stored key, keeps a model's answer as it is, and redacts a failure's text and the exchanges it reports (a job has no tab log)", async () => {
        // There is no `requestLog` notice: a job's exchanges reach only the observer, redacted at the
        // write.
        const exchanges: Record<string, unknown>[] = [];
        const observer: RequestObserver = {
            begin() {},
            firstByte() {},
            exchange: (_id, entry) => void exchanges.push(entry),
            finish() {},
        };
        const { registry, calls } = harness(
            makeRecords(),
            (_call, index) =>
                index === 0 ? chat(`echo ${SECRET}`) : json({ error: { message: `bad key ${SECRET}` } }, 401),
            { observer },
        );
        const { spec } = jobSpec(makeRecords());
        const success = await registry.runInJob(spec);
        expect(success).toMatchObject({ type: "success", result: `echo ${SECRET}` });
        expect(calls[0].headers.authorization).toContain(SECRET);
        const failure = await registry.runInJob(spec);
        expect(failure.type).toBe("fail");
        expect(JSON.stringify(failure)).not.toContain(SECRET);
        expect(exchanges).toHaveLength(2);
        expect(JSON.stringify(exchanges)).not.toContain(SECRET);
        expect(JSON.parse(exchanges[0].header as string)).toMatchObject({ Authorization: "[redacted]" });
        expect(exchanges[1]).toMatchObject({
            status: 401,
            success: false,
            response: expect.stringContaining("[redacted]"),
        });
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("refuses a plugin model without a provider request (it runs in the browser), and runs a dynamic model upstream from its id", async () => {
        const plugin = makeRecords({ preset: { aiModel: "pluginmodel:::example" } });
        const refused = harness(plugin, () => chat("never"));
        expect((await refused.registry.runInJob(jobSpec(plugin).spec)).type).toBe("fail");
        expect(refused.calls).toHaveLength(0);
        expect(refused.registry.liveCount()).toBe(0);
        await refused.registry.dispose();

        const dynamic = makeRecords({
            preset: { aiModel: "dynamic_google_future-model" },
            secrets: { google: { accessToken: "google-key" } },
        });
        const ran = harness(dynamic, () => json({ candidates: [{ content: { parts: [{ text: "future" }] } }] }));
        expect(await ran.registry.runInJob(jobSpec(dynamic).spec)).toMatchObject({ type: "success", result: "future" });
        expect(ran.calls.map((call) => call.url)).toEqual([
            "https://generativelanguage.googleapis.com/v1beta/models/future-model:generateContent?key=google-key",
        ]);
        expect(ran.registry.liveCount()).toBe(0);
        await ran.registry.dispose();
    });

    it("runs the interceptor as a root callback of the job: an unregistered hook is skipped, a hook's throw keeps the body, and every other refusal or failure ends the job", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).additionalParams = [["marker", "value"]];
        for (const [intercept, calls, ends] of [
            [{ outcome: "refused", refusal: "unregistered", error: "none" }, 1, 0],
            [{ outcome: "failed", failure: "hook", error: "plugin threw" }, 1, 0],
            [{ outcome: "failed", failure: "protocol", error: "malformed" }, 0, 1],
            [{ outcome: "refused", refusal: "nesting", error: "deep" }, 0, 1],
            [{ outcome: "failed", failure: "barrier", error: "stale" }, 0, 1],
            [{ outcome: "disconnected", error: "gone" }, 0, 1],
            [{ outcome: "timedOut", error: "deadline" }, 0, 1],
            [{ outcome: "aborted", error: "channel closed" }, 0, 1],
        ] as [CallbackResult, number, number][]) {
            const { registry, calls: made } = harness(records, () => chat("done"));
            const { spec, ended } = jobSpec(records, { intercept });
            const response = await registry.runInJob(spec);
            expect(made, JSON.stringify(intercept)).toHaveLength(calls);
            expect(response.type).toBe(calls === 1 ? "success" : "fail");
            if (calls === 0) {
                expect((response as { result: string }).result).toMatch(/bodyIntercepter/);
            }
            expect(ended, JSON.stringify(intercept)).toHaveLength(ends);
            expect(registry.liveCount()).toBe(0);
            await registry.dispose();
        }
    });

    it("cancels an interceptor left pending on Lua return without ending the job", async () => {
        const records = makeRecords();
        const { registry, calls } = harness(records, () => chat("never"));
        const controller = new AbortController();
        const reason = new LuaRunEndedError();
        const { spec, ended } = jobSpec(records, { signal: controller.signal });
        let callbackSignal: AbortSignal | undefined;
        spec.channel.callback = async (_name, _payload, options) => {
            callbackSignal = options?.signal;
            controller.abort(reason);
            return { outcome: "aborted" };
        };
        try {
            await expect(registry.runInJob(spec)).rejects.toBe(reason);
            expect(callbackSignal?.reason).toBe(reason);
            expect(ended).toEqual([]);
            expect(calls).toEqual([]);
            expect(registry.liveCount()).toBe(0);
        } finally {
            await registry.dispose();
        }
    });

    it("sends the intercepted JSON body of a streaming job request", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const frame = JSON.stringify({ choices: [{ delta: { content: "Streamed reply" } }] });
        const { registry, calls } = harness(records, () => sse([frame]));
        const { spec } = jobSpec(records, {
            streaming: true,
            intercept: { outcome: "answered", value: JSON.stringify({ replacement: "intercepted body" }) },
        });
        try {
            const response = await registry.runInJob(spec);
            if (response.type !== "streaming") throw new Error(`Expected a stream, got ${response.type}`);
            let last: StreamResponseChunk | undefined;
            for await (const snapshot of response.result) last = snapshot;
            expect(last?.["0"]).toBe("Streamed reply");
            expect(calls).toHaveLength(1);
            expect(JSON.parse(calls[0].body)).toEqual({ replacement: "intercepted body" });
        } finally {
            await registry.dispose();
        }
    });

    it("hands a stream back live: read to its end it drains normally; aborted unread, its reader rejects with the reason and the registry drains at once", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const frame = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
        const normal = harness(records, () => sse([frame("hi"), frame(" there")]));
        const done = await normal.registry.runInJob(jobSpec(records, { streaming: true }).spec);
        expect(done.type).toBe("streaming");
        const chunks: StreamResponseChunk[] = [];
        const reader = (done as { result: ReadableStream<StreamResponseChunk> }).result.getReader();
        for (;;) {
            const { done: finished, value } = await reader.read();
            if (finished) {
                break;
            }
            chunks.push(value);
        }
        expect(chunks.at(-1)?.["0"]).toBe("hi there");
        expect(normal.registry.liveCount()).toBe(0);

        const controller = new AbortController();
        const upstream = heldSse(frame("a"));
        const slow = harness(records, upstream.respond);
        const streaming = await slow.registry.runInJob(
            jobSpec(records, { streaming: true, signal: controller.signal }).spec,
        );
        expect(streaming.type).toBe("streaming");
        expect(slow.registry.liveCount()).toBe(1);
        controller.abort(new Error("stop"));
        expect((await upstream.firstChunk).signal.aborted).toBe(true);
        expect(slow.registry.liveCount()).toBe(0);
        await expect(
            (streaming as { result: ReadableStream<StreamResponseChunk> }).result.getReader().read(),
        ).rejects.toThrow("stop");
        // A request of a job whose signal already aborted rejects instead of answering.
        await expect(slow.registry.runInJob(jobSpec(records, { signal: controller.signal }).spec)).rejects.toThrow(
            "stop",
        );
        await Promise.all([normal.registry.dispose(), slow.registry.dispose()]);
    });
});

describe("a job's MCP tools (runInJob)", () => {
    // The job's tool set reaches the real OpenAI-compatible adapter: its descriptors go out as the
    // body's tools, every tool call the model asks for is charged before the lookup (an unknown
    // name too), the job's `call` answers the follow-up request, a spent budget or a throwing tool
    // ends the request and the job with no further provider request, and a text failure result is
    // ordinary model input. Buffered and streaming (`wrapToolStream`).
    const ids = {
        presetId: "p",
        modelPresetId: "m",
        personaId: "u",
        selectedPersonaId: "u",
        selectedCharacterId: "c",
        speakerId: null,
    };
    const echo: ToolDescriptor = {
        name: "echo",
        description: "The echo tool",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
    };
    const toolCall = (name: string, args: unknown, id = "call-1") => ({
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
    });
    function jobTools(
        options: {
            charge?: () => boolean;
            call?: (name: string, args: unknown) => Promise<RPCToolCallContent[]>;
        } = {},
    ) {
        const calls: { name: string; args: unknown }[] = [];
        const tools: JobRequestSpec["tools"] = {
            descriptors: [echo],
            charge: options.charge ?? (() => true),
            limit: 64,
            call: async (name, args) => {
                calls.push({ name, args });
                return options.call
                    ? options.call(name, args)
                    : [{ type: "text", text: `echoed ${(args as { text: string }).text}` }];
            },
        };
        return { tools, calls };
    }
    function spec(records: Records, tools: JobRequestSpec["tools"], streaming = false, signal?: AbortSignal) {
        const loaded = loadRequestDb(fakeStore(records), kinds, ids);
        const ended: string[] = [];
        /** Each `endJob` with the request it names. */
        const endedWith: [string, { requestId: string } | undefined][] = [];
        const jobSpec: JobRequestSpec = {
            jobId: "job",
            loaded,
            mode: "model",
            arg: { formated: [{ role: "user", content: "hi" }], bias: {}, useStreaming: streaming },
            source: "lua",
            chatRef: null,
            tokenScope: tokenScopeFor(loaded.db),
            mainModelImageInput: false,
            channel: {
                notice() {},
                ask: async () => ({ outcome: "aborted" }),
                callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
            },
            parseCbs: (text) => text,
            inlays: {
                saveSignature: async (id) => id,
                writeImage: async (image) => image.id,
                setAsset: async () => {},
            },
            alertError: () => {},
            endJob: (message, failure) => {
                ended.push(message);
                endedWith.push([message, failure]);
            },
            tools,
            toolCalls: { read: () => undefined, write: () => {} },
            signal: signal ?? new AbortController().signal,
        };
        return { spec: jobSpec, ended, endedWith };
    }
    const toolMessages = (call: Upstream) =>
        (JSON.parse(call.body).messages as { role: string; content: string; tool_call_id?: string }[]).filter(
            (message) => message.role === "tool",
        );

    it("offers the descriptors, charges every call the model asks for before the lookup, runs the known one through the job, and sends the results back", async () => {
        const records = makeRecords();
        const { registry, calls } = harness(records, (call) =>
            afterTool(call)
                ? chat("done")
                : chat("", { tool_calls: [toolCall("echo", { text: "hi" }), toolCall("nope", {}, "call-2")] }),
        );
        let charged = 0;
        const tools = jobTools({
            charge: () => {
                charged++;
                return true;
            },
        });
        const job = spec(records, tools.tools);
        // The adapter joins the tool round's (empty) assistant text and the final answer with blank lines.
        expect(await registry.runInJob(job.spec)).toMatchObject({
            type: "success",
            result: expect.stringMatching(/^\s*done$/),
        });
        expect(JSON.parse(calls[0].body).tools).toMatchObject([{ type: "function", function: { name: "echo" } }]);
        expect(charged).toBe(2);
        expect(tools.calls).toEqual([{ name: "echo", args: { text: "hi" } }]);
        expect(toolMessages(calls[1])).toEqual([
            { role: "tool", content: "echoed hi", tool_call_id: "call-1" },
            { role: "tool", content: "No tool found with name: nope", tool_call_id: "call-2" },
        ]);
        expect(job.ended).toEqual([]);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("does not replay a tool after the Gemini follow-up loses its connection", async () => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.GoogleCloud } });
        const tools = jobTools();
        const { registry, calls } = harness(records, (_call, index) => {
            if (index > 0) throw new TypeError("fetch failed");
            const functionCall = { name: "echo", args: { text: "hi" } };
            return json({ candidates: [{ content: { parts: [{ functionCall }] } }] });
        });
        try {
            const response = await registry.runInJob(spec(records, tools.tools).spec);
            expect(tools.calls).toHaveLength(1);
            expect(calls).toHaveLength(2);
            expect(response).toMatchObject({ type: "fail", noRetry: true });
        } finally {
            await registry.dispose();
        }
    });

    it("ends the request and the job at the spent budget, before any tool runs and with no further provider request, buffered and streaming", async () => {
        const limit = "The job reached its tool call limit (64)";
        const buffered = makeRecords();
        const plain = harness(buffered, () => chat("", { tool_calls: [toolCall("nope", {})] }));
        const spent = jobTools({ charge: () => false });
        const job = spec(buffered, spent.tools);
        // The result names the admitted request; without an observer no provider code is read.
        expect(await plain.registry.runInJob(job.spec)).toEqual({
            type: "fail",
            result: limit,
            noRetry: true,
            request: { id: expect.stringMatching(UUID), providerCode: null },
        });
        expect(job.ended).toEqual([limit]);
        expect(job.endedWith).toEqual([[limit, { requestId: expect.stringMatching(UUID) }]]);
        expect(plain.calls).toHaveLength(1);
        expect(spent.calls).toEqual([]);
        expect(plain.registry.liveCount()).toBe(0);
        await plain.registry.dispose();

        const streamed = makeRecords();
        (streamed.providers as Record<string, unknown>).useStreaming = true;
        const frame = JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall("echo", { text: "hi" }) }] } }],
        });
        const live = harness(streamed, () => sse([frame, "[DONE]"]));
        const spentLive = jobTools({ charge: () => false });
        const streamingJob = spec(streamed, spentLive.tools, true);
        const response = await live.registry.runInJob(streamingJob.spec);
        expect(response.type).toBe("streaming");
        const reader = (response as { result: ReadableStream<StreamResponseChunk> }).result.getReader();
        await expect(
            (async () => {
                for (;;) {
                    const { done } = await reader.read();
                    if (done) {
                        return;
                    }
                }
            })(),
        ).rejects.toThrow(limit);
        expect(streamingJob.ended).toEqual([limit]);
        expect(live.calls).toHaveLength(1);
        expect(spentLive.calls).toEqual([]);
        await waitFor(() => live.registry.liveCount() === 0);
        await live.registry.dispose();
    });

    it("cancels a tool left pending on Lua return without ending the job or making a follow-up", async () => {
        const records = makeRecords();
        const controller = new AbortController();
        const reason = new LuaRunEndedError();
        const { registry, calls } = harness(records, () => chat("", { tool_calls: [toolCall("echo", {})] }));
        const { tools } = jobTools({
            call: async () => {
                controller.abort(reason);
                throw reason;
            },
        });
        const job = spec(records, tools, false, controller.signal);
        try {
            await expect(registry.runInJob(job.spec)).rejects.toBe(reason);
            expect(job.ended).toEqual([]);
            expect(calls).toHaveLength(1);
            expect(registry.liveCount()).toBe(0);
        } finally {
            await registry.dispose();
        }
    });

    it("ends the job when a tool throws (a fatal outcome), while a text failure result goes back to the model as ordinary input", async () => {
        const records = makeRecords();
        const fatal = "The mcpTool callback failed (barrier): stale";
        const thrown = harness(records, () => chat("", { tool_calls: [toolCall("echo", { text: "x" })] }));
        const failing = jobTools({
            call: async () => {
                throw new Error(fatal);
            },
        });
        const failed = spec(records, failing.tools);
        expect(await thrown.registry.runInJob(failed.spec)).toEqual({
            type: "fail",
            result: fatal,
            noRetry: true,
            request: { id: expect.stringMatching(UUID), providerCode: null },
        });
        expect(failed.ended).toEqual([fatal]);
        expect(failed.endedWith).toEqual([[fatal, { requestId: expect.stringMatching(UUID) }]]);
        expect(failing.calls).toHaveLength(1);
        expect(thrown.calls).toHaveLength(1);
        expect(thrown.registry.liveCount()).toBe(0);
        await thrown.registry.dispose();

        const text = harness(records, (call) =>
            afterTool(call) ? chat("recovered") : chat("", { tool_calls: [toolCall("echo", { text: "x" })] }),
        );
        const answering = jobTools({ call: async () => [{ type: "text", text: "Tool call failed with error: boom" }] });
        const ok = spec(records, answering.tools);
        expect(await text.registry.runInJob(ok.spec)).toMatchObject({
            type: "success",
            result: expect.stringMatching(/^\s*recovered$/),
        });
        expect(toolMessages(text.calls[1])).toEqual([
            { role: "tool", content: "Tool call failed with error: boom", tool_call_id: "call-1" },
        ]);
        expect(ok.ended).toEqual([]);
        await text.registry.dispose();
    });

    it("names what the finished exchanges used when a later tool call ends the request", async () => {
        const records = makeRecords();
        const { registry } = harness(records, () =>
            json({
                choices: [{ message: { role: "assistant", content: "", tool_calls: [toolCall("echo", {})] } }],
                usage: { prompt_tokens: 2_000, completion_tokens: 500 },
            }),
        );
        const { tools } = jobTools({
            call: async () => {
                throw new Error("The mcpTool callback failed (barrier): stale");
            },
        });
        const response = await registry.runInJob(spec(records, tools).spec);
        expect(response.type).toBe("fail");
        expect(response.request?.usage?.()).toMatchObject({ inputTokens: 2_000, outputTokens: 500 });
        await registry.dispose();
    });

    it.each([
        { title: "the only answer", first: null, type: "fail" },
        { title: "the answer after a tool", first: [], type: "fail" },
        {
            title: "the end after a tool, where the earlier text is the reply",
            first: [{ type: "text", text: "Let me look." }],
            type: "success",
        },
    ])("counts a Claude answer without content: $title", async ({ first, type }) => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.Anthropic } });
        (records.providers as Record<string, unknown>).requestRetrys = 0;
        const { registry, calls } = harness(records, (_call, index) =>
            json(
                first && index === 0
                    ? {
                          content: [...first, { type: "tool_use", id: "call-1", name: "echo", input: {} }],
                          usage: { input_tokens: 400, output_tokens: 20 },
                      }
                    : {
                          content: [],
                          stop_reason: "end_turn",
                          usage: { input_tokens: 1_000, output_tokens: 3 },
                      },
            ),
        );
        const job = spec(records, jobTools({ call: async () => [{ type: "text", text: "a cat" }] }).tools);
        job.spec.arg.rememberToolUsage = false;
        const response = await registry.runInJob(job.spec);
        expect(response.type).toBe(type);
        expect(response.request?.usage?.()).toMatchObject(
            first
                ? { inputTokens: 1_400, outputTokens: 23, calls: 2 }
                : { inputTokens: 1_000, outputTokens: 3, calls: 1 },
        );
        expect(calls).toHaveLength(first ? 2 : 1);
        await registry.dispose();
    });

    describe("the tokens a provider names while its answer streams", () => {
        const claude = {
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            named: (text: string, input: number) => [
                { type: "message_start", message: { usage: { input_tokens: input, output_tokens: 1 } } },
                { type: "content_block_delta", delta: { type: "text_delta", text } },
            ],
            end: [
                { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
                { type: "message_stop" },
            ],
        };
        const gemini = {
            preset: { aiModel: "gemini-2.5-flash" },
            named: (text: string, input: number) => [
                {
                    candidates: [{ content: { parts: [{ text }] } }],
                    usageMetadata: { promptTokenCount: input, candidatesTokenCount: 1, totalTokenCount: input + 1 },
                },
            ],
            end: [{ candidates: [{ finishReason: "STOP" }] }],
        };
        const geminiCall = {
            candidates: [{ content: { parts: [{ functionCall: { name: "echo", args: {} } }] } }],
            usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 1, totalTokenCount: 401 },
        };
        const lines = (events: object[]) => events.map((event) => JSON.stringify(event));
        /** Streams a request until `Partial` arrives, and collects what its observer is told about the tokens. */
        async function streaming(
            { preset }: Pick<typeof claude, "preset">,
            respond: Parameters<typeof harness>[1],
            tools = noTools(),
        ) {
            const records = makeRecords({ preset, secrets: { google: { accessToken: "google-key" } } });
            (records.providers as Record<string, unknown>).useStreaming = true;
            const observed: number[] = [];
            const observer: RequestObserver = {
                begin() {},
                firstByte() {},
                finish() {},
                usage: (_id, { inputTokens }) => void observed.push(inputTokens),
            };
            const { registry } = harness(records, respond, { observer });
            onTestFinished(() => registry.dispose());
            const stop = new AbortController();
            const response = await registry.runInJob(spec(records, tools, true, stop.signal).spec);
            const reader = (response as { result: ReadableStream<StreamResponseChunk> }).result.getReader();
            const read = async (until: string) => {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done || value["0"].includes(until)) return;
                }
            };
            return { read, stop, observed, used: () => response.request?.usage?.() };
        }

        it.each([
            { name: "Claude", format: claude },
            { name: "Gemini", format: gemini },
        ])("count once when $name is stopped, breaks off or ends", async ({ format }) => {
            const once = { inputTokens: 400, outputTokens: 1, calls: 1 };
            const held = heldSse(lines(format.named("Partial", 400)).join("\n\ndata: "));
            const stopped = await streaming(format, held.respond);
            await stopped.read("Partial");
            stopped.stop.abort(new Error("stopped"));
            expect(stopped.observed).toEqual([400]);
            expect(stopped.used()).toMatchObject(once);

            const breaking = heldSse(lines(format.named("Partial", 400)).join("\n\ndata: "));
            const broken = await streaming(format, breaking.respond);
            await broken.read("Partial");
            (await breaking.firstChunk).fail(new Error("reset"));
            await expect(broken.read("never")).rejects.toThrow("reset");
            expect(broken.observed).toEqual([400]);
            expect(broken.used()).toMatchObject(once);

            const ended = await streaming(format, () => sse(lines([...format.named("Whole", 400), ...format.end])));
            await ended.read("never");
            ended.stop.abort(new Error("too late"));
            expect(ended.observed).toEqual([400]);
            expect(ended.used()).toMatchObject(once);
        });

        it("count for each exchange once when Gemini is stopped in the answer after a tool", async () => {
            const held = heldSse(lines(gemini.named("Partial", 1_000)).join("\n\ndata: "));
            const { tools } = jobTools();
            const run = await streaming(
                gemini,
                (call, index) => (index === 0 ? sse(lines([geminiCall])) : held.respond(call)),
                tools,
            );
            await run.read("Partial");
            run.stop.abort(new Error("stopped"));
            expect(run.observed).toEqual([1_400]);
            expect(run.used()).toMatchObject({ inputTokens: 1_400, outputTokens: 2, calls: 2 });
        });

        it("count once when Gemini is stopped while its tool runs", async () => {
            let started!: () => void;
            const running = new Promise<void>((resolve) => (started = resolve));
            const { tools } = jobTools({
                call: () => {
                    started();
                    return new Promise(() => {});
                },
            });
            const run = await streaming(gemini, () => sse(lines([geminiCall])), tools);
            await running;
            run.stop.abort(new Error("stopped"));
            expect(run.observed).toEqual([400]);
            expect(run.used()).toMatchObject({ inputTokens: 400, outputTokens: 1, calls: 1 });
        });
    });

    it.each([
        {
            title: "a picture over 1 MB beside a caption",
            answer: [
                { type: "text", text: "cat.png" },
                { type: "image", data: "A".repeat(1_500_000), mimeType: "image/png" },
            ],
            kept: ["cat.png", "[image not kept: too large]"],
        },
        {
            title: "a text over 1 MB",
            answer: [{ type: "text", text: "x".repeat(1_100_000) }],
            kept: ["[answer not kept: too large]"],
        },
        {
            title: "a small answer to a call whose id is a number",
            id: 7,
            answer: [{ type: "text", text: "a cat" }],
            kept: ["a cat"],
        },
        {
            title: "arguments over 1 MB, which no shorter answer makes fit",
            input: { text: "x".repeat(1_100_000) },
            answer: [{ type: "text", text: "saved" }],
            kept: null,
        },
    ] satisfies {
        title: string;
        id?: number;
        input?: object;
        answer: RPCToolCallContent[];
        kept: string[] | null;
    }[])("finishes a reply that remembers $title", async ({ id = "call-1", input = {}, answer, kept }) => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.Anthropic } });
        const { registry, calls } = harness(records, (_call, index) =>
            json({
                content:
                    index === 0
                        ? [{ type: "tool_use", id, name: "echo", input }]
                        : [{ type: "text", text: "It is a cat." }],
            }),
        );
        const job = spec(records, jobTools({ call: async () => answer }).tools);
        job.spec.arg.rememberToolUsage = true;
        let stored: unknown;
        job.spec.toolCalls.write = (record) => {
            // The store's own check of the chat with the record in it: it throws for a record it refuses.
            stored = normalizeChatMeta({ id: "k", toolCalls: { [record.call.id]: record } }, "k").toolCalls;
        };
        try {
            expect(await registry.runInJob(job.spec)).toMatchObject({
                type: "success",
                result: `${kept ? `<tool_call>${id}\uf100echo</tool_call>\n\n` : ""}It is a cat.`,
            });
            expect(job.ended).toEqual([]);
            const response = kept?.map((text) => ({ type: "text", text }));
            expect(stored).toEqual(
                kept ? { [id]: { call: { id: String(id), name: "echo", arg: input }, response } } : undefined,
            );
            // The model still reads the whole answer in this reply.
            expect(JSON.parse(calls[1].body).messages.at(-1).content[0].content).toEqual(
                answer.map((block) =>
                    block.type === "image"
                        ? { type: "image", source: { type: "base64", media_type: "image/png", data: block.data } }
                        : block,
                ),
            );
        } finally {
            await registry.dispose();
        }
    });
});

describe("a job's request names its failure", () => {
    // `runInJob`'s results carry `request: { id, providerCode }`, a stream that fails while read
    // errors with `JobRequestError`, and a fatal end from inside the request names it: through
    // `endJob(message, { requestId })` for a new fatal, and through `markFailure` on the job's abort
    // reason for a failure latched before the request's own `endJob` (the already-latched case).
    const ids = {
        presetId: "p",
        modelPresetId: "m",
        personaId: "u",
        selectedPersonaId: "u",
        selectedCharacterId: "c",
        speakerId: null,
    };
    /** An observer that takes exchanges (the production history observer does), recording the ends. */
    function observing() {
        const begun: string[] = [];
        const finished: [string, { status: string }, { error?: string; providerCode?: string | null } | undefined][] =
            [];
        const observer: RequestObserver = {
            begin: (request) => void begun.push(request.requestId),
            firstByte() {},
            exchange() {},
            finish: (id, end, detail) => void finished.push([id, end, detail]),
        };
        return { observer, begun, finished };
    }
    function spec(
        records: Records,
        options: {
            streaming?: boolean;
            signal?: AbortSignal;
            tools?: JobRequestSpec["tools"];
            parseCbs?: (text: string) => string;
        } = {},
    ) {
        const loaded = loadRequestDb(fakeStore(records), kinds, ids);
        const endedWith: [string, { requestId: string } | undefined][] = [];
        const jobSpec: JobRequestSpec = {
            jobId: "job",
            loaded,
            mode: "model",
            arg: { formated: [{ role: "user", content: "hi" }], bias: {}, useStreaming: options.streaming === true },
            source: "send",
            chatRef: { chaId: "c", chatId: "k" },
            tokenScope: tokenScopeFor(loaded.db),
            mainModelImageInput: false,
            channel: {
                notice() {},
                ask: async () => ({ outcome: "aborted" }),
                callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
            },
            parseCbs: options.parseCbs ?? ((text) => text),
            inlays: {
                saveSignature: async (id) => id,
                writeImage: async (image) => image.id,
                setAsset: async () => {},
            },
            alertError: () => {},
            endJob: (message, failure) => void endedWith.push([message, failure]),
            tools: options.tools ?? noTools(),
            toolCalls: { read: () => undefined, write: () => {} },
            signal: options.signal ?? new AbortController().signal,
        };
        return { spec: jobSpec, endedWith };
    }
    /** An SSE upstream whose body errors once its frames were read, as a dropped socket does. */
    const breaking = (frames: string[]) => {
        let next = 0;
        return new Response(
            new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (next < frames.length) {
                        controller.enqueue(new TextEncoder().encode(`data: ${frames[next++]}\n\n`));
                    } else {
                        controller.error(new Error("socket hang up"));
                    }
                },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
        );
    };
    const readToEnd = async (response: requestDataResponse) => {
        expect(response.type).toBe("streaming");
        const reader = (response as { result: ReadableStream<StreamResponseChunk> }).result.getReader();
        const chunks: StreamResponseChunk[] = [];
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                return chunks;
            }
            chunks.push(value);
        }
    };

    it("a buffered failure names its request and the provider's code from the answer body; the observer's end carries the code; without an observer that takes exchanges the code is null", async () => {
        const records = makeRecords();
        const refusal = json(
            { error: { message: "Rate limit reached for gpt", type: "requests", code: "rate_limit_exceeded" } },
            429,
        );
        const seen = observing();
        const { registry } = harness(records, () => refusal.clone(), { observer: seen.observer });
        const job = spec(records);
        const result = await registry.runInJob(job.spec);
        expect(result).toMatchObject({
            type: "fail",
            request: { id: seen.begun[0], providerCode: "rate_limit_exceeded" },
        });
        expect(seen.begun).toHaveLength(1);
        expect(seen.finished).toEqual([
            [
                seen.begun[0],
                expect.objectContaining({ status: "error" }),
                { error: expect.stringContaining("Rate limit"), providerCode: "rate_limit_exceeded" },
            ],
        ]);
        expect(job.endedWith).toEqual([]);
        await registry.dispose();

        // A code the pattern refuses is not a code; a success has none.
        const texty = observing();
        const text = harness(
            records,
            (_call, index) =>
                index === 0 ? json({ error: { message: "m", code: "rate limit exceeded" } }, 429) : chat("ok"),
            {
                observer: texty.observer,
            },
        );
        expect(await text.registry.runInJob(spec(records).spec)).toMatchObject({
            type: "fail",
            request: { providerCode: null },
        });
        expect(texty.finished[0][2]).toEqual({ error: expect.any(String) });
        expect(await text.registry.runInJob(spec(records).spec)).toMatchObject({
            type: "success",
            request: { id: texty.begun[1], providerCode: null },
        });
        expect(texty.finished[1][2]).toBeUndefined();
        await text.registry.dispose();

        // The code is read from the exchanges the observer takes: an observer without `exchange`, or none, sees no body.
        const blind: RequestObserver = { begin() {}, firstByte() {}, finish() {} };
        const noExchange = harness(records, () => refusal.clone(), { observer: blind });
        expect(await noExchange.registry.runInJob(spec(records).spec)).toMatchObject({
            type: "fail",
            request: { id: expect.stringMatching(UUID), providerCode: null },
        });
        await noExchange.registry.dispose();
        const unobserved = harness(records, () => refusal.clone());
        expect(await unobserved.registry.runInJob(spec(records).spec)).toMatchObject({
            type: "fail",
            request: { providerCode: null },
        });
        await unobserved.registry.dispose();
    });

    it("a stream that fails after its chunks errors with JobRequestError naming the request and the code of the error event the capture holds; a streamed success names the request with no code", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const chunk = JSON.stringify({ choices: [{ delta: { content: "Hel" } }] });
        const seen = observing();
        const { registry } = harness(
            records,
            (_call, index) =>
                index === 0
                    ? breaking([chunk, JSON.stringify({ error: { message: "Overloaded", code: "server_overloaded" } })])
                    : sse([chunk, "[DONE]"]),
            { observer: seen.observer },
        );
        const broken = await registry.runInJob(spec(records, { streaming: true }).spec);
        expect(broken.request).toEqual({ id: seen.begun[0], providerCode: null });
        let caught: unknown;
        try {
            await readToEnd(broken);
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(JobRequestError);
        expect(caught).toMatchObject({
            requestId: seen.begun[0],
            providerCode: "server_overloaded",
            message: expect.stringContaining("Overloaded"),
        });
        await waitFor(() => seen.finished.length === 1);
        expect(seen.finished[0]).toEqual([
            seen.begun[0],
            expect.objectContaining({ status: "error" }),
            { error: expect.stringContaining("Overloaded"), providerCode: "server_overloaded" },
        ]);

        const fine = await registry.runInJob(spec(records, { streaming: true }).spec);
        expect(fine.request).toEqual({ id: seen.begun[1], providerCode: null });
        expect((await readToEnd(fine)).length).toBeGreaterThan(0);
        await waitFor(() => seen.finished.length === 2);
        expect(seen.finished[1][2]).toBeUndefined();
        await waitFor(() => registry.liveCount() === 0);
        await registry.dispose();
    });

    it("a failure latched before the request's own endJob (an MCP tool's barrier failure that aborted the job) still names the request: the abort reason is marked with its id, and the request rejects with that reason", async () => {
        // The production path: `tryCallback` latches a `LuaJobFatalError` (unannotated) and aborts the
        // run signal before the tool call rejects; the request's `endWith` then calls `endJob` with
        // the id, but the latch keeps the first error. Here the tool does what the latch does.
        const records = makeRecords();
        const controller = new AbortController();
        const latched = new Error("The mcpTool callback failed (barrier): stale");
        const tools: JobRequestSpec["tools"] = {
            descriptors: [{ name: "echo", description: "d", inputSchema: { type: "object", properties: {} } }],
            charge: () => true,
            limit: 64,
            call: async () => {
                controller.abort(latched);
                throw latched;
            },
        };
        const seen = observing();
        const { registry, calls } = harness(
            records,
            () =>
                chat("", {
                    tool_calls: [{ id: "call-1", type: "function", function: { name: "echo", arguments: "{}" } }],
                }),
            { observer: seen.observer },
        );
        const job = spec(records, { tools, signal: controller.signal });
        await expect(registry.runInJob(job.spec)).rejects.toBe(latched);
        expect(seen.begun).toHaveLength(1);
        expect(failureOf(latched)).toEqual({ requestId: seen.begun[0] });
        // The request's own end still names the request (the latch would keep the earlier error).
        expect(job.endedWith).toEqual([[latched.message, { requestId: seen.begun[0] }]]);
        expect(calls).toHaveLength(1);
        expect(seen.finished).toEqual([
            [
                seen.begun[0],
                expect.objectContaining({ status: "aborted" }),
                { error: expect.stringContaining("barrier") },
            ],
        ]);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("a fatal latched directly by the job's CBS while the request evaluates its schema's CBS names the request the same way, before any provider call", async () => {
        // The production path: the request's `parseCbs` is the job's evaluator, which latches a
        // `CbsLimitError` as a fatal (`bindings.ts`) and aborts the run signal before it throws.
        const schema = makeRecords({
            preset: { jsonSchemaEnabled: true, jsonSchema: "interface A {\n    x: string\n}" },
        });
        const controller = new AbortController();
        const latched = new Error("CBS limit reached (Ann)");
        const seen = observing();
        const { registry, calls } = harness(schema, () => chat("never"), { observer: seen.observer });
        const job = spec(schema, {
            signal: controller.signal,
            parseCbs: () => {
                controller.abort(latched);
                throw latched;
            },
        });
        await expect(registry.runInJob(job.spec)).rejects.toBe(latched);
        expect(calls).toEqual([]);
        expect(seen.begun).toHaveLength(1);
        expect(failureOf(latched)).toEqual({ requestId: seen.begun[0] });
        expect(job.endedWith).toEqual([]);
        expect(seen.finished[0][1]).toMatchObject({ status: "aborted" });
        await registry.dispose();
    });

    it("the job's own abort (a string reason) rejects without marking anything, and a request refused before admission names no request", async () => {
        const records = makeRecords({
            preset: { jsonSchemaEnabled: true, jsonSchema: "interface A {\n    x: string\n}" },
        });
        const controller = new AbortController();
        const { registry } = harness(records, () => chat("x"));
        const job = spec(records, {
            signal: controller.signal,
            parseCbs: (text) => {
                controller.abort("aborted");
                return text;
            },
        });
        await expect(registry.runInJob(job.spec)).rejects.toBe("aborted");
        registry.beginShutdown();
        const refused = await registry.runInJob(spec(records).spec);
        expect(refused).toEqual({ type: "fail", result: "The server is shutting down", noRetry: true });
        expect("request" in refused).toBe(false);
        await registry.dispose();
    });
});

describe("the child interceptor of a job callback", () => {
    type Outcome = CallbackResult | ((payload: unknown) => CallbackResult);

    function withParent(outcome: Outcome, options: { registered?: boolean } = {}) {
        const payloads: unknown[] = [];
        let ended = 0;
        let settled: (() => void) | null = null;
        const records = makeRecords();
        (records.providers as Record<string, unknown>).additionalParams = [["marker", "value"]];
        const { registry, calls } = harness(records, () => chat("done"), {
            parentCallback: (jobId, clientId, callbackId, onSettled) => {
                if (jobId !== "job" || clientId !== "client-a" || callbackId !== "cb" || options.registered === false) {
                    return null;
                }
                settled = onSettled;
                return {
                    channel: {
                        callback: async (_name: string, payload: unknown) => {
                            payloads.push(payload);
                            return typeof outcome === "function" ? outcome(payload) : outcome;
                        },
                    } as never,
                    targets: { ...JOB_TARGETS },
                    unwatch() {},
                    endJob: () => ended++,
                };
            },
        });
        return { registry, calls, payloads, ended: () => ended, settle: () => settled?.() };
    }
    const channelCall = { jobId: "job", callbackId: "cb" };

    it("cancels a pending child body interceptor when the tab withdraws its auxiliary request", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let enter!: () => void;
        const entered = new Promise<void>((resolve) => {
            enter = resolve;
        });
        let settleChild!: (result: CallbackResult) => void;
        const child = new Promise<CallbackResult>((resolve) => {
            settleChild = resolve;
        });
        const controller = new AbortController();
        const callbacks: { name: string; parentId?: string }[] = [];
        let childPending = true;
        const channel: JobChannel = {
            notice() {},
            ask: async () => ({ outcome: "aborted" }),
            callback: (name, _payload, options) => {
                callbacks.push({ name, parentId: options?.parentId });
                options?.signal?.addEventListener(
                    "abort",
                    () => {
                        childPending = false;
                        settleChild({ outcome: "aborted", error: "The request ended" });
                    },
                    { once: true },
                );
                enter();
                return child;
            },
        };
        const { registry, calls } = harness(makeRecords(), () => chat("done"), {
            parentCallback: () => ({ channel, targets: { ...JOB_TARGETS }, unwatch() {}, endJob() {} }),
        });
        try {
            const started = registry.start(body({}, { channelCall }), controller.signal);
            if (!started.ok) throw new Error(`start refused: ${started.status}`);
            const received = readAll(started.stream);
            await entered;
            expect(callbacks).toEqual([{ name: "bodyIntercepter", parentId: "cb" }]);
            expect(childPending).toBe(true);
            controller.abort();
            expect(childPending).toBe(false);
            expect(types(terminal(await received))).toEqual(["error"]);
            expect(registry.liveCount()).toBe(0);
            expect(calls).toEqual([]);
        } finally {
            controller.abort();
            settleChild({ outcome: "aborted", error: "test cleanup" });
            await registry.dispose();
        }
    });

    it("skips interception for a request outside a job (recorded), and refuses a `channelCall` that is not running", async () => {
        const { registry, calls, payloads } = withParent({ outcome: "answered", value: null }, { registered: false });
        await run(registry, body());
        expect(payloads).toEqual([]);
        expect(calls).toHaveLength(1);
        expect(registry.start(body({}, { channelCall }), new AbortController().signal)).toMatchObject({
            ok: false,
            status: 409,
        });
        await registry.dispose();
    });

    it("hands the body to the registered interceptor and sends what it answers", async () => {
        const { registry, calls, payloads } = withParent((payload) => ({
            outcome: "answered",
            value: { ...(payload as { body: Record<string, unknown> }).body, intercepted: true },
        }));
        const { events } = await run(registry, body({}, { channelCall }));
        expect(payloads).toHaveLength(1);
        expect(payloads[0]).toMatchObject({ type: "openai_basic" });
        expect(JSON.parse(calls[0].body)).toMatchObject({ intercepted: true, marker: "value" });
        expect(terminal(events)[0]).toMatchObject({ response: { type: "success" } });
        await registry.dispose();
    });

    it("sends the body as it is when the job has no interceptor or the hook threw, and fails the request on a nesting or queue refusal", async () => {
        const unregistered = withParent({ outcome: "refused", refusal: "unregistered", error: "none" });
        await run(unregistered.registry, body({}, { channelCall }));
        expect(unregistered.calls).toHaveLength(1);
        const threw = withParent({ outcome: "failed", failure: "hook", error: "plugin threw" });
        const thrown = await run(threw.registry, body({}, { channelCall }));
        expect(threw.calls).toHaveLength(1);
        expect(terminal(thrown.events)[0]).toMatchObject({ response: { type: "success" } });
        expect(threw.ended()).toBe(0);
        const nesting = withParent({ outcome: "refused", refusal: "nesting", error: "one level deep" });
        const refused = await run(nesting.registry, body({}, { channelCall }));
        expect(nesting.calls).toHaveLength(0);
        expect(terminal(refused.events)).toEqual([
            { type: "error", message: "The bodyIntercepter callback was refused: one level deep" },
        ]);
        expect(nesting.ended()).toBe(0);
        await Promise.all([unregistered.registry.dispose(), threw.registry.dispose(), nesting.registry.dispose()]);
    });

    it("ends the request and the owning job on a barrier failure, a timeout, or a disconnect of the child callback", async () => {
        for (const [outcome, endsJob] of [
            [{ outcome: "failed", failure: "barrier", error: "stale" }, true],
            [{ outcome: "failed", failure: "protocol", error: "bad" }, false],
            [{ outcome: "timedOut", error: "late" }, true],
            [{ outcome: "disconnected", error: "gone" }, true],
        ] as [CallbackResult, boolean][]) {
            const parent = withParent(outcome);
            const { events } = await run(parent.registry, body({}, { channelCall }));
            expect(parent.calls).toHaveLength(0);
            expect(types(terminal(events))).toEqual(["error"]);
            expect(parent.ended()).toBe(endsJob ? 1 : 0);
            await parent.registry.dispose();
        }
    });

    it("ends the request when the job callback it runs inside settles", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        let settled: (() => void) | null = null;
        const upstream = heldSse(JSON.stringify({ choices: [{ delta: { content: "a" } }] }));
        const { registry } = harness(records, upstream.respond, {
            parentCallback: (_jobId, _clientId, _callbackId, onSettled) => {
                settled = onSettled;
                return {
                    channel: { callback: async () => ({ outcome: "refused", refusal: "unregistered" }) } as never,
                    targets: { ...JOB_TARGETS },
                    unwatch() {},
                    endJob() {},
                };
            },
        });
        const started = registry.start(body({ useStreaming: true }, { channelCall }), new AbortController().signal);
        expect(started.ok).toBe(true);
        const { signal } = await upstream.firstChunk;
        settled!();
        expect(signal.aborted).toBe(true);
        const events = await readAll((started as { stream: ReadableStream<Uint8Array> }).stream);
        expect(terminal(events)).toEqual([
            { type: "error", message: "The job callback this request ran inside ended" },
        ]);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("refuses to hand a body that carries a stored credential to a plugin interceptor (in a value or a property name)", async () => {
        for (const params of [[["echo", SECRET]], [[SECRET, "value"]]]) {
            const parent = withParent({ outcome: "answered", value: null });
            const records = makeRecords();
            (records.providers as Record<string, unknown>).additionalParams = params;
            const { registry, calls } = harness(records, () => chat("x"), {
                parentCallback: () => ({
                    channel: { callback: async () => ({ outcome: "answered", value: null }) } as never,
                    targets: { ...JOB_TARGETS },
                    unwatch() {},
                    endJob() {},
                }),
            });
            const { events, raw } = await run(registry, body({}, { channelCall }));
            expect(calls).toHaveLength(0);
            expect(terminal(events)).toEqual([
                {
                    type: "error",
                    message: "The request body carries a stored credential; it is not sent to a plugin interceptor",
                },
            ]);
            expect(raw).not.toContain(SECRET);
            await registry.dispose();
            await parent.registry.dispose();
        }
    });
});

describe("a job's plugin provider model (runInJob)", () => {
    const ids = {
        presetId: "p",
        modelPresetId: "m",
        personaId: "u",
        selectedPersonaId: "u",
        selectedCharacterId: "c",
        speakerId: null,
    };
    /** A provider descriptor as the tab registers it (`hooks.providers`), admitted for the job. */
    const descriptor = (name: string): LLMModel => ({
        id: `pluginmodel:::${name}`,
        name,
        shortName: name,
        fullName: name,
        internalID: `pluginmodel:::${name}`,
        provider: LLMProvider.AsIs,
        format: LLMFormat.Plugin,
        flags: [LLMFlags.hasFullSystemPrompt],
        parameters: ["temperature"],
        tokenizer: LLMTokenizer.Unknown,
    });
    type ProviderCall = {
        payload: { name: string; argument: Record<string, unknown> };
        options: { timeoutMs?: number; onChunk?: (text: string) => void; signal?: AbortSignal };
        settle: (result: CallbackResult) => void;
    };
    /**
     * A job spec whose channel hands every `provider` callback to the test (`calls`), refusing a
     * provider the tab did not register (`registered`) as the hub does, and settling `aborted` when
     * the callback's signal fires. `admitted` names the descriptors `admitProviderModels` would put
     * on the request projection.
     */
    function providerSpec(
        records: Records,
        options: {
            admitted?: string[];
            registered?: string[];
            formated?: JobRequestSpec["arg"]["formated"];
            toolCalls?: Record<string, ToolCallRecord>;
            signal?: AbortSignal;
        } = {},
    ) {
        const loaded = loadRequestDb(fakeStore(records), kinds, ids);
        const db = { ...loaded.db, pluginModels: (options.admitted ?? ["prov"]).map(descriptor) };
        const registered = options.registered ?? ["prov"];
        const calls: ProviderCall[] = [];
        const ended: string[] = [];
        const spec: JobRequestSpec = {
            jobId: "job",
            loaded: { ...loaded, db },
            mode: "model",
            arg: { formated: options.formated ?? [{ role: "user", content: "hi" }], bias: {}, useStreaming: false },
            source: "lua",
            chatRef: null,
            tokenScope: tokenScopeFor(db),
            mainModelImageInput: false,
            channel: {
                notice() {},
                ask: async () => ({ outcome: "aborted" }),
                callback: (name, payload, callbackOptions) =>
                    new Promise<CallbackResult>((resolve) => {
                        if (name !== "provider") {
                            resolve({ outcome: "refused", refusal: "unregistered", error: "none" });
                            return;
                        }
                        const provider = payload as ProviderCall["payload"];
                        if (!registered.includes(provider.name)) {
                            resolve({ outcome: "refused", refusal: "unregistered", error: "not registered" });
                            return;
                        }
                        const extra = (callbackOptions ?? {}) as ProviderCall["options"];
                        extra.signal?.addEventListener(
                            "abort",
                            () => resolve({ outcome: "aborted", error: "The request ended" }),
                            { once: true },
                        );
                        calls.push({ payload: provider, options: extra, settle: resolve });
                    }),
            },
            parseCbs: (text) => text,
            inlays: {
                saveSignature: async (id) => id,
                writeImage: async (image) => image.id,
                setAsset: async () => {},
            },
            alertError: () => {},
            endJob: (message) => ended.push(message),
            tools: noTools(),
            toolCalls: { read: () => options.toolCalls, write: () => {} },
            signal: options.signal ?? new AbortController().signal,
        };
        return { spec, calls, ended };
    }
    const pluginRecords = (aiModel = "pluginmodel:::prov") => makeRecords({ preset: { aiModel } });
    /** Starts the request and waits for its provider callback. */
    async function startProvider(records: Records, options: Parameters<typeof providerSpec>[1] = {}) {
        const { registry, calls: http } = harness(records, () => chat("never"));
        const built = providerSpec(records, options);
        const pending = registry.runInJob(built.spec);
        await waitFor(() => built.calls.length === 1);
        return { registry, http, pending, ...built, call: built.calls[0] };
    }
    type Streamed = { result: ReadableStream<StreamResponseChunk> };

    it("isolates merged prompt fields from the next attempt", async () => {
        const records = pluginRecords();
        const { registry } = harness(records, () => chat("never"));
        const { spec } = providerSpec(records, {
            formated: ["a", "b"].map((content) => ({
                role: "user",
                content,
                thoughts: [content],
                multimodals: [{ type: "image", base64: content }],
            })),
        });
        spec.loaded.db.pluginModels![0].flags.push(LLMFlags.requiresAlternateRole);
        const original = structuredClone(spec.arg.formated);
        spec.channel.callback = async (_name, payload) => {
            const prompt = (payload as ProviderCall["payload"]).argument.prompt_chat as typeof original;
            expect(prompt).toMatchObject([
                { content: "a\nb", thoughts: ["a", "b"], multimodals: [{ base64: "a" }, { base64: "b" }] },
            ]);
            prompt[0].multimodals![0].base64 = "changed";
            return { outcome: "answered", value: { success: true, content: "ok" } };
        };
        try {
            for (let i = 0; i < 2; i++) {
                expect(await registry.runInJob(spec)).toMatchObject({ type: "success" });
                expect(spec.arg.formated).toEqual(original);
            }
        } finally {
            await registry.dispose();
        }
    });

    it("calls the provider in the tab with the prompt and the parameters built here (no provider request, no credential), for 30 minutes and cancelled with the request, and takes a text answer as the model's", async () => {
        const { registry, http, pending, call, calls } = await startProvider(pluginRecords());
        expect(http).toHaveLength(0);
        expect(call.payload.name).toBe("prov");
        expect(call.payload.argument).toMatchObject({
            prompt_chat: [{ role: "user", content: "hi" }],
            mode: "model",
            bias: [],
            max_tokens: expect.any(Number),
            temperature: expect.any(Number),
        });
        expect(JSON.stringify(call.payload)).not.toContain(SECRET);
        expect(call.options.timeoutMs).toBe(30 * 60_000);
        expect(call.options.signal?.aborted).toBe(false);
        call.settle({ outcome: "answered", value: { success: true, content: "hello from the plugin" } });
        expect(await pending).toMatchObject({
            type: "success",
            result: "hello from the plugin",
            model: "pluginmodel:::prov",
        });
        expect(calls).toHaveLength(1);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("maps the other answers: a failure's text, no answer, a provider that threw (its message, recorded), a text over the cap, and a protocol failure, a disconnect, or a malformed value ending the job", async () => {
        for (const [result, expected, ends] of [
            [
                { outcome: "answered", value: { success: false, content: "the plugin says no" } },
                { type: "fail", result: "the plugin says no", model: "pluginmodel:::prov" },
                0,
            ],
            [
                { outcome: "answered", value: { success: false, content: "bad request", noRetry: true } },
                { type: "fail", result: "bad request", noRetry: true, model: "pluginmodel:::prov" },
                0,
            ],
            [
                { outcome: "answered", value: { success: false, content: "retry me", noRetry: "yes" } },
                { type: "fail", result: "retry me", model: "pluginmodel:::prov" },
                0,
            ],
            [{ outcome: "answered", value: { none: true } }, { type: "fail", result: messages.errors.unknownModel }, 0],
            [
                { outcome: "failed", failure: "hook", error: "boom" },
                { type: "fail", result: "Plugin Error from prov: boom" },
                0,
            ],
            [
                { outcome: "answered", value: { success: true, content: "x".repeat(MAX_PROVIDER_TEXT_CHARS + 1) } },
                { type: "fail", result: expect.stringMatching(/too long/) },
                0,
            ],
            [
                { outcome: "failed", failure: "protocol", error: "malformed" },
                { type: "fail", result: expect.stringMatching(/provider callback failed: malformed/) },
                1,
            ],
            [
                { outcome: "disconnected", error: "gone" },
                { type: "fail", result: expect.stringMatching(/disconnected/) },
                1,
            ],
            [
                { outcome: "answered", value: { success: true } },
                { type: "fail", result: expect.stringMatching(/malformed value/) },
                1,
            ],
            [
                { outcome: "answered", value: "text" },
                { type: "fail", result: expect.stringMatching(/malformed value/) },
                1,
            ],
        ] as [CallbackResult, Record<string, unknown>, number][]) {
            const label = JSON.stringify(result).slice(0, 80);
            const { registry, pending, call, ended } = await startProvider(
                makeRecords({ preset: { aiModel: "pluginmodel:::prov", currentPluginProvider: "legacy" } }),
            );
            call.settle(result);
            expect(await pending, label).toMatchObject(expected);
            expect(ended, label).toHaveLength(ends);
            expect(registry.liveCount()).toBe(0);
            await registry.dispose();
        }
        // The cap itself passes.
        const atCap = await startProvider(pluginRecords());
        atCap.call.settle({
            outcome: "answered",
            value: { success: true, content: "x".repeat(MAX_PROVIDER_TEXT_CHARS) },
        });
        expect(((await atCap.pending) as { result: string }).result).toHaveLength(MAX_PROVIDER_TEXT_CHARS);
        await atCap.registry.dispose();
    });

    it("refuses a provider the tab did not register as the unknown-plugin failure without a request or ending the job (admitted or not), runs a dynamic model upstream without any callback, and reaches the legacy `custom` model's provider by `currentPluginProvider`", async () => {
        for (const admitted of [["other"], []]) {
            const records = pluginRecords("pluginmodel:::other");
            const { registry, calls: http } = harness(records, () => chat("never"));
            const built = providerSpec(records, { admitted });
            expect(await registry.runInJob(built.spec)).toMatchObject({
                type: "fail",
                result: messages.pluginProviderNotFound,
                model: "pluginmodel:::other",
            });
            expect(built.calls).toEqual([]);
            expect(built.ended).toEqual([]);
            expect(http).toHaveLength(0);
            await registry.dispose();
        }
        const dynamicRecords = makeRecords({
            preset: { aiModel: "dynamic_google_future-model" },
            secrets: { google: { accessToken: "google-key" } },
        });
        const dynamic = harness(dynamicRecords, () =>
            json({ candidates: [{ content: { parts: [{ text: "future" }] } }] }),
        );
        const dynamicSpec = providerSpec(dynamicRecords, { registered: ["dynamic_google_future-model"] });
        expect(await dynamic.registry.runInJob(dynamicSpec.spec)).toMatchObject({ type: "success", result: "future" });
        expect(dynamicSpec.calls).toEqual([]);
        expect(dynamic.calls.map((call) => call.url)).toEqual([
            "https://generativelanguage.googleapis.com/v1beta/models/future-model:generateContent?key=google-key",
        ]);
        await dynamic.registry.dispose();

        // `currentPluginProvider` is a profile field.
        const legacy = await startProvider(
            makeRecords({ preset: { aiModel: "custom", currentPluginProvider: "legacy" } }),
            { registered: ["legacy"] },
        );
        expect(legacy.http).toHaveLength(0);
        expect(legacy.call.payload.name).toBe("legacy");
        legacy.call.settle({ outcome: "answered", value: { success: true, content: "legacy text" } });
        expect(await legacy.pending).toMatchObject({ type: "success", result: "legacy text", model: "custom" });
        await legacy.registry.dispose();
    });

    it("turns the first `chunk` into a stream of the cumulative text that holds only the newest text not yet read, delivers the last text before the end, and closes on the answer", async () => {
        const { registry, pending, call } = await startProvider(pluginRecords());
        const onChunk = call.options.onChunk!;
        expect(onChunk).toBeTypeOf("function");
        // The first chunk (empty: it only says "a stream") answers the request.
        onChunk("");
        const response = await pending;
        expect(response).toMatchObject({ type: "streaming", model: "pluginmodel:::prov" });
        const reader = (response as Streamed).result.getReader();
        // Three texts before any read: the reader gets the newest only.
        onChunk("a");
        onChunk("ab");
        onChunk("abc");
        expect(await reader.read()).toEqual({ done: false, value: { "0": "abc" } });
        // A pending read takes the next text at once.
        const waiting = reader.read();
        onChunk("abcd");
        expect(await waiting).toEqual({ done: false, value: { "0": "abcd" } });
        // The text still waiting when the answer comes goes out before the end.
        onChunk("abcde");
        call.settle({ outcome: "answered", value: { success: true, streamed: true } });
        expect(await reader.read()).toEqual({ done: false, value: { "0": "abcde" } });
        expect(await reader.read()).toEqual({ done: true, value: undefined });
        onChunk("late");
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("joins a stream its caller did not ask for into one answer, retries one that broke off, and releases the requests", async () => {
        const records = pluginRecords();
        const { registry } = harness(records, () => chat("never"));
        const { spec, calls } = providerSpec(records);
        spec.loaded.db.requestRetrys = 1;
        const afterRequest = vi.fn(async (text: string) => `${text}!`);
        const request = () =>
            requestChatDataOuter(spec.arg, spec.mode, {
                db: spec.loaded.db,
                signal: spec.signal,
                afterRequest,
                attempt: (arg) => registry.runInJob({ ...spec, arg }),
            });
        const answer = async (
            index: number,
            value: { success: boolean; content?: string; streamed?: true; noRetry?: true },
        ) => {
            await waitFor(() => calls.length === index + 1);
            calls[index].options.onChunk!("The whole");
            calls[index].options.onChunk!("The whole answer");
            calls[index].settle({ outcome: "answered", value });
        };
        const joined = { type: "success", result: "The whole answer!", model: "pluginmodel:::prov" };
        try {
            const first = request();
            await answer(0, { success: true, streamed: true });
            expect(await first).toMatchObject(joined);
            expect(afterRequest).toHaveBeenCalledExactlyOnceWith("The whole answer", "model");
            expect(registry.liveCount()).toBe(0);

            const second = request();
            await answer(1, { success: false, content: "The provider hung up" });
            await answer(2, { success: true, streamed: true });
            expect(await second).toMatchObject(joined);
            expect(afterRequest).toHaveBeenCalledTimes(2);
            expect(registry.liveCount()).toBe(0);

            const third = request();
            await answer(3, { success: false, content: "Fatal stream error", noRetry: true });
            expect(await third).toMatchObject({
                type: "fail",
                result: "Fatal stream error",
                noRetry: true,
                model: "pluginmodel:::prov",
            });
            expect(calls).toHaveLength(4);
            expect(registry.liveCount()).toBe(0);
        } finally {
            await registry.dispose();
        }
    });

    it("ends an empty stream at once, errors the stream with a failure's (redacted) text after chunks, fails it for an answer over the cap, and aborts the callback when the reader cancels (later chunks dropped)", async () => {
        const empty = await startProvider(pluginRecords());
        empty.call.options.onChunk!("");
        empty.call.settle({ outcome: "answered", value: { success: true, streamed: true } });
        const emptyStream = (await empty.pending) as Streamed;
        expect(await emptyStream.result.getReader().read()).toEqual({ done: true, value: undefined });
        expect(empty.registry.liveCount()).toBe(0);
        await empty.registry.dispose();

        const failing = await startProvider(pluginRecords());
        failing.call.options.onChunk!("");
        failing.call.options.onChunk!("partial");
        const reader = ((await failing.pending) as Streamed).result.getReader();
        expect(await reader.read()).toEqual({ done: false, value: { "0": "partial" } });
        failing.call.settle({ outcome: "answered", value: { success: false, content: `broke with ${SECRET}` } });
        const error = await reader.read().then(
            () => "resolved",
            (thrown: unknown) => String(thrown),
        );
        expect(error).toMatch(/broke with/);
        expect(error).not.toContain(SECRET);
        expect(failing.ended).toEqual([]);
        expect(failing.registry.liveCount()).toBe(0);
        await failing.registry.dispose();

        const over = await startProvider(pluginRecords());
        over.call.options.onChunk!("");
        const overStream = (await over.pending) as Streamed;
        over.call.settle({
            outcome: "answered",
            value: { success: true, content: "x".repeat(MAX_PROVIDER_TEXT_CHARS + 1) },
        });
        await expect(overStream.result.getReader().read()).rejects.toThrow(/too long/);
        await over.registry.dispose();

        const cancelled = await startProvider(pluginRecords());
        cancelled.call.options.onChunk!("");
        const cancelReader = ((await cancelled.pending) as Streamed).result.getReader();
        expect(cancelled.call.options.signal?.aborted).toBe(false);
        await cancelReader.cancel();
        expect(cancelled.call.options.signal?.aborted).toBe(true);
        cancelled.call.options.onChunk!("after the cancel");
        expect(cancelled.ended).toEqual([]);
        expect(cancelled.registry.liveCount()).toBe(0);
        await cancelled.registry.dispose();
    });

    it("aborts the callback with the request while the provider runs, and sends nothing to a plugin when the prompt carries a stored credential", async () => {
        const controller = new AbortController();
        const aborted = await startProvider(pluginRecords(), { signal: controller.signal });
        controller.abort(new Error("stop"));
        expect(aborted.call.options.signal?.aborted).toBe(true);
        const outcome = await aborted.pending.then(
            (response) => ({ response }),
            (thrown: unknown) => ({ thrown: String(thrown) }),
        );
        expect(JSON.stringify(outcome)).toMatch(/stop/);
        expect(aborted.registry.liveCount()).toBe(0);
        await aborted.registry.dispose();

        const records = pluginRecords();
        const { registry, calls: http } = harness(records, () => chat("never"));
        const built = providerSpec(records, { formated: [{ role: "user", content: `my key is ${SECRET}` }] });
        const response = await registry.runInJob(built.spec);
        expect(response).toMatchObject({ type: "fail", result: expect.stringMatching(/stored credential/) });
        expect(JSON.stringify(response)).not.toContain(SECRET);
        expect(built.calls).toEqual([]);
        expect(http).toHaveLength(0);
        await registry.dispose();
    });

    it("decodes a remembered tool call of the job's chat into the provider's tool messages, by the marker's inner text, and drops a marker the chat does not hold", async () => {
        const record: ToolCallRecord = {
            call: { id: "call_1", name: "rollDice", arg: '{"sides":6}' },
            response: [{ type: "text", text: "4" }],
        };
        const records = makeRecords();
        const { registry, calls } = harness(records, () => chat("done"));
        const built = providerSpec(records, {
            formated: [
                { role: "user", content: "roll" },
                { role: "assistant", content: "<tool_call>call_1rollDice</tool_call>\n\nI rolled." },
                { role: "assistant", content: "<tool_call>missingrollDice</tool_call>" },
            ],
            toolCalls: { call_1: record },
        });
        expect((await registry.runInJob(built.spec)).type).toBe("success");
        const sent = JSON.parse(calls[0].body).messages as Record<string, unknown>[];
        expect(sent).toContainEqual({ role: "tool", content: "4", tool_call_id: "call_1" });
        const withCall = sent.find((message) => Array.isArray(message.tool_calls)) as
            { tool_calls: { id: string; function: { name: string; arguments: string } }[] } | undefined;
        expect(withCall?.tool_calls).toEqual([
            { id: "call_1", type: "function", function: { name: "rollDice", arguments: '{"sides":6}' } },
        ]);
        expect(JSON.stringify(sent)).not.toContain("missing");
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });
});

describe("the request observer", () => {
    // `LlmRequestsOptions.observer` over both entry points: `begin` at admission with the request's
    // identity, `firstByte` at most once on the layer's clock (`options.now`), `finish` exactly once
    // with the end's status; a throwing observer never reaches the request; an unobserved run makes
    // the same upstream calls and emits the same events.
    type Seen = [kind: "begin" | "firstByte" | "finish", ...rest: unknown[]];
    /** A clock that reads one more each time, from `from`. */
    const ticking = (from: number) => {
        let at = from;
        return () => at++;
    };
    /** A recording observer over `now`. */
    function observe(now: () => number = ticking(1000)) {
        const seen: Seen[] = [];
        const observer: RequestObserver = {
            begin: (request) => void seen.push(["begin", request]),
            firstByte: (requestId, at) => void seen.push(["firstByte", requestId, at]),
            finish: (requestId, end) => void seen.push(["finish", requestId, end]),
        };
        const options: Partial<LlmRequestsOptions> = { observer, now };
        return { seen, options, kinds: () => seen.map((entry) => entry[0]) };
    }
    const status = (seen: Seen[]) => (seen.at(-1)?.[2] as { status: string } | undefined)?.status;
    const firstByteAt = (seen: Seen[]) => seen.find((entry) => entry[0] === "firstByte")?.[2] as number | undefined;
    /** The events without what differs between two runs: the request id and the logs' wall clock. */
    const comparable = (events: LlmRequestEvent[]) =>
        events.map((event) =>
            event.type === "accepted"
                ? { type: "accepted" }
                : event.type === "log"
                  ? { ...event, entry: { ...(event.entry as Record<string, unknown>), date: "" } }
                  : event,
        );
    const wire = (calls: Upstream[]) => calls.map(({ url, method, body }) => ({ url, method, body }));
    const CHAT = { chaId: "c", chatId: "k" };

    it("reports a tab's buffered request: begin with its id, source, and chat, the first body chunk on the layer's clock, and a success once delivered; an unobserved run makes the same calls and emits the same events", async () => {
        const observed = observe();
        const a = harness(makeRecords(), () => chat("hi there"), observed.options);
        const ra = await run(a.registry, body({ chatRef: CHAT }));
        const b = harness(makeRecords(), () => chat("hi there"));
        const rb = await run(b.registry, body({ chatRef: CHAT }));
        expect(terminal(ra.events)).toEqual([{ type: "result", response: { type: "success", result: "hi there" } }]);
        expect(comparable(ra.events)).toEqual(comparable(rb.events));
        expect(wire(a.calls)).toEqual(wire(b.calls));
        expect(observed.seen).toEqual([
            [
                "begin",
                {
                    requestId: ra.id,
                    jobId: null,
                    source: "tab",
                    mode: "model",
                    chatRef: CHAT,
                    messageId: null,
                    startedAt: 1000,
                },
            ],
            ["firstByte", ra.id, expect.any(Number)],
            ["finish", ra.id, { status: "success", completedAt: expect.any(Number) }],
        ]);
        const at = firstByteAt(observed.seen)!;
        expect(at).toBeGreaterThan(1000);
        expect((observed.seen[2][2] as { completedAt: number }).completedAt).toBeGreaterThan(at);
        await Promise.all([a.registry.dispose(), b.registry.dispose()]);
    });

    it("classifies a tab's ends: a provider failure is an error after its first byte, a fetch that fails before any response an error without one, an empty body counts at its end, a streamed answer is one first byte and a success, a client that leaves mid-stream is aborted", async () => {
        const failed = observe();
        const a = harness(makeRecords(), () => json({ error: { message: "bad" } }, 500), failed.options);
        expect(terminal((await run(a.registry, body())).events)[0]).toMatchObject({ response: { type: "fail" } });
        expect(failed.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(failed.seen)).toBe("error");

        const unreachable = observe();
        const b = harness(
            makeRecords(),
            () => {
                throw new TypeError("fetch failed");
            },
            unreachable.options,
        );
        expect(terminal((await run(b.registry, body())).events)[0]).toMatchObject({ response: { type: "fail" } });
        expect(unreachable.kinds()).toEqual(["begin", "finish"]);
        expect(status(unreachable.seen)).toBe("error");

        const empty = observe();
        const c = harness(makeRecords(), () => new Response("", { status: 200 }), empty.options);
        expect(terminal((await run(c.registry, body())).events)[0]).toMatchObject({ response: { type: "fail" } });
        expect(empty.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(empty.seen)).toBe("error");

        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const frame = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
        const streamed = observe();
        const d = harness(records, () => sse([frame("a"), frame("b"), frame("c")]), streamed.options);
        const rd = await run(d.registry, body({ useStreaming: true }));
        expect(terminal(rd.events)).toEqual([{ type: "end" }]);
        expect(streamed.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(streamed.seen)).toBe("success");

        const left = observe();
        const e = harness(records, heldSse(frame("a")).respond, left.options);
        const controller = new AbortController();
        const re = await run(
            e.registry,
            body({ useStreaming: true }),
            (event) => {
                if (event.type === "chunk") {
                    controller.abort();
                }
            },
            controller.signal,
        );
        expect(terminal(re.events)).toEqual([{ type: "error", message: "The client went away" }]);
        expect(left.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(left.seen)).toBe("aborted");
        await Promise.all([a, b, c, d, e].map((h) => h.registry.dispose()));
    });

    it("a throwing observer is logged and never reaches the request; a clock reading 0 is reported as 0", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        const throwing: RequestObserver = {
            begin: () => {
                throw new Error("begin threw");
            },
            firstByte: () => {
                throw new Error("firstByte threw");
            },
            finish: () => {
                throw new Error("finish threw");
            },
        };
        const a = harness(makeRecords(), () => chat("fine"), { observer: throwing });
        const ra = await run(a.registry, body());
        expect(terminal(ra.events)).toEqual([{ type: "result", response: { type: "success", result: "fine" } }]);
        expect(a.registry.liveCount()).toBe(0);
        const thrown = logged.mock.calls.filter((call) => call[0] === "[LLM] request observer:").map((call) => call[1]);
        expect(thrown).toEqual(["begin threw", "firstByte threw", "finish threw"]);

        const zero = observe(() => 0);
        const b = harness(makeRecords(), () => chat("fine"), zero.options);
        const rb = await run(b.registry, body());
        expect(zero.seen).toEqual([
            ["begin", expect.objectContaining({ requestId: rb.id, startedAt: 0 })],
            ["firstByte", rb.id, 0],
            ["finish", rb.id, { status: "success", completedAt: 0 }],
        ]);
        await Promise.all([a.registry.dispose(), b.registry.dispose()]);
    });

    it("reports a job's request with its job, source, chat, and message: a fail is an error, a stream read to its end a success, and the job's abort of an unread stream aborted", async () => {
        const records = makeRecords();
        const observed = observe();
        const { registry } = harness(
            records,
            (_call, index) => (index === 0 ? chat("ok") : json({ error: { message: "bad key" } }, 401)),
            observed.options,
        );
        const spec = jobSpec(records, { source: "send", chatRef: CHAT, messageId: "m1" }).spec;
        expect((await registry.runInJob(spec)).type).toBe("success");
        expect(observed.seen).toEqual([
            [
                "begin",
                {
                    requestId: expect.any(String),
                    jobId: "job",
                    source: "send",
                    mode: "model",
                    chatRef: CHAT,
                    messageId: "m1",
                    startedAt: 1000,
                },
            ],
            ["firstByte", expect.any(String), expect.any(Number)],
            ["finish", expect.any(String), { status: "success", completedAt: expect.any(Number) }],
        ]);
        const id = (observed.seen[0][1] as { requestId: string }).requestId;
        expect(observed.seen.map((entry) => entry[1])).toEqual([expect.anything(), id, id]);
        expect((await registry.runInJob(jobSpec(records).spec)).type).toBe("fail");
        expect(observed.kinds().slice(3)).toEqual(["begin", "firstByte", "finish"]);
        expect(status(observed.seen)).toBe("error");
        await registry.dispose();

        const streaming = makeRecords();
        (streaming.providers as Record<string, unknown>).useStreaming = true;
        const frame = (text: string) => JSON.stringify({ choices: [{ delta: { content: text } }] });
        const read = observe();
        const normal = harness(streaming, () => sse([frame("hi"), frame(" there")]), read.options);
        const done = await normal.registry.runInJob(jobSpec(streaming, { streaming: true }).spec);
        expect(done.type).toBe("streaming");
        await (done as { result: ReadableStream<StreamResponseChunk> }).result.pipeTo(new WritableStream());
        expect(read.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(read.seen)).toBe("success");

        const left = observe();
        const controller = new AbortController();
        const upstream = heldSse(frame("a"));
        const slow = harness(streaming, upstream.respond, left.options);
        const open = await slow.registry.runInJob(
            jobSpec(streaming, { streaming: true, signal: controller.signal }).spec,
        );
        if (open.type !== "streaming") throw new Error(`Expected a stream, got ${open.type}`);
        const reader = open.result.getReader();
        expect((await reader.read()).value?.["0"]).toBe("a");
        controller.abort(new Error("stop"));
        await expect(reader.read()).rejects.toThrow("stop");
        expect((await upstream.firstChunk).signal.aborted).toBe(true);
        expect(slow.registry.liveCount()).toBe(0);
        expect(left.kinds()).toEqual(["begin", "firstByte", "finish"]);
        expect(status(left.seen)).toBe("aborted");
        await Promise.all([normal.registry.dispose(), slow.registry.dispose()]);
    });

    it("watchFirstByte marks a body once at its first chunk, an empty body at its end, a missing body at once, never a body that fails before its first chunk, and keeps the response's status, headers, and text", async () => {
        const encode = (text: string) => new TextEncoder().encode(text);
        let marks = 0;
        const chunked = watchFirstByte(
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(encode("ab"));
                        controller.enqueue(encode("cd"));
                        controller.close();
                    },
                }),
                { status: 201, statusText: "Created", headers: { "x-marker": "1" } },
            ),
            () => marks++,
        );
        expect(marks).toBe(0);
        expect(await chunked.text()).toBe("abcd");
        expect(marks).toBe(1);
        expect([chunked.status, chunked.statusText, chunked.headers.get("x-marker")]).toEqual([201, "Created", "1"]);

        marks = 0;
        const empty = watchFirstByte(
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.close();
                    },
                }),
            ),
            () => marks++,
        );
        expect(marks).toBe(0);
        expect(await empty.text()).toBe("");
        expect(marks).toBe(1);

        marks = 0;
        const bodiless = new Response(null, { status: 204 });
        expect(watchFirstByte(bodiless, () => marks++)).toBe(bodiless);
        expect(marks).toBe(1);

        marks = 0;
        const failing = watchFirstByte(
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.error(new Error("reset"));
                    },
                }),
            ),
            () => marks++,
        );
        await expect(failing.text()).rejects.toThrow("reset");
        expect(marks).toBe(0);
    });
});

it.each([{ streaming: false }, { streaming: true }])(
    "prices what a Claude request wrote to the one-hour cache as such a write (streaming=$streaming)",
    async ({ streaming }) => {
        const records = makeRecords({ preset: { aiModel: "claude-sonnet-4-5-20250929" } });
        records.providers = normalizeProviders({ useStreaming: streaming, claude1HourCaching: true });
        const usage = {
            input_tokens: 1_000,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 20_000,
            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 20_000 },
        };
        const { registry } = harness(records, () =>
            streaming
                ? sse(
                      [
                          { type: "message_start", message: { usage: { ...usage, output_tokens: 1 } } },
                          { type: "content_block_delta", delta: { type: "text_delta", text: "ok" } },
                          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 100 } },
                          { type: "message_stop" },
                      ].map((event) => JSON.stringify(event)),
                  )
                : json({ content: [{ type: "text", text: "ok" }], usage: { ...usage, output_tokens: 100 } }),
        );
        const answer = await registry.runInJob(jobSpec(records, { streaming }).spec);
        expect(answer.type === "streaming" ? await collectStreamingText(answer.result) : answer.result).toBe("ok");
        // Per million tokens: 3 dollars for input, 6 for the write, 15 for output.
        expect(answer.request?.cost?.()).toEqual({
            totalUsd: 0.1245,
            inputUsd: 0.003,
            cacheReadUsd: 0,
            cacheWriteUsd: 0.12,
            outputUsd: 0.0015,
            pricingSource: "catalog",
        });
        await registry.dispose();
    },
);

it("prices each exchange around a tool on its own, since only a long prompt costs more", async () => {
    const records = makeRecords({
        preset: { aiModel: "gemini-2.5-pro" },
        secrets: { google: { accessToken: "google-key" } },
    });
    const costs: unknown[] = [];
    const observer: RequestObserver = {
        begin() {},
        firstByte() {},
        finish() {},
        usage: (_id, _usage, cost) => void costs.push(cost),
    };
    const { registry } = harness(
        records,
        (_call, index) =>
            json({
                candidates: [
                    {
                        content: {
                            parts: [index === 0 ? { functionCall: { name: "echo", args: {} } } : { text: "ok" }],
                        },
                    },
                ],
                usageMetadata: {
                    promptTokenCount: 150_000,
                    candidatesTokenCount: 1_000,
                    totalTokenCount: 151_000,
                },
            }),
        { observer },
    );
    const { spec } = jobSpec(records, {
        tools: {
            descriptors: [{ name: "echo", description: "Echoes.", inputSchema: { type: "object" } }],
            charge: () => true,
            limit: 64,
            call: async () => [{ type: "text", text: "ok" }],
        },
    });
    const answer = await registry.runInJob(spec);
    expect(answer).toMatchObject({ type: "success", result: "ok" });
    expect(answer.request?.usage?.()).toMatchObject({ inputTokens: 300_000, outputTokens: 2_000, calls: 2 });
    // Per million tokens up to a prompt of 200,000: 1.25 dollars for input and 10 for output.
    const cost = { totalUsd: 0.395, inputUsd: 0.375, cacheReadUsd: 0, outputUsd: 0.02, pricingSource: "catalog" };
    expect(answer.request?.cost?.()).toEqual(cost);
    expect(costs).toEqual([cost]);
    await registry.dispose();
});

describe("Custom API connection prices", () => {
    // A request prices its usage with the Custom API (`reverse_proxy`) connection prices of the
    // settings it runs on (`reverseProxyProfilePrices`), keyed by `profileId`: the job's reply reads
    // them through `request.cost`, and the observer's usage report carries them on both entry points.
    function proxyRecords(prices: Record<string, number | undefined>, extraPreset: Record<string, unknown> = {}) {
        return makeRecords({
            preset: {
                aiModel: "reverse_proxy",
                customProxyRequestModel: "upstream-model",
                ...extraPreset,
                ...prices,
            },
        });
    }
    /** An answer reporting 2,000 prompt and 500 completion tokens (`extra` adds to the usage). */
    const answer =
        (extra: Record<string, unknown> = {}) =>
        () =>
            json({
                choices: [{ message: { role: "assistant", content: "ok" } }],
                usage: { prompt_tokens: 2_000, completion_tokens: 500, ...extra },
            });
    function observeCosts() {
        const costs: unknown[] = [];
        const observer: RequestObserver = {
            begin() {},
            firstByte() {},
            finish() {},
            usage: (_id, _usage, cost) => void costs.push(cost),
        };
        return { costs, options: { observer } };
    }
    /** At $3 input and $15 output per 1M tokens. */
    const CUSTOM_COST = {
        totalUsd: 0.0135,
        inputUsd: 0.006,
        cacheReadUsd: 0,
        outputUsd: 0.0075,
        pricingSource: "custom",
    };

    it("prices a job's and a tab's request on a priced reverse_proxy connection with its input and output prices", async () => {
        const records = proxyRecords({ inputPricePerMillion: 3, outputPricePerMillion: 15 });
        const job = observeCosts();
        const a = harness(records, answer(), job.options);
        const result = await a.registry.runInJob(jobSpec(records).spec);
        expect(result).toMatchObject({ type: "success", result: "ok" });
        expect(result.request?.cost?.()).toEqual(CUSTOM_COST);
        expect(job.costs).toEqual([CUSTOM_COST]);

        const tab = observeCosts();
        const b = harness(records, answer(), tab.options);
        const ran = await run(b.registry, body({ chatRef: JOB_TARGETS.chatRef }));
        expect(terminal(ran.events)).toEqual([{ type: "result", response: { type: "success", result: "ok" } }]);
        await waitFor(() => tab.costs.length > 0);
        expect(tab.costs).toEqual([CUSTOM_COST]);
        expect(JSON.parse(b.calls[0].body).model).toBe("upstream-model");
        await Promise.all([a.registry.dispose(), b.registry.dispose()]);
    });

    it("prefers custom connection prices over usage.providerCostUsd, and leaves unpriced reverse_proxy connections uncosted without catalog estimation", async () => {
        // Even when customProxyRequestModel looks like a built-in catalog model, unpriced Custom API does not estimate.
        for (const prices of [{}, { inputPricePerMillion: 3 }, { outputPricePerMillion: 15 }]) {
            const records = proxyRecords(prices, { customProxyRequestModel: "claude-sonnet-4" });
            const job = observeCosts();
            const a = harness(records, answer(), job.options);
            const result = await a.registry.runInJob(jobSpec(records).spec);
            expect(result.request?.cost?.(), JSON.stringify(prices)).toBeUndefined();
            expect(job.costs, JSON.stringify(prices)).toEqual([null]);
            const tab = observeCosts();
            const b = harness(records, answer(), tab.options);
            await run(b.registry, body({ chatRef: JOB_TARGETS.chatRef }));
            await waitFor(() => tab.costs.length > 0);
            expect(tab.costs, JSON.stringify(prices)).toEqual([null]);
            await Promise.all([a.registry.dispose(), b.registry.dispose()]);
        }

        // Unpriced Custom API still preserves providerCostUsd when reported.
        const reported = { totalUsd: 0.0042, inputUsd: 0, cacheReadUsd: 0, outputUsd: 0, pricingSource: "provider" };
        const unpriced = proxyRecords({}, { customProxyRequestModel: "gpt-4o" });
        const c = harness(unpriced, answer({ cost: 0.0042 }));
        expect((await c.registry.runInJob(jobSpec(unpriced).spec)).request?.cost?.()).toEqual(reported);

        // Priced Custom API overrides providerCostUsd with its custom rates.
        const priced = proxyRecords({ inputPricePerMillion: 3, outputPricePerMillion: 15 });
        const d = harness(priced, answer({ cost: 0.0042 }));
        expect((await d.registry.runInJob(jobSpec(priced).spec)).request?.cost?.()).toEqual(CUSTOM_COST);
        await Promise.all([c.registry.dispose(), d.registry.dispose()]);
    });

    it("uses the fallback connection's prices when a request switches to a fallback reverse_proxy connection", async () => {
        const records = makeRecords();
        records.providers = normalizeProviders({ requestRetrys: 0 });
        records.modelProfiles = normalizeModelProfiles([
            {
                id: "primary",
                name: "Primary",
                modelId: "reverse_proxy",
                credentialId: "proxy",
                forceReplaceUrl: "https://primary.proxy.test/v1/chat/completions",
                customProxyRequestModel: "primary-model",
                customAPIFormat: LLMFormat.OpenAICompatible,
                inputPricePerMillion: 3,
                outputPricePerMillion: 15,
            },
            {
                id: "fallback",
                name: "Fallback",
                modelId: "reverse_proxy",
                credentialId: "proxy",
                forceReplaceUrl: "https://fallback.proxy.test/v1/chat/completions",
                customProxyRequestModel: "fallback-model",
                customAPIFormat: LLMFormat.OpenAICompatible,
                inputPricePerMillion: 1,
                outputPricePerMillion: 4,
            },
        ]);
        records.modelPresets = normalizeModelPresets([
            {
                id: "m",
                name: "m",
                mainSlot: { profileId: "primary" },
                subSlot: { profileId: "primary" },
                subFallbackSlot: { profileId: "fallback" },
            },
        ]);

        // Tab outer-loop request on `submodel`: primary fails (500), fallback succeeds -> fallback's rates ($1/$4).
        const fallbackCost = {
            totalUsd: 0.004,
            inputUsd: 0.002,
            cacheReadUsd: 0,
            outputUsd: 0.002,
            pricingSource: "custom",
        };
        const tab = observeCosts();
        const h = harness(
            records,
            (call) => {
                if (call.url.startsWith("https://primary.proxy.test")) {
                    return new Response("down", { status: 500 });
                }
                return answer()();
            },
            tab.options,
        );
        try {
            const started = h.registry.start(
                body({ chatRef: JOB_TARGETS.chatRef }, { mode: "submodel" }),
                new AbortController().signal,
                { outerLoop: true },
            );
            expect(started.ok).toBe(true);
            if (!started.ok) return;
            const events = await readAll(started.stream);
            expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "ok" } }]);
            await waitFor(() => tab.costs.length > 0);
            expect(h.calls).toHaveLength(2);
            expect(h.calls[1].url).toContain("fallback.proxy.test");
            expect(tab.costs).toEqual([fallbackCost]);

            // Job outer-loop fallback also prices the succeeding fallback connection using its rates.
            const { spec } = jobSpec(records);
            const jobSubSpec = { ...spec, mode: "submodel" as const };
            const jobRes = await requestChatDataOuter(jobSubSpec.arg, jobSubSpec.mode, {
                db: jobSubSpec.loaded.db,
                signal: jobSubSpec.signal,
                fallbackProfileId: "fallback",
                attempt: (arg) => h.registry.runInJob({ ...jobSubSpec, arg }),
            });
            expect(jobRes).toMatchObject({ type: "success", result: "ok" });
            expect(jobRes.request?.cost?.()).toEqual(fallbackCost);
        } finally {
            await h.registry.dispose();
        }
    });
});
