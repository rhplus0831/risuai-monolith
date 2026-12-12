// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import type { InlaySignature, RequestArgs, ToolCallRecord, ToolDescriptor } from "../../../shared/llm/request.ts";
import type { MultiModal } from "../../../shared/openai.ts";
import { reformater } from "../llm/request.ts";
import { applyAdditionalParameters } from "../llm/shared.ts";
import {
    ANTHROPIC_MESSAGES,
    type CannedResponse,
    chat,
    createAdapterRuns,
    GOOGLE_BODY,
    GOOGLE_CONTENTS,
    GOOGLE_GENERATION,
    json,
    prompt,
    PROVIDER,
    type Recorded,
    ROLL_DICE,
    SECRETS,
    sse,
} from "./llmProviderAdaptersHarness.ts";

// The provider adapters of the server request layer (`server/src/llm/`), run through
// `requestChatDataMain` with one `RequestDb` read (`loadRequestDb`), frozen time and ids, and one
// recording upstream: what reaches the upstream (method, URL, headers, body), what comes back
// (result, chunks), and the side effects (tool calls, remembered records, inlays, CBS parses,
// alerts, Claude observer registrations, logs), for OpenAI-compatible (buffered, streaming, a JSON
// schema, a tool round trip, a failure, a preview), a custom model, Mistral, the legacy instruct
// format, the auxiliary and sub models, the Responses API, Anthropic (buffered, streaming), Bedrock
// (SigV4), Google (buffered, streaming, a preview, a tool round trip), Vertex, NanoGPT's Messages,
// Legacy, and Responses formats (endpoint, key, request model, provider), and a request without a
// selected character. The NanoGPT cases and the named credential cases in
// `llmProviderAdapters.profiles.test.ts` are not part of the oracle capture. The missing-Content-Type
// cases assert the streaming failure contract, not the captured browser behavior.
//
// This was the parity gate (`src/ts/process/request/tests/serverParity.test.ts`), which ran the
// former browser adapters (the test oracles) beside the server and compared the ten outputs above.
// The expected values are the browser oracle's recorded output, captured from that test's
// `runClient` at `2f658598` before the oracle was deleted; they were not produced by the server. The
// formats whose client copy lived in `request.ts` itself (NovelAI, Ooba, Kobold, NovelList, Cohere,
// Horde, Ollama, Echo) were never part of the gate and are exercised in the other `server/src/tests/`
// files.
//
// One seam differs from the capture: the fake tool `encode` in the harness writes its marker as
// `<tool_call>${id}${name}</tool_call>`, while the gate's fake (and the real encoder,
// `src/ts/process/mcp/mcp.ts`) put U+F100 between the id and the name. So in the three tool round
// trips (OpenAI, Responses, Google) the `result` literal reads `call_1rollDice` where the capture
// read `call_1<U+F100>rollDice`. The marker is the fake encoder's output, not an adapter's, and every
// other compared field equals the capture; the fake, the `known` keys, the prompt text, and the
// literals agree with each other.

/** The deterministic ids: the adapters name inlays through `node:crypto`'s `randomUUID`. */
const ids = vi.hoisted(() => ({ next: 0 }));
const nextId = () => `id-${++ids.next}`;
vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    const randomUUID = () => nextId();
    return { ...actual, default: { ...actual, randomUUID }, randomUUID };
});

const { run } = createAdapterRuns(ids);

// ---------------------------------------------------------------------------------------------
// The expected values (the browser oracle's recorded output; see the header).

