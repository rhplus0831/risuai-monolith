// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { LlmRequestBody, LlmRequestEvent } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import { createLlmRequests, type LlmRequestsOptions, type RequestObserver } from "../llm/requests.ts";
import { createAdapterRuns, json as adapterJson, prompt } from "./llmProviderAdaptersHarness.ts";
import {
    body as requestBody,
    fakeStore,
    harness as requestHarness,
    kinds,
    makeRecords,
    run as runRequest,
    SECRET,
    terminal,
} from "./llmRequestsHarness.ts";

// The recorded provider bodies of the formats whose client functions lived in
// `src/ts/process/request/request.ts` itself (NovelAI, Kobold, Cohere, NovelList, Horde, Echo) and
// so have no client module left to run beside the port (the former `serverParity.test.ts` covered the others).
// The original expectations came from the client at `250c0f96`. These fixtures also exercise
// the server's current wire contracts for prompt shaping, output limits, and cancellation.

const SECRETS = {
    novelai: "nai-SENTINEL",
    cohere: "cohere-SENTINEL",
    novellist: "ain-SENTINEL",
    horde: "horde-SENTINEL-key",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown; signal: AbortSignal };

function harness(
    preset: Record<string, unknown>,
    providers: Record<string, unknown>,
    respond: (call: Call) => Response | Promise<Response>,
    options: Partial<LlmRequestsOptions> = {},
) {
    const records: Record<string, unknown> = {
        providers: normalizeProviders(providers),
        llmSecrets: normalizeLlmSecrets({
            cohereAPIKey: SECRETS.cohere,
            novellistAPI: SECRETS.novellist,
            novelai: { token: SECRETS.novelai, model: "kayra-v1" },
            hordeConfig: { apiKey: SECRETS.horde, model: "", softPrompt: "" },
        }),
        customModels: [],
        // `preset` mixes the prompt preset's fields and the profile's (`aiModel` is its `modelId`);
        // each normalizer keeps its own.
        presets: normalizePresets([{ id: "p", name: "p", maxResponse: 250, temperature: 60, ...preset }]),
        modelProfiles: normalizeModelProfiles([{ id: "main", name: "main", ...preset, modelId: preset.aiModel }]),
        modelPresets: normalizeModelPresets([
            { id: "m", name: "m", mainSlot: { profileId: "main" }, subSlot: { profileId: "main" } },
        ]),
        personas: normalizePersonas([{ id: "u", name: "Uma" }]),
    };
    const characters: Record<string, unknown> = { c: { chaId: "c", name: "Cara" } };
    const store = fakeStore({ ...records, characters });
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
        let body: unknown = init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body;
        try {
            body = JSON.parse(body as string);
        } catch {}
        const call: Call = {
            url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
            method: init.method ?? "GET",
            headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)),
            body,
            signal: init.signal as AbortSignal,
        };
        calls.push(call);
        return respond(call);
    }) as typeof fetch;
    const registry = createLlmRequests({
        store,
        kinds,
        tokens: {
            encode: async (text: string) => Array.from(text).map((char) => char.codePointAt(0) ?? 0),
            count: async () => 1,
        } as never,
        vertexTokens: { get: async () => "", clear() {} } as never,
        claudeObserver: { register() {}, reset() {}, dispose() {} } as never,
        parentCallback: () => null,
        fetchImpl,
        ...options,
    });
    return { registry, calls };
}

function body(arg: Record<string, unknown> = {}): LlmRequestBody {
    return {
        clientId: "client-a",
        mode: "model",
        context: {
            presetId: "p",
            modelPresetId: "m",
            personaId: "u",
            selectedPersonaId: "u",
            selectedCharacterId: "c",
            speakerId: null,
            mainModel: { imageInput: false },
            tokenizer: {
                aiModel: "x",
                currentPluginProvider: "",
                modelTokenizer: 1,
                pluginTokenizer: "none",
                customTokenizer: "",
                googleClaudeTokenizing: false,
                useTokenizerCaching: false,
            },
        },
        arg: {
            formated: [
                { role: "system", content: "Be brief." },
                { role: "user", content: "Hello" },
                { role: "assistant", content: "Hi" },
                { role: "user", content: "More" },
            ],
            bias: {},
            useStreaming: false,
            ...arg,
        },
        tools: [],
        toolRecords: {},
    };
}

async function run(registry: ReturnType<typeof createLlmRequests>, request: LlmRequestBody) {
    const started = registry.start(request, new AbortController().signal);
    if (!started.ok) {
        throw new Error(started.error);
    }
    const text = await new Response(started.stream).text();
    const events = text
        .split("\n\n")
        .filter((frame) => frame.startsWith("data: "))
        .map((frame) => JSON.parse(frame.slice(6)) as LlmRequestEvent);
    return events.find((event) => event.type === "result" || event.type === "error") as {
        type: string;
        response?: unknown;
        message?: string;
    };
}

const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
    vi.useRealTimers();
});

