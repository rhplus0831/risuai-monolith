// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ASSET_LEASE_MS } from "../../../shared/assetLifecycle.ts";
import type { Chat } from "../../../shared/database.ts";
import { createChatHistoryPass, type ChatHistoryPassOptions } from "../data/chatHistoryPass.ts";
import { createChatHistoryStore, type ChatHistoryStore } from "../data/chatHistoryStore.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { diskWithFree, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
import { InsufficientStorageError } from "../http/diskSpace.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";
import { readCapture } from "./chatHistoryFixtures.ts";
import { stageSnapshot } from "./stagedRestore.ts";
import { createResourceTestClient } from "./testSupport.ts";

const NOW = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const MINUTE = 60_000;
const MIB = 1024 * 1024;
const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const ui = kinds.get("ui")!;
const characters = kinds.get("characters")!;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

function chat(id: string, note = "Original"): Chat {
    return { id, name: id, note, localLore: [], fmIndex: -1, message: [] };
}

function createChat(id: string, note = "Original") {
    return { characterId: "c", chatId: id, baseRevision: null, ops: [{ op: "create" as const, chat: chat(id, note) }] };
}

function edit(store: ResourceStore, id: string, note: string) {
    store.applyChanges({
        chats: [
            {
                characterId: "c",
                chatId: id,
                baseRevision: store.chatRevision("c", id),
                ops: [{ op: "meta", set: { note } }],
            },
        ],
    });
}

function captures(history: ChatHistoryStore, id: string) {
    const result = history.listCaptures("c", id);
    if (result.outcome === "missing") return [];
    if (result.outcome !== "ok") throw new Error(`listCaptures: ${result.outcome}`);
    return result.captures;
}

function lastPass(history: ChatHistoryStore) {
    const result = history.status();
    if (result.outcome !== "ok") throw new Error(`Expected history status, got ${result.outcome}`);
    return result.lastPass;
}

function lineages(history: ChatHistoryStore) {
    const result = history.listLineages();
    if (result.outcome !== "ok") throw new Error(`listLineages: ${result.outcome}`);
    return result.lineages;
}

function fixture(options: Partial<ChatHistoryPassOptions> = {}) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-chat-history-pass-"));
    mkdirSync(path.join(dir, "data"));
    const databaseFile = path.join(dir, "data", "resources.sqlite");
    const store = createResourceStore({ file: databaseFile, kinds });
    const history = createChatHistoryStore({
        file: path.join(dir, "data", "chat-history.sqlite"),
        databaseFile,
        now: () => Date.now(),
    });
    const gate = { active: false };
    const pass = createChatHistoryPass({
        store,
        history,
        gate,
        uiKind: ui,
        savePath: dir,
        chatHeld: () => false,
        freeSpace: async () => {},
        databaseBytes: async () => 4096,
        yieldTurn: async () => {},
        now: () => Date.now(),
        log: vi.fn(),
        useWorker: false,
        ...options,
    });
    onTestFinished(async () => {
        await pass.close();
        history.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    store.put(characters, "c", { chaId: "c", name: "Guide" }, null);
    store.applyChanges({ chats: [createChat("a"), createChat("b")] });
    return {
        dir,
        store,
        history,
        gate,
        pass,
        setUi(data: Record<string, unknown>) {
            const current = store.get(ui, "main")!;
            store.put(ui, "main", { ...(current.data as object), ...data }, current.revision);
        },
    };
}

/** Hold exactly the next yield; neither the test nor the pass races a real deadline. */
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function pause() {
    const entered = deferred();
    const released = deferred();
    let armed = false;
    return {
        arm() {
            armed = true;
        },
        entered: entered.promise,
        release: () => released.resolve(),
        async yieldTurn() {
            if (!armed) return;
            armed = false;
            entered.resolve();
            await released.promise;
        },
    };
}

it("captures every chat first, writes nothing unchanged, and captures only an edited chat as timed", async () => {
    const { store, history, pass } = fixture();
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 2, skipped: 0, error: null } });
    const firstA = captures(history, "a");
    const firstB = captures(history, "b");
    expect(firstA.map(({ reason }) => reason)).toEqual(["first"]);
    expect(firstB.map(({ reason }) => reason)).toEqual(["first"]);
    const writes = history.writeCount();

    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 0 } });
    expect(history.writeCount()).toBe(writes);
    expect(captures(history, "a")).toEqual(firstA);
    expect(captures(history, "b")).toEqual(firstB);

    edit(store, "b", "Edited");
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 1 } });
    expect(captures(history, "a")).toEqual(firstA);
    expect(captures(history, "b").map(({ reason }) => reason)).toEqual(["timed", "first"]);
    expect(await readCapture(history, captures(history, "b")[0].id)).toMatchObject({ data: { note: "Edited" } });
});

