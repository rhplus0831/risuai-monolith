// @vitest-environment node
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { MessageChannel, type Worker, type WorkerOptions } from "node:worker_threads";
import { expect, it, onTestFinished, vi } from "vitest";
import type { DataHealthRepairResult, DataHealthReport } from "../../../shared/dataHealth.ts";
import * as changeFeed from "../data/changeFeed.ts";
import { diskWithFree } from "./assetSweepFixtures.ts";
import { createResourceTestClient, json, type ResourceTestClient } from "./testSupport.ts";

const healthWorker = vi.hoisted(() => ({
    start: undefined as ((worker: typeof Worker, entry: string | URL, options?: WorkerOptions) => Worker) | undefined,
}));
vi.mock("node:worker_threads", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:worker_threads")>();
    return {
        ...actual,
        Worker: new Proxy(actual.Worker, {
            construct(Worker, [entry, options]: [string | URL, WorkerOptions?]) {
                if (healthWorker.start && String(entry).endsWith("/dataHealthWorker.ts")) {
                    return healthWorker.start(Worker, entry, options);
                }
                return new Worker(entry, options);
            },
        }),
    };
});
vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return { ...actual, lstatSync: vi.fn(actual.lstatSync) };
});

const scanPath = "/api/storage/health/scan";
const repairPath = "/api/storage/health/repair";
const repair = { actions: ["remove_orphan_chats", "repair_chat_orders"] };

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
}

async function fixture(onTestFinished: (cleanup: () => void | Promise<void>) => void, free = Number.MAX_SAFE_INTEGER) {
    const capture = vi.spyOn(changeFeed, "createChangeFeed");
    onTestFinished(() => capture.mockRestore());
    const server = await createResourceTestClient({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
    onTestFinished(server.close);
    const feed = capture.mock.results[0].value as changeFeed.ChangeFeed;
    capture.mockRestore();
    const db = new DatabaseSync(path.join(server.savePath, "data", "resources.sqlite"));
    onTestFinished(() => db.close());
    const frames: changeFeed.ChangeFeedEvent[] = [];
    onTestFinished(feed.subscribe((frame) => frames.push(frame)));
    return { server, db, frames };
}

// Write inconsistent rows directly, as the public resource APIs prevent creating them.
function seedFindings(db: DatabaseSync, savePath: string) {
    const write = db.prepare(
        "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES (?, ?, 1, 1, ?) " +
            "ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data",
    );
    write.run("characters", "c", JSON.stringify({ chaId: "c", image: "assets/missing-record.png" }));
    write.run("characterOrder", "main", JSON.stringify(["missing-top", { data: ["c", "missing-folder"] }]));
    write.run("inlays", "missing", JSON.stringify({ asset: "assets/missing-inlay.png" }));
    write.run("inlays", "empty", JSON.stringify({ asset: "assets/empty.png" }));
    write.run("pluginStorage", "main", JSON.stringify({ _ownedPluginStorage: { "removed\u0000key": "value" } }));
    mkdirSync(path.join(savePath, "assets"), { recursive: true });
    writeFileSync(path.join(savePath, "assets", "empty.png"), "");

    db.exec(`
        INSERT INTO chats (characterId, id, revision, schemaVersion)
            VALUES ('c', 'live', 1, 1), ('gone', 'orphan', 1, 1);
        INSERT INTO chatMetadata (chatSeq, meta) SELECT seq, '{}' FROM chats;
        INSERT INTO chatOrders (characterId, revision, ids)
            VALUES ('c', 1, '["dangling"]'), ('gone', 1, '["orphan"]');
        INSERT INTO chatSummaries (chatSeq, revision, text)
            SELECT seq, 1, '{}' FROM chats;
        INSERT INTO chatMemoryWrites (chatSeq, field, revision)
            SELECT seq, 'hypaV3Data', 1 FROM chats;
    `);
}

function contents(db: DatabaseSync) {
    return Object.fromEntries(
        [
            "resources",
            "chats",
            "chatMetadata",
            "chatOrders",
            "chatSummaries",
            "chatMemoryWrites",
            "changes",
            "meta",
        ].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]),
    );
}

