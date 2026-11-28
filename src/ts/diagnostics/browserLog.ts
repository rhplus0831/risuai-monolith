import { REDACTED } from "../../../shared/logRedaction.ts";

/**
 * The browser log: this tab's console output, toasts, and error dialogs, with their text, kept in this
 * browser's IndexedDB so a device without developer tools can still show what happened (a phone, an
 * installed app). It is opt-in (Settings → Advanced → Developer & diagnostics, `BrowserLogPanel.svelte`)
 * and nothing here sends anything: the panel's Download is the only way out.
 *
 * - Unlike the diagnostics collector (`collector.ts`), whose ring and reports stay content-free, entries
 *   hold the logged text, so they never enter a diagnostic report. Obvious credentials are masked
 *   (`maskSecrets`), on a best-effort basis.
 * - `startBrowserLog` (in `src/boot.ts`, right after the collector, before the app's modules load) reads
 *   the switch from `localStorage` and, when it is on, wraps `console.log/info/warn/error/debug`. Each
 *   wrapper calls the original first. `alertToast` and the error alerts in `src/ts/alert.ts` call
 *   `recordBrowserLog` themselves; it does nothing while the log is off.
 * - Entries wait in memory and are written in one transaction at most a second after the first one, and
 *   when the page is hidden, left, or frozen. The store keeps the last `MAX_ENTRIES` written (tabs write
 *   their batches independently, so that is close to, not exactly, the newest by capture time); a read
 *   returns them by capture time. Each page load gets its own `session` id so a log spans reloads and
 *   app restarts.
 * - Formatting limits what it writes: typed arrays, buffers, and blobs are written as their size without
 *   reading their contents (a raw TTS answer or an embedding is logged whole); other values to a fixed
 *   depth, item count, and output budget. A plain object's keys are still listed once and a long string
 *   is still masked whole before the entry is cut.
 * - Only this window is captured: a plugin's iframe or a worker has its own console.
 * - Nothing here throws into the app, and logging from inside the recorder is not recorded (no loop).
 *   Without IndexedDB the entries are dropped.
 */

export type BrowserLogSource = "console" | "toast" | "error";
export type BrowserLogLevel = "log" | "info" | "warn" | "error" | "debug";
export type BrowserLogEntry = {
    /** Epoch milliseconds. */
    at: number;
    /** The page load that recorded it. */
    session: string;
    source: BrowserLogSource;
    level: BrowserLogLevel;
    text: string;
};

export type BrowserLogOptions = {
    /** The IndexedDB factory (tests inject one); the page's by default. */
    factory?: IDBFactory;
    /** Where the switch is kept (tests inject one); `localStorage` by default. */
    storage?: Storage;
};

/** The `localStorage` key of the switch; "1" is on. */
export const BROWSER_LOG_ENABLED_KEY = "risu-browser-log-enabled";
const DB_NAME = "risu-browser-log";
const STORE = "entries";
/** The store keeps the last this many entries written. */
export const MAX_ENTRIES = 3000;
/** An entry's text is cut to this many characters (after masking). */
export const MAX_TEXT_CHARS = 4000;
/** Entries waiting for a write beyond this many drop the oldest (a log storm while IndexedDB is slow). */
const MAX_PENDING = 500;
const FLUSH_DELAY_MS = 1000;
const OPEN_WAIT_MS = 3000;
const CONSOLE_LEVELS: readonly BrowserLogLevel[] = ["log", "info", "warn", "error", "debug"];
/** How deep, how many items, and how long a nested string `describe` writes. */
const DESCRIBE_DEPTH = 3;
const DESCRIBE_ITEMS = 20;
const DESCRIBE_NESTED_STRING = 200;

let factory: IDBFactory | undefined;
let storage: Storage | undefined;
let capturing = false;
let session = newSessionId();
let pending: BrowserLogEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writes: Promise<void> = Promise.resolve();
let recording = false;
let listening = false;
let database: Promise<IDBDatabase> | null = null;
const wrapped = new Map<BrowserLogLevel, { original: (...args: unknown[]) => void; wrapper: () => void }>();

