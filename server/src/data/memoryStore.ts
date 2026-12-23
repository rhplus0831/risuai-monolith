import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { parseContextReport } from "../../../shared/contextReport.ts";
import type { Message } from "../../../shared/database.ts";
import type { SerializableHypaV3Data } from "../../../shared/memory.ts";
import { MAX_READ_RESPONSE_BYTES } from "../../../shared/resources.ts";
import {
    MEMORY_EVENT_STATUSES,
    MEMORY_FACT_VISIBILITIES,
    MEMORY_HEALTH_ROUND_BYTES,
    MEMORY_PAGE_TYPES,
    MEMORY_RECORD_KINDS,
    MEMORY_RUN_RESULTS,
    MEMORY_RUN_KINDS,
    MEMORY_USAGE_STAGES,
    MEMORY_CHARACTER_IDENTITY_BUDGET,
    MEMORY_SECTION_BUDGETS,
    MEMORY_THREAD_STATES,
    STRUCTURED_MEMORY_LIMITS,
    isMemoryChapter,
    isWriterRun,
    memoryChapterMark,
    memoryGreetingHashFields,
    memorySourceHashFields,
    memorySourceHashOf,
    memorySourceHashVersion,
    normalizeHeldCandidates,
    projectHypaV3Data,
    reconcileMemoryEvents,
    storedMemorySources,
    storedMemoryGreeting,
    writerFailing,
    writerPaused,
} from "../../../shared/structuredMemory.ts";
import type {
    MemoryChapter,
    MemoryEvent,
    MemoryFact,
    MemoryGreetingSource,
    MemoryHeldCandidate,
    MemoryManifest,
    MemoryPage,
    MemoryRun,
    MemoryRunKind,
    MemoryUsageStage,
    MemoryThread,
    StructuredMemoryChaptersAnswer,
    StructuredMemoryContents,
    StructuredMemoryFileSummary,
    StructuredMemoryHealthEntry,
    StructuredMemoryHealthFacts,
    StructuredMemoryRebuild,
    StructuredMemoryRebuildMode,
    StructuredMemoryRecordKind,
    StructuredMemoryRecordOf,
    StructuredMemoryRunsSummary,
    StructuredMemoryTrashPruneAnswer,
} from "../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { STAGED_CHAT_SEQS } from "./chatStore.ts";
import {
    isValidResourceId,
    nextRevision,
    ResourceConflictError,
    ResourceValidationError,
    serialize,
    snapshotRows,
    snapshotTableGroup,
} from "./resourceStore.ts";

/**
 * Structured memory's tables in the resource database (`MEMORY_TABLES_SQL` in
 * `server/src/data/chatStore.ts`): a chat's pages, events, threads, and writer runs, and `memory_state` with
 * the memory revision and whether a person declined adopting the chat's HypaV3 summaries. Appending an
 * auxiliary run preserves an existing revision because it changes no projected memory.
 * Every row belongs to a chat's incarnation and goes with it by cascade. `data` holds the whole record, so a
 * page's sections stay embedded in its row. A page in the trash (`trashedAt`) keeps its record and takes
 * `trashed` as its `type` column, which is what lists it apart from the chat's pages without a statement
 * reading `data`.
 *
 * The resource store owns the connection, the epoch, and the transactions: the writers here join the
 * caller's open transaction and never begin or commit one, so a caller can compose them with its own
 * work. Past `createMemoryTables`, only a restore writes these tables: its staged writer
 * (`createMemoryStagingSink`) and the install's copy (`copyStagedMemory`). SQLite triggers maintain the
 * derived message-to-event citation relations through every write path.
 *
 * A rebuild stages what it records in tables of its own (`createMemoryTables`' `rebuild`), one code path
 * with the live tables (`createRecordSet`), under a run row with a revision of its own. Nothing but that
 * surface reads them: reads, the snapshot walk, a checkpoint, and an inherit see only the live tables, so
 * the swap alone moves what a chat reads, as one ordinary `write`.
 *
 * The revision is a counter in `memory_state` and a token (`tokens.token(chatSeq, revision)`) everywhere
 * else: a token carries the chat's incarnation, so a writer that read a deleted chat cannot match the
 * chat recreated under its ids. An existing chat with no `memory_state` row is at revision 0.
 *
 * A write refuses invalid resource ids, non-string titles, closed values outside the lists in
 * `shared/structuredMemory.ts`, and final stored text over `MAX_READ_RESPONSE_BYTES`. Full record shape
 * is not validated here: the callers own it.
 */

type TokenFunctions = {
    token(seq: number, revision: number): string;
    parse(value: string): { seq: number; revision: number } | null;
};

type ChatRow = { seq: number };

/** The record each kind holds. */
export type MemoryRecordOf = StructuredMemoryRecordOf;

export type MemoryRecordKind = StructuredMemoryRecordKind;

/** An event as a writer hands it over: the store stamps `createdRevision`. */
export type MemoryEventWrite = Omit<MemoryEvent, "createdRevision">;

/**
 * What one write changes: records to insert or update by id, ids to remove, and a person's decline of
 * adopting the chat's HypaV3 summaries, which is one-way, so nothing here clears it. A decline moves the
 * revision as a record does, on a chat that has not declined yet; on one that has it names nothing.
 * Within each kind an id may be named only once, including removals: duplicate ids or an id both
 * written and removed refuse the whole write. The same id in different kinds is legal.
 */
export type MemoryChanges = {
    pages?: MemoryPage[];
    events?: MemoryEventWrite[];
    threads?: MemoryThread[];
    runs?: MemoryRun[];
    facts?: MemoryFact[];
    remove?: { pages?: string[]; events?: string[]; threads?: string[]; runs?: string[]; facts?: string[] };
    adoptionDeclined?: true;
    heldCandidates?: MemoryHeldCandidate[];
};

/** `wrote` is false when the change set named nothing, so the owner counts only real writes. */
export type MemoryWriteResult = { revision: string; wrote: boolean };

/**
 * Store listings include each row's stored size for server budgets. `adoptionDeclined` is
 * there only for a chat that declined.
 */
export type MemoryContents = Omit<StructuredMemoryContents, MemoryRecordKind | "trash"> & {
    [K in MemoryRecordKind | "trash"]: (StructuredMemoryContents[K][number] & { bytes: number })[];
} & { adoptionDeclined?: true };

/** One kind's metadata admitted by a round, and the first unserved cursor, if any. */
type MemoryContentsPage = { rows: { id: string; bytes: number }[]; next: number | null };

type MemoryPageOptions = {
    cursor: number;
    /** A null direction uses positions in storage order instead of seq cursors. */
    direction: "asc" | "desc" | null;
    byteBudget: number;
    rowCap?: number;
    ids?: readonly string[];
};

/** A chat as the revision check names it. */
export type MemoryChatRef = { characterId: string; chatId: string };

/** A record's body, with the memory revision an edit of it names. */
export type MemoryRecordRead<K extends MemoryRecordKind> = { revision: string; data: MemoryRecordOf[K] };

/** Each kind's records as their stored texts, in storage order: what `replace` makes a chat's memory. */
export type MemoryRowTexts = Readonly<Record<MemoryRecordKind, readonly string[]>>;

/**
 * `walkMemorySnapshot` delivers validated run rollups, chapters by `seq`, every `memory_state` row,
 * then each record table by `seq`. `row` is the record's columns after `chatSeq`, as `upsert` binds them.
 */
export type MemorySnapshotSink = {
    state(row: { chatSeq: number; revision: number; adoptionDeclined: number; heldCandidates: string }): void;
    record(kind: MemoryRecordKind, chatSeq: number, row: readonly (string | number)[]): void;
    /** Optional for validation-only consumers; staging always supplies it. */
    rollup?(chatSeq: number, data: string): void;
    chapter?(chatSeq: number, id: string, data: string): void;
};

/** One `memory_events` row of a snapshot, as `readSnapshotFile` collects it. */
export type MemoryEventRow = { readonly chatSeq: number; readonly data: string };