async function scan(server: ResourceTestClient) {
    const response = await server.request(scanPath, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as DataHealthReport;
}

function holdAssetCheck(asset: string) {
    const { port1, port2 } = new MessageChannel();
    const reachedAsset = deferred();
    port1.once("message", () => reachedAsset.resolve());
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const releaseAsset = () => {
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
    };
    // Pause the real worker after it has started reading, without changing its scan implementation.
    const preload = `
        import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        import { workerData } from "node:worker_threads";
        const { asset, gate, ready } = workerData.testAssetCheck;
        const lstat = fs.lstatSync;
        fs.lstatSync = (file, options) => {
            if (file === asset) {
                ready.postMessage("reached asset");
                Atomics.wait(gate, 0, 0);
            }
            return lstat(file, options);
        };
        syncBuiltinESMExports();
    `;
    const allowExit = deferred();
    const terminating = vi.fn();
    healthWorker.start = (Worker, entry, options) => {
        healthWorker.start = undefined;
        const data: unknown = options?.workerData;
        if (data === null || typeof data !== "object") throw new Error("Missing scan worker data");
        const worker = new Worker(entry, {
            ...options,
            workerData: { ...data, testAssetCheck: { asset, gate, ready: port2 } },
            transferList: [...(options?.transferList ?? []), port2],
            execArgv: [
                ...(options?.execArgv ?? process.execArgv),
                "--import",
                `data:text/javascript,${encodeURIComponent(preload)}`,
            ],
        });
        const terminate = worker.terminate.bind(worker);
        vi.spyOn(worker, "terminate").mockImplementation(async () => {
            terminating();
            await allowExit.promise;
            return terminate();
        });
        return worker;
    };
    const release = () => {
        releaseAsset();
        allowExit.resolve();
    };
    onTestFinished(() => {
        healthWorker.start = undefined;
        release();
        port1.close();
        port2.close();
    });
    return { reachedAsset: reachedAsset.promise, terminating, release };
}

it("reports no findings for a clean store", async ({ onTestFinished }) => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    const response = await server.request(scanPath, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    expect(await response.json()).toMatchObject({
        epoch: server.epoch,
        integrity: "ok",
        totalFindings: 0,
        categories: [],
        findings: [],
        truncated: false,
    });
});

it("finds orphaned records, broken order entries, and missing or empty asset files", async ({ onTestFinished }) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);

    const report = await scan(server);
    expect(report).toMatchObject({ integrity: "ok", totalFindings: 10, truncated: false });
    expect(report.findings.map(({ code, id, detail }) => [code, id, detail])).toEqual(
        expect.arrayContaining([
            ["orphan_chat", "orphan", "gone"],
            ["orphan_chat_order", "gone", "gone"],
            ["dangling_chat_order_entry", "c", "dangling"],
            ["missing_chat_order_entry", "c", "live"],
            ["dangling_character_order_entry", "main", "missing-top"],
            ["dangling_character_order_entry", "main", "missing-folder"],
            ["missing_inlay_asset", "missing", "assets/missing-inlay.png"],
            ["missing_inlay_asset", "empty", "assets/empty.png"],
            ["missing_record_asset", "c", "assets/missing-record.png"],
            ["orphan_owned_plugin_storage", "main", "removed\u0000key"],
        ]),
    );
    expect(report.categories).toContainEqual({
        code: "missing_inlay_asset",
        count: 2,
        severity: "error",
        repairAction: null,
    });
});

it.each(["scan", "repair"] as const)("checks referenced assets off the serving thread during %s", async (action) => {
    const server = await createResourceTestClient({
        assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) },
    });
    onTestFinished(server.close);
    const key = "assets/missing.png";
    await server.create("characters", "c", { chaId: "c", image: key });
    const stat = vi.mocked(lstatSync);
    stat.mockClear();
    let report: DataHealthReport;
    if (action === "scan") {
        report = await scan(server);
    } else {
        const response = await server.json(repairPath, { actions: ["repair_chat_orders"] });
        expect(response.status).toBe(200);
        report = ((await response.json()) as DataHealthRepairResult).report;
    }
    expect(report.totalFindings).toBe(1);
    expect(report.findings).toMatchObject([{ code: "missing_record_asset", detail: key }]);
    expect(stat.mock.calls.filter(([file]) => String(file) === path.join(server.savePath, key))).toEqual([]);
});

