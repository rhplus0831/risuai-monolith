// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_OPEN_SCHEMA_SQL, CHAT_TABLES_SQL, openChatSchema } from "../data/chatStore.ts";
import {
    insertRecordSql,
    listedColumns,
    MEMORY_CHAPTERS_SQL,
    MEMORY_DECLINE_COLUMN_SQL,
    MEMORY_EVENT_SOURCE_TABLES,
    MEMORY_EVENT_SOURCES_SQL,
    MEMORY_HELD_COLUMN_SQL,
    MEMORY_REBUILD_RUN_ID_COLUMN_SQL,
    MEMORY_REBUILD_TABLES_SQL,
    MEMORY_RECORD_TABLES,
    MEMORY_ROUND_INDEXES_SQL,
    MEMORY_STAGED_TABLES,
    MEMORY_STATE_COLUMNS_BEFORE_DECLINE,
    MEMORY_STATE_COLUMNS_BEFORE_HELD,
    MEMORY_TABLE_COLUMNS,
    MEMORY_TABLES,
    MEMORY_TABLES_SQL,
    openMemoryRollups,
    quoteIdentifier,
    RUN_PROMPT_FIELDS,
    runIndexSchema,
    snapshotRunIndexesSql,
    writtenColumns,
} from "../data/memory/schema.ts";
import * as memoryStore from "../data/memoryStore.ts";

const dbs: DatabaseSync[] = [];
afterEach(() => {
    while (dbs.length > 0) {
        dbs.pop()!.close();
    }
});

function memoryDb(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON;");
    dbs.push(db);
    return db;
}

describe("memory/schema re-export identity and descriptors", () => {
    it("preserves exact identity for memoryStore.ts re-exports and table descriptor ordering", () => {
        expect(memoryStore.MEMORY_RECORD_TABLES).toBe(MEMORY_RECORD_TABLES);
        expect(memoryStore.openMemoryRollups).toBe(openMemoryRollups);
        expect(memoryStore.snapshotRunIndexesSql).toBe(snapshotRunIndexesSql);

        expect(Object.isFrozen(MEMORY_RECORD_TABLES)).toBe(true);
        expect(Object.keys(MEMORY_TABLES)).toEqual(["facts", "pages", "events", "threads", "runs"]);
        expect(Object.entries(MEMORY_RECORD_TABLES)).toEqual([
            ["pages", "memory_pages"],
            ["events", "memory_events"],
            ["threads", "memory_threads"],
            ["runs", "memory_runs"],
            ["facts", "memory_facts"],
        ]);
        expect(MEMORY_EVENT_SOURCE_TABLES).toEqual([
            { events: MEMORY_TABLES.events.table, sources: MEMORY_TABLES.events.sourcesTable },
            { events: MEMORY_STAGED_TABLES.events.table, sources: MEMORY_STAGED_TABLES.events.sourcesTable },
        ]);
        expect(MEMORY_STATE_COLUMNS_BEFORE_DECLINE).toEqual(["chatSeq", "revision"]);
        expect(MEMORY_STATE_COLUMNS_BEFORE_HELD).toEqual(["chatSeq", "revision", "adoptionDeclined"]);
        expect(RUN_PROMPT_FIELDS).toEqual(["input", "patchInput"]);
        expect(quoteIdentifier('memory_runs"quoted')).toBe('"memory_runs""quoted"');
    });

    it("keeps MEMORY_TABLE_COLUMNS and record SQL helpers aligned with MEMORY_TABLES_SQL", () => {
        const db = memoryDb();
        db.exec(CHAT_TABLES_SQL);
        db.exec(MEMORY_TABLES_SQL);

        for (const [table, expectedColumns] of Object.entries(MEMORY_TABLE_COLUMNS)) {
            const actual = (db.prepare(`PRAGMA table_xinfo(${table})`).all() as { name: string }[]).map(
                ({ name }) => name,
            );
            expect(actual).toEqual(expectedColumns);
        }

        expect(listedColumns(MEMORY_TABLES.pages)).toEqual(["id", "title", "type"]);
        expect(writtenColumns(MEMORY_TABLES.events)).toEqual(["id", "title", "status", "createdRevision", "data"]);
        expect(writtenColumns(MEMORY_TABLES.facts)).toEqual(["id", "visibility", "data"]);

        db.exec("INSERT INTO chats (seq, characterId, id, revision, schemaVersion) VALUES (1, 'c1', 'chat1', 1, 4);");
        db.prepare(insertRecordSql(MEMORY_TABLES.pages)).run(1, "p1", "Scene", "scene", '{"id":"p1"}');
        db.prepare(insertRecordSql(MEMORY_TABLES.events)).run(1, "e1", "Opening", "active", 1, '{"id":"e1"}');
        expect(db.prepare("SELECT id, type, title FROM memory_pages WHERE chatSeq = 1").all()).toEqual([
            { id: "p1", type: "scene", title: "Scene" },
        ]);
        expect(db.prepare("SELECT id, status, createdRevision FROM memory_events WHERE chatSeq = 1").all()).toEqual([
            { id: "e1", status: "active", createdRevision: 1 },
        ]);
    });
});