describe("the legacy formats on the server", () => {
    it("NovelAI: the stringlized prompt, the generation parameters, the bias sequences, and the bearer token", async () => {
        const { registry, calls } = harness({ aiModel: "novelai_kayra", NAIadventure: true }, {}, () =>
            json({ output: "a story" }),
        );
        const result = await run(registry, body({ biasString: [["ab", -2]], temperature: 0.5, maxTokens: 99 }));
        expect(result).toEqual({ type: "result", response: { type: "success", result: "a story" } });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
            url: "https://text.novelai.net/ai/generate",
            method: "POST",
            headers: { authorization: `Bearer ${SECRETS.novelai}` },
        });
        expect(calls[0].body).toMatchObject({
            model: "kayra-v1",
            parameters: {
                temperature: 0.5,
                max_length: 99,
                min_length: 1,
                prefix: "theme_textadventure",
                use_string: true,
                order: [6, 2, 3, 0, 4, 1, 5, 8],
                stop_sequences: [[49287], [49405]],
                logit_bias_exp: [{ sequence: [97, 98], bias: -2, ensure_sequence_finish: false, generate_once: true }],
            },
        });
        expect((calls[0].body as { input: string }).input).toContain("Hello");
        expect((calls[0].body as { input: string }).input.endsWith("Cara:")).toBe(true);
        await registry.dispose();
    });

    it("trims NovelAI output at the first speaker marker before a later system marker", async () => {
        const { registry } = harness({ aiModel: "novelai_kayra" }, {}, () =>
            json({ output: "A story\nUma: next turn\nsystem: later" }),
        );
        try {
            expect(await run(registry, body())).toEqual({
                type: "result",
                response: { type: "success", result: "A story" },
            });
        } finally {
            await registry.dispose();
        }
    });

    it("Kobold: the templated prompt at `api/v1/generate` with the sampler parameters", async () => {
        const { registry, calls } = harness(
            { aiModel: "kobold", koboldURL: "http://kobold.test/", maxContext: 4000, top_p: 0.9, top_k: 40 },
            {},
            () => json({ results: [{ text: "kobold says" }] }),
        );
        const result = await run(registry, body({ maxTokens: 77 }));
        expect(result).toEqual({ type: "result", response: { type: "success", result: "kobold says" } });
        expect(calls[0]).toMatchObject({ url: "http://kobold.test/api/v1/generate", method: "POST" });
        expect(calls[0].body).toMatchObject({
            max_length: 77,
            max_context_length: 4000,
            n: 1,
            temperature: 0.6,
            top_p: 0.9,
            top_k: 40,
        });
        expect(typeof (calls[0].body as { prompt: unknown }).prompt).toBe("string");
        await registry.dispose();
    });

    it("Cohere: the last user message, the chat history in Cohere roles, the preamble, and the safety mode", async () => {
        const { registry, calls } = harness({ aiModel: "cohere-command-r", top_k: 3 }, {}, () =>
            json({ text: "cohere says" }),
        );
        const result = await run(registry, body());
        expect(result).toEqual({ type: "result", response: { type: "success", result: "cohere says" } });
        expect(calls[0]).toMatchObject({
            url: "https://api.cohere.com/v1/chat",
            method: "POST",
            headers: { authorization: `Bearer ${SECRETS.cohere}` },
        });
        expect(calls[0].body).toMatchObject({
            model: "command-r",
            message: "More",
            max_tokens: 250,
            chat_history: [
                { role: "USER", message: "Hello" },
                { role: "CHATBOT", message: "Hi" },
            ],
            preamble: "Be brief.",
            safety_mode: "NONE",
            temperature: 0.6,
            k: 3,
        });
        await registry.dispose();
    });

    it("NovelList: appends the character cue for a new turn and only the quote when continuing", async () => {
        const { registry, calls } = harness({ aiModel: "novellist" }, {}, () => json({ data: ["こんにちは」"] }));
        try {
            await run(registry, body({ continue: false }));
            expect(calls).toHaveLength(1);
            expect((calls[0].body as { text: string }).text).toMatch(/\n\nCara 「$/);

            await run(registry, body({ continue: true }));
            expect(calls).toHaveLength(2);
            expect((calls[1].body as { text: string }).text).toMatch(/ 「$/);
            expect((calls[1].body as { text: string }).text).not.toMatch(/\n\nCara 「$/);
        } finally {
            await registry.dispose();
        }
    });

    it("NovelList: sends AIN text and attributes each reply to its speaker", async () => {
        const { registry, calls } = harness({ aiModel: "novellist" }, {}, () =>
            json({ data: ["こんにちは」Uma 「元気？」"] }),
        );
        try {
            const result = await run(registry, body({ maxTokens: 50 }));
            expect(result).toEqual({
                type: "result",
                response: {
                    type: "multiline",
                    result: [
                        ["char", "「こんにちは」"],
                        ["user", "「元気？」"],
                    ],
                },
            });
            expect(calls[0]).toMatchObject({
                url: "https://api.tringpt.com//api",
                method: "POST",
                headers: { authorization: `Bearer ${SECRETS.novellist}` },
            });
            expect(calls[0].body).toMatchObject({ length: 50, model: "supertrin" });
            // The AIN text as the client built it: the reformatted system line, then the turns.
            expect((calls[0].body as { text: string }).text.startsWith("system: Be brief.")).toBe(true);
            expect((calls[0].body as { text: string }).text).toContain("Hello");
        } finally {
            await registry.dispose();
        }
    });

    it("Horde: the async request with the api key header, then the status polls until the generation is done", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let polls = 0;
        try {
            const { registry, calls } = harness(
                { aiModel: "horde:::auto", maxContext: 2000, top_k: 1, top_p: 0.5 },
                {},
                (call) => {
                    if (call.url.endsWith("/generate/text/async")) {
                        return json({ id: "gen-1", kudos: 1, message: "" }, 202);
                    }
                    polls++;
                    return json(
                        polls < 2
                            ? { is_possible: true, done: false }
                            : { is_possible: true, done: true, generations: [{ text: "horde says" }] },
                    );
                },
            );
            const pending = run(registry, body({ maxTokens: 17 }));
            await vi.advanceTimersByTimeAsync(2000);
            await vi.advanceTimersByTimeAsync(2000);
            expect(await pending).toEqual({ type: "result", response: { type: "success", result: "horde says" } });
            expect(calls[0]).toMatchObject({
                url: "https://stablehorde.net/api/v2/generate/text/async",
                method: "POST",
                headers: { apikey: SECRETS.horde, "content-type": "application/json" },
                body: {
                    params: { n: 1, max_context_length: 2100, max_length: 17, temperature: 0.6, top_k: 1, top_p: 0.5 },
                    trusted_workers: false,
                },
            });
            expect((calls[0].body as { models?: unknown }).models).toBeUndefined();
            expect(calls.slice(1).map((entry) => entry.url)).toEqual([
                "https://stablehorde.net/api/v2/generate/text/status/gen-1",
                "https://stablehorde.net/api/v2/generate/text/status/gen-1",
            ]);
            await registry.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it("Echo: the configured message after the configured delay, no upstream", async () => {
        const { registry, calls } = harness({ aiModel: "echo_model" }, { echoMessage: "pong", echoDelay: 0 }, () =>
            json({}),
        );
        expect(await run(registry, body())).toEqual({ type: "result", response: { type: "success", result: "pong" } });
        expect(calls).toHaveLength(0);
        await registry.dispose();
    });

    it("stops a delayed Echo request immediately on abort", async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        const pending = createAdapterRuns({ next: 0 }).run({
            settings: { preset: { aiModel: "echo_model" }, providers: { echoDelay: 10 } },
            arg: prompt(),
            controller,
            upstream: () => {
                throw new Error("unexpected upstream call");
            },
        });
        await vi.advanceTimersByTimeAsync(1);
        expect(vi.getTimerCount()).toBe(1);
        controller.abort();
        expect(vi.getTimerCount()).toBe(0);
        expect((await pending).result).toMatchObject({ type: "fail", noRetry: true });
    });
});

