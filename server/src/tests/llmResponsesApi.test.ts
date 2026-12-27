// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import type { RequestContext } from "../llm/context.ts";
import { __testResponsesAPI, requestOpenAIResponseAPI } from "../llm/openAI/responses.ts";
import { collectStreamingText, requestChatDataOuter } from "../llm/outer.ts";
import { createRedactor } from "../llm/redact.ts";
import type { RequestDataArgumentExtended } from "../llm/request.ts";
import type { RequestDb } from "../llm/settings.ts";
import { ProviderResponseError } from "../llm/shared.ts";
import { LuaRunEndedError } from "../lua/runEnded.ts";
import { createAdapterRuns, json, prompt, sse } from "./llmProviderAdaptersHarness.ts";

// The OpenAI Responses adapter (`server/src/llm/openAI/responses.ts`) at the helper level, through
// its `__testResponsesAPI` seam and `requestOpenAIResponseAPI` over a fake request context: the body
// builder (roles, multimodals, tools, the parameters and the reasoning effort mapping), the endpoint,
// auth and header wiring per model kind, the additional parameters, the text extraction, the
// failure shapes, the continuation sanitization for `store: false`, the tool continuations
// (buffered and streaming) and the SSE parser. These are the cases of the deleted
// browser test of the Responses helpers (`src/ts/process/request/openAI/`, the former client
// code's), retargeted at the server port; its browser module mocks are the context's dependencies
// here (`ctx.transport` for `globalFetch`/`fetchNative`, `ctx.tools.call` for `callTool`).

/** The settings the adapter reads (`ctx.db`): the deleted test's flat database object. */
const settings = () => ({
    OaiCompAPIKeys: {} as Record<string, string>,
    additionalParams: [] as [string, string][],
    applyAdditionalParamsToAll: false,
    autofillRequestUrl: false,
    customModels: [] as { id: string; params: string }[],
    gptVisionQuality: "high",
    jsonSchema:
        '{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}',
    jsonSchemaEnabled: false,
    localNetworkMode: false,
    modelTools: [] as string[],
    newOAIHandle: true,
    nanogptKey: "nanogpt-key",
    nanogptProvider: "",
    nanogptRequestModel: "nanogpt-model",
    nanogptUseSubscriptionEndpoint: false,
    openAIKey: "openai-key",
    requestRetrys: 0,
    reasoningEffort: 2,
    seperateParametersEnabled: false,
    simplifiedToolUse: false,
    strictJsonSchema: true,
    temperature: 70,
    top_p: 0.9,
    verbosity: 0,
});

const db = settings();
const transport = {
    fetchBuffered: vi.fn(),
    fetchStream: vi.fn(),
    addLog: vi.fn(() => 0),
};
const tools = {
    call: vi.fn(),
    encode: vi.fn(),
    decode: vi.fn(),
};
const ctx: RequestContext = {
    db: db as unknown as RequestDb,
    selectedCharacterName: null,
    speakerName: null,
    userName: "User",
    signal: new AbortController().signal,
    transport,
    alertError: vi.fn(),
    redactText: (text) => text,
    tokenizeNum: async () => [],
    strongBan: async (_text, bias) => bias,
    parseCbs: async (text) => text,
    tools,
    inlays: {
        saveSignature: async (id) => id,
        writeImage: async (image) => image.id,
        setAsset: async () => {},
    },
    intercept: async (body) => body,
    supportsInlayImage: () => false,
    getModelInfo: () => {
        throw new Error("not resolved here");
    },
    vertexAccessToken: async () => "",
    registerClaudeObserver: () => {},
};

const baseArg = (overrides: Record<string, unknown> = {}): RequestDataArgumentExtended =>
    ({
        ctx,
        aiModel: "gpt-5-response-api",
        bias: {},
        biasString: [],
        formated: [
            { role: "system", content: "Follow policy." },
            {
                role: "user",
                content: "Describe this.",
                multimodals: [{ type: "image", base64: "data:image/png;base64,abc" }],
            },
            { role: "assistant", content: "Previous assistant prefill" },
            {
                role: "user",
                content: "Also read file.",
                multimodals: [{ type: "audio", base64: "data:application/pdf;base64,def" }],
            },
        ],
        maxTokens: 321,
        mode: "model",
        modelInfo: {
            flags: [LLMFlags.DeveloperRole],
            format: LLMFormat.OpenAIResponseAPI,
            id: "gpt-5-response-api",
            internalID: "gpt-5",
            name: "GPT-5 Responses",
            parameters: ["temperature", "top_p", "reasoning_effort", "verbosity"],
            provider: LLMProvider.OpenAI,
            tokenizer: LLMTokenizer.Unknown,
        },
        tools: [],
        ...overrides,
    }) as unknown as RequestDataArgumentExtended;

async function collectStream(stream: ReadableStream<Record<string, string>>) {
    const reader = stream.getReader();
    const chunks: Record<string, string>[] = [];
    while (true) {
        const { done, value } = await reader.read();
        if (done) {
            return chunks;
        }
        chunks.push(value);
    }
}

function sseStream(events: string[]) {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const event of events) {
                controller.enqueue(encoder.encode(event));
            }
            controller.close();
        },
    });
}

/** A `fetchStream` answer: the `Response` the adapter reads (`status`, the content type, `body`). */
const streamResponse = (events: string[]) =>
    ({
        status: 200,
        headers: { get: () => "text/event-stream" },
        body: sseStream(events),
    }) as unknown as Response;

describe.each([
    { aiModel: "gpt-5-response-api", host: "api.openai.com", stream: false },
    { aiModel: "gpt-5-response-api", host: "api.openai.com", stream: true },
    { aiModel: "ollama-cloud", host: "ollama.com", stream: false },
    { aiModel: "ollama-cloud", host: "ollama.com", stream: true },
])("$host Responses (SSE: $stream)", ({ aiModel, host, stream }) => {
    const { run } = createAdapterRuns({ next: 0 });
    it.each([
        ["999", 321],
        ["{{none}}", 321],
        ["128", 128],
    ])("sends the resolved output cap for max_output_tokens=%s", async (value, max_output_tokens) => {
        const { result, chunks, calls } = await run({
            settings: {
                preset: {
                    aiModel,
                    maxResponse: 500,
                    ollamaCloudModel: "llama",
                    ollamaRequestFormat: LLMFormat.OpenAIResponseAPI,
                },
                providers: { applyAdditionalParamsToAll: true, additionalParams: [["max_output_tokens", value]] },
                secrets: { ollamaApiKey: "ollama-key" },
            },
            arg: { ...prompt(), maxTokens: 321, forceStreaming: stream },
            upstream: () =>
                stream ? sse([{ type: "response.output_text.delta", delta: "ok" }]) : json({ output_text: "ok" }),
        });
        expect(result).toEqual(stream ? { type: "streaming" } : { type: "success", result: "ok" });
        if (stream) expect(chunks.at(-1)).toMatchObject({ "0": "ok" });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
            url: `https://${host}/v1/responses`,
            body: { stream, max_output_tokens },
        });
    });
});