/** What sets one record table apart from the others; everything else is one code path. */
type MemoryTable = {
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

const MEMORY_TABLES: Record<MemoryRecordKind, MemoryTable> = {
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
        sourcesTable: "memory_event_sources",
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
export const MEMORY_RECORD_TABLES: Readonly<Record<MemoryRecordKind, string>> = Object.freeze({
    pages: MEMORY_TABLES.pages.table,
    events: MEMORY_TABLES.events.table,
    threads: MEMORY_TABLES.threads.table,
    runs: MEMORY_TABLES.runs.table,
    facts: MEMORY_TABLES.facts.table,
});

/** The tables a rebuild stages its records in, which differ from the live ones in their names alone. */
const MEMORY_STAGED_TABLES: Record<MemoryRecordKind, MemoryTable> = {
    pages: { ...MEMORY_TABLES.pages, table: "memory_staged_pages" },
    events: {
        ...MEMORY_TABLES.events,
        table: "memory_staged_events",
        sourcesTable: "memory_staged_event_sources",
    },
    threads: { ...MEMORY_TABLES.threads, table: "memory_staged_threads" },
    runs: { ...MEMORY_TABLES.runs, table: "memory_staged_runs" },
    facts: { ...MEMORY_TABLES.facts, table: "memory_staged_facts" },
};

/** Column names of the memory tables, in `PRAGMA table_xinfo` order (snapshot layout check). */
const MEMORY_TABLE_COLUMNS: Record<string, readonly string[]> = {
    memory_state: ["chatSeq", "revision", "adoptionDeclined", "heldCandidates"],
    memory_pages: ["seq", "chatSeq", "id", "type", "title", "data"],
    memory_events: ["seq", "chatSeq", "id", "title", "status", "createdRevision", "data"],
    memory_threads: ["seq", "chatSeq", "id", "title", "state", "data"],
    memory_runs: ["seq", "chatSeq", "id", "result", "data"],
};

/** `memory_state` in a snapshot from before `adoptionDeclined`, whose chats read as not declined. */
const MEMORY_STATE_COLUMNS_BEFORE_DECLINE: readonly string[] = ["chatSeq", "revision"];
const MEMORY_STATE_COLUMNS_BEFORE_HELD: readonly string[] = ["chatSeq", "revision", "adoptionDeclined"];

function checkedHeldText(text: unknown, where: string): string {
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_READ_RESPONSE_BYTES) {
        throw new ResourceValidationError(`${where}: invalid heldCandidates text or size`);
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new ResourceValidationError(`${where}: heldCandidates must be a JSON array`);
    }
    if (!Array.isArray(value)) {
        throw new ResourceValidationError(`${where}: heldCandidates must be a JSON array`);
    }
    return text;
}

function heldTextOf(entries: MemoryHeldCandidate[]): string {
    const { text, stored } = serialize(entries);
    if (Buffer.byteLength(text, "utf8") > MAX_READ_RESPONSE_BYTES) {
        throw new ResourceValidationError("heldCandidates exceeds the read size limit");
    }
    return JSON.stringify(normalizeHeldCandidates(stored));
}

function heldListing(text: string): { heldCandidates?: MemoryHeldCandidate[] } {
    if (text === "[]") return {};
    const heldCandidates = normalizeHeldCandidates(JSON.parse(text));
    return heldCandidates.length ? { heldCandidates } : {};
}

/** The columns a table of contents lists. */
function listedColumns({ titled, statusColumn }: MemoryTable): string[] {
    return ["id", ...(titled ? ["title"] : []), statusColumn];
}

/** The columns a write binds after `chatSeq`, in that order. */
function writtenColumns(description: MemoryTable): string[] {
    return [...listedColumns(description), ...(description.stamped ? ["createdRevision"] : []), "data"];
}

/** The insert of one record's row, which takes `seq` from the table. */
function insertRecordSql(description: MemoryTable): string {
    const written = writtenColumns(description);
    return `INSERT INTO ${description.table} (chatSeq, ${written.join(", ")}) VALUES (?${", ?".repeat(written.length)})`;
}

/** One record table's statements, built from its description. */
function prepareTable(db: DatabaseSync, description: MemoryTable) {
    const { table } = description;
    const listed = listedColumns(description);
    const pendingPatch = description.sourcesTable
        ? ", CASE WHEN json_valid(data) THEN json_type(data, '$.pendingPatch') = 'object' END AS pendingPatch"
        : "";
    const kind =
        description === MEMORY_TABLES.runs || description === MEMORY_STAGED_TABLES.runs
            ? ", CASE WHEN json_valid(data) THEN json_extract(data, '$.kind') END AS kind"
            : "";
    const fact =
        description === MEMORY_TABLES.facts || description === MEMORY_STAGED_TABLES.facts
            ? ", CASE WHEN json_valid(data) AND json_extract(data, '$.suppressed') = 1 THEN 1 END AS suppressed" +
              ", CASE WHEN json_valid(data) AND json_type(data, '$.holders') = 'array' AND EXISTS (SELECT 1 FROM json_each(data, '$.holders') WHERE json_valid(value) AND json_extract(value, '$.stance') = 'believes') THEN 1 END AS believes"
            : "";
    // An update leaves `id` and `createdRevision` as the row has them.
    const updates = writtenColumns(description)
        .filter((column) => column !== "id" && column !== "createdRevision")
        .map((column) => `${column} = excluded.${column}`);
    return {
        // `octet_length` takes the size from the row's header. Events, runs, and facts also read their JSON
        // for summary fields; text SQLite cannot parse leaves those fields absent.
        selectContents: db.prepare(
            `SELECT ${listed.join(", ")}, octet_length(data) AS bytes${pendingPatch}${kind}${fact} FROM ${table} WHERE chatSeq = ? ORDER BY seq`,
        ),
        // Live and staged record tables have (chatSeq, seq) indexes for storage-order reads without
        // a temp sort, installed at every open by createRecordSet.
        // On live reads, lazy iteration stops after the first unserved row (one lookahead).
        selectPage: {
            asc: db.prepare(
                `SELECT seq, id, octet_length(data) AS bytes FROM ${table} WHERE chatSeq = ? AND seq >= ? ORDER BY seq LIMIT ? OFFSET ?`,
            ),
            desc: db.prepare(
                `SELECT seq, id, octet_length(data) AS bytes FROM ${table} WHERE chatSeq = ? AND seq <= ? ORDER BY seq DESC LIMIT ?`,
            ),
        },
        count: db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE chatSeq = ?`),
        selectRecord: db.prepare(`SELECT data FROM ${table} WHERE chatSeq = ? AND id = ?`),
        selectSize: db.prepare(`SELECT octet_length(data) AS bytes FROM ${table} WHERE chatSeq = ? AND id = ?`),
        selectRows: db.prepare(`SELECT id, data FROM ${table} WHERE chatSeq = ? ORDER BY seq`),
        selectPromptRows: db.prepare(
            `SELECT id, data FROM ${table} WHERE chatSeq = ?${description.statusColumn === "type" ? " AND type != 'trashed'" : description.statusColumn === "state" ? " AND state NOT IN ('done', 'cancelled')" : ""} ORDER BY seq`,
        ),
        remove: db.prepare(`DELETE FROM ${table} WHERE chatSeq = ? AND id = ?`),
        removeAll: db.prepare(`DELETE FROM ${table} WHERE chatSeq = ?`),
        insert: db.prepare(insertRecordSql(description)),
        // Never `INSERT OR REPLACE`: an updated record keeps its `seq`.
        upsert: db.prepare(
            `${insertRecordSql(description)} ON CONFLICT (chatSeq, id) DO UPDATE SET ${updates.join(", ")}`,
        ),
    };
}

function refusal(kind: MemoryRecordKind, id: unknown, reason: string) {
    return new ResourceValidationError(`Memory ${kind} ${JSON.stringify(id)}: ${reason}`);
}

/** A record's row as `upsert` binds it, `id` first. */
type RecordRow = [id: string, ...columns: (string | number)[]];

/**
 * The `type` column of a page in the trash. The record keeps its true type; the column is what takes the
 * page out of every listing of the chat's pages, with no statement reading `data`.
 */
const TRASHED_PAGE_COLUMN = "trashed";

/**
 * Checks the fields a record gives its columns and returns the row up to its status column, every value
 * taken from `stored`, the record as stored. A live write and a snapshot's walk both come through here,
 * so one code path decides what a row's columns hold. `claimId` takes the id once it is valid, before
 * any other field is looked at, so the caller can refuse one it already saw. A page with `trashedAt`
 * takes `TRASHED_PAGE_COLUMN` as its `type` column; the scene page is refused one, so a trashed row is
 * never the chat's scene.
 */
function recordRow(kind: MemoryRecordKind, stored: Record<string, unknown>, claimId: (id: string) => void): RecordRow {
    const { titled, statusColumn, statusValues } = MEMORY_TABLES[kind];
    const { id, title } = stored;
    if (!isValidResourceId(id)) {
        throw refusal(kind, id, "invalid id");
    }
    claimId(id);
    const row: RecordRow = [id];
    if (titled) {
        if (typeof title !== "string") {
            throw refusal(kind, id, "title must be a string");
        }
        row.push(title);
    }
    const status = stored[statusColumn];
    if (typeof status !== "string" || !statusValues.includes(status)) {
        throw refusal(kind, id, `${statusColumn} must be one of ${statusValues.join(", ")}`);
    }
    if (kind === "pages" && stored.trashedAt !== undefined) {
        if (typeof stored.trashedAt !== "number") {
            throw refusal(kind, id, "trashedAt must be a number");
        }
        if (status === "scene") {
            throw refusal(kind, id, "the scene page cannot be trashed");
        }
        row.push(TRASHED_PAGE_COLUMN);
        return row;
    }
    row.push(status);
    return row;
}

/**
 * What `checkMemoryRow` reports of a row for the rules that span rows, each as soon as it is known: `id`
 * takes a valid id, `scene` a scene page.
 */
export type MemoryRowClaims = { id(id: string): void; scene(): void };

/** Claims that refuse a repeat, for one chat's rows of one kind: the same id in another kind is legal. */
export function memoryRowClaims(): MemoryRowClaims {
    const ids = new Set<string>();
    let scene = false;
    return {
        id(id) {
            if (ids.has(id)) {
                throw new ResourceValidationError("duplicate id in chat");
            }
            ids.add(id);
        },
        scene() {
            if (scene) {
                throw new ResourceValidationError("a second scene page in chat");
            }
            scene = true;
        },
    };
}

/**
 * Checks a record's stored text as a row of `kind` and returns the row as `insert` binds it, with `text`
 * verbatim as `data` and every other column taken from the record. A snapshot's rows, a checkpoint's
 * chunks, and `replace` all come through here, so a row one of them accepts the others accept, and each
 * keeps an element of an event's `sources` array that is not an object, since `text` is stored verbatim. A refusal
 * is a `ResourceValidationError` that opens with `where`. An event's `createdRevision` must lie within
 * `maxCreatedRevision`.
 */
export function checkMemoryRow(
    where: string,
    kind: MemoryRecordKind,
    text: string,
    claims: MemoryRowClaims,
    maxCreatedRevision: number,
): RecordRow {
    try {
        if (Buffer.byteLength(text, "utf8") > MAX_READ_RESPONSE_BYTES) {
            throw new ResourceValidationError(`data is longer than ${MAX_READ_RESPONSE_BYTES} bytes`);
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new ResourceValidationError("data is not JSON");
        }
        const { stored } = serialize(parsed);
        const record = isPlainObject(stored) ? stored : {};
        const row = recordRow(kind, record, (id) => claims.id(id));
        if (kind === "pages" && record.type === "scene") {
            claims.scene();
        }
        if (MEMORY_TABLES[kind].stamped) {
            const { createdRevision } = record;
            if (!isPositiveSafeInteger(createdRevision) || createdRevision > maxCreatedRevision) {
                throw new ResourceValidationError("invalid createdRevision");
            }
            row.push(createdRevision);
        }
        row.push(text);
        return row;
    } catch (error) {
        if (error instanceof ResourceValidationError) {
            throw new ResourceValidationError(`${where}: ${error.message}`);
        }
        throw error;
    }
}

/** One kind's part of a change set. */
type ChangedKind = { kind: MemoryRecordKind; records: readonly unknown[]; removed: readonly string[] };

function changedKinds(changes: Pick<MemoryChanges, MemoryRecordKind | "remove">): ChangedKind[] {
    return MEMORY_RECORD_KINDS.map((kind) => ({
        kind,
        records: changes[kind] ?? [],
        removed: changes.remove?.[kind] ?? [],
    }));
}

const namesNothing = (kinds: readonly ChangedKind[]) =>
    kinds.every(({ records, removed }) => records.length === 0 && removed.length === 0);

/** Prompt fields stripped from runs selected by `pruneRunPrompts`. */
const RUN_PROMPT_FIELDS = ["input", "patchInput"] as const;

/** Listings preserve the older writer-row shape for absent, explicit record, or unrecognized kinds. */
function listedRunKind(kind: unknown): Exclude<MemoryRunKind, "record"> | undefined {
    for (const known of MEMORY_RUN_KINDS) {
        if (known !== "record" && known === kind) return known;
    }
    return undefined;
}

/** One bounded SQL aggregation; record bodies never leave SQLite. */
function prepareRunSummary(db: DatabaseSync, filter = "") {
    const number = (path: string) => `CASE WHEN json_type(data, '${path}') IN ('integer', 'real')
        AND json_extract(data, '${path}') BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}
        THEN json_extract(data, '${path}') ELSE 0 END`;
    const kinds = MEMORY_RUN_KINDS.map((kind) => `'${kind}'`).join(", ");
    const stages = MEMORY_USAGE_STAGES.map((stage) => `'${stage}'`).join(", ");
    return db.prepare(`
        WITH bodies AS MATERIALIZED (
            SELECT result, CASE WHEN json_valid(data) THEN data ELSE '{}' END AS data
            FROM memory_runs WHERE chatSeq = ? ${filter}
        ), normalized AS MATERIALIZED (
            SELECT result,
                CASE WHEN json_extract(data, '$.kind') IN (${kinds})
                    THEN json_extract(data, '$.kind') ELSE 'record' END AS kind,
                ${number("$.inputTokens")} AS inputTokens,
                ${number("$.outputTokens")} AS outputTokens,
                ${number("$.durationMs")} AS durationMs,
                CASE WHEN json_type(data, '$.usage.stages') = 'array'
                    THEN json_extract(data, '$.usage.stages') ELSE '[]' END AS stages,
                COALESCE(json_type(data, '$.usage.stages') = 'array', 0) AS detailed,
                COALESCE(json_type(data, '$.receipt.patchDeferred') = 'true', 0) AS deferred
            FROM bodies
        ), metrics AS MATERIALIZED (
            SELECT *, deferred OR EXISTS (
                SELECT 1 FROM json_each(stages) s
                WHERE json_extract(CASE WHEN s.type = 'object' THEN s.value ELSE '{}' END, '$.status') = 'deferred'
            ) AS wasDeferred FROM normalized
        ), stageBodies AS (
            SELECT CASE WHEN s.type = 'object' THEN s.value ELSE '{}' END AS data
            FROM normalized, json_each(stages) s
        )
        SELECT 'total' AS category, '' AS name, COUNT(*) AS runs,
            COALESCE(SUM(inputTokens), 0) AS inputTokens, COALESCE(SUM(outputTokens), 0) AS outputTokens,
            COALESCE(SUM(durationMs), 0) AS durationMs, COALESCE(SUM(result = 'failed'), 0) AS failedRuns,
            COALESCE(SUM(wasDeferred), 0) AS deferredRuns, COALESCE(SUM(detailed), 0) AS detailedRuns, 0 AS calls
        FROM metrics
        UNION ALL
        SELECT 'kind', kind, COUNT(*), SUM(inputTokens), SUM(outputTokens), 0, 0, 0, 0, 0
        FROM metrics GROUP BY kind
        UNION ALL
        SELECT 'stage', json_extract(data, '$.stage'), 0,
            SUM(${number("$.inputTokens")}), SUM(${number("$.outputTokens")}), 0, 0, 0, 0, SUM(${number("$.calls")})
        FROM stageBodies WHERE json_extract(data, '$.stage') IN (${stages}) GROUP BY json_extract(data, '$.stage')
    `);
}

/** Fixed-size aggregate groups survive receipt eviction and database restores. */
export function openMemoryRollups(db: DatabaseSync): void {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_run_rollups (
        chatSeq INTEGER PRIMARY KEY REFERENCES chats(seq) ON DELETE CASCADE, data TEXT NOT NULL)`);
}
type RunAggregate = Record<string, string | number> & { category: string; name: string; runs: number };
function mergeRunAggregates(rows: RunAggregate[]): RunAggregate[] {
    const merged = new Map<string, RunAggregate>();
    for (const row of rows) {
        const key = JSON.stringify([row.category, row.name]);
        const previous = merged.get(key);
        if (!previous) merged.set(key, { ...row });
        else
            for (const [field, value] of Object.entries(row)) {
                if (typeof value === "number") previous[field] = Number(previous[field] ?? 0) + value;
            }
    }
    return [...merged.values()];
}
function reconcileChapters(db: DatabaseSync, seq: number): number {
    return Number(
        db
            .prepare(
                `DELETE FROM memory_chapters WHERE chatSeq = ? AND NOT EXISTS (
        SELECT 1 FROM json_each(memory_chapters.data, '$.events') member
        JOIN memory_events e ON e.chatSeq = memory_chapters.chatSeq AND e.id = json_extract(member.value, '$.id')
    )`,
            )
            .run(seq).changes,
    );
}

/**
 * The runs of a chat's history, `rows` in storage order, that keep their prompts: every `pending` run,
 * whose prompt is in flight, and the newest run that settled without recording (`failed` or `skipped`),
 * the one `replayedInput` reads once no run is pending. Every other run, recorded or superseded, has no
 * retry left that could send its prompt again.
 */
export function keptPromptRunIds(rows: readonly Pick<MemoryRun, "id" | "result" | "kind">[]): Set<string> {
    const kept = new Set<string>();
    const settled = rows.findLast((run) => isWriterRun(run) && (run.result === "failed" || run.result === "skipped"));
    if (settled) {
        kept.add(settled.id);
    }
    for (const { id, result } of rows.filter(isWriterRun)) {
        if (result === "pending") {
            kept.add(id);
        }
    }
    return kept;
}

