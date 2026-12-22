/**
 * Provider-aware prefix-cache normalization and diff analysis (Gemini-first, plus Anthropic & OpenAI).
 *
 * Converts a stored redacted provider wire body JSON into an ordered list of cache-hashed segments,
 * locates the exact First Cache-Break Point against a baseline request, classifies the root cause
 * (context trimming, system/lore change, tools change, thought signature change, history edit,
 * TTL expiry, below minimum token threshold, or cache hit), and annotates every segment's state.
 *
 * Two things are kept apart. What the two requests share is read from their bodies: the segments in
 * front of the first difference (`matched` rows, `matchedPrefixChars`, `cacheablePrefixTokens`). It says
 * what a provider could have read again, and is an estimate. What the provider did read is its own
 * usage count (`cacheHit`, `hitRate`, `actualCachedTokens`), and only that is reported as a hit.
 *
 * A `cache_control` marker is no part of the text a provider hashes, so a marker that moved between two
 * requests ends no shared prefix: an Anthropic request reads at its own markers, from an entry an earlier
 * request wrote there or a few blocks in front.
 */

import { cacheHitRate, reportsCacheRead, type MessageGenerationCost, type MessageTokenUsage } from "./llm/usage.ts";

export type PromptSegmentKind = "meta" | "tools" | "system" | "turn" | "raw";

export interface PromptSegment {
    /** Stable key within one normalized payload (e.g. `meta:model`, `tools`, `system:0`, `turn:3`). */
    key: string;
    kind: PromptSegmentKind;
    /** Human-readable section title (e.g. `System Instruction`, `User #2`, `Model #3`, `Tools (4)`). */
    label: string;
    /** Role when applicable (`system`, `user`, `model`, `assistant`, `developer`, `tool`). */
    role?: string;
    /** Canonical text used for prefix comparison and diff rendering. */
    text: string;
    /** True when the provider payload attached an explicit `cache_control` breakpoint to this segment. */
    cacheBreakpoint?: boolean;
    /** True when the segment includes a Gemini `thoughtSignature` part. */
    hasThoughtSignature?: boolean;
    /** True when the segment includes binary/inline media (summarized by mime+length). */
    hasMedia?: boolean;
    /** Approximate character length of this segment in the canonical prefix. */
    chars: number;
}

/**
 * `matched`: the segment's kind, role and text are the baseline's at the same place, in front of the first
 * difference. Whether the provider read it from its cache is not known from the bodies.
 */
export type SegmentCacheStatus = "matched" | "first_break" | "invalidated" | "appended" | "trimmed";

export interface AlignedSegmentRow {
    status: SegmentCacheStatus;
    baseline?: PromptSegment;
    target?: PromptSegment;
    /**
     * 0-based index in `targetSegments`, or null for baseline-only rows (`trimmed`, or a `first_break` whose
     * baseline segment has no target counterpart). A paired row's two indices differ after trimmed turns.
     */
    targetIndex: number | null;
    /** 0-based index in `baselineSegments`, or null for `appended` target-only rows. */
    baselineIndex: number | null;
    /** Character offset of the first differing character inside `first_break`. */
    firstDiffCharOffset?: number;
    /** 1-based line number of the first differing line inside `first_break`. */
    firstDiffLine?: number;
}

/**
 * `cache_hit`: the whole baseline stands in front of the target and the provider reported a cache read.
 * `prefix_matched`: the same bodies, with no usage to say whether the provider read anything.
 * `cache_breakpoint_changed`: the same bodies again, but every `cache_control` marker of the target stands
 * in front of the baseline's first one, so no target marker can read an entry the baseline wrote.
 */
export type CacheBreakCause =
    | "cache_hit"
    | "prefix_matched"
    | "no_baseline"
    | "missing_wire_body"
    | "model_changed"
    | "tools_changed"
    | "system_changed"
    | "context_trimmed"
    | "thought_signature_changed"
    | "history_modified"
    | "dynamic_injection"
    | "cache_breakpoint_changed"
    | "below_min_tokens"
    | "ttl_or_provider_miss";

export interface CacheBreakDiagnosis {
    cause: CacheBreakCause;
    /** True when the provider reported a non-zero cache read for the target, whatever the bodies share. */
    cacheHit: boolean;
    /** Provider cache hit rate (`cacheReadTokens / inputTokens`), or null if usage is absent. */
    hitRate: number | null;
    /** Index into `rows` of the first divergence row, or null when prefixes match. */
    firstBreakRowIndex: number | null;
    /**
     * Label of the segment where the prefix first diverged, if any; for `cache_breakpoint_changed`, of the
     * baseline's first marked segment.
     */
    firstBreakLabel: string | null;
    /** Number of leading conversation turns trimmed off the front (when `cause === "context_trimmed"`). */
    trimmedTurns: number;
    /** Characters the two bodies share before the first divergence; not a count of what the provider read. */
    matchedPrefixChars: number;
    /** Total characters in the baseline prefix that could have been cached. */
    baselineTotalChars: number;
    /** Fraction of the baseline prefix invalidated by the first break (`[0, 1]`). */
    invalidatedShare: number;
    /** Milliseconds elapsed from baseline creation to target creation, when known. */
    elapsedMs: number | null;
    /** Minimum implicit cache token threshold for this model family (e.g., 1024 for Gemini). */
    minCacheTokens: number;
}

