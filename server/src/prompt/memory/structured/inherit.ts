import { randomUUID } from "node:crypto";
import type { Message } from "../../../../../shared/database.ts";
import {
    convertLegacyRelationshipsSection,
    type MemoryAnchoredSource,
    type MemoryEvent,
    type MemoryFact,
    type MemoryPage,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemorySection,
    type MemorySectionContent,
    type MemorySource,
    type MemoryThread,
    memoryThreadEnded,
    pageEntryKey,
    relationshipTargetKey,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryPageEntry,
    storedMemorySources,
    storedMemoryGreeting,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryChanges, MemoryEventWrite } from "../../../data/memoryStore.ts";
import {
    historyTargetKey,
    revertedEntry,
    revertedRelationship,
    withScenePlaceLink,
    withSectionLines,
} from "./pages.ts";
import { mergeFactEvidence, rewindFact } from "./facts.ts";

/**
 * What a chat copied or branched from another starts with, without any I/O: the source chat's records as
 * far as the new chat's messages support them. The route owns the fence and the write.
 *
 * - A source maps by id, whatever its hash: a copy shares its source's ids, and reconciliation answers for
 *   a message that no longer matches, in the new chat as in the old. Else it maps by position: the two
 *   chats' messages there read alike, and the new chat's is no copy of another source-chat message. An
 *   unanchored source never maps. A mapped source keeps `hash` and `index`, and only `messageId` changes:
 *   the stored gaps are what show an insertion, so a current position would make such an event read whole.
 * - An event crosses when it cites a message or a greeting and every message maps. Greeting-only events
 *   cross copies and branches; `greeting` and `greetingKept` stay verbatim, even when the new chat's
 *   greeting differs, because the copy shares the recorded past. It crosses as stored, marks and `status`
 *   included: `recordedMessages` counts a retracted event, so leaving one out would let the writer record
 *   again what a person retracted. `keptState` stays verbatim: remapped ids no longer match that
 *   acknowledgment; an active event with otherwise-whole anchors still reads active under
 *   `reconcileMemoryEvents` in `shared/structuredMemory.ts`. Only `rerecord` stays behind: it is a request
 *   about the source chat, and on a copy the next automatic hand-off would spend a model call nobody
 *   asked for. A changed source still reads `changed`, so the panel offers the repair.
 * - An event that does not cross is behind when a source that did not map names a message the source chat
 *   holds and the new chat does not: that is what lies after the branch point. Any other just stays out,
 *   so a plain copy, whose messages are all there, drops dead evidence and undoes nothing.
 * - Only a behind event undoes anything. A section's body is replaced whole while its `provenance`
 *   accumulates, and a send does not hide an unsupported section, so a section is rewound by the page's
 *   own history rather than flagged. A change the bounded history lost cannot be undone: that text stays,
 *   and a section that still names a behind event is `unsupported`, as is one left with no standing
 *   evidence. No body is blanked and nothing is `suppressed`: `changeSection` keeps trust flags, so a
 *   suppressed slot would stay hidden past the writer's next text, and no edit clears it.
 * - A thread a behind event moved takes the state the crossing events give it.
 */

/** A build's input, all as stored: the source chat's records and both chats' messages. */
export type MemoryInheritance<M> = {
    pages: readonly MemoryPage[];
    events: readonly MemoryEvent[];
    threads: readonly MemoryThread[];
    facts?: readonly MemoryFact[];
    sourceMessages: readonly M[];
    /** The new chat's messages. */
    messages: readonly M[];
    hashOf: (message: M) => string;
};

/** How one source chat's sources read in the new chat. */
type SourceMap = {
    /** `source` as the new chat cites it, or null when it does not map. */
    mapped(source: MemorySource): MemorySource | null;
    /** Whether the source chat holds the message `source` names and the new chat does not. */
    leftBehind(source: MemorySource): boolean;
};