describe("Cohere v1 request bodies", () => {
    const system = { role: "system", content: "Be brief." } as const;
    const user = { role: "user", content: "More" } as const;
    const assistant = { role: "assistant", content: "I'll start" } as const;
    const base = {
        message: "More",
        chat_history: [],
        max_tokens: 17,
        temperature: 0.6,
        k: 0,
        p: 1,
        presence_penalty: 0.7,
        frequency_penalty: 0.7,
    };

    it.each([
        { modelId: "cohere-command-r", model: "command-r", formated: [user], expected: { safety_mode: "NONE" } },
        {
            modelId: "cohere-command-r-plus",
            model: "command-r-plus",
            formated: [system, user],
            expected: { preamble: system.content, safety_mode: "NONE" },
        },
        {
            modelId: "cohere-command-r-03-2024",
            model: "command-r-03-2024",
            formated: [system, { ...user, content: "Hello" }, { ...assistant, content: "Hi" }, user, assistant],
            expected: {
                preamble: system.content,
                message: "\nMoreassistant: \nI'll start",
                chat_history: [
                    { role: "USER", message: "Hello" },
                    { role: "CHATBOT", message: "Hi" },
                ],
            },
        },
    ])("sends $model with the user turn, preamble and history in their own fields", async (testCase) => {
        const { modelId, model, formated, expected } = testCase;
        const original = structuredClone(formated);
        const { registry, calls } = harness({ aiModel: modelId }, {}, () => json({ text: "cohere says" }));
        try {
            const result = await run(
                registry,
                body({ formated, continue: formated.at(-1)?.role === "assistant", maxTokens: 17 }),
            );
            expect(result).toEqual({ type: "result", response: { type: "success", result: "cohere says" } });
            expect(calls).toHaveLength(1);
            expect(calls[0].body).toStrictEqual({ ...base, model, ...expected });
            expect(formated).toStrictEqual(original);
        } finally {
            await registry.dispose();
        }
    });

    it.each([{ formated: [] }, { formated: [system] }, { formated: [system, assistant] }])(
        "rejects prompts with no user before I/O ($formated)",
        async ({ formated }) => {
            const { registry, calls } = harness({ aiModel: "cohere-command-r" }, { requestRetrys: 2 }, () => json({}));
            try {
                expect(await run(registry, body({ formated }))).toEqual({
                    type: "result",
                    response: {
                        type: "fail",
                        result: "Cohere requires a user message to generate a response",
                        noRetry: true,
                    },
                });
                expect(calls).toEqual([]);
            } finally {
                await registry.dispose();
            }
        },
    );
});

describe("Ooba instruct prompts", () => {
    // Ooba preserves the first system block and converts later notes to "system: " user text before rendering.
    it.each([
        {
            instructChatTemplate: "llama2",
            prompt:
                "<|begin_of_text|>[INST] <<SYS>>\nCharacter\n<</SYS>> [/INST] Welcome " +
                "<|begin_of_text|>[INST] Hello\nsystem: Note [/INST]",
        },
        {
            instructChatTemplate: "gemma",
            prompt:
                "<start_of_turn>user\nSystem: Character<end_of_turn>\n" +
                "<start_of_turn>model\nWelcome<end_of_turn>\n" +
                "<start_of_turn>user\nHello\nsystem: Note<end_of_turn>\n<start_of_turn>model\n",
        },
    ])("sends a greeting and trailing note with $instructChatTemplate", async ({ instructChatTemplate, prompt }) => {
        const { registry, calls } = harness(
            { aiModel: "ooba", instructChatTemplate, textgenWebUIBlockingURL: "http://ooba.test" },
            {},
            () => json({ choices: [{ text: "ok" }] }),
        );
        try {
            const formated = [
                { role: "system", content: "Character" },
                { role: "assistant", content: "Welcome" },
                { role: "user", content: "Hello" },
                { role: "system", content: "Note" },
            ];
            const result = await run(registry, body({ formated }));
            expect(result).toEqual({ type: "result", response: { type: "success", result: "ok" } });
            expect(calls).toHaveLength(1);
            expect(calls[0].body).toMatchObject({ prompt });
        } finally {
            await registry.dispose();
        }
    });
});

describe("disabled sampling parameters", () => {
    const disabled = {
        temperature: -1000,
        top_p: -1000,
        top_k: -1000,
        PresensePenalty: -1000,
        frequencyPenalty: -1000,
    };
    const { run: runAdapter } = createAdapterRuns({ next: 0 });
    const completion = { choices: [{ text: "ok" }] };
    const penalties = ["presence_penalty", "frequency_penalty"];

    it.each([
        { aiModel: "ooba", reply: completion, omit: ["top_p", ...penalties] },
        { aiModel: "mancer", reply: { results: [{ text: "ok" }] }, omit: ["topP"], keep: { top_p: 0.9 } },
        { aiModel: "novelai_kayra", reply: { output: "ok" }, omit: [], keep: { top_p: 0.85 } },
        { aiModel: "novellist", reply: { data: ["ok"] }, omit: [], keep: { top_p: 0.7 } },
        { aiModel: "reverse_proxy", reply: completion, omit: penalties, keep: { top_p: 1 } },
    ])(
        "$aiModel omits disabled sliders and preserves independent provider settings",
        async ({ aiModel, reply, omit, keep }) => {
            const { calls } = await runAdapter({
                settings: { preset: { aiModel, customAPIFormat: LLMFormat.OpenAILegacyInstruct, ...disabled } },
                arg: prompt(),
                upstream: () => adapterJson(reply),
            });
            expect(calls).toHaveLength(1);
            const wire = calls[0].body as Record<string, unknown>;
            const params = aiModel === "novelai_kayra" ? wire.parameters : wire;
            for (const key of ["temperature", ...omit]) expect(params).not.toHaveProperty(key);
            if (keep) expect(params).toMatchObject(keep);
        },
    );

    it("Horde omits disabled sliders from the nested submission parameters", async () => {
        const { registry, calls } = harness(
            { aiModel: "horde:::auto", ...disabled },
            {},
            () => new Response("refused", { status: 400 }),
        );
        try {
            await run(registry, body());
            expect(calls).toHaveLength(1);
            expect((calls[0].body as { params: unknown }).params).toEqual({
                n: 1,
                max_context_length: 4100,
                max_length: 250,
                singleline: false,
            });
        } finally {
            await registry.dispose();
        }
    });

    it.each(["ooba", "reverse_proxy"])(
        "%s respects explicit zero overrides and later additional parameters",
        async (aiModel) => {
            const { calls } = await runAdapter({
                settings: {
                    preset: { aiModel, customAPIFormat: LLMFormat.OpenAILegacyInstruct, ...disabled },
                    providers: { applyAdditionalParamsToAll: true, additionalParams: [["frequency_penalty", "0.25"]] },
                },
                arg: { ...prompt(), temperature: 0, PresensePenalty: 0, frequencyPenalty: 0.5 },
                upstream: () => adapterJson(completion),
            });
            expect(calls[0].body).toMatchObject({ temperature: 0, presence_penalty: 0, frequency_penalty: 0.25 });
        },
    );

    it("WebLLM omits disabled temperature from local generation options", async () => {
        const localGeneration = vi.fn(async (_text: string, _model: string, _config: Record<string, unknown>) => "ok");
        await runAdapter({
            settings: { preset: { aiModel: "hf:::tiny", ...disabled } },
            arg: prompt(),
            localGeneration,
            upstream: () => {
                throw new Error("Unexpected upstream call");
            },
        });
        expect(localGeneration).toHaveBeenCalledOnce();
        const options = localGeneration.mock.calls[0][2];
        expect(options).not.toHaveProperty("temperature");
        expect(options).toMatchObject({ top_p: 0.9, top_k: 20 });
    });
});

