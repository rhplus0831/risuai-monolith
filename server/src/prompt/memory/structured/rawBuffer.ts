import type { OpenAIChat } from "../../../../../shared/openai.ts";
import type { MemoryTokenizer } from "../host.ts";
import { blankEntry } from "../hypav3.ts";
import type { RawWindow, ReadEntry } from "./lanes.ts";
import type { PlacementPolicy } from "./placementState.ts";

/**
 * Token-buffered covered raw history window separate from `windowTurns`.
 *
 * Retains covered pre-window messages from the previous send's raw-history anchor so consecutive
 * turns remain append-only on the raw-history prefix until buffered covered tokens cross
 * `rawBufferMaxTokens`, then batch-trims down to `rawBufferLowWaterTokens` (default `0`, a clean
 * reset to `window.start`). `window.start` (anchored to `windowTurns`) is never modified, so
 * retrieval queries, event eligibility, and protected tail rules remain unchanged.
 */

export const RAW_BUFFER_GREETING_ANCHOR = "__greeting__";

export type RawBufferPolicy = Pick<PlacementPolicy, "enabled" | "rawBufferMaxTokens" | "rawBufferLowWaterTokens">;

export interface SelectRawBufferInput {
    entries: readonly ReadEntry[];
    history: readonly OpenAIChat[];
    window: RawWindow;
    previousAnchorId?: string;
    policy: RawBufferPolicy;
    forceTrim?: boolean;
    tokenizer: MemoryTokenizer;
    /** Optional pre-computed token counts by history index to avoid re-tokenizing on a coalesced re-trim. */
    tokenByIndex?: ReadonlyMap<number, number>;
}

export interface RawBufferSelection {
    /** Indices into `entries`/`history` that are covered (in `window.dropped`) and kept raw in the buffer. */
    buffered: Set<number>;
    /** Covered indices that actually leave the prompt (`window.dropped \ buffered`). */
    dropped: Set<number>;
    /** Token count of entries in `buffered`. */
    bufferedTokens: number;
    /** Whether this send performed a batch trim of the raw buffer. */
    trimmed: boolean;
    /** Memoized token counts for entries tokenized during buffer selection, by history index. */
    tokenByIndex: Map<number, number>;
}

export interface YieldBufferedCoveredInput {
    raw: readonly OpenAIChat[];
    /** Mutated in place to remove yielded entries so later passes see only surviving buffered entries. */
    bufferedEntries: Set<OpenAIChat>;
    currentTokens: number;
    maxContextTokens: number;
    tokenizer: MemoryTokenizer;
    /** Optional pre-computed token counts by entry identity to avoid re-tokenizing. */
    tokenByEntry?: ReadonlyMap<OpenAIChat, number>;
}

export interface YieldBufferedCoveredResult {
    raw: OpenAIChat[];
    currentTokens: number;
    yieldedEntries: OpenAIChat[];
    yieldedTokens: number;
}

/** Stable anchor id for a history entry (`"__greeting__"` for greeting, else its stored `messageId`). */
export function entryAnchorId(entry: Pick<ReadEntry, "greeting" | "messageId">): string | undefined {
    return entry.greeting !== undefined ? RAW_BUFFER_GREETING_ANCHOR : entry.messageId;
}

function difference(source: ReadonlySet<number>, exclude: ReadonlySet<number>): Set<number> {
    if (exclude.size === 0) return new Set(source);
    const result = new Set<number>();
    for (const index of source) {
        if (!exclude.has(index)) {
            result.add(index);
        }
    }
    return result;
}

/**
 * Selects which covered pre-window entries in `window.dropped` stay buffered in raw history to
 * keep the raw-history prefix append-only across consecutive turns.
 */
