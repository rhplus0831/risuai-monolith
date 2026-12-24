// The contract of the dynamic section test device: seeded sequences of user actions run against the listening
// test server, every request the fake provider receives recorded, and each judged against expectations that come
// from written rules and from the list of actions alone.
//
// Three parts share these types and nothing else:
// - the driver and recorder run a `Sequence` and return a `Trace`;
// - the reference model and the checks turn a `Trace` into a `Judgement` without calling product code;
// - the generator produces sequences, shrinks a failing one and writes a `FailureArtifact`.
//
// Types only: this file imports no values.

import type { ContextDynamicSection } from "../../../../shared/contextReport.ts";
import type { DynamicCompactionPreview, DynamicRebuildReason } from "../../../../shared/dynamicCompaction.ts";
import type { GapId, RuleId } from "./rules.ts";

// ---------------------------------------------------------------------------------------------------------------
// The world a sequence starts from

/** A lore entry's place in the world. Stable for the whole sequence, so removing an action renames nothing. */
export type LoreSlot = `L${number}`;
/** A memory page's place in the world. */
export type PageSlot = `P${number}`;
/**
 * What a version belongs to: a lore entry (`"L2"`), a memory record (`"P1.state"`, `"P1.goal.2"`,
 * `"P1.fact.1"`, `"P1.rel.P2"`, `"P3.note"`), or the connection's credential (`"KEY"`).
 */
export type ItemId = string;

export type LoreSeed = {
    slot: LoreSlot;
    /** The entry's stored id: unique unless a `loreTwin` action says otherwise. */
    id: string;
    /** The entry's comment (its name in the editor). It is never sent. */
    comment: string;
    home: "character" | "module";
    /** `always`: active on every send. A keyword: active exactly when the message the scan reads contains it. */
    activation: "always" | { keyword: string };
    text: string;
    marker: string;
    /** This entry's text is injected into the entry of that slot (`@@inject_lore`). */
    injectInto?: LoreSlot;
    /**
     * The entry carries `@@activate_only_after 1`, which every chat of the device satisfies: its keyword alone
     * decides whether it is active, and its author's rules forbid keeping its text while it is off (L-06). On an
     * entry that is injected into another the same holds for the text it leaves there (the quote under L-23).
     */
    fleeting?: true;
    /**
     * The text reads this chat variable, so its rendering carries the variable's value. The text holds the call
     * itself, `{{getvar::NAME}}`, here and in every later edit that still reads it.
     */
    reads?: string;
};

export type RecordSeed = {
    item: ItemId;
    /**
     * `identity` and `note` are sent in front of the section; the others in it. `relationship` joins two pages
     * that are both `always`.
     */
    part: "currentState" | "goal" | "condition" | "fact" | "relationship" | "identity" | "note";
    /** An entry's label (`goal`, `condition`): the section shows `label: text`. */
    label?: string;
    /** A relationship's other page. */
    to?: PageSlot;
    text: string;
    marker: string;
};

export type PageSeed = {
    slot: PageSlot;
    title: string;
    kind: "character" | "note";
    /** Generated pages are `always`: only then does "this record must be sent" follow from the actions alone. */
    mode: "always";
    records: RecordSeed[];
};

/**
 * Where the prompt template puts the `dynamic` card. `front`: before the whole chat (`memory`, `lorebook`, `dynamic`,
 * `chat 0..end`). `shipped`: before the last message, as the app's own Insert action and its Default Prompt have it
 * (`memory`, `lorebook`, `chat 0..-1`, `dynamic`, `chat -1..end`).
 */
export type Layout = "front" | "shipped";