export interface PromptCacheDiffResult {
    baselineSegments: PromptSegment[];
    targetSegments: PromptSegment[];
    rows: AlignedSegmentRow[];
    diagnosis: CacheBreakDiagnosis;
}

export interface BaselinePrefixSplit {
    /** True when the diff compared against a baseline wire payload (`baselineSegments.length > 0`). */
    hasBaseline: boolean;
    /** Non-meta baseline text pieces that matched the target prefix before the first divergence. */
    matchedTexts: string[];
    /** Non-meta baseline text pieces invalidated from the first divergence onward. */
    invalidatedTexts: string[];
}

export interface TokenizedPrefixSplit {
    matchedTokens: number;
    invalidatedTokens: number;
}

export type CacheTokenEstimateSource =
    "tokenizer_normalized" | "tokenizer" | "char_proportional" | "exact_zero" | "none";

export interface CacheTokenBreakdown {
    /** Exact provider-reported cached input tokens for target, or null when target usage is absent. */
    actualCachedTokens: number | null;
    /** Exact provider-reported hit rate (`cacheReadTokens / inputTokens`) in `[0, 1]`, or null. */
    actualHitRate: number | null;
    /** Target's total input tokens when usage is present, else null. */
    targetInputTokens: number | null;
    /**
     * Estimated share of the baseline prefix that stayed identical (`[0, 1]`), or null when no baseline exists.
     * Prefers tokenized counts when supplied, falling back to character share (`1 - invalidatedShare`).
     * Like the two estimates below, it is read from the bodies and says nothing of what the provider read.
     */
    cacheablePrefixShare: number | null;
    /** Estimated tokens in the matched baseline prefix (could be reused from baseline), or null if unavailable. */
    cacheablePrefixTokens: number | null;
    /** Estimated tokens in the baseline prefix invalidated from the first break onward, or null if unavailable. */
    invalidatedTokens: number | null;
    /** How `cacheablePrefixTokens` and `invalidatedTokens` were computed. */
    estimateSource: CacheTokenEstimateSource;
}

