// @vitest-environment node
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { CHARACTER_TRASH_RETENTION_MS } from "../../../shared/characters.ts";
import { CHAT_TABLES_SQL } from "../data/chatStore.ts";
import { ResourceValidationError } from "../data/resourceStore.ts";
import { diskNeeded, diskWithFree, liveBytes } from "./assetSweepFixtures.ts";
import {
    archiveOf,
    assetFiles,
    backupsDir,
    character,
    createBackupHarness,
    databaseBytes,
    defer,
    duringMaintenance,
    expectNoStagedRebuild,
    importArchive,
    listBackups,
    manifestOf,
    readAsset,
    restore,
    type Snapshot,
    seedStagedRebuild,
    stored,
    tmpDir,
    writeAsset,
    writtenRows,
} from "./backupsHarness.ts";
import { buildArchive, hex, testRestoreRunner, type ResourceTestClient } from "./testSupport.ts";
import { readSnapshot } from "./stagedRestore.ts";

const { defaultServer } = createBackupHarness();

type Stored = { epoch: string; revision: string; data: unknown };

const removeAsset = (s: ResourceTestClient, key: string) =>
    s.request("/api/remove", { headers: { "file-path": hex(key) } });

async function expectAdmission(entered: Promise<void>, request: Promise<Response>, step: string) {
    const early = await Promise.race([entered, request]);
    if (early) throw new Error(`Received HTTP ${early.status} before ${step}`);
}

/** Each request authenticates asynchronously. Observe the real queue insertion before continuing. */
function queueRestore(s: ResourceTestClient, id: string) {
    const queued = defer();
    const { snapshots } = s.context;
    const track = snapshots.track.bind(snapshots);
    const observer = vi.spyOn(snapshots, "track").mockImplementationOnce(<T>(start: () => Promise<T>) => {
        const pending = track(start);
        queued.resolve();
        return pending;
    });
    const response = restore(s, id);
    const admitted = expectAdmission(queued.promise, response, "restore queue admission");
    return { response, admitted: admitted.finally(() => observer.mockRestore()) };
}

describe("GET /api/backups", () => {
    it("lists the completed snapshots newest first and requires auth", async () => {
        const s = await defaultServer();
        expect(await listBackups(s)).toEqual([]);
        // A snapshot's name and `createdAt` come from the clock: the second one is taken a second later.
        vi.useFakeTimers({ toFake: ["Date"] });
        const first = await s.context.snapshots.snapshotNow();
        vi.setSystemTime(Date.now() + 1_000);
        const second = await s.context.snapshots.snapshotNow();
        writeFileSync(path.join(backupsDir(s), ".resources-20300101T000000000Z-01234567.sqlite.tmp"), "x");
        writeFileSync(path.join(backupsDir(s), "resources.sqlite"), "x");
        const res = await s.request("/api/backups");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.json()).toEqual({ items: [second, first] });
        expect((await s.app.request("/api/backups")).status).toBe(400);
    });
});

