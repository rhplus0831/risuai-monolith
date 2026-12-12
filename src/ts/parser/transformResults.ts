/**
 * The tab's version-conditional LRU of confirmed transform text, bounded to 2,048 entries / an 8 MiB
 * estimate (two bytes per character of identity, server key, source, text and message, plus 64 per row).
 * Hits and confirmations refresh memory recency. A hit refreshes the disk row once, even when a
 * later answer confirms it. Oversized answers and emotions are never retained.
 * Only reload-stable message editdisplay results opt into the origin-wide `risu-transform-results`
 * IndexedDB mirror, with one shared LRU and the same bounds enforced atomically across tabs/epochs.
 * At most four epochs (including empty ones) are retained; using an epoch refreshes its recency.
 * Rows, hydration, message deletions and clears belong to one epoch; eviction is a clean disk miss.
 * Hydration is asynchronous: rendering never waits, and identities touched by live work always win
 * over disk. Unconfirmed text never reaches disk. Missing/failed/blocked/timed-out IndexedDB disables
 * persistence for this tab.
 * resourceClient establishes the epoch before hydration; every transaction checks the global format
 * fence. A format mismatch resets disk on initialization and stops existing writers. Epochs coexist;
 * an empty epoch or resource epoch mismatch stops persistence immediately. The v2 schema upgrade drops
 * the disposable v1 mirror: already-open v1 tabs close on versionchange and use memory only; a blocked
 * upgrade also makes the new tab memory-only. Clear invalidates pending hydration and answers; GUI
 * resets keep text. Re-render deletes this epoch's rows of a message, including unhydrated ones.
 * Deleted messages otherwise stay until eviction. Another tab's earlier full answer can still arrive
 * after Re-render and return on reload (its generation is tab-local); another Re-render is the recovery.
 */

/** Confirmed transform text for this tab; effects are never retained here. */
export type TransformResultEntry = Readonly<{ key: string; source: string; text: string; version: symbol }>;

type Entry = TransformResultEntry & { message: string | null; bytes: number; persist: boolean; mirrorHit?: boolean };
const MAX_ENTRIES = 2_048;
const MAX_BYTES = 8 * 1024 * 1024;
const entries = new Map<string, Entry>();
let bytes = 0;
let generation = 0;

function sizeOf(identity: string, result: { key: string; source: string; text: string }, message: string | null) {
    return (
        2 * (identity.length + result.key.length + result.source.length + result.text.length + (message?.length ?? 0)) +
        64
    );
}

/** The generation a capture records: `transformClient.ts` writes an answer here only while it is unchanged. */
export function transformResultsGeneration(): number {
    return generation;
}

/** GUI resets invalidate pending answers but keep confirmed text across chat switches. */
export function advanceTransformResultsGeneration(): void {
    generation += 1;
}

function clearMemory(): void {
    entries.clear();
    bytes = 0;
    advanceTransformResultsGeneration();
}

/** Clears confirmed text and pending-answer validity, including disk when persistence is active. */
export function clearTransformResults(): void {
    clearMemory();
    if (!session) return;
    session.hydration = undefined;
    session.pending.clear();
    session.messages.clear();
    session.clear = true;
    scheduleFlush(session);
}

function remove(identity: string): void {
    const entry = entries.get(identity);
    if (!entry) return;
    bytes -= entry.bytes;
    entries.delete(identity);
    if (entry.persist) queueOperation(identity, { kind: "delete" });
}

/** Re-render invalidates every source, mode, and viewport of this message, even before hydration. */
export function dropMessageTransformResults(message: string): void {
    if (session) {
        session.hydration?.dropped.add(message);
        session.messages.add(message);
        // Deletes run before puts in a flush; only answers received after this drop may survive it.
        for (const [identity, operation] of session.pending) {
            if (operation.kind === "put" && operation.row.message === message) session.pending.delete(identity);
        }
        scheduleFlush(session);
    }
    for (const [identity, entry] of entries) {
        if (entry.message === message) remove(identity);
    }
}

/** The hash only selects a slot; a hit requires the exact source too. */
export function getTransformResult(identity: string, source: string): TransformResultEntry | undefined {
    session?.hydration?.touched.add(identity);
    const entry = entries.get(identity);
    if (!entry || entry.source !== source) return;
    refresh(identity, entry, "hit");
    return entry;
}

