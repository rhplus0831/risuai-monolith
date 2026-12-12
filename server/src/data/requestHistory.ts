import {
    initializeAutoVacuum,
    storageMetrics,
    checkpointWal,
    incrementalVacuum,
    type VacuumOptions,
    type StorageMetrics,
} from "./sqliteMaintenance.ts";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FetchLogEntry } from "../llm/transport.ts";
import {
    isProviderCode,
    parseJobTiming,
    REQUEST_HISTORY_JOB_STATUSES,
    type RequestHistoryExchange,
    type RequestHistoryFieldCut,
    type RequestHistoryJob,
    type RequestHistoryJobPage,
    type RequestHistoryJobStatus,
    type RequestHistoryRecord,
    type RequestHistoryShareTarget,
    type RequestHistoryStatus,
    type RequestHistorySummary,
    type RequestHistoryTruncation,
} from "../../../shared/requestHistory.ts";

/**
 * The durable LLM request history: one best-effort row per admitted `runInJob` or `start` attempt
 * (admitted retries are separate attempts), in its own file (`save/data/request-history.sqlite`).
 * It is diagnostic data: in no snapshot, backup, or export, and a restore, an import, or a maintenance
 * does not touch it. Only its caps and the user clear it.
 *
 * A row is begun `pending`, gets the transport's log entries as exchanges, and is finished once with
 * its outcome. Rows still `pending` when the store opens become `interrupted` (the server stopped
 * while they ran). With content off (`begin`'s `content: false`), the row is a summary: no prompt and
 * no exchanges, but the bounded error message is still kept.
 *
 * Bounds: the prompt (its JSON text) 2 MiB, an exchange's body 2 MiB, its response 4 MiB, its URL and
 * header 64 KiB each, the error 64 KiB, a display field (model, provider, provider code) 1 KiB, and 32
 * exchanges per request: the first 32 are kept and the later ones only counted, so a long tool
 * sequence can lose its last exchange (the outcome's HTTP status, provider code, and sizes come
 * from `finish`, not from the kept exchanges). Text is cut at a UTF-8 boundary, and every cut is
 * recorded in the row's truncation record with its original and stored bytes; a cut prompt is no
 * longer valid JSON and stays text. An id (job, character, chat, message, profile) is never cut: one
 * over 2 KiB is not stored (null, with its cut recorded).
 *
 * Caps: the row count (`limit`, read at every prune, clamped to 10–10,000) and the stored bytes
 * (`maxBytes`, 512 MiB by default). A row's bytes are the UTF-8 bytes of every text it stores plus a
 * fixed overhead per row and per exchange. Every write checks in-memory request and job totals;
 * pruning opens no transaction while both are within their caps. Otherwise only the over-cap table
 * is pruned, oldest rows first (by begin order), a pending request included: a later write to a removed
 * row is skipped. The file itself (pages, indexes, the WAL) is larger than that sum, and WAL with
 * `synchronous = NORMAL` can lose the last commits on a power failure.
 *
 * Job rows (`jobs`, in the same file): one per generation job the registry admitted, begun `running`
 * and finished once with its outcome and its timing (`RequestHistoryJob`), so a job with no request
 * (a preview, a failure before its request) is kept too. They hold no content: ids, enums, and whole
 * numbers. A job row is bounded (its timing keeps at most `REQUEST_HISTORY_JOB_SPANS` spans) and
 * has its own byte budget equal to `maxBytes`; the newest rows within that budget and `limit` are
 * kept, whatever became of their requests. Rows still `running` when the store opens become
 * `interrupted`. `deleteAll` removes them with the requests. An older server ignores the table.
 *
 * Synchronous operations never throw to the caller. A failure to open leaves the store inert
 * (writes skipped, reads empty, `available()` false). A newer schema leaves the file untouched.
 * A failed synchronous operation is skipped with one warning per store (`deleteAll` then answers null).
 * A failed rollback closes the store. A failed limit read skips that prune. The asynchronous
 * `incrementalVacuum` can reject, which the server handles in `maintainStorage`.
 */

export type {
    RequestHistoryExchange,
    RequestHistoryFieldCut,
    RequestHistoryRecord,
    RequestHistoryStatus,
    RequestHistorySummary,
    RequestHistoryTruncation,
} from "../../../shared/requestHistory.ts";

/** Outcomes a live request may write; startup alone supplies `interrupted`. */
export type RequestHistoryEndStatus = "success" | "error" | "aborted";

/** Admission metadata; content capture is fixed for this row when it begins. */
export type RequestHistoryBegin = {
    /** The request id (`RequestBegin.requestId`); at most 256 bytes, else the row is not begun. */
    id: string;
    jobId: string | null;
    source: string;
    mode: string;
    chaId: string | null;
    chatId: string | null;
    messageId: string | null;
    startedAt?: number;
    /** Whether content (prompt, exchanges) is stored (the `requestHistoryContent` setting). */
    content: boolean;
    /** The `formated` the request layer received, stored as its JSON text. */
    prompt?: unknown;
} & RequestHistoryModel;

/** The model a request runs on; a tab's request knows it only after it began (`describe`). */
export type RequestHistoryModel = {
    modelId?: string | null;
    profileId?: string | null;
    profileName?: string | null;
    /** The `LLMFormat` name. */
    provider?: string | null;
    /**
     * Count of inserted interception prompts, kept as summary metadata even with content off.
     * Numeric inputs are truncated toward zero. The count is null unless the result is a
     * nonnegative safe integer.
     */
    interceptions?: number | null;
};

/** The original bytes of exchange fields the caller already cut (a stream tee's bound). */
export type RequestHistoryExchangeCuts = Partial<Record<"url" | "header" | "body" | "response", number>>;

/** The first completion's metadata; error text is bounded and kept even with content capture off. */
export type RequestHistoryOutcome = {
    status: RequestHistoryEndStatus;
    completedAt?: number;
    httpStatus?: number | null;
    /** The provider's error code; a value that is not one (`isProviderCode`) is stored as null. */
    providerCode?: string | null;
    /** The redacted error message. */
    error?: string | null;
    requestBytes?: number | null;
    responseBytes?: number | null;
};

/** A job's admission; its row is begun `running`. */
export type RequestHistoryJobBegin = {
    /** The job id; at most 256 bytes, else the row is not begun. */
    id: string;
    kind: string;
    chaId: string | null;
    chatId: string | null;
    startedAt?: number;
};

/** A job's end; a timing that is none (`parseJobTiming`) is stored as null. */
export type RequestHistoryJobEnd = {
    status: Exclude<RequestHistoryJobStatus, "running" | "interrupted">;
    endedAt?: number;
    errorStage?: string | null;
    reason?: string | null;
    timing?: unknown;
};

/** Job filters and an opaque `seq` cursor, newest first. */
export type RequestHistoryJobListQuery = {
    cursor?: string | null;
    /** The page size, default 50, clamped to 1–200. */
    limit?: number;
    chaId?: string | null;
    chatId?: string | null;
};

/** Summary filters and an opaque `seq` cursor, traversing begin order newest first. */
export type RequestHistoryListQuery = {
    /** The `next` of the previous page. */
    cursor?: string | null;
    /** The page size, default 50, clamped to 1–200. */
    limit?: number;
    chaId?: string | null;
    chatId?: string | null;
    jobId?: string | null;
    status?: RequestHistoryStatus | null;
};

/** What a share reads (`readShare`): a job's rows, or a request's own when it ran without a job. */
export type RequestHistoryShareQuery = { jobId: string } | { requestId: string };