describe("snapshot controls", () => {
    it("takes labeled unpinned snapshots and refuses a manual snapshot on short disk", async () => {
        let free = Number.MAX_SAFE_INTEGER;
        const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2030-01-01"));
        const taken = await s.json("/api/backups/snapshot", { label: "Before import" });
        expect(taken.status).toBe(200);
        const { snapshot } = (await taken.json()) as { snapshot: Snapshot };
        expect(snapshot).toMatchObject({ pinned: false, label: "Before import" });
        expect(await listBackups(s)).toEqual([
            expect.objectContaining({ id: snapshot.id, pinned: false, label: "Before import" }),
        ]);
        const files = readdirSync(backupsDir(s));
        vi.setSystemTime(new Date("2030-01-02"));
        free = 0;
        expect((await s.json("/api/backups/snapshot", { label: "Cannot fit" })).status).toBe(507);
        expect(readdirSync(backupsDir(s))).toEqual(files);
        expect((await listBackups(s)).map(({ id }) => id)).toEqual([snapshot.id]);
    });

    it("patches only supplied metadata, rejects invalid bodies, and protects pinned snapshots from deletion", async () => {
        const s = await defaultServer();
        const snapshot = await s.context.snapshots.snapshotNow({ label: "Original" });
        const url = `/api/backups/${snapshot.id}`;
        const patch = (body: unknown) => s.json(url, body, { method: "PATCH" });
        expect((await patch({ pinned: true })).status).toBe(200);
        expect(await listBackups(s)).toEqual([
            expect.objectContaining({ id: snapshot.id, pinned: true, label: "Original" }),
        ]);
        const renamed = await patch({ label: "Renamed" });
        expect(renamed.status).toBe(200);
        expect(await renamed.json()).toMatchObject({ snapshot: { id: snapshot.id, pinned: true, label: "Renamed" } });
        expect((await s.request(url, { method: "DELETE" })).status).toBe(409);
        expect(readdirSync(backupsDir(s))).toContain(`${snapshot.id}.sqlite`);
        for (const body of [null, [], { pinned: "true" }, { label: 7 }, { unknown: true }]) {
            expect((await patch(body)).status, JSON.stringify(body)).toBe(400);
        }
        expect(await listBackups(s)).toEqual([
            expect.objectContaining({ id: snapshot.id, pinned: true, label: "Renamed" }),
        ]);
        expect((await s.json("/api/backups/missing", { label: "Unknown" }, { method: "PATCH" })).status).toBe(404);
        const unpinned = await patch({ pinned: false });
        expect(unpinned.status).toBe(200);
        expect(await unpinned.json()).toMatchObject({ snapshot: { pinned: false, label: "Renamed" } });
        expect((await s.request(url, { method: "DELETE" })).status).toBe(200);
        expect(await listBackups(s)).toEqual([]);
        expect((await s.request(url, { method: "DELETE" })).status).toBe(404);
    });

    it("refuses the twenty-first pin with 409 and permits it after another snapshot is unpinned", async () => {
        const s = await defaultServer();
        // Metadata controls only need listed files; no database copies or restore validation are involved.
        const ids = Array.from(
            { length: 21 },
            (_, i) => `resources-20300101T000000000Z-${i.toString(16).padStart(8, "0")}`,
        );
        for (const id of ids) writeFileSync(path.join(backupsDir(s), `${id}.sqlite`), "snapshot");
        const patch = (id: string, pinned: boolean) => s.json(`/api/backups/${id}`, { pinned }, { method: "PATCH" });
        for (const id of ids.slice(0, 20)) expect((await patch(id, true)).status).toBe(200);
        expect((await patch(ids[20], true)).status).toBe(409);
        expect(await listBackups(s)).toContainEqual(expect.objectContaining({ id: ids[20], pinned: false }));
        expect((await patch(ids[0], false)).status).toBe(200);
        expect((await patch(ids[20], true)).status).toBe(200);
        expect(await listBackups(s)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ id: ids[0], pinned: false }),
                ...ids.slice(1).map((id) => expect.objectContaining({ id, pinned: true })),
            ]),
        );
    });
});

