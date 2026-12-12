import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import { ASSET_GRACE_DEFAULT_DAYS, ASSET_LEASE_MS, ASSET_LIST_CAP } from "../../../shared/assetLifecycle.ts";
import type {
    AssetLifecycleReport,
    AssetOwnerKind,
    AssetRunIdentity,
    AssetSweepRequest,
    AssetSweepResult,
} from "../../../shared/assetLifecycle.ts";
import { CHECKPOINT_MEMORY_FIELD } from "../../../shared/chatCheckpoints.ts";
import type { BackupSnapshotInfo } from "../../../shared/resources.ts";
import { MEMORY_RECORD_KINDS } from "../../../shared/structuredMemory.ts";
import { UPSTREAM_EXPORT_STAGED_TTL_MS } from "../../../shared/upstreamExportReport.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { assetLeased, inlayClaimed, withAssetLocks } from "../http/assetLeases.ts";
import { assetVerification } from "../http/assetVerification.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import type { ResourceKind } from "./kinds.ts";
import { freeBytes, type DiskStatfs } from "../http/diskSpace.ts";
import { listAssetFiles } from "../routes/backups.ts";
import { createExportHolds, type ExportHolds } from "../routes/backupsUpstreamExport.ts";
import { validHistoryDependencies } from "./chatHistoryStore.ts";
import type { ChatHistoryReferenceChunk, ChatHistoryReferenceSource, ChatHistoryStore } from "./chatHistoryStore.ts";
import { mkdirDurableSync } from "./durableWrite.ts";
import type { ResourceStore } from "./resourceStore.ts";
import type { SnapshotManager } from "./snapshots.ts";
import { collectUpstreamAssetReferences, decodeNestedAssetJson } from "./upstream/assetReferences.ts";

/**
 * Retention graph and user-started fail-closed sweep: live resource text, chat metadata/messages, reroll payloads,
 * all memory records, pages named by checkpoints (including memory manifests/chunks), the chat history's pages,
 * capture previews and field names, every retained snapshot, export holds, recent-use leases, and young files.
 * Inlay records retain their assets even when no root's text names their ids.
 * Inlay-id claims protect metadata handed out for reuse; a changed revision disqualifies a deletion candidate.
 *
 * The recognizer walks decoded JSON strings and keys, or scalar text. String values share the upstream
 * collector's two-layer nested object/array decoding bound along each path; only strings with a backslash
 * need decoding to reveal hidden references. Structural memory chunk row parsing does not use that bound.
 * It keeps bounded UTF-8 tails after assets/, and after valid UTF-8 prefixes of either-case hex
 * /api/asset/ and /sw/img/ URLs.
 * A disk name is retained by any tail starting with that name. Inlay ids retain their decoded spelling.
 * SQL content filters admit assets/, /api/asset/, /sw/img/, {{inlay, and (for JSON) any \\u or \\/
 * escape. This is a superset: an escaped spelling of a needle must contain one of those escapes.
 * Only selected JSON is parsed; structural fields/manifests and memory chunk envelopes are unfiltered.
 * Every chat history page is read with that filter and no manifest classification: a selected page is
 * walked, and so is each string element of a top-level array that parses as JSON (a memory chunk's rows).
 *
 * Missing live tables, invalid snapshot schema groups, unreadable roots or selected JSON, missing or
 * malformed memory pages, a chat history that is unavailable or fails a read, unsettled exports, an
 * epoch change, and aborts make a run incomplete. A lifecycle given no chat history reads none.
 * The separate WAL ledger holds unreferenced(key,since,bytes), orphanInlays(id,since,revision), snapshotIndexed,
 * snapshotRefs, snapshotInlays, and a recognizer version. An absent or changed version clears all three
 * snapshot index tables atomically at open. Reports stay in memory. A fresh complete scan is required to sweep.
 * Complete scans update since stamps: insert once, restart orphan maturity on a changed or unknown
 * revision, update bytes, and remove stamps for referenced or vanished records/files. A real sweep also
 * clears stamps for live references and replaced inlays.
 * Snapshot indexes persist independently of completeness; failed indexes are retried, and rotated snapshots
 * lose their index.
 * The in-memory { runId, epoch, writeCount } records the process-local identity at run start, and the
 * chat history's writeCount is taken beside it.
 *
 * Each small keyset chunk reads committed state on a per-run read-only connection, without a
 * transaction across an await or an exclusive lock across the mark. A reference moved from an unread
 * row to an already-read row can be missed for this run and acquire a since stamp; a later complete
 * run seeing it removes that stamp. The starting writeCounts remain the baselines for a deletion recheck.
 * The chat history is read in the same rowid-windowed chunks on its own connection, where each capture
 * commits within one synchronous call; a capture written after its chunk was read moves its writeCount.
 */

const DAY_MS = 86_400_000;
const NEEDLES = ["assets/", "/api/asset/", "/sw/img/", "{{inlay"];
const JSON_NEEDLES = [...NEEDLES, "\\u", "\\/", '"dependencies"'];
const SNAPSHOT_RECOGNIZER_VERSION = "1";
/** Required live roots; older snapshots may omit either table. Neither has a title column. */
const ADDITIONAL_JSON_ROOTS = [
    ["memory_chapters", "data"],
    ["chatRerollAttempts", "payload"],
] as const;
const MEMORY_TABLES = [
    "memory_pages",
    "memory_events",
    "memory_threads",
    "memory_runs",
    "memory_facts",
    "memory_staged_pages",
    "memory_staged_events",
    "memory_staged_threads",
    "memory_staged_runs",
    "memory_staged_facts",
];
const CHECKPOINT_TABLES = ["chatCheckpoints", "checkpointPages", "checkpointPageRefs"];
/** Chat history sources for the filtered mark and re-mark, paired with their metrics names. */
const HISTORY_SOURCES: readonly (readonly [ChatHistoryReferenceSource, string])[] = [
    ["pages", "historyPages"],
    ["previews", "historyCaptures.preview"],
    ["fields", "historyCaptures.fields"],
];
type AssetReportContent = Omit<AssetLifecycleReport, "version">;

/** Receives recognized asset-name tails and inlay IDs from decoded text or JSON. */
export type AssetReferenceSink = { tail(value: string): void; inlay(id: string): void };

/** Cut before an invalid or incomplete UTF-8 code point, retaining the valid prefix. */
function utf8Prefix(bytes: Uint8Array): string {
    let end = 0;
    while (end < bytes.length) {
        const first = bytes[end];
        const width =
            first < 0x80
                ? 1
                : first >= 0xc2 && first <= 0xdf
                  ? 2
                  : first >= 0xe0 && first <= 0xef
                    ? 3
                    : first >= 0xf0 && first <= 0xf4
                      ? 4
                      : 0;
        if (!width || end + width > bytes.length) {
            break;
        }
        const second = bytes[end + 1];
        if (
            width > 1 &&
            (second < 0x80 ||
                second > 0xbf ||
                (first === 0xe0 && second < 0xa0) ||
                (first === 0xed && second > 0x9f) ||
                (first === 0xf0 && second < 0x90) ||
                (first === 0xf4 && second > 0x8f))
        ) {
            break;
        }
        let valid = true;
        for (let i = 2; i < width; i++) {
            if (bytes[end + i] < 0x80 || bytes[end + i] > 0xbf) {
                valid = false;
            }
        }
        if (!valid) {
            break;
        }
        end += width;
    }
    return Buffer.from(bytes.subarray(0, end)).toString("utf8");
}

