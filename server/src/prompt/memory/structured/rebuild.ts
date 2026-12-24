import { randomUUID } from "node:crypto";
import type { Chat, Message } from "../../../../../shared/database.ts";
import type { GenerationCommand, MemoryChatRef, StructuredMemoryTaskInput } from "../../../../../shared/jobs.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import {
    isWriterRun,
    greetingCited,
    memoryCostTokens,
    PAGE_SLOT_SCHEMAS,
    type MemoryEvent,
    type MemoryFact,
    memoryEventAdoptedLineage,
    type MemoryPage,
    type MemoryRelationship,
    relationshipTargetKey,
    pageEntryKey,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryPageEntry,
    memoryScreenReason,
    memoryWriterReads,
    type MemorySection,
    type MemoryThread,
    storedMemorySources,
    storedMemoryGreeting,
    type StructuredMemoryCostAnswer,
    type StructuredMemoryCostMode,
    type StructuredMemoryRebuildMode,
    type StructuredMemorySettings,
} from "../../../../../shared/structuredMemory.ts";
import type {
    MemoryChanges,
    MemoryContents,
    MemoryEventWrite,
    MemoryRebuildPlanEntry,
} from "../../../data/memoryStore.ts";
import type { ResourceKind } from "../../../data/kinds.ts";
import type { ResourceStore } from "../../../data/resourceStore.ts";
import { GenerationRunnerError, type RunningJob } from "../../../jobs/generationJobs.ts";
import { requireEffectiveCharacter, scopeChat } from "../../../jobs/jobScope.ts";
import type { GenerationRunnerDeps } from "../../../jobs/runSetup.ts";
import { jobMemoryBlockingReason, jobMemoryTaskBase } from "../../runner.ts";
import { MEMORY_TASK_LIMITS } from "../memoryTasks.ts";
import { pruneHeldCandidates, prunePageHistory, withSectionLines } from "./pages.ts";
import { factKey, factsFromEvents, mergeFactEvidence, mergeFactHolders, namesFact, withLinkedEvents } from "./facts.ts";
import { admitRecord, RECORD_REFUSALS } from "./recordJob.ts";
import { reconcileEvents } from "./reconcile.ts";
import {
    anchoredMessages,
    type ConfirmedMessage,
    confirmedWindows,
    writerGreeting,
    greetingRerecordCeiling,
    readWriterSources,
    recordedMessages,
    turnsOf,
    windowOf,
    type WriterCadence,
    writerCeiling,
    type WriterCeiling,
    type WriterWindow,
} from "./window.ts";
import { type WriterMemory, writerSettingsForDb } from "./writer.ts";

/**
 * A chat's rebuild: its records made again from its transcript, a window at a time, into staged tables
 * (`store.memory.rebuild`), so the live records and the memory revision stay as they are until one
 * atomic swap, and a run that fails or is abandoned leaves them so. The run is a row, not a task, so it
 * outlives a process. `rebuild` takes every confirmed turn and replaces what the transcript can
 * reproduce; `fresh` takes every confirmed turn and replaces every record, a person's work and the trash
 * included, so the chat's memory starts over from its messages and greeting; `backfill` takes uncited
 * messages and an unrecorded greeting and adds to the records.
 *
 * - The plan fixes message ids and any greeting source at the start (`rebuildPlan`). Rebuild and fresh
 *   attach the greeting to the first window; a rebuild excludes a greeting cited only by retracted
 *   readable events. Backfill puts an unrecorded greeting alone first when an eligible message remains.
 *   Planning and cost previews read the transcript once without hashing messages. With `omitUserMessages`,
 *   a turn with no reply left has its own window; the others group by the requested turn count. At window
 *   time a direct owner read checks the stored greeting source before any call (`rebuildWindow`). A window
 *   with neither a greeting nor a message the writer reads moves the cursor with no model call.
 * - What a rebuild keeps: a person's work is seeded at the start (`rebuildSeed`), so the writer sees those
 *   pages and a lock binds it. No event is seeded: carrying is decided at the swap (`rebuildChanges`), so a
 *   retraction that lands during the run counts, and the writer reads only what the run wrote. Replacement
 *   requires staged citations for every message and any greeting still present; greeting-only events
 *   still require a staged greeting. Shared greetings also carry trust marks.
 * - A fresh rebuild seeds nothing and its swap removes every live record, so only the adoption lineage
 *   crosses it: with none kept, an adopted chat's stored summaries would stop being resettable.
 * - A backfill stands behind records that already exist, so each of its windows is a historical write
 *   (`server/src/prompt/memory/structured/writer.ts`) on a copy of the live pages, and its swap adds events
 *   and new pages. With `omitUserMessages` on at the swap, `backfillFolds` also attaches uncited user
 *   messages to the live events covering their replies, keeping only merges that reconcile active.
 *   Its preview counts possible attachments by stored status without hashing. Rebuilding refreshes pages.
 * - Neither touches `hypaV3Data` or any chat: no receipt is written, so a stopped run leaves nothing on
 *   messages, and an adopted chat's stored summaries wait for a reset.
 * - The rest of a run is `rebuildWork` in `server/src/prompt/memory/memoryTasks.ts`, its start and resume a
 *   command job (`runMemoryRebuild`), and its lock the run row (`server/src/jobs/generationJobs.ts`).
 */

/** A chat's pages, events, and threads, whole. */
export type MemoryRecordSet = {
    pages: MemoryPage[];
    events: MemoryEvent[];
    threads: MemoryThread[];
    facts: MemoryFact[];
};

type RebuildRecords = Omit<MemoryRecordSet, "facts"> & { facts?: readonly MemoryFact[] };

/** Every record `memory` holds of a chat but its runs, with the contents listing them; null without any. */
export function readRecordSet(
    memory: Pick<WriterMemory, "readContents" | "readRecord">,
    chaId: string,
    chatId: string,
): (MemoryRecordSet & { contents: MemoryContents }) | null {
    const contents = memory.readContents(chaId, chatId);
    return (
        contents && {
            contents,
            pages: contents.pages.flatMap(({ id }) => memory.readRecord(chaId, chatId, "pages", id)?.data ?? []),
            events: contents.events.flatMap(({ id }) => memory.readRecord(chaId, chatId, "events", id)?.data ?? []),
            threads: contents.threads.flatMap(({ id }) => memory.readRecord(chaId, chatId, "threads", id)?.data ?? []),
            facts: contents.facts.flatMap(({ id }) => memory.readRecord(chaId, chatId, "facts", id)?.data ?? []),
        }
    );
}

/**
 * The messages a rebuild leaves out: cited by a retracted event and by no event that is not. So a person's
 * retraction keeps its messages out, while the event a re-record retired, whose replacement cites the same
 * messages, does not.
 */
function retractedMessages(events: readonly MemoryEvent[]): Set<string> {
    const standing = recordedMessages(events.filter(({ status }) => status !== "retracted")).messages;
    const retracted = recordedMessages(events.filter(({ status }) => status === "retracted")).messages;
    return new Set([...retracted].filter((id) => !standing.has(id)));
}

