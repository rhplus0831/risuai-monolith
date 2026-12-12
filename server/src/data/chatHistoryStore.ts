import { checkpointWal } from "./sqliteMaintenance.ts";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { CHECKPOINT_PREVIEW_TEXT_LENGTH, truncateCheckpointText } from "../../../shared/chatCheckpoints.ts";
import type { CheckpointPreview } from "../../../shared/chatCheckpoints.ts";
import {
    CHAT_HISTORY_LIST_LIMIT,
    CHAT_HISTORY_NOT_CONNECTED_STATES,
    CHAT_HISTORY_REASONS,
    isChatHistoryGeneration,
    MAX_CHAT_HISTORY_LIST_LIMIT,
    MAX_PINNED_CHAT_HISTORY_CAPTURES,
} from "../../../shared/chatHistory.ts";
import type {
    ChatHistoryCaptureSummary,
    ChatHistoryDeleteScope,
    ChatHistoryEnvelope,
    ChatHistoryLineageState,
    ChatHistoryLineageSummary,
    ChatHistoryPassResult,
    ChatHistoryReason,
} from "../../../shared/chatHistory.ts";
import type { Chat, Message } from "../../../shared/database.ts";
import { normalizeCandidateFields } from "../../../shared/rerollCandidates.ts";
import { isValidResourceId, type InlayResource, RESOURCE_KIND } from "../../../shared/resources.ts";
import type { MemoryEvent, MemoryPage, MemoryThread, MemoryFact } from "../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { COUNT_USER_TURNS_SQL } from "./chatStore.ts";
import { isAssetStorageKey } from "../routes/storage.ts";
import { collectUpstreamAssetReferences } from "./upstream/assetReferences.ts";
import { contentPageHash, cutRowPages } from "./contentPages.ts";
import { MEMORY_RECORD_TABLES } from "./memoryStore.ts";
import { BUSY_TIMEOUT_MS } from "./resourceStore.ts";

/**
 * The chat history: dated, content-addressed captures of single chats, in a SQLite file of its own
 * (`save/data/chat-history.sqlite` in production; the caller passes the path). The file is in no
 * snapshot, version-2 archive, or upstream export, and a restore or an import of the resource store
 * leaves it as it is.
 *
 * What a capture holds: the chat's message rows as stored, in position order; every top-level field of
 * its stored metadata (`chatMetadata.meta`), each as a page of its own, so a capture stands without its chat;
 * and its structured memory pages (including trashed pages, which a chat export leaves out), events,
 * threads, and facts in chunks listed on a manifest page. As in a checkpoint, each chunk is a JSON
 * array of strings containing the rows' stored text. A capture also
 * records whether the chat held a memory row of any kind, runs included (`memoryRows`): a chat file's
 * export removes the messages' memory receipts of a chat that did. Memory runs, chapters, a rebuild's
 * staged rows, `memory_state`, the trash mark, generation fences, checkpoints, and the checkpoint policy
 * are not captured. Rows are cut into pages by the checkpoint store's rule (`contentPages.ts`), so a
 * chat that only grew adds only its last pages. The memory manifest may also hold dependencies:
 * resolved character asset keys and the inlay records referenced by messages, metadata or memory. This
 * optional extension leaves older v1 manifests readable and keeps dependencies in the content hash,
 * byte accounting, page references, and asset retention walk.
 *
 * A lineage is the captures of one `(characterId, chatId)`. It keeps the key its chat was last examined
 * at, `(epoch, chats.seq, chats.revision, memory_state.revision)`, the last 0 for a chat without that
 * row. `examine` reads a chat only when its key differs from the lineage's, compares a hash over what a
 * capture holds (`contentHash`: the message page hashes in order, the field page hashes by name, the
 * memory manifest's hash, and `memoryRows`) with the lineage's newest capture, and writes a capture only
 * when they differ; equal content moves only the key. The key stored is the one read together with the
 * chat. A deleted capture clears its lineage's key, so a stored key always names content the lineage's
 * newest capture holds.
 *
 * Reads of the resource store use one read-only connection of this store's own (`databaseFile`), with
 * the main connection's busy timeout. Each call reads in one read transaction that begins and ends in
 * that synchronous call, so a chat is read whole as last committed, also while the main connection holds
 * an open write transaction, and no read transaction outlives the call. A failure to read the resource
 * store answers `failed`, never `missing`: no lineage is marked orphaned or deleted as not connected on it.
 *
 * A file that is not a database, or holds another `user_version` (or 0 with tables in it), is left byte
 * for byte as it is: an existing file is checked on a read-only connection before the read-write open.
 * The store is then unavailable: every method answers `unavailable`, nothing is captured, and one warning
 * is logged. Past the open, no SQLite failure throws into a caller: a method answers `failed` with the
 * error's text, and its current write batch rolls back whole.
 *
 * The counted bytes are the sum of `historyPages.bytes`, each its page's UTF-8 length: the transactions
 * that add or remove pages keep the sum in `historyMeta`, and the open recounts it. Capture rows are not
 * counted. Deleting captures removes, in the same transaction, the pages only they named, so the file
 * holds no page that no capture names. `writeCount` advances with every commit that adds or removes a
 * capture or a page.
 *
 * The history travels as a file of its own, apart from backups: the export is a compact copy of this
 * file (`chatHistoryFile/`), and `install` replaces every row, in one write transaction, with those of
 * a file the import's walk accepted, preserving its pins and clearing the lineage keys.
 *
 * The asset mark keeps every asset and inlay record that a page, a capture's preview, or a capture's
 * field names refer to (a field's name is kept only in `historyCaptures.fields`). It reads them through
 * `readReferenceChunk`, which answers `unavailable` or `failed` as every method does, and a sweep
 * re-checks them when `writeCount` moved since the scan began.
 *
 * Retention (`cleanup`) first reads which chats exist; a failed read deletes nothing. Protected captures
 * are never deleted by it: every pinned capture (at most `MAX_PINNED_CHAT_HISTORY_CAPTURES`), and the
 * newest capture of every lineage whose chat exists, trashed or not, so a chat left untouched longer
 * than the retention still has its last state when it is next edited. In bounded write batches, the age
 * rule deletes an unprotected capture older than the retention days; the newest capture of a lineage
 * whose chat is gone ages from the lineage's `orphanedAt` instead, and stays while that is unset. The
 * size rule computes each batch's exact eviction prefix from shared-page references while the bytes exceed
 * the cap; when only protected captures are left over it, nothing more goes and the over-cap flag,
 * kept in `historyMeta` for `status`, is set. Last, lineages with no capture left and an `orphanedAt`
 * are removed. Only a lineage whose newest capture went has its key cleared, so a lineage that lost
 * older captures only is not read again. The file opens with incremental auto-vacuum, and
 * `incrementalVacuum` returns its free pages to the file system in bounded synchronous steps with a
 * yield between them; no transaction of the history file is open across a yield.
 */

/** The history file's `user_version`; a history file's import takes only this version. */
export const SCHEMA_VERSION = 1;

/** The memory record kinds a capture holds: those a chat file carries. */
export const CAPTURED_MEMORY_KINDS = ["pages", "events", "threads", "facts"] as const;
type CapturedMemoryKind = (typeof CAPTURED_MEMORY_KINDS)[number];

/** A capture's memory: each captured kind's chunk page hashes, in order. */
export type HistoryDependencies = { assets: string[]; inlays: Record<string, InlayResource> };
type HistoryMemoryManifest = Record<CapturedMemoryKind, string[]> & { dependencies?: HistoryDependencies };

/** Capture preparation and file validation admit exactly the same inlay records. */
function isValidHistoryInlay(id: string, row: unknown): row is InlayResource {
    return (
        isValidResourceId(id) &&
        isPlainObject(row) &&
        typeof row.name === "string" &&
        typeof row.ext === "string" &&
        typeof row.type === "string" &&
        ["image", "video", "audio", "signature"].includes(row.type) &&
        (row.type === "signature" ? typeof row.text === "string" : isAssetStorageKey(row.asset)) &&
        ["width", "height", "size"].every(
            (key) => row[key] === undefined || (typeof row[key] === "number" && Number.isFinite(row[key])),
        )
    );
}

/** Optional on v1 manifests, so old files remain readable without a schema rewrite. */
export function validHistoryDependencies(value: unknown): value is HistoryDependencies {
    return (
        isPlainObject(value) &&
        Object.keys(value).length === 2 &&
        Array.isArray(value.assets) &&
        value.assets.every(isAssetStorageKey) &&
        isPlainObject(value.inlays) &&
        Object.entries(value.inlays).every(([id, row]) => isValidHistoryInlay(id, row))
    );
}

/** The history file's base layout; imports also allow the optional retention indexes below. */
export const HISTORY_TABLES_SQL = `
    CREATE TABLE historyChats (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        characterId TEXT NOT NULL,
        chatId TEXT NOT NULL,
        chatName TEXT NOT NULL,
        characterName TEXT NOT NULL,
        keyEpoch TEXT,
        keyChatSeq INTEGER,
        keyRevision INTEGER,
        keyMemoryRevision INTEGER,
        orphanedAt INTEGER,
        UNIQUE (characterId, chatId)
    ) STRICT;
    CREATE TABLE historyCaptures (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        lineageSeq INTEGER NOT NULL REFERENCES historyChats (seq) ON DELETE CASCADE,
        createdAt INTEGER NOT NULL,
        reason TEXT NOT NULL,
        pinned INTEGER NOT NULL,
        messageCount INTEGER NOT NULL,
        userTurns INTEGER NOT NULL,
        preview TEXT NOT NULL,
        pages TEXT NOT NULL,
        fields TEXT NOT NULL,
        memory TEXT NOT NULL,
        memoryRows INTEGER NOT NULL,
        contentHash TEXT NOT NULL
    ) STRICT;
    CREATE INDEX historyCaptures_lineage ON historyCaptures (lineageSeq, seq);
    CREATE INDEX historyCaptures_createdAt ON historyCaptures (createdAt);
    CREATE TABLE historyPages (
        hash TEXT PRIMARY KEY,
        bytes INTEGER NOT NULL,
        text TEXT NOT NULL
    ) STRICT;
    CREATE TABLE historyPageRefs (
        captureSeq INTEGER NOT NULL REFERENCES historyCaptures (seq) ON DELETE CASCADE,
        hash TEXT NOT NULL,
        PRIMARY KEY (captureSeq, hash)
    ) STRICT;
    CREATE INDEX historyPageRefs_hash ON historyPageRefs (hash);
    CREATE TABLE historyMeta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) STRICT;
`;

/**
 * Installed on every non-examine open, including existing files, without changing the schema version.
 * Frozen definitions: the file validator compares SQLite's stored SQL text. A change to this text
 * must keep recognizing the old text too, so earlier exports remain importable.
 */
export const HISTORY_RETENTION_INDEXES_SQL = `
    CREATE INDEX IF NOT EXISTS historyCaptures_retention_ordinary ON historyCaptures (createdAt, seq) WHERE pinned = 0 AND reason != 'beforeLoss';
    CREATE INDEX IF NOT EXISTS historyCaptures_retention_beforeLoss ON historyCaptures (createdAt, seq) WHERE pinned = 0 AND reason = 'beforeLoss';
    CREATE INDEX IF NOT EXISTS historyCaptures_retention_pinned ON historyCaptures (pinned) WHERE pinned = 1;
`;

const COUNTED_BYTES_KEY = "countedBytes";
const GENERATION_KEY = "generation";
const LAST_PASS_KEY = "lastPass";
const OVER_CAP_KEY = "overCap";

const DAY_MS = 86_400_000;
const MEBIBYTE = 1024 * 1024;
/** Free pages an incremental vacuum step returns to the file system when the caller names no number. */
const VACUUM_STEP_PAGES = 256;
/** Captures the size rule reads per query, oldest first. */
const TRIM_BATCH = 256;

/** The key a lineage's chat was examined at. */
export type ChatHistoryKey = { epoch: string; chatSeq: number; revision: number; memoryRevision: number };

/**
 * One chat of the resource store as `chatKeys` lists it, and how its key stands against its lineage's:
 * no lineage, the key the lineage was last examined at, or another one.
 */
export type ChatHistoryChatKey = {
    characterId: string;
    chatId: string;
    key: ChatHistoryKey;
    lineage: "none" | "same" | "changed";
};

