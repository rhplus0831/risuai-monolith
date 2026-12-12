import { IDBDatabase, IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { setImmediate } from "node:timers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    clearTransformResults,
    confirmTransformResult,
    getTransformResult,
    replaceTransformResult,
} from "../transformResults";

beforeEach(clearTransformResults);

describe("confirmed transform result bounds", () => {
    it("retains empty results and evicts the least recently used entry at the entry bound", () => {
        // The tab admits at most 2,048 entries, even when every result is empty.
        for (let i = 0; i < 2_048; i++) {
            replaceTransformResult(`target-${i}`, undefined, "message", { key: `key-${i}`, source: "", text: "" });
        }
        expect(getTransformResult("target-0", "")).toMatchObject({ text: "", key: "key-0" });
        replaceTransformResult("newest", undefined, "message", { key: "new", source: "", text: "" });
        expect(getTransformResult("target-1", "")).toBeUndefined();
        expect(getTransformResult("target-0", "")).toMatchObject({ text: "" });
        expect(getTransformResult("newest", "")).toMatchObject({ text: "" });
    });

    it("promotes a confirmed hit again in memory only for the matching version", () => {
        const result = { source: "raw", text: "x".repeat(1_500_000), key: "key" };
        replaceTransformResult("confirmed", undefined, "message", result, true);
        const version = getTransformResult("confirmed", "raw")!.version;
        replaceTransformResult("other", undefined, "message", result, true);
        confirmTransformResult("confirmed", version);
        confirmTransformResult("other", version);
        // Only two of these three entries fit.
        replaceTransformResult("new", undefined, "message", result, true);
        expect(getTransformResult("other", "raw")?.version).toBeUndefined();
        expect(getTransformResult("confirmed", "raw")?.version).toBe(version);
    });

    it("bounds repeated source edits by bytes including retained sources and identities", () => {
        // Each edit retains over half a MiB of UTF-16 strings, despite producing empty text.
        // Sixteen such edits exceed the tab's 8 MiB allowance; this is well below its entry cap.
        const edits = Array.from({ length: 16 }, (_, i) => ({
            identity: `${i.toString().padStart(2, "0")}:${"context".repeat(10_000)}`,
            source: `${i.toString().padStart(2, "0")}:${"source".repeat(33_000)}`,
        }));
        for (const { identity, source } of edits) {
            replaceTransformResult(identity, undefined, "same-message", { key: "key", source, text: "" });
        }
        expect(getTransformResult(edits[0].identity, edits[0].source)).toBeUndefined();
        for (const { identity, source } of edits.slice(1)) {
            expect(getTransformResult(identity, source)).toMatchObject({ source, text: "" });
        }
    });
});

