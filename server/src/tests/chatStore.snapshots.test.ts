// @vitest-environment node
import { copyFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Message } from "../../../shared/database.ts";
import { MAX_FEED_PATCH_BYTES } from "../../../shared/resources.ts";
import { createChangeFeed, type ChangeFeedEvent } from "../data/changeFeed.ts";
import { CHAT_TABLES_SQL, MAX_GENERATION_HISTORY } from "../data/chatStore.ts";
import { DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import {
    createResourceStore,
    ResourceBatchConflictError,
    type ResourceStore,
    type WrittenChanges,
} from "../data/resourceStore.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import {
    INJECTED_COPY_FAILURE,
    installSnapshot,
    readSnapshot,
    stageSnapshot,
    withFailingInstallCopy,
} from "./stagedRestore.ts";
import {
    registerChatStoreHooks,
    characters,
    chat,
    conflictsOf,
    counter,
    createCharacter,
    fileStore,
    group,
    kinds,
    m,
    memoryStore,
    messageIds,
    rejects,
    seed,
    snapshotState,
    tempDir,
    text,
} from "./chatStoreHarness.ts";

// Chat snapshots, last-message activity, and summary reads during transactions.

registerChatStoreHooks();

/**
 * The kinds the store materializes: their `main` rows exist in every store from the start
 * (they take the first seqs), so the row checks below look only at the rows the tests wrote.
 */
const materialized = new Set(DEFAULT_RESOURCE_KINDS.filter((k) => k.materialize).map((k) => k.name));
const writtenRows = <T extends { kind: string }>(rows: readonly T[]) => rows.filter((r) => !materialized.has(r.kind));