export type World = {
    /** Absent: `front`. */
    layout?: Layout;
    /** The main connection's provider format. Cache warm requests exist only with `claude`. */
    format: "openai" | "claude";
    /** Automatic cache refresh (the providers setting `claudeRetrivalCaching`). */
    warming: boolean;
    /**
     * A `connection` action moves the main model alone, and the auxiliary one stays on connection A. Absent, both
     * move together. It holds for the whole sequence, so that a section belongs to one main model either way (R-01).
     */
    auxiliaryStays?: true;
    /** The connection's compaction policy. `null` turns a limit off. */
    policy: {
        patchCount: number | null;
        itemChanges: number | null;
        stalePercent: number | null;
        patchTokens: number | null;
        onCacheExpiry: boolean;
    };
    assumedCacheMinutes: number;
    /**
     * The character's lore budget, in characters. Absent, it is far above the content. A generated one is above
     * what can be active at once, so that it decides a rebuild (R-07) and never which entry is sent (L-18).
     */
    loreBudget?: number;
    /**
     * The connection's context size, in characters. Absent, it is far above the content. A tight one leaves history out,
     * and no row says which messages, so little of such a world is judged: fixed cases alone set it.
     */
    maxContext?: number;
    lore: LoreSeed[];
    pages: PageSeed[];
    /** Chat variables at the start. Values are markers. */
    vars: Record<string, string>;
    /** The key of the one credential both connections use, until a `credential` action. A marker, never a real key. */
    credential: string;
    /**
     * A second character version, by slot: the entry's text there, or `null` when that version lacks the entry.
     * Slots not named are the same in both versions. It is a snapshot taken at the start: what an action changes in
     * the character's lore while A is active does not reach B, and B's own entries cannot be changed.
     */
    versionB?: Partial<Record<LoreSlot, { text: string; marker: string } | null>>;
};

// ---------------------------------------------------------------------------------------------------------------
// Actions

/** What the fake provider answers to a send. */
export type ReplyScript =
    /** A complete reply. */
    | "ok"
    /** A reply with no closing punctuation: with automatic Continue on, another round follows. */
    | "unpunctuated"
    /** A reply the app rejects, so it asks again (a retry). */
    | "rejected"
    /** One HTTP 500, then a complete reply. */
    | "http500"
    /** A tool call, then a complete reply to the follow-up. */
    | "toolCall"
    /** A complete reply that reports no cache use, as for a prompt too short to be cached. */
    | "uncached"
    /** A complete reply that reports cache tokens read and none written. */
    | "cacheRead"
    /** A complete reply that reports cache tokens written and none read. */
    | "cacheWrite";

/**
 * What the fake provider answers to a cache warm request. `refused`: HTTP 500. `unproductive`: a complete answer that
 * read nothing from the cache. Either ends the registration (Q-16: no retry).
 */
export type WarmAnswer = "refused" | "unproductive";

/**
 * One step of a sequence. Actions that create text carry it, marker included, so the reference model never has to
 * derive a text. An action whose precondition does not hold is skipped by the driver and recorded as such.
 */