const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Frozen unversioned indexes predate the compact kind. Only the import reference uses those definitions. */
function runIndexSchema(runTable: string, legacy = false) {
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

/**
 * Only index the last chat to cross the receipt limit. TEMP triggers keep the candidate rows current
 * through writes, restores and rollbacks. A different chat or another connection's commit needs a fresh
 * scan. Include unreadable rows so a failed JSON read still blocks eviction.
 */
function prepareReceiptProtection(db: DatabaseSync) {
    const candidate = (data: string) =>
        `CASE WHEN json_valid(${data}) THEN json_type(${data}, '$.pendingPatch.runId') = 'text' ELSE 1 END`;
    const track = `INSERT INTO memory_patch_receipts SELECT new.seq
        WHERE EXISTS (SELECT 1 FROM memory_receipt_chat WHERE chatSeq = new.chatSeq)
            AND ${candidate("new.data")};`;
    const forget = "DELETE FROM memory_patch_receipts WHERE eventSeq = old.seq;";
    db.exec(`
        CREATE TEMP TABLE memory_receipt_chat (chatSeq INTEGER PRIMARY KEY, version INTEGER NOT NULL);
        CREATE TEMP TABLE memory_patch_receipts (eventSeq INTEGER PRIMARY KEY);
        CREATE TEMP TRIGGER memory_receipt_insert AFTER INSERT ON main.memory_events BEGIN ${track} END;
        CREATE TEMP TRIGGER memory_receipt_update AFTER UPDATE ON main.memory_events BEGIN ${forget} ${track} END;
        CREATE TEMP TRIGGER memory_receipt_delete AFTER DELETE ON main.memory_events BEGIN ${forget} END;`);
    const version = db.prepare("PRAGMA data_version");
    const indexed = db.prepare("SELECT 1 FROM memory_receipt_chat WHERE chatSeq = ? AND version = ?");
    const remember = db.prepare("INSERT INTO memory_receipt_chat VALUES (?, ?)");
    const scan = db.prepare(`INSERT INTO memory_patch_receipts SELECT seq FROM memory_events
        WHERE chatSeq = ? AND ${candidate("data")}`);
    const patches = db.prepare(`SELECT json_extract(e.data, '$.pendingPatch.runId') AS id
        FROM memory_patch_receipts p CROSS JOIN memory_events e ON e.seq = p.eventSeq`);
    const cursor = db.prepare(
        "SELECT CASE WHEN octet_length(meta) <= 65536 THEN meta END AS key FROM chatMetadata WHERE chatSeq = ?",
    );
    const damaged = db.prepare("SELECT 1 FROM chatMetadata WHERE chatSeq = ? AND NOT json_valid(meta)");
    const texts = db.prepare(`SELECT value FROM chatMetadata, json_tree(chatMetadata.meta)
        WHERE chatMetadata.chatSeq = ? AND json_tree.type = 'text'`);
    // One small metadata value, keyed by its exact stored text so edits and rollbacks cannot reuse stale ids.
    let cached: { key: string; ids: string[] } | undefined;
    return (seq: number): Set<string> | null => {
        const key = cursor.get(seq)?.key;
        let ids = cached && cached.key === key ? cached.ids : undefined;
        if (!ids) {
            if (damaged.get(seq)) return null;
            ids = texts.all(seq).map(({ value }) => String(value));
            cached = typeof key === "string" ? { key, ids } : undefined;
        }
        const current = Number(version.get()?.data_version);
        if (!indexed.get(seq, current)) {
            db.exec("DELETE FROM memory_receipt_chat; DELETE FROM memory_patch_receipts;");
            scan.run(seq);
            remember.run(seq, current);
        }
        const protectedIds = new Set(ids);
        for (const { id } of patches.iterate()) protectedIds.add(String(id));
        return protectedIds;
    };
}

function prepareReceiptRollup(db: DatabaseSync) {
    return {
        previous: db.prepare("SELECT data FROM memory_run_rollups WHERE chatSeq = ?"),
        summary: prepareRunSummary(db, "AND id IN (SELECT value FROM json_each(?))"),
        save: db.prepare(
            "INSERT INTO memory_run_rollups VALUES (?, ?) ON CONFLICT(chatSeq) DO UPDATE SET data = excluded.data",
        ),
        remove: db.prepare("DELETE FROM memory_runs WHERE chatSeq = ? AND id IN (SELECT value FROM json_each(?))"),
    };
}

/**
 * One set of record tables with every rule a write over them follows: the live tables and a rebuild's
 * staged ones are two of these, so the two cannot differ in a rule. Every statement is built from
 * `descriptions`, and the caller owns the counter the revision moves in.
 */
function createRecordSet(db: DatabaseSync, descriptions: Record<MemoryRecordKind, MemoryTable>, maxRunReceipts = 500) {
    for (const { table } of Object.values(descriptions)) {
        db.exec(`CREATE INDEX IF NOT EXISTS ${table}_chat_seq ON ${table}(chatSeq, seq)`);
    }
    const runTable = descriptions.runs.table;
    const { writer, writerIndexes, prompts, protectedRun, sql } = runIndexSchema(runTable);
    const expected = new Set(Object.values(writerIndexes));
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").all(runTable);
    for (const { name } of indexes) {
        if (typeof name === "string" && name.startsWith(`${runTable}_writer_`) && !expected.has(name)) {
            db.exec(`DROP INDEX ${quoteIdentifier(name)}`);
        }
    }
    db.exec(sql);
    const protectedRuns = db.prepare(`SELECT id FROM ${runTable} WHERE chatSeq = ? AND ${protectedRun}`);
    const oldReceipts = db.prepare(`SELECT id FROM ${runTable} WHERE chatSeq = ? AND result != 'pending'
        AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT -1 OFFSET ?`);
    const beyondReceiptLimit = db.prepare(
        `SELECT 1 FROM ${runTable} WHERE chatSeq = ? AND result != 'pending' ORDER BY seq DESC LIMIT 1 OFFSET ?`,
    );
    const latestRetry = db.prepare(`SELECT id FROM ${runTable} WHERE chatSeq = ?
        AND ${writer} AND result IN ('failed', 'skipped') ORDER BY seq DESC LIMIT 1`);
    const retryRun = db.prepare(`SELECT data FROM ${runTable} WHERE chatSeq = ?
        AND ${writer} AND result != 'recorded' ORDER BY seq DESC LIMIT 1`);
    const writerStatus = db.prepare(`SELECT id, result, octet_length(data) AS bytes FROM ${runTable}
        WHERE chatSeq = ? AND ${writer} AND result IN ('recorded', 'failed') ORDER BY seq DESC LIMIT ?`);
    const latestRecordedWriter = db.prepare(`SELECT id FROM ${runTable} WHERE chatSeq = ?
        AND ${writer} AND result IN ('recorded', 'failed') AND result = 'recorded' ORDER BY seq DESC LIMIT 1`);
    const selectRunsHoldingPrompts = db.prepare(`SELECT id, data FROM ${runTable}
        WHERE chatSeq = ? AND ${prompts} AND NOT (${writer} AND (result = 'pending' OR id IS ?)) ORDER BY seq`);
    // The row keeps its `seq` and its columns: the result does not change, only the stored text.
    const updateRunData = db.prepare(`UPDATE ${descriptions.runs.table} SET data = ? WHERE chatSeq = ? AND id = ?`);
    const selectCitingEvents = db.prepare(
        `SELECT ${listedColumns(descriptions.events)
            .map((column) => `e.${column}`)
            .join(", ")}, ` +
            "CASE WHEN json_valid(e.data) THEN json_type(e.data, '$.pendingPatch') = 'object' END AS pendingPatch, " +
            `octet_length(e.data) AS bytes FROM ${descriptions.events.table} e WHERE e.chatSeq = ? ` +
            `AND e.id IN (SELECT eventId FROM ${descriptions.events.sourcesTable} ` +
            "WHERE chatSeq = ? AND messageId IN (SELECT value FROM json_each(?))) ORDER BY e.seq",
    );
    const selectCreatedRevision = db.prepare(
        `SELECT createdRevision FROM ${descriptions.events.table} WHERE chatSeq = ? AND id = ?`,
    );
    const selectScenePage = db.prepare(
        `SELECT id FROM ${descriptions.pages.table} WHERE chatSeq = ? AND type = 'scene'`,
    );
    const selectTrashedPages = db.prepare(
        `SELECT data FROM ${descriptions.pages.table} WHERE chatSeq = ? AND type = '${TRASHED_PAGE_COLUMN}' ORDER BY seq`,
    );
    const tables = {
        pages: prepareTable(db, descriptions.pages),
        events: prepareTable(db, descriptions.events),
        threads: prepareTable(db, descriptions.threads),
        runs: prepareTable(db, descriptions.runs),
        facts: prepareTable(db, descriptions.facts),
    };

    /**
     * Refuses a change set that would leave a chat with anything but the scene page it has. A second
     * one is refused: two in the set, or one while the chat keeps another. The existing page must be the
     * same id or among `removed`, since removals run first; rewriting it to another type in the same set
     * is refused too, so the order of the upserts can never reach `memory_pages_scene`. Losing it is
     * refused as well: `removed` naming it with no scene row in the set, or a row retyping it. Replacing
     * it in one set is fine. A whole-memory clear can remove it with no page upserts. A chat with no
     * scene page yet has none to lose: the writer makes it. `rows` start with `id`, `title`, `type`.
     */
    function assertOneScene(
        seq: number,
        rows: readonly (string | number)[][],
        removed: ReadonlySet<string>,
        allowSceneRemoval: boolean,
    ) {
        if (rows.length === 0 && removed.size === 0) {
            return;
        }
        const [scene, second] = rows.filter(([, , type]) => type === "scene").map(([id]) => id);
        const kept = selectScenePage.get(seq) as { id: string } | undefined;
        if (second !== undefined || (scene !== undefined && kept && kept.id !== scene && !removed.has(kept.id))) {
            throw refusal("pages", second ?? scene, "a chat holds one scene page");
        }
        if (scene === undefined && kept) {
            if (removed.has(kept.id) && !(allowSceneRemoval && rows.length === 0)) {
                throw refusal("pages", kept.id, "the scene page can only be replaced in one write");
            }
            if (rows.some(([id]) => id === kept.id)) {
                throw refusal("pages", kept.id, "the scene page keeps its type");
            }
        }
    }

    /**
     * Checks one kind's records and removals and returns the records as `upsert` binds them, every
     * value taken from the record as stored (`toJSON` applies). Reads only. `revision` is the one the
     * write moves to, which a new event is stamped with; an existing event keeps its own, in the column
     * and in the stored record alike, whatever the input held. The size is the final text's: `data`
     * embeds a page's sections and `STRUCTURED_MEMORY_LIMITS` bounds no body, so this is what keeps
     * every row within the read budget.
     */
    function prepareKind(
        kind: MemoryRecordKind,
        seq: number,
        revision: number,
        records: readonly unknown[],
        removed: readonly string[],
        allowSceneRemoval: boolean,
    ): (string | number)[][] {
        const { stamped } = descriptions[kind];
        const writtenIds = new Set<string>();
        const rows = records.map((record) => {
            const serialized = serialize(record);
            const stored = isPlainObject(serialized.stored) ? serialized.stored : {};
            const row = recordRow(kind, stored, (id) => {
                if (writtenIds.has(id)) {
                    throw refusal(kind, id, "written twice");
                }
                writtenIds.add(id);
            });
            const [id] = row;
            let { text } = serialized;
            if (stamped) {
                const existing = selectCreatedRevision.get(seq, id) as { createdRevision: number } | undefined;
                const createdRevision = existing?.createdRevision ?? revision;
                ({ text } = serialize({ ...stored, createdRevision }));
                row.push(createdRevision);
            }
            if (Buffer.byteLength(text, "utf8") > MAX_READ_RESPONSE_BYTES) {
                throw refusal(kind, id, `stored text is longer than ${MAX_READ_RESPONSE_BYTES} bytes`);
            }
            row.push(text);
            return row;
        });
        const removedIds = new Set<string>();
        for (const id of removed) {
            if (!isValidResourceId(id)) {
                throw refusal(kind, id, "invalid id");
            }
            if (writtenIds.has(id)) {
                throw refusal(kind, id, "both written and removed");
            }
            if (removedIds.has(id)) {
                throw refusal(kind, id, "removed twice");
            }
            removedIds.add(id);
        }
        if (kind === "pages") {
            assertOneScene(seq, rows, removedIds, allowSceneRemoval);
        }
        return rows;
    }

    const protection = descriptions === MEMORY_TABLES ? prepareReceiptProtection(db) : null;
    const hasRollups = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memory_run_rollups'");
    let rollup: ReturnType<typeof prepareReceiptRollup> | undefined;

    /** Keep recent settled receipts and roll older usage into bounded persistent aggregates. */
    function pruneRunReceipts(seq: number): void {
        if (!protection || !beyondReceiptLimit.get(seq, maxRunReceipts)) return;
        const protectedIds = protection(seq);
        if (!protectedIds) return;
        const retry = latestRetry.get(seq) as { id: string } | undefined;
        if (retry) protectedIds.add(retry.id);
        const recentWriters = writerStatus.all(
            seq,
            STRUCTURED_MEMORY_LIMITS.consecutiveFailures,
        ) as MemoryContents["runs"];
        for (const { id } of recentWriters) protectedIds.add(id);
        if (!recentWriters.some(({ result }) => result === "recorded")) {
            const recorded = latestRecordedWriter.get(seq) as { id: string } | undefined;
            if (recorded) protectedIds.add(recorded.id);
        }
        for (const row of protectedRuns.all(seq)) protectedIds.add(String(row.id));
        const evicted = (
            oldReceipts.all(seq, JSON.stringify([...protectedIds]), maxRunReceipts) as { id: string }[]
        ).map((row) => row.id);
        if (!evicted.length) return;
        const encoded = JSON.stringify(evicted);
        // The first eviction can roll back the table creation as well as its contents.
        if (!hasRollups.get()) openMemoryRollups(db);
        rollup ??= prepareReceiptRollup(db);
        const previous = rollup.previous.get(seq);
        const aggregate = mergeRunAggregates([
            ...(previous ? (JSON.parse(String(previous.data)) as RunAggregate[]) : []),
            ...(rollup.summary.all(seq, encoded) as RunAggregate[]),
        ]);
        rollup.save.run(seq, JSON.stringify(aggregate));
        rollup.remove.run(seq, encoded);
    }
    /**
     * Strips `input` and `patchInput` from runs found by `selectRunsHoldingPrompts` in the partial
     * prompt index. The query excludes pending writer runs and `latestRetry`, the newest failed or
     * skipped writer run. Pruned rows leave the index in the same transaction.
     */
    function pruneRunPrompts(seq: number): void {
        const kept = (latestRetry.get(seq) as { id: string } | undefined)?.id ?? null;
        for (const { id, data } of selectRunsHoldingPrompts.all(seq, kept) as { id: string; data: string }[]) {
            const record = JSON.parse(data) as Record<string, unknown>;
            if (!RUN_PROMPT_FIELDS.some((field) => field in record)) {
                continue;
            }
            for (const field of RUN_PROMPT_FIELDS) {
                delete record[field];
            }
            updateRunData.run(serialize(record).text, seq, id);
        }
        pruneRunReceipts(seq);
    }

    return {
        tables,
        writerStatus(seq: number) {
            return (
                writerStatus.all(seq, STRUCTURED_MEMORY_LIMITS.consecutiveFailures) as MemoryContents["runs"]
            ).reverse();
        },
        retryRun(seq: number): MemoryRun | null {
            const row = retryRun.get(seq) as { data: string } | undefined;
            return row ? (JSON.parse(row.data) as MemoryRun) : null;
        },
        bodies(seq: number, kinds: readonly MemoryRecordKind[], promptOnly = false) {
            return Object.fromEntries(
                MEMORY_RECORD_KINDS.map((kind) => [
                    kind,
                    kinds.includes(kind)
                        ? [...(promptOnly ? tables[kind].selectPromptRows : tables[kind].selectRows).iterate(seq)].map(
                              (row) => JSON.parse(String(row.data)),
                          )
                        : [],
                ]),
            ) as { [K in MemoryRecordKind]: MemoryRecordOf[K][] };
        },
        /** The pages in the trash, parsed: `bodies` leaves them out under `promptOnly`. */
        trashedPages(seq: number): MemoryPage[] {
            return selectTrashedPages.all(seq).map((row) => JSON.parse(String(row.data)) as MemoryPage);
        },

        pruneRunPrompts,
        pruneRunReceipts,

        /**
         * Each kind's table of contents, returning no record's body. SQLite reads event JSON for the
         * pending mark and run JSON for its kind. Only an object adds the pending mark. `citing` limits the event list to
         * events citing any of those message ids, once each. A page row whose column says trashed is
         * listed in `trash`, by id and title alone, so every reader that starts from `pages` leaves it out.
         * With `kinds`, only those tables are read; every other list is empty.
         */
        listing(
            seq: number,
            citing?: readonly string[],
            kinds: readonly MemoryRecordKind[] = MEMORY_RECORD_KINDS,
        ): Omit<MemoryContents, "revision" | "adoptionDeclined"> {
            const pages: MemoryContents["pages"] = [];
            const trash: MemoryContents["trash"] = [];
            const rows = (kinds.includes("pages") ? tables.pages.selectContents.all(seq) : []) as {
                id: string;
                title: string;
                type: string;
                bytes: number;
            }[];
            for (const row of rows) {
                if (row.type === TRASHED_PAGE_COLUMN) {
                    trash.push({ id: row.id, title: row.title, bytes: row.bytes });
                } else {
                    pages.push(row as MemoryContents["pages"][number]);
                }
            }
            const events = (
                kinds.includes("events")
                    ? citing === undefined
                        ? tables.events.selectContents.all(seq)
                        : selectCitingEvents.all(seq, seq, JSON.stringify(citing))
                    : []
            ) as (Omit<MemoryContents["events"][number], "pendingPatch"> & { pendingPatch: number | null })[];
            const runs = (kinds.includes("runs") ? tables.runs.selectContents.all(seq) : []) as (Omit<
                MemoryContents["runs"][number],
                "kind"
            > & { kind: unknown })[];
            return {
                pages,
                trash,
                events: events.map(({ pendingPatch, ...row }) => ({
                    ...row,
                    ...(pendingPatch === 1 ? { pendingPatch: true as const } : {}),
                })),
                threads: (kinds.includes("threads")
                    ? tables.threads.selectContents.all(seq)
                    : []) as MemoryContents["threads"],
                facts: (
                    (kinds.includes("facts") ? tables.facts.selectContents.all(seq) : []) as (Omit<
                        MemoryContents["facts"][number],
                        "suppressed" | "believes"
                    > & { suppressed: number | null; believes: number | null })[]
                ).map(({ id, visibility, bytes, suppressed, believes }) => ({
                    id,
                    visibility,
                    bytes,
                    ...(suppressed === 1 ? { suppressed: true as const } : {}),
                    ...(believes === 1 ? { believes: true as const } : {}),
                })),
                runs: runs.map(({ kind, ...row }) => {
                    const known = listedRunKind(kind);
                    return { ...row, ...(known ? { kind: known } : {}) };
                }),
            };
        },

        /** One record by id, parsed, or null. */
        record<K extends MemoryRecordKind>(seq: number, kind: K, id: string): MemoryRecordOf[K] | null {
            const row = tables[kind].selectRecord.get(seq, id) as { data: string } | undefined;
            return row ? (JSON.parse(row.data) as MemoryRecordOf[K]) : null;
        },

        /**
         * Removals, then upserts, then with `pruneRunPrompts` the prune of the chat's run prompts over
         * the rows as they now stand, as the revision after `current`, which it answers for the caller
         * to store. Every refusal comes before the first statement that writes.
         */
        write(
            seq: number,
            current: number,
            kinds: readonly ChangedKind[],
            options: { pruneRunPrompts?: boolean; allowSceneRemoval?: boolean } = {},
        ): number {
            const revision = nextRevision(current, 1);
            const prepared = kinds.map(({ kind, records, removed }) => ({
                kind,
                removed,
                rows: prepareKind(kind, seq, revision, records, removed, options.allowSceneRemoval === true),
            }));
            for (const { kind, removed } of prepared) {
                for (const id of removed) {
                    tables[kind].remove.run(seq, id);
                }
            }
            for (const { kind, rows } of prepared) {
                for (const row of rows) {
                    tables[kind].upsert.run(seq, ...row);
                }
            }
            if (options.pruneRunPrompts === true) {
                pruneRunPrompts(seq);
            } else if (
                kinds.some(({ kind, records, removed }) => kind === "runs" && (records.length || removed.length))
            ) {
                pruneRunReceipts(seq);
            }
            return revision;
        },
    };
}

/** A persisted window: legacy message ids, or ids with the greeting source fixed at the run's start. */
export type MemoryRebuildPlanEntry = readonly string[] | { ids: readonly string[]; greeting: MemoryGreetingSource };

/** The row of a chat's run but its plan, which only `rebuild.plan` reads. */
type RebuildRow = {
    runId: string;
    mode: StructuredMemoryRebuildMode;
    revision: number;
    sourceReplaced: number;
    cursor: number;
    total: number;
    reason: string | null;
    error: string | null;
};

/** Display-only synopses. The caller owns each mutation's transaction and epoch. */
function createChapterTables(db: DatabaseSync, selectChat: StatementSync, revisionToken: (seq: number) => string) {
    const chapterBytes = db.prepare(
        "SELECT COALESCE(SUM(octet_length(data)), 0) AS bytes FROM memory_chapters WHERE chatSeq = ?",
    );
    const chapterRows = db.prepare("SELECT data FROM memory_chapters WHERE chatSeq = ? ORDER BY seq");
    // Connection-local derived claims cover malformed legacy chapters too. TEMP triggers keep
    // them transactionally correct through replacements, cascades, restores and rollbacks, without
    // adding anything to the validated snapshot schema.
    // Use the same JSON.parse semantics as the legacy reader (including duplicate JSON keys).
    // Encode each id once more so SQLite cannot change a malformed legacy id's UTF-16 spelling.
    db.function("memory_chapter_claim_ids", { deterministic: true }, (text) => {
        const chapter = parsed(String(text));
        const ids =
            isPlainObject(chapter) && Array.isArray(chapter.events)
                ? chapter.events.flatMap((entry) =>
                      isPlainObject(entry) && typeof entry.id === "string" ? [JSON.stringify(entry.id)] : [],
                  )
                : [];
        return JSON.stringify(ids);
    });
    const claims = (prefix: string) => `SELECT ${prefix}.chatSeq, ${prefix}.seq, member.value
        FROM json_each(memory_chapter_claim_ids(${prefix}.data)) member`;
    db.exec(`CREATE TEMP TABLE memory_chapter_claims (chatSeq INTEGER, chapterSeq INTEGER, eventId TEXT,
        PRIMARY KEY(chapterSeq, eventId));
        CREATE INDEX temp.memory_chapter_claims_event ON memory_chapter_claims(chatSeq, eventId, chapterSeq);
        CREATE TEMP TABLE memory_chapter_versions (chatSeq INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
        CREATE TEMP TABLE memory_chapter_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        INSERT OR IGNORE INTO memory_chapter_claims SELECT c.chatSeq, c.seq, member.value
            FROM memory_chapters c, json_each(memory_chapter_claim_ids(c.data)) member;
        CREATE TEMP TRIGGER memory_chapter_claims_insert AFTER INSERT ON main.memory_chapters BEGIN
            INSERT OR IGNORE INTO memory_chapter_claims ${claims("new")};
            INSERT INTO memory_chapter_versions VALUES(new.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;
        CREATE TEMP TRIGGER memory_chapter_claims_update AFTER UPDATE ON main.memory_chapters BEGIN
            DELETE FROM memory_chapter_claims WHERE chapterSeq = old.seq;
            INSERT OR IGNORE INTO memory_chapter_claims ${claims("new")};
            INSERT INTO memory_chapter_versions VALUES(new.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;
        CREATE TEMP TRIGGER memory_chapter_claims_delete AFTER DELETE ON main.memory_chapters BEGIN
            DELETE FROM memory_chapter_claims WHERE chapterSeq = old.seq;
            INSERT INTO memory_chapter_versions VALUES(old.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;
        CREATE TEMP TRIGGER memory_chapter_version_delete AFTER DELETE ON main.chats BEGIN
            DELETE FROM memory_chapter_versions WHERE chatSeq = old.seq;
        END;`);
    const dataVersion = db.prepare("PRAGMA data_version");
    const getSeenVersion = db.prepare("SELECT value FROM memory_chapter_meta WHERE key = 'data_version'");
    const setSeenVersion = db.prepare(
        "INSERT INTO memory_chapter_meta (key, value) VALUES ('data_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    setSeenVersion.run(Number(dataVersion.get()?.data_version));
    function refreshClaims(): number {
        const current = Number(dataVersion.get()?.data_version);
        const seen = Number(getSeenVersion.get()?.value ?? -1);
        if (current !== seen) {
            // Other connections do not execute our TEMP triggers. Rebuild only after an external
            // commit; keeping seen data_version in TEMP ensures rollbacks undo both together.
            db.exec(`DELETE FROM memory_chapter_claims;
                INSERT OR IGNORE INTO memory_chapter_claims SELECT c.chatSeq, c.seq, member.value
                    FROM memory_chapters c, json_each(memory_chapter_claim_ids(c.data)) member;
                DELETE FROM memory_chapter_versions WHERE chatSeq NOT IN (SELECT seq FROM chats);`);
            setSeenVersion.run(current);
        }
        return current;
    }
    const version = db.prepare("SELECT revision FROM memory_chapter_versions WHERE chatSeq = ?");
    const ownedClaims = db.prepare(`SELECT claims.eventId FROM memory_chapter_claims claims
        JOIN memory_chapters chapter ON chapter.seq = claims.chapterSeq WHERE claims.chatSeq = ? AND chapter.id IS NOT ?`);
    const collision = db.prepare(`SELECT 1 FROM json_each(?) requested
        JOIN memory_chapter_claims claims ON claims.chatSeq = ? AND claims.eventId = requested.value
        JOIN memory_chapters chapter ON chapter.seq = claims.chapterSeq WHERE chapter.id IS NOT ? LIMIT 1`);
    const hasChapter = db.prepare("SELECT 1 FROM memory_chapters WHERE chatSeq = ? AND id = ?");
    const addChapter = db.prepare("INSERT INTO memory_chapters (chatSeq, id, data) VALUES (?, ?, ?)");
    const deleteChapter = db.prepare("DELETE FROM memory_chapters WHERE chatSeq = ? AND id = ?");
    const updateChapter = db.prepare("UPDATE memory_chapters SET data = ? WHERE chatSeq = ? AND id = ?");
    const hasEvent = db.prepare("SELECT 1 FROM memory_events WHERE chatSeq = ? AND id = ?");
    const memberEvent = db.prepare(
        "SELECT data FROM memory_events WHERE chatSeq = ? AND id = ? AND status != 'retracted'",
    );

    function parsed(data: string): unknown {
        try {
            return JSON.parse(data);
        } catch {
            return null;
        }
    }

    function requireChatSeq(characterId: string, chatId: string): number {
        const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
        if (!chat) throw new ResourceConflictError(null);
        return chat.seq;
    }

    // Claims are indexed even when a legacy chapter's other fields cannot be displayed.
    function* ownedEventIds(seq: number, exceptChapterId: string | null) {
        refreshClaims();
        for (const row of ownedClaims.iterate(seq, exceptChapterId)) yield JSON.parse(String(row.eventId)) as string;
    }

    function serializeChapter(chapter: MemoryChapter) {
        const { stored, text } = serialize(chapter);
        if (Buffer.byteLength(text, "utf8") > MAX_READ_RESPONSE_BYTES) {
            throw new ResourceValidationError(`Stored chapter is longer than ${MAX_READ_RESPONSE_BYTES} bytes`);
        }
        if (!isMemoryChapter(stored)) throw new ResourceValidationError("Invalid memory chapter");
        return { stored, text };
    }

    function save(seq: number, chapter: MemoryChapter, oldId: string | null) {
        refreshClaims();
        const { stored, text } = serializeChapter(chapter);
        if (hasChapter.get(seq, stored.id)) throw new ResourceValidationError("Chapter id already exists");

        for (const { id, mark } of stored.events) {
            const row = memberEvent.get(seq, id) as { data: string } | undefined;
            // The JSON body preserves the exact UTF-16 title used by coverage, including lone surrogates.
            const event = row && parsed(row.data);
            if (!isPlainObject(event) || event.status === "retracted") {
                throw new ResourceValidationError("Chapter event is missing or retracted");
            }
            const date = isPlainObject(event.storyTime) ? event.storyTime.date : undefined;
            if (memoryChapterMark(event.title, event.summary, date) !== mark) {
                throw new ResourceValidationError("Chapter event has changed");
            }
        }
        if (collision.get(JSON.stringify(stored.events.map(({ id }) => JSON.stringify(id))), seq, oldId)) {
            throw new ResourceValidationError("Chapter event already belongs to another chapter");
        }
        if (oldId !== null) deleteChapter.run(seq, oldId);
        addChapter.run(seq, stored.id, text);
        reconcileChapters(db, seq);
    }

    return {
        revision(seq: number): string {
            return `${refreshClaims()}:${version.get(seq)?.revision ?? 0}`;
        },
        list(
            characterId: string,
            chatId: string,
            budgetBytes = Infinity,
        ): StructuredMemoryChaptersAnswer | "tooLarge" | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            const { bytes } = chapterBytes.get(chat.seq) as { bytes: number };
            if (bytes > budgetBytes) return "tooLarge";
            const chapters: MemoryChapter[] = [];
            for (const row of chapterRows.iterate(chat.seq)) {
                const chapter = parsed(row.data as string);
                if (isMemoryChapter(chapter)) chapters.push(chapter);
            }
            return { revision: revisionToken(chat.seq), chapters };
        },
        claimedEventIds(characterId: string, chatId: string): Set<string> {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return new Set(chat && ownedEventIds(chat.seq, null));
        },
        add(characterId: string, chatId: string, chapter: MemoryChapter) {
            save(requireChatSeq(characterId, chatId), chapter, null);
        },
        replace(characterId: string, chatId: string, chapterId: string, chapter: MemoryChapter) {
            const seq = requireChatSeq(characterId, chatId);
            if (!isValidResourceId(chapterId) || !hasChapter.get(seq, chapterId)) {
                throw new ResourceValidationError("Chapter to replace is gone");
            }
            save(seq, chapter, chapterId);
        },
        remove(characterId: string, chatId: string, ids: readonly string[]): number | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            let removed = 0;
            for (const id of ids) removed += Number(deleteChapter.run(chat.seq, id).changes);
            return removed + reconcileChapters(db, chat.seq);
        },
        /** Prepare changed memberships while old events exist; apply only after the live write succeeds. */
        planRemap(seq: number, changes: MemoryChanges): (() => void) | undefined {
            const replacing = changes.remove?.events;
            const replacements = changes.events;
            if (!replacing?.length || !replacements?.length) return;
            const claimed = new Set(ownedEventIds(seq, null));
            if (!claimed.size || !replacing.some((id) => claimed.has(id))) return;
            const bySource = new Map<string, string[]>();
            const greetings: string[] = [];
            for (const event of replacements) {
                if (event.status === "retracted") continue;
                for (const { messageId } of storedMemorySources(event.sources)) {
                    const ids = bySource.get(messageId);
                    if (ids) ids.push(event.id);
                    else bySource.set(messageId, [event.id]);
                }
                if (storedMemoryGreeting(event.greeting)) greetings.push(event.id);
            }
            const remapped = new Map<string, string[]>();
            for (const id of replacing) {
                if (!claimed.has(id)) continue;
                const row = memberEvent.get(seq, id) as { data: string } | undefined;
                const event = row && parsed(row.data);
                if (!isPlainObject(event)) continue;
                const ids = new Set([
                    ...storedMemorySources(event.sources).flatMap(({ messageId }) => bySource.get(messageId) ?? []),
                    ...(storedMemoryGreeting(event.greeting) ? greetings : []),
                ]);
                if (ids.size) {
                    remapped.set(id, [...ids]);
                    claimed.delete(id);
                }
            }
            // Carried members retain their ownership; a regroup spanning chapters is claimed by the first.
            if (!remapped.size) return;
            const updates: { id: string; text: string }[] = [];
            for (const row of chapterRows.all(seq)) {
                const chapter = parsed(row.data as string);
                if (!isMemoryChapter(chapter)) continue;
                const members = new Map<string, { id: string; mark: string }>();
                for (const member of chapter.events) {
                    const mapped = remapped.get(member.id)?.filter((id) => !claimed.has(id) || members.has(id));
                    for (const id of mapped?.length ? mapped : [member.id]) {
                        if (!members.has(id)) members.set(id, { id, mark: member.mark });
                        claimed.add(id);
                    }
                }
                const events = [...members.values()];
                if (
                    events.length === chapter.events.length &&
                    events.every(
                        ({ id, mark }, index) => id === chapter.events[index].id && mark === chapter.events[index].mark,
                    )
                ) {
                    continue;
                }
                const { text } = serializeChapter({ ...chapter, events });
                updates.push({ id: chapter.id, text });
            }
            return () => {
                for (const { id, text } of updates) updateChapter.run(text, seq, id);
            };
        },
        /**
         * Reads well-shaped source chapters in storage order. Carries a chapter if every listed event
         * has a target row, regardless of status or text, and no target chapter claims any of its events.
         * Claims include malformed chapters and chapters copied earlier in this call. Each copy gets a
         * fresh id and keeps its title, synopsis, and events (ids and marks). Returns the number carried.
         * The caller owns the transaction and epoch. A missing source or target chat throws ResourceConflictError.
         * A copy over the stored byte limit throws and rolls back the transaction.
         */
        copy(characterId: string, sourceChatId: string, chatId: string): number {
            const sourceSeq = requireChatSeq(characterId, sourceChatId);
            const seq = requireChatSeq(characterId, chatId);
            const owned = new Set(ownedEventIds(seq, null));
            let copied = 0;
            for (const row of chapterRows.iterate(sourceSeq)) {
                const chapter = parsed(row.data as string);
                if (!isMemoryChapter(chapter)) continue;
                if (chapter.events.some(({ id }) => owned.has(id) || !hasEvent.get(seq, id))) continue;

                const { stored, text } = serializeChapter({ ...chapter, id: randomUUID() });
                addChapter.run(seq, stored.id, text);
                reconcileChapters(db, seq);
                for (const { id } of stored.events) owned.add(id);
                copied++;
            }
            return copied;
        },
    };
}

