import { apiRouteTemplate, isApiPath } from "../../../shared/diagnostics.ts";
import { utf8ByteLength } from "../storage/utf8ByteLength";

/**
 * The traffic meter: how many bytes this browser exchanged with the server, by route and frame kind,
 * as daily totals in this browser's IndexedDB. It is opt-in (Settings → Advanced → Developer &
 * diagnostics, `TrafficPanel.svelte`), holds counts only (a route template or a frame's kind, never a
 * URL, an id, or content), and sends nothing: the panel reads it and its Download is the only way out.
 *
 * What is counted, and where:
 * - Downloads over HTTP: the page's Resource Timing entries (`transferSize`: the browser's count of the
 *   response as sent, compressed, with its headers), for every same-origin load, `fetch` or not. A load
 *   the service worker answers reports no size to the page, so `public/sw.js` posts its own fetches'
 *   entries (`TRAFFIC_MESSAGE`) and they are counted here. A response taken from the HTTP cache counts
 *   as `cached`, not as bytes. The worker answers only element loads of a direct asset (an image, a
 *   style, ...), so a page `fetch` or XHR of one with no transfer is a cache hit even under a worker.
 * - Uploads over HTTP: the request body of every `fetch` of this window (`meterFetch`, called by the
 *   collector's `window.fetch` wrapper), by its UTF-8 or binary length. Request headers are not counted,
 *   nor is a `FormData`, a stream, or a `Request` object's own body. A fetch whose signal was already
 *   aborted when it was dispatched sends nothing and is not passed here, and the worker-local
 *   `/sw/register`, `/sw/check`, and `/sw/init` requests (the worker answers them) count no upload.
 * - The live-update socket and a generation job's socket: each frame's payload plus its WebSocket
 *   header, both ways (`meterSocketFrame`, `meterFeedFrame`). Neither socket compresses. The upgrade
 *   requests are not counted.
 * - A cross-origin `fetch` from this window is one row (`EXTERNAL_ROUTE`) with its request bodies; its
 *   response size is known only when that server allows it (`Timing-Allow-Origin`).
 *
 * Two routes carry both records and chats, so their rows are split by what the request asked for:
 * `/api/resources/read` by its body's entries (the answer is matched to its request by path and start
 * time), and `/api/resources/batch` by the split its sender notes (`noteBatchSplit`). A `change` frame
 * of the feed with both is divided by the UTF-8 byte lengths of its parts' JSON.
 *
 * - `startTrafficMeter` (in `src/main.ts`, after the collector) reads the switch from `localStorage`;
 *   on, it also counts what the page loaded before it ran (the buffered entries). The switch set in
 *   another tab reaches this one through the `storage` event.
 * - Counts wait in memory and are added to the day's rows (the device's local date) in one transaction
 *   at most `FLUSH_DELAY_MS` after the first one, and when the page is hidden, left, or frozen, so
 *   several tabs add to the same rows. A flush first counts the Resource Timing entries the observer
 *   holds but has not delivered yet, as does turning the meter off before it stops observing. Rows
 *   older than `KEEP_DAYS` are deleted. A request that ends after the page is gone (a keepalive write)
 *   keeps its upload but loses its answer.
 * - Nothing here throws into the app. Without IndexedDB the counts are dropped.
 */

export type TrafficChannel = "http" | "feed" | "job";
export type TrafficGroup = "data" | "chat" | "resources" | "other";
/** One route's (or frame kind's) totals of one day. `requests` are transfers and frames; `cached` reached no network. */
export type TrafficRow = { day: string; key: string; down: number; up: number; requests: number; cached: number };
export type TrafficCounts = Omit<TrafficRow, "day" | "key">;
export type TrafficSummary = {
    /** Every key's totals over the days read, largest first. */
    rows: (TrafficCounts & { key: string; group: TrafficGroup })[];
    groups: Record<TrafficGroup, TrafficCounts>;
    total: TrafficCounts;
};