export type Action =
    // Requests
    /** `takesMs`: how long the provider takes to answer the first request, in virtual time. Absent: none. */
    | { type: "send"; keywords: LoreSlot[]; reply: ReplyScript; takesMs?: number }
    | { type: "reroll" }
    | { type: "continue" }
    | { type: "preview" }
    /** A question about a past span. `anchor` is the index of the `send` action whose reply ends the span. */
    | { type: "ooc"; anchor: number; via: "preview" | "answer" }
    /** `warm`: how the provider answers the cache warm requests of this wait. Absent: each reads the cache. */
    | { type: "advance"; ms: number; warm?: WarmAnswer }
    // The chat's messages. `send` is the index of the `send` action whose exchange it is.
    /** Rewrites the message (its keywords stay) or the reply. */
    | { type: "messageEdit"; send: number; part: "message" | "reply" }
    /** Deletes the message and its reply. */
    | { type: "messageDelete"; send: number }
    // Lore
    /** `at`: the new text carries `@@depth 0`, so the prompt sends the entry behind the chat, not in the section (L-20). */
    | { type: "loreEdit"; slot: LoreSlot; text: string; marker: string; at?: "depth" }
    | { type: "loreRename"; slot: LoreSlot; comment: string }
    | { type: "loreDelete"; slot: LoreSlot }
    /** A new entry with the comment, activation and home of the deleted entry in `like`. */
    | { type: "loreRecreate"; slot: LoreSlot; like: LoreSlot; id: string; text: string; marker: string }
    /** A second entry with the comment, activation and home of the live entry in `like`. `sameId` also gives it that entry's id. */
    | { type: "loreTwin"; slot: LoreSlot; like: LoreSlot; sameId: boolean; text: string; marker: string }
    | { type: "loreOff" | "loreOn"; slot: LoreSlot }
    /** Makes a keyword entry always active, or gives it its keyword back. */
    | { type: "loreActivation"; slot: LoreSlot; to: "always" | "keyword" }
    | { type: "moduleOff" | "moduleOn" | "moduleRemove" }
    | { type: "versionSwitch"; to: "A" | "B" }
    // Memory
    | { type: "recordAdd"; page: PageSlot; record: RecordSeed }
    | { type: "recordEdit"; item: ItemId; text: string; marker: string }
    | { type: "recordDelete"; item: ItemId }
    | { type: "factHide" | "factShow"; item: ItemId }
    | { type: "pageMode"; page: PageSlot; mode: "always" | "never" }
    | { type: "pageRename"; page: PageSlot; title: string }
    | { type: "pageTrash" | "pageRestore"; page: PageSlot }
    /** The chat's own switch of its memory. */
    | { type: "memorySwitch"; on: boolean }
    // The chat and what its items read
    | { type: "chatTrash" | "chatRestore" }
    | { type: "characterTrash" | "characterRestore" }
    | { type: "setVar"; name: string; value: string }
    // Connection, credential and cache
    | { type: "connection"; to: "A" | "B" }
    | { type: "warming"; on: boolean }
    | { type: "credential"; op: "replace"; value: string }
    | { type: "credential"; op: "delete" }
    | { type: "compact"; when: "now" | "expiry" }
    | { type: "restart" }
    /** State no person-facing route creates. It is seeded, not a user action, and artifacts say so. */
    | { type: "seedEvent"; item: ItemId; sourceAction: number; text: string; marker: string }
    /** The memory writer drops a goal or a condition (M-10). Seeded the same way: the device runs no writer. */
    | { type: "writerDrop"; item: ItemId }
    /** A person undoes that removal in the page's history. */
    | { type: "dropUndo"; item: ItemId };

export type ActionType = Action["type"];

export type Sequence = { world: World; actions: Action[] };

export type Outcome = {
    /** Index of the action. */
    index: number;
    /**
     * `applied`: done. `refused`: the product refused it (the detail says how). `skipped`: its precondition did
     * not hold. `unsupported`: the driver cannot drive it yet.
     */
    result: "applied" | "refused" | "skipped" | "unsupported";
    /** Virtual time when it finished, in ms. */
    at: number;
    detail?: string;
};

// ---------------------------------------------------------------------------------------------------------------
// What was recorded

export type RequestKind =
    | "send"
    | "reroll"
    | "continue"
    | "autoContinue"
    | "toolFollowUp"
    | "retry"
    | "ooc"
    | "warm"
    | "memoryWriter"
    | "translation"
    /** Assembled by a preview job and never sent. */
    | "preview"
    /** Assembled by an OOC preview and never sent. */
    | "oocPreview"
    /** No request: the verdict is about the app's answer to an action. */
    | "action"
    /** Nothing identified it. A trace that holds one is a device error. */
    | "unlabelled";

/** One piece of the prompt in order, whatever the provider format (a Claude `system` block is an entry too). */
export type Entry = { role: "system" | "user" | "assistant"; text: string };

