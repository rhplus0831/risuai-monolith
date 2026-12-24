import { isValidResourceId } from "../../../../../shared/resources.ts";
import {
    CHARACTER_SECTION_SLOTS,
    ALL_PAGE_ENTRY_SLOTS,
    PAGE_SLOT_SCHEMAS,
    allowedEntrySlots,
    isFreeHeadingPageType,
    isPageEntrySlot,
    pageEntryKey,
    type MemoryPageEntry,
    type MemoryPageEntryContent,
    type MemoryPageEntryHistorySnapshot,
    isStoryDate,
    MEMORY_CONTEXT_MODES,
    MEMORY_FACT_VISIBILITIES,
    type MemoryFact,
    type MemoryFactHolder,
    storedMemoryGreeting,
    MEMORY_EVENT_STATUSES,
    MEMORY_HISTORY_CHANGE_KINDS,
    MEMORY_KNOWLEDGE_STANCES,
    MEMORY_PAGE_TYPES,
    MEMORY_STALE_REASONS,
    MEMORY_THREAD_STATES,
    type MemoryAxes,
    type MemoryEvent,
    type MemoryEventDraft,
    type MemoryHistorySnapshot,
    type MemoryKnowledge,
    type MemoryPage,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemoryRelationshipContent,
    type MemoryRelationshipHistorySnapshot,
    type MemorySection,
    type MemorySectionContent,
    type MemoryThread,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import type { MemoryChanges, MemoryEventWrite } from "../../../data/memoryStore.ts";
import { withEventFacts } from "./facts.ts";

/**
 * What the restore route keeps of a chat file's records, without any I/O. The route owns the fence and
 * the write.
 *
 * A file can come from anyone, the store checks only what its columns and rows need, and readers
 * dereference nested fields unguarded (`coveredMessages`, `retrieve.ts`, `card.ts`, `inherit.ts`, the
 * panel's tabs), so this checks a record's whole shape: every object, list, element, closed value, and
 * source the record types name.
 *
 * - `STRUCTURED_MEMORY_LIMITS` refuse nothing here, because genuine records pass them: 16 `close` ids after
 *   admission, 33 sections after an inherit, a person's 4,000-character scene section, and an event's
 *   `sources`, which have no limit. Nothing is cut either: a file restores as written, or not at all.
 * - No reference has to resolve. `writerRun` names a run no file holds, and an inherited record keeps ids
 *   of what stayed behind. Sources are not compared with the chat's messages: reconciliation answers for
 *   that.
 * - Fields the types do not name stay, unread, so a newer file loses nothing.
 * - Character section headings retain their known legacy keys. Other typed pages accept distinct
 *   legacy headings, while structured entries and history must belong to the owning page's schema.
 * - Two fields of an event stay behind: `createdRevision`, which the store stamps, and `rerecord`, a
 *   request about the source chat that would spend a call nobody asked for, as on a copy. `keptState` stays.
 * - A file from before facts were records also gets the facts its events hold (`withEventFacts`).
 */

/** The records a request holds, ready for `store.memory.write`: no run and no removal. */
export type RestoredRecords = Required<Pick<MemoryChanges, "pages" | "events" | "threads" | "facts">>;

/** Whether a value has the shape of one field. */
type Check = (value: unknown) => boolean;

/** A check for every field of `T`, so a field added to a record type cannot go unchecked. */
type FieldChecks<T> = { [K in keyof T]-?: Check };

const isText: Check = (value) => typeof value === "string";

const isFlag: Check = (value) => typeof value === "boolean";

const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);

const oneOf =
    (list: readonly string[]): Check =>
    (value) =>
        typeof value === "string" && list.includes(value);

const listOf =
    (check: Check): Check =>
    (value) =>
        Array.isArray(value) && value.every(check);

const optional =
    (check: Check): Check =>
    (value) =>
        value === undefined || check(value);

const nullable =
    (check: Check): Check =>
    (value) =>
        value === null || check(value);