export interface SnapshotDiffInput {
    wireBody: string | null;
    provider?: string | null;
    modelId?: string | null;
    endpoint?: string | null;
    createdAt?: number | null;
    usage?: MessageTokenUsage | null;
    cost?: MessageGenerationCost | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function stableJson(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

function summarizeGeminiPart(part: unknown): { text: string; hasThoughtSignature: boolean; hasMedia: boolean } {
    if (!isRecord(part)) return { text: String(part ?? ""), hasThoughtSignature: false, hasMedia: false };
    const chunks: string[] = [];
    let hasThoughtSignature = false;
    let hasMedia = false;

    if (typeof part.text === "string") {
        chunks.push(part.thought === true ? `[Thought]\n${part.text}` : part.text);
    }
    if (isRecord(part.inlineData)) {
        hasMedia = true;
        const mime =
            typeof part.inlineData.mimeType === "string" ? part.inlineData.mimeType : "application/octet-stream";
        const data = typeof part.inlineData.data === "string" ? part.inlineData.data : "";
        const sample = data.length > 16 ? `${data.slice(0, 8)}…${data.slice(-8)}` : data;
        chunks.push(`[inlineData ${mime}, ${data.length} b64 chars, ${sample}]`);
    }
    if (isRecord(part.fileData)) {
        hasMedia = true;
        const mime = typeof part.fileData.mimeType === "string" ? part.fileData.mimeType : "";
        const uri = typeof part.fileData.fileUri === "string" ? part.fileData.fileUri : "";
        chunks.push(`[fileData ${mime} ${uri}]`);
    }
    if (isRecord(part.functionCall)) {
        chunks.push(
            `[functionCall ${String(part.functionCall.name ?? "")}(${stableJson(part.functionCall.args ?? {})})]`,
        );
    }
    if (isRecord(part.functionResponse)) {
        chunks.push(
            `[functionResponse ${String(part.functionResponse.name ?? "")} => ${stableJson(part.functionResponse.response ?? {})}]`,
        );
    }
    if (typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0) {
        hasThoughtSignature = true;
        const sig = part.thoughtSignature;
        const sigDigest = sig.length > 24 ? `${sig.slice(0, 12)}…${sig.slice(-12)} (${sig.length} chars)` : sig;
        chunks.push(`[thoughtSignature ${sigDigest}]`);
    }

    if (chunks.length === 0) {
        chunks.push(stableJson(part));
    }

    return { text: chunks.join("\n"), hasThoughtSignature, hasMedia };
}

function summarizeGenericContent(content: unknown): {
    text: string;
    cacheBreakpoint: boolean;
    hasMedia: boolean;
} {
    if (typeof content === "string") {
        return { text: content, cacheBreakpoint: false, hasMedia: false };
    }
    if (!Array.isArray(content)) {
        return { text: content == null ? "" : stableJson(content), cacheBreakpoint: false, hasMedia: false };
    }
    let cacheBreakpoint = false;
    let hasMedia = false;
    const chunks: string[] = [];
    for (const block of content) {
        if (typeof block === "string") {
            chunks.push(block);
            continue;
        }
        if (!isRecord(block)) {
            chunks.push(String(block ?? ""));
            continue;
        }
        if (block.cache_control !== undefined) cacheBreakpoint = true;
        const type = typeof block.type === "string" ? block.type : "";
        if ((type === "text" || type === "input_text" || type === "output_text") && typeof block.text === "string") {
            chunks.push(block.text);
        } else if (type === "thinking" && typeof block.thinking === "string") {
            chunks.push(`[Thinking]\n${block.thinking}`);
        } else if (type === "image_url" || type === "input_image" || type === "image") {
            hasMedia = true;
            const rawUrl =
                typeof block.image_url === "string"
                    ? block.image_url
                    : isRecord(block.image_url) && typeof block.image_url.url === "string"
                      ? block.image_url.url
                      : isRecord(block.source) && typeof block.source.data === "string"
                        ? `data:${String(block.source.media_type ?? "")};len=${block.source.data.length}`
                        : stableJson(block);
            const compact =
                rawUrl.length > 48 ? `${rawUrl.slice(0, 24)}…${rawUrl.slice(-12)} (${rawUrl.length} chars)` : rawUrl;
            chunks.push(`[${type} ${compact}]`);
        } else if (type === "tool_use") {
            chunks.push(`[tool_use ${String(block.name ?? "")}(${stableJson(block.input ?? {})})]`);
        } else if (type === "tool_result") {
            const inner = summarizeGenericContent(block.content);
            chunks.push(`[tool_result ${String(block.tool_use_id ?? "")}: ${inner.text}]`);
        } else {
            chunks.push(stableJson(block));
        }
    }
    return { text: chunks.join("\n"), cacheBreakpoint, hasMedia };
}

function makeSegment(segment: Omit<PromptSegment, "chars">): PromptSegment {
    return { ...segment, chars: segment.text.length };
}

/**
 * Normalizes a stored redacted provider wire body JSON into ordered prefix-cache segments.
 * Handles Gemini (`contents` / `systemInstruction`), Anthropic (`system` / `messages`),
 * OpenAI Chat (`messages`), OpenAI Responses (`instructions` / `input`), and raw fallback.
 */
export function normalizeWirePayload(input: {
    wireBody: string | null;
    provider?: string | null;
    modelId?: string | null;
    endpoint?: string | null;
}): PromptSegment[] {
    if (!input.wireBody) return [];

    const segments: PromptSegment[] = [];
    const modelLine = [input.provider, input.modelId, input.endpoint].filter(Boolean).join(" · ");
    if (modelLine) {
        segments.push(
            makeSegment({
                key: "meta:model",
                kind: "meta",
                label: "Model & Endpoint",
                text: modelLine,
            }),
        );
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(input.wireBody);
    } catch {
        segments.push(
            makeSegment({
                key: "raw:0",
                kind: "raw",
                label: "Raw Wire Body (truncated or non-JSON)",
                text: input.wireBody,
            }),
        );
        return segments;
    }

    if (!isRecord(parsed)) {
        segments.push(
            makeSegment({
                key: "raw:0",
                kind: "raw",
                label: "Wire Payload",
                text: input.wireBody,
            }),
        );
        return segments;
    }

    // ---- 1. Gemini / Vertex format (`contents` array) ----
    if (Array.isArray(parsed.contents)) {
        const tools = isRecord(parsed.tools)
            ? parsed.tools.functionDeclarations
            : Array.isArray(parsed.tools)
              ? parsed.tools
              : null;
        if (Array.isArray(tools) && tools.length > 0) {
            segments.push(
                makeSegment({
                    key: "tools",
                    kind: "tools",
                    label: `Tools (${tools.length})`,
                    text: JSON.stringify(tools, null, 2),
                }),
            );
        }

        const sys = parsed.systemInstruction ?? parsed.system_instruction;
        if (isRecord(sys) && Array.isArray(sys.parts)) {
            const parts = sys.parts.map(summarizeGeminiPart);
            const sysText = parts.map((p) => p.text).join("\n");
            if (sysText.length > 0) {
                segments.push(
                    makeSegment({
                        key: "system:0",
                        kind: "system",
                        label: "System Instruction",
                        role: "system",
                        text: sysText,
                        hasMedia: parts.some((p) => p.hasMedia),
                    }),
                );
            }
        }

        for (let i = 0; i < parsed.contents.length; i++) {
            const item = parsed.contents[i];
            if (!isRecord(item)) continue;
            const role = typeof item.role === "string" ? item.role : "user";
            const rawParts = Array.isArray(item.parts) ? item.parts : [];
            const parts = rawParts.map(summarizeGeminiPart);
            const roleLabel = role === "model" ? "Model" : role === "user" ? "User" : role;
            segments.push(
                makeSegment({
                    key: `turn:${i}`,
                    kind: "turn",
                    label: `${roleLabel} #${i + 1}`,
                    role,
                    text: parts.map((p) => p.text).join("\n"),
                    hasThoughtSignature: parts.some((p) => p.hasThoughtSignature),
                    hasMedia: parts.some((p) => p.hasMedia),
                }),
            );
        }

        return segments;
    }

    // ---- 2. Anthropic / OpenAI Chat (`messages` array) ----
    if (Array.isArray(parsed.messages)) {
        if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
            segments.push(
                makeSegment({
                    key: "tools",
                    kind: "tools",
                    label: `Tools (${parsed.tools.length})`,
                    text: JSON.stringify(parsed.tools, null, 2),
                    cacheBreakpoint: parsed.tools.some((t) => isRecord(t) && t.cache_control !== undefined),
                }),
            );
        }

        if (parsed.system !== undefined) {
            if (Array.isArray(parsed.system)) {
                for (let i = 0; i < parsed.system.length; i++) {
                    const block = parsed.system[i];
                    const info = summarizeGenericContent([block]);
                    segments.push(
                        makeSegment({
                            key: `system:${i}`,
                            kind: "system",
                            label: `System #${i + 1}`,
                            role: "system",
                            text: info.text,
                            cacheBreakpoint: info.cacheBreakpoint,
                            hasMedia: info.hasMedia,
                        }),
                    );
                }
            } else {
                const info = summarizeGenericContent(parsed.system);
                if (info.text) {
                    segments.push(
                        makeSegment({
                            key: "system:0",
                            kind: "system",
                            label: "System",
                            role: "system",
                            text: info.text,
                            cacheBreakpoint: info.cacheBreakpoint,
                        }),
                    );
                }
            }
        }

        for (let i = 0; i < parsed.messages.length; i++) {
            const msg = parsed.messages[i];
            if (!isRecord(msg)) continue;
            const role = typeof msg.role === "string" ? msg.role : "user";
            const info = summarizeGenericContent(msg.content);
            const isSystem = role === "system" || role === "developer";
            const roleLabel =
                role === "assistant"
                    ? "Assistant"
                    : role === "user"
                      ? "User"
                      : role === "system"
                        ? "System"
                        : role === "developer"
                          ? "Developer"
                          : role;
            segments.push(
                makeSegment({
                    key: `${isSystem ? "system" : "turn"}:${i}`,
                    kind: isSystem ? "system" : "turn",
                    label: `${roleLabel} #${i + 1}`,
                    role,
                    text: info.text,
                    cacheBreakpoint: info.cacheBreakpoint || msg.cache_control !== undefined,
                    hasMedia: info.hasMedia,
                }),
            );
        }

        return segments;
    }

    // ---- 3. OpenAI Responses API (`input` array) ----
    if (Array.isArray(parsed.input)) {
        if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
            segments.push(
                makeSegment({
                    key: "tools",
                    kind: "tools",
                    label: `Tools (${parsed.tools.length})`,
                    text: JSON.stringify(parsed.tools, null, 2),
                }),
            );
        }
        if (typeof parsed.instructions === "string" && parsed.instructions.length > 0) {
            segments.push(
                makeSegment({
                    key: "system:0",
                    kind: "system",
                    label: "Instructions",
                    role: "system",
                    text: parsed.instructions,
                }),
            );
        }
        for (let i = 0; i < parsed.input.length; i++) {
            const item = parsed.input[i];
            if (!isRecord(item)) continue;
            const role = typeof item.role === "string" ? item.role : String(item.type ?? "item");
            const info = summarizeGenericContent(item.content ?? item);
            const isSystem = role === "system" || role === "developer";
            segments.push(
                makeSegment({
                    key: `${isSystem ? "system" : "turn"}:${i}`,
                    kind: isSystem ? "system" : "turn",
                    label: `${role} #${i + 1}`,
                    role,
                    text: info.text,
                    hasMedia: info.hasMedia,
                }),
            );
        }
        return segments;
    }

