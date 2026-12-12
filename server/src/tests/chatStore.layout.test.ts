// @vitest-environment node
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { bumped, chat, fileStore, group, kinds, registerChatStoreHooks, seed, tempDir } from "./chatStoreHarness.ts";
import { installSnapshot } from "./stagedRestore.ts";

registerChatStoreHooks();
afterEach(() => vi.restoreAllMocks());

it("bumps a message revision without loading the chat metadata column", () => {
    const dir = tempDir();
    const store = fileStore(dir);
    const note = "text".repeat(65536);
    const base = store.applyChanges({ chats: [group("k", seed(store).chat, [{ op: "meta", set: { note } }])] }).chats[0]
        .revision!;
    const calls = (["run", "get", "all", "iterate"] as const).map((method) =>
        vi.spyOn(StatementSync.prototype, method),
    );
    store.applyChanges({ chats: [group("k", base, [{ op: "setText", id: "b", text: "updated" }])] });
    const statements = calls.flatMap((call) => call.mock.contexts.map((stmt) => (stmt as StatementSync).sourceSQL));
    expect(statements.filter((sql) => sql.includes("chatMetadata"))).toEqual([]);
    const sql = statements.find((sql) => sql.startsWith("UPDATE chats SET revision"))!;
    const db = new DatabaseSync(path.join(dir, "live.sqlite"), { readOnly: true });
    try {
        const column = db
            .prepare("PRAGMA table_info(chats)")
            .all()
            .find((row) => row.name === "meta")?.cid;
        const plan = db.prepare(`EXPLAIN ${sql}`).all(1, 1);
        expect(plan.filter((step) => step.opcode === "Column" && step.p2 === column)).toHaveLength(0);
        expect(chat(store, "k")).toMatchObject({ revision: bumped(base, 1), data: { note } });
        expect(chat(store, "k")!.data.message[1].data).toBe("updated");
    } finally {
        db.close();
    }
});

it("uses a range index for expired chat trash in retention order", () => {
    const dir = tempDir();
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const store = fileStore(dir);
    seed(store);
    const sql = prepare.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("ORDER BY trashedAt, seq"))!;
    const db = new DatabaseSync(path.join(dir, "live.sqlite"), { readOnly: true });
    try {
        const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(10);
        expect(plan.map((row) => row.detail)).toEqual([expect.stringMatching(/SEARCH chats USING INDEX .*trashedAt/)]);
    } finally {
        db.close();
    }
});

/** Construct the earlier inline layout, including the optional trash column. */
function legacyStore(beforeTrash = false) {
    const dir = tempDir();
    const store = fileStore(dir);
    const base = seed(store).chat;
    const epoch = store.epoch();
    const saved = chat(store, "k");
    store.close();
    const file = path.join(dir, "live.sqlite");
    const db = new DatabaseSync(file);
    try {
        db.exec(`
            DROP INDEX IF EXISTS chats_active_character_seq;
            DROP INDEX IF EXISTS chats_trashed;
            ALTER TABLE chats DROP COLUMN trashedAt;
            ALTER TABLE chats ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
            UPDATE chats SET meta = (SELECT meta FROM chatMetadata WHERE chatSeq = chats.seq);
            DROP TABLE chatMetadata;
            PRAGMA user_version = 3;
        `);
        if (!beforeTrash)
            db.exec(`
            ALTER TABLE chats ADD COLUMN trashedAt INTEGER;
            CREATE INDEX chats_active_character_seq ON chats (characterId, seq) WHERE trashedAt IS NULL;
        `);
    } finally {
        db.close();
    }
    return { dir, file, base, epoch, saved };
}

it.each([true, false])(
    "upgrades and restores inline metadata without losing chat identity or messages (pre-trash %s)",
    async (beforeTrash) => {
        const { dir, file, base, epoch, saved } = legacyStore(beforeTrash);
        const other = fileStore(dir, "copy.sqlite");
        await installSnapshot(other, file, kinds);
        expect(chat(other, "k")?.data).toEqual(saved!.data);
        const opened = fileStore(dir);
        expect(opened.epoch()).toBe(epoch);
        expect(chat(opened, "k")).toEqual(saved);
        const db = new DatabaseSync(file, { readOnly: true });
        try {
            expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        } finally {
            db.close();
        }
        opened.applyChanges({ chats: [group("k", base, [{ op: "meta", set: { note: "new" } }])] });
        expect(chat(opened, "k")?.data.note).toBe("new");
    },
);

it("rolls back the schema upgrade together with a failed summary rebuild", () => {
    const { dir, file } = legacyStore();
    const db = new DatabaseSync(file);
    try {
        db.exec("DROP TABLE chatSummaries; UPDATE chats SET meta = 'invalid'");
        expect(() => fileStore(dir)).toThrow(/summary/);
        expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
        expect(db.prepare("SELECT meta FROM chats").get()).toEqual({ meta: "invalid" });
        expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chatMetadata'").get()).toBeUndefined();
    } finally {
        db.close();
    }
});
