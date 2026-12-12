import {
    memoryGrade,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryEvent,
    type MemoryFact,
    type MemoryFactHolder,
} from "../../../../../shared/structuredMemory.ts";
import type { MemoryEventWrite } from "../../../data/memoryStore.ts";
import type { Warning } from "./pages.ts";

export function factKey(text: string): string {
    return text.trim().replace(/\s+/g, " ").toLowerCase();
}

export function factVectorText(
    fact: Pick<MemoryFact, "fact" | "subjectPageId">,
    titles: ReadonlyMap<string, string>,
): string {
    const title = fact.subjectPageId ? titles.get(fact.subjectPageId) : undefined;
    return title?.trim() ? `${title} — ${fact.fact.trim()}` : fact.fact.trim();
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
    const position = (event: MemoryEventWrite) =>
        event.sources.length === 0 ? -1 : Math.min(...event.sources.map(({ index }) => index ?? Infinity));
    const events = [...ids].flatMap((id) => survivingEvent(id) ?? []).sort((a, b) => position(a) - position(b));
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
