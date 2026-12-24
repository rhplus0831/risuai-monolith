import {
    type ContextMemoryExcluded,
    type ContextMemoryQuietThread,
    type ContextMemoryStage,
    type ContextMemoryWriter,
    reportedMemoryExclusions,
} from "../../../../../shared/contextReport.ts";
import type { Message } from "../../../../../shared/database.ts";
import type { HypaV3BudgetReduction } from "../../../../../shared/hypaV3Presets.ts";
import type { GenerationErrorCode } from "../../../../../shared/jobs.ts";
import type { HypaV3Settings } from "../../../../../shared/memory.ts";
import type { OpenAIChat } from "../../../../../shared/openai.ts";
import {
    type MemoryEvent,
    type MemoryFact,
    type MemoryEventsStatus,
    type MemoryGreetingSource,
    type MemoryManifestItem,
    type MemoryPage,
    type MemoryReceipt,
    type MemoryThread,
    MEMORY_GREETING_EVIDENCE_ID,
    memoryEventHasReadableFields,
    memoryThreadEnded,
    normalizeStructuredMemorySettings,
    writerFailing,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryContents } from "../../../data/memoryStore.ts";
import type { ResourceStore } from "../../../data/resourceStore.ts";
import type { MemoryHost, MemoryTokenizer } from "../host.ts";
import { blankEntry, trimHistoryToContext } from "../hypav3.ts";
import {
    cardTextTokens,
    preflightMemoryCard,
    pruneCardEvidence,
    type MemoryCard,
    type MemoryItemFragment,
    type RequiredOverLimit,
} from "./card.ts";
import { memoryDynamicRecords, memoryDynamicSelection, type MemoryDynamicSelection } from "./dynamicItems.ts";
import { factsFromEvents } from "./facts.ts";
import { isOldSection } from "./pages.ts";
import {
    buildPlacedMemoryCard,
    type MemoryCoalesceReason,
    type PlacedMemoryCard,
    type PlacementOptions,
} from "./placement.ts";
import {
    estimateCacheExpiry,
    resolvePlacementPolicy,
    type CoalescedMaintenanceReport,
    type PlacementRebuildReason,
    type PlacementSnapshot,
} from "./placementState.ts";
import { firstRawAnchorId, type RawBufferSelection, selectRawBuffer, yieldBufferedCovered } from "./rawBuffer.ts";
import {
    coveredMessages,
    type ExcludedItem,
    type LaneSpend,
    rawWindow,
    type RawWindow,
    readBudget,
    type ReadEntry,
} from "./lanes.ts";
import type { quietThreads } from "./quietThreads.ts";
import { reconcileEvents } from "./reconcile.ts";
import { prepareRetrieval, resolveRetainedCharacterLongTerm, retrieveLanes } from "./retrieve.ts";
import { chatAdoptionHold, writerPaused } from "./writer.ts";

/**
 * A send's read of Structured Memory: which stored records it sees, what of its history leaves the
 * prompt, and the memory card's entries. Nothing here writes memory records, so a preview runs all of it;
 * `structuredMemoryStep` in `assemble.ts` owns what concerns the job, the gap question and the hand-off.
 *
 * - Coverage and recorded sources answer different questions: `coveredMessages` (active and not
 *   suppressed) says which messages and greeting may leave the prompt, `recordedMessages` (any status)
 *   what the writer must
 *   not record again. History cited only by a stale or retracted event is recorded but not covered, so
 *   it stays raw unless context pressure trims it, with no work left to offer.
 * - A selection reconciles the events it is given against the stored messages (`reconcileEvents`), on a
 *   copy, before it reads them: an event whose source changed stands in for nothing in this send, and
 *   the report says why. `recordedMessages` reads the events as stored.
 * - History before the window leaves where an event covers it, then under context pressure oldest first
 *   as HypaV3's select-only path does. Evidence also searches uncovered messages that trim removes. Its
 *   rebuilt card keeps those removals; if it would make a fitting send fail, the first card and trim
 *   stand. The window and the message a continue extends are never dropped or excerpted, and the final
 *   recheck never removes them.
 * - A card with no item adds no entry, so it costs nothing. The volatile part goes into the card's
 *   entry, or under `useDynamicSlot` stays out of the history altogether so assembly places it in the
 *   template's `dynamic` card.
 * - Budget and required pages are checked before any vector access. If the cheapest enabled optional
 *   frame exhausts capacity, similarity is off, including both evidence passes. Record misses share
 *   the job's foreground allowance; the result reports deferred texts for detached warming.
 * - Required pages that do not fit end the send naming them, whatever `inlayErrorResponse` says: only a
 *   person can shorten or demote a page, so no reply may stand in for that. The old sections of `always`
 *   pages (`isOldSection`) alone end no send, since they came back to pages that had fit without them: a
 *   send that does not fit with them leaves them all out, and its report lists the pages.
 */

/** The English text of `language.structuredMemory.requiredOverCap`, which the server cannot import. */
function requiredOverCap(card: RequiredOverLimit, pages: readonly MemoryPage[], requiredCap: number): string {
    const byId = new Map(pages.map((page) => [page.id, page]));
    const listed = card.pages.map(({ id, tokens }) => `${byId.get(id)?.title ?? id} (${tokens})`);
    const scene = card.pages.some(({ id }) => byId.get(id)?.type === "scene");
    let advice = "Shorten a page, or set it to auto.";
    if (scene) {
        advice =
            card.pages.reduce((sum, page) => sum + page.tokens, 0) > requiredCap
                ? "Shorten the scene, or raise the required-page limit in Memory settings."
                : "Shorten the scene to fit the total memory budget.";
        if (card.pages.length > 1) advice += " You can also shorten another required page or set it to auto.";
    }
    return `Error: The required memory pages need ${card.tokens} tokens, over the limit of ${card.limit}: ${listed.join(", ")}. ${advice}`;
}

