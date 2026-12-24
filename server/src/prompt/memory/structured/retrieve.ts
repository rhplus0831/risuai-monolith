import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import {
    CHARACTER_DYNAMIC_SLOTS,
    CHARACTER_ENTRY_SLOTS,
    CHARACTER_LONG_TERM_SLOTS,
    CHARACTER_MID_TERM_SLOTS,
    CHARACTER_SECTION_SLOTS,
    PAGE_SLOT_SCHEMAS,
    allowedEntrySlots,
    formatStoryDate,
    itemFragmentTag,
    type MemoryPageEntry,
    type CharacterSectionSlot,
    type MemoryEventsStatus,
    type MemoryManifestItem,
    type MemorySlotOmissionReason,
    MEMORY_STALE_REASONS,
    MEMORY_GREETING_EVIDENCE_ID,
    storedMemoryGreeting,
    greetingTextMatches,
    isStoryDate,
    type MemoryEvent,
    memoryEventCovers,
    memoryEventHasReadableFields,
    type MemoryFact,
    type MemoryPage,
    type MemoryRelationship,
    type MemorySection,
    type MemoryStoryDate,
    type MemoryThread,
    memoryThreadEnded,
    type StructuredMemorySettings,
} from "../../../../../shared/structuredMemory.ts";
import { cosineSimilarity, HypaProcesser, type EmbeddingEnv, type VectorArray } from "../../embeddings.ts";
import type { MemoryHost } from "../host.ts";
import {
    eventLine,
    evidenceLine,
    flattened,
    flowEventLine,
    flowLine,
    lineHash,
    type PageKnowledge,
    type PageLineEntry,
    type PageLineRelationship,
    pageLine,
    threadLine,
} from "./card.ts";
import { factShown, pageParts, toldRelationshipLines, toldRelationships } from "./dynamicItems.ts";
import { canTellFact, factKey, factVectorText, openTexts, promptFacts } from "./facts.ts";
import {
    type CommittedCharacterLongTerm,
    type ExcludedItem,
    itemKey,
    type Lane,
    type LaneCandidate,
    type LaneFragmentCandidate,
    type LanePart,
    type MemoryTier,
    type RawWindow,
    type ReadEntry,
    type RetainedCharacterLongTerm,
} from "./lanes.ts";
import type { CommittedPrefixItem } from "./placementState.ts";
import {
    namesKey,
    entryVectorText,
    isOldSection,
    pageNamedInTexts,
    prepareMentionText,
    proseSections,
    shownEntries,
    shownRelationships,
    standsAsSection,
    relationshipTargetLabel,
    relationshipVectorText,
    sectionVectorText,
} from "./pages.ts";
import { currentSectionLines } from "./patches.ts";

/**
 * What a send's lanes offer the card, from the records and the prompt's own entries.
 *
 * - Places: an event's place is the entry of its newest message or greeting citation, even when the
 *   greeting has changed. With no source among the entries it has
 *   no place, so neither flow nor the events lane lists it. That is not staleness: a source can simply
 *   be disabled in this send.
 * - The story date is the valid `storyTime.date` of the placed event with the greatest place, one still
 *   inside the window included; among events at one place, the last stored. An undated event does not
 *   hide an older dated one. Each placed event with a valid `storyTime.date` carries its own formatted
 *   absolute story date on its flow and events lines, independent of other events, and its stable turn
 *   number (`Turn N:`). Nothing reads a wall clock, and no label is embedded.
 * - Required is the scene page unless `never`, then the `always` pages in stored order, each with every
 *   nonblank, unsuppressed section, with character relationships filtered by the send's cast. The scene
 *   also says who is present, which no section holds. In this lane and the next, a page with nothing to
 *   show gives no item.
 * - Pages are found by four channels, in rank order: on stage, named in the last `pageNameMessages`
 *   messages by `pageNamedInTexts` (titles and aliases at script-aware boundaries, CBS comments stripped), linked from either of those by one hop, and near the query by a
 *   section's similarity, which is a channel of its own and leads to no links. An `always` page finds
 *   others like any page but stays out of the lane, being required. Within a channel the newest section
 *   leads, then similarity. A character offers `currentState`, all shown condition entries, and `identity`
 *   when on stage (off-stage characters still need the similarity floor for `identity`); other entries
 *   qualify by pin, cast link, recent label mention, or similarity, with at most `entriesPerCharacter`
 *   selected. Relationships retain their cast filtering.
 * - Flow is the story's recent order, not retrieval: by place, never by storage order, since a backfill
 *   stores out of order. Eligible events offer full timeline lines, with key lines on the newest
 *   `flowKeyLineEvents` candidates and plain forms when those key lines do not fit. After lending, key
 *   lines return where they fit before the run extends. Full lines have a core token target; `flowEvents`
 *   bounds the titles outside the run, including events inside the window. A zero target offers titles alone.
 * - Retrieval leaves out an event whose every source is inside the window with text, since the prompt
 *   holds that text already. An older source keeps the event in: uncovered history can be trimmed.
 * - The events lane opens when the user's messages read as past, causal, or chronological, or when an
 *   event's similarity is high. Open, it takes only events over a floor, so lending cannot turn its
 *   target into a quota.
 * - Evidence is the covered sources of the lane's events, then older messages that leave the prompt by
 *   coverage or context trimming, by lexical match. Each pass searches at most `evidencePoolMessages`
 *   older messages and embeds at most `lexicalCandidates` matching excerpts for semantic reranking.
 *   A selection makes at most two passes; widening the pool after trimming reuses the event ranks and
 *   query vectors. A greeting is excerpted only when a covering event's recorded citation matches it.
 *   A paraphrase sharing no term is not found.
 * - Threads: paused threads are left out as `on-hold`. One naming nobody is listed low, as a thread
 *   recorded before its chat had pages is; one naming someone needs them on stage, which is the scene
 *   page's attendance.
 * - Selection prepares the placed records, page cast and required offer before embedding, so the card
 *   can refuse required pages or disable similarity when even its cheapest optional frame cannot fit.
 * - Every cached eligible event/auto-page text is scored. Cold records share `recordTexts` foreground
 *   misses per job; unembedded texts score zero until the detached task service warms them. This cold
 *   compromise is not a similarity failure. Queries use a document-disjoint cache namespace.
 * - A failed embedding never fails the send: the prompt stays valid without it and the answer says why.
 *   The events lane then opens by the reading alone, over events sharing someone with the stage, and the
 *   pages lane goes on without its similarity channel. A cancelled job or a latched failure still
 *   escapes through `host.fence()`.
 *
 * `excluded` holds every event, page, and open thread that is no candidate, however many: what reaches a
 * report is its reader's choice. Exclusions are per lane: a flow title can coexist with an events
 * exclusion. Selection removes events exclusions for full flow lines surviving on the final card.
 * One past `eventCandidates`, `pageCandidates`, or `threadCandidates` is `budget`, since it passed
 * relevance and lost on rank. A stale event says why it is stale. A retracted
 * event and an ended thread are not listed, and neither is an `always` page the required lane shows.
 */

/** Bounds and thresholds of retrieval; similarities are cosines in [0, 1]. */
export const RETRIEVAL_LIMITS = {
    entriesPerCharacter: 8,
    /** The window's newest messages with text that make up the query, and what is read of each. */
    queryMessages: 4,
    /** Unique missing event/page texts submitted in the foreground across one job. */
    recordTexts: 100,
    queryChars: 2000,
    /** The similarity that opens the events lane without a past reading. */
    eventOpenSimilarity: 0.6,
    /** The similarity an event needs in an open lane. */
    eventFloorSimilarity: 0.35,
    /**
     * What the events and threads lanes offer at most, because every candidate line is counted, one by
     * one, before spending.
     */
    eventCandidates: 48,
    threadCandidates: 40,
    /** Full flow candidates counted before spending; title-only candidates do not consume this bound. */
    flowCandidates: 200,
    /** The excerpts one event's sources give, and the evidence lane's items. */
    excerptsPerEvent: 2,
    evidenceItems: 6,
    excerptChars: 400,
    /** The older messages lexical matching reads, and what is read of each. */
    evidencePoolMessages: 400,
    lexicalTermChars: 4000,
    /** The lexical score a message needs, and how many go on to semantic scoring. */
    lexicalFloor: 0.2,
    lexicalCandidates: 16,
    /** The newest messages with text a page's title or alias is looked for in. */
    pageNameMessages: 8,
    /** The similarity that finds a page by itself. */
    pageSimilarity: 0.5,
    /** What the pages lane offers at most, for the same reason as the events lane. */
    pageCandidates: 24,
    /** The facts a page on stage shows, and the ones a character on stage is said not to know. */
    knowledgePerPage: 8,
    unawarePerCharacter: 6,
} as const;

/** Title-only flow's reported target, even with no titles; a finite sentinel because reports are JSON. */
const FLOW_TARGET = Number.MAX_SAFE_INTEGER;

/** The share of its event's score a source excerpt keeps, so an event always outranks its own evidence. */
const SOURCE_EXCERPT_WEIGHT = 0.9;
/** The share of its match an older message keeps, since no event vouches for it. */
const OLDER_MESSAGE_WEIGHT = 0.5;

/** How a page was found, best first. */
const PAGE_MATCHES = ["onStage", "named", "linked", "similarity"] as const;
type PageMatch = (typeof PAGE_MATCHES)[number];

/** A found page's score on the scale events use; a page found only by similarity scales under `linked`. */
const PAGE_MATCH_SCORES = { onStage: 1, named: 0.9, linked: 0.7 } as const;

/** The slots of a character page the pages lane offers. */

