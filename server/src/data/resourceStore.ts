import { createDataHealthAdapter } from "./dataHealth.ts";
import type { PluginUninstallResult } from "../../../shared/pluginUninstall.ts";
import { migrateCharacterTtsCredentials } from "./migrations/characterTtsCredentials.ts";
import { initializeAutoVacuum, checkpointWal, incrementalVacuum, type VacuumOptions } from "./sqliteMaintenance.ts";
import { chatHypaV3Preset, chatMemoryAlgorithm } from "../../../shared/chatMemory.ts";
import type { RerollAttemptWrite } from "./chatStore.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, type Stats } from "node:fs";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { types } from "node:util";
import type {
    ChatGroupResult,
    ChatOrderRecord,
    ChatOrderResult,
    ChatRecord,
    ChatSummary,
    ChatTrashAction,
    ChatTrashAnswer,
    ChatTrashConflict,
    ChatTrashRequest,
} from "../../../shared/chats.ts";
import {
    characterCardVersion,
    isCharacterTrashExpired,
    isValidCharacterTrashTime,
    type CharacterTrashAction,
    type CharacterTrashRequest,
    type CharacterTrashResult,
    type CharacterTrashConflict,
    type CharacterTrashResourceConflict,
} from "../../../shared/characters.ts";
import {
    extractCardSnapshot,
    overlayCharacterVersion,
    transitionGreetingIndex,
    type CharacterCardSnapshot,
    type CharacterVersionActivateAnswer,
    type CharacterVersionActivateRefusal,
    type CharacterVersionActivateRequest,
    type CharacterVersionDeleteAnswer,
    type CharacterVersionDeleteRefusal,
    type CharacterVersionDeleteRequest,
    type CharacterVersionMergeAnswer,
    type CharacterVersionMergeRefusal,
    type CharacterVersionMergeRequest,
    type CharacterVersionMeta,
    type CharacterVersionOrphanedOverrides,
} from "../../../shared/characterVersions.ts";
import type { character, groupChat, Message } from "../../../shared/database.ts";
import { greetingIndex } from "../../../shared/greetings.ts";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { HIDDEN_HYDRATION_KINDS } from "../../../shared/jobs.ts";
import { findOrphanedOverrides, orphanedOverrideEntry } from "../../../shared/lore/overrides.ts";
import type { HypaV3Preset } from "../../../shared/memory.ts";
import {
    hypaV3DataHoldsSummaries,
    normalizeStructuredMemorySettings,
    sealHypaV3Data,
    STRUCTURED_MEMORY_ALGORITHM,
    type MemoryChapter,
    type MemoryEvent,
    type MemoryRun,
    type SealedHypaV3Data,
    type StructuredMemoryHealthEntry,
    type StructuredMemorySettings,
} from "../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { overlayPinnedVersion } from "../jobs/effectiveCharacter.ts";
import {
    applyItemPatch,
    applyFieldPatch,
    type CheckedRecordWritePatch,
    checkRecordWritePatch,
    RecordPatchError,
} from "../../../shared/recordPatch.ts";
import {
    type BatchConflict,
    type ChangeSet,
    isValidResourceId,
    MAX_FEED_PATCH_BYTES,
    MAX_FEED_PUBLICATION_PATCH_BYTES,
    RESOURCE_KIND,
    type RecordPatch,
    type ResourceChangesSince,
    type ResourceReadEntries,
    type ResourceReadRefsResult,
    type ResourceRevisionListing,
    SINGLETON_RESOURCE_ID,
} from "../../../shared/resources.ts";
import type { BuildInfo } from "../../../shared/buildInfo.ts";
import type { ChatStreaming } from "../../../shared/events.ts";
import type { MessageSearchHit } from "../../../shared/messageSearch.ts";
import type { ChangeFeed } from "./changeFeed.ts";
import {
    CHECKPOINT_SCHEMA_SQL,
    type CheckpointSnapshotSink,
    copyStagedCheckpoints,
    createCheckpointStagingSink,
    createCheckpointTables,
    walkCheckpointSnapshot,
} from "./checkpointStore.ts";
import { diffRecordText, recordFieldTexts } from "./recordPatchText.ts";
import type { StagedFileReport } from "./restore/stageValidatedSnapshot.ts";
import {
    CHAT_OPEN_SCHEMA_SQL,
    CHAT_TABLE_COLUMNS,
    CHAT_TABLES_SQL,
    type LiveChatChange,
    type CardChat,
    type CardChatWrite,
    type ChatMessageChanges,
    type ChatSnapshotRows,
    type ChatSnapshotSink,
    type ChatWriteChange,
    copyStagedChats,
    createChatStagingSink,
    createChatTables,
    type MessageSearchChat,
    type MessageSearchPosition,
    type MessageSearchResume,
    type MessageSearchRow,
    type MessageSearchScope,
    messageSearchSnippet,
    openChatSchema,
    prepareChatGroups,
    prepareChatOrders,
    STAGED_CHAT_SEQS,
    walkChatSnapshot,
    writesMessageText,
} from "./chatStore.ts";
import type { MessageGuard } from "../jobs/generationLock.ts";
import type { ResourceKind, ResourceKindRegistry } from "./kinds.ts";
import {
    copyStagedMemory,
    createMemoryStagingSink,
    createMemoryTables,
    type MemoryChanges,
    type MemoryChatRef,
    type MemoryEventRow,
    type MemoryRecordKind,
    type MemorySnapshotSink,
    memoryStateLayout,
    projectChatMemory,
    snapshotRunIndexesSql,
    walkMemorySnapshot,
} from "./memoryStore.ts";
import { type RecordChange, type Withdrawal, withdrawalOfRecord, withdrawsFromChat } from "./withdrawals.ts";

/**
 * Version of the resource database, kept in `PRAGMA user_version`. Version 2 added the chat tables;
 * version 3 has the same tables and holds the settings sections and collections instead of
 * a `root` record. Version 4 separates chat metadata from the frequently updated revision.
 */
const SCHEMA_VERSION = 4;
/** The store's own tables; `initialize` and a staged store's writer create them with the chat tables. */
const STORE_TABLES_SQL = `
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE resources (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        schemaVersion INTEGER NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (kind, id)
    ) STRICT;
`;
/** The refusal of a file that is not a resource database, or not the staged file that was reported. */
export const NOT_A_RESOURCE_DATABASE = "Not a resource database";
/**
 * Kinds an earlier server stored and this one no longer registers: every open and the normalization
 * pass delete their records, and a snapshot's rows of them are skipped, so a database or backup
 * written before a kind was removed still opens and restores.
 */
const RETIRED_KINDS: ReadonlySet<string> = new Set(["customSidebarItems"]);
/**
 * The settings by which the server deletes data for good, each a number in every normalized record.
 * `replaceAll` keeps the longer of the one in force and the restored one. With `zeroIsNone`, 0 means no
 * limit and is the longest; the readers of the others raise 0 to their minimum.
 */
const DELETION_LIMITS: readonly { kind: string; field: string; zeroIsNone?: true }[] = [
    { kind: RESOURCE_KIND.ui, field: "chatHistoryDays" },
    { kind: RESOURCE_KIND.ui, field: "chatHistoryMaxMb", zeroIsNone: true },
    { kind: RESOURCE_KIND.ui, field: "chatTrashDays" },
    { kind: RESOURCE_KIND.providers, field: "requestHistoryLimit" },
];
/** `replaceAll`'s copy of the records it replaces that hold a `DELETION_LIMITS` field. */
const REPLACED_LIMITS = "temp.replacedLimits";
/**
 * Part of the normalization stamp. Bump it for a change to what normalization produces that git
 * cannot see; every commit already changes the stamp.
 */
export const NORMALIZATION_VERSION = 1;
export const BUSY_TIMEOUT_MS = 5000;
/** Deepest array/object nesting a stored value may have. */
const MAX_JSON_DEPTH = 256;
/**
 * `writePatch`'s cache of the last patched records cut into parts (`PatchBase`): at most this many, and
 * this many estimated UTF-16 units: 2x text.length for text/parts plus 2x for the parsed graph.
 * Node 24.21.0, 2026-10-17, --expose-gc, heapUsed deltas (7 samples, GC before/after): a
 * 10,017,827-unit character with 20,000 lore entries retained 30.997 MB cut (ASCII), 59.832 MB
 * with two-byte text; the parsed value alone was 10.960/19.760 MB (1.094/1.973 bytes per unit).
 * The 4x charge rounds up with graph overhead headroom; an estimate, not a hard heap bound for
 * every JSON shape. A record over the budget alone is not kept.
 */
const PATCH_BASES_MAX = 4;
const PATCH_BASES_MAX_UNITS = 64 * 1024 * 1024;
const PATCH_BASE_UNITS_PER_CHAR = 4;

const uuidPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const integerPattern = "(0|[1-9][0-9]*)";
const revisionTokenRegex = new RegExp(`^(${uuidPattern}):${integerPattern}:${integerPattern}$`);

/** Shutdown has closed the database; clients may retry against the next server. */
export class ResourceStoreClosedError extends Error {
    constructor() {
        super("Resource store is closed");
        this.name = "ResourceStoreClosedError";
    }
}

/**
 * A write named a revision that is not the current one, or the record it addressed is gone. With
 * `reason: "generating"`: a character delete refused because a generation job owns one of its
 * messages.
 */
export class ResourceConflictError extends Error {
    /** The current revision token, or null when the record does not exist. */
    readonly current: string | null;
    readonly reason: "generating" | "useCharacterTrash" | undefined;
    constructor(current: string | null, reason?: "generating" | "useCharacterTrash") {
        super("Revision conflict");
        this.name = "ResourceConflictError";
        this.current = current;
        this.reason = reason;
    }
}

/** A job write named a job token that is not live: the job has ended. */
export class JobTokenError extends Error {
    constructor() {
        super("The generation job has ended");
        this.name = "JobTokenError";
    }
}

/**
 * A write committed (and was published), but the work its caller ran after the commit
 * (`applyChanges`' `committed`) threw: `cause`. Nothing of the write is undone.
 */
export class CommittedWriteError extends Error {
    constructor(cause: unknown) {
        super("The write committed, but its follow-up failed", { cause });
        this.name = "CommittedWriteError";
    }
}

/** A batch named revisions that are not current (resources, chats, or chat orders); nothing in it was applied. */
export class ResourceBatchConflictError<
    Conflict extends BatchConflict | CharacterTrashResourceConflict = BatchConflict,
> extends Error {
    readonly conflicts: Conflict[];
    constructor(conflicts: Conflict[]) {
        super("Revision conflict");
        this.name = "ResourceBatchConflictError";
        this.conflicts = conflicts;
    }
}

/** A mutation named another database epoch (or none): a restore replaced the data it was based on. */
export class ResourceEpochError extends Error {
    readonly epoch: string;
    constructor(epoch: string) {
        super("EpochMismatch");
        this.name = "ResourceEpochError";
        this.epoch = epoch;
    }
}

/** The database was replaced (a restore or an import) while a message search ran: search again. */
export class MessageSearchEpochError extends Error {
    constructor() {
        super("The data was replaced during the search");
        this.name = "MessageSearchEpochError";
    }
}

/**
 * A message search's bounds (`searchMessages`): `budgetBytes` of message JSON per request, at most
 * `batchRows` units (message rows and chats looked at) and `batchBytes` per synchronous batch, and
 * `yieldTurn` between batches (`setImmediate` in production; tests inject a latch).
 */
export type MessageSearchLimits = {
    budgetBytes: number;
    batchRows: number;
    batchBytes: number;
    yieldTurn: () => Promise<void>;
};

/** One page of a message search, or the named character or chat that does not exist. */
export type MessageSearchOutcome =
    | { notFound: "character" | "chat" }
    | { hits: MessageSearchHit[]; next: MessageSearchPosition | null; scannedBytes: number };

/** The playground's character (`PlaygroundMenu.svelte`): an ordinary persisted character the all-characters search skips. */
const PLAYGROUND_CHARACTER_ID = "§playground";

/**
 * A write the store refuses: an invalid id, a normalizer rejection, or normalized data `serialize`
 * refuses (a non-finite number, a value `JSON.stringify` cannot serialize, or nesting deeper than
 * `MAX_JSON_DEPTH`).
 */
export class ResourceValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ResourceValidationError";
    }
}

export type StoredResource<T> = { id: string; revision: string; data: T };

/**
 * Guards resource, chat and chat-order revision increments. SQLite can store a counter past
 * `Number.MAX_SAFE_INTEGER` that `node:sqlite` cannot read back. A `ResourceValidationError` rolls
 * the write back if the next value is unsafe. Reroll recovery in `openChatSchema` increments the
 * chat revision directly in SQL without this check.
 */
export function nextRevision(current: number, increment: number): number {
    const next = current + increment;
    if (!Number.isSafeInteger(next)) {
        throw new ResourceValidationError("Revision counter exhausted");
    }
    return next;
}

/**
 * Each resource operation in `applyChanges` supplies `data`, `delete: true`, or a `patch`.
 * The store applies a patch to the record at `baseRevision` (a string), then normalizes and stores
 * the result like any write. A `RecordWritePatch` targets outer fields and entries in declared nested
 * dictionaries, or items addressed by id (by name only with explicit `itemKey: "name"` on a kind
 * allowing it). The change feed uses `entryPatch` for dictionary entries and name-keyed items,
 * and `patch` for legacy forms (`RecordPatch`). A kind with `project` or
 * `prepareWrite` takes no patch.
 */
export type ResourceBatchOperation = {
    kind: ResourceKind;
    id: string;
    baseRevision: string | null;
    data?: unknown;
    delete?: boolean;
    patch?: unknown;
};

/**
 * A snapshot's checked rows for upstream export. `memoryEvents` are the structured memory events in
 * `seq` order, absent with none, and null when the memory tables could not be read.
 */
export type ValidatedSnapshot = {
    readonly rows: readonly { kind: string; id: string; revision: number; schemaVersion: number; text: string }[];
    readonly checkpointCount?: number;
    readonly memoryEvents?: readonly MemoryEventRow[] | null;
    /** Stored pages and threads, which the upstream export cannot carry. */
    readonly memoryCounts?: { readonly pages: number; readonly threads: number };
} & ChatSnapshotRows;

/**
 * `walkSnapshotFile` passes checked rows to the sink in order, starting with resources, chats, messages
 * and chat orders. It walks the checkpoint and memory rows only for their respective sinks. A reader
 * can request `checkpointCount` independently. A memory walk failure goes to `memoryFailed` if supplied
 * and otherwise propagates to the caller.
 */
export type SnapshotSink = ChatSnapshotSink & {
    resource(row: ValidatedSnapshot["rows"][number]): void;
    checkpoints?: CheckpointSnapshotSink;
    memory?: MemorySnapshotSink;
    memoryFailed?(error: unknown): void;
    stagedRebuilds?(count: number): void;
    checkpointCount?(count: number): void;
};

/** What `applyChanges` wrote: resource tokens in op order, chat group results, and every changed chat order. */
export type AppliedChanges = {
    results: { kind: string; id: string; revision: string | null }[];
    chats: ChatGroupResult[];
    chatOrders: ChatOrderResult[];
};

/**
 * Checkpoint access valid only inside one `applyChanges` transaction callback. `restoreMemory` makes
 * given record texts the chat's whole structured memory (`replace` of `createMemoryTables`).
 */
export type CheckpointTransaction = Pick<
    ReturnType<typeof createCheckpointTables>,
    "save" | "prune" | "setFloor" | "readPolicy" | "writePolicy"
> & { restoreMemory: ReturnType<typeof createMemoryTables>["replace"] };

export type ApplyChangesTransaction = {
    before?: (tx: CheckpointTransaction) => unknown;
    after?: (applied: AppliedChanges, tx: CheckpointTransaction) => unknown;
};

/**
 * The chat changes a write made, for the writer that asked (`applyChanges` with `changes: true`):
 * aligned with `AppliedChanges.chats`, each by-id group's change as stored, undefined for a group
 * without one. The feed's capped patch, delta, or rowDelta comes from the same change in
 * `server/src/data/chatStore.ts`; `budgetedEntries` drops payloads only from feed entries, leaving
 * these writer changes intact.
 */
export type WrittenChanges = { chats: (ChatWriteChange | undefined)[] };

/** `applyChanges`' options (see there). */
type ApplyChangesOptions = {
    epoch?: string;
    jobToken?: string;
    /** Job-only attempt control; provenance changes commit or roll back with the chat writes. */
    rerollAttempt?: RerollAttemptWrite;
    /** Written by an exchange itself, not by a person: it takes nothing back (`server/src/data/withdrawals.ts`). */
    automatic?: boolean;
    inTransaction?: ApplyChangesTransaction;
    /**
     * A checkpoint load: its `replace` restores a chat's fields as captured, so the projection's field
     * guard (`refusesHypaV3Data` in `chatStore.ts`) stands aside. Never set for a client's batch.
     */
    restoredFields?: boolean;
    /** Also build the write's own chat changes, for `committed`. */
    changes?: boolean;
    /**
     * `written` is passed only with `changes: true`. A method, so the hook of such a write can take
     * it as a required parameter.
     */
    committed?(applied: AppliedChanges, written?: WrittenChanges): readonly ChatStreaming[];
};

export type ResourceStore = ReturnType<typeof createResourceStore>;

type RebuildTables = ReturnType<typeof createMemoryTables>["rebuild"];

/**
 * The notice `onChatInvalidated` delivers once a write that trashed a chat, deleted it, replaced it whole, or
 * deleted its character committed: the chat's new source generation in that epoch. Captured at the
 * commit, so a later write never changes it.
 */
export type ChatInvalidation = { epoch: string; characterId: string; id: string; sourceGeneration: number };

/**
 * The notice `onMessagesChanged` delivers once a write that retracted or rewrote messages of a chat
 * committed (`ChatMessageChanges`), in the epoch of that commit.
 */
export type MessagesChanged = ChatMessageChanges & { epoch: string };

/** A `readRefs` chat entry; a missing chat has revision and data null. */
type ChatRead = ChatRecord | { characterId: string; id: string; revision: null; data: null };

/** What `readRefs` names besides records. */
type ReadRefsOptions = {
    chatWindows?: ResourceReadEntries["chatWindows"];
    chatSummaries?: ResourceReadEntries["chatSummaries"];
    chats?: readonly { characterId: string; id: string }[];
    chatRows?: ResourceReadEntries["chatRows"];
    chatCollections?: readonly string[];
    chatSummaryCollections?: readonly string[];
    /**
     * A tab's read: a structured chat answers with its `hypaV3Data` projection
     * (`overlayMemoryProjection`). Every other reader wants what is stored, because a job's scope, a
     * memory task, and a whole-chat baseline must equal a stored read.
     */
    memoryProjection?: boolean;
};

/** The entries a budgeted read serves or leaves out whole; `charges` are theirs, run only at the group's turn. */
type ReadGroup = { charges: (() => number)[]; served: boolean };

/** A patch op, checked before the transaction (`preparePatch`). */
type PreparedPatch = CheckedRecordWritePatch;

/**
 * A record's stored text cut into its top-level parts for `writePatch`'s fast path: the value read from
 * it and the text of each field (an object record) or of each item (an array record, by the item). Only
 * made when the text is exactly its parts joined as `JSON.stringify` joins them (`cutRecord`).
 */
type FieldPatchBase = {
    text: string;
    value: Record<string, unknown>;
    fields: Map<string, string>;
    /** Lazily cut declared dictionaries; values already live in `value`. */
    nested?: Map<string, Map<string, string>>;
};
type PatchBase = FieldPatchBase | { text: string; value: unknown[]; items: Map<unknown, string> };

/** Parts after a patch, and the dictionaries that retained entry-level serialization through normalization. */
type PatchedParts = { base: PatchBase; entryFields: Set<string> };

/** A batch op after the checks that need no stored row; a `patch` op is applied inside the transaction. */
type PreparedOperation =
    | { operation: ResourceBatchOperation; mode: "write"; text: string; trashTime?: unknown; versions?: unknown }
    | { operation: ResourceBatchOperation; mode: "delete" }
    | { operation: ResourceBatchOperation; mode: "patch"; patch: PreparedPatch; index: number };

type ChangeAccumulator = {
    /** Newest log row committed by this publication's transactions, never sampled at dispatch. */
    cursor?: number;
    cursors: Map<string, number>;
    resources: Map<string, ChangeSet["resources"][number]>;
    chats: Map<string, ChangeSet["chats"][number]>;
    chatOrders: Map<string, ChangeSet["chatOrders"][number]>;
    /** Generation locks per chat (`characterId\0id`); the last list given for a chat wins. */
    streaming: Map<string, ChatStreaming>;
};

/** Orders use their character id in both `characterId` and `id`; resources have no character id. */
type ChangeLogRow = { kind: string; characterId: string | null; id: string; revision: string | null };

type ChatChange = ChangeSet["chats"][number];

/**
 * One feed entry for a chat recorded twice in a publication, `earlier` then `later`: the later ref,
 * without a patch, delta, rowDelta, or row manifest (their base would be a revision no client was
 * told about), with only the summary knowledge the two prove together. The later `summary` stands; else the earlier
 * `summary`,
 * moved to the later revision, when the later entry says the summary is unchanged since the earlier
 * revision (`summaryBase`); two such unchanged entries in a row say unchanged since the earlier base.
 * Anything else (a gap, an entry that knows nothing, a deletion) knows nothing. A new entry: neither
 * input is changed.
 */
function coalescedChat(earlier: ChatChange, later: ChatChange): ChatChange {
    const { characterId, id, revision } = later;
    const entry: ChatChange = { characterId, id, revision };
    if (later.trashedAt !== undefined) entry.trashedAt = later.trashedAt;
    if (later.summary) {
        entry.summary = later.summary;
    } else if (revision !== null && later.summaryBase !== undefined && later.summaryBase === earlier.revision) {
        if (earlier.summary) {
            entry.summary = { ...earlier.summary, revision };
        } else if (earlier.summaryBase !== undefined) {
            entry.summaryBase = earlier.summaryBase;
        }
    }
    return entry;
}

/**
 * A synchronous transaction body. A body whose return type can be a promise does not type-check.
 * This is best-effort and the runtime check in `transaction` is the guarantee: a body returning
 * `any` passes, an async function typed `() => void` gets through, and an overloaded function
 * reference is judged by its last overload (wrap it in a zero-argument arrow).
 */
export type TransactionBody<F extends () => unknown> = F &
    (0 extends 1 & ReturnType<F>
        ? unknown
        : [Extract<ReturnType<F>, PromiseLike<unknown>>] extends [never]
          ? unknown
          : never);

export { isValidResourceId };

/**
 * The rows of `sql` over a snapshot file, one at a time with its number from 1, so no table is held in
 * memory. SQLite failing to prepare the statement or to read a row (a damaged page, an integer past the
 * safe range) is the refusal `unreadable`; a failure in the caller's loop body stays what it is. A
 * `signal` that aborts stops the walk at the next row with its reason.
 */
export function* snapshotRows(
    source: DatabaseSync,
    sql: string,
    unreadable: string,
    signal?: AbortSignal,
): Generator<[row: Record<string, unknown>, number: number], void, undefined> {
    let rows: Iterator<Record<string, unknown>>;
    try {
        rows = source.prepare(sql).iterate() as Iterator<Record<string, unknown>>;
    } catch {
        throw new ResourceValidationError(unreadable);
    }
    try {
        for (let number = 1; ; number += 1) {
            signal?.throwIfAborted();
            let next: IteratorResult<Record<string, unknown>>;
            try {
                next = rows.next();
            } catch {
                throw new ResourceValidationError(unreadable);
            }
            if (next.done) {
                return;
            }
            yield [next.value, number];
        }
    } finally {
        rows.return?.();
    }
}

/**
 * Checks an optional snapshot table group in `layouts` order, returning each table's matched column
 * list, or null when none exists. Every name must be an ordinary table with one of its exact layouts
 * and no hidden columns. A partial group, an invalid table, or an unreadable layout throws
 * `ResourceValidationError`; `group` names the group in each refusal.
 */
export function snapshotTableGroup(
    source: DatabaseSync,
    group: string,
    layouts: Readonly<Record<string, readonly (readonly string[])[]>>,
): Map<string, readonly string[]> | null {
    const tables = Object.entries(layouts);
    const matched = new Map<string, readonly string[]>();
    for (const [table, columns] of tables) {
        try {
            const objects = source
                .prepare("SELECT name, type, sql FROM sqlite_schema WHERE name = ? COLLATE NOCASE")
                .all(table) as { name: string; type: string; sql: string | null }[];
            if (objects.length === 0) {
                continue;
            }
            if (
                objects.length !== 1 ||
                objects[0].name !== table ||
                objects[0].type !== "table" ||
                !/^CREATE TABLE\b/i.test(objects[0].sql ?? "")
            ) {
                throw new ResourceValidationError(`${table}: not an ordinary ${group} table`);
            }
            const info = source.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string; hidden: number }[];
            const layout = columns.find(
                (expected) =>
                    info.length === expected.length &&
                    info.every((column, index) => column.name === expected[index] && column.hidden === 0),
            );
            if (!layout) {
                throw new ResourceValidationError(`${table}: invalid ${group} table columns`);
            }
            matched.set(table, layout);
        } catch (error) {
            if (error instanceof ResourceValidationError) {
                throw error;
            }
            throw new ResourceValidationError(`${table}: cannot read ${group} table layout`);
        }
    }
    if (matched.size !== 0 && matched.size !== tables.length) {
        throw new ResourceValidationError(`Incomplete ${group} tables in resource database`);
    }
    return matched.size === 0 ? null : matched;
}

type LegacyRewrite = { kind: ResourceKind; id: string; data: unknown };

// Each letter in either legacy key can be literal or a JSON Unicode escape.
// This is only a prefilter. Conversion still checks the exact keys on the parsed object.
const ttsFields = ["apiKey", "oaiTTSConfig"].map((key) => {
    const letters = [...key].map((letter) => String.raw`(?:${letter}|\\u00${letter.charCodeAt(0).toString(16)})`);
    return new RegExp(String.raw`"${letters.join("")}"\s*:`, "i");
});

