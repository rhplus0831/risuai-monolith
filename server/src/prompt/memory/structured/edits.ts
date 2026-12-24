import type { Message } from "../../../../../shared/database.ts";
import { isValidResourceId } from "../../../../../shared/resources.ts";
import {
    ALL_PAGE_ENTRY_SLOTS,
    allowedEntrySlots,
    isPageEntrySlot,
    isFreeHeadingPageType,
    isPageProseSlot,
    pageEntryKey,
    type MemoryPageEntry,
    MEMORY_CONTEXT_MODES,
    MEMORY_FACT_VISIBILITIES,
    MEMORY_KNOWLEDGE_STANCES,
    type MemoryFact,
    type MemoryFactHolder,
    MEMORY_THREAD_STATES,
    memoryAnchorState,
    storedMemoryGreeting,
    greetingCited,
    convertLegacyRelationshipsSection,
    relationshipTargetKey,
    type MemoryGreetingSource,
    type MemoryEvent,
    type MemoryPage,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemoryRelationshipTarget,
    memoryRerecordTarget,
    type MemorySection,
    type MemoryThread,
    memoryThreadEnded,
    reconcileMemoryEvents,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type StructuredMemoryEdit,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import {
    bodyHash,
    entrySnapshot,
    prunePageHistory,
    relationshipSnapshot,
    sectionSnapshot,
    withSectionLines,
} from "./pages.ts";

/**
 * What a person's edit does to a record, without any I/O: what is kept of a request's edit, and what
 * that makes of the record as stored. The route owns the fence, the revision, and the write.
 *
 * - An edit is a closed shape and a stored record's other fields stay as they are, so a request can
 *   set no history, evidence, type, or id. An answer of null is an edit that changes nothing.
 * - A locked section can be edited: the lock binds the writer, not the person.
 * - A section's edit changes its body and nothing that says where it came from: `provenance` and
 *   `sources` stay, and so does `unsupported`, which states a fact about them. `disputed` goes, because a
 *   person's edit is the review a dispute waits for, and `userCorrected` says who wrote the text.
 * - Manual compaction refuses scene, locked, and disputed sections, and user-corrected text without
 *   explicit permission. It checks the prior body hash and a strictly shorter answer, preserves
 *   `userCorrected` exactly, and takes the same `edit` history entry with no Revert path.
 * - Adding a section marks it user-corrected with empty evidence and an `edit` entry with no prior text
 *   or event. Characters add only identity and currentState prose; relationships and entries have separate controls.
 *   Scene headings cannot be added or deleted; other pages need a new heading and room.
 * - Adding or editing an entry turns an unlocked old section of its slot into entries, which need room too.
 * - Keeping an unsupported section clears its flag and drops retracted provenance, retaining all text,
 *   sources, and other marks. It optionally sets `userCorrected` for a full rebuild and takes no history.
 * - Releasing a section removes `userCorrected` and nothing else: the text is the writer's to change,
 *   compact, and drop at a full rebuild again. The lock, the text, and the history stay as they are.
 * - The scene page stays `always`: it is the stage every send reads.
 * - A thread edit can change title, state, and reminder together. Reopening clears `closedBy`, and moving
 *   between ended states keeps it. `never` disables the reminder, `on` clears the choice, and
 *   `{ from }` resets the quiet-turn count if reminders are enabled.
 * - A thread a person adds starts `open` with no `openedBy`, which is what a rebuild keeps it by. Its
 *   `who` names live non-scene pages, and no unresolved thread may already go by its title.
 * - An event text edit changes only its title, summary, and `userCorrected` mark. Retracted events
 *   refuse text edits. Releasing the mark keeps every other field, even on a retracted event.
 * - A repair settles what reconciliation found. Retract takes an event out for good, and no control
 *   brings it back. Keep accepts what the person saw (`keptState`), and only that: a chat that moved on
 *   since then is refused, and a later change shows again. Re-record only marks the event, because the
 *   old one stays until the new one commits, so it changes neither its `sources` nor its `status`.
 * - Flagging a section left with only retracted events behind it changes no body, history, or `updatedAt`.
 *   Confirmed tail deletes may rewind writer-only history before flagging; a person's repair does not.
 */

/** An edit addressed to a page, including section additions, excluding thread and event controls. */
type PageEdit = Extract<StructuredMemoryEdit, { pageId: string }>;
type FactAdd = Extract<StructuredMemoryEdit, { kind: "factAdd" }>;
export type FactEdit = Extract<StructuredMemoryEdit, { factId: string }>;

type ThreadEdit = Extract<StructuredMemoryEdit, { kind: "thread" }>;

type ThreadAdd = Extract<StructuredMemoryEdit, { kind: "threadAdd" }>;

type EventEdit = Extract<StructuredMemoryEdit, { kind: "event" }>;

/** What one edit stamps on what it changes. */
export type EditStamp = {
    /** `Date.now()` of the edit. */
    now: number;
    newId(): string;
};

/**
 * Why a well-formed edit does not fit the record: the section is gone, the record refuses the change,
 * or the chat is no longer what the person saw.
 */
export class MemoryEditRefusal extends Error {
    readonly reason: "sectionGone" | "invalid" | "changed" | "duplicateThreadTitle";

    constructor(reason: MemoryEditRefusal["reason"], message: string) {
        super(message);
        this.reason = reason;
    }
}

/** Whether `value` is what a `page` edit can set as a grade: an integer in range, or null to clear it. */
function validGrade(value: unknown): value is number | null {
    return (
        value === null || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= LIMITS.gradeMax)
    );
}

function validPageReference(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "" && value.length <= LIMITS.idChars;
}

function validPageLinks(value: unknown): value is string[] {
    return (
        Array.isArray(value) &&
        value.length <= LIMITS.pageRefsPerItem &&
        value.every(validPageReference) &&
        new Set(value).size === value.length
    );
}

function parseThreadTitle(value: unknown): string | null {
    const title = typeof value === "string" ? value.trim() : "";
    return title !== "" && title.length <= LIMITS.threadTitleChars ? title : null;
}