function refresh(identity: string, entry: Entry, reason: "hit" | "confirmation"): void {
    entries.delete(identity);
    entries.set(identity, entry);
    // An exact lookup already queued a disk touch for this version. A version-only read did not.
    if (!entry.persist || (reason === "confirmation" && entry.mirrorHit)) return;
    if (reason === "hit") entry.mirrorHit = true;
    queueOperation(identity, { kind: "touch", key: entry.key, source: entry.source, used: nextUsed() });
}

/** A bypass still captures the entry's version for a conditional replacement, without reusing its text. */
export function transformResultVersion(identity: string): symbol | undefined {
    session?.hydration?.touched.add(identity);
    return entries.get(identity)?.version;
}

/** A `same` answer can only promote the version the caller read. */
export function confirmTransformResult(identity: string, version: symbol): void {
    session?.hydration?.touched.add(identity);
    const entry = entries.get(identity);
    if (entry?.version === version) refresh(identity, entry, "confirmation");
}

/** An overlapping answer can only replace or remove the version it started with. Persistence is opt-in. */
export function replaceTransformResult(
    identity: string,
    version: symbol | undefined,
    message: string | null,
    result?: { key: string; source: string; text: string },
    persist = false,
): void {
    session?.hydration?.touched.add(identity);
    if (entries.get(identity)?.version !== version) return;
    remove(identity);
    // An eligible miss during hydration may still have an old disk row to remove on failure/replacement.
    if (persist) queueOperation(identity, { kind: "delete" });
    if (!result) return;
    const size = sizeOf(identity, result, message);
    if (size > MAX_BYTES) return;
    while (entries.size >= MAX_ENTRIES || bytes + size > MAX_BYTES) {
        remove(entries.keys().next().value!);
    }
    const entry: Entry = {
        key: result.key,
        source: result.source,
        text: result.text,
        version: Symbol(),
        message,
        bytes: size,
        persist: persist && message !== null,
    };
    entries.set(identity, entry);
    bytes += size;
    if (entry.persist && session) {
        queueOperation(identity, {
            kind: "put",
            row: {
                identity,
                key: entry.key,
                source: entry.source,
                text: entry.text,
                message: message!,
                epoch: session.epoch,
                used: nextUsed(),
            },
        });
    }
}

// No storage/settings/parser imports: resourceClient can start this cache without loading the renderer.
const DB_NAME = "risu-transform-results";
const DB_VERSION = 2;
const FORMAT = 1;
const TIMEOUT_MS = 3_000;
const META_KEY = "meta";
const MAX_EPOCHS = 4;
const epochKey = (epoch: string) => ["epoch", epoch];
type DiskRow = {
    identity: string;
    key: string;
    source: string;
    text: string;
    message: string;
    epoch: string;
    used: number;
};
type Meta = { format: number; count: number; bytes: number };
type EpochMeta = { epoch: string; used: number };
type Operation =
    { kind: "put"; row: DiskRow } | { kind: "delete" } | { kind: "touch"; key: string; source: string; used: number };
type Hydration = { touched: Set<string>; dropped: Set<string> };
type Session = {
    epoch: string;
    db?: IDBDatabase;
    cancel: Set<() => void>;
    hydration?: Hydration;
    pending: Map<string, Operation>;
    messages: Set<string>;
    clear: boolean;
    ready: boolean;
    flushing: boolean;
};
let session: Session | undefined;
let disabled = false;
let used = 0;
const nextUsed = () => (used = Math.max(Date.now() * 1024, used + 1));

/** Stops reads and writes synchronously, including open/transaction timers and queued operations. */
export function stopTransformResultsPersistence(): void {
    const previous = session;
    session = undefined;
    if (!previous) return;
    previous.hydration = undefined;
    previous.pending.clear();
    previous.messages.clear();
    for (const cancel of previous.cancel) cancel();
    previous.db?.close();
}

function failPersistence(current: Session, error: unknown): void {
    if (session !== current) return; // Intentional cancellation is not a storage failure.
    stopTransformResultsPersistence();
    disabled = true;
    console.warn("[Transform results] IndexedDB unavailable; using memory only", error);
}

