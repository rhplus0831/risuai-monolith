// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createResourceTestClient } from "./testSupport.ts";
import { matureSweep, seedSweepAsset, startAssetSchedule, sweepClock } from "./assetSweepFixtures.ts";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import zlib from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { ASSET_LEASE_MS, ASSET_LIST_CAP } from "../../../shared/assetLifecycle.ts";
import { COMPRESS_MIN_BYTES } from "../http/compressedJson.ts";
import { createAssetLifecycle, recognize, walkJson, type AssetLifecycleOptions } from "../data/assetLifecycle.ts";
import { createChatHistoryStore, type ChatHistoryStore } from "../data/chatHistoryStore.ts";
import { takeCapture } from "./chatHistoryFixtures.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createSnapshotManager } from "../data/snapshots.ts";
import { claimInlayId } from "../http/assetLeases.ts";
import { freeBytes } from "../http/diskSpace.ts";
import { parseAssetClockOffset } from "../listenConfig.ts";
import { createExportHolds } from "../routes/backupsUpstreamExport.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";

function defer() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
}

const DAY = 86_400_000;
const NOW = Date.UTC(2030, 0, 20);
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    vi.useRealTimers();
});

function fixture(
    options: AssetLifecycleOptions &
        Pick<Parameters<typeof createAssetLifecycle>[0], "thumbnails"> & { history?: boolean } = {},
) {
    const { history: withHistory, ...lifecycleOptions } = options;
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-asset-mark-"));
    const file = path.join(dir, "data", "resources.sqlite");
    const store = createResourceStore({ file, kinds });
    const snapshots = createSnapshotManager({ store, dir: path.join(dir, "backups") });
    const db = new DatabaseSync(file);
    const holds = createExportHolds();
    let now = NOW;
    const history = withHistory
        ? createChatHistoryStore({
              file: path.join(dir, "data", "chat-history.sqlite"),
              databaseFile: file,
              now: () => now,
          })
        : undefined;
    const create = () =>
        createAssetLifecycle({
            savePath: dir,
            store,
            snapshots,
            exportHolds: holds,
            inlaysKind: kinds.get("inlays"),
            history,
            wallClock: () => now,
            monoClock: () => now,
            statfs: async () => ({ bavail: 3, bsize: 1024, blocks: 8 }),
            ...lifecycleOptions,
        });
    let lifecycle = create();
    cleanups.push(async () => {
        await lifecycle.close();
        history?.close();
        db.close();
        await snapshots.stop();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    const put = (kind: string, id: string, data: unknown) => {
        const definition = kinds.get(kind)!;
        return store.put(definition, id, data, store.get(definition, id)?.revision ?? null);
    };
    const asset = (key: string, bytes = 1, mtime = NOW - 30 * DAY) => {
        const target = resolveStorageKey(dir, key)!;
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, Buffer.alloc(bytes, 65));
        utimesSync(target, mtime / 1000, mtime / 1000);
        return target;
    };
    const ledger = () => {
        const reader = new DatabaseSync(path.join(dir, "data", "asset-lifecycle.sqlite"), { readOnly: true });
        try {
            return {
                assets: reader.prepare("SELECT key, since, bytes FROM unreferenced ORDER BY key").all(),
                inlays: reader.prepare("SELECT id, since FROM orphanInlays ORDER BY id").all(),
            };
        } finally {
            reader.close();
        }
    };
    return {
        dir,
        store,
        snapshots,
        db,
        holds,
        history,
        put,
        asset,
        ledger,
        get lifecycle() {
            return lifecycle;
        },
        setNow(value: number) {
            now = value;
        },
        async reopen() {
            await lifecycle.close();
            lifecycle = create();
        },
        chat(meta: Record<string, unknown> = {}, messages: unknown[] = []) {
            put("characters", "alice", { chaId: "alice", name: "Alice" });
            store.applyChanges({
                chats: [
                    {
                        characterId: "alice",
                        chatId: "chat",
                        baseRevision: null,
                        ops: [{ op: "create", chat: { name: "Chat", message: [], ...meta } }],
                    },
                ],
            });
            const seq = db.prepare("SELECT seq FROM chats WHERE id = 'chat'").get()!.seq;
            messages.forEach((message, i) =>
                db
                    .prepare("INSERT INTO messages (chatSeq, id, position, data) VALUES (?, ?, ?, ?)")
                    .run(seq, `m${i}`, i, JSON.stringify(message)),
            );
            return seq;
        },
    };
}

it("recognizes all three inlay syntaxes in plain text and JSON-escaped keys and values", () => {
    const ids: string[] = [];
    const tails: string[] = [];
    const sink = { inlay: (id: string) => ids.push(id), tail: (value: string) => tails.push(value) };
    const expected = ["plain-image", "legacy-image", "data-image"];
    recognize("before {{inlay::plain-image}} {{inlayed::legacy-image}} {{inlayeddata::data-image}} after", sink);
    expect(ids).toEqual(expected);
    expect(tails).toEqual([]);

    ids.length = 0;
    walkJson(
        JSON.parse(String.raw`{
        "\u007b\u007b\u0069nlay\u003a\u003aplain-image\u007d\u007d": [
            { "text": "\u007b\u007binlayed\u003a\u003alegacy-image\u007d\u007d" }
        ],
        "data": "\u007b\u007binlayeddata\u003a\u003adata-image\u007d\u007d"
    }`),
        sink,
    );
    expect(ids.sort()).toEqual([...expected].sort());
    expect(tails).toEqual([]);
});

it("rejects 20,000 unterminated inlay openings within a generous performance bound", { tags: ["slow"] }, () => {
    const ids: string[] = [];
    const sink = { inlay: (id: string) => ids.push(id), tail() {} };
    const malformed = "{{inlay::".repeat(20_000);
    recognize("{{inlay::".repeat(2_000), sink);
    const start = performance.now();
    recognize(malformed, sink);
    const elapsed = performance.now() - start;
    expect(ids).toEqual([]);
    // The regression took about 1.2 s; the linear scan is well below 50 ms.
    expect(elapsed).toBeLessThan(250);
});

it("marks decoded live text, every memory table, and named checkpoint pages without inventing disk keys", async () => {
    const f = fixture();
    const roots = new Map<string, string>();
    const key = (root: string, name = root) => {
        const value = `assets/${name}`;
        roots.set(root, value);
        f.asset(value);
        return value;
    };
    const quote = key("escaped quote", 'quote".png');
    const slash = key("escaped backslash", "back\\slash.png");
    const newline = key("escaped newline", "new\nline.png");
    const seq = f.chat(
        {
            localLore: [{ key: "local", content: key("local lore") }],
            scriptstate: { image: key("scriptstate") },
        },
        [
            {
                role: "char",
                data: `{{inlayed::${key("message inlay text")}}}`,
                candidates: [{ data: "selected" }, { data: key("unselected reroll") }],
                selectedCandidate: 0,
                urls: [
                    `/api/asset/${Buffer.from(key("api lowercase")).toString("hex")}`,
                    `/api/asset/${Buffer.from(key("api uppercase")).toString("hex").toUpperCase()}`,
                    `/sw/img/${Buffer.from(key("sw lowercase")).toString("hex")}`,
                    `/sw/img/${Buffer.from(key("sw uppercase")).toString("hex").toUpperCase()}`,
                ],
            },
        ],
    );
    f.put("characters", "alice", {
        chaId: "alice",
        image: quote,
        additionalAssets: [
            ["slash", slash, "png"],
            ["newline", newline, "png"],
        ],
    });
    const rawKey = key("escaped raw JSON needle", "unicode.png");
    f.put("pluginStorage", "main", { placeholder: true });
    // The stored needle itself is escaped, so the SQL prefilter must still select this row.
    f.db
        .prepare("UPDATE resources SET data = ? WHERE kind = 'pluginStorage'")
        .run('{"value":"' + rawKey.replace("assets/", "\\u0061ssets\\/") + '"}');
    const prefixLong = key("long disk prefix", "a.png");
    key("short disk prefix", "a.p");
    f.db
        .prepare("UPDATE resources SET data = ? WHERE kind = 'ui'")
        .run(JSON.stringify({ text: `${prefixLong}"}} assets/not-on-disk`, [key("object key")]: "value" }));

    for (const suffix of ["pages", "events", "threads", "runs"]) {
        for (const prefix of ["memory_", "memory_staged_"]) {
            const table = prefix + suffix;
            const data = JSON.stringify({ text: key(`${table}.data`) });
            const columns = ["chatSeq", "id", "data"];
            const values: (string | number | bigint | null | Uint8Array)[] = [seq, "record", data];
            if (suffix !== "runs") {
                columns.push("title");
                values.push(key(`${table}.title`));
            }
            if (suffix === "pages") {
                columns.push("type");
                values.push("location");
            }
            if (suffix === "events") {
                columns.push("status", "createdRevision");
                values.push("active", 1);
            }
            if (suffix === "threads") {
                columns.push("state");
                values.push("open");
            }
            if (suffix === "runs") {
                columns.push("result");
                values.push("recorded");
            }
            f.db
                .prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
                .run(...values);
        }
    }
    // Capture separate chat metadata and a memory row, then remove both live sources.
    f.store.applyChanges({
        chats: [
            {
                characterId: "alice",
                chatId: "checkpoint",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            name: "Saved",
                            message: [],
                            localLore: [{ key: "saved", content: key("checkpoint page") }],
                        },
                    },
                ],
            },
        ],
    });
    const checkpointKey = key("checkpoint memory chunk", 'checkpoint"\\\n.png');
    writeMemory(f.store, "alice", "checkpoint", memoryRecords(["saved"], checkpointKey));
    f.store.checkpoints.save("alice", "checkpoint", "Saved", "manual");
    f.db.exec(
        "DELETE FROM memory_pages WHERE id = 'saved'; DELETE FROM memory_events WHERE id = 'saved'; DELETE FROM memory_threads WHERE id = 'saved'; DELETE FROM memory_runs WHERE id = 'saved'; UPDATE chatMetadata SET meta = '{}' WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'checkpoint')",
    );
    f.asset("assets/unreferenced");
    const untouched = new Map(
        [...roots.values(), "assets/unreferenced"].map((k) => [k, readFileSync(resolveStorageKey(f.dir, k)!)]),
    );
    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    const unreferenced = f.ledger().assets.map((row) => row.key);
    for (const [root, value] of roots) expect(unreferenced, root).not.toContain(value);
    expect(unreferenced).toEqual(["assets/unreferenced"]);
    expect(report.referenced.count).toBe(roots.size);
    expect(report.referenced.dedupedBytes).toBe(roots.size);
    for (const [key, bytes] of untouched) expect(readFileSync(resolveStorageKey(f.dir, key)!), key).toEqual(bytes);
});

// Each wrapper is a serialized JSON value, not another structural object level.
// The slash stays escaped until the innermost string is decoded.
function nestedAssetJson(key: string, layers = 1): string {
    let text = JSON.stringify({ img: key }).replace("assets/", "assets\\u002f");
    for (let layer = 1; layer < layers; layer++) text = JSON.stringify({ p: [text] });
    return text;
}

