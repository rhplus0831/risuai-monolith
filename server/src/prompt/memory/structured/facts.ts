import type { MemoryChatRef } from "../../../../../shared/jobs.ts";
import {
    memoryEventCovers,
    memoryEventHasReadableFields,
    memoryGrade,
    storedMemorySources,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryEvent,
    type MemoryFact,
    type MemoryFactHolder,
    type MemoryFactVisibility,
    type MemoryKnowledge,
    type MemoryPage,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryChanges, MemoryContents, MemoryEventWrite } from "../../../data/memoryStore.ts";
import type { ResourceStore } from "../../../data/resourceStore.ts";
import type { Warning } from "./pages.ts";

export function factKey(text: string): string {
    return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The texts, by `factKey`, that are no secret to `pageId`: two facts can say the same, and one may tell it. */
export const openTexts = (facts: readonly MemoryFact[], pageId: string): ReadonlySet<string> =>
    new Set(
        facts.flatMap(({ fact, visibility, holders }) =>
            visibility === "common" || holders.some((holder) => holder.pageId === pageId) ? factKey(fact) : [],
        ),
    );

export function factVectorText(
    fact: Pick<MemoryFact, "fact" | "subjectPageId">,
    titles: ReadonlyMap<string, string>,
): string {
    const title = fact.subjectPageId ? titles.get(fact.subjectPageId) : undefined;
    return title?.trim() ? `${title} — ${fact.fact.trim()}` : fact.fact.trim();
}

/**
 * Whether a prompt could tell `fact` on some send, with the chat's live `pages` by id. A fact that a person hid,
 * or that belongs to `never` pages alone, is told by none, so its text is not given to an embedding model either.
 */
export function canTellFact(
    { fact, visibility, suppressed, subjectPageId, holders }: MemoryFact,
    pages: ReadonlyMap<string, Pick<MemoryPage, "contextMode">>,
): boolean {
    if (suppressed || fact.trim() === "") return false;
    const shown = (id: string) => (pages.get(id)?.contextMode ?? "never") !== "never";
    if (holders.some(({ pageId }) => shown(pageId))) return true;
    if (visibility !== "common") return false;
    // Without a holder the scene tells it, also when the subject's page is gone.
    return subjectPageId !== undefined && pages.has(subjectPageId) ? shown(subjectPageId) : holders.length === 0;
}

export function promptFacts(
    facts: readonly MemoryFact[],
    stage: ReadonlySet<string>,
    limit: number = LIMITS.promptFacts,
): { listed: MemoryFact[]; more: number } {
    const priority = (fact: MemoryFact) => {
        const present =
            (fact.subjectPageId !== undefined && stage.has(fact.subjectPageId)) ||
            fact.holders.some(({ pageId }) => stage.has(pageId));
        return (present ? 0 : 2) + (fact.visibility === "secret" ? 0 : 1);
    };
    const active = facts
        .filter((fact) => !fact.suppressed)
        .toSorted(
            (a, b) =>
                priority(a) - priority(b) || b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
    const listed = active.slice(0, Math.max(0, limit));
    return { listed, more: active.length - listed.length };
}

function evidence<T>(before: readonly T[], added: readonly T[], key: (item: T) => string): T[] {
    const kept = new Map<string, T>();
    for (const item of [...before, ...added]) {
        kept.delete(key(item));
        kept.set(key(item), item);
    }
    return [...kept.values()].slice(-LIMITS.sectionEvidence);
}

export function mergeFactEvidence(
    before: Pick<MemoryFact, "provenance" | "sources">,
    added: Pick<MemoryFact, "provenance" | "sources">,
): Pick<MemoryFact, "provenance" | "sources"> {
    return {
        provenance: evidence(before.provenance, added.provenance, (id) => id),
        sources: evidence(before.sources, added.sources, ({ messageId }) => messageId),
    };
}

export function mergeFactHolders(
    before: readonly MemoryFactHolder[],
    added: readonly MemoryFactHolder[],
): MemoryFactHolder[] {
    const holders = new Map(before.map((holder) => [holder.pageId, { ...holder }]));
    for (const holder of added) {
        const kept = holders.get(holder.pageId);
        if (!kept) holders.set(holder.pageId, { ...holder });
        else if (kept.stance === "believes" && holder.stance === "knows") {
            kept.stance = "knows";
            kept.sinceEventId ??= holder.sinceEventId;
        }
    }
    return [...holders.values()];
}

export function applyEventFacts(arg: {
    facts: readonly MemoryFact[];
    /** Older live windows can add support to existing facts. Backfill protects live facts at the swap. */
    preserveCurrent?: boolean;
    event: Pick<MemoryEventWrite, "id" | "knowledge" | "sources">;
    livePages: ReadonlySet<string>;
    now: number;
    newId: () => string;
}): { facts: MemoryFact[]; changed: MemoryFact[]; warnings: Warning[]; knowledge: MemoryEventWrite["knowledge"] } {
    const { event, livePages, now, newId } = arg;
    const facts = [...arg.facts];
    const changed = new Map<string, MemoryFact>();
    const warnings: Warning[] = [];
    const knowledge = [...event.knowledge];
    for (const [row, item] of event.knowledge.entries()) {
        if (!livePages.has(item.pageId)) continue;
        const incoming = new Map<string, MemoryFactHolder>();
        for (const pageId of [item.pageId, ...(item.knowers ?? [])]) {
            if (!livePages.has(pageId)) continue;
            const stance = pageId === item.pageId ? item.stance : "knows";
            incoming.set(pageId, { pageId, stance, sinceEventId: event.id });
        }
        let index = item.factId ? facts.findIndex(({ id }) => id === item.factId) : -1;
        if (item.factId && index === -1) warnings.push({ kind: "unknownFact", detail: item.factId });
        const text = item.fact.trim();
        if (index === -1) {
            if (!text) continue;
            index = facts.findIndex((fact) => !fact.suppressed && factKey(fact.fact) === factKey(text));
            if (index === -1) index = facts.findIndex((fact) => factKey(fact.fact) === factKey(text));
        }
        const grade = memoryGrade(item.axes);
        const subjectPageId = item.subjectPageId && livePages.has(item.subjectPageId) ? item.subjectPageId : undefined;
        let next: MemoryFact;
        if (index !== -1) {
            const existing = facts[index];
            if (existing.locked) {
                warnings.push({ kind: "lockedFact", detail: existing.id });
                continue;
            }
            next = {
                ...existing,
                visibility: item.visibility === "common" ? "common" : existing.visibility,
                holders: mergeFactHolders(existing.holders, [...incoming.values()]),
                ...mergeFactEvidence(existing, { provenance: [event.id], sources: event.sources }),
            };
            if (!arg.preserveCurrent || index >= arg.facts.length) {
                if (!existing.userCorrected && text) next.fact = text;
                if (!existing.userCorrected && subjectPageId) next.subjectPageId = subjectPageId;
                if (item.quote.trim()) next.quote = item.quote;
                if (item.axes) {
                    next.axes = item.axes;
                    next.grade = grade;
                }
                next.updatedAt = now;
            }
            delete next.unsupported;
            facts[index] = next;
        } else {
            if (facts.length >= LIMITS.factsPerChat) {
                warnings.push({ kind: "tooManyFacts", detail: String(LIMITS.factsPerChat) });
                continue;
            }
            next = {
                id: newId(),
                fact: text,
                visibility: item.visibility ?? (item.knowers !== undefined ? "secret" : "common"),
                ...(subjectPageId ? { subjectPageId } : {}),
                holders: [...incoming.values()],
                quote: item.quote,
                ...(item.axes ? { axes: item.axes } : {}),
                ...(grade !== undefined ? { grade } : {}),
                provenance: [event.id],
                sources: evidence([], event.sources, ({ messageId }) => messageId),
                locked: false,
                updatedAt: now,
            };
            facts.push(next);
        }
        // Keep the association even when a later update changes the wording of this fact.
        if (item.factId !== next.id) knowledge[row] = { ...item, factId: next.id };
        changed.set(next.id, next);
    }
    return { facts, changed: [...changed.values()], warnings, knowledge };
}

/** Where an event stands in the transcript: at its first message, a greeting before them all. */
const eventPosition = ({ sources }: Pick<MemoryEventWrite, "sources">) =>
    sources.length === 0 ? -1 : Math.min(...sources.map((source) => source?.index ?? Infinity));

/** Old events fill at most half a chat's list, secrets and then the newest first, so new facts have room. */
const FACTS_FROM_EVENTS = LIMITS.factsPerChat / 2;

/** What only an item recorded beside a fact list holds. */
export const namesFact = ({ factId, visibility, subjectPageId }: MemoryKnowledge) =>
    factId !== undefined || visibility !== undefined || subjectPageId !== undefined;

/**
 * The facts of a chat recorded before it kept a list of them, when only its events said who knows what: one
 * for each text, the events applied in transcript order. A secret is one whose every item gave `knowers`.
 * `pages` includes the trash, since a page can come back. Ids and times follow from the events, so each read
 * answers the same. None once an item shows that the chat had facts, so those a person deleted stay gone.
 * For that, whoever stores these or an item naming a fact stores `events` with them: the ones whose items now
 * name their fact.
 */
export function factsFromEvents<E extends MemoryEventWrite>(
    stored: readonly E[],
    pages: readonly (Pick<MemoryPage, "id"> & Partial<Pick<MemoryPage, "type">>)[],
): { facts: MemoryFact[]; events: E[] } {
    const readable = stored.filter(memoryEventHasReadableFields);
    if (readable.some(({ knowledge }) => knowledge.some(namesFact))) return { facts: [], events: [] };
    const livePages = new Set(pages.filter(({ type }) => type !== "scene").map(({ id }) => id));
    const scenes = new Set(pages.filter(({ type }) => type === "scene").map(({ id }) => id));
    // A page gone for good still says who else knew and whether it was a secret, so its items count too.
    const named = new Set(
        readable
            .flatMap(({ knowledge }) => knowledge.flatMap(({ pageId, knowers }) => [pageId, ...(knowers ?? [])]))
            .filter((id) => !scenes.has(id)),
    );
    const events = readable.filter(memoryEventCovers).sort((a, b) => eventPosition(a) - eventPosition(b));
    const visibility = ({ knowers }: MemoryKnowledge): MemoryFactVisibility =>
        knowers === undefined ? "common" : "secret";
    const byText = new Map<string, MemoryFact>();
    for (const [place, { id, sources, knowledge }] of events.entries()) {
        for (const [row, item] of knowledge.entries()) {
            const known = byText.get(factKey(item.fact));
            const { changed } = applyEventFacts({
                facts: known ? [known] : [],
                event: {
                    id,
                    sources: storedMemorySources(sources),
                    knowledge: [{ ...item, quote: String(item.quote ?? ""), visibility: visibility(item) }],
                },
                livePages: named,
                now: place + 1,
                newId: () => `${id}:${row}`,
            });
            for (const fact of changed) byText.set(factKey(fact.fact), fact);
        }
    }
    const secret = (fact: MemoryFact) => Number(fact.visibility === "secret");
    const kept = new Map(
        [...byText]
            .flatMap(([key, fact]) => {
                const holders = fact.holders.filter(({ pageId }) => livePages.has(pageId));
                return holders.length > 0 ? [[key, { ...fact, holders }] as const] : [];
            })
            .sort(([, a], [, b]) => secret(b) - secret(a) || b.updatedAt - a.updatedAt)
            .slice(0, FACTS_FROM_EVENTS),
    );
    return {
        facts: [...kept.values()],
        events: events.flatMap((event) => {
            const knowledge = event.knowledge.map((item) => {
                const fact = named.has(item.pageId) ? kept.get(factKey(item.fact)) : undefined;
                return fact ? { ...item, visibility: visibility(item), factId: fact.id } : item;
            });
            return knowledge.some(namesFact) ? [{ ...event, knowledge }] : [];
        }),
    };
}

/** The facts `contents` lists, whole, or for a chat without any those of its events (`factsFromEvents`). */
export function readFacts(
    memory: Pick<ResourceStore["memory"], "readRecord">,
    { chaId, chatId }: MemoryChatRef,
    contents: Pick<MemoryContents, "pages" | "trash" | "events" | "facts">,
): { facts: MemoryFact[]; events: MemoryEvent[] } {
    return contents.facts.length > 0
        ? {
              facts: contents.facts.flatMap(({ id }) => memory.readRecord(chaId, chatId, "facts", id)?.data ?? []),
              events: [],
          }
        : factsFromEvents(
              contents.events.flatMap(({ id }) => memory.readRecord(chaId, chatId, "events", id)?.data ?? []),
              [...contents.pages, ...contents.trash],
          );
}

/** `written` and `linked`, an event of both once: as written, its items naming their facts as linked. */
export function withLinkedEvents<E extends MemoryEventWrite>(written: readonly E[], linked: readonly E[]): E[] {
    const rest = new Map(linked.map((event) => [event.id, event]));
    const merged = written.map((event) => {
        const link = rest.get(event.id);
        rest.delete(event.id);
        return link ? { ...event, knowledge: link.knowledge } : event;
    });
    return [...merged, ...rest.values()];
}

/** Restored `records` with the facts that only their events hold stored as well (`factsFromEvents`). */
export function withEventFacts<R extends Required<Pick<MemoryChanges, "pages" | "events" | "facts">>>(records: R): R {
    if (records.facts.length > 0) return records;
    const { facts, events } = factsFromEvents(records.events, records.pages);
    return { ...records, facts, events: withLinkedEvents(records.events, events) };
}

/**
 * A promotion keeps the first acquisition id, so a cut can change an existing holder's stance
 * even when no holder was added. Replay the fact's surviving evidence in transcript order.
 * Acquisition ids can predate the bounded provenance list. Keep marks and leave evidence
 * mapping (branch) or removal (retracted-event cleanup) to the caller.
 */
export function rewindFact(
    fact: MemoryFact,
    removed: ReadonlySet<string>,
    survivingEvent: (id: string) => MemoryEventWrite | undefined,
    livePages: ReadonlySet<string>,
): MemoryFact {
    if (fact.locked || fact.userCorrected || !removed.size) return fact;
    const affected =
        fact.provenance.some((id) => removed.has(id)) ||
        fact.holders.some(({ sinceEventId }) => sinceEventId && removed.has(sinceEventId));
    if (!affected) return fact;
    const ids = new Set(fact.provenance);
    for (const { sinceEventId } of fact.holders) if (sinceEventId) ids.add(sinceEventId);
    const events = [...ids]
        .flatMap((id) => survivingEvent(id) ?? [])
        .sort((a, b) => eventPosition(a) - eventPosition(b));
    // An orphan stays available for evidence review. Removing its last holder would turn
    // a common fact into an unassigned scene fact.
    if (!events.length) return fact;
    const key = factKey(fact.fact);
    let replayed: MemoryFact | undefined;
    for (const event of events) {
        if (!Array.isArray(event.knowledge)) continue;
        const rows = event.knowledge
            .map((row) => ({ ...row }))
            .filter((row) => typeof row.fact === "string" && typeof row.quote === "string");
        let matches = rows.filter((row) => row.factId === fact.id || (!row.factId && factKey(row.fact) === key));
        if (!matches.length) {
            // Older creations lack ids and backfills could keep a staged id. A cited
            // event with one item, or one unique acquisition for this holder, can still
            // identify a renamed fact. Never guess between several possible origins.
            const acquired = new Set(
                fact.holders.filter(({ sinceEventId }) => sinceEventId === event.id).map(({ pageId }) => pageId),
            );
            matches = rows.filter((row) => event.knowledge.length === 1 || (!row.factId && acquired.has(row.pageId)));
            if (matches.length !== 1) continue;
        }
        const knowledge = matches.map((item) => ({
            ...item,
            fact: item.fact || (replayed ? "" : fact.fact),
            factId: fact.id,
            // The original acquisition might be gone. An update with omitted visibility
            // must not make a surviving secret common just because it is replayed first.
            visibility: item.visibility ?? (fact.visibility === "secret" ? "secret" : undefined),
        }));
        replayed = applyEventFacts({
            facts: replayed ? [replayed] : [],
            event: { id: event.id, sources: event.sources, knowledge },
            // A historical speaker can have gone to trash while their co-holders survive.
            livePages: knowledge.every(({ pageId }) => livePages.has(pageId))
                ? livePages
                : new Set([...livePages, ...knowledge.map(({ pageId }) => pageId)]),
            now: fact.updatedAt,
            newId: () => fact.id,
        }).facts[0];
    }
    const grants = new Map(replayed?.holders.map((holder) => [holder.pageId, holder]));
    const holders = fact.holders.flatMap((holder) => {
        if (!holder.sinceEventId) return holder;
        return grants.get(holder.pageId) ?? (removed.has(holder.sinceEventId) ? [] : holder);
    });
    if (!replayed) return holders.length === fact.holders.length ? fact : { ...fact, holders };
    const { subjectPageId, axes, grade, ...kept } = fact;
    return { ...kept, ...replayed, holders, provenance: fact.provenance, sources: fact.sources };
}

export function flagUnsupportedFacts(
    facts: readonly MemoryFact[],
    events: readonly Pick<MemoryEvent, "id" | "status">[],
): MemoryFact[] {
    const standing = new Set(events.filter(({ status }) => status !== "retracted").map(({ id }) => id));
    return facts
        .filter(
            (fact) =>
                !fact.unsupported && fact.provenance.length > 0 && !fact.provenance.some((id) => standing.has(id)),
        )
        .map((fact) => ({ ...fact, unsupported: true }));
}

export function remapFactsOnMerge(
    facts: readonly MemoryFact[],
    sourceId: string,
    targetId: string,
    now: number,
): MemoryFact[] {
    if (sourceId === targetId) return [];
    return facts.flatMap((fact) => {
        if (fact.subjectPageId !== sourceId && !fact.holders.some(({ pageId }) => pageId === sourceId)) return [];
        const holders = new Map<string, MemoryFactHolder>();
        for (const holder of fact.holders) {
            const pageId = holder.pageId === sourceId ? targetId : holder.pageId;
            const kept = holders.get(pageId);
            if (!kept) holders.set(pageId, { ...holder, pageId });
            else {
                if (holder.stance === "knows") kept.stance = "knows";
                // Provenance is oldest first; an acquisition outside its retained tail is older.
                const position = (id: string) => {
                    const index = fact.provenance.indexOf(id);
                    return index;
                };
                if (
                    holder.sinceEventId &&
                    (!kept.sinceEventId || position(holder.sinceEventId) < position(kept.sinceEventId))
                )
                    kept.sinceEventId = holder.sinceEventId;
            }
        }
        return [
            {
                ...fact,
                ...(fact.subjectPageId === sourceId ? { subjectPageId: targetId } : {}),
                holders: [...holders.values()],
                updatedAt: now,
            },
        ];
    });
}
