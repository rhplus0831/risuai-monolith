import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import type { Message } from "../../../../../shared/database.ts";
import {
    type MemoryFact,
    type MemoryHistoryChangeKind,
    MEMORY_GREETING_EVIDENCE_ID,
    MEMORY_MANIFEST_LANES,
    type MemoryManifestLane,
    type MemoryPage,
    type MemoryPageEntry,
    type MemoryPageHistoryEntry,
    type MemoryRelationship,
    type MemorySection,
    type MemoryStoryDate,
    type MemoryThread,
    PAGE_SLOT_SCHEMAS,
    parseLegacyRelationshipLines,
    relationshipTargetKey,
} from "../../../../../shared/structuredMemory.ts";
import {
    appendDynamicPatch,
    composeDynamicSection,
    diffDynamicItems,
    type DynamicChange,
    type DynamicEntry,
    type DynamicItem,
    dynamicItemBlock,
    type DynamicNamedItem,
    type DynamicPatchLead,
    type DynamicRenderer,
    type DynamicRequiredRebuild,
    type DynamicSection,
    latestDynamicItems,
    renderDynamicPatch,
    sentDynamicItems,
} from "../../dynamicSection.ts";
import type { MemoryTokenizer } from "../host.ts";
import {
    anchorLine,
    CARD_LANES,
    cardTextTokens,
    entryClause,
    flattened,
    flowEventLine,
    flowLine,
    itemTag,
    knowledgeClause,
    lineHash,
    ONGOING_HEADING,
    type PageKnowledge,
    relationshipClause,
    type RequiredOverLimit,
    RULE_HEADER,
    stripCardItemTags,
    threadLine,
} from "./card.ts";
import { factKey, openTexts } from "./facts.ts";
import type { LaneItem, LanePart, ReadEntry } from "./lanes.ts";
import {
    namedPlaces,
    namesKey,
    relationshipTargetLabel,
    shownEntries,
    shownRelationships,
    shownSections,
} from "./pages.ts";
import { currentSectionLines } from "./patches.ts";
import type { PageReading, PlacedEvent } from "./retrieve.ts";

/**
 * Structured Memory's items in the dynamic section (`dynamicSection.ts`), so that one changed
 * relationship or one new turn adds a line instead of rewriting the card's dynamic part. Assembly sends
 * them in the card's place (`dynamicPlacement.ts`); nothing here changes what the lanes admit.
 *
 * - One item is one record: a relationship, a list entry, a section, a fact, an event, an excerpt, a
 *   thread. Its key names the record by id, never by lane, rank or wording, so an event is one item as
 *   a title, a full line or a found memory, and a staged long-term record is one item however it waits.
 *   Long-term records stay in the card's stable part and are no items.
 * - The current point changes on every turn, so it is no item either (`MemoryDynamicSelection.currentPoint`).
 *   The caller puts it after the section's entries.
 * - Being passed over by a search says nothing about a record. An item the section holds and the
 *   selection lacks is checked against the records (`MemoryRecordState`): unchanged, it stays as sent and
 *   its return adds nothing; changed, its current text is sent, so no outdated state reads as current;
 *   ended in the story, it is marked removed.
 * - Text that may not be sent any more needs a new base, since a patch cannot take back what the
 *   section already sent: a record a person deleted or hid, or whose creation they reverted, a page set
 *   to `never`, a fact made secret, or a source message changed or gone. That covers replaced versions
 *   too, through the references each sent version keeps (`DynamicItem.sources`). A person's new wording
 *   for a record that stays is a change like the writer's, and a patch gives it.
 * - What left a page between two sends is judged by every change since, not the last one alone: a text a
 *   person deleted or hid stays withdrawn whatever the writer or the person wrote in its place.
 * - A relationship kept by a name alone is no item while the name is a `never` page's, or that of a page
 *   in the trash, though the card still lists its line.
 * - A new base takes the selection alone (`rebuildItems`), so nothing only an earlier search found and
 *   no earlier wording survives it. The base, the patches and the stable part together stay within the
 *   memory maximum: past it the section is rebuilt, and a base whose item names do not fit gives up the
 *   last admitted optional items, as the card does. Required items are never cut: when they alone do not
 *   fit, there is no update (`RequiredOverLimit`).
 */

const KEY_PREFIX = "memory:";
const memoryKey = (...parts: string[]) => `${KEY_PREFIX}${JSON.stringify(parts)}`;

/** Whether an item of a section shared with other text is Structured Memory's. */
export const isMemoryDynamicItem = ({ key }: { key: string }) => key.startsWith(KEY_PREFIX);

/** A record a text came from, as `DynamicItem.sources` holds it: a kind `MemoryDynamicRecords.allows` checks, then ids. */
const reference = (...parts: string[]) => JSON.stringify(parts);

const isOrigin = (source: string) => source.startsWith('["origin"');

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type PartReading = Pick<PageReading, "titles" | "stage" | "standingEvents" | "pages" | "trash">;

/** The pages a text names. A page out of sight is not named, so it is no source. */
const pageSources = ({ titles }: PartReading, ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => titles.has(id)).map((id) => reference("page", id));

/** The events a text rests on. One already gone answers for nothing, as an imported page's do not. */
const originSources = ({ standingEvents }: PartReading, ids: readonly string[] | undefined) =>
    [...new Set(ids ?? [])].filter((id) => standingEvents.has(id)).map((id) => reference("origin", id));

/** A page's names as the card matches relationship lines with them. */
const nameKeys = ({ title, aliases }: MemoryPage) =>
    [title, ...aliases].map((name) => flattened(name).toLowerCase()).filter((key) => key !== "");

