import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
    MEMORY_EVENT_STATUSES,
    MEMORY_FACT_VISIBILITIES,
    MEMORY_PAGE_TYPES,
    MEMORY_RUN_KINDS,
    MEMORY_RUN_RESULTS,
    MEMORY_THREAD_STATES,
    type StructuredMemoryRecordKind,
} from "../../../../shared/structuredMemory.ts";

/**
 * Shared leaf definitions for Structured Memory's SQLite schema: table, column, rebuild/staging,
 * chapter, event-source, rollup, and index SQL alongside the table descriptors and snapshot layouts
 * consumed by `chatStore.ts`, `memoryStore.ts`, `resourceStore.ts`, and `chatHistoryStore.ts`.
 * Must stay free of runtime imports from store or snapshot implementations.
 */

/** What sets one record table apart from the others; everything else is one code path. */
export type MemoryTable = {
    table: string;
    /** The derived message-to-event relation, for event tables only. */
    sourcesTable?: string;
    /** Whether the kind has a `title` column. */
    titled: boolean;
    /** The column holding the kind's closed value, named as the record's own field. */
    statusColumn: string;
    /** The shared list of what that column allows, so a value added there follows. */
    statusValues: readonly string[];
    /** Whether the store stamps `createdRevision` on the record. */
    stamped: boolean;
};

const LIVE_EVENT_SOURCES_TABLE = "memory_event_sources";
const STAGED_EVENT_SOURCES_TABLE = "memory_staged_event_sources";

export const MEMORY_TABLES: Record<StructuredMemoryRecordKind, MemoryTable> = {
    facts: {
        table: "memory_facts",
        titled: false,
        statusColumn: "visibility",
        statusValues: MEMORY_FACT_VISIBILITIES,
        stamped: false,
    },
    pages: {
        table: "memory_pages",
        titled: true,
        statusColumn: "type",
        statusValues: MEMORY_PAGE_TYPES,
        stamped: false,
    },
    events: {
        table: "memory_events",
        sourcesTable: LIVE_EVENT_SOURCES_TABLE,
        titled: true,
        statusColumn: "status",
        statusValues: MEMORY_EVENT_STATUSES,
        stamped: true,
    },
    threads: {
        table: "memory_threads",
        titled: true,
        statusColumn: "state",
        statusValues: MEMORY_THREAD_STATES,
        stamped: false,
    },
    runs: {
        table: "memory_runs",
        titled: false,
        statusColumn: "result",
        statusValues: MEMORY_RUN_RESULTS,
        stamped: false,
    },
};

/**
 * Each record kind's live table name, for a reader on a connection of its own (the chat history store's
 * read of a chat), taken from the descriptions above so the names cannot drift. Read-only.
 */
export const MEMORY_RECORD_TABLES: Readonly<Record<StructuredMemoryRecordKind, string>> = Object.freeze({
    pages: MEMORY_TABLES.pages.table,
    events: MEMORY_TABLES.events.table,
    threads: MEMORY_TABLES.threads.table,
    runs: MEMORY_TABLES.runs.table,
    facts: MEMORY_TABLES.facts.table,
});

/** The tables a rebuild stages its records in, which differ from the live ones in their names alone. */
export const MEMORY_STAGED_TABLES: Record<StructuredMemoryRecordKind, MemoryTable> = {
    pages: { ...MEMORY_TABLES.pages, table: "memory_staged_pages" },
    events: {
        ...MEMORY_TABLES.events,
        table: "memory_staged_events",
        sourcesTable: STAGED_EVENT_SOURCES_TABLE,
    },
    threads: { ...MEMORY_TABLES.threads, table: "memory_staged_threads" },
    runs: { ...MEMORY_TABLES.runs, table: "memory_staged_runs" },
    facts: { ...MEMORY_TABLES.facts, table: "memory_staged_facts" },
};

/** Column names of the memory tables, in `PRAGMA table_xinfo` order (snapshot layout check). */
export const MEMORY_TABLE_COLUMNS: Record<string, readonly string[]> = {
    memory_state: ["chatSeq", "revision", "adoptionDeclined", "heldCandidates"],
    memory_pages: ["seq", "chatSeq", "id", "type", "title", "data"],
    memory_events: ["seq", "chatSeq", "id", "title", "status", "createdRevision", "data"],
    memory_threads: ["seq", "chatSeq", "id", "title", "state", "data"],
    memory_runs: ["seq", "chatSeq", "id", "result", "data"],
};

