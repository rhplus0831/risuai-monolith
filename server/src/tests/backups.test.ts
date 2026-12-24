// @vitest-environment node
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { WorkerOptions } from "node:worker_threads";
import sharp from "sharp";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { BackupArchiveManifest } from "../../../shared/resources.ts";
import { AssetVerification, assetVerification } from "../http/assetVerification.ts";
import { MAX_ARCHIVE_RECORDS } from "../data/archive.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import { diskNeeded, diskWithFree, liveBytes, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
import {
    archiveOf,
    assetFiles,
    backupsDir,
    character,
    createBackupHarness,
    databaseBytes,
    defer,
    exportArchive,
    expectNoStagedRebuild,
    importArchive,
    listBackups,
    manifestOf,
    observeFileReads,
    readAsset,
    restore,
    seedStagedRebuild,
    stored,
    tmpDir,
    writeAsset,
    writtenRows,
} from "./backupsHarness.ts";
import { pacedBody } from "./fileImportHarness.ts";
import { buildArchive, hex, parseArchive, testRestoreRunner, waitFor, type ResourceTestClient } from "./testSupport.ts";
import { readSnapshot } from "./stagedRestore.ts";

const scrub = vi.hoisted(() => ({
    start: undefined as ((options: WorkerOptions | undefined) => object) | undefined,
}));
vi.mock("node:worker_threads", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:worker_threads")>();
    return {
        ...actual,
        Worker: new Proxy(actual.Worker, {
            construct(Worker, [entry, options]: [string | URL, WorkerOptions?]) {
                if (scrub.start && String(entry).endsWith("/exportScrub/worker.ts")) return scrub.start(options);
                return new Worker(entry, options);
            },
        }),
    };
});

class HeldScrub extends EventEmitter {
    readonly source: string;
    readonly output: string;
    readonly resourceLimits: WorkerOptions["resourceLimits"];
    readonly exit = defer();
    readonly terminate = vi.fn(async () => {
        await this.exit.promise;
        return 0;
    });

    constructor(source: string, output: string, resourceLimits: WorkerOptions["resourceLimits"]) {
        super();
        this.source = source;
        this.output = output;
        this.resourceLimits = resourceLimits;
    }

    async complete() {
        await fs.copyFile(this.source, this.output);
        this.emit("message", { type: "done", result: { selectedKeys: [], referencedKeys: [] } });
        this.exit.resolve();
    }
}

function holdScrubs() {
    onTestFinished(() => {
        scrub.start = undefined;
    });
    return async (s: ResourceTestClient, signal?: AbortSignal) => {
        const started = new Promise<HeldScrub>((resolve) => {
            scrub.start = (options) => {
                const input: unknown = options?.workerData;
                if (
                    !input ||
                    typeof input !== "object" ||
                    !("source" in input) ||
                    typeof input.source !== "string" ||
                    !("output" in input) ||
                    typeof input.output !== "string"
                ) {
                    throw new Error("Missing scrub file paths");
                }
                const worker = new HeldScrub(input.source, input.output, options?.resourceLimits);
                resolve(worker);
                return worker;
            };
        });
        const pending = s.json("/api/backups/export", {}, { signal });
        const first = await Promise.race([started, pending]);
        return first instanceof HeldScrub ? { worker: first, pending } : { response: first };
    };
}

/** Hold the copy until the export has actually queued, even if creating its staging folder yields. */
function holdExportCopy(s: ResourceTestClient, signal: AbortSignal) {
    const holding = defer(signal);
    const queued = defer();
    const { snapshots } = s.context;
    const exclusive = snapshots.exclusive;
    const lock = exclusive(() => holding.promise);
    vi.spyOn(snapshots, "exclusive").mockImplementationOnce(<T>(fn: () => Promise<T>) => {
        const pending = exclusive(fn);
        queued.resolve();
        return pending;
    });
    return {
        async wait(exporting: Promise<unknown>) {
            expect(await Promise.race([queued.promise.then(() => "queued"), exporting.then(() => "finished")])).toBe(
                "queued",
            );
        },
        release() {
            holding.resolve();
            return lock;
        },
    };
}

const { defaultServer } = createBackupHarness();

