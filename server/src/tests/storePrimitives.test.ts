// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as chatStore from "../data/chatStore.ts";
import * as resourceStore from "../data/resourceStore.ts";
import {
    COUNT_USER_TURNS_SQL,
    isValidResourceId,
    MAX_JSON_DEPTH,
    MESSAGE_ROLE_SQL,
    nextRevision,
    NOT_A_RESOURCE_DATABASE,
    readStored,
    ResourceConflictError,
    ResourceValidationError,
    serialize,
    snapshotRows,
    snapshotTableGroup,
    STAGED_CHAT_SEQS,
    stringifyStored,
} from "../data/storePrimitives.ts";

const dbs: DatabaseSync[] = [];
afterEach(() => {
    while (dbs.length > 0) {
        dbs.pop()!.close();
    }
});

function memoryDb(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    dbs.push(db);
    return db;
}

describe("storePrimitives re-export and error identity", () => {
    it("preserves exact identity for resourceStore.ts and chatStore.ts re-exports", () => {
        expect(resourceStore.NOT_A_RESOURCE_DATABASE).toBe(NOT_A_RESOURCE_DATABASE);
        expect(resourceStore.ResourceValidationError).toBe(ResourceValidationError);
        expect(resourceStore.ResourceConflictError).toBe(ResourceConflictError);
        expect(resourceStore.isValidResourceId).toBe(isValidResourceId);
        expect(resourceStore.nextRevision).toBe(nextRevision);
        expect(resourceStore.serialize).toBe(serialize);
        expect(resourceStore.snapshotRows).toBe(snapshotRows);
        expect(resourceStore.snapshotTableGroup).toBe(snapshotTableGroup);

        expect(chatStore.COUNT_USER_TURNS_SQL).toBe(COUNT_USER_TURNS_SQL);
        expect(chatStore.STAGED_CHAT_SEQS).toBe(STAGED_CHAT_SEQS);

        const validation = new ResourceValidationError("bad input");
        expect(validation).toBeInstanceOf(resourceStore.ResourceValidationError);
        expect(validation.name).toBe("ResourceValidationError");

        const conflict = new ResourceConflictError("epoch:1:2", "generating");
        expect(conflict).toBeInstanceOf(resourceStore.ResourceConflictError);
        expect(conflict.name).toBe("ResourceConflictError");
        expect(conflict.current).toBe("epoch:1:2");
        expect(conflict.reason).toBe("generating");
    });
});

describe("nextRevision", () => {
    it("advances safe integer revisions and rejects overflow", () => {
        expect(nextRevision(0, 1)).toBe(1);
        expect(nextRevision(Number.MAX_SAFE_INTEGER - 1, 1)).toBe(Number.MAX_SAFE_INTEGER);
        expect(() => nextRevision(Number.MAX_SAFE_INTEGER, 1)).toThrow(
            new ResourceValidationError("Revision counter exhausted"),
        );
        expect(() => nextRevision(Number.MAX_SAFE_INTEGER - 1, 2)).toThrow(
            new ResourceValidationError("Revision counter exhausted"),
        );
    });
});