/** Whether `text` names `key` only within the longer or equal names of `others`, as "Ben" in "Ben Carter". */
function namedWithin(text: string, key: string, others: readonly string[]): boolean {
    const spans = others.flatMap((other) => namedPlaces(text, other).map((at) => ({ at, end: at + other.length })));
    return namedPlaces(text, key).every((at) => spans.some((span) => span.at <= at && at + key.length <= span.end));
}

/** Whether a `never` page is among `pages`, so that nothing may say what someone's standing with it is. */
const anyHidden = ({ titles }: PartReading, pages: readonly MemoryPage[]) => pages.some(({ id }) => !titles.has(id));

/**
 * The pages a relationship kept by `name` alone means, or undefined when nothing may say what the standing
 * is. The trash does not lift `never` from a page's names, whoever goes by them now. Any other page there
 * takes its names back too, each on its own: one stays only as a live page's name, as after a merge, and
 * another page named beside it changes nothing. How a page came to the trash is not stored, so a rewind of
 * the chat counts as a person's deletion does.
 */
function pagesMeant(reading: PartReading, name: string): MemoryPage[] | undefined {
    const text = flattened(name).toLowerCase();
    const named = reading.pages.filter(
        (page) => page.type !== "scene" && nameKeys(page).some((key) => namesKey(text, key)),
    );
    if (anyHidden(reading, named)) return undefined;
    const live = named.flatMap(nameKeys);
    const withheld = reading.trash.some((page) =>
        nameKeys(page).some((key) =>
            page.contextMode === "never" ? namesKey(text, key) : !namedWithin(text, key, live),
        ),
    );
    return withheld ? undefined : named;
}

/** Who is present in the scene, which no section holds. */
function attendancePart(reading: PartReading, page: MemoryPage): LanePart {
    const present = [...new Set(page.participants)].filter((id) => reading.titles.has(id));
    const names = new Set(present.map((id) => flattened(reading.titles.get(id)!)).filter(Boolean));
    return {
        slot: "",
        item: {
            key: memoryKey("attendance", page.id),
            label: `${page.title}: present`,
            text: [...names].sort(byCodePoint).join(", "),
            sources: pageSources(reading, [page.id, ...present]),
        },
    };
}

const holdsLegacyRelationships = (page: MemoryPage, heading: string) =>
    heading === "relationships" && PAGE_SLOT_SCHEMAS[page.type].hasRelationships;

/**
 * A legacy relationships section's lines by the name each gives, whatever page has that name now, without
 * its "(was: ...)" records. A `bare` line gives none, and stands under its own first words.
 */
const legacyLines = (page: MemoryPage, { body }: Pick<MemorySection, "body">) =>
    parseLegacyRelationshipLines(currentSectionLines(body).join("\n"), [], page.id).map(({ target, standing }) => {
        const name = relationshipTargetLabel(target, new Map());
        return {
            key: relationshipTargetKey(target),
            name,
            lines: standing.split("\n").map((line) => ({
                text: flattened(line),
                bare: clampText(line, 48) === name,
            })),
        };
    });

/** What a section's body gives an item, text by text: all of it, or a legacy relationships section's lines on `name`. */
const textsIn = (page: MemoryPage, body: string | null, name?: string): string[] => {
    if (body === null || body.trim() === "") return [];
    if (name === undefined) return [flattened(body)];
    return legacyLines(page, { body })
        .filter(({ key }) => key === name)
        .flatMap(({ lines }) => lines.map(({ text }) => text));
};

const underHeading = (page: MemoryPage, heading: string) =>
    shownSections(page).filter((section) => section.heading === heading);

/** What `sectionSources` puts in a reference after the page. */
type SectionReference = [heading: string, hash: string, count: string, name?: string];

/**
 * The section texts a version holds, `name`'s lines alone for a legacy relationship. A section has no id
 * and a stored page can repeat a heading, so the text itself and how many sections shared the heading
 * then let the page's history tell how it left (`sectionStands`).
 */
const sectionSources = (page: MemoryPage, heading: string, texts: readonly string[], name?: string) => {
    const count = String(underHeading(page, heading).length);
    const names = name === undefined ? [] : [name];
    return texts.map((text) => reference("section", page.id, heading, lineHash(text), count, ...names));
};

/** One heading's sections together, since a stored page can repeat a heading. */
function sectionPart(
    reading: PartReading,
    page: MemoryPage,
    heading: string,
    sections: readonly MemorySection[],
): LanePart {
    return {
        slot: heading,
        item: {
            key: memoryKey("section", page.id, heading),
            label: `${page.title}: ${heading}`,
            text: sections.map(({ body, disputed }) => `${disputed ? "(disputed) " : ""}${flattened(body)}`).join(" "),
            sources: [
                ...pageSources(reading, [page.id]),
                ...sectionSources(
                    page,
                    heading,
                    sections.flatMap(({ body }) => textsIn(page, body)),
                ),
                ...originSources(
                    reading,
                    sections.flatMap(({ provenance }) => provenance ?? []),
                ),
            ],
        },
    };
}

