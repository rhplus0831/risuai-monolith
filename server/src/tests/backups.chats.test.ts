// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { ChatOrderRecord, ChatRecord } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import type {
    ResourceBatchConflictBody,
    ResourceBatchResult,
    ResourceReadRefsResult,
} from "../../../shared/resources.ts";
import { CHAT_TABLES_SQL } from "../data/chatStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { createGenerationLock, type GenerationLock } from "../jobs/generationLock.ts";
import {
    archiveOf,
    assetFiles,
    backupsDir,
    character,
    createBackupHarness,
    exportArchive,
    importArchive,
    listBackups,
    readAsset,
    restore,
    stored,
    writeAsset,
} from "./backupsHarness.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { memoryKinds, memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { installSnapshot } from "./stagedRestore.ts";
import { createTestServer, parseArchive, type ResourceTestClient, TEST_INDEX_HTML } from "./testSupport.ts";

const { defaultServer, reader } = createBackupHarness();

describe("chats in snapshots and archives", () => {
    type ChatsRead = { epoch: string; chats: ChatRecord[]; chatOrders: ChatOrderRecord[] };
    const m = (id: string, data = "", role: "user" | "char" = "user") => ({ role, data, chatId: id });
    const group = (chatId: string, baseRevision: string | null, ops: unknown[], characterId = "c") => ({
        characterId,
        chatId,
        baseRevision,
        ops,
    });
    const batch = async (s: ResourceTestClient, body: unknown) => {
        const res = await s.json("/api/resources/batch", body);
        expect(res.status, await res.clone().text()).toBe(200);
        return (await res.json()) as Required<ResourceBatchResult>;
    };
    const readAll = async (s: ResourceTestClient) =>
        (await (await s.request("/api/resources?kinds=characters&chats=1")).json()) as ChatsRead;
    /** Content without tokens: what a restore must preserve. */
    const content = (all: ChatsRead) => ({
        chats: all.chats.map((c) => [c.characterId, c.id, c.data]),
        orders: all.chatOrders.map((o) => [o.characterId, o.ids]),
    });
    /** Character `c` with chats `k` (messages a, b; b under the open generation `g`) and `k2`, ordered [k2, k]. */
    async function seedChats(s: ResourceTestClient) {
        const created = await batch(s, {
            ops: [{ kind: "characters", id: "c", baseRevision: null, data: character("c") }],
            chats: [
                group("k", null, [
                    { op: "create", chat: { name: "K", message: [m("a", "A"), m("b", "", "char")] } },
                    { op: "begin", id: "b", generationId: "g" },
                    { op: "setText", id: "b", text: "partial", generation: { id: "g", seq: 1 } },
                ]),
                group("k2", null, [{ op: "create", chat: { name: "Two", message: [m("x", "X")] }, index: 0 }]),
            ],
        });
        return {
            chat: created.chats[0].revision!,
            chat2: created.chats[1].revision!,
            order: created.chatOrders[0].revision,
        };
    }

    it("restores a live group record and its active chat from a backup", async () => {
        const s = await defaultServer();
        const owner = { chaId: "g", name: "Group at backup", type: "group", characters: [], trashTime: 0 };
        const saved = m("m", "Group history at backup");
        const ownerRevision = await s.create("characters", "g", owner);
        const created = await batch(s, {
            chats: [group("gk", null, [{ op: "create", chat: { name: "Group chat", message: [saved] } }], "g")],
        });
        const snapshot = await s.context.snapshots.snapshotNow();
        await batch(s, {
            ops: [{ kind: "characters", id: "g", baseRevision: ownerRevision, data: { ...owner, name: "Renamed" } }],
            chats: [group("gk", created.chats[0].revision!, [{ op: "setText", id: "m", text: "Edited" }], "g")],
        });

        expect((await restore(s, snapshot.id)).status).toBe(200);
        const restored = await s.get("characters", "g");
        expect(restored.status).toBe(200);
        expect(await restored.json()).toMatchObject({ data: owner });
        expect((await readAll(s)).chats).toMatchObject([
            { characterId: "g", id: "gk", trashedAt: null, data: { name: "Group chat", message: [saved] } },
        ]);
    });

    it("restores chats from a snapshot made before the trash column as active", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 4, 1) });
        const s = await defaultServer();
        const tokens = await seedChats(s);
        const before = await readAll(s);
        const snapshot = await s.context.snapshots.snapshotNow();
        const db = new DatabaseSync(path.join(backupsDir(s), `${snapshot.id}.sqlite`));
        try {
            db.exec("DROP INDEX IF EXISTS chats_active_character_seq; DROP INDEX IF EXISTS chats_trashed");
            db.exec("ALTER TABLE chats DROP COLUMN trashedAt");
        } finally {
            db.close();
        }
        expect((await s.chatTrash("trash", { characterId: "c", chatId: "k", revision: tokens.chat })).status).toBe(200);
        expect((await restore(s, snapshot.id)).status).toBe(200);
        const installed = await readAll(s);
        expect(content(installed)).toEqual(content(before));
        expect(installed.chats.map(({ id, trashedAt }) => [id, trashedAt])).toEqual([
            ["k", null],
            ["k2", null],
        ]);
        const liveDb = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
        try {
            const activeIndexes = liveDb
                .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'chats_active_character_seq'")
                .all();
            expect(activeIndexes).toHaveLength(1);
        } finally {
            liveDb.close();
        }
    });

    it("restores the most recently trashed chat of an all-trashed character and restamps trash on snapshot and archive installs", async () => {
        const s = await defaultServer();
        const savedAt = Date.UTC(2025, 0, 1);
        vi.useFakeTimers({ toFake: ["Date"], now: savedAt });
        const tokens = await seedChats(s);
        expect((await s.chatTrash("trash", { characterId: "c", chatId: "k2", revision: tokens.chat2 })).status).toBe(
            200,
        );
        await batch(s, {
            ops: [{ kind: "characters", id: "d", baseRevision: null, data: character("d") }],
            chats: ["older", "newest", "oldest"].map((id) =>
                group(id, null, [{ op: "create", chat: { name: id } }], "d"),
            ),
        });
        const snapshot = await s.context.snapshots.snapshotNow();
        // Only a foreign file can have no active chat. Put the newest mark in the middle of its order.
        const db = new DatabaseSync(path.join(backupsDir(s), `${snapshot.id}.sqlite`));
        try {
            const mark = db.prepare("UPDATE chats SET trashedAt = ? WHERE characterId = 'd' AND id = ?");
            mark.run(savedAt + 2, "older");
            mark.run(savedAt + 3, "newest");
            mark.run(savedAt + 1, "oldest");
        } finally {
            db.close();
        }
        async function expectInstalled(target: ResourceTestClient, installedAt: number) {
            const expected = {
                c: { k: null, k2: installedAt },
                d: { older: installedAt, newest: null, oldest: installedAt },
            };
            const all = await readAll(target);
            const listings = (await (
                await target.json("/api/resources/read", { chatSummaryCollections: ["c", "d"] })
            ).json()) as ResourceReadRefsResult;
            for (const [characterId, marks] of Object.entries(expected)) {
                const chats = all.chats.filter((chat) => chat.characterId === characterId);
                expect(Object.fromEntries(chats.map((chat) => [chat.id, chat.trashedAt]))).toEqual(marks);
                const summaries = listings.chatSummaryCollections!.find(
                    (collection) => collection.characterId === characterId,
                )!.chats;
                expect(Object.fromEntries(summaries.map((chat) => [chat.id, chat.trashedAt ?? null]))).toEqual(marks);
            }
        }

        const installTime = Date.UTC(2026, 0, 1);
        vi.setSystemTime(installTime);
        expect((await restore(s, snapshot.id)).status).toBe(200);
        await s.readEpoch();
        await expectInstalled(s, installTime);
        const archive = await exportArchive(s);
        const target = await defaultServer();
        const importTime = Date.UTC(2026, 5, 1);
        vi.setSystemTime(importTime);
        expect((await importArchive(target, archive)).status).toBe(200);
        await target.readEpoch();
        await expectInstalled(target, importTime);
    });

    it("validates snapshots with projections and restores fresh rows at new chat seqs without trusting snapshot text", async () => {
        const dir = mkdtempSync(path.join(os.tmpdir(), "risu-summary-snapshot-"));
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const file = path.join(dir, "live.sqlite");
        const copy = path.join(dir, "snapshot.sqlite");
        const store = createResourceStore({ file, kinds });
        const db = new DatabaseSync(file);
        try {
            store.put(kinds.get("characters")!, "c", character("c"), null);
            store.applyChanges({
                chats: ["k", "j"].map((id) =>
                    group(id, null, [
                        {
                            op: "create",
                            chat: { id, name: `Saved ${id}`, fmIndex: 4, pinned: true, message: [m(`${id}-message`)] },
                        },
                    ]),
                ),
            });
            store.applyChanges({
                chats: [group("k", store.chatRevision("c", "k"), [{ op: "meta", set: { note: "saved note" } }])],
            });
            const originals = db.prepare("SELECT seq, id, revision FROM chats ORDER BY seq").all() as {
                seq: number;
                id: string;
                revision: number;
            }[];
            await store.backupTo(copy);
            const snapshotDb = new DatabaseSync(copy);
            try {
                expect(snapshotDb.prepare("SELECT COUNT(*) AS count FROM chatSummaries").get()).toEqual({ count: 2 });
                snapshotDb
                    .prepare("UPDATE chatSummaries SET text = ?")
                    .run(JSON.stringify({ name: "Untrusted snapshot projection", fmIndex: -1 }));
            } finally {
                snapshotDb.close();
            }
            const validated = store.readSnapshot(copy);
            expect(validated.chats).toHaveLength(2);
            store.applyChanges({
                chats: [group("k", store.chatRevision("c", "k"), [{ op: "meta", set: { name: "Live edit" } }])],
            });
            await installSnapshot(store, copy, kinds);
            const restored = db
                .prepare(
                    "SELECT c.seq, c.id, c.revision, s.chatSeq, s.revision AS summaryRevision, s.text FROM chats c LEFT JOIN chatSummaries s ON s.chatSeq = c.seq ORDER BY c.seq",
                )
                .all() as {
                seq: number;
                id: string;
                revision: number;
                chatSeq: number;
                summaryRevision: number;
                text: string;
            }[];
            expect(restored).toHaveLength(2);
            for (const [index, row] of restored.entries()) {
                expect(originals.map((chat) => chat.seq)).not.toContain(row.seq);
                expect(row).toEqual({
                    seq: row.seq,
                    id: originals[index].id,
                    revision: originals[index].revision,
                    chatSeq: row.seq,
                    summaryRevision: originals[index].revision,
                    text: JSON.stringify({ name: `Saved ${row.id}`, fmIndex: 4, pinned: true }),
                });
                expect(store.chatSummary("c", row.id)).toEqual({
                    characterId: "c",
                    id: row.id,
                    revision: store.chatRevision("c", row.id),
                    name: `Saved ${row.id}`,
                    fmIndex: 4,
                    pinned: true,
                });
            }
            expect(db.prepare("SELECT COUNT(*) AS count FROM chatSummaries").get()).toEqual({ count: 2 });
        } finally {
            db.close();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("restores chats, messages, order, and fences from a snapshot under a new epoch, and refuses old-epoch and old-token writes", async () => {
        const s = await defaultServer();
        const tokens = await seedChats(s);
        const before = await readAll(s);
        const snapshot = await s.context.snapshots.snapshotNow();
        // Move on: remove and append in `k`, delete `k2` through the trash.
        const edited = await batch(s, {
            chats: [
                group("k", tokens.chat, [
                    { op: "remove", ids: ["a"] },
                    { op: "append", messages: [m("n", "N")], anchor: { end: true } },
                ]),
            ],
        });
        await s.deleteChat("c", "k2", tokens.chat2);
        expect((await readAll(s)).chats.map((c) => c.id)).toEqual(["k"]);
        const oldEpoch = s.epoch;

        const res = await restore(s, snapshot.id);
        expect(res.status).toBe(200);
        const { epoch } = (await res.json()) as { epoch: string };
        expect(await s.readEpoch()).toBe(epoch);
        const after = await readAll(s);
        expect(after.epoch).toBe(epoch);
        expect(content(after)).toEqual(content(before));
        for (const token of [...after.chats.map((c) => c.revision), ...after.chatOrders.map((o) => o.revision)]) {
            expect(token.startsWith(`${epoch}:`)).toBe(true);
        }
        // A write based on the old epoch is a 412; with the new epoch, an old token is a 409.
        const stale = await s.json(
            "/api/resources/batch",
            { chats: [group("k", tokens.chat, [{ op: "setText", id: "a", text: "x" }])] },
            {},
            oldEpoch,
        );
        expect(stale.status).toBe(412);
        expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch });
        const k = after.chats.find((c) => c.id === "k")!.revision;
        const oldToken = await s.json("/api/resources/batch", {
            chats: [group("k", edited.chats[0].revision, [{ op: "remove", ids: ["a", "b"] }])],
            chatOrders: [{ characterId: "c", baseRevision: tokens.order, ids: ["k", "k2"] }],
        });
        expect(oldToken.status).toBe(409);
        expect(((await oldToken.json()) as ResourceBatchConflictBody).conflicts).toEqual([
            { kind: "chat", characterId: "c", id: "k", revision: k },
            { kind: "chatOrder", characterId: "c", revision: after.chatOrders[0].revision },
        ]);
        // The open generation continues where the snapshot left it: seq 1 is a duplicate, seq 2 lands.
        const continued = await batch(s, {
            chats: [
                group("k", k, [
                    { op: "setText", id: "b", text: "late", generation: { id: "g", seq: 1 } },
                    { op: "setText", id: "b", text: "continued", generation: { id: "g", seq: 2, final: true } },
                ]),
            ],
        });
        expect(continued.chats[0].checkpoints).toEqual(["duplicate", "applied"]);
        expect((await readAll(s)).chats.find((c) => c.id === "k")!.data.message.map((x) => x.data)).toEqual([
            "A",
            "continued",
        ]);
        // The safety snapshot holds the pre-restore chats.
        const backups = await listBackups(s);
        const safety = reader.readSnapshot(path.join(backupsDir(s), `${backups[0].id}.sqlite`));
        expect(safety.chats.map((c) => c.id)).toEqual(["k"]);
        expect(safety.messages.map((x) => x.id)).toEqual(["b", "n"]);
    });

    it("carries chats, messages, order, and fences through export and import", async () => {
        const source = await defaultServer();
        await seedChats(source);
        const expected = await readAll(source);
        const archive = await exportArchive(source);
        const records = parseArchive(archive);
        const extracted = path.join(source.rootDir, "extracted.sqlite");
        writeFileSync(extracted, records[1].data);
        const snapshot = reader.readSnapshot(extracted);
        expect(snapshot.chats.map((c) => [c.id, c.revision])).toEqual([
            ["k", 3],
            ["k2", 1],
        ]);
        expect(
            snapshot.messages.map((x) => [x.id, x.position, x.generationId, x.generationSeq, x.generationFinal]),
        ).toEqual([
            ["a", 0, null, null, null],
            ["b", 1, "g", 1, 0],
            ["x", 0, null, null, null],
        ]);
        expect(snapshot.chatOrders).toEqual([{ characterId: "c", revision: 3, ids: '["k2","k"]' }]);

        const target = await defaultServer();
        await target.create("characters", "z", character("z"));
        await batch(target, { chats: [group("zc", null, [{ op: "create", chat: {} }], "z")] });
        const res = await importArchive(target, archive);
        expect(res.status).toBe(200);
        await target.readEpoch();
        const imported = await readAll(target);
        expect(content(imported)).toEqual(content(expected));
        const k = imported.chats.find((c) => c.id === "k")!.revision;
        const continued = await batch(target, {
            chats: [group("k", k, [{ op: "setText", id: "b", text: "x", generation: { id: "g", seq: 2 } }])],
        });
        expect(continued.chats[0].checkpoints).toEqual(["applied"]);
        // The target's previous chats are in its safety snapshot only.
        const backups = await listBackups(target);
        expect(
            reader.readSnapshot(path.join(backupsDir(target), `${backups[0].id}.sqlite`)).chats.map((c) => c.id),
        ).toEqual(["zc"]);
    });

    it("refuses a schema-version-1 database inside a manifest-version-2 archive, and at startup with a message naming the file", async () => {
        const s = await defaultServer();
        const revision = await s.create("characters", "a", character("a"));
        const epoch = s.epoch;
        const v1 = path.join(s.rootDir, "v1.sqlite");
        const db = new DatabaseSync(v1);
        db.exec("PRAGMA user_version = 1; CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;");
        db.close();
        // The manifest is version 2 (the archive format); the database inside is schema version 1.
        const refused = await importArchive(s, archiveOf(readFileSync(v1), { "assets/x": "X" }));
        expect(refused.status).toBe(400);
        expect(await refused.json()).toEqual({ error: "Unsupported resource database version 1" });
        expect(assetFiles(s)).toEqual([]);
        expect(await s.readEpoch()).toBe(epoch);
        expect(await (await s.get("characters", "a")).json()).toEqual({ epoch, revision, data: stored("a") });

        const rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-server-v1-"));
        try {
            mkdirSync(path.join(rootDir, "dist"));
            writeFileSync(path.join(rootDir, "dist", "index.html"), TEST_INDEX_HTML);
            mkdirSync(path.join(rootDir, "save", "data"), { recursive: true });
            const file = path.join(rootDir, "save", "data", "resources.sqlite");
            const old = new DatabaseSync(file);
            old.exec("PRAGMA user_version = 1");
            old.close();
            expect(() => createTestServer({ rootDir })).toThrow(
                `${file} holds resource database version 1 (characters with their chats inside), which this server ` +
                    "no longer reads. It is disposable alpha data: move it away or delete it and restart to begin " +
                    "with an empty database.",
            );
        } finally {
            rmSync(rootDir, { recursive: true, force: true });
        }
    });

    it("refuses a schema-version-2 database (a root record) as an archive, as a snapshot, and at startup; a fresh store is version 4", async () => {
        // The `root` kind is gone, so a version-2 file (whose tables are those of
        // version 3) is refused everywhere a database enters, without touching the live data.
        const s = await defaultServer();
        const revision = await s.create("characters", "a", character("a"));
        const epoch = s.epoch;
        const live = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
        expect(live.prepare("PRAGMA user_version").get()).toEqual({ user_version: 4 });
        live.close();

        const v2 = path.join(s.rootDir, "v2.sqlite");
        const db = new DatabaseSync(v2);
        db.exec(`
            PRAGMA user_version = 2;
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
            CREATE TABLE resources (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
                revision INTEGER NOT NULL, schemaVersion INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE (kind, id)) STRICT;
            ${CHAT_TABLES_SQL}
            INSERT INTO meta (key, value) VALUES ('epoch', 'e');
            INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES ('root', 'main', 1, 1, '{"username":"u"}');`);
        db.close();
        const bytes = readFileSync(v2);

        const refused = await importArchive(s, archiveOf(bytes, { "assets/x": "X" }));
        expect(refused.status).toBe(400);
        expect(await refused.json()).toEqual({ error: "Unsupported resource database version 2" });
        expect(assetFiles(s)).toEqual([]);
        expect(await s.readEpoch()).toBe(epoch);
        expect(await (await s.get("characters", "a")).json()).toEqual({ epoch, revision, data: stored("a") });

        const snapshot = "resources-20300101T000000000Z-00000004";
        writeFileSync(path.join(backupsDir(s), `${snapshot}.sqlite`), bytes);
        const before = await listBackups(s);
        expect(before.map((b) => b.id)).toEqual([snapshot]);
        const rejected = await restore(s, snapshot);
        expect(rejected.status).toBe(400);
        expect(await rejected.json()).toEqual({ error: "Unsupported resource database version 2" });
        expect(await listBackups(s)).toEqual(before);
        expect(await s.readEpoch()).toBe(epoch);
        expect(await (await s.get("characters", "a")).json()).toEqual({ epoch, revision, data: stored("a") });
        // The `root` kind is gone: nothing could restore such a record into the live store.
        const noRoot = await s.readKinds("root");
        expect(noRoot.status).toBe(400);
        expect(await noRoot.json()).toEqual({ error: "Unknown resource kind: root" });
        expect((await s.put("characters", "b", { baseRevision: null, data: character("b") })).status).toBe(200);

        const rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-server-v2-"));
        try {
            mkdirSync(path.join(rootDir, "dist"));
            writeFileSync(path.join(rootDir, "dist", "index.html"), TEST_INDEX_HTML);
            mkdirSync(path.join(rootDir, "save", "data"), { recursive: true });
            const file = path.join(rootDir, "save", "data", "resources.sqlite");
            writeFileSync(file, bytes);
            expect(() => createTestServer({ rootDir })).toThrow(
                `${file} holds resource database version 2 (settings in one root record), which ` +
                    "this server no longer reads. It is disposable alpha data: move it away or delete it and " +
                    "restart to begin with an empty database.",
            );
            // The file is left as it was: its version and its root record.
            const untouched = new DatabaseSync(file, { readOnly: true });
            expect(untouched.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 });
            expect(untouched.prepare("SELECT kind, id, data FROM resources").all()).toEqual([
                { kind: "root", id: "main", data: '{"username":"u"}' },
            ]);
            untouched.close();
        } finally {
            rmSync(rootDir, { recursive: true, force: true });
        }
    });
});