export type RequestRecord = {
    /** Order within the trace, from 0. */
    seq: number;
    /** Index of the action during which, or after which, the request was made. */
    action: number;
    kind: RequestKind;
    /** False for `preview` and `oocPreview`. */
    sent: boolean;
    /** Virtual time of the call, in ms. */
    at: number;
    connection: "A" | "B";
    url: string;
    headers: Record<string, string>;
    body: unknown;
    entries: Entry[];
    /** `entries[from]` up to but not including `entries[to]` are the dynamic section. Null when there is none. */
    section: { from: number; to: number } | null;
    /** The dynamic section part of the context report stored with the reply. */
    report?: ContextDynamicSection;
    /** The same part of the stored report, read again at the end of the sequence while the reply was still there. */
    laterReport?: ContextDynamicSection;
    /** What the context meter reads from the report: lore's and memory's share of the `dynamic` card (T-08). */
    meter?: { lore: number; memory: number | null };
    /**
     * The compaction preview a later `compact` action read, just before it confirmed. That action makes no request:
     * the preview stands with the last committed one before it, whose section its `sent` figures describe.
     */
    preview?: DynamicCompactionPreview;
    /** For the OOC kinds: the `anchor` of the action. */
    anchor?: number;
    /** The request of the freshly composed path (see `Trace.freshPair`). */
    fresh?: boolean;
};

export type Trace = {
    sequence: Sequence;
    outcomes: Outcome[];
    requests: RequestRecord[];
    /**
     * `seq` of the last ordinary send and of the same request composed anew, after every server-side store of
     * sections and placements was emptied (`accumulated` can be a reroll). Absent when the driver was asked not to
     * make the pair, and when the two would answer to different states: an applied action other than a preview or an
     * OOC question followed the last send or reroll, that send's reply was `unpunctuated` or `toolCall`, or the
     * reroll followed a `setVar`.
     */
    freshPair?: { accumulated: number; fresh: number };
};

// ---------------------------------------------------------------------------------------------------------------
// What was expected

export type ItemVersion = {
    item: ItemId;
    /** 1 for the first text; one more for each edit, re-creation or new rendering. */
    version: number;
    owner: "lore" | "memory" | "credential";
    /**
     * A token unique to this version in the whole sequence. No marker contains another. A version that differs from
     * its siblings by a variable's value, an injected text or another page's title is told apart by several strings
     * together, which the reader keeps beside the marker.
     */
    marker: string;
    text: string;
};

export type Claim = {
    version: ItemVersion;
    rule: RuleId;
    /** Index of the action that made the claim what it is, or -1 for the world's first state. */
    because: number;
    /** For a `must`: where the version has to be. Absent: anywhere in the request. */
    place?: "section" | "front" | "chat";
    /**
     * For a `may`: what ends it. `newBase`: the next request whose section is composed anew. `withdrawal`: an
     * action of the list. `unbounded`: nothing does (a gap; counted).
     */
    ends?: "newBase" | "withdrawal" | "unbounded";
};

export type Expectation = {
    /** The request it is about. */
    seq: number;
    /** Whether a request of this kind may exist at this point at all. */
    request: { verdict: "allowed" | "forbidden"; rule?: RuleId; because?: number };
    must: Claim[];
    may: Claim[];
    /** Absent from the whole request: body, URL and headers. */
    mustNot: Claim[];
    /** Versions no decision and no written rule classes. Counted and listed, never rated. */
    noRule: { version: ItemVersion; gap: GapId; because: number }[];
    /**
     * What the model should read as current for each item, when the section is resolved the way the guidance
     * text says (by displayed name; the latest explicit update replaces earlier versions; an entry marked removed
     * no longer applies). `absent`: the item may resolve to nothing.
     */
    reading: { item: ItemId; allow: (ItemVersion | "absent")[]; rule: RuleId }[];
    /**
     * Texts that must stand a given number of times, such as the memory precedence rule, and where. `end`: in the
     * last entry; `behind`: after the section. A step tag of the chat's history is one of them.
     */
    requiredText: { text: string; times: number; rule: RuleId; place?: "section" | "front" | "behind" | "end" }[];
    /** Questions about this request that no rule answers and that concern no single version. Counted, never rated. */
    notJudged?: { gap: GapId; because: number }[];
    /** How often the `Current point:` line has to stand behind the section, and the turn it has to name. */
    currentPoint?: { times: 0 | 1; turn?: number; rule: RuleId };
    /**
     * Why the section may be, or has to be, composed anew on this request. With none, it must extend the
     * previous committed section of the same connection.
     */
    causes: {
        reason: DynamicRebuildReason;
        force: "mandatory" | "possible";
        rule: RuleId;
        because: number;
        /** The cause is a person's compaction, and a send on another connection came after it. */
        across?: true;
        /** No rule says whether this cause names the rebuild over a compaction made before it. */
        nameOpen?: GapId;
    }[];
};

