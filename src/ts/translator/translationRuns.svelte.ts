import { SvelteMap } from "svelte/reactivity";
import type { TranslationProgressEntry, TranslationRunOutcome } from "../../../shared/events.ts";

/**
 * The tab's content-free view of the server's translation runs (`server/src/translation/runner.ts`)
 * from the live-update feed. `eventFeed.ts` routes a same-epoch `hello`'s `translations` here to
 * replace the set and `translation` frames to upsert or remove one run by its id; an `ended` of an
 * older run of a message leaves a newer one listed. Every retired connection and epoch mismatch
 * clears the runs, so a missed `ended` cannot leave one listed.
 *
 * A run's server `startedAt` is converted to this tab's clock on its first receipt (`Date.now()`
 * at receipt minus the server's `at - startedAt`), and that conversion is kept for the run id, so
 * its running time does not jump with each frame's delivery delay.
 */

export interface TranslationRun {
    runId: string;
    characterId: string;
    chatId: string;
    messageId: string;
    /** The run's start on this tab's clock. */
    startedAt: number;
    /** The server's start, which orders two listed runs of one message. */
    serverStartedAt: number;
    part?: { index: number; total: number };
    retry?: number;
}

/** A run's end from the feed; `seen`: the run was listed when it ended. */
export interface TranslationRunEnd {
    runId: string;
    characterId: string;
    chatId: string;
    messageId: string;
    outcome: TranslationRunOutcome;
    seen: boolean;
}

const OUTCOMES: readonly TranslationRunOutcome[] = ["applied", "ignored", "cancelled", "failed"];

const runs = new SvelteMap<string, TranslationRun>();
const endListeners = new Set<(end: TranslationRunEnd) => void>();

function record(value: unknown): Record<string, unknown> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

/** Invalid optional fields reject the entry too, so consumers only see the shared contract. */
function parseEntry(value: unknown): TranslationProgressEntry | null {
    const fields = record(value);
    if (!fields) return null;
    const { runId, characterId, chatId, messageId, startedAt, at } = fields;
    if (
        typeof runId !== "string" ||
        typeof characterId !== "string" ||
        typeof chatId !== "string" ||
        typeof messageId !== "string" ||
        !finite(startedAt) ||
        !finite(at)
    )
        return null;
    const entry: TranslationProgressEntry = { runId, characterId, chatId, messageId, startedAt, at };
    if (fields.part !== undefined) {
        const part = record(fields.part);
        if (!part || !positiveInteger(part.index) || !positiveInteger(part.total) || part.index > part.total)
            return null;
        entry.part = { index: part.index, total: part.total };
    }
    if (fields.retry !== undefined) {
        if (!Number.isSafeInteger(fields.retry) || (fields.retry as number) < 0) return null;
        entry.retry = fields.retry as number;
    }
    return entry;
}

function upsert(entry: TranslationProgressEntry, receivedAt: number) {
    const known = runs.get(entry.runId);
    runs.set(entry.runId, {
        runId: entry.runId,
        characterId: entry.characterId,
        chatId: entry.chatId,
        messageId: entry.messageId,
        startedAt: known?.startedAt ?? receivedAt - Math.max(0, entry.at - entry.startedAt),
        serverStartedAt: entry.startedAt,
        ...(entry.part ? { part: entry.part } : {}),
        ...(entry.retry !== undefined ? { retry: entry.retry } : {}),
    });
}

/** A same-epoch hello replaces the whole set; malformed entries are skipped independently. */
export function replaceTranslationRuns(snapshot: unknown) {
    const receivedAt = Date.now();
    const listed = new Set<string>();
    for (const value of Array.isArray(snapshot) ? snapshot : []) {
        const entry = parseEntry(value);
        if (entry) {
            listed.add(entry.runId);
            upsert(entry, receivedAt);
        }
    }
    for (const runId of runs.keys()) {
        if (!listed.has(runId)) runs.delete(runId);
    }
}

/** A running frame upserts its run; a well-formed end removes that run and tells the end's listeners. */
export function noteTranslationFrame(value: unknown) {
    const frame = record(value);
    if (!frame) return;
    if (frame.state === "running") {
        const entry = parseEntry(frame);
        if (entry) upsert(entry, Date.now());
        return;
    }
    const outcome = OUTCOMES.find((outcome) => outcome === frame.outcome);
    if (
        frame.state !== "ended" ||
        !outcome ||
        typeof frame.runId !== "string" ||
        typeof frame.characterId !== "string" ||
        typeof frame.chatId !== "string" ||
        typeof frame.messageId !== "string"
    )
        return;
    const seen = runs.delete(frame.runId);
    const end: TranslationRunEnd = {
        runId: frame.runId,
        characterId: frame.characterId,
        chatId: frame.chatId,
        messageId: frame.messageId,
        outcome,
        seen,
    };
    for (const listener of [...endListeners]) {
        try {
            listener(end);
        } catch (error) {
            console.error("[Translation runs]", error);
        }
    }
}

/** Clears every listed run. */
export function resetTranslationRuns() {
    runs.clear();
}

/** Calls `listener` with every run end the feed brings; returns its removal. */
export function onTranslationRunEnd(listener: (end: TranslationRunEnd) => void): () => void {
    endListeners.add(listener);
    return () => endListeners.delete(listener);
}

/** The message's newest listed run (by the server's start), or null. Tracked. */
export function translationRunFor(ref: { chaId: string; chatId: string }, messageId: string): TranslationRun | null {
    let newest: TranslationRun | null = null;
    for (const run of runs.values()) {
        if (
            run.characterId === ref.chaId &&
            run.chatId === ref.chatId &&
            run.messageId === messageId &&
            (!newest || run.serverStartedAt >= newest.serverStartedAt)
        )
            newest = run;
    }
    return newest;
}

/** Every listed server run, deduplicated to the newest run per message (by server start). Tracked. */
export function runningTranslationRuns(): TranslationRun[] {
    const byMessage = new Map<string, TranslationRun>();
    for (const run of runs.values()) {
        const key = `${run.characterId}\u0000${run.chatId}\u0000${run.messageId}`;
        const existing = byMessage.get(key);
        if (!existing || run.serverStartedAt >= existing.serverStartedAt) {
            byMessage.set(key, run);
        }
    }
    return [...byMessage.values()];
}