/**
 * The windows of a run, oldest first, each the message ids of `turns` turns. The confirmed messages run
 * through the newest eligible reply, inclusive, because a person's start confirms it, as a press of record
 * now does. Unlike the writer's own windows, a turn does not drop out for a recorded reply: each lists the
 * messages `mode` does not exclude (a fresh rebuild excludes none, a retraction included), and one with
 * any left counts, which is what takes the user messages an adopted chat's summaries left uncovered.
 * With `omitUserMessages`, a turn with no reply left closes any pending group and gets its own window;
 * only turns with a reply group by `turns`. A reply `screening` keeps out of the writer's windows is
 * dropped before the turns are made, so the user message before it folds into the next turn. Empty when
 * there is nothing to do. Optional older grouping uses larger windows before the recent-turn boundary,
 * capped by turns and readable UTF-8 bytes / 3. The greeting joins the first rebuild/fresh window,
 * counting toward an older window's byte cap,
 * or precedes backfill windows alone. Reads the transcript once without hashing messages; the preview
 * uses the same entries and counts greeting text separately from messages.
 */
export function rebuildPlan({
    messages,
    events,
    mode,
    turns,
    screening,
    omitUserMessages,
    greeting = null,
    olderGrouping,
}: {
    messages: readonly Message[];
    events: readonly MemoryEvent[];
    mode: StructuredMemoryRebuildMode;
    turns: 1 | 2;
    screening: WriterCadence["screening"];
    omitUserMessages?: boolean;
    greeting?: WriterWindow["greeting"] | null;
    olderGrouping?: { recentTurns: number; maxTurns: number; maxTokens: number };
}): MemoryRebuildPlanEntry[] {
    const anchored = anchoredMessages(messages);
    return rebuildEntryPlan(
        rebuildTurns(anchored, screening),
        {
            events,
            mode,
            turns,
            omitUserMessages,
            greeting,
            olderGrouping,
        },
        anchored.length > 0,
    ).map(({ entries, greeting }) => {
        const ids = entries.map(({ id }) => id);
        return greeting ? { ids, greeting: greeting.source } : ids;
    });
}

/** Only explicitly enabled settings opt into grouping; partial callers retain the legacy plan. */
export function rebuildOlderGrouping(
    settings: Partial<
        Pick<
            StructuredMemorySettings,
            "rebuildCompactOlder" | "rebuildRecentTurns" | "rebuildOlderMaxTurns" | "rebuildOlderMaxTokens"
        >
    >,
) {
    return settings.rebuildCompactOlder === true
        ? {
              recentTurns: settings.rebuildRecentTurns ?? LIMITS.rebuildRecentTurns,
              maxTurns: settings.rebuildOlderMaxTurns ?? LIMITS.rebuildOlderMaxTurns,
              maxTokens: settings.rebuildOlderMaxTokens ?? LIMITS.rebuildOlderMaxTokens,
          }
        : undefined;
}

/** Confirmed turns shared by planning and folds, with stored positions and screened replies left out. */
function rebuildTurns(
    anchored: readonly ConfirmedMessage[],
    screening: WriterCadence["screening"],
): ConfirmedMessage[][] {
    const confirmed = anchored
        .slice(0, anchored.findLastIndex(({ message }) => message.role === "char") + 1)
        .filter(({ message }) => memoryScreenReason(message, screening) === null);
    return turnsOf(confirmed);
}

/** The plan's entries, retained so a preview can count messages and bytes without rereading the transcript. */
function rebuildEntryPlan(
    confirmed: readonly (readonly ConfirmedMessage[])[],
    {
        events,
        mode,
        turns,
        omitUserMessages,
        greeting,
        olderGrouping,
    }: Omit<Parameters<typeof rebuildPlan>[0], "messages" | "screening">,
    hasAnchoredMessages: boolean,
): { entries: ConfirmedMessage[]; greeting?: WriterWindow["greeting"]; older?: boolean }[] {
    const excluded =
        mode === "backfill"
            ? recordedMessages(events).messages
            : mode === "rebuild"
              ? retractedMessages(events)
              : new Set<string>();
    const recentStart = olderGrouping ? Math.max(0, confirmed.length - olderGrouping.recentTurns) : 0;
    const open = confirmed
        .map((turn, i) => ({
            older: olderGrouping !== undefined && i < recentStart,
            entries: turn.filter(({ id }) => !excluded.has(id)),
        }))
        .filter(({ entries }) => entries.length > 0);
    const greetingForFirst =
        mode !== "backfill" &&
        (mode === "fresh" ||
            !recordedMessages(events.filter(({ status }) => status === "retracted")).greeting ||
            recordedMessages(events.filter(({ status }) => status !== "retracted")).greeting)
            ? greeting
            : undefined;
    const windows: { entries: ConfirmedMessage[]; greeting?: WriterWindow["greeting"]; older?: boolean }[] = [];
    let pending: ConfirmedMessage[] = [];
    let pendingTurns = 0;
    let pendingBytes = 0;
    let pendingOlder = false;
    const flush = () => {
        if (pending.length === 0) return;
        windows.push({ entries: pending, ...(pendingOlder ? { older: true } : {}) });
        pending = [];
        pendingTurns = 0;
        pendingBytes = 0;
    };
    for (const turn of open) {
        const readable = turn.entries.filter(({ message }) => memoryWriterReads(message, { omitUserMessages }));
        if (readable.length === 0) {
            flush();
            windows.push({ entries: turn.entries, ...(turn.older ? { older: true } : {}) });
            continue;
        }
        if (pending.length > 0 && pendingOlder && !turn.older) flush();
        const turnBytes = readable.reduce((bytes, { message }) => bytes + Buffer.byteLength(message.data, "utf8"), 0);
        if (
            turn.older &&
            olderGrouping &&
            pending.length > 0 &&
            (pendingTurns >= olderGrouping.maxTurns ||
                Math.ceil((pendingBytes + turnBytes) / 3) > olderGrouping.maxTokens)
        ) {
            flush();
        }
        if (pending.length === 0) {
            pendingOlder = turn.older;
            if (turn.older && windows.length === 0 && greetingForFirst) {
                pendingBytes = Buffer.byteLength(greetingForFirst.text, "utf8");
            }
        }
        pending.push(...turn.entries);
        pendingTurns++;
        pendingBytes += turnBytes;
        if (
            turn.older && olderGrouping
                ? pendingTurns >= olderGrouping.maxTurns || Math.ceil(pendingBytes / 3) >= olderGrouping.maxTokens
                : pendingTurns === turns
        ) {
            flush();
        }
    }
    flush();
    if (greeting && mode === "backfill" && hasAnchoredMessages && !recordedMessages(events).greeting) {
        windows.unshift({ entries: [], greeting });
    } else if (greetingForFirst && windows.length > 0) {
        windows[0].greeting = greetingForFirst;
    }
    return windows;
}

/**
 * Uncited user messages grouped by the newest active live event citing their turn's reply. Any live or
 * staged citation excludes a message, including a retracted one; suppression does not exclude a target.
 * Equal revisions prefer the later live entry. The caller supplies reconciled events for a swap and
 * stored events for a preview, so this selection hashes nothing.
 */