/** A relationship as its own item, or none while its target is a page nothing may name or in the trash. */
function relationshipPart(
    reading: PartReading,
    page: MemoryPage,
    { id, target, standing, disputed, provenance }: MemoryRelationship,
): LanePart | undefined {
    const label = flattened(relationshipTargetLabel(target, reading.titles));
    const meant =
        target.kind === "name"
            ? pagesMeant(reading, target.name)
            : reading.pages.filter(({ id }) => id === target.pageId && reading.titles.has(id));
    if (!meant || (target.kind === "page" && meant.length === 0)) return undefined;
    return {
        slot: "relationships",
        item: {
            key: memoryKey("relationship", page.id, id),
            label: `${page.title}: relationship with ${label}`,
            text: relationshipClause({ label, standing: flattened(standing), disputed }),
            sources: [
                ...pageSources(reading, [page.id, ...meant.map((stored) => stored.id)]),
                ...originSources(reading, provenance),
            ],
        },
    };
}

/**
 * What legacy relationships sections say under each name they give, and the pages the name means, none
 * when nothing may tell of it (`pagesMeant`).
 */
function legacyNames(reading: PartReading, page: MemoryPage, sections: readonly MemorySection[]) {
    const byName = new Map<string, { name: string; said: { text: string; bare: boolean; section: MemorySection }[] }>();
    for (const section of sections) {
        for (const { key, name, lines } of legacyLines(page, section)) {
            const given = byName.get(key) ?? { name, said: [] };
            given.said.push(...lines.map((line) => ({ ...line, section })));
            byName.set(key, given);
        }
    }
    return new Map(
        [...byName].map(([key, { name, said }]) => {
            const bare = said.flatMap((line) => (line.bare ? line.text : []));
            // A bare line's name is its first words, cut anywhere, so the line speaks for itself.
            const meant = pagesMeant(reading, bare.length > 0 ? bare.join(" ") : name);
            return [key, { name, said, meant }];
        }),
    );
}

/**
 * Relationships sections from before relationships were records, one item per name they give. A name
 * nothing may tell of is `hidden` and gives no item.
 */
function legacyRelationships(
    reading: PartReading,
    page: MemoryPage,
    sections: readonly MemorySection[],
): Map<string, LanePart | "hidden"> {
    return new Map<string, LanePart | "hidden">(
        [...legacyNames(reading, page, sections)].map(([target, { name, said, meant }]) => {
            const key = memoryKey("legacyRelationship", page.id, target);
            if (!meant) return [key, "hidden"];
            const label = flattened(name);
            const item: DynamicItem = {
                key,
                label: `${page.title}: relationship with ${label}`,
                text: said
                    .map(({ text, bare, section: { disputed } }) =>
                        bare
                            ? `${disputed ? "(disputed) " : ""}${text}`
                            : relationshipClause({ label, standing: text, disputed }),
                    )
                    .join(" "),
                sources: [
                    ...pageSources(reading, [page.id, ...meant.map(({ id }) => id)]),
                    ...sectionSources(
                        page,
                        "relationships",
                        said.map(({ text }) => text),
                        target,
                    ),
                    ...originSources(
                        reading,
                        said.flatMap(({ section }) => section.provenance ?? []),
                    ),
                ],
            };
            return [key, { slot: "relationships", item }];
        }),
    );
}

/**
 * The `relationships` that give an item (`relationshipPart`). A split card lists these alone, so that a
 * send which gives the section up for the card's own text says nothing the section left out.
 */
export const toldRelationships = (
    reading: PartReading,
    page: MemoryPage,
    relationships: readonly MemoryRelationship[],
): MemoryRelationship[] => relationships.filter((relationship) => relationshipPart(reading, page, relationship));

/**
 * `toldRelationships` for a page whose relationships are still prose: `sections` with only those lines of
 * the legacy ones that give an item. The caller has taken their "(was: ...)" records out.
 */
export function toldRelationshipLines(
    reading: PartReading,
    page: MemoryPage,
    sections: readonly MemorySection[],
): MemorySection[] {
    const legacy = sections.filter(({ heading }) => holdsLegacyRelationships(page, heading));
    const names = legacyNames(reading, page, legacy);
    return sections.flatMap((section) => {
        if (!legacy.includes(section)) return [section];
        const lines = section.body
            .split("\n")
            .filter((body) => legacyLines(page, { body }).some(({ key }) => names.get(key)?.meant));
        return lines.length === 0 ? [] : [{ ...section, body: lines.join("\n") }];
    });
}

function entryPart(reading: PartReading, page: MemoryPage, entry: MemoryPageEntry): LanePart {
    const label = flattened(entry.label);
    const targetTitle = entry.targetPageId === undefined ? undefined : reading.titles.get(entry.targetPageId);
    return {
        slot: entry.slot,
        item: {
            key: memoryKey("entry", page.id, entry.id),
            label: `${page.title}: ${entry.slot}: ${label}`,
            text: entryClause({
                label,
                text: flattened(entry.text),
                ...(targetTitle === undefined ? {} : { targetTitle: flattened(targetTitle) }),
                disputed: entry.disputed,
            }),
            sources: [
                ...pageSources(reading, [page.id, ...(entry.targetPageId ? [entry.targetPageId] : [])]),
                ...originSources(reading, entry.provenance),
            ],
        },
    };
}

/** `fact` as `page`'s line says it at `stance`, a secret with the titles of those who share it. */
function knowledgeAt(
    { titles }: PartReading,
    page: MemoryPage,
    fact: MemoryFact,
    stance: PageKnowledge["stance"],
): PageKnowledge {
    if (fact.visibility !== "secret") return { fact: fact.fact, stance };
    const others = fact.holders.flatMap(({ pageId }) => (pageId === page.id ? [] : (titles.get(pageId) ?? [])));
    return { fact: fact.fact, stance, privateTo: [page.title, ...others] };
}

