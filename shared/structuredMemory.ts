import { withoutHiddenCalls } from "./cbs/comments.ts";
import type { Message } from "./database.ts";
import { truncateCheckpointText as clampText } from "./chatCheckpoints.ts";
import { type DynamicCompactionPolicy, resolveDynamicCompactionPolicy } from "./dynamicCompaction.ts";
import { eligibleHistory } from "./eligibleHistory.ts";
import { greetingIndex, greetingText } from "./greetings.ts";
import type { SerializableHypaV3Data, SerializableSummary } from "./memory.ts";
import { isValidResourceId, MAX_READ_RESPONSE_BYTES, MAX_RESOURCE_ID_LENGTH } from "./resources.ts";
import { textHash } from "./textHash.ts";
import { isPlainObject } from "./valueKinds.ts";

/**
 * Structured memory's records, kept per chat beside the chat's messages: events (what happened, one
 * per recorded window), pages (what is currently true of a character, place, or other subject),
 * threads (open promises and questions), and the writer's runs and receipts. The chat's messages stay
 * the evidence: records point at them through sources and copy no more of them than the bounded key
 * lines. A solo chat's initial greeting has its own optional citation, separate from message sources.
 *
 * The writer returns drafts (`MemoryAnalysisResult`); the fields only code decides, such as ids, grades,
 * and status, exist on the stored records alone, so a model's output can never set them.
 */

/** The value `Chat.memoryMode` stores for this algorithm. Persisted: never rename it. */
export const STRUCTURED_MEMORY_ALGORITHM = "structuredMemory" as const;

/** The per-chat routes (`server/src/routes/structuredMemory.ts`). */
export const STRUCTURED_MEMORY_PATH = "/api/memory/structured";

/**
 * The `writerRun` of an event adopted from a chat's HypaV3 summaries. It names no run: adoption calls no
 * model and writes no run row. Persisted: never rename it.
 */
export const ADOPTED_WRITER_RUN = "adopted-hypav3";

/**
 * How a chat's records are made again from its transcript: `rebuild` takes every confirmed turn and
 * replaces what the transcript can reproduce, keeping a person's work; `fresh` takes every confirmed turn
 * and replaces every record, a person's work and the trash included; `backfill` only the turns no event
 * cites and adds to the records. Persisted: never rename one.
 */
export const STRUCTURED_MEMORY_REBUILD_MODES = ["rebuild", "fresh", "backfill"] as const;
export type StructuredMemoryRebuildMode = (typeof STRUCTURED_MEMORY_REBUILD_MODES)[number];

/** What a page describes. A chat has exactly one `scene` page, rewritten rather than appended to. */
export const MEMORY_PAGE_TYPES = ["character", "location", "faction", "item", "concept", "scene", "note"] as const;
export type MemoryPageType = (typeof MEMORY_PAGE_TYPES)[number];

/** The page types a person can create by hand: every type but the scene, which code owns. */
export const MEMORY_CREATABLE_PAGE_TYPES = ["character", "location", "faction", "item", "concept", "note"] as const;
export type MemoryCreatablePageType = (typeof MEMORY_CREATABLE_PAGE_TYPES)[number];

/** When a page reaches the prompt: on every send, when retrieval picks it, or not at all. */
export const MEMORY_CONTEXT_MODES = ["always", "auto", "never"] as const;
export type MemoryContextMode = (typeof MEMORY_CONTEXT_MODES)[number];

/**
 * A committed event's standing. Work not done yet is not a status: a failed first recording commits no
 * event, and a failed re-record leaves the committed event in place until its replacement succeeds, so
 * "pending" lives on the run and the receipt.
 */
export const MEMORY_EVENT_STATUSES = ["active", "retracted", "stale"] as const;
export type MemoryEventStatus = (typeof MEMORY_EVENT_STATUSES)[number];

/** A thread's lifecycle; the writer names transitions by the thread's id. */
export const MEMORY_THREAD_STATES = ["open", "progress", "partial", "done", "cancelled", "paused"] as const;
export type MemoryThreadState = (typeof MEMORY_THREAD_STATES)[number];

/** How firmly a knowledge item is held: `believes` may be wrong in the story. */
export const MEMORY_KNOWLEDGE_STANCES = ["knows", "believes"] as const;
export type MemoryKnowledgeStance = (typeof MEMORY_KNOWLEDGE_STANCES)[number];

export const MEMORY_FACT_VISIBILITIES = ["common", "secret"] as const;
export type MemoryFactVisibility = (typeof MEMORY_FACT_VISIBILITIES)[number];
export type MemoryFactHolder = { pageId: string; stance: MemoryKnowledgeStance; sinceEventId?: string };

/** Why an event's sources no longer match the chat. */
export const MEMORY_STALE_REASONS = ["changed", "missing", "inserted", "moved"] as const;
export type MemoryStaleReason = (typeof MEMORY_STALE_REASONS)[number];

/**
 * What a page history entry records; code derives "important" highlighting from it, never a model score.
 * `edit`, `revert`, `merge`, and `split` are a person's: a `revert` is what undid a writer's change, and
 * its `before` is the text it took back. A `merge` entry stands on each heading a merge touched on the
 * target, and a `split` on each heading that left the old page, so no older entry of that heading can be
 * reverted over what was reshaped.
 */
export const MEMORY_HISTORY_CHANGE_KINDS = [
    "create",
    "change",
    "contradiction",
    "delete",
    "compact",
    "edit",
    "revert",
    "merge",
    "split",
] as const;
export type MemoryHistoryChangeKind = (typeof MEMORY_HISTORY_CHANGE_KINDS)[number];

/** What a page patch does to its section. */
export const MEMORY_PATCH_OPS = ["upsert", "delete", "delta"] as const;
export type MemoryPatchOp = (typeof MEMORY_PATCH_OPS)[number];

/** How a patch's new value stands to the old one: the story moved on, or the two cannot both be true. */
export const MEMORY_PATCH_CONFLICTS = ["change", "contradiction"] as const;
export type MemoryPatchConflict = (typeof MEMORY_PATCH_CONFLICTS)[number];

/** How a writer run ended; `pending` while it has not. */
export const MEMORY_RUN_RESULTS = ["pending", "recorded", "failed", "skipped"] as const;
export type MemoryRunResult = (typeof MEMORY_RUN_RESULTS)[number];

export const MEMORY_RUN_KINDS = ["record", "flush", "chapter", "threadReview", "compact"] as const;
export type MemoryRunKind = (typeof MEMORY_RUN_KINDS)[number];
export const MEMORY_RUN_TRIGGERS = ["auto", "manual", "rerecord", "gap", "rebuild", "fresh", "backfill"] as const;
export type MemoryRunTrigger = (typeof MEMORY_RUN_TRIGGERS)[number];
export const MEMORY_USAGE_STAGES = ["analysis", "patch", "compact", "chapter", "threadReview"] as const;
export type MemoryUsageStage = (typeof MEMORY_USAGE_STAGES)[number];
export const MEMORY_USAGE_STATUSES = ["ok", "failed", "reused", "deferred"] as const;
export type MemoryUsageStatus = (typeof MEMORY_USAGE_STATUSES)[number];
export const MEMORY_INPUT_BREAKDOWN_BUCKETS = [
    "system",
    "cast",
    "scene",
    "threads",
    "previous",
    "messages",
    "sections",
    "events",
    "facts",
] as const;
export type MemoryInputBreakdownBucket = (typeof MEMORY_INPUT_BREAKDOWN_BUCKETS)[number];
export type MemoryInputBreakdown = Partial<Record<MemoryInputBreakdownBucket, number>> & { estimated?: true };

export interface MemoryStageUsage {
    stage: MemoryUsageStage;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    model?: string;
    modelName?: string;
    status?: MemoryUsageStatus;
    inputBreakdown?: MemoryInputBreakdown;
}

export interface MemoryRunUsage {
    stages: MemoryStageUsage[];
}

export type MemoryRunSubject =
    | { kind: "flush"; events: number; pages: number; eventTitles?: string[] }
    | { kind: "chapter"; title?: string; events: number; remake?: true }
    | { kind: "threadReview"; threads: number; verdicts?: { done: number; cancelled: number; keep: number } }
    | { kind: "compact"; pageId: string; title: string; heading: string; fromChars: number; bodyChars?: number };

/**
 * The outcome of one turn's recording, stored with its message. `pending` is never stored: only a tab
 * can tell a turn the writer has not reached yet, from the chat's live task.
 */
export const MEMORY_RECEIPT_STATES = ["recorded", "pending", "failed", "skipped", "notAutomatic"] as const;
export type MemoryReceiptState = (typeof MEMORY_RECEIPT_STATES)[number];

/** The read path's lanes, one per way a send selects memory for the prompt. */
export const MEMORY_MANIFEST_LANES = ["required", "flow", "pages", "events", "evidence", "threads"] as const;
export type MemoryManifestLane = (typeof MEMORY_MANIFEST_LANES)[number];

/** The kinds of record a send can include. */
export const MEMORY_MANIFEST_ITEM_KINDS = ["page", "event", "thread", "evidence"] as const;
export type MemoryManifestItemKind = (typeof MEMORY_MANIFEST_ITEM_KINDS)[number];

/**
 * When the writer records: after every confirmed turn, every `cadenceTurns` confirmed turns, once the
 * uncovered raw history reaches a token threshold, or only when the user asks.
 */
export const STRUCTURED_MEMORY_CADENCES = ["everyTurn", "everyK", "tokens", "manual"] as const;
export type StructuredMemoryCadence = (typeof STRUCTURED_MEMORY_CADENCES)[number];

export const STRUCTURED_MEMORY_LANE_SPLITS = ["auto", "manual"] as const;
export type StructuredMemoryLaneSplit = (typeof STRUCTURED_MEMORY_LANE_SPLITS)[number];

/**
 * Each optional lane's default core target as a share of the applied memory maximum under `auto`; a preset's
 * `laneShares` stores its own as whole percents.
 */
export const STRUCTURED_MEMORY_LANE_SHARES = {
    flow: 0.25,
    pages: 0.45,
    events: 0.15,
    evidence: 0.1,
    threads: 0.05,
} as const satisfies StructuredMemorySettings["laneTargets"];

/**
 * Which recorded changes are highlighted: none, the kinds the preset lists, or every one. A change that
 * replaces a person's correction is highlighted in all three.
 */
export const STRUCTURED_MEMORY_HIGHLIGHT_MODES = ["none", "important", "all"] as const;
export type StructuredMemoryHighlightMode = (typeof STRUCTURED_MEMORY_HIGHLIGHT_MODES)[number];

/** The change kinds the `important` highlight mode can list; a `change` counts from a grade up. */
export const STRUCTURED_MEMORY_HIGHLIGHT_KINDS = [
    "create",
    "contradiction",
    "delete",
    "change",
] as const satisfies readonly MemoryHistoryChangeKind[];
export type StructuredMemoryHighlightKind = (typeof STRUCTURED_MEMORY_HIGHLIGHT_KINDS)[number];

/**
 * The eight character slots reported by retrieval. Prose sections use `identity` and `currentState`,
 * relationships have their own list, and entries address the five structured item slots. `currentState`
 * holds what the character is doing now; `condition` holds bodily state and tracked values that outlast
 * a scene; `abilities` holds distinct powers, skills, and innate capabilities.
 */
export const CHARACTER_SECTION_SLOTS = [
    "identity",
    "currentState",
    "condition",
    "abilities",
    "relationships",
    "goals",
    "inventory",
    "openContinuity",
] as const;
export type CharacterSectionSlot = (typeof CHARACTER_SECTION_SLOTS)[number];

export const CHARACTER_PROSE_SLOTS = ["identity", "currentState"] as const;
export const CHARACTER_ENTRY_SLOTS = ["condition", "abilities", "goals", "inventory", "openContinuity"] as const;

/** Durable character slots rendered in the `longTerm` stable prefix tier when split placement is enabled. */
export const CHARACTER_LONG_TERM_SLOTS = ["identity", "abilities"] as const satisfies readonly CharacterSectionSlot[];

/** Semi-stable character slots rendered in the `midTerm` stable prefix tier when split placement is enabled. */
export const CHARACTER_MID_TERM_SLOTS = [
    "relationships",
    "goals",
    "inventory",
    "openContinuity",
] as const satisfies readonly CharacterSectionSlot[];

/** Turn-volatile character slots rendered in the `dynamic` volatile tier when split placement is enabled. */
export const CHARACTER_DYNAMIC_SLOTS = ["currentState", "condition"] as const satisfies readonly CharacterSectionSlot[];

/** Standard prose and entry slots, free headings, and ownership for each page type. */
export const PAGE_SLOT_SCHEMAS = {
    character: {
        prose: CHARACTER_PROSE_SLOTS,
        entries: CHARACTER_ENTRY_SLOTS,
        hasRelationships: true,
        freeHeadings: false,
        sceneOwned: false,
    },
    scene: {
        prose: ["place", "time", "state"] as const,
        entries: [] as const,
        hasRelationships: false,
        freeHeadings: false,
        sceneOwned: true,
    },
    location: {
        prose: ["overview", "currentState"] as const,
        entries: ["features", "occupants"] as const,
        hasRelationships: false,
        freeHeadings: false,
        sceneOwned: false,
    },
    faction: {
        prose: ["overview", "currentState"] as const,
        entries: ["members", "goals"] as const,
        hasRelationships: false,
        freeHeadings: false,
        sceneOwned: false,
    },
    item: {
        prose: ["overview", "currentState"] as const,
        entries: ["properties", "holders"] as const,
        hasRelationships: false,
        freeHeadings: false,
        sceneOwned: false,
    },
    concept: {
        prose: ["overview", "rules"] as const,
        entries: ["examples"] as const,
        hasRelationships: false,
        freeHeadings: false,
        sceneOwned: false,
    },
    note: {
        prose: [] as const,
        entries: [] as const,
        hasRelationships: false,
        freeHeadings: true,
        sceneOwned: false,
    },
} as const satisfies Record<
    MemoryPageType,
    {
        readonly prose: readonly string[];
        readonly entries: readonly string[];
        readonly hasRelationships: boolean;
        readonly freeHeadings: boolean;
        readonly sceneOwned: boolean;
    }
>;

/** Entry slot names accepted by parsers before the owning page type is known. */
export const ALL_PAGE_ENTRY_SLOTS = [
    "condition",
    "abilities",
    "goals",
    "inventory",
    "openContinuity",
    "features",
    "occupants",
    "members",
    "properties",
    "holders",
    "examples",
] as const;

export function allowedProseSlots(type: MemoryPageType): readonly string[] {
    return PAGE_SLOT_SCHEMAS[type].prose;
}

export function allowedEntrySlots(type: MemoryPageType): readonly string[] {
    return PAGE_SLOT_SCHEMAS[type].entries;
}

export function isFreeHeadingPageType(type: MemoryPageType): boolean {
    return PAGE_SLOT_SCHEMAS[type].freeHeadings;
}

export function isPageProseSlot(type: MemoryPageType, heading: string): boolean {
    return (PAGE_SLOT_SCHEMAS[type].prose as readonly string[]).includes(heading);
}

export function isPageEntrySlot(type: MemoryPageType, slot: string): boolean {
    return (PAGE_SLOT_SCHEMAS[type].entries as readonly string[]).includes(slot);
}