it("skips a held chat and captures it after its job releases it", async () => {
    let held = true;
    const { history, pass } = fixture({ chatHeld: (characterId, id) => held && characterId === "c" && id === "b" });
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 1, skipped: 1 } });
    expect(captures(history, "a")).toHaveLength(1);
    expect(captures(history, "b")).toEqual([]);
    held = false;
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 1, skipped: 0 } });
    expect(captures(history, "b").map(({ reason }) => reason)).toEqual(["first"]);
});

it("marks a deleted chat orphaned and clears the mark when its id returns, even with captures off", async () => {
    const { store, history, pass, setUi } = fixture();
    await pass.run();
    setUi({ chatHistoryEnabled: false });
    deleteChatThroughTrash(store, "c", "b");
    await pass.run();
    expect(lineages(history).find(({ chatId }) => chatId === "b")).toMatchObject({
        orphanedAt: NOW,
        state: "chatGone",
    });
    store.applyChanges({ chats: [createChat("b")] });
    await pass.run();
    expect(lineages(history).find(({ chatId }) => chatId === "b")).toMatchObject({ orphanedAt: null, state: "active" });
    expect(captures(history, "b")).toHaveLength(1);
});

it("captures nothing when disabled but applies the current retention days and cap", async () => {
    const { store, history, pass, setUi } = fixture();
    // Just over the smallest legal cap; a later small capture makes this page unprotected.
    edit(store, "a", "A".repeat(64 * MIB));
    await pass.run();
    edit(store, "a", "Small");
    edit(store, "b", "Second");
    await pass.run();
    setUi({ chatHistoryEnabled: false, chatHistoryDays: 30, chatHistoryMaxMb: 0 });
    edit(store, "b", "Must not capture");
    await pass.run();
    expect(captures(history, "a")).toHaveLength(2);
    expect(captures(history, "b")).toHaveLength(2);

    setUi({ chatHistoryMaxMb: 64 });
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 0 } });
    expect(captures(history, "a")).toHaveLength(1);
    expect(captures(history, "b")).toHaveLength(2);
    vi.setSystemTime(NOW + 2 * DAY);
    setUi({ chatHistoryDays: 1 });
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 0 } });
    expect(captures(history, "b")).toHaveLength(1);
    expect(await readCapture(history, captures(history, "b")[0].id)).toMatchObject({ data: { note: "Second" } });
});

it.each([true, false])("uses settings saved at the final yield with new captures enabled=%s", async (enabled) => {
    const barrier = pause();
    const { store, history, pass, setUi } = fixture({ yieldTurn: barrier.yieldTurn });
    await pass.run();
    vi.setSystemTime(NOW + 2 * DAY);
    edit(store, "a", "Keep under the longer retention");
    await pass.run();
    vi.setSystemTime(NOW + 3 * DAY);
    edit(store, "a", "Newest capture");
    await pass.run();
    const before = captures(history, "a");
    expect(before).toHaveLength(3);

    // The second capture replaced the first 3.5 days ago, the newest replaced the second 2.5 days ago.
    vi.setSystemTime(NOW + 5.5 * DAY);
    setUi({ chatHistoryEnabled: enabled, chatHistoryDays: 1, chatHistoryMaxMb: 64 });
    const cleanup = vi.spyOn(history, "cleanup");
    barrier.arm();
    const running = pass.run();
    try {
        await barrier.entered;
        setUi({ chatHistoryDays: 3, chatHistoryMaxMb: 0 });
    } finally {
        barrier.release();
        await running;
    }
    expect(await running).toMatchObject({ outcome: "ran", result: { captured: 0, error: null } });
    expect(cleanup).toHaveBeenCalledExactlyOnceWith({
        days: 3,
        maxMb: 0,
        liveChats: new Set([JSON.stringify(["c", "a"]), JSON.stringify(["c", "b"])]),
    });
    expect(captures(history, "a")).toEqual(before.slice(0, 2));
});

it("logs each deferred retention failure once and retries cleanup even when orphan marking fails", async () => {
    const log = vi.fn();
    const { pass, history } = fixture({ log });
    vi.spyOn(history, "markOrphans").mockReturnValue({ outcome: "failed", error: "cannot mark" });
    const cleanup = vi.spyOn(history, "cleanup").mockReturnValue({ outcome: "failed", error: "cannot trim" });
    for (let index = 0; index < 2; index++) {
        pass.requestCleanup();
        pass.requestCleanup();
        await yieldImmediate();
    }
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.flat()).toEqual([
        "[ChatHistory] Marking orphans failed: cannot mark",
        "[ChatHistory] Cleanup failed: cannot trim",
    ]);
    expect(await pass.run()).toMatchObject({ result: { error: "Marking orphans failed: cannot mark" } });
    expect(log).toHaveBeenCalledTimes(2);
});

