// @vitest-environment node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import type { DataHealthRepairResult, DataHealthReport } from "../../../shared/dataHealth.ts";
import * as changeFeed from "../data/changeFeed.ts";
import { diskWithFree } from "./assetSweepFixtures.ts";
import { createResourceTestClient, json, type ResourceTestClient } from "./testSupport.ts";

const scanPath = "/api/storage/health/scan";
const repairPath = "/api/storage/health/repair";
const repair = { actions: ["remove_orphan_chats", "repair_chat_orders"] };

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
        INSERT INTO chats (characterId, id, revision, schemaVersion, meta)
            VALUES ('c', 'live', 1, 1, '{}'), ('gone', 'orphan', 1, 1, '{}');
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
        ["resources", "chats", "chatOrders", "chatSummaries", "chatMemoryWrites", "changes", "meta"].map((table) => [
            table,
            db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
        ]),
    );
}

async function scan(server: ResourceTestClient) {
    const response = await server.request(scanPath, { method: "POST" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()) as DataHealthReport;
}

it("reports no findings for a clean store", async ({ onTestFinished }) => {
    const server = await createResourceTestClient();
    onTestFinished(server.close);
    expect(await scan(server)).toMatchObject({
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
    for (const table of ["chats", "chatOrders", "chatSummaries", "chatMemoryWrites"]) {
        expect(preserved[table]).toEqual(before[table]);
    }

    for (const table of ["chatSummaries", "chatMemoryWrites"]) {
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