describe("snapshots", () => {
    it("recovers legacy memo cards and timestamps individually during native snapshot restore", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        seed(store);
        const file = path.join(dir, "legacy.sqlite");
        await store.backupTo(file);
        const legacy = new DatabaseSync(file);
        try {
            const { meta } = legacy
                .prepare("SELECT meta FROM chats JOIN chatMetadata ON chatSeq = seq WHERE id = 'k'")
                .get() as { meta: string };
            legacy
                .prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')")
                .run(
                    JSON.stringify({
                        ...JSON.parse(meta),
                        memos: {
                            valid: { text: "Valid", createdAt: 1, updatedAt: 2, pinned: true },
                            missing: { text: "Legacy" },
                            repaired: { text: "Recoverable", createdAt: 3, updatedAt: "yesterday" },
                            updatedOnly: { text: "Updated only", updatedAt: 4 },
                            corrupt: { text: 5 },
                            scalar: "invalid",
                            array: [],
                            empty: null,
                        },
                    }),
                );
        } finally {
            legacy.close();
        }
        await installSnapshot(store, file, kinds);
        expect(chat(store, "k")!.data.memos).toEqual({
            valid: { text: "Valid", createdAt: 1, updatedAt: 2, pinned: true },
            missing: { text: "Legacy", createdAt: 0, updatedAt: 0 },
            repaired: { text: "Recoverable", createdAt: 3, updatedAt: 3 },
            updatedOnly: { text: "Updated only", createdAt: 4, updatedAt: 4 },
        });
    });

    it("reports the stored message count after membership changes, rollback, recreation and snapshot restore", async () => {
        const dir = tempDir();
        const feed = createChangeFeed();
        const events: Extract<ChangeFeedEvent, { type: "change" }>[] = [];
        feed.subscribe((event) => {
            if (event.type === "change") events.push(event);
        });
        const store = fileStore(dir, "live.sqlite", feed);
        seed(store);
        const snapshot = path.join(dir, "snapshot.sqlite");
        await store.backupTo(snapshot);
        const write = (ops: ChatOp[]) => store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), ops)] });
        let edit = 0;
        const check = (ops: ChatOp[], expectedIds: string[]) => {
            for (const changes of [true, false]) {
                let written: WrittenChanges | undefined;
                store.applyChanges(
                    {
                        chats: [
                            group("k", store.chatRevision("c", "k"), [
                                ...(changes ? ops : []),
                                // Replacing the whole text keeps the feed on its row-manifest path.
                                {
                                    op: "setText",
                                    id: expectedIds[0],
                                    text: String(++edit % 2).repeat(MAX_FEED_PATCH_BYTES + 1),
                                },
                            ]),
                        ],
                    },
                    {
                        changes,
                        committed: (_applied, change) => {
                            written = change;
                            return [];
                        },
                    },
                );
                expect(messageIds(store, "k")).toEqual(expectedIds);
                if (changes) expect(written?.chats[0]?.count).toBe(expectedIds.length);
                expect(events.at(-1)?.changes.chats[0].rows?.count).toBe(expectedIds.length);
            }
        };

        check([], ["a", "b", "c"]);
        check([{ op: "append", anchor: { end: true }, messages: [m("d")] }], ["a", "b", "c", "d"]);
        check([{ op: "append", anchor: { after: "a" }, messages: [m("x")] }], ["a", "x", "b", "c", "d"]);
        check([{ op: "remove", ids: ["b", "c"] }], ["a", "x", "d"]);
        expect(() =>
            store.applyChanges({
                chats: [
                    group("k", store.chatRevision("c", "k"), [
                        { op: "append", anchor: { end: true }, messages: [m("rolled-back")] },
                    ]),
                    group("missing", store.chatRevision("c", "k"), [{ op: "delete" }]),
                ],
            }),
        ).toThrow(ResourceBatchConflictError);
        check([], ["a", "x", "d"]);
        write([{ op: "replace", chat: { message: [m("z")] } as never }]);
        check([], ["z"]);
        store.applyChanges({ chats: [group("j", null, [{ op: "create", chat: {} as never }])] });
        deleteChatThroughTrash(store, "c", "k");
        expect(chat(store, "k")).toBeNull();
        write([{ op: "create", chat: { message: [m("r"), m("s")] } as never }]);
        check([], ["r", "s"]);
        await installSnapshot(store, snapshot, kinds);
        check([], ["a", "b", "c"]);
    });

    /** A live store with a character, two chats (one fenced), and a second character; returns a snapshot path. */
    async function snapshotOf(dir: string, store: ResourceStore, name = "snapshot.sqlite") {
        const file = path.join(dir, name);
        await store.backupTo(file);
        return file;
    }
    function tamper(
        file: string,
        sql: string,
        name = `${path.basename(file, ".sqlite")}-${Math.random().toString(36).slice(2)}.sqlite`,
    ) {
        const copy = path.join(path.dirname(file), name);
        copyFileSync(file, copy);
        // Crafting may break the messages -> chats reference on purpose.
        const db = new DatabaseSync(copy, { enableForeignKeyConstraints: false });
        try {
            db.exec(sql);
        } finally {
            db.close();
        }
        return copy;
    }
    function populate(store: ResourceStore) {
        const tokens = seed(store);
        store.applyChanges({
            chats: [
                group("k", tokens.chat, [
                    { op: "begin", id: "b", generationId: "g1" },
                    { op: "setText", id: "b", text: "one", generation: { id: "g1", seq: 1 } },
                ]),
                group("k2", null, [{ op: "create", chat: { name: "Two", message: [m("x", "X")] } as never, index: 0 }]),
            ],
        });
        // A second, closed generation with history on `a`, and a fenced message in the other chat.
        const k = chat(store, "k")!.revision;
        store.applyChanges({
            chats: [
                group("k", k, [
                    { op: "begin", id: "a", generationId: "ga1" },
                    { op: "setText", id: "a", text: "a1", generation: { id: "ga1", seq: 1, final: true } },
                    { op: "begin", id: "a", generationId: "ga2" },
                    { op: "setText", id: "a", text: "a2", generation: { id: "ga2", seq: 2 } },
                ]),
            ],
        });
        store.put(characters, "d", { chaId: "d" }, null);
        return tokens;
    }

    it("repairs a null greeting flag during snapshot recovery while refusing it in a live chat write", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        const { chat: revision } = seed(store);
        const before = chat(store, "k")!;
        expect(() =>
            store.applyChanges({
                chats: [group("k", revision, [{ op: "meta", set: { firstMessageDisabled: null } }])],
            }),
        ).toThrow(/firstMessageDisabled.*boolean/);
        expect(chat(store, "k")).toEqual(before);

        const file = tamper(
            await snapshotOf(dir, store),
            `UPDATE chatMetadata SET meta = json_set(meta, '$.firstMessageDisabled', NULL) WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k')`,
            "legacy-greeting.sqlite",
        );
        await installSnapshot(store, file, kinds);
        expect(chat(store, "k")?.data).toEqual(before.data);
    });

    it("reads back every chat table, validated and with positions compacted, and restores it under a new epoch with fences intact", async () => {
        const dir = tempDir();
        const feed = createChangeFeed();
        const events: ChangeFeedEvent[] = [];
        feed.subscribe((event) => events.push(event));
        const store = fileStore(dir, "live.sqlite", feed);
        populate(store);
        const file = await snapshotOf(dir, store);
        const validated = readSnapshot(file, kinds);
        expect(writtenRows(validated.rows).map((r) => `${r.kind}/${r.id}`)).toEqual(["characters/c", "characters/d"]);
        expect(validated.chats.map((c) => [c.seq, c.characterId, c.id, c.revision, c.schemaVersion])).toEqual([
            // k: the create, then two fence ops, then four more (`populate`).
            [1, "c", "k", 7, 1],
            [2, "c", "k2", 1, 1],
        ]);
        expect(JSON.parse(validated.chats[0].meta)).toEqual({
            name: "K",
            id: "k",
            note: "",
            localLore: [],
            fmIndex: -1,
        });
        expect(validated.messages).toEqual([
            {
                chatSeq: 1,
                id: "a",
                position: 0,
                data: JSON.stringify(m("a", "a2")),
                generationId: "ga2",
                generationSeq: 2,
                generationFinal: 0,
                generationHistory: '["ga1"]',
            },
            {
                chatSeq: 1,
                id: "b",
                position: 1,
                data: JSON.stringify(m("b", "one")),
                generationId: "g1",
                generationSeq: 1,
                generationFinal: 0,
                generationHistory: null,
            },
            {
                chatSeq: 1,
                id: "c",
                position: 2,
                data: JSON.stringify(m("c", "C")),
                generationId: null,
                generationSeq: null,
                generationFinal: null,
                generationHistory: null,
            },
            {
                chatSeq: 2,
                id: "x",
                position: 0,
                data: JSON.stringify(m("x", "X")),
                generationId: null,
                generationSeq: null,
                generationFinal: null,
                generationHistory: null,
            },
        ]);
        expect(validated.chatOrders).toEqual([
            { characterId: "c", revision: 3, ids: '["k2","k"]' },
            { characterId: "d", revision: 1, ids: "[]" },
        ]);

        // Change the live data, then restore: the snapshot's chats come back, the tokens carry the new epoch.
        const c = store.get(characters, "c")!.revision;
        store.delete(characters, "c", c);
        store.applyChanges({ chats: [group("n", null, [{ op: "create", chat: {} as never }], "d")] });
        const oldEpoch = store.epoch();
        const oldToken = chat(store, "n", "d")!.revision;
        const writes = store.writeCount();
        const epoch = await installSnapshot(store, file, kinds);
        expect(epoch).not.toBe(oldEpoch);
        expect(store.writeCount()).toBe(writes + 1);
        const read = store.readKinds([characters], { chats: true });
        expect(
            read.chats!.map((x) => [x.characterId, x.id, x.data.message.map((y) => `${y.chatId}:${y.data}`)]),
        ).toEqual([
            ["c", "k", ["a:a2", "b:one", "c:C"]],
            ["c", "k2", ["x:X"]],
        ]);
        expect(read.chatOrders!.map((o) => [o.characterId, o.ids])).toEqual([
            ["c", ["k2", "k"]],
            ["d", []],
        ]);
        for (const token of [...read.chats!.map((x) => x.revision), ...read.chatOrders!.map((o) => o.revision)]) {
            expect(token.startsWith(`${epoch}:`)).toBe(true);
        }
        expect(chat(store, "n", "d")).toBeNull();
        // Old tokens are stale (the epoch differs), so is a create based on the old state.
        expect(
            conflictsOf(() =>
                store.applyChanges({ chats: [group("n", oldToken, [{ op: "meta", set: { note: "x" } }], "d")] }),
            ),
        ).toEqual([{ kind: "chat", characterId: "d", id: "n", revision: null }]);
        // The fences survived: open ones admit their next checkpoint, closed ones and history ignore.
        const k = chat(store, "k")!.revision;
        const r = store.applyChanges({
            chats: [
                group("k", k, [
                    { op: "setText", id: "b", text: "two", generation: { id: "g1", seq: 2 } },
                    { op: "setText", id: "a", text: "late", generation: { id: "ga1", seq: 9 } },
                    { op: "setText", id: "a", text: "a3", generation: { id: "ga2", seq: 3 } },
                    { op: "begin", id: "a", generationId: "ga1" },
                ]),
            ],
        }).chats[0];
        expect(r.checkpoints).toEqual(["applied", "ignored", "applied"]);
        expect(text(store, "k", "a")).toBe("a3");
        // Inserting after the restore keeps the order (positions were remapped with the chat seq).
        store.applyChanges({
            chats: [
                group("k", r.revision!, [
                    { op: "append", messages: [m("s")], anchor: { start: true } },
                    { op: "append", messages: [m("e")], anchor: { end: true } },
                ]),
            ],
        });
        expect(messageIds(store, "k")).toEqual(["s", "a", "b", "c", "e"]);
        expect(
            readSnapshot(await snapshotOf(dir, store, "after.sqlite"), kinds).messages.map((x) => x.position),
        ).toEqual([0, 1, 2, 3, 4, 0]);

        // A failing restore (its late copy fails) rolls back every table, the epoch, and the write
        // count, and publishes nothing. The snapshot differs from the live state, so a kept copy shows.
        const failing = await stageSnapshot(file, kinds);
        const state = snapshotState(store);
        const summaries = store.readKinds([], { chatSummaries: true }).chatSummaries;
        const count = store.writeCount();
        events.length = 0;
        expect(() => withFailingInstallCopy(() => store.replaceAll(failing.file, failing.report))).toThrow(
            INJECTED_COPY_FAILURE,
        );
        expect(store.epoch()).toBe(epoch);
        expect(store.writeCount()).toBe(count);
        expect(snapshotState(store)).toBe(state);
        expect(store.readKinds([], { chatSummaries: true }).chatSummaries).toEqual(summaries);
        expect(events).toEqual([]);
    });

    it("compacts crafted positions so inserts stay correct, and refuses a crafted order seq", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        populate(store);
        const file = await snapshotOf(dir, store);
        // Negative and huge positions, in the stored order, come back as 0..n-1.
        const crafted = tamper(
            file,
            "UPDATE messages SET position = position * 4000000000000000 - 5 WHERE chatSeq = 1",
        );
        const validated = readSnapshot(crafted, kinds);
        expect(validated.messages.map((x) => [x.id, x.position])).toEqual([
            ["a", 0],
            ["b", 1],
            ["c", 2],
            ["x", 0],
        ]);
        await installSnapshot(store, crafted, kinds);
        expect(messageIds(store, "k")).toEqual(["a", "b", "c"]);
        const k = chat(store, "k")!.revision;
        store.applyChanges({
            chats: [
                group("k", k, [
                    { op: "append", messages: [m("s")], anchor: { start: true } },
                    { op: "append", messages: [m("e")], anchor: { end: true } },
                ]),
            ],
        });
        expect(messageIds(store, "k")).toEqual(["s", "a", "b", "c", "e"]);
        const again = await snapshotOf(dir, store, "again.sqlite");
        expect(readSnapshot(again, kinds).messages.map((x) => x.position)).toEqual([0, 1, 2, 3, 4, 0]);
        // A position at the limit is compacted too, so the next append cannot overflow.
        const atLimit = tamper(file, `UPDATE messages SET position = ${Number.MAX_SAFE_INTEGER} WHERE id = 'c'`);
        await installSnapshot(store, atLimit, kinds);
        const k2 = chat(store, "k")!.revision;
        store.applyChanges({ chats: [group("k", k2, [{ op: "append", messages: [m("e")], anchor: { end: true } }])] });
        expect(messageIds(store, "k")).toEqual(["a", "b", "c", "e"]);
        const afterLimit = await snapshotOf(dir, store, "limit.sqlite");
        expect(readSnapshot(afterLimit, kinds).messages.map((x) => x.position)).toEqual([0, 1, 2, 3, 0]);

        // Order rows need a positive, unique seq (a non-integer seq needs a constraint-free table; see
        // the malformed-rows test).
        for (const seq of ["-1", "0"]) {
            rejects(
                () => readSnapshot(tamper(file, `UPDATE chatOrders SET seq = ${seq} WHERE characterId = 'c'`), kinds),
                "chat order row 1: invalid seq or revision",
            );
        }
        rejects(
            () => readSnapshot(tamper(file, "UPDATE chatOrders SET revision = 0 WHERE characterId = 'd'"), kinds),
            "chat order row 2: invalid seq or revision",
        );
    });

    it("refuses malformed, orphaned, or misordered chat rows before anything is installed", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        populate(store);
        const file = await snapshotOf(dir, store);
        const limit = Number.MAX_SAFE_INTEGER + 2;
        const cases: [string, string, string][] = [
            [
                "chat of unknown character",
                "UPDATE chats SET characterId = 'ghost' WHERE id = 'k2'",
                "chat row 2: no such character",
            ],
            [
                "chat zero revision",
                "UPDATE chats SET revision = 0 WHERE id = 'k'",
                "chat row 1: invalid seq or revision",
            ],
            [
                // `node:sqlite` cannot read an integer past the safe range at all, so the row query fails.
                "chat unsafe revision",
                `UPDATE chats SET revision = ${limit} WHERE id = 'k'`,
                "Not a resource database",
            ],
            ["chat seq zero", "UPDATE chats SET seq = 0 WHERE id = 'k2'", "chat row 1: invalid seq or revision"],
            ["chat invalid id", "UPDATE chats SET id = '..' WHERE id = 'k2'", "chat row 2: invalid id"],
            [
                "chat schema version",
                "UPDATE chats SET schemaVersion = 2 WHERE id = 'k2'",
                "chat row 2: unsupported schema version",
            ],
            ["missing chat metadata", "DELETE FROM chatMetadata WHERE chatSeq = 2", "chat row 2: missing metadata"],
            ["orphan chat metadata", "INSERT INTO chatMetadata VALUES (99, '{}')", "Unexpected chat metadata rows"],
            [
                "chat meta not JSON",
                "UPDATE chatMetadata SET meta = '{' WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k2')",
                "chat row 2: meta is not JSON",
            ],
            [
                "chat meta id mismatch",
                `UPDATE chatMetadata SET meta = '{"id":"other"}' WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k2')`,
                "chat row 2: chat.id must equal the chat id",
            ],
            [
                "chat meta bad name",
                `UPDATE chatMetadata SET meta = '{"name":1}' WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'k2')`,
                "chat row 2: chat.name and chat.note must be strings",
            ],
            [
                "message of unknown chat",
                "UPDATE messages SET chatSeq = 9 WHERE id = 'x'",
                "message row 4: no such chat",
            ],
            ["message invalid id", "UPDATE messages SET id = '' WHERE id = 'x'", "message row 4: invalid id"],
            [
                "message duplicate position",
                "UPDATE messages SET position = 0 WHERE id = 'b'",
                "message row 2: invalid or duplicate position",
            ],
            [
                "message chatId mismatch",
                `UPDATE messages SET data = '{"role":"user","data":"X","chatId":"y"}' WHERE id = 'x'`,
                "message row 4: message.chatId must equal the row id",
            ],
            // Only a file without the role index can hold such a row; the index parses `data` on every write.
            [
                "message not JSON",
                "DROP INDEX messages_role; UPDATE messages SET data = 'nope' WHERE id = 'x'",
                "message row 4: data is not JSON",
            ],
            [
                "message bad role",
                `UPDATE messages SET data = '{"role":"system","data":"X","chatId":"x"}' WHERE id = 'x'`,
                "message row 4: message.role must be user or char",
            ],
            [
                "fence without seq",
                "UPDATE messages SET generationSeq = NULL WHERE id = 'b'",
                "message row 2: invalid generation",
            ],
            [
                "fence bad final",
                "UPDATE messages SET generationFinal = 2 WHERE id = 'b'",
                "message row 2: invalid generation",
            ],
            [
                "fence empty id",
                "UPDATE messages SET generationId = '' WHERE id = 'b'",
                "message row 2: invalid generation",
            ],
            [
                "unfenced with seq",
                "UPDATE messages SET generationSeq = 1 WHERE id = 'c'",
                "message row 3: invalid generation",
            ],
            [
                "unfenced with history",
                `UPDATE messages SET generationHistory = '["g"]' WHERE id = 'c'`,
                "message row 3: invalid generation",
            ],
            [
                "history not JSON",
                "UPDATE messages SET generationHistory = '{' WHERE id = 'a'",
                "message row 1: invalid generation",
            ],
            [
                "history empty",
                "UPDATE messages SET generationHistory = '[]' WHERE id = 'a'",
                "message row 1: invalid generation",
            ],
            [
                "history holds current",
                `UPDATE messages SET generationHistory = '["ga2"]' WHERE id = 'a'`,
                "message row 1: invalid generation",
            ],
            [
                "history duplicate",
                `UPDATE messages SET generationHistory = '["g","g"]' WHERE id = 'a'`,
                "message row 1: invalid generation",
            ],
            [
                "history over cap",
                `UPDATE messages SET generationHistory = '${JSON.stringify(Array.from({ length: MAX_GENERATION_HISTORY + 1 }, (_, i) => `h${i}`))}' WHERE id = 'a'`,
                "message row 1: invalid generation",
            ],
            [
                "order of unknown character",
                "UPDATE chatOrders SET characterId = 'ghost' WHERE characterId = 'd'",
                "chat order row 2: no such character or a duplicate order",
            ],
            [
                "order ids not JSON",
                "UPDATE chatOrders SET ids = '[' WHERE characterId = 'c'",
                "chat order row 1: ids is not JSON",
            ],
            [
                "order misses a chat",
                `UPDATE chatOrders SET ids = '["k"]' WHERE characterId = 'c'`,
                "chat order row 1: ids must list exactly the character's chats",
            ],
            [
                "order names an unknown chat",
                `UPDATE chatOrders SET ids = '["k","k2","zz"]' WHERE characterId = 'c'`,
                "chat order row 1: ids must list exactly the character's chats",
            ],
            [
                "order repeats a chat",
                `UPDATE chatOrders SET ids = '["k","k"]' WHERE characterId = 'c'`,
                "chat order row 1: ids must list exactly the character's chats",
            ],
            ["order missing", "DELETE FROM chatOrders WHERE characterId = 'd'", "character d has no chat order"],
            [
                "order not an array",
                "UPDATE chatOrders SET ids = '{}' WHERE characterId = 'd'",
                "chat order row 2: ids must list exactly the character's chats",
            ],
        ];
        for (const [label, sql, message] of cases) {
            rejects(() => readSnapshot(tamper(file, sql), kinds), message);
        }
        // Duplicate chat keys and order seqs need tables without their constraints.
        const loose = tamper(
            file,
            `CREATE TABLE chats2 AS SELECT * FROM chats; DROP TABLE chats;
             CREATE TABLE chats (seq INTEGER, characterId TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, schemaVersion INTEGER NOT NULL, trashedAt INTEGER);
             INSERT INTO chats SELECT * FROM chats2; DROP TABLE chats2;
             INSERT INTO chats VALUES (3, 'c', 'k', 1, 1, NULL);`,
        );
        rejects(() => readSnapshot(loose, kinds), "chat row 3: duplicate chat");
        // A non-integer position needs a table without STRICT.
        const looseMessages = tamper(
            file,
            `CREATE TABLE m2 AS SELECT * FROM messages; DROP TABLE messages;
             CREATE TABLE messages (chatSeq INTEGER NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL,
                 generationId TEXT, generationSeq INTEGER, generationFinal INTEGER, generationHistory TEXT);
             INSERT INTO messages SELECT * FROM m2; DROP TABLE m2;
             UPDATE messages SET position = 1.5 WHERE id = 'x';`,
        );
        rejects(() => readSnapshot(looseMessages, kinds), "message row 4: invalid or duplicate position");
        const looseOrders = tamper(
            file,
            `CREATE TABLE o2 AS SELECT * FROM chatOrders; DROP TABLE chatOrders;
             CREATE TABLE chatOrders (seq INTEGER, characterId TEXT NOT NULL, revision INTEGER NOT NULL, ids TEXT NOT NULL);
             INSERT INTO chatOrders SELECT * FROM o2; DROP TABLE o2;
             UPDATE chatOrders SET seq = 1;`,
        );
        rejects(() => readSnapshot(looseOrders, kinds), "chat order row 2: invalid seq or revision");
        for (const seq of ["1.5", "'x'", "NULL"]) {
            const crafted = tamper(
                looseOrders,
                `UPDATE chatOrders SET seq = ${seq} WHERE characterId = 'd'; UPDATE chatOrders SET seq = 2 WHERE characterId = 'c'`,
            );
            // The `d` row sorts first with a NULL or text seq and last with 1.5; either way it is refused.
            expect(() => readSnapshot(crafted, kinds), seq).toThrow(/chat order row [12]: invalid seq or revision/);
        }
        // The live data was never touched.
        expect(messageIds(store, "k")).toEqual(["a", "b", "c"]);
        expect(CHAT_TABLES_SQL).toContain("CREATE TABLE chatOrders");
    });

    it("accepts snapshots without chatRerollAttempts, adds the original of a written-over attempt, and refuses malformed journals", async () => {
        const dir = tempDir();
        const store = fileStore(dir);
        populate(store);
        const file = await snapshotOf(dir, store);

        // Older snapshot without chatRerollAttempts still validates and installs cleanly.
        const withoutJournalTable = tamper(file, "DROP TABLE chatRerollAttempts");
        expect(readSnapshot(withoutJournalTable, kinds).messages.map((x) => x.id)).toEqual(["a", "b", "c", "x"]);

        const activeAttempt = (messageJson: unknown, entries: unknown = []) =>
            JSON.stringify({ message: messageJson, entries });
        const journal = activeAttempt(JSON.stringify(m("a", "Earlier reply")), [
            ["$scene", { before: "earlier", last: "job" }],
        ]);
        const revision = counter(chat(store, "k")!.revision);
        // An open reply with a different generation and a final reply from this generation both survive. The journal
        // does not say what its job left in the variable, so that stays too.
        for (const [generationId, final] of [
            ["wrong-gen", 0],
            ["ga2", 1],
        ] as const) {
            const stale = tamper(
                file,
                `UPDATE messages SET generationFinal = ${final} WHERE chatSeq = 1 AND id = 'a';
                 UPDATE chatMetadata SET meta = json_set(meta, '$.scriptstate', json('{"$scene":"committed"}')) WHERE chatSeq = 1;
                 INSERT INTO chatRerollAttempts VALUES (1, 'a', '${generationId}', '${journal}')`,
            );
            const restored = readSnapshot(stale, kinds);
            const reply = restored.messages.find((x) => x.id === "a")!;
            const record = restored.chats.find((c) => c.id === "k")!;
            const { data: text, candidates, selected } = JSON.parse(reply.data) as Message;
            expect(
                {
                    text,
                    candidates: candidates?.map((candidate) => candidate.data),
                    selected,
                    final: reply.generationFinal,
                    scriptstate: JSON.parse(record.meta).scriptstate,
                    revision: record.revision,
                },
                generationId,
            ).toEqual({
                text: "a2",
                candidates: ["Earlier reply", "a2"],
                selected: 1,
                final,
                scriptstate: { $scene: "committed" },
                revision: revision + 1,
            });
        }

        // A written-over reply is accepted without an original that cannot be read.
        const unreadable = tamper(
            file,
            `INSERT INTO chatRerollAttempts VALUES (1, 'a', 'wrong-gen', '${activeAttempt("{")}')`,
        );
        expect(readSnapshot(unreadable, kinds).messages).toEqual(readSnapshot(file, kinds).messages);

        // Malformed journal tables and rows are rejected with ResourceValidationError before install.
        const rerollCases: [string, string, string][] = [
            [
                "wrong reroll attempt table layout",
                "DROP TABLE chatRerollAttempts; CREATE TABLE chatRerollAttempts (chatSeq INTEGER PRIMARY KEY, extra TEXT)",
                "chatRerollAttempts: invalid reroll attempt table columns",
            ],
            [
                "orphan chatSeq in reroll attempt",
                `INSERT INTO chatRerollAttempts VALUES (999, 'b', 'g1', '${activeAttempt(JSON.stringify(m("b")))}')`,
                "reroll attempt row 1: no such chat",
            ],
            [
                "non-text reroll payload",
                `DROP TABLE chatRerollAttempts;
                 CREATE TABLE chatRerollAttempts (chatSeq INTEGER PRIMARY KEY, messageId TEXT NOT NULL, generationId TEXT NOT NULL, payload ANY);
                 INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', X'0102')`,
                "reroll attempt row 1: invalid metadata",
            ],
            [
                "malformed JSON reroll payload",
                "INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '{')",
                "reroll attempt row 1: payload is not JSON",
            ],
            [
                "unexpected key on reroll payload",
                `INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '{"message":"{}","entries":[],"extra":1}')`,
                "reroll attempt row 1: invalid payload",
            ],
            [
                "duplicate entry key in reroll payload",
                `INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '${activeAttempt(JSON.stringify(m("b")), [
                    ["$a", { last: "job" }],
                    ["$a", { last: "job" }],
                ])}')`,
                "reroll attempt row 1: invalid payload",
            ],
            [
                "invalid entry shape in reroll payload",
                `INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '${activeAttempt(JSON.stringify(m("b")), [
                    ["$a", { last: "other" }],
                ])}')`,
                "reroll attempt row 1: invalid payload",
            ],
            [
                "active recovery message not JSON",
                `INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '${activeAttempt("{")}')`,
                "reroll attempt row 1: message is not JSON",
            ],
            [
                "active recovery message chatId mismatch",
                `INSERT INTO chatRerollAttempts VALUES (1, 'b', 'g1', '${activeAttempt(JSON.stringify(m("other")))}')`,
                "reroll attempt row 1: message.chatId must equal the row id",
            ],
        ];
        for (const [label, sql, message] of rerollCases) {
            rejects(() => readSnapshot(tamper(file, sql), kinds), message);
        }
    });
});