/** Each chat's lookups are built once and each message is hashed at most once: a chat can hold thousands. */
function sourceMap<M extends Pick<Message, "chatId">>({
    sourceMessages,
    messages,
    hashOf,
}: Pick<MemoryInheritance<M>, "sourceMessages" | "messages" | "hashOf">): SourceMap {
    const positions = new Map<string, number>();
    sourceMessages.forEach(({ chatId }, index) => {
        if (chatId !== undefined) {
            positions.set(chatId, index);
        }
    });
    const ids = new Set(messages.map(({ chatId }) => chatId));
    const hashes = new Map<M, string>();
    const hashed = (message: M) => {
        const hash = hashes.get(message) ?? hashOf(message);
        hashes.set(message, hash);
        return hash;
    };
    /** The new chat's id for a message it has no id of: the message at the same place, reading alike. */
    const byPosition = (messageId: string): string | undefined => {
        const position = positions.get(messageId);
        if (position === undefined) {
            return undefined;
        }
        const message = messages[position];
        const id = message?.chatId;
        return typeof id === "string" && !positions.has(id) && hashed(message) === hashed(sourceMessages[position])
            ? id
            : undefined;
    };
    const mappedId = ({ messageId }: MemoryAnchoredSource) => (ids.has(messageId) ? messageId : byPosition(messageId));
    return {
        mapped(source) {
            const messageId = source.hash === null ? undefined : mappedId(source);
            return messageId === undefined ? null : { ...source, messageId };
        },
        leftBehind: ({ messageId }) => positions.has(messageId) && !ids.has(messageId),
    };
}

/** The events that cross, in contents order with their sources mapped, and the ids of those left behind. */
function sortEvents(
    events: readonly MemoryEvent[],
    map: SourceMap,
): { crossing: MemoryEventWrite[]; behind: Set<string> } {
    const crossing: MemoryEventWrite[] = [];
    const behind = new Set<string>();
    for (const event of events) {
        const sources = storedMemorySources(event.sources);
        const mapped = sources.flatMap((source) => map.mapped(source) ?? []);
        if ((sources.length > 0 || storedMemoryGreeting(event.greeting) !== null) && mapped.length === sources.length) {
            const { createdRevision, rerecord, ...stored } = event;
            crossing.push({ ...stored, sources: mapped });
        } else if (sources.some((source) => map.mapped(source) === null && map.leftBehind(source))) {
            behind.add(event.id);
        }
    }
    return { crossing, behind };
}

/**
 * The section `before` holds, as a cut at `at` restores it. The live lock and trust marks survive, but
 * its `disputed` and `unsupported` spoke of a different body and are discarded. A `before` carrying
 * `shared/structuredMemory.ts`'s `MemoryHistorySnapshot` marks restores those too: they can override
 * live trust marks or bring back historical `disputed` and `unsupported`. A missing live section
 * defaults to unlocked.
 */
function restoredSection(
    heading: string,
    before: MemorySectionContent,
    at: number,
    live?: MemorySection,
): MemorySection {
    const { disputed, unsupported, ...kept }: Partial<MemorySection> = live ?? {};
    return { locked: false, ...kept, ...before, heading, updatedAt: at };
}

/**
 * Conversion copied the prose's evidence to its rows without adding per-target history. Rewind those
 * rows to the earlier prose, keeping the IDs and live controls of matching targets. Surviving per-target
 * edits, including a deletion or relink, still take precedence over the old lines.
 */
function rewindConvertedRelationships(
    page: MemoryPage,
    cut: MemoryPageHistoryEntry,
    relationships: MemoryRelationship[],
    history: MemoryPageHistoryEntry[],
    livePages: () => readonly MemoryPage[],
): MemoryRelationship[] {
    const previous = cut.before
        ? convertLegacyRelationshipsSection(
              { ...page, sections: [restoredSection("relationships", cut.before, cut.at)], relationships: undefined },
              livePages(),
              randomUUID,
          ).relationships
        : [];
    const byTarget = new Map(previous?.map((rel) => [relationshipTargetKey(rel.target), rel]));
    const edited = new Set<string>();
    for (const { relationshipId, relationshipBefore } of history) {
        if (relationshipId === undefined) continue;
        edited.add(relationshipId);
        if (relationshipBefore) byTarget.delete(relationshipTargetKey(relationshipBefore.target));
    }
    const removed = new Set<string>();
    for (const entry of page.history.slice(page.history.indexOf(cut))) {
        if (historyTargetKey(entry) === "relationships" && entry.eventId !== undefined) removed.add(entry.eventId);
    }
    const kept = relationships.flatMap((rel) => {
        const key = relationshipTargetKey(rel.target);
        const before = byTarget.get(key);
        byTarget.delete(key);
        if (edited.has(rel.id)) return [rel];
        if (before) return [revertedRelationship(rel.id, before, rel, cut.at)];
        return rel.provenance.some((id) => removed.has(id)) ? [] : [rel];
    });
    for (const rel of byTarget.values()) {
        if (kept.length >= LIMITS.relationshipsPerPage) break;
        kept.push(rel);
    }
    return kept;
}

