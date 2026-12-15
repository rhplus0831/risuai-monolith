import { createHash } from "node:crypto";
import type { MemoryManifestLane } from "../../../../../shared/structuredMemory.ts";
import type { MemoryTier } from "./lanes.ts";
import { RETRIEVAL_LIMITS } from "./retrieve.ts";

/**
 * Process-local minimal placement state for Structured Memory prompt prefix reuse and output-order
 * stabilization. Stores only metadata and content hashes (never raw prompt text or credentials) in a
 * bounded LRU map keyed by chat, database epoch, memory settings fingerprint, model, and split mode.
 */

export interface PlacementPolicy {
    enabled: boolean;
    lowWaterRatio: number;
    prefixFlushItems: number;
    prefixFlushTokens: number;
    flowHighWaterCount: number;
    flowLowWaterCount: number;
    /** Maximum extra tokens of covered raw history retained before `window.start`; `0` disables raw buffering. */
    rawBufferMaxTokens: number;
    /** Target buffered covered tokens kept after a raw-buffer batch trim (`<= rawBufferMaxTokens`); `0` resets to `window.start`. */
    rawBufferLowWaterTokens: number;
}

export const DEFAULT_PLACEMENT_POLICY: PlacementPolicy = {
    enabled: true,
    lowWaterRatio: 0.82,
    prefixFlushItems: 8,
    prefixFlushTokens: 1200,
    flowHighWaterCount: RETRIEVAL_LIMITS.flowCandidates,
    flowLowWaterCount: 160,
    rawBufferMaxTokens: 4000,
    rawBufferLowWaterTokens: 0,
};

export interface PlacementScopeKey {
    chaId: string;
    chatId: string;
    epoch: string;
    settingsFingerprint: string;
    modelKey: string;
    volatileBeforeLastUser: boolean;
}

export interface CommittedPrefixItem {
    /** Stable identity across lanes, flow forms, and optional tier fragments: `${lane}:${id}:${reason}` or `${lane}:${id}:${reason}#${fragment}`. */
    key: string;
    id: string;
    lane: MemoryManifestLane;
    tier: "longTerm" | "midTerm";
    reason: string;
    /** Present when this prefix entry commits a single tier fragment of a split item. */
    fragment?: MemoryTier;
    /** SHA-256 hex digest of the exact rendered line; never stores raw prompt text. */
    rawHash: string;
    tokens: number;
    order: number;
}

export interface PlacementSnapshot {
    prefixItems: readonly CommittedPrefixItem[];
    /** Previous output order (`${lane}:${id}`) of non-chronological lanes (`pages`, `threads`, `evidence`). */
    laneOrders: Readonly<Partial<Record<MemoryManifestLane, readonly string[]>>>;
    prefixTokens: number;
    prefixFlowCount: number;
    /** Highest chronological `order` among prefix-eligible `flow` candidates seen when this snapshot was built. */
    maxSeenPrefixFlowOrder?: number;
    committedAt: number;
    compactionCount: number;
    rebuilt: boolean;
    /** Message id (or `"__greeting__"`) of the earliest raw history entry kept in the contiguous suffix. */
    rawBufferAnchorId?: string;
    /** Token count of covered raw messages retained in the raw buffer in this send. */
    rawBufferTokens?: number;
    /** Cumulative count of batch trims of the raw buffer. */
    rawBufferTrimCount?: number;
    /** Whether this send performed a batch trim of the raw buffer. */
    rawBufferTrimmed?: boolean;
    lastUsage?: {
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
        inputTokens?: number;
    };
}

export interface StructuredMemoryPlacementStore {
    get(scope: PlacementScopeKey): PlacementSnapshot | undefined;
    commit(scope: PlacementScopeKey, snapshot: PlacementSnapshot): void;
    invalidateChat(chaId: string, chatId: string): void;
    clear(): void;
    size(): number;
}

const DEFAULT_MAX_ENTRIES = 256;

/** Composite key distinguishing lane, record id, flow/selection reason, and optional tier fragment. */
export function placementItemKey(lane: MemoryManifestLane, id: string, reason: string, fragment?: string): string {
    return fragment ? `${lane}:${id}:${reason}#${fragment}` : `${lane}:${id}:${reason}`;
}

