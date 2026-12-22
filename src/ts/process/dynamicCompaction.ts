import { SvelteMap } from "svelte/reactivity";
import {
    DYNAMIC_COMPACTION_PATH,
    DYNAMIC_COMPACTION_REFUSALS,
    type DynamicCompactionAnswer,
    type DynamicCompactionBody,
    type DynamicCompactionPreview,
    type DynamicCompactionRefusal,
    type DynamicCompactionWhen,
    type DynamicSectionUsage,
    dynamicUsageTokens,
} from "../../../shared/dynamicCompaction.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import type { ChatRef } from "../storage/chatStore.svelte";
import { readWithDeadline } from "../storage/readDeadline";
import { epochMismatch, getResourceEpoch } from "../storage/resourceClient";
import { authFetch, ensureAuth } from "../storage/serverAuth";

/**
 * The tab's side of a person's dynamic section compaction (`DYNAMIC_COMPACTION_PATH`): the preview, a
 * compaction now or at the cache's assumed end, and the schedule's cancellation. Nothing here writes the chat
 * or any record; the server's section store alone changes, and only on a confirmation or a cancellation.
 */

/** Why a request came to nothing: a server refusal, the chat gone, or another database. */
export type DynamicCompactionRefusalReason = DynamicCompactionRefusal | "chatGone" | "epoch";

export type DynamicCompactionResult<T> =
    | { outcome: "ok"; value: T }
    | { outcome: "refused"; reason: DynamicCompactionRefusalReason }
    | { outcome: "failed"; error: string };

const TIMEOUT_MS = 30_000;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
    try {
        const parsed: unknown = await response.json();
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

const isRefusal = (value: unknown): value is DynamicCompactionRefusal =>
    DYNAMIC_COMPACTION_REFUSALS.includes(value as DynamicCompactionRefusal);

const isHeldPreview = (value: unknown): value is Extract<DynamicCompactionPreview, { held: true }> =>
    typeof value === "object" &&
    value !== null &&
    (value as { held?: unknown }).held === true &&
    typeof (value as { stamp?: unknown }).stamp === "string";

async function request<T>(
    path: string,
    init: RequestInit,
    accept: (body: Record<string, unknown>) => T | null,
): Promise<DynamicCompactionResult<T>> {
    try {
        await ensureAuth();
        const { response, body } = await readWithDeadline(
            TIMEOUT_MS,
            "The dynamic section request timed out",
            async (signal) => {
                const response = await authFetch(path, {
                    ...init,
                    cache: "no-store",
                    headers: { ...init.headers, [RESOURCE_EPOCH_HEADER]: getResourceEpoch() },
                    signal,
                });
                signal.throwIfAborted();
                return { response, body: await readBody(response) };
            },
        );
        if (response.status === 412 && body.error === "EpochMismatch") {
            epochMismatch(typeof body.epoch === "string" ? body.epoch : "");
            return { outcome: "refused", reason: "epoch" };
        }
        if (response.status === 404) {
            return { outcome: "refused", reason: "chatGone" };
        }
        if (response.status === 409 && isRefusal(body.reason)) {
            return { outcome: "refused", reason: body.reason };
        }
        if (!response.ok) {
            return {
                outcome: "failed",
                error: typeof body.error === "string" ? body.error : `HTTP ${response.status}`,
            };
        }
        const value = accept(body);
        return value === null ? { outcome: "failed", error: "Unexpected answer" } : { outcome: "ok", value };
    } catch (error) {
        return { outcome: "failed", error: errorText(error) };
    }
}

const chatPath = (ref: ChatRef) => `${encodeURIComponent(ref.chaId)}/${encodeURIComponent(ref.chatId)}`;

/** The chat's section as a compaction would see it now; it changes nothing. */
export function readDynamicCompaction(ref: ChatRef): Promise<DynamicCompactionResult<DynamicCompactionPreview>> {
    return request(`${DYNAMIC_COMPACTION_PATH}/${chatPath(ref)}`, { method: "GET" }, (body) =>
        body.held === false ? { held: false, busy: body.busy === true } : isHeldPreview(body) ? body : null,
    );
}

/**
 * Compacts the chat's section now, or schedules it for the first send after the cache's assumed end, if the
 * section and the chat are still as `stamp` read them.
 */
export function confirmDynamicCompaction(
    ref: ChatRef,
    stamp: string,
    when: DynamicCompactionWhen,
): Promise<DynamicCompactionResult<DynamicCompactionAnswer>> {
    const body: DynamicCompactionBody = { characterId: ref.chaId, chatId: ref.chatId, stamp, when };
    return request(
        DYNAMIC_COMPACTION_PATH,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        (answer) => (isHeldPreview(answer.preview) ? (answer as DynamicCompactionAnswer) : null),
    );
}

/** Drops the chat's scheduled compaction. */
export function cancelDynamicCompactionSchedule(
    ref: ChatRef,
): Promise<DynamicCompactionResult<DynamicCompactionAnswer>> {
    return request(`${DYNAMIC_COMPACTION_PATH}/${chatPath(ref)}/schedule`, { method: "DELETE" }, (answer) =>
        isHeldPreview(answer.preview) ? (answer as DynamicCompactionAnswer) : null,
    );
}

/**
 * A compaction made now that no send has transmitted yet, as the last preview of the chat said, with the report
 * it follows (`reportId`, the newest reply's id). The context meter shows the space it frees next to that report's
 * measured figures, which stay as they were; a newer report has its own figures, so the entry no longer applies.
 */
export type WaitingDynamicCompaction = {
    reportId: string | undefined;
    before: DynamicSectionUsage;
    after: DynamicSectionUsage;
};

const waiting = new SvelteMap<string, WaitingDynamicCompaction>();
const keyOf = (ref: ChatRef) => JSON.stringify([ref.chaId, ref.chatId]);

/**
 * Records what a preview or a confirmation's answer says of the chat's waiting compaction, for the report
 * `reportId` the panel was mounted for. The entry is replaced, never added to, so reading the same state again
 * frees nothing twice.
 */
export function noteDynamicCompaction(ref: ChatRef, reportId: string | undefined, preview: DynamicCompactionPreview) {
    const key = keyOf(ref);
    if (preview.held && preview.manual) {
        waiting.set(key, { reportId, before: preview.manual.before, after: preview.manual.after });
    } else if (waiting.get(key)?.reportId === reportId) {
        waiting.delete(key);
    }
}

/** The text tokens the chat's waiting compaction frees after the report `reportId`; 0 without one. */
export function waitingDynamicCompactionFreed(ref: ChatRef, reportId: string | undefined): number {
    const entry = waiting.get(keyOf(ref));
    if (!entry || entry.reportId !== reportId) return 0;
    return Math.max(0, dynamicUsageTokens(entry.before) - dynamicUsageTokens(entry.after));
}

/** Forgets every waiting compaction, for tests. */
export function resetDynamicCompactionsForTests() {
    waiting.clear();
}
