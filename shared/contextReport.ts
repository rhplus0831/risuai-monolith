import type { Message } from "./database.ts";
import {
    DYNAMIC_COMPACTION_LIMITS,
    DYNAMIC_REBUILD_REASONS,
    isDynamicCompactionLimit,
    type DynamicCompactionPolicy,
    type DynamicCompactionReason,
    type DynamicRebuildReason,
    type DynamicSectionUsage,
} from "./dynamicCompaction.ts";
import { eligibleHistory } from "./eligibleHistory.ts";
import type { HypaV3BudgetReduction } from "./hypaV3Presets.ts";
import { isValidResourceId } from "./resources.ts";
import {
    CHARACTER_SECTION_SLOTS,
    MEMORY_EVENTS_STATUSES,
    MEMORY_MANIFEST_ITEM_KINDS,
    MEMORY_MANIFEST_LANES,
    MEMORY_SLOT_OMISSION_REASONS,
    MEMORY_STALE_REASONS,
    STRUCTURED_MEMORY_LIMITS,
    type MemoryManifestItem,
    type MemoryEventsStatus,
    type MemoryManifestItemKind,
    type MemoryManifestLane,
    type MemoryStaleReason,
} from "./structuredMemory.ts";
import { TextHash } from "./textHash.ts";

/**
 * Context accounting shared by prompt producers and meter readers: versioned report shapes,
 * validation, history identity, and estimates of fixed cost and displaced turns. Readers must use
 * `parseContextReport` for stored data; unknown or malformed reports yield null. History identity
 * uses `shared/eligibleHistory.ts`, so the digest and the send's history selection share a cutoff.
 */

/** Re-exports the history selection shared by prompt assembly and digests. */
export { eligibleHistory };

/**
 * How one request spent the model's context: written by the server's `assemblePrompt` into
 * `MessageGenerationInfo.context`, read by the tab's context meter. Counts are the ones assembly
 * already made (the server tokenizer's estimates); attribution is exact only when every entry could
 * be traced, and the signed `adjustment` carries the rest.
 */

export type ContextSectionKind =
    | "main"
    | "globalNote"
    | "jailbreak"
    | "cot"
    | "plain"
    | "chatML"
    | "persona"
    | "description"
    | "authornote"
    | "lorebook"
    | "postEverything"
    | "memory"
    | "examples"
    | "triggers"
    | "history";

/** What the meter counts as a turn: kept user messages, or every kept message. */
export type ContextMeterTurnUnit = "user" | "message";

/** A lore entry the budget pass dropped, by its display name. */
export type ContextLoreRejected = { name: string; tokens: number };

/** How many rejected lore entries a report names, and the code points kept of each name. */
export const CONTEXT_LORE_REJECTED = { entries: 8, nameLength: 80 } as const;

/**
 * Why a send built the `lorebook` card anew instead of sending the one it kept (`lore.cache.reason`):
 * - `initial`: no card was kept for the chat.
 * - `expired`: the provider's cache was assumed gone by then.
 * - `entryChanged`: a kept entry was edited or removed, or rendered other text.
 * - `prefixChanged`: the prompt in front of the card differed from the last send's.
 * - `memoryRebuilt`: the memory in front of the history was rebuilt on this send.
 * - `overBudget`: the kept and the active entries together exceeded the lore budget.
 */
export const CONTEXT_LORE_CACHE_REASONS = [
    "initial",
    "expired",
    "entryChanged",
    "prefixChanged",
    "memoryRebuilt",
    "overBudget",
] as const;
export type ContextLoreCacheReason = (typeof CONTEXT_LORE_CACHE_REASONS)[number];

/** The rejected entries a report keeps: the first ones, each name shortened with an ellipsis. */
export function reportedLoreRejections(rejected: readonly ContextLoreRejected[]): ContextLoreRejected[] {
    return rejected.slice(0, CONTEXT_LORE_REJECTED.entries).map(({ name, tokens }) => {
        const points = Array.from(name);
        const short =
            points.length > CONTEXT_LORE_REJECTED.nameLength
                ? points.slice(0, CONTEXT_LORE_REJECTED.nameLength - 1).join("") + "…"
                : name;
        return { name: short, tokens };
    });
}

/**
 * What a send that stopped over the lore budget tells its tab: the budget pass's result as a context
 * report's `lore` holds it, without the actives (a stopped activation returns none). `rejected` is
 * the first rejected entries (`reportedLoreRejections`), so `rejectedCount` can exceed its length.
 * It travels on the `error` terminal coded `loreOverBudget`; readers go through `parseLoreBudgetStop`.
 */
export type LoreBudgetStop = {
    /** The budget pass total, before @@inject_lore edits. */
    budgetUsed: number;
    budget: number;
    rejectedCount: number;
    rejectedTokens: number;
    rejected: readonly ContextLoreRejected[];
};

/** One queued trim cost, including whether dropping it displaces a user message. */
export type ContextTrimEntry = { tokens: number; kind: "example" | "marker" | "message"; user: boolean };

/** Why a send left a memory candidate out, worst first. */
export const CONTEXT_MEMORY_EXCLUSIONS = ["stale", "never", "on-hold", "budget", "not-relevant"] as const;

/** A memory candidate a send left out, and why. */
export type ContextMemoryExcluded = {
    id: string;
    kind: MemoryManifestItemKind;
    lane: MemoryManifestLane;
    reason: (typeof CONTEXT_MEMORY_EXCLUSIONS)[number];
    /** Why a `stale` candidate is stale; absent in reports written before a send said so. */
    staleReason?: MemoryStaleReason;
};