/** Cue words of a past, causal, or chronological reading: English by word, the others as parts of words. */
const PAST_CUES = [
    /\b(?:remember|recall|remind)(?:s|ed|ing)?\b/i,
    /\b(?:forgot|forget|forgotten|earlier|before|previously|ago|yesterday)\b/i,
    /\b(?:last (?:time|night|week|month|year)|back (?:then|when)|used to|first time|in the past)\b/i,
    /\b(?:what happened|how come|why|because)\b/i,
    /기억|떠올|예전|옛날|과거|지난번|저번|아까|그때|그 때|전에|어제|왜|때문|어쩌다|무슨 일/,
    /覚えて|憶えて|思い出|昔|以前|この前|あの時|あのとき|あの頃|さっき|昨日|先日|なぜ|どうして|なんで|せいで/,
    /记得|記得|回忆|回憶|想起|从前|從前|以前|之前|当时|當時|那时|那時|上次|昨天|曾经|曾經/,
    /为什么|為什麼|为何|為何|因为|因為|怎么回事|怎麼回事/,
];

/** Hangul, Kana, and Han. U+30FC, the long vowel mark, is common script in Unicode but sits inside Katakana words. */
const CJK_RUN = /[\p{sc=Hangul}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}\u30fc]+/gu;
/** A letter's marks count with it: scripts that write vowels as marks would otherwise have no runs. */
const WORD_RUN = /[\p{L}\p{M}\p{N}]{2,}/gu;

type RetrievalHost = Pick<MemoryHost, "db" | "embeddings" | "fence" | "recoverLocalModelFailure">;

type RetrievalInput = {
    facts?: readonly MemoryFact[];
    events: readonly MemoryEvent[];
    threads: readonly MemoryThread[];
    /** Every page, in stored order. */
    pages: readonly MemoryPage[];
    /** The pages in the trash, which no lane reads. */
    trash?: readonly MemoryPage[];
    entries: readonly ReadEntry[];
    window: RawWindow;
    /** Covered indices that actually left the prompt (excluding buffered raw entries). Defaults to `window.dropped`. */
    evidenceDropped?: ReadonlySet<number>;
    /** The on-stage page ids; empty when unknown. */
    stage: readonly string[];
    settings: StructuredMemorySettings;
    /** Lane targets resolved from the send's applied memory maximum and split. */
    targets: StructuredMemorySettings["laneTargets"];
    /** Whether the prompt template has a `dynamic` slot that receives split dynamic memory. */
    useDynamicSlot?: boolean;
    /** Whether the `always` pages leave out their old sections (`isOldSection`), so that the rest fits. */
    withoutOldSections?: boolean;
};

type RetrievedLanes = {
    /** In `MEMORY_MANIFEST_LANES` order. A lane with target 0 has no items. */
    lanes: Lane<LaneCandidate>[];
    /** Recompute evidence with uncovered message indices actually trimmed before the protected window. */
    evidence(trimmed?: ReadonlySet<number>): Promise<LaneCandidate[]>;
    excluded: ExcludedItem[];
    similarity: "used" | "off" | "failed";
    /** Why `similarity` is `failed`, without the embedding keys. */
    failure?: string;
    eventsOpen: boolean;
    eventsStatus: MemoryEventsStatus;
    /** Unique eligible record texts left without vectors; evidence is not included. */
    deferredRecordTexts: number;
    /** The newest valid story date among placed events; absent when no placed event has a valid date. */
    storyDate?: MemoryStoryDate;
    /** The send's current turn number: completed replies, plus one when a trailing user message awaits a reply. */
    currentTurn: number;
};

/**
 * An active, unsuppressed event with its sources' entries, newest first; `place` is the first of them.
 * `turn` is the count of non-blank non-greeting assistant replies up to `place`.
 * `chronologicalOrder` ranks placed events by `place`, `createdRevision`, then codepoint `id`.
 * `label` is the event's own formatted absolute story date when valid.
 */
export type PlacedEvent = {
    event: MemoryEvent;
    sources: number[];
    place: number;
    turn: number;
    chronologicalOrder: number;
    label?: string;
};
type RankedEvent = PlacedEvent & { reason: string; score: number };

type SendEmbeddings = ReturnType<typeof sendEmbeddings>;

/** What both page lanes read of a send's pages. */
export type PageReading = {
    /** Every page, in stored order. */
    pages: readonly MemoryPage[];
    pagesById: ReadonlyMap<string, MemoryPage>;
    scene: MemoryPage | undefined;
    /** Every page but the scene and those `never` hides. */
    visible: readonly MemoryPage[];
    /** Normalized title and alias keys per visible page for relationship line matching. */
    visibleNameKeys: readonly { id: string; keys: readonly string[] }[];
    /** What a line may name, by page id: no page `never` hides is here. */
    titles: ReadonlyMap<string, string>;
    stage: ReadonlySet<string>;
    /** Visible pages on stage, found by name or link, or always required; similarity alone adds none. */
    cast: ReadonlySet<string>;
    recentTexts: readonly ReturnType<typeof prepareMentionText>[];
    facts: readonly MemoryFact[];
    /** The events that stand, by id: what a page's text can still rest on. */
    standingEvents: ReadonlySet<string>;
    /** The pages in the trash, for the names split placement must not give (`pagesMeant`). */
    trash: readonly MemoryPage[];
    splitCharacterTiers: boolean;
    /** `RetrievalInput.withoutOldSections`: only the lane leaves them out, so what was sent of them stands. */
    withoutOldSections: boolean;
};

/** A rendered page, its text-free stored-section breakdown, and optional tier fragments. */
type ShownPage = {
    line: string;
    slots?: MemoryManifestItem["slots"];
    fragments?: readonly LaneFragmentCandidate[];
    /** Under split placement, the records of a line no fragment splits. */
    parts?: readonly LanePart[];
};
/** What a page's line is rendered from, as selected for one send. */
type LineParts = {
    present: readonly string[];
    sections: readonly MemorySection[];
    relationships: PageLineRelationship[];
    renderedRelationships: MemoryRelationship[];
    entries: PageLineEntry[];
    renderedEntries: readonly MemoryPageEntry[];
    knownFacts: readonly MemoryFact[];
    unawareFacts: readonly MemoryFact[];
};
/** A page the pages lane found, with what ranks it and what its line holds. */
type RankedPage = { page: MemoryPage; match: PageMatch; updatedAt: number; similarity: number; parts: LineParts };

/** A lane's candidates and the records it passes over. */
type LaneOffer = { items: LaneCandidate[]; excluded: ExcludedItem[] };

/**
 * Whether `texts` read as past, causal, or chronological. A caller passes user messages only: narrative
 * replies are past tense throughout.
 */
export function readsAsPast(texts: readonly string[]): boolean {
    return texts.some((text) => PAST_CUES.some((cue) => cue.test(text)));
}

/**
 * The texts embedded for `event`, summary and key lines alike. The writer warms these same texts
 * (`warmRecords` in `writer.ts`), so the vectors it warms are the ones read here. An event without
 * `keyLines`, as a row loaded from a snapshot may be, gives its summary alone.
 */
export function eventVectorTexts({ summary, keyLines }: Pick<MemoryEvent, "summary" | "keyLines">): string[] {
    const texts = [summary, ...(keyLines ?? []).map(({ text }) => text)].map((text) => text.trim());
    return [...new Set(texts)].filter(Boolean);
}

/** Lower-cased runs of letters and digits of two or more characters; a CJK run gives its character bigrams. */
export function lexicalTerms(text: string): Set<string> {
    const terms = new Set<string>();
    const lower = text.toLowerCase();
    for (const [run] of lower.matchAll(CJK_RUN)) {
        const characters = [...run];
        for (let index = 1; index < characters.length; index++) {
            terms.add(characters[index - 1] + characters[index]);
        }
    }
    for (const [word] of lower.replace(CJK_RUN, " ").matchAll(WORD_RUN)) {
        terms.add(word);
    }
    return terms;
}

const hasText = ({ text }: ReadEntry) => text.trim() !== "";

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const isCompletedTurn = (entry: ReadEntry) => entry.greeting === undefined && entry.role === "char" && hasText(entry);

/** Prefix sum of completed non-blank, non-greeting assistant replies through each entry index in O(entries.length). */
function completedTurnsByEntry(entries: readonly ReadEntry[]): number[] {
    const turns = new Array<number>(entries.length);
    let completed = 0;
    for (let index = 0; index < entries.length; index++) {
        if (isCompletedTurn(entries[index])) completed++;
        turns[index] = completed;
    }
    return turns;
}

/** Current turn for the send: completed replies, plus 1 when the latest non-blank entry is from the user. */
function sendCurrentTurn(entries: readonly ReadEntry[]): number {
    let completed = 0;
    let lastRole: ReadEntry["role"];
    for (const entry of entries) {
        if (!hasText(entry)) continue;
        lastRole = entry.greeting === undefined ? entry.role : undefined;
        if (isCompletedTurn(entry)) completed++;
    }
    return lastRole === "user" ? completed + 1 : completed;
}

/** The share of `ids` on `stage`; 0 with no ids, as on a record written before its chat had pages. */
function stageShare(ids: readonly string[], stage: ReadonlySet<string>): number {
    const named = new Set(ids);
    return named.size === 0 ? 0 : [...named].filter((id) => stage.has(id)).length / named.size;
}

/** A cosine as a score in [0, 1]: thresholds need its scale, and a bare dot product has none. NaN is 0. */
function unitCosine(a: VectorArray, b: VectorArray): number {
    const cosine = cosineSimilarity(a, b);
    return Number.isNaN(cosine) ? 0 : Math.min(1, Math.max(0, cosine));
}

/** Each of `texts` with its best similarity over `queries`. */
function bestSimilarities(
    texts: readonly string[],
    byContent: ReadonlyMap<string, VectorArray>,
    queries: readonly VectorArray[],
    scoreCache: Map<string, number>,
): Map<string, number> {
    const best = new Map<string, number>();
    for (const text of texts) {
        const cached = scoreCache.get(text);
        if (cached !== undefined) {
            best.set(text, cached);
            continue;
        }
        const vector = byContent.get(text);
        if (vector) {
            const score = Math.max(0, ...queries.map((query) => unitCosine(query, vector)));
            scoreCache.set(text, score);
            best.set(text, score);
        }
    }
    return best;
}

type RecordAllowance = { remaining: number };
const jobAllowances = new WeakMap<object, RecordAllowance>();
const environmentAllowances = new WeakMap<EmbeddingEnv, RecordAllowance>();