/** Bounds for memory records, their display and the writer's prompt. Axes and grades are inclusive integers from 0. */
export const STRUCTURED_MEMORY_LIMITS = {
    keyLinesPerEvent: 5,
    stateChangesPerEvent: 8,
    knowledgePerEvent: 8,
    promptFacts: 40,
    factsPerChat: 256,
    /** Each list is checked against every eligible reply during window planning. */
    screeningPhrasesPerList: 64,
    screeningPhraseChars: 256,
    relationshipShiftsPerEvent: 8,
    /** Each of an event's thread lists: added, closed, and moved. */
    threadsPerEvent: 8,
    /** Page ids in one list: an event's participants, a thread's `who`, a knowledge item's `knowers`. */
    pageRefsPerItem: 16,
    pageCandidates: 8,
    pageCandidatesMin: 1,
    pageCandidatesMax: 16,
    writerTemperatureMax: 2,
    /** The default confidence for immediate page creation. */
    createConfidence: 0.75,
    heldAutoPromoteMax: 10,
    heldCandidates: 100,
    /** The confidence from which a contradiction supersedes; anything less keeps both values as disputed. */
    contradictionConfidence: 0.75,
    aliasesPerPage: 16,
    sectionsPerPage: 32,
    sectionBodyChars: 4000,
    entriesPerPage: 64,
    entryTextSoftChars: 150,
    entryTextHardChars: 400,
    entryTextWarningChars: 500,
    relationshipsPerPage: 64,
    relationshipStandingSoftChars: 150,
    relationshipStandingSoftMin: 40,
    relationshipStandingSoftMax: 1000,
    relationshipStandingHardMax: 4000,
    relationshipStandingWarningChars: 500,
    /** The newest events and messages a section's `provenance` and `sources` each keep. */
    sectionEvidence: 32,
    /** Patches one call may return. */
    patchesPerCall: 32,
    /** Page targets one event may keep for a pending patch. */
    pendingPatchTargets: 16,
    /** Distinct pages pending events may name before a flush. */
    pendingPatchPages: 16,
    rebuildRecentTurns: 30,
    rebuildRecentTurnsMin: 0,
    rebuildRecentTurnsMax: 200,
    rebuildOlderMaxTurns: 5,
    rebuildOlderMaxTurnsMin: 2,
    rebuildOlderMaxTurnsMax: 20,
    rebuildOlderMaxTokens: 6000,
    rebuildOlderMaxTokensMin: 500,
    rebuildOlderMaxTokensMax: 64000,
    /** The default rewrite limit of one scene field; longer stored fields keep their length. */
    sceneFieldChars: 600,
    /** Failed runs in a row after which automatic recording pauses until the user resumes it. */
    consecutiveFailures: 5,
    axisMax: 3,
    gradeMax: 9,
    /** The grade from which an event counts as important (`projectHypaV3Data`). */
    importantEventGrade: 6,
    /** Default maximum number of events in a Timeline group. */
    eventsPerGroup: 10,
    eventsPerGroupMin: 3,
    eventsPerGroupMax: 30,
    threadReminderTurns: 10,
    threadReminderTurnsMax: 200,
    /** The maximum number of due thread reminders listed in a send's context report. */
    reportedQuietThreads: 20,
    /** The number of recent events a thread review prompt lists. */
    threadReviewEvents: 20,
    /** The maximum length of a review's reason in UTF-16 code units. */
    threadReviewReasonChars: 200,
    /** Near-identical summaries: the character-bigram Jaccard index from which an event merges into the last one. */
    dedupeSimilarity: 0.8,
    eventTitleChars: 120,
    eventSummaryChars: 800,
    chapterSynopsisChars: 1200,
    chapterRecentEvents: 10,
    keyLineChars: 300,
    /** A fact, a state's values, or a relationship's note. */
    factChars: 300,
    threadTitleChars: 120,
    /** A short label: a speaker, a section heading, a relationship's direction, the story time. */
    labelChars: 120,
    /** The longest id a record can hold (`isValidResourceId`). */
    idChars: MAX_RESOURCE_ID_LENGTH,
    /** A failed run's stored error. */
    runErrorChars: 2000,
    /** The model's answer a failed run keeps when it could not read that answer. */
    runAnswerChars: 20000,
    /** Entries each page keeps, protecting recent changes to each target. */
    pageHistoryEntries: 80,
    /** Minimum newest entries protected per target when pruning history. */
    pageHistoryMinPerTarget: 2,
    /** Pages the writer's prompt lists. */
    promptPages: 40,
    /** A listed page's last state in the writer's prompt, and what it shows of each section. */
    promptPageStateChars: 200,
    promptSectionSummaryChars: 120,
    /** What the writer's prompt shows of a character's `identity`, so a stale lasting fact stays in view. */
    promptIdentitySummaryChars: 600,
    /** Section bodies the patch call shows, across its pages. */
    promptPatchChars: 12000,
    /** Open threads the writer's prompt lists, the newest ones. */
    promptThreads: 40,
    /** Messages before a window that the writer's prompt shows as context, and the text kept of each. */
    contextMessages: 3,
    contextMessageChars: 1000,
    /** What the writer's calls read of an owner's `structuredMemoryInstructions`. */
    ownerInstructionsChars: 2000,
} as const;

/** The automatic hard cap for a relationship's standing, with room above its soft target. */
export function defaultRelationshipStandingHardCap(softChars: number): number {
    return Math.min(
        STRUCTURED_MEMORY_LIMITS.relationshipStandingHardMax,
        Math.max(softChars + 50, Math.ceil((softChars * 1.35) / 10) * 10),
    );
}

/** A configured hard cap cannot fall below the soft target or exceed the storage limit. */
export function resolveRelationshipStandingHardCap(softChars: number, hardChars: number | null): number {
    if (hardChars === null) return defaultRelationshipStandingHardCap(softChars);
    return Math.min(STRUCTURED_MEMORY_LIMITS.relationshipStandingHardMax, Math.max(softChars, hardChars));
}

/** A scene rewrite may keep a long stored field's length, up to the editor's limit. */
export function memorySceneFieldLimit(currentLength: number): number {
    return Math.min(
        STRUCTURED_MEMORY_LIMITS.sectionBodyChars,
        Math.max(STRUCTURED_MEMORY_LIMITS.sceneFieldChars, currentLength),
    );
}

/**
 * How long a section may grow by default for its page type, in `body.length`, before a change gets
 * the writer's compaction call. These are starting values, with no setting. A scene field is rewritten
 * whole and never compacted; its health ceiling is the largest allowed rewrite.
 */
export const MEMORY_SECTION_BUDGETS = {
    character: 1600,
    location: 1200,
    faction: 1200,
    item: 800,
    concept: 1200,
    scene: memorySceneFieldLimit(STRUCTURED_MEMORY_LIMITS.sectionBodyChars),
    note: 1600,
} as const satisfies Record<MemoryPageType, number>;

/** Character `identity` matches the analysis prompt's preview width so its full text stays in view. */
export const MEMORY_CHARACTER_IDENTITY_BUDGET = STRUCTURED_MEMORY_LIMITS.promptIdentitySummaryChars;

/** The scene field's soft limit, character `identity` budget, or the page type's compaction budget. */
export function memorySectionBudget(type: MemoryPageType, currentLength = 0, heading?: string): number {
    if (type === "character" && heading === "identity") return MEMORY_CHARACTER_IDENTITY_BUDGET;
    return type === "scene" ? memorySceneFieldLimit(currentLength) : MEMORY_SECTION_BUDGETS[type];
}

/** Whether a section's body exceeds the budget for its page type and heading. */
export function memorySectionOverBudget(type: MemoryPageType, body: string, heading?: string): boolean {
    return body.length > memorySectionBudget(type, body.length, heading);
}

/** The length ceiling above which `memorySectionOverBudget` and health checks flag a prose section. */
export function memorySectionHealthBudget(type: MemoryPageType, heading?: string): number {
    return type === "character" && heading === "identity"
        ? MEMORY_CHARACTER_IDENTITY_BUDGET
        : MEMORY_SECTION_BUDGETS[type];
}

/** A message a record cites, as it was when the record was written. */
export interface MemoryAnchoredSource {
    messageId: string;
    /**
     * New hashes prefix `v3:` to the SHA-256 of the role, `memorySourceText(data)` and normalized speaker.
     * `memorySourceHashFields` also defines the inputs for older versions. All exclude `generationInfo`.
     */
    hash: string;
    /** The message's position in the chat. */
    index: number;
}

/**
 * A message cited by an adopted summary that was already gone: its anchor was never known, so nothing
 * can check it, and it forces its event `stale`.
 */
export interface MemoryUnanchoredSource {
    messageId: string;
    hash: null;
    index: null;
}

/** A source whose message disappears later stays anchored, keeping its original hash and index. */
export type MemorySource = MemoryAnchoredSource | MemoryUnanchoredSource;

/** The stored, unexpanded greeting an event or run read, separate from message sources. */
export interface MemoryGreetingSource {
    fmIndex: number;
    hash: string;
}

/** A stored greeting citation, or null for anything other than its exact shape. */
export function storedMemoryGreeting(stored: unknown): MemoryGreetingSource | null {
    if (
        !isPlainObject(stored) ||
        Object.keys(stored).length !== 2 ||
        typeof stored.fmIndex !== "number" ||
        !Number.isInteger(stored.fmIndex) ||
        stored.fmIndex < -1 ||
        typeof stored.hash !== "string"
    ) {
        return null;
    }
    return { fmIndex: stored.fmIndex, hash: stored.hash };
}

/** Whether a citation names the current greeting at its exact index. */
export function greetingCited(source: MemoryGreetingSource | null, current: MemoryGreetingSource | null): boolean {
    return source !== null && current !== null && source.fmIndex === current.fmIndex && source.hash === current.hash;
}

/** A historical citation still matches when the same normalized greeting text moves to another index. */
export function greetingTextMatches(
    source: MemoryGreetingSource | null,
    current: MemoryGreetingSource | null,
): boolean {
    return source !== null && current !== null && source.hash === current.hash;
}

/** The greeting that starts this solo chat's eligible history, using its effective stored index. */
export function memoryChatGreeting(
    owner:
        | { type?: "character" | "group"; firstMessage: string; alternateGreetings?: readonly string[] | null }
        | null
        | undefined,
    chat:
        | { fmIndex?: number; firstMessageDisabled?: boolean; message: readonly Pick<Message, "disabled">[] }
        | null
        | undefined,
): { fmIndex: number; text: string } | null {
    if (
        !owner ||
        owner.type === "group" ||
        !chat ||
        chat.firstMessageDisabled === true ||
        eligibleHistory(chat.message).reset
    ) {
        return null;
    }
    const text = greetingText(owner, chat.fmIndex);
    return typeof text !== "string" || withoutMarkup(text) === ""
        ? null
        : {
              fmIndex: greetingIndex(chat.fmIndex, owner.alternateGreetings?.length ?? 0),
              text,
          };
}

/** The version-3 greeting preimage over the text as the card holds it, shared by the server and tab digesters. */
export function memoryGreetingHashFields(text: string): string {
    return JSON.stringify(["greeting", withoutMarkup(text)]);
}

/** The model's scores for a record, each 0 to `STRUCTURED_MEMORY_LIMITS.axisMax`; code computes grades from them. */
export interface MemoryAxes {
    persistence: number;
    change: number;
    reach: number;
}

/** The user's marks on a record, re-applied after a re-record so it cannot lose them. */
export interface MemoryTrustFlags {
    pinned?: boolean;
    suppressed?: boolean;
    userCorrected?: boolean;
}

export interface MemoryFact extends MemoryTrustFlags {
    id: string;
    fact: string;
    visibility: MemoryFactVisibility;
    subjectPageId?: string;
    holders: MemoryFactHolder[];
    quote: string;
    axes?: MemoryAxes;
    grade?: number;
    provenance: string[];
    sources: MemorySource[];
    locked: boolean;
    updatedAt: number;
    unsupported?: boolean;
}

export function isAsymmetricMemoryFact(fact: {
    visibility: MemoryFactVisibility;
    suppressed?: boolean;
    believes?: boolean;
    holders?: readonly Pick<MemoryFactHolder, "stance">[];
}): boolean {
    if (fact.suppressed) return false;
    if (fact.visibility === "secret") return true;
    if (fact.believes) return true;
    return fact.holders?.some(({ stance }) => stance === "believes") ?? false;
}

/** One fact as the writer returns it; it carries no grade because code owns grades. */
export interface MemoryKnowledgeDraft {
    factId?: string;
    visibility?: MemoryFactVisibility;
    subjectPageId?: string;
    pageId: string;
    fact: string;
    stance: MemoryKnowledgeStance;
    /** Verbatim text of the window that supports the fact. */
    quote: string;
    /** Ids of the pages that know a secret; absent on common knowledge. */
    knowers?: string[];
    axes?: MemoryAxes;
}

/** A calendar date inside the story, as its messages state it; a date stated without a year has none. */
export type MemoryStoryDate = { year?: number; month: number; day: number };

const STORY_DATE_PATTERN = /^(?:(\d{4})([-/.]))?(\d{1,2})([-/.])(\d{1,2})$/;

