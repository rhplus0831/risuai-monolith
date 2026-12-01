import type { CheckpointPreview } from "./chatCheckpoints.ts";
import type { Chat } from "./database.ts";
import type { StructuredMemoryFileEntry } from "./structuredMemory.ts";

/**
 * Shared types and limits of the chat history (`server/src/data/chatHistoryStore.ts`): dated captures of
 * single chats, kept in a file of their own apart from the resource store. A lineage is the captures of
 * one `(characterId, chatId)`; a capture is read back as the chat file a chat export writes.
 */

/**
 * Why a capture was written: the first capture of a chat by a timed pass, a later one by a timed pass
 * after the chat changed, or one taken just before a write that destroys chat content.
 */
export type ChatHistoryReason = "first" | "timed" | "beforeLoss";

/** The reasons, in the order above. */
export const CHAT_HISTORY_REASONS = ["first", "timed", "beforeLoss"] as const satisfies readonly ChatHistoryReason[];

/**
 * A lineage's chat as the resource store has it now: there and not in the trash, there in the trash, gone
 * while its character is there, or gone with its character.
 */
export type ChatHistoryLineageState = "active" | "trashed" | "chatGone" | "characterGone";

/** The states a lineage's list filter "not connected" selects. */
export const CHAT_HISTORY_NOT_CONNECTED_STATES = [
    "chatGone",
    "characterGone",
] as const satisfies readonly ChatHistoryLineageState[];

/** One capture as listed, without its content. */
export type ChatHistoryCaptureSummary = {
    id: string;
    characterId: string;
    chatId: string;
    /** Server clock, in milliseconds. */
    createdAt: number;
    reason: ChatHistoryReason;
    pinned: boolean;
    hasMemos: boolean;
    messageCount: number;
    userTurns: number;
    preview: CheckpointPreview;
};

/**
 * One lineage as listed. The names are those of its newest capture; `orphanedAt` is when a pass last
 * found its chat gone, null while the chat is there; `state` is read from the resource store when the
 * list is made.
 */
export type ChatHistoryLineageSummary = {
    characterId: string;
    chatId: string;
    chatName: string;
    characterName: string;
    captureCount: number;
    /** The newest capture's `createdAt`, or null for a lineage with no capture left. */
    newestAt: number | null;
    orphanedAt: number | null;
    state: ChatHistoryLineageState;
};

/**
 * A capture read back: the envelope a chat export writes (`exportChat` in `src/ts/characters.ts`), with
 * no folders and `structuredMemory` only when the capture holds a memory page, event, or thread. It is
 * the capture as stored. The streaming download and restore service applies chat-file sanitization.
 */
export type ChatHistoryEnvelope = {
    type: "risuChat";
    ver: 2;
    data: Chat;
    folders: [];
    structuredMemory?: StructuredMemoryFileEntry[];
};

/** What a pass reports of its last run, as the store keeps it. */
export type ChatHistoryPassResult = {
    /** When the pass ended, server clock in milliseconds. */
    at: number;
    /** Captures written. */
    captured: number;
    /** Chats the pass named and did not examine (held by a job, or left for the next pass). */
    skipped: number;
    /** Whether free space was short, so the pass wrote no capture. */
    shortage: boolean;
    /** Captures before a loss that failed, as the pass's caller counted them. */
    hookErrors: number;
    /** What stopped the pass, or null. */
    error: string | null;
};

/** What a delete names: captures by id, one lineage, every lineage not connected, or everything. */
export type ChatHistoryDeleteScope =
    | { scope: "captures"; ids: readonly string[] }
    | { scope: "lineage"; characterId: string; chatId: string }
    | { scope: "notConnected" }
    | { scope: "all" };

/** The page size of a lineage or capture list when the request names none. */
export const CHAT_HISTORY_LIST_LIMIT = 50;
/** The largest page a lineage or capture list answers. */
export const MAX_CHAT_HISTORY_LIST_LIMIT = 200;
/** At most this many captures are pinned at once; pinning another is refused. */
export const MAX_PINNED_CHAT_HISTORY_CAPTURES = 200;

/** Replacement generations are opaque URL-safe tokens. */
export function isChatHistoryGeneration(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[^A-Za-z0-9_-]/.test(value);
}

/** The chat history routes' prefix (`server/src/routes/chatHistory.ts`). */
export const CHAT_HISTORY_PATH = "/api/chat-history";
export const CHAT_HISTORY_STATUS_PATH = `${CHAT_HISTORY_PATH}/status`;
export const CHAT_HISTORY_CHATS_PATH = `${CHAT_HISTORY_PATH}/chats`;
export const CHAT_HISTORY_CAPTURES_PATH = `${CHAT_HISTORY_PATH}/captures`;
export const CHAT_HISTORY_DOWNLOAD_PATH = `${CHAT_HISTORY_PATH}/download`;
export const CHAT_HISTORY_RESTORE_PATH = `${CHAT_HISTORY_PATH}/restore`;
export const CHAT_HISTORY_PIN_PATH = `${CHAT_HISTORY_PATH}/pin`;
export const CHAT_HISTORY_DELETE_PATH = `${CHAT_HISTORY_PATH}/delete`;
export const CHAT_HISTORY_RUN_PATH = `${CHAT_HISTORY_PATH}/run`;
export const CHAT_HISTORY_EXPORT_PATH = `${CHAT_HISTORY_PATH}/export`;
export const CHAT_HISTORY_IMPORT_PATH = `${CHAT_HISTORY_PATH}/import`;

/** The most capture ids one `captures` delete names. */
export const MAX_CHAT_HISTORY_DELETE_IDS = 1000;
/** The longest capture id a request may name; the store's own ids are UUIDs. */
export const MAX_CHAT_HISTORY_CAPTURE_ID_LENGTH = 128;