describe("POST /api/backups/:id/restore", () => {
    it("discards unfinished rebuilds and staged rows on snapshot restore and reports only nonzero omissions", async () => {
        const s = await defaultServer();
        const file = seedStagedRebuild(s);
        const snapshot = await s.context.snapshots.snapshotNow();
        const response = await restore(s, snapshot.id);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ omittedStagedRebuilds: 1 });
        expectNoStagedRebuild(file);
        await s.readEpoch();
        const clean = await s.context.snapshots.snapshotNow();
        const cleanResponse = await restore(s, clean.id);
        expect(cleanResponse.status).toBe(200);
        expect(await cleanResponse.json()).not.toHaveProperty("omittedStagedRebuilds");
    });

    it("gives restored character trash a fresh server retention window while preserving active zero and archived groups", async () => {
        const oldTime = 2_000_000_000_000;
        const restoreTime = oldTime + 10 * CHARACTER_TRASH_RETENTION_MS;
        vi.useFakeTimers({ toFake: ["Date"], now: oldTime });
        const s = await defaultServer();
        await s.create("characters", "trash", character("trash", { trashTime: 1 }));
        await s.create("characters", "active", character("active", { trashTime: 0 }));
        await s.create("characters", "group", {
            chaId: "group",
            type: "group",
            name: "Archived",
            characters: ["trash", "active"],
            characterTalks: [0.7, 0.3],
            customField: "keep",
        });
        const groupBefore = (await (await s.get("characters", "group")).json()) as { data: unknown };
        const snapshot = await s.context.snapshots.snapshotNow();
        vi.setSystemTime(restoreTime);
        expect((await restore(s, snapshot.id)).status).toBe(200);
        await s.readEpoch();
        expect(await (await s.get("characters", "trash")).json()).toMatchObject({ data: { trashTime: restoreTime } });
        expect(await (await s.get("characters", "active")).json()).toMatchObject({ data: { trashTime: 0 } });
        expect(await (await s.get("characters", "group")).json()).toMatchObject({ data: groupBefore.data });
        await s.context.characterTrashPurge.run();
        expect((await s.get("characters", "trash")).status).toBe(200);
        vi.setSystemTime(restoreTime + CHARACTER_TRASH_RETENTION_MS + 1);
        await s.context.characterTrashPurge.run();
        expect((await s.get("characters", "trash")).status).toBe(404);
        expect((await s.get("characters", "active")).status).toBe(200);
        expect(await (await s.get("characters", "group")).json()).toMatchObject({ data: groupBefore.data });
    });

    it("replaces every resource with the snapshot under a new epoch, after a safety snapshot", async () => {
        const s = await defaultServer();
        const a = await s.create("characters", "a", character("a"));
        // `pluginStorage`: a singleton the store does not materialize, so the test's own write is a create.
        await s.create("pluginStorage", "main", { note: "before" });
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2030-01-01"));
        const snapshot = await s.context.snapshots.snapshotNow({ label: "At snapshot time" });
        await s.context.snapshots.setPinned(snapshot.id, { pinned: true, label: "Keep after restore" });
        const pinsBefore = readFileSync(path.join(backupsDir(s), "pins.json"), "utf8");
        vi.setSystemTime(new Date("2030-01-02"));
        await s.put("characters", "a", { baseRevision: a, data: character("a", { name: "changed" }) });
        await s.create("characters", "b", character("b"));
        const oldEpoch = s.epoch;

        const res = await restore(s, snapshot.id);
        expect(res.status).toBe(200);
        const { epoch } = (await res.json()) as { epoch: string };
        expect(epoch).not.toBe(oldEpoch);
        expect(await s.readEpoch()).toBe(epoch);
        const backups = await listBackups(s);
        expect(backups).toHaveLength(2);
        expect(backups[1]).toEqual({ ...snapshot, pinned: true, label: "Keep after restore" });
        expect(readFileSync(path.join(backupsDir(s), "pins.json"), "utf8")).toBe(pinsBefore);
        // The safety snapshot holds the state from just before the restore.
        expect(
            writtenRows(readSnapshot(path.join(backupsDir(s), `${backups[0].id}.sqlite`)).rows).map(
                (r) => `${r.kind}/${r.id}`,
            ),
        ).toEqual(["characters/a", "pluginStorage/main", "characters/b"]);

        const characters = (await (await s.list("characters")).json()) as { items: (Stored & { id: string })[] };
        expect(characters.items.map((c) => [c.id, c.data])).toEqual([["a", stored("a")]]);
        expect(characters.items[0].revision.startsWith(`${epoch}:`)).toBe(true);
        expect(await (await s.get("pluginStorage", "main")).json()).toMatchObject({ data: { note: "before" } });

        // Every mutation based on the old epoch is refused, including a create; the old tokens are stale.
        const oldEpochResponses = [
            await s.put("characters", "a", { baseRevision: a, data: character("a") }, oldEpoch),
            await s.put("characters", "new", { baseRevision: null, data: character("new") }, oldEpoch),
            await s.remove("characters", "a", `?baseRevision=${a}`, oldEpoch),
            await s.batch([{ kind: "characters", id: "new", baseRevision: null, data: character("new") }], oldEpoch),
            await restore(s, snapshot.id, oldEpoch),
        ];
        for (const res of oldEpochResponses) {
            expect(res.status).toBe(412);
            expect(await res.json()).toEqual({ error: "EpochMismatch", epoch });
        }
        const stale = await s.put("characters", "a", { baseRevision: a, data: character("a") });
        expect(stale.status).toBe(409);
        expect(await stale.json()).toEqual({ error: "Revision conflict", revision: characters.items[0].revision });
        expect((await s.put("characters", "new", { baseRevision: null, data: character("new") })).status).toBe(200);
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    // Backup days, trash days, backup size in MB (0 is no limit) and request log entries.
    it.each([
        { snapshot: [30, 400, 2048, 5000], inForce: [365, 90, 0, 2000], after: [365, 400, 0, 5000] },
        { snapshot: [3650, 7, 0, 1000], inForce: [365, 90, 8192, 2000], after: [3650, 90, 0, 2000] },
    ])("keeps the longer of each deletion limit when $snapshot is restored over $inForce", async (limits) => {
        const s = await defaultServer();
        const fields = ([days, trash, maxMb, requests]: number[]) => ({
            ui: { chatHistoryDays: days, chatTrashDays: trash, chatHistoryMaxMb: maxMb },
            providers: { requestHistoryLimit: requests },
        });
        const read = async (kind: string) => (await (await s.get(kind, "main")).json()) as Stored;
        const save = async (kind: string, changed: Record<string, unknown>) => {
            const { revision, data } = await read(kind);
            const body = { baseRevision: revision, data: { ...(data as object), ...changed } };
            expect((await s.put(kind, "main", body)).status).toBe(200);
        };
        await save("ui", { ...fields(limits.snapshot).ui, zoomsize: 90 });
        await save("providers", fields(limits.snapshot).providers);
        const snapshot = await s.context.snapshots.snapshotNow();
        await save("ui", { ...fields(limits.inForce).ui, zoomsize: 110 });
        await save("providers", fields(limits.inForce).providers);

        expect((await restore(s, snapshot.id)).status).toBe(200);
        await s.readEpoch();
        // Every other setting is the snapshot's.
        expect((await read("ui")).data).toMatchObject({ ...fields(limits.after).ui, zoomsize: 90 });
        expect((await read("providers")).data).toMatchObject(fields(limits.after).providers);
    });

    it("answers 404 for ids that are not listed snapshots and 412 for a wrong epoch, without touching anything", async () => {
        const s = await defaultServer();
        await s.create("characters", "a", character("a"));
        const snapshot = await s.context.snapshots.snapshotNow();
        writeFileSync(path.join(backupsDir(s), ".resources-20300101T000000000Z-01234567.sqlite.tmp"), "x");
        for (const id of [
            "nope",
            "resources-20300101T000000000Z-01234567",
            `${snapshot.id}.sqlite`,
            encodeURIComponent("../data/resources"),
            encodeURIComponent(`../backups/${snapshot.id}`),
        ]) {
            const res = await restore(s, id);
            expect(res.status, id).toBe(404);
            expect(await res.json(), id).toEqual({ error: "Snapshot not found" });
        }
        for (const epoch of [null, "", "00000000-0000-4000-8000-000000000000"]) {
            const res = await restore(s, snapshot.id, epoch);
            expect(res.status, String(epoch)).toBe(412);
            expect(await res.json(), String(epoch)).toEqual({ error: "EpochMismatch", epoch: s.epoch });
        }
        expect((await s.app.request(`/api/backups/${snapshot.id}/restore`, { method: "POST" })).status).toBe(400);
        expect(await listBackups(s)).toEqual([snapshot]);
        expect(await s.readEpoch()).toBe(s.epoch);
    });

    it("refuses an invalid snapshot file with 400 and leaves the data, epoch, and snapshots untouched", async () => {
        const s = await defaultServer();
        const revision = await s.create("characters", "a", character("a"));
        const epoch = s.epoch;
        const garbage = "resources-20300101T000000000Z-00000001";
        writeFileSync(path.join(backupsDir(s), `${garbage}.sqlite`), "garbage that is not a database file at all");
        const badRow = "resources-20300101T000000000Z-00000002";
        const db = new DatabaseSync(path.join(backupsDir(s), `${badRow}.sqlite`));
        db.exec(`
            PRAGMA user_version = 4;
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
            CREATE TABLE resources (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
                revision INTEGER NOT NULL, schemaVersion INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE (kind, id)) STRICT;
            ${CHAT_TABLES_SQL}
            INSERT INTO meta (key, value) VALUES ('epoch', 'e');
            INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES ('characters', 'x', 1, 1, '{"chaId":"y"}');`);
        db.close();
        // A version-1 database (schema version 1: characters with their chats inside) is a listed
        // snapshot too, and is refused by its version.
        const v1 = "resources-20300101T000000000Z-00000003";
        const old = new DatabaseSync(path.join(backupsDir(s), `${v1}.sqlite`));
        old.exec("PRAGMA user_version = 1; CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;");
        old.close();
        const before = await listBackups(s);
        expect(before.map((b) => b.id)).toEqual([v1, badRow, garbage]);

        const notResource = await restore(s, garbage);
        expect(notResource.status).toBe(400);
        expect(await notResource.json()).toEqual({ error: "Not a resource database" });
        const rejectedRow = await restore(s, badRow);
        expect(rejectedRow.status).toBe(400);
        expect(await rejectedRow.json()).toEqual({ error: "row 1: character.chaId must equal the resource id" });
        const rejectedVersion = await restore(s, v1);
        expect(rejectedVersion.status).toBe(400);
        expect(await rejectedVersion.json()).toEqual({ error: "Unsupported resource database version 1" });

        expect(await listBackups(s)).toEqual(before);
        expect(await s.readEpoch()).toBe(epoch);
        expect(await (await s.get("characters", "a")).json()).toEqual({ epoch, revision, data: stored("a") });
        expect((await s.put("characters", "b", { baseRevision: null, data: character("b") })).status).toBe(200);
    });

    it("refuses a restore queued behind another one with 412 before taking its safety snapshot", async ({ signal }) => {
        const s = await defaultServer();
        await s.create("characters", "a", character("a"));
        const snapshot = await s.context.snapshots.snapshotNow();
        const holding = defer(signal);
        const lock = s.context.snapshots.exclusive(() => holding.promise);
        let first: ReturnType<typeof queueRestore>;
        let second: ReturnType<typeof queueRestore>;
        try {
            first = queueRestore(s, snapshot.id);
            await first.admitted;
            second = queueRestore(s, snapshot.id);
            await second.admitted;
        } finally {
            holding.resolve();
            await lock;
        }
        expect((await first.response).status).toBe(200);
        const stale = await second.response;
        expect(stale.status).toBe(412);
        expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch: await s.readEpoch() });
        // One safety snapshot: the first restore's.
        expect(await listBackups(s)).toHaveLength(2);
    });
});