    // Fallback: formatted JSON
    segments.push(
        makeSegment({
            key: "raw:0",
            kind: "raw",
            label: "Wire Payload JSON",
            text: JSON.stringify(parsed, null, 2),
        }),
    );
    return segments;
}

function sameSegmentContent(a: PromptSegment, b: PromptSegment): boolean {
    return a.kind === b.kind && a.role === b.role && a.text === b.text;
}

/**
 * Whether no `cache_control` marker of `target` can read what `baseline` wrote: the baseline has markers,
 * and the target has none at or behind the first of them. Only requests with explicit markers have any.
 * How far behind a marker a provider still looks for an earlier entry is not modelled.
 */
function breakpointsOutOfReach(baseline: readonly PromptSegment[], target: readonly PromptSegment[]): boolean {
    const firstWritten = baseline.findIndex((segment) => segment.cacheBreakpoint);
    return firstWritten !== -1 && target.findLastIndex((segment) => segment.cacheBreakpoint) < firstWritten;
}

function firstCharAndLineDiff(a: string, b: string): { offset: number; line: number } {
    const limit = Math.min(a.length, b.length);
    let offset = 0;
    let line = 1;
    while (offset < limit && a.charCodeAt(offset) === b.charCodeAt(offset)) {
        if (a.charCodeAt(offset) === 10) line++;
        offset++;
    }
    return { offset, line };
}

