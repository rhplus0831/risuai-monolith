import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The opt-in traffic meter (`trafficMeter.ts`): off unless the switch is on; while on, downloads come from
// Resource Timing entries (the page's and the service worker's), uploads from each dispatched fetch's
// body, and socket frames from their callers, all as counts by route template or frame kind; the counts
// are added to the day's rows in IndexedDB. A fresh module, a fresh fake IndexedDB, and a fresh switch
// store per test.

type Meter = typeof import("./trafficMeter");
type Counts = { down: number; up: number; requests: number; cached: number };

const ORIGIN = "http://localhost:3000";

let factory: IDBFactory;
let switchStore: Map<string, string>;
let storage: Storage;
let meter: Meter;
/** The observers the module created, with what they observe. */
let observers: {
    callback: (list: { getEntries: () => unknown[] }) => void;
    observed: unknown[];
    pending: Record<string, unknown>[];
    disconnected: boolean;
}[];
let serviceWorker: (EventTarget & { controller: object | null }) | undefined;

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

beforeEach(async () => {
    vi.resetModules();
    factory = new IDBFactory();
    switchStore = new Map();
    storage = memoryStorage(switchStore);
    observers = [];
    vi.stubGlobal(
        "PerformanceObserver",
        class {
            private readonly record: (typeof observers)[number];
            constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
                this.record = { callback, observed: [], pending: [], disconnected: false };
                observers.push(this.record);
            }
            observe(options: unknown) {
                this.record.observed.push(options);
            }
            takeRecords() {
                return this.record.pending.splice(0);
            }
            disconnect() {
                this.record.pending.length = 0;
                this.record.disconnected = true;
            }
        },
    );
    serviceWorker = Object.assign(new EventTarget(), { controller: null });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, get: () => serviceWorker });
    meter = await import("./trafficMeter");
});