describe("POST /api/backups/export", () => {
    it("reports sorted unique missing references in a full backup without treating prose as an asset key", async () => {
        const s = await defaultServer();
        await s.create(
            "characters",
            "c",
            character("c", {
                image: "assets/missing_ref.png",
                emotionImages: [["missing", "assets/missing_ref.png"]],
            }),
        );
        const created = await s.json("/api/resources/batch", {
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                message: [
                                    { chatId: "prose", role: "user", data: "assets/absent.png is mentioned" },
                                    { chatId: "key", role: "char", data: "assets/missing_ref.png" },
                                ],
                            },
                        },
                    ],
                },
            ],
        });
        expect(created.status).toBe(200);
        expect(assetFiles(s)).toEqual([]);
        const records = parseArchive(await exportArchive(s, {}));
        expect(records.map(({ name }) => name)).toEqual(["manifest.json", "resources.sqlite"]);
        expect(JSON.parse(records[0].data.toString("utf8"))).toMatchObject({
            partial: false,
            assets: [],
            missing: ["assets/absent.png", "assets/missing_ref.png"],
        });
    });

    it("reports references up to two JSON-string layers deep in a full backup and decodes no third layer", async () => {
        // The slash stays escaped in every outer layer, so only decoding the innermost string shows the key.
        const nested = (key: string, layers: number) => {
            let text = JSON.stringify({ img: key }).replace("assets/", "assets\\u002f");
            for (let layer = 1; layer < layers; layer++) text = JSON.stringify({ inner: text });
            return text;
        };
        const s = await defaultServer();
        await s.create(
            "characters",
            "c",
            character("c", {
                desc: nested("assets/two_layers.png", 2),
                personality: nested("assets/three_layers.png", 3),
            }),
        );
        const [manifest] = parseArchive(await exportArchive(s, {}));
        expect(JSON.parse(manifest.data.toString("utf8"))).toMatchObject({ missing: ["assets/two_layers.png"] });
    });

    it("answers 413 and removes staging when the scrub worker runs out of its limited memory", async () => {
        const s = await defaultServer();
        const started = await holdScrubs()(s);
        if (!started.worker) throw new Error(`Export was refused: ${started.response.status}`);
        const { worker, pending } = started;
        const staging = path.dirname(worker.source);
        expect(existsSync(staging)).toBe(true);
        worker.emit(
            "error",
            Object.assign(new Error("Worker terminated due to reaching memory limit: JS heap out of memory"), {
                code: "ERR_WORKER_OUT_OF_MEMORY",
            }),
        );
        worker.exit.resolve();
        const response = await pending;
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
            error: expect.stringMatching(/database is too large for this server's export memory limit/),
        });
        expect(existsSync(staging)).toBe(false);
        // The stand-in raises the error itself; the real worker does only with a limit on its heap.
        expect(worker.resourceLimits?.maxOldGenerationSizeMb).toBeGreaterThan(0);
    });

    it("exports a readable partial archive without running VACUUM on the serving thread", async () => {
        const s = await defaultServer();
        await s.create("characters", "alice", character("alice", { image: "assets/alice.png" }));
        await writeAsset(s, "assets/alice.png", "ALICE");
        await writeAsset(s, "assets/unreferenced.png", "UNREFERENCED");
        // Worker threads have their own DatabaseSync prototype; these call-through spies observe the serving thread.
        const exec = vi.spyOn(DatabaseSync.prototype, "exec");
        const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");

        const records = parseArchive(await exportArchive(s, { partial: true }));
        const statements = [...exec.mock.calls, ...prepare.mock.calls].map(([sql]) => sql);
        expect(statements.filter((sql) => /\bVACUUM\b/i.test(sql))).toEqual([]);
        expect(records.map((r) => r.name)).toEqual(["manifest.json", "resources.sqlite", "assets/alice.png"]);
        expect(JSON.parse(records[0].data.toString("utf-8"))).toMatchObject({
            version: 2,
            partial: true,
            assets: ["assets/alice.png"],
            missing: [],
        });
        expect(records[2].data).toEqual(Buffer.from("ALICE"));
        const extracted = path.join(s.rootDir, "partial.sqlite");
        writeFileSync(extracted, records[1].data);
        const alice = readSnapshot(extracted).rows.find((r) => r.kind === "characters" && r.id === "alice")!;
        expect(JSON.parse(alice.text).image).toBe("assets/alice.png");
    });

    it("preflights the staging copy and vacuum output before creating an export directory", async () => {
        let free = Number.MAX_SAFE_INTEGER;
        const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
        await s.create("characters", "alice", character("alice"));
        const needed = diskNeeded(2 * liveBytes(s.savePath));
        const mkdir = vi.spyOn(fs, "mkdir");
        free = 0;

        const response = await s.json("/api/backups/export", {});
        expect(response.status).toBe(507);
        expect(await response.json()).toEqual({ error: "Insufficient Storage", needed, free: 0 });
        // Cleanup could hide an allocation; the call history also catches a directory created and then removed.
        expect(
            mkdir.mock.calls.filter(
                ([target]) =>
                    path.dirname(String(target)) === tmpDir(s) && path.basename(String(target)).startsWith("export-"),
            ),
        ).toEqual([]);
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("keeps one export's disk reservation through scrubbing and streaming", async () => {
        let free = Number.MAX_SAFE_INTEGER;
        const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
        free = diskNeeded(2 * liveBytes(s.savePath));
        const start = holdScrubs();
        const statusOfCompetingExport = async () => {
            const started = await start(s);
            if (started.worker) await started.worker.complete();
            const response = started.response ?? (await started.pending);
            await response.arrayBuffer();
            return response.status;
        };

        const first = await start(s);
        if (!first.worker) throw new Error(`First export was refused: ${first.response.status}`);
        let response: Response | undefined;
        try {
            expect.soft(await statusOfCompetingExport(), "while the worker is scrubbing").toBe(507);
            await first.worker.complete();
            response = await first.pending;
            expect(response.status).toBe(200);
            expect.soft(await statusOfCompetingExport(), "while the archive is streaming").toBe(507);
            expect(parseArchive(new Uint8Array(await response.arrayBuffer())).map(({ name }) => name)).toEqual([
                "manifest.json",
                "resources.sqlite",
            ]);
        } finally {
            if (!response) {
                await first.worker.complete();
                response = await first.pending;
            }
            if (!response.bodyUsed) await response.body?.cancel();
        }
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect(await statusOfCompetingExport()).toBe(200);
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it.each(["disconnect", "shutdown"] as const)(
        "waits for the scrub worker to exit after %s before removing staging",
        async (end) => {
            const s = await defaultServer();
            const abort = new AbortController();
            const started = await holdScrubs()(s, abort.signal);
            if (!started.worker) throw new Error(`Export was refused: ${started.response.status}`);
            const { worker, pending } = started;
            const staging = path.dirname(worker.source);
            const settled = vi.fn();
            const response = pending.then((value) => {
                settled();
                return value;
            });
            try {
                expect(existsSync(staging)).toBe(true);
                if (end === "disconnect") abort.abort();
                else s.context.beginShutdown();
                expect(worker.terminate).toHaveBeenCalledOnce();
                await nextTurn();
                expect(settled).not.toHaveBeenCalled();
                expect(existsSync(staging)).toBe(true);
            } finally {
                if (worker.terminate.mock.calls.length) worker.exit.resolve();
                else await worker.complete();
                const result = await response;
                if (result.ok) await result.body?.cancel();
            }
            expect((await response).status).toBe(end === "disconnect" ? 400 : 503);
            expect(existsSync(staging)).toBe(false);
        },
    );

    it("streams the manifest, a fresh snapshot, and every asset of the assets namespace under its logical key", async () => {
        const s = await defaultServer();
        await s.create("characters", "a", character("a"));
        const portrait = await sharp({
            create: { width: 1024, height: 1536, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } },
        })
            .png()
            .toBuffer();
        const written = await s.request("/api/write", {
            method: "POST",
            headers: { "file-path": hex("assets/b.png") },
            body: new Uint8Array(portrait),
        });
        expect(written.status).toBe(200);
        await written.arrayBuffer();
        const thumbnail = await s.request(`/api/asset/${hex("assets/b.png")}?w=256`);
        expect(thumbnail.status).toBe(200);
        expect(thumbnail.headers.get("content-type")).toBe("image/webp");
        const thumbnailBytes = Buffer.from(await thumbnail.arrayBuffer());
        const cachePath = path.join(s.savePath, "cache", "thumbnails");
        const keyDirectories = readdirSync(cachePath);
        expect(keyDirectories).toHaveLength(1);
        const cacheFiles = readdirSync(path.join(cachePath, keyDirectories[0]));
        expect(cacheFiles).toHaveLength(1);
        expect(cacheFiles[0]).toMatch(/\.webp$/);
        expect(readFileSync(path.join(cachePath, keyDirectories[0], cacheFiles[0]))).toEqual(thumbnailBytes);
        await writeAsset(s, "assets/a.webp", "WEBP-A");
        await writeAsset(s, "assets/한글 name/x", "KO");
        mkdirSync(path.join(s.savePath, "assets", "subfolder"));
        writeFileSync(path.join(s.savePath, "assets", "Not-Canonical.png"), "skipped");
        await writeAsset(s, "database/database.bin", "not an asset");

        const records = parseArchive(await exportArchive(s));
        expect(records.some((record) => record.name.includes("cache/") || cacheFiles.includes(record.name))).toBe(
            false,
        );
        expect(records.map((r) => r.name)).toEqual([
            "manifest.json",
            "resources.sqlite",
            "assets/a.webp",
            "assets/b.png",
            "assets/한글 name/x",
        ]);
        const manifest = JSON.parse(records[0].data.toString("utf-8")) as BackupArchiveManifest;
        expect(manifest).toEqual({
            version: 2,
            createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            partial: false,
            assets: ["assets/a.webp", "assets/b.png", "assets/한글 name/x"],
            missing: [],
        });
        expect(records.slice(2).map((r) => r.data)).toEqual([Buffer.from("WEBP-A"), portrait, Buffer.from("KO")]);
        const extracted = path.join(s.rootDir, "extracted.sqlite");
        writeFileSync(extracted, records[1].data);
        expect(writtenRows(readSnapshot(extracted).rows).map((r) => r.id)).toEqual(["a"]);
        expect(readdirSync(tmpDir(s))).toEqual([]);
        // An export is not a retained snapshot.
        expect(await listBackups(s)).toEqual([]);
    });

    it("exports all stored assets and reports missing references with `partial: false`", async () => {
        const s = await defaultServer();
        await s.create("characters", "alice", character("alice", { image: "assets/missing.png" }));
        await writeAsset(s, "assets/unreferenced.png", "A");

        const records = parseArchive(await exportArchive(s, { partial: false }));
        expect(records.map((r) => r.name)).toEqual(["manifest.json", "resources.sqlite", "assets/unreferenced.png"]);
        expect(JSON.parse(records[0].data.toString("utf-8"))).toMatchObject({
            partial: false,
            assets: ["assets/unreferenced.png"],
            missing: ["assets/missing.png"],
        });
    });

    it("rejects non-boolean partial values including asset key lists", async () => {
        const s = await defaultServer();
        for (const partial of [["assets/a.png"], [], null, 1, "true", "false", {}]) {
            const res = await s.json("/api/backups/export", { partial });
            expect(res.status, JSON.stringify(partial)).toBe(400);
            expect(await res.json()).toEqual({ error: "partial must be a boolean" });
        }
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("`partial: true` selects the profile images from the archived snapshot and reports the ones it lacks", async () => {
        const s = await defaultServer();
        await s.create(
            "characters",
            "alice",
            character("alice", {
                name: "Alice",
                image: "assets/alice.png",
                emotionImages: [["happy", "assets/happy.png"]],
            }),
        );
        await s.create("characters", "bob", character("bob", { name: "Bob", image: "assets/nofile.png" }));
        await s.create("characters", "carol", character("carol", { name: "Carol", image: "assets/" }));
        // A singleton the store materializes exists already; the others are created.
        const putSingleton = async (kind: string, data: unknown) => {
            const current = await s.get(kind, "main");
            const baseRevision =
                current.status === 200 ? ((await current.json()) as { revision: string }).revision : null;
            expect((await s.put(kind, "main", { baseRevision, data })).status, kind).toBe(200);
        };
        await putSingleton("personas", [{ id: "me", name: "Me", icon: "assets/me.png", personaPrompt: "", note: "" }]);
        await putSingleton("characterOrder", [
            "alice",
            { id: "f", type: "folder", name: "F", img: "assets/folder.png", data: ["bob"] },
        ]);
        const ui = (await (await s.get("ui", "main")).json()) as { data: Record<string, unknown> };
        await putSingleton("ui", { ...ui.data, customBackground: "assets/bg.png" });
        await putSingleton("presets", [{ name: "P", image: "assets/preset.png" }]);
        await putSingleton("memoryTranslateMedia", {
            NAIImgConfig: { image: "assets/input.png", character_image: "assets/style.png" },
        });
        await putSingleton("secrets", { wavespeedImage: { reference_image: "assets/reference.png" } });
        for (const key of [
            "alice",
            "happy",
            "me",
            "folder",
            "bg",
            "preset",
            "unreferenced",
            "input",
            "style",
            "reference",
        ]) {
            await writeAsset(s, `assets/${key}.png`, key.toUpperCase());
        }

        const records = parseArchive(await exportArchive(s, { partial: true }));
        const manifest = JSON.parse(records[0].data.toString("utf-8")) as BackupArchiveManifest;
        const selected = [
            "assets/alice.png",
            "assets/bg.png",
            "assets/folder.png",
            "assets/input.png",
            "assets/me.png",
            "assets/preset.png",
            "assets/reference.png",
            "assets/style.png",
        ];
        expect(manifest.partial).toBe(true);
        expect([...manifest.assets].sort()).toEqual(selected);
        // A referenced key with no file, and one that names no storage location, are reported, not fatal.
        expect([...manifest.missing].sort()).toEqual(["assets/", "assets/nofile.png"]);
        expect(records.slice(2).map((r) => r.name)).toEqual(manifest.assets);
        expect(records.slice(2).map((r) => r.data.toString("utf-8"))).toEqual(
            manifest.assets.map((key) => key.slice("assets/".length, -".png".length).toUpperCase()),
        );
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("includes an image changed while the partial export queues for its database copy", async ({ signal }) => {
        const s = await defaultServer();
        const revision = await s.create(
            "characters",
            "alice",
            character("alice", { name: "Alice", image: "assets/old.png" }),
        );
        await writeAsset(s, "assets/old.png", "OLD");
        await writeAsset(s, "assets/new.png", "NEW");
        const copy = holdExportCopy(s, signal);
        const exporting = exportArchive(s, { partial: true });
        let archive: Uint8Array;
        try {
            await copy.wait(exporting);
            const res = await s.put("characters", "alice", {
                baseRevision: revision,
                data: stored("alice", { name: "Alice", image: "assets/new.png" }),
            });
            expect(res.status).toBe(200);
        } finally {
            await copy.release();
            archive = await exporting;
        }
        const records = parseArchive(archive);
        const extracted = path.join(s.rootDir, "partial.sqlite");
        writeFileSync(extracted, records[1].data);
        const alice = readSnapshot(extracted).rows.find((r) => r.kind === "characters" && r.id === "alice")!;
        expect(JSON.parse(alice.text).image).toBe("assets/new.png");
        expect(JSON.parse(records[0].data.toString("utf-8"))).toMatchObject({
            partial: true,
            assets: ["assets/new.png"],
            missing: [],
        });
        expect(records.slice(2)).toEqual([{ name: "assets/new.png", data: Buffer.from("NEW") }]);
    });

    it("fails the download when a listed asset disappears after the manifest was fixed, and cleans up", async () => {
        const s = await defaultServer();
        await writeAsset(s, "assets/gone.png", "G");
        const res = await s.json("/api/backups/export", {});
        expect(res.status).toBe(200);
        expect(readdirSync(tmpDir(s))).toHaveLength(1);
        await fs.rm(path.join(s.savePath, "assets", "gone.png"));
        await expect(res.arrayBuffer()).rejects.toThrow();
        await waitFor(() => readdirSync(tmpDir(s)).length === 0);
    });

    it("removes the staging copy once when the download is cancelled mid-stream", async () => {
        const s = await defaultServer();
        await writeAsset(s, "assets/a.png", "A".repeat(100_000));
        const rm = vi.spyOn(fs, "rm");
        const res = await s.json("/api/backups/export", {});
        const reader = res.body!.getReader();
        expect((await reader.read()).done).toBe(false);
        await reader.cancel();
        // The export's tracked operation ends with its finalizer, so every removal has run once this settles.
        await s.context.snapshots.stop();
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect(rm.mock.calls.filter(([target]) => path.basename(String(target)).startsWith("export-"))).toHaveLength(1);
    });

    it.each(["disconnect", "shutdown"] as const)(
        "fails the download and removes staging on %s even when the reader stops pulling",
        async (end) => {
            const s = await defaultServer();
            await writeAsset(s, "assets/a.png", "A".repeat(100_000));
            const controller = new AbortController();
            const res = await s.json("/api/backups/export", {}, { signal: controller.signal });
            expect(res.status).toBe(200);
            const reader = res.body!.getReader();
            expect((await reader.read()).done).toBe(false);
            expect(readdirSync(tmpDir(s))).toHaveLength(1);

            // The adapter may stop pulling without cancelling while the generator waits at a yield.
            if (end === "disconnect") controller.abort();
            else s.context.beginShutdown();
            await s.context.snapshots.stop();
            expect(readdirSync(tmpDir(s))).toEqual([]);
            await expect(reader.read()).rejects.toBeDefined();
        },
    );

    it("keeps shutdown waiting for an export abandoned before its database copy", async ({ signal }) => {
        const s = await defaultServer();
        const copy = holdExportCopy(s, signal);
        const controller = new AbortController();
        const pending = s.request(
            "/api/backups/export",
            { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: controller.signal },
            null,
        );
        let stopped = false;
        let stopping: Promise<boolean>;
        try {
            await copy.wait(pending);
            controller.abort();
            await nextTurn();
            expect(readdirSync(tmpDir(s))).toHaveLength(1);
            stopping = s.context.snapshots.stop().then(() => (stopped = true));
            await nextTurn();
            expect(stopped).toBe(false);
        } finally {
            await copy.release();
        }
        const res = await pending;
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Request aborted" });
        expect(readdirSync(tmpDir(s))).toEqual([]);
        await stopping;
        expect(stopped).toBe(true);
    });

    it("waits for the staging folder when the client leaves during its creation", async ({ signal }) => {
        const s = await defaultServer();
        const original = fs.mkdir;
        const entered = defer();
        const release = defer(signal);
        vi.spyOn(fs, "mkdir").mockImplementation((async (target: string, options?: unknown) => {
            const result = await (original as (t: string, o?: unknown) => Promise<string | undefined>).call(
                fs,
                target,
                options,
            );
            if (String(target).includes(`${path.sep}export-`)) {
                entered.resolve();
                await release.promise;
            }
            return result;
        }) as typeof fs.mkdir);
        const controller = new AbortController();
        const pending = s.request(
            "/api/backups/export",
            { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: controller.signal },
            null,
        );
        let stopped = false;
        let stopping: Promise<boolean>;
        try {
            await entered.promise;
            controller.abort();
            stopping = s.context.snapshots.stop().then(() => (stopped = true));
            await nextTurn();
            expect(stopped).toBe(false);
        } finally {
            release.resolve();
        }
        const res = await pending;
        expect(res.status).toBe(400);
        expect(readdirSync(tmpDir(s))).toEqual([]);
        await stopping;
    });
});

/** With no read-ahead, the first pull means the server has admitted the upload. */
async function duringArchiveUpload(
    s: ResourceTestClient,
    bytes: Uint8Array,
    signal: AbortSignal,
    run: () => Promise<Response>,
) {
    const started = defer();
    const release = defer(signal);
    const body = new ReadableStream<Uint8Array>(
        {
            async pull(controller) {
                controller.enqueue(bytes.subarray(0, 20));
                started.resolve();
                await release.promise;
                controller.enqueue(bytes.subarray(20));
                controller.close();
            },
        },
        { highWaterMark: 0 },
    );
    const importing = importArchive(s, body);
    let concurrent: Response;
    try {
        expect(await Promise.race([started.promise.then(() => "uploading"), importing.then(() => "finished")])).toBe(
            "uploading",
        );
        concurrent = await run();
    } finally {
        release.resolve();
    }
    return { imported: await importing, concurrent };
}

describe("POST /api/backups/import", () => {
    it("discards unfinished rebuilds and staged rows on backup import and reports only nonzero omissions", async () => {
        const s = await defaultServer();
        const file = seedStagedRebuild(s);
        const archive = archiveOf(await databaseBytes(s));
        const response = await importArchive(s, archive);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ omittedStagedRebuilds: 1 });
        expectNoStagedRebuild(file);
        await s.readEpoch();
        const clean = await importArchive(s, archiveOf(await databaseBytes(s)));
        expect(clean.status).toBe(200);
        expect(await clean.json()).not.toHaveProperty("omittedStagedRebuilds");
    });

    it("restores the resources and adds only the missing assets of an exported archive", async () => {
        const source = await defaultServer();
        await source.create("characters", "a", character("a"));
        await source.create("pluginStorage", "main", { note: "u" });
        await writeAsset(source, "assets/shared.png", "SOURCE");
        await writeAsset(source, "assets/new.png", "NEW");
        const archive = await exportArchive(source);

        const target = await defaultServer();
        await target.create("characters", "z", character("z"));
        await writeAsset(target, "assets/shared.png", "TARGET");
        const oldEpoch = target.epoch;
        const res = await importArchive(target, archive);
        expect(res.status).toBe(200);
        const body = (await res.json()) as { epoch: string; assetsWritten: number; assetsSkipped: number };
        expect(body).toEqual({ epoch: expect.any(String), assetsWritten: 1, assetsSkipped: 1 });
        expect(body.epoch).not.toBe(oldEpoch);
        expect(await target.readEpoch()).toBe(body.epoch);
        expect(await readAsset(target, "assets/shared.png")).toBe("TARGET");
        expect(await readAsset(target, "assets/new.png")).toBe("NEW");
        const state = (await (await target.readKinds("characters,pluginStorage")).json()) as {
            kinds: Record<string, { id: string; data: unknown }[]>;
        };
        expect(state.kinds.characters.map((c) => [c.id, c.data])).toEqual([["a", stored("a")]]);
        expect(state.kinds.pluginStorage.map((r) => r.data)).toEqual([{ note: "u" }]);
        // The safety snapshot holds the target's previous state; staging is gone; old-epoch writes are refused.
        const backups = await listBackups(target);
        expect(backups).toHaveLength(1);
        expect(
            writtenRows(readSnapshot(path.join(backupsDir(target), `${backups[0].id}.sqlite`)).rows).map((r) => r.id),
        ).toEqual(["z"]);
        expect(readdirSync(tmpDir(target))).toEqual([]);
        expect(
            (await target.put("characters", "q", { baseRevision: null, data: character("q") }, oldEpoch)).status,
        ).toBe(412);
        expect((await target.put("characters", "q", { baseRevision: null, data: character("q") })).status).toBe(200);
    });

    it("keeps unchanged preflight verifications through cache eviction and rechecks changed files under maintenance", async () => {
        const hashes: string[] = [];
        const small = new AssetVerification({ maxEntries: 2 });
        const runner = testRestoreRunner();
        const files = ["one", "two", "three", "four"];
        const keys = files.map((text) => `assets/${createHash("sha256").update(text).digest("hex")}.png`);
        const s = await defaultServer({
            restore: {
                runner: async (input, options) => {
                    const result = await runner(input, options);
                    await fs.writeFile(path.join(s.savePath, keys[3]), "damaged after preflight");
                    return result;
                },
            },
        });
        vi.spyOn(assetVerification, "retainBatch").mockImplementation((limit) => small.retainBatch(limit));
        vi.spyOn(assetVerification, "verifyFiles").mockImplementation((entries, options) =>
            small.verifyFiles(entries, {
                ...options,
                hasher: async (handle) => {
                    const text = await handle.readFile("utf8");
                    if (s.context.snapshots.gate.active) hashes.push(text);
                    return createHash("sha256").update(text).digest("hex");
                },
            }),
        );
        for (const [i, key] of keys.entries()) seedSweepAsset(s, key, files[i]);
        const archive = archiveOf(await databaseBytes(s), Object.fromEntries(keys.map((key, i) => [key, files[i]])));
        const response = await importArchive(s, archive);
        expect(await response.json()).toMatchObject({ assetsWritten: 1, assetsSkipped: 3 });
        expect(await readAsset(s, keys[3])).toBe("four");
        expect(hashes).toEqual(["damaged after preflight"]);
        const first = path.join(s.savePath, keys[0]);
        expect(small.lookupVerification(first, await fs.stat(first, { bigint: true }))).toBe("unknown");
    });

    it("verifies added and repaired content without rereading the staged asset bytes", async () => {
        const s = await defaultServer();
        const bytes = "a".repeat(1024 * 1024 + 17);
        const named = (text: string) => `assets/${createHash("sha256").update(text).digest("hex")}.png`;
        const repaired = named(bytes),
            added = named(""),
            mismatch = named("other");
        const archive = archiveOf(await databaseBytes(s), { [repaired]: bytes, [added]: "", [mismatch]: "wrong" });
        await writeAsset(s, repaired, "broken");
        let reread = 0;
        observeFileReads(
            (file) => file.startsWith(tmpDir(s) + path.sep) && path.basename(file).startsWith("asset-"),
            (bytes) => {
                reread += bytes;
            },
        );
        const response = await importArchive(s, archive);
        expect(await response.json()).toMatchObject({ assetsWritten: 3, assetsSkipped: 0 });
        for (const key of [repaired, added, mismatch]) {
            const file = path.join(s.savePath, key);
            const stat = await fs.stat(file, { bigint: true });
            expect(assetVerification.lookupVerification(file, stat)).toBe(key === mismatch ? "mismatch" : "verified");
        }
        expect(readFileSync(path.join(s.savePath, repaired), "utf8")).toBe(bytes);
        expect(reread).toBe(0);
    });

    it("replaces a content-named asset that does not hold its bytes when the archive's copy does, and keeps every other existing file", async () => {
        const named = (text: string) => `assets/${createHash("sha256").update(text).digest("hex")}.png`;
        const [damaged, healthy, wrongBoth] = [named("REPAIRED"), named("HEALTHY"), named("EXPECTED")];
        const source = await defaultServer();
        await writeAsset(source, damaged, "REPAIRED");
        await writeAsset(source, healthy, "HEALTHY");
        // The archive's copy under this name is wrong too, so it cannot repair the target's.
        await writeAsset(source, wrongBoth, "ARCHIVE COPY");
        await writeAsset(source, "assets/shared.png", "SOURCE");
        const archive = await exportArchive(source);

        const target = await defaultServer();
        await writeAsset(target, damaged, "BROKEN");
        await writeAsset(target, healthy, "HEALTHY");
        await writeAsset(target, wrongBoth, "TARGET COPY");
        await writeAsset(target, "assets/shared.png", "TARGET");
        const res = await importArchive(target, archive);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ epoch: expect.any(String), assetsWritten: 1, assetsSkipped: 3 });
        expect(await readAsset(target, damaged)).toBe("REPAIRED");
        expect(await readAsset(target, healthy)).toBe("HEALTHY");
        expect(await readAsset(target, wrongBoth)).toBe("TARGET COPY");
        expect(await readAsset(target, "assets/shared.png")).toBe("TARGET");
        expect(readdirSync(tmpDir(target))).toEqual([]);
    });

    it("refuses malformed or foreign archives with 400 and writes nothing", async () => {
        const s = await defaultServer();
        const revision = await s.create("characters", "a", character("a"));
        await writeAsset(s, "assets/existing", "E");
        const epoch = s.epoch;
        const db = await databaseBytes(s);
        const before = await listBackups(s);
        const good = archiveOf(db, { "assets/x": "X" });
        const longName = "assets/" + "n".repeat(4200);
        const cases: [string, Uint8Array, string][] = [
            [
                "account marker late",
                buildArchive([
                    ["manifest.json", manifestOf([])],
                    ["resources.sqlite", db],
                    ["encryption.risudat", "x"],
                ]),
                "This backup was encrypted with a Risu Account and cannot be restored",
            ],
            [
                "upstream RisuAI backup",
                buildArchive([
                    ["a.png", "x"],
                    ["database.risudat", "x"],
                ]),
                "This is a RisuAI backup; choose it again and it will be imported as one",
            ],
            ["truncated tail", good.subarray(0, good.length - 1), "The archive is truncated"],
            ["truncated header", good.subarray(0, 6), "The archive has an invalid record header"],
            ["empty", new Uint8Array(0), "The archive has no manifest"],
            [
                "duplicate record",
                buildArchive([
                    ["manifest.json", manifestOf([])],
                    ["resources.sqlite", db],
                    ["resources.sqlite", db],
                ]),
                "The archive holds resources.sqlite twice",
            ],
            [
                "manifest not first",
                buildArchive([
                    ["resources.sqlite", db],
                    ["manifest.json", manifestOf([])],
                ]),
                "The archive has no manifest",
            ],
            ["manifest not JSON", archiveOf(db, {}, "{"), "The archive manifest is not JSON"],
            [
                "manifest version 1",
                archiveOf(db, {}, JSON.stringify({ version: 1, assets: [] })),
                "Unsupported archive version",
            ],
            [
                "manifest without assets",
                archiveOf(db, {}, JSON.stringify({ version: 2 })),
                "The archive manifest has no asset list",
            ],
            [
                "manifest assets not strings",
                archiveOf(db, {}, JSON.stringify({ version: 2, assets: [1] })),
                "The archive manifest has no asset list",
            ],
            [
                "manifest lists an asset twice",
                buildArchive([
                    ["manifest.json", manifestOf(["assets/a", "assets/a"])],
                    ["resources.sqlite", db],
                    ["assets/a", "a"],
                    ["assets/b", "b"],
                ]),
                "The archive manifest lists an asset twice",
            ],
            [
                "manifest lists a missing asset",
                archiveOf(db, { "assets/x": "X" }, manifestOf(["assets/x", "assets/y"])),
                "The archive does not hold the assets its manifest lists",
            ],
            [
                "undeclared asset",
                archiveOf(db, { "assets/x": "X", "assets/y": "Y" }, manifestOf(["assets/x"])),
                "The archive does not hold the assets its manifest lists",
            ],
            [
                "unexpected record",
                buildArchive([
                    ["manifest.json", manifestOf([])],
                    ["resources.sqlite", db],
                    ["database/x", "x"],
                ]),
                "The archive holds an unexpected record: database/x",
            ],
            [
                "unresolvable asset key",
                buildArchive([
                    ["manifest.json", manifestOf(["assets/"])],
                    ["resources.sqlite", db],
                    ["assets/", "x"],
                ]),
                "The archive holds an unexpected record: assets/",
            ],
            [
                "no database",
                buildArchive([["manifest.json", manifestOf([])]]),
                "The archive holds no resource database",
            ],
            ["bad sqlite", archiveOf(new Uint8Array([1, 2, 3]), { "assets/x": "X" }), "Not a resource database"],
            ["empty sqlite", archiveOf(new Uint8Array(0)), "Unsupported resource database version 0"],
            [
                "name too long",
                buildArchive([
                    ["manifest.json", manifestOf([longName])],
                    ["resources.sqlite", db],
                    [longName, "x"],
                ]),
                "The archive has an invalid record header",
            ],
            [
                "name not UTF-8",
                Buffer.concat([
                    buildArchive([
                        ["manifest.json", manifestOf([])],
                        ["resources.sqlite", db],
                    ]),
                    Buffer.from([2, 0, 0, 0, 0xff, 0xfe, 0, 0, 0, 0]),
                ]),
                "The archive has a record name that is not UTF-8",
            ],
        ];
        for (const [label, bytes, error] of cases) {
            const res = await importArchive(s, bytes);
            expect(res.status, label).toBe(400);
            expect(await res.json(), label).toEqual({ error });
        }
        expect(assetFiles(s)).toEqual(["existing"]);
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect(await listBackups(s)).toEqual(before);
        expect(await s.readEpoch()).toBe(epoch);
        expect(await (await s.get("characters", "a")).json()).toEqual({ epoch, revision, data: stored("a") });
    });

    it("ignores cold-storage records of old archives", async () => {
        const s = await defaultServer();
        const db = await databaseBytes(s);
        const res = await importArchive(
            s,
            buildArchive([
                ["manifest.json", manifestOf([])],
                ["coldstorage_1.json", "{}"],
                ["resources.sqlite", db],
            ]),
        );
        expect(res.status).toBe(200);
    });

    it("refuses an archive past an injected record cap and imports one of exactly the cap", async () => {
        // An eight-record cap; the production 200,000 is the slow case below.
        const cap = 8;
        const s = await defaultServer({ routeLimits: { archiveRecords: cap } });
        const db = await databaseBytes(s);
        const archive = (keys: string[]) =>
            buildArchive([
                ["manifest.json", manifestOf(keys)],
                ["resources.sqlite", db],
                ...keys.map((key): [string, string] => [key, key]),
            ]);
        const keys = Array.from({ length: cap - 2 }, (_, index) => `assets/r${index}.bin`);

        const over = await importArchive(s, archive([...keys, "assets/extra.bin"]));
        expect(over.status).toBe(400);
        expect(await over.json()).toEqual({ error: "The archive holds too many records" });
        expect(assetFiles(s)).toEqual([]);
        expect(readdirSync(tmpDir(s))).toEqual([]);

        const exact = await importArchive(s, archive(keys));
        expect(exact.status).toBe(200);
        expect(assetFiles(s).sort()).toEqual(keys.map((key) => key.slice("assets/".length)).sort());
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("refuses an archive with more records than the index allows", { tags: ["slow"], timeout: 60_000 }, async () => {
        const s = await defaultServer();
        const db = await databaseBytes(s);
        const head = buildArchive([
            ["manifest.json", manifestOf([])],
            ["resources.sqlite", db],
        ]);
        const tiny = buildArchive([["a", ""]]);
        const flood = Buffer.alloc(tiny.length * (MAX_ARCHIVE_RECORDS - 1));
        for (let i = 0; i < MAX_ARCHIVE_RECORDS - 1; i++) {
            flood.set(tiny, i * tiny.length);
        }
        const res = await importArchive(s, Buffer.concat([head, flood]));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "The archive holds too many records" });
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("caps the upload at maxImportBytes, by the declared length and by the bytes received", async () => {
        // The cap leaves room for an empty store's database, which grows with every table the schema adds.
        const s = await defaultServer({ maxImportBytes: 512 * 1024 });
        const big = new Uint8Array(600 * 1024);
        const declared = await s.request("/api/backups/import", {
            method: "POST",
            headers: { "content-type": "application/octet-stream", "content-length": String(big.length) },
            body: big,
        });
        expect(declared.status).toBe(413);
        expect(await declared.json()).toEqual({ error: "Archive too large" });
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(big);
                controller.close();
            },
        });
        const counted = await importArchive(s, stream);
        expect(counted.status).toBe(413);
        expect(await counted.json()).toEqual({ error: "Archive too large" });
        expect(readdirSync(tmpDir(s))).toEqual([]);
        // Under the cap, the ordinary 100 MiB body limit does not apply to this route.
        const small = await importArchive(s, archiveOf(await databaseBytes(s)));
        expect(small.status).toBe(200);
    });

    it("requires the auth header before reading the body, an epoch before spooling, and a body", async () => {
        const s = await defaultServer();
        let reads = 0;
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    reads += 1;
                    controller.enqueue(new Uint8Array([1]));
                },
            },
            { highWaterMark: 0 },
        );
        const denied = await s.app.request("/api/backups/import", {
            method: "POST",
            body,
            duplex: "half",
        } as RequestInit);
        expect(denied.status).toBe(400);
        expect(await denied.json()).toEqual({ error: "No auth header" });
        expect(reads).toBe(0);

        for (const epoch of [null, "", "00000000-0000-4000-8000-000000000000"]) {
            const stale = await importArchive(s, body, epoch);
            expect(stale.status, String(epoch)).toBe(412);
            expect(await stale.json(), String(epoch)).toEqual({ error: "EpochMismatch", epoch: s.epoch });
        }
        expect(reads).toBe(0);
        const noBody = await s.request("/api/backups/import", { method: "POST" });
        expect(noBody.status).toBe(400);
        expect(await noBody.json()).toEqual({ error: "Archive body required" });
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });

    it("refuses an upload that a restore overtook with 412 before writing any asset", async ({ signal }) => {
        const s = await defaultServer();
        await s.create("characters", "a", character("a"));
        const snapshot = await s.context.snapshots.snapshotNow();
        const bytes = archiveOf(await databaseBytes(s), { "assets/stale.png": "S" });
        const before = await listBackups(s);
        const { imported: res, concurrent: restored } = await duringArchiveUpload(s, bytes, signal, () =>
            restore(s, snapshot.id),
        );
        expect(restored.status).toBe(200);
        const { epoch } = (await restored.json()) as { epoch: string };
        expect(res.status).toBe(412);
        expect(await res.json()).toEqual({ error: "EpochMismatch", epoch });
        expect(assetFiles(s)).toEqual([]);
        // Only the restore's safety snapshot was added: the refused import took none.
        expect(await listBackups(s)).toHaveLength(before.length + 1);
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect(await s.readEpoch()).toBe(epoch);
    });

    it("gives up an archive upload that stops sending, changes nothing, and admits the next import", async () => {
        const s = await defaultServer();
        const bytes = archiveOf(await databaseBytes(s));
        const epoch = s.epoch;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const upload = pacedBody();
        const pending = importArchive(s, upload.body);
        await upload.waiting();
        upload.send(bytes);
        await upload.waiting();
        await vi.advanceTimersByTimeAsync(60_000);
        upload.end();
        const res = await pending;
        expect(res.status).toBe(408);
        expect(await res.json()).toEqual({ error: "The upload stopped sending data" });
        expect(await s.readEpoch()).toBe(epoch);
        expect(readdirSync(tmpDir(s))).toEqual([]);
        expect((await importArchive(s, bytes)).status).toBe(200);
    });

    it("runs one import at a time and recovers admission after a staging failure", async ({ signal }) => {
        const s = await defaultServer();
        const bytes = archiveOf(await databaseBytes(s));
        const { imported: first, concurrent: second } = await duringArchiveUpload(s, bytes, signal, () =>
            importArchive(s, bytes),
        );
        expect(second.status).toBe(409);
        expect(await second.json()).toEqual({ error: "Another import is running" });
        expect(first.status).toBe(200);
        await s.readEpoch();

        const original = fs.mkdir;
        vi.spyOn(fs, "mkdir").mockImplementation((async (target: string, options?: unknown) => {
            if (String(target).includes(`${path.sep}import-`)) {
                throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
            }
            return (original as (t: string, o?: unknown) => Promise<string | undefined>).call(fs, target, options);
        }) as typeof fs.mkdir);
        expect((await importArchive(s, bytes)).status).toBe(500);
        vi.mocked(fs.mkdir).mockRestore();
        const after = await importArchive(s, archiveOf(await databaseBytes(s)));
        expect(after.status).toBe(200);
        expect(readdirSync(tmpDir(s))).toEqual([]);
    });
});