const ollama = {
    ollamaURL: "http://ollama.test",
    ollamaModel: "llama",
    ollamaCloudModel: "llama",
    ollamaRequestFormat: LLMFormat.Ollama,
};
const ollamaReply = { message: { content: "ok" }, done: true };

describe("Ollama's sampling options", () => {
    const sliders = {
        temperature: 50,
        top_p: 0.5,
        frequencyPenalty: 20,
        PresensePenalty: 30,
        repetition_penalty: 1.2,
        top_k: 12,
        min_p: 0.05,
        top_a: 0.1,
    };
    const custom = {
        id: "xcustom:::ollama",
        name: "Custom Ollama",
        internalId: "llama",
        url: "http://ollama.test",
        format: LLMFormat.Ollama,
        flags: [],
        tokenizer: 0,
        params: "",
    };
    const { run: runAdapter } = createAdapterRuns({ next: 0 });
    /** The `options` of the one `/api/chat` request. */
    async function options(aiModel: string, preset: object, providers = {}, customModel: object = custom) {
        const { calls } = await runAdapter({
            settings: { preset: { aiModel, ...ollama, ...preset }, providers, customModels: [customModel] },
            arg: { ...prompt(), maxTokens: 17 },
            upstream: () => adapterJson(ollamaReply),
        });
        expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(["/api/chat"]);
        return (calls[0].body as { options: unknown }).options;
    }
    const shown = { temperature: 0.5, top_p: 0.5, frequency_penalty: 0.2, presence_penalty: 0.3 };

    it.each([
        { aiModel: "ollama-hosted", sent: shown },
        { aiModel: "ollama-cloud", sent: shown },
        // The settings show a custom model more sliders. Ollama has no Top A.
        { aiModel: custom.id, sent: { ...shown, repeat_penalty: 1.2, top_k: 12, min_p: 0.05 } },
    ])("$aiModel sends the sliders shown for it and leaves out a disabled one", async ({ aiModel, sent }) => {
        expect(await options(aiModel, sliders)).toEqual({ num_predict: 17, ...sent });
        const { temperature: _, ...rest } = sent;
        expect(await options(aiModel, { ...sliders, temperature: -1000 })).toEqual({ num_predict: 17, ...rest });
    });

    it("sends a context size only as an additional parameter, beside the sliders", async () => {
        const row = ["options.num_ctx", "16384"];
        const sent = { num_predict: 17, num_ctx: 16384, ...shown };
        const shared = { applyAdditionalParamsToAll: true, additionalParams: [row] };
        expect(await options("ollama-hosted", sliders, shared)).toEqual(sent);
        expect(await options(custom.id, sliders, {}, { ...custom, params: row.join("=") })).toMatchObject(sent);
    });
});

describe("caller output token limits on legacy and native routes", () => {
    const ooba = { maxContext: 8192, textgenWebUIBlockingURL: "http://ooba.test/api" };
    const noSliders = { temperature: -1000, top_p: -1000, frequencyPenalty: -1000, PresensePenalty: -1000 };

    it.each([
        ...["ollama-hosted", "ollama-cloud"].map((aiModel) => ({
            aiModel,
            preset: { ...ollama, ...noSliders },
            field: "num_predict",
            parent: "options",
            reply: ollamaReply,
        })),
        { aiModel: "cohere-command-r", field: "max_tokens", reply: { text: "ok" } },
        { aiModel: "horde:::auto", field: "max_length", parent: "params", reply: {} },
        { aiModel: "mancer", preset: ooba, field: "max_new_tokens", reply: { results: [{ text: "ok" }] } },
    ])(
        "$aiModel caps $field at the caller's limit and accepts a smaller override",
        async ({ aiModel, preset, field, parent, reply }) => {
            const key = parent ? `${parent}.${field}` : field;
            const horde = aiModel.startsWith("horde:::");
            for (const [value, expectedCap] of [
                [undefined, 17],
                ["999", 17],
                ["{{none}}", 17],
                ["-1", 17],
                ["null", 17],
                ["10", 10],
            ] as const) {
                const deletion = value === "{{none}}" && parent !== undefined;
                const keepTemperature = parent === "options" && value !== undefined && !deletion;
                const additionalParams = value === undefined ? [] : [[deletion ? parent : key, value]];
                if (keepTemperature) additionalParams.push(["options.temperature", "0.25"]);
                const { registry, calls } = harness(
                    { aiModel, maxResponse: 250, ...preset },
                    { applyAdditionalParamsToAll: true, additionalParams },
                    () => (horde ? new Response("refused", { status: 400 }) : json(reply)),
                );
                try {
                    expect(await run(registry, body({ maxTokens: 17 }))).toMatchObject({
                        type: "result",
                        response: { type: horde ? "fail" : "success" },
                    });
                    const bodies = calls.map((call) => call.body);
                    expect(bodies).toHaveLength(1);
                    const wire = bodies[0] as Record<string, unknown>;
                    expect(parent ? wire[parent] : wire, String(value)).toMatchObject({ [field]: expectedCap });
                    if (parent === "options") {
                        expect(wire.options).toEqual({
                            num_predict: expectedCap,
                            ...(keepTemperature ? { temperature: 0.25 } : {}),
                        });
                    }
                    if (aiModel === "mancer") expect(wire.truncation_length).toBe(8192);
                } finally {
                    await registry.dispose();
                }
            }
        },
    );

    it("previews the Mancer output cap and context length without opening a connection", async () => {
        const { registry, calls } = harness({ aiModel: "mancer", ...ooba }, {}, () => json({}));
        try {
            const result = await run(registry, body({ maxTokens: 17, previewBody: true }));
            expect(result).toMatchObject({ type: "result", response: { type: "success" } });
            expect(JSON.parse((result.response as { result: string }).result)).toMatchObject({
                url: "http://ooba.test/api/v1/generate",
                body: { max_new_tokens: 17, truncation_length: 8192 },
            });
            expect(calls).toEqual([]);
        } finally {
            await registry.dispose();
        }
    });

    const { run: runAdapter } = createAdapterRuns({ next: 0 });
    it.each([
        { format: LLMFormat.OpenAICompatible, path: "chat/completions", cap: "max_tokens" },
        { format: LLMFormat.OpenAIResponseAPI, path: "responses", cap: "max_output_tokens" },
        { format: LLMFormat.Anthropic, path: "messages", cap: "max_tokens" },
    ])("keeps Ollama cloud's $path delegation and its output token field", async ({ format, path, cap }) => {
        const { result, calls } = await runAdapter({
            settings: {
                preset: { aiModel: "ollama-cloud", ...ollama, ollamaRequestFormat: format, maxResponse: 250 },
                secrets: { ollamaApiKey: "ollama-key" },
            },
            arg: { ...prompt(), maxTokens: 17, previewBody: true },
            upstream: () => {
                throw new Error("unexpected upstream call");
            },
        });
        expect(result).toMatchObject({ type: "success" });
        const preview = JSON.parse((result as { result: string }).result);
        expect(preview).toMatchObject({ url: `https://ollama.com/v1/${path}`, body: { model: "llama", [cap]: 17 } });
        expect(preview.body).not.toHaveProperty("options");
        expect(calls).toEqual([]);
    });
});