export type TrafficMeterOptions = {
    /** The IndexedDB factory (tests inject one); the page's by default. */
    factory?: IDBFactory;
    /** Where the switch is kept (tests inject one); `localStorage` by default. */
    storage?: Storage;
};

/** The `localStorage` key of the switch; "1" is on. */
export const TRAFFIC_METER_ENABLED_KEY = "risu-traffic-meter-enabled";
/** The `type` of the message `public/sw.js` posts with its own fetches' Resource Timing entries. */
export const TRAFFIC_MESSAGE = "risu-traffic";
/** The route of every cross-origin fetch; the host is not recorded. */
export const EXTERNAL_ROUTE = "external";
/** Rows of days older than this many are deleted when a page first writes. */
export const KEEP_DAYS = 90;
export const TRAFFIC_GROUPS: readonly TrafficGroup[] = ["data", "chat", "resources", "other"];
const DB_NAME = "risu-traffic";
const STORE = "rows";
const FLUSH_DELAY_MS = 2000;
const OPEN_WAIT_MS = 3000;
const READ_ROUTE = "/api/resources/read";
const BATCH_ROUTE = "/api/resources/batch";
/** The routes `public/sw.js` answers itself whenever it controls the page: their requests reach no network. */
const WORKER_LOCAL_ROUTES: ReadonlySet<string> = new Set(["/sw/register/*", "/sw/check/*", "/sw/init"]);
/** The feed's frame kinds (`EventFeedFrame`) and its client frames; another kind is counted as `other`. */
const FEED_KINDS: ReadonlySet<string> = new Set([
    "hello",
    "change",
    "memoryTask",
    "handoff",
    "generation",
    "translation",
    "clients",
    "remoteCommand",
    "remoteCommandState",
    "epoch",
    "ping",
    "register",
    "auth",
]);
const KIND_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
/** A batch body's halves when they hold nothing (`batchBody` in `resourceSync.svelte.ts`). */
const EMPTY_BATCH_RECORDS = '{"ops":[]';
const EMPTY_BATCH_CHATS = ',"chats":[],"chatOrders":[]}';
/** How many read requests wait for their answer's entry, and for how long. */
const MAX_READ_HINTS = 64;
const READ_HINT_MS = 10 * 60_000;
/** How many noted batch bodies wait for their dispatch. */
const MAX_BATCH_SPLITS = 4;

let factory: IDBFactory | undefined;
let storage: Storage | undefined;
let metering = false;
let listening = false;
let observer: PerformanceObserver | null = null;
let pending = new Map<string, TrafficCounts>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writes: Promise<void> = Promise.resolve();
let database: Promise<IDBDatabase> | null = null;
let pruned = false;
let readHints: { path: string; started: number; detail: string }[] = [];
const batchSplits = new Map<string, number>();

export function trafficKey(channel: TrafficChannel, route: string, detail = ""): string {
    return `${channel}|${route}|${detail}`;
}

/** A key's channel, route (a route template, a frame kind, or `EXTERNAL_ROUTE`), and detail. */
export function trafficKeyParts(key: string): { channel: string; route: string; detail: string } {
    const [channel = "", route = "", detail = ""] = key.split("|");
    return { channel, route, detail };
}

const RESOURCE_ROUTES: ReadonlySet<string> = new Set([
    "/api/read",
    "/api/write",
    "/api/remove",
    "/api/list",
    "/",
    "/index.html",
    "/assets/*",
    "/*",
]);
const RESOURCE_PREFIXES = ["/api/asset/", "/api/assets/", "/sw/"];
const CHAT_PREFIXES = [
    "/api/generations",
    "/api/chats/",
    "/api/chat-checkpoints",
    "/api/chat-trash/",
    "/api/memory/",
    "/api/translate/",
    "/api/transform",
    "/api/llm/",
    "/api/tokens/",
    "/api/ooc/",
];
const DATA_PREFIXES = [
    "/api/resources",
    "/api/llm-secrets/",
    "/api/secrets/",
    "/api/character-trash/",
    "/api/character-versions/",
];

