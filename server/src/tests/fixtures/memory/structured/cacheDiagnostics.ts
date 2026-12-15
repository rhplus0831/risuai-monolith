// Multi-turn prompt-cache diagnostics for Structured Memory evaluation (not a test file itself).
// Tracks rendered memory items before tag stripping, converts assembled prompts to Anthropic and
// OpenAI wire shapes, and computes exact token-level prefix matches, provider cache read/write
// estimates, scattered-match invalidation, and USD costs without storing raw prompt text.

import { createHash } from "node:crypto";
import { calculateGenerationCost, resolveModelPricing } from "../../../../../../shared/llm/pricing.ts";
import type { MessageGenerationCost, MessageTokenUsage } from "../../../../../../shared/llm/usage.ts";
import type { OpenAIChat } from "../../../../../../shared/openai.ts";
import {
    analyzePromptCacheDiff,
    type CacheBreakCause,
    type PromptCacheDiffResult,
} from "../../../../../../shared/promptCacheDiff.ts";
import {
    itemTag,
    type MemoryManifestItem,
    type MemoryManifestLane,
} from "../../../../../../shared/structuredMemory.ts";
import { limitCacheControls } from "../../../../llm/claudeObserver.ts";

export type MemoryItemPart = "prefix" | "volatile";

export type MemoryItemChangeCategory = "unchanged" | "order_only" | "relative_time_only" | "content_changed" | "added";

export type CacheProvider = "anthropic" | "openai";

export type PromptBlockCategory =
    "static" | "memory_prefix" | "raw_history" | "memory_volatile" | "latest_user" | "other";

export interface TrackedMemoryItem {
    id: string;
    kind: MemoryManifestItem["kind"];
    lane: MemoryManifestLane;
    reason: string;
    fragment?: string;
    entryIndex: number;
    lineIndex: number;
    part: MemoryItemPart;
    rawHash: string;
    normalizedHash: string;
    tokens: number;
    slots?: MemoryManifestItem["slots"];
}

export interface MemoryItemDiffEntry {
    id: string;
    kind: MemoryManifestItem["kind"];
    lane: MemoryManifestLane;
    reason: string;
    fragment?: string;
    part: MemoryItemPart;
    category: MemoryItemChangeCategory;
    tokens: number;
}

export interface MemoryItemComparison {
    items: MemoryItemDiffEntry[];
    counts: Record<MemoryItemChangeCategory | "excluded", number>;
    tokens: Record<MemoryItemChangeCategory | "excluded", number>;
    excludedItems: {
        id: string;
        kind: MemoryManifestItem["kind"];
        lane: MemoryManifestLane;
        reason: string;
        fragment?: string;
        part: MemoryItemPart;
        tokens: number;
    }[];
}

export interface ClaudeTextBlock {
    type: "text";
    text: string;
    cache_control?: { type: "ephemeral" };
}

export interface ClaudeWireMessage {
    role: "user" | "assistant";
    content: ClaudeTextBlock[];
}

export interface ClaudeWireBody {
    model: string;
    system?: ClaudeTextBlock[];
    messages: ClaudeWireMessage[];
}

export interface OpenAIWireMessage {
    role: OpenAIChat["role"];
    content: string;
    name?: string;
}

export interface OpenAIWireBody {
    model: string;
    messages: OpenAIWireMessage[];
}

export interface PromptTokenizer {
    encode(text: string): Promise<ArrayLike<number>>;
    count(text: string): Promise<number>;
}

export interface PromptSnapshot {
    /** Post-tag-strip assembled prompt entries (carrying cachePoint markers). */
    formated: readonly OpenAIChat[];
    /** Optional pre-classified entry categories aligned 1:1 with `formated`. */
    entryCategories?: readonly PromptBlockCategory[];
}

export interface PromptCharMetrics {
    cause: CacheBreakCause;
    matchedPrefixChars: number;
    baselineTotalChars: number;
    invalidatedShare: number;
    firstBreakRowIndex: number | null;
    firstBreakLabel: string | null;
    trimmedTurns: number;
    minCacheTokens: number;
    alignedSegmentCounts: {
        cached: number;
        first_break: number;
        invalidated: number;
        appended: number;
        trimmed: number;
    };
}

export interface PromptTokenMetrics {
    totalInputTokens: number;
    baselineTotalTokens: number;
    matchedPrefixTokens: number;
    matchedPrefixShare: number;
    scatteredMatchTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    uncachedInputTokens: number;
    effectiveCacheHitRate: number;
    cacheHit: boolean;
    minCacheTokens: number;
    firstBreakIndex: number | null;
    firstBreakCategory: PromptBlockCategory | "none";
}

export interface PromptComparisonResult {
    provider: CacheProvider;
    modelId: string;
    telemetrySource: "estimated";
    charMetrics: PromptCharMetrics;
    tokenMetrics: PromptTokenMetrics;
    pricingKnown: boolean;
    cost: MessageGenerationCost | undefined;
}

interface WireBlock {
    section: "system" | "message";
    role: string;
    text: string;
    cacheBreakpoint: boolean;
    category: PromptBlockCategory;
}

interface TokenizedWireBlock extends WireBlock {
    tokenIds: ArrayLike<number>;
    tokenCount: number;
}