/** How many left-out memory candidates a report names; a chat's every event can be one on every reply. */
export const CONTEXT_MEMORY_EXCLUDED = 32;

/** The left-out candidates a report keeps: the first ones, worst reason first, ties in the given order. */
export function reportedMemoryExclusions(excluded: readonly ContextMemoryExcluded[]): ContextMemoryExcluded[] {
    const rank = ({ reason }: ContextMemoryExcluded) => CONTEXT_MEMORY_EXCLUSIONS.indexOf(reason);
    return excluded.toSorted((a, b) => rank(a) - rank(b)).slice(0, CONTEXT_MEMORY_EXCLUDED);
}

/** What a lane may spend and what it spent; title-only flow reports the largest safe integer as its target. */
export type ContextMemoryLane = { lane: MemoryManifestLane; target: number; spent: number };

/** A thread whose reminder was due, with the recorded reply count since its last anchor. */
export type ContextMemoryQuietThread = { id: string; turns: number };

/** The writer as a send saw it. */
export const CONTEXT_MEMORY_WRITER_STATES = ["recorded", "pending", "failed", "paused", "notAutomatic"] as const;
/** The observed memory writer state and optional reason code at send time. */
export type ContextMemoryWriter = { state: (typeof CONTEXT_MEMORY_WRITER_STATES)[number]; reason?: string };

/** One step of a send's memory ledger: `reason` is a code, so a step that did nothing still says why. */
export const CONTEXT_MEMORY_STAGES = ["window", "lanes", "gap", "card", "writer"] as const;
/** One named memory-ledger stage and its reason code. */
export type ContextMemoryStage = { stage: (typeof CONTEXT_MEMORY_STAGES)[number]; reason: string };

/** How Structured Memory placed long-term memory in a single send's prompt. */
export const CONTEXT_MEMORY_PLACEMENT_ACTIONS = ["initial", "reused", "rebuilt", "none", "unsplit", "unknown"] as const;
export type ContextMemoryPlacementAction = (typeof CONTEXT_MEMORY_PLACEMENT_ACTIONS)[number];

/** Why Structured Memory rebuilt its long-term prefix on a send (`memory.placement.reason`). */
export const CONTEXT_MEMORY_PLACEMENT_REASONS = [
    "longTerm_changed",
    "longTerm_flush",
    "flow_high_water",
    "budget_pressure",
    "ttl_expired",
    "forced",
] as const;
export type ContextMemoryPlacementReason = (typeof CONTEXT_MEMORY_PLACEMENT_REASONS)[number];

/** Per-send Structured Memory placement summary persisted in `ContextReport.memory.placement`. */
export type ContextMemoryPlacement = {
    action: ContextMemoryPlacementAction;
    /** Present when `action === "rebuilt"`. */
    reason?: ContextMemoryPlacementReason;
    /** True when `action === "reused"` and newly settled long-term candidates survived in the dynamic slot. */
    staged?: boolean;
    /** Whether mid-term memory content survived in the dynamic slot (`false` when none was sent). */
    midTermIncluded?: boolean;
};

/**
 * What a send did with the `dynamic` card's section (`server/src/prompt/dynamicSection.ts`):
 * - `compose`: a first snapshot;
 * - `reuse`: the last send's section as it was;
 * - `append`: that section and one more update;
 * - `rebuild`: compaction, a new snapshot of what is current.
 */
export const CONTEXT_DYNAMIC_ACTIONS = ["compose", "reuse", "append", "rebuild"] as const;

/** How a person asked to compact the `dynamic` card's section: at once, or at the cache's assumed end. */
export const CONTEXT_DYNAMIC_REQUESTS = ["now", "expiry"] as const;

/** Who owns an item of the `dynamic` card's section: Structured Memory or the lorebook. */
export const CONTEXT_DYNAMIC_OWNERS = ["memory", "lore"] as const;
export type ContextDynamicOwner = (typeof CONTEXT_DYNAMIC_OWNERS)[number];

/** An item of the section by its owner and its place among that owner's items, in order of first appearance. */
export type ContextDynamicItemRef = { owner: ContextDynamicOwner; item: number };

/**
 * The `dynamic` card's section as a send transmitted it. The counts are of its texts alone, without message
 * overhead. The fields after `before` came later, so an older report lacks them; each is the send's own value,
 * so a later settings change never rewrites what a stored report says. No item's name or text is kept.
 */