/** A closed relationship target, shared by manual edits and bounded read projections. */
export function parseRelationshipTarget(value: unknown): MemoryRelationshipTarget | null {
    if (!isPlainObject(value)) return null;
    if (value.kind === "page") {
        const { pageId, fallbackName } = value;
        return typeof pageId === "string" &&
            pageId.trim() !== "" &&
            pageId.length <= LIMITS.idChars &&
            (fallbackName === undefined ||
                (typeof fallbackName === "string" && fallbackName.length <= LIMITS.labelChars)) &&
            value.name === undefined
            ? { kind: "page", pageId, ...(fallbackName === undefined ? {} : { fallbackName }) }
            : null;
    }
    if (value.kind === "name") {
        const { name } = value;
        return typeof name === "string" &&
            name.trim() !== "" &&
            name.trim().length <= LIMITS.labelChars &&
            value.pageId === undefined &&
            value.fallbackName === undefined
            ? { kind: "name", name: name.trim() }
            : null;
    }
    return null;
}

/**
 * The edit a request's `value` holds, or null for one that is malformed: unknown fields are dropped, and
 * a section's body must have text and fit `sectionBodyChars`, because nothing is cut to fit.
 * `sectionCompact` requires non-blank text without that cap so imported oversized sections can shrink;
 * the route's 64 KiB request body limit still applies. Its expected hash is 64 lowercase hex characters,
 * and permission for user-corrected text must be boolean when present. A new
 * section heading is trimmed, non-blank, and fits `labelChars`. Event
 * titles are trimmed and summaries keep their whitespace; both must have text and fit their limits.
 * A `keep` names the message state; `keepGreeting` names the exact greeting source the person saw.
 * Titles in `thread` and `threadAdd` are trimmed, non-blank, and fit `threadTitleChars`. A `threadAdd`'s `who` is at most
 * `pageRefsPerItem` distinct resource ids, empty when absent.
 */