/** Binds a round's embedding environment to its job's shared foreground record allowance. */
export function shareRecordEmbeddingAllowance(env: EmbeddingEnv, job: object): void {
    let allowance = jobAllowances.get(job);
    if (!allowance) {
        allowance = { remaining: RETRIEVAL_LIMITS.recordTexts };
        jobAllowances.set(job, allowance);
    }
    environmentAllowances.set(env, allowance);
}

/**
 * One processor and cached query vectors for both evidence passes. All cached records are scored;
 * unique record misses share a bounded allowance, equally between active lanes with unused shares
 * lent. Missing records left over score zero, without invoking the failed-embedding fallback.
 * Evidence alone may embed through `best`, under its separate per-pass excerpt bound.
 */
function sendEmbeddings(host: RetrievalHost, queries: string[], enabled: boolean) {
    let processor: HypaProcesser | undefined;
    let queryVectors: VectorArray[] | undefined;
    let vectorsByContent = new Map<string, VectorArray>();
    let indexedVectorsLength = 0;
    const scoreCache = new Map<string, number>();
    let deferred = 0;
    const allowance = environmentAllowances.get(host.embeddings) ?? { remaining: RETRIEVAL_LIMITS.recordTexts };
    const state: Pick<RetrievedLanes, "similarity" | "failure"> = { similarity: "off" };
    const failed = (error: unknown) => {
        host.fence();
        host.recoverLocalModelFailure?.();
        state.similarity = "failed";
        state.failure = host.embeddings.redact(error instanceof Error ? error.message : String(error));
    };
    return {
        state,
        get deferred() {
            return deferred;
        },
        async records(lanes: { events: string[]; pages: string[] }): Promise<void> {
            if (!enabled || queries.length === 0) return;
            const texts = [...new Set([...lanes.events, ...lanes.pages])];
            if (texts.length === 0) return;
            try {
                host.fence();
                processor = new HypaProcesser(host.embeddings, host.db.hypaModel);
                const missing = new Set(processor.loadCachedDocuments(texts));
                deferred = missing.size;
                const groups = [lanes.events, lanes.pages].map((lane) => lane.filter((text) => missing.has(text)));
                const selected = new Set<string>();
                const active = groups.filter((group) => group.length > 0);
                const share = Math.floor(allowance.remaining / Math.max(1, active.length));
                for (const group of active) {
                    let taken = 0;
                    for (const text of group) {
                        if (taken >= share) break;
                        if (!selected.has(text)) {
                            selected.add(text);
                            taken++;
                        }
                    }
                }
                for (const group of active) {
                    for (const text of group) {
                        if (selected.size >= allowance.remaining) break;
                        selected.add(text);
                    }
                }
                allowance.remaining -= selected.size;
                await processor.addText([...selected]);
                host.fence();
                deferred -= selected.size;
            } catch (error) {
                failed(error);
            }
        },
        async best(texts: readonly string[], embed = false): Promise<ReadonlyMap<string, number> | null> {
            if (!enabled || state.similarity === "failed" || queries.length === 0 || texts.length === 0) return null;
            const unique = [...new Set(texts)];
            try {
                host.fence();
                processor ??= new HypaProcesser(host.embeddings, host.db.hypaModel);
                if (embed) await processor.addText(unique);
                host.fence();
                if (processor.vectors.length === 0) return new Map();
                queryVectors ??= await processor.getCachedQueries(queries);
                host.fence();
                if (processor.vectors.length !== indexedVectorsLength) {
                    // By content: `addText` puts new vectors before cached ones.
                    vectorsByContent = new Map(processor.vectors.map(({ content, embedding }) => [content, embedding]));
                    indexedVectorsLength = processor.vectors.length;
                }
                state.similarity = "used";
                return bestSimilarities(unique, vectorsByContent, queryVectors, scoreCache);
            } catch (error) {
                failed(error);
                return null;
            }
        },
    };
}

/**
 * The flow lane's title and full forms, newest first so the oldest is cut. Full candidates are bounded
 * separately from titles, with enough older titles to follow the longest possible run. Only candidates
 * carrying key lines also offer a plain full form, so key lines alone never stop the run. Each event
 * carries its stable turn number from its message position rather than a shifting relative distance.
 */
function flowItems(
    placed: readonly PlacedEvent[],
    eligible: readonly PlacedEvent[],
    { settings: { flowEvents, flowKeyLineEvents }, targets }: Pick<RetrievalInput, "settings" | "targets">,
): Pick<Lane<LaneCandidate>, "items" | "flow"> {
    const newestFirst = placed.toSorted(
        (a, b) =>
            b.place - a.place ||
            (b.event.createdRevision ?? 0) - (a.event.createdRevision ?? 0) ||
            byCodePoint(a.event.id, b.event.id),
    );
    const timeline = targets.flow > 0;
    const eligibleSet = new Set(eligible);
    const fullCandidates = timeline
        ? newestFirst.filter((candidate) => eligibleSet.has(candidate)).slice(0, RETRIEVAL_LIMITS.flowCandidates)
        : [];
    const fullSet = new Set(fullCandidates);
    const lastFull = fullCandidates.at(-1);
    const end = (lastFull ? newestFirst.indexOf(lastFull) + 1 : 0) + flowEvents;
    const full: LaneCandidate[] = [];
    let eligibleIndex = 0;
    const items = newestFirst.slice(0, end).map((placed): LaneCandidate => {
        const { event, turn, chronologicalOrder, label } = placed;
        const isEligible = eligibleSet.has(placed);
        // Settled eligible events older than the temporary key-line window stay in `longTerm`;
        // in-window titles and the newest key-line window stay `dynamic` so their transitions never churn the prefix.
        const tier: MemoryTier = isEligible && eligibleIndex >= flowKeyLineEvents ? "longTerm" : "dynamic";
        if (isEligible) eligibleIndex++;
        const title: LaneCandidate = {
            id: event.id,
            kind: "event",
            lane: "flow",
            reason: "recent",
            tier,
            // Flow follows recency, never a relevance score.
            score: 0,
            order: chronologicalOrder,
            line: flowLine(event, turn, label),
        };
        if (fullSet.has(placed)) {
            const keyLines = full.length < flowKeyLineEvents ? (event.keyLines ?? []) : [];
            full.push({
                ...title,
                reason: "timeline",
                line: flowEventLine({ ...event, keyLines }, turn, label),
                ...(keyLines.length > 0
                    ? { plain: { line: flowEventLine({ ...event, keyLines: [] }, turn, label) } }
                    : {}),
            });
        }
        return title;
    });
    return { items, flow: { timeline, titles: flowEvents, full } };
}

/**
 * Whether the events lane opens over `eligible`, and its candidates in rank order: by score, ties by
 * newer place, then id. An event's similarity is its best over its texts and the queries, and its score
 * is 0.8 of that plus 0.2 of the share of its participants on stage. A target of 0 closes the lane with
 * nothing embedded for that lane in this send.
 */
async function rankEvents(
    eligible: readonly PlacedEvent[],
    query: readonly ReadEntry[],
    stage: ReadonlySet<string>,
    target: number,
    embeddings: SendEmbeddings,
): Promise<{ open: boolean; ranked: RankedEvent[]; eventsStatus: MemoryEventsStatus }> {
    if (target === 0) {
        return { open: false, ranked: [], eventsStatus: "off" };
    }
    const best = await embeddings.best(eligible.flatMap(({ event }) => eventVectorTexts(event)));
    const scored = eligible.map((placed) => ({
        ...placed,
        similarity: Math.max(0, ...eventVectorTexts(placed.event).map((text) => best?.get(text) ?? 0)),
    }));
    const reached = scored.some(({ similarity }) => similarity >= RETRIEVAL_LIMITS.eventOpenSimilarity);
    if (!reached && !readsAsPast(query.filter(({ role }) => role === "user").map(({ text }) => text))) {
        const eventsStatus =
            embeddings.state.similarity === "failed"
                ? "embedding-failed"
                : best === null
                  ? "closed"
                  : eligible.some(({ event }) => eventVectorTexts(event).some((text) => !best.has(text)))
                    ? "embedding-cold"
                    : "no-match";
        return { open: false, ranked: [], eventsStatus };
    }
    const failed = embeddings.state.similarity === "failed";
    const reason = failed ? "participants" : reached ? "similarity" : "pastReading";
    const ranked = scored.flatMap((placed): RankedEvent[] => {
        const overlap = stageShare(placed.event.participants, stage);
        const relevant = failed ? overlap > 0 : placed.similarity >= RETRIEVAL_LIMITS.eventFloorSimilarity;
        return relevant ? [{ ...placed, reason, score: 0.8 * placed.similarity + 0.2 * overlap }] : [];
    });
    ranked.sort((a, b) => b.score - a.score || b.place - a.place || byCodePoint(a.event.id, b.event.id));
    return { open: true, ranked, eventsStatus: "open" };
}

/** The paragraph of `text`, or with no blank line its line, holding the most of `terms`, the earliest on a tie. */
function excerptOf(text: string, terms: ReadonlySet<string>): string {
    const pieces = (separator: RegExp) => text.split(separator).filter((piece) => piece.trim() !== "");
    const paragraphs = pieces(/\n\s*\n/);
    let excerpt = "";
    let most = -1;
    for (const paragraph of paragraphs.length > 1 ? paragraphs : pieces(/\n/)) {
        const found = [...lexicalTerms(paragraph)].filter((term) => terms.has(term)).length;
        if (found > most) {
            excerpt = paragraph;
            most = found;
        }
    }
    return clampText(excerpt.trim(), RETRIEVAL_LIMITS.excerptChars);
}

/**
 * The entries at `pool` whose lexical score reaches the floor, best first, ties in `pool` order. The
 * score is the IDF-weighted share of `queryTerms` found in the entry, the IDF taken over the pool.
 */
