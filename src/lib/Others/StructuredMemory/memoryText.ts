import { language } from "src/lang";
import { getModelInfo } from "src/ts/model/modellist";
import type { StructuredMemoryResult } from "src/ts/process/structuredMemory.svelte";
import {
    formatStoryDate,
    type MemoryStoryDate,
    type StructuredMemoryContents,
} from "../../../../shared/structuredMemory.ts";

/**
 * Stored codes can outlive this tab's vocabulary. Unknown codes stay visible as themselves, so a
 * new server reason never becomes an empty row. This module supplies text only; callers own notices
 * and suppress duplicate epoch alerts raised by src/ts/storage/resourceClient.ts.
 */

/** A stored code's text from `table`; the code itself for one this tab does not know. */
export function codeText(table: Record<string, string>, code: string): string {
    return Object.hasOwn(table, code) ? table[code] : code;
}

/** The text of a stored reason code, of whichever kind; the code itself for one this tab does not know. */
export function memoryReasonText(code: string | undefined): string {
    if (code === undefined) {
        return "";
    }
    const { coverage, failureReasons, notAutomaticReasons } = language.structuredMemory;
    const tables = [coverage.reasons, failureReasons, notAutomaticReasons, language.memoryTasks.reasons];
    return tables.find((table) => Object.hasOwn(table, code))?.[code] ?? code;
}

/** Read in tracked rendering so an edited model name takes effect on already stored runs. */
export function memoryModelLabel(modelId: string | undefined, modelName?: string): string {
    if (modelId) {
        const { shortName, name } = getModelInfo(modelId);
        const fullName = name?.trim();
        const liveName = shortName?.trim() || fullName;
        if (liveName && fullName && fullName !== "Unknown" && liveName !== "Unknown" && liveName !== modelId) {
            return liveName;
        }
    }
    return (
        modelName?.trim() ||
        (modelId?.startsWith("xcustom:::") ? language.structuredMemory.log.deletedCustomModel : (modelId ?? ""))
    );
}

type MemoryEntityKind = "page" | "thread";
type MemoryEntitySources = {
    contents?:
        | {
              [K in "pages" | "threads" | "trash"]: readonly Pick<
                  StructuredMemoryContents[K][number],
                  "id" | "title"
              >[];
          }
        | null;
    receipt?: { pages: readonly { pageId: string; title?: string }[] };
    run?: { labels?: Readonly<Record<string, string>> };
};

export type MemoryEntityLabel = {
    label: string;
    id?: string;
    linkable?: true;
    trashed?: true;
    missing?: true;
    /** The original id of a missing record, for the tooltip. */
    title?: string;
};
export type MemoryEntityResolver = (reference: string) => MemoryEntityLabel;

const memoryEntityId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const normalizedTitle = (title: string | undefined) => title?.trim().toLowerCase();

/** Resolve a stored reference using live records first, then titles captured when it was written. */
export function memoryEntityLabel(
    reference: string,
    kind: MemoryEntityKind,
    { contents, receipt, run }: MemoryEntitySources = {},
): MemoryEntityLabel {
    function contentsLabel(id: string): MemoryEntityLabel | undefined {
        const live = contents?.[kind === "page" ? "pages" : "threads"].find((entry) => entry?.id === id);
        if (live?.title) return { label: live.title, id, linkable: true };
        const trashed = kind === "page" ? contents?.trash.find((entry) => entry?.id === id) : undefined;
        if (trashed?.title) return { label: trashed.title, id, trashed: true };
    }

    const current = contentsLabel(reference);
    if (current) return current;
    if (kind === "page") {
        const stored = receipt?.pages.find((page) => page.pageId === reference);
        if (stored?.title) return { label: stored.title };
    }
    const labels = run?.labels;
    if (labels && Object.hasOwn(labels, reference) && labels[reference]) return { label: labels[reference] };

    // Draft page names can follow a receipt's page id through renames, even into the trash.
    const draft = normalizedTitle(reference);
    if (kind === "page" && draft && receipt) {
        const matches = receipt.pages.filter((page) => normalizedTitle(page.title) === draft);
        const match = matches[0];
        if (match?.title && matches.every((page) => page.pageId === match.pageId)) {
            return contentsLabel(match.pageId) ?? { label: match.title };
        }
    }

    if (memoryEntityId.test(reference)) {
        const { deletedPage, deletedThread } = language.structuredMemory.log;
        return { label: kind === "page" ? deletedPage : deletedThread, missing: true, title: reference };
    }
    return { label: reference };
}

export function memoryEntityResolver(kind: MemoryEntityKind, sources: MemoryEntitySources): MemoryEntityResolver {
    return (reference) => memoryEntityLabel(reference, kind, sources);
}

/** A run's recorded start in the user's local time, when the stored timestamp is valid. */
export function memoryTimestampText(startedAt: number | undefined): string {
    if (startedAt === undefined) return "";
    const date = new Date(startedAt);
    return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
}

/** Rounded shares sum to 100 whenever there are tokens to divide. */
export function memoryTokenRatio(inputTokens: number, outputTokens: number): { input: number; output: number } | null {
    const sum = inputTokens + outputTokens;
    if (!Number.isFinite(sum) || sum <= 0 || inputTokens < 0 || outputTokens < 0) return null;
    const input = Math.round((inputTokens / sum) * 100);
    return { input, output: 100 - input };
}

export function memoryTokenCountsText(input: number, output: number): string {
    const { tokens, tokensWithRatio } = language.structuredMemory.receipt;
    const ratio = memoryTokenRatio(input, output);
    return ratio ? tokensWithRatio(input, output, ratio.input, ratio.output) : tokens(input, output);
}

/**
 * An event's story time as its line shows it: the date the writer recorded, then the text, joined by
 * ` · `, then the ordinal in parentheses. Empty when the event holds neither a date nor a text, so the
 * caller hides the line.
 */
export function storyTimeText({
    text,
    ordinal,
    date,
}: {
    text: string;
    ordinal?: number;
    date?: MemoryStoryDate;
}): string {
    const shown = [date === undefined ? "" : formatStoryDate(date), text].filter((part) => part !== "").join(" · ");
    return shown === "" ? "" : shown + (ordinal === undefined ? "" : ` (${ordinal})`);
}

/** The line a read that did not answer shows in place of its rows. */
export function memoryReadFailureText(result: Exclude<StructuredMemoryResult<never>, { outcome: "ok" }>): string {
    const { readRefused, readFailed } = language.structuredMemory.panel;
    return result.outcome === "refused" ? readRefused[result.reason] : readFailed(result.error);
}