/**
 * The group a key is shown under: `data` (records and settings), `chat` (chat bodies, generation, chat
 * memory, out-of-character answers), `resources` (assets, thumbnails, the app's own files), and `other`
 * (proxies, backups, imports, diagnostics, sign-in, cross-origin, and a read that asked for records and
 * chats together).
 */
export function trafficGroup(key: string): TrafficGroup {
    const { channel, route, detail } = trafficKeyParts(key);
    if (channel === "job") {
        return "chat";
    }
    if (channel === "feed") {
        if (route === "change") {
            return detail === "chats" ? "chat" : "data";
        }
        if (route === "hello") {
            return "data";
        }
        return route === "generation" || route === "translation" || route === "memoryTask" || route === "handoff"
            ? "chat"
            : "other";
    }
    if (route === READ_ROUTE) {
        return detail === "chats" ? "chat" : detail === "records" ? "data" : "other";
    }
    if (route === BATCH_ROUTE) {
        return detail === "chats" ? "chat" : "data";
    }
    if (RESOURCE_ROUTES.has(route) || RESOURCE_PREFIXES.some((prefix) => route.startsWith(prefix))) {
        return "resources";
    }
    if (CHAT_PREFIXES.some((prefix) => route.startsWith(prefix))) {
        return "chat";
    }
    return DATA_PREFIXES.some((prefix) => route.startsWith(prefix)) ? "data" : "other";
}

/** A same-origin path's route: its API template, the index, the hashed bundle (`/assets/*`), or any other file (`/*`). */
function httpRoute(pathname: string): string {
    if (isApiPath(pathname)) {
        return apiRouteTemplate(pathname);
    }
    if (pathname === "/" || pathname === "/index.html") {
        return pathname;
    }
    return pathname.startsWith("/assets/") ? "/assets/*" : "/*";
}

/** A direct asset is a thumbnail (`?w=`) or the original. */
function routeDetail(route: string, search: string): string {
    if (route !== "/api/asset/*") {
        return "";
    }
    return new URLSearchParams(search).has("w") ? "thumb" : "original";
}

function emptyCounts(): TrafficCounts {
    return { down: 0, up: 0, requests: 0, cached: 0 };
}

function add(key: string, counts: Partial<TrafficCounts>): void {
    let entry = pending.get(key);
    if (!entry) {
        entry = emptyCounts();
        pending.set(key, entry);
    }
    entry.down += counts.down ?? 0;
    entry.up += counts.up ?? 0;
    entry.requests += counts.requests ?? 0;
    entry.cached += counts.cached ?? 0;
    if (flushTimer === null) {
        flushTimer = setTimeout(() => void flushTraffic(), FLUSH_DELAY_MS);
    }
}

function bodyBytes(body: unknown): number {
    if (typeof body === "string") {
        return utf8ByteLength(body);
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) {
        return body.size;
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        return body.byteLength;
    }
    if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
        return utf8ByteLength(body.toString());
    }
    return 0;
}

/** What a read asked for: `records`, `chats`, `mixed`, or "" when neither is named. */
function readDetail(body: string): string {
    const request = JSON.parse(body) as Record<string, unknown> | null;
    const filled = (value: unknown) => Array.isArray(value) && value.length > 0;
    const records = filled(request?.refs);
    const chats =
        filled(request?.chats) ||
        filled(request?.chatRows) ||
        filled(request?.chatWindows) ||
        filled(request?.chatSummaries) ||
        filled(request?.chatCollections) ||
        filled(request?.chatSummaryCollections);
    return records && chats ? "mixed" : chats ? "chats" : records ? "records" : "";
}

/**
 * Notes where a batch body's record operations end (`recordChars` UTF-16 units from its start; the
 * rest is its chat work), for `meterFetch` to split the upload when that exact body is sent. Does
 * nothing while the meter is off.
 */