/** `fact` as a page's line shows it: a holder on stage knows or believes it, anyone else gives the common fact. */
export function factShown(reading: PartReading, page: MemoryPage, fact: MemoryFact): PageKnowledge {
    const holder = reading.stage.has(page.id) ? fact.holders.find(({ pageId }) => pageId === page.id) : undefined;
    return knowledgeAt(reading, page, fact, holder?.stance ?? "common");
}

/** A fact made secret is another reference, so what said it openly may not be sent again. */
const factSource = ({ id, visibility }: MemoryFact) =>
    reference(visibility === "common" ? "commonFact" : "secretFact", id);

/** A common fact is one item whichever page shows it; a holder's knowledge is one per holder. */
function factPart(reading: PartReading, page: MemoryPage, fact: MemoryFact, shown: PageKnowledge): LanePart {
    const common = shown.stance === "common";
    return {
        slot: "",
        item: {
            key: common
                ? memoryKey("commonFact", fact.id, fact.subjectPageId ?? "")
                : memoryKey("knowledge", page.id, fact.id),
            label: `${page.title}: ${common ? "fact" : "knowledge"}`,
            text: knowledgeClause(shown),
            sources: [
                ...pageSources(reading, [
                    page.id,
                    ...(common && fact.subjectPageId ? [fact.subjectPageId] : []),
                    ...(shown.privateTo ? fact.holders.map(({ pageId }) => pageId) : []),
                ]),
                factSource(fact),
                ...originSources(reading, fact.provenance),
            ],
        },
    };
}

function unawarePart(reading: PartReading, page: MemoryPage, fact: MemoryFact): LanePart {
    return {
        slot: "",
        item: {
            key: memoryKey("unaware", page.id, fact.id),
            label: `${page.title}: unaware`,
            text: `does not know: "${flattened(fact.fact)}"`,
            sources: [...pageSources(reading, [page.id]), factSource(fact), ...originSources(reading, fact.provenance)],
        },
    };
}

/** The records a page's line shows, one by one, from what a send selected of the page. */
export function pageParts(
    reading: PartReading,
    page: MemoryPage,
    shown: {
        attendance?: boolean;
        sections?: readonly MemorySection[];
        relationships?: readonly MemoryRelationship[];
        entries?: readonly MemoryPageEntry[];
        knownFacts?: readonly MemoryFact[];
        unawareFacts?: readonly MemoryFact[];
    },
): LanePart[] {
    const { sections = [], relationships = [], entries = [], knownFacts = [], unawareFacts = [] } = shown;
    return [
        ...(shown.attendance ? [attendancePart(reading, page)] : []),
        ...[...new Set(sections.map(({ heading }) => heading))].flatMap((heading) => {
            const same = sections.filter((section) => section.heading === heading);
            return holdsLegacyRelationships(page, heading)
                ? [...legacyRelationships(reading, page, same).values()].filter((part) => part !== "hidden")
                : [sectionPart(reading, page, heading, same)];
        }),
        ...relationships.flatMap((relationship) => relationshipPart(reading, page, relationship) ?? []),
        ...entries.map((entry) => entryPart(reading, page, entry)),
        ...knownFacts.map((fact) => factPart(reading, page, fact, factShown(reading, page, fact))),
        ...unawareFacts.map((fact) => unawarePart(reading, page, fact)),
    ];
}

/**
 * What the records say now of an item, whether or not the send selected it:
 * - `live`: it stands. `forms` are the texts that say it, the poorest first, and `item` gives the last.
 * - `kept`: a quotation, true for as long as its source is.
 * - `ended`: the story moved past it: the writer dropped it, a thread closed, a character learned of it.
 * - `gone`: no record is left and no writer's change accounts for it, so a person took it out. `byPerson`
 *   when the page's history says so, false when it no longer says anything.
 * - `hidden`: the record or its page is there, or not, but none of it may be sent.
 */
export type MemoryRecordState =
    | { state: "live"; item: DynamicItem; forms: readonly string[] }
    | { state: "gone"; byPerson: boolean }
    | { state: "kept" | "ended" | "hidden" };

const live = ({ item }: LanePart): MemoryRecordState => ({ state: "live", item, forms: [item.text] });
const HIDDEN: MemoryRecordState = { state: "hidden" };
const ENDED: MemoryRecordState = { state: "ended" };

/** The history kinds that are a person's; see `MEMORY_HISTORY_CHANGE_KINDS`. */
const PERSON_CHANGES: readonly MemoryHistoryChangeKind[] = ["edit", "revert", "merge", "split"];

const isPersons = ({ kind }: MemoryPageHistoryEntry) => PERSON_CHANGES.includes(kind);

/**
 * Why a page no longer holds a record, from the change that took it out as the page's history keeps it.
 * What was hidden stays so when the writer drops it.
 */
const absence = (left: MemoryPageHistoryEntry | undefined): MemoryRecordState => {
    if (!left || isPersons(left)) return { state: "gone", byPerson: left !== undefined };
    return (left.before ?? left.entryBefore ?? left.relationshipBefore)?.suppressed ? HIDDEN : ENDED;
};

/** A change to a heading's sections, with the body it left there: null for none. */
type SectionChange = { change: MemoryPageHistoryEntry; before: string | null; after: string | null };

/**
 * The changes to `heading`'s sections that the page's history keeps, oldest first. An entry holds only
 * what it replaced, so what it left is what the next one replaced, or the page as it stands.
 */