export function parseMemoryEdit(value: unknown): StructuredMemoryEdit | null {
    if (!isPlainObject(value)) {
        return null;
    }
    const { kind, pageId, heading } = value;
    if (kind === "factAdd" || kind === "factEdit") {
        const fact = value.fact === undefined ? undefined : typeof value.fact === "string" ? value.fact.trim() : "";
        const visibility = MEMORY_FACT_VISIBILITIES.find((entry) => entry === value.visibility);
        const { subjectPageId, holders, factId } = value;
        if (
            (fact !== undefined && (!fact || fact.length > LIMITS.factChars)) ||
            (value.visibility !== undefined && !visibility) ||
            (subjectPageId !== undefined && subjectPageId !== null && !validPageReference(subjectPageId)) ||
            (holders !== undefined &&
                (!Array.isArray(holders) ||
                    holders.length > LIMITS.pageRefsPerItem ||
                    !holders.every(
                        (holder) =>
                            isPlainObject(holder) &&
                            isValidResourceId(holder.pageId) &&
                            MEMORY_KNOWLEDGE_STANCES.some((stance) => stance === holder.stance),
                    ) ||
                    new Set(holders.map((holder) => holder.pageId)).size !== holders.length))
        )
            return null;
        const checkedHolders = (holders as MemoryFactHolder[] | undefined)?.map(({ pageId, stance }) => ({
            pageId,
            stance,
        }));
        if (kind === "factAdd")
            return fact && visibility && checkedHolders && subjectPageId !== null
                ? {
                      kind,
                      fact,
                      visibility,
                      holders: checkedHolders,
                      ...(typeof subjectPageId === "string" ? { subjectPageId } : {}),
                  }
                : null;
        if (
            !isValidResourceId(factId) ||
            [fact, visibility, subjectPageId, holders].every((field) => field === undefined)
        )
            return null;
        return {
            kind,
            factId,
            ...(fact === undefined ? {} : { fact }),
            ...(visibility ? { visibility } : {}),
            ...(subjectPageId === undefined ? {} : { subjectPageId: subjectPageId as string | null }),
            ...(checkedHolders ? { holders: checkedHolders } : {}),
        };
    }
    if (
        kind === "factDelete" ||
        kind === "factLock" ||
        kind === "factKeep" ||
        kind === "factRelease" ||
        kind === "factSuppress"
    ) {
        const { factId, locked, preserve, suppressed } = value;
        if (!isValidResourceId(factId)) return null;
        if (kind === "factLock") return typeof locked === "boolean" ? { kind, factId, locked } : null;
        if (kind === "factKeep") return typeof preserve === "boolean" ? { kind, factId, preserve } : null;
        if (kind === "factSuppress") return typeof suppressed === "boolean" ? { kind, factId, suppressed } : null;
        return { kind, factId };
    }
    if (kind === "thread") {
        const { threadId, reminder } = value;
        const state = MEMORY_THREAD_STATES.find((entry) => entry === value.state);
        const title = value.title === undefined ? undefined : parseThreadTitle(value.title);
        if (typeof threadId !== "string" || title === null || (value.state !== undefined && state === undefined)) {
            return null;
        }
        const edit: ThreadEdit = {
            kind,
            threadId,
            ...(title === undefined ? {} : { title }),
            ...(state === undefined ? {} : { state }),
        };
        if (reminder === undefined) {
            return title === undefined && state === undefined ? null : edit;
        }
        if (reminder === "never" || reminder === "on") {
            return { ...edit, reminder };
        }
        return isPlainObject(reminder) && isValidResourceId(reminder.from)
            ? { ...edit, reminder: { from: reminder.from } }
            : null;
    }
    if (kind === "threadAdd") {
        const { who = [], reminder } = value;
        const title = parseThreadTitle(value.title);
        if (
            title === null ||
            !Array.isArray(who) ||
            who.length > LIMITS.pageRefsPerItem ||
            !who.every(isValidResourceId) ||
            new Set(who).size !== who.length
        ) {
            return null;
        }
        const edit: ThreadAdd = { kind, title, who };
        if (reminder === undefined) {
            return edit;
        }
        return isPlainObject(reminder) && isValidResourceId(reminder.from)
            ? { ...edit, reminder: { from: reminder.from } }
            : null;
    }
    if (kind === "event") {
        const { eventId, repair, state } = value;
        if (typeof eventId !== "string") {
            return null;
        }
        if (repair === "keepGreeting") {
            const greeting = storedMemoryGreeting(value.greeting);
            return greeting ? { kind, eventId, repair, greeting } : null;
        }
        if (repair === "keep") {
            return typeof state === "string" ? { kind, eventId, repair, state } : null;
        }
        return repair === "rerecord" || repair === "retract" ? { kind, eventId, repair } : null;
    }
    if (kind === "eventText" || kind === "eventRelease") {
        const { eventId, title, summary } = value;
        if (typeof eventId !== "string") {
            return null;
        }
        if (kind === "eventRelease") {
            return { kind, eventId };
        }
        return typeof title === "string" &&
            title.trim() !== "" &&
            title.trim().length <= LIMITS.eventTitleChars &&
            typeof summary === "string" &&
            summary.trim() !== "" &&
            summary.length <= LIMITS.eventSummaryChars
            ? { kind, eventId, title: title.trim(), summary }
            : null;
    }
    if (typeof pageId !== "string") {
        return null;
    }
    if (kind === "entryAdd" || kind === "entryEdit") {
        const { entryId, slot, text, targetPageId, targetThreadId } = value;
        const label = typeof value.label === "string" ? value.label.trim() : value.label;
        if (
            (label !== undefined && (typeof label !== "string" || !label || label.length > LIMITS.labelChars)) ||
            (text !== undefined &&
                (typeof text !== "string" || !text.trim() || text.length > LIMITS.sectionBodyChars)) ||
            [targetPageId, targetThreadId].some((id) => id !== undefined && id !== null && !validPageReference(id))
        )
            return null;
        if (kind === "entryAdd")
            return typeof slot === "string" &&
                (ALL_PAGE_ENTRY_SLOTS as readonly string[]).includes(slot) &&
                typeof label === "string" &&
                typeof text === "string" &&
                targetPageId !== null &&
                targetThreadId !== null
                ? {
                      kind,
                      pageId,
                      slot,
                      label,
                      text,
                      ...(targetPageId !== undefined ? { targetPageId: targetPageId as string } : {}),
                      ...(targetThreadId !== undefined ? { targetThreadId: targetThreadId as string } : {}),
                  }
                : null;
        return validPageReference(entryId) &&
            [label, text, targetPageId, targetThreadId].some((field) => field !== undefined)
            ? {
                  kind,
                  pageId,
                  entryId,
                  ...(label !== undefined ? { label: label as string } : {}),
                  ...(text !== undefined ? { text: text as string } : {}),
                  ...(targetPageId !== undefined ? { targetPageId: targetPageId as string | null } : {}),
                  ...(targetThreadId !== undefined ? { targetThreadId: targetThreadId as string | null } : {}),
              }
            : null;
    }
    if (kind === "entryDelete" || kind === "entryLock" || kind === "entryKeep" || kind === "entryRelease") {
        const { entryId, locked, preserve } = value;
        if (!validPageReference(entryId)) return null;
        if (kind === "entryLock") return typeof locked === "boolean" ? { kind, pageId, entryId, locked } : null;
        if (kind === "entryKeep") return typeof preserve === "boolean" ? { kind, pageId, entryId, preserve } : null;
        return { kind, pageId, entryId };
    }
    if (kind === "relationshipAdd" || kind === "relationshipEdit") {
        const { standing, relationshipId } = value;
        const target = value.target === undefined ? undefined : parseRelationshipTarget(value.target);
        if (
            target === null ||
            (standing !== undefined &&
                (typeof standing !== "string" || standing.trim() === "" || standing.length > LIMITS.sectionBodyChars))
        ) {
            return null;
        }
        if (kind === "relationshipAdd") {
            return target !== undefined && typeof standing === "string" ? { kind, pageId, target, standing } : null;
        }
        return typeof relationshipId === "string" &&
            relationshipId.trim() !== "" &&
            (standing !== undefined || target !== undefined)
            ? {
                  kind,
                  pageId,
                  relationshipId,
                  ...(standing === undefined ? {} : { standing }),
                  ...(target === undefined ? {} : { target }),
              }
            : null;
    }
    if (
        kind === "relationshipDelete" ||
        kind === "relationshipLock" ||
        kind === "relationshipKeep" ||
        kind === "relationshipRelease"
    ) {
        const { relationshipId, locked, preserve } = value;
        if (typeof relationshipId !== "string" || relationshipId.trim() === "") return null;
        if (kind === "relationshipLock")
            return typeof locked === "boolean" ? { kind, pageId, relationshipId, locked } : null;
        if (kind === "relationshipKeep")
            return typeof preserve === "boolean" ? { kind, pageId, relationshipId, preserve } : null;
        return { kind, pageId, relationshipId };
    }
    if ((kind === "section" || kind === "sectionAdd") && typeof heading === "string") {
        if (kind === "sectionAdd" && (heading.trim() === "" || heading.trim().length > LIMITS.labelChars)) {
            return null;
        }
        const { body } = value;
        return typeof body === "string" && body.trim() !== "" && body.length <= LIMITS.sectionBodyChars
            ? { kind, pageId, heading: kind === "sectionAdd" ? heading.trim() : heading, body }
            : null;
    }
    if (kind === "sectionCompact" && typeof heading === "string") {
        const { body, expectedBodyHash, allowUserCorrected } = value;
        return isValidResourceId(pageId) &&
            heading.trim() !== "" &&
            heading.length <= LIMITS.labelChars &&
            typeof body === "string" &&
            body.trim() !== "" &&
            typeof expectedBodyHash === "string" &&
            /^[a-f0-9]{64}$/.test(expectedBodyHash) &&
            (allowUserCorrected === undefined || typeof allowUserCorrected === "boolean")
            ? {
                  kind,
                  pageId,
                  heading,
                  body,
                  expectedBodyHash,
                  ...(allowUserCorrected === undefined ? {} : { allowUserCorrected }),
              }
            : null;
    }
    if (kind === "sectionDelete") {
        return typeof heading === "string" && heading.trim() !== "" && heading.length <= LIMITS.labelChars
            ? { kind, pageId, heading }
            : null;
    }
    if (kind === "sectionLock" && typeof heading === "string") {
        const { locked } = value;
        return typeof locked === "boolean" ? { kind, pageId, heading, locked } : null;
    }
    if (kind === "sectionKeep" && typeof heading === "string") {
        const { preserve } = value;
        return typeof preserve === "boolean" ? { kind, pageId, heading, preserve } : null;
    }
    if (kind === "sectionRelease" && typeof heading === "string") {
        return { kind, pageId, heading };
    }
    if (kind === "page") {
        const { grade, links } = value;
        const placePageId = typeof value.placePageId === "string" ? value.placePageId.trim() : value.placePageId;
        const contextMode = MEMORY_CONTEXT_MODES.find((entry) => entry === value.contextMode);
        const fields = {
            ...(contextMode ? { contextMode } : {}),
            ...(validGrade(grade) ? { grade } : {}),
            ...(placePageId === null || validPageReference(placePageId) ? { placePageId } : {}),
            ...(validPageLinks(links) ? { links } : {}),
        };
        // Every field given must be kept, and at least one must be given.
        const given = [value.contextMode, grade, value.placePageId, links].filter(
            (field) => field !== undefined,
        ).length;
        return given > 0 && given === Object.keys(fields).length ? { kind, pageId, ...fields } : null;
    }
    return null;
}

