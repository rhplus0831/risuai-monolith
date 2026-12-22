import { isPlainObject } from "./valueKinds.ts";

/**
 * When the `dynamic` card's section (`server/src/prompt/dynamicSection.ts`) is compacted by itself: its
 * snapshot and the updates sent after it become one new snapshot of what is current. Each limit
 * bounds one way a section goes bad, and reaching any of them compacts it.
 *
 * Two records hold these settings. A memory preset's `structured.dynamicCompaction` is a whole policy,
 * the base for chats that run Structured Memory. A model connection's `dynamicCompaction` holds only
 * what that connection sets otherwise, so another main connection brings its own. In both, `null` turns a
 * limit off, while a value a connection lacks is inherited; the two must never be confused.
 *
 * A policy decides only automatic compaction. Text that may not be sent any more and a token budget
 * that is really exceeded rebuild the section whatever it says (`DynamicRequiredRebuild`).
 */

/** The limits, in the order their controls and the reasons for a compaction are listed. */
export const DYNAMIC_COMPACTION_LIMITS = ["patchCount", "itemChanges", "stalePercent", "patchTokens"] as const;
export type DynamicCompactionLimit = (typeof DYNAMIC_COMPACTION_LIMITS)[number];

export type DynamicCompactionPolicy = {
    /** Updates sent after the snapshot, the one this send would add included; `null`: no limit. */
    patchCount: number | null;
    /** Times one item changed since the section first sent it; `null`: no limit. */
    itemChanges: number | null;
    /** Replaced and removed text as a whole percent of the section's tokens, 1 to 100; `null`: no limit. */
    stalePercent: number | null;
    /** Tokens of all updates sent after the snapshot; `null`: no limit. */
    patchTokens: number | null;
    /** Compact once the main connection's assumed cache lifetime passed (`assumedCacheTtlMs`). */
    onCacheExpiry: boolean;
};

/** What a connection sets itself: a limit or `null` for none. An absent field is inherited. */
export type DynamicCompactionOverrides = Partial<DynamicCompactionPolicy>;

/**
 * The policy where nothing else is set, which includes a chat whose section holds lore alone. The
 * numbers are starting points, not measured for any model or provider.
 */
export const DEFAULT_DYNAMIC_COMPACTION_POLICY: Readonly<DynamicCompactionPolicy> = {
    patchCount: 20,
    itemChanges: 5,
    stalePercent: 20,
    patchTokens: 10_000,
    onCacheExpiry: true,
};

/** The largest value a limit may have, where it has one. Every limit starts at 1. */
export const DYNAMIC_COMPACTION_MAXIMUMS: Readonly<Partial<Record<DynamicCompactionLimit, number>>> = {
    stalePercent: 100,
};

/** Whether `value` is a number `limit` can hold: a whole one from 1 up to its maximum. */
export function isDynamicCompactionLimit(limit: DynamicCompactionLimit, value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= maximumOf(limit);
}

const maximumOf = (limit: DynamicCompactionLimit) => DYNAMIC_COMPACTION_MAXIMUMS[limit] ?? Number.MAX_SAFE_INTEGER;

/**
 * The valid settings of a stored or imported value, as a new object: a limit's number or `null`, and the
 * expiry switch. Anything else is left out, so a damaged field is inherited rather than turned off.
 */
export function normalizeDynamicCompactionOverrides(input: unknown): DynamicCompactionOverrides {
    const overrides: DynamicCompactionOverrides = {};
    if (!isPlainObject(input)) return overrides;
    for (const limit of DYNAMIC_COMPACTION_LIMITS) {
        const value = Object.hasOwn(input, limit) ? input[limit] : undefined;
        if (value === null) overrides[limit] = null;
        else if (isDynamicCompactionLimit(limit, value)) overrides[limit] = value;
    }
    if (Object.hasOwn(input, "onCacheExpiry") && typeof input.onCacheExpiry === "boolean") {
        overrides.onCacheExpiry = input.onCacheExpiry;
    }
    return overrides;
}

/** The built-in policy with each stored layer's valid settings over the ones before it. */
export function resolveDynamicCompactionPolicy(...layers: readonly unknown[]): DynamicCompactionPolicy {
    return Object.assign({ ...DEFAULT_DYNAMIC_COMPACTION_POLICY }, ...layers.map(normalizeDynamicCompactionOverrides));
}

/** What the limits are compared with: a section as a send would transmit it. */
export type DynamicSectionUsage = {
    /** Updates after the snapshot. */
    patches: number;
    /** The changes of the item that changed most, its first appearance not counted. */
    itemChanges: number;
    /** Tokens of the snapshot's entries. */
    baseTokens: number;
    /** Tokens of the updates' entries. */
    patchTokens: number;
    /** Tokens of the item texts a later update replaced or removed, each sent text once. */
    staleTokens: number;
};

/** Why a policy compacts a section: a limit it reached, or the assumed end of the provider's cache. */
export type DynamicCompactionReason = "expired" | DynamicCompactionLimit;