describe("serialization and depth limits", () => {
    it("normalizes values to their stored JSON form and respects MAX_JSON_DEPTH", () => {
        expect(MAX_JSON_DEPTH).toBe(256);

        const value = {
            when: new Date(0),
            gone: undefined,
            boxed: new Number(7),
            custom: { toJSON: () => "ok" },
            list: [undefined, () => 1, new Number(2)],
        };
        expect(serialize(value)).toEqual({
            text: '{"when":"1970-01-01T00:00:00.000Z","boxed":7,"custom":"ok","list":[null,null,2]}',
            stored: { when: "1970-01-01T00:00:00.000Z", boxed: 7, custom: "ok", list: [null, null, 2] },
        });

        const nest = (depth: number): unknown => (depth === 0 ? 1 : [nest(depth - 1)]);
        expect(serialize(nest(MAX_JSON_DEPTH)).stored).toEqual(nest(MAX_JSON_DEPTH));
        expect(() => serialize(nest(MAX_JSON_DEPTH + 1))).toThrow(
            new ResourceValidationError(`Resource data is nested deeper than ${MAX_JSON_DEPTH} levels`),
        );

        // `arrayElementDepth` evaluates each element of a root array independently of the outer array.
        expect(serialize([nest(MAX_JSON_DEPTH)], { arrayElementDepth: true }).stored).toEqual([nest(MAX_JSON_DEPTH)]);
        expect(() => serialize([nest(MAX_JSON_DEPTH + 1)], { arrayElementDepth: true })).toThrow(
            new ResourceValidationError(`Resource data is nested deeper than ${MAX_JSON_DEPTH} levels`),
        );

        // `readStored` with explicit holder depth enforces the same ceiling for dictionary entries.
        const entryAtLimit = stringifyStored({ k: nest(MAX_JSON_DEPTH - 2) });
        expect(readStored(entryAtLimit, false, 1)).toEqual({ k: nest(MAX_JSON_DEPTH - 2) });
        const entryTooDeep = stringifyStored({ k: nest(MAX_JSON_DEPTH - 1) });
        expect(() => readStored(entryTooDeep, false, 1)).toThrow(
            new ResourceValidationError(`Resource data is nested deeper than ${MAX_JSON_DEPTH} levels`),
        );
    });

    it("refuses non-finite numbers and unserializable values", () => {
        const nonFinite: unknown[] = [
            Infinity,
            -Infinity,
            NaN,
            new Number(Infinity),
            { toJSON: () => NaN },
            Object.assign(new Number(1), { [Symbol.toPrimitive]: () => Infinity }),
        ];
        const rawJSON = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
        if (rawJSON) {
            nonFinite.push({ n: rawJSON("1e400") });
        }
        for (const value of nonFinite) {
            expect(() => serialize(value)).toThrow(
                new ResourceValidationError("Resource data contains a non-finite number"),
            );
        }

        const cycle: { self?: unknown } = {};
        cycle.self = cycle;
        for (const value of [
            1n,
            cycle,
            Object.assign(new Number(0), { valueOf: () => 1n }),
            {
                get bad(): number {
                    throw new Error("getter");
                },
            },
        ]) {
            expect(() => serialize(value)).toThrow(
                new ResourceValidationError("Resource data is not serializable as JSON"),
            );
        }

        for (const value of [undefined, () => 1, Symbol("x")]) {
            expect(() => serialize(value)).toThrow(new ResourceValidationError("Resource data is not JSON"));
        }
    });
});

