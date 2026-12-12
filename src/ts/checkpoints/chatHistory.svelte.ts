import { get, writable } from "svelte/store";
import { language } from "src/lang";
import type { CheckpointPreview } from "../../../shared/chatCheckpoints.ts";
import {
    CHAT_HISTORY_CAPTURES_PATH,
    CHAT_HISTORY_CHATS_PATH,
    CHAT_HISTORY_DELETE_PATH,
    CHAT_HISTORY_EXPORT_PATH,
    CHAT_HISTORY_IMPORT_PATH,
    CHAT_HISTORY_PIN_PATH,
    CHAT_HISTORY_DOWNLOAD_PATH,
    CHAT_HISTORY_RESTORE_PATH,
    CHAT_HISTORY_REASONS,
    CHAT_HISTORY_RUN_PATH,
    CHAT_HISTORY_STATUS_PATH,
    isChatHistoryGeneration,
    MAX_PINNED_CHAT_HISTORY_CAPTURES,
    type ChatHistoryCapturePage,
    type ChatHistoryCaptureSummary,
    type ChatHistoryDeleteAnswer,
    type ChatHistoryDeleteScope,
    type ChatHistoryErrorCode,
    type ChatHistoryImportAnswer,
    type ChatHistoryLineagePage,
    type ChatHistoryLineageState,
    type ChatHistoryLineageSummary,
    type ChatHistoryPassResult,
    type ChatHistoryRanAnswer,
    type ChatHistoryRestoreAnswer,
    type ChatHistoryStatusAnswer,
} from "../../../shared/chatHistory.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { confirmExportChatMemos } from "../characters";
import { streamToFile } from "../drive/streamToFile";
import { alertClear, alertError } from "../alert";
import { isArchivedGroup } from "../storage/archivedGroup";
import { findCharacter } from "../storage/characterStore.svelte";
import { readWithDeadline } from "../storage/readDeadline";
import { authFetch, ensureAuth } from "../storage/serverAuth";
import { selectSingleFileHandle } from "../util";

/**
 * The chat history client (`/api/chat-history`, `server/src/routes/chatHistory.ts`). A request signs in
 * first (`ensureAuth`) and then runs `authFetch` and the JSON body under one 30 s deadline, always
 * `no-store`. `runChatHistoryPass` and `deleteChatHistory` wait for the answer or a connection failure.
 * A fixed deadline could report failure while a pass still runs or a large delete commits. The history
 * file transfers also have no deadline because their bodies span the whole file.
 * `exportChatHistoryFile` streams the download into a `chat-history-<date>.sqlite`
 * file (`streamToFile`), and `importChatHistoryFile` uploads a picked `File` unread as the raw body, with
 * the generation from status or `replaceRequired` when the person confirms replacement. The routes carry no
 * resource epoch header. Restore checks maintenance and the admission epoch on the server. Every answer
 * is checked before use: a refusal keeps the server's `ChatHistoryErrorCode` (`refused`), told apart
 * from no answer at all and from an answer that is neither the route's nor a coded refusal (`failed`).
 *
 * Capture downloads stream directly to disk. Restore creates the chat on the server and publishes it
 * through the resource feed. Both wait without a deadline and carry only the capture id and options.
 */

/** A capture dialog's lineage, with the names its title and a saved file use after the chat or character is gone. */
export type ChatHistoryDialogTarget = {
    characterId: string;
    chatId: string;
    chatName: string;
    characterName: string;
};

/** The lineage whose capture dialog is open (null: closed). */
export const chatHistoryDialog = writable<ChatHistoryDialogTarget | null>(null);

const busy = writable(false);
/**
 * Whether a capture dialog action runs, from its first prompt or request until the list is read again:
 * the dialog's controls, its close button, and Escape wait for it.
 */
export const chatHistoryBusy = { subscribe: busy.subscribe };

/**
 * A request that did not answer its route's answer: `refused` with the server's code (and its `reason`
 * text as `detail`), or `failed` with `request` when no answer came (the sign-in, the connection, or the
 * deadline failed) and `answer` for any other answer (a malformed body, the limiter's 429, the body
 * limit's 413, the shutdown's 503).
 */