export function noteBatchSplit(body: string, recordChars: number): void {
    if (!metering) {
        return;
    }
    batchSplits.delete(body);
    batchSplits.set(body, recordChars);
    for (const key of batchSplits.keys()) {
        if (batchSplits.size <= MAX_BATCH_SPLITS) {
            break;
        }
        batchSplits.delete(key);
    }
}

/**
 * Counts one dispatched `fetch` of this window: its request body, by route. `started` is
 * `performance.now()` right before the dispatch, which matches a read to its answer's entry. Called by
 * the collector's wrapper for every fetch but one whose signal was already aborted at its dispatch. A
 * worker-local route (`WORKER_LOCAL_ROUTES`) counts nothing. Does nothing while the meter is off, and
 * never throws.
 */
export function meterFetch(input: RequestInfo | URL, init: RequestInit | undefined, started: number): void {
    if (!metering) {
        return;
    }
    try {
        const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const url = new URL(raw, document.baseURI);
        const body: unknown = init?.body;
        if (url.origin !== location.origin) {
            add(trafficKey("http", EXTERNAL_ROUTE), { up: bodyBytes(body), requests: 1 });
            return;
        }
        const route = httpRoute(url.pathname);
        if (WORKER_LOCAL_ROUTES.has(route)) {
            return;
        }
        if (route === BATCH_ROUTE && typeof body === "string") {
            const total = utf8ByteLength(body);
            const noted = batchSplits.get(body);
            batchSplits.delete(body);
            // A body without record operations is all chat work, noted or not.
            const recordChars =
                noted ?? (body.startsWith(`${EMPTY_BATCH_RECORDS},`) ? EMPTY_BATCH_RECORDS.length : null);
            if (recordChars === null) {
                add(trafficKey("http", route), { up: total });
                return;
            }
            // The envelope of an empty half is counted with the other half.
            const noRecords = recordChars === EMPTY_BATCH_RECORDS.length && body.startsWith(EMPTY_BATCH_RECORDS);
            const noChats = body.length - recordChars === EMPTY_BATCH_CHATS.length && body.endsWith(EMPTY_BATCH_CHATS);
            const records = noRecords ? 0 : noChats ? total : utf8ByteLength(body.slice(0, recordChars));
            if (records > 0) {
                add(trafficKey("http", route, "records"), { up: records });
            }
            if (total > records) {
                add(trafficKey("http", route, "chats"), { up: total - records });
            }
            return;
        }
        if (route === READ_ROUTE && typeof body === "string") {
            let detail = "";
            try {
                detail = readDetail(body);
            } catch {}
            readHints.push({ path: url.pathname, started, detail });
            if (readHints.length > MAX_READ_HINTS) {
                readHints.splice(0, readHints.length - MAX_READ_HINTS);
            }
            add(trafficKey("http", route, detail), { up: utf8ByteLength(body) });
            return;
        }
        const up = bodyBytes(body);
        if (up > 0) {
            add(trafficKey("http", route, routeDetail(route, url.search)), { up });
        }
    } catch {}
}

/** The detail of the read whose dispatch is the latest at or before the entry's start; "" without one. */
function takeReadHint(path: string, startTime: number): string {
    readHints = readHints.filter((hint) => startTime - hint.started < READ_HINT_MS);
    let found = -1;
    for (let i = 0; i < readHints.length; i++) {
        const hint = readHints[i];
        // The clock is coarsened, so an entry may read a moment before its own dispatch.
        if (
            hint.path === path &&
            hint.started <= startTime + 1 &&
            (found < 0 || hint.started >= readHints[found].started)
        ) {
            found = i;
        }
    }
    if (found < 0) {
        return "";
    }
    return readHints.splice(found, 1)[0].detail;
}

type TimingEntry = {
    name?: unknown;
    startTime?: unknown;
    transferSize?: unknown;
    decodedBodySize?: unknown;
    initiatorType?: unknown;
};