/** Prefilter legacy rows in SQLite, including JSON-escaped field names. */
function characterTtsRewrites(source: DatabaseSync, kinds: ResourceKindRegistry): LegacyRewrite[] {
    if (
        ![RESOURCE_KIND.characters, RESOURCE_KIND.credentials, RESOURCE_KIND.llmSecrets].every((name) =>
            kinds.has(name),
        )
    )
        return [];
    const candidates = source
        .prepare(
            String.raw`SELECT id, data FROM resources WHERE kind = ? AND (instr(data, '"apiKey"') > 0 OR instr(data, '\u00') > 0) ORDER BY seq`,
        )
        .all(RESOURCE_KIND.characters) as { id: string; data: string }[];
    const rows = candidates.filter(({ data }) => ttsFields.every((field) => field.test(data)));
    if (rows.length === 0) return [];
    try {
        const singleton = (name: string): unknown => {
            const row = source
                .prepare("SELECT data FROM resources WHERE kind = ? AND id = ?")
                .get(name, SINGLETON_RESOURCE_ID) as { data: string } | undefined;
            return row ? JSON.parse(row.data) : undefined;
        };
        const converted = migrateCharacterTtsCredentials(
            rows.map((row) => ({ id: row.id, data: JSON.parse(row.data) })),
            singleton(RESOURCE_KIND.credentials),
            singleton(RESOURCE_KIND.llmSecrets),
        );
        const rewrites: LegacyRewrite[] = [];
        for (const name of [RESOURCE_KIND.credentials, RESOURCE_KIND.llmSecrets] as const) {
            if (converted[name] !== undefined)
                rewrites.push({ kind: kinds.get(name)!, id: SINGLETON_RESOURCE_ID, data: converted[name] });
        }
        for (const [id, data] of converted.characters) {
            rewrites.push({ kind: kinds.get(RESOURCE_KIND.characters)!, id, data });
        }
        return rewrites;
    } catch (error) {
        throw new ResourceValidationError(
            `Character TTS credentials: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}

/**
 * SupaMemory and HypaV2 shared one summary prompt, a field `memoryTranslateMedia` lost with them. A
 * text the user wrote there goes into a new HypaV3 preset, left unselected, before it is dropped.
 */
function supaMemoryPromptRewrites(source: DatabaseSync, kinds: ResourceKindRegistry): LegacyRewrite[] {
    const mediaKind = kinds.get(RESOURCE_KIND.memoryTranslateMedia);
    const presetKind = kinds.get(RESOURCE_KIND.hypaV3Presets);
    if (!mediaKind || !presetKind) return [];
    const id = SINGLETON_RESOURCE_ID;
    const select = "SELECT data FROM resources WHERE kind = ? AND id = ?";
    const media = source.prepare(`${select} AND instr(data, '"supaMemoryPrompt"') > 0`).get(mediaKind.name, id) as
        { data: string } | undefined;
    if (!media) return [];
    try {
        const { supaMemoryPrompt: prompt, ...rest } = JSON.parse(media.data) as Record<string, unknown>;
        if (typeof prompt !== "string" || prompt.trim() === "") return [];
        const stored = source.prepare(select).get(presetKind.name, id) as { data: string } | undefined;
        // An empty or missing list gets its default preset first, which then is the selected one.
        const { items, selectedId } = normalizeInput(presetKind, stored && JSON.parse(stored.data), id) as {
            items: HypaV3Preset[];
            selectedId: string;
        };
        const rewrites: LegacyRewrite[] = [{ kind: mediaKind, id, data: rest }];
        if (!items.some(({ settings }) => settings.summarizationPrompt === prompt)) {
            const preset = createHypaV3Preset("SupaMemory/HypaV2 prompt", {
                summarizationPrompt: prompt,
                budgetMode: "tokens",
            });
            rewrites.push({ kind: presetKind, id, data: { items: [...items, preset], selectedId } });
        }
        return rewrites;
    } catch (error) {
        throw new ResourceValidationError(
            `SupaMemory prompt: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}

/** Records whose legacy fields move elsewhere before normalization drops them. The two touch different kinds. */
function legacyRewrites(source: DatabaseSync, kinds: ResourceKindRegistry): LegacyRewrite[] {
    return [...characterTtsRewrites(source, kinds), ...supaMemoryPromptRewrites(source, kinds)];
}

let snapshotIndexes: ReadonlySet<string> | undefined;

/** SQLite stores normalized index SQL. Build the reference from trusted DDL only, once per worker. */
function snapshotIndexDefinitions(): ReadonlySet<string> {
    if (snapshotIndexes) return snapshotIndexes;
    const reference = new DatabaseSync(":memory:");
    try {
        reference.exec(CHAT_TABLES_SQL + CHAT_OPEN_SCHEMA_SQL + snapshotRunIndexesSql());
        const rows = reference.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL").all();
        snapshotIndexes = new Set(rows.map(({ sql }) => String(sql)));
        return snapshotIndexes;
    } finally {
        reference.close();
    }
}

/**
 * Integrity checking visits every table, even the ones omitted from a restore. Admit only ordinary
 * columns and the store's own expressions before that scan. Plain column indexes need no SQL match.
 */
function checkSnapshotExpressions(source: DatabaseSync): void {
    const indexes = snapshotIndexDefinitions();
    const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
    const definition = source.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?");
    const tables = source.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table'");
    for (const { name, sql } of tables.iterate()) {
        if (
            typeof name !== "string" ||
            typeof sql !== "string" ||
            !/^CREATE TABLE\b/i.test(sql) ||
            /\bCHECK\b/i.test(sql)
        ) {
            throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
        }
        const table = quote(name);
        if (
            source
                .prepare(`PRAGMA main.table_xinfo(${table})`)
                .all()
                .some(({ hidden }) => hidden !== 0)
        ) {
            throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
        }
        for (const index of source.prepare(`PRAGMA main.index_list(${table})`).iterate()) {
            if (typeof index.name !== "string") throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
            // SQLite reports an expression key with cid -2. A partial index also evaluates its predicate.
            if (
                index.partial === 0 &&
                !source
                    .prepare(`PRAGMA main.index_xinfo(${quote(index.name)})`)
                    .all()
                    .some(({ cid }) => cid === -2)
            )
                continue;
            const ddl = definition.get(index.name)?.sql;
            if (typeof ddl !== "string" || !indexes.has(ddl)) {
                throw new ResourceValidationError("Unsupported resource database index");
            }
        }
    }
}

/**
 * Opens a snapshot read-only and hands checked rows to `sink`. Before the resource walk, the legacy
 * migrations (`legacyRewrites`) parse rows with possible legacy field names as one
 * batch, including matches without legacy speech keys. The walk retains only this
 * pass's converted records.
 *
 * Checks the schema version, the layout (`resources` and `meta` are real tables with this store's columns,
 * and `meta` holds an epoch), the schema expressions, `integrity_check`, and every row (a registered kind at
 * its current schema version (rows of a `RETIRED_KINDS` kind are skipped), a valid id, singleton rules, unique kind and id, positive
 * safe-integer `seq` and revision, and data the kind's normalizer and `serialize` accept), and
 * the chat tables (`walkChatSnapshot`: chats of existing characters, messages of existing
 * chats, one exact order per character). The optional checkpoint tables must be all present or all
 * absent; their rows, references, content hashes, messages, fields, memory chunks, and policies are
 * checked without changing stored text (`walkCheckpointSnapshot`). So must the optional memory tables,
 * whose rows are checked with each record's text unchanged and its columns taken from it
 * (`walkMemorySnapshot`).
 * Throws `ResourceValidationError` for anything else; a failure of the sink's own stays what it is.
 */
export function walkSnapshotFile(
    file: string,
    kinds: ResourceKindRegistry,
    sink: SnapshotSink,
    signal?: AbortSignal,
): void {
    let source: DatabaseSync;
    try {
        source = new DatabaseSync(file, { readOnly: true });
    } catch {
        throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
    }
    try {
        let chatColumns: readonly string[];
        let memoryColumns: readonly string[] | null | undefined;
        try {
            chatColumns = assertSnapshotHeader(source, "source");
            // A best-effort reader can recover from memory layout failures during its own row walk.
            if (sink.memory && !sink.memoryFailed) memoryColumns = memoryStateLayout(source);
            checkSnapshotExpressions(source);
            const integrity = source.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
            if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
                throw new ResourceValidationError("The resource database is damaged");
            }
        } catch (error) {
            if (error instanceof ResourceValidationError) {
                throw error;
            }
            throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
        }
        const hasTable = (name: string) =>
            source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
        if (sink.stagedRebuilds && hasTable("memory_rebuilds")) {
            sink.stagedRebuilds(
                (source.prepare("SELECT COUNT(*) AS count FROM memory_rebuilds").get() as { count: number }).count,
            );
        }
        if (sink.checkpointCount && hasTable("chatCheckpoints")) {
            sink.checkpointCount(
                (source.prepare("SELECT COUNT(*) AS count FROM chatCheckpoints").get() as { count: number }).count,
            );
        }
        const rewrites = new Map(legacyRewrites(source, kinds).map((row) => [`${row.kind.name}\u0000${row.id}`, row]));
        const seen = new Set<string>();
        const characterIds = new Set<string>();
        for (const [row, number] of snapshotRows(
            source,
            "SELECT seq, kind, id, revision, schemaVersion, data FROM resources ORDER BY seq",
            NOT_A_RESOURCE_DATABASE,
            signal,
        )) {
            if (typeof row.kind === "string" && RETIRED_KINDS.has(row.kind)) {
                continue;
            }
            const where = `row ${number}`;
            const kind = typeof row.kind === "string" ? kinds.get(row.kind) : undefined;
            if (!kind) {
                throw new ResourceValidationError(`${where}: unknown kind`);
            }
            if (!isPositiveSafeInteger(row.seq) || !isPositiveSafeInteger(row.revision)) {
                throw new ResourceValidationError(`${where}: invalid seq or revision`);
            }
            if (row.schemaVersion !== kind.schemaVersion) {
                throw new ResourceValidationError(`${where}: unsupported schema version`);
            }
            if (!isValidResourceId(row.id) || (kind.singleton && row.id !== SINGLETON_RESOURCE_ID)) {
                throw new ResourceValidationError(`${where}: invalid id`);
            }
            const key = `${kind.name}\u0000${row.id}`;
            if (seen.has(key)) {
                throw new ResourceValidationError(`${where}: duplicate kind and id`);
            }
            seen.add(key);
            if (typeof row.data !== "string") {
                throw new ResourceValidationError(`${where}: data is not text`);
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(row.data);
            } catch {
                throw new ResourceValidationError(`${where}: data is not JSON`);
            }
            let text: string;
            try {
                text = serialize(normalizeInput(kind, rewrites.get(key)?.data ?? parsed, row.id)).text;
            } catch (error) {
                if (error instanceof ResourceValidationError) {
                    throw new ResourceValidationError(`${where}: ${error.message}`);
                }
                throw error;
            }
            if (kind.name === RESOURCE_KIND.characters) {
                characterIds.add(row.id);
            }
            sink.resource({
                kind: kind.name,
                id: row.id,
                revision: rewrites.has(key) ? nextRevision(row.revision, 1) : row.revision,
                schemaVersion: kind.schemaVersion,
                text,
            });
        }
        for (const [key, row] of rewrites) {
            if (seen.has(key)) continue;
            sink.resource({
                kind: row.kind.name,
                id: row.id,
                revision: 1,
                schemaVersion: row.kind.schemaVersion,
                text: serialize(normalizeInput(row.kind, row.data, row.id)).text,
            });
        }
        const chatIds = walkChatSnapshot(source, characterIds, chatColumns, sink, signal);
        if (sink.checkpoints) {
            walkCheckpointSnapshot(source, chatIds, sink.checkpoints, signal);
        }
        if (sink.memory) {
            try {
                walkMemorySnapshot(source, chatIds, sink.memory, signal, memoryColumns);
            } catch (error) {
                if (!sink.memoryFailed) {
                    throw error;
                }
                sink.memoryFailed(error);
            }
        }
    } finally {
        source.close();
    }
}

/**
 * Reads a snapshot for upstream export. `retainKind` filters the resource rows after validation.
 * The export counts checkpoints without reading their contents. It keeps memory events for projection
 * and counts pages and threads for the omission report. If the memory walk fails, the reader discards
 * those results and sets `memoryEvents` to null. Other validation errors still throw.
 */
export function readSnapshotFile(
    file: string,
    kinds: ResourceKindRegistry,
    retainKind: (kind: ResourceKind) => boolean,
): ValidatedSnapshot {
    const rows: ValidatedSnapshot["rows"][number][] = [];
    const chats: ValidatedSnapshot["chats"][number][] = [];
    const messages: ValidatedSnapshot["messages"][number][] = [];
    const chatOrders: ValidatedSnapshot["chatOrders"][number][] = [];
    const memoryEvents: MemoryEventRow[] = [];
    const memoryCounts = { pages: 0, threads: 0 };
    let memoryFailed = false;
    let checkpointCount = 0;
    walkSnapshotFile(file, kinds, {
        resource(row) {
            if (retainKind(kinds.get(row.kind)!)) rows.push(row);
        },
        chat: (row) => void chats.push(row),
        message: (row) => void messages.push(row),
        chatOrder: (row) => void chatOrders.push(row),
        checkpointCount: (count) => {
            checkpointCount = count;
        },
        memory: {
            state() {},
            record(kind, chatSeq, row) {
                if (kind === "events") {
                    // `data` is a row's last column (`writtenColumns`).
                    memoryEvents.push({ chatSeq, data: row[row.length - 1] as string });
                } else if (kind === "pages" || kind === "threads") {
                    memoryCounts[kind]++;
                }
            },
        },
        memoryFailed() {
            memoryFailed = true;
        },
    });
    return {
        rows,
        chats,
        messages,
        chatOrders,
        ...(checkpointCount > 0 ? { checkpointCount } : {}),
        ...(memoryFailed ? { memoryEvents: null } : memoryEvents.length > 0 ? { memoryEvents } : {}),
        ...(!memoryFailed && (memoryCounts.pages > 0 || memoryCounts.threads > 0) ? { memoryCounts } : {}),
    };
}

/**
 * The raw validated-row writer: checks the snapshot `source` (`walkSnapshotFile`) and writes its
 * checked rows into a new store at `output`, created exclusively, with the live schema. Chats and
 * checkpoints keep their source `seq`. Other rows take staged seqs in source order. Revisions carry
 * over. The legacy conversions (character TTS keys, the SupaMemory prompt) and interrupted reroll
 * recovery advance the affected resource and chat revisions by one. A conversion can also add missing
 * `credentials`, `llmSecrets` and `hypaV3Presets` singletons at revision 1. `replaceAll` materializes
 * the remaining defaults.
 * Memory rows keep the source's `chatSeq`, a record its `data` text, and a source without the memory
 * or checkpoint tables leaves them empty. `chatGroups`, `chatRestoreFloors`, and `chatMemoryWrites`
 * stay empty (receipts belong to an incarnation, floors to an epoch, and only jobs write memory-write
 * rows), and the source's `meta` rows and stamp are not copied. One transaction, with a rollback
 * journal in memory and no fsync: a crash loses only this file, and once closed it is one
 * self-contained file, without a sidecar.
 * `data/chatStore.ts` walkChatSnapshot compacts message positions to 0..n-1 while retaining fence
 * columns; its staging sink derives summaries from normalized metadata, ignoring source projections.
 * Checkpoint page text, manifests and memory record text keep their checked bytes; refs are rebuilt
 * from manifests (`data/checkpointStore.ts` createCheckpointStagingSink). Retired resource kinds are
 * skipped. Alongside the legacy rewrites described in `walkSnapshotFile`, validation tracks cross-row
 * ids, hashes and reference claims. Each checkpoint page is staged as read and unreferenced pages
 * are swept at the end.
 */
export function writeValidatedStore(
    source: string,
    output: string,
    kinds: ResourceKindRegistry,
    signal?: AbortSignal,
): void {
    closeSync(openSync(output, "wx"));
    const db = new DatabaseSync(output);
    try {
        db.exec("PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; PRAGMA foreign_keys = ON;");
        db.exec("BEGIN IMMEDIATE");
        db.exec(`
            ${STORE_TABLES_SQL}
            ${CHAT_TABLES_SQL}
            ${CHAT_OPEN_SCHEMA_SQL}
            ${CHECKPOINT_SCHEMA_SQL}
            PRAGMA user_version = ${SCHEMA_VERSION};
        `);
        db.prepare("INSERT INTO meta (key, value) VALUES ('epoch', ?)").run(randomUUID());
        const insertResource = db.prepare(
            "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES (?, ?, ?, ?, ?)",
        );
        walkSnapshotFile(
            source,
            kinds,
            {
                resource: (row) => void insertResource.run(row.kind, row.id, row.revision, row.schemaVersion, row.text),
                ...createChatStagingSink(db),
                checkpoints: createCheckpointStagingSink(db),
                memory: createMemoryStagingSink(db),
                stagedRebuilds(count) {
                    if (count > 0)
                        db.prepare("INSERT INTO meta (key, value) VALUES ('omittedStagedRebuilds', ?)").run(
                            String(count),
                        );
                },
            },
            signal,
        );
        db.exec("COMMIT");
    } finally {
        db.close();
    }
}

/** Disclosure carried by the validated staging file, never copied to the live store. */
export function omittedStagedRebuilds(file: string): number {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        const row = db.prepare("SELECT value FROM meta WHERE key = 'omittedStagedRebuilds'").get() as
            { value: string } | undefined;
        const count = Number(row?.value ?? 0);
        return Number.isSafeInteger(count) && count > 0 ? count : 0;
    } finally {
        db.close();
    }
}

/** Refuses a `stat` that is not the staged file `report` describes: a regular file, its size, mtime, and inode. */
export function assertStagedFileStat(stat: Stats | undefined, report: StagedFileReport): void {
    if (!stat?.isFile() || stat.size !== report.size || stat.mtimeMs !== report.mtimeMs || stat.ino !== report.ino) {
        throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
    }
}

/** Checks a staged file's own header, the schema version and the layout, on a short read-only connection. */
function assertStagedHeader(file: string) {
    let staged: DatabaseSync;
    try {
        staged = new DatabaseSync(file, { readOnly: true });
    } catch {
        throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
    }
    try {
        assertSnapshotHeader(staged, "staged");
    } catch (error) {
        if (error instanceof ResourceValidationError) {
            throw error;
        }
        throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
    } finally {
        staged.close();
    }
}

/**
 * What `meta.normalizationStamp` holds for code at `commit` with these kinds: the commit, the version,
 * and each kind's name and schema version, by name. JSON keeps every part unambiguous, whatever a
 * kind's name contains.
 */
export function normalizationStamp(
    commit: string,
    kinds: ResourceKindRegistry,
    version: number = NORMALIZATION_VERSION,
): string {
    const pairs = [...kinds.values()]
        .map((kind): [string, number] => [kind.name, kind.schemaVersion])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return JSON.stringify([commit, version, pairs]);
}

/**
 * Typed resource documents in one `node:sqlite` database. Every record carries an opaque revision
 * token `<epoch>:<seq>:<revision>`: the epoch is random per database (a restore replaces it), `seq`
 * is the record's incarnation (a deleted and recreated record gets a new one), and `revision` counts
 * writes. A `put` updating an existing record must name its current token or fails with `ResourceConflictError`.
 *
 * Every open runs `migrateLegacyRecords` before normalization, deletes retired kinds and creates
 * missing `materialize` singletons. A matching `normalizationStamp` skips the full record scan in
 * `normalizeStoredRecords`. Chats and messages have separate tables behind this interface.
 *
 * One server process owns the file. Transactions are synchronous. `backupTo` and `searchMessages`
 * are asynchronous. Resource puts and patches use the registered kind's normalizer. Internal
 * maintenance can write directly, as `pruneOwnedStorage` does when removing plugin storage.
 */