it("serves health checks and refuses another scan while the worker reads a single database snapshot", async ({
    onTestFinished,
}) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const held = holdAssetCheck(path.join(server.savePath, "assets/missing-record.png"));
    const first = scan(server);
    try {
        expect(await Promise.race([held.reachedAsset.then(() => true), first.then(() => false)])).toBe(true);
        expect((await server.app.request("/health")).status).toBe(200);
        const concurrent = await server.request(scanPath, { method: "POST" });
        expect(concurrent.status).toBe(409);
        expect(await concurrent.json()).toEqual({ error: "DataHealthScanBusy" });
        db.prepare("UPDATE resources SET data = '{}' WHERE kind = 'pluginStorage' AND id = 'main'").run();
    } finally {
        held.release();
        await first;
    }
    expect((await first).findings).toContainEqual(expect.objectContaining({ code: "orphan_owned_plugin_storage" }));
    expect((await scan(server)).findings.map(({ code }) => code)).not.toContain("orphan_owned_plugin_storage");
});

it.each(["scan disconnect", "repair disconnect", "shutdown"] as const)(
    "holds the scan slot until its worker stops after %s",
    async (end) => {
        const { server, db } = await fixture(onTestFinished);
        seedFindings(db, server.savePath);
        const held = holdAssetCheck(path.join(server.savePath, "assets/missing-record.png"));
        const abort = new AbortController();
        const repairScan = end === "repair disconnect";
        const first = repairScan
            ? server.json(repairPath, repair, { signal: abort.signal })
            : server.request(scanPath, { method: "POST", signal: abort.signal });
        const settled = vi.fn();
        const response = first.then((result) => {
            settled();
            return result;
        });
        const orphan = db.prepare("SELECT id FROM chats WHERE id = 'orphan'");
        const disposed = vi.fn<() => void>();
        let disposing: Promise<void> | undefined;
        try {
            expect(await Promise.race([held.reachedAsset.then(() => true), response.then(() => false)])).toBe(true);
            if (repairScan) expect(orphan.get()).toBeUndefined();
            if (end === "shutdown") {
                server.context.beginShutdown();
                disposing = server.context.dispose().then(disposed);
            } else {
                abort.abort();
            }
            expect(held.terminating).toHaveBeenCalledOnce();
            if (end === "shutdown") {
                await nextTurn();
                expect(disposed).not.toHaveBeenCalled();
            } else {
                const competing = await server.request(scanPath, { method: "POST" });
                expect(competing.status).toBe(409);
                expect(await competing.json()).toEqual({ error: "DataHealthScanBusy" });
            }
            expect(settled).not.toHaveBeenCalled();
        } finally {
            held.release();
            await response;
            await disposing;
        }
        expect((await response).status).toBe(end === "shutdown" ? 503 : 400);
        if (end !== "shutdown") {
            expect((await scan(server)).integrity).toBe("ok");
            if (repairScan) expect(orphan.get()).toBeUndefined();
        }
    },
);

it("checks JWT and epoch on both routes and rejects invalid repair actions", async ({ onTestFinished }) => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    for (const url of [scanPath, repairPath]) {
        const unauthorized = await server.app.request(url, json(repair));
        expect([400, 401]).toContain(unauthorized.status);
        expect(await unauthorized.json()).toEqual({ error: "No auth header" });
        const stale = await server.json(url, repair, {}, "stale-epoch");
        expect(stale.status).toBe(412);
        expect(await stale.json()).toEqual({ error: "EpochMismatch", epoch: server.epoch });
    }
    for (const actions of [[], ["unknown"], ["remove_orphan_chats", "remove_orphan_chats"]]) {
        expect((await server.json(repairPath, { actions })).status).toBe(400);
    }
    expect(await server.context.snapshots.list()).toEqual([]);
});