/** Establishes a boot/restore namespace within the shared LRU. Never awaited by rendering. */
export function setTransformResultsEpoch(epoch: string): void {
    stopTransformResultsPersistence();
    clearMemory();
    if (!epoch || disabled) return;
    // happy-dom and unsupported browsers take this path without opening a database or starting a timer.
    if (typeof indexedDB === "undefined") {
        disabled = true;
        console.warn("[Transform results] IndexedDB unavailable; using memory only");
        return;
    }
    const current: Session = {
        epoch,
        cancel: new Set(),
        hydration: { touched: new Set(), dropped: new Set() },
        pending: new Map(),
        messages: new Set(),
        clear: false,
        ready: false,
        flushing: false,
    };
    session = current;
    void startPersistence(current).catch((error) => failPersistence(current, error));
}

function openDatabase(current: Session): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error?: unknown, db?: IDBDatabase) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            current.cancel.delete(cancel);
            if (db) resolve(db);
            else reject(error);
        };
        const cancel = () => finish(new Error("Transform cache opening cancelled"));
        const timer = setTimeout(() => finish(new Error("Transform cache opening timed out")), TIMEOUT_MS);
        current.cancel.add(cancel);
        let request: IDBOpenDBRequest;
        try {
            request = indexedDB.open(DB_NAME, DB_VERSION);
        } catch (error) {
            finish(error);
            return;
        }
        request.onupgradeneeded = () => {
            if (settled) {
                abortTransaction(request.transaction);
                return;
            }
            try {
                const db = request.result;
                // v1 writers clear the whole mirror on an epoch mismatch, so they must lose their connection.
                if (db.objectStoreNames.contains("entries")) db.deleteObjectStore("entries");
                if (db.objectStoreNames.contains("meta")) db.deleteObjectStore("meta");
                const store = db.createObjectStore("entries", { keyPath: ["epoch", "identity"] });
                store.createIndex("epoch", "epoch");
                store.createIndex("message", ["epoch", "message"]);
                store.createIndex("used", "used");
                db.createObjectStore("meta");
            } catch (error) {
                finish(error);
                abortTransaction(request.transaction);
            }
        };
        request.onblocked = () => finish(new Error("Transform cache opening blocked"));
        request.onerror = () => finish(request.error ?? new Error("Transform cache did not open"));
        request.onsuccess = () => {
            const db = request.result;
            if (settled) {
                db.close();
                return;
            }
            db.onversionchange = () => {
                db.close();
                failPersistence(current, new Error("Transform cache version changed"));
            };
            finish(undefined, db);
        };
    });
}

const requestValue = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

function abortTransaction(tx: IDBTransaction | null): void {
    try {
        tx?.abort();
    } catch {
        // A completed transaction has nothing left to cancel.
    }
}

/** Requests and metadata updates share one cancellable transaction; only its commit resolves. */
async function transaction<T>(
    current: Session,
    mode: IDBTransactionMode,
    action: (tx: IDBTransaction) => Promise<T>,
    timeoutMs?: number,
): Promise<T> {
    if (session !== current) throw new Error("Transform cache session ended");
    const tx = current.db!.transaction(["entries", "meta"], mode);
    let cancel!: () => void;
    const done = new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: unknown) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            current.cancel.delete(cancel);
            if (error) reject(error);
            else resolve();
        };
        cancel = () => {
            finish(new Error("Transform cache transaction cancelled"));
            abortTransaction(tx);
        };
        const timer =
            timeoutMs === undefined
                ? undefined
                : setTimeout(() => {
                      finish(new Error("Transform cache transaction timed out"));
                      abortTransaction(tx);
                  }, timeoutMs);
        current.cancel.add(cancel);
        tx.oncomplete = () => finish();
        tx.onabort = tx.onerror = () => finish(tx.error ?? new Error("Transform cache transaction aborted"));
    });
    try {
        const [result] = await Promise.all([action(tx), done]);
        return result;
    } catch (error) {
        cancel();
        throw error;
    }
}

function validMeta(meta: Meta | undefined): meta is Meta {
    return (
        !!meta &&
        meta.format === FORMAT &&
        Number.isSafeInteger(meta.count) &&
        meta.count >= 0 &&
        meta.count <= MAX_ENTRIES &&
        Number.isSafeInteger(meta.bytes) &&
        meta.bytes >= 0 &&
        meta.bytes <= MAX_BYTES
    );
}

