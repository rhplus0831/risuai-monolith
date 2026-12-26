// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { LLMFlags, LLMFormat, LLMProvider, LLMTokenizer } from "../../../shared/llm.ts";
import { resolveModelInfo } from "../../../shared/llm/models.ts";
import { preserveNoFallback } from "../../../shared/llm/request.ts";
import { normalizePersonas } from "../../../shared/personas.ts";
import { normalizeModelPresets, normalizeModelProfiles, normalizePresets } from "../../../shared/presets.ts";
import { normalizeLlmSecrets } from "../data/normalize/llmSecrets.ts";
import { normalizeProviders } from "../data/normalize/providers.ts";
import type { RequestContext } from "../llm/context.ts";
import { requestOpenAIResponseAPI as responsesFromRequests } from "../llm/openAI/requests.ts";
import { requestOpenAIResponseAPI } from "../llm/openAI/responses.ts";
import { requestChatDataOuter } from "../llm/outer.ts";
import {
    enforceOutputTokenCap as enforceFromRequest,
    isOutputTokenCap as isCapFromRequest,
    requestChatDataMain,
    type RequestDataArgumentExtended,
} from "../llm/request.ts";
import { loadRequestDb, type RequestDb } from "../llm/settings.ts";
import { enforceOutputTokenCap, invalidOutputTokenCap, isOutputTokenCap } from "../llm/shared.ts";
import { createAdapterRuns, json, prompt, sse } from "./llmProviderAdaptersHarness.ts";
import {
    body as requestBody,
    fakeStore,
    harness as requestHarness,
    kinds,
    makeRecords,
    run as runRequest,
    terminal,
} from "./llmRequestsHarness.ts";

// Output-token cap validation, clamping, invalid-cap refusal semantics (`withNoFallback`),
// public re-export identity, and Responses API absent/invalid cap behavior.

describe("output-token cap helpers and public exports", () => {
    it("preserves public re-export identity across request and OpenAI modules", () => {
        expect(isCapFromRequest).toBe(isOutputTokenCap);
        expect(enforceFromRequest).toBe(enforceOutputTokenCap);
        expect(responsesFromRequests).toBe(requestOpenAIResponseAPI);
    });

    it("accepts only positive safe integers in isOutputTokenCap", () => {
        for (const valid of [1, 17, 4096, Number.MAX_SAFE_INTEGER]) {
            expect(isOutputTokenCap(valid), String(valid)).toBe(true);
        }
        for (const invalid of [
            0,
            -1,
            -100,
            1.5,
            Number.NaN,
            Number.POSITIVE_INFINITY,
            Number.NEGATIVE_INFINITY,
            Number.MAX_SAFE_INTEGER + 1,
            undefined,
            null,
            "17",
            true,
            {},
            [],
        ]) {
            expect(isOutputTokenCap(invalid), String(invalid)).toBe(false);
        }
    });

    it("enforces top-level and nested caps while restoring missing or invalid values", () => {
        const lower: Record<string, unknown> = { max_tokens: 10 };
        enforceOutputTokenCap(lower, "max_tokens", 17);
        expect(lower.max_tokens).toBe(10);

        const higher: Record<string, unknown> = { max_tokens: 999 };
        enforceOutputTokenCap(higher, "max_tokens", 17);
        expect(higher.max_tokens).toBe(17);

        for (const bad of [undefined, null, 0, -5, 2.5, Number.NaN, "10"]) {
            const body: Record<string, unknown> = { max_tokens: bad };
            enforceOutputTokenCap(body, "max_tokens", 17);
            expect(body.max_tokens, String(bad)).toBe(17);
        }

        const nested: Record<string, unknown> = { options: { num_predict: 999, temperature: 0.25 } };
        enforceOutputTokenCap(nested, "num_predict", 17, "options");
        expect(nested.options).toEqual({ num_predict: 17, temperature: 0.25 });

        for (const badParent of [undefined, null, "broken", 42, [1, 2]]) {
            const body: Record<string, unknown> = { options: badParent };
            enforceOutputTokenCap(body, "num_predict", 17, "options");
            expect(body.options, String(badParent)).toEqual({ num_predict: 17 });
        }
    });

    it("keeps invalidOutputTokenCap non-retryable with non-enumerable noFallback", () => {
        expect(invalidOutputTokenCap).toEqual({
            type: "fail",
            result: "maxTokens must be a positive safe integer",
            noRetry: true,
        });
        expect((invalidOutputTokenCap as { noFallback?: boolean }).noFallback).toBe(true);
        expect(Object.getOwnPropertyDescriptor(invalidOutputTokenCap, "noFallback")).toEqual({
            value: true,
            writable: false,
            enumerable: false,
            configurable: true,
        });
        expect(Object.keys(invalidOutputTokenCap)).toEqual(["type", "result", "noRetry"]);
        expect(JSON.parse(JSON.stringify(invalidOutputTokenCap))).toEqual({
            type: "fail",
            result: "maxTokens must be a positive safe integer",
            noRetry: true,
        });

        const copied = preserveNoFallback(invalidOutputTokenCap, { ...invalidOutputTokenCap });
        expect((copied as { noFallback?: boolean }).noFallback).toBe(true);
        expect(Object.keys(copied)).toEqual(["type", "result", "noRetry"]);
    });
});