/**
 * `entries` after rewinding the old section of `slot` to `cut`. Its lines became entries without history of
 * their own, so those take the section's text at the cut, keeping their ids and live controls, or go when
 * only a removed change gave them. An item whose own change survives keeps that instead.
 */
function rewindConvertedEntries(
    page: MemoryPage,
    slot: string,
    cut: MemoryPageHistoryEntry,
    entries: readonly MemoryPageEntry[],
    history: readonly MemoryPageHistoryEntry[],
): MemoryPageEntry[] {
    const lines = cut.before ? withSectionLines([], [restoredSection(slot, cut.before, cut.at)], randomUUID) : [];
    const byKey = new Map(lines.map((entry) => [pageEntryKey(entry.slot, entry.label), entry]));
    const edited = new Set<string>();
    for (const { entryId, entryBefore } of history) {
        if (entryId === undefined) continue;
        edited.add(entryId);
        if (entryBefore) byKey.delete(pageEntryKey(entryBefore.slot, entryBefore.label));
    }
    const removed = new Set(
        page.history
            .slice(page.history.indexOf(cut))
            .flatMap((entry) => (historyTargetKey(entry) === slot ? (entry.eventId ?? []) : [])),
    );
    const kept = entries.flatMap((entry) => {
        if (entry.slot !== slot) return [entry];
        const key = pageEntryKey(entry.slot, entry.label);
        const line = byKey.get(key);
        byKey.delete(key);
        if (edited.has(entry.id)) return [entry];
        if (line) return [revertedEntry(entry.id, line, entry, cut.at)];
        return entry.provenance.some((id) => removed.has(id)) ? [] : [entry];
    });
    return [...kept, ...[...byKey.values()].slice(0, Math.max(0, LIMITS.entriesPerPage - kept.length))];
}

/**
 * Restores each heading at its cut's `before` and removes that cut and the heading's later history.
 * Shared by a branch and a confirmed tail delete; neither records a person's revert.
 */