describe("last-message activity", () => {
    it("reads the final message by position after append, insert, setMessage, patchMessage, remove and replace, also from a fresh store", () => {
        const dir = tempDir();
        const store = fileStore(dir);
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: {
                            id: "k",
                            name: "K",
                            message: [
                                { ...m("a", "Earlier"), time: 900 },
                                { ...m("b", "  Original   tail "), time: 100 },
                            ],
                        } as never,
                    },
                ]),
            ],
        });
        const check = (expected: number | undefined, preview?: string) => {
            const read = (source: ResourceStore) => [
                source.chatSummary("c", "k")!,
                source.readKinds([], { chatSummaries: true }).chatSummaries![0],
                source.readRefs([], { chatSummaryCollections: ["c"] }).chatSummaryCollections![0].chats[0],
            ];
            const summaries = read(store);
            for (const summary of summaries) {
                if (expected === undefined) expect(summary).not.toHaveProperty("lastMessageAt");
                else expect(summary.lastMessageAt).toBe(expected);
                if (preview === undefined) expect(summary).not.toHaveProperty("lastMessagePreview");
                else expect(summary.lastMessagePreview).toBe(preview);
            }
            const fresh = createResourceStore({ file: path.join(dir, "live.sqlite"), kinds });
            try {
                expect(read(fresh)).toEqual(summaries);
            } finally {
                fresh.close();
            }
        };
        const apply = (op: ChatOp, expected: number | undefined, preview?: string) => {
            store.applyChanges({ chats: [group("k", store.chatRevision("c", "k"), [op])] });
            check(expected, preview);
        };
        check(100, "Original tail"); // The earlier message has the largest time.
        apply(
            { op: "append", anchor: { end: true }, messages: [{ ...m("c", "Appended"), time: 300 }] },
            300,
            "Appended",
        );
        apply({ op: "append", anchor: { after: "c" }, messages: [{ ...m("d"), time: 200 }] }, 200);
        apply({ op: "append", anchor: { start: true }, messages: [{ ...m("first"), time: 1000 }] }, 200);
        apply({ op: "setMessage", message: { ...m("d"), time: 50 } }, 50);
        apply({ op: "patchMessage", id: "d", set: { time: 75 } }, 75);
        apply({ op: "setText", id: "d", text: "  edited\n tail  " }, 75, "edited tail");
        apply({ op: "remove", ids: ["d"] }, 300, "Appended");
        apply(
            {
                op: "replace",
                chat: { id: "k", name: "K", message: [{ ...m("older"), time: 800 }, m("undated")] } as never,
            },
            undefined,
        );
        // Missing and nonnumeric last-message times never search backward for a date.
        for (const time of ["900", null]) {
            apply({ op: "setMessage", message: { ...m("undated"), time } as never }, undefined);
        }
        apply({ op: "setMessage", message: { ...m("undated"), time: 0 } }, 0);
        apply({ op: "remove", ids: ["older", "undated"] }, undefined);
        apply({ op: "append", anchor: { end: true }, messages: [{ ...m("again"), time: 150 }] }, 150);
    });

    it("does not retain activity read inside a transaction that rolls back, even when a metadata commit reuses its revision", () => {
        const store = memoryStore();
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    {
                        op: "create",
                        chat: { id: "k", name: "K", message: [{ ...m("a", "Committed"), time: 100 }] } as never,
                    },
                ]),
            ],
        });
        const before = store.chatSummary("c", "k")!;
        expect(before).toMatchObject({ lastMessageAt: 100, lastMessagePreview: "Committed" });
        let rolledBackRevision: string | undefined;
        expect(() =>
            store.applyChanges(
                {
                    chats: [
                        group("k", before.revision, [
                            {
                                op: "append",
                                anchor: { end: true },
                                messages: [{ ...m("b", "Rolled back"), time: 400 }],
                            },
                        ]),
                    ],
                },
                {
                    inTransaction: {
                        after: () => {
                            const provisional = store.chatSummary("c", "k")!;
                            expect(provisional).toMatchObject({
                                lastMessageAt: 400,
                                lastMessagePreview: "Rolled back",
                            });
                            rolledBackRevision = provisional.revision;
                            throw new Error("roll back the reply");
                        },
                    },
                },
            ),
        ).toThrow("roll back the reply");
        expect(messageIds(store, "k")).toEqual(["a"]);
        expect(store.chatSummary("c", "k")).toEqual(before);
        store.applyChanges({ chats: [group("k", before.revision, [{ op: "meta", set: { name: "Renamed" } }])] });
        expect(store.chatSummary("c", "k")).toMatchObject({
            revision: rolledBackRevision,
            name: "Renamed",
            lastMessageAt: 100,
            lastMessagePreview: "Committed",
        });
        expect(store.readKinds([], { chatSummaries: true }).chatSummaries![0].lastMessageAt).toBe(100);
    });
});