function backfillCandidates(
    confirmed: readonly (readonly ConfirmedMessage[])[],
    live: readonly MemoryEvent[],
    staged: readonly MemoryEvent[],
): Map<string, { event: MemoryEvent; entries: ConfirmedMessage[] }> {
    const cited = recordedMessages([...live, ...staged]).messages;
    const targets = new Map<string, MemoryEvent>();
    for (const event of live) {
        if (event.status !== "active") {
            continue;
        }
        for (const { messageId } of storedMemorySources(event.sources)) {
            const previous = targets.get(messageId);
            if (!previous || event.createdRevision >= previous.createdRevision) {
                targets.set(messageId, event);
            }
        }
    }
    const candidates = new Map<string, { event: MemoryEvent; entries: ConfirmedMessage[] }>();
    for (const turn of confirmed) {
        const reply = turn.find(({ message }) => message.role === "char");
        const event = reply && targets.get(reply.id);
        if (!event) {
            continue;
        }
        const entries = turn.filter(({ id, message }) => message.role === "user" && !cited.has(id));
        if (entries.length > 0) {
            const group = candidates.get(event.id);
            if (group) {
                group.entries.push(...entries);
            } else {
                candidates.set(event.id, { event, entries });
            }
        }
    }
    return candidates;
}

/**
 * Live events with uncited user messages attached to the events covering their replies. Both target
 * selection and the merged result must reconcile active against the stored chat, each in one batch.
 * New anchors are inserted by current position before an existing source, never re-anchoring it;
 * missing sources keep their relative place. Every other field stays as stored. A target shared by
 * several turns is returned once, or left out whole if the new list invalidates its anchors or keep.
 */
export function backfillFolds({
    messages,
    live,
    staged,
    screening,
}: {
    messages: readonly Message[];
    live: readonly MemoryEvent[];
    staged: readonly MemoryEvent[];
    screening: WriterCadence["screening"];
}): MemoryEvent[] {
    const candidates = backfillCandidates(
        rebuildTurns(anchoredMessages(messages), screening),
        reconcileEvents(live, messages),
        staged,
    );
    const positions = new Map(messages.map(({ chatId }, index) => [chatId, index]));
    const merged = [...candidates.values()].map(({ event, entries }) => {
        const additions = windowOf(entries).sources;
        const sources: MemoryEvent["sources"] = [];
        let next = 0;
        // Every addition precedes a reply this event cites, so none needs appending at the end.
        for (const source of event.sources) {
            const position = isPlainObject(source) ? positions.get(source.messageId) : undefined;
            while (position !== undefined && next < additions.length && entries[next].index < position) {
                sources.push(additions[next++]);
            }
            sources.push(source);
        }
        return { ...event, sources };
    });
    return reconcileEvents(merged, messages).filter(({ status }) => status === "active");
}

/** Whether a person marked `section`: such a section outlives a rebuild whole. */
const sectionMarked = ({ locked, pinned, suppressed, userCorrected }: MemorySection) =>
    locked || !!pinned || !!suppressed || !!userCorrected;

const relationshipMarked = ({
    locked,
    pinned,
    suppressed,
    userCorrected,
}: MemoryRelationship | MemoryPageEntry | MemoryFact) => locked || !!pinned || !!suppressed || !!userCorrected;

/**
 * What a rebuild keeps of `page` at its start, or null when nothing of it is a person's and no retained
 * thread names it: its identity, its marked sections whole, those headings' history, and no links, and of
 * the scene no attendance. The scene's `always` is code's, not a choice. A page a person merged or
 * split (`reshaped`) seeds with all of its sections and history: the arrangement is theirs, and a page
 * seeded without it would be written anew or, with nothing marked, removed at the swap.
 * A non-scene page also seeds when its grade or naming is a person's (`gradeByUser`, `namedByUser`) or
 * its `contextMode` is not `auto`, even with no marked section: these choices, including the title and
 * aliases, survive the rebuild.
 * A page named by a retained relationship, entry, fact, or thread also seeds, keeping its id.
 */
function seededPage(page: MemoryPage, named: boolean): MemoryPage | null {
    const sections = page.reshaped ? page.sections : page.sections.filter(sectionMarked);
    const relationships =
        page.relationships === undefined
            ? undefined
            : page.reshaped
              ? page.relationships
              : page.relationships.filter(relationshipMarked);
    const entries =
        page.entries === undefined ? undefined : page.reshaped ? page.entries : page.entries.filter(relationshipMarked);
    const chosen =
        page.type !== "scene" &&
        (page.gradeByUser === true || page.contextMode !== "auto" || page.namedByUser === true);
    if (
        sections.length === 0 &&
        (relationships?.length ?? 0) === 0 &&
        (entries?.length ?? 0) === 0 &&
        !chosen &&
        !page.reshaped &&
        !named
    ) {
        return null;
    }
    const headings = new Set(sections.map(({ heading }) => heading));
    const keptRelIds = new Set(relationships?.map(({ id }) => id));
    const keptEntryIds = new Set(entries?.map(({ id }) => id));
    const { participants, relationships: originalRelationships, entries: originalEntries, ...identity } = page;
    return {
        ...identity,
        sections,
        ...(relationships !== undefined ? { relationships } : {}),
        ...(entries !== undefined ? { entries } : {}),
        links: [],
        history: page.reshaped
            ? page.history
            : page.history.filter(({ heading, relationshipId, entryId }) =>
                  entryId !== undefined
                      ? keptEntryIds.has(entryId)
                      : relationshipId === undefined
                        ? heading !== null && headings.has(heading)
                        : keptRelIds.has(relationshipId),
              ),
        ...(page.type === "scene" ? { participants: [] } : {}),
    };
}

/**
 * The staged records a run starts from. A rebuild keeps the pages with a person's work on them
 * (`seededPage`), the threads a person added, and the live pages their `who` names, keeping those ids.
 * It keeps the facts a person marked or that cite no event, so that a recording of the same text finds them.
 * Other pages are written anew and a language change retitles them. A fresh rebuild seeds nothing: the
 * writer starts from an empty chat. A backfill takes the live pages verbatim, so its cast is real, and no
 * thread, since it moves none.
 * Seeded pages keep their ids for patches by `server/src/prompt/memory/structured/writer.ts`; their locks
 * still bind that writer.
 */