/** The section of `page` under `heading`; a heading the page lacks is `sectionGone`. */
function sectionOf(page: MemoryPage, heading: string): MemorySection {
    const section = page.sections.find((entry) => entry.heading === heading);
    if (!section) {
        throw new MemoryEditRefusal("sectionGone", "The page has no such section");
    }
    return section;
}

const withSection = (page: MemoryPage, section: MemorySection, written: MemorySection): MemorySection[] =>
    page.sections.map((entry) => (entry === section ? written : entry));

function resolvedRelationshipTarget(
    page: MemoryPage,
    target: MemoryRelationshipTarget,
    livePages: readonly Pick<MemoryPage, "id" | "type" | "title" | "aliases">[],
): MemoryRelationshipTarget {
    if (page.type !== "character") {
        throw new MemoryEditRefusal("invalid", "Only character pages have relationships");
    }
    if (target.kind === "name") return { kind: "name", name: target.name.trim() };
    const liveTarget = livePages.find(({ id, type }) => id === target.pageId && id !== page.id && type !== "scene");
    if (!liveTarget) throw new MemoryEditRefusal("invalid", "The relationship must target another live non-scene page");
    return { kind: "page", pageId: target.pageId, fallbackName: liveTarget.title };
}

function relationshipOf(page: MemoryPage, relationshipId: string): MemoryRelationship {
    const rel = page.relationships?.find(({ id }) => id === relationshipId);
    if (!rel) throw new MemoryEditRefusal("sectionGone", "The page has no such relationship");
    return rel;
}

const withRelationship = (page: MemoryPage, rel: MemoryRelationship, written: MemoryRelationship): MemoryPage => ({
    ...page,
    relationships: page.relationships!.map((entry) => (entry === rel ? written : entry)),
});

function relationshipEditHistory(
    page: MemoryPage,
    relationshipId: string,
    before: MemoryRelationship | null,
    stamp: EditStamp,
): MemoryPageHistoryEntry[] {
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading: "relationships",
        before: null,
        relationshipId,
        relationshipBefore: before ? relationshipSnapshot(before) : null,
        kind: "edit",
        highlighted: false,
        at: stamp.now,
    };
    return prunePageHistory([...page.history, entry]);
}

function entryEditHistory(
    page: MemoryPage,
    entry: MemoryPageEntry,
    before: MemoryPageEntry | null,
    stamp: EditStamp,
    removedSections: readonly MemorySection[] = [],
): MemoryPageHistoryEntry[] {
    return prunePageHistory([
        ...page.history,
        ...removedSections.map((section): MemoryPageHistoryEntry => ({
            id: stamp.newId(),
            heading: section.heading,
            before: sectionSnapshot(section),
            kind: "edit",
            highlighted: false,
            at: stamp.now,
        })),
        {
            id: stamp.newId(),
            heading: entry.slot,
            before: null,
            entryId: entry.id,
            entryBefore: before ? entrySnapshot(before) : null,
            kind: "edit",
            highlighted: false,
            at: stamp.now,
        },
    ]);
}

function applyEntryEdit(
    page: MemoryPage,
    edit: Extract<PageEdit, { kind: `entry${string}` }>,
    stamp: EditStamp,
    events: readonly Pick<MemoryEvent, "id" | "status">[],
    livePages: readonly Pick<MemoryPage, "id" | "type">[],
    liveThreads?: readonly Pick<MemoryThread, "id">[],
): MemoryPage | null {
    if (allowedEntrySlots(page.type).length === 0)
        throw new MemoryEditRefusal("invalid", "Only typed pages with structured entry slots have entries");
    const entries = page.entries ?? [];
    const before = edit.kind === "entryAdd" ? undefined : entries.find(({ id }) => id === edit.entryId);
    if (edit.kind !== "entryAdd" && !before) throw new MemoryEditRefusal("sectionGone", "The page has no such entry");
    const slot = edit.kind === "entryAdd" ? edit.slot : before!.slot;
    if (!isPageEntrySlot(page.type, slot))
        throw new MemoryEditRefusal("invalid", "Unknown entry slot for this page type");
    const legacySections =
        edit.kind === "entryAdd" || edit.kind === "entryEdit"
            ? page.sections.filter(({ heading }) => heading === slot)
            : [];
    if (legacySections.some(({ locked }) => locked))
        throw new MemoryEditRefusal("invalid", "The legacy section for this entry slot is locked");
    const replace = (entry: MemoryPageEntry) => ({
        ...page,
        entries: entries.map((item) => (item === before ? entry : item)),
    });
    if (edit.kind === "entryDelete")
        return {
            ...page,
            entries: entries.filter((item) => item !== before),
            history: entryEditHistory(page, before!, before!, stamp),
        };
    if (edit.kind === "entryLock")
        return before!.locked === edit.locked ? null : replace({ ...before!, locked: edit.locked });
    if (edit.kind === "entryRelease") {
        if (!before!.userCorrected) return null;
        const { userCorrected, ...released } = before!;
        return replace(released);
    }
    if (edit.kind === "entryKeep") {
        if (!before!.unsupported) return null;
        const retracted = new Set(events.filter(({ status }) => status === "retracted").map(({ id }) => id));
        const { unsupported, ...kept } = before!;
        return replace({
            ...kept,
            provenance: kept.provenance.filter((id) => !retracted.has(id)),
            ...(edit.preserve ? { userCorrected: true } : {}),
        });
    }
    const label = (edit.label ?? before!.label).trim();
    const text = edit.text ?? before!.text;
    if (!label || label.length > LIMITS.labelChars || !text.trim() || text.length > LIMITS.sectionBodyChars)
        throw new MemoryEditRefusal("invalid", "Entry label and text must be nonblank and within their limits");
    // The lines of the slot's old section become entries in this write, so their names are taken too.
    const named = withSectionLines(entries, legacySections, () => "");
    if (
        (!before && entries.length >= LIMITS.entriesPerPage) ||
        named.some((item) => item !== before && pageEntryKey(item.slot, item.label) === pageEntryKey(slot, label))
    )
        throw new MemoryEditRefusal("invalid", "The page has no room for this entry or already has its label");
    if (
        edit.targetPageId != null &&
        (!validPageReference(edit.targetPageId) ||
            edit.targetPageId === page.id ||
            !livePages.some(({ id, type }) => id === edit.targetPageId && type !== "scene"))
    )
        throw new MemoryEditRefusal("invalid", "An entry must link to another live non-scene page");
    if (
        edit.targetThreadId != null &&
        (!validPageReference(edit.targetThreadId) ||
            (liveThreads && !liveThreads.some(({ id }) => id === edit.targetThreadId)))
    )
        throw new MemoryEditRefusal("invalid", "An entry must link to a listed thread");
    const written: MemoryPageEntry = {
        id: before?.id ?? stamp.newId(),
        provenance: [],
        sources: [],
        locked: false,
        ...before,
        slot,
        label,
        text,
        userCorrected: true,
        updatedAt: stamp.now,
    };
    for (const field of ["targetPageId", "targetThreadId"] as const) {
        if (edit[field] === null) delete written[field];
        else if (edit[field] !== undefined) written[field] = edit[field];
    }
    delete written.disputed;
    const kept = before ? entries.map((item) => (item === before ? written : item)) : [...entries, written];
    const withLines = withSectionLines(kept, legacySections, stamp.newId);
    if (withLines.length > kept.length && withLines.length > LIMITS.entriesPerPage)
        throw new MemoryEditRefusal("invalid", "The page has no room for the lines of its old section");
    return {
        ...page,
        sections: page.sections.filter((section) => !legacySections.includes(section)),
        entries: withLines,
        history: entryEditHistory(page, written, before ?? null, stamp, legacySections),
    };
}