export function rewindPageHeadings(
    page: MemoryPage,
    cuts: ReadonlyMap<string, MemoryPageHistoryEntry>,
    livePages: () => readonly MemoryPage[],
): MemoryPage {
    const cutHeadings = new Set<string>();
    const history = page.history.filter((entry) => {
        const key = historyTargetKey(entry);
        if (key === null) {
            return true;
        }
        if (cuts.get(key) === entry) {
            cutHeadings.add(key);
        }
        return !cutHeadings.has(key);
    });
    const convertedCut =
        page.type === "character" && page.relationships !== undefined ? cuts.get("relationships") : undefined;
    const sections = page.sections.flatMap((section) => {
        if (convertedCut && section.heading === "relationships") return [];
        const cut = cuts.get(section.heading);
        if (!cut) {
            return [section];
        }
        return cut.before ? [restoredSection(section.heading, cut.before, cut.at, section)] : [];
    });
    for (const { heading, relationshipId, entryId, before, at } of cuts.values()) {
        if (
            relationshipId === undefined &&
            entryId === undefined &&
            heading !== null &&
            !(convertedCut && heading === "relationships") &&
            before &&
            !page.sections.some((section) => section.heading === heading)
        ) {
            sections.push(restoredSection(heading, before, at));
        }
    }
    // A row without a cut is a person's, or one the caller declined to rewind, so it keeps its target:
    // a rewound row for that target, or for an earlier rewound row's, is dropped with its history.
    const discardedRelationshipIds = new Set<string>();
    const heldTargets = new Set(
        (page.relationships ?? []).flatMap((rel) =>
            cuts.get(`rel:${rel.id}`) ? [] : [relationshipTargetKey(rel.target)],
        ),
    );
    const retainRewound = (rel: MemoryRelationship, room = true): MemoryRelationship[] => {
        const key = relationshipTargetKey(rel.target);
        if (!room || heldTargets.has(key)) {
            discardedRelationshipIds.add(rel.id);
            return [];
        }
        heldTargets.add(key);
        return [rel];
    };
    let relationships = (page.relationships ?? []).flatMap((rel) => {
        const cut = cuts.get(`rel:${rel.id}`);
        if (!cut) return [rel];
        return cut.relationshipBefore
            ? retainRewound(revertedRelationship(rel.id, cut.relationshipBefore, rel, cut.at))
            : [];
    });
    for (const { relationshipId, relationshipBefore, at } of cuts.values()) {
        if (
            relationshipId !== undefined &&
            relationshipBefore &&
            !page.relationships?.some(({ id }) => id === relationshipId)
        ) {
            relationships.push(
                ...retainRewound(
                    revertedRelationship(relationshipId, relationshipBefore, undefined, at),
                    relationships.length < LIMITS.relationshipsPerPage,
                ),
            );
        }
    }
    if (convertedCut) {
        relationships = rewindConvertedRelationships(page, convertedCut, relationships, history, livePages);
    }
    let entries: MemoryPageEntry[] = [];
    const discardedEntryIds = new Set<string>();
    const protectedEntry = (entry: MemoryPageEntry) => entry.locked || entry.userCorrected;
    const retainEntry = (entry: MemoryPageEntry) => {
        const collision = entries.findIndex(
            (existing) => pageEntryKey(existing.slot, existing.label) === pageEntryKey(entry.slot, entry.label),
        );
        if (collision !== -1) {
            if (protectedEntry(entries[collision])) {
                discardedEntryIds.add(entry.id);
            } else {
                discardedEntryIds.add(entries[collision].id);
                entries[collision] = entry;
            }
            return;
        }
        if (entries.length >= LIMITS.entriesPerPage) {
            const oldest = protectedEntry(entry)
                ? entries
                      .filter((existing) => !protectedEntry(existing))
                      .toSorted((a, b) => a.updatedAt - b.updatedAt)[0]
                : undefined;
            if (!oldest) {
                discardedEntryIds.add(entry.id);
                return;
            }
            discardedEntryIds.add(oldest.id);
            entries.splice(entries.indexOf(oldest), 1);
        }
        entries.push(entry);
    };
    for (const entry of page.entries ?? []) {
        const cut = cuts.get(`entry:${entry.id}`);
        if (!cut) retainEntry(entry);
        else if (cut.entryBefore) retainEntry(revertedEntry(entry.id, cut.entryBefore, entry, cut.at));
    }
    for (const { entryId, entryBefore, at } of cuts.values()) {
        if (entryId !== undefined && entryBefore && !page.entries?.some(({ id }) => id === entryId))
            retainEntry(revertedEntry(entryId, entryBefore, undefined, at));
    }
    const entrySlots = new Set(entries.map(({ slot }) => slot));
    for (const row of history) if (row.entryId !== undefined && row.heading !== null) entrySlots.add(row.heading);
    // An old list section comes back whole only to a slot that no entry speaks for.
    for (const slot of entrySlots) {
        const cut = cuts.get(slot);
        if (cut) entries = rewindConvertedEntries(page, slot, cut, entries, history);
    }
    const place = cuts.get("place");
    if (page.type === "scene" && place) page = withScenePlaceLink(page, place.placePageIdBefore);
    return {
        ...page,
        sections: sections.filter(({ heading }) => !entrySlots.has(heading)),
        history: history.filter(
            ({ entryId, relationshipId }) =>
                (entryId === undefined || !discardedEntryIds.has(entryId)) &&
                (relationshipId === undefined || !discardedRelationshipIds.has(relationshipId)),
        ),
        ...(page.relationships !== undefined || relationships.length > 0 ? { relationships } : {}),
        ...(page.entries !== undefined || entries.length > 0 ? { entries } : {}),
    };
}

/**
 * A history entry's after-state is the next snapshot of that heading, or its live section.
 * Introduced provenance identifies shared batch contributions even on pages stored by older writers.
 */