export type ChatHistoryUnavailable = { outcome: "unavailable" };
export type ChatHistoryFailed = { outcome: "failed"; error: string };
type Refusal = ChatHistoryUnavailable | ChatHistoryFailed;

/**
 * `captured`: a capture was written, holding `pagesAdded` pages new to the file (`bytesAdded` bytes).
 * `unchanged`: the chat was read and equals the lineage's newest capture; only the key moved.
 * `upToDate`: the key is the one the lineage was last examined at; nothing past it was read.
 * `missing`: the resource store has no such chat; nothing was written.
 */
export type ChatHistoryExamineResult =
    | { outcome: "captured"; capture: ChatHistoryCaptureSummary; pagesAdded: number; bytesAdded: number }
    | { outcome: "unchanged" }
    | { outcome: "upToDate" }
    | { outcome: "missing" }
    | Refusal;

export type ChatHistoryChatKeysResult = { outcome: "ok"; chats: ChatHistoryChatKey[] } | Refusal;

/** `orphaned`: lineages newly marked; `restored`: lineages whose chat exists again. */
export type ChatHistoryOrphansResult =
    { outcome: "ok"; orphaned: number; restored: number; liveChats?: ReadonlySet<string> } | Refusal;

/** `next` is the cursor of the following page, or null after the last one. */
export type ChatHistoryLineagesResult =
    { outcome: "ok"; lineages: ChatHistoryLineageSummary[]; next: number | null } | Refusal;

/** `missing`: no lineage of that chat. `next` is the cursor of the following page, or null after the last one. */
export type ChatHistoryCapturesResult =
    { outcome: "ok"; captures: ChatHistoryCaptureSummary[]; next: number | null } | { outcome: "missing" } | Refusal;

/** `corrupt`: a page the capture names is missing, does not match its hash, or does not hold what it should. */
export type ChatHistoryReadResult =
    | { outcome: "ok"; capture: ChatHistoryCaptureSummary; envelope: ChatHistoryEnvelope; memoryRows: boolean }
    | { outcome: "missing" }
    | { outcome: "corrupt" }
    | Refusal;

/** `pinLimit`: `MAX_PINNED_CHAT_HISTORY_CAPTURES` captures are pinned already. */
export type ChatHistoryPinResult =
    { outcome: "ok"; capture: ChatHistoryCaptureSummary } | { outcome: "missing" } | { outcome: "pinLimit" } | Refusal;

/** What a delete removed: captures, lineages, and the pages only those captures named, with their bytes. */
export type ChatHistoryDeleteResult =
    { outcome: "ok"; captures: number; lineages: number; pagesRemoved: number; bytesFreed: number } | Refusal;

/**
 * What a cleanup removed: `aged` captures by the age rule, `trimmed` by the size rule, `lineagesRemoved`
 * empty orphaned lineages, and the pages only those captures named, with their bytes. `overCap`: the
 * counted bytes still exceed the cap with no unprotected capture left.
 */
export type ChatHistoryCleanupResult =
    | {
          outcome: "ok";
          aged: number;
          trimmed: number;
          lineagesRemoved: number;
          pagesRemoved: number;
          bytesFreed: number;
          overCap: boolean;
      }
    | Refusal;

/**
 * `pagesFreed`: file pages returned to the file system. `complete`: the file has no free page left;
 * false when the vacuum stopped early (asked to, the store closed, or a step freed nothing).
 */
export type ChatHistoryVacuumResult = { outcome: "ok"; pagesFreed: number; complete: boolean } | Refusal;

/**
 * `fileBytes` is the history file's size with its WAL. `overCap` is the last cleanup's answer, false
 * before any cleanup.
 */
export type ChatHistoryStatusResult =
    | {
          outcome: "ok";
          captures: number;
          generation: string;
          lineages: number;
          countedBytes: number;
          fileBytes: number;
          lastPass: ChatHistoryPassResult | null;
          overCap: boolean;
      }
    | { outcome: "unavailable"; reason: string }
    | ChatHistoryFailed;

/**
 * The text `readReferenceChunk` reads: every page's text (`historyPages.text`), each capture's preview
 * (`historyCaptures.preview`), or each capture's map of metadata field names to page hashes
 * (`historyCaptures.fields`), the only place a field's name is kept.
 */
export type ChatHistoryReferenceSource = "pages" | "previews" | "fields";

/**
 * `read`: the rows of the window; `rows`: those of them whose text holds a needle, in rowid order;
 * `last`: the window's last rowid, the next call's `after`, or null when no row follows `after`.
 */
export type ChatHistoryReferenceChunk =
    { outcome: "ok"; read: number; rows: { rowid: number; text: string }[]; last: number | null } | Refusal;

/**
 * A history file the import's walk accepted (`chatHistoryFile/validate.ts`): the file as it was when the
 * walk ended (size, mtime, inode), and what it holds, its rows by table and the sum of its pages' bytes.
 */
export type ChatHistoryFileReport = {
    size: number;
    mtimeMs: number;
    ino: number;
    lineages: number;
    captures: number;
    pages: number;
    refs: number;
    countedBytes: number;
};

/**
 * `installed`: the history now holds exactly the file's rows, with what they hold and the counted bytes.
 * `replaceRequired`: the import requires confirmation for the current replacement state.
 */
export type ChatHistoryInstallResult =
    | { outcome: "installed"; lineages: number; captures: number; pages: number; countedBytes: number }
    | ({ outcome: "replaceRequired" } & ChatHistoryReplacementState)
    | Refusal;

type ChatHistoryReplacementState = { captures: number; generation: string };

/** The schema name a history file is attached under while it is installed. */
const IMPORTED_SCHEMA = "importedHistory";

const REFERENCE_SOURCES: Record<ChatHistoryReferenceSource, { table: string; column: string }> = {
    pages: { table: "historyPages", column: "text" },
    previews: { table: "historyCaptures", column: "preview" },
    fields: { table: "historyCaptures", column: "fields" },
};

export type ChatHistoryStore = {
    /** File-backed stores can examine chats on a separate worker connection. */
    readonly file?: string;
    readonly databaseFile?: string;
    /** Accounts for a worker commit, or a terminated request whose commit is unknown, in the asset write fence. */
    noteExternalWrite(): void;
    /** Holds asset deletion until a worker's possible commit has reached the write fence. */
    beginCaptureFlight(): () => void;
    captureFlightActive(): boolean;
    /** Whether the file opened and the store is not closed. */
    available(): boolean;
    /** Why the store is unavailable, or null while it is available. */
    unavailableReason(): string | null;
    /** Every chat of the resource store with its key, read in one read transaction. */
    chatKeys(): ChatHistoryChatKeysResult;
    /**
     * Examines one chat whole in this call. A capture of a chat without a lineage takes the reason
     * `first` when `reason` is `timed`.
     */
    examine(characterId: string, chatId: string, reason: "timed" | "beforeLoss"): ChatHistoryExamineResult;
    /** Stamps `orphanedAt` on lineages whose chat is gone, keeping an earlier stamp, and clears it on those whose chat exists. */
    markOrphans(): ChatHistoryOrphansResult;
    /** Lineages in creation order from `cursor`, with their state read from the resource store. */
    listLineages(options?: {
        cursor?: number;
        limit?: number;
        characterId?: string;
        notConnected?: boolean;
    }): ChatHistoryLineagesResult;
    /** One lineage's captures, newest first, from `cursor`. */
    listCaptures(
        characterId: string,
        chatId: string,
        options?: { cursor?: number; limit?: number },
    ): ChatHistoryCapturesResult;
    /** A capture as the chat file a chat export writes, every page checked against its hash. */
    read(captureId: string): ChatHistoryReadResult;
    /** Sets or clears a capture's pin. */
    pin(captureId: string, pinned: boolean): ChatHistoryPinResult;
    /** Deletes what `scope` names, pinned captures included, with the pages only those captures named. */
    delete(scope: ChatHistoryDeleteScope): ChatHistoryDeleteResult;
    status(): ChatHistoryStatusResult;
    /** The capture count and replacement generation from one snapshot. */
    replacementState(): ({ outcome: "ok" } & ChatHistoryReplacementState) | Refusal;
    /**
     * Applies retention in bounded write transactions, after reading which chats exist (a failed read
     * deletes nothing). Protected captures, never deleted here: every pinned capture, and the newest
     * capture of each lineage whose chat exists, trashed or not. The age rule deletes an unprotected
     * capture created more than `days` days ago; the newest capture of a lineage whose chat is gone ages
     * from the lineage's `orphanedAt` instead, and is kept while that is unset. The size rule walks
     * ordinary captures before `beforeLoss` captures, oldest first within each group by `(createdAt, seq)`.
     * Each batch deletes only as many unprotected captures as needed to reach `maxMb` MiB, using shared-page
     * reference counts to compute the bytes freed (0 disables the cap). Last, lineages with no capture left
     * and an `orphanedAt` are removed. The over-cap answer is kept for `status`.
     */
    cleanup(options: { days: number; maxMb: number; liveChats?: ReadonlySet<string> }): ChatHistoryCleanupResult;
    checkpointWal?(): void;
    /**
     * Returns the file's free pages to the file system in steps of `stepPages` (default 256), each in
     * one synchronous turn, awaiting `yieldTurn` (default: the next `setImmediate`) between steps. It
     * stops when `shouldStop` answers true, the store closes, or a step frees nothing. Never rejects.
     */
    incrementalVacuum(options?: {
        stepPages?: number;
        maxSteps?: number;
        shouldStop?: () => boolean;
        yieldTurn?: () => Promise<void>;
    }): Promise<ChatHistoryVacuumResult>;
    /** Keeps a pass's result as the last one. */
    recordPass(result: ChatHistoryPassResult): { outcome: "ok" } | Refusal;
    /** The last pass's result, or null when none was kept or the store is unavailable. */
    lastPass(): ChatHistoryPassResult | null;
    /**
     * One window of `source`: the first `limit` rows after rowid `after`, and the text of those that hold
     * any of `needles` (each matched as a bound parameter; no needle selects no row). The window is cut
     * before the text is matched, so a call never inspects more than `limit` rows. It reads in this
     * synchronous call on the history's connection, where every write commits within its own call, so
     * it sees committed captures only and holds no transaction past it. The asset mark drains it with a
     * yield between calls, and the asset sweep's re-check drains it in one turn.
     */
    readReferenceChunk(options: {
        source: ChatHistoryReferenceSource;
        after: number;
        limit: number;
        needles: readonly string[];
    }): ChatHistoryReferenceChunk;
    /**
     * Replaces the whole history with the rows of `file`, a history file whose walk answered `report`, in
     * this synchronous call. The file is checked first to be the one the walk read (a regular file of the
     * same size, mtime, and inode) and attached read-only. In one write transaction, a stale generation
     * or existing captures without `replace` returns `replaceRequired`. Otherwise the rows are replaced
     * with the file's seqs and pins (within the pin cap). The live seq counters only move forward.
     * Each lineage's key is cleared so the next pass examines every chat. Counted bytes are recounted
     * from the copied pages, and counts that differ from `report` roll the whole install back. `lastPass` and the
     * over-cap answer are this server's and stay as they are: the next pass and cleanup replace them. The
     * file is detached after the transaction ends; a detach that fails after a commit is logged and the
     * install stands. `writeCount` advances after the commit.
     */
    install(
        file: string,
        report: ChatHistoryFileReport,
        options: { replace: boolean; expectedGeneration: string },
    ): ChatHistoryInstallResult;
    /** Advances with every commit that adds or removes a capture or a page; starts at 0 with each open. */
    writeCount(): number;
    /** Closes both connections; the store is unavailable afterwards. Safe to call twice. */
    close(): void;
};

type LineageRow = {
    seq: number;
    chatName: string;
    keyEpoch: string | null;
    keyChatSeq: number | null;
    keyRevision: number | null;
    keyMemoryRevision: number | null;
};

type CaptureRow = {
    seq: number;
    id: string;
    characterId: string;
    chatId: string;
    createdAt: number;
    reason: string;
    pinned: number;
    messageCount: number;
    userTurns: number;
    preview: string;
    fields: string;
};