const MEMORY_MEMOS = new Set(["supaMemory", "hypaMemory"]);
const RELATIVE_TIME_PREFIX_RE = /^\d+\s+turns?\s+ago:\s*/i;
const RELATIVE_DAY_LABEL_WITH_REST_RE =
    /\(\s*(?:same day|today|yesterday|\d+\s+(?:days?|weeks?|months?|years?)\s+ago)\s*,\s*/gi;
const RELATIVE_DAY_LABEL_ALONE_RE =
    /\(\s*(?:same day|today|yesterday|\d+\s+(?:days?|weeks?|months?|years?)\s+ago)\s*\)\s*/gi;

function sha256(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Strips turn-distance prefixes and parenthesized relative day labels and collapses whitespace
 * so root-cause diagnostics can separate pure relative-time churn from semantic content edits.
 */
export function normalizeRelativeTimeText(line: string): string {
    return line
        .replace(RELATIVE_TIME_PREFIX_RE, "")
        .replace(RELATIVE_DAY_LABEL_WITH_REST_RE, "(")
        .replace(RELATIVE_DAY_LABEL_ALONE_RE, "")
        .replace(/\s+/g, " ")
        .trim();
}

function isMemoryEntry(chat: OpenAIChat): boolean {
    return chat.memo !== undefined && MEMORY_MEMOS.has(chat.memo);
}

/**
 * Classifies each assembled prompt entry into a structural cache region.
 * Memory entries placed before raw history belong to `memory_prefix`; memory entries placed
 * after raw history started (or right before the latest user message) belong to `memory_volatile`.
 */
export function classifyPromptEntries(formated: readonly OpenAIChat[]): PromptBlockCategory[] {
    let lastUserIndex = -1;
    for (let i = formated.length - 1; i >= 0; i--) {
        if (!isMemoryEntry(formated[i]) && formated[i].role === "user") {
            lastUserIndex = i;
            break;
        }
    }
    let seenHistory = false;
    let seenMemory = 0;
    return formated.map((chat, index): PromptBlockCategory => {
        if (isMemoryEntry(chat)) {
            const isVolatile =
                seenHistory ||
                (seenMemory > 0 &&
                    ((lastUserIndex !== -1 && index === lastUserIndex - 1) ||
                        (lastUserIndex === -1 && index === formated.length - 1)));
            seenMemory++;
            return isVolatile ? "memory_volatile" : "memory_prefix";
        }
        if (index === lastUserIndex) {
            seenHistory = true;
            return "latest_user";
        }
        if (chat.role === "user" || chat.role === "assistant") {
            seenHistory = true;
            return "raw_history";
        }
        if (chat.role === "system") {
            return seenHistory ? "other" : "static";
        }
        return "other";
    });
}

function parseMemoryTag(tag: string): { baseTag: string; fragment?: string } {
    const hash = tag.indexOf("#");
    if (hash === -1) return { baseTag: tag };
    const fragment = tag.slice(hash + 1, -1);
    return fragment ? { baseTag: `${tag.slice(0, hash)}]`, fragment } : { baseTag: tag };
}

/**
 * Extracts rendered memory items (including per-tier `#<fragment>` tags) from pre-strip `formated`
 * entries (captured right before `takeItemTags`), returning only structural metadata and SHA-256
 * hashes (no raw text).
 */
export function extractTaggedMemoryItems(
    formated: readonly OpenAIChat[],
    items: readonly MemoryManifestItem[],
    options: { tokenizeLine?: (strippedLine: string) => number } = {},
): TrackedMemoryItem[] {
    if (items.length === 0 || formated.length === 0) {
        return [];
    }
    const categories = classifyPromptEntries(formated);
    const byTag = new Map<string, MemoryManifestItem[]>();
    for (const item of items) {
        const tag = itemTag(item);
        const list = byTag.get(tag);
        if (list) {
            list.push(item);
        } else {
            byTag.set(tag, [item]);
        }
    }
    const tagPattern = /\[m:(?:flow:)?[^\]]+\]/g;
    const consumed = new Map<string, number>();
    const tracked: TrackedMemoryItem[] = [];
    const fragmentGroups = new Map<MemoryManifestItem, { trackedIndex: number; chars: number }[]>();

    for (let entryIndex = 0; entryIndex < formated.length; entryIndex++) {
        const chat = formated[entryIndex];
        if (!chat.content) continue;
        const part: MemoryItemPart = categories[entryIndex] === "memory_volatile" ? "volatile" : "prefix";
        const lines = chat.content.split("\n");
        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
            const line = lines[lineIndex];
            if (!line.includes("[m:")) continue;
            const matches = line.match(tagPattern);
            if (!matches) continue;
            const seenInLine = new Set<string>();
            for (const tag of matches) {
                if (seenInLine.has(tag)) continue;
                const { baseTag, fragment } = parseMemoryTag(tag);
                const bucket = byTag.get(baseTag);
                if (!bucket) continue;
                seenInLine.add(tag);
                const cursor = consumed.get(tag) ?? 0;
                const item = bucket[Math.min(cursor, bucket.length - 1)];
                consumed.set(tag, cursor + 1);

                const stripped = line.replaceAll(`${tag} `, "").replaceAll(tag, "");
                const tokens =
                    fragment !== undefined && options.tokenizeLine
                        ? options.tokenizeLine(stripped)
                        : Number.isFinite(item.tokens) && item.tokens > 0
                          ? item.tokens
                          : options.tokenizeLine
                            ? options.tokenizeLine(stripped)
                            : item.tokens;
                const trackedIndex = tracked.length;
                tracked.push({
                    id: item.id,
                    kind: item.kind,
                    lane: item.lane,
                    reason: item.reason,
                    ...(fragment ? { fragment } : {}),
                    entryIndex,
                    lineIndex,
                    part,
                    rawHash: sha256(stripped),
                    normalizedHash: sha256(normalizeRelativeTimeText(stripped)),
                    tokens,
                    ...(item.slots ? { slots: item.slots } : {}),
                });
                if (fragment !== undefined && !options.tokenizeLine) {
                    const group = fragmentGroups.get(item);
                    if (group) {
                        group.push({ trackedIndex, chars: Math.max(1, stripped.length) });
                    } else {
                        fragmentGroups.set(item, [{ trackedIndex, chars: Math.max(1, stripped.length) }]);
                    }
                }
            }
        }
    }

    // Without a per-line tokenizer, split a fragmented manifest item's total tokens proportionally by line length.
    for (const [item, group] of fragmentGroups) {
        if (group.length <= 1 || !Number.isFinite(item.tokens) || item.tokens <= 0) continue;
        const totalChars = group.reduce((sum, entry) => sum + entry.chars, 0);
        let allocated = 0;
        for (let i = 0; i < group.length; i++) {
            const share =
                i === group.length - 1
                    ? Math.max(0, item.tokens - allocated)
                    : Math.round((item.tokens * group[i].chars) / totalChars);
            tracked[group[i].trackedIndex].tokens = share;
            allocated += share;
        }
    }

    return tracked;
}