/** `memory_state` in a snapshot from before `adoptionDeclined`, whose chats read as not declined. */
export const MEMORY_STATE_COLUMNS_BEFORE_DECLINE: readonly string[] = ["chatSeq", "revision"];
export const MEMORY_STATE_COLUMNS_BEFORE_HELD: readonly string[] = ["chatSeq", "revision", "adoptionDeclined"];

/** The columns a table of contents lists. */
export function listedColumns({ titled, statusColumn }: MemoryTable): string[] {
    return ["id", ...(titled ? ["title"] : []), statusColumn];
}

/** The columns a write binds after `chatSeq`, in that order. */
export function writtenColumns(description: MemoryTable): string[] {
    return [...listedColumns(description), ...(description.stamped ? ["createdRevision"] : []), "data"];
}

/** The insert of one record's row, which takes `seq` from the table. */
export function insertRecordSql(description: MemoryTable): string {
    const written = writtenColumns(description);
    return `INSERT INTO ${description.table} (chatSeq, ${written.join(", ")}) VALUES (?${", ?".repeat(written.length)})`;
}

/**
 * `memory_state`'s column for a person's decline of adopting the chat's HypaV3 summaries, in the table's
 * `CREATE` and in what `openChatSchema` adds to a table from before it, so the two cannot differ.
 */
export const MEMORY_DECLINE_COLUMN_SQL = "adoptionDeclined INTEGER NOT NULL DEFAULT 0";
export const MEMORY_HELD_COLUMN_SQL = "heldCandidates TEXT NOT NULL DEFAULT '[]'";
export const MEMORY_REBUILD_RUN_ID_COLUMN_SQL = "runId TEXT NOT NULL DEFAULT ''";

/**
 * Each chat's structured memory (`memoryStore.ts`): a table each for pages, events, threads, facts and
 * writer runs, one row per record with the whole record as stored JSON in `data`, and `memory_state`, the one
 * revision over all of them and the chat's decline of adoption, which a chat has no row in until its
 * first memory write. `seq` is storage order, not message order. `data` is the last column, so a
 * table-of-contents read stops before it.
 * Keyed by the chat's incarnation (`chats.seq`): deleting the chat drops its rows by cascade, and the
 * prefix of `UNIQUE (chatSeq, id)` keeps that cascade from scanning a table. `memory_pages_scene` holds
 * a chat to one `scene` page. `memoryStore.ts` refuses a second one before it reaches this index.
 * Created when missing. `walkMemorySnapshot` checks state, pages, events, threads and runs as one
 * optional snapshot group. `walkMemoryFacts` checks `memory_facts` separately, so older snapshots can
 * restore without facts. Event citations are derived separately by `MEMORY_EVENT_SOURCES_SQL`.
 */