// The prompt preset's context size override (`maxContextOverride`, `maxContextOverrideSize`;
// `maxContextOverrideOf` in `shared/sections.ts`) reaches the provider through the request database
// (`loadRequestDb` → `forwardPresetRoots`) and `requestChatDataMain`, which re-applies it after the
// request-local profile overlay (`forwardProfileRoots`) for a main-slot request only. Kobold's
// `max_context_length` is `db.maxContext` as the adapter sees it. The harness's sub slot names the
// main profile, so a sub or auxiliary request shares the profile and must still get its own size.
describe("the prompt preset's context size override on the server", () => {
    async function koboldContextLength(
        preset: Record<string, unknown>,
        request: { mode?: LlmRequestBody["mode"]; arg?: Record<string, unknown> } = {},
    ): Promise<number> {
        const { registry, calls } = harness(
            { aiModel: "kobold", koboldURL: "http://kobold.test/", maxContext: 4000, ...preset },
            {},
            () => json({ results: [{ text: "kobold says" }] }),
        );
        const result = await run(registry, { ...body(request.arg), ...(request.mode ? { mode: request.mode } : {}) });
        expect(result).toEqual({ type: "result", response: { type: "success", result: "kobold says" } });
        expect(calls).toHaveLength(1);
        await registry.dispose();
        return (calls[0].body as { max_context_length: number }).max_context_length;
    }
    const on = { maxContextOverride: true, maxContextOverrideSize: 12000 };

    it("a main request gets the override, including a main-mode static request on the main profile", async () => {
        expect(await koboldContextLength(on)).toBe(12000);
        expect(await koboldContextLength(on, { arg: { staticModel: "kobold" } })).toBe(12000);
    });

    it("a sub or auxiliary request and a named-profile request keep the profile's size even on the main profile", async () => {
        expect(await koboldContextLength(on, { mode: "submodel" })).toBe(4000);
        expect(await koboldContextLength(on, { mode: "memory" })).toBe(4000);
        expect(await koboldContextLength(on, { mode: "translate" })).toBe(4000);
        expect(await koboldContextLength(on, { arg: { profileId: "main" } })).toBe(4000);
    });

    it("the override is off, 0 (unset), negative, or not finite: the profile's size", async () => {
        expect(await koboldContextLength({})).toBe(4000);
        expect(await koboldContextLength({ maxContextOverride: false, maxContextOverrideSize: 12000 })).toBe(4000);
        expect(await koboldContextLength({ maxContextOverride: true, maxContextOverrideSize: 0 })).toBe(4000);
        expect(await koboldContextLength({ maxContextOverride: true, maxContextOverrideSize: -3 })).toBe(4000);
        // The stored record is normalized: a non-finite size is the default 0.
        expect(await koboldContextLength({ maxContextOverride: true, maxContextOverrideSize: Infinity })).toBe(4000);
    });
});