describe("maintenance", () => {
    it("answers 503 with Retry-After for resource and storage mutations while a restore or import holds the files, reads stay open", async ({
        signal,
    }) => {
        const s = await defaultServer();
        const revision = await s.create("characters", "a", character("a"));
        await writeAsset(s, "assets/x.png", "png");
        const { queuedExport, queuedRestoring } = await duringMaintenance(s, signal, async () => {
            const closed = [
                await s.put("characters", "a", { baseRevision: revision, data: character("a", { n: 1 }) }),
                await s.put("characters", "b", { baseRevision: null, data: character("b") }),
                await s.remove("characters", "a", `?baseRevision=${revision}`),
                await s.batch([{ kind: "characters", id: "b", baseRevision: null, data: character("b") }]),
                await writeAsset(s, "assets/y.png", "png"),
                await removeAsset(s, "assets/x.png"),
            ];
            for (const res of closed) {
                expect(res.status, res.url).toBe(503);
                expect(res.headers.get("retry-after"), res.url).toBe("5");
                expect(await res.json(), res.url).toEqual({ error: "Maintenance in progress" });
            }
            expect((await s.get("characters", "a")).status).toBe(200);
            expect((await s.readKinds("characters")).status).toBe(200);
            expect(await readAsset(s, "assets/x.png")).toBe("png");
            expect((await s.request("/api/list")).status).toBe(200);
            expect((await s.request("/api/backups")).status).toBe(200);
            // Even a missing source must queue behind maintenance. Response cleanup can outlast
            // the stage lookup, so check that both operations are still waiting.
            const staging = defer();
            const stageCopy = s.context.snapshots.stageCopy;
            let copy!: Promise<boolean>;
            vi.spyOn(s.context.snapshots, "stageCopy").mockImplementationOnce((...args) => {
                copy = stageCopy(...args);
                staging.resolve();
                return copy;
            });
            const queuedExport = s.json("/api/backups/export", {});
            const queuedRestoring = restore(s, "resources-20300101T000000000Z-01234567");
            await expectAdmission(staging.promise, queuedRestoring, "snapshot staging");
            expect(await Promise.race([copy, queuedRestoring, nextTurn("queued")])).toBe("queued");
            return { queuedExport, queuedRestoring };
        });

        expect((await queuedRestoring).status).toBe(404);
        const exported = await queuedExport;
        expect(exported.status).toBe(200);
        await exported.arrayBuffer();
        expect((await s.put("characters", "b", { baseRevision: null, data: character("b") })).status).toBe(200);
        expect((await writeAsset(s, "assets/y.png", "png")).status).toBe(200);
        expect((await removeAsset(s, "assets/x.png")).status).toBe(200);
        expect(await (await s.get("characters", "a")).json()).toEqual({
            epoch: s.epoch,
            revision,
            data: stored("a"),
        });
    });

    it("lets an asset removal admitted before a restore finish before the restore runs", async ({ signal }) => {
        const s = await defaultServer();
        await writeAsset(s, "assets/keep", "blob");
        await s.create("inlays", "keep", { name: "keep", ext: "png", type: "image", asset: "assets/keep" });
        const snapshot = await s.context.snapshots.snapshotNow();

        const original = fs.rm;
        const entered = defer();
        const release = defer(signal);
        // The order the removal's file deletion and the restore's maintenance body really ran in.
        const order: string[] = [];
        vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
            const held = String(target).endsWith(`${path.sep}assets${path.sep}keep`);
            if (held) {
                entered.resolve();
                await release.promise;
            }
            await original.call(fs, target, options);
            if (held) {
                order.push("removed");
            }
        });
        const withMaintenance = s.context.snapshots.withMaintenance;
        vi.spyOn(s.context.snapshots, "withMaintenance").mockImplementation((fn) =>
            withMaintenance((tools) => {
                order.push("restore");
                return fn(tools);
            }),
        );
        // This listener runs last, just before the gate closes to drain the held removal.
        const closing = defer();
        s.context.snapshots.onMaintenance(async () => closing.resolve());
        const removing = removeAsset(s, "assets/keep");
        let restoring: Promise<Response>;
        try {
            await expectAdmission(entered.promise, removing, "asset removal");
            restoring = restore(s, snapshot.id);
            await expectAdmission(
                closing.promise.then(() => nextTurn()),
                restoring,
                "maintenance gate closure",
            );
            expect(s.context.snapshots.gate.active).toBe(true);
            expect(order).toEqual([]);
            expect((await writeAsset(s, "assets/other", "x")).status).toBe(503);
            expect((await s.put("characters", "c", { baseRevision: null, data: character("c") })).status).toBe(503);
        } finally {
            release.resolve();
        }
        expect((await removing).status).toBe(200);
        expect((await restoring).status).toBe(200);
        expect(s.context.snapshots.gate.active).toBe(false);
        // The removal completed before the restore, not across it.
        expect(order).toEqual(["removed", "restore"]);
        expect(await readAsset(s, "assets/keep")).toBe("");
        expect((await writeAsset(s, "assets/other", "x")).status).toBe(200);
    });
});