afterEach(() => {
    meter.setTrafficMeterEnabled(false);
    Reflect.deleteProperty(navigator, "serviceWorker");
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

/** Starts the module with the switch on, as a page load with the stored switch does. */
function startOn(target: Meter = meter) {
    switchStore.set(target.TRAFFIC_METER_ENABLED_KEY, "1");
    target.startTrafficMeter({ factory, storage });
}
/** Delivers Resource Timing entries to the page's observer. */
function entries(...list: Record<string, unknown>[]) {
    observers.at(-1)!.callback({ getEntries: () => list });
}
/** Delivers the worker's message. */
function workerMessage(data: unknown) {
    serviceWorker!.dispatchEvent(Object.assign(new Event("message"), { data }));
}
/** The stored rows as `key → counts`, for one day (today by default). */
async function stored(day = meter.trafficDay()): Promise<Record<string, Counts>> {
    const rows = await meter.readTraffic();
    return Object.fromEntries(
        rows.filter((row) => row.day === day).map(({ key, day: _day, ...counts }) => [key, counts]),
    );
}
const counts = (partial: Partial<Counts>): Counts => ({ down: 0, up: 0, requests: 0, cached: 0, ...partial });

describe("switch", () => {
    it("counts nothing and observes nothing while the switch is off", async () => {
        meter.startTrafficMeter({ factory, storage });
        expect(meter.isTrafficMeterEnabled()).toBe(false);
        expect(observers).toEqual([]);
        meter.meterFetch("/api/write", { method: "POST", body: "bytes" }, 0);
        meter.meterSocketFrame("feed", "down", "ping", "{}");
        meter.meterFeedFrame({ type: "hello" }, "{}");
        meter.noteBatchSplit("{}", 1);
        workerMessage({ type: meter.TRAFFIC_MESSAGE, entries: [{ name: `${ORIGIN}/api/asset/aa`, transferSize: 9 }] });
        expect(await meter.readTraffic()).toEqual([]);
    });

    it("syncs the worker at boot, on switch changes, on replacement and after a silent restart", () => {
        const first = { postMessage: vi.fn() };
        serviceWorker!.controller = first;
        meter.startTrafficMeter({ factory, storage });
        const off = { type: "risu-traffic-meter", enabled: false };
        const on = { type: "risu-traffic-meter", enabled: true };
        expect(first.postMessage).toHaveBeenCalledWith(off);
        meter.setTrafficMeterEnabled(true);
        expect(first.postMessage).toHaveBeenLastCalledWith(on);

        const next = { postMessage: vi.fn() };
        serviceWorker!.controller = next;
        serviceWorker!.dispatchEvent(new Event("controllerchange"));
        expect(next.postMessage).toHaveBeenCalledWith(on);
        switchStore.clear();
        window.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
        expect(next.postMessage).toHaveBeenLastCalledWith(off);

        // A restarted worker defaults to reporting until it hears from a page.
        next.postMessage.mockClear();
        workerMessage({ type: meter.TRAFFIC_MESSAGE, entries: [{ name: `${ORIGIN}/api/asset/aa`, transferSize: 1 }] });
        expect(next.postMessage).toHaveBeenCalledWith(off);
    });

    it("at boot with the stored switch on, also counts what the page loaded before it ran", () => {
        startOn();
        expect(meter.isTrafficMeterEnabled()).toBe(true);
        expect(observers).toHaveLength(1);
        expect(observers[0].observed).toEqual([
            { type: "resource", buffered: true },
            { type: "navigation", buffered: true },
        ]);
    });

    it("turned on later, counts from then on; turned off, stops observing and writes what it counted", async () => {
        meter.startTrafficMeter({ factory, storage });
        meter.setTrafficMeterEnabled(true);
        expect(switchStore.get(meter.TRAFFIC_METER_ENABLED_KEY)).toBe("1");
        expect(observers[0].observed).toEqual([{ type: "resource", buffered: false }]);
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        meter.setTrafficMeterEnabled(false);
        expect(switchStore.has(meter.TRAFFIC_METER_ENABLED_KEY)).toBe(false);
        expect(observers[0].disconnected).toBe(true);
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        expect(await stored()).toEqual({ "feed|ping|": counts({ down: 12, requests: 1 }) });
    });

    it("follows the switch another tab sets", () => {
        meter.startTrafficMeter({ factory, storage });
        switchStore.set(meter.TRAFFIC_METER_ENABLED_KEY, "1");
        window.dispatchEvent(Object.assign(new Event("storage"), { key: meter.TRAFFIC_METER_ENABLED_KEY }));
        expect(meter.isTrafficMeterEnabled()).toBe(true);
        window.dispatchEvent(Object.assign(new Event("storage"), { key: "another-key" }));
        expect(meter.isTrafficMeterEnabled()).toBe(true);
        switchStore.clear();
        window.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
        expect(meter.isTrafficMeterEnabled()).toBe(false);
    });
});

describe("downloads", () => {
    it("counts a same-origin entry's transfer size under its route template, never its path", async () => {
        startOn();
        entries(
            { name: `${ORIGIN}/api/resources/boot`, transferSize: 5300, decodedBodySize: 40_000 },
            { name: `${ORIGIN}/api/resources/characters/alice?secret=1`, transferSize: 700 },
            { name: `${ORIGIN}/api/resources/characters/bob`, transferSize: 300 },
            { name: `${ORIGIN}/assets/index-abc123.js`, transferSize: 90_000 },
            { name: `${ORIGIN}/manifest.json`, transferSize: 800 },
            { name: `${ORIGIN}/`, transferSize: 1200 },
            { name: `${ORIGIN}/api/unknown/alice`, transferSize: 10 },
        );
        expect(await stored()).toEqual({
            "http|/api/resources/boot|": counts({ down: 5300, requests: 1 }),
            "http|/api/resources/:kind/:id|": counts({ down: 1000, requests: 2 }),
            "http|/assets/*|": counts({ down: 90_000, requests: 1 }),
            "http|/*|": counts({ down: 800, requests: 1 }),
            "http|/|": counts({ down: 1200, requests: 1 }),
            "http|?|": counts({ down: 10, requests: 1 }),
        });
    });

    it("tells a thumbnail from the original, and a cache hit from a transfer", async () => {
        startOn();
        entries(
            { name: `${ORIGIN}/api/asset/6162?w=256`, transferSize: 4000, decodedBodySize: 3700 },
            { name: `${ORIGIN}/api/asset/6162?w=256`, transferSize: 0, decodedBodySize: 3700 },
            { name: `${ORIGIN}/api/asset/6162`, transferSize: 80_000, decodedBodySize: 79_700 },
            // Neither a transfer nor a body: a failed or blocked load.
            { name: `${ORIGIN}/api/asset/6163`, transferSize: 0, decodedBodySize: 0 },
        );
        expect(await stored()).toEqual({
            "http|/api/asset/*|thumb": counts({ down: 4000, requests: 1, cached: 1 }),
            "http|/api/asset/*|original": counts({ down: 80_000, requests: 1 }),
        });
    });

    it("leaves a load the controlling worker answers to the worker's own entries", async () => {
        startOn();
        serviceWorker!.controller = {};
        // The page's entries for worker-answered loads: no transfer size, in Chromium still a body size.
        entries(
            { name: `${ORIGIN}/api/asset/6162`, transferSize: 0, decodedBodySize: 79_700 },
            { name: `${ORIGIN}/sw/img/6162`, transferSize: 0, decodedBodySize: 500 },
            // Not answered by the worker: a cache hit of the page's own.
            { name: `${ORIGIN}/assets/index-abc123.js`, transferSize: 0, decodedBodySize: 300_000 },
        );
        workerMessage({
            type: meter.TRAFFIC_MESSAGE,
            entries: [
                { name: `${ORIGIN}/api/asset/6162`, transferSize: 80_000, decodedBodySize: 79_700 },
                { name: `${ORIGIN}/api/asset/6162`, transferSize: 0, decodedBodySize: 79_700 },
                { name: `${ORIGIN}/api/read`, transferSize: 900, decodedBodySize: 600 },
                null,
                { name: 7, transferSize: 5 },
                { name: `${ORIGIN}/api/asset/6164`, transferSize: "12" },
            ],
        });
        expect(await stored()).toEqual({
            "http|/assets/*|": counts({ cached: 1 }),
            "http|/api/asset/*|original": counts({ down: 80_000, requests: 1, cached: 1 }),
            "http|/api/read|": counts({ down: 900, requests: 1 }),
        });
    });

    it("counts the page's own asset cache hits when no worker controls it", async () => {
        startOn();
        entries({ name: `${ORIGIN}/api/asset/6162`, transferSize: 0, decodedBodySize: 79_700 });
        expect(await stored()).toEqual({ "http|/api/asset/*|original": counts({ cached: 1 }) });
    });

    it("counts page fetch and XHR asset cache hits under a controlling worker", async () => {
        serviceWorker!.controller = {};
        startOn();
        entries(
            { name: `${ORIGIN}/api/asset/6162`, initiatorType: "fetch", transferSize: 0, decodedBodySize: 500 },
            {
                name: `${ORIGIN}/api/asset/6162?w=256`,
                initiatorType: "xmlhttprequest",
                transferSize: 0,
                decodedBodySize: 200,
            },
            { name: `${ORIGIN}/api/asset/6163`, initiatorType: "img", transferSize: 0, decodedBodySize: 100 },
            { name: `${ORIGIN}/api/asset/6163?w=256`, transferSize: 0, decodedBodySize: 50 },
            { name: `${ORIGIN}/sw/check/6162`, initiatorType: "fetch", transferSize: 0, decodedBodySize: 20 },
            { name: `${ORIGIN}/sw/init`, initiatorType: "xmlhttprequest", transferSize: 0, decodedBodySize: 30 },
        );
        expect(await stored()).toEqual({
            "http|/api/asset/*|original": counts({ cached: 1 }),
            "http|/api/asset/*|thumb": counts({ cached: 1 }),
        });
    });

    it("ignores a message that is not the worker's traffic report", async () => {
        startOn();
        workerMessage({ type: "risu-open-route", entries: [{ name: `${ORIGIN}/api/read`, transferSize: 900 }] });
        workerMessage({ type: meter.TRAFFIC_MESSAGE, entries: "none" });
        workerMessage(null);
        expect(await meter.readTraffic()).toEqual([]);
    });

    it("counts a cross-origin entry only when its size is exposed, as one external row", async () => {
        startOn();
        entries(
            { name: "https://hub.example/api/cards?id=alice", transferSize: 0, decodedBodySize: 0 },
            { name: "https://cdn.example/font.woff2", transferSize: 20_000, decodedBodySize: 19_700 },
        );
        expect(await stored()).toEqual({ "http|external|": counts({ down: 20_000 }) });
    });
});

describe("uploads", () => {
    it("counts a request body by its bytes, whatever its kind, under the route template", async () => {
        startOn();
        meter.meterFetch("/api/write", { method: "POST", body: "한글 text" }, 0);
        meter.meterFetch(new URL("/api/write", ORIGIN), { method: "POST", body: new Blob([new Uint8Array(100)]) }, 0);
        meter.meterFetch("/api/assets/write", { method: "POST", body: new ArrayBuffer(64) }, 0);
        meter.meterFetch("/api/assets/write", { method: "POST", body: new Uint8Array(36).subarray(0, 16) }, 0);
        meter.meterFetch("/api/login", { method: "POST", body: new URLSearchParams({ a: "b" }) }, 0);
        // No countable body: nothing is recorded for the upload side.
        meter.meterFetch("/api/list", undefined, 0);
        meter.meterFetch("/api/import/charx", { method: "POST", body: new FormData() }, 0);
        meter.meterFetch(new Request(`${ORIGIN}/api/remove`, { method: "POST", body: "in the request" }), undefined, 0);
        expect(await stored()).toEqual({
            // 6 bytes of Hangul, 5 of ASCII.
            "http|/api/write|": counts({ up: 11 + 100 }),
            "http|/api/assets/write|": counts({ up: 64 + 16 }),
            "http|/api/login|": counts({ up: 3 }),
        });
    });

    it("counts a cross-origin fetch as one external request with its body", async () => {
        startOn();
        meter.meterFetch("https://api.example/v1/chat?key=secret", { method: "POST", body: "12345" }, 0);
        meter.meterFetch("https://hub.example/cards", undefined, 0);
        expect(await stored()).toEqual({ "http|external|": counts({ up: 5, requests: 2 }) });
    });

    it("omits uploads to the worker's register, check, and init routes", async () => {
        serviceWorker!.controller = {};
        startOn();
        const post = { method: "POST", body: "payload" };
        for (const route of ["/sw/register/6162", "/sw/check/6162", "/sw/init", "/api/write"]) {
            meter.meterFetch(route, post, 0);
        }
        expect(await stored()).toEqual({ "http|/api/write|": counts({ up: 7 }) });
    });

    it("splits a batch body where its sender noted the record operations end", async () => {
        startOn();
        const records = '{"ops":[{"kind":"characters","id":"a","data":{"name":"가"}}]';
        const body = `${records},"chats":[{"characterId":"a","ops":[]}],"chatOrders":[]}`;
        meter.noteBatchSplit(body, records.length);
        meter.meterFetch("/api/resources/batch", { method: "POST", body }, 0);
        const total = new TextEncoder().encode(body).length;
        const recordBytes = new TextEncoder().encode(records).length;
        expect(await stored()).toEqual({
            "http|/api/resources/batch|records": counts({ up: recordBytes }),
            "http|/api/resources/batch|chats": counts({ up: total - recordBytes }),
        });
    });

    it("counts a batch with one empty half whole under the other, and an unnoted one with records undivided", async () => {
        startOn();
        const chatOnly = '{"ops":[],"chats":[{"characterId":"a","ops":[]}],"chatOrders":[]}';
        const recordOnly = '{"ops":[{"kind":"ui","id":"main"}],"chats":[],"chatOrders":[]}';
        const unnoted = '{"ops":[{"kind":"characters","id":"a"}],"chats":[],"chatOrders":[]}';
        // An unload write is not noted: its body has no record operations.
        meter.meterFetch("/api/resources/batch", { method: "POST", body: chatOnly, keepalive: true }, 0);
        meter.noteBatchSplit(recordOnly, recordOnly.indexOf(',"chats"'));
        meter.meterFetch("/api/resources/batch", { method: "POST", body: recordOnly }, 0);
        meter.meterFetch("/api/resources/batch", { method: "POST", body: unnoted }, 0);
        expect(await stored()).toEqual({
            "http|/api/resources/batch|chats": counts({ up: chatOnly.length }),
            "http|/api/resources/batch|records": counts({ up: recordOnly.length }),
            "http|/api/resources/batch|": counts({ up: unnoted.length }),
        });
    });

    it("uses a noted split once, for the body it was noted for", async () => {
        startOn();
        const body = '{"ops":[1],"chats":[2],"chatOrders":[]}';
        meter.noteBatchSplit(body, 10);
        meter.meterFetch("/api/resources/batch", { method: "POST", body }, 0);
        meter.meterFetch("/api/resources/batch", { method: "POST", body }, 0);
        expect(await stored()).toEqual({
            "http|/api/resources/batch|records": counts({ up: 10 }),
            "http|/api/resources/batch|chats": counts({ up: body.length - 10 }),
            "http|/api/resources/batch|": counts({ up: body.length }),
        });
    });

    it("never throws for a target it cannot read", () => {
        startOn();
        expect(() => meter.meterFetch({} as Request, undefined, 0)).not.toThrow();
        expect(() => meter.meterFetch("http://[bad", { body: "x" }, 0)).not.toThrow();
    });
});

describe("reads", () => {
    const read = (body: unknown, started: number) =>
        meter.meterFetch("/api/resources/read", { method: "POST", body: JSON.stringify(body) }, started);

    it("counts a read by what it asked for, and its answer under the same detail", async () => {
        startOn();
        const chats = { refs: [], chats: [{ characterId: "a", id: "c" }], continue: true };
        const records = { refs: [{ kind: "characters", id: "a" }], continue: true };
        const mixed = { refs: [{ kind: "characters", id: "a" }], chatSummaryCollections: ["a"], continue: true };
        read(chats, 100);
        read(records, 105);
        read(mixed, 110);
        // The answers end in another order than the requests started.
        entries(
            { name: `${ORIGIN}/api/resources/read`, startTime: 105.2, transferSize: 2000 },
            { name: `${ORIGIN}/api/resources/read`, startTime: 110.1, transferSize: 3000 },
            { name: `${ORIGIN}/api/resources/read`, startTime: 100.4, transferSize: 900_000 },
        );
        expect(await stored()).toEqual({
            "http|/api/resources/read|chats": counts({ up: JSON.stringify(chats).length, down: 900_000, requests: 1 }),
            "http|/api/resources/read|records": counts({ up: JSON.stringify(records).length, down: 2000, requests: 1 }),
            "http|/api/resources/read|mixed": counts({ up: JSON.stringify(mixed).length, down: 3000, requests: 1 }),
        });
    });

    it("names rows, collections, and summaries as chat reads", async () => {
        startOn();
        read({ refs: [], chatRows: [{ characterId: "a", id: "c" }] }, 1);
        read({ chatCollections: ["a"] }, 2);
        read({ chatSummaryCollections: ["a"] }, 3);
        const rows = await stored();
        expect(Object.keys(rows)).toEqual(["http|/api/resources/read|chats"]);
    });

    it("attributes window and summary reads and their answers to chats or mixed", async () => {
        startOn();
        const refs = [{ kind: "characters", id: "a" }];
        const windows = { chatWindows: [{ characterId: "a", id: "c", limit: 10 }] };
        const summaries = { refs, chatSummaries: [{ characterId: "a", id: "c" }] };
        const records = { refs, chatWindows: [], chatSummaries: [] };
        read(windows, 100);
        read(summaries, 110);
        read(records, 120);
        entries(
            { name: `${ORIGIN}/api/resources/read`, startTime: 100, transferSize: 1000 },
            { name: `${ORIGIN}/api/resources/read`, startTime: 110, transferSize: 2000 },
            { name: `${ORIGIN}/api/resources/read`, startTime: 120, transferSize: 3000 },
        );
        expect(await stored()).toEqual({
            "http|/api/resources/read|chats": counts({ up: JSON.stringify(windows).length, down: 1000, requests: 1 }),
            "http|/api/resources/read|mixed": counts({ up: JSON.stringify(summaries).length, down: 2000, requests: 1 }),
            "http|/api/resources/read|records": counts({ up: JSON.stringify(records).length, down: 3000, requests: 1 }),
        });
    });

    it("matches each answer to one request, and leaves an answer without a request undetailed", async () => {
        startOn();
        read({ chats: [{ characterId: "a", id: "c" }] }, 100);
        entries(
            { name: `${ORIGIN}/api/resources/read`, startTime: 100, transferSize: 500 },
            { name: `${ORIGIN}/api/resources/read`, startTime: 101, transferSize: 70 },
            // Before any request this page dispatched.
            { name: `${ORIGIN}/api/resources/read`, startTime: 50, transferSize: 30 },
        );
        const rows = await stored();
        expect(rows["http|/api/resources/read|chats"]).toMatchObject({ down: 500, requests: 1 });
        expect(rows["http|/api/resources/read|"]).toEqual(counts({ down: 100, requests: 2 }));
    });

    it("counts a body that is not JSON without a detail", async () => {
        startOn();
        meter.meterFetch("/api/resources/read", { method: "POST", body: "not json" }, 0);
        expect(await stored()).toEqual({ "http|/api/resources/read|": counts({ up: 8 }) });
    });
});

describe("socket frames", () => {
    it("counts a frame's payload with its header, and a client frame's mask", async () => {
        startOn();
        meter.meterSocketFrame("job", "down", "chunk", "x".repeat(125));
        meter.meterSocketFrame("job", "down", "chunk", "x".repeat(126));
        meter.meterSocketFrame("job", "down", "chatPatch", "가".repeat(30_000));
        meter.meterSocketFrame("job", "up", "pong", "x".repeat(20));
        meter.meterSocketFrame("feed", "up", "register", "x".repeat(200));
        meter.meterSocketFrame("feed", "up", "auth", "x".repeat(120));
        meter.meterSocketFrame("feed", "down", "translation", "x".repeat(100));
        expect(await stored()).toEqual({
            "job|chunk|": counts({ down: 125 + 2 + 126 + 4, requests: 2 }),
            "job|chatPatch|": counts({ down: 90_000 + 10, requests: 1 }),
            "job|pong|": counts({ up: 20 + 2 + 4, requests: 1 }),
            "feed|register|": counts({ up: 200 + 4 + 4, requests: 1 }),
            "feed|auth|": counts({ up: 120 + 2 + 4, requests: 1 }),
            "feed|translation|": counts({ down: 100 + 2, requests: 1 }),
        });
    });

    it("counts a kind it does not expect as other, so a key is never taken from a frame's text", async () => {
        startOn();
        meter.meterSocketFrame("feed", "down", "alice's chat", "{}");
        meter.meterSocketFrame("feed", "down", "chunk", "{}");
        meter.meterSocketFrame("job", "down", "a|b", "{}");
        meter.meterSocketFrame("job", "down", undefined, "not json");
        expect(await stored()).toEqual({
            "feed|other|": counts({ down: 8, requests: 2 }),
            "job|other|": counts({ down: 4 + 10, requests: 2 }),
        });
    });

    it("counts a change frame by what it lists, dividing one with both by its parts' lengths", async () => {
        startOn();
        const frame = (changes: Record<string, unknown[]>) => {
            const whole = {
                type: "change",
                epoch: "e",
                changes: { resources: [], chats: [], chatOrders: [], ...changes },
            };
            return [whole, JSON.stringify(whole)] as const;
        };
        const records = frame({ resources: [{ kind: "characters", id: "a", revision: "1" }] });
        const chats = frame({ chats: [{ characterId: "a", id: "c", revision: "2" }] });
        const orders = frame({ chatOrders: [{ characterId: "a", revision: "3" }] });
        const both = frame({
            resources: [{ kind: "characters", id: "a", revision: "1" }],
            chats: [{ characterId: "a", id: "c", revision: "2", patch: { text: "x".repeat(500) } }],
        });
        const locks = frame({});
        // ASCII frames: the payload's bytes are its length, behind a 2- or 4-byte header.
        const framed = (text: string) => text.length + (text.length < 126 ? 2 : 4);
        meter.meterFeedFrame(records[0], records[1]);
        meter.meterFeedFrame(chats[0], chats[1]);
        meter.meterFeedFrame(orders[0], orders[1]);
        meter.meterFeedFrame(locks[0], locks[1]);
        const before = await stored();
        expect(before).toEqual({
            // A frame that lists nothing (a lock-only change) is counted with the records.
            "feed|change|records": counts({ down: framed(records[1]) + framed(locks[1]), requests: 2 }),
            "feed|change|chats": counts({ down: framed(chats[1]) + framed(orders[1]), requests: 2 }),
        });
        meter.meterFeedFrame(both[0], both[1]);
        const after = await stored();
        const recordShare = after["feed|change|records"].down - before["feed|change|records"].down;
        const chatShare = after["feed|change|chats"].down - before["feed|change|chats"].down;
        expect(recordShare + chatShare).toBe(framed(both[1]));
        expect(chatShare).toBeGreaterThan(recordShare * 5);
        expect(after["feed|change|records"].requests + after["feed|change|chats"].requests).toBe(5);
    });

    it("splits a mixed feed change by the UTF-8 byte lengths of its record and chat JSON", async () => {
        startOn();
        const resources = [{ kind: "characters", id: "a", revision: "1" }];
        const chats = [{ characterId: "a", id: "c", revision: "2", patch: { text: "한글".repeat(20) } }];
        const chatOrders = [{ characterId: "a", revision: "3" }];
        const frame = { type: "change", epoch: "e", changes: { resources, chats, chatOrders } };
        const text = JSON.stringify(frame);
        const encoder = new TextEncoder();
        const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
        // This server frame's payload is between 126 and 65,535 bytes, so its header adds four bytes.
        const total = encoder.encode(text).byteLength + 4;
        const recordBytes = bytes(resources);
        const recordShare = Math.round((total * recordBytes) / (recordBytes + bytes(chats) + bytes(chatOrders)));

        meter.meterFeedFrame(frame, text);
        expect(await stored()).toMatchObject({
            "feed|change|records": { down: recordShare },
            "feed|change|chats": { down: total - recordShare },
        });
    });

    it("counts the feed's other frames by their kind", async () => {
        startOn();
        meter.meterFeedFrame({ type: "hello", epoch: "e" }, "x".repeat(300));
        meter.meterFeedFrame({ type: "ping", ts: 1 }, "x".repeat(20));
        meter.meterFeedFrame("text", '"text"');
        expect(await stored()).toEqual({
            "feed|hello|": counts({ down: 304, requests: 1 }),
            "feed|ping|": counts({ down: 22, requests: 1 }),
            "feed|other|": counts({ down: 8, requests: 1 }),
        });
    });
});

describe("store", () => {
    it("persists undelivered Resource Timing entries on flush, read, and switch-off", async () => {
        startOn();
        const { pending } = observers[0];
        pending.push({ name: `${ORIGIN}/api/resources/boot`, transferSize: 100 });
        await meter.flushTraffic();
        // Read through another page so this page's read cannot drain the observer again.
        const afterFlush = await storedBy(await freshModule());
        expect.soft(afterFlush["http|/api/resources/boot|"]).toEqual(counts({ down: 100, requests: 1 }));

        pending.push({ name: `${ORIGIN}/api/list`, transferSize: 200 });
        const afterRead = await stored();
        expect.soft(afterRead["http|/api/list|"]).toEqual(counts({ down: 200, requests: 1 }));

        const body = JSON.stringify({ chats: [{ characterId: "a", id: "c" }] });
        meter.meterFetch("/api/resources/read", { method: "POST", body }, 100);
        pending.push({ name: `${ORIGIN}/api/resources/read`, startTime: 100, transferSize: 300 });
        meter.setTrafficMeterEnabled(false);
        const afterSwitchOff = await stored();
        expect(afterSwitchOff["http|/api/resources/read|chats"]).toEqual(
            counts({ up: body.length, down: 300, requests: 1 }),
        );
    });

    it("adds the waiting counts to the day's rows two seconds after the first one, without a read", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        startOn();
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(1999);
        expect(vi.getTimerCount()).toBe(1);
        vi.advanceTimersByTime(1);
        vi.useRealTimers();
        const other = await freshModule();
        await vi.waitFor(async () =>
            expect(await storedBy(other)).toEqual({ "feed|ping|": counts({ down: 24, requests: 2 }) }),
        );
    });

    it("writes the waiting counts when the page is hidden or left", async () => {
        startOn();
        const other = await freshModule();
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        window.dispatchEvent(new Event("pagehide"));
        await vi.waitFor(async () => expect((await storedBy(other))["feed|ping|"]?.requests).toBe(1));
        meter.meterSocketFrame("feed", "down", "ping", "x".repeat(10));
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.deleteProperty(document, "visibilityState");
        await vi.waitFor(async () => expect((await storedBy(other))["feed|ping|"]?.requests).toBe(2));
    });

    it("adds to the rows another tab wrote, and keeps each day apart", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 10, 28, 23, 59, 0));
        startOn();
        meter.meterSocketFrame("job", "down", "chunk", "x".repeat(10));
        await meter.flushTraffic();
        const other = await freshModule();
        startOn(other);
        other.meterSocketFrame("job", "down", "chunk", "x".repeat(20));
        other.meterSocketFrame("job", "up", "answer", "x".repeat(20));
        await other.flushTraffic();
        vi.setSystemTime(new Date(2026, 10, 29, 0, 1, 0));
        meter.meterSocketFrame("job", "down", "chunk", "x".repeat(30));
        const rows = await meter.readTraffic();
        other.setTrafficMeterEnabled(false);
        expect(rows).toEqual(
            expect.arrayContaining([
                { day: "2026-11-28", key: "job|chunk|", ...counts({ down: 12 + 22, requests: 2 }) },
                { day: "2026-11-28", key: "job|answer|", ...counts({ up: 26, requests: 1 }) },
                { day: "2026-11-29", key: "job|chunk|", ...counts({ down: 32, requests: 1 }) },
            ]),
        );
        expect(rows).toHaveLength(3);
        expect(meter.trafficDay()).toBe("2026-11-29");
        expect(meter.trafficDay(6)).toBe("2026-11-23");
    });

    it("deletes rows older than the days it keeps when a page first writes", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 0, 1, 12));
        startOn();
        meter.meterSocketFrame("job", "down", "chunk", "x");
        await meter.flushTraffic();
        vi.setSystemTime(new Date(2026, 0, 2, 12));
        meter.meterSocketFrame("job", "down", "chunk", "x");
        await meter.flushTraffic();
        // 90 days after the first row's day: that day is the oldest kept.
        vi.setSystemTime(new Date(2026, 3, 1, 12));
        const later = await freshModule();
        startOn(later);
        later.meterSocketFrame("job", "down", "chunk", "x");
        expect((await later.readTraffic()).map((row) => row.day)).toEqual(["2026-01-01", "2026-01-02", "2026-04-01"]);
        vi.setSystemTime(new Date(2026, 3, 2, 12));
        const latest = await freshModule();
        startOn(latest);
        latest.meterSocketFrame("job", "down", "chunk", "x");
        expect((await latest.readTraffic()).map((row) => row.day)).toEqual(["2026-01-02", "2026-04-01", "2026-04-02"]);
        later.setTrafficMeterEnabled(false);
        latest.setTrafficMeterEnabled(false);
    });

    it("clears the stored and the waiting counts", async () => {
        startOn();
        meter.meterSocketFrame("job", "down", "chunk", "x");
        await meter.flushTraffic();
        meter.meterSocketFrame("job", "down", "chunk", "x");
        await meter.clearTraffic();
        expect(await meter.readTraffic()).toEqual([]);
    });

    it("drops the counts and rejects a read without IndexedDB", async () => {
        switchStore.set(meter.TRAFFIC_METER_ENABLED_KEY, "1");
        meter.startTrafficMeter({
            factory: {
                open: () => {
                    throw new Error("denied");
                },
            } as unknown as IDBFactory,
            storage,
        });
        meter.meterSocketFrame("job", "down", "chunk", "x");
        await expect(meter.flushTraffic()).resolves.toBeUndefined();
        await expect(meter.readTraffic()).rejects.toThrow("denied");
    });

    /** Another page's module over the same IndexedDB. */
    async function freshModule(): Promise<Meter> {
        vi.resetModules();
        return await import("./trafficMeter");
    }
    async function storedBy(target: Meter): Promise<Record<string, Counts>> {
        target.startTrafficMeter({ factory, storage: memoryStorage(new Map()) });
        const rows = await target.readTraffic();
        return Object.fromEntries(rows.map(({ key, day: _day, ...rest }) => [key, rest]));
    }
});