describe("snapshotRows and snapshotTableGroup", () => {
    it("streams rows 1-indexed, converts SQL failures to ResourceValidationError, and honors AbortSignal", () => {
        const db = memoryDb();
        db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT) STRICT;");
        db.exec("INSERT INTO items (id, name) VALUES (10, 'a'), (20, 'b');");

        expect([...snapshotRows(db, "SELECT id, name FROM items ORDER BY id", "unreadable")]).toEqual([
            [{ id: 10, name: "a" }, 1],
            [{ id: 20, name: "b" }, 2],
        ]);

        expect(() => [...snapshotRows(db, "SELECT * FROM missing_table", "unreadable")]).toThrow(
            new ResourceValidationError("unreadable"),
        );

        const controller = new AbortController();
        const seen: number[] = [];
        const reason = new Error("stopped");
        expect(() => {
            for (const [, number] of snapshotRows(
                db,
                "SELECT id FROM items ORDER BY id",
                "unreadable",
                controller.signal,
            )) {
                seen.push(number);
                controller.abort(reason);
            }
        }).toThrow(reason);
        expect(seen).toEqual([1]);
    });

    it("validates optional snapshot table groups, layouts, views, and partial groups", () => {
        const db = memoryDb();
        const layouts = {
            alpha: [
                ["id", "name"],
                ["id", "name", "extra"],
            ],
            beta: [["id", "val"]],
        };

        expect(snapshotTableGroup(db, "sample", layouts)).toBeNull();

        db.exec("CREATE TABLE alpha (id INTEGER, name TEXT) STRICT;");
        expect(() => snapshotTableGroup(db, "sample", layouts)).toThrow(
            new ResourceValidationError("Incomplete sample tables in resource database"),
        );

        db.exec("CREATE TABLE beta (id INTEGER, val TEXT) STRICT;");
        const matched = snapshotTableGroup(db, "sample", layouts);
        expect(matched).toEqual(
            new Map<string, readonly string[]>([
                ["alpha", ["id", "name"]],
                ["beta", ["id", "val"]],
            ]),
        );

        const withView = memoryDb();
        withView.exec("CREATE VIEW alpha AS SELECT 1 AS id, 'a' AS name;");
        withView.exec("CREATE TABLE beta (id INTEGER, val TEXT) STRICT;");
        expect(() => snapshotTableGroup(withView, "sample", layouts)).toThrow(
            new ResourceValidationError("alpha: not an ordinary sample table"),
        );

        const wrongCols = memoryDb();
        wrongCols.exec("CREATE TABLE alpha (id INTEGER, wrong TEXT) STRICT;");
        wrongCols.exec("CREATE TABLE beta (id INTEGER, val TEXT) STRICT;");
        expect(() => snapshotTableGroup(wrongCols, "sample", layouts)).toThrow(
            new ResourceValidationError("alpha: invalid sample table columns"),
        );

        const hiddenCol = memoryDb();
        hiddenCol.exec("CREATE TABLE alpha (id INTEGER, name TEXT GENERATED ALWAYS AS ('x') VIRTUAL);");
        hiddenCol.exec("CREATE TABLE beta (id INTEGER, val TEXT) STRICT;");
        expect(() => snapshotTableGroup(hiddenCol, "sample", layouts)).toThrow(
            new ResourceValidationError("alpha: invalid sample table columns"),
        );
    });
});

describe("shared chat SQL constants", () => {
    it("counts user turns through the messages_role covering index", () => {
        expect(COUNT_USER_TURNS_SQL).toContain(MESSAGE_ROLE_SQL);
        expect(STAGED_CHAT_SEQS).toBe("temp.stagedChatSeqs");

        const db = memoryDb();
        db.exec(chatStore.CHAT_TABLES_SQL);
        db.exec(chatStore.CHAT_OPEN_SCHEMA_SQL);
        db.exec("INSERT INTO chats (seq, characterId, id, revision, schemaVersion) VALUES (1, 'c1', 'chat1', 1, 1);");
        db.exec("INSERT INTO chats (seq, characterId, id, revision, schemaVersion) VALUES (2, 'c1', 'chat2', 1, 1);");
        db.exec(
            `INSERT INTO messages (chatSeq, id, position, data) VALUES
                (1, 'm1', 0, '{"role":"user","data":"hi"}'),
                (1, 'm2', 1, '{"role":"char","data":"hello"}'),
                (1, 'm3', 2, '{"role":"user","data":"next"}'),
                (2, 'm4', 0, '{"role":"user","data":"other"}');`,
        );

        const plan = db.prepare(`EXPLAIN QUERY PLAN ${COUNT_USER_TURNS_SQL}`).all(1) as { detail: string }[];
        expect(plan.map((row) => row.detail).join("\n")).toMatch(/COVERING INDEX messages_role/i);

        expect(db.prepare(COUNT_USER_TURNS_SQL).get(1)).toEqual({ count: 2 });
        expect(db.prepare(COUNT_USER_TURNS_SQL).get(2)).toEqual({ count: 1 });
    });
});
