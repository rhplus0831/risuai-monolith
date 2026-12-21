/**
 * Per-million-token pricing table (prioritizing Gemini models, plus major Claude/OpenAI models)
 * and pure USD cost calculation with cache-read discounts and long-context tiers.
 */

import type { CustomModel } from "../database.ts";
import type { GenerationPricingSource, MessageGenerationCost, MessageTokenUsage } from "./usage.ts";

/** Token rates in USD per 1,000,000 tokens. */
export interface ModelPriceRates {
    inputPerMillion: number;
    cacheReadPerMillion: number;
    /** Optional cache creation rate (e.g., Anthropic 1.25x for 5m TTL). Implicit caching omits this. */
    cacheWritePerMillion?: number;
    /** Applied to both standard output tokens and thinking/reasoning tokens. */
    outputPerMillion: number;
    /** Prompt token threshold above which long-context rates apply (e.g., Gemini 200,000). */
    longContextThreshold?: number;
    longContextInputPerMillion?: number;
    longContextCacheReadPerMillion?: number;
    longContextOutputPerMillion?: number;
}

type CatalogEntry = {
    /** Exact model id or prefix matcher (checked in order; more specific entries first). */
    match: RegExp;
    rates: ModelPriceRates;
};

/**
 * Static reference rates in USD per 1M tokens.
 * Gemini implicit caching gives a 75%–90% discount on cached input with no cache-write surcharge,
 * and Gemini thinking tokens are billed at the output rate.
 */
const CATALOG_PRICING: readonly CatalogEntry[] = [
    // ===== Gemini 4 / 3.x / 3 Series =====
    {
        match: /^gemini-4-carbon\b/i,
        rates: {
            inputPerMillion: 4.0,
            cacheReadPerMillion: 0.2,
            outputPerMillion: 20.0,
        },
    },
    {
        match: /^gemini-4-neon\b/i,
        rates: {
            inputPerMillion: 3.0,
            cacheReadPerMillion: 0.15,
            outputPerMillion: 15.0,
        },
    },
    {
        match: /^gemini-(?:4-hydrogen|helium)\b/i,
        rates: {
            inputPerMillion: 1.5,
            cacheReadPerMillion: 0.075,
            outputPerMillion: 7.5,
        },
    },
    {
        match: /^gemini-4-argon\b/i,
        rates: {
            inputPerMillion: 2.0,
            cacheReadPerMillion: 0.2,
            outputPerMillion: 12.0,
            longContextThreshold: 200_000,
            longContextInputPerMillion: 4.0,
            longContextCacheReadPerMillion: 0.4,
            longContextOutputPerMillion: 18.0,
        },
    },
    {
        match: /^gemini-3(?:\.1)?-pro\b/i,
        rates: {
            inputPerMillion: 2.0,
            cacheReadPerMillion: 0.2,
            outputPerMillion: 12.0,
            longContextThreshold: 200_000,
            longContextInputPerMillion: 4.0,
            longContextCacheReadPerMillion: 0.4,
            longContextOutputPerMillion: 18.0,
        },
    },
    {
        match: /^gemini-3\.5-flash-lite\b/i,
        rates: {
            inputPerMillion: 0.1,
            cacheReadPerMillion: 0.01,
            outputPerMillion: 0.4,
        },
    },
    {
        match: /^(?:gemini-3(?:\.[5-8])?-flash\b|gemini-flash-latest$)/i,
        rates: {
            inputPerMillion: 0.5,
            cacheReadPerMillion: 0.05,
            outputPerMillion: 3.0,
        },
    },

    // ===== Gemini 2.5 Series =====
    {
        match: /^gemini-2\.5-pro\b/i,
        rates: {
            inputPerMillion: 1.25,
            cacheReadPerMillion: 0.125,
            outputPerMillion: 10.0,
            longContextThreshold: 200_000,
            longContextInputPerMillion: 2.5,
            longContextCacheReadPerMillion: 0.25,
            longContextOutputPerMillion: 15.0,
        },
    },
    {
        match: /^gemini-2\.5-flash-lite\b/i,
        rates: {
            inputPerMillion: 0.1,
            cacheReadPerMillion: 0.01,
            outputPerMillion: 0.4,
        },
    },
    {
        match: /^gemini-2\.5-flash\b/i,
        rates: {
            inputPerMillion: 0.3,
            cacheReadPerMillion: 0.03,
            outputPerMillion: 2.5,
        },
    },

    // ===== Gemini 2.0 Series =====
    {
        match: /^gemini-2\.0-flash-lite\b/i,
        rates: {
            inputPerMillion: 0.075,
            cacheReadPerMillion: 0.01875,
            outputPerMillion: 0.3,
        },
    },
    {
        match: /^gemini-2\.0-flash\b/i,
        rates: {
            inputPerMillion: 0.1,
            cacheReadPerMillion: 0.025,
            outputPerMillion: 0.4,
        },
    },

    // ===== Anthropic Claude (bonus coverage) =====
    {
        match: /claude-(?:opus-4|4-opus)/i,
        rates: {
            inputPerMillion: 15.0,
            cacheReadPerMillion: 1.5,
            cacheWritePerMillion: 18.75,
            outputPerMillion: 75.0,
        },
    },
    {
        match: /claude-(?:sonnet-4|3-7-sonnet|3-5-sonnet)/i,
        rates: {
            inputPerMillion: 3.0,
            cacheReadPerMillion: 0.3,
            cacheWritePerMillion: 3.75,
            outputPerMillion: 15.0,
        },
    },
    {
        match: /claude-(?:haiku-4|3-5-haiku)/i,
        rates: {
            inputPerMillion: 0.8,
            cacheReadPerMillion: 0.08,
            cacheWritePerMillion: 1.0,
            outputPerMillion: 4.0,
        },
    },

    // ===== OpenAI (bonus coverage) =====
    {
        match: /\bgpt-4\.1-mini\b/i,
        rates: { inputPerMillion: 0.4, cacheReadPerMillion: 0.1, outputPerMillion: 1.6 },
    },
    {
        match: /\bgpt-4\.1-nano\b/i,
        rates: { inputPerMillion: 0.1, cacheReadPerMillion: 0.025, outputPerMillion: 0.4 },
    },
    {
        match: /\bgpt-4\.1\b/i,
        rates: { inputPerMillion: 2.0, cacheReadPerMillion: 0.5, outputPerMillion: 8.0 },
    },
    {
        match: /\bgpt-4o-mini\b/i,
        rates: { inputPerMillion: 0.15, cacheReadPerMillion: 0.075, outputPerMillion: 0.6 },
    },
    {
        match: /\bgpt-4o\b/i,
        rates: { inputPerMillion: 2.5, cacheReadPerMillion: 1.25, outputPerMillion: 10.0 },
    },
];