/** One transaction snapshot, oldest rows first, or a failure without a partial list. */
export type RequestHistoryShareRead =
    | { status: "ok"; target: RequestHistoryShareTarget; records: RequestHistoryRecord[] }
    | { status: "missing" }
    | { status: "tooLarge"; bytes: number }
    | { status: "failed" };

/** Best-effort operations skip missing or pruned rows. Only `incrementalVacuum` can reject. */
export type RequestHistory = {
    /** Begins a pending row once per id; a duplicate id leaves the existing row unchanged. */
    begin(summary: RequestHistoryBegin): void;
    /**
     * Sets the prompt of a pending row with content on and no prompt yet, as the given text (the
     * request layer's redacted JSON text), bounded like `begin`'s.
     */
    setPrompt(id: string, text: string): void;
    /** Fills the model of a pending row (fields given only). */
    describe(id: string, model: RequestHistoryModel): void;
    /** The first byte of a pending row; the first one wins. */
    firstByte(id: string, at?: number): void;
    /** Appends an entry, even after completion. True once the kept exchange slots are full. */
    exchange(id: string, entry: FetchLogEntry, cuts?: RequestHistoryExchangeCuts): boolean;
    /** Counts a further exchange on a full row without changing its content or sizes. */
    countOverflow(id: string): void;
    /** Ends a pending row; the first finish wins. */
    finish(id: string, outcome: RequestHistoryOutcome): void;
    /** Summaries in descending `seq` order; `next` is an opaque cursor, null on the last page. */
    list(query?: RequestHistoryListQuery): { items: RequestHistorySummary[]; next: string | null };
    /** A row with its kept content, or null when missing, pruned, or unreadable. */
    get(id: string): RequestHistoryRecord | null;
    /** Begins a `running` job row once per id, then keeps the newest `limit` job rows. */
    beginJob(job: RequestHistoryJobBegin): void;
    /** Ends a `running` job row; the first finish wins. */
    finishJob(id: string, end: RequestHistoryJobEnd): void;
    /** Job rows in descending `seq` order, each with the count of its request rows still held. */
    listJobs(query?: RequestHistoryJobListQuery): RequestHistoryJobPage;
    /** A job row, or null when missing, pruned, or unreadable. */
    getJob(id: string): RequestHistoryJob | null;
    /**
     * Removes every row, pending ones included, and every job row; returns the request rows'
     * count, or null when nothing was removed because the store is unavailable or the delete failed.
     */
    deleteAll(): number | null;
    /** Sets or clears `sharedAt` on the rows; returns how many changed. */
    setShared(ids: readonly string[], at: number | null): number;
    /**
     * The rows of a share with their content, oldest first, read in one read transaction.
     * A `requestId` whose row has a job reads that job's rows; one without a job is read
     * alone. Returns `missing` for absent rows and `tooLarge` when stored bytes exceed `maxBytes`,
     * checked before selecting prompts, errors or exchanges. An unavailable store or failed read
     * returns `failed` without a partial list.
     */
    readShare(query: RequestHistoryShareQuery, maxBytes: number): RequestHistoryShareRead;
    /**
     * The share a request belongs to: its job's when its row has one, else its own (also when the
     * row is gone, so a share kept after a prune can still be withdrawn); null when the read failed.
     */
    shareTargetOf(requestId: string): RequestHistoryShareTarget | null;
    /** Clears `sharedAt` on a share's rows (a job's, or a lone request's); the ids cleared, or null when it failed. */
    clearShared(target: RequestHistoryShareTarget): string[] | null;
    /** Removes the oldest rows until both caps hold (`limit` defaults to the `limit` option). */
    prune(limit?: number): void;
    pruneNow(): void;
    setLimits(limits: { limit?: number; maxBytes?: number }): void;
    storageMetrics(): StorageMetrics | null;
    checkpointWal(): void;
    incrementalVacuum(options?: VacuumOptions): Promise<{ pagesFreed: number }>;
    /** Logical stored bytes and rows, both zero when the store is unavailable. */
    stats(): { rows: number; bytes: number };
    /** Whether the database is open (false when it failed to open, after a failed rollback, or once closed). */
    available(): boolean;
    /** Closes the connection; subsequent operations are inert. Safe to repeat. */
    close(): void;
};

const KIB = 1024;
const MIB = 1024 * KIB;

/** From this stored size, the viewer response decodes and serializes one exchange per turn. */
export const REQUEST_HISTORY_STREAM_BYTES = MIB;

// A leading U+FEFF belongs to the captured field. Preserve it just like SQLite's TEXT conversion.
const exchangeDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

function exchangeText(value: string | Uint8Array): string {
    return typeof value === "string" ? value : exchangeDecoder.decode(value);
}

/** The default logical stored-byte cap, including row and exchange overhead rather than SQLite file size. */
export const REQUEST_HISTORY_MAX_BYTES = 512 * MIB;
/** The row cap when no finite numeric setting is supplied. */
export const REQUEST_HISTORY_DEFAULT_LIMIT = 1000;
/** The lowest configured row cap after clamping. */
export const REQUEST_HISTORY_MIN_LIMIT = 10;
/** The highest configured row cap after clamping. */
export const REQUEST_HISTORY_MAX_LIMIT = 10_000;
/**
 * UTF-8 field-byte caps and the kept exchange count; cuts are recorded, oversized identity fields
 * omitted whole.
 */
export const REQUEST_HISTORY_BOUNDS = {
    prompt: 2 * MIB,
    body: 2 * MIB,
    response: 4 * MIB,
    url: 64 * KIB,
    header: 64 * KIB,
    error: 64 * KIB,
    short: KIB,
    /** An id a resource store holds (at most 512 UTF-16 units, so at most 1,536 UTF-8 bytes). */
    identity: 2 * KIB,
    id: 256,
    exchanges: 32,
} as const;
/** The bytes a row counts for its fixed columns. */
export const REQUEST_HISTORY_ROW_OVERHEAD = 256;
/** The bytes a kept exchange counts for its fixed columns. */
export const REQUEST_HISTORY_EXCHANGE_OVERHEAD = 64;

const SCHEMA_VERSION = "1";
const LIST_DEFAULT = 50;
const LIST_MAX = 200;
// The same stored-byte accounting for job inserts, updates, totals, and eviction.
const JOB_BYTES_SQL = `256 + COALESCE(octet_length(id),0) + COALESCE(octet_length(kind),0) +
    COALESCE(octet_length(cha_id),0) + COALESCE(octet_length(chat_id),0) +
    COALESCE(octet_length(reason),0) + COALESCE(octet_length(error_stage),0) + COALESCE(octet_length(timing),0)`;
const STATUSES: readonly RequestHistoryStatus[] = ["pending", "success", "error", "aborted", "interrupted"];
const END_STATUSES: readonly RequestHistoryEndStatus[] = ["success", "error", "aborted"];

/** The count cap: a non-number is the default; otherwise rounded and clamped to 10–10,000. */
export function clampRequestHistoryLimit(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return REQUEST_HISTORY_DEFAULT_LIMIT;
    }
    return Math.min(REQUEST_HISTORY_MAX_LIMIT, Math.max(REQUEST_HISTORY_MIN_LIMIT, Math.round(value)));
}

type Bounded = { text: string; bytes: number; cut: RequestHistoryFieldCut | null };