/** An object with each field of `fields` in shape. Any other field it holds is left alone. */
const shaped =
    <T>(fields: FieldChecks<T>): Check =>
    (value) =>
        isPlainObject(value) && Object.entries<Check>(fields).every(([field, check]) => check(value[field]));

const isTexts = listOf(isText);

/**
 * A string `messageId` with a whole anchor or none: a string `hash` with a safe-integer `index`,
 * or `hash` and `index` both null.
 */
const isSource: Check = (value) => {
    if (!isPlainObject(value) || typeof value.messageId !== "string") {
        return false;
    }
    const { hash, index } = value;
    return typeof hash === "string" ? Number.isSafeInteger(index) : hash === null && index === null;
};

const isAxes = shaped<MemoryAxes>({ persistence: isNumber, change: isNumber, reach: isNumber });

const contentChecks: FieldChecks<MemorySectionContent> = {
    body: isText,
    provenance: isTexts,
    sources: listOf(isSource),
};

const markChecks: FieldChecks<Omit<MemoryHistorySnapshot, keyof MemorySectionContent>> = {
    unsupported: optional(isFlag),
    disputed: optional(isFlag),
    pinned: optional(isFlag),
    suppressed: optional(isFlag),
    userCorrected: optional(isFlag),
};

const isSection = shaped<MemorySection>({
    ...contentChecks,
    ...markChecks,
    heading: isText,
    locked: isFlag,
    updatedAt: isNumber,
});

const isRelationshipTarget: Check = (value) => {
    if (!isPlainObject(value)) return false;
    if (value.kind === "page") {
        return (
            typeof value.pageId === "string" &&
            value.pageId.trim() !== "" &&
            optional(isText)(value.fallbackName) &&
            value.name === undefined
        );
    }
    return (
        value.kind === "name" &&
        typeof value.name === "string" &&
        value.name.trim() !== "" &&
        value.pageId === undefined &&
        value.fallbackName === undefined
    );
};

const relationshipContentChecks: FieldChecks<MemoryRelationshipContent> = {
    target: isRelationshipTarget,
    standing: isText,
    provenance: isTexts,
    sources: listOf(isSource),
};

const isRelationshipSnapshot = shaped<MemoryRelationshipHistorySnapshot>({
    ...relationshipContentChecks,
    ...markChecks,
});

const isRelationship = shaped<MemoryRelationship>({
    ...relationshipContentChecks,
    ...markChecks,
    id: (value) => typeof value === "string" && value.trim() !== "",
    locked: isFlag,
    updatedAt: isNumber,
});

const entryContentChecks: FieldChecks<MemoryPageEntryContent> = {
    slot: oneOf(ALL_PAGE_ENTRY_SLOTS),
    label: (value) => typeof value === "string" && value.trim() !== "",
    text: (value) => typeof value === "string" && value.trim() !== "",
    targetPageId: optional((value) => typeof value === "string" && value.trim() !== ""),
    targetThreadId: optional((value) => typeof value === "string" && value.trim() !== ""),
    provenance: isTexts,
    sources: listOf(isSource),
};
const isEntrySnapshot = shaped<MemoryPageEntryHistorySnapshot>({ ...entryContentChecks, ...markChecks });
const isPageEntry = shaped<MemoryPageEntry>({
    ...entryContentChecks,
    ...markChecks,
    id: (value) => typeof value === "string" && value.trim() !== "",
    locked: isFlag,
    updatedAt: isNumber,
});

const isHistoryEntry = shaped<MemoryPageHistoryEntry>({
    id: isText,
    heading: nullable(isText),
    before: nullable(shaped<MemoryHistorySnapshot>({ ...contentChecks, ...markChecks })),
    placePageIdBefore: optional(nullable((value) => typeof value === "string" && value.trim() !== "")),
    entryId: optional(isText),
    entryBefore: optional(nullable(isEntrySnapshot)),
    relationshipId: optional(isText),
    relationshipBefore: optional(nullable(isRelationshipSnapshot)),
    afterText: optional(nullable(isText)),
    kind: oneOf(MEMORY_HISTORY_CHANGE_KINDS),
    highlighted: isFlag,
    revertedBy: optional(oneOf(["user"])),
    eventId: optional(isText),
    at: isNumber,
});

