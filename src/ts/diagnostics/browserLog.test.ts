import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The opt-in browser log (`browserLog.ts`): off unless the switch is on; while on, the console's five
// methods are wrapped (the original still runs first) and entries land in IndexedDB, newest
// `MAX_ENTRIES` kept; turning it off restores the console and keeps what is stored. A fresh module, a
// fresh fake IndexedDB, and a fresh switch store per test.

type BrowserLog = typeof import("./browserLog");

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;

let factory: IDBFactory;
let switchStore: Map<string, string>;
let storage: Storage;
let log: BrowserLog;
const originals = new Map<string, unknown>();

function memoryStorage(map: Map<string, string>): Storage {
    return {
        get length() {
            return map.size;
        },
        clear: () => map.clear(),
        getItem: (key) => map.get(key) ?? null,
        key: (index) => [...map.keys()][index] ?? null,
        removeItem: (key) => void map.delete(key),
        setItem: (key, value) => void map.set(key, String(value)),
    };
}

/** The stored rows, read straight from the fake IndexedDB (not through the module). */
function storedRows(): Promise<{ text: string; source: string; level: string }[]> {
    return new Promise((resolve, reject) => {
        const open = factory.open("risu-browser-log", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("entries", { keyPath: "id", autoIncrement: true });
        open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction("entries", "readonly").objectStore("entries").getAll();
            read.onsuccess = () => {
                db.close();
                resolve(read.result);
            };
            read.onerror = () => reject(read.error);
        };
        open.onerror = () => reject(open.error);
    });
}

beforeEach(async () => {
    vi.resetModules();
    factory = new IDBFactory();
    switchStore = new Map();
    storage = memoryStorage(switchStore);
    for (const level of LEVELS) {
        originals.set(level, console[level]);
        // The originals stay quiet; each test checks they were still called.
        console[level] = vi.fn();
    }
    log = await import("./browserLog");
});

afterEach(() => {
    log.setBrowserLogEnabled(false);
    for (const level of LEVELS) {
        console[level] = originals.get(level) as (typeof console)["log"];
    }
    vi.useRealTimers();
});

describe("switch", () => {
    it("records nothing and leaves the console alone while the switch is off", async () => {
        const before = console.log;
        log.startBrowserLog({ factory, storage });
        expect(log.isBrowserLogEnabled()).toBe(false);
        expect(console.log).toBe(before);
        log.recordBrowserLog("toast", "info", ["a toast"]);
        expect(await log.readBrowserLog()).toEqual([]);
    });

    it("starts recording at boot when the stored switch is on, calling the original first", async () => {
        switchStore.set(log.BROWSER_LOG_ENABLED_KEY, "1");
        const order: string[] = [];
        const original = console.warn as ReturnType<typeof vi.fn>;
        original.mockImplementation(() => order.push("original"));
        log.startBrowserLog({ factory, storage });
        expect(log.isBrowserLogEnabled()).toBe(true);
        // Formatting reads the argument, so this read marks when the recorder ran.
        const marker = {};
        Object.defineProperty(marker, "seen", {
            enumerable: true,
            get: () => order.push("recorded"),
        });
        console.warn("careful", 3, marker);
        expect(original).toHaveBeenCalledWith("careful", 3, marker);
        expect(order).toEqual(["original", "recorded"]);
        const entries = await log.readBrowserLog();
        expect(entries).toMatchObject([{ source: "console", level: "warn", text: "careful 3 {seen: 2}" }]);
    });

    it("records every console level and the app's own entries", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        for (const level of LEVELS) {
            console[level](`via ${level}`);
        }
        log.recordBrowserLog("toast", "info", ["Saved"]);
        log.recordBrowserLog("error", "error", ["Request failed"]);
        const entries = await log.readBrowserLog();
        expect(entries.map((entry) => `${entry.source}/${entry.level} ${entry.text}`)).toEqual([
            "console/log via log",
            "console/info via info",
            "console/warn via warn",
            "console/error via error",
            "console/debug via debug",
            "toast/info Saved",
            "error/error Request failed",
        ]);
        // One page load, one session.
        expect(new Set(entries.map((entry) => entry.session)).size).toBe(1);
    });

    it("persists the switch, and turning it off restores the console and keeps the stored entries", async () => {
        const before = console.error;
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        expect(switchStore.get(log.BROWSER_LOG_ENABLED_KEY)).toBe("1");
        expect(console.error).not.toBe(before);
        console.error("kept");
        log.setBrowserLogEnabled(false);
        expect(switchStore.has(log.BROWSER_LOG_ENABLED_KEY)).toBe(false);
        expect(console.error).toBe(before);
        console.error("not recorded");
        log.recordBrowserLog("toast", "info", ["not recorded"]);
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual(["kept"]);
    });

    it("keeps a console wrapper installed after its own when turned off", () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const later = vi.fn();
        console.info = later;
        log.setBrowserLogEnabled(false);
        expect(console.info).toBe(later);
    });

    it("records each line once after another script wrapped the console and the log was turned off and on again", async () => {
        const original = console.log;
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const recorder = console.log;
        console.log = (...args: unknown[]) => recorder(...args);
        for (const round of ["first", "second"]) {
            log.setBrowserLogEnabled(false);
            console.log(`off before the ${round} return`);
            log.setBrowserLogEnabled(true);
            console.log(`on after the ${round} return`);
        }
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual([
            "on after the first return",
            "on after the second return",
        ]);
        expect(original).toHaveBeenCalledTimes(4);
    });
});