async function fencedMeta(current: Session, tx: IDBTransaction): Promise<Meta> {
    const meta: Meta | undefined = await requestValue(tx.objectStore("meta").get(META_KEY));
    if (session !== current || !validMeta(meta)) {
        throw new Error("Transform cache format fence changed");
    }
    return meta;
}

function subtractRow(meta: Meta, row: DiskRow): void {
    meta.count -= 1;
    meta.bytes -= sizeOf(row.identity, row, row.message);
}

async function deleteRows(meta: Meta, request: IDBRequest<IDBCursorWithValue | null>): Promise<void> {
    await visitCursor(request, (cursor) => {
        subtractRow(meta, cursor.value);
        cursor.delete();
        return true;
    });
}

/** Epoch eviction and row accounting commit together, including epochs with no remaining rows. */
async function retainEpoch(tx: IDBTransaction, meta: Meta, epoch: string): Promise<void> {
    const directory = tx.objectStore("meta");
    // At most four epochs plus accounting fit in this store; a secondary index adds needless upgrade work.
    const records: (Meta | EpochMeta)[] = await requestValue(directory.getAll());
    const epochs = records.filter((record): record is EpochMeta => "epoch" in record).sort((a, b) => a.used - b.used);
    for (const retained of epochs) used = Math.max(used, retained.used);
    directory.put({ epoch, used: nextUsed() } satisfies EpochMeta, epochKey(epoch));
    const others = epochs.filter((retained) => retained.epoch !== epoch);
    while (others.length >= MAX_EPOCHS) {
        const oldest = others.shift()!;
        await deleteRows(meta, tx.objectStore("entries").index("epoch").openCursor(oldest.epoch));
        directory.delete(epochKey(oldest.epoch));
    }
}

async function startPersistence(current: Session): Promise<void> {
    const db = await openDatabase(current);
    if (session !== current) {
        db.close();
        return;
    }
    current.db = db;
    await transaction(
        current,
        "readwrite",
        async (tx) => {
            const store = tx.objectStore("meta");
            let meta: Meta | undefined = await requestValue(store.get(META_KEY));
            if (!validMeta(meta)) {
                tx.objectStore("entries").clear();
                store.clear();
                meta = { format: FORMAT, count: 0, bytes: 0 };
            }
            await retainEpoch(tx, meta, current.epoch);
            store.put(meta, META_KEY);
        },
        TIMEOUT_MS,
    );
    const hydration = current.hydration;
    if (hydration) {
        const rows = await transaction(
            current,
            "readonly",
            async (tx) => {
                await fencedMeta(current, tx);
                // Another tab may evict this epoch after initialization but before this read.
                if (!(await requestValue(tx.objectStore("meta").get(epochKey(current.epoch))))) return [];
                const rows: DiskRow[] = [];
                let readBytes = 0;
                // The epoch index bounds the scan to this namespace; global accounting bounds its size.
                await visitCursor(tx.objectStore("entries").index("epoch").openCursor(current.epoch), (cursor) => {
                    const row = cursor.value as DiskRow;
                    const size = sizeOf(row.identity, row, row.message);
                    if (rows.length >= MAX_ENTRIES || readBytes + size > MAX_BYTES) return false;
                    rows.push(row);
                    readBytes += size;
                    return rows.length < MAX_ENTRIES && readBytes < MAX_BYTES;
                });
                return rows.sort((a, b) => b.used - a.used);
            },
            TIMEOUT_MS,
        );
        if (session !== current) return;
        if (current.hydration === hydration) {
            const admitted: [string, Entry][] = [];
            for (const row of rows) {
                used = Math.max(used, row.used);
                if (
                    hydration.touched.has(row.identity) ||
                    hydration.dropped.has(row.message) ||
                    entries.has(row.identity)
                )
                    continue;
                const size = sizeOf(row.identity, row, row.message);
                if (entries.size + admitted.length >= MAX_ENTRIES || bytes + size > MAX_BYTES) {
                    queueOperation(row.identity, { kind: "delete" });
                    continue;
                }
                admitted.push([
                    row.identity,
                    {
                        key: row.key,
                        source: row.source,
                        text: row.text,
                        message: row.message,
                        version: Symbol(),
                        bytes: size,
                        persist: true,
                    },
                ]);
                bytes += size;
            }
            // Most recent disk rows were selected first, but all live entries stay more recent than them.
            const live = [...entries];
            entries.clear();
            for (const [identity, entry] of admitted.reverse()) entries.set(identity, entry);
            for (const [identity, entry] of live) entries.set(identity, entry);
            current.hydration = undefined;
        }
    }
    if (session !== current) return;
    current.ready = true;
    scheduleFlush(current);
}

