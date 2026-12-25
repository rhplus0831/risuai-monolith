/**
 * Per-million-token pricing table (prioritizing Gemini models, plus major Claude/OpenAI models)
 * and pure USD cost calculation with cache-read discounts and long-context tiers.
 */

import type { ModelProfile } from "../database.ts";
import { LLMFormat } from "../llm.ts";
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
    // Opus 5 and 4.5 to 4.8. Opus 5.5 and later cost less, Opus 4 and 4.1 (the next row) three times as much.
    {
        match: /claude-opus-(?:5(?![-.]?\d)|4[-.][5-8]\b)/i,
        rates: {
            inputPerMillion: 5.0,
            cacheReadPerMillion: 0.5,
            cacheWritePerMillion: 6.25,
            outputPerMillion: 25.0,
        },
    },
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
        match: /claude-haiku-4/i,
        rates: {
            inputPerMillion: 1.0,
            cacheReadPerMillion: 0.1,
            cacheWritePerMillion: 1.25,
            outputPerMillion: 5.0,
        },
    },
    {
        match: /claude-3-5-haiku/i,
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
 * Builds `ModelPriceRates` from a profile's optional token prices when both input and output are valid.
 * An absent cache read price bills cached input at the input price; an absent cache write price leaves
 * cache writes at the input price too.
 */
export function modelProfilePriceRates(
    profile:
        | Pick<
              ModelProfile,
              | "inputPricePerMillion"
              | "outputPricePerMillion"
              | "cacheReadPricePerMillion"
              | "cacheWritePricePerMillion"
          >
        | null
        | undefined,
): ModelPriceRates | null {
    if (!profile) return null;
    const input = profile.inputPricePerMillion;
    const output = profile.outputPricePerMillion;
    if (!isTokenPrice(input) || !isTokenPrice(output)) return null;
    const cacheRead = profile.cacheReadPricePerMillion;
    const cacheWrite = profile.cacheWritePricePerMillion;
    return {
        inputPerMillion: input,
        cacheReadPerMillion: isTokenPrice(cacheRead) ? cacheRead : input,
        ...(isTokenPrice(cacheWrite) ? { cacheWritePerMillion: cacheWrite } : {}),
        outputPerMillion: output,
    };
}

/**
 * Maps `profile.id -> ModelPriceRates` for Custom API (`modelId === "reverse_proxy"`) connections
 * whose input and output prices are both valid (first profile per id). The map has no prototype, so
 * an id such as `constructor` finds nothing.
 */
export function reverseProxyProfilePrices(
    profiles: readonly ModelProfile[] | null | undefined,
): Readonly<Record<string, ModelPriceRates>> {
    const overrides: Record<string, ModelPriceRates> = Object.create(null);
    const seen = new Set<string>();
    for (const profile of Array.isArray(profiles) ? profiles : []) {
        const id = profile?.id;
        if (typeof id !== "string" || !id || seen.has(id)) continue;
        seen.add(id);
        if (profile.modelId !== "reverse_proxy") continue;
        const rates = modelProfilePriceRates(profile);
        if (rates) {
            overrides[id] = rates;
        }
    }
    return overrides;
}

/** An `LLMFormat` code's persisted name (e.g. `"OpenAICompatible"`), or `null` if unknown. */
function llmFormatName(format: LLMFormat): string | null {
    for (const [name, value] of Object.entries(LLMFormat)) {
        if (value === format) return name;
    }
    return null;
}

/** Normalizes an endpoint URL using the same `origin + pathname` rule as prompt snapshots (query stripped). */
export function normalizeEndpointForMatch(url: string | null | undefined): string | null {
    if (typeof url !== "string") return null;
    const trimmed = url.trim().replace(/^risu::/, "");
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        const base = trimmed.split("?")[0]?.split("#")[0] ?? "";
        return base || null;
    }
}

const stripTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

