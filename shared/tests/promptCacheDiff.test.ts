// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LLMFormat } from "../llm.ts";
import { BASE_LLM_MODELS } from "../llm/models.ts";
import {
    calculateGenerationCost,
    formatUsd,
    matchReverseProxyProfileRates,
    normalizeEndpointForMatch,
    resolveModelPricing,
    reverseProxyProfilePrices,
} from "../llm/pricing.ts";
import { normalizeModelProfile } from "../presets.ts";
import type { MessageTokenUsage } from "../llm/usage.ts";
import {
    cacheHitRate,
    isMessageTokenUsage,
    mergeTokenUsages,
    reportsCacheRead,
    parseAnthropicUsage,
    parseGeminiUsageMetadata,
    parseOpenAIUsage,
} from "../llm/usage.ts";
import {
    analyzePromptCacheDiff,
    chunkTokenTexts,
    computeCacheTokenBreakdown,
    extractBaselinePrefixSplit,
    normalizeWirePayload,
} from "../promptCacheDiff.ts";

describe("shared/llm/usage", () => {
    it("tells a cache read count the provider left out from an explicit 0", () => {
        const openAiOmitted = parseOpenAIUsage({ prompt_tokens: 2_000, completion_tokens: 500 });
        expect(openAiOmitted).toMatchObject({ inputTokens: 2_000, cacheReadTokens: 0, cacheReadReported: false });
        expect(cacheHitRate(openAiOmitted)).toBeNull();
        const openAiZero = parseOpenAIUsage({
            prompt_tokens: 2_000,
            completion_tokens: 500,
            prompt_tokens_details: { cached_tokens: 0 },
        });
        expect(openAiZero?.cacheReadReported).toBe(true);
        expect(cacheHitRate(openAiZero)).toBe(0);
        // DeepSeek's own field counts as a report.
        const deepSeek = parseOpenAIUsage({ prompt_tokens: 2_000, completion_tokens: 5, prompt_cache_hit_tokens: 0 });
        expect(deepSeek?.cacheReadReported).toBe(true);

        const anthropicOmitted = parseAnthropicUsage({ input_tokens: 900, output_tokens: 10 });
        expect(anthropicOmitted).toMatchObject({ cacheReadTokens: 0, cacheReadReported: false });
        expect(cacheHitRate(anthropicOmitted)).toBeNull();
        expect(
            parseAnthropicUsage({ input_tokens: 900, output_tokens: 10, cache_read_input_tokens: 0 })
                ?.cacheReadReported,
        ).toBe(true);
        // Gemini leaves its count out when nothing was read, so a missing one is 0.
        expect(parseGeminiUsageMetadata({ promptTokenCount: 900, candidatesTokenCount: 10 })?.cacheReadReported).toBe(
            true,
        );

        // One exchange without a count leaves a tool loop's reads unknown.
        expect(mergeTokenUsages([openAiZero!, openAiOmitted!])).toMatchObject({ cacheReadReported: false });
        expect(mergeTokenUsages([openAiZero!, openAiZero!])?.cacheReadReported).toBe(true);
        expect(isMessageTokenUsage(openAiOmitted)).toBe(true);
        expect(isMessageTokenUsage({ ...openAiZero, cacheReadReported: "yes" })).toBe(false);
    });

    it("reads usage stored before the mark as counted only when it holds reads, so its 0 is unknown", () => {
        // As the earlier parsers stored it: no mark, and a 0 that may stand for a count left out.
        const stored = (cacheReadTokens: number) =>
            JSON.parse(
                JSON.stringify({
                    inputTokens: 5_100,
                    uncachedInputTokens: 5_100 - cacheReadTokens,
                    cacheReadTokens,
                    outputTokens: 10,
                    totalTokens: 5_110,
                    calls: 1,
                    source: "provider",
                }),
            ) as unknown;
        const zero = stored(0);
        const read = stored(5_000);
        expect(isMessageTokenUsage(zero) && isMessageTokenUsage(read)).toBe(true);
        if (!isMessageTokenUsage(zero) || !isMessageTokenUsage(read)) return;
        expect(reportsCacheRead(zero)).toBe(false);
        expect(cacheHitRate(zero)).toBeNull();
        expect(reportsCacheRead(read)).toBe(true);
        expect(cacheHitRate(read)).toBeCloseTo(5_000 / 5_100);
        expect(mergeTokenUsages([read, zero])?.cacheReadReported).toBe(false);

        const body = JSON.stringify({ system: [{ type: "text", text: "Rules" }], messages: [] });
        const input = (usage: MessageTokenUsage) => ({
            provider: "Anthropic",
            modelId: "claude-sonnet-4",
            wireBody: body,
            usage,
        });
        expect(analyzePromptCacheDiff(input(read), input(zero)).diagnosis).toMatchObject({
            cause: "prefix_matched",
            cacheHit: false,
            hitRate: null,
        });
        expect(analyzePromptCacheDiff(input(zero), input(read)).diagnosis).toMatchObject({ cause: "cache_hit" });
    });

    it("parses Gemini usageMetadata including cached and thinking tokens", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 10_000,
            cachedContentTokenCount: 8_000,
            candidatesTokenCount: 400,
            thoughtsTokenCount: 600,
            totalTokenCount: 11_000,
        });
        expect(usage).toEqual({
            inputTokens: 10_000,
            uncachedInputTokens: 2_000,
            cacheReadTokens: 8_000,
            outputTokens: 400,
            reasoningTokens: 600,
            totalTokens: 11_000,
            calls: 1,
            source: "provider",
            cacheReadReported: true,
        });
        expect(cacheHitRate(usage)).toBeCloseTo(0.8);
    });

    it("parses Anthropic and OpenAI usage and merges multi-call tool loops", () => {
        const claude = parseAnthropicUsage({
            input_tokens: 1_000,
            cache_read_input_tokens: 4_000,
            cache_creation_input_tokens: 500,
            output_tokens: 200,
        });
        expect(claude).toMatchObject({
            inputTokens: 5_500,
            uncachedInputTokens: 1_000,
            cacheReadTokens: 4_000,
            cacheWriteTokens: 500,
            outputTokens: 200,
        });

        const openai = parseOpenAIUsage({
            prompt_tokens: 3_000,
            completion_tokens: 500,
            prompt_tokens_details: { cached_tokens: 2_400 },
            completion_tokens_details: { reasoning_tokens: 300 },
            cost: 0.0123,
        });
        expect(openai).toMatchObject({
            inputTokens: 3_000,
            uncachedInputTokens: 600,
            cacheReadTokens: 2_400,
            outputTokens: 200,
            reasoningTokens: 300,
            providerCostUsd: 0.0123,
        });

        const merged = mergeTokenUsages([claude!, openai!]);
        expect(merged).toMatchObject({
            inputTokens: 8_500,
            cacheReadTokens: 6_400,
            calls: 2,
        });
    });
});