/**
 * Why a send composed a new snapshot instead of sending the last one with its updates:
 * - `initial`: no send of the chat committed one, or it was lost.
 * - `unreproducible`: the last one cannot be rendered again exactly.
 * - `unnamed`: it does not show the names an update would use.
 * - `compact`: a person asked.
 * - `revoked`: it holds text that may not be sent any more.
 * - `promoted`: it repeats what the prompt now sends elsewhere.
 * - `budget`: it would outgrow the memory or the lore budget.
 * - `context`: the prompt does not fit the context with it.
 * - `prefixChanged`: the prompt in front of it changed, so no provider cache holds it any more.
 * - `DynamicCompactionReason`: the policy.
 */
export const DYNAMIC_REBUILD_REASONS = [
    "initial",
    "unreproducible",
    "unnamed",
    "compact",
    "revoked",
    "promoted",
    "budget",
    "context",
    "prefixChanged",
    "expired",
    ...DYNAMIC_COMPACTION_LIMITS,
] as const;
export type DynamicRebuildReason = (typeof DYNAMIC_REBUILD_REASONS)[number];

/**
 * Every limit of `policy` that `usage` reached, in the limits' order. A section without updates is
 * already compact and reaches none.
 */
export function reachedDynamicLimits(
    usage: DynamicSectionUsage,
    policy: DynamicCompactionPolicy,
): DynamicCompactionLimit[] {
    if (usage.patches === 0) return [];
    const total = usage.baseTokens + usage.patchTokens;
    const reached = {
        patchCount: (limit) => usage.patches >= limit,
        itemChanges: (limit) => usage.itemChanges >= limit,
        // Compared as products, so that exactly the percentage counts as reached.
        stalePercent: (limit) => usage.staleTokens > 0 && usage.staleTokens * 100 >= limit * total,
        patchTokens: (limit) => usage.patchTokens >= limit,
    } satisfies Record<DynamicCompactionLimit, (limit: number) => boolean>;
    return DYNAMIC_COMPACTION_LIMITS.filter((name) => {
        const limit = policy[name];
        return limit !== null && reached[name](limit);
    });
}

/**
 * A person's compaction of a chat's dynamic section between sends (`server/src/routes/dynamicSection.ts`):
 * - `GET {path}/:characterId/:chatId`: the preview, `DynamicCompactionPreview`, which changes nothing.
 * - `POST {path}` `DynamicCompactionBody`: compacts now, or schedules it for the first send after the cache's
 *   assumed end, answered `DynamicCompactionAnswer`.
 * - `DELETE {path}/:characterId/:chatId/schedule`: drops a schedule, answered `DynamicCompactionAnswer`.
 */
export const DYNAMIC_COMPACTION_PATH = "/api/dynamic-section";

export type DynamicCompactionWhen = "now" | "expiry";

export type DynamicCompactionBody = { characterId: string; chatId: string; stamp: string; when: DynamicCompactionWhen };

/** The section's figures as the send that committed it measured them, in the main model's text tokens. */
export type DynamicCompactionEstimate = {
    /** The section the next send would continue. */
    sent: DynamicSectionUsage;
    /** The new snapshot a compaction would put in its place: the latest valid items alone. */
    compacted: DynamicSectionUsage;
    /** Lore entries the section keeps while they are off; a compaction drops them. */
    offLoreTokens: number;
    /** The main connection's assumed cache lifetime on that send (ms); 0: no expiry is assumed. */
    cacheTtlMs: number;
    /**
     * The lorebook or a module changed since that send started, so the figures are not current and a compaction
     * now is refused; the next send composes from what there is then.
     */
    sourcesChanged?: true;
};

export type DynamicCompactionPreview =
    /** No section is held for the chat: no send committed one since the server started, or it was dropped. */
    | { held: false; busy: boolean }
    | {
          held: true;
          /** A job holds the chat, so no compaction, schedule or cancellation is taken now. */
          busy: boolean;
          /**
           * What a confirmation sends back, so a section, schedule, chat, memory record or lore source that changed
           * meanwhile is never overwritten.
           */
          stamp: string;
          /** When the section's send started its reply request (ms). */
          committedAt: number;
          /** Absent when the section's send measured nothing to estimate from. */
          estimate?: DynamicCompactionEstimate;
          /** A compaction made now that the next send will transmit, with its figures before and after. */
          manual?: { before: DynamicSectionUsage; after: DynamicSectionUsage; at: number };
          /** A compaction is scheduled for the first send after the assumed cache lifetime. */
          scheduled: boolean;
      };

/** Why a compaction or schedule was refused (409). */
export const DYNAMIC_COMPACTION_REFUSALS = [
    "none",
    "stale",
    "busy",
    "nothingToFree",
    "noEstimate",
    "noExpiry",
    "sourcesChanged",
] as const;
export type DynamicCompactionRefusal = (typeof DYNAMIC_COMPACTION_REFUSALS)[number];

export type DynamicCompactionAnswer = {
    outcome: "compacted" | "scheduled" | "unscheduled";
    preview: Extract<DynamicCompactionPreview, { held: true }>;
};

/** The total text tokens of a section's figures: its snapshot and its updates. */
export const dynamicUsageTokens = (usage: DynamicSectionUsage) => usage.baseTokens + usage.patchTokens;
