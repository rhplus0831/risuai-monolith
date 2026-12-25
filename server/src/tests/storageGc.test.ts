// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ASSET_GRACE_DEFAULT_DAYS } from "../../../shared/assetLifecycle.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import { memoryChapterMark } from "../../../shared/structuredMemory.ts";
import { createAssetLifecycle } from "../data/assetLifecycle.ts";
import { createChatHistoryStore } from "../data/chatHistoryStore.ts";
import { createChatLossCapture } from "../data/chatHistoryLoss.ts";
import { createCheckpointService } from "../data/checkpointService.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createRequestHistory } from "../data/requestHistory.ts";
import { createResourceStore } from "../data/resourceStore.ts";
import { createSnapshotManager } from "../data/snapshots.ts";
import { vacuumMetrics } from "../data/sqliteMaintenance.ts";
import { createDiagnosticsJournal } from "../diagnostics/journal.ts";
import { createThumbnailService } from "../http/assetThumbnails.ts";
import { cleanupStaging, makeStaging, retryStagingCleanup } from "../http/spool.ts";
import {
    createTransformers,
    type TransformersRequest,
    type TransformersResponse,
    type TransformersWorkerLike,
} from "../prompt/transformers.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import { seedSweepAsset, startAssetSchedule, sweepClock } from "./assetSweepFixtures.ts";
import { takeCapture } from "./chatHistoryFixtures.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import { createResourceTestClient, hex } from "./testSupport.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const cleanups: Array<() => Promise<void> | void> = [];
let samplePng: Buffer;

beforeAll(async () => {
    samplePng = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#4080c0" } })
        .png()
        .toBuffer();
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        await cleanup();
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function tempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    return dir;
}

function createChatFixture(store: ReturnType<typeof createResourceStore>, characterId = "char-1", chatId = "chat-1") {
    const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
    const charKind = kinds.get(RESOURCE_KIND.characters)!;
    if (!store.get(charKind, characterId)) {
        store.put(charKind, characterId, { chaId: characterId, name: "A" }, null);
    }
    store.applyChanges({
        chats: [
            {
                characterId,
                chatId,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id: chatId,
                            name: "Chat 1",
                            note: "",
                            localLore: [],
                            fmIndex: -1,
                            message: [
                                { chatId: "m1", role: "user", data: "Hello world" },
                                { chatId: "m2", role: "char", data: "Hi there" },
                            ],
                        },
                    },
                ],
            },
        ],
    });
    return { characterId, chatId };
}