/** What a send reads of a chat's records. */
export type MemoryRecords = {
    /** Every event, in any status. */
    events: MemoryEvent[];
    /** Older callers may omit facts; readMemoryRecords always supplies the collection. */
    facts?: MemoryFact[];
    /** The threads not ended. */
    threads: MemoryThread[];
    /** Every page, in stored order. */
    pages: MemoryPage[];
    /** The pages in the trash. No lane reads them: split placement must not give their names (`pagesMeant`). */
    trash?: MemoryPage[];
    /** The page ids the scene page has present; empty with no scene page. */
    stage: string[];
    /** The run rows, never a run's body: that holds a whole prompt. */
    runs: MemoryContents["runs"];
    /** Whether automatic recording is paused (`writerPaused`). */
    paused: boolean;
    /** The chat waits for a person to adopt or decline its HypaV3 summaries (`chatAdoptionHold`). */
    adoptionHeld?: true;
};

/** What a selection reads besides the records, which is the same on a second pass. */
export type MemorySelectionInput = {
    host: Pick<MemoryHost, "db" | "embeddings" | "fence">;
    settings: HypaV3Settings;
    tokenizer: MemoryTokenizer;
    /** The prompt's history side before the step: examples, the new-chat marker, then the entries. */
    chats: readonly OpenAIChat[];
    /** Where the entries start in `chats`. */
    historyStart: number;
    /** One per entry of `chats` from `historyStart` on. */
    entries: readonly ReadEntry[];
    /** The chat's messages as stored, whole: what an event's sources are checked against. */
    messages: readonly Message[];
    /** The count with `chats` in it, the response budget included. */
    currentTokens: number;
    maxContextTokens: number;
    /** The message a continue extends. */
    continueMessageId: string | undefined;
    /** The text a protected tail over the context fails with. */
    tooMuchToken: string;
    /** Optional previous committed placement snapshot and policy overrides. */
    placement?: PlacementOptions;
    /** Whether the active prompt template provides a `dynamic` slot for split memory placement. */
    useDynamicSlot?: boolean;
};

/** A selection's prompt part and what its report says. */
export type MemorySelected = {
    type: "selected";
    /** The card, when it has an item, then the entries left, by identity. */
    chats: OpenAIChat[];
    currentTokens: number;
    /** The window and an older continue target: the final recheck removes neither. */
    protectedEntries: OpenAIChat[];
    /** Covered pre-window entries retained in the raw buffer: recheck yields these before uncovered history. */
    bufferedCoveredEntries: OpenAIChat[];
    /** The card's mid-term part when `useDynamicSlot` places it at the start of the `dynamic` slot. */
    midTerm: OpenAIChat | null;
    /** The card's volatile part when it stays out of `chats`; assembly places it. */
    volatile: OpenAIChat | null;
    /**
     * What `midTerm` and `volatile` hold, record by record, for a dynamic section that sends only changes
     * (`planMemoryDynamicUpdate`). Under `useDynamicSlot` alone. Assembly sends that section in their
     * place where it can (`dynamicPlacement.ts`).
     */
    dynamic?: MemoryDynamicSelection;
    /** Whether leading `chats` entries carry tiered `longTerm` prefix memory. */
    prefixMemory: boolean;
    /** Number of leading `chats` entries belonging to tiered `longTerm` prefix memory (`0` or `1`). */
    prefixMemoryCount: number;
    /** Whether `chats[0]` specifically carries `longTerm` prefix items. */
    longTermPrefixMemory: boolean;
    /** Whether this selection ran in split `dynamic`-slot mode. */
    useDynamicSlot: boolean;
    /** Whether `previous` had committed `longTerm` items prior to this selection. */
    hadPreviousLongTerm?: boolean;
    /** Tags of newly settled `longTerm` candidates staged into `volatile` during fast reuse. */
    stagedLongTermTags?: readonly string[];
    /** The tokens of the history the trim dropped. */
    gapTokens: number;
    /** What the report says of the history that left the prompt. */
    coverage: "covered" | "gap";
    budget: { maximum: number; reduced: readonly HypaV3BudgetReduction[] };
    items: MemoryManifestItem[];
    /** Runtime-only fragment metadata parallel to `items` for prompt tag verification. */
    itemFragments?: readonly (readonly MemoryItemFragment[] | undefined)[];
    excluded: ExcludedItem[];
    lanes: LaneSpend[];
    eventsStatus?: MemoryEventsStatus;
    lanesStage: "filled" | "empty" | "similarityFailed";
    /** Unique record texts deferred by this selection for detached cache warming. */
    deferredRecordTexts: number;
    /** Computed placement snapshot for the caller to commit after a successful send. */
    placement?: PlacementSnapshot;
};

/**
 * A selection that does not fit fails the send: `error` names the tokens it needs. `error` is what a send
 * shows its own way, into the chat under `inlayErrorResponse`, and `alert` always ends it with a `SendError`
 * carrying `code`, which the tab's health badge tells apart from any other failure.
 */
export type MemorySelection =
    MemorySelected | { type: "error"; error: string } | { type: "alert"; error: string; code: GenerationErrorCode };