const isPageShape = shaped<MemoryPage>({
    id: isText,
    type: oneOf(MEMORY_PAGE_TYPES),
    title: isText,
    aliases: isTexts,
    contextMode: oneOf(MEMORY_CONTEXT_MODES),
    sections: listOf(isSection),
    relationships: optional(listOf(isRelationship)),
    entries: optional(listOf(isPageEntry)),
    links: isTexts,
    grade: optional(isNumber),
    gradeByUser: optional(isFlag),
    history: listOf(isHistoryEntry),
    participants: optional(isTexts),
    placePageId: optional((value) => typeof value === "string" && value.trim() !== ""),
    trashedAt: optional(isNumber),
    reshaped: optional((value) => value === true),
    namedByUser: optional((value) => value === true),
});

const isPage: Check = (value) => {
    if (!isPageShape(value)) return false;
    const page = value as MemoryPage;
    if (page.type !== "scene" && page.placePageId !== undefined) return false;
    if (
        page.history.some(
            (entry) => entry.placePageIdBefore !== undefined && (page.type !== "scene" || entry.heading !== "place"),
        )
    )
        return false;
    if (!PAGE_SLOT_SCHEMAS[page.type].hasRelationships && page.relationships !== undefined) return false;
    if (allowedEntrySlots(page.type).length === 0 && page.entries !== undefined) return false;
    if (!page.history.every((entry) => !entry.entryBefore || isPageEntrySlot(page.type, entry.entryBefore.slot)))
        return false;
    if (!page.history.every((entry) => !entry.relationshipBefore || PAGE_SLOT_SCHEMAS[page.type].hasRelationships))
        return false;
    const headings = page.sections.map(({ heading }) => heading);
    if (page.entries !== undefined) {
        const ids = page.entries.map(({ id }) => id);
        const keys = page.entries.map(({ slot, label }) => pageEntryKey(slot, label));
        if (
            !page.entries.every(({ slot }) => isPageEntrySlot(page.type, slot)) ||
            new Set(ids).size !== ids.length ||
            new Set(keys).size !== keys.length ||
            page.entries.some(({ slot }) => headings.includes(slot))
        )
            return false;
    }
    if (page.relationships !== undefined) {
        const ids = page.relationships.map(({ id }) => id);
        if (new Set(ids).size !== ids.length || headings.includes("relationships")) return false;
    }
    if (page.type === "character")
        return (
            headings.every(oneOf([...CHARACTER_SECTION_SLOTS, "knowledge"])) &&
            new Set(headings).size === headings.length
        );
    return isFreeHeadingPageType(page.type) || page.type === "scene" || new Set(headings).size === headings.length;
};

const isFactShape = shaped<MemoryFact>({
    id: isText,
    fact: isText,
    visibility: oneOf(MEMORY_FACT_VISIBILITIES),
    subjectPageId: optional(isText),
    holders: listOf(
        shaped<MemoryFactHolder>({
            pageId: isText,
            stance: oneOf(MEMORY_KNOWLEDGE_STANCES),
            sinceEventId: optional(isText),
        }),
    ),
    quote: isText,
    axes: optional(isAxes),
    grade: optional(isNumber),
    provenance: isTexts,
    sources: listOf(isSource),
    locked: isFlag,
    updatedAt: isNumber,
    unsupported: optional(isFlag),
    pinned: optional(isFlag),
    suppressed: optional(isFlag),
    userCorrected: optional(isFlag),
});

const isFact: Check = (value) => {
    if (!isFactShape(value)) return false;
    const fact = value as MemoryFact;
    return (
        fact.id.trim() !== "" &&
        fact.holders.every(({ pageId }) => pageId.trim() !== "") &&
        new Set(fact.holders.map(({ pageId }) => pageId)).size === fact.holders.length
    );
};