const itemKey = (item: Pick<TrackedMemoryItem, "lane" | "id" | "fragment">) =>
    `${item.lane}:${item.id}${item.fragment ? `#${item.fragment}` : ""}`;

/**
 * Returns the indices (into `sequence`) belonging to a Longest Increasing Subsequence.
 * Retained items inside this subsequence kept their relative prompt order; items outside moved.
 */
function lisIndexSet(sequence: readonly number[]): Set<number> {
    const n = sequence.length;
    if (n === 0) return new Set();
    const tails: number[] = [];
    const prev = new Array<number>(n).fill(-1);
    for (let i = 0; i < n; i++) {
        const value = sequence[i];
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (sequence[tails[mid]] < value) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if (lo > 0) prev[i] = tails[lo - 1];
        tails[lo] = i;
    }
    const kept = new Set<number>();
    let idx = tails[tails.length - 1];
    while (idx !== -1) {
        kept.add(idx);
        idx = prev[idx];
    }
    return kept;
}

/**
 * Compares tracked memory items between a baseline turn (`prev`) and a current turn (`curr`).
 * Classifies each current item as `unchanged`, `order_only`, `relative_time_only`,
 * `content_changed`, or `added`, and accounts for `excluded` items using `prev`'s token counts.
 */
export function compareMemoryItems(
    prev: readonly TrackedMemoryItem[],
    curr: readonly TrackedMemoryItem[],
): MemoryItemComparison {
    const prevByKey = new Map<string, { item: TrackedMemoryItem; index: number }>();
    for (let i = 0; i < prev.length; i++) {
        const key = itemKey(prev[i]);
        if (!prevByKey.has(key)) {
            prevByKey.set(key, { item: prev[i], index: i });
        }
    }

    // Build retained relative-order sequence in `curr` order to isolate order-only shuffles.
    const retainedPrevRanks: number[] = [];
    const currToRetainedPos = new Map<number, number>();
    for (let i = 0; i < curr.length; i++) {
        const match = prevByKey.get(itemKey(curr[i]));
        if (match) {
            currToRetainedPos.set(i, retainedPrevRanks.length);
            retainedPrevRanks.push(match.index);
        }
    }
    const inOrder = lisIndexSet(retainedPrevRanks);

    const counts: Record<MemoryItemChangeCategory | "excluded", number> = {
        unchanged: 0,
        order_only: 0,
        relative_time_only: 0,
        content_changed: 0,
        added: 0,
        excluded: 0,
    };
    const tokens: Record<MemoryItemChangeCategory | "excluded", number> = {
        unchanged: 0,
        order_only: 0,
        relative_time_only: 0,
        content_changed: 0,
        added: 0,
        excluded: 0,
    };

    const currKeys = new Set<string>();
    const items: MemoryItemDiffEntry[] = [];

    for (let i = 0; i < curr.length; i++) {
        const item = curr[i];
        const key = itemKey(item);
        currKeys.add(key);
        const match = prevByKey.get(key);
        let category: MemoryItemChangeCategory;
        if (!match) {
            category = "added";
        } else if (match.item.rawHash === item.rawHash) {
            const retainedPos = currToRetainedPos.get(i)!;
            category = match.item.part === item.part && inOrder.has(retainedPos) ? "unchanged" : "order_only";
        } else if (match.item.normalizedHash === item.normalizedHash) {
            category = "relative_time_only";
        } else {
            category = "content_changed";
        }
        counts[category]++;
        tokens[category] += item.tokens;
        items.push({
            id: item.id,
            kind: item.kind,
            lane: item.lane,
            reason: item.reason,
            ...(item.fragment ? { fragment: item.fragment } : {}),
            part: item.part,
            category,
            tokens: item.tokens,
        });
    }

    const excludedItems: MemoryItemComparison["excludedItems"] = [];
    for (const item of prev) {
        if (!currKeys.has(itemKey(item))) {
            counts.excluded++;
            tokens.excluded += item.tokens;
            excludedItems.push({
                id: item.id,
                kind: item.kind,
                lane: item.lane,
                reason: item.reason,
                ...(item.fragment ? { fragment: item.fragment } : {}),
                part: item.part,
                tokens: item.tokens,
            });
        }
    }

    return { items, counts, tokens, excludedItems };
}

