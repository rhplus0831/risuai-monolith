// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLMFormat } from "../../../shared/llm.ts";
import type { LlmRequestBody, LlmRequestEvent } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import { createLlmRequests, type LlmRequestsOptions, type RequestObserver } from "../llm/requests.ts";
import { createAdapterRuns, json as adapterJson, prompt } from "./llmProviderAdaptersHarness.ts";
import {
    body as requestBody,
    harness as requestHarness,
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
    respond: (call: Call) => Response,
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
        ui: { autoSuggestPrefix: "" },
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
    const store = {
        readRefs: (refs: { kind: { name: string }; id: string }[]) => ({
            items: refs.map((ref) => ({
                kind: ref.kind.name,
                id: ref.id,
                revision: null,
                data: ref.kind.name === "characters" ? (characters[ref.id] ?? null) : (records[ref.kind.name] ?? null),
            })),
        }),
    } as unknown as ResourceStore;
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
        kinds: { get: (name: string) => ({ name }) } as unknown as ResourceKindRegistry,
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

    it("NovelList: the AIN-formatted text and a multiline answer", async () => {
        const { registry, calls } = harness({ aiModel: "novellist" }, {}, () =>
            json({ data: ["こんにちは」Cara「元気？"] }),
        );
        const result = await run(registry, body({ maxTokens: 50 }));
        expect(result).toMatchObject({ type: "result", response: { type: "multiline" } });
        expect(calls[0]).toMatchObject({
            url: "https://api.tringpt.com//api",
            method: "POST",
            headers: { authorization: `Bearer ${SECRETS.novellist}` },
        });
        expect(calls[0].body).toMatchObject({ length: 50, model: "supertrin" });
        // The AIN text as the client built it: the reformated system line, then the turns.
        expect((calls[0].body as { text: string }).text.startsWith("system: Be brief.")).toBe(true);
        expect((calls[0].body as { text: string }).text).toContain("Hello");
        await registry.dispose();
    });

    it("Horde: the async request with the api key header, then the status polls until the generation is done", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const realFetch = globalThis.fetch;
        const seen: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
        let polls = 0;
        globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
            seen.push({
                url: input,
                method: init.method ?? "GET",
                headers: (init.headers as Record<string, string>) ?? {},
                body: init.body ? JSON.parse(init.body as string) : undefined,
            });
            if (input.endsWith("/generate/text/async")) {
                return json({ id: "gen-1", kudos: 1, message: "" }, 202);
            }
            polls++;
            return json(
                polls < 2
                    ? { is_possible: true, done: false }
                    : { is_possible: true, done: true, generations: [{ text: "horde says" }] },
            );
        }) as typeof fetch;
        try {
            const { registry } = harness({ aiModel: "horde:::auto", maxContext: 2000, top_k: 1, top_p: 0.5 }, {}, () =>
                json({}),
            );
            const pending = run(registry, body({ maxTokens: 17 }));
            await vi.advanceTimersByTimeAsync(2000);
            await vi.advanceTimersByTimeAsync(2000);
            expect(await pending).toEqual({ type: "result", response: { type: "success", result: "horde says" } });
            expect(seen[0]).toMatchObject({
                url: "https://stablehorde.net/api/v2/generate/text/async",
                method: "POST",
                headers: { apikey: SECRETS.horde, "content-type": "application/json" },
                body: {
                    params: { n: 1, max_context_length: 2100, max_length: 17, temperature: 0.6, top_k: 1, top_p: 0.5 },
                    trusted_workers: false,
                },
            });
            expect((seen[0].body as { models?: unknown }).models).toBeUndefined();
            expect(seen.slice(1).map((entry) => entry.url)).toEqual([
                "https://stablehorde.net/api/v2/generate/text/status/gen-1",
                "https://stablehorde.net/api/v2/generate/text/status/gen-1",
            ]);
            await registry.dispose();
        } finally {
            globalThis.fetch = realFetch;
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
        const submit = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("refused", { status: 400 }));
        const { registry } = harness({ aiModel: "horde:::auto", ...disabled }, {}, () => json({}));
        try {
            await run(registry, body());
            expect(submit).toHaveBeenCalledOnce();
            expect(JSON.parse(submit.mock.calls[0][1]!.body as string).params).toEqual({
                n: 1,
                max_context_length: 4100,
                max_length: 250,
                singleline: false,
            });
        } finally {
            submit.mockRestore();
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

describe("caller output token limits on legacy and native routes", () => {
    const ollama = {
        ollamaURL: "http://ollama.test",
        ollamaModel: "llama",
        ollamaCloudModel: "llama",
        ollamaRequestFormat: LLMFormat.Ollama,
    };
    const ooba = { maxContext: 8192, textgenWebUIBlockingURL: "http://ooba.test/api" };
    const ollamaReply = { message: { content: "ok" }, done: true };

    it.each([
        {
            aiModel: "ollama-hosted",
            preset: ollama,
            field: "num_predict",
            parent: "options",
            reply: ollamaReply,
            raw: true,
        },
        { aiModel: "ollama-cloud", preset: ollama, field: "num_predict", parent: "options", reply: ollamaReply },
        { aiModel: "cohere-command-r", field: "max_tokens", reply: { text: "ok" } },
        { aiModel: "horde:::auto", field: "max_length", parent: "params", reply: {}, raw: true },
        { aiModel: "mancer", preset: ooba, field: "max_new_tokens", reply: { results: [{ text: "ok" }] } },
    ])(
        "$aiModel caps $field at the caller's limit and accepts a smaller override",
        async ({ aiModel, preset, field, parent, reply, raw }) => {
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
                const rawBodies: unknown[] = [];
                const { registry, calls } = harness(
                    { aiModel, maxResponse: 250, ...preset },
                    { applyAdditionalParamsToAll: true, additionalParams },
                    () => json(reply),
                );
                const realFetch = globalThis.fetch;
                if (raw) {
                    globalThis.fetch = (async (_input: unknown, init: RequestInit = {}) => {
                        rawBodies.push(JSON.parse(init.body as string));
                        // A refused Horde submit records the body without starting the poll loop.
                        return horde ? new Response("refused", { status: 400 }) : json(reply);
                    }) as typeof fetch;
                }
                try {
                    expect(await run(registry, body({ maxTokens: 17 }))).toMatchObject({
                        type: "result",
                        response: { type: horde ? "fail" : "success" },
                    });
                    const bodies = raw ? rawBodies : calls.map((call) => call.body);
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
                    globalThis.fetch = realFetch;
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
        const realFetch = globalThis.fetch;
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
        globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
            fetched.push({ url: input, method: init.method ?? "GET", at: now() });
            const next = queue.shift();
            if (!next) throw new Error("Unexpected raw Horde fetch");
            return next();
        }) as typeof fetch;
        try {
            const { registry, calls } = harness(
                { aiModel: "horde:::auto" },
                {},
                () => json({}),
                options.observe === false ? { now } : { now, observer },
            );
            let settled = false;
            const pending = runRequest(registry, body()).finally(() => (settled = true));
            for (let i = 0; !settled && i < 8; i++) {
                await vi.advanceTimersByTimeAsync(2000);
            }
            const { events } = await pending;
            await registry.dispose();
            return { result: terminal(events)[0], events, fetched, calls, seen, kinds: seen.map((entry) => entry[0]) };
        } finally {
            globalThis.fetch = realFetch;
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
                { type: "error", message: "fetch failed" },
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
        // Cleanup goes through the transport with its cleanup logging disabled.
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
        expect(impossible.events.filter((event) => event.type === "log")).toEqual([]);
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
        expect(calls).toEqual([
            expect.objectContaining({
                method: "DELETE",
                url: stopStatus,
                headers: expect.objectContaining({ apikey: SECRETS.horde }),
            }),
        ]);
        expect(calls[0].signal.aborted).toBe(false);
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
            const realFetch = globalThis.fetch;
            globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
                const method = init.method ?? "GET";
                fetched.push([url, method]);
                if (method === "POST") {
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
                if (method !== "GET" || stage !== "poll fetch") throw new Error("Unexpected raw Horde fetch");
                reachedBoundary();
                await released;
                return finished();
            }) as typeof fetch;
            const { registry, calls } = harness({ aiModel: "horde:::auto" }, {}, () => json({}));
            try {
                const pending = runRequest(registry, body(), undefined, controller.signal);
                if (stage === "poll sleep") {
                    await vi.advanceTimersByTimeAsync(1999);
                } else {
                    await vi.advanceTimersByTimeAsync(stage === "poll fetch" ? 2000 : 0);
                    await atBoundary;
                }
                expect(calls).toEqual([]);
                controller.abort();
                expect(terminal((await pending).events)).toEqual([{ type: "error", message: "The client went away" }]);
                if (stage === "acceptance body") expect(calls).toEqual([]);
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
                globalThis.fetch = realFetch;
            }
        },
    );

    it("cleans up once when stopped during a poll body read and drops its pending first-byte observation", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const realFetch = globalThis.fetch;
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
        globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
            urls.push(input);
            if (input.endsWith("/generate/text/async")) {
                return stopAccepted();
            }
            if (init.method === "DELETE") throw new Error("Unexpected raw Horde DELETE");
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
        }) as typeof fetch;
        try {
            const { registry, calls } = harness({ aiModel: "horde:::auto" }, {}, () => json({}), { observer });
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
            expect(registry.liveIds()).toEqual([]);
            // The body ends after the request did: its interpretation reports nothing.
            release();
            await vi.advanceTimersByTimeAsync(6000);
            expect(await text).toContain("The client went away");
            expect(seen.map((entry) => entry[0])).toEqual(["begin", "finish"]);
            await registry.dispose();
            expect(urls).toEqual([ASYNC, stopStatus]);
            expectCleanup(calls);
        } finally {
            globalThis.fetch = realFetch;
            vi.useRealTimers();
        }
    });
});