it("records a settings reread failure and skips orphan marking and cleanup", async () => {
    const barrier = pause();
    const { store, history, pass, setUi } = fixture({ yieldTurn: barrier.yieldTurn });
    await pass.run();
    edit(store, "a", "Newer capture");
    await pass.run();
    deleteChatThroughTrash(store, "c", "b");
    setUi({ chatHistoryEnabled: false, chatHistoryDays: 1 });
    vi.setSystemTime(NOW + 31 * DAY);
    const before = captures(history, "a");
    expect(before).toHaveLength(2);
    expect(lineages(history).find(({ chatId }) => chatId === "b")).toMatchObject({ orphanedAt: null });
    const markOrphans = vi.spyOn(history, "markOrphans");
    const cleanup = vi.spyOn(history, "cleanup");

    barrier.arm();
    const running = pass.run();
    try {
        await barrier.entered;
        vi.spyOn(store, "get").mockImplementationOnce(() => {
            throw new Error("UI settings unavailable on reread");
        });
    } finally {
        barrier.release();
        await running;
    }
    const error = "Reading the settings failed: UI settings unavailable on reread";
    expect(await running).toMatchObject({ outcome: "ran", result: { error } });
    expect(lastPass(history)).toMatchObject({ error });
    expect(markOrphans).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();
    expect(captures(history, "a")).toEqual(before);
    expect(lineages(history).find(({ chatId }) => chatId === "b")).toMatchObject({ orphanedAt: null, captureCount: 1 });
});

it.each(["maintenance", "epoch"] as const)(
    "stops before the next chat on %s and leaves orphans and retention untouched",
    async (interruption) => {
        const barrier = pause();
        const { dir, store, history, pass, gate, setUi } = fixture({ yieldTurn: barrier.yieldTurn });
        store.applyChanges({ chats: [createChat("gone")] });
        await pass.run();
        edit(store, "a", "Second");
        await pass.run();
        const oldCaptures = [...captures(history, "a"), ...captures(history, "b")];
        expect(oldCaptures).toHaveLength(3);
        deleteChatThroughTrash(store, "c", "gone");
        edit(store, "a", "Third");
        edit(store, "b", "Second");
        vi.setSystemTime(NOW + 2 * DAY);
        setUi({ chatHistoryDays: 1 });
        const snapshot = path.join(dir, "restore.sqlite");
        await store.backupTo(snapshot);
        const staged = await stageSnapshot(snapshot, kinds);
        barrier.arm();
        const running = pass.run();
        try {
            await barrier.entered;
            expect([...captures(history, "a"), ...captures(history, "b")]).toHaveLength(4);
            gate.active = true;
            if (interruption === "epoch") {
                const epoch = store.epoch();
                store.replaceAll(staged.file, staged.report);
                expect(store.epoch()).not.toBe(epoch);
                gate.active = false;
            }
        } finally {
            barrier.release();
        }
        expect(await running).toMatchObject({ outcome: "ran", result: { captured: 1, skipped: 1, error: null } });
        const kept = [...captures(history, "a"), ...captures(history, "b")];
        expect(kept).toHaveLength(4);
        expect(kept).toEqual(expect.arrayContaining(oldCaptures));
        expect(lineages(history).find(({ chatId }) => chatId === "gone")).toMatchObject({ orphanedAt: null });
    },
);

it("examines every chat after replaceAll but captures only restored content that differs", async () => {
    const { dir, store, history, pass } = fixture();
    await pass.run();
    const originalA = captures(history, "a");
    const snapshot = path.join(dir, "restore.sqlite");
    await store.backupTo(snapshot);
    const staged = await stageSnapshot(snapshot, kinds);
    edit(store, "b", "Newer than snapshot");
    await pass.run();
    const epoch = store.epoch();
    store.replaceAll(staged.file, staged.report);
    expect(store.epoch()).not.toBe(epoch);
    const examined = vi.spyOn(history, "examine");
    try {
        expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 1 } });
        expect(examined.mock.calls.map(([characterId, chatId]) => `${characterId}/${chatId}`).sort()).toEqual([
            "c/a",
            "c/b",
        ]);
        expect(captures(history, "a")).toEqual(originalA);
        expect(captures(history, "b").map(({ reason }) => reason)).toEqual(["timed", "timed", "first"]);
        expect(await readCapture(history, captures(history, "b")[0].id)).toMatchObject({ data: { note: "Original" } });
    } finally {
        examined.mockRestore();
    }
});