function buildClaudeWireWithCategories(
    formated: readonly OpenAIChat[],
    modelId: string,
    entryCategories?: readonly PromptBlockCategory[],
): { body: ClaudeWireBody; blocks: WireBlock[] } {
    const categories = entryCategories ?? classifyPromptEntries(formated);
    const systemPrompt: ClaudeTextBlock[] = [];
    const systemCategories: PromptBlockCategory[] = [];
    const messages: ClaudeWireMessage[] = [];
    const messageCategories: PromptBlockCategory[][] = [];

    const appendBlock = (
        targetBlocks: ClaudeTextBlock[],
        targetCategories: PromptBlockCategory[],
        block: ClaudeTextBlock,
        category: PromptBlockCategory,
    ) => {
        const previous = targetBlocks.at(-1);
        if (previous && !block.text.trim()) {
            if (block.cache_control) {
                previous.cache_control = block.cache_control;
            }
            return;
        }
        targetBlocks.push(block);
        targetCategories.push(category);
    };

    const appendTurn = (role: "user" | "assistant", text: string, cache: boolean, category: PromptBlockCategory) => {
        const block: ClaudeTextBlock = {
            type: "text",
            text,
            ...(cache ? { cache_control: { type: "ephemeral" as const } } : {}),
        };
        const previous = messages.at(-1);
        if (previous?.role === role) {
            appendBlock(previous.content, messageCategories[messageCategories.length - 1], block, category);
        } else {
            messages.push({ role, content: [block] });
            messageCategories.push([category]);
        }
    };

    for (let i = 0; i < formated.length; i++) {
        const chat = formated[i];
        const category = categories[i] ?? "other";
        switch (chat.role) {
            case "user":
            case "assistant":
                appendTurn(chat.role, chat.content, !!chat.cachePoint, category);
                break;
            case "system": {
                if (messages.length === 0) {
                    const text = chat.content.trim();
                    if (text) {
                        appendBlock(
                            systemPrompt,
                            systemCategories,
                            {
                                type: "text",
                                text,
                                ...(chat.cachePoint ? { cache_control: { type: "ephemeral" as const } } : {}),
                            },
                            category,
                        );
                    } else if (chat.cachePoint && systemPrompt.length > 0) {
                        systemPrompt[systemPrompt.length - 1].cache_control = { type: "ephemeral" };
                    }
                } else {
                    appendTurn("user", `System: ${chat.content}`, !!chat.cachePoint, category);
                }
                break;
            }
            case "function":
                break;
        }
    }

    if (messages.length === 0) {
        for (let i = 0; i < systemPrompt.length; i++) {
            const block = systemPrompt[i];
            appendTurn("user", block.text, !!block.cache_control, systemCategories[i] ?? "static");
        }
        systemPrompt.length = 0;
        systemCategories.length = 0;
    }

    if (messages.length > 0 && messages[0].role !== "user") {
        messages.unshift({ role: "user", content: [{ type: "text", text: "Start" }] });
        messageCategories.unshift(["other"]);
    }

    const body: ClaudeWireBody = {
        model: modelId,
        ...(systemPrompt.length > 0 ? { system: systemPrompt } : {}),
        messages,
    };
    limitCacheControls(body);

    const blocks: WireBlock[] = [];
    if (body.system) {
        for (let i = 0; i < body.system.length; i++) {
            const block = body.system[i];
            blocks.push({
                section: "system",
                role: "system",
                text: block.text,
                cacheBreakpoint: block.cache_control !== undefined,
                category: systemCategories[i] ?? "static",
            });
        }
    }
    for (let i = 0; i < body.messages.length; i++) {
        const message = body.messages[i];
        const cats = messageCategories[i] ?? [];
        for (let j = 0; j < message.content.length; j++) {
            const block = message.content[j];
            blocks.push({
                section: "message",
                role: message.role,
                text: block.text,
                cacheBreakpoint: block.cache_control !== undefined,
                category: cats[j] ?? "other",
            });
        }
    }

    return { body, blocks };
}

/**
 * Converts post-strip `OpenAIChat[]` entries (with `cachePoint` markers) into an Anthropic Messages
 * wire body, matching `requestClaude`'s system/turn layout and `limitCacheControls`.
 */
export function toClaudeWireBody(formated: readonly OpenAIChat[], modelId: string): ClaudeWireBody {
    return buildClaudeWireWithCategories(formated, modelId).body;
}

function buildOpenAIWireWithCategories(
    formated: readonly OpenAIChat[],
    modelId: string,
    entryCategories?: readonly PromptBlockCategory[],
): { body: OpenAIWireBody; blocks: WireBlock[] } {
    const categories = entryCategories ?? classifyPromptEntries(formated);
    const messages: OpenAIWireMessage[] = [];
    const blocks: WireBlock[] = [];
    for (let i = 0; i < formated.length; i++) {
        const chat = formated[i];
        if (chat.role === "function") continue;
        const msg: OpenAIWireMessage = {
            role: chat.role,
            content: chat.content,
            ...(chat.name ? { name: chat.name } : {}),
        };
        messages.push(msg);
        blocks.push({
            section: chat.role === "system" ? "system" : "message",
            role: chat.role,
            text: chat.content,
            cacheBreakpoint: false,
            category: categories[i] ?? "other",
        });
    }
    return { body: { model: modelId, messages }, blocks };
}

/** Converts post-strip `OpenAIChat[]` entries into an OpenAI Chat Completions wire body. */
export function toOpenAIWireBody(formated: readonly OpenAIChat[], modelId: string): OpenAIWireBody {
    return buildOpenAIWireWithCategories(formated, modelId).body;
}

