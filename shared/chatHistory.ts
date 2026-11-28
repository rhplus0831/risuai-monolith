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
 * the capture as stored; what a chat file leaves out of a chat is removed by the client that writes it.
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