describe("store", () => {
    it("writes the waiting entries a second after the first one, without a read", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        console.log("first");
        console.log("second");
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(999);
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(1);
        vi.useRealTimers();
        await vi.waitFor(async () => expect((await storedRows()).map((row) => row.text)).toEqual(["first", "second"]));
    });

    it("writes the waiting entries when the page is left", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        console.log("before leaving");
        window.dispatchEvent(new Event("pagehide"));
        await vi.waitFor(async () => expect((await storedRows()).map((row) => row.text)).toEqual(["before leaving"]));
    });

    it("keeps the newest MAX_ENTRIES entries", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const total = log.MAX_ENTRIES + 7;
        for (let i = 0; i < total; i++) {
            log.recordBrowserLog("console", "log", [`entry ${i}`]);
            if (i % 400 === 399) {
                await log.flushBrowserLog();
            }
        }
        const entries = await log.readBrowserLog();
        expect(entries).toHaveLength(log.MAX_ENTRIES);
        expect(entries[0].text).toBe("entry 7");
        expect(entries.at(-1)!.text).toBe(`entry ${total - 1}`);
        expect(await log.browserLogCount()).toBe(log.MAX_ENTRIES);
    });

    it("clears the stored and the waiting entries", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        console.log("stored");
        await log.flushBrowserLog();
        console.log("waiting");
        await log.clearBrowserLog();
        expect(await log.readBrowserLog()).toEqual([]);
        expect(await log.browserLogCount()).toBe(0);
    });

    it("skips a stored row that is not an entry", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        console.log("good");
        await log.flushBrowserLog();
        await new Promise<void>((resolve, reject) => {
            const open = factory.open("risu-browser-log", 1);
            open.onsuccess = () => {
                const tx = open.result.transaction("entries", "readwrite");
                tx.objectStore("entries").add({ at: "yesterday", text: 5 });
                tx.oncomplete = () => {
                    open.result.close();
                    resolve();
                };
                tx.onerror = () => reject(tx.error);
            };
        });
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual(["good"]);
    });

    it("drops entries without failing a console call, and rejects reads, when IndexedDB is missing", async () => {
        log.startBrowserLog({ factory: undefined, storage });
        vi.stubGlobal("indexedDB", undefined);
        try {
            log.setBrowserLogEnabled(true);
            console.log("lost");
            await expect(log.readBrowserLog()).rejects.toThrow();
            expect(await log.browserLogCount()).toBeNull();
            await expect(log.clearBrowserLog()).rejects.toThrow();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("does not record the console calls the recorder itself causes", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const noisy = {
            get value() {
                console.log("from inside");
                return 1;
            },
        };
        console.log(noisy);
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual(["{value: 1}"]);
    });
});

describe("read order", () => {
    it("returns entries by capture time when a later capture was written first", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const now = vi.spyOn(Date, "now");
        now.mockReturnValue(2000);
        console.log("captured later, written first");
        await log.flushBrowserLog();
        now.mockReturnValue(1000);
        console.log("captured earlier, written last");
        now.mockReturnValue(1000);
        console.log("same time, written after it");
        now.mockRestore();
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual([
            "captured earlier, written last",
            "same time, written after it",
            "captured later, written first",
        ]);
    });
});