it("refuses repair during generation and both routes during maintenance or shutdown", async ({ onTestFinished }) => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    const live = vi.spyOn(server.context.generationJobs, "live").mockReturnValue(1);
    try {
        expect((await server.json(repairPath, repair)).status).toBe(409);
        expect((await scan(server)).totalFindings).toBe(0);
    } finally {
        live.mockRestore();
    }
    await server.context.snapshots.withMaintenance(async () => {
        for (const url of [scanPath, repairPath]) {
            const response = await server.json(url, repair);
            expect(response.status).toBe(503);
            expect(response.headers.get("retry-after")).toBe("5");
        }
    });
    expect(await server.context.snapshots.list()).toEqual([]);
    server.context.beginShutdown();
    for (const url of [scanPath, repairPath]) {
        expect((await server.json(url, repair)).status).toBe(503);
    }
});

it("snapshots the original rows, commits only selected repairs, and publishes their changes", async ({
    onTestFinished,
}) => {
    const { server, db, frames } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const before = contents(db);
    const initial = await scan(server);

    const response = await server.json(repairPath, repair);
    expect(response.status).toBe(200);
    const answer = (await response.json()) as DataHealthRepairResult;
    expect(answer.repaired).toEqual({ remove_orphan_chats: 1, repair_chat_orders: 2 });
    expect(answer.report).toMatchObject({
        epoch: server.epoch,
        totalFindings: 7,
        findings: initial.findings.filter(({ repairAction }) => !repair.actions.includes(repairAction ?? "")),
    });
    expect(await server.context.snapshots.list()).toEqual([
        expect.objectContaining({ id: answer.snapshotId, label: "Before data health repair" }),
    ]);
    const snapshot = new DatabaseSync(path.join(server.savePath, "backups", `${answer.snapshotId}.sqlite`), {
        readOnly: true,
    });
    onTestFinished(() => snapshot.close());
    const preserved = contents(snapshot);
    for (const table of ["chats", "chatMetadata", "chatOrders", "chatSummaries", "chatMemoryWrites"]) {
        expect(preserved[table]).toEqual(before[table]);
    }

    for (const table of ["chatMetadata", "chatSummaries", "chatMemoryWrites"]) {
        expect(db.prepare(`SELECT chats.id FROM ${table} LEFT JOIN chats ON chats.seq = chatSeq`).all()).toEqual([
            { id: "live" },
        ]);
    }
    expect(db.prepare("SELECT id FROM chats").all()).toEqual([{ id: "live" }]);
    expect(db.prepare("SELECT ids FROM chatOrders WHERE characterId = 'c'").get()).toEqual({ ids: '["live"]' });
    expect(frames).toEqual([
        expect.objectContaining({
            type: "change",
            epoch: server.epoch,
            changes: expect.objectContaining({
                chats: [{ characterId: "gone", id: "orphan", revision: null }],
                chatOrders: [{ characterId: "c", revision: expect.any(String) }],
            }),
        }),
    ]);
});

it("leaves the store untouched if the safety snapshot runs out of space", async ({ onTestFinished }) => {
    const { server, db, frames } = await fixture(onTestFinished, 0);
    seedFindings(db, server.savePath);
    const before = contents(db);

    expect((await server.json(repairPath, repair)).status).toBe(507);
    expect(await server.context.snapshots.list()).toEqual([]);
    expect(contents(db)).toEqual(before);
    expect(frames).toEqual([]);
});