function newSessionId(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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

/** Reads the switch and starts recording when it is on. Called once at boot; never throws. */
export function startBrowserLog(options: BrowserLogOptions = {}): void {
    factory = options.factory;
    storage = options.storage;
    let on = false;
    try {
        on = switchStorage()?.getItem(BROWSER_LOG_ENABLED_KEY) === "1";
    } catch {}
    if (on) {
        beginCapture();
    }
}

/** Whether this page is recording (the switch as read at boot, or as last set). */
export function isBrowserLogEnabled(): boolean {
    return capturing;
}

/**
 * Turns the log on or off, now and for later page loads. Turning it off stops recording and writes what
 * was already recorded; the stored entries stay until `clearBrowserLog`. Without storage the change holds
 * for this page only. Never throws.
 */
export function setBrowserLogEnabled(on: boolean): void {
    try {
        const target = switchStorage();
        if (on) {
            target?.setItem(BROWSER_LOG_ENABLED_KEY, "1");
        } else {
            target?.removeItem(BROWSER_LOG_ENABLED_KEY);
        }
    } catch {}
    if (on) {
        beginCapture();
    } else {
        endCapture();
    }
}

function beginCapture(): void {
    capturing = true;
    for (const level of CONSOLE_LEVELS) {
        try {
            const original = console[level] as (...args: unknown[]) => void;
            if (typeof original !== "function" || wrapped.has(level)) {
                continue;
            }
            const wrapper = function (...args: unknown[]) {
                try {
                    original.apply(console, args);
                } finally {
                    recordBrowserLog("console", level, args);
                }
            };
            wrapped.set(level, { original, wrapper });
            console[level] = wrapper;
        } catch {}
    }
    if (!listening) {
        listening = true;
        const listen = (target: EventTarget | undefined, type: string, hiddenOnly = false) => {
            try {
                target?.addEventListener(type, () => {
                    if (!hiddenOnly || document.visibilityState === "hidden") {
                        void flushBrowserLog();
                    }
                });
            } catch {}
        };
        const doc = typeof document === "undefined" ? undefined : document;
        const win = typeof window === "undefined" ? undefined : window;
        listen(doc, "visibilitychange", true);
        listen(doc, "freeze");
        listen(win, "pagehide");
    }
}

function endCapture(): void {
    capturing = false;
    for (const [level, { original, wrapper }] of wrapped) {
        try {
            // Another wrapper installed after ours keeps working; ours then stays inert.
            if (console[level] === wrapper) {
                console[level] = original;
            }
        } catch {}
    }
    wrapped.clear();
    void flushBrowserLog();
}

/**
 * Records one entry while the log is on: `args` are formatted as the console would (format specifiers,
 * errors with their stacks, objects to a bounded depth), masked, and cut to `MAX_TEXT_CHARS`. Never throws.
 */
export function recordBrowserLog(source: BrowserLogSource, level: BrowserLogLevel, args: readonly unknown[]): void {
    if (!capturing || recording) {
        return;
    }
    recording = true;
    try {
        const text = cut(maskSecrets(formatArgs(args)));
        pending.push({ at: Date.now(), session, source, level, text });
        if (pending.length > MAX_PENDING) {
            pending.splice(0, pending.length - MAX_PENDING);
        }
        if (flushTimer === null) {
            flushTimer = setTimeout(() => void flushBrowserLog(), FLUSH_DELAY_MS);
        }
    } catch {
    } finally {
        recording = false;
    }
}

/** Writes the waiting entries now; resolves when they and every earlier write have landed or failed. */
export function flushBrowserLog(): Promise<void> {
    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    const batch = pending;
    pending = [];
    if (batch.length > 0) {
        writes = writes.then(() => writeBatch(batch)).catch(() => {});
    }
    return writes;
}

/**
 * The stored entries by capture time (ties keep their write order), after writing the waiting ones.
 * Rejects when they cannot be read (no IndexedDB, a denied or failed open or read), so a failed read is
 * not mistaken for an empty log.
 */
export async function readBrowserLog(): Promise<BrowserLogEntry[]> {
    await flushBrowserLog();
    const db = await openDatabase();
    const rows = await request<unknown[]>(db.transaction(STORE, "readonly").objectStore(STORE).getAll());
    return rows
        .flatMap((row) => {
            const entry = checkedEntry(row);
            return entry ? [entry] : [];
        })
        .sort((a, b) => a.at - b.at);
}

/** How many entries are stored (after writing the waiting ones), or null when that cannot be read. */
export async function browserLogCount(): Promise<number | null> {
    await flushBrowserLog();
    try {
        const db = await openDatabase();
        return await request<number>(db.transaction(STORE, "readonly").objectStore(STORE).count());
    } catch {
        return null;
    }
}

/** Deletes every stored and waiting entry. Rejects when the store cannot be cleared. */
export async function clearBrowserLog(): Promise<void> {
    pending = [];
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

/** The download text: a header, then one entry per line (continuation lines indented). */
export function formatBrowserLog(entries: readonly BrowserLogEntry[]): string {
    const lines = [`Metatron browser log (${entries.length} entries)`, ""];
    for (const entry of entries) {
        const head = `${new Date(entry.at).toISOString()} [${entry.session}] ${entry.source}/${entry.level}`;
        lines.push(`${head} ${entry.text.replace(/\n/g, "\n    ")}`);
    }
    return lines.join("\n") + "\n";
}

function checkedEntry(row: unknown): BrowserLogEntry | null {
    if (!row || typeof row !== "object") {
        return null;
    }
    const { at, session, source, level, text } = row as Record<string, unknown>;
    if (
        typeof at !== "number" ||
        typeof session !== "string" ||
        (source !== "console" && source !== "toast" && source !== "error") ||
        !CONSOLE_LEVELS.includes(level as BrowserLogLevel) ||
        typeof text !== "string"
    ) {
        return null;
    }
    return { at, session, source, level: level as BrowserLogLevel, text };
}

async function writeBatch(batch: BrowserLogEntry[]): Promise<void> {
    const db = await openDatabase();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const entry of batch) {
        store.add(entry);
    }
    const counted = store.count();
    counted.onsuccess = () => {
        let excess = counted.result - MAX_ENTRIES;
        if (excess <= 0) {
            return;
        }
        // Oldest first: the keys are auto-incremented.
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
            const at = cursor.result;
            if (at && excess > 0) {
                at.delete();
                excess--;
                at.continue();
            }
        };
    };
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
            open.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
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

function cut(text: string): string {
    if (text.length <= MAX_TEXT_CHARS) {
        return text;
    }
    return `${text.slice(0, MAX_TEXT_CHARS)}… (+${text.length - MAX_TEXT_CHARS} chars)`;
}

const SECRET_PATTERNS: readonly [RegExp, string][] = [
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
    [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
    [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
    [/([?&](?:key|api[_-]?key|x-api-key|token|access_token|auth_token)=)[^&\s"'#]+/gi, `$1${REDACTED}`],
    [
        /("(?:api[_-]?key|x-api-key|x-goog-api-key|authorization|access_token|refresh_token|id_token|client_secret|password|secret|token)"\s*:\s*")(?:[^"\\]|\\.)*"/gi,
        `$1${REDACTED}"`,
    ],
];

/** Masks bearer/basic credentials, common API key shapes, key query parameters, and named JSON secrets. */
export function maskSecrets(text: string): string {
    let out = text;
    for (const [pattern, replacement] of SECRET_PATTERNS) {
        out = out.replace(pattern, replacement);
    }
    return out;
}

/** The console's rendering of a call's arguments, as text: `%s %d %i %f %o %O %c` in a leading string, then the rest. */
export function formatArgs(args: readonly unknown[]): string {
    const rest = [...args];
    const parts: string[] = [];
    const budget = { left: MAX_TEXT_CHARS * 2 };
    if (typeof rest[0] === "string" && rest[0].includes("%")) {
        const format = rest.shift() as string;
        parts.push(
            format.replace(/%([sdifoOc%])/g, (match, spec: string) => {
                if (spec === "%") {
                    return "%";
                }
                if (rest.length === 0) {
                    return match;
                }
                const value = rest.shift();
                switch (spec) {
                    case "c":
                        return "";
                    case "d":
                    case "i":
                        return typeof value === "symbol" ? "NaN" : String(Number.parseInt(String(value), 10));
                    case "f":
                        return typeof value === "symbol" ? "NaN" : String(Number(value));
                    case "s":
                        return typeof value === "string" ? value : describe(value, 0, new WeakSet(), budget);
                    default:
                        return describe(value, 0, new WeakSet(), budget);
                }
            }),
        );
    }
    for (const value of rest) {
        parts.push(describe(value, 0, new WeakSet(), budget));
    }
    return parts.join(" ");
}

function describe(value: unknown, depth: number, seen: WeakSet<object>, budget: { left: number }): string {
    if (budget.left <= 0) {
        return "…";
    }
    const out = describeValue(value, depth, seen, budget);
    budget.left -= out.length;
    return out;
}

function describeValue(value: unknown, depth: number, seen: WeakSet<object>, budget: { left: number }): string {
    switch (typeof value) {
        case "string":
            if (depth === 0) {
                return value;
            }
            return JSON.stringify(
                value.length > DESCRIBE_NESTED_STRING ? `${value.slice(0, DESCRIBE_NESTED_STRING)}…` : value,
            );
        case "bigint":
            return `${value}n`;
        case "symbol":
            return value.toString();
        case "function":
            return `[Function ${value.name || "anonymous"}]`;
        case "object":
            break;
        default:
            return String(value);
    }
    if (value === null) {
        return "null";
    }
    if (value instanceof Error) {
        const head = `${value.name}: ${value.message}`;
        const stack = typeof value.stack === "string" ? value.stack : "";
        return stack.includes(value.message) ? stack : stack ? `${head}\n${stack}` : head;
    }
    if (typeof Node !== "undefined" && value instanceof Node) {
        return `<${value.nodeName.toLowerCase()}>`;
    }
    const binary = describeBinary(value);
    if (binary !== null) {
        return binary;
    }
    if (seen.has(value)) {
        return "[Circular]";
    }
    if (depth >= DESCRIBE_DEPTH) {
        return Array.isArray(value) ? `[Array(${value.length})]` : "[Object]";
    }
    seen.add(value);
    try {
        const items: string[] = [];
        const more = (total: number) => (total > DESCRIBE_ITEMS ? [`… ${total - DESCRIBE_ITEMS} more`] : []);
        if (Array.isArray(value)) {
            for (const item of value.slice(0, DESCRIBE_ITEMS)) {
                items.push(describe(item, depth + 1, seen, budget));
            }
            return `[${[...items, ...more(value.length)].join(", ")}]`;
        }
        if (value instanceof Map) {
            for (const [key, item] of value) {
                if (items.length >= DESCRIBE_ITEMS) {
                    break;
                }
                items.push(`${describe(key, depth + 1, seen, budget)} => ${describe(item, depth + 1, seen, budget)}`);
            }
            return `Map(${value.size}) {${[...items, ...more(value.size)].join(", ")}}`;
        }
        if (value instanceof Set) {
            for (const item of value) {
                if (items.length >= DESCRIBE_ITEMS) {
                    break;
                }
                items.push(describe(item, depth + 1, seen, budget));
            }
            return `Set(${value.size}) {${[...items, ...more(value.size)].join(", ")}}`;
        }
        const keys = Object.keys(value);
        for (const key of keys.slice(0, DESCRIBE_ITEMS)) {
            let item: string;
            try {
                item = describe((value as Record<string, unknown>)[key], depth + 1, seen, budget);
            } catch {
                item = "[unreadable]";
            }
            items.push(`${key}: ${item}`);
        }
        const name = Object.getPrototypeOf(value)?.constructor?.name;
        const prefix = typeof name === "string" && name !== "Object" && name !== "" ? `${name} ` : "";
        return `${prefix}{${[...items, ...more(keys.length)].join(", ")}}`;
    } finally {
        seen.delete(value);
    }
}

/** How many leading items of a typed array `describeBinary` shows. */
const BINARY_SAMPLE = 8;

/**
 * A typed array, `DataView`, `ArrayBuffer`, or `Blob` as its type and size (a typed array with its first
 * few items), without walking its contents; null for anything else. Works across realms.
 */
function describeBinary(value: object): string | null {
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (tag === "ArrayBuffer" || tag === "SharedArrayBuffer") {
        return `${tag}(${(value as ArrayBuffer).byteLength})`;
    }
    if (ArrayBuffer.isView(value)) {
        if (tag === "DataView") {
            return `DataView(${value.byteLength})`;
        }
        const view = value as unknown as ArrayLike<number | bigint>;
        const sample = Array.prototype.slice.call(view, 0, BINARY_SAMPLE).map(String);
        const rest = view.length > BINARY_SAMPLE ? [`… ${view.length - BINARY_SAMPLE} more`] : [];
        return `${tag}(${view.length}) [${[...sample, ...rest].join(", ")}]`;
    }
    if (typeof Blob !== "undefined" && value instanceof Blob) {
        const file = typeof File !== "undefined" && value instanceof File;
        const name = file ? `File ${JSON.stringify(value.name)}` : "Blob";
        return `${name}(${value.size}${value.type ? `, ${value.type}` : ""})`;
    }
    return null;
}
