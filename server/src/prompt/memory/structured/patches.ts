import { truncateCheckpointText as clampText } from "../../../../../shared/chatCheckpoints.ts";
import {
    PAGE_SLOT_SCHEMAS,
    ALL_PAGE_ENTRY_SLOTS,
    allowedProseSlots,
    allowedEntrySlots,
    isFreeHeadingPageType,
    isPageProseSlot,
    isPageEntrySlot,
    pageEntryKey,
    type MemoryPageEntry,
    type MemoryThread,
    MEMORY_PATCH_CONFLICTS,
    type MemoryEvent,
    type MemoryHistoryChangeKind,
    type MemoryPage,
    type MemoryPageType,
    type MemoryPatch,
    type MemoryReceipt,
    type MemoryRelationship,
    type MemoryRelationshipTarget,
    type MemorySection,
    memorySectionBudget,
    parseLegacyRelationshipLines,
    relationshipTargetKey,
    resolveRelationshipStandingHardCap,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import type { MemoryEventWrite } from "../../../data/memoryStore.ts";
import { type Admission, answerJson, readConfidence, readList } from "./analysis.ts";
import { applyCompactions, type Compaction } from "./compact.ts";
import {
    addLinks,
    addPage,
    changedSectionTexts,
    changeRelationship,
    changeEntry,
    entryWarning,
    changeSection,
    currentSectionLines,
    DISPUTED_LINE,
    disputedStanding,
    newScenePage,
    pageNamedInTexts,
    prepareMentionText,
    type PageChanges,
    type PagePlan,
    type PageStamp,
    PROMPT_TAKEN_BACK,
    receiptPages,
    relationshipTargetLabel,
    relationshipWarning,
    revertEntries,
    rewriteScene,
    sectionWarning,
    standsAsSection,
    type Warning,
    withSectionLines,
} from "./pages.ts";

/**
 * The patch call's rules, without any I/O: what it shows of its pages, what is kept of its answer, and
 * what that makes of the pages as they stand at the commit.
 *
 * - Lock and visibility refusals cancel the page's group, so a fact moved between two sections
 *   cannot lose one half of the move. Its warning names the cause and valid patches read `pageRefused`.
 *   Length refusals and entry target or capacity refusals affect only their own patch.
 *   Other pages still apply and the event commits: one page's refusal is no failure of the run.
 * - What the call showed is compared with the fresh page, by existence as well as by body, for every
 *   heading a patch names: a section deleted during the call cannot come back as new, and one added
 *   during it was never seen.
 * - An upsert of an existing section is a `change`. A `contradiction` keeps that kind, and below
 *   `contradictionConfidence`, where a missing confidence counts as 0, both values stay, marked disputed;
 *   over a section already disputed, the standing value stays with the newest challenger, never a third.
 *   The call shows the mark, and its rules say a body with one value settles it; a body that keeps the
 *   join keeps the mark (`changeSection`). Nothing is cut to fit: a body past `sectionBodyChars`, as
 *   answered or once joined, is refused.
 * - A body loses whole "(was: ...)" records before it is read (`withoutWasLines`): code writes the
 *   record from `was` once, so echoed history cannot accumulate or become current text.
 * - The model never sets what code owns: evidence, flags, locks, and history are `changeSection`'s.
 * - A patch may replace a `userCorrected` section: only a lock refuses it. The call shows the mark and its
 *   rules ask for a contradiction, and what such a patch does to the mark is `changeSection`'s.
 * - `maxChars` guides an upsert of a shown section near or past its budget. Admission uses `sectionBodyChars`.
 * - Character relationships are per-target upserts or deletes. Only relevant targets reach
 *   the prompt; omitted and locked targets stay unseen. A new target must name a live non-scene page
 *   other than the character. Standing text uses its own hard cap and never appends a `(was: ...)` line.
 * - List items were lines of a section before they were entries. An unlocked section left in an entry slot
 *   shows as the entries its first write makes of it, so a patch names one line and leaves the others.
 * - A page with no editable section and no room for a legal new one is refused `allLocked` before it
 *   spends any prompt budget. If every target is refused, no patch call is needed; the event still commits.
 * - What a person took back of a kept target reaches the call, so a reverted change is not proposed again.
 *   Its room comes first out of `promptPatchChars`, then editable bodies across all kept targets, then
 *   short locked excerpts for context. Code does not compare a patch with taken-back text: a change can
 *   come true later. Locked headings stay unseen for admission even when their excerpts fit.
 */

export { currentSectionLines };

/** An editable body with optional size guidance, a locked heading with a possible excerpt, or an empty prose slot. */
type PatchRowSection =
    | { heading: string; body: string; userCorrected?: true; disputed?: true; maxChars?: number }
    | { heading: string; locked: true; excerpt?: string }
    | { heading: string; empty: true };

/** What a person took back of a page: a section's text, or `deleted` for a deletion they undid. */
type PatchRowTakenBack =
    | { heading: string; entryLabel?: string; text: string }
    | { heading: string; entryLabel?: string; deleted: true }
    | { heading: "relationships"; targetPageId?: string; targetName?: string; text: string }
    | { heading: "relationships"; targetPageId?: string; targetName?: string; deleted: true };

export type PatchRowRelationship =
    | { targetPageId: string; targetTitle: string; standing: string; userCorrected?: true; disputed?: true }
    | { targetName: string; standing: string; userCorrected?: true; disputed?: true }
    | { targetPageId: string; targetTitle: string; locked: true; excerpt?: string }
    | { targetName: string; locked: true; excerpt?: string };

export type PatchRowEntry =
    | {
          slot: string;
          label: string;
          text: string;
          targetPageId?: string;
          targetTitle?: string;
          targetThreadId?: string;
          userCorrected?: true;
          disputed?: true;
      }
    | { slot: string; label: string; locked: true; excerpt?: string };

/** A page as the patch call lists it. */
export type PatchRow = {
    id: string;
    type: MemoryPageType;
    title: string;
    /** The analysis call's note of what changes on the page, at most `factChars` like its own clamp. */
    reason?: string;
    sections: PatchRowSection[];
    entries?: PatchRowEntry[];
    entriesNotShown?: { slot: string; label: string }[];
    relationships?: PatchRowRelationship[];
    relationshipsNotShown?: ({ targetPageId: string; targetTitle: string } | { targetName: string })[];
    /** The editable sections past the call's budget, by heading. */
    notShown: string[];
    /** The newest of what a person took back of the page, when there is any. */
    takenBack?: PatchRowTakenBack[];
};

/** What a patch call shows of its targets. */
export type ShownPages = {
    rows: PatchRow[];
    /** By page id then heading, the editable body shown; null for locked sections and omitted bodies. */
    seen: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
    /** By page id then target key, the shown standing; null for locked, filtered or omitted entries. */
    seenEntries?: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
    seenRelationships?: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
    /** Targets with no writable section or legal addition, or with editable bodies none of which fit. */
    refused: MemoryReceipt["refused"];
};

/** The patches and what bounding them cut, or why the answer cannot be used. */
export type ParsedPatches = { ok: true; patches: MemoryPatch[]; warnings: Warning[] } | { ok: false; error: string };

export type ShowTargetsContext = {
    pages?: readonly MemoryPage[];
    events?: readonly (Pick<
        MemoryEventWrite,
        "title" | "summary" | "participants" | "keyLines" | "stateChanges" | "knowledge" | "relationshipShifts"
    > &
        Partial<Pick<MemoryEventWrite, "openThreads">>)[];
    texts?: readonly string[];
};

/** A patch's effect once it is admitted: a null `body` removes the section. */
type SectionEdit = { heading: string; body: string | null; kind: MemoryHistoryChangeKind; disputed?: boolean };

type GroupEdit =
    | ({ isEntry?: false; isRelationship: false } & SectionEdit)
    | ({ isEntry: true; isRelationship: false } & Parameters<typeof changeEntry>[2])
    | {
          isEntry?: false;
          isRelationship: true;
          target: MemoryRelationshipTarget;
          standing: string | null;
          kind: MemoryHistoryChangeKind;
          disputed?: boolean;
      };

const entrySlotLocked = (page: Pick<MemoryPage, "sections">, slot: string): boolean =>
    page.sections.some(({ heading, locked }) => heading === slot && locked);

/** An unlocked old list section shows as the entries its first write turns it into (`changeEntry`). */
const effectivePageEntries = (page: MemoryPage): MemoryPageEntry[] =>
    withSectionLines(
        page.entries ?? [],
        page.sections.filter(({ heading, locked }) => !locked && isPageEntrySlot(page.type, heading)),
        () => "",
    );

/** Whether a target has an editable section or can add one under `resolveGroup`'s rules. */
export function writablePage(page: MemoryPage): boolean {
    if (isFreeHeadingPageType(page.type) || page.type === "scene") {
        return (
            page.sections.length === 0 ||
            page.sections.some(({ locked }) => !locked) ||
            page.sections.length < LIMITS.sectionsPerPage
        );
    }
    return (
        page.sections.some(({ heading, locked }) => isPageProseSlot(page.type, heading) && !locked) ||
        (page.sections.length < LIMITS.sectionsPerPage &&
            allowedProseSlots(page.type).some((slot) => !page.sections.some(({ heading }) => heading === slot))) ||
        (PAGE_SLOT_SCHEMAS[page.type].hasRelationships &&
            (page.relationships !== undefined
                ? page.relationships.some(({ locked }) => !locked) ||
                  page.relationships.length < LIMITS.relationshipsPerPage
                : !page.sections.some(({ heading, locked }) => heading === "relationships" && locked))) ||
        allowedEntrySlots(page.type).some(
            (slot) =>
                !entrySlotLocked(page, slot) &&
                ((page.entries?.length ?? 0) < LIMITS.entriesPerPage ||
                    page.entries?.some((entry) => entry.slot === slot && !entry.locked)),
        )
    );
}

type EffectiveRelationship = Pick<MemoryRelationship, "target" | "standing" | "locked" | "userCorrected" | "disputed">;

type PageRelationships = {
    entries: readonly EffectiveRelationship[];
    legacyLocked: boolean;
};

/** Legacy unlocked sections expose the same target entries that the first relationship write will convert. */
function effectivePageRelationships(
    page: MemoryPage,
    livePages: readonly Pick<MemoryPage, "id" | "title" | "aliases">[],
): PageRelationships | null {
    if (!PAGE_SLOT_SCHEMAS[page.type].hasRelationships) return null;
    if (page.relationships !== undefined) return { entries: page.relationships, legacyLocked: false };
    const legacy = page.sections.find(({ heading }) => heading === "relationships");
    if (legacy?.locked) return { entries: [], legacyLocked: true };
    return {
        entries: legacy
            ? parseLegacyRelationshipLines(legacy.body, livePages, page.id)
                  .slice(0, LIMITS.relationshipsPerPage)
                  .map(({ target, standing }) => ({
                      target,
                      standing,
                      locked: false,
                      userCorrected: legacy.userCorrected,
                      disputed: legacy.disputed,
                  }))
            : [],
        legacyLocked: false,
    };
}

/** A pending target can apply only to a live non-scene page that accepts a section edit or addition. */
export function actionablePatchPage(page: MemoryPage | undefined): page is MemoryPage {
    return page !== undefined && page.trashedAt === undefined && page.type !== "scene" && writablePage(page);
}

/** The threshold for upsert size guidance and the target length for compaction. */
export function sectionTargetChars(budget: number): number {
    return Math.floor(budget * 0.85);
}

/**
 * Pending targets in storage order, then this window's targets, each page at its first naming. Only
 * pending targets need a live non-scene page; the window may be creating its page now. Its candidate
 * wins, with all reasons joined oldest first. Without pending targets the plan stays exactly as given.
 */
export function mergePatchTargets(
    earlier: readonly NonNullable<MemoryEvent["pendingPatch"]>[],
    pages: readonly MemoryPage[],
    targets: PagePlan["targets"] = [],
): PagePlan["targets"] {
    if (earlier.length === 0) return targets;
    const live = new Map(
        pages.filter((page) => page.trashedAt === undefined && page.type !== "scene").map((page) => [page.id, page]),
    );
    const merged = new Map<string, PagePlan["targets"][number]>();
    const add = ({ page, candidate }: PagePlan["targets"][number]) => {
        const reason = [merged.get(page.id)?.candidate.reason, candidate.reason.trim()].filter(Boolean).join("\n");
        merged.set(page.id, { page, candidate: { ...candidate, reason } });
    };
    for (const pending of earlier) {
        for (const { pageId, reason } of pending.targets) {
            const page = live.get(pageId);
            if (page) add({ page, candidate: { targetId: pageId, reason: reason ?? "", confidence: 1 } });
        }
    }
    for (const target of targets) add(target);
    return [...merged.values()].map(({ page, candidate }) => ({
        page,
        candidate: { ...candidate, reason: clampText(candidate.reason, LIMITS.factChars) },
    }));
}

/**
 * Mention ranking uses hints, separate from the event and evidence the model receives. Restored
 * events can exceed today's field limits. Keep one patch budget each for the newest event text
 * and transcript text. Direct page and thread references still cover the whole batch.
 */
function patchMentions({ events = [], texts = [] }: ShowTargetsContext = {}) {
    const mentions: ReturnType<typeof prepareMentionText>[] = [];
    let room: number = LIMITS.promptPatchChars;
    const add = (text: string, limit: number) => {
        if (!text || room === 0) return;
        const bounded = clampText(text, Math.min(room, limit));
        room -= bounded.length;
        if (bounded) mentions.push(prepareMentionText(bounded));
    };
    for (let i = events.length - 1; i >= 0 && room > 0; --i) {
        const event = events[i];
        add(event.title, LIMITS.eventTitleChars);
        add(event.summary, LIMITS.eventSummaryChars);
        for (const { text } of event.keyLines) add(text, LIMITS.keyLineChars);
        for (const { before, after, quote } of event.stateChanges) {
            add(before, LIMITS.factChars);
            add(after, LIMITS.factChars);
            add(quote, LIMITS.keyLineChars);
        }
        for (const { fact } of event.knowledge) add(fact, LIMITS.factChars);
        for (const { direction, note } of event.relationshipShifts) {
            add(direction, LIMITS.labelChars);
            add(note, LIMITS.factChars);
        }
    }
    room = LIMITS.promptPatchChars;
    for (let i = texts.length - 1; i >= 0 && room > 0; --i) add(texts[i], LIMITS.promptPatchChars);
    return mentions;
}

/**
 * The patch call's list. Targets with no editable section or legal addition are refused `allLocked`
 * before charging anything. What a person took back of kept targets comes first out of `promptPatchChars`,
 * at most `PROMPT_TAKEN_BACK` rows a page, newest first. Editable bodies then show whole or not at all,
 * across all targets in order; those that do not fit go under `notShown`. Shown non-scene bodies at or
 * above `sectionTargetChars` list their budget as `maxChars` unless disputed or user-corrected.
 * A target with editable bodies, none of which fit, is refused `overBudget`, even if it could add a
 * section. Each kept target's candidate `reason`, at most `factChars`, then shows if it fits, so it
 * never costs a page a body.
 * Locked sections use the remaining room for excerpts of at most `promptSectionSummaryChars`, or just
 * their headings if an excerpt does not fit; their `seen` entries are always null. Rows keep page section
 * order, then empty prose slots. A page with no editable sections but room for a legal addition
 * stays in the list. Character relationships use the same budget after sections, filtered to targets
 * named by the events or mentioned in context; without events, every target is relevant. Unlocked
 * legacy relationship sections expose virtual targets until a relationship patch converts them, and legacy
 * list sections their lines as entries until an entry patch does.
 */
export function showTargets(targets: PagePlan["targets"], context?: ShowTargetsContext): ShownPages {
    const rows: PatchRow[] = [];
    const seen = new Map<string, Map<string, string | null>>();
    const seenRelationships = new Map<string, Map<string, string | null>>();
    const seenEntries = new Map<string, Map<string, string | null>>();
    if (!targets.length) return { rows, seen, seenRelationships, seenEntries, refused: [] };
    const livePageMap = new Map(
        [...(context?.pages ?? []), ...targets.map(({ page }) => page)]
            .filter((page) => page.trashedAt === undefined && page.type !== "scene")
            .map((page) => [page.id, page]),
    );
    const livePages = [...livePageMap.values()];
    const titles = new Map(
        livePages.filter((page) => page.contextMode !== "never").map(({ id, title }) => [id, title]),
    );
    const relevantPageIds = new Set([
        ...(context?.events ?? []).flatMap((event) => [
            ...event.participants,
            ...event.relationshipShifts.flatMap(({ from, to }) => [from, to]),
            ...event.stateChanges.map(({ pageId }) => pageId),
            ...event.knowledge.flatMap(({ pageId, knowers }) => [pageId, ...(knowers ?? [])]),
        ]),
        ...targets.map(({ page }) => page.id),
    ]);
    const relevantThreadIds = new Set(
        (context?.events ?? []).flatMap((event) => [
            ...(event.openThreads?.close ?? []),
            ...(event.openThreads?.transitions ?? []).map(({ threadId }) => threadId),
        ]),
    );
    const mentions = patchMentions(context);
    const relationshipStates = new Map<string, PageRelationships & { relevant: EffectiveRelationship[] }>();
    const orderedEntries = new Map<string, MemoryPageEntry[]>();
    for (const { page, candidate } of targets) {
        const texts = [...mentions, prepareMentionText(clampText(candidate.reason, LIMITS.factChars))];
        const state = effectivePageRelationships(page, livePages);
        if (state) {
            const relevant = state.entries.filter(({ target }) => {
                if (context?.events === undefined) return true;
                return target.kind === "page"
                    ? relevantPageIds.has(target.pageId) ||
                          pageNamedInTexts(
                              livePageMap.get(target.pageId) ?? { title: target.fallbackName ?? "", aliases: [] },
                              texts,
                          )
                    : pageNamedInTexts({ title: target.name, aliases: [] }, texts);
            });
            relationshipStates.set(page.id, { ...state, relevant });
        }
        const entryRelevant = ({ targetPageId, targetThreadId, label }: MemoryPageEntry) =>
            !!(targetPageId && relevantPageIds.has(targetPageId)) ||
            !!(
                targetThreadId &&
                (relevantThreadIds.has(targetThreadId) || texts.some(({ text }) => text.includes(targetThreadId)))
            ) ||
            pageNamedInTexts({ title: label, aliases: [] }, texts);
        const entries = effectivePageEntries(page)
            .filter((entry) => isPageEntrySlot(page.type, entry.slot))
            .map((entry) => ({
                entry: entrySlotLocked(page, entry.slot) ? { ...entry, locked: true } : entry,
                relevant: entryRelevant(entry),
            }))
            .sort(
                (a, b) =>
                    Number(b.entry.slot === "condition") - Number(a.entry.slot === "condition") ||
                    Number(b.relevant) - Number(a.relevant) ||
                    Number(a.entry.locked) - Number(b.entry.locked) ||
                    b.entry.updatedAt - a.entry.updatedAt,
            );
        orderedEntries.set(
            page.id,
            entries.map(({ entry }) => entry),
        );
    }
    const showSection = (page: MemoryPage, section: MemorySection) =>
        isPageEntrySlot(page.type, section.heading) ||
        (PAGE_SLOT_SCHEMAS[page.type].hasRelationships && section.heading === "relationships")
            ? section.locked
            : standsAsSection(page, section);
    const targetFields = (target: MemoryRelationshipTarget) =>
        target.kind === "page"
            ? { targetPageId: target.pageId, targetTitle: relationshipTargetLabel(target, titles) }
            : { targetName: target.name };
    const refused: MemoryReceipt["refused"] = [];
    const writable = targets.filter(({ page, candidate }) => {
        if (writablePage(page)) return true;
        refused.push({ candidate, refusal: "allLocked" });
        return false;
    });
    let room = LIMITS.promptPatchChars;
    const takenBack = new Map<string, PatchRowTakenBack[]>();
    for (const { page } of writable) {
        const listed = revertEntries(page).slice(0, PROMPT_TAKEN_BACK);
        takenBack.set(
            page.id,
            listed.flatMap((entry): PatchRowTakenBack[] => {
                const { heading, before } = entry;
                if (entry.entryId !== undefined) {
                    const item =
                        entry.entryBefore ??
                        page.entries?.find((item) => item.id === entry.entryId) ??
                        page.history.findLast((row) => row.entryId === entry.entryId && row.entryBefore)?.entryBefore;
                    const entryLabel = item?.label;
                    const text = entry.entryBefore
                        ? clampText(entry.entryBefore.text, LIMITS.promptSectionSummaryChars)
                        : null;
                    const charge = heading.length + (entryLabel?.length ?? 0) + (text?.length ?? 0);
                    if (charge > room) return [];
                    room -= charge;
                    return [
                        text === null
                            ? { heading, ...(entryLabel ? { entryLabel } : {}), deleted: true }
                            : { heading, ...(entryLabel ? { entryLabel } : {}), text },
                    ];
                }
                if (entry.relationshipId !== undefined) {
                    const target =
                        entry.relationshipBefore?.target ??
                        page.relationships?.find((rel) => rel.id === entry.relationshipId)?.target ??
                        page.history.findLast(
                            (history) => history.relationshipId === entry.relationshipId && history.relationshipBefore,
                        )?.relationshipBefore?.target;
                    const fields =
                        target?.kind === "page"
                            ? { targetPageId: target.pageId }
                            : target?.kind === "name"
                              ? { targetName: target.name }
                              : {};
                    const text = entry.relationshipBefore
                        ? clampText(entry.relationshipBefore.standing, LIMITS.promptSectionSummaryChars)
                        : null;
                    const charge =
                        heading.length +
                        (target?.kind === "page"
                            ? target.pageId.length
                            : target?.kind === "name"
                              ? target.name.length
                              : 0) +
                        (text?.length ?? 0);
                    if (charge > room) return [];
                    room -= charge;
                    return [
                        text === null
                            ? { heading: "relationships", ...fields, deleted: true }
                            : { heading: "relationships", ...fields, text },
                    ];
                }
                const shown = clampText(heading, LIMITS.labelChars);
                const text = before && clampText(before.body, LIMITS.promptSectionSummaryChars);
                const charge = shown.length + (text?.length ?? 0);
                if (charge > room) {
                    return [];
                }
                room -= charge;
                return [text === null ? { heading: shown, deleted: true } : { heading: shown, text }];
            }),
        );
    }
    for (const { page, candidate } of writable) {
        const headings = new Map<string, string | null>();
        const relState = relationshipStates.get(page.id);
        const seenRels = new Map<string, string | null>();
        if (relState && !relState.legacyLocked) {
            for (const entry of relState.entries) seenRels.set(relationshipTargetKey(entry.target), null);
        }
        let editable = 0;
        let shown = 0;
        for (const section of page.sections) {
            const { heading, body, locked } = section;
            if (!showSection(page, section)) continue;
            if (relState && !relState.legacyLocked && heading === "relationships") continue;
            headings.set(heading, null);
            if (locked) continue;
            editable++;
            if (body.length <= room) {
                room -= body.length;
                headings.set(heading, body);
                shown++;
            }
        }
        if (relState && !relState.legacyLocked) {
            for (const entry of relState.relevant) {
                if (entry.locked) continue;
                editable++;
                if (entry.standing.length <= room) {
                    room -= entry.standing.length;
                    seenRels.set(relationshipTargetKey(entry.target), entry.standing);
                    shown++;
                }
            }
        }
        const seenItems = new Map<string, string | null>();
        for (const entry of orderedEntries.get(page.id) ?? []) {
            const key = pageEntryKey(entry.slot, entry.label);
            seenItems.set(key, null);
            if (entry.locked) continue;
            editable++;
            if (entry.text.length <= room) {
                room -= entry.text.length;
                seenItems.set(key, entry.text);
                shown++;
            }
        }
        if (editable > 0 && shown === 0) {
            refused.push({ candidate, refusal: "overBudget" });
            continue;
        }
        seen.set(page.id, headings);
        if (allowedEntrySlots(page.type).length > 0) seenEntries.set(page.id, seenItems);
        if (relState && !relState.legacyLocked) seenRelationships.set(page.id, seenRels);
    }
    const reasons = new Map<string, string>();
    for (const { page, candidate } of writable) {
        const reason = clampText(candidate.reason.trim(), LIMITS.factChars);
        if (seen.has(page.id) && reason !== "" && reason.length <= room) {
            room -= reason.length;
            reasons.set(page.id, reason);
        }
    }
    for (const { page } of writable) {
        const { id, type, title } = page;
        const headings = seen.get(id);
        if (!headings) continue;
        const relState = relationshipStates.get(id);
        const sections: PatchRowSection[] = [];
        const notShown: string[] = [];
        for (const section of page.sections) {
            const { heading, body, locked, userCorrected, disputed } = section;
            if (!showSection(page, section)) continue;
            if (relState && !relState.legacyLocked && heading === "relationships") continue;
            if (locked) {
                const excerpt = clampText(body, LIMITS.promptSectionSummaryChars);
                if (excerpt.length <= room) {
                    room -= excerpt.length;
                    sections.push({ heading, locked: true, excerpt });
                } else {
                    sections.push({ heading, locked: true });
                }
            } else if (headings.get(heading) !== null) {
                const maxChars = memorySectionBudget(type, 0, heading);
                sections.push({
                    heading,
                    body,
                    ...(userCorrected ? { userCorrected } : {}),
                    ...(disputed ? { disputed } : {}),
                    ...(type !== "scene" && !userCorrected && !disputed && body.length >= sectionTargetChars(maxChars)
                        ? { maxChars }
                        : {}),
                });
            } else {
                notShown.push(heading);
            }
        }
        const slots = PAGE_SLOT_SCHEMAS[type].sceneOwned ? [] : allowedProseSlots(type);
        for (const heading of slots.filter((slot) => !headings.has(slot))) {
            sections.push({ heading, empty: true });
        }
        const taken = takenBack.get(id) ?? [];
        const reason = reasons.get(id);
        const relationships: PatchRowRelationship[] = [];
        const relationshipsNotShown: NonNullable<PatchRow["relationshipsNotShown"]> = [];
        if (relState && !relState.legacyLocked) {
            const seenRels = seenRelationships.get(id)!;
            for (const entry of relState.relevant) {
                const fields = targetFields(entry.target);
                if (entry.locked) {
                    const excerpt = clampText(entry.standing, LIMITS.promptSectionSummaryChars);
                    const fits = excerpt.length <= room;
                    if (fits) room -= excerpt.length;
                    relationships.push({ ...fields, locked: true, ...(fits ? { excerpt } : {}) });
                } else if (seenRels.get(relationshipTargetKey(entry.target)) === entry.standing) {
                    relationships.push({
                        ...fields,
                        standing: entry.standing,
                        ...(entry.userCorrected ? { userCorrected: true } : {}),
                        ...(entry.disputed ? { disputed: true } : {}),
                    });
                } else {
                    relationshipsNotShown.push(fields);
                }
            }
        }
        const entries: PatchRowEntry[] = [];
        const entriesNotShown: NonNullable<PatchRow["entriesNotShown"]> = [];
        for (const entry of orderedEntries.get(id) ?? []) {
            const { slot, label, text, targetPageId, targetThreadId, userCorrected, disputed } = entry;
            if (entry.locked) {
                const excerpt = clampText(text, LIMITS.promptSectionSummaryChars);
                const fits = excerpt.length <= room;
                if (fits) room -= excerpt.length;
                entries.push({ slot, label, locked: true, ...(fits ? { excerpt } : {}) });
            } else if (seenEntries.get(id)?.get(pageEntryKey(slot, label)) === text) {
                const targetTitle = targetPageId ? titles.get(targetPageId) : undefined;
                entries.push({
                    slot,
                    label,
                    text,
                    ...(targetPageId ? { targetPageId, ...(targetTitle ? { targetTitle } : {}) } : {}),
                    ...(targetThreadId ? { targetThreadId } : {}),
                    ...(userCorrected ? { userCorrected: true } : {}),
                    ...(disputed ? { disputed: true } : {}),
                });
            } else entriesNotShown.push({ slot, label });
        }
        rows.push({
            id,
            type,
            title,
            ...(reason ? { reason } : {}),
            sections,
            ...(allowedEntrySlots(type).length > 0 ? { entries } : {}),
            ...(entriesNotShown.length ? { entriesNotShown } : {}),
            ...(relState && !relState.legacyLocked ? { relationships } : {}),
            ...(relationshipsNotShown.length > 0 ? { relationshipsNotShown } : {}),
            notShown,
            ...(taken.length > 0 ? { takenBack: taken } : {}),
        });
    }
    return { rows, seen, seenRelationships, seenEntries, refused };
}

/** Reads only whole-value upserts and deletes. */
function readPatch(value: unknown): MemoryPatch | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const { pageId, was } = value;
    const op = value.op === "upsert" || value.op === "delete" ? value.op : undefined;
    if (typeof pageId !== "string" || typeof value.heading !== "string" || value.heading.trim() === "" || !op) {
        return undefined;
    }
    const heading = value.heading.trim();
    const isKnownEntrySlot = (ALL_PAGE_ENTRY_SLOTS as readonly string[]).includes(heading);
    let entryLabel: string | undefined;
    let targetThreadId: string | undefined;
    if (value.entryLabel !== undefined) {
        if (!isKnownEntrySlot || typeof value.entryLabel !== "string" || !value.entryLabel.trim()) return undefined;
        entryLabel = clampText(value.entryLabel.trim(), LIMITS.labelChars);
    }
    if (value.targetThreadId !== undefined) {
        if (
            !isKnownEntrySlot ||
            typeof value.targetThreadId !== "string" ||
            !value.targetThreadId.trim() ||
            value.targetThreadId.trim().length > LIMITS.idChars
        )
            return undefined;
        targetThreadId = value.targetThreadId.trim();
    }
    let targetPageId: string | undefined;
    let targetName: string | undefined;
    if ("targetPageId" in value && value.targetPageId !== undefined) {
        if (typeof value.targetPageId !== "string" || value.targetPageId.trim() === "") return undefined;
        targetPageId = clampText(value.targetPageId.trim(), LIMITS.idChars);
    }
    if ("targetName" in value && value.targetName !== undefined) {
        if (typeof value.targetName !== "string" || value.targetName.trim() === "") return undefined;
        targetName = clampText(value.targetName.trim(), LIMITS.labelChars);
    }
    if (targetPageId !== undefined && targetName !== undefined) return undefined;
    if (targetPageId !== undefined && heading !== "relationships" && !isKnownEntrySlot) return undefined;
    if (targetName !== undefined && heading !== "relationships") return undefined;
    const isEntry =
        isKnownEntrySlot &&
        (entryLabel !== undefined ||
            targetThreadId !== undefined ||
            targetPageId !== undefined ||
            (value.body === undefined && typeof value.text === "string"));
    const rawBody =
        typeof value.body === "string"
            ? value.body
            : heading === "relationships" && typeof value.standing === "string"
              ? value.standing
              : isKnownEntrySlot && value.body === undefined && typeof value.text === "string"
                ? value.text
                : undefined;
    const conflict = MEMORY_PATCH_CONFLICTS.find((entry) => entry === value.conflict);
    const confidence = readConfidence(value.confidence);
    return {
        pageId: clampText(pageId, LIMITS.idChars),
        heading: clampText(heading, LIMITS.labelChars),
        op,
        ...(targetPageId ? { targetPageId } : {}),
        ...(targetName ? { targetName } : {}),
        ...(entryLabel ? { entryLabel } : {}),
        ...(targetThreadId ? { targetThreadId } : {}),
        // A run keeps this, so it is bounded, but a body too long must still read as too long
        // (`resolveGroup`), even where the cut would split a surrogate pair and lose a unit. The
        // Prose loses "(was: ...)" lines first; entries keep the submitted length for their own limit.
        ...(rawBody !== undefined
            ? { body: clampText(isEntry ? rawBody : withoutWasLines(rawBody), LIMITS.sectionBodyChars + 2) }
            : {}),
        ...(conflict ? { conflict } : {}),
        ...(typeof was === "string" ? { was: clampText(was, LIMITS.factChars) } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
    };
}

/**
 * A patch call's answer as bounded patches (`answerJson`). An answer that is not JSON, or has no
 * `patches` list, cannot be used, and the error says which; a malformed element is left out and counted,
 * and one past `patchesPerCall` is not read. `upsert` supplies the whole new section body; `delete`
 * removes it. Historical line operations are not admitted.
 */
export function parsePatches(text: string): ParsedPatches {
    const json = answerJson(text);
    if (!json.ok) {
        return { ok: false, error: `The model's answer is not valid JSON: ${json.error}` };
    }
    const parsed = json.value;
    if (!isPlainObject(parsed) || !Array.isArray(parsed.patches)) {
        return { ok: false, error: 'The model\'s answer has no valid "patches" list' };
    }
    const warnings: Warning[] = [];
    return {
        ok: true,
        patches: readList("patches", parsed.patches, LIMITS.patchesPerCall, readPatch, warnings),
        warnings,
    };
}

/**
 * The replaced value alone: a model often answers the whole old body as `was`, its own `(was: ...)` line
 * or a disputed join's `[disputed]` line included, and wrapping that again would nest one line inside the
 * next on every change, or keep a settled section reading as disputed. The page's history keeps the
 * whole old body, so what is cut here is not lost.
 */
function replacedValue(was: string | undefined): string {
    const text = was ?? "";
    const cuts = [text.indexOf("(was:"), text.indexOf(DISPUTED_LINE)].filter((index) => index !== -1);
    return (cuts.length === 0 ? text : text.slice(0, Math.min(...cuts))).trim();
}

/** `body` without its "(was: ...)" records, trimmed, so only code adds history. */
function withoutWasLines(body: string): string {
    return currentSectionLines(body).join("\n").trim();
}

/**
 * What an upsert makes of `section`, or `sectionTooLong` when a joined body would not fit. `keepsWas` is
 * false for a section whose every change replaces it whole, where the line would only repeat the last
 * turn: the page's history still holds the old body.
 */
function upsertOver(section: MemorySection, patch: MemoryPatch, body: string, keepsWas: boolean): SectionEdit | string {
    const { heading, conflict, confidence } = patch;
    const disputed = conflict === "contradiction" && (confidence ?? 0) < LIMITS.contradictionConfidence;
    const was = keepsWas ? replacedValue(patch.was) : "";
    const joined = disputed
        ? `${disputedStanding(section.body)}\n${DISPUTED_LINE} ${body}`
        : was === ""
          ? body
          : `${body}\n(was: ${was})`;
    if (joined.length > LIMITS.sectionBodyChars) {
        return "sectionTooLong";
    }
    const kind = conflict === "contradiction" ? "contradiction" : "change";
    return { heading, body: joined, kind, ...(disputed ? { disputed } : {}) };
}

/** Standard slots whose body holds only the present value. */
const PRESENT_ONLY_SLOTS: ReadonlySet<string> = new Set(["currentState", "condition"]);

/** Each of `group`, one page's patches in order, as an edit of `page`, or as the code that refuses it. */
function resolveGroup(
    page: MemoryPage,
    group: readonly MemoryPatch[],
    shown: ReadonlyMap<string, string | null>,
    seenRels: ReadonlyMap<string, string | null>,
    livePageMap: ReadonlyMap<string, MemoryPage>,
    relationshipHardCap: number,
    seenEntries: ReadonlyMap<string, string | null>,
    liveThreadIds?: ReadonlySet<string>,
): (GroupEdit | string)[] {
    const relState = effectivePageRelationships(page, [...livePageMap.values()]);
    const effectiveRels = relState?.entries ?? [];
    const effectiveEntries = effectivePageEntries(page);
    const outcomes = group.map((patch): GroupEdit | string => {
        const { heading, op } = patch;
        if (op !== "upsert" && op !== "delete") return "malformed";
        if (isPageEntrySlot(page.type, heading)) {
            if (entrySlotLocked(page, heading)) return "lockedSection";
            if (
                !patch.entryLabel?.trim() ||
                patch.entryLabel.length > LIMITS.labelChars ||
                patch.targetName !== undefined
            )
                return "invalidEntryTarget";
            if (
                patch.targetPageId !== undefined &&
                (patch.targetPageId === page.id || !livePageMap.has(patch.targetPageId))
            )
                return "invalidEntryTarget";
            if (
                patch.targetThreadId !== undefined &&
                (!patch.targetThreadId.trim() || (liveThreadIds && !liveThreadIds.has(patch.targetThreadId)))
            )
                return "invalidEntryTarget";
            const key = pageEntryKey(heading, patch.entryLabel);
            const existing = effectiveEntries.find((entry) => pageEntryKey(entry.slot, entry.label) === key);
            if (existing?.locked) return "lockedSection";
            if (existing ? seenEntries.get(key) !== existing.text : seenEntries.has(key) || op === "delete")
                return "unseenSection";
            const target = {
                slot: heading,
                label: patch.entryLabel.trim(),
                ...((patch.targetPageId ?? existing?.targetPageId)
                    ? { targetPageId: patch.targetPageId ?? existing?.targetPageId }
                    : {}),
                ...((patch.targetThreadId ?? existing?.targetThreadId)
                    ? { targetThreadId: patch.targetThreadId ?? existing?.targetThreadId }
                    : {}),
            };
            if (op === "delete") return { isEntry: true, isRelationship: false, target, text: null, kind: "delete" };
            const text = withoutWasLines(patch.body ?? "");
            if (!text) return "emptyBody";
            if ((patch.body ?? "").length > LIMITS.entryTextHardChars) return "entryTooLong";
            const disputed =
                !!existing &&
                patch.conflict === "contradiction" &&
                (patch.confidence ?? 0) < LIMITS.contradictionConfidence;
            const joined = disputed ? `${disputedStanding(existing!.text)}\n${DISPUTED_LINE} ${text}` : text;
            if (joined.length > LIMITS.sectionBodyChars) return "entryTooLong";
            return {
                isEntry: true,
                isRelationship: false,
                target,
                text: joined,
                kind: existing ? (patch.conflict === "contradiction" ? "contradiction" : "change") : "create",
                ...(disputed ? { disputed } : {}),
            };
        }
        if (patch.entryLabel !== undefined || patch.targetThreadId !== undefined) return "invalidEntryTarget";
        if (PAGE_SLOT_SCHEMAS[page.type].hasRelationships && heading === "relationships") {
            if (relState?.legacyLocked) return "lockedSection";
            if ((patch.targetPageId !== undefined) === (patch.targetName !== undefined))
                return "invalidRelationshipTarget";
            if (patch.targetPageId === page.id) return "invalidRelationshipTarget";
            const requestedTarget: MemoryRelationshipTarget =
                patch.targetPageId !== undefined
                    ? { kind: "page", pageId: patch.targetPageId }
                    : { kind: "name", name: patch.targetName! };
            const key = relationshipTargetKey(requestedTarget);
            const existing = effectiveRels.find((entry) => relationshipTargetKey(entry.target) === key);
            let target = requestedTarget;
            if (target.kind === "page") {
                const fallbackName =
                    livePageMap.get(target.pageId)?.title ??
                    (existing?.target.kind === "page" ? existing.target.fallbackName : undefined);
                target = { ...target, ...(fallbackName ? { fallbackName } : {}) };
            } else if (existing) {
                target = existing.target;
            }
            if (existing?.locked) return "lockedSection";
            if (existing ? seenRels.get(key) !== existing.standing : seenRels.has(key) || op === "delete")
                return "unseenSection";
            if (!existing && (target.kind === "name" || !livePageMap.has(target.pageId)))
                return "invalidRelationshipTarget";
            if (op === "delete")
                return { isRelationship: true, target: existing!.target, standing: null, kind: "delete" };
            const rawStanding = patch.body ?? "";
            const standing = withoutWasLines(rawStanding);
            if (standing === "") return "emptyBody";
            if (rawStanding.length > relationshipHardCap) return "relationshipTooLong";
            if (existing) {
                const disputed =
                    patch.conflict === "contradiction" && (patch.confidence ?? 0) < LIMITS.contradictionConfidence;
                const joined = disputed
                    ? `${disputedStanding(existing.standing)}\n${DISPUTED_LINE} ${standing}`
                    : standing;
                if (joined.length > LIMITS.sectionBodyChars) return "relationshipTooLong";
                return {
                    isRelationship: true,
                    target,
                    standing: joined,
                    kind: patch.conflict === "contradiction" ? "contradiction" : "change",
                    ...(disputed ? { disputed } : {}),
                };
            }
            return { isRelationship: true, target, standing, kind: "create" };
        }
        if (patch.targetPageId !== undefined || patch.targetName !== undefined) return "invalidRelationshipTarget";
        const section = page.sections.find((entry) => entry.heading === heading);
        if (section?.locked) {
            return "lockedSection";
        }
        if (section ? shown.get(heading) !== section.body : shown.has(heading) || op === "delete") {
            return "unseenSection";
        }
        if (op === "delete") {
            return { isRelationship: false, heading, body: null, kind: "delete" };
        }
        if (!section && !isFreeHeadingPageType(page.type) && !isPageProseSlot(page.type, heading)) {
            return "notASlot";
        }
        const body = withoutWasLines(patch.body ?? "");
        if (body === "") {
            return "emptyBody";
        }
        // The length as answered: `readPatch` cuts an oversized body to just past the limit, and the
        // trim here must not bring that cut under it.
        if ((patch.body ?? "").length > LIMITS.sectionBodyChars) {
            return "sectionTooLong";
        }
        // Standard present-state slots keep no replaced value; free headings retain their history.
        const keepsWas = isFreeHeadingPageType(page.type) || !PRESENT_ONLY_SLOTS.has(heading);
        const edit = section ? upsertOver(section, patch, body, keepsWas) : { heading, body, kind: "create" as const };
        return typeof edit === "string" ? edit : { isRelationship: false, ...edit };
    });
    const handled = new Set<string>();
    const handledEntryKeys = new Set<string>();
    const handledRelKeys = new Set<string>();
    for (let index = 0; index < outcomes.length; index++) {
        const edit = outcomes[index];
        if (typeof edit === "string") continue;
        const keys = edit.isEntry ? handledEntryKeys : edit.isRelationship ? handledRelKeys : handled;
        const key = edit.isEntry
            ? pageEntryKey(edit.target.slot, edit.target.label)
            : edit.isRelationship
              ? relationshipTargetKey(edit.target)
              : edit.heading;
        if (keys.has(key))
            outcomes[index] = edit.isEntry
                ? "duplicateEntry"
                : edit.isRelationship
                  ? "duplicateRelationship"
                  : "duplicateHeading";
        else keys.add(key);
    }
    // Only admitted deletes make room, and refused writes reserve neither a key nor capacity. The first
    // write in a slot brings in the lines of its old section, which count from there.
    const deletedKeys = new Set(
        outcomes.flatMap((edit) =>
            typeof edit !== "string" && edit.isEntry && edit.text === null
                ? pageEntryKey(edit.target.slot, edit.target.label)
                : [],
        ),
    );
    let entryCount = 0;
    const oldLines = new Map<string, number>();
    for (const entry of effectiveEntries) {
        if (deletedKeys.has(pageEntryKey(entry.slot, entry.label))) continue;
        if (page.entries?.includes(entry)) entryCount++;
        else oldLines.set(entry.slot, (oldLines.get(entry.slot) ?? 0) + 1);
    }
    let relCount =
        effectiveRels.length -
        outcomes.filter((edit) => typeof edit !== "string" && edit.isRelationship && edit.standing === null).length;
    const admitted = outcomes.map((edit): GroupEdit | string => {
        if (typeof edit === "string") return edit;
        if (edit.isEntry) {
            const { slot } = edit.target;
            const added = (oldLines.get(slot) ?? 0) + Number(edit.kind === "create");
            if (added > 0 && entryCount + added > LIMITS.entriesPerPage) return "tooManyEntries";
            entryCount += added;
            oldLines.delete(slot);
        } else if (edit.isRelationship && edit.kind === "create") {
            if (relCount >= LIMITS.relationshipsPerPage) return "tooManyRelationships";
            relCount++;
        }
        return edit;
    });
    const deletedHeadings = new Set<string>();
    const convertedSlots = new Set<string>();
    for (const edit of admitted) {
        if (typeof edit === "string") continue;
        if (edit.isEntry) convertedSlots.add(edit.target.slot);
        else if (edit.isRelationship) {
            if (page.relationships === undefined && PAGE_SLOT_SCHEMAS[page.type].hasRelationships)
                convertedSlots.add("relationships");
        } else if (edit.body === null) deletedHeadings.add(edit.heading);
    }
    // Only surviving writes remove legacy sections; count each removed section once.
    let sections = page.sections.filter(
        ({ heading, locked }) => !deletedHeadings.has(heading) && (locked || !convertedSlots.has(heading)),
    ).length;
    return admitted.map((edit) => {
        if (typeof edit !== "string" && !edit.isEntry && !edit.isRelationship && edit.kind === "create") {
            if (sections >= LIMITS.sectionsPerPage) return "tooManySections";
            sections++;
        }
        return edit;
    });
}

/** A relationship conversion removes the legacy section; either standing relationships or section text keep a page. */
function emptiesPage(page: MemoryPage, edits: readonly GroupEdit[], livePages: readonly MemoryPage[]): boolean {
    const converting =
        PAGE_SLOT_SCHEMAS[page.type].hasRelationships &&
        page.relationships === undefined &&
        edits.some((edit) => edit.isRelationship);
    const sections = new Map(
        page.sections
            .filter(({ heading }) => !(converting && heading === "relationships"))
            .map(({ heading, body }) => [heading, body]),
    );
    const relationships = new Set(
        (effectivePageRelationships(page, livePages)?.entries ?? []).map(({ target }) => relationshipTargetKey(target)),
    );
    const entries = new Set(effectivePageEntries(page).map((entry) => pageEntryKey(entry.slot, entry.label)));
    for (const edit of edits) {
        if (edit.isEntry) {
            const key = pageEntryKey(edit.target.slot, edit.target.label);
            sections.delete(edit.target.slot);
            if (edit.text === null) entries.delete(key);
            else entries.add(key);
        } else if (edit.isRelationship) {
            const key = relationshipTargetKey(edit.target);
            if (edit.standing === null) relationships.delete(key);
            else relationships.add(key);
        } else if (edit.body === null) {
            sections.delete(edit.heading);
        } else {
            sections.set(edit.heading, edit.body);
        }
    }
    return (
        (page.sections.length > 0 || (page.relationships?.length ?? 0) > 0 || (page.entries?.length ?? 0) > 0) &&
        ![...sections.values()].some((body) => body.trim() !== "") &&
        relationships.size === 0 &&
        entries.size === 0
    );
}

/**
 * Applies `patches` over `changes` and `pages`, a page's patches together, and answers what it lists.
 * `seen` is what the call showed: a page it does not hold, or one that is gone, is refused `unseenPage`.
 * Every refused patch is listed with its code as `kind` and `<page title>: <heading>` as `detail`:
 *
 * - `lockedSection`: touches a locked section.
 * - `unseenSection`: an existing body was not shown or changed since, a section was added or deleted
 *   since it was shown, or a delete names no section.
 * - `duplicateHeading`: the group names the same heading twice.
 * - `notASlot`: adds a typed page section outside its `PAGE_SLOT_SCHEMAS` prose slots.
 * - `invalidRelationshipTarget`: a relationship lacks one valid target, targets itself, or creates an
 *   unlinked target or a link to a page that is not live and non-scene.
 * - `duplicateRelationship`: the group names the same relationship target twice.
 * - `tooManyRelationships`: additions exceed `relationshipsPerPage` after valid deletes make room.
 * - `tooManySections`: additions exceed `sectionsPerPage`, after this group's deletes make room.
 * - `emptyBody`: an upsert is blank, or holds nothing but "(was: ...)" lines.
 * - `sectionTooLong`: the answered body, its "(was: ...)" lines gone, or the joined body exceeds
 *   `sectionBodyChars`; nothing is cut to fit, and a trim never brings a cut body under the limit.
 *
 * Length refusals and entry target or capacity refusals affect only their own patch.
 * Lock, visibility and other section refusals cancel their page's whole group; otherwise
 * valid patches read `pageRefused`. If the remaining edits would empty a page that had sections or relationships, those
 * edits read `emptiesPage`. Other pages and the event still commit.
 * An upsert of existing text is `change`,
 * or `contradiction` for that conflict. At or above
 * `contradictionConfidence` it replaces; below it, missing confidence counting as zero, it joins
 * `<old>\n[disputed] <new>`, where `<old>` is a disputed body's standing value (`disputedStanding`),
 * sets `disputed` and warns. A replacing upsert appends `(was: ...)` for
 * nonblank `was`, cut before any `(was:` it carries, to a body stripped of such lines, so a section holds
 * one at most; typed pages' `currentState` and `condition` get none, because they are replaced on
 * nearly every event and the line would repeat the turn before. Neither conflict waits for approval.
 */
export function applyPatches(arg: {
    changes: PageChanges;
    pages: ReadonlyMap<string, MemoryPage>;
    patches: readonly MemoryPatch[];
    seen: ShownPages["seen"];
    seenRelationships?: ShownPages["seenRelationships"];
    seenEntries?: ShownPages["seenEntries"];
    threads?: readonly Pick<MemoryThread, "id">[];
    relationshipStandingHardChars?: number;
    stamp: PageStamp;
}): Warning[] {
    const { changes, pages, seen, stamp } = arg;
    const livePageMap = new Map(pages);
    for (const { page } of changes.values()) livePageMap.set(page.id, page);
    for (const [id, page] of livePageMap) {
        if (page.trashedAt !== undefined || page.type === "scene") livePageMap.delete(id);
    }
    const livePages = [...livePageMap.values()];
    const titles = new Map(
        livePages.filter((page) => page.contextMode !== "never").map(({ id, title }) => [id, title]),
    );
    const relationshipHardCap =
        arg.relationshipStandingHardChars ??
        resolveRelationshipStandingHardCap(LIMITS.relationshipStandingSoftChars, null);
    const patchWarning = (
        kind: string,
        page: Pick<MemoryPage, "id" | "title"> & Partial<Pick<MemoryPage, "type">>,
        patch: MemoryPatch,
    ) => {
        if (
            page.type
                ? isPageEntrySlot(page.type, patch.heading)
                : patch.entryLabel !== undefined || patch.targetThreadId !== undefined
        )
            return entryWarning(kind, page, patch.heading, patch.entryLabel);
        const label =
            patch.targetPageId !== undefined
                ? (titles.get(patch.targetPageId) ?? patch.targetPageId)
                : patch.targetName;
        return ((!page.type || PAGE_SLOT_SCHEMAS[page.type].hasRelationships) && patch.heading === "relationships") ||
            patch.targetPageId ||
            patch.targetName
            ? relationshipWarning(kind, page, label)
            : sectionWarning(kind, page, patch.heading);
    };
    const groups = new Map<string, MemoryPatch[]>();
    for (const patch of arg.patches) {
        groups.set(patch.pageId, [...(groups.get(patch.pageId) ?? []), patch]);
    }
    const warnings: Warning[] = [];
    for (const [pageId, group] of groups) {
        const page = changes.get(pageId)?.page ?? pages.get(pageId);
        const shown = seen.get(pageId);
        if (!page || !shown) {
            const named = page ?? { id: pageId, title: pageId };
            warnings.push(...group.map((patch) => patchWarning("unseenPage", named, patch)));
            continue;
        }
        const outcomes = resolveGroup(
            page,
            group,
            shown,
            arg.seenRelationships?.get(page.id) ?? new Map(),
            livePageMap,
            relationshipHardCap,
            arg.seenEntries?.get(page.id) ?? new Map(),
            arg.threads === undefined ? undefined : new Set(arg.threads.map(({ id }) => id)),
        );
        const edits = outcomes.filter((outcome) => typeof outcome !== "string");
        if (
            outcomes.some(
                (outcome) =>
                    typeof outcome === "string" &&
                    ![
                        "sectionTooLong",
                        "relationshipTooLong",
                        "entryTooLong",
                        "invalidEntryTarget",
                        "duplicateEntry",
                        "tooManyEntries",
                    ].includes(outcome),
            )
        ) {
            warnings.push(
                ...group.map((patch, index) => {
                    const outcome = outcomes[index];
                    return patchWarning(typeof outcome === "string" ? outcome : "pageRefused", page, patch);
                }),
            );
        } else {
            outcomes.forEach((outcome, index) => {
                if (typeof outcome === "string") {
                    warnings.push(patchWarning(outcome, page, group[index]));
                }
            });
            if (emptiesPage(page, edits, livePages)) {
                warnings.push(
                    ...edits.map((edit) =>
                        edit.isEntry
                            ? entryWarning("emptiesPage", page, edit.target.slot, edit.target.label)
                            : edit.isRelationship
                              ? relationshipWarning("emptiesPage", page, relationshipTargetLabel(edit.target, titles))
                              : sectionWarning("emptiesPage", page, edit.heading),
                    ),
                );
                continue;
            }
            for (const edit of edits) {
                const currentPage = changes.get(pageId)?.page ?? page;
                if (edit.isEntry) {
                    changeEntry(changes, currentPage, edit, stamp);
                    if (edit.disputed)
                        warnings.push(entryWarning("disputed", page, edit.target.slot, edit.target.label));
                } else if (edit.isRelationship) {
                    changeRelationship(changes, currentPage, edit, stamp, livePages, titles);
                    if (edit.disputed)
                        warnings.push(
                            relationshipWarning("disputed", page, relationshipTargetLabel(edit.target, titles)),
                        );
                } else {
                    changeSection(changes, currentPage, edit, stamp);
                    if (edit.disputed) warnings.push(sectionWarning("disputed", page, edit.heading));
                }
            }
        }
    }
    return warnings;
}

/**
 * Everything one commit does to pages, from `pages`, the chat's whole pages as they stand now: the pages
 * `plan` makes, the scene page when the chat has none, so a chat with records has one, the patches, the
 * compactions of what those changed, the links of a new event's relationship shifts except from frozen
 * pages or characters with structured relationships, and the scene. The event keeps every shift as evidence. A
 * repeat stops the links and the patches, which it lists as unseen, and so the compactions, which it
 * lists as stale, but not the scene.
 */
export function commitPages(arg: {
    pages: readonly MemoryPage[];
    /** Pages whose outgoing links a historical write must preserve. */
    frozenPages?: ReadonlySet<string>;
    plan: PagePlan;
    admission: Pick<Admission, "event" | "repeated" | "scene">;
    patches: readonly MemoryPatch[];
    seen: ShownPages["seen"];
    seenRelationships?: ShownPages["seenRelationships"];
    seenEntries?: ShownPages["seenEntries"];
    threads?: readonly Pick<MemoryThread, "id">[];
    relationshipStandingHardChars?: number;
    /** The shorter bodies the run's compaction calls gave. */
    compactions: readonly Compaction[];
    /** The id of a scene page made now, the same on every attempt of a run. */
    sceneId: string;
    stamp: PageStamp;
}): {
    changes: PageChanges;
    pages: MemoryPage[];
    receipts: MemoryReceipt["pages"];
    warnings: Warning[];
    vectorTexts: string[];
} {
    const { plan, admission, patches, compactions, stamp } = arg;
    const pages = new Map(arg.pages.map((page) => [page.id, page]));
    const changes: PageChanges = new Map();
    for (const page of plan.created) {
        addPage(changes, page, stamp);
    }
    const scene = arg.pages.find(({ type }) => type === "scene") ?? addPage(changes, newScenePage(arg.sceneId), stamp);
    const seen = admission.repeated ? new Map() : arg.seen;
    const warnings = applyPatches({
        changes,
        pages,
        patches,
        seen,
        stamp,
        seenRelationships: arg.seenRelationships,
        seenEntries: arg.seenEntries,
        threads: arg.threads,
        relationshipStandingHardChars: arg.relationshipStandingHardChars,
    });
    warnings.push(...applyCompactions({ changes, pages, compactions, stamp }));
    if (!admission.repeated) {
        addLinks(
            changes,
            pages,
            admission.event.relationshipShifts.filter(({ from }) => !arg.frozenPages?.has(from)),
        );
    }
    if (admission.scene) {
        warnings.push(...rewriteScene(changes, changes.get(scene.id)?.page ?? scene, admission.scene, stamp));
    }
    const titles = new Map(
        [...pages.values(), ...[...changes.values()].map(({ page }) => page)]
            .filter((page) => page.contextMode !== "never")
            .map(({ id, title }) => [id, title]),
    );
    return {
        changes,
        pages: [...changes.values()].map(({ page }) => page),
        receipts: receiptPages(changes),
        warnings,
        vectorTexts: changedSectionTexts(changes, titles),
    };
}