export type ChatHistoryFailure =
    | { outcome: "refused"; reason: ChatHistoryErrorCode; detail?: string }
    | { outcome: "failed"; reason: "request" | "answer"; error: string };

export type ChatHistoryResult<T> = { outcome: "ok"; value: T } | ChatHistoryFailure;

/** How "New chat from this capture" ended: a created chat, a missing or archived owner, or a failed read. */
export type ChatHistoryNewChatResult =
    | ({ outcome: "ok" } & Omit<ChatHistoryRestoreAnswer, "characterId">)
    | { outcome: "characterGone" }
    | { outcome: "groupArchived" }
    | ChatHistoryFailure;

/** How "Save as file" ended: the download succeeded, was cancelled, or failed. */
export type ChatHistorySaveResult = { outcome: "ok" } | { outcome: "cancelled" } | ChatHistoryFailure;

function downloadResult(saved: boolean | null): ChatHistorySaveResult {
    if (saved === null) return { outcome: "cancelled" };
    return saved ? { outcome: "ok" } : { outcome: "failed", reason: "request", error: "The file could not be opened" };
}

/**
 * How a history file import ended: success, a challenge for the current capture count and generation,
 * or another refusal or failure.
 */
export type ChatHistoryImportResult =
    | { outcome: "ok"; value: ChatHistoryImportAnswer }
    | { outcome: "replaceRequired"; captures: number; generation: string }
    | ChatHistoryFailure;

const DEADLINE_MS = 30_000;

/** Every `ChatHistoryErrorCode`, so a refusal is told from another answer's `error` text. */
const ERROR_CODES: Record<ChatHistoryErrorCode, true> = {
    invalidJson: true,
    invalidRequest: true,
    invalidQuery: true,
    invalidCursor: true,
    invalidLimit: true,
    missing: true,
    characterGone: true,
    groupArchived: true,
    epochMismatch: true,
    corrupt: true,
    pinLimit: true,
    running: true,
    maintenance: true,
    replaceRequired: true,
    importRunning: true,
    invalidFile: true,
    tooLarge: true,
    insufficientStorage: true,
    closed: true,
    unavailable: true,
    failed: true,
    settingsReadFailed: true,
};

type Answer = { kind: "response"; status: number; body: unknown } | { kind: "failed"; error: string };

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * One request: a GET without `body`, else a JSON POST. A body that does not parse answers null.
 * `deadlineMs` bounds the fetch and the body together; null waits for the answer however long it takes.
 */
async function send(
    path: string,
    body?: Record<string, unknown>,
    deadlineMs: number | null = DEADLINE_MS,
): Promise<Answer> {
    const init: RequestInit =
        body === undefined
            ? { cache: "no-store" }
            : {
                  method: "POST",
                  cache: "no-store",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
              };
    const read = async (signal?: AbortSignal) => {
        const response = await authFetch(path, signal ? { ...init, signal } : init);
        signal?.throwIfAborted();
        let parsed: unknown = null;
        try {
            parsed = await response.json();
        } catch {
            // Not JSON: no answer of the route and no coded refusal.
        }
        return { kind: "response" as const, status: response.status, body: parsed };
    };
    try {
        await ensureAuth();
        return deadlineMs === null
            ? await read()
            : await readWithDeadline(deadlineMs, "The chat history request timed out", read);
    } catch (error) {
        return { kind: "failed", error: errorText(error) };
    }
}

function unanswered(answer: Answer): ChatHistoryFailure {
    if (answer.kind === "failed") {
        return { outcome: "failed", reason: "request", error: answer.error };
    }
    const { status, body } = answer;
    if (
        status >= 400 &&
        isPlainObject(body) &&
        typeof body.error === "string" &&
        Object.hasOwn(ERROR_CODES, body.error)
    ) {
        const reason = body.error as ChatHistoryErrorCode;
        return typeof body.reason === "string"
            ? { outcome: "refused", reason, detail: body.reason }
            : { outcome: "refused", reason };
    }
    return { outcome: "failed", reason: "answer", error: `Unexpected chat history answer (${status})` };
}