describe("formatBrowserLog", () => {
    it("writes one line per entry and indents continuation lines", () => {
        const text = log.formatBrowserLog([
            { at: Date.UTC(2026, 10, 27, 1, 2, 3), session: "s1", source: "toast", level: "info", text: "Saved" },
            { at: Date.UTC(2026, 10, 27, 1, 2, 4), session: "s1", source: "error", level: "error", text: "a\nb" },
        ]);
        expect(text).toBe(
            "Metatron browser log (2 entries)\n\n" +
                "2026-11-27T01:02:03.000Z [s1] toast/info Saved\n" +
                "2026-11-27T01:02:04.000Z [s1] error/error a\n    b\n",
        );
    });
});

describe("formatArgs", () => {
    it("applies format specifiers and drops %c styles", () => {
        expect(log.formatArgs(["%cstyled %s=%d (%f) %%", "color: red", "n", "42.9", "1.5", "tail"])).toBe(
            "styled n=42 (1.5) % tail",
        );
        expect(log.formatArgs(["missing %s"])).toBe("missing %s");
    });

    it("writes an error with its stack", () => {
        const error = new TypeError("bad input");
        error.stack = "TypeError: bad input\n    at here (app.js:1:2)";
        expect(log.formatArgs(["failed:", error])).toBe("failed: TypeError: bad input\n    at here (app.js:1:2)");
        const bare = new Error("no stack");
        bare.stack = undefined;
        expect(log.formatArgs([bare])).toBe("Error: no stack");
    });

    it("writes objects to a bounded depth and breadth, marking cycles", () => {
        const cyclic: Record<string, unknown> = { name: "a" };
        cyclic.self = cyclic;
        expect(log.formatArgs([cyclic])).toBe('{name: "a", self: [Circular]}');
        expect(log.formatArgs([{ a: { b: { c: { d: 1 } } } }])).toBe("{a: {b: {c: [Object]}}}");
        expect(log.formatArgs([Array.from({ length: 25 }, (_, i) => i)])).toBe(
            `[${Array.from({ length: 20 }, (_, i) => i).join(", ")}, … 5 more]`,
        );
        expect(log.formatArgs([new Map([["k", 1]]), new Set([2]), 3n, null, undefined])).toBe(
            'Map(1) {"k" => 1} Set(1) {2} 3n null undefined',
        );
        class Point {
            x = 1;
        }
        expect(log.formatArgs([new Point(), () => {}, document.createElement("div")])).toBe(
            "Point {x: 1} [Function anonymous] <div>",
        );
    });

    it("records binary sizes and samples up to eight items from typed arrays", () => {
        const bytes = new Uint8Array(4 * 1024 * 1024);
        bytes.set([82, 73, 70, 70]);
        expect(log.formatArgs([{ ok: true, data: bytes }])).toBe(
            `{ok: true, data: Uint8Array(4194304) [82, 73, 70, 70, 0, 0, 0, 0, … 4194296 more]}`,
        );
        expect(log.formatArgs([new Float32Array([0.5, 1.5])])).toBe("Float32Array(2) [0.5, 1.5]");
        expect(log.formatArgs([new ArrayBuffer(16), new DataView(new ArrayBuffer(4))])).toBe(
            "ArrayBuffer(16) DataView(4)",
        );
        expect(log.formatArgs([new Blob(["abc"], { type: "text/plain" })])).toBe("Blob(3, text/plain)");
        // The item limit is applied while iterating, not after copying the whole collection.
        const big = new Map(Array.from({ length: 25 }, (_, i) => [i, i] as const));
        expect(log.formatArgs([big])).toMatch(/^Map\(25\) \{0 => 0, .*19 => 19, … 5 more\}$/);
    });

    it("keeps reading after a property that throws", () => {
        const odd = {
            get broken(): never {
                throw new Error("no");
            },
            fine: 1,
        };
        expect(log.formatArgs([odd])).toBe("{broken: [unreadable], fine: 1}");
    });
});