it("retains escaped nested JSON through two string layers per path and sweeps a third-layer reference", async () => {
    const f = fixture();
    const keys = ["assets/one-layer.png", "assets/two-layers.png", "assets/three-layers.png"];
    const files = keys.map((key) => f.asset(key));
    f.put("pluginStorage", "main", {
        first: nestedAssetJson(keys[0]),
        second: { array: [nestedAssetJson(keys[1], 2)] },
        third: nestedAssetJson(keys[2], 3),
    });

    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.referenced.count).toBe(2);
    expect(f.ledger().assets.map(({ key }) => key)).toEqual([keys[2]]);
    await mature(f);
    expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({ deleted: [keys[2]] });
    expect(files.slice(0, 2).map((file) => readFileSync(file, "utf8"))).toEqual(["A", "A"]);
    await expect(fs.stat(files[2])).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["before the mark", "after the mark"])(
    "retains chapter and reroll assets and inlays written %s through a real sweep",
    async (when) => {
        const f = fixture({ fullRemarkMaxRows: -1 });
        const seq = f.chat();
        const roots = ["chapter", "reroll-payload", "reroll-message"];
        const keys = roots.map((root) => `assets/${root}.png`);
        const files = keys.map((key) => f.asset(key));
        for (const id of roots) {
            // These records must not themselves retain the files named only by the new roots.
            f.put("inlays", id, { asset: `assets/absent-${id}.png`, type: "image", name: id, ext: "png" });
        }
        const free = "assets/unreferenced-control.png";
        const freeFile = f.asset(free);
        f.put("inlays", "orphan-control", {
            asset: "assets/absent-control.png",
            type: "image",
            name: "Orphan",
            ext: "png",
        });
        if (when === "after the mark") {
            await mature(f);
            expect(
                f
                    .ledger()
                    .assets.map(({ key }) => key)
                    .sort(),
            ).toEqual([...keys, free].sort());
            expect(
                f
                    .ledger()
                    .inlays.map(({ id }) => id)
                    .sort(),
            ).toEqual([...roots, "orphan-control"].sort());
        }
        const text = (index: number) => `${keys[index]} {{inlay::${roots[index]}}}`;
        f.db
            .prepare("INSERT INTO memory_chapters (chatSeq, id, data) VALUES (?, ?, ?)")
            .run(seq, "chapter", JSON.stringify({ synopsis: text(0) }));
        f.db
            .prepare("INSERT INTO chatRerollAttempts (chatSeq, messageId, generationId, payload) VALUES (?, ?, ?, ?)")
            .run(
                seq,
                "reply",
                "generation",
                JSON.stringify({
                    entries: { image: text(1) },
                    message: JSON.stringify({ role: "char", data: text(2) }).replace("assets/", "assets\\u002f"),
                }),
            );
        // The SQL fixtures bypass the store API; a normal write announces their committed change.
        f.put("pluginStorage", "main", {});
        if (when === "before the mark") {
            const report = await f.lifecycle.scan();
            expect(report.complete, report.reasons.join("\n")).toBe(true);
            expect(f.ledger().assets.map(({ key }) => key)).toEqual([free]);
            expect(f.ledger().inlays.map(({ id }) => id)).toEqual(["orphan-control"]);
            await mature(f);
        }

        const swept = await f.lifecycle.sweep({ dryRun: false, inlays: [...roots, "orphan-control"] });
        expect(swept.deleted).toEqual([free]);
        expect(swept.removedInlays).toEqual(["orphan-control"]);
        expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(["A", "A", "A"]);
        for (const id of roots) expect(f.store.get(kinds.get("inlays")!, id)).not.toBeNull();
        await expect(fs.stat(freeFile)).rejects.toMatchObject({ code: "ENOENT" });
    },
);

it("keeps scan reports in memory and drops legacy runs without restarting asset grace", async () => {
    const f = fixture();
    const key = "assets/old";
    f.asset(key, 3);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    await f.lifecycle.close();
    const ledger = new DatabaseSync(path.join(f.dir, "data", "asset-lifecycle.sqlite"));
    try {
        const runs = ledger.prepare("SELECT name FROM sqlite_schema WHERE name = 'runs'");
        expect.soft(runs.get()).toBeUndefined();
        ledger.exec(`
            CREATE TABLE IF NOT EXISTS runs (startedAt REAL NOT NULL, complete INTEGER NOT NULL, reasons TEXT NOT NULL, counts TEXT NOT NULL);
            INSERT INTO runs VALUES (1, 1, '[]', '{}');
        `);
        await f.reopen();
        expect(runs.get()).toBeUndefined();
        expect(f.lifecycle.report().generatedAt).toBeNull();
        f.setNow(NOW + 7 * DAY);
        expect((await f.lifecycle.scan()).unreferenced.candidates).toEqual([{ key, since: NOW, bytes: 3 }]);
    } finally {
        ledger.close();
    }
});

it.each(["corrupt", "directory", "invalid schema"])(
    "keeps the live store and snapshots usable but blocks cleanup when the asset ledger fails (%s)",
    async (failure) => {
        const f = fixture();
        const asset = f.asset("assets/keep");
        f.put("pluginStorage", "main", { text: "saved" });
        await f.lifecycle.close();
        const file = path.join(f.dir, "data", "asset-lifecycle.sqlite");
        if (failure === "corrupt") writeFileSync(file, "not sqlite");
        if (failure === "directory") {
            rmSync(file);
            mkdirSync(file);
        }
        if (failure === "invalid schema") {
            const ledger = new DatabaseSync(file);
            ledger.exec("ALTER TABLE unreferenced RENAME COLUMN bytes TO invalid");
            ledger.close();
        }
        const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
        await f.reopen();
        expect(warning).toHaveBeenCalledOnce();
        expect(f.store.get(kinds.get("pluginStorage")!, "main")?.data).toEqual({ text: "saved" });
        const snapshot = await f.snapshots.snapshotNow();
        const scan = await f.lifecycle.scan();
        expect(scan.complete).toBe(false);
        expect(scan.reasons.join(" ")).toContain("Asset ledger unavailable");
        f.setNow(NOW + 8 * DAY);
        const nextScan = startAssetSchedule(f.lifecycle);
        await nextScan();
        expect(f.lifecycle.report()).toMatchObject({
            complete: false,
            generatedAt: NOW + 8 * DAY,
            version: scan.version + 1,
        });
        expect(() => f.lifecycle.sweep({ dryRun: false })).toThrow("Reference set incomplete");
        expect(readFileSync(asset, "utf8")).toBe("A");
        expect(await f.snapshots.remove(snapshot.id)).toBe(true);
        if (failure === "corrupt") expect(readFileSync(file, "utf8")).toBe("not sqlite");
    },
);

it("keeps since stamps, removes newly referenced keys, and requires both file age and unreferenced grace", async () => {
    const f = fixture();
    const old = f.asset("assets/old", 3);
    const young = f.asset("assets/young", 5, NOW - DAY);
    const unmanaged = path.join(f.dir, "assets", "%61.png");
    writeFileSync(unmanaged, "unmanaged");
    const first = await f.lifecycle.scan();
    expect(first.referenced).toMatchObject({ count: 1, dedupedBytes: 5 });
    expect(first.unreferenced).toMatchObject({ count: 1, bytes: 3, candidates: [] });
    expect(first.usage).toMatchObject({ assetsOnDisk: 8, unmanaged: 9 });
    expect(f.ledger().assets).toEqual([{ key: "assets/old", since: NOW, bytes: 3 }]);
    f.setNow(NOW + 7 * DAY - 1);
    expect((await f.lifecycle.scan()).unreferenced.candidates).toEqual([]);
    f.setNow(NOW + 7 * DAY);
    expect((await f.lifecycle.scan()).unreferenced.candidates).toEqual([{ key: "assets/old", since: NOW, bytes: 3 }]);
    f.put("pluginStorage", "main", { image: "assets/old" });
    await f.lifecycle.scan();
    expect(f.ledger().assets).toEqual([{ key: "assets/young", since: NOW + 7 * DAY - 1, bytes: 5 }]);
    f.put("pluginStorage", "main", {});
    f.setNow(NOW + 15 * DAY);
    const again = await f.lifecycle.scan();
    expect(again.unreferenced.candidates).toEqual([{ key: "assets/young", since: NOW + 7 * DAY - 1, bytes: 5 }]);
    expect(f.ledger().assets).toContainEqual({ key: "assets/old", since: NOW + 15 * DAY, bytes: 3 });
    expect(readFileSync(old)).toHaveLength(3);
    expect(readFileSync(young)).toHaveLength(5);
    expect(readFileSync(unmanaged, "utf8")).toBe("unmanaged");
});

it("counts owner shares and inlay ids while preserving each orphan's since", async () => {
    const f = fixture();
    f.chat({}, [{ role: "char", data: "{{inlay::one}} {{inlayed::two}} {{inlayeddata::three}}" }]);
    f.asset("assets/shared", 10);
    for (const id of ["alice", "bob"]) f.put("characters", id, { chaId: id, image: "assets/shared" });
    for (const [kind, field] of [
        ["modules", "icon"],
        ["personas", "icon"],
        ["presets", "image"],
        ["characterOrder", "img"],
    ]) {
        f.put(kind, "main", [{ id: kind, name: kind, [field]: "assets/shared" }]);
    }
    f.put("ui", "main", { customBackground: "assets/shared" });
    for (const [id, bytes] of [
        ["one", 2],
        ["two", 3],
        ["three", 4],
        ["orphan", 5],
    ] as const) {
        f.asset(`assets/${id}`, bytes);
        f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: "Image", ext: "png" });
    }
    const first = await f.lifecycle.scan();
    expect(first.complete, first.reasons.join("\n")).toBe(true);
    expect(first.referenced).toEqual({ count: 5, logicalBytes: 84, dedupedBytes: 24, savings: 60 });
    expect(first.owners.map(({ kind, id, bytes, count }) => ({ kind, id, bytes, count }))).toEqual(
        expect.arrayContaining([
            { kind: "character", id: "alice", bytes: 19, count: 4 },
            { kind: "character", id: "bob", bytes: 10, count: 1 },
            { kind: "module", id: "modules", bytes: 10, count: 1 },
            { kind: "persona", id: "personas", bytes: 10, count: 1 },
            { kind: "preset", id: "presets", bytes: 10, count: 1 },
            { kind: "folder", id: "characterOrder", bytes: 10, count: 1 },
            { kind: "settings", id: "main", bytes: 10, count: 1 },
            { kind: "inlays", id: "inlays", bytes: 5, count: 1 },
        ]),
    );
    expect(first.owners).toHaveLength(8);
    expect(first.orphanInlays).toEqual({
        count: 1,
        bytes: 5,
        total: 1,
        records: [{ id: "orphan", asset: "assets/orphan", bytes: 5, since: NOW }],
    });
    f.setNow(NOW + DAY);
    expect((await f.lifecycle.scan()).orphanInlays).toEqual(first.orphanInlays);
    f.put("pluginStorage", "main", { text: "{{inlay::orphan}}" });
    expect((await f.lifecycle.scan()).orphanInlays.records).toEqual([]);
    expect(f.ledger().inlays).toEqual([]);
});