const wholeUpTo = (value: unknown, max: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

const leapYear = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

const monthDays = (month: number, leap: boolean) =>
    month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

/**
 * Whether a stored value is a story date: a plain object with a whole `month` of 1 to 12, a whole `day`
 * that month has, and a whole `year` of 1 to 9999 or none. February has 29 days in a Gregorian leap year,
 * and with no year, since the day may fall in one. Any other field it holds is left alone.
 */
export function isStoryDate(value: unknown): value is MemoryStoryDate {
    if (!isPlainObject(value)) {
        return false;
    }
    const { year, month, day } = value;
    if (!wholeUpTo(month, 12) || !wholeUpTo(day, 31)) {
        return false;
    }
    let leap = true;
    if (year !== undefined) {
        if (!wholeUpTo(year, 9999)) {
            return false;
        }
        leap = leapYear(year);
    }
    return day <= monthDays(month, leap);
}

/**
 * The date a whole text states as `YYYY-MM-DD` or `MM-DD`: a four-digit year, one or two digits for the
 * month and the day, and `-`, `/`, or `.` between them, the same one on both sides of the month.
 * Undefined for any other text, a date inside prose included, and for a date `isStoryDate` refuses.
 */
export function parseStoryDate(text: string): MemoryStoryDate | undefined {
    const match = STORY_DATE_PATTERN.exec(text.trim());
    if (!match) {
        return undefined;
    }
    const [, year, yearSeparator, month, separator, day] = match;
    if (year !== undefined && yearSeparator !== separator) {
        return undefined;
    }
    const date = { ...(year !== undefined ? { year: Number(year) } : {}), month: Number(month), day: Number(day) };
    return isStoryDate(date) ? date : undefined;
}

/** A story date as `parseStoryDate` reads it: `2025-04-03`, or `10-15` with no year. */
export function formatStoryDate(date: MemoryStoryDate): string {
    const padded = (part: number, length: number) => String(part).padStart(length, "0");
    const monthDay = `${padded(date.month, 2)}-${padded(date.day, 2)}`;
    return date.year === undefined ? monthDay : `${padded(date.year, 4)}-${monthDay}`;
}

/** A stored story date as its calendar fields alone. Malformed dates read as absent. */
export function storedStoryDate(value: unknown): MemoryStoryDate | undefined {
    return isStoryDate(value)
        ? { ...(value.year === undefined ? {} : { year: value.year }), month: value.month, day: value.day }
        : undefined;
}

/** A display synopsis and the events it covers, in story order. */
export type MemoryChapter = {
    id: string;
    title: string;
    synopsis: string;
    events: { id: string; mark: string }[];
};

export function isMemoryChapter(value: unknown): value is MemoryChapter {
    if (
        !isPlainObject(value) ||
        !isValidResourceId(value.id) ||
        typeof value.title !== "string" ||
        value.title.length > STRUCTURED_MEMORY_LIMITS.eventTitleChars ||
        typeof value.synopsis !== "string" ||
        value.synopsis.length > STRUCTURED_MEMORY_LIMITS.chapterSynopsisChars ||
        !Array.isArray(value.events) ||
        value.events.length === 0
    ) {
        return false;
    }
    const ids = new Set<string>();
    for (const entry of value.events) {
        if (
            !isPlainObject(entry) ||
            !isValidResourceId(entry.id) ||
            typeof entry.mark !== "string" ||
            ids.has(entry.id)
        ) {
            return false;
        }
        ids.add(entry.id);
    }
    return true;
}

/** Detects changes to the stored fields a chapter summarizes. */
export function memoryChapterMark(title: unknown, summary: unknown, date: unknown): string {
    const day = storedStoryDate(date);
    return textHash(
        JSON.stringify([
            typeof title === "string" ? title : "",
            typeof summary === "string" ? summary : "",
            day ? formatStoryDate(day) : null,
        ]),
    );
}

/**
 * Groups events in the given story order. A new stated date starts a group, and undated events
 * continue the preceding group (or start a date-less one). Each run splits into the fewest parts
 * that fit `size`, sharing its events as evenly as possible, with the longer parts first.
 */
export function memoryEventGroups<E extends { id: string; date?: MemoryStoryDate }>(
    events: readonly E[],
    size: number,
) {
    if (!Number.isInteger(size) || size < 1) throw new RangeError("Group size must be a positive integer");
    const groups: { date: MemoryStoryDate | null; events: E[]; part: number; partCount: number }[] = [];
    let start = 0;
    while (start < events.length) {
        const date = events[start].date ?? null;
        const key = date && formatStoryDate(date);
        let end = start + 1;
        while (end < events.length) {
            const next = events[end].date;
            if (next && formatStoryDate(next) !== key) break;
            end++;
        }
        const count = end - start;
        const partCount = Math.ceil(count / size);
        const shorter = Math.floor(count / partCount);
        for (let part = 1; part <= partCount; part++) {
            const length = shorter + (part <= count % partCount ? 1 : 0);
            groups.push({ date, events: events.slice(start, start + length), part, partCount });
            start += length;
        }
    }
    return groups;
}

/** Whole date groups of loose events, oldest first. A short tail closes only against a chapter. */
export function memoryChapterUnits<E extends { id: string; date?: unknown; chaptered: boolean }>(
    events: readonly E[],
    size: number,
    recent: number,
): E[][] {
    if (!Number.isInteger(size) || size < 1) throw new RangeError("Group size must be a positive integer");
    if (!Number.isInteger(recent) || recent < 0) throw new RangeError("Recent count must be a non-negative integer");
    const units: E[][] = [];
    const limit = events.length - recent;
    let start = 0;
    while (start < limit) {
        if (events[start].chaptered) {
            start++;
            continue;
        }
        const run = [];
        let end = start;
        while (end < limit && !events[end].chaptered) {
            const { id, date } = events[end];
            run.push({ id, date: storedStoryDate(date) });
            end++;
        }
        let unitStart = start;
        let groupEnd = start;
        for (const group of memoryEventGroups(run, size)) {
            groupEnd += group.events.length;
            if (groupEnd - unitStart >= size) {
                units.push(events.slice(unitStart, groupEnd));
                unitStart = groupEnd;
            }
        }
        if (unitStart < end && events[end]?.chaptered) units.push(events.slice(unitStart, end));
        start = end;
    }
    return units;
}

/** A leap year, so a yearless February 29 keeps its day when neither date of a distance states a year. */
const STORY_DATE_REFERENCE_YEAR = 2000;

/**
 * The day number of `date` in `year` on the proleptic Gregorian calendar, in whole-number arithmetic: a
 * `Date` reads years 1 to 99 as the 1900s and rolls a day its month lacks into the next month. A day the
 * year's month does not have (February 29 outside a leap year) counts as that month's last day. `year`
 * may be 0 or 10000, which a year taken for a yearless date can be.
 */
function storyDayNumber(year: number, { month, day }: MemoryStoryDate): number {
    const clamped = Math.min(day, monthDays(month, leapYear(year)));
    // The year runs from March, so February, the month of the leap day, is its last.
    const shifted = month <= 2 ? year - 1 : year;
    const era = Math.floor(shifted / 400);
    const yearOfEra = shifted - era * 400;
    const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + clamped - 1;
    const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
    return era * 146097 + dayOfEra;
}

/**
 * Whole days from `from` to `now`, both inside the story: no wall clock is read. 0 is the same day.
 * Undefined when `from` is after `now`, as a scene set in the future is.
 *
 * A date with no year takes the nearest year that puts `from` on or before `now`: `from` the year of `now`
 * or the one before, `now` the year of `from` or the one after. With no year on either, `now` takes a
 * leap year. A day the taken year lacks becomes its month's last day before the two are compared, so
 * `02-29` is 0 days before `2025-02-28`.
 */
export function storyDateDistance(from: MemoryStoryDate, now: MemoryStoryDate): number | undefined {
    if (from.year !== undefined && now.year !== undefined) {
        const days = storyDayNumber(now.year, now) - storyDayNumber(from.year, from);
        return days >= 0 ? days : undefined;
    }
    if (from.year !== undefined) {
        const start = storyDayNumber(from.year, from);
        const sameYear = storyDayNumber(from.year, now) - start;
        return sameYear >= 0 ? sameYear : storyDayNumber(from.year + 1, now) - start;
    }
    const year = now.year ?? STORY_DATE_REFERENCE_YEAR;
    const end = storyDayNumber(year, now);
    const sameYear = end - storyDayNumber(year, from);
    return sameYear >= 0 ? sameYear : end - storyDayNumber(year - 1, from);
}

/**
 * How long ago `days` whole days is, in the card's words: days up to 13, whole weeks up to 59, months of
 * 30.44 days up to 729, then years of 365.25 days, the last two rounded.
 */
export function storyDateLabel(days: number): string {
    if (days === 0) {
        return "same day";
    }
    if (days === 1) {
        return "1 day ago";
    }
    if (days < 14) {
        return `${days} days ago`;
    }
    if (days < 60) {
        return `${Math.floor(days / 7)} weeks ago`;
    }
    if (days < 730) {
        return `${Math.round(days / 30.44)} months ago`;
    }
    return `${Math.round(days / 365.25)} years ago`;
}

/** The event fields the writer returns. */
export interface MemoryEventDraft {
    title: string;
    summary: string;
    /** Page ids. */
    participants: string[];
    /**
     * Time inside the story, never a wall clock; `ordinal` orders events when the text cannot, and `date`
     * is the calendar date the recorded messages state, when they state one.
     */
    storyTime: { text: string; ordinal?: number; date?: MemoryStoryDate };
    /** Verbatim lines from the window. */
    keyLines: { speaker: string; text: string }[];
    stateChanges: { pageId: string; section: string; before: string; after: string; quote: string }[];
    knowledge: MemoryKnowledgeDraft[];
    /** Directed from one page id to another. */
    relationshipShifts: { from: string; to: string; direction: string; note: string }[];
    openThreads: {
        add: { title: string; who: string[] }[];
        /** Thread ids. */
        close: string[];
        transitions: { threadId: string; to: MemoryThreadState }[];
    };
    axes?: MemoryAxes;
}

/** A stored knowledge item. */
export interface MemoryKnowledge extends MemoryKnowledgeDraft {
    /** 0 to `STRUCTURED_MEMORY_LIMITS.gradeMax`, computed by code. */
    grade?: number;
}

/**
 * A page the writer proposes to touch: an existing one by id, or a new one to create. The confidence
 * decides whether a create is admitted or left for the user.
 */
export type MemoryPageCandidate = { reason: string; confidence: number } & (
    | { targetId: string; create?: never }
    | { create: { type: MemoryPageType; title: string; aliases: string[] }; targetId?: never }
);

export interface MemoryHeldCandidate {
    id: string;
    type: MemoryCreatablePageType;
    title: string;
    aliases: string[];
    reason: string;
    bestConfidence: number;
    lastConfidence: number;
    mentions: number;
    lastEventId?: string;
    firstAt: number;
    lastAt: number;
    dismissed?: true;
}

export type StructuredMemoryHeldAction =
    | { action: "promote"; id: string; useReason?: boolean }
    | { action: "dismiss"; id: string }
    | { action: "restore"; id: string }
    | { action: "remove"; id: string }
    | { action: "clearDismissed" };

export type StructuredMemoryHeldAnswer = { revision: string; heldCandidates: MemoryHeldCandidate[]; page?: MemoryPage };

/** The scene as the writer returns it: a blank field, or an empty list, keeps what the scene page says. */
export interface MemorySceneDraft {
    /** Page ids. */
    participants: string[];
    placePageId?: string;
    place: string;
    time: string;
    state: string;
}

/** The writer's output as parsed, before admission and deduplication. */
export interface MemoryAnalysisResult {
    event: MemoryEventDraft;
    pageCandidates: MemoryPageCandidate[];
    /** Null when nothing about the scene changed; absent on a run stored before the writer read one. */
    scene?: MemorySceneDraft | null;
}

/** One parsed change governed by `PAGE_SLOT_SCHEMAS`; historical runs may also hold line operations. */
export interface MemoryPatch {
    pageId: string;
    heading: string;
    op: MemoryPatchOp;
    /** The whole new section body, relationship standing or entry text on an upsert. */
    body?: string;
    entryLabel?: string;
    targetThreadId?: string;
    /** Target page id for a structured entry or relationship patch. */
    targetPageId?: string;
    /** Existing unlinked target name for a character's `relationships` patch. */
    targetName?: string;
    /** Historical run data only; current parsing and admission reject this operation. */
    delta?: { add?: string[]; replace?: { match: string; line: string }[]; remove?: string[] };
    conflict?: MemoryPatchConflict;
    /** The value a superseding upsert or delta replaces. */
    was?: string;
    /** How sure a contradiction is, 0 to 1; absent counts as 0. */
    confidence?: number;
}

/** A recorded event. */
export interface MemoryEvent extends Omit<MemoryEventDraft, "knowledge">, MemoryTrustFlags {
    knowledge: MemoryKnowledge[];
    id: string;
    sources: MemorySource[];
    /** The initial greeting read by the writer, hashed before CBS expansion. */
    greeting?: MemoryGreetingSource;
    /** A greeting state accepted without rewriting the original citation. */
    greetingKept?: MemoryGreetingSource;
    status: MemoryEventStatus;
    /** Set while `status` is `stale`, for the badge and the repair choices. */
    staleReason?: MemoryStaleReason;
    /**
     * What a person accepted with "keep": the event's `memoryAnchorState` at that moment. The event stands
     * only while that state does, so a later change of its sources shows again.
     */
    keptState?: string;
    /** A person's repair or an edit of a cited message asked for a re-record that has not committed yet. */
    rerecord?: boolean;
    /** Resolved page targets whose updates are waiting for a patch call. */
    pendingPatch?: { targets: { pageId: string; reason?: string }[] };
    /** The id of the run that first wrote it, or `ADOPTED_WRITER_RUN`, which names none. */
    writerRun: string;
    /** The chat's memory revision that committed it. */
    createdRevision: number;
    /** 0 to `STRUCTURED_MEMORY_LIMITS.gradeMax`, computed by code. */
    grade?: number;
    /** Historical speaker page id preserved from legacy group chats. */
    speakerId?: string;
    /** How many near-identical events were merged into this one. */
    repeatCount?: number;
    /**
     * A rebuild made it over messages an adopted summary cites, so the chat's stored HypaV3 summaries are
     * still the ones a reset empties. It passes on through later rebuilds.
     */
    adoptedSummaries?: boolean;
}

/** What a revert or rewind restores together, so a body never returns with its replacement's evidence. */
export interface MemorySectionContent {
    body: string;
    /** The ids of the events the body comes from. */
    provenance: string[];
    sources: MemorySource[];
}

/** One section of a page. */
export interface MemorySection extends MemoryTrustFlags, MemorySectionContent {
    /** A prose slot from `PAGE_SLOT_SCHEMAS`, a free heading on notes, or a retained legacy heading. */
    heading: string;
    /** A locked section is never changed by the writer: the guarantee against unreviewed change. */
    locked: boolean;
    /** `Date.now()` of the last change. */
    updatedAt: number;
    /**
     * The evidence does not answer for the body: each event in `provenance` was retracted or stayed out of
     * this copied chat, or the body holds a change from after a branch point that the page's history could
     * not rewind. Flagged for review; a person can keep the section or revert an eligible writer change.
     */
    unsupported?: boolean;
    /** The body holds two conflicting values because a contradiction fell below the confidence threshold. */
    disputed?: boolean;
}

/**
 * What a history entry keeps of a section: its content and the marks that were on it, each only while it
 * was set, so a revert gives the section back as it stood. A body `edit` keeps the content alone;
 * a section deletion keeps its marks as well.
 */
export type MemoryHistorySnapshot = MemorySectionContent &
    MemoryTrustFlags &
    Pick<MemorySection, "unsupported" | "disputed">;

export type MemoryRelationshipTarget =
    { kind: "page"; pageId: string; fallbackName?: string } | { kind: "name"; name: string };

export interface MemoryPageEntryContent {
    slot: string;
    label: string;
    text: string;
    targetPageId?: string;
    targetThreadId?: string;
    provenance: string[];
    sources: MemorySource[];
}

export interface MemoryPageEntry extends MemoryTrustFlags, MemoryPageEntryContent {
    id: string;
    locked: boolean;
    updatedAt: number;
    unsupported?: boolean;
    disputed?: boolean;
}

export type MemoryPageEntryHistorySnapshot = MemoryPageEntryContent &
    MemoryTrustFlags &
    Pick<MemoryPageEntry, "unsupported" | "disputed">;

export function pageEntryKey(slot: string, label: string): string {
    return `${slot}:${label.trim().replace(/\s+/g, " ").toLocaleLowerCase()}`;
}

export interface MemoryRelationshipContent {
    target: MemoryRelationshipTarget;
    standing: string;
    provenance: string[];
    sources: MemorySource[];
}

export interface MemoryRelationship extends MemoryTrustFlags, MemoryRelationshipContent {
    id: string;
    locked: boolean;
    updatedAt: number;
    unsupported?: boolean;
    disputed?: boolean;
}

export type MemoryRelationshipHistorySnapshot = MemoryRelationshipContent &
    MemoryTrustFlags &
    Pick<MemoryRelationship, "unsupported" | "disputed">;

/** A replaced version of a section, relationship, list item or page. */
export interface MemoryPageHistoryEntry {
    /** What a receipt's `historyId` addresses. */
    id: string;
    /** The section; null when the entry concerns the whole page. */
    heading: string | null;
    /** The content replaced; null when nothing was replaced. */
    before: MemoryHistorySnapshot | null;
    /** The scene's prior place link. Null means unlinked. Older place changes omit it. */
    placePageIdBefore?: string | null;
    entryId?: string;
    entryBefore?: MemoryPageEntryHistorySnapshot | null;
    relationshipId?: string;
    relationshipBefore?: MemoryRelationshipHistorySnapshot | null;
    /** Diff text saved when pruning removes this target's next snapshot. Null means the change removed the text. */
    afterText?: string | null;
    kind: MemoryHistoryChangeKind;
    /** Code asked a person to look at this writer's change; a person's own entries never are. */
    highlighted: boolean;
    /** Set when the user undid the change, so the writer does not propose it again. */
    revertedBy?: "user";
    /** The event that made the change; absent on a change the user made. */
    eventId?: string;
    /** `Date.now()` of the change. */
    at: number;
}

/** What is currently true of one subject. */
export interface MemoryPage {
    id: string;
    type: MemoryPageType;
    title: string;
    aliases: string[];
    contextMode: MemoryContextMode;
    sections: MemorySection[];
    /** Individual items in this page type's entry slots from `PAGE_SLOT_SCHEMAS`. */
    entries?: MemoryPageEntry[];
    relationships?: MemoryRelationship[];
    /** Page ids. */
    links: string[];
    /** 0 to `STRUCTURED_MEMORY_LIMITS.gradeMax`. */
    grade?: number;
    /** The user set `grade`, which then outranks the one code computes. */
    gradeByUser?: boolean;
    /** Bounded by `STRUCTURED_MEMORY_LIMITS.pageHistoryEntries`, oldest first. */
    history: MemoryPageHistoryEntry[];
    /** The scene page's attendance: the page ids present, which drive retrieval and the speaker rules. */
    participants?: string[];
    /** Only set on scene pages to link the current location page. */
    placePageId?: string;
    /**
     * `Date.now()` of the page's move to the trash. A trashed page keeps its type and everything on it,
     * leaves every reader's list of the chat's pages, and is read by id alone, save that a send reads its
     * names to keep them out, until a person restores it or deletes it for good. The scene page is never
     * trashed.
     */
    trashedAt?: number;
    /**
     * A person merged another page into this one or split it: what it holds is their arrangement, which
     * no history entry can be trusted to rewind, so a rebuild seeds the page whole and a branch leaves it
     * as it is. It outlives the bounded history.
     */
    reshaped?: true;
    /** A person chose this page's title or aliases, so a rebuild keeps its identity. */
    namedByUser?: true;
}

/** A stable target key, with names compared without differences in case or whitespace. */
export function relationshipTargetKey(target: MemoryRelationshipTarget): string {
    return target.kind === "page"
        ? `page:${target.pageId}`
        : `name:${target.name.trim().replace(/\s+/g, " ").toLocaleLowerCase()}`;
}

/** Turns legacy relationship lines into distinct targets, retaining unmatched text as a standing. */
export function parseLegacyRelationshipLines(
    body: string,
    pages: readonly Pick<MemoryPage, "id" | "title" | "aliases">[],
    ownerId?: string,
): Array<{ target: MemoryRelationshipTarget; standing: string }> {
    const limits = STRUCTURED_MEMORY_LIMITS;
    const entries = new Map<string, { target: MemoryRelationshipTarget; standing: string }>();
    const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    for (const rawLine of body.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "" || (line.startsWith("(was:") && line.endsWith(")"))) continue;
        const stripped = line.replace(/^[-*•]\s+/, "");
        const match = /^([^:：\n]{1,120})[:：]\s*(.+)$/.exec(stripped);
        let target: MemoryRelationshipTarget;
        let standing: string;
        if (match && match[1].trim() !== "") {
            const rawName = match[1].trim();
            standing = match[2].trim();
            const name = normalizeName(rawName);
            const matches = pages.filter(
                (page) =>
                    page.id !== ownerId &&
                    (normalizeName(page.title) === name || page.aliases.some((alias) => normalizeName(alias) === name)),
            );
            target =
                matches.length === 1
                    ? { kind: "page", pageId: matches[0].id, fallbackName: matches[0].title }
                    : { kind: "name", name: clampText(rawName, limits.labelChars) };
        } else {
            target = { kind: "name", name: clampText(stripped, 48) };
            standing = stripped;
        }
        standing = clampText(standing, limits.sectionBodyChars);
        const key = relationshipTargetKey(target);
        const existing = entries.get(key);
        if (existing) {
            if (!existing.standing.split("\n").includes(standing)) {
                existing.standing = clampText(`${existing.standing}\n${standing}`, limits.sectionBodyChars);
            }
        } else {
            entries.set(key, { target, standing });
        }
    }
    return [...entries.values()];
}