function lexicalMatches(
    pool: readonly number[],
    entries: readonly ReadEntry[],
    queryTerms: ReadonlySet<string>,
): { index: number; lexical: number }[] {
    if (pool.length === 0 || queryTerms.size === 0) {
        return [];
    }
    const found = pool.map((index) => {
        const terms = lexicalTerms(clampText(entries[index].text, RETRIEVAL_LIMITS.lexicalTermChars));
        return [...terms].filter((term) => queryTerms.has(term));
    });
    const frequency = new Map<string, number>();
    for (const term of found.flat()) {
        frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
    const weight = (terms: Iterable<string>) => {
        let sum = 0;
        for (const term of terms) {
            sum += Math.log(1 + pool.length / (1 + (frequency.get(term) ?? 0)));
        }
        return sum;
    };
    const whole = weight(queryTerms);
    return pool
        .map((index, position) => ({ index, lexical: weight(found[position]) / whole }))
        .filter(({ lexical }) => lexical >= RETRIEVAL_LIMITS.lexicalFloor)
        .sort((a, b) => b.lexical - a.lexical)
        .slice(0, RETRIEVAL_LIMITS.lexicalCandidates);
}

/**
 * The evidence lane in rank order. First the sources of `ranked` events that leave the prompt, newest
 * first, each source once, each needing its event's item. A greeting excerpt requires a matching
 * recorded citation, never a kept greeting. The pool checks all readable covering events, including
 * when the events lane is closed. Then older messages, whether or not the
 * events lane opened: covered entries that actually left the prompt (`evidenceDropped ?? window.dropped`)
 * plus message indices in `trimmed` that the caller actually removed, excluding anything above used.
 * That pool is bounded newest first,
 * then matched lexically and reranked by similarity when there are vectors. The protected window,
 * buffered covered raw entries, and pinned continue target stay out of both sets. Only an excerpt is ever embedded.
 */
async function evidenceItems(
    ranked: readonly RankedEvent[],
    query: readonly ReadEntry[],
    {
        entries,
        window,
        evidenceDropped,
        events,
        trimmed,
    }: Pick<RetrievalInput, "entries" | "window" | "evidenceDropped" | "events"> & { trimmed?: ReadonlySet<number> },
    embeddings: SendEmbeddings,
): Promise<LaneCandidate[]> {
    const dropped = evidenceDropped ?? window.dropped;
    const leftPrompt = (index: number) =>
        dropped.has(index) || (trimmed?.has(index) === true && window.dropped.has(index));
    const queryTerms = new Set(query.flatMap(({ text }) => [...lexicalTerms(text)]));
    const item = (
        index: number,
        excerpt: string,
        fields: Pick<LaneCandidate, "reason" | "score" | "requires">,
    ): LaneCandidate => {
        const id = entries[index].greeting !== undefined ? MEMORY_GREETING_EVIDENCE_ID : entries[index].messageId!;
        const line = evidenceLine(id, entries[index].role, excerpt);
        return { id, kind: "evidence", lane: "evidence", tier: "dynamic", order: index, line, ...fields };
    };

    const items: LaneCandidate[] = [];
    const used = new Set<number>();
    for (const { event, sources, score } of ranked) {
        const fresh = sources.filter(
            (index) =>
                leftPrompt(index) &&
                !used.has(index) &&
                hasText(entries[index]) &&
                (entries[index].greeting === undefined ||
                    greetingTextMatches(storedMemoryGreeting(event.greeting), entries[index].greeting ?? null)),
        );
        for (const index of [...new Set(fresh)].slice(0, RETRIEVAL_LIMITS.excerptsPerEvent)) {
            used.add(index);
            items.push(
                item(index, excerptOf(entries[index].text, queryTerms), {
                    reason: "eventSource",
                    score: score * SOURCE_EXCERPT_WEIGHT,
                    requires: itemKey({ lane: "events", id: event.id }),
                }),
            );
        }
    }

    const covering = events.filter((event) => memoryEventHasReadableFields(event) && memoryEventCovers(event));
    const pool = [...(trimmed ? new Set([...dropped, ...trimmed]) : dropped)]
        .filter(
            (index) =>
                !used.has(index) &&
                (entries[index].greeting !== undefined
                    ? leftPrompt(index) &&
                      covering.some((event) =>
                          greetingTextMatches(storedMemoryGreeting(event.greeting), entries[index].greeting ?? null),
                      )
                    : entries[index].messageId !== undefined),
        )
        .sort((a, b) => b - a)
        .slice(0, RETRIEVAL_LIMITS.evidencePoolMessages);
    const matches = lexicalMatches(pool, entries, queryTerms).map((match) => ({
        ...match,
        excerpt: excerptOf(entries[match.index].text, queryTerms),
    }));
    const best = await embeddings.best(
        matches.map(({ excerpt }) => excerpt),
        true,
    );
    const older = matches.map(({ index, lexical, excerpt }) =>
        best
            ? item(index, excerpt, {
                  reason: "matchedMessage",
                  score: ((lexical + (best.get(excerpt) ?? 0)) / 2) * OLDER_MESSAGE_WEIGHT,
              })
            : item(index, excerpt, { reason: "lexicalMessage", score: lexical * OLDER_MESSAGE_WEIGHT }),
    );
    older.sort((a, b) => b.score - a.score);
    return [...items, ...older];
}

/** The threads lane in rank order, by score, ties newest first by list order, and the open threads it passes over. */
function threadItems(
    threads: readonly MemoryThread[],
    stage: ReadonlySet<string>,
    target: number,
): { items: LaneCandidate[]; excluded: ExcludedItem[] } {
    const items: LaneCandidate[] = [];
    const excluded: ExcludedItem[] = [];
    threads.forEach((thread, position) => {
        if (memoryThreadEnded(thread.state)) {
            return;
        }
        const { id } = thread;
        if (thread.state === "paused") {
            excluded.push({ id, kind: "thread", lane: "threads", reason: "on-hold" });
            return;
        }
        const share = stageShare(thread.who, stage);
        if (target === 0 || (thread.who.length > 0 && share === 0)) {
            excluded.push({ id, kind: "thread", lane: "threads", reason: "not-relevant" });
            return;
        }
        items.push({
            id,
            kind: "thread",
            lane: "threads",
            reason: share > 0 ? "onStage" : "unassigned",
            tier: "dynamic",
            score: share > 0 ? 0.5 + 0.5 * share : 0.25,
            order: position,
            line: threadLine(thread),
        });
    });
    items.sort((a, b) => b.score - a.score || b.order - a.order);
    for (const { id } of items.slice(RETRIEVAL_LIMITS.threadCandidates)) {
        excluded.push({ id, kind: "thread", lane: "threads", reason: "budget" });
    }
    return { items: items.slice(0, RETRIEVAL_LIMITS.threadCandidates), excluded };
}

/** `score` asked at most once per item: a sort's comparator asks for the same item many times. */
function scoredOnce<T extends object>(score: (item: T) => number): (item: T) => number {
    const scores = new Map<T, number>();
    return (item) => {
        let known = scores.get(item);
        if (known === undefined) scores.set(item, (known = score(item)));
        return known;
    };
}

/** Common subject facts and on-stage holders' knowledge; unassigned common facts belong to the scene. */
function knownFacts(
    page: MemoryPage,
    reading: PageReading,
    onStage: boolean,
    best: ReadonlyMap<string, number> | null,
): MemoryFact[] {
    const similarity = scoredOnce((fact: MemoryFact) => best?.get(factVectorText(fact, reading.titles)) ?? 0);
    const onStageHolder = (fact: MemoryFact) =>
        onStage ? fact.holders.find(({ pageId }) => pageId === page.id) : undefined;
    return reading.facts
        .filter((fact) => {
            if (page.type === "scene") {
                const subjectPage = fact.subjectPageId ? reading.pagesById.get(fact.subjectPageId) : undefined;
                return (
                    fact.visibility === "common" &&
                    fact.holders.length === 0 &&
                    (!fact.subjectPageId ||
                        (!reading.cast.has(fact.subjectPageId) && subjectPage?.contextMode !== "never"))
                );
            }
            return (
                (fact.visibility === "common" && fact.subjectPageId === page.id) || onStageHolder(fact) !== undefined
            );
        })
        .toSorted(
            (a, b) =>
                Number(!!b.pinned) - Number(!!a.pinned) ||
                similarity(b) - similarity(a) ||
                b.updatedAt - a.updatedAt ||
                byCodePoint(a.id, b.id),
        )
        .slice(0, RETRIEVAL_LIMITS.knowledgePerPage);
}

/** Only secrets with a visible holder can describe what an on-stage character does not know. */
function unawareFacts(page: MemoryPage, reading: PageReading, best: ReadonlyMap<string, number> | null): MemoryFact[] {
    const similarity = scoredOnce((fact: MemoryFact) => best?.get(factVectorText(fact, reading.titles)) ?? 0);
    const onStage = (fact: MemoryFact) =>
        Number(fact.holders.some(({ pageId }) => reading.titles.has(pageId) && reading.stage.has(pageId)));
    const open = openTexts(reading.facts, page.id);
    return reading.facts
        .filter(
            (fact) =>
                fact.visibility === "secret" &&
                !open.has(factKey(fact.fact)) &&
                fact.holders.some(({ pageId }) => reading.titles.has(pageId)),
        )
        .toSorted(
            (a, b) =>
                onStage(b) - onStage(a) ||
                Number(b.subjectPageId === page.id) - Number(a.subjectPageId === page.id) ||
                similarity(b) - similarity(a) ||
                b.updatedAt - a.updatedAt ||
                byCodePoint(a.id, b.id),
        )
        .slice(0, RETRIEVAL_LIMITS.unawarePerCharacter);
}

function filterStructuredRelationships(page: MemoryPage, reading: PageReading): MemoryRelationship[] {
    return shownRelationships(page).filter(({ target }) =>
        target.kind === "page"
            ? target.pageId !== page.id && reading.cast.has(target.pageId)
            : pageNamedInTexts({ title: target.name, aliases: [] }, reading.recentTexts),
    );
}

/**
 * Record texts shared by retrieval and background warming. The caller orders events by newest place;
 * pages prefer on-stage, named and linked pages, then newest sections. The caller supplies which
 * embedding lanes are enabled. No lexical shortlist is used.
 */
export function recordVectorTexts(
    records: { events: readonly MemoryEvent[]; pages: readonly MemoryPage[]; facts?: readonly MemoryFact[] },
    lanes: { events: boolean; pages: boolean },
    found: ReadonlyMap<string, PageMatch> = new Map(),
): { events: string[]; pages: string[] } {
    const scene = records.pages.find(({ type }) => type === "scene");
    const titles = new Map(
        records.pages.filter(({ contextMode }) => contextMode !== "never").map(({ id, title }) => [id, title]),
    );
    const pagesById = new Map(records.pages.map((page) => [page.id, page]));
    const items = lanes.pages
        ? records.pages
              .filter((page) => page !== scene && page.contextMode !== "always" && page.contextMode !== "never")
              .flatMap((page) => [
                  ...proseSections(page).map((section) => ({
                      page,
                      text: sectionVectorText(page, section),
                      updatedAt: section.updatedAt,
                  })),
                  ...shownEntries(page).map((entry) => ({
                      page,
                      text: entryVectorText(page, entry, titles),
                      updatedAt: entry.updatedAt,
                  })),
                  ...(PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined
                      ? shownRelationships(page).map((rel) => ({
                            page,
                            text: relationshipVectorText(page, rel, titles),
                            updatedAt: rel.updatedAt,
                        }))
                      : []),
              ])
        : [];
    const priority = (page: MemoryPage) => PAGE_MATCHES.indexOf(found.get(page.id) ?? "similarity");
    items.sort((a, b) => priority(a.page) - priority(b.page) || b.updatedAt - a.updatedAt);
    return {
        events: lanes.events
            ? [
                  ...new Set(
                      records.events
                          .filter((event) => memoryEventHasReadableFields(event) && memoryEventCovers(event))
                          .flatMap(eventVectorTexts),
                  ),
              ]
            : [],
        pages: [
            ...new Set([
                ...(lanes.pages
                    ? promptFacts(
                          (records.facts ?? []).filter((fact) => canTellFact(fact, pagesById)),
                          new Set(scene?.participants ?? []),
                          Infinity,
                      ).listed.map((fact) => factVectorText(fact, titles))
                    : []),
                ...items.map(({ text }) => text),
            ]),
        ],
    };
}

/** The sections a found character always shows; `condition` is one only until it has entries. */
const RELATED_SECTIONS: ReadonlySet<string> = new Set(["currentState", "condition", "relationships"]);

function relatedSections(
    page: MemoryPage,
    best: ReadonlyMap<string, number> | null,
    match: PageMatch,
): MemorySection[] {
    const sections = proseSections(page);
    if (page.type !== "character") return sections;
    const similarity = (section: MemorySection) => best?.get(sectionVectorText(page, section)) ?? 0;
    const matching = sections.filter((section) => similarity(section) >= RETRIEVAL_LIMITS.pageSimilarity);
    // An old list section has no entries to pick from, so the one that matches best shows whole.
    const old = matching
        .filter(({ heading }) => heading !== "identity" && !RELATED_SECTIONS.has(heading))
        .toSorted((a, b) => similarity(b) - similarity(a))
        .at(0);
    return sections.filter(
        (section) =>
            RELATED_SECTIONS.has(section.heading) ||
            section === old ||
            (section.heading === "identity" && (match === "onStage" || matching.includes(section))),
    );
}

function entryMatches(
    page: MemoryPage,
    entry: MemoryPageEntry,
    reading: PageReading,
    best: ReadonlyMap<string, number> | null,
): boolean {
    return (
        !!entry.pinned ||
        !!(entry.targetPageId && reading.cast.has(entry.targetPageId)) ||
        pageNamedInTexts({ title: entry.label, aliases: [] }, reading.recentTexts) ||
        (best?.get(entryVectorText(page, entry, reading.titles)) ?? 0) >= RETRIEVAL_LIMITS.pageSimilarity
    );
}

function relatedEntries(
    page: MemoryPage,
    reading: PageReading,
    best: ReadonlyMap<string, number> | null,
): MemoryPageEntry[] {
    const allowed = allowedEntrySlots(page.type);
    if (allowed.length === 0) return [];
    const entries = shownEntries(page);
    const similarity = scoredOnce(
        (entry: MemoryPageEntry) => best?.get(entryVectorText(page, entry, reading.titles)) ?? 0,
    );
    const others = entries
        .filter((entry) => entry.slot !== "condition" && entryMatches(page, entry, reading, best))
        .sort(
            (a, b) =>
                Number(!!b.pinned) - Number(!!a.pinned) ||
                Number(!!(b.targetPageId && reading.cast.has(b.targetPageId))) -
                    Number(!!(a.targetPageId && reading.cast.has(a.targetPageId))) ||
                similarity(b) - similarity(a) ||
                b.updatedAt - a.updatedAt ||
                byCodePoint(a.id, b.id),
        )
        .slice(0, RETRIEVAL_LIMITS.entriesPerCharacter);
    return [...entries.filter(({ slot }) => slot === "condition"), ...others].sort(
        (a, b) => allowed.indexOf(a.slot) - allowed.indexOf(b.slot),
    );
}

/** Relationship lines keep their text; only matching strips bullets, collapses whitespace, and ignores case. */
function relationshipBody(body: string, page: MemoryPage, { visibleNameKeys, cast }: PageReading): string {
    const lines = body.split("\n").filter((line) => line.trim() !== "");
    if (lines.length < 2) return body;
    return lines
        .filter((line) => {
            const text = flattened(line.trim().replace(/^[-*] /, "")).toLowerCase();
            let namedAny = false;
            for (const { id, keys } of visibleNameKeys) {
                if (keys.some((key) => namesKey(text, key))) {
                    if (id !== page.id && cast.has(id)) return true;
                    namedAny = true;
                }
            }
            return !namedAny;
        })
        .join("\n");
}

/** The sections of an `always` page that this send leaves out to fit the required limit. */
const leftOutSections = (reading: PageReading, page: MemoryPage): MemorySection[] =>
    reading.withoutOldSections && page.contextMode === "always"
        ? proseSections(page).filter((section) => isOldSection(page, section))
        : [];

/**
 * The stored slots actually rendered, after relationship filtering. Duplicate headings count once;
 * a suppressed duplicate cannot hide a shown one. If any unselected duplicate was scored, its slot
 * was not matched; it is cold only when none was scored. Event knowledge is separate from these slots.
 */
function characterSlots(
    page: MemoryPage,
    rendered: readonly MemorySection[],
    best: ReadonlyMap<string, number> | null,
    renderedRelationships: readonly MemoryRelationship[],
    renderedEntries: readonly MemoryPageEntry[],
    reading: PageReading,
): NonNullable<MemoryManifestItem["slots"]> {
    const included: CharacterSectionSlot[] = [];
    const omitted: Partial<Record<CharacterSectionSlot, MemorySlotOmissionReason>> = {};
    const leftOut = leftOutSections(reading, page);
    for (const slot of CHARACTER_SECTION_SLOTS) {
        if (leftOut.some(({ heading }) => heading === slot)) {
            omitted[slot] = "budget";
            continue;
        }
        const old = page.sections.some((section) => section.heading === slot && standsAsSection(page, section));
        if ((CHARACTER_ENTRY_SLOTS as readonly string[]).includes(slot) && !old) {
            if (renderedEntries.some((entry) => entry.slot === slot)) {
                included.push(slot);
                continue;
            }
            const stored = (page.entries ?? []).filter((entry) => entry.slot === slot);
            const unsuppressed = stored.filter(({ suppressed }) => !suppressed);
            if (stored.length > 0 && unsuppressed.length === 0) continue;
            const shown = unsuppressed.filter(({ text }) => text.trim() !== "");
            omitted[slot] =
                shown.length === 0
                    ? "empty"
                    : slot === "condition" || shown.some((entry) => entryMatches(page, entry, reading, best))
                      ? "filtered"
                      : best === null || shown.every((entry) => !best.has(entryVectorText(page, entry, reading.titles)))
                        ? "cold"
                        : "not-matched";
            continue;
        }
        if (slot === "relationships" && page.relationships !== undefined) {
            if (renderedRelationships.length > 0) {
                included.push("relationships");
                continue;
            }
            const stored = page.relationships;
            const unsuppressed = stored.filter(({ suppressed }) => !suppressed);
            const shown = unsuppressed.filter(({ standing }) => standing.trim() !== "");
            if (stored.length > 0 && unsuppressed.length === 0) continue;
            omitted.relationships = shown.length === 0 ? "empty" : "filtered";
            continue;
        }
        if (rendered.some(({ heading }) => heading === slot)) {
            included.push(slot);
            continue;
        }
        const stored = page.sections.filter(({ heading }) => heading === slot);
        const unsuppressed = stored.filter(({ suppressed }) => !suppressed);
        if (stored.length > 0 && unsuppressed.length === 0) continue;
        const shown = unsuppressed.filter(({ body }) => body.trim() !== "");
        omitted[slot] =
            shown.length === 0
                ? "empty"
                : slot === "relationships"
                  ? "filtered"
                  : best === null || shown.every((section) => !best.has(sectionVectorText(page, section)))
                    ? "cold"
                    : "not-matched";
    }
    return { included, ...(Object.keys(omitted).length > 0 ? { omitted } : {}) };
}

function toPageLineEntry(entry: MemoryPageEntry, titles: ReadonlyMap<string, string>): PageLineEntry {
    return {
        slot: entry.slot,
        label: entry.label,
        text: entry.text,
        ...(entry.targetPageId && titles.has(entry.targetPageId)
            ? { targetTitle: titles.get(entry.targetPageId)! }
            : {}),
        ...(entry.disputed ? { disputed: true } : {}),
    };
}

/** Partition a character page's already-selected content into non-empty `longTerm`, `midTerm`, and `dynamic` fragments. */
function characterFragments(
    page: MemoryPage,
    sections: readonly MemorySection[],
    relationships: readonly PageLineRelationship[],
    entries: readonly PageLineEntry[],
    renderedEntries: readonly MemoryPageEntry[],
    knowledge: readonly PageKnowledge[],
    unaware: readonly string[],
    parts: readonly LanePart[],
): LaneFragmentCandidate[] {
    const fragments: LaneFragmentCandidate[] = [];
    const longTermSlots: readonly string[] = CHARACTER_LONG_TERM_SLOTS;
    const midTermSlots: readonly string[] = CHARACTER_MID_TERM_SLOTS;

    const longTermSections = sections.filter(({ heading }) => longTermSlots.includes(heading));
    const longTermEntries = entries.filter(({ slot }) =>
        (CHARACTER_LONG_TERM_SLOTS as readonly string[]).includes(slot),
    );
    if (longTermSections.length + longTermEntries.length > 0) {
        const tag = itemFragmentTag({ lane: "pages", id: page.id }, "longTerm");
        const slots = CHARACTER_LONG_TERM_SLOTS.filter(
            (slot) =>
                longTermSections.some(({ heading }) => heading === slot) ||
                longTermEntries.some((entry) => entry.slot === slot),
        );
        const abilityIds = [
            ...new Set(renderedEntries.filter(({ slot }) => slot === "abilities").map(({ id }) => id)),
        ].sort(byCodePoint);
        const longTermMeta: CommittedCharacterLongTerm = {
            identity: longTermSections.some(({ heading }) => heading === "identity"),
            abilityIds,
        };
        fragments.push({
            key: "longTerm",
            tier: "longTerm",
            line: pageLine(
                page,
                { present: [], sections: longTermSections, entries: longTermEntries, knowledge: [], unaware: [] },
                { tag },
            ),
            slots,
            tag,
            longTermMeta,
            parts: parts.filter(({ slot }) => longTermSlots.includes(slot)),
        });
    }

    const midTermSections = sections.filter(({ heading }) => midTermSlots.includes(heading));
    const midTermEntries = entries.filter(({ slot }) => (CHARACTER_MID_TERM_SLOTS as readonly string[]).includes(slot));
    if (midTermSections.length + relationships.length + midTermEntries.length > 0) {
        const tag = itemFragmentTag({ lane: "pages", id: page.id }, "midTerm");
        const slots = CHARACTER_MID_TERM_SLOTS.filter(
            (slot) =>
                midTermSections.some(({ heading }) => heading === slot) ||
                (slot === "relationships" && relationships.length > 0) ||
                midTermEntries.some((entry) => entry.slot === slot),
        );
        fragments.push({
            key: "midTerm",
            tier: "midTerm",
            line: pageLine(
                page,
                {
                    present: [],
                    sections: midTermSections,
                    relationships,
                    entries: midTermEntries,
                    knowledge: [],
                    unaware: [],
                },
                { tag },
            ),
            slots,
            tag,
            parts: parts.filter(({ slot }) => midTermSlots.includes(slot)),
        });
    }

    const dynamicSections = sections.filter(
        (section) => !longTermSections.includes(section) && !midTermSections.includes(section),
    );
    const dynamicEntries = entries.filter(({ slot }) => (CHARACTER_DYNAMIC_SLOTS as readonly string[]).includes(slot));
    if (dynamicSections.length + dynamicEntries.length + knowledge.length + unaware.length > 0) {
        const tag = itemFragmentTag({ lane: "pages", id: page.id }, "dynamic");
        const slots = CHARACTER_DYNAMIC_SLOTS.filter(
            (slot) =>
                dynamicSections.some(({ heading }) => heading === slot) ||
                dynamicEntries.some((entry) => entry.slot === slot),
        );
        fragments.push({
            key: "dynamic",
            tier: "dynamic",
            line: pageLine(
                page,
                {
                    present: [],
                    sections: dynamicSections,
                    entries: dynamicEntries,
                    knowledge,
                    unaware,
                },
                { tag },
            ),
            slots,
            tag,
            parts: parts.filter(({ slot }) => !longTermSlots.includes(slot) && !midTermSlots.includes(slot)),
        });
    }

    return fragments;
}

/**
 * What a page's line is rendered from, or why it says nothing. Under split placement it lists no
 * relationship that a dynamic section leaves out for its name, which can leave the page nothing (`never`).
 */
function lineParts(
    reading: PageReading,
    page: MemoryPage,
    sections: readonly MemorySection[],
    present: readonly string[] = [],
    best: ReadonlyMap<string, number> | null = null,
    renderedEntries: readonly MemoryPageEntry[] = shownEntries(page),
): LineParts | "never" | "not-relevant" {
    const split = reading.splitCharacterTiers;
    let withheld = false;
    let renderedRelationships: MemoryRelationship[] = [];
    let relationships: PageLineRelationship[] = [];
    if (PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined) {
        sections = sections.filter(({ heading }) => heading !== "relationships");
        const related = filterStructuredRelationships(page, reading);
        renderedRelationships = split ? toldRelationships(reading, page, related) : related;
        withheld = renderedRelationships.length < related.length;
        relationships = renderedRelationships.map((rel) => ({
            label: relationshipTargetLabel(rel.target, reading.titles),
            standing: rel.standing,
            ...(rel.disputed ? { disputed: true } : {}),
        }));
    } else if (PAGE_SLOT_SCHEMAS[page.type].hasRelationships) {
        sections = sections.flatMap((section) => {
            if (section.heading !== "relationships") return [section];
            const current = split ? currentSectionLines(section.body).join("\n") : section.body;
            const body = relationshipBody(current, page, reading);
            return body.trim() === "" ? [] : [{ ...section, body }];
        });
        const told = split ? toldRelationshipLines(reading, page, sections) : sections;
        withheld = told.length < sections.length;
        sections = told;
    }
    const entries = renderedEntries.map((entry) => toPageLineEntry(entry, reading.titles));
    const onStage = reading.stage.has(page.id);
    const known = knownFacts(page, reading, onStage, best);
    const unaware = onStage && page.type === "character" ? unawareFacts(page, reading, best) : [];
    if (
        present.length + sections.length + relationships.length + entries.length + known.length + unaware.length ===
        0
    ) {
        return withheld ? "never" : "not-relevant";
    }
    return {
        present,
        sections,
        relationships,
        renderedRelationships,
        entries,
        renderedEntries,
        knownFacts: known,
        unawareFacts: unaware,
    };
}

/** The page line and its stored slots, with separate on-stage knowledge and, under split placement, its records apart. */
function renderedPage(
    reading: PageReading,
    page: MemoryPage,
    parts: LineParts,
    best: ReadonlyMap<string, number> | null,
): ShownPage {
    const { present, sections, relationships, renderedRelationships, entries, renderedEntries } = parts;
    const knowledge = parts.knownFacts.map((fact) => factShown(reading, page, fact));
    const unaware = parts.unawareFacts.map(({ fact }) => fact);
    const records = reading.splitCharacterTiers
        ? pageParts(reading, page, {
              attendance: present.length > 0,
              sections,
              relationships: renderedRelationships,
              entries: renderedEntries,
              knownFacts: parts.knownFacts,
              unawareFacts: parts.unawareFacts,
          })
        : [];
    const fragments =
        reading.splitCharacterTiers && page.type === "character"
            ? characterFragments(page, sections, relationships, entries, renderedEntries, knowledge, unaware, records)
            : [];
    return {
        line: pageLine(page, { present, sections, relationships, entries, knowledge, unaware }),
        ...(page.type === "character"
            ? { slots: characterSlots(page, sections, best, renderedRelationships, renderedEntries, reading) }
            : {}),
        ...(fragments.length > 0 ? { fragments } : {}),
        ...(fragments.length === 0 && records.length > 0 ? { parts: records } : {}),
    };
}

/** The required lane: the scene, then the `always` pages in stored order. */
function requiredPages(reading: PageReading, best: ReadonlyMap<string, number> | null = null): LaneOffer {
    const { pages, scene, titles } = reading;
    const items: LaneCandidate[] = [];
    const excluded: ExcludedItem[] = [];
    const offer = (page: MemoryPage, reason: "scene" | "always", present?: readonly string[]) => {
        const { id } = page;
        const leftOut = leftOutSections(reading, page);
        const sections = proseSections(page).filter((section) => !leftOut.includes(section));
        const parts = lineParts(reading, page, sections, present, best);
        if (leftOut.length > 0) {
            excluded.push({ id, kind: "page", lane: "required", reason: "budget" });
        } else if (typeof parts === "string") {
            excluded.push({ id, kind: "page", lane: "required", reason: parts });
        }
        if (typeof parts !== "string") {
            items.push({
                id,
                kind: "page",
                lane: "required",
                reason,
                tier: reason === "scene" ? "dynamic" : "longTerm",
                score: 1,
                order: items.length,
                ...renderedPage(reading, page, parts, best),
            });
        }
    };
    if (scene?.contextMode === "never") {
        excluded.push({ id: scene.id, kind: "page", lane: "required", reason: "never" });
    } else if (scene) {
        const present = [...new Set(scene.participants)].flatMap((id) => titles.get(id) ?? []);
        offer(scene, "scene", present);
    }
    for (const page of pages) {
        if (page !== scene && page.contextMode === "always") {
            offer(page, "always");
        }
    }
    return { items, excluded };
}

/** The pages found on stage or by name, and those one link from them, by id. */
function foundPages(
    { visible, stage }: Pick<PageReading, "visible" | "stage">,
    texts: PageReading["recentTexts"],
): Map<string, PageMatch> {
    const found = new Map<string, PageMatch>();
    for (const page of visible) {
        if (stage.has(page.id)) {
            found.set(page.id, "onStage");
        } else if (pageNamedInTexts(page, texts)) {
            found.set(page.id, "named");
        }
    }
    const visibleIds = new Set(visible.map(({ id }) => id));
    for (const page of visible.filter(({ id }) => found.has(id))) {
        const links = [
            ...page.links,
            ...shownEntries(page).flatMap(({ targetPageId }) => targetPageId ?? []),
            ...(page.relationships ?? []).flatMap((rel) =>
                rel.pinned && !rel.suppressed && rel.standing.trim() !== "" && rel.target.kind === "page"
                    ? [rel.target.pageId]
                    : [],
            ),
        ];
        for (const link of links) {
            if (visibleIds.has(link) && !found.has(link)) {
                found.set(link, "linked");
            }
        }
    }
    return found;
}

/**
 * The pages lane in rank order, and the pages it passes over. A target of 0 closes the lane with nothing
 * embedded, as the writer warms nothing then either. `order` is the rank, so the card lists by it.
 */
async function relatedPages(
    reading: PageReading,
    found: ReadonlyMap<string, PageMatch>,
    target: number,
    embeddings: SendEmbeddings,
): Promise<LaneOffer> {
    const leaveOut = ({ id }: MemoryPage, reason: ExcludedItem["reason"]): ExcludedItem => {
        return { id, kind: "page", lane: "pages", reason };
    };
    const { pages, scene, visible } = reading;
    const excluded = pages.flatMap((page) =>
        page !== scene && page.contextMode === "never" ? [leaveOut(page, "never")] : [],
    );
    const auto = visible.filter(({ contextMode }) => contextMode !== "always");
    if (target === 0) {
        return { items: [], excluded: [...excluded, ...auto.map((page) => leaveOut(page, "not-relevant"))] };
    }

    const best = await embeddings.best([
        ...reading.facts.map((fact) => factVectorText(fact, reading.titles)),
        ...auto.flatMap((page) => [
            ...proseSections(page).map((section) => sectionVectorText(page, section)),
            ...shownEntries(page).map((entry) => entryVectorText(page, entry, reading.titles)),
            ...(PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined
                ? shownRelationships(page).map((rel) => relationshipVectorText(page, rel, reading.titles))
                : []),
        ]),
    ]);
    const ranked: RankedPage[] = [];
    for (const page of auto) {
        const shown = proseSections(page);
        const entries = shownEntries(page);
        const shownRels =
            PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined
                ? shownRelationships(page)
                : [];
        const similarity = Math.max(
            0,
            ...shown.map((section) => best?.get(sectionVectorText(page, section)) ?? 0),
            ...shownRels.map((rel) => best?.get(relationshipVectorText(page, rel, reading.titles)) ?? 0),
            ...entries.map((entry) => best?.get(entryVectorText(page, entry, reading.titles)) ?? 0),
        );
        const match = found.get(page.id) ?? (similarity >= RETRIEVAL_LIMITS.pageSimilarity ? "similarity" : null);
        // A page with nothing to say takes no candidate's place; the pages that stay are rendered below.
        const parts =
            match &&
            lineParts(reading, page, relatedSections(page, best, match), [], best, relatedEntries(page, reading, best));
        if (match && parts && typeof parts !== "string") {
            const updatedAt = Math.max(
                0,
                ...shown.map((section) => section.updatedAt),
                ...shownRels.map((rel) => rel.updatedAt),
                ...entries.map((entry) => entry.updatedAt),
            );
            ranked.push({ page, match, updatedAt, similarity, parts });
        } else {
            excluded.push(leaveOut(page, parts === "never" ? "never" : "not-relevant"));
        }
    }
    ranked.sort(
        (a, b) =>
            PAGE_MATCHES.indexOf(a.match) - PAGE_MATCHES.indexOf(b.match) ||
            b.updatedAt - a.updatedAt ||
            b.similarity - a.similarity ||
            byCodePoint(a.page.id, b.page.id),
    );
    for (const { page } of ranked.slice(RETRIEVAL_LIMITS.pageCandidates)) {
        excluded.push(leaveOut(page, "budget"));
    }
    const items = ranked
        .slice(0, RETRIEVAL_LIMITS.pageCandidates)
        .map(({ page, match, similarity, parts }, order): LaneCandidate => {
            const { line, ...shown } = renderedPage(reading, page, parts, best);
            return {
                id: page.id,
                kind: "page",
                lane: "pages",
                reason: match,
                tier: "dynamic",
                score: match === "similarity" ? PAGE_MATCH_SCORES.linked * similarity : PAGE_MATCH_SCORES[match],
                order,
                line,
                ...shown,
            };
        });
    return { items, excluded };
}

/**
 * Live-verifies committed `pages#longTerm` character fragments from `previousPrefixItems` against
 * live stored pages in `reading.visible` so off-stage characters and inactive abilities remain pinned
 * verbatim in `stable` until compaction, while any edit, suppression, deletion, `never` hide, or
 * `always` promotion fails verification and invalidates immediately. When a verified character also
 * has newly matched `identity` or `abilities` in `currentLanes`, builds a `longTermStaged` delta
 * fragment for `volatile`.
 */
export function resolveRetainedCharacterLongTerm(
    reading: PageReading,
    previousPrefixItems: readonly CommittedPrefixItem[],
    currentLanes: readonly Lane<LaneCandidate>[],
): Map<string, RetainedCharacterLongTerm> {
    const retained = new Map<string, RetainedCharacterLongTerm>();
    if (!reading.splitCharacterTiers || previousPrefixItems.length === 0) {
        return retained;
    }
    const visibleById = new Map(reading.visible.map((page) => [page.id, page]));
    const currentPagesLane = currentLanes.find(({ lane }) => lane === "pages");
    const currentPageById = new Map((currentPagesLane?.items ?? []).map((item) => [item.id, item]));

    for (const prevItem of previousPrefixItems) {
        if (prevItem.lane !== "pages" || prevItem.fragment !== "longTerm" || prevItem.characterLongTerm === undefined) {
            continue;
        }
        const meta = prevItem.characterLongTerm;
        if (!meta.identity && meta.abilityIds.length === 0) {
            continue;
        }
        const page = visibleById.get(prevItem.id);
        if (!page || page.type !== "character" || page.contextMode === "always") {
            continue;
        }

        const liveIdentitySections = proseSections(page).filter(({ heading }) => heading === "identity");
        if (meta.identity && liveIdentitySections.length === 0) {
            continue;
        }
        const liveAbilities = shownEntries(page).filter((entry) => entry.slot === "abilities");
        const liveAbilityIds = new Set(liveAbilities.map(({ id }) => id));
        if (!meta.abilityIds.every((id) => liveAbilityIds.has(id))) {
            continue;
        }

        const committedAbilitySet = new Set(meta.abilityIds);
        const retainedSections = meta.identity ? liveIdentitySections : [];
        const retainedAbilities = liveAbilities.filter((entry) => committedAbilitySet.has(entry.id));
        const retainedEntries = retainedAbilities.map((entry) => toPageLineEntry(entry, reading.titles));
        const tag = itemFragmentTag({ lane: "pages", id: page.id }, "longTerm");
        const renderedLine = pageLine(
            page,
            { present: [], sections: retainedSections, entries: retainedEntries, knowledge: [], unaware: [] },
            { tag },
        );
        if (lineHash(renderedLine) !== prevItem.rawHash) {
            continue;
        }

        const retainedSlots = CHARACTER_LONG_TERM_SLOTS.filter((slot) =>
            slot === "identity" ? retainedSections.length > 0 : retainedEntries.some((entry) => entry.slot === slot),
        );
        const fragment: LaneFragmentCandidate = {
            key: "longTerm",
            tier: "longTerm",
            line: renderedLine,
            slots: retainedSlots,
            tag,
            longTermMeta: meta,
            parts: pageParts(reading, page, { sections: retainedSections, entries: retainedAbilities }),
        };

        let stagedDelta: LaneFragmentCandidate | undefined;
        const currentLongTerm = currentPageById
            .get(page.id)
            ?.fragments?.find((cand) => cand.key === "longTerm" && cand.longTermMeta !== undefined);
        if (currentLongTerm?.longTermMeta) {
            const currentMeta = currentLongTerm.longTermMeta;
            const deltaSections = currentMeta.identity && !meta.identity ? liveIdentitySections : [];
            const deltaAbilityIds = currentMeta.abilityIds.filter((id) => !committedAbilitySet.has(id));
            const deltaAbilitySet = new Set(deltaAbilityIds);
            const deltaAbilities = liveAbilities.filter((entry) => deltaAbilitySet.has(entry.id));
            const deltaEntries = deltaAbilities.map((entry) => toPageLineEntry(entry, reading.titles));
            if (deltaSections.length + deltaEntries.length > 0) {
                const stagedTag = itemFragmentTag({ lane: "pages", id: page.id }, "longTermStaged");
                const deltaSlots = CHARACTER_LONG_TERM_SLOTS.filter((slot) =>
                    slot === "identity" ? deltaSections.length > 0 : deltaEntries.some((entry) => entry.slot === slot),
                );
                stagedDelta = {
                    key: "longTermStaged",
                    tier: "dynamic",
                    line: pageLine(
                        page,
                        { present: [], sections: deltaSections, entries: deltaEntries, knowledge: [], unaware: [] },
                        { tag: stagedTag },
                    ),
                    slots: deltaSlots,
                    tag: stagedTag,
                    parts: pageParts(reading, page, { sections: deltaSections, entries: deltaAbilities }),
                };
            }
        }

        retained.set(page.id, {
            id: page.id,
            reason: prevItem.reason,
            fragment,
            slots: { included: retainedSlots },
            ...(stagedDelta ? { stagedDelta } : {}),
        });
    }
    return retained;
}

/**
 * Embedding-free placement and page reading, including the required offer and the input's resolved lane targets.
 * Required pages never also enter the pages lane, so a page has only one item and tag. An event's
 * `sources` entry that is not an object is skipped, and its other entries still place the event.
 *
 * - Both page lanes filter a character's relationship lines against the same cast: visible pages on
 *   stage, found by name or one link, and `always` pages. A line naming another cast page or no visible
 *   page stays; other lines go. Bodies with fewer than two nonblank lines stay whole. Under split
 *   placement a relationship kept by the name of a `never` or trashed page goes too (`toldRelationships`).
 * - Knowledge comes from nonblank, unsuppressed `MemoryFact` records. `knownFacts` uses holders
 *   on stage and common facts about a page (`subjectPageId`), with the scene as a fallback for common
 *   facts without holders. Pinned facts rank first, then similarity and recency. For a character on
 *   stage, `unawareFacts` selects secrets with a visible holder, except those whose text any fact opens to
 *   that character (`openTexts`). It prefers on-stage holders, then facts about the character. Both
 *   lists belong to the page's line and count against the required cap on an `always` page.
 * - `never` hides a page everywhere: it has no item, its title is in no attendance or private label, its
 *   links are not followed, its names never match relationship lines, and a secret only it holds reaches
 *   nobody's line. A `never` scene still gives the stage.
 */
export async function prepareRetrieval(input: RetrievalInput) {
    const { pages, trash = [], entries, window, settings, targets } = input;
    // Older restores admitted malformed fields; leave those events out without changing stored rows.
    const events = input.events.filter(memoryEventHasReadableFields);
    const scene = pages.find(({ type }) => type === "scene");
    const stage = new Set(input.stage);
    if (
        scene?.placePageId &&
        pages.some(
            ({ id, type, contextMode }) => id === scene.placePageId && type !== "scene" && contextMode !== "never",
        )
    ) {
        stage.add(scene.placePageId);
    }
    const positions = new Map<string, number>();
    entries.forEach(({ messageId }, index) => {
        if (messageId !== undefined) {
            positions.set(messageId, index);
        }
    });

    const greetingIndex = entries.findIndex((entry) => entry.greeting !== undefined);
    const turnsByEntry = completedTurnsByEntry(entries);
    const excluded: ExcludedItem[] = [];
    const leaveOut = ({ id, staleReason }: MemoryEvent, reason: ExcludedItem["reason"]) => {
        // A report with a stale reason it does not know is no report, and the store checks no record's shape.
        const known = reason === "stale" ? MEMORY_STALE_REASONS.find((entry) => entry === staleReason) : undefined;
        excluded.push({ id, kind: "event", lane: "events", reason, ...(known ? { staleReason: known } : {}) });
    };
    const placed: PlacedEvent[] = [];
    for (const event of events) {
        const sources = event.sources.flatMap((source) =>
            isPlainObject(source) ? (positions.get(source.messageId) ?? []) : [],
        );
        if (greetingIndex >= 0 && storedMemoryGreeting(event.greeting)) sources.push(greetingIndex);
        sources.sort((a, b) => b - a);
        if (event.status === "retracted") {
            continue;
        }
        if (event.status === "stale") {
            leaveOut(event, "stale");
        } else if (event.suppressed) {
            leaveOut(event, "never");
        } else if (sources.length === 0) {
            leaveOut(event, "not-relevant");
        } else {
            placed.push({
                event,
                sources,
                place: sources[0],
                turn: turnsByEntry[sources[0]] ?? 0,
                chronologicalOrder: 0,
            });
        }
    }
    placed
        .toSorted(
            (a, b) =>
                a.place - b.place ||
                (a.event.createdRevision ?? 0) - (b.event.createdRevision ?? 0) ||
                byCodePoint(a.event.id, b.event.id),
        )
        .forEach((item, index) => {
            item.chronologicalOrder = index;
        });
    // Stored records are not shape-checked, so a date counts only when it is valid.
    const dateOf = ({ storyTime }: MemoryEvent) => (isStoryDate(storyTime?.date) ? storyTime.date : undefined);
    let storyDate: MemoryStoryDate | undefined;
    let storyPlace = -1;
    for (const item of placed) {
        const date = dateOf(item.event);
        if (date) {
            item.label = formatStoryDate(date);
            // On one place the later stored event wins, the one flow lists as newer.
            if (item.place >= storyPlace) {
                storyDate = date;
                storyPlace = item.place;
            }
        }
    }
    const currentTurn = sendCurrentTurn(entries);

    const query = entries
        .slice(window.start)
        .filter(hasText)
        .slice(-RETRIEVAL_LIMITS.queryMessages)
        .map((entry) => ({ ...entry, text: clampText(entry.text.trim(), RETRIEVAL_LIMITS.queryChars) }));
    const eligible = placed.filter(
        ({ event, sources }) =>
            event.sources.some((source) => isPlainObject(source) && !positions.has(source.messageId)) ||
            sources.some((index) => index < window.start || !hasText(entries[index])),
    );
    const visible = pages.filter((page) => page !== scene && page.contextMode !== "never");
    // Share the same normalized mentions across pages, entries and named relationships.
    const recentTexts = entries
        .filter(hasText)
        .slice(-RETRIEVAL_LIMITS.pageNameMessages)
        .map(({ text }) => prepareMentionText(text));
    const found = foundPages({ visible, stage }, recentTexts);
    const reading: PageReading = {
        pages,
        pagesById: new Map(pages.map((page) => [page.id, page])),
        scene,
        visible,
        visibleNameKeys: visible.map(({ id, title, aliases }) => ({
            id,
            keys: [...new Set([title, ...aliases].map((name) => flattened(name).toLowerCase()).filter(Boolean))],
        })),
        titles: new Map(pages.filter(({ contextMode }) => contextMode !== "never").map(({ id, title }) => [id, title])),
        stage,
        cast: new Set(
            visible
                .filter(({ id, contextMode }) => stage.has(id) || found.has(id) || contextMode === "always")
                .map(({ id }) => id),
        ),
        recentTexts,
        facts: (input.facts ?? []).filter((fact) => !fact.suppressed && fact.fact.trim() !== ""),
        standingEvents: new Set(events.filter(({ status }) => status === "active").map(({ id }) => id)),
        trash,
        splitCharacterTiers: Boolean(input.useDynamicSlot),
        withoutOldSections: Boolean(input.withoutOldSections),
    };
    const required = requiredPages(reading);
    const lanes: Lane<LaneCandidate>[] = [
        { lane: "required", target: settings.requiredCap, items: required.items },
        {
            lane: "flow",
            target: targets.flow > 0 ? targets.flow : settings.flowEvents > 0 ? FLOW_TARGET : 0,
            items: [],
            flow: { timeline: targets.flow > 0, titles: settings.flowEvents, full: [] },
        },
        ...(["pages", "events", "evidence", "threads"] as const).map((lane) => ({
            lane,
            target: targets[lane],
            items: [],
        })),
    ];
    return {
        input,
        stage,
        excluded,
        leaveOut,
        placed,
        storyDate,
        currentTurn,
        query,
        eligible,
        reading,
        found,
        required,
        lanes,
    };
}

/**
 * Scores a prepared send (or prepares a direct call). With embeddings disabled it does no vector
 * cache or provider work, including evidence. Direct calls receive their own bounded allowance.
 */
export async function retrieveLanes(
    host: RetrievalHost,
    input: RetrievalInput,
    options: { prepared?: Awaited<ReturnType<typeof prepareRetrieval>>; embeddings?: boolean } = {},
): Promise<RetrievedLanes> {
    const prepared = options.prepared ?? (await prepareRetrieval(input));
    const { stage, excluded, leaveOut, placed, storyDate, currentTurn, query, eligible, reading, found } = prepared;
    const { threads, entries, window, settings, targets } = input;
    const embeddings = sendEmbeddings(
        host,
        query.map(({ text }) => text),
        options.embeddings !== false,
    );
    await embeddings.records(
        recordVectorTexts(
            {
                events: eligible.toSorted((a, b) => b.place - a.place).map(({ event }) => event),
                pages: input.pages,
                facts: reading.facts,
            },
            { events: targets.events > 0, pages: targets.pages > 0 },
            found,
        ),
    );
    const { open, ranked, eventsStatus } = await rankEvents(eligible, query, stage, targets.events, embeddings);
    const relevant = new Set(ranked.map(({ event }) => event.id));
    for (const { event } of placed) {
        if (!relevant.has(event.id)) {
            leaveOut(event, "not-relevant");
        }
    }
    const candidates = ranked.slice(0, RETRIEVAL_LIMITS.eventCandidates);
    for (const { event } of ranked.slice(RETRIEVAL_LIMITS.eventCandidates)) {
        leaveOut(event, "budget");
    }

    const evidence = async (trimmed?: ReadonlySet<number>): Promise<LaneCandidate[]> =>
        targets.evidence > 0
            ? evidenceItems(
                  candidates,
                  query,
                  { entries, window, evidenceDropped: input.evidenceDropped, trimmed, events: input.events },
                  embeddings,
              )
            : [];
    const evidenceCandidates = await evidence();
    const openThreads = threadItems(threads, stage, targets.threads);

    const related = await relatedPages(reading, found, targets.pages, embeddings);
    const factBest = await embeddings.best(reading.facts.map((fact) => factVectorText(fact, reading.titles)));
    const required = requiredPages(reading, factBest);
    return {
        lanes: [
            { lane: "required", target: settings.requiredCap, items: required.items },
            {
                lane: "flow",
                target: targets.flow > 0 ? targets.flow : FLOW_TARGET,
                ...flowItems(placed, eligible, input),
            },
            { lane: "pages", target: targets.pages, items: related.items },
            {
                lane: "events",
                target: targets.events,
                items: candidates.map(({ event, turn, chronologicalOrder, reason, score, label }) => ({
                    id: event.id,
                    kind: "event",
                    lane: "events",
                    reason,
                    tier: "dynamic",
                    score,
                    order: chronologicalOrder,
                    line: eventLine(event, label, turn),
                })),
            },
            {
                lane: "evidence",
                target: targets.evidence,
                limit: RETRIEVAL_LIMITS.evidenceItems,
                items: evidenceCandidates,
            },
            { lane: "threads", target: targets.threads, items: openThreads.items },
        ],
        excluded: [...required.excluded, ...excluded, ...openThreads.excluded, ...related.excluded],
        evidence,
        get similarity() {
            return embeddings.state.similarity;
        },
        get failure() {
            return embeddings.state.failure;
        },
        eventsOpen: open,
        eventsStatus,
        deferredRecordTexts: embeddings.deferred,
        storyDate,
        currentTurn,
    };
}
