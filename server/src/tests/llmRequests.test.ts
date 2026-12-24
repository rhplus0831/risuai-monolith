// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { LLMFlags, LLMFormat, LLMTokenizer } from "../../../shared/llm.ts";
import type { LlmRequestBody } from "../../../shared/llm/request.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import { createLlmRequests, IDLE_COMMENT_MS, MAX_REQUESTS_PER_CLIENT } from "../llm/requests.ts";
import { parseLlmRequestBody } from "../routes/llm.ts";
import { messages } from "../llm/messages.ts";
import { createOpenRouterModelCache, getFreeOpenRouterModels } from "../llm/openrouter.ts";
import { collectStreamingText, requestChatDataOuter } from "../llm/outer.ts";
import { createTokenCounter } from "../prompt/tokens.ts";
import type { Tokenizers } from "../prompt/tokenizers/index.ts";
import { allowListenerOrigin, sleep, waitFor } from "./testSupport.ts";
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
    makeRecords,
    PROVIDER,
    readAll,
    type Records,
    run,
    SECRET,
    sse,
    terminal,
    types,
    UUID,
} from "./llmRequestsHarness.ts";

// The live requests of `POST /api/llm/request` (`server/src/llm/requests.ts`) over a fake store and
// a recording upstream, with the real ported adapters. The SSE grammar and its one terminal; the
// callback leg (`mcpTool`, `cbs`: ownership, duplicates, deadlines, a failed parse ending the
// request); the lifecycle (pre-aborted admission, an abort mid-stream, the per-client cap,
// maintenance, shutdown); the secret-free projection (field by field, protocol intact, a short
// credential, content the tab must get unaltered refused instead); the warmer fence; local Ollama
// and a real Node WebSocket to an OobaLegacy upstream. The HTTP routes are in `llmRoutes.test.ts`.