export function rebuildSeed(
    mode: StructuredMemoryRebuildMode,
    { pages, threads, facts = [] }: Pick<RebuildRecords, "pages" | "threads" | "facts">,
): Pick<MemoryChanges, "pages" | "threads" | "facts"> {
    if (mode === "backfill") {
        return { pages, facts: [] };
    }
    if (mode === "fresh") {
        return { pages: [], threads: [], facts: [] };
    }
    const retainedRelationships = pages.flatMap((page) =>
        page.reshaped ? (page.relationships ?? []) : (page.relationships?.filter(relationshipMarked) ?? []),
    );
    const retainedEntries = pages.flatMap((page) =>
        page.reshaped ? (page.entries ?? []) : (page.entries?.filter(relationshipMarked) ?? []),
    );
    const namedThreads = new Set(retainedEntries.flatMap(({ targetThreadId }) => targetThreadId ?? []));
    const retainedThreads = threads.filter(({ id, openedBy }) => openedBy === undefined || namedThreads.has(id));
    const retainedFacts = facts.filter((fact) => relationshipMarked(fact) || fact.provenance.length === 0);
    const namedPages = new Set([
        ...retainedRelationships.flatMap(({ target }) => (target.kind === "page" ? [target.pageId] : [])),
        ...retainedEntries.flatMap(({ targetPageId }) => targetPageId ?? []),
        ...retainedThreads.flatMap(({ who }) => who),
        ...retainedFacts.flatMap((fact) => [
            ...fact.holders.map(({ pageId }) => pageId),
            ...(fact.subjectPageId ? [fact.subjectPageId] : []),
        ]),
    ]);
    return {
        pages: pages.flatMap((page) => seededPage(page, namedPages.has(page.id)) ?? []),
        threads: retainedThreads,
        facts: retainedFacts,
    };
}

/** A window of the plan as the chat stands now, with the ceiling its commit reads it under. */
export type RebuildWindow = { window: WriterWindow; ceiling: WriterCeiling };

/**
 * The plan's window from `messages` as stored: those a send still reads and `screening` leaves in,
 * since a reply can be edited after the plan was taken, in chat order, with fresh anchors. Its own last
 * message is its ceiling, inclusive. A greeting keeps the planned source and current text; a mismatch
 * returns `windowChanged` before a model call. Alone it uses the first eligible message, exclusive,
 * or returns null if none remains. Otherwise null means neither a greeting nor a message the writer
 * reads, including a resumed window whose replies are now screened. All remaining message sources stay.
 */
export function rebuildWindow(
    messages: readonly Message[],
    entry: MemoryRebuildPlanEntry,
    screening: WriterCadence["screening"],
    omitUserMessages = false,
    greeting: WriterWindow["greeting"] | null = null,
): RebuildWindow | "windowChanged" | null {
    const ids = "ids" in entry ? entry.ids : entry;
    const storedGreeting = "ids" in entry ? storedMemoryGreeting(entry.greeting) : null;
    if (storedGreeting && !greetingCited(storedGreeting, greeting?.source ?? null)) {
        return "windowChanged";
    }
    const wanted = new Set(ids);
    const anchored = anchoredMessages(messages);
    const entries = anchored.filter(
        ({ id, message }) => wanted.has(id) && memoryScreenReason(message, screening) === null,
    );
    if (!storedGreeting && !entries.some(({ message }) => memoryWriterReads(message, { omitUserMessages }))) {
        return null;
    }
    const last = entries.at(-1);
    const ceiling = last
        ? { id: last.id, inclusive: true }
        : anchored[0]
          ? { id: anchored[0].id, inclusive: false }
          : null;
    return ceiling
        ? {
              window: {
                  ...windowOf(entries),
                  ...(storedGreeting && greeting ? { greeting: { source: storedGreeting, text: greeting.text } } : {}),
              },
              ceiling,
          }
        : null;
}

const sourceIds = ({ sources }: Pick<MemoryEvent, "sources">) =>
    storedMemorySources(sources).map(({ messageId }) => messageId);

/** The first marked row in live order wins, even if the staged id and key name different rows. */
function restoreMarkedRows<T extends { id: string }>(
    staged: readonly T[],
    marked: readonly T[],
    keyOf: (row: T) => string,
) {
    if (marked.length === 0) return { rows: [...staged], kept: new Set<string>(), replaced: new Set<string>() };
    const byId = new Map<string, number>();
    const byKey = new Map<string, number>();
    marked.forEach((row, index) => {
        const key = keyOf(row);
        if (!byId.has(row.id)) byId.set(row.id, index);
        if (!byKey.has(key)) byKey.set(key, index);
    });
    const kept = new Set(byId.keys());
    const replaced = new Set(kept);
    const restored = new Set<string>();
    const rows: T[] = [];
    for (const row of staged) {
        const index = Math.min(byId.get(row.id) ?? marked.length, byKey.get(keyOf(row)) ?? marked.length);
        const match = marked[index];
        if (!match) {
            rows.push(row);
            continue;
        }
        replaced.add(row.id);
        if (!restored.has(match.id)) {
            restored.add(match.id);
            rows.push(match);
        }
    }
    for (const row of marked) {
        if (!restored.has(row.id)) rows.push(row);
    }
    return { rows, kept, replaced };
}

/** `staged` with its sections a person marked on `live` put back whole, each with that heading's history. */
function withMarkedSections(staged: MemoryPage, live: MemoryPage): MemoryPage {
    const marked = new Map(live.sections.filter(sectionMarked).map((section) => [section.heading, section]));
    const markedRelationships = live.relationships?.filter(relationshipMarked) ?? [];
    // An old list section whose slot the rebuild filled goes back as its lines, since the two cannot share it.
    const filledSlots = new Set(staged.entries?.map(({ slot }) => slot));
    const markedEntries = withSectionLines(
        live.entries?.filter(relationshipMarked) ?? [],
        [...marked.values()].filter(({ heading }) => filledSlots.has(heading)),
        randomUUID,
    );
    if (marked.size === 0 && markedRelationships.length === 0 && markedEntries.length === 0) {
        return staged;
    }
    const supportsRelationships = PAGE_SLOT_SCHEMAS[staged.type].hasRelationships;
    const lockedLegacyRelationships = supportsRelationships && marked.get("relationships")?.locked === true;
    const hasStructuredRelationships =
        supportsRelationships &&
        !lockedLegacyRelationships &&
        (staged.relationships !== undefined || markedRelationships.length > 0);
    const { relationships: stagedRelationships, ...stagedBase } = staged;
    const {
        rows: relationships,
        kept: keptRelIds,
        replaced: replacedRelIds,
    } = restoreMarkedRows(stagedRelationships ?? [], markedRelationships, (rel) => relationshipTargetKey(rel.target));
    if (hasStructuredRelationships) marked.delete("relationships");
    const {
        rows: restoredEntries,
        kept: keptEntryIds,
        replaced: replacedEntryIds,
    } = restoreMarkedRows(staged.entries ?? [], markedEntries, (entry) => pageEntryKey(entry.slot, entry.label));
    const droppedEntryIds = new Set(
        restoredEntries
            .filter(({ id }) => !keptEntryIds.has(id))
            .toSorted((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))
            .slice(0, Math.max(0, restoredEntries.length - LIMITS.entriesPerPage))
            .map(({ id }) => id),
    );
    const entries = restoredEntries.filter(({ id }) => !droppedEntryIds.has(id));
    const entrySlots = new Set(entries.map(({ slot }) => slot));
    for (const slot of entrySlots) marked.delete(slot);
    const written = new Set(staged.sections.map(({ heading }) => heading));
    return {
        ...stagedBase,
        sections: [
            ...staged.sections.map((section) => marked.get(section.heading) ?? section),
            ...[...marked.values()].filter(({ heading }) => !written.has(heading)),
        ].filter(
            ({ heading }) => !entrySlots.has(heading) && (!hasStructuredRelationships || heading !== "relationships"),
        ),
        ...(hasStructuredRelationships ? { relationships } : {}),
        ...(staged.entries !== undefined || markedEntries.length > 0 ? { entries } : {}),
        history: prunePageHistory([
            ...live.history.filter(({ heading, relationshipId, entryId }) =>
                entryId !== undefined
                    ? keptEntryIds.has(entryId)
                    : relationshipId === undefined
                      ? heading !== null &&
                        marked.has(heading) &&
                        (!hasStructuredRelationships || heading !== "relationships")
                      : !lockedLegacyRelationships && keptRelIds.has(relationshipId),
            ),
            ...staged.history.filter(({ heading, relationshipId, entryId }) =>
                entryId !== undefined
                    ? !replacedEntryIds.has(entryId) && !droppedEntryIds.has(entryId)
                    : relationshipId === undefined
                      ? (heading === null || !marked.has(heading)) &&
                        (!hasStructuredRelationships || heading !== "relationships")
                      : hasStructuredRelationships && !lockedLegacyRelationships && !replacedRelIds.has(relationshipId),
            ),
        ]),
    };
}

