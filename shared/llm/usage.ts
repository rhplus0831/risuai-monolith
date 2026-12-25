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
    /** The part of `cacheWriteTokens` that went to Claude's one-hour cache, which costs more than the five-minute one. */
    cacheWrite1hTokens?: number;
    outputTokens: number;
    reasoningTokens?: number;
    totalTokens: number;
    /** Number of provider exchanges aggregated into this usage (omitted or 1 for a single call). */
    calls?: number;
    source: TokenUsageSource;
    /** Provider-reported total USD cost when returned directly (e.g., OpenRouter `usage.cost`). */
    providerCostUsd?: number;
    /**
     * Whether the provider gave a cache read count: `false` when it reported usage without one, so
     * `cacheReadTokens` is 0 only for want of a count. Every parser sets it; Gemini omits its count when nothing
     * was read, so its usage is always `true`. Absent in usage stored before the field, where only a positive
     * `cacheReadTokens` shows that a count was there (`reportsCacheRead`).
     */
    cacheReadReported?: boolean;
}

/**
 * Whether `usage` says how much the provider read from its cache. Usage stored before `cacheReadReported`
 * does only with reads above 0: its 0 may stand for a count the provider left out.
 */
export function reportsCacheRead(
    usage: Pick<MessageTokenUsage, "cacheReadReported" | "cacheReadTokens"> | undefined | null,
): boolean {
    if (!usage) return false;
    return usage.cacheReadReported ?? usage.cacheReadTokens > 0;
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
        cacheReadReported: true,
    };
}

/** Parses Anthropic Messages API `usage` (`message_start` + `message_delta` merged or buffered). */
export function parseAnthropicUsage(raw: unknown): MessageTokenUsage | null {
    if (!isPlainObject(raw)) return null;
    const baseInput = nonNegativeInt(raw.input_tokens);
    const cacheReadCount = nonNegativeInt(raw.cache_read_input_tokens);
    const cacheRead = cacheReadCount ?? 0;
    const cacheWrite = nonNegativeInt(raw.cache_creation_input_tokens) ?? 0;
    const byLifetime = isPlainObject(raw.cache_creation) ? raw.cache_creation : {};
    const cacheWrite1h = Math.min(cacheWrite, nonNegativeInt(byLifetime.ephemeral_1h_input_tokens) ?? 0);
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
        ...(cacheWrite1h > 0 ? { cacheWrite1hTokens: cacheWrite1h } : {}),
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        calls: 1,
        source: "provider",
        cacheReadReported: cacheReadCount !== undefined,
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
    const cacheReadCount = nonNegativeInt(promptDetails?.cached_tokens) ?? nonNegativeInt(raw.prompt_cache_hit_tokens);
    const cacheReadRaw = cacheReadCount ?? 0;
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
        cacheReadReported: cacheReadCount !== undefined,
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
    let cacheWrite1hTokens = 0;
    let outputTokens = 0;
    let reasoningTokens = 0;
    let totalTokens = 0;
    let calls = 0;
    let providerCostUsd = 0;
    let hasProviderCost = false;
    let source: TokenUsageSource = "provider";
    let cacheReadReported = true;

    for (const u of usages) {
        inputTokens += u.inputTokens;
        uncachedInputTokens += u.uncachedInputTokens;
        cacheReadTokens += u.cacheReadTokens;
        cacheWriteTokens += u.cacheWriteTokens ?? 0;
        cacheWrite1hTokens += u.cacheWrite1hTokens ?? 0;
        outputTokens += u.outputTokens;
        reasoningTokens += u.reasoningTokens ?? 0;
        totalTokens += u.totalTokens;
        calls += u.calls ?? 1;
        if (u.providerCostUsd !== undefined) {
            providerCostUsd += u.providerCostUsd;
            hasProviderCost = true;
        }
        if (u.source === "estimated") source = "estimated";
        // One exchange without a count leaves the sum's reads a lower bound, not a known figure.
        if (!reportsCacheRead(u)) cacheReadReported = false;
    }

    return {
        inputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        ...(cacheWrite1hTokens > 0 ? { cacheWrite1hTokens } : {}),
        outputTokens,
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        totalTokens,
        calls,
        source,
        ...(hasProviderCost ? { providerCostUsd } : {}),
        cacheReadReported,
    };
}

/** What one request, or several together, used and cost; a part nobody reported is absent. */
export type GenerationFigures = { usage?: MessageTokenUsage; cost?: MessageGenerationCost };

/** Rounded as a single cost is, so a sum of sums stays exact. The later cost names the price source. */
function addCosts(a: MessageGenerationCost, b: MessageGenerationCost): MessageGenerationCost {
    const sum = { ...a, ...b };
    for (const key of ["totalUsd", "inputUsd", "cacheReadUsd", "cacheWriteUsd", "outputUsd", "savedUsd"] as const) {
        if (sum[key] !== undefined) sum[key] = Math.round(((a[key] ?? 0) + (b[key] ?? 0)) * 1e9) / 1e9;
    }
    return sum;
}

/** Adds up figures. A malformed part adds nothing: a stored sum must pass the validators below. */
export function sumFigures(parts: readonly (Readonly<GenerationFigures> | undefined)[]): GenerationFigures {
    const usage = mergeTokenUsages(parts.map((part) => part?.usage).filter(isMessageTokenUsage));
    const costs = parts.map((part) => part?.cost).filter(isMessageGenerationCost);
    return { ...(usage ? { usage } : {}), ...(costs.length > 0 ? { cost: { ...costs.reduce(addCosts) } } : {}) };
}

/** What is left of a sum without `part`, or null when the sum cannot hold it. */
export function figuresWithout(sum: GenerationFigures, part: GenerationFigures): GenerationFigures | null {
    const rest = { usage: { ...sum.usage }, cost: { ...sum.cost } };
    for (const key of ["usage", "cost"] as const) {
        const left = rest[key] as Record<string, unknown>;
        for (const [field, value] of Object.entries(part[key] ?? {})) {
            if (typeof value !== "number") continue;
            const remaining = Math.round((((left[field] as number | undefined) ?? 0) - value) * 1e9) / 1e9;
            if (remaining < 0) return null;
            left[field] = remaining;
        }
    }
    return {
        ...(rest.usage.totalTokens ? { usage: rest.usage as MessageTokenUsage } : {}),
        ...(rest.cost.totalUsd ? { cost: rest.cost as MessageGenerationCost } : {}),
    };
}

/**
 * Fraction of input tokens served from prompt cache in `[0, 1]`, or `null` when input is zero or the provider
 * reported no cache read count (`cacheReadReported`).
 */
export function cacheHitRate(
    usage: Pick<MessageTokenUsage, "inputTokens" | "cacheReadTokens" | "cacheReadReported"> | undefined | null,
): number | null {
    if (!usage || usage.inputTokens <= 0 || !reportsCacheRead(usage)) return null;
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
        optFin("cacheWrite1hTokens") &&
        fin("outputTokens") &&
        optFin("reasoningTokens") &&
        fin("totalTokens") &&
        optFin("calls") &&
        optFin("providerCostUsd") &&
        (value.cacheReadReported === undefined || typeof value.cacheReadReported === "boolean") &&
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
