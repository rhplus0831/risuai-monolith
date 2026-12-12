// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { languageEnglish } from "src/lang/en";
import { settleFlush } from "src/ts/storage/tests/flushRetry";
import {
    bootMutations,
    mutationSync,
    SAVE_DEBOUNCE_MS,
    warmMutationGraph,
} from "src/ts/storage/tests/mutationStoresHarness";
import type { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import type { StorageController } from "./storageController.svelte";
import type { AssetLifecycleReport } from "../../../../../shared/assetLifecycle.ts";

const deps = vi.hoisted(() => ({
    readStorageReport: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["readStorageReport"]>(),
    readStorageStatus: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["readStorageStatus"]>(),
    startStorageScanCompact: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["startStorageScanCompact"]>(),
    startStorageScan: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["startStorageScan"]>(),
    sweepAssets: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["sweepAssets"]>(),
    loadAssetPreview: vi.fn<(typeof import("src/ts/storage/assetLifecycleClient"))["loadAssetPreview"]>(),
    listBackups: vi.fn<(typeof import("src/ts/storage/resourceClient"))["listBackups"]>(),
    alertConfirm: vi.fn<(typeof import("src/ts/alert"))["alertConfirm"]>(),
    alertNormalWait: vi.fn<(typeof import("src/ts/alert"))["alertNormalWait"]>(),
    alertNormal: vi.fn<(typeof import("src/ts/alert"))["alertNormal"]>(),
}));
const io = vi.hoisted(() => ({
    server: null as StoreBackedServer | null,
    batch: null as Promise<Response> | null,
    snapshots: [] as { theme: string; label: string | null }[],
    saveAck: null as { entered: () => void; release: Promise<void> } | null,
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: async (url: string, init?: RequestInit) => {
            if (url === "/api/backups") return Response.json({ items: await deps.listBackups() });
            if (url === "/api/backups/snapshot") {
                io.snapshots.push({
                    theme: io.server!.record("ui", "main")!.data.theme,
                    label: JSON.parse(init!.body as string).label,
                });
                return Response.json({ snapshot: { id: "saved-snapshot", label: null } });
            }
            const request = io.server!.fetch(url, init);
            if (url === "/api/resources/batch") io.batch = request;
            const response = await request;
            if (url === "/api/resources/batch" && io.saveAck) {
                const ack = io.saveAck;
                io.saveAck = null;
                ack.entered();
                await ack.release;
            }
            return response;
        },
    }),
);
vi.mock(
    "src/ts/storage/assetLifecycleClient",
    () =>
        ({
            readStorageReport: deps.readStorageReport,
            readStorageStatus: deps.readStorageStatus,
            startStorageScan: deps.startStorageScan,
            startStorageScanCompact: deps.startStorageScanCompact,
            sweepAssets: deps.sweepAssets,
            loadAssetPreview: deps.loadAssetPreview,
        }) satisfies typeof import("src/ts/storage/assetLifecycleClient"),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: deps.alertConfirm,
        alertNormalWait: deps.alertNormalWait,
        alertNormal: deps.alertNormal,
    }),
);

const runningReport = (version: number): AssetLifecycleReport => ({
    version,
    generatedAt: 1_700_000_000_000,
    complete: true,
    reasons: [],
    running: true,
    disk: null,
    usage: { assetsOnDisk: 0, resourcesDb: 0, snapshots: 0, thumbnails: 0, staging: 0, unmanaged: 0 },
    referenced: { logicalBytes: 0, dedupedBytes: 0, savings: 0, count: 0 },
    unreferenced: { count: 0, bytes: 0, pastGrace: { count: 0, bytes: 0 }, candidates: [], total: 0 },
    orphanInlays: { count: 0, bytes: 0, records: [], total: 0 },
    owners: [],
    snapshots: [],
});

function defer() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
}