export async function selectRawBuffer(arg: SelectRawBufferInput): Promise<RawBufferSelection> {
    const { entries, history, window, previousAnchorId, policy, forceTrim, tokenizer } = arg;
    const tokenByIndex = new Map<number, number>(arg.tokenByIndex);

    if (!policy.enabled || policy.rawBufferMaxTokens <= 0 || window.dropped.size === 0) {
        return {
            buffered: new Set<number>(),
            dropped: new Set(window.dropped),
            bufferedTokens: 0,
            trimmed: false,
            tokenByIndex,
        };
    }

    const tokensOf = async (index: number): Promise<number> => {
        let tokens = tokenByIndex.get(index);
        if (tokens === undefined) {
            tokens = await tokenizer.tokenizeChat(history[index]);
            tokenByIndex.set(index, tokens);
        }
        return tokens;
    };

    const lowWaterLimit = Math.min(policy.rawBufferMaxTokens, Math.max(0, policy.rawBufferLowWaterTokens));

    /** Walk backwards from `window.start - 1` (down to `minIndex`) keeping contiguous covered turn groups up to `lowWaterLimit`. */
    const fillLowWater = async (minIndex = 0): Promise<{ buffered: Set<number>; bufferedTokens: number }> => {
        const buffered = new Set<number>();
        let bufferedTokens = 0;
        if (lowWaterLimit <= 0) {
            return { buffered, bufferedTokens };
        }
        let i = window.start - 1;
        while (i >= minIndex) {
            if (!window.dropped.has(i)) {
                i--;
                continue;
            }
            if (
                entries[i]?.role === "char" &&
                i - 1 >= minIndex &&
                window.dropped.has(i - 1) &&
                entries[i - 1]?.role === "user"
            ) {
                const pairTokens = (await tokensOf(i - 1)) + (await tokensOf(i));
                if (bufferedTokens + pairTokens <= lowWaterLimit) {
                    buffered.add(i - 1);
                    buffered.add(i);
                    bufferedTokens += pairTokens;
                    i -= 2;
                    continue;
                }
                break;
            }
            const entryTokens = await tokensOf(i);
            if (bufferedTokens + entryTokens <= lowWaterLimit) {
                buffered.add(i);
                bufferedTokens += entryTokens;
                i--;
                continue;
            }
            break;
        }
        return { buffered, bufferedTokens };
    };

    if (previousAnchorId === undefined) {
        const { buffered, bufferedTokens } = await fillLowWater();
        return {
            buffered,
            dropped: difference(window.dropped, buffered),
            bufferedTokens,
            trimmed: false,
            tokenByIndex,
        };
    }

    const anchorIndex = entries.findIndex((entry) => entryAnchorId(entry) === previousAnchorId);
    if (anchorIndex >= 0 && anchorIndex < window.start) {
        const candidates: number[] = [];
        let totalBuffered = 0;
        for (const index of window.dropped) {
            if (index >= anchorIndex && index < window.start) {
                candidates.push(index);
                totalBuffered += await tokensOf(index);
            }
        }
        if (forceTrim) {
            if (totalBuffered <= lowWaterLimit) {
                const buffered = new Set(candidates);
                return {
                    buffered,
                    dropped: difference(window.dropped, buffered),
                    bufferedTokens: totalBuffered,
                    trimmed: false,
                    tokenByIndex,
                };
            }
            const { buffered, bufferedTokens } = await fillLowWater(anchorIndex);
            return {
                buffered,
                dropped: difference(window.dropped, buffered),
                bufferedTokens,
                trimmed: buffered.size < candidates.length,
                tokenByIndex,
            };
        }
        if (totalBuffered <= policy.rawBufferMaxTokens) {
            const buffered = new Set(candidates);
            return {
                buffered,
                dropped: difference(window.dropped, buffered),
                bufferedTokens: totalBuffered,
                trimmed: false,
                tokenByIndex,
            };
        }
        const { buffered, bufferedTokens } = await fillLowWater(anchorIndex);
        return {
            buffered,
            dropped: difference(window.dropped, buffered),
            bufferedTokens,
            trimmed: buffered.size < candidates.length,
            tokenByIndex,
        };
    }

    if (anchorIndex >= window.start) {
        return {
            buffered: new Set<number>(),
            dropped: new Set(window.dropped),
            bufferedTokens: 0,
            trimmed: false,
            tokenByIndex,
        };
    }

    // Previous anchor message is no longer present (rewound, branched, or deleted): reset cleanly to low-water.
    const { buffered, bufferedTokens } = await fillLowWater();
    return {
        buffered,
        dropped: difference(window.dropped, buffered),
        bufferedTokens,
        trimmed: false,
        tokenByIndex,
    };
}

/**
 * Finds the anchor id (`messageId` or `"__greeting__"`) of the earliest kept raw history entry
 * in the contiguous kept suffix ending at the latest kept history entry. Stopping at any non-blank
 * dropped gap prevents an isolated older uncovered or continue-pinned entry from pulling dropped
 * turns back into the buffer on the next send.
 */
export function firstRawAnchorId(
    entries: readonly ReadEntry[],
    keptHistorySet: ReadonlySet<OpenAIChat>,
    history: readonly OpenAIChat[],
): string | undefined {
    let anchor: string | undefined;
    let foundKept = false;
    for (let i = Math.min(entries.length, history.length) - 1; i >= 0; i--) {
        const chat = history[i];
        if (blankEntry(chat)) {
            continue;
        }
        if (keptHistorySet.has(chat)) {
            foundKept = true;
            const id = entryAnchorId(entries[i]);
            if (id !== undefined) {
                anchor = id;
            }
            continue;
        }
        if (foundKept) {
            break;
        }
    }
    return anchor;
}

/**
 * Yields oldest covered buffered entries from `raw` while `currentTokens > maxContextTokens`,
 * before any uncovered raw history is trimmed. Yielded entries are covered by active events so
 * callers must not count them toward `gapTokens`.
 */
export async function yieldBufferedCovered(arg: YieldBufferedCoveredInput): Promise<YieldBufferedCoveredResult> {
    const { raw, bufferedEntries, maxContextTokens, tokenizer, tokenByEntry } = arg;
    let { currentTokens } = arg;
    if (currentTokens <= maxContextTokens || bufferedEntries.size === 0) {
        return { raw: [...raw], currentTokens, yieldedEntries: [], yieldedTokens: 0 };
    }
    const yieldedSet = new Set<OpenAIChat>();
    const yieldedEntries: OpenAIChat[] = [];
    let yieldedTokens = 0;
    for (const entry of raw) {
        if (currentTokens <= maxContextTokens || bufferedEntries.size === 0) {
            break;
        }
        if (!bufferedEntries.has(entry)) {
            continue;
        }
        const entryTokens = tokenByEntry?.get(entry) ?? (await tokenizer.tokenizeChat(entry));
        currentTokens -= entryTokens;
        yieldedTokens += entryTokens;
        bufferedEntries.delete(entry);
        yieldedSet.add(entry);
        yieldedEntries.push(entry);
    }
    return {
        raw: yieldedSet.size > 0 ? raw.filter((entry) => !yieldedSet.has(entry)) : [...raw],
        currentTokens,
        yieldedEntries,
        yieldedTokens,
    };
}
