import { IDBFactory } from "fake-indexeddb";
import { setImmediate } from "node:timers";
import { afterEach, beforeEach, vi } from "vitest";

type Cache = Pick<typeof import("../transformResults"), "stopTransformResultsPersistence">;
export type TransformDiskRow = {
    identity: string;
    key: string;
    source: string;
    text: string;
    message: string;
    epoch: string;
    used: number;
};

export const requestValue = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

export const openTransformDisk = () => requestValue(indexedDB.open("risu-transform-results", 2));

/** Share one fake database across the module graphs opened by a test, then stop all their writers. */
export function setupTransformIndexedDB() {
    const pages = new Set<Cache>();
    const pending = new Set<Promise<void>>();
    const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    let nextTransaction: ((tx: IDBTransaction) => void) | undefined;

    function track(target: IDBRequest | IDBTransaction, events: string[]) {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => (finish = resolve));
        pending.add(done);
        const complete = () => {
            pending.delete(done);
            finish();
        };
        for (const event of events) target.addEventListener(event, complete, { once: true });
    }

    // Promise continuations can start more transactions. Yield to fake-indexeddb without advancing app time.
    async function drain() {
        for (let i = 0; i < 100; i++) {
            await Promise.all([...pending]);
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (!pending.size) return;
        }
        throw new Error("IndexedDB did not become idle after 100 transaction barriers");
    }

    async function disk() {
        const db = await openTransformDisk();
        try {
            if (!db.objectStoreNames.contains("entries")) return { rows: [] as TransformDiskRow[], meta: undefined };
            const tx = db.transaction(["entries", "meta"], "readonly");
            const [rows, meta] = await Promise.all([
                requestValue<TransformDiskRow[]>(tx.objectStore("entries").getAll()),
                requestValue(tx.objectStore("meta").get("meta")),
            ]);
            await drain();
            return { rows, meta };
        } finally {
            db.close();
        }
    }

    beforeEach(() => {
        vi.useRealTimers();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(1_700_000_000_000);
        const factory = new IDBFactory();
        const open = factory.open.bind(factory);
        factory.open = (...args) => {
            const request = open(...args);
            track(request, ["success", "error"]);
            request.addEventListener("success", () => {
                // Observe only connections from this factory, including the next simulated page.
                const db = request.result;
                const transaction = db.transaction.bind(db);
                db.transaction = (...args) => {
                    const tx = transaction(...args);
                    track(tx, ["complete", "abort"]);
                    const hook = nextTransaction;
                    nextTransaction = undefined;
                    hook?.(tx);
                    return tx;
                };
            });
            return request;
        };
        Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
    });

    afterEach(async () => {
        try {
            for (const page of pages) page.stopTransformResultsPersistence();
            await drain();
        } finally {
            pages.clear();
            pending.clear();
            nextTransaction = undefined;
            if (original) Object.defineProperty(globalThis, "indexedDB", original);
            else Reflect.deleteProperty(globalThis, "indexedDB");
            vi.useRealTimers();
        }
    });

    return {
        drain,
        disk,
        trackPage: (cache: Cache) => pages.add(cache),
        onNextTransaction: (hook: (tx: IDBTransaction) => void) => {
            nextTransaction = hook;
        },
    };
}