describe("invalid output-token caps on legacy and native routes", () => {
    const ooba = { maxContext: 8192, textgenWebUIBlockingURL: "http://ooba.test/api" };
    const ollama = { ollamaURL: "http://ollama.test", ollamaModel: "llama", ollamaCloudModel: "llama" };

    function directRequestContext(aiModel: string, preset: Record<string, unknown>) {
        const fetchBuffered = vi.fn(() => {
            throw new Error("unexpected upstream buffered fetch");
        });
        const fetchStream = vi.fn(() => {
            throw new Error("unexpected upstream stream fetch");
        });
        const records = {
            providers: normalizeProviders({ requestRetrys: 0 }),
            llmSecrets: normalizeLlmSecrets({
                cohereAPIKey: "cohere-key",
                ollamaApiKey: "ollama-key",
                hordeConfig: { apiKey: "horde-key", model: "", softPrompt: "" },
            }),
            customModels: [],
            credentials: [],
            presets: normalizePresets([{ id: "p", name: "p", maxResponse: 250, temperature: 60, ...preset }]),
            modelProfiles: normalizeModelProfiles([{ id: "main", name: "main", ...preset, modelId: aiModel }]),
            modelPresets: normalizeModelPresets([
                { id: "m", name: "m", mainSlot: { profileId: "main" }, subSlot: { profileId: "main" } },
            ]),
            personas: normalizePersonas([{ id: "u", name: "Uma" }]),
        };
        const store = fakeStore({ ...records, characters: { c: { chaId: "c", name: "Cara" } } });
        const loaded = loadRequestDb(store, kinds, {
            presetId: "p",
            modelPresetId: "m",
            personaId: "u",
            selectedPersonaId: "u",
            selectedCharacterId: "c",
            speakerId: null,
        });
        const db = loaded.db;
        const ctx: RequestContext = {
            db,
            selectedCharacterName: loaded.selectedCharacterName,
            speakerName: loaded.speakerName,
            userName: loaded.userName,
            signal: new AbortController().signal,
            transport: { fetchBuffered, fetchStream, addLog: vi.fn(() => 0) },
            alertError: vi.fn(),
            redactText: (text) => text,
            tokenizeNum: async () => [],
            strongBan: async (_text, bias) => bias,
            parseCbs: async (text) => text,
            tools: { call: vi.fn(), encode: vi.fn(), decode: vi.fn() },
            inlays: {
                saveSignature: async (id) => id,
                writeImage: async (image) => image.id,
                setAsset: async () => {},
            },
            intercept: async (body) => body,
            supportsInlayImage: () => false,
            getModelInfo: (id, profile = db) =>
                resolveModelInfo(id, {
                    enableCustomFlags: profile.enableCustomFlags,
                    customFlags: profile.customFlags,
                    customModels: db.customModels,
                    extraModels: [],
                    pluginModels: db.pluginModels,
                }),
            vertexAccessToken: async () => "",
            registerClaudeObserver: () => {},
        };
        return { ctx, fetchBuffered, fetchStream };
    }

    const routes = [
        { aiModel: "mancer", preset: ooba },
        { aiModel: "ollama-hosted", preset: ollama },
        { aiModel: "ollama-cloud", preset: { ...ollama, ollamaRequestFormat: LLMFormat.Ollama } },
        { aiModel: "cohere-command-r", preset: {} },
        { aiModel: "horde:::auto", preset: {} },
    ] as const;

    it.each(routes)(
        "$aiModel refuses invalid maxTokens without upstream fetch or outer fallback",
        async ({ aiModel, preset }) => {
            for (const badCap of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
                const { ctx, fetchBuffered, fetchStream } = directRequestContext(aiModel, preset);
                const result = await requestChatDataMain({ ...prompt(), maxTokens: badCap }, "model", ctx);
                expect(result, `${aiModel} cap=${String(badCap)}`).toBe(invalidOutputTokenCap);
                expect((result as { noFallback?: boolean }).noFallback).toBe(true);
                expect(fetchBuffered).not.toHaveBeenCalled();
                expect(fetchStream).not.toHaveBeenCalled();
            }

            // Outer retry/fallback loop must neither retry nor switch to fallbackProfileId.
            const attempts: (string | undefined)[] = [];
            const reportRetry = vi.fn();
            const { ctx, fetchBuffered, fetchStream } = directRequestContext(aiModel, preset);
            const outer = await requestChatDataOuter({ ...prompt(), maxTokens: 0 }, "memory", {
                db: {
                    ...ctx.db,
                    requestRetrys: 2,
                    antiServerOverloads: false,
                },
                signal: new AbortController().signal,
                fallbackProfileId: "fallback-profile",
                reportRetry,
                attempt: async (attemptArg) => {
                    attempts.push(attemptArg.profileId);
                    return requestChatDataMain(attemptArg, "memory", ctx);
                },
            });
            expect(outer).toBe(invalidOutputTokenCap);
            expect((outer as { noFallback?: boolean }).noFallback).toBe(true);
            expect(attempts).toEqual([undefined]);
            expect(reportRetry).not.toHaveBeenCalled();
            expect(fetchBuffered).not.toHaveBeenCalled();
            expect(fetchStream).not.toHaveBeenCalled();
        },
    );

    it.each(routes)(
        "$aiModel emits SSE result with noFallback: true for invalid maxTokens",
        async ({ aiModel, preset }) => {
            const records = makeRecords({ preset: { aiModel, maxResponse: 250, ...preset } });
            const { registry, calls } = requestHarness(records, () => {
                throw new Error("unexpected upstream call");
            });
            try {
                const { events } = await runRequest(registry, requestBody({ maxTokens: 0 }));
                expect(terminal(events)).toEqual([
                    {
                        type: "result",
                        response: {
                            type: "fail",
                            result: "maxTokens must be a positive safe integer",
                            noRetry: true,
                        },
                        noFallback: true,
                    },
                ]);
                expect(calls).toEqual([]);
            } finally {
                await registry.dispose();
            }
        },
    );
});