it.each([
    { order: "before", headHasAsset: false },
    { order: "after", headHasAsset: false },
    { order: "before", headHasAsset: true },
    { order: "after", headHasAsset: true },
])(
    "attributes snapshot-only assets under the head name when the snapshot sorts $order the head (head asset=$headHasAsset)",
    async ({ order, headHasAsset }) => {
        const f = fixture();
        const snapshotKey = "assets/archived.png";
        const headKey = "assets/current.png";
        f.asset(snapshotKey, 8);
        if (headHasAsset) f.asset(headKey, 4);
        const head = {
            kind: kinds.get("characters")!,
            id: "alice",
            baseRevision: null,
            data: { chaId: "alice", name: "Current Alice", ...(headHasAsset ? { image: headKey } : {}) },
        };
        const snapshot = {
            kind: kinds.get("characterVersions")!,
            id: "original",
            baseRevision: null,
            data: {
                id: "original",
                characterId: head.id,
                label: "Original",
                createdAt: 1,
                card: {
                    name: "Archived Alice",
                    image: snapshotKey,
                    ...(headHasAsset ? { additionalAssets: [["Portrait", headKey, "png"]] } : {}),
                },
            },
        };
        f.store.applyChanges({ ops: order === "before" ? [snapshot, head] : [head, snapshot] });

        const report = await f.lifecycle.scan();
        const count = headHasAsset ? 2 : 1;
        const bytes = headHasAsset ? 12 : 8;
        expect(report.complete, report.reasons.join("\n")).toBe(true);
        expect(report.unreferenced.candidates).toEqual([]);
        expect(report.referenced).toMatchObject({ count, dedupedBytes: bytes, logicalBytes: bytes });
        expect(report.owners).toEqual([{ kind: "character", id: head.id, name: "Current Alice", bytes, count }]);
    },
);

it("keeps an asset referenced by a legacy orphan snapshot without adding a character owner", async () => {
    const f = fixture();
    const image = "assets/orphaned-version.png";
    f.asset(image, 5);
    f.db.prepare("INSERT INTO resources (kind, id, revision, schemaVersion, data) VALUES (?, ?, 1, 1, ?)").run(
        "characterVersions",
        "orphan",
        JSON.stringify({
            id: "orphan",
            characterId: "missing",
            label: "Original",
            createdAt: 1,
            card: { name: "Old card", image },
        }),
    );

    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.unreferenced.candidates).toEqual([]);
    expect(report.referenced).toMatchObject({ count: 1, dedupedBytes: 5 });
    expect(report.owners).toEqual([]);
});

it("persists snapshot indexes, finds republished keys, and counts only exclusively held bytes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01"));
    const f = fixture();
    const escaped = ['assets/quote".png', "assets/back\\slash.png", "assets/new\nline.png"];
    for (const key of escaped) f.asset(key, 2);
    f.asset("assets/shared", 3);
    f.put("characters", "saved", {
        chaId: "saved",
        image: escaped[0],
        additionalAssets: [...escaped.slice(1), "assets/shared", "assets/republished"].map((k) => [k, k, "png"]),
    });
    const first = await f.snapshots.snapshotNow({ label: "Saved assets" });
    await f.snapshots.setPinned(first.id, { pinned: true });
    f.put("characters", "saved", { chaId: "saved", image: "assets/shared" });
    const link = vi.spyOn(fs, "link");
    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.unreferenced.count).toBe(0);
    expect(report.snapshots).toContainEqual(
        expect.objectContaining({ id: first.id, heldBytes: 6, pinned: true, label: "Saved assets" }),
    );
    expect(link.mock.calls.filter(([from]) => String(from).endsWith(`${first.id}.sqlite`))).toHaveLength(1);
    await f.reopen();
    f.asset("assets/republished", 4);
    f.asset("assets/new-snapshot", 5);
    f.put("characters", "saved", {
        chaId: "saved",
        image: "assets/new-snapshot",
        additionalAssets: [["shared", "assets/shared", "png"]],
    });
    vi.setSystemTime(new Date("2030-01-02"));
    const second = await f.snapshots.snapshotNow();
    f.put("characters", "saved", { chaId: "saved" });
    const next = await f.lifecycle.scan();
    expect(next.complete, next.reasons.join("\n")).toBe(true);
    expect(next.unreferenced.count).toBe(0);
    expect(next.referenced.dedupedBytes).toBe(18);
    expect(next.snapshots).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ id: first.id, heldBytes: 10, pinned: true, label: "Saved assets" }),
            expect.objectContaining({ id: second.id, heldBytes: 5, pinned: false, label: null }),
        ]),
    );
    for (const snapshot of [first, second])
        expect(
            link.mock.calls.filter(([from]) => String(from).endsWith(`${snapshot.id}.sqlite`)),
            snapshot.id,
        ).toHaveLength(1);
});

it("retains snapshot-only nested escapes even when an older snapshot lacks chapters and reroll attempts", async () => {
    const f = fixture();
    const key = "assets/snapshot-nested.png";
    const file = f.asset(key, 3);
    const free = "assets/snapshot-control.png";
    f.asset(free);
    f.put("pluginStorage", "main", { p: nestedAssetJson(key, 2) });
    const snapshot = await f.snapshots.snapshotNow();
    const older = new DatabaseSync(path.join(f.dir, "backups", `${snapshot.id}.sqlite`));
    try {
        older.exec("DROP TABLE memory_chapters; DROP TABLE chatRerollAttempts;");
    } finally {
        older.close();
    }
    f.put("pluginStorage", "main", {});

    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.snapshots).toContainEqual(expect.objectContaining({ id: snapshot.id, heldBytes: 3 }));
    expect(f.ledger().assets.map(({ key }) => key)).toEqual([free]);
    await mature(f);
    expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({ deleted: [free] });
    expect(readFileSync(file, "utf8")).toBe("AAA");
});

it.each(["absent", "outdated"])(
    "clears all snapshot indexes on open with an %s recognizer version and reindexes nested references",
    async (version) => {
        const f = fixture();
        const key = "assets/legacy-nested.png";
        const file = f.asset(key);
        const staleKey = "assets/stale-index.png";
        f.asset(staleKey);
        f.put("pluginStorage", "main", { p: nestedAssetJson(key), text: "{{inlay::snapshot-inlay}}" });
        const snapshot = await f.snapshots.snapshotNow();
        f.put("pluginStorage", "main", {});
        expect((await f.lifecycle.scan()).complete).toBe(true);
        await f.lifecycle.close();
        const ledger = new DatabaseSync(path.join(f.dir, "data", "asset-lifecycle.sqlite"));
        try {
            // A legacy recognizer marked this snapshot indexed but missed the nested reference.
            ledger.exec("DELETE FROM snapshotRefs; DELETE FROM snapshotInlays;");
            ledger.prepare("INSERT INTO snapshotRefs VALUES (?, ?)").run(snapshot.id, staleKey.slice("assets/".length));
            ledger.prepare("INSERT INTO snapshotInlays VALUES (?, ?)").run(snapshot.id, "stale-inlay");
            if (version === "absent") ledger.exec("DROP TABLE metadata");
            else ledger.prepare("UPDATE metadata SET value = '0' WHERE key = 'snapshotRecognizerVersion'").run();

            await f.reopen();
            for (const table of ["snapshotIndexed", "snapshotRefs", "snapshotInlays"]) {
                expect(ledger.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
            }
            const persisted = ledger
                .prepare("SELECT value FROM metadata WHERE key = 'snapshotRecognizerVersion'")
                .get();
            expect(persisted).toEqual({ value: expect.any(String) });
            expect(persisted?.value).not.toBe("");
            expect(persisted?.value).not.toBe("0");
            const report = await f.lifecycle.scan();
            expect(report.complete, report.reasons.join("\n")).toBe(true);
            expect(f.ledger().assets.map(({ key }) => key)).toEqual([staleKey]);
            expect(ledger.prepare("SELECT id FROM snapshotInlays WHERE snapshotId = ?").all(snapshot.id)).toEqual([
                { id: "snapshot-inlay" },
            ]);
            await f.reopen();
            expect(ledger.prepare("SELECT value FROM metadata WHERE key = 'snapshotRecognizerVersion'").get()).toEqual(
                persisted,
            );
            expect(ledger.prepare("SELECT snapshotId FROM snapshotIndexed").all()).toEqual([
                { snapshotId: snapshot.id },
            ]);
            await mature(f);
            expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({ deleted: [staleKey] });
            expect(readFileSync(file, "utf8")).toBe("A");
        } finally {
            ledger.close();
        }
    },
);

it("deletes an unpinned snapshot's file, metadata, and all ledger indexes before responding", async () => {
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: clock.options });
    cleanups.push(() => s.close());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01"));
    seedSweepAsset(s, "assets/held", "saved bytes");
    await s.create("pluginStorage", "main", { image: "assets/held", text: "{{inlay::saved-inlay}}" });
    const removed = await s.context.snapshots.snapshotNow({ label: "Disposable" });
    vi.setSystemTime(new Date("2030-01-02"));
    const kept = await s.context.snapshots.snapshotNow({ label: "Keep" });
    await s.context.snapshots.setPinned(kept.id, { pinned: true });
    expect((await s.context.assetLifecycle.scan()).complete).toBe(true);
    const ledger = new DatabaseSync(path.join(s.savePath, "data", "asset-lifecycle.sqlite"), { readOnly: true });
    const backups = path.join(s.savePath, "backups");
    const pins = () => JSON.parse(readFileSync(path.join(backups, "pins.json"), "utf8")).entries;
    const indexes = (id: string) => ({
        refs: ledger.prepare("SELECT tail FROM snapshotRefs WHERE snapshotId = ?").all(id),
        inlays: ledger.prepare("SELECT id FROM snapshotInlays WHERE snapshotId = ?").all(id),
        indexed: ledger.prepare("SELECT snapshotId FROM snapshotIndexed WHERE snapshotId = ?").all(id),
    });
    try {
        expect(indexes(removed.id)).toEqual({
            refs: [{ tail: "held" }],
            inlays: [{ id: "saved-inlay" }],
            indexed: [{ snapshotId: removed.id }],
        });
        expect(pins()[removed.id]).toEqual({ pinned: false, label: "Disposable" });
        const response = await s.request(`/api/backups/${removed.id}`, { method: "DELETE" });
        expect(response.status).toBe(200);
        // Inspect before another scan could repair stale rows.
        expect(indexes(removed.id)).toEqual({ refs: [], inlays: [], indexed: [] });
        expect(syncFs.existsSync(path.join(backups, `${removed.id}.sqlite`))).toBe(false);
        expect(pins()).toEqual({ [kept.id]: { pinned: true, label: "Keep" } });
        expect(indexes(kept.id)).toEqual({
            refs: [{ tail: "held" }],
            inlays: [{ id: "saved-inlay" }],
            indexed: [{ snapshotId: kept.id }],
        });
        expect(syncFs.existsSync(path.join(backups, `${kept.id}.sqlite`))).toBe(true);
    } finally {
        ledger.close();
    }
});