it("retains version-2 export assets from the database copy through the end of its stream", async () => {
    const now = Date.UTC(2030, 0, 20);
    const s = await defaultServer({ assetLifecycle: { wallClock: () => now, monoClock: () => 0, exportWaitMs: 4321 } });
    const revision = await s.create("characters", "a", character("a", { image: "assets/export-only" }));
    // Placed on disk, not uploaded: an upload's one-hour lease would keep the key past the export.
    const file = resolveStorageKey(s.savePath, "assets/export-only")!;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "export bytes");
    await fs.utimes(file, 0, 0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const copied = defer();
    const resume = defer();
    const waiting = defer();
    const stat = fs.stat;
    vi.spyOn(fs, "stat").mockImplementation(async (...args) => {
        if (String(args[0]).includes(`${path.sep}export-`) && String(args[0]).endsWith("resources.sqlite")) {
            copied.resolve();
            await resume.promise;
        }
        return stat(...args);
    });
    const setTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        callback: (...values: unknown[]) => void,
        delay?: number,
        ...args: unknown[]
    ) => {
        const timer = setTimeout(callback, delay, ...args);
        if (delay === 4321) waiting.resolve();
        return timer;
    }) as unknown as typeof globalThis.setTimeout);
    const request = s.json("/api/backups/export", { partial: true });
    let response: Response | undefined;
    try {
        await copied.promise;
        expect((await s.put("characters", "a", { baseRevision: revision, data: character("a") })).status).toBe(200);
        const scan = s.context.assetLifecycle.scan();
        expect(await Promise.race([waiting.promise.then(() => "waiting"), scan.then(() => "finished")])).toBe(
            "waiting",
        );
        resume.resolve();
        response = await request;
        expect(response.status).toBe(200);
        expect((await scan).referenced).toMatchObject({ count: 1, dedupedBytes: 12 });
        const streaming = await s.context.assetLifecycle.scan();
        expect(streaming.complete, streaming.reasons.join("\n")).toBe(true);
        expect(streaming.unreferenced.count).toBe(0);
        const records = parseArchive(new Uint8Array(await response.arrayBuffer()));
        expect(records.find((record) => record.name === "assets/export-only")?.data.toString()).toBe("export bytes");
        expect((await s.context.assetLifecycle.scan()).unreferenced).toMatchObject({ count: 1, bytes: 12 });
    } finally {
        resume.resolve();
        response ??= await request;
        if (!response.bodyUsed) await response.body?.cancel();
    }
});