/** Pure retention recognizer over decoded text; tails use the storage codec's UTF-8 identity. */
export function recognize(value: string, sink: AssetReferenceSink): void {
    let from = 0;
    for (;;) {
        const index = value.indexOf("assets/", from);
        if (index < 0) {
            break;
        }
        from = index + 7;
        sink.tail(utf8Prefix(Buffer.from(value.slice(from, from + 255), "utf8").subarray(0, 255)));
    }
    for (const prefix of ["/api/asset/", "/sw/img/"]) {
        let from = 0;
        for (;;) {
            const index = value.indexOf(prefix, from);
            if (index < 0) {
                break;
            }
            from = index + prefix.length;
            // Bound before matching/allocating, even when untrusted text contains a huge hex run.
            const hex = /^[0-9a-fA-F]*/.exec(value.slice(from, from + 2 * (255 + 7)))![0];
            const decoded = utf8Prefix(Buffer.from(hex.slice(0, hex.length - (hex.length % 2)), "hex"));
            if (decoded.startsWith("assets/")) {
                sink.tail(decoded.slice(7));
            }
        }
    }
    // Cache forward-only suffix searches so failed openings cannot rescan a long capture.
    const openings = /{{(?:inlay|inlayed|inlayeddata)::/g;
    const lineTerminators = /[\n\r\u2028\u2029]/g;
    let nextClose = -1;
    let nextLineTerminator = -1;
    while (openings.exec(value)) {
        const start = openings.lastIndex;
        // The capture must consume at least one character before its closing braces.
        if (nextClose < start + 1) {
            nextClose = value.indexOf("}}", start + 1);
            if (nextClose < 0) {
                break;
            }
        }
        if (nextLineTerminator < start) {
            lineTerminators.lastIndex = start;
            nextLineTerminator = lineTerminators.exec(value)?.index ?? value.length;
        }
        if (nextLineTerminator < nextClose) {
            continue;
        }
        sink.inlay(value.slice(start, nextClose));
        openings.lastIndex = nextClose + 2;
    }
}

/** Iterative JSON/key walk with at most two nested string decodes along each value's path. */
export function walkJson(value: unknown, sink: AssetReferenceSink): void {
    const pending = [{ value, jsonDepth: 0 }];
    while (pending.length) {
        const { value: item, jsonDepth } = pending.pop()!;
        if (typeof item === "string") {
            recognize(item, sink);
            // Without escapes the raw substring recognizer already sees every reference.
            if (item.includes("\\")) {
                const decoded = decodeNestedAssetJson(item, jsonDepth);
                if (decoded !== undefined) pending.push({ value: decoded, jsonDepth: jsonDepth + 1 });
            }
        } else if (Array.isArray(item)) {
            for (const child of item) {
                pending.push({ value: child, jsonDepth });
            }
        } else if (item !== null && typeof item === "object") {
            for (const [key, child] of Object.entries(item)) {
                recognize(key, sink);
                pending.push({ value: child, jsonDepth });
            }
        }
    }
}

/**
 * Walks stored JSON text, then each string element of a top-level array that is valid JSON: checkpoint
 * and chat history memory chunks serialize each row once more. Other arrays can hold prose beginning with
 * braces or brackets; such an element was already recognized as plain text. An element without a needle
 * or escape cannot decode to a reference, so it is not parsed.
 */
function walkStoredJson(text: string, sink: AssetReferenceSink): void {
    const value: unknown = JSON.parse(text);
    walkJson(value, sink);
    if (isPlainObject(value) && validHistoryDependencies(value.dependencies)) {
        for (const id of Object.keys(value.dependencies.inlays)) sink.inlay(id);
    }
    if (Array.isArray(value)) {
        for (const child of value) {
            if (typeof child === "string" && selectedJson(child)) {
                let nested: unknown;
                try {
                    nested = JSON.parse(child);
                } catch {
                    continue;
                }
                walkJson(nested, sink);
            }
        }
    }
}

function contentFilter(column: string, json = true): string {
    return (json ? JSON_NEEDLES : NEEDLES).map((needle) => `instr(${column}, '${needle}') > 0`).join(" OR ");
}
function selectedJson(text: string): boolean {
    return JSON_NEEDLES.some((needle) => text.includes(needle));
}
function matches(tails: readonly string[], name: string): boolean {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid] < name) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return tails[lo]?.startsWith(name) ?? false;
}
function normalizedKey(key: string): string {
    return Buffer.from(key, "utf8").toString("utf8");
}

/** ResourceStore's full token: rowid is resources.seq, so recreation cannot reuse a scanned revision. */
function scannedResourceRevision(epoch: string, seq: number, revision: number): string {
    return `${epoch}:${seq}:${revision}`;
}

/** The chat history as the mark and the re-check read it. */
type HistoryRoot = Pick<
    ChatHistoryStore,
    "readReferenceChunk" | "writeCount" | "unavailableReason" | "captureFlightActive"
>;
/** The reason a refused history read makes a run incomplete or a re-check fail. */
function historyRefusal(
    history: HistoryRoot,
    table: string,
    refusal: Exclude<ChatHistoryReferenceChunk, { outcome: "ok" }>,
): string {
    return refusal.outcome === "unavailable"
        ? `chat history: ${history.unavailableReason() ?? "unavailable"}`
        : `chat history: ${table}: ${refusal.error}`;
}

type Owner = { kind: AssetOwnerKind; id: string; name: string; keys: Set<string> };
type Roots = {
    tails: Set<string>;
    ids: Set<string>;
    owners: Map<string, Owner>;
    inlays: Map<string, { asset: string | null; revision: string }>;
    inlayCharacters: Map<string, Set<string>>;
};
function roots(): Roots {
    return { tails: new Set(), ids: new Set(), owners: new Map(), inlays: new Map(), inlayCharacters: new Map() };
}
function ownerFor(root: Roots, kind: AssetOwnerKind, id: string, name = ""): Owner {
    const identity = JSON.stringify([kind, id]);
    let owner = root.owners.get(identity);
    if (!owner) {
        owner = { kind, id, name, keys: new Set() };
        root.owners.set(identity, owner);
    }
    if (name) {
        owner.name = name;
    }
    return owner;
}
function attribute(
    root: Roots,
    kind: string,
    id: string,
    value: unknown,
    characterName: (id: string) => string | undefined,
) {
    const add = (
        ownerKind: AssetOwnerKind,
        item: unknown,
        index: number,
        field: string,
        recordId?: string,
        ownerName?: string,
    ) => {
        if (!isPlainObject(item)) {
            return;
        }
        const owner = ownerFor(
            root,
            ownerKind,
            recordId ?? (typeof item.id === "string" ? item.id : `${ownerKind}:${index}`),
            ownerName ?? (typeof item.name === "string" ? item.name : ""),
        );
        const db = field === "customBackground" ? { customBackground: item.customBackground } : { [field]: [item] };
        for (const ref of collectUpstreamAssetReferences(db)) {
            owner.keys.add(normalizedKey(ref.key));
        }
    };
    if (kind === "characters") {
        add("character", value, 0, "characters", id);
    } else if (kind === "characterVersions") {
        if (!isPlainObject(value) || typeof value.characterId !== "string" || !isPlainObject(value.card)) return;
        const name = characterName(value.characterId);
        if (name !== undefined) add("character", value.card, 0, "characters", value.characterId, name);
    } else if (kind === "ui") {
        add("settings", value, 0, "customBackground", id);
    } else {
        const mapping: Record<string, [AssetOwnerKind, string]> = {
            modules: ["module", "modules"],
            personas: ["persona", "personas"],
            presets: ["preset", "botPresets"],
            characterOrder: ["folder", "characterOrder"],
        };
        const entry = mapping[kind];
        if (entry && Array.isArray(value)) {
            value.forEach((item, index) => add(entry[0], item, index, entry[1]));
        }
    }
}

/** Row selection counts and elapsed timings of the latest retention scan. */
export type AssetScanMetrics = {
    tables: Record<string, { read: number; selected: number }>;
    liveScanMs: number;
    snapshotIndexMs: number;
    longestChunkMs: number;
    totalMs: number;
};
/** A sweep cannot start because its activity, scan, epoch, or uptime prerequisites do not hold. */
export class AssetSweepConflict extends Error {}
/** Synchronous-turn, retained-root recheck, batch, and total timings of the latest sweep. */
export type AssetSweepMetrics = {
    longestSynchronousTurnMs: number;
    remarks: { kind: "full" | "narrowed"; ms: number }[];
    batches: number;
    totalMs: number;
};
/** Retention clocks, maturity, scheduling, bounded work, disk probing, and export-wait controls. */
export type AssetLifecycleOptions = {
    /** Maximum selected live and history rows for a full re-mark. Defaults to zero. */
    fullRemarkMaxRows?: number;
    /** May lower the production maximum of 50, never raise it. */
    sweepBatchSize?: number;
    wallClock?: () => number;
    monoClock?: () => number;
    clockOffsetMs?: number;
    graceDays?: number;
    graceMs?: number;
    /** Scheduled ticks reclaim only after a complete scan and deletion-time reference checks. */
    autoSweep?: boolean;
    autoReclaimGraceMs?: number;
    firstScanDelayMs?: number;
    intervalMs?: number;
    statfs?: DiskStatfs;
    chunkSize?: number;
    /** Awaited after each synchronous chunk; the signal also interrupts a held hook on shutdown. */
    betweenChunks?: (signal: AbortSignal) => void | Promise<void>;
    exportWaitMs?: number;
};
/** Retention reports, candidate admission, scan/sweep work, metrics, and shutdown lifecycle. */
export type AssetLifecycle = ReturnType<typeof createAssetLifecycle>;

/** Keep the live store and its snapshots usable if the derived ledger cannot be initialized. */
function openLedger(file: string) {
    let db: DatabaseSync | undefined;
    try {
        mkdirDurableSync(path.dirname(file));
        db = new DatabaseSync(file);
        return prepareLedger(db);
    } catch (error) {
        db?.close();
        console.warn("[Server] Asset ledger unavailable. Asset cleanup disabled:", error);
        return null;
    }
}