export type ContextDynamicSection = DynamicSectionUsage & {
    action: (typeof CONTEXT_DYNAMIC_ACTIONS)[number];
    /** Why a new snapshot was made; present for `compose` and `rebuild`. */
    reason?: DynamicRebuildReason;
    /** Everything of the compaction policy that was reached, when the policy decided. */
    reached?: readonly DynamicCompactionReason[];
    /**
     * With `reason: "compact"`: the person's compaction this send carried out, one made between sends (`now`)
     * or scheduled for the first send after the assumed cache lifetime (`expiry`). Absent for a request the
     * report cannot tell apart, or in an older report.
     */
    requested?: (typeof CONTEXT_DYNAMIC_REQUESTS)[number];
    /** With `rebuild`: the last successful send's section, which this one replaces. */
    before?: DynamicSectionUsage;
    /** The lorebook's part of `baseTokens + patchTokens`; the rest is Structured Memory's. */
    loreTokens?: number;
    /**
     * Part of `loreTokens`: the latest text of each lore entry the section keeps while it is off on this send,
     * without its name.
     */
    offLoreTokens?: number;
    /**
     * The items that changed `itemChanges` times, in the order they first appeared in the section; empty without
     * one. Each is named by its owner and its place among that owner's items (`item`, from 1), never by its name.
     */
    changedMost?: readonly ContextDynamicItemRef[];
    /** The compaction policy the send judged the section by, `null` for a limit that was off. */
    policy?: DynamicCompactionPolicy;
    /** The main connection's assumed cache lifetime on this send (ms); 0: time never counts. */
    cacheTtlMs?: number;
    /** When the send's reply request started (ms), which a commit of the section records. */
    sentAt?: number;
};