/** Converts a character's legacy section once, carrying its evidence and marks to each relationship. */
export function convertLegacyRelationshipsSection(
    page: MemoryPage,
    pages: readonly Pick<MemoryPage, "id" | "title" | "aliases">[],
    newId: () => string,
): MemoryPage {
    if (page.type !== "character" || page.relationships !== undefined) return page;
    const section = page.sections.find((section) => section.heading === "relationships");
    if (!section) return page;
    const relationships: MemoryRelationship[] = parseLegacyRelationshipLines(section.body, pages, page.id)
        .slice(0, STRUCTURED_MEMORY_LIMITS.relationshipsPerPage)
        .map(({ target, standing }) => ({
            id: newId(),
            target,
            standing,
            locked: section.locked,
            updatedAt: section.updatedAt,
            provenance: [...section.provenance],
            sources: [...section.sources],
            ...(section.unsupported ? { unsupported: true } : {}),
            ...(section.disputed ? { disputed: true } : {}),
            ...(section.pinned ? { pinned: true } : {}),
            ...(section.suppressed ? { suppressed: true } : {}),
            ...(section.userCorrected ? { userCorrected: true } : {}),
        }));
    return { ...page, sections: page.sections.filter((section) => section.heading !== "relationships"), relationships };
}

/** An open promise, foreshadowing, or question. */
export interface MemoryThread {
    id: string;
    title: string;
    /** Page ids. */
    who: string[];
    state: MemoryThreadState;
    /** The event that opened it; absent on a thread the user added. */
    openedBy?: string;
    /** The event that closed it. */
    closedBy?: string;
    /** `never` disables the reminder. `from` names the message where the quiet-turn count restarts. */
    reminder?: "never" | { from: string };
}

/** What one window's recording did, kept so its changes can be inspected. */
export interface MemoryReceipt {
    state: MemoryReceiptState;
    /** Why it was skipped, failed, or is not recording automatically. */
    reason?: string;
    runId?: string;
    eventId?: string;
    /** This recording left its page updates waiting for a later patch call. */
    patchDeferred?: true;
    pages: {
        pageId: string;
        /** The page's title then, at most `labelChars`; absent on a receipt from before this was kept. */
        title?: string;
        created: boolean;
        /** Present only on a created page whose `create` entry was highlighted. */
        highlighted?: MemoryHistoryChangeKind;
        sections: {
            heading: string;
            entryId?: string;
            entryLabel?: string;
            relationshipId?: string;
            relationshipTarget?: string;
            beforeHash?: string;
            afterHash?: string;
            /** The page history entry a revert from the receipt addresses. */
            historyId?: string;
            /** The change's kind, present only on a change that was highlighted. */
            highlighted?: MemoryHistoryChangeKind;
        }[];
    }[];
    /** Candidates code turned down; `lowConfidence` ones are the unresolved mentions. */
    refused: { candidate: MemoryPageCandidate; refusal: string }[];
    /**
     * Items whose quote was not found in the window, or that name no page: kept out of the records and
     * listed here, never dropped.
     */
    unverified: { kind: string; text: string; reason?: string }[];
    warnings: { kind: string; pageId?: string; heading?: string; detail?: string }[];
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    /** The preset's own prompt replaced the default one for this recording. */
    customPrompt?: boolean;
    /**
     * A failed run's bounded, redacted error, kept on the receipt only under `customPrompt`, so the field or
     * slot a custom prompt lost is named where the person reads first, not only in the Log.
     */
    error?: string;
}

/** One recording or auxiliary memory operation. */
export interface MemoryRun {
    id: string;
    /** Absent on older writer runs. */
    kind?: MemoryRunKind;
    trigger?: MemoryRunTrigger;
    startedAt?: number;
    usage?: MemoryRunUsage;
    labels?: Record<string, string>;
    modelName?: string;
    subject?: MemoryRunSubject;
    /** The messages the run recorded. */
    window: MemoryAnchoredSource[];
    greeting?: MemoryGreetingSource;
    model: string;
    /** Reported models when the preset names a patch or compaction connection. */
    stageModels?: { analysis?: string; patch?: string; compact?: string };
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    result: MemoryRunResult;
    /** Why it was skipped. */
    reason?: string;
    error?: string;
    /**
     * The exact analysis prompt, stored before sending or reused with stored analysis on a retry when
     * sources, expanded greeting, and settings still match. A commit that settles a run keeps it
     * only on the newest failed or skipped run and any pending run, where a retry can still use it.
     */
    input?: string;
    /** The full task settings when the run opened. Older runs use this alone to check replay. */
    settingsFingerprint?: string;
    /** A failed run can reuse parsed analysis after a change to a later stage's connection. */
    analysisFingerprint?: string;
    /** The extraction as parsed; `eventId` is what was committed from it. */
    analysis?: MemoryAnalysisResult;
    /**
     * The patch call's exact input; absent when no such call was made, and stripped with `input` once no
     * retry can use it. A dry run's captured run keeps it, which is how the test run reports its call.
     */
    patchInput?: string;
    /** The patch call's answer as parsed. */
    patches?: MemoryPatch[];
    /**
     * The answer a failed run could not read, as the model wrote it, redacted and cut to `runAnswerChars`,
     * so a person can see what broke; absent on any other run.
     */
    answer?: string;
    eventId?: string;
    receipt?: MemoryReceipt;
    /** The preset's own prompt replaced the default one for this run. */
    customPrompt?: boolean;
    /** The language the run wrote in; absent on a run from before this was kept. */
    language?: string;
}

/** Structured Memory settings kept in the memory preset (`normalizeStructuredMemorySettings`). */
export interface StructuredMemorySettings {
    /** The language the writer records in; `""` follows the UI language. */
    language: string;
    /** Each stage's model profile; an empty id follows the chat's memory connection. */
    stageProfiles: { patch: string; compact: string; chapter: string; review: string };
    writerTemperature: number;
    /** Events with page updates to batch before a patch call. An integer from 1 to 10, default 3. */
    patchBatchEvents: number;
    /** Flush page updates for important events or a newly created page; defaults to true. */
    patchFlushImportant: boolean;
    /** Group older turns into larger windows when planning a rebuild; defaults to true. */
    rebuildCompactOlder: boolean;
    rebuildRecentTurns: number;
    rebuildOlderMaxTurns: number;
    rebuildOlderMaxTokens: number;
    relationshipStandingSoftChars: number;
    /** Null selects the automatic hard cap derived from the soft target. */
    relationshipStandingHardChars: number | null;
    createConfidence: number;
    pageCandidates: number;
    /** 0 keeps promotion manual. Otherwise this many mentions qualify a held candidate. */
    heldAutoPromote: number;
    cadence: StructuredMemoryCadence;
    /** `everyK`: the confirmed turns between recordings; an integer >= 1. */
    cadenceTurns: number;
    /** `tokens` cadence under a `tokens` budget mode: the threshold; an integer >= 1. */
    cadenceTokens: number;
    /**
     * `tokens` cadence under a `ratio` budget mode: the threshold as a share of the max context, in
     * (0, 1). Each budget mode keeps the other's field, so switching back restores it.
     */
    cadenceRatio: number;
    /** The assistant turns a send keeps raw; an integer >= 1. */
    windowTurns: number;
    /** The newest events outside the full timeline listed by title in the flow lane; an integer >= 0. */
    flowEvents: number;
    /** The newest full timeline candidates that carry key lines; an integer >= 0. */
    flowKeyLineEvents: number;
    /** A stored value that is absent or invalid normalizes to `auto`. */
    laneSplit: StructuredMemoryLaneSplit;
    /** Each lane's stored token target under `manual`; integers >= 0, preserved under `auto`. */
    laneTargets: { flow: number; pages: number; events: number; evidence: number; threads: number };
    /**
     * Each lane's share of the applied memory maximum under `auto`, in whole percents from 0 to 100; preserved
     * under `manual`. The sum is not bounded: the core round spends in lane order against the maximum.
     */
    laneShares: { flow: number; pages: number; events: number; evidence: number; threads: number };
    /** The tokens the required lane may take before the send fails; an integer >= 1. */
    requiredCap: number;
    /**
     * When the `dynamic` card's section is compacted in a chat that runs Structured Memory. The main
     * connection's own settings go over it (`resolveDynamicCompactionPolicy`).
     */
    dynamicCompaction: DynamicCompactionPolicy;
    /** Reply screening: the texts that mark a message `excluded`, as a refusal or as a format failure. */
    screening: { refusal: string[]; format: string[] };
    /** Free text added to the writer's default prompt. */
    instructions: string;
    /** Adds guidance for choosing key lines when recording events; defaults to false. */
    keyLineGuidance: boolean;
    /** Leaves user text out of new recordings while keeping its sources; defaults to false. */
    omitUserMessages: boolean;
    /** `analysisPrompt` and `patchPrompt` replace the default prompts. */
    fineTuning: boolean;
    /** ChatML of the analysis call under `fineTuning`. */
    analysisPrompt: string;
    /** ChatML of the patch call under `fineTuning`. */
    patchPrompt: string;
    /** The highlight mode of a chat without its own `structuredMemoryHighlight`. */
    highlightMode: StructuredMemoryHighlightMode;
    /** What the `important` mode highlights; empty highlights nothing. */
    highlightKinds: StructuredMemoryHighlightKind[];
    /** The grade from which a listed `change` is highlighted, 0 to `STRUCTURED_MEMORY_LIMITS.gradeMax`. */
    highlightChangeGrade: number;
    /** Timeline group size and target number of events in a new chapter. */
    eventsPerGroup: number;
    /** Reminds the user of unresolved threads quiet for this many recorded turns. A value of 0 turns reminders off. */
    threadReminderTurns: number;
    /** Makes at most one chapter when a detached writer finishes recording its windows. Defaults to false. */
    chapterAuto: boolean;
}

export type StructuredMemoryStage = keyof StructuredMemorySettings["stageProfiles"];

/** The kinds of record the read routes address by id. */
export const MEMORY_RECORD_KINDS = ["pages", "events", "threads", "runs", "facts"] as const;
export type StructuredMemoryRecordKind = (typeof MEMORY_RECORD_KINDS)[number];

/** The record each kind addresses. */
export type StructuredMemoryRecordOf = {
    pages: MemoryPage;
    events: MemoryEvent;
    threads: MemoryThread;
    runs: MemoryRun;
    facts: MemoryFact;
};

/**
 * A chat's records without their bodies, each list in storage order. `pages` lists the live pages alone;
 * a page in the trash is listed in `trash`, with no type, since its row carries none.
 * SQLite reads event JSON for `pendingPatch`: only a value it reads as an object adds the mark.
 */
export type StructuredMemoryContents = {
    revision: string;
    heldCandidates?: MemoryHeldCandidate[];
    pages: Pick<MemoryPage, "id" | "type" | "title">[];
    trash: Pick<MemoryPage, "id" | "title">[];
    events: (Pick<MemoryEvent, "id" | "title" | "status"> & { pendingPatch?: true })[];
    threads: Pick<MemoryThread, "id" | "title" | "state">[];
    facts: (Pick<MemoryFact, "id" | "visibility"> & {
        believes?: true;
        suppressed?: true;
    })[];
    runs: (Pick<MemoryRun, "id" | "result"> & { kind?: Exclude<MemoryRunKind, "record"> })[];
};

/**
 * What the memory panel offers for a chat's HypaV3 summaries, as the server sees them: the routes decide
 * from what is stored, so a tab's mirror never does. `adoptable` is the events a chat that waits for a
 * person's choice would adopt, 0 for one that does not wait. `declined` is that person's lasting no.
 * `resettable` says a reset would empty the stored summaries of an adopted chat.
 */
export type StructuredMemoryAdoption = { adoptable: number; declined: boolean; resettable: boolean };

/**
 * A chat's rebuild, fresh rebuild, or backfill, which goes on until a swap or a person abandons it: `done`
 * of `total` windows, and why it last stopped, when it did for a reason. `resumable` falls for good when
 * the whole chat was replaced after it began, since that may have changed every message, and only
 * abandoning is left.
 */
export type StructuredMemoryRebuild = {
    runId: string;
    mode: StructuredMemoryRebuildMode;
    done: number;
    total: number;
    reason?: string;
    error?: string;
    resumable: boolean;
};

/**
 * What the health routes read of a chat's live records, with no message read: whether automatic
 * recording is paused (`writerPaused`), whether the newest finished run failed (`writerFailing`), the
 * events stored `stale`, the events not retracted that wait for a re-record, the stored `active` events
 * whose `pendingPatch` SQLite reads as an object, and on the pages out of the trash the sections flagged
 * `unsupported` and the sections past their budget (`memorySectionOverBudget`).
 */
export type StructuredMemoryHealthFacts = {
    paused: boolean;
    lastRunFailed: boolean;
    storedStale: number;
    pendingRepairs: number;
    /** Active events with pending page updates; absent means 0, and a zero count is omitted by the store. */
    pendingPatches?: number;
    unsupportedSections: number;
    unsupportedFacts?: number;
    overBudgetSections: number;
};

/** A chat's health facts, or an entry whose stored byte charge exceeds the per-chat cap. */
export type StructuredMemoryHealthEntry = StructuredMemoryHealthFacts | "unavailable";

/** The most chats one request of the health route names. */
export const MEMORY_HEALTH_CHATS_MAX = 64;

/** The stored bytes of live pages, events, and runs one health request may scan, also the per-chat cap. */
export const MEMORY_HEALTH_ROUND_BYTES = 16 * 1024 * 1024;

/**
 * The health route's answer: a prefix of the request, in its order, each entry the chat's facts,
 * `"unavailable"` for a chat whose live pages, events, and runs exceed `MEMORY_HEALTH_ROUND_BYTES`, or
 * null for a chat that does not exist. Unavailable chats are not scanned or charged. After at least one
 * entry, the prefix stops before a chat whose charge would take the scan past that budget; the rest
 * goes in another request.
 */
export type StructuredMemoryHealthAnswer = { health: (StructuredMemoryHealthEntry | null)[] };

/**
 * The states of the memory health badge, worst first. The badge shows the first that holds:
 * `writerPaused` from the runs, `gap` and `staleEvents` from the last send's report and the stored
 * events, `unsupportedSections` and `pageOverBudget` from the live pages, `requiredOverCap` from the
 * last send's failure, and `unavailable` when the chat is too large to check. Known problems outrank
 * unavailable health. A custom writer prompt is not a health state: the run receipts show it.
 */
export const MEMORY_HEALTH_STATES = [
    "writerPaused",
    "gap",
    "staleEvents",
    "unsupportedSections",
    "requiredOverCap",
    "pageOverBudget",
    "unavailable",
] as const;
export type MemoryHealthState = (typeof MEMORY_HEALTH_STATES)[number];

/** The worst of the states that hold, or null when none does. */
export function memoryHealthState(holds: Readonly<Record<MemoryHealthState, boolean>>): MemoryHealthState | null {
    return MEMORY_HEALTH_STATES.find((state) => holds[state]) ?? null;
}

/**
 * The contents route's answer: a chat's records without their bodies, what the panel offers for its
 * summaries, its rebuild, the language of its newest recorded run, null with none or from before runs
 * kept one, its health entry, live pages with unsupported sections in contents order, and the current
 * tab-bound writer reason when its binding resolves.
 */
export type StructuredMemoryContentsAnswer = StructuredMemoryContents & {
    adoption: StructuredMemoryAdoption;
    rebuild: StructuredMemoryRebuild | null;
    recordedLanguage: string | null;
    health: StructuredMemoryHealthEntry;
    /** Stored bytes of the trashed pages, including their history. */
    trashBytes?: number;
    /** Live flagged pages, computed in SQLite when live page bytes fit the health budget. */
    unsupportedPages: string[];
    /** True when live pages alone exceed the scan budget; the empty list then says nothing about evidence. */
    unsupportedPagesUnavailable?: true;
    /** Live pages with prose sections past their length budget, in contents order; omitted when empty. */
    overBudgetPages?: string[];
    /** Stored active pending events, without checking messages; omitted when health is unavailable. */
    pendingPatchStatus?: {
        /** At least one target names a live, non-scene page that accepts patches. */
        actionable: number;
        /** No actionable target, but at least one target page still exists. Purged-only events count as neither. */
        held: number;
    };
    writerBlockingReason?: "pluginModel" | "requestTrigger" | null;
};

/** The export view of contents distinguishes runs alone from records a chat file can include. */
export type StructuredMemoryFileSummary = { revision: string; rows: "empty" | "runs" | "records" };

/** The abandon route's answer: the chat's memory revision, which it left alone, and whether a run went. */
export type StructuredMemoryAbandonAnswer = { revision: string; abandoned: boolean };

/**
 * The clear route returns the chat's memory revision and whether it removed any live or trashed page,
 * event, thread, fact, or held candidate.
 */
export type StructuredMemoryClearAnswer = { revision: string; cleared: boolean };

export type StructuredMemoryChaptersAnswer = { revision: string; chapters: MemoryChapter[] };
export type StructuredMemoryChapterRemoveAnswer = { removed: number };
export type StructuredMemoryTrashPruneAnswer = { revision: string; removed: number; trashBytes: number };

/** What a cost preview prices: a rebuild of either kind, a backfill, or a press of record now. */
export type StructuredMemoryCostMode = StructuredMemoryRebuildMode | "record";

/**
 * The cost route's answer. `calls` are the windows, one analysis call each, and so the least: a window may
 * add a patch call and compaction calls. `messages` are the messages those windows hold, and
 * `estimatedTokens` the input of the analysis calls alone (`memoryCostTokens`).
 */