/** No stream chunks and no side effects: a scenario spells out every output it has. */
const QUIET = { chunks: [], alerts: [], parses: [], toolCalls: [], records: [], inlays: [], observer: [] };
const PROXY_AUTH = { authorization: `Bearer ${SECRETS.proxyKey}` };
/** `prompt()` as the OpenAI-compatible adapter sends it. */
const MESSAGES = [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hello {{char}}" },
    { role: "assistant", content: "Hi {{user}}" },
    { role: "user", content: "Tell me more" },
];
/** The sampling fields `applyParameters` writes from the default preset (`temperature: 70`). */
const OPENAI_SAMPLING = {
    temperature: 0.7,
    top_p: 1,
    frequency_penalty: 0.7,
    presence_penalty: 0.7,
    repetition_penalty: 1,
    min_p: 0,
    top_a: 0,
    top_k: 0,
    thinking_tokens: null,
};
const MISTRAL_CALL = {
    method: "POST",
    url: "https://api.mistral.ai/v1/chat/completions",
    headers: { authorization: `Bearer ${SECRETS.mistralKey}` },
    body: {
        model: "mistral-small-latest",
        messages: MESSAGES,
        safe_prompt: false,
        max_tokens: 300,
        temperature: 0.7,
        presence_penalty: 0.7,
        frequency_penalty: 0.7,
        top_p: 1,
    },
};
/** `prompt()` as the Responses adapter sends it. */
const RESPONSES_INPUT = [
    { content: [{ type: "input_text", text: "Be brief." }], role: "system" },
    { content: [{ type: "input_text", text: "Hello {{char}}" }], role: "user" },
    {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Hi {{user}}", annotations: [] }],
    },
    { content: [{ type: "input_text", text: "Tell me more" }], role: "user" },
];
const RESPONSES_URL = `${PROVIDER}/v1/responses`;
const GOOGLE_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${SECRETS.google}`;
const geminiAnswer = () => json({ candidates: [{ content: { parts: [{ text: "OK" }] } }] });

const NANOGPT_KEY = "nanogpt-SENTINEL-8888";
const NANOGPT_MODEL = "nano/model-1";
/**
 * One `nanogpt` request in `format`, with the NanoGPT key, the request model and the provider (both
 * profile fields), and the provider settings given.
 */
const nanogpt = (
    format: LLMFormat,
    { nanogptProvider, ...providers }: Record<string, unknown>,
    answer: CannedResponse,
) =>
    run({
        settings: {
            preset: { aiModel: "nanogpt", nanogptRequestModel: NANOGPT_MODEL, nanogptProvider },
            providers,
            secrets: { nanogptKey: NANOGPT_KEY },
        },
        formats: { nanogpt: format },
        arg: { ...prompt(), useStreaming: true },
        upstream: () => answer,
    });
/** Each upstream call's URL, headers, and body model. */
const sent = (recorded: Recorded) =>
    recorded.calls.map((call) => ({
        url: call.url,
        headers: call.headers,
        model: (call.body as { model?: unknown }).model,
    }));
/** No other provider's key (all present in the settings) reaches a NanoGPT request. */
function expectNoForeignKeys(runs: Recorded[]) {
    const wire = JSON.stringify(runs.map((recorded) => [recorded.calls, recorded.observer]));
    expect(wire).toContain(NANOGPT_KEY);
    for (const key of [SECRETS.claudeAPIKey, SECRETS.openAIKey, SECRETS.proxyKey]) {
        expect(wire).not.toContain(key);
    }
}

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("the server provider adapters", () => {
    it.each([
        { label: "no tools", tools: [] },
        { label: "another tool", tools: [ROLL_DICE] },
    ])("Anthropic refuses an unoffered tool with $label and completes its follow-up", async ({ tools }) => {
        let requests = 0;
        const recorded = await run({
            settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" } },
            arg: prompt(),
            tools,
            upstream: () =>
                json({
                    content:
                        ++requests === 1
                            ? [{ type: "tool_use", id: "unoffered", name: "writeChat", input: { value: "bad" } }]
                            : [{ type: "text", text: "Handled." }],
                }),
        });

        expect(recorded.toolCalls).toEqual([]);
        expect(recorded.calls).toHaveLength(2);
        expect(recorded.calls[1].body).toMatchObject({
            messages: expect.arrayContaining([
                {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: "unoffered",
                            content: [{ type: "text", text: "Tool writeChat not found on any MCP" }],
                        },
                    ],
                },
            ]),
        });
        expect(recorded.result).toEqual({ type: "success", result: "Handled." });
    });

    it.each([false, true])(
        "Chat Completions answers an unoffered call with an empty tool list, streaming=%s",
        async (streaming) => {
            let requests = 0;
            const recorded = await run({
                settings: { preset: { aiModel: "reverse_proxy" }, providers: { useStreaming: streaming } },
                arg: { ...prompt(), useStreaming: streaming },
                tools: [],
                upstream: () => {
                    const first = ++requests === 1;
                    const toolCall = {
                        id: "unoffered",
                        type: "function",
                        function: { name: "writeChat", arguments: "{}" },
                    };
                    return streaming
                        ? sse([
                              {
                                  choices: [
                                      {
                                          delta: first
                                              ? { tool_calls: [{ index: 0, ...toolCall }] }
                                              : { content: "Handled." },
                                      },
                                  ],
                              },
                              "[DONE]",
                          ])
                        : json({
                              choices: [
                                  {
                                      message: first
                                          ? { role: "assistant", content: "", tool_calls: [toolCall] }
                                          : { role: "assistant", content: "Handled." },
                                  },
                              ],
                          });
                },
            });

            expect(recorded.toolCalls).toEqual([]);
            expect(recorded.calls).toHaveLength(2);
            expect(recorded.calls[1].body).toMatchObject({
                messages: expect.arrayContaining([
                    {
                        role: "tool",
                        content: "No tool found with name: writeChat",
                        tool_call_id: "unoffered",
                    },
                ]),
            });
            if (streaming) expect(recorded.chunks.at(-1)).toMatchObject({ "0": expect.stringContaining("Handled.") });
            else expect(recorded.result).toEqual({ type: "success", result: expect.stringContaining("Handled.") });
        },
    );

    it("sends literal dollar sequences when a later system message becomes a Claude user block", async () => {
        const content = "$$x$$ $& $` $'";
        const { calls } = await run({
            settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "First" },
                    { role: "system", content },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
        });
        expect(calls[0].body).toHaveProperty("messages.0.content.1.text", `system: ${content}`);
    });

    it("reformats empty and all-system prompts with first-system support and restores the system block at the adapter", async () => {
        const replacements = {
            systemContentReplacement: "system: {{slot}}",
            systemRoleReplacement: "assistant" as const,
        };
        for (const mustStartWithUser of [false, true]) {
            const flags: LLMFlags[] = [LLMFlags.hasFirstSystemPrompt];
            if (mustStartWithUser) flags.push(LLMFlags.mustStartWithUserInput);
            const user = mustStartWithUser ? [{ role: "user", content: " " }] : [];
            const expected = [{ role: "system", content: "Be brief.\n\nStay in character." }, ...user];
            const systemOnly = (): RequestArgs["formated"] => [
                { role: "system", content: "Be brief." },
                { role: "system", content: "Stay in character." },
            ];

            expect(reformater([], flags, replacements)).toEqual(user);
            expect(reformater(systemOnly(), flags, replacements)).toEqual(expected);

            const recorded = await run({
                settings: { preset: { enableCustomFlags: true, customFlags: flags, ...replacements } },
                arg: { ...prompt(), formated: systemOnly() },
                upstream: () => chat("ok"),
            });
            expect(recorded.calls.map((call) => (call.body as { messages: unknown }).messages)).toEqual([expected]);
            expect(recorded.result).toMatchObject({ type: "success", result: "ok" });
        }
    });

    it("sends the GPT-5.4 token budget as max_completion_tokens", async () => {
        const { calls } = await run({
            settings: { preset: { aiModel: "gpt-5.4" } },
            arg: { ...prompt(), maxTokens: 123 },
            upstream: () => chat("OK"),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toMatchObject({ model: "gpt-5.4", max_completion_tokens: 123 });
        expect(calls[0].body).not.toHaveProperty("max_tokens");
    });

    it("omits response_format for GPT-5.4 Pro with a valid schema enabled", async () => {
        const { calls } = await run({
            settings: {
                preset: {
                    aiModel: "gpt-5.4-pro",
                    jsonSchemaEnabled: true,
                    jsonSchema: '{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"]}',
                },
            },
            arg: prompt(),
            upstream: () => chat("OK"),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty("model", "gpt-5.4-pro");
        expect(calls[0].body).not.toHaveProperty("response_format");
    });

    it("refuses multiple GPT generations with an offered tool before making a request", async () => {
        const { calls, result } = await run({
            settings: { preset: { aiModel: "gpt-5.4" }, providers: { genTime: 3 } },
            arg: prompt(),
            tools: [ROLL_DICE],
            upstream: () => chat("OK"),
        });
        expect(result).toMatchObject({
            type: "fail",
            result: expect.stringContaining("cannot be used with tool calls"),
        });
        expect(calls).toEqual([]);
    });

    it("omits the GPT generation count when noMultiGen is set", async () => {
        const scenario = {
            settings: { preset: { aiModel: "gpt-5.4" }, providers: { genTime: 3 } },
            arg: prompt(),
            upstream: () => chat("OK"),
        };
        const batched = await run(scenario);
        const single = await run({ ...scenario, arg: { ...scenario.arg, noMultiGen: true } });
        expect(batched.calls).toHaveLength(1);
        expect(batched.calls[0].body).toHaveProperty("n", 3);
        expect(single.calls).toHaveLength(1);
        expect(single.calls[0].body).not.toHaveProperty("n");
    });

    it("OpenAI-compatible, buffered: the proxy key, model, parameters, bias strings, additional parameters and headers, and the answer", async () => {
        const recorded = await run({
            settings: {
                providers: {
                    additionalParams: [
                        ["header::X-Custom", "custom-value"],
                        ["top_k", "3"],
                        ["json::extra", '{"a": True}'],
                    ],
                },
                preset: { PresensePenalty: 20, frequencyPenalty: 10, top_p: 0.9 },
            },
            arg: {
                ...prompt(),
                biasString: [
                    ["hello", -5],
                    ["[[42]]", 3],
                    ["ban", -101],
                ],
                temperature: 0.4,
                maxTokens: 123,
            },
            upstream: () => chat("a plain answer"),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: { ...PROXY_AUTH, "x-custom": "custom-value" },
                    body: {
                        model: "mock-model",
                        messages: MESSAGES,
                        max_tokens: 123,
                        // "hello" and "ban" are tokenized per character (the test tokenizer) and
                        // `strongBan` bans the first token of the `-101` string.
                        logit_bias: { 42: 3, 98: -100, 101: -5, 104: -5, 108: -5, 111: -5 },
                        stream: false,
                        // The parameters come from the preset (`applyParameters`), not from the
                        // caller's `temperature`; `top_k` is the additional parameter's.
                        temperature: 0.7,
                        top_p: 0.9,
                        frequency_penalty: 0.1,
                        presence_penalty: 0.2,
                        repetition_penalty: 1,
                        min_p: 0,
                        top_a: 0,
                        top_k: 3,
                        thinking_tokens: null,
                        // A `json::` prefix is read on the value, not the key: this one is a plain string field.
                        "json::extra": '{"a": True}',
                    },
                },
            ],
            result: { type: "success", result: "a plain answer" },
            logs: [PROVIDER],
        });
    });

    it("OpenAI-compatible, streaming: the cumulative chunks and the log", async () => {
        const recorded = await run({
            settings: { providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: () =>
                sse([
                    { choices: [{ delta: { content: "Hel" } }] },
                    { choices: [{ delta: { content: "lo" } }] },
                    "[DONE]",
                ]),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        messages: MESSAGES,
                        max_tokens: 300,
                        stream: true,
                        ...OPENAI_SAMPLING,
                    },
                },
            ],
            result: { type: "streaming" },
            // One chunk with the whole text: the canned body arrives in one read.
            chunks: [{ "0": "Hello" }],
            // The transport's own pre-fetch entry only: the adapter's "Streaming" placeholder the
            // client logged beside it is gone (one entry per streamed call, the body itself recorded
            // by the transport).
            logs: [PROVIDER],
        });
    });

    it("returns the body as a failure when an initial streaming response has no Content-Type", async () => {
        const recorded = await run({
            settings: { providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: () => ({ status: 200, body: "The gateway could not start the event stream" }),
        });

        expect(recorded.result).toEqual({ type: "fail", result: "The gateway could not start the event stream" });
        expect(recorded.chunks).toEqual([]);
        expect(recorded.calls).toHaveLength(1);
    });

    it("OpenAI-compatible: a JSON schema from an interface, the extraction path, and the CBS parses in order", async () => {
        const recorded = await run({
            settings: {
                preset: {
                    jsonSchemaEnabled: true,
                    jsonSchema: "interface Answer {\n  answer: string\n  score: number\n}",
                    extractJson: "answer",
                },
            },
            arg: { ...prompt() },
            upstream: () => chat('{"answer":"forty-two","score":1}'),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        messages: MESSAGES,
                        max_tokens: 300,
                        stream: false,
                        response_format: {
                            type: "json_schema",
                            json_schema: {
                                name: "format",
                                strict: true,
                                schema: {
                                    $schema: "https://json-schema.org/draft/2020-12/schema",
                                    type: "object",
                                    additionalProperties: false,
                                    properties: { answer: { type: "string" }, score: { type: "number" } },
                                    required: ["answer", "score"],
                                },
                            },
                        },
                        ...OPENAI_SAMPLING,
                    },
                },
            ],
            result: { type: "success", result: "forty-two" },
            logs: [PROVIDER],
            // The interface first (the schema), then the extraction path.
            parses: ["interface Answer {\n  answer: string\n  score: number\n}", "answer"],
        });
    });

    it("decodes escaped apostrophes in interface constants and string unions", async () => {
        const jsonSchema = String.raw`interface Answer {
            label: 'I\'m here'
            choice: 'can\'t' | "say \"yes\""
        }`;
        const recorded = await run({
            settings: { preset: { jsonSchemaEnabled: true, jsonSchema } },
            arg: prompt(),
            upstream: () => chat("ok"),
        });
        expect(recorded.calls[0].body).toHaveProperty("response_format.json_schema.schema.properties", {
            label: { type: "string", const: "I'm here" },
            choice: { type: "string", enum: ["can't", 'say "yes"'] },
        });
    });

    it("refuses empty or unsupported JSON schemas by name before any provider call", async () => {
        const calls: unknown[] = [];
        const send = (jsonSchema: string, aiModel?: string) =>
            run({
                settings: { preset: { jsonSchemaEnabled: true, jsonSchema, ...(aiModel ? { aiModel } : {}) } },
                arg: { ...prompt() },
                upstream: (call) => {
                    calls.push(call);
                    return chat("unreachable");
                },
            });

        const empty = 'The JSON schema is empty. Enter a schema in the prompt settings, or turn off "Enable Schema".';
        await expect(send("")).rejects.toThrow(empty);
        await expect(send(" \n")).rejects.toThrow(empty);
        await expect(send("", "gemini-2.5-flash")).rejects.toThrow(empty);
        await expect(send("interface Answer {\n  nickname?: string\n}")).rejects.toThrow(
            "The JSON schema interface requires every property. Use JSON Schema directly for optional properties.",
        );
        await expect(send('{"type":"object"')).rejects.toThrow(
            /^The JSON schema is neither an interface nor valid JSON: /,
        );
        expect(calls).toEqual([]);
    });

    it("Gemini: a buffered answer whose body is empty or not JSON fails by name", async () => {
        const send = (body: string) =>
            run({
                settings: { preset: { aiModel: "gemini-2.5-flash" } },
                arg: { ...prompt() },
                upstream: () => ({ status: 200, headers: { "content-type": "application/json" }, body }),
            });

        expect((await send("")).result).toEqual({
            type: "fail",
            result: "The provider returned an empty response body (status: 200)",
        });
        expect((await send("upstream gateway text")).result).toEqual({
            type: "fail",
            result: "The provider's response is not JSON (status: 200): upstream gateway text",
        });
    });

    it("OpenAI-compatible: one tool round trip with a remembered record and a decoded earlier one", async () => {
        const earlier: ToolCallRecord = {
            call: { id: "earlier", name: "lookup", arg: '{"q":"x"}' },
            response: [{ type: "text", text: "found" }],
        };
        const recorded = await run({
            settings: { preset: { subModel: "reverse_proxy" } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "first" },
                    { role: "assistant", content: "I looked. <tool_call>earlierlookup</tool_call> Done." },
                    { role: "user", content: "roll" },
                ],
                rememberToolUsage: true,
            },
            tools: [ROLL_DICE],
            known: { earlierlookup: earlier },
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: (call) =>
                (call.body as { messages: { role: string; tool_call_id?: string }[] }).messages.some(
                    (m) => m.tool_call_id === "call_1",
                )
                    ? chat("rolled a 4")
                    : chat("", {
                          tool_calls: [
                              {
                                  id: "call_1",
                                  type: "function",
                                  function: { name: "rollDice", arguments: '{"sides":6}' },
                              },
                          ],
                      }),
        });
        const transformed = [
            { role: "user", content: "first" },
            {
                role: "assistant",
                content: "I looked. ",
                tool_calls: [{ id: "earlier", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }],
            },
            { role: "tool", content: "found", tool_call_id: "earlier" },
            { role: "assistant", content: " Done." },
            { role: "user", content: "roll" },
        ];
        const tools = [
            {
                type: "function",
                function: {
                    name: "rollDice",
                    description: "roll",
                    parameters: { type: "object", properties: { sides: { type: "number" } } },
                },
            },
        ];
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        messages: transformed,
                        max_tokens: 300,
                        stream: false,
                        ...OPENAI_SAMPLING,
                        tools,
                    },
                },
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        messages: [
                            ...transformed,
                            {
                                role: "assistant",
                                content: "",
                                tool_calls: [
                                    {
                                        id: "call_1",
                                        type: "function",
                                        function: { name: "rollDice", arguments: '{"sides":6}' },
                                    },
                                ],
                            },
                            { role: "tool", content: "4", tool_call_id: "call_1" },
                        ],
                        max_tokens: 300,
                        stream: false,
                        ...OPENAI_SAMPLING,
                        tools,
                    },
                },
            ],
            // The remembered marker, then the answer of the follow-up request.
            result: { type: "success", result: "\n\n<tool_call>call_1rollDice</tool_call>\n\n\n\nrolled a 4" },
            logs: [PROVIDER, PROVIDER],
            toolCalls: [{ name: "rollDice", args: { sides: 6 } }],
            // The OpenAI adapter remembers the arguments as the provider sent them: a JSON string.
            records: [
                {
                    call: { id: "call_1", name: "rollDice", arg: '{"sides":6}' },
                    response: [{ type: "text", text: "4" }],
                },
            ],
        });
    });

    it("OpenAI-compatible: a provider failure and a preview", async () => {
        const failed = await run({
            settings: {},
            arg: prompt(),
            upstream: () => json({ error: { message: `Incorrect API key ${SECRETS.proxyKey}` } }, 401),
        });
        expect(failed).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        messages: MESSAGES,
                        max_tokens: 300,
                        stream: false,
                        ...OPENAI_SAMPLING,
                    },
                },
            ],
            // The adapter's failure text (this context's `redactText` keeps the key; the request
            // layer redacts it before the tab sees it).
            result: {
                type: "fail",
                result: `Error: error in request:Incorrect API key ${SECRETS.proxyKey}`,
                noRetry: true,
            },
            logs: [PROVIDER],
        });

        const preview = await run({
            settings: {},
            arg: { ...prompt(), previewBody: true },
            upstream: () => chat("never"),
        });
        // No upstream call and no log for a preview: the result is the request that would be sent.
        expect(preview).toEqual({
            ...QUIET,
            calls: [],
            result: {
                type: "success",
                result: JSON.stringify({
                    url: PROVIDER,
                    body: {
                        model: "mock-model",
                        messages: MESSAGES,
                        max_tokens: 300,
                        stream: false,
                        ...OPENAI_SAMPLING,
                    },
                    headers: { Authorization: `Bearer ${SECRETS.proxyKey}`, "Content-Type": "application/json" },
                }),
            },
            logs: [],
        });
    });

    it("keeps a buffered custom-model request buffered when its parameters set stream=true", async () => {
        const { calls } = await run({
            settings: {
                preset: { aiModel: "xcustom:::buffered", credentialId: "buffered" },
                credentials: [{ id: "buffered", name: "Buffered", type: "custom" }],
                secrets: { credentials: { buffered: { key: "custom-key" } } },
                customModels: [
                    {
                        id: "xcustom:::buffered",
                        name: "Buffered",
                        internalId: "buffered-model",
                        url: "https://custom.test/v1/chat/completions",
                        format: LLMFormat.OpenAICompatible,
                        flags: [LLMFlags.hasStreaming, LLMFlags.hasFullSystemPrompt],
                        tokenizer: 0,
                        params: "stream=true",
                    },
                ],
            },
            arg: prompt(),
            upstream: () => chat("OK"),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toMatchObject({ model: "buffered-model", stream: false });
    });

    it("a custom model (`xcustom:::`), Mistral, and the legacy instruct format", async () => {
        const custom = await run({
            settings: {
                // A custom model holds no key: its profile binds one.
                preset: { aiModel: "xcustom:::mine", credentialId: "mine" },
                credentials: [{ id: "mine", name: "Mine", type: "custom" }],
                secrets: { credentials: { mine: { key: "custom-key" } } },
                customModels: [
                    {
                        id: "xcustom:::mine",
                        name: "Mine",
                        internalId: "mine-1",
                        url: "https://custom.test/v1/chat/completions",
                        format: LLMFormat.OpenAICompatible,
                        flags: [LLMFlags.hasFullSystemPrompt],
                        tokenizer: 0,
                        params: "",
                    },
                ],
            },
            arg: prompt(),
            upstream: () => chat("custom answer"),
        });
        expect(custom).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: "https://custom.test/v1/chat/completions",
                    headers: { authorization: "Bearer custom-key" },
                    body: { model: "mine-1", messages: MESSAGES, max_tokens: 300, stream: false, ...OPENAI_SAMPLING },
                },
            ],
            result: { type: "success", result: "custom answer" },
            logs: ["https://custom.test/v1/chat/completions"],
        });

        const mistral = await run({
            settings: { preset: { aiModel: "mistral-small-latest" } },
            arg: prompt(),
            upstream: () => chat("bonjour"),
        });
        expect(mistral).toEqual({
            ...QUIET,
            calls: [MISTRAL_CALL],
            result: { type: "success", result: "bonjour" },
            logs: [MISTRAL_CALL.url],
        });

        const legacy = await run({
            settings: { preset: { customAPIFormat: LLMFormat.OpenAILegacyInstruct } },
            arg: prompt(),
            upstream: () => json({ choices: [{ text: "instructed" }] }),
        });
        expect(legacy).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "gpt-3.5-turbo-instruct",
                        prompt: "\n## Instruction\nBe brief.\n## User\nHello {{char}}\n## Assistant\nHi {{user}}\n## User\nTell me more\n## Response\n",
                        max_tokens: 300,
                        temperature: 0.7,
                        top_p: 1,
                        stop: ["User:", " User:", "user:", " user:"],
                        presence_penalty: 0.7,
                        frequency_penalty: 0.7,
                    },
                },
            ],
            result: { type: "success", result: "instructed" },
            logs: [PROVIDER],
        });
    });

    it("the auxiliary model of a translate call (`seperateModels`) and the sub model", async () => {
        const aux = await run({
            // The auxiliary models are model preset fields.
            settings: {
                preset: { seperateModelsForAxModels: true, seperateModels: { translate: "mistral-small-latest" } },
            },
            arg: prompt(),
            mode: "translate",
            upstream: () => chat("traduit"),
        });
        expect(aux).toEqual({
            ...QUIET,
            calls: [MISTRAL_CALL],
            result: { type: "success", result: "traduit" },
            logs: [MISTRAL_CALL.url],
        });

        const sub = await run({
            settings: { preset: { subModel: "mistral-small-latest" } },
            arg: prompt(),
            mode: "submodel",
            upstream: () => chat("sub"),
        });
        expect(sub).toEqual({
            ...QUIET,
            calls: [MISTRAL_CALL],
            result: { type: "success", result: "sub" },
            logs: [MISTRAL_CALL.url],
        });
    });

    it("the Responses API, buffered and streaming, with a tool call", async () => {
        const lookup: ToolDescriptor = {
            name: "lookup",
            description: "look",
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
        };
        const buffered = await run({
            settings: { preset: { customAPIFormat: LLMFormat.OpenAIResponseAPI } },
            arg: { ...prompt(), rememberToolUsage: true },
            tools: [lookup],
            toolAnswer: [{ type: "text", text: "looked up" }],
            upstream: (call) =>
                (call.body as { input: { type?: string }[] }).input.some((item) => item.type === "function_call_output")
                    ? json({
                          status: "completed",
                          output: [{ type: "message", content: [{ type: "output_text", text: "final answer" }] }],
                      })
                    : json({
                          status: "completed",
                          output: [{ type: "function_call", call_id: "fc_1", name: "lookup", arguments: '{"q":"x"}' }],
                      }),
        });
        const responsesTools = [
            {
                type: "function",
                name: "lookup",
                description: "look",
                parameters: { type: "object", properties: { q: { type: "string" } } },
            },
        ];
        expect(buffered).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    // The proxy URL with the Responses path appended (`autofillRequestUrl`).
                    url: RESPONSES_URL,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        input: RESPONSES_INPUT,
                        max_output_tokens: 300,
                        tools: responsesTools,
                        store: false,
                        temperature: 0.7,
                        top_p: 1,
                        stream: false,
                    },
                },
                {
                    method: "POST",
                    url: RESPONSES_URL,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        // The continuation: the function call (without the server's item id) and its output.
                        input: [
                            ...RESPONSES_INPUT,
                            {
                                type: "function_call",
                                call_id: "fc_1",
                                name: "lookup",
                                arguments: '{"q":"x"}',
                                status: "completed",
                            },
                            { type: "function_call_output", call_id: "fc_1", output: "looked up" },
                        ],
                        max_output_tokens: 300,
                        tools: responsesTools,
                        store: false,
                        temperature: 0.7,
                        top_p: 1,
                        stream: false,
                    },
                },
            ],
            result: { type: "success", result: "<tool_call>fc_1lookup</tool_call>\n\n\n\nfinal answer" },
            logs: [RESPONSES_URL, RESPONSES_URL],
            toolCalls: [{ name: "lookup", args: { q: "x" } }],
            records: [
                {
                    call: { id: "fc_1", name: "lookup", arg: '{"q":"x"}' },
                    response: [{ type: "text", text: "looked up" }],
                },
            ],
        });

        const streaming = await run({
            settings: { preset: { customAPIFormat: LLMFormat.OpenAIResponseAPI }, providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: () =>
                sse([
                    { type: "response.output_text.delta", delta: "Hel" },
                    { type: "response.reasoning_summary_text.delta", delta: "thinking" },
                    { type: "response.output_text.delta", delta: "lo" },
                    {
                        type: "response.completed",
                        response: { output: [{ type: "message", content: [{ type: "output_text", text: "Hello" }] }] },
                    },
                    "[DONE]",
                ]),
        });
        const thoughtful = "<Thoughts>\n\nthinking\n\n</Thoughts>\nHello";
        expect(streaming).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: RESPONSES_URL,
                    headers: PROXY_AUTH,
                    body: {
                        model: "mock-model",
                        input: RESPONSES_INPUT,
                        max_output_tokens: 300,
                        store: false,
                        temperature: 0.7,
                        top_p: 1,
                        stream: true,
                    },
                },
            ],
            result: { type: "streaming" },
            // One chunk per event: the text, the reasoning summary placed before it, the rest of
            // the text, the completed event (its final text replaces the deltas, equal here), the
            // `[DONE]` frame, and the flush at the end of the body.
            chunks: [
                { "0": "Hel" },
                { "0": "<Thoughts>\n\nthinking\n\n</Thoughts>\nHel" },
                { "0": thoughtful },
                { "0": thoughtful },
                { "0": thoughtful },
                { "0": thoughtful },
            ],
            // The transport's pre-fetch entry only (no "Streaming" placeholder).
            logs: [RESPONSES_URL],
        });
    });

    it("Anthropic, buffered: caching, prefill, system blocks, and usage-gated warmer registration", async () => {
        const recorded = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929", top_k: 5, top_p: 0.8 },
                providers: { claudeRetrivalCaching: true, claude1HourCaching: true, automaticCachePoint: true },
            },
            arg: {
                ...prompt(),
                formated: [...prompt().formated, { role: "assistant", content: "Prefill:" }],
                maxTokens: 222,
            },
            upstream: () => json({ content: [{ type: "text", text: "claude says" }] }),
        });
        const body = {
            model: "claude-sonnet-4-5-20250929",
            messages: [...ANTHROPIC_MESSAGES, { role: "assistant", content: [{ type: "text", text: "Prefill:" }] }],
            system: [{ type: "text", text: "Be brief." }],
            max_tokens: 222,
            stream: false,
            temperature: 0.7,
            top_k: 5,
            top_p: 0.8,
        };
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: "https://api.anthropic.com/v1/messages",
                    headers: {
                        "x-api-key": SECRETS.claudeAPIKey,
                        "anthropic-version": "2023-06-01",
                        accept: "application/json",
                        // The one-hour cache beta; without cache markers or usage evidence the warmer stays idle.
                        "anthropic-beta": "extended-cache-ttl-2025-04-11",
                    },
                    body,
                },
            ],
            result: { type: "success", result: "claude says" },
            logs: ["https://api.anthropic.com/v1/messages"],
            observer: [],
        });
    });

    it.each([
        {
            name: "buffered cache creation registers the warmer",
            streaming: false,
            cachePoint: true,
            thinkingType: "off",
            upstream: () =>
                json({
                    content: [{ type: "text", text: "ok" }],
                    usage: { cache_creation_input_tokens: 1024, cache_read_input_tokens: 0 },
                }),
            registers: true,
        },
        {
            name: "buffered cacheless request does not register even with usage",
            streaming: false,
            cachePoint: false,
            thinkingType: "off",
            upstream: () =>
                json({
                    content: [{ type: "text", text: "ok" }],
                    usage: { cache_read_input_tokens: 512 },
                }),
            registers: false,
        },
        {
            name: "buffered zero cache usage does not register",
            streaming: false,
            cachePoint: true,
            thinkingType: "off",
            upstream: () =>
                json({
                    content: [{ type: "text", text: "ok" }],
                    usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
                }),
            registers: false,
        },
        {
            name: "buffered HTTP failure does not register",
            streaming: false,
            cachePoint: true,
            thinkingType: "off",
            upstream: () => json({ error: { message: "bad" } }, 500),
            registers: false,
        },
        {
            name: "buffered thinking-enabled request does not register",
            streaming: false,
            cachePoint: true,
            thinkingType: "budget",
            upstream: () =>
                json({
                    content: [{ type: "text", text: "ok" }],
                    usage: { cache_read_input_tokens: 512 },
                }),
            registers: false,
        },
        {
            name: "completed SSE stream with cache usage registers on completion",
            streaming: true,
            cachePoint: true,
            thinkingType: "off",
            upstream: () =>
                sse([
                    {
                        type: "message_start",
                        message: { usage: { cache_read_input_tokens: 256 } },
                    },
                    { type: "content_block_delta", delta: { type: "text_delta", text: "ok" } },
                    { type: "message_delta", usage: { output_tokens: 4 } },
                    { type: "message_stop" },
                ]),
            registers: true,
        },
        {
            name: "SSE stream without message_stop does not register",
            streaming: true,
            cachePoint: true,
            thinkingType: "off",
            upstream: () =>
                sse([
                    { type: "message_start", message: { usage: { cache_read_input_tokens: 256 } } },
                    { type: "content_block_delta", delta: { type: "text_delta", text: "partial" } },
                ]),
            registers: false,
        },
        {
            name: "SSE stream with an error event does not register",
            streaming: true,
            cachePoint: true,
            thinkingType: "off",
            upstream: () =>
                sse([
                    { type: "message_start", message: { usage: { cache_read_input_tokens: 256 } } },
                    { type: "error", error: { message: "overloaded" } },
                    { type: "message_stop" },
                ]),
            registers: false,
        },
    ])("Anthropic warmer gating: $name", async ({ streaming, cachePoint, thinkingType, upstream, registers }) => {
        const recorded = await run({
            settings: {
                preset: {
                    aiModel: "claude-opus-4-6",
                    thinkingType,
                    thinkingTokens: 2048,
                },
                providers: { claudeRetrivalCaching: true, useStreaming: streaming },
            },
            arg: {
                ...prompt(),
                useStreaming: streaming,
                formated: [
                    { role: "system", content: "Stable", ...(cachePoint ? { cachePoint: true } : {}) },
                    { role: "user", content: "Hi" },
                ],
            },
            upstream,
        });
        expect(recorded.observer).toHaveLength(registers ? 1 : 0);
    });

    it("preserves an explicit anthropic-beta header with one-hour caching enabled", async () => {
        const beta = "fixture-beta-2026-01-01";
        const { calls } = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929" },
                providers: {
                    claude1HourCaching: true,
                    applyAdditionalParamsToAll: true,
                    additionalParams: [["header::anthropic-beta", beta]],
                },
            },
            arg: prompt(),
            upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].headers["anthropic-beta"]).toBe(beta);
    });

    it("applies the second Claude user turn's one-hour cache point to its own block of the merged message", async () => {
        const { calls } = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929" },
                providers: { claude1HourCaching: true },
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "First" },
                    { role: "user", content: "Second", cachePoint: true },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty("messages", [
            {
                role: "user",
                content: [
                    { type: "text", text: "First" },
                    { type: "text", text: "Second", cache_control: { type: "ephemeral", ttl: "1h" } },
                ],
            },
        ]);
    });

    it("caps Anthropic cache markers after replay and overrides without counting schema properties", async () => {
        const schema = {
            type: "object",
            properties: { cache_control: { type: "string", description: "A tool argument" } },
        };
        let requests = 0;
        const recorded = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929" },
                providers: {
                    applyAdditionalParamsToAll: true,
                    additionalParams: [
                        ["cache_control", 'json::{"type":"ephemeral"}'],
                        ["system.1.cache_control", 'json::{"type":"ephemeral"}'],
                    ],
                },
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "system", content: "Stable", cachePoint: true },
                    { role: "system", content: "Override marker" },
                    { role: "user", content: "Old user", cachePoint: true },
                    { role: "assistant", content: "Old answer", cachePoint: true },
                    { role: "user", content: "Recent user", cachePoint: true },
                    { role: "assistant", content: "<tool_call>old</tool_call>After replay", cachePoint: true },
                    { role: "user", content: "Latest", cachePoint: true },
                ],
            },
            tools: [{ ...ROLL_DICE, inputSchema: schema }],
            known: {
                old: { call: { id: "old-call", name: "rollDice", arg: {} }, response: [{ type: "text", text: "4" }] },
            },
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: () =>
                json({
                    content:
                        ++requests === 1
                            ? [{ type: "tool_use", id: "new-call", name: "rollDice", input: {} }]
                            : [{ type: "text", text: "done" }],
                }),
        });
        expect(recorded.result).toEqual({ type: "success", result: "done" });
        expect(recorded.calls).toHaveLength(2);
        for (const [index, call] of recorded.calls.entries()) {
            const body = call.body as any;
            const blocks = [...body.system, ...body.messages.flatMap((message: any) => message.content)];
            const marked = blocks.filter((block: any) => block.cache_control);
            expect(marked.map((block: any) => block.text ?? block.tool_use_id)).toEqual(
                index === 0 ? ["Stable", "After replay", "Latest"] : ["Stable", "Latest", "new-call"],
            );
            expect(marked.length + Number(!!body.cache_control)).toBe(4);
            expect(body.cache_control).toEqual({ type: "ephemeral" });
            expect(body.tools[0].input_schema).toEqual(schema);
            expect(blocks.find((block: any) => block.id === "old-call")).not.toHaveProperty("cache_control");
            expect(blocks.find((block: any) => block.tool_use_id === "old-call")).not.toHaveProperty("cache_control");
        }
    });

    it("rolls one Claude continuation marker across two tool rounds without changing thinking or unmarked requests", async () => {
        const thoughts = [1, 2].map((round) => ({
            type: "thinking",
            thinking: `Thought ${round}`,
            signature: `signed-${round}`,
        }));
        for (const initiallyMarked of [true, false]) {
            let requests = 0;
            const recorded = await run({
                settings: {
                    preset: { aiModel: "claude-sonnet-4-5-20250929", thinkingType: "budget", thinkingTokens: 1024 },
                    providers: { claude1HourCaching: true },
                },
                arg: {
                    ...prompt(),
                    formated: [
                        { role: "system", content: "Stable", ...(initiallyMarked ? { cachePoint: true } : {}) },
                        { role: "user", content: "Roll twice" },
                    ],
                },
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                upstream: () =>
                    json({
                        content:
                            ++requests <= 2
                                ? [
                                      thoughts[requests - 1],
                                      {
                                          type: "tool_use",
                                          id: `round-${requests}`,
                                          name: "rollDice",
                                          input: { sides: 6 },
                                      },
                                  ]
                                : [{ type: "text", text: "done" }],
                    }),
            });
            expect(recorded.calls).toHaveLength(3);
            expect(recorded.toolCalls).toHaveLength(2);
            expect(recorded.result).toEqual({ type: "success", result: "done" });
            for (const [round, call] of recorded.calls.entries()) {
                const body = call.body as any;
                const blocks = body.messages.flatMap((message: any) => message.content);
                expect(blocks.filter((block: any) => block.type === "thinking")).toEqual(thoughts.slice(0, round));
                const results = blocks.filter((block: any) => block.type === "tool_result");
                expect(results.map((block: any) => block.tool_use_id)).toEqual(["round-1", "round-2"].slice(0, round));
                expect(
                    results.filter((block: any) => block.cache_control).map((block: any) => block.tool_use_id),
                ).toEqual(initiallyMarked && round > 0 ? [`round-${round}`] : []);
                const marked = [...body.system, ...blocks].filter((block: any) => block.cache_control);
                expect(marked.map((block: any) => block.cache_control)).toEqual(
                    Array.from({ length: initiallyMarked ? (round > 0 ? 2 : 1) : 0 }, () => ({
                        type: "ephemeral",
                        ttl: "1h",
                    })),
                );
            }
        }
    });

    it("keeps Claude text entries separate and drops blank text appended to text or images", async () => {
        for (const blank of ["", " \n\t"]) {
            const recorded = await run({
                settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" } },
                arg: {
                    ...prompt(),
                    formated: [
                        { role: "system", content: "First rule" },
                        { role: "system", content: "Second rule", cachePoint: true },
                        { role: "user", content: "First" },
                        { role: "user", content: "Second", cachePoint: true },
                        { role: "user", content: blank },
                        {
                            role: "user",
                            content: blank,
                            multimodals: [{ type: "image", base64: "data:image/png;base64,aW1hZ2U=" }],
                            cachePoint: true,
                        },
                    ],
                },
                upstream: () => json({ content: [{ type: "text", text: "done" }] }),
            });
            expect(recorded.calls).toHaveLength(1);
            expect(recorded.calls[0].body).toMatchObject({
                system: [
                    { type: "text", text: "First rule" },
                    { type: "text", text: "Second rule", cache_control: { type: "ephemeral" } },
                ],
                messages: [
                    {
                        role: "user",
                        content: [
                            { type: "text", text: "First" },
                            { type: "text", text: "Second", cache_control: { type: "ephemeral" } },
                            {
                                type: "image",
                                source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" },
                                cache_control: { type: "ephemeral" },
                            },
                        ],
                    },
                ],
            });
        }
    });

    it("preserves Claude system and message cache boundaries after multimodal assembly", async () => {
        const image = { type: "image" as const, base64: "data:image/png;base64,aW1hZ2U=" };
        const { calls } = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929" },
                providers: { claude1HourCaching: false },
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "system", content: "Stable instructions", cachePoint: true },
                    { role: "system", content: "Changing instructions" },
                    { role: "user", content: "Describe this", multimodals: [image], cachePoint: true },
                    { role: "user", content: "Extra note" },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toMatchObject({
            system: [
                { type: "text", text: "Stable instructions", cache_control: { type: "ephemeral" } },
                { type: "text", text: "Changing instructions" },
            ],
            messages: [
                {
                    role: "user",
                    content: [
                        { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" } },
                        { type: "text", text: "Describe this", cache_control: { type: "ephemeral" } },
                        { type: "text", text: "Extra note" },
                    ],
                },
            ],
        });
    });

    it("Anthropic, buffered: sends a system-only prompt as one trimmed user turn preserving cache boundaries", async () => {
        const recorded = await run({
            settings: {
                preset: { aiModel: "claude-sonnet-4-5-20250929" },
                providers: { claude1HourCaching: true },
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "system", content: " \nBe brief.", cachePoint: true },
                    { role: "system", content: "Answer in plain English.\t \n" },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "claude says" }] }),
        });
        expect(recorded.calls).toHaveLength(1);
        const body = recorded.calls[0].body as Record<string, unknown>;
        expect(body.messages).toEqual([
            {
                role: "user",
                content: [
                    { type: "text", text: "Be brief.", cache_control: { type: "ephemeral", ttl: "1h" } },
                    { type: "text", text: "Answer in plain English." },
                ],
            },
        ]);
        expect(body).not.toHaveProperty("system");
    });

    it("Anthropic, reverse proxy: retains images, image-only turns, cache markers, and remembered tool blocks", async () => {
        const recorded = await run({
            settings: {
                preset: {
                    aiModel: "reverse_proxy",
                    customAPIFormat: LLMFormat.Anthropic,
                    forceReplaceUrl: "https://mock.test/v1/messages",
                },
            },
            tools: [ROLL_DICE],
            known: {
                call1: {
                    call: { id: "tool-1", name: "rollDice", arg: { sides: 6 } },
                    response: [{ type: "text", text: "4" }],
                },
            },
            arg: {
                ...prompt(),
                formated: [
                    { role: "system", content: "Rules", cachePoint: true },
                    {
                        role: "user",
                        content: "Describe this image.",
                        multimodals: [{ type: "image", base64: "data:image/png;base64,aW1hZ2U=" }],
                        cachePoint: true,
                    },
                    { role: "user", content: "Mention the colors." },
                    { role: "assistant", content: "<tool_call>call1</tool_call>I see blue shapes." },
                    {
                        role: "user",
                        content: "",
                        multimodals: [{ type: "image", base64: "data:image/png;base64,aW1hZ2U=" }],
                        cachePoint: true,
                    },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "claude says" }] }),
        });
        expect(recorded.calls).toHaveLength(1);
        const body = recorded.calls[0].body as Record<string, unknown>;
        expect(body.system).toEqual([{ type: "text", text: "Rules", cache_control: { type: "ephemeral" } }]);
        expect(body.messages).toEqual([
            {
                role: "user",
                content: [
                    { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" } },
                    { type: "text", text: "Describe this image.", cache_control: { type: "ephemeral" } },
                    { type: "text", text: "Mention the colors." },
                ],
            },
            {
                role: "assistant",
                content: [{ type: "tool_use", id: "tool-1", name: "rollDice", input: { sides: 6 } }],
            },
            {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "tool-1", content: [{ type: "text", text: "4" }] }],
            },
            { role: "assistant", content: [{ type: "text", text: "I see blue shapes." }] },
            {
                role: "user",
                content: [
                    {
                        type: "image",
                        source: { type: "base64", media_type: "image/png", data: "aW1hZ2U=" },
                        cache_control: { type: "ephemeral" },
                    },
                ],
            },
        ]);
    });

    it.each([
        {
            behavior: "explicitly disables thinking when off on Claude 5 Opus and keeps sampling",
            model: "claude-opus-5",
            thinkingType: "off",
            thinking: { type: "disabled" },
            outputConfig: undefined,
            keepsSampling: true,
        },
        {
            behavior: "uses adaptive thinking and omits sampling on an adaptive-only model",
            model: "claude-opus-4-8",
            thinkingType: "budget",
            thinking: { type: "adaptive", display: "summarized" },
            outputConfig: { effort: "medium" },
            keepsSampling: false,
        },
        {
            behavior: "preserves the token budget and omits sampling on a model supporting both modes",
            model: "claude-opus-4-6",
            thinkingType: "budget",
            thinking: { type: "enabled", budget_tokens: 4096, display: "summarized" },
            outputConfig: undefined,
            keepsSampling: false,
        },
        {
            behavior: "omits thinking when off on a model without default thinking and keeps sampling",
            model: "claude-opus-4-6",
            thinkingType: "off",
            thinking: undefined,
            outputConfig: undefined,
            keepsSampling: true,
        },
    ])("Anthropic thinking: $behavior", async ({ model, thinkingType, thinking, outputConfig, keepsSampling }) => {
        const recorded = await run({
            settings: {
                preset: {
                    aiModel: model,
                    thinkingType,
                    thinkingTokens: 4096,
                    adaptiveThinkingEffort: "medium",
                    top_k: 7,
                    top_p: 0.9,
                },
                providers: {
                    applyAdditionalParamsToAll: true,
                    additionalParams: [
                        ["temperature", "0.4"],
                        ["top_p", "0.5"],
                        ["top_k", "9"],
                    ],
                },
            },
            arg: prompt(),
            upstream: () => json({ content: [{ type: "text", text: "claude says" }] }),
        });
        expect(recorded.result).toEqual({ type: "success", result: "claude says" });
        expect(recorded.calls).toHaveLength(1);
        const body = recorded.calls[0].body as Record<string, unknown>;
        expect(body.model).toBe(model);
        expect(body.max_tokens).toBe(300);
        if (thinking === undefined) {
            expect(body).not.toHaveProperty("thinking");
        } else {
            expect(body.thinking).toEqual(thinking);
        }
        if (outputConfig === undefined) {
            expect(body).not.toHaveProperty("output_config");
        } else {
            expect(body.output_config).toEqual(outputConfig);
        }
        if (keepsSampling) {
            expect(body.temperature).toBe(0.4);
            expect(body.top_p).toBe(0.5);
            expect(body.top_k).toBe(9);
        } else {
            expect(body).not.toHaveProperty("temperature");
            expect(body).not.toHaveProperty("top_p");
            expect(body).not.toHaveProperty("top_k");
        }
    });

    it("omits thinking sampling defaults on Bedrock while allowing explicit reverse-proxy overrides", async () => {
        const bedrock = await run({
            settings: {
                preset: { aiModel: "anthropic.claude-opus-4-6-v1", thinkingType: "budget", thinkingTokens: 2048 },
                providers: {
                    applyAdditionalParamsToAll: true,
                    additionalParams: [["temperature", "0.5"]],
                },
                secrets: { claudeAPIKey: SECRETS.bedrock },
            },
            arg: { ...prompt(), useStreaming: false },
            upstream: () => json({ content: [{ type: "text", text: "bedrock" }] }),
        });
        const bedrockBody = bedrock.calls[0].body as Record<string, unknown>;
        expect(bedrockBody.thinking).toEqual({ type: "enabled", budget_tokens: 2048, display: "summarized" });
        expect(bedrockBody).not.toHaveProperty("temperature");
        expect(bedrockBody).not.toHaveProperty("top_p");
        expect(bedrockBody).not.toHaveProperty("top_k");

        const proxy = await run({
            settings: {
                preset: {
                    aiModel: "reverse_proxy",
                    customAPIFormat: LLMFormat.Anthropic,
                    forceReplaceUrl: "https://mock.test/v1/messages",
                    thinkingType: "budget",
                    thinkingTokens: 2048,
                },
                providers: {
                    additionalParams: [
                        ["thinking.type", "enabled"],
                        ["thinking.budget_tokens", "2048"],
                        ["temperature", "0.5"],
                    ],
                },
            },
            arg: prompt(),
            upstream: () => json({ content: [{ type: "text", text: "proxy" }] }),
        });
        const proxyBody = proxy.calls[0].body as Record<string, unknown>;
        expect(proxyBody.thinking).toEqual({ type: "enabled", budget_tokens: 2048, display: "summarized" });
        expect(proxyBody.temperature).toBe(0.5);
        expect(proxyBody).not.toHaveProperty("top_p");
        expect(proxyBody).not.toHaveProperty("top_k");
    });

    it("Anthropic, streaming: the cumulative chunks, and a provider error that stays answer text", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" }, providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: () =>
                sse([
                    { type: "message_start", message: {} },
                    { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } },
                    { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } },
                    { type: "error", error: { type: "api_error", message: "mid-stream trouble" } },
                    { type: "message_stop" },
                ]),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: "https://api.anthropic.com/v1/messages",
                    headers: {
                        "x-api-key": SECRETS.claudeAPIKey,
                        "anthropic-version": "2023-06-01",
                        accept: "application/json",
                    },
                    body: {
                        model: "claude-sonnet-4-5-20250929",
                        messages: ANTHROPIC_MESSAGES,
                        system: [{ type: "text", text: "Be brief." }],
                        max_tokens: 300,
                        stream: true,
                        temperature: 0.7,
                        top_k: 0,
                        top_p: 1,
                    },
                },
            ],
            result: { type: "streaming" },
            // One chunk (the canned body arrives in one read): the text, and the error appended to it as text.
            chunks: [{ "0": "HelloError:mid-stream trouble" }],
            logs: ["https://api.anthropic.com/v1/messages"],
        });
    });

    it.each([
        { setting: "streaming", providers: { useStreaming: true } },
        { setting: "batching", providers: { claudeBatching: true } },
    ])(
        "Anthropic tools with $setting enabled: buffers both Messages requests and executes the tool",
        async ({ providers }) => {
            const toolUse = { type: "tool_use", id: "tool-1", name: "rollDice", input: { sides: 6 } };
            let requests = 0;
            const recorded = await run({
                settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" }, providers },
                arg: { ...prompt(), useStreaming: true },
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                upstream: () =>
                    json({ content: ++requests === 1 ? [toolUse] : [{ type: "text", text: "rolled a 4" }] }),
            });

            expect(recorded.calls[0].url).toBe("https://api.anthropic.com/v1/messages");
            expect(recorded.calls[0]).toMatchObject({
                method: "POST",
                body: {
                    stream: false,
                    tools: [{ name: "rollDice", description: "roll", input_schema: ROLL_DICE.inputSchema }],
                },
            });
            expect(recorded.calls).toHaveLength(2);
            expect(recorded.calls[1]).toMatchObject({
                method: "POST",
                url: "https://api.anthropic.com/v1/messages",
                body: {
                    stream: false,
                    messages: [
                        ...ANTHROPIC_MESSAGES,
                        { role: "assistant", content: [toolUse] },
                        {
                            role: "user",
                            content: [
                                { type: "tool_result", tool_use_id: "tool-1", content: [{ type: "text", text: "4" }] },
                            ],
                        },
                    ],
                },
            });
            expect(recorded.toolCalls).toEqual([{ name: "rollDice", args: { sides: 6 } }]);
            expect(recorded.result).toEqual({ type: "success", result: "rolled a 4" });
            expect(recorded.chunks).toEqual([]);
        },
    );

    it("Bedrock: the Signature V4 headers with a frozen clock", async () => {
        const recorded = await run({
            settings: {
                preset: { aiModel: "anthropic.claude-opus-4-6-v1" },
                secrets: { claudeAPIKey: SECRETS.bedrock },
            },
            arg: { ...prompt(), useStreaming: false },
            upstream: () => json({ content: [{ type: "text", text: "from bedrock" }] }),
        });
        const url = "https://bedrock-runtime.us-east-1.amazonaws.com/model/global.anthropic.claude-opus-4-6-v1/invoke";
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    // The region from the credential's third field; the model id gets the `global.` prefix.
                    url,
                    headers: {
                        host: "bedrock-runtime.us-east-1.amazonaws.com",
                        accept: "application/json",
                        "x-amz-date": "20261001T120000Z",
                        "x-amz-content-sha256": "3a379420008631e455aa387458a296fbae98a7bfef297e76add75eeb061b100f",
                        authorization:
                            "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261001/us-east-1/bedrock/aws4_request, SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date, Signature=1402f271f6d1466d983ac11a6b30a74bba2d08006a315823b0a8a07ae03de3f7",
                    },
                    // No `model` and no `stream` in the body; the Bedrock API version instead.
                    body: {
                        messages: ANTHROPIC_MESSAGES,
                        system: [{ type: "text", text: "Be brief." }],
                        max_tokens: 300,
                        temperature: 0.7,
                        top_k: 0,
                        top_p: 1,
                        anthropic_version: "bedrock-2023-05-31",
                    },
                },
            ],
            result: { type: "success", result: "from bedrock" },
            logs: [url],
        });
    });

    it.each([
        { name: "direct Claude Messages", aiModel: "claude-sonnet-4-5-20250929", secrets: undefined },
        { name: "Bedrock", aiModel: "anthropic.claude-opus-4-6-v1", secrets: { claudeAPIKey: SECRETS.bedrock } },
    ])("extracts JSON using arg.extractJson rather than db.jsonSchema on $name", async ({ aiModel, secrets }) => {
        const recorded = await run({
            settings: {
                preset: {
                    aiModel,
                    jsonSchemaEnabled: true,
                    jsonSchema: '{"type":"object","properties":{"other":{"type":"string"}}}',
                },
                ...(secrets ? { secrets } : {}),
            },
            arg: { ...prompt(), useStreaming: false, extractJson: "answer" },
            upstream: () => json({ content: [{ type: "text", text: '{"answer":"ok"}' }] }),
        });
        expect(recorded.result).toEqual({ type: "success", result: "ok" });
    });

    it.each([
        ["gemini-flash-latest", "low"],
        ["gemini-3.6-flash", "low"],
        ["gemini-3.5-flash", "low"],
        ["gemini-3.6-flash-vertex", "low"],
        ["gemini-3.5-flash-lite", "minimal"],
    ])("sends the saved minimal effort for %s as %s", async (aiModel, level) => {
        const { calls } = await run({
            settings: {
                preset: { aiModel, reasonEffort: -1 },
                secrets: { vertexClientEmail: "svc@example.test", vertexPrivateKey: "mock" },
            },
            arg: { ...prompt(), useStreaming: false },
            upstream: geminiAnswer,
        });
        expect(calls[0].body).toHaveProperty("generation_config.thinkingConfig.thinkingLevel", level);
    });

    it("Google, buffered: the key in the query, a thought signature, an inline image, audio, and the answer", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash", top_k: 7 }, providers: { saveSignatures: true } },
            arg: { ...prompt(), useStreaming: false },
            upstream: () =>
                json({
                    candidates: [
                        {
                            content: {
                                parts: [
                                    { text: "Here is a picture." },
                                    { inlineData: { mimeType: "image/png", data: "AAAA" } },
                                    { inlineData: { mimeType: "audio/wav", data: "BBBB" } },
                                ],
                            },
                        },
                    ],
                    usageMetadata: { totalTokenCount: 10 },
                }),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: GOOGLE_URL,
                    headers: {},
                    body: { ...GOOGLE_BODY, generation_config: { ...GOOGLE_GENERATION, topK: 7 } },
                },
            ],
            // The image is inlined by its id; the audio is an asset the result does not name.
            result: { type: "success", result: "Here is a picture.\n\n{{inlayeddata::id-1}}" },
            logs: [GOOGLE_URL],
            // No signature: the answer carried none (`saveSignatures` alone writes nothing).
            inlays: [
                { kind: "image", id: "id-1", mimeType: "image/png", data: "AAAA" },
                // The audio id is the third generated one: the adapter draws an id for every inline part first.
                { kind: "audio", id: "id-3", name: "gemini-audio", ext: "wav", data: "data:audio/wav;base64,BBBB" },
            ],
        });
    });

    it("sends a video inlay only to the Gemini model with video input", async () => {
        const arg: RequestArgs = {
            ...prompt(),
            formated: [
                {
                    role: "user",
                    content: "Describe the clip",
                    multimodals: [{ type: "video", base64: "data:video/mp4;base64,AAAA" }],
                },
            ],
        };
        const image = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash-image" } },
            arg,
            upstream: geminiAnswer,
        });
        const video = await run({ settings: { preset: { aiModel: "gemini-2.5-flash" } }, arg, upstream: geminiAnswer });
        const text = { text: "Describe the clip" };
        expect(image.calls).toHaveLength(1);
        expect(image.calls[0].body).toHaveProperty("contents", [{ role: "user", parts: [text] }]);
        expect(video.calls).toHaveLength(1);
        expect(video.calls[0].body).toHaveProperty("contents", [
            { role: "user", parts: [text, { inlineData: { mimeType: "video/mp4", data: "AAAA" } }] },
        ]);
    });

    it("replays only the stored Gemini signature from the requested model", async () => {
        const model = "gemini-2.5-flash";
        const signature = (source: string, content: string): MultiModal => ({
            type: "signature",
            base64: JSON.stringify({
                source,
                sourceFormat: LLMFormat.GoogleCloud,
                signatures: [{ type: "text", content }],
            } satisfies InlaySignature),
        });
        const { calls } = await run({
            settings: { preset: { aiModel: model }, providers: { saveSignatures: true } },
            arg: {
                ...prompt(),
                formated: [
                    { role: "user", content: "Start" },
                    {
                        role: "assistant",
                        content: "Earlier answer",
                        multimodals: [signature("gemini-2.5-pro", "other-token"), signature(model, "matching-token")],
                    },
                    { role: "user", content: "Continue" },
                ],
            },
            upstream: geminiAnswer,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty("contents", [
            { role: "user", parts: [{ text: "Start" }] },
            {
                role: "model",
                parts: [{ text: "Earlier answer" }, { thought: true, thoughtSignature: "matching-token" }],
            },
            { role: "user", parts: [{ text: "Continue" }] },
        ]);
    });

    it("uses generateContent with text and image modalities when Gemini Flash Image is asked to stream", async () => {
        const { calls } = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash-image" }, providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: geminiAnswer,
        });
        expect(calls).toHaveLength(1);
        expect(new URL(calls[0].url).pathname).toBe("/v1beta/models/gemini-2.5-flash-image:generateContent");
        expect(calls[0].body).toMatchObject({ generation_config: { responseModalities: ["TEXT", "IMAGE"] } });
    });

    it("keeps both images in order when consecutive Gemini user turns merge", async () => {
        const { calls } = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: {
                ...prompt(),
                formated: [
                    {
                        role: "user",
                        content: "First",
                        multimodals: [{ type: "image", base64: "data:image/png;base64,AAAA" }],
                    },
                    {
                        role: "user",
                        content: "Second",
                        multimodals: [{ type: "image", base64: "data:image/png;base64,BBBB" }],
                    },
                ],
            },
            upstream: geminiAnswer,
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty("contents", [
            {
                role: "user",
                parts: [
                    { text: "First\nSecond" },
                    { inlineData: { mimeType: "image/png", data: "AAAA" } },
                    { inlineData: { mimeType: "image/png", data: "BBBB" } },
                ],
            },
        ]);
    });

    it("Google, streaming: the cumulative chunks, and a preview", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" }, providers: { useStreaming: true } },
            arg: { ...prompt(), useStreaming: true },
            upstream: () =>
                sse([
                    { candidates: [{ content: { parts: [{ text: "Hel" }] } }] },
                    { candidates: [{ content: { parts: [{ text: "lo" }] } }] },
                ]),
        });
        const streamUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?key=${SECRETS.google}&alt=sse`;
        expect(recorded).toEqual({
            ...QUIET,
            calls: [{ method: "POST", url: streamUrl, headers: {}, body: GOOGLE_BODY }],
            result: { type: "streaming" },
            // One chunk with the whole text: the canned body arrives in one read.
            chunks: [{ "0": "Hello" }],
            logs: [streamUrl],
        });

        const preview = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: { ...prompt(), previewBody: true },
            upstream: () => chat("never"),
        });
        // No upstream call and no log for a preview.
        expect(preview).toEqual({
            ...QUIET,
            calls: [],
            result: {
                type: "success",
                result: JSON.stringify({
                    url: GOOGLE_URL,
                    body: GOOGLE_BODY,
                    headers: { "Content-Type": "application/json" },
                }),
            },
            logs: [],
        });
    });

    it("Vertex: the bearer token (the server's cache stands in for the client's stored token) and the regional endpoint", async () => {
        const recorded = await run({
            settings: {
                preset: { aiModel: "gemini-2.5-flash-vertex" },
                providers: { vertexRegion: "us-central1" },
                secrets: {
                    vertexClientEmail: "svc@proj.iam.gserviceaccount.com",
                    vertexPrivateKey: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
                },
            },
            arg: { ...prompt(), useStreaming: false },
            upstream: () => json({ candidates: [{ content: { parts: [{ text: "vertex says" }] } }] }),
        });
        const url =
            "https://us-central1-aiplatform.googleapis.com/v1/projects/proj-1/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent";
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url,
                    // The token from the context's cache, no key in the query.
                    headers: { authorization: `Bearer ${SECRETS.vertexToken}` },
                    body: GOOGLE_BODY,
                },
            ],
            result: { type: "success", result: "vertex says" },
            logs: [url],
        });
    });

    it("Google: reconstructs a remembered function call with its parsed result in a user turn", async () => {
        const earlier: ToolCallRecord = {
            call: { id: "earlier", name: "rollDice", arg: { sides: 6 } },
            response: [{ type: "text", text: "4" }],
        };
        const recorded = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: {
                ...prompt(),
                useStreaming: false,
                formated: [
                    { role: "user", content: "roll" },
                    { role: "assistant", content: "<tool_call>earlierrollDice</tool_call>" },
                    { role: "user", content: "continue" },
                ],
            },
            tools: [ROLL_DICE],
            known: { earlierrollDice: earlier },
            upstream: () => json({ candidates: [{ content: { parts: [{ text: "done" }] } }] }),
        });
        expect(recorded.calls).toHaveLength(1);
        const { contents } = recorded.calls[0].body as { contents: unknown[] };
        expect(contents.slice(1, -1)).toStrictEqual([
            {
                role: "model",
                parts: [{ functionCall: { name: "rollDice", args: { sides: 6 } } }],
            },
            {
                role: "user",
                parts: [{ functionResponse: { name: "rollDice", response: { data: 4 } } }],
            },
        ]);
    });

    it("Google: a tool round trip with a remembered record", async () => {
        const recorded = await run({
            settings: { preset: { aiModel: "gemini-2.5-flash" } },
            arg: { ...prompt(), useStreaming: false, rememberToolUsage: true },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: (call) =>
                JSON.stringify(call.body).includes("functionResponse")
                    ? json({ candidates: [{ content: { parts: [{ text: "rolled a 4" }] } }] })
                    : json({
                          candidates: [
                              {
                                  content: {
                                      parts: [{ functionCall: { id: "fc-1", name: "rollDice", args: { sides: 6 } } }],
                                  },
                              },
                          ],
                      }),
        });
        const tools = {
            functionDeclarations: [
                {
                    name: "rollDice",
                    description: "roll",
                    parameters: { type: "object", properties: { sides: { type: "number" } } },
                },
            ],
        };
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                { method: "POST", url: GOOGLE_URL, headers: {}, body: { ...GOOGLE_BODY, tools } },
                {
                    method: "POST",
                    url: GOOGLE_URL,
                    headers: {},
                    body: {
                        ...GOOGLE_BODY,
                        // The continuation keeps the model's call and returns the parsed number
                        // in a user turn with the provider's call ID.
                        contents: [
                            ...GOOGLE_CONTENTS,
                            {
                                role: "model",
                                parts: [{ functionCall: { id: "fc-1", name: "rollDice", args: { sides: 6 } } }],
                            },
                            {
                                role: "user",
                                parts: [{ functionResponse: { id: "fc-1", name: "rollDice", response: { data: 4 } } }],
                            },
                        ],
                        tools,
                    },
                },
            ],
            result: { type: "success", result: "\n\n<tool_call>fc-1rollDice</tool_call>\n\n\n\nrolled a 4" },
            logs: [GOOGLE_URL, GOOGLE_URL],
            toolCalls: [{ name: "rollDice", args: { sides: 6 } }],
            // The Google adapter remembers the arguments as the provider sent them: an object.
            records: [
                { call: { id: "fc-1", name: "rollDice", arg: { sides: 6 } }, response: [{ type: "text", text: "4" }] },
            ],
        });
    });

    it("NanoGPT Messages: the one Messages endpoint (the subscription flag has none), the NanoGPT key, request model, and provider, and no batch", async () => {
        const answer = json({ content: [{ type: "text", text: "nano says" }] });
        const runs = [
            // `claudeBatching` would post to `<url>/batches`, which NanoGPT does not have.
            await nanogpt(LLMFormat.NanoGPTMessages, { claudeBatching: true }, answer),
            await nanogpt(LLMFormat.NanoGPTMessages, { nanogptProvider: "prov-a" }, answer),
            await nanogpt(
                LLMFormat.NanoGPTMessages,
                { nanogptProvider: "prov-a", nanogptUseSubscriptionEndpoint: true },
                answer,
            ),
        ];
        const headers = { "x-api-key": NANOGPT_KEY, "anthropic-version": "2023-06-01", accept: "application/json" };
        const url = "https://nano-gpt.com/api/v1/messages";
        expect(runs.map(sent)).toEqual([
            [{ url, headers, model: NANOGPT_MODEL }],
            [{ url, headers: { ...headers, "x-provider": "prov-a" }, model: NANOGPT_MODEL }],
            [{ url, headers: { ...headers, "x-provider": "prov-a" }, model: NANOGPT_MODEL }],
        ]);
        for (const recorded of runs) {
            expect(recorded.result).toEqual({ type: "success", result: "nano says" });
        }
        expectNoForeignKeys(runs);
    });

    it("NanoGPT Legacy: the completions endpoint or its subscription twin, the NanoGPT key, request model, and provider", async () => {
        const answer = json({ choices: [{ text: "nano instructed" }] });
        const runs = [
            await nanogpt(LLMFormat.NanoGPTLegacy, {}, answer),
            await nanogpt(LLMFormat.NanoGPTLegacy, { nanogptProvider: "prov-b" }, answer),
            await nanogpt(LLMFormat.NanoGPTLegacy, { nanogptUseSubscriptionEndpoint: true }, answer),
            await nanogpt(
                LLMFormat.NanoGPTLegacy,
                { nanogptProvider: "prov-b", nanogptUseSubscriptionEndpoint: true },
                answer,
            ),
        ];
        const headers = { authorization: `Bearer ${NANOGPT_KEY}` };
        const url = "https://nano-gpt.com/api/v1/completions";
        const subscriptionUrl = "https://nano-gpt.com/api/subscription/v1/completions";
        expect(runs.map(sent)).toEqual([
            [{ url, headers, model: NANOGPT_MODEL }],
            [{ url, headers: { ...headers, "x-provider": "prov-b" }, model: NANOGPT_MODEL }],
            [{ url: subscriptionUrl, headers, model: NANOGPT_MODEL }],
            [{ url: subscriptionUrl, headers: { ...headers, "x-provider": "prov-b" }, model: NANOGPT_MODEL }],
        ]);
        for (const recorded of runs) {
            expect(recorded.result).toEqual({ type: "success", result: "nano instructed" });
        }
        expectNoForeignKeys(runs);
    });

    it("NanoGPT Responses: the one Responses endpoint, also under the subscription flag (NanoGPT has no subscription Responses route)", async () => {
        const answer = json({
            status: "completed",
            output: [{ type: "message", content: [{ type: "output_text", text: "nano responded" }] }],
        });
        const runs = [
            await nanogpt(LLMFormat.NanoGPTResponses, { nanogptProvider: "prov-c" }, answer),
            await nanogpt(
                LLMFormat.NanoGPTResponses,
                { nanogptProvider: "prov-c", nanogptUseSubscriptionEndpoint: true },
                answer,
            ),
        ];
        const headers = { authorization: `Bearer ${NANOGPT_KEY}` };
        const url = "https://nano-gpt.com/api/v1/responses";
        expect(runs.map(sent)).toEqual([
            [{ url, headers: { ...headers, "x-provider": "prov-c" }, model: NANOGPT_MODEL }],
            // The Responses adapter drops the provider under the subscription flag (unchanged).
            [{ url, headers, model: NANOGPT_MODEL }],
        ]);
        for (const recorded of runs) {
            expect(recorded.result).toEqual({ type: "success", result: "nano responded" });
        }
        expectNoForeignKeys(runs);
    });

    it("a request without a selected character: the template and the prompt read no name", async () => {
        const recorded = await run({
            settings: { selectedCharacterName: null, preset: { customAPIFormat: LLMFormat.OpenAILegacyInstruct } },
            arg: { formated: [{ role: "user", content: "translate me" }], bias: {} },
            mode: "translate",
            upstream: () => json({ choices: [{ text: "translated" }] }),
        });
        expect(recorded).toEqual({
            ...QUIET,
            calls: [
                {
                    method: "POST",
                    url: PROVIDER,
                    headers: PROXY_AUTH,
                    body: {
                        model: "gpt-3.5-turbo-instruct",
                        prompt: "\n## User\ntranslate me\n## Response\n",
                        max_tokens: 300,
                        temperature: 0.7,
                        top_p: 1,
                        stop: ["User:", " User:", "user:", " user:"],
                        presence_penalty: 0.7,
                        frequency_penalty: 0.7,
                    },
                },
            ],
            result: { type: "success", result: "translated" },
            logs: [PROVIDER],
        });
    });
});

// ---------------------------------------------------------------------------------------------
// Additional parameter safety follows the request contract rather than the browser oracle.

describe("additional parameter prototype safety", () => {
    it("skips forbidden paths with warnings in an OpenAI-compatible request and preserves ordinary nested fields", async () => {
        const pollutionKeys = ["__risuServerAdditionalProto", "__risuServerAdditionalCtor"];
        const originalDescriptors = pollutionKeys.map((key) => Object.getOwnPropertyDescriptor(Object.prototype, key));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

        try {
            const recorded = await run({
                settings: {
                    providers: {
                        additionalParams: [
                            ["options", 'json::{"keep":"sibling","nested":{"keep":"nested sibling"}}'],
                            [`__proto__.${pollutionKeys[0]}`, "1"],
                            [`constructor.prototype.${pollutionKeys[1]}`, "1"],
                            ["blocked.constructor", "1"],
                            ["blocked.prototype.value", "1"],
                            ["a.b.c", "1"],
                            ["options.nested.value", "2"],
                        ],
                    },
                },
                arg: prompt(),
                upstream: () => chat("ok"),
            });

            expect(pollutionKeys.map((key) => Object.getOwnPropertyDescriptor(Object.prototype, key))).toEqual(
                originalDescriptors,
            );
            expect(warn).toHaveBeenCalledTimes(4);
            expect(recorded.calls).toHaveLength(1);
            const body = recorded.calls[0].body as Record<string, unknown>;
            expect(body).toMatchObject({
                a: { b: { c: 1 } },
                options: { keep: "sibling", nested: { keep: "nested sibling", value: 2 } },
            });
            for (const key of ["__proto__", "constructor", "blocked"]) {
                expect(Object.hasOwn(body, key)).toBe(false);
            }
        } finally {
            pollutionKeys.forEach((key, index) => {
                const descriptor = originalDescriptors[index];
                if (descriptor) Object.defineProperty(Object.prototype, key, descriptor);
                else Reflect.deleteProperty(Object.prototype, key);
            });
            warn.mockRestore();
        }
    });

    it("creates own intermediate objects instead of mutating inherited ones", () => {
        const prototype = { branch: { keep: "prototype sibling" } };
        const body = { existing: Object.create(prototype) as Record<string, unknown> };

        applyAdditionalParameters(body, {}, [["existing.branch.a.b", "1"]]);

        expect(prototype).toEqual({ branch: { keep: "prototype sibling" } });
        expect(Object.hasOwn(body.existing, "branch")).toBe(true);
        expect(body).toMatchObject({ existing: { branch: { a: { b: 1 } } } });
    });
});