function isCount(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPreview(value: unknown): value is CheckpointPreview {
    return (
        isPlainObject(value) &&
        [value.summaries, value.loreEntries, value.variables].every(isCount) &&
        Array.isArray(value.messages) &&
        value.messages.every(
            (message) =>
                isPlainObject(message) &&
                (message.role === "user" || message.role === "char") &&
                typeof message.text === "string",
        )
    );
}

function isCaptureSummary(value: unknown): value is ChatHistoryCaptureSummary {
    return (
        isPlainObject(value) &&
        typeof value.id === "string" &&
        typeof value.characterId === "string" &&
        typeof value.chatId === "string" &&
        isCount(value.createdAt) &&
        (CHAT_HISTORY_REASONS as readonly unknown[]).includes(value.reason) &&
        typeof value.pinned === "boolean" &&
        typeof value.hasMemos === "boolean" &&
        isCount(value.messageCount) &&
        isCount(value.userTurns) &&
        isPreview(value.preview)
    );
}

/** A page's `next`: null after the last page, else the positive cursor of the following one. */
function isNext(value: unknown): value is number | null {
    return value === null || (Number.isSafeInteger(value) && (value as number) > 0);
}

/** Every `ChatHistoryLineageState`, so a listed lineage's state is one the panel can name. */
const LINEAGE_STATES: Record<ChatHistoryLineageState, true> = {
    active: true,
    trashed: true,
    chatGone: true,
    characterGone: true,
};

function isTime(value: unknown): value is number | null {
    return value === null || isCount(value);
}

function isLineageSummary(value: unknown): value is ChatHistoryLineageSummary {
    return (
        isPlainObject(value) &&
        typeof value.characterId === "string" &&
        typeof value.chatId === "string" &&
        typeof value.chatName === "string" &&
        typeof value.characterName === "string" &&
        isCount(value.captureCount) &&
        isTime(value.newestAt) &&
        isTime(value.orphanedAt) &&
        typeof value.state === "string" &&
        Object.hasOwn(LINEAGE_STATES, value.state)
    );
}

function isPassResult(value: unknown): value is ChatHistoryPassResult {
    return (
        isPlainObject(value) &&
        [value.at, value.captured, value.skipped, value.hookErrors].every(isCount) &&
        typeof value.shortage === "boolean" &&
        (value.error === null || typeof value.error === "string")
    );
}

function isStatusAnswer(value: unknown): value is ChatHistoryStatusAnswer {
    if (!isPlainObject(value) || typeof value.enabled !== "boolean") {
        return false;
    }
    if (value.available === false) {
        return typeof value.reason === "string";
    }
    return (
        value.available === true &&
        (value.generation === undefined || isChatHistoryGeneration(value.generation)) &&
        [value.captures, value.lineages, value.countedBytes, value.fileBytes].every(isCount) &&
        (value.lastPass === null || isPassResult(value.lastPass)) &&
        typeof value.overCap === "boolean"
    );
}

function isDeleteAnswer(value: unknown): value is ChatHistoryDeleteAnswer {
    return (
        isPlainObject(value) && [value.captures, value.lineages, value.pagesRemoved, value.bytesFreed].every(isCount)
    );
}

function isImportAnswer(value: unknown): value is ChatHistoryImportAnswer {
    return isPlainObject(value) && [value.lineages, value.captures, value.pages, value.countedBytes].every(isCount);
}

/**
 * One page of a lineage's captures, newest first. The first page sends no cursor (the route takes only
 * positive ones); a later one sends the `next` of the page before it. A lineage the store does not have is
 * refused `missing`.
 */
export async function listChatHistoryCaptures(
    lineage: { characterId: string; chatId: string },
    cursor?: number,
    limit?: number,
): Promise<ChatHistoryResult<ChatHistoryCapturePage>> {
    const query = new URLSearchParams({ characterId: lineage.characterId, chatId: lineage.chatId });
    if (cursor !== undefined) {
        query.set("cursor", String(cursor));
    }
    if (limit !== undefined) {
        query.set("limit", String(limit));
    }
    const answer = await send(`${CHAT_HISTORY_CAPTURES_PATH}?${query}`);
    if (answer.kind === "response" && answer.status === 200 && isPlainObject(answer.body)) {
        const { captures, next } = answer.body;
        if (Array.isArray(captures) && captures.every(isCaptureSummary) && isNext(next)) {
            return { outcome: "ok", value: { captures, next } };
        }
    }
    return unanswered(answer);
}

/**
 * The history's state and the `chatHistoryEnabled` setting. An unavailable store is an answer too
 * (`available: false` with its reason), not a refusal.
 */
export async function readChatHistoryStatus(): Promise<ChatHistoryResult<ChatHistoryStatusAnswer>> {
    const answer = await send(CHAT_HISTORY_STATUS_PATH);
    return answer.kind === "response" && answer.status === 200 && isStatusAnswer(answer.body)
        ? { outcome: "ok", value: answer.body }
        : unanswered(answer);
}

/**
 * One page of lineages in creation order, with their state. The first page sends no cursor; a later one
 * sends the `next` of the page before it. `characterId` keeps one character's lineages, and `notConnected`
 * only those whose chat or character is gone (sent as `notConnected=1`, the one value the route takes, and
 * left out otherwise).
 */
export async function listChatHistoryLineages(
    options: { cursor?: number; limit?: number; characterId?: string; notConnected?: boolean } = {},
): Promise<ChatHistoryResult<ChatHistoryLineagePage>> {
    const query = new URLSearchParams();
    if (options.cursor !== undefined) {
        query.set("cursor", String(options.cursor));
    }
    if (options.limit !== undefined) {
        query.set("limit", String(options.limit));
    }
    if (options.characterId !== undefined) {
        query.set("characterId", options.characterId);
    }
    if (options.notConnected) {
        query.set("notConnected", "1");
    }
    const search = query.toString();
    const answer = await send(search ? `${CHAT_HISTORY_CHATS_PATH}?${search}` : CHAT_HISTORY_CHATS_PATH);
    if (answer.kind === "response" && answer.status === 200 && isPlainObject(answer.body)) {
        const { lineages, next } = answer.body;
        if (Array.isArray(lineages) && lineages.every(isLineageSummary) && isNext(next)) {
            return { outcome: "ok", value: { lineages, next } };
        }
    }
    return unanswered(answer);
}

/**
 * Runs a pass now and answers its result when it ends, with no deadline (see the module header). A pass
 * already running, timed or asked for elsewhere, is refused `running`, a whole-store maintenance
 * `maintenance`; a closing server `closed`, an unavailable store `unavailable`.
 */
export async function runChatHistoryPass(): Promise<ChatHistoryResult<ChatHistoryRanAnswer>> {
    const answer = await send(CHAT_HISTORY_RUN_PATH, {}, null);
    return answer.kind === "response" &&
        answer.status === 200 &&
        isPlainObject(answer.body) &&
        answer.body.outcome === "ran" &&
        isPassResult(answer.body.result)
        ? { outcome: "ok", value: { outcome: "ran", result: answer.body.result } }
        : unanswered(answer);
}

/** Sets or clears a capture's pin; answers the capture as it is now (`pinLimit` past the cap). */
export async function pinChatHistoryCapture(
    id: string,
    pinned: boolean,
): Promise<ChatHistoryResult<ChatHistoryCaptureSummary>> {
    const answer = await send(CHAT_HISTORY_PIN_PATH, { id, pinned });
    return answer.kind === "response" &&
        answer.status === 200 &&
        isPlainObject(answer.body) &&
        isCaptureSummary(answer.body.capture)
        ? { outcome: "ok", value: answer.body.capture }
        : unanswered(answer);
}

/** Deletes what `scope` names, pinned captures included; ids the store does not have delete nothing. */
export async function deleteChatHistory(
    scope: ChatHistoryDeleteScope,
): Promise<ChatHistoryResult<ChatHistoryDeleteAnswer>> {
    const answer = await send(CHAT_HISTORY_DELETE_PATH, { ...scope }, null);
    return answer.kind === "response" && answer.status === 200 && isDeleteAnswer(answer.body)
        ? { outcome: "ok", value: answer.body }
        : unanswered(answer);
}

/** The exported history file's name without its extension: `chat-history-YYYY-MM-DD`, local time. */
function chatHistoryFileName(date = new Date()): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `chat-history-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Downloads the server's history file into `chat-history-<local date>.sqlite`, with no deadline (see the
 * module header): the server answers once its compact copy is made, and the body is the whole file. A
 * refusal before the download keeps its code; a download that fails or is cut short (the server errors
 * the body and sends its `Content-Length`) leaves no file and answers `failed` `request`.
 */
export async function exportChatHistoryFile(): Promise<ChatHistorySaveResult> {
    let response: Response;
    try {
        await ensureAuth();
        response = await authFetch(CHAT_HISTORY_EXPORT_PATH, {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: "{}",
        });
    } catch (error) {
        return { outcome: "failed", reason: "request", error: errorText(error) };
    }
    if (response.status !== 200 || !response.body) {
        let parsed: unknown = null;
        try {
            parsed = await response.json();
        } catch {
            // Not JSON: no coded refusal.
        }
        return unanswered({ kind: "response", status: response.status, body: parsed });
    }
    try {
        const label = language.storagePage.chatHistory.panel.exporting;
        return downloadResult(await streamToFile(response, label, chatHistoryFileName(), undefined, "sqlite"));
    } catch (error) {
        return { outcome: "failed", reason: "request", error: errorText(error) };
    }
}

/** Asks the person for a history file to import (`.sqlite`), unread; null when none was picked. */
export async function pickChatHistoryFile(): Promise<File | null> {
    return await selectSingleFileHandle(["sqlite"]);
}

/**
 * Replaces the server's history with `file`, sent unread as the raw body with no deadline (see the module
 * header). On `replaceRequired`, the caller can ask the person to confirm the capture count, then send
 * the same `file` with `replace` and the generation from that answer.
 */
export async function importChatHistoryFile(
    file: File,
    replace = false,
    generation?: string,
): Promise<ChatHistoryImportResult> {
    let url = CHAT_HISTORY_IMPORT_PATH;
    if (replace) {
        if (!isChatHistoryGeneration(generation)) {
            return { outcome: "failed", reason: "request", error: "A replacement generation is required" };
        }
        url += `?replace=1&generation=${encodeURIComponent(generation)}`;
    }
    let answer: Answer;
    try {
        await ensureAuth();
        const response = await authFetch(url, {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/octet-stream" },
            body: file,
        });
        let parsed: unknown = null;
        try {
            parsed = await response.json();
        } catch {
            // Not JSON: no answer of the route and no coded refusal.
        }
        answer = { kind: "response", status: response.status, body: parsed };
    } catch (error) {
        answer = { kind: "failed", error: errorText(error) };
    }
    if (answer.kind === "response") {
        const { status, body } = answer;
        if (status === 200 && isImportAnswer(body)) {
            return { outcome: "ok", value: body };
        }
        if (isPlainObject(body) && body.error === "replaceRequired") {
            if (status === 409 && isCount(body.captures) && isChatHistoryGeneration(body.generation)) {
                return { outcome: "replaceRequired", captures: body.captures, generation: body.generation };
            }
            return {
                outcome: "failed",
                reason: "answer",
                error: `Invalid chat history replacement challenge (${status})`,
            };
        }
    }
    return unanswered(answer);
}

/** Creates a fresh chat on the server; the resource feed supplies it to open tabs. */
export async function newChatFromCapture(
    target: ChatHistoryDialogTarget,
    capture: Pick<ChatHistoryCaptureSummary, "id" | "createdAt">,
): Promise<ChatHistoryNewChatResult> {
    const character = findCharacter(target.characterId);
    if (isArchivedGroup(character)) return { outcome: "groupArchived" };
    if (!character) return { outcome: "characterGone" };
    const answer = await send(
        CHAT_HISTORY_RESTORE_PATH,
        {
            id: capture.id,
            createdAtLabel: new Date(capture.createdAt).toLocaleString(),
        },
        null,
    );
    if (answer.kind === "response" && answer.status === 200 && isPlainObject(answer.body)) {
        const { chatId, characterId, name, memoryOutcome } = answer.body;
        if (
            typeof chatId === "string" &&
            typeof characterId === "string" &&
            typeof name === "string" &&
            (memoryOutcome === "none" || memoryOutcome === "restored" || memoryOutcome === "skipped")
        ) {
            if (memoryOutcome === "skipped") alertError(language.structuredMemory.memoryFile.restoreFailed(name));
            return { outcome: "ok", chatId, name, memoryOutcome };
        }
    }
    const failure = unanswered(answer);
    return failure.outcome === "refused" && (failure.reason === "characterGone" || failure.reason === "groupArchived")
        ? { outcome: failure.reason }
        : failure;
}

/** Prompts for private memos before requesting the streamed capture file. */
export async function saveCaptureFile(
    target: ChatHistoryDialogTarget,
    capture: Pick<ChatHistoryCaptureSummary, "id" | "hasMemos">,
): Promise<ChatHistorySaveResult> {
    try {
        const includeMemos = capture.hasMemos && (await confirmExportChatMemos(language.chatMemos.exportQuestion));
        await ensureAuth();
        const response = await authFetch(CHAT_HISTORY_DOWNLOAD_PATH, {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: capture.id, includeMemos }),
        });
        if (response.status !== 200 || !response.body) {
            const body: unknown = await response.json().catch(() => null);
            return unanswered({ kind: "response", status: response.status, body });
        }
        const fileName = `${target.characterName}_${new Date().toJSON()}_chat`.replace(/[<>:"/\\|?*\.\,]/g, "");
        return downloadResult(
            await streamToFile(response, language.storagePage.chatHistory.panel.exporting, fileName, undefined, "json"),
        );
    } catch (error) {
        return { outcome: "failed", reason: "request", error: errorText(error) };
    } finally {
        alertClear();
    }
}

/**
 * Runs `action` as the one capture dialog action, holding `chatHistoryBusy` until it settles. Answers
 * false, running nothing, while another action holds it.
 */
export async function runChatHistoryAction(action: () => Promise<void>): Promise<boolean> {
    if (get(busy)) {
        return false;
    }
    busy.set(true);
    try {
        await action();
        return true;
    } finally {
        busy.set(false);
    }
}

/** `text` followed by the server's reason, which says why the history file cannot be used or what failed. */
function withDetail(text: string, failure: ChatHistoryFailure): string {
    return failure.outcome === "refused" && failure.detail ? `${text} (${failure.detail})` : text;
}

/** The notice for a request that did not answer its route's answer. */
export function chatHistoryFailureText(failure: ChatHistoryFailure): string {
    const errors = language.storagePage.chatHistory.dialog.errors;
    switch (failure.reason) {
        case "characterGone":
        case "groupArchived":
        case "epochMismatch":
        case "missing":
        case "corrupt":
        case "closed":
        case "request":
        case "answer":
            return errors[failure.reason];
        case "pinLimit":
            return errors.pinLimit(MAX_PINNED_CHAT_HISTORY_CAPTURES);
        case "unavailable":
            return withDetail(errors.unavailable, failure);
        case "failed":
        case "settingsReadFailed":
            return withDetail(errors.failed, failure);
        case "running":
        case "maintenance":
            return errors.busy;
        case "replaceRequired":
        case "importRunning":
        case "tooLarge":
        case "insufficientStorage":
            return errors[failure.reason];
        case "invalidFile":
            return withDetail(errors.invalidFile, failure);
        case "invalidJson":
        case "invalidRequest":
        case "invalidQuery":
        case "invalidCursor":
        case "invalidLimit":
            return errors.invalid;
    }
}