/** A send's manifest as the step knows it. `buildContextReport` adds what only the final prompt can say. */
export type MemorySendManifest = {
    /** None verified yet. */
    items: readonly MemoryManifestItem[];
    /** Runtime-only fragment metadata parallel to `items` for prompt tag verification. */
    itemFragments?: readonly (readonly MemoryItemFragment[] | undefined)[];
    excluded: readonly ContextMemoryExcluded[];
    excludedTotal: number;
    /** Threads with due reminders, most quiet turns first. Absent when no reminder is due. */
    quietThreads?: readonly ContextMemoryQuietThread[];
    /** Total threads with due reminders, including unlisted threads. Absent when no reminder is due. */
    quietTotal?: number;
    lanes: readonly LaneSpend[];
    /** The events lane's decision at ranking, independent of later embedding failures or card spending. */
    eventsStatus?: MemoryEventsStatus;
    /** The tokens of non-blank history the trim dropped: what the badge's gap state reads. */
    gapTokens: number;
    confirmedThrough?: string;
    writer: ContextMemoryWriter;
    /** The ledger's stages before the card's. */
    stages: readonly ContextMemoryStage[];
    /** The writer stage's reason, on an input job with a memory task service. */
    writerStage?: string;
    /** Pre-recheck placement decision metadata verified against the final prompt in `buildContextReport`. */
    placementPlan?: {
        useDynamicSlot: boolean;
        tracked: boolean;
        hadPreviousLongTerm: boolean;
        plannedPrefixCount: number;
        longTermRebuilt: boolean;
        rebuildReason?: PlacementRebuildReason;
        stagedLongTermTags: readonly string[];
    };
};

/**
 * The chat's records in one synchronous read, so a send reads every event and page once. Empty for a
 * missing chat.
 */
export function readMemoryRecords(
    store: Pick<ResourceStore, "memory" | "chatMeta">,
    chaId: string,
    chatId: string,
): MemoryRecords & { facts: MemoryFact[] } {
    const contents = store.memory.readContents(chaId, chatId, {
        kinds: [],
        bodies: ["pages", "events", "threads", "facts"],
        promptOnly: true,
        trashedPages: true,
        writerStatus: true,
    });
    const runs = contents?.runs ?? [];
    const stored = contents?.bodies?.pages ?? [];
    const pages = stored.filter((page) => page.trashedAt === undefined);
    const events = contents?.bodies?.events ?? [];
    const threads = contents?.bodies?.threads ?? [];
    const facts = contents?.bodies?.facts ?? [];
    // The omitted listings also guarded adoption. Ended threads are absent from prompt bodies,
    // but still prevent adoption when no other memory remains.
    const adoptionHeld =
        contents &&
        pages.length === 0 &&
        events.length === 0 &&
        threads.length === 0 &&
        facts.length === 0 &&
        chatAdoptionHold(store, chaId, chatId, contents) > 0 &&
        store.memory.countKind(chaId, chatId, "threads") === 0;
    return {
        events: events.filter(memoryEventHasReadableFields),
        facts: facts.length > 0 ? facts : factsFromEvents(events, [...stored, ...(contents?.trashedPages ?? [])]).facts,
        threads: threads.filter(({ state }) => !memoryThreadEnded(state)),
        pages,
        // An older build can leave a trashed page listed among the live ones.
        trash: [...(contents?.trashedPages ?? []), ...stored.filter((page) => page.trashedAt !== undefined)],
        stage: pages.find(({ type }) => type === "scene")?.participants ?? [],
        runs,
        paused: writerPaused(runs),
        ...(adoptionHeld ? { adoptionHeld: true as const } : {}),
    };
}

/**
 * One `ReadEntry` per entry of `history`, the greeting (when the send has one) and then one entry for
 * each of `messages`, which built them. The greeting has no stored message behind it; its marker
 * carries the source captured during assembly, or null for an entry whose stored text cannot be cited.
 * `role` stays the stored role because assembly can rewrite prompt roles under `sendName`.
 * `text` is processed content, so evidence quotes what this prompt would have shown.
 */
export function readEntries(
    history: readonly OpenAIChat[],
    messages: readonly Message[],
    greeting: MemoryGreetingSource | null = null,
): ReadEntry[] {
    const first = history.length - messages.length;
    return history.map(({ content }, index) => {
        const message = index < first ? undefined : messages[index - first];
        return {
            messageId: message?.chatId,
            role: message?.role,
            text: content,
            ...(index < first ? { greeting } : {}),
        };
    });
}

/** `rawWindow` without the entry at `continued` among what leaves the prompt. */
function sendWindow(
    entries: readonly ReadEntry[],
    continued: number,
    options: Parameters<typeof rawWindow>[1],
): RawWindow {
    const { start, dropped } = rawWindow(entries, options);
    const left = new Set(dropped);
    left.delete(continued);
    return { start, dropped: left };
}

/** The card as prompt entries: `apart` keeps `longTerm` (`card`), optional `midTerm`, and `volatile` distinct. */
function cardEntries(
    { stable, midTerm, volatile, items }: MemoryCard,
    apart: boolean,
): { card: OpenAIChat | null; midTerm: OpenAIChat | null; volatile: OpenAIChat | null } {
    if (items.length === 0) {
        return { card: null, midTerm: null, volatile: null };
    }
    const entry = (content: string): OpenAIChat => ({ role: "system", memo: "supaMemory", content });
    if (!apart) {
        const joined = [stable, ...(midTerm ? [midTerm] : []), ...(volatile ? [volatile] : [])]
            .filter(Boolean)
            .join("\n\n");
        return { card: entry(joined), midTerm: null, volatile: null };
    }
    return {
        card: stable === "" ? null : entry(stable),
        midTerm: midTerm ? entry(midTerm) : null,
        volatile: volatile === "" ? null : entry(volatile),
    };
}