describe("custom model URL dispatch across legacy and local adapters", () => {
    it("NovelAI custom model posts to its configured custom URL instead of novelai.net", async () => {
        const records = makeRecords({ preset: { aiModel: "xcustom:::nai", credentialId: "proxy" } });
        records.customModels = [
            {
                id: "xcustom:::nai",
                name: "Custom NAI",
                internalId: "custom-nai",
                url: "https://nai-custom.test/ai/generate",
                format: LLMFormat.NovelAI,
                flags: [],
                tokenizer: 0,
                params: "",
            },
        ];
        const { registry, calls } = requestHarness(records, () => json({ output: "nai custom reply" }));
        try {
            const { events } = await runRequest(registry, requestBody());
            expect(terminal(events)).toEqual([
                { type: "result", response: { type: "success", result: "nai custom reply" } },
            ]);
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe("https://nai-custom.test/ai/generate");
            expect(calls[0].headers.authorization).toBe(`Bearer ${SECRET}`);
            expect(JSON.parse(calls[0].body)).toMatchObject({ model: "custom-nai" });
        } finally {
            await registry.dispose();
        }
    });

    it("Horde custom model submits, polls, and cancels on its configured custom URL", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const realFetch = globalThis.fetch;
        const seen: { url: string; method: string; headers: Record<string, string> }[] = [];
        let polls = 0;
        globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            seen.push({
                url,
                method: init.method ?? "GET",
                headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)),
            });
            if (url.endsWith("/generate/text/async")) {
                return json({ id: polls === 0 ? "gen-1" : "gen-2", kudos: 1, message: "" }, 202);
            }
            polls++;
            return json(
                polls === 1
                    ? { is_possible: true, done: true, generations: [{ text: "horde custom" }] }
                    : { is_possible: true, done: false },
            );
        }) as typeof fetch;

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
            const { registry: originRegistry } = requestHarness(originRecords, () => json({}));
            try {
                const pending = runRequest(originRegistry, requestBody({ maxTokens: 32 }));
                await vi.advanceTimersByTimeAsync(2000);
                const { events } = await pending;
                expect(terminal(events)).toEqual([
                    { type: "result", response: { type: "success", result: "horde custom" } },
                ]);
                expect(seen[0]).toMatchObject({
                    url: "https://horde-custom.test/api/v2/generate/text/async",
                    method: "POST",
                    headers: expect.objectContaining({ apikey: SECRET }),
                });
                expect(seen[1]).toMatchObject({
                    url: "https://horde-custom.test/api/v2/generate/text/status/gen-1",
                    method: "GET",
                });
            } finally {
                await originRegistry.dispose();
            }

            seen.length = 0;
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
            const { registry: fullRegistry, calls } = requestHarness(fullRecords, () => json({}));
            const abort = new AbortController();
            try {
                const started = fullRegistry.start(requestBody({ maxTokens: 32 }), abort.signal);
                if (!started.ok) {
                    throw new Error(started.error);
                }
                const responseText = new Response(started.stream).text();
                await vi.advanceTimersByTimeAsync(2000);
                expect(seen.map((entry) => entry.url)).toEqual([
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
            globalThis.fetch = realFetch;
            vi.useRealTimers();
        }
    });

    it("OobaLegacy custom model uses its configured custom URL and key instead of global settings", async () => {
        const records = makeRecords({
            preset: {
                aiModel: "xcustom:::ooba-legacy",
                credentialId: "proxy",
                textgenWebUIBlockingURL: "https://global-ooba.test/api/v1/generate",
                textgenWebUIStreamURL: "wss://global-ooba.test/api/v1/stream",
            },
        });
        records.customModels = [
            {
                id: "xcustom:::ooba-legacy",
                name: "Custom OobaLegacy",
                internalId: "ooba-model",
                url: "https://ooba-legacy-custom.test/api/v1/generate",
                format: LLMFormat.OobaLegacy,
                flags: [],
                tokenizer: 0,
                params: "",
            },
        ];
        const { registry, calls } = requestHarness(records, () => json({ results: [{ text: "ooba legacy reply" }] }));
        try {
            const { events } = await runRequest(registry, requestBody());
            expect(terminal(events)).toEqual([
                { type: "result", response: { type: "success", result: "ooba legacy reply" } },
            ]);
            expect(calls).toHaveLength(1);
            expect(calls[0].url).toBe("https://ooba-legacy-custom.test/api/v1/generate");
            expect(calls[0].headers["x-api-key"]).toBe(SECRET);

            const { events: previewEvents } = await runRequest(registry, requestBody({ previewBody: true }));
            const previewResult = terminal(previewEvents)[0] as {
                response: { type: string; result: string };
            };
            expect(previewResult.response.type).toBe("success");
            expect(JSON.parse(previewResult.response.result).url).toBe(
                "https://ooba-legacy-custom.test/api/v1/generate",
            );
        } finally {
            await registry.dispose();
        }
    });

    it("Ooba custom model honors both explicit paths and origin-only custom URLs", async () => {
        const cases = [
            {
                url: "https://ooba-custom.test/proxy/completions",
                expected: "https://ooba-custom.test/proxy/completions",
            },
            {
                url: "https://ooba-origin.test",
                expected: "https://ooba-origin.test/v1/completions",
            },
        ];
        for (const { url, expected } of cases) {
            const records = makeRecords({
                preset: {
                    aiModel: "xcustom:::ooba",
                    textgenWebUIBlockingURL: "https://global-ooba.test",
                },
            });
            records.customModels = [
                {
                    id: "xcustom:::ooba",
                    name: "Custom Ooba",
                    internalId: "ooba-model",
                    url,
                    format: LLMFormat.Ooba,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry, calls } = requestHarness(records, () => json({ choices: [{ text: "ooba reply" }] }));
            try {
                const { events } = await runRequest(registry, requestBody());
                expect(terminal(events)).toEqual([
                    { type: "result", response: { type: "success", result: "ooba reply" } },
                ]);
                expect(calls).toHaveLength(1);
                expect(calls[0].url).toBe(expected);
            } finally {
                await registry.dispose();
            }
        }
    });

    it("Kobold custom model honors both origin-only and explicit-path custom URLs", async () => {
        const cases = [
            {
                url: "https://kobold-custom.test",
                expected: "https://kobold-custom.test/api/v1/generate",
            },
            {
                url: "https://kobold-custom.test/custom/generate",
                expected: "https://kobold-custom.test/custom/generate",
            },
        ];
        for (const { url, expected } of cases) {
            const records = makeRecords({
                preset: {
                    aiModel: "xcustom:::kobold",
                    koboldURL: "https://global-kobold.test",
                },
            });
            records.customModels = [
                {
                    id: "xcustom:::kobold",
                    name: "Custom Kobold",
                    internalId: "kobold-model",
                    url,
                    format: LLMFormat.Kobold,
                    flags: [],
                    tokenizer: 0,
                    params: "",
                },
            ];
            const { registry, calls } = requestHarness(records, () => json({ results: [{ text: "kobold custom" }] }));
            try {
                const { events } = await runRequest(registry, requestBody());
                expect(terminal(events)).toEqual([
                    { type: "result", response: { type: "success", result: "kobold custom" } },
                ]);
                expect(calls).toHaveLength(1);
                expect(calls[0].url).toBe(expected);
            } finally {
                await registry.dispose();
            }
        }
    });

    it("Ollama custom model dispatches to its custom URL with internalId model and Authorization header", async () => {
        const realFetch = globalThis.fetch;
        const seen: { url: string; headers: Record<string, string>; body: unknown }[] = [];
        globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const rawBody =
                typeof init.body === "string"
                    ? init.body
                    : init.body instanceof Uint8Array
                      ? new TextDecoder().decode(init.body)
                      : "";
            seen.push({
                url,
                headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)),
                body: rawBody ? JSON.parse(rawBody) : undefined,
            });
            return json({ message: { content: "ollama custom reply" }, done: true });
        }) as typeof fetch;

        try {
            for (const url of ["https://ollama-custom.test/api/chat", "https://ollama-custom.test"]) {
                seen.length = 0;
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
                const { registry } = requestHarness(records, () => json({}));
                try {
                    const { events } = await runRequest(registry, requestBody());
                    expect(terminal(events)).toEqual([
                        {
                            type: "result",
                            response: { type: "success", result: "ollama custom reply", model: "xcustom:::ollama" },
                        },
                    ]);
                    expect(seen).toHaveLength(1);
                    const parsedUrl = new URL(seen[0].url);
                    expect(parsedUrl.origin).toBe("https://ollama-custom.test");
                    expect(parsedUrl.pathname).toBe("/api/chat");
                    expect(seen[0].headers.authorization).toBe(`Bearer ${SECRET}`);
                    expect(seen[0].body).toMatchObject({ model: "custom-llama" });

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
        } finally {
            globalThis.fetch = realFetch;
        }
    });

    it("NovelList custom model previewBody reports its configured custom URL", async () => {
        const records = makeRecords({ preset: { aiModel: "xcustom:::novellist", credentialId: "proxy" } });
        records.customModels = [
            {
                id: "xcustom:::novellist",
                name: "Custom NovelList",
                internalId: "novellist-model",
                url: "https://novellist-custom.test/api",
                format: LLMFormat.NovelList,
                flags: [],
                tokenizer: 0,
                params: "",
            },
        ];
        const { registry, calls } = requestHarness(records, () => json({}));
        try {
            const { events } = await runRequest(registry, requestBody({ previewBody: true }));
            const previewResult = terminal(events)[0] as {
                response: { type: string; result: string };
            };
            expect(previewResult.response.type).toBe("success");
            expect(JSON.parse(previewResult.response.result).url).toBe("https://novellist-custom.test/api");
            expect(calls).toHaveLength(0);
        } finally {
            await registry.dispose();
        }
    });
});