it.each(["declared upload", "database extraction"])("preflights version-2 import before %s writes", async (step) => {
    let free = Number.MAX_SAFE_INTEGER;
    const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
    const database = await databaseBytes(s);
    const bytes = archiveOf(database, { "assets/new": "asset" });
    const live = liveBytes(s.savePath);
    // The second shortage covers staging + install + safety + assets, but not source extraction.
    free =
        step === "declared upload" ? diskNeeded(bytes.byteLength) - 1 : diskNeeded(2 * database.byteLength + live + 5);
    const outputs: string[] = [];
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
        if (String(args[1]).includes("w")) outputs.push(String(args[0]));
        return open(...args);
    });
    const response = await s.request("/api/backups/import", {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "content-length": String(bytes.byteLength) },
        body: bytes as RequestInit["body"],
    });
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({
        error: "Insufficient Storage",
        needed: diskNeeded(step === "declared upload" ? bytes.byteLength : 3 * database.byteLength + live + 5),
        free,
    });
    expect(outputs.map((x) => path.basename(x))).toEqual(step === "declared upload" ? [] : ["archive.bin"]);
    expect(readdirSync(tmpDir(s))).toEqual([]);
    expect(assetFiles(s)).toEqual([]);
});

it("imports a verified content-named 8 MiB asset with only the database disk allowance", async () => {
    let free = Number.MAX_SAFE_INTEGER;
    const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
    const asset = "x".repeat(8 * 1024 * 1024);
    const key = `assets/${createHash("sha256").update(asset).digest("hex")}.png`;
    const file = seedSweepAsset(s, key, asset);
    const inode = (await fs.stat(file)).ino;
    const database = await databaseBytes(s);
    const bytes = archiveOf(database, { [key]: asset });
    free = diskNeeded(3 * database.byteLength + liveBytes(s.savePath));

    const response = await importArchive(s, bytes);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ epoch: expect.any(String), assetsWritten: 0, assetsSkipped: 1 });
    expect(await fs.readFile(file, "utf8")).toBe(asset);
    expect((await fs.stat(file)).ino).toBe(inode);
});