/**
 * What `records` make of the send's history. Every step counts with the job's tokenizer: the entries
 * that leave come off the count, the card's entries go on it, then the trim runs over what is left.
 * When it removes older uncovered messages and evidence is on, that lane searches them too and the
 * card is rebuilt. Its placed entries' token difference adjusts the count; growth continues trimming
 * from the history already kept, while shrinkage never restores removed entries. Excerpts therefore
 * never duplicate surviving raw text. A rebuild that would make a fitting first pass fail is discarded;
 * a smaller rebuild can rescue a first pass that did not fit. With no eligible removal or evidence off,
 * the first pass is final.
 * `input` and `records` are not changed, and every entry `chats` keeps is the same object, so a second
 * pass after the records changed starts over from it, and reconciles what it is given again.
 *
 * `coverage` is `gap` when the trim dropped non-blank history, or when covered history with something to send
 * left and the card that stands in for it is empty: the events cover it, but the model does not see
 * them. An excerpt does not undo a gap: `gapTokens` counts non-blank history removed by the accepted trims.
 * Only `gapTokens` drives the gap question, so that second case asks nothing.
 * `budget.reduced` reports only memory: headroom and extra belong to the summarizer, not this read.
 */
export type { MemoryCoalesceReason };

export type MemorySelectionSession = {
    selection: MemorySelection;
    /** Re-run placement and trim against the already-retrieved lanes when an earlier cache boundary changed. */
    coalesce?: (reason: MemoryCoalesceReason, tokenDelta?: number) => Promise<MemorySelection>;
    /**
     * Re-run history yielding and trimming against the latest decided memory card when a later card
     * (such as a lorebook snapshot rebuild) changes token usage before chat history is emitted.
     */
    retrim?: (tokenDelta: number) => Promise<MemorySelection>;
};

export async function selectMemory(
    input: MemorySelectionInput,
    records: Pick<MemoryRecords, "events" | "threads" | "pages" | "trash" | "facts" | "stage">,
): Promise<MemorySelection> {
    return (await selectMemoryWithCoalesce(input, records)).selection;
}

/**
 * Same read as `selectMemory`, also returning a lightweight coalescing rerun after fast prefix reuse. Where the
 * required pages do not fit, a second read leaves their old sections out.
 */
export async function selectMemoryWithCoalesce(
    input: MemorySelectionInput,
    records: Pick<MemoryRecords, "events" | "threads" | "pages" | "trash" | "facts" | "stage">,
): Promise<MemorySelectionSession> {
    const session = await selectionSession(input, records);
    if (session.selection.type !== "alert") return session;
    const old = records.pages.some(
        (page) => page.contextMode === "always" && page.sections.some((section) => isOldSection(page, section)),
    );
    const lighter = old ? await selectionSession(input, records, true) : session;
    return lighter.selection.type === "alert" ? session : lighter;
}