describe("shutdown admission", () => {
    it("refuses restore, import, and export with 503 once dispose has begun, without starting their work", async ({
        signal,
    }) => {
        const s = await defaultServer();
        await s.create("characters", "a", character("a"));
        const snapshot = await s.context.snapshots.snapshotNow();
        const bytes = archiveOf(await databaseBytes(s), { "assets/late.png": "L" });
        const epoch = s.epoch;
        const before = await listBackups(s);
        const holding = defer(signal);
        s.context.snapshots.track(() => holding.promise);
        const disposing = s.context.dispose();

        try {
            for (const res of [
                await restore(s, snapshot.id),
                await importArchive(s, bytes),
                await s.json("/api/backups/export", {}),
            ]) {
                expect(res.status, res.url).toBe(503);
                expect(res.headers.get("retry-after"), res.url).toBe("5");
                expect(await res.json(), res.url).toEqual({ error: "The server is shutting down" });
            }
            expect(readdirSync(tmpDir(s))).toEqual([]);
            expect(assetFiles(s)).toEqual([]);
            // New resource requests, reads included, are refused too; the store stays open only for
            // the operations admitted before shutdown began.
            const refused = await s.request("/api/resources/ui", {}, epoch);
            expect(refused.status).toBe(503);
            expect(refused.headers.get("retry-after")).toBe("5");
            expect(refused.headers.get("connection")).toBe("close");
            expect((await s.request("/api/backups", {}, epoch)).status).toBe(503);
            expect(before.map((b) => b.id)).toContain(snapshot.id);
        } finally {
            holding.resolve();
            await disposing;
        }
        // Dispose waited for every admitted operation: none of the refused ones started work meanwhile.
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect(assetFiles(s)).toEqual([]);
    });
});