it("keeps captures by the longer retention in force when a restored store brings a shorter one", async () => {
    const { dir, store, history, pass, setUi } = fixture();
    const snapshot = path.join(dir, "restore.sqlite");
    await store.backupTo(snapshot);
    setUi({ chatHistoryDays: 365 });
    await pass.run();
    vi.setSystemTime(NOW + DAY);
    edit(store, "a", "Newer than snapshot");
    await pass.run();
    const before = captures(history, "a");
    expect(before).toHaveLength(2);

    // The first capture was replaced 99 days ago, longer than the 30 days of the snapshot.
    vi.setSystemTime(NOW + 100 * DAY);
    const staged = await stageSnapshot(snapshot, kinds);
    store.replaceAll(staged.file, staged.report);
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { error: null } });
    expect(captures(history, "a").slice(1)).toEqual(before);
});

it("skips captures on disk shortage, keeps the result, and switches from database size to 256 MiB", async () => {
    let short = true;
    const freeSpace = vi.fn(async (estimate: number) => {
        if (short) throw new InsufficientStorageError(estimate, 0);
    });
    const { store, history, pass } = fixture({ databaseBytes: async () => 12345, freeSpace });
    const refused = { at: NOW, captured: 0, skipped: 2, shortage: true, hookErrors: 0, error: null };
    expect(await pass.run()).toEqual({ outcome: "ran", result: refused });
    expect(freeSpace.mock.calls).toEqual([[24690]]);
    expect(lastPass(history)).toEqual(refused);
    expect(history.status()).toMatchObject({ captures: 0, lastPass: refused });
    short = false;
    await pass.run();
    edit(store, "a", "Edited");
    short = true;
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 0, skipped: 1, shortage: true } });
    expect(freeSpace.mock.calls).toEqual([[24690], [24690], [256 * MIB]]);
    expect(captures(history, "a")).toHaveLength(1);
    expect(history.status()).toMatchObject({ lastPass: { shortage: true, captured: 0 } });
    store.applyChanges({ chats: [createChat("new")] });
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 0, skipped: 2, shortage: true } });
    expect(freeSpace.mock.calls).toEqual([[24690], [24690], [256 * MIB], [24690]]);
    expect(captures(history, "new")).toEqual([]);
});

it("answers running, maintenance, unavailable, and closed when a pass cannot start", async () => {
    const barrier = pause();
    const { history, pass, gate } = fixture({ yieldTurn: barrier.yieldTurn });
    gate.active = true;
    expect(await pass.run()).toEqual({ outcome: "maintenance" });
    expect(lastPass(history)).toBeNull();
    gate.active = false;
    barrier.arm();
    const running = pass.run();
    try {
        await barrier.entered;
        expect(await pass.run()).toEqual({ outcome: "running" });
    } finally {
        barrier.release();
        await running;
    }
    history.close();
    expect(await pass.run()).toEqual({ outcome: "unavailable" });
    pass.beginShutdown();
    expect(await pass.run()).toEqual({ outcome: "closed" });
});

it("reports a settings read error and skips capture and retention work", async () => {
    const { store, history, pass } = fixture();
    vi.spyOn(store, "get").mockImplementationOnce(() => {
        throw new Error("UI settings unavailable");
    });
    const examine = vi.spyOn(history, "examine");
    const markOrphans = vi.spyOn(history, "markOrphans");
    const cleanup = vi.spyOn(history, "cleanup");
    const vacuum = vi.spyOn(history, "incrementalVacuum");

    expect(await pass.run()).toMatchObject({
        outcome: "ran",
        result: { error: "Reading the settings failed: UI settings unavailable" },
    });
    for (const step of [examine, markOrphans, cleanup, vacuum]) expect(step).not.toHaveBeenCalled();
});

it("stops before the second vacuum step when maintenance starts during its yield", async () => {
    const barrier = pause();
    const { dir, store, history, pass, gate, setUi } = fixture({ yieldTurn: barrier.yieldTurn });
    setUi({ chatHistoryEnabled: false });
    edit(store, "a", "A".repeat(32 * 1024));
    expect(history.examine("c", "a", "timed").outcome).toBe("captured");
    expect(history.delete({ scope: "all" })).toMatchObject({ outcome: "ok", captures: 1 });
    const db = new DatabaseSync(path.join(dir, "data", "chat-history.sqlite"), { readOnly: true });
    onTestFinished(() => db.close());
    const freePages = () => Number(db.prepare("PRAGMA freelist_count").get()!.freelist_count);
    const before = freePages();
    expect(before).toBeGreaterThan(1);
    const incrementalVacuum = history.incrementalVacuum;
    const vacuum = vi.spyOn(history, "incrementalVacuum").mockImplementation((options) => {
        barrier.arm();
        return incrementalVacuum({ ...options, stepPages: 1 });
    });
    const running = pass.run();
    try {
        await barrier.entered;
        expect(freePages()).toBe(before - 1);
        gate.active = true;
    } finally {
        barrier.release();
        await running;
    }
    expect(vacuum.mock.calls[0][0]?.shouldStop?.()).toBe(true);
    expect(freePages()).toBe(before - 1);
});