/**
 * A staged event as it goes live, with no revision, which the store stamps. `pinned`, `suppressed` and
 * `userCorrected` are the union from standing overlapping live events, carried ones included, so a
 * partially rebuilt suppressed event cannot expose its surviving text. The title and summary cross
 * verbatim from an exact correction, or from all overlapping corrections joined in storage order.
 * A correction mark never crosses without its wording.
 * Adoption lineage is separate:
 * `ADOPTED_WRITER_RUN` or `adoptedSummaries` on any overlapping event, retracted ones included, keeps
 * the stored summaries resettable through later rebuilds.
 */
function swappedEvent(
    { createdRevision, ...event }: MemoryEvent,
    overlapping: readonly MemoryEvent[],
): MemoryEventWrite {
    const standing = [
        ...new Map(
            overlapping.filter(({ status }) => status !== "retracted").map((entry) => [entry.id, entry]),
        ).values(),
    ];
    const correctedStanding = standing.filter((entry) => entry.userCorrected);
    const storyTime = correctedStanding.length === 1 ? correctedStanding[0].storyTime : undefined;
    return {
        ...event,
        ...(standing.some(({ pinned }) => pinned) ? { pinned: true } : {}),
        ...(standing.some(({ suppressed }) => suppressed) ? { suppressed: true } : {}),
        ...(correctedStanding.length > 0
            ? {
                  // Writer length targets must not truncate text a person already corrected.
                  title: correctedStanding.map(({ title }) => title).join(" / "),
                  summary: correctedStanding.map(({ summary }) => summary).join("\n\n"),
                  userCorrected: true,
              }
            : {}),
        ...(storyTime?.date || storyTime?.text?.trim() ? { storyTime } : {}),
        ...(overlapping.some(memoryEventAdoptedLineage) ? { adoptedSummaries: true } : {}),
    };
}

/** Historical extractions add evidence and holders without replacing a live fact's wording or marks. */
function backfilledFacts(
    live: readonly MemoryFact[],
    staged: readonly MemoryFact[],
    standing: ReadonlySet<string>,
): { facts: MemoryFact[]; redirects: Map<string, string> } {
    const current = new Map(live.map((fact) => [fact.id, fact]));
    const changed = new Map<string, MemoryFact>();
    const redirects = new Map<string, string>();
    for (const fact of staged) {
        const existing =
            current.get(fact.id) ?? [...current.values()].find((entry) => factKey(entry.fact) === factKey(fact.fact));
        if (!existing) {
            current.set(fact.id, fact);
            changed.set(fact.id, fact);
            continue;
        }
        if (existing.id !== fact.id) redirects.set(fact.id, existing.id);
        if (existing.locked) continue;
        const merged: MemoryFact = {
            ...existing,
            ...mergeFactEvidence(existing, fact),
            holders: mergeFactHolders(existing.holders, fact.holders),
            visibility: fact.visibility === "common" ? "common" : existing.visibility,
            updatedAt: Math.max(existing.updatedAt, fact.updatedAt),
        };
        if (merged.unsupported && merged.provenance.some((id) => standing.has(id))) {
            delete merged.unsupported;
        }
        current.set(merged.id, merged);
        changed.set(merged.id, merged);
    }
    return { facts: [...changed.values()], redirects };
}

/**
 * Keep protected content alongside newly extracted evidence, dropping citations to replaced events. The marks
 * are the live fact's, since a person can give or take one during the run.
 */
function rebuiltFacts(
    live: readonly MemoryFact[],
    staged: readonly MemoryFact[],
    removedEvents: ReadonlySet<string>,
    standing: ReadonlySet<string>,
): Map<string, MemoryFact> {
    const facts = new Map(staged.map((fact) => [fact.id, fact]));
    const lostEvidence = new Set(
        [...live, ...staged].filter((fact) => fact.provenance.some((id) => removedEvents.has(id))).map(({ id }) => id),
    );
    const survivingEvidence = (fact: MemoryFact) => ({
        provenance: fact.provenance.filter((id) => !removedEvents.has(id)),
        sources: fact.sources,
    });
    const liveIds = new Set(live.map(({ id }) => id));
    const recorded = new Map(
        staged.filter(({ id }) => !liveIds.has(id)).map((fact) => [factKey(fact.fact), fact] as const),
    );
    for (const fact of live) {
        const marks = {
            ...(fact.pinned !== undefined ? { pinned: fact.pinned } : {}),
            ...(fact.suppressed !== undefined ? { suppressed: fact.suppressed } : {}),
        };
        const written = facts.get(fact.id);
        if (!written) {
            if (!relationshipMarked(fact)) continue;
            // Marked during the run, which may have recorded the same text under an id of its own.
            const copy = recorded.get(factKey(fact.fact));
            if (copy) facts.set(copy.id, { ...copy, ...marks });
            if (!copy || fact.locked || fact.userCorrected) facts.set(fact.id, fact);
            continue;
        }
        if (!fact.locked && !fact.userCorrected) {
            const { pinned, suppressed, userCorrected, ...updated } = written;
            facts.set(fact.id, { ...updated, ...marks, locked: false });
            continue;
        }
        const evidence = mergeFactEvidence(survivingEvidence(fact), survivingEvidence(written));
        if (fact.locked) {
            facts.set(fact.id, { ...fact, ...evidence });
        } else {
            const { subjectPageId, pinned, suppressed, userCorrected, ...updated } = written;
            facts.set(fact.id, {
                ...updated,
                ...evidence,
                fact: fact.fact,
                ...(fact.subjectPageId !== undefined ? { subjectPageId: fact.subjectPageId } : {}),
                ...marks,
                userCorrected: fact.userCorrected,
                locked: fact.locked,
                holders: mergeFactHolders(fact.holders, written.holders),
            });
        }
    }
    for (const [id, fact] of facts) {
        const provenance = fact.provenance.filter((eventId) => !removedEvents.has(eventId));
        facts.set(id, {
            ...fact,
            provenance,
            holders: fact.holders.map(({ sinceEventId, ...holder }) => ({
                ...holder,
                ...(sinceEventId !== undefined && !removedEvents.has(sinceEventId) ? { sinceEventId } : {}),
            })),
            ...(lostEvidence.has(id) && !provenance.some((eventId) => standing.has(eventId))
                ? { unsupported: true }
                : {}),
        });
    }
    return facts;
}