type StoredCaptureRow = CaptureRow & { pages: string; fields: string; memory: string; memoryRows: number };
type NewestCaptureRow = Pick<
    StoredCaptureRow,
    "pages" | "fields" | "memory" | "memoryRows" | "messageCount" | "userTurns" | "preview"
> & { contentHash: string };

type LineageListRow = {
    seq: number;
    characterId: string;
    chatId: string;
    chatName: string;
    characterName: string;
    orphanedAt: number | null;
    captureCount: number;
    newestAt: number | null;
};

/** A capture whose stored content cannot be read back as it was written. */
class CorruptCapture extends Error {}

function errorText(error: unknown): string {
    try {
        return error instanceof Error ? String(error.message) : String(error);
    } catch {
        return "unknown error";
    }
}

function failed(error: unknown): ChatHistoryFailed {
    return { outcome: "failed", error: errorText(error) };
}

const UNAVAILABLE: ChatHistoryUnavailable = Object.freeze({ outcome: "unavailable" });

function listLimit(limit: unknown): number {
    return typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1
        ? Math.min(limit, MAX_CHAT_HISTORY_LIST_LIMIT)
        : CHAT_HISTORY_LIST_LIMIT;
}

function cursorOf(cursor: unknown, fallback: number): number {
    return typeof cursor === "number" && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : fallback;
}

function sameKey(lineage: LineageRow, key: ChatHistoryKey): boolean {
    return (
        lineage.keyEpoch === key.epoch &&
        lineage.keyChatSeq === key.chatSeq &&
        lineage.keyRevision === key.revision &&
        lineage.keyMemoryRevision === key.memoryRevision
    );
}

function reasonOf(value: string): ChatHistoryReason {
    return (CHAT_HISTORY_REASONS as readonly string[]).includes(value) ? (value as ChatHistoryReason) : "timed";
}

function captureSummary(row: CaptureRow, hasMemos: boolean): ChatHistoryCaptureSummary {
    return {
        id: row.id,
        characterId: row.characterId,
        chatId: row.chatId,
        createdAt: row.createdAt,
        reason: reasonOf(row.reason),
        pinned: row.pinned === 1,
        hasMemos,
        messageCount: row.messageCount,
        userTurns: row.userTurns,
        preview: JSON.parse(row.preview) as CheckpointPreview,
    };
}

/** The checkpoint preview's shape and truncation: the last two messages and three counts of the metadata. */
function capturePreview(lastRows: readonly string[], meta: Record<string, unknown>): CheckpointPreview {
    return {
        messages: lastRows.map((text) => {
            const message = JSON.parse(text) as Message;
            return {
                role: message.role,
                text:
                    typeof message.data === "string"
                        ? truncateCheckpointText(message.data, CHECKPOINT_PREVIEW_TEXT_LENGTH)
                        : "",
            };
        }),
        summaries:
            isPlainObject(meta.hypaV3Data) && Array.isArray(meta.hypaV3Data.summaries)
                ? meta.hypaV3Data.summaries.length
                : 0,
        loreEntries: Array.isArray(meta.localLore) ? meta.localLore.length : 0,
        variables: isPlainObject(meta.scriptstate) ? Object.keys(meta.scriptstate).length : 0,
    };
}

/**
 * A capture's `contentHash`: the SHA-256 of its message page hashes in order, its field page hashes as
 * `[name, hash]` pairs sorted by name, its memory manifest's hash, and `memoryRows`. `examine` compares
 * it with the newest capture's, and a history file's import recomputes every capture's with it.
 */
export function captureContentHash(content: {
    pages: readonly string[];
    fields: Iterable<readonly [string, string]>;
    memory: string;
    memoryRows: boolean;
}): string {
    return contentPageHash(
        JSON.stringify({
            pages: content.pages,
            fields: [...content.fields].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            memory: content.memory,
            memoryRows: content.memoryRows,
        }),
    );
}

function parseStored(text: string | undefined): unknown {
    try {
        return text === undefined ? undefined : JSON.parse(text);
    } catch {
        return undefined;
    }
}

const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isHashes = (value: unknown): value is string[] => Array.isArray(value) && value.every(isHash);

function parseHashes(text: string | undefined): string[] | undefined {
    const value = parseStored(text);
    return isHashes(value) ? value : undefined;
}

function parseFields(text: string | undefined): Map<string, string> | undefined {
    const value = parseStored(text);
    return isPlainObject(value) && Object.values(value).every(isHash)
        ? new Map(Object.entries(value) as [string, string][])
        : undefined;
}

/** Early v1 captures omit facts. Supply an empty list only in memory, preserving the stored page hash. */
export function parseHistoryMemoryManifest(value: unknown): HistoryMemoryManifest | undefined {
    if (!isPlainObject(value)) return undefined;
    const manifest: Record<string, unknown> = { facts: [], ...value };
    return Object.keys(manifest).every(
        (key) => CAPTURED_MEMORY_KINDS.includes(key as CapturedMemoryKind) || key === "dependencies",
    ) &&
        (manifest.dependencies === undefined || validHistoryDependencies(manifest.dependencies)) &&
        CAPTURED_MEMORY_KINDS.every((kind) => isHashes(manifest[kind]))
        ? (manifest as HistoryMemoryManifest)
        : undefined;
}

function parsePreview(text: string, messageCount: number): CheckpointPreview | undefined {
    const value = parseStored(text);
    const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    return isPlainObject(value) &&
        Object.keys(value).length === 4 &&
        Array.isArray(value.messages) &&
        value.messages.length === Math.min(2, messageCount) &&
        value.messages.every(
            (message) =>
                isPlainObject(message) &&
                Object.keys(message).length === 2 &&
                (message.role === "user" || message.role === "char") &&
                typeof message.text === "string",
        ) &&
        count(value.summaries) &&
        count(value.loreEntries) &&
        count(value.variables)
        ? (value as CheckpointPreview)
        : undefined;
}

function isPassResult(value: unknown): value is ChatHistoryPassResult {
    const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    return (
        isPlainObject(value) &&
        count(value.at) &&
        count(value.captured) &&
        count(value.skipped) &&
        typeof value.shortage === "boolean" &&
        count(value.hookErrors) &&
        (value.error === null || typeof value.error === "string")
    );
}

/** The file's `user_version` and whether it holds a table, read without writing anything. */
function readVersion(db: DatabaseSync): { version: number; hasTables: boolean } {
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    const hasTables = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' LIMIT 1").get() !== undefined;
    return { version, hasTables };
}

function supported({ version, hasTables }: { version: number; hasTables: boolean }): boolean {
    return version === SCHEMA_VERSION || (version === 0 && !hasTables);
}

/** Every statement on the read-only connection to the resource store. */
function prepareSource(db: DatabaseSync) {
    const kinds = Object.entries(MEMORY_RECORD_TABLES);
    return {
        epoch: db.prepare("SELECT value FROM meta WHERE key = 'epoch'"),
        chat: db.prepare("SELECT seq, revision, trashedAt FROM chats WHERE characterId = ? AND id = ?"),
        chatExists: db.prepare("SELECT 1 AS present FROM chats WHERE characterId = ? AND id = ?"),
        chatMeta: db.prepare("SELECT meta FROM chatMetadata WHERE chatSeq = ?"),
        memoryRevision: db.prepare("SELECT revision FROM memory_state WHERE chatSeq = ?"),
        // The (chatSeq, position) index supplies the order, so no message text is sorted.
        messages: db.prepare("SELECT id, data FROM messages WHERE chatSeq = ? ORDER BY position"),
        userTurns: db.prepare(COUNT_USER_TURNS_SQL),
        // Two statements per kind: `ORDER BY seq` over `data` would have SQLite sort every record's text.
        memorySeqs: Object.fromEntries(
            CAPTURED_MEMORY_KINDS.map((kind) => [
                kind,
                db.prepare(`SELECT seq FROM ${MEMORY_RECORD_TABLES[kind]} WHERE chatSeq = ? ORDER BY seq`),
            ]),
        ) as Record<CapturedMemoryKind, StatementSync>,
        memoryRow: Object.fromEntries(
            CAPTURED_MEMORY_KINDS.map((kind) => [
                kind,
                db.prepare(`SELECT id, data FROM ${MEMORY_RECORD_TABLES[kind]} WHERE seq = ?`),
            ]),
        ) as Record<CapturedMemoryKind, StatementSync>,
        memoryRows: db.prepare(
            `SELECT ${kinds.map(([, table]) => `EXISTS (SELECT 1 FROM ${table} WHERE chatSeq = ?)`).join(" OR ")} AS present`,
        ),
        memoryRowsKinds: kinds.length,
        resource: db.prepare("SELECT data FROM resources WHERE kind = ? AND id = ?"),
        characterExists: db.prepare("SELECT 1 AS present FROM resources WHERE kind = ? AND id = ?"),
        keys: db.prepare(
            "SELECT c.characterId, c.id, c.seq, c.revision, COALESCE(s.revision, 0) AS memoryRevision " +
                "FROM chats c LEFT JOIN memory_state s ON s.chatSeq = c.seq ORDER BY c.seq",
        ),
        chatIds: db.prepare("SELECT characterId, id FROM chats"),
    };
}