function sectionChanges(page: MemoryPage, heading: string): SectionChange[] {
    const changes = page.history.filter(
        (change) => change.heading === heading && change.entryId === undefined && change.relationshipId === undefined,
    );
    const standing = page.sections.find((section) => section.heading === heading)?.body ?? null;
    return changes.map((change, index) => {
        const next = changes[index + 1];
        const left = next ? (next.before?.body ?? null) : standing;
        return {
            change,
            before: change.before?.body ?? null,
            after: change.afterText === undefined ? left : change.afterText,
        };
    });
}

/** Whether a change left nothing of what a body gave an item (`textsIn`). */
const takesOut =
    (page: MemoryPage, name: string | undefined) =>
    ({ before, after }: SectionChange): boolean =>
        textsIn(page, before, name).length > 0 && textsIn(page, after, name).length === 0;

/** One send's records, as the dynamic section's items read them. */
export type MemoryDynamicRecords = {
    state(key: string): MemoryRecordState;
    /** Whether what a reference names may still be sent. `newest` is false for a version since replaced or removed. */
    allows(source: string, newest: boolean): boolean;
    /** An event's, a thread's or an excerpt's admitted line as an item. */
    lineItem(item: LaneItem): DynamicItem;
};

export function memoryDynamicRecords({
    reading,
    placed,
    threads,
    entries,
    messages,
}: {
    reading: PageReading;
    /** The events this send can show. One stale, retracted, hidden or with no source in the prompt is not among them. */
    placed: readonly PlacedEvent[];
    threads: readonly MemoryThread[];
    entries: readonly ReadEntry[];
    /** The chat's messages as stored. */
    messages: readonly Message[];
}): MemoryDynamicRecords {
    const { titles, pagesById, scene, standingEvents } = reading;
    const facts = new Map(reading.facts.map((fact) => [fact.id, fact]));
    const events = new Map(placed.map((event) => [event.event.id, event]));
    const openThreads = new Map(threads.map((thread) => [thread.id, thread]));
    const sent = new Set(entries.flatMap(({ messageId }) => messageId ?? []));
    const stored = new Map(messages.map((message) => [message.chatId, message]));
    const greeting = entries.find((entry) => entry.greeting)?.greeting;

    /**
     * A message as it stands, by its stored text and role; undefined once it is out of the prompt's reach.
     * The writer's source hash would not do: it leaves markup out, which a quotation shows.
     */
    const messageSource = (id: string): string | undefined => {
        if (id === MEMORY_GREETING_EVIDENCE_ID) return greeting ? reference("message", id, greeting.hash) : undefined;
        if (!sent.has(id)) return undefined;
        const message = stored.get(id);
        return reference("message", id, message ? lineHash(JSON.stringify([message.role, message.data])) : "");
    };

    const eventItem = ({ event, turn }: PlacedEvent, text: string): DynamicItem => ({
        key: memoryKey("event", event.id),
        label: `Turn ${turn} event`,
        text,
        sources: [reference("event", event.id)],
    });
    const threadItem = (thread: MemoryThread): DynamicItem => ({
        key: memoryKey("thread", thread.id),
        label: `Thread: ${thread.title}`,
        text: stripCardItemTags(threadLine(thread)),
        sources: originSources(reading, thread.openedBy === undefined ? [] : [thread.openedBy]),
    });

    const factState = (kind: string, [first, second]: readonly string[]): MemoryRecordState => {
        const fact = facts.get(kind === "commonFact" ? first : second);
        if (!fact) return HIDDEN;
        if (kind === "commonFact") {
            if (fact.visibility !== "common") return HIDDEN;
            if ((fact.subjectPageId ?? "") !== second) return ENDED;
            const subject = pagesById.get(second);
            const page = subject ?? scene;
            return page && titles.has(page.id)
                ? live(factPart(reading, page, fact, knowledgeAt(reading, page, fact, "common")))
                : HIDDEN;
        }
        const page = pagesById.get(first);
        if (!page || !titles.has(first)) return HIDDEN;
        const holder = fact.holders.find(({ pageId }) => pageId === first);
        if (kind === "knowledge") {
            return holder
                ? live(factPart(reading, page, fact, knowledgeAt(reading, page, fact, holder.stance)))
                : ENDED;
        }
        if (fact.visibility !== "secret" || openTexts(reading.facts, first).has(factKey(fact.fact))) return ENDED;
        return fact.holders.some(({ pageId }) => titles.has(pageId)) ? live(unawarePart(reading, page, fact)) : HIDDEN;
    };

    const pageState = (kind: string, [pageId, id]: readonly string[]): MemoryRecordState => {
        const page = pagesById.get(pageId);
        if (!page || !titles.has(pageId)) return HIDDEN;
        switch (kind) {
            case "attendance": {
                const part = attendancePart(reading, page);
                return part.item.text === "" ? ENDED : live(part);
            }
            case "relationship": {
                const relationship = page.relationships?.find((rel) => rel.id === id);
                if (relationship?.suppressed) return HIDDEN;
                if (relationship && shownRelationships(page).includes(relationship)) {
                    const part = relationshipPart(reading, page, relationship);
                    return part ? live(part) : HIDDEN;
                }
                return absence(page.history.findLast(({ relationshipId }) => relationshipId === id));
            }
            case "entry": {
                const entry = page.entries?.find((stored) => stored.id === id);
                if (entry?.suppressed) return HIDDEN;
                return entry && shownEntries(page).includes(entry)
                    ? live(entryPart(reading, page, entry))
                    : absence(page.history.findLast(({ entryId }) => entryId === id));
            }
            default: {
                const legacy = kind === "legacyRelationship";
                const heading = legacy ? "relationships" : id;
                const shown = underHeading(page, heading);
                if (!legacy && shown.length > 0) return live(sectionPart(reading, page, heading, shown));
                const part = legacyRelationships(reading, page, shown).get(memoryKey(kind, pageId, id));
                if (part) return part === "hidden" ? HIDDEN : live(part);
                if (shown.length === 0 && page.sections.some((s) => s.heading === heading && s.suppressed)) {
                    return HIDDEN;
                }
                return absence(sectionChanges(page, heading).findLast(takesOut(page, legacy ? id : undefined))?.change);
            }
        }
    };

    /**
     * Whether a section's text that a version holds is still shown, or left as a change of the story. The
     * last change that replaced the text starts the ones to judge: a person may have reworded it first and
     * deleted it later, or deleted it and written another section since.
     */
    const sectionStands = (
        pageId: string,
        [heading, hash, count, name]: SectionReference,
        newest: boolean,
    ): boolean => {
        const page = pagesById.get(pageId);
        if (!page) return false;
        const gives = (body: string | null) => textsIn(page, body, name).some((text) => lineHash(text) === hash);
        const shown = underHeading(page, heading);
        if (shown.some(({ body }) => gives(body))) return true;
        // Beside a hidden section, a text no longer shown can be the hidden one.
        if (page.sections.some((section) => section.heading === heading && section.suppressed)) return false;
        const changes = sectionChanges(page, heading);
        const leaves = takesOut(page, name);
        const from = changes.findLastIndex(({ before }) => gives(before));
        const since = from === -1 ? [] : changes.slice(from);
        if (since.some(({ change }) => change.before?.suppressed)) return false;
        const byPerson = since.filter(({ change }) => isPersons(change));
        // Which of several sections a change concerned is not kept, so with one gone any of a person's counts.
        const oneOfSeveral = Number(count) > 1 && shown.length < Number(count);
        if (oneOfSeveral ? byPerson.length > 0 : byPerson.some(leaves)) return false;
        // The bounded history lost what became of the text. A replaced version passed this when it was replaced.
        return !newest || (from !== -1 && since.every(({ change }) => change.afterText === undefined));
    };

    return {
        state(key) {
            const [kind, ...ids] = JSON.parse(key.slice(KEY_PREFIX.length)) as string[];
            switch (kind) {
                case "message":
                    return { state: "kept" };
                case "event": {
                    const event = events.get(ids[0]);
                    if (!event) return HIDDEN;
                    const { turn, label } = event;
                    const forms = [
                        flowLine(event.event, turn, label),
                        flowEventLine({ ...event.event, keyLines: [] }, turn, label),
                        flowEventLine(event.event, turn, label),
                    ].map(stripCardItemTags);
                    return { state: "live", item: eventItem(event, forms[2]), forms };
                }
                case "thread": {
                    // A closed thread is not among the ones a send reads, and nobody can delete one.
                    const thread = openThreads.get(ids[0]);
                    if (!thread) return ENDED;
                    const item = threadItem(thread);
                    return { state: "live", item, forms: [item.text] };
                }
                case "commonFact":
                case "knowledge":
                case "unaware":
                    return factState(kind, ids);
                default:
                    return pageState(kind, ids);
            }
        },
        allows(source, newest) {
            const [kind, id, ...rest] = JSON.parse(source) as string[];
            switch (kind) {
                case "page":
                    return titles.has(id);
                case "section":
                    return sectionStands(id, rest as SectionReference, newest);
                case "commonFact":
                    return facts.get(id)?.visibility === "common";
                case "secretFact":
                    return facts.has(id);
                case "event":
                    return events.has(id);
                case "origin":
                    return standingEvents.has(id);
                default:
                    return source === messageSource(id);
            }
        },
        lineItem(item) {
            const text = stripCardItemTags(item.line);
            const event = item.kind === "event" ? events.get(item.id) : undefined;
            if (event) return eventItem(event, text);
            const thread = item.kind === "thread" ? openThreads.get(item.id) : undefined;
            if (thread) return threadItem(thread);
            // A search quotes a message by its own words, so each excerpt is its own item.
            return {
                key: memoryKey("message", item.id, lineHash(text).slice(0, 16)),
                label: "Original message",
                text,
                sources: [messageSource(item.id) ?? reference("message", item.id)],
            };
        },
    };
}