// IndexedDB is opt-in for this describe; the original memory tests run without it.
describe("persisted confirmed transform results", () => {
    type Cache = typeof import("../transformResults");
    type Row = {
        identity: string;
        key: string;
        source: string;
        text: string;
        message: string;
        epoch: string;
        used: number;
    };
    let pages: Cache[];
    let factory: IDBFactory;
    let pending: Set<Promise<void>>;
    let transact: typeof IDBDatabase.prototype.transaction;
    const originalIndexedDB = globalThis.indexedDB;

    // Observe completion events, including transactions started by promise continuations.
    // setImmediate yields a turn to fake-indexeddb, without advancing a real deadline.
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
    async function drain() {
        for (let i = 0; i < 100; i++) {
            await Promise.all([...pending]);
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (!pending.size) return;
        }
        throw new Error("IndexedDB did not become idle after 100 transaction barriers");
    }
    const value = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    async function disk() {
        const db = await value(factory.open("risu-transform-results", 2));
        try {
            if (!db.objectStoreNames.contains("entries")) return { rows: [] as Row[], meta: undefined };
            const tx = db.transaction(["entries", "meta"], "readonly");
            const [rows, meta] = await Promise.all([
                value<Row[]>(tx.objectStore("entries").getAll()),
                value(tx.objectStore("meta").get("meta")),
            ]);
            await drain();
            return { rows, meta };
        } finally {
            db.close();
        }
    }
    async function page(epoch = "E") {
        vi.resetModules();
        const cache = await import("../transformResults");
        pages.push(cache);
        cache.setTransformResultsEpoch(epoch);
        return cache;
    }
    function put(cache: Cache, identity: string, text = "confirmed", message = "message") {
        cache.replaceTransformResult(
            identity,
            undefined,
            message,
            { key: `key:${identity}`, source: "raw", text },
            true,
        );
    }
    async function changeFormat() {
        const db = await value(factory.open("risu-transform-results", 2));
        const tx = db.transaction("meta", "readwrite");
        const store = tx.objectStore("meta");
        const meta = await value(store.get("meta"));
        store.put({ ...meta, format: 999 }, "meta");
        await drain();
        db.close();
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(1_700_000_000_000);
        pages = [];
        pending = new Set();
        factory = new IDBFactory();
        vi.stubGlobal("indexedDB", factory);
        const open = factory.open.bind(factory);
        vi.spyOn(factory, "open").mockImplementation((...args) => {
            const request = open(...args);
            track(request, ["success", "error"]);
            return request;
        });
        transact = IDBDatabase.prototype.transaction;
        vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (...args) {
            const tx = transact.apply(this, args);
            track(tx, ["complete", "abort"]);
            return tx;
        });
    });
    afterEach(async () => {
        for (const cache of pages) cache.stopTransformResultsPersistence();
        await drain();
        vi.restoreAllMocks();
        vi.stubGlobal("indexedDB", originalIndexedDB);
        vi.useRealTimers();
    });

    it.each(["epoch", "format"] as const)(
        "keeps same-epoch rows on reload, keeps another epoch's rows apart, and clears a different %s",
        async (replacement) => {
            const first = await page();
            put(first, "row");
            await drain();
            expect((await disk()).rows).toMatchObject([{ identity: "row", text: "confirmed", epoch: "E" }]);
            first.stopTransformResultsPersistence();
            const reloaded = await page();
            await drain();
            expect(reloaded.getTransformResult("row", "raw")).toMatchObject({ key: "key:row", text: "confirmed" });
            await drain();
            reloaded.stopTransformResultsPersistence();
            if (replacement === "format") await changeFormat();
            const replaced = await page(replacement === "epoch" ? "F" : "E");
            await drain();
            expect(replaced.getTransformResult("row", "raw")).toBeUndefined();
            expect((await disk()).rows).toEqual(
                replacement === "epoch" ? [expect.objectContaining({ identity: "row", epoch: "E" })] : [],
            );
            put(replaced, "new", "new epoch/format");
            await drain();
            const rows = (await disk()).rows;
            expect(rows).toEqual(
                expect.arrayContaining([expect.objectContaining({ identity: "new", text: "new epoch/format" })]),
            );
            expect(rows).toHaveLength(replacement === "epoch" ? 2 : 1);
        },
    );

    it.each(["epoch", "format"] as const)(
        "keeps every stale tab write and deletion away from the rows of a newer %s",
        async (replacement) => {
            const writer = await page();
            put(writer, "shared");
            await drain();
            const dropper = await page();
            await drain();
            const clearer = await page();
            await drain();
            if (replacement === "epoch") {
                const newer = await page("F");
                put(newer, "shared", "newer tab");
                await drain();
            } else await changeFormat();
            const before = await disk();
            writer.replaceTransformResult(
                "shared",
                writer.transformResultVersion("shared"),
                "message",
                { key: "stale", source: "raw", text: "stale tab" },
                true,
            );
            dropper.dropMessageTransformResults("message");
            clearer.clearTransformResults();
            await drain();
            if (replacement === "format") expect(await disk()).toEqual(before);
            else {
                // Tabs of the older epoch work only inside their own namespace.
                const newer = (rows: Row[]) => rows.filter((row) => row.epoch === "F");
                expect(newer((await disk()).rows)).toEqual(newer(before.rows));
                expect(newer(before.rows)).toMatchObject([{ identity: "shared", text: "newer tab" }]);
            }
        },
    );

    it("starting a delayed old-epoch tab preserves newer rows and the newer tab keeps persisting", async () => {
        const newer = await page("after-restore");
        put(newer, "shared", "newer answer");
        await drain();
        const delayed = await page("before-restore");
        await drain();
        expect(delayed.getTransformResult("shared", "raw")).toBeUndefined();
        expect((await disk()).rows).toMatchObject([
            { identity: "shared", text: "newer answer", epoch: "after-restore" },
        ]);
        put(delayed, "shared", "older answer");
        put(newer, "later", "newer tab still writes");
        await drain();
        expect((await disk()).rows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ identity: "shared", text: "newer answer", epoch: "after-restore" }),
                expect.objectContaining({ identity: "shared", text: "older answer", epoch: "before-restore" }),
                expect.objectContaining({ identity: "later", text: "newer tab still writes", epoch: "after-restore" }),
            ]),
        );
        const reloaded = await page("after-restore");
        await drain();
        expect(reloaded.getTransformResult("shared", "raw")).toMatchObject({ text: "newer answer" });
        expect(reloaded.getTransformResult("later", "raw")).toMatchObject({ text: "newer tab still writes" });
    });

    it("a fifth epoch evicts the least recently used epoch, whose tab can miss and persist again", async () => {
        const tabs: Cache[] = [];
        for (const epoch of ["A", "B", "C", "D"]) {
            vi.setSystemTime(Date.now() + 1);
            const tab = await page(epoch);
            tabs.push(tab);
            put(tab, "shared", `answer ${epoch}`);
            await drain();
        }
        vi.setSystemTime(Date.now() + 1);
        expect(tabs[0].getTransformResult("shared", "raw")).toMatchObject({ text: "answer A" });
        await drain();
        vi.setSystemTime(Date.now() + 1);
        const fifth = await page("E");
        put(fifth, "shared", "answer E");
        await drain();
        expect((await disk()).rows.map((row) => row.epoch).sort()).toEqual(["A", "C", "D", "E"]);

        // Re-render after eviction is a harmless disk miss; it must not disable this tab's writes.
        tabs[1].dropMessageTransformResults("message");
        await drain();
        expect(tabs[1].getTransformResult("shared", "raw")).toBeUndefined();
        vi.setSystemTime(Date.now() + 1);
        put(tabs[1], "shared", "fresh B answer");
        await drain();
        expect((await disk()).rows.map((row) => row.epoch).sort()).toEqual(["A", "B", "D", "E"]);
        const reloaded = await page("B");
        await drain();
        expect(reloaded.getTransformResult("shared", "raw")).toMatchObject({ text: "fresh B answer" });
    });

    it("a miss during hydration stays a miss until its fresh answer, which survives another reload", async () => {
        const first = await page();
        put(first, "row", "old disk text");
        await drain();
        first.stopTransformResultsPersistence();
        const reloaded = await page();
        // No await: hydration cannot yet have read the row. The caller captures an absent version.
        expect(reloaded.getTransformResult("row", "raw")).toBeUndefined();
        const version = reloaded.transformResultVersion("row");
        await drain();
        expect(reloaded.getTransformResult("row", "raw")).toBeUndefined();
        reloaded.replaceTransformResult(
            "row",
            version,
            "message",
            { key: "fresh-key", source: "raw", text: "fresh answer" },
            true,
        );
        expect(reloaded.getTransformResult("row", "raw")).toMatchObject({ key: "fresh-key", text: "fresh answer" });
        await drain();
        reloaded.stopTransformResultsPersistence();
        const next = await page();
        await drain();
        expect(next.getTransformResult("row", "raw")).toMatchObject({ key: "fresh-key", text: "fresh answer" });
    });

    it("refreshes the mirror once for an exact hit followed by a later confirmation", async () => {
        const cache = await page();
        put(cache, "row");
        await drain();
        const reads = vi.spyOn(IDBObjectStore.prototype, "get");
        const writes = vi.spyOn(IDBObjectStore.prototype, "put");
        const entry = cache.getTransformResult("row", "raw")!;
        await drain(); // The lookup has committed before the answer arrives.
        cache.confirmTransformResult("row", entry.version);
        await drain();
        expect([
            reads.mock.calls.filter(([key]) => Array.isArray(key) && key[0] === "E" && key[1] === "row").length,
            writes.mock.calls.filter(([row]) => row.identity === "row").length,
        ]).toEqual([1, 1]);
    });

    it("enforces 2,048 rows across epochs and refreshes LRU on hits and same confirmations", async () => {
        const a = await page();
        await drain();
        const b = await page("F");
        await drain();
        for (let i = 0; i < 1_024; i++) put(a, `a${i}`);
        const confirmedVersion = a.transformResultVersion("a1")!;
        vi.setSystemTime(Date.now() + 1);
        for (let i = 0; i < 1_024; i++) put(b, `b${i}`);
        await drain();
        expect((await disk()).rows).toHaveLength(2_048);
        vi.setSystemTime(Date.now() + 1);
        expect(a.getTransformResult("a0", "raw")).toBeDefined();
        a.confirmTransformResult("a1", confirmedVersion);
        await drain();
        vi.setSystemTime(Date.now() + 1);
        put(b, "overflow-1");
        put(b, "overflow-2");
        await drain();
        const { rows, meta } = await disk();
        expect(rows).toHaveLength(2_048);
        expect(meta.count).toBe(2_048);
        const identities = rows.map((row) => row.identity);
        expect(identities).toEqual(expect.arrayContaining(["a0", "a1", "overflow-1", "overflow-2"]));
        expect(identities).not.toContain("a2");
        expect(identities).not.toContain("a3");
        // The evicted row misses on reload; touching its still-open tab's memory copy is harmless.
        const reloaded = await page();
        await drain();
        expect(reloaded.getTransformResult("a2", "raw")).toBeUndefined();
        expect(a.getTransformResult("a2", "raw")).toBeDefined();
        await drain();
        put(a, "after-eviction", "fresh answer");
        await drain();
        expect((await disk()).rows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ identity: "after-eviction", text: "fresh answer", epoch: "E" }),
            ]),
        );
    });

    it("enforces the 8 MiB estimate across epochs by evicting the oldest row", async () => {
        const a = await page();
        await drain();
        const b = await page("F");
        await drain();
        // Ten ~800 KiB rows fit; eleven do not. Neither tab alone reaches the memory budget.
        const text = "x".repeat(400_000);
        for (let i = 0; i < 5; i++) put(a, `a${i}`, text);
        vi.setSystemTime(Date.now() + 1);
        for (let i = 0; i < 5; i++) put(b, `b${i}`, text);
        await drain();
        expect((await disk()).rows).toHaveLength(10);
        put(b, "overflow", text);
        await drain();
        const { rows, meta } = await disk();
        const estimate = rows.reduce(
            (total, row) =>
                total +
                64 +
                2 * (row.identity.length + row.key.length + row.source.length + row.text.length + row.message.length),
            0,
        );
        expect(estimate).toBeLessThanOrEqual(8 * 1024 * 1024);
        expect(meta.bytes).toBe(estimate);
        expect(rows.map((row) => row.identity).sort()).toEqual([
            "a1",
            "a2",
            "a3",
            "a4",
            "b0",
            "b1",
            "b2",
            "b3",
            "b4",
            "overflow",
        ]);
    });

    it.each(["open failure", "open timeout", "transaction abort"] as const)(
        "keeps confirmed text in memory after IndexedDB %s",
        async (failure) => {
            if (failure === "open failure")
                vi.spyOn(factory, "open").mockImplementation(() => {
                    throw new Error("open refused");
                });
            if (failure === "open timeout") vi.spyOn(factory, "open").mockReturnValue({} as IDBOpenDBRequest);
            const cache = await page();
            if (failure === "open timeout") await vi.advanceTimersByTimeAsync(3_000);
            else await drain();
            if (failure === "transaction abort") {
                vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(function (...args) {
                    // Abort the actual write transaction before any put can commit.
                    const tx = transact.apply(this, args);
                    track(tx, ["complete", "abort"]);
                    tx.abort();
                    return tx;
                });
            }
            put(cache, "row", "memory text");
            await drain();
            expect(cache.getTransformResult("row", "raw")).toMatchObject({ text: "memory text" });
            put(cache, "later", "also memory");
            await drain();
            expect(cache.getTransformResult("later", "raw")).toMatchObject({ text: "also memory" });
            // Restore the observer so disk inspection cannot itself be the simulated failure.
            vi.mocked(factory.open).mockRestore();
            expect((await disk()).rows).toEqual([]);
        },
    );
});