/** Every statement on the history file. */
function prepareHistory(db: DatabaseSync) {
    const captureColumns =
        "c.seq, c.id, l.characterId, l.chatId, c.createdAt, c.reason, c.pinned, c.messageCount, c.userTurns, c.preview, c.fields";
    const lineageColumns =
        "l.seq, l.characterId, l.chatId, l.chatName, l.characterName, l.orphanedAt, " +
        "(SELECT COUNT(*) FROM historyCaptures c WHERE c.lineageSeq = l.seq) AS captureCount, " +
        "(SELECT c.createdAt FROM historyCaptures c WHERE c.lineageSeq = l.seq ORDER BY c.seq DESC LIMIT 1) AS newestAt";
    // The candidate hashes live on this connection for one removal, including on rollback. Keep large
    // lineages inside SQLite instead of copying all their capture ids and hashes through JS and JSON.
    db.exec("CREATE TEMP TABLE historyRemovalHashes (hash TEXT PRIMARY KEY) WITHOUT ROWID");
    const selected = "SELECT value FROM json_each(?)";
    const inLineages = `lineageSeq IN (${selected})`;
    const stageHashes = "INSERT OR IGNORE INTO temp.historyRemovalHashes";
    const freedPages = "hash IN (SELECT hash FROM temp.historyRemovalHashes)";
    const referenceWindows = new Map<string, StatementSync>();
    const referenceReads = new Map<string, StatementSync>();
    return {
        /** `readReferenceChunk`'s window: a table's rowids after the first parameter, as many as the second. */
        referenceWindow(table: string): StatementSync {
            let query = referenceWindows.get(table);
            if (!query) {
                query = db.prepare(`SELECT rowid AS id FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
                referenceWindows.set(table, query);
            }
            return query;
        },
        /** `readReferenceChunk`'s rows of a window, `(after, last]`, whose text holds one of `needles` needles. */
        referenceRead(table: string, column: string, needles: number): StatementSync {
            const key = `${table}.${column}:${needles}`;
            let query = referenceReads.get(key);
            if (!query) {
                const predicate = Array.from({ length: needles }, () => `instr(${column}, ?) > 0`).join(" OR ") || "0";
                query = db.prepare(
                    `SELECT rowid AS id, ${column} AS text FROM ${table} ` +
                        `WHERE rowid > ? AND rowid <= ? AND (${predicate}) ORDER BY rowid`,
                );
                referenceReads.set(key, query);
            }
            return query;
        },
        lineage: db.prepare(
            "SELECT seq, chatName, keyEpoch, keyChatSeq, keyRevision, keyMemoryRevision FROM historyChats " +
                "WHERE characterId = ? AND chatId = ?",
        ),
        lineageSeq: db.prepare("SELECT seq FROM historyChats WHERE characterId = ? AND chatId = ?"),
        lineageKeys: db.prepare(
            "SELECT l.characterId, l.chatId, l.seq, l.keyEpoch, l.keyChatSeq, l.keyRevision, l.keyMemoryRevision, " +
                "EXISTS (SELECT 1 FROM historyCaptures c WHERE c.lineageSeq = l.seq) AS hasCapture FROM historyChats l",
        ),
        lineageStates: db.prepare("SELECT seq, characterId, chatId, orphanedAt FROM historyChats ORDER BY seq"),
        newest: db.prepare(
            "SELECT pages, fields, memory, memoryRows, messageCount, userTurns, preview, contentHash " +
                "FROM historyCaptures WHERE lineageSeq = ? ORDER BY seq DESC LIMIT 1",
        ),
        insertLineage: db.prepare(
            "INSERT INTO historyChats (characterId, chatId, chatName, characterName, keyEpoch, keyChatSeq, " +
                "keyRevision, keyMemoryRevision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ),
        captureLineage: db.prepare(
            "UPDATE historyChats SET chatName = ?, characterName = ?, keyEpoch = ?, keyChatSeq = ?, keyRevision = ?, " +
                "keyMemoryRevision = ?, orphanedAt = NULL WHERE seq = ?",
        ),
        moveKey: db.prepare(
            "UPDATE historyChats SET keyEpoch = ?, keyChatSeq = ?, keyRevision = ?, keyMemoryRevision = ?, " +
                "orphanedAt = NULL WHERE seq = ?",
        ),
        clearKeys: db.prepare(
            "UPDATE historyChats SET keyEpoch = NULL, keyChatSeq = NULL, keyRevision = NULL, keyMemoryRevision = NULL " +
                "WHERE seq IN (SELECT value FROM json_each(?))",
        ),
        setOrphaned: db.prepare("UPDATE historyChats SET orphanedAt = ? WHERE seq = ?"),
        insertPage: db.prepare("INSERT OR IGNORE INTO historyPages (hash, bytes, text) VALUES (?, ?, ?)"),
        page: db.prepare("SELECT text, bytes FROM historyPages WHERE hash = ?"),
        repairPage: db.prepare("UPDATE historyPages SET text = ?, bytes = ? WHERE hash = ?"),
        insertCapture: db.prepare(
            "INSERT INTO historyCaptures (id, lineageSeq, createdAt, reason, pinned, messageCount, userTurns, " +
                "preview, pages, fields, memory, memoryRows, contentHash) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)",
        ),
        insertRef: db.prepare("INSERT INTO historyPageRefs (captureSeq, hash) VALUES (?, ?)"),
        capture: db.prepare(
            `SELECT ${captureColumns}, c.pages, c.memory, c.memoryRows ` +
                "FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq WHERE c.id = ?",
        ),
        captureSummary: db.prepare(
            `SELECT ${captureColumns} FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq WHERE c.id = ?`,
        ),
        captures: db.prepare(
            `SELECT ${captureColumns} FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq ` +
                "WHERE c.lineageSeq = ? AND c.seq <= ? ORDER BY c.seq DESC LIMIT ?",
        ),
        lineages: db.prepare(`SELECT ${lineageColumns} FROM historyChats l WHERE l.seq >= ? ORDER BY l.seq`),
        characterLineages: db.prepare(
            `SELECT ${lineageColumns} FROM historyChats l WHERE l.characterId = ? AND l.seq >= ? ORDER BY l.seq`,
        ),
        pinnedCount: db.prepare("SELECT COUNT(*) AS count FROM historyCaptures WHERE pinned = 1"),
        setPinned: db.prepare("UPDATE historyCaptures SET pinned = ? WHERE seq = ?"),
        captureSeqsByIds: db.prepare(
            "SELECT seq, lineageSeq FROM historyCaptures WHERE id IN (SELECT value FROM json_each(?))",
        ),
        stageCaptureHashes: db.prepare(
            `${stageHashes} SELECT hash FROM historyPageRefs WHERE captureSeq IN (${selected})`,
        ),
        stageLineageHashes: db.prepare(`${stageHashes} SELECT r.hash FROM historyCaptures c
            JOIN historyPageRefs r ON r.captureSeq = c.seq WHERE c.${inLineages}`),
        excludeSharedHashes: db.prepare(`DELETE FROM temp.historyRemovalHashes
            WHERE EXISTS (SELECT 1 FROM historyPageRefs r WHERE r.hash = historyRemovalHashes.hash)`),
        clearHashes: db.prepare("DELETE FROM temp.historyRemovalHashes"),
        batchFreedBytes:
            db.prepare(`WITH selected AS (SELECT CAST(key AS INTEGER) AS ordinal, value AS seq FROM json_each(?)),
            candidates AS (SELECT DISTINCT r.hash FROM selected c JOIN historyPageRefs r ON r.captureSeq = c.seq)
            SELECT MAX(c.ordinal) AS ordinal, p.bytes FROM candidates h
            JOIN historyPages p ON p.hash = h.hash JOIN historyPageRefs r ON r.hash = h.hash
            LEFT JOIN selected c ON c.seq = r.captureSeq GROUP BY h.hash
            HAVING COUNT(*) = COUNT(c.seq)`),
        deleteCaptures: db.prepare(`DELETE FROM historyCaptures WHERE seq IN (${selected})`),
        deleteLineageCaptures: db.prepare(`DELETE FROM historyCaptures WHERE ${inLineages}`),
        deleteLineages: db.prepare(`DELETE FROM historyChats WHERE seq IN (${selected})`),
        freedPages: db.prepare(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM historyPages WHERE ${freedPages}`),
        deleteFreedPages: db.prepare(`DELETE FROM historyPages WHERE ${freedPages}`),
        counts: db.prepare(
            "SELECT (SELECT COUNT(*) FROM historyCaptures) AS captures, (SELECT COUNT(*) FROM historyChats) AS lineages, " +
                "(SELECT value FROM historyMeta WHERE key = ?) AS generation",
        ),
        replacementState: db.prepare(
            "SELECT (SELECT COUNT(*) FROM historyCaptures) AS captures, " +
                "(SELECT value FROM historyMeta WHERE key = ?) AS generation",
        ),
        deleteAllRefs: db.prepare("DELETE FROM historyPageRefs"),
        deleteAllCaptures: db.prepare("DELETE FROM historyCaptures"),
        deleteAllLineages: db.prepare("DELETE FROM historyChats"),
        deleteAllPages: db.prepare("DELETE FROM historyPages"),
        recount: db.prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM historyPages"),
        metaValue: db.prepare("SELECT value FROM historyMeta WHERE key = ?"),
        setMeta: db.prepare(
            "INSERT INTO historyMeta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        ),
        addBytes: db.prepare(
            "UPDATE historyMeta SET value = CAST(CAST(value AS INTEGER) + ? AS TEXT) WHERE key = 'countedBytes'",
        ),
        // Each lineage with its newest capture (null when it has none) and that capture's pin.
        lineageNewest: db.prepare(
            "SELECT l.seq, l.characterId, l.chatId, l.orphanedAt, c.seq AS newestSeq, c.pinned AS newestPinned " +
                "FROM historyChats l LEFT JOIN historyCaptures c ON c.seq = " +
                "(SELECT MAX(n.seq) FROM historyCaptures n WHERE n.lineageSeq = l.seq)",
        ),
        unpinnedBefore: db.prepare("SELECT seq FROM historyCaptures WHERE createdAt < ? AND pinned = 0"),
        // Walk ordinary captures before beforeLoss captures, each by indexed (createdAt, seq)
        // keyset ranges. The reason predicates match the partial indexes; no expression sort.
        oldestUnpinnedOrdinary: db.prepare(
            "SELECT c.seq, c.lineageSeq, c.createdAt, l.characterId, l.chatId, " +
                "(SELECT MAX(n.seq) FROM historyCaptures n WHERE n.lineageSeq = c.lineageSeq) AS newestSeq " +
                "FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq " +
                "WHERE c.pinned = 0 AND c.reason != 'beforeLoss' AND (c.createdAt, c.seq) > (?, ?) " +
                "ORDER BY c.createdAt, c.seq LIMIT ?",
        ),
        oldestUnpinnedBeforeLoss: db.prepare(
            "SELECT c.seq, c.lineageSeq, c.createdAt, l.characterId, l.chatId, " +
                "(SELECT MAX(n.seq) FROM historyCaptures n WHERE n.lineageSeq = c.lineageSeq) AS newestSeq " +
                "FROM historyCaptures c JOIN historyChats l ON l.seq = c.lineageSeq " +
                "WHERE c.pinned = 0 AND c.reason = 'beforeLoss' AND (c.createdAt, c.seq) > (?, ?) " +
                "ORDER BY c.createdAt, c.seq LIMIT ?",
        ),
        emptyOrphans: db.prepare(
            "SELECT l.seq FROM historyChats l WHERE l.orphanedAt IS NOT NULL AND " +
                "NOT EXISTS (SELECT 1 FROM historyCaptures c WHERE c.lineageSeq = l.seq)",
        ),
    };
}

type SourceStatements = ReturnType<typeof prepareSource>;
type HistoryStatements = ReturnType<typeof prepareHistory>;

/**
 * Opens the chat history in `options.file` and reads the resource store in `options.databaseFile` on a
 * read-only connection of its own, opened at the first read. `now` is the clock of `createdAt` and
 * `orphanedAt`; `warn` takes the one warning of an unavailable store (default `console.warn`).
 */
export function createChatHistoryStore(options: {
    file: string;
    databaseFile: string;
    now?: () => number;
    warn?: (message: string) => void;
    /** Worker connections use an existing store without initialization or recounting. */
    mode?: "examine";
}): ChatHistoryStore {
    const now = options.now ?? Date.now;
    const warn =
        options.warn ??
        ((message: string) => {
            console.warn(message);
        });
    let db: DatabaseSync | null = null;
    let statements: HistoryStatements | null = null;
    let source: { db: DatabaseSync; statements: SourceStatements } | null = null;
    let reason: string | null = null;
    let writes = 0;
    let captureFlights = 0;

    // A bounded cache avoids hashing identical reusable pages again. Equality is still checked
    // against SQLite on every preparation and commit, including after another connection replaces a page.
    const verifiedPageTexts = new Map<string, string>();
    let verifiedPageBytes = 0;
    function rememberPage(hash: string, text: string) {
        if (verifiedPageTexts.get(hash) === text) return;
        if (text.length > 4 * MEBIBYTE) return;
        if (verifiedPageBytes + text.length * 2 > 8 * MEBIBYTE) {
            verifiedPageTexts.clear();
            verifiedPageBytes = 0;
        }
        verifiedPageBytes += text.length * 2;
        verifiedPageTexts.set(hash, text);
    }
    function validPageText(hash: string, text: string): boolean {
        if (verifiedPageTexts.get(hash) === text) return true;
        if (contentPageHash(text) !== hash) return false;
        rememberPage(hash, text);
        return true;
    }

    // Never throws: it runs where the store must not throw.
    function becomeUnavailable(why: string, error?: unknown): void {
        const open = db;
        db = null;
        statements = null;
        closeSource();
        try {
            open?.close();
        } catch {}
        if (reason === null) {
            reason = error === undefined ? why : `${why}: ${errorText(error)}`;
            try {
                warn(`[ChatHistory] The chat history is unavailable; chats are not captured: ${reason}`);
            } catch {}
        }
    }

    function closeSource(): void {
        const open = source;
        source = null;
        try {
            open?.db.close();
        } catch {}
    }

    function openSource(): { db: DatabaseSync; statements: SourceStatements } {
        if (source) {
            return source;
        }
        const open = new DatabaseSync(options.databaseFile, { readOnly: true });
        try {
            open.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
            source = { db: open, statements: prepareSource(open) };
            return source;
        } catch (error) {
            try {
                open.close();
            } catch {}
            throw error;
        }
    }

    /**
     * Runs `work` in one read transaction of the read-only connection, begun and ended in this call: a
     * deferred `BEGIN` takes its snapshot at the first read and holds it to `COMMIT`. A failure closes the
     * connection, so the next read opens a fresh one.
     */
    function readSource<T>(work: (s: SourceStatements) => T): T {
        const open = openSource();
        try {
            open.db.exec("BEGIN");
            const result = work(open.statements);
            open.db.exec("COMMIT");
            return result;
        } catch (error) {
            closeSource();
            throw error;
        }
    }

    /**
     * Runs `work` in one write transaction of the history file. A rollback that fails leaves the
     * connection in an unknown state, so the store becomes unavailable.
     */
    function write<T>(work: (s: HistoryStatements) => T): T {
        const open = db!;
        open.exec("BEGIN IMMEDIATE");
        try {
            const result = work(statements!);
            open.exec("COMMIT");
            return result;
        } catch (error) {
            try {
                open.exec("ROLLBACK");
            } catch {}
            if (open.isTransaction) {
                becomeUnavailable("A failed write could not be rolled back", error);
            }
            throw error;
        }
    }

    /** Runs `work` on an open store and answers its failure instead of throwing it. */
    function guard<T>(work: (s: HistoryStatements) => T): T | Refusal {
        if (!db || !statements) {
            return UNAVAILABLE;
        }
        try {
            return work(statements);
        } catch (error) {
            return failed(error);
        }
    }

    function open(): void {
        const examine = options.mode === "examine";
        if (!examine) mkdirSync(path.dirname(options.file), { recursive: true });
        if (existsSync(options.file)) {
            // A read-write open and close can checkpoint a WAL file into the database, so a file that may
            // be unsupported is checked on a read-only connection first.
            const probe = new DatabaseSync(options.file, { readOnly: true });
            try {
                probe.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
                const version = readVersion(probe);
                if (!supported(version) || (examine && version.version !== SCHEMA_VERSION)) {
                    throw new Error("Unsupported chat history version");
                }
            } finally {
                probe.close();
            }
        } else if (examine) {
            throw new Error("The chat history file is missing");
        }
        db = new DatabaseSync(options.file);
        const opened = db;
        opened.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
        // Read again before any pragma that writes, on the connection that writes.
        const version = readVersion(opened);
        if (!supported(version) || (examine && version.version !== SCHEMA_VERSION)) {
            throw new Error("Unsupported chat history version");
        }
        if (examine) {
            // The main connection has already put the file in WAL mode.
            opened.exec("PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
            statements = prepareHistory(opened);
            initializeGeneration(statements);
            return;
        }
        const fresh = version.version === 0;
        if (fresh) {
            // Only before the first page is written: WAL first leaves the file without auto-vacuum.
            opened.exec("PRAGMA auto_vacuum = INCREMENTAL");
        }
        opened.exec(
            `PRAGMA journal_mode = WAL; PRAGMA journal_size_limit = 67108864; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`,
        );
        opened.exec("BEGIN IMMEDIATE");
        try {
            if (fresh) {
                opened.exec(HISTORY_TABLES_SQL);
                opened.prepare("INSERT INTO historyMeta (key, value) VALUES (?, '0')").run(COUNTED_BYTES_KEY);
                opened.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
            }
            opened.exec(HISTORY_RETENTION_INDEXES_SQL);
            opened.exec("COMMIT");
        } catch (error) {
            try {
                opened.exec("ROLLBACK");
            } catch {}
            throw error;
        }
        statements = prepareHistory(opened);
        const s = statements;
        initializeGeneration(s);
        const { bytes } = s.recount.get() as { bytes: number };
        const stored = s.metaValue.get(COUNTED_BYTES_KEY) as { value: string } | undefined;
        if (stored?.value !== String(bytes)) {
            write(() => s.setMeta.run(COUNTED_BYTES_KEY, String(bytes)));
        }
    }

    try {
        open();
    } catch (error) {
        becomeUnavailable("The chat history file cannot be used", error);
    }

    function rotateGeneration(s: HistoryStatements): void {
        s.setMeta.run(GENERATION_KEY, randomUUID());
    }

    function initializeGeneration(s: HistoryStatements): void {
        const hasGeneration = () =>
            isChatHistoryGeneration((s.metaValue.get(GENERATION_KEY) as { value: string } | undefined)?.value);
        if (!hasGeneration()) {
            write(() => {
                if (!hasGeneration()) rotateGeneration(s);
            });
        }
    }

    function readReplacementState(s: HistoryStatements): ChatHistoryReplacementState {
        const { captures, generation } = s.replacementState.get(GENERATION_KEY) as {
            captures: number;
            generation: unknown;
        };
        if (!isChatHistoryGeneration(generation))
            throw new Error("The chat history has no valid replacement generation");
        return { captures, generation };
    }

    function countedBytes(s: HistoryStatements): number {
        const row = s.metaValue.get(COUNTED_BYTES_KEY) as { value: string } | undefined;
        return row ? Number(row.value) : 0;
    }

    function fileBytes(): number {
        let total = 0;
        for (const file of [options.file, `${options.file}-wal`]) {
            try {
                total += statSync(file).size;
            } catch {}
        }
        return total;
    }

    /** The lineage's chat as the resource store has it now, read inside the caller's read transaction. */
    function stateOf(src: SourceStatements, characterId: string, chatId: string): ChatHistoryLineageState {
        const chat = src.chat.get(characterId, chatId) as { trashedAt: number | null } | undefined;
        if (chat) {
            return chat.trashedAt === null ? "active" : "trashed";
        }
        return src.characterExists.get(RESOURCE_KIND.characters, characterId) ? "chatGone" : "characterGone";
    }

    /**
     * Removes captures by seq, then lineages by seq with their captures, and the pages only
     * those captures named, inside the caller's write transaction. Lineages that keep captures have their
     * key cleared: their newest capture may be gone.
     */
    function remove(
        s: HistoryStatements,
        captureSeqs: readonly number[],
        lineageSeqs: readonly number[],
        touchedLineages: readonly number[],
    ) {
        let captures = 0;
        let lineages = 0;
        if (captureSeqs.length) {
            const seqs = JSON.stringify(captureSeqs);
            s.stageCaptureHashes.run(seqs);
            captures = Number(s.deleteCaptures.run(seqs).changes);
        }
        if (lineageSeqs.length) {
            const seqs = JSON.stringify(lineageSeqs);
            s.stageLineageHashes.run(seqs);
            captures += Number(s.deleteLineageCaptures.run(seqs).changes);
            lineages = Number(s.deleteLineages.run(seqs).changes);
        }
        // Check the remaining references once per candidate for both byte accounting and deletion.
        s.excludeSharedHashes.run();
        const freed = s.freedPages.get() as { bytes: number };
        const pagesRemoved = Number(s.deleteFreedPages.run().changes);
        s.clearHashes.run();
        if (freed.bytes > 0) {
            s.addBytes.run(-freed.bytes);
        }
        if (touchedLineages.length > 0) {
            s.clearKeys.run(JSON.stringify(touchedLineages));
        }
        return { captures, lineages, pagesRemoved, bytesFreed: freed.bytes };
    }

    function examineChat(
        src: SourceStatements,
        characterId: string,
        chatId: string,
        requested: "timed" | "beforeLoss",
    ): ChatHistoryExamineResult {
        let changed = false;
        const s = statements!;
        // All source reads, page cutting, hashing and preview work precede the writer lock.
        const prepare = (): ChatHistoryExamineResult => {
            const epochRow = src.epoch.get() as { value: string } | undefined;
            if (!epochRow) {
                throw new Error("The resource store has no epoch");
            }
            const chat = src.chat.get(characterId, chatId) as
                { seq: number; revision: number; trashedAt: number | null } | undefined;
            if (!chat) {
                return { outcome: "missing" };
            }
            const memoryRevision =
                (src.memoryRevision.get(chat.seq) as { revision: number } | undefined)?.revision ?? 0;
            const key: ChatHistoryKey = {
                epoch: epochRow.value,
                chatSeq: chat.seq,
                revision: chat.revision,
                memoryRevision,
            };
            const lineage = s.lineage.get(characterId, chatId) as LineageRow | undefined;
            const newest = lineage && (s.newest.get(lineage.seq) as NewestCaptureRow | undefined);
            if (lineage && sameKey(lineage, key) && newest) {
                return { outcome: "upToDate" };
            }
            const staged = new Map<string, { text: string; bytes: number }>();
            const refs = new Set<string>();
            const retain = (hash: string, text: string) => {
                staged.set(hash, { text, bytes: Buffer.byteLength(text, "utf8") });
                refs.add(hash);
                return hash;
            };
            const putPage = (text: string): string => {
                const hash = contentPageHash(text);
                rememberPage(hash, text);
                return retain(hash, text);
            };

            const invalidPages = new Set<string>();
            const pageText = (hash: string) => (s.page.get(hash) as { text: string } | undefined)?.text;
            const reusePage = (text: string, previous: string | undefined): string => {
                const oldText = previous === undefined || invalidPages.has(previous) ? undefined : pageText(previous);
                if (oldText !== undefined && oldText === text && validPageText(previous!, oldText)) {
                    return retain(previous!, oldText);
                }
                return putPage(text);
            };
            const reusePages = (previous: readonly string[] | undefined) => {
                let index = 0;
                return (text: string) => reusePage(text, previous?.[index++]);
            };
            const validPage = (hash: string) => {
                const text = pageText(hash);
                const valid = text !== undefined && validPageText(hash, text);
                if (!valid) invalidPages.add(hash);
                else staged.set(hash, { text, bytes: Buffer.byteLength(text, "utf8") });
                return valid;
            };
            const prevPages = parseHashes(newest?.pages);
            const prevFields = parseFields(newest?.fields);
            const prevManifest = newest && parseHistoryMemoryManifest(parseStored(pageText(newest.memory)));
            const sameChat = lineage?.keyEpoch === key.epoch && lineage.keyChatSeq === key.chatSeq;

            let pages: string[];
            let fields: Map<string, string>;
            let messageCount = 0;
            let userTurns: number;
            let preview: CheckpointPreview;
            let previewText: string;
            let chatName: string;
            const prevPreview = newest && parsePreview(newest.preview, newest.messageCount);
            if (
                sameChat &&
                lineage.keyRevision === key.revision &&
                newest &&
                prevPages &&
                prevFields &&
                prevPreview &&
                prevPages.every(validPage) &&
                [...prevFields.values()].every(validPage)
            ) {
                pages = prevPages;
                fields = prevFields;
                messageCount = newest.messageCount;
                userTurns = newest.userTurns;
                preview = prevPreview;
                previewText = newest.preview;
                chatName = lineage.chatName;
                for (const hash of [...pages, ...fields.values()]) refs.add(hash);
            } else {
                // Only the last two message rows are parsed, for the preview.
                const lastRows: string[] = [];
                const messageRows = function* () {
                    for (const row of src.messages.iterate(chat.seq) as Iterable<{ id: string; data: string }>) {
                        messageCount += 1;
                        lastRows.push(row.data);
                        if (lastRows.length > 2) lastRows.shift();
                        yield row;
                    }
                };
                pages = cutRowPages(messageRows(), (data) => data, reusePages(prevPages));
                userTurns = (src.userTurns.get(chat.seq) as { count: number }).count;
                const meta = JSON.parse((src.chatMeta.get(chat.seq) as { meta: string }).meta) as Record<
                    string,
                    unknown
                >;
                // A Map preserves every field name, including __proto__.
                fields = new Map();
                for (const [field, value] of Object.entries(meta)) {
                    fields.set(field, reusePage(JSON.stringify(value), prevFields?.get(field)));
                }
                preview = capturePreview(lastRows, meta);
                previewText = JSON.stringify(preview);
                chatName = typeof meta.name === "string" ? meta.name : "";
            }

            let memory: string;
            let memoryRows: boolean;
            if (
                sameChat &&
                lineage.keyMemoryRevision === key.memoryRevision &&
                newest &&
                prevManifest &&
                (newest.memoryRows === 0 || newest.memoryRows === 1) &&
                validPage(newest.memory) &&
                CAPTURED_MEMORY_KINDS.every((kind) => prevManifest[kind].every(validPage))
            ) {
                memory = newest.memory;
                memoryRows = newest.memoryRows === 1;
                refs.add(memory);
                for (const kind of CAPTURED_MEMORY_KINDS) {
                    for (const hash of prevManifest[kind]) refs.add(hash);
                }
            } else {
                // Chunks encode row texts as JSON strings, including their escaping in the size.
                const manifest = {} as HistoryMemoryManifest;
                for (const kind of CAPTURED_MEMORY_KINDS) {
                    const rows = function* () {
                        for (const { seq } of src.memorySeqs[kind].iterate(chat.seq) as Iterable<{ seq: number }>) {
                            yield src.memoryRow[kind].get(seq) as { id: string; data: string };
                        }
                    };
                    manifest[kind] = cutRowPages(
                        rows(),
                        (data) => JSON.stringify(data),
                        reusePages(prevManifest?.[kind]),
                    );
                }
                memory = reusePage(JSON.stringify(manifest), newest?.memory);
                memoryRows =
                    (
                        src.memoryRows.get(...Array<number>(src.memoryRowsKinds).fill(chat.seq)) as {
                            present: number;
                        }
                    ).present === 1;
            }

            const characterRow = src.resource.get(RESOURCE_KIND.characters, characterId) as
                { data: string } | undefined;
            const character = characterRow ? JSON.parse(characterRow.data) : {};
            const characterName = typeof character.name === "string" ? character.name : "";
            const assets = new Set(
                collectUpstreamAssetReferences({ characters: [character] })
                    .map(({ key }) => key)
                    .filter(isAssetStorageKey),
            );
            const inlayIds = new Set<string>();
            const findInlays = (value: unknown) => {
                const pending = [value];
                while (pending.length) {
                    const value = pending.pop();
                    if (typeof value === "string") {
                        // Forward-only suffix searches keep malformed, repeated openings linear.
                        const openings = /{{(?:inlay|inlayed|inlayeddata)::/g;
                        const lines = /[\n\r\u2028\u2029]/g;
                        let closing = -1;
                        let line = -1;
                        while (openings.exec(value)) {
                            const start = openings.lastIndex;
                            if (closing < start + 1) closing = value.indexOf("}}", start + 1);
                            if (closing < 0) break;
                            if (line < start) {
                                lines.lastIndex = start;
                                line = lines.exec(value)?.index ?? value.length;
                            }
                            if (line < closing) continue;
                            inlayIds.add(value.slice(start, closing));
                            openings.lastIndex = closing + 2;
                        }
                    } else if (value && typeof value === "object") {
                        for (const [key, child] of Object.entries(value)) pending.push(key, child);
                    }
                }
            };
            for (const hash of [...pages, ...fields.values()]) {
                const text = staged.get(hash)!.text;
                if (text.includes("{{inlay") || text.includes("\\u")) findInlays(JSON.parse(text));
            }
            for (const field of fields.keys()) findInlays(field);
            const manifest = JSON.parse(staged.get(memory)!.text) as HistoryMemoryManifest;
            for (const kind of CAPTURED_MEMORY_KINDS) {
                for (const hash of manifest[kind] ?? []) {
                    const text = staged.get(hash)!.text;
                    if (!text.includes("{{inlay") && !text.includes("\\u")) continue;
                    // Chunk rows are JSON strings. Decode both layers so escaped line breaks
                    // cannot turn a malformed marker into an inlay dependency.
                    for (const row of JSON.parse(text) as string[]) {
                        if (row.includes("{{inlay") || row.includes("\\u")) findInlays(JSON.parse(row));
                    }
                }
            }
            const inlays: Record<string, InlayResource> = Object.create(null);
            for (const id of [...inlayIds].sort()) {
                const row = src.resource.get(RESOURCE_KIND.inlays, id) as { data: string } | undefined;
                if (!row) continue;
                const inlay = parseStored(row.data);
                if (!isValidHistoryInlay(id, inlay)) continue;
                inlays[id] = inlay;
                if (isAssetStorageKey(inlay.asset)) assets.add(inlay.asset);
            }
            delete manifest.dependencies;
            if (assets.size || Object.keys(inlays).length)
                manifest.dependencies = { assets: [...assets].sort(), inlays };
            memory = putPage(JSON.stringify(manifest));
            refs.clear();
            for (const hash of [
                ...pages,
                ...fields.values(),
                memory,
                ...CAPTURED_MEMORY_KINDS.flatMap((kind) => manifest[kind] ?? []),
            ])
                refs.add(hash);
            const contentHash = captureContentHash({ pages, fields, memory, memoryRows });
            const pagesText = JSON.stringify(pages);
            const fieldsText = JSON.stringify(Object.fromEntries(fields));
            const memoHash = fields.get("memos");
            const memos = memoHash ? JSON.parse(staged.get(memoHash)!.text) : null;
            const hasMemos = isPlainObject(memos) && Object.keys(memos).length > 0;
            return write((s): ChatHistoryExamineResult => {
                const lineage = s.lineage.get(characterId, chatId) as LineageRow | undefined;
                const newest = lineage && (s.newest.get(lineage.seq) as NewestCaptureRow | undefined);
                if (
                    lineage &&
                    newest &&
                    (sameKey(lineage, key) ||
                        (lineage.keyEpoch === key.epoch &&
                            lineage.keyChatSeq !== null &&
                            lineage.keyChatSeq > key.chatSeq) ||
                        (lineage.keyEpoch === key.epoch &&
                            lineage.keyChatSeq === key.chatSeq &&
                            (lineage.keyRevision! > key.revision ||
                                (lineage.keyRevision === key.revision &&
                                    lineage.keyMemoryRevision! > key.memoryRevision))))
                ) {
                    return { outcome: "upToDate" };
                }
                let pagesAdded = 0;
                let bytesAdded = 0;
                // Retained text makes reuse safe even if cleanup removed or damaged a page during preparation.
                for (const hash of refs) {
                    const { text, bytes } = staged.get(hash)!;
                    const old = s.page.get(hash) as { text: string; bytes: number } | undefined;
                    if (!old) {
                        s.insertPage.run(hash, bytes, text);
                        pagesAdded++;
                        bytesAdded += bytes;
                    } else if (old.text !== text || old.bytes !== bytes) {
                        s.repairPage.run(text, bytes, hash);
                        s.addBytes.run(bytes - old.bytes);
                        changed = true;
                    }
                }
                if (lineage && newest?.contentHash === contentHash) {
                    // Equal content names only pages the newest capture names; one it lacked is stored again.
                    s.moveKey.run(key.epoch, key.chatSeq, key.revision, key.memoryRevision, lineage.seq);
                    if (bytesAdded > 0) {
                        s.addBytes.run(bytesAdded);
                        changed = true;
                    }
                    if (changed) rotateGeneration(s);
                    return { outcome: "unchanged" };
                }

                let lineageSeq: number;
                if (lineage) {
                    lineageSeq = lineage.seq;
                    s.captureLineage.run(
                        chatName,
                        characterName,
                        key.epoch,
                        key.chatSeq,
                        key.revision,
                        key.memoryRevision,
                        lineageSeq,
                    );
                } else {
                    lineageSeq = Number(
                        s.insertLineage.run(
                            characterId,
                            chatId,
                            chatName,
                            characterName,
                            key.epoch,
                            key.chatSeq,
                            key.revision,
                            key.memoryRevision,
                        ).lastInsertRowid,
                    );
                }
                const reason: ChatHistoryReason = requested === "timed" && !lineage ? "first" : requested;
                const id = randomUUID();
                const createdAt = now();
                const captureSeq = Number(
                    s.insertCapture.run(
                        id,
                        lineageSeq,
                        createdAt,
                        reason,
                        messageCount,
                        userTurns,
                        previewText,
                        pagesText,
                        fieldsText,
                        memory,
                        memoryRows ? 1 : 0,
                        contentHash,
                    ).lastInsertRowid,
                );
                for (const hash of refs) {
                    s.insertRef.run(captureSeq, hash);
                }
                if (bytesAdded > 0) {
                    s.addBytes.run(bytesAdded);
                }
                rotateGeneration(s);
                changed = true;
                return {
                    outcome: "captured",
                    capture: {
                        id,
                        characterId,
                        chatId,
                        createdAt,
                        reason,
                        pinned: false,
                        hasMemos,
                        messageCount,
                        userTurns,
                        preview,
                    },
                    pagesAdded,
                    bytesAdded,
                };
            });
        };
        const result = prepare();
        if (changed) writes += 1;
        return result;
    }

    function summary(s: HistoryStatements, row: CaptureRow): ChatHistoryCaptureSummary {
        let hasMemos = false;
        try {
            const hash = parseFields(row.fields)?.get("memos");
            const page = hash ? (s.page.get(hash) as { text: string } | undefined) : undefined;
            const memos = page && contentPageHash(page.text) === hash ? JSON.parse(page.text) : null;
            hasMemos = isPlainObject(memos) && Object.keys(memos).length > 0;
        } catch {
            // Listing and pinning remain available even when the memo page cannot be recovered.
        }
        return captureSummary(row, hasMemos);
    }

    /** Composes a capture into a chat file's envelope, every page checked against its hash. */
    function compose(s: HistoryStatements, row: StoredCaptureRow): ChatHistoryEnvelope {
        const readPage = (hash: unknown): unknown => {
            if (typeof hash !== "string") {
                throw new CorruptCapture();
            }
            const page = s.page.get(hash) as { text: string } | undefined;
            if (!page || contentPageHash(page.text) !== hash) {
                throw new CorruptCapture();
            }
            try {
                return JSON.parse(page.text);
            } catch {
                throw new CorruptCapture();
            }
        };
        const listOf = (value: unknown): unknown[] => {
            if (!Array.isArray(value)) {
                throw new CorruptCapture();
            }
            return value;
        };
        const parse = (text: string): unknown => {
            try {
                return JSON.parse(text);
            } catch {
                throw new CorruptCapture();
            }
        };

        const fields = parse(row.fields);
        if (!isPlainObject(fields)) {
            throw new CorruptCapture();
        }
        const entries: [string, unknown][] = Object.entries(fields).map(([field, hash]) => [field, readPage(hash)]);
        const message = listOf(parse(row.pages)).flatMap((hash) =>
            listOf(readPage(hash)).map((entry) => {
                if (!isPlainObject(entry)) {
                    throw new CorruptCapture();
                }
                return normalizeCandidateFields(entry) as unknown as Message;
            }),
        );
        const manifest = parseHistoryMemoryManifest(readPage(row.memory));
        if (!manifest) {
            throw new CorruptCapture();
        }
        const records = Object.fromEntries(
            CAPTURED_MEMORY_KINDS.map((kind) => [
                kind,
                manifest[kind].flatMap((hash) =>
                    listOf(readPage(hash)).map((text) => {
                        if (typeof text !== "string") {
                            throw new CorruptCapture();
                        }
                        const record = parse(text);
                        if (!isPlainObject(record)) {
                            throw new CorruptCapture();
                        }
                        return record;
                    }),
                ),
            ]),
        ) as unknown as { pages: MemoryPage[]; events: MemoryEvent[]; threads: MemoryThread[]; facts: MemoryFact[] };

        const data = Object.fromEntries([...entries, ["message", message]]) as unknown as Chat;
        const fileChatId = typeof data.id === "string" ? data.id : row.chatId;
        const held = records.pages.length + records.events.length + records.threads.length + records.facts.length > 0;
        return {
            type: "risuChat",
            ver: 2,
            data,
            folders: [],
            ...(held ? { structuredMemory: [{ chatId: fileChatId, ...records }] } : {}),
        };
    }

    return {
        available: () => db !== null,

        unavailableReason: () => (db !== null ? null : (reason ?? "The chat history is closed")),

        chatKeys() {
            return guard((s): ChatHistoryChatKeysResult => {
                const listed = readSource((src) => {
                    const epochRow = src.epoch.get() as { value: string } | undefined;
                    if (!epochRow) {
                        throw new Error("The resource store has no epoch");
                    }
                    return {
                        epoch: epochRow.value,
                        rows: src.keys.all() as {
                            characterId: string;
                            id: string;
                            seq: number;
                            revision: number;
                            memoryRevision: number;
                        }[],
                    };
                });
                const lineages = new Map<string, LineageRow & { hasCapture: number }>();
                for (const row of s.lineageKeys.all() as (LineageRow & {
                    characterId: string;
                    chatId: string;
                    hasCapture: number;
                })[]) {
                    lineages.set(JSON.stringify([row.characterId, row.chatId]), row);
                }
                return {
                    outcome: "ok",
                    chats: listed.rows.map((row): ChatHistoryChatKey => {
                        const key: ChatHistoryKey = {
                            epoch: listed.epoch,
                            chatSeq: row.seq,
                            revision: row.revision,
                            memoryRevision: row.memoryRevision,
                        };
                        const lineage = lineages.get(JSON.stringify([row.characterId, row.id]));
                        return {
                            characterId: row.characterId,
                            chatId: row.id,
                            key,
                            lineage: !lineage
                                ? "none"
                                : sameKey(lineage, key) && lineage.hasCapture === 1
                                  ? "same"
                                  : "changed",
                        };
                    }),
                };
            });
        },

        examine(characterId, chatId, requested) {
            return guard(() => readSource((src) => examineChat(src, characterId, chatId, requested)));
        },

        markOrphans() {
            return guard((s): ChatHistoryOrphansResult => {
                const present = readSource(
                    (src) =>
                        new Set(
                            (src.chatIds.all() as { characterId: string; id: string }[]).map((row) =>
                                JSON.stringify([row.characterId, row.id]),
                            ),
                        ),
                );
                const at = now();
                return write(() => {
                    let orphaned = 0;
                    let restored = 0;
                    for (const row of s.lineageStates.all() as {
                        seq: number;
                        characterId: string;
                        chatId: string;
                        orphanedAt: number | null;
                    }[]) {
                        const exists = present.has(JSON.stringify([row.characterId, row.chatId]));
                        if (!exists && row.orphanedAt === null) {
                            s.setOrphaned.run(at, row.seq);
                            orphaned += 1;
                        } else if (exists && row.orphanedAt !== null) {
                            s.setOrphaned.run(null, row.seq);
                            restored += 1;
                        }
                    }
                    return { outcome: "ok", orphaned, restored, liveChats: present };
                });
            });
        },

        listLineages(listOptions = {}) {
            return guard((s): ChatHistoryLineagesResult => {
                const limit = listLimit(listOptions.limit);
                const cursor = cursorOf(listOptions.cursor, 0);
                const notConnected = listOptions.notConnected === true;
                return readSource((src) => {
                    const lineages: ChatHistoryLineageSummary[] = [];
                    const rows = (
                        typeof listOptions.characterId === "string"
                            ? s.characterLineages.iterate(listOptions.characterId, cursor)
                            : s.lineages.iterate(cursor)
                    ) as Iterable<LineageListRow>;
                    for (const row of rows) {
                        const state = stateOf(src, row.characterId, row.chatId);
                        if (notConnected && !(CHAT_HISTORY_NOT_CONNECTED_STATES as readonly string[]).includes(state)) {
                            continue;
                        }
                        if (lineages.length === limit) {
                            return { outcome: "ok", lineages, next: row.seq };
                        }
                        lineages.push({
                            characterId: row.characterId,
                            chatId: row.chatId,
                            chatName: row.chatName,
                            characterName: row.characterName,
                            captureCount: row.captureCount,
                            newestAt: row.newestAt,
                            orphanedAt: row.orphanedAt,
                            state,
                        });
                    }
                    return { outcome: "ok", lineages, next: null };
                });
            });
        },

        listCaptures(characterId, chatId, listOptions = {}) {
            return guard((s): ChatHistoryCapturesResult => {
                const lineage = s.lineageSeq.get(characterId, chatId) as { seq: number } | undefined;
                if (!lineage) {
                    return { outcome: "missing" };
                }
                const limit = listLimit(listOptions.limit);
                const cursor = cursorOf(listOptions.cursor, Number.MAX_SAFE_INTEGER);
                const rows = s.captures.all(lineage.seq, cursor, limit + 1) as CaptureRow[];
                const next = rows.length > limit ? rows[limit].seq : null;
                return { outcome: "ok", captures: rows.slice(0, limit).map((row) => summary(s, row)), next };
            });
        },

        read(captureId) {
            return guard((s): ChatHistoryReadResult => {
                const row = s.capture.get(captureId) as StoredCaptureRow | undefined;
                if (!row) {
                    return { outcome: "missing" };
                }
                try {
                    const envelope = compose(s, row);
                    return { outcome: "ok", capture: summary(s, row), envelope, memoryRows: row.memoryRows === 1 };
                } catch (error) {
                    // A `SyntaxError` here is the capture row's own preview JSON, which does not parse.
                    if (error instanceof CorruptCapture || error instanceof SyntaxError) {
                        return { outcome: "corrupt" };
                    }
                    throw error;
                }
            });
        },

        pin(captureId, pinned) {
            return guard((s): ChatHistoryPinResult => {
                return write(() => {
                    const row = s.captureSummary.get(captureId) as CaptureRow | undefined;
                    if (!row) {
                        return { outcome: "missing" };
                    }
                    const next = pinned ? 1 : 0;
                    if (row.pinned === next) {
                        return { outcome: "ok", capture: summary(s, row) };
                    }
                    if (pinned) {
                        const { count } = s.pinnedCount.get() as { count: number };
                        if (count >= MAX_PINNED_CHAT_HISTORY_CAPTURES) {
                            return { outcome: "pinLimit" };
                        }
                    }
                    s.setPinned.run(next, row.seq);
                    rotateGeneration(s);
                    return { outcome: "ok", capture: summary(s, { ...row, pinned: next }) };
                });
            });
        },

        delete(scope) {
            return guard((s): ChatHistoryDeleteResult => {
                const notConnected: number[] = [];
                if (scope?.scope === "notConnected") {
                    // Both missing states qualify, regardless of the character. Finish the resource
                    // read before writing so a failed lookup never deletes a partial selection.
                    readSource((src) => {
                        const rows = s.lineageStates.iterate() as Iterable<
                            Pick<LineageListRow, "seq" | "characterId" | "chatId">
                        >;
                        for (const row of rows) {
                            if (!src.chatExists.get(row.characterId, row.chatId)) notConnected.push(row.seq);
                        }
                    });
                }
                const result = write((): ReturnType<typeof remove> => {
                    let removed: ReturnType<typeof remove>;
                    switch (scope?.scope) {
                        case "captures": {
                            const ids = Array.isArray(scope.ids)
                                ? scope.ids.filter((id) => typeof id === "string")
                                : [];
                            const rows = s.captureSeqsByIds.all(JSON.stringify(ids)) as {
                                seq: number;
                                lineageSeq: number;
                            }[];
                            removed = remove(
                                s,
                                rows.map((row) => row.seq),
                                [],
                                [...new Set(rows.map((row) => row.lineageSeq))],
                            );
                            break;
                        }
                        case "lineage": {
                            const lineage = s.lineageSeq.get(scope.characterId, scope.chatId) as
                                { seq: number } | undefined;
                            removed = lineage
                                ? remove(s, [], [lineage.seq], [])
                                : { captures: 0, lineages: 0, pagesRemoved: 0, bytesFreed: 0 };
                            break;
                        }
                        case "notConnected":
                            removed = remove(s, [], notConnected, []);
                            break;
                        case "all": {
                            const bytesFreed = countedBytes(s);
                            // Clear children first to avoid cascading through every ref and capture.
                            s.deleteAllRefs.run();
                            const captures = Number(s.deleteAllCaptures.run().changes);
                            const lineages = Number(s.deleteAllLineages.run().changes);
                            const pagesRemoved = Number(s.deleteAllPages.run().changes);
                            s.setMeta.run(COUNTED_BYTES_KEY, "0");
                            removed = { captures, lineages, pagesRemoved, bytesFreed };
                            break;
                        }
                        default:
                            throw new Error("Unknown chat history delete scope");
                    }
                    if (removed.captures + removed.lineages > 0) rotateGeneration(s);
                    return removed;
                });
                if (result.captures + result.lineages + result.pagesRemoved > 0) {
                    writes += 1;
                }
                return { outcome: "ok", ...result };
            });
        },

        status() {
            if (!db || !statements) {
                return { outcome: "unavailable", reason: reason ?? "The chat history is closed" };
            }
            const s = statements;
            try {
                const counts = s.counts.get(GENERATION_KEY) as {
                    captures: number;
                    generation: string;
                    lineages: number;
                };
                return {
                    outcome: "ok",
                    captures: counts.captures,
                    generation: counts.generation,
                    lineages: counts.lineages,
                    countedBytes: countedBytes(s),
                    fileBytes: fileBytes(),
                    lastPass: readLastPass(s),
                    overCap: (s.metaValue.get(OVER_CAP_KEY) as { value: string } | undefined)?.value === "1",
                };
            } catch (error) {
                return failed(error);
            }
        },

        replacementState() {
            return guard((s) => ({ outcome: "ok" as const, ...readReplacementState(s) }));
        },

        checkpointWal() {
            if (db) {
                try {
                    checkpointWal(db);
                } catch (error) {
                    failed(error);
                }
            }
        },
        cleanup(cleanupOptions) {
            return guard((s): ChatHistoryCleanupResult => {
                const days = cleanupOptions?.days;
                const maxMb = cleanupOptions?.maxMb;
                if (typeof days !== "number" || !Number.isFinite(days) || days < 0) {
                    throw new Error("Invalid chat history retention days");
                }
                if (typeof maxMb !== "number" || !Number.isFinite(maxMb) || maxMb < 0) {
                    throw new Error("Invalid chat history size cap");
                }
                // Which chats exist, first: a failed read deletes nothing.
                const present =
                    cleanupOptions.liveChats ??
                    readSource(
                        (src) =>
                            new Set(
                                (src.chatIds.all() as { characterId: string; id: string }[]).map((row) =>
                                    JSON.stringify([row.characterId, row.id]),
                                ),
                            ),
                    );
                const threshold = now() - days * DAY_MS;
                const cap = maxMb > 0 ? maxMb * MEBIBYTE : null;
                const result = (() => {
                    let pagesRemoved = 0;
                    let bytesFreed = 0;
                    const removeCaptures = (seqs: readonly number[]) => {
                        let count = 0;
                        for (let offset = 0; offset < seqs.length; offset += TRIM_BATCH) {
                            const batch = seqs.slice(offset, offset + TRIM_BATCH);
                            const selected = new Set(batch);
                            const touched = [...newestOf]
                                .filter(([, newest]) => selected.has(newest))
                                .map(([lineage]) => lineage);
                            const removed = write(() => {
                                const removed = remove(s, batch, [], touched);
                                if (removed.captures) rotateGeneration(s);
                                return removed;
                            });
                            if (removed.captures) writes += 1;
                            pagesRemoved += removed.pagesRemoved;
                            bytesFreed += removed.bytesFreed;
                            count += removed.captures;
                        }
                        return count;
                    };

                    // Captures only leave a lineage, so the newest capture named here stays the newest
                    // unless it is deleted, and the protected set holds for both rules.
                    const newestOf = new Map<number, number>();
                    const protectedSeqs = new Set<number>();
                    const agedNewest: number[] = [];
                    for (const row of s.lineageNewest.all() as {
                        seq: number;
                        characterId: string;
                        chatId: string;
                        orphanedAt: number | null;
                        newestSeq: number | null;
                        newestPinned: number | null;
                    }[]) {
                        if (row.newestSeq === null) {
                            continue;
                        }
                        newestOf.set(row.seq, row.newestSeq);
                        if (present.has(JSON.stringify([row.characterId, row.chatId]))) {
                            protectedSeqs.add(row.newestSeq);
                        } else if (row.newestPinned !== 1 && row.orphanedAt !== null && row.orphanedAt < threshold) {
                            agedNewest.push(row.newestSeq);
                        }
                    }
                    const newestSeqs = new Set(newestOf.values());

                    // The age rule. A lineage's newest capture ages by its own rule above, never by `createdAt`.
                    const agedSeqs = (s.unpinnedBefore.all(threshold) as { seq: number }[])
                        .map((row) => row.seq)
                        .filter((seq) => !newestSeqs.has(seq));
                    agedSeqs.push(...agedNewest);
                    const aged = agedSeqs.length > 0 ? removeCaptures(agedSeqs) : 0;

                    // Compute the exact shortest eviction prefix from shared-page refcounts once
                    // per batch. Removing extra captures after reaching the cap would lose history.
                    let trimmed = 0;
                    let remaining = countedBytes(s);
                    let overCap = false;
                    if (cap !== null && remaining > cap) {
                        const groups = [s.oldestUnpinnedOrdinary, s.oldestUnpinnedBeforeLoss];
                        let group = 0;
                        let after: [number, number] = [Number.MIN_SAFE_INTEGER, 0];
                        while (remaining > cap) {
                            // Pin/capture writes from other connections cannot move selection or
                            // shared-page refcounts between this bounded read and its deletion.
                            const removed = write(() => {
                                remaining = countedBytes(s);
                                if (remaining <= cap) return null;
                                const batch = groups[group].all(...after, TRIM_BATCH) as {
                                    seq: number;
                                    lineageSeq: number;
                                    createdAt: number;
                                    characterId: string;
                                    chatId: string;
                                    newestSeq: number;
                                }[];
                                if (!batch.length) {
                                    group += 1;
                                    after = [Number.MIN_SAFE_INTEGER, 0];
                                    overCap = group === groups.length;
                                    return null;
                                }
                                const last = batch[batch.length - 1];
                                after = [last.createdAt, last.seq];
                                const eligible = batch.filter(
                                    (row) =>
                                        !protectedSeqs.has(row.seq) &&
                                        !(
                                            row.seq === row.newestSeq &&
                                            present.has(JSON.stringify([row.characterId, row.chatId]))
                                        ),
                                );
                                if (!eligible.length) return null;
                                const freedAt = new Map<number, number>();
                                for (const row of s.batchFreedBytes.all(
                                    JSON.stringify(eligible.map((row) => row.seq)),
                                ) as {
                                    ordinal: number;
                                    bytes: number;
                                }[]) {
                                    freedAt.set(row.ordinal, (freedAt.get(row.ordinal) ?? 0) + row.bytes);
                                }
                                let take = 0;
                                let freed = 0;
                                do {
                                    freed += freedAt.get(take) ?? 0;
                                    take++;
                                } while (take < eligible.length && remaining - freed > cap);
                                const selected = eligible.slice(0, take);
                                const touched = selected
                                    .filter((row) => row.seq === row.newestSeq)
                                    .map((row) => row.lineageSeq);
                                const removed = remove(
                                    s,
                                    selected.map((row) => row.seq),
                                    [],
                                    touched,
                                );
                                remaining = countedBytes(s);
                                if (removed.captures) rotateGeneration(s);
                                return removed;
                            });
                            if (removed) {
                                if (removed.captures) writes += 1;
                                trimmed += removed.captures;
                                pagesRemoved += removed.pagesRemoved;
                                bytesFreed += removed.bytesFreed;
                            }
                            if (overCap) break;
                        }
                    }

                    // Lineages left without a capture whose chat a pass found gone, whatever emptied them.
                    const emptied = (s.emptyOrphans.all() as { seq: number }[]).map((row) => row.seq);
                    let lineagesRemoved = 0;
                    for (let offset = 0; offset < emptied.length; offset += TRIM_BATCH) {
                        const removed = write(() => {
                            const removed = remove(s, [], emptied.slice(offset, offset + TRIM_BATCH), []);
                            if (removed.lineages) rotateGeneration(s);
                            return removed;
                        });
                        if (removed.lineages) writes += 1;
                        lineagesRemoved += removed.lineages;
                        pagesRemoved += removed.pagesRemoved;
                        bytesFreed += removed.bytesFreed;
                    }
                    write(() => s.setMeta.run(OVER_CAP_KEY, overCap ? "1" : "0"));
                    return { aged, trimmed, lineagesRemoved, pagesRemoved, bytesFreed, overCap };
                })();
                return { outcome: "ok", ...result };
            });
        },

        async incrementalVacuum(vacuumOptions = {}) {
            const stepPages =
                typeof vacuumOptions?.stepPages === "number" &&
                Number.isSafeInteger(vacuumOptions.stepPages) &&
                vacuumOptions.stepPages >= 1
                    ? vacuumOptions.stepPages
                    : VACUUM_STEP_PAGES;
            const shouldStop = vacuumOptions?.shouldStop ?? (() => false);
            const yieldTurn =
                vacuumOptions?.yieldTurn ??
                (() =>
                    new Promise<void>((resolve) => {
                        setImmediate(resolve);
                    }));
            if (!db) {
                return UNAVAILABLE;
            }
            let pagesFreed = 0;
            let steps = 0;
            const freePages = (open: DatabaseSync) =>
                Number((open.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count);
            try {
                for (;;) {
                    // Read again each step: the store may have closed during the yield.
                    const open = db as DatabaseSync | null;
                    if (!open || shouldStop() || steps++ >= (vacuumOptions.maxSteps ?? 16)) {
                        return { outcome: "ok", pagesFreed, complete: false };
                    }
                    const before = freePages(open);
                    if (before === 0) {
                        return { outcome: "ok", pagesFreed, complete: true };
                    }
                    open.exec(`PRAGMA incremental_vacuum(${stepPages})`);
                    const after = freePages(open);
                    // A file without incremental auto-vacuum frees nothing; stopping keeps the loop finite.
                    if (after >= before) {
                        return { outcome: "ok", pagesFreed, complete: false };
                    }
                    pagesFreed += before - after;
                    await yieldTurn();
                }
            } catch (error) {
                return failed(error);
            }
        },

        recordPass(result) {
            return guard((s) => {
                if (!isPassResult(result)) {
                    throw new Error("Invalid chat history pass result");
                }
                const kept: ChatHistoryPassResult = {
                    at: result.at,
                    captured: result.captured,
                    skipped: result.skipped,
                    shortage: result.shortage,
                    hookErrors: result.hookErrors,
                    error: result.error,
                };
                write(() => s.setMeta.run(LAST_PASS_KEY, JSON.stringify(kept)));
                return { outcome: "ok" } as const;
            });
        },

        lastPass() {
            const answer = guard((s) => ({ outcome: "ok", value: readLastPass(s) }) as const);
            return answer.outcome === "ok" ? answer.value : null;
        },

        readReferenceChunk(request) {
            return guard((s): ChatHistoryReferenceChunk => {
                if (!Object.hasOwn(REFERENCE_SOURCES, request?.source)) {
                    throw new Error("Unknown chat history reference source");
                }
                const { table, column } = REFERENCE_SOURCES[request.source];
                const { after, limit } = request;
                if (!Number.isSafeInteger(after) || !Number.isSafeInteger(limit) || limit < 1) {
                    throw new Error("Invalid chat history reference window");
                }
                const needles = [...new Set(request.needles)];
                if (!needles.every((needle) => typeof needle === "string")) {
                    throw new Error("Invalid chat history reference needle");
                }
                const ids = s.referenceWindow(table).all(after, limit) as { id: number }[];
                if (ids.length === 0) {
                    return { outcome: "ok", read: 0, rows: [], last: null };
                }
                const last = Number(ids[ids.length - 1].id);
                const rows = (
                    s.referenceRead(table, column, needles.length).all(after, last, ...needles) as {
                        id: number;
                        text: unknown;
                    }[]
                ).map((row) => {
                    if (typeof row.text !== "string") {
                        throw new Error(`Invalid reference text in ${table}.${column}`);
                    }
                    return { rowid: Number(row.id), text: row.text };
                });
                return { outcome: "ok", read: ids.length, rows, last };
            });
        },

        install(file, report, installOptions) {
            return guard((s): ChatHistoryInstallResult => {
                const open = db!;
                if (open.isTransaction) {
                    throw new Error("The chat history is inside a transaction");
                }
                const stat = lstatSync(file, { throwIfNoEntry: false });
                if (
                    !stat?.isFile() ||
                    stat.size !== report.size ||
                    stat.mtimeMs !== report.mtimeMs ||
                    stat.ino !== report.ino
                ) {
                    throw new Error("The history file changed after it was checked");
                }
                // One left by a detach that failed after an earlier install.
                if (
                    (open.prepare("PRAGMA database_list").all() as { name: string }[]).some(
                        (row) => row.name === IMPORTED_SCHEMA,
                    )
                ) {
                    open.exec(`DETACH DATABASE ${IMPORTED_SCHEMA}`);
                }
                // Read-only and without locks: the file is this process's own staged copy, and closed.
                open.prepare(`ATTACH DATABASE ? AS ${IMPORTED_SCHEMA}`).run(
                    `${pathToFileURL(file).href}?mode=ro&immutable=1`,
                );
                let result: ChatHistoryInstallResult;
                try {
                    const { user_version: version } = open.prepare(`PRAGMA ${IMPORTED_SCHEMA}.user_version`).get() as {
                        user_version: number;
                    };
                    if (version !== SCHEMA_VERSION) {
                        throw new Error("Unsupported chat history version");
                    }
                    result = write((): ChatHistoryInstallResult => {
                        const current = readReplacementState(s);
                        if (
                            current.generation !== installOptions.expectedGeneration ||
                            (!installOptions.replace && current.captures > 0)
                        ) {
                            return { outcome: "replaceRequired", ...current };
                        }
                        const { count: pinned } = open
                            .prepare(
                                `SELECT COUNT(*) AS count FROM ${IMPORTED_SCHEMA}.historyCaptures WHERE pinned = 1`,
                            )
                            .get() as { count: number };
                        if (pinned > MAX_PINNED_CHAT_HISTORY_CAPTURES) {
                            throw new Error(
                                `The history file exceeds the ${MAX_PINNED_CHAT_HISTORY_CAPTURES}-pin limit`,
                            );
                        }
                        open.exec(
                            "DELETE FROM main.historyPageRefs; DELETE FROM main.historyCaptures; " +
                                "DELETE FROM main.historyChats; DELETE FROM main.historyPages;",
                        );
                        const copy = (sql: string) => Number(open.prepare(sql).run().changes);
                        const lineages = copy(
                            "INSERT INTO main.historyChats (seq, characterId, chatId, chatName, characterName, " +
                                "keyEpoch, keyChatSeq, keyRevision, keyMemoryRevision, orphanedAt) " +
                                "SELECT seq, characterId, chatId, chatName, characterName, NULL, NULL, NULL, NULL, " +
                                `orphanedAt FROM ${IMPORTED_SCHEMA}.historyChats ORDER BY seq`,
                        );
                        const captures = copy(
                            "INSERT INTO main.historyCaptures (seq, id, lineageSeq, createdAt, reason, pinned, " +
                                "messageCount, userTurns, preview, pages, fields, memory, memoryRows, contentHash) " +
                                "SELECT seq, id, lineageSeq, createdAt, reason, pinned, messageCount, userTurns, preview, " +
                                `pages, fields, memory, memoryRows, contentHash FROM ${IMPORTED_SCHEMA}.historyCaptures ` +
                                "ORDER BY seq",
                        );
                        // Each page's `bytes` is its text's UTF-8 length; the walk checked every one.
                        const pages = copy(
                            "INSERT INTO main.historyPages (hash, bytes, text) " +
                                `SELECT hash, bytes, text FROM ${IMPORTED_SCHEMA}.historyPages`,
                        );
                        const refs = copy(
                            "INSERT INTO main.historyPageRefs (captureSeq, hash) " +
                                `SELECT captureSeq, hash FROM ${IMPORTED_SCHEMA}.historyPageRefs`,
                        );
                        const { bytes } = s.recount.get() as { bytes: number };
                        if (
                            lineages !== report.lineages ||
                            captures !== report.captures ||
                            pages !== report.pages ||
                            refs !== report.refs ||
                            bytes !== report.countedBytes
                        ) {
                            throw new Error("The history file does not hold what was checked");
                        }
                        s.setMeta.run(COUNTED_BYTES_KEY, String(bytes));
                        rotateGeneration(s);
                        return { outcome: "installed", lineages, captures, pages, countedBytes: bytes };
                    });
                } finally {
                    // Outside the transaction (SQLite refuses to detach a schema a transaction read), and
                    // only on the connection that attached it: a failed rollback closes it.
                    if (db === open) {
                        try {
                            open.exec(`DETACH DATABASE ${IMPORTED_SCHEMA}`);
                        } catch (error) {
                            console.error("[ChatHistory] Detaching an installed history file failed:", error);
                        }
                    }
                }
                if (result.outcome === "installed") {
                    writes += 1;
                }
                return result;
            });
        },

        file: options.file,
        databaseFile: options.databaseFile,
        noteExternalWrite: () => {
            writes += 1;
        },
        beginCaptureFlight: () => {
            captureFlights++;
            let released = false;
            return () => {
                if (released) return;
                released = true;
                captureFlights--;
            };
        },
        captureFlightActive: () => captureFlights > 0,
        writeCount: () => writes,

        close() {
            const open = db;
            db = null;
            statements = null;
            reason ??= "The chat history is closed";
            closeSource();
            try {
                open?.close();
            } catch {}
        },
    };

    function readLastPass(s: HistoryStatements): ChatHistoryPassResult | null {
        const row = s.metaValue.get(LAST_PASS_KEY) as { value: string } | undefined;
        if (!row) {
            return null;
        }
        try {
            const value: unknown = JSON.parse(row.value);
            return isPassResult(value) ? value : null;
        } catch {
            return null;
        }
    }
}