function sameRelationshipTarget(a: MemoryRelationshipTarget, b: MemoryRelationshipTarget): boolean {
    return a.kind === "page"
        ? b.kind === "page" && a.pageId === b.pageId && a.fallbackName === b.fallbackName
        : b.kind === "name" && a.name === b.name;
}

function editBody(
    page: MemoryPage,
    heading: string,
    body: string,
    stamp: EditStamp,
    preserveCorrection = false,
): MemoryPage | null {
    const section = sectionOf(page, heading);
    if (section.body === body) {
        return null;
    }
    const written: MemorySection = {
        ...section,
        body,
        ...(preserveCorrection ? {} : { userCorrected: true }),
        updatedAt: stamp.now,
    };
    delete written.disputed;
    const { provenance, sources } = section;
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading,
        before: { body: section.body, provenance, sources },
        ...(page.type === "scene" && heading === "place" ? { placePageIdBefore: page.placePageId ?? null } : {}),
        kind: "edit",
        highlighted: false,
        at: stamp.now,
    };
    return {
        ...page,
        sections: withSection(page, section, written),
        history: prunePageHistory([...page.history, entry]),
    };
}

function addSection(page: MemoryPage, heading: string, body: string, stamp: EditStamp): MemoryPage {
    if (page.type === "scene") {
        throw new MemoryEditRefusal("invalid", "Scene sections cannot be added");
    }
    if (!isFreeHeadingPageType(page.type) && !isPageProseSlot(page.type, heading)) {
        throw new MemoryEditRefusal("invalid", "Typed pages only allow their standard prose slots");
    }
    if (page.sections.some((section) => section.heading === heading)) {
        throw new MemoryEditRefusal("invalid", "The page already has a section with that heading");
    }
    if (page.sections.length >= LIMITS.sectionsPerPage) {
        throw new MemoryEditRefusal("invalid", "The page has no room for another section");
    }
    const section: MemorySection = {
        heading,
        body,
        provenance: [],
        sources: [],
        locked: false,
        userCorrected: true,
        updatedAt: stamp.now,
    };
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading,
        before: null,
        kind: "edit",
        highlighted: false,
        at: stamp.now,
    };
    return {
        ...page,
        sections: [...page.sections, section],
        history: prunePageHistory([...page.history, entry]),
    };
}

function deleteSection(page: MemoryPage, heading: string, stamp: EditStamp): MemoryPage {
    if (page.type === "scene") {
        throw new MemoryEditRefusal("invalid", "Scene sections cannot be deleted");
    }
    const section = sectionOf(page, heading);
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading,
        before: sectionSnapshot(section),
        kind: "edit",
        highlighted: false,
        at: stamp.now,
    };
    return {
        ...page,
        sections: page.sections.filter((entry) => entry !== section),
        history: prunePageHistory([...page.history, entry]),
    };
}

/** No history entry and no `updatedAt`: the body did not change. */
function editLock(page: MemoryPage, heading: string, locked: boolean): MemoryPage | null {
    const section = sectionOf(page, heading);
    return section.locked === locked ? null : { ...page, sections: withSection(page, section, { ...section, locked }) };
}

/** A person's evidence review, with no body change, timestamp, or history entry. */
function keepSection(
    page: MemoryPage,
    heading: string,
    preserve: boolean,
    events: readonly Pick<MemoryEvent, "id" | "status">[],
): MemoryPage | null {
    const section = sectionOf(page, heading);
    if (!section.unsupported) {
        return null;
    }
    const retracted = new Set(events.filter(({ status }) => status === "retracted").map(({ id }) => id));
    const { unsupported, ...kept } = section;
    return {
        ...page,
        sections: withSection(page, section, {
            ...kept,
            provenance: section.provenance.filter((id) => !retracted.has(id)),
            ...(preserve ? { userCorrected: true } : {}),
        }),
    };
}

/** No history entry and no `updatedAt`: the body did not change, only who answers for it. */
function releaseSection(page: MemoryPage, heading: string): MemoryPage | null {
    const section = sectionOf(page, heading);
    if (!section.userCorrected) {
        return null;
    }
    const { userCorrected, ...released } = section;
    return { ...page, sections: withSection(page, section, released) };
}