/** An admitted record in the dynamic part, and the manifest tag it counts under. */
export type MemoryDynamicPiece = {
    lane: MemoryManifestLane;
    /** The admitted item's id, such as its page. */
    id: string;
    tag: string;
    order: number;
    item: DynamicItem;
};

/** What one send's selection puts in the dynamic section, before the section's own state is considered. */
export type MemoryDynamicSelection = {
    /** In admission order, so the last optional ones are the first to give up. */
    pieces: readonly MemoryDynamicPiece[];
    /** The items the card's stable part shows instead. */
    longTermKeys: ReadonlySet<string>;
    /** The card's stable part, which the memory maximum also covers; empty without long-term records. */
    stable: string;
    /** The current turn and story date, for the caller to put after the section. */
    currentPoint?: string;
    records: MemoryDynamicRecords;
};

const groupName = (group: "ongoing" | MemoryManifestLane) => `${KEY_PREFIX}${group}`;

/** The group of the items a base shows first, under the ongoing heading, in an entry of their own. */
export const MEMORY_ONGOING_GROUP = groupName("ongoing");

/** Splits a card's admitted items into the dynamic section's items and the records that stay long-term. */
export function memoryDynamicSelection({
    admitted,
    stable,
    records,
    storyDate,
    currentTurn,
}: {
    admitted: readonly LaneItem[];
    stable: string;
    records: MemoryDynamicRecords;
    storyDate?: MemoryStoryDate;
    currentTurn?: number;
}): MemoryDynamicSelection {
    const pieces: MemoryDynamicPiece[] = [];
    const longTermKeys = new Set<string>();
    for (const item of admitted) {
        const { lane, id, order } = item;
        const whole = {
            tier: item.tier,
            tag: itemTag(item),
            parts: item.kind === "page" ? (item.parts ?? []) : [{ slot: "", item: records.lineItem(item) }],
        };
        for (const { tier, tag, parts = [] } of item.fragments?.length ? item.fragments : [whole]) {
            const group = groupName(tier === "midTerm" ? "ongoing" : lane);
            for (const part of parts) {
                if (tier === "longTerm") longTermKeys.add(part.item.key);
                else pieces.push({ lane, id, tag, order, item: { ...part.item, group } });
            }
        }
    }
    const currentPoint = anchorLine(storyDate, currentTurn);
    return { pieces, longTermKeys, stable, ...(currentPoint === undefined ? {} : { currentPoint }), records };
}