it("charges an absent 8 MiB asset in the version-2 import disk preflight", async () => {
    let free = Number.MAX_SAFE_INTEGER;
    const s = await defaultServer({ assetLifecycle: { statfs: async () => diskWithFree(free) } });
    const asset = "x".repeat(8 * 1024 * 1024);
    const key = `assets/${createHash("sha256").update(asset).digest("hex")}.png`;
    const database = await databaseBytes(s);
    const bytes = archiveOf(database, { [key]: asset });
    const databaseEstimate = 3 * database.byteLength + liveBytes(s.savePath);
    free = diskNeeded(databaseEstimate);

    const response = await importArchive(s, bytes);

    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({
        error: "Insufficient Storage",
        needed: diskNeeded(databaseEstimate + Buffer.byteLength(asset)),
        free,
    });
    expect(assetFiles(s)).toEqual([]);
});

it("rechecks disk space for an asset removed after preflight before replacing resources", async () => {
    let free = Number.MAX_SAFE_INTEGER;
    let file = "";
    let removed = false;
    const runner = testRestoreRunner();
    const s = await defaultServer({
        assetLifecycle: { statfs: async () => diskWithFree(free) },
        restore: {
            runner: async (input, options) => {
                const report = await runner(input, options);
                // Validation follows the disk preflight and finishes before maintenance admission.
                await fs.unlink(file);
                removed = true;
                return report;
            },
        },
    });
    const asset = "x".repeat(8 * 1024 * 1024);
    const key = `assets/${createHash("sha256").update(asset).digest("hex")}.png`;
    file = seedSweepAsset(s, key, asset);
    const revision = await s.create("pluginStorage", "main", { note: "archived" });
    const database = await databaseBytes(s);
    const bytes = archiveOf(database, { [key]: asset });
    expect((await s.put("pluginStorage", "main", { baseRevision: revision, data: { note: "live" } })).status).toBe(200);
    const before = await (await s.get("pluginStorage", "main")).json();
    const epoch = s.epoch;
    free = diskNeeded(3 * database.byteLength + liveBytes(s.savePath));
    expect(free).toBeLessThan(diskNeeded(Buffer.byteLength(asset)));

    const response = await importArchive(s, bytes);

    expect(removed).toBe(true);
    expect(response.status).toBe(507);
    expect(await response.json()).toMatchObject({ error: "Insufficient Storage", free });
    expect(await s.readEpoch()).toBe(epoch);
    expect(await (await s.get("pluginStorage", "main")).json()).toEqual(before);
    expect(assetFiles(s)).toEqual([]);
});