/** `text` cut to `max` UTF-8 bytes at a character boundary. */
function bound(text: string, max: number, originalBytes?: number): Bounded {
    const buffer = Buffer.from(text, "utf8");
    let stored = text;
    let bytes = buffer.byteLength;
    if (bytes > max) {
        let end = max;
        // Back up over continuation bytes (10xxxxxx) to the start of the cut character.
        while (end > 0 && (buffer[end] & 0xc0) === 0x80) {
            end--;
        }
        stored = buffer.subarray(0, end).toString("utf8");
        bytes = end;
    }
    const original = Math.max(originalBytes ?? 0, buffer.byteLength);
    return { text: stored, bytes, cut: original > bytes ? { originalBytes: original, storedBytes: bytes } : null };
}

/** A log field as text: the transport types it as a string, but an absent body arrives `undefined`. */
function asText(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (value === undefined || value === null) {
        return "";
    }
    try {
        return JSON.stringify(value) ?? String(value);
    } catch {
        return String(value);
    }
}

/** A whole number SQLite and JavaScript both hold exactly, or null. */
function int(value: unknown): number | null {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return null;
    }
    const whole = Math.trunc(value);
    return Number.isSafeInteger(whole) ? whole : null;
}

/** A byte count: a whole, nonnegative number, or null. */
function size(value: unknown): number | null {
    const whole = int(value);
    return whole !== null && whole >= 0 ? whole : null;
}

function utf8(value: string | null): number {
    return value === null ? 0 : Buffer.byteLength(value, "utf8");
}

type SummaryRow = {
    seq: number | bigint;
    id: string;
    job_id: string | null;
    source: string;
    mode: string;
    cha_id: string | null;
    chat_id: string | null;
    message_id: string | null;
    model_id: string | null;
    profile_id: string | null;
    profile_name: string | null;
    provider: string | null;
    interceptions: number | bigint | null;
    started_at: number | bigint;
    first_byte_at: number | bigint | null;
    completed_at: number | bigint | null;
    status: string;
    http_status: number | bigint | null;
    provider_code: string | null;
    has_error: number | bigint;
    request_bytes: number | bigint | null;
    response_bytes: number | bigint | null;
    content: number | bigint;
    exchange_count: number | bigint;
    exchanges_stored: number | bigint;
    truncation: string | null;
    shared_at: number | bigint | null;
    bytes: number | bigint;
};

const SUMMARY_COLUMNS =
    "seq, id, job_id, source, mode, cha_id, chat_id, message_id, model_id, profile_id, profile_name, provider, " +
    "interceptions, started_at, first_byte_at, completed_at, status, http_status, provider_code, error IS NOT NULL AS has_error, " +
    "request_bytes, response_bytes, content, exchange_count, exchanges_stored, truncation, shared_at, bytes";

// Existing v1 rows keep their inline prompt. Only detail reads need to look up newer prompts.
const RECORD_COLUMNS = `${SUMMARY_COLUMNS}, error, CASE WHEN content = 1 THEN
    COALESCE(requests.prompt, (SELECT prompt FROM request_prompts WHERE request_seq = requests.seq)) END AS prompt`;

function nullableNumber(value: number | bigint | null): number | null {
    return value === null ? null : Number(value);
}

function toSummary(row: SummaryRow): RequestHistorySummary {
    const status = STATUSES.includes(row.status as RequestHistoryStatus)
        ? (row.status as RequestHistoryStatus)
        : "interrupted";
    const exchangeCount = Number(row.exchange_count);
    const storedExchanges = Number(row.exchanges_stored);
    return {
        id: row.id,
        jobId: row.job_id,
        source: row.source,
        mode: row.mode,
        chaId: row.cha_id,
        chatId: row.chat_id,
        messageId: row.message_id,
        modelId: row.model_id,
        profileId: row.profile_id,
        profileName: row.profile_name,
        provider: row.provider,
        interceptions: nullableNumber(row.interceptions),
        startedAt: Number(row.started_at),
        firstByteAt: nullableNumber(row.first_byte_at),
        completedAt: nullableNumber(row.completed_at),
        status,
        httpStatus: nullableNumber(row.http_status),
        providerCode: row.provider_code,
        hasError: Number(row.has_error) === 1,
        requestBytes: nullableNumber(row.request_bytes),
        responseBytes: nullableNumber(row.response_bytes),
        content: Number(row.content) === 1,
        exchangeCount,
        storedExchanges,
        truncated: row.truncation !== null || exchangeCount > storedExchanges,
        sharedAt: nullableNumber(row.shared_at),
        bytes: Number(row.bytes),
    };
}

type JobRow = {
    seq: number | bigint;
    id: string;
    kind: string;
    cha_id: string | null;
    chat_id: string | null;
    started_at: number | bigint;
    ended_at: number | bigint | null;
    status: string;
    error_stage: string | null;
    reason: string | null;
    timing: string | null;
    requests: number | bigint;
};

const JOB_COLUMNS =
    "seq, id, kind, cha_id, chat_id, started_at, ended_at, status, error_stage, reason, timing, " +
    "(SELECT COUNT(*) FROM requests WHERE requests.job_id = jobs.id) AS requests";

function toJob(row: JobRow): RequestHistoryJob {
    let timing: RequestHistoryJob["timing"] = null;
    if (row.timing !== null) {
        try {
            timing = parseJobTiming(JSON.parse(row.timing));
        } catch {}
    }
    return {
        id: row.id,
        kind: row.kind,
        chaId: row.cha_id,
        chatId: row.chat_id,
        startedAt: Number(row.started_at),
        endedAt: nullableNumber(row.ended_at),
        status: REQUEST_HISTORY_JOB_STATUSES.find((status) => status === row.status) ?? "interrupted",
        errorStage: row.error_stage,
        reason: row.reason,
        timing,
        requests: Number(row.requests),
    };
}

function parseTruncation(text: string | null): RequestHistoryTruncation {
    if (text === null) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as RequestHistoryTruncation)
            : {};
    } catch {
        return {};
    }
}

function truncationText(truncation: RequestHistoryTruncation): string | null {
    return Object.keys(truncation).length === 0 ? null : JSON.stringify(truncation);
}

/**
 * Opens the separate SQLite/WAL history and marks unfinished rows interrupted; an unsupported schema
 * stays inert.
 */