/** How much of a record `text` says: a place among its forms, or -1 when it says something else. */
const richness = (state: MemoryRecordState, text: string) => (state.state === "live" ? state.forms.indexOf(text) : -1);

/** The pieces as the card lists them, a record admitted twice once, in its richer form. */
function selectedItems(pieces: readonly MemoryDynamicPiece[], records: MemoryDynamicRecords): DynamicItem[] {
    const byKey = new Map<string, DynamicItem>();
    for (const { item } of pieces.toSorted(
        (a, b) => MEMORY_MANIFEST_LANES.indexOf(a.lane) - MEMORY_MANIFEST_LANES.indexOf(b.lane) || a.order - b.order,
    )) {
        const listed = byKey.get(item.key);
        if (!listed) {
            byKey.set(item.key, item);
        } else if (listed.text !== item.text) {
            const state = records.state(item.key);
            if (richness(state, item.text) > richness(state, listed.text)) byKey.set(item.key, item);
        }
    }
    return [...byKey.values()];
}

/**
 * Structured Memory's part of a section's base: the ongoing details, then the other lanes, each group
 * under the card's heading. `rule` puts the card's rule first, for a prompt with no long-term part to
 * carry it. Items of other owners are left out, so a caller can place their text between the entries.
 */
export function renderMemoryDynamicBase(
    items: readonly DynamicNamedItem[],
    { rule }: { rule: boolean },
): DynamicEntry[] {
    const block = (group: "ongoing" | MemoryManifestLane, heading: string) => {
        const shown = items.filter((item) => item.group === groupName(group));
        return shown.length > 0 ? [[heading, ...shown.map(dynamicItemBlock)].join("\n")] : [];
    };
    return [
        block("ongoing", ONGOING_HEADING),
        MEMORY_MANIFEST_LANES.flatMap((lane) => block(lane, CARD_LANES[lane].heading)),
    ]
        .filter((blocks) => blocks.length > 0)
        .map((blocks, index) => ({
            role: "system",
            content: [...(rule && index === 0 ? [RULE_HEADER] : []), ...blocks].join("\n\n"),
        }));
}

const hasMemoryAddition = (changes: readonly DynamicChange[]) =>
    changes.some((change) => !("removed" in change && change.removed) && isMemoryDynamicItem(change));

/**
 * Supplies `RULE_HEADER` before `<Update N>` on the first patch that introduces Structured Memory when
 * `rule` is true (no long-term part already carries it) and neither the base nor an earlier patch has
 * shown memory yet. Keeps a lore-only base intact without repeating or omitting the rule.
 */
export function memoryDynamicPatchLead({ rule }: { rule: boolean }): DynamicPatchLead {
    return ({ base, previous, changes }) => {
        if (!rule || !hasMemoryAddition(changes)) {
            return undefined;
        }
        if (base.items.some(isMemoryDynamicItem) || previous.some((patch) => hasMemoryAddition(patch.changes))) {
            return undefined;
        }
        return RULE_HEADER;
    };
}

/** What Structured Memory asks of the section on one send, in `planDynamicSection`'s terms. */
export type MemoryDynamicUpdate = {
    type: "update";
    /** What the section should hold after the send: what it held and still stands, then what is new. */
    items: DynamicItem[];
    /** What a new base takes: this send's selection alone. */
    rebuildItems: DynamicItem[];
    /** Why the committed section may not stand. `items` are then the rebuild's. */
    rebuild?: DynamicRequiredRebuild;
};

/** The section's value for an item it holds: as sent while that still says enough, else the current text, or none. */
function heldValue(
    held: DynamicItem,
    selected: DynamicItem | undefined,
    state: MemoryRecordState,
): DynamicItem | undefined {
    if (state.state === "kept") return held;
    if (state.state !== "live") return selected;
    const said = richness(state, held.text);
    if (said !== -1 && (!selected || said >= richness(state, selected.text))) return held;
    return selected ?? { ...state.item, group: held.group };
}

/** The card's refusal for a base of required items alone, with what each page's items cost in it. */
async function overLimit(
    { base }: DynamicSection,
    required: readonly MemoryDynamicPiece[],
    tokens: number,
    limit: number,
    tokensOf: (texts: readonly string[]) => Promise<number>,
): Promise<RequiredOverLimit> {
    const pages = [...new Set(required.map(({ id }) => id))].map(async (id) => {
        const keys = new Set(required.filter((piece) => piece.id === id).map(({ item }) => item.key));
        const blocks = base.items.filter(({ key }) => keys.has(key)).map(dynamicItemBlock);
        return { id, tokens: await tokensOf([blocks.join("\n")]) };
    });
    return { type: "requiredOverLimit", pages: await Promise.all(pages), tokens, limit };
}