function editFields(
    page: MemoryPage,
    { contextMode, grade, placePageId, links }: Extract<PageEdit, { kind: "page" }>,
    livePages: readonly Pick<MemoryPage, "id" | "type">[],
    stamp: EditStamp,
): MemoryPage | null {
    const edited: MemoryPage = { ...page };
    if (contextMode !== undefined && contextMode !== page.contextMode) {
        if (page.type === "scene") {
            throw new MemoryEditRefusal("invalid", "The scene page stays in every send");
        }
        edited.contextMode = contextMode;
    }
    if (typeof grade === "number") {
        edited.grade = grade;
        edited.gradeByUser = true;
    } else if (grade === null) {
        delete edited.grade;
        delete edited.gradeByUser;
    }
    if (placePageId !== undefined) {
        if (page.type !== "scene") {
            throw new MemoryEditRefusal("invalid", "Only the scene page has a location link");
        }
        if (placePageId === null) {
            delete edited.placePageId;
        } else {
            if (!livePages.some(({ id, type }) => id === placePageId && type !== "scene")) {
                throw new MemoryEditRefusal("invalid", "The location link must name a live page other than the scene");
            }
            edited.placePageId = placePageId;
        }
        if (edited.placePageId !== page.placePageId) {
            // A later link choice must block a revert or tail rewind of the writer's place.
            const place = page.sections.find(({ heading }) => heading === "place");
            edited.history = prunePageHistory([
                ...page.history,
                {
                    id: stamp.newId(),
                    heading: "place",
                    before: place ? sectionSnapshot(place) : null,
                    placePageIdBefore: page.placePageId ?? null,
                    kind: "edit",
                    highlighted: false,
                    at: stamp.now,
                },
            ]);
        }
    }
    if (links !== undefined) {
        if (page.type === "scene") {
            throw new MemoryEditRefusal("invalid", "The scene page cannot edit links");
        }
        if (
            !links.every(
                (link) => link !== page.id && livePages.some(({ id, type }) => id === link && type !== "scene"),
            )
        ) {
            throw new MemoryEditRefusal("invalid", "Links must name other live pages outside the scene");
        }
        edited.links = [...new Set(links)];
    }
    const unchanged =
        edited.contextMode === page.contextMode &&
        edited.grade === page.grade &&
        edited.gradeByUser === page.gradeByUser &&
        edited.placePageId === page.placePageId &&
        edited.links.length === page.links.length &&
        edited.links.every((link, index) => link === page.links[index]);
    return unchanged ? null : edited;
}

/**
 * `edit` over `page`, the page as stored: the page to store, or null for no change. A `MemoryEditRefusal`
 * says why it does not fit. A section body's change is kept in the page's history as one `edit` entry,
 * bounded by `pageHistoryEntries`, with no `eventId`: it is a person's change, not a writer's.
 * A compaction checks eligibility, the expected body hash, and a strictly shorter body, then keeps
 * the section's correction mark. An added section takes the same kind of entry with `before: null`
 * and no evidence.
 * A section keep reads the events' stored statuses and writes no history, and neither does a release. A
 * page's grade edit sets `gradeByUser`; a null grade clears both fields. The route refuses pages in the
 * trash before applying.
 */
export function applyPageEdit(
    page: MemoryPage,
    edit: PageEdit,
    stamp: EditStamp,
    events: readonly Pick<MemoryEvent, "id" | "status">[] = [],
    livePages: readonly Pick<MemoryPage, "id" | "type" | "title" | "aliases">[] = [],
    liveThreads?: readonly Pick<MemoryThread, "id">[],
): MemoryPage | null {
    switch (edit.kind) {
        case "entryAdd":
        case "entryEdit":
        case "entryDelete":
        case "entryLock":
        case "entryKeep":
        case "entryRelease":
            return applyEntryEdit(page, edit, stamp, events, livePages, liveThreads);
        case "relationshipAdd": {
            const target = resolvedRelationshipTarget(page, edit.target, livePages);
            page = convertLegacyRelationshipsSection(page, livePages, stamp.newId);
            const relationships = page.relationships ?? [];
            if (
                relationships.length >= LIMITS.relationshipsPerPage ||
                relationships.some((rel) => relationshipTargetKey(rel.target) === relationshipTargetKey(target))
            ) {
                throw new MemoryEditRefusal(
                    "invalid",
                    "The page has no room for this relationship or already has its target",
                );
            }
            const added: MemoryRelationship = {
                id: stamp.newId(),
                target,
                standing: edit.standing,
                locked: false,
                userCorrected: true,
                updatedAt: stamp.now,
                provenance: [],
                sources: [],
            };
            return {
                ...page,
                relationships: [...relationships, added],
                history: relationshipEditHistory(page, added.id, null, stamp),
            };
        }
        case "relationshipEdit": {
            if (page.type !== "character")
                throw new MemoryEditRefusal("invalid", "Only character pages have relationships");
            const before = relationshipOf(page, edit.relationshipId);
            const target =
                edit.target === undefined ? before.target : resolvedRelationshipTarget(page, edit.target, livePages);
            const standing = edit.standing ?? before.standing;
            if (
                edit.target !== undefined &&
                page.relationships!.some(
                    (rel) => rel !== before && relationshipTargetKey(rel.target) === relationshipTargetKey(target),
                )
            ) {
                throw new MemoryEditRefusal("invalid", "The page already has a relationship with that target");
            }
            if (standing === before.standing && sameRelationshipTarget(target, before.target)) return null;
            const written: MemoryRelationship = {
                ...before,
                target,
                standing,
                userCorrected: true,
                updatedAt: stamp.now,
            };
            delete written.disputed;
            return {
                ...withRelationship(page, before, written),
                history: relationshipEditHistory(page, before.id, before, stamp),
            };
        }
        case "relationshipDelete": {
            const before = relationshipOf(page, edit.relationshipId);
            return {
                ...page,
                relationships: page.relationships!.filter((rel) => rel !== before),
                history: relationshipEditHistory(page, before.id, before, stamp),
            };
        }
        case "relationshipLock": {
            const rel = relationshipOf(page, edit.relationshipId);
            return rel.locked === edit.locked ? null : withRelationship(page, rel, { ...rel, locked: edit.locked });
        }
        case "relationshipKeep": {
            const rel = relationshipOf(page, edit.relationshipId);
            if (!rel.unsupported) return null;
            const retracted = new Set(events.filter(({ status }) => status === "retracted").map(({ id }) => id));
            const { unsupported, ...kept } = rel;
            return withRelationship(page, rel, {
                ...kept,
                provenance: rel.provenance.filter((id) => !retracted.has(id)),
                ...(edit.preserve ? { userCorrected: true } : {}),
            });
        }
        case "relationshipRelease": {
            const rel = relationshipOf(page, edit.relationshipId);
            if (!rel.userCorrected) return null;
            const { userCorrected, ...released } = rel;
            return withRelationship(page, rel, released);
        }
        case "section":
            return editBody(page, edit.heading, edit.body, stamp);
        case "sectionCompact": {
            if (page.type === "scene") throw new MemoryEditRefusal("invalid", "The scene page cannot be compacted");
            const section = sectionOf(page, edit.heading);
            if (section.locked || section.disputed || (section.userCorrected && !edit.allowUserCorrected)) {
                throw new MemoryEditRefusal(
                    "invalid",
                    "This section cannot be compacted without resolving its protections",
                );
            }
            if (bodyHash(section.body) !== edit.expectedBodyHash) {
                throw new MemoryEditRefusal("changed", "The section changed. Preview it again.");
            }
            if (edit.body.length >= section.body.length) {
                throw new MemoryEditRefusal("invalid", "The compacted text must be shorter than the section");
            }
            return editBody(page, edit.heading, edit.body, stamp, true);
        }
        case "sectionAdd":
            return addSection(page, edit.heading, edit.body, stamp);
        case "sectionDelete":
            return deleteSection(page, edit.heading, stamp);
        case "sectionLock":
            return editLock(page, edit.heading, edit.locked);
        case "sectionKeep":
            return keepSection(page, edit.heading, edit.preserve, events);
        case "sectionRelease":
            return releaseSection(page, edit.heading);
        case "page":
            return editFields(page, edit, livePages, stamp);
    }
}