function decodeUriComponentSafe(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

const GOOGLE_CLOUD_ENDPOINT_RE = /^(.*)\/models\/(.+):(?:streamGenerateContent|generateContent)$/;
const GOOGLE_CLOUD_DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/** Mirrors `autofillRequestUrl` path completion in the OpenAI / Mistral / Responses / Anthropic adapters. */
function autofillReverseProxyEndpoint(profileEndpoint: string, format: LLMFormat): string | null {
    switch (format) {
        case LLMFormat.OpenAICompatible:
        case LLMFormat.Mistral: {
            if (profileEndpoint.endsWith("v1")) return `${profileEndpoint}/chat/completions`;
            if (profileEndpoint.endsWith("v1/")) return `${profileEndpoint}chat/completions`;
            if (profileEndpoint.endsWith("completions") || profileEndpoint.endsWith("completions/")) {
                return profileEndpoint;
            }
            return `${stripTrailingSlash(profileEndpoint)}/v1/chat/completions`;
        }
        case LLMFormat.OpenAIResponseAPI: {
            try {
                const parsed = new URL(profileEndpoint);
                const segments = parsed.pathname.split("/").filter(Boolean);
                const last = segments[segments.length - 1] ?? "";
                if (last === "responses") return profileEndpoint;
                if (last === "v1") {
                    parsed.pathname = parsed.pathname.replace(/\/?$/, "/responses");
                } else {
                    parsed.pathname = parsed.pathname.replace(/\/?$/, "/v1/responses");
                }
                return `${parsed.origin}${parsed.pathname}`;
            } catch {
                return null;
            }
        }
        case LLMFormat.Anthropic: {
            if (profileEndpoint.endsWith("v1")) return `${profileEndpoint}/messages`;
            if (profileEndpoint.endsWith("v1/")) return `${profileEndpoint}messages`;
            if (profileEndpoint.endsWith("messages") || profileEndpoint.endsWith("messages/")) {
                return profileEndpoint;
            }
            return `${stripTrailingSlash(profileEndpoint)}/v1/messages`;
        }
        default:
            return null;
    }
}

function endpointMatchesReverseProxyProfile(snapEndpoint: string, profile: ModelProfile): boolean {
    const profileEndpoint =
        normalizeEndpointForMatch(profile.forceReplaceUrl) ??
        (profile.customAPIFormat === LLMFormat.GoogleCloud ? GOOGLE_CLOUD_DEFAULT_BASE_URL : null);
    if (!profileEndpoint) return false;
    if (profile.customAPIFormat === LLMFormat.GoogleCloud) {
        const match = GOOGLE_CLOUD_ENDPOINT_RE.exec(snapEndpoint);
        if (!match) return false;
        const snapBase = stripTrailingSlash(match[1]);
        const snapModel = decodeUriComponentSafe(match[2]);
        return snapBase === stripTrailingSlash(profileEndpoint) && snapModel === profile.customProxyRequestModel;
    }
    if (snapEndpoint === profileEndpoint) return true;
    const autofilled = autofillReverseProxyEndpoint(profileEndpoint, profile.customAPIFormat);
    return autofilled !== null && snapEndpoint === autofilled;
}

function sameTokenRates(a: ModelPriceRates, b: ModelPriceRates): boolean {
    return (
        a.inputPerMillion === b.inputPerMillion &&
        a.outputPerMillion === b.outputPerMillion &&
        a.cacheReadPerMillion === b.cacheReadPerMillion &&
        (a.cacheWritePerMillion ?? a.inputPerMillion) === (b.cacheWritePerMillion ?? b.inputPerMillion)
    );
}

/** Row metadata used to reverse-match an unpriced past `reverse_proxy` request against Custom API connections. */
export interface ReverseProxyMatchInput {
    snapshotModelId?: string | null;
    generationModel?: string | null;
    provider?: string | null;
    endpoint?: string | null;
}

/**
 * Reverse-matches an unpriced `reverse_proxy` snapshot or live message row against configured Custom API
 * (`modelId === "reverse_proxy"`) profiles with valid input and output prices.
 *
 * Returns the matched rates only when at least one priced connection matches and every matching connection
 * agrees on all four effective rates; returns `null` on no match or conflicting rates.
 */
export function matchReverseProxyProfileRates(
    input: ReverseProxyMatchInput,
    profiles: readonly ModelProfile[] | null | undefined,
): ModelPriceRates | null {
    if (!Array.isArray(profiles) || profiles.length === 0) return null;
    if (input.snapshotModelId != null && input.snapshotModelId !== "reverse_proxy") return null;

    const isReverseProxySnapshot = input.snapshotModelId === "reverse_proxy";
    const customGenModel =
        typeof input.generationModel === "string" && input.generationModel.startsWith("custom-")
            ? input.generationModel.slice("custom-".length)
            : null;
    if (!isReverseProxySnapshot && customGenModel === null) return null;

    const provider = typeof input.provider === "string" && input.provider.trim() ? input.provider.trim() : null;
    const endpoint = normalizeEndpointForMatch(input.endpoint);

    // Without a non-empty request model name, matching requires both endpoint and provider format.
    if ((customGenModel === null || customGenModel.length === 0) && (endpoint === null || provider === null)) {
        return null;
    }

    let matched: ModelPriceRates | null = null;
    for (const profile of profiles) {
        if (!profile || profile.modelId !== "reverse_proxy") continue;
        const rates = modelProfilePriceRates(profile);
        if (!rates) continue;
        if (provider !== null && llmFormatName(profile.customAPIFormat) !== provider) continue;
        if (customGenModel !== null && profile.customProxyRequestModel !== customGenModel) continue;
        if (endpoint !== null && !endpointMatchesReverseProxyProfile(endpoint, profile)) continue;

        if (!matched) {
            matched = rates;
        } else if (!sameTokenRates(matched, rates)) {
            return null;
        }
    }
    return matched;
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

    // Unpriced Custom API (`reverse_proxy` / `custom-*`) requests never estimate from the built-in catalog.
    if (raw === "reverse_proxy" || normalized.startsWith("custom-")) return null;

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
 * Custom overrides (`source === "custom"`) take precedence over `usage.providerCostUsd`.
 * Otherwise, when `usage.providerCostUsd` is supplied (e.g., OpenRouter), `totalUsd` preserves the provider's
 * figure while still estimating the breakdown/savings when catalog rates are available.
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
    // The catalogue holds Claude's five-minute rate. A write for one hour costs twice the input price on every model.
    const hourTokens = Math.min(cacheWriteTokens, usage.cacheWrite1hTokens ?? 0);
    const hourRate = source === "catalog" && rates.cacheWritePerMillion !== undefined ? 2 * inputRate : cacheWriteRate;
    const cacheWriteUsd =
        ((cacheWriteTokens - hourTokens) / 1_000_000) * cacheWriteRate + (hourTokens / 1_000_000) * hourRate;
    const billedOutputTokens = usage.outputTokens + (usage.reasoningTokens ?? 0);
    const outputUsd = (billedOutputTokens / 1_000_000) * outputRate;
    const computedTotal = inputUsd + cacheReadUsd + cacheWriteUsd + outputUsd;

    const savedUsd =
        usage.cacheReadTokens > 0 && inputRate > cacheReadRate
            ? (usage.cacheReadTokens / 1_000_000) * (inputRate - cacheReadRate)
            : 0;

    if (source !== "custom" && usage.providerCostUsd !== undefined) {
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
