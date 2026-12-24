import { remapFactsOnMerge } from "./facts.ts";
import { createHash } from "node:crypto";
import { plainMatchText } from "../../../../../shared/cbs/comments.ts";
import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import type { Message } from "../../../../../shared/database.ts";
import {
    PAGE_SLOT_SCHEMAS,
    allowedEntrySlots,
    isFreeHeadingPageType,
    isPageProseSlot,
    isPageEntrySlot,
    pageEntryKey,
    type MemoryPageEntry,
    type MemoryPageEntryHistorySnapshot,
    MEMORY_CREATABLE_PAGE_TYPES,
    compareHeldCandidatePriority,
    convertLegacyRelationshipsSection,
    relationshipTargetKey,
    type MemoryEvent,
    type MemoryHeldCandidate,
    type MemoryHistoryChangeKind,
    type MemoryHistorySnapshot,
    type MemoryPage,
    type MemoryFact,
    type MemoryPageCandidate,
    type MemoryPageHistoryEntry,
    type MemoryPageType,
    type MemoryReceipt,
    type MemoryRelationship,
    type MemoryRelationshipHistorySnapshot,
    type MemoryRelationshipTarget,
    type MemorySceneDraft,
    type MemorySection,
    type MemorySource,
    type MemoryThread,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type StructuredMemoryHighlightKind,
    type StructuredMemoryHighlightMode,
    type StructuredMemoryPageTool,
    memorySourceText,
    memorySceneFieldLimit,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import type { MemoryChanges } from "../../../data/memoryStore.ts";
import type { EditStamp } from "./edits.ts";

/**
 * What the writer does to a chat's pages, without any I/O: the pages its prompt lists, what becomes of a
 * model's page candidates, and the changes one commit gathers. What the patch call may do to a section
 * is in `patches.ts`.
 *
 * - Names: a name key is a name trimmed and lower-cased. A title and an alias match by whole key against
 *   a create, and at script-aware boundaries in a window's messages for the cast.
 * - Seeds: aliases tie names together, but only code reads them and they never
 *   stand in for a model's confidence. A lore entry matches on its name alone: an entry named "Rivals"
 *   and keyed `Alice,Bob` says nothing about Alice and Bob being one subject.
 * - Aliases on an existing page are the user's: a create that matches a page adds none to it.
 * - The scene page is code's: no candidate reaches it, and the writer updates it through `rewriteScene`. Its sections
 *   are independent facts, so a lock skips one section and not the rest.
 * - A writer may replace a `userCorrected` section, because the lock is the only hard guarantee. A change
 *   that really replaces the text clears the mark, the words being no longer a person's, and is always
 *   highlighted. An identical upsert and a disputed join, which keeps those words, leave the mark. A
 *   corrected entry's page and thread links are the person's as well: an upsert that changes one replaces
 *   the correction even with the same text, and a disputed join keeps the entry's own links.
 * - Highlighting comes from a change's kind and the rule the commit stamps, never from a model's word. It
 *   is a writer's: a person's `edit` and `revert` entries are never highlighted, and neither is an entry
 *   that leaves the text as it was, which gives a person nothing to look at or undo.
 * - A history entry's `before` keeps the section's marks with its content, so a revert gives it back as
 *   it stood. A revert undoes a writer's change newest first and never runs over a later one
 *   (`revertChange`), and what it took back stays on the page's history for the writer's next input.
 * - A person's page tools (`applyPageTool`) reshape pages without any I/O: the route owns the fence, the
 *   revision, and the write. A trashed page keeps everything and only leaves the lists. A merge and a split
 *   leave a `merge` or `split` entry on every heading they touch, with no event, so no older entry of that
 *   heading can be reverted over the arrangement, and mark the page `reshaped`, which a rebuild seeds whole
 *   and a branch does not rewind. A merge remaps live references to the source onto the target in events,
 *   threads, and live pages in the same change set; pages already in the trash keep their links to the
 *   source. A split leaves events on the old page, since nothing says which half they meant.
 * - A person's create uses the requested page type, defaulting to `note`. Its naming and one user-corrected
 *   section survive a rebuild. It has no evidence, and its whole-page `create` entry has no event and is not highlighted.
 *   Its title must be distinct from the names of all other live pages of the same type.
 */

/** A writer warning as retained by the receipt. */
export type Warning = MemoryReceipt["warnings"][number];

/** One section, entry or relationship on the writer receipt. */
type ReceiptSection = MemoryReceipt["pages"][number]["sections"][number];

/** Lore aliases for a new page whose title matches this name key. */
export type AliasSeed = { name: string; aliases: string[] };

/** A page as the analysis prompt lists it. */
export type CastRow = Pick<MemoryPage, "id" | "type" | "title" | "aliases"> & {
    /** Fallback for a state outside the bounded section and entry lists. */
    lastState?: string;
    sections: { heading: string; summary: string; lastState?: true }[];
    relationships?: { target: string; standing: string }[];
    entries?: { slot: string; label: string; text: string; lastState?: true }[];
    /** Labels of non-empty unsuppressed entries omitted past the full-text `entries` cap, grouped by slot. */
    moreEntries?: Record<string, string[]>;
};

/** What becomes of a recording's candidates against the records as they stand now. */
export type PagePlan = {
    /** The pages the candidates accepted, each once, in candidate order, with the candidate that named it first. */
    targets: { page: MemoryPage; candidate: MemoryPageCandidate }[];
    /** The pages this recording makes, none with sections or history yet. */
    created: MemoryPage[];
    refused: MemoryReceipt["refused"];
    /** Alias overlaps leave both pages intact for the person's merge tool. */
    warnings?: Warning[];
    /** A page id by the name key of a create or a new page, for references that name it by title. */
    names: ReadonlyMap<string, string>;
};

/** How a commit highlights the changes it writes. */
export type HighlightRule = {
    mode: StructuredMemoryHighlightMode;
    /** What the `important` mode lists. */
    kinds: readonly StructuredMemoryHighlightKind[];
    /** The grade from which a listed `change` counts. */
    changeGrade: number;
};

/** A commit's default evidence, with per-page evidence for patches and compactions. */
export type PageStamp = {
    eventId: string;
    sources: readonly MemorySource[];
    /** Defaults to the one `eventId`. */
    provenance?: readonly string[];
    /** Events that named each page, oldest first; the newest supplies `eventId`, the highest `grade`. */
    byPage?: ReadonlyMap<string, Pick<PageStamp, "eventId" | "sources" | "provenance" | "grade">>;
    /** `Date.now()` of the commit. */
    at: number;
    newId(): string;
    /** Without one, only a change that replaces a person's correction is highlighted. */
    highlight?: HighlightRule;
    /** The grade of the event the commit writes. */
    grade?: number;
};

/** What one commit does to one page. */
type PageChange = {
    page: MemoryPage;
    created: boolean;
    /** Whether this commit highlighted the page's create entry. */
    highlighted?: boolean;
    sections: ReceiptSection[];
    /** Prose bodies changed by this attempt, in patch order. Only compaction reads this. */
    changedHeadings?: Set<string>;
};

/** All of a commit's page changes by page id, because the store refuses an id written twice in a change set. */
export type PageChanges = Map<string, PageChange>;

/** Why a revert does not fit the page: the entry is gone, it is no writer's change, or a later one stands on it. */
export class MemoryRevertRefusal extends Error {
    readonly reason: "gone" | "invalid" | "superseded";

    constructor(reason: MemoryRevertRefusal["reason"], message: string) {
        super(message);
        this.reason = reason;
    }
}

/** A `revert` entry, which always names its section. */
type RevertEntry = MemoryPageHistoryEntry & { heading: string };

/** The scene page's fixed sections, each also a field of `MemorySceneDraft`. */
export const SCENE_SECTIONS = PAGE_SLOT_SCHEMAS.scene.prose;

/** The most a prompt lists of what a person took back: per page on a patch row, and in all for the scene. */
export const PROMPT_TAKEN_BACK = 3;

/** The marks a history entry keeps with a section's content. */
const SNAPSHOT_MARKS = ["userCorrected", "disputed", "unsupported", "pinned", "suppressed"] as const;

const SCENE_TITLE = "Scene";

/** The line that opens the second value of a disputed join (`upsertOver` in `patches.ts`). */
export const DISPUTED_LINE = "[disputed]";

/** Whether `body` still holds a disputed join: a line that starts with `DISPUTED_LINE`. */
export function holdsDisputedLine(body: string): boolean {
    return body.split("\n").some((line) => line.trimStart().startsWith(DISPUTED_LINE));
}

/**
 * The standing value of a disputed join: the text before its first `DISPUTED_LINE`, so a new challenger
 * replaces the old one instead of stacking a third value. A body with no such line, or nothing before it,
 * is its own standing value.
 */
export function disputedStanding(body: string): string {
    const lines = body.split("\n");
    const first = lines.findIndex((line) => line.trimStart().startsWith(DISPUTED_LINE));
    const standing = first === -1 ? "" : lines.slice(0, first).join("\n").trimEnd();
    return standing === "" ? body : standing;
}

/** A stored field as text: stored lore and characters hold anything, and what is no string counts as absent. */
export const storedText = (value: unknown) => (typeof value === "string" ? value : "");

/** A name as it is compared. */
export function nameKey(name: string): string {
    return name.trim().toLowerCase();
}

/** The name keys of `page`. */
function pageNames({ title, aliases }: Pick<MemoryPage, "title" | "aliases">): string[] {
    const storedAliases = Array.isArray(aliases) ? aliases.filter((alias) => typeof alias === "string") : [];
    return [title, ...storedAliases].map(nameKey).filter((key) => key !== "");
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const CJK_CHAR = /[\p{sc=Hangul}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}]/u;
/** Whether `char` continues a word of a script that separates words with spaces. */
const joinsWord = (char: string | undefined) => char !== undefined && WORD_CHAR.test(char) && !CJK_CHAR.test(char);

/**
 * Whether `text` names `key`, both lowercased and whitespace-collapsed: as a substring, but not inside a
 * longer word of a space-separated script ("eve" in "even"), while a particle after a Hangul, Kana, or
 * Han name still matches.
 */
export function namesKey(text: string, key: string): boolean {
    return nextNamed(text, key, 0) !== -1;
}

/** Where `text` first names `key` from `from` on, or -1. */
function nextNamed(text: string, key: string, from: number): number {
    for (let at = text.indexOf(key, from); at !== -1; at = text.indexOf(key, at + 1)) {
        if (!joinsWord(text[at - 1]) && !joinsWord(text[at + key.length])) {
            return at;
        }
    }
    return -1;
}

/** Every place where `text` names `key`, which is not blank (`namesKey`). */
export function namedPlaces(text: string, key: string): number[] {
    const places: number[] = [];
    for (let at = nextNamed(text, key, 0); at !== -1; at = nextNamed(text, key, at + 1)) {
        places.push(at);
    }
    return places;
}

function normalizeMentionText(text: string): string {
    return plainMatchText(text).replace(/\s+/g, " ").trim();
}

/** A repeated page-name search can share the normalized text while exact id searches keep the original. */
export function prepareMentionText(text: string) {
    let normalized: string | undefined;
    return {
        text,
        get normalized() {
            return (normalized ??= normalizeMentionText(text));
        },
    };
}

/**
 * Whether a title or alias occurs at script-aware boundaries after removing even multiline CBS comments.
 * Whitespace is collapsed and multi-word names can also appear without spaces.
 */
export function pageNamedInTexts(
    { title, aliases }: Pick<MemoryPage, "title" | "aliases">,
    texts: readonly (string | ReturnType<typeof prepareMentionText>)[],
): boolean {
    const storedAliases = Array.isArray(aliases) ? aliases : [];
    const names = [title, ...storedAliases].flatMap((name) => {
        const key = storedText(name).toLocaleLowerCase().replace(/\s+/g, " ").trim();
        if (key === "") return [];
        return key.includes(" ") ? [key, key.replace(/ /g, "")] : [key];
    });
    if (names.length === 0) return false;
    return texts.some((text) => {
        const normalized = typeof text === "string" ? normalizeMentionText(text) : text.normalized;
        return names.some((key) => namesKey(normalized, key));
    });
}

/** Whether `page` goes by one of `names`. */
function namedBy(page: PageNames, names: ReadonlySet<string>): boolean {
    return pageNames(page).some((key) => names.has(key));
}

/**
 * A lore entry matches on its comment alone and supplies comma-separated aliases. Skip malformed
 * entries, including legacy arrays, and ignore regex and folder keys.
 */
export function aliasSeeds(lore: readonly unknown[]): AliasSeed[] {
    const seeds: AliasSeed[] = [];
    for (const { comment, key, useRegex, mode } of lore.filter(isPlainObject)) {
        const name = nameKey(storedText(comment));
        if (name !== "" && !useRegex && mode !== "folder") {
            seeds.push({ name, aliases: storedText(key).split(",") });
        }
    }
    return seeds;
}

function castRow(page: MemoryPage, titles: ReadonlyMap<string, string>): CastRow {
    const { id, type, title, aliases, sections } = page;
    const relationships = PAGE_SLOT_SCHEMAS[type].hasRelationships
        ? (page.relationships ?? [])
              .filter((rel) => !rel.suppressed && rel.standing.trim() !== "")
              .toSorted((a, b) => b.updatedAt - a.updatedAt)
              .slice(0, 8)
              .map((rel) => ({
                  target: clampText(relationshipTargetLabel(rel.target, titles), LIMITS.labelChars),
                  standing: clampText(rel.standing, LIMITS.promptSectionSummaryChars),
              }))
        : [];
    const prose = sections.filter((section) => standsAsSection(page, section));
    const ordered = (page.entries ?? [])
        .filter((entry) => !entry.suppressed)
        .sort((a, b) => Number(b.slot === "condition") - Number(a.slot === "condition") || b.updatedAt - a.updatedAt);
    // Mark the current state, newest prose or highest-priority entry in place, preserving its longer excerpt.
    const stateSection =
        prose.find(({ heading }) => heading === "currentState") ??
        prose.toSorted((a, b) => b.updatedAt - a.updatedAt).at(0);
    const stateEntry = stateSection ? undefined : ordered.at(0);
    const shown = prose.slice(0, LIMITS.sectionsPerPage);
    const allowedSlots = allowedEntrySlots(type);
    const nonEmptyEntries = allowedSlots.length
        ? ordered.filter((entry) => allowedSlots.includes(entry.slot) && entry.text.trim() !== "")
        : [];
    const listed = nonEmptyEntries.slice(0, 12);
    const extraEntries = nonEmptyEntries.slice(12, LIMITS.entriesPerPage);
    const moreEntries: Record<string, string[]> = {};
    for (const slot of allowedSlots) {
        const labels = extraEntries
            .filter((entry) => entry.slot === slot)
            .map((entry) => clampText(entry.label, LIMITS.labelChars));
        if (labels.length > 0) moreEntries[slot] = labels;
    }
    const omitted =
        stateSection && !shown.includes(stateSection)
            ? stateSection.body
            : stateEntry && !listed.includes(stateEntry)
              ? stateEntry.text
              : undefined;
    const entries = listed.map((entry) => ({
        slot: entry.slot,
        label: clampText(entry.label, LIMITS.labelChars),
        text: clampText(
            entry.text,
            entry === stateEntry ? LIMITS.promptPageStateChars : LIMITS.promptSectionSummaryChars,
        ),
        ...(entry === stateEntry ? { lastState: true as const } : {}),
    }));
    return {
        id,
        type,
        title: clampText(title, LIMITS.labelChars),
        aliases: aliases.slice(0, LIMITS.aliasesPerPage).map((alias) => clampText(alias, LIMITS.labelChars)),
        ...(omitted ? { lastState: clampText(omitted, LIMITS.promptPageStateChars) } : {}),
        ...(relationships.length ? { relationships } : {}),
        ...(type === "character" || entries.length > 0 ? { entries } : {}),
        ...(Object.keys(moreEntries).length > 0 ? { moreEntries } : {}),
        sections: shown.map((section) => ({
            heading: clampText(section.heading, LIMITS.labelChars),
            summary: clampText(
                section.body,
                type === "character" && section.heading === "identity"
                    ? LIMITS.promptIdentitySummaryChars
                    : section === stateSection
                      ? LIMITS.promptPageStateChars
                      : LIMITS.promptSectionSummaryChars,
            ),
            ...(section === stateSection ? { lastState: true as const } : {}),
        })),
    };
}

/**
 * The pages a recording's prompt lists, at most `promptPages`, in this order: `always` pages, the scene's
 * participants and linked location, then pages named in `messages` at script-aware boundaries (`pageNamedInTexts`). The
 * scene page itself is left out: it has its own slot. Each row holds id, type, title, aliases, last
 * state and section summaries; row count and text sizes are capped, so prompt cost stays bounded. A
 * character's `identity` gets the longer `promptIdentitySummaryChars`, so a stale lasting fact past
 * the usual clamp can still be nominated for change.
 */
export function castSlice(pages: readonly MemoryPage[], messages: readonly Pick<Message, "data">[]): CastRow[] {
    const scene = pages.find(({ type }) => type === "scene");
    const listed = pages.filter((page) => page !== scene);
    const texts = messages.map(({ data }) => prepareMentionText(memorySourceText(data)));
    const present = new Set([...(scene?.participants ?? []), ...(scene?.placePageId ? [scene.placePageId] : [])]);
    const titles = new Map(listed.map(({ id, title }) => [id, title]));
    const picked = new Set([
        ...listed.filter(({ contextMode }) => contextMode === "always"),
        ...listed.filter(({ id }) => present.has(id)),
        ...listed.filter((page) => pageNamedInTexts(page, texts)),
    ]);
    return [...picked].slice(0, LIMITS.promptPages).map((page) => castRow(page, titles));
}

/** A page with nothing on it. `aliases` lose blanks, repeats, and the title itself, and stop at the cap. */
function boundedAliases(title: string, aliases: readonly string[]): string[] {
    const kept = new Map<string, string>();
    for (const alias of aliases) {
        const name = clampText(alias.trim(), LIMITS.labelChars);
        const key = nameKey(name);
        if (key !== "" && key !== nameKey(title) && !kept.has(key)) {
            kept.set(key, name);
        }
    }
    return [...kept.values()].slice(0, LIMITS.aliasesPerPage);
}

function newPage(id: string, type: MemoryPageType, title: string, aliases: readonly string[]): MemoryPage {
    return {
        id,
        type,
        title,
        aliases: boundedAliases(title, aliases),
        contextMode: "auto",
        sections: [],
        links: [],
        history: [],
    };
}

/** The chat's one scene page before anything is written to it. */
export function newScenePage(id: string): MemoryPage {
    return { ...newPage(id, "scene", SCENE_TITLE, []), contextMode: "always", participants: [] };
}

/**
 * What becomes of `candidates` against `pages`, the chat's whole pages as they stand now. A commit runs
 * this again on every attempt, and `newPageId` keeps a new page's id across them.
 *
 * - A `targetId` that exists is a target at any confidence, since only a new page needs one. A missing
 *   one is refused `unknownPage`.
 * - The scene page, and a create of that type, are refused `sceneOwned`.
 * - A create matches by title key against titles and aliases of existing pages of its type.
 *   A match makes it a target of that page at any confidence, and two
 *   creates of one name are one page. A page already created in this plan also matches by title key
 *   regardless of type. Matching an existing page adds no aliases: those are the person's tools.
 * - A create below `createConfidence` can promote a held candidate that has enough mentions. Otherwise an
 *   unmatched create is refused `lowConfidence` for the receipt and the holdbox. Strong creates go first.
 * - A new page starts `contextMode: "auto"` with no sections. Its identity and references survive even
 *   when `server/src/prompt/memory/structured/patches.ts` gives it no text.
 * - `repeated`: a repeat makes nothing, so every candidate is refused `repeatedEvent`, though a name that
 *   finds an existing page still reads as that page.
 */
export function planPages(arg: {
    pages: readonly MemoryPage[];
    candidates: readonly MemoryPageCandidate[];
    createConfidence?: number;
    heldCandidates?: readonly MemoryHeldCandidate[];
    heldAutoPromote?: number;
    seeds: readonly AliasSeed[];
    repeated: boolean;
    newPageId(key: string): string;
}): PagePlan {
    const {
        pages,
        candidates,
        seeds,
        newPageId,
        createConfidence = LIMITS.createConfidence,
        heldCandidates = [],
        heldAutoPromote = 0,
    } = arg;
    const created: MemoryPage[] = [];
    const warnings: Warning[] = [];
    const names = new Map<string, string>();
    const find = (type: MemoryPageType, title: string) => {
        const key = nameKey(title);
        const matches = (page: MemoryPage) => page.type === type && pageNames(page).includes(key);
        return pages.find(matches) ?? created.find((page) => nameKey(page.title) === key || matches(page));
    };
    if (arg.repeated) {
        for (const { create } of candidates) {
            const page = create && find(create.type, create.title);
            if (page) {
                names.set(nameKey(create.title), page.id);
            }
        }
        const refused = candidates.map((candidate) => ({ candidate, refusal: "repeatedEvent" }));
        return { targets: [], created, refused, names };
    }
    const make = (type: MemoryPageType, title: string, aliases: readonly string[]) => {
        const key = nameKey(title);
        const seeded = seeds.flatMap((seed) => (seed.name === key ? seed.aliases : []));
        const page = newPage(newPageId(key), type, title, [...aliases, ...seeded]);
        // Supplied aliases can suggest a duplicate; lore keywords alone do not identify a subject.
        const aliasNames = new Set(aliases.map(nameKey));
        for (const existing of [...pages, ...created]) {
            if (existing.type === type && namedBy(existing, aliasNames)) {
                warnings.push({ kind: "aliasCollision", pageId: page.id, detail: `${page.title} ↔ ${existing.title}` });
            }
        }
        created.push(page);
        names.set(key, page.id);
        return page;
    };

    for (const { create, confidence } of candidates) {
        if (create && create.type !== "scene" && confidence >= createConfidence && !find(create.type, create.title)) {
            make(create.type, create.title, create.aliases);
        }
    }
    if (heldAutoPromote >= 2) {
        const eligible = heldCandidates.filter((entry) => !entry.dismissed && entry.mentions + 1 >= heldAutoPromote);
        for (const { create, confidence } of candidates) {
            if (
                !create ||
                create.type === "scene" ||
                confidence >= createConfidence ||
                find(create.type, create.title)
            ) {
                continue;
            }
            const matchesCreate = pageNameMatcher(create);
            const held = eligible.find(matchesCreate);
            if (!held) continue;
            const matchesHeld = pageNameMatcher(held);
            if ([...pages, ...created].some((page) => matchesHeld(page) || matchesCreate(page))) continue;
            make(create.type, create.title, [held.title, ...held.aliases, ...create.aliases]);
        }
    }

    const targets = new Map<string, PagePlan["targets"][number]>();
    const refused: MemoryReceipt["refused"] = [];
    for (const candidate of candidates) {
        const { create, targetId } = candidate;
        const page = create ? find(create.type, create.title) : pages.find(({ id }) => id === targetId);
        if (create?.type === "scene" || page?.type === "scene") {
            refused.push({ candidate, refusal: "sceneOwned" });
        } else if (!page) {
            refused.push({ candidate, refusal: create ? "lowConfidence" : "unknownPage" });
        } else {
            if (!targets.has(page.id)) {
                targets.set(page.id, { page, candidate });
            }
            if (create) {
                names.set(nameKey(create.title), page.id);
            }
        }
    }
    return {
        targets: [...targets.values()],
        created,
        refused,
        ...(warnings.length > 0 ? { warnings } : {}),
        names,
    };
}

type PageNames = Pick<MemoryPage, "type" | "title" | "aliases">;

/** Expand a candidate's names once, and only when there is a record of its type to compare. */
function pageNameMatcher(candidate: PageNames) {
    let names: Set<string> | undefined;
    return (page: PageNames) => {
        if (page.type !== candidate.type) return false;
        names ??= new Set(pageNames(candidate));
        return namedBy(page, names);
    };
}

/** Whether two records of the same type share a title or alias. */
export function samePageNames(a: PageNames, b: PageNames): boolean {
    return pageNameMatcher(b)(a);
}

/** Drops held entries represented by a live page, keeping the original list if no entry matched. */
export function pruneHeldCandidates(
    current: MemoryHeldCandidate[],
    pages: readonly MemoryPage[],
): MemoryHeldCandidate[] {
    const kept = current.filter((entry) => {
        const matches = pageNameMatcher(entry);
        return !pages.some((page) => !trashed(page) && matches(page));
    });
    return kept.length === current.length ? current : kept;
}

/** Collects low-confidence creates and removes entries already represented by a page. */
export function updateHeldCandidates({
    current,
    pages,
    created,
    refused,
    eventId,
    at,
    newId,
}: {
    current: MemoryHeldCandidate[];
    pages: readonly MemoryPage[];
    created: readonly MemoryPage[];
    refused: readonly MemoryReceipt["refused"][number][];
    eventId: string;
    at: number;
    newId(): string;
}): MemoryHeldCandidate[] {
    const live = [...pages.filter((page) => !trashed(page)), ...created];
    const kept = pruneHeldCandidates(current, live);
    const next = [...kept];
    let changed = false;
    for (const {
        candidate: { create, confidence, reason },
        refusal,
    } of refused) {
        if (refusal !== "lowConfidence" || !create || !create.title.trim()) continue;
        const type = MEMORY_CREATABLE_PAGE_TYPES.find((type) => type === create.type);
        const matches = pageNameMatcher(create);
        if (!type || live.some(matches)) continue;
        const index = next.findIndex(matches);
        const previous = next[index];
        const latest = { lastConfidence: confidence, lastEventId: eventId, lastAt: at };
        if (previous) {
            next[index] = {
                ...previous,
                ...latest,
                aliases: boundedAliases(previous.title, [...previous.aliases, create.title, ...create.aliases]),
                reason: reason.trim() || previous.reason,
                bestConfidence: Math.max(previous.bestConfidence, confidence),
                mentions: Math.min(Number.MAX_SAFE_INTEGER, previous.mentions + 1),
            };
        } else {
            next.push({
                id: newId(),
                type,
                title: create.title,
                aliases: boundedAliases(create.title, create.aliases),
                reason: reason.trim(),
                bestConfidence: confidence,
                mentions: 1,
                firstAt: at,
                ...latest,
            });
        }
        changed = true;
    }
    if (next.length > LIMITS.heldCandidates) {
        const retained = next.sort(compareHeldCandidatePriority).slice(0, LIMITS.heldCandidates);
        if (retained.length === current.length && retained.every((entry, index) => entry === current[index])) {
            return current;
        }
        return retained;
    }
    return changed ? next : kept;
}

/**
 * `plan` without its targets among `frozen`, each named by a warning. Creates stand, and a name that finds a
 * frozen page still reads as that page, so references keep working.
 */
export function withoutFrozenTargets(
    plan: PagePlan,
    frozen: ReadonlySet<string>,
): { plan: PagePlan; warnings: Warning[] } {
    const dropped = plan.targets.filter(({ page }) => frozen.has(page.id));
    return {
        plan: { ...plan, targets: plan.targets.filter(({ page }) => !frozen.has(page.id)) },
        warnings: dropped.map(({ page }) => ({ kind: "frozenPage", pageId: page.id, detail: page.title })),
    };
}

/** The sections of `page` that can show: a suppressed one never does, and a blank one has nothing to. */
export const shownSections = ({ sections }: Pick<MemoryPage, "sections">) =>
    sections.filter(({ suppressed, body }) => !suppressed && body.trim() !== "");

export const shownEntries = (page: MemoryPage) =>
    (page.entries ?? []).filter(
        (entry) => isPageEntrySlot(page.type, entry.slot) && !entry.suppressed && entry.text.trim() !== "",
    );

export const shownRelationships = ({ relationships }: Pick<MemoryPage, "relationships">) =>
    (relationships ?? []).filter(({ suppressed, standing }) => !suppressed && standing.trim() !== "");

/**
 * Whether `section` still speaks for `page`. List slots were sections before they held entries, and typed
 * pages once took any heading: such a section stands until its slot has an entry.
 */
export function standsAsSection(page: MemoryPage, section: MemorySection): boolean {
    const { heading, locked, pinned, userCorrected } = section;
    if (isFreeHeadingPageType(page.type) || page.type === "scene") return true;
    if (heading === "relationships" && PAGE_SLOT_SCHEMAS[page.type].hasRelationships)
        return page.relationships === undefined;
    // The old rules' name for `currentState`: newer text there leaves it out of date, unless a person kept it.
    if (heading.toLowerCase() === "current state" && !locked && !pinned && !userCorrected)
        return !page.sections.some(({ heading, body }) => heading === "currentState" && body.trim() !== "");
    return !page.entries?.some(({ slot }) => slot === heading);
}

/** Whether `section` is one the page's type has no place for any more: a list from before entries, or another heading. */
export const isOldSection = ({ type }: Pick<MemoryPage, "type">, { heading }: MemorySection): boolean =>
    !isFreeHeadingPageType(type) &&
    type !== "scene" &&
    !isPageProseSlot(type, heading) &&
    !(heading === "relationships" && PAGE_SLOT_SCHEMAS[type].hasRelationships);

export const proseSections = (page: MemoryPage): MemorySection[] =>
    shownSections(page).filter((section) => standsAsSection(page, section));

/** Current lines, blanks included, without whole "(was: ...)" records that may span several lines. */
export function currentSectionLines(body: string): string[] {
    const lines = body.split("\n");
    const current: string[] = [];
    for (let index = 0; index < lines.length; index++) {
        if (!/^\s*\(was:/.test(lines[index])) {
            current.push(lines[index]);
            continue;
        }
        let depth = 0;
        let closed = false;
        let end = index;
        for (; end < lines.length; end++) {
            for (const char of lines[end]) {
                if (char === "(") depth++;
                if (char === ")" && --depth === 0) {
                    closed = true;
                    break;
                }
            }
            if (closed) break;
        }
        // An unbalanced record can still be the appended tail; otherwise only its opening line goes.
        index = closed ? end : body.trimEnd().endsWith(")") ? lines.length : index;
    }
    return current;
}

/** The first colon that names a line's item: not the one of a time. */
const NAMING_COLON = /(?<!\d)[:：]|[:：](?!\d)/;

/** The label of an old line that names no item: its beginning. */
export const lineLabel = (line: string): string => clampText(line, 48).trim();

/**
 * `entries` with the lines of `sections` added, old list sections of the same page: each line is an entry
 * with the section's evidence and marks. A line that names its item (`- <name>: <value>`) gives the label,
 * any other its beginning, and lines of one label share an entry. One whose label is taken is left out:
 * the entry there is newer, and the caller's history keeps the section.
 */
export function withSectionLines(
    entries: readonly MemoryPageEntry[],
    sections: readonly MemorySection[],
    newId: () => string,
): MemoryPageEntry[] {
    const taken = new Set(entries.map(({ slot, label }) => pageEntryKey(slot, label)));
    const added = new Map<string, MemoryPageEntry>();
    for (const { heading: slot, body, ...kept } of sections) {
        for (const line of currentSectionLines(body)) {
            const disputed = line.trimStart().startsWith(DISPUTED_LINE) ? `${DISPUTED_LINE} ` : "";
            const item = line
                .trim()
                .slice(disputed.trim().length)
                .trim()
                .replace(/^[-*•]\s+/, "");
            if (item === "") continue;
            const colon = item.search(NAMING_COLON);
            const name = item.slice(0, Math.max(0, colon)).trim();
            const value = item.slice(colon + 1).trim();
            const named = name !== "" && name.length <= LIMITS.labelChars && value !== "";
            const label = named ? name : lineLabel(item);
            const text = `${disputed}${named ? value : item}`;
            const key = pageEntryKey(slot, label);
            const same = added.get(key);
            if (same) {
                if (!same.text.split("\n").includes(text)) same.text += `\n${text}`;
            } else if (!taken.has(key)) {
                added.set(key, { ...structuredClone(kept), id: newId(), slot, label, text });
            }
        }
    }
    return [...entries, ...added.values()];
}

/** The text embedded for a section: retrieval must embed exactly this, or the vector warmed here goes unused. */
export function sectionVectorText(
    { title }: Pick<MemoryPage, "title">,
    { heading, body }: Pick<MemorySection, "heading" | "body">,
): string {
    return `${title}: ${heading}\n${body}`.trim();
}

export function relationshipTargetLabel(
    target: MemoryRelationship["target"],
    titles: ReadonlyMap<string, string>,
): string {
    return target.kind === "page" ? (titles.get(target.pageId) ?? target.fallbackName ?? target.pageId) : target.name;
}

export function relationshipVectorText(
    { title }: Pick<MemoryPage, "title">,
    relationship: Pick<MemoryRelationship, "target" | "standing">,
    titles: ReadonlyMap<string, string>,
): string {
    return `${title}: relationships - ${relationshipTargetLabel(relationship.target, titles)}: ${relationship.standing}`.trim();
}

/** The hash a compaction preview checks when applied. */
export function bodyHash(body: string): string {
    return createHash("sha256").update(body, "utf8").digest("hex");
}

/** A warning about one section of `page`; the receipt's reader keeps only `kind` and `detail`. */
export function sectionWarning(kind: string, page: Pick<MemoryPage, "id" | "title">, heading: string): Warning {
    return { kind, pageId: page.id, heading, detail: `${page.title}: ${heading}` };
}

export function relationshipWarning(
    kind: string,
    page: Pick<MemoryPage, "id" | "title">,
    targetLabel?: string,
): Warning {
    return targetLabel?.trim()
        ? {
              kind,
              pageId: page.id,
              heading: "relationships",
              detail: `${page.title}: relationships (${targetLabel.trim()})`,
          }
        : sectionWarning(kind, page, "relationships");
}

/** `before` and `added`, each key once at its newest place, keeping the newest `sectionEvidence`. */
function newestEvidence<T>(before: readonly T[], added: readonly T[], key: (item: T) => string): T[] {
    const kept = new Map<string, T>();
    for (const item of [...before, ...added]) {
        kept.delete(key(item));
        kept.set(key(item), item);
    }
    return [...kept.values()].slice(-LIMITS.sectionEvidence);
}

/** What a history entry keeps of `section`. */
export function sectionSnapshot(section: MemorySection): MemoryHistorySnapshot {
    const { body, provenance, sources } = section;
    const marks = SNAPSHOT_MARKS.filter((mark) => section[mark]).map((mark) => [mark, true]);
    return { body, provenance, sources, ...Object.fromEntries(marks) };
}

/** Distinguishes relationship history from a legacy section with the same heading. */
export function historyTargetKey(
    entry: Pick<MemoryPageHistoryEntry, "heading" | "relationshipId" | "entryId">,
): string | null {
    return entry.entryId !== undefined
        ? `entry:${entry.entryId}`
        : entry.relationshipId !== undefined
          ? `rel:${entry.relationshipId}`
          : entry.heading;
}

/** Keeps each target's recent changes and reshape blockers before filling with the newest remaining entries. */
export function prunePageHistory(
    history: readonly MemoryPageHistoryEntry[],
    max: number = LIMITS.pageHistoryEntries,
    minPerTarget: number = LIMITS.pageHistoryMinPerTarget,
): MemoryPageHistoryEntry[] {
    if (history.length <= max) return [...history];
    if (max <= 0) return [];
    const protectedIndices = new Set<number>();
    const counts = new Map<string, number>();
    const blockers = new Set<string>();
    for (let index = history.length - 1; index >= 0; index--) {
        const entry = history[index];
        const key = historyTargetKey(entry);
        if (key === null) continue;
        const count = counts.get(key) ?? 0;
        if (count < minPerTarget) protectedIndices.add(index);
        counts.set(key, count + 1);
        if ((entry.kind === "merge" || entry.kind === "split") && !blockers.has(key)) {
            protectedIndices.add(index);
            blockers.add(key);
        }
    }
    // Creation identifies the page's origin, but target history takes priority when space is tight.
    for (let index = history.length - 1; index >= 0 && protectedIndices.size < max; index--) {
        const entry = history[index];
        if (
            entry.kind === "create" &&
            entry.heading === null &&
            entry.relationshipId === undefined &&
            entry.entryId === undefined
        ) {
            protectedIndices.add(index);
        }
    }
    for (let index = history.length - 1; index >= 0 && protectedIndices.size < max; index--) {
        protectedIndices.add(index);
    }
    // A merge or split can survive its immediate successor. Keep that successor's previous text for the
    // diff without changing the snapshots used by reverts. A later prune must preserve the first gap.
    const kept: MemoryPageHistoryEntry[] = [];
    const previous = new Map<string, number>();
    for (const [index, entry] of history.entries()) {
        const key = historyTargetKey(entry);
        if (protectedIndices.has(index)) {
            if (key !== null) previous.set(key, kept.length);
            kept.push(entry);
            continue;
        }
        const prior = key === null ? undefined : previous.get(key);
        if (prior === undefined || kept[prior].afterText !== undefined) continue;
        const afterText = entry.entryBefore?.text ?? entry.relationshipBefore?.standing ?? entry.before?.body ?? null;
        kept[prior] = { ...kept[prior], afterText };
    }
    return kept.slice(-max);
}

export function relationshipSnapshot(rel: MemoryRelationship): MemoryRelationshipHistorySnapshot {
    const { target, standing, provenance, sources } = rel;
    const marks = SNAPSHOT_MARKS.filter((mark) => rel[mark]).map((mark) => [mark, true]);
    return { target, standing, provenance, sources, ...Object.fromEntries(marks) };
}

export function entrySnapshot(entry: MemoryPageEntry): MemoryPageEntryHistorySnapshot {
    const { slot, label, text, targetPageId, targetThreadId, provenance, sources } = entry;
    const marks = SNAPSHOT_MARKS.filter((mark) => entry[mark]).map((mark) => [mark, true]);
    return {
        slot,
        label,
        text,
        ...(targetPageId ? { targetPageId } : {}),
        ...(targetThreadId ? { targetThreadId } : {}),
        provenance,
        sources,
        ...Object.fromEntries(marks),
    };
}

export function entryVectorText(
    { title }: Pick<MemoryPage, "title">,
    entry: Pick<MemoryPageEntry, "slot" | "label" | "text" | "targetPageId">,
    titles: ReadonlyMap<string, string>,
): string {
    const targetTitle = entry.targetPageId ? titles.get(entry.targetPageId) : undefined;
    return `${title}: ${entry.slot} - ${entry.label}${targetTitle ? ` (${targetTitle})` : ""}: ${entry.text}`.trim();
}

export function entryWarning(
    kind: string,
    page: Pick<MemoryPage, "id" | "title">,
    slot: string,
    label?: string,
): Warning {
    return { kind, pageId: page.id, heading: slot, detail: `${page.title}: ${slot}${label ? ` (${label})` : ""}` };
}

/**
 * Whether `stamp`'s rule highlights a change of `kind` on `page`. Under `important` a listed kind is, and
 * a `change` only from the rule's grade, the higher of the event's and the page's, an absent one counting
 * as none.
 */
function ruleHighlights({ highlight, grade }: PageStamp, kind: MemoryHistoryChangeKind, page: MemoryPage): boolean {
    if (highlight?.mode !== "important") {
        return highlight?.mode === "all";
    }
    const kinds: readonly string[] = highlight.kinds;
    return (
        kinds.includes(kind) && (kind !== "change" || Math.max(grade ?? -1, page.grade ?? -1) >= highlight.changeGrade)
    );
}

/** A writer's history entry. */
function historyEntry(
    stamp: PageStamp,
    edit: { heading: string | null; before: MemoryHistorySnapshot | null; kind: MemoryHistoryChangeKind },
    highlighted: boolean,
): MemoryPageHistoryEntry {
    const { heading, before, kind } = edit;
    return { id: stamp.newId(), heading, before, kind, highlighted, eventId: stamp.eventId, at: stamp.at };
}

/** Records `page` as what the commit leaves of it, adding the receipt's lines for it. */
function putPage(changes: PageChanges, page: MemoryPage, sections: readonly ReceiptSection[] = []) {
    const previous = changes.get(page.id);
    const change: PageChange = {
        ...previous,
        page,
        created: previous?.created ?? false,
        sections: [...(previous?.sections ?? []), ...sections],
    };
    changes.set(page.id, change);
    return change;
}

/** Records `page` as new, with its one `create` entry, and answers it as written. */
export function addPage(changes: PageChanges, page: MemoryPage, stamp: PageStamp): MemoryPage {
    const edit = { heading: null, before: null, kind: "create" } as const;
    const highlighted = ruleHighlights(stamp, "create", page);
    const added = { ...page, history: [historyEntry(stamp, edit, highlighted)] };
    changes.set(page.id, { page: added, created: true, highlighted, sections: [] });
    return added;
}

/**
 * Sets `heading` of `page`, which must be the commit's latest version of it, to `body`, or removes it on
 * null. The section gains the stamp's events and sources as evidence and loses `unsupported`, and `disputed`
 * unless the edit sets it or the text still holds the join (`holdsDisputedLine`): a dispute is settled
 * by a body with one value, or by a person; `locked`, `pinned`, and `suppressed` stay. `userCorrected` goes when another
 * text or a delete replaces a person's words, which highlights the entry whatever the rule says, and
 * stays on an identical upsert and on a disputed join, whose text keeps them. An identical upsert is
 * never highlighted, though it keeps its entry and its receipt row. The history keeps what was replaced,
 * marks included, with one entry, bounded by `pageHistoryEntries`. A body that replaces the old text,
 * a `(was: ...)` line included, starts its evidence afresh with the stamp: the older events
 * no longer answer for it, and the history entry keeps their evidence with the text it replaced. An
 * identical upsert, a disputed join, and a compaction keep the old text, so they add to its evidence,
 * which keeps the newest `sectionEvidence` ids and sources. Under `all` every changed writer entry
 * highlights; `important` needs a listed kind, and `change` also needs the higher of the event's and
 * page's grade to reach `highlightChangeGrade`. No writer page-history entry has kind `retract`.
 */
export function changeSection(
    changes: PageChanges,
    page: MemoryPage,
    edit: { heading: string; body: string | null; kind: MemoryHistoryChangeKind; disputed?: boolean },
    stamp: PageStamp,
): void {
    const evidence = page.type === "scene" ? undefined : stamp.byPage?.get(page.id);
    if (evidence) stamp = { ...stamp, ...evidence };
    const { heading, body, kind, disputed } = edit;
    const before = page.sections.find((section) => section.heading === heading);
    const sameText = body === before?.body;
    const replacesCorrection = !!before?.userCorrected && !disputed && !sameText;
    const entry = historyEntry(
        stamp,
        { heading, before: before ? sectionSnapshot(before) : null, kind },
        replacesCorrection || (!sameText && ruleHighlights(stamp, kind, page)),
    );
    if (page.type === "scene" && heading === "place") entry.placePageIdBefore = page.placePageId ?? null;
    let sections = page.sections.filter((section) => section !== before);
    if (body !== null) {
        const kept = before && (sameText || disputed || kind === "compact") ? before : undefined;
        const written: MemorySection = {
            locked: false,
            ...before,
            heading,
            body,
            provenance: newestEvidence(kept?.provenance ?? [], stamp.provenance ?? [stamp.eventId], (id) => id),
            sources: newestEvidence(kept?.sources ?? [], stamp.sources, ({ messageId }) => messageId),
            updatedAt: stamp.at,
        };
        delete written.unsupported;
        delete written.disputed;
        if (disputed || (before?.disputed && (sameText || holdsDisputedLine(body)))) {
            written.disputed = true;
        }
        if (replacesCorrection) {
            delete written.userCorrected;
        }
        sections = before
            ? page.sections.map((section) => (section === before ? written : section))
            : [...sections, written];
    }
    const history = prunePageHistory([...page.history, entry]);
    const change = putPage(changes, { ...page, sections, history }, [
        {
            heading,
            historyId: entry.id,
            ...(entry.highlighted ? { highlighted: kind } : {}),
        },
    ]);
    if (page.type !== "scene" && body !== null && !sameText) (change.changedHeadings ??= new Set()).add(heading);
}

/** Writes one relationship, retaining its history, evidence and marks independently of other targets. */
export function changeRelationship(
    changes: PageChanges,
    page: MemoryPage,
    edit: {
        target: MemoryRelationshipTarget;
        standing: string | null;
        kind: MemoryHistoryChangeKind;
        disputed?: boolean;
    },
    stamp: PageStamp,
    livePages: readonly Pick<MemoryPage, "id" | "title" | "aliases">[],
    titles: ReadonlyMap<string, string>,
): void {
    const evidence = page.type === "scene" ? undefined : stamp.byPage?.get(page.id);
    if (evidence) stamp = { ...stamp, ...evidence };
    if (page.type === "character" && page.relationships === undefined) {
        page = page.sections.some(({ heading }) => heading === "relationships")
            ? convertLegacyRelationshipsSection(page, livePages, stamp.newId)
            : { ...page, relationships: [] };
    }
    const before = page.relationships!.find(
        (rel) => relationshipTargetKey(rel.target) === relationshipTargetKey(edit.target),
    );
    const sameText = edit.standing === before?.standing;
    const replacesCorrection = !!before?.userCorrected && !edit.disputed && !sameText;
    const relationshipId = before?.id ?? stamp.newId();
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading: "relationships",
        before: null,
        relationshipId,
        relationshipBefore: before ? relationshipSnapshot(before) : null,
        kind: edit.kind,
        highlighted: replacesCorrection || (!sameText && ruleHighlights(stamp, edit.kind, page)),
        eventId: stamp.eventId,
        at: stamp.at,
    };
    const history = prunePageHistory([...page.history, entry]);
    let relationships = page.relationships!.filter((rel) => rel !== before);
    if (edit.standing !== null) {
        const kept = before && (sameText || edit.disputed || edit.kind === "compact") ? before : undefined;
        const written: MemoryRelationship = {
            locked: false,
            ...before,
            id: relationshipId,
            target: edit.target,
            standing: edit.standing,
            provenance: newestEvidence(kept?.provenance ?? [], stamp.provenance ?? [stamp.eventId], (id) => id),
            sources: newestEvidence(kept?.sources ?? [], stamp.sources, ({ messageId }) => messageId),
            updatedAt: stamp.at,
        };
        delete written.unsupported;
        delete written.disputed;
        if (edit.disputed || (before?.disputed && (sameText || holdsDisputedLine(edit.standing)))) {
            written.disputed = true;
        }
        if (replacesCorrection) delete written.userCorrected;
        relationships = before
            ? page.relationships!.map((rel) => (rel === before ? written : rel))
            : [...page.relationships!, written];
    }
    putPage(changes, { ...page, relationships, history }, [
        {
            heading: "relationships",
            relationshipId,
            relationshipTarget: clampText(
                relationshipTargetLabel(before?.target ?? edit.target, titles),
                LIMITS.labelChars,
            ),
            historyId: entry.id,
            ...(entry.highlighted ? { highlighted: edit.kind } : {}),
        },
    ]);
}

/** Writes one list item with its own evidence, marks and history. The slot's old section becomes entries first. */
export function changeEntry(
    changes: PageChanges,
    page: MemoryPage,
    edit: {
        target: Pick<MemoryPageEntry, "slot" | "label" | "targetPageId" | "targetThreadId">;
        text: string | null;
        kind: MemoryHistoryChangeKind;
        disputed?: boolean;
    },
    stamp: PageStamp,
): void {
    const evidence = page.type === "scene" ? undefined : stamp.byPage?.get(page.id);
    if (evidence) stamp = { ...stamp, ...evidence };
    const legacySections = page.sections.filter(({ heading, locked }) => heading === edit.target.slot && !locked);
    const legacyHistory = legacySections.map((section) =>
        historyEntry(
            stamp,
            {
                heading: section.heading,
                before: sectionSnapshot(section),
                kind: "delete",
            },
            false,
        ),
    );
    const stored = withSectionLines(page.entries ?? [], legacySections, stamp.newId);
    const before = stored.find(
        (entry) => pageEntryKey(entry.slot, entry.label) === pageEntryKey(edit.target.slot, edit.target.label),
    );
    const sameText = edit.text === before?.text;
    // A corrected entry owns its links: a disputed join keeps them, absent ones included, and any
    // other write that changes one replaces the correction. A key the edit omits changes nothing.
    const { slot, label } = edit.target;
    const target: typeof edit.target = before?.userCorrected && edit.disputed ? { slot, label } : edit.target;
    const linked: Pick<MemoryPageEntry, "targetPageId" | "targetThreadId"> = { ...before, ...target };
    const sameLinks = linked.targetPageId === before?.targetPageId && linked.targetThreadId === before?.targetThreadId;
    const replacesCorrection = !!before?.userCorrected && !edit.disputed && !(sameText && sameLinks);
    const entryId = before?.id ?? stamp.newId();
    const entry: MemoryPageHistoryEntry = {
        id: stamp.newId(),
        heading: edit.target.slot,
        before: null,
        entryId,
        entryBefore: before ? entrySnapshot(before) : null,
        kind: edit.kind,
        highlighted: replacesCorrection || (!sameText && ruleHighlights(stamp, edit.kind, page)),
        eventId: stamp.eventId,
        at: stamp.at,
    };
    const history = prunePageHistory([...page.history, ...legacyHistory, entry]);
    let entries = stored.filter((rel) => rel !== before);
    if (edit.text !== null) {
        const kept = before && (sameText || edit.disputed || edit.kind === "compact") ? before : undefined;
        const written: MemoryPageEntry = {
            locked: false,
            ...before,
            id: entryId,
            ...target,
            text: edit.text,
            provenance: newestEvidence(kept?.provenance ?? [], stamp.provenance ?? [stamp.eventId], (id) => id),
            sources: newestEvidence(kept?.sources ?? [], stamp.sources, ({ messageId }) => messageId),
            updatedAt: stamp.at,
        };
        delete written.unsupported;
        delete written.disputed;
        if (edit.disputed || (before?.disputed && (sameText || holdsDisputedLine(edit.text)))) {
            written.disputed = true;
        }
        if (replacesCorrection) delete written.userCorrected;
        entries = before ? stored.map((rel) => (rel === before ? written : rel)) : [...stored, written];
    }
    putPage(
        changes,
        { ...page, entries, sections: page.sections.filter((section) => !legacySections.includes(section)), history },
        [
            {
                heading: edit.target.slot,
                entryId,
                entryLabel: edit.target.label,
                historyId: entry.id,
                ...(entry.highlighted ? { highlighted: edit.kind } : {}),
            },
        ],
    );
}

/**
 * Gives each shift's `from` page a link to its `to` page as the newest of its
 * links: a page keeps the newest `pageRefsPerItem`, and a shift to a page already linked moves that link
 * to the newest place, so a page the story left long ago gives way to one it returns to. No section
 * changes. Character pages with structured relationships already supply typed links for traversal.
 */
export function addLinks(
    changes: PageChanges,
    pages: ReadonlyMap<string, MemoryPage>,
    shifts: readonly { from: string; to: string }[],
): void {
    for (const { from, to } of shifts) {
        const page = changes.get(from)?.page ?? pages.get(from);
        if (!page || from === to || (page.type === "character" && page.relationships !== undefined)) {
            continue;
        }
        const links = [...page.links.filter((link) => link !== to), to].slice(-LIMITS.pageRefsPerItem);
        if (links.length !== page.links.length || links.some((link, index) => link !== page.links[index])) {
            putPage(changes, { ...page, links });
        }
    }
}

/** `page`'s `revert` entries, newest first. Each `before` is what it took back, null for a deletion it undid. */
export function revertEntries({ history }: Pick<MemoryPage, "history">): RevertEntry[] {
    return history
        .filter((entry): entry is RevertEntry => entry.kind === "revert" && entry.heading !== null)
        .toReversed();
}

/**
 * Check the consecutive reverts of this heading. A writer can repeat a rejected move by
 * supplying just its page id. A different rewrite releases the hold.
 */
function repeatsRevertedScene({ history }: MemoryPage, heading: string, body: string, linkOnly?: string): boolean {
    for (let i = history.length - 1; i >= 0; i--) {
        const entry = history[i];
        if (entry.heading !== heading) continue;
        if (entry.kind !== "revert") break;
        if (linkOnly ? entry.placePageIdBefore === linkOnly : entry.before?.body === body) return true;
    }
    return false;
}

/** A missing link in old place history cannot identify the previous location. */
export function withScenePlaceLink(page: MemoryPage, placePageId: string | null | undefined): MemoryPage {
    if (placePageId) return { ...page, placePageId };
    const { placePageId: _, ...unlinked } = page;
    return unlinked;
}

/**
 * Rewrites the scene from `draft`: each fixed section as a `change` with the old text in the history, so
 * the bounded history keeps old scenes, or a `create` the first time. Blank and unchanged text stays.
 * A changed place link shares its section's history, even if only the link changes.
 * A locked section is skipped with a warning and the others go on, and so is a
 * field that says again what a person took back (`repeatsRevertedScene`), with `lockedSection` or
 * `revertedScene` respectively. A different rewrite releases that heading's revert hold. A blank or
 * fully unresolved list of participants keeps the attendance, which has no history entry: each event's
 * participants record it. `scene` must be the commit's latest version of the page.
 */
export function rewriteScene(
    changes: PageChanges,
    scene: MemoryPage,
    draft: MemorySceneDraft,
    stamp: PageStamp,
): Warning[] {
    const warnings: Warning[] = [];
    let page = scene;
    for (const heading of SCENE_SECTIONS) {
        let body = draft[heading];
        const section = page.sections.find((entry) => entry.heading === heading);
        let linkOnly: string | undefined;
        if (body.trim() === "" || body === section?.body) {
            if (heading !== "place" || !draft.placePageId || draft.placePageId === page.placePageId) continue;
            linkOnly = draft.placePageId;
            body = section?.body ?? "";
        }
        if (section?.locked) {
            warnings.push(sectionWarning("lockedSection", page, heading));
            continue;
        }
        // The field may have shortened while a patch call was in flight.
        const bounded = clampText(body, memorySceneFieldLimit(section?.body.length ?? 0));
        if (bounded.length < body.length) {
            warnings.push({
                kind: "sceneClipped",
                pageId: page.id,
                heading,
                detail: `scene.${heading}: ${body.length} → ${bounded.length}`,
            });
            body = bounded;
        }
        if (repeatsRevertedScene(page, heading, body, linkOnly)) {
            warnings.push(sectionWarning("revertedScene", page, heading));
            continue;
        }
        changeSection(changes, page, { heading, body: body || null, kind: section ? "change" : "create" }, stamp);
        page = changes.get(page.id)!.page;
        if (heading === "place" && draft.placePageId !== page.placePageId) {
            page = withScenePlaceLink(page, draft.placePageId);
            putPage(changes, page);
        }
    }
    const present = page.participants ?? [];
    const { participants } = draft;
    if (
        participants.length > 0 &&
        (participants.length !== present.length || participants.some((id, index) => id !== present[index]))
    ) {
        putPage(changes, { ...page, participants });
    }
    return warnings;
}

/** The receipt's pages, including highlights from create entries and section changes in this commit. */
export function receiptPages(changes: PageChanges): MemoryReceipt["pages"] {
    return [...changes.values()].map(({ page, created, highlighted, sections }) => ({
        pageId: page.id,
        title: clampText(page.title, LIMITS.labelChars),
        created,
        ...(created && highlighted ? { highlighted: "create" as const } : {}),
        sections,
    }));
}

/** Warm only rows that retrieval scores. Always pages still supply names for links from auto pages. */
export function changedSectionTexts(changes: PageChanges, titles?: ReadonlyMap<string, string>): string[] {
    const resolvedTitles = new Map(titles ?? []);
    for (const { page } of changes.values()) {
        if (page.contextMode === "never") resolvedTitles.delete(page.id);
        else resolvedTitles.set(page.id, page.title);
    }
    const texts: string[] = [];
    for (const { page, sections } of changes.values()) {
        if (!sections.length || page.type === "scene" || page.contextMode === "always" || page.contextMode === "never")
            continue;
        const headings = new Set<string>();
        const relationships = new Set<string>();
        const entryIds = new Set<string>();
        for (const { heading, relationshipId, entryId } of sections) {
            if (entryId !== undefined) entryIds.add(entryId);
            else if (relationshipId !== undefined) relationships.add(relationshipId);
            else if (heading !== "relationships") headings.add(heading);
        }
        if (entryIds.size) {
            for (const entry of shownEntries(page)) {
                if (entryIds.has(entry.id)) texts.push(entryVectorText(page, entry, resolvedTitles));
            }
        }
        if (headings.size) {
            for (const section of proseSections(page)) {
                if (headings.has(section.heading)) texts.push(sectionVectorText(page, section));
            }
        }
        if (relationships.size && PAGE_SLOT_SCHEMAS[page.type].hasRelationships) {
            for (const rel of shownRelationships(page)) {
                if (relationships.has(rel.id)) texts.push(relationshipVectorText(page, rel, resolvedTitles));
            }
        }
    }
    return texts;
}

/**
 * The entries of `entries`, one heading's history, that undoing `target` takes together, oldest first, or
 * null for a `compact` whose patch left the bounded history. A `compact` is a shorter text of the entry
 * just before it, so the two are one change. Only that place and their event tie them: a repeated turn
 * reuses its event's id while its scene rewrite still writes, and those are changes of their own.
 */
function revertGroup(
    entries: readonly MemoryPageHistoryEntry[],
    target: MemoryPageHistoryEntry,
): MemoryPageHistoryEntry[] | null {
    const index = entries.indexOf(target);
    if (target.kind === "compact") {
        const patch: MemoryPageHistoryEntry | undefined = entries[index - 1];
        return patch && patch.kind !== "compact" && patch.eventId === target.eventId ? [patch, target] : null;
    }
    const next: MemoryPageHistoryEntry | undefined = entries[index + 1];
    return next?.kind === "compact" && next.eventId === target.eventId ? [target, next] : [target];
}

/**
 * `heading`'s section as `before` left it, at `at`: its text, its evidence, and the marks that speak of
 * that text, as `before` holds them. `live` keeps its lock, its pin, and its suppression, which a person
 * set on the section whatever it says, and a section that comes back has only what `before` kept of them.
 */
function revertedSection(
    heading: string,
    before: MemoryHistorySnapshot,
    live: MemorySection | undefined,
    at: number,
): MemorySection {
    const { body, provenance, sources, userCorrected, disputed, unsupported } = before;
    const { pinned, suppressed } = live ?? before;
    return {
        heading,
        locked: live?.locked ?? false,
        body,
        provenance,
        sources,
        updatedAt: at,
        ...(pinned ? { pinned } : {}),
        ...(suppressed ? { suppressed } : {}),
        ...(userCorrected ? { userCorrected } : {}),
        ...(disputed ? { disputed } : {}),
        ...(unsupported ? { unsupported } : {}),
    };
}

/** Restores relationship content and its marks while retaining the person's live controls. */
export function revertedRelationship(
    id: string,
    before: MemoryRelationshipHistorySnapshot,
    live: MemoryRelationship | undefined,
    at: number,
): MemoryRelationship {
    const { target, standing, provenance, sources, userCorrected, disputed, unsupported } = before;
    const { pinned, suppressed } = live ?? before;
    return {
        id,
        target,
        standing,
        provenance,
        sources,
        locked: live?.locked ?? false,
        updatedAt: at,
        ...(pinned ? { pinned } : {}),
        ...(suppressed ? { suppressed } : {}),
        ...(userCorrected ? { userCorrected } : {}),
        ...(disputed ? { disputed } : {}),
        ...(unsupported ? { unsupported } : {}),
    };
}

export function revertedEntry(
    id: string,
    before: MemoryPageEntryHistorySnapshot,
    live: MemoryPageEntry | undefined,
    at: number,
): MemoryPageEntry {
    const {
        slot,
        label,
        text,
        targetPageId,
        targetThreadId,
        provenance,
        sources,
        userCorrected,
        disputed,
        unsupported,
    } = before;
    const { pinned, suppressed } = live ?? before;
    return {
        id,
        slot,
        label,
        text,
        ...(targetPageId ? { targetPageId } : {}),
        ...(targetThreadId ? { targetThreadId } : {}),
        provenance,
        sources,
        locked: live?.locked ?? false,
        updatedAt: at,
        ...(pinned ? { pinned } : {}),
        ...(suppressed ? { suppressed } : {}),
        ...(userCorrected ? { userCorrected } : {}),
        ...(disputed ? { disputed } : {}),
        ...(unsupported ? { unsupported } : {}),
    };
}

/**
 * Undoes the writer's change `historyId` names in `page`, the page as stored: the page to store and the
 * event that made the change, or null for one a person already undid. A `MemoryRevertRefusal` says why it
 * cannot be undone: only a writer's change of a section can.
 *
 * - A change and its compaction are one change, and naming either undoes both (`revertGroup`).
 * - Undoing goes newest first: a later entry of the heading that still stands refuses it `superseded`, so
 *   a later patch or a person's edit is never silently overwritten.
 * - A locked section can be reverted: the lock binds the writer, not the person.
 * - The section takes the first `before` of the group (`revertedSection`), or goes when that is null. One
 *   that comes back goes last, within `sectionsPerPage`.
 * - The group's entries are marked `revertedBy`, and one `revert` entry, bounded by `pageHistoryEntries`,
 *   keeps the section as it stood, which is what the writer's next input reads.
 */
export function revertChange(
    page: MemoryPage,
    historyId: string,
    { now, newId }: EditStamp,
): { page: MemoryPage; eventId: string } | null {
    const target = page.history.find(({ id }) => id === historyId);
    if (!target) {
        throw new MemoryRevertRefusal("gone", "The page's history no longer holds this change");
    }
    const { heading, eventId, kind } = target;
    if (
        (target.entryId === undefined && target.relationshipId === undefined && heading === null) ||
        eventId === undefined ||
        kind === "edit" ||
        kind === "revert"
    ) {
        throw new MemoryRevertRefusal("invalid", "Only a writer's change of a section can be reverted");
    }
    if (target.revertedBy) {
        return null;
    }
    const entries = page.history.filter((entry) => historyTargetKey(entry) === historyTargetKey(target));
    const group = revertGroup(entries, target);
    if (!group) {
        throw new MemoryRevertRefusal("superseded", "The change this one shortened is no longer in the history");
    }
    const later = entries.slice(entries.indexOf(group.at(-1)!) + 1);
    if (later.some((entry) => !entry.revertedBy && entry.kind !== "revert")) {
        throw new MemoryRevertRefusal("superseded", "A later change of this section stands on this one");
    }
    if (target.entryId !== undefined) {
        const entries = page.entries ?? [];
        const live = entries.find(({ id }) => id === target.entryId);
        const before = group[0].entryBefore ?? null;
        if (before && !live && entries.length >= LIMITS.entriesPerPage) {
            throw new MemoryRevertRefusal("invalid", "The page has no room for this entry");
        }
        if (
            before &&
            entries.some(
                (entry) =>
                    entry !== live && pageEntryKey(entry.slot, entry.label) === pageEntryKey(before.slot, before.label),
            )
        ) {
            throw new MemoryRevertRefusal("invalid", "An entry with this label already exists in the slot");
        }
        const restored = before && revertedEntry(target.entryId, before, live, now);
        const legacySections = restored ? page.sections.filter(({ heading }) => heading === restored.slot) : [];
        if (legacySections.some(({ locked }) => locked))
            throw new MemoryRevertRefusal("invalid", "The legacy section for this entry slot is locked");
        const legacyHistory = legacySections.map((section): MemoryPageHistoryEntry => ({
            id: newId(),
            heading: section.heading,
            before: sectionSnapshot(section),
            kind: "revert",
            highlighted: false,
            at: now,
        }));
        const written = withSectionLines(
            restored
                ? live
                    ? entries.map((rel) => (rel === live ? restored : rel))
                    : [...entries, restored]
                : entries.filter((rel) => rel !== live),
            legacySections,
            newId,
        );
        if (legacySections.length > 0 && written.length > LIMITS.entriesPerPage) {
            throw new MemoryRevertRefusal("invalid", "The page has no room for the lines of its old section");
        }
        const entry: MemoryPageHistoryEntry = {
            id: newId(),
            heading: before?.slot ?? live?.slot ?? heading,
            before: null,
            entryId: target.entryId,
            entryBefore: live ? entrySnapshot(live) : null,
            kind: "revert",
            highlighted: false,
            at: now,
        };
        const history = page.history.map((stored) =>
            group.includes(stored) ? { ...stored, revertedBy: "user" as const } : stored,
        );
        return {
            page: {
                ...page,
                sections: page.sections.filter((section) => !legacySections.includes(section)),
                entries: written,
                history: prunePageHistory([...history, ...legacyHistory, entry]),
            },
            eventId,
        };
    }
    if (target.relationshipId !== undefined) {
        const relationships = page.relationships ?? [];
        const live = relationships.find(({ id }) => id === target.relationshipId);
        const before = group[0].relationshipBefore ?? null;
        // Recreating a deleted relationship gives it a new id, outside the old id's history.
        if (before) {
            const key = relationshipTargetKey(before.target);
            if (relationships.some((rel) => rel !== live && relationshipTargetKey(rel.target) === key)) {
                throw new MemoryRevertRefusal("superseded", "Another relationship already has this target");
            }
        }
        if (before && !live && relationships.length >= LIMITS.relationshipsPerPage) {
            throw new MemoryRevertRefusal("invalid", "The page has no room for this relationship");
        }
        const restored = before && revertedRelationship(target.relationshipId, before, live, now);
        const written = restored
            ? live
                ? relationships.map((rel) => (rel === live ? restored : rel))
                : [...relationships, restored]
            : relationships.filter((rel) => rel !== live);
        const entry: MemoryPageHistoryEntry = {
            id: newId(),
            heading: "relationships",
            before: null,
            relationshipId: target.relationshipId,
            relationshipBefore: live ? relationshipSnapshot(live) : null,
            kind: "revert",
            highlighted: false,
            at: now,
        };
        const history = page.history.map((stored) =>
            group.includes(stored) ? { ...stored, revertedBy: "user" as const } : stored,
        );
        return {
            page: { ...page, relationships: written, history: prunePageHistory([...history, entry]) },
            eventId,
        };
    }
    if (heading === null)
        throw new MemoryRevertRefusal("invalid", "Only a writer's change of a section can be reverted");
    const live = page.sections.find((section) => section.heading === heading);
    const { before } = group[0];
    if (before && heading === "relationships" && page.relationships !== undefined) {
        throw new MemoryRevertRefusal("superseded", "This section has been converted to structured relationships");
    }
    if (before && page.entries?.some((entry) => entry.slot === heading)) {
        throw new MemoryRevertRefusal("superseded", "Structured entries still occupy this section's slot");
    }
    if (before && !live && page.sections.length >= LIMITS.sectionsPerPage) {
        throw new MemoryRevertRefusal("invalid", "The page has no room for this section");
    }
    const restored = before && revertedSection(heading, before, live, now);
    const sections = restored
        ? live
            ? page.sections.map((section) => (section === live ? restored : section))
            : [...page.sections, restored]
        : page.sections.filter((section) => section !== live);
    const entry: MemoryPageHistoryEntry = {
        id: newId(),
        heading,
        before: live ? sectionSnapshot(live) : null,
        kind: "revert",
        highlighted: false,
        at: now,
    };
    if (page.type === "scene" && heading === "place") {
        entry.placePageIdBefore = page.placePageId ?? null;
        page = withScenePlaceLink(page, group[0].placePageIdBefore);
    }
    const history = page.history.map((stored) =>
        group.includes(stored) ? { ...stored, revertedBy: "user" as const } : stored,
    );
    return {
        page: { ...page, sections, history: prunePageHistory([...history, entry]) },
        eventId,
    };
}

/** How many of `events`, in insertion order, stand after the one `eventId` names; 0 when it names none. */
export function laterEventCount(events: readonly Pick<MemoryEvent, "id" | "status">[], eventId: string): number {
    const index = events.findIndex(({ id }) => id === eventId);
    return index === -1 ? 0 : events.slice(index + 1).filter(({ status }) => status !== "retracted").length;
}

/** Why a page tool does not fit the page: it is gone, or the tool does not apply to it as it stands. */
export class MemoryPageToolRefusal extends Error {
    readonly reason: "gone" | "invalid";

    constructor(reason: MemoryPageToolRefusal["reason"], message: string) {
        super(message);
        this.reason = reason;
    }
}

const isTextList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((entry) => typeof entry === "string");

/**
 * The tool a request's `value` holds, or null for one that is malformed: unknown fields are dropped, a
 * merge names two different pages, and a split names at least one heading and a title that has text and
 * fits `labelChars`. A rename takes the same trimmed title; aliases takes a string list unchanged so
 * `applyPageTool` can explain which entry or name conflicts with the pages as they stand.
 * A create names no page id and takes that title, a trimmed heading fitting `labelChars`, and non-blank
 * body text fitting `sectionBodyChars`, whose whitespace is kept.
 */
export function parseMemoryPageTool(value: unknown): StructuredMemoryPageTool | null {
    if (!isPlainObject(value)) {
        return null;
    }
    const { kind, pageId } = value;
    if (kind === "create") {
        const { title, heading, body } = value;
        const type =
            value.type === undefined ? "note" : MEMORY_CREATABLE_PAGE_TYPES.find((entry) => entry === value.type);
        if (
            !type ||
            (!isFreeHeadingPageType(type) && (typeof heading !== "string" || !isPageProseSlot(type, heading)))
        ) {
            return null;
        }
        return typeof title === "string" &&
            title.trim() !== "" &&
            title.length <= LIMITS.labelChars &&
            typeof heading === "string" &&
            heading.trim() !== "" &&
            heading.trim().length <= LIMITS.labelChars &&
            typeof body === "string" &&
            body.trim() !== "" &&
            body.length <= LIMITS.sectionBodyChars
            ? { kind, type, title: title.trim(), heading: heading.trim(), body }
            : null;
    }
    if (kind === "merge") {
        const { sourceId, targetId } = value;
        return typeof sourceId === "string" && typeof targetId === "string" && sourceId !== targetId
            ? { kind, sourceId, targetId }
            : null;
    }
    if (typeof pageId !== "string") {
        return null;
    }
    if (kind === "trash" || kind === "untrash" || kind === "purge") {
        return { kind, pageId };
    }
    if (kind === "rename") {
        const { title } = value;
        return typeof title === "string" && title.trim() !== "" && title.length <= LIMITS.labelChars
            ? { kind, pageId, title: title.trim() }
            : null;
    }
    if (kind === "aliases") {
        return isTextList(value.aliases) ? { kind, pageId, aliases: value.aliases } : null;
    }
    if (kind === "split") {
        const { headings, title, aliases } = value;
        return isTextList(headings) &&
            headings.length > 0 &&
            typeof title === "string" &&
            title.trim() !== "" &&
            title.length <= LIMITS.labelChars &&
            isTextList(aliases)
            ? { kind, pageId, headings, title: title.trim(), aliases }
            : null;
    }
    return null;
}

/** The page ids a tool names, for the route's id check. */
export function pageToolIds(tool: StructuredMemoryPageTool): string[] {
    if (tool.kind === "create") {
        return [];
    }
    return tool.kind === "merge" ? [tool.sourceId, tool.targetId] : [tool.pageId];
}

/**
 * What a tool reads of the chat, all as stored and each only when the tool needs it: `page` finds a page
 * by id, trashed ones included; `pages` are the live pages.
 */
export type PageToolRecords = {
    facts?: () => MemoryFact[];
    page(id: string): MemoryPage | undefined;
    pages(): readonly MemoryPage[];
    events(): readonly MemoryEvent[];
    threads(): readonly MemoryThread[];
};

/**
 * What a tool leaves: the change set to write, and the page the tab shows next, null after a purge.
 * `flag` names the pages whose sections the route checks for standing evidence afterwards.
 */
export type PageToolResult = {
    changes: Pick<MemoryChanges, "pages" | "events" | "threads" | "facts" | "remove">;
    shown: MemoryPage | null;
    flag: string[];
};

const trashed = ({ trashedAt }: MemoryPage) => trashedAt !== undefined;

/** The page `id` names, which must be there; a tool on the scene page or on a trashed one is refused. */
function livePage(records: PageToolRecords, id: string, what: string): MemoryPage {
    const page = records.page(id);
    if (!page) {
        throw new MemoryPageToolRefusal("gone", "Page not found");
    }
    if (page.type === "scene") {
        throw new MemoryPageToolRefusal("invalid", `The scene page cannot be ${what}`);
    }
    if (trashed(page)) {
        throw new MemoryPageToolRefusal("invalid", `A page in the trash cannot be ${what}`);
    }
    return page;
}

/** `list` with `from` read as `to`, each id once, or null when `from` is not in it. Malformed members stay. */
function remappedIds(list: readonly string[], from: string, to: string): string[] | null {
    if (!list.includes(from)) return null;
    const seen = new Set<string>();
    return list
        .map((id) => (id === from ? to : id))
        .filter((id) => {
            if (typeof id !== "string") return true;
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        });
}

/** Page merges visit object members and carry other stored values through unchanged. */
function remapMembers<T>(items: readonly T[], remap: (item: T) => T): T[] {
    return items.map((item) => (isPlainObject(item) ? remap(item) : item));
}

/**
 * `event` with every live page reference to `from` on `to`, or null when it holds none. Snapshot rows can
 * have missing or malformed fields, which stay as stored.
 * Pending targets remap too, keeping the first target and its reason when the merge repeats `to`.
 * Unreadable pending values and targets, extra properties, and unrelated repeats stay as stored.
 */
function remappedEvent(event: MemoryEvent, from: string, to: string): MemoryEvent | null {
    let changed = false;
    const list = (ids: string[]): string[] => {
        const mapped = remappedIds(ids, from, to);
        if (mapped) {
            changed = true;
        }
        return mapped ?? ids;
    };
    const one = (value: string): string => {
        if (value === from) {
            changed = true;
        }
        return value === from ? to : value;
    };
    const { participants, stateChanges, knowledge, relationshipShifts, openThreads } = event;
    const mapped = { ...event };
    if (Array.isArray(participants)) mapped.participants = list(participants);
    if (Array.isArray(stateChanges)) {
        mapped.stateChanges = remapMembers(stateChanges, (change) =>
            change.pageId === from ? { ...change, pageId: one(change.pageId) } : change,
        );
    }
    if (Array.isArray(knowledge)) {
        mapped.knowledge = remapMembers(knowledge, (item) => ({
            ...item,
            ...(item.pageId === from ? { pageId: one(item.pageId) } : {}),
            ...(item.subjectPageId === from ? { subjectPageId: one(item.subjectPageId) } : {}),
            // A distinct knower takes precedence over belief when the two holders merge.
            ...(item.stance === "believes" &&
            Array.isArray(item.knowers) &&
            ((item.pageId === from && item.knowers.includes(to)) || (item.pageId === to && item.knowers.includes(from)))
                ? { stance: "knows" as const }
                : {}),
            ...(Array.isArray(item.knowers) ? { knowers: list(item.knowers) } : {}),
        }));
    }
    if (Array.isArray(relationshipShifts)) {
        mapped.relationshipShifts = remapMembers(relationshipShifts, (shift) => ({
            ...shift,
            ...(shift.from === from ? { from: one(shift.from) } : {}),
            ...(shift.to === from ? { to: one(shift.to) } : {}),
        }));
    }
    if (isPlainObject(openThreads) && Array.isArray(openThreads.add)) {
        mapped.openThreads = {
            ...openThreads,
            add: remapMembers(openThreads.add, (thread) =>
                Array.isArray(thread.who) ? { ...thread, who: list(thread.who) } : thread,
            ),
        };
    }
    const pending = event.pendingPatch;
    if (
        isPlainObject(pending) &&
        Array.isArray(pending.targets) &&
        pending.targets.some((target) => isPlainObject(target) && target.pageId === from)
    ) {
        let seen = false;
        const targets = pending.targets.flatMap((target) => {
            if (!isPlainObject(target) || (target.pageId !== from && target.pageId !== to)) {
                return [target];
            }
            const pageId = one(target.pageId);
            if (seen) return [];
            seen = true;
            return [{ ...target, pageId }];
        });
        mapped.pendingPatch = { ...pending, targets };
    }
    return changed ? mapped : null;
}

/** A history entry a person's tool leaves: no event, never highlighted. */
function toolEntry(
    stamp: EditStamp,
    heading: string | null,
    before: MemoryHistorySnapshot | null,
    kind: "create" | "merge" | "split",
): MemoryPageHistoryEntry {
    return { id: stamp.newId(), heading, before, kind, highlighted: false, at: stamp.now };
}

function userCreatedPage(
    type: MemoryPageType,
    title: string,
    aliases: readonly string[],
    sections: MemorySection[],
    stamp: EditStamp,
): MemoryPage {
    return {
        ...newPage(stamp.newId(), type, title, aliases),
        namedByUser: true,
        sections,
        history: [toolEntry(stamp, null, null, "create")],
    };
}

/** Makes a held proposal a user-created page, optionally keeping its reason and available event citation. */
export function promoteHeldCandidate(
    entry: MemoryHeldCandidate,
    body: string,
    eventId: string | undefined,
    stamp: EditStamp,
): MemoryPage {
    const sections: MemorySection[] = body
        ? [
              {
                  heading: entry.type === "character" ? "identity" : "overview",
                  body,
                  provenance: eventId ? [eventId] : [],
                  sources: [],
                  locked: false,
                  updatedAt: stamp.now,
              },
          ]
        : [];
    return userCreatedPage(entry.type, entry.title, entry.aliases, sections, stamp);
}

/** `page`'s history with `entries` added, within `pageHistoryEntries`. */
const withHistory = (page: MemoryPage, entries: readonly MemoryPageHistoryEntry[]) =>
    prunePageHistory([...page.history, ...entries]);

/**
 * `page`'s aliases with `names` added: the page's own stay as they are, and of the added each name key
 * the page does not go by yet comes once, in its first spelling, blanks left out. Nothing is cut.
 * `castRow`, through `castSlice`, bounds prompt display while a person's tool preserves the aliases.
 */
function withAliases(page: MemoryPage, names: readonly string[]): string[] {
    const known = new Set(pageNames(page));
    const added: string[] = [];
    for (const name of names) {
        const key = nameKey(name);
        if (key !== "" && !known.has(key)) {
            known.add(key);
            added.push(name);
        }
    }
    return [...page.aliases, ...added];
}

/**
 * One section of the target after a merge of `source`'s section of the same heading into `target`'s:
 * the same body keeps the target's text, any other is the target's then the source's, a blank line
 * between; evidence joins the older section's first (`newestEvidence`), and every mark holds when either
 * section held it, since a flag that spoke of one half still speaks of the join. A body past
 * `sectionBodyChars` is refused, because nothing is cut.
 */
function joinedSection(target: MemorySection, source: MemorySection, at: number): MemorySection {
    const body = target.body === source.body ? target.body : `${target.body}\n\n${source.body}`;
    if (body.length > LIMITS.sectionBodyChars) {
        throw new MemoryPageToolRefusal(
            "invalid",
            `The joined section "${target.heading}" would be longer than ${LIMITS.sectionBodyChars} characters`,
        );
    }
    const [older, newer] = target.updatedAt <= source.updatedAt ? [target, source] : [source, target];
    const marks = [...SNAPSHOT_MARKS, "locked"] as const;
    return {
        heading: target.heading,
        body,
        provenance: newestEvidence(older.provenance, newer.provenance, (id) => id),
        sources: newestEvidence(older.sources, newer.sources, ({ messageId }) => messageId),
        locked: false,
        updatedAt: at,
        ...Object.fromEntries(marks.filter((mark) => target[mark] || source[mark]).map((mark) => [mark, true])),
    };
}

/** Joins evidence and marks while giving a sole protected standing precedence over a conflict. */
function joinedRelationship(target: MemoryRelationship, source: MemoryRelationship, at: number): MemoryRelationship {
    const targetProtected = target.locked || !!target.userCorrected;
    const sourceProtected = source.locked || !!source.userCorrected;
    const equal = target.standing === source.standing;
    const protectedSide =
        !equal && targetProtected !== sourceProtected ? (targetProtected ? target : source) : undefined;
    const standing = equal
        ? target.standing
        : (protectedSide?.standing ?? `${target.standing}\n[disputed] ${source.standing}`);
    if (standing.length > LIMITS.sectionBodyChars) {
        throw new MemoryPageToolRefusal(
            "invalid",
            `The joined relationship would be longer than ${LIMITS.sectionBodyChars} characters`,
        );
    }
    const [older, newer] = target.updatedAt <= source.updatedAt ? [target, source] : [source, target];
    const marks = SNAPSHOT_MARKS.filter((mark) => mark !== "userCorrected" && mark !== "disputed");
    const userCorrected = protectedSide ? protectedSide.userCorrected : target.userCorrected || source.userCorrected;
    const disputed = !protectedSide && (!equal || target.disputed || source.disputed);
    return {
        id: target.id,
        target: target.target,
        standing,
        locked: protectedSide ? protectedSide.locked : equal && (target.locked || source.locked),
        updatedAt: at,
        provenance: newestEvidence(older.provenance, newer.provenance, (id) => id),
        sources: newestEvidence(older.sources, newer.sources, ({ messageId }) => messageId),
        ...Object.fromEntries(marks.filter((mark) => target[mark] || source[mark]).map((mark) => [mark, true])),
        ...(userCorrected ? { userCorrected: true } : {}),
        ...(disputed ? { disputed: true } : {}),
    };
}

function joinedEntry(target: MemoryPageEntry, source: MemoryPageEntry, at: number): MemoryPageEntry {
    const targetProtected = target.locked || !!target.userCorrected;
    const sourceProtected = source.locked || !!source.userCorrected;
    const equal = target.text === source.text;
    const protectedSide = targetProtected !== sourceProtected ? (targetProtected ? target : source) : undefined;
    // A protected entry owns its links even when the words match or the person cleared a link.
    const { targetPageId, targetThreadId } = protectedSide ?? {
        targetPageId: target.targetPageId ?? source.targetPageId,
        targetThreadId: target.targetThreadId ?? source.targetThreadId,
    };
    const text = equal ? target.text : (protectedSide?.text ?? `${target.text}\n[disputed] ${source.text}`);
    if (text.length > LIMITS.sectionBodyChars) {
        throw new MemoryPageToolRefusal(
            "invalid",
            `The joined entry would be longer than ${LIMITS.sectionBodyChars} characters`,
        );
    }
    const [older, newer] = target.updatedAt <= source.updatedAt ? [target, source] : [source, target];
    const marks = SNAPSHOT_MARKS.filter((mark) => mark !== "userCorrected" && mark !== "disputed");
    const userCorrected = protectedSide ? protectedSide.userCorrected : target.userCorrected || source.userCorrected;
    const disputed = equal ? target.disputed || source.disputed : !protectedSide;
    return {
        id: target.id,
        slot: target.slot,
        label: target.label,
        ...(targetPageId ? { targetPageId } : {}),
        ...(targetThreadId ? { targetThreadId } : {}),
        text,
        locked: protectedSide ? protectedSide.locked : equal && (target.locked || source.locked),
        updatedAt: at,
        provenance: newestEvidence(older.provenance, newer.provenance, (id) => id),
        sources: newestEvidence(older.sources, newer.sources, ({ messageId }) => messageId),
        ...Object.fromEntries(marks.filter((mark) => target[mark] || source[mark]).map((mark) => [mark, true])),
        ...(userCorrected ? { userCorrected: true } : {}),
        ...(disputed ? { disputed: true } : {}),
    };
}

function relationshipToolEntry(
    stamp: EditStamp,
    id: string,
    before: MemoryRelationship | null,
    kind: "merge" | "split",
): MemoryPageHistoryEntry {
    return {
        ...toolEntry(stamp, "relationships", null, kind),
        relationshipId: id,
        relationshipBefore: before ? relationshipSnapshot(before) : null,
    };
}

function entryToolEntry(
    stamp: EditStamp,
    id: string,
    slot: string,
    before: MemoryPageEntry | null,
    kind: "merge" | "split",
): MemoryPageHistoryEntry {
    return {
        ...toolEntry(stamp, slot, null, kind),
        entryId: id,
        entryBefore: before ? entrySnapshot(before) : null,
    };
}

function remappedRelationship<T extends MemoryRelationshipHistorySnapshot>(
    rel: T,
    sourceId: string,
    targetId: string,
    title: string,
): T {
    return rel.target.kind === "page" && rel.target.pageId === sourceId
        ? { ...rel, target: { kind: "page", pageId: targetId, fallbackName: title } }
        : rel;
}

/** Once a distinct row is added, subsequent joins cannot shrink the result. */
function checkMergeLimit(field: "sections" | "entries" | "relationships", count: number): void {
    const limit = LIMITS[`${field}PerPage` as const];
    if (count > limit) {
        throw new MemoryPageToolRefusal("invalid", `The merged page would have more than ${limit} ${field}`);
    }
}

/**
 * `source` merged into `target`, both live pages of one type that is not the scene. The target takes the source's title
 * and aliases as aliases, its links, and its grade only when the target has none;
 * `contextMode` stays the target's. A heading only the source has moves whole, one both have joins (`joinedSection`),
 * and the page is refused past `sectionsPerPage`. Each touched heading gets a `merge` entry on the target, the source's
 * own history stays with it, and the source goes to the trash as it is. Moving its history would put a source `before`
 * over the target's text on a branch cut in `server/src/prompt/memory/structured/inherit.ts`. Live references to the source
 * in events, threads, other live pages' links, and the scene's attendance and location become ones to the target in the same change
 * set; manifests, receipts, and run inputs stay as logs. Restoring the source does not undo that remapping or empty its
 * sections and history.
 */
function mergedPages(records: PageToolRecords, sourceId: string, targetId: string, stamp: EditStamp): PageToolResult {
    const originalSource = livePage(records, sourceId, "merged");
    let source = originalSource;
    let target = livePage(records, targetId, "merged into");
    if (source.type !== target.type) {
        throw new MemoryPageToolRefusal("invalid", "Only pages of one type can be merged");
    }
    const entrySlots = new Set<string>();
    for (const item of target.entries ?? []) entrySlots.add(item.slot);
    for (const item of source.entries ?? []) entrySlots.add(item.slot);
    const lockedEntrySlot = (section: MemorySection) => section.locked && entrySlots.has(section.heading);
    if (entrySlots.size && (target.sections.some(lockedEntrySlot) || source.sections.some(lockedEntrySlot))) {
        throw new MemoryPageToolRefusal("invalid", "The legacy section for this entry slot is locked");
    }
    // Only one of the two forms can hold a slot, so what either page still has as a section joins as entries.
    const withEntries = (page: MemoryPage): MemoryPage => {
        const old = page.sections.filter(({ heading }) => entrySlots.has(heading));
        return old.length ? { ...page, entries: withSectionLines(page.entries ?? [], old, stamp.newId) } : page;
    };
    source = withEntries(source);
    target = withEntries(target);
    checkMergeLimit("entries", target.entries?.length ?? 0);
    const structuredRelationships =
        PAGE_SLOT_SCHEMAS[source.type].hasRelationships &&
        (source.relationships !== undefined || target.relationships !== undefined);
    const lockedRelationships = (section: MemorySection) => section.locked && section.heading === "relationships";
    if (
        structuredRelationships &&
        (target.sections.some(lockedRelationships) || source.sections.some(lockedRelationships))
    ) {
        throw new MemoryPageToolRefusal("invalid", "The legacy relationships section is locked");
    }
    // The target's legacy sections as stored: the rows replace them, and the history keeps their text.
    const legacyRelationships = structuredRelationships
        ? target.sections.filter(({ heading }) => heading === "relationships")
        : [];
    if (structuredRelationships) {
        const livePages = records.pages();
        source = convertLegacyRelationshipsSection(source, livePages, stamp.newId);
        target = convertLegacyRelationshipsSection(target, livePages, stamp.newId);
    }
    const entries: MemoryPageHistoryEntry[] = [];
    const keepSection = ({ heading }: MemorySection) =>
        !entrySlots.has(heading) && (!structuredRelationships || heading !== "relationships");
    // A section joins only an original target heading. Entries and relationships can also join moved rows.
    const targetSections: MemorySection[] = [];
    const original = new Map<string, MemorySection>();
    for (const section of target.sections) {
        if (!keepSection(section)) continue;
        checkMergeLimit("sections", targetSections.length + 1);
        targetSections.push(section);
        const { heading } = section;
        if (!original.has(heading)) original.set(heading, section);
    }
    const joined = new Map<string, MemorySection>();
    const moved: MemorySection[] = [];
    for (const section of source.sections) {
        if (!keepSection(section)) continue;
        const own = original.get(section.heading);
        if (own) {
            joined.set(own.heading, joinedSection(own, section, stamp.now));
            entries.push(toolEntry(stamp, own.heading, sectionSnapshot(own), "merge"));
        } else {
            checkMergeLimit("sections", targetSections.length + moved.length + 1);
            moved.push(section);
            entries.push(toolEntry(stamp, section.heading, null, "merge"));
        }
    }
    const sections = [...targetSections.map((section) => joined.get(section.heading) ?? section), ...moved];
    const relationships: MemoryRelationship[] = [];
    if (structuredRelationships) {
        const byTarget = new Map<string, number>();
        const relationshipIds = new Set<string>();
        for (const rel of target.relationships ?? []) {
            relationshipIds.add(rel.id);
            const mapped = remappedRelationship(rel, sourceId, targetId, target.title);
            if (mapped.target.kind === "page" && mapped.target.pageId === targetId) {
                entries.push(relationshipToolEntry(stamp, rel.id, rel, "merge"));
            } else {
                checkMergeLimit("relationships", relationships.length + 1);
                const key = relationshipTargetKey(mapped.target);
                if (!byTarget.has(key)) byTarget.set(key, relationships.length);
                relationships.push(mapped);
            }
        }
        for (const rel of source.relationships ?? []) {
            const mapped = remappedRelationship(rel, sourceId, targetId, target.title);
            if (mapped.target.kind === "page" && mapped.target.pageId === targetId) continue;
            const key = relationshipTargetKey(mapped.target);
            const index = byTarget.get(key);
            if (index !== undefined) {
                const own = relationships[index];
                relationships[index] = joinedRelationship(own, mapped, stamp.now);
                entries.push(relationshipToolEntry(stamp, own.id, own, "merge"));
            } else {
                checkMergeLimit("relationships", relationships.length + 1);
                // A restored source can share an id with a relationship since linked to a different target.
                const moved = relationshipIds.has(mapped.id) ? { ...mapped, id: stamp.newId() } : mapped;
                byTarget.set(key, relationships.length);
                relationshipIds.add(moved.id);
                relationships.push(moved);
                entries.push(relationshipToolEntry(stamp, moved.id, null, "merge"));
            }
        }
    }
    const structuredEntries = source.entries !== undefined || target.entries !== undefined;
    const pageEntries: MemoryPageEntry[] = [];
    const bySlotAndLabel = new Map<string, number>();
    const entryIds = new Set<string>();
    const remapEntry = (entry: MemoryPageEntry): MemoryPageEntry => {
        const mapped = { ...entry, ...(entry.targetPageId === sourceId ? { targetPageId: targetId } : {}) };
        if (mapped.targetPageId === targetId) delete mapped.targetPageId;
        return mapped;
    };
    for (const item of target.entries ?? []) {
        const mapped = remapEntry(item);
        const key = pageEntryKey(mapped.slot, mapped.label);
        if (!bySlotAndLabel.has(key)) bySlotAndLabel.set(key, pageEntries.length);
        entryIds.add(mapped.id);
        pageEntries.push(mapped);
        if (mapped.targetPageId !== item.targetPageId)
            entries.push(entryToolEntry(stamp, item.id, item.slot, item, "merge"));
    }
    for (const item of source.entries ?? []) {
        const mapped = remapEntry(item);
        const key = pageEntryKey(mapped.slot, mapped.label);
        const index = bySlotAndLabel.get(key);
        if (index !== undefined) {
            const own = pageEntries[index];
            pageEntries[index] = joinedEntry(own, mapped, stamp.now);
            entries.push(entryToolEntry(stamp, own.id, own.slot, own, "merge"));
        } else {
            checkMergeLimit("entries", pageEntries.length + 1);
            const moved = entryIds.has(mapped.id) ? { ...mapped, id: stamp.newId() } : mapped;
            bySlotAndLabel.set(key, pageEntries.length);
            entryIds.add(moved.id);
            pageEntries.push(moved);
            entries.push(entryToolEntry(stamp, moved.id, moved.slot, null, "merge"));
        }
    }
    if (entrySlots.size) {
        for (const section of target.sections) {
            if (entrySlots.has(section.heading))
                entries.push(toolEntry(stamp, section.heading, sectionSnapshot(section), "merge"));
        }
    }
    for (const section of legacyRelationships) {
        entries.push(toolEntry(stamp, "relationships", sectionSnapshot(section), "merge"));
    }
    target = {
        ...target,
        history: target.history.map((historyRow) => {
            const snapshot = historyRow.entryBefore;
            if (!snapshot || (snapshot.targetPageId !== sourceId && snapshot.targetPageId !== targetId))
                return historyRow;
            const entryBefore = { ...snapshot };
            delete entryBefore.targetPageId;
            return { ...historyRow, entryBefore };
        }),
    };
    const merged: MemoryPage = {
        ...target,
        aliases: withAliases(target, [source.title, ...source.aliases]),
        sections,
        ...(structuredEntries ? { entries: pageEntries } : {}),
        ...(structuredRelationships ? { relationships } : {}),
        links: [...new Set([...target.links, ...source.links].map((id) => (id === sourceId ? targetId : id)))].filter(
            (id) => id !== targetId,
        ),
        ...(target.grade === undefined && source.grade !== undefined
            ? { grade: source.grade, ...(source.gradeByUser ? { gradeByUser: true } : {}) }
            : {}),
        history: withHistory(target, entries),
        reshaped: true,
    };
    const pages: MemoryPage[] = [merged, { ...originalSource, trashedAt: stamp.now }];
    for (const page of records.pages()) {
        if (page.id === sourceId || page.id === targetId || trashed(page)) {
            continue;
        }
        const links = remappedIds(page.links, sourceId, targetId);
        const participants = page.participants && remappedIds(page.participants, sourceId, targetId);
        const placePageId = page.type === "scene" && page.placePageId === sourceId ? targetId : undefined;
        const redirected = page.relationships?.filter(
            (rel) => rel.target.kind === "page" && rel.target.pageId === sourceId,
        );
        let relationships: MemoryRelationship[] | undefined;
        let history = page.history;
        if (page.type === "scene" && history.some((entry) => entry.placePageIdBefore === sourceId)) {
            history = history.map((entry) =>
                entry.placePageIdBefore === sourceId ? { ...entry, placePageIdBefore: targetId } : entry,
            );
        }
        if (redirected?.length) {
            relationships = page.relationships!.filter(
                ({ target }) => target.kind !== "page" || target.pageId !== sourceId,
            );
            // Every redirect names the same target. The first one supplies the row if none exists yet.
            let index = relationships.findIndex(({ target }) => target.kind === "page" && target.pageId === targetId);
            for (const rel of redirected) {
                const mapped = remappedRelationship(rel, sourceId, targetId, merged.title);
                if (index === -1) {
                    index = relationships.length;
                    relationships.push(mapped);
                } else {
                    relationships[index] = {
                        ...joinedRelationship(relationships[index], mapped, stamp.now),
                        target: mapped.target,
                    };
                }
            }
            // A redirect replaces its row and a join replaces both originals, even though one id survives.
            const unchanged = new Set(relationships);
            history = withHistory(
                page,
                page
                    .relationships!.filter((rel) => !unchanged.has(rel))
                    .map((rel) => relationshipToolEntry(stamp, rel.id, rel, "merge")),
            );
        }
        const redirectedEntries = page.entries?.some((entry) => entry.targetPageId === sourceId)
            ? page.entries.map((entry) =>
                  entry.targetPageId === sourceId ? { ...entry, targetPageId: targetId } : entry,
              )
            : undefined;
        // A branch can restore a standing even when the writer deleted it before this merge.
        // Keep the merge marker's original target for the history view.
        if (
            history.some(
                ({ entryBefore, relationshipBefore, kind }) =>
                    entryBefore?.targetPageId === sourceId ||
                    (kind !== "merge" &&
                        relationshipBefore?.target.kind === "page" &&
                        relationshipBefore.target.pageId === sourceId),
            )
        ) {
            history = history.map((entry) => {
                if (entry.entryBefore?.targetPageId === sourceId)
                    return { ...entry, entryBefore: { ...entry.entryBefore, targetPageId: targetId } };
                if (!entry.relationshipBefore || entry.kind === "merge") return entry;
                const before = remappedRelationship(entry.relationshipBefore, sourceId, targetId, merged.title);
                return before === entry.relationshipBefore ? entry : { ...entry, relationshipBefore: before };
            });
        }
        if (links || participants || relationships || placePageId || redirectedEntries || history !== page.history) {
            pages.push({
                ...page,
                ...(links ? { links } : {}),
                ...(participants ? { participants } : {}),
                ...(placePageId ? { placePageId } : {}),
                ...(relationships ? { relationships } : {}),
                ...(redirectedEntries ? { entries: redirectedEntries } : {}),
                history,
            });
        }
    }
    const facts = remapFactsOnMerge(records.facts?.() ?? [], sourceId, targetId, stamp.now);
    return {
        changes: {
            pages,
            ...(facts.length > 0 ? { facts } : {}),
            events: records.events().flatMap((event) => remappedEvent(event, sourceId, targetId) ?? []),
            threads: records.threads().flatMap((thread) => {
                const who = remappedIds(thread.who, sourceId, targetId);
                return who ? [{ ...thread, who }] : [];
            }),
        },
        shown: merged,
        flag: [targetId],
    };
}

/**
 * `headings` and `aliases` of the page `pageId` names moved to a new page of its type titled `title`.
 * The headings are a strict subset of the page's, since moving all of them is a rename, the aliases a
 * subset of its own, and no live page of the type may already go by the title, the old page's remaining
 * names included. The new page takes the sections as they stand, the context mode, and the grade with a
 * person's mark on it, under one `split` entry; the old page gets a `split` entry per moved heading, so
 * nothing older can put that text back beside what moved. Events stay on the old page.
 */
function splitPages(
    records: PageToolRecords,
    { pageId, headings, title, aliases }: Extract<StructuredMemoryPageTool, { kind: "split" }>,
    stamp: EditStamp,
): PageToolResult {
    const page = livePage(records, pageId, "split");
    const movedHeadings = new Set(headings);
    const hasRelationships = PAGE_SLOT_SCHEMAS[page.type].hasRelationships && (page.relationships?.length ?? 0) > 0;
    const moveRelationships = hasRelationships && movedHeadings.has("relationships");
    const entrySlots = new Set((page.entries ?? []).map(({ slot }) => slot));
    const movedEntries = (page.entries ?? []).filter(({ slot }) => movedHeadings.has(slot));
    if (
        movedHeadings.size !== headings.length ||
        !headings.every(
            (h) =>
                (hasRelationships && h === "relationships") ||
                entrySlots.has(h) ||
                page.sections.some((s) => s.heading === h),
        )
    ) {
        throw new MemoryPageToolRefusal("invalid", "The headings to move must each be a section of the page, once");
    }
    if (
        !page.sections.some(({ heading }) => !movedHeadings.has(heading)) &&
        !(hasRelationships && !moveRelationships) &&
        !(page.entries ?? []).some(({ slot }) => !movedHeadings.has(slot))
    ) {
        throw new MemoryPageToolRefusal("invalid", "A split leaves at least one section on the page");
    }
    const movedAliases = new Set(aliases);
    if (!aliases.every((alias) => page.aliases.includes(alias))) {
        throw new MemoryPageToolRefusal("invalid", "The aliases to move must each be an alias of the page");
    }
    const keptAliases = page.aliases.filter((alias) => !movedAliases.has(alias));
    const key = nameKey(title);
    const taken = records
        .pages()
        .some((other) =>
            other.id === page.id
                ? pageNames({ title: page.title, aliases: keptAliases }).includes(key)
                : other.type === page.type && !trashed(other) && pageNames(other).includes(key),
        );
    if (taken) {
        throw new MemoryPageToolRefusal("invalid", `A ${page.type} page already goes by "${title}"`);
    }
    const sections = page.sections.filter(({ heading }) => movedHeadings.has(heading));
    const created: MemoryPage = {
        ...newPage(stamp.newId(), page.type, title, []),
        aliases: page.aliases.filter((alias) => movedAliases.has(alias)),
        contextMode: page.contextMode,
        sections,
        ...(moveRelationships ? { relationships: page.relationships } : {}),
        ...(movedEntries.length ? { entries: movedEntries } : {}),
        ...(page.grade !== undefined ? { grade: page.grade, ...(page.gradeByUser ? { gradeByUser: true } : {}) } : {}),
        history: [toolEntry(stamp, null, null, "split")],
        reshaped: true,
    };
    const remaining: MemoryPage = {
        ...page,
        aliases: keptAliases,
        sections: page.sections.filter(({ heading }) => !movedHeadings.has(heading)),
        ...(moveRelationships ? { relationships: [] } : {}),
        ...(page.entries !== undefined ? { entries: page.entries.filter(({ slot }) => !movedHeadings.has(slot)) } : {}),
        history: withHistory(page, [
            ...movedEntries.map((entry) => entryToolEntry(stamp, entry.id, entry.slot, entry, "split")),
            ...sections.map((section) => toolEntry(stamp, section.heading, sectionSnapshot(section), "split")),
            ...(moveRelationships
                ? page.relationships!.map((rel) => relationshipToolEntry(stamp, rel.id, rel, "split"))
                : []),
        ]),
        reshaped: true,
    };
    return { changes: { pages: [remaining, created] }, shown: created, flag: [] };
}

/**
 * Renames a live page, preserving its old title as an alias unless that key is already retained.
 * Its own alias may become the title, but another live page of the type cannot already use that name.
 * A stored alias list over the cap may stay that size or shrink; a rename never silently cuts names.
 */
function renamedPage(
    records: PageToolRecords,
    { pageId, title }: Extract<StructuredMemoryPageTool, { kind: "rename" }>,
): PageToolResult {
    const page = livePage(records, pageId, "renamed");
    if (title === page.title) {
        return { changes: {}, shown: page, flag: [] };
    }
    const key = nameKey(title);
    if (
        records
            .pages()
            .some(
                (other) =>
                    other.id !== page.id &&
                    other.type === page.type &&
                    !trashed(other) &&
                    pageNames(other).includes(key),
            )
    ) {
        throw new MemoryPageToolRefusal("invalid", `A ${page.type} page already goes by "${title}"`);
    }
    const aliases = page.aliases.filter((alias) => nameKey(alias) !== key);
    const oldKey = nameKey(page.title);
    if (oldKey !== key && !aliases.some((alias) => nameKey(alias) === oldKey)) {
        aliases.push(page.title);
    }
    if (aliases.length > LIMITS.aliasesPerPage && aliases.length > page.aliases.length) {
        throw new MemoryPageToolRefusal(
            "invalid",
            `Keeping the old title would exceed the limit of ${LIMITS.aliasesPerPage} aliases per page`,
        );
    }
    const renamed: MemoryPage = { ...page, title, aliases, namedByUser: true };
    return { changes: { pages: [renamed] }, shown: renamed, flag: [] };
}

/** Replaces a live page's aliases with a bounded, distinct list that names no other live page of its type. */
function aliasedPage(
    records: PageToolRecords,
    { pageId, aliases }: Extract<StructuredMemoryPageTool, { kind: "aliases" }>,
): PageToolResult {
    const page = livePage(records, pageId, "given new aliases");
    if (aliases.length > LIMITS.aliasesPerPage) {
        throw new MemoryPageToolRefusal("invalid", `A page can have at most ${LIMITS.aliasesPerPage} aliases`);
    }
    const trimmed = aliases.map((alias) => alias.trim());
    const taken = new Set(
        records
            .pages()
            .filter((other) => other.id !== page.id && other.type === page.type && !trashed(other))
            .flatMap(pageNames),
    );
    const keys = new Set<string>();
    for (const alias of trimmed) {
        if (alias === "") {
            throw new MemoryPageToolRefusal("invalid", "An alias cannot be blank");
        }
        if (alias.length > LIMITS.labelChars) {
            throw new MemoryPageToolRefusal("invalid", `An alias can have at most ${LIMITS.labelChars} characters`);
        }
        const key = nameKey(alias);
        if (keys.has(key)) {
            throw new MemoryPageToolRefusal("invalid", `The alias "${alias}" is repeated`);
        }
        if (key === nameKey(page.title)) {
            throw new MemoryPageToolRefusal("invalid", `The alias "${alias}" matches the page's title`);
        }
        if (taken.has(key)) {
            throw new MemoryPageToolRefusal("invalid", `A ${page.type} page already goes by "${alias}"`);
        }
        keys.add(key);
    }
    if (trimmed.length === page.aliases.length && trimmed.every((alias, index) => alias === page.aliases[index])) {
        return { changes: {}, shown: page, flag: [] };
    }
    const aliased: MemoryPage = { ...page, aliases: trimmed, namedByUser: true };
    return { changes: { pages: [aliased] }, shown: aliased, flag: [] };
}

/**
 * `tool` over `records`, the chat as stored: what to write and what to show. A `MemoryPageToolRefusal`
 * says why it does not fit, and the scene page takes no tool at all. A trash of a trashed page and a
 * restore of a live one change nothing and show the page as it is; a purge takes only a trashed page. A
 * restored page is flagged by the route against the events as they stand now, since they may have been
 * retracted while it was away (`server/src/routes/structuredMemory.ts`). Restoring a name that now
 * collides with a live page is allowed: a merge can settle it. Rename and aliases preserve the person's
 * naming without a history entry or section flag; an identical title or valid alias list writes nothing.
 */
export function applyPageTool(
    records: PageToolRecords,
    tool: StructuredMemoryPageTool,
    stamp: EditStamp,
): PageToolResult {
    switch (tool.kind) {
        case "create": {
            const type = tool.type ?? "note";
            const key = nameKey(tool.title);
            if (records.pages().some((page) => page.type === type && !trashed(page) && pageNames(page).includes(key))) {
                throw new MemoryPageToolRefusal("invalid", `A ${type} page already goes by "${tool.title}"`);
            }
            const created = userCreatedPage(
                type,
                tool.title,
                [],
                [
                    {
                        heading: tool.heading,
                        body: tool.body,
                        provenance: [],
                        sources: [],
                        locked: false,
                        userCorrected: true,
                        updatedAt: stamp.now,
                    },
                ],
                stamp,
            );
            return { changes: { pages: [created] }, shown: created, flag: [] };
        }
        case "merge":
            return mergedPages(records, tool.sourceId, tool.targetId, stamp);
        case "split":
            return splitPages(records, tool, stamp);
        case "rename":
            return renamedPage(records, tool);
        case "aliases":
            return aliasedPage(records, tool);
    }
    const page = records.page(tool.pageId);
    if (!page) {
        throw new MemoryPageToolRefusal("gone", "Page not found");
    }
    if (page.type === "scene") {
        throw new MemoryPageToolRefusal("invalid", "The scene page takes no page tool");
    }
    switch (tool.kind) {
        case "trash": {
            if (trashed(page)) {
                return { changes: {}, shown: page, flag: [] };
            }
            const binned = { ...page, trashedAt: stamp.now };
            return { changes: { pages: [binned] }, shown: binned, flag: [] };
        }
        case "untrash": {
            if (!trashed(page)) {
                return { changes: {}, shown: page, flag: [] };
            }
            const { trashedAt, ...restored } = page;
            return { changes: { pages: [restored] }, shown: restored, flag: [restored.id] };
        }
        case "purge": {
            if (!trashed(page)) {
                throw new MemoryPageToolRefusal("invalid", "Only a page in the trash can be deleted for good");
            }
            return { changes: { remove: { pages: [page.id] } }, shown: null, flag: [] };
        }
    }
}