interface LeadingTurnTrim {
    /** Number of conversation turns dropped from the front. */
    trimmedTurns: number;
    /** Index in `baseline` of the first turn that survived. */
    survivorIndex: number;
}

/**
 * Checks whether the prefix diverges at `fromIndex` because the target's conversation turns
 * (`kind === "turn"`) start with a shifted suffix of the baseline's conversation turns (classic
 * sliding-window context trimming). Only turns are compared, so `system`/`developer` messages
 * between them do not hide the shift.
 *
 * Both segments at `fromIndex` must be turns. When the model line, tools or a system segment
 * diverges first, that segment is what invalidates the cache, whether or not turns were dropped too.
 */
function detectLeadingTurnTrim(
    baseline: readonly PromptSegment[],
    target: readonly PromptSegment[],
    fromIndex: number,
): LeadingTurnTrim | null {
    if (baseline[fromIndex]?.kind !== "turn" || target[fromIndex]?.kind !== "turn") return null;

    const bTurnIndices: number[] = [];
    for (let i = fromIndex; i < baseline.length; i++) {
        if (baseline[i].kind === "turn") bTurnIndices.push(i);
    }
    const bTurns = bTurnIndices.map((i) => baseline[i]);
    const tTurns = target.slice(fromIndex).filter((s) => s.kind === "turn");
    if (bTurns.length < 2 || tTurns.length < 2) return null;

    // Look for the smallest positive shift k where at least 2 consecutive turns (or all remaining) match.
    const maxShift = Math.min(bTurns.length - 1, 24);
    for (let shift = 1; shift <= maxShift; shift++) {
        const compareCount = Math.min(bTurns.length - shift, tTurns.length, 3);
        if (compareCount < 1) break;
        let matches = true;
        for (let j = 0; j < compareCount; j++) {
            if (!sameSegmentContent(bTurns[shift + j], tTurns[j])) {
                matches = false;
                break;
            }
        }
        if (matches && (compareCount >= 2 || bTurns[shift].text.length >= 20)) {
            return { trimmedTurns: shift, survivorIndex: bTurnIndices[shift] };
        }
    }
    return null;
}

/** Checks whether target inserted 1–3 new segments at `breakIndex` before continuing with baseline[breakIndex]. */
function detectDynamicInsertion(
    baseline: readonly PromptSegment[],
    target: readonly PromptSegment[],
    breakIndex: number,
): boolean {
    const bSeg = baseline[breakIndex];
    if (!bSeg) return false;
    for (let lookahead = 1; lookahead <= 3 && breakIndex + lookahead < target.length; lookahead++) {
        if (sameSegmentContent(bSeg, target[breakIndex + lookahead])) {
            return true;
        }
    }
    return false;
}

function minCacheTokensForModel(modelId: string | null | undefined, provider: string | null | undefined): number {
    const id = (modelId ?? "").toLowerCase();
    const prov = (provider ?? "").toLowerCase();
    if (id.includes("gemini-2.5-pro") || id.includes("gemini-3") || id.includes("gemini-4")) {
        return 2048;
    }
    if (id.includes("gemini") || prov.includes("google") || prov.includes("vertex")) {
        return 1024;
    }
    if (id.includes("claude") || prov.includes("anthropic")) {
        return 1024;
    }
    return 1024;
}

/**
 * Compares `target` against `baseline` from the perspective of LLM prefix caching, returning
 * aligned rows and a root-cause diagnosis for why caching succeeded or broke.
 */
