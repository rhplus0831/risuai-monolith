import {
    type MemoryPage,
    type MemoryReceipt,
    type MemorySection,
    memorySectionOverBudget,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";
import { answerJson } from "./analysis.ts";
import {
    changeSection,
    type PageChanges,
    type PageStamp,
    type ReceiptSection,
    sectionWarning,
    type Warning,
} from "./pages.ts";

/**
 * The compaction calls' rules, without any I/O: which sections share one, what is kept of the answers, and
 * what that makes of the pages as they stand at the commit. Only page sections are compacted, never an
 * event.
 *
 * - A section gets a call when a commit really changed it and left it past its type and slot's budget. One
 *   past its budget that the commit did not change gets none during ordinary recording. Rebuilds defer
 *   smaller sections to a final scan of staged pages. Scene fields are rewritten directly, so nothing
 *   compacts the scene page.
 * - A compaction never overrides a person. A locked section gets no call, and neither does a
 *   `userCorrected` or `disputed` one, which is listed `compactionSkipped`: a person's words are not the
 *   model's to shrink, and a rewrite could silently settle a dispute that waits for review.
 * - Targets share calls in order up to `sectionBodyChars` of bodies; a larger target stands alone.
 * - Nothing is cut to fit, because a clamped answer would manufacture a smaller result. A single answer
 *   with no text is `compactionFailed`. A named batch item with unusable text, or any body not strictly
 *   shorter, is `compactionNotSmaller`; a missing item is `compactionFailed`. An unreadable batch has no
 *   per-target outcomes, so the writer retries singly. A shorter body need not reach the budget.
 * - The commit may run again on fresh records, so a patched compaction applies only on an attempt that
 *   really changed the section, left it with exactly the body the call saw, and left it free of the
 *   marks above. Standalone staged compactions require the same body and marks but no patch. Any stale
 *   answer is dropped. Their caller supplies a stamp without new evidence.
 */

/** A section that gets a compaction call, with the body the call sees. */
export type CompactionTarget = {
    page: Pick<MemoryPage, "id" | "type" | "title">;
    heading: string;
    body: string;
};

/** A section's shorter body; `from` is the body the call saw. */
export type Compaction = { pageId: string; heading: string; from: string; body: string };

export const REBUILD_INLINE_COMPACT_CHARS = Math.floor(LIMITS.sectionBodyChars * 0.85);

/** The compaction an answer gives, or the warning that lists why it gives none. */
export type ReadCompaction = { ok: true; compaction: Compaction } | { ok: false; warning: Warning };

/** Whether a receipt row's commit really changed its section: an identical upsert and a delete did not. */
const reallyChanged = ({ beforeHash, afterHash }: ReceiptSection) =>
    afterHash !== undefined && afterHash !== beforeHash;

/**
 * Whether the model may rewrite `section`. A real change keeps `userCorrected` only on a disputed
 * join (`changeSection`), already refused by `disputed`; checking it here restates the protection.
 */
const mayCompact = ({ locked, userCorrected, disputed }: MemorySection) => !locked && !userCorrected && !disputed;

/**
 * The sections that need a call, in the order of `receipts`, from the pages and receipt rows a
 * `commitPages` answered, and a warning for each one a person's mark keeps from it. A locked section is
 * left out with no warning: a patch refuses it, so one here would not be this commit's doing.
 */
export function compactionTargets(
    pages: readonly MemoryPage[],
    receipts: MemoryReceipt["pages"],
    options?: { minChars?: number },
): { targets: CompactionTarget[]; warnings: Warning[] } {
    const targets: CompactionTarget[] = [];
    const warnings: Warning[] = [];
    for (const { pageId, sections } of receipts) {
        const page = pages.find(({ id }) => id === pageId);
        if (!page || page.type === "scene") {
            continue;
        }
        const { id, type, title } = page;
        for (const heading of new Set(
            sections
                .filter((row) => row.relationshipId === undefined && row.entryId === undefined && reallyChanged(row))
                .map((row) => row.heading),
        )) {
            const section = page.sections.find((entry) => entry.heading === heading);
            if (
                !section ||
                section.locked ||
                !memorySectionOverBudget(type, heading, section.body) ||
                (options?.minChars !== undefined && section.body.length <= options.minChars)
            ) {
                continue;
            }
            if (mayCompact(section)) {
                targets.push({ page: { id, type, title }, heading, body: section.body });
            } else {
                warnings.push(sectionWarning("compactionSkipped", page, heading));
            }
        }
    }
    return { targets, warnings };
}

/** All eligible over-budget staged sections, including those left untouched by the last patch. */
export function stagedCompactionTargets(pages: readonly MemoryPage[]): {
    targets: CompactionTarget[];
    warnings: Warning[];
} {
    const targets: CompactionTarget[] = [];
    const warnings: Warning[] = [];
    for (const page of pages) {
        if (page.type === "scene") continue;
        const { id, type, title } = page;
        for (const section of page.sections) {
            const { heading, body } = section;
            if (section.locked || !memorySectionOverBudget(type, heading, body)) continue;
            if (mayCompact(section)) {
                targets.push({ page: { id, type, title }, heading, body });
            } else {
                warnings.push(sectionWarning("compactionSkipped", page, heading));
            }
        }
    }
    return { targets, warnings };
}

/** Consecutive targets whose bodies fit one call; a body past the limit gets a call of its own. */
export function compactionChunks(targets: readonly CompactionTarget[]): CompactionTarget[][] {
    const chunks: CompactionTarget[][] = [];
    let chunk: CompactionTarget[] = [];
    let chars = 0;
    for (const target of targets) {
        if (chunk.length > 0 && chars + target.body.length > LIMITS.sectionBodyChars) {
            chunks.push(chunk);
            chunk = [];
            chars = 0;
        }
        chunk.push(target);
        chars += target.body.length;
    }
    if (chunk.length > 0) {
        chunks.push(chunk);
    }
    return chunks;
}

/** What a compaction call's answer for `target` comes to (`answerJson`); the body is never cut. */
export function readCompaction(target: CompactionTarget, text: string): ReadCompaction {
    const { page, heading, body: from } = target;
    const parsed = answerJson(text);
    const body = parsed.ok && isPlainObject(parsed.value) ? parsed.value.body : undefined;
    if (typeof body !== "string" || body.trim() === "") {
        return { ok: false, warning: sectionWarning("compactionFailed", page, heading) };
    }
    if (body.length >= from.length) {
        return { ok: false, warning: sectionWarning("compactionNotSmaller", page, heading) };
    }
    return { ok: true, compaction: { pageId: page.id, heading, from, body } };
}

/** A readable batch gives one outcome per target; only an unreadable batch needs single-call retries. */
export function readBatchCompaction(
    targets: readonly CompactionTarget[],
    text: string,
): { ok: true; outcomes: ReadCompaction[] } | { ok: false } {
    const parsed = answerJson(text);
    if (!parsed.ok || !isPlainObject(parsed.value) || !Array.isArray(parsed.value.compactions)) {
        return { ok: false };
    }
    const items = parsed.value.compactions.filter(isPlainObject);
    const outcomes = targets.map(({ page, heading, body: from }): ReadCompaction => {
        const item = items.find((item) => item.pageId === page.id && item.heading === heading);
        if (!item) {
            return { ok: false, warning: sectionWarning("compactionFailed", page, heading) };
        }
        const { body } = item;
        if (typeof body !== "string" || body.trim() === "" || body.length >= from.length) {
            return { ok: false, warning: sectionWarning("compactionNotSmaller", page, heading) };
        }
        return { ok: true, compaction: { pageId: page.id, heading, from, body } };
    });
    return { ok: true, outcomes };
}

/**
 * Applies `compactions` over `changes`, which must hold this attempt's patches, as `compact` changes, and
 * answers what it lists: `compacted` for one applied, whose `detail` carries the old and new
 * `body.length`, and `compactionStale` for one this attempt no longer allows.
 */
export function applyCompactions(arg: {
    changes: PageChanges;
    pages: ReadonlyMap<string, MemoryPage>;
    compactions: readonly Compaction[];
    stamp: PageStamp;
}): Warning[] {
    const { changes, pages, stamp } = arg;
    const warnings: Warning[] = [];
    for (const { pageId, heading, from, body } of arg.compactions) {
        const change = changes.get(pageId);
        const section = change?.page.sections.find((entry) => entry.heading === heading);
        // The row says this attempt changed the section; the page being in `changes` does not.
        const changed = change?.sections.some(
            (row) =>
                row.relationshipId === undefined &&
                row.entryId === undefined &&
                row.heading === heading &&
                reallyChanged(row),
        );
        if (!change || !section || !changed || section.body !== from || !mayCompact(section)) {
            const page = change?.page ?? pages.get(pageId) ?? { id: pageId, title: pageId };
            warnings.push(sectionWarning("compactionStale", page, heading));
            continue;
        }
        changeSection(changes, change.page, { heading, body, kind: "compact" }, stamp);
        const detail = `${change.page.title}: ${heading} (${from.length} → ${body.length})`;
        warnings.push({ ...sectionWarning("compacted", change.page, heading), detail });
    }
    return warnings;
}

/** Applies answers for untouched staged sections, preserving their existing evidence. */
export function applyStandaloneCompactions(arg: {
    changes: PageChanges;
    pages: ReadonlyMap<string, MemoryPage>;
    compactions: readonly Compaction[];
    stamp: PageStamp;
}): Warning[] {
    const { changes, pages, stamp } = arg;
    const warnings: Warning[] = [];
    for (const { pageId, heading, from, body } of arg.compactions) {
        // Patched sections belong to applyCompactions, including identical upserts and deletes.
        if (
            changes
                .get(pageId)
                ?.sections.some(
                    (row) => row.relationshipId === undefined && row.entryId === undefined && row.heading === heading,
                )
        ) {
            continue;
        }
        const page = changes.get(pageId)?.page ?? pages.get(pageId);
        const section = page?.sections.find((entry) => entry.heading === heading);
        if (!page || page.type === "scene" || !section || section.body !== from || !mayCompact(section)) {
            warnings.push(sectionWarning("compactionStale", page ?? { id: pageId, title: pageId }, heading));
            continue;
        }
        changeSection(changes, page, { heading, body, kind: "compact" }, stamp);
        warnings.push({
            ...sectionWarning("compacted", page, heading),
            detail: `${page.title}: ${heading} (${from.length} → ${body.length})`,
        });
    }
    return warnings;
}