function prepareLedger(ledger: DatabaseSync) {
    function transaction(body: () => void) {
        ledger.exec("BEGIN");
        try {
            body();
            ledger.exec("COMMIT");
        } catch (error) {
            ledger.exec("ROLLBACK");
            throw error;
        }
    }
    // Older ledgers can still contain the unused failedImports table.
    ledger.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS unreferenced (key TEXT PRIMARY KEY, since REAL NOT NULL, bytes INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS orphanInlays (id TEXT PRIMARY KEY, since REAL NOT NULL, revision TEXT);
        CREATE TABLE IF NOT EXISTS snapshotIndexed (snapshotId TEXT PRIMARY KEY, indexedAt REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS snapshotRefs (snapshotId TEXT NOT NULL, tail TEXT NOT NULL, PRIMARY KEY (snapshotId, tail));
        CREATE TABLE IF NOT EXISTS snapshotInlays (snapshotId TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (snapshotId, id));
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        DROP TABLE IF EXISTS runs;`);
    transaction(() => {
        const version = ledger.prepare("SELECT value FROM metadata WHERE key = 'snapshotRecognizerVersion'").get();
        if (version?.value === SNAPSHOT_RECOGNIZER_VERSION) return;
        ledger.exec("DELETE FROM snapshotIndexed; DELETE FROM snapshotRefs; DELETE FROM snapshotInlays;");
        ledger
            .prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('snapshotRecognizerVersion', ?)")
            .run(SNAPSHOT_RECOGNIZER_VERSION);
    });
    if (
        !ledger
            .prepare("PRAGMA table_info(orphanInlays)")
            .all()
            .some((column) => column.name === "revision")
    ) {
        ledger.exec("ALTER TABLE orphanInlays ADD COLUMN revision TEXT");
    }
    const selectSnapshotReferences = ledger.prepare("SELECT tail FROM snapshotRefs WHERE snapshotId = ?");
    const selectSnapshotInlays = ledger.prepare("SELECT id FROM snapshotInlays WHERE snapshotId = ?");
    const selectSnapshotIndex = ledger.prepare("SELECT 1 FROM snapshotIndexed WHERE snapshotId = ?");
    const selectSnapshotIndexes = ledger.prepare("SELECT snapshotId FROM snapshotIndexed");
    const insertSnapshotReference = ledger.prepare("INSERT INTO snapshotRefs (snapshotId, tail) VALUES (?, ?)");
    const insertSnapshotInlay = ledger.prepare("INSERT INTO snapshotInlays (snapshotId, id) VALUES (?, ?)");
    const insertSnapshotIndex = ledger.prepare("INSERT INTO snapshotIndexed (snapshotId, indexedAt) VALUES (?, ?)");
    const selectUnreferencedKeys = ledger.prepare("SELECT key FROM unreferenced");
    const selectUnreferencedSince = ledger.prepare("SELECT key, since FROM unreferenced");
    const insertUnreferenced = ledger.prepare(
        "INSERT INTO unreferenced (key, since, bytes) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET bytes = excluded.bytes",
    );
    const deleteUnreferenced = ledger.prepare("DELETE FROM unreferenced WHERE key = ?");
    const selectOrphanIds = ledger.prepare("SELECT id FROM orphanInlays");
    const selectOrphanSince = ledger.prepare("SELECT id, since FROM orphanInlays");
    const insertOrphanInlay = ledger.prepare(`
        INSERT INTO orphanInlays (id, since, revision) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET since = excluded.since, revision = excluded.revision
        WHERE orphanInlays.revision IS NOT excluded.revision`);
    const deleteOrphanInlay = ledger.prepare("DELETE FROM orphanInlays WHERE id = ?");
    const deleteSnapshotIndex = [
        ledger.prepare("DELETE FROM snapshotRefs WHERE snapshotId = ?"),
        ledger.prepare("DELETE FROM snapshotInlays WHERE snapshotId = ?"),
        ledger.prepare("DELETE FROM snapshotIndexed WHERE snapshotId = ?"),
    ];
    return {
        close: () => ledger.close(),
        transaction,
        selectSnapshotReferences,
        selectSnapshotInlays,
        selectSnapshotIndex,
        selectSnapshotIndexes,
        deleteSnapshotIndex,
        indexSnapshot(snapshotId: string, root: Roots, now: number) {
            transaction(() => {
                for (const tail of root.tails) insertSnapshotReference.run(snapshotId, tail);
                for (const id of root.ids) insertSnapshotInlay.run(snapshotId, id);
                insertSnapshotIndex.run(snapshotId, now);
            });
        },
        selectUnreferencedKeys,
        selectUnreferencedSince,
        insertUnreferenced,
        deleteUnreferenced,
        selectOrphanIds,
        selectOrphanSince,
        insertOrphanInlay,
        deleteOrphanInlay,
    };
}

/**
 * Opens the retention ledger and builds a scan/sweep service for one live store and its snapshots.
 * start schedules scans and reference-checked reclamation after grace. beginShutdown aborts current
 * work and stops scheduling; close waits for scan/sweep settlement before closing the ledger.
 */
export function createAssetLifecycle(
    options: AssetLifecycleOptions & {
        savePath: string;
        store: ResourceStore;
        snapshots: SnapshotManager;
        exportHolds?: ExportHolds;
        thumbnails?: { removeKey(key: string): Promise<unknown> };
        inlaysKind?: ResourceKind;
        /** Its captures join the live root; omitted, no history is read. */
        history?: HistoryRoot;
    },
) {
    const { savePath, store, snapshots, history } = options;
    const holds = options.exportHolds ?? createExportHolds();
    const offset = options.clockOffsetMs ?? 0;
    const wallNow = () => (options.wallClock ?? Date.now)() + offset;
    const monoNow = () => (options.monoClock ?? (() => performance.now()))() + offset;
    const grace =
        options.graceMs ?? options.autoReclaimGraceMs ?? (options.graceDays ?? ASSET_GRACE_DEFAULT_DAYS) * DAY_MS;
    const autoGrace = options.autoReclaimGraceMs ?? grace;
    if (!Number.isFinite(autoGrace) || autoGrace < 0) throw new Error("Invalid automatic reclamation grace");
    let lastAutoSweep: AssetSweepResult | null = null;
    const chunkSize = options.chunkSize ?? 200;
    const sweepBatchSize = options.sweepBatchSize ?? 50;
    if (!Number.isSafeInteger(sweepBatchSize) || sweepBatchSize < 1 || sweepBatchSize > 50)
        throw new Error("Invalid asset sweep batch size");
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
        throw new Error("Invalid asset scan chunk size");
    }
    const dbPath = path.join(savePath, "data", "resources.sqlite");
    const ledger = openLedger(path.join(savePath, "data", "asset-lifecycle.sqlite"));
    let reportVersion = 0;
    let latest: AssetReportContent = {
        generatedAt: null,
        complete: false,
        reasons: [],
        running: false,
        disk: null,
        usage: { assetsOnDisk: 0, resourcesDb: 0, snapshots: 0, thumbnails: 0, staging: 0, unmanaged: 0 },
        referenced: { logicalBytes: 0, dedupedBytes: 0, savings: 0, count: 0 },
        unreferenced: { count: 0, bytes: 0, pastGrace: { count: 0, bytes: 0 }, candidates: [], total: 0 },
        orphanInlays: { count: 0, bytes: 0, records: [], total: 0 },
        owners: [],
        snapshots: [],
    };
    let identity: AssetRunIdentity | null = null;
    /** The chat history's writeCount at the start of the scan `identity` names. */
    let identityHistoryWrites = 0;
    let runId = 0;
    let active: Promise<AssetLifecycleReport> | null = null;
    let controller: AbortController | null = null;
    let closed = false;
    let closing: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let started = false;
    let sweepMetrics: AssetSweepMetrics | null = null;
    let sweepActive: Promise<AssetSweepResult> | null = null;
    let completedMono = 0;
    let liveSelectedRows = 0;
    let candidates = new Map<string, { key: string; bytes: number; since: number }>();
    let orphanCandidates = new Map<string, { asset: string | null; since: number; bytes: number; revision: string }>();

    const unregisterRemoved = snapshots.onRemoved((id) => {
        if (closed || !ledger) return;
        ledger.transaction(() => {
            for (const statement of ledger.deleteSnapshotIndex) statement.run(id);
        });
    });
    async function pause(signal: AbortSignal) {
        signal.throwIfAborted();
        await yieldImmediate(undefined, { signal });
        signal.throwIfAborted();
        if (options.betweenChunks) {
            await new Promise<void>((resolve, reject) => {
                const abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
                Promise.resolve()
                    .then(() => {
                        signal.throwIfAborted();
                        return options.betweenChunks!(signal);
                    })
                    .then(resolve, reject)
                    .finally(() => signal.removeEventListener("abort", abort));
            });
            signal.throwIfAborted();
        }
    }

    async function readRoots(
        file: string,
        snapshotId: string | null,
        signal: AbortSignal,
        reasons: string[],
        stats: AssetScanMetrics,
    ): Promise<Roots> {
        const root = roots();
        const epoch = store.epoch();
        const label = snapshotId ? `snapshot ${snapshotId}` : "live";
        signal.throwIfAborted();
        const db = new DatabaseSync(file, { readOnly: true });
        try {
            const tables = new Set(
                db
                    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
                    .all()
                    .map((row) => String(row.name)),
            );
            const inlineMeta = snapshotId && db.prepare("PRAGMA user_version").get()?.user_version === 3;
            const required = snapshotId
                ? ["resources", "chats", "messages", ...(inlineMeta ? [] : ["chatMetadata"])]
                : [
                      "resources",
                      "chats",
                      "chatMetadata",
                      "messages",
                      ...CHECKPOINT_TABLES,
                      ...MEMORY_TABLES,
                      ...ADDITIONAL_JSON_ROOTS.map(([table]) => table),
                  ];
            for (const table of required) {
                if (!tables.has(table)) {
                    reasons.push(`${label}: missing table ${table}`);
                }
            }
            const checkpointCount = CHECKPOINT_TABLES.filter((table) => tables.has(table)).length;
            if (snapshotId && checkpointCount > 0 && checkpointCount < 3) {
                reasons.push(`${label}: partial checkpoint table group`);
            }
            const fail = (table: string, row: unknown, error: unknown) =>
                reasons.push(`${label}: ${table} row ${String(row)}: ${String(error)}`);
            const sink = (characterId?: string): AssetReferenceSink => ({
                tail: (tail) => root.tails.add(tail),
                inlay: (id) => {
                    root.ids.add(id);
                    if (characterId) {
                        const characters = root.inlayCharacters.get(id) ?? new Set<string>();
                        characters.add(characterId);
                        root.inlayCharacters.set(id, characters);
                    }
                },
            });
            const parse = (table: string, row: unknown, text: unknown): unknown => {
                if (typeof text !== "string") {
                    throw new Error(`${table} row ${String(row)}: expected JSON text`);
                }
                return JSON.parse(text);
            };
            // Bound the rowid window BEFORE applying the content predicate. LIMIT on selected rows
            // alone could synchronously inspect millions of unselected messages in one turn.
            async function rows(
                table: string,
                columns: string,
                filter: string,
                visit: (row: Record<string, unknown>) => void,
            ) {
                if (!tables.has(table)) {
                    return;
                }
                const counts = (stats.tables[`${label}.${table}`] ??= { read: 0, selected: 0 });
                try {
                    const window = db.prepare(
                        `SELECT rowid AS scanRowid FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
                    );
                    const query = db.prepare(
                        `SELECT rowid AS scanRowid, ${columns} FROM ${table} WHERE rowid > ? AND rowid <= ? AND (${filter}) ORDER BY rowid`,
                    );
                    let after = 0;
                    for (;;) {
                        signal.throwIfAborted();
                        const start = monoNow();
                        const ids = window.all(after, chunkSize);
                        if (!ids.length) {
                            break;
                        }
                        const end = Number(ids[ids.length - 1].scanRowid);
                        const selected = query.all(after, end);
                        counts.read += ids.length;
                        counts.selected += selected.length;
                        for (const row of selected) {
                            try {
                                visit(row);
                            } catch (error) {
                                fail(table, row.scanRowid, error);
                            }
                        }
                        after = end;
                        stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - start);
                        await pause(signal);
                    }
                } catch (error) {
                    signal.throwIfAborted();
                    fail(table, "read", error);
                }
            }
            const chatCharacters = new Map<number, string>();
            await rows("chats", "seq, characterId", "1", (row) =>
                chatCharacters.set(Number(row.seq), String(row.characterId)),
            );
            // A live head can own snapshot assets even when its own row misses the content filter.
            const selectCharacterName =
                !snapshotId && tables.has("resources")
                    ? db.prepare(
                          "SELECT CASE json_type(data, '$.name') WHEN 'text' THEN json_extract(data, '$.name') END AS name " +
                              "FROM resources WHERE kind = 'characters' AND id = ?",
                      )
                    : undefined;
            const characterNames = new Map<string, string | undefined>();
            const characterName = (id: string) => {
                if (!characterNames.has(id)) {
                    const row = selectCharacterName?.get(id);
                    characterNames.set(id, row ? (typeof row.name === "string" ? row.name : "") : undefined);
                }
                return characterNames.get(id);
            };
            await rows(
                "resources",
                snapshotId ? "kind, id, data" : "kind, id, data, revision",
                `kind = 'inlays' OR ${contentFilter("data")}`,
                (row) => {
                    const value = parse("resources", row.scanRowid, row.data);
                    walkJson(value, sink());
                    if (!snapshotId) {
                        attribute(root, String(row.kind), String(row.id), value, characterName);
                        if (row.kind === "inlays") {
                            root.inlays.set(String(row.id), {
                                asset:
                                    isPlainObject(value) && typeof value.asset === "string"
                                        ? normalizedKey(value.asset)
                                        : null,
                                revision: scannedResourceRevision(epoch, Number(row.scanRowid), Number(row.revision)),
                            });
                        }
                    }
                },
            );
            // Older snapshots keep metadata on the chat row.
            const metadata = inlineMeta ? "chats" : "chatMetadata";
            await rows(metadata, inlineMeta ? "seq, meta" : "chatSeq AS seq, meta", contentFilter("meta"), (row) =>
                walkJson(parse(metadata, row.scanRowid, row.meta), sink(chatCharacters.get(Number(row.seq)))),
            );
            await rows("messages", "chatSeq, data", contentFilter("data"), (row) =>
                walkJson(parse("messages", row.scanRowid, row.data), sink(chatCharacters.get(Number(row.chatSeq)))),
            );
            for (const [table, column] of ADDITIONAL_JSON_ROOTS) {
                await rows(table, column, contentFilter(column), (row) =>
                    walkJson(parse(table, row.scanRowid, row[column]), sink()),
                );
            }
            for (const table of MEMORY_TABLES) {
                const titled = !table.endsWith("runs") && !table.endsWith("facts");
                await rows(
                    table,
                    titled ? "title, data" : "data",
                    contentFilter("data") + (titled ? ` OR ${contentFilter("title", false)}` : ""),
                    (row) => {
                        if (titled) {
                            recognize(String(row.title), sink());
                        }
                        if (selectedJson(String(row.data))) {
                            walkJson(parse(table, row.scanRowid, row.data), sink());
                        }
                    },
                );
            }
            if (checkpointCount === 3) {
                const named = new Set<string>();
                const manifests = new Set<string>();
                const chunks = new Set<string>();
                await rows("checkpointPageRefs", "hash", "1", (row) => named.add(String(row.hash)));
                await rows("chatCheckpoints", "fields", "1", (row) => {
                    const fields = parse("chatCheckpoints.fields", row.scanRowid, row.fields);
                    if (!isPlainObject(fields)) {
                        throw new Error("Invalid checkpoint fields");
                    }
                    if (Object.hasOwn(fields, CHECKPOINT_MEMORY_FIELD)) {
                        const hash = fields[CHECKPOINT_MEMORY_FIELD];
                        if (typeof hash !== "string") {
                            throw new Error("Invalid memory manifest hash");
                        }
                        manifests.add(hash);
                    }
                });
                await rows(
                    "chatCheckpoints",
                    "name, preview",
                    `${contentFilter("name", false)} OR ${contentFilter("preview")}`,
                    (row) => {
                        recognize(String(row.name), sink());
                        if (selectedJson(String(row.preview))) {
                            walkJson(parse("chatCheckpoints.preview", row.scanRowid, row.preview), sink());
                        }
                    },
                );
                // Hash lookup is structural: manifests must be read even when no text needle occurs.
                const page = db.prepare("SELECT text FROM checkpointPages WHERE hash = ?");
                const inspectPages = async (hashes: Set<string>, manifest: boolean) => {
                    const list = [...hashes];
                    for (let offset = 0; offset < list.length; offset += chunkSize) {
                        signal.throwIfAborted();
                        const start = monoNow();
                        for (const hash of list.slice(offset, offset + chunkSize)) {
                            try {
                                const row = page.get(hash);
                                const count = (stats.tables[`${label}.checkpointPages`] ??= { read: 0, selected: 0 });
                                count.read++;
                                count.selected++;
                                if (!row) {
                                    throw new Error("Missing checkpoint memory page");
                                }
                                const value = parse("checkpointPages", hash, row.text);
                                if (manifest) {
                                    if (
                                        !isPlainObject(value) ||
                                        !MEMORY_RECORD_KINDS.every(
                                            (kind) =>
                                                (kind === "facts" && value[kind] === undefined) ||
                                                (Array.isArray(value[kind]) &&
                                                    value[kind].every((item: unknown) => typeof item === "string")),
                                        )
                                    ) {
                                        throw new Error("Invalid memory manifest");
                                    }
                                    for (const kind of MEMORY_RECORD_KINDS) {
                                        for (const chunk of (value[kind] ?? []) as string[]) {
                                            chunks.add(chunk);
                                        }
                                    }
                                    walkJson(value, sink());
                                } else {
                                    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
                                        throw new Error("Invalid memory chunk");
                                    }
                                    for (const text of value as string[]) {
                                        if (selectedJson(text)) {
                                            walkJson(parse("checkpoint memory chunk", hash, text), sink());
                                        }
                                    }
                                }
                            } catch (error) {
                                fail("checkpointPages", hash, error);
                            }
                        }
                        stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - start);
                        await pause(signal);
                    }
                };
                await inspectPages(manifests, true);
                await inspectPages(chunks, false);
                // Ordinary pages are content-filtered only after memory pages have been classified.
                const ordinary = [...named].filter((hash) => !manifests.has(hash) && !chunks.has(hash));
                const ordinaryPage = db.prepare(
                    `SELECT text, (${contentFilter("text")}) AS selected FROM checkpointPages WHERE hash = ?`,
                );
                const counts = (stats.tables[`${label}.checkpointPages`] ??= { read: 0, selected: 0 });
                for (let offset = 0; offset < ordinary.length; offset += chunkSize) {
                    signal.throwIfAborted();
                    const start = monoNow();
                    for (const hash of ordinary.slice(offset, offset + chunkSize)) {
                        try {
                            const row = ordinaryPage.get(hash);
                            counts.read++;
                            if (!row) {
                                throw new Error("Missing named page");
                            }
                            if (row.selected) {
                                counts.selected++;
                                walkJson(parse("checkpointPages", hash, row.text), sink());
                            }
                        } catch (error) {
                            fail("checkpointPages", hash, error);
                        }
                    }
                    stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - start);
                    await pause(signal);
                }
            }
            signal.throwIfAborted();
            return root;
        } finally {
            db.close();
        }
    }

    /**
     * Adds the chat history's references to the live root, one window per turn. The first refused read
     * ends the history's part of the run with its reason; a page that is not JSON is a reason too.
     */
    async function readHistory(
        reader: HistoryRoot,
        root: Roots,
        signal: AbortSignal,
        reasons: string[],
        stats: AssetScanMetrics,
    ) {
        const sink: AssetReferenceSink = { tail: (tail) => root.tails.add(tail), inlay: (id) => root.ids.add(id) };
        for (const [kind, table] of HISTORY_SOURCES) {
            // A `live.` name, so the full re-mark's row cutoff counts these selections too.
            const counts = (stats.tables[`live.${table}`] ??= { read: 0, selected: 0 });
            let after = 0;
            for (;;) {
                signal.throwIfAborted();
                const start = monoNow();
                const chunk = reader.readReferenceChunk({
                    source: kind,
                    after,
                    limit: chunkSize,
                    needles: JSON_NEEDLES,
                });
                if (chunk.outcome !== "ok") {
                    reasons.push(historyRefusal(reader, table, chunk));
                    return;
                }
                if (chunk.last === null) {
                    break;
                }
                counts.read += chunk.read;
                counts.selected += chunk.rows.length;
                for (const row of chunk.rows) {
                    try {
                        walkStoredJson(row.text, sink);
                    } catch (error) {
                        reasons.push(`chat history: ${table} row ${row.rowid}: ${String(error)}`);
                    }
                }
                after = chunk.last;
                stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - start);
                await pause(signal);
            }
        }
    }

    async function sizeOf(file: string, recursive: boolean, signal: AbortSignal): Promise<number> {
        signal.throwIfAborted();
        const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") {
                return null;
            }
            throw error;
        });
        signal.throwIfAborted();
        if (!stat) {
            return 0;
        }
        if (stat.isFile()) {
            return stat.size;
        }
        if (!recursive || !stat.isDirectory()) {
            return 0;
        }
        const names = await fs.readdir(file);
        signal.throwIfAborted();
        let bytes = 0;
        for (const name of names) {
            bytes += await sizeOf(path.join(file, name), true, signal);
            signal.throwIfAborted();
        }
        return bytes;
    }

    function classify(
        ledger: ReturnType<typeof prepareLedger>,
        root: Roots,
        listed: BackupSnapshotInfo[],
        files: Awaited<ReturnType<typeof listAssetFiles>>["files"],
        held: Set<string>,
        now: number,
        reasons: string[],
        usage: AssetLifecycleReport["usage"],
        disk: AssetLifecycleReport["disk"],
    ): AssetReportContent {
        const liveTails = [...root.tails].sort();
        const allIds = new Set(root.ids);
        const indexed = new Map<string, string[]>();
        for (const snapshot of listed) {
            indexed.set(
                snapshot.id,
                ledger.selectSnapshotReferences
                    .all(snapshot.id)
                    .map((row) => String(row.tail))
                    .sort(),
            );
            for (const row of ledger.selectSnapshotInlays.all(snapshot.id)) {
                allIds.add(String(row.id));
            }
        }
        const snapshotReports = listed.map((snapshot) => ({
            ...snapshot,
            heldBytes: 0,
        }));
        const sizes = new Map(files.map((file) => [file.key, file.bytes]));
        const referenced = new Set<string>();
        const unreferenced: typeof files = [];
        function leased(key: string) {
            const fullPath = resolveStorageKey(savePath, key);
            return fullPath !== null && assetLeased(fullPath);
        }
        for (const file of files) {
            const name = file.key.slice(7);
            if (matches(liveTails, name) || held.has(file.key) || file.mtimeMs > now - grace || leased(file.key)) {
                referenced.add(file.key);
                continue;
            }
            const naming = snapshotReports.filter((snapshot) => matches(indexed.get(snapshot.id)!, name));
            if (naming.length) {
                referenced.add(file.key);
            } else {
                unreferenced.push(file);
            }
            if (naming.length === 1) {
                naming[0].heldBytes += file.bytes;
            }
        }
        const orphan = [...root.inlays].filter(([id]) => !allIds.has(id) && !inlayClaimed(id));
        if (!reasons.length) {
            const unreferencedKeys = new Set(unreferenced.map((file) => file.key));
            const orphanIds = new Set(orphan.map(([id]) => id));
            for (const row of ledger.selectUnreferencedKeys.all()) {
                if (!unreferencedKeys.has(String(row.key))) {
                    ledger.deleteUnreferenced.run(row.key);
                }
            }
            for (const file of unreferenced) {
                ledger.insertUnreferenced.run(file.key, now, file.bytes);
            }
            for (const row of ledger.selectOrphanIds.all()) {
                if (!orphanIds.has(String(row.id))) {
                    ledger.deleteOrphanInlay.run(row.id);
                }
            }
            for (const [id, { revision }] of orphan) {
                ledger.insertOrphanInlay.run(id, now, revision);
            }
        }
        const since = new Map(ledger.selectUnreferencedSince.all().map((row) => [String(row.key), Number(row.since)]));
        const orphanSince = new Map(ledger.selectOrphanSince.all().map((row) => [String(row.id), Number(row.since)]));
        const classifiedCandidates = unreferenced
            .filter((file) => since.has(file.key) && since.get(file.key)! + grace <= now && file.mtimeMs <= now - grace)
            .map((file) => ({ key: file.key, bytes: file.bytes, since: since.get(file.key)! }));
        for (const [id, { asset }] of root.inlays) {
            if (asset === null) {
                continue;
            }
            const characters = root.inlayCharacters.get(id);
            if (characters?.size) {
                for (const character of characters) {
                    ownerFor(root, "character", character).keys.add(asset);
                }
            } else {
                ownerFor(root, "inlays", "inlays").keys.add(asset);
            }
        }
        const owned = new Set<string>();
        let logicalBytes = 0;
        const owners: AssetLifecycleReport["owners"] = [];
        for (const owner of root.owners.values()) {
            let bytes = 0;
            let count = 0;
            for (const key of owner.keys) {
                if (!referenced.has(key)) {
                    continue;
                }
                owned.add(key);
                bytes += sizes.get(key) ?? 0;
                count++;
            }
            if (count) {
                owners.push({ kind: owner.kind, id: owner.id, name: owner.name, bytes, count });
            }
            logicalBytes += bytes;
        }
        let dedupedBytes = 0;
        for (const key of referenced) {
            const bytes = sizes.get(key) ?? 0;
            dedupedBytes += bytes;
            if (!owned.has(key)) {
                logicalBytes += bytes;
            }
        }
        const orphanRecords = orphan.map(([id, { asset }]) => ({
            id,
            asset,
            bytes: asset === null ? 0 : (sizes.get(asset) ?? 0),
            since: orphanSince.get(id) ?? null,
        }));
        if (!reasons.length) {
            candidates = new Map(classifiedCandidates.map((item) => [item.key, item]));
            orphanCandidates = new Map(
                orphanRecords
                    .filter((item) => item.since !== null && item.since + grace <= now)
                    .map((item) => [
                        item.id,
                        {
                            asset: item.asset,
                            since: item.since!,
                            bytes: item.bytes,
                            revision: root.inlays.get(item.id)!.revision,
                        },
                    ]),
            );
        }
        return {
            generatedAt: now,
            complete: reasons.length === 0,
            reasons: [...reasons],
            running: false,
            disk,
            usage,
            referenced: { logicalBytes, dedupedBytes, savings: logicalBytes - dedupedBytes, count: referenced.size },
            unreferenced: {
                count: unreferenced.length,
                bytes: unreferenced.reduce((sum, file) => sum + file.bytes, 0),
                pastGrace: {
                    count: classifiedCandidates.length,
                    bytes: classifiedCandidates.reduce((sum, file) => sum + file.bytes, 0),
                },
                candidates: classifiedCandidates.slice(0, ASSET_LIST_CAP),
                total: classifiedCandidates.length,
            },
            orphanInlays: {
                count: orphan.length,
                bytes: orphanRecords.reduce((sum, record) => sum + record.bytes, 0),
                records: orphanRecords.slice(0, ASSET_LIST_CAP),
                total: orphan.length,
            },
            owners,
            snapshots: snapshotReports,
        };
    }

    async function run(signal: AbortSignal, runIdentity: AssetRunIdentity): Promise<AssetLifecycleReport> {
        if (!ledger) {
            latest = { ...latest, generatedAt: wallNow(), complete: false, reasons: ["Asset ledger unavailable"] };
            return { ...latest, version: ++reportVersion };
        }
        const { selectSnapshotIndex, indexSnapshot, transaction, selectSnapshotIndexes, deleteSnapshotIndex } = ledger;
        const start = monoNow();
        const reasons: string[] = [];
        const stats: AssetScanMetrics = {
            tables: {},
            liveScanMs: 0,
            snapshotIndexMs: 0,
            longestChunkMs: 0,
            totalMs: 0,
        };
        let root = roots();
        let inventory: Awaited<ReturnType<typeof listAssetFiles>> = { files: [], unmanaged: [] };
        let listed: BackupSnapshotInfo[] = [];
        let disk: AssetLifecycleReport["disk"] = null;
        const usage = { ...latest.usage };
        const attempted = new Set<string>();
        const indexed = (id: string) => !!selectSnapshotIndex.get(id);
        const list = () => {
            try {
                return snapshots.list();
            } catch (error) {
                reasons.push(`Snapshots could not be listed: ${String(error)}`);
                return [];
            }
        };
        async function indexSnapshots(items: BackupSnapshotInfo[]) {
            const start = monoNow();
            for (const snapshot of items) {
                signal.throwIfAborted();
                if (indexed(snapshot.id) || attempted.has(snapshot.id)) {
                    continue;
                }
                attempted.add(snapshot.id);
                const link = path.join(savePath, ".tmp", `asset-mark-${randomUUID()}.sqlite`);
                let operation = `Staging snapshot ${snapshot.id}`;
                try {
                    await fs.mkdir(path.dirname(link), { recursive: true });
                    signal.throwIfAborted();
                    const staged = await snapshots.stageCopy(snapshot.id, link);
                    signal.throwIfAborted();
                    if (!staged) {
                        continue;
                    }
                    const errors: string[] = [];
                    // Storage treats the "snapshot <id>:" prefix as evidence that the backup is unreadable.
                    operation = `snapshot ${snapshot.id}`;
                    const snapshotRoot = await readRoots(link, snapshot.id, signal, errors, stats);
                    operation = `Indexing snapshot ${snapshot.id}`;
                    signal.throwIfAborted();
                    reasons.push(...errors);
                    if (!errors.length) {
                        const start = monoNow();
                        // A staged link can outlive removal; never reinsert the removed root's index.
                        if (snapshots.resolve(snapshot.id) === null) continue;
                        indexSnapshot(snapshot.id, snapshotRoot, wallNow());
                        stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - start);
                    }
                } catch (error) {
                    signal.throwIfAborted();
                    reasons.push(`${operation}: ${String(error)}`);
                } finally {
                    await fs
                        .rm(link, { force: true })
                        .catch((error: unknown) =>
                            reasons.push(`Cleaning up link for snapshot ${snapshot.id}: ${String(error)}`),
                        );
                }
                signal.throwIfAborted();
            }
            stats.snapshotIndexMs += monoNow() - start;
        }
        try {
            const liveStart = monoNow();
            try {
                root = await readRoots(dbPath, null, signal, reasons, stats);
            } catch (error) {
                signal.throwIfAborted();
                reasons.push(`Live store: ${String(error)}`);
            }
            signal.throwIfAborted();
            if (history) {
                try {
                    await readHistory(history, root, signal, reasons, stats);
                } catch (error) {
                    signal.throwIfAborted();
                    reasons.push(`chat history: ${String(error)}`);
                }
                signal.throwIfAborted();
            }
            stats.liveScanMs = monoNow() - liveStart;
            listed = list();
            await indexSnapshots(listed);
            signal.throwIfAborted();
            try {
                inventory = await listAssetFiles(path.join(savePath, "assets"), signal);
            } catch (error) {
                signal.throwIfAborted();
                reasons.push(`Assets directory: ${String(error)}`);
            }
            signal.throwIfAborted();
            usage.assetsOnDisk = inventory.files.reduce((sum, file) => sum + file.bytes, 0);
            usage.unmanaged = inventory.unmanaged.reduce((sum, file) => sum + file.bytes, 0);
            for (const [kind, paths, recursive] of [
                ["resourcesDb", [dbPath, dbPath + "-wal", dbPath + "-shm"], false],
                ["thumbnails", [path.join(savePath, "cache", "thumbnails")], true],
                ["staging", [path.join(savePath, ".tmp")], true],
            ] as const) {
                try {
                    let size = 0;
                    for (const file of paths) {
                        size += await sizeOf(file, recursive, signal);
                        signal.throwIfAborted();
                    }
                    usage[kind] = size;
                } catch (error) {
                    signal.throwIfAborted();
                    reasons.push(`${kind} usage: ${String(error)}`);
                }
            }
            disk = await freeBytes(savePath, { statfs: options.statfs });
            signal.throwIfAborted();
            const deadline = monoNow() + (options.exportWaitMs ?? UPSTREAM_EXPORT_STAGED_TTL_MS);
            let rounds = 0;
            for (;;) {
                const settled = await holds.keySetsSettled(Math.max(0, deadline - monoNow()), signal);
                signal.throwIfAborted();
                // From this check through the ledger commit there is no await. New holds or
                // snapshots send us back through the bounded wait/index before classification.
                if (holds.hasPending() && settled && monoNow() < deadline) {
                    continue;
                }
                if (!settled || holds.hasPending()) {
                    reasons.push("Export key sets did not settle before the wait bound");
                }
                const held = new Set([...holds.heldAssetKeys()].map(normalizedKey));
                listed = list();
                const unseen = listed.filter((snapshot) => !indexed(snapshot.id) && !attempted.has(snapshot.id));
                if (unseen.length && rounds < 3) {
                    rounds++;
                    await indexSnapshots(unseen);
                    signal.throwIfAborted();
                    continue;
                }
                if (unseen.length) {
                    reasons.push("Snapshots continued appearing during the scan");
                }
                if (store.epoch() !== runIdentity.epoch) {
                    reasons.push("Store epoch changed during the scan");
                }
                usage.snapshots = listed.reduce((sum, snapshot) => sum + snapshot.size, 0);
                const finalStart = monoNow();
                transaction(() => {
                    const present = new Set(listed.map((snapshot) => snapshot.id));
                    for (const row of selectSnapshotIndexes.all()) {
                        if (!present.has(String(row.snapshotId))) {
                            for (const statement of deleteSnapshotIndex) {
                                statement.run(row.snapshotId);
                            }
                        }
                    }
                    latest = classify(ledger, root, listed, inventory.files, held, wallNow(), reasons, usage, disk);
                    reportVersion++;
                });
                stats.longestChunkMs = Math.max(stats.longestChunkMs, monoNow() - finalStart);
                break;
            }
        } catch (error) {
            reasons.push(signal.aborted ? "Scan aborted" : `Scan failed: ${String(error)}`);
            latest = { ...latest, generatedAt: wallNow(), complete: false, reasons, running: false, usage, disk };
            reportVersion++;
        }
        stats.totalMs = monoNow() - start;
        if (latest.complete) {
            completedMono = monoNow();
            liveSelectedRows = Object.entries(stats.tables)
                .filter(([name]) => name.startsWith("live."))
                .reduce((sum, [, counts]) => sum + counts.selected, 0);
        }
        return { ...latest, version: reportVersion };
    }

    /**
     * Recheck changed stores for the batch's keys and inlay ids in one synchronous turn. A full
     * re-mark checks both stores with the mark's general filters. Both paths use the same decoded
     * recognizer as the mark. A refused history read throws and skips the batch.
     */
    function remark(
        keys: string[],
        ids: string[],
        full: boolean,
        liveChanged = true,
        historyChanged = true,
    ): { tails: string[]; ids: Set<string> } {
        const tails = new Set<string>();
        const named = new Set<string>();
        const sink: AssetReferenceSink = { tail: (tail) => tails.add(tail), inlay: (id) => named.add(id) };
        const prefix = (value: string) => value.split(/["\\\u0000-\u001f]/, 1)[0];
        const needles = [...new Set([...keys.map(prefix), ...ids.map((id) => "::" + prefix(id))])];
        const lowerNeedles = keys.flatMap((key) => {
            const hex = Buffer.from(key, "utf8").toString("hex");
            return ["/api/asset/" + hex, "/sw/img/" + hex];
        });
        const visit = (text: string, json: boolean) => {
            // Candidate SQL and this parsing filter both retain JSON escape supersets. History
            // dependency manifests name inlays directly, so they always pass the parsing filter.
            if (
                !full &&
                !(json && (text.includes("\\u") || text.includes("\\/") || text.includes('"dependencies"'))) &&
                !needles.some((needle) => text.includes(needle))
            ) {
                const lowerText = lowerNeedles.length ? text.toLowerCase() : "";
                if (!lowerNeedles.some((needle) => lowerText.includes(needle))) return;
            }
            if (!json) return recognize(text, sink);
            walkStoredJson(text, sink);
        };
        if (full || liveChanged)
            store.readAssetReferenceText(
                { needles: full ? NEEDLES : needles, lowerNeedles: full ? [] : lowerNeedles },
                visit,
            );
        if (history && (full || historyChanged)) {
            for (const [kind, table] of HISTORY_SOURCES) {
                for (let after = 0; ;) {
                    const chunk = history.readReferenceChunk({
                        source: kind,
                        after,
                        limit: chunkSize,
                        needles: full
                            ? JSON_NEEDLES
                            : [...needles, ...lowerNeedles, "\\u", "\\/", '"dependencies"', "/api/asset/", "/sw/img/"],
                    });
                    if (chunk.outcome !== "ok") throw new Error(historyRefusal(history, table, chunk));
                    if (chunk.last === null) break;
                    for (const row of chunk.rows) visit(row.text, true);
                    after = chunk.last;
                }
            }
        }
        return { tails: [...tails].sort(), ids: named };
    }

    /**
     * Manual and automatic reclamation share this sweep. Each batch holds exclusive, refreshes snapshot/export
     * roots, then takes sorted key locks. Re-mark, lease/mtime checks, inlay-id claim and revision checks,
     * and unlink/store.delete have no await between them. Live references and replaced inlays clear the
     * candidate and ledger stamp in the same turn on a real sweep, so the next complete scan restarts grace.
     * Full results certify later batches; a narrowed result never advances a baseline. Either store's
     * writeCount moving past its baseline (the chat history's included) makes a batch re-mark.
     * The merged snapshot index lives for the sweep and is rebuilt only when the listed snapshot ids change;
     * new snapshots are indexed under exclusive each batch. The visible candidate prefix refreshes once per
     * batch that deletes a file.
     */
    function sweep(
        request: AssetSweepRequest & { signal?: AbortSignal; minimumAgeMs?: number },
    ): Promise<AssetSweepResult> {
        const refuse = (message: string): never => {
            throw new AssetSweepConflict(message);
        };
        if (closed) refuse("The asset lifecycle is closed");
        if (active || sweepActive) refuse("A scan or sweep is already running");
        if (!identity) refuse("No scan from this process");
        if (!latest.complete || !ledger) return refuse("Reference set incomplete");
        const {
            selectSnapshotIndex,
            selectSnapshotReferences,
            selectSnapshotInlays,
            indexSnapshot,
            transaction,
            deleteUnreferenced,
            deleteOrphanInlay,
        } = ledger;
        const runIdentity = identity!;
        if (store.epoch() !== runIdentity.epoch) refuse("Store replaced since scan");
        if (monoNow() - completedMono > ASSET_LEASE_MS) refuse("Scan is older than one hour");
        if (monoNow() < ASSET_LEASE_MS) refuse("Process has not been up for one hour");
        const internal = (controller = new AbortController()).signal;
        const signal = request.signal ? AbortSignal.any([internal, request.signal]) : internal;
        const result: AssetSweepResult = {
            deleted: [],
            freedBytes: 0,
            removedInlays: [],
            skipped: [],
            skippedInlays: [],
        };
        const stats: AssetSweepMetrics = { longestSynchronousTurnMs: 0, remarks: [], batches: 0, totalMs: 0 };
        sweepMetrics = stats;
        const start = monoNow();
        let baseline = runIdentity.writeCount;
        let historyBaseline = identityHistoryWrites;
        let fullRoots: ReturnType<typeof remark> | null = null;
        let snapshotIndex = {
            listedIds: new Set<string>(),
            tails: [] as string[],
            ids: new Set<string>(),
        };
        let stopReason: string | null = null;
        const deadline = monoNow() + (options.exportWaitMs ?? UPSTREAM_EXPORT_STAGED_TTL_MS);
        const keys = [...new Set(request.keys ?? candidates.keys())];
        const ids = [...new Set(request.inlays ?? [])];
        const skip = (keys: string[], ids: string[], reason: string) => {
            result.skipped.push(...keys.map((key) => ({ key, reason })));
            result.skippedInlays.push(...ids.map((id) => ({ id, reason })));
        };
        function clearAssetCandidate(key: string, unlinked = false) {
            const { bytes } = candidates.get(key)!;
            candidates.delete(key);
            latest.unreferenced.count--;
            latest.unreferenced.bytes -= bytes;
            latest.unreferenced.pastGrace.count--;
            latest.unreferenced.pastGrace.bytes -= bytes;
            latest.unreferenced.total--;
            if (unlinked) {
                latest.usage.assetsOnDisk = Math.max(0, latest.usage.assetsOnDisk - bytes);
            }
        }
        function clearOrphanCandidate(id: string) {
            const { bytes } = orphanCandidates.get(id)!;
            orphanCandidates.delete(id);
            latest.orphanInlays.count--;
            latest.orphanInlays.total--;
            latest.orphanInlays.bytes -= bytes;
            latest.orphanInlays.records = latest.orphanInlays.records.filter((item) => item.id !== id);
        }
        async function batch(keys: string[], ids: string[]) {
            signal.throwIfAborted();
            stats.batches++;
            await snapshots.exclusive(async () => {
                signal.throwIfAborted();
                if (store.epoch() !== runIdentity.epoch) stopReason = "store replaced";
                if (stopReason) return skip(keys, ids, stopReason);
                try {
                    const listed = snapshots.list({ cached: true });
                    for (const snapshot of listed) {
                        if (!selectSnapshotIndex.get(snapshot.id)) {
                            const file = snapshots.resolve(snapshot.id);
                            if (!file) throw new Error(`snapshot ${snapshot.id} unreadable`);
                            const reasons: string[] = [];
                            const scanStats: AssetScanMetrics = {
                                tables: {},
                                liveScanMs: 0,
                                snapshotIndexMs: 0,
                                longestChunkMs: 0,
                                totalMs: 0,
                            };
                            const root = await readRoots(file, snapshot.id, signal, reasons, scanStats);
                            if (reasons.length)
                                throw new Error(`snapshot ${snapshot.id} unreadable: ${reasons.join("; ")}`);
                            indexSnapshot(snapshot.id, root, wallNow());
                        }
                    }
                    const listedIds = new Set(listed.map((snapshot) => snapshot.id));
                    if (
                        listedIds.size !== snapshotIndex.listedIds.size ||
                        listed.some((snapshot) => !snapshotIndex.listedIds.has(snapshot.id))
                    ) {
                        const turnStart = monoNow();
                        try {
                            const tails = new Set<string>();
                            const snapshotIds = new Set<string>();
                            for (const snapshot of listed) {
                                for (const row of selectSnapshotReferences.all(snapshot.id))
                                    tails.add(String(row.tail));
                                for (const row of selectSnapshotInlays.all(snapshot.id))
                                    snapshotIds.add(String(row.id));
                            }
                            snapshotIndex = { listedIds, tails: [...tails].sort(), ids: snapshotIds };
                        } finally {
                            stats.longestSynchronousTurnMs = Math.max(
                                stats.longestSynchronousTurnMs,
                                monoNow() - turnStart,
                            );
                        }
                    }
                } catch (error) {
                    signal.throwIfAborted();
                    return skip(keys, ids, `snapshot recheck failed: ${String(error)}`);
                }
                const { tails: snapshotTails, ids: snapshotIds } = snapshotIndex;
                if (!(await holds.keySetsSettled(Math.max(0, deadline - monoNow()), signal))) {
                    stopReason = "export key set pending";
                    return skip(keys, ids, stopReason);
                }
                const deleted: { key: string; fullPath: string; bytes: number }[] = [];
                const removed: string[] = [];
                await withAssetLocks(
                    keys.flatMap((key) => {
                        const file = resolveStorageKey(savePath, key);
                        return file ? [file] : [];
                    }),
                    () => {
                        const turnStart = monoNow();
                        try {
                            signal.throwIfAborted();
                            if (store.epoch() !== runIdentity.epoch) {
                                stopReason = "store replaced";
                                return skip(keys, ids, stopReason);
                            }
                            if (holds.hasPending()) return skip(keys, ids, "export key set pending");
                            // A worker can commit before its reply advances the main thread's write fence.
                            // Keep candidates for a later batch; waiting here would block maintenance.
                            if (history?.captureFlightActive()) return skip(keys, ids, "chat history capture pending");
                            let live = fullRoots;
                            if (
                                store.writeCount() !== baseline ||
                                (history !== undefined && history.writeCount() !== historyBaseline)
                            ) {
                                const full = liveSelectedRows <= (options.fullRemarkMaxRows ?? 0);
                                const remarkStart = monoNow();
                                try {
                                    live = remark(
                                        keys,
                                        ids,
                                        full,
                                        store.writeCount() !== baseline,
                                        history !== undefined && history.writeCount() !== historyBaseline,
                                    );
                                    if (full) {
                                        fullRoots = live;
                                        baseline = store.writeCount();
                                        historyBaseline = history?.writeCount() ?? 0;
                                    }
                                } catch (error) {
                                    return skip(keys, ids, `re-mark failed: ${String(error)}`);
                                } finally {
                                    stats.remarks.push({
                                        kind: full ? "full" : "narrowed",
                                        ms: monoNow() - remarkStart,
                                    });
                                }
                            }
                            const held = new Set([...holds.heldAssetKeys()].map(normalizedKey));
                            const referenced: string[] = [];
                            for (const key of keys) {
                                let reason: string | undefined;
                                const file = resolveStorageKey(savePath, key);
                                if (!candidates.has(key) || !file) reason = "not a candidate";
                                else if (matches(snapshotTails, key.slice(7))) reason = "named by snapshot";
                                else if (live && matches(live.tails, key.slice(7))) {
                                    reason = "referenced";
                                    if (!request.dryRun) referenced.push(key);
                                } else if (held.has(key)) reason = "held by export";
                                else if (assetLeased(file)) reason = "leased";
                                else {
                                    try {
                                        const stat = statSync(file);
                                        if (!stat.isFile()) reason = "not a regular file";
                                        else if (stat.mtimeMs > wallNow() - Math.max(grace, request.minimumAgeMs ?? 0))
                                            reason = "young";
                                        else {
                                            if (!request.dryRun) unlinkSync(file);
                                            deleted.push({ key, fullPath: file, bytes: stat.size });
                                        }
                                    } catch (error) {
                                        reason =
                                            (error as NodeJS.ErrnoException).code === "ENOENT" ? "gone" : String(error);
                                    }
                                }
                                if (reason) result.skipped.push({ key, reason });
                            }
                            // Commit all stamp removals together before changing the in-memory report.
                            if (!request.dryRun && (referenced.length || deleted.length)) {
                                transaction(() => {
                                    for (const key of referenced) deleteUnreferenced.run(key);
                                    for (const { key } of deleted) deleteUnreferenced.run(key);
                                });
                                for (const key of referenced) clearAssetCandidate(key);
                                for (const { key } of deleted) clearAssetCandidate(key, true);
                                const visibleCandidates: typeof latest.unreferenced.candidates = [];
                                for (const candidate of candidates.values()) {
                                    visibleCandidates.push(candidate);
                                    if (visibleCandidates.length === ASSET_LIST_CAP) break;
                                }
                                latest.unreferenced.candidates = visibleCandidates;
                            }
                            const clearedInlays: string[] = [];
                            const eligible: string[] = [];
                            for (const id of ids) {
                                let reason: string | undefined;
                                if (!orphanCandidates.has(id)) reason = "not an orphan past the grace";
                                else if (snapshotIds.has(id)) reason = "named by snapshot";
                                else if (live?.ids.has(id)) {
                                    reason = "referenced";
                                    if (!request.dryRun) clearedInlays.push(id);
                                } else if (!options.inlaysKind) reason = "inlay kind unavailable";
                                if (reason) result.skippedInlays.push({ id, reason });
                                else eligible.push(id);
                            }
                            // Defer feed publication until every inlay decision is applied. Subscriber writes
                            // then advance writeCount normally; they must never be hidden by a new baseline.
                            if (eligible.length) {
                                const committed: string[] = [];
                                const replaced: string[] = [];
                                try {
                                    store.transaction(() => {
                                        for (const id of eligible) {
                                            const record = store.get(options.inlaysKind!, id);
                                            if (!record) result.skippedInlays.push({ id, reason: "gone" });
                                            else if (inlayClaimed(id))
                                                result.skippedInlays.push({ id, reason: "leased" });
                                            else if (record.revision !== orphanCandidates.get(id)!.revision) {
                                                result.skippedInlays.push({ id, reason: "replaced" });
                                                replaced.push(id);
                                            } else {
                                                if (!request.dryRun)
                                                    store.delete(options.inlaysKind!, id, record.revision);
                                                committed.push(id);
                                            }
                                        }
                                    });
                                    removed.push(...committed);
                                } catch (error) {
                                    skip([], eligible, String(error));
                                }
                                if (!request.dryRun) clearedInlays.push(...removed, ...replaced);
                            }
                            if (clearedInlays.length) {
                                transaction(() => {
                                    for (const id of clearedInlays) deleteOrphanInlay.run(id);
                                });
                                for (const id of clearedInlays) clearOrphanCandidate(id);
                            }
                        } finally {
                            stats.longestSynchronousTurnMs = Math.max(
                                stats.longestSynchronousTurnMs,
                                monoNow() - turnStart,
                            );
                        }
                    },
                    signal,
                );
                result.deleted.push(...deleted.map((item) => item.key));
                result.freedBytes += deleted.reduce((sum, item) => sum + item.bytes, 0);
                result.removedInlays.push(...removed);
                if (request.dryRun) return;
                // Only completed file deletions reach cleanup. Cleanup failures cannot recast an unlink as a skip.
                for (const { key, fullPath } of deleted) {
                    assetVerification.forgetVerification(fullPath);
                    try {
                        await options.thumbnails?.removeKey(key);
                    } catch (error) {
                        console.error("[Server] Asset thumbnail cleanup failed:", error);
                    }
                }
            });
        }
        sweepActive = Promise.resolve()
            .then(async () => {
                // Resolved promises alone do not yield to socket I/O. Even skip-only/dry batches
                // must let queued record writes run before the next recheck, outside every lock.
                for (let i = 0; i < keys.length; i += sweepBatchSize) {
                    if (stats.batches) await yieldImmediate(undefined, { signal });
                    await batch(keys.slice(i, i + sweepBatchSize), []);
                }
                for (let i = 0; i < ids.length; i += sweepBatchSize) {
                    if (stats.batches) await yieldImmediate(undefined, { signal });
                    await batch([], ids.slice(i, i + sweepBatchSize));
                }
                return result;
            })
            .finally(() => {
                stats.totalMs = monoNow() - start;
                reportVersion++;
                sweepActive = null;
                controller = null;
            });
        return sweepActive;
    }

    function scan(): Promise<AssetLifecycleReport> {
        if (closed) {
            return Promise.reject(new Error("The asset lifecycle is closed"));
        }
        if (active || sweepActive) {
            return Promise.reject(new Error("A scan or sweep is already running"));
        }
        const signal = (controller = new AbortController()).signal;
        identity = { runId: ++runId, epoch: store.epoch(), writeCount: store.writeCount() };
        identityHistoryWrites = history?.writeCount() ?? 0;
        const runIdentity = identity;
        active = Promise.resolve()
            .then(() => run(signal, runIdentity))
            .finally(() => {
                active = null;
                controller = null;
            });
        return active;
    }
    async function tick() {
        if (closed || active || sweepActive || snapshots.gate.active) {
            return;
        }
        try {
            store.checkpoints.sweep();
        } catch (error) {
            console.error("[Server] Checkpoint page sweep failed:", error);
        }
        try {
            await scan();
            if (
                options.autoSweep !== false &&
                latest.complete &&
                !closed &&
                !snapshots.gate.active &&
                monoNow() >= ASSET_LEASE_MS
            ) {
                const cutoff = wallNow() - autoGrace;
                const dueKeys = [...candidates.values()].filter((item) => item.since <= cutoff).map((item) => item.key);
                const dueInlays = [...orphanCandidates].filter(([, item]) => item.since <= cutoff).map(([id]) => id);
                if (dueKeys.length > 0 || dueInlays.length > 0) {
                    lastAutoSweep = await sweep({
                        dryRun: false,
                        minimumAgeMs: autoGrace,
                        keys: dueKeys,
                        inlays: dueInlays,
                    });
                }
            }
        } catch (error) {
            console.error("[Server] Asset scan failed:", error);
        }
    }
    function schedule(delay: number) {
        timer = setTimeout(() => {
            timer = null;
            if (closed) {
                return;
            }
            schedule(options.intervalMs ?? DAY_MS);
            void tick();
        }, delay);
        timer.unref?.();
    }
    function beginShutdown() {
        closed = true;
        if (timer !== null) {
            clearTimeout(timer);
        }
        timer = null;
        controller?.abort();
    }
    return {
        get lastAutoSweep() {
            return lastAutoSweep;
        },
        tick,
        wallNow,
        monoNow,
        get runIdentity(): AssetRunIdentity | null {
            return identity && { ...identity };
        },
        get sweepMetrics() {
            return sweepMetrics;
        },
        get running() {
            return active !== null || sweepActive !== null;
        },
        get version() {
            return reportVersion;
        },
        get closed() {
            return closed;
        },
        report(): AssetLifecycleReport {
            return { ...latest, running: active !== null || sweepActive !== null, version: reportVersion };
        },
        /** Reads the full current candidate maps, including while a scan or sweep is running. */
        previewable(key: string): boolean {
            if (candidates.has(key)) return true;
            for (const candidate of orphanCandidates.values()) {
                if (candidate.asset === key) return true;
            }
            return false;
        },
        scan,
        sweep,
        start() {
            if (!started && !closed) {
                started = true;
                schedule(options.firstScanDelayMs ?? 60 * 60 * 1000);
            }
        },
        beginShutdown,
        close(): Promise<void> {
            beginShutdown();
            unregisterRemoved();
            closing ??= (async () => {
                try {
                    await Promise.allSettled([active, sweepActive]);
                } finally {
                    ledger?.close();
                }
            })();
            return closing;
        },
    };
}