export function historyIntroducesEvents(
    page: MemoryPage,
    cut: MemoryPageHistoryEntry,
    events: ReadonlySet<string>,
): boolean {
    const next = page.history
        .slice(page.history.indexOf(cut) + 1)
        .find((entry) => historyTargetKey(entry) === historyTargetKey(cut));
    const after =
        cut.entryId !== undefined
            ? next
                ? next.entryBefore
                : page.entries?.find(({ id }) => id === cut.entryId)
            : cut.relationshipId !== undefined
              ? next
                  ? next.relationshipBefore
                  : page.relationships?.find(({ id }) => id === cut.relationshipId)
              : next
                ? next.before
                : page.sections.find(({ heading }) => heading === cut.heading);
    const before = new Set(
        (cut.entryId !== undefined
            ? cut.entryBefore
            : cut.relationshipId !== undefined
              ? cut.relationshipBefore
              : cut.before
        )?.provenance ?? [],
    );
    return (after?.provenance ?? []).some((id) => !before.has(id) && events.has(id));
}

/**
 * Older merges redirected only live standings. On a linked page, the snapshot after a merge
 * marker (or the live row) tells us which page that relationship moved to. Work backwards so
 * consecutive redirects compose. A join that lost its row or a gap in the history proves no link.
 */
function redirectedHistory(page: MemoryPage): MemoryPage {
    if (!page.history.some((entry) => entry.kind === "merge" && entry.relationshipId !== undefined)) return page;
    const after = new Map(page.relationships?.map(({ id, target }) => [id, target]));
    const redirects = new Map<string, MemoryRelationship["target"]>();
    let history: MemoryPageHistoryEntry[] | undefined;
    for (let index = page.history.length - 1; index >= 0; index--) {
        const entry = page.history[index];
        const { relationshipId, relationshipBefore } = entry;
        if (relationshipId === undefined) continue;
        const next = after.get(relationshipId);
        if (!relationshipBefore) {
            after.delete(relationshipId);
            continue;
        }
        const { target } = relationshipBefore;
        after.set(relationshipId, target);
        if (target.kind !== "page") continue;
        if (entry.kind === "merge") {
            if (entry.afterText === undefined && next?.kind === "page" && target.pageId !== next.pageId)
                redirects.set(target.pageId, redirects.get(next.pageId) ?? next);
            continue;
        }
        const redirected = redirects.get(target.pageId);
        if (!redirected) continue;
        history ??= page.history.slice();
        history[index] = { ...entry, relationshipBefore: { ...relationshipBefore, target: redirected } };
    }
    return history ? { ...page, history } : page;
}

/**
 * `page` as it stood before the first change of each heading that a behind event made, or null for a page
 * such an event created. That change and every later one of its heading go, a person's edits included:
 * they edited text from after the branch point. A section whose first such change replaced nothing goes
 * with them, and one that change deleted comes back. A page a person merged or split (`reshaped`) is
 * neither rewound nor dropped: its history no longer leads from one text to the next on every heading,
 * so a cut could restore text beside what moved; a section of it that names a behind event is flagged
 * instead (`inheritedSection`).
 */
function rewoundPage(
    page: MemoryPage,
    behind: ReadonlySet<string>,
    standing: ReadonlySet<string>,
    livePages: () => readonly MemoryPage[],
): MemoryPage | null {
    if (page.reshaped) {
        return page;
    }
    if (behind.size) page = redirectedHistory(page);
    const cuts = new Map<string, MemoryPageHistoryEntry>();
    let createdBehind = false;
    let createdEventId: string | undefined;
    for (const entry of page.history) {
        const { heading, eventId } = entry;
        const key = historyTargetKey(entry);
        const isBehind =
            eventId !== undefined &&
            (behind.has(eventId) ||
                // A previous branch can leave a shared batch's history after its stamped event stayed behind.
                (!standing.has(eventId) && key !== null && historyIntroducesEvents(page, entry, behind)));
        if (key === null && heading === null && entry.kind === "create" && eventId !== undefined) {
            createdEventId = eventId;
            if (behind.has(eventId)) {
                createdBehind = true;
            }
        }
        if (key !== null && isBehind && !cuts.has(key) && !historyIntroducesEvents(page, entry, standing)) {
            cuts.set(key, entry);
        }
    }
    const rewound = rewindPageHeadings(page, cuts, livePages);
    const hasStanding = [...rewound.sections, ...(rewound.relationships ?? []), ...(rewound.entries ?? [])].some(
        ({ provenance }) => provenance.some((id) => standing.has(id)),
    );
    const hasBehind = [
        ...rewound.sections,
        ...(rewound.relationships ?? []),
        ...(rewound.entries ?? []),
        ...page.sections,
        ...(page.relationships ?? []),
        ...(page.entries ?? []),
    ].some(({ provenance }) => provenance.some((id) => behind.has(id)));
    if (
        createdEventId !== undefined &&
        (createdBehind || (!standing.has(createdEventId) && hasBehind)) &&
        !hasStanding
    ) {
        return null;
    }
    return rewound;
}