describe("OpenAI Responses API output-token cap handling", () => {
    function directArg(
        overrides: {
            maxTokens?: number;
            additionalParams?: [string, string][];
            useStreaming?: boolean;
        } = {},
    ) {
        const fetchBuffered = vi.fn().mockResolvedValue({ ok: true, status: 200, data: { output_text: "ok" } });
        const fetchStream = vi.fn().mockImplementation(async () => {
            const encoder = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"ok"}\n\n'));
                    controller.close();
                },
            });
            return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
        });
        const db = {
            additionalParams: overrides.additionalParams ?? [],
            applyAdditionalParamsToAll: (overrides.additionalParams?.length ?? 0) > 0,
            autofillRequestUrl: false,
            customModels: [],
            gptVisionQuality: "high",
            jsonSchema: "",
            jsonSchemaEnabled: false,
            localNetworkMode: false,
            modelTools: [],
            newOAIHandle: true,
            nanogptKey: "",
            nanogptProvider: "",
            nanogptRequestModel: "",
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
        };
        const ctx: RequestContext = {
            db: db as unknown as RequestDb,
            selectedCharacterName: null,
            speakerName: null,
            userName: "User",
            signal: new AbortController().signal,
            transport: { fetchBuffered, fetchStream, addLog: vi.fn(() => 0) },
            alertError: vi.fn(),
            redactText: (text) => text,
            tokenizeNum: async () => [],
            strongBan: async (_text, bias) => bias,
            parseCbs: async (text) => text,
            tools: { call: vi.fn(), encode: vi.fn(), decode: vi.fn() },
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
        const arg = {
            ctx,
            aiModel: "gpt-5-response-api",
            bias: {},
            biasString: [],
            formated: [{ role: "user", content: "Hello" }],
            maxTokens: overrides.maxTokens,
            mode: "model",
            useStreaming: overrides.useStreaming ?? false,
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
        } as unknown as RequestDataArgumentExtended;
        return { arg, fetchBuffered, fetchStream };
    }

    it.each([false, true])(
        "skips output-token cap enforcement when arg.maxTokens is absent or invalid (streaming=%s)",
        async (useStreaming) => {
            for (const maxTokens of [undefined, 0, -1, 1.5, Number.NaN]) {
                const { arg, fetchBuffered, fetchStream } = directArg({
                    maxTokens,
                    additionalParams: [["max_output_tokens", "999"]],
                    useStreaming,
                });
                const res = await requestOpenAIResponseAPI(arg);
                expect(res.type, `maxTokens=${String(maxTokens)}`).toBe(useStreaming ? "streaming" : "success");
                if (res.type === "streaming") {
                    const reader = res.result.getReader();
                    while (!(await reader.read()).done) {}
                    expect(fetchStream).toHaveBeenCalledTimes(1);
                    expect(JSON.parse(fetchStream.mock.calls[0][1].body as string).max_output_tokens).toBe(999);
                } else {
                    expect(fetchBuffered).toHaveBeenCalledTimes(1);
                    expect(fetchBuffered.mock.calls[0][1].body.max_output_tokens).toBe(999);
                }
            }

            // Absent maxTokens without override omits max_output_tokens rather than returning invalidOutputTokenCap.
            const { arg, fetchBuffered, fetchStream } = directArg({ maxTokens: undefined, useStreaming });
            const res = await requestOpenAIResponseAPI(arg);
            expect(res.type).toBe(useStreaming ? "streaming" : "success");
            if (res.type === "streaming") {
                const reader = res.result.getReader();
                while (!(await reader.read()).done) {}
                expect(JSON.parse(fetchStream.mock.calls[0][1].body as string)).not.toHaveProperty("max_output_tokens");
            } else {
                expect(fetchBuffered.mock.calls[0][1].body.max_output_tokens).toBeUndefined();
            }
        },
    );

    it.each([false, true])(
        "clamps max_output_tokens through requestChatDataMain when maxTokens is valid (streaming=%s)",
        async (stream) => {
            const { run } = createAdapterRuns({ next: 0 });
            const { result, calls } = await run({
                settings: {
                    preset: { aiModel: "gpt-5-response-api", maxResponse: 500 },
                    providers: {
                        applyAdditionalParamsToAll: true,
                        additionalParams: [["max_output_tokens", "999"]],
                    },
                },
                arg: { ...prompt(), maxTokens: 321, forceStreaming: stream },
                upstream: () =>
                    stream ? sse([{ type: "response.output_text.delta", delta: "ok" }]) : json({ output_text: "ok" }),
            });
            expect(result).toEqual(stream ? { type: "streaming" } : { type: "success", result: "ok" });
            expect(calls).toHaveLength(1);
            expect(calls[0].body).toMatchObject({ stream, max_output_tokens: 321 });
        },
    );
});