export function createRequestHistory(options: {
    file: string;
    maxBytes?: number;
    now?: () => number;
    /** The count cap, read at every prune (the `requestHistoryLimit` setting). */
    limit?: () => number;
}): RequestHistory {
    let maxBytes =
        Number.isSafeInteger(options.maxBytes) && options.maxBytes! > 0 ? options.maxBytes! : REQUEST_HISTORY_MAX_BYTES;
    const now = options.now ?? Date.now;
    let explicitLimit: number | undefined;
    const limitOf = () => explicitLimit ?? options.limit?.() ?? REQUEST_HISTORY_DEFAULT_LIMIT;
    let db: DatabaseSync | null = null;
    let statements: ReturnType<typeof prepare> | null = null;
    let totalRows = 0;
    let totalBytes = 0;
    let totalJobRows = 0;
    let totalJobBytes = 0;
    let warned = false;

    // Never throws: it runs in the catch blocks that keep the store from throwing.
    const warn = (error: unknown) => {
        if (warned) {
            return;
        }
        warned = true;
        let message = "unknown error";
        try {
            message = error instanceof Error ? String(error.message) : String(error);
        } catch {}
        try {
            console.warn("[RequestHistory] The request history failed; requests run without it:", message);
        } catch {}
    };

    function shutdown(): void {
        const open = db;
        db = null;
        statements = null;
        try {
            open?.close();
        } catch {}
    }

    /**
     * Runs `work` in one write transaction. A failed rollback leaves the connection in an unknown
     * state, so the store closes.
     */
    function transaction<T>(work: (s: NonNullable<typeof statements>) => T): T {
        const open = db!;
        open.exec("BEGIN IMMEDIATE");
        try {
            const result = work(statements!);
            open.exec("COMMIT");
            return result;
        } catch (error) {
            try {
                open.exec("ROLLBACK");
            } catch {
                shutdown();
            }
            throw error;
        }
    }

    /** Runs `work` in one read transaction, so its reads see one state of the file. */
    function readTransaction<T>(work: (s: NonNullable<typeof statements>) => T): T {
        const open = db!;
        open.exec("BEGIN");
        try {
            const result = work(statements!);
            open.exec("COMMIT");
            return result;
        } catch (error) {
            try {
                open.exec("ROLLBACK");
            } catch {
                shutdown();
            }
            throw error;
        }
    }

    /** Runs a public operation: inert without a database, and never throwing. */
    function guard<T>(fallback: T, work: () => T): T {
        if (!db || !statements) {
            return fallback;
        }
        try {
            return work();
        } catch (error) {
            warn(error);
            return fallback;
        }
    }

    function prepare(open: DatabaseSync) {
        const exchangeRows = (fields: string) =>
            open.prepare(
                `SELECT url, header, ${fields}, success, status, date, response_type FROM exchanges WHERE request_seq = ? ORDER BY idx`,
            );
        const exchanges = exchangeRows("body, response");
        // CAST uses the file encoding. Leave non-UTF-8 files to SQLite's own conversion.
        const largeExchanges =
            open.prepare("PRAGMA encoding").get()?.encoding === "UTF-8"
                ? exchangeRows("CAST(body AS BLOB) AS body, CAST(response AS BLOB) AS response")
                : exchanges;

        // At most 32 request and 8 job shapes, each bound to this connection's lifetime.
        function filteredList(table: "requests" | "jobs", columns: string) {
            const cache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
            return {
                all(values: Record<string, string | number | null>) {
                    const fields: Record<string, string> = {
                        chaId: "cha_id",
                        chatId: "chat_id",
                        jobId: "job_id",
                        status: "status",
                    };
                    const active = Object.entries(values).filter(([key, value]) => key !== "limit" && value !== null);
                    const key = active.map(([key]) => key).join(",");
                    let query = cache.get(key);
                    if (!query) {
                        const predicates = active.map(([key]) =>
                            key === "cursor" ? "seq < :cursor" : `${fields[key]} = :${key}`,
                        );
                        query = open.prepare(
                            `SELECT ${columns} FROM ${table}${predicates.length ? ` WHERE ${predicates.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT :limit`,
                        );
                        cache.set(key, query);
                    }
                    return query.all(Object.fromEntries([...active, ["limit", values.limit]]));
                },
            };
        }
        return {
            insert: open.prepare(
                "INSERT INTO requests (id, job_id, source, mode, cha_id, chat_id, message_id, model_id, profile_id, profile_name, provider, " +
                    "interceptions, started_at, status, content, truncation, bytes) " +
                    "VALUES (:id, :jobId, :source, :mode, :chaId, :chatId, :messageId, :modelId, :profileId, :profileName, :provider, " +
                    ":interceptions, :startedAt, 'pending', :content, :truncation, :bytes) ON CONFLICT(id) DO NOTHING",
            ),
            row: open.prepare(
                "SELECT seq, status, content, exchange_count, exchanges_stored, truncation, bytes, " +
                    "model_id, profile_id, profile_name, provider, interceptions FROM requests WHERE id = ?",
            ),
            describe: open.prepare(
                "UPDATE requests SET model_id = :modelId, profile_id = :profileId, profile_name = :profileName, provider = :provider, " +
                    "interceptions = :interceptions, truncation = :truncation, bytes = :bytes WHERE seq = :seq",
            ),
            awaitingPrompt: open.prepare(
                "SELECT seq, truncation, bytes FROM requests WHERE id = ? AND status = 'pending' AND content = 1 " +
                    "AND prompt IS NULL AND NOT EXISTS (SELECT 1 FROM request_prompts WHERE request_seq = requests.seq)",
            ),
            insertPrompt: open.prepare("INSERT INTO request_prompts (request_seq, prompt) VALUES (?, ?)"),
            countPrompt: open.prepare("UPDATE requests SET truncation = ?, bytes = ? WHERE seq = ?"),
            firstByte: open.prepare(
                "UPDATE requests SET first_byte_at = ? WHERE id = ? AND status = 'pending' AND first_byte_at IS NULL",
            ),
            insertExchange: open.prepare(
                "INSERT INTO exchanges (request_seq, idx, url, header, body, response, success, status, date, response_type) " +
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ),
            countOverflow: open.prepare(
                "UPDATE requests SET exchange_count = exchange_count + 1 WHERE id = ? AND content = 1 AND exchanges_stored >= ?",
            ),
            countExchange: open.prepare(
                "UPDATE requests SET exchange_count = ?, exchanges_stored = ?, truncation = ?, bytes = ? WHERE seq = ?",
            ),
            finish: open.prepare(
                "UPDATE requests SET status = :status, completed_at = :completedAt, http_status = :httpStatus, " +
                    "provider_code = :providerCode, error = :error, request_bytes = :requestBytes, response_bytes = :responseBytes, " +
                    "truncation = :truncation, bytes = :bytes WHERE seq = :seq",
            ),
            list: filteredList("requests", SUMMARY_COLUMNS),
            get: open.prepare(`SELECT ${RECORD_COLUMNS} FROM requests WHERE id = ?`),
            exchanges,
            largeExchanges,
            deleteAll: open.prepare("DELETE FROM requests"),
            insertJob: open.prepare(
                "INSERT INTO jobs (id, kind, cha_id, chat_id, started_at, status) " +
                    "VALUES (:id, :kind, :chaId, :chatId, :startedAt, 'running') ON CONFLICT(id) DO NOTHING " +
                    `RETURNING ${JOB_BYTES_SQL} AS bytes`,
            ),
            finishJob: open.prepare(
                "UPDATE jobs SET status = :status, ended_at = :endedAt, error_stage = :errorStage, reason = :reason, " +
                    "timing = :timing WHERE id = :id AND status = 'running'",
            ),
            listJobs: filteredList("jobs", JOB_COLUMNS),
            getJob: open.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`),
            jobBytes: open.prepare(`SELECT ${JOB_BYTES_SQL} AS bytes FROM jobs WHERE id = ?`),
            jobTotals: open.prepare(`SELECT COUNT(*) AS rows, COALESCE(SUM(${JOB_BYTES_SQL}), 0) AS bytes FROM jobs`),
            // Walk just the excess rows from the oldest end, usually one per admission.
            pruneJobs: open.prepare(
                `DELETE FROM jobs WHERE seq IN (SELECT seq FROM jobs ORDER BY seq LIMIT ?)
                    RETURNING ${JOB_BYTES_SQL} AS bytes`,
            ),
            pruneJobBytes: open.prepare(
                `DELETE FROM jobs WHERE seq IN (
                    SELECT seq FROM (SELECT seq, SUM(${JOB_BYTES_SQL})
                        OVER (ORDER BY seq DESC) AS bytes FROM jobs) WHERE bytes > ?
                ) RETURNING ${JOB_BYTES_SQL} AS bytes`,
            ),
            share: open.prepare("UPDATE requests SET shared_at = ? WHERE id = ?"),
            shareRequest: open.prepare("SELECT job_id, bytes FROM requests WHERE id = ?"),
            jobOf: open.prepare("SELECT job_id FROM requests WHERE id = ?"),
            jobSize: open.prepare(
                "SELECT COUNT(*) AS rows, COALESCE(SUM(bytes), 0) AS bytes FROM requests WHERE job_id = ?",
            ),
            jobRecords: open.prepare(`SELECT ${RECORD_COLUMNS} FROM requests WHERE job_id = ? ORDER BY seq`),
            jobShared: open.prepare("SELECT id FROM requests WHERE job_id = ? AND shared_at IS NOT NULL"),
            jobUnshare: open.prepare("UPDATE requests SET shared_at = NULL WHERE job_id = ?"),
            loneShared: open.prepare(
                "SELECT id FROM requests WHERE id = ? AND job_id IS NULL AND shared_at IS NOT NULL",
            ),
            loneUnshare: open.prepare("UPDATE requests SET shared_at = NULL WHERE id = ? AND job_id IS NULL"),
            removeOldest: open.prepare(
                "DELETE FROM requests WHERE seq = (SELECT MIN(seq) FROM requests) RETURNING bytes",
            ),
            totals: open.prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(bytes), 0) AS bytes FROM requests"),
        };
    }

    try {
        mkdirSync(path.dirname(options.file), { recursive: true });
        db = new DatabaseSync(options.file);
        const open = db;
        // A newer server's file is left as it is (no pragma that rewrites it), and this one runs
        // without a history. The check runs again inside the transaction below.
        const versionOf = () => {
            const meta = open.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'").get();
            return meta
                ? (open.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined)
                      ?.value
                : undefined;
        };
        const unsupported = (version: string | undefined) =>
            version !== undefined && version !== SCHEMA_VERSION
                ? new Error(`Unsupported request history version ${version}`)
                : null;
        const early = unsupported(versionOf());
        if (early) {
            throw early;
        }
        initializeAutoVacuum(open);
        open.exec("PRAGMA journal_mode = WAL");
        open.exec("PRAGMA synchronous = NORMAL");
        // Outside a transaction: the pragma has no effect inside one.
        open.exec("PRAGMA foreign_keys = ON");
        open.exec("BEGIN IMMEDIATE");
        try {
            const late = unsupported(versionOf());
            if (late) {
                throw late;
            }
            open.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
            open.exec(
                "CREATE TABLE IF NOT EXISTS requests (" +
                    "seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, job_id TEXT, source TEXT NOT NULL, mode TEXT NOT NULL, " +
                    "cha_id TEXT, chat_id TEXT, message_id TEXT, model_id TEXT, profile_id TEXT, profile_name TEXT, provider TEXT, " +
                    "started_at INTEGER NOT NULL, first_byte_at INTEGER, completed_at INTEGER, status TEXT NOT NULL, " +
                    "http_status INTEGER, provider_code TEXT, error TEXT, request_bytes INTEGER, response_bytes INTEGER, " +
                    "content INTEGER NOT NULL, prompt TEXT, exchange_count INTEGER NOT NULL DEFAULT 0, " +
                    "exchanges_stored INTEGER NOT NULL DEFAULT 0, truncation TEXT, shared_at INTEGER, bytes INTEGER NOT NULL, " +
                    "interceptions INTEGER)",
            );
            // A file created before the column gains it here; the version stays, since an older
            // server names its columns in every query and keeps working on the file.
            const columns = open.prepare("PRAGMA table_info(requests)").all() as { name: string }[];
            if (!columns.some((column) => column.name === "interceptions")) {
                open.exec("ALTER TABLE requests ADD COLUMN interceptions INTEGER");
            }
            open.exec("CREATE INDEX IF NOT EXISTS requests_job ON requests (job_id, seq)");
            open.exec("CREATE INDEX IF NOT EXISTS requests_status ON requests (status, seq)");
            // Keep large prompts off mutable summary pages. Leaving the old column in place avoids
            // copying existing history on open. An older server can read the summaries but only inline prompts.
            open.exec(
                "CREATE TABLE IF NOT EXISTS request_prompts (" +
                    "request_seq INTEGER PRIMARY KEY REFERENCES requests (seq) ON DELETE CASCADE, prompt TEXT NOT NULL)",
            );
            open.exec(
                "CREATE TABLE IF NOT EXISTS exchanges (" +
                    "request_seq INTEGER NOT NULL REFERENCES requests (seq) ON DELETE CASCADE, idx INTEGER NOT NULL, " +
                    "url TEXT NOT NULL, header TEXT NOT NULL, body TEXT NOT NULL, response TEXT NOT NULL, " +
                    "success INTEGER NOT NULL, status INTEGER, date TEXT NOT NULL, response_type TEXT, " +
                    "PRIMARY KEY (request_seq, idx)) WITHOUT ROWID",
            );
            // A file created before the table gains it here, under the same version: an older server
            // never reads it.
            open.exec(
                "CREATE TABLE IF NOT EXISTS jobs (" +
                    "seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, " +
                    "cha_id TEXT, chat_id TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL, " +
                    "error_stage TEXT, reason TEXT, timing TEXT)",
            );
            // Both lists accept either id or the pair. Index only rows that can match each
            // filter and page by implicit rowid (seq). Replace older full indexes once.
            for (const table of ["requests", "jobs"]) {
                const indexes = open.prepare(`PRAGMA index_list(${table})`).all();
                for (const [suffix, definition] of [
                    ["character", "(cha_id) WHERE cha_id IS NOT NULL"],
                    ["chat_id", "(chat_id) WHERE chat_id IS NOT NULL"],
                    ["chat", "(cha_id, chat_id) WHERE cha_id IS NOT NULL AND chat_id IS NOT NULL"],
                ]) {
                    const name = `${table}_${suffix}`;
                    if (indexes.some((index) => index.name === name && !index.partial)) open.exec(`DROP INDEX ${name}`);
                    open.exec(`CREATE INDEX IF NOT EXISTS ${name} ON ${table} ${definition}`);
                }
            }
            open.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('version', ?)").run(SCHEMA_VERSION);
            // The server stopped while these ran.
            open.exec("UPDATE requests SET status = 'interrupted' WHERE status = 'pending'");
            open.exec("UPDATE jobs SET status = 'interrupted' WHERE status = 'running'");
            open.exec("COMMIT");
        } catch (error) {
            try {
                open.exec("ROLLBACK");
            } catch {}
            throw error;
        }
        statements = prepare(open);
        const totals = statements.totals.get() as { rows: number | bigint; bytes: number | bigint };
        totalRows = Number(totals.rows);
        totalBytes = Number(totals.bytes);
        const jobTotals = statements.jobTotals.get() as { rows: number | bigint; bytes: number | bigint };
        totalJobRows = Number(jobTotals.rows);
        totalJobBytes = Number(jobTotals.bytes);
    } catch (error) {
        shutdown();
        warn(error);
    }

    /** A short field, bounded and its cut recorded under `name`. */
    function short(value: string | null | undefined, name: string, truncation: RequestHistoryTruncation) {
        if (value === null || value === undefined) {
            delete truncation[name];
            return null;
        }
        const bounded = bound(String(value), REQUEST_HISTORY_BOUNDS.short);
        if (bounded.cut) {
            truncation[name] = bounded.cut;
        } else {
            delete truncation[name];
        }
        return bounded.text;
    }

    /** An id: kept whole, or not stored (null, its cut recorded under `name`) when over the bound. */
    function identity(value: string | null | undefined, name: string, truncation: RequestHistoryTruncation) {
        delete truncation[name];
        if (value === null || value === undefined) {
            return null;
        }
        const text = String(value);
        const bytes = utf8(text);
        if (bytes > REQUEST_HISTORY_BOUNDS.identity) {
            truncation[name] = { originalBytes: bytes, storedBytes: 0 };
            return null;
        }
        return text;
    }

    /** Removes the oldest rows until both caps hold; the totals change only once it committed. */
    function pruneTo(limit: number): void {
        if (!db) {
            return;
        }
        const requestsOver = totalRows > limit || totalBytes > maxBytes;
        const jobsOver = totalJobRows > limit || totalJobBytes > maxBytes;
        if (!requestsOver && !jobsOver) {
            return;
        }
        const after = transaction((s) => {
            let jobRows = totalJobRows;
            let jobBytes = totalJobBytes;
            if (jobRows > limit) {
                const removed = s.pruneJobs.all(jobRows - limit) as { bytes: number | bigint }[];
                for (const row of removed) {
                    jobRows--;
                    jobBytes -= Number(row.bytes);
                }
            }
            if (jobBytes > maxBytes) {
                const removed = s.pruneJobBytes.all(maxBytes) as { bytes: number | bigint }[];
                for (const row of removed) {
                    jobRows--;
                    jobBytes -= Number(row.bytes);
                }
            }
            let rows = totalRows;
            let bytes = totalBytes;
            while (requestsOver && (rows > limit || bytes > maxBytes)) {
                // Reading the next row's byte count can walk a large inline prompt in a v1 file.
                const removed = s.removeOldest.get() as { bytes: number | bigint } | undefined;
                if (!removed) {
                    rows = 0;
                    bytes = 0;
                    break;
                }
                rows--;
                bytes -= Number(removed.bytes);
            }
            return { rows, bytes, jobRows, jobBytes };
        });
        totalRows = after.rows;
        totalBytes = after.bytes;
        totalJobRows = after.jobRows;
        totalJobBytes = after.jobBytes;
    }

    /** Prunes after a write, with its own failure: the write itself already committed. */
    function pruneAfterWrite(): void {
        try {
            pruneTo(clampRequestHistoryLimit(limitOf()));
        } catch (error) {
            warn(error);
        }
    }

    type StateRow = {
        seq: number | bigint;
        status: string;
        content: number | bigint;
        exchange_count: number | bigint;
        exchanges_stored: number | bigint;
        truncation: string | null;
        bytes: number | bigint;
        model_id: string | null;
        profile_id: string | null;
        profile_name: string | null;
        provider: string | null;
        interceptions: number | bigint | null;
    };

    type RecordRow = SummaryRow & { error: string | null; prompt: string | null };

    /** Take one snapshot. Defer decoding large payloads to the turn that consumes each exchange. */
    function toRecord(row: RecordRow): RequestHistoryRecord {
        const summary = toSummary(row);
        const query =
            summary.bytes >= REQUEST_HISTORY_STREAM_BYTES ? statements!.largeExchanges : statements!.exchanges;
        const exchanges: RequestHistoryExchange[] | null = summary.content
            ? (
                  query.all(row.seq) as {
                      url: string;
                      header: string;
                      body: string | Uint8Array;
                      response: string | Uint8Array;
                      success: number | bigint;
                      status: number | bigint | null;
                      date: string;
                      response_type: string | null;
                  }[]
              ).map((exchange) => ({
                  url: exchange.url,
                  header: exchange.header,
                  get body() {
                      return (exchange.body = exchangeText(exchange.body));
                  },
                  set body(value: string) {
                      exchange.body = value;
                  },
                  get response() {
                      return (exchange.response = exchangeText(exchange.response));
                  },
                  set response(value: string) {
                      exchange.response = value;
                  },
                  success: Number(exchange.success) === 1,
                  status: nullableNumber(exchange.status),
                  date: exchange.date,
                  responseType: exchange.response_type,
              }))
            : null;
        return {
            ...summary,
            error: row.error,
            prompt: summary.content ? row.prompt : null,
            exchanges,
            truncation: parseTruncation(row.truncation),
        };
    }

    pruneAfterWrite();

    return {
        begin(summary) {
            const inserted = guard(false, () => {
                const id = String(summary.id);
                if (id === "" || Buffer.byteLength(id, "utf8") > REQUEST_HISTORY_BOUNDS.id) {
                    return false;
                }
                const truncation: RequestHistoryTruncation = {};
                const fields = {
                    jobId: identity(summary.jobId, "jobId", truncation),
                    source: short(summary.source, "source", truncation) ?? "",
                    mode: short(summary.mode, "mode", truncation) ?? "",
                    chaId: identity(summary.chaId, "chaId", truncation),
                    chatId: identity(summary.chatId, "chatId", truncation),
                    messageId: identity(summary.messageId, "messageId", truncation),
                    modelId: short(summary.modelId, "modelId", truncation),
                    profileId: identity(summary.profileId, "profileId", truncation),
                    profileName: short(summary.profileName, "profileName", truncation),
                    provider: short(summary.provider, "provider", truncation),
                };
                let prompt: string | null = null;
                if (summary.content && summary.prompt !== undefined) {
                    let json: string | undefined;
                    try {
                        json = JSON.stringify(summary.prompt);
                    } catch {
                        json = undefined;
                    }
                    if (json !== undefined) {
                        const bounded = bound(json, REQUEST_HISTORY_BOUNDS.prompt);
                        prompt = bounded.text;
                        if (bounded.cut) {
                            truncation.prompt = bounded.cut;
                        }
                    }
                }
                const truncationJson = truncationText(truncation);
                let bytes = REQUEST_HISTORY_ROW_OVERHEAD + utf8(id) + utf8(prompt) + utf8(truncationJson);
                for (const value of Object.values(fields)) {
                    bytes += utf8(value);
                }
                const startedAt = int(summary.startedAt) ?? int(now()) ?? 0;
                const created = transaction((s) => {
                    const { changes, lastInsertRowid } = s.insert.run({
                        id,
                        ...fields,
                        interceptions: size(summary.interceptions),
                        startedAt,
                        content: summary.content ? 1 : 0,
                        truncation: truncationJson,
                        bytes,
                    });
                    if (Number(changes) !== 1) return false;
                    if (prompt !== null) s.insertPrompt.run(lastInsertRowid, prompt);
                    return true;
                });
                if (!created) {
                    return false;
                }
                totalRows++;
                totalBytes += bytes;
                return true;
            });
            if (inserted) {
                pruneAfterWrite();
            }
        },
        setPrompt(id, text) {
            const added = guard(null as number | null, () =>
                transaction((s) => {
                    const row = s.awaitingPrompt.get(id) as Pick<StateRow, "seq" | "truncation" | "bytes"> | undefined;
                    if (!row || typeof text !== "string") {
                        return null;
                    }
                    const truncation = parseTruncation(row.truncation);
                    const bounded = bound(text, REQUEST_HISTORY_BOUNDS.prompt);
                    if (bounded.cut) {
                        truncation.prompt = bounded.cut;
                    }
                    const truncationJson = truncationText(truncation);
                    const added = bounded.bytes + utf8(truncationJson) - utf8(row.truncation);
                    s.insertPrompt.run(row.seq, bounded.text);
                    s.countPrompt.run(truncationJson, Number(row.bytes) + added, row.seq);
                    return added;
                }),
            );
            if (added !== null) {
                totalBytes += added;
                pruneAfterWrite();
            }
        },
        describe(id, model) {
            const changed = guard(false, () =>
                transaction((s) => {
                    const row = s.row.get(id) as StateRow | undefined;
                    if (!row || row.status !== "pending") {
                        return false;
                    }
                    const truncation = parseTruncation(row.truncation);
                    const previous = utf8(row.truncation);
                    const next = {
                        modelId:
                            model.modelId === undefined ? row.model_id : short(model.modelId, "modelId", truncation),
                        profileId:
                            model.profileId === undefined
                                ? row.profile_id
                                : identity(model.profileId, "profileId", truncation),
                        profileName:
                            model.profileName === undefined
                                ? row.profile_name
                                : short(model.profileName, "profileName", truncation),
                        provider:
                            model.provider === undefined ? row.provider : short(model.provider, "provider", truncation),
                    };
                    const truncationJson = truncationText(truncation);
                    const delta =
                        utf8(next.modelId) +
                        utf8(next.profileId) +
                        utf8(next.profileName) +
                        utf8(next.provider) +
                        utf8(truncationJson) -
                        (utf8(row.model_id) +
                            utf8(row.profile_id) +
                            utf8(row.profile_name) +
                            utf8(row.provider) +
                            previous);
                    s.describe.run({
                        ...next,
                        // A fixed column (`REQUEST_HISTORY_ROW_OVERHEAD`): no bytes of its own.
                        interceptions:
                            model.interceptions === undefined
                                ? nullableNumber(row.interceptions)
                                : size(model.interceptions),
                        truncation: truncationJson,
                        bytes: Number(row.bytes) + delta,
                        seq: row.seq,
                    });
                    return delta;
                }),
            );
            if (typeof changed === "number") {
                totalBytes += changed;
                pruneAfterWrite();
            }
        },
        firstByte(id, at) {
            const changed = guard(false, () => {
                const time = int(at) ?? int(now());
                return time !== null && Number(statements!.firstByte.run(time, id).changes) > 0;
            });
            if (changed) {
                pruneAfterWrite();
            }
        },
        countOverflow(id) {
            const changed = guard(
                false,
                () => Number(statements!.countOverflow.run(id, REQUEST_HISTORY_BOUNDS.exchanges).changes) > 0,
            );
            if (changed) pruneAfterWrite();
        },
        exchange(id, entry, cuts) {
            const result = guard(null, () =>
                transaction((s) => {
                    const row = s.row.get(id) as StateRow | undefined;
                    if (!row || Number(row.content) !== 1) {
                        return null;
                    }
                    const offered = Number(row.exchange_count) + 1;
                    let stored = Number(row.exchanges_stored);
                    let added = 0;
                    const truncation = parseTruncation(row.truncation);
                    if (stored < REQUEST_HISTORY_BOUNDS.exchanges) {
                        const index = stored;
                        const fields = {
                            url: bound(asText(entry.url), REQUEST_HISTORY_BOUNDS.url, int(cuts?.url) ?? undefined),
                            header: bound(
                                asText(entry.header),
                                REQUEST_HISTORY_BOUNDS.header,
                                int(cuts?.header) ?? undefined,
                            ),
                            body: bound(asText(entry.body), REQUEST_HISTORY_BOUNDS.body, int(cuts?.body) ?? undefined),
                            response: bound(
                                asText(entry.response),
                                REQUEST_HISTORY_BOUNDS.response,
                                int(cuts?.response) ?? undefined,
                            ),
                        };
                        const dateField = bound(asText(entry.date), REQUEST_HISTORY_BOUNDS.short);
                        const typeField =
                            entry.responseType === undefined || entry.responseType === null
                                ? null
                                : bound(asText(entry.responseType), REQUEST_HISTORY_BOUNDS.short);
                        const date = dateField.text;
                        const responseType = typeField?.text ?? null;
                        const cut: Record<string, Bounded> = { ...fields, date: dateField };
                        if (typeField) {
                            cut.responseType = typeField;
                        }
                        for (const [name, field] of Object.entries(cut)) {
                            if (field.cut) {
                                truncation[`exchange.${index}.${name}`] = field.cut;
                            }
                        }
                        s.insertExchange.run(
                            row.seq,
                            index,
                            fields.url.text,
                            fields.header.text,
                            fields.body.text,
                            fields.response.text,
                            entry.success ? 1 : 0,
                            int(entry.status),
                            date,
                            responseType,
                        );
                        stored++;
                        added =
                            REQUEST_HISTORY_EXCHANGE_OVERHEAD +
                            fields.url.bytes +
                            fields.header.bytes +
                            fields.body.bytes +
                            fields.response.bytes +
                            utf8(date) +
                            utf8(responseType);
                    }
                    const truncationJson = truncationText(truncation);
                    added += utf8(truncationJson) - utf8(row.truncation);
                    s.countExchange.run(offered, stored, truncationJson, Number(row.bytes) + added, row.seq);
                    return { added, stored };
                }),
            );
            if (!result) return false;
            totalBytes += result.added;
            pruneAfterWrite();
            return result.stored >= REQUEST_HISTORY_BOUNDS.exchanges;
        },
        finish(id, outcome) {
            const added = guard(null as number | null, () => {
                if (!END_STATUSES.includes(outcome.status)) {
                    return null;
                }
                return transaction((s) => {
                    const row = s.row.get(id) as StateRow | undefined;
                    if (!row || row.status !== "pending") {
                        return null;
                    }
                    const truncation = parseTruncation(row.truncation);
                    const providerCode = short(
                        isProviderCode(outcome.providerCode) ? outcome.providerCode : null,
                        "providerCode",
                        truncation,
                    );
                    let error: string | null = null;
                    if (outcome.error !== undefined && outcome.error !== null) {
                        const bounded = bound(asText(outcome.error), REQUEST_HISTORY_BOUNDS.error);
                        error = bounded.text;
                        if (bounded.cut) {
                            truncation.error = bounded.cut;
                        }
                    }
                    const truncationJson = truncationText(truncation);
                    const added = utf8(providerCode) + utf8(error) + utf8(truncationJson) - utf8(row.truncation);
                    s.finish.run({
                        status: outcome.status,
                        completedAt: int(outcome.completedAt) ?? int(now()),
                        httpStatus: int(outcome.httpStatus),
                        providerCode,
                        error,
                        requestBytes: size(outcome.requestBytes),
                        responseBytes: size(outcome.responseBytes),
                        truncation: truncationJson,
                        bytes: Number(row.bytes) + added,
                        seq: row.seq,
                    });
                    return added;
                });
            });
            if (added !== null) {
                totalBytes += added;
                pruneAfterWrite();
            }
        },
        list(query = {}) {
            return guard({ items: [], next: null }, () => {
                const pageSize = Math.min(LIST_MAX, Math.max(1, int(query.limit) ?? LIST_DEFAULT));
                let cursor: number | null = null;
                if (typeof query.cursor === "string" && /^[1-9][0-9]{0,15}$/.test(query.cursor)) {
                    const value = Number(query.cursor);
                    if (Number.isSafeInteger(value)) {
                        cursor = value;
                    }
                }
                const rows = statements!.list.all({
                    cursor,
                    chaId: query.chaId ?? null,
                    chatId: query.chatId ?? null,
                    jobId: query.jobId ?? null,
                    status: query.status ?? null,
                    limit: pageSize + 1,
                }) as SummaryRow[];
                const more = rows.length > pageSize;
                const page = more ? rows.slice(0, pageSize) : rows;
                return {
                    items: page.map(toSummary),
                    next: more ? String(page[page.length - 1].seq) : null,
                };
            });
        },
        get(id) {
            return guard(null, () => {
                const row = statements!.get.get(id) as RecordRow | undefined;
                return row ? toRecord(row) : null;
            });
        },
        beginJob(job) {
            guard(undefined, () => {
                const id = String(job.id);
                if (id === "" || utf8(id) > REQUEST_HISTORY_BOUNDS.id) {
                    return;
                }
                const cuts: RequestHistoryTruncation = {};
                const inserted = statements!.insertJob.get({
                    id,
                    kind: short(job.kind, "kind", cuts) ?? "",
                    chaId: identity(job.chaId, "chaId", cuts),
                    chatId: identity(job.chatId, "chatId", cuts),
                    startedAt: int(job.startedAt) ?? now(),
                }) as { bytes: number | bigint } | undefined;
                if (inserted) {
                    totalJobRows++;
                    totalJobBytes += Number(inserted.bytes);
                    pruneAfterWrite();
                }
            });
        },
        finishJob(id, end) {
            guard(undefined, () => {
                if (end.status !== "done" && end.status !== "error" && end.status !== "aborted") {
                    return;
                }
                const cuts: RequestHistoryTruncation = {};
                const timing = parseJobTiming(end.timing);
                const values = {
                    id: String(id),
                    status: end.status,
                    endedAt: int(end.endedAt) ?? now(),
                    errorStage: short(end.errorStage, "errorStage", cuts),
                    reason: short(end.reason, "reason", cuts),
                    timing: timing ? JSON.stringify(timing) : null,
                };
                const added = transaction((s) => {
                    const before = s.jobBytes.get(values.id) as { bytes: number | bigint } | undefined;
                    const changed = s.finishJob.run(values);
                    if (Number(changed.changes) !== 1) return 0;
                    const after = s.jobBytes.get(values.id) as { bytes: number | bigint };
                    return Number(after.bytes) - Number(before!.bytes);
                });
                totalJobBytes += added;
                pruneAfterWrite();
            });
        },
        listJobs(query = {}) {
            return guard<RequestHistoryJobPage>({ items: [], next: null }, () => {
                const pageSize = Math.min(LIST_MAX, Math.max(1, int(query.limit) ?? LIST_DEFAULT));
                let cursor: number | null = null;
                if (typeof query.cursor === "string" && /^[1-9][0-9]{0,15}$/.test(query.cursor)) {
                    const value = Number(query.cursor);
                    if (Number.isSafeInteger(value)) {
                        cursor = value;
                    }
                }
                const rows = statements!.listJobs.all({
                    cursor,
                    chaId: query.chaId ?? null,
                    chatId: query.chatId ?? null,
                    limit: pageSize + 1,
                }) as JobRow[];
                const more = rows.length > pageSize;
                const page = more ? rows.slice(0, pageSize) : rows;
                return { items: page.map(toJob), next: more ? String(page[page.length - 1].seq) : null };
            });
        },
        getJob(id) {
            return guard(null, () => {
                const row = statements!.getJob.get(String(id)) as JobRow | undefined;
                return row ? toJob(row) : null;
            });
        },
        deleteAll() {
            return guard<number | null>(null, () => {
                // The sequence is not reset: a cursor from before stays past every new row.
                const changes = Number(
                    transaction((s) => {
                        // Clear details in bulk so each request's cascade finds no rows.
                        db!.exec("DELETE FROM jobs; DELETE FROM request_prompts; DELETE FROM exchanges");
                        return s.deleteAll.run().changes;
                    }),
                );
                totalRows = 0;
                totalBytes = 0;
                totalJobRows = 0;
                totalJobBytes = 0;
                return changes;
            });
        },
        setShared(ids, at) {
            const changed = guard(0, () => {
                const time = at === null ? null : int(at);
                if (at !== null && time === null) {
                    return 0;
                }
                return transaction((s) => {
                    let changed = 0;
                    for (const id of new Set(ids)) {
                        changed += Number(s.share.run(time, id).changes);
                    }
                    return changed;
                });
            });
            if (changed > 0) {
                pruneAfterWrite();
            }
            return changed;
        },
        readShare(query, maxBytes) {
            return guard<RequestHistoryShareRead>({ status: "failed" }, () =>
                readTransaction((s): RequestHistoryShareRead => {
                    let jobId: string;
                    if ("jobId" in query) {
                        jobId = query.jobId;
                    } else {
                        const { requestId } = query;
                        const found = s.shareRequest.get(requestId) as Pick<SummaryRow, "job_id" | "bytes"> | undefined;
                        if (!found) {
                            return { status: "missing" };
                        }
                        if (found.job_id === null) {
                            const bytes = Number(found.bytes);
                            if (bytes > maxBytes) return { status: "tooLarge", bytes };
                            const row = s.get.get(requestId) as RecordRow | undefined;
                            if (!row) return { status: "missing" };
                            return { status: "ok", target: { jobId: null, requestId }, records: [toRecord(row)] };
                        }
                        jobId = found.job_id;
                    }
                    const size = s.jobSize.get(jobId) as { rows: number | bigint; bytes: number | bigint };
                    if (Number(size.rows) === 0) {
                        return { status: "missing" };
                    }
                    if (Number(size.bytes) > maxBytes) {
                        return { status: "tooLarge", bytes: Number(size.bytes) };
                    }
                    const rows = s.jobRecords.all(jobId) as RecordRow[];
                    return { status: "ok", target: { jobId, requestId: null }, records: rows.map(toRecord) };
                }),
            );
        },
        shareTargetOf(requestId) {
            return guard<RequestHistoryShareTarget | null>(null, () => {
                const found = statements!.jobOf.get(requestId) as { job_id: string | null } | undefined;
                return found?.job_id ? { jobId: found.job_id, requestId: null } : { jobId: null, requestId };
            });
        },
        clearShared(target) {
            return guard<string[] | null>(null, () =>
                transaction((s) => {
                    const rows = (
                        target.jobId !== null ? s.jobShared.all(target.jobId) : s.loneShared.all(target.requestId)
                    ) as { id: string }[];
                    if (target.jobId !== null) {
                        s.jobUnshare.run(target.jobId);
                    } else {
                        s.loneUnshare.run(target.requestId);
                    }
                    return rows.map((row) => row.id);
                }),
            );
        },
        storageMetrics: () => guard(null, () => storageMetrics(db!, options.file)),
        checkpointWal: () => guard(undefined, () => checkpointWal(db!)),
        incrementalVacuum: (vacuumOptions) => incrementalVacuum(() => db, vacuumOptions),
        pruneNow: () => guard(undefined, () => pruneTo(clampRequestHistoryLimit(limitOf()))),
        setLimits(limits) {
            if (limits.limit !== undefined) explicitLimit = clampRequestHistoryLimit(limits.limit);
            if (limits.maxBytes !== undefined && Number.isSafeInteger(limits.maxBytes) && limits.maxBytes > 0)
                maxBytes = limits.maxBytes;
            guard(undefined, () => pruneTo(clampRequestHistoryLimit(limitOf())));
        },
        prune(limit) {
            guard(undefined, () => pruneTo(clampRequestHistoryLimit(limit ?? limitOf())));
        },
        stats() {
            return guard({ rows: 0, bytes: 0 }, () => ({ rows: totalRows, bytes: totalBytes }));
        },
        available() {
            return db !== null && statements !== null;
        },
        close() {
            shutdown();
        },
    };
}