async function tokenizeBlocks(blocks: readonly WireBlock[], tokenizer: PromptTokenizer): Promise<TokenizedWireBlock[]> {
    const results = await Promise.all(
        blocks.map(async (block) => {
            const tokenIds = block.text === "" ? [] : await tokenizer.encode(block.text);
            return { ...block, tokenIds, tokenCount: tokenIds.length };
        }),
    );
    return results;
}

function summarizeCharMetrics(diff: PromptCacheDiffResult): PromptCharMetrics {
    const alignedSegmentCounts = {
        cached: 0,
        first_break: 0,
        invalidated: 0,
        appended: 0,
        trimmed: 0,
    };
    for (const row of diff.rows) {
        alignedSegmentCounts[row.status]++;
    }
    return {
        cause: diff.diagnosis.cause,
        matchedPrefixChars: diff.diagnosis.matchedPrefixChars,
        baselineTotalChars: diff.diagnosis.baselineTotalChars,
        invalidatedShare: diff.diagnosis.invalidatedShare,
        firstBreakRowIndex: diff.diagnosis.firstBreakRowIndex,
        firstBreakLabel: diff.diagnosis.firstBreakLabel,
        trimmedTurns: diff.diagnosis.trimmedTurns,
        minCacheTokens: diff.diagnosis.minCacheTokens,
        alignedSegmentCounts,
    };
}

/**
 * Counts identical tokens occurring after `firstBreakIndex` (whole blocks or surviving lines inside
 * the diverged block) that were invalidated solely because an earlier block changed.
 */
async function countScatteredMatchTokens(
    baseBlocks: readonly TokenizedWireBlock[],
    targBlocks: readonly TokenizedWireBlock[],
    firstBreakIndex: number,
    tokenizer: PromptTokenizer,
): Promise<number> {
    if (firstBreakIndex >= targBlocks.length || firstBreakIndex >= baseBlocks.length) {
        return 0;
    }
    let scattered = 0;

    // 1. Whole-block multiset matching for blocks at or after the first break.
    const availableBlocks = new Map<string, number>();
    for (let i = firstBreakIndex; i < baseBlocks.length; i++) {
        const b = baseBlocks[i];
        const key = `${b.section}\0${b.role}\0${b.text}`;
        availableBlocks.set(key, (availableBlocks.get(key) ?? 0) + 1);
    }

    let firstBreakMatchedWhole = false;
    for (let i = firstBreakIndex; i < targBlocks.length; i++) {
        const t = targBlocks[i];
        const key = `${t.section}\0${t.role}\0${t.text}`;
        const count = availableBlocks.get(key) ?? 0;
        if (count > 0) {
            availableBlocks.set(key, count - 1);
            scattered += t.tokenCount;
            if (i === firstBreakIndex) firstBreakMatchedWhole = true;
        }
    }

    // 2. Line-level matching inside the first diverged block when it did not match whole elsewhere.
    const bBreak = baseBlocks[firstBreakIndex];
    const tBreak = targBlocks[firstBreakIndex];
    if (
        !firstBreakMatchedWhole &&
        bBreak &&
        tBreak &&
        bBreak.section === tBreak.section &&
        bBreak.role === tBreak.role
    ) {
        const bLines = bBreak.text.split("\n");
        const tLines = tBreak.text.split("\n");
        let commonLines = 0;
        while (
            commonLines < bLines.length &&
            commonLines < tLines.length &&
            bLines[commonLines] === tLines[commonLines]
        ) {
            commonLines++;
        }
        const availLines = new Map<string, number>();
        for (let i = commonLines; i < bLines.length; i++) {
            const line = bLines[i];
            if (!line) continue;
            availLines.set(line, (availLines.get(line) ?? 0) + 1);
        }
        const matchedLines: string[] = [];
        for (let i = commonLines; i < tLines.length; i++) {
            const line = tLines[i];
            if (!line) continue;
            const remaining = availLines.get(line) ?? 0;
            if (remaining > 0) {
                availLines.set(line, remaining - 1);
                matchedLines.push(line);
            }
        }
        if (matchedLines.length > 0) {
            const counts = await Promise.all(matchedLines.map((line) => tokenizer.count(line)));
            const lineTokens = counts.reduce((sum, value) => sum + value, 0);
            scattered += Math.min(lineTokens, tBreak.tokenCount);
        }
    }

    return scattered;
}

/** A request as its provider receives it: the wire blocks with their tokens, and the body as JSON. */
interface PreparedRequest {
    blocks: TokenizedWireBlock[];
    bodyJson: string;
    totalTokens: number;
}

async function prepareRequest(
    snapshot: PromptSnapshot,
    provider: CacheProvider,
    modelId: string,
    tokenizer: PromptTokenizer,
): Promise<PreparedRequest> {
    const wire =
        provider === "anthropic"
            ? buildClaudeWireWithCategories(snapshot.formated, modelId, snapshot.entryCategories)
            : buildOpenAIWireWithCategories(snapshot.formated, modelId, snapshot.entryCategories);
    const blocks = await tokenizeBlocks(wire.blocks, tokenizer);
    return {
        blocks,
        bodyJson: JSON.stringify(wire.body),
        totalTokens: blocks.reduce((sum, block) => sum + block.tokenCount, 0),
    };
}

/** What two requests share from their start. */
interface LeadingMatch {
    /** The leading blocks equal in section, role and text. */
    blocks: number;
    /** The tokens of those blocks, plus the leading tokens the first differing pair of blocks shares. */
    tokens: number;
    /** The tokens through the last of those blocks that is a `cache_control` breakpoint in both requests. */
    sharedBreakpointTokens: number;
}

