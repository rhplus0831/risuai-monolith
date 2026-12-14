import {
    PROMPT_SNAPSHOTS_CHAT_PATH,
    PROMPT_SNAPSHOTS_PATH,
    type ChatPromptSnapshotsResponse,
    type PromptSnapshotRecord,
} from "../../../shared/promptSnapshots.ts";
import { authFetch } from "../storage/serverAuth";

/**
 * Client for `/api/prompt-snapshots`: per-chat usage/cost summaries and full redacted wire prompt
 * snapshots used by `PromptCacheInspectorModal.svelte`.
 */

export class PromptSnapshotError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
        this.name = "PromptSnapshotError";
    }
}

async function failure(response: Response): Promise<PromptSnapshotError> {
    let message = `HTTP ${response.status}`;
    try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body?.error === "string" && body.error !== "") {
            message = body.error;
        }
    } catch {}
    return new PromptSnapshotError(message, response.status);
}

/** Chronological prompt snapshot list and full-chat usage/cost totals for one chat. */
export async function listChatPromptSnapshots(
    chaId: string,
    chatId: string,
    options: { signal?: AbortSignal } = {},
): Promise<ChatPromptSnapshotsResponse> {
    const url = `${PROMPT_SNAPSHOTS_CHAT_PATH}/${encodeURIComponent(chaId)}/${encodeURIComponent(chatId)}`;
    const response = await authFetch(url, { cache: "no-store", signal: options.signal });
    if (!response.ok) throw await failure(response);
    return (await response.json()) as ChatPromptSnapshotsResponse;
}

/** One prompt snapshot including its stored redacted wire body JSON, or null when missing/pruned. */
export async function readPromptSnapshot(
    id: string,
    options: { signal?: AbortSignal } = {},
): Promise<PromptSnapshotRecord | null> {
    const url = `${PROMPT_SNAPSHOTS_PATH}/${encodeURIComponent(id)}`;
    const response = await authFetch(url, { cache: "no-store", signal: options.signal });
    if (response.status === 404) return null;
    if (!response.ok) throw await failure(response);
    return (await response.json()) as PromptSnapshotRecord;
}

/** Clears stored prompt snapshots for one chat. */
export async function clearChatPromptSnapshots(chaId: string, chatId: string): Promise<void> {
    const url = `${PROMPT_SNAPSHOTS_CHAT_PATH}/${encodeURIComponent(chaId)}/${encodeURIComponent(chatId)}`;
    const response = await authFetch(url, { method: "DELETE", cache: "no-store" });
    if (!response.ok) throw await failure(response);
}