it("refuses oversized scan bodies and preserves active trashTime 0 characterOrder entries", async ({
    onTestFinished,
}) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const write = db.prepare(
        "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES (?, ?, 1, 1, ?) " +
            "ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data",
    );
    write.run("characters", "zero-top", JSON.stringify({ chaId: "zero-top", trashTime: 0 }));
    write.run("characters", "zero-folder", JSON.stringify({ chaId: "zero-folder", trashTime: 0 }));
    write.run(
        "characterOrder",
        "main",
        JSON.stringify(["zero-top", "missing-top", { data: ["c", "zero-folder", "missing-folder"] }]),
    );

    const oversized = await server.json(scanPath, { padding: "x".repeat(20 * 1024) });
    expect(oversized.status).toBe(413);
    const oversizedDeclared = await server.request(scanPath, {
        method: "POST",
        headers: { "content-length": String(101 * 1024 * 1024) },
        body: "x",
    });
    expect(oversizedDeclared.status).toBe(413);

    const orderReport = await scan(server);
    expect(
        orderReport.findings
            .filter(({ code }) => code === "dangling_character_order_entry")
            .map(({ detail }) => detail),
    ).toEqual(["missing-top", "missing-folder"]);

    const repairOrder = await server.json(repairPath, { actions: ["repair_character_order"] });
    expect(repairOrder.status).toBe(200);
    expect(
        JSON.parse(
            (db.prepare("SELECT data FROM resources WHERE kind = 'characterOrder'").get() as { data: string }).data,
        ),
    ).toEqual(["zero-top", { data: ["c", "zero-folder"] }]);
});

it("repairs orders without decoding character bodies on the writer and keeps invalid legacy marks active", async ({
    onTestFinished,
}) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const insert = db.prepare(
        "INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES ('characters', ?, 1, 1, ?)",
    );
    const marks = { trashed: 1, flag: true, text: "1", negative: -1, large: 1e18 };
    for (const [chaId, trashTime] of Object.entries(marks)) insert.run(chaId, JSON.stringify({ chaId, trashTime }));
    db.prepare("UPDATE resources SET data = ? WHERE kind = 'characterOrder'").run(
        JSON.stringify(["c", { data: [...Object.keys(marks), "c"] }]),
    );
    const initial = await scan(server);
    expect(
        initial.findings.filter(({ code }) => code === "dangling_character_order_entry").map(({ detail }) => detail),
    ).toEqual(["trashed", "c"]);
    const cards = new Set(
        db
            .prepare("SELECT data FROM resources WHERE kind = 'characters'")
            .all()
            .map((row) => row.data),
    );
    const parse = vi.spyOn(JSON, "parse");
    onTestFinished(() => parse.mockRestore());
    const response = await server.json(repairPath, {
        actions: [
            "remove_orphan_chat_orders",
            "repair_character_order",
            "prune_orphan_plugin_storage",
            ...repair.actions,
        ],
    });
    const parses = parse.mock.calls.filter(([text]) => cards.has(text)).length;
    parse.mockRestore();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
        repaired: {
            remove_orphan_chat_orders: 1,
            repair_character_order: 2,
            prune_orphan_plugin_storage: 1,
            remove_orphan_chats: 1,
            repair_chat_orders: 2,
        },
        report: { totalFindings: 3 },
    });
    expect(db.prepare("SELECT data FROM resources WHERE kind = 'characterOrder'").get()).toEqual({
        data: JSON.stringify(["c", { data: ["flag", "text", "negative", "large"] }]),
    });
    expect(parses).toBe(0);
});

it("refuses repair when a concurrent write lands while creating the safety snapshot", async ({ onTestFinished }) => {
    const { server, db, frames } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const snapshotNow = server.context.snapshots.snapshotNow.bind(server.context.snapshots);
    const spy = vi.spyOn(server.context.snapshots, "snapshotNow").mockImplementation(async (options) => {
        const snapshot = await snapshotNow(options);
        const put = await server.put("plugins", "main", {
            baseRevision: null,
            data: [{ name: "concurrent-plug", script: "", version: "3.0", enabled: false }],
        });
        expect(put.status).toBe(200);
        return snapshot;
    });
    onTestFinished(() => spy.mockRestore());

    const response = await server.json(repairPath, { actions: ["prune_orphan_plugin_storage"] });
    expect(response.status).toBe(409);
    const stored = JSON.parse(
        (db.prepare("SELECT data FROM resources WHERE kind = 'pluginStorage'").get() as { data: string }).data,
    ) as { _ownedPluginStorage?: Record<string, unknown> };
    expect(stored._ownedPluginStorage).toEqual({ "removed\u0000key": "value" });
    expect(
        frames.some(
            (frame) => frame.type === "change" && frame.changes.resources.some((r) => r.kind === "pluginStorage"),
        ),
    ).toBe(false);
});