describe("automatic media asset reclamation", () => {
    it("reclaims unreferenced assets and orphan inlays only after grace while preserving live and history-referenced media", async () => {
        const dir = await tempDir("risu-auto-gc-");
        const savePath = path.join(dir, "save");
        const dataPath = path.join(savePath, "data");
        await fs.mkdir(dataPath, { recursive: true });

        let wall = Date.UTC(2030, 0, 1);
        const mono = 60 * 60 * 1000;
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: path.join(dataPath, "resources.sqlite"), kinds });
        cleanups.push(() => store.close());

        const history = createChatHistoryStore({
            file: path.join(dataPath, "chat-history.sqlite"),
            databaseFile: path.join(dataPath, "resources.sqlite"),
            now: () => wall,
        });
        cleanups.push(() => history.close());

        const snapshots = createSnapshotManager({
            dir: path.join(savePath, "backups"),
            store,
        });

        const lifecycle = createAssetLifecycle({
            savePath,
            store,
            snapshots,
            history,
            wallClock: () => wall,
            monoClock: () => mono,
            inlaysKind: kinds.get(RESOURCE_KIND.inlays),
            autoReclaimGraceMs: ASSET_GRACE_DEFAULT_DAYS * DAY_MS,
        });
        cleanups.push(() => lifecycle.close());

        const writeAsset = async (key: string, bytes = "media-bytes") => {
            const full = resolveStorageKey(savePath, key)!;
            await fs.mkdir(path.dirname(full), { recursive: true });
            await fs.writeFile(full, bytes);
            await fs.utimes(full, 1, 1);
            return full;
        };

        const orphanFile = await writeAsset("assets/orphan.png");
        const liveFile = await writeAsset("assets/live.png");
        const historyFile = await writeAsset("assets/history-only.png");
        const orphanInlayFile = await writeAsset("assets/orphan-inlay.png");

        // Reference liveFile in pluginStorage and historyFile in a captured chat before removing the live ref.
        store.put(kinds.get(RESOURCE_KIND.pluginStorage)!, "main", { avatar: "assets/live.png" }, null);
        store.put(
            kinds.get(RESOURCE_KIND.inlays)!,
            "orphan-inlay",
            { asset: "assets/orphan-inlay.png", type: "image", name: "Orphan", ext: "png" },
            null,
        );
        const charKind = kinds.get(RESOURCE_KIND.characters)!;
        const charRec = store.put(
            charKind,
            "c1",
            { chaId: "c1", name: "Hero", image: "assets/history-only.png" },
            null,
        );
        store.applyChanges({
            chats: [
                {
                    characterId: "c1",
                    chatId: "k1",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "k1",
                                name: "Captured",
                                note: "",
                                localLore: [],
                                fmIndex: -1,
                                message: [{ chatId: "m1", role: "user", data: "See assets/history-only.png" }],
                            },
                        },
                    ],
                },
            ],
        });
        expect(history.examine("c1", "k1", "timed").outcome).toBe("captured");
        // Drop live reference to historyFile so only Chat History protects it.
        store.put(charKind, "c1", { chaId: "c1", name: "Hero" }, charRec.revision);
        store.applyChanges({
            chats: [
                {
                    characterId: "c1",
                    chatId: "k1",
                    baseRevision: store.chatRevision("c1", "k1"),
                    ops: [
                        {
                            op: "replace",
                            chat: {
                                id: "k1",
                                name: "Captured",
                                note: "",
                                localLore: [],
                                fmIndex: -1,
                                message: [{ chatId: "m2", role: "user", data: "Plain" }],
                            },
                        },
                    ],
                },
            ],
        });

        const nextScan = startAssetSchedule(lifecycle);
        const orphan = () => store.get(kinds.get(RESOURCE_KIND.inlays)!, "orphan-inlay");
        // Each scan publishes one report version. A sweep would publish another.
        await nextScan();
        expect(lifecycle.report()).toMatchObject({ version: 1, complete: true, generatedAt: wall });
        expect(orphan()).not.toBeNull();
        await expect(fs.stat(orphanFile)).resolves.toBeDefined();

        wall += 6 * DAY_MS;
        await nextScan();
        expect(lifecycle.report()).toMatchObject({ version: 2, complete: true, generatedAt: wall });
        expect(orphan()).not.toBeNull();
        await expect(fs.stat(orphanFile)).resolves.toBeDefined();

        // During maintenance the scheduler skips even past grace.
        wall += 2 * DAY_MS;
        await snapshots.withMaintenance(nextScan);
        expect(lifecycle.version).toBe(2);
        expect(orphan()).not.toBeNull();
        await expect(fs.stat(orphanFile)).resolves.toBeDefined();

        const withdrawals = store.withdrawals();
        await nextScan();
        expect(lifecycle.report()).toMatchObject({ version: 4, complete: true, generatedAt: wall, reasons: [] });
        await expect(fs.stat(orphanFile)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(fs.stat(liveFile)).resolves.toBeDefined();
        await expect(fs.stat(historyFile)).resolves.toBeDefined();
        expect(orphan()).toBeNull();
        // Nobody asked for it, so it ends no cache renewal.
        expect(store.withdrawals()).toBe(withdrawals);
        // The orphan inlay's blob is still protected until its own grace expires after the inlay record is gone.
        await expect(fs.stat(orphanInlayFile)).resolves.toBeDefined();
    });

    it("opens a legacy asset ledger and sweeps unreferenced import files through the ordinary inventory", async () => {
        const dir = await tempDir("risu-failed-imports-");
        const savePath = path.join(dir, "save");
        await fs.mkdir(path.join(savePath, "data"), { recursive: true });
        const ledger = new DatabaseSync(path.join(savePath, "data", "asset-lifecycle.sqlite"));
        cleanups.push(() => ledger.close());
        ledger.exec(`
            CREATE TABLE failedImports (key TEXT PRIMARY KEY);
            INSERT INTO failedImports (key) VALUES ('assets/aborted.png');
        `);
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file: path.join(savePath, "data", "resources.sqlite"), kinds });
        cleanups.push(() => store.close());
        const snapshots = createSnapshotManager({ dir: path.join(savePath, "backups"), store });
        const clock = sweepClock();
        const lifecycle = createAssetLifecycle({ savePath, store, snapshots, autoSweep: false, ...clock.options });
        cleanups.push(() => lifecycle.close());
        const keys = ["assets/aborted.png", "assets/untracked.png"];
        const files = keys.map((key) => seedSweepAsset({ savePath }, key));

        expect((await lifecycle.scan()).complete).toBe(true);
        clock.advanceWall();
        expect((await lifecycle.scan()).complete).toBe(true);
        const swept = await lifecycle.sweep({ dryRun: false, keys });
        expect(swept.deleted).toEqual(keys);
        for (const file of files) await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
        expect.soft(lifecycle).not.toHaveProperty("trackUncommittedAssets");
        expect(ledger.prepare("SELECT key FROM failedImports").all()).toEqual([{ key: "assets/aborted.png" }]);
    });
});