function visitCursor(
    request: IDBRequest<IDBCursorWithValue | null>,
    visit: (cursor: IDBCursorWithValue) => boolean,
): Promise<void> {
    return new Promise((resolve, reject) => {
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                resolve();
                return;
            }
            try {
                if (visit(cursor)) cursor.continue();
                else resolve();
            } catch (error) {
                reject(error);
            }
        };
    });
}

function queueOperation(identity: string, operation: Operation): void {
    const current = session;
    if (!current) return;
    if (operation.kind === "touch") {
        const pending = current.pending.get(identity);
        if (pending?.kind === "delete") return;
        if (pending?.kind === "put") {
            if (pending.row.key === operation.key && pending.row.source === operation.source)
                pending.row.used = operation.used;
            return;
        }
    }
    current.pending.set(identity, operation);
    scheduleFlush(current);
}

function scheduleFlush(current: Session): void {
    if (!current.ready || current.flushing || (!current.clear && !current.pending.size && !current.messages.size))
        return;
    current.flushing = true;
    void Promise.resolve()
        .then(() => flush(current))
        .catch((error) => failPersistence(current, error))
        .finally(() => {
            current.flushing = false;
            if (session === current) scheduleFlush(current);
        });
}

async function flush(current: Session): Promise<void> {
    if (session !== current) return;
    const operations = current.pending;
    const messages = current.messages;
    const clear = current.clear;
    current.pending = new Map();
    current.messages = new Set();
    current.clear = false;
    // Writes can include a large eviction pass or wait behind another tab's writer. Like bootCache,
    // only opening/initial reads have a deadline; write errors/aborts still disable persistence.
    await transaction(current, "readwrite", async (tx) => {
        const meta = await fencedMeta(current, tx);
        const store = tx.objectStore("entries");
        const epoch: EpochMeta | undefined = await requestValue(tx.objectStore("meta").get(epochKey(current.epoch)));
        // Missing metadata means eviction, not failure. Only a confirmed put recreates an evicted epoch.
        if (!epoch && ![...operations.values()].some((operation) => operation.kind === "put")) return;
        let changed = clear || messages.size > 0;
        if (clear) await deleteRows(meta, store.index("epoch").openCursor(current.epoch));
        for (const message of messages) {
            await deleteRows(meta, store.index("message").openCursor([current.epoch, message]));
        }
        for (const [identity, operation] of operations) {
            const key = [current.epoch, identity];
            const before: DiskRow | undefined = await requestValue(store.get(key));
            if (operation.kind === "touch") {
                if (before?.key === operation.key && before.source === operation.source) {
                    changed = true;
                    // Explicit fields keep effects and any unrelated data out of the mirror.
                    store.put({
                        identity,
                        key: before.key,
                        source: before.source,
                        text: before.text,
                        message: before.message,
                        epoch: current.epoch,
                        used: Math.max(before.used, operation.used),
                    } satisfies DiskRow);
                }
                continue;
            }
            if (before) {
                changed = true;
                subtractRow(meta, before);
                store.delete(key);
            }
            if (operation.kind === "put") {
                const size = sizeOf(identity, operation.row, operation.row.message);
                if (size <= MAX_BYTES) {
                    changed = true;
                    store.put(operation.row);
                    meta.count += 1;
                    meta.bytes += size;
                }
            }
        }
        if (!changed) return;
        await retainEpoch(tx, meta, current.epoch);
        if (meta.count > MAX_ENTRIES || meta.bytes > MAX_BYTES) {
            await visitCursor(store.index("used").openCursor(), (cursor) => {
                subtractRow(meta, cursor.value);
                cursor.delete();
                return meta.count > MAX_ENTRIES || meta.bytes > MAX_BYTES;
            });
        }
        tx.objectStore("meta").put(meta, META_KEY);
    });
}