export type StructuredMemoryCostAnswer = {
    calls: number;
    messages: number;
    estimatedTokens: number;
    /** At least one readable window used the older-turn grouping policy. */
    groupedOlder?: boolean;
    /**
     * Present only for a backfill with `omitUserMessages` on: uncited user messages whose replies a live
     * event with stored `status: "active"` cites, suppressed events included. Counted without hashing or
     * reconciliation, so an upper bound on the attachments the swap accepts.
     */
    folds?: number;
};

/**
 * What one analysis call costs past its window's messages, in tokens: the frame, the cast, the scene, the
 * threads, and the context messages. On the scripted 1,000-turn fixtures of 2026-11-03 it measured about 2,100
 * per call in English and 2,800-3,700 in Korean, growing with the cast (docs/reports/measurements/server/structured-memory-2026-11-03.md).
 * It is set high on purpose because a preview is better high than low (owner, 2026-11-08).
 */
export const MEMORY_CALL_OVERHEAD_TOKENS = 3000;

/**
 * One writer call's default prompt as the default-prompts route answers it: the ChatML frame as stored,
 * with its slots in place and no preset text, and the texts of its `format` and `rules` slots, which
 * carry the fields the validator checks.
 */
export type StructuredMemoryDefaultPrompt = { frame: string; format: string; rules: string };

/** The default-prompts route's answer: the analysis call's and the patch call's defaults. */
export type StructuredMemoryDefaultPromptsAnswer = {
    analysis: StructuredMemoryDefaultPrompt;
    patch: StructuredMemoryDefaultPrompt;
};

/**
 * What a test run says of one custom frame's slots: the call's default slots it does not quote, and the
 * names it quotes that are no slot of the call, which stay literal in the prompt. Both are warnings, not
 * failures; a missing required slot fails the run instead.
 */
export type StructuredMemorySlotWarnings = { unquoted: string[]; unknown: string[] };

/**
 * The `memoryTest` command's `done.result`: one run of the writer over the chat's last window, with
 * nothing saved. `outcome` is the writer's, or `none` when the chat has no window to test, in which case
 * `messageIds` is empty. `analysis` and `patches` are the model's answers as parsed, `patchCalled` says
 * the patch call ran, and the lists are what the run's receipt would have listed. `slots` is empty in
 * both calls while the preset's prompts do not replace the defaults.
 */
export type StructuredMemoryTestResult = {
    kind: "memoryTest";
    customPrompt: boolean;
    slots: { analysis: StructuredMemorySlotWarnings; patch: StructuredMemorySlotWarnings };
    messageIds: string[];
    greeting?: MemoryGreetingSource;
    outcome: "recorded" | "failed" | "skipped" | "none";
    reason?: string;
    error?: string;
    analysis?: MemoryAnalysisResult;
    patches?: MemoryPatch[];
    patchCalled: boolean;
    warnings: MemoryReceipt["warnings"];
    unverified: MemoryReceipt["unverified"];
    refused: MemoryReceipt["refused"];
    model?: string;
    inputTokens: number;
    outputTokens: number;
};

/** A flush command's answer: settled events and page changes, without a writer run. */
export type StructuredMemoryFlushResult = {
    kind: "memoryFlush";
    events: string[];
    pages: MemoryReceipt["pages"];
    refused: MemoryReceipt["refused"];
    warnings: MemoryReceipt["warnings"];
    model?: string;
    inputTokens: number;
    outputTokens: number;
};

/** The chapter cost route counts currently eligible units. */
export type StructuredMemoryChapterCostAnswer = { units: number };

/** The chapter command's done result. A remake of an already absent chapter also answers `removed`. */
export type StructuredMemoryChaptersResult =
    | { kind: "memoryChapters"; made: number; failed: number; left: number }
    | { kind: "memoryChapters"; remade: "replaced" | "removed" | "kept" };

/** The thread review command's suggestions, returned to the requesting tab. */
export type StructuredMemoryThreadReviewResult = {
    reviews: { threadId: string; verdict: "done" | "cancelled" | "keep"; reason: string }[];
};

/** A read-only section preview, bound to the memory revision and body read before the call. */
export type StructuredMemoryCompactPreviewResult = {
    kind: "memoryCompactPreview";
    pageId: string;
    heading: string;
    revision: string;
    fromHash: string;
    fromChars: number;
} & ({ body: string; bodyChars: number } | { outcome: "notSmaller" });

/**
 * The input tokens of `calls` analysis calls over windows of `windowBytes` UTF-8 bytes. An estimate at three
 * bytes a token, because a route has no job scope to reach a real tokenizer.
 */
export function memoryCostTokens(windowBytes: number, calls: number): number {
    return Math.ceil(windowBytes / 3) + calls * MEMORY_CALL_OVERHEAD_TOKENS;
}

/** The record route's answer: one record as stored. */
export type StructuredMemoryRecordAnswer<K extends StructuredMemoryRecordKind = StructuredMemoryRecordKind> = {
    revision: string;
    data: StructuredMemoryRecordOf[K];
    /** Saved scene and combined required-page charges against the bound memory preset's required cap. */
    sceneBudget?: { tokens: number; requiredTokens: number; limit: number };
};

/**
 * One round of the package route. `next` is the position to continue from in the list of the chat's
 * pages followed by its events, or null when the list is done.
 */
export type StructuredMemoryPackageRound = {
    revision: string;
    pages: MemoryPage[];
    events: MemoryEvent[];
    next: number | null;
};

/** Coverage facts for an event's messages and greeting, with no text but its title. */
export type StructuredMemoryCoverageEvent = Pick<
    MemoryEvent,
    "id" | "title" | "status" | "staleReason" | "suppressed" | "keptState" | "rerecord" | "greeting" | "greetingKept"
> & {
    messageIds: string[];
    /** -1 for a greeting citation; otherwise the smallest stored anchored position, or null. */
    sourceIndex: number | null;
    /** Its sources as `storedMemorySources` reads them, for the tab's own reconciliation. */
    sources: MemorySource[];
};

/**
 * A run that is not `recorded` as the coverage route lists it. `reason` is the run's own, else its
 * receipt's: a failed run keeps its code only on the receipt.
 */
export type StructuredMemoryCoverageRun = Pick<MemoryRun, "id" | "result" | "reason"> & {
    messageIds: string[];
    /** Whether this run read a valid greeting citation. Absent on message-only runs. */
    greeting?: true;
};

/**
 * One round of the coverage route: record facts, never a message's text or a run's error. `next` is the
 * position to continue from in the list of the chat's events followed by its runs that are not
 * `recorded`, or null when the list is done.
 */
export type StructuredMemoryCoverageRound = {
    revision: string;
    events: StructuredMemoryCoverageEvent[];
    runs: StructuredMemoryCoverageRun[];
    next: number | null;
    /** Windowed reads page unrecorded runs separately, leaving `next` as the event seq cursor. */
    runsNext?: number | null;
};

/**
 * An event's story as stored, joined by id with the coverage facts for its title, status, and order.
 * Ungraded events omit `grade`.
 */
export type StructuredMemoryStoryEvent = Pick<MemoryEvent, "id" | "summary" | "storyTime" | "participants" | "grade">;

/**
 * One round of the story route, including retracted events. `next` is a position in the deduplicated
 * list for explicit ids, the next event seq for a window, or a position in the chat's event list
 * otherwise. A null cursor ends the read.
 */
export type StructuredMemoryStoryRound = {
    revision: string;
    events: StructuredMemoryStoryEvent[];
    next: number | null;
};

/** Bounded display fields for a non-retracted event with relationship changes. */
export type StructuredMemoryRelationshipEvent = {
    id: string;
    title: string;
    sourceIndex: number | null;
    storyTime: string;
    grade: number | null;
    shifts: { from: string; to: string; direction: string; note: string }[];
};

export type StructuredMemoryRelationshipsRound = {
    revision: string;
    events: StructuredMemoryRelationshipEvent[];
    next: number | null;
};

export type StructuredMemoryRelationshipStanding = {
    from: string;
    id: string;
    target: MemoryRelationshipTarget;
    standing: string;
    updatedAt: number;
    locked?: true;
    userCorrected?: true;
    disputed?: true;
    unsupported?: true;
    legacy?: true;
};

export type StructuredMemoryRelationshipStandingsRound = {
    revision: string;
    standings: StructuredMemoryRelationshipStanding[];
    next: number | null;
};

/** Bounds for text queries, each hit's display fields, and a collected find result. */
export const MEMORY_FIND_QUERY_CHARS = 100;
export const MEMORY_FIND_EXCERPT_CHARS = 160;
export const MEMORY_FIND_HITS_MAX = 200;

/**
 * What an event says of the page a lookup names, for that page's own view: the event's grade and story
 * time, the facts the page learned or shares as a secret, and the relationship shifts from or to it.
 * A fact or a note is capped at `factChars` and a label at `labelChars`, with the lists at the event's
 * own limits, so a restored record cannot answer more than a written one.
 */
export type StructuredMemoryPageMention = {
    grade: number | null;
    storyTime: string;
    knowledge: { fact: string; stance: MemoryKnowledgeStance; secret: boolean }[];
    /** Page ids. */
    shifts: { from: string; to: string; direction: string; note: string }[];
};

/**
 * Text search matches live pages, non-retracted events and facts. A page lookup matches non-retracted
 * events (with `mention`), threads whose `who` names the page and facts with the page as a subject or
 * holder. All display text is plain.
 */
export type StructuredMemoryFindHit =
    | {
          kind: "page";
          id: string;
          title: string;
          heading: string | null;
          excerpt: string;
          relationshipId?: string;
          entryId?: string;
      }
    | {
          kind: "event";
          id: string;
          title: string;
          /** Current first source position for a page lookup; stored position for text search. */
          sourceIndex: number | null;
          excerpt: string;
          mention?: StructuredMemoryPageMention;
      }
    | { kind: "thread"; id: string; title: string; state: MemoryThreadState }
    | {
          kind: "fact";
          id: string;
          fact: string;
          visibility: MemoryFactVisibility;
          subjectPageId?: string;
          holders: MemoryFactHolder[];
          excerpt: string;
      };

/**
 * A find round's cursor walks live pages, non-retracted events and facts for text, or non-retracted
 * events, threads and facts for a page id, in that order.
 */
export type StructuredMemoryFindRound = {
    revision: string;
    hits: StructuredMemoryFindHit[];
    next: number | null;
    /** A recent page lookup omitted older event hits in this round. */
    more?: boolean;
};

/** Stable ties in storage order, unknown positions last. Only omitted events count toward "more". */
export function recentMemoryPageHits(hits: readonly StructuredMemoryFindHit[]) {
    const events = hits
        .filter((hit) => hit.kind === "event")
        .sort((a, b) => (b.sourceIndex ?? -Infinity) - (a.sourceIndex ?? -Infinity));
    return {
        more: events.length > MEMORY_FIND_HITS_MAX,
        hits: [
            ...events.slice(0, MEMORY_FIND_HITS_MAX),
            ...hits.filter((hit) => hit.kind === "thread").slice(-MEMORY_FIND_HITS_MAX),
            ...hits.filter((hit) => hit.kind === "fact").slice(-MEMORY_FIND_HITS_MAX),
        ],
    };
}

/**
 * What a person can change of a chat's memory, one change per request. The tab never sends a record:
 * this closed union is all an edit can say, so history, provenance, a page's type, and ids cannot be
 * forged. A `page` edit names at least one of its fields, and a null `grade` clears the grade. A
 * `sectionAdd` appends a user-corrected section to a non-scene page with an `edit`
 * history entry and no event or evidence. The page must have room and the heading must be new.
 * Notes take free headings. Other page types require a standard prose slot from `allowedProseSlots`.
 * `sectionDelete` removes a non-scene section and keeps its previous content in an `edit` entry.
 * `sectionKeep` clears unsupported evidence and drops retracted provenance without changing text or
 * history; `preserve` marks it user-corrected for a rebuild. A `sectionCompact` applies a shorter preview
 * only to the same eligible body, preserving its correction mark and evidence. A `sectionRelease` takes
 * that mark off again,
 * whichever edit set it, and hands the text back to the writer. An `event` edit is a repair of a stale
 * event, and `keep` names the `memoryAnchorState` the person saw. `eventText` changes only a standing
 * event's title and summary and marks them `userCorrected`; `eventRelease` removes only that mark.
 * A `thread` edit sets one or more of its title, state, and reminder. `never` disables the reminder, `on` clears
 * the stored choice, and `{ from }` restarts the quiet-turn count at that message if reminders are enabled.
 * A `threadAdd` names no existing record: it makes an open thread with no opening event, which a rebuild
 * keeps. `who` names live non-scene pages, and `reminder` anchors its quiet-turn count, which has no
 * event to start from.
 */
export type StructuredMemoryEdit =
    | {
          kind: "factAdd";
          fact: string;
          visibility: MemoryFactVisibility;
          subjectPageId?: string;
          holders: { pageId: string; stance: MemoryKnowledgeStance }[];
      }
    | {
          kind: "factEdit";
          factId: string;
          fact?: string;
          visibility?: MemoryFactVisibility;
          subjectPageId?: string | null;
          holders?: { pageId: string; stance: MemoryKnowledgeStance }[];
      }
    | { kind: "factDelete"; factId: string }
    | { kind: "factLock"; factId: string; locked: boolean }
    | { kind: "factKeep"; factId: string; preserve: boolean }
    | { kind: "factRelease"; factId: string }
    | { kind: "factSuppress"; factId: string; suppressed: boolean }
    | { kind: "section"; pageId: string; heading: string; body: string }
    | { kind: "sectionAdd"; pageId: string; heading: string; body: string }
    | { kind: "sectionDelete"; pageId: string; heading: string }
    | {
          kind: "sectionCompact";
          pageId: string;
          heading: string;
          expectedBodyHash: string;
          body: string;
          allowUserCorrected?: boolean;
      }
    | { kind: "sectionLock"; pageId: string; heading: string; locked: boolean }
    | { kind: "sectionKeep"; pageId: string; heading: string; preserve: boolean }
    | { kind: "sectionRelease"; pageId: string; heading: string }
    | {
          kind: "entryAdd";
          pageId: string;
          slot: string;
          label: string;
          text: string;
          targetPageId?: string;
          targetThreadId?: string;
      }
    | {
          kind: "entryEdit";
          pageId: string;
          entryId: string;
          label?: string;
          text?: string;
          targetPageId?: string | null;
          targetThreadId?: string | null;
      }
    | { kind: "entryDelete"; pageId: string; entryId: string }
    | { kind: "entryLock"; pageId: string; entryId: string; locked: boolean }
    | { kind: "entryKeep"; pageId: string; entryId: string; preserve: boolean }
    | { kind: "entryRelease"; pageId: string; entryId: string }
    | { kind: "relationshipAdd"; pageId: string; target: MemoryRelationshipTarget; standing: string }
    | {
          kind: "relationshipEdit";
          pageId: string;
          relationshipId: string;
          standing?: string;
          target?: MemoryRelationshipTarget;
      }
    | { kind: "relationshipDelete"; pageId: string; relationshipId: string }
    | { kind: "relationshipLock"; pageId: string; relationshipId: string; locked: boolean }
    | { kind: "relationshipKeep"; pageId: string; relationshipId: string; preserve: boolean }
    | { kind: "relationshipRelease"; pageId: string; relationshipId: string }
    | {
          kind: "page";
          pageId: string;
          contextMode?: MemoryContextMode;
          grade?: number | null;
          placePageId?: string | null;
          links?: string[];
      }
    | {
          kind: "thread";
          threadId: string;
          title?: string;
          state?: MemoryThreadState;
          reminder?: "never" | "on" | { from: string };
      }
    | { kind: "threadAdd"; title: string; who: string[]; reminder?: { from: string } }
    | { kind: "eventText"; eventId: string; title: string; summary: string }
    | { kind: "eventRelease"; eventId: string }
    | { kind: "event"; eventId: string; repair: "rerecord" | "retract" }
    | { kind: "event"; eventId: string; repair: "keep"; state: string }
    | { kind: "event"; eventId: string; repair: "keepGreeting"; greeting: MemoryGreetingSource };

/** The edit route's answer: the record as it now stands, with the revision the next edit names. */
export type StructuredMemoryEditAnswer = { revision: string } & (
    | { kind: "pages"; data: MemoryPage }
    | { kind: "threads"; data: MemoryThread }
    | { kind: "events"; data: MemoryEvent }
    | { kind: "facts"; data: MemoryFact | null }
);

/**
 * The revert route's answer: the page as it now stands, with the revision the next edit names, whether this
 * call undid the change, and how many events recorded after it stay. A change a person already undid answers
 * `reverted: false`, which is what a repeat finds.
 */
export type StructuredMemoryRevertAnswer = {
    revision: string;
    data: MemoryPage;
    reverted: boolean;
    laterEvents: number;
};