describe("shared/llm/pricing", () => {
    it("calculates Gemini 2.5 Pro cost with cache savings, thinking tokens, and >200K long-context tier", () => {
        const standardUsage = parseGeminiUsageMetadata({
            promptTokenCount: 100_000,
            cachedContentTokenCount: 80_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;
        const stdCost = calculateGenerationCost("gemini-2.5-pro-preview", standardUsage)!;
        // uncached 20k * $1.25/M = $0.025; cached 80k * $0.125/M = $0.01; output+thinking 2k * $10/M = $0.02
        expect(stdCost.totalUsd).toBeCloseTo(0.055, 6);
        expect(stdCost.savedUsd).toBeCloseTo(0.09, 6);
        expect(stdCost.longContext).toBeUndefined();

        const longUsage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
        })!;
        const longCost = calculateGenerationCost("google/gemini-2.5-pro", longUsage)!;
        // >200K tier: uncached 50k * $2.5/M = $0.125; cached 200k * $0.25/M = $0.05; output 1k * $15/M = $0.015
        expect(longCost.longContext).toBe(true);
        expect(longCost.totalUsd).toBeCloseTo(0.19, 6);
        expect(formatUsd(longCost.totalUsd)).toBe("$0.190");
    });

    it("calculates Gemini 4 Carbon flat rates across >200K prompts without a long-context surcharge", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;
        const cost = calculateGenerationCost("gemini-4-carbon", usage)!;
        // uncached 50k * $4/M = $0.20; cached 200k * $0.20/M = $0.04; output+thinking 2k * $20/M = $0.04
        expect(cost.longContext).toBeUndefined();
        expect(cost.totalUsd).toBeCloseTo(0.28, 6);
        expect(cost.savedUsd).toBeCloseTo(0.76, 6);
        expect(calculateGenerationCost("gemini-4-carbon-vertex", usage)?.totalUsd).toBeCloseTo(0.28, 6);
    });

    it("calculates flat rates for Gemini 4 Neon, Gemini 4 Hydrogen, and Gemini Helium across >200K prompts", () => {
        const usage = parseGeminiUsageMetadata({
            promptTokenCount: 250_000,
            cachedContentTokenCount: 200_000,
            candidatesTokenCount: 1_000,
            thoughtsTokenCount: 1_000,
        })!;

        // Neon: uncached 50k * $3/M = $0.15; cached 200k * $0.15/M = $0.03; output+thinking 2k * $15/M = $0.03
        const neonCost = calculateGenerationCost("gemini-4-neon", usage)!;
        expect(neonCost.longContext).toBeUndefined();
        expect(neonCost.totalUsd).toBeCloseTo(0.21, 6);
        expect(neonCost.savedUsd).toBeCloseTo(0.57, 6);
        expect(calculateGenerationCost("gemini-4-neon-vertex", usage)?.totalUsd).toBeCloseTo(0.21, 6);

        // Hydrogen & Helium: uncached 50k * $1.50/M = $0.075; cached 200k * $0.075/M = $0.015; output 2k * $7.50/M = $0.015
        for (const modelId of [
            "gemini-4-hydrogen",
            "gemini-4-hydrogen-vertex",
            "gemini-helium",
            "gemini-helium-vertex",
        ]) {
            const cost = calculateGenerationCost(modelId, usage)!;
            expect(cost.longContext, modelId).toBeUndefined();
            expect(cost.totalUsd, modelId).toBeCloseTo(0.105, 6);
            expect(cost.savedUsd, modelId).toBeCloseTo(0.285, 6);
        }
    });

    it("gives every Claude model since version 4 the published price of its version", () => {
        // https://platform.claude.com/docs/en/about-claude/pricing: base input, cache hit, 5-minute cache write, output.
        const published: Record<string, [number, number, number, number]> = {
            "opus-5": [5, 0.5, 6.25, 25],
            "opus-4-8": [5, 0.5, 6.25, 25],
            "opus-4-7": [5, 0.5, 6.25, 25],
            "opus-4-6": [5, 0.5, 6.25, 25],
            "opus-4-5": [5, 0.5, 6.25, 25],
            "opus-4-1": [15, 1.5, 18.75, 75],
            "opus-4": [15, 1.5, 18.75, 75],
            "sonnet-4-6": [3, 0.3, 3.75, 15],
            "sonnet-4-5": [3, 0.3, 3.75, 15],
            "sonnet-4": [3, 0.3, 3.75, 15],
            "haiku-4-5": [1, 0.1, 1.25, 5],
        };
        const versions = new Set<string>();
        const shown: Record<string, unknown> = {};
        const expected: Record<string, unknown> = {};
        for (const { id } of BASE_LLM_MODELS) {
            // The version stands before the eight digits of a date.
            const version = /claude-((?:opus|sonnet|haiku)-\d(?:-\d)?)(?!\d)/.exec(id)?.[1];
            if (!version) continue;
            versions.add(version);
            const [inputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion] = published[version];
            const dotted = version.replace(/(\d)-/, "$1.");
            // The listed id, a discovered one, and the name OpenRouter gives this version.
            for (const name of [id, `dynamic_anthropic_claude-${version}`, `anthropic/claude-${dotted}`]) {
                shown[name] = resolveModelPricing(name)?.rates;
                expected[name] = { inputPerMillion, cacheReadPerMillion, cacheWritePerMillion, outputPerMillion };
            }
        }
        expect(shown).toEqual(expected);
        expect([...versions].sort()).toEqual(Object.keys(published).sort());

        // These cost less than Claude 5 Opus and have no row.
        for (const id of ["dynamic_anthropic_claude-opus-5-5", "anthropic/claude-opus-5.6"]) {
            expect(resolveModelPricing(id), id).toBeNull();
        }
    });

    it("charges twice the input price for a write to Claude's one-hour cache, in one request and over tool rounds", () => {
        /** An answer that wrote this many million tokens to the two caches. */
        const wrote = (fiveMinutes: number, oneHour: number) =>
            parseAnthropicUsage({
                input_tokens: 0,
                output_tokens: 0,
                cache_creation_input_tokens: (fiveMinutes + oneHour) * 1_000_000,
                cache_creation: {
                    ephemeral_5m_input_tokens: fiveMinutes * 1_000_000,
                    ephemeral_1h_input_tokens: oneHour * 1_000_000,
                },
            })!;
        // The page above: 5-minute cache write, 1-hour cache write.
        for (const [model, short, long] of [
            ["claude-opus-5", 6.25, 10],
            ["anthropic.claude-opus-4-6-v1", 6.25, 10],
            ["claude-opus-4-1-20250805", 18.75, 30],
            ["claude-sonnet-4-6", 3.75, 6],
            ["claude-haiku-4-5-20251001", 1.25, 2],
        ] as const) {
            const cost = (usage: MessageTokenUsage) => calculateGenerationCost(model, usage)?.totalUsd;
            expect(cost(wrote(1, 0)), model).toBe(short);
            expect(cost(wrote(0, 1)), model).toBe(long);
            expect(cost(wrote(1, 1)), model).toBe(short + long);
            expect(cost(mergeTokenUsages([wrote(1, 0), wrote(0, 1), wrote(0, 1)])!), model).toBe(short + 2 * long);
            // A server that does not name the lifetime, and usage stored before it was kept.
            const unnamed = parseAnthropicUsage({ input_tokens: 0, cache_creation_input_tokens: 1_000_000 })!;
            expect(cost(unnamed), model).toBe(short);
        }

        // The price that a person typed for cache writes holds for all of them.
        const rates = { inputPerMillion: 3, cacheReadPerMillion: 0.3, outputPerMillion: 15 };
        const typed = { customOverrides: { reverse_proxy: { ...rates, cacheWritePerMillion: 4 } } };
        expect(calculateGenerationCost("reverse_proxy", wrote(1, 1), typed)?.totalUsd).toBe(8);
        const untyped = { customOverrides: { reverse_proxy: rates } };
        expect(calculateGenerationCost("reverse_proxy", wrote(1, 1), untyped)?.totalUsd).toBe(6);
    });

    it("prefers provider-reported cost for catalog/unpriced models while custom overrides take precedence over providerCostUsd", () => {
        const usage = parseOpenAIUsage({
            prompt_tokens: 1_000,
            completion_tokens: 500,
            cost: 0.0042,
        })!;
        expect(calculateGenerationCost("unknown-openrouter-model", usage)).toMatchObject({
            totalUsd: 0.0042,
            pricingSource: "provider",
        });
        // Catalog match still keeps the provider-reported total with catalog breakdown.
        expect(calculateGenerationCost("gemini-2.5-pro", usage)).toMatchObject({
            totalUsd: 0.0042,
            pricingSource: "provider",
        });

        // Custom override takes precedence over providerCostUsd.
        const custom = calculateGenerationCost("my-custom-gemini", usage, {
            customOverrides: {
                "my-custom-gemini": {
                    inputPerMillion: 1.0,
                    cacheReadPerMillion: 0.1,
                    outputPerMillion: 2.0,
                },
            },
        });
        expect(custom).toEqual({
            totalUsd: 0.002,
            inputUsd: 0.001,
            cacheReadUsd: 0,
            outputUsd: 0.001,
            pricingSource: "custom",
        });
    });

    /** 1,000 uncached input, 4,000 cache read, 500 cache write, 300 output and 200 reasoning tokens. */
    const cacheUsage: MessageTokenUsage = {
        inputTokens: 5_500,
        uncachedInputTokens: 1_000,
        cacheReadTokens: 4_000,
        cacheWriteTokens: 500,
        outputTokens: 300,
        reasoningTokens: 200,
        totalTokens: 6_000,
        source: "provider",
    };

    it("reverseProxyProfilePrices: prices only reverse_proxy profiles with both input and output prices; custom rates override providerCostUsd", () => {
        const proxyProfile = (id: string, extra: Record<string, unknown> = {}) =>
            normalizeModelProfile({
                id,
                name: id,
                modelId: "reverse_proxy",
                forceReplaceUrl: "https://proxy.example/v1/chat/completions",
                customProxyRequestModel: id,
                customAPIFormat: LLMFormat.OpenAICompatible,
                ...extra,
            });
        const prices = reverseProxyProfilePrices([
            proxyProfile("full", {
                inputPricePerMillion: 2,
                outputPricePerMillion: 8,
                cacheReadPricePerMillion: 0.5,
                cacheWritePricePerMillion: 2.5,
            }),
            proxyProfile("plain", { inputPricePerMillion: 1, outputPricePerMillion: 4 }),
            proxyProfile("free", { inputPricePerMillion: 0, outputPricePerMillion: 0 }),
            proxyProfile("input-only", { inputPricePerMillion: 1 }),
            proxyProfile("output-only", { outputPricePerMillion: 4 }),
            {
                ...proxyProfile("bad"),
                inputPricePerMillion: -1,
                outputPricePerMillion: Number.NaN,
            },
            proxyProfile("none"),
            // Non-reverse_proxy profiles are ignored even if price fields are present on the object.
            normalizeModelProfile({
                id: "catalog-profile",
                modelId: "gemini-2.5-pro",
                inputPricePerMillion: 99,
                outputPricePerMillion: 99,
            }),
            // Duplicate ids keep the first entry.
            proxyProfile("plain", { inputPricePerMillion: 50, outputPricePerMillion: 50 }),
            proxyProfile("none", { inputPricePerMillion: 50, outputPricePerMillion: 50 }),
        ]);
        expect({ ...prices }).toEqual({
            full: {
                inputPerMillion: 2,
                cacheReadPerMillion: 0.5,
                cacheWritePerMillion: 2.5,
                outputPerMillion: 8,
            },
            plain: { inputPerMillion: 1, cacheReadPerMillion: 1, outputPerMillion: 4 },
            free: { inputPerMillion: 0, cacheReadPerMillion: 0, outputPerMillion: 0 },
        });
        expect(reverseProxyProfilePrices(undefined)).toEqual({});
        expect(reverseProxyProfilePrices(null)).toEqual({});
        expect(Object.getPrototypeOf(prices)).toBeNull();
        expect(prices["constructor"]).toBeUndefined();
        expect(prices["toString"]).toBeUndefined();

        expect(
            calculateGenerationCost(
                "reverse_proxy",
                { ...cacheUsage },
                { customOverrides: { reverse_proxy: prices.full } },
            ),
        ).toEqual({
            totalUsd: 0.00925,
            inputUsd: 0.002,
            cacheReadUsd: 0.002,
            cacheWriteUsd: 0.00125,
            outputUsd: 0.004,
            savedUsd: 0.006,
            pricingSource: "custom",
        });
        // Omitted cache read/write rates bill at the input price.
        expect(
            calculateGenerationCost(
                "reverse_proxy",
                { ...cacheUsage },
                { customOverrides: { reverse_proxy: prices.plain } },
            ),
        ).toEqual({
            totalUsd: 0.0075,
            inputUsd: 0.001,
            cacheReadUsd: 0.004,
            cacheWriteUsd: 0.0005,
            outputUsd: 0.002,
            pricingSource: "custom",
        });
        expect(
            calculateGenerationCost(
                "reverse_proxy",
                { ...cacheUsage },
                { customOverrides: { reverse_proxy: prices.free } },
            ),
        ).toEqual({
            totalUsd: 0,
            inputUsd: 0,
            cacheReadUsd: 0,
            outputUsd: 0,
            pricingSource: "custom",
        });
        // Custom rates override providerCostUsd.
        expect(
            calculateGenerationCost(
                "reverse_proxy",
                { ...cacheUsage, providerCostUsd: 0.01 },
                { customOverrides: { reverse_proxy: prices.full } },
            ),
        ).toEqual({
            totalUsd: 0.00925,
            inputUsd: 0.002,
            cacheReadUsd: 0.002,
            cacheWriteUsd: 0.00125,
            outputUsd: 0.004,
            savedUsd: 0.006,
            pricingSource: "custom",
        });
    });

    it("never estimates unpriced Custom API (reverse_proxy / custom-*) models from the built-in catalog", () => {
        for (const modelId of ["reverse_proxy", "custom-claude-sonnet-4", "custom-gpt-4o", "custom-gemini-2.5-pro"]) {
            expect(resolveModelPricing(modelId), modelId).toBeNull();
            expect(calculateGenerationCost(modelId, { ...cacheUsage }), modelId).toBeUndefined();
            expect(calculateGenerationCost(modelId, { ...cacheUsage, providerCostUsd: 0.03 }), modelId).toEqual({
                totalUsd: 0.03,
                inputUsd: 0,
                cacheReadUsd: 0,
                outputUsd: 0,
                pricingSource: "provider",
            });
        }
    });

    it("matchReverseProxyProfileRates: reverse-matches linked, live-only, and orphan rows including Google Cloud URLs, allowing identical rates and rejecting conflicting ambiguity", () => {
        const proxyA = normalizeModelProfile({
            id: "proxy-a",
            name: "Proxy A",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://proxy.example/v1/chat/completions?api-version=2025",
            customProxyRequestModel: "model-a",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 2,
            outputPricePerMillion: 8,
            cacheReadPricePerMillion: 0.5,
            cacheWritePricePerMillion: 2.5,
        });
        const proxyB = normalizeModelProfile({
            id: "proxy-b",
            name: "Proxy B",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://proxy.example/v1/chat/completions",
            customProxyRequestModel: "model-b",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 5,
            outputPricePerMillion: 20,
        });
        const proxyASameRate = normalizeModelProfile({
            id: "proxy-a-dup",
            name: "Proxy A Dup",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://other.example/v1/chat/completions",
            customProxyRequestModel: "model-a",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 2,
            outputPricePerMillion: 8,
            cacheReadPricePerMillion: 0.5,
            cacheWritePricePerMillion: 2.5,
        });
        const proxyBSameUrlEquivalent = normalizeModelProfile({
            id: "proxy-b-eq",
            name: "Proxy B Eq",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://same-rate.example/v1/chat/completions",
            customProxyRequestModel: "model-x",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 5,
            outputPricePerMillion: 20,
        });
        const proxyBSameUrlEquivalent2 = normalizeModelProfile({
            id: "proxy-b-eq-2",
            name: "Proxy B Eq 2",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://same-rate.example/v1/chat/completions",
            customProxyRequestModel: "model-y",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 5,
            outputPricePerMillion: 20,
            cacheReadPricePerMillion: 5,
            cacheWritePricePerMillion: 5,
        });
        const googleA = normalizeModelProfile({
            id: "google-a",
            name: "Google A",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://gemini.proxy.example/v1beta",
            customProxyRequestModel: "gemini-custom-a",
            customAPIFormat: LLMFormat.GoogleCloud,
            inputPricePerMillion: 1,
            outputPricePerMillion: 4,
        });
        const googleB = normalizeModelProfile({
            id: "google-b",
            name: "Google B",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://gemini.proxy.example/v1beta/",
            customProxyRequestModel: "gemini-custom-b",
            customAPIFormat: LLMFormat.GoogleCloud,
            inputPricePerMillion: 3,
            outputPricePerMillion: 12,
        });
        const autofillOpenAI = normalizeModelProfile({
            id: "autofill-oai",
            name: "Autofill OAI",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://auto.proxy.example/v1",
            customProxyRequestModel: "auto-model",
            customAPIFormat: LLMFormat.OpenAICompatible,
            inputPricePerMillion: 1.5,
            outputPricePerMillion: 6,
        });
        const autofillMistral = normalizeModelProfile({
            id: "autofill-mistral",
            name: "Autofill Mistral",
            modelId: "reverse_proxy",
            forceReplaceUrl: "https://api.mistral.ai",
            customProxyRequestModel: "mistral-large-custom",
            customAPIFormat: LLMFormat.Mistral,
            inputPricePerMillion: 2.2,
            outputPricePerMillion: 6.6,
        });
        const googleDefaultUrl = normalizeModelProfile({
            id: "google-default-url",
            name: "Google Default URL",
            modelId: "reverse_proxy",
            forceReplaceUrl: "",
            customProxyRequestModel: "gemini-default-custom",
            customAPIFormat: LLMFormat.GoogleCloud,
            inputPricePerMillion: 0.75,
            outputPricePerMillion: 3,
        });
        const profiles = [
            proxyA,
            proxyB,
            proxyASameRate,
            proxyBSameUrlEquivalent,
            proxyBSameUrlEquivalent2,
            googleA,
            googleB,
            autofillOpenAI,
            autofillMistral,
            googleDefaultUrl,
        ];

        expect(normalizeEndpointForMatch("https://proxy.example/v1/chat/completions?key=secret")).toBe(
            "https://proxy.example/v1/chat/completions",
        );

        // 1. Snapshot + live message: disambiguates two profiles sharing URL & format via `custom-` model name.
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    generationModel: "custom-model-a",
                    provider: "OpenAICompatible",
                    endpoint: "https://proxy.example/v1/chat/completions",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 2,
            cacheReadPerMillion: 0.5,
            cacheWritePerMillion: 2.5,
            outputPerMillion: 8,
        });
        // Autofilled OpenAI and Mistral endpoints match profiles configured with base URLs.
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    generationModel: "custom-auto-model",
                    provider: "OpenAICompatible",
                    endpoint: "https://auto.proxy.example/v1/chat/completions",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 1.5,
            cacheReadPerMillion: 1.5,
            outputPerMillion: 6,
        });
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    generationModel: "custom-mistral-large-custom",
                    provider: "Mistral",
                    endpoint: "https://api.mistral.ai/v1/chat/completions",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 2.2,
            cacheReadPerMillion: 2.2,
            outputPerMillion: 6.6,
        });
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "Mistral",
                    endpoint: "https://api.mistral.ai/v1/chat/completions",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 2.2,
            cacheReadPerMillion: 2.2,
            outputPerMillion: 6.6,
        });

        // 2. Live message only: matches by `customProxyRequestModel`; identical rates across multiple profiles succeed.
        expect(matchReverseProxyProfileRates({ generationModel: "custom-model-a" }, profiles)).toEqual({
            inputPerMillion: 2,
            cacheReadPerMillion: 0.5,
            cacheWritePerMillion: 2.5,
            outputPerMillion: 8,
        });
        // Conflicting rates for the same live-only model name return null.
        const proxyBConflict = normalizeModelProfile({
            ...proxyB,
            id: "proxy-b-conflict",
            forceReplaceUrl: "https://other2.example/v1/chat/completions",
            inputPricePerMillion: 9,
            outputPricePerMillion: 18,
        });
        expect(
            matchReverseProxyProfileRates({ generationModel: "custom-model-b" }, [...profiles, proxyBConflict]),
        ).toBeNull();

        // 3. Orphan snapshot only: conflicting profiles sharing URL & format return null; identical rates succeed.
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "OpenAICompatible",
                    endpoint: "https://proxy.example/v1/chat/completions",
                },
                profiles,
            ),
        ).toBeNull();
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "OpenAICompatible",
                    endpoint: "https://same-rate.example/v1/chat/completions",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 5,
            cacheReadPerMillion: 5,
            outputPerMillion: 20,
        });

        // 3b. Google Cloud orphan snapshot extracts model id from `models/<id>:(stream)generateContent` and handles trailing slash.
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "GoogleCloud",
                    endpoint: "https://gemini.proxy.example/v1beta/models/gemini-custom-a:streamGenerateContent",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 1,
            cacheReadPerMillion: 1,
            outputPerMillion: 4,
        });
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "GoogleCloud",
                    endpoint: "https://gemini.proxy.example/v1beta/models/gemini-custom-b:generateContent",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 3,
            cacheReadPerMillion: 3,
            outputPerMillion: 12,
        });
        // Google Cloud profile with empty forceReplaceUrl matches the default generativelanguage.googleapis.com endpoint.
        expect(
            matchReverseProxyProfileRates(
                {
                    snapshotModelId: "reverse_proxy",
                    provider: "GoogleCloud",
                    endpoint:
                        "https://generativelanguage.googleapis.com/v1beta/models/gemini-default-custom:streamGenerateContent",
                },
                profiles,
            ),
        ).toEqual({
            inputPerMillion: 0.75,
            cacheReadPerMillion: 0.75,
            outputPerMillion: 3,
        });
    });
});