describe("checkpoints and memory in backups", () => {
    async function checkpointServer(
        label = "Saved",
        beforeStart?: (store: ResourceStore, savePath: string, lock: GenerationLock) => void | Promise<void>,
    ) {
        const rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-checkpoint-backups-"));
        const savePath = path.join(rootDir, "save");
        mkdirSync(path.join(rootDir, "dist"));
        writeFileSync(path.join(rootDir, "dist", "index.html"), TEST_INDEX_HTML);
        mkdirSync(path.join(savePath, "server"), { recursive: true });
        writeFileSync(path.join(savePath, "server", "password"), "pw");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const lock = createGenerationLock();
        const store = createResourceStore({
            file: path.join(savePath, "data", "resources.sqlite"),
            kinds,
            guard: lock,
        });
        try {
            store.put(kinds.get("characters")!, "c", character("c", { image: "assets/profile.png" }), null);
            const chat: Chat = {
                id: "k",
                name: "K",
                note: `${label} note`,
                localLore: [],
                fmIndex: -1,
                sdData: "assets/checkpoint-only.png",
                message: [
                    { data: `${label}, "quoted"\n한글 😀`, role: "user", chatId: "a", time: 17 },
                    { chatId: "b", role: "char", data: "{{img::assets/checkpoint-only.png}}", disabled: false },
                ],
            };
            store.applyChanges({
                chats: [
                    { characterId: "c", chatId: "discarded", baseRevision: null, ops: [{ op: "create", chat: {} }] },
                ],
            });
            store.applyChanges({
                chats: [{ characterId: "c", chatId: "k", baseRevision: null, ops: [{ op: "create", chat }] }],
            });
            // Deleted once `k` exists: the gap stays before `k`'s seq.
            deleteChatThroughTrash(store, "c", "discarded");
            const checkpoint = store.checkpoints.save("c", "k", label, "manual")!;
            const policy = { autoEvery: 3, autoKeep: 4, lastAutoTurns: 11 };
            store.checkpoints.writePolicy("c", "k", policy);
            // The asset is referenced only by the saved checkpoint, not the live chat or resource records.
            store.applyChanges({
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: store.chatRevision("c", "k"),
                        ops: [
                            { op: "meta", set: { note: "Current note" }, unset: ["sdData"] },
                            { op: "setText", id: "a", text: "Current question" },
                            { op: "setText", id: "b", text: "Current answer" },
                        ],
                    },
                ],
            });
            const expected = { chat, checkpoint, policy };
            await beforeStart?.(store, savePath, lock);
            store.close();
            return { s: await defaultServer({ rootDir }), expected };
        } catch (error) {
            store.close();
            rmSync(rootDir, { recursive: true, force: true });
            throw error;
        }
    }

    function expectCheckpoint(
        store: ResourceStore,
        expected: Awaited<ReturnType<typeof checkpointServer>>["expected"],
    ) {
        expect(store.checkpoints.list("c", "k")?.map((item) => item.id)).toEqual([expected.checkpoint.id]);
        const composed = store.checkpoints.compose("c", "k", expected.checkpoint.id);
        expect(composed).toEqual(expected.chat);
        expect(store.checkpoints.readPolicy("c", "k")).toEqual(expected.policy);
    }

    async function expectSavedMemory(s: ResourceTestClient, expected: ReturnType<typeof memoryRecords>) {
        await s.context.dispose();
        const store = createResourceStore({
            file: path.join(s.savePath, "data", "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        try {
            const contents = store.memory.readContents("c", "k")!;
            expect(contents.revision).toMatch(/:1$/);
            for (const kind of memoryKinds) {
                expect(contents[kind].map((record) => record.id)).toEqual(expected[kind].map((record) => record.id));
                for (const record of expected[kind]) {
                    expect(store.memory.readRecord("c", "k", kind, record.id)).toEqual({
                        revision: contents.revision,
                        data: kind === "events" ? { ...record, createdRevision: 1 } : record,
                    });
                }
            }
        } finally {
            store.close();
        }
    }

    it("restores the stored summary through a version-2 archive and starts a new memory write history", async () => {
        const target = { characterId: "c", chatId: "k" };
        let baseRevision!: string;
        const { s } = await checkpointServer("Saved", (store, _savePath, lock) => {
            baseRevision = store.chatRevision("c", "k")!;
            lock.addToken("summary-job");
            store.applyChanges(
                {
                    chats: [{ ...target, baseRevision, ops: [{ op: "meta", set: { supaMemoryData: "Job summary" } }] }],
                },
                { jobToken: "summary-job" },
            );
            lock.endJob("summary-job");
        });
        const edit = (baseRevision: string) => ({
            chats: [{ ...target, baseRevision, ops: [{ op: "meta", set: { supaMemoryData: "Manual summary" } }] }],
        });
        const refused = await s.json("/api/resources/batch", edit(baseRevision));
        expect(refused.status).toBe(200);
        expect(await refused.json()).toMatchObject({ chats: [{ memoryRefused: true }] });

        const stampedFields = () => {
            const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
            try {
                return db.prepare("SELECT field FROM chatMemoryWrites").all();
            } finally {
                db.close();
            }
        };
        expect(stampedFields()).toEqual([{ field: "supaMemoryData" }]);
        const archive = await exportArchive(s);
        const epoch = s.epoch;
        expect((await importArchive(s, archive)).status).toBe(200);
        expect(await s.readEpoch()).not.toBe(epoch);
        expect(stampedFields()).toEqual([]);
        const read = async () => {
            const response = await s.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] });
            expect(response.status).toBe(200);
            return ((await response.json()) as { chats: ChatRecord[] }).chats[0];
        };
        const restored = await read();
        expect(restored.data?.supaMemoryData).toBe("Job summary");
        expect(
            (
                await s.json("/api/resources/batch", {
                    chats: [
                        {
                            ...target,
                            baseRevision: restored.revision,
                            ops: [{ op: "meta", set: { note: "Newer note" } }],
                        },
                    ],
                })
            ).status,
        ).toBe(200);
        expect((await s.json("/api/resources/batch", edit(baseRevision), {}, epoch)).status).toBe(412);
        const written = await s.json("/api/resources/batch", edit(restored.revision!));
        expect(written.status).toBe(200);
        expect((await read()).data).toMatchObject({ note: "Newer note", supaMemoryData: "Manual summary" });
    });

    it("restores structured memory rows through the snapshot restore route", async () => {
        const snapshotId = "resources-20260101T000000000Z-12345678";
        const saved = memoryRecords(["z", "a"]);
        const { s } = await checkpointServer("Saved", async (store, savePath) => {
            writeMemory(store, "c", "k", saved);
            mkdirSync(path.join(savePath, "backups"));
            await store.backupTo(path.join(savePath, "backups", `${snapshotId}.sqlite`));
            writeMemory(store, "c", "k", memoryRecords(["z", "live-only"], "After snapshot"));
        });
        const result = await restore(s, snapshotId);
        expect(result.status, await result.clone().text()).toBe(200);
        await expectSavedMemory(s, saved);
    });

    it("carries structured memory rows through archive export and version-2 import routes", async () => {
        const saved = memoryRecords(["z", "a"]);
        const { s: source } = await checkpointServer("Source", async (store) => {
            writeMemory(store, "c", "k", saved);
        });
        const archive = await exportArchive(source);
        const manifest = parseArchive(archive).find((record) => record.name === "manifest.json")!;
        expect(JSON.parse(manifest.data.toString("utf8"))).toMatchObject({ version: 2 });
        const { s: target } = await checkpointServer("Target", async (store) => {
            writeMemory(store, "c", "k", memoryRecords(["live-only"]));
        });
        const result = await importArchive(target, archive);
        expect(result.status, await result.clone().text()).toBe(200);
        await expectSavedMemory(target, saved);
    });

    it.each(["snapshot", "archive"])(
        "refuses crafted memory with 400 through the %s route without replacing live rows",
        async (mode) => {
            const snapshotId = "resources-20260101T000000000Z-12345678";
            const saved = memoryRecords(["z", "a"]);
            const { s } = await checkpointServer("Saved", async (store, savePath) => {
                writeMemory(store, "c", "k", saved);
                mkdirSync(path.join(savePath, "backups"));
                const file = path.join(savePath, "backups", `${snapshotId}.sqlite`);
                await store.backupTo(file);
                const db = new DatabaseSync(file);
                try {
                    // The distinct physical ids conceal a duplicate record id until validation parses data.
                    db.exec("UPDATE memory_events SET data = json_set(data, '$.id', 'z') WHERE id = 'a'");
                } finally {
                    db.close();
                }
            });
            const epoch = s.epoch;
            const result =
                mode === "snapshot"
                    ? await restore(s, snapshotId)
                    : await importArchive(s, archiveOf(readFileSync(path.join(backupsDir(s), `${snapshotId}.sqlite`))));
            expect(result.status, await result.clone().text()).toBe(400);
            expect(((await result.json()) as { error: string }).error).toMatch(/memory_events|duplicate/);
            expect(await s.readEpoch()).toBe(epoch);
            expect((await listBackups(s)).map((item) => item.id)).toEqual([snapshotId]);
            await expectSavedMemory(s, saved);
        },
    );

    it.each(["full", "partial"])(
        "round-trips checkpoints and policies through a %s archive with the selected assets",
        async (mode) => {
            const { s: source, expected } = await checkpointServer();
            expect((await writeAsset(source, "assets/profile.png", "PROFILE")).status).toBe(200);
            expect((await writeAsset(source, "assets/checkpoint-only.png", "CHECKPOINT")).status).toBe(200);
            const archive = await exportArchive(source, mode === "partial" ? { partial: true } : {});
            const records = parseArchive(archive);
            const selected =
                mode === "partial" ? ["assets/profile.png"] : ["assets/checkpoint-only.png", "assets/profile.png"];
            expect(records.map((record) => record.name)).toEqual(["manifest.json", "resources.sqlite", ...selected]);
            expect(JSON.parse(records[0].data.toString("utf8"))).toMatchObject({
                partial: mode === "partial",
                assets: selected,
                missing: [],
            });

            const { s: target, expected: previous } = await checkpointServer("Target only", async (store) => {
                store.checkpoints.writePolicy("c", "k", { autoEvery: 99, autoKeep: 19, lastAutoTurns: 99 });
            });
            const result = await importArchive(target, archive);
            expect(result.status, await result.clone().text()).toBe(200);
            expect(await readAsset(target, "assets/profile.png")).toBe("PROFILE");
            expect(await readAsset(target, "assets/checkpoint-only.png")).toBe(mode === "partial" ? "" : "CHECKPOINT");
            await target.context.dispose();
            const restored = createResourceStore({
                file: path.join(target.savePath, "data", "resources.sqlite"),
                kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            });
            try {
                expectCheckpoint(restored, expected);
                expect(restored.checkpoints.compose("c", "k", previous.checkpoint.id)).toBeNull();
            } finally {
                restored.close();
            }
        },
    );

    it("restores the internal backup's checkpoints and policy and keeps later checkpoints in the safety snapshot", async () => {
        const snapshotId = "resources-20260101T000000000Z-12345678";
        const laterPolicy = { autoEvery: 23, autoKeep: 8, lastAutoTurns: 31 };
        let laterId = "";
        const { s, expected } = await checkpointServer("Saved", async (store, savePath) => {
            mkdirSync(path.join(savePath, "backups"));
            await store.backupTo(path.join(savePath, "backups", `${snapshotId}.sqlite`));
            laterId = store.checkpoints.save("c", "k", "After backup", "auto")!.id;
            store.checkpoints.writePolicy("c", "k", laterPolicy);
        });
        const laterChat = {
            ...expected.chat,
            note: "Current note",
            message: [
                { ...expected.chat.message[0], data: "Current question" },
                { ...expected.chat.message[1], data: "Current answer" },
            ],
        };
        delete laterChat.sdData;

        const result = await restore(s, snapshotId);
        expect(result.status, await result.clone().text()).toBe(200);
        const backups = await listBackups(s);
        expect(backups).toHaveLength(2);
        const safety = backups.find((item) => item.id !== snapshotId)!;
        await s.context.dispose();
        const restored = createResourceStore({
            file: path.join(s.savePath, "data", "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        try {
            expectCheckpoint(restored, expected);
            expect(restored.checkpoints.compose("c", "k", laterId)).toBeNull();
        } finally {
            restored.close();
        }
        const safetyStore = createResourceStore({
            file: path.join(backupsDir(s), `${safety.id}.sqlite`),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        try {
            expect(safetyStore.checkpoints.list("c", "k")?.map((item) => item.id)).toEqual([
                laterId,
                expected.checkpoint.id,
            ]);
            expect(safetyStore.checkpoints.compose("c", "k", laterId)).toEqual(laterChat);
            expect(safetyStore.checkpoints.readPolicy("c", "k")).toEqual(laterPolicy);
        } finally {
            safetyStore.close();
        }
    });
});