describe("SQLite incremental compaction and WAL maintenance", () => {
    function readVacuumMetrics(file: string) {
        const db = new DatabaseSync(file, { readOnly: true });
        try {
            return vacuumMetrics(db);
        } finally {
            db.close();
        }
    }

    it("enables incremental auto-vacuum on new resource and request-history stores and frees deleted pages", async () => {
        const dir = await tempDir("risu-vacuum-");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const resourceFile = path.join(dir, "resources.sqlite");
        const store = createResourceStore({ file: resourceFile, kinds });
        cleanups.push(() => store.close());

        expect(readVacuumMetrics(resourceFile).autoVacuum).toBe(2);

        const storageKind = kinds.get(RESOURCE_KIND.pluginStorage)!;
        const bulk: Record<string, string> = {};
        for (let i = 0; i < 40; i++) bulk[`k${i}`] = "x".repeat(8192);
        const saved = store.put(storageKind, "main", bulk, null);
        store.put(storageKind, "main", {}, saved.revision);

        const before = readVacuumMetrics(resourceFile);
        expect(before.freelistCount).toBeGreaterThan(0);

        const vacuumed = await store.incrementalVacuum({ stepPages: 32, maxSteps: 8 });
        expect(vacuumed.pagesFreed).toBeGreaterThan(0);
        expect(readVacuumMetrics(resourceFile).freelistCount).toBeLessThan(before.freelistCount);
        store.checkpointWal();

        // Request history also initializes with incremental auto-vacuum and reclaims freed pages.
        const reqFile = path.join(dir, "requests.sqlite");
        const reqHistory = createRequestHistory({ file: reqFile, limit: () => 100 });
        cleanups.push(() => reqHistory.close());
        expect(readVacuumMetrics(reqFile).autoVacuum).toBe(2);
        for (let i = 0; i < 40; i++) {
            reqHistory.begin({
                id: `req-${i}`,
                jobId: null,
                source: "chat",
                mode: "chat",
                chaId: null,
                chatId: null,
                messageId: null,
                content: true,
            });
            reqHistory.setPrompt(`req-${i}`, JSON.stringify({ payload: "y".repeat(6000) }));
            reqHistory.finish(`req-${i}`, { status: "success" });
        }
        reqHistory.deleteAll();
        const reqBefore = readVacuumMetrics(reqFile);
        expect(reqBefore.freelistCount).toBeGreaterThan(0);
        const reqVac = await reqHistory.incrementalVacuum({ stepPages: 32, maxSteps: 8 });
        expect(reqVac.pagesFreed).toBeGreaterThan(0);
        expect(readVacuumMetrics(reqFile).freelistCount).toBeLessThan(reqBefore.freelistCount);
        reqHistory.checkpointWal();
    });

    it("handles legacy auto_vacuum = NONE databases cleanly without looping or failing", async () => {
        const dir = await tempDir("risu-legacy-vacuum-");
        const file = path.join(dir, "legacy.sqlite");
        // Pre-create a valid non-empty SQLite file with auto_vacuum = NONE (0).
        const raw = new DatabaseSync(file);
        raw.exec("PRAGMA auto_vacuum = NONE; CREATE TABLE legacy_marker (x INTEGER); DROP TABLE legacy_marker;");
        raw.close();

        const store = createResourceStore({ file, kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS) });
        cleanups.push(() => store.close());
        expect(readVacuumMetrics(file).autoVacuum).toBe(0);
        expect(await store.incrementalVacuum({ stepPages: 16, maxSteps: 4 })).toEqual({ pagesFreed: 0 });
    });
});

describe("Transformers model cache LRU budget", () => {
    it("evicts least-recently-used models over maxCacheBytes while protecting active and loaded models", async () => {
        const cacheDir = await tempDir("risu-models-cache-");
        const seedModel = async (name: string, bytes: number, mtimeSec: number) => {
            const dir = path.join(cacheDir, name, "onnx");
            await fs.mkdir(dir, { recursive: true });
            const file = path.join(dir, "model.onnx");
            await fs.writeFile(file, Buffer.alloc(bytes, 1));
            await fs.utimes(path.join(cacheDir, name), mtimeSec, mtimeSec);
        };

        await seedModel("Org/loaded-oldest", 1000, 100);
        await seedModel("Org/stale-evictable", 1000, 200);
        await seedModel("Org/newest-unused", 1000, 300);

        const spawn = (): TransformersWorkerLike => {
            let onMsg: ((message: TransformersResponse) => void) | undefined;
            let onEndCb: ((reason: string) => void) | undefined;
            return {
                send(req: TransformersRequest) {
                    const model = "model" in req.task ? req.task.model : undefined;
                    queueMicrotask(() => {
                        onMsg?.({
                            id: req.id,
                            ok: true,
                            vectors: [new Float32Array([1, 0])],
                            loadedModels: model ? [model] : [],
                        });
                    });
                },
                onMessage(listener) {
                    onMsg = listener;
                },
                onEnd(listener) {
                    onEndCb = listener;
                },
                async kill() {
                    onEndCb?.("killed");
                },
            };
        };

        const service = createTransformers({ cacheDir, maxCacheBytes: 2100, spawn });
        cleanups.push(() => service.dispose());

        // Use Org/loaded-oldest so it is reported as actively loaded in the worker.
        await service.runEmbedding(["hello"], "Org/loaded-oldest");
        const result = await service.evictModelCache();

        // Org/loaded-oldest must survive even though its mtime was oldest; Org/stale-evictable is evicted.
        expect(result.evicted).toEqual(["Org/stale-evictable"]);
        expect(result.bytes).toBeLessThanOrEqual(2100);
        await expect(fs.stat(path.join(cacheDir, "Org/loaded-oldest"))).resolves.toBeDefined();
        await expect(fs.stat(path.join(cacheDir, "Org/stale-evictable"))).rejects.toMatchObject({ code: "ENOENT" });
        await expect(fs.stat(path.join(cacheDir, "Org/newest-unused"))).resolves.toBeDefined();
    });
});