/** SHA-256 hex digest of an exact rendered memory card line. */
export function lineHash(line: string): string {
    return createHash("sha256").update(line, "utf8").digest("hex");
}

/** Merge optional overrides onto `DEFAULT_PLACEMENT_POLICY` with safe numeric bounds. */
export function resolvePlacementPolicy(overrides?: Partial<PlacementPolicy>): PlacementPolicy {
    if (!overrides) return DEFAULT_PLACEMENT_POLICY;
    const flowHighWaterCount = Math.max(
        1,
        Math.floor(overrides.flowHighWaterCount ?? DEFAULT_PLACEMENT_POLICY.flowHighWaterCount),
    );
    const flowLowWaterCount = Math.max(
        1,
        Math.min(
            flowHighWaterCount,
            Math.floor(overrides.flowLowWaterCount ?? DEFAULT_PLACEMENT_POLICY.flowLowWaterCount),
        ),
    );
    const rawBufferMaxTokens = Math.max(
        0,
        Math.floor(overrides.rawBufferMaxTokens ?? DEFAULT_PLACEMENT_POLICY.rawBufferMaxTokens),
    );
    const rawBufferLowWaterTokens = Math.max(
        0,
        Math.min(
            rawBufferMaxTokens,
            Math.floor(overrides.rawBufferLowWaterTokens ?? DEFAULT_PLACEMENT_POLICY.rawBufferLowWaterTokens),
        ),
    );
    return {
        enabled: overrides.enabled ?? DEFAULT_PLACEMENT_POLICY.enabled,
        lowWaterRatio: Math.min(1, Math.max(0.1, overrides.lowWaterRatio ?? DEFAULT_PLACEMENT_POLICY.lowWaterRatio)),
        prefixFlushItems: Math.max(
            1,
            Math.floor(overrides.prefixFlushItems ?? DEFAULT_PLACEMENT_POLICY.prefixFlushItems),
        ),
        prefixFlushTokens: Math.max(
            1,
            Math.floor(overrides.prefixFlushTokens ?? DEFAULT_PLACEMENT_POLICY.prefixFlushTokens),
        ),
        flowHighWaterCount,
        flowLowWaterCount,
        rawBufferMaxTokens,
        rawBufferLowWaterTokens,
    };
}

function scopeStorageKey(scope: PlacementScopeKey): string {
    return JSON.stringify([
        scope.chaId,
        scope.chatId,
        scope.epoch,
        scope.settingsFingerprint,
        scope.modelKey,
        scope.volatileBeforeLastUser,
    ]);
}

type StoredEntry = {
    chaId: string;
    chatId: string;
    snapshot: PlacementSnapshot;
};

/** Bounded in-memory LRU store for committed Structured Memory placement snapshots. */
export function createPlacementStore(
    options: { maxEntries?: number; now?: () => number } = {},
): StructuredMemoryPlacementStore {
    const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
    const now = options.now ?? Date.now;
    const entries = new Map<string, StoredEntry>();

    return {
        get(scope) {
            const key = scopeStorageKey(scope);
            const found = entries.get(key);
            if (!found) return undefined;
            entries.delete(key);
            entries.set(key, found);
            return found.snapshot;
        },
        commit(scope, snapshot) {
            if (maxEntries === 0) return;
            const key = scopeStorageKey(scope);
            entries.delete(key);
            const stamped: PlacementSnapshot = {
                ...snapshot,
                committedAt: snapshot.committedAt > 0 ? snapshot.committedAt : now(),
            };
            entries.set(key, { chaId: scope.chaId, chatId: scope.chatId, snapshot: stamped });
            while (entries.size > maxEntries) {
                const oldest = entries.keys().next().value;
                if (oldest === undefined) break;
                entries.delete(oldest);
            }
        },
        invalidateChat(chaId, chatId) {
            for (const [key, entry] of entries) {
                if (entry.chaId === chaId && entry.chatId === chatId) {
                    entries.delete(key);
                }
            }
        },
        clear() {
            entries.clear();
        },
        size() {
            return entries.size;
        },
    };
}