describe("groups and summaries", () => {
    it("groups character version requests under Data in the summary and CSV", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date(2026, 10, 28, 12));
        startOn();
        const routes = [
            "/api/character-versions/activate",
            "/api/character-versions/delete",
            "/api/character-versions/merge",
        ];
        for (const route of routes) {
            meter.meterFetch(new URL(route, ORIGIN), { method: "POST", body: "{}" }, 0);
        }
        entries(...routes.map((route) => ({ name: `${ORIGIN}${route}`, transferSize: 12 })));

        const rows = await meter.readTraffic();
        const summary = meter.summarizeTraffic(rows);
        expect.soft(summary.groups.data).toEqual(counts({ down: 36, up: 6, requests: 3 }));
        expect.soft(summary.groups.other).toEqual(counts({}));
        expect(meter.formatTraffic(rows).trimEnd().split("\n").slice(1)).toEqual(
            routes.map((route) => `${meter.trafficDay()},data,http,${route},,12,2,1,0`),
        );
    });

    it("shows each key under its group", () => {
        const group = (channel: "http" | "feed" | "job", route: string, detail = "") =>
            meter.trafficGroup(meter.trafficKey(channel, route, detail));
        expect(
            [
                "/api/resources/boot",
                "/api/resources",
                "/api/resources/revisions",
                "/api/resources/:kind/:id",
                "/api/llm-secrets/*",
                "/api/character-trash/restore",
            ].map((route) => group("http", route)),
        ).toEqual(["data", "data", "data", "data", "data", "data"]);
        expect(group("http", "/api/resources/read", "records")).toBe("data");
        expect(group("http", "/api/resources/read", "chats")).toBe("chat");
        expect(group("http", "/api/resources/read", "mixed")).toBe("other");
        expect(group("http", "/api/resources/read")).toBe("other");
        expect(group("http", "/api/resources/batch", "records")).toBe("data");
        expect(group("http", "/api/resources/batch", "chats")).toBe("chat");
        expect(group("http", "/api/resources/batch")).toBe("data");
        expect(group("http", "/api/ooc/answer")).toBe("chat");
        expect(
            [
                "/api/generations",
                "/api/generations/:id/handoff",
                "/api/chats/search",
                "/api/chat-checkpoints/load",
                "/api/chat-trash/restore",
                "/api/memory/structured/:characterId/:chatId/story",
                "/api/translate/message",
                "/api/transform",
                "/api/llm/request",
                "/api/tokens/count",
            ].map((route) => group("http", route)),
        ).toEqual(Array(10).fill("chat"));
        expect(
            [
                "/api/asset/*",
                "/api/assets/read",
                "/api/read",
                "/api/write",
                "/sw/img/*",
                "/assets/*",
                "/*",
                "/",
                "/index.html",
            ].map((route) => group("http", route)),
        ).toEqual(Array(9).fill("resources"));
        expect(
            ["/proxy2", "/hub-proxy/*", "/api/backups/export", "/api/diagnostics", "/api/login", "external", "?"].map(
                (route) => group("http", route),
            ),
        ).toEqual(Array(7).fill("other"));
        expect(group("job", "chunk")).toBe("chat");
        expect(group("feed", "change", "chats")).toBe("chat");
        expect(group("feed", "change", "records")).toBe("data");
        expect(group("feed", "hello")).toBe("data");
        expect(group("feed", "generation")).toBe("chat");
        expect(group("feed", "translation")).toBe("chat");
        expect(group("feed", "ping")).toBe("other");
    });

    it("adds the rows of the period up by key and by group, largest first", () => {
        const row = (day: string, key: string, down: number, up = 0) => ({
            day,
            key,
            down,
            up,
            requests: 1,
            cached: 0,
        });
        const rows = [
            row("2026-11-20", "job|chunk|", 1000),
            row("2026-11-27", "job|chunk|", 300, 10),
            row("2026-11-28", "job|chunk|", 200),
            row("2026-11-28", "http|/api/asset/*|thumb", 4000),
            row("2026-11-28", "http|/api/resources/boot|", 90, 40),
            row("2026-11-28", "http|/proxy2|", 5, 5),
        ];
        const week = meter.summarizeTraffic(rows, "2026-11-22");
        expect(week.rows.map((entry) => [entry.key, entry.group, entry.down, entry.up, entry.requests])).toEqual([
            ["http|/api/asset/*|thumb", "resources", 4000, 0, 1],
            ["job|chunk|", "chat", 500, 10, 2],
            ["http|/api/resources/boot|", "data", 90, 40, 1],
            ["http|/proxy2|", "other", 5, 5, 1],
        ]);
        expect(week.groups).toEqual({
            data: counts({ down: 90, up: 40, requests: 1 }),
            chat: counts({ down: 500, up: 10, requests: 2 }),
            resources: counts({ down: 4000, requests: 1 }),
            other: counts({ down: 5, up: 5, requests: 1 }),
        });
        expect(week.total).toEqual(counts({ down: 4595, up: 55, requests: 5 }));
        expect(meter.summarizeTraffic(rows).groups.chat.down).toBe(1500);
    });

    it("formats the stored rows as CSV by day and key", () => {
        const text = meter.formatTraffic([
            { day: "2026-11-28", key: "job|chunk|", down: 200, up: 0, requests: 3, cached: 0 },
            { day: "2026-11-27", key: "http|/api/asset/*|thumb", down: 4000, up: 0, requests: 2, cached: 5 },
            { day: "2026-11-28", key: "http|/api/resources/batch|chats", down: 0, up: 70, requests: 0, cached: 0 },
        ]);
        expect(text).toBe(
            [
                "day,group,channel,route,detail,down_bytes,up_bytes,requests,cached",
                "2026-11-27,resources,http,/api/asset/*,thumb,4000,0,2,5",
                "2026-11-28,chat,http,/api/resources/batch,chats,0,70,0,0",
                "2026-11-28,chat,job,chunk,,200,0,3,0",
                "",
            ].join("\n"),
        );
    });
});