it("holds a version-2 export candidate from its copied database until stream finalization", async () => {
    const clock = sweepClock();
    const s = await defaultServer({ assetLifecycle: { ...clock.options, exportWaitMs: 4321 } });
    const key = "assets/version-two-held";
    seedSweepAsset(s, key, "version two bytes");
    await matureSweep(s, clock);
    const revision = await s.create("characters", "held", character("held", { image: key }));
    const entered = defer(),
        resume = defer(),
        waiting = defer();
    const stat = fs.stat;
    vi.spyOn(fs, "stat").mockImplementation(async (...args) => {
        if (String(args[0]).includes("/export-") && String(args[0]).endsWith("resources.sqlite")) {
            entered.resolve();
            await resume.promise;
        }
        return stat(...args);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        callback: (...args: unknown[]) => void,
        delay?: number,
        ...args: unknown[]
    ) => {
        const handle = timeout(callback, delay, ...args);
        if (delay === 4321) waiting.resolve();
        return handle;
    }) as typeof setTimeout);
    const exporting = s.json("/api/backups/export", { partial: true });
    let response: Response | undefined;
    let sweeping: ReturnType<typeof s.context.assetLifecycle.sweep> | undefined;
    try {
        await entered.promise;
        expect((await s.put("characters", "held", { baseRevision: revision, data: character("held") })).status).toBe(
            200,
        );
        sweeping = s.context.assetLifecycle.sweep({ dryRun: false });
        expect(await Promise.race([waiting.promise.then(() => "waiting"), sweeping.then(() => "deleted early")])).toBe(
            "waiting",
        );
        resume.resolve();
        response = await exporting;
        expect(await sweeping).toMatchObject({ deleted: [], skipped: [{ key, reason: "held by export" }] });
        expect((await s.context.assetLifecycle.sweep({ dryRun: false })).deleted).toEqual([]);
        expect(
            parseArchive(new Uint8Array(await response.arrayBuffer()))
                .find((r) => r.name === key)
                ?.data.toString(),
        ).toBe("version two bytes");
        expect((await s.context.assetLifecycle.sweep({ dryRun: false })).deleted).toEqual([key]);
    } finally {
        resume.resolve();
        await sweeping;
        response ??= await exporting;
        if (!response.bodyUsed) await response.body?.cancel();
    }
});