export function createResourceStore(options: {
    file: string;
    kinds: ResourceKindRegistry;
    guard?: MessageGuard;
    now?: () => number;
    /** Where committed changes are published (the live updates). */
    feed?: ChangeFeed;
    /** Most settled memory receipts per chat; pending and retryable runs are exempt (default 500). */
    maxRunReceipts?: number;
    /** The `patchBases` cache's budget in estimated units (default `PATCH_BASES_MAX_UNITS`; tests lower it). */
    patchBaseMaxUnits?: number;
    /** Retained change-log rows (default 20,000; tests lower it). */
    changeLogLimit?: number;
    /**
     * The build of the code behind `kinds`' normalizers. Without one, with no commit, or dirty, this
     * store has no stamp: every open runs the normalization pass, and the pass removes a stored stamp.
     */
    normalizationIdentity?: Pick<BuildInfo, "commit" | "dirty">;
    /** This connection's `PRAGMA synchronous` (default `full`; with `normal` a power failure can lose the last commits). */
    synchronous?: "full" | "normal";
    /**
     * Called inside the write transaction, before the first write of a `replace` chat op, of a `remove`
     * op naming two or more messages, of a permanent chat delete (`changeChatTrash("delete")`), and of
     * each chat of a character's delete (`applyChanges` and `delete`), with that chat's ids. It must not
     * write this store, and must not throw except for a failure of this store's own connection, which
     * then fails the write as any of the write's own reads would.
     */
    beforeChatLoss?: (characterId: string, chatId: string) => void;
    /**
     * Tests: called once with a reader of a record's stored JSON text, as the database holds it (an
     * in-memory store has no file another connection could read).
     */
    inspectStoredText?: (read: (kind: ResourceKind, id: string) => string | undefined) => void;
}) {
    const { kinds, guard, feed, normalizationIdentity: identity, now = () => Date.now() } = options;
    const patchBaseMaxUnits = options.patchBaseMaxUnits ?? PATCH_BASES_MAX_UNITS;
    const changeLogLimit = options.changeLogLimit ?? 20_000;
    if (!Number.isSafeInteger(changeLogLimit) || changeLogLimit < 0) {
        throw new Error("Invalid change log limit");
    }
    /** This store's normalization stamp, or null when no identity vouches for its code. */
    const ownStamp = identity?.commit && !identity.dirty ? normalizationStamp(identity.commit, kinds) : null;
    if (options.file !== ":memory:") {
        mkdirSync(path.dirname(options.file), { recursive: true });
    }
    const db = new DatabaseSync(options.file);
    let epoch: string;
    try {
        epoch = initialize(db, options.file, options.synchronous ?? "full");
    } catch (error) {
        db.close();
        throw error;
    }

    db.exec("CREATE TABLE IF NOT EXISTS pendingPluginStorageDeletion (name TEXT PRIMARY KEY)");
    let hasPendingPluginDeletions = false;
    hasPendingPluginDeletions = Boolean(db.prepare("SELECT 1 FROM pendingPluginStorageDeletion LIMIT 1").get());

    const selectOne = db.prepare("SELECT seq, revision, data FROM resources WHERE kind = ? AND id = ?");
    const selectKind = db.prepare("SELECT id, seq, revision, data FROM resources WHERE kind = ? ORDER BY seq");
    const selectRevisions = db.prepare("SELECT kind, id, seq, revision FROM resources ORDER BY seq");
    const selectKindRevisions = db.prepare("SELECT id, seq, revision FROM resources WHERE kind = ? ORDER BY seq");
    const selectRevision = db.prepare("SELECT seq, revision FROM resources WHERE kind = ? AND id = ?");
    // A literal key or any escaped character of that ASCII key. Leave the type and path
    // checks to SQLite for candidates, including older rows with escaped field names.
    const possibleTrashTime = String.raw`(instr(data, '"trashTime"') OR instr(data, '\u00'))`;
    const selectCharacterTrash = db.prepare(
        "SELECT id, seq, revision, json_extract(data, '$.trashTime') AS trashTime FROM resources WHERE kind = ? " +
            `AND ${possibleTrashTime} ` +
            "AND json_type(data, '$.trashTime') IN ('integer', 'real')",
    );
    // Preserve the distinction between no row and an active row. JSON booleans
    // extract as 0/1 too, so check the type before returning a numeric mark.
    const selectCharacterMark = db.prepare(
        `SELECT CASE WHEN ${possibleTrashTime} AND json_type(data, '$.trashTime') IN ('integer', 'real')
            THEN CAST(json_extract(data, '$.trashTime') AS REAL) END AS mark
            FROM resources WHERE kind = ? AND id = ?`,
    );
    // The stored version list, null when the record has none. Records are large: look for the key first.
    const selectCharacterVersionList = db.prepare(
        String.raw`SELECT CASE WHEN instr(data, '"versions"') OR instr(data, '\u00') THEN data -> '$.versions' END AS versions
            FROM resources WHERE kind = ? AND id = ?`,
    );
    // A character's name and eligibility fields for message search, without parsing the record in JavaScript.
    const selectSearchCharacter = db.prepare(
        "SELECT json_extract(data, '$.name') AS name, json_extract(data, '$.trashTime') AS trashTime, " +
            "json_extract(data, '$.type') AS type, octet_length(data) AS bytes FROM resources WHERE kind = ? AND id = ?",
    );
    // The characters with a name, in storage order, without parsing the records in JavaScript.
    const selectCharactersNamed = db.prepare(
        "SELECT id, json_extract(data, '$.type') AS type FROM resources WHERE kind = ? " +
            "AND json_type(data, '$.name') = 'text' AND json_extract(data, '$.name') = ? ORDER BY seq",
    );
    const selectSearchVersions = db.prepare(
        "SELECT CASE json_type(data, '$.versions') WHEN 'array' THEN json_extract(data, '$.versions') END AS versions, " +
            "octet_length(data) AS bytes FROM resources WHERE kind = ? AND id = ?",
    );
    const selectSearchVersionName = db.prepare(
        "SELECT seq, revision, json_extract(data, '$.characterId') AS characterId, " +
            "data -> '$.card.name' AS name, " +
            "octet_length(data) AS bytes FROM resources WHERE kind = ? AND id = ? AND json_type(data, '$.card') = 'object'",
    );
    const selectRecordBytes = db.prepare("SELECT octet_length(data) AS bytes FROM resources WHERE kind = ? AND id = ?");
    const insert = db.prepare(
        "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES (?, ?, 1, ?, ?) " +
            "ON CONFLICT (kind, id) DO NOTHING",
    );
    const update = db.prepare(
        "UPDATE resources SET revision = revision + 1, schemaVersion = ?, data = ? " +
            "WHERE kind = ? AND id = ? AND seq = ? AND revision = ?",
    );
    const remove = db.prepare("DELETE FROM resources WHERE kind = ? AND id = ? AND seq = ? AND revision = ?");
    // A character's version snapshots by the owner each record stores, whether or not the character
    // lists them, without parsing the cards in JavaScript.
    const selectCharacterVersionIds = db.prepare(
        // A valid id has no controls. Besides JSON.stringify's spelling, allow Unicode
        // escapes and escaped slashes, then verify the actual owner at its path.
        String.raw`SELECT id FROM resources WHERE kind = ? AND (instr(data, ?) OR instr(data, '\u') OR instr(data, '\/'))
            AND json_extract(data, '$.characterId') = ? ORDER BY seq`,
    );
    const selectCharacterVersionOwner = db.prepare(
        "SELECT json_extract(data, '$.characterId') AS characterId FROM resources WHERE kind = ? AND id = ?",
    );
    const removeCharacterVersion = db.prepare("DELETE FROM resources WHERE kind = ? AND id = ?");
    const setEpoch = db.prepare("UPDATE meta SET value = ? WHERE key = 'epoch'");
    const selectStagedAttached = db.prepare("SELECT 1 FROM pragma_database_list WHERE name = 'staged'");
    const rewrite = db.prepare("UPDATE resources SET revision = ?, schemaVersion = ?, data = ? WHERE seq = ?");
    const selectKindForPass = db.prepare(
        "SELECT id, seq, revision, schemaVersion, data FROM resources WHERE kind = ? ORDER BY seq",
    );
    const deleteKind = db.prepare("DELETE FROM resources WHERE kind = ?");
    const selectKindExists = db.prepare("SELECT 1 FROM resources WHERE kind = ? LIMIT 1");
    const selectStamp = db.prepare("SELECT value FROM meta WHERE key = 'normalizationStamp'");
    const upsertStamp = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('normalizationStamp', ?)");
    const deleteStamp = db.prepare("DELETE FROM meta WHERE key = 'normalizationStamp'");
    options.inspectStoredText?.((kind, id) => {
        assertKind(kind);
        return (selectOne.get(kind.name, id) as { data: string } | undefined)?.data;
    });

    /** Deletes the retired kinds' records, inside the caller's transaction. Returns how many. */
    function deleteRetiredKinds(): number {
        let written = 0;
        for (const name of RETIRED_KINDS) {
            written += Number(deleteKind.run(name).changes);
        }
        return written;
    }

    /**
     * Creates every `materialize` singleton whose kind has no record, inside the caller's transaction.
     * Returns how many.
     */
    function materializeSingletons(): number {
        let written = 0;
        for (const kind of kinds.values()) {
            if (kind.materialize && selectKindExists.get(kind.name) === undefined) {
                const { text } = serialize(normalizeInput(kind, undefined, SINGLETON_RESOURCE_ID));
                insert.run(kind.name, SINGLETON_RESOURCE_ID, kind.schemaVersion, text);
                written += 1;
            }
        }
        return written;
    }

    /**
     * Gives the restored settings back each limit that was in force (`REPLACED_LIMITS`) and is longer, inside
     * the caller's transaction: by a shorter one, the next cleanup would delete what the user chose to keep.
     * SQLite compares them, so the commit still parses no record. The restored revision stays: the new
     * epoch already voids every token.
     */
    function keepLongerLimits(): void {
        for (const { kind, field, zeroIsNone } of DELETION_LIMITS) {
            const value = (row: string) => `json_extract(${row}.data, '$.${field}')`;
            const length = (row: string) => (zeroIsNone ? `ifnull(nullif(${value(row)}, 0), 9e999)` : value(row));
            db.prepare(
                `UPDATE main.resources AS restored SET data = json_set(restored.data, '$.${field}', ${value("replaced")})
                FROM ${REPLACED_LIMITS} AS replaced
                WHERE restored.kind = ? AND replaced.kind = restored.kind AND ${length("replaced")} > ${length("restored")}`,
            ).run(kind);
        }
    }

    /**
     * Records this store's stamp, inside the caller's transaction, so a rollback leaves the old one. A
     * store without a stamp removes the stored one: the records were last written by code no identity
     * names, and a later clean run of the commit in that stamp must not skip them.
     */
    function writeNormalizationStamp(): void {
        if (ownStamp === null) {
            deleteStamp.run();
        } else {
            upsertStamp.run(ownStamp);
        }
    }

    /**
     * Normalizes every stored record of every registered kind again, inside the caller's
     * transaction, and rewrites it, with its revision counter advanced, when the normalized text or
     * the stored schema version differs (a record stored before its kind gained a default, a
     * migration, or a new version). A record of a newer schema version than its kind, or one its
     * normalizer rejects, stops the scan. Returns the number of records written.
     */
    function normalizeRecords(): number {
        let written = 0;
        for (const kind of kinds.values()) {
            const rows = selectKindForPass.all(kind.name) as {
                id: string;
                seq: number;
                revision: number;
                schemaVersion: number;
                data: string;
            }[];
            for (const row of rows) {
                let text: string;
                try {
                    if (row.schemaVersion > kind.schemaVersion) {
                        // Written by a newer server; rewriting it here would downgrade it silently.
                        throw new Error(`schema version ${row.schemaVersion} is newer than ${kind.schemaVersion}`);
                    }
                    text = serialize(normalizeInput(kind, JSON.parse(row.data), row.id)).text;
                } catch (error) {
                    const reason = error instanceof Error ? error.message : String(error);
                    throw new Error(`Stored ${kind.name} record ${row.id} fails its normalizer: ${reason}`, {
                        cause: error,
                    });
                }
                if (text !== row.data || row.schemaVersion !== kind.schemaVersion) {
                    rewrite.run(nextRevision(row.revision, 1), kind.schemaVersion, text, row.seq);
                    written += 1;
                }
            }
        }
        return written;
    }

    /** Moves legacy fields before normalization, including when the stored stamp already matches. */
    function migrateLegacyRecords(): number {
        const rewrites = legacyRewrites(db, kinds);
        for (const { kind, id, data } of rewrites) {
            const row = db
                .prepare("SELECT seq, revision, schemaVersion FROM resources WHERE kind = ? AND id = ?")
                .get(kind.name, id) as { seq: number; revision: number; schemaVersion: number } | undefined;
            if (row && row.schemaVersion > kind.schemaVersion) {
                throw new Error(
                    `Stored ${kind.name} record ${id} fails its normalizer: schema version ${row.schemaVersion} is newer than ${kind.schemaVersion}`,
                );
            }
            const { text } = serialize(normalizeInput(kind, data, id));
            if (row) rewrite.run(nextRevision(row.revision, 1), kind.schemaVersion, text, row.seq);
            else insert.run(kind.name, id, kind.schemaVersion, text);
        }
        return rewrites.length;
    }

    /**
     * The normalization pass, inside the caller's transaction: the retired kinds are deleted, every
     * stored record is normalized again (`normalizeRecords`), every missing `materialize` singleton
     * is created, and the stamp is written. Reads never normalize, so this is how a new default
     * reaches stored data, once, before any client reads it. Returns the number of records written;
     * the stamp is not one.
     */
    function normalizeStoredRecords(): number {
        const written = deleteRetiredKinds() + normalizeRecords() + materializeSingletons();
        writeNormalizationStamp();
        return written;
    }

    let closed = false;
    const readDurableWrites = db.prepare("SELECT value FROM meta WHERE key = 'durableWriteCount'");
    const addDurableWrites = db.prepare(
        "INSERT INTO meta (key, value) VALUES ('durableWriteCount', CAST(? AS TEXT)) " +
            "ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT)",
    );
    /** Committed writes since this process opened; deliberately independent of the durable counter. */
    let writeCount = 0;
    try {
        db.exec("BEGIN IMMEDIATE");
        const hadRecords = db.prepare("SELECT 1 FROM resources LIMIT 1").get() !== undefined;
        const stored = selectStamp.get() as { value: string } | undefined;
        writeCount = migrateLegacyRecords();
        writeCount +=
            ownStamp !== null && stored?.value === ownStamp
                ? deleteRetiredKinds() + materializeSingletons()
                : normalizeStoredRecords();
        if (hadRecords && writeCount > 0) addDurableWrites.run(writeCount);
        db.exec("COMMIT");
        openChatSchema(db, SCHEMA_VERSION);
        // Reconnect history is created on every open, outside the snapshot layout and restore copy.
        // Open-time normalization deliberately bypasses it; a changed digest forces a full listing.
        db.exec(`CREATE TABLE IF NOT EXISTS changes (
            cursor INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            characterId TEXT,
            id TEXT NOT NULL,
            revision TEXT
        ) STRICT`);
    } catch (error) {
        if (db.isTransaction) {
            db.exec("ROLLBACK");
        }
        db.close();
        throw error;
    }
    const selectChatMemoryMode = db.prepare(
        "SELECT json_extract(meta, '$.memoryMode') AS memoryMode FROM chats JOIN chatMetadata ON chatSeq = seq WHERE characterId = ? AND id = ?",
    );
    const insertChange = db.prepare("INSERT INTO changes (kind, characterId, id, revision) VALUES (?, ?, ?, ?)");
    // AUTOINCREMENT inserts and their sequence allocations roll back together; deletes remove only a prefix or all rows.
    // Retained cursors stay contiguous, so the newest cursor minus the limit is the retention cutoff.
    const pruneChanges = db.prepare("DELETE FROM changes WHERE cursor <= ?");
    const selectCursor = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'changes'");
    const selectChangeFloor = db.prepare("SELECT MIN(cursor) AS oldest FROM changes");
    const selectChanges = db.prepare(
        "SELECT cursor, kind, characterId, id, revision FROM changes WHERE cursor > ? AND cursor <= ? ORDER BY cursor",
    );

    const replayPayloads = new Map<number, { text: string; bytes: number }>();
    let replayBytes = 0;
    const replayKey = (kind: string, characterId: string | null, id: string) => JSON.stringify([kind, characterId, id]);
    function retainPayload(cursor: number | undefined, entry: unknown) {
        if (cursor === undefined) return;
        const text = JSON.stringify(entry);
        const bytes = Buffer.byteLength(text);
        if (bytes > MAX_FEED_PUBLICATION_PATCH_BYTES) return;
        const previous = replayPayloads.get(cursor);
        if (previous) replayBytes -= previous.bytes;
        replayPayloads.delete(cursor);
        replayPayloads.set(cursor, { text, bytes });
        replayBytes += bytes;
        while (replayPayloads.size > 4096 || replayBytes > 2 * 1024 * 1024) {
            const oldest = replayPayloads.keys().next().value!;
            replayBytes -= replayPayloads.get(oldest)!.bytes;
            replayPayloads.delete(oldest);
        }
    }

    function cursor(): number {
        assertOpen();
        return (selectCursor.get() as { seq: number } | undefined)?.seq ?? 0;
    }
    /** Set while `transaction` runs; the first conflict inside it makes the whole unit roll back. */
    let transactionState: { conflict: ResourceConflictError | null; writes: number } | null = null;
    /**
     * Follows the asynchronous work a transaction body starts. Once the body returns, that work can
     * no longer write, so a body that awaited cannot autocommit writes after the rollback.
     */
    const transactionScope = new AsyncLocalStorage<{ ended: boolean }>();
    // Public writes, including async continuations, cannot escape a checkpoint callback's writer.
    const checkpointCallbackScope = new AsyncLocalStorage<boolean>();

    const token = (seq: number, revision: number) => `${epoch}:${seq}:${revision}`;

    /**
     * Source generations: per chat (`characterId\0id`), an in-memory value that changes once in the
     * commit of every write that trashes the chat, deletes it, replaces it whole, or deletes its character, and
     * in no other write. Values come from one counter and are never issued twice while the store is
     * open, so an entry stays after its chat is deleted (a recreated chat under the same ids must
     * not read an earlier value again); `replaceAll` clears the map and moves `baseSourceGeneration`,
     * the value of a chat without an entry, past every value issued before.
     */
    const sourceGenerations = new Map<string, number>();
    let lastSourceGeneration = 0;
    let baseSourceGeneration = 0;
    /**
     * The chats the open SQL transaction invalidates, advanced at its COMMIT and
     * dropped at its rollback. Null outside a transaction; transactions never nest (a write inside
     * `transaction` or `atomically` joins the open one).
     */
    let transactionInvalidations: Map<string, { characterId: string; id: string; sourceReplaced: boolean }> | null =
        null;
    /** One final ref per key in the open transaction, independent of the attached feed. */
    let transactionChanges: Map<string, ChangeLogRow> | null = null;
    const invalidationListeners = new Set<(notice: ChatInvalidation) => void>();
    /** Notices of committed writes not delivered yet, oldest first. */
    const pendingInvalidations: ChatInvalidation[] = [];
    /** What the open SQL transaction did to messages, kept and dropped as `transactionInvalidations` are. */
    let transactionMessageChanges: ChatMessageChanges[] | null = null;
    const messageChangeListeners = new Set<(notice: MessagesChanged) => void>();
    /** Notices of committed writes not delivered yet, oldest first. */
    const pendingMessageChanges: MessagesChanged[] = [];
    /** What the open SQL transaction takes back from requests, kept and dropped as `transactionInvalidations` are. */
    let transactionWithdrawals: Withdrawal[] | null = null;
    const withdrawalListeners = new Set<(withdrawal: Withdrawal) => void>();
    const pendingWithdrawals: Withdrawal[] = [];
    let withdrawalCount = 0;
    let deliveringInvalidations = false;
    /**
     * Publishing scopes still running, their feed publication included (a feed listener's
     * own write opens another): notices wait until every one has published.
     */
    let publishingDepth = 0;

    function readChatOrMissing(
        characterId: string,
        id: string,
        messageTexts?: Map<string, string>,
        metadata?: ChatRecord | null,
    ): ChatRead {
        return (
            chatTables.readChat(characterId, id, messageTexts, metadata) ?? {
                characterId,
                id,
                revision: null,
                data: null,
            }
        );
    }

    function sourceGenerationOf(characterId: string, id: string): number {
        return sourceGenerations.get(`${characterId}\u0000${id}`) ?? baseSourceGeneration;
    }

    function recordInvalidation(characterId: string, id: string, sourceReplaced = true) {
        const key = `${characterId}\u0000${id}`;
        transactionInvalidations?.set(key, {
            characterId,
            id,
            sourceReplaced: sourceReplaced || transactionInvalidations.get(key)?.sourceReplaced === true,
        });
    }

    function beginTransaction() {
        db.exec("BEGIN IMMEDIATE");
        chatTables.beginTransaction();
        transactionInvalidations = new Map();
        transactionChanges = new Map();
        transactionMessageChanges = [];
        transactionWithdrawals = [];
    }

    /** Notes what the open transaction takes back, null for nothing. */
    function noteWithdrawal(withdrawal: Withdrawal | null) {
        if (withdrawal) transactionWithdrawals?.push(withdrawal);
    }

    /** A whole write of a stored record, to be judged before it runs, while the stored value can still be read. */
    const wholeChange = (kind: ResourceKind, id: string, after: () => unknown): RecordChange => ({
        type: "whole",
        before: () => readOne(kind, id)?.data,
        after,
    });

    /**
     * Commits the open transaction and, in the same synchronous step, advances the source
     * generation of every chat it invalidated and the withdrawal count, and queues their notices and its
     * message changes (`deliverInvalidations`). A rebuild outlives this process and its generations, so a source
     * replacement also marks the run in the transaction itself. Final refs and retention pruning commit with the
     * write; only after COMMIT succeeds may the publication carry their newest cursor.
     */
    let reconcilePluginDeletions: (() => number) | undefined;
    function commitTransaction() {
        reconcilePluginDeletions?.();
        for (const { characterId, id, sourceReplaced } of transactionInvalidations?.values() ?? []) {
            if (sourceReplaced) memoryTables.rebuild.noteSourceReplaced(characterId, id);
        }
        let newestCursor: number | undefined;
        const committedCursors = new Map<string, number>();
        for (const { kind, characterId, id, revision } of transactionChanges?.values() ?? []) {
            newestCursor = Number(insertChange.run(kind, characterId, id, revision).lastInsertRowid);
            committedCursors.set(replayKey(kind, characterId, id), newestCursor);
        }
        if (newestCursor !== undefined) pruneChanges.run(newestCursor - changeLogLimit);
        db.exec("COMMIT");
        chatTables.commitTransaction();
        if (newestCursor !== undefined && publishingScope) {
            publishingScope.changes.cursor = Math.max(publishingScope.changes.cursor ?? 0, newestCursor);
            for (const [key, value] of committedCursors) publishingScope.changes.cursors.set(key, value);
        }
        transactionChanges = null;
        const invalidated = transactionInvalidations;
        const messageChanges = transactionMessageChanges;
        const withdrawals = transactionWithdrawals ?? [];
        transactionInvalidations = null;
        transactionMessageChanges = null;
        transactionWithdrawals = null;
        withdrawalCount += withdrawals.length;
        pendingWithdrawals.push(...withdrawals);
        for (const [key, { characterId, id }] of invalidated ?? []) {
            lastSourceGeneration += 1;
            sourceGenerations.set(key, lastSourceGeneration);
            pendingInvalidations.push({ epoch, characterId, id, sourceGeneration: lastSourceGeneration });
        }
        for (const changes of messageChanges ?? []) {
            pendingMessageChanges.push({ ...changes, epoch });
        }
    }

    /** Rolls back the open transaction, if any, dropping its refs, invalidations, message changes and withdrawals. */
    function rollbackTransaction() {
        chatTables.rollbackTransaction();
        transactionChanges = null;
        transactionInvalidations = null;
        transactionMessageChanges = null;
        transactionWithdrawals = null;
        if (db.isTransaction) {
            db.exec("ROLLBACK");
        }
        hasPendingPluginDeletions = Boolean(db.prepare("SELECT 1 FROM pendingPluginStorageDeletion LIMIT 1").get());
    }

    /** Hands `notice` to `listeners`: one that throws is logged and takes nothing from the others. */
    function notifyListeners<T>(listeners: ReadonlySet<(notice: T) => void>, notice: T, label: string) {
        for (const listener of [...listeners]) {
            try {
                listener(notice);
            } catch (error) {
                console.error(label, error);
            }
        }
    }

    /**
     * Delivers the queued notices of each kind in commit order, once no publishing scope is running. A
     * listener's own write queues its notices behind the ones being delivered (no nested delivery); a
     * listener that throws is logged and never fails the write that committed. A listener can see a
     * state newer than its notice (a later write ran before it), so consumers compare the notice's
     * generation with what they hold.
     */
    function deliverInvalidations() {
        if (deliveringInvalidations || publishingDepth > 0) {
            return;
        }
        deliveringInvalidations = true;
        try {
            while (pendingWithdrawals.length + pendingInvalidations.length + pendingMessageChanges.length > 0) {
                const withdrawal = pendingWithdrawals.shift();
                const invalidation = withdrawal ? undefined : pendingInvalidations.shift();
                if (withdrawal) {
                    notifyListeners(withdrawalListeners, withdrawal, "[Withdrawal]");
                } else if (invalidation) {
                    notifyListeners(invalidationListeners, invalidation, "[ChatInvalidation]");
                } else {
                    notifyListeners(messageChangeListeners, pendingMessageChanges.shift()!, "[MessagesChanged]");
                }
            }
        } finally {
            deliveringInvalidations = false;
        }
    }

    /**
     * The current write's refs and the independently committed nested writes it must preserve if it
     * throws. Writes inside an open transaction share its scope. Null outside a write.
     */
    let publishingScope: { changes: ChangeAccumulator; committed: ChangeAccumulator[] } | null = null;

    function changeAccumulator(): ChangeAccumulator {
        return {
            resources: new Map(),
            chats: new Map(),
            chatOrders: new Map(),
            streaming: new Map(),
            cursors: new Map(),
        };
    }

    /**
     * Coalesces refs in write order (`coalescedChat` for a chat recorded again); a second write loses
     * the patch of an unannounced base. Never changes an entry of either accumulator in place: a
     * committed nested accumulator is merged again when its enclosing write fails.
     */
    function mergeChanges(target: ChangeAccumulator, source: ChangeAccumulator) {
        for (const [key, value] of source.cursors) target.cursors.set(key, value);
        if (source.cursor !== undefined) target.cursor = Math.max(target.cursor ?? 0, source.cursor);
        for (const [key, entry] of source.resources) {
            const { kind, id, revision } = entry;
            target.resources.set(key, target.resources.has(key) ? { kind, id, revision } : entry);
        }
        for (const [key, entry] of source.chats) {
            const earlier = target.chats.get(key);
            target.chats.set(key, earlier ? coalescedChat(earlier, entry) : entry);
        }
        for (const [key, entry] of source.chatOrders) {
            target.chatOrders.set(key, entry);
        }
        for (const [key, entry] of source.streaming) {
            target.streaming.set(key, entry);
        }
    }

    /**
     * A publication's record and chat entries in wire order, with their optional payloads within
     * `MAX_FEED_PUBLICATION_PATCH_BYTES` together. Called once per publication, on the outermost
     * write's final accumulator, so nested scopes have merged and coalescing has dropped repeated keys'
     * patches, deltas, rowDeltas, and row manifests. Payloads are taken in wire order: resources (`patch`,
     * then `entryPatch`), then chats. Within a chat entry: `patch`, `delta`, `rowDelta`, `rows`, `summary`,
     * then `summaryBase`. A payload stays while the running sum including it fits; one that does not fit
     * is left out of a copy of its entry in the same place (a later, smaller payload may still fit), so a
     * dropped `summary` leaves the entry with neither summary field. Every candidate payload is measured,
     * rejected ones included, so the measuring work is proportional to the payloads the write built (each
     * body or row manifest already within `MAX_FEED_PATCH_BYTES` when built), not to the frame. Refs are
     * never dropped.
     */
    function budgetedEntries(changes: ChangeAccumulator): Pick<ChangeSet, "resources" | "chats"> {
        let spent = 0;
        const withinBudget = <T extends object>(entry: T, payloads: readonly (keyof T)[]): T => {
            let kept: T | undefined;
            for (const payload of payloads) {
                const value = entry[payload];
                if (value === undefined) {
                    continue;
                }
                const size = Buffer.byteLength(JSON.stringify(value));
                if (spent + size <= MAX_FEED_PUBLICATION_PATCH_BYTES) {
                    spent += size;
                    continue;
                }
                kept ??= { ...entry };
                delete kept[payload];
            }
            return kept ?? entry;
        };
        return {
            resources: [...changes.resources.values()].map((entry) => withinBudget(entry, ["patch", "entryPatch"])),
            chats: [...changes.chats.values()].map((entry) =>
                withinBudget(entry, ["patch", "delta", "rowDelta", "rows", "summary", "summaryBase"]),
            ),
        };
    }

    /**
     * A patch op whose changes the feed may carry. New forms use only `entryPatch`, so older tabs
     * read the record whole. A record already written in this scope loses either payload: its base
     * would be a revision no client was told about.
     */
    function recordResource(kind: string, id: string, revision: string | null, patch?: RecordPatch) {
        transactionChanges?.set(JSON.stringify([kind, null, id]), { kind, characterId: null, id, revision });
        const changes = publishingScope?.changes;
        const key = `${kind}\u0000${id}`;
        changes?.resources.set(
            key,
            patch && !changes.resources.has(key)
                ? {
                      kind,
                      id,
                      revision,
                      ...(Object.hasOwn(patch, "nested") || Object.hasOwn(patch, "itemKey")
                          ? { entryPatch: patch }
                          : { patch }),
                  }
                : { kind, id, revision },
        );
    }

    /** Records the revision for replay and coalesces the live entry with any earlier one in this publication. */
    function recordChat(entry: LiveChatChange) {
        const { characterId, id, revision } = entry;
        transactionChanges?.set(JSON.stringify(["chats", characterId, id]), {
            kind: "chats",
            characterId,
            id,
            revision,
        });
        const changes = publishingScope?.changes;
        const key = `${characterId}\u0000${id}`;
        const earlier = changes?.chats.get(key);
        changes?.chats.set(key, earlier ? coalescedChat(earlier, entry) : entry);
    }

    function recordStreaming(entry: ChatStreaming) {
        publishingScope?.changes.streaming.set(`${entry.characterId}\u0000${entry.id}`, entry);
    }

    function recordOrder(characterId: string, revision: string | null) {
        transactionChanges?.set(JSON.stringify(["chatOrders", characterId]), {
            kind: "chatOrders",
            characterId,
            id: characterId,
            revision,
        });
        publishingScope?.changes.chatOrders.set(characterId, { characterId, revision });
    }

    /** A character's chats and order deleted with it, recorded as deletions and invalidations. */
    function recordCharacterCascade(characterId: string, removed: { chatIds: string[]; order: boolean }) {
        for (const chatId of removed.chatIds) {
            recordChat({ characterId, id: chatId, revision: null });
            recordInvalidation(characterId, chatId);
        }
        if (removed.order) {
            recordOrder(characterId, null);
        }
    }

    /**
     * Deletes the version snapshots of a deleted character in the caller's transaction and records
     * each as a deletion. A snapshot belongs to the `characterId` it stores, so one the character's
     * `versions` did not list goes too. Part of the character's delete: it counts no write of its own.
     */
    function deleteCharacterVersions(characterId: string) {
        if (!kinds.has(RESOURCE_KIND.characterVersions)) {
            return;
        }
        const rows = selectCharacterVersionIds.all(
            RESOURCE_KIND.characterVersions,
            JSON.stringify(characterId),
            characterId,
        ) as { id: string }[];
        for (const { id } of rows) {
            removeCharacterVersion.run(RESOURCE_KIND.characterVersions, id);
            recordResource(RESOURCE_KIND.characterVersions, id, null);
        }
    }

    /**
     * Runs a write and publishes its refs only after commit, with `transactionState` cleared. Writes
     * inside an open transaction share its scope. An independently committed write nested in input
     * evaluation merges into the enclosing scope on success; if that scope throws, only its nested
     * commits' refs are published. Only the outermost scope publishes, once, with its payloads within
     * the publication budget (`budgetedEntries`); nested scopes neither spend nor reset it. The scope
     * is restored before `server/src/data/changeFeed.ts` dispatches, so a listener's write starts a
     * later outermost publication with its own budget. The invalidation notices of every committed
     * transaction are delivered after publication, once all publishing scopes (including a feed
     * listener's writes) have ended, even when an enclosing write throws.
     */
    function publishing<T>(fn: () => T): T {
        if (publishingScope && db.isTransaction) {
            return fn();
        }
        const parent = publishingScope;
        const scope = { changes: changeAccumulator(), committed: [] as ChangeAccumulator[] };
        publishingScope = scope;
        publishingDepth += 1;
        let succeeded = false;
        try {
            const result = fn();
            succeeded = true;
            return result;
        } finally {
            publishingScope = parent;
            try {
                const changes = succeeded ? scope.changes : changeAccumulator();
                if (!succeeded) {
                    for (const committed of scope.committed) {
                        mergeChanges(changes, committed);
                    }
                }
                if (parent) {
                    mergeChanges(parent.changes, changes);
                    parent.committed.push(changes);
                } else if (
                    changes.resources.size > 0 ||
                    changes.chats.size > 0 ||
                    changes.chatOrders.size > 0 ||
                    changes.streaming.size > 0
                ) {
                    const { resources, chats } = budgetedEntries(changes);
                    for (const entry of resources)
                        retainPayload(changes.cursors.get(replayKey(entry.kind, null, entry.id)), entry);
                    for (const entry of chats)
                        retainPayload(changes.cursors.get(replayKey("chats", entry.characterId, entry.id)), entry);
                    feed?.publish({
                        type: "change",
                        epoch,
                        changes: { resources, chats, chatOrders: [...changes.chatOrders.values()] },
                        ...(changes.cursor !== undefined ? { cursor: changes.cursor } : {}),
                        ...(changes.streaming.size > 0 ? { streaming: [...changes.streaming.values()] } : {}),
                    });
                }
            } finally {
                publishingDepth -= 1;
                deliverInvalidations();
            }
        }
    }

    function parseToken(value: string): { seq: number; revision: number } | null {
        const match = revisionTokenRegex.exec(value);
        if (!match || match[1] !== epoch) {
            return null;
        }
        const seq = Number(match[2]);
        const revision = Number(match[3]);
        return Number.isSafeInteger(seq) && Number.isSafeInteger(revision) ? { seq, revision } : null;
    }

    const memoryTables = createMemoryTables(
        db,
        { token, parse: parseToken },
        { maxRunReceipts: options.maxRunReceipts },
    );
    const checkpointTables = createCheckpointTables(db, { token, parse: parseToken }, memoryTables.rows);
    const chatTables = createChatTables(db, { token, parse: parseToken }, guard, {
        projectsChat: (chatSeq, modeAfter) => projectsMode(modeAfter) && memoryTables.hasEvents(chatSeq),
        beforeChatLoss: options.beforeChatLoss,
    });
    const selectBatchMemoryProjectionRows = db.prepare(
        "SELECT target.value AS chatSeq, COALESCE(s.revision, 0) AS revision, e.data AS eventData " +
            "FROM json_each(?) target " +
            "LEFT JOIN memory_state s ON s.chatSeq = target.value " +
            "JOIN memory_events e ON e.chatSeq = target.value " +
            "ORDER BY target.key, e.seq",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
        const removed = checkpointTables.sweep();
        if (removed > 0) addDurableWrites.run(1);
        db.exec("COMMIT");
        if (removed > 0) writeCount += 1;
    } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
    }
    const isCharacterKind = (kind: ResourceKind) => kind.name === RESOURCE_KIND.characters;

    /** Called inside the write transaction: ordinary edits never change the stored trash mark. */
    function ownCharacterTrashTime(id: string, incoming: unknown): number | undefined {
        const row = selectCharacterMark.get(RESOURCE_KIND.characters, id);
        const mark = row ? row.mark : incoming;
        if (isValidCharacterTrashTime(mark)) return row ? mark : now();
        return mark === 0 ? 0 : undefined; // Legacy active sentinel, never a retention mark.
    }

    /**
     * Called inside the write transaction: only a version change edits the stored list. A tab, a recovered
     * draft or a plugin can hand back a copy from before one, and its chats would lose their version.
     */
    function ownCharacterVersions(id: string, incoming: unknown): unknown {
        const row = selectCharacterVersionList.get(RESOURCE_KIND.characters, id) as
            { versions: string | null } | undefined;
        if (!row) return incoming;
        return row.versions === null ? undefined : JSON.parse(row.versions);
    }

    function withServerFields(input: Record<string, unknown>, fields: { trashTime: unknown; versions: unknown }) {
        const data = { ...input };
        for (const [field, value] of Object.entries(fields)) {
            if (value === undefined) delete data[field];
            else data[field] = value;
        }
        return data;
    }

    /** Invalid incoming marks are ignored before JSON validation, including NaN and Infinity. */
    function normalizeWriteInput(kind: ResourceKind, input: unknown, id: string): unknown {
        if (
            isCharacterKind(kind) &&
            isPlainObject(input) &&
            input.trashTime !== 0 &&
            !isValidCharacterTrashTime(input.trashTime)
        ) {
            const copy = { ...input };
            delete copy.trashTime;
            input = copy;
        }
        return normalizeInput(kind, input, id);
    }

    function characterTrashed(id: string): boolean {
        return isValidCharacterTrashTime(selectCharacterMark.get(RESOURCE_KIND.characters, id)?.mark);
    }

    function assertCharacterVersionOwner(characterId: unknown, prefix = "") {
        if (typeof characterId !== "string" || !selectRevision.get(RESOURCE_KIND.characters, characterId)) {
            throw new ResourceValidationError(`${prefix}characterVersion.characterId must name an existing character`);
        }
    }

    function assertOpen() {
        if (closed) {
            throw new ResourceStoreClosedError();
        }
    }

    function assertWritable() {
        assertOpen();
        if (checkpointCallbackScope.getStore()) {
            throw new Error("Use the transaction-bound checkpoint writer inside applyChanges callbacks");
        }
        if (transactionScope.getStore()?.ended) {
            throw new Error("Resource transaction already ended");
        }
    }

    /**
     * Runs a multi-statement write (a character with its chat order) as one unit: inside the caller's
     * transaction when there is one, otherwise in its own.
     */
    function atomically<T>(fn: () => T): T {
        if (db.isTransaction) {
            return fn();
        }
        beginTransaction();
        let committed = false;
        try {
            const result = fn();
            commitTransaction();
            committed = true;
            return result;
        } finally {
            if (!committed) {
                rollbackTransaction();
            }
        }
    }

    /**
     * Settles the chat's unsettled reroll, if any, as a write of its own, and returns the chat's new revision.
     * A failure leaves the attempt in the journal for the chat's next write or the next open.
     */
    function settleReroll(characterId: string, chatId: string): string | null {
        if (chatTables.unsettledReroll(characterId, chatId) === null) {
            return null;
        }
        try {
            return publishing(() =>
                atomically(() => {
                    const change = chatTables.settleReroll(characterId, chatId);
                    if (change) {
                        recordChat(change);
                        countWrite();
                    }
                    return change?.revision ?? null;
                }),
            );
        } catch (error) {
            console.warn(`[reroll] chat ${chatId} keeps its unfinished reroll:`, error);
            return null;
        }
    }

    function assertNotInTransaction() {
        if (transactionState) {
            throw new Error("Nested resource transactions are not supported");
        }
    }

    function assertKind(kind: ResourceKind) {
        if (kinds.get(kind.name) !== kind) {
            throw new Error(`Unregistered resource kind: ${kind.name}`);
        }
    }

    function assertId(kind: ResourceKind, id: string) {
        if (!isValidResourceId(id)) {
            throw new ResourceValidationError("Invalid resource id");
        }
        if (kind.singleton && id !== SINGLETON_RESOURCE_ID) {
            throw new ResourceValidationError(`${kind.name} has only the record ${SINGLETON_RESOURCE_ID}`);
        }
    }

    /**
     * Applies a patch op inside the batch transaction, at its base revision (checked current), and
     * returns the change feed's record patch (`feedPatch`). A field patch of a record that is not an
     * object, an item patch that does not fit the stored list (`applyItemPatch`), or a result the kind
     * refuses throws `ResourceValidationError` (the batch rolls back).
     */
    function writePatch(
        entry: Extract<PreparedOperation, { mode: "patch" }>,
        base: { seq: number; revision: number },
    ): RecordPatch | undefined {
        const { kind, id } = entry.operation;
        try {
            const row = selectOne.get(kind.name, id) as { data: string };
            const { patch } = entry;
            if (kind.shallowNormalize) {
                const cut = patchBase(kind, id, row.data);
                const written = cut && patchParts(kind, id, cut, patch);
                if (written) {
                    update.run(kind.schemaVersion, written.base.text, kind.name, id, base.seq, base.revision);
                    rememberPatchBase(kind, id, written.base);
                    return feedPartsPatch(kind, token(base.seq, base.revision), cut, written);
                }
            }
            const old: unknown = JSON.parse(row.data);
            const next =
                patch.type === "fields" ? applyFieldPatch(old, patch) : applyItemPatch(old, patch, patch.itemKey);
            const { text, stored } = serialize(normalizeInput(kind, next, id));
            update.run(kind.schemaVersion, text, kind.name, id, base.seq, base.revision);
            return feedPatch(
                kind,
                token(base.seq, base.revision),
                { value: old, text: row.data },
                { value: stored, text },
            );
        } catch (error) {
            if (error instanceof ResourceValidationError || error instanceof RecordPatchError) {
                throw new ResourceValidationError(`ops[${entry.index}]: ${error.message}`);
            }
            throw error;
        }
    }

    /** `writePatch`'s cut records and their precomputed unit estimates, least recently used first. */
    const patchBases = new Map<string, { base: PatchBase; units: number }>();

    /**
     * The record `text` cut into parts: the cached cut when it was made from this very text (a write
     * the transaction rolled back, a restore, or any other write leaves a different text), else a new
     * one (`cutRecord`). Null when the text cannot be cut.
     */
    function patchBase(kind: ResourceKind, id: string, text: string): PatchBase | null {
        const key = `${kind.name}\u0000${id}`;
        const cached = patchBases.get(key);
        patchBases.delete(key);
        return cached && cached.base.text === text ? cached.base : cutRecord(text);
    }

    function rememberPatchBase(kind: ResourceKind, id: string, cut: PatchBase) {
        const key = `${kind.name}\u0000${id}`;
        patchBases.delete(key);
        patchBases.set(key, { base: cut, units: patchBaseUnits(cut) });
        let units = 0;
        for (const entry of patchBases.values()) {
            units += entry.units;
        }
        for (const [oldest, entry] of patchBases) {
            if (patchBases.size <= PATCH_BASES_MAX && units <= patchBaseMaxUnits) {
                break;
            }
            patchBases.delete(oldest);
            units -= entry.units;
        }
    }

    function assertDeletable(kind: ResourceKind) {
        if (kind.singleton) {
            throw new ResourceValidationError(`${kind.name} cannot be deleted`);
        }
    }

    function countWrite() {
        addDurableWrites.run(1);
        if (transactionState) {
            transactionState.writes += 1;
        } else {
            writeCount += 1;
        }
    }

    function currentToken(kind: ResourceKind, id: string): string | null {
        const row = selectRevision.get(kind.name, id) as { seq: number; revision: number } | undefined;
        return row ? token(row.seq, row.revision) : null;
    }

    function conflict(kind: ResourceKind, id: string, reason?: "generating" | "useCharacterTrash"): never {
        const error = new ResourceConflictError(currentToken(kind, id), reason);
        if (transactionState && !transactionState.conflict) {
            transactionState.conflict = error;
        }
        throw error;
    }

    function readOne(kind: ResourceKind, id: string) {
        const row = selectOne.get(kind.name, id) as { seq: number; revision: number; data: string } | undefined;
        return row ? { revision: token(row.seq, row.revision), data: JSON.parse(row.data) as unknown } : null;
    }

    function readKind(kind: ResourceKind): StoredResource<unknown>[] {
        const rows = selectKind.all(kind.name) as { id: string; seq: number; revision: number; data: string }[];
        return rows.map((row) => ({ id: row.id, revision: token(row.seq, row.revision), data: JSON.parse(row.data) }));
    }

    // Preserve pin membership and ownership checks without parsing the card or snapshot bodies.
    // Search charges both projected reads against the same page budget as before.
    function readPinnedName(characterId: string, characterVersionId: string) {
        const owner = selectSearchVersions.get(RESOURCE_KIND.characters, characterId) as
            { versions: string | null; bytes: number } | undefined;
        let bytes = owner?.bytes ?? 0;
        const pinned = overlayPinnedVersion(
            {
                get<T>(kind: ResourceKind<T>, id: string): { revision: string; data: T } | null {
                    const row = selectSearchVersionName.get(kind.name, id) as
                        | { seq: number; revision: number; characterId: unknown; name: string | null; bytes: number }
                        | undefined;
                    if (!row) return null;
                    bytes += row.bytes;
                    // Snapshot names are unnormalized. Keep absent and non-string values distinct.
                    const name: unknown = row.name === null ? undefined : JSON.parse(row.name);
                    return {
                        revision: token(row.seq, row.revision),
                        data: { characterId: row.characterId, card: { name } } as T,
                    };
                },
            },
            kinds.get(RESOURCE_KIND.characterVersions),
            { chaId: characterId, versions: owner?.versions ? JSON.parse(owner.versions) : null, name: "" },
            { characterVersionId },
        );
        return { pinned, bytes };
    }

    /** Whether a chat's stored mode selects Structured Memory. */
    function projectsMode(memoryMode: unknown): boolean {
        return chatMemoryAlgorithm({ memoryMode }) === STRUCTURED_MEMORY_ALGORITHM;
    }

    /** One stored mode, without loading messages or parsing the whole metadata in JavaScript. */
    function storedChatProjects(characterId: string, chatId: string): boolean {
        const row = selectChatMemoryMode.get(characterId, chatId) as { memoryMode: unknown } | undefined;
        return row !== undefined && projectsMode(row.memoryMode);
    }

    /** Whether a read asks to overlay projections and has whole chats to answer. */
    function overlaysMemoryProjection({ memoryProjection, chats = [], chatCollections = [] }: ReadRefsOptions) {
        return memoryProjection === true && chats.length + chatCollections.length > 0;
    }

    /**
     * The rule of a chat's projection, for a whole read and the projection route alike: what its stored
     * events and messages make, sealed with the memory revision it was read at. Null when a stored value
     * with summaries owns the field, because it means HypaV3 does (`hypaV3DataHoldsSummaries`), and when
     * the chat has no event rows, each at no more than one query. A chat whose events are all retracted
     * has rows, so it answers an empty value. For a caller that found the algorithm selected; a malformed
     * record throws.
     */
    function sealedMemoryProjection(seq: number, chat: ChatRecord["data"]): SealedHypaV3Data | null {
        if (hypaV3DataHoldsSummaries(chat.hypaV3Data)) {
            return null;
        }
        const events = memoryTables.readEvents(seq);
        return events.length > 0
            ? sealHypaV3Data(projectChatMemory(events, chat.message), memoryTables.revisionToken(seq))
            : null;
    }

    /** The chats whose projection threw, so a chat read again and again logs once. */
    const unprojectedChats = new Set<number>();

    /**
     * Gives a whole chat of a read that overlays projections its `hypaV3Data` (`sealedMemoryProjection`),
     * and leaves it as stored when that is null. A projection that throws leaves the chat as stored too: a
     * malformed record must not fail a chat read.
     */
    function overlayMemoryProjection(chat: ChatRead) {
        const seq = chat.revision === null ? undefined : parseToken(chat.revision)?.seq;
        if (seq === undefined || !chat.data || !projectsMode(chat.data.memoryMode)) {
            return;
        }
        try {
            const sealed = sealedMemoryProjection(seq, chat.data);
            if (sealed) {
                chat.data.hypaV3Data = sealed;
            }
        } catch (error) {
            if (!unprojectedChats.has(seq)) {
                unprojectedChats.add(seq);
                console.warn(`[memory] chat ${chat.id} is answered without its projection:`, error);
            }
        }
    }

    /** What `readRefs` reads, for `readRefsWithinBudget` too, which decides `overlaying` itself. */
    function readNamed(
        refs: readonly { kind: ResourceKind; id: string }[],
        options: ReadRefsOptions,
        overlaying = overlaysMemoryProjection(options),
    ): ResourceReadRefsResult & Required<Pick<ResourceReadRefsResult, "chats" | "chatCollections">> {
        const items = refs.map(({ kind, id }) => {
            assertKind(kind);
            assertId(kind, id);
            const row = readOne(kind, id);
            return { kind: kind.name, id, revision: row?.revision ?? null, data: row?.data ?? null };
        });
        const chats = (options.chats ?? []).map(({ characterId, id }) => {
            const chat = readChatOrMissing(characterId, id);
            if (overlaying) {
                overlayMemoryProjection(chat);
            }
            return chat;
        });
        const namedSummaries =
            options.chatSummaries === undefined
                ? {}
                : {
                      chatSummaries: options.chatSummaries.map(
                          ({ characterId, id }) =>
                              chatTables.readChatSummary(characterId, id) ?? { characterId, id, revision: null },
                      ),
                  };
        const windowReads = options.chatWindows?.length
            ? { chatWindows: options.chatWindows.map((request) => chatTables.planWindow(request).read()) }
            : {};
        const rowReads: { chatRows?: ReturnType<typeof chatTables.readRows>[] } = options.chatRows?.length
            ? { chatRows: options.chatRows.map((request) => chatTables.readRows(request)) }
            : {};
        const chatCollections = (options.chatCollections ?? []).map((characterId) => {
            const collection = chatTables.readCollection(characterId);
            if (overlaying && collection && collection.chats.length > 0) {
                const eligible: { chat: ChatRecord; seq: number }[] = [];
                for (const chat of collection.chats) {
                    const seq = parseToken(chat.revision)?.seq;
                    if (
                        seq !== undefined &&
                        projectsMode(chat.data.memoryMode) &&
                        !hypaV3DataHoldsSummaries(chat.data.hypaV3Data)
                    ) {
                        eligible.push({ chat, seq });
                    }
                }
                if (eligible.length > 0) {
                    const grouped = new Map<number, { revision: number; rawEvents: string[] }>();
                    const rows = selectBatchMemoryProjectionRows.all(
                        JSON.stringify(eligible.map((entry) => entry.seq)),
                    ) as { chatSeq: number; revision: number; eventData: string }[];
                    for (const row of rows) {
                        let bucket = grouped.get(row.chatSeq);
                        if (!bucket) {
                            bucket = { revision: row.revision, rawEvents: [] };
                            grouped.set(row.chatSeq, bucket);
                        }
                        bucket.rawEvents.push(row.eventData);
                    }
                    for (const { chat, seq } of eligible) {
                        const bucket = grouped.get(seq);
                        if (!bucket || bucket.rawEvents.length === 0) {
                            continue;
                        }
                        try {
                            const events = bucket.rawEvents.map((raw) => JSON.parse(raw) as MemoryEvent);
                            chat.data.hypaV3Data = sealHypaV3Data(
                                projectChatMemory(events, chat.data.message),
                                token(seq, bucket.revision),
                            );
                        } catch (error) {
                            if (!unprojectedChats.has(seq)) {
                                unprojectedChats.add(seq);
                                console.warn(`[memory] chat ${chat.id} is answered without its projection:`, error);
                            }
                        }
                    }
                }
            }
            return { characterId, order: collection?.order ?? null, chats: collection?.chats ?? [] };
        });
        if (!options.chatSummaryCollections || options.chatSummaryCollections.length === 0) {
            return { epoch, items, chats, ...rowReads, ...windowReads, ...namedSummaries, chatCollections };
        }
        const chatSummaryCollections = options.chatSummaryCollections.map((characterId) => {
            const collection = chatTables.readCollectionSummaries(characterId);
            return { characterId, order: collection?.order ?? null, chats: collection?.chats ?? [] };
        });
        return {
            epoch,
            items,
            chats,
            ...rowReads,
            ...windowReads,
            ...namedSummaries,
            chatCollections,
            chatSummaryCollections,
        };
    }

    /**
     * `applyChanges` inside the publishing scope (see there). With `written` (this call's own), the
     * chat groups' changes are built too and stored in it once the batch has committed.
     */
    function applyChangesInScope(
        batch: {
            ops?: readonly ResourceBatchOperation[];
            chats?: unknown;
            chatOrders?: unknown;
        },
        options: {
            epoch?: string;
            jobToken?: string;
            rerollAttempt?: RerollAttemptWrite;
            automatic?: boolean;
            inTransaction?: ApplyChangesTransaction;
            restoredFields?: boolean;
        },
        written?: WrittenChanges,
    ): AppliedChanges {
        assertNotInTransaction();
        if (options.epoch !== undefined) {
            assertEpochNow(options.epoch);
        }
        if (options.jobToken !== undefined && !guard?.isLive(options.jobToken)) {
            throw new JobTokenError();
        }
        const operations = batch.ops ?? [];
        const seen = new Set<string>();
        const prepared = operations.map((operation, index): PreparedOperation => {
            try {
                const { kind, id } = operation;
                assertKind(kind);
                assertId(kind, id);
                const key = `${kind.name}\u0000${id}`;
                if (seen.has(key)) {
                    throw new ResourceValidationError("duplicate kind and id");
                }
                seen.add(key);
                if (Object.hasOwn(operation, "patch")) {
                    if (Object.hasOwn(operation, "delete") || Object.hasOwn(operation, "data")) {
                        throw new ResourceValidationError("a patch has no data and no deletion");
                    }
                    if (typeof operation.baseRevision !== "string") {
                        throw new ResourceValidationError("a patch needs a base revision");
                    }
                    return { operation, mode: "patch", patch: preparePatch(kind, operation.patch), index };
                }
                if (operation.delete) {
                    assertDeletable(kind);
                    if (typeof operation.baseRevision !== "string") {
                        throw new ResourceValidationError("a deletion needs a base revision");
                    }
                    return { operation, mode: "delete" };
                }
                const { text, stored } = serialize(normalizeWriteInput(kind, operation.data, id));
                // Keep just the server's own fields alongside the validated text, even when absent.
                return isCharacterKind(kind) && isPlainObject(stored)
                    ? { operation, mode: "write", text, trashTime: stored.trashTime, versions: stored.versions }
                    : { operation, mode: "write", text };
            } catch (error) {
                if (error instanceof ResourceValidationError) {
                    throw new ResourceValidationError(`ops[${index}]: ${error.message}`);
                }
                throw error;
            }
        });
        const chatGroups = prepareChatGroups(batch.chats);
        const chatOrders = prepareChatOrders(batch.chatOrders);
        const deletedCharacters = new Set(
            prepared
                .filter((entry) => entry.mode === "delete" && isCharacterKind(entry.operation.kind))
                .map(({ operation }) => operation.id),
        );
        for (const entry of [...chatGroups, ...chatOrders]) {
            if (deletedCharacters.has(entry.characterId)) {
                throw new ResourceValidationError(
                    `the batch deletes character ${entry.characterId} and also changes its chats`,
                );
            }
        }
        // The delete takes the character's version snapshots with it, so an op on one of them in the
        // same batch (whichever comes first) would be lost, or would leave a snapshot without its owner.
        // A snapshot is the character's by the owner it stores or by the owner the op gives it.
        if (deletedCharacters.size > 0) {
            for (const entry of prepared) {
                const { kind, id } = entry.operation;
                if (kind.name !== RESOURCE_KIND.characterVersions) {
                    continue;
                }
                const stored = selectCharacterVersionOwner.get(kind.name, id) as { characterId: unknown } | undefined;
                const owners: unknown[] = [stored?.characterId];
                if (entry.mode === "write" && isPlainObject(entry.operation.data)) {
                    owners.push(entry.operation.data.characterId);
                } else if (entry.mode === "patch" && entry.patch.type === "fields") {
                    owners.push(
                        ...entry.patch.set.filter(([field]) => field === "characterId").map(([, value]) => value),
                    );
                }
                const owner = owners.find((owner) => typeof owner === "string" && deletedCharacters.has(owner));
                if (owner !== undefined) {
                    throw new ResourceValidationError(
                        `the batch deletes character ${owner} and also changes its version snapshot ${id}`,
                    );
                }
            }
        }

        // A reroll without its closing write is settled by the chat's next write, which then meets it as another
        // writer's change. Text for the unfinished reply itself expects that reply as it is, so it goes first.
        const writtenOver: typeof chatGroups = [];
        for (const group of chatGroups) {
            const messageId = chatTables.unsettledReroll(group.characterId, group.chatId);
            if (messageId === null) continue;
            const removed = group.ops.some((op) => op.op === "remove" && op.ids.includes(messageId));
            if (!removed && writesMessageText(group, messageId)) {
                writtenOver.push(group);
                continue;
            }
            settleReroll(group.characterId, group.chatId);
            // Its writer has not seen the reply come back: refused once instead of removing it unseen.
            group.needsCurrent ||= removed;
        }

        beginTransaction();
        let committed = false;
        let checkpointWrites = 0;
        function runCheckpointCallback(callback: (tx: CheckpointTransaction) => unknown) {
            let active = true;
            const transaction = transactionInvalidations;
            function check() {
                assertOpen();
                if (!active || !db.isTransaction || transactionInvalidations !== transaction) {
                    throw new Error("Checkpoint transaction callback already ended");
                }
            }
            const tx: CheckpointTransaction = {
                save(...args) {
                    check();
                    const result = checkpointTables.save(...args);
                    checkpointWrites += result ? 1 : 0;
                    return result;
                },
                prune(...args) {
                    check();
                    const result = checkpointTables.prune(...args);
                    checkpointWrites += Number(result.deleted > 0) + Number(result.pagesRemoved > 0);
                    return result;
                },
                setFloor(...args) {
                    check();
                    const changed = checkpointTables.setFloor(...args);
                    checkpointWrites += Number(changed);
                    return changed;
                },
                readPolicy(...args) {
                    check();
                    return checkpointTables.readPolicy(...args);
                },
                writePolicy(...args) {
                    check();
                    const changed = checkpointTables.writePolicy(...args);
                    checkpointWrites += Number(changed);
                    return changed;
                },
                restoreMemory(...args) {
                    check();
                    memoryTables.replace(...args);
                    checkpointWrites += 1;
                },
            };
            try {
                checkpointCallbackScope.run(true, () => {
                    let value: unknown;
                    try {
                        value = callback(tx);
                    } finally {
                        active = false;
                    }
                    if (isThenable(value)) {
                        try {
                            value.then(undefined, () => {});
                        } catch {
                            // Report the synchronous contract, not a rejected continuation.
                        }
                        throw new Error("applyChanges transaction callbacks must be synchronous");
                    }
                });
            } finally {
                active = false;
            }
        }
        try {
            if (options.inTransaction?.before) {
                runCheckpointCallback(options.inTransaction.before);
            }
            const conflicts: (BatchConflict | CharacterTrashResourceConflict)[] = [];
            /** Characters this batch creates. A conflict of another op keeps them from being written. */
            const created = new Set<string>();
            const bases = prepared.map(({ operation: { kind, id, baseRevision }, mode }) => {
                const row = selectRevision.get(kind.name, id) as { seq: number; revision: number } | undefined;
                const base = baseRevision === null ? null : parseToken(baseRevision);
                if (mode === "delete" && isCharacterKind(kind) && chatTables.characterLocked(id, options.jobToken)) {
                    conflicts.push({
                        kind: kind.name,
                        id,
                        revision: row ? token(row.seq, row.revision) : null,
                        reason: "generating",
                    });
                    return base;
                }
                const current =
                    baseRevision === null
                        ? row === undefined
                        : !!row && !!base && base.seq === row.seq && base.revision === row.revision;
                if (!current) {
                    conflicts.push({ kind: kind.name, id, revision: row ? token(row.seq, row.revision) : null });
                } else if (baseRevision === null && isCharacterKind(kind)) {
                    created.add(id);
                }
                if (current && mode === "delete" && isCharacterKind(kind) && characterTrashed(id)) {
                    conflicts.push({
                        kind: kind.name,
                        id,
                        revision: token(row!.seq, row!.revision),
                        reason: "useCharacterTrash",
                    });
                }
                return base;
            });
            // With a stale resource op nothing will be written, but chat entries are still
            // checked so the 409 lists every conflict.
            const orderBases = chatTables.orderBases(chatOrders);
            const patches = new Map<number, RecordPatch>();
            const results =
                conflicts.length > 0
                    ? []
                    : prepared.map((entry, index) => {
                          const { kind, id } = entry.operation;
                          const base = bases[index];
                          if (base && !options.automatic) {
                              const change =
                                  entry.mode === "patch"
                                      ? entry.patch
                                      : entry.mode === "write"
                                        ? wholeChange(kind, id, () => JSON.parse(entry.text))
                                        : null;
                              noteWithdrawal(withdrawalOfRecord(kind.name, id, change));
                          }
                          if (entry.mode === "delete") {
                              remove.run(kind.name, id, base!.seq, base!.revision);
                              if (isCharacterKind(kind)) {
                                  recordCharacterCascade(id, chatTables.deleteCharacter(id));
                                  deleteCharacterVersions(id);
                              }
                              return { kind: kind.name, id, revision: null };
                          }
                          if (entry.mode === "patch") {
                              const revision = nextRevision(base!.revision, 1);
                              const patch = writePatch(entry, base!);
                              if (patch) {
                                  patches.set(index, patch);
                              }
                              return { kind: kind.name, id, revision: token(base!.seq, revision) };
                          }
                          let text = entry.text;
                          if ("trashTime" in entry) {
                              const trashTime = ownCharacterTrashTime(id, entry.trashTime);
                              const versions = ownCharacterVersions(id, entry.versions);
                              if (
                                  trashTime !== entry.trashTime ||
                                  JSON.stringify(versions) !== JSON.stringify(entry.versions)
                              )
                                  text = serialize(withServerFields(JSON.parse(text), { trashTime, versions })).text;
                          }
                          if (base === null) {
                              const result = insert.run(kind.name, id, kind.schemaVersion, text);
                              if (isCharacterKind(kind)) {
                                  const order = chatTables.createOrder(id);
                                  if (order !== null) {
                                      recordOrder(id, order);
                                  }
                              }
                              return { kind: kind.name, id, revision: token(Number(result.lastInsertRowid), 1) };
                          }
                          const revision = nextRevision(base.revision, 1);
                          update.run(kind.schemaVersion, text, kind.name, id, base.seq, base.revision);
                          return { kind: kind.name, id, revision: token(base.seq, revision) };
                      });
            // Check the normalized rows against the final resource set, so a batch can create
            // an owner before or after writing its snapshot.
            for (const [index, { kind, id, revision }] of results.entries()) {
                if (kind === RESOURCE_KIND.characterVersions && revision !== null) {
                    const row = selectCharacterVersionOwner.get(kind, id);
                    assertCharacterVersionOwner(row?.characterId, `ops[${index}]: `);
                }
            }
            const chatOutcome = chatTables.apply(
                chatGroups,
                chatOrders,
                orderBases,
                conflicts.length > 0 ? created : null,
                options.jobToken,
                written !== undefined,
                options.rerollAttempt,
                options.restoredFields,
            );
            conflicts.push(...chatOutcome.conflicts);
            if (conflicts.length > 0) {
                throw new ResourceBatchConflictError(conflicts);
            }
            for (const chat of chatOutcome.invalidated) {
                recordInvalidation(chat.characterId, chat.id);
            }
            transactionMessageChanges?.push(...chatOutcome.messageChanges);
            if (!options.automatic && !options.restoredFields) {
                for (const group of chatGroups.filter(withdrawsFromChat)) {
                    noteWithdrawal({ characterId: group.characterId, chatId: group.chatId });
                }
            }
            const applied = { results, chats: chatOutcome.results, chatOrders: chatOutcome.orders };
            if (options.inTransaction?.after) {
                runCheckpointCallback((tx) => options.inTransaction!.after!(applied, tx));
            }
            for (const [index, result] of results.entries()) {
                recordResource(result.kind, result.id, result.revision, patches.get(index));
            }
            for (const entry of chatOutcome.feed) {
                recordChat(entry);
            }
            for (const order of chatOutcome.orders) {
                recordOrder(order.characterId, order.revision);
            }
            const writtenCount = prepared.length + chatOutcome.applied + checkpointWrites;
            if (writtenCount > 0) addDurableWrites.run(writtenCount);
            commitTransaction();
            committed = true;
            writeCount += writtenCount;
            if (written && chatOutcome.changes) {
                written.chats = chatOutcome.changes;
            }
            for (const { characterId, chatId } of writtenOver) {
                settleReroll(characterId, chatId);
            }
            return applied;
        } finally {
            if (!committed) {
                rollbackTransaction();
            }
        }
    }

    /** `transaction` inside the publishing scope (see there). */
    function transactionInScope<F extends () => unknown>(fn: TransactionBody<F>): ReturnType<F> {
        assertWritable();
        assertNotInTransaction();
        beginTransaction();
        const state: { conflict: ResourceConflictError | null; writes: number } = { conflict: null, writes: 0 };
        transactionState = state;
        const scope = { ended: false };
        let committed = false;
        try {
            // The thenable check runs inside the scope too, so continuations a custom `then`
            // schedules are covered.
            const result = transactionScope.run(scope, () => {
                const value = fn();
                if (isThenable(value)) {
                    try {
                        value.then(undefined, () => {});
                    } catch {
                        // The body already failed the synchronous contract; report that instead.
                    }
                    throw new Error("Resource transactions must be synchronous");
                }
                return value;
            }) as ReturnType<F>;
            if (state.conflict) {
                throw state.conflict;
            }
            commitTransaction();
            committed = true;
            writeCount += state.writes;
            return result;
        } finally {
            scope.ended = true;
            transactionState = null;
            if (!committed) {
                rollbackTransaction();
            }
        }
    }

    function assertEpochNow(expected: string | undefined): void {
        if (expected !== epoch) {
            throw new ResourceEpochError(epoch);
        }
    }

    function pruneOwnedStorage(names?: readonly string[]): number {
        const pluginsKind = kinds.get(RESOURCE_KIND.plugins);
        const storageKind = kinds.get(RESOURCE_KIND.pluginStorage);
        // Missing kinds or malformed installed data must never be interpreted as an empty installation.
        if (!pluginsKind || !storageKind) return 0;
        const plugins = store.get(pluginsKind, SINGLETON_RESOURCE_ID);
        if (plugins && !Array.isArray(plugins.data)) return 0;
        const installed = new Set(
            (plugins?.data as { name: string }[] | undefined)?.map((plugin) => plugin.name) ?? [],
        );
        const record = store.get(storageKind, SINGLETON_RESOURCE_ID);
        if (!record) return 0;
        const data = record.data as Record<string, unknown>;
        const owned = data._ownedPluginStorage;
        if (!owned || typeof owned !== "object" || Array.isArray(owned)) return 0;
        const selected = names && new Set(names);
        const entries = Object.entries(owned);
        const kept = entries.filter(([key, value]) => {
            // Only delimited owned keys and legacy per-plugin dictionaries are namespaces.
            if (!key.includes("\u0000") && !isPlainObject(value)) return true;
            const name = key.split("\u0000", 1)[0];
            return installed.has(name) || (selected !== undefined && !selected.has(name));
        });
        if (entries.length === kept.length) return 0;
        const next = { ...data, _ownedPluginStorage: Object.fromEntries(kept) };
        // Join the caller's transaction, including its change-feed publication and revision fence.
        const row = selectRevision.get(storageKind.name, SINGLETON_RESOURCE_ID) as { seq: number; revision: number };
        const revision = nextRevision(row.revision, 1);
        rewrite.run(revision, storageKind.schemaVersion, serialize(next).text, row.seq);
        patchBases.delete(`${storageKind.name}\u0000${SINGLETON_RESOURCE_ID}`);
        countWrite();
        recordResource(storageKind.name, SINGLETON_RESOURCE_ID, token(row.seq, revision));
        return entries.length - kept.length;
    }
    function reconcilePluginStorageInTransaction(): number {
        if (!hasPendingPluginDeletions) return 0;
        const pending = db.prepare("SELECT name FROM pendingPluginStorageDeletion").all() as { name: string }[];
        if (!pending.length || !kinds.has(RESOURCE_KIND.plugins) || !kinds.has(RESOURCE_KIND.pluginStorage)) return 0;
        const plugins = store.get(kinds.get(RESOURCE_KIND.plugins)!, SINGLETON_RESOURCE_ID)?.data;
        if (plugins !== undefined && !Array.isArray(plugins)) return 0;
        const installed = new Set((plugins as { name: string }[] | undefined)?.map((plugin) => plugin.name) ?? []);
        const names = pending.map((row) => row.name).filter((name) => !installed.has(name));
        const removed = pruneOwnedStorage(names);
        for (const name of names) db.prepare("DELETE FROM pendingPluginStorageDeletion WHERE name = ?").run(name);
        hasPendingPluginDeletions = Boolean(db.prepare("SELECT 1 FROM pendingPluginStorageDeletion LIMIT 1").get());
        return removed;
    }

    const dataHealth = createDataHealthAdapter(db, {
        assertOpen,
        assertWritable,
        token,
        putSingleton(kindName, data) {
            const kind = kinds.get(kindName);
            if (!kind) throw new ResourceValidationError(`Unknown resource kind: ${kindName}`);
            const record = store.get(kind, SINGLETON_RESOURCE_ID);
            store.put(kind, SINGLETON_RESOURCE_ID, data, record?.revision ?? null);
        },
        pruneOwnedStorage,
        deletedChat(characterId, id) {
            recordChat({ characterId, id, revision: null });
            recordInvalidation(characterId, id);
            chatTables.forgetChatMemos();
        },
        changedOrder: recordOrder,
        countWrite,
    });

    /** A character head as a version change read it in its transaction, at the revision it must replace. */
    type VersionHead = { kind: ResourceKind; data: Record<string, unknown>; revision: string };

    /**
     * The record fences of a character version change, in the caller's transaction, over every
     * character it names: each must be stored, none may be an archived group (`refuseGroups`), and
     * each must be out of the trash and stored at exactly the revision the request names. The checks
     * run in that order over all the characters, so the refusal does not depend on which of two
     * characters a request names first. A store without the `characters` or the `characterVersions`
     * kind holds no head to change, which reads as a missing character.
     */
    function versionHeads(
        requests: readonly { characterId: string; revision: string }[],
        refuseGroups: false,
    ): VersionHead[] | { error: "stale" };
    function versionHeads(
        requests: readonly { characterId: string; revision: string }[],
        refuseGroups: true,
    ): VersionHead[] | { error: "stale" | "groupArchived" };
    function versionHeads(
        requests: readonly { characterId: string; revision: string }[],
        refuseGroups: boolean,
    ): VersionHead[] | { error: "stale" | "groupArchived" } {
        const kind = kinds.get(RESOURCE_KIND.characters);
        if (!kind || !kinds.has(RESOURCE_KIND.characterVersions)) return { error: "stale" };
        const heads: VersionHead[] = [];
        for (const { characterId } of requests) {
            assertId(kind, characterId);
            const row = selectOne.get(kind.name, characterId) as
                { seq: number; revision: number; data: string } | undefined;
            if (!row) return { error: "stale" };
            heads.push({
                kind,
                data: JSON.parse(row.data) as Record<string, unknown>,
                revision: token(row.seq, row.revision),
            });
        }
        if (refuseGroups && heads.some((head) => head.data.type === "group")) return { error: "groupArchived" };
        const stale = heads.some(
            (head, index) =>
                isValidCharacterTrashTime(head.data.trashTime) || head.revision !== requests[index].revision,
        );
        return stale ? { error: "stale" } : heads;
    }

    /**
     * Whether a job, a generation lock, or a memory rebuild of one of its chats (`chats`, trashed ones
     * included) holds the character: each reads the card, so the head card stays while one runs.
     */
    function versionChangeHeld(
        characterId: string,
        chats: readonly CardChat[],
        characterHeld: (characterId: string) => boolean,
    ): boolean {
        return (
            characterHeld(characterId) ||
            chatTables.characterLocked(characterId) ||
            chats.some((chat) => store.memory.rebuild.rebuilding(characterId, chat.id))
        );
    }

    /** The character's listed snapshots; a head that stores no list has none. */
    function listedVersions(head: VersionHead): CharacterVersionMeta[] {
        return Array.isArray(head.data.versions) ? (head.data.versions as CharacterVersionMeta[]) : [];
    }

    /**
     * Installs `card` as the head card of a character that passed its fences, in the caller's
     * transaction: the displaced card becomes a new snapshot named `label`, listed last in the head's
     * `versions`, and every card field of the head becomes `card`'s, absence included
     * (`overlayCharacterVersion`); the head-local fields stay. The head is written through `put`, so
     * the `characters` normalizer fills its usual defaults for card fields `card` lacks.
     *
     * Of the character's chats (`chats`, trashed ones included), the ones that name a snapshot stay as
     * they are. With `pin`, each of the others is pinned to the new snapshot, so it keeps the card it
     * had. Without it, they move to `card`: a chat keeps the greeting it showed when `card` has that
     * text (`transitionGreetingIndex`). Dropping overrides whose entries `card` lacks requires the
     * matching `pruneToken`. Otherwise the change is refused with a fresh list of affected chats
     * before anything is written. `fmIndex` is written only when the greeting the chat
     * reads under `card` changes (`greetingIndex`): a missing or out-of-range index that already reads
     * as the right greeting stays as stored, so the chat is not written for it.
     */
    function replaceHeadCard(
        characterId: string,
        head: VersionHead,
        chats: readonly CardChat[],
        card: CharacterCardSnapshot,
        request: CharacterVersionMergeRequest | CharacterVersionActivateRequest,
    ): CharacterVersionMergeAnswer | CharacterVersionOrphanedOverrides {
        const { snapshotLabel: label, pruneToken: confirmed, ...change } = request;
        const pin =
            "existingChatsMode" in change ? change.existingChatsMode === "pinPrevious" : change.pinUnpinnedChats;
        const versionId = randomUUID();
        const displaced = extractCardSnapshot(head.data as CharacterCardSnapshot);
        const lore = Array.isArray(card.globalLore) ? card.globalLore : [];
        const alternates = Array.isArray(card.alternateGreetings) ? card.alternateGreetings.length : 0;
        const writes: CardChatWrite[] = [];
        const orphaned: CharacterVersionOrphanedOverrides["chats"] = [];
        // Chat edits do not advance the character revisions. Hash the full removals in storage
        // order so a content-only edit requires review without sending the text back over the wire.
        const review = createHash("sha256").update(JSON.stringify(change));
        for (const chat of chats) {
            if (chat.characterVersionId !== undefined) continue;
            const fields: CardChatWrite["fields"] = {};
            if (pin) {
                fields.characterVersionId = versionId;
            } else {
                const fmIndex = transitionGreetingIndex(displaced, card, chat.fmIndex);
                if (greetingIndex(fmIndex, alternates) !== greetingIndex(chat.fmIndex, alternates)) {
                    fields.fmIndex = fmIndex;
                }
                const orphans = findOrphanedOverrides(lore, chat.loreOverrides);
                if (orphans.length > 0) {
                    review.update(JSON.stringify([chat.id, chat.name, orphans]));
                    orphaned.push({
                        chatId: chat.id,
                        name: chat.name,
                        entries: orphans.map(orphanedOverrideEntry),
                    });
                    if (confirmed) {
                        const removed = new Set(orphans);
                        fields.loreOverrides = chat.loreOverrides.filter((override) => !removed.has(override));
                    }
                }
            }
            if (Object.keys(fields).length > 0) {
                writes.push({ seq: chat.seq, id: chat.id, revision: chat.revision, fields });
            }
        }
        if (orphaned.length > 0) {
            const pruneToken = review.digest("hex");
            if (confirmed !== pruneToken) return { error: "chatLoreOverrideOrphaned", chats: orphaned, pruneToken };
        }

        const version: CharacterVersionMeta = {
            id: versionId,
            label,
            characterVersion: characterCardVersion(displaced),
            createdAt: now(),
        };
        store.put(
            kinds.get(RESOURCE_KIND.characterVersions)!,
            versionId,
            { id: versionId, characterId, label, createdAt: version.createdAt, card: displaced },
            null,
        );
        const { revision } = store.put(
            head.kind,
            characterId,
            {
                ...overlayCharacterVersion(head.data as CharacterCardSnapshot, card),
                versions: [...listedVersions(head), version],
            },
            head.revision,
            { versionChange: true },
        );
        for (const summary of chatTables.writeCardChats(characterId, writes)) {
            recordChat({
                characterId,
                id: summary.id,
                revision: summary.revision,
                trashedAt: summary.trashedAt ?? null,
                summary,
            });
            countWrite();
        }
        return { characterId, revision, version };
    }

    const store = {
        dataHealth,
        reconcilePendingPluginStorageDeletions(): number {
            assertWritable();
            return store.transaction(() => reconcilePluginStorageInTransaction());
        },
        deletePluginAndOwnedStorage(
            name: string,
            options: { baseRevision: string; deleteOwnedStorage: boolean },
        ): PluginUninstallResult {
            if (!name || name.includes("\u0000")) throw new ResourceValidationError("Invalid plugin name");
            assertWritable();
            return store.transaction(() => {
                const kind = kinds.get(RESOURCE_KIND.plugins);
                if (!kind) throw new ResourceValidationError("Plugins are unavailable");
                const record = store.get(kind, SINGLETON_RESOURCE_ID);
                if (!record || record.revision !== options.baseRevision) {
                    throw new ResourceConflictError(record?.revision ?? null);
                }
                const revisionOf = (kindName: string): string | null => {
                    const row = selectRevision.get(kindName, SINGLETON_RESOURCE_ID) as
                        { seq: number; revision: number } | undefined;
                    return row ? token(row.seq, row.revision) : null;
                };
                const storageBase = revisionOf(RESOURCE_KIND.pluginStorage);
                if (options.deleteOwnedStorage) {
                    db.prepare("INSERT OR IGNORE INTO pendingPluginStorageDeletion VALUES (?)").run(name);
                    hasPendingPluginDeletions = true;
                    countWrite();
                }
                const remaining = Array.isArray(record.data)
                    ? record.data.filter((plugin) => (plugin as { name?: unknown })?.name !== name)
                    : null;
                const removedPluginCount = remaining ? (record.data as unknown[]).length - remaining.length : 0;
                // Capture only removed namespace keys, including earlier pending consents. Large
                // summaries use readback instead of growing the acknowledgement with stored data.
                const removedStorageKeys = (): string[] | null => {
                    if (!hasPendingPluginDeletions || !remaining) return [];
                    const installed = new Set(remaining.map((plugin) => (plugin as { name: string }).name));
                    const pending = new Set(
                        (db.prepare("SELECT name FROM pendingPluginStorageDeletion").all() as { name: string }[])
                            .map(({ name }) => name)
                            .filter((name) => !installed.has(name)),
                    );
                    if (!pending.size) return [];
                    const rows = db
                        .prepare(
                            "SELECT owned.key, owned.type FROM resources r, " +
                                "json_each(CASE WHEN json_type(r.data, '$._ownedPluginStorage') = 'object' " +
                                "THEN r.data ELSE '{}' END, '$._ownedPluginStorage') owned WHERE r.kind = ? AND r.id = ?",
                        )
                        .iterate(RESOURCE_KIND.pluginStorage, SINGLETON_RESOURCE_ID) as Iterable<{
                        key: string;
                        type: string;
                    }>;
                    const keys: string[] = [];
                    let bytes = 2;
                    for (const { key, type } of rows) {
                        if ((!key.includes("\u0000") && type !== "object") || !pending.has(key.split("\u0000", 1)[0]))
                            continue;
                        bytes += Buffer.byteLength(JSON.stringify(key), "utf8") + 1;
                        if (bytes > 16 * 1024) return null;
                        keys.push(key);
                    }
                    return keys;
                };
                const storageKeys = removedStorageKeys();
                if (removedPluginCount > 0) store.put(kind, SINGLETON_RESOURCE_ID, remaining, record.revision);
                const removedOwnedCount = reconcilePluginStorageInTransaction();
                const acknowledgement = (
                    kindName: string,
                    baseRevision: string | null,
                    removedKeys: string[] | null,
                ): PluginUninstallResult["plugins"] => {
                    const revision = revisionOf(kindName);
                    if (revision === null) return { state: "absent", revision };
                    if (revision === baseRevision) return { state: "unchanged", revision };
                    return { state: "changed", baseRevision: baseRevision!, revision, removedKeys };
                };
                return {
                    version: 1 as const,
                    epoch,
                    plugins: acknowledgement(RESOURCE_KIND.plugins, record.revision, [name]),
                    pluginStorage: acknowledgement(RESOURCE_KIND.pluginStorage, storageBase, storageKeys),
                    removedPluginCount,
                    removedOwnedCount,
                };
            });
        },
        checkpointWal: () => {
            assertOpen();
            if (!db.isTransaction) checkpointWal(db);
        },
        incrementalVacuum: (vacuumOptions?: VacuumOptions) =>
            incrementalVacuum(() => {
                try {
                    assertOpen();
                    return db;
                } catch {
                    return null;
                }
            }, vacuumOptions),
        /** The current database epoch. A restore replaces it. */
        epoch(): string {
            return epoch;
        },

        /** Committed writes since the store opened. */
        writeCount(): number {
            return writeCount;
        },
        durableWriteCount(): number {
            assertOpen();
            return Number((readDurableWrites.get() as { value: string } | undefined)?.value ?? 0);
        },
        /** The storage root beside data/resources.sqlite, for media lease guards. */
        storageDirectory(): string | null {
            return options.file === ":memory:" ? null : path.resolve(path.dirname(options.file), "..");
        },

        /**
         * Synchronous retention recheck on the writer's connection. A full recheck uses generic
         * needles. A targeted recheck uses asset key and inlay ID prefixes and encoded asset URLs.
         * Each needle is bound to an `instr` predicate, including JSON escape candidates. Lower
         * needles are searched in the row's ASCII-lowered text. When every one of them starts with
         * `/api/asset/` or `/sw/img/` (the lifecycle's encoded asset URLs, whose recognizer matches
         * those prefixes case-sensitively and only the hex after them in either case), a row is
         * lowered only if it holds one of the two prefixes as written, so large rows without an
         * asset URL are neither copied nor searched per needle; an escaped URL in JSON text is still
         * a candidate through the escape needles. The filter also applies to checkpoint pages,
         * including orphans. Missing tables or columns, invalid text, or a throwing visitor abort
         * the batch. Deletes follow in the same synchronous turn. The visitor's `variables` marks a
         * row that is plugin storage or a chat's variables as a whole; `allVariables` selects all of them.
         */
        readAssetReferenceText(
            filter: { needles: readonly string[]; lowerNeedles: readonly string[]; allVariables?: boolean },
            visit: (text: string, json: boolean, variables: boolean) => void,
        ): void {
            assertOpen();
            const columns: [string, string, boolean][] = [
                ["resources", "data", true],
                ["chatMetadata", "meta", true],
                ["messages", "data", true],
                ["memory_chapters", "data", true],
                ["chatRerollAttempts", "payload", true],
                ["chatCheckpoints", "name", false],
                ["chatCheckpoints", "preview", true],
                ["checkpointPages", "text", true],
            ];
            for (const table of [
                "memory_pages",
                "memory_events",
                "memory_threads",
                "memory_runs",
                "memory_facts",
                "memory_staged_pages",
                "memory_staged_events",
                "memory_staged_threads",
                "memory_staged_runs",
                "memory_staged_facts",
            ]) {
                columns.push([table, "data", true]);
                if (!table.endsWith("runs") && !table.endsWith("facts")) columns.push([table, "title", false]);
            }
            const lower = [...new Set(filter.lowerNeedles)];
            const urlPrefixed =
                lower.length > 0 &&
                lower.every((needle) => needle.startsWith("/api/asset/") || needle.startsWith("/sw/img/"));
            for (const [table, column, json] of columns) {
                const needles = [...new Set([...filter.needles, ...(json ? ["\\u", "\\/"] : [])])];
                const predicates = needles.map(() => `instr(${column}, ?) > 0`);
                if (lower.length) {
                    // LIMIT keeps SQLite from flattening this one-row subquery and evaluating
                    // lower() separately for every URL. No other row's text is retained.
                    const matches = lower.map(() => "instr(folded, ?) > 0").join(" OR ");
                    const folded = `EXISTS (SELECT 1 FROM (SELECT lower(${column}) AS folded LIMIT 1) WHERE ${matches})`;
                    // The prefixes are literals, so the bound values keep their order (needles, then lower).
                    predicates.push(
                        urlPrefixed
                            ? `((instr(${column}, '/api/asset/') > 0 OR instr(${column}, '/sw/img/') > 0) AND ${folded})`
                            : folded,
                    );
                }
                // Plugin storage and chat variables are told apart here: their text alone does not show it.
                const variables =
                    table === "resources"
                        ? `kind IN ('${RESOURCE_KIND.pluginStorage}', '${RESOURCE_KIND.globalChatVariables}')`
                        : table === "checkpointPages"
                          ? ["scriptstate", "GLGlobalVariables"]
                                .map(
                                    (field) =>
                                        `hash IN (SELECT json_extract(fields, '$.${field}') FROM chatCheckpoints)`,
                                )
                                .join(" OR ")
                          : "0";
                if (filter.allVariables) predicates.push(variables);
                const predicate = predicates.join(" OR ") || "0";
                const query = db.prepare(
                    `SELECT ${column} AS text, (${variables}) AS variables FROM ${table} WHERE ${predicate}`,
                );
                for (const row of query.iterate(...needles, ...lower)) {
                    if (typeof row.text !== "string") throw new Error(`Invalid reference text in ${table}.${column}`);
                    visit(row.text, json, row.variables === 1);
                }
            }
        },

        /** Cold checkpoint data: writes count toward snapshots without publishing chat changes. */
        checkpoints: {
            save(...args: Parameters<typeof checkpointTables.save>) {
                assertWritable();
                return transactionInScope(() => {
                    const result = checkpointTables.save(...args);
                    if (result) {
                        countWrite();
                    }
                    return result;
                });
            },
            list(...args: Parameters<typeof checkpointTables.list>) {
                assertOpen();
                return checkpointTables.list(...args);
            },
            rename(...args: Parameters<typeof checkpointTables.rename>) {
                assertWritable();
                return transactionInScope(() => {
                    const result = checkpointTables.rename(...args);
                    if (result) {
                        countWrite();
                    }
                    return result;
                });
            },
            delete(...args: Parameters<typeof checkpointTables.delete>) {
                assertWritable();
                return transactionInScope(() => {
                    const result = checkpointTables.delete(...args);
                    if (result) {
                        countWrite();
                        if (result.pagesRemoved > 0) {
                            countWrite();
                        }
                    }
                    return result;
                });
            },
            compose(...args: Parameters<typeof checkpointTables.compose>) {
                assertOpen();
                return checkpointTables.compose(...args);
            },
            /** An unlisted pin falls back to the head. A listed pin stays even if its record is gone. */
            cardForLoad(
                characterId: string,
                versionId?: string,
            ): { versionId?: string; card?: Pick<character, "globalLore"> } {
                const owner = store.readCharacter(characterId);
                if (!owner || owner.type === "group") return {};
                if (!versionId || !Array.isArray(owner.versions) || !owner.versions.some((v) => v?.id === versionId)) {
                    return { card: owner };
                }
                const pinned = overlayPinnedVersion(store, kinds.get(RESOURCE_KIND.characterVersions), owner, {
                    characterVersionId: versionId,
                });
                return { versionId, card: pinned.character };
            },
            readMemory(...args: Parameters<typeof checkpointTables.readMemory>) {
                assertOpen();
                return checkpointTables.readMemory(...args);
            },
            readPolicy(...args: Parameters<typeof checkpointTables.readPolicy>) {
                assertOpen();
                return checkpointTables.readPolicy(...args);
            },
            writePolicy(...args: Parameters<typeof checkpointTables.writePolicy>) {
                assertWritable();
                return transactionInScope(() => {
                    const changed = checkpointTables.writePolicy(...args);
                    if (changed) {
                        countWrite();
                    }
                    return changed;
                });
            },
            sweep() {
                assertWritable();
                return transactionInScope(() => {
                    const removed = checkpointTables.sweep();
                    if (removed > 0) {
                        countWrite();
                    }
                    return removed;
                });
            },
        },

        /**
         * Cold structured memory data: writes count toward snapshots without publishing chat changes;
         * the chat's own revision and the change feed do not move.
         */
        memory: {
            trashStats(...args: Parameters<typeof memoryTables.trashStats>) {
                assertOpen();
                return memoryTables.trashStats(...args);
            },
            pruneTrashedPages(...args: Parameters<typeof memoryTables.pruneTrashedPages>) {
                assertWritable();
                return transactionInScope(() => {
                    const removed = memoryTables.pruneTrashedPages(...args);
                    if (removed) countWrite();
                    return removed;
                });
            },
            pruneTrash(
                characterId: string,
                chatId: string,
                { epoch, ...options }: Parameters<typeof memoryTables.pruneTrash>[2] & { epoch: string | undefined },
            ) {
                assertWritable();
                assertEpochNow(epoch);
                return transactionInScope(() => {
                    const result = memoryTables.pruneTrash(characterId, chatId, options);
                    if (result && result.removed > 0) countWrite();
                    return result;
                });
            },
            /**
             * Commits `changes` whole (`memoryTables.write`, which owns the revision check) and returns
             * the memory revision token; another epoch, or none, is a `ResourceEpochError`. Anything
             * that escapes rolls the whole write back. `pruneRunPrompts`, passed by a commit that settles
             * a run, strips the prompts of the chat's runs that no retry can use in the same transaction.
             * A whole-memory clear uses `allowSceneRemoval` to remove the scene and `dropChapters` to
             * delete the chat's chapters in the same transaction. Inheritance copies eligible chapters
             * from `copyChaptersFromChatId` after writing the memory records. `automatic` as in `applyChanges`.
             */
            write(
                characterId: string,
                chatId: string,
                options: {
                    epoch: string | undefined;
                    baseRevision: string;
                    pruneRunPrompts?: boolean;
                    dropChapters?: boolean;
                    copyChaptersFromChatId?: string;
                    allowSceneRemoval?: boolean;
                    automatic?: boolean;
                },
                changes: MemoryChanges,
            ): string {
                assertWritable();
                assertEpochNow(options.epoch);
                return store.transaction(() => {
                    const { revision, wrote } = memoryTables.write(characterId, chatId, options.baseRevision, changes, {
                        pruneRunPrompts: options.pruneRunPrompts,
                        dropChapters: options.dropChapters,
                        allowSceneRemoval: options.allowSceneRemoval,
                    });
                    const copied =
                        options.copyChaptersFromChatId === undefined
                            ? 0
                            : memoryTables.chapters.copy(characterId, options.copyChaptersFromChatId, chatId);
                    if (wrote || copied > 0) {
                        countWrite();
                    }
                    if (wrote && !options.automatic) noteWithdrawal({ characterId, chatId });
                    return revision;
                });
            },
            appendRun(characterId: string, chatId: string, epoch: string | undefined, run: MemoryRun) {
                assertWritable();
                assertEpochNow(epoch);
                transactionInScope(() => {
                    memoryTables.appendRun(characterId, chatId, run);
                    countWrite();
                });
            },
            summarizeRuns(...args: Parameters<typeof memoryTables.summarizeRuns>) {
                assertOpen();
                return memoryTables.summarizeRuns(...args);
            },
            chapters: {
                list(...args: Parameters<typeof memoryTables.chapters.list>) {
                    assertOpen();
                    return memoryTables.chapters.list(...args);
                },
                claimedEventIds(...args: Parameters<typeof memoryTables.chapters.claimedEventIds>) {
                    assertOpen();
                    return memoryTables.chapters.claimedEventIds(...args);
                },
                add(characterId: string, chatId: string, epoch: string | undefined, chapter: MemoryChapter) {
                    assertWritable();
                    assertEpochNow(epoch);
                    transactionInScope(() => {
                        memoryTables.chapters.add(characterId, chatId, chapter);
                        countWrite();
                    });
                },
                replace(
                    characterId: string,
                    chatId: string,
                    epoch: string | undefined,
                    chapterId: string,
                    chapter: MemoryChapter,
                ) {
                    assertWritable();
                    assertEpochNow(epoch);
                    transactionInScope(() => {
                        memoryTables.chapters.replace(characterId, chatId, chapterId, chapter);
                        countWrite();
                    });
                },
                remove(characterId: string, chatId: string, epoch: string | undefined, ids: readonly string[]) {
                    assertWritable();
                    assertEpochNow(epoch);
                    return transactionInScope(() => {
                        const removed = memoryTables.chapters.remove(characterId, chatId, ids);
                        if (removed) countWrite();
                        return removed;
                    });
                },
            },
            readContents(...args: Parameters<typeof memoryTables.readContents>) {
                assertOpen();
                return memoryTables.readContents(...args);
            },
            /** Visit live events synchronously in storage order, holding one body at a time. */
            forEachEvent(characterId: string, chatId: string, visit: (event: MemoryEvent) => void) {
                assertOpen();
                const chat = chatTables.chatState(characterId, chatId);
                if (!chat) return;
                for (const { data } of memoryTables.rows(chat.seq, "events")) {
                    visit(JSON.parse(data) as MemoryEvent);
                }
            },
            readContentsHealth(...args: Parameters<typeof memoryTables.readContentsHealth>) {
                assertOpen();
                return memoryTables.readContentsHealth(...args);
            },
            readUnsupportedPages(...args: Parameters<typeof memoryTables.readUnsupportedPages>) {
                assertOpen();
                return memoryTables.readUnsupportedPages(...args);
            },
            readOverBudgetPages(...args: Parameters<typeof memoryTables.readOverBudgetPages>) {
                assertOpen();
                return memoryTables.readOverBudgetPages(...args);
            },
            readFileSummary(...args: Parameters<typeof memoryTables.readFileSummary>) {
                assertOpen();
                return memoryTables.readFileSummary(...args);
            },
            allowsAdoption(characterId: string, chatId: string) {
                assertOpen();
                return memoryTables.allowsAdoption(characterId, chatId);
            },
            readRevision(...args: Parameters<typeof memoryTables.readRevision>) {
                assertOpen();
                return memoryTables.readRevision(...args);
            },
            readRecordRevision(...args: Parameters<typeof memoryTables.readRecordRevision>) {
                assertOpen();
                return memoryTables.readRecordRevision(...args);
            },
            readKinds(...args: Parameters<typeof memoryTables.readKinds>) {
                assertOpen();
                return memoryTables.readKinds(...args);
            },
            readKindPage(...args: Parameters<typeof memoryTables.readKindPage>) {
                assertOpen();
                return memoryTables.readKindPage(...args);
            },
            countKind(...args: Parameters<typeof memoryTables.countKind>) {
                assertOpen();
                return memoryTables.countKind(...args);
            },
            readSceneParticipants(...args: Parameters<typeof memoryTables.readSceneParticipants>) {
                assertOpen();
                return memoryTables.readSceneParticipants(...args);
            },
            readRecord<K extends MemoryRecordKind>(characterId: string, chatId: string, kind: K, id: string) {
                assertOpen();
                return memoryTables.readRecord(characterId, chatId, kind, id);
            },
            /**
             * A chat's projection as a whole read would overlay it (`sealedMemoryProjection`), with its
             * memory revision, in one synchronous step. Missing chat: null. Under another algorithm no
             * memory table is read, so `revision` is null too. Events over `maxEventBytes` answer
             * `"tooLarge"` before any message is read. The chat's stored messages are the ones it
             * reconciles against, and a malformed record throws.
             */
            readProjection(
                characterId: string,
                chatId: string,
                maxEventBytes = Infinity,
            ): { revision: string | null; data: SealedHypaV3Data | null } | "tooLarge" | null {
                assertOpen();
                const stored = chatTables.chatRevision(characterId, chatId);
                if (stored === null) {
                    return null;
                }
                if (!storedChatProjects(characterId, chatId)) {
                    return { revision: null, data: null };
                }
                if (memoryTables.chatEventBytes(characterId, chatId) > maxEventBytes) {
                    return "tooLarge";
                }
                const seq = parseToken(stored)!.seq;
                const chat = chatTables.readChat(characterId, chatId)!;
                return { revision: memoryTables.revisionToken(seq), data: sealedMemoryProjection(seq, chat.data) };
            },
            /**
             * Per ref, in order, the memory revision of a chat a whole read projects
             * (`memoryTables.readProjectionRevisions`). Each ref resolves its stored mode, and
             * another algorithm answers null.
             */
            readProjectionRevisions(refs: readonly MemoryChatRef[]): (string | null)[] {
                assertOpen();
                return memoryTables.readProjectionRevisions(refs);
            },
            /**
             * The health entries of each chat's live records (`memoryTables.readHealth`), in request order,
             * no message read; null for a missing chat. A chat whose live pages, events, and runs exceed
             * `budgetBytes` answers `"unavailable"` without a scan or charge. After at least one entry,
             * the prefix stops before the chat whose charge would take the scan past the budget.
             */
            readHealth(refs: readonly MemoryChatRef[], budgetBytes?: number): (StructuredMemoryHealthEntry | null)[] {
                assertOpen();
                return memoryTables.readHealth(refs, budgetBytes);
            },
            /**
             * The chat's memory preset writer settings, from the stored preset collection in one row
             * read, every field filled; the defaults with no preset. For a reader with no job scope.
             */
            readWriterSettings(memoryPresetId?: unknown): StructuredMemorySettings {
                assertOpen();
                const row = selectOne.get(RESOURCE_KIND.hypaV3Presets, SINGLETON_RESOURCE_ID) as
                    { data: string } | undefined;
                const record: unknown = row ? JSON.parse(row.data) : undefined;
                const { items, selectedId } = isPlainObject(record) ? record : {};
                const preset = chatHypaV3Preset(
                    Array.isArray(items) ? (items as HypaV3Preset[]) : [],
                    typeof selectedId === "string" ? selectedId : undefined,
                    { memoryPresetId },
                );
                return normalizeStructuredMemorySettings(preset?.settings?.structured);
            },
            /**
             * A chat's rebuild (`memoryTables.rebuild`): a run that outlives a process, and its staged
             * records. Reads see only the live tables, a staged write publishes nothing, and `swap` alone
             * moves what a chat reads, by one memory revision. The writes count toward snapshots like a
             * memory write and take the epoch the same way.
             */
            rebuild: {
                /** Writes the run and its `seed` in one transaction; a chat that holds a run is refused. */
                begin(
                    characterId: string,
                    chatId: string,
                    { epoch: expected, ...run }: { epoch: string | undefined } & Parameters<RebuildTables["begin"]>[2],
                    seed: Parameters<RebuildTables["begin"]>[3],
                ): void {
                    assertWritable();
                    assertEpochNow(expected);
                    transactionInScope(() => {
                        memoryTables.rebuild.begin(characterId, chatId, run, seed);
                        countWrite();
                    });
                },
                /** What a writer reads and writes in place of `store.memory`. */
                staged: {
                    readContents(...args: Parameters<RebuildTables["readContents"]>) {
                        assertOpen();
                        return memoryTables.rebuild.readContents(...args);
                    },
                    readRecord<K extends MemoryRecordKind>(characterId: string, chatId: string, kind: K, id: string) {
                        assertOpen();
                        return memoryTables.rebuild.readRecord(characterId, chatId, kind, id);
                    },
                    /**
                     * `write` of `store.memory` on the staged set, `pruneRunPrompts` over the staged runs;
                     * `advance` moves the cursor with it.
                     */
                    write(
                        characterId: string,
                        chatId: string,
                        options: {
                            epoch: string | undefined;
                            baseRevision: string;
                            advance?: boolean;
                            pruneRunPrompts?: boolean;
                        },
                        changes: MemoryChanges,
                    ): string {
                        assertWritable();
                        assertEpochNow(options.epoch);
                        return transactionInScope(() => {
                            const { revision, wrote } = memoryTables.rebuild.write(
                                characterId,
                                chatId,
                                options.baseRevision,
                                changes,
                                { advance: options.advance, pruneRunPrompts: options.pruneRunPrompts },
                            );
                            if (wrote) {
                                countWrite();
                            }
                            return revision;
                        });
                    },
                },
                /** Moves the cursor past a window with nothing left to record. */
                advance(characterId: string, chatId: string, expected: string | undefined): void {
                    assertWritable();
                    assertEpochNow(expected);
                    transactionInScope(() => {
                        if (memoryTables.rebuild.advance(characterId, chatId)) {
                            countWrite();
                        }
                    });
                },
                status(...args: Parameters<RebuildTables["status"]>) {
                    assertOpen();
                    return memoryTables.rebuild.status(...args);
                },
                plan(...args: Parameters<RebuildTables["plan"]>) {
                    assertOpen();
                    return memoryTables.rebuild.plan(...args);
                },
                /** Keeps why the run stopped, or clears it with neither field. */
                noteStop(
                    characterId: string,
                    chatId: string,
                    { epoch: expected, ...stop }: { epoch: string | undefined; reason?: string; error?: string },
                ): void {
                    assertWritable();
                    assertEpochNow(expected);
                    transactionInScope(() => {
                        if (memoryTables.rebuild.noteStop(characterId, chatId, stop)) {
                            countWrite();
                        }
                    });
                },
                /**
                 * A run locks generation only while this chat's stored mode selects Structured Memory.
                 * Switching its algorithm away releases its lock without deleting the run.
                 */
                rebuilding(characterId: string, chatId: string): boolean {
                    assertOpen();
                    return (
                        memoryTables.rebuild.status(characterId, chatId) !== null &&
                        storedChatProjects(characterId, chatId)
                    );
                },
                /** Commits the run's `changes` whole and ends it, in one transaction; answers the live token. */
                swap(
                    characterId: string,
                    chatId: string,
                    options: { epoch: string | undefined; baseRevision: string },
                    changes: MemoryChanges,
                ): string {
                    assertWritable();
                    assertEpochNow(options.epoch);
                    return store.transaction(() => {
                        const { revision } = memoryTables.rebuild.swap(
                            characterId,
                            chatId,
                            options.baseRevision,
                            changes,
                        );
                        countWrite();
                        noteWithdrawal({ characterId, chatId });
                        return revision;
                    });
                },
                /** Ends the run with nothing written live. Whether the chat held one. */
                abandon(characterId: string, chatId: string, expected: string | undefined): boolean {
                    assertWritable();
                    assertEpochNow(expected);
                    return transactionInScope(() => {
                        const abandoned = memoryTables.rebuild.abandon(characterId, chatId);
                        if (abandoned) {
                            countWrite();
                        }
                        return abandoned;
                    });
                },
            },
        },

        /**
         * Throws `ResourceEpochError` unless `expected` is the current epoch. Call it in the same
         * synchronous block as the write it guards, with no await in between.
         */
        assertEpoch(expected: string | undefined): void {
            assertEpochNow(expected);
        },

        /** A record's current revision token, or null when it does not exist; its data is not read. */
        revisionOf(kind: ResourceKind, id: string): string | null {
            assertOpen();
            assertKind(kind);
            assertId(kind, id);
            const row = selectRevision.get(kind.name, id) as { seq: number; revision: number } | undefined;
            return row ? token(row.seq, row.revision) : null;
        },

        get<T>(kind: ResourceKind<T>, id: string): { revision: string; data: T } | null {
            assertOpen();
            assertKind(kind);
            assertId(kind, id);
            return readOne(kind, id) as { revision: string; data: T } | null;
        },

        /** The characters outside the Trash a tool can mean: the one with that exact id alone, else each with that name. */
        activeCharacters(idOrName: string): { id: string; type?: unknown }[] {
            assertOpen();
            if (selectRevision.get(RESOURCE_KIND.characters, idOrName) && !characterTrashed(idOrName)) {
                return [{ id: idOrName }];
            }
            const named = selectCharactersNamed.all(RESOURCE_KIND.characters, idOrName) as {
                id: string;
                type: unknown;
            }[];
            return named.filter(({ id }) => !characterTrashed(id));
        },
        /** A request's selected character or speaker. A missing pin stays distinct from an absent character. */
        readCharacterName(id: string, versionId?: string): { name: string | null; missingVersionId?: string } {
            assertOpen();
            const kind = kinds.get(RESOURCE_KIND.characters);
            if (!kind) throw new Error(`Unknown resource kind ${RESOURCE_KIND.characters}`);
            assertId(kind, id);
            const head = selectSearchCharacter.get(kind.name, id) as { name: string; type: unknown } | undefined;
            if (!head) return { name: null };
            if (!versionId || head.type === "group") return { name: head.name };
            const { pinned } = readPinnedName(id, versionId);
            return pinned.missingVersionId !== undefined
                ? { name: null, missingVersionId: pinned.missingVersionId }
                : { name: String(pinned.character.name) };
        },

        /** A character's stored record for chat admission, without its chats. */
        readCharacter(id: string) {
            assertOpen();
            const kind = kinds.get(RESOURCE_KIND.characters);
            if (!kind) {
                return null;
            }
            assertId(kind, id);
            return (readOne(kind, id)?.data ?? null) as
                Omit<character, "chats" | "chatPage"> | Omit<groupChat, "chats" | "chatPage"> | null;
        },

        /**
         * Read one committed state synchronously. Each kind's records follow creation order (`seq`),
         * preserving the character order from the old save file. `chats` includes all chat orders and
         * every chat's metadata and ordered messages. The alternative `chatSummaries` includes orders
         * and summaries with memoized last-message times, except for the boot's `skipChatCollections`.
         * `memoryProjection` is `readRefs`' (`ReadRefsOptions`) and concerns `chats`.
         */
        readKinds(
            kindList: readonly ResourceKind[],
            options: {
                chats?: boolean;
                chatSummaries?: boolean;
                skipChatCollections?: ReadonlySet<string>;
                memoryProjection?: boolean;
            } = {},
        ): {
            epoch: string;
            cursor: number;
            kinds: Record<string, StoredResource<unknown>[]>;
            chats?: ChatRecord[];
            chatSummaries?: ChatSummary[];
            chatOrders?: ChatOrderRecord[];
        } {
            assertOpen();
            const result: Record<string, StoredResource<unknown>[]> = Object.create(null);
            for (const kind of kindList) {
                assertKind(kind);
                result[kind.name] = readKind(kind);
            }
            if (options.chats && options.chatSummaries) {
                throw new TypeError("readKinds: chats and chatSummaries are exclusive");
            }
            if (options.chats) {
                const whole = chatTables.readAll();
                if (options.memoryProjection) {
                    for (const chat of whole.chats) {
                        overlayMemoryProjection(chat);
                    }
                }
                return { epoch, cursor: cursor(), kinds: result, ...whole };
            }
            if (options.chatSummaries) {
                return {
                    epoch,
                    cursor: cursor(),
                    kinds: result,
                    ...chatTables.readSummaries(options.skipChatCollections),
                };
            }
            return { epoch, cursor: cursor(), kinds: result };
        },

        /**
         * Named records, read in one synchronous call; a missing one has revision and data null.
         * `chats` names single chats (missing: revision and data null); `chatCollections` names
         * characters whose order and every chat are read (no order: null); `chatSummaryCollections`
         * names characters whose order and every chat's summary are read (with memoized last-message times).
         * `chatRows` reads named rows and metadata at exactly a revision, or answers moved with the current
         * revision (null when missing). Row reads always use stored metadata, without projection overlays.
         */
        readRefs(refs: readonly { kind: ResourceKind; id: string }[], options: ReadRefsOptions = {}) {
            assertOpen();
            return readNamed(refs, options);
        },

        /**
         * `readRefs` of what `budget` stored bytes cover, in one synchronous call, with the rest named in
         * `unanswered` (`ResourceReadRefsAnswer`; present only when something was left out). The entries
         * go in groups, each placed at its first mention in `refs`, `chats`, `chatSummaries`, `chatWindows`,
         * `chatRows`, `chatCollections`, `chatSummaryCollections` order. A character's record and its two
         * collection entries share a group because the client installs them together. Every other entry stands alone.
         * Groups are charged in that order and served until the first that would pass the
         * budget; it and every group after it are left unread, and later groups are not charged.
         * The first group is served whatever its size. Each list, served or left out, keeps its request order, so
         * re-sending `unanswered` finds the remaining groups in the same order. Every ref is checked
         * first: one left out still refuses the request. A read that overlays projections also charges
         * eligible chats' stored events, which is conservative: a projection holds less.
         * Charges are generally stored UTF-8 bytes before parsing: octet_length(data) for a
         * resource, meta plus message rows for a chat (two queries), order text plus separate chat-meta
         * and message aggregates for a whole collection, order text plus stored chatSummaries rows
         * for a summary collection (`data/chatStore.ts` chatBytes/collectionBytes/collectionSummaryBytes).
         * A named summary charges its serialized JSON size. A window is planned against the remaining budget.
         * A row read charges the named rows (all rows for a history digest) and the UTF-8 bytes of
         * each distinct requested metadata field's `json_quote` value (four bytes for an absent field).
         * A moved answer costs zero and is never deferred for its requested rows' size. Projection reads add
         * memory_events bytes. A chat or collection is never split; the character group is read in this synchronous
         * call, but separate continuation rounds share no snapshot.
         * `routes/resources.ts` deduplicates each request and calls this method for `continue: true` or a
         * nonempty `chatWindows` list. Other route reads and internal `readRefs` calls are unbudgeted.
         */
        readRefsWithinBudget(
            refs: readonly { kind: ResourceKind; id: string }[],
            options: ReadRefsOptions,
            budget: number,
        ): ReturnType<typeof readNamed> & { unanswered?: ResourceReadEntries } {
            assertOpen();
            for (const { kind, id } of refs) {
                assertKind(kind);
                assertId(kind, id);
            }
            const {
                chats = [],
                chatWindows = [],
                chatRows = [],
                chatCollections = [],
                chatSummaryCollections = [],
                chatSummaries = [],
            } = options;
            const overlaying = overlaysMemoryProjection(options);
            let charged = 0;
            const windowPlans = new Map<object, ReturnType<typeof chatTables.planWindow>>();
            const groups: ReadGroup[] = [];
            const characterGroups = new Map<string, ReadGroup>();
            /** The group of the entry that costs `charge`: its character's when it has one, else a new one. */
            const groupOf = (characterId: string | null, charge: () => number) => {
                let group = characterId === null ? undefined : characterGroups.get(characterId);
                if (!group) {
                    group = { charges: [], served: false };
                    groups.push(group);
                    if (characterId !== null) {
                        characterGroups.set(characterId, group);
                    }
                }
                group.charges.push(charge);
                return group;
            };
            const refGroups = refs.map(({ kind, id }) =>
                groupOf(isCharacterKind(kind) ? id : null, () => {
                    const row = selectRecordBytes.get(kind.name, id) as { bytes: number } | undefined;
                    return row?.bytes ?? 0;
                }),
            );
            const chatGroups = chats.map(({ characterId, id }) =>
                groupOf(
                    null,
                    () =>
                        chatTables.chatBytes(characterId, id) +
                        (overlaying ? memoryTables.chatEventBytes(characterId, id) : 0),
                ),
            );
            const cachedNamedSummaries = new Array<ChatSummary | { characterId: string; id: string; revision: null }>(
                chatSummaries.length,
            );
            const namedSummaryGroups = chatSummaries.map(({ characterId, id }, index) =>
                groupOf(null, () => {
                    const summary = chatTables.readChatSummary(characterId, id);
                    cachedNamedSummaries[index] = summary ?? { characterId, id, revision: null };
                    return Buffer.byteLength(JSON.stringify(summary));
                }),
            );
            const windowGroups = chatWindows.map((request) =>
                groupOf(null, () => {
                    const plan = chatTables.planWindow(request, Math.max(0, budget - charged));
                    windowPlans.set(request, plan);
                    return plan.bytes;
                }),
            );
            const rowGroups = chatRows.map((request) => groupOf(null, () => chatTables.rowsBytes(request)));
            const collectionGroups = chatCollections.map((characterId) =>
                groupOf(
                    characterId,
                    () =>
                        chatTables.collectionBytes(characterId) +
                        (overlaying ? memoryTables.characterEventBytes(characterId) : 0),
                ),
            );
            const summaryGroups = chatSummaryCollections.map((characterId) =>
                groupOf(characterId, () => chatTables.collectionSummaryBytes(characterId)),
            );

            for (const group of groups) {
                const charge = group.charges.reduce((bytes, chargeOf) => bytes + chargeOf(), 0);
                if (group !== groups[0] && charged + charge > budget) {
                    break;
                }
                charged += charge;
                group.served = true;
            }

            const fates = <T>(list: readonly T[], listGroups: readonly ReadGroup[]) => [
                list.filter((_, index) => listGroups[index].served),
                list.filter((_, index) => !listGroups[index].served),
            ];
            const [servedRefs, leftRefs] = fates(refs, refGroups);
            const [servedChats, leftChats] = fates(chats, chatGroups);
            const [servedWindows, leftWindows] = fates(chatWindows, windowGroups);
            const [servedRows, leftRows] = fates(chatRows, rowGroups);
            const [, leftNamedSummaries] = fates(chatSummaries, namedSummaryGroups);
            const [servedCollections, leftCollections] = fates(chatCollections, collectionGroups);
            const [servedSummaries, leftSummaries] = fates(chatSummaryCollections, summaryGroups);
            const read = readNamed(
                servedRefs,
                {
                    chats: servedChats,
                    chatRows: servedRows,
                    chatCollections: servedCollections,
                    chatSummaryCollections: servedSummaries,
                },
                overlaying,
            );
            if (options.chatSummaries !== undefined)
                read.chatSummaries = cachedNamedSummaries.filter((_, index) => namedSummaryGroups[index].served);
            if (options.chatWindows !== undefined)
                read.chatWindows = servedWindows.map((request) => windowPlans.get(request)!.read());
            if (groups.every((group) => group.served)) {
                return read;
            }
            return {
                ...read,
                unanswered: {
                    refs: leftRefs.map(({ kind, id }) => ({ kind: kind.name, id })),
                    chats: leftChats,
                    ...(options.chatWindows !== undefined ? { chatWindows: leftWindows } : {}),
                    ...(options.chatSummaries !== undefined ? { chatSummaries: leftNamedSummaries } : {}),
                    chatRows: leftRows,
                    chatCollections: leftCollections,
                    chatSummaryCollections: leftSummaries,
                },
            };
        },

        /**
         * Normalizes `input` with the kind's normalizer and stores it. `baseRevision` null creates the
         * record and conflicts if it exists; a token updates it and conflicts unless it is current.
         * Returns the new token and the data as stored. Creating a character also creates its empty
         * chat order, in the same transaction. A stored character keeps its trash mark and its version
         * list, unless the caller changes its versions (`versionChange`).
         */
        put<T>(
            kind: ResourceKind<T>,
            id: string,
            input: unknown,
            baseRevision: string | null,
            { versionChange = false } = {},
        ) {
            assertWritable();
            assertKind(kind);
            assertId(kind, id);
            const normalized = normalizeWriteInput(kind, input, id);
            const prepared = isCharacterKind(kind) ? null : serialize(normalized);
            return publishing(() =>
                atomically(() => {
                    const { text, stored } =
                        prepared ??
                        serialize(
                            isPlainObject(normalized)
                                ? withServerFields(normalized, {
                                      trashTime: ownCharacterTrashTime(id, normalized.trashTime),
                                      versions: versionChange
                                          ? normalized.versions
                                          : ownCharacterVersions(id, normalized.versions),
                                  })
                                : normalized,
                        );
                    if (kind.name === RESOURCE_KIND.characterVersions) {
                        assertCharacterVersionOwner(isPlainObject(stored) ? stored.characterId : undefined);
                    }
                    let seq: number;
                    let revision: number;
                    if (baseRevision === null) {
                        const result = insert.run(kind.name, id, kind.schemaVersion, text);
                        if (result.changes === 0) {
                            conflict(kind, id);
                        }
                        seq = Number(result.lastInsertRowid);
                        revision = 1;
                        if (isCharacterKind(kind)) {
                            const order = chatTables.createOrder(id);
                            if (order !== null) {
                                recordOrder(id, order);
                            }
                        }
                    } else {
                        const base = parseToken(baseRevision);
                        if (!base) {
                            conflict(kind, id);
                        }
                        noteWithdrawal(
                            withdrawalOfRecord(
                                kind.name,
                                id,
                                wholeChange(kind, id, () => stored),
                            ),
                        );
                        revision = nextRevision(base.revision, 1);
                        if (
                            update.run(kind.schemaVersion, text, kind.name, id, base.seq, base.revision).changes === 0
                        ) {
                            conflict(kind, id);
                        }
                        seq = base.seq;
                    }
                    countWrite();
                    recordResource(kind.name, id, token(seq, revision));
                    return { revision: token(seq, revision), data: stored as T };
                }),
            );
        },

        /**
         * Deletes the record if `baseRevision` is current; a missing record is a conflict. Deleting a
         * character also deletes its chats, their messages, its chat order, and its version snapshots, in
         * the same transaction. `automatic` as in `applyChanges`.
         */
        delete(
            kind: ResourceKind,
            id: string,
            baseRevision: string,
            options: Pick<ApplyChangesOptions, "automatic"> = {},
        ): void {
            assertWritable();
            assertKind(kind);
            assertId(kind, id);
            assertDeletable(kind);
            publishing(() =>
                atomically(() => {
                    // Before the revision check: a refusal for a generating message reads as "retry
                    // after the job", not as a stale view.
                    if (isCharacterKind(kind) && chatTables.characterLocked(id)) {
                        conflict(kind, id, "generating");
                    }
                    const base = parseToken(baseRevision);
                    if (!base || currentToken(kind, id) !== baseRevision) conflict(kind, id);
                    if (isCharacterKind(kind) && characterTrashed(id)) conflict(kind, id, "useCharacterTrash");
                    if (remove.run(kind.name, id, base.seq, base.revision).changes === 0) {
                        conflict(kind, id);
                    }
                    if (!options.automatic) noteWithdrawal(withdrawalOfRecord(kind.name, id, null));
                    if (isCharacterKind(kind)) {
                        recordCharacterCascade(id, chatTables.deleteCharacter(id));
                        deleteCharacterVersions(id);
                    }
                    countWrite();
                    recordResource(kind.name, id, null);
                }),
            );
        },

        /** Chat collection claims need no resource revision scan. */
        listChatRevisions() {
            assertOpen();
            return chatTables.listRevisions();
        },

        /**
         * Every record's, chat's, and chat order's revision, without data, in one synchronous read:
         * what a client reconciles against after it (re)connects to the live-update socket.
         */
        listRevisions(): ResourceRevisionListing {
            assertOpen();
            const resources = (selectRevisions.all() as { kind: string; id: string; seq: number; revision: number }[])
                .filter((row) => kinds.has(row.kind))
                .map((row) => ({ kind: row.kind, id: row.id, revision: token(row.seq, row.revision) }));
            return { epoch, resources, ...chatTables.listRevisions() };
        },

        /** Committed high-water cursor, including pruned rows; zero before the first logged write. */
        cursor,

        /**
         * Bounded reconnect replay, coalesced to the last revision or tombstone per key. Retained
         * base-dependent payloads accompany only keys written once in this interval. Coverage starts at MIN(cursor) - 1, or the high-water cursor when empty.
         * Invalid or uncovered bounds expire; a different epoch returns this epoch without changes.
         */
        listChanges(since: number, until: number, requestedEpoch: string = epoch): ResourceChangesSince {
            const high = cursor();
            if (requestedEpoch !== epoch) return { epoch, cursor: high };
            const { oldest } = selectChangeFloor.get() as { oldest: number | null };
            const floor = oldest === null ? high : oldest - 1;
            if (
                !Number.isSafeInteger(since) ||
                !Number.isSafeInteger(until) ||
                since < floor ||
                since > until ||
                until > high
            ) {
                return { epoch, cursor: high, expired: true };
            }
            const changes = changeAccumulator();
            const rows = selectChanges.all(since, until) as (ChangeLogRow & { cursor: number })[];
            const counts = new Map<string, number>();
            for (const row of rows) {
                const key = replayKey(row.kind, row.characterId, row.id);
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
            for (const { cursor, kind, characterId, id, revision } of rows) {
                const retained = replayPayloads.get(cursor);
                const payload = retained ? JSON.parse(retained.text) : undefined;
                const once = counts.get(replayKey(kind, characterId, id)) === 1;
                if (kind === "chats" && characterId !== null) {
                    const exact = payload?.revision === revision ? (payload as ChangeSet["chats"][number]) : undefined;
                    changes.chats.set(JSON.stringify([characterId, id]), {
                        ...(once
                            ? exact
                            : exact
                              ? {
                                    ...(exact.summary ? { summary: exact.summary } : {}),
                                    ...(exact.trashedAt !== undefined ? { trashedAt: exact.trashedAt } : {}),
                                }
                              : {}),
                        characterId,
                        id,
                        revision,
                    });
                } else if (kind === "chatOrders" && characterId !== null) {
                    changes.chatOrders.set(characterId, { characterId, revision });
                } else {
                    changes.resources.set(JSON.stringify([kind, id]), {
                        ...(once && payload?.revision === revision ? payload : {}),
                        kind,
                        id,
                        revision,
                    });
                }
            }
            return {
                epoch,
                cursor: until,
                changes: { ...budgetedEntries(changes), chatOrders: [...changes.chatOrders.values()] },
            };
        },

        /**
         * One chat (missing: revision and data null, as in `readRefs`) with its source generation,
         * read in one synchronous call: a snapshot of the chat and the generation it belongs to.
         * A job can supply an empty map to capture the same read's message JSON by id for its patch baseline.
         * It may hand off a detached, unchanged chatMeta read from this operation to skip rereading the metadata.
         */
        readChatSource(
            characterId: string,
            id: string,
            messageTexts?: Map<string, string>,
            metadata?: ChatRecord | null,
        ): ChatRead & { sourceGeneration: number } {
            assertOpen();
            return {
                ...readChatOrMissing(characterId, id, messageTexts, metadata),
                sourceGeneration: sourceGenerationOf(characterId, id),
            };
        },

        /**
         * A chat's source generation (no row is read; a missing chat has one too): equal values in
         * one epoch mean no write trashed the chat, deleted it, replaced it whole, or deleted its character in
         * between. Process memory, compared only for equality; `replaceAll` gives every chat a new
         * one, without a notice (the `epoch` feed event is that signal).
         */
        chatSourceGeneration(characterId: string, id: string): number {
            assertOpen();
            return sourceGenerationOf(characterId, id);
        },

        /**
         * Calls `listener` with a `ChatInvalidation` for every chat a committed write trashed, deleted,
         * replaced whole, or deleted with its character: once per chat and transaction, after the
         * transaction committed and its change was published, never for a rolled-back one (see
         * `deliverInvalidations`). Returns the removal.
         */
        onChatInvalidated(listener: (notice: ChatInvalidation) => void): () => void {
            assertOpen();
            invalidationListeners.add(listener);
            return () => {
                invalidationListeners.delete(listener);
            };
        },

        /**
         * Calls `listener` with a `MessagesChanged` for every chat a committed write retracted or rewrote
         * messages of: once per chat and transaction, after the transaction committed and its change was
         * published, never for a rolled-back one, and through the same queue as `onChatInvalidated`
         * (`deliverInvalidations`). Returns the removal.
         */
        onMessagesChanged(listener: (notice: MessagesChanged) => void): () => void {
            assertOpen();
            messageChangeListeners.add(listener);
            return () => {
                messageChangeListeners.delete(listener);
            };
        },

        /**
         * How many withdrawals have been committed: equal counts mean that nothing a request may carry was taken
         * back in between (`withdrawals.ts`). Read it in the synchronous step that reads the request's sources.
         */
        withdrawals(): number {
            assertOpen();
            return withdrawalCount;
        },

        /**
         * Calls `listener` with every `Withdrawal` of a committed write, after its change was published and through
         * the same queue as `onChatInvalidated` (`deliverInvalidations`). Returns the removal.
         */
        onWithdrawn(listener: (withdrawal: Withdrawal) => void): () => void {
            assertOpen();
            withdrawalListeners.add(listener);
            return () => {
                withdrawalListeners.delete(listener);
            };
        },

        /** A chat's revision token, or null when it does not exist (its messages are not read). */
        chatRevision(characterId: string, id: string, options?: { ignoreMemoryReceipts?: true }): string | null {
            assertOpen();
            return chatTables.chatRevision(characterId, id, options);
        },

        /** Server retention candidates carry both the exact revision and the scanned trash mark. */
        expiredTrashedCharacters(at: number) {
            assertOpen();
            const rows = selectCharacterTrash.all(RESOURCE_KIND.characters) as {
                id: string;
                seq: number;
                revision: number;
                trashTime: unknown;
            }[];
            return rows
                .flatMap((row) => {
                    return isCharacterTrashExpired(row, at)
                        ? [
                              {
                                  characterId: row.id,
                                  revision: token(row.seq, row.revision),
                                  trashTime: row.trashTime as number,
                              },
                          ]
                        : [];
                })
                .sort((a, b) => a.trashTime - b.trashTime);
        },

        /**
         * Incarnation, exact delete revision, membership, ownership and cascade (the chats, the chat
         * order, and the version snapshots) share one transaction.
         */
        changeCharacterTrash(
            action: CharacterTrashAction,
            { characterId, revision }: CharacterTrashRequest,
            expectedEpoch: string | undefined,
            characterHeld: (characterId: string) => boolean,
            purge?: { trashTime: number; now: number },
        ): CharacterTrashResult {
            return store.transaction((): CharacterTrashResult => {
                assertEpochNow(expectedEpoch);
                const kind = kinds.get(RESOURCE_KIND.characters);
                if (!kind) return { error: "stale", revision: null };
                assertId(kind, characterId);
                const row = selectOne.get(kind.name, characterId) as
                    { seq: number; revision: number; data: string } | undefined;
                if (!row) return { error: "stale", revision: null };
                const data = JSON.parse(row.data) as Record<string, unknown>;
                const trashTime = isValidCharacterTrashTime(data.trashTime) ? data.trashTime : null;
                const current = token(row.seq, row.revision);
                const refused = (error: CharacterTrashConflict["error"]): CharacterTrashConflict => ({
                    error,
                    revision: current,
                    trashTime,
                });
                const base = parseToken(revision);
                if (
                    !base ||
                    base.seq !== row.seq ||
                    base.revision > row.revision ||
                    (action === "delete" && revision !== current)
                ) {
                    return refused("stale");
                }
                if (action === "delete" && trashTime === null) return refused("notTrashed");
                if (
                    action === "delete" &&
                    purge &&
                    (trashTime !== purge.trashTime || !isCharacterTrashExpired(data, purge.now))
                )
                    return refused("stale");
                if (
                    (action === "trash" && trashTime !== null) ||
                    (action === "restore" && (!Object.hasOwn(data, "trashTime") || data.trashTime === 0))
                ) {
                    return { characterId, revision: current, trashTime, data };
                }
                if (action !== "restore" && (characterHeld(characterId) || chatTables.characterLocked(characterId))) {
                    return refused("generating");
                }
                if (action !== "restore") noteWithdrawal({ characterId });
                if (action === "delete") {
                    remove.run(kind.name, characterId, row.seq, row.revision);
                    recordCharacterCascade(characterId, chatTables.deleteCharacter(characterId));
                    deleteCharacterVersions(characterId);
                    recordResource(kind.name, characterId, null);
                    countWrite();
                    return { characterId, revision: current, trashTime, deleted: true };
                }
                if (action === "trash") data.trashTime = now();
                else delete data.trashTime;
                const next = token(row.seq, nextRevision(row.revision, 1));
                update.run(kind.schemaVersion, serialize(data).text, kind.name, characterId, row.seq, row.revision);
                recordResource(kind.name, characterId, next);
                countWrite();
                return {
                    characterId,
                    revision: next,
                    trashTime: action === "trash" ? (data.trashTime as number) : null,
                    data,
                };
            });
        },

        /**
         * The card of character `sourceChaId` becomes the head card of `targetChaId`, whose displaced
         * card is kept as a new snapshot (`replaceHeadCard`); the fences, the snapshot, the head, and
         * the target's chats share one transaction. A refusal is answered before any write. Nothing
         * of the source is written: its record, chats, and snapshots stay as they are.
         */
        mergeCharacterVersion(
            request: CharacterVersionMergeRequest,
            expectedEpoch: string | undefined,
            characterHeld: (characterId: string) => boolean,
        ): CharacterVersionMergeAnswer | CharacterVersionMergeRefusal {
            const { targetChaId, sourceChaId } = request;
            return store.transaction((): CharacterVersionMergeAnswer | CharacterVersionMergeRefusal => {
                assertEpochNow(expectedEpoch);
                const heads = versionHeads(
                    [
                        { characterId: targetChaId, revision: request.targetRevision },
                        { characterId: sourceChaId, revision: request.sourceRevision },
                    ],
                    true,
                );
                if ("error" in heads) return heads;
                const [target, source] = heads;
                const chats = chatTables.cardChats(targetChaId);
                if (
                    versionChangeHeld(targetChaId, chats, characterHeld) ||
                    versionChangeHeld(sourceChaId, chatTables.cardChats(sourceChaId), characterHeld)
                ) {
                    return { error: "generating" };
                }
                return replaceHeadCard(
                    targetChaId,
                    target,
                    chats,
                    extractCardSnapshot(source.data as CharacterCardSnapshot),
                    request,
                );
            });
        },

        /**
         * Snapshot `versionId` of a character becomes its head card, and the displaced head card is
         * kept as a new snapshot (`replaceHeadCard`), in one transaction. The promoted snapshot must
         * be listed in the character's `versions` and its record must name the character. It stays,
         * with the chats pinned to it. A refusal is answered before any write.
         */
        activateCharacterVersion(
            request: CharacterVersionActivateRequest,
            expectedEpoch: string | undefined,
            characterHeld: (characterId: string) => boolean,
        ): CharacterVersionActivateAnswer | CharacterVersionActivateRefusal {
            const { characterId, versionId } = request;
            return store.transaction((): CharacterVersionActivateAnswer | CharacterVersionActivateRefusal => {
                assertEpochNow(expectedEpoch);
                const heads = versionHeads([{ characterId, revision: request.revision }], true);
                if ("error" in heads) return heads;
                const [head] = heads;
                const chats = chatTables.cardChats(characterId);
                if (versionChangeHeld(characterId, chats, characterHeld)) return { error: "generating" };
                const versionsKind = kinds.get(RESOURCE_KIND.characterVersions)!;
                assertId(versionsKind, versionId);
                const row = listedVersions(head).some((entry) => entry.id === versionId)
                    ? (selectOne.get(versionsKind.name, versionId) as { data: string } | undefined)
                    : undefined;
                const promoted = row && (JSON.parse(row.data) as { characterId: unknown; card: CharacterCardSnapshot });
                if (!promoted || promoted.characterId !== characterId) {
                    return { error: "characterVersionGone", versionId };
                }
                return replaceHeadCard(characterId, head, chats, promoted.card, request);
            });
        },

        /**
         * Removes snapshot `versionId` from a character's `versions` and deletes its record, in one
         * transaction, unless a chat of the character (a trashed one included) names it. A listed
         * snapshot whose record is missing or names another character only leaves the list: the
         * record of another character is never deleted. Jobs do not fence it, since a snapshot no chat
         * names is read by none.
         */
        deleteCharacterVersion(
            { characterId, versionId, revision }: CharacterVersionDeleteRequest,
            expectedEpoch: string | undefined,
        ): CharacterVersionDeleteAnswer | CharacterVersionDeleteRefusal {
            return store.transaction((): CharacterVersionDeleteAnswer | CharacterVersionDeleteRefusal => {
                assertEpochNow(expectedEpoch);
                const heads = versionHeads([{ characterId, revision }], false);
                if ("error" in heads) return heads;
                const [head] = heads;
                const versionsKind = kinds.get(RESOURCE_KIND.characterVersions)!;
                assertId(versionsKind, versionId);
                const versions = listedVersions(head);
                if (!versions.some((entry) => entry.id === versionId)) {
                    return { error: "characterVersionGone", versionId };
                }
                const chatCount = chatTables
                    .cardChats(characterId)
                    .filter((chat) => chat.characterVersionId === versionId).length;
                if (chatCount > 0) return { error: "versionInUse", chatCount };
                const written = store.put(
                    head.kind,
                    characterId,
                    { ...head.data, versions: versions.filter((entry) => entry.id !== versionId) },
                    head.revision,
                    { versionChange: true },
                );
                const row = selectOne.get(versionsKind.name, versionId) as
                    { seq: number; revision: number; data: string } | undefined;
                if (row && (JSON.parse(row.data) as { characterId: unknown }).characterId === characterId) {
                    store.delete(versionsKind, versionId, token(row.seq, row.revision));
                }
                return { characterId, revision: written.revision };
            });
        },

        /** Revision and trash mark without reading metadata, the projection, or messages. */
        chatTrashState(characterId: string, id: string) {
            assertOpen();
            const row = chatTables.chatState(characterId, id);
            return row && { revision: token(row.seq, row.revision), trashedAt: row.trashedAt };
        },

        /** Expired trash marks and their revision tokens, with the oldest marks first. */
        expiredTrashedChats(cutoff: number) {
            assertOpen();
            return chatTables.expiredTrashedChats(cutoff).map(({ characterId, id, seq, revision, trashedAt }) => ({
                characterId,
                id,
                revision: token(seq, revision),
                trashedAt,
            }));
        },

        /** The request's incarnation, admission checks, mutation and answer share one write transaction. */
        changeChatTrash(
            action: ChatTrashAction,
            { characterId, chatId, revision }: ChatTrashRequest,
            expectedEpoch: string | undefined,
            chatHeld: (characterId: string, id: string) => boolean,
            purge?: { trashedAt: number; cutoff: number },
        ): ChatTrashAnswer | ChatTrashConflict {
            return store.transaction((): ChatTrashAnswer | ChatTrashConflict => {
                assertEpochNow(expectedEpoch);
                const row = chatTables.chatState(characterId, chatId);
                if (!row) return { error: "stale", revision: null };
                const current = token(row.seq, row.revision);
                const conflict = (error: ChatTrashConflict["error"]): ChatTrashConflict => ({
                    error,
                    revision: current,
                    trashedAt: row.trashedAt,
                });
                const base = parseToken(revision);
                if (
                    !base ||
                    base.seq !== row.seq ||
                    base.revision > row.revision ||
                    (action === "delete" && revision !== current)
                ) {
                    return conflict("stale");
                }
                if (action === "delete" && row.trashedAt === null) return conflict("notTrashed");
                if (
                    action === "delete" &&
                    purge &&
                    !(row.trashedAt === purge.trashedAt && row.trashedAt <= purge.cutoff)
                ) {
                    return conflict("stale");
                }

                const readAnswer = (): ChatTrashAnswer => {
                    const summary = chatTables.readChatSummary(characterId, chatId)!;
                    return {
                        characterId,
                        id: chatId,
                        revision: summary.revision,
                        trashedAt: summary.trashedAt ?? null,
                        summary,
                    };
                };
                if (
                    (action === "trash" && row.trashedAt !== null) ||
                    (action === "restore" && row.trashedAt === null)
                ) {
                    return readAnswer();
                }
                if (action !== "restore" && chatHeld(characterId, chatId)) return conflict("generating");
                if (action === "trash" && !chatTables.hasOtherActiveChat(characterId, chatId)) {
                    return conflict("lastActiveChat");
                }

                if (action !== "restore") noteWithdrawal({ characterId, chatId });
                let answer: ChatTrashAnswer;
                if (action === "delete") {
                    answer = readAnswer();
                    const order = chatTables.deleteChat(characterId, chatId, row.seq);
                    recordChat({ characterId, id: chatId, revision: null });
                    if (order !== null) recordOrder(characterId, order);
                    recordInvalidation(characterId, chatId);
                } else {
                    chatTables.setTrashedAt(row.seq, row.revision, action === "trash" ? Date.now() : null);
                    answer = readAnswer();
                    recordChat(answer);
                    if (action === "trash") recordInvalidation(characterId, chatId, false);
                }
                countWrite();
                return answer;
            });
        },

        /**
         * Whether a generation job owns any of the chat's `messageIds`: a write of one without that
         * job's token conflicts with `reason: "generating"`. For a caller with another write to make
         * first, in the same synchronous step.
         */
        messagesLocked(characterId: string, chatId: string, messageIds: readonly string[]): boolean {
            assertOpen();
            return chatTables.messagesLocked(characterId, chatId, messageIds);
        },

        /** One page in transcript order, offset from the newest message. No metadata is read. */
        readRecentMessages(characterId: string, chatId: string, count: number, offset: number): Message[] | null {
            assertOpen();
            return chatTables.readRecentMessages(characterId, chatId, count, offset);
        },

        /** A chat's stored messages among `messageIds`, by id, read by point lookups (`chatTables.readMessagesById`). */
        readMessagesById(characterId: string, chatId: string, messageIds: readonly string[]): Map<string, Message> {
            assertOpen();
            return chatTables.readMessagesById(characterId, chatId, messageIds);
        },

        /** The eligible nonblank tail, stopping at a history reset or the requested number of texts. */
        readRecentHistory(characterId: string, chatId: string, limit: number) {
            assertOpen();
            return chatTables.readRecentHistory(characterId, chatId, limit);
        },

        /** The current indexes of named messages without their bodies. */
        readMessageIndexes(characterId: string, chatId: string, messageIds: ReadonlySet<string>): Map<string, number> {
            assertOpen();
            return chatTables.readMessageIndexes(characterId, chatId, messageIds);
        },

        /** Stored evidence by relative transcript index, or null for a missing chat or a rejected reset. */
        readMessageEvidence(
            characterId: string,
            chatId: string,
            messageIds: readonly string[],
            rejectResetFrom?: "first" | "start",
        ): Map<number, Message> | null {
            assertOpen();
            return chatTables.readMessageEvidence(characterId, chatId, messageIds, rejectResetFrom);
        },

        /** How many of a chat's messages have the user role, or null when it does not exist (no message row read). */
        countUserTurns(characterId: string, id: string): number | null {
            assertOpen();
            return chatTables.countUserTurns(characterId, id);
        },

        /** A chat's summary (listed fields, revision, and memoized last-message time), or null when it does not exist. */
        chatSummary(characterId: string, id: string): ChatSummary | null {
            assertOpen();
            return chatTables.readChatSummary(characterId, id);
        },

        /** A chat's metadata and revision with an empty `message` list (its messages are not read), or null when it does not exist. */
        chatMeta(characterId: string, id: string): ChatRecord | null {
            assertOpen();
            return chatTables.readChatMeta(characterId, id);
        },

        /**
         * One page of a message search (`shared/messageSearch.ts`): literal matching over each message's text
         * (`$.data`), chats by `seq` descending and messages by position descending, in synchronous
         * batches (`chatTables.searchBatch`) with `yieldTurn` between them, on this store's one
         * connection. Every scope skips trashed and group-owned chats. Naming a group returns an
         * empty page. Without ids it also skips trashed characters (`trashTime`) and the playground.
         * A missing named character or chat in an eligible scope returns `notFound`. The page ends
         * after the row that reaches `limit` hits or `budgetBytes` (`next` is that row), or at the
         * end (`next` null). Before the first batch and after every
         * yield it checks, in order: `signal` (throws its reason), the store being open
         * (`ResourceStoreClosedError`), the epoch (`MessageSearchEpochError` once a restore replaced
         * the data), and `between` (the route's maintenance gate). A head's eligibility and name are
         * read once per page, and each chat's labels are resolved on its first hit. Refuses to start
         * inside a store transaction.
         */
        async searchMessages(
            request: {
                query: string;
                characterId?: string;
                chatId?: string;
                cursor: MessageSearchPosition | null;
                limit: number;
            },
            options: MessageSearchLimits & { signal?: AbortSignal; between?: () => void },
        ): Promise<MessageSearchOutcome> {
            if (db.isTransaction) {
                throw new Error("A message search cannot run inside a transaction");
            }
            const check = () => {
                assertOpen();
                options.between?.();
                options.signal?.throwIfAborted();
            };
            check();
            const startEpoch = epoch;
            const characters = new Map<string, { name: string; trashed: boolean; group: boolean } | null>();
            /** The character's search fields and what reading them cost (0 once cached). */
            const character = (id: string) => {
                const cached = characters.get(id);
                if (cached !== undefined) {
                    return { info: cached, bytes: 0 };
                }
                const row = selectSearchCharacter.get(RESOURCE_KIND.characters, id) as
                    { name: unknown; trashTime: unknown; type: unknown; bytes: number } | undefined;
                const info = row
                    ? {
                          name: typeof row.name === "string" ? row.name : "",
                          trashed: !!row.trashTime,
                          group: row.type === "group",
                      }
                    : null;
                characters.set(id, info);
                return { info, bytes: row?.bytes ?? 0 };
            };
            let scope: MessageSearchScope;
            if (request.characterId === undefined) {
                scope = {
                    kind: "all",
                    eligible: (id) => {
                        if (id === PLAYGROUND_CHARACTER_ID) {
                            return { eligible: false, bytes: 0 };
                        }
                        const { info, bytes } = character(id);
                        return { eligible: !!info && !info.trashed && !info.group, bytes };
                    },
                };
            } else {
                const { info } = character(request.characterId);
                if (!info) {
                    return { notFound: "character" };
                }
                if (info.group) {
                    return { hits: [], next: null, scannedBytes: 0 };
                }
                if (request.chatId === undefined) {
                    scope = { kind: "character", characterId: request.characterId };
                } else {
                    const chat = chatTables.chatState(request.characterId, request.chatId);
                    if (!chat) {
                        return { notFound: "chat" };
                    }
                    if (chat.trashedAt !== null) {
                        return { hits: [], next: null, scannedBytes: 0 };
                    }
                    scope = { kind: "chat", seq: chat.seq };
                }
            }
            const hits: MessageSearchHit[] = [];
            const chatLabels = new Map<number, Pick<MessageSearchHit, "chatName" | "characterName">>();
            let scannedBytes = 0;
            let pinBytes = 0;
            let pinBytesAtBatchStart = 0;
            const pageFull = () => hits.length >= request.limit || scannedBytes + pinBytes >= options.budgetBytes;
            const versionsKind = kinds.get(RESOURCE_KIND.characterVersions);
            const labelChat = (chat: MessageSearchChat) => {
                const { name: chatName, characterVersionId } = chatTables.searchChatLabel(chat.seq);
                let characterName = character(chat.characterId).info?.name ?? "";
                if (characterVersionId && versionsKind) {
                    const { pinned, bytes } = readPinnedName(chat.characterId, characterVersionId);
                    pinBytes += bytes;
                    if (pinned.versionId !== undefined) {
                        characterName = typeof pinned.character.name === "string" ? pinned.character.name : "";
                    }
                }
                return { chatName, characterName };
            };
            const visit = (chat: MessageSearchChat, row: MessageSearchRow) => {
                scannedBytes += row.bytes;
                if (row.hit !== null) {
                    const message = JSON.parse(row.hit) as { role?: unknown; data?: unknown; time?: unknown };
                    const match = messageSearchSnippet(
                        typeof message.data === "string" ? message.data : "",
                        request.query,
                    );
                    if (!match) {
                        return pageFull();
                    }
                    let labels = chatLabels.get(chat.seq);
                    if (!labels) {
                        labels = labelChat(chat);
                        chatLabels.set(chat.seq, labels);
                    }
                    const { snippet, matchStart, matchLength } = match;
                    hits.push({
                        characterId: chat.characterId,
                        chatId: chat.id,
                        messageId: row.id,
                        ...labels,
                        role: message.role === "user" ? "user" : "char",
                        ...(typeof message.time === "number" && Number.isFinite(message.time)
                            ? { time: message.time }
                            : {}),
                        snippet,
                        matchStart,
                        matchLength,
                    });
                }
                // Pin lookups have their own batch charge because they happen after a message matches.
                return pageFull() || pinBytes - pinBytesAtBatchStart >= options.batchBytes;
            };
            let resume: MessageSearchResume = request.cursor ? { message: request.cursor } : null;
            for (;;) {
                pinBytesAtBatchStart = pinBytes;
                const batch = chatTables.searchBatch({
                    scope,
                    pattern: request.query,
                    from: resume,
                    maxRows: options.batchRows,
                    maxBytes: options.batchBytes,
                    visit,
                });
                resume = batch.resume;
                if (batch.stopped && pageFull() && resume && "message" in resume) {
                    return { hits, next: resume.message, scannedBytes };
                }
                if (batch.end) {
                    return { hits, next: null, scannedBytes };
                }
                await options.yieldTurn();
                check();
                if (epoch !== startEpoch) {
                    throw new MessageSearchEpochError();
                }
            }
        },

        /**
         * The revision of every record of several kinds, without data (nothing is parsed), in one
         * synchronous read: the same tokens `readKinds` returns for them, in creation order.
         */
        readKindRevisions(kindList: readonly ResourceKind[]): {
            epoch: string;
            kinds: Record<string, { id: string; revision: string }[]>;
        } {
            assertOpen();
            const result: Record<string, { id: string; revision: string }[]> = Object.create(null);
            for (const kind of kindList) {
                assertKind(kind);
                const rows = selectKindRevisions.all(kind.name) as { id: string; seq: number; revision: number }[];
                result[kind.name] = rows.map((row) => ({ id: row.id, revision: token(row.seq, row.revision) }));
            }
            return { epoch, kinds: result };
        },

        /** The final write for an unfinished in-place reroll, while its job still owns the reply. */
        prepareRerollRollback(characterId: string, chatId: string, token: string) {
            assertOpen();
            return chatTables.prepareRerollRollback(characterId, chatId, token);
        },

        /**
         * Settles a reroll that ended without its closing write, before a new job reads the chat. Returns the
         * chat's new revision, or null when there was nothing to settle.
         */
        settleRerollAttempt(characterId: string, chatId: string): string | null {
            assertWritable();
            return settleReroll(characterId, chatId);
        },

        /** Drop process-local provenance when a job's token ends without a final write. */
        dropRerollAttempts(token: string) {
            chatTables.dropRerollAttempts(token);
        },

        /**
         * Applies resource writes and deletions, chat groups, and chat reorders as one unit. Every
         * operation is validated and normalized first (a `ResourceValidationError` names the failing
         * entry; `chats` and `chatOrders` are the raw batch body entries, see `shared/chats.ts`).
         * Then, in one transaction: every resource base revision is compared; resource ops are
         * applied (creating a character creates its chat order, deleting one deletes its chats and
         * its version snapshots); chat groups are applied in order, then reorders, each checked as
         * `shared/chats.ts` describes. If anything conflicts, nothing is written and
         * `ResourceBatchConflictError` lists every conflict, but no new chat that only lacks a character
         * this batch creates. A batch that deletes a character and also names its chats, or a version
         * snapshot it owns or would own, is invalid.
         *
         * A change that rewrites or removes a message a generation job owns (the guard), or deletes
         * a character holding one, conflicts with `reason: "generating"` unless `options.jobToken`
         * is the owner's; that check precedes the revision checks. A generation job's own write
         * (`server/src/jobs/`) passes its `epoch` and `jobToken`: the epoch is asserted and the token
         * must be live (`JobTokenError` otherwise), in the same synchronous call as the write.
         *
         * `options.inTransaction`: `before(tx)` runs after BEGIN, before any batch writes;
         * `after(applied, tx)` runs only with no conflicts, before COMMIT. Both must be synchronous:
         * a throw or returned thenable rolls back the entire batch, including checkpoint writes.
         * `tx` exposes only save/prune/setFloor/readPolicy/writePolicy/restoreMemory, joins this
         * transaction, and expires when its callback returns. Public store writes from a callback or its
         * asynchronous continuations throw. Callback writes count toward `writeCount` only after COMMIT.
         *
         * `options.automatic`: the write is part of an exchange, not a person's change, so it takes nothing
         * back from the requests built before it (`onWithdrawn`).
         *
         * `options.committed` (a generation job's write): runs once the write has committed, before
         * its change is published, and returns the generation locks of the chats it touched, which
         * the published change carries (`streaming`). It runs whether or not a feed is attached and
         * must not write to the store. If it throws, the committed change is still published (without
         * its lists) and the error is rethrown as `CommittedWriteError`: the write is not undone.
         *
         * `options.changes: true` (only with `committed`): the hook is called as
         * `committed(applied, written)`, where `written.chats` holds each chat group's own change as
         * stored (`ChatWriteChange`), aligned with `applied.chats`; undefined for a group without a
         * by-id change (a create, replace, or delete, a remove and reappend of one id, a group this chat
         * remembers, or one that applied nothing). The changes are uncapped and built only for a writer
         * that asks: the feed still carries its capped patch, taken from the same change, and the
         * returned `AppliedChanges` (the HTTP batch body) does not change.
         */
        applyChanges(
            batch: {
                ops?: readonly ResourceBatchOperation[];
                chats?: unknown;
                chatOrders?: unknown;
            },
            options: ApplyChangesOptions = {},
        ): AppliedChanges {
            assertWritable();
            const { changes, committed } = options;
            if (!committed) {
                return publishing(() => applyChangesInScope(batch, options));
            }
            const failure: { error?: unknown } = {};
            const applied = publishing(() => {
                // This call's own: a write nested in its input evaluation gets another.
                const written: WrittenChanges | undefined = changes ? { chats: [] } : undefined;
                const result = applyChangesInScope(batch, options, written);
                try {
                    for (const entry of written ? committed(result, written) : committed(result)) {
                        recordStreaming(entry);
                    }
                } catch (error) {
                    failure.error = error;
                }
                return result;
            });
            if ("error" in failure) {
                throw new CommittedWriteError(failure.error);
            }
            return applied;
        },

        /**
         * Publishes generation locks without a write (`streaming` of a change with no refs): a
         * generation job's end released them. Inside a publishing write it goes with that write.
         */
        publishStreaming(entries: readonly ChatStreaming[]) {
            if (entries.length === 0) {
                return;
            }
            publishing(() => {
                for (const entry of entries) {
                    recordStreaming(entry);
                }
            });
        },

        /**
         * Runs `fn` in one `BEGIN IMMEDIATE` transaction and commits when it returns. A throw, or any
         * conflict inside it (even one `fn` caught), rolls back every write. `fn` must be synchronous:
         * the transaction is never held across an await, and a returned promise or thenable rolls back
         * and throws. Once `fn` returns, a store write from work it started through awaits, promise
         * continuations, or timers throws, so that work cannot autocommit after a rollback. Callbacks
         * `fn` registers on an event emitter do not carry that scope and are not covered. What the
         * writes inside it changed is published once, after the commit.
         */
        transaction<F extends () => unknown>(fn: TransactionBody<F>): ReturnType<F> {
            return publishing(() => transactionInScope(fn));
        },

        /**
         * Copies the live database to `file` with SQLite's online backup, outside any transaction.
         * Writes made while it runs may or may not be included. The copy is left in rollback-journal
         * mode, so it is one self-contained file.
         */
        async backupTo(file: string): Promise<void> {
            assertOpen();
            await backup(db, file);
            const copy = new DatabaseSync(file);
            try {
                copy.exec("PRAGMA journal_mode = DELETE");
            } finally {
                copy.close();
            }
        },

        /**
         * Replaces every record with the rows of a staged store (`stageValidatedSnapshot`'s output,
         * re-hashed against `report` by `verifyStagedFile`, so nothing here checks or parses a row),
         * creates the `materialize` singletons it lacks, gives the database a new epoch, and writes
         * the stamp, in one transaction; every token issued before is stale afterwards, and a failure
         * rolls all of it back. Returns the epoch. The staged file is checked once more first (the
         * same regular file, its version and layout), attached read-only, and copied in SQL, resources
         * by staged seq: the live `AUTOINCREMENT` keeps moving and `sqlite_sequence` is never copied.
         * Revision counters are restored as stored (the new epoch already makes every old token stale;
         * `nextRevision` keeps a counter a crafted snapshot placed at the limit from overflowing on
         * the next write). Replaces checkpoints, their content pages, and policies with the staged
         * ones, attached to the restored chats with their text unchanged; a staged store without
         * checkpoints clears them. Structured memory is replaced the same way (`copyStagedMemory`), and
         * a staged store without it leaves the chats with none. The memos change only after the
         * commit, and a `DETACH` that fails is logged: the data has changed by then, and the next
         * install detaches first.
         * Before attaching, lstat checks the report again and assertStagedHeader uses a short read-only
         * connection; ATTACH uses mode=ro&immutable=1. With foreign keys on, one BEGIN IMMEDIATE deletes
         * live rows and INSERT ... SELECT copies them in dependency order through temporary seq maps.
         * No normalizer runs on existing rows: validation already normalized them. A restored limit of
         * `DELETION_LIMITS` that is shorter than the one in force gives way to it (`keepLongerLimits`).
         * The normalization stamp is written or removed for this store's identity. DETACH runs outside the
         * transaction; epoch, write count, memos, source-generation base and the feed's epoch event advance
         * only after commit, so rollback leaves them unchanged.
         */
        replaceAll(stagedFile: string, report: StagedFileReport): string {
            assertWritable();
            assertNotInTransaction();
            assertStagedFileStat(lstatSync(stagedFile, { throwIfNoEntry: false }), report);
            assertStagedHeader(stagedFile);
            const nextEpoch = randomUUID();
            if (selectStagedAttached.get() !== undefined) {
                db.exec("DETACH DATABASE staged");
            }
            // Read-only and without locks or a change counter: the file is closed and this process's own.
            db.prepare("ATTACH DATABASE ? AS staged").run(`${pathToFileURL(stagedFile).href}?mode=ro&immutable=1`);
            let committed = false;
            try {
                db.exec("BEGIN IMMEDIATE");
                const limitKinds = [...new Set(DELETION_LIMITS.map(({ kind }) => `'${kind}'`))].join(", ");
                db.exec(`
                    CREATE TABLE ${REPLACED_LIMITS} AS
                        SELECT kind, data FROM main.resources WHERE kind IN (${limitKinds});
                `);
                // Deleting the chats cascades to messages, receipts, floors, projections, memory records,
                // checkpoints, their refs, and policies. Pages have no foreign key.
                db.exec(`
                    DELETE FROM main.pendingPluginStorageDeletion;
                    DELETE FROM main.resources;
                    DELETE FROM main.chatOrders;
                    DELETE FROM main.chats;
                    DELETE FROM main.checkpointPages;
                    DELETE FROM main.changes;
                    INSERT INTO main.resources (kind, id, revision, schemaVersion, data)
                        SELECT kind, id, revision, schemaVersion, data FROM staged.resources ORDER BY seq;
                `);
                // Inspect marks in SQLite: one restore timestamp, unchanged counters and archived group fields.
                // Zero is the legacy active sentinel. Other invalid marks are removed, never aged into deletion.
                db.prepare(
                    `
                    UPDATE main.resources SET data = CASE
                        WHEN json_type(data, '$.trashTime') IN ('integer', 'real')
                            AND json_extract(data, '$.trashTime') > 0
                            AND json_extract(data, '$.trashTime') <= 8640000000000000
                        THEN json_set(data, '$.trashTime', ?)
                        ELSE json_remove(data, '$.trashTime') END
                    WHERE kind = ? AND json_type(data, '$.trashTime') IS NOT NULL
                        AND NOT (json_type(data, '$.trashTime') IN ('integer', 'real')
                            AND json_extract(data, '$.trashTime') = 0)
                `,
                ).run(now(), RESOURCE_KIND.characters);
                // Cascades normally empty these. Explicit deletion also removes any legacy orphan rows.
                for (const table of [
                    "memory_staged_event_sources",
                    "memory_staged_pages",
                    "memory_staged_events",
                    "memory_staged_threads",
                    "memory_staged_runs",
                    "memory_staged_facts",
                    "memory_rebuilds",
                ]) {
                    db.exec(`DELETE FROM main.${table}`);
                    if (db.prepare(`SELECT 1 FROM main.${table} LIMIT 1`).get())
                        throw new ResourceValidationError("Restore left staged memory rows");
                }
                copyStagedChats(db);
                copyStagedMemory(db);
                copyStagedCheckpoints(db);
                db.exec(`DROP TABLE ${STAGED_CHAT_SEQS}`);
                // A failure of any of these rolls the whole restore back.
                materializeSingletons();
                keepLongerLimits();
                db.exec(`DROP TABLE ${REPLACED_LIMITS}`);
                setEpoch.run(nextEpoch);
                writeNormalizationStamp();
                addDurableWrites.run(1);
                db.exec("COMMIT");
                committed = true;
            } finally {
                try {
                    if (!committed && db.isTransaction) {
                        db.exec("ROLLBACK");
                    }
                } finally {
                    try {
                        db.exec("DETACH DATABASE staged");
                    } catch (error) {
                        console.error("[Server] Detaching the staged store failed:", error);
                    }
                }
            }
            hasPendingPluginDeletions = false;
            epoch = nextEpoch;
            replayPayloads.clear();
            replayBytes = 0;
            chatTables.dropRerollAttempts();
            writeCount += 1;
            patchBases.clear();
            chatTables.forgetChatMemos();
            sourceGenerations.clear();
            lastSourceGeneration += 1;
            baseSourceGeneration = lastSourceGeneration;
            // Every client reloads: their tokens are of the old epoch. An epoch listener's write
            // delivers its notices after every listener had the epoch.
            publishingDepth += 1;
            try {
                feed?.publish({ type: "epoch", epoch: nextEpoch });
            } finally {
                publishingDepth -= 1;
                deliverInvalidations();
            }
            return nextEpoch;
        },

        close() {
            if (closed) {
                return;
            }
            closed = true;
            patchBases.clear();
            sourceGenerations.clear();
            invalidationListeners.clear();
            messageChangeListeners.clear();
            db.close();
        },
    };
    reconcilePluginDeletions = reconcilePluginStorageInTransaction;
    store.reconcilePendingPluginStorageDeletions();
    return store;
}