const answer = (
    registry: ReturnType<typeof createLlmRequests>,
    id: string,
    callbackId: string,
    value: unknown,
    clientId = "client-a",
) => registry.answer(id, clientId, { callbackId, outcome: "answered", value });

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("a buffered request", () => {
    it("replays prompt markers from one metadata read for the bound chat only, respecting uploaded records", async () => {
        const records = makeRecords();
        const store = fakeStore(records);
        const record = { call: { id: "roll", name: "dice", arg: {} }, response: [{ type: "text", text: "four" }] };
        const chatMeta = vi.fn(() => ({ data: { toolCalls: { roll: record } } }));
        Object.assign(store, { chatMeta });
        const { registry, calls } = harness(records, () => chat("ok"), { store });
        const chatRef = { chaId: "c", chatId: "k" };
        const prompt = {
            formated: [
                { role: "assistant", content: "Roll <tool_call>rolldice</tool_call><tool_call>unknown</tool_call>" },
                { role: "user", content: "Again?" },
            ],
        };
        const stored = async (arg: Record<string, unknown>) => {
            const parsed = parseLlmRequestBody({ ...body(arg), readStoredToolRecords: true });
            if (typeof parsed === "string") throw new Error(parsed);
            await run(registry, parsed);
        };
        try {
            await stored({ chatRef });
            await stored(prompt);
            await run(
                registry,
                body(
                    { ...prompt, chatRef },
                    { toolRecords: { "rolldice": { ...record, response: [{ type: "text", text: "uploaded" }] } } },
                ),
            );
            expect(JSON.parse(calls[2].body).messages).toContainEqual(
                expect.objectContaining({ role: "tool", content: "uploaded" }),
            );
            expect(chatMeta).not.toHaveBeenCalled();
            await stored({ ...prompt, chatRef });
            expect(chatMeta).toHaveBeenCalledExactlyOnceWith("c", "k");
            expect(JSON.parse(calls[3].body).messages.filter((m: { role: string }) => m.role === "tool")).toEqual([
                expect.objectContaining({ tool_call_id: "roll", content: "four" }),
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("saves signed replies only for model mode with provider opt-in, ignoring client opt-in", async () => {
        const cases = [
            { mode: "model", saveSignatures: true, clientSaving: undefined, saves: true },
            { mode: "translate", saveSignatures: true, clientSaving: true, saves: false },
            { mode: "memory", saveSignatures: true, clientSaving: true, saves: false },
            { mode: "model", saveSignatures: false, clientSaving: true, saves: false },
        ] as const;
        for (const { mode, saveSignatures, clientSaving, saves } of cases) {
            const records = makeRecords({
                preset: { aiModel: "gemini-2.5-flash" },
                secrets: { google: { accessToken: "google-key" } },
            });
            records.providers = normalizeProviders({ saveSignatures });
            const { registry, calls } = harness(records, () =>
                json({
                    candidates: [{ content: { parts: [{ text: "Signed answer", thoughtSignature: "opaque-token" }] } }],
                }),
            );
            try {
                const { events } = await run(
                    registry,
                    body(clientSaving === undefined ? {} : { saveSignatures: clientSaving }, { mode }),
                );
                const inlays = events.filter((event) => event.type === "inlay");
                const label = `${mode}, providers.saveSignatures=${saveSignatures}`;
                expect(inlays, label).toEqual(
                    saves
                        ? [
                              {
                                  type: "inlay",
                                  inlay: {
                                      kind: "signature",
                                      id: expect.stringMatching(UUID),
                                      signature: {
                                          source: "gemini-2.5-flash",
                                          sourceFormat: LLMFormat.GoogleCloud,
                                          signatures: [{ type: "text", content: "opaque-token" }],
                                      },
                                  },
                              },
                          ]
                        : [],
                );
                expect(terminal(events), label).toEqual([
                    {
                        type: "result",
                        response: {
                            type: "success",
                            result: saves ? `Signed answer{{inlayeddata::${inlays[0].inlay.id}}}` : "Signed answer",
                        },
                    },
                ]);
                expect(calls, label).toHaveLength(1);
            } finally {
                await registry.dispose();
            }
        }
    });

    it("reads the profile's model and its bound proxy key, logs the upstream call with its credential masked, and answers one result", async () => {
        const { registry, calls } = harness(makeRecords(), () => chat("plain answer"));
        const { events, raw } = await run(registry, body());
        expect(types(events)).toEqual(["accepted", "log", "result"]);
        expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "plain answer" } }]);
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe(PROVIDER);
        expect(calls[0].headers.authorization).toBe(`Bearer ${SECRET}`);
        expect(JSON.parse(calls[0].body)).toMatchObject({
            model: "mock-model",
            messages: [{ role: "user", content: "hi" }],
        });
        const log = events.find((event) => event.type === "log") as { entry: Record<string, string> };
        expect(JSON.parse(log.entry.header)).toMatchObject({ Authorization: "[redacted]" });
        expect(log.entry.url).toBe(PROVIDER);
        expect(raw).not.toContain(SECRET);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("sends a model's answer as it is (recorded: success text is not redacted) but redacts a fail result and a preview", async () => {
        const { registry } = harness(makeRecords(), (_call, index) =>
            index === 1 ? json({ error: { message: `bad key ${SECRET}` } }, 401) : chat(`echo ${SECRET}`),
        );
        const success = await run(registry, body());
        expect(terminal(success.events)[0]).toEqual({
            type: "result",
            response: { type: "success", result: `echo ${SECRET}` },
        });
        const failed = await run(registry, body());
        const fail = terminal(failed.events)[0] as { response: { type: string; result: string } };
        expect(fail.response.type).toBe("fail");
        expect(fail.response.result).toContain("[redacted]");
        expect(failed.raw).not.toContain(SECRET);
        const preview = await run(registry, body({ previewBody: true }));
        const previewResult = (terminal(preview.events)[0] as { response: { result: string } }).response.result;
        expect(JSON.parse(previewResult)).toMatchObject({
            url: PROVIDER,
            headers: { Authorization: "Bearer [redacted]" },
        });
        expect(preview.raw).not.toContain(SECRET);
        await registry.dispose();
    });

    it("sends an SSE comment every idle interval while a quiet provider answers, and stops once the request ends", async () => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        let answer!: (response: Response) => void;
        const { registry } = harness(makeRecords(), () => new Promise<Response>((resolve) => (answer = resolve)));
        const started = registry.start(body(), new AbortController().signal);
        expect(started.ok).toBe(true);
        const reader = (started as { stream: ReadableStream<Uint8Array> }).stream.getReader();
        const decoder = new TextDecoder();
        let text = "";
        const reading = (async () => {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                text += decoder.decode(value, { stream: true });
            }
        })();
        await waitFor(() => answer !== undefined);
        // An interval that saw an event sends nothing; each later quiet interval sends one comment.
        await vi.advanceTimersByTimeAsync(IDLE_COMMENT_MS * 3);
        expect(text.match(/^: idle$/gm)).toHaveLength(2);
        answer(chat("late answer"));
        await reading;
        expect(text.endsWith("\n\n")).toBe(true);
        expect(text).toContain('"late answer"');
        expect(vi.getTimerCount()).toBe(0);
        vi.useRealTimers();
        await registry.dispose();
    });

    it("answers a missing preset or persona as a fail result that is neither retried nor fallen back, never a redirect to another record", async () => {
        const { registry, calls } = harness(makeRecords(), () => chat("x"));
        const gone = await run(registry, { ...body(), context: { ...body().context, presetId: "missing" } });
        expect(terminal(gone.events)).toEqual([
            {
                type: "result",
                noFallback: true,
                response: { type: "fail", result: "The request's preset no longer exists", noRetry: true },
            },
        ]);
        const persona = await run(registry, { ...body(), context: { ...body().context, personaId: "missing" } });
        expect(terminal(persona.events)).toMatchObject([
            {
                type: "result",
                noFallback: true,
                response: { type: "fail", noRetry: true },
            },
        ]);
        expect((terminal(persona.events)[0] as { response: { result: string } }).response.result).toContain("persona");
        expect(calls).toHaveLength(0);
        await registry.dispose();
    });

    it.each([
        {
            answer: "an answer that opens with the replying character's name",
            message: { content: "Speaker: Hello" },
            result: "Speaker: Hello",
        },
        {
            answer: "an answer that names the replying character again",
            message: { content: "Hello\nSpeaker: a second turn" },
            result: "Hello\nSpeaker: a second turn",
        },
        {
            answer: "thinking that quotes a prompt marker",
            message: { thinking: "The system: prompt wants a greeting.", content: "Hello" },
            result: "<Thoughts>\nThe system: prompt wants a greeting.\n</Thoughts>\n\nHello",
        },
    ])("returns $answer whole from Ollama without streaming", async ({ message, result }) => {
        // The Ollama fields are profile fields.
        const records = makeRecords({
            preset: { aiModel: "ollama-hosted", ollamaURL: "http://ollama.test", ollamaModel: "llama" },
        });
        const { registry, calls } = harness(records, () => json({ message, done: true }));
        const { events } = await run(registry, {
            ...body(),
            context: { ...body().context, speakerId: "s" },
        });
        expect(terminal(events)[0]).toEqual({
            type: "result",
            response: { type: "success", result, model: "ollama-hosted" },
        });
        expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/api/chat"]);
        await registry.dispose();
    });

    it("refuses a Plugin or WebLLM model (they run in the tab) without a retry", async () => {
        const { registry, calls } = harness(makeRecords({ preset: { aiModel: "custom" } }), () => chat("x"));
        const { events } = await run(registry, body());
        expect(terminal(events)).toEqual([
            {
                type: "result",
                noFallback: true,
                response: {
                    type: "fail",
                    result: "Plugin Legacy runs in the browser, not on the server.",
                    noRetry: true,
                },
            },
        ]);
        expect(calls).toHaveLength(0);
        await registry.dispose();
    });
});

describe("request interceptions at the provider", () => {
    const requestInterceptions = [
        {
            id: "instruction",
            enabled: true,
            modes: ["memory"],
            position: "start",
            prompt: {
                type: "plain",
                type2: "normal",
                role: "system",
                text: "Global instruction.",
                name: "Private label",
            },
        },
        {
            id: "reminder",
            enabled: true,
            modes: ["memory"],
            position: "end",
            prompt: { type: "plain", type2: "normal", role: "user", text: "Remember this." },
        },
    ];

    it("sends interception messages only for a listed request mode", async () => {
        const records = makeRecords({
            preset: { enableCustomFlags: true, customFlags: [LLMFlags.hasFullSystemPrompt] },
        });
        records.providers = normalizeProviders({ requestInterceptions });
        const { registry, calls } = harness(records, () => chat("answer"));
        try {
            for (const mode of ["memory", "translate"] as const) {
                const { events } = await run(registry, body({}, { mode }));
                expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "answer" } }]);
            }
            expect(calls.map((call) => JSON.parse(call.body).messages)).toEqual([
                [
                    { role: "system", content: "Global instruction." },
                    { role: "user", content: "hi" },
                    { role: "user", content: "Remember this." },
                ],
                [{ role: "user", content: "hi" }],
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("joins a start interception to the first system block before sending", async () => {
        const records = makeRecords({
            preset: { enableCustomFlags: true, customFlags: [LLMFlags.hasFirstSystemPrompt] },
        });
        records.providers = normalizeProviders({ requestInterceptions });
        const { registry, calls } = harness(records, () => chat("answer"));
        try {
            await run(
                registry,
                body(
                    {
                        formated: [
                            { role: "system", content: "Existing instruction." },
                            { role: "user", content: "hi" },
                        ],
                    },
                    { mode: "memory" },
                ),
            );
            expect(calls.map((call) => JSON.parse(call.body).messages)).toEqual([
                [
                    { role: "system", content: "Global instruction.\n\nExisting instruction." },
                    { role: "user", content: "hi" },
                    { role: "user", content: "Remember this." },
                ],
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("sends exactly one copy of each interception on a retried request", async () => {
        const records = makeRecords({
            preset: { enableCustomFlags: true, customFlags: [LLMFlags.hasFirstSystemPrompt] },
        });
        records.providers = normalizeProviders({ requestInterceptions, requestRetrys: 1 });
        const { registry, calls } = harness(records, (_call, index) =>
            index === 0 ? json({ error: { message: "Please retry" } }, 503) : chat("answer"),
        );
        const { spec } = jobSpec(records);
        spec.mode = "memory";
        spec.arg.formated = [
            { role: "system", content: "Existing instruction." },
            { role: "user", content: "hi" },
        ];
        try {
            const result = await requestChatDataOuter(spec.arg, spec.mode, {
                db: spec.loaded.db,
                signal: spec.signal,
                attempt: (arg) => registry.runInJob({ ...spec, arg }),
            });
            expect(result).toMatchObject({ type: "success", result: "answer" });
            const expected = [
                { role: "system", content: "Global instruction.\n\nExisting instruction." },
                { role: "user", content: "hi" },
                { role: "user", content: "Remember this." },
            ];
            expect(calls.map((call) => JSON.parse(call.body).messages)).toEqual([expected, expected]);
        } finally {
            await registry.dispose();
        }
    });
});

describe("a streaming request", () => {
    it("frames adjacent Ollama Cloud objects and NDJSON once, including separators split across reads", async () => {
        const records = makeRecords({
            preset: { aiModel: "ollama-cloud", ollamaCloudModel: "llama", ollamaRequestFormat: LLMFormat.Ollama },
            secrets: { ollamaApiKey: "ollama-key" },
        });
        records.providers = normalizeProviders({ useStreaming: true });
        const part = (content: string, done = false) => JSON.stringify({ message: { content }, done });
        const chunks = [part('}"'), "\r", "\n" + part("a") + part("b") + "\n", part("c", true) + "\n"];
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
                controller.close();
            },
        });
        const { registry } = harness(records, () => new Response(stream));
        try {
            const { events } = await run(registry, body({ useStreaming: true }));
            expect(terminal(events)).toEqual([{ type: "end" }]);
            expect(events.filter((event) => event.type === "chunk")).toEqual([
                { type: "chunk", set: { 0: '}"' } },
                ...["a", "b", "c"].map((letter) => ({ type: "chunk", append: { 0: letter } })),
            ]);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            await registry.dispose();
        }
    });

    it("announces `streaming`, sends each cumulative change as a suffix append, and ends with exactly one `end`", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const { registry } = harness(records, () =>
            sse(
                ["Hel", "lo ", "wor", "ld"]
                    .map((part) => JSON.stringify({ choices: [{ delta: { content: part } }] }))
                    .concat("[DONE]"),
            ),
        );
        const { events } = await run(registry, body({ useStreaming: true }));
        expect(events[0]).toEqual({ type: "accepted", id: expect.any(String) });
        expect(types(events).filter((type) => type !== "log")).toEqual([
            "accepted",
            "streaming",
            "chunk",
            "chunk",
            "chunk",
            "chunk",
            "end",
        ]);
        const chunks = events.filter((event) => event.type === "chunk") as {
            set?: Record<string, string>;
            append?: Record<string, string>;
        }[];
        expect(chunks[0]).toEqual({ type: "chunk", set: { "0": "Hel" } });
        expect(chunks.slice(1)).toEqual([
            { type: "chunk", append: { "0": "lo " } },
            { type: "chunk", append: { "0": "wor" } },
            { type: "chunk", append: { "0": "ld" } },
        ]);
        expect(terminal(events)).toHaveLength(1);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("redacts a Responses API provider error and ends the stream with a typed failure", async () => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.OpenAIResponseAPI } });
        (records.providers as Record<string, unknown>).useStreaming = true;
        const { registry } = harness(records, () =>
            sse([JSON.stringify({ type: "response.failed", error: { message: `Invalid API key ${SECRET}` } })]),
        );
        const { events, raw } = await run(registry, body({ useStreaming: true }));
        expect(types(events).filter((type) => type !== "log")).toEqual(["accepted", "streaming", "error"]);
        expect(events.at(-1)).toEqual({ type: "error", message: '{"message":"Invalid API key [redacted]"}' });
        expect(raw).not.toContain(SECRET);
        await registry.dispose();
    });

    it("ends a stream whose upstream fails after it began with one `error` terminal", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const upstream = heldSse(JSON.stringify({ choices: [{ delta: { content: "a" } }] }));
        const { registry } = harness(records, upstream.respond);
        const { events, raw } = await run(registry, body({ useStreaming: true }), async (event) => {
            if (event.type === "chunk") (await upstream.firstChunk).fail(new Error(`socket reset by ${SECRET}`));
        });
        expect(types(events).filter((type) => type !== "log")).toEqual(["accepted", "streaming", "chunk", "error"]);
        expect(raw).not.toContain(SECRET);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });
});