it.each(["unreadable snapshot", "missing live column", "invalid selected JSON"] as const)(
    "reports sizes without changing either ledger after %s",
    async (failure) => {
        const f = fixture();
        f.asset("assets/old", 3);
        f.put("inlays", "orphan", { asset: "assets/missing", type: "image", name: "Image", ext: "png" });
        await f.lifecycle.scan();
        const before = f.ledger();
        f.asset("assets/new", 5);
        f.put("pluginStorage", "main", { image: "assets/old", text: "{{inlay::orphan}}" });
        let reason: string;
        if (failure === "unreadable snapshot") {
            const snapshot = await f.snapshots.snapshotNow();
            writeFileSync(path.join(f.dir, "backups", `${snapshot.id}.sqlite`), "not sqlite");
            reason = `snapshot ${snapshot.id}:`;
        } else if (failure === "missing live column") {
            f.db.exec("ALTER TABLE memory_runs RENAME COLUMN data TO unavailable");
            reason = "memory_runs";
        } else {
            f.put("modules", "main", []);
            f.db.prepare("UPDATE resources SET data = ? WHERE kind = 'modules'").run('{"text":"assets/broken"');
            reason = "resources";
        }
        f.setNow(NOW + 8 * DAY);
        const report = await f.lifecycle.scan();
        expect(report.complete).toBe(false);
        expect(report.reasons.join("\n")).toContain(reason);
        expect(report.usage.assetsOnDisk).toBe(8);
        expect(report.usage.resourcesDb).toBeGreaterThan(0);
        if (failure === "unreadable snapshot") expect(report.usage.snapshots).toBe(10);
        expect(f.ledger()).toEqual(before);
    },
);

it.each(["staging", "index write", "link cleanup"])(
    "leaves the scan incomplete without flagging a readable snapshot when %s fails",
    async (failure) => {
        const f = fixture();
        f.asset("assets/saved");
        f.put("pluginStorage", "main", { image: "assets/saved" });
        const snapshot = await f.snapshots.snapshotNow();
        f.put("pluginStorage", "main", {});
        const ledger = new DatabaseSync(path.join(f.dir, "data", "asset-lifecycle.sqlite"));
        try {
            if (failure === "staging") vi.spyOn(f.snapshots, "stageCopy").mockRejectedValueOnce(new Error(failure));
            if (failure === "index write")
                ledger.exec(`CREATE TRIGGER failIndex BEFORE INSERT ON snapshotIndexed
                    BEGIN SELECT RAISE(ABORT, 'index write'); END;`);
            if (failure === "link cleanup") vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error(failure));
            const report = await f.lifecycle.scan();
            expect(report.complete).toBe(false);
            expect(report.reasons).toHaveLength(1);
            expect(report.reasons[0]).toContain(failure);
            expect(report.reasons[0]).toContain(snapshot.id);
            expect(report.reasons[0]).not.toMatch(/^snapshot /);
            expect(() => f.lifecycle.sweep({ dryRun: false })).toThrow("Reference set incomplete");
            ledger.exec("DROP TRIGGER IF EXISTS failIndex");
            expect(await f.lifecycle.scan()).toMatchObject({ complete: true, unreferenced: { count: 0 } });
        } finally {
            ledger.close();
        }
    },
);

it("ignores a snapshot rotated away before its link is acquired", async () => {
    const f = fixture();
    f.asset("assets/free", 2);
    const snapshot = await f.snapshots.snapshotNow();
    const mkdir = fs.mkdir;
    vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
        if (String(args[0]) === path.join(f.dir, ".tmp")) {
            rmSync(path.join(f.dir, "backups", `${snapshot.id}.sqlite`), { force: true });
        }
        return mkdir(...args);
    });
    const report = await f.lifecycle.scan();
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.snapshots).toEqual([]);
    expect(f.ledger().assets).toEqual([{ key: "assets/free", since: NOW, bytes: 2 }]);
});

it("allows a store write between scan chunks and keeps the starting writeCount", async () => {
    const paused = defer();
    const resume = defer();
    let pause = false;
    const f = fixture({
        betweenChunks: async () => {
            if (pause) {
                pause = false;
                paused.resolve();
                await resume.promise;
            }
        },
    });
    const key = "assets/new-write";
    const file = f.asset(key, 2);
    f.put("pluginStorage", "main", {});
    await mature(f);
    const start = f.store.writeCount();
    pause = true;
    const scan = f.lifecycle.scan();
    try {
        await paused.promise;
        f.put("pluginStorage", "main", { image: key });
        expect(f.store.writeCount()).toBeGreaterThan(start);
        expect(f.store.get(kinds.get("pluginStorage")!, "main")!.data).toEqual({ image: key });
    } finally {
        resume.resolve();
    }
    expect(await scan).toMatchObject({ complete: true, unreferenced: { candidates: [{ key }] } });
    expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({
        deleted: [],
        skipped: [{ key, reason: "referenced" }],
    });
    expect(readFileSync(file, "utf8")).toBe("AA");
});

it("leaves the ledger unchanged when an export key set misses the controlled wait bound", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waiting = defer();
    const setTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        callback: (...values: unknown[]) => void,
        delay?: number,
        ...args: unknown[]
    ) => {
        const timer = setTimeout(callback, delay, ...args);
        if (delay === 50) waiting.resolve();
        return timer;
    }) as unknown as typeof globalThis.setTimeout);
    const f = fixture({ exportWaitMs: 50 });
    f.asset("assets/free", 4);
    const hold = f.holds.hold();
    const scan = f.lifecycle.scan();
    try {
        await waiting.promise;
        await vi.advanceTimersByTimeAsync(50);
        const report = await scan;
        expect(report.complete).toBe(false);
        expect(report.reasons.join("\n")).toMatch(/export.*wait bound/i);
        expect(report.usage.assetsOnDisk).toBe(4);
        expect(f.ledger().assets).toEqual([]);
    } finally {
        hold.release();
    }
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(f.ledger().assets).toEqual([{ key: "assets/free", since: NOW, bytes: 4 }]);
});

it("moves both lifecycle clocks and persisted grace with an allowed development offset", async () => {
    const f = fixture();
    f.asset("assets/free", 2);
    await f.lifecycle.scan();
    await f.lifecycle.close();
    const offset = parseAssetClockOffset(String(8 * DAY), "127.0.0.1");
    const lifecycle = createAssetLifecycle({
        savePath: f.dir,
        store: f.store,
        snapshots: f.snapshots,
        wallClock: () => NOW,
        monoClock: () => 123,
        clockOffsetMs: offset,
    });
    try {
        const report = await lifecycle.scan();
        expect(report.generatedAt).toBe(NOW + 8 * DAY);
        expect(report.unreferenced.candidates).toEqual([{ key: "assets/free", since: NOW, bytes: 2 }]);
        // The unadjusted monotonic clock is below the one-hour uptime requirement.
        expect((await lifecycle.sweep({ dryRun: true })).deleted).toEqual(["assets/free"]);
    } finally {
        await lifecycle.close();
    }
});

it("reports available and total statfs bytes and returns null when statfs fails", async () => {
    const statfs = vi.fn(async () => ({ bavail: 3n, bsize: 4096n, blocks: 10n }));
    expect(await freeBytes("/volume", { statfs })).toEqual({ free: 12288, total: 40960 });
    expect(statfs).toHaveBeenCalledWith("/volume");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
        await freeBytes("/unavailable", {
            statfs: async () => {
                throw new Error("unavailable");
            },
        }),
    ).toBeNull();
});

async function mature(f: ReturnType<typeof fixture>) {
    expect((await f.lifecycle.scan()).complete).toBe(true);
    f.setNow(NOW + 7 * DAY);
    expect((await f.lifecycle.scan()).complete).toBe(true);
}

function captureHistory(history: ChatHistoryStore) {
    return takeCapture(history, "alice", "chat");
}

it("retains captured character mappings and inlay assets after their live records are deleted", async () => {
    const f = fixture({ history: true });
    const mapped = "assets/captured-emotion.png";
    const attached = "assets/captured-inlay.png";
    f.asset(mapped);
    f.asset(attached);
    f.chat({}, [{ role: "user", chatId: "m", data: "{{inlay::captured-inlay}}" }]);
    f.put("characters", "alice", { chaId: "alice", emotionImages: [["happy", mapped]] });
    f.put("inlays", "captured-inlay", { name: "Photo", type: "image", ext: "png", asset: attached });
    const capture = captureHistory(f.history!);
    for (const [kind, id] of [
        ["characters", "alice"],
        ["inlays", "captured-inlay"],
    ]) {
        const definition = kinds.get(kind)!;
        f.store.delete(definition, id, f.store.get(definition, id)!.revision);
        expect(f.store.get(definition, id)).toBeNull();
    }
    expect(f.store.chatRevision("alice", "chat")).toBeNull();
    const protectedScan = await f.lifecycle.scan();
    expect(protectedScan.complete, protectedScan.reasons.join("\n")).toBe(true);
    expect(f.ledger().assets).toEqual([]);
    expect(protectedScan.unreferenced.candidates).toEqual([]);
    expect(f.history!.delete({ scope: "captures", ids: [capture.id] })).toMatchObject({ outcome: "ok" });
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(
        f
            .ledger()
            .assets.map(({ key }) => key)
            .sort(),
    ).toEqual([mapped, attached].sort());
});

it("excludes claimed and targeted-read inlays from orphan scans while bulk and boot reads leave orphans sweepable", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: clock.options });
    cleanups.push(() => s.close());
    const ids = ["scan-claimed", "scan-targeted", "scan-bulk", "scan-boot"];
    for (const id of ids) {
        await s.create("inlays", id, { name: id, type: "image", ext: "png", asset: `assets/${id}.png` });
    }
    // Expire the creation claims; only the reads below may renew them.
    vi.advanceTimersByTime(ASSET_LEASE_MS + 1);
    claimInlayId("scan-claimed");
    expect((await s.get("inlays", "scan-targeted")).status).toBe(200);
    expect((await s.request("/api/resources?kinds=inlays")).status).toBe(200);
    expect((await s.json("/api/resources/boot", { kinds: ["inlays"] })).status).toBe(200);
    await matureSweep(s, clock);
    const scan = await s.context.assetLifecycle.scan();
    expect(scan.complete, scan.reasons.join("\n")).toBe(true);
    expect(scan.orphanInlays.records.map(({ id }) => id).sort()).toEqual(["scan-boot", "scan-bulk"]);
    const swept = await s.context.assetLifecycle.sweep({ dryRun: false, keys: [], inlays: ids });
    expect(swept.removedInlays.sort()).toEqual(["scan-boot", "scan-bulk"]);
    expect((await s.get("inlays", "scan-boot")).status).toBe(404);
    expect((await s.get("inlays", "scan-bulk")).status).toBe(404);
    expect((await s.get("inlays", "scan-claimed")).status).toBe(200);
    expect((await s.get("inlays", "scan-targeted")).status).toBe(200);
});