/**
 * Checks a complete write patch before the transaction: outer fields with optional declared nested
 * dictionaries, or items with an optional allowed alternative key, never mixed. An absent item key
 * remains `id`. Only kinds whose data reaches clients as stored and is not prepared from the stored
 * record accept patches (`project`, `prepareWrite`: write-only `llmSecrets`).
 */
function preparePatch(kind: ResourceKind, patch: unknown): PreparedPatch {
    if (kind.project || kind.prepareWrite) {
        throw new ResourceValidationError(`${kind.name} takes no patch`);
    }
    try {
        const checked = checkRecordWritePatch(patch, kind);
        if (kind.name === RESOURCE_KIND.characters && checked.type === "fields") {
            const editable = (field: string) => field !== "trashTime" && field !== "versions";
            return {
                ...checked,
                set: checked.set.filter(([field]) => editable(field)),
                remove: checked.remove.filter(editable),
                nested: checked.nested.filter(([field]) => editable(field)),
            };
        }
        return checked;
    } catch (error) {
        if (error instanceof RecordPatchError) {
            throw new ResourceValidationError(error.message);
        }
        throw error;
    }
}

/**
 * `text` (a stored record) cut into its top-level parts, or null when it is neither an object nor an
 * array, or when its parts joined as `JSON.stringify` joins them are not exactly `text`.
 */