function matchLeading(
    baselineBlocks: readonly TokenizedWireBlock[],
    targetBlocks: readonly TokenizedWireBlock[],
): LeadingMatch {
    const commonLen = Math.min(baselineBlocks.length, targetBlocks.length);
    let blocks = 0;
    let tokens = 0;
    let sharedBreakpointTokens = 0;
    while (
        blocks < commonLen &&
        baselineBlocks[blocks].section === targetBlocks[blocks].section &&
        baselineBlocks[blocks].role === targetBlocks[blocks].role &&
        baselineBlocks[blocks].text === targetBlocks[blocks].text
    ) {
        tokens += targetBlocks[blocks].tokenCount;
        if (baselineBlocks[blocks].cacheBreakpoint && targetBlocks[blocks].cacheBreakpoint) {
            sharedBreakpointTokens = tokens;
        }
        blocks++;
    }
    if (blocks < commonLen) {
        const bBlock = baselineBlocks[blocks];
        const tBlock = targetBlocks[blocks];
        if (bBlock.section === tBlock.section && bBlock.role === tBlock.role) {
            const tokenLimit = Math.min(bBlock.tokenIds.length, tBlock.tokenIds.length);
            let matchingIds = 0;
            while (matchingIds < tokenLimit && bBlock.tokenIds[matchingIds] === tBlock.tokenIds[matchingIds]) {
                matchingIds++;
            }
            tokens += matchingIds;
        }
    }
    return { blocks, tokens, sharedBreakpointTokens };
}

/**
 * The tokens a request reads from an earlier request's cache entries under Anthropic's lookback.
 * A request writes an entry at each of its breakpoints. For each breakpoint of a later request the
 * provider looks for an entry at that block and at the blocks before it, `lookback` positions in all
 * with the breakpoint's own block as the first, and reads the longest one it finds. So the read ends at
 * the last block `j` of the shared leading blocks where the earlier request has a breakpoint and the
 * later one has a breakpoint `b` with `j <= b <= j + lookback - 1`.
 */
function lookbackReadTokens(
    baselineBlocks: readonly TokenizedWireBlock[],
    targetBlocks: readonly TokenizedWireBlock[],
    leadingBlocks: number,
    lookback: number,
): number {
    // The nearest breakpoint of the later request at or after each of its blocks.
    const nextBreakpoint = new Array<number>(targetBlocks.length);
    let next = Number.POSITIVE_INFINITY;
    for (let i = targetBlocks.length - 1; i >= 0; i--) {
        if (targetBlocks[i].cacheBreakpoint) {
            next = i;
        }
        nextBreakpoint[i] = next;
    }
    let read = 0;
    let running = 0;
    for (let j = 0; j < leadingBlocks; j++) {
        running += targetBlocks[j].tokenCount;
        if (baselineBlocks[j].cacheBreakpoint && nextBreakpoint[j] - j <= lookback - 1) {
            read = running;
        }
    }
    return read;
}

/**
 * The provider's estimated cache read, cache write and uncached input of a request, given what it
 * shares with the earlier request `baselineBlocks` (null: nothing is cached).
 *
 * Anthropic writes up to the request's last breakpoint. It reads up to the last shared block that is a
 * breakpoint in both requests, or, with `lookback` above 0, by `lookbackReadTokens`. OpenAI reads the
 * shared leading tokens and writes nothing that is billed. A read below `minCacheTokens` is no read.
 */
function estimateCacheUse(arg: {
    provider: CacheProvider;
    baselineBlocks: readonly TokenizedWireBlock[] | null;
    targetBlocks: readonly TokenizedWireBlock[];
    leading: LeadingMatch | null;
    totalInputTokens: number;
    minCacheTokens: number;
    lookback: number;
}): { cacheReadTokens: number; cacheWriteTokens: number; uncachedInputTokens: number } {
    const { provider, baselineBlocks, targetBlocks, leading, totalInputTokens, minCacheTokens, lookback } = arg;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let uncachedInputTokens = totalInputTokens;

    if (provider === "anthropic") {
        let lastTargetBreakpointTokens = 0;
        let running = 0;
        for (const block of targetBlocks) {
            running += block.tokenCount;
            if (block.cacheBreakpoint) {
                lastTargetBreakpointTokens = running;
            }
        }
        if (lastTargetBreakpointTokens >= minCacheTokens) {
            const matchedBreakpointTokens =
                baselineBlocks && leading
                    ? lookback > 0
                        ? lookbackReadTokens(baselineBlocks, targetBlocks, leading.blocks, lookback)
                        : leading.sharedBreakpointTokens
                    : 0;
            cacheReadTokens = matchedBreakpointTokens >= minCacheTokens ? matchedBreakpointTokens : 0;
            cacheWriteTokens = Math.max(0, lastTargetBreakpointTokens - cacheReadTokens);
            uncachedInputTokens = Math.max(0, totalInputTokens - cacheReadTokens - cacheWriteTokens);
        }
    } else {
        const matchedPrefixTokens = leading?.tokens ?? 0;
        cacheReadTokens = matchedPrefixTokens >= minCacheTokens ? matchedPrefixTokens : 0;
        cacheWriteTokens = 0;
        uncachedInputTokens = Math.max(0, totalInputTokens - cacheReadTokens);
    }
    return { cacheReadTokens, cacheWriteTokens, uncachedInputTokens };
}

/** The smallest prefix the provider caches for the model, as `analyzePromptCacheDiff` reports it. */
function minCacheTokensFor(provider: CacheProvider, modelId: string, bodyJson: string): number {
    return analyzePromptCacheDiff(null, { wireBody: bodyJson, provider, modelId }).diagnosis.minCacheTokens;
}