const isKnowledge = shaped<MemoryKnowledge>({
    factId: optional(isText),
    visibility: optional(oneOf(MEMORY_FACT_VISIBILITIES)),
    subjectPageId: optional(isText),
    pageId: isText,
    fact: isText,
    stance: oneOf(MEMORY_KNOWLEDGE_STANCES),
    quote: isText,
    knowers: optional(isTexts),
    axes: optional(isAxes),
    grade: optional(isNumber),
});

const isOpenThreads = shaped<MemoryEventDraft["openThreads"]>({
    add: listOf(shaped<MemoryEventDraft["openThreads"]["add"][number]>({ title: isText, who: isTexts })),
    close: isTexts,
    transitions: listOf(
        shaped<MemoryEventDraft["openThreads"]["transitions"][number]>({
            threadId: isText,
            to: oneOf(MEMORY_THREAD_STATES),
        }),
    ),
});

const isEvent = shaped<Omit<MemoryEventWrite, "rerecord">>({
    id: isText,
    title: isText,
    summary: isText,
    participants: isTexts,
    storyTime: shaped<MemoryEvent["storyTime"]>({
        text: isText,
        ordinal: optional(isNumber),
        date: optional(isStoryDate),
    }),
    keyLines: listOf(shaped<MemoryEvent["keyLines"][number]>({ speaker: isText, text: isText })),
    stateChanges: listOf(
        shaped<MemoryEvent["stateChanges"][number]>({
            pageId: isText,
            section: isText,
            before: isText,
            after: isText,
            quote: isText,
        }),
    ),
    knowledge: listOf(isKnowledge),
    relationshipShifts: listOf(
        shaped<MemoryEvent["relationshipShifts"][number]>({
            from: isText,
            to: isText,
            direction: isText,
            note: isText,
        }),
    ),
    openThreads: isOpenThreads,
    axes: optional(isAxes),
    sources: listOf(isSource),
    greeting: optional((value) => storedMemoryGreeting(value) !== null),
    greetingKept: optional((value) => storedMemoryGreeting(value) !== null),
    status: oneOf(MEMORY_EVENT_STATUSES),
    staleReason: optional(oneOf(MEMORY_STALE_REASONS)),
    keptState: optional(isText),
    pendingPatch: optional(
        shaped<NonNullable<MemoryEvent["pendingPatch"]>>({
            targets: listOf(
                shaped<NonNullable<MemoryEvent["pendingPatch"]>["targets"][number]>({
                    pageId: isText,
                    reason: optional(isText),
                }),
            ),
        }),
    ),
    writerRun: isText,
    grade: optional(isNumber),
    speakerId: optional(isText),
    repeatCount: optional(isNumber),
    adoptedSummaries: optional(isFlag),
    pinned: optional(isFlag),
    suppressed: optional(isFlag),
    userCorrected: optional(isFlag),
});

const isThreadReminder: Check = (value) => {
    if (isPlainObject(value)) {
        const keys = Reflect.ownKeys(value);
        return keys.length === 1 && keys[0] === "from" && isValidResourceId(value.from);
    }
    return value === "never";
};

const isThread = shaped<MemoryThread>({
    id: isText,
    title: isText,
    who: isTexts,
    state: oneOf(MEMORY_THREAD_STATES),
    openedBy: optional(isText),
    closedBy: optional(isText),
    reminder: optional(isThreadReminder),
});

/**
 * The records a request's `body` holds, or null for anything of the wrong shape. The three lists are the
 * body's, each record as sent but for the two event fields above, so nothing else of the body reaches the
 * store.
 */
export function parseRestoredRecords(body: unknown): RestoredRecords | null {
    if (!isPlainObject(body)) {
        return null;
    }
    const { pages, events, threads, facts = [] } = body;
    if (!listOf(isPage)(pages) || !listOf(isEvent)(events) || !listOf(isThread)(threads) || !listOf(isFact)(facts)) {
        return null;
    }
    return withEventFacts({
        pages: pages as MemoryPage[],
        events: (events as MemoryEvent[]).map(({ createdRevision, rerecord, ...event }): MemoryEventWrite => event),
        threads: threads as MemoryThread[],
        facts: facts as MemoryFact[],
    });
}