describe("OpenAI Responses API helpers", () => {
    beforeEach(() => {
        transport.fetchBuffered.mockReset();
        transport.fetchStream.mockReset();
        transport.addLog.mockReset();
        tools.call.mockReset();
        tools.encode.mockReset();
        tools.decode.mockReset();
        Object.assign(db, settings());
    });

    it("passes the local timeout only to streams and keeps the route inside the adapter", async () => {
        db.localNetworkMode = true;
        const customURL = "https://model.local/v1/responses";
        transport.fetchBuffered.mockResolvedValueOnce({ ok: true, data: { output_text: "done" } });
        transport.fetchStream.mockResolvedValueOnce(
            streamResponse(['data: {"type":"response.output_text.delta","delta":"done"}\n\n']),
        );
        await requestOpenAIResponseAPI(baseArg({ customURL }));
        const streamed = await requestOpenAIResponseAPI(baseArg({ customURL, useStreaming: true }));
        if (streamed.type !== "streaming") throw new Error("Expected a stream");
        await collectStream(streamed.result);
        expect(transport.fetchBuffered.mock.calls[0][1].requestTimeoutMs).toBeUndefined();
        expect(transport.fetchStream.mock.calls[0][1].requestTimeoutMs).toBe(600_000);
        for (const send of [transport.fetchBuffered, transport.fetchStream]) {
            expect(send.mock.calls[0][1]).not.toHaveProperty("networkRoute");
        }
    });

    it("suppresses configured search only for an explicitly empty tool list", async () => {
        db.modelTools = ["search"];
        for (const [args, expected] of [
            [{ tools: [] }, undefined],
            [{ tools: undefined }, [{ type: "web_search_preview" }]],
            [{ tools: [], allowConfiguredTools: true }, [{ type: "web_search_preview" }]],
        ] as const) {
            const result = await requestOpenAIResponseAPI(baseArg({ ...args, previewBody: true }));
            expect(result.type).toBe("success");
            expect(JSON.parse(result.result as string).body.tools).toEqual(expected);
        }
        expect(transport.fetchBuffered).not.toHaveBeenCalled();
        expect(transport.fetchStream).not.toHaveBeenCalled();
    });

    it("builds a Responses request body for text, developer role, multimodal input, tools, and model parameters", async () => {
        db.modelTools = ["search"];
        const sourceMessages = baseArg().formated;

        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                formated: sourceMessages,
                schema: '{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}',
                tools: [
                    {
                        name: "lookup",
                        description: "Lookup data",
                        inputSchema: { type: "object", properties: { query: { type: "string" } } },
                    },
                ],
            }),
        );

        expect(body).toMatchObject({
            model: "gpt-5",
            max_output_tokens: 321,
            store: false,
            reasoning: { effort: "high", summary: "auto" },
            text: {
                verbosity: "low",
                format: {
                    type: "json_schema",
                    name: "format",
                    strict: true,
                },
            },
        });
        expect(body).not.toHaveProperty("temperature");
        expect(body).not.toHaveProperty("top_p");
        expect(body.input[0]).toMatchObject({
            role: "developer",
            content: [{ type: "input_text", text: "Follow policy." }],
        });
        expect(body.input[1].content).toEqual([
            { type: "input_text", text: "Describe this." },
            { type: "input_image", detail: "high", image_url: "data:image/png;base64,abc" },
        ]);
        expect(body.input[2]).toMatchObject({
            role: "assistant",
            type: "message",
            content: [{ type: "output_text", text: "Previous assistant prefill", annotations: [] }],
        });
        expect(body.input[3].content).toEqual([
            { type: "input_text", text: "Also read file." },
            { type: "input_file", file_data: "data:application/pdf;base64,def" },
        ]);
        // The tool's schema passes through the server's real `simplifySchema` (the browser test
        // mocked it as the identity): a plain object schema comes out as it went in.
        expect(body.tools).toEqual([
            {
                type: "function",
                name: "lookup",
                description: "Lookup data",
                parameters: { type: "object", properties: { query: { type: "string" } } },
            },
            { type: "web_search_preview" },
        ]);
        expect(sourceMessages[1]).toMatchObject({
            role: "user",
            content: "Describe this.",
            multimodals: [{ type: "image", base64: "data:image/png;base64,abc" }],
        });
    });

    it("requests reasoning summaries for Responses reasoning models", async () => {
        const body = await __testResponsesAPI.buildResponsesBody(baseArg());

        expect(body.reasoning).toEqual({ effort: "high", summary: "auto" });
    });

    it("maps Responses reasoning effort none when the model supports it", async () => {
        db.reasoningEffort = -1;

        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                modelInfo: {
                    ...baseArg().modelInfo,
                    parameters: ["reasoning_effort", "reasoning_effort_none"],
                },
            }),
        );

        expect(body.reasoning).toEqual({ effort: "none", summary: "auto" });
    });

    it.each([-1, 0])("raises Responses reasoning effort %i to the model's medium minimum", async (effort) => {
        db.reasoningEffort = effort;

        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                modelInfo: {
                    ...baseArg().modelInfo,
                    parameters: ["reasoning_effort", "reasoning_effort_min_medium"],
                },
            }),
        );

        expect(body.reasoning).toEqual({ effort: "medium", summary: "auto" });
        expect(db.reasoningEffort).toBe(effort);
    });

    it("maps Responses reasoning effort xhigh when the model supports it", async () => {
        db.reasoningEffort = 3;

        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                modelInfo: {
                    ...baseArg().modelInfo,
                    parameters: ["reasoning_effort", "reasoning_effort_xhigh"],
                },
            }),
        );

        expect(body.reasoning).toEqual({ effort: "xhigh", summary: "auto" });
    });

    it("does not request reasoning summaries for Responses non-reasoning models", async () => {
        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                modelInfo: {
                    ...baseArg().modelInfo,
                    parameters: ["temperature", "top_p", "verbosity"],
                },
            }),
        );

        expect(body.reasoning?.summary).toBeUndefined();
    });

    it("lets reverse proxy additional params override Responses reasoning summaries", async () => {
        db.additionalParams = [["reasoning.summary", "detailed"]];

        const result = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "reverse_proxy",
                customURL: "https://proxy.example/v1/responses",
                previewBody: true,
            }),
        );

        expect(result.type).toBe("success");
        const preview = JSON.parse(result.result as string);
        expect(preview.body.reasoning).toEqual({ effort: "high", summary: "detailed" });
    });

    it("uses OpenAI defaults and an externally clean non-streaming body", async () => {
        transport.fetchBuffered.mockResolvedValueOnce({
            ok: true,
            data: { output_text: "ok" },
        });

        const result = await requestOpenAIResponseAPI(baseArg());

        expect(result).toEqual({ type: "success", result: "ok" });
        expect(transport.fetchBuffered).toHaveBeenCalledWith(
            "https://api.openai.com/v1/responses",
            expect.objectContaining({
                body: expect.objectContaining({
                    model: "gpt-5",
                    stream: false,
                }),
                headers: expect.objectContaining({ Authorization: "Bearer openai-key" }),
            }),
        );
        expect(transport.fetchBuffered.mock.calls[0][1].body).not.toHaveProperty("__lastOutput");
    });

    it("leaves system messages as system without the developer-role flag", async () => {
        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                modelInfo: {
                    ...baseArg().modelInfo,
                    flags: [],
                },
            }),
        );

        expect(body.input[0]).toMatchObject({
            role: "system",
            content: [{ type: "input_text", text: "Follow policy." }],
        });
    });

    it("applies custom model Responses endpoint, key, and additional params", async () => {
        db.customModels = [
            {
                id: "xcustom:::responses",
                params: 'header::X-Custom=yes\nmetadata.tier=gold\nextra=json::{"enabled":true}',
            },
        ];

        const result = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "xcustom:::responses",
                previewBody: true,
                // A custom model holds no key: the key is the profile's bound named key, which
                // `requestChatDataMain` hands over as `arg.key`.
                key: "custom-key",
                modelInfo: {
                    ...baseArg().modelInfo,
                    endpoint: "https://custom.example/v1/responses",
                },
            }),
        );

        expect(result.type).toBe("success");
        const preview = JSON.parse(result.result as string);
        expect(preview.url).toBe("https://custom.example/v1/responses");
        expect(preview.headers.Authorization).toBe("Bearer custom-key");
        expect(preview.headers["X-Custom"]).toBe("yes");
        expect(preview.body.metadata.tier).toBe("gold");
        expect(preview.body.extra).toEqual({ enabled: true });
    });

    // The server's `extractResponsesText` is async (its JSON extraction may ask the tab to parse
    // CBS); the browser oracle's was synchronous. The results are the same.
    it("does not duplicate top-level output_text when message output blocks are also present", async () => {
        const text = await __testResponsesAPI.extractResponsesText(
            {
                output_text: "final text",
                output: [{ type: "message", content: [{ type: "output_text", text: "final text" }] }],
            },
            baseArg(),
        );

        expect(text).toBe("final text");
    });

    it("preserves reasoning summaries and refusal-only responses", async () => {
        expect(
            await __testResponsesAPI.extractResponsesText(
                {
                    output: [
                        { type: "reasoning", summary: [{ text: "reasoned" }] },
                        { type: "message", content: [{ type: "output_text", text: "answer" }] },
                    ],
                },
                baseArg(),
            ),
        ).toBe("<Thoughts>\n\nreasoned\n\n</Thoughts>\nanswer");

        expect(
            await __testResponsesAPI.extractResponsesText(
                {
                    output: [{ type: "message", content: [{ type: "refusal", refusal: "Cannot comply." }] }],
                },
                baseArg(),
            ),
        ).toBe("Cannot comply.");
    });

    it("extracts OpenRouter-style reasoning content reasoning_text with final output_text", async () => {
        const text = await __testResponsesAPI.extractResponsesText(
            {
                output: [
                    {
                        id: "rs_tmp_15f15eqwfj4",
                        type: "reasoning",
                        status: "completed",
                        content: [{ type: "reasoning_text", text: "Hmm, the user just greeted me..." }],
                        summary: [],
                        format: "unknown",
                    },
                    { type: "message", content: [{ type: "output_text", text: "Hello there!" }] },
                ],
            },
            baseArg(),
        );

        expect(text).toBe("<Thoughts>\n\nHmm, the user just greeted me...\n\n</Thoughts>\nHello there!");
    });

    it("does not add an empty thoughts block for OpenAI-style empty reasoning summaries", async () => {
        const text = await __testResponsesAPI.extractResponsesText(
            {
                output: [
                    { id: "rs_0d1786ac1d609512016a07343fdca8819ca2d651a07a09a86d", type: "reasoning", summary: [] },
                    { type: "message", content: [{ type: "output_text", text: "Only final answer." }] },
                ],
            },
            baseArg(),
        );

        expect(text).toBe("Only final answer.");
    });

    it("treats incomplete non-streaming Responses results as non-retryable failures without running tools", async () => {
        for (const reason of ["max_output_tokens", "content_filter"] as const) {
            transport.fetchBuffered.mockReset();
            tools.call.mockReset();
            db.requestRetrys = 2;
            transport.fetchBuffered.mockResolvedValue({
                ok: true,
                status: 200,
                data: {
                    status: "incomplete",
                    incomplete_details: { reason },
                    output_text: '{"truncated":',
                    output: [
                        {
                            type: "function_call",
                            call_id: "call_skipped",
                            name: "lookup",
                            arguments: '{"query":"x"}',
                            status: "completed",
                        },
                    ],
                },
            });

            const result = await requestChatDataOuter(
                baseArg({
                    extractJson: "answer",
                    schema: '{"type":"object","properties":{"answer":{"type":"string"}}}',
                    tools: [
                        {
                            name: "lookup",
                            description: "Lookup data",
                            inputSchema: { type: "object", properties: { query: { type: "string" } } },
                        },
                    ],
                }),
                "model",
                {
                    db: db as unknown as RequestDb,
                    signal: new AbortController().signal,
                    attempt: (attemptArg) =>
                        requestOpenAIResponseAPI(attemptArg as unknown as RequestDataArgumentExtended),
                },
            );

            expect(result).toEqual({
                type: "fail",
                result: `Incomplete response: ${reason}\n{"truncated":`,
                noRetry: true,
                ...(reason === "max_output_tokens" ? { endReason: "length" } : {}),
            });
            expect(transport.fetchBuffered).toHaveBeenCalledTimes(1);
            expect(tools.call).not.toHaveBeenCalled();
        }
    });

    it.each([{ useStreaming: false }, { useStreaming: true }])(
        "counts the tokens of an incomplete answer once (streaming: $useStreaming)",
        async ({ useStreaming }) => {
            const response = {
                status: "incomplete",
                incomplete_details: { reason: "max_output_tokens" },
                output_text: "Half a sen",
                usage: { input_tokens: 12, output_tokens: 500, total_tokens: 512 },
            };
            transport.fetchBuffered.mockResolvedValue({ ok: true, status: 200, data: response });
            transport.fetchStream.mockResolvedValue(
                streamResponse([`data: ${JSON.stringify({ type: "response.incomplete", response })}\n\n`]),
            );
            const reportUsage = vi.fn();

            const answer = await requestOpenAIResponseAPI(baseArg({ ctx: { ...ctx, reportUsage }, useStreaming }));
            if (answer.type === "streaming") {
                await expect(collectStreamingText(answer.result)).rejects.toThrow("max_output_tokens");
            } else {
                expect(answer.type).toBe("fail");
            }

            expect(reportUsage.mock.calls).toMatchObject([[{ inputTokens: 12, outputTokens: 500 }]]);
        },
    );

    it("fails streaming Responses on response.incomplete with noRetry and preserves partial text diagnostics", async () => {
        db.requestRetrys = 2;
        transport.fetchStream.mockResolvedValue(
            streamResponse([
                'data: {"type":"response.output_text.delta","delta":"partial stream"}\n\n',
                'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"call_incomplete","name":"lookup","arguments":"{}","status":"completed"}}\n\n',
                'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output_text":"partial stream"}}\n\n',
            ]),
        );

        const live = await requestOpenAIResponseAPI(
            baseArg({
                useStreaming: true,
                tools: [{ name: "lookup", description: "Lookup", inputSchema: { type: "object" } }],
            }),
        );
        expect(live.type).toBe("streaming");
        await expect(collectStream(live.result as ReadableStream<Record<string, string>>)).rejects.toMatchObject({
            message: "Incomplete response: max_output_tokens\npartial stream",
            noRetry: true,
        });
        expect(tools.call).not.toHaveBeenCalled();

        transport.fetchStream.mockClear();
        transport.fetchStream.mockResolvedValue(
            streamResponse([
                'data: {"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"content_filter"},"output_text":"cut off"}}\n\n',
            ]),
        );
        const buffered = await requestChatDataOuter(baseArg({ useStreaming: true, escape: true }), "model", {
            db: db as unknown as RequestDb,
            signal: new AbortController().signal,
            attempt: () => requestOpenAIResponseAPI(baseArg({ useStreaming: true })),
        });
        expect(buffered).toEqual({
            type: "fail",
            result: "Incomplete response: content_filter\ncut off",
            noRetry: true,
        });
        expect(transport.fetchStream).toHaveBeenCalledTimes(1);
    });

    it("treats failed non-streaming Responses results as useful failures", async () => {
        transport.fetchBuffered.mockResolvedValueOnce({
            ok: true,
            data: {
                status: "failed",
                error: { message: "bad request" },
            },
        });

        const result = await requestOpenAIResponseAPI(baseArg());

        expect(result).toEqual({ type: "fail", result: '{"message":"bad request"}' });
    });

    it("handles an omitted aiModel in the Responses path without crashing", async () => {
        const result = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: undefined,
                previewBody: true,
                modelInfo: {
                    ...baseArg().modelInfo,
                    internalID: undefined,
                },
            }),
        );

        expect(result.type).toBe("success");
        const preview = JSON.parse(result.result as string);
        expect(preview.url).toBe("https://api.openai.com/v1/responses");
        expect(preview.body.model).toBe("gpt-4.1");
    });

    it("wires NanoGPT Responses endpoint, model, auth, and provider header", async () => {
        db.nanogptProvider = "provider-a";

        const result = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "nanogpt",
                previewBody: true,
                modelInfo: {
                    ...baseArg().modelInfo,
                    internalID: "nanogpt",
                    format: LLMFormat.NanoGPTResponses,
                },
            }),
        );

        expect(result.type).toBe("success");
        const preview = JSON.parse(result.result as string);
        expect(preview.url).toBe("https://nano-gpt.com/api/v1/responses");
        expect(preview.body.model).toBe("nanogpt-model");
        expect(preview.headers.Authorization).toBe("Bearer nanogpt-key");
        expect(preview.headers["X-Provider"]).toBe("provider-a");
    });

    it("applies reverse proxy Responses endpoint autofill and additional params", async () => {
        db.autofillRequestUrl = true;
        db.additionalParams = [
            ["header::X-Test", "ok"],
            ["metadata.source", "risu"],
            ["__lastOutput", "proxy-option"],
        ];

        const result = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "reverse_proxy",
                customURL: "https://proxy.example/api",
                previewBody: true,
                key: undefined,
            }),
        );

        expect(result.type).toBe("success");
        const preview = JSON.parse(result.result as string);
        expect(preview.url).toBe("https://proxy.example/api/v1/responses");
        // No bound key: a reverse proxy has no flat default.
        expect(preview.headers.Authorization).toBe("Bearer ");
        expect(preview.headers["X-Test"]).toBe("ok");
        expect(preview.body.metadata.source).toBe("risu");
        expect(preview.body.__lastOutput).toBe("proxy-option");
    });

    it("isolates later input appends on external Responses bodies", () => {
        for (const store of [false, true]) {
            const item = { role: "user", content: [{ type: "input_text", text: "first" }] };
            const body = { store, input: [item] };
            const external = __testResponsesAPI.toExternalResponsesBody(body);
            body.input.push(item);
            expect(external).toEqual({ store, input: [item] });
        }
    });

    it("strips server call IDs and unencrypted reasoning while keeping self-contained encrypted reasoning", () => {
        const body: any = {
            model: "gpt-5",
            store: false,
            input: [
                {
                    id: "rs_reasoning_bad",
                    type: "reasoning",
                    content: [{ type: "reasoning_text", text: "private reasoning" }],
                    summary: [],
                },
                {
                    id: "rs_encrypted_ok",
                    type: "reasoning",
                    summary: [{ type: "summary_text", text: "plan" }],
                    encrypted_content: "opaque-ciphertext",
                    extra_invalid: "drop-me",
                },
                {
                    id: "fc_bad",
                    type: "function_call",
                    call_id: "call_1",
                    name: "lookup",
                    arguments: "{}",
                    status: "completed",
                },
            ],
        };
        const external = __testResponsesAPI.toExternalResponsesBody(body);

        body.input.push({ id: "later_mutation", type: "message", role: "assistant", content: [] });

        expect(external).toEqual({
            model: "gpt-5",
            store: false,
            input: [
                {
                    id: "rs_encrypted_ok",
                    type: "reasoning",
                    summary: [{ type: "summary_text", text: "plan" }],
                    encrypted_content: "opaque-ciphertext",
                },
                { type: "function_call", call_id: "call_1", name: "lookup", arguments: "{}", status: "completed" },
            ],
        });
        expect(JSON.stringify(external.input)).not.toContain("rs_reasoning_bad");
        expect(JSON.stringify(external.input)).not.toContain("private reasoning");
        expect(JSON.stringify(external.input)).not.toContain("extra_invalid");
    });

    it("preserves encrypted reasoning and multi-block tool outputs across non-streaming Responses continuations", async () => {
        db.applyAdditionalParamsToAll = true;
        db.additionalParams = [["include", 'json::["web_search_call.action.sources"]']];
        tools.call.mockResolvedValueOnce([
            { type: "text", text: "first" },
            { type: "image", data: "base64img", mimeType: "image/png" },
            { type: "text", text: "second" },
        ]);
        transport.fetchBuffered
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: {
                    output: [
                        {
                            id: "rs_unbacked",
                            type: "reasoning",
                            summary: [],
                        },
                        {
                            id: "rs_1",
                            type: "reasoning",
                            summary: [],
                            encrypted_content: "opaque-buffered",
                        },
                        {
                            id: "fc_allowed_server_id",
                            type: "function_call",
                            call_id: "call_lookup_1",
                            name: "lookup",
                            arguments: '{"count":100,"offset":0}',
                            status: "completed",
                        },
                    ],
                },
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: { output_text: "final answer" },
            });

        const result = await requestOpenAIResponseAPI(
            baseArg({
                tools: [
                    {
                        name: "lookup",
                        description: "Lookup data",
                        inputSchema: {
                            type: "object",
                            properties: { count: { type: "number" }, offset: { type: "number" } },
                        },
                    },
                ],
            }),
        );

        expect(result).toEqual({ type: "success", result: "final answer" });
        expect(transport.fetchBuffered).toHaveBeenCalledTimes(2);
        const firstBody = transport.fetchBuffered.mock.calls[0][1].body;
        expect(firstBody.include).toEqual(["web_search_call.action.sources", "reasoning.encrypted_content"]);
        const followupBody = transport.fetchBuffered.mock.calls[1][1].body;
        expect(followupBody).not.toHaveProperty("__lastOutput");
        const followupInputJSON = JSON.stringify(followupBody.input);
        expect(followupInputJSON).not.toContain("rs_unbacked");
        expect(followupInputJSON).not.toContain("fc_allowed_server_id");
        expect(followupBody.input.slice(-3)).toEqual([
            {
                id: "rs_1",
                type: "reasoning",
                summary: [],
                encrypted_content: "opaque-buffered",
            },
            {
                type: "function_call",
                call_id: "call_lookup_1",
                name: "lookup",
                arguments: '{"count":100,"offset":0}',
                status: "completed",
            },
            {
                type: "function_call_output",
                call_id: "call_lookup_1",
                output: "first\nsecond",
            },
        ]);
    });

    const secret = "sk-test-private-key";
    const authenticationError = { message: `Invalid key ${secret}`, code: "invalid_api_key" };
    const transientError = { message: `Service unavailable for ${secret}`, code: "server_error" };

    it.each([
        {
            event: { type: "response.failed", response: { error: authenticationError } },
            error: authenticationError,
            noRetry: true,
        },
        { event: { type: "response.error", error: transientError }, error: transientError, noRetry: undefined },
        {
            event: { type: "error", ...transientError },
            error: { type: "error", ...transientError },
            noRetry: undefined,
        },
    ])("rejects $event.type after partial text without dispatching queued tools", async ({ event, error, noRetry }) => {
        const partial = "I can check that.";
        const call = {
            type: "function_call",
            call_id: "lookup-1",
            name: "lookup",
            arguments: "{}",
            status: "completed",
        };
        const frame = (payload: object) => `data: ${JSON.stringify(payload)}\n\n`;
        transport.fetchStream
            .mockResolvedValueOnce(
                streamResponse([
                    frame({ type: "response.output_text.delta", delta: partial }),
                    frame({ type: "response.output_item.done", item: call }),
                    frame(event),
                ]),
            )
            .mockImplementation(async () =>
                streamResponse([frame({ type: "response.output_text.delta", delta: "Tool reply." })]),
            );
        tools.call.mockResolvedValue([{ type: "text", text: "Found it." }]);
        const result = await requestOpenAIResponseAPI(
            baseArg({
                ctx: { ...ctx, redactText: createRedactor([secret]).text },
                useStreaming: true,
                tools: [{ name: "lookup", description: "Lookup data", inputSchema: { type: "object" } }],
            }),
        );

        expect(result.type).toBe("streaming");
        if (result.type !== "streaming") throw new Error("Expected a Responses stream");
        const reader = result.result.getReader();
        expect(await reader.read()).toEqual({ done: false, value: { "0": partial } });
        const snapshots: string[] = [];
        const remaining = (async () => {
            while (true) {
                const { done, value } = await reader.read();
                if (done) return;
                snapshots.push(value["0"]);
            }
        })();
        await expect(remaining).rejects.toBeInstanceOf(ProviderResponseError);
        await expect(remaining).rejects.toMatchObject({
            message: JSON.stringify(error).replace(secret, "[redacted]"),
            noRetry,
        });
        expect(snapshots.every((snapshot) => snapshot === partial)).toBe(true);
        expect(tools.call).not.toHaveBeenCalled();
        expect(transport.fetchStream).toHaveBeenCalledTimes(1);
    });

    it("preserves deduplicated ordered reasoning, message, and function_call items across streaming Responses continuations", async () => {
        tools.call.mockResolvedValueOnce([
            { type: "text", text: "first" },
            { type: "image", data: "base64img", mimeType: "image/png" },
            { type: "text", text: "second" },
        ]);
        transport.fetchStream
            .mockResolvedValueOnce(
                streamResponse([
                    'data: {"type":"response.output_item.done","output_index":0,"item":{"id":"rs_stream_1","type":"reasoning","summary":[],"encrypted_content":"opaque-stream"}}\n\n',
                    'data: {"type":"response.output_item.done","output_index":1,"item":{"id":"msg_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Need a lookup","annotations":[]}]}}\n\n',
                    'data: {"type":"response.output_item.done","output_index":2,"item":{"id":"rs_stream_ignored","type":"function_call","call_id":"call_stream_1","name":"lookup","arguments":"{\\"query\\":\\"x\\"}","status":"completed"}}\n\n',
                    'data: {"type":"response.completed","response":{"output_text":"Need a lookup","output":[{"id":"rs_stream_1","type":"reasoning","summary":[],"encrypted_content":"opaque-stream"},{"id":"msg_1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Need a lookup","annotations":[]}]},{"id":"rs_stream_ignored","type":"function_call","call_id":"call_stream_1","name":"lookup","arguments":"{\\"query\\":\\"x\\"}","status":"completed"}]}}\n\n',
                ]),
            )
            .mockResolvedValueOnce(
                streamResponse([
                    'data: {"type":"response.completed","response":{"output_text":"stream final","output":[{"type":"message","content":[{"type":"output_text","text":"stream final"}]}]}}\n\n',
                ]),
            );

        const result = await requestOpenAIResponseAPI(
            baseArg({
                useStreaming: true,
                tools: [
                    {
                        name: "lookup",
                        description: "Lookup data",
                        inputSchema: { type: "object", properties: { query: { type: "string" } } },
                    },
                ],
            }),
        );

        expect(result.type).toBe("streaming");
        const chunks = await collectStream(result.result as ReadableStream<Record<string, string>>);
        expect(JSON.stringify(chunks)).not.toContain("opaque-stream");
        expect(transport.fetchStream).toHaveBeenCalledTimes(2);
        const followupBody = JSON.parse(transport.fetchStream.mock.calls[1][1].body as string);
        expect(followupBody).not.toHaveProperty("__lastOutput");
        expect(JSON.stringify(followupBody.input)).not.toContain("rs_stream_ignored");
        expect(followupBody.input.slice(-4)).toEqual([
            {
                id: "rs_stream_1",
                type: "reasoning",
                summary: [],
                encrypted_content: "opaque-stream",
            },
            {
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: "Need a lookup", annotations: [] }],
            },
            {
                type: "function_call",
                call_id: "call_stream_1",
                name: "lookup",
                arguments: '{"query":"x"}',
                status: "completed",
            },
            {
                type: "function_call_output",
                call_id: "call_stream_1",
                output: "first\nsecond",
            },
        ]);
        expect(followupBody.input.find((item: any) => item.type === "function_call")).not.toHaveProperty("id");
    });

    describe.each([
        { mode: "buffered", useStreaming: false },
        { mode: "streaming", useStreaming: true },
    ])("tool loop ($mode)", ({ useStreaming }) => {
        /** The provider asks for one lookup in each of the first `rounds` answers, then replies "done". */
        const request = (rounds: number, signal = ctx.signal) => {
            let sends = 0;
            const answer = () => {
                const id = ++sends;
                return id > rounds
                    ? { output_text: "done" }
                    : { output: [{ type: "function_call", call_id: `call-${id}`, name: "lookup", arguments: "{}" }] };
            };
            transport.fetchBuffered.mockImplementation(async () => ({ ok: true, status: 200, data: answer() }));
            transport.fetchStream.mockImplementation(async () =>
                streamResponse([`data: ${JSON.stringify({ type: "response.completed", response: answer() })}\n\n`]),
            );
            const alertError = vi.fn();
            const finished = (async () => {
                const response = await requestOpenAIResponseAPI(
                    baseArg({
                        ctx: { ...ctx, signal, alertError },
                        useStreaming,
                        tools: [{ name: "lookup", description: "Lookup data", inputSchema: { type: "object" } }],
                    }),
                );
                return response.type === "streaming" ? collectStreamingText(response.result) : response.result;
            })();
            return { alertError, finished, send: useStreaming ? transport.fetchStream : transport.fetchBuffered };
        };

        it.each([
            { failure: "an aborted request", round: 1 },
            { failure: "an aborted request", round: 2 },
            { failure: "an ended Lua run", round: 1 },
            { failure: "an ended Lua run", round: 2 },
        ])("stops on $failure in tool round $round", async ({ failure, round }) => {
            const controller = new AbortController();
            // A job aborts with its own reason, which need not be named AbortError.
            const error = failure === "an ended Lua run" ? new LuaRunEndedError() : new Error("The job ended");
            if (round === 2) tools.call.mockResolvedValueOnce([{ type: "text", text: "found" }]);
            tools.call.mockImplementation(async () => {
                if (failure === "an aborted request") controller.abort(error);
                throw error;
            });
            const { alertError, finished, send } = request(round, controller.signal);
            await expect(finished).rejects.toBe(error);
            expect(tools.call).toHaveBeenCalledTimes(round);
            expect(send).toHaveBeenCalledTimes(round);
            expect(alertError).not.toHaveBeenCalled();
        });

        it("answers the model with a tool's own error", async () => {
            tools.call.mockRejectedValue(new Error("index offline"));
            const { finished, send } = request(1);
            expect(await finished).toContain("done");
            expect(send).toHaveBeenCalledTimes(2);
            const { body } = send.mock.calls[1][1];
            expect((typeof body === "string" ? JSON.parse(body) : body).input.at(-1)).toEqual({
                type: "function_call_output",
                call_id: "call-1",
                output: expect.stringContaining("index offline"),
            });
        });
    });

    it("applies global additional parameters to direct OpenAI and NanoGPT Responses while preserving opt-out and custom isolation", async () => {
        db.applyAdditionalParamsToAll = true;
        db.additionalParams = [
            ["header::X-Global", "yes"],
            ["metadata.tag", "global"],
        ];
        db.customModels = [{ id: "xcustom:::1", params: "metadata.tag=custom\nheader::X-Custom=only" }];

        const direct = await requestOpenAIResponseAPI(baseArg({ previewBody: true }));
        expect(direct.type).toBe("success");
        const directPreview = JSON.parse(direct.result as string);
        expect(directPreview.headers["X-Global"]).toBe("yes");
        expect(directPreview.body.metadata).toEqual({ tag: "global" });

        const nanogpt = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "nanogpt",
                previewBody: true,
                modelInfo: { ...baseArg().modelInfo, internalID: "nanogpt", format: LLMFormat.NanoGPTResponses },
            }),
        );
        expect(nanogpt.type).toBe("success");
        const nanoPreview = JSON.parse(nanogpt.result as string);
        expect(nanoPreview.headers["X-Global"]).toBe("yes");
        expect(nanoPreview.body.metadata).toEqual({ tag: "global" });

        const custom = await requestOpenAIResponseAPI(
            baseArg({ aiModel: "xcustom:::1", customURL: "https://custom.example/v1/responses", previewBody: true }),
        );
        expect(custom.type).toBe("success");
        const customPreview = JSON.parse(custom.result as string);
        expect(customPreview.headers["X-Custom"]).toBe("only");
        expect(customPreview.headers["X-Global"]).toBeUndefined();
        expect(customPreview.body.metadata).toEqual({ tag: "custom" });

        db.applyAdditionalParamsToAll = false;
        const optOut = await requestOpenAIResponseAPI(baseArg({ previewBody: true }));
        const optOutPreview = JSON.parse(optOut.result as string);
        expect(optOutPreview.headers["X-Global"]).toBeUndefined();
        expect(optOutPreview.body.metadata).toBeUndefined();
    });

    it("normalizes GPT-5 Responses sampling by wire capability and effort while allowing proxy overrides", async () => {
        db.applyAdditionalParamsToAll = true;
        db.additionalParams = [
            ["temperature", "0.5"],
            ["top_p", "0.8"],
            ["top_logprobs", "3"],
        ];

        // gpt-5 does not support reasoning "none": minimal effort still strips sampling on direct OpenAI.
        db.reasoningEffort = -1;
        const gpt5Minimal = await requestOpenAIResponseAPI(baseArg({ previewBody: true }));
        const gpt5MinimalBody = JSON.parse(gpt5Minimal.result as string).body;
        expect(gpt5MinimalBody.reasoning.effort).toBe("minimal");
        expect(gpt5MinimalBody.temperature).toBeUndefined();
        expect(gpt5MinimalBody.top_p).toBeUndefined();
        expect(gpt5MinimalBody.top_logprobs).toBeUndefined();

        // gpt-5.2 supports reasoning "none": sampling is permitted at none, stripped at high.
        const gpt52Info = {
            ...baseArg().modelInfo,
            id: "gpt-5.2",
            internalID: "gpt-5.2",
            parameters: ["temperature", "top_p", "reasoning_effort", "reasoning_effort_none", "verbosity"] as any,
        };
        const gpt52None = await requestOpenAIResponseAPI(
            baseArg({ aiModel: "gpt-5.2", modelInfo: gpt52Info, previewBody: true }),
        );
        const gpt52NoneBody = JSON.parse(gpt52None.result as string).body;
        expect(gpt52NoneBody.reasoning.effort).toBe("none");
        expect(gpt52NoneBody.temperature).toBe(0.5);
        expect(gpt52NoneBody.top_p).toBe(0.8);
        expect(gpt52NoneBody.top_logprobs).toBe(3);

        db.reasoningEffort = 2;
        const gpt52High = await requestOpenAIResponseAPI(
            baseArg({ aiModel: "gpt-5.2", modelInfo: gpt52Info, previewBody: true }),
        );
        const gpt52HighBody = JSON.parse(gpt52High.result as string).body;
        expect(gpt52HighBody.reasoning.effort).toBe("high");
        expect(gpt52HighBody.temperature).toBeUndefined();
        expect(gpt52HighBody.top_p).toBeUndefined();
        expect(gpt52HighBody.top_logprobs).toBeUndefined();

        // reverse_proxy preserves explicit custom parameter overrides.
        const proxy = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "reverse_proxy",
                customURL: "https://proxy.example/v1/responses",
                modelInfo: { ...gpt52Info, internalID: "gpt-5" },
                previewBody: true,
            }),
        );
        const proxyBody = JSON.parse(proxy.result as string).body;
        expect(proxyBody.temperature).toBe(0.5);
        expect(proxyBody.top_p).toBe(0.8);
        expect(proxyBody.top_logprobs).toBe(3);
    });

    it("coalesces Responses deltas per read and skips unchanged lifecycle events and EOF", async () => {
        const frame = (payload: object) => `data: ${JSON.stringify(payload)}\n\n`;
        const delta = (text: string) => frame({ type: "response.output_text.delta", delta: text });
        const events = [
            frame({ type: "response.created" }) + delta("A") + delta("B"),
            frame({ type: "response.in_progress" }),
            delta("C") +
                frame({ type: "response.output_text.done", text: "ABC" }) +
                frame({ type: "response.completed", response: { output_text: "ABC" } }),
            "data: [DONE]\n\n",
        ];
        const chunks = await collectStream(
            sseStream(events).pipeThrough(__testResponsesAPI.getResponsesTranStream(baseArg())),
        );
        expect(chunks).toEqual([{ "0": "AB" }, { "0": "ABC" }]);
    });

    it("publishes partial text before an error in the same read", async () => {
        const reader = sseStream([
            'data: {"type":"response.output_text.delta","delta":"partial"}\n\ndata: {"type":"error","error":"stopped"}\n\n',
        ])
            .pipeThrough(__testResponsesAPI.getResponsesTranStream(baseArg()))
            .getReader();
        expect(await reader.read()).toEqual({ done: false, value: { "0": "partial" } });
        await expect(reader.read()).rejects.toThrow("stopped");
    });

    it("parses split CRLF SSE chunks, final unterminated events, text deltas, and function call deltas", async () => {
        const stream = __testResponsesAPI.getResponsesTranStream(baseArg());
        const chunksPromise = collectStream(stream.readable);
        const writer = stream.writable.getWriter();
        const encoder = new TextEncoder();

        await writer.write(encoder.encode('data: {"type":"response.output_text.delta","delta":"Hel"}\r\n\r'));
        await writer.write(encoder.encode('\ndata: {"type":"response.output_text.delta","delta":"lo"}\r\n\r\n'));
        await writer.write(
            encoder.encode(
                'data: {"type":"response.function_call_arguments.delta","call_id":"call_1","delta":"{\\"q\\":"}\r\n\r\n',
            ),
        );
        await writer.write(
            encoder.encode(
                'data: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"call_1","name":"lookup","arguments":"{\\"q\\":\\"x\\"}","status":"completed"}}',
            ),
        );
        await writer.close();

        const chunks = await chunksPromise;
        expect(chunks.at(-1)).toEqual({
            "0": "Hello",
            __tool_calls: JSON.stringify({
                call_1: {
                    type: "function_call",
                    call_id: "call_1",
                    name: "lookup",
                    arguments: '{"q":"x"}',
                    status: "completed",
                },
            }),
        });
    });

    it("keys a completed streaming tool call by call_id after deltas keyed by item_id", async () => {
        const call = {
            type: "function_call",
            call_id: "call_1",
            name: "lookup",
            arguments: '{"q":"x"}',
            status: "completed",
        };
        const events = [
            { type: "response.function_call_arguments.delta", item_id: "item_1", delta: '{"q":' },
            { type: "response.output_item.done", item: { id: "item_1", ...call } },
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`);
        const chunks = await collectStream(
            sseStream(events).pipeThrough(__testResponsesAPI.getResponsesTranStream(baseArg())),
        );

        expect(JSON.parse(chunks[0].__tool_calls)).toHaveProperty("item_1.arguments", '{"q":');
        expect(JSON.parse(chunks.at(-1)!.__tool_calls)).toEqual({ call_1: call });
    });

    it("does not duplicate text from a completed streaming event", async () => {
        const stream = __testResponsesAPI.getResponsesTranStream(baseArg());
        const chunksPromise = collectStream(stream.readable);
        const writer = stream.writable.getWriter();
        const encoder = new TextEncoder();

        await writer.write(encoder.encode('data: {"type":"response.output_text.delta","delta":"Hello"}\n\n'));
        await writer.write(
            encoder.encode(
                'data: {"type":"response.completed","response":{"output_text":"Hello","output":[{"type":"message","content":[{"type":"output_text","text":"Hello"}]}]}}\n\n',
            ),
        );
        await writer.close();

        const chunks = await chunksPromise;
        expect(chunks.at(-1)?.["0"]).toBe("Hello");
    });

    it("streams reasoning_text deltas as thoughts", async () => {
        const stream = __testResponsesAPI.getResponsesTranStream(baseArg());
        const chunksPromise = collectStream(stream.readable);
        const writer = stream.writable.getWriter();
        const encoder = new TextEncoder();

        await writer.write(encoder.encode('data: {"type":"response.reasoning_text.delta","delta":"Thinking"}\n\n'));
        await writer.write(encoder.encode('data: {"type":"response.output_text.delta","delta":"Answer"}\n\n'));
        await writer.close();

        const chunks = await chunksPromise;
        expect(chunks.at(-1)?.["0"]).toBe("<Thoughts>\n\nThinking\n\n</Thoughts>\nAnswer");
    });

    it("uses completed streaming reasoning content without duplicating final output text", async () => {
        const stream = __testResponsesAPI.getResponsesTranStream(baseArg());
        const chunksPromise = collectStream(stream.readable);
        const writer = stream.writable.getWriter();
        const encoder = new TextEncoder();

        await writer.write(encoder.encode('data: {"type":"response.output_text.delta","delta":"Hello"}\n\n'));
        await writer.write(
            encoder.encode(
                'data: {"type":"response.completed","response":{"output":[{"type":"reasoning","content":[{"type":"reasoning_text","text":"Reasoned once"}],"summary":[]},{"type":"message","content":[{"type":"output_text","text":"Hello"}]}]}}\n\n',
            ),
        );
        await writer.close();

        const chunks = await chunksPromise;
        expect(chunks.at(-1)?.["0"]).toBe("<Thoughts>\n\nReasoned once\n\n</Thoughts>\nHello");
    });

    it("preserves indexed, interleaved, and unindexed multi-part text and reasoning streams without response.completed", async () => {
        const unindexedEvents = [
            { type: "response.reasoning_summary_text.delta", delta: "Step " },
            { type: "response.reasoning_summary_text.delta", delta: "one." },
            { type: "response.reasoning_summary_text.done", text: "Step one." },
            { type: "response.reasoning_summary_text.delta", delta: "ha" },
            { type: "response.reasoning_summary_text.delta", delta: "ha" },
            { type: "response.reasoning_summary_text.done", text: "haha" },
            { type: "response.output_text.delta", delta: "Part 1" },
            { type: "response.output_text.done", text: "Part 1" },
            { type: "response.output_text.done", text: "Part 2" },
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`);
        const unindexedChunks = await collectStream(
            sseStream(unindexedEvents).pipeThrough(__testResponsesAPI.getResponsesTranStream(baseArg())),
        );
        expect(unindexedChunks.at(-1)?.["0"]).toBe("<Thoughts>\n\nStep one.\n\nhaha\n\n</Thoughts>\nPart 1\nPart 2");

        const indexedEvents = [
            { type: "response.reasoning_summary_text.delta", item_id: "rs_1", summary_index: 0, delta: "First " },
            { type: "response.reasoning_summary_text.delta", item_id: "rs_1", summary_index: 1, delta: "Second " },
            { type: "response.reasoning_summary_text.delta", item_id: "rs_1", summary_index: 0, delta: "thought." },
            { type: "response.reasoning_summary_text.done", item_id: "rs_1", summary_index: 0, text: "First thought." },
            {
                type: "response.reasoning_summary_text.done",
                item_id: "rs_1",
                summary_index: 1,
                text: "Second thought.",
            },
            { type: "response.output_text.delta", item_id: "msg_1", content_index: 0, delta: "Alpha" },
            { type: "response.output_text.delta", item_id: "msg_2", content_index: 0, delta: "Beta" },
            { type: "response.output_text.delta", item_id: "msg_1", content_index: 0, delta: " line" },
            { type: "response.output_text.done", item_id: "msg_1", content_index: 0, text: "Alpha line" },
            { type: "response.output_text.done", item_id: "msg_2", content_index: 0, text: "Beta" },
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`);
        const indexedChunks = await collectStream(
            sseStream(indexedEvents).pipeThrough(__testResponsesAPI.getResponsesTranStream(baseArg())),
        );
        expect(indexedChunks.at(-1)?.["0"]).toBe(
            "<Thoughts>\n\nFirst thought.\n\nSecond thought.\n\n</Thoughts>\nAlpha line\nBeta",
        );
    });

    it("emits GPT-5.6 explicit breakpoints, max effort, and chatRef prompt_cache_key with override support", async () => {
        db.reasoningEffort = 4;
        const body = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                chatId: "turn-gen-id",
                chatRef: { chaId: "char-1", chatId: "chat-gpt56-cache" },
                formated: [
                    { role: "system", content: "Stable instructions", cachePoint: true },
                    { role: "user", content: "Changing request" },
                ],
                modelInfo: {
                    ...baseArg().modelInfo,
                    id: "gpt-5.6",
                    internalID: "gpt-5.6",
                    parameters: [
                        "temperature",
                        "top_p",
                        "reasoning_effort",
                        "reasoning_effort_none",
                        "reasoning_effort_xhigh",
                        "reasoning_effort_max",
                        "verbosity",
                    ],
                },
            }),
        );
        expect(body.reasoning).toEqual({ effort: "max", summary: "auto" });
        expect(body.prompt_cache_key).toBe("chat-gpt56-cache");
        expect(body.input).toEqual([
            {
                role: "developer",
                content: [
                    {
                        type: "input_text",
                        text: "Stable instructions",
                        prompt_cache_breakpoint: { mode: "explicit" },
                    },
                ],
            },
            {
                role: "user",
                content: [{ type: "input_text", text: "Changing request" }],
            },
        ]);

        const withoutRef = await __testResponsesAPI.buildResponsesBody(
            baseArg({
                chatId: "turn-gen-id",
                formated: [{ role: "system", content: "Stable instructions", cachePoint: true }],
                modelInfo: { ...baseArg().modelInfo, id: "gpt-5.6", internalID: "gpt-5.6" },
            }),
        );
        expect(withoutRef.prompt_cache_key).toBeUndefined();

        db.additionalParams = [["prompt_cache_key", "custom-cache-key"]];
        const previewRes = await requestOpenAIResponseAPI(
            baseArg({
                aiModel: "reverse_proxy",
                customURL: "https://proxy.example/v1/responses",
                chatRef: { chaId: "char-1", chatId: "chat-gpt56-cache" },
                previewBody: true,
                formated: [{ role: "system", content: "Stable instructions", cachePoint: true }],
                modelInfo: { ...baseArg().modelInfo, id: "reverse_proxy", internalID: "gpt-5.6" },
            }),
        );
        expect(previewRes.type).toBe("success");
        expect(JSON.parse(previewRes.result as string).body.prompt_cache_key).toBe("custom-cache-key");
    });

    it("omits automatic GPT-5.6 breakpoints and prompt_cache_key for OpenRouter Responses endpoints", async () => {
        const openrouterArg = baseArg({
            aiModel: "reverse_proxy",
            customURL: "https://openrouter.ai/api/v1/responses",
            chatRef: { chaId: "char-1", chatId: "chat-or-responses" },
            previewBody: true,
            formated: [
                { role: "system", content: "Stable instructions", cachePoint: true },
                { role: "user", content: "Marked user turn", cachePoint: true },
            ],
            modelInfo: {
                ...baseArg().modelInfo,
                id: "reverse_proxy",
                internalID: "gpt-5.6",
            },
        });

        const built = await __testResponsesAPI.buildResponsesBody(openrouterArg);
        expect(built.prompt_cache_key).toBeUndefined();
        expect(JSON.stringify(built)).not.toContain("prompt_cache_breakpoint");

        const previewRes = await requestOpenAIResponseAPI(openrouterArg);
        expect(previewRes.type).toBe("success");
        const body = JSON.parse(previewRes.result as string).body;
        expect(body.prompt_cache_key).toBeUndefined();
        expect(JSON.stringify(body)).not.toContain("prompt_cache_breakpoint");
    });
});