it("refuses a concurrent repair without scheduling a second safety snapshot", async ({ onTestFinished }) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const entered = deferred();
    const release = deferred();
    const snapshotNow = server.context.snapshots.snapshotNow.bind(server.context.snapshots);
    const snapshot = vi.spyOn(server.context.snapshots, "snapshotNow").mockImplementationOnce(async (options) => {
        entered.resolve();
        await release.promise;
        return snapshotNow(options);
    });
    onTestFinished(() => snapshot.mockRestore());

    const first = server.json(repairPath, repair);
    try {
        await entered.promise;
        const second = await server.json(repairPath, repair);
        expect.soft(second.status).toBe(409);
        expect.soft(await second.json()).toEqual({ error: "Another data health repair is already running" });
        expect(snapshot).toHaveBeenCalledTimes(1);
    } finally {
        release.resolve();
        await first;
    }
    expect((await first).status).toBe(200);
    expect(await server.context.snapshots.list()).toHaveLength(1);
});

it("cancels an aborted repair while its safety snapshot is queued", async ({ onTestFinished }) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const before = contents(db);
    const queued = deferred();
    const release = deferred();
    const blocking = server.context.snapshots.exclusive(() => release.promise);
    const snapshotNow = server.context.snapshots.snapshotNow.bind(server.context.snapshots);
    const snapshot = vi.spyOn(server.context.snapshots, "snapshotNow").mockImplementation((options) => {
        const pending = snapshotNow(options);
        queued.resolve();
        return pending;
    });
    onTestFinished(() => snapshot.mockRestore());
    const controller = new AbortController();
    const pending = server.json(repairPath, repair, { signal: controller.signal });
    try {
        await queued.promise;
        controller.abort();
    } finally {
        release.resolve();
        await blocking;
    }
    const response = await pending;
    expect.soft(response.status).toBe(400);
    expect.soft(await response.json()).toEqual({ error: "The repair request was aborted" });
    expect.soft(await server.context.snapshots.list()).toEqual([]);
    expect(contents(db)).toEqual(before);
});

it("cancels an aborted repair before mutating rows even after the safety snapshot finishes", async ({
    onTestFinished,
}) => {
    const { server, db } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const before = contents(db);
    const controller = new AbortController();
    const snapshotNow = server.context.snapshots.snapshotNow.bind(server.context.snapshots);
    const snapshot = vi.spyOn(server.context.snapshots, "snapshotNow").mockImplementationOnce(async (options) => {
        const saved = await snapshotNow(options);
        controller.abort();
        return saved;
    });
    onTestFinished(() => snapshot.mockRestore());

    const response = await server.json(repairPath, repair, { signal: controller.signal });
    expect.soft(response.status).toBe(400);
    expect.soft(await response.json()).toEqual({ error: "The repair request was aborted" });
    expect(await server.context.snapshots.list()).toHaveLength(1);
    expect(contents(db)).toEqual(before);
});

it("rolls back the whole repair and publishes nothing if a later selected action fails", async ({ onTestFinished }) => {
    const { server, db, frames } = await fixture(onTestFinished);
    seedFindings(db, server.savePath);
    const before = contents(db);
    db.exec(`
        CREATE TRIGGER refuse_order BEFORE UPDATE ON chatOrders
        BEGIN SELECT RAISE(ABORT, 'test refused order update'); END;
    `);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
        expect((await server.json(repairPath, repair)).status).toBe(500);
        expect(log.mock.calls.flat().map(String).join(" ")).toContain("test refused order update");
    } finally {
        log.mockRestore();
    }
    expect(contents(db)).toEqual(before);
    expect(frames).toEqual([]);
});