/**
 * `edit` over `thread`, the thread as stored: the thread to store, or null for no change. Renaming an
 * unresolved thread or reopening an ended one refuses a title another unresolved thread already uses.
 * Reopening clears `closedBy`, and switching
 * between `done` and `cancelled` keeps it. `never` disables the reminder and `on` removes the stored
 * choice. `{ from }` sets the message where quiet turns start counting again when reminders are enabled.
 */
export function applyThreadEdit(
    thread: MemoryThread,
    { title = thread.title, state = thread.state, reminder }: ThreadEdit,
    threads: readonly Pick<MemoryThread, "id" | "title" | "state">[] = [],
): MemoryThread | null {
    const unresolved = !memoryThreadEnded(state);
    const reopened = unresolved && memoryThreadEnded(thread.state);
    if (unresolved && (title !== thread.title || reopened)) {
        assertThreadTitleAvailable(title, threads, thread.id);
    }
    const edited: MemoryThread = { ...thread, title, state };
    if (reopened) {
        delete edited.closedBy;
    }
    if (reminder === "on") {
        delete edited.reminder;
    } else if (reminder === "never") {
        edited.reminder = reminder;
    } else if (reminder !== undefined && thread.reminder !== "never" && thread.reminder?.from !== reminder.from) {
        edited.reminder = { from: reminder.from };
    }
    return title === thread.title && state === thread.state && edited.reminder === thread.reminder ? null : edited;
}

/** Titles compare as a person reads them: trimmed, with case folded. */
const threadTitleKey = (title: string) => title.trim().toLowerCase();

function assertThreadTitleAvailable(
    title: string,
    threads: readonly (Pick<MemoryThread, "title" | "state"> & { id?: string })[],
    exceptId?: string,
): void {
    const key = threadTitleKey(title);
    if (
        threads.some(
            (thread) =>
                (exceptId === undefined || thread.id !== exceptId) &&
                !memoryThreadEnded(thread.state) &&
                threadTitleKey(thread.title) === key,
        )
    ) {
        throw new MemoryEditRefusal("duplicateThreadTitle", "An unresolved thread already goes by that title");
    }
}

/**
 * The thread a `threadAdd` makes over the chat's listed live `pages` and its `threads`. A
 * `MemoryEditRefusal` says why it does not fit: a `who` id that names no live page or names the scene,
 * or an unresolved thread that already goes by the title. An ended thread of that title is no obstacle,
 * since the same question can open again.
 */
export function addedThread(
    { title, who, reminder }: ThreadAdd,
    pages: readonly Pick<MemoryPage, "id" | "type">[],
    threads: readonly Pick<MemoryThread, "title" | "state">[],
    stamp: EditStamp,
): MemoryThread {
    const live = new Map(pages.map(({ id, type }) => [id, type]));
    if (!who.every((id) => live.has(id) && live.get(id) !== "scene")) {
        throw new MemoryEditRefusal("invalid", "A thread names only live pages other than the scene");
    }
    assertThreadTitleAvailable(title, threads);
    return { id: stamp.newId(), title, who, state: "open", ...(reminder ? { reminder } : {}) };
}

/**
 * `edit` over `event`, the event as stored: the event to store, or null for no change. A
 * `MemoryEditRefusal` says why it does not fit, `changed` when a `keep` names a state the chat has left.
 * `messages` are the chat as stored, which a `retract` does not read, and `hashOf` hashes one of them.
 *
 * A keep acknowledges the message state the person saw, not just the memory revision: another tab can
 * change messages without changing that revision. It retains the recorded sources, since a missing
 * message has no new anchor. An already-active reconciled event needs no keep and returns null, even
 * with a `rerecord` mark; only a keep that writes a repair clears that mark and `staleReason`.
 * Keeping a greeting changes only `greetingKept`, retaining status, citation, and every repair mark.
 * Only a retraction removes `pendingPatch`; other repairs keep the pending page updates.
 */
export function applyEventRepair<M extends Pick<Message, "chatId" | "role" | "saying" | "disabled">>(
    event: MemoryEvent,
    edit: EventEdit,
    messages: readonly M[],
    hashOf: (message: M, like?: string) => string,
    hasGreeting = false,
    currentGreeting: MemoryGreetingSource | null = null,
): MemoryEvent | null {
    if (edit.repair === "keepGreeting") {
        if (!storedMemoryGreeting(event.greeting) || event.status === "retracted" || currentGreeting === null) {
            throw new MemoryEditRefusal("invalid", "This event has no current greeting to keep");
        }
        if (!greetingCited(edit.greeting, currentGreeting)) {
            throw new MemoryEditRefusal("changed", "The greeting changed after this event was shown");
        }
        return greetingCited(storedMemoryGreeting(event.greetingKept), edit.greeting)
            ? null
            : { ...event, greetingKept: edit.greeting };
    }
    const { staleReason, rerecord, ...settled } = event;
    if (edit.repair === "retract") {
        const { pendingPatch, ...retracted } = settled;
        return event.status === "retracted" ? null : { ...retracted, status: "retracted" };
    }
    if (event.status === "retracted") {
        throw new MemoryEditRefusal("invalid", "A retracted event cannot be repaired");
    }
    if (edit.repair === "keep") {
        if (memoryAnchorState(event.sources, messages, hashOf) !== edit.state) {
            throw new MemoryEditRefusal("changed", "The chat changed after this event was shown");
        }
        const [now] = reconcileMemoryEvents([event], messages, hashOf);
        return now.status === "active" ? null : { ...settled, status: "active", keptState: edit.state };
    }
    if (memoryRerecordTarget(event.sources, messages, event.greeting, hasGreeting) === null) {
        throw new MemoryEditRefusal("invalid", "This event has no reply left to record from");
    }
    return rerecord ? null : { ...event, rerecord: true };
}