/**
 * What the swap writes of `staged` over `live`, or null for a run with no staged event and no backfill
 * fold. Rebuild and fresh modes ignore folds. Called in the swap's synchronous step, so each list is
 * read once in the run's life.
 *
 * A rebuild replaces a live event only when it is not retracted, cites something, and every cited message
 * and any cited greeting is cited by staged events, unless it also cites messages and the chat no longer
 * has a greeting: a replacement committed for everything of its sources that remains.
 * Any other is carried as it is, including every retracted event and an adopted summary whose sources
 * are gone, disabled, past the plan, or absent. Each staged event takes the marks of every standing live event
 * it shares a message or greeting with, carried ones included, so rebuilding what survives of a suppressed
 * event does not expose it, and the adoption's lineage from any such event, so later rebuilds keep the
 * reset of stored summaries. Corrected wording crosses verbatim; regrouped corrections are joined in
 * live storage order, with a single correction's meaningful story time preserved. Writer length targets
 * never truncate these user edits. Carried events keep their own text. Pages and threads not in the staged set go: a carried event
 * may then name a page that is gone and a page's `provenance` an event that is, and dangling ids are legal.
 * A section a person marked goes back whole from the live page, a corrected one too although a patch may
 * replace it in an ordinary run, with its heading's history, so the history never sits under a body it
 * does not lead to.
 *
 * A fresh rebuild writes the staged records whole and removes every live record: every event, retracted
 * ones included, every page, the trash with them, and every thread, a person's marks and choices with
 * them. Its staged events take only the adoption lineage, from any live event, so the stored summaries
 * of an adopted chat stay resettable; the page tools' reverts and corrections are gone with the pages.
 *
 * A backfill writes the staged events, the folds, and the pages that are not live: a page that is stays
 * as it stands, with any flag it gained during the run, and a link a historical event would add to it is
 * dropped. Folds omit `createdRevision`; the store preserves the revision of the existing row.
 * A confirmed delete can trash a live page after it was seeded. Rebuild and backfill skip staged copies
 * with ids in `live.contents.trash` because `live.pages` lists only active pages. Fresh removes both sets.
 */
export function rebuildChanges(
    mode: StructuredMemoryRebuildMode,
    live: RebuildRecords & { contents?: Pick<MemoryContents, "trash" | "heldCandidates"> },
    staged: RebuildRecords,
    folds: readonly MemoryEvent[] = [],
    hasCurrentGreeting = true,
): MemoryChanges | null {
    if (staged.events.length === 0 && (mode !== "backfill" || folds.length === 0)) {
        return null;
    }
    const livePages = new Map(live.pages.map((page) => [page.id, page]));
    const trashedIds = new Set(live.contents?.trash.map(({ id }) => id));
    const held = live.contents?.heldCandidates ?? [];
    const heldChanges = (pages: readonly MemoryPage[]) => {
        const kept = pruneHeldCandidates(held, pages);
        return kept !== held ? { heldCandidates: kept } : {};
    };
    if (mode === "backfill") {
        const addedPages = staged.pages.filter(({ id }) => !livePages.has(id) && !trashedIds.has(id));
        const standing = new Set(
            [...live.events, ...staged.events].filter(({ status }) => status !== "retracted").map(({ id }) => id),
        );
        const known = live.facts?.length
            ? { facts: live.facts, events: [] }
            : factsFromEvents(live.events, [...live.pages, ...(live.contents?.trash ?? [])]);
        const { facts, redirects } = backfilledFacts(known.facts, staged.facts ?? [], standing);
        // Once an event names a fact, old events are no longer read for theirs, so those are stored with it.
        const naming = facts.length > 0 || staged.events.some(({ knowledge }) => knowledge.some(namesFact));
        const linked = naming ? known.events : [];
        const stored = new Map([...(linked.length > 0 ? known.facts : []), ...facts].map((fact) => [fact.id, fact]));
        return {
            events: [
                ...staged.events.map((event) => {
                    const written = swappedEvent(event, []);
                    if (redirects.size)
                        written.knowledge = event.knowledge.map((item) => {
                            const factId = item.factId && redirects.get(item.factId);
                            return factId ? { ...item, factId } : item;
                        });
                    return written;
                }),
                ...withLinkedEvents(folds, linked).map(({ createdRevision, ...event }): MemoryEventWrite => event),
            ],
            pages: addedPages,
            ...(stored.size > 0 ? { facts: [...stored.values()] } : {}),
            ...heldChanges([...live.pages, ...addedPages]),
        };
    }
    if (mode === "fresh") {
        const lineage = live.events.some(memoryEventAdoptedLineage) ? { adoptedSummaries: true } : {};
        return {
            events: staged.events.map(({ createdRevision, ...event }) => ({ ...event, ...lineage })),
            pages: staged.pages,
            threads: staged.threads,
            facts: [...(staged.facts ?? [])],
            ...(held.length ? { heldCandidates: [] } : {}),
            remove: {
                events: live.events.map(({ id }) => id),
                pages: [...livePages.keys(), ...trashedIds],
                threads: live.threads.map(({ id }) => id),
                facts: (live.facts ?? []).map(({ id }) => id),
            },
        };
    }
    const cited = new Set(staged.events.flatMap(sourceIds));
    const greetingRecorded = staged.events.some((event) => storedMemoryGreeting(event.greeting) !== null);
    const replaced = live.events.filter((event) => {
        const ids = sourceIds(event);
        const greeting = storedMemoryGreeting(event.greeting) !== null;
        return (
            event.status !== "retracted" &&
            (ids.length > 0 || greeting) &&
            ids.every((id) => cited.has(id)) &&
            (!greeting || greetingRecorded || (!hasCurrentGreeting && ids.length > 0))
        );
    });
    const liveOrder = new Map(live.events.map(({ id }, index) => [id, index]));
    const greetingEvents = live.events.filter((event) => storedMemoryGreeting(event.greeting) !== null);
    const citing = new Map<string, MemoryEvent[]>();
    for (const event of live.events) {
        for (const id of sourceIds(event)) {
            citing.set(id, [...(citing.get(id) ?? []), event]);
        }
    }
    const stagedThreads = new Set(staged.threads.map(({ id }) => id));
    const removedEvents = new Set(replaced.map(({ id }) => id));
    const standing = new Set(
        [...live.events.filter(({ id }) => !removedEvents.has(id)), ...staged.events]
            .filter(({ status }) => status !== "retracted")
            .map(({ id }) => id),
    );
    const facts = rebuiltFacts(live.facts ?? [], staged.facts ?? [], removedEvents, standing);
    const pages = staged.pages.flatMap((page) => {
        if (trashedIds.has(page.id)) return [];
        const stored = livePages.get(page.id);
        return stored ? withMarkedSections(page, stored) : page;
    });
    const stagedPages = new Set(pages.map(({ id }) => id));
    return {
        events: staged.events.map((event) =>
            swappedEvent(
                event,
                [
                    ...sourceIds(event).flatMap((id) => citing.get(id) ?? []),
                    ...(storedMemoryGreeting(event.greeting) ? greetingEvents : []),
                ].sort((a, b) => liveOrder.get(a.id)! - liveOrder.get(b.id)!),
            ),
        ),
        pages,
        ...heldChanges(pages),
        threads: staged.threads,
        facts: [...facts.values()],
        remove: {
            events: replaced.map(({ id }) => id),
            pages: live.pages.flatMap(({ id }) => (stagedPages.has(id) ? [] : [id])),
            threads: live.threads.flatMap(({ id }) => (stagedThreads.has(id) ? [] : [id])),
            facts: (live.facts ?? []).flatMap(({ id }) => (facts.has(id) ? [] : [id])),
        },
    };
}