/**
 * `GET /api/chat-history/status`: the history's state and the `chatHistoryEnabled` setting. An
 * unavailable store is this answer too, with the reason, so a panel can show it.
 */
export type ChatHistoryStatusAnswer =
    | {
          available: true;
          enabled: boolean;
          captures: number;
          lineages: number;
          /** The sum of the stored pages' UTF-8 lengths. */
          countedBytes: number;
          /** The history file's size with its WAL. */
          fileBytes: number;
          lastPass: ChatHistoryPassResult | null;
          /** The last cleanup left the counted bytes over the cap with only protected captures. */
          overCap: boolean;
      }
    | { available: false; enabled: boolean; reason: string };

/**
 * `GET /api/chat-history/chats?cursor&limit&characterId&notConnected=1`: lineages in creation order.
 * `next` is the cursor of the following page, or null after the last one.
 */
export type ChatHistoryLineagePage = { lineages: ChatHistoryLineageSummary[]; next: number | null };

/** `GET /api/chat-history/captures?characterId&chatId&cursor&limit`: one lineage's captures, newest first. */
export type ChatHistoryCapturePage = { captures: ChatHistoryCaptureSummary[]; next: number | null };

/** Download a capture as a streamed chat file, optionally including private memos. */
export type ChatHistoryDownloadRequest = { id: string; includeMemos?: boolean };
/** Create a fresh chat in the captured character, with an optional localized date label. */
export type ChatHistoryRestoreRequest = { id: string; createdAtLabel?: string };
export type ChatHistoryRestoreAnswer = {
    chatId: string;
    characterId: string;
    name: string;
    memoryOutcome: "none" | "restored" | "skipped";
};

/** `POST /api/chat-history/pin`: sets (`true`) or clears a capture's pin. */
export type ChatHistoryPinRequest = { id: string; pinned: boolean };
export type ChatHistoryPinAnswer = { capture: ChatHistoryCaptureSummary };

/** `POST /api/chat-history/delete`'s body is a `ChatHistoryDeleteScope`; pinned captures go too. */
export type ChatHistoryDeleteRequest = ChatHistoryDeleteScope;

/** What a delete removed: captures, lineages, and the pages only those captures named, with their bytes. */
export type ChatHistoryDeleteAnswer = { captures: number; lineages: number; pagesRemoved: number; bytesFreed: number };

/** `POST /api/chat-history/run` (an empty or `{}` body): a pass now, answered when it ends. */
export type ChatHistoryRanAnswer = { outcome: "ran"; result: ChatHistoryPassResult };

/**
 * `POST /api/chat-history/import[?replace=1]` (the history file as the raw body): the history now holds
 * exactly the file's lineages, captures, and pages, with the counted bytes recounted from them.
 */
export type ChatHistoryImportAnswer = { lineages: number; captures: number; pages: number; countedBytes: number };

/**
 * The stable codes of a refused chat history request, in `ChatHistoryErrorAnswer.error`:
 * - `invalidJson` 400: the body is not a JSON object or array.
 * - `invalidRequest` 400: an unknown key, a value of the wrong kind, or an invalid id in the body.
 * - `invalidQuery` 400: an unknown or repeated query parameter, or an invalid id, flag, or generation in it.
 * - `invalidCursor`, `invalidLimit` 400: not a positive integer.
 * - `missing` 404: no such capture, or no lineage of that chat.
 * - `characterGone` 404, `groupArchived` 409: restore cannot create a chat in its captured owner.
 * - `epochMismatch` 409: the resource store epoch changed while preparing the restore.
 * - `corrupt` 422: a page the capture names is missing or does not match its hash.
 * - `pinLimit` 409: `MAX_PINNED_CHAT_HISTORY_CAPTURES` captures are pinned already.
 * - `running` 409, `maintenance` 409: a pass is running, or a whole-store maintenance is active.
 * - `replaceRequired` 409: the import requires confirmation for the current history snapshot,
 *   identified by its `captures` count and `generation` token.
 * - `importRunning` 409: another history file import is running.
 * - `invalidFile` 400: the uploaded file is not a history file the import takes, with what failed as `reason`.
 * - `tooLarge` 413: the uploaded file is over the server's import cap (`RISU_MAX_IMPORT_BYTES`).
 * - `insufficientStorage` 507: the server's disk has too little free space for the export or the import.
 * - `closed` 503: the server is shutting down.
 * - `unavailable` 503: the history file could not be used, with the store's `reason`.
 * - `failed` 500: the store failed, with its error as `reason`.
 * - `settingsReadFailed` 500: the `chatHistoryEnabled` setting could not be read.
 */
export type ChatHistoryErrorCode =
    | "invalidJson"
    | "invalidRequest"
    | "invalidQuery"
    | "invalidCursor"
    | "invalidLimit"
    | "missing"
    | "characterGone"
    | "groupArchived"
    | "epochMismatch"
    | "corrupt"
    | "pinLimit"
    | "running"
    | "maintenance"
    | "replaceRequired"
    | "importRunning"
    | "invalidFile"
    | "tooLarge"
    | "insufficientStorage"
    | "closed"
    | "unavailable"
    | "failed"
    | "settingsReadFailed";

/**
 * A refused chat history request; `captures` and `generation` come with `replaceRequired`. A body over the routes'
 * cap answers 413 with the shared body limiter's `{ error: "Request body too large" }` instead.
 */
export type ChatHistoryErrorAnswer = {
    error: ChatHistoryErrorCode;
    reason?: string;
    captures?: number;
    generation?: string;
};