it("close waits for the running pass and stops it before its next chat", async () => {
    const barrier = pause();
    const { pass, history } = fixture({ yieldTurn: barrier.yieldTurn });
    pass.start();
    barrier.arm();
    const running = pass.run();
    try {
        await barrier.entered;
        const closing = pass.close();
        expect(vi.getTimerCount()).toBe(0);
        expect(await Promise.race([closing, Promise.resolve("pending")])).toBe("pending");
        barrier.release();
        await closing;
        expect(await Promise.race([running, Promise.resolve("still running")])).toMatchObject({
            outcome: "ran",
            result: { captured: 1 },
        });
        expect(history.status()).toMatchObject({ captures: 1, lastPass: { captured: 1, skipped: 1, error: null } });
    } finally {
        barrier.release();
        await running;
    }
});

async function serverWithChats(options: Parameters<typeof createResourceTestClient>[0] = {}) {
    const server = await createResourceTestClient({
        ...options,
        chatHistoryPass: {
            useWorker: false,
            freeSpace: async () => {},
            databaseBytes: async () => 4096,
            yieldTurn: async () => {},
            ...options.chatHistoryPass,
        },
    });
    onTestFinished(() => server.close());
    const created = await server.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c" } }],
        chats: [createChat("a"), createChat("b")],
    });
    expect(created.status).toBe(200);
    const { chats: createdChats } = (await created.json()) as { chats: { revision: string }[] };
    return {
        ...server,
        createdChats,
        async setUi(data: Record<string, unknown>) {
            const current = (await (await server.get("ui", "main")).json()) as { revision: string; data: object };
            expect(
                (await server.put("ui", "main", { baseRevision: current.revision, data: { ...current.data, ...data } }))
                    .status,
            ).toBe(200);
        },
    };
}

it("starts at two minutes, rereads the interval and switch, and stops its timer at server shutdown", async () => {
    const server = await serverWithChats();
    const { chatHistory: history, chatHistoryPass: pass } = server.context;
    await server.setUi({ chatHistoryMinutes: 10, chatHistoryEnabled: false });
    server.context.startBackgroundTasks();
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1);
    expect(lastPass(history)).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(lastPass(history)).toMatchObject({ at: NOW + 2 * MINUTE, captured: 0 });
    await server.setUi({ chatHistoryMinutes: 20, chatHistoryEnabled: true });
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    expect(lastPass(history)?.at).toBe(NOW + 2 * MINUTE);
    await vi.advanceTimersByTimeAsync(1);
    expect(lastPass(history)).toMatchObject({ at: NOW + 12 * MINUTE, captured: 2 });
    await server.setUi({ chatHistoryEnabled: false });
    expect((await server.json("/api/resources/batch", { chats: [createChat("later")] })).status).toBe(200);
    await vi.advanceTimersByTimeAsync(20 * MINUTE - 1);
    expect(lastPass(history)?.at).toBe(NOW + 12 * MINUTE);
    await vi.advanceTimersByTimeAsync(1);
    expect(lastPass(history)).toMatchObject({ at: NOW + 32 * MINUTE, captured: 0 });
    expect(captures(history, "later")).toEqual([]);
    await server.context.snapshots.withMaintenance(async () => {
        expect(await pass.run()).toEqual({ outcome: "maintenance" });
    });
    const last = lastPass(history);
    server.context.beginShutdown();
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(lastPass(history)).toEqual(last);
    expect(await pass.run()).toEqual({ outcome: "closed" });
});