describe("summary reads in transactions", () => {
    it("answers stale metadata without repairing it or disturbing the enclosing rollback", () => {
        const dir = tempDir();
        const store = fileStore(dir);
        store.applyChanges({
            ops: [createCharacter("c")],
            chats: [
                group("k", null, [
                    { op: "create", chat: { id: "k", name: "Before", note: "", localLore: [], message: [m("a")] } },
                ]),
            ],
        });
        const db = new DatabaseSync(path.join(dir, "live.sqlite"));
        try {
            const old = db.prepare("SELECT * FROM chatSummaries").all();
            db.exec(
                "UPDATE chats SET revision = revision + 1; UPDATE chatMetadata SET meta = json_set(meta, '$.name', 'Current')",
            );
            // A failed derived write may roll SQLite's whole transaction back. A summary read
            // must not attempt it, or subsequent batch writes could escape into autocommit.
            db.exec(`CREATE TRIGGER refuse_summary_repair BEFORE INSERT ON chatSummaries
                BEGIN SELECT RAISE(ROLLBACK, 'summary repair aborted the transaction'); END`);
            const revision = store.chatRevision("c", "k")!;
            expect(() =>
                store.applyChanges(
                    {
                        chats: [group("k", revision, [{ op: "append", anchor: { end: true }, messages: [m("b")] }])],
                    },
                    {
                        inTransaction: {
                            before(tx) {
                                expect(store.chatSummary("c", "k")).toMatchObject({ name: "Current", revision });
                                tx.writePolicy("c", "k", { autoEvery: 2, autoKeep: 3, lastAutoTurns: null });
                            },
                            after() {
                                throw new Error("roll back the batch");
                            },
                        },
                    },
                ),
            ).toThrow("roll back the batch");
            expect(store.chatRevision("c", "k")).toBe(revision);
            expect(messageIds(store, "k")).toEqual(["a"]);
            expect(store.checkpoints.readPolicy("c", "k")).toBeNull();
            expect(db.prepare("SELECT * FROM chatSummaries").all()).toEqual(old);
            db.exec("DROP TRIGGER refuse_summary_repair");
            expect(store.chatSummary("c", "k")).toMatchObject({ name: "Current", revision });
            expect(
                db
                    .prepare(
                        "SELECT s.revision = c.revision AS fresh FROM chatSummaries s JOIN chats c ON c.seq = s.chatSeq",
                    )
                    .get(),
            ).toEqual({ fresh: 1 });
        } finally {
            db.close();
        }
    });
});