export function analyzePromptCacheDiff(
    baseline: SnapshotDiffInput | null,
    target: SnapshotDiffInput,
): PromptCacheDiffResult {
    const targetSegments = normalizeWirePayload(target);
    const hitRate = cacheHitRate(target.usage);
    /** The usage when it says how much was read from cache; a missing count says neither hit nor miss. */
    const cacheUsage = reportsCacheRead(target.usage) ? target.usage : null;
    const cacheHit = (cacheUsage?.cacheReadTokens ?? 0) > 0;
    const minCacheTokens = minCacheTokensForModel(target.modelId, target.provider);

    if (!target.wireBody) {
        return {
            baselineSegments: baseline ? normalizeWirePayload(baseline) : [],
            targetSegments: [],
            rows: [],
            diagnosis: {
                cause: "missing_wire_body",
                cacheHit,
                hitRate,
                firstBreakRowIndex: null,
                firstBreakLabel: null,
                trimmedTurns: 0,
                matchedPrefixChars: 0,
                baselineTotalChars: 0,
                invalidatedShare: 0,
                elapsedMs: null,
                minCacheTokens,
            },
        };
    }

    if (!baseline || !baseline.wireBody) {
        const rows: AlignedSegmentRow[] = targetSegments.map((seg, i) => ({
            status: "appended",
            target: seg,
            targetIndex: i,
            baselineIndex: null,
        }));
        const belowMin =
            target.usage !== undefined && target.usage !== null && target.usage.inputTokens < minCacheTokens;
        return {
            baselineSegments: [],
            targetSegments,
            rows,
            diagnosis: {
                cause: belowMin ? "below_min_tokens" : "no_baseline",
                cacheHit,
                hitRate,
                firstBreakRowIndex: null,
                firstBreakLabel: null,
                trimmedTurns: 0,
                matchedPrefixChars: 0,
                baselineTotalChars: 0,
                invalidatedShare: 0,
                elapsedMs: null,
                minCacheTokens,
            },
        };
    }

    const baselineSegments = normalizeWirePayload(baseline);
    const elapsedMs =
        typeof baseline.createdAt === "number" && typeof target.createdAt === "number"
            ? Math.max(0, target.createdAt - baseline.createdAt)
            : null;

    // Exclude meta segment from character-share accounting (it's a structural header, not prompt tokens).
    const baselineTotalChars = baselineSegments.reduce((sum, s) => sum + (s.kind === "meta" ? 0 : s.chars), 0);

    // Walk longest common prefix across segments.
    const commonLen = Math.min(baselineSegments.length, targetSegments.length);
    let prefixCount = 0;
    let matchedPrefixChars = 0;
    while (prefixCount < commonLen && sameSegmentContent(baselineSegments[prefixCount], targetSegments[prefixCount])) {
        if (baselineSegments[prefixCount].kind !== "meta") {
            matchedPrefixChars += baselineSegments[prefixCount].chars;
        }
        prefixCount++;
    }

    const rows: AlignedSegmentRow[] = [];
    for (let i = 0; i < prefixCount; i++) {
        rows.push({
            status: "matched",
            baseline: baselineSegments[i],
            target: targetSegments[i],
            baselineIndex: i,
            targetIndex: i,
        });
    }

    // Case A: Every baseline segment matched the prefix of target (pure append or identical prompt).
    if (prefixCount === baselineSegments.length) {
        for (let i = prefixCount; i < targetSegments.length; i++) {
            rows.push({
                status: "appended",
                target: targetSegments[i],
                baselineIndex: null,
                targetIndex: i,
            });
        }

        const belowMin =
            !cacheHit &&
            target.usage !== undefined &&
            target.usage !== null &&
            target.usage.inputTokens < minCacheTokens;
        const outOfReach = !cacheHit && breakpointsOutOfReach(baselineSegments, targetSegments);
        const cause: CacheBreakCause = cacheHit
            ? "cache_hit"
            : belowMin
              ? "below_min_tokens"
              : outOfReach
                ? "cache_breakpoint_changed"
                : cacheUsage
                  ? "ttl_or_provider_miss"
                  : "prefix_matched";

        return {
            baselineSegments,
            targetSegments,
            rows,
            diagnosis: {
                cause,
                cacheHit,
                hitRate,
                firstBreakRowIndex: null,
                firstBreakLabel:
                    cause === "cache_breakpoint_changed"
                        ? (baselineSegments.find((segment) => segment.cacheBreakpoint)?.label ?? null)
                        : null,
                trimmedTurns: 0,
                matchedPrefixChars,
                baselineTotalChars,
                invalidatedShare: 0,
                elapsedMs,
                minCacheTokens,
            },
        };
    }

    // Case B: Prefix diverged at `prefixCount`. Check for context trimming (leading turn shift) first!
    const leadingTrim = detectLeadingTurnTrim(baselineSegments, targetSegments, prefixCount);
    const trimmedTurns = leadingTrim?.trimmedTurns ?? 0;
    const firstBreakRowIndex = rows.length;
    const bBreak = baselineSegments[prefixCount];
    const tBreak = targetSegments[prefixCount];

    if (leadingTrim) {
        // The dropped range ends at the first surviving turn. It holds the dropped turns and any
        // non-turn segments between them, so it can be longer than `trimmedTurns`.
        const bRestStart = leadingTrim.survivorIndex;
        for (let i = prefixCount; i < bRestStart; i++) {
            rows.push({
                status: i === prefixCount ? "first_break" : "trimmed",
                baseline: baselineSegments[i],
                baselineIndex: i,
                targetIndex: null,
            });
        }
        // Align baseline[bRestStart..] with target[prefixCount..] by turn position: a turn pairs only with
        // a turn and a non-turn only with a non-turn, and a segment without such a partner gets its own row.
        let b = bRestStart;
        let t = prefixCount;
        while (b < baselineSegments.length || t < targetSegments.length) {
            const bSeg = b < baselineSegments.length ? baselineSegments[b] : undefined;
            const tSeg = t < targetSegments.length ? targetSegments[t] : undefined;
            if (bSeg && tSeg && (bSeg.kind === "turn") === (tSeg.kind === "turn")) {
                rows.push({ status: "invalidated", baseline: bSeg, target: tSeg, baselineIndex: b, targetIndex: t });
                b++;
                t++;
            } else if (bSeg && (!tSeg || bSeg.kind !== "turn")) {
                rows.push({ status: "trimmed", baseline: bSeg, baselineIndex: b, targetIndex: null });
                b++;
            } else {
                rows.push({ status: "appended", target: tSeg, baselineIndex: null, targetIndex: t });
                t++;
            }
        }
    } else {
        // Direct segment-by-segment divergence. Only compare text offsets when both sides share kind and role;
        // mismatched roles/kinds already diverge at the wire-format envelope before content starts.
        const comparableBreak = Boolean(bBreak && tBreak && bBreak.kind === tBreak.kind && bBreak.role === tBreak.role);
        const diffPos =
            comparableBreak && bBreak && tBreak
                ? firstCharAndLineDiff(bBreak.text, tBreak.text)
                : { offset: 0, line: 1 };
        if (comparableBreak && bBreak && bBreak.kind !== "meta") {
            matchedPrefixChars += diffPos.offset;
        }
        rows.push({
            status: "first_break",
            baseline: bBreak,
            target: tBreak,
            baselineIndex: bBreak ? prefixCount : null,
            targetIndex: tBreak ? prefixCount : null,
            firstDiffCharOffset: diffPos.offset,
            firstDiffLine: diffPos.line,
        });

        const restPair = Math.min(baselineSegments.length, targetSegments.length);
        for (let i = prefixCount + 1; i < restPair; i++) {
            rows.push({
                status: "invalidated",
                baseline: baselineSegments[i],
                target: targetSegments[i],
                baselineIndex: i,
                targetIndex: i,
            });
        }
        for (let i = restPair; i < targetSegments.length; i++) {
            rows.push({
                status: "appended",
                target: targetSegments[i],
                baselineIndex: null,
                targetIndex: i,
            });
        }
        for (let i = restPair; i < baselineSegments.length; i++) {
            rows.push({
                status: "trimmed",
                baseline: baselineSegments[i],
                baselineIndex: i,
                targetIndex: null,
            });
        }
    }

    // Classify root cause of divergence at `prefixCount`.
    let cause: CacheBreakCause;
    if (leadingTrim) {
        cause = "context_trimmed";
    } else if (bBreak?.kind === "meta" || tBreak?.kind === "meta") {
        cause = "model_changed";
    } else if (bBreak?.kind === "tools" || tBreak?.kind === "tools") {
        cause = "tools_changed";
    } else if (bBreak?.kind === "system" || tBreak?.kind === "system") {
        cause = "system_changed";
    } else if (
        bBreak &&
        tBreak &&
        (bBreak.hasThoughtSignature || tBreak.hasThoughtSignature) &&
        bBreak.text.replace(/\[thoughtSignature [^\]]+\]/g, "") ===
            tBreak.text.replace(/\[thoughtSignature [^\]]+\]/g, "")
    ) {
        cause = "thought_signature_changed";
    } else if (detectDynamicInsertion(baselineSegments, targetSegments, prefixCount)) {
        cause = "dynamic_injection";
    } else {
        cause = "history_modified";
    }

    const invalidatedShare =
        baselineTotalChars > 0
            ? Math.min(1, Math.max(0, (baselineTotalChars - matchedPrefixChars) / baselineTotalChars))
            : 0;

    return {
        baselineSegments,
        targetSegments,
        rows,
        diagnosis: {
            cause,
            cacheHit,
            hitRate,
            firstBreakRowIndex,
            firstBreakLabel: tBreak?.label ?? bBreak?.label ?? null,
            trimmedTurns,
            matchedPrefixChars,
            baselineTotalChars,
            invalidatedShare,
            elapsedMs,
            minCacheTokens,
        },
    };
}