async function comparePreparedRequests(arg: {
    baseline: PreparedRequest | null;
    target: PreparedRequest;
    provider: CacheProvider;
    modelId: string;
    tokenizer: PromptTokenizer;
    lookback: number;
}): Promise<PromptComparisonResult> {
    const { baseline, target, provider, modelId, tokenizer, lookback } = arg;
    const targetBlocks = target.blocks;
    const baselineBlocks = baseline?.blocks ?? [];
    const totalInputTokens = target.totalTokens;
    const baselineTotalTokens = baseline?.totalTokens ?? 0;
    const targetBodyJson = target.bodyJson;
    const baselineBodyJson = baseline?.bodyJson ?? null;

    // First run char-level diff to read provider minCacheTokens and segment alignment.
    const preliminaryDiff = analyzePromptCacheDiff(
        baselineBodyJson ? { wireBody: baselineBodyJson, provider, modelId } : null,
        { wireBody: targetBodyJson, provider, modelId },
    );
    const minCacheTokens = preliminaryDiff.diagnosis.minCacheTokens;

    let matchedPrefixTokens = 0;
    let firstBreakIndex: number | null = null;
    let firstBreakCategory: PromptBlockCategory | "none" = "none";
    let scatteredMatchTokens = 0;
    let leading: LeadingMatch | null = null;

    if (baseline) {
        const commonLen = Math.min(baselineBlocks.length, targetBlocks.length);
        leading = matchLeading(baselineBlocks, targetBlocks);
        const prefixBlocks = leading.blocks;
        matchedPrefixTokens = leading.tokens;

        if (prefixBlocks < commonLen) {
            firstBreakIndex = prefixBlocks;
            firstBreakCategory = targetBlocks[prefixBlocks].category;
            scatteredMatchTokens = await countScatteredMatchTokens(
                baselineBlocks,
                targetBlocks,
                prefixBlocks,
                tokenizer,
            );
            scatteredMatchTokens = Math.min(scatteredMatchTokens, Math.max(0, totalInputTokens - matchedPrefixTokens));
        } else if (targetBlocks.length > baselineBlocks.length) {
            // Pure append: all baseline blocks matched; no divergence inside baseline.
            firstBreakIndex = null;
            firstBreakCategory = "none";
        } else if (baselineBlocks.length > targetBlocks.length) {
            firstBreakIndex = prefixBlocks;
            firstBreakCategory = baselineBlocks[prefixBlocks].category;
        }
    }

    const { cacheReadTokens, cacheWriteTokens, uncachedInputTokens } = estimateCacheUse({
        provider,
        baselineBlocks: baseline ? baselineBlocks : null,
        targetBlocks,
        leading,
        totalInputTokens,
        minCacheTokens,
        lookback,
    });

    const cacheHit = cacheReadTokens > 0;
    const effectiveCacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;
    const matchedPrefixShare = baselineTotalTokens > 0 ? Math.min(1, matchedPrefixTokens / baselineTotalTokens) : 0;

    const usage: MessageTokenUsage = {
        inputTokens: totalInputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        outputTokens: 0,
        totalTokens: totalInputTokens,
        source: "estimated",
    };

    // Re-run analyzePromptCacheDiff with estimated usage so diagnosis reflects hit/below-min state.
    const charDiff = analyzePromptCacheDiff(
        baselineBodyJson ? { wireBody: baselineBodyJson, provider, modelId } : null,
        { wireBody: targetBodyJson, provider, modelId, usage },
    );

    const pricingKnown = resolveModelPricing(modelId) !== null;
    const cost = pricingKnown ? calculateGenerationCost(modelId, usage) : undefined;

    return {
        provider,
        modelId,
        telemetrySource: "estimated",
        charMetrics: summarizeCharMetrics(charDiff),
        tokenMetrics: {
            totalInputTokens,
            baselineTotalTokens,
            matchedPrefixTokens,
            matchedPrefixShare,
            scatteredMatchTokens,
            cacheReadTokens,
            cacheWriteTokens,
            uncachedInputTokens,
            effectiveCacheHitRate,
            cacheHit,
            minCacheTokens,
            firstBreakIndex,
            firstBreakCategory,
        },
        pricingKnown,
        cost,
    };
}