function cutRecord(text: string): PatchBase | null {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) {
        const items = new Map<unknown, string>();
        const parts = value.map((item) => {
            const part = JSON.stringify(item);
            items.set(item, part);
            return part;
        });
        return `[${parts.join(",")}]` === text ? { text, value, items } : null;
    }
    if (isPlainObject(value)) {
        const fields = new Map<string, string>();
        const parts: string[] = [];
        for (const field of Object.keys(value)) {
            const part = JSON.stringify(value[field]);
            fields.set(field, part);
            parts.push(`${JSON.stringify(field)}:${part}`);
        }
        return `{${parts.join(",")}}` === text ? { text, value, fields } : null;
    }
    return null;
}

/** Include the extra entry texts, keys and map overhead in the cache's conservative unit estimate. */
function patchBaseUnits(base: PatchBase): number {
    let units = base.text.length * PATCH_BASE_UNITS_PER_CHAR;
    if ("fields" in base && base.nested) {
        for (const [field, entries] of base.nested) {
            units += field.length + 32;
            for (const [key, text] of entries) {
                units += key.length + text.length + 32;
            }
        }
    }
    return units;
}

/** Cut a declared dictionary only when it is first patched, parsing keys but no entry values. */
function dictionaryParts(base: FieldPatchBase, field: string): Map<string, string> | null {
    const value = base.value[field];
    if (!isPlainObject(value) || Object.hasOwn(value, "toJSON")) {
        return null;
    }
    const cached = base.nested?.get(field);
    if (cached) {
        return cached;
    }
    try {
        const text = base.fields.get(field);
        if (text === undefined) {
            return null;
        }
        const parts = recordFieldTexts(text);
        const keys = Object.keys(value);
        if (parts.size !== keys.length || keys.some((key) => !parts.has(key))) {
            return null;
        }
        (base.nested ??= new Map()).set(field, parts);
        return parts;
    } catch {
        return null;
    }
}