async function selectionSession(
    input: MemorySelectionInput,
    records: Pick<MemoryRecords, "events" | "threads" | "pages" | "trash" | "facts" | "stage">,
    withoutOldSections = false,
): Promise<MemorySelectionSession> {
    const { host, settings, tokenizer, chats, historyStart, entries, maxContextTokens, continueMessageId } = input;
    const structured = normalizeStructuredMemorySettings(settings.structured);
    const useDynamicSlot = input.useDynamicSlot ?? true;
    const events = reconcileEvents(records.events, input.messages);
    const continued =
        continueMessageId === undefined ? -1 : entries.findIndex(({ messageId }) => messageId === continueMessageId);
    const window = sendWindow(entries, continued, {
        windowTurns: structured.windowTurns,
        covered: coveredMessages(events),
    });

    const { maximum, reduced, targets } = readBudget(settings, maxContextTokens, host.db.maxResponse);
    const retrievalInput = {
        events,
        threads: records.threads,
        pages: records.pages,
        trash: records.trash ?? [],
        facts: records.facts ?? [],
        entries,
        window,
        stage: records.stage,
        settings: structured,
        targets,
        useDynamicSlot,
        withoutOldSections,
    };
    const prepared = await prepareRetrieval(retrievalInput);
    const requiredAlert = (card: RequiredOverLimit): MemorySelection => ({
        type: "alert",
        error: requiredOverCap(card, records.pages, structured.requiredCap),
        code: "memoryRequiredOverCap",
    });
    const preflight = await preflightMemoryCard(tokenizer, {
        maximum,
        lanes: prepared.lanes,
        storyDate: prepared.storyDate,
        currentTurn: prepared.currentTurn,
        useDynamicSlot,
    });
    host.fence();
    if (preflight.type === "requiredOverLimit") return { selection: requiredAlert(preflight) };

    const history = chats.slice(historyStart);
    const previous = input.placement?.previous;
    const policy = resolvePlacementPolicy(input.placement?.policy);
    const now = input.placement?.now ?? Date.now();
    const cacheExpiryEstimate = estimateCacheExpiry(previous, now, policy);
    const ttlExpiredCoalesce =
        policy.enabled && policy.coalesceMaintenance && useDynamicSlot && cacheExpiryEstimate?.expired === true;

    const useRawBuffer = useDynamicSlot && policy.enabled && policy.rawBufferMaxTokens > 0;
    const initialRawBuffer = useRawBuffer
        ? await selectRawBuffer({
              entries,
              history,
              window,
              previousAnchorId: previous?.rawBufferAnchorId,
              policy,
              forceTrim: ttlExpiredCoalesce,
              tokenizer,
          })
        : {
              buffered: new Set<number>(),
              dropped: window.dropped,
              bufferedTokens: 0,
              trimmed: false,
              tokenByIndex: new Map<number, number>(),
          };
    const initialEffectiveDropped = initialRawBuffer.dropped;

    const retrieved = await retrieveLanes(
        host,
        { ...retrievalInput, evidenceDropped: initialEffectiveDropped },
        { prepared, embeddings: preflight.embeddings },
    );
    const cardOptions = {
        maximum,
        storyDate: retrieved.storyDate,
        currentTurn: retrieved.currentTurn,
        useDynamicSlot,
    };
    const retainedCharacterLongTerm =
        useDynamicSlot && policy.enabled && !ttlExpiredCoalesce && previous && targets.pages > 0
            ? resolveRetainedCharacterLongTerm(prepared.reading, previous.prefixItems, retrieved.lanes)
            : undefined;
    const dynamicRecords = memoryDynamicRecords({
        reading: prepared.reading,
        placed: prepared.placed,
        threads: records.threads,
        entries,
        messages: input.messages,
    });
    type FinalizedSelectionState = {
        card: PlacedMemoryCard;
        placed: ReturnType<typeof cardEntries>;
        placedTokens: number;
        rawBuffer: Pick<RawBufferSelection, "buffered" | "bufferedTokens" | "trimmed">;
        droppedTokens: number;
        raw: OpenAIChat[];
        tailLength: number;
        protectedStart: number;
        pinned: Set<OpenAIChat>;
        bufferedTokenByEntry: Map<OpenAIChat, number>;
        similarity: typeof retrieved.similarity;
        coalescedMaintenance: CoalescedMaintenanceReport | undefined;
        appliedTokenDelta: number;
    };
    let lastFinalized: FinalizedSelectionState | undefined;

    const buildSelectedResult = (arg: {
        card: PlacedMemoryCard;
        placed: ReturnType<typeof cardEntries>;
        rawBuffer: Pick<RawBufferSelection, "buffered" | "bufferedTokens" | "trimmed">;
        raw: OpenAIChat[];
        protectedStart: number;
        pinned: Set<OpenAIChat>;
        bufferedEntrySet: ReadonlySet<OpenAIChat>;
        bufferedTokens: number;
        trimmed: { history: OpenAIChat[]; currentTokens: number };
        gapTokens: number;
        similarity: typeof retrieved.similarity;
        coalescedMaintenance: CoalescedMaintenanceReport | undefined;
    }): MemorySelected => {
        const {
            card,
            placed,
            rawBuffer,
            raw,
            protectedStart,
            pinned,
            bufferedEntrySet,
            bufferedTokens,
            trimmed,
            gapTokens,
            similarity,
            coalescedMaintenance,
        } = arg;
        const keptFinalHistory = new Set(trimmed.history);
        const unseen =
            card.items.length === 0 &&
            [...window.dropped].some((index) => !keptFinalHistory.has(history[index]) && !blankEntry(history[index]));
        const timeline = new Set(
            card.items.filter(({ lane, reason }) => lane === "flow" && reason === "timeline").map(({ id }) => id),
        );
        const admittedPages = new Set(card.items.filter(({ kind }) => kind === "page").map(({ id }) => id));
        const bufferedCoveredEntries = trimmed.history.filter((entry) => bufferedEntrySet.has(entry));
        const prevTrimCount = previous?.rawBufferTrimCount ?? 0;
        const prevCoalescedCount = previous?.coalescedCount ?? 0;
        const coalescedCount = prevCoalescedCount + (coalescedMaintenance ? 1 : 0);
        const rawBufferAnchorId = firstRawAnchorId(entries, keptFinalHistory, history);
        const placement: PlacementSnapshot | undefined = card.placement
            ? {
                  ...card.placement,
                  ...(rawBufferAnchorId !== undefined ? { rawBufferAnchorId } : {}),
                  rawBufferTokens: bufferedTokens,
                  rawBufferTrimCount: prevTrimCount + (rawBuffer.trimmed ? 1 : 0),
                  rawBufferTrimmed: rawBuffer.trimmed,
                  ...(cacheExpiryEstimate ? { cacheExpiryEstimate } : {}),
                  ...(coalescedMaintenance ? { coalescedMaintenance } : {}),
                  coalescedCount,
              }
            : undefined;
        const leadingCards = placed.card ? [placed.card] : [];
        const hasTieredPrefix = leadingCards.length > 0 && card.hasPrefixItems && useDynamicSlot;
        return {
            type: "selected",
            chats: [...leadingCards, ...trimmed.history],
            currentTokens: trimmed.currentTokens,
            protectedEntries: [...raw.slice(protectedStart), ...pinned],
            bufferedCoveredEntries,
            midTerm: placed.midTerm,
            volatile: placed.volatile,
            ...(useDynamicSlot
                ? {
                      dynamic: memoryDynamicSelection({
                          admitted: card.admitted ?? [],
                          stable: card.stable,
                          records: dynamicRecords,
                          storyDate: retrieved.storyDate,
                          currentTurn: retrieved.currentTurn,
                      }),
                  }
                : {}),
            prefixMemory: hasTieredPrefix,
            prefixMemoryCount: hasTieredPrefix ? leadingCards.length : 0,
            longTermPrefixMemory: placed.card !== null && card.hasLongTermItems === true && useDynamicSlot,
            useDynamicSlot,
            ...(card.hadPreviousLongTerm !== undefined ? { hadPreviousLongTerm: card.hadPreviousLongTerm } : {}),
            ...(card.stagedLongTermTags ? { stagedLongTermTags: card.stagedLongTermTags } : {}),
            gapTokens,
            coverage: gapTokens > 0 || unseen ? "gap" : "covered",
            // The preset's headroom and extra are the summarizer's: this budget spends neither.
            budget: { maximum, reduced: reduced.filter(({ field }) => field === "memory") },
            items: card.items,
            ...(card.itemFragments ? { itemFragments: card.itemFragments } : {}),
            // A required page listed here is in the card without its old sections.
            excluded: [...retrieved.excluded, ...card.excluded].filter(
                ({ lane, id, kind }) =>
                    (lane !== "events" || !timeline.has(id)) &&
                    !(kind === "page" && lane !== "required" && admittedPages.has(id)),
            ),
            lanes: card.spend,
            eventsStatus: retrieved.eventsStatus,
            deferredRecordTexts: retrieved.deferredRecordTexts,
            lanesStage: similarity === "failed" ? "similarityFailed" : card.items.length > 0 ? "filled" : "empty",
            ...(placement ? { placement } : {}),
        };
    };

    const finalizeSelection = async (
        coalescePendingLongTerm?: MemoryCoalesceReason,
        tokenDelta = 0,
    ): Promise<MemorySelection> => {
        let rawBuffer = initialRawBuffer;
        let effectiveDropped = initialEffectiveDropped;
        const placementOptions: PlacementOptions = {
            ...(input.placement ?? {}),
            now,
            ...(ttlExpiredCoalesce ? { forceRebuild: true } : {}),
            ...(coalescePendingLongTerm !== undefined ? { coalescePendingLongTerm } : {}),
            ...(retainedCharacterLongTerm ? { retainedCharacterLongTerm } : {}),
        };
        let card = await buildPlacedMemoryCard(tokenizer, { ...cardOptions, lanes: retrieved.lanes }, placementOptions);
        if (card.type === "requiredOverLimit") {
            return requiredAlert(card);
        }

        const prefixRebuiltCoalesce =
            policy.enabled &&
            policy.coalesceMaintenance &&
            useDynamicSlot &&
            !ttlExpiredCoalesce &&
            !card.precedingCacheCoalesced &&
            card.placement?.rebuilt === true &&
            previous !== undefined;
        let rawBufferCoalesced = false;
        const coalescedDropped = new Set<number>();
        if (prefixRebuiltCoalesce && useRawBuffer && rawBuffer.buffered.size > 0) {
            const coalescedBuffer = await selectRawBuffer({
                entries,
                history,
                window,
                previousAnchorId: previous.rawBufferAnchorId,
                policy,
                forceTrim: true,
                tokenizer,
                tokenByIndex: rawBuffer.tokenByIndex,
            });
            if (coalescedBuffer.buffered.size < rawBuffer.buffered.size) {
                for (const index of coalescedBuffer.dropped) {
                    if (!initialEffectiveDropped.has(index)) {
                        coalescedDropped.add(index);
                    }
                }
                rawBuffer = coalescedBuffer;
                effectiveDropped = rawBuffer.dropped;
                rawBufferCoalesced = true;
            }
        }
        let placed = cardEntries(card, useDynamicSlot);

        let droppedTokens = 0;
        for (const index of effectiveDropped) {
            droppedTokens += rawBuffer.tokenByIndex.get(index) ?? (await tokenizer.tokenizeChat(history[index]));
        }
        let placedTokens = 0;
        for (const entry of [placed.card, placed.midTerm, placed.volatile]) {
            if (entry) {
                placedTokens += await cardTextTokens(tokenizer, entry.content);
            }
        }
        const currentTokens = input.currentTokens + tokenDelta - droppedTokens + placedTokens;

        const raw = [...chats.slice(0, historyStart), ...history.filter((_, index) => !effectiveDropped.has(index))];
        const tailLength = history.length - window.start;
        // Nothing from the window on left, so the tail is as long in `raw` as in `history`.
        const protectedStart = raw.length - tailLength;
        const pinned = new Set(continued !== -1 && continued < window.start ? [history[continued]] : []);

        let bufferedEntrySet = new Set<OpenAIChat>();
        const bufferedTokenByEntry = new Map<OpenAIChat, number>();
        for (const index of rawBuffer.buffered) {
            const entry = history[index];
            bufferedEntrySet.add(entry);
            const tokens = rawBuffer.tokenByIndex.get(index);
            if (tokens !== undefined) {
                bufferedTokenByEntry.set(entry, tokens);
            }
        }
        let bufferedTokens = rawBuffer.bufferedTokens;

        const afterYield1 = await yieldBufferedCovered({
            raw,
            bufferedEntries: bufferedEntrySet,
            currentTokens,
            maxContextTokens,
            tokenizer,
            tokenByEntry: bufferedTokenByEntry,
        });
        bufferedTokens -= afterYield1.yieldedTokens;

        let trimmed = await trimHistoryToContext({
            raw: afterYield1.raw,
            protectedStart: afterYield1.raw.length - tailLength,
            pinned,
            maxContextTokens,
            currentTokens: afterYield1.currentTokens,
            tokenizer,
        });
        let gapTokens = trimmed.gap.tokens;
        let similarity = retrieved.similarity;
        if (targets.evidence > 0 && (trimmed.history.length < raw.length || coalescedDropped.size > 0)) {
            const kept = new Set(trimmed.history);
            const removed = new Set<number>();
            if (trimmed.history.length < raw.length) {
                history.forEach((entry, index) => {
                    if (
                        index < window.start &&
                        (entries[index].messageId !== undefined ||
                            (entries[index].greeting !== undefined && window.dropped.has(index))) &&
                        !effectiveDropped.has(index) &&
                        !pinned.has(entry) &&
                        !kept.has(entry)
                    ) {
                        removed.add(index);
                    }
                });
            }
            if (removed.size > 0 || coalescedDropped.size > 0) {
                const evidenceTrimmed =
                    coalescedDropped.size > 0 ? new Set([...removed, ...coalescedDropped]) : removed;
                const evidence = await retrieved.evidence(evidenceTrimmed);
                const nextCard = await buildPlacedMemoryCard(
                    tokenizer,
                    {
                        ...cardOptions,
                        lanes: retrieved.lanes.map((lane) =>
                            lane.lane === "evidence" ? { ...lane, items: evidence } : lane,
                        ),
                    },
                    placementOptions,
                );
                if (nextCard.type === "requiredOverLimit") {
                    return requiredAlert(nextCard);
                }
                const nextPlaced = cardEntries(nextCard, useDynamicSlot);
                let nextPlacedTokens = 0;
                for (const entry of [nextPlaced.card, nextPlaced.midTerm, nextPlaced.volatile]) {
                    if (entry) {
                        nextPlacedTokens += await cardTextTokens(tokenizer, entry.content);
                    }
                }
                const nextTokens = trimmed.currentTokens - placedTokens + nextPlacedTokens;
                let nextTrimmed = { ...trimmed, currentTokens: nextTokens, fits: nextTokens <= maxContextTokens };
                let nextGapTokens = gapTokens;
                const nextBufferedEntrySet = new Set(bufferedEntrySet);
                let nextBufferedTokens = bufferedTokens;
                if (nextPlacedTokens > placedTokens) {
                    const afterYield2 = await yieldBufferedCovered({
                        raw: trimmed.history,
                        bufferedEntries: nextBufferedEntrySet,
                        currentTokens: nextTokens,
                        maxContextTokens,
                        tokenizer,
                        tokenByEntry: bufferedTokenByEntry,
                    });
                    nextBufferedTokens -= afterYield2.yieldedTokens;
                    nextTrimmed = await trimHistoryToContext({
                        raw: afterYield2.raw,
                        // Shift by removals, not scans: a scanned pinned entry still occupies its place.
                        protectedStart: afterYield2.raw.length - tailLength,
                        pinned,
                        maxContextTokens,
                        currentTokens: afterYield2.currentTokens,
                        tokenizer,
                    });
                    nextGapTokens += nextTrimmed.gap.tokens;
                }
                if (nextTrimmed.fits || !trimmed.fits) {
                    card = nextCard;
                    placed = nextPlaced;
                    placedTokens = nextPlacedTokens;
                    trimmed = nextTrimmed;
                    gapTokens = nextGapTokens;
                    similarity = retrieved.similarity;
                    bufferedEntrySet = nextBufferedEntrySet;
                    bufferedTokens = nextBufferedTokens;
                }
            }
        }
        if (!trimmed.fits) {
            return { type: "error", error: `${input.tooMuchToken}\n\nRequired Tokens: ${trimmed.currentTokens}` };
        }
        const rebuildDetail = card.placementRebuildDetail;
        let coalescedMaintenance: CoalescedMaintenanceReport | undefined;
        if (ttlExpiredCoalesce) {
            coalescedMaintenance = {
                reason: "estimated_ttl_expired",
                rawBufferCoalesced: rawBuffer.trimmed,
                timelineCompacted: rebuildDetail?.timelineCompacted ?? false,
                tierPromoted: rebuildDetail?.tierPromoted ?? false,
            };
        } else if (prefixRebuiltCoalesce && rawBufferCoalesced) {
            coalescedMaintenance = {
                reason: "prefix_rebuilt",
                rawBufferCoalesced: true,
                timelineCompacted: rebuildDetail?.timelineCompacted ?? false,
                tierPromoted: rebuildDetail?.tierPromoted ?? false,
            };
        }
        lastFinalized = {
            card,
            placed,
            placedTokens,
            rawBuffer,
            droppedTokens,
            raw,
            tailLength,
            protectedStart,
            pinned,
            bufferedTokenByEntry,
            similarity,
            coalescedMaintenance,
            appliedTokenDelta: tokenDelta,
        };
        return buildSelectedResult({
            card,
            placed,
            rawBuffer,
            raw,
            protectedStart,
            pinned,
            bufferedEntrySet,
            bufferedTokens,
            trimmed,
            gapTokens,
            similarity,
            coalescedMaintenance,
        });
    };

    const retrimHistory = async (delta: number): Promise<MemorySelection> => {
        const state = lastFinalized;
        if (!state) {
            return selection;
        }
        const nextTokenDelta = state.appliedTokenDelta + delta;
        const bufferedEntrySet = new Set<OpenAIChat>();
        for (const index of state.rawBuffer.buffered) {
            bufferedEntrySet.add(history[index]);
        }
        let bufferedTokens = state.rawBuffer.bufferedTokens;
        const currentTokens = input.currentTokens + nextTokenDelta - state.droppedTokens + state.placedTokens;
        const afterYield = await yieldBufferedCovered({
            raw: state.raw,
            bufferedEntries: bufferedEntrySet,
            currentTokens,
            maxContextTokens,
            tokenizer,
            tokenByEntry: state.bufferedTokenByEntry,
        });
        bufferedTokens -= afterYield.yieldedTokens;
        const trimmed = await trimHistoryToContext({
            raw: afterYield.raw,
            protectedStart: afterYield.raw.length - state.tailLength,
            pinned: state.pinned,
            maxContextTokens,
            currentTokens: afterYield.currentTokens,
            tokenizer,
        });
        if (!trimmed.fits) {
            return { type: "error", error: `${input.tooMuchToken}\n\nRequired Tokens: ${trimmed.currentTokens}` };
        }
        const survivingHistory = new Set(trimmed.history);
        const survivingIds = new Set<string>();
        history.forEach((entry, index) => {
            if (!survivingHistory.has(entry)) return;
            const id = entries[index]?.greeting !== undefined ? MEMORY_GREETING_EVIDENCE_ID : entries[index]?.messageId;
            if (id !== undefined) survivingIds.add(id);
        });
        let card = state.card;
        let placed = state.placed;
        let finalTrimmed = trimmed;
        const prunedCard = pruneCardEvidence(state.card, survivingIds, { useDynamicSlot });
        if (prunedCard !== state.card) {
            const rebuiltPlaced = cardEntries(prunedCard, useDynamicSlot);
            placed = useDynamicSlot
                ? { card: state.placed.card, midTerm: state.placed.midTerm, volatile: rebuiltPlaced.volatile }
                : rebuiltPlaced;
            let nextPlacedTokens = 0;
            for (const entry of [placed.card, placed.midTerm, placed.volatile]) {
                if (entry) {
                    nextPlacedTokens += await cardTextTokens(tokenizer, entry.content);
                }
            }
            const volatileDelta = Math.max(0, state.placedTokens - nextPlacedTokens);
            card = {
                ...prunedCard,
                tokens: prunedCard.items.length === 0 ? 0 : Math.max(0, prunedCard.tokens - volatileDelta),
            };
            if (volatileDelta > 0) {
                finalTrimmed = { ...trimmed, currentTokens: Math.max(0, trimmed.currentTokens - volatileDelta) };
            }
        }
        state.appliedTokenDelta = nextTokenDelta;
        return buildSelectedResult({
            card,
            placed,
            rawBuffer: state.rawBuffer,
            raw: state.raw,
            protectedStart: state.protectedStart,
            pinned: state.pinned,
            bufferedEntrySet,
            bufferedTokens,
            trimmed: finalTrimmed,
            gapTokens: trimmed.gap.tokens,
            similarity: state.similarity,
            coalescedMaintenance: state.coalescedMaintenance,
        });
    };

    const selection = await finalizeSelection(input.placement?.coalescePendingLongTerm);
    const canCoalesceLater =
        selection.type === "selected" &&
        useDynamicSlot &&
        policy.enabled &&
        policy.coalesceMaintenance &&
        !ttlExpiredCoalesce &&
        previous !== undefined &&
        selection.hadPreviousLongTerm === true &&
        !(selection.placement?.longTermRebuilt ?? selection.placement?.rebuilt) &&
        input.placement?.coalescePendingLongTerm === undefined;
    return {
        selection,
        ...(canCoalesceLater ? { coalesce: (reason, tokenDelta = 0) => finalizeSelection(reason, tokenDelta) } : {}),
        ...(selection.type === "selected" ? { retrim: retrimHistory } : {}),
    };
}