/** Normalizes prefixes like `google/gemini-2.5-pro`, `vertex_gemini-2.5-pro`, or `models/gemini-2.5-pro`. */
export function normalizeModelIdForPricing(modelId: string): string {
    return modelId
        .trim()
        .replace(/^(?:models\/|google\/|vertex[_/-]|anthropic\/|openai\/)/i, "")
        .toLowerCase();
}

/** Whether `value` is a usable USD price: a finite, non-negative number. */
export function isTokenPrice(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * The `customOverrides` for `calculateGenerationCost` from the `xcustom:::` definitions: one entry per model id
 * whose input and output prices are both set (the first definition of an id, as request dispatch picks it). An
 * absent cache read price bills cached input at the input price; an absent cache write price leaves cache
 * writes at the input price too. The map has no prototype, so a model id such as `constructor` finds nothing.
 */
export function customModelPriceOverrides(
    customModels: readonly CustomModel[] | null | undefined,
): Readonly<Record<string, ModelPriceRates>> {
    const overrides: Record<string, ModelPriceRates> = Object.create(null);
    const seen = new Set<string>();
    for (const model of Array.isArray(customModels) ? customModels : []) {
        const id = model?.id;
        if (typeof id !== "string" || !id.startsWith("xcustom:::") || seen.has(id)) continue;
        seen.add(id);
        const input = model.inputPricePerMillion;
        const output = model.outputPricePerMillion;
        if (!isTokenPrice(input) || !isTokenPrice(output)) continue;
        const cacheRead = model.cacheReadPricePerMillion;
        const cacheWrite = model.cacheWritePricePerMillion;
        overrides[id] = {
            inputPerMillion: input,
            cacheReadPerMillion: isTokenPrice(cacheRead) ? cacheRead : input,
            ...(isTokenPrice(cacheWrite) ? { cacheWritePerMillion: cacheWrite } : {}),
            outputPerMillion: output,
        };
    }
    return overrides;
}

/** Resolves USD per-1M rates for `modelId`, preferring exact/normalized custom overrides over the built-in catalog. */
export function resolveModelPricing(
    modelId: string | null | undefined,
    customOverrides?: Readonly<Record<string, ModelPriceRates>>,
): { rates: ModelPriceRates; source: Exclude<GenerationPricingSource, "provider"> } | null {
    if (!modelId || !modelId.trim()) return null;
    const raw = modelId.trim();
    const normalized = normalizeModelIdForPricing(raw);

    if (customOverrides) {
        const direct = customOverrides[raw] ?? customOverrides[normalized];
        if (direct) return { rates: direct, source: "custom" };
    }

    for (const entry of CATALOG_PRICING) {
        if (entry.match.test(normalized) || entry.match.test(raw)) {
            return { rates: entry.rates, source: "catalog" };
        }
    }
    return null;
}

const roundUsd = (usd: number): number => Math.round(usd * 1e9) / 1e9;

/**
 * Computes USD cost and cache savings for one generation.
 * When `usage.providerCostUsd` is supplied (e.g., OpenRouter), `totalUsd` preserves the provider's figure
 * while still estimating the breakdown/savings when catalog rates are available.
 */
export function calculateGenerationCost(
    modelId: string | null | undefined,
    usage: MessageTokenUsage | undefined | null,
    options: { customOverrides?: Readonly<Record<string, ModelPriceRates>> } = {},
): MessageGenerationCost | undefined {
    if (!usage) return undefined;

    const resolved = resolveModelPricing(modelId, options.customOverrides);
    if (!resolved) {
        if (usage.providerCostUsd !== undefined) {
            return {
                totalUsd: roundUsd(usage.providerCostUsd),
                inputUsd: 0,
                cacheReadUsd: 0,
                outputUsd: 0,
                pricingSource: "provider",
            };
        }
        return undefined;
    }

    const { rates, source } = resolved;
    const longContext = rates.longContextThreshold !== undefined && usage.inputTokens > rates.longContextThreshold;

    const inputRate =
        longContext && rates.longContextInputPerMillion !== undefined
            ? rates.longContextInputPerMillion
            : rates.inputPerMillion;
    const cacheReadRate =
        longContext && rates.longContextCacheReadPerMillion !== undefined
            ? rates.longContextCacheReadPerMillion
            : rates.cacheReadPerMillion;
    const cacheWriteRate = rates.cacheWritePerMillion ?? inputRate;
    const outputRate =
        longContext && rates.longContextOutputPerMillion !== undefined
            ? rates.longContextOutputPerMillion
            : rates.outputPerMillion;

    const inputUsd = (usage.uncachedInputTokens / 1_000_000) * inputRate;
    const cacheReadUsd = (usage.cacheReadTokens / 1_000_000) * cacheReadRate;
    const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
    const cacheWriteUsd = cacheWriteTokens > 0 ? (cacheWriteTokens / 1_000_000) * cacheWriteRate : 0;
    const billedOutputTokens = usage.outputTokens + (usage.reasoningTokens ?? 0);
    const outputUsd = (billedOutputTokens / 1_000_000) * outputRate;
    const computedTotal = inputUsd + cacheReadUsd + cacheWriteUsd + outputUsd;

    const savedUsd =
        usage.cacheReadTokens > 0 && inputRate > cacheReadRate
            ? (usage.cacheReadTokens / 1_000_000) * (inputRate - cacheReadRate)
            : 0;

    if (usage.providerCostUsd !== undefined) {
        return {
            totalUsd: roundUsd(usage.providerCostUsd),
            inputUsd: roundUsd(inputUsd),
            cacheReadUsd: roundUsd(cacheReadUsd),
            ...(cacheWriteUsd > 0 ? { cacheWriteUsd: roundUsd(cacheWriteUsd) } : {}),
            outputUsd: roundUsd(outputUsd),
            ...(savedUsd > 0 ? { savedUsd: roundUsd(savedUsd) } : {}),
            pricingSource: "provider",
            ...(longContext ? { longContext: true } : {}),
        };
    }

    return {
        totalUsd: roundUsd(computedTotal),
        inputUsd: roundUsd(inputUsd),
        cacheReadUsd: roundUsd(cacheReadUsd),
        ...(cacheWriteUsd > 0 ? { cacheWriteUsd: roundUsd(cacheWriteUsd) } : {}),
        outputUsd: roundUsd(outputUsd),
        ...(savedUsd > 0 ? { savedUsd: roundUsd(savedUsd) } : {}),
        pricingSource: source,
        ...(longContext ? { longContext: true } : {}),
    };
}

/** Formats a USD amount concisely for badges and dashboards (e.g., `$0.0042`, `$1.24`, `<$0.0001`). */
export function formatUsd(usd: number | undefined | null): string {
    if (usd === undefined || usd === null || !Number.isFinite(usd)) return "—";
    if (usd === 0) return "$0.00";
    if (usd < 0.0001) return "<$0.0001";
    if (usd < 0.01) return `$${usd.toFixed(4)}`;
    if (usd < 1) return `$${usd.toFixed(3)}`;
    return `$${usd.toFixed(2)}`;
}