const size = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Counts one Resource Timing (or navigation) entry: its transfer size, or a cache hit when it has a body
 * but no transfer. A page's entry for a load the service worker answered has no transfer size (Chromium
 * still reports the body's, as a cache delivery; Firefox reports none), so it is never a cache hit here:
 * the worker's own entry for that load arrives with `fromWorker`. Which loads the worker answers is
 * `workerAnswers`'s: a page `fetch` or XHR of a direct asset is not one of them.
 */
function meterEntry(entry: TimingEntry, fromWorker: boolean): void {
    if (typeof entry.name !== "string") {
        return;
    }
    const url = new URL(entry.name, document.baseURI);
    const transferred = size(entry.transferSize);
    if (url.origin !== location.origin) {
        if (transferred > 0) {
            add(trafficKey("http", EXTERNAL_ROUTE), { down: transferred });
        }
        return;
    }
    const route = httpRoute(url.pathname);
    const detail =
        route === READ_ROUTE && !fromWorker
            ? takeReadHint(url.pathname, size(entry.startTime))
            : routeDetail(route, url.search);
    const key = trafficKey("http", route, detail);
    if (transferred > 0) {
        add(key, { down: transferred, requests: 1 });
    } else if (size(entry.decodedBodySize) > 0 && (fromWorker || !workerAnswers(route, entry.initiatorType))) {
        add(key, { cached: 1 });
    }
}

/**
 * Whether a controlling service worker answers this load itself (`public/sw.js`): every `/sw/` load, and
 * a direct asset's element load. A `fetch` or XHR has an empty destination, which the worker's asset gate
 * (`ASSET_DESTINATIONS`) lets through to the network, so a direct asset fetched so is the browser's own.
 */
function workerAnswers(route: string, initiatorType: unknown): boolean {
    if (route === "/api/asset/*") {
        if (initiatorType === "fetch" || initiatorType === "xmlhttprequest") {
            return false;
        }
    } else if (!route.startsWith("/sw/")) {
        return false;
    }
    try {
        return !!navigator.serviceWorker?.controller;
    } catch {
        return false;
    }
}

/** A WebSocket frame's bytes: its payload and its header (the client's frames carry a 4-byte mask). */
function frameBytes(payload: number, fromClient: boolean): number {
    return payload + (payload < 126 ? 2 : payload < 65536 ? 4 : 10) + (fromClient ? 4 : 0);
}

/**
 * Counts one text frame of the live-update socket (`feed`) or a generation job's socket (`job`), by its
 * kind (the frame's `type`; anything unexpected is `other`). Does nothing while the meter is off, and
 * never throws.
 */
export function meterSocketFrame(channel: "feed" | "job", direction: "down" | "up", kind: unknown, text: string): void {
    if (!metering) {
        return;
    }
    try {
        const known = typeof kind === "string" && (channel === "feed" ? FEED_KINDS.has(kind) : KIND_PATTERN.test(kind));
        const bytes = frameBytes(utf8ByteLength(text), direction === "up");
        add(trafficKey(channel, known ? (kind as string) : "other"), { [direction]: bytes, requests: 1 });
    } catch {}
}

/**
 * Counts one received frame of the live-update socket. A `change` is counted as `records` or `chats`
 * by what it lists (a chat order is chat work); one with both is divided by the UTF-8 byte lengths of
 * its parts' JSON.
 */
export function meterFeedFrame(frame: unknown, text: string): void {
    if (!metering) {
        return;
    }
    try {
        const { type, changes } = (frame ?? {}) as { type?: unknown; changes?: Record<string, unknown> };
        if (type !== "change" || !changes || typeof changes !== "object") {
            meterSocketFrame("feed", "down", type, text);
            return;
        }
        const filled = (value: unknown) => Array.isArray(value) && value.length > 0;
        const records = filled(changes.resources);
        const chats = filled(changes.chats) || filled(changes.chatOrders);
        const bytes = frameBytes(utf8ByteLength(text), false);
        if (records && chats) {
            const recordBytes = utf8ByteLength(JSON.stringify(changes.resources));
            const chatBytes =
                utf8ByteLength(JSON.stringify(changes.chats ?? [])) +
                utf8ByteLength(JSON.stringify(changes.chatOrders ?? []));
            const share = Math.round((bytes * recordBytes) / (recordBytes + chatBytes));
            add(trafficKey("feed", "change", "records"), { down: share, requests: 1 });
            add(trafficKey("feed", "change", "chats"), { down: bytes - share });
            return;
        }
        add(trafficKey("feed", "change", chats ? "chats" : "records"), { down: bytes, requests: 1 });
    } catch {}
}