describe("the callback leg", () => {
    const tools = [{ name: "rollDice", description: "roll", inputSchema: { type: "object" } }];
    const toolCall = (id = "call_1", args: unknown = { sides: 6 }) =>
        chat("", {
            tool_calls: [{ id, type: "function", function: { name: "rollDice", arguments: JSON.stringify(args) } }],
        });

    it("runs a tool through an `mcpTool` callback, sends the remembered record before the result, and ignores a repeated answer", async () => {
        const { registry, calls } = harness(makeRecords(), (call) => (afterTool(call) ? chat("rolled") : toolCall()));
        const results: string[] = [];
        const { events } = await run(registry, body({ rememberToolUsage: true }, { tools }), (event, id) => {
            if (event.type === "callback" && event.name === "mcpTool") {
                expect(event.payload).toEqual({ name: "rollDice", args: { sides: 6 } });
                results.push(answer(registry, id, event.id, [{ type: "text", text: "4" }]));
                results.push(answer(registry, id, event.id, [{ type: "text", text: "5" }]));
                results.push(answer(registry, id, "unknown-callback", []));
                results.push(answer(registry, id, event.id, [], "client-b"));
            }
        });
        expect(results).toEqual(["accepted", "ignored", "missing", "missing"]);
        expect(JSON.parse(calls[1].body).messages).toContainEqual({
            role: "tool",
            content: "4",
            tool_call_id: "call_1",
        });
        const sequence = types(events).filter((type) => type !== "log");
        expect(sequence.indexOf("toolRecord")).toBeLessThan(sequence.indexOf("result"));
        const record = (events.find((event) => event.type === "toolRecord") as { record: unknown }).record;
        // The OpenAI adapter remembers the arguments as the provider sent them: a JSON string.
        expect(record).toEqual({
            call: { id: "call_1", name: "rollDice", arg: '{"sides":6}' },
            response: [{ type: "text", text: "4" }],
        });
        expect(terminal(events)[0]).toMatchObject({ response: { type: "success" } });
        expect((terminal(events)[0] as { response: { result: string } }).response.result).toContain(
            "<tool_call>call_1rollDice</tool_call>",
        );
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("keeps a tool's text alongside resource links and newer content without repeating the callback", async () => {
        const { registry, calls } = harness(makeRecords(), (call) => (afterTool(call) ? chat("rolled") : toolCall()));
        try {
            const { events } = await run(registry, body({}, { tools }), (event, id) => {
                if (event.type === "callback" && event.name === "mcpTool") {
                    answer(registry, id, event.id, [
                        { type: "resource_link", name: "score", uri: "test://score" },
                        { type: "text", text: "4" },
                        { type: "new_format", payload: {} },
                    ]);
                }
            });
            expect(terminal(events)).toMatchObject([
                { type: "result", response: { type: "success", result: expect.stringContaining("rolled") } },
            ]);
            expect(events.filter((event) => event.type === "callback")).toHaveLength(1);
            expect(JSON.parse(calls[1].body).messages).toContainEqual({
                role: "tool",
                content: "4",
                tool_call_id: "call_1",
            });
        } finally {
            await registry.dispose();
        }
    });

    it("asks the tab to parse the interface schema and the extraction path in order, and fails the request when a `cbs` parse fails", async () => {
        const records = makeRecords({
            preset: {
                jsonSchemaEnabled: true,
                jsonSchema: "interface Answer {\n  answer: string\n}",
                extractJson: "{{getvar::path}}",
            },
        });
        const { registry } = harness(records, () => chat('{"answer":"forty-two"}'));
        const asked: string[] = [];
        const ok = await run(registry, body(), (event, id) => {
            if (event.type === "callback" && event.name === "cbs") {
                asked.push(event.payload.text);
                expect(event.payload.chatRef).toBeNull();
                answer(
                    registry,
                    id,
                    event.id,
                    event.payload.text === "{{getvar::path}}" ? "answer" : event.payload.text,
                );
            }
        });
        expect(asked[0]).toMatch(/^interface Answer/);
        expect(asked).toContain("{{getvar::path}}");
        expect(terminal(ok.events)[0]).toEqual({ type: "result", response: { type: "success", result: "forty-two" } });

        // The adapter's own catch would fall back to the raw text; the failure ends the request anyway.
        const failed = await run(registry, body(), (event, id) => {
            if (event.type === "callback" && event.name === "cbs" && event.payload.text === "{{getvar::path}}") {
                registry.answer(id, "client-a", { callbackId: event.id, outcome: "failed", error: "parser broke" });
            } else if (event.type === "callback" && event.name === "cbs") {
                answer(registry, id, event.id, event.payload.text);
            }
        });
        expect(terminal(failed.events)).toEqual([{ type: "error", message: "CBS: parser broke" }]);
        const malformed = await run(registry, body(), (event, id) => {
            if (event.type === "callback") {
                answer(registry, id, event.id, 42);
            }
        });
        expect(terminal(malformed.events)).toEqual([
            { type: "error", message: "The cbs callback answered a value that is not a string" },
        ]);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("sends the request's chat for a local stop string parse, and the selected chat is the tab's business", async () => {
        const records = makeRecords({
            preset: {
                aiModel: "ooba",
                localStopStrings: ["{{user}}:\\nend"],
                textgenWebUIBlockingURL: "https://ooba.test/api",
            },
        });
        const { registry, calls } = harness(records, () => json({ choices: [{ text: "done" }] }));
        const chatRef = { chaId: "c", chatId: "k" };
        const asked: unknown[] = [];
        await run(registry, body({ chatRef }), (event, id) => {
            if (event.type === "callback" && event.name === "cbs") {
                asked.push(event.payload);
                answer(registry, id, event.id, "Uma:\nend");
            }
        });
        expect(asked).toEqual([{ text: "{{user}}:\nend", chatRef }]);
        expect(JSON.parse(calls[0].body).stop).toEqual(["Uma:\nend"]);
        await registry.dispose();
    });

    it("ends the request when a callback is not answered by its absolute deadline, and treats an answer past it as late", async () => {
        let now = 1_000_000;
        const { registry } = harness(makeRecords(), (call) => (afterTool(call) ? chat("rolled") : toolCall()), {
            now: () => now,
        });
        // A late answer: the clock passed the deadline before the answer arrived (the timer did not fire yet).
        const late = await run(registry, body({}, { tools }), (event, id) => {
            if (event.type === "callback") {
                now += 60_001;
                expect(answer(registry, id, event.id, [{ type: "text", text: "4" }])).toBe("ignored");
            }
        });
        expect(terminal(late.events)).toEqual([
            { type: "error", message: "The client did not answer the mcpTool callback in time" },
        ]);

        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const started = registry.start(body({}, { tools }), new AbortController().signal);
        expect(started.ok).toBe(true);
        const events = readAll((started as { stream: ReadableStream<Uint8Array> }).stream);
        await vi.advanceTimersByTimeAsync(10);
        expect(registry.liveCount()).toBe(1);
        // The timer wakes early: the clock decides. At the deadline the request ends.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(registry.liveCount()).toBe(1);
        now += 60_001;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(terminal(await events)).toEqual([
            { type: "error", message: "The client did not answer the mcpTool callback in time" },
        ]);
        expect(registry.liveCount()).toBe(0);
        vi.useRealTimers();
        await registry.dispose();
    });

    it("refuses a callback payload or a remembered record that carries a stored credential instead of altering it", async () => {
        let variant: "key" | "id" = "key";
        const { registry, calls } = harness(makeRecords(), (call) =>
            afterTool(call)
                ? chat("x")
                : variant === "key"
                  ? toolCall("call_1", { [SECRET]: "value" })
                  : toolCall(SECRET, {}),
        );
        const key = await run(registry, body({ rememberToolUsage: true }, { tools }));
        expect(types(key.events)).not.toContain("callback");
        expect(terminal(key.events)).toEqual([
            {
                type: "error",
                message: "The mcpTool callback's payload carries a stored credential; it is not sent to the tab",
            },
        ]);
        expect(key.raw).not.toContain(SECRET);
        variant = "id";
        const id = await run(registry, body({ rememberToolUsage: true }, { tools }), (event, requestId) => {
            if (event.type === "callback") {
                answer(registry, requestId, event.id, [{ type: "text", text: "4" }]);
            }
        });
        expect(types(id.events)).not.toContain("toolRecord");
        expect(terminal(id.events)).toEqual([
            { type: "error", message: "A remembered tool call carries a stored credential; it is not sent to the tab" },
        ]);
        expect(id.raw).not.toContain(SECRET);
        // The record is refused after the tool ran and before the follow-up request: one upstream call each.
        expect(calls).toHaveLength(2);
        await registry.dispose();
    });

    it("keeps the event types, ids, names, and a clean tool record intact with a short stored credential", async () => {
        const { registry } = harness(makeRecords({ proxyKey: "q7" }), (call) =>
            afterTool(call) ? chat("done") : toolCall("call-1", { value: "input" }),
        );
        const { events } = await run(registry, body({ rememberToolUsage: true }, { tools }), (event, id) => {
            if (event.type === "callback") {
                expect(event.name).toBe("mcpTool");
                answer(registry, id, event.id, [{ type: "text", text: "hello" }]);
            }
        });
        expect(types(events).filter((type) => type !== "log")).toEqual([
            "accepted",
            "callback",
            "toolRecord",
            "result",
        ]);
        expect((events.find((event) => event.type === "toolRecord") as { record: unknown }).record).toEqual({
            call: { id: "call-1", name: "rollDice", arg: '{"value":"input"}' },
            response: [{ type: "text", text: "hello" }],
        });
        await registry.dispose();
    });
});

describe("the lifecycle", () => {
    it("refuses a request whose client was gone before admission, and registers nothing", async () => {
        const { registry, calls } = harness(makeRecords(), () => chat("x"));
        const controller = new AbortController();
        controller.abort();
        expect(registry.start(body(), controller.signal)).toEqual({
            ok: false,
            status: 400,
            error: "The client went away",
        });
        await sleep(5);
        expect(registry.liveCount()).toBe(0);
        expect(calls).toHaveLength(0);
        await registry.dispose();
    });

    it("aborts the upstream fetch and ends the request when its client leaves after the first chunk", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const upstream = heldSse(JSON.stringify({ choices: [{ delta: { content: "Hel" } }] }));
        const { registry } = harness(records, upstream.respond);
        const controller = new AbortController();
        const { events } = await run(
            registry,
            body({ useStreaming: true }),
            (event) => {
                if (event.type === "chunk") {
                    controller.abort();
                }
            },
            controller.signal,
        );
        expect(types(events).filter((type) => type !== "log")).toEqual(["accepted", "streaming", "chunk", "error"]);
        expect(terminal(events)).toEqual([{ type: "error", message: "The client went away" }]);
        expect((await upstream.firstChunk).signal.aborted).toBe(true);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("ends a request whose stream the reader cancelled", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const upstream = heldSse(JSON.stringify({ choices: [{ delta: { content: "a" } }] }));
        const { registry } = harness(records, upstream.respond);
        const started = registry.start(body({ useStreaming: true }), new AbortController().signal);
        if (!started.ok) {
            throw new Error("not started");
        }
        const reader = started.stream.getReader();
        expect((await reader.read()).done).toBe(false);
        const { signal } = await upstream.firstChunk;
        await reader.cancel();
        expect(signal.aborted).toBe(true);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("caps the live requests per client and refuses new ones during maintenance and after shutdown began", async () => {
        const records = makeRecords();
        (records.providers as Record<string, unknown>).useStreaming = true;
        const upstream = heldSse(JSON.stringify({ choices: [{ delta: { content: "a" } }] }));
        const { registry } = harness(records, upstream.respond);
        const started: ReadableStream<Uint8Array>[] = [];
        for (let i = 0; i < MAX_REQUESTS_PER_CLIENT; i++) {
            const result = registry.start(body({ useStreaming: true }), new AbortController().signal);
            expect(result.ok).toBe(true);
            started.push((result as { stream: ReadableStream<Uint8Array> }).stream);
        }
        expect(registry.start(body(), new AbortController().signal)).toMatchObject({ ok: false, status: 429 });
        expect(registry.start({ ...body(), clientId: "client-b" }, new AbortController().signal)).toMatchObject({
            ok: true,
        });
        expect(registry.liveCount()).toBe(MAX_REQUESTS_PER_CLIENT + 1);

        const { signal } = await upstream.firstChunk;
        registry.pause("The server data is being replaced");
        expect(registry.start(body(), new AbortController().signal)).toMatchObject({ ok: false, status: 503 });
        expect(signal.aborted).toBe(true);
        expect(registry.liveCount()).toBe(0);
        for (const stream of started) {
            expect(terminal(await readAll(stream))).toEqual([
                { type: "error", message: "The server data is being replaced" },
            ]);
        }
        registry.resume();
        expect(registry.start(body(), new AbortController().signal)).toMatchObject({ ok: true });
        registry.beginShutdown();
        expect(registry.start(body(), new AbortController().signal)).toMatchObject({ ok: false, status: 503 });
        await registry.dispose();
        expect(registry.liveCount()).toBe(0);
    });

    it("does not register the Claude warmer for a request that maintenance ended while its adapter was still preparing", async () => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.Anthropic } });
        (records.providers as Record<string, unknown>).claudeRetrivalCaching = true;
        const registrations: string[] = [];
        let paused = false;
        const { registry } = harness(
            records,
            () =>
                json({
                    content: [{ type: "text", text: "claude" }],
                    usage: { cache_creation_input_tokens: 64 },
                }),
            {
                claudeObserver: {
                    register: () => registrations.push(paused ? "after pause" : "live"),
                    reset: () => (paused = true),
                    dispose() {},
                } as never,
            },
        );
        const cachedBody = () => body({ formated: [{ role: "user", content: "hi", cachePoint: true }] });
        const live = await run(registry, cachedBody());
        expect(terminal(live.events)[0]).toEqual({ type: "result", response: { type: "success", result: "claude" } });
        expect(registrations).toEqual(["live"]);
        const started = registry.start(cachedBody(), new AbortController().signal);
        registry.pause("maintenance");
        expect(started.ok).toBe(true);
        await readAll((started as { stream: ReadableStream<Uint8Array> }).stream);
        await sleep(10);
        expect(registrations).toEqual(["live"]);
        await registry.dispose();
    });

    it("aborts a local Ollama request with the request (buffered), with no late success and no live entry", async () => {
        const records = makeRecords({
            preset: {
                aiModel: "ollama-hosted",
                ollamaURL: "http://ollama.test",
                ollamaModel: "llama",
                maxResponse: 250,
            },
        });
        records.providers = normalizeProviders({
            applyAdditionalParamsToAll: true,
            additionalParams: [
                ["options.num_predict", "999"],
                ["options.temperature", "0.25"],
            ],
        });
        let fetched!: (call: { body: string; signal?: AbortSignal }) => void;
        let release!: (value: Response) => void;
        const upstream = new Promise<{ body: string; signal?: AbortSignal }>((resolve) => (fetched = resolve));
        const late = new Promise<Response>((resolve) => (release = resolve));
        const { registry } = harness(records, (call) => {
            fetched(call);
            return late;
        });
        const controller = new AbortController();
        try {
            const started = registry.start(body({ maxTokens: 17 }), controller.signal);
            if (!started.ok) throw new Error(started.error);
            const init = await upstream;
            expect(JSON.parse(init.body)).toMatchObject({
                options: { num_predict: 17, temperature: 0.25 },
            });
            controller.abort();
            const events = await readAll(started.stream);
            expect(terminal(events)).toEqual([{ type: "error", message: "The client went away" }]);
            expect(init.signal?.aborted).toBe(true);
            expect(registry.liveCount()).toBe(0);
        } finally {
            controller.abort();
            release(json({ message: { content: "late answer" }, done: true }));
            await registry.dispose();
        }
        expect(registry.liveCount()).toBe(0);
    });
});

describe("OobaLegacy over a real Node WebSocket", () => {
    async function socketServer(onMessage: (socket: import("ws").WebSocket, body: string) => void) {
        const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
        await new Promise<void>((resolve) => server.once("listening", resolve));
        allowListenerOrigin(server);
        server.on("connection", (socket) => socket.on("message", (body) => onMessage(socket, body.toString())));
        const { port } = server.address() as { port: number };
        return { url: `ws://127.0.0.1:${port}/api/v1/stream`, close: () => server.close() };
    }

    function oobaRecords(streamUrl: string, useStreaming = true) {
        const records = makeRecords({
            preset: {
                aiModel: "mancer",
                maxContext: 8192,
                maxResponse: 250,
                textgenWebUIStreamURL: streamUrl,
                textgenWebUIBlockingURL: "http://ooba.test/api",
            },
        });
        (records.providers as Record<string, unknown>).useStreaming = useStreaming;
        return records;
    }

    function sendHello(socket: import("ws").WebSocket) {
        socket.send(JSON.stringify({ event: "text_stream", text: "Hel" }));
        socket.send(JSON.stringify({ event: "text_stream", text: "lo" }));
        socket.send(JSON.stringify({ event: "stream_end" }));
    }

    it.each(["lua", "trigger"] as const)(
        "delivers cumulative snapshots to a streaming %s job request",
        async (source) => {
            const server = await socketServer(sendHello);
            const records = oobaRecords(server.url, source === "trigger");
            const { registry } = harness(records, () => chat("x"));
            try {
                const { spec } = jobSpec(records, { source, streaming: true });
                if (source === "lua") spec.arg.forceStreaming = true;
                const response = await registry.runInJob(spec);
                if (response.type !== "streaming") throw new Error(`Expected a stream, got ${response.type}`);
                if (source === "lua") {
                    const snapshots = [];
                    for await (const chunk of response.result) snapshots.push(chunk);
                    expect(snapshots).toEqual([{ "0": "Hel" }, { "0": "Hello" }]);
                } else {
                    expect(await collectStreamingText(response.result)).toBe("Hello");
                }
                expect(registry.liveCount()).toBe(0);
            } finally {
                await registry.dispose();
                server.close();
            }
        },
    );

    it("streams the cumulative text as strings (`chunkText`, recorded) and ends at `stream_end`", async () => {
        const sent: unknown[] = [];
        const server = await socketServer((socket, body) => {
            sent.push(JSON.parse(body));
            sendHello(socket);
        });
        try {
            const { registry } = harness(oobaRecords(server.url), () => chat("x"));
            const { events } = await run(registry, body({ useStreaming: true, maxTokens: 17 }));
            expect(sent).toEqual([expect.objectContaining({ max_new_tokens: 17, truncation_length: 8192 })]);
            expect(types(events)).toEqual(["accepted", "streaming", "chunkText", "chunkText", "end"]);
            expect(events.filter((event) => event.type === "chunkText")).toEqual([
                { type: "chunkText", value: "Hel" },
                { type: "chunkText", value: "Hello" },
            ]);
            expect(registry.liveCount()).toBe(0);
            await registry.dispose();
        } finally {
            server.close();
        }
    });

    it("ends the stream with an error on a malformed frame or a close before `stream_end`, without killing the process", async () => {
        const malformed = await socketServer((socket) => socket.send("not-json"));
        const closing = await socketServer((socket) => socket.close(1011));
        try {
            const { registry } = harness(oobaRecords(malformed.url), () => chat("x"));
            const bad = await run(registry, body({ useStreaming: true }));
            expect(types(bad.events)).toEqual(["accepted", "streaming", "error"]);
            expect((terminal(bad.events)[0] as { message: string }).message).toMatch(/JSON/);
            const { registry: registry2 } = harness(oobaRecords(closing.url), () => chat("x"));
            const closed = await run(registry2, body({ useStreaming: true }));
            expect(types(closed.events)).toEqual(["accepted", "streaming", "error"]);
            expect((terminal(closed.events)[0] as { message: string }).message).toMatch(
                /closed before the stream ended/,
            );
            expect(registry.liveCount()).toBe(0);
            expect(registry2.liveCount()).toBe(0);
            await registry.dispose();
            await registry2.dispose();
        } finally {
            malformed.close();
            closing.close();
        }
    });
});

describe("OOC answer attempts", () => {
    it.each([
        { error: new TypeError("fetch failed"), attempts: 2 },
        { error: Object.assign(new Error("refused"), { status: 403 }), attempts: 1 },
        { error: new DOMException("cancelled", "AbortError"), attempts: 1 },
    ])("only retries a transient connection failure ($error.message)", async ({ error, attempts }) => {
        const records = makeRecords({ preset: { customAPIFormat: LLMFormat.GoogleCloud } });
        records.providers = normalizeProviders({ requestRetrys: 1 });
        const { registry, calls } = harness(records, (_call, index) => {
            if (index === 0) throw error;
            return json({ candidates: [{ content: { parts: [{ text: "done" }] } }] });
        });
        try {
            const started = registry.start(body(), new AbortController().signal, { outerLoop: true });
            if (!started.ok) throw new Error(started.error);
            const result = terminal(await readAll(started.stream));
            expect(calls).toHaveLength(attempts);
            if (attempts === 2) {
                expect(result).toMatchObject([{ type: "result", response: { type: "success", result: "done" } }]);
            } else {
                expect(result).toMatchObject([{ type: "error" }]);
            }
        } finally {
            await registry.dispose();
        }
    });
});

describe("strong-ban cache isolation", () => {
    // Deterministic encoders at the tokenizer boundary: punctuation has id 1, and each
    // family's cat token has a distinct id. The real counter still resolves the scope.
    function banTokens(fetchImpl?: typeof fetch) {
        const catIds: Record<string, number> = {
            o200k_base: 101,
            cl100k_base: 202,
            claude: 303,
            gemmaSentencePiece: 404,
        };
        return createTokenCounter({
            fetchImpl,
            tokenizers: {
                encode: async (family: string, text: string) => {
                    if (!(family in catIds)) throw new Error(`Unexpected tokenizer: ${family}`);
                    return [/cat/i.test(text) ? catIds[family] : /dog/i.test(text) ? catIds[family] + 10 : 1];
                },
            } as unknown as Tokenizers,
        });
    }

    it("deduplicates strong-ban token encoding across phrases and reuses cached encodings", async () => {
        const records = makeRecords({ preset: { aiModel: "gpt4o" } });
        const tokens = banTokens();
        const encode = vi.spyOn(tokens, "encode");
        const { registry, calls } = harness(records, () => chat("ok"), { tokens });
        try {
            for (const phrase of ["cat", "dog"]) {
                const { spec } = jobSpec(records);
                spec.tokenScope.useTokenizerCaching = false;
                spec.arg.biasString = [[phrase, -101]];
                expect(await registry.runInJob(spec)).toMatchObject({ type: "success" });
            }
            const inputs = encode.mock.calls.map(([text]) => text);
            expect(inputs.length).toBeGreaterThan(0);
            expect(new Set(inputs).size).toBe(inputs.length);
            const callsAfterTwo = encode.mock.calls.length;

            const { spec } = jobSpec(records);
            spec.tokenScope.useTokenizerCaching = false;
            spec.arg.biasString = [["cat", -101]];
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success" });
            expect(encode.mock.calls.length - callsAfterTwo).toBe(0);

            expect(calls.map((call) => JSON.parse(call.body).logit_bias)).toEqual([
                { 101: -100 },
                { 111: -100 },
                { 101: -100 },
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("skips an empty strong ban without losing a bias or a valid ban", async () => {
        const records = makeRecords({ preset: { aiModel: "gpt4o" } });
        const { registry, calls } = harness(records, () => chat("ok"), { tokens: banTokens() });
        try {
            const { spec } = jobSpec(records);
            spec.arg.biasString = [
                ["dog", 2],
                ["", -101],
                ["cat", -101],
            ];
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success" });
            expect(JSON.parse(calls[0].body).logit_bias).toEqual({ 111: 2, 101: -100 });
        } finally {
            await registry.dispose();
        }
    });

    it("encodes biases and strong bans locally when Google supplies only counts", async () => {
        const records = makeRecords({
            preset: { aiModel: "xcustom:::model", credentialId: "proxy" },
            secrets: { google: { accessToken: "count-key" } },
        });
        records.customModels = [
            {
                id: "xcustom:::model",
                name: "Custom",
                internalId: "model",
                url: PROVIDER,
                format: LLMFormat.OpenAICompatible,
                flags: [],
                tokenizer: LLMTokenizer.GoogleCloud,
            },
        ];
        records.providers = normalizeProviders({ googleClaudeTokenizing: true });
        const google = vi.fn<typeof fetch>(async () => json({ totalTokens: 7 }));
        const { registry, calls } = harness(records, () => chat("ok"), { tokens: banTokens(google) });
        try {
            const { spec } = jobSpec(records);
            spec.arg.biasString = [
                ["dog", 2],
                ["cat", -101],
            ];
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success" });
            expect(JSON.parse(calls[0].body).logit_bias).toEqual({ 414: 2, 404: -100 });
            expect(google).not.toHaveBeenCalled();
        } finally {
            await registry.dispose();
        }
    });

    it("merges cached ban ids into the current request without restoring an earlier request's biases", async () => {
        const records = makeRecords({ preset: { aiModel: "gpt4o" } });
        const { registry, calls } = harness(records, () => chat("ok"), { tokens: banTokens() });
        try {
            for (const [id, value] of [
                [12345, 10],
                [54321, 20],
            ]) {
                const { spec } = jobSpec(records);
                spec.arg.biasString = [
                    [`[[${id}]]`, value],
                    ["[[101]]", 5],
                    ["cat", -101],
                ];
                expect(await registry.runInJob(spec)).toMatchObject({ type: "success", result: "ok" });
            }
            const { spec } = jobSpec(records);
            spec.arg.biasString = [["dog", -101]];
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success", result: "ok" });
            expect(calls.map((call) => JSON.parse(call.body).logit_bias)).toEqual([
                { 12345: 10, 101: -100 },
                { 54321: 20, 101: -100 },
                { 111: -100 },
            ]);
        } finally {
            await registry.dispose();
        }
    });

    it("recomputes a phrase for another tokenizer exactly as a fresh registry does", async () => {
        // Cover both a catalogue model switch and a tokenizer override on the same model id.
        for (const [first, next, expectedId] of [
            [{ aiModel: "gpt4o" }, { aiModel: "gpt4" }, 202],
            [
                { aiModel: "reverse_proxy", customTokenizer: "tik" },
                { aiModel: "reverse_proxy", customTokenizer: "claude" },
                303,
            ],
        ] as const) {
            const records = makeRecords({ preset: first });
            const nextRecords = makeRecords({ preset: next });
            const warmed = harness(records, () => chat("ok"), { tokens: banTokens() });
            const fresh = harness(nextRecords, () => chat("ok"), { tokens: banTokens() });
            const request = async (registry: typeof warmed.registry, records: Records) => {
                const { spec } = jobSpec(records);
                spec.arg.biasString = [["cat", -101]];
                expect(await registry.runInJob(spec)).toMatchObject({ type: "success", result: "ok" });
            };
            try {
                await request(warmed.registry, records);
                await request(warmed.registry, nextRecords);
                await request(fresh.registry, nextRecords);
                expect(JSON.parse(warmed.calls[0].body).logit_bias).toEqual({ 101: -100 });
                const expected = { [expectedId]: -100 };
                expect(JSON.parse(fresh.calls[0].body).logit_bias).toEqual(expected);
                expect(JSON.parse(warmed.calls[1].body).logit_bias).toEqual(expected);
            } finally {
                await warmed.registry.dispose();
                await fresh.registry.dispose();
            }
        }
    });
});

// A request for a chat (`arg.chatRef`) runs on that chat's binding (`chatRequestBinding`): outside a
// job callback the chat's complete binding, inside a callback of that chat's job the job's targets (a
// `presetChain` pick included). A refusal is a 409 before registration and before the provider, with
// the problems for an incomplete binding, and releases the callback watch. A request without a chat
// is not checked.
describe("a chat's request and its binding", () => {
    const chatRef = { chaId: "c", chatId: "k" };
    const context = (ids: Record<string, unknown>) => ({ context: { ...body().context, ...ids } });

    it("runs a chat request on the chat's binding, refuses other ids (mismatch) or an incomplete binding (with its problems) before the provider, and leaves a request without a chat alone", async () => {
        const records = makeRecords();
        const { registry, calls } = harness(records, () => chat("done"));
        const refused = (request: LlmRequestBody) => registry.start(request, new AbortController().signal);

        const ok = await run(registry, body({ chatRef }));
        expect(terminal(ok.events)[0]).toMatchObject({ response: { type: "success", result: "done" } });
        expect(calls).toHaveLength(1);

        expect(refused(body({ chatRef }, context({ personaId: "b" })))).toEqual({
            ok: false,
            status: 409,
            error: "chatBindingMismatch",
        });
        expect(refused(body({ chatRef }, context({ presetId: "other" })))).toMatchObject({
            status: 409,
            error: "chatBindingMismatch",
        });
        expect(refused(body({ chatRef: { chaId: "c", chatId: "loose" } }))).toEqual({
            ok: false,
            status: 409,
            error: "chatBindingIncomplete",
            problems: [
                { field: "modelPresetId", reason: "unset" },
                { field: "promptPresetId", reason: "unset" },
                { field: "personaId", reason: "unset" },
            ],
        });
        records.chats!["c/k"] = { ...records.chats!["c/k"], bindedPersona: "zz", bindingReview: true };
        expect(refused(body({ chatRef }))).toEqual({
            ok: false,
            status: 409,
            error: "chatBindingIncomplete",
            problems: [{ field: "personaId", reason: "gone" }, { field: "review" }],
        });
        expect(calls).toHaveLength(1);
        expect(registry.liveCount()).toBe(0);

        // No chat: the ids are the caller's (the tab's selection), as before.
        const free = await run(registry, body({}, context({ personaId: "b" })));
        expect(terminal(free.events)[0]).toMatchObject({ response: { type: "success" } });
        expect(calls).toHaveLength(2);
        await registry.dispose();
    });

    it("inside a callback of the chat's own job compares with the job's targets (a presetChain pick), checks another chat against the store, and unwatches the callback on a refusal", async () => {
        const records = makeRecords();
        // The pick exists as a prompt preset (the job re-scoped on it).
        (records.presets as Record<string, unknown>[]).push({
            ...(records.presets as object[])[0],
            id: "picked",
            name: "picked",
        });
        let unwatched = 0;
        const { registry, calls } = harness(records, () => chat("done"), {
            parentCallback: (jobId, clientId, callbackId) =>
                jobId === "job" && clientId === "client-a" && callbackId === "cb"
                    ? {
                          channel: {
                              callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
                          } as never,
                          // The job picked `picked` for its prompt preset: its callbacks run on it.
                          targets: { ...JOB_TARGETS, presetId: "picked" },
                          unwatch: () => unwatched++,
                          endJob() {},
                      }
                    : null,
        });
        const channelCall = { jobId: "job", callbackId: "cb" };
        const refused = (request: LlmRequestBody) => registry.start(request, new AbortController().signal);

        const picked = await run(registry, body({ chatRef }, { channelCall, ...context({ presetId: "picked" }) }));
        expect(terminal(picked.events)[0]).toMatchObject({ response: { type: "success" } });
        expect(calls).toHaveLength(1);
        // The request's end released its watch (the usual cleanup); each refusal below releases its own.
        expect(unwatched).toBe(1);

        // The chat's stored binding is not the job's: refused, and the callback watch is released.
        expect(refused(body({ chatRef }, { channelCall }))).toEqual({
            ok: false,
            status: 409,
            error: "chatBindingMismatch",
        });
        expect(unwatched).toBe(2);
        expect(
            refused(body({ chatRef }, { channelCall, ...context({ presetId: "picked", personaId: "b" }) })),
        ).toMatchObject({
            status: 409,
            error: "chatBindingMismatch",
        });
        expect(unwatched).toBe(3);

        // Another chat's request inside this job's callback: that chat's own binding.
        expect(refused(body({ chatRef: { chaId: "c", chatId: "loose" } }, { channelCall }))).toMatchObject({
            status: 409,
            error: "chatBindingIncomplete",
        });
        expect(unwatched).toBe(4);
        expect(calls).toHaveLength(1);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });

    it("answers 404 for a chat that does not exist (or whose character does not), before registration and the provider, releasing the callback watch of another chat's job", async () => {
        const records = makeRecords();
        let unwatched = 0;
        const { registry, calls } = harness(records, () => chat("done"), {
            parentCallback: (jobId, clientId, callbackId) =>
                jobId === "job" && clientId === "client-a" && callbackId === "cb"
                    ? {
                          channel: {
                              callback: async () => ({ outcome: "refused", refusal: "unregistered", error: "none" }),
                          } as never,
                          targets: { ...JOB_TARGETS },
                          unwatch: () => unwatched++,
                          endJob() {},
                      }
                    : null,
        });
        const refused = (request: LlmRequestBody) => registry.start(request, new AbortController().signal);
        const gone = { ok: false, status: 404, error: "The chat this request is for no longer exists" };

        // The store path: the chat is not listed, or its character is not.
        expect(refused(body({ chatRef: { chaId: "c", chatId: "nope" } }))).toEqual(gone);
        expect(refused(body({ chatRef: { chaId: "zz", chatId: "k" } }))).toEqual(gone);
        expect(unwatched).toBe(0);
        // Inside a callback of chat `k`'s job, a request for another chat that does not exist: the
        // same 404, and the callback watch the admission took is released.
        const channelCall = { jobId: "job", callbackId: "cb" };
        expect(refused(body({ chatRef: { chaId: "c", chatId: "nope" } }, { channelCall }))).toEqual(gone);
        expect(unwatched).toBe(1);
        // A callback that is not running is refused first (409), as before.
        expect(
            refused(
                body({ chatRef: { chaId: "c", chatId: "nope" } }, { channelCall: { ...channelCall, callbackId: "x" } }),
            ),
        ).toMatchObject({
            status: 409,
            error: "The job callback this request names is not running",
        });
        expect(unwatched).toBe(1);
        expect(calls).toHaveLength(0);
        expect(registry.liveCount()).toBe(0);
        await registry.dispose();
    });
});

describe("OpenRouter Free Auto", () => {
    const settings = (openrouterKey = "test-router-one") =>
        makeRecords({
            preset: { aiModel: "openrouter", openrouterRequestModel: "risu/free" },
            secrets: { openrouterKey },
        });
    const model = (id: string, context_length: number, prompt = "0") => ({
        id,
        name: id,
        context_length,
        pricing: { prompt, completion: "0" },
    });
    const catalogue = (id: string) =>
        json({
            data: [
                model("test/paid", 32000, "0.001"),
                model("test/short", 4000),
                model(id, 16000),
                model("test/tied", 16000),
            ],
        });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("reuses the first longest free model across two sends and a preview", async () => {
        const discovery = vi.fn<typeof fetch>(async () => catalogue("test/long"));
        vi.stubGlobal("fetch", discovery);
        const { registry, calls } = harness(settings(), () => chat("ok"));
        try {
            await run(registry, body());
            await run(registry, body({}, { mode: "submodel" }));
            const preview = await run(registry, body({ previewBody: true }));
            expect(terminal(preview.events)).toMatchObject([
                { type: "result", response: { type: "success", result: expect.stringContaining("test/long") } },
            ]);
            expect(calls.map((call) => JSON.parse(call.body).model)).toEqual(["test/long", "test/long"]);
            expect(discovery).toHaveBeenCalledOnce();
        } finally {
            await registry.dispose();
        }
    });

    it("refreshes for a replaced key, after a minute and after maintenance", async () => {
        let now = 0;
        const records = settings();
        const discovery = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(catalogue("test/one"))
            .mockResolvedValueOnce(catalogue("test/two"))
            .mockResolvedValueOnce(catalogue("test/three"))
            .mockResolvedValueOnce(catalogue("test/four"));
        vi.stubGlobal("fetch", discovery);
        const { registry, calls } = harness(records, () => chat("ok"), { now: () => now });
        try {
            await run(registry, body());
            records.llmSecrets = settings("test-router-two").llmSecrets;
            await run(registry, body());
            now += 59_999;
            await run(registry, body());
            now++;
            await run(registry, body());
            registry.pause("maintenance");
            registry.resume();
            await run(registry, body());
            expect(calls.map((call) => JSON.parse(call.body).model)).toEqual([
                "test/one",
                "test/two",
                "test/two",
                "test/three",
                "test/four",
            ]);
            expect(discovery).toHaveBeenCalledTimes(4);
        } finally {
            await registry.dispose();
        }
    });

    it("shares discovery until the last caller leaves and ignores its late response after a replacement", async () => {
        let release!: (value: Response) => void;
        const late = new Promise<Response>((resolve) => {
            release = resolve;
        });
        const discovery = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(catalogue("test/shared"))
            .mockImplementationOnce(() => late)
            .mockResolvedValueOnce(catalogue("test/fresh"));
        vi.stubGlobal("fetch", discovery);
        const openRouterModels = createOpenRouterModelCache(() => 0);
        const get = (key: string, signal = new AbortController().signal) =>
            getFreeOpenRouterModels({ openRouterModels, signal }, key);

        const first = new AbortController();
        const leaving = get("one", first.signal);
        const staying = get("one");
        first.abort(new Error("stopped"));
        expect(discovery).toHaveBeenCalledOnce();
        expect(discovery.mock.calls[0][1]?.signal?.aborted).toBe(false);
        expect(await leaving).toMatchObject({ ok: false, reason: expect.stringContaining("stopped") });
        expect(await staying).toEqual({ ok: true, model: "test/shared" });

        const last = new AbortController();
        const cancelled = get("two", last.signal);
        last.abort();
        expect(discovery.mock.calls[1][1]?.signal?.aborted).toBe(true);
        expect(await cancelled).toMatchObject({ ok: false });
        expect(await get("two")).toEqual({ ok: true, model: "test/fresh" });

        release(catalogue("test/cancelled"));
        // Let the in-memory response and its promise handlers finish before the next lookup.
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(await get("two")).toEqual({ ok: true, model: "test/fresh" });
        expect(await get("one")).toEqual({ ok: true, model: "test/shared" });
        expect(discovery).toHaveBeenCalledTimes(3);
    });

    it("retries failed, malformed and empty discoveries on the next request", async () => {
        const discovery = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(json({ error: { message: "offline" } }, 503))
            .mockResolvedValueOnce(new Response("{"))
            .mockResolvedValueOnce(json({ data: [] }))
            .mockResolvedValueOnce(catalogue("test/recovered"));
        vi.stubGlobal("fetch", discovery);
        const { registry, calls } = harness(settings(), () => chat("ok"));
        try {
            for (let attempt = 0; attempt < 3; attempt++) {
                const { events } = await run(registry, body());
                expect(terminal(events)).toMatchObject([{ type: "result", response: { type: "fail" } }]);
            }
            await run(registry, body());
            await run(registry, body());
            expect(calls.map((call) => JSON.parse(call.body).model)).toEqual(["test/recovered", "test/recovered"]);
            expect(discovery).toHaveBeenCalledTimes(4);
        } finally {
            await registry.dispose();
        }
    });
});

describe("discovered models on the server", () => {
    it("uses static Opus 5 request capabilities for a saved dynamic Anthropic id", async () => {
        const bodies: Record<string, unknown>[] = [];
        for (const id of ["claude-opus-5", "dynamic_anthropic_claude-opus-5"]) {
            const records = makeRecords({
                preset: { aiModel: id, thinkingType: "off", temperature: 70, top_k: 32, top_p: 0.8 },
                secrets: { claudeAPIKey: "anthropic-key" },
            });
            const { registry, calls } = harness(records, () =>
                Response.json({ content: [{ type: "text", text: "ok" }] }),
            );
            try {
                const { events } = await run(registry, body());
                expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "ok" } }]);
                expect(calls).toHaveLength(1);
                expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
                const sent = JSON.parse(calls[0].body) as Record<string, unknown>;
                expect(sent.model).toBe("claude-opus-5");
                expect(sent.thinking).toEqual({ type: "disabled" });
                for (const parameter of ["temperature", "top_k", "top_p"]) {
                    expect(sent, `${id}: unsupported ${parameter}`).not.toHaveProperty(parameter);
                }
                bodies.push(sent);
            } finally {
                await registry.dispose();
            }
        }
        expect(bodies[1]).toEqual(bodies[0]);
    });

    it.each([
        {
            title: "adaptive thinking and no sampling to a model newer than the catalogue",
            id: "claude-opus-5-5",
            preset: {},
            expected: { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" } },
        },
        {
            title: "neither thinking nor sampling to a newer model with thinking off, which refuses the disabled mode",
            id: "claude-opus-5-5",
            preset: { thinkingType: "off" },
            expected: {},
        },
        {
            title: "sampling without the refused pair to an older model under an unlisted name",
            id: "claude-opus-4-5",
            preset: {},
            expected: { temperature: 0.8, top_k: 0 },
        },
    ])("sends $title", async ({ id, preset, expected }) => {
        const records = makeRecords({
            preset: { aiModel: `dynamic_anthropic_${id}`, ...preset },
            secrets: { claudeAPIKey: "anthropic-key" },
        });
        const { registry, calls } = harness(records, () => Response.json({ content: [{ type: "text", text: "ok" }] }));
        try {
            const { events } = await run(registry, body());
            expect(terminal(events)).toEqual([{ type: "result", response: { type: "success", result: "ok" } }]);
            expect(calls).toHaveLength(1);
            const { model, messages, max_tokens, stream, ...settings } = JSON.parse(calls[0].body);
            expect(model).toBe(id);
            expect(settings).toEqual(expected);
        } finally {
            await registry.dispose();
        }
    });

    const cases = [
        {
            id: "dynamic_anthropic_claude-future",
            url: "https://api.anthropic.com/v1/messages",
            model: "claude-future",
            answer: { content: [{ type: "text", text: "ok" }] },
        },
        {
            id: "dynamic_google_gemini-future",
            url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-future:generateContent?key=google-key",
            model: undefined,
            answer: { candidates: [{ content: { parts: [{ text: "ok" }] } }] },
        },
        {
            id: "gpt-future",
            url: "https://api.openai.com/v1/chat/completions",
            model: "gpt-future",
            answer: { choices: [{ message: { content: "ok" } }] },
        },
        {
            id: "gpt-future-response-api",
            url: "https://api.openai.com/v1/responses",
            model: "gpt-future",
            answer: { output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] },
        },
    ];
    it.each(cases)("runs a descriptor-free job for $id", async ({ id, url, model, answer }) => {
        const records = makeRecords({
            preset: { aiModel: id },
            secrets: { openAIKey: "openai-key", claudeAPIKey: "anthropic-key", google: { accessToken: "google-key" } },
        });
        const { registry, calls } = harness(records, () => Response.json(answer));
        try {
            const { spec } = jobSpec(records);
            spec.arg.maxTokens = 123;
            expect(await registry.runInJob(spec)).toMatchObject({ type: "success", result: "ok" });
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe(url);
            expect(JSON.parse(calls[0].body).model).toBe(model);
            if (id === "gpt-future") {
                expect(JSON.parse(calls[0].body).max_completion_tokens).toBe(123);
            }
        } finally {
            await registry.dispose();
        }
    });

    it.each(cases)("resolves a tab request from the saved $id", async ({ id, url, model, answer }) => {
        const records = makeRecords({
            preset: { aiModel: id },
            secrets: { openAIKey: "openai-key", claudeAPIKey: "anthropic-key", google: { accessToken: "google-key" } },
        });
        const { registry, calls } = harness(records, () => Response.json(answer));
        try {
            const { events } = await run(registry, body());
            expect(terminal(events)).toEqual([
                { type: "result", response: expect.objectContaining({ type: "success", result: "ok" }) },
            ]);
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe(url);
            expect(JSON.parse(calls[0].body).model).toBe(model);
            if (id.startsWith("gpt-")) expect(calls[0].headers.authorization).toBe("Bearer openai-key");
        } finally {
            await registry.dispose();
        }
    });
});

describe("discovered model token scopes", () => {
    it.each([
        ["dynamic_anthropic_claude-future", "claude"],
        ["dynamic_google_gemini-future", "gemma"],
        ["gpt-future", "o200k_base"],
        ["gpt-future-response-api", "o200k_base"],
    ])("counts %s with its provider tokenizer", async (id, family) => {
        const records = makeRecords({ preset: { aiModel: id } });
        const encode = vi.fn(async () => [1, 2]);
        const tokens = createTokenCounter({ tokenizers: { encode } as unknown as Tokenizers });
        expect(await tokens.count("count me", jobSpec(records).spec.tokenScope)).toBe(2);
        expect(encode).toHaveBeenCalledExactlyOnceWith(family, "count me");
    });
    it("counts Google tokens with one models prefix and the upstream id", async () => {
        const records = makeRecords({
            preset: { aiModel: "dynamic_google_models/gemini-future" },
            secrets: { google: { accessToken: "count-key" } },
        });
        records.providers = normalizeProviders({ googleClaudeTokenizing: true });
        const fetchImpl = vi.fn(async () => Response.json({ totalTokens: 7 }));
        const encode = vi.fn(async () => [1]);
        const tokens = createTokenCounter({ tokenizers: { encode } as unknown as Tokenizers, fetchImpl });
        expect(await tokens.count("count me", jobSpec(records).spec.tokenScope)).toBe(7);
        expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-future:countTokens?key=count-key",
            expect.objectContaining({ method: "POST" }),
        );
        expect(encode).not.toHaveBeenCalled();
    });
});

describe("standalone request budgets", () => {
    const pingTool = {
        name: "ping",
        description: "ping",
        inputSchema: { type: "object", properties: {} },
    };

    it.each([false, true])(
        "caps standalone requests at 64 tool calls including unknown and malformed calls when requestRetrys=0 (streaming=%s)",
        async (streaming) => {
            const records = makeRecords();
            records.providers = normalizeProviders({ requestRetrys: 0, useStreaming: streaming });
            let round = 0;
            const { registry, calls } = harness(records, () => {
                round += 1;
                if (round > 70) {
                    return streaming
                        ? sse([JSON.stringify({ choices: [{ delta: { content: "runaway" } }] }), "[DONE]"])
                        : chat("runaway");
                }
                // Round 1 sends 3 calls: known, unknown, malformed JSON. Subsequent rounds send 1 known call each.
                const toolCalls =
                    round === 1
                        ? [
                              { id: "c1", type: "function", function: { name: "ping", arguments: "{}" } },
                              { id: "c2", type: "function", function: { name: "missing_tool", arguments: "{}" } },
                              { id: "c3", type: "function", function: { name: "ping", arguments: "{bad json" } },
                          ]
                        : [{ id: `r${round}`, type: "function", function: { name: "ping", arguments: "{}" } }];
                return streaming
                    ? sse([
                          JSON.stringify({
                              choices: [
                                  {
                                      delta: {
                                          tool_calls: toolCalls.map((call, index) => ({ index, ...call })),
                                      },
                                  },
                              ],
                          }),
                          "[DONE]",
                      ])
                    : chat("", { tool_calls: toolCalls });
            });

            let mcpCallbacks = 0;
            try {
                const { events } = await run(
                    registry,
                    body({ useStreaming: streaming }, { tools: [pingTool] }),
                    (event, id) => {
                        if (event.type === "callback" && event.name === "mcpTool") {
                            mcpCallbacks += 1;
                            answer(registry, id, event.id, [{ type: "text", text: "ok" }]);
                        }
                    },
                );
                // Round 1 had 3 requested calls (1 known, 1 unknown, 1 malformed -> 3 counted, 1 callback).
                // Rounds 2..62 add 61 known calls (total 64 permitted, 62 callbacks).
                // Round 63 requests the 65th tool call, which is refused before lookup/callback/resend.
                expect(calls).toHaveLength(63);
                expect(mcpCallbacks).toBe(62);
                const [end] = terminal(events);
                expect(terminal(events)).toHaveLength(1);
                if (streaming) {
                    expect(events.filter((event) => event.type === "error")).toHaveLength(1);
                    expect(end).toMatchObject({ type: "error", message: expect.stringContaining("64") });
                } else {
                    expect(end).toMatchObject({
                        type: "result",
                        response: { type: "fail", noRetry: true, result: expect.stringContaining("64") },
                    });
                }
            } finally {
                await registry.dispose();
            }
        },
    );

    it.each([false, true])(
        "caps standalone requests at 65 cumulative generation POSTs across continuations and transient retries (streaming=%s)",
        async (streaming) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            const records = makeRecords();
            records.providers = normalizeProviders({ requestRetrys: 2, useStreaming: streaming });
            let postIndex = 0;
            let toolRound = 0;
            const { registry, calls } = harness(records, () => {
                postIndex += 1;
                if (postIndex > 70) {
                    return streaming
                        ? sse([JSON.stringify({ choices: [{ delta: { content: "runaway" } }] }), "[DONE]"])
                        : chat("runaway");
                }
                // Every even POST fails transiently (503) to consume retries without increasing tool calls past 64.
                if (postIndex > 1 && postIndex % 2 === 0) {
                    return json({ error: { message: "busy" } }, 503);
                }
                toolRound += 1;
                const call = { id: `t${toolRound}`, type: "function", function: { name: "ping", arguments: "{}" } };
                return streaming
                    ? sse([JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, ...call }] } }] }), "[DONE]"])
                    : chat("", { tool_calls: [call] });
            });

            try {
                const pending = run(registry, body({ useStreaming: streaming }, { tools: [pingTool] }), (event, id) => {
                    if (event.type === "callback" && event.name === "mcpTool") {
                        answer(registry, id, event.id, [{ type: "text", text: "ok" }]);
                    }
                });
                // Advance fake timers deterministically so all 1s transient retry backoffs fire without real delay.
                let settled = false;
                pending.finally(() => {
                    settled = true;
                });
                while (!settled) {
                    await vi.advanceTimersByTimeAsync(1000);
                }
                const { events } = await pending;
                expect(calls).toHaveLength(65);
                const [end] = terminal(events);
                expect(terminal(events)).toHaveLength(1);
                if (streaming) {
                    expect(events.filter((event) => event.type === "error")).toHaveLength(1);
                    expect(end).toMatchObject({ type: "error", message: expect.stringContaining("65") });
                } else {
                    expect(end).toMatchObject({
                        type: "result",
                        response: { type: "fail", noRetry: true, result: expect.stringContaining("65") },
                    });
                }
            } finally {
                await registry.dispose();
            }
        },
    );

    it("does not charge GET status polls or cleanup cancel requests against the standalone generation POST cap", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const records = makeRecords({
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            secrets: { claudeAPIKey: "sk-ant-test" },
        });
        records.providers = normalizeProviders({ claudeBatching: true });
        let polls = 0;
        const { registry, calls } = harness(records, (call) => {
            if (call.method === "POST" && call.url.endsWith("/messages/batches")) {
                return json({ id: "batch_1", processing_status: "in_progress" });
            }
            if (call.method === "GET" && call.url.endsWith("/messages/batches/batch_1")) {
                polls += 1;
                if (polls <= 66) {
                    return json({ id: "batch_1", processing_status: "in_progress" });
                }
                return json({
                    id: "batch_1",
                    processing_status: "ended",
                    results_url: "https://api.anthropic.com/v1/messages/batches/batch_1/results",
                });
            }
            if (call.method === "GET" && call.url.endsWith("/results")) {
                return new Response(
                    JSON.stringify({
                        result: { type: "succeeded", message: { content: [{ type: "text", text: "batch done" }] } },
                    }),
                    { status: 200, headers: { "content-type": "application/x-jsonl" } },
                );
            }
            return json({ id: "batch_1", processing_status: "canceling" });
        });

        try {
            const pending = run(registry, body({ useStreaming: true }));
            let settled = false;
            pending.finally(() => {
                settled = true;
            });
            while (!settled) {
                await vi.advanceTimersByTimeAsync(5000);
            }
            const { events } = await pending;
            expect(polls).toBe(67);
            expect(calls.filter((call) => call.method === "GET")).toHaveLength(68);
            expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
            expect(terminal(events)).toEqual([{ type: "end" }]);
        } finally {
            await registry.dispose();
        }
    });
});