describe("Horde's first byte", () => {
    // Horde answers only in a response that ends the request (`requestHorde`'s `watchHorde`): a
    // refused submit at its first chunk; an impossible or finished poll, or a submit or poll whose
    // body cannot be read, at the first chunk it kept, on the layer's clock; nothing for an accepted
    // submit, an unfinished poll, a fetch that fails before any chunk, or a body still being read
    // when the client left. Each case runs observed and unobserved: the terminal event and the fetch
    // sequence must agree (the observer changes nothing about the request).
    const ASYNC = "https://stablehorde.net/api/v2/generate/text/async";
    const STATUS = "https://stablehorde.net/api/v2/generate/text/status/gen-1";
    const accepted = () => json({ id: "gen-1", kudos: 1, message: "" }, 202);
    const finished = () => json({ is_possible: true, done: true, generations: [{ text: "horde says" }] });
    type Seen = [kind: "begin" | "firstByte" | "finish", ...rest: unknown[]];
    type Fetched = { url: string; method: string; at: number };

    /**
     * One Horde request scripted by `answers`, with raw submit/polls and cleanup on the recording
     * transport. The clock reads one more each time from 1000 unless `options.now` is supplied.
     */
    async function runHorde(
        answers: () => (() => Response)[],
        options: { observe?: boolean; now?: () => number } = {},
    ) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let tick = 1000;
        const now = options.now ?? (() => tick++);
        const seen: Seen[] = [];
        const observer: RequestObserver = {
            begin: (request) => void seen.push(["begin", request]),
            firstByte: (requestId, at) => void seen.push(["firstByte", requestId, at]),
            finish: (requestId, end) => void seen.push(["finish", requestId, end]),
        };
        const fetched: Fetched[] = [];
        const queue = answers();
        try {
            const { registry, calls } = harness(
                { aiModel: "horde:::auto" },
                {},
                (call) => {
                    if (call.method === "DELETE") return json({});
                    fetched.push({ url: call.url, method: call.method, at: now() });
                    const next = queue.shift();
                    if (!next) throw new Error("Unexpected Horde fetch");
                    return next();
                },
                options.observe === false ? { now } : { now, observer },
            );
            let settled = false;
            const pending = runRequest(registry, body()).finally(() => (settled = true));
            for (let i = 0; !settled && i < 8; i++) {
                await vi.advanceTimersByTimeAsync(2000);
            }
            const { events } = await pending;
            await registry.dispose();
            const cleanupCalls = calls.filter((call) => call.method === "DELETE");
            return {
                result: terminal(events)[0],
                events,
                fetched,
                calls: cleanupCalls,
                seen,
                kinds: seen.map((entry) => entry[0]),
            };
        } finally {
            vi.useRealTimers();
        }
    }
    /** Both runs of one script; they must agree on the terminal event and the fetch sequence. */
    async function both(answers: () => (() => Response)[]) {
        const observed = await runHorde(answers);
        const unobserved = await runHorde(answers, { observe: false });
        expect(unobserved.result).toEqual(observed.result);
        expect(unobserved.fetched.map(({ url, method }) => [url, method])).toEqual(
            observed.fetched.map(({ url, method }) => [url, method]),
        );
        expect(unobserved.calls.map(({ url, method }) => [url, method])).toEqual(
            observed.calls.map(({ url, method }) => [url, method]),
        );
        expect(unobserved.seen).toEqual([]);
        return observed;
    }
    const status = (seen: Seen[]) => (seen.at(-1)?.[2] as { status: string }).status;
    const firstByteAt = (seen: Seen[]) => seen.find((entry) => entry[0] === "firstByte")?.[2] as number | undefined;

    it("a finished poll is the answer: nothing for the accepted submit or an unfinished poll (one `done` without generations too), the first byte once at the finished poll's first chunk, then a success", async () => {
        const observed = await both(() => [
            accepted,
            () => json({ is_possible: true, done: false }),
            () => json({ is_possible: true, done: true, generations: [] }),
            finished,
        ]);
        expect(observed.result).toEqual({ type: "result", response: { type: "success", result: "horde says" } });
        expect(observed.fetched.map((entry) => entry.url)).toEqual([ASYNC, STATUS, STATUS, STATUS]);
        expect(observed.calls).toEqual([]);
        expect(observed.kinds).toEqual(["begin", "firstByte", "finish"]);
        expect(status(observed.seen)).toBe("success");
        // Kept at the finished poll's first chunk: after that poll's fetch, before the end.
        const at = firstByteAt(observed.seen)!;
        expect(at).toBeGreaterThan(observed.fetched[3].at);
        expect((observed.seen[2][2] as { completedAt: number }).completedAt).toBeGreaterThan(at);
        expect((observed.seen[0][1] as { startedAt: number }).startedAt).toBe(1000);
    });

    it("a response that ends the request reports the first byte it kept: a refused submit, a submit or poll whose body is not JSON (an HTML 502), a poll body of `null`, an impossible generation; a poll whose fetch fails before any chunk reports none", async () => {
        const html = (status: number) =>
            new Response("<html><body>Bad Gateway</body></html>", { status, headers: { "content-type": "text/html" } });
        const cases: [name: string, answers: () => (() => Response)[], terminal: unknown, kinds: Seen[0][]][] = [
            [
                "refused submit",
                () => [() => new Response("insufficient kudos", { status: 401 })],
                { type: "result", response: { type: "fail", result: "insufficient kudos" } },
                ["begin", "firstByte", "finish"],
            ],
            ["accepted submit not JSON", () => [() => html(202)], { type: "error" }, ["begin", "firstByte", "finish"]],
            ["poll not JSON", () => [accepted, () => html(502)], { type: "error" }, ["begin", "firstByte", "finish"]],
            ["poll null", () => [accepted, () => json(null)], { type: "error" }, ["begin", "firstByte", "finish"]],
            [
                "impossible",
                () => [accepted, () => json({ is_possible: false })],
                { type: "result", response: { type: "fail", result: "Response not possible", noRetry: true } },
                ["begin", "firstByte", "finish"],
            ],
            [
                "poll fetch failed",
                () => [
                    accepted,
                    () => {
                        throw new TypeError("fetch failed");
                    },
                ],
                { type: "error", message: expect.stringContaining("fetch failed") },
                ["begin", "finish"],
            ],
        ];
        for (const [name, answers, terminal, kinds] of cases) {
            const observed = await both(answers);
            expect(observed.result, name).toMatchObject(terminal as object);
            expect(observed.kinds, name).toEqual(kinds);
            expect(status(observed.seen), name).toBe("error");
            if (kinds.includes("firstByte")) {
                // The first byte is kept after the raw fetch of the response that ended the request.
                const ending = observed.fetched.at(-1)!;
                expect(firstByteAt(observed.seen), name).toBeGreaterThan(ending.at);
            }
        }
        // Submit and terminal poll log once each; cleanup goes through the transport with logging disabled.
        const impossible = await runHorde(() => [accepted, () => json({ is_possible: false })]);
        expect(impossible.fetched.map(({ url, method }) => [url, method])).toEqual([
            [ASYNC, "POST"],
            [STATUS, "GET"],
        ]);
        expect(impossible.calls).toEqual([
            expect.objectContaining({
                url: STATUS,
                method: "DELETE",
                headers: expect.objectContaining({ apikey: SECRETS.horde }),
            }),
        ]);
        expect(impossible.events.filter((event) => event.type === "log")).toHaveLength(2);
    });

    it.each([
        {
            label: "refused submit",
            submit: () => new Response("refused", { status: 401 }),
            expected: { type: "result", response: { type: "fail", result: "refused" } },
        },
        {
            label: "accepted submit with no ID",
            submit: () => json({}, 202),
            expected: { type: "error", message: "Horde did not return a request id" },
        },
    ])("does not poll or clean up a $label", async ({ submit, expected }) => {
        const { calls, fetched, result } = await runHorde(() => [submit]);
        expect(result).toEqual(expected);
        expect(fetched.map(({ url, method }) => [url, method])).toEqual([[ASYNC, "POST"]]);
        expect(calls).toEqual([]);
    });

    it("reads the layer's clock: a clock at 0 reports 0", async () => {
        const observed = await runHorde(() => [accepted, finished], { now: () => 0 });
        expect(observed.result).toEqual({ type: "result", response: { type: "success", result: "horde says" } });
        expect(observed.seen).toEqual([
            ["begin", expect.objectContaining({ source: "tab", startedAt: 0 })],
            ["firstByte", expect.any(String), 0],
            ["finish", expect.any(String), { status: "success", completedAt: 0 }],
        ]);
    });

    const stopStatus = "https://stablehorde.net/api/v2/generate/text/status/gen%2F1%3Fx";
    const stopAccepted = () => json({ id: "gen/1?x" }, 202);
    function expectCleanup(calls: Call[]) {
        const deletes = calls.filter((call) => call.method === "DELETE");
        expect(deletes).toEqual([
            expect.objectContaining({
                method: "DELETE",
                url: stopStatus,
                headers: expect.objectContaining({ apikey: SECRETS.horde }),
            }),
        ]);
        expect(deletes[0].signal.aborted).toBe(false);
    }

    it.each(["poll sleep", "poll fetch", "acceptance body"] as const)(
        "cleans up the accepted job once when stopped during %s",
        async (stage) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            const controller = new AbortController();
            let reachedBoundary!: () => void;
            let release!: () => void;
            const atBoundary = new Promise<void>((resolve) => (reachedBoundary = resolve));
            const released = new Promise<void>((resolve) => (release = resolve));
            const fetched: [string, string][] = [];
            const { registry, calls } = harness({ aiModel: "horde:::auto" }, {}, async (call) => {
                if (call.method === "DELETE") return json({});
                fetched.push([call.url, call.method]);
                if (call.method === "POST") {
                    if (stage !== "acceptance body") return stopAccepted();
                    return new Response(
                        new ReadableStream<Uint8Array>(
                            {
                                async pull(stream) {
                                    reachedBoundary();
                                    await released;
                                    stream.enqueue(new TextEncoder().encode('{"id":"gen/1?x"}'));
                                    stream.close();
                                },
                            },
                            { highWaterMark: 0 },
                        ),
                        { status: 202 },
                    );
                }
                if (call.method !== "GET" || stage !== "poll fetch") throw new Error("Unexpected Horde fetch");
                reachedBoundary();
                await released;
                return finished();
            });
            try {
                const pending = runRequest(registry, body(), undefined, controller.signal);
                if (stage === "poll sleep") {
                    await vi.advanceTimersByTimeAsync(1999);
                } else {
                    await vi.advanceTimersByTimeAsync(stage === "poll fetch" ? 2000 : 0);
                    await atBoundary;
                }
                expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
                controller.abort();
                expect(terminal((await pending).events)).toEqual([{ type: "error", message: "The client went away" }]);
                if (stage === "acceptance body") expect(calls.filter((call) => call.method === "DELETE")).toEqual([]);
                release();
                await vi.advanceTimersByTimeAsync(6000);
                await registry.dispose();
                expect(fetched).toEqual(
                    stage === "poll fetch"
                        ? [
                              [ASYNC, "POST"],
                              [stopStatus, "GET"],
                          ]
                        : [[ASYNC, "POST"]],
                );
                expectCleanup(calls);
            } finally {
                controller.abort();
                release();
                await registry.dispose();
                vi.useRealTimers();
            }
        },
    );

    it("cleans up once when stopped during a poll body read and drops its pending first-byte observation", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const seen: Seen[] = [];
        const observer: RequestObserver = {
            begin: (request) => void seen.push(["begin", request]),
            firstByte: (requestId, at) => void seen.push(["firstByte", requestId, at]),
            finish: (requestId, end) => void seen.push(["finish", requestId, end]),
        };
        let release!: () => void;
        let pulledAgain!: () => void;
        const chunkTaken = new Promise<void>((resolve) => (pulledAgain = resolve));
        const urls: string[] = [];
        try {
            const { registry, calls } = harness(
                { aiModel: "horde:::auto" },
                {},
                (call) => {
                    if (call.method === "DELETE") return json({});
                    urls.push(call.url);
                    if (call.url.endsWith("/generate/text/async")) {
                        return stopAccepted();
                    }
                    // One chunk, then open until `release`.
                    let pulls = 0;
                    return new Response(
                        new ReadableStream<Uint8Array>({
                            pull(controller) {
                                if (pulls++ === 0) {
                                    controller.enqueue(new TextEncoder().encode("{"));
                                    return;
                                }
                                pulledAgain();
                                return new Promise<void>((resolve) => {
                                    release = () => {
                                        controller.enqueue(new TextEncoder().encode(' "is_possible": false }'));
                                        controller.close();
                                        resolve();
                                    };
                                });
                            },
                        }),
                        { status: 200 },
                    );
                },
                { observer },
            );
            const controller = new AbortController();
            const started = registry.start(body(), controller.signal);
            if (!started.ok) {
                throw new Error(started.error);
            }
            const text = new Response(started.stream).text();
            await vi.advanceTimersByTimeAsync(2000);
            await chunkTaken;
            expect(urls).toEqual([ASYNC, stopStatus]);
            expect(seen.map((entry) => entry[0])).toEqual(["begin"]);
            controller.abort();
            expect(seen.map((entry) => entry[0])).toEqual(["begin", "finish"]);
            expect((seen[1][2] as { status: string }).status).toBe("aborted");
            expect(registry.liveCount()).toBe(0);
            // The body ends after the request did: its interpretation reports nothing.
            release();
            await vi.advanceTimersByTimeAsync(6000);
            expect(await text).toContain("The client went away");
            expect(seen.map((entry) => entry[0])).toEqual(["begin", "finish"]);
            await registry.dispose();
            expect(urls).toEqual([ASYNC, stopStatus]);
            expectCleanup(calls);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("custom model URL dispatch across legacy and local adapters", () => {
    it.each([
        {
            label: "NovelAI",
            id: "xcustom:::nai",
            internalId: "custom-nai",
            url: "https://nai-custom.test/ai/generate",
            expectedUrl: "https://nai-custom.test/ai/generate",
            format: LLMFormat.NovelAI,
            preset: { credentialId: "proxy" },
            response: { output: "nai custom reply" },
            expectedResult: "nai custom reply",
            expectedHeaders: { authorization: `Bearer ${SECRET}` },
            expectedBody: { model: "custom-nai" },
        },
        {
            label: "OobaLegacy",
            id: "xcustom:::ooba-legacy",
            internalId: "ooba-model",
            url: "https://ooba-legacy-custom.test/api/v1/generate",
            expectedUrl: "https://ooba-legacy-custom.test/api/v1/generate",
            format: LLMFormat.OobaLegacy,
            preset: {
                credentialId: "proxy",
                textgenWebUIBlockingURL: "https://global-ooba.test/api/v1/generate",
                textgenWebUIStreamURL: "wss://global-ooba.test/api/v1/stream",
            },
            response: { results: [{ text: "ooba legacy reply" }] },
            expectedResult: "ooba legacy reply",
            expectedHeaders: { "x-api-key": SECRET },
            checkPreview: true,
        },
        {
            label: "Ooba explicit path",
            id: "xcustom:::ooba",
            internalId: "ooba-model",
            url: "https://ooba-custom.test/proxy/completions",
            expectedUrl: "https://ooba-custom.test/proxy/completions",
            format: LLMFormat.Ooba,
            preset: { textgenWebUIBlockingURL: "https://global-ooba.test" },
            response: { choices: [{ text: "ooba reply" }] },
            expectedResult: "ooba reply",
        },
        {
            label: "Ooba origin-only",
            id: "xcustom:::ooba",
            internalId: "ooba-model",
            url: "https://ooba-origin.test",
            expectedUrl: "https://ooba-origin.test/v1/completions",
            format: LLMFormat.Ooba,
            preset: { textgenWebUIBlockingURL: "https://global-ooba.test" },
            response: { choices: [{ text: "ooba reply" }] },
            expectedResult: "ooba reply",
        },
        {
            label: "Kobold origin-only",
            id: "xcustom:::kobold",
            internalId: "kobold-model",
            url: "https://kobold-custom.test",
            expectedUrl: "https://kobold-custom.test/api/v1/generate",
            format: LLMFormat.Kobold,
            preset: { koboldURL: "https://global-kobold.test" },
            response: { results: [{ text: "kobold custom" }] },
            expectedResult: "kobold custom",
        },
        {
            label: "Kobold explicit path",
            id: "xcustom:::kobold",
            internalId: "kobold-model",
            url: "https://kobold-custom.test/custom/generate",
            expectedUrl: "https://kobold-custom.test/custom/generate",
            format: LLMFormat.Kobold,
            preset: { koboldURL: "https://global-kobold.test" },
            response: { results: [{ text: "kobold custom" }] },
            expectedResult: "kobold custom",
        },
        {
            label: "NovelList preview",
            id: "xcustom:::novellist",
            internalId: "novellist-model",
            url: "https://novellist-custom.test/api",
            expectedUrl: "https://novellist-custom.test/api",
            format: LLMFormat.NovelList,
            preset: { credentialId: "proxy" },
            previewOnly: true,
        },
    ])(
        "$label custom model honors its configured custom URL, headers, and preview",
        async ({
            label,
            id,
            internalId,
            url,
            expectedUrl,
            format,
            preset,
            response,
            expectedResult,
            expectedHeaders,
            expectedBody,
            checkPreview,
            previewOnly,
        }) => {
            const records = makeRecords({ preset: { aiModel: id, ...preset } });
            records.customModels = [
                { id, name: `Custom ${label}`, internalId, url, format, flags: [], tokenizer: 0, params: "" },
            ];
            const { registry, calls } = requestHarness(records, () => json(response ?? {}));
            try {
                if (!previewOnly) {
                    const { events } = await runRequest(registry, requestBody());
                    expect(terminal(events)).toEqual([
                        { type: "result", response: { type: "success", result: expectedResult } },
                    ]);
                    expect(calls).toHaveLength(1);
                    expect(calls[0].url).toBe(expectedUrl);
                    if (expectedHeaders) expect(calls[0].headers).toMatchObject(expectedHeaders);
                    if (expectedBody) expect(JSON.parse(calls[0].body)).toMatchObject(expectedBody);
                }
                if (previewOnly || checkPreview) {
                    const { events: previewEvents } = await runRequest(registry, requestBody({ previewBody: true }));
                    const previewResult = terminal(previewEvents)[0] as {
                        response: { type: string; result: string };
                    };
                    expect(previewResult.response.type).toBe("success");
                    expect(JSON.parse(previewResult.response.result).url).toBe(expectedUrl);
                    if (previewOnly) expect(calls).toHaveLength(0);
                }
            } finally {
                await registry.dispose();
            }
        },
    );

    it("Horde custom model submits, polls, and cancels on its configured custom URL", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        let polls = 0;
        const respondHorde = (call: { url: string; method: string }) => {
            if (call.method === "DELETE") {
                return json({});
            }
            if (call.url.endsWith("/generate/text/async")) {
                return json({ id: polls === 0 ? "gen-1" : "gen-2", kudos: 1, message: "" }, 202);
            }
            polls++;
            return json(
                polls === 1
                    ? { is_possible: true, done: true, generations: [{ text: "horde custom" }] }
                    : { is_possible: true, done: false },
            );
        };

        try {
            const originRecords = makeRecords({ preset: { aiModel: "xcustom:::horde-origin", credentialId: "proxy" } });
            originRecords.customModels = [
                {
                    id: "xcustom:::horde-origin",
                    name: "Custom Horde Origin",
                    internalId: "auto",
                    url: "https://horde-custom.test",
                    format: LLMFormat.Horde,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry: originRegistry, calls: originCalls } = requestHarness(originRecords, respondHorde);
            try {
                const pending = runRequest(originRegistry, requestBody({ maxTokens: 32 }));
                await vi.advanceTimersByTimeAsync(2000);
                const { events } = await pending;
                expect(terminal(events)).toEqual([
                    {
                        type: "result",
                        response: { type: "success", result: "horde custom" },
                    },
                ]);
                expect(originCalls[0]).toMatchObject({
                    url: "https://horde-custom.test/api/v2/generate/text/async",
                    method: "POST",
                    headers: expect.objectContaining({ apikey: SECRET }),
                });
                expect(originCalls[1]).toMatchObject({
                    url: "https://horde-custom.test/api/v2/generate/text/status/gen-1",
                    method: "GET",
                });
            } finally {
                await originRegistry.dispose();
            }

            const fullRecords = makeRecords({ preset: { aiModel: "xcustom:::horde-full", credentialId: "proxy" } });
            fullRecords.customModels = [
                {
                    id: "xcustom:::horde-full",
                    name: "Custom Horde Full",
                    internalId: "auto",
                    url: "https://horde-custom.test/sub/api/v2/generate/text/async",
                    format: LLMFormat.Horde,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry: fullRegistry, calls } = requestHarness(fullRecords, respondHorde);
            const abort = new AbortController();
            try {
                const started = fullRegistry.start(requestBody({ maxTokens: 32 }), abort.signal);
                if (!started.ok) {
                    throw new Error(started.error);
                }
                const responseText = new Response(started.stream).text();
                await vi.advanceTimersByTimeAsync(2000);
                expect(calls.map((entry) => entry.url)).toEqual([
                    "https://horde-custom.test/sub/api/v2/generate/text/async",
                    "https://horde-custom.test/sub/api/v2/generate/text/status/gen-2",
                ]);
                abort.abort();
                await responseText;
                expect(calls.some((c) => c.method === "DELETE")).toBe(true);
                expect(
                    calls
                        .filter((c) => c.method === "DELETE")
                        .every((c) => c.url === "https://horde-custom.test/sub/api/v2/generate/text/status/gen-2"),
                ).toBe(true);
            } finally {
                await fullRegistry.dispose();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it("Ollama custom model dispatches to its custom URL with internalId model and Authorization header", async () => {
        for (const url of ["https://ollama-custom.test/api/chat", "https://ollama-custom.test"]) {
            const records = makeRecords({
                preset: {
                    aiModel: "xcustom:::ollama",
                    credentialId: "proxy",
                    ollamaURL: "http://global-ollama.test",
                    ollamaModel: "global-model",
                },
            });
            records.customModels = [
                {
                    id: "xcustom:::ollama",
                    name: "Custom Ollama",
                    internalId: "custom-llama",
                    url,
                    format: LLMFormat.Ollama,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry, calls } = requestHarness(records, () =>
                json({ message: { content: "ollama custom reply" }, done: true }),
            );
            try {
                const { events } = await runRequest(registry, requestBody());
                expect(terminal(events)).toEqual([
                    {
                        type: "result",
                        response: { type: "success", result: "ollama custom reply", model: "xcustom:::ollama" },
                    },
                ]);
                expect(calls).toHaveLength(1);
                const parsedUrl = new URL(calls[0].url);
                expect(parsedUrl.origin).toBe("https://ollama-custom.test");
                expect(parsedUrl.pathname).toBe("/api/chat");
                expect(calls[0].headers.authorization).toBe(`Bearer ${SECRET}`);
                expect(JSON.parse(calls[0].body as string)).toMatchObject({ model: "custom-llama" });

                const { events: previewEvents } = await runRequest(registry, requestBody({ previewBody: true }));
                const previewResult = terminal(previewEvents)[0] as {
                    response: { type: string; result: string };
                };
                expect(previewResult.response.type).toBe("success");
                expect(JSON.parse(previewResult.response.result).url).toBe("https://ollama-custom.test/api/chat");
            } finally {
                await registry.dispose();
            }
        }
    });
});