describe("staged restore admission", () => {
    it.each(["size", "mtime", "inode", "hash"] as const)(
        "refuses a changed staged %s before maintenance and removes its staging",
        async (changed) => {
            vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
            const runner = testRestoreRunner();
            const s = await defaultServer({
                snapshotIntervalMs: 30,
                restore: {
                    runner: async (input, options) => {
                        const report = await runner(input, options);
                        if (changed === "size") {
                            await fs.appendFile(input.output, "x");
                            report.sha256 = createHash("sha256")
                                .update(await fs.readFile(input.output))
                                .digest("hex");
                            report.mtimeMs = (await fs.lstat(input.output)).mtimeMs;
                        } else if (changed === "mtime") {
                            await fs.utimes(input.output, new Date(0), new Date(report.mtimeMs + 5000));
                        } else if (changed === "inode") {
                            await fs.copyFile(input.output, `${input.output}.replacement`);
                            await fs.rename(`${input.output}.replacement`, input.output);
                            report.mtimeMs = (await fs.lstat(input.output)).mtimeMs;
                        } else {
                            const bytes = await fs.readFile(input.output);
                            const offset = bytes.indexOf(Buffer.from("before"));
                            expect(offset).toBeGreaterThan(-1);
                            bytes.write("forged", offset);
                            await fs.writeFile(input.output, bytes);
                            report.mtimeMs = (await fs.lstat(input.output)).mtimeMs;
                        }
                        return report;
                    },
                },
            });
            try {
                await s.create("characters", "before", character("before"));
                const snapshot = await s.context.snapshots.snapshotNow();
                await s.create("characters", "live", character("live"));
                const tick = async () => {
                    vi.advanceTimersByTime(30);
                    await s.context.snapshots.exclusive(async () => {});
                };
                s.context.snapshots.start();
                await tick();
                const before = await (await s.list("characters")).json();
                const epoch = s.epoch;
                const backups = await listBackups(s);
                expect(backups).toHaveLength(2);
                let maintenance = 0;
                s.context.snapshots.onMaintenance(async () => {
                    maintenance++;
                });
                const res = await restore(s, snapshot.id);
                expect(res.status).toBe(400);
                expect(await res.json()).toEqual({ error: "Not a resource database" });
                expect(await (await s.list("characters")).json()).toEqual(before);
                expect(await s.readEpoch()).toBe(epoch);
                expect(maintenance).toBe(0);
                await tick();
                expect(await listBackups(s)).toEqual(backups);
                expect(readdirSync(tmpDir(s))).toEqual([]);
            } finally {
                await s.context.snapshots.stop();
                vi.useRealTimers();
            }
        },
    );

    it.for([false, true])(
        "queues a second validation until the first ends (first refuses: %s)",
        async (refuseFirst, { signal }) => {
            const entered = defer();
            const release = defer(signal);
            const runner = testRestoreRunner();
            let calls = 0;
            const s = await defaultServer({
                restore: {
                    runner: async (input, options) => {
                        calls++;
                        if (calls === 1) {
                            entered.resolve();
                            await release.promise;
                            if (refuseFirst) throw new ResourceValidationError("refused first source");
                        }
                        return runner(input, options);
                    },
                },
            });
            await s.create("characters", "saved", character("saved"));
            const snapshot = await s.context.snapshots.snapshotNow();
            const first = restore(s, snapshot.id);
            let second: ReturnType<typeof queueRestore>;
            try {
                await expectAdmission(entered.promise, first, "first validation");
                expect(s.context.snapshots.gate.active).toBe(false);
                second = queueRestore(s, snapshot.id);
                await second.admitted;
                expect(calls).toBe(1);
                expect(await listBackups(s)).toHaveLength(1);
            } finally {
                release.resolve();
            }
            expect((await first).status).toBe(refuseFirst ? 400 : 200);
            const result = await second.response;
            expect(result.status).toBe(refuseFirst ? 200 : 412);
            if (!refuseFirst)
                expect(await result.json()).toEqual({ error: "EpochMismatch", epoch: await s.readEpoch() });
            expect(calls).toBe(refuseFirst ? 2 : 1);
            expect(await listBackups(s)).toHaveLength(2);
            expect(readdirSync(tmpDir(s))).toEqual([]);
        },
    );

    it("runs version-2 validation through the injected runner outside maintenance", async ({ signal }) => {
        const entered = defer();
        const release = defer(signal);
        let calls = 0;
        const runner = testRestoreRunner();
        const s = await defaultServer({
            restore: {
                runner: async (input, options) => {
                    calls++;
                    entered.resolve();
                    await release.promise;
                    return runner(input, options);
                },
            },
        });
        await s.create("characters", "saved", character("saved"));
        const bytes = buildArchive([
            ["manifest.json", manifestOf([])],
            ["resources.sqlite", await databaseBytes(s)],
        ]);
        const importing = importArchive(s, bytes);
        try {
            await expectAdmission(entered.promise, importing, "import validation");
            expect(calls).toBe(1);
            expect(s.context.snapshots.gate.active).toBe(false);
            await s.create("characters", "during", character("during"));
        } finally {
            release.resolve();
        }
        expect((await importing).status).toBe(200);
        await s.readEpoch();
        expect((await s.get("characters", "saved")).status).toBe(200);
        expect((await s.get("characters", "during")).status).toBe(404);
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });
});