describe("fresh memory schema, triggers, rollups, and run indexes", () => {
    it("installs live, staged, chapter, citation trigger, and round index definitions in CHAT_OPEN_SCHEMA_SQL", () => {
        const tablesIdx = CHAT_OPEN_SCHEMA_SQL.indexOf(MEMORY_TABLES_SQL);
        const rebuildIdx = CHAT_OPEN_SCHEMA_SQL.indexOf(MEMORY_REBUILD_TABLES_SQL);
        const sourcesIdx = CHAT_OPEN_SCHEMA_SQL.indexOf(MEMORY_EVENT_SOURCES_SQL);
        const chaptersIdx = CHAT_OPEN_SCHEMA_SQL.indexOf(MEMORY_CHAPTERS_SQL);
        const roundsIdx = CHAT_OPEN_SCHEMA_SQL.indexOf(MEMORY_ROUND_INDEXES_SQL);

        expect(tablesIdx).toBeGreaterThanOrEqual(0);
        expect(rebuildIdx).toBeGreaterThan(tablesIdx);
        expect(sourcesIdx).toBeGreaterThan(rebuildIdx);
        expect(chaptersIdx).toBeGreaterThan(sourcesIdx);
        expect(roundsIdx).toBeGreaterThan(chaptersIdx);

        const db = memoryDb();
        db.exec(CHAT_TABLES_SQL);
        db.exec(CHAT_OPEN_SCHEMA_SQL);

        // Rollups stay lazy and are not eagerly created by CHAT_OPEN_SCHEMA_SQL.
        expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memory_run_rollups'").get()).toBeUndefined();
        openMemoryRollups(db);
        openMemoryRollups(db);
        expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'memory_run_rollups'").get()).toEqual({
            name: "memory_run_rollups",
        });

        // Citation triggers track live and staged event sources across insert, update, and delete.
        db.exec("INSERT INTO chats (seq, characterId, id, revision, schemaVersion) VALUES (1, 'c1', 'chat1', 1, 4);");
        for (const { events, sources } of MEMORY_EVENT_SOURCE_TABLES) {
            db.prepare(
                `INSERT INTO ${events} (chatSeq, id, title, status, createdRevision, data) VALUES (1, 'e1', 'T', 'active', 1, ?)`,
            ).run(JSON.stringify({ sources: [{ messageId: "m1" }, { messageId: "m1" }, "ignored", { messageId: 7 }] }));
            expect(db.prepare(`SELECT messageId, eventId FROM ${sources} ORDER BY messageId`).all()).toEqual([
                { messageId: "m1", eventId: "e1" },
            ]);

            db.prepare(`UPDATE ${events} SET data = ? WHERE chatSeq = 1 AND id = 'e1'`).run(
                JSON.stringify({ sources: [{ messageId: "m2" }] }),
            );
            expect(db.prepare(`SELECT messageId, eventId FROM ${sources} ORDER BY messageId`).all()).toEqual([
                { messageId: "m2", eventId: "e1" },
            ]);

            db.prepare(`DELETE FROM ${events} WHERE chatSeq = 1 AND id = 'e1'`).run();
            expect(db.prepare(`SELECT messageId, eventId FROM ${sources}`).all()).toEqual([]);
        }

        // Round indexes drive storage-order seeks without temporary sorting.
        const pagePlan = db
            .prepare("EXPLAIN QUERY PLAN SELECT seq, id FROM memory_pages WHERE chatSeq = 1 AND seq >= 0 ORDER BY seq")
            .all() as { detail: string }[];
        const planText = pagePlan.map((row) => row.detail).join("\n");
        expect(planText).toMatch(/USING INDEX memory_pages_chat_seq/i);
        expect(planText).not.toMatch(/TEMP B-TREE/i);
    });

    it("builds current versioned and legacy partial run indexes for both live and staged run tables", () => {
        const current = runIndexSchema("memory_runs");
        const legacy = runIndexSchema("memory_runs", true);
        expect(legacy.writerIndexes).toEqual({
            status: "memory_runs_writer_status",
            retry: "memory_runs_writer_retry",
            unrecorded: "memory_runs_writer_unrecorded",
        });
        expect(current.writerIndexes.status).toMatch(/^memory_runs_writer_status_[0-9a-f]{8}$/);
        expect(current.writerIndexes.retry).toMatch(/^memory_runs_writer_retry_[0-9a-f]{8}$/);
        expect(current.writerIndexes.unrecorded).toMatch(/^memory_runs_writer_unrecorded_[0-9a-f]{8}$/);

        const db = memoryDb();
        db.exec(CHAT_TABLES_SQL);
        db.exec(CHAT_OPEN_SCHEMA_SQL);
        db.exec(snapshotRunIndexesSql());

        const indexNames = (
            db
                .prepare(
                    "SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name IN ('memory_runs', 'memory_staged_runs')",
                )
                .all() as { name: string }[]
        ).map(({ name }) => name);
        expect(indexNames).toContain(current.writerIndexes.status);
        expect(indexNames).toContain(legacy.writerIndexes.status);
        expect(indexNames).toContain(runIndexSchema("memory_staged_runs").writerIndexes.status);
        expect(indexNames).toContain("memory_staged_runs_writer_status");
    });
});