describe("masking and length", () => {
    it("removes URL userinfo and masks query values before storage and download", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        log.recordBrowserLog("error", "error", ["Failed https://demo:example@service.invalid/path?sig=example&mode=1"]);
        const rows = await log.readBrowserLog();
        const expected = "Failed https://service.invalid/path?sig=[redacted]&mode=1";
        expect((await storedRows())[0].text).toBe(expected);
        expect(log.formatBrowserLog(rows)).toContain(expected);
    });

    it("masks bearer tokens, API key shapes, key parameters, and named JSON secrets", () => {
        expect(log.maskSecrets("Authorization: Bearer abc.def-ghi_123")).toBe("Authorization: Bearer [redacted]");
        expect(log.maskSecrets("key sk-ant-api03-abcdefghijklmnop end")).toBe("key [redacted] end");
        expect(log.maskSecrets("AIzaSyA1234567890abcdefghijklmnopqrstu")).toBe("[redacted]");
        expect(log.maskSecrets("GET /v1/models?key=secret123&alt=sse")).toBe("GET /v1/models?key=[redacted]&alt=sse");
        expect(log.maskSecrets("MCP Handshake https://mcp.example/rpc?api-key=k123&x=1")).toBe(
            "MCP Handshake https://mcp.example/rpc?api-key=[redacted]&x=1",
        );
        expect(log.maskSecrets('{"api_key": "abc\\"def", "model": "x"}')).toBe(
            '{"api_key": "[redacted]", "model": "x"}',
        );
        expect(log.maskSecrets("a plain sentence about keys")).toBe("a plain sentence about keys");
    });

    it("masks sign-in, ticket and Google key names in URLs and JSON text", () => {
        for (const name of ["risu-auth", "ticket", "x-goog-api-key"]) {
            expect(log.maskSecrets(`GET /v1?${name}=fake-value&alt=sse`), name).toBe(
                `GET /v1?${name}=[redacted]&alt=sse`,
            );
            expect(log.maskSecrets(`{"${name}": "fake-value", "model": "x"}`), name).toBe(
                `{"${name}": "[redacted]", "model": "x"}`,
            );
        }
    });

    it("masks secret names in plain objects and Maps without changing the caller's Map", () => {
        expect(
            log.formatArgs([{ "Risu-Auth": "fake-1", ticket: "fake-2", "x-goog-api-key": "fake-3", tickets: 2 }]),
        ).toBe("{Risu-Auth: [redacted], ticket: [redacted], x-goog-api-key: [redacted], tickets: 2}");

        const entries: [unknown, unknown][] = [
            ["Authorization", "fake-1"],
            ["api_key", "fake-2"],
            ["x-api-key", "fake-3"],
            ["risu-auth", "fake-4"],
            ["ticket", { value: "fake-5" }],
            ["model", "x"],
            [7, "seven"],
        ];
        const map = new Map(entries);
        expect(log.formatArgs([map])).toBe(
            'Map(7) {"Authorization" => [redacted], "api_key" => [redacted], "x-api-key" => [redacted], ' +
                '"risu-auth" => [redacted], "ticket" => [redacted], "model" => "x", 7 => "seven"}',
        );
        expect([...map]).toEqual(entries);
    });

    it("stores sign-in, ticket and Google key values masked", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        log.recordBrowserLog("error", "error", [
            "Failed https://service.invalid/ws?ticket=fake-1&mode=1",
            '{"x-goog-api-key":"fake-2"}',
            { "risu-auth": "fake-3" },
            new Map([["ticket", "fake-4"]]),
        ]);
        expect((await log.readBrowserLog()).map((entry) => entry.text)).toEqual([
            "Failed https://service.invalid/ws?ticket=[redacted]&mode=1 " +
                '{"x-goog-api-key":"[redacted]"} {risu-auth: [redacted]} Map(1) {"ticket" => [redacted]}',
        ]);
    });

    it("masks before cutting an entry to MAX_TEXT_CHARS", async () => {
        log.startBrowserLog({ factory, storage });
        log.setBrowserLogEnabled(true);
        const long = "x".repeat(log.MAX_TEXT_CHARS - 10) + " Bearer abcdefghijklmnop";
        console.log(long);
        const [entry] = await log.readBrowserLog();
        expect(entry.text.startsWith("x".repeat(log.MAX_TEXT_CHARS - 10) + " Bearer [r")).toBe(true);
        expect(entry.text).not.toContain("abcdefgh");
        expect(entry.text).toMatch(/… \(\+\d+ chars\)$/);
    });
});
