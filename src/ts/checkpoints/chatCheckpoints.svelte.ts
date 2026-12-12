import { get, writable } from "svelte/store";
import {
    MAX_AUTO_EVERY,
    MAX_AUTO_KEEP,
    MIN_AUTO_EVERY,
    MIN_AUTO_KEEP,
    type CheckpointPolicy,
    type CheckpointSummary,
} from "../../../shared/chatCheckpoints.ts";
import { compareRevision } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import {
    findChat,
    heldChatRevision,
    isActiveChat,
    isChatBehind,
    loadChat,
    markChatStale,
    pinChat,
    type ChatRef,
} from "../storage/chatStore.svelte";
import { refreshStaleChat } from "../storage/resourceSync.svelte";
import { prepare, request, type Answer } from "./chatRequest";

/**
 * The checkpoint client (`/api/chat-checkpoints`). Requests use `authFetch` with a 30 s deadline for
 * fetch and JSON after sign-in. A timeout takes the transport-failure path with the current dispatch
 * flag. If 200 headers have arrived, a body timeout answers with a null body. A mutation sends
 * `RESOURCE_EPOCH_HEADER` and checks `assertSaveAdmission` in `beforeDispatch` to stop dispatch after a
 * restore halt (a failure before dispatch is `not-sent`/`admission`). If the body arrives within the
 * deadline, a 412 `EpochMismatch` or a body naming another epoch throws `epochMismatch(epoch)` and runs
 * the restore halt. The caller sees the throw, except in the flush or refresh, which catch it after the halt.
 *
 * - Save and load share `prepare`: `generating` while `isChatGenerating(ref)`, `refused` while
 *   `refusedItems()` names the chat or its character's order, then `await flushResources()`,
 *   `discarded` when its report names `chats/<chaId>/<chatId>` or `chats/<chaId>`, then both refusals
 *   again. A `GenerationBlockedError` is `generating` with `noticeShown` when `generatingNoticeCount()`
 *   moved (the caller must not show `chatGenerating` twice); any other flush failure is `saveFailed`.
 * - `saveCheckpoint` checks `busy` only at entry. `loadCheckpoint` refuses `busy` while
 *   `checkpointLoadBusy`, holds that guard through preparation and refresh, and sends one `POST .../load`.
 *   `chatBaseRevision` is `heldChatRevision(ref)` after preparation (`null`: `unsaved`) or the confirmed
 *   attempt's original base.
 *   On 200 it confirms through the held chat's refresh or a load of an unloaded chat. A feed refresh
 *   covering the restore also confirms it. `loaded` needs the refresh not to throw, a well-formed
 *   `chatRevision`, and a held revision equal or newer. Every other 200, including a body timeout,
 *   is `refresh-pending`. A 409 `generating` or `chatLoreOverrideOrphaned` returns without a refresh.
 *   Only the latter offers a retry with the same chat base and the token for the named entries.
 *   A 409 with `reason: chatTrashed` or a string `error`, and a null or string `revision`, re-reads
 *   and returns `conflict`.
 *   400/404/413 return `invalid`/`missing`/`tooLarge`. A malformed 409, a network failure after dispatch,
 *   a 5xx, or any other answer re-reads and returns `unknown`. A failed refresh leaves the outcome intact.
 * - Rename, delete, and `writeCheckpointPolicy` skip the preparation. Rename and delete send the row's
 *   `revision` as `baseRevision` (409 for a stale row).
 */

/** The chat whose checkpoint dialog is open (null: closed); held here, outside `stores.svelte.ts`. */
export const chatCheckpointsDialog = writable<ChatRef | null>(null);
const loading = writable(false);
/** Shared modal guard, held from before the flush until the load's refresh finishes. */
export const checkpointLoadBusy = { subscribe: loading.subscribe };

export type CheckpointFailure = {
    /** `not-sent` guarantees that no checkpoint mutation was dispatched. */
    status: "not-sent" | "error";
    reason:
        | "generating"
        | "refused"
        | "saveFailed"
        | "discarded"
        | "unsaved"
        | "admission"
        | "busy"
        | "missing"
        | "invalid"
        | "conflict"
        | "maintenance"
        | "tooLarge"
        | "request";
    /** The flush already showed the generation notice; the caller must not show it again. */
    noticeShown?: boolean;
};

export type CheckpointResult<T = object> = ({ status: "ok" } & T) | CheckpointFailure;
export type CheckpointPolicyResult =
    { status: "available"; policy: CheckpointPolicy | null } | { status: "unavailable" };