it("server disposal drains the pass and closes history before the resource store", async () => {
    const barrier = pause();
    const server = await serverWithChats({ chatHistoryPass: { yieldTurn: barrier.yieldTurn } });
    const { chatHistory: history, chatHistoryPass: pass } = server.context;
    barrier.arm();
    const running = pass.run();
    await barrier.entered;
    let finished = false;
    void running.then(() => {
        finished = true;
    });
    const closeHistory = history.close.bind(history);
    const observations: { drained: boolean; result: unknown }[] = [];
    const historyClose = vi.spyOn(history, "close").mockImplementation(() => {
        observations.push({ drained: finished, result: lastPass(history) });
        closeHistory();
    });
    const closeDatabase = DatabaseSync.prototype.close;
    const resourceCloseStates: boolean[] = [];
    const databaseClose = vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (this: DatabaseSync) {
        const files = this.prepare("PRAGMA database_list").all();
        if (files.some((file) => file.file === path.join(server.savePath, "data", "resources.sqlite"))) {
            resourceCloseStates.push(history.available());
        }
        closeDatabase.call(this);
    });
    const closePass = pass.close.bind(pass);
    const passClose = vi.spyOn(pass, "close").mockImplementation(async () => {
        const closing = closePass();
        try {
            expect(await Promise.race([closing, Promise.resolve("pending")])).toBe("pending");
        } finally {
            barrier.release();
        }
        await closing;
    });
    const disposing = server.context.dispose();
    try {
        // The call-through close releases the held turn only once disposal starts draining it.
        // Omitting that drain lets history close with an unfinished pass and no kept result.
        await disposing;
        expect(observations).toEqual([
            { drained: true, result: expect.objectContaining({ captured: 1, skipped: 1, error: null }) },
        ]);
        expect(resourceCloseStates.length).toBeGreaterThan(0);
        expect(resourceCloseStates.every((available) => !available)).toBe(true);
        expect(await running).toMatchObject({ outcome: "ran" });
    } finally {
        barrier.release();
        await running;
        passClose.mockRestore();
        historyClose.mockRestore();
        databaseClose.mockRestore();
    }
});

/** Observe real worker requests; no worker implementation or response is mocked. */
function observeWorkers(onPost?: () => void) {
    const sent = deferred();
    const workers = new Set<Worker>();
    const requests: unknown[] = [];
    const limits: Worker["resourceLimits"][] = [];
    const post = Worker.prototype.postMessage;
    const posts = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
        this: Worker,
        value,
        transfer,
    ) {
        if (typeof value?.characterId === "string" && typeof value?.chatId === "string") {
            workers.add(this);
            requests.push(value);
            limits.push(this.resourceLimits);
            onPost?.();
            sent.resolve();
        }
        return post.call(this, value, transfer);
    });
    return { workers, requests, limits, sent: sent.promise, restore: () => posts.mockRestore() };
}

it("captures multiple chats in one real worker, synchronizes writes, and awaits its termination", async () => {
    // No useWorker override: file-backed stores must select the worker by default.
    const { history, pass } = fixture({ useWorker: undefined });
    const observed = observeWorkers();
    const local = vi.spyOn(history, "examine");
    const writes = history.writeCount();
    expect(await pass.run()).toMatchObject({ outcome: "ran", result: { captured: 2, error: null } });
    expect(local).not.toHaveBeenCalled();
    expect(observed.requests).toMatchObject([
        { chatId: "a", id: 1 },
        { chatId: "b", id: 2 },
    ]);
    expect(observed.workers.size).toBe(1);
    expect([...observed.workers].every((worker) => worker.threadId === -1)).toBe(true);
    expect(observed.limits[0]).toMatchObject({
        maxOldGenerationSizeMb: 2048,
        maxYoungGenerationSizeMb: 64,
        stackSizeMb: 4,
    });
    expect(history.writeCount()).toBe(writes + 2);
    expect(captures(history, "a")).toHaveLength(1);
    expect(captures(history, "b")).toHaveLength(1);
    expect(await pass.run()).toMatchObject({ result: { captured: 0 } });
    expect(observed.workers.size).toBe(1);
    expect(history.writeCount()).toBe(writes + 2);
});