/** Changes only the text and its mark; equal text is a no-op, and retracted events refuse the edit. */
export function applyEventText(
    event: MemoryEvent,
    { title, summary }: Extract<StructuredMemoryEdit, { kind: "eventText" }>,
): MemoryEvent | null {
    if (event.status === "retracted") {
        throw new MemoryEditRefusal("invalid", "A retracted event cannot be edited");
    }
    return event.title === title && event.summary === summary
        ? null
        : { ...event, title, summary, userCorrected: true };
}

/** Removes only `userCorrected`, even from a retracted event; an unmarked event needs no write. */
export function applyEventRelease(event: MemoryEvent): MemoryEvent | null {
    if (!event.userCorrected) {
        return null;
    }
    const { userCorrected, ...released } = event;
    return released;
}

/**
 * The pages of `pages` that change when `events` are the chat's events: a section with `provenance`
 * whose every id names a `retracted` event gains `unsupported`. An empty `provenance` does not count, an
 * id naming no event is not retracted, and a section already flagged changes nothing. Only the flag is
 * added.
 */
export function flagUnsupportedSections(
    pages: readonly MemoryPage[],
    events: readonly Pick<MemoryEvent, "id" | "status">[],
): MemoryPage[] {
    const retracted = new Set(events.flatMap(({ id, status }) => (status === "retracted" ? [id] : [])));
    const unsupported = ({ provenance, unsupported: flagged }: Pick<MemorySection, "provenance" | "unsupported">) =>
        !flagged && provenance.length > 0 && provenance.every((id) => retracted.has(id));
    return pages.flatMap((page) =>
        page.sections.some(unsupported) || page.relationships?.some(unsupported) || page.entries?.some(unsupported)
            ? [
                  {
                      ...page,
                      sections: page.sections.map((section) =>
                          unsupported(section) ? { ...section, unsupported: true } : section,
                      ),
                      ...(page.entries === undefined
                          ? {}
                          : {
                                entries: page.entries.map((entry) =>
                                    unsupported(entry) ? { ...entry, unsupported: true } : entry,
                                ),
                            }),
                      ...(page.relationships === undefined
                          ? {}
                          : {
                                relationships: page.relationships.map((rel) =>
                                    unsupported(rel) ? { ...rel, unsupported: true } : rel,
                                ),
                            }),
                  },
              ]
            : [],
    );
}

function assertFactPages(
    subjectPageId: string | null | undefined,
    holders: readonly Pick<MemoryFactHolder, "pageId">[] | undefined,
    pages: readonly Pick<MemoryPage, "id" | "type">[],
): void {
    const live = new Set(pages.filter(({ type }) => type !== "scene").map(({ id }) => id));
    if ((subjectPageId && !live.has(subjectPageId)) || holders?.some(({ pageId }) => !live.has(pageId)))
        throw new MemoryEditRefusal("invalid", "A fact names only live pages other than the scene");
}

export function addedFact(
    edit: FactAdd,
    pages: readonly Pick<MemoryPage, "id" | "type">[],
    count: number,
    stamp: EditStamp,
): MemoryFact {
    if (count >= LIMITS.factsPerChat)
        throw new MemoryEditRefusal("invalid", `A chat holds at most ${LIMITS.factsPerChat} facts`);
    assertFactPages(edit.subjectPageId, edit.holders, pages);
    return {
        id: stamp.newId(),
        fact: edit.fact,
        visibility: edit.visibility,
        ...(edit.subjectPageId ? { subjectPageId: edit.subjectPageId } : {}),
        holders: edit.holders,
        quote: "",
        provenance: [],
        sources: [],
        locked: false,
        userCorrected: true,
        updatedAt: stamp.now,
    };
}

export function applyFactEdit(
    fact: MemoryFact,
    edit: Exclude<FactEdit, { kind: "factDelete" }>,
    stamp: EditStamp,
    events: readonly Pick<MemoryEvent, "id" | "status">[],
    pages: readonly Pick<MemoryPage, "id" | "type">[],
): MemoryFact | null {
    const next = { ...fact };
    switch (edit.kind) {
        case "factEdit":
            assertFactPages(edit.subjectPageId, edit.holders, pages);
            if (edit.fact !== undefined) next.fact = edit.fact;
            if (edit.visibility !== undefined) next.visibility = edit.visibility;
            if (edit.subjectPageId === null) delete next.subjectPageId;
            else if (edit.subjectPageId !== undefined) next.subjectPageId = edit.subjectPageId;
            if (edit.holders !== undefined)
                next.holders = edit.holders.map((holder) => {
                    const sinceEventId = fact.holders.find(({ pageId }) => pageId === holder.pageId)?.sinceEventId;
                    return { ...holder, ...(sinceEventId ? { sinceEventId } : {}) };
                });
            next.userCorrected = true;
            break;
        case "factLock":
            if (fact.locked === edit.locked) return null;
            next.locked = edit.locked;
            break;
        case "factSuppress":
            if (!!fact.suppressed === edit.suppressed) return null;
            if (edit.suppressed) next.suppressed = true;
            else delete next.suppressed;
            break;
        case "factKeep": {
            if (!fact.unsupported) return null;
            delete next.unsupported;
            const standing = new Set(events.filter(({ status }) => status !== "retracted").map(({ id }) => id));
            next.provenance = fact.provenance.filter((id) => standing.has(id));
            if (edit.preserve) next.userCorrected = true;
            break;
        }
        case "factRelease":
            if (!fact.userCorrected) return null;
            delete next.userCorrected;
            break;
    }
    next.updatedAt = stamp.now;
    return next;
}