/** Versioned context accounting stored with a generation; validate stored values with `parseContextReport`. */
export type ContextReport = {
    v: 1;
    /** Effective context size and the response reservation the request used. */
    maxContext: number;
    maxResponse: number;
    /** Final counted input (= generationInfo.inputTokens). */
    input: number;
    /** Estimated tokens of the offered tool schemas, separate from the counted messages. */
    toolSchemas?: number;
    /**
     * Estimated tokens of the messages Request Interception inserts into the reply request, separate
     * from the counted messages. Present only when positive.
     */
    interceptions?: number;
    /**
     * One row per kind, in first-counted order; kinds that counted nothing are left out. Kinds are counted
     * where assembly already counts (`addSection` in `server/src/prompt/assemble.ts`), except three its
     * `buildContextReport` adds: memory as the traced memory entries in the final prompt, by their
     * recheck counts, and history and examples as their kept sources were counted when pushed.
     */
    sections: readonly { kind: ContextSectionKind; tokens: number }[];
    /** input − sum(sections); signed. It carries whatever the sections do not attribute. */
    adjustment: number;
    /**
     * False when editRequest changed the list or a removal or merge could not be traced: a recheck
     * removal of an entry without a whole source, or a memory entry that was rewritten, merged with
     * history, or untraced.
     */
    attributionExact: boolean;
    history: {
        /**
         * Eligible stored messages (not disabled, from the last allBefore); the greeting counts as one.
         * One left blank by its scripts, with no media, has nothing to send and is not counted.
         */
        total: number;
        /**
         * Of those, the ones whose source is in the final prompt. A history-side entry keeps its source
         * by identity across `systemizeChat`, `pushPrompts` merges, and the copies a memory algorithm
         * returns (matched by message id, then by signature); memory entries never take a history source.
         */
        kept: number;
        totalUser: number;
        keptUser: number;
        /**
         * Tokens of eligible messages not in the final prompt, as counted when assembled: trimmed,
         * summarized away, removed by the recheck or editRequest, or outside every chat range.
         */
        droppedTokens: number;
    };
    /**
     * No-memory trim ledger, when non-blank queued messages survive formatting, for the displacement estimate:
     * present only when no memory step ran (`contextTrim` in `server/src/prompt/assemble.ts`).
     */
    trim?: {
        /** maxContext − currentTokens after trimming, plus leading blanks, minus tool schema and Request Interception tokens. */
        headroom: number;
        /**
         * The non-blank entries the next send's trim loop would drop first, in order, at most 8:
         * examples, the new-chat marker, then messages (the greeting is a message). Each is the count
         * the loop subtracts for it plus any blank history immediately following it, including after
         * the eighth entry, with all per-message overhead included. Blank entries free tokens without
         * displacing a message, so those before the first entry instead increase headroom.
         */
        queue: readonly ContextTrimEntry[];
        /** On a continue: the continued message's count already in the ledger (overhead included). */
        replyPrefix?: { messageId: string; tokens: number };
        /** The per-message overhead each new message adds. */
        perMessage: number;
    };
    memory?: {
        kind: "hypaV3" | "hypaV2" | "supa" | "hanurai" | "structuredMemory";
        /** The memory entries as sent (inner format and wrappers included); 0 when none was sent. */
        tokens: number;
        /**
         * Structured Memory: the tokens of the card part sent in the prompt template's `dynamic` slot,
         * as the final recheck counted it; a part of `tokens`. 0 when the send placed no such part (the
         * prompt template has no `dynamic` card, or the part was empty). Absent in reports written
         * before the field, and when the part was placed but no traced volatile memory entry is in the
         * final prompt (an `editRequest` hook rewrote or removed it).
         */
        dynamic?: number;
        /**
         * HypaV3's or Structured Memory's budget as the step applied it (`resolveHypaV3Budget`): in ratio
         * mode `floor(maxContext × memoryTokensRatio)`, in token mode the preset's amount reduced to fit.
         */
        budget?: number;
        /**
         * In token mode: each amount of the preset the step reduced to fit the max context
         * (`resolveHypaV3Budget`), with its configured and applied value, in the order memory,
         * headroom, extra; absent when none was reduced.
         */
        budgetReduced?: readonly HypaV3BudgetReduction[];
        /**
         * "gap": uncovered history left out, or covered history with an empty card; "unknown": cannot tell.
         * Always "unknown" for memory other than HypaV3 and Structured Memory. HypaV3 starts at "gap" for
         * history trimmed without a summary, else "unknown" when the stored summaries run ahead of the
         * history, else "covered"; Structured Memory starts as `selectMemory`
         * (`server/src/prompt/memory/structured/step.ts`) sets it. Raw history the prompt lost afterwards
         * demotes only "covered" (to "unknown"), except Structured Memory's final recheck loss of
         * non-blank history makes it "gap". For those two, memory sent with no traced memory-only
         * entry in the final prompt, an untraced memory entry there, or a manifest item none of whose tag
         * holders is in it forces "unknown".
         */
        coverage: "covered" | "gap" | "unknown";
        /**
         * HypaV3: how many of the history messages left out a stored summary covers (at most
         * `history.total − history.kept`); absent when the memory card did not reach the prompt.
         */
        summarized?: number;
        /**
         * HypaV3: how many of the history messages kept raw a stored summary covers that the prompt
         * defers until it reaches the context (at most `history.kept`); absent when there are none.
         */
        prepared?: number;
        /** HypaV3: what the next send's count holds for the memory card (the full budget once there are summaries). */
        reserved?: number;
        /**
         * HypaV3: the fewest tokens the history can grow by before the next send summarizes (0: it
         * does already), in the summarizer's own count: history trimmed without a summary stays in,
         * and what formatting adds after the memory step is not counted.
         */
        summarizeIn?: number;
        /**
         * HypaV3 with background summaries: the same for asking one, with the first summary window
         * as it is now; absent when no window has a message to summarize yet.
         */
        lookaheadIn?: number;
        /**
         * Structured Memory: every record the send included; `verified` says an entry that held its tag is
         * in the final prompt. The memory budget bounds the list, so a reader caps nothing.
         */
        items?: readonly MemoryManifestItem[];
        /** Structured Memory: the events lane's decision at ranking, before later embedding passes. */
        eventsStatus?: MemoryEventsStatus;
        /** Structured Memory: the candidates left out that a report keeps (`reportedMemoryExclusions`). */
        excluded?: readonly ContextMemoryExcluded[];
        /** Structured Memory: how many candidates were left out, those not in `excluded` included. */
        excludedTotal?: number;
        /**
         * Structured Memory threads whose reminders were due at the send, most quiet turns first.
         * The list holds at most `STRUCTURED_MEMORY_LIMITS.reportedQuietThreads` rows.
         */
        quietThreads?: readonly ContextMemoryQuietThread[];
        /** All Structured Memory threads whose reminders were due, including those beyond the list limit. */
        quietTotal?: number;
        /** Structured Memory: each lane's target and spend. */
        lanes?: readonly ContextMemoryLane[];
        /**
         * Structured Memory: the tokens of history the selection's trim dropped plus non-blank history
         * the final recheck dropped, 0 with none; absent in reports written before a send kept it. The
         * health badge's gap state reads it against the preset's `gapConfirmTokens`.
         */
        gapTokens?: number;
        /**
         * Structured Memory: the newest reply the send's writer ceiling confirms (`confirmedThrough`);
         * absent when none is.
         */
        confirmedThrough?: string;
        /** Structured Memory: the writer's state at the send. */
        writer?: ContextMemoryWriter;
        /** Structured Memory: the send's memory ledger, in stage order. */
        stages?: readonly ContextMemoryStage[];
        /** Structured Memory: how long-term and mid-term memory were placed in the final prompt. */
        placement?: ContextMemoryPlacement;
    };
    lore: {
        /** The budget pass total, before @@inject_lore edits; not the emitted lore tokens. */
        budgetUsed: number;
        budget: number;
        rejectedCount: number;
        rejectedTokens: number;
        /**
         * The first rejected entries in the budget pass's order (`reportedLoreRejections`); absent in
         * reports written before entries were named.
         */
        rejected?: readonly ContextLoreRejected[];
        /** Returned actives (injectors excluded). */
        active: number;
        /**
         * How the card-bound entries were placed to keep the prompt before the chat history unchanged
         * (`PromptSettings.loreCacheMode`); present only on a send where the setting took effect.
         */
        cache?: {
            /** The setting's value that took effect. */
            mode: "split" | "snapshot";
            /** Tokens of the entries sent in the `lorebook` card, as counted before history trimming. */
            card: number;
            /** The part of `card` taken by entries that are not active on this send; 0 for `"split"`. */
            retained: number;
            /**
             * Tokens of what is sent apart from the card (at the template's `dynamic` card) for the other
             * card-bound entries, wrappers included; 0 when nothing was. With a `dynamicSection` this is
             * the lorebook's share of it, entries it keeps while they are off and earlier versions
             * included. Counted at placement, so it does not follow later `editRequest` hook edits.
             */
            tail: number;
            /** Why the card was built anew on this send; absent when it was not (`"split"` never sets it). */
            reason?: ContextLoreCacheReason;
        };
    };
    /**
     * The `dynamic` card's section. Absent when the send had none: the template has no such card, nothing
     * went there, or the memory card's own text did.
     */
    dynamicSection?: ContextDynamicSection;
    /** tokenizerIdentityKey of the job scope (pluginTokenizer "none"). */
    tokenScope: string;
    /**
     * historyDigest() of the chat's messages as assembled; on a continue, without the continued
     * message (the tab compares it with the messages before the last reply).
     */
    historyDigest: string;
};

/** The values of `ContextReport.lore.cache.mode`. */
const LORE_CACHE_MODES: readonly NonNullable<ContextReport["lore"]["cache"]>["mode"][] = ["split", "snapshot"];