/**
 * What a person can do to a page as a whole, one tool per request (`structured/pages.ts`). The tab names
 * pages, headings, and aliases, never a record. `trash` keeps the page by id with everything on it, out of
 * every list; `untrash` brings it back; `purge` removes a trashed page for good. `merge` folds `sourceId`
 * into `targetId`, a live page of the same type, and trashes the source; `split` moves `headings`, a strict
 * subset of the page's, and `aliases`, a subset of its own, to a new page of its type titled `title`.
 * `rename` changes the title and keeps the old one as an alias; `aliases` replaces the alias list.
 * Both preserve the person's naming through a rebuild. The scene page takes none of them.
 * `create` names no existing page: it makes a page of `type`, a note when absent, with user naming and
 * one user-corrected section, preserving both through a rebuild, and a `create` history entry with no
 * event or evidence. Notes take free headings. Other page types require a standard prose slot from
 * `allowedProseSlots(type)` (`CHARACTER_PROSE_SLOTS` for a character). The writer finds the page by
 * its type and name, so it patches this page instead of making another.
 */
export type StructuredMemoryPageTool =
    | { kind: "create"; type?: MemoryCreatablePageType; title: string; heading: string; body: string }
    | { kind: "trash"; pageId: string }
    | { kind: "untrash"; pageId: string }
    | { kind: "purge"; pageId: string }
    | { kind: "rename"; pageId: string; title: string }
    | { kind: "aliases"; pageId: string; aliases: string[] }
    | { kind: "merge"; sourceId: string; targetId: string }
    | { kind: "split"; pageId: string; headings: string[]; title: string; aliases: string[] };

/**
 * The page tools route's answer: the revision the next edit names, and the page the tab shows now: the
 * created, trashed, restored, or merged-into page, a split's new page, or null after a purge.
 */
export type StructuredMemoryPageToolAnswer = { revision: string; data: MemoryPage | null };

/** The version the package's `timeline.md` and `threads.md` name; a package before `threads.md` is 1. */
export const MEMORY_PACKAGE_VERSION = 3;

/** One file of a Markdown package as the import route takes it: its path in the zip, and its text. */
export type StructuredMemoryImportFile = { path: string; text: string };

/**
 * Why a package file, or one event of the timeline, stays out of an import. `missingThreads` is the one
 * notice: a package before `threads.md` imports with its events' thread references dropped.
 */
export const MEMORY_IMPORT_REFUSALS = [
    "unknownFile",
    "unreadable",
    "newerVersion",
    "shape",
    "invalidId",
    "duplicateId",
    "secondScene",
    "tooLarge",
    "missingThreads",
] as const;
export type MemoryImportRefusalReason = (typeof MEMORY_IMPORT_REFUSALS)[number];

/** One refused file, `timeline.md#<event id>` for one event of the timeline, with what it got wrong. */
export type StructuredMemoryImportRefusal = { file: string; reason: MemoryImportRefusalReason; detail?: string };

/**
 * The import route's answer: the chat's memory revision, what one write took, or false when nothing was
 * written because the chat holds a row of any kind, waits for a person's choice on its HypaV3 summaries,
 * or the files hold no record, and what each refused file got wrong, in either case.
 */
export type StructuredMemoryImportAnswer = {
    revision: string;
    imported: { pages: number; events: number; threads: number; facts: number } | false;
    refusals: StructuredMemoryImportRefusal[];
};

/**
 * The inherit route returns the new chat's memory revision and whether any live page, event, thread or
 * fact crossed from the source chat. A target that already holds a row inherits nothing. Copying an
 * adoption decline alone leaves `inherited` false.
 */
export type StructuredMemoryInheritAnswer = { revision: string; inherited: boolean };

/**
 * The adopt route's answer: the chat's memory revision, the events this call wrote, and how many of them
 * it stored stale. Both are 0 when the chat already holds a record, which is what a repeat finds, when it
 * declined, or when nothing is adoptable.
 */
export type StructuredMemoryAdoptAnswer = { revision: string; adopted: number; stale: number };

/**
 * The decline route's answer: the chat's memory revision, and whether this call declined. Only a chat that
 * waits for that choice does, so a repeat answers false.
 */
export type StructuredMemoryDeclineAnswer = { revision: string; declined: boolean };

/** The most retracted events one request of the remove route names. */
export const MEMORY_REMOVE_EVENTS_MAX = 200;

/**
 * The remove route's answer: the revision the next edit names, and how many retracted events this call
 * removed for good. An id that names no event counts for nothing, which is what a repeat finds.
 */
export type StructuredMemoryRemoveEventsAnswer = { revision: string; removed: number };

/**
 * Whether `event` descends from an adoption: the adopted summary itself, or an event rebuilt over one.
 * While any event of a chat does, its stored HypaV3 summaries are the ones a reset empties.
 */
export function memoryEventAdoptedLineage({
    writerRun,
    adoptedSummaries,
}: Pick<MemoryEvent, "writerRun" | "adoptedSummaries">): boolean {
    return writerRun === ADOPTED_WRITER_RUN || adoptedSummaries === true;
}

/**
 * The reset route's answer: the chat's revision, not its memory revision, because a reset writes the chat,
 * and whether this call emptied its stored summaries.
 */
export type StructuredMemoryResetAnswer = { chatRevision: string; reset: boolean };

/**
 * One round of the threads route, which a chat file reads beside the package rounds, in ascending storage
 * seq order. Cursor is the inclusive starting seq (0 starts the list). `next` is the first unserved seq,
 * or null when the list is done.
 */
export type StructuredMemoryThreadsRound = {
    revision: string;
    threads: MemoryThread[];
    next: number | null;
    rebuild: StructuredMemoryRebuild | null;
};

export type StructuredMemoryFactsRound = {
    revision: string;
    facts: MemoryFact[];
    /** Scene participant page IDs when requested on the first round. */
    sceneParticipants?: string[];
    next: number | null;
    rebuild: StructuredMemoryRebuild | null;
};

/** What a chat file holds of a chat's memory. Never a run: a run holds a whole prompt, and a file can be passed on. */
export type StructuredMemoryFileRecords = {
    pages: MemoryPage[];
    events: MemoryEvent[];
    threads: MemoryThread[];
    facts?: MemoryFact[];
};

/**
 * One chat's entry in the optional `structuredMemory` list of an exported `risuChat` or `risuAllChats` file.
 * The list sits beside the file's `data`, not in a chat, so a build that does not know it ignores it and no
 * chat stores it. `chatId` is the chat's id in the file. A chat with no live or trashed page, event,
 * thread or fact has no entry.
 */
export type StructuredMemoryFileEntry = StructuredMemoryFileRecords & { chatId: string };

/** The default body cap of the restore route: a stored record alone may reach one read round. */
export const MEMORY_RESTORE_BODY_BYTES = 2 * MAX_READ_RESPONSE_BYTES;

/**
 * The restore route's answer: the chat's memory revision, and whether this call wrote the records. It did
 * not when the chat already holds a row of any kind, or when the request held no record.
 */
export type StructuredMemoryRestoreAnswer = { revision: string; restored: boolean };

/** The most runs one round of the runs route holds, however small they are. */
export const MEMORY_RUNS_ROUND_ROWS = 50;

/** The most chats one request of the revisions route names. */
export const MEMORY_REVISION_CHATS_MAX = 2000;

/** The most projections one plugin read fetches, one after another (`src/ts/plugins/apiV3/v3.svelte.ts`). */
export const MEMORY_PROJECTIONS_PER_READ = 8;

/** The bound of one plugin read's refresh, which the read waits for: `authFetch` has none of its own. */
export const MEMORY_REFRESH_DEADLINE_MS = 5000;

/**
 * How long a chat's check stands from its answer, failed or not: a read inside it takes what is held. A
 * `display` handler reads on every rendered row and streamed render, and these requests count against a
 * rate limit the whole app shares.
 */
export const MEMORY_RECHECK_WINDOW_MS = 2000;

/**
 * The revisions route's answer, in the order the request named the chats: each chat's memory revision, or
 * null for a chat a whole read leaves as stored, so that it holds no projection.
 */
export type StructuredMemoryRevisionsAnswer = { revisions: (string | null)[] };

/**
 * A `hypaV3Data` that carries a seal (`sealHypaV3Data`). `structuredMemoryRevision` is the memory revision
 * the value was read at, on any value a read answers, so a whole read gives a tab its own baseline.
 * The tab keeps no independent memory token: `src/ts/storage/chatStore.svelte.ts` reads it from this value.
 */
export type SealedHypaV3Data = SerializableHypaV3Data & {
    structuredMemoryProjection: string;
    structuredMemoryRevision?: string;
};

/**
 * The projection route's answer: the chat's memory revision and its projection, as a whole read would
 * overlay it. `hypaV3Data` is null for a chat that read leaves as stored. Both are null under another
 * algorithm, which reads no memory table.
 */
export type StructuredMemoryProjectionAnswer = { revision: string | null; hypaV3Data: SealedHypaV3Data | null };

/** A run as the runs route answers it: the record without what only a retry reads. */
export type StructuredMemoryLogRun = Omit<MemoryRun, "input" | "settingsFingerprint" | "analysisFingerprint">;

/** Totals over a chat's stored runs; stage totals cover only runs carrying stage usage. */
export interface StructuredMemoryRunsSummary {
    totalRuns: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    failedRuns: number;
    deferredRuns: number;
    detailedRuns: number;
    byKind: Partial<Record<MemoryRunKind, { runs: number; inputTokens: number; outputTokens: number }>>;
    byStage: Partial<Record<MemoryUsageStage, { calls: number; inputTokens: number; outputTokens: number }>>;
}

/**
 * One round of the runs route, newest first. Cursor 0 starts at the newest run; otherwise it is the
 * inclusive starting storage seq, descending. `total` counts the chat's runs, and `next` is the first
 * unserved older seq, or null when the list is done.
 */
export type StructuredMemoryRunsRound = {
    revision: string;
    /** Cumulative run receipt evictions for the chat's Log. */
    logGeneration: number;
    total: number;
    runs: StructuredMemoryLogRun[];
    next: number | null;
    summary?: StructuredMemoryRunsSummary | "unavailable";
};

export type StructuredMemoryRunDetail = Pick<StructuredMemoryRunsRound, "revision" | "logGeneration"> & {
    run: Omit<StructuredMemoryLogRun, "patches" | "patchInput">;
};

/** Persisted slot omission codes. Append new values; never rename existing values. */
export const MEMORY_SLOT_OMISSION_REASONS = ["not-matched", "empty", "filtered", "cold", "budget"] as const;
export type MemorySlotOmissionReason = (typeof MEMORY_SLOT_OMISSION_REASONS)[number];

/** Persisted events-lane decisions. Append new values; never rename existing values. */
export const MEMORY_EVENTS_STATUSES = [
    "off",
    "open",
    "closed",
    "no-match",
    "embedding-cold",
    "embedding-failed",
] as const;
export type MemoryEventsStatus = (typeof MEMORY_EVENTS_STATUSES)[number];

/** One record a send included. */
export interface MemoryManifestItem {
    id: string;
    kind: MemoryManifestItemKind;
    lane: MemoryManifestLane;
    /** Why the lane selected it. */
    reason: string;
    tokens: number;
    /** An entry that held the item's tag after scripts and `editRequest` is in the final prompt. */
    verified: boolean;
    /** Stored character sections rendered for this send, without any section text. */
    slots?: {
        included: readonly CharacterSectionSlot[];
        omitted?: Readonly<Partial<Record<CharacterSectionSlot, MemorySlotOmissionReason>>>;
    };
}

/** The records one send included; candidates it left out are kept apart and are not items. */
export interface MemoryManifest {
    items: readonly MemoryManifestItem[];
}

/**
 * `String.prototype.toWellFormed`, which the server's `es2023` lib does not declare: under `u` a pair
 * reads as one code point, so only a lone surrogate matches.
 */
const wellFormed = (text: string) => text.replace(/\p{Cs}/gu, "�");

/**
 * An item's tag in the memory card, which is how a send finds the item's entries before taking it out.
 * Encoding keeps spaces and brackets in a resource id out of the tag syntax and leaves a UUID unchanged.
 * `wellFormed` also prevents `encodeURIComponent` from throwing on malformed input with lone surrogates.
 */
export function itemTag({ lane, id }: Pick<MemoryManifestItem, "lane" | "id">): string {
    const encoded = encodeURIComponent(wellFormed(id));
    return lane === "flow" ? `[m:flow:${encoded}]` : `[m:${encoded}]`;
}

/**
 * A fragmented item's tag on the memory card. `encodeURIComponent` encodes `#` as `%23`, so the
 * `#<fragment>` suffix can never collide with any resource id or an unfragmented `itemTag`.
 */
export function itemFragmentTag({ lane, id }: Pick<MemoryManifestItem, "lane" | "id">, fragment: string): string {
    const encoded = encodeURIComponent(wellFormed(id));
    return lane === "flow" ? `[m:flow:${encoded}#${fragment}]` : `[m:${encoded}#${fragment}]`;
}

/**
 * The events as `hypaV3Data`, for readers that know only that shape: each active event, in the given
 * order, as one summary. Retracted and stale events are left out, as they are of the prompt. A summary
 * cites the greeting with a leading null memo. A summary is important when its event is pinned or graded `importantEventGrade` or above.
 *
 * `metrics` come from `manifest` and are absent without one. They count only the events the send
 * verifiably used, by position in the returned `summaries`: `flow` as recent, `events` as similar, and
 * an event in both lanes in both lists. `lastImportantSummaries` and `lastRandomSummaries` stay empty:
 * a metric records why the send selected a record, no lane selects by importance, and a pin set after
 * the send must not rewrite that. No lane selects at random either; `lastDeferredSummaries` is absent.
 */
export function projectHypaV3Data(
    events: readonly MemoryEvent[],
    manifest?: MemoryManifest | null,
): SerializableHypaV3Data {
    const flowIds = new Set<string>();
    const eventsLaneIds = new Set<string>();
    for (const item of manifest?.items ?? []) {
        if (item.kind !== "event" || !item.verified) {
            continue;
        }
        if (item.lane === "flow") {
            flowIds.add(item.id);
        } else if (item.lane === "events") {
            eventsLaneIds.add(item.id);
        }
    }

    const summaries: SerializableSummary[] = [];
    const lastRecentSummaries: number[] = [];
    const lastSimilarSummaries: number[] = [];
    for (const event of events) {
        if (event.status !== "active") {
            continue;
        }
        if (flowIds.has(event.id)) {
            lastRecentSummaries.push(summaries.length);
        }
        if (eventsLaneIds.has(event.id)) {
            lastSimilarSummaries.push(summaries.length);
        }
        summaries.push({
            text: event.summary,
            chatMemos: [
                ...(storedMemoryGreeting(event.greeting) ? [null] : []),
                ...storedMemorySources(event.sources).map(({ messageId }) => messageId),
            ],
            isImportant:
                event.pinned === true ||
                (event.grade !== undefined && event.grade >= STRUCTURED_MEMORY_LIMITS.importantEventGrade),
        });
    }

    if (!manifest) {
        return { summaries };
    }
    return {
        summaries,
        metrics: {
            lastImportantSummaries: [],
            lastRecentSummaries,
            lastSimilarSummaries,
            lastRandomSummaries: [],
        },
    };
}

/**
 * Whether a stored `hypaV3Data` owns the field: it holds a summary. An empty value says nothing of a
 * chat's memory: opening the HypaV3 modal stores one, and its Reset leaves one
 * (`src/lib/Others/HypaV3Modal.svelte`). A chat's records take over from an empty value as if the field
 * were absent. The structured memory reset in `server/src/routes/structuredMemory.ts` unsets the field.
 */
export function hypaV3DataHoldsSummaries(value: unknown): boolean {
    return isPlainObject(value) && Array.isArray(value.summaries) && value.summaries.length > 0;
}

/** A 53-bit cyrb hash of `text`, in base 36: it tells values apart, and proves nothing about who wrote one. */
function stringDigest(text: string): string {
    let high = 0xdeadbeef;
    let low = 0x41c6ce57;
    for (let index = 0; index < text.length; index++) {
        const unit = text.charCodeAt(index);
        high = Math.imul(high ^ unit, 2654435761);
        low = Math.imul(low ^ unit, 1597334677);
    }
    high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
    low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
    return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36);
}

/** `value` as JSON with every object's keys sorted, so rebuilding an object in another order changes nothing. */
function sortedJson(value: unknown): string {
    return JSON.stringify(value, (_key, entry: unknown) =>
        isPlainObject(entry)
            ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
            : entry,
    );
}

/** The seal of a `hypaV3Data` value: its version and the digest of the whole value but the seal itself. */
function hypaV3Seal(value: Record<string, unknown>): string {
    const { structuredMemoryProjection: _seal, ...fields } = value;
    return `1:${stringDigest(sortedJson(fields))}`;
}

/**
 * `value` with a seal, which tells a tab it holds a projection, and with the memory `revision` it was read
 * at, when the caller gives one. The digest covers every field but the seal, the revision included, so a
 * change to any of them shows, whichever field it is. Only here does a value gain a revision: a projection
 * as such, which the upstream export writes, holds none.
 */
export function sealHypaV3Data(value: SerializableHypaV3Data, revision?: string): SealedHypaV3Data {
    const fields = revision === undefined ? value : { ...value, structuredMemoryRevision: revision };
    return { ...fields, structuredMemoryProjection: hypaV3Seal({ ...fields }) };
}