/**
 * Splits a diff result's baseline segments (excluding `meta`) into the matched prefix texts and
 * the invalidated tail texts so a tokenizer can measure their token shares accurately across
 * mixed-script prompts (e.g. English system instructions + Korean chat turns).
 */
export function extractBaselinePrefixSplit(result: PromptCacheDiffResult): BaselinePrefixSplit {
    if (result.baselineSegments.length === 0) {
        return { hasBaseline: false, matchedTexts: [], invalidatedTexts: [] };
    }
    const matchedTexts: string[] = [];
    const invalidatedTexts: string[] = [];
    for (const row of result.rows) {
        const base = row.baseline;
        if (!base || base.kind === "meta" || base.text.length === 0) continue;
        if (row.status === "matched") {
            matchedTexts.push(base.text);
            continue;
        }
        if (row.status === "first_break") {
            const offset = row.firstDiffCharOffset ?? 0;
            const sameEnvelope = Boolean(row.target && base.kind === row.target.kind && base.role === row.target.role);
            if (sameEnvelope && offset > 0) {
                const matchedPart = base.text.slice(0, offset);
                const invalidatedPart = base.text.slice(offset);
                if (matchedPart.length > 0) matchedTexts.push(matchedPart);
                if (invalidatedPart.length > 0) invalidatedTexts.push(invalidatedPart);
                continue;
            }
            invalidatedTexts.push(base.text);
            continue;
        }
        if (row.status === "invalidated" || row.status === "trimmed") {
            invalidatedTexts.push(base.text);
        }
    }
    return { hasBaseline: true, matchedTexts, invalidatedTexts };
}

/**
 * Sub-splits oversized strings on newline boundaries so every piece sent to `/api/tokens/count`
 * stays comfortably under the 1 MiB batch / 2 MiB request body caps even for 3-byte UTF-8 text.
 */