/**
 * The store a rebuild's writer and its commits work on: the staged records in place of the live ones, with
 * a closing commit, the one with a `recorded` run, moving the cursor, so progress and what it stands for
 * commit together. Greeting validation and the adoption check both use the live store. A run's
 * own commits must pass `commitWindow`, so the staged store reports no rebuild in progress.
 */
export function rebuildStore(
    store: Pick<ResourceStore, "memory" | "chatMeta" | "readMessageEvidence" | "messagesLocked" | "get">,
) {
    const { staged } = store.memory.rebuild;
    return {
        get: store.get,
        chatMeta: store.chatMeta,
        readMessageEvidence: store.readMessageEvidence,
        messagesLocked: store.messagesLocked,
        memory: {
            ...staged,
            allowsAdoption: store.memory.allowsAdoption,
            write: (
                chaId: string,
                chatId: string,
                options: Parameters<ResourceStore["memory"]["write"]>[2],
                changes: MemoryChanges,
            ) =>
                staged.write(
                    chaId,
                    chatId,
                    {
                        ...options,
                        advance: changes.runs?.some((run) => isWriterRun(run) && run.result === "recorded") ?? false,
                    },
                    changes,
                ),
            rebuild: { status: () => null },
        },
    };
}

/** Count windows with readable messages or a greeting, using greeting text only for greeting-only work. */
function windowsCost(
    windows: readonly Pick<WriterWindow, "messages" | "greeting">[],
    settings: Pick<WriterCadence, "omitUserMessages">,
): StructuredMemoryCostAnswer {
    let calls = 0;
    let messages = 0;
    let bytes = 0;
    for (const { messages: windowMessages, greeting } of windows) {
        const read = windowMessages.filter((message) => memoryWriterReads(message, settings));
        if (read.length === 0) {
            if (!greeting) continue;
            bytes += Buffer.byteLength(greeting.text, "utf8");
        }
        calls++;
        messages += read.length;
        for (const { data } of read) bytes += Buffer.byteLength(data, "utf8");
    }
    return {
        calls,
        messages,
        estimatedTokens: memoryCostTokens(bytes, calls),
    };
}

/**
 * What a rebuild, a start over, or a fill gaps would cost, from the chat as stored and its live records;
 * null for a missing chat. Synchronous and read-only, so a route can decide on it in the step that writes.
 * It reads the transcript once, counting windows with a greeting or message the writer reads, and their
 * stored UTF-8 bytes; the greeting is not counted as a message. No message hashing or writer window
 * building. A backfill with `omitUserMessages` also counts possible folds by stored status;
 * reconciliation at the swap can reject them. The greeting is the one of the chat's effective
 * character: the card the chat is pinned to (`versionsKind` reads its snapshot), or its owner's
 * current one. A chat pinned to a snapshot that is gone throws `CharacterVersionGoneError`, so no
 * caller decides on a count made without the chat's greeting.
 */
export function rebuildCost(
    store: Pick<ResourceStore, "memory" | "readChatSource" | "get">,
    { chaId, chatId }: MemoryChatRef,
    { mode, turns }: { mode: StructuredMemoryRebuildMode; turns: 1 | 2 },
    charactersKind: ResourceKind,
    versionsKind?: ResourceKind,
): StructuredMemoryCostAnswer | null {
    const chat = store.readChatSource(chaId, chatId).data as Chat | null;
    if (!chat) {
        return null;
    }
    // A route has no job scope, so what the preset screens or omits is read from the store.
    const settings = store.memory.readWriterSettings(chat.memoryPresetId);
    const { screening, omitUserMessages } = settings;
    const olderGrouping = rebuildOlderGrouping(settings);
    const greeting = writerGreeting(
        requireEffectiveCharacter(store, { characters: charactersKind, versions: versionsKind }, chaId, chat),
        chat,
    );
    const events: MemoryEvent[] = [];
    if (mode !== "fresh") store.memory.forEachEvent(chaId, chatId, (event) => events.push(event));
    const anchored = anchoredMessages(chat.message);
    const confirmed = rebuildTurns(anchored, screening);
    const plan = rebuildEntryPlan(
        confirmed,
        {
            events,
            mode,
            turns,
            omitUserMessages,
            greeting,
            olderGrouping,
        },
        anchored.length > 0,
    );
    let calls = 0;
    let messages = 0;
    let bytes = 0;
    let groupedOlder = false;
    for (const { entries, greeting, older } of plan) {
        let read = !!greeting;
        if (greeting) bytes += Buffer.byteLength(greeting.text, "utf8");
        for (const { message } of entries) {
            if (!memoryWriterReads(message, { omitUserMessages })) {
                continue;
            }
            read = true;
            messages++;
            bytes += Buffer.byteLength(message.data, "utf8");
        }
        if (read) {
            calls++;
            if (olderGrouping && older) groupedOlder = true;
        }
    }
    return {
        calls,
        messages,
        estimatedTokens: memoryCostTokens(bytes, calls),
        ...(groupedOlder ? { groupedOlder: true } : {}),
        ...(mode === "backfill" && omitUserMessages
            ? {
                  folds: [...backfillCandidates(confirmed, events, []).values()].reduce(
                      (count, { entries }) => count + entries.length,
                      0,
                  ),
              }
            : {}),
    };
}

/**
 * What a press would cost, from the chat as stored and its live records; null for a missing chat. Reads only.
 * `turns` is what the tab would ask of a rebuild or a backfill, whose preview is `rebuildCost`.
 * Record now's windows are the writer's own, in windows of `turns` turns, because a route has no job scope
 * to read the cadence from, up to `maxWriterWindows`, marked events first. It plans with the current
 * greeting and the manual greeting-only ceiling. Greeting-only windows add a call without adding a message.
 * The greeting is the chat's effective character's, as in `rebuildCost`, and a chat pinned to a
 * snapshot that is gone throws `CharacterVersionGoneError`.
 */