let controller: StorageController;
beforeAll(
    () =>
        warmMutationGraph(() =>
            Promise.all([import("./storageController.svelte"), import("src/ts/drive/backuplocal")]),
        ),
    60_000,
);
beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers();
    io.snapshots.length = 0;
    io.saveAck = null;
    deps.listBackups.mockResolvedValue([]);
    const module = await import("./storageController.svelte");
    controller = new module.StorageController();
});
afterEach(async () => {
    controller.dispose();
    mutationSync.stopAll();
    try {
        // The snapshot deadline stops the caller's wait. The fake batch can still write to SQLite.
        if (io.server?.releaseBatch) {
            io.server.releaseBatch();
            await io.batch;
        }
    } finally {
        io.batch = null;
        io.server?.close();
        io.server = null;
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});

describe("StorageController scan and snapshot requests", () => {
    it("keeps read-only report rows plain while scan state changes", async () => {
        const report = { ...runningReport(7), running: false };
        report.unreferenced.candidates.push({ key: "assets/image.png", bytes: 9, since: 0 });
        report.orphanInlays.records.push({ id: "inlay", asset: null, bytes: 3, since: null });
        report.owners.push({ kind: "module", id: "id", name: "Owner", bytes: 12, count: 2 });
        deps.readStorageReport.mockResolvedValueOnce(report);
        await controller.load();
        deps.startStorageScanCompact.mockResolvedValueOnce({ running: true, version: 7 });
        expect(controller.running).toBe(false);
        await controller.scan();
        expect(controller.running).toBe(true);
        expect(report.running).toBe(false);
        const held = controller.report!;
        const sameRows = [
            Object.is(held.unreferenced.candidates[0], report.unreferenced.candidates[0]),
            Object.is(held.orphanInlays.records[0], report.orphanInlays.records[0]),
            Object.is(held.owners[0], report.owners[0]),
        ];
        expect(sameRows).toEqual([true, true, true]);
    });

    it("starts a held report with a compact scan and keeps it until the version changes or the scan stops", async () => {
        deps.readStorageReport.mockResolvedValueOnce({ ...runningReport(7), running: false });
        await controller.load();
        const held = controller.report;
        deps.readStorageReport.mockClear();
        deps.startStorageScanCompact.mockResolvedValueOnce({ running: true, version: 7 });
        deps.readStorageStatus.mockResolvedValue({ running: true, version: 7 });
        await controller.scan();
        expect(deps.startStorageScanCompact).toHaveBeenCalledExactlyOnceWith();
        expect(deps.startStorageScan).not.toHaveBeenCalled();
        expect(deps.readStorageReport).not.toHaveBeenCalled();
        expect(controller.report).toBe(held);
        expect(controller.report?.running).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(deps.readStorageStatus).toHaveBeenCalledExactlyOnceWith();
        expect(deps.readStorageReport).not.toHaveBeenCalled();

        for (const status of [
            { running: true, version: 8 },
            { running: false, version: 8 },
        ]) {
            controller.report!.running = false;
            deps.startStorageScanCompact.mockResolvedValueOnce(status);
            deps.readStorageReport.mockClear().mockResolvedValueOnce({
                ...runningReport(status.version),
                running: status.running,
                generatedAt: 1_800_000_000_000,
            });
            await controller.scan();
            expect(deps.readStorageReport).toHaveBeenCalledExactlyOnceWith();
            expect(controller.report).toMatchObject({ ...status, generatedAt: 1_800_000_000_000 });
        }
        expect(deps.startStorageScanCompact).toHaveBeenCalledTimes(3);
        expect(deps.startStorageScan).not.toHaveBeenCalled();
    });

    it("starts a full scan and polls when the initial report could not be loaded", async () => {
        deps.readStorageReport.mockRejectedValueOnce(new Error("Initial read failed"));
        await controller.load();
        expect(controller.report).toBeNull();
        deps.readStorageReport.mockClear();
        deps.startStorageScan.mockResolvedValueOnce(runningReport(4));
        deps.readStorageStatus.mockResolvedValueOnce({ running: true, version: 4 });
        await controller.scan();
        expect(deps.startStorageScan).toHaveBeenCalledExactlyOnceWith();
        expect(deps.startStorageScanCompact).not.toHaveBeenCalled();
        expect(controller.report?.version).toBe(4);
        expect(controller.running).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(deps.readStorageStatus).toHaveBeenCalledExactlyOnceWith();
        expect(deps.readStorageReport).not.toHaveBeenCalled();
    });

    it("replaces pinned and relabeled snapshots from the answer and lists backups only for a missing row", async () => {
        const client = await import("src/ts/storage/resourceClient");
        const update = vi.spyOn(client, "updateSnapshot");
        const first = { id: "first", createdAt: "2026-01-01T00:00:00Z", size: 10, pinned: false, label: null };
        const other = { ...first, id: "other" };
        controller.snapshots = [first, other];
        controller.busy = false;
        try {
            const pinned = { ...first, pinned: true, label: "Server label", size: 20 };
            update.mockResolvedValueOnce(pinned);
            await controller.pin(first.id, false);
            expect(update).toHaveBeenLastCalledWith(first.id, { pinned: true });
            expect(controller.snapshots).toEqual([pinned, other]);
            expect(deps.listBackups).not.toHaveBeenCalled();
            controller.editingLabel = first.id;
            controller.labelText = "  New label  ";
            const labeled = { ...pinned, label: "New label", size: 30 };
            update.mockResolvedValueOnce(labeled);
            await controller.saveLabel(first.id);
            expect(update).toHaveBeenLastCalledWith(first.id, { label: "  New label  " });
            expect(controller.snapshots).toEqual([labeled, other]);
            expect(controller.editingLabel).toBeNull();
            expect(deps.listBackups).not.toHaveBeenCalled();
            for (const action of [() => controller.pin(first.id, true), () => controller.saveLabel(first.id)]) {
                controller.snapshots = [other];
                update.mockResolvedValueOnce(labeled);
                deps.listBackups.mockClear().mockResolvedValueOnce([labeled, other]);
                await action();
                expect(deps.listBackups).toHaveBeenCalledExactlyOnceWith();
                expect(controller.snapshots).toEqual([labeled, other]);
            }
        } finally {
            update.mockRestore();
        }
    });
});

describe("StorageController", () => {
    it("waits for a retrying edit's acknowledgement before requesting its snapshot", async () => {
        const h = await bootMutations((server) => {
            io.server = server;
        });
        const original = h.record("ui").theme;
        h.fake.failNext = { status: 0, times: 1, match: (url) => url === "/api/resources/batch" };
        h.settings.ui.theme = "pending theme";
        await tick();
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(h.fake.failNext).toBeNull();
        expect(h.record("ui").theme).toBe(original);

        const entered = defer();
        const release = defer();
        io.saveAck = { entered: () => entered.resolve(), release: release.promise };
        controller.busy = false;
        controller.snapshotLabel = "Before risky change";
        const taking = controller.take();
        try {
            await Promise.race([entered.promise, taking]);
            expect(io.snapshots).toEqual([]);
        } finally {
            release.resolve();
            await taking;
        }
        expect(io.snapshots).toEqual([{ theme: "pending theme", label: "Before risky change" }]);
        expect(controller.snapshotLabel).toBe("");
        expect(controller.error).toBe("");
        expect(controller.busy).toBe(false);
        expect(deps.alertNormal).not.toHaveBeenCalled();
    });

    it("keeps the label and shows a failed flush without requesting a snapshot", async () => {
        const h = await bootMutations((server) => {
            io.server = server;
        });
        h.settings.ui.theme = "unsaved theme";
        // The save fails and the flush's resend stays unanswered: the snapshot stops at the save deadline.
        h.fake.failNext = { status: 0, times: 1, match: (url) => url === "/api/resources/batch" };
        h.fake.holdNextBatch = true;
        controller.busy = false;
        controller.snapshotLabel = "Keep this label";
        await settleFlush(Promise.resolve(controller.take()));
        expect(h.fake.failNext).toBeNull();
        expect(h.fake.releaseBatch).not.toBeNull();
        expect(io.snapshots).toEqual([]);
        expect(controller.error).toBe(languageEnglish.storage.snapshotSaveFailed(languageEnglish.resourceSaveTimedOut));
        expect(controller.snapshotLabel).toBe("Keep this label");
        expect(controller.busy).toBe(false);
        expect(deps.alertNormal).not.toHaveBeenCalled();
    });

    it.each(["chat", "order"])(
        "names a refused %s and any discarded work in the snapshot notice even if refreshing the list fails",
        async (kind) => {
            const h = await bootMutations((server) => {
                io.server = server;
            });
            if (kind === "chat") h.chat.setChatMeta({ chaId: "c", chatId: "k" }, { note: "refused note" });
            else h.chat.reorderChats("c", ["j", "k"]);
            h.fake.failNext = {
                status: 400,
                times: 1,
                match: (url) => url === "/api/resources/batch",
                body: { error: `${kind === "chat" ? "chats" : "chatOrders"}[0] is refused` },
            };
            deps.listBackups.mockRejectedValueOnce(new Error("Snapshot list unavailable"));
            controller.busy = false;
            await controller.take();
            expect(io.snapshots).toHaveLength(1);
            expect(deps.alertNormal).toHaveBeenCalledExactlyOnceWith(
                (kind === "chat" ? `${languageEnglish.backupDiscardedChanges}\n\n` : "") +
                    `${languageEnglish.storage.snapshotRefusedChanges}\n` +
                    (kind === "chat" ? "- C / K" : "- Chat order: C"),
            );
            expect(controller.error).toBe("Snapshot list unavailable");
        },
    );

    it("reads the full report when a status poll changes version while the run is still running", async () => {
        deps.readStorageReport.mockResolvedValueOnce(runningReport(1)).mockResolvedValue(runningReport(2));
        deps.readStorageStatus.mockResolvedValue({ running: true, version: 2 });
        await controller.load();
        expect(deps.readStorageReport).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(deps.readStorageStatus).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(deps.readStorageStatus).toHaveBeenCalledExactlyOnceWith();
        expect(deps.readStorageReport).toHaveBeenCalledTimes(2);
        expect(controller.report?.version).toBe(2);
        expect(controller.running).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(deps.readStorageStatus).toHaveBeenCalledTimes(2);
        expect(deps.readStorageReport).toHaveBeenCalledTimes(2);
    });
});
