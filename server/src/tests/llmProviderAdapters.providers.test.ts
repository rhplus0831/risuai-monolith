// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat } from "../../../shared/llm.ts";
import type { InlaySignature, RequestArgs, ToolCallRecord } from "../../../shared/llm/request.ts";
import type { MultiModal } from "../../../shared/openai.ts";
import { PRESET_DEFAULTS } from "../../../shared/presets.ts";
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
    type Recorded,
    ROLL_DICE,
    SECRETS,
    type Settings,
    sse,
} from "./llmProviderAdaptersHarness.ts";

// Provider adapters for Anthropic, Bedrock, Google, Vertex, and NanoGPT, split from
// `llmProviderAdapters.test.ts`.

/** The deterministic ids: the adapters name inlays through `node:crypto`'s `randomUUID`. */
const ids = vi.hoisted(() => ({ next: 0 }));
const nextId = () => `id-${++ids.next}`;
vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    const randomUUID = () => nextId();
    return { ...actual, default: { ...actual, randomUUID }, randomUUID };
});

const { run } = createAdapterRuns(ids);

/** No stream chunks and no side effects: a scenario spells out every output it has. */
const QUIET = { chunks: [], alerts: [], parses: [], toolCalls: [], records: [], inlays: [], observer: [] };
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

describe("Anthropic, Bedrock, Google, Vertex, and NanoGPT provider adapters", () => {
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
            // The preset's Top P gives way: this model refuses it beside a temperature.
            temperature: 0.7,
            top_k: 5,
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

    it("sends the same Claude request with the assumed cache minutes unset, zero, or positive", async () => {
        const send = async (assumedCacheMinutes?: number) => {
            const calls: Recorded["calls"] = [];
            await run({
                settings: {
                    preset: { aiModel: "claude-sonnet-4-5-20250929" },
                    profiles: { main: assumedCacheMinutes === undefined ? {} : { assumedCacheMinutes } },
                    providers: { claude1HourCaching: true },
                },
                arg: {
                    ...prompt(),
                    formated: [
                        { role: "system", content: "Stable instructions", cachePoint: true },
                        { role: "user", content: "Question" },
                    ],
                },
                upstream: (call) => {
                    calls.push(call);
                    return json({ content: [{ type: "text", text: "OK" }] });
                },
            });
            return calls;
        };

        const unset = await send();
        expect(unset).toHaveLength(1);
        expect(unset[0].body).toHaveProperty("system.0.cache_control", { type: "ephemeral", ttl: "1h" });
        expect.soft(await send(0), "zero minutes").toEqual(unset);
        expect(await send(12), "12 minutes").toEqual(unset);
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
                    rememberToolUsage: false,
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
            expect(recorded.result).toEqual({
                type: "success",
                result: "<Thoughts>\nThought 1</Thoughts>\n\n<Thoughts>\nThought 2</Thoughts>\n\ndone",
            });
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

    it("sends the pictures of one Claude message in the order they were attached, before its text", async () => {
        const image = (data: string) => ({ type: "image" as const, base64: `data:image/png;base64,${data}` });
        const { calls } = await run({
            settings: { preset: { aiModel: "claude-sonnet-4-5-20250929" } },
            arg: {
                ...prompt(),
                formated: [
                    {
                        role: "user",
                        content: "What changed from the first picture to the second?",
                        multimodals: [image("Zmlyc3Q="), image("c2Vjb25k")],
                    },
                ],
            },
            upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].body).toHaveProperty("messages.0.content", [
            { type: "image", source: { type: "base64", media_type: "image/png", data: "Zmlyc3Q=" } },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "c2Vjb25k" } },
            { type: "text", text: "What changed from the first picture to the second?" },
        ]);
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

    describe("Temperature and Top P together, which Claude 4 to 4.6 refuse", () => {
        /** The sampling fields of one request, with the default preset unless `preset` moves a slider. */
        const sampling = async ({
            settings: { preset, secrets, ...settings },
            typed = [],
        }: {
            settings: Settings;
            typed?: [string, string][];
        }) => {
            const { calls } = await run({
                settings: {
                    preset: { temperature: PRESET_DEFAULTS.temperature, ...preset },
                    providers: { applyAdditionalParamsToAll: true, additionalParams: typed },
                    secrets: String(preset?.aiModel).startsWith("anthropic.")
                        ? { claudeAPIKey: SECRETS.bedrock }
                        : secrets,
                    ...settings,
                },
                arg: prompt(),
                upstream: () => json({ content: [{ type: "text", text: "OK" }] }),
            });
            expect(calls).toHaveLength(1);
            const { temperature, top_k, top_p } = calls[0].body as Record<string, unknown>;
            return Object.fromEntries(
                Object.entries({ temperature, top_k, top_p }).filter(([, value]) => value !== undefined),
            );
        };

        it.each([
            "claude-opus-4-6",
            "claude-sonnet-4-6",
            "claude-opus-4-5-20251101",
            "claude-sonnet-4-5-20250929",
            "claude-haiku-4-5-20251001",
            "claude-opus-4-1-20250805",
            "claude-sonnet-4-20250514",
            "claude-opus-4-20250514",
            "anthropic.claude-opus-4-6-v1",
            "anthropic.claude-opus-4-5-20251101-v1:0",
            "anthropic.claude-sonnet-4-5-20250929-v1:0",
            "anthropic.claude-opus-4-1-20250805-v1:0",
            "anthropic.claude-opus-4-20250514-v1:0",
            "anthropic.claude-sonnet-4-20250514-v1:0",
        ])("sends %s only Temperature with the default preset", async (aiModel) => {
            expect(await sampling({ settings: { preset: { aiModel } } })).toEqual({ temperature: 0.8, top_k: 0 });
        });

        // The flag editor does not offer the flag behind this rule.
        it.each([
            "claude-opus-4-6",
            "claude-haiku-4-5-20251001",
            "anthropic.claude-opus-4-6-v1",
            "dynamic_anthropic_claude-sonnet-4-6-20260101",
        ])("sends %s only Temperature on a connection with flags of its own", async (aiModel) => {
            const customFlags = [LLMFlags.hasImageInput, LLMFlags.hasFirstSystemPrompt, LLMFlags.claudeThinking];
            const preset = { aiModel, enableCustomFlags: true, customFlags };
            expect(await sampling({ settings: { preset } })).toEqual({ temperature: 0.8, top_k: 0 });
        });

        it.each<{ sent: string; temperature: number; top_p: number; typed?: [string, string][]; expected: object }>([
            { sent: "Top P when only Temperature is 1", temperature: 100, top_p: 0.9, expected: { top_p: 0.9 } },
            { sent: "Temperature when both are 1", temperature: 100, top_p: 1, expected: { temperature: 1 } },
            { sent: "Temperature when neither is 1", temperature: 70, top_p: 0.9, expected: { temperature: 0.7 } },
            { sent: "Top P when Temperature is off", temperature: -1000, top_p: 1, expected: { top_p: 1 } },
            {
                sent: "a typed Top P instead of the Temperature slider",
                temperature: 70,
                top_p: 0.9,
                typed: [["top_p", "1"]],
                expected: { top_p: 1 },
            },
            {
                sent: "a typed Temperature instead of the Top P slider",
                temperature: 70,
                top_p: 0.9,
                typed: [["temperature", "1"]],
                expected: { temperature: 1 },
            },
            {
                sent: "Top P when a typed value removes Temperature",
                temperature: 70,
                top_p: 0.9,
                typed: [["temperature", "{{none}}"]],
                expected: { top_p: 0.9 },
            },
            {
                sent: "both when both are typed",
                temperature: 70,
                top_p: 1,
                typed: [
                    ["temperature", "0.4"],
                    ["top_p", "0.5"],
                ],
                expected: { temperature: 0.4, top_p: 0.5 },
            },
        ])("sends $sent", async ({ temperature, top_p, typed, expected }) => {
            for (const aiModel of ["claude-haiku-4-5-20251001", "anthropic.claude-opus-4-6-v1"]) {
                expect(
                    await sampling({ settings: { preset: { aiModel, temperature, top_p } }, typed }),
                    aiModel,
                ).toEqual({ ...expected, top_k: 0 });
            }
        });

        const customModel = (internalId: string, format: LLMFormat, key: string): Settings => ({
            preset: { aiModel: "xcustom:::claude", credentialId: "mine" },
            credentials: [{ id: "mine", name: "Mine", type: "custom" }],
            secrets: { credentials: { mine: { key } } },
            customModels: [
                {
                    id: "xcustom:::claude",
                    name: "Mine",
                    internalId,
                    url: "https://custom.test/v1/messages",
                    format,
                    flags: [LLMFlags.hasFirstSystemPrompt],
                    tokenizer: 0,
                    params: "",
                },
            ],
        });
        it.each<{ name: string; settings: Settings }>([
            { name: "an older Claude model", settings: { preset: { aiModel: "claude-3-7-sonnet-latest" } } },
            {
                name: "a Custom API",
                settings: {
                    preset: {
                        aiModel: "reverse_proxy",
                        customAPIFormat: LLMFormat.Anthropic,
                        forceReplaceUrl: "https://mock.test/v1/messages",
                        customProxyRequestModel: "claude-haiku-4-5-20251001",
                    },
                },
            },
            {
                name: "a custom model",
                settings: customModel("claude-haiku-4-5-20251001", LLMFormat.Anthropic, "custom-key"),
            },
            {
                name: "a custom Bedrock model",
                settings: customModel("anthropic.claude-opus-4-6-v1", LLMFormat.AWSBedrockClaude, SECRETS.bedrock),
            },
        ])("keeps both for $name", async ({ settings }) => {
            expect(await sampling({ settings })).toEqual({ temperature: 0.8, top_k: 0, top_p: 1 });
        });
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

    describe("what Claude writes around its tool calls", () => {
        const call = (id: string) => ({ type: "tool_use", id, name: "rollDice", input: { sides: 6 } });
        const marker = (id: string) => `<tool_call>${id}rollDice</tool_call>\n\n`;
        const text = (text: string) => ({ type: "text", text });
        const thinking = (thinking: string) => ({ type: "thinking", thinking, signature: "signed" });
        /** One request with a tool, answered with the given blocks (or whole responses) in turn. */
        const reply = async (
            answers: (object[] | CannedResponse)[],
            { arg, preset, providers }: Settings & { arg?: Partial<RequestArgs> } = {},
        ) => {
            let requests = 0;
            const recorded = await run({
                settings: { preset: { aiModel: "claude-sonnet-4-5-20250929", ...preset }, providers },
                arg: { ...prompt(), rememberToolUsage: true, ...arg },
                tools: [ROLL_DICE],
                toolAnswer: [{ type: "text", text: "4" }],
                upstream: () => {
                    const answer = answers[requests++];
                    return Array.isArray(answer) ? json({ content: answer, stop_reason: "end_turn" }) : answer;
                },
            });
            expect(recorded.calls).toHaveLength(answers.length);
            return recorded;
        };
        const success = (result: string) => ({ type: "success", result });

        it("keeps the text before a call in front of the tool marker and the text after it behind", async () => {
            const answers = [[text("Let me roll."), call("one")], [text("You rolled a 4.")]];
            expect((await reply(answers)).result).toEqual(success(`Let me roll.\n\n${marker("one")}You rolled a 4.`));
            expect((await reply(answers, { arg: { rememberToolUsage: false } })).result).toEqual(
                success("Let me roll.\n\nYou rolled a 4."),
            );
        });

        it("keeps that order over several calls in one answer and over several rounds", async () => {
            const { result } = await reply([
                [text("First roll."), call("one"), text("And another.\n\n"), call("two")],
                [text(" \n"), call("three")],
                [text("Twelve in all.")],
            ]);
            expect(result).toEqual(
                success(
                    `First roll.\n\n${marker("one")}And another.\n\n${marker("two")}${marker("three")}Twelve in all.`,
                ),
            );
        });

        it("keeps each round's thinking where it was, and adds no empty block for thinking that is not shown", async () => {
            const { result } = await reply([
                [thinking("Plan the roll."), text("Let me roll."), call("one")],
                [{ type: "redacted_thinking", data: "sealed" }, call("two")],
                [thinking(""), call("three")],
                [thinking("Three fours."), text("You rolled 12.")],
            ]);
            expect(result).toEqual(
                success(
                    `<Thoughts>\nPlan the roll.</Thoughts>\n\nLet me roll.\n\n${marker("one")}` +
                        `<Thoughts>\n\n{{redacted_thinking}}\n</Thoughts>\n\n${marker("two")}${marker("three")}` +
                        "<Thoughts>\nThree fours.</Thoughts>\n\nYou rolled 12.",
                ),
            );
        });

        it("leaves a tool round's text and thinking out with simplified tool usage", async () => {
            const { result } = await reply(
                [
                    [thinking("Plan the roll."), text("Let me roll."), call("one")],
                    [thinking("A four."), text("You rolled a 4.")],
                ],
                { providers: { simplifiedToolUse: true } },
            );
            expect(result).toEqual(success(`${marker("one")}<Thoughts>\nA four.</Thoughts>\n\nYou rolled a 4.`));
        });

        it("uses the text before the last call with simplified tool usage when Claude has nothing to add to it", async () => {
            const answers = (last: object[] | CannedResponse) => [
                [thinking("Plan the roll."), text("Let me see."), call("one")],
                [text("You will roll a 4."), call("two")],
                last,
            ];
            const simplified = { providers: { simplifiedToolUse: true } };
            const reused = `${marker("one")}${marker("two")}You will roll a 4.`;
            const silent = await reply(answers([]), simplified);
            expect(silent.result).toEqual(success(reused));
            expect(silent.alerts).toEqual([]);

            const down = await reply(answers(json({ error: { message: "down" } }, 500)), simplified);
            expect(down.result).toMatchObject(success(reused));
            expect(down.alerts).toHaveLength(1);
        });

        it("gives a request that is not a reply Claude's last answer alone", async () => {
            const aside = { arg: { rememberToolUsage: undefined } };
            const round = [thinking("Plan the roll."), text("Let me roll."), call("one")];
            const { result } = await reply([round, [text('{"mood":"happy"}')]], aside);
            expect(result).toEqual(success('{"mood":"happy"}'));

            // The text of a tool round is no answer to it either.
            for (const last of [[], json({ error: { message: "down" } }, 500)]) {
                const { result, alerts } = await reply([round, last], aside);
                expect(result).toMatchObject({ type: "fail", noRetry: true });
                expect(alerts).toEqual([]);
            }
        });

        it("names the token limit that cut the last answer off, whatever became of the words before the call", async () => {
            const round = [text("Let me roll."), call("one")];
            const cut = (...content: object[]) => json({ content, stop_reason: "max_tokens" });
            const simplified = { providers: { simplifiedToolUse: true } };
            const aside = { arg: { rememberToolUsage: undefined } };
            const kept = `Let me roll.\n\n${marker("one")}`;
            const standIn = `${marker("one")}Let me roll.`;
            for (const { settings, last, answer } of [
                { settings: {}, last: cut(text("You rol")), answer: success(`${kept}You rol`) },
                { settings: simplified, last: cut(thinking("A fo")), answer: success(standIn) },
                { settings: aside, last: cut(text("You rol")), answer: success("You rol") },
                // The limit left no room for an answer. The tools must not run again for one.
                { settings: {}, last: cut(), answer: { ...success(kept), noRetry: true } },
                { settings: simplified, last: cut(), answer: { ...success(standIn), noRetry: true } },
                { settings: aside, last: cut(), answer: { type: "fail", result: expect.any(String), noRetry: true } },
            ]) {
                const { result } = await reply([round, last], settings);
                expect(result).toEqual({ ...answer, endReason: "length" });
            }
        });

        it("applies Extract JSON to a tool round's text as to the last answer", async () => {
            const { result } = await reply(
                [
                    [thinking("Plan the roll."), text('{"answer":"Rolling."}'), call("one")],
                    [thinking("A four."), text('{"answer":"You rolled a 4."}')],
                ],
                { arg: { extractJson: "answer" }, preset: { jsonSchemaEnabled: true, jsonSchema: "{}" } },
            );
            expect(result).toEqual(success(`Rolling.\n\n${marker("one")}You rolled a 4.`));
        });

        it("ends the reply without a retry when Claude has nothing to add to a tool's answer", async () => {
            const { result, alerts } = await reply([[text("Done, I rolled for you."), call("one")], []], {
                providers: { requestRetrys: 3 },
            });
            expect(result).toEqual(success(`Done, I rolled for you.\n\n${marker("one")}`));
            expect(alerts).toEqual([]);

            // A tool marker alone is no answer, so there the empty one still counts as a failure.
            const silent = await reply([[call("one")], []]);
            expect(silent.result).toEqual({ ...success(marker("one")), noRetry: true });
            expect(silent.alerts).toHaveLength(1);
        });

        it.each([
            {
                failure: "a server error",
                answer: json({ error: { type: "api_error", message: "Internal error" } }, 500),
                reason: "Internal error",
            },
            {
                failure: "an empty refusal",
                answer: json({ content: [], stop_reason: "refusal" }),
                reason: "refusal",
            },
        ])("keeps what was collected and names the reason when the follow-up ends in $failure", async (row) => {
            for (const [blocks, collected] of [
                [[text("Let me roll."), call("one")], `Let me roll.\n\n${marker("one")}`],
                [[call("one")], marker("one")],
            ] as const) {
                const { result, alerts } = await reply([[...blocks], row.answer]);
                expect(result).toEqual({ ...success(collected), noRetry: true });
                expect(alerts).toEqual([
                    expect.stringMatching(
                        new RegExp(`^Failed to fetch model response after tool execution: .*${row.reason}`),
                    ),
                ]);
            }
        });

        it("still fails without a retry when the follow-up is refused for good or nothing was collected", async () => {
            const permanent = json({ error: { type: "invalid_request_error", message: "bad picture" } }, 400);
            const refused = await reply([[text("Let me roll."), call("one")], permanent]);
            expect(refused.result).toMatchObject({ type: "fail", noRetry: true });
            const nothing = await reply([[call("one")], json({ error: { message: "down" } }, 500)], {
                arg: { rememberToolUsage: false },
            });
            expect(nothing.result).toMatchObject({ type: "fail", noRetry: true });
            expect([...refused.alerts, ...nothing.alerts]).toEqual([]);
        });
    });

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
                        "x-amz-content-sha256": "4f760c9db1834f67500dc70c3b4fcefcff5d7072061e18f6df452e907f71bcfa",
                        authorization:
                            "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261001/us-east-1/bedrock/aws4_request, SignedHeaders=accept;content-type;host;x-amz-content-sha256;x-amz-date, Signature=276e51e402b325385c31991c09ee367e75779c8c9e53c012422909e071d205e1",
                    },
                    // No `model` and no `stream` in the body; the Bedrock API version instead.
                    body: {
                        messages: ANTHROPIC_MESSAGES,
                        system: [{ type: "text", text: "Be brief." }],
                        max_tokens: 300,
                        temperature: 0.7,
                        top_k: 0,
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
        ["gemini-4-neon", "low"],
        ["gemini-4-hydrogen", "low"],
        ["gemini-helium", "minimal"],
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

    it.each([
        ["gemini-4-neon", "xhigh"],
        ["gemini-4-hydrogen", "xhigh"],
        ["gemini-helium", "xhigh"],
        ["gemini-4-neon-vertex", "xhigh"],
        ["gemini-4-carbon", "high"],
    ])("sends the saved xhigh effort for %s as %s", async (aiModel, level) => {
        const { calls } = await run({
            settings: {
                preset: { aiModel, reasonEffort: 3 },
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
});