/** Whether `value` carries a seal, intact or not: such a value is a projection and is never stored. */
export function isSealedHypaV3Data(value: unknown): boolean {
    return isPlainObject(value) && Object.hasOwn(value, "structuredMemoryProjection");
}

/** The memory revision a sealed `value` was read at, undefined for a value that holds none. */
export function sealedHypaV3DataRevision(value: unknown): string | undefined {
    if (!isSealedHypaV3Data(value)) {
        return undefined;
    }
    const { structuredMemoryRevision: revision } = value as Record<string, unknown>;
    return typeof revision === "string" ? revision : undefined;
}

/** Whether `value` is a projection as a read answered it: sealed, with nothing changed since. */
export function sealedHypaV3DataIntact(value: unknown): boolean {
    return (
        isSealedHypaV3Data(value) &&
        (value as Record<string, unknown>).structuredMemoryProjection === hypaV3Seal(value as Record<string, unknown>)
    );
}

/** A record's grade: the sum of its axes, none without them. */
export function memoryGrade(axes: MemoryAxes | undefined): number | undefined {
    return axes ? axes.persistence + axes.change + axes.reach : undefined;
}

/**
 * Whether a thread in `state` is ended (`done` or `cancelled`). The writer gives it no more transitions
 * (`endedThread` in `server/src/prompt/memory/structured/analysis.ts`); only a person's edit through
 * `applyThreadEdit` in `server/src/prompt/memory/structured/edits.ts` can reopen it.
 */
export function memoryThreadEnded(state: MemoryThreadState): boolean {
    return state === "done" || state === "cancelled";
}

/** How many runs at the end of `runs` failed, recorded ones ending the count; others say nothing. */
function trailingFailures(runs: readonly Pick<MemoryRun, "result" | "kind">[]): number {
    let failures = 0;
    for (let index = runs.length - 1; index >= 0; index--) {
        if (!isWriterRun(runs[index])) continue;
        if (runs[index].result === "recorded") break;
        if (runs[index].result === "failed") {
            failures++;
        }
    }
    return failures;
}

/** Whether automatic recording is paused: `consecutiveFailures` failed runs at the end of `runs`. */
export function writerPaused(runs: readonly Pick<MemoryRun, "result" | "kind">[]): boolean {
    return trailingFailures(runs) >= STRUCTURED_MEMORY_LIMITS.consecutiveFailures;
}

/**
 * Whether the writer's newest finished run failed: the newest `recorded` or `failed` one decides, and a
 * skipped or pending run says nothing about the writer. A send's report and the health routes share it.
 */
export function writerFailing(runs: readonly Pick<MemoryRun, "result" | "kind">[]): boolean {
    return (
        runs.findLast((run) => isWriterRun(run) && (run.result === "recorded" || run.result === "failed"))?.result ===
        "failed"
    );
}

/** Older runs without a kind are recordings too. */
export function isWriterRun(run: Pick<MemoryRun, "kind">): boolean {
    return run.kind === undefined || run.kind === "record";
}

/** Whether the writer reads a message's text; unread messages still belong to their window's sources. */
export function memoryWriterReads(
    message: Pick<Message, "role">,
    settings: Partial<Pick<StructuredMemorySettings, "omitUserMessages">>,
): boolean {
    return settings.omitUserMessages !== true || message.role !== "user";
}

/** Why the preset's screening keeps a reply out of the writer's windows; the Coverage view's reason codes. */
export type MemoryScreenReason = "screenedRefusal" | "screenedFormat";

/**
 * Whether `screening` keeps `message` out of everything the writer records, and as what: a reply whose
 * stored text holds one of the `refusal` texts, else one of the `format` texts, compared without case.
 * Only a reply is screened, and nothing is stored: each read decides again from the lists and the text
 * as they stand, so a list change takes effect on the next read. The raw text stays in the prompt.
 */
export function memoryScreenReason(
    message: Pick<Message, "role" | "data">,
    screening: StructuredMemorySettings["screening"],
): MemoryScreenReason | null {
    if (message.role !== "char" || (screening.refusal.length === 0 && screening.format.length === 0)) {
        return null;
    }
    const text = message.data.toLowerCase();
    const holds = (needle: string) => needle !== "" && text.includes(needle.toLowerCase());
    if (screening.refusal.some(holds)) {
        return "screenedRefusal";
    }
    return screening.format.some(holds) ? "screenedFormat" : null;
}

/**
 * One prompt history entry; a send lists them oldest first, from the greeting on, so no example or
 * new-chat marker is among them, and results address them by index.
 *
 * `role` is the stored message's, because assembly can rewrite a prompt entry's role under `sendName`.
 * Undefined means no stored message stands behind the entry. `messageId` is the
 * message's `chatId`, undefined on the greeting too. Its `greeting` marker identifies that entry even
 * when its stored text is empty and cannot be cited. `text` is the entry's processed content, so
 * evidence quotes what the prompt would have shown, with a user's scripts applied.
 *
 * A stored message absent from the list (disabled, or before an `allBefore`) is just not in this send.
 */
export type ReadEntry = {
    messageId: string | undefined;
    role: Message["role"] | undefined;
    text: string;
    /** Present only on the greeting entry; null means its stored text cannot be cited. */
    greeting?: MemoryGreetingSource | null;
};

/** The greeting's evidence key. A resource/message id cannot be ".", so excerpt tags never collide. */
export const MEMORY_GREETING_EVIDENCE_ID = ".";

/** What covered history may leave the prompt, independently of whether a greeting citation still matches. */
export type MemoryCoverage = { messages: ReadonlySet<string>; greeting: boolean };

/** The entries from `start` on stay raw; `dropped` holds the indices before it that an event covers. */
export type RawWindow = { start: number; dropped: ReadonlySet<number> };

/** Whether an event stands in for the messages it cites: a retracted, stale, or suppressed one never does. */
export function memoryEventCovers({ status, suppressed }: Pick<MemoryEvent, "status" | "suppressed">): boolean {
    return status === "active" && !suppressed;
}

/**
 * The event fields prompt selection needs. Older records may omit key lines and participants.
 * Reject damaged knowers lists so a private fact cannot be read as common knowledge.
 */
export function memoryEventHasReadableFields(event: unknown): boolean {
    return (
        isPlainObject(event) &&
        typeof event.summary === "string" &&
        Array.isArray(event.knowledge) &&
        event.knowledge.every(
            (item) =>
                isPlainObject(item) &&
                typeof item.pageId === "string" &&
                typeof item.fact === "string" &&
                MEMORY_KNOWLEDGE_STANCES.some((stance) => stance === item.stance) &&
                (item.knowers === undefined ||
                    (Array.isArray(item.knowers) && item.knowers.every((id) => typeof id === "string"))),
        ) &&
        Array.isArray(event.sources) &&
        (event.keyLines === undefined ||
            (Array.isArray(event.keyLines) &&
                event.keyLines.every(
                    (line) => isPlainObject(line) && typeof line.text === "string" && typeof line.speaker === "string",
                ))) &&
        (event.participants === undefined || Array.isArray(event.participants))
    );
}

/**
 * Messages and the greeting may leave the prompt when a readable, active, unsuppressed event cites
 * them. A greeting citation covers even after the chat changes its greeting; matching only gates excerpts.
 * A source entry that is not an object is skipped; the event's other sources still cover their messages.
 */
export function coveredMessages(events: readonly MemoryEvent[]): MemoryCoverage {
    const covered = new Set<string>();
    let greeting = false;
    for (const event of events) {
        if (memoryEventHasReadableFields(event) && memoryEventCovers(event)) {
            greeting ||= storedMemoryGreeting(event.greeting) !== null;
            for (const source of event.sources) {
                if (isPlainObject(source)) covered.add(source.messageId);
            }
        }
    }
    return { messages: covered, greeting };
}

/** Coverage needs only the presence of text to count a reply as a turn. */
export type CoverageWindowEntry = Omit<ReadEntry, "text"> & { hasText: boolean };

/**
 * The raw window over `entries`. Walking back, the assistant message past the last `windowTurns` closes
 * the window at the entry after it; with no such message, every entry stays. A `char` entry counts only
 * with text, and the role is the stored message's. The greeting never counts as a turn; outside the
 * window it leaves only when covered, including a changed or now-empty greeting.
 */
export function rawWindow(
    entries: readonly (ReadEntry | CoverageWindowEntry)[],
    { windowTurns, covered }: Pick<StructuredMemorySettings, "windowTurns"> & { covered: MemoryCoverage },
): RawWindow {
    let start = 0;
    let turns = 0;
    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index];
        if (entry.greeting !== undefined || entry.role !== "char") continue;
        const hasText = "hasText" in entry ? entry.hasText : entry.text.trim() !== "";
        if (hasText && ++turns > windowTurns) {
            start = index + 1;
            break;
        }
    }
    const dropped = new Set<number>();
    for (let index = 0; index < start; index++) {
        const { messageId, greeting } = entries[index];
        if (greeting !== undefined ? covered.greeting : messageId !== undefined && covered.messages.has(messageId)) {
            dropped.add(index);
        }
    }
    return { start, dropped };
}

/** The group member attributed to a memory source; an absent or empty `saying` names no member. */
export function memorySourceSpeaker(message: { saying?: unknown }): string | null {
    return typeof message.saying === "string" && message.saying !== "" ? message.saying : null;
}

/**
 * A message's `data` as memory reads it: without its `{{comment::...}}` and `{{hidden_key::...}}` calls, which the
 * stored message keeps, then `withoutMarkup`. A note added to an old message changes no source hash.
 */
export function memorySourceText(data: string): string {
    return withoutMarkup(withoutHiddenCalls(data));
}

/**
 * `data` without display markup: HTML tags and comments removed with their inner text kept,
 * runs of blank lines collapsed to one, and the ends trimmed, so display markup a plugin adds (an
 * illustration block) neither changes a source's hash nor reaches the writer's prompt. A `<` not
 * followed by a letter, `/` or `!`, or with no `>` after it, stays (`a < b`). The scan is linear
 * and does not parse HTML: text shaped like a tag, such
 * as `<Name>`, is removed too, `<br>` joins its lines, and a `>` inside a quoted attribute ends the tag
 * early. Entities and CBS outside tags stay as written.
 */
function withoutMarkup(data: string): string {
    const parts: string[] = [];
    let copied = 0;
    let cursor = 0;
    let commentsExhausted = false;
    while ((cursor = data.indexOf("<", cursor)) !== -1) {
        let end = -1;
        if (!commentsExhausted && data.startsWith("<!--", cursor)) {
            const close = data.indexOf("-->", cursor + 4);
            if (close !== -1) {
                end = close + 3;
            } else {
                // No later opener can close either; searching each suffix would be quadratic.
                commentsExhausted = true;
            }
        }
        if (end === -1 && /[A-Za-z/!]/.test(data.charAt(cursor + 1))) {
            let next = cursor + 2;
            while (next < data.length && data[next] !== "<" && data[next] !== ">") {
                next++;
            }
            if (data[next] === ">") {
                end = next + 1;
            } else {
                cursor = next;
                continue;
            }
        }
        if (end === -1) {
            cursor++;
        } else {
            parts.push(data.slice(copied, cursor));
            copied = cursor = end;
        }
    }
    parts.push(data.slice(copied));
    return parts
        .join("")
        .replace(/\n(?:[ \t\r]*\n){2,}/g, "\n\n")
        .trim();
}

/** A source hash's version: what memory reads of a message under it. */
export type MemorySourceHashVersion = 1 | 2 | 3;

/** New hashes use version 3; a stored `v2:` hash keeps version 2, and one without a recognized prefix version 1. */
export function memorySourceHashVersion(hash?: string): MemorySourceHashVersion {
    if (typeof hash !== "string" || hash.startsWith("v3:")) {
        return 3;
    }
    return hash.startsWith("v2:") ? 2 : 1;
}

/**
 * What a source hash of `version` reads of a message, as the JSON array both hashers digest: version 1
 * role and `data`, version 2 also the normalized speaker, version 3 the speaker and `memorySourceText`
 * of `data` in place of the raw text.
 */
export function memorySourceHashFields(
    message: { role: unknown; data: string; saying?: unknown },
    version: MemorySourceHashVersion,
): string {
    const fields =
        version === 1
            ? [message.role, message.data]
            : [
                  message.role,
                  version === 2 ? message.data : memorySourceText(message.data),
                  memorySourceSpeaker(message),
              ];
    return JSON.stringify(fields);
}

/** A digest under `version` with its prefix: version 1 hashes are bare. */
export function memorySourceHashOf(hex: string, version: MemorySourceHashVersion): string {
    return version === 1 ? hex : `v${version}:${hex}`;
}

/**
 * A stored source list as sources, because the store does not check a record's shape. What is not an
 * object with a string `messageId` is no source, as the coverage route reads it, and a source without
 * a whole anchor reads as unanchored, so it forces its event `stale` rather than passing unchecked.
 */
export function storedMemorySources(stored: unknown): MemorySource[] {
    if (!Array.isArray(stored)) {
        return [];
    }
    return stored.flatMap((source): MemorySource[] => {
        if (!isPlainObject(source) || typeof source.messageId !== "string") {
            return [];
        }
        const { messageId, hash, index } = source;
        return typeof hash === "string" && Number.isSafeInteger(index)
            ? [{ messageId, hash, index: index as number }]
            : [{ messageId, hash: null, index: null }];
    });
}

/** What the anchor rules read of a chat: its messages, where each id sits, and the caller's hash. */
type MessageAnchors<M> = {
    messageAt: (position: number) => M;
    positions: ReadonlyMap<string, number>;
    hashOf: (message: M, like?: string) => string;
};

/** Built once for a list of events, so a long chat's lookups stay cheap. */
function messageAnchors<M extends Pick<Message, "chatId">>(
    messages: readonly M[] | ReadonlyMap<number, M>,
    hashOf: (message: M, like?: string) => string,
): MessageAnchors<M> {
    const positions = new Map<string, number>();
    messages.forEach(({ chatId }: M, index: number) => {
        if (chatId !== undefined) {
            positions.set(chatId, index);
        }
    });
    const messageAt =
        "get" in messages ? (position: number) => messages.get(position)! : (position: number) => messages[position];
    return { messageAt, positions, hashOf };
}

const isAnchored = (source: MemorySource): source is MemoryAnchoredSource => source.hash !== null;

/**
 * Why `sources` no longer read from `messages`, or null when they do. The two sides hash a message
 * differently, so each passes its own `hashOf`.
 *
 * The first that holds: `missing`, a source is unanchored or its message is not in the list; `changed`,
 * a source's hash is not its message's. Then the sources in list order, which is append order (a repeat
 * appends sources captured at a later time, so a stored `index` says nothing of their order), each id
 * once, each against the one before it: `moved`, its position is lower; `inserted`, the gap is larger
 * than the stored gap, which counts only above 0.
 *
 * What moves every source alike is not stale: a message deleted or inserted before the event, or a
 * whole block moved. Neither is a smaller gap, which a removed message between them leaves, a disabled
 * source, which is still there with its hash, or a single source moved. The evidence is intact, and
 * every view uses current positions.
 */
function staleReasonOf<M>(
    sources: readonly MemorySource[],
    { messageAt, positions, hashOf }: MessageAnchors<M>,
): MemoryStaleReason | null {
    const anchored = sources.filter(isAnchored);
    if (anchored.length < sources.length || anchored.some(({ messageId }) => !positions.has(messageId))) {
        return "missing";
    }
    if (anchored.some(({ messageId, hash }) => hashOf(messageAt(positions.get(messageId)!), hash) !== hash)) {
        return "changed";
    }
    const seen = new Set<string>();
    let previous: { position: number; index: number } | undefined;
    for (const { messageId, index } of anchored) {
        if (seen.has(messageId)) {
            continue;
        }
        seen.add(messageId);
        const position = positions.get(messageId)!;
        if (previous) {
            const storedGap = index - previous.index;
            if (position < previous.position) {
                return "moved";
            }
            if (storedGap > 0 && position - previous.position > storedGap) {
                return "inserted";
            }
        }
        previous = { position, index };
    }
    return null;
}

function anchorStateOf<M>(sources: readonly MemorySource[], anchors: MessageAnchors<M>): string {
    let first: number | undefined;
    const parts = sources.map(({ messageId, hash }) => {
        const position = anchors.positions.get(messageId);
        if (position === undefined) {
            return [messageId];
        }
        first ??= position;
        return [messageId, anchors.hashOf(anchors.messageAt(position), hash ?? undefined), position - first];
    });
    return JSON.stringify(parts);
}

/**
 * What a person looks at when they keep an event, as one string: for each source in order, its id, its
 * message's hash under its stored source's version when there, and its position relative to the first
 * source present. An unanchored source uses the current hash version.
 * Hashes never read `generationInfo` and the position is relative, so a receipt or a shift of the whole
 * event leaves it alone.
 */