function captureOnlyNote(f: ReturnType<typeof fixture>, note: string) {
    // Use the fixture's SQL connection so only the history counter advances. A live-store
    // write would also trigger a re-mark and hide a missing history freshness check.
    const original = f.db.prepare("SELECT meta FROM chats JOIN chatMetadata ON chatSeq = seq WHERE id = 'chat'").get()!
        .meta;
    try {
        f.db
            .prepare(
                "UPDATE chatMetadata SET meta = json_set(meta, '$.note', ?) WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'chat')",
            )
            .run(note);
        f.db.exec("UPDATE chats SET revision = revision + 1 WHERE id = 'chat'");
        captureHistory(f.history!);
    } finally {
        f.db
            .prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'chat')")
            .run(original);
    }
}

it("retains capture-only assets and inlays until a full grace after the first scan following capture deletion", async () => {
    const f = fixture({ history: true, chunkSize: 1, graceMs: 7 * DAY });
    const history = f.history!;
    const roots = [
        { key: "assets/history-message", id: "history-message" },
        { key: "assets/history-metadata", id: "history-metadata" },
        { key: 'assets/history-"memory"', id: "history-memory" },
        { key: "assets/history-field", id: "history-field" },
    ];
    const text = (index: number) => `${roots[index].key} {{inlay::${roots[index].id}}}`;
    const keys = roots.map(({ key }) => key);
    const ids = roots.map(({ id }) => id);
    for (const { key, id } of roots) {
        f.asset(key);
        // These records do not point at the files above: the capture is their only root.
        f.put("inlays", id, { asset: `assets/missing-${id}`, type: "image", name: "Saved", ext: "png" });
    }
    f.chat({ note: text(1), [text(3)]: "No reference in this value" }, [
        { role: "user", chatId: "m0", data: text(0) },
        { role: "char", chatId: "m1", data: "An ordinary reply" },
        { role: "user", chatId: "m2", data: "An ordinary follow-up" },
    ]);
    // Memory rows are JSON strings inside a page; the quote requires decoding the inner row.
    writeMemory(f.store, "alice", "chat", { pages: memoryRecords(["remembered"], text(2)).pages });
    const capture = captureHistory(history);
    // The two preview messages contain no references, so they cannot mask a missed message page.
    const characters = kinds.get("characters")!;
    f.store.delete(characters, "alice", f.store.get(characters, "alice")!.revision);
    expect(f.store.chatRevision("alice", "chat")).toBeNull();

    for (const now of [NOW, NOW + 14 * DAY]) {
        f.setNow(now);
        const report = await f.lifecycle.scan();
        expect(report.complete, report.reasons.join("\n")).toBe(true);
        expect(report.unreferenced.candidates).toEqual([]);
        expect(report.orphanInlays.records).toEqual([]);
    }
    expect(history.delete({ scope: "captures", ids: [capture.id] })).toMatchObject({ outcome: "ok", captures: 1 });

    // Deletion itself does not start grace: the next complete scan does, three days later.
    const since = NOW + 17 * DAY;
    for (const now of [since, since + 7 * DAY - 1]) {
        f.setNow(now);
        const report = await f.lifecycle.scan();
        expect(report.complete, report.reasons.join("\n")).toBe(true);
        expect(report.unreferenced.candidates).toEqual([]);
        expect(report.orphanInlays.records).toHaveLength(ids.length);
        expect(report.orphanInlays.records).toEqual(
            expect.arrayContaining(ids.map((id) => ({ id, asset: `assets/missing-${id}`, bytes: 0, since }))),
        );
        expect(await f.lifecycle.sweep({ dryRun: true, keys, inlays: ids })).toMatchObject({
            deleted: [],
            removedInlays: [],
            skipped: keys.map((key) => ({ key, reason: "not a candidate" })),
            skippedInlays: ids.map((id) => ({ id, reason: "not an orphan past the grace" })),
        });
    }
    f.setNow(since + 7 * DAY);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(f.lifecycle.report().unreferenced.candidates).toEqual(
        [...keys].sort().map((key) => ({ key, bytes: 1, since })),
    );
    expect(await f.lifecycle.sweep({ dryRun: true, keys, inlays: ids })).toMatchObject({
        deleted: keys,
        removedInlays: ids,
        skipped: [],
        skippedInlays: [],
    });
});

it("rechecks history added after scanning in every narrowed sweep batch", async () => {
    const f = fixture({ history: true, fullRemarkMaxRows: -1, sweepBatchSize: 1 });
    const keys = ["assets/history-free", "assets/history-later"];
    const files = keys.map((key) => f.asset(key));
    const id = "history-later-inlay";
    const inlay = { asset: "assets/missing-inlay", type: "image", name: "Saved", ext: "png" };
    f.put("inlays", id, inlay);
    f.chat();
    await mature(f);
    expect(f.lifecycle.report().unreferenced.candidates.map(({ key }) => key)).toEqual(keys);
    const writes = f.store.writeCount();
    captureOnlyNote(f, `${keys[1]} {{inlay::${id}}}`);
    expect(f.store.writeCount()).toBe(writes);

    // The first narrowed re-mark cannot certify the later asset or inlay batch.
    expect(await f.lifecycle.sweep({ dryRun: false, keys, inlays: [id] })).toMatchObject({
        deleted: [keys[0]],
        skipped: [{ key: keys[1], reason: "referenced" }],
        removedInlays: [],
        skippedInlays: [{ id, reason: "referenced" }],
    });
    expect(syncFs.existsSync(files[0])).toBe(false);
    expect(readFileSync(files[1], "utf8")).toBe("A");
    expect(f.store.get(kinds.get("inlays")!, id)?.data).toEqual(inlay);
});

it("rechecks a capture written after history was read by a still-running scan", async () => {
    const paused = defer();
    const resume = defer();
    let hold = false;
    const f = fixture({
        history: true,
        // The disk probe runs after the roots have been read, before scan completion.
        statfs: async () => {
            if (hold) {
                paused.resolve();
                await resume.promise;
            }
            return { bavail: 3, bsize: 1024, blocks: 8 };
        },
    });
    const key = "assets/history-during-scan";
    const file = f.asset(key);
    f.chat();
    await mature(f);
    const writes = f.store.writeCount();
    hold = true;
    const scan = f.lifecycle.scan();
    try {
        await paused.promise;
        captureOnlyNote(f, key);
        expect(f.store.writeCount()).toBe(writes);
    } finally {
        resume.resolve();
    }
    const report = await scan;
    expect(report.complete, report.reasons.join("\n")).toBe(true);
    expect(report.unreferenced.candidates).toEqual([{ key, bytes: 1, since: NOW }]);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [key] })).toMatchObject({
        deleted: [],
        skipped: [{ key, reason: "referenced" }],
    });
    expect(readFileSync(file, "utf8")).toBe("A");
});

it("makes the server scan incomplete and refuses deletion when its chat history is unavailable", async () => {
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: clock.options });
    cleanups.push(() => s.close());
    const key = "assets/history-unavailable";
    const file = seedSweepAsset(s, key);
    const id = "history-unavailable-inlay";
    const inlay = { asset: "assets/missing-inlay", type: "image", name: "Saved", ext: "png" };
    await s.create("inlays", id, inlay);
    await matureSweep(s, clock);
    expect(s.context.assetLifecycle.report().unreferenced.candidates.map(({ key }) => key)).toEqual([key]);
    s.context.chatHistory.close();

    const report = await s.context.assetLifecycle.scan();
    expect(report.complete).toBe(false);
    expect(report.reasons).toEqual(expect.arrayContaining([expect.stringMatching(/chat history.*closed/i)]));
    expect(() => s.context.assetLifecycle.sweep({ dryRun: false, keys: [key], inlays: [id] })).toThrow(
        "Reference set incomplete",
    );
    expect(readFileSync(file, "utf8")).toBe("old bytes");
    const record = await s.get("inlays", id);
    expect(record.status).toBe(200);
    expect(await record.json()).toMatchObject({ data: inlay });
});

it("bounds candidate visits per deletion batch and preserves the remaining report prefix", async () => {
    const f = fixture({ sweepBatchSize: 2 });
    const keys = Array.from({ length: ASSET_LIST_CAP + 5 }, (_, i) => `assets/prefix-${i}`).sort();
    const selected = [keys[1], keys[3], keys[ASSET_LIST_CAP - 1], keys.at(-1)!];
    const remaining = keys.filter((key) => !selected.includes(key));
    for (const key of keys) f.asset(key);
    await mature(f);

    let visits = 0;
    const values = Map.prototype.values;
    const spy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
        const iterator = values.call(this);
        // A surviving candidate identifies this fixture's map without counting unrelated maps.
        const survivor = this.get(remaining[0]) as { key?: string } | undefined;
        if (survivor?.key === remaining[0]) {
            const next = iterator.next;
            iterator.next = () => {
                const step = next.call(iterator);
                if (!step.done) visits++;
                return step;
            };
        }
        return iterator;
    });
    let result;
    try {
        result = await f.lifecycle.sweep({ dryRun: false, keys: selected });
    } finally {
        spy.mockRestore();
    }

    // Two batches, each with more than one report page left after its deletions.
    expect(result).toMatchObject({ deleted: selected, skipped: [] });
    expect(visits).toBeGreaterThanOrEqual(ASSET_LIST_CAP);
    expect(visits).toBeLessThanOrEqual(2 * ASSET_LIST_CAP);
    const report = f.lifecycle.report().unreferenced;
    expect(report.total).toBe(remaining.length);
    expect(report.candidates).toEqual(remaining.slice(0, ASSET_LIST_CAP).map((key) => ({ key, bytes: 1, since: NOW })));
});

it("avoids repeated snapshot ledger reads between sweep batches", async () => {
    const f = fixture({ sweepBatchSize: 2 });
    const expected: string[] = [];
    for (let i = 0; i < 5; i++) {
        const tail = `retained-file-${i}`;
        const id = `retained-inlay-${i}`;
        expected.push(tail, id);
        f.put("pluginStorage", "main", { key: `assets/${tail}`, text: `{{inlay::${id}}}` });
        await f.snapshots.snapshotNow();
    }
    f.put("pluginStorage", "main", {});
    const keys = Array.from({ length: 12 }, (_, i) => `assets/unchanged-${String(i).padStart(2, "0")}`);
    for (const key of keys) f.asset(key);
    await mature(f);

    // Each snapshot contributes a unique pair. Count returned values even if one query reads several snapshots.
    const reads = vi.spyOn(StatementSync.prototype, "all");
    for (const dryRun of [true, false]) {
        reads.mockClear();
        const result = await f.lifecycle.sweep({ dryRun });
        expect(result).toMatchObject({ deleted: keys, skipped: [] });
        const seen = reads.mock.results
            .flatMap((read) => (read.type === "return" ? read.value : []))
            .flatMap((row) => Object.values(row))
            .filter((value) => typeof value === "string" && expected.includes(value));
        expect(seen.sort()).toEqual([...expected].sort());
    }
});