/**
 * A patch applied to a cut record for a `shallowNormalize` kind, serializing only the parts the patch or
 * the normalizer replaced: the stored text, value, and parts that `serialize(normalizeInput(...))` of
 * the whole patched record would give. As there, the patched parts are serialized and read back in the
 * record's order before the normalizer gets the record (`storedParts`), their final text and value are
 * those of the value read back (`canonicalPart`), and the parts the normalizer replaced are serialized
 * in the result's order. Null when the patch does not fit this path (the record's shape, a field named
 * `toJSON`, a result of another shape); the caller then takes the whole-record path, which also reports
 * the errors of a patch that does not fit the record.
 */
function patchParts(kind: ResourceKind, id: string, cut: PatchBase, patch: PreparedPatch): PatchedParts | null {
    if (patch.type === "fields") {
        if (!("fields" in cut) || patch.set.some(([field]) => field === "toJSON")) {
            return null;
        }
        const input = applyFieldPatch(cut.value, patch);
        const named = new Set([...patch.set.map(([field]) => field), ...patch.nested.map(([field]) => field)]);
        const order = Object.keys(input).filter((field) => named.has(field));
        const nestedPatches = new Map(patch.nested);
        const dictionaries = new Map<string, { entries: Map<string, string>; keys: string[]; offset: number }>();
        const serialized: (readonly [string, unknown, number?])[] = [];
        const offsets = new Map<string, number>();
        for (const field of order) {
            const nested = nestedPatches.get(field);
            const dictionary = input[field];
            const entries =
                nested &&
                kind.nestedFields?.includes(field) &&
                isPlainObject(dictionary) &&
                !Object.hasOwn(dictionary, "toJSON")
                    ? dictionaryParts(cut, field)
                    : null;
            offsets.set(field, serialized.length);
            if (entries && nested && isPlainObject(dictionary)) {
                const changed = new Set(nested.set.map(([key]) => key));
                const keys = Object.keys(dictionary).filter((key) => changed.has(key));
                dictionaries.set(field, { entries, keys, offset: serialized.length });
                for (const key of keys) {
                    serialized.push([key, dictionary[key], 1]);
                }
            } else {
                serialized.push([field, dictionary]);
            }
        }
        // All hooks and stringify refusals precede all read/depth refusals, in whole-record order.
        const read = storedParts(serialized);
        const patched = new Map<string, { text: string; stored: unknown }>();
        const patchedEntries = new Map<string, Map<string, string>>();
        for (const field of order) {
            const dictionary = dictionaries.get(field);
            if (dictionary) {
                const value = input[field] as Record<string, unknown>;
                const stored = { ...value };
                const entries = new Map(dictionary.entries);
                dictionary.keys.forEach((key, index) => {
                    const part = read[dictionary.offset + index];
                    if (part) {
                        defineField(value, key, part.stored);
                        const canonical = canonicalPart(part);
                        defineField(stored, key, canonical.stored);
                        entries.set(key, canonical.text);
                    } else {
                        delete value[key];
                        delete stored[key];
                        entries.delete(key);
                    }
                });
                for (const key of nestedPatches.get(field)!.remove) {
                    entries.delete(key);
                }
                const parts = Object.keys(value).map((key) => `${JSON.stringify(key)}:${entries.get(key)!}`);
                patched.set(field, { text: `{${parts.join(",")}}`, stored });
                patchedEntries.set(field, entries);
                continue;
            }
            const part = read[offsets.get(field)!];
            if (part) {
                defineField(input, field, part.stored);
                patched.set(field, canonicalPart(part));
            } else {
                delete input[field];
            }
        }
        const normalized = kind.normalize(input, { id });
        if (!isPlainObject(normalized) || typeof normalized.toJSON === "function") {
            return null;
        }
        const keys = Object.keys(normalized);
        const members = keys.map((field) => normalized[field]);
        const texts = keys.map((field, index) => {
            const member = members[index];
            const part = patched.get(field);
            if (part) {
                if (!Object.is(member, input[field])) {
                    return undefined;
                }
                members[index] = part.stored;
                return part.text;
            }
            return Object.hasOwn(cut.value, field) && Object.is(member, cut.value[field])
                ? cut.fields.get(field)
                : undefined;
        });
        const replaced = keys.flatMap((field, index) =>
            texts[index] === undefined ? [[field, members[index]] as const] : [],
        );
        const replacedRead = storedParts(replaced);
        const replacedParts = new Map(replaced.map(([field], index) => [field, replacedRead[index]]));
        const value: Record<string, unknown> = {};
        const fields = new Map<string, string>();
        const nested = new Map<string, Map<string, string>>();
        const entryFields = new Set<string>();
        const parts: string[] = [];
        keys.forEach((field, index) => {
            let text = texts[index];
            let stored = members[index];
            if (text !== undefined) {
                const entries = patchedEntries.get(field) ?? (!patched.has(field) ? cut.nested?.get(field) : undefined);
                if (entries) {
                    nested.set(field, entries);
                    if (patchedEntries.has(field)) {
                        entryFields.add(field);
                    }
                }
            }
            if (text === undefined) {
                const part = replacedParts.get(field);
                if (!part) {
                    return;
                }
                ({ text, stored } = part);
            }
            defineField(value, field, stored);
            fields.set(field, text);
            parts.push(`${JSON.stringify(field)}:${text}`);
        });
        return { base: { text: `{${parts.join(",")}}`, value, fields, nested }, entryFields };
    }
    if (!("items" in cut)) {
        return null;
    }
    const input: unknown[] = applyItemPatch(cut.value, patch, patch.itemKey);
    const fresh = input.flatMap((item, index) => (cut.items.has(item) ? [] : [[String(index), item] as const]));
    const read = storedParts(fresh);
    const patched = new Map<unknown, { text: string; stored: unknown }>();
    fresh.forEach(([key], index) => {
        const part = read[index] ?? { text: "null", stored: null };
        input[Number(key)] = part.stored;
        patched.set(part.stored, part);
    });
    const normalized = kind.normalize(input, { id, isStoredItem: (item) => cut.items.has(item) });
    if (!Array.isArray(normalized) || typeof (normalized as { toJSON?: unknown }).toJSON === "function") {
        return null;
    }
    const list = normalized as unknown[];
    const members = Array.from({ length: list.length }, (_, index) => list[index]);
    const texts = members.map((item, index) => {
        const part = patched.get(item);
        if (part) {
            const canonical = canonicalPart(part);
            members[index] = canonical.stored;
            return canonical.text;
        }
        return cut.items.get(item);
    });
    const replaced = members.flatMap((item, index) =>
        texts[index] === undefined ? [[String(index), item] as const] : [],
    );
    const replacedParts = storedParts(replaced);
    replaced.forEach(([key], index) => {
        const part = replacedParts[index];
        texts[Number(key)] = part ? part.text : "null";
        members[Number(key)] = part ? part.stored : null;
    });
    const items = new Map<unknown, string>();
    members.forEach((item, index) => items.set(item, texts[index]!));
    return { base: { text: `[${texts.join(",")}]`, value: members, items }, entryFields: new Set() };
}