type LoreConfirmation = { chatBaseRevision: string; pruneToken: string };
export type CheckpointLoadResult =
    | { status: "loaded"; chatRevision: string; safety: CheckpointSummary | null }
    | { status: "refresh-pending"; chatRevision: string | null; safety: CheckpointSummary | null }
    | { status: "orphaned"; names: string[]; confirmation: LoreConfirmation }
    | { status: "unknown" }
    | CheckpointFailure;

const path = "/api/chat-checkpoints";
const checkpointDeadline = { deadlineMs: 30_000 };
const address = (ref: ChatRef) => ({ characterId: ref.chaId, chatId: ref.chatId });

function requireActive(ref: ChatRef) {
    if (!isActiveChat(ref)) throw new Error("The checkpoint chat is no longer active");
}

function failure(answer: Answer): CheckpointFailure {
    if (answer.kind === "failed") {
        return answer.dispatched ? { status: "error", reason: "request" } : { status: "not-sent", reason: "admission" };
    }
    const reason =
        answer.status === 409
            ? answer.body?.reason === "generating"
                ? "generating"
                : "conflict"
            : answer.status === 404
              ? "missing"
              : answer.status === 400
                ? "invalid"
                : answer.status === 413
                  ? "tooLarge"
                  : answer.status === 503
                    ? "maintenance"
                    : "request";
    return { status: "error", reason };
}

function summary(value: unknown): value is CheckpointSummary {
    if (!isPlainObject(value) || !isPlainObject(value.preview)) return false;
    const preview = value.preview;
    return (
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        typeof value.revision === "string" &&
        ["manual", "auto", "safety"].includes(value.kind as string) &&
        [
            value.createdAt,
            value.userTurns,
            value.messageCount,
            preview.summaries,
            preview.loreEntries,
            preview.variables,
        ].every((count) => Number.isSafeInteger(count) && (count as number) >= 0) &&
        Array.isArray(preview.messages) &&
        preview.messages.length <= 2 &&
        preview.messages.every(
            (message) =>
                isPlainObject(message) &&
                (message.role === "user" || message.role === "char") &&
                typeof message.text === "string",
        )
    );
}

function policy(value: unknown): value is CheckpointPolicy | null {
    return (
        value === null ||
        (isPlainObject(value) &&
            Number.isInteger(value.autoEvery) &&
            (value.autoEvery as number) >= MIN_AUTO_EVERY &&
            (value.autoEvery as number) <= MAX_AUTO_EVERY &&
            Number.isInteger(value.autoKeep) &&
            (value.autoKeep as number) >= MIN_AUTO_KEEP &&
            (value.autoKeep as number) <= MAX_AUTO_KEEP)
    );
}

export async function listCheckpoints(ref: ChatRef): Promise<CheckpointResult<{ checkpoints: CheckpointSummary[] }>> {
    const answer = await request(`${path}?${new URLSearchParams(address(ref))}`, undefined, checkpointDeadline);
    if (
        answer.kind === "response" &&
        answer.status === 200 &&
        typeof answer.body?.epoch === "string" &&
        Array.isArray(answer.body.checkpoints) &&
        answer.body.checkpoints.every(summary)
    ) {
        return { status: "ok", checkpoints: answer.body.checkpoints };
    }
    return failure(answer);
}

export async function saveCheckpoint(
    ref: ChatRef,
    name: string,
): Promise<CheckpointResult<{ checkpoint: CheckpointSummary }>> {
    if (get(loading)) return { status: "not-sent", reason: "busy" };
    const refused = await prepare(ref);
    if (refused) return refused;
    return await writeSummary("save", { ...address(ref), name });
}

async function writeSummary(
    operation: string,
    body: Record<string, unknown>,
): Promise<CheckpointResult<{ checkpoint: CheckpointSummary }>> {
    const answer = await request(`${path}/${operation}`, body, checkpointDeadline);
    return answer.kind === "response" && answer.status === 200 && summary(answer.body?.checkpoint)
        ? { status: "ok", checkpoint: answer.body.checkpoint }
        : failure(answer);
}

/** The row's revision is captured with its id, even when a name prompt is open meanwhile. */
export async function renameCheckpoint(
    ref: ChatRef,
    checkpoint: Pick<CheckpointSummary, "id" | "revision">,
    name: string,
) {
    return await writeSummary("rename", {
        ...address(ref),
        id: checkpoint.id,
        baseRevision: checkpoint.revision,
        name,
    });
}

export async function deleteCheckpoint(
    ref: ChatRef,
    checkpoint: Pick<CheckpointSummary, "id" | "revision">,
): Promise<CheckpointResult> {
    const answer = await request(
        `${path}/delete`,
        {
            ...address(ref),
            id: checkpoint.id,
            baseRevision: checkpoint.revision,
        },
        { ...checkpointDeadline, beforeDispatch: () => requireActive(ref) },
    );
    return answer.kind === "response" && answer.status === 200 && answer.body?.ok === true
        ? { status: "ok" }
        : failure(answer);
}