describe("shared/promptCacheDiff (Gemini-first prefix analysis)", () => {
    const geminiBody = (opts: {
        system?: string;
        tools?: unknown[];
        contents: { role: string; parts: Record<string, unknown>[] }[];
    }) =>
        JSON.stringify({
            ...(opts.tools ? { tools: { functionDeclarations: opts.tools } } : {}),
            ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
            contents: opts.contents,
        });

    it("recognizes a clean Gemini prefix cache hit when only new turns were appended", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000,
            wireBody: geminiBody({
                system: "You are an RPG narrator.",
                contents: [
                    { role: "user", parts: [{ text: "Enter the tavern." }] },
                    { role: "model", parts: [{ text: "The door creaks open." }] },
                ],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 20_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 5_000,
                cachedContentTokenCount: 4_500,
                candidatesTokenCount: 200,
            }),
            wireBody: geminiBody({
                system: "You are an RPG narrator.",
                contents: [
                    { role: "user", parts: [{ text: "Enter the tavern." }] },
                    { role: "model", parts: [{ text: "The door creaks open." }] },
                    { role: "user", parts: [{ text: "Order an ale." }] },
                ],
            }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("cache_hit");
        expect(result.diagnosis.firstBreakRowIndex).toBeNull();
        expect(result.rows.map((r) => r.status)).toEqual(["matched", "matched", "matched", "matched", "appended"]);
    });

    it("detects system instruction edits with exact line/offset and classifies as system_changed", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:00",
                contents: [{ role: "user", parts: [{ text: "Hello" }] }],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 4_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:05",
                contents: [
                    { role: "user", parts: [{ text: "Hello" }] },
                    { role: "model", parts: [{ text: "Hi!" }] },
                ],
            }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("system_changed");
        expect(result.diagnosis.firstBreakLabel).toBe("System Instruction");
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect(breakRow.status).toBe("first_break");
        expect(breakRow.firstDiffLine).toBe(2);
    });

    it("detects sliding-window context trimming when leading Gemini contents are dropped", () => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: long opening message" }] },
            { role: "model", parts: [{ text: "Turn 2: long opening reply" }] },
            { role: "user", parts: [{ text: "Turn 3: walk into town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards greet you" }] },
            { role: "user", parts: [{ text: "Turn 5: ask about rumors" }] },
        ];
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-2.5-pro",
            wireBody: geminiBody({ system: "Narrator", contents: turns.slice(0, 4) }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-2.5-pro",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 12_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 200,
            }),
            wireBody: geminiBody({ system: "Narrator", contents: turns.slice(2) }),
        };

        const result = analyzePromptCacheDiff(base, next);
        expect(result.diagnosis.cause).toBe("context_trimmed");
        expect(result.diagnosis.trimmedTurns).toBe(2);
        expect(result.rows.some((r) => r.status === "trimmed")).toBe(true);
    });

    it("attributes the break to a changed system instruction even when leading turns were dropped with it", () => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
            { role: "user", parts: [{ text: "Turn 5: rumors" }] },
        ];
        const model = { provider: "GoogleCloud", modelId: "gemini-2.5-pro" };
        const result = analyzePromptCacheDiff(
            { ...model, wireBody: geminiBody({ system: "Persona\nTime: 10:00", contents: turns.slice(0, 4) }) },
            { ...model, wireBody: geminiBody({ system: "Persona\nTime: 10:05", contents: turns.slice(2) }) },
        );

        expect(result.diagnosis.cause).toBe("system_changed");
        expect(result.diagnosis.firstBreakLabel).toBe("System Instruction");
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect([breakRow.status, breakRow.baseline?.text, breakRow.target?.text]).toEqual([
            "first_break",
            "Persona\nTime: 10:00",
            "Persona\nTime: 10:05",
        ]);
        // The unchanged start of the instruction is still a reusable prefix.
        expect(result.diagnosis.matchedPrefixChars).toBe("Persona\nTime: 10:0".length);
        expect(extractBaselinePrefixSplit(result)).toEqual({
            hasBaseline: true,
            matchedTexts: ["Persona\nTime: 10:0"],
            invalidatedTexts: ["0", "Turn 1: opening", "Turn 2: reply", "Turn 3: town", "Turn 4: guards"],
        });
    });

    it.each([
        { kind: "meta", cause: "model_changed", modelId: "gemini-3.6-flash", tool: "roll_dice" },
        { kind: "tools", cause: "tools_changed", modelId: "gemini-2.5-pro", tool: "draw_card" },
    ])("reports $cause when leading turns were dropped in the same request", ({ kind, cause, modelId, tool }) => {
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
        ];
        const result = analyzePromptCacheDiff(
            {
                modelId: "gemini-2.5-pro",
                wireBody: geminiBody({ system: "Narrator", tools: [{ name: "roll_dice" }], contents: turns }),
            },
            {
                modelId,
                wireBody: geminiBody({ system: "Narrator", tools: [{ name: tool }], contents: turns.slice(2) }),
            },
        );

        expect(result.diagnosis.cause).toBe(cause);
        const breakRow = result.rows[result.diagnosis.firstBreakRowIndex!];
        expect([breakRow.status, breakRow.baseline?.kind, breakRow.target?.kind]).toEqual(["first_break", kind, kind]);
    });

    it("keeps surviving turns paired after a trim when system messages sit between the turns", () => {
        const body = (messages: [role: string, content: string][]) => ({
            modelId: "gpt-4o",
            wireBody: JSON.stringify({ messages: messages.map(([role, content]) => ({ role, content })) }),
        });
        const result = analyzePromptCacheDiff(
            body([
                ["system", "Narrator"],
                ["user", "Question 1"],
                ["system", "Lore in the dropped range"],
                ["assistant", "Answer 1"],
                ["user", "Question 2"],
                ["system", "Memory v1"],
                ["assistant", "Answer 2"],
                ["system", "Lore only in the baseline"],
                ["user", "Question 3"],
                ["assistant", "Answer 3"],
            ]),
            body([
                ["system", "Narrator"],
                ["user", "Question 2"],
                ["system", "Memory v2"],
                ["assistant", "Answer 2"],
                ["user", "Question 3"],
                ["developer", "Note only in the target"],
                ["assistant", "Answer 3"],
                ["user", "Question 4"],
            ]),
        );

        expect(result.diagnosis.cause).toBe("context_trimmed");
        // Two turns were dropped; the lore message between them is not a turn.
        expect(result.diagnosis.trimmedTurns).toBe(2);
        expect(result.rows.map((row) => [row.status, row.baseline?.text ?? null, row.target?.text ?? null])).toEqual([
            ["matched", "gpt-4o", "gpt-4o"],
            ["matched", "Narrator", "Narrator"],
            ["first_break", "Question 1", null],
            ["trimmed", "Lore in the dropped range", null],
            ["trimmed", "Answer 1", null],
            ["invalidated", "Question 2", "Question 2"],
            ["invalidated", "Memory v1", "Memory v2"],
            ["invalidated", "Answer 2", "Answer 2"],
            ["trimmed", "Lore only in the baseline", null],
            ["invalidated", "Question 3", "Question 3"],
            ["appended", null, "Note only in the target"],
            ["invalidated", "Answer 3", "Answer 3"],
            ["appended", null, "Question 4"],
        ]);
    });

    it("detects Gemini thoughtSignature changes and TTL misses on identical prefixes", () => {
        const baseSig = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000,
            wireBody: geminiBody({
                system: "Narrator",
                contents: [
                    { role: "user", parts: [{ text: "Hi" }] },
                    { role: "model", parts: [{ text: "Hello", thoughtSignature: "sig_aaaa1111" }] },
                ],
            }),
        };
        const changedSig = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 10_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 4_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "Narrator",
                contents: [
                    { role: "user", parts: [{ text: "Hi" }] },
                    { role: "model", parts: [{ text: "Hello", thoughtSignature: "sig_bbbb2222" }] },
                ],
            }),
        };
        expect(analyzePromptCacheDiff(baseSig, changedSig).diagnosis.cause).toBe("thought_signature_changed");

        const ttlMiss = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            createdAt: 1_000 + 8 * 60_000,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 5_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: baseSig.wireBody,
        };
        const ttlDiff = analyzePromptCacheDiff(baseSig, ttlMiss);
        expect(ttlDiff.diagnosis.cause).toBe("ttl_or_provider_miss");
        expect(ttlDiff.diagnosis.elapsedMs).toBe(8 * 60_000);
    });

    describe("Anthropic cache_control markers", () => {
        const text = (value: string, marked = false) => ({
            type: "text",
            text: value,
            ...(marked ? { cache_control: { type: "ephemeral" } } : {}),
        });
        const request = (
            system: { value: string; marked?: boolean }[],
            messages: { value: string; marked?: boolean }[],
            usage?: { input_tokens: number; cache_read_input_tokens?: number },
        ) => ({
            provider: "Anthropic",
            modelId: "claude-sonnet-4",
            wireBody: JSON.stringify({
                system: system.map(({ value, marked }) => text(value, marked)),
                messages: messages.map(({ value, marked }) => ({ role: "user", content: [text(value, marked)] })),
            }),
            ...(usage ? { usage: parseAnthropicUsage({ ...usage, output_tokens: 10 }) } : {}),
        });
        const rules = "Rules ".repeat(900);

        it("keeps the shared prefix whole when a marker moves behind the place it stood on", () => {
            const base = request(
                [{ value: rules }, { value: "Base", marked: true }, { value: "Turn 2" }],
                [{ value: "Hi" }],
            );
            const next = request(
                [{ value: rules }, { value: "Base" }, { value: "Update 1", marked: true }, { value: "Turn 3" }],
                [{ value: "Hi" }, { value: "More" }],
            );
            const { rows, diagnosis } = analyzePromptCacheDiff(base, next);
            // The body differs first behind the marked segment, which is where the next request reads from.
            expect(rows.map((row) => [row.status, row.target?.label ?? row.baseline?.label])).toEqual([
                ["matched", "Model & Endpoint"],
                ["matched", "System #1"],
                ["matched", "System #2"],
                ["first_break", "System #3"],
                ["invalidated", "System #4"],
                ["appended", "User #1"],
                ["appended", "User #2"],
            ]);
            expect(diagnosis.cause).toBe("system_changed");
            expect(diagnosis.matchedPrefixChars).toBe(rules.length + "Base".length);
            expect(rows[2].baseline?.cacheBreakpoint).toBe(true);
            expect(rows[2].target?.cacheBreakpoint).toBe(false);
        });

        it("reports a hit only from the provider's count, however much of the body matched", () => {
            const base = request([{ value: rules, marked: true }], [{ value: "Hi" }]);
            const moved = [{ value: rules }];
            const turns = [{ value: "Hi", marked: true }, { value: "More" }];
            const unmeasured = analyzePromptCacheDiff(base, request(moved, turns));
            expect(unmeasured.diagnosis).toMatchObject({
                cause: "prefix_matched",
                cacheHit: false,
                hitRate: null,
                firstBreakRowIndex: null,
                invalidatedShare: 0,
            });
            const breakdown = computeCacheTokenBreakdown({ diagnosis: unmeasured.diagnosis, hasBaseline: true });
            expect(breakdown).toMatchObject({ actualCachedTokens: null, actualHitRate: null, cacheablePrefixShare: 1 });

            const read = { input_tokens: 100, cache_read_input_tokens: 5_000 };
            const measured = analyzePromptCacheDiff(base, request(moved, turns, read));
            expect(measured.diagnosis).toMatchObject({ cause: "cache_hit", cacheHit: true });
            expect(measured.rows.map((row) => row.status)).toEqual(unmeasured.rows.map((row) => row.status));

            const missed = { input_tokens: 5_100, cache_read_input_tokens: 0 };
            expect(analyzePromptCacheDiff(base, request(moved, turns, missed)).diagnosis).toMatchObject({
                cause: "ttl_or_provider_miss",
                cacheHit: false,
            });

            // Usage without a cache read count says neither: the same match as without usage.
            const uncounted = analyzePromptCacheDiff(base, request(moved, turns, { input_tokens: 5_100 }));
            expect(uncounted.diagnosis).toMatchObject({ cause: "prefix_matched", cacheHit: false, hitRate: null });
            const uncountedUsage = parseAnthropicUsage({ input_tokens: 5_100 });
            expect(
                computeCacheTokenBreakdown({
                    diagnosis: uncounted.diagnosis,
                    hasBaseline: true,
                    targetUsage: uncountedUsage,
                }),
            ).toMatchObject({ actualCachedTokens: null, actualHitRate: null, targetInputTokens: 5_100 });
            expect(
                computeCacheTokenBreakdown({
                    diagnosis: analyzePromptCacheDiff(base, request(moved, turns, missed)).diagnosis,
                    hasBaseline: true,
                    targetUsage: parseAnthropicUsage(missed),
                }),
            ).toMatchObject({ actualCachedTokens: 0, actualHitRate: 0 });
        });

        it("names the markers when none of the request's can read what the last one wrote", () => {
            const base = request([{ value: rules }, { value: "Base", marked: true }], [{ value: "Hi" }]);
            const missed = { input_tokens: 5_100, cache_read_input_tokens: 0 };
            for (const usage of [undefined, missed]) {
                // The only marker stands in front of the one the last request wrote at, or there is none.
                for (const marked of [true, false]) {
                    const next = request([{ value: rules, marked }, { value: "Base" }], [{ value: "Hi" }], usage);
                    expect(analyzePromptCacheDiff(base, next).diagnosis).toMatchObject({
                        cause: "cache_breakpoint_changed",
                        firstBreakRowIndex: null,
                        firstBreakLabel: "System #2",
                        invalidatedShare: 0,
                    });
                }
            }
            // Requests without markers are read by the provider on its own, so their absence explains nothing.
            const plain = (usage?: typeof missed) =>
                request([{ value: rules }, { value: "Base" }], [{ value: "Hi" }], usage);
            expect(analyzePromptCacheDiff(plain(), plain(missed)).diagnosis.cause).toBe("ttl_or_provider_miss");
        });
    });

    it("splits matched prefix vs invalidated baseline texts accurately across break causes", () => {
        // 1. Mid-segment edit in system instruction splits at firstDiffCharOffset.
        const baseEdit = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:00",
                contents: [{ role: "user", parts: [{ text: "안녕하세요" }] }],
            }),
        };
        const nextEdit = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            wireBody: geminiBody({
                system: "Line 1: Persona\nLine 2: Time is 10:05",
                contents: [{ role: "user", parts: [{ text: "안녕하세요" }] }],
            }),
        };
        const editSplit = extractBaselinePrefixSplit(analyzePromptCacheDiff(baseEdit, nextEdit));
        expect(editSplit).toEqual({
            hasBaseline: true,
            matchedTexts: ["Line 1: Persona\nLine 2: Time is 10:0"],
            invalidatedTexts: ["0", "안녕하세요"],
        });

        // 2. Context trimming preserves the matched system prompt and invalidates trimmed + shifted turns.
        const turns = [
            { role: "user", parts: [{ text: "Turn 1: opening" }] },
            { role: "model", parts: [{ text: "Turn 2: reply" }] },
            { role: "user", parts: [{ text: "Turn 3: town" }] },
            { role: "model", parts: [{ text: "Turn 4: guards" }] },
        ];
        const trimSplit = extractBaselinePrefixSplit(
            analyzePromptCacheDiff(
                {
                    provider: "GoogleCloud",
                    modelId: "gemini-2.5-pro",
                    wireBody: geminiBody({ system: "Narrator", contents: turns }),
                },
                {
                    provider: "GoogleCloud",
                    modelId: "gemini-2.5-pro",
                    wireBody: geminiBody({ system: "Narrator", contents: turns.slice(2) }),
                },
            ),
        );
        expect(trimSplit).toEqual({
            hasBaseline: true,
            matchedTexts: ["Narrator"],
            invalidatedTexts: ["Turn 1: opening", "Turn 2: reply", "Turn 3: town", "Turn 4: guards"],
        });

        // 3. Mismatched kind/role at the break point does not count shared leading characters as matched prefix.
        const baseRole = {
            provider: "OpenAI",
            modelId: "gpt-4o",
            wireBody: JSON.stringify({
                messages: [
                    { role: "system", content: "Base system" },
                    { role: "assistant", content: "[Tag] Earlier reply" },
                ],
            }),
        };
        const nextInjected = {
            provider: "OpenAI",
            modelId: "gpt-4o",
            wireBody: JSON.stringify({
                messages: [
                    { role: "system", content: "Base system" },
                    { role: "user", content: "[Tag] Injected memory" },
                    { role: "assistant", content: "[Tag] Earlier reply" },
                ],
            }),
        };
        const injectedDiff = analyzePromptCacheDiff(baseRole, nextInjected);
        expect(injectedDiff.diagnosis.cause).toBe("dynamic_injection");
        expect(extractBaselinePrefixSplit(injectedDiff)).toEqual({
            hasBaseline: true,
            matchedTexts: ["Base system"],
            invalidatedTexts: ["[Tag] Earlier reply"],
        });

        // 4. Model change excludes meta segment and invalidates the entire baseline prompt.
        const modelDiff = analyzePromptCacheDiff(
            {
                provider: "GoogleCloud",
                modelId: "gemini-2.5-pro",
                wireBody: geminiBody({ system: "Sys", contents: [{ role: "user", parts: [{ text: "Hi" }] }] }),
            },
            {
                provider: "GoogleCloud",
                modelId: "gemini-3.6-flash",
                wireBody: geminiBody({ system: "Sys", contents: [{ role: "user", parts: [{ text: "Hi" }] }] }),
            },
        );
        expect(modelDiff.diagnosis.cause).toBe("model_changed");
        expect(extractBaselinePrefixSplit(modelDiff)).toEqual({
            hasBaseline: true,
            matchedTexts: [],
            invalidatedTexts: ["Sys", "Hi"],
        });
    });

    it("chunks oversized token texts on newline boundaries under the cap", () => {
        const longText = "line1\nline2\nline3\nline4";
        expect(chunkTokenTexts([longText], 12)).toEqual(["line1\nline2\n", "line3\nline4"]);
        expect(chunkTokenTexts(["", "short"], 100)).toEqual(["short"]);
    });

    it("computes cache token breakdowns using tokenized ratios, single-call normalization, and multi-call guards", () => {
        const base = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 10_000,
                cachedContentTokenCount: 0,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100), // Equal char count to Korean turn, but far fewer tokens.
                contents: [{ role: "user", parts: [{ text: "가".repeat(100) }] }],
            }),
        };
        const next = {
            provider: "GoogleCloud",
            modelId: "gemini-3.6-flash",
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 12_000,
                cachedContentTokenCount: 2_000,
                candidatesTokenCount: 100,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100),
                contents: [{ role: "user", parts: [{ text: "나".repeat(100) }] }],
            }),
        };
        const diff = analyzePromptCacheDiff(base, next);

        // Before tokenizer resolves, char ratio is 50/50.
        const charFallback = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: base.usage,
            targetUsage: next.usage,
        });
        expect(charFallback).toEqual({
            actualCachedTokens: 2_000,
            actualHitRate: 2_000 / 12_000,
            targetInputTokens: 12_000,
            cacheablePrefixShare: 0.5,
            cacheablePrefixTokens: 5_000,
            invalidatedTokens: 5_000,
            estimateSource: "char_proportional",
        });

        // With tokenizer counts (20% English system, 80% Korean turn), ratios normalize to single-call baseline inputTokens.
        const tokenized = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: base.usage,
            targetUsage: next.usage,
            tokenizedSplit: { matchedTokens: 200, invalidatedTokens: 800 },
        });
        expect(tokenized).toEqual({
            actualCachedTokens: 2_000,
            actualHitRate: 2_000 / 12_000,
            targetInputTokens: 12_000,
            cacheablePrefixShare: 0.2,
            cacheablePrefixTokens: 2_000,
            invalidatedTokens: 8_000,
            estimateSource: "tokenizer_normalized",
        });

        // Multi-round tool loops (`calls > 1`) must use direct tokenizer counts rather than scaling by summed inputTokens.
        const multiCallBaseline = { ...base.usage!, inputTokens: 30_000, calls: 3 };
        const multiCall = computeCacheTokenBreakdown({
            diagnosis: diff.diagnosis,
            hasBaseline: true,
            baselineUsage: multiCallBaseline,
            targetUsage: next.usage,
            tokenizedSplit: { matchedTokens: 200, invalidatedTokens: 800 },
        });
        expect(multiCall).toMatchObject({
            cacheablePrefixShare: 0.2,
            cacheablePrefixTokens: 200,
            invalidatedTokens: 800,
            estimateSource: "tokenizer",
        });

        // Full prefix match reports exact 0 invalidated tokens.
        const cleanDiff = analyzePromptCacheDiff(base, {
            ...base,
            usage: parseGeminiUsageMetadata({
                promptTokenCount: 11_000,
                cachedContentTokenCount: 9_900,
                candidatesTokenCount: 50,
            }),
            wireBody: geminiBody({
                system: "A".repeat(100),
                contents: [
                    { role: "user", parts: [{ text: "가".repeat(100) }] },
                    { role: "model", parts: [{ text: "reply" }] },
                ],
            }),
        });
        expect(
            computeCacheTokenBreakdown({
                diagnosis: cleanDiff.diagnosis,
                hasBaseline: true,
                baselineUsage: base.usage,
                targetUsage: parseGeminiUsageMetadata({
                    promptTokenCount: 11_000,
                    cachedContentTokenCount: 9_900,
                    candidatesTokenCount: 50,
                }),
            }),
        ).toEqual({
            actualCachedTokens: 9_900,
            actualHitRate: 0.9,
            targetInputTokens: 11_000,
            cacheablePrefixShare: 1,
            cacheablePrefixTokens: 10_000,
            invalidatedTokens: 0,
            estimateSource: "exact_zero",
        });
    });
});