it.each(["narrowed", "full"] as const)(
    "keeps the 51st candidate named after the mark across %s batch rechecks",
    async (mode) => {
        const f = fixture(mode === "narrowed" ? {} : { fullRemarkMaxRows: Infinity });
        const keys = Array.from({ length: 51 }, (_, i) => `assets/batch-${String(i).padStart(2, "0")}`);
        for (const key of keys) f.asset(key);
        f.chat();
        await mature(f);
        f.store.applyChanges({
            chats: [
                {
                    characterId: "alice",
                    chatId: "chat",
                    baseRevision: f.store.chatRevision("alice", "chat"),
                    ops: [{ op: "meta", set: { note: keys[50] } }],
                },
            ],
        });
        const result = await f.lifecycle.sweep({ dryRun: false });
        expect(result.deleted).toEqual(keys.slice(0, 50));
        expect(result.skipped).toEqual([{ key: keys[50], reason: "referenced" }]);
        expect(readFileSync(resolveStorageKey(f.dir, keys[50])!, "utf8")).toBe("A");
    },
);

it.each([
    ["longer tail", "assets/tail", "assets/tail.png?revision=2"],
    ["API hex", "assets/api", `/api/asset/${Buffer.from("assets/api").toString("hex")}abcd`],
    ["service worker hex", "assets/sw", `/sw/img/${Buffer.from("assets/sw").toString("hex")}`],
    ["uppercase hex", "assets/upper", `/api/asset/${Buffer.from("assets/upper").toString("hex").toUpperCase()}`],
    ["quote", 'assets/a"b', 'assets/a"b'],
    ["backslash", "assets/a\\b", "assets/a\\b"],
    ["newline", "assets/a\nb", "assets/a\nb"],
    ["nested JSON escape", "assets/nested.png", nestedAssetJson("assets/nested.png", 2)],
])("keeps a post-mark reference spelled only as %s in a narrowed recheck", async (_name, key, text) => {
    const f = fixture({ fullRemarkMaxRows: -1 });
    const file = f.asset(key);
    await mature(f);
    f.put("pluginStorage", "main", { text });
    expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({
        deleted: [],
        skipped: [{ key, reason: "referenced" }],
    });
    expect(readFileSync(file, "utf8")).toBe("A");
});

it("indexes a snapshot created after the mark inside the batch", async () => {
    const f = fixture();
    const key = "assets/snapshot-only";
    const file = f.asset(key);
    await mature(f);
    f.put("pluginStorage", "main", { key });
    await f.snapshots.snapshotNow();
    f.put("pluginStorage", "main", {});
    expect(await f.lifecycle.sweep({ dryRun: false })).toMatchObject({
        deleted: [],
        skipped: [{ key, reason: "named by snapshot" }],
    });
    expect(readFileSync(file, "utf8")).toBe("A");
});

it("protects asset keys and inlay ids named by a snapshot created between sweep batches", async () => {
    const keys = ["assets/between-first", "assets/between-later"];
    const id = "between-inlay";
    let created: Promise<unknown> | undefined;
    let cleared: Promise<void> | undefined;
    const f = fixture({
        sweepBatchSize: 1,
        thumbnails: {
            async removeKey(key) {
                if (key !== keys[0]) return;
                f.put("pluginStorage", "main", { key: keys[1], text: `{{inlay::${id}}}` });
                // Queue behind this batch's exclusive lock; awaiting here would keep the lock held.
                created = f.snapshots.snapshotNow();
                cleared = f.snapshots.exclusive(async () => {
                    f.put("pluginStorage", "main", {});
                });
            },
        },
    });
    await f.snapshots.snapshotNow();
    for (const key of keys) f.asset(key);
    f.asset(`assets/${id}`);
    const inlay = { asset: `assets/${id}`, type: "image", name: id, ext: "png" };
    f.put("inlays", id, inlay);
    await mature(f);

    const result = await f.lifecycle.sweep({ dryRun: false, keys, inlays: [id] });
    expect(created).toBeDefined();
    await created;
    await cleared;
    expect(result).toMatchObject({
        deleted: [keys[0]],
        skipped: [{ key: keys[1], reason: "named by snapshot" }],
        removedInlays: [],
        skippedInlays: [{ id, reason: "named by snapshot" }],
    });
    expect(syncFs.existsSync(resolveStorageKey(f.dir, keys[0])!)).toBe(false);
    expect(readFileSync(resolveStorageKey(f.dir, keys[1])!, "utf8")).toBe("A");
    expect(f.store.get(kinds.get("inlays")!, id)?.data).toEqual(inlay);
    expect(f.store.get(kinds.get("pluginStorage")!, "main")?.data).toEqual({});
});

it("admits a chat write queued by the synchronous delete turn and protects its next-batch key", async () => {
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: { ...clock.options, sweepBatchSize: 1 } });
    cleanups.push(() => s.close());
    const keys = ["assets/first", "assets/later"];
    for (const key of keys) seedSweepAsset(s, key);
    await s.create("characters", "alice", { chaId: "alice" });
    const initial = await s.json("/api/resources/batch", {
        chats: [
            {
                characterId: "alice",
                chatId: "chat",
                baseRevision: null,
                ops: [{ op: "create", chat: { message: [] } }],
            },
        ],
    });
    expect(initial.status).toBe(200);
    const revisions = (await (await s.request("/api/resources/revisions")).json()) as { chats: { revision: string }[] };
    await matureSweep(s, clock);
    const queued = defer();
    const written = defer();
    let response: Response | undefined;
    const unlink = syncFs.unlinkSync;
    const rm = fs.rm;
    vi.spyOn(syncFs, "unlinkSync").mockImplementation((file) => {
        if (String(file) === resolveStorageKey(s.savePath, keys[0])) {
            queueMicrotask(() => {
                queued.resolve();
                void s
                    .json("/api/resources/batch", {
                        chats: [
                            {
                                characterId: "alice",
                                chatId: "chat",
                                baseRevision: revisions.chats[0].revision,
                                ops: [{ op: "meta", set: { note: keys[1] } }],
                            },
                        ],
                    })
                    .then((r) => {
                        response = r;
                        written.resolve();
                    });
            });
        }
        unlink(file);
    });
    // Thumbnail cleanup is outside the synchronous turn and holds the next batch until the HTTP write lands.
    vi.spyOn(fs, "rm").mockImplementation(async (...args) => {
        if (String(args[0]).includes("thumbnails")) {
            await queued.promise;
            await written.promise;
        }
        return rm(...args);
    });
    syncBuiltinESMExports();
    const result = await s.context.assetLifecycle.sweep({ dryRun: false, keys });
    await written.promise;
    expect(response!.status).toBe(200);
    expect(result.deleted).toEqual([keys[0]]);
    expect(result.skipped).toEqual([{ key: keys[1], reason: "referenced" }]);
});

it("previews the same narrowed deletion and inlay decisions without changing files or records", async () => {
    const f = fixture();
    const free = f.asset("assets/free", 3);
    f.asset("assets/unselected", 4);
    for (const id of ["orphan", "revived"]) {
        f.asset(`assets/${id}`, 5);
        f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png" });
    }
    await mature(f);
    const request = { keys: ["assets/free"], inlays: ["orphan", "revived"] };
    const before = f.ledger();
    // Even a dry run must yield between the file and inlay batches so a queued reference is seen.
    const [preview] = await Promise.all([
        f.lifecycle.sweep({ ...request, dryRun: true }),
        nextTurn().then(() => f.chat({ note: "{{inlay::revived}}" })),
    ]);
    expect(preview).toEqual({
        deleted: ["assets/free"],
        freedBytes: 3,
        removedInlays: ["orphan"],
        skipped: [],
        skippedInlays: [{ id: "revived", reason: "referenced" }],
    });
    expect(f.ledger()).toEqual(before);
    expect(readFileSync(free)).toHaveLength(3);
    expect(f.store.get(kinds.get("inlays")!, "orphan")).not.toBeNull();
    const withdrawals = f.store.withdrawals();
    expect(await f.lifecycle.sweep({ ...request, dryRun: false })).toEqual(preview);
    expect(f.store.get(kinds.get("inlays")!, "orphan")).toBeNull();
    // A person asked for this one: no request may send the picture again.
    expect(f.store.withdrawals()).toBe(withdrawals + 1);
    expect(f.store.get(kinds.get("inlays")!, "revived")).not.toBeNull();
    expect(syncFs.existsSync(free)).toBe(false);
    expect(readFileSync(resolveStorageKey(f.dir, "assets/unselected")!)).toHaveLength(4);
    expect(readFileSync(resolveStorageKey(f.dir, "assets/orphan")!)).toHaveLength(5);
    const next = await f.lifecycle.scan();
    expect(next.unreferenced.candidates.map((x) => x.key)).toEqual(["assets/unselected"]);
    expect(f.ledger().assets).toContainEqual({ key: "assets/orphan", since: NOW + 7 * DAY, bytes: 5 });
});

it("restarts grace for an asset and inlay found referenced by a real sweep", async () => {
    const f = fixture();
    const key = "assets/revived";
    const id = "revived";
    const file = f.asset(key);
    f.put("inlays", id, { asset: "assets/inlay-image", type: "image", name: id, ext: "png" });
    await mature(f);
    f.put("pluginStorage", "main", { image: key, text: `{{inlay::${id}}}` });

    const request = { dryRun: false, keys: [key], inlays: [id] };
    expect(await f.lifecycle.sweep(request)).toMatchObject({
        skipped: [{ key, reason: "referenced" }],
        skippedInlays: [{ id, reason: "referenced" }],
    });
    f.put("pluginStorage", "main", {});
    expect(await f.lifecycle.sweep(request)).toMatchObject({ deleted: [], removedInlays: [] });
    expect(readFileSync(file)).toHaveLength(1);
    expect(f.store.get(kinds.get("inlays")!, id)).not.toBeNull();
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(f.ledger()).toEqual({
        assets: [{ key, since: NOW + 7 * DAY, bytes: 1 }],
        inlays: [{ id, since: NOW + 7 * DAY }],
    });
});

