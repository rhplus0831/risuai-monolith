import { IDBDatabase, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { get } from "svelte/store";
import { expect, vi, type Mock } from "vitest";
import { createFakeLockManager } from "../storage/tests/fakeLockManager";

/** One browser per test. Each reload replaces the page while keeping its clock, storage and locks. */
export function createBootPageEnvironment(alertError: Mock) {
    let current: Awaited<ReturnType<typeof open>> | undefined;
    const listeners: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
    const visibilityStops: (() => void)[] = [];
    const transactions = new Set<Promise<void>>();
    // Each fresh boot graph installs both polyfills. Preserve the globals the case inherited, including
    // the shared setup's safeStructuredClone stub when present.
    const originalGlobals = new Map(
        ["safeStructuredClone", "Buffer"].map(
            (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
        ),
    );
    function setGlobal(key: string, value: unknown) {
        originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, enumerable: true, writable: true, value });
    }

    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    setGlobal("indexedDB", new IDBFactory());
    setGlobal("IDBKeyRange", IDBKeyRange);
    setGlobal("requestIdleCallback", undefined);
    const locks = createFakeLockManager();
    vi.spyOn(navigator, "locks", "get").mockReturnValue(locks);
    const originalSw = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: undefined });
    setGlobal("location", {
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

    async function drain() {
        await vi.advanceTimersByTimeAsync(0);
        while (transactions.size) {
            await Promise.all([...transactions]);
            await vi.advanceTimersByTimeAsync(0);
        }
    }

    async function open() {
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
        const opened = { sync, journal, settings, characters, chat, recoveryDrafts, cache, stores, loadData };
        current = opened;
        return opened;
    }

    async function boot(opened?: Awaited<ReturnType<typeof open>>) {
        const page = opened ?? (await open());
        const schedule = vi.spyOn(page.cache, "scheduleBootCacheCommit");
        await page.loadData();
        expect(page.journal.enabled).toBe(true);
        expect(alertError).not.toHaveBeenCalled();
        expect(get(page.stores.loadedStore)).toBe(true);
        await drain();
        expect(schedule).toHaveBeenCalledOnce();
        await expect(schedule.mock.results[0].value).resolves.toBeUndefined();
        return page;
    }

    async function close() {
        current?.sync.stopResourceSync();
        await current?.journal.close();
        visibilityStops.splice(0).forEach((stop) => stop());
        for (const [target, name, listener] of listeners.splice(0)) target.removeEventListener(name, listener);
        // Keep the browser clock across a reload because clearing Sinon timers resets it.
        const now = Date.now();
        vi.clearAllTimers();
        vi.setSystemTime(now);
        current = undefined;
    }

    /** The caller releases its outstanding requests and closes any other journals before this drain. */
    async function restore() {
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
    }

    return {
        open,
        boot,
        close,
        drain,
        restore,
        locks,
        get page() {
            return current!;
        },
    };
}