describe("existing database schema upgrade via openChatSchema", () => {
    it("upgrades older memory_state and memory_rebuilds columns, backfills citations and runIds, and stays idempotent", () => {
        const db = memoryDb();
        db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;");
        db.exec(CHAT_TABLES_SQL);
        db.exec("PRAGMA user_version = 4;");
        db.exec(`
            CREATE TABLE memory_state (
                chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
                revision INTEGER NOT NULL
            ) STRICT;
            CREATE TABLE memory_events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
                id TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                createdRevision INTEGER NOT NULL,
                data TEXT NOT NULL,
                UNIQUE (chatSeq, id)
            ) STRICT;
            CREATE TABLE memory_rebuilds (
                chatSeq INTEGER PRIMARY KEY REFERENCES chats (seq) ON DELETE CASCADE,
                mode TEXT NOT NULL,
                revision INTEGER NOT NULL,
                sourceReplaced INTEGER NOT NULL DEFAULT 0,
                cursor INTEGER NOT NULL,
                total INTEGER NOT NULL,
                plan TEXT NOT NULL,
                reason TEXT,
                error TEXT
            ) STRICT;
            CREATE TABLE memory_staged_events (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                chatSeq INTEGER NOT NULL REFERENCES chats (seq) ON DELETE CASCADE,
                id TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                createdRevision INTEGER NOT NULL,
                data TEXT NOT NULL,
                UNIQUE (chatSeq, id)
            ) STRICT;
        `);
        db.exec("INSERT INTO chats (seq, characterId, id, revision, schemaVersion) VALUES (1, 'c1', 'chat1', 1, 4);");
        db.prepare("INSERT INTO chatMetadata (chatSeq, meta) VALUES (1, ?)").run(JSON.stringify({ name: "Chat 1" }));
        db.exec("INSERT INTO memory_state (chatSeq, revision) VALUES (1, 2);");
        db.prepare(
            "INSERT INTO memory_events (chatSeq, id, title, status, createdRevision, data) VALUES (1, 'ev1', 'Live', 'active', 1, ?)",
        ).run(JSON.stringify({ sources: [{ messageId: "m-live" }] }));
        db.prepare(
            "INSERT INTO memory_staged_events (chatSeq, id, title, status, createdRevision, data) VALUES (1, 'ev2', 'Staged', 'active', 1, ?)",
        ).run(JSON.stringify({ sources: [{ messageId: "m-staged" }] }));
        db.exec(
            "INSERT INTO memory_rebuilds (chatSeq, mode, revision, sourceReplaced, cursor, total, plan) VALUES (1, 'rebuild', 1, 0, 0, 1, '[]');",
        );

        openChatSchema(db, 4);
        openChatSchema(db, 4);

        expect(MEMORY_DECLINE_COLUMN_SQL).toBe("adoptionDeclined INTEGER NOT NULL DEFAULT 0");
        expect(MEMORY_HELD_COLUMN_SQL).toBe("heldCandidates TEXT NOT NULL DEFAULT '[]'");
        expect(MEMORY_REBUILD_RUN_ID_COLUMN_SQL).toBe("runId TEXT NOT NULL DEFAULT ''");

        expect(
            db.prepare("SELECT chatSeq, revision, adoptionDeclined, heldCandidates FROM memory_state").all(),
        ).toEqual([{ chatSeq: 1, revision: 2, adoptionDeclined: 0, heldCandidates: "[]" }]);
        const rebuild = db.prepare("SELECT runId, heldCandidates FROM memory_rebuilds WHERE chatSeq = 1").get() as {
            runId: string;
            heldCandidates: string;
        };
        expect(rebuild.runId).toMatch(/^[0-9a-f]{32}$/);
        expect(rebuild.heldCandidates).toBe("[]");
        expect(db.prepare("SELECT chatSeq, messageId, eventId FROM memory_event_sources").all()).toEqual([
            { chatSeq: 1, messageId: "m-live", eventId: "ev1" },
        ]);
        expect(db.prepare("SELECT chatSeq, messageId, eventId FROM memory_staged_event_sources").all()).toEqual([
            { chatSeq: 1, messageId: "m-staged", eventId: "ev2" },
        ]);
    });
});