export const MEMORY_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS memory_state (
        chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        ${MEMORY_DECLINE_COLUMN_SQL},
        ${MEMORY_HELD_COLUMN_SQL}
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_pages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS memory_pages_scene ON memory_pages (chatSeq) WHERE type = 'scene';
    CREATE TABLE IF NOT EXISTS memory_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        createdRevision INTEGER NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_threads (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        state TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_facts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        visibility TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        result TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
`;

/**
 * A chat's rebuild (`memoryStore.ts`): `memory_rebuilds`, the run itself, and the staged tables holding what
 * it records until its swap: the same columns, uniqueness, and scene index as the record tables above, each
 * row going with its chat by cascade. `plan` is a JSON list of message-id arrays or `{ ids, greeting }`
 * windows with their stored greeting source, written once;
 * `cursor` counts the windows done and `revision` the staged set's writes, which is its own counter.
 * `sourceReplaced` is set in the commit of a whole-chat replace: the store's source generations live in
 * memory and start over with a process, and a run outlives one.
 * None of these is a record: they are in no snapshot walk, checkpoint, chat file, or inherit, and the
 * snapshot layout names none of them, so a restore leaves them behind with the chats it deletes.
 */
export const MEMORY_REBUILD_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS memory_rebuilds (
        chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        ${MEMORY_REBUILD_RUN_ID_COLUMN_SQL},
        revision INTEGER NOT NULL,
        sourceReplaced INTEGER NOT NULL DEFAULT 0,
        cursor INTEGER NOT NULL,
        total INTEGER NOT NULL,
        plan TEXT NOT NULL,
        reason TEXT,
        error TEXT,
        ${MEMORY_HELD_COLUMN_SQL}
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_staged_pages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS memory_staged_pages_scene ON memory_staged_pages (chatSeq) WHERE type = 'scene';
    CREATE TABLE IF NOT EXISTS memory_staged_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        createdRevision INTEGER NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_staged_threads (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        state TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_staged_facts (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        visibility TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS memory_staged_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        result TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
`;

export const MEMORY_EVENT_SOURCE_TABLES = [
    { events: MEMORY_TABLES.events.table, sources: LIVE_EVENT_SOURCES_TABLE },
    { events: MEMORY_STAGED_TABLES.events.table, sources: STAGED_EVENT_SOURCES_TABLE },
] as const;

/**
 * Message-to-event citations for live and staged records, keyed by chat incarnation. Created at open,
 * outside the snapshot and checkpoint layouts: triggers derive them on every insert, update, and
 * delete, including restore copies and writes by an older build. The event index bounds replacement
 * and deletion; the primary key finds events citing a changed message without reading their bodies.
 * Guards leave text SQLite cannot parse untouched and unindexed. Object sources with a string
 * `messageId` count whether anchored or not, matching `storedMemorySources` for ordinary JSON.stringify
 * output; crafted duplicate or NUL-containing keys can make SQLite's paths differ from JSON.parse.
 */
export const MEMORY_EVENT_SOURCES_SQL = MEMORY_EVENT_SOURCE_TABLES.map(({ events, sources }) => {
    // An outer upsert's DO UPDATE can override OR IGNORE, so duplicate citations are removed first.
    const insert = `
        INSERT OR IGNORE INTO ${sources} (chatSeq, messageId, eventId)
            SELECT DISTINCT NEW.chatSeq, json_extract(source.value, '$.messageId'), NEW.id
                FROM json_each(CASE WHEN json_valid(NEW.data) THEN NEW.data END, '$.sources') source
                WHERE json_type(CASE WHEN json_valid(NEW.data) THEN NEW.data END, '$.sources') = 'array'
                    AND source.type = 'object' AND json_type(source.value, '$.messageId') = 'text';`;
    const remove = `DELETE FROM ${sources} WHERE chatSeq = OLD.chatSeq AND eventId = OLD.id;`;
    return `
        CREATE TABLE IF NOT EXISTS ${sources} (
            chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
            messageId TEXT NOT NULL,
            eventId TEXT NOT NULL,
            PRIMARY KEY (chatSeq, messageId, eventId)
        ) STRICT, WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS ${sources}_event ON ${sources} (chatSeq, eventId);
        CREATE TRIGGER IF NOT EXISTS ${sources}_insert AFTER INSERT ON ${events}
        BEGIN
            ${insert}
        END;
        CREATE TRIGGER IF NOT EXISTS ${sources}_update AFTER UPDATE ON ${events}
        BEGIN
            ${remove}
            ${insert}
        END;
        CREATE TRIGGER IF NOT EXISTS ${sources}_delete AFTER DELETE ON ${events}
        BEGIN
            ${remove}
        END;
    `;
}).join("");

/** Timeline chapters' table is created at every open. Chapters cascade with their chat, and
 * `walkMemorySnapshot` restores them in `seq` order ahead of memory state and record rows. */
export const MEMORY_CHAPTERS_SQL = `
    CREATE TABLE IF NOT EXISTS memory_chapters (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
        id TEXT NOT NULL,
        data TEXT NOT NULL,
        UNIQUE (chatSeq, id)
    ) STRICT;
`;

/**
 * Lets reads of live memory pages, events, threads, and runs seek within a chat in storage order
 * without sorting. Created when missing at open, including staged restores, and outside the snapshot layout.
 */
export const MEMORY_ROUND_INDEXES_SQL = `
    CREATE INDEX IF NOT EXISTS memory_pages_chat_seq ON memory_pages (chatSeq, seq);
    CREATE INDEX IF NOT EXISTS memory_events_chat_seq ON memory_events (chatSeq, seq);
    CREATE INDEX IF NOT EXISTS memory_runs_chat_seq ON memory_runs (chatSeq, seq);
    CREATE INDEX IF NOT EXISTS memory_threads_chat_seq ON memory_threads (chatSeq, seq);
    CREATE INDEX IF NOT EXISTS memory_facts_chat_seq ON memory_facts (chatSeq, seq);
`;

/** Prompt fields stripped from runs selected by `pruneRunPrompts`. */
export const RUN_PROMPT_FIELDS = ["input", "patchInput"] as const;

/** Fixed-size aggregate groups survive receipt eviction and database restores. */
export function openMemoryRollups(db: DatabaseSync): void {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_run_rollups (
        chatSeq INTEGER PRIMARY KEY REFERENCES chats(seq) ON DELETE CASCADE, data TEXT NOT NULL)`);
}

export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Frozen unversioned indexes predate the compact kind. Only the import reference uses those definitions. */
export function runIndexSchema(runTable: string, legacy = false) {
    // Derived indexes only: snapshot/native restore table layouts remain unchanged. Unknown kinds
    // have the same writer semantics as listedRunKind; malformed JSON never evaluates json_extract.
    const auxiliaryKinds = legacy
        ? ["flush", "chapter", "threadReview"]
        : MEMORY_RUN_KINDS.filter((kind) => kind !== "record");
    const writer = `COALESCE(CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END, '')
        NOT IN (${auxiliaryKinds.map((kind) => `'${kind}'`).join(",")})`;
    // Names version the kind predicate; SQLite normalizes SQL text, so comparing it is not stable.
    const suffix = legacy ? "" : "_" + createHash("sha256").update(auxiliaryKinds.join(",")).digest("hex").slice(0, 8);
    const writerIndexes = {
        status: `${runTable}_writer_status${suffix}`,
        retry: `${runTable}_writer_retry${suffix}`,
        unrecorded: `${runTable}_writer_unrecorded${suffix}`,
    };
    const prompts = `CASE WHEN json_valid(data) THEN (${RUN_PROMPT_FIELDS.map((field) => `json_type(data, '$.${field}') IS NOT NULL`).join(" OR ")}) ELSE 0 END`;
    const protectedRun =
        "CASE WHEN json_valid(data) THEN (json_extract(data, '$.retryable') = 1 OR json_extract(data, '$.active') = 1) ELSE 0 END";
    const identifier = legacy ? (name: string) => name : quoteIdentifier;
    const sql = `
        CREATE INDEX IF NOT EXISTS ${runTable}_settled ON ${runTable}(chatSeq, seq) WHERE result != 'pending';
        CREATE INDEX IF NOT EXISTS ${runTable}_protected ON ${runTable}(chatSeq, seq) WHERE ${protectedRun};
        CREATE INDEX IF NOT EXISTS ${runTable}_prompts ON ${runTable}(chatSeq, seq) WHERE ${prompts};
        CREATE INDEX IF NOT EXISTS ${identifier(writerIndexes.status)} ON ${runTable}(chatSeq, seq)
            WHERE ${writer} AND result IN ('recorded', 'failed');
        CREATE INDEX IF NOT EXISTS ${identifier(writerIndexes.retry)} ON ${runTable}(chatSeq, seq)
            WHERE ${writer} AND result IN ('failed', 'skipped');
        CREATE INDEX IF NOT EXISTS ${identifier(writerIndexes.unrecorded)} ON ${runTable}(chatSeq, seq)
            WHERE ${writer} AND result != 'recorded';
    `;
    return { writer, writerIndexes, prompts, protectedRun, sql };
}

/** The live and previously shipped partial indexes a snapshot may carry on either run table. */
export function snapshotRunIndexesSql(): string {
    return [MEMORY_TABLES.runs.table, MEMORY_STAGED_TABLES.runs.table]
        .flatMap((table) => [runIndexSchema(table).sql, runIndexSchema(table, true).sql])
        .join("\n");
}