/**
 * A patched part as the old path's second serialization stores it: the text of the value read back
 * (`JSON.stringify` of it), and that text read again when it differs (a `JSON.rawJSON` such as `-0` or
 * `1e2` reads back as a number whose own text is another), so the cached value is the stored text's.
 */
function canonicalPart(part: { text: string; stored: unknown }): { text: string; stored: unknown } {
    const text = JSON.stringify(part.stored);
    return text === part.text ? part : { text, stored: JSON.parse(text) };
}

/**
 * Parts of a record (fields by name, items by index, in the record's order) as `serialize` of the whole
 * record treats them: each stringified as its key's member of a holder (the replacer; a `toJSON` gets its
 * own key), all of them before any is read back and checked from the record's root (`readStored`), so
 * hooks run and refusals come in the whole record's order. Per part its text and the value read back,
 * or null for a part `JSON.stringify` leaves out (an item that has no JSON is `null`, as in a list).
 * A part's optional third member is the holder's depth: one for a dictionary entry, zero otherwise.
 */
function storedParts(
    parts: readonly (readonly [string, unknown, number?])[],
): ({ text: string; stored: unknown } | null)[] {
    const texts = parts.map(([key, value]) => stringifyStored({ [key]: value }));
    return texts.map((text, index) => {
        const key = parts[index][0];
        const holder = readStored(text, false, parts[index][2] ?? 0) as Record<string, unknown>;
        return Object.hasOwn(holder, key)
            ? { text: text.slice(JSON.stringify(key).length + 2, -1), stored: holder[key] }
            : null;
    });
}

