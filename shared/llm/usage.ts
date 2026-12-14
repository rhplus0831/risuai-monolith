/**
 * Provider-agnostic token usage and cost types plus pure parsers for Gemini (`usageMetadata`),
 * Anthropic (`usage`), and OpenAI Chat/Responses (`usage`).
 */

export type TokenUsageSource = "provider" | "estimated";

/**
 * Normalized token accounting for one generation (or the sum across a tool-calling loop).
 * `inputTokens` is the total prompt input (`uncachedInputTokens + cacheReadTokens + cacheWriteTokens`).
 */
export interface MessageTokenUsage {
    inputTokens: number;
    uncachedInputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens?: number;
    outputTokens: number;
    reasoningTokens?: number;
    totalTokens: number;
    /** Number of provider exchanges aggregated into this usage (omitted or 1 for a single call). */
    calls?: number;
    source: TokenUsageSource;
    /** Provider-reported total USD cost when returned directly (e.g., OpenRouter `usage.cost`). */
    providerCostUsd?: number;
}

export type GenerationPricingSource = "provider" | "catalog" | "custom";

/** USD cost snapshot computed at generation time (or recomputed for display). */
export interface MessageGenerationCost {
    totalUsd: number;
    inputUsd: number;
    cacheReadUsd: number;
    cacheWriteUsd?: number;
    outputUsd: number;
    /** Estimated USD saved compared to paying full uncached input price for `cacheReadTokens`. */
    savedUsd?: number;
    pricingSource: GenerationPricingSource;
    /** True when the provider's long-context pricing tier (e.g., Gemini >200K input) applied. */
    longContext?: boolean;
}

const nonNegativeInt = (value: unknown): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return Math.round(value);
};

const nonNegativeFinite = (value: unknown): number | undefined => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
    return value;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};

/** Parses Google AI Studio / Vertex `usageMetadata` into a normalized `MessageTokenUsage`. */
export function parseGeminiUsageMetadata(raw: unknown): MessageTokenUsage | null {
    if (!isPlainObject(raw)) return null;
    const promptTokenCount = nonNegativeInt(raw.promptTokenCount);
    const cachedContentTokenCount = nonNegativeInt(raw.cachedContentTokenCount) ?? 0;
    const candidatesTokenCount = nonNegativeInt(raw.candidatesTokenCount) ?? 0;
    const thoughtsTokenCount = nonNegativeInt(raw.thoughtsTokenCount);
    const totalTokenCount = nonNegativeInt(raw.totalTokenCount);

    if (promptTokenCount === undefined && totalTokenCount === undefined && candidatesTokenCount === 0) {
        return null;
    }

    const inputTokens =
        promptTokenCount ?? Math.max(0, (totalTokenCount ?? 0) - candidatesTokenCount - (thoughtsTokenCount ?? 0));
    const cacheReadTokens = Math.min(cachedContentTokenCount, inputTokens);
    const uncachedInputTokens = Math.max(0, inputTokens - cacheReadTokens);
    const outputTokens = candidatesTokenCount;
    const totalTokens = totalTokenCount ?? inputTokens + outputTokens + (thoughtsTokenCount ?? 0);

    return {
        inputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        outputTokens,
        ...(thoughtsTokenCount !== undefined && thoughtsTokenCount > 0 ? { reasoningTokens: thoughtsTokenCount } : {}),
        totalTokens,
        calls: 1,
        source: "provider",
    };
}

/** Parses Anthropic Messages API `usage` (`message_start` + `message_delta` merged or buffered). */
export function parseAnthropicUsage(raw: unknown): MessageTokenUsage | null {
    if (!isPlainObject(raw)) return null;
    const baseInput = nonNegativeInt(raw.input_tokens);
    const cacheRead = nonNegativeInt(raw.cache_read_input_tokens) ?? 0;
    const cacheWrite = nonNegativeInt(raw.cache_creation_input_tokens) ?? 0;
    const outputTokens = nonNegativeInt(raw.output_tokens) ?? 0;

    if (baseInput === undefined && cacheRead === 0 && cacheWrite === 0 && outputTokens === 0) {
        return null;
    }

    const uncachedInputTokens = baseInput ?? 0;
    const inputTokens = uncachedInputTokens + cacheRead + cacheWrite;
    return {
        inputTokens,
        uncachedInputTokens,
        cacheReadTokens: cacheRead,
        ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        calls: 1,
        source: "provider",
    };
}