function switchStorage(): Storage | undefined {
    try {
        return storage ?? globalThis.localStorage;
    } catch {
        return undefined;
    }
}

function indexedDBFactory(): IDBFactory | undefined {
    try {
        return factory ?? globalThis.indexedDB;
    } catch {
        return undefined;
    }
}

function switchIsOn(): boolean {
    try {
        return switchStorage()?.getItem(TRAFFIC_METER_ENABLED_KEY) === "1";
    } catch {
        return false;
    }
}

/** Suppress reports only for a shared off switch. A denied or stale storage read can be local to this tab. */
function syncWorkerMeter(): void {
    try {
        if (!metering && switchStorage()?.getItem(TRAFFIC_METER_ENABLED_KEY) !== null) return;
        navigator.serviceWorker?.controller?.postMessage({ type: "risu-traffic-meter", enabled: metering });
    } catch {}
}

/** Reads the switch and starts counting when it is on. Called once at boot; never throws. */
export function startTrafficMeter(options: TrafficMeterOptions = {}): void {
    factory = options.factory;
    storage = options.storage;
    try {
        const worker = navigator.serviceWorker;
        worker?.addEventListener("controllerchange", syncWorkerMeter);
        worker?.addEventListener("message", ({ data }) => {
            if (data?.type !== TRAFFIC_MESSAGE || !Array.isArray(data.entries)) return;
            if (metering) {
                meterEntries(data.entries, true);
            } else {
                // A stopped worker can restart without a controllerchange.
                syncWorkerMeter();
            }
        });
    } catch {}
    if (switchIsOn()) {
        beginMetering(true);
    } else {
        syncWorkerMeter();
    }
    try {
        // The switch set in another tab of this browser.
        globalThis.addEventListener?.("storage", (event) => {
            const { key } = event as StorageEvent;
            if (key !== TRAFFIC_METER_ENABLED_KEY && key !== null) {
                return;
            }
            const on = switchIsOn();
            if (on !== metering) {
                if (on) {
                    beginMetering(false);
                } else {
                    endMetering();
                }
            }
        });
    } catch {}
}

/** Whether this page is counting (the switch as read at boot, or as last set). */
export function isTrafficMeterEnabled(): boolean {
    return metering;
}

/**
 * Turns the meter on or off, now and for later page loads. Turning it off stops counting and writes
 * what was counted; the stored rows stay until `clearTraffic`. Without storage the change holds for
 * this page only. Never throws.
 */
export function setTrafficMeterEnabled(on: boolean): void {
    try {
        const target = switchStorage();
        if (on) {
            target?.setItem(TRAFFIC_METER_ENABLED_KEY, "1");
        } else {
            target?.removeItem(TRAFFIC_METER_ENABLED_KEY);
        }
    } catch {}
    if (on) {
        beginMetering(false);
    } else {
        endMetering();
    }
}