it.each(["initial", "fallback copy"])(
    "preflights restore %s including the live safety snapshot before allocating",
    async (step) => {
        let free = Number.MAX_SAFE_INTEGER;
        const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
        const snapshot = await s.context.snapshots.snapshotNow();
        await s.create("characters", "large-live", { chaId: "large-live", desc: "x".repeat(1024 * 1024) });
        const live = liveBytes(s.savePath);
        expect(live).toBeGreaterThan(snapshot.size);
        free = step === "initial" ? diskNeeded(2 * snapshot.size) : diskNeeded(2 * snapshot.size + live);
        const allocations: string[] = [];
        const mkdir = fs.mkdir;
        vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
            allocations.push(String(args[0]));
            return mkdir(...args);
        });
        const copy = vi.spyOn(fs, "copyFile");
        const link = vi.spyOn(fs, "link");
        if (step === "fallback copy")
            link.mockRejectedValue(Object.assign(new Error("cross-device"), { code: "EXDEV" }));
        const response = await restore(s, snapshot.id);
        expect(response.status).toBe(507);
        expect(await response.json()).toEqual({
            error: "Insufficient Storage",
            needed: diskNeeded((step === "initial" ? 2 : 3) * snapshot.size + live),
            free,
        });
        expect(copy).not.toHaveBeenCalled();
        if (step === "initial") {
            expect(link).not.toHaveBeenCalled();
            expect(allocations).toEqual([]);
        }
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect((await listBackups(s)).map((x) => x.id)).toEqual([snapshot.id]);
        expect((await s.get("characters", "large-live")).status).toBe(200);
    },
);