it("keeps inlays that plugin storage or chat variables name only by their bare id", async () => {
    const f = fixture();
    const inlay = (id: string) => {
        f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png" });
        return id;
    };
    const named: Record<string, string> = {};
    const name = (place: string, id: string = randomUUID()) => (named[place] = inlay(id));
    f.put("pluginStorage", "main", {
        // The app stores a plugin's key behind the plugin's name.
        _ownedPluginStorage: {
            "gallery\u0000portrait": name("plugin value"),
            [`gallery\u0000${name("plugin key")}`]: { caption: "At the lake" },
            "gallery\u0000list": JSON.stringify({ images: [name("plugin JSON text")] }),
            "gallery\u0000custom": name("custom id", "cover image"),
        },
        _safeLocalPluginStorage: { cover: [name("shared plugin value")] },
    });
    f.put("globalChatVariables", "main", { portrait: name("global variable") });
    f.chat(
        // A Lua script's saved state is JSON text.
        { scriptstate: { $portrait: name("chat variable"), $__scene: JSON.stringify(name("Lua state")) } },
        [
            {
                role: "char",
                data: "Hi",
                chatId: "m",
                scriptstateCheckpoint: { before: { $portrait: name("variable before the reply") } },
                candidates: [
                    { id: "a", data: "Hi" },
                    { id: "b", data: "Hello", scriptstateAfter: { $portrait: name("variable of another reply") } },
                ],
            },
        ],
    );
    f.store.applyChanges({
        chats: [
            {
                characterId: "alice",
                chatId: "saved",
                baseRevision: null,
                ops: [{ op: "create", chat: { message: [], scriptstate: { $portrait: name("chat checkpoint") } } }],
            },
        ],
    });
    f.store.checkpoints.save("alice", "saved", "Saved", "manual");
    f.db.exec("UPDATE chatMetadata SET meta = '{}' WHERE chatSeq = (SELECT seq FROM chats WHERE id = 'saved')");
    const unnamed = inlay(randomUUID());

    const nextScan = startAssetSchedule(f.lifecycle);
    await nextScan();
    f.setNow(NOW + 8 * DAY);
    await nextScan();

    expect(f.lifecycle.report().complete, f.lifecycle.report().reasons.join("\n")).toBe(true);
    const kept = (id: string) => f.store.get(kinds.get("inlays")!, id) !== null;
    expect(Object.keys(named).filter((place) => !kept(named[place]))).toEqual([]);
    expect(kept(unnamed)).toBe(false);
});

it("leaves an unnamed inlay from the old browser for a person to delete", async () => {
    const f = fixture();
    const inlay = (id: string, mark = {}) => {
        f.asset(`assets/${id}`);
        f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png", ...mark });
    };
    inlay("moved", { fromBrowser: true });
    inlay("unnamed");
    const kept = () => ["moved", "unnamed"].filter((id) => f.store.get(kinds.get("inlays")!, id) !== null);

    const nextScan = startAssetSchedule(f.lifecycle);
    await nextScan();
    f.setNow(NOW + 9 * DAY);
    await nextScan();
    expect(f.lifecycle.report().complete, f.lifecycle.report().reasons.join("\n")).toBe(true);
    expect(kept()).toEqual(["moved"]);

    // The Storage page still lists it and can delete it.
    expect(f.lifecycle.report().orphanInlays.records).toMatchObject([{ id: "moved", since: NOW }]);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: ["moved"] })).toMatchObject({
        removedInlays: ["moved"],
    });
    expect(kept()).toEqual([]);
});

it("keeps an inlay whose bare id only a snapshot's plugin storage holds, and indexes no other text", async () => {
    const f = fixture();
    const id = randomUUID();
    f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png" });
    f.put("pluginStorage", "main", { portrait: id, theme: "dark", session: randomUUID() });
    await f.snapshots.snapshotNow();
    f.put("pluginStorage", "main", {});
    await mature(f);
    expect(f.lifecycle.report().orphanInlays.records).toEqual([]);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: [id] })).toMatchObject({ removedInlays: [] });
    const ledger = new DatabaseSync(path.join(f.dir, "data", "asset-lifecycle.sqlite"), { readOnly: true });
    try {
        expect(ledger.prepare("SELECT id FROM snapshotInlays").all()).toEqual([{ id }]);
    } finally {
        ledger.close();
    }
});

it.each([
    ["narrowed", 0],
    ["full", 1000],
])("finds a bare inlay id stored after the scan in the %s check before deletion", async (_, fullRemarkMaxRows) => {
    const f = fixture({ fullRemarkMaxRows });
    const ids = Array.from({ length: 4 }, () => randomUUID());
    for (const id of ids) f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png" });
    const seq = f.chat();
    await mature(f);
    f.put("pluginStorage", "main", { _ownedPluginStorage: { "gallery\u0000portrait": ids[0] } });
    f.db
        .prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = ?")
        .run(JSON.stringify({ scriptstate: { $portrait: ids[1] } }), seq);
    f.store.checkpoints.save("alice", "chat", "Saved", "manual");
    f.db
        .prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = ?")
        .run(JSON.stringify({ GLGlobalVariables: { portrait: ids[2] } }), seq);

    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: ids })).toMatchObject({
        removedInlays: [ids[3]],
        skippedInlays: ids.slice(0, 3).map((id) => ({ id, reason: "referenced" })),
    });
});

it("keeps rewritten orphan metadata until a full grace after its next complete scan", async () => {
    const f = fixture({ graceMs: 7 * DAY });
    const id = "rewritten-orphan-before-message";
    const data = { asset: `assets/${id}`, type: "image", name: id, ext: "png" };
    f.asset(data.asset);
    f.put("inlays", id, data);
    await mature(f);
    const scanned = f.store.get(kinds.get("inlays")!, id)!;

    // The script reuses the id, but its referencing message has not been written yet.
    f.put("inlays", id, data);
    const rewritten = f.store.get(kinds.get("inlays")!, id)!;
    expect(rewritten.revision).not.toBe(scanned.revision);
    for (const dryRun of [true, false]) {
        expect(await f.lifecycle.sweep({ dryRun, keys: [], inlays: [id] })).toMatchObject({
            removedInlays: [],
            skippedInlays: [{ id, reason: "replaced" }],
        });
        expect(f.store.get(kinds.get("inlays")!, id)).toEqual(rewritten);
        expect(f.ledger().inlays).toEqual(dryRun ? [{ id, since: NOW }] : []);
    }

    f.setNow(NOW + 8 * DAY);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(f.ledger().inlays).toEqual([{ id, since: NOW + 8 * DAY }]);
    f.setNow(NOW + 15 * DAY - 1);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: [id] })).toMatchObject({
        removedInlays: [],
        skippedInlays: [{ id, reason: "not an orphan past the grace" }],
    });
    f.setNow(NOW + 15 * DAY);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(await f.lifecycle.sweep({ dryRun: true, keys: [], inlays: [id] })).toMatchObject({
        removedInlays: [id],
        skippedInlays: [],
    });

    f.chat({}, [{ role: "char", data: `{{inlay::${id}}}` }]);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: [id] })).toMatchObject({
        removedInlays: [],
        skippedInlays: [{ id, reason: "referenced" }],
    });
    expect(f.store.get(kinds.get("inlays")!, id)).toEqual(rewritten);
    expect(readFileSync(resolveStorageKey(f.dir, data.asset)!)).toEqual(Buffer.from("A"));
});

it("keeps a claimed orphan while its referencing message is pending", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    const f = fixture({ graceMs: 7 * DAY });
    const id = "claimed-orphan-before-message";
    f.asset(`assets/${id}`);
    f.put("inlays", id, { asset: `assets/${id}`, type: "image", name: id, ext: "png" });
    await mature(f);
    const record = f.store.get(kinds.get("inlays")!, id)!;
    claimInlayId(id);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: [id] })).toMatchObject({
        removedInlays: [],
        skippedInlays: [{ id, reason: "leased" }],
    });
    expect(f.store.get(kinds.get("inlays")!, id)).toEqual(record);

    f.chat({}, [{ role: "char", data: `{{inlayed::${id}}}` }]);
    expect((await f.lifecycle.scan()).orphanInlays.records).toEqual([]);
    expect(f.store.get(kinds.get("inlays")!, id)).toEqual(record);
    expect(readFileSync(resolveStorageKey(f.dir, `assets/${id}`)!)).toEqual(Buffer.from("A"));
});

it("restarts orphan maturity when a day-three rewrite is first scanned on day seven", async () => {
    const f = fixture({ graceMs: 7 * DAY });
    const id = "rewritten-orphan-between-scans";
    const data = { asset: `assets/${id}`, type: "image", name: id, ext: "png" };
    f.asset(data.asset);
    f.put("inlays", id, data);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(f.ledger().inlays).toEqual([{ id, since: NOW }]);
    f.setNow(NOW + 3 * DAY);
    f.put("inlays", id, data);
    const rewritten = f.store.get(kinds.get("inlays")!, id)!;
    f.setNow(NOW + 7 * DAY);
    expect((await f.lifecycle.scan()).complete).toBe(true);
    expect(await f.lifecycle.sweep({ dryRun: false, keys: [], inlays: [id] })).toMatchObject({
        removedInlays: [],
        skippedInlays: [{ id, reason: "not an orphan past the grace" }],
    });
    expect(f.ledger().inlays).toEqual([{ id, since: NOW + 7 * DAY }]);
    f.chat({}, [{ role: "char", data: `{{inlay::${id}}}` }]);
    expect((await f.lifecycle.scan()).orphanInlays.records).toEqual([]);
    expect(f.store.get(kinds.get("inlays")!, id)).toEqual(rewritten);
});

it("skips a republished file and a filesystem error while deleting the other candidate", async () => {
    const f = fixture();
    const keys = ["assets/young", "assets/denied", "assets/deleted"];
    const files = keys.map((key) => f.asset(key, 2));
    await mature(f);
    utimesSync(files[0], (NOW + 7 * DAY) / 1000, (NOW + 7 * DAY) / 1000);
    const unlink = syncFs.unlinkSync;
    vi.spyOn(syncFs, "unlinkSync").mockImplementation((file) => {
        if (String(file) === files[1]) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        unlink(file);
    });
    syncBuiltinESMExports();
    const result = await f.lifecycle.sweep({ dryRun: false, keys });
    expect(result.deleted).toEqual([keys[2]]);
    expect(result.freedBytes).toBe(2);
    expect(result.skipped).toEqual([
        { key: keys[0], reason: "young" },
        { key: keys[1], reason: expect.stringContaining("permission denied") },
    ]);
    expect(files.map((file) => syncFs.existsSync(file))).toEqual([true, true, false]);
    expect(f.ledger().assets.map((r) => r.key)).toEqual([keys[1], keys[0]]);
});

it("rejects overlong sweep members before lifecycle work and admits the key and inlay limits", async () => {
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: clock.options });
    cleanups.push(() => s.close());
    const sweep = vi.spyOn(s.context.assetLifecycle, "sweep");
    const key = "assets/" + "a".repeat(255);
    const id = "i".repeat(512);

    for (const members of [{ keys: ["assets/valid", key + "a"] }, { inlays: ["valid", id + "i"] }]) {
        const response = await s.json("/api/assets/sweep", { dryRun: true, ...members });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "Expected dryRun and optional keys/inlays string arrays" });
        expect(sweep).not.toHaveBeenCalled();
    }

    await matureSweep(s, clock);
    const response = await s.json("/api/assets/sweep", { dryRun: true, keys: [key], inlays: [id] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
        deleted: [],
        freedBytes: 0,
        removedInlays: [],
        skipped: [{ key, reason: "not a candidate" }],
        skippedInlays: [{ id, reason: "not an orphan past the grace" }],
    });
});