describe("Structured Memory bounds, rebuild staging, chapters, and Page Trash", () => {
    it("caps settled run receipts, preserves pending runs and lifetime rollups, and resets rollups on replace", async () => {
        const dir = await tempDir("risu-mem-runs-");
        const store = createResourceStore({
            file: path.join(dir, "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
            maxRunReceipts: 3,
        });
        cleanups.push(() => store.close());
        const { characterId, chatId } = createChatFixture(store);

        // Save an empty checkpoint first so we can verify loading it resets prior rollups.
        const emptyCheckpoint = store.checkpoints.save(characterId, chatId, "Empty", "manual")!;

        // Use non-writer auxiliary runs because SML-1 writer pause protection preserves up to 5 writer runs.
        const records = memoryRecords(["r1", "r2", "r3", "r4", "r5"]);
        const settled = records.runs.map((run) => ({ ...run, kind: "threadReview" as const }));
        const pending = { ...memoryRecords(["r-pending"]).runs[0], result: "pending" as const };
        writeMemory(store, characterId, chatId, {
            runs: [...settled, pending],
        });

        const contents = store.memory.readContents(characterId, chatId)!;
        const ids = contents.runs.map((r) => r.id);
        expect(ids).toContain("r-pending");
        // Only the 3 newest settled runs plus the pending run remain stored as rows.
        expect(ids.filter((id) => id !== "r-pending")).toEqual(["r3", "r4", "r5"]);

        // Lifetime summary still includes the 2 evicted settled runs via persistent rollups.
        const summary = store.memory.summarizeRuns(characterId, chatId);
        expect(summary).not.toBeNull();
        expect(summary).not.toBe("unavailable");
        if (summary && summary !== "unavailable") {
            expect(summary.totalRuns).toBe(6);
            expect(summary.inputTokens).toBe(60);
            expect(summary.outputTokens).toBe(120);
        }

        // Loading a checkpoint with empty memory resets prior rollups instead of leaking old counts.
        const ckptService = createCheckpointService({ store, busy: () => false, memoryTasks: null });
        const loaded = ckptService.load({
            epoch: store.epoch(),
            body: {
                characterId,
                chatId,
                id: emptyCheckpoint.id,
                chatBaseRevision: store.chatRevision(characterId, chatId)!,
            },
        });
        expect(loaded.status).toBe(200);
        const afterReplace = store.memory.summarizeRuns(characterId, chatId);
        expect(afterReplace).not.toBe("unavailable");
        if (afterReplace && afterReplace !== "unavailable") {
            expect(afterReplace.totalRuns).toBe(0);
            expect(afterReplace.inputTokens).toBe(0);
        }
    });

    it("deletes invalidated rebuild staging rows on whole-chat replacement while keeping resumable staging", async () => {
        const dir = await tempDir("risu-rebuild-staging-");
        const file = path.join(dir, "resources.sqlite");
        const store = createResourceStore({ file, kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS) });
        cleanups.push(() => store.close());
        const { characterId, chatId } = createChatFixture(store);
        const other = createChatFixture(store, characterId, "chat-2");

        const seedRebuild = (cid: string) => {
            const rec = memoryRecords(["s1"]);
            store.memory.rebuild.begin(
                characterId,
                cid,
                {
                    epoch: store.epoch(),
                    mode: "rebuild",
                    plan: [["m1", "m2"]],
                },
                { pages: rec.pages, threads: rec.threads },
            );
        };
        seedRebuild(chatId);
        seedRebuild(other.chatId);

        const raw = new DatabaseSync(file, { readOnly: true });
        cleanups.push(() => raw.close());
        expect(Number(raw.prepare("SELECT COUNT(*) AS n FROM memory_staged_pages").get()!.n)).toBe(2);

        // Whole-chat replace marks chat-1's rebuild sourceReplaced = 1 and immediately deletes its staged rows.
        store.applyChanges({
            chats: [
                {
                    characterId,
                    chatId,
                    baseRevision: store.chatRevision(characterId, chatId),
                    ops: [
                        {
                            op: "replace",
                            chat: {
                                id: chatId,
                                name: "Chat 1",
                                note: "",
                                localLore: [],
                                fmIndex: -1,
                                message: [{ chatId: "m9", role: "user", data: "Replaced" }],
                            },
                        },
                    ],
                },
            ],
        });

        const replacedStatus = store.memory.rebuild.status(characterId, chatId);
        expect(replacedStatus?.resumable).toBe(false);
        expect(store.memory.rebuild.plan(characterId, chatId)).toEqual([]);
        expect(Number(raw.prepare("SELECT COUNT(*) AS n FROM memory_staged_pages").get()!.n)).toBe(1);
        expect(Number(raw.prepare("SELECT COUNT(*) AS n FROM memory_staged_threads").get()!.n)).toBe(1);
        expect(store.memory.rebuild.status(characterId, other.chatId)?.resumable).toBe(true);
    });

    it("removes fully orphaned chapters on event removal while preserving partially stale chapters", async () => {
        const dir = await tempDir("risu-chapters-");
        const store = createResourceStore({
            file: path.join(dir, "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        cleanups.push(() => store.close());
        const { characterId, chatId } = createChatFixture(store);

        const rec = memoryRecords(["e1", "e2", "e3"]);
        writeMemory(store, characterId, chatId, { events: rec.events });
        const [e1, e2, e3] = rec.events;
        const mark1 = memoryChapterMark(e1.title, e1.summary, e1.storyTime.date);
        const mark2 = memoryChapterMark(e2.title, e2.summary, e2.storyTime.date);
        const mark3 = memoryChapterMark(e3.title, e3.summary, e3.storyTime.date);
        store.memory.chapters.add(characterId, chatId, store.epoch(), {
            id: "ch-orphan",
            title: "Orphaned",
            synopsis: "Only e1",
            events: [{ id: "e1", mark: mark1 }],
        });
        store.memory.chapters.add(characterId, chatId, store.epoch(), {
            id: "ch-partial",
            title: "Partial",
            synopsis: "e2 and e3",
            events: [
                { id: "e2", mark: mark2 },
                { id: "e3", mark: mark3 },
            ],
        });

        writeMemory(store, characterId, chatId, { remove: { events: ["e1", "e2"] } });

        const listed = store.memory.chapters.list(characterId, chatId);
        expect(listed).not.toBeNull();
        expect(listed).not.toBe("tooLarge");
        if (listed && listed !== "tooLarge") {
            expect(listed.chapters.map((c) => c.id)).toEqual(["ch-partial"]);
        }
    });

    it("reports Page Trash bytes, preserves trash by default, and prunes only under an explicit policy", async () => {
        const dir = await tempDir("risu-trash-");
        const store = createResourceStore({
            file: path.join(dir, "resources.sqlite"),
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        cleanups.push(() => store.close());
        const { characterId, chatId } = createChatFixture(store);

        const basePages = memoryRecords(["p1", "p2", "p3"], "Page body ".repeat(40)).pages;
        writeMemory(store, characterId, chatId, {
            pages: [
                { ...basePages[0], trashedAt: 1_000 },
                { ...basePages[1], trashedAt: 5_000 },
                { ...basePages[2], trashedAt: 9_000 },
            ],
        });

        const statsBefore = store.memory.trashStats(characterId, chatId)!;
        expect(statsBefore.count).toBe(3);
        expect(statsBefore.trashBytes).toBeGreaterThan(0);

        // No policy => non-destructive default keeps every trashed page.
        expect(store.memory.pruneTrashedPages(characterId, chatId, {})).toBe(0);
        expect(store.memory.trashStats(characterId, chatId)!.count).toBe(3);

        // Explicit maxAgeMs prunes only pages at or older than the cutoff.
        expect(store.memory.pruneTrashedPages(characterId, chatId, { maxAgeMs: 5_000, now: 8_000 })).toBe(1);
        expect(store.memory.trashStats(characterId, chatId)!.count).toBe(2);

        // Explicit maxBytes prunes oldest remaining trashed pages until within budget.
        expect(store.memory.pruneTrashedPages(characterId, chatId, { maxBytes: 1 })).toBe(2);
        expect(store.memory.trashStats(characterId, chatId)!.count).toBe(0);
    });
});

describe("before-loss chat history admission and prioritized trimming", () => {
    it("skips before-loss capture when disk admission denies headroom and coalesces cleanup after admitted captures", () => {
        const examine = vi.fn((): { outcome: "captured" | "unchanged" } => ({ outcome: "captured" }));
        const afterCapture = vi.fn();

        const denied = createChatLossCapture({
            history: { available: () => true, examine },
            enabled: () => true,
            admit: () => false,
            afterCapture,
        });
        denied.beforeChatLoss("c1", "k1");
        expect(examine).not.toHaveBeenCalled();
        expect(afterCapture).not.toHaveBeenCalled();
        expect(denied.errors()).toBe(0);

        const admitted = createChatLossCapture({
            history: { available: () => true, examine },
            enabled: () => true,
            admit: () => true,
            afterCapture,
        });
        admitted.beforeChatLoss("c1", "k1");
        expect(examine).toHaveBeenCalledWith("c1", "k1", "beforeLoss");
        expect(afterCapture).toHaveBeenCalledTimes(1);

        examine.mockReturnValueOnce({ outcome: "unchanged" });
        admitted.beforeChatLoss("c1", "k1");
        expect(afterCapture).toHaveBeenCalledTimes(1);
    });

    it("trims older routine captures before beforeLoss captures under byte budget while bounding total bytes", async () => {
        const dir = await tempDir("risu-hist-priority-");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const sourceFile = path.join(dir, "resources.sqlite");
        const store = createResourceStore({ file: sourceFile, kinds });
        cleanups.push(() => store.close());

        let now = 1_000_000;
        const history = createChatHistoryStore({
            file: path.join(dir, "history.sqlite"),
            databaseFile: sourceFile,
            now: () => now,
        });
        cleanups.push(() => history.close());

        const { characterId, chatId } = createChatFixture(store);
        const writePayload = (id: string, fill: string) => {
            store.applyChanges({
                chats: [
                    {
                        characterId,
                        chatId,
                        baseRevision: store.chatRevision(characterId, chatId),
                        ops: [
                            {
                                op: "replace",
                                chat: {
                                    id: chatId,
                                    name: "Chat 1",
                                    note: "",
                                    localLore: [],
                                    fmIndex: -1,
                                    message: [{ chatId: id, role: "user", data: fill.repeat(400_000) }],
                                },
                            },
                        ],
                    },
                ],
            });
        };

        // 1. Old beforeLoss capture (~400 KB)
        writePayload("bl-1", "a");
        const bl = takeCapture(history, characterId, chatId, "beforeLoss");

        // 2. Newer timed capture (~400 KB)
        now += 1000;
        writePayload("sched-1", "b");
        const sched = takeCapture(history, characterId, chatId, "timed");

        // 3. Newest capture (~400 KB, always protected as newest of an existing chat)
        now += 1000;
        writePayload("newest-1", "c");
        const newest = history.examine(characterId, chatId, "timed");
        expect(newest.outcome).toBe("captured");

        // Trim under 1 MB cap (total ~1.2 MB): scheduled capture is evicted BEFORE the older beforeLoss capture.
        const cleaned = history.cleanup({ days: 365, maxMb: 1 });
        expect(cleaned.outcome).toBe("ok");
        const listed = history.listCaptures(characterId, chatId);
        expect(listed.outcome).toBe("ok");
        if (listed.outcome === "ok") {
            const ids = listed.captures.map((c) => c.id);
            expect(ids).not.toContain(sched.id);
            expect(ids).toContain(bl.id);
        }
    });
});

describe("thumbnail cache LRU budget and overwrite invalidation", () => {
    it("enforces maxEntries via LRU eviction and invalidates cached thumbnails on mutable asset overwrite", async () => {
        const dir = await tempDir("risu-thumb-gc-");
        const savePath = path.join(dir, "save");
        const assetsPath = path.join(savePath, "assets");
        await fs.mkdir(assetsPath, { recursive: true });

        const thumbnails = createThumbnailService({
            savePath,
            assetsPath,
            maxEntries: 2,
            maxBytes: 10 * 1024 * 1024,
        });

        const getThumb = async (key: string) => {
            const file = resolveStorageKey(savePath, key)!;
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(file, samplePng);
            const handle = await fs.open(file, "r");
            try {
                const stat = await handle.stat({ bigint: true });
                return await thumbnails.get({ key, size: 256, source: { handle, stat } });
            } finally {
                await handle.close();
            }
        };

        const t1 = await getThumb("assets/one.png");
        const t2 = await getThumb("assets/two.png");
        expect(t1.kind).toBe("webp");
        expect(t2.kind).toBe("webp");
        expect(thumbnails.cacheStats().entries).toBe(2);

        // Adding a 3rd entry triggers LRU eviction to stay at maxEntries = 2.
        const t3 = await getThumb("assets/three.png");
        expect(t3.kind).toBe("webp");
        expect(thumbnails.cacheStats().entries).toBeLessThanOrEqual(2);

        // Overwriting a mutable asset via /api/write invalidates its cached thumbnail.
        const s = await createResourceTestClient();
        cleanups.push(() => s.close());
        const key = "assets/mutable.png";
        const putRes = await s.request("/api/write", {
            method: "POST",
            headers: { "file-path": hex(key), "content-type": "application/octet-stream" },
            body: samplePng,
        });
        expect(putRes.status).toBe(200);
        const thumbRes = await s.request(`/api/asset/${hex(key)}?w=256`);
        expect(thumbRes.status).toBe(200);
        await thumbRes.arrayBuffer();
        expect(s.context.thumbnails.cacheStats().entries).toBe(1);

        const overwriteRes = await s.request("/api/write", {
            method: "POST",
            headers: { "file-path": hex(key), "content-type": "application/octet-stream" },
            body: samplePng,
        });
        expect(overwriteRes.status).toBe(200);
        expect(s.context.thumbnails.cacheStats().entries).toBe(0);
    });
});

describe("support-share duplicate reconciliation and diagnostic temp cleanup", () => {
    it("reconciles duplicate completed share bundles per target and sweeps abandoned temp files on startup", async () => {
        const dir = await tempDir("risu-diag-gc-");
        const sharedDir = path.join(dir, "shared");
        const reportsDir = path.join(dir, "reports");
        await fs.mkdir(sharedDir, { recursive: true });
        await fs.mkdir(reportsDir, { recursive: true });

        // Seed duplicate completed bundles for the same target plus abandoned temp files.
        const targetId = "11111111-1111-4111-8111-111111111111";
        const olderShare = path.join(sharedDir, `20260101T000000000Z-request-${targetId}.json`);
        const newerShare = path.join(sharedDir, `20260102T000000000Z-request-${targetId}.json`);
        const stateTmp = path.join(dir, ".state-abcdef01.tmp");
        const reportTmp = path.join(reportsDir, ".report-1234abcd.tmp");
        await fs.writeFile(olderShare, "{}");
        await fs.writeFile(newerShare, "{}");
        await fs.writeFile(stateTmp, "partial");
        await fs.writeFile(reportTmp, "partial");

        const journal = createDiagnosticsJournal({ dir, now: () => Date.UTC(2026, 1, 1) });
        cleanups.push(() => journal.close());
        journal.start();

        await expect(fs.stat(olderShare)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(fs.stat(newerShare)).resolves.toBeDefined();
        await expect(fs.stat(stateTmp)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(fs.stat(reportTmp)).rejects.toMatchObject({ code: "ENOENT" });
    });
});

describe("failed import-staging retry queue", () => {
    it("retries failed staging removals without walking the directory and stops after success", async () => {
        const dir = await tempDir("risu-staging-retry-");
        const target = path.join(dir, "import-staging");
        await fs.mkdir(target, { recursive: true });
        const payload = path.join(target, "payload.bin");
        await fs.writeFile(payload, "staging-data");

        const busy = Object.assign(new Error("EBUSY"), { code: "EBUSY" });
        const rm = vi.spyOn(fs, "rm").mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
        const readDir = vi.spyOn(fs, "readdir");
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        await cleanupStaging(target);
        expect(rm).toHaveBeenCalledOnce();
        await makeStaging(dir, "next");
        expect(rm).toHaveBeenCalledTimes(2);
        expect(log).toHaveBeenCalledOnce();
        expect(readDir).not.toHaveBeenCalledWith(target);
        expect(await fs.readFile(payload, "utf8")).toBe("staging-data");

        await retryStagingCleanup();
        await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
        await retryStagingCleanup();
        expect(rm).toHaveBeenCalledTimes(3);
    });
});

describe("immediate enforcement of lowered checkpoint and request-history caps", () => {
    it("prunes excess automatic checkpoints and lowers the policy in one transaction", async () => {
        const dir = await tempDir("risu-ckpt-cap-");
        const file = path.join(dir, "resources.sqlite");
        const store = createResourceStore({
            file,
            kinds: createKindRegistry(DEFAULT_RESOURCE_KINDS),
        });
        cleanups.push(() => store.close());
        const { characterId, chatId } = createChatFixture(store);

        const prior = { autoEvery: 2, autoKeep: 3, lastAutoTurns: 1 };
        store.checkpoints.writePolicy(characterId, chatId, prior);
        store.checkpoints.save(characterId, chatId, "Auto 1", "auto");
        store.checkpoints.save(characterId, chatId, "Auto 2", "auto");
        const newest = store.checkpoints.save(characterId, chatId, "Auto 3", "auto");
        const manual = store.checkpoints.save(characterId, chatId, "Manual 1", "manual");
        const before = store.checkpoints.list(characterId, chatId);
        expect(before).toHaveLength(4);

        const service = createCheckpointService({
            store,
            busy: () => false,
            memoryTasks: null,
        });
        const lower = () =>
            service.writePolicy({
                epoch: store.epoch(),
                body: { characterId, chatId, autoEvery: 5, autoKeep: 1 },
            });
        const db = new DatabaseSync(file);
        try {
            db.exec(`CREATE TRIGGER failPrune BEFORE DELETE ON chatCheckpoints
                     BEGIN SELECT RAISE(ABORT, 'prune failed'); END`);
            expect(lower).toThrow("prune failed");
            expect(store.checkpoints.readPolicy(characterId, chatId)).toEqual(prior);
            expect(store.checkpoints.list(characterId, chatId)).toEqual(before);
            db.exec("DROP TRIGGER failPrune");
        } finally {
            db.close();
        }

        expect(lower().status).toBe(200);
        expect(store.checkpoints.readPolicy(characterId, chatId)).toEqual({
            autoEvery: 5,
            autoKeep: 1,
            lastAutoTurns: 1,
        });
        expect(store.checkpoints.list(characterId, chatId)).toEqual([manual, newest]);
    });

    it("prunes requests and jobs when the configured limit drops and on reopen", async () => {
        const dir = await tempDir("risu-req-cap-");
        const file = path.join(dir, "requests.sqlite");
        let limit = 50;
        const history = createRequestHistory({ file, limit: () => limit });
        for (let i = 0; i < 15; i++) {
            history.begin({
                id: `r-${i}`,
                jobId: null,
                source: "chat",
                mode: "chat",
                chaId: "c1",
                chatId: "k1",
                messageId: null,
                content: false,
            });
            history.beginJob({ id: `j-${i}`, kind: "chat", chaId: "c1", chatId: "k1" });
        }
        expect(history.stats().rows).toBe(15);
        expect(history.listJobs({ limit: 50 }).items).toHaveLength(15);

        limit = 10;
        history.pruneNow();
        expect(history.stats().rows).toBe(10);
        expect(history.listJobs({ limit: 50 }).items).toHaveLength(10);
        history.close();

        // Reopen with a smaller byte budget: reconciles excess rows at startup without waiting for a write.
        const reopened = createRequestHistory({ file, limit: () => 50, maxBytes: 1 });
        cleanups.push(() => reopened.close());
        expect(reopened.stats().rows).toBe(0);
    });
});

describe("orphaned plugin storage namespace cleanup", () => {
    /** Reproduce an existing queue entry before the resource store opens and reconciles it. */
    function seedPendingDeletion(file: string, name: string) {
        const db = new DatabaseSync(file);
        try {
            db.prepare("INSERT INTO pendingPluginStorageDeletion (name) VALUES (?)").run(name);
        } finally {
            db.close();
        }
    }

    function refuseCommit(run: () => unknown) {
        const exec = DatabaseSync.prototype.exec;
        const failure = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
            if (sql === "COMMIT") throw new Error("test refused commit");
            return exec.call(this, sql);
        });
        try {
            expect(run).toThrow("test refused commit");
        } finally {
            failure.mockRestore();
        }
    }

    it("skips all deletion-queue SQL on ordinary commits, including after rolled-back consent", async () => {
        const file = path.join(await tempDir("risu-plugin-rollback-"), "resources.sqlite");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const store = createResourceStore({ file, kinds });
        cleanups.push(() => store.close());
        const storageKind = kinds.get(RESOURCE_KIND.pluginStorage)!;
        const plugins = store.put(kinds.get(RESOURCE_KIND.plugins)!, "main", [{ name: "installed" }], null);
        const data = { _ownedPluginStorage: { "installed\u0000key": "keep" } };
        // Abort while the new consent is still pending, before reconciliation can clear the queue flag.
        const db = new DatabaseSync(file);
        cleanups.push(() => db.close());
        db.exec(`
            CREATE TRIGGER refuse_cleanup BEFORE DELETE ON pendingPluginStorageDeletion
            BEGIN SELECT RAISE(ABORT, 'cleanup refused'); END;
        `);
        const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
        const queueQueries = () => prepare.mock.calls.filter(([sql]) => sql.includes("pendingPluginStorageDeletion"));
        const first = store.put(storageKind, "main", data, null);
        expect(queueQueries()).toEqual([]);

        expect(() =>
            store.deletePluginAndOwnedStorage("installed", {
                baseRevision: plugins.revision,
                deleteOwnedStorage: true,
            }),
        ).toThrow("cleanup refused");
        prepare.mockClear();
        const updated = { ...data, shared: "updated" };
        store.put(storageKind, "main", updated, first.revision);
        expect(queueQueries()).toEqual([]);
        expect(store.get(storageKind, "main")?.data).toEqual(updated);
    });

    it("restores queued consent and owned data when a transaction aborts after reconciliation", async () => {
        const file = path.join(await tempDir("risu-plugin-consent-"), "resources.sqlite");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const initial = createResourceStore({ file, kinds });
        const pluginsKind = kinds.get(RESOURCE_KIND.plugins)!;
        const storageKind = kinds.get(RESOURCE_KIND.pluginStorage)!;
        const plugins = initial.put(pluginsKind, "main", [{ name: "target" }], null);
        const storage = initial.put(storageKind, "main", { _ownedPluginStorage: { "target\u0000key": "value" } }, null);
        initial.close();
        seedPendingDeletion(file, "target");

        const store = createResourceStore({ file, kinds });
        cleanups.push(() => store.close());
        refuseCommit(() =>
            store.deletePluginAndOwnedStorage("target", { baseRevision: plugins.revision, deleteOwnedStorage: true }),
        );
        expect(store.get(pluginsKind, "main")).toEqual(plugins);
        expect(store.get(storageKind, "main")).toEqual(storage);

        store.put(pluginsKind, "main", [], plugins.revision);
        expect(store.get(storageKind, "main")?.data).toEqual({ _ownedPluginStorage: {} });
    });

    it("completes durable deletion intent across restart while preserving installed plugins, keep-data uninstalls, and shared keys", async () => {
        const dir = await tempDir("risu-plugin-gc-");
        const file = path.join(dir, "resources.sqlite");
        const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
        const pluginsKind = kinds.get(RESOURCE_KIND.plugins)!;
        const storageKind = kinds.get(RESOURCE_KIND.pluginStorage)!;

        const store1 = createResourceStore({ file, kinds });
        const p1 = store1.put(
            pluginsKind,
            "main",
            [
                { name: "installed-plug", script: "a" },
                { name: "deleting-plug", script: "b" },
                { name: "keep-data-plug", script: "c" },
            ],
            null,
        );
        store1.put(
            storageKind,
            "main",
            {
                sharedTopLevel: "keep",
                _pluginStorage: { legacy: "keep" },
                _safeLocalPluginStorage: { local: "keep" },
                _ownedPluginStorage: {
                    "installed-plug\u0000k": "stay",
                    "deleting-plug\u0000k": "remove-me",
                    "deleting-plug": { legacyDict: true },
                    "keep-data-plug\u0000k": "preserve-by-choice",
                },
            },
            null,
        );

        const remaining = store1.put(pluginsKind, "main", [{ name: "installed-plug", script: "a" }], p1.revision);
        store1.close();
        seedPendingDeletion(file, "deleting-plug");

        // Reopen verifies durable reconciliation and preservation of keep-data-plug and shared dictionaries.
        const store2 = createResourceStore({ file, kinds });
        cleanups.push(() => store2.close());
        const data = store2.get(storageKind, "main")!.data as Record<string, unknown>;
        expect(data.sharedTopLevel).toBe("keep");
        expect(data._pluginStorage).toEqual({ legacy: "keep" });
        expect(data._safeLocalPluginStorage).toEqual({ local: "keep" });
        expect(data._ownedPluginStorage).toEqual({
            "installed-plug\u0000k": "stay",
            "keep-data-plug\u0000k": "preserve-by-choice",
        });

        const repaired = store2.transaction(() => store2.dataHealth.repair(["prune_orphan_plugin_storage"]));
        expect(repaired).toEqual({ prune_orphan_plugin_storage: 1 });
        expect((store2.get(storageKind, "main")!.data as Record<string, unknown>)._ownedPluginStorage).toEqual({
            "installed-plug\u0000k": "stay",
        });

        // Atomic deletePluginAndOwnedStorage removes both plugin and its owned namespace in one transaction.
        store2.deletePluginAndOwnedStorage("installed-plug", {
            baseRevision: remaining.revision,
            deleteOwnedStorage: true,
        });
        expect(store2.get(pluginsKind, "main")!.data).toEqual([]);
        expect((store2.get(storageKind, "main")!.data as Record<string, unknown>)._ownedPluginStorage).toEqual({});
    });
});