it("retains the restore source as a listed root through rotation and staging cleanup", async ({ signal }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01"));
    const held = defer();
    const resume = defer(signal);
    const runner = testRestoreRunner();
    const s = await defaultServer({
        restore: {
            runner: async (input, options) => {
                held.resolve();
                await resume.promise;
                return runner(input, options);
            },
        },
    });
    const source = await s.context.snapshots.snapshotNow();
    const restoring = restore(s, source.id);
    try {
        await expectAdmission(held.promise, restoring, "restore validation");
        expect((await s.request(`/api/backups/${source.id}`, { method: "DELETE" })).status).toBe(409);
        const newer: string[] = [];
        for (let i = 1; i <= 21; i++) {
            vi.setSystemTime(Date.UTC(2030, 0, 1, 0, 0, i));
            newer.push((await s.context.snapshots.snapshotNow()).id);
        }
        expect((await listBackups(s)).map((x) => x.id)).toEqual([...newer.slice(-20).reverse(), source.id]);
        const rm = fs.rm;
        let cleanupSawRoot = false;
        vi.spyOn(fs, "rm").mockImplementation(async (...args) => {
            if (String(args[0]).includes("/restore-") && args[1]?.recursive)
                cleanupSawRoot = s.context.snapshots.list().some((x) => x.id === source.id);
            return rm(...args);
        });
        resume.resolve();
        expect((await restoring).status).toBe(200);
        expect(cleanupSawRoot).toBe(true);
        vi.setSystemTime(new Date("2030-01-02"));
        await s.context.snapshots.snapshotNow();
        expect(s.context.snapshots.list().map((x) => x.id)).not.toContain(source.id);
    } finally {
        resume.resolve();
        await restoring;
    }
});