/** A request that has to exist, such as the warm request of a control. `count`: that many of them (default 1). */
export type RequiredRequest = {
    afterAction: number;
    kind: RequestKind;
    rule: RuleId;
    withinMs: number;
    count?: number;
};

export type CheckName = "scope" | "meaning" | "tokens" | "cache";

export type CheckVerdict = {
    check: CheckName;
    pass: boolean;
    /** The request judged, or null for a required request that never came. */
    seq: number | null;
    kind: RequestKind;
    /** Index of the action the verdict points at. */
    action: number;
    rule?: RuleId;
    item?: ItemId;
    expected?: unknown;
    observed?: unknown;
};

/**
 * A mandatory cause and a required request count as a `must`, a possible cause as a `may` and a forbidden request as
 * a `mustNot`, each by its `because`: actions such as `warming` or `compact` decide nothing else.
 */
export type ClassCounts = {
    type: ActionType | "world";
    must: number;
    may: number;
    mustNot: number;
    noRule: number;
}[];

export type Judgement = {
    expectations: Expectation[];
    required: RequiredRequest[];
    /** Every verdict, passing ones included. */
    verdicts: CheckVerdict[];
    /** How many claims of each class each kind of action produced (by `Claim.because`). */
    counts: ClassCounts;
    /** How often each rebuild cause was offered and how often a request used it. */
    causeUse: { reason: DynamicRebuildReason; offered: number; used: number }[];
};

// ---------------------------------------------------------------------------------------------------------------
// The three parts

export type RunOptions = {
    /** Make the fresh pair at the end (default true). It replaces the last reply, so it ends the sequence. */
    freshPair?: boolean;
    /** Real time a job may take before the run ends in a device error, in ms (default 30 s). */
    jobLimitMs?: number;
};

/** The driver: runs a sequence against the listening server and records every request. Never judges. */
export type RunSequence = (sequence: Sequence, options?: RunOptions) => Promise<Trace>;

/** The reference model with its checks. Pure: it imports no product module and makes no request. */
export type JudgeTrace = (trace: Trace) => Judgement;

// ---------------------------------------------------------------------------------------------------------------
// A failure a person can act on

/** What makes two failures "the same" while a sequence is shrunk. */
export type Signature = { check: CheckName; rule: RuleId | null; kind: RequestKind };

export type FailureArtifact = {
    generatorVersion: number;
    /** The commit the sequence ran on. */
    commit: string;
    seed: number;
    signature: Signature;
    sequence: Sequence;
    /** The actions as sentences a person could follow, in order, seeded state marked as such. */
    steps: string[];
    verdict: CheckVerdict;
    /** The request the verdict is about, and the one before it on the same connection. */
    request: RequestRecord | null;
    previous: RequestRecord | null;
    /** Other failing signatures seen on the way, which shrinking did not follow. */
    alsoSeen: Signature[];
    shrink: { runs: number; capped: boolean };
    /** Whether the unshrunk sequence failed again with the same signature when run a second time. */
    reproduced: boolean;
    /** The command that reruns the shrunk sequence. */
    rerun: string;
};