it("treats trashed chats as valid chatOrders members and restores a snapshot after order repair", async ({
    onTestFinished,
}) => {
    const { server, db } = await fixture(onTestFinished);
    const created = await server.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c" } }],
        chats: [
            {
                characterId: "c",
                chatId: "active",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "Active" } }],
            },
            {
                characterId: "c",
                chatId: "trashed",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "Trashed" } }],
            },
        ],
    });
    expect(created.status).toBe(200);
    const { chats } = (await created.json()) as { chats: { id: string; revision: string }[] };
    const trashedRevision = chats.find((entry) => entry.id === "trashed")!.revision;
    const trashedResponse = await server.chatTrash("trash", {
        characterId: "c",
        chatId: "trashed",
        revision: trashedRevision,
    });
    expect(trashedResponse.status).toBe(200);

    const cleanReport = await scan(server);
    expect(cleanReport.totalFindings).toBe(0);
    expect(cleanReport.findings).toEqual([]);

    // Inject an unrelated dangling id so repair_chat_orders runs while a trashed chat is present.
    db.prepare("UPDATE chatOrders SET ids = ? WHERE characterId = 'c'").run(
        JSON.stringify(["active", "trashed", "dangling"]),
    );
    const beforeRepair = await scan(server);
    expect(beforeRepair.findings).toEqual([
        expect.objectContaining({ code: "dangling_chat_order_entry", detail: "dangling" }),
    ]);
    const repaired = await server.json(repairPath, { actions: ["repair_chat_orders"] });
    expect(repaired.status).toBe(200);
    const orderRow = db.prepare("SELECT ids FROM chatOrders WHERE characterId = 'c'").get() as { ids: string };
    expect(JSON.parse(orderRow.ids)).toEqual(["active", "trashed"]);
    expect((await scan(server)).totalFindings).toBe(0);

    const snapshot = await server.context.snapshots.snapshotNow({ label: "With trashed chat" });
    const restored = await server.request(`/api/backups/${snapshot.id}/restore`, { method: "POST" });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
    await server.readEpoch();
    const readBack = await server.json("/api/resources/read", {
        chats: [
            { characterId: "c", id: "active" },
            { characterId: "c", id: "trashed" },
        ],
    });
    expect(readBack.status).toBe(200);
    const rows = ((await readBack.json()) as { chats: { id: string; trashedAt: number | null }[] }).chats;
    expect(rows.find((entry) => entry.id === "active")?.trashedAt).toBeNull();
    expect(typeof rows.find((entry) => entry.id === "trashed")?.trashedAt).toBe("number");
});

it("recovers a missing trashed chat id in chatOrders so snapshots validate again", async ({ onTestFinished }) => {
    const { server, db } = await fixture(onTestFinished);
    const created = await server.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c" } }],
        chats: [
            {
                characterId: "c",
                chatId: "active",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "Active" } }],
            },
            {
                characterId: "c",
                chatId: "trashed",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "Trashed" } }],
            },
        ],
    });
    expect(created.status).toBe(200);
    const { chats } = (await created.json()) as { chats: { id: string; revision: string }[] };
    const trashedRevision = chats.find((entry) => entry.id === "trashed")!.revision;
    expect(
        (await server.chatTrash("trash", { characterId: "c", chatId: "trashed", revision: trashedRevision })).status,
    ).toBe(200);

    // Simulate a store previously shortened by removing the trashed id from chatOrders.
    db.prepare("UPDATE chatOrders SET ids = ? WHERE characterId = 'c'").run(JSON.stringify(["active"]));
    const scanReport = await scan(server);
    expect(scanReport.findings).toEqual([
        expect.objectContaining({
            code: "missing_chat_order_entry",
            repairAction: "repair_chat_orders",
            detail: "trashed",
        }),
    ]);

    expect((await server.json(repairPath, { actions: ["repair_chat_orders"] })).status).toBe(200);
    const orderRow = db.prepare("SELECT ids FROM chatOrders WHERE characterId = 'c'").get() as { ids: string };
    expect(JSON.parse(orderRow.ids)).toEqual(["active", "trashed"]);
    expect((await scan(server)).totalFindings).toBe(0);

    const snapshot = await server.context.snapshots.snapshotNow();
    const restored = await server.request(`/api/backups/${snapshot.id}/restore`, { method: "POST" });
    expect(restored.status, JSON.stringify(await restored.clone().json())).toBe(200);
});