/**
 * This send's change to `committed`, a section Structured Memory may share, for `planDynamicSection`.
 * `maximum` is the memory budget the selection was made under (`MemorySelected.budget`).
 *
 * The answer is the card's own refusal when the required items, under their names, do not fit `maximum`
 * with nothing else beside them. The card, which names a page once, did fit, so a caller can still send it.
 */
export async function planMemoryDynamicUpdate({
    committed,
    selection,
    tokenizer,
    maximum,
}: {
    committed: DynamicSection | undefined;
    selection: MemoryDynamicSelection;
    tokenizer: MemoryTokenizer;
    maximum: number;
}): Promise<MemoryDynamicUpdate | RequiredOverLimit> {
    const { pieces, longTermKeys, stable, currentPoint = "", records } = selection;
    const rule = stable === "";
    const render: DynamicRenderer = (items) => renderMemoryDynamicBase(items, { rule });
    const patchLead = memoryDynamicPatchLead({ rule });
    const tokensOf = async (texts: readonly string[]) => {
        const counts = await Promise.all(
            texts.filter((text) => text !== "").map((text) => cardTextTokens(tokenizer, text)),
        );
        return counts.reduce((sum, tokens) => sum + tokens, 0);
    };
    const around = await tokensOf([stable, currentPoint]);
    /** What a section's Structured Memory costs with the text around it, whatever else the section holds. */
    const spentWith = async ({ base, patches }: DynamicSection) =>
        around +
        (await tokensOf([
            ...render(base.items.filter(isMemoryDynamicItem)).map(({ content }) => content),
            ...patches.flatMap(({ ordinal, changes }, index) => {
                const own = changes.filter(isMemoryDynamicItem);
                if (own.length === 0) return [];
                const lead = patchLead({ base, previous: patches.slice(0, index), changes: own });
                return [renderDynamicPatch(ordinal, own, lead).content];
            }),
        ]));

    let kept = pieces;
    let fresh = selectedItems(kept, records);
    for (;;) {
        const section = composeDynamicSection(fresh, render);
        const tokens = await spentWith(section);
        if (tokens <= maximum) break;
        const last = kept.findLast(({ lane }) => lane !== "required");
        if (!last) return overLimit(section, kept, tokens, maximum, tokensOf);
        // A tag's records leave together: the report lists a tag as included or not.
        kept = kept.filter(({ tag }) => tag !== last.tag);
        fresh = selectedItems(kept, records);
    }
    const rebuilt = (rebuild?: DynamicRequiredRebuild): MemoryDynamicUpdate => ({
        type: "update",
        items: fresh,
        rebuildItems: fresh,
        ...(rebuild ? { rebuild } : {}),
    });
    if (!committed) return rebuilt();

    const latest = new Map(
        latestDynamicItems(committed)
            .filter(isMemoryDynamicItem)
            .map((item) => [item.key, item]),
    );
    const states = new Map<string, MemoryRecordState>();
    const stateOf = (key: string) => {
        const known = states.get(key) ?? records.state(key);
        states.set(key, known);
        return known;
    };
    const versions = sentDynamicItems(committed).filter(isMemoryDynamicItem);
    const newest = new Map(versions.map((version) => [version.key, version]));
    const mayStand = (sent: DynamicItem) => {
        const state = stateOf(sent.key);
        // Already marked removed, an absent record was accounted for when it went, unless a person has
        // restored it since and then taken it out.
        const held = latest.has(sent.key);
        if (state.state === "hidden" || (state.state === "gone" && (held || state.byPerson))) return false;
        return (sent.sources ?? []).every(
            // Current text stands without the event behind it, as on the card; a replaced version does not.
            (source) =>
                records.allows(source, held && newest.get(sent.key) === sent) ||
                (isOrigin(source) && richness(state, sent.text) !== -1),
        );
    };
    if (!versions.every(mayStand)) return rebuilt("revoked");

    const selected = new Map(selectedItems(pieces, records).map((item) => [item.key, item]));
    if ([...latest.keys()].some((key) => longTermKeys.has(key) && !selected.has(key))) return rebuilt("promoted");

    const items = [
        ...[...latest.values()].flatMap((held) => heldValue(held, selected.get(held.key), stateOf(held.key)) ?? []),
        ...[...selected.values()].filter(({ key }) => !latest.has(key)),
    ];
    const changes = diffDynamicItems([...latest.values()], items);
    if ((await spentWith(appendDynamicPatch(committed, changes, { patchLead }))) > maximum) return rebuilt("budget");
    return { type: "update", items, rebuildItems: fresh };
}

/**
 * The manifest tags of this send's selection whose every record `section` shows, in the admitted form
 * or a richer one. A rebuild that gave items up to fit leaves their tags out.
 */
export function shownMemoryTags(section: DynamicSection, { pieces, records }: MemoryDynamicSelection): Set<string> {
    const latest = new Map(latestDynamicItems(section).map((item) => [item.key, item.text]));
    const tags = new Set(pieces.map(({ tag }) => tag));
    for (const { tag, item } of pieces) {
        const text = latest.get(item.key);
        if (text === item.text) continue;
        const state = text === undefined ? undefined : records.state(item.key);
        const said = state && text !== undefined ? richness(state, text) : -1;
        if (!state || said === -1 || said < richness(state, item.text)) tags.delete(tag);
    }
    return tags;
}