async function refresh(ref: ChatRef, checkpointRevision: string | null = null): Promise<boolean> {
    const release = pinChat(ref);
    try {
        if (!findChat(ref)) {
            await loadChat(ref);
        } else if (isChatBehind(ref) || (compareRevision(heldChatRevision(ref), checkpointRevision) ?? -1) < 0) {
            markChatStale(ref);
            await refreshStaleChat(ref, { checkpointRevision });
        }
        return true;
    } catch {
        // A refresh failure must not hide a committed load, a conflict, or an unknown outcome.
        return false;
    } finally {
        release();
    }
}

/** One load attempt only. A lost answer is reconciled by a read, never by resending the load. */
export async function loadCheckpoint(
    ref: ChatRef,
    id: string,
    confirmation?: LoreConfirmation,
): Promise<CheckpointLoadResult> {
    if (get(loading)) return { status: "not-sent", reason: "busy" };
    loading.set(true);
    try {
        const refused = await prepare(ref);
        if (refused) return refused;
        const chatBaseRevision = confirmation?.chatBaseRevision ?? heldChatRevision(ref);
        if (chatBaseRevision === null) return { status: "not-sent", reason: "unsaved" };
        const answer = await request(
            `${path}/load`,
            { ...address(ref), id, chatBaseRevision, pruneToken: confirmation?.pruneToken },
            {
                ...checkpointDeadline,
                beforeDispatch: () => requireActive(ref),
            },
        );
        if (answer.kind === "failed" && !answer.dispatched) return failure(answer);
        if (answer.kind === "response") {
            if (answer.status === 200) {
                const chatRevision = typeof answer.body?.chatRevision === "string" ? answer.body.chatRevision : null;
                const safety = summary(answer.body?.safety) ? answer.body.safety : null;
                const refreshed = await refresh(ref, chatRevision);
                const order = compareRevision(heldChatRevision(ref), chatRevision);
                return refreshed && chatRevision !== null && order !== null && order >= 0
                    ? { status: "loaded", chatRevision, safety }
                    : { status: "refresh-pending", chatRevision, safety };
            }
            if (answer.status === 409 && answer.body?.reason === "generating") return failure(answer);
            if (answer.status === 409 && answer.body?.error === "chatLoreOverrideOrphaned") {
                const { entries, pruneToken } = answer.body;
                if (
                    typeof pruneToken === "string" &&
                    pruneToken &&
                    Array.isArray(entries) &&
                    entries.length > 0 &&
                    entries.every(
                        (entry) =>
                            isPlainObject(entry) &&
                            typeof entry.id === "string" &&
                            entry.id &&
                            typeof entry.name === "string" &&
                            entry.name,
                    )
                ) {
                    return {
                        status: "orphaned",
                        names: entries.map((entry) => entry.name),
                        confirmation: { chatBaseRevision, pruneToken },
                    };
                }
            }
            if (
                answer.status === 409 &&
                (answer.body?.reason === "chatTrashed" || typeof answer.body?.error === "string") &&
                (answer.body.revision === null || typeof answer.body.revision === "string")
            ) {
                await refresh(ref);
                return failure(answer);
            }
            if ([400, 404, 413].includes(answer.status)) return failure(answer);
        }
        await refresh(ref);
        return { status: "unknown" };
    } finally {
        loading.set(false);
    }
}

/** An absent route, non-JSON answer, or invalid policy is unavailable, never an off policy. */
export async function readCheckpointPolicy(ref: ChatRef): Promise<CheckpointPolicyResult> {
    const answer = await request(`${path}/policy?${new URLSearchParams(address(ref))}`, undefined, checkpointDeadline);
    return answer.kind === "response" &&
        answer.status === 200 &&
        typeof answer.body?.epoch === "string" &&
        policy(answer.body.policy)
        ? { status: "available", policy: answer.body.policy }
        : { status: "unavailable" };
}

export async function writeCheckpointPolicy(
    ref: ChatRef,
    value: CheckpointPolicy | null,
): Promise<CheckpointResult<{ policy: CheckpointPolicy | null }>> {
    const answer = await request(
        `${path}/policy`,
        {
            ...address(ref),
            ...(value === null ? { off: true } : { autoEvery: value.autoEvery, autoKeep: value.autoKeep }),
        },
        { ...checkpointDeadline, method: "PUT" },
    );
    return answer.kind === "response" && answer.status === 200 && policy(answer.body?.policy)
        ? { status: "ok", policy: answer.body.policy }
        : failure(answer);
}