it("keeps sweep candidates while a worker capture awaits its reply or termination and write fence", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "performance"], now: NOW });
    for (const ending of ["reply", "termination"] as const) {
        const clock = sweepClock();
        const server = await serverWithChats({ assetLifecycle: clock.options, chatHistoryPass: { useWorker: true } });
        const { chatHistory: history, chatHistoryPass: pass, assetLifecycle: lifecycle } = server.context;
        const key = "assets/unused.png";
        const file = seedSweepAsset(server, key);
        const inlay = { type: "image", name: "Unused", ext: "png", asset: "assets/absent.png" };
        await server.create("inlays", "unused", inlay);
        // Expire the creation claim before marking the orphan as a sweep candidate.
        vi.advanceTimersByTime(ASSET_LEASE_MS + 1);
        await matureSweep(server, clock);
        const candidates = lifecycle.report().unreferenced.candidates;
        expect(candidates.map(({ key }) => key)).toEqual([key]);
        const db = new DatabaseSync(path.join(server.savePath, "data", "resources.sqlite"), { readOnly: true });
        const storedInlay = () =>
            db.prepare("SELECT data FROM resources WHERE kind = 'inlays' AND id = 'unused'").get();
        expect(lifecycle.report().orphanInlays.records.map(({ id }) => id)).toEqual(["unused"]);
        const writes = history.writeCount();
        const received = deferred();
        const posting: boolean[] = [];
        const observed = observeWorkers(() => posting.push(history.captureFlightActive()));
        const emit = Worker.prototype.emit;
        let deliver: (() => void) | undefined;
        let held = false;
        const replies = vi.spyOn(Worker.prototype, "emit").mockImplementation(function (this: Worker, event, ...args) {
            if (event === "message" && observed.workers.has(this) && !held) {
                held = true;
                deliver = () => {
                    emit.call(this, event, ...args);
                };
                received.resolve();
                return true;
            }
            return emit.call(this, event, ...args);
        });
        const atFence: boolean[] = [];
        const note = history.noteExternalWrite;
        const fence = vi.spyOn(history, "noteExternalWrite").mockImplementation(() => {
            atFence.push(history.captureFlightActive());
            note();
        });
        const running = pass.run();
        try {
            await observed.sent;
            expect(posting).toEqual([true]);
            await received.promise;
            // The real worker has committed, but its reply has not reached the main connection.
            expect(captures(history, "a")).toHaveLength(1);
            expect(history.writeCount()).toBe(writes);
            expect(history.captureFlightActive()).toBe(true);
            expect(await lifecycle.sweep({ dryRun: false, keys: [key], inlays: ["unused"] })).toMatchObject({
                deleted: [],
                removedInlays: [],
                skipped: [{ key, reason: "chat history capture pending" }],
                skippedInlays: [{ id: "unused", reason: "chat history capture pending" }],
            });
            expect(existsSync(file)).toBe(true);
            expect(storedInlay()).toEqual({ data: JSON.stringify(inlay) });
            expect(lifecycle.report().unreferenced.candidates).toEqual(candidates);
            expect(lifecycle.report().orphanInlays.records.map(({ id }) => id)).toContain("unused");
            if (ending === "reply") deliver!();
            else await pass.close();
            expect(await running).toMatchObject({ outcome: "ran", result: { error: null } });
            expect(atFence.length).toBeGreaterThan(0);
            expect(atFence.every(Boolean)).toBe(true);
            expect(history.writeCount()).toBeGreaterThan(writes);
            expect(history.captureFlightActive()).toBe(false);
            expect(await lifecycle.sweep({ dryRun: false, keys: [key], inlays: ["unused"] })).toMatchObject({
                deleted: [key],
                removedInlays: ["unused"],
                skipped: [],
                skippedInlays: [],
            });
            expect(existsSync(file)).toBe(false);
            expect(storedInlay()).toBeUndefined();
        } finally {
            await pass.close();
            await running;
            replies.mockRestore();
            observed.restore();
            fence.mockRestore();
            db.close();
            await server.close();
        }
    }
});

it("starts no worker for held chats, disk shortage, or a store without file paths", async () => {
    const observed = observeWorkers();
    const held = fixture({ useWorker: true, chatHeld: () => true });
    expect(await held.pass.run()).toMatchObject({ result: { captured: 0, skipped: 2 } });
    const short = fixture({
        useWorker: true,
        freeSpace: async () => {
            throw new InsufficientStorageError(1, 0);
        },
    });
    expect(await short.pass.run()).toMatchObject({ result: { captured: 0, shortage: true } });
    const local = fixture({ useWorker: true });
    Object.defineProperty(local.history, "file", { value: undefined });
    const examined = vi.spyOn(local.history, "examine");
    expect(await local.pass.run()).toMatchObject({ result: { captured: 2 } });
    expect(examined).toHaveBeenCalledTimes(2);
    expect(observed.workers.size).toBe(0);
});

it("counts worker page repairs even when the capture content is unchanged", async () => {
    const { history, store, pass } = fixture({ useWorker: true });
    await pass.run();
    const before = captures(history, "a");
    const writes = history.writeCount();
    const db = new DatabaseSync(history.file!);
    try {
        const row = db.prepare("SELECT memory FROM historyCaptures LIMIT 1").get() as { memory: string };
        const removed = db.prepare("DELETE FROM historyPages WHERE hash = ? RETURNING bytes").get(row.memory) as {
            bytes: number;
        };
        db.prepare("UPDATE historyMeta SET value = CAST(value AS INTEGER) - ? WHERE key = 'countedBytes'").run(
            removed.bytes,
        );
    } finally {
        db.close();
    }
    edit(store, "a", "Original");
    expect(await pass.run()).toMatchObject({ result: { captured: 0, error: null } });
    expect(history.writeCount()).toBe(writes + 1);
    expect(captures(history, "a")).toEqual(before);
    expect(await readCapture(history, before[0].id)).toMatchObject({ data: { note: "Original" } });
});