/** `buffered` also counts the entries the page recorded before now: its own files at boot. */
function beginMetering(buffered: boolean): void {
    if (metering) {
        return;
    }
    metering = true;
    syncWorkerMeter();
    try {
        if (typeof PerformanceObserver !== "undefined") {
            const created = new PerformanceObserver((list) => meterEntries(list.getEntries()));
            observer = created;
            for (const type of buffered ? ["resource", "navigation"] : ["resource"]) {
                try {
                    created.observe({ type, buffered });
                } catch {}
            }
        }
    } catch {}
    if (listening) {
        return;
    }
    listening = true;
    const listen = (target: EventTarget | undefined, type: string, listener: (event: Event) => void) => {
        try {
            target?.addEventListener(type, (event) => {
                try {
                    listener(event);
                } catch {}
            });
        } catch {}
    };
    const doc = typeof document === "undefined" ? undefined : document;
    const win = typeof window === "undefined" ? undefined : window;
    listen(doc, "visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            void flushTraffic();
        }
    });
    listen(doc, "freeze", () => void flushTraffic());
    listen(win, "pagehide", () => void flushTraffic());
}

/** Counts timing entries independently so one malformed entry cannot discard the rest. */
function meterEntries(entries: Iterable<unknown>, fromWorker = false): void {
    try {
        for (const entry of entries) {
            try {
                if (entry && typeof entry === "object") meterEntry(entry as TimingEntry, fromWorker);
            } catch {}
        }
    } catch {}
}

/** Counts the entries the observer holds but has not delivered yet, taking them from it. Never throws. */
function drainObserver(): void {
    const current = observer;
    let entries: unknown;
    try {
        if (typeof current?.takeRecords !== "function") {
            return;
        }
        entries = current.takeRecords();
    } catch {
        return;
    }
    if (Array.isArray(entries)) {
        meterEntries(entries);
    }
}

/** Stops counting: the observer's undelivered entries are counted first, while their read hints are kept. */
function endMetering(): void {
    drainObserver();
    metering = false;
    syncWorkerMeter();
    try {
        observer?.disconnect();
    } catch {}
    observer = null;
    readHints = [];
    batchSplits.clear();
    void flushTraffic();
}