const SECTION_KINDS: readonly ContextSectionKind[] = [
    "main",
    "globalNote",
    "jailbreak",
    "cot",
    "plain",
    "chatML",
    "persona",
    "description",
    "authornote",
    "lorebook",
    "postEverything",
    "memory",
    "examples",
    "triggers",
    "history",
];
const TRIM_KINDS: readonly ContextTrimEntry["kind"][] = ["example", "marker", "message"];
const MEMORY_KINDS: readonly NonNullable<ContextReport["memory"]>["kind"][] = [
    "hypaV3",
    "hypaV2",
    "supa",
    "hanurai",
    "structuredMemory",
];
const COVERAGES: readonly NonNullable<ContextReport["memory"]>["coverage"][] = ["covered", "gap", "unknown"];
const BUDGET_FIELDS: readonly HypaV3BudgetReduction["field"][] = ["memory", "headroom", "extra"];

type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isCount = (value: unknown): value is number => isNumber(value) && value >= 0;
const counts = (record: Fields, keys: readonly string[]) => keys.every((key) => isCount(record[key]));
const oneOf = <T>(values: readonly T[], value: unknown): value is T => values.includes(value as T);

/**
 * The report in `value`, or null when its shape or any number is wrong (old or imported data): a wrong
 * shape, a count that is not finite or is negative, a section kind listed twice, or a sparse array. A
 * stored report may lack `lore.rejected` and `lore.cache`; readers go through this.
 */
export function parseContextReport(value: unknown): ContextReport | null {
    if (!isRecord(value) || value.v !== 1) {
        return null;
    }
    if (!counts(value, ["maxContext", "maxResponse", "input"]) || !isNumber(value.adjustment)) {
        return null;
    }
    if (value.toolSchemas !== undefined && !isCount(value.toolSchemas)) {
        return null;
    }
    if (value.interceptions !== undefined && !isCount(value.interceptions)) {
        return null;
    }
    if (typeof value.attributionExact !== "boolean" || typeof value.tokenScope !== "string") {
        return null;
    }
    if (typeof value.historyDigest !== "string") {
        return null;
    }
    const sections = value.sections;
    if (!Array.isArray(sections)) {
        return null;
    }
    const kinds = new Set<ContextSectionKind>();
    for (let i = 0; i < sections.length; i++) {
        const row: unknown = sections[i];
        if (
            !Object.hasOwn(sections, i) ||
            !isRecord(row) ||
            !oneOf(SECTION_KINDS, row.kind) ||
            !isCount(row.tokens) ||
            kinds.has(row.kind)
        ) {
            return null;
        }
        kinds.add(row.kind);
    }
    const history = value.history;
    if (!isRecord(history) || !counts(history, ["total", "kept", "totalUser", "keptUser", "droppedTokens"])) {
        return null;
    }
    const lore = value.lore;
    if (!isRecord(lore) || !counts(lore, ["budgetUsed", "budget", "rejectedCount", "rejectedTokens", "active"])) {
        return null;
    }
    if (lore.rejected !== undefined && !isLoreRejected(lore.rejected)) {
        return null;
    }
    if (lore.cache !== undefined) {
        const cache = lore.cache;
        if (
            !isRecord(cache) ||
            !oneOf(LORE_CACHE_MODES, cache.mode) ||
            !counts(cache, ["card", "retained", "tail"]) ||
            (cache.reason !== undefined && !oneOf(CONTEXT_LORE_CACHE_REASONS, cache.reason))
        ) {
            return null;
        }
    }
    if (value.dynamicSection !== undefined && !isDynamicSection(value.dynamicSection)) {
        return null;
    }
    if (value.trim !== undefined) {
        const trim = value.trim;
        if (!isRecord(trim) || !counts(trim, ["headroom", "perMessage"]) || !Array.isArray(trim.queue)) {
            return null;
        }
        if (trim.queue.length > 8) {
            return null;
        }
        for (let i = 0; i < trim.queue.length; i++) {
            const entry: unknown = trim.queue[i];
            if (
                !Object.hasOwn(trim.queue, i) ||
                !isRecord(entry) ||
                !isCount(entry.tokens) ||
                !oneOf(TRIM_KINDS, entry.kind) ||
                typeof entry.user !== "boolean"
            ) {
                return null;
            }
        }
        const prefix = trim.replyPrefix;
        if (
            prefix !== undefined &&
            !(isRecord(prefix) && typeof prefix.messageId === "string" && isCount(prefix.tokens))
        ) {
            return null;
        }
    }
    if (value.memory !== undefined) {
        const memory = value.memory;
        if (
            !isRecord(memory) ||
            !oneOf(MEMORY_KINDS, memory.kind) ||
            !isCount(memory.tokens) ||
            (memory.dynamic !== undefined && !isCount(memory.dynamic)) ||
            !oneOf(COVERAGES, memory.coverage) ||
            (memory.budget !== undefined && !isCount(memory.budget)) ||
            (memory.budgetReduced !== undefined && !isBudgetReduced(memory.budgetReduced)) ||
            (memory.summarized !== undefined &&
                (!isCount(memory.summarized) ||
                    !Number.isInteger(memory.summarized) ||
                    memory.summarized > (history.total as number) - (history.kept as number))) ||
            (memory.prepared !== undefined &&
                (!isCount(memory.prepared) ||
                    !Number.isInteger(memory.prepared) ||
                    memory.prepared > (history.kept as number))) ||
            (memory.reserved !== undefined && !isCount(memory.reserved)) ||
            (memory.summarizeIn !== undefined && !isCount(memory.summarizeIn)) ||
            (memory.lookaheadIn !== undefined && !isCount(memory.lookaheadIn)) ||
            (memory.items !== undefined && !isMemoryItems(memory.items)) ||
            (memory.eventsStatus !== undefined && !oneOf(MEMORY_EVENTS_STATUSES, memory.eventsStatus)) ||
            (memory.excluded !== undefined && !isMemoryExcluded(memory.excluded)) ||
            (memory.excludedTotal !== undefined && !isCount(memory.excludedTotal)) ||
            (memory.quietThreads !== undefined && !isMemoryQuietThreads(memory.quietThreads)) ||
            (memory.quietTotal !== undefined &&
                (!isCount(memory.quietTotal) ||
                    !Number.isInteger(memory.quietTotal) ||
                    (Array.isArray(memory.quietThreads) && memory.quietTotal < memory.quietThreads.length))) ||
            (memory.lanes !== undefined && !isMemoryLanes(memory.lanes)) ||
            (memory.gapTokens !== undefined && !isCount(memory.gapTokens)) ||
            (memory.confirmedThrough !== undefined && typeof memory.confirmedThrough !== "string") ||
            (memory.writer !== undefined && !isMemoryWriter(memory.writer)) ||
            (memory.stages !== undefined && !isMemoryStages(memory.stages)) ||
            (memory.placement !== undefined && !isMemoryPlacement(memory.placement))
        ) {
            return null;
        }
    }
    return value as ContextReport;
}

