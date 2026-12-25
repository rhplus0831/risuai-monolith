// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import type { RequestArgs, ToolCallRecord, ToolDescriptor } from "../../../shared/llm/request.ts";
import { reformater } from "../llm/request.ts";
import { applyAdditionalParameters } from "../llm/shared.ts";
import {
    type CannedResponse,
    chat,
    createAdapterRuns,
    json,
    prompt,
    PROVIDER,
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

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("the server provider adapters", () => {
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
            // All five events arrive in one read. The completion keeps the reasoning summary.
            chunks: [{ "0": thoughtful }],
            // The transport's pre-fetch entry only (no "Streaming" placeholder).
            logs: [RESPONSES_URL],
        });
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
// What the text before a tool call belongs to. `llmProviderAdapters.providers.test.ts` has the cases of Claude.

describe.each(
    [
        {
            format: "Chat Completions",
            preset: {},
            round: (useStreaming: boolean, text: string, called: boolean) => {
                const call = { index: 0, id: "one", type: "function", function: { name: "rollDice", arguments: "{}" } };
                const message = { content: text, ...(called ? { tool_calls: [call] } : {}) };
                return useStreaming
                    ? sse([{ choices: [{ index: 0, delta: message }] }, "[DONE]"])
                    : chat(text, message);
            },
        },
        {
            format: "Google",
            preset: { aiModel: "gemini-2.5-flash" },
            round: (useStreaming: boolean, text: string, called: boolean) => {
                const parts = [{ text }, ...(called ? [{ functionCall: { name: "rollDice", args: {} } }] : [])];
                const data = { candidates: [{ content: { parts } }] };
                return useStreaming ? sse([data]) : json(data);
            },
        },
        {
            format: "Responses",
            preset: { customAPIFormat: LLMFormat.OpenAIResponseAPI },
            round: (useStreaming: boolean, text: string, called: boolean) => {
                const call = { type: "function_call", call_id: "one", name: "rollDice", arguments: "{}" };
                const message = { type: "message", content: [{ type: "output_text", text }] };
                const response = { status: "completed", output: [message, ...(called ? [call] : [])] };
                return useStreaming ? sse([{ type: "response.completed", response }]) : json(response);
            },
        },
    ].flatMap((row) => [
        { ...row, mode: "buffered", useStreaming: false },
        { ...row, mode: "streamed", useStreaming: true },
    ]),
)("$format, $mode: a tool round", ({ format, preset, round, useStreaming }) => {
    /** One request with a tool, answered in turn, and the text it ends with. */
    const ask = async (answers: CannedResponse[], arg: Partial<RequestArgs> = {}) => {
        let requests = 0;
        const recorded = await run({
            settings: { preset, providers: { useStreaming } },
            arg: { ...prompt(), useStreaming, ...arg },
            tools: [ROLL_DICE],
            toolAnswer: [{ type: "text", text: "4" }],
            upstream: () => answers[requests++],
        });
        expect(recorded.toolCalls).toHaveLength(answers.length - 1);
        const last = (useStreaming ? recorded.chunks.at(-1) : recorded.result) as Record<string, unknown>;
        return { ...recorded, text: last[useStreaming ? "0" : "result"] };
    };
    const announced = round(useStreaming, "Let me roll.", true);
    const down = json({ error: { message: "Internal error" } }, 500);

    it("adds its text to an answer that a person reads", async () => {
        const { text } = await ask([announced, round(useStreaming, "You rolled a 4.", false)], {
            rememberToolUsage: false,
        });
        expect(text).toMatch(/^Let me roll\.\s+You rolled a 4\.$/);
    });

    it("leaves a person its text when the request after it fails", async () => {
        const { result, text, alerts } = await ask([announced, down], { rememberToolUsage: false });
        if (format === "Responses" && !useStreaming) {
            // The one path that reports the failure alone.
            expect(result).toMatchObject({ type: "fail", noRetry: true });
            return;
        }
        expect(text).toMatch(/^Let me roll\.\s*$/);
        expect(alerts).toEqual(["Failed to fetch model response after tool execution"]);
    });

    it("gives any other request the last answer alone", async () => {
        const answer = '{"mood":"happy"}';
        expect((await ask([announced, round(useStreaming, answer, false)])).text).toBe(answer);
        expect((await ask([announced, announced, round(useStreaming, answer, false)])).text).toBe(answer);
        // Its text does not stand in for an empty answer either.
        expect((await ask([announced, round(useStreaming, "", false)])).text).not.toContain("Let me roll.");
    });

    it("fails any other request when the one after it fails", async () => {
        const asked = ask([announced, down]);
        if (useStreaming) {
            await expect(asked).rejects.toThrow("Internal error");
            return;
        }
        const { result, alerts } = await asked;
        // `noRetry`: the outer loop must not run the tool again.
        expect(result).toMatchObject({
            type: "fail",
            result: expect.stringContaining("Internal error"),
            noRetry: true,
        });
        expect(alerts).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------
// The end reasons are the providers' documented values, not captures of the browser adapters.

describe("an answer cut off at a token limit", () => {
    const TEXT = "Half a sen";
    const choice = (finish_reason: unknown) => ({ choices: [{ message: { content: TEXT }, finish_reason }] });
    const textChoice = (finish_reason: unknown) => ({ choices: [{ text: TEXT, finish_reason }] });
    const claude = (stop_reason: unknown) => ({ content: [{ type: "text", text: TEXT }], stop_reason });
    const gemini = (finishReason: unknown) => ({
        candidates: [{ content: { parts: [{ text: TEXT }] }, finishReason }],
    });
    const ollama = { ollamaURL: "http://ollama.test", ollamaModel: "llama" };
    const formats = [
        { format: "Chat Completions", preset: {}, cut: ["length"], answer: choice },
        {
            format: "Mistral",
            preset: { aiModel: "mistral-small-latest" },
            cut: ["length", "model_length"],
            answer: choice,
        },
        {
            format: "legacy completions",
            preset: { customAPIFormat: LLMFormat.OpenAILegacyInstruct },
            cut: ["length"],
            answer: textChoice,
        },
        { format: "Ooba", preset: { customAPIFormat: LLMFormat.Ooba }, cut: ["length"], answer: textChoice },
        {
            format: "Kobold",
            preset: { customAPIFormat: LLMFormat.Kobold },
            cut: ["length"],
            answer: (finish_reason: unknown) => ({ results: [{ text: TEXT, finish_reason }] }),
        },
        {
            format: "Anthropic",
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            cut: ["max_tokens", "model_context_window_exceeded"],
            answer: claude,
        },
        {
            format: "Bedrock",
            preset: { aiModel: "anthropic.claude-opus-4-6-v1" },
            secrets: { claudeAPIKey: SECRETS.bedrock },
            cut: ["max_tokens", "model_context_window_exceeded"],
            answer: claude,
        },
        { format: "Google", preset: { aiModel: "gemini-2.5-flash" }, cut: ["MAX_TOKENS"], answer: gemini },
        {
            format: "Google, an answer in several parts",
            preset: { aiModel: "gemini-2.5-flash" },
            cut: ["MAX_TOKENS"],
            answer: (reason: unknown) => [{ candidates: [{ content: { parts: [] } }] }, gemini(reason)],
        },
        {
            format: "Ollama",
            preset: { aiModel: "ollama-hosted", ...ollama },
            cut: ["length"],
            answer: (done_reason: unknown) => ({ message: { content: TEXT }, done: true, done_reason }),
        },
        {
            format: "Cohere",
            preset: { aiModel: "cohere-command-r" },
            cut: ["MAX_TOKENS", "ERROR_LIMIT"],
            answer: (finish_reason: unknown) => ({ text: TEXT, finish_reason }),
        },
    ];

    it.each(formats)("$format names the limit as the end reason", async ({ preset, secrets, cut, answer }) => {
        for (const reason of cut) {
            const { result } = await run({
                settings: { preset, secrets },
                arg: prompt(),
                upstream: () => json(answer(reason)),
            });
            expect(result, reason).toMatchObject({ type: "success", result: TEXT, endReason: "length" });
        }
    });

    it.each(formats)("$format counts every other end as complete", async ({ preset, secrets, answer }) => {
        // Compatible servers leave the field out, or fill it with words and values of their own.
        const ends = [undefined, null, "", "stop", "STOP", "end_turn", "COMPLETE", "eos", "content_filter", 0, {}];
        for (const reason of ends) {
            const { result } = await run({
                settings: { preset, secrets },
                arg: prompt(),
                upstream: () => json(answer(reason)),
            });
            expect(result, String(reason)).toMatchObject({ type: "success", result: TEXT });
            expect(result, String(reason)).not.toHaveProperty("endReason");
        }
    });

    // KoboldCpp names the limit for every end but the model's end token, so after a stop string too, and its first
    // versions for every answer. Each version names itself in `model`, and only later ones count.
    it.each([
        { format: "Chat Completions", preset: {}, answer: choice("length") },
        {
            format: "legacy completions",
            preset: { customAPIFormat: LLMFormat.OpenAILegacyInstruct },
            answer: textChoice("length"),
        },
        { format: "Ooba", preset: { customAPIFormat: LLMFormat.Ooba }, answer: textChoice("length") },
        { format: "Anthropic", preset: { aiModel: "claude-sonnet-4-5-20250929" }, answer: claude("max_tokens") },
        {
            format: "Ollama",
            preset: { aiModel: "ollama-hosted", ...ollama },
            answer: { message: { content: TEXT }, done: true, done_reason: "length" },
        },
    ])("$format believes the limit of KoboldCpp only when its count reached it", async ({ format, preset, answer }) => {
        const reply = async (count?: number, model = "koboldcpp/mythomax") => {
            const counts: Record<string, object> = {
                Anthropic: { usage: { input_tokens: 812, output_tokens: count } },
                Ollama: { prompt_eval_count: 812, eval_count: count },
            };
            const usage = counts[format] ?? { usage: { prompt_tokens: 812, completion_tokens: count } };
            const { result } = await run({
                settings: { preset: { maxResponse: 500, ...preset } },
                arg: prompt(),
                upstream: () => json({ model, ...answer, ...(count === undefined ? {} : usage) }),
            });
            expect(result).toMatchObject({ type: "success", result: TEXT });
            return result;
        };
        for (const count of [undefined, 0, 9, 499]) {
            expect(await reply(count), String(count)).not.toHaveProperty("endReason");
        }
        expect(await reply(500)).toHaveProperty("endReason", "length");
        // Another server may count with another tokenizer than the model's.
        expect(await reply(9, "mythomax")).toHaveProperty("endReason", "length");
    });

    it.each([
        {
            format: "Chat Completions",
            preset: {},
            limit: "length",
            answer: choice,
            call: { type: "function", id: "one", function: { name: "rollDice", arguments: "{}" } },
            withCall: (call: object, finish_reason: string) => ({
                choices: [{ message: { content: null, tool_calls: [call] }, finish_reason }],
            }),
        },
        {
            format: "Anthropic",
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            limit: "max_tokens",
            answer: claude,
            call: { type: "tool_use", id: "one", name: "rollDice", input: {} },
            withCall: (call: object, stop_reason: string) => ({ content: [call], stop_reason }),
        },
        {
            format: "Google",
            preset: { aiModel: "gemini-2.5-flash" },
            limit: "MAX_TOKENS",
            answer: gemini,
            call: { functionCall: { name: "rollDice", args: {} } },
            withCall: (call: object, finishReason: string) => ({
                candidates: [{ content: { parts: [call] }, finishReason }],
            }),
        },
    ])("$format takes the end reason of the round after a tool call", async (row) => {
        const reply = async (first: string, second: string, arg: Partial<RequestArgs>) => {
            let round = 0;
            const { result } = await run({
                settings: { preset: row.preset },
                arg: { ...prompt(), ...arg },
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                upstream: () => json(++round === 1 ? row.withCall(row.call, first) : row.answer(second)),
            });
            expect(round).toBe(2);
            return result;
        };
        // With the text of the tool round in the answer, and without it.
        for (const arg of [{ rememberToolUsage: false }, {}]) {
            expect(await reply("stop", row.limit, arg)).toMatchObject({ type: "success", endReason: "length" });
            expect(await reply(row.limit, "stop", arg)).not.toHaveProperty("endReason");
        }
    });

    it("Ollama names the limit on the last snapshot of a stream", async () => {
        const chunks = async (done_reason: string, counted = {}) => {
            const lines = [
                { message: { content: "Half a " }, done: false },
                { message: { content: "sen" }, done: true, done_reason, ...counted },
            ];
            const recorded = await run({
                settings: {
                    preset: { aiModel: "ollama-hosted", maxResponse: 500, ...ollama },
                    providers: { useStreaming: true },
                },
                arg: { ...prompt(), useStreaming: true },
                upstream: () => ({ status: 200, body: lines.map((line) => JSON.stringify(line) + "\n").join("") }),
            });
            return recorded.chunks;
        };
        expect(await chunks("length")).toEqual([{ "0": "Half a " }, { "0": TEXT, __endReason: "length" }]);
        expect(await chunks("stop")).toEqual([{ "0": "Half a " }, { "0": TEXT }]);
        const kobold = (eval_count: number) => chunks("length", { model: "koboldcpp/mythomax", eval_count });
        expect(await kobold(9)).toEqual([{ "0": "Half a " }, { "0": TEXT }]);
        expect(await kobold(500)).toEqual([{ "0": "Half a " }, { "0": TEXT, __endReason: "length" }]);
    });

    it("Anthropic names the limit on a batch answer", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const chunks = async (reason: string) => {
            const pending = run({
                settings: {
                    preset: { aiModel: "claude-sonnet-4-5-20250929" },
                    providers: { claudeBatching: true },
                },
                arg: { ...prompt(), useStreaming: true },
                upstream: ({ url }) => {
                    if (url.endsWith("/batches")) return json({ id: "batch" });
                    if (url.endsWith("/batch")) return json({ processing_status: "ended" });
                    return json({ result: { type: "succeeded", message: claude(reason) } });
                },
            });
            await vi.advanceTimersByTimeAsync(3000);
            return (await pending).chunks;
        };
        expect(await chunks("max_tokens")).toEqual([{ "0": TEXT, __endReason: "length" }]);
        expect(await chunks("end_turn")).toEqual([{ "0": TEXT }]);
    });

    it("takes the end reason of several choices from the first one, which is the answer", async () => {
        const answer = async (...reasons: string[]) =>
            (
                await run({
                    settings: { preset: { aiModel: "gpt4o" }, providers: { genTime: 2 } },
                    arg: prompt(),
                    upstream: () => json({ choices: reasons.flatMap((reason) => choice(reason).choices) }),
                })
            ).result;
        expect(await answer("length", "stop")).toMatchObject({ type: "multiline", endReason: "length" });
        expect(await answer("stop", "length")).not.toHaveProperty("endReason");
    });

    it.each([
        {
            format: "Anthropic",
            preset: { aiModel: "claude-sonnet-4-5-20250929" },
            limit: "max_tokens",
            answer: (stop_reason: string) => ({ content: [], stop_reason }),
        },
        {
            format: "Google",
            preset: { aiModel: "gemini-2.5-flash" },
            limit: "MAX_TOKENS",
            answer: (finishReason: string) => ({ candidates: [{ content: {}, finishReason }] }),
        },
        {
            format: "Cohere",
            preset: { aiModel: "cohere-command-r" },
            limit: "MAX_TOKENS",
            answer: (finish_reason: string) => ({ text: "", finish_reason }),
        },
    ])("$format names the limit on an answer that thinking left empty", async ({ preset, limit, answer }) => {
        const ask = async (reason: string) =>
            (await run({ settings: { preset }, arg: prompt(), upstream: () => json(answer(reason)) })).result;
        expect(await ask(limit)).toMatchObject({ type: "fail", endReason: "length" });
        const refused = await ask("other");
        expect(refused).toMatchObject({ type: "fail" });
        expect(refused).not.toHaveProperty("endReason");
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