function dayKey(date: Date): string {
    const two = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The local date `days` before today, as a row's `day`. */
export function trafficDay(daysAgo = 0): string {
    const date = new Date();
    date.setDate(date.getDate() - daysAgo);
    return dayKey(date);
}

/**
 * Adds the waiting counts to today's rows now, the observer's undelivered entries first; resolves when they
 * and every earlier write have landed or failed.
 */
export function flushTraffic(): Promise<void> {
    drainObserver();
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    const batch = pending;
    pending = new Map();
    if (batch.size > 0) {
        const day = trafficDay();
        writes = writes.then(() => writeBatch(batch, day)).catch(() => {});
    }
    return writes;
}

/**
 * The stored rows, after writing the waiting counts. Rejects when they cannot be read (no IndexedDB, a
 * denied or failed open or read), so a failed read is not mistaken for no traffic.
 */
export async function readTraffic(): Promise<TrafficRow[]> {
    await flushTraffic();
    const db = await openDatabase();
    const rows = await request<unknown[]>(db.transaction(STORE, "readonly").objectStore(STORE).getAll());
    return rows.flatMap((row) => {
        const checked = checkedRow(row);
        return checked ? [checked] : [];
    });
}

/** Deletes every stored and waiting count. Rejects when the store cannot be cleared. */
export async function clearTraffic(): Promise<void> {
    pending = new Map();
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    await writes;
    const db = await openDatabase();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    await complete(tx);
}

/** The rows of `sinceDay` and later (every row without it), added up by key and by group. */
export function summarizeTraffic(rows: readonly TrafficRow[], sinceDay?: string): TrafficSummary {
    const byKey = new Map<string, TrafficCounts>();
    const groups = Object.fromEntries(TRAFFIC_GROUPS.map((group) => [group, emptyCounts()])) as Record<
        TrafficGroup,
        TrafficCounts
    >;
    const total = emptyCounts();
    const sum = (into: TrafficCounts, row: TrafficCounts) => {
        into.down += row.down;
        into.up += row.up;
        into.requests += row.requests;
        into.cached += row.cached;
    };
    for (const row of rows) {
        if (sinceDay !== undefined && row.day < sinceDay) {
            continue;
        }
        let entry = byKey.get(row.key);
        if (!entry) {
            entry = emptyCounts();
            byKey.set(row.key, entry);
        }
        sum(entry, row);
        sum(groups[trafficGroup(row.key)], row);
        sum(total, row);
    }
    return {
        rows: [...byKey]
            .map(([key, counts]) => ({ key, group: trafficGroup(key), ...counts }))
            .sort((a, b) => b.down + b.up - (a.down + a.up) || (a.key < b.key ? -1 : 1)),
        groups,
        total,
    };
}

/** The download text: CSV, one stored row per line, by day and key. */
export function formatTraffic(rows: readonly TrafficRow[]): string {
    const lines = ["day,group,channel,route,detail,down_bytes,up_bytes,requests,cached"];
    const sorted = [...rows].sort((a, b) => (a.day === b.day ? (a.key < b.key ? -1 : 1) : a.day < b.day ? -1 : 1));
    for (const row of sorted) {
        const { channel, route, detail } = trafficKeyParts(row.key);
        lines.push(
            [row.day, trafficGroup(row.key), channel, route, detail, row.down, row.up, row.requests, row.cached].join(
                ",",
            ),
        );
    }
    return lines.join("\n") + "\n";
}

function checkedRow(row: unknown): TrafficRow | null {
    if (!row || typeof row !== "object") {
        return null;
    }
    const { day, key, down, up, requests, cached } = row as Record<string, unknown>;
    const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
    if (
        typeof day !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        typeof key !== "string" ||
        key.split("|").length !== 3 ||
        !count(down) ||
        !count(up) ||
        !count(requests) ||
        !count(cached)
    ) {
        return null;
    }
    return { day, key, down: down as number, up: up as number, requests: requests as number, cached: cached as number };
}

async function writeBatch(batch: Map<string, TrafficCounts>, day: string): Promise<void> {
    const db = await openDatabase();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    if (!pruned) {
        pruned = true;
        const oldest = trafficDay(KEEP_DAYS);
        // Oldest first: the keys start with the day.
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
            const at = cursor.result;
            const rowDay = (at?.value as { day?: unknown } | undefined)?.day;
            if (at && typeof rowDay === "string" && rowDay < oldest) {
                at.delete();
                at.continue();
            }
        };
    }
    for (const [key, counts] of batch) {
        const read = store.get([day, key]);
        read.onsuccess = () => {
            const stored = checkedRow(read.result) ?? { day, key, ...emptyCounts() };
            store.put({
                day,
                key,
                down: stored.down + counts.down,
                up: stored.up + counts.up,
                requests: stored.requests + counts.requests,
                cached: stored.cached + counts.cached,
            });
        };
    }
    await complete(tx);
}

function openDatabase(): Promise<IDBDatabase> {
    if (database) {
        return database;
    }
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
        const idb = indexedDBFactory();
        if (!idb) {
            reject(new Error("IndexedDB is unavailable"));
            return;
        }
        let settled = false;
        const timer = setTimeout(() => {
            settled = true;
            reject(new Error("IndexedDB open timed out"));
        }, OPEN_WAIT_MS);
        const open = idb.open(DB_NAME, 1);
        open.onupgradeneeded = () => {
            open.result.createObjectStore(STORE, { keyPath: ["day", "key"] });
        };
        open.onsuccess = () => {
            clearTimeout(timer);
            const db = open.result;
            if (settled) {
                db.close();
                return;
            }
            settled = true;
            // Another tab's upgrade or a deletion: let go so it can proceed, and reopen on the next use.
            db.onversionchange = () => {
                db.close();
                database = null;
            };
            db.onclose = () => {
                database = null;
            };
            resolve(db);
        };
        open.onerror = () => {
            clearTimeout(timer);
            settled = true;
            reject(open.error ?? new Error("IndexedDB open failed"));
        };
    });
    database = opening;
    opening.catch(() => {
        if (database === opening) {
            database = null;
        }
    });
    return opening;
}

function request<T>(req: IDBRequest): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
    });
}

function complete(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
}