it.each([false, true])(
    "native v2 export partial=%s retains snapshot records and pins with the appropriate snapshot assets",
    async (partial) => {
        vi.useFakeTimers({ toFake: ["Date"], now: 2_000_000_000_000 });
        const s = await defaultServer();
        const headImage = "assets/head profile.png";
        const profile = "assets/historical portrait (1), 'old'.png";
        const emotion = "assets/historical smile [happy].png";
        const additional = "assets/historical room, night.webp";
        const ccAsset = "assets/historical card; illustration.png";
        const version = {
            id: "v1",
            characterId: "c",
            label: "Original",
            createdAt: 1,
            card: {
                name: "Historical",
                image: profile,
                emotionImages: [["happy", emotion]],
                additionalAssets: [["room", additional, "webp"]],
                ccAssets: [{ type: "image", uri: ccAsset, name: "art", ext: "png" }],
            },
        };
        await s.create(
            "characters",
            "c",
            character("c", {
                image: headImage,
                versions: [{ id: "v1", label: "Original", characterVersion: "1", createdAt: 1 }],
            }),
        );
        await s.create("characterVersions", "v1", version);
        expect(
            (
                await s.json("/api/resources/batch", {
                    chats: [
                        {
                            characterId: "c",
                            chatId: "k",
                            baseRevision: null,
                            ops: [{ op: "create", chat: { name: "Pinned", characterVersionId: "v1", message: [] } }],
                        },
                    ],
                })
            ).status,
        ).toBe(200);
        for (const key of [headImage, profile, emotion, additional, ccAsset])
            expect((await writeAsset(s, key, `bytes:${key}`)).status).toBe(200);
        const records = parseArchive(await exportArchive(s, partial ? { partial: true } : {}));
        const expectedAssets = (
            partial ? [headImage, profile] : [headImage, profile, emotion, additional, ccAsset]
        ).sort();
        expect(
            records
                .filter((record) => record.name.startsWith("assets/"))
                .map((record) => record.name)
                .sort(),
        ).toEqual(expectedAssets);
        const manifest = JSON.parse(
            records.find((record) => record.name === "manifest.json")!.data.toString("utf8"),
        ) as BackupArchiveManifest;
        expect(manifest).toMatchObject({ version: 2, partial, missing: [] });
        expect([...manifest.assets].sort()).toEqual(expectedAssets);
        for (const key of expectedAssets)
            expect(records.find((record) => record.name === key)!.data.toString("utf8")).toBe(`bytes:${key}`);
        const extracted = path.join(s.rootDir, "versions.sqlite");
        writeFileSync(extracted, records.find((record) => record.name === "resources.sqlite")!.data);
        const db = new DatabaseSync(extracted, { readOnly: true });
        try {
            const row = db
                .prepare("SELECT data FROM resources WHERE kind = 'characterVersions' AND id = 'v1'")
                .get() as { data: string };
            expect(JSON.parse(row.data)).toEqual(version);
            const chat = db
                .prepare(
                    "SELECT meta FROM chats JOIN chatMetadata ON chatSeq = seq WHERE characterId = 'c' AND id = 'k'",
                )
                .get() as {
                meta: string;
            };
            expect(JSON.parse(chat.meta)).toHaveProperty("characterVersionId", "v1");
        } finally {
            db.close();
        }
    },
);