export function memoryAnchorState<M extends Pick<Message, "chatId">>(
    sources: unknown,
    messages: readonly M[],
    hashOf: (message: M, like?: string) => string,
): string {
    return anchorStateOf(storedMemorySources(sources), messageAnchors(messages, hashOf));
}

/**
 * `events` as `messages` leave them, on a copy: nothing is stored, and neither list is changed. An active
 * event with a stale reason (`staleReasonOf`) becomes a copy with `status: "stale"` and `staleReason`,
 * unless a person kept it in exactly the state it is in now (`keptState`). A retracted event, and one
 * stored `stale`, stay as they are, and so does every unaffected event: the same object.
 * A partial read can supply just the cited messages keyed by their relative transcript indexes, preserving gaps.
 */
export function reconcileMemoryEvents<
    E extends Pick<MemoryEvent, "status" | "sources" | "keptState">,
    M extends Pick<Message, "chatId">,
>(
    events: readonly E[],
    messages: readonly M[] | ReadonlyMap<number, M>,
    hashOf: (message: M, like?: string) => string,
): E[] {
    const anchors = messageAnchors(messages, hashOf);
    return events.map((event) => {
        if (event.status !== "active") {
            return event;
        }
        const sources = storedMemorySources(event.sources);
        const staleReason = staleReasonOf(sources, anchors);
        if (
            staleReason === null ||
            (event.keptState !== undefined && event.keptState === anchorStateOf(sources, anchors))
        ) {
            return event;
        }
        return { ...event, status: "stale", staleReason };
    });
}

/**
 * A re-record's newest eligible cited reply, or the greeting when no cited message remains readable.
 * A greeting-only recording needs a current solo greeting and an eligible anchor to confirm it; a
 * reset history never confirms one. A surviving user-only citation still cannot confirm a re-record.
 */
export function memoryRerecordTarget(
    sources: unknown,
    messages: readonly Pick<Message, "chatId" | "role" | "disabled">[],
    greeting: unknown = undefined,
    hasGreeting = false,
): { messageId: string } | { greeting: true } | null {
    const cited = new Set(storedMemorySources(sources).map(({ messageId }) => messageId));
    const eligible = eligibleHistory(messages);
    const newest = eligible.messages.findLast(({ chatId }) => chatId !== undefined && cited.has(chatId));
    if (newest) {
        return newest.role === "char" ? { messageId: newest.chatId! } : null;
    }
    return hasGreeting &&
        !eligible.reset &&
        storedMemoryGreeting(greeting) &&
        eligible.messages.some(({ chatId }) => chatId)
        ? { greeting: true }
        : null;
}

/** `value` when it is a member of `list`, else `undefined`. */
function memberOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
    return (list as readonly unknown[]).includes(value) ? (value as T) : undefined;
}

/** `value` when it is an integer in [`min`, `max`], else `fallback`. */
function integerIn(value: unknown, fallback: number, min: number, max = Infinity): number {
    return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

/** A finite number rounded down and clamped to the integer range; invalid values use the default. */
function clampedIntegerIn(value: unknown, fallback: number, min: number, max: number): number {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.floor(value)))
        : fallback;
}

/** The non-empty strings of `value`; empty when it is not an array. */
function textList(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string" && entry !== "") : [];
}

/** Inspect a bounded prefix even for a damaged preset. Shortening a phrase would exclude more replies. */
export function readScreeningList(value: unknown): { phrases: string[]; exceeded: boolean } {
    const phrases: string[] = [];
    if (!Array.isArray(value)) return { phrases, exceeded: false };
    const { screeningPhrasesPerList, screeningPhraseChars } = STRUCTURED_MEMORY_LIMITS;
    let exceeded = value.length > screeningPhrasesPerList;
    const length = Math.min(value.length, screeningPhrasesPerList);
    for (let i = 0; i < length; i++) {
        const entry = value[i];
        if (typeof entry !== "string" || !entry) continue;
        if (entry.length > screeningPhraseChars) exceeded = true;
        else phrases.push(entry);
    }
    return { phrases, exceeded };
}

function finiteIn(value: unknown, fallback: number, max: number): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(value, max)) : fallback;
}

function hundredthsIn(value: unknown, fallback: number, max: number): number {
    return Math.round(finiteIn(value, fallback, max) * 100) / 100;
}

/** Retention priority for a full holdbox. */
export function compareHeldCandidatePriority(a: MemoryHeldCandidate, b: MemoryHeldCandidate): number {
    return Number(!!a.dismissed) - Number(!!b.dismissed) || b.mentions - a.mentions || b.lastAt - a.lastAt;
}

/** Reads the bounded held entries from stored or transported data. */
export function normalizeHeldCandidates(raw: unknown): MemoryHeldCandidate[] {
    if (!Array.isArray(raw)) return [];
    const limits = STRUCTURED_MEMORY_LIMITS;
    const candidates: MemoryHeldCandidate[] = [];
    const ids = new Set<string>();
    for (const entry of raw) {
        if (!isPlainObject(entry) || !isValidResourceId(entry.id) || ids.has(entry.id)) continue;
        const type = memberOf(MEMORY_CREATABLE_PAGE_TYPES, entry.type);
        const title = typeof entry.title === "string" ? clampText(entry.title.trim(), limits.labelChars) : "";
        if (!type || !title) continue;
        ids.add(entry.id);
        const names = new Set([title.toLowerCase()]);
        const aliases: string[] = [];
        for (const value of textList(entry.aliases)) {
            const alias = clampText(value.trim(), limits.labelChars);
            const key = alias.toLowerCase();
            if (!alias || names.has(key)) continue;
            names.add(key);
            aliases.push(alias);
            if (aliases.length === limits.aliasesPerPage) break;
        }
        const lastConfidence = finiteIn(entry.lastConfidence, 0, 1);
        const firstAt = integerIn(entry.firstAt, 0, 0, Number.MAX_SAFE_INTEGER);
        candidates.push({
            id: entry.id,
            type,
            title,
            aliases,
            reason: typeof entry.reason === "string" ? clampText(entry.reason.trim(), limits.factChars) : "",
            bestConfidence: Math.max(lastConfidence, finiteIn(entry.bestConfidence, lastConfidence, 1)),
            lastConfidence,
            mentions: integerIn(entry.mentions, 1, 1, Number.MAX_SAFE_INTEGER),
            ...(isValidResourceId(entry.lastEventId) ? { lastEventId: entry.lastEventId } : {}),
            firstAt,
            lastAt: integerIn(entry.lastAt, firstAt, firstAt, Number.MAX_SAFE_INTEGER),
            ...(entry.dismissed === true ? { dismissed: true } : {}),
        });
    }
    return candidates.length > limits.heldCandidates
        ? candidates.sort(compareHeldCandidatePriority).slice(0, limits.heldCandidates)
        : candidates;
}

/**
 * Preset settings with every field filled: each is checked on its own, an invalid one takes its
 * default, and unknown keys are dropped. The result shares nothing with `input` or with another
 * result.
 */
export function normalizeStructuredMemorySettings(input: unknown): StructuredMemorySettings {
    return memorySettings(input, (value) => readScreeningList(value).phrases);
}

/** Keep legacy phrases available for editing and export, even when they are outside the screening limits. */
export function storedStructuredMemorySettings(input: unknown): StructuredMemorySettings {
    return memorySettings(input, textList);
}

function memorySettings(input: unknown, screeningList: (value: unknown) => string[]): StructuredMemorySettings {
    const source = isPlainObject(input) ? input : {};
    const stageProfiles = isPlainObject(source.stageProfiles) ? source.stageProfiles : {};
    const profileId = (stage: StructuredMemoryStage) => {
        const id = stageProfiles[stage];
        return typeof id === "string" && id.length <= MAX_RESOURCE_ID_LENGTH ? id : "";
    };
    const laneTargets = isPlainObject(source.laneTargets) ? source.laneTargets : {};
    const laneShares = isPlainObject(source.laneShares) ? source.laneShares : {};
    const share = (lane: keyof StructuredMemorySettings["laneShares"]) =>
        integerIn(laneShares[lane], Math.round(STRUCTURED_MEMORY_LANE_SHARES[lane] * 100), 0, 100);
    const screening = isPlainObject(source.screening) ? source.screening : {};
    const ratio = source.cadenceRatio;
    const limits = STRUCTURED_MEMORY_LIMITS;
    const heldAutoPromote = integerIn(source.heldAutoPromote, 0, 0);
    const softChars = integerIn(
        source.relationshipStandingSoftChars,
        limits.relationshipStandingSoftChars,
        limits.relationshipStandingSoftMin,
        limits.relationshipStandingSoftMax,
    );
    const hardChars = source.relationshipStandingHardChars;
    return {
        language: typeof source.language === "string" ? source.language : "",
        stageProfiles: {
            patch: profileId("patch"),
            compact: profileId("compact"),
            chapter: profileId("chapter"),
            review: profileId("review"),
        },
        writerTemperature: hundredthsIn(source.writerTemperature, 0, limits.writerTemperatureMax),
        patchBatchEvents: integerIn(source.patchBatchEvents, 3, 1, 10),
        patchFlushImportant: typeof source.patchFlushImportant === "boolean" ? source.patchFlushImportant : true,
        rebuildCompactOlder: typeof source.rebuildCompactOlder === "boolean" ? source.rebuildCompactOlder : true,
        rebuildRecentTurns: clampedIntegerIn(
            source.rebuildRecentTurns,
            limits.rebuildRecentTurns,
            limits.rebuildRecentTurnsMin,
            limits.rebuildRecentTurnsMax,
        ),
        rebuildOlderMaxTurns: clampedIntegerIn(
            source.rebuildOlderMaxTurns,
            limits.rebuildOlderMaxTurns,
            limits.rebuildOlderMaxTurnsMin,
            limits.rebuildOlderMaxTurnsMax,
        ),
        rebuildOlderMaxTokens: clampedIntegerIn(
            source.rebuildOlderMaxTokens,
            limits.rebuildOlderMaxTokens,
            limits.rebuildOlderMaxTokensMin,
            limits.rebuildOlderMaxTokensMax,
        ),
        relationshipStandingSoftChars: softChars,
        relationshipStandingHardChars:
            typeof hardChars === "number" &&
            Number.isInteger(hardChars) &&
            hardChars >= 1 &&
            hardChars <= limits.relationshipStandingHardMax
                ? Math.max(softChars, hardChars)
                : null,
        createConfidence: hundredthsIn(source.createConfidence, limits.createConfidence, 1),
        pageCandidates: integerIn(
            source.pageCandidates,
            limits.pageCandidates,
            limits.pageCandidatesMin,
            limits.pageCandidatesMax,
        ),
        heldAutoPromote: heldAutoPromote === 0 ? 0 : Math.max(2, Math.min(heldAutoPromote, limits.heldAutoPromoteMax)),
        cadence: memberOf(STRUCTURED_MEMORY_CADENCES, source.cadence) ?? "everyTurn",
        cadenceTurns: integerIn(source.cadenceTurns, 5, 1),
        cadenceTokens: integerIn(source.cadenceTokens, 4000, 1),
        cadenceRatio: typeof ratio === "number" && ratio > 0 && ratio < 1 ? ratio : 0.1,
        windowTurns: integerIn(source.windowTurns, 3, 1),
        flowEvents: integerIn(source.flowEvents, 8, 0),
        flowKeyLineEvents: integerIn(source.flowKeyLineEvents, 3, 0),
        laneSplit: memberOf(STRUCTURED_MEMORY_LANE_SPLITS, source.laneSplit) ?? "auto",
        laneTargets: {
            flow: integerIn(laneTargets.flow, 1500, 0),
            pages: integerIn(laneTargets.pages, 2000, 0),
            events: integerIn(laneTargets.events, 1500, 0),
            evidence: integerIn(laneTargets.evidence, 700, 0),
            threads: integerIn(laneTargets.threads, 300, 0),
        },
        laneShares: {
            flow: share("flow"),
            pages: share("pages"),
            events: share("events"),
            evidence: share("evidence"),
            threads: share("threads"),
        },
        requiredCap: integerIn(source.requiredCap, 1500, 1),
        dynamicCompaction: resolveDynamicCompactionPolicy(source.dynamicCompaction),
        screening: {
            refusal: screeningList(screening.refusal),
            format: screeningList(screening.format),
        },
        instructions: typeof source.instructions === "string" ? source.instructions : "",
        keyLineGuidance: typeof source.keyLineGuidance === "boolean" ? source.keyLineGuidance : false,
        omitUserMessages: typeof source.omitUserMessages === "boolean" ? source.omitUserMessages : false,
        fineTuning: typeof source.fineTuning === "boolean" ? source.fineTuning : false,
        analysisPrompt: typeof source.analysisPrompt === "string" ? source.analysisPrompt : "",
        patchPrompt: typeof source.patchPrompt === "string" ? source.patchPrompt : "",
        highlightMode: memberOf(STRUCTURED_MEMORY_HIGHLIGHT_MODES, source.highlightMode) ?? "important",
        highlightKinds: Array.isArray(source.highlightKinds)
            ? [
                  ...new Set(
                      source.highlightKinds.flatMap((kind) => memberOf(STRUCTURED_MEMORY_HIGHLIGHT_KINDS, kind) ?? []),
                  ),
              ]
            : ["create", "contradiction", "delete"],
        highlightChangeGrade: integerIn(source.highlightChangeGrade, 5, 0, STRUCTURED_MEMORY_LIMITS.gradeMax),
        eventsPerGroup: integerIn(
            source.eventsPerGroup,
            STRUCTURED_MEMORY_LIMITS.eventsPerGroup,
            STRUCTURED_MEMORY_LIMITS.eventsPerGroupMin,
            STRUCTURED_MEMORY_LIMITS.eventsPerGroupMax,
        ),
        threadReminderTurns: integerIn(
            source.threadReminderTurns,
            STRUCTURED_MEMORY_LIMITS.threadReminderTurns,
            0,
            STRUCTURED_MEMORY_LIMITS.threadReminderTurnsMax,
        ),
        chapterAuto: typeof source.chapterAuto === "boolean" ? source.chapterAuto : false,
    };
}

/** The send's lane targets, without changing the stored counts; a small maximum can floor a share to 0. */
export function resolveLaneTargets(
    settings: Pick<StructuredMemorySettings, "laneSplit" | "laneTargets" | "laneShares">,
    maximum: number,
): StructuredMemorySettings["laneTargets"] {
    if (settings.laneSplit === "manual") return { ...settings.laneTargets };
    const { laneShares } = settings;
    const target = (percent: number) => Math.floor((maximum * percent) / 100);
    return {
        flow: target(laneShares.flow),
        pages: target(laneShares.pages),
        events: target(laneShares.events),
        evidence: target(laneShares.evidence),
        threads: target(laneShares.threads),
    };
}

/**
 * Background warming has no send maximum: an embedding lane warms when its stored count (`manual`) or share
 * (`auto`) is above 0, even where a small maximum would floor its target to 0.
 */
export function structuredMemoryEmbeddingLanes(
    settings: Pick<StructuredMemorySettings, "laneSplit" | "laneTargets" | "laneShares">,
): {
    events: boolean;
    pages: boolean;
} {
    const stored = settings.laneSplit === "manual" ? settings.laneTargets : settings.laneShares;
    return { events: stored.events > 0, pages: stored.pages > 0 };
}

/** A chat's or its owner's writer language (`structuredMemoryLanguage`): a stored non-empty string, else none. */
export function structuredMemoryLanguageOverride(
    record: { structuredMemoryLanguage?: unknown } | undefined,
): string | undefined {
    const value = record?.structuredMemoryLanguage;
    return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The language the writer records a chat in: the chat's override, its owner's, the preset's, then the
 * app's. The writer and the panel's comparison with what a chat was recorded in read this one rule.
 */
export function structuredMemoryWriterLanguage(
    chat: { structuredMemoryLanguage?: unknown } | undefined,
    owner: { structuredMemoryLanguage?: unknown } | undefined,
    presetLanguage: string,
    appLanguage: string,
): string {
    return (
        structuredMemoryLanguageOverride(chat) ??
        structuredMemoryLanguageOverride(owner) ??
        (presetLanguage || appLanguage)
    );
}

/**
 * An owner's own writer instructions (`structuredMemoryInstructions`): the stored text trimmed and cut to
 * `ownerInstructionsChars`, else none for a blank or a value that is no string.
 */
export function structuredMemoryInstructionsOverride(
    owner: { structuredMemoryInstructions?: unknown } | undefined,
): string | undefined {
    const value = owner?.structuredMemoryInstructions;
    const text =
        typeof value === "string" ? clampText(value.trim(), STRUCTURED_MEMORY_LIMITS.ownerInstructionsChars) : "";
    return text === "" ? undefined : text;
}

/** A chat's highlight mode (`structuredMemoryHighlight`): a stored mode, else none. */
export function structuredMemoryHighlightOverride(
    chat: { structuredMemoryHighlight?: unknown } | undefined,
): StructuredMemoryHighlightMode | undefined {
    return memberOf(STRUCTURED_MEMORY_HIGHLIGHT_MODES, chat?.structuredMemoryHighlight);
}