/**
 * The state the standing crossing events give each thread they name, as `admitAnalysis` commits them: `close`, then
 * `transitions`, the last naming winning. An ended state names the event that ended it.
 */
function replayedThreads(crossing: readonly MemoryEventWrite[]) {
    const replayed = new Map<string, Pick<MemoryThread, "state" | "closedBy">>();
    for (const { id, openThreads } of crossing) {
        for (const threadId of openThreads.close) {
            replayed.set(threadId, { state: "done", closedBy: id });
        }
        for (const { threadId, to } of openThreads.transitions) {
            replayed.set(threadId, memoryThreadEnded(to) ? { state: to, closedBy: id } : { state: to });
        }
    }
    return replayed;
}

/**
 * The records a new chat starts with: what `store.memory.write` takes for a chat with none, in the source
 * chat's contents order. Runs stay out: the new chat's Log starts empty, and its coverage comes from its
 * events' `sources`.
 */
export function inheritedRecords<M extends Pick<Message, "chatId">>(arg: MemoryInheritance<M>): MemoryChanges {
    const { pages, events, threads } = arg;
    const map = sourceMap(arg);
    const { crossing, behind } = sortEvents(events, map);
    const crossingIds = new Set(crossing.map(({ id }) => id));
    const standingEvents = crossing.filter(({ status }) => status !== "retracted");
    const standing = new Set(standingEvents.map(({ id }) => id));

    const livePages = () => pages;
    const rewound = pages.flatMap((page) => rewoundPage(page, behind, standing, livePages) ?? []);
    const kept = new Set(rewound.map(({ id }) => id));
    const dropped = new Set(pages.flatMap(({ id }) => (kept.has(id) ? [] : [id])));
    const droppedTitles = new Map(pages.filter(({ id }) => dropped.has(id)).map(({ id, title }) => [id, title]));
    const factPages = new Set(
        rewound.filter(({ type, trashedAt }) => type !== "scene" && trashedAt === undefined).map(({ id }) => id),
    );
    let acquisitions: Map<string, MemoryEventWrite> | undefined;
    const survivingEvent = (id: string) => {
        acquisitions ??= new Map(standingEvents.map((event) => [event.id, event]));
        return acquisitions.get(id);
    };

    /** `content` with only the evidence that crossed. */
    const withEvidence = <T extends Pick<MemorySectionContent, "provenance" | "sources">>(content: T): T => ({
        ...content,
        provenance: content.provenance.filter((id) => crossingIds.has(id)),
        sources: storedMemorySources(content.sources).flatMap((source) => map.mapped(source) ?? []),
    });
    /**
     * `section` as rewound, so one that still names a behind event holds a change the history lost. That
     * one is flagged, and so is one that had evidence and has none standing, each with its body kept.
     */
    const inheritedSection = <T extends MemorySection | MemoryRelationship | MemoryPageEntry>(section: T): T => {
        const inherited = withEvidence(section);
        const noneStanding = section.provenance.length > 0 && !inherited.provenance.some((id) => standing.has(id));
        return noneStanding || section.provenance.some((id) => behind.has(id))
            ? { ...inherited, unsupported: true }
            : inherited;
    };

    const inheritedRelationships = (relationships: readonly MemoryRelationship[]): MemoryRelationship[] => {
        const seen = new Set<string>();
        return relationships.flatMap((rel) => {
            const inherited = inheritedSection(rel);
            if (rel.target.kind === "page" && dropped.has(rel.target.pageId)) {
                inherited.target = {
                    kind: "name",
                    name: rel.target.fallbackName ?? droppedTitles.get(rel.target.pageId) ?? rel.target.pageId,
                };
            }
            const key = relationshipTargetKey(inherited.target);
            if (seen.has(key)) return [];
            seen.add(key);
            return [inherited];
        });
    };

    const movedThreads = new Set(
        events
            .filter(({ id, status }) => status !== "retracted" && behind.has(id))
            .flatMap(({ openThreads: { close, transitions } }) => [
                ...close,
                ...transitions.map(({ threadId }) => threadId),
            ]),
    );
    const replayed = replayedThreads(standingEvents);

    const inheritedThreads = threads.flatMap((thread) => {
        const { closedBy, ...open } = thread;
        if (thread.openedBy !== undefined && behind.has(thread.openedBy)) return [];
        const who = thread.who.filter((id) => !dropped.has(id));
        const moved = movedThreads.has(thread.id) || (closedBy !== undefined && behind.has(closedBy));
        return [moved ? { ...open, who, state: "open" as const, ...replayed.get(thread.id) } : { ...thread, who }];
    });
    const threadIds = new Set(inheritedThreads.map(({ id }) => id));
    const entryLinks = <T extends { targetPageId?: string; targetThreadId?: string }>(entry: T): T => {
        const inherited = { ...entry };
        if (inherited.targetPageId && !factPages.has(inherited.targetPageId)) delete inherited.targetPageId;
        if (inherited.targetThreadId && !threadIds.has(inherited.targetThreadId)) delete inherited.targetThreadId;
        return inherited;
    };
    return {
        pages: rewound.map((page) => {
            if (page.type === "scene" && page.placePageId && !factPages.has(page.placePageId)) {
                page = withScenePlaceLink(page, null);
            }
            return {
                ...page,
                sections: page.sections.map(inheritedSection),
                ...(page.entries === undefined
                    ? {}
                    : { entries: page.entries.map((entry) => entryLinks(inheritedSection(entry))) }),
                ...(page.relationships === undefined
                    ? {}
                    : { relationships: inheritedRelationships(page.relationships) }),
                links: page.links.filter((id) => !dropped.has(id)),
                history: page.history.map((entry) => ({
                    ...entry,
                    ...(entry.placePageIdBefore && !factPages.has(entry.placePageIdBefore)
                        ? { placePageIdBefore: null }
                        : {}),
                    ...(entry.before ? { before: withEvidence(entry.before) } : {}),
                    ...(entry.entryBefore ? { entryBefore: entryLinks(withEvidence(entry.entryBefore)) } : {}),
                    ...(entry.relationshipBefore ? { relationshipBefore: withEvidence(entry.relationshipBefore) } : {}),
                })),
                // The attendance has no history; the writer's next scene fills it again.
                ...(page.type === "scene" && behind.size > 0 ? { participants: [] } : {}),
            };
        }),
        events: crossing,
        facts: (arg.facts ?? []).flatMap((fact) => {
            const inherited = withEvidence(rewindFact(fact, behind, survivingEvent, factPages));
            if (
                !fact.locked &&
                !fact.userCorrected &&
                fact.provenance.length &&
                fact.provenance.every((id) => behind.has(id))
            ) {
                // The acquisition may be older than the bounded provenance tail.
                // Crossing events already carry the destination message ids.
                for (const { sinceEventId, pageId } of inherited.holders) {
                    if (!sinceEventId || !factPages.has(pageId)) continue;
                    const event = survivingEvent(sinceEventId);
                    if (event)
                        Object.assign(
                            inherited,
                            mergeFactEvidence(inherited, { provenance: [event.id], sources: event.sources }),
                        );
                }
                if (!inherited.provenance.length) return [];
            }
            if (inherited.subjectPageId && dropped.has(inherited.subjectPageId)) delete inherited.subjectPageId;
            inherited.holders = inherited.holders
                .filter(({ pageId }) => !dropped.has(pageId))
                .map(({ sinceEventId, ...holder }) => ({
                    ...holder,
                    ...(sinceEventId && crossingIds.has(sinceEventId) ? { sinceEventId } : {}),
                }));
            if (
                fact.provenance.length > 0 &&
                (!inherited.provenance.some((id) => standing.has(id)) || fact.provenance.some((id) => behind.has(id)))
            )
                inherited.unsupported = true;
            return inherited;
        }),
        threads: inheritedThreads,
    };
}