/** Parses OpenAI Chat Completions, Responses API, and OpenRouter `usage` objects. */
export function parseOpenAIUsage(raw: unknown): MessageTokenUsage | null {
    if (!isPlainObject(raw)) return null;
    const promptTokens = nonNegativeInt(raw.prompt_tokens) ?? nonNegativeInt(raw.input_tokens);
    const completionTokens = nonNegativeInt(raw.completion_tokens) ?? nonNegativeInt(raw.output_tokens);
    const totalTokensRaw = nonNegativeInt(raw.total_tokens);

    if (promptTokens === undefined && completionTokens === undefined && totalTokensRaw === undefined) {
        return null;
    }

    const promptDetails = isPlainObject(raw.prompt_tokens_details)
        ? raw.prompt_tokens_details
        : isPlainObject(raw.input_tokens_details)
          ? raw.input_tokens_details
          : null;
    const completionDetails = isPlainObject(raw.completion_tokens_details)
        ? raw.completion_tokens_details
        : isPlainObject(raw.output_tokens_details)
          ? raw.output_tokens_details
          : null;

    const inputTokens = promptTokens ?? Math.max(0, (totalTokensRaw ?? 0) - (completionTokens ?? 0));
    const cacheReadRaw =
        nonNegativeInt(promptDetails?.cached_tokens) ?? nonNegativeInt(raw.prompt_cache_hit_tokens) ?? 0;
    const cacheWriteRaw = nonNegativeInt(promptDetails?.cache_write_tokens) ?? 0;
    const cacheReadTokens = Math.min(cacheReadRaw, inputTokens);
    const cacheWriteTokens = Math.min(cacheWriteRaw, Math.max(0, inputTokens - cacheReadTokens));
    const uncachedInputTokens = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);

    const reasoningTokens = nonNegativeInt(completionDetails?.reasoning_tokens);
    // OpenAI's completion_tokens / output_tokens already includes reasoning_tokens; separate them for display.
    const rawOutput = completionTokens ?? Math.max(0, (totalTokensRaw ?? 0) - inputTokens);
    const outputTokens =
        reasoningTokens !== undefined && reasoningTokens <= rawOutput ? rawOutput - reasoningTokens : rawOutput;
    const totalTokens = totalTokensRaw ?? inputTokens + rawOutput;
    const providerCostUsd = nonNegativeFinite(raw.cost);

    return {
        inputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        outputTokens,
        ...(reasoningTokens !== undefined && reasoningTokens > 0 ? { reasoningTokens } : {}),
        totalTokens,
        calls: 1,
        source: "provider",
        ...(providerCostUsd !== undefined ? { providerCostUsd } : {}),
    };
}

/** Sums multiple per-exchange usages (e.g., across a multi-round tool loop) into one total. */
export function mergeTokenUsages(usages: readonly MessageTokenUsage[]): MessageTokenUsage | undefined {
    if (usages.length === 0) return undefined;
    if (usages.length === 1) return { ...usages[0] };

    let inputTokens = 0;
    let uncachedInputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let outputTokens = 0;
    let reasoningTokens = 0;
    let totalTokens = 0;
    let calls = 0;
    let providerCostUsd = 0;
    let hasProviderCost = false;
    let source: TokenUsageSource = "provider";

    for (const u of usages) {
        inputTokens += u.inputTokens;
        uncachedInputTokens += u.uncachedInputTokens;
        cacheReadTokens += u.cacheReadTokens;
        cacheWriteTokens += u.cacheWriteTokens ?? 0;
        outputTokens += u.outputTokens;
        reasoningTokens += u.reasoningTokens ?? 0;
        totalTokens += u.totalTokens;
        calls += u.calls ?? 1;
        if (u.providerCostUsd !== undefined) {
            providerCostUsd += u.providerCostUsd;
            hasProviderCost = true;
        }
        if (u.source === "estimated") source = "estimated";
    }

    return {
        inputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        outputTokens,
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        totalTokens,
        calls,
        source,
        ...(hasProviderCost ? { providerCostUsd } : {}),
    };
}

/** Fraction of input tokens served from prompt cache in `[0, 1]`, or `null` when input is zero. */
export function cacheHitRate(
    usage: Pick<MessageTokenUsage, "inputTokens" | "cacheReadTokens"> | undefined | null,
): number | null {
    if (!usage || usage.inputTokens <= 0) return null;
    return Math.min(1, Math.max(0, usage.cacheReadTokens / usage.inputTokens));
}

/** Runtime validator for persisted `MessageTokenUsage` (used by reroll candidate checks and routes). */
export function isMessageTokenUsage(value: unknown): value is MessageTokenUsage {
    if (!isPlainObject(value)) return false;
    const fin = (k: string) =>
        typeof value[k] === "number" && Number.isFinite(value[k] as number) && (value[k] as number) >= 0;
    const optFin = (k: string) => value[k] === undefined || fin(k);
    return (
        fin("inputTokens") &&
        fin("uncachedInputTokens") &&
        fin("cacheReadTokens") &&
        optFin("cacheWriteTokens") &&
        fin("outputTokens") &&
        optFin("reasoningTokens") &&
        fin("totalTokens") &&
        optFin("calls") &&
        optFin("providerCostUsd") &&
        (value.source === "provider" || value.source === "estimated")
    );
}

/** Runtime validator for persisted `MessageGenerationCost`. */
export function isMessageGenerationCost(value: unknown): value is MessageGenerationCost {
    if (!isPlainObject(value)) return false;
    const fin = (k: string) =>
        typeof value[k] === "number" && Number.isFinite(value[k] as number) && (value[k] as number) >= 0;
    const optFin = (k: string) => value[k] === undefined || fin(k);
    return (
        fin("totalUsd") &&
        fin("inputUsd") &&
        fin("cacheReadUsd") &&
        optFin("cacheWriteUsd") &&
        fin("outputUsd") &&
        optFin("savedUsd") &&
        (value.pricingSource === "provider" || value.pricingSource === "catalog" || value.pricingSource === "custom") &&
        (value.longContext === undefined || typeof value.longContext === "boolean")
    );
}