/**
 * The writer's state at a send: what `notice` says, else whether its newest finished run failed, else
 * `pending` with the reason `repair` while an event of `events` not retracted waits for a re-record, else
 * whether the newest confirmed reply (`through`) is recorded. A skipped run says nothing about the writer.
 */
export function writerState(
    notice: Pick<MemoryReceipt, "state" | "reason"> | undefined,
    runs: MemoryRecords["runs"],
    through: string | undefined,
    recorded: ReadonlySet<string>,
    events: readonly Pick<MemoryEvent, "status" | "rerecord">[],
): ContextMemoryWriter {
    if (notice) {
        return {
            state: notice.state === "notAutomatic" ? "notAutomatic" : "paused",
            ...(notice.reason !== undefined ? { reason: notice.reason } : {}),
        };
    }
    if (writerFailing(runs)) {
        return { state: "failed" };
    }
    if (events.some(({ status, rerecord }) => rerecord && status !== "retracted")) {
        return { state: "pending", reason: "repair" };
    }
    return { state: through !== undefined && !recorded.has(through) ? "pending" : "recorded" };
}

/** The manifest of a send that ended up with `selected`: `gap` is the gap stage's reason when there was a gap. */
export function sendManifest(
    selected: MemorySelected,
    arg: {
        confirmedThrough: string | undefined;
        writer: ContextMemoryWriter;
        quiet: ReturnType<typeof quietThreads>;
        gap?: string;
        writerStage?: string;
    },
): MemorySendManifest {
    const { confirmedThrough, writer, quiet, gap, writerStage } = arg;
    return {
        items: selected.items,
        ...(selected.itemFragments ? { itemFragments: selected.itemFragments } : {}),
        excluded: reportedMemoryExclusions(selected.excluded),
        excludedTotal: selected.excluded.length,
        ...(quiet.total > 0 ? { quietThreads: quiet.listed, quietTotal: quiet.total } : {}),
        lanes: selected.lanes,
        ...(selected.eventsStatus !== undefined ? { eventsStatus: selected.eventsStatus } : {}),
        gapTokens: selected.gapTokens,
        ...(confirmedThrough !== undefined ? { confirmedThrough } : {}),
        writer,
        stages: [
            { stage: "window", reason: "chosen" },
            { stage: "lanes", reason: selected.lanesStage },
            ...(gap !== undefined ? [{ stage: "gap" as const, reason: gap }] : []),
        ],
        ...(writerStage !== undefined ? { writerStage } : {}),
        placementPlan: {
            useDynamicSlot: selected.useDynamicSlot,
            tracked: selected.placement !== undefined,
            hadPreviousLongTerm: selected.hadPreviousLongTerm === true,
            plannedPrefixCount: selected.placement
                ? selected.placement.prefixItems.length
                : selected.longTermPrefixMemory
                  ? 1
                  : 0,
            longTermRebuilt: selected.placement?.longTermRebuilt ?? selected.placement?.rebuilt ?? false,
            ...(selected.placement?.rebuildReason ? { rebuildReason: selected.placement.rebuildReason } : {}),
            stagedLongTermTags: selected.stagedLongTermTags ?? [],
        },
    };
}