it("recovers unfinished reroll journals on snapshot restore and full v2 archive export/import, including journaled assets", async () => {
    const s = await defaultServer();
    await s.create("characters", "c", character("c"));
    const assetKey = "assets/reroll-journal-only.png";
    const missingJournalKey = "assets/reroll-missing.png";
    expect((await writeAsset(s, assetKey, "REROLL-ASSET")).status).toBe(200);
    const originalMessage = {
        role: "char" as const,
        chatId: "r",
        data: `Original reply with ${assetKey} and ${missingJournalKey}`,
        generationInfo: { model: "old", generationId: "old", context: { report: "Complete report" } },
        promptInfo: { promptName: "Original", promptText: [{ role: "system", content: "Full prompt" }] },
    };
    expect(
        (
            await s.json("/api/resources/batch", {
                chats: [
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    name: "Mid reroll",
                                    message: [originalMessage],
                                    scriptstate: { $own: "before", $shared: "before", $last: "before" },
                                },
                            },
                        ],
                    },
                ],
            })
        ).status,
    ).toBe(200);

    // Seed an active mid-reroll DB state (cleared message, generationFinal = 0, dirty scriptstate, journal row).
    const db = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"));
    try {
        const chatRow = db
            .prepare(
                "SELECT seq, meta FROM chats JOIN chatMetadata ON chatSeq = seq WHERE characterId = 'c' AND id = 'k'",
            )
            .get() as {
            seq: number;
            meta: string;
        };
        const meta = JSON.parse(chatRow.meta) as Record<string, unknown>;
        meta.scriptstate = {
            $own: "attempt",
            $shared: "attempt",
            $last: "foreign",
            $new: "attempt",
            $unrelated: "foreign",
        };
        db.prepare("UPDATE chatMetadata SET meta = ? WHERE chatSeq = ?").run(JSON.stringify(meta), chatRow.seq);
        db.prepare(
            "UPDATE messages SET data = ?, generationId = 'g1', generationSeq = 1, generationFinal = 0 WHERE chatSeq = ? AND id = 'r'",
        ).run(JSON.stringify({ role: "char", chatId: "r", data: "" }), chatRow.seq);
        db.prepare(
            "INSERT INTO chatRerollAttempts (chatSeq, messageId, generationId, payload) VALUES (?, 'r', 'g1', ?)",
        ).run(
            chatRow.seq,
            JSON.stringify({
                message: JSON.stringify(originalMessage),
                entries: [
                    ["$own", { before: "before", last: "job" }],
                    ["$shared", { before: "before", last: "job" }],
                    ["$last", { before: "before", foreign: { value: "foreign" }, last: "foreign" }],
                    ["$new", { last: "job" }],
                ],
            }),
        );
    } finally {
        db.close();
    }

    const snapshot = await s.context.snapshots.snapshotNow({ label: "During reroll" });
    const exportedBytes = await exportArchive(s, {});
    const archiveRecords = parseArchive(exportedBytes);
    expect(archiveRecords.map((record) => record.name)).toContain(assetKey);
    const exportManifest = JSON.parse(
        archiveRecords.find((record) => record.name === "manifest.json")!.data.toString("utf8"),
    ) as BackupArchiveManifest;
    expect(exportManifest.assets).toContain(assetKey);
    expect(exportManifest.missing).toContain(missingJournalKey);

    // Delete the asset and clear the live chat state before testing both restore paths.
    expect((await s.request("/api/remove", { headers: { "file-path": hex(assetKey) } })).status).toBe(200);
    expect(assetFiles(s)).toEqual([]);

    const restoredSnap = await restore(s, snapshot.id);
    expect(restoredSnap.status).toBe(200);
    await s.readEpoch();
    const afterSnapRead = await s.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] });
    expect(afterSnapRead.status).toBe(200);
    const snapChat = (
        (await afterSnapRead.json()) as { chats: { data: { message: unknown[]; scriptstate: unknown } }[] }
    ).chats[0].data;
    expect(snapChat.message).toEqual([originalMessage]);
    expect(snapChat.scriptstate).toEqual({
        $own: "before",
        $shared: "before",
        $last: "foreign",
        $unrelated: "foreign",
    });
    const afterSnapDb = new DatabaseSync(path.join(s.savePath, "data", "resources.sqlite"), { readOnly: true });
    try {
        expect(afterSnapDb.prepare("SELECT generationFinal FROM messages WHERE id = 'r'").get()).toEqual({
            generationFinal: 1,
        });
        expect(afterSnapDb.prepare("SELECT count(*) AS n FROM chatRerollAttempts").get()).toEqual({ n: 0 });
    } finally {
        afterSnapDb.close();
    }

    const imported = await importArchive(s, exportedBytes);
    expect(imported.status).toBe(200);
    await s.readEpoch();
    const afterImportRead = await s.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] });
    expect(afterImportRead.status).toBe(200);
    const importChat = (
        (await afterImportRead.json()) as { chats: { data: { message: unknown[]; scriptstate: unknown } }[] }
    ).chats[0].data;
    expect(importChat.message).toEqual([originalMessage]);
    expect(importChat.scriptstate).toEqual({
        $own: "before",
        $shared: "before",
        $last: "foreign",
        $unrelated: "foreign",
    });
    expect(await readAsset(s, assetKey)).toBe("REROLL-ASSET");
});
