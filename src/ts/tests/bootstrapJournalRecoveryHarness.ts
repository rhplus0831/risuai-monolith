import { IDBDatabase, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, vi, expect, type Mock } from "vitest";
import type { DraftJournal } from "../storage/draftJournal";
import { createFakeLockManager } from "../storage/tests/fakeLockManager";
import { warmModules } from "../storage/tests/mutationStoresHarness";
import { recoveryBootServer } from "../storage/tests/recoveryBootServer";
import { StoreBackedServer } from "../storage/tests/storeBackedServer";

const originalGlobals = new Map(
    ["indexedDB", "IDBKeyRange", "requestIdleCallback", "location"].map((key) => [
        key,
        Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
);
export const batchPath = (path: string) => path === "/api/resources/batch";
export let server: StoreBackedServer;
export let transport: Awaited<ReturnType<typeof recoveryBootServer>>;
let page: Awaited<ReturnType<typeof newPage>> | undefined;
export let locks: ReturnType<typeof createFakeLockManager>;
let originalSw: PropertyDescriptor | undefined;
const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
const visibilityStops: (() => void)[] = [];
const transactions = new Set<Promise<void>>();
export const otherJournals: DraftJournal[] = [];
export const releases: (() => void)[] = [];

export function latch() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

export async function drain() {
    await vi.advanceTimersByTimeAsync(0);
    while (transactions.size) {
        await Promise.all([...transactions]);
        await vi.advanceTimersByTimeAsync(0);
    }
}

async function newPage() {
    const sync = await import("../storage/resourceSync.svelte");
    const journal = (await import("../storage/draftJournal")).pageDraftJournal();
    const { settings } = await import("../storage/settingsViews.svelte");
    const characters = await import("../storage/characterStore.svelte");
    const chat = await import("../storage/chatStore.svelte");
    const { recoveryDrafts } = await import("../storage/recoveryDrafts.svelte");
    const cache = await import("../storage/bootCache");
    const stores = await import("../stores.svelte");
    const { loadData } = await import("../bootstrap");
    const status = await import("../process/chatStatus.svelte");
    const watch = status.watchChatVisibility;
    vi.spyOn(status, "watchChatVisibility").mockImplementation(() => {
        const stop = watch();
        visibilityStops.push(stop);
        return stop;
    });
    return { sync, journal, settings, characters, chat, recoveryDrafts, cache, stores, loadData };
}

export async function openPage() {
    page = await newPage();
    return page;
}

async function closePage() {
    page?.sync.stopResourceSync();
    await page?.journal.close();
    visibilityStops.splice(0).forEach((stop) => stop());
    for (const [target, name, listener] of listeners.splice(0)) target.removeEventListener(name, listener);
    // Clearing Sinon timers also resets its clock; a page reload does not age durable rows.
    const now = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(now);
    page = undefined;
}

export async function flush() {
    await tick();
    await page!.sync.flushResources();
    await vi.advanceTimersByTimeAsync(500);
    await drain();
}

export const ops = (kind?: string) =>
    server
        .batchBodies()
        .flatMap((body) => body.ops ?? [])
        .filter((op) => !kind || op.kind === kind);

export async function hideUnsent() {
    // A synchronous transport failure leaves the pending batch undispatched, with its before values.
    const keepalive = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        throw new TypeError("Page closed before keepalive dispatch");
    });
    try {
        window.dispatchEvent(new Event("pagehide"));
        await drain();
    } finally {
        keepalive.mockRestore();
    }
    return page!.journal.readOwn();
}

type RecoveryIo = {
    fetch: ((path: string, init?: RequestInit) => Promise<Response>) | null;
    alertError: Mock;
};

export function setupBootstrapJournalRecoveryTests(io: RecoveryIo) {
    beforeAll(() =>
        warmModules(async () => {
            const seed = await StoreBackedServer.create({ lock: true });
            await recoveryBootServer(seed);
            seed.close();
            await import("../bootstrap");
            await import("../process/chatStatus.svelte");
            await import("../storage/journalRecovery");
        }),
    );

    beforeEach(async () => {
        vi.resetModules();
        localStorage.clear();
        sessionStorage.clear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.stubGlobal("requestIdleCallback", undefined);
        locks = createFakeLockManager();
        vi.spyOn(navigator, "locks", "get").mockReturnValue(locks);
        originalSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
        Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: undefined });
        vi.stubGlobal("location", {
            origin: "http://local",
            href: "http://local/",
            pathname: "/",
            search: "",
            hash: "",
            reload: vi.fn(),
        });
        for (const target of [window, document]) {
            const add = target.addEventListener.bind(target);
            vi.spyOn(target, "addEventListener").mockImplementation((name, listener, options) => {
                listeners.push([target, name, listener]);
                add(name, listener, options);
            });
        }
        const transaction = IDBDatabase.prototype.transaction;
        vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (...args) {
            const tx = transaction.apply(this, args);
            const completion = new Promise<void>((resolve) => {
                const done = () => {
                    transactions.delete(completion);
                    resolve();
                };
                tx.addEventListener("complete", done);
                tx.addEventListener("abort", done);
            });
            transactions.add(completion);
            return tx;
        });
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
        server = await StoreBackedServer.create({ lock: true });
        server.set("ui", "main", { ...server.record("ui", "main")!.data, didFirstSetup: true });
        server.set("modules", "main", []);
        server.set("plugins", "main", []);
        server.set("characters", "c", { chaId: "c", name: "Server character", desc: "Server description" });
        server.set("characterOrder", "main", ["c"]);
        transport = await recoveryBootServer(server);
        io.fetch = transport.fetch;
    });

    afterEach(async () => {
        releases.splice(0).forEach((release) => release());
        await closePage();
        await Promise.all(otherJournals.splice(0).map((journal) => journal.close()));
        server?.releaseBatch?.();
        server?.releaseBatchResponse?.();
        await drain();
        vi.clearAllTimers();
        if (originalSw) Object.defineProperty(navigator, "serviceWorker", originalSw);
        else delete (navigator as { serviceWorker?: unknown }).serviceWorker;
        vi.restoreAllMocks();
        vi.clearAllMocks();
        for (const [key, descriptor] of originalGlobals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        vi.useRealTimers();
        server?.close();
    });

    async function boot(current?: Awaited<ReturnType<typeof newPage>>) {
        page = current ?? (await newPage());
        const schedule = vi.spyOn(page.cache, "scheduleBootCacheCommit");
        await page.loadData();
        expect(page.journal.enabled).toBe(true);
        expect(io.alertError).not.toHaveBeenCalled();
        expect(get(page.stores.loadedStore)).toBe(true);
        await drain();
        expect(schedule).toHaveBeenCalledOnce();
        await expect(schedule.mock.results[0].value).resolves.toBeUndefined();
        return page;
    }

    async function reload() {
        const tab = sessionStorage.getItem("risu-journal-tab");
        const durable = await page!.journal.readOwn();
        await closePage();
        expect(locks.held().filter((name) => name.startsWith("risu-journal-owner:"))).toEqual([]);
        vi.resetModules();
        server.requests.length = 0;
        const fresh = await newPage();
        expect(await fresh.journal.start()).toBe(true);
        expect(fresh.journal.tabId).toBe(tab);
        expect(await fresh.journal.readOwn()).toEqual(durable);
        const next = await boot(fresh);
        expect(next.journal.tabId).toBe(tab);
        return next;
    }

    return { boot, reload };
}