describe("fail-closed custom and plugin model dispatch", () => {
    it("refuses an unloaded pluginmodel::: id on tab requests instead of falling back to OpenAI", async () => {
        const records = makeRecords({ preset: { aiModel: "pluginmodel:::missing" } });
        const { registry, calls } = harness(records, () => chat("x"));
        try {
            const { events } = await run(registry, body());
            expect(terminal(events)).toEqual([
                {
                    type: "result",
                    noFallback: true,
                    response: {
                        type: "fail",
                        result: "pluginmodel:::missing runs in the browser, not on the server.",
                        noRetry: true,
                    },
                },
            ]);
            expect(calls).toHaveLength(0);
        } finally {
            await registry.dispose();
        }
    });

    it("refuses a deleted xcustom::: model before credential resolution with zero upstream calls", async () => {
        for (const credentialId of ["proxy", "nonexistent"]) {
            const records = makeRecords({ preset: { aiModel: "xcustom:::deleted", credentialId } });
            records.customModels = [];
            const { registry, calls } = harness(records, () => chat("x"));
            try {
                const { events } = await run(registry, body());
                expect(terminal(events)).toEqual([
                    {
                        type: "result",
                        noFallback: true,
                        response: {
                            type: "fail",
                            result: messages.errors.unknownModel,
                            noRetry: true,
                        },
                    },
                ]);
                expect(calls).toHaveLength(0);
            } finally {
                await registry.dispose();
            }
        }
    });

    it("refuses an xcustom::: model with a blank URL for network formats while still running Echo", async () => {
        for (const format of [LLMFormat.OpenAICompatible, LLMFormat.GoogleCloud]) {
            const records = makeRecords({ preset: { aiModel: "xcustom:::blank", credentialId: "proxy" } });
            records.customModels = [
                {
                    id: "xcustom:::blank",
                    name: "Blank",
                    internalId: "m",
                    url: "   ",
                    format,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry, calls } = harness(records, () => chat("x"));
            try {
                const { events } = await run(registry, body());
                expect(terminal(events)).toEqual([
                    {
                        type: "result",
                        noFallback: true,
                        response: {
                            type: "fail",
                            result: "Custom model has no URL configured.",
                            noRetry: true,
                        },
                    },
                ]);
                expect(calls).toHaveLength(0);
            } finally {
                await registry.dispose();
            }
        }

        const echoRecords = makeRecords({ preset: { aiModel: "xcustom:::echo" } });
        echoRecords.providers = normalizeProviders({ echoMessage: "echo-ok", echoDelay: 0 });
        echoRecords.customModels = [
            {
                id: "xcustom:::echo",
                name: "Echo",
                internalId: "echo",
                url: "",
                format: LLMFormat.Echo,
                flags: [],
                tokenizer: 0,
                params: "",
            },
        ];
        const { registry: echoRegistry, calls: echoCalls } = harness(echoRecords, () => chat("x"));
        try {
            const { events } = await run(echoRegistry, body());
            expect(terminal(events)).toEqual([
                {
                    type: "result",
                    response: {
                        type: "success",
                        result: "echo-ok",
                    },
                },
            ]);
            expect(echoCalls).toHaveLength(0);
        } finally {
            await echoRegistry.dispose();
        }
    });
});