it("keeps the event loop responsive to close with a real worker request in flight", async () => {
    const { store, history, pass } = fixture({ useWorker: true });
    edit(store, "a", "Large content ".repeat(256 * 1024));
    const observed = observeWorkers();
    const cleanup = vi.spyOn(history, "cleanup");
    const running = pass.run();
    await observed.sent;
    // A main-thread turn can run while the worker owns the request; no elapsed-time assertion.
    await yieldImmediate();
    await pass.close();
    expect(await running).toMatchObject({ outcome: "ran", result: { error: null } });
    expect([...observed.workers].every((worker) => worker.threadId === -1)).toBe(true);
    expect(cleanup).not.toHaveBeenCalled();
    expect(await pass.run()).toEqual({ outcome: "closed" });
});

it.each(["maintenance", "import", "shutdown"] as const)(
    "%s drains and terminates the pass worker before touching or closing its stores",
    async (operation) => {
        const barrier = pause();
        const server = await serverWithChats({
            chatHistoryPass: { useWorker: true, yieldTurn: barrier.yieldTurn },
            assetLifecycle: { statfs: async () => diskWithFree(Number.MAX_SAFE_INTEGER) },
        });
        const { chatHistory: history, chatHistoryPass: pass } = server.context;
        let file: Uint8Array | undefined;
        if (operation === "import") {
            expect(history.examine("c", "a", "timed").outcome).toBe("captured");
            const exported = await server.json("/api/chat-history/export", {});
            expect(exported.status).toBe(200);
            file = new Uint8Array(await exported.arrayBuffer());
            expect(
                (
                    await server.json("/api/resources/batch", {
                        chats: [
                            {
                                characterId: "c",
                                chatId: "a",
                                baseRevision: server.createdChats[0].revision,
                                ops: [{ op: "meta", set: { note: "After export" } }],
                            },
                        ],
                    })
                ).status,
            ).toBe(200);
        }
        const observed = observeWorkers();
        const assertEnded = () => expect([...observed.workers].every((worker) => worker.threadId === -1)).toBe(true);
        barrier.arm();
        const running = pass.run();
        let checked = false;
        try {
            await barrier.entered;
            const worker = [...observed.workers][0];
            expect(worker.threadId).not.toBe(-1);
            const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
            let changing: Promise<unknown>;
            if (operation === "maintenance") {
                changing = server.context.snapshots.withMaintenance(async () => {
                    assertEnded();
                    checked = true;
                    expect(await pass.run()).toEqual({ outcome: "maintenance" });
                });
            } else if (operation === "import") {
                if (!file) throw new Error("Expected an exported history file");
                // The first worker capture has committed at this yield and advanced the generation.
                const challenge = await server.request(
                    "/api/chat-history/import",
                    { method: "POST", body: file },
                    null,
                );
                expect(challenge.status).toBe(409);
                const body = (await challenge.json()) as { generation: string };
                expect(body).toEqual({ error: "replaceRequired", captures: 2, generation: expect.any(String) });
                const install = history.install;
                vi.spyOn(history, "install").mockImplementation((...args) => {
                    assertEnded();
                    checked = true;
                    return install(...args);
                });
                changing = server
                    .request(
                        `/api/chat-history/import?replace=1&generation=${body.generation}`,
                        { method: "POST", body: file },
                        null,
                    )
                    .then(async (response) => {
                        const result = await response.json();
                        expect(response.status, JSON.stringify(result)).toBe(200);
                        expect(result).toMatchObject({ captures: 1 });
                    });
            } else {
                const close = history.close;
                vi.spyOn(history, "close").mockImplementation(() => {
                    assertEnded();
                    checked = true;
                    close();
                });
                changing = server.context.dispose();
            }
            await Promise.race([exited, changing]);
            assertEnded();
            barrier.release();
            await changing;
        } finally {
            barrier.release();
            await running;
        }
        expect(checked).toBe(true);
        if (operation === "import") {
            expect(captures(history, "a")).toHaveLength(1);
            expect(await readCapture(history, captures(history, "a")[0].id)).toMatchObject({
                data: { note: "Original" },
            });
        }
        if (operation !== "shutdown") {
            expect(await pass.run()).toMatchObject({ outcome: "ran", result: { error: null } });
            assertEnded();
        }
    },
);