export function chunkTokenTexts(texts: readonly string[], maxChunkChars = 120_000): string[] {
    const cap = Math.max(1, Math.floor(maxChunkChars));
    const chunks: string[] = [];
    for (const text of texts) {
        if (text.length === 0) continue;
        if (text.length <= cap) {
            chunks.push(text);
            continue;
        }
        let cursor = 0;
        while (cursor < text.length) {
            let end = Math.min(text.length, cursor + cap);
            if (end < text.length) {
                const newline = text.lastIndexOf("\n", end);
                if (newline > cursor) end = newline + 1;
            }
            const piece = text.slice(cursor, end);
            if (piece.length > 0) chunks.push(piece);
            cursor = end;
        }
    }
    return chunks;
}

/**
 * Combines provider-reported target usage with baseline prefix split estimates (tokenized when
 * available, otherwise char-proportional) so the inspector can display exact cached tokens alongside
 * estimated reusable and invalidated prefix tokens.
 */
export function computeCacheTokenBreakdown(input: {
    diagnosis: CacheBreakDiagnosis;
    hasBaseline: boolean;
    baselineUsage?: MessageTokenUsage | null;
    targetUsage?: MessageTokenUsage | null;
    baselineTruncated?: boolean;
    tokenizedSplit?: TokenizedPrefixSplit | null;
}): CacheTokenBreakdown {
    const { diagnosis, hasBaseline, baselineUsage, targetUsage, baselineTruncated, tokenizedSplit } = input;
    const actualCachedTokens = targetUsage && reportsCacheRead(targetUsage) ? targetUsage.cacheReadTokens : null;
    const actualHitRate = diagnosis.hitRate;
    const targetInputTokens = targetUsage ? targetUsage.inputTokens : null;

    if (!hasBaseline || diagnosis.cause === "no_baseline" || diagnosis.cause === "missing_wire_body") {
        return {
            actualCachedTokens,
            actualHitRate,
            targetInputTokens,
            cacheablePrefixShare: null,
            cacheablePrefixTokens: null,
            invalidatedTokens: null,
            estimateSource: "none",
        };
    }

    // Only normalize against baseline provider usage for single-exchange non-truncated snapshots:
    // multi-round tool loops sum inputTokens across exchanges while snapshots keep only the first wire body.
    const singleCallBaselineInput =
        baselineUsage && !baselineTruncated && (baselineUsage.calls ?? 1) === 1 && baselineUsage.inputTokens > 0
            ? baselineUsage.inputTokens
            : null;

    // Full baseline prefix matched (pure append, identical prompt, TTL miss, or below min tokens).
    if (diagnosis.firstBreakRowIndex === null) {
        const cacheablePrefixTokens =
            singleCallBaselineInput ?? (tokenizedSplit ? Math.max(0, Math.round(tokenizedSplit.matchedTokens)) : null);
        return {
            actualCachedTokens,
            actualHitRate,
            targetInputTokens,
            cacheablePrefixShare: 1,
            cacheablePrefixTokens,
            invalidatedTokens: 0,
            estimateSource: "exact_zero",
        };
    }

    if (tokenizedSplit) {
        const matched = Math.max(0, Math.round(tokenizedSplit.matchedTokens));
        const invalidated = Math.max(0, Math.round(tokenizedSplit.invalidatedTokens));
        const total = matched + invalidated;
        if (total > 0) {
            const share = Math.min(1, Math.max(0, matched / total));
            if (singleCallBaselineInput !== null) {
                const cacheablePrefixTokens = Math.round(singleCallBaselineInput * share);
                const invalidatedTokens = Math.max(0, singleCallBaselineInput - cacheablePrefixTokens);
                return {
                    actualCachedTokens,
                    actualHitRate,
                    targetInputTokens,
                    cacheablePrefixShare: share,
                    cacheablePrefixTokens,
                    invalidatedTokens,
                    estimateSource: "tokenizer_normalized",
                };
            }
            return {
                actualCachedTokens,
                actualHitRate,
                targetInputTokens,
                cacheablePrefixShare: share,
                cacheablePrefixTokens: matched,
                invalidatedTokens: invalidated,
                estimateSource: "tokenizer",
            };
        }
    }

    // Synchronous fallback while tokenizer runs (or when tokenizer refuses / is unavailable).
    const charShare = diagnosis.baselineTotalChars > 0 ? Math.min(1, Math.max(0, 1 - diagnosis.invalidatedShare)) : 0;
    if (singleCallBaselineInput !== null) {
        const cacheablePrefixTokens = Math.round(singleCallBaselineInput * charShare);
        const invalidatedTokens = Math.max(0, singleCallBaselineInput - cacheablePrefixTokens);
        return {
            actualCachedTokens,
            actualHitRate,
            targetInputTokens,
            cacheablePrefixShare: charShare,
            cacheablePrefixTokens,
            invalidatedTokens,
            estimateSource: "char_proportional",
        };
    }

    return {
        actualCachedTokens,
        actualHitRate,
        targetInputTokens,
        cacheablePrefixShare: charShare,
        cacheablePrefixTokens: null,
        invalidatedTokens: null,
        estimateSource: "none",
    };
}