/** The lookback an option asks for: a whole number of blocks, 0 when absent or not positive. */
function lookbackBlocks(value: number | undefined): number {
    return value !== undefined && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * Compares `target` against `baseline` (or `null` for an initial request) for the given provider,
 * combining `analyzePromptCacheDiff` char-level diagnosis with exact token-level prefix matching,
 * provider-specific cache read/write simulation, scattered-match accounting, and estimated USD cost.
 *
 * Without `anthropicLookbackBlocks` an Anthropic read ends at a block that is a breakpoint in both
 * requests. With it (the provider's window is 20), the read follows `lookbackReadTokens`, which also
 * finds the earlier request's breakpoints that the later one's markers have moved past.
 */
export async function comparePromptRequests(input: {
    baseline: PromptSnapshot | null;
    target: PromptSnapshot;
    provider: CacheProvider;
    modelId: string;
    tokenizer: PromptTokenizer;
    anthropicLookbackBlocks?: number;
}): Promise<PromptComparisonResult> {
    const { baseline, target, provider, modelId, tokenizer } = input;
    const preparedTarget = await prepareRequest(target, provider, modelId, tokenizer);
    const preparedBaseline = baseline ? await prepareRequest(baseline, provider, modelId, tokenizer) : null;
    return comparePreparedRequests({
        baseline: preparedBaseline,
        target: preparedTarget,
        provider,
        modelId,
        tokenizer,
        lookback: lookbackBlocks(input.anthropicLookbackBlocks),
    });
}

/**
 * `tokenizer` with every text encoded and counted once. A replay compares the same blocks turn after
 * turn, so the memo is what keeps a long replay's comparisons short.
 */
export function memoizePromptTokenizer(tokenizer: PromptTokenizer): PromptTokenizer {
    const memo = <T>(run: (text: string) => Promise<T>) => {
        const results = new Map<string, Promise<T>>();
        return (text: string): Promise<T> => {
            let result = results.get(text);
            if (!result) {
                result = run(text);
                results.set(text, result);
                // A failed call is not kept, so the next one for the text tries again.
                result.catch(() => results.delete(text));
            }
            return result;
        };
    };
    return { encode: memo((text) => tokenizer.encode(text)), count: memo((text) => tokenizer.count(text)) };
}

/** A request sent through a `PromptCachePool`. */
export interface PooledPromptRequest {
    /** No earlier request of the pool was still cached when this one was sent. */
    cold: boolean;
    /** How many earlier requests were still cached. */
    liveEntries: number;
    /** The `tag` of the earlier request this one is compared with; null when cold. */
    baselineTag: number | null;
    /** How long before this request that earlier one was last used (ms); null when cold. */
    baselineAgeMs: number | null;
    /** This request against that earlier one, or against nothing when cold. */
    comparison: PromptComparisonResult;
}

export interface PromptCachePool {
    /** Sends `snapshot` at `now` (ms): compares it with the pool, then adds it to the pool under `tag`. */
    request(snapshot: PromptSnapshot, now: number, tag: number): Promise<PooledPromptRequest>;
    /** The requests the pool holds, expired ones included until the next request drops them. */
    size(): number;
}

/** The requests a pool keeps when its lifetime alone would keep more; the least recently used leave first. */
const DEFAULT_POOL_ENTRIES = 32;

/**
 * One provider's prompt cache for one conversation, as far as a replay needs it. Every request sent
 * through the pool stays as an entry until it was last used `lifetimeMs` or longer ago (0: entries
 * never expire). A new request is compared with each live entry and reads from the one that gives the
 * largest read (then the longest shared prefix, then the latest), which makes that entry used at `now`.
 * So a request after a pause longer than the lifetime reads nothing, and a prompt that returns to an
 * earlier state reads that state's entry while it lives.
 *
 * An entry is a whole request: reading any prefix of it keeps all of it alive, where the provider
 * keeps each breakpoint's entry alive on its own. A request with the same wire body as a live entry
 * replaces it. The pool holds prompt text in memory only; nothing it returns contains any.
 */
export function createPromptCachePool(options: {
    provider: CacheProvider;
    modelId: string;
    tokenizer: PromptTokenizer;
    lifetimeMs: number;
    /** See `comparePromptRequests`. */
    anthropicLookbackBlocks?: number;
    maxEntries?: number;
}): PromptCachePool {
    const { provider, modelId, tokenizer } = options;
    const lifetimeMs = Math.max(0, options.lifetimeMs);
    const lookback = lookbackBlocks(options.anthropicLookbackBlocks);
    const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_POOL_ENTRIES));
    let entries: { request: PreparedRequest; lastUsedAt: number; tag: number }[] = [];
    let minCacheTokens: number | null = null;

    return {
        async request(snapshot, now, tag) {
            const target = await prepareRequest(snapshot, provider, modelId, tokenizer);
            minCacheTokens ??= minCacheTokensFor(provider, modelId, target.bodyJson);
            entries = entries.filter((entry) => lifetimeMs === 0 || now - entry.lastUsedAt < lifetimeMs);

            let best: { entry: (typeof entries)[number]; read: number; shared: number } | null = null;
            for (const entry of entries) {
                const leading = matchLeading(entry.request.blocks, target.blocks);
                const read = estimateCacheUse({
                    provider,
                    baselineBlocks: entry.request.blocks,
                    targetBlocks: target.blocks,
                    leading,
                    totalInputTokens: target.totalTokens,
                    minCacheTokens,
                    lookback,
                }).cacheReadTokens;
                if (
                    !best ||
                    read > best.read ||
                    (read === best.read &&
                        (leading.tokens > best.shared ||
                            (leading.tokens === best.shared && entry.lastUsedAt >= best.entry.lastUsedAt)))
                ) {
                    best = { entry, read, shared: leading.tokens };
                }
            }

            const comparison = await comparePreparedRequests({
                baseline: best?.entry.request ?? null,
                target,
                provider,
                modelId,
                tokenizer,
                lookback,
            });
            const result: PooledPromptRequest = {
                cold: best === null,
                liveEntries: entries.length,
                baselineTag: best?.entry.tag ?? null,
                baselineAgeMs: best ? now - best.entry.lastUsedAt : null,
                comparison,
            };

            if (best && comparison.tokenMetrics.cacheReadTokens > 0) {
                best.entry.lastUsedAt = now;
            }
            entries = entries.filter((entry) => entry.request.bodyJson !== target.bodyJson);
            entries.push({ request: target, lastUsedAt: now, tag });
            if (entries.length > maxEntries) {
                const kept = [...entries].sort((a, b) => b.lastUsedAt - a.lastUsedAt).slice(0, maxEntries);
                entries = entries.filter((entry) => kept.includes(entry));
            }
            return result;
        },
        size: () => entries.length,
    };
}