/**
 * Prepares the memory statements and returns the methods over them; the tables must exist
 * (`openChatSchema` runs first). `write`, `replace`, and the writers of `chapters` and `rebuild` join
 * the caller's open transaction.
 */
export function createMemoryTables(
    db: DatabaseSync,
    tokens: TokenFunctions,
    options: { maxRunReceipts?: number } = {},
) {
    const maxRunReceipts = options.maxRunReceipts ?? 500;
    if (!Number.isSafeInteger(maxRunReceipts) || maxRunReceipts < 0) throw new Error("Invalid memory receipt limit");
    const selectChat = db.prepare("SELECT seq FROM chats WHERE characterId = ? AND id = ?");
    // A trashed chat accepts no auxiliary run; reads, export and page trash still find it through selectChat.
    const selectActiveChat = db.prepare("SELECT seq FROM chats WHERE characterId = ? AND id = ? AND trashedAt IS NULL");
    const selectState = db.prepare(
        "SELECT revision, adoptionDeclined, heldCandidates FROM memory_state WHERE chatSeq = ?",
    );
    const selectRevision = db.prepare("SELECT revision FROM memory_state WHERE chatSeq = ?");
    // Mirror allowsAdoption in the writer without materializing listings or parsing record JSON.
    const selectAdoptableChat = db.prepare(
        `SELECT 1 FROM chats c WHERE c.characterId = ? AND c.id = ?
         AND NOT EXISTS (SELECT 1 FROM memory_state WHERE chatSeq = c.seq AND adoptionDeclined = 1)
         AND NOT EXISTS (SELECT 1 FROM memory_events WHERE chatSeq = c.seq)
         AND NOT EXISTS (SELECT 1 FROM memory_threads WHERE chatSeq = c.seq)
         AND NOT EXISTS (SELECT 1 FROM memory_facts WHERE chatSeq = c.seq)
         AND NOT EXISTS (SELECT 1 FROM memory_pages WHERE chatSeq = c.seq AND type != ?)`,
    );
    const ensureState = db.prepare(
        "INSERT OR IGNORE INTO memory_state (chatSeq, revision, adoptionDeclined, heldCandidates) VALUES (?, 1, 0, '[]')",
    );
    const sumRunBytes = db.prepare(
        "SELECT COALESCE(SUM(octet_length(data)), 0) AS bytes FROM memory_runs WHERE chatSeq = ?",
    );
    // Probe the chat indexes only. Trashed pages still belong in chat files.
    const selectFileRows = db.prepare(`
        SELECT CASE
            WHEN EXISTS (SELECT 1 FROM memory_pages WHERE chatSeq = :seq)
              OR EXISTS (SELECT 1 FROM memory_events WHERE chatSeq = :seq)
              OR EXISTS (SELECT 1 FROM memory_threads WHERE chatSeq = :seq)
              OR EXISTS (SELECT 1 FROM memory_facts WHERE chatSeq = :seq) THEN 'records'
            WHEN EXISTS (SELECT 1 FROM memory_runs WHERE chatSeq = :seq) THEN 'runs'
            ELSE 'empty'
        END AS rows`);
    const selectTrashStats = db.prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(octet_length(data)), 0) AS trashBytes
        FROM memory_pages WHERE chatSeq = ? AND type = ?`,
    );
    // The scene index selects at most one page. Keep its history in SQLite unless its JSON exceeds
    // SQLite's nesting limit, which a native snapshot can preserve.
    const selectSceneParticipants = db.prepare(
        `SELECT CASE WHEN json_valid(data) THEN json_object('participants', data -> '$.participants')
                     ELSE data END AS data
         FROM memory_pages WHERE chatSeq = (SELECT seq FROM chats WHERE characterId = ? AND id = ?) AND type = 'scene'`,
    );
    const selectRunSummary = prepareRunSummary(db);
    const hasRunRollups = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memory_run_rollups'");
    function readRunRollup(seq: number): RunAggregate[] {
        if (!hasRunRollups.get()) return [];
        const row = db.prepare("SELECT data FROM memory_run_rollups WHERE chatSeq = ?").get(seq);
        return row ? (JSON.parse(String(row.data)) as RunAggregate[]) : [];
    }
    // A checkpoint load replaces the record tables and keeps the chat's current adoption and held state.
    const upsertRevision = db.prepare(
        "INSERT INTO memory_state (chatSeq, revision) VALUES (?, ?) " +
            "ON CONFLICT (chatSeq) DO UPDATE SET revision = excluded.revision",
    );
    const setDeclined = db.prepare("UPDATE memory_state SET adoptionDeclined = 1 WHERE chatSeq = ?");
    const setHeld = db.prepare("UPDATE memory_state SET heldCandidates = ? WHERE chatSeq = ?");
    // The shared chatMemoryAlgorithm rule in SQL: only explicit structuredMemory selects projection.
    const projectsMode = "json_extract(m.meta, '$.memoryMode') = 'structuredMemory'";
    // A budgeted read's charges for eligible chats' events: stored sizes only.
    const sumChatEventBytes = db.prepare(
        "SELECT COALESCE(SUM(octet_length(e.data)), 0) AS bytes FROM memory_events e " +
            "JOIN chats c ON c.seq = e.chatSeq JOIN chatMetadata m ON m.chatSeq = c.seq WHERE c.characterId = ? AND c.id = ? AND " +
            projectsMode,
    );
    const sumCharacterEventBytes = db.prepare(
        "SELECT COALESCE(SUM(octet_length(e.data)), 0) AS bytes FROM memory_events e " +
            "JOIN chats c ON c.seq = e.chatSeq JOIN chatMetadata m ON m.chatSeq = c.seq WHERE c.characterId = ? AND " +
            projectsMode,
    );
    // The revision of a chat a whole read projects, with no message read. `json_array_length` mirrors
    // `hypaV3DataHoldsSummaries` on the stored metadata: NULL for a value without the list, 0 for a
    // `summaries` that is no list, so both own nothing.
    const selectProjectionRevision = db.prepare(
        "SELECT c.seq AS seq, COALESCE(s.revision, 0) AS revision FROM chats c JOIN chatMetadata m ON m.chatSeq = c.seq " +
            "LEFT JOIN memory_state s ON s.chatSeq = c.seq " +
            "WHERE c.characterId = ? AND c.id = ? " +
            "AND EXISTS (SELECT 1 FROM memory_events e WHERE e.chatSeq = c.seq) " +
            "AND COALESCE(json_array_length(m.meta, '$.hypaV3Data.summaries'), 0) = 0 AND " +
            projectsMode,
    );
    // The health facts, with no record parsed in JavaScript and no body leaving SQLite: the runs' results
    // in order, counts over the events' status column, their `rerecord` field, and `pendingPatch` objects
    // as SQLite reads them (unparseable JSON counts toward neither pending total), and one pass over the
    // sections of the pages out of the trash for their `unsupported` flags and the bodies past their
    // budget (`MEMORY_CHARACTER_IDENTITY_BUDGET` for character `identity`, otherwise
    // `MEMORY_SECTION_BUDGETS` by page type). SQLite's `length` counts code points where
    // `memorySectionOverBudget` counts UTF-16 units, so only a body with astral characters near its budget
    // can read differently here; the badge this feeds is advisory. Stored bytes of live pages, events,
    // facts and runs bound what one health request scans.
    // LIMIT -1 keeps SQLite from flattening the subqueries into their consumers. Each row yields
    // one binary JSON value for all its paths, without materializing a whole chat's bodies.
    const eventHealth = db.prepare(`
        WITH events AS (
            SELECT status, CASE WHEN status != 'retracted' AND json_valid(data) THEN jsonb(data) END AS body
            FROM memory_events WHERE chatSeq = ? LIMIT -1
        )
        SELECT COUNT(*) FILTER (WHERE status = 'stale') AS storedStale,
            COUNT(*) FILTER (WHERE json_extract(body, '$.rerecord') = 1) AS pendingRepairs,
            COUNT(*) FILTER (WHERE status = 'active' AND json_type(body, '$.pendingPatch') = 'object') AS pendingPatches
        FROM events`);
    const budgetCases = Object.entries(MEMORY_SECTION_BUDGETS)
        .map(([type, budget]) => `WHEN '${type}' THEN ${budget}`)
        .join(" ");
    const overBudgetLengthSql = (typeExpr: string, headingExpr: string, bodyExpr: string) =>
        `length(${bodyExpr}) > CASE WHEN ${typeExpr} = 'character' AND (${headingExpr}) = 'identity' ` +
        `THEN ${MEMORY_CHARACTER_IDENTITY_BUDGET} ELSE CASE ${typeExpr} ${budgetCases} ELSE 0 END END`;
    const countUnsupportedFacts = db.prepare(
        "SELECT COUNT(*) AS count FROM memory_facts WHERE chatSeq = ? AND CASE WHEN json_valid(data) THEN json_extract(data, '$.unsupported') = 1 ELSE 0 END",
    );
    // Native snapshots keep scalar elements verbatim. Only object elements can carry flags or bodies.
    const pageHealth = db.prepare(`
        WITH pages AS (
            SELECT seq, id, type, jsonb(data) AS body FROM memory_pages
            WHERE chatSeq = ? AND type != '${TRASHED_PAGE_COLUMN}' ORDER BY seq LIMIT -1
        ), fields(path) AS (VALUES ('$.sections'), ('$.relationships'), ('$.entries'))
        SELECT COUNT(*) FILTER (WHERE item.value ->> '$.unsupported' = 1) AS unsupportedSections,
            COUNT(*) FILTER (WHERE f.path = '$.sections' AND ${overBudgetLengthSql("p.type", "item.value ->> '$.heading'", "item.value ->> '$.body'")}) AS overBudgetSections,
            json_group_array(DISTINCT p.id ORDER BY p.seq)
                FILTER (WHERE ? AND item.value ->> '$.unsupported' = 1) AS ids,
            json_group_array(DISTINCT p.id ORDER BY p.seq)
                FILTER (WHERE ? AND f.path = '$.sections' AND ${overBudgetLengthSql("p.type", "item.value ->> '$.heading'", "item.value ->> '$.body'")}) AS overBudgetIds
        FROM pages p CROSS JOIN fields f CROSS JOIN json_each(p.body, f.path) item
        WHERE item.type = 'object' AND (f.path = '$.sections' OR json_type(p.body, f.path) = 'array')`);
    const selectUnsupportedPages = db.prepare(
        `SELECT p.id FROM ${MEMORY_TABLES.pages.table} p ` +
            `WHERE p.chatSeq = ? AND p.type != '${TRASHED_PAGE_COLUMN}' ` +
            "AND (EXISTS (SELECT 1 FROM json_each(p.data, '$.sections') s WHERE s.type = 'object' AND s.value ->> '$.unsupported' = 1) " +
            "OR CASE WHEN json_valid(p.data) AND json_type(p.data, '$.relationships') = 'array' " +
            "THEN EXISTS (SELECT 1 FROM json_each(p.data, '$.relationships') r WHERE r.type = 'object' AND r.value ->> '$.unsupported' = 1) " +
            "ELSE 0 END OR CASE WHEN json_valid(p.data) AND json_type(p.data, '$.entries') = 'array' " +
            "THEN EXISTS (SELECT 1 FROM json_each(p.data, '$.entries') e WHERE e.type = 'object' AND e.value ->> '$.unsupported' = 1) ELSE 0 END) " +
            "ORDER BY p.seq",
    );
    const selectOverBudgetPages = db.prepare(
        `SELECT p.id FROM ${MEMORY_TABLES.pages.table} p ` +
            `WHERE p.chatSeq = ? AND p.type != '${TRASHED_PAGE_COLUMN}' ` +
            `AND EXISTS (SELECT 1 FROM json_each(p.data, '$.sections') s WHERE s.type = 'object' AND ${overBudgetLengthSql("p.type", "s.value ->> '$.heading'", "s.value ->> '$.body'")}) ` +
            "ORDER BY p.seq",
    );
    const sumChatHealthBytes = db.prepare(
        `SELECT (SELECT COALESCE(SUM(octet_length(data)), 0) FROM ${MEMORY_TABLES.pages.table} ` +
            `WHERE chatSeq = ? AND type != '${TRASHED_PAGE_COLUMN}') + ` +
            `(SELECT COALESCE(SUM(octet_length(data)), 0) FROM ${MEMORY_TABLES.events.table} WHERE chatSeq = ?) + ` +
            `(SELECT COALESCE(SUM(octet_length(data)), 0) FROM ${MEMORY_TABLES.runs.table} WHERE chatSeq = ?) + ` +
            `(SELECT COALESCE(SUM(octet_length(data)), 0) FROM ${MEMORY_TABLES.facts.table} WHERE chatSeq = ?) AS bytes`,
    );
    const selectRun = db.prepare(
        "SELECT runId, mode, revision, sourceReplaced, cursor, total, reason, error FROM memory_rebuilds WHERE chatSeq = ?",
    );
    const selectRunPlan = db.prepare("SELECT plan FROM memory_rebuilds WHERE chatSeq = ?");
    const selectStagedHeld = db.prepare("SELECT heldCandidates FROM memory_rebuilds WHERE chatSeq = ?");
    const insertRun = db.prepare(
        "INSERT INTO memory_rebuilds (chatSeq, runId, mode, revision, cursor, total, plan) VALUES (?, ?, ?, 0, 0, ?, ?)",
    );
    const moveRun = db.prepare(
        "UPDATE memory_rebuilds SET revision = ?, cursor = MIN(total, cursor + ?), " +
            "heldCandidates = COALESCE(?, heldCandidates) WHERE chatSeq = ?",
    );
    const stopRun = db.prepare("UPDATE memory_rebuilds SET reason = ?, error = ? WHERE chatSeq = ?");
    const markRunSourceReplaced = db.prepare(
        "UPDATE memory_rebuilds SET sourceReplaced = 1, plan = '[]', heldCandidates = '[]' " +
            "WHERE chatSeq = (SELECT seq FROM chats WHERE characterId = ? AND id = ?)",
    );
    const deleteRun = db.prepare("DELETE FROM memory_rebuilds WHERE chatSeq = ?");
    const deleteChapters = db.prepare("DELETE FROM memory_chapters WHERE chatSeq = ?");
    const stagedRunColumns = writtenColumns(MEMORY_STAGED_TABLES.runs).join(", ");
    // Text for text, in the order the run wrote them, so a staged run is parsed by nothing.
    const copyStagedRuns = db.prepare(
        `INSERT INTO ${MEMORY_TABLES.runs.table} (chatSeq, ${stagedRunColumns}) ` +
            `SELECT chatSeq, ${stagedRunColumns} FROM ${MEMORY_STAGED_TABLES.runs.table} WHERE chatSeq = ? ORDER BY seq`,
    );
    const live = createRecordSet(db, MEMORY_TABLES, maxRunReceipts);
    const staged = createRecordSet(db, MEMORY_STAGED_TABLES);
    const { tables } = live;

    /** The chat's `memory_state` row, or what a chat with none reads as. */
    function stateOf(seq: number): { revision: number; adoptionDeclined: number; heldCandidates: string } {
        return (
            (selectState.get(seq) as
                { revision: number; adoptionDeclined: number; heldCandidates: string } | undefined) ?? {
                revision: 0,
                adoptionDeclined: 0,
                heldCandidates: "[]",
            }
        );
    }

    function revisionOf(seq: number): number {
        return (selectRevision.get(seq) as { revision: number } | undefined)?.revision ?? 0;
    }

    /** The memory revision of the chat with this `seq`, one row: what a projection is sealed with. */
    function revisionToken(seq: number): string {
        return tokens.token(seq, revisionOf(seq));
    }

    /** The current token of `seq` at `current`, with any other base refused. */
    function checkedBase(seq: number, current: number, baseRevision: string): string {
        const currentToken = tokens.token(seq, current);
        const base = tokens.parse(baseRevision);
        if (!base || base.seq !== seq || base.revision !== current) {
            throw new ResourceConflictError(currentToken);
        }
        return currentToken;
    }

    function trashStatsOf(seq: number) {
        return selectTrashStats.get(seq, TRASHED_PAGE_COLUMN) as { count: number; trashBytes: number };
    }

    function removeTrashedPages(
        seq: number,
        { maxAgeMs, maxBytes, purgeAll, now }: { maxAgeMs?: number; maxBytes?: number; purgeAll?: true; now?: number },
    ): number {
        for (const limit of [maxAgeMs, maxBytes]) {
            if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
                throw new ResourceValidationError("Trash retention limits must be positive");
            }
        }
        if (!purgeAll && maxAgeMs === undefined && maxBytes === undefined) return 0;
        const rows = db
            .prepare(
                `SELECT id, octet_length(data) AS bytes, json_extract(data, '$.trashedAt') AS at
                FROM memory_pages WHERE chatSeq = ? AND type = ? ORDER BY at, seq`,
            )
            .all(seq, TRASHED_PAGE_COLUMN) as { id: string; bytes: number; at: number }[];
        let bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
        let removed = 0;
        for (const row of rows) {
            if (
                purgeAll ||
                (maxAgeMs !== undefined && row.at <= (now ?? Date.now()) - maxAgeMs) ||
                (maxBytes !== undefined && bytes > maxBytes)
            ) {
                tables.pages.remove.run(seq, row.id);
                bytes -= row.bytes;
                removed++;
            }
        }
        return removed;
    }

    /** Restored or explicitly cleared run history owns its totals; legacy stores may have no rollups. */
    function clearRunRollup(seq: number): boolean {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memory_run_rollups'").get()) return false;
        return db.prepare("DELETE FROM memory_run_rollups WHERE chatSeq = ?").run(seq).changes > 0;
    }

    /**
     * Applies `changes` at exactly `baseRevision`: removals, then upserts, then the revision moves up
     * by one, however much changed. A missing chat is a `ResourceConflictError` with no current
     * revision, a base that is not the current token one naming the current token, and every other
     * refusal a `ResourceValidationError`. All of them come before the first statement that writes,
     * so a stale or refused write changes nothing and is never merged. Removing an id that does
     * not exist is no refusal and still moves the revision. A change set that names nothing, once
     * the base is checked, answers the current token and writes nothing, not even a `memory_state`
     * row; a decline of a chat that already declined names nothing. Any other decline is a real
     * write, so a chat with no `memory_state` row gets one at revision 1.
     *
     * `pruneRunPrompts` is passed by a commit that settles a run: after the upserts, in the same
     * transaction and under the same revision, it strips prompts from the chat's runs, including rows
     * just written. Pending writer runs and the newest failed or skipped writer run keep their prompts.
     * The prune works on stored rows, so a dry run's captured changes keep these fields.
     *
     * A whole-memory clear passes `allowSceneRemoval` and `dropChapters`. It removes the scene and
     * deletes the chat's chapters in the same transaction, since no event is left for one to list.
     */
    function write(
        characterId: string,
        chatId: string,
        baseRevision: string,
        changes: MemoryChanges,
        options: {
            pruneRunPrompts?: boolean;
            dropChapters?: boolean;
            allowSceneRemoval?: boolean;
            remappingChapters?: boolean;
        } = {},
    ): MemoryWriteResult {
        const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
        if (!chat) {
            throw new ResourceConflictError(null);
        }
        const { revision: current, adoptionDeclined, heldCandidates } = stateOf(chat.seq);
        const currentToken = checkedBase(chat.seq, current, baseRevision);
        const kinds = changedKinds(changes);
        const declines = changes.adoptionDeclined === true && adoptionDeclined !== 1;
        const held = changes.heldCandidates === undefined ? heldCandidates : heldTextOf(changes.heldCandidates);
        const clearingRuns =
            !changes.runs?.length &&
            ((options.dropChapters && options.allowSceneRemoval) || (changes.remove?.runs?.length ?? 0) > 0);
        const runsEmpty = () => (tables.runs.count.get(chat.seq) as { count: number }).count === 0;
        const clearedEmptyHistory = clearingRuns && namesNothing(kinds) && runsEmpty() && clearRunRollup(chat.seq);
        if (!declines && held === heldCandidates && namesNothing(kinds) && !clearedEmptyHistory) {
            return { revision: currentToken, wrote: false };
        }
        const revision = live.write(chat.seq, current, kinds, options);
        if (clearingRuns && runsEmpty()) clearRunRollup(chat.seq);
        upsertRevision.run(chat.seq, revision);
        if (declines) {
            setDeclined.run(chat.seq);
        }
        if (held !== heldCandidates) {
            setHeld.run(held, chat.seq);
        }
        if ((changes.events || changes.remove?.events) && !options.remappingChapters) reconcileChapters(db, chat.seq);
        if (options.dropChapters) {
            deleteChapters.run(chat.seq);
        }
        return { revision: tokens.token(chat.seq, revision), wrote: true };
    }

    /** The chat's run with the chat's `seq`, or null without either. */
    function runOf(characterId: string, chatId: string): { seq: number; run: RebuildRow } | null {
        const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
        const run = chat && (selectRun.get(chat.seq) as RebuildRow | undefined);
        return run ? { seq: chat.seq, run } : null;
    }

    function removeRun(seq: number) {
        for (const kind of MEMORY_RECORD_KINDS) {
            staged.tables[kind].removeAll.run(seq);
        }
        deleteRun.run(seq);
    }

    function healthBytes(seq: number): number {
        return Number(sumChatHealthBytes.get(seq, seq, seq, seq)!.bytes);
    }

    function liveHealth(seq: number, includePages: boolean) {
        const { storedStale, pendingRepairs, pendingPatches } = eventHealth.get(seq) as {
            storedStale: number;
            pendingRepairs: number;
            pendingPatches: number;
        };
        const { unsupportedSections, overBudgetSections, ids, overBudgetIds } = pageHealth.get(
            seq,
            Number(includePages),
            Number(includePages),
        ) as {
            unsupportedSections: number;
            overBudgetSections: number;
            ids: string;
            overBudgetIds: string;
        };
        const runs = live.writerStatus(seq);
        const unsupportedFacts = Number(countUnsupportedFacts.get(seq)!.count);
        const health: StructuredMemoryHealthFacts = {
            paused: writerPaused(runs),
            lastRunFailed: writerFailing(runs),
            storedStale,
            pendingRepairs,
            ...(pendingPatches > 0 ? { pendingPatches } : {}),
            ...(unsupportedFacts > 0 ? { unsupportedFacts } : {}),
            unsupportedSections,
            overBudgetSections,
        };
        return {
            health,
            unsupportedPages: includePages ? (JSON.parse(ids) as string[]) : [],
            overBudgetPages: includePages ? (JSON.parse(overBudgetIds) as string[]) : [],
        };
    }

    const chapters = createChapterTables(db, selectChat, revisionToken);

    // Tracks mutations to memory records that enter the prompt (pages including trash, events, threads, facts)
    // without moving on `memory_runs` log writes or display-only chapters. Kept in TEMP so rollbacks undo it
    // atomically and the persisted snapshot schema is untouched.
    db.exec(`CREATE TEMP TABLE IF NOT EXISTS memory_record_versions (chatSeq INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
        CREATE TEMP TABLE IF NOT EXISTS memory_record_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        ${(["memory_pages", "memory_events", "memory_threads", "memory_facts"] as const)
            .map(
                (table) => `
        CREATE TEMP TRIGGER IF NOT EXISTS ${table}_record_ver_insert AFTER INSERT ON main.${table} BEGIN
            INSERT INTO memory_record_versions VALUES(new.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;
        CREATE TEMP TRIGGER IF NOT EXISTS ${table}_record_ver_update AFTER UPDATE ON main.${table} BEGIN
            INSERT INTO memory_record_versions VALUES(new.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;
        CREATE TEMP TRIGGER IF NOT EXISTS ${table}_record_ver_delete AFTER DELETE ON main.${table} BEGIN
            INSERT INTO memory_record_versions VALUES(old.chatSeq, 1)
                ON CONFLICT(chatSeq) DO UPDATE SET revision = revision + 1;
        END;`,
            )
            .join("")}
        CREATE TEMP TRIGGER IF NOT EXISTS memory_record_ver_chat_delete AFTER DELETE ON main.chats BEGIN
            DELETE FROM memory_record_versions WHERE chatSeq = old.seq;
        END;`);
    const recordDataVersion = db.prepare("PRAGMA data_version");
    const getSeenRecordDataVersion = db.prepare("SELECT value FROM memory_record_meta WHERE key = 'data_version'");
    const setSeenRecordDataVersion = db.prepare(
        "INSERT INTO memory_record_meta (key, value) VALUES ('data_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    setSeenRecordDataVersion.run(Number(recordDataVersion.get()?.data_version));
    const selectRecordVersion = db.prepare("SELECT revision FROM memory_record_versions WHERE chatSeq = ?");
    const pruneStaleRecordVersions = db.prepare(
        "DELETE FROM memory_record_versions WHERE chatSeq NOT IN (SELECT seq FROM chats)",
    );
    function recordRevisionOf(seq: number): string {
        const current = Number(recordDataVersion.get()?.data_version);
        const seen = Number(getSeenRecordDataVersion.get()?.value ?? -1);
        if (current !== seen) {
            pruneStaleRecordVersions.run();
            setSeenRecordDataVersion.run(current);
        }
        const revision = (selectRecordVersion.get(seq) as { revision: number } | undefined)?.revision ?? 0;
        return `${tokens.token(seq, revision)}:${current}`;
    }

    return {
        /**
         * The table of contents, returning no record's body. SQLite reads event JSON for the pending
         * mark, adding it only for a value it reads as an object. Missing chat: null. Each list is in
         * `seq` order, which is storage order, not message order: an updated record keeps its place.
         * With `citing`, only events citing any of those message ids are listed, each once; other lists
         * are unchanged, and an empty `citing` lists no events.
         * It says whether the chat declined adoption, and nothing else of its HypaV3 summaries.
         * Internal callers can opt into ordered bulk bodies, restrict listed kinds, or select only
         * the bounded writer-status tail/latest retry.
         */
        readContents(
            characterId: string,
            chatId: string,
            options?: {
                citing?: readonly string[];
                bodies?: readonly MemoryRecordKind[];
                promptOnly?: boolean;
                trashedPages?: boolean;
                writerStatus?: boolean;
                retryRun?: boolean;
                kinds?: readonly MemoryRecordKind[];
            },
        ):
            | (MemoryContents & {
                  bodies?: { [K in MemoryRecordKind]: MemoryRecordOf[K][] };
                  trashedPages?: MemoryPage[];
                  retryRun?: MemoryRun | null;
              })
            | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) {
                return null;
            }
            const { revision, adoptionDeclined, heldCandidates } = stateOf(chat.seq);
            return {
                revision: tokens.token(chat.seq, revision),
                ...live.listing(
                    chat.seq,
                    options?.citing,
                    options?.kinds ??
                        (options?.writerStatus ? ["pages", "events", "threads", "facts"] : MEMORY_RECORD_KINDS),
                ),
                ...(options?.writerStatus ? { runs: live.writerStatus(chat.seq) } : {}),
                ...(options?.bodies ? { bodies: live.bodies(chat.seq, options.bodies, options.promptOnly) } : {}),
                ...(options?.trashedPages ? { trashedPages: live.trashedPages(chat.seq) } : {}),
                ...(options?.retryRun ? { retryRun: live.retryRun(chat.seq) } : {}),
                ...heldListing(heldCandidates),
                ...(adoptionDeclined === 1 ? { adoptionDeclined: true as const } : {}),
            };
        },

        /** Revision and row presence for a chat-file export, or null for a missing chat. */
        readFileSummary(characterId: string, chatId: string): StructuredMemoryFileSummary | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            const { rows } = selectFileRows.get({ seq: chat.seq }) as Pick<StructuredMemoryFileSummary, "rows">;
            return { revision: revisionToken(chat.seq), rows };
        },
        /** Only a decline or a live record blocks adoption. Runs and trashed pages do not count. */
        allowsAdoption(characterId: string, chatId: string): boolean {
            return selectAdoptableChat.get(characterId, chatId, TRASHED_PAGE_COLUMN) !== undefined;
        },

        /** The chat's memory revision token alone, or null for a missing chat; no records are listed. */
        readRevision(characterId: string, chatId: string, options?: { chapters: true }): string | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat
                ? tokens.token(chat.seq, revisionOf(chat.seq)) +
                      (options?.chapters ? `:${chapters.revision(chat.seq)}` : "")
                : null;
        },

        /**
         * A revision token covering only the chat's prompt-relevant memory records (pages including trash,
         * events, threads, facts) and never moving for run log writes (`memory_runs`) or display chapters.
         * Null for a missing chat.
         */
        readRecordRevision(characterId: string, chatId: string): string | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat ? recordRevisionOf(chat.seq) : null;
        },

        /**
         * Only the requested kinds' metadata, in storage order, with all other lists empty.
         * For events, SQLite reads their JSON and marks pending values it reads as objects.
         */
        readKinds(
            characterId: string,
            chatId: string,
            kinds: readonly MemoryRecordKind[],
        ): Omit<MemoryContents, "revision" | "adoptionDeclined"> | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat ? live.listing(chat.seq, undefined, kinds) : null;
        },

        /**
         * One indexed kind's metadata from an inclusive storage seq, ascending or descending. Cursor
         * zero starts at the beginning in either direction. Iteration stops at the row cap or stored-byte
         * budget, always admitting the first row and reading one unserved row for `next`. SQL limits a
         * capped read to the cap plus one; no record body is selected. A missing chat answers null, and
         * a cursor past the end an empty page. Bare story reads use a positional offset in storage order.
         * With explicit ids, cursor/next are positions in that list. Missing ids are skipped and only
         * the requested records' sizes are read.
         */
        readKindPage(
            characterId: string,
            chatId: string,
            kind: "events" | "runs" | "threads" | "facts",
            { cursor, direction, byteBudget, rowCap = Infinity, ids }: MemoryPageOptions,
        ): MemoryContentsPage | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) {
                return null;
            }
            if (ids) {
                const rows: MemoryContentsPage["rows"] = [];
                let charged = 0;
                for (let index = cursor; index < ids.length; index += 1) {
                    const size = tables[kind].selectSize.get(chat.seq, ids[index]) as { bytes: number } | undefined;
                    if (!size) continue;
                    if (rows.length > 0 && (rows.length >= rowCap || charged + size.bytes > byteBudget)) {
                        return { rows, next: index };
                    }
                    rows.push({ id: ids[index], bytes: size.bytes });
                    charged += size.bytes;
                }
                return { rows, next: null };
            }
            const page = tables[kind].selectPage;
            const limit = rowCap === Infinity ? -1 : rowCap + 1;
            const listed = (
                direction === "desc"
                    ? page.desc.iterate(chat.seq, cursor === 0 ? Number.MAX_SAFE_INTEGER : cursor, limit)
                    : page.asc.iterate(chat.seq, direction ? cursor : 0, limit, direction ? 0 : cursor)
            ) as Iterable<{ seq: number; id: string; bytes: number }>;
            const rows: MemoryContentsPage["rows"] = [];
            let charged = 0;
            let next: number | null = null;
            for (const { seq, id, bytes } of listed) {
                if (rows.length > 0 && (rows.length >= rowCap || charged + bytes > byteBudget)) {
                    next = direction ? seq : cursor + rows.length;
                    break;
                }
                rows.push({ id, bytes });
                charged += bytes;
            }
            return { rows, next };
        },

        /** Count retained records or evicted runs. Missing chat: null. */
        countKind(characterId: string, chatId: string, kind: MemoryRecordKind | "evictedRuns"): number | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            if (kind === "evictedRuns") {
                const total = readRunRollup(chat.seq).find(({ category, name }) => category === "total" && name === "");
                return total?.runs ?? 0;
            }
            return (tables[kind].count.get(chat.seq) as { count: number }).count;
        },

        readSceneParticipants(characterId: string, chatId: string): string[] {
            const row = selectSceneParticipants.get(characterId, chatId);
            if (!row) return [];
            try {
                const { participants } = JSON.parse(String(row.data)) as Pick<MemoryPage, "participants">;
                return Array.isArray(participants) ? participants.filter(isValidResourceId) : [];
            } catch {
                // An unreadable scene cannot prevent reading the chat's facts.
                return [];
            }
        },

        /** One record by id, as stored. Missing chat or record: null. */
        readRecord<K extends MemoryRecordKind>(
            characterId: string,
            chatId: string,
            kind: K,
            id: string,
        ): MemoryRecordRead<K> | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) {
                return null;
            }
            const data = live.record(chat.seq, kind, id);
            return data && { revision: tokens.token(chat.seq, revisionOf(chat.seq)), data };
        },

        /**
         * One kind's rows of the chat with this `seq`, in `seq` order and one at a time, each `id` and
         * `data` as stored, directly through the (chatSeq, seq) index without per-record queries.
         */
        *rows(chatSeq: number, kind: MemoryRecordKind): Generator<{ id: string; data: string }, void, undefined> {
            yield* tables[kind].selectRows.iterate(chatSeq) as Iterable<{ id: string; data: string }>;
        },

        /** The events of the chat with this `seq` in `seq` order, parsed: none costs one statement. */
        readEvents(chatSeq: number): MemoryEvent[] {
            return (tables.events.selectRows.all(chatSeq) as { data: string }[]).map(
                ({ data }) => JSON.parse(data) as MemoryEvent,
            );
        },

        /** Whether the chat with this `seq` has an event row, in any status: one count, no body read. */
        hasEvents(chatSeq: number): boolean {
            return (tables.events.count.get(chatSeq) as { count: number }).count > 0;
        },

        revisionToken,
        chapters,

        /**
         * Per ref, in order, the memory revision of a chat a whole read projects, one statement each and
         * no message read: a missing chat, one whose stored `hypaV3Data` holds summaries, and one with no
         * event row, or one selecting another algorithm answer null.
         */
        readProjectionRevisions(refs: readonly MemoryChatRef[]): (string | null)[] {
            return refs.map(({ characterId, chatId }) => {
                const row = selectProjectionRevision.get(characterId, chatId) as
                    { seq: number; revision: number } | undefined;
                return row ? tokens.token(row.seq, row.revision) : null;
            });
        },

        /**
         * The health entry of each chat's live records (`StructuredMemoryHealthEntry`), in request order, a
         * handful of statements each and no message read; null for a missing chat. The staged tables of a
         * rebuild count for nothing. `pendingPatches` counts stored active events whose pending value
         * SQLite reads as an object, and is omitted at zero. `budgetBytes` bounds the stored bytes of live
         * pages, events, facts and runs one call scans. A chat over that per-chat cap answers
         * `"unavailable"` without a scan or charge.
         * After at least one entry, the list stops before the chat whose charge would pass the budget,
         * so it is a prefix of `refs`; with no budget every ref is answered and none is unavailable.
         */
        readHealth(refs: readonly MemoryChatRef[], budgetBytes = Infinity): (StructuredMemoryHealthEntry | null)[] {
            const facts: (StructuredMemoryHealthEntry | null)[] = [];
            let scanned = 0;
            for (const { characterId, chatId } of refs) {
                const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
                if (!chat) {
                    facts.push(null);
                    continue;
                }
                const bytes = healthBytes(chat.seq);
                if (bytes > budgetBytes) {
                    facts.push("unavailable");
                    continue;
                }
                if (facts.length > 0 && scanned + bytes > budgetBytes) {
                    break;
                }
                scanned += bytes;
                facts.push(liveHealth(chat.seq, false).health);
            }
            return facts;
        },

        /** The contents route can still read page ids alone when the other records exceed the cap. */
        readContentsHealth(characterId: string, chatId: string, budgetBytes: number) {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            return healthBytes(chat.seq) > budgetBytes
                ? { health: "unavailable" as const, unsupportedPages: [], overBudgetPages: [] }
                : liveHealth(chat.seq, true);
        },

        /** Live pages with flagged sections, in contents order; no record is parsed in JavaScript. */
        readUnsupportedPages(characterId: string, chatId: string): string[] {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat ? (selectUnsupportedPages.all(chat.seq) as { id: string }[]).map(({ id }) => id) : [];
        },

        /** Live pages with prose sections past their length budget, in contents order; no record is parsed in JavaScript. */
        readOverBudgetPages(characterId: string, chatId: string): string[] {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat ? (selectOverBudgetPages.all(chat.seq) as { id: string }[]).map(({ id }) => id) : [];
        },

        /** The stored bytes of a Structured chat's events, 0 otherwise. */
        chatEventBytes(characterId: string, chatId: string): number {
            return (sumChatEventBytes.get(characterId, chatId) as { bytes: number }).bytes;
        },

        /** The stored event bytes of a character's Structured chats. */
        characterEventBytes(characterId: string): number {
            return (sumCharacterEventBytes.get(characterId) as { bytes: number }).bytes;
        },

        write,
        /** Page Trash has no automatic expiry. Bytes include each complete stored page. */
        trashStats(characterId: string, chatId: string) {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            return chat ? trashStatsOf(chat.seq) : null;
        },
        /** Permanently removes trash at the caller's memory revision, outside any rebuild. */
        pruneTrash(
            characterId: string,
            chatId: string,
            {
                baseRevision,
                purgeAll,
                maxAgeMs,
                now,
            }: {
                baseRevision: string;
                purgeAll?: true;
                maxAgeMs?: number;
                now?: number;
            },
        ): StructuredMemoryTrashPruneAnswer | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            const current = revisionOf(chat.seq);
            let revision = checkedBase(chat.seq, current, baseRevision);
            if (selectRun.get(chat.seq)) throw new ResourceConflictError(revision);
            if ((purgeAll !== undefined && purgeAll !== true) || (purgeAll === true) === (maxAgeMs !== undefined)) {
                throw new ResourceValidationError("Specify exactly one of purgeAll or maxAgeMs");
            }
            const removed = removeTrashedPages(chat.seq, { purgeAll, maxAgeMs, now });
            if (removed > 0) {
                const next = nextRevision(current, 1);
                upsertRevision.run(chat.seq, next);
                revision = tokens.token(chat.seq, next);
            }
            return { revision, removed, trashBytes: trashStatsOf(chat.seq).trashBytes };
        },
        /** Only explicit positive limits prune trash; an omitted policy preserves every page. */
        pruneTrashedPages(
            characterId: string,
            chatId: string,
            { maxAgeMs, maxBytes, now }: { maxAgeMs?: number; maxBytes?: number; now?: number } = {},
        ) {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return 0;
            const removed = removeTrashedPages(chat.seq, { maxAgeMs, maxBytes, now });
            if (removed) upsertRevision.run(chat.seq, nextRevision(revisionOf(chat.seq), 1));
            return removed;
        },

        /**
         * Adds a settled auxiliary run without moving an existing memory revision. A missing or trashed
         * chat is a conflict without a revision: Chat Trash closes the chat to ordinary writes.
         */
        appendRun(characterId: string, chatId: string, run: MemoryRun): void {
            const { text, stored } = serialize(run);
            const row = checkMemoryRow("runs", "runs", text, memoryRowClaims(), 0);
            const saved = stored as MemoryRun;
            if (isWriterRun(run) || run.result === "pending" || isWriterRun(saved) || saved.result === "pending") {
                throw new ResourceValidationError("Only settled auxiliary memory runs can be appended");
            }
            if (saved.input !== undefined || saved.patchInput !== undefined) {
                throw new ResourceValidationError("Auxiliary memory runs cannot retain prompts");
            }
            const chat = selectActiveChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) throw new ResourceConflictError(null);
            if (selectRun.get(chat.seq) || live.tables.runs.selectRecord.get(chat.seq, row[0])) {
                throw new ResourceConflictError(tokens.token(chat.seq, revisionOf(chat.seq)));
            }
            ensureState.run(chat.seq);
            live.tables.runs.insert.run(chat.seq, ...row);
            live.pruneRunReceipts(chat.seq);
        },

        /** All stored runs within the byte cap, or unavailable without inspecting their bodies. */
        summarizeRuns(
            characterId: string,
            chatId: string,
            budgetBytes = MEMORY_HEALTH_ROUND_BYTES,
        ): StructuredMemoryRunsSummary | "unavailable" | null {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) return null;
            const { bytes } = sumRunBytes.get(chat.seq) as { bytes: number };
            if (bytes > budgetBytes) return "unavailable";
            const [total, ...groups] = mergeRunAggregates([
                ...(selectRunSummary.all(chat.seq) as RunAggregate[]),
                ...readRunRollup(chat.seq),
            ]) as {
                category: string;
                name: string;
                runs: number;
                inputTokens: number;
                outputTokens: number;
                durationMs: number;
                failedRuns: number;
                deferredRuns: number;
                detailedRuns: number;
                calls: number;
            }[];
            const summary: StructuredMemoryRunsSummary = {
                totalRuns: total.runs,
                inputTokens: total.inputTokens,
                outputTokens: total.outputTokens,
                durationMs: total.durationMs,
                failedRuns: total.failedRuns,
                deferredRuns: total.deferredRuns,
                detailedRuns: total.detailedRuns,
                byKind: {},
                byStage: {},
            };
            for (const row of groups) {
                const tokens = { inputTokens: row.inputTokens, outputTokens: row.outputTokens };
                if (row.category === "kind") summary.byKind[row.name as MemoryRunKind] = { runs: row.runs, ...tokens };
                else summary.byStage[row.name as MemoryUsageStage] = { calls: row.calls, ...tokens };
            }
            return summary;
        },

        /**
         * Makes `texts` the chat's whole memory: every row of the four kinds is deleted, each text goes in
         * verbatim with a fresh `seq` in the given order, and the revision moves up by one, also with no
         * records. Not `write`: a record in `texts` can be one the chat holds, and an event keeps the
         * `createdRevision` of its text. Every row is checked before the first statement that writes
         * (`checkMemoryRow`), so a `ResourceValidationError` changes nothing; a `createdRevision` past the
         * new revision is refused too, since a snapshot of such a chat would be. A missing chat is a
         * `ResourceConflictError` with no current revision. The chat's adoption and held state stay current.
         */
        replace(characterId: string, chatId: string, texts: MemoryRowTexts): void {
            const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
            if (!chat) {
                throw new ResourceConflictError(null);
            }
            const revision = nextRevision(revisionOf(chat.seq), 1);
            const prepared = MEMORY_RECORD_KINDS.map((kind) => {
                const claims = memoryRowClaims();
                const rows = (kind === "facts" ? (texts.facts ?? []) : texts[kind]).map((text, index) =>
                    checkMemoryRow(`${MEMORY_TABLES[kind].table} row ${index + 1}`, kind, text, claims, revision),
                );
                return { kind, rows };
            });
            clearRunRollup(chat.seq);
            for (const { kind, rows } of prepared) {
                tables[kind].removeAll.run(chat.seq);
                for (const row of rows) {
                    tables[kind].insert.run(chat.seq, ...row);
                }
            }
            reconcileChapters(db, chat.seq);
            live.pruneRunReceipts(chat.seq);
            upsertRevision.run(chat.seq, revision);
        },

        /**
         * A chat's rebuild: one row per chat at most, outliving a process, and a staged set of records
         * with a revision of its own. `readContents`, `readRecord`, and `write` work as those above do, on
         * the staged tables at the staged revision, for the writer and the reaction to a chat write: a chat
         * with no run reads and is refused as a missing chat. The staged contents always say declined,
         * because a chat is held by its live records, never by what a run staged. The caller's fence decides
         * when any of this may run.
         */
        rebuild: {
            /**
             * Writes the run and `seed` through the staged write path. A chat that holds a run, or a
             * refused record, is refused.
             */
            begin(
                characterId: string,
                chatId: string,
                { mode, plan }: { mode: StructuredMemoryRebuildMode; plan: readonly MemoryRebuildPlanEntry[] },
                seed: Pick<MemoryChanges, "pages" | "threads" | "facts">,
            ): void {
                const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
                if (!chat) {
                    throw new ResourceConflictError(null);
                }
                if (selectRun.get(chat.seq)) {
                    throw new ResourceValidationError("This chat already holds a rebuild");
                }
                insertRun.run(chat.seq, randomUUID(), mode, plan.length, JSON.stringify(plan));
                const kinds = changedKinds(seed);
                if (!namesNothing(kinds)) {
                    moveRun.run(staged.write(chat.seq, 0, kinds), 0, null, chat.seq);
                }
            },

            /** Staged metadata, including pending marks for values SQLite reads as objects in event JSON. */
            readContents(
                characterId: string,
                chatId: string,
                options?: { citing?: readonly string[]; retryRun?: boolean; kinds?: readonly MemoryRecordKind[] },
            ): (MemoryContents & { retryRun?: MemoryRun | null }) | null {
                const found = runOf(characterId, chatId);
                return (
                    found && {
                        revision: tokens.token(found.seq, found.run.revision),
                        ...staged.listing(found.seq, options?.citing, options?.kinds),
                        ...(options?.retryRun ? { retryRun: staged.retryRun(found.seq) } : {}),
                        ...heldListing((selectStagedHeld.get(found.seq) as { heldCandidates: string }).heldCandidates),
                        adoptionDeclined: true,
                    }
                );
            },

            readRecord<K extends MemoryRecordKind>(
                characterId: string,
                chatId: string,
                kind: K,
                id: string,
            ): MemoryRecordRead<K> | null {
                const found = runOf(characterId, chatId);
                const data = found && staged.record(found.seq, kind, id);
                return found && data && { revision: tokens.token(found.seq, found.run.revision), data };
            },

            /**
             * `write` on the staged set, `pruneRunPrompts` included, over the staged run history alone.
             * `advance` moves the cursor by one in the same statement as the revision.
             */
            write(
                characterId: string,
                chatId: string,
                baseRevision: string,
                changes: MemoryChanges,
                options: { advance?: boolean; pruneRunPrompts?: boolean } = {},
            ): MemoryWriteResult {
                const found = runOf(characterId, chatId);
                if (!found) {
                    throw new ResourceConflictError(null);
                }
                const currentToken = checkedBase(found.seq, found.run.revision, baseRevision);
                const kinds = changedKinds(changes);
                const held = changes.heldCandidates === undefined ? null : heldTextOf(changes.heldCandidates);
                if (held === null && namesNothing(kinds)) {
                    return { revision: currentToken, wrote: false };
                }
                const revision = staged.write(found.seq, found.run.revision, kinds, {
                    pruneRunPrompts: options.pruneRunPrompts,
                });
                moveRun.run(revision, options.advance ? 1 : 0, held, found.seq);
                return { revision: tokens.token(found.seq, revision), wrote: true };
            },

            /** Moves the cursor by one with no records. Whether the chat holds a run. */
            advance(characterId: string, chatId: string): boolean {
                const found = runOf(characterId, chatId);
                if (found) {
                    moveRun.run(found.run.revision, 1, null, found.seq);
                }
                return found !== null;
            },

            /** The run's public part, one row and no parse of its plan; null without a run. */
            status(characterId: string, chatId: string): StructuredMemoryRebuild | null {
                const run = runOf(characterId, chatId)?.run;
                return run
                    ? {
                          runId: run.runId,
                          mode: run.mode,
                          done: run.cursor,
                          total: run.total,
                          ...(run.reason !== null ? { reason: run.reason } : {}),
                          ...(run.error !== null ? { error: run.error } : {}),
                          resumable: run.sourceReplaced === 0,
                      }
                    : null;
            },

            /** Window ids and greeting sources fixed at the start; malformed greetings leave just the ids. */
            plan(characterId: string, chatId: string): MemoryRebuildPlanEntry[] | null {
                const chat = selectChat.get(characterId, chatId) as ChatRow | undefined;
                const row = chat && (selectRunPlan.get(chat.seq) as { plan: string } | undefined);
                if (!row) return null;
                return (JSON.parse(row.plan) as unknown[]).map((entry) => {
                    if (Array.isArray(entry)) return entry as string[];
                    const stored = isPlainObject(entry) ? entry : {};
                    const ids = Array.isArray(stored.ids)
                        ? stored.ids.filter((id): id is string => typeof id === "string")
                        : [];
                    const greeting = storedMemoryGreeting(stored.greeting);
                    return greeting ? { ids, greeting } : ids;
                });
            },

            /** Keeps why the run stopped, in place of what it kept before: none clears it. Whether it holds a run. */
            noteStop(characterId: string, chatId: string, stop: { reason?: string; error?: string }): boolean {
                const found = runOf(characterId, chatId);
                if (found) {
                    stopRun.run(stop.reason ?? null, stop.error ?? null, found.seq);
                }
                return found !== null;
            },

            /** Marks the chat's run, if it holds one, as outliving a whole-chat replace, which is for good. */
            noteSourceReplaced(characterId: string, chatId: string): void {
                markRunSourceReplaced.run(characterId, chatId);
                const found = runOf(characterId, chatId);
                if (found) for (const kind of MEMORY_RECORD_KINDS) staged.tables[kind].removeAll.run(found.seq);
            },

            /**
             * Ends the run in the caller's transaction. The live `write` applies `changes` at `baseRevision`
             * with its usual revision rules. Rebuild remaps chapter members and keeps their old synopsis
             * marks so changed or unmatched members read stale. Only fresh deletes chapters; backfill keeps them.
             * The staged runs join the live history in storage order, their text
             * copied verbatim. The swap prunes the combined history's prompts as a settling commit does
             * (`pruneRunPrompts`), then removes the staged rows and the run. A chat with no run is
             * refused as a missing chat. A failure at any step rolls back the whole swap.
             */
            swap(characterId: string, chatId: string, baseRevision: string, changes: MemoryChanges): MemoryWriteResult {
                const found = runOf(characterId, chatId);
                if (!found) {
                    throw new ResourceConflictError(null);
                }
                const applyChapterRemap =
                    found.run.mode === "rebuild" ? chapters.planRemap(found.seq, changes) : undefined;
                const written = write(characterId, chatId, baseRevision, changes, { remappingChapters: true });
                applyChapterRemap?.();
                reconcileChapters(db, found.seq);
                if (found.run.mode === "fresh") deleteChapters.run(found.seq);
                copyStagedRuns.run(found.seq);
                live.pruneRunPrompts(found.seq);
                removeRun(found.seq);
                return written;
            },

            /** Deletes the run and its staged rows, and writes nothing live. Whether the chat held one. */
            abandon(characterId: string, chatId: string): boolean {
                const found = runOf(characterId, chatId);
                if (found) {
                    removeRun(found.seq);
                }
                return found !== null;
            },
        },
    };
}

function isPositiveSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * The columns of `memory_state` in the snapshot `source`, null when it has no memory tables: it has all
 * of them or none, each an ordinary table with this store's exact columns, or `memory_state` with those
 * of a snapshot from before `adoptionDeclined` or `heldCandidates`. A partial group, or anything else under one of their
 * names, is a `ResourceValidationError`.
 */
export function memoryStateLayout(source: DatabaseSync): readonly string[] | null {
    const layouts = Object.fromEntries(
        Object.entries(MEMORY_TABLE_COLUMNS).map(([table, columns]) => [
            table,
            table === "memory_state"
                ? [columns, MEMORY_STATE_COLUMNS_BEFORE_HELD, MEMORY_STATE_COLUMNS_BEFORE_DECLINE]
                : [columns],
        ]),
    );
    return snapshotTableGroup(source, "memory", layouts)?.get("memory_state") ?? null;
}

/** Chapters own chat ids directly; unlike records, their live writes do not require a state row. */
function walkMemoryChapters(
    source: DatabaseSync,
    chatIds: ReadonlyMap<number, string>,
    sink: MemorySnapshotSink,
    signal?: AbortSignal,
): void {
    if (!snapshotTableGroup(source, "memory chapters", { memory_chapters: [["seq", "chatSeq", "id", "data"]] })) return;
    let lastSeq = 0;
    const claimed = new Map<number, Set<string>>();
    for (const [row, number] of snapshotRows(
        source,
        "SELECT seq, chatSeq, id, data FROM memory_chapters ORDER BY seq",
        "memory_chapters: cannot read chapters",
        signal,
    )) {
        const where = `memory_chapters row ${number}`;
        const { seq, chatSeq, id, data } = row;
        if (!isPositiveSafeInteger(seq) || seq <= lastSeq) {
            throw new ResourceValidationError(`${where}: invalid or duplicate seq`);
        }
        lastSeq = seq;
        if (typeof chatSeq !== "number" || !chatIds.has(chatSeq)) {
            throw new ResourceValidationError(`${where}: no such chat`);
        }
        const ids = claimed.get(chatSeq) ?? new Set<string>();
        if (!isValidResourceId(id) || ids.has(id)) {
            throw new ResourceValidationError(`${where}: invalid or duplicate id`);
        }
        if (typeof data !== "string" || Buffer.byteLength(data, "utf8") > MAX_READ_RESPONSE_BYTES) {
            throw new ResourceValidationError(`${where}: invalid chapter data size or type`);
        }
        let chapter: unknown;
        try {
            chapter = JSON.parse(data);
        } catch {
            throw new ResourceValidationError(`${where}: invalid chapter JSON`);
        }
        if (!isMemoryChapter(chapter) || chapter.id !== id) {
            throw new ResourceValidationError(`${where}: invalid chapter`);
        }
        ids.add(id);
        claimed.set(chatSeq, ids);
        sink.chapter?.(chatSeq, id, data);
    }
}

function walkMemoryFacts(
    source: DatabaseSync,
    chatIds: ReadonlyMap<number, string>,
    revisions: ReadonlyMap<number, number>,
    sink: MemorySnapshotSink,
    signal?: AbortSignal,
): void {
    if (!snapshotTableGroup(source, "memory facts", { memory_facts: [["seq", "chatSeq", "id", "visibility", "data"]] }))
        return;
    const claimsByChat = new Map<number, MemoryRowClaims>();
    let lastSeq = 0;
    for (const [row, number] of snapshotRows(
        source,
        "SELECT seq, chatSeq, data FROM memory_facts ORDER BY seq",
        "memory_facts: cannot read memory rows",
        signal,
    )) {
        const where = `memory_facts row ${number}`;
        const { seq, chatSeq, data } = row;
        if (!isPositiveSafeInteger(seq) || seq <= lastSeq)
            throw new ResourceValidationError(`${where}: invalid or duplicate seq`);
        lastSeq = seq;
        if (typeof chatSeq !== "number" || !chatIds.has(chatSeq) || !revisions.has(chatSeq))
            throw new ResourceValidationError(`${where}: no such chat or memory_state row`);
        if (typeof data !== "string") throw new ResourceValidationError(`${where}: data is not text`);
        let claims = claimsByChat.get(chatSeq);
        if (!claims) {
            claims = memoryRowClaims();
            claimsByChat.set(chatSeq, claims);
        }
        sink.record("facts", chatSeq, checkMemoryRow(where, "facts", data, claims, revisions.get(chatSeq)!));
    }
}

/**
 * Reads optional run rollups and chapters, then `memory_state` and each record table by `seq`. Checks
 * one row at a time so a crafted file is refused before it can violate a staging constraint.
 * An absent group calls nothing on `sink`. A partial group or a refused row is a
 * `ResourceValidationError`. `chatIds` holds each chat's id by its seq (`walkChatSnapshot`).
 *
 * A record passes what a live write checks and what a live write leaves true (`checkMemoryRow`): its
 * chat has a `memory_state` row, though a state row needs no records, an event's `createdRevision` is
 * within that revision, and a chat holds one `scene` page. Its shape past that is unchecked here as
 * there. A state row's decline is exactly 0 or 1, and a snapshot from before that column reads as 0.
 *
 * Only `seq`, `chatSeq`, and `data` are read. The columns a record decides come from the record, as in a
 * live write, and are never compared with the source's: a live write can leave the two unequal (a
 * title with a lone surrogate binds as U+FFFD and stays an escape in `data`), and a column that drifted
 * is healed.
 *
 * `data` goes on as the source's text. Chats and messages are written back because a normalizer can
 * change them; a record has no normalizer, and serializing it again can lengthen it, since `serialize`
 * keeps the spelling a `JSON.rawJSON` stored (`1e21` would come back as `1e+21`), which could carry a
 * record at the size limit past it.
 */
export function walkMemorySnapshot(
    source: DatabaseSync,
    chatIds: ReadonlyMap<number, string>,
    sink: MemorySnapshotSink,
    signal?: AbortSignal,
    stateColumns = memoryStateLayout(source),
): void {
    if (snapshotTableGroup(source, "memory run rollups", { memory_run_rollups: [["chatSeq", "data"]] })) {
        let previousChatSeq: number | undefined;
        for (const [row] of snapshotRows(
            source,
            "SELECT chatSeq, data FROM memory_run_rollups ORDER BY chatSeq",
            "memory_run_rollups: cannot read rollups",
            signal,
        )) {
            if (
                typeof row.chatSeq !== "number" ||
                !chatIds.has(row.chatSeq) ||
                typeof row.data !== "string" ||
                row.data.length > 65536
            )
                throw new ResourceValidationError("Invalid memory run rollup");
            if (row.chatSeq === previousChatSeq) throw new ResourceValidationError("Duplicate memory run rollup");
            previousChatSeq = row.chatSeq;
            let rows: unknown;
            try {
                rows = JSON.parse(row.data);
            } catch {
                throw new ResourceValidationError("Invalid memory run rollup");
            }
            const fields = [
                "runs",
                "inputTokens",
                "outputTokens",
                "durationMs",
                "failedRuns",
                "deferredRuns",
                "detailedRuns",
                "calls",
            ];
            if (
                !Array.isArray(rows) ||
                rows.length > 64 ||
                rows.some(
                    (r) =>
                        !isPlainObject(r) ||
                        !["total", "kind", "stage"].includes(String(r.category)) ||
                        typeof r.name !== "string" ||
                        !(r.category === "total"
                            ? r.name === ""
                            : r.category === "kind"
                              ? (MEMORY_RUN_KINDS as readonly string[]).includes(r.name)
                              : (MEMORY_USAGE_STAGES as readonly string[]).includes(r.name)) ||
                        !fields.every((f) => typeof r[f] === "number" && Number.isFinite(r[f]) && r[f] >= 0) ||
                        Object.keys(r).some((f) => !["category", "name", ...fields].includes(f)),
                )
            )
                throw new ResourceValidationError("Invalid memory run rollup");
            sink.rollup?.(row.chatSeq, row.data);
        }
    }
    walkMemoryChapters(source, chatIds, sink, signal);
    if (!stateColumns) {
        walkMemoryFacts(source, chatIds, new Map(), sink, signal);
        return;
    }
    const declined = stateColumns.includes("adoptionDeclined") ? "adoptionDeclined" : "0 AS adoptionDeclined";
    const held = stateColumns.includes("heldCandidates") ? "heldCandidates" : "'[]' AS heldCandidates";

    const revisions = new Map<number, number>();
    for (const [row, number] of snapshotRows(
        source,
        `SELECT chatSeq, revision, ${declined}, ${held} FROM memory_state ORDER BY chatSeq`,
        "memory_state: cannot read memory rows",
        signal,
    )) {
        const where = `memory_state row ${number}`;
        const { chatSeq, revision, adoptionDeclined } = row;
        if (typeof chatSeq !== "number" || !chatIds.has(chatSeq) || revisions.has(chatSeq)) {
            throw new ResourceValidationError(`${where}: no such chat or a duplicate state`);
        }
        if (!isPositiveSafeInteger(revision)) {
            throw new ResourceValidationError(`${where}: invalid revision`);
        }
        if (adoptionDeclined !== 0 && adoptionDeclined !== 1) {
            throw new ResourceValidationError(`${where}: invalid adoptionDeclined`);
        }
        revisions.set(chatSeq, revision);
        sink.state({ chatSeq, revision, adoptionDeclined, heldCandidates: checkedHeldText(row.heldCandidates, where) });
    }

    walkMemoryFacts(source, chatIds, revisions, sink, signal);
    for (const kind of ["pages", "events", "threads", "runs"] as const) {
        const { table } = MEMORY_TABLES[kind];
        const claimsByChat = new Map<number, MemoryRowClaims>();
        let lastSeq = 0;
        for (const [row, number] of snapshotRows(
            source,
            `SELECT seq, chatSeq, data FROM ${table} ORDER BY seq`,
            `${table}: cannot read memory rows`,
            signal,
        )) {
            const where = `${table} row ${number}`;
            const { seq, chatSeq, data } = row;
            if (!isPositiveSafeInteger(seq) || seq <= lastSeq) {
                throw new ResourceValidationError(`${where}: invalid or duplicate seq`);
            }
            lastSeq = seq;
            if (typeof chatSeq !== "number" || !chatIds.has(chatSeq)) {
                throw new ResourceValidationError(`${where}: no such chat`);
            }
            const revision = revisions.get(chatSeq);
            if (revision === undefined) {
                throw new ResourceValidationError(`${where}: its chat has no memory_state row`);
            }
            if (typeof data !== "string") {
                throw new ResourceValidationError(`${where}: data is not text`);
            }
            let claims = claimsByChat.get(chatSeq);
            if (!claims) {
                claims = memoryRowClaims();
                claimsByChat.set(chatSeq, claims);
            }
            sink.record(kind, chatSeq, checkMemoryRow(where, kind, data, claims, revision));
        }
    }
}

/**
 * The memory half of a staged store's writer (`writeValidatedStore`). A row keeps the source's numeric
 * `chatSeq`, since a staged chat keeps its seq, and a record takes a seq of the staged table's, in source
 * order. Revisions and declines stay as stored: the new epoch and the new chat seq make every old token
 * stale, and no record holds a token or a chat seq.
 */
export function createMemoryStagingSink(db: DatabaseSync): MemorySnapshotSink {
    openMemoryRollups(db);
    const insertState = db.prepare(
        "INSERT INTO memory_state (chatSeq, revision, adoptionDeclined, heldCandidates) VALUES (?, ?, ?, ?)",
    );
    const insertChapter = db.prepare("INSERT INTO memory_chapters (chatSeq, id, data) VALUES (?, ?, ?)");
    const insertRecord = {
        pages: db.prepare(insertRecordSql(MEMORY_TABLES.pages)),
        events: db.prepare(insertRecordSql(MEMORY_TABLES.events)),
        threads: db.prepare(insertRecordSql(MEMORY_TABLES.threads)),
        runs: db.prepare(insertRecordSql(MEMORY_TABLES.runs)),
        facts: db.prepare(insertRecordSql(MEMORY_TABLES.facts)),
    };
    return {
        rollup(chatSeq, data) {
            db.prepare("INSERT INTO memory_run_rollups VALUES (?, ?)").run(chatSeq, data);
        },
        state(row) {
            insertState.run(row.chatSeq, row.revision, row.adoptionDeclined, row.heldCandidates);
        },
        record(kind, chatSeq, row) {
            insertRecord[kind].run(chatSeq, ...row);
        },
        chapter(chatSeq, id, data) {
            insertChapter.run(chatSeq, id, data);
        },
    };
}

/**
 * Copies the staged memory tables into the emptied live ones inside the caller's transaction, after
 * `copyStagedChats` and before `copyStagedCheckpoints`, whose policy copy stays the install's last,
 * with the staged store attached as `staged`: onto the live chats through `STAGED_CHAT_SEQS`, each
 * record table by staged seq with fresh live seqs, so every chat's storage order holds. Every row here
 * was checked by the staging walk and keeps its stored text; triggers derive citations as events are
 * copied into the live tables.
 */
export function copyStagedMemory(db: DatabaseSync): void {
    openMemoryRollups(db);
    const records = Object.values(MEMORY_TABLES).map((description) => {
        const columns = writtenColumns(description);
        return `
            INSERT INTO main.${description.table} (chatSeq, ${columns.join(", ")})
                SELECT seqs.liveSeq, ${columns.map((column) => `r.${column}`).join(", ")}
                    FROM staged.${description.table} r JOIN ${STAGED_CHAT_SEQS} seqs ON seqs.stagedSeq = r.chatSeq
                    ORDER BY r.seq;`;
    });
    db.exec(`
        INSERT INTO main.memory_run_rollups (chatSeq, data)
            SELECT seqs.liveSeq, r.data FROM staged.memory_run_rollups r JOIN ${STAGED_CHAT_SEQS} seqs ON seqs.stagedSeq = r.chatSeq;
        INSERT INTO main.memory_state (chatSeq, revision, adoptionDeclined, heldCandidates)
            SELECT seqs.liveSeq, s.revision, s.adoptionDeclined, s.heldCandidates
                FROM staged.memory_state s JOIN ${STAGED_CHAT_SEQS} seqs ON seqs.stagedSeq = s.chatSeq;
        ${records.join("")}
        INSERT INTO main.memory_chapters (chatSeq, id, data)
            SELECT seqs.liveSeq, r.id, r.data
                FROM staged.memory_chapters r JOIN ${STAGED_CHAT_SEQS} seqs ON seqs.stagedSeq = r.chatSeq
                ORDER BY r.seq;
    `);
}

/**
 * What a `MemoryAnchoredSource` keeps as its `hash`: version 3 prefixes with `v3:` the SHA-256 of the
 * message's role, `memorySourceText` of its `data` (display markup removed), and normalized group
 * speaker. A stored `like` retains its hash version: version 2 (`v2:`) reads the raw `data` and the
 * speaker, version 1 is bare SHA-256 of role and raw `data`. JSON preserves field boundaries and lone
 * surrogates. Generation metadata, including `generationInfo` and receipts, stays outside the hash.
 */
export function messageSourceHash(message: Pick<Message, "role" | "data" | "saying">, like?: string): string {
    const version = memorySourceHashVersion(like);
    const hash = createHash("sha256").update(memorySourceHashFields(message, version), "utf8").digest("hex");
    return memorySourceHashOf(hash, version);
}

/** The stored greeting's version-3 SHA-256, before CBS expansion. */
export function greetingSourceHash(text: string): string {
    return memorySourceHashOf(createHash("sha256").update(memoryGreetingHashFields(text), "utf8").digest("hex"), 3);
}

/** The last send's manifest: the newest context report with an `items` list, empty when that send included nothing. */
function lastMemoryManifest(messages: readonly Message[]): MemoryManifest | null {
    for (let index = messages.length - 1; index >= 0; index--) {
        const items = parseContextReport(messages[index].generationInfo?.context)?.memory?.items;
        if (items) {
            return { items };
        }
    }
    return null;
}

/** Stable story order by earliest current source. A greeting places at -1 and no surviving source at Infinity. */
export function orderMemoryEvents(events: readonly MemoryEvent[], messages: readonly Message[]) {
    const positions = new Map<string, number>();
    messages.forEach(({ chatId }, index) => {
        if (chatId !== undefined) {
            positions.set(chatId, index);
        }
    });
    const placed = events.map((event) => {
        let position = storedMemoryGreeting(event.greeting) ? -1 : Infinity;
        for (const { messageId } of storedMemorySources(event.sources)) {
            position = Math.min(position, positions.get(messageId) ?? Infinity);
        }
        return { event, position };
    });
    return placed.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
}

/**
 * A chat's unsealed HypaV3 projection. Reconciliation marks changed sources stale unless a person
 * kept them. HypaV3 readers expect chronological summaries even when a re-record was stored last.
 * A malformed stored event can throw; the callers each decide what that means.
 */
export function projectChatMemory(
    events: readonly MemoryEvent[],
    messages: readonly Message[],
): SerializableHypaV3Data {
    const placed = orderMemoryEvents(reconcileMemoryEvents(events, messages, messageSourceHash), messages);
    return projectHypaV3Data(
        placed.map(({ event }) => event),
        lastMemoryManifest(messages),
    );
}