function defineField(target: Record<string, unknown>, field: string, value: unknown) {
    Object.defineProperty(target, field, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * A field fast path's feed diff from stored parts, including dictionaries patched by entry. Only
 * changed texts count towards the early size bound; neither unchanged values nor an already
 * oversized candidate are serialized for the feed. Array records retain the keyed-item diff.
 */
function feedPartsPatch(
    kind: ResourceKind,
    baseRevision: string,
    old: PatchBase,
    written: PatchedParts,
): RecordPatch | undefined {
    const next = written.base;
    if (kind.project || HIDDEN_HYDRATION_KINDS.includes(kind.name)) {
        return undefined;
    }
    if (!("fields" in old) || !("fields" in next)) {
        return feedPatch(kind, baseRevision, old, next);
    }
    let bytes = 0;
    const diff = (
        before: Map<string, string>,
        after: Map<string, string>,
        value: Record<string, unknown>,
        skip = new Set<string>(),
    ) => {
        const set: Record<string, unknown> = {};
        const remove: string[] = [];
        for (const field of new Set([...before.keys(), ...after.keys()])) {
            if (skip.has(field) || before.get(field) === after.get(field)) {
                continue;
            }
            if (field === "__proto__") {
                return null;
            }
            const text = after.get(field);
            bytes += Buffer.byteLength(field) + (text === undefined ? 0 : Buffer.byteLength(text));
            if (bytes > MAX_FEED_PATCH_BYTES) {
                return null;
            }
            if (text === undefined) {
                remove.push(field);
            } else {
                set[field] = value[field];
            }
        }
        return { set, remove };
    };
    const fields = diff(old.fields, next.fields, next.value, written.entryFields);
    if (!fields) {
        return undefined;
    }
    const nested: Record<string, { set: Record<string, unknown>; remove: string[] }> = {};
    for (const field of written.entryFields) {
        const entries = diff(
            old.nested!.get(field)!,
            next.nested!.get(field)!,
            next.value[field] as Record<string, unknown>,
        );
        if (!entries) {
            return undefined;
        }
        if (Object.keys(entries.set).length > 0 || entries.remove.length > 0) {
            nested[field] = entries;
        }
    }
    return copyFeedPatch({ baseRevision, ...fields, ...(Object.keys(nested).length ? { nested } : {}) });
}

/**
 * Both whole-record writes and item patches compare stored texts, including changes
 * made by normalization. Item patches already have each item's text in the patch base.
 */
function feedPatch(
    kind: ResourceKind,
    baseRevision: string,
    old: { text: string; value: unknown; items?: Map<unknown, string> },
    next: { text: string; value: unknown; items?: Map<unknown, string> },
): RecordPatch | undefined {
    if (kind.project || HIDDEN_HYDRATION_KINDS.includes(kind.name)) {
        return undefined;
    }
    const parts = old.items && next.items ? { old: old.items, next: next.items } : undefined;
    const diff = diffRecordText(old.text, next.text, old.value, next.value, kind, parts);
    return diff ? copyFeedPatch({ baseRevision, ...diff }) : undefined;
}

/** Measure the built patch and detach its values from the cached base before publication. */
function copyFeedPatch(patch: RecordPatch): RecordPatch | undefined {
    // A copy: the values it names are the store's own (`patchBases`), which a listener must not reach.
    const text = JSON.stringify(patch);
    return Buffer.byteLength(text) <= MAX_FEED_PATCH_BYTES ? (JSON.parse(text) as RecordPatch) : undefined;
}

function isPositiveSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** Column names of the store's tables, in `PRAGMA table_info` order. */
function snapshotTableColumns(): Record<string, readonly string[]> {
    return {
        resources: ["seq", "kind", "id", "revision", "schemaVersion", "data"],
        meta: ["key", "value"],
        ...CHAT_TABLE_COLUMNS,
    };
}

/**
 * Requires this store's schema version and the layout `initialize` creates: `resources`, `meta`, and
 * the chat tables are ordinary tables (a view or a virtual table could answer the row query with
 * anything), and `meta` holds an epoch string. A source may have inline metadata or predate trash. Return its
 * matched chat layout for the row walk. Our staged output always has the current layout.
 */
function assertSnapshotHeader(source: DatabaseSync, kind: "source" | "staged"): readonly string[] {
    const { user_version: version } = source.prepare("PRAGMA user_version").get() as { user_version: number };
    const inlineMeta = kind === "source" && version === 3;
    if (version !== SCHEMA_VERSION && !inlineMeta) {
        throw new ResourceValidationError(`Unsupported resource database version ${version}`);
    }
    const tables = snapshotTableColumns();
    if (inlineMeta) {
        tables.chats = ["seq", "characterId", "id", "revision", "schemaVersion", "meta", "trashedAt"];
        delete tables.chatMetadata;
    }
    let chatColumns = tables.chats;
    for (const [table, columns] of Object.entries(tables)) {
        const objects = source.prepare("SELECT type, sql FROM sqlite_schema WHERE name = ?").all(table) as {
            type: string;
            sql: string | null;
        }[];
        if (objects.length !== 1 || objects[0].type !== "table" || !/^CREATE TABLE\b/i.test(objects[0].sql ?? "")) {
            throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
        }
        const info = source.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string; hidden: number }[];
        const layouts =
            table === "chats" && kind === "source"
                ? [columns, columns.filter((name) => name !== "trashedAt")]
                : [columns];
        const matched = layouts.find(
            (layout) =>
                info.length === layout.length &&
                info.every((column, index) => column.name === layout[index] && column.hidden === 0),
        );
        if (!matched) {
            throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
        }
        if (table === "chats") chatColumns = matched;
    }
    const epoch = source.prepare("SELECT value FROM meta WHERE key = 'epoch'").get() as { value: unknown } | undefined;
    if (typeof epoch?.value !== "string") {
        throw new ResourceValidationError(NOT_A_RESOURCE_DATABASE);
    }
    return chatColumns;
}

/**
 * Runs the kind's normalizer on the stored form of `input` (`serialize`), so input the store would
 * refuse as output is refused before normalizing: the settings normalizers copy through JSON
 * (`plainClone`), which would turn an `Infinity` from `JSON.parse("1e400")` into `null` where
 * `serialize` could no longer see it. `undefined` (a record being materialized) passes as is.
 */
function normalizeInput(kind: ResourceKind, input: unknown, id: string): unknown {
    return kind.normalize(input === undefined ? undefined : serialize(input).stored, { id });
}

/**
 * Serializes normalized data the way it is stored: as `JSON.stringify` produces it, so `toJSON`
 * applies, `undefined` fields drop, and Dates become strings. Refuses data whose JSON form would turn
 * a non-finite number into `null`, that `JSON.stringify` cannot serialize (a bigint, a cycle, a
 * throwing getter, runaway nesting), or whose JSON form nests deeper than `MAX_JSON_DEPTH`. Returns
 * the text and the value parsed back from it, which is what a read returns. `arrayElementDepth`
 * measures a root array's elements separately, for a whole chat's independently stored messages;
 * serialization still uses the whole array's toJSON and element keys.
 */
export function serialize(
    value: unknown,
    options: { arrayElementDepth?: boolean } = {},
): { text: string; stored: unknown } {
    const text = stringifyStored(value);
    return { text, stored: readStored(text, options.arrayElementDepth) };
}

/** `serialize`'s first half: the text, or the refusal of a value `JSON.stringify` cannot store. */
function stringifyStored(value: unknown): string {
    let text: string | undefined;
    try {
        text = JSON.stringify(value, rejectNonFiniteNumber);
    } catch (error) {
        if (error instanceof ResourceValidationError) {
            throw error;
        }
        throw new ResourceValidationError("Resource data is not serializable as JSON");
    }
    if (typeof text !== "string") {
        throw new ResourceValidationError("Resource data is not JSON");
    }
    return text;
}

/** `serialize`'s second half: the value read back from the text, checked (`assertStoredJson`). */
function readStored(text: string, arrayElementDepth = false, depth = 0): unknown {
    const stored: unknown = JSON.parse(text);
    assertStoredJson(stored, arrayElementDepth && Array.isArray(stored) ? -1 : depth);
    return stored;
}

/**
 * `JSON.stringify` replacer; it sees each value after `toJSON`. A `Number` object is converted once,
 * as `JSON.stringify` would, and its primitive is checked and serialized. Unary plus is that
 * conversion (`ToNumber`): a conversion hook returning a bigint throws, where `Number()` would round.
 */
function rejectNonFiniteNumber(_key: string, value: unknown): unknown {
    const primitive = types.isNumberObject(value) ? +(value as number) : value;
    if (typeof primitive === "number" && !Number.isFinite(primitive)) {
        throw new ResourceValidationError("Resource data contains a non-finite number");
    }
    return primitive;
}

/**
 * Walks the parsed JSON form, which has no hooks or cycles, for its depth and for a non-finite number
 * the replacer could not see (`JSON.rawJSON("1e400")` parses to `Infinity`).
 */
function assertStoredJson(value: unknown, depth: number) {
    if (typeof value === "number" && !Number.isFinite(value)) {
        throw new ResourceValidationError("Resource data contains a non-finite number");
    }
    if (typeof value !== "object" || value === null) {
        return;
    }
    if (depth >= MAX_JSON_DEPTH) {
        throw new ResourceValidationError(`Resource data is nested deeper than ${MAX_JSON_DEPTH} levels`);
    }
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
        assertStoredJson(child, depth + 1);
    }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
        (typeof value === "object" || typeof value === "function") &&
        value !== null &&
        typeof (value as { then?: unknown }).then === "function"
    );
}

/**
 * Opens the connection settings and creates the schema and epoch on first use. Returns the epoch. A
 * version-1 database (characters with embedded chats) and a version-2 one (settings in a `root`
 * record) are refused: no migration is owed (formats the server read during development, the
 * compatibility rule in `docs/structure/persistence.md`).
 */
function initialize(db: DatabaseSync, file: string, synchronous: "full" | "normal"): string {
    initializeAutoVacuum(db);
    const synchronousPragma = synchronous === "normal" ? "NORMAL" : "FULL";
    db.exec(
        `PRAGMA journal_mode = WAL; PRAGMA synchronous = ${synchronousPragma}; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`,
    );
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version === 0) {
        db.exec("BEGIN IMMEDIATE");
        try {
            db.exec(`
                ${STORE_TABLES_SQL}
                ${CHAT_TABLES_SQL}
                PRAGMA user_version = ${SCHEMA_VERSION};
            `);
            db.prepare("INSERT INTO meta (key, value) VALUES ('epoch', ?)").run(randomUUID());
            db.exec("COMMIT");
        } catch (error) {
            if (db.isTransaction) {
                db.exec("ROLLBACK");
            }
            throw error;
        }
    } else if (version === 1) {
        throw new Error(
            `${file} holds resource database version 1 (characters with their chats inside), which this ` +
                "server no longer reads. It is disposable alpha data: move it away or delete it and restart " +
                "to begin with an empty database.",
        );
    } else if (version === 2) {
        throw new Error(
            `${file} holds resource database version 2 (settings in one root record), which ` +
                "this server no longer reads. It is disposable alpha data: move it away or delete it and " +
                "restart to begin with an empty database.",
        );
    } else if (version !== 3 && version !== SCHEMA_VERSION) {
        throw new Error(`Unsupported resource database version ${version}`);
    }
    const row = db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get() as { value: string } | undefined;
    if (!row) {
        throw new Error("Resource database has no epoch");
    }
    // Existing stores need this before the startup normalization reads in storage order too.
    db.exec("CREATE INDEX IF NOT EXISTS resources_kind_seq ON resources (kind, seq)");
    return row.value;
}
