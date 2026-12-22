import type { ContextDynamicSection } from "../../../../shared/contextReport.ts";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY } from "../../../../shared/dynamicCompaction.ts";

/**
 * Dynamic sections as sends report them (`server/src/prompt/dynamicPlacement.ts` `reportDynamicSection`), for
 * the context meter's and the prompt inspector's tests: a first snapshot, several updates, an entry that was
 * off and came back without being sent again, an automatic compaction, and a section from before the later
 * fields.
 */

/** When each fixture's request started (ms). */
export const SENT_AT = Date.UTC(2026, 11, 22, 9, 30);

const policy = { ...DEFAULT_DYNAMIC_COMPACTION_POLICY };

export const composedSection: ContextDynamicSection = {
    action: "compose",
    reason: "initial",
    patches: 0,
    itemChanges: 0,
    baseTokens: 120,
    patchTokens: 0,
    staleTokens: 0,
    loreTokens: 40,
    offLoreTokens: 0,
    changedMost: [],
    policy,
    cacheTtlMs: 300_000,
    sentAt: SENT_AT,
};

export const patchedSection: ContextDynamicSection = {
    action: "append",
    patches: 3,
    itemChanges: 2,
    baseTokens: 120,
    patchTokens: 60,
    staleTokens: 27,
    loreTokens: 50,
    offLoreTokens: 0,
    changedMost: [{ owner: "memory", item: 2 }],
    policy,
    cacheTtlMs: 300_000,
    sentAt: SENT_AT,
};

/** The section while a lore entry is off, then once it is back: the entry is not sent again. */
export const offLoreSection: ContextDynamicSection = { ...patchedSection, patches: 4, offLoreTokens: 12 };
export const backLoreSection: ContextDynamicSection = { ...offLoreSection, offLoreTokens: 0 };

export const compactedSection: ContextDynamicSection = {
    action: "rebuild",
    reason: "patchCount",
    reached: ["patchCount", "stalePercent"],
    patches: 0,
    itemChanges: 0,
    baseTokens: 150,
    patchTokens: 0,
    staleTokens: 0,
    before: { patches: 20, itemChanges: 3, baseTokens: 120, patchTokens: 400, staleTokens: 110 },
    loreTokens: 45,
    offLoreTokens: 0,
    changedMost: [],
    policy: { ...policy, itemChanges: null },
    cacheTtlMs: 3_600_000,
    sentAt: SENT_AT,
};

/** A section reported before the split, the policy and the times were. */
export const olderSection: ContextDynamicSection = {
    action: "append",
    patches: 2,
    itemChanges: 1,
    baseTokens: 80,
    patchTokens: 30,
    staleTokens: 5,
};