/**
 * A list of rejected lore entries as `reportedLoreRejections` leaves it: at most
 * `CONTEXT_LORE_REJECTED.entries` rows with every slot set, each a name within the length cap and a count.
 */
function isLoreRejected(value: unknown): value is ContextLoreRejected[] {
    if (!Array.isArray(value) || value.length > CONTEXT_LORE_REJECTED.entries) {
        return false;
    }
    for (let i = 0; i < value.length; i++) {
        const entry: unknown = value[i];
        if (
            !Object.hasOwn(value, i) ||
            !isRecord(entry) ||
            typeof entry.name !== "string" ||
            Array.from(entry.name).length > CONTEXT_LORE_REJECTED.nameLength ||
            !isCount(entry.tokens)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * The lore budget stop in `value` as a copy holding only its own fields (each entry its name and
 * tokens), or null when the shape or any number is wrong: a count that is not finite or is negative,
 * or a `rejected` list that a context report's `lore.rejected` would refuse, or that is missing.
 */
export function parseLoreBudgetStop(value: unknown): LoreBudgetStop | null {
    if (!isRecord(value) || !counts(value, ["budgetUsed", "budget", "rejectedCount", "rejectedTokens"])) {
        return null;
    }
    const rejected = value.rejected;
    if (!isLoreRejected(rejected)) {
        return null;
    }
    return {
        budgetUsed: value.budgetUsed as number,
        budget: value.budget as number,
        rejectedCount: value.rejectedCount as number,
        rejectedTokens: value.rejectedTokens as number,
        rejected: rejected.map(({ name, tokens }) => ({ name, tokens })),
    };
}

const DYNAMIC_USAGE_FIELDS = [
    "patches",
    "itemChanges",
    "baseTokens",
    "patchTokens",
    "staleTokens",
] as const satisfies readonly (keyof DynamicSectionUsage)[];

/**
 * What one send placed at its template's `dynamic` card, read from its report alone: the context meter and the
 * prompt inspector both show these, so the two always agree for the same request.
 */
export type DynamicSlotFigures = {
    /** Message tokens of the lorebook's part (`lore.cache.tail`), entries it keeps while off included. */
    lore: number;
    /**
     * Message tokens of Structured Memory's part with the current point (`memory.dynamic`); null when a
     * Structured Memory report does not say. Other memory kinds send nothing there.
     */
    memory: number | null;
    /** `lore + memory`, each counted once; null while `memory` is unknown. */
    total: number | null;
    /** The section's own accounting, counted in texts; absent without one or in a report older than it. */
    section?: ContextDynamicSection;
};

/** The figures of `report`'s `dynamic` card; null when nothing was sent there. */
export function dynamicSlotFigures(report: ContextReport): DynamicSlotFigures | null {
    const lore = report.lore.cache?.tail ?? 0;
    const memory = report.memory?.kind === "structuredMemory" ? (report.memory.dynamic ?? null) : 0;
    const section = report.dynamicSection;
    if (lore <= 0 && !(memory !== null && memory > 0) && !section) {
        return null;
    }
    return { lore, memory, total: memory === null ? null : lore + memory, ...(section ? { section } : {}) };
}

/** `dynamicSection.policy`: each limit a valid number or `null`, and the expiry switch. */
function isDynamicPolicy(value: unknown): value is DynamicCompactionPolicy {
    return (
        isRecord(value) &&
        DYNAMIC_COMPACTION_LIMITS.every(
            (limit) => value[limit] === null || isDynamicCompactionLimit(limit, value[limit]),
        ) &&
        typeof value.onCacheExpiry === "boolean"
    );
}

const optionalCount = (value: unknown) => value === undefined || isCount(value);

/**
 * `dynamicSection`: known action and reasons, and every count of the section and of the one it replaced. A
 * field an older report lacks may be absent; one that is there must be valid.
 */
function isDynamicSection(value: unknown): value is ContextDynamicSection {
    return (
        isRecord(value) &&
        optionalCount(value.loreTokens) &&
        optionalCount(value.offLoreTokens) &&
        optionalCount(value.cacheTtlMs) &&
        optionalCount(value.sentAt) &&
        (value.changedMost === undefined ||
            (Array.isArray(value.changedMost) &&
                value.changedMost.every(
                    (ref) =>
                        isRecord(ref) &&
                        oneOf(CONTEXT_DYNAMIC_OWNERS, ref.owner) &&
                        Number.isSafeInteger(ref.item) &&
                        (ref.item as number) >= 1,
                ))) &&
        (value.policy === undefined || isDynamicPolicy(value.policy)) &&
        oneOf(CONTEXT_DYNAMIC_ACTIONS, value.action) &&
        counts(value, DYNAMIC_USAGE_FIELDS) &&
        (value.action === "compose" || value.action === "rebuild"
            ? oneOf(DYNAMIC_REBUILD_REASONS, value.reason)
            : value.reason === undefined) &&
        (value.requested === undefined ||
            (value.reason === "compact" && oneOf(CONTEXT_DYNAMIC_REQUESTS, value.requested))) &&
        (value.reached === undefined ||
            (Array.isArray(value.reached) &&
                value.reached.every((reason) => reason === "expired" || oneOf(DYNAMIC_COMPACTION_LIMITS, reason)))) &&
        (value.before === undefined || (isRecord(value.before) && counts(value.before, DYNAMIC_USAGE_FIELDS)))
    );
}

/** `memory.budgetReduced`: a non-empty list of known fields, each at most once, with two counts. */
function isBudgetReduced(value: unknown): boolean {
    if (!Array.isArray(value) || value.length === 0) {
        return false;
    }
    const fields = new Set<HypaV3BudgetReduction["field"]>();
    for (let i = 0; i < value.length; i++) {
        const entry: unknown = value[i];
        if (
            !Object.hasOwn(value, i) ||
            !isRecord(entry) ||
            !oneOf(BUDGET_FIELDS, entry.field) ||
            fields.has(entry.field) ||
            !counts(entry, ["configured", "applied"])
        ) {
            return false;
        }
        fields.add(entry.field);
    }
    return true;
}

/** Whether `value` is a list with every slot set to a record that `row` accepts. */
function everyRow(value: unknown, row: (entry: Fields) => boolean): boolean {
    if (!Array.isArray(value)) {
        return false;
    }
    for (let i = 0; i < value.length; i++) {
        const entry: unknown = value[i];
        if (!Object.hasOwn(value, i) || !isRecord(entry) || !row(entry)) {
            return false;
        }
    }
    return true;
}

/** `memory.items`: any number of `MemoryManifestItem`s. */
function isMemoryItems(value: unknown): boolean {
    return everyRow(
        value,
        (item) =>
            typeof item.id === "string" &&
            oneOf(MEMORY_MANIFEST_ITEM_KINDS, item.kind) &&
            oneOf(MEMORY_MANIFEST_LANES, item.lane) &&
            typeof item.reason === "string" &&
            isCount(item.tokens) &&
            typeof item.verified === "boolean" &&
            (item.slots === undefined || isMemorySlots(item.slots)),
    );
}

/** Text-free character slots; retains legacy `"knowledge"` for stored reports while remaining forward-compatible. */
const STORED_CHARACTER_SECTION_SLOTS = [...CHARACTER_SECTION_SLOTS, "knowledge"] as const;
type StoredCharacterSectionSlot = (typeof STORED_CHARACTER_SECTION_SLOTS)[number];

function isMemorySlots(value: unknown): boolean {
    if (!isRecord(value) || !Array.isArray(value.included)) return false;
    const included = new Set<StoredCharacterSectionSlot>();
    for (let index = 0; index < value.included.length; index++) {
        const slot: unknown = value.included[index];
        if (
            !Object.hasOwn(value.included, index) ||
            !oneOf(STORED_CHARACTER_SECTION_SLOTS, slot) ||
            included.has(slot)
        ) {
            return false;
        }
        included.add(slot);
    }
    return (
        value.omitted === undefined ||
        (isRecord(value.omitted) &&
            Object.entries(value.omitted).every(
                ([slot, reason]) =>
                    oneOf(STORED_CHARACTER_SECTION_SLOTS, slot) &&
                    !included.has(slot) &&
                    oneOf(MEMORY_SLOT_OMISSION_REASONS, reason),
            ))
    );
}

/**
 * `memory.excluded`: at most `CONTEXT_MEMORY_EXCLUDED` rows, each with known kinds, a known reason, and
 * a known stale reason or none.
 */
function isMemoryExcluded(value: unknown): boolean {
    return (
        Array.isArray(value) &&
        value.length <= CONTEXT_MEMORY_EXCLUDED &&
        everyRow(
            value,
            (entry) =>
                typeof entry.id === "string" &&
                oneOf(MEMORY_MANIFEST_ITEM_KINDS, entry.kind) &&
                oneOf(MEMORY_MANIFEST_LANES, entry.lane) &&
                oneOf(CONTEXT_MEMORY_EXCLUSIONS, entry.reason) &&
                (entry.staleReason === undefined || oneOf(MEMORY_STALE_REASONS, entry.staleReason)),
        )
    );
}

/** `memory.quietThreads` holds at most `STRUCTURED_MEMORY_LIMITS.reportedQuietThreads` rows with distinct resource ids and positive integer turn counts. */
function isMemoryQuietThreads(value: unknown): boolean {
    if (!Array.isArray(value) || value.length > STRUCTURED_MEMORY_LIMITS.reportedQuietThreads) {
        return false;
    }
    const ids = new Set<string>();
    return everyRow(value, ({ id, turns }) => {
        if (!isValidResourceId(id) || ids.has(id) || !isCount(turns) || !Number.isInteger(turns) || turns < 1) {
            return false;
        }
        ids.add(id);
        return true;
    });
}

/** `memory.lanes`: each known lane at most once, with two counts. */
function isMemoryLanes(value: unknown): boolean {
    const lanes = new Set<unknown>();
    return everyRow(value, (row) => {
        if (!oneOf(MEMORY_MANIFEST_LANES, row.lane) || lanes.has(row.lane) || !counts(row, ["target", "spent"])) {
            return false;
        }
        lanes.add(row.lane);
        return true;
    });
}

/** `memory.writer`: a known state, with a reason code or none. */
function isMemoryWriter(value: unknown): boolean {
    return (
        isRecord(value) &&
        oneOf(CONTEXT_MEMORY_WRITER_STATES, value.state) &&
        (value.reason === undefined || typeof value.reason === "string")
    );
}

/** `memory.stages`: known stages, each with a reason code. */
function isMemoryStages(value: unknown): boolean {
    return everyRow(value, (row) => oneOf(CONTEXT_MEMORY_STAGES, row.stage) && typeof row.reason === "string");
}

/** `memory.placement`: per-send long-term and mid-term placement summary. */
function isMemoryPlacement(value: unknown): boolean {
    if (!isRecord(value) || !oneOf(CONTEXT_MEMORY_PLACEMENT_ACTIONS, value.action)) {
        return false;
    }
    if (value.action === "rebuilt") {
        if (!oneOf(CONTEXT_MEMORY_PLACEMENT_REASONS, value.reason)) {
            return false;
        }
    } else if (value.reason !== undefined) {
        return false;
    }
    if (value.staged !== undefined && (value.action !== "reused" || typeof value.staged !== "boolean")) {
        return false;
    }
    if (value.midTermIncluded !== undefined && typeof value.midTermIncluded !== "boolean") {
        return false;
    }
    return true;
}

type HistoryMessage = Pick<Message, "chatId" | "role" | "data" | "disabled">;

/**
 * A digest of the history a send of `messages` reads: the eligible messages' id, role, disabled
 * flag, and text, and whether an `allBefore` message cut it. The server and the tab compute it the
 * same way, so an edit, a deletion, or a changed disabled flag changes it. It and the assembly's history
 * both read `eligibleHistory`, so they agree on which messages count.
 */
export function historyDigest(messages: readonly HistoryMessage[]): string {
    return historyDigestPages([messages]);
}

/** Hashes the same JSON array [reset, ...rows] in chronological pages without retaining earlier rows. */
export function historyDigestPages(pages: Iterable<readonly HistoryMessage[]>): string {
    let hash = new TextHash().update("[false");
    for (const page of pages) {
        const { messages, reset } = eligibleHistory(page);
        if (reset) hash = new TextHash().update("[true");
        for (const message of messages) {
            hash.update(",").update(
                JSON.stringify([message.chatId ?? null, message.role, !!message.disabled, message.data]),
            );
        }
    }
    return hash.update("]").digest(36);
}

/** The kept and total turns in `unit`. */
export function turnCount(report: ContextReport, unit: ContextMeterTurnUnit): { kept: number; total: number } {
    return unit === "user"
        ? { kept: report.history.keptUser, total: report.history.totalUser }
        : { kept: report.history.kept, total: report.history.total };
}

/**
 * The share of the prompt budget (`maxContext − maxResponse`) the fixed sections take: every
 * section but history and memory, plus tool schemas and interceptions, `adjustment` left out. In
 * [0, 1]; 1 without a budget.
 */
export function fixedShare(report: ContextReport): number {
    const budget = report.maxContext - report.maxResponse;
    if (budget <= 0) {
        return 1;
    }
    let fixed = (report.toolSchemas ?? 0) + (report.interceptions ?? 0);
    for (const section of report.sections) {
        if (section.kind !== "history" && section.kind !== "memory") {
            fixed += section.tokens;
        }
    }
    return Math.min(1, Math.max(0, fixed / budget));
}

/**
 * What adding `added` tokens to the ledger would push out, as the trim loop drops entries: the
 * messages (and user messages) among the dropped queue entries. "beyondQueue" when the known queue
 * runs out first; "unavailable" without a reliable trim ledger (including when memory is on).
 */
export function displacement(
    report: ContextReport,
    added: number,
): { messages: number; userMessages: number } | "beyondQueue" | "unavailable" {
    const trim = report.trim;
    if (!trim) {
        return "unavailable";
    }
    let over = added - trim.headroom;
    let messages = 0;
    let userMessages = 0;
    for (const entry of trim.queue) {
        if (over <= 0) {
            break;
        }
        over -= entry.tokens;
        if (entry.kind === "message") {
            messages++;
            if (entry.user) {
                userMessages++;
            }
        }
    }
    return over > 0 ? "beyondQueue" : { messages, userMessages };
}