it.each(["uptime", "other process", "epoch", "incomplete", "stale"])(
    "refuses sweep with 409 for %s even when files are candidates",
    async (failure) => {
        const clock = sweepClock();
        if (failure === "uptime") clock.setMono(3_599_999);
        const s = await createResourceTestClient({ assetLifecycle: clock.options });
        cleanups.push(() => s.close());
        const file = seedSweepAsset(s, "assets/keep");
        await matureSweep(s, clock);
        if (failure === "stale") clock.setMono(7_200_001);
        if (failure === "incomplete") {
            const snapshot = await s.context.snapshots.snapshotNow();
            writeFileSync(path.join(s.savePath, "backups", snapshot.id + ".sqlite"), "broken");
            expect((await s.context.assetLifecycle.scan()).complete).toBe(false);
        }
        if (failure === "epoch") {
            const snapshot = await s.context.snapshots.snapshotNow();
            expect((await s.request(`/api/backups/${snapshot.id}/restore`, { method: "POST" })).status).toBe(200);
            await s.readEpoch();
        }
        if (failure === "other process") {
            await s.context.dispose();
            const fresh = await createResourceTestClient({ rootDir: s.rootDir, assetLifecycle: clock.options });
            cleanups.push(() => fresh.close());
            const denied = await fresh.json("/api/assets/sweep", { dryRun: false });
            expect(denied.status).toBe(409);
            expect(await denied.json()).toEqual({ error: "No scan from this process" });
            // Fresh store connections restart their counters: equality cannot authenticate a persisted mark.
            const comparison = fixture();
            const markCount = comparison.store.writeCount();
            await mature(comparison);
            expect(comparison.store.writeCount()).toBe(markCount);
            const reopened = createResourceStore({
                file: path.join(comparison.dir, "data", "resources.sqlite"),
                kinds,
            });
            const kind = kinds.get("pluginStorage")!;
            for (let i = 0; i < markCount; i++)
                reopened.put(kind, "main", { nonce: i }, reopened.get(kind, "main")?.revision ?? null);
            const other = createAssetLifecycle({
                savePath: comparison.dir,
                store: reopened,
                snapshots: comparison.snapshots,
                ...clock.options,
            });
            try {
                expect(reopened.writeCount()).toBe(markCount);
                expect(() => other.sweep({ dryRun: false })).toThrow("No scan from this process");
            } finally {
                await other.close();
                reopened.close();
            }
        } else {
            const response = await s.json("/api/assets/sweep", { dryRun: false });
            expect(response.status).toBe(409);
        }
        expect(readFileSync(file, "utf8")).toBe("old bytes");
        if (failure === "uptime") {
            clock.setMono(3_600_000);
            const allowed = await s.json("/api/assets/sweep", { dryRun: false });
            expect(allowed.status).toBe(200);
            expect(await allowed.json()).toMatchObject({ deleted: ["assets/keep"] });
        }
    },
);

it("selects live rows by asset URL prefix as written with the hex in either case, and by other needles in any case", () => {
    const f = fixture();
    const url = "/api/asset/" + Buffer.from("assets/portrait.png").toString("hex");
    const image = url.replace("/api/asset/", "/sw/img/");
    const upperHex = (value: string) => value.replace(/[0-9a-f]+$/, (digits) => digits.toUpperCase());
    const rows = {
        "lower hex": url,
        "upper hex": upperHex(image),
        escaped: "escaped",
        "upper prefix": url.toUpperCase(),
        "other text": "LIGHTHOUSE",
    };
    for (const [chaId, desc] of Object.entries(rows)) f.put("characters", chaId, { chaId, desc });
    f.db
        .prepare("UPDATE resources SET data = ? WHERE kind = 'characters' AND id = 'escaped'")
        .run(JSON.stringify({ chaId: "escaped", desc: url }).replaceAll("/", "\\/"));
    const visited = (...lowerNeedles: string[]) => {
        const ids: string[] = [];
        f.store.readAssetReferenceText({ needles: [], lowerNeedles }, (text) => ids.push(JSON.parse(text).chaId));
        return ids.sort();
    };
    expect(visited(url, image)).toEqual(["escaped", "lower hex", "upper hex"]);
    expect(visited(url, image, "lighthouse")).toEqual(Object.keys(rows).sort());
});

it("fails closed when a post-mark live row cannot be decoded", async () => {
    const f = fixture();
    const file = f.asset("assets/keep-on-error");
    await mature(f);
    f.put("pluginStorage", "main", { text: "assets/keep-on-error" });
    f.db.prepare("UPDATE resources SET data = ? WHERE kind = 'pluginStorage'").run('{"text":"assets/broken"');
    const result = await f.lifecycle.sweep({ dryRun: false });
    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([
        { key: "assets/keep-on-error", reason: expect.stringContaining("re-mark failed") },
    ]);
    expect(readFileSync(file, "utf8")).toBe("A");
});

it("answers compact scan with only running and version while full scan and running conflicts keep their shapes", async () => {
    const release = defer();
    const clock = sweepClock();
    const s = await createResourceTestClient({
        assetLifecycle: {
            ...clock.options,
            statfs: async () => {
                await release.promise;
                return { bavail: 3, bsize: 1024, blocks: 8 };
            },
        },
    });
    cleanups.push(() => s.close());
    const before = s.context.assetLifecycle.report();
    const scan = vi.spyOn(s.context.assetLifecycle, "scan");
    try {
        const compact = await s.request("/api/assets/scan?compact=1", { method: "POST" });
        expect(compact.status).toBe(202);
        expect(await compact.json()).toEqual({ running: true, version: before.version });
        for (const suffix of ["", "?compact=1"]) {
            const conflict = await s.request(`/api/assets/scan${suffix}`, { method: "POST" });
            expect(conflict.status).toBe(409);
            expect(await conflict.json()).toEqual({ error: "A scan or sweep is already running" });
        }
    } finally {
        release.resolve();
        await scan.mock.results[0].value;
    }
    const report = s.context.assetLifecycle.report();
    scan.mockResolvedValue(report);
    const full = await s.request("/api/assets/scan", { method: "POST" });
    expect(full.status).toBe(202);
    expect(await full.json()).toEqual(report);
});

it("negotiates compression on large asset report, scan (202), and sweep (200) responses while preserving no-store and errors", async () => {
    const clock = sweepClock();
    const s = await createResourceTestClient({ assetLifecycle: clock.options });
    cleanups.push(() => s.close());

    // Build >32 KiB report/sweep payloads via mocked lifecycle responses so the route test stays fast.
    const bigCandidates = Array.from({ length: 200 }, (_, i) => ({
        key: `assets/${String(i).padStart(4, "0")}-${"k".repeat(180)}.png`,
        bytes: 128,
        since: NOW,
    }));
    const baseReport = s.context.assetLifecycle.report();
    const largeReport = {
        ...baseReport,
        unreferenced: {
            ...baseReport.unreferenced,
            count: bigCandidates.length,
            bytes: bigCandidates.length * 128,
            candidates: bigCandidates,
            total: bigCandidates.length,
        },
    };
    const largeSweep = {
        deleted: bigCandidates.map((c) => c.key),
        freedBytes: bigCandidates.length * 128,
        removedInlays: [],
        skipped: [],
        skippedInlays: [],
    };
    expect(Buffer.byteLength(JSON.stringify(largeReport))).toBeGreaterThan(COMPRESS_MIN_BYTES);
    expect(Buffer.byteLength(JSON.stringify(largeSweep))).toBeGreaterThan(COMPRESS_MIN_BYTES);

    vi.spyOn(s.context.assetLifecycle, "report").mockReturnValue(largeReport);
    vi.spyOn(s.context.assetLifecycle, "scan").mockResolvedValue(largeReport);
    vi.spyOn(s.context.assetLifecycle, "sweep").mockResolvedValue(largeSweep);

    const decode = (encoding: string | null, raw: Buffer) =>
        JSON.parse(
            (encoding === "zstd"
                ? zlib.zstdDecompressSync(raw)
                : encoding === "gzip"
                  ? zlib.gunzipSync(raw)
                  : raw
            ).toString("utf8"),
        );

    for (const [accept, encoding] of [
        ["gzip, zstd", "zstd"],
        ["gzip", "gzip"],
        ["identity", null],
    ] as const) {
        const reportRes = await s.request("/api/assets/report", { headers: { "accept-encoding": accept } });
        expect(reportRes.status, `report ${accept}`).toBe(200);
        expect(reportRes.headers.get("content-encoding"), `report ${accept}`).toBe(encoding);
        expect(reportRes.headers.get("cache-control"), `report ${accept}`).toBe("no-store");
        expect(reportRes.headers.get("vary"), `report ${accept}`).toContain("Accept-Encoding");
        expect(decode(encoding, Buffer.from(await reportRes.arrayBuffer()))).toEqual(largeReport);

        const scanRes = await s.request("/api/assets/scan", {
            method: "POST",
            headers: { "accept-encoding": accept },
        });
        expect(scanRes.status, `scan ${accept}`).toBe(202);
        expect(scanRes.headers.get("content-encoding"), `scan ${accept}`).toBe(encoding);
        expect(scanRes.headers.get("cache-control"), `scan ${accept}`).toBe("no-store");
        expect(scanRes.headers.get("vary"), `scan ${accept}`).toContain("Accept-Encoding");
        expect(decode(encoding, Buffer.from(await scanRes.arrayBuffer()))).toEqual(largeReport);

        const sweepRes = await s.json(
            "/api/assets/sweep",
            { dryRun: true },
            { headers: { "accept-encoding": accept } },
        );
        expect(sweepRes.status, `sweep ${accept}`).toBe(200);
        expect(sweepRes.headers.get("content-encoding"), `sweep ${accept}`).toBe(encoding);
        expect(sweepRes.headers.get("cache-control"), `sweep ${accept}`).toBe("no-store");
        expect(sweepRes.headers.get("vary"), `sweep ${accept}`).toContain("Accept-Encoding");
        expect(decode(encoding, Buffer.from(await sweepRes.arrayBuffer()))).toEqual(largeSweep);
    }

    // Status polling and error responses remain uncompressed and unchanged.
    const statusRes = await s.request("/api/assets/status", { headers: { "accept-encoding": "zstd, gzip" } });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("content-encoding")).toBeNull();
    expect(statusRes.headers.get("vary")).toBeNull();
    expect(statusRes.headers.get("cache-control")).toBe("no-store");

    const badSweep = await s.json(
        "/api/assets/sweep",
        { dryRun: "nope" },
        { headers: { "accept-encoding": "zstd, gzip" } },
    );
    expect(badSweep.status).toBe(400);
    expect(badSweep.headers.get("content-encoding")).toBeNull();
    expect(badSweep.headers.get("vary")).toBeNull();
    expect(badSweep.headers.get("cache-control")).toBe("no-store");
});