export async function memoryWorkCost(
    store: Pick<ResourceStore, "memory" | "readChatSource" | "get">,
    { chaId, chatId }: MemoryChatRef,
    { mode, turns, through }: { mode: StructuredMemoryCostMode; turns: 1 | 2; through?: string },
    charactersKind: ResourceKind,
    versionsKind?: ResourceKind,
): Promise<StructuredMemoryCostAnswer | null> {
    if (mode !== "record") {
        return rebuildCost(store, { chaId, chatId }, { mode, turns }, charactersKind, versionsKind);
    }
    const chat = store.readChatSource(chaId, chatId).data as Chat | null;
    if (!chat) {
        return null;
    }
    // A route has no job scope, so what the preset screens or omits is read from the store.
    const { screening, omitUserMessages } = store.memory.readWriterSettings(chat.memoryPresetId);
    const greeting = writerGreeting(
        requireEffectiveCharacter(store, { characters: charactersKind, versions: versionsKind }, chaId, chat),
        chat,
    );
    const { recorded, rerecord } = readWriterSources(store, chaId, chatId);
    const confirmedBefore =
        through ?? writerCeiling(chat.message) ?? greetingRerecordCeiling(chat.message, rerecord, greeting);
    const windows =
        confirmedBefore === null
            ? null
            : await confirmedWindows({
                  messages: chat.message,
                  confirmedBefore,
                  inclusive: through !== undefined,
                  recorded,
                  greeting,
                  cadence: {
                      cadence: "everyK",
                      cadenceTurns: turns,
                      cadenceTokens: 1,
                      cadenceRatio: 0.5,
                      screening,
                      omitUserMessages,
                  },
                  maxContext: 0,
                  tokenizer: { tokenizeChat: () => Promise.resolve(0) },
                  limit: MEMORY_TASK_LIMITS.maxWriterWindows,
                  manual: true,
                  rerecord,
              });
    return windowsCost(windows ?? [], { omitUserMessages });
}

const refusal = (message: string) => new GenerationRunnerError(409, message, { stage: "setup" });

/** A fresh plan needs only the chat's existence. Backfill needs citations and live pages for its cast. */
function rebuildInputs(
    memory: ResourceStore["memory"],
    characterId: string,
    chatId: string,
    mode: StructuredMemoryRebuildMode,
): RebuildRecords | null {
    if (mode === "fresh") {
        return memory.readRevision(characterId, chatId) === null ? null : { pages: [], events: [], threads: [] };
    }
    if (mode === "backfill") {
        return (
            memory.readContents(characterId, chatId, {
                kinds: [],
                bodies: ["pages", "events"],
                promptOnly: true,
            })?.bodies ?? null
        );
    }
    return readRecordSet(memory, characterId, chatId);
}

/**
 * The `memoryRebuild` command: a person's start or resume of a chat's rebuild. A job because it brings the
 * tab's context, the chat's slot, and the whole of admission, and because the service keeps no input across
 * a restart, so a resume after one takes a fresh input.
 *
 * Admitted as record now is, so a chat that waits for its adoption choice stays held. Past that it is
 * refused when the memory model needs the tab, which a chained task cannot reach, with no service, while
 * the chat's task is live, when a start finds a run there, and when a resume finds none, or one the whole
 * chat was replaced under: only abandoning is left then. The run's first write and its task are one
 * synchronous step: a start refused there abandons what it began, and a refused resume leaves the run.
 * A resume takes the settings as they stand, so a language change mid-run leaves a mix.
 */
export async function runMemoryRebuild(
    job: RunningJob,
    command: Extract<GenerationCommand, { type: "memoryRebuild" }>,
    deps: GenerationRunnerDeps,
): Promise<void> {
    const { store, memoryTasks } = deps;
    const { characterId, chatId } = job.context;
    const chatRef = { chaId: characterId, chatId };
    const scope = admitRecord(job, deps, undefined);
    if (jobMemoryBlockingReason(scope) !== null) {
        throw refusal("The memory model needs this tab, so a rebuild cannot run on the server");
    }
    if (!memoryTasks) {
        throw refusal("Rebuilding needs the server's memory tasks, which are off");
    }
    const task = memoryTasks.status(chatRef)?.state;
    if (task === "queued" || task === "running") {
        throw refusal("The memory writer is working in this chat. Try again when it ends.");
    }
    const owner = scope.db.characters.find((entry) => entry?.chaId === characterId);
    const queue = (plan: readonly MemoryRebuildPlanEntry[]) => {
        const last = plan.at(-1);
        const input: StructuredMemoryTaskInput = {
            ...jobMemoryTaskBase({
                job,
                scope,
                sourceGeneration: scope.chatSourceGeneration!,
                speakerId: characterId,
                fromChain: false,
                chatAdditionalTokens: 0,
            }),
            kind: "structuredMemory",
            confirmedBefore: (last && ("ids" in last ? last.ids : last).at(-1)) ?? "",
            rebuild: true,
        };
        return memoryTasks.rebuild(input);
    };
    const queueRefusal = (reason: keyof typeof RECORD_REFUSALS) => {
        const { status, message } = RECORD_REFUSALS[reason];
        return new GenerationRunnerError(status, message, { stage: "setup" });
    };
    const run = store.memory.rebuild.status(characterId, chatId);
    if ("resume" in command) {
        if (!run) {
            throw refusal("This chat has no rebuild to resume");
        }
        if (!run.resumable) {
            throw refusal("This chat was replaced after its rebuild began, so the rebuild can only be abandoned");
        }
        job.assertWritable?.();
        const answer = queue(store.memory.rebuild.plan(characterId, chatId) ?? []);
        if (answer.outcome === "refused") {
            throw queueRefusal(answer.reason);
        }
        store.memory.rebuild.noteStop(characterId, chatId, { epoch: job.epoch });
    } else {
        if (run) {
            throw refusal("This chat already holds a rebuild");
        }
        const { mode, turns } = command;
        const records = rebuildInputs(store.memory, characterId, chatId, mode);
        const settings = writerSettingsForDb(scope.db);
        const { screening, omitUserMessages } = settings;
        const plan = rebuildPlan({
            messages: scopeChat(scope)?.message ?? [],
            greeting: writerGreeting(owner, scopeChat(scope)),
            events: records?.events ?? [],
            mode,
            turns,
            screening,
            omitUserMessages,
            olderGrouping: rebuildOlderGrouping(settings),
        });
        if (!records || plan.length === 0) {
            throw refusal("This chat has no turn to record");
        }
        job.assertWritable?.();
        store.memory.rebuild.begin(characterId, chatId, { epoch: job.epoch, mode, plan }, rebuildSeed(mode, records));
        const answer = queue(plan);
        if (answer.outcome === "refused") {
            store.memory.rebuild.abandon(characterId, chatId, job.epoch);
            throw queueRefusal(answer.reason);
        }
    }
    // Synchronous after queueing: the service starts a queued input on a later turn, so after this terminal.
    job.emit({ type: "done", revision: store.chatRevision(characterId, chatId) });
}
