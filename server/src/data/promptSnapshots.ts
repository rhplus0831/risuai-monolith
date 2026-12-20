import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
    isMessageGenerationCost,
    isMessageTokenUsage,
    type MessageGenerationCost,
    type MessageTokenUsage,
} from "../../../shared/llm/usage.ts";
import type { PromptSnapshotRecord, PromptSnapshotSummary } from "../../../shared/promptSnapshots.ts";
import { isValidResourceId } from "../../../shared/resources.ts";
import { checkpointWal, incrementalVacuum, initializeAutoVacuum, type VacuumOptions } from "./sqliteMaintenance.ts";

/**
 * Durable per-chat prompt snapshot store (`save/data/prompt-snapshots.sqlite`).
 *
 * Captures the redacted provider wire request body, normalized token usage, and USD cost for
 * chat send generations (`source === "send"`), independently of `providers.requestHistoryContent`.
 * Diagnostic/inspection data only: excluded from backups, exports, and resource sync.
 *
 * Bounds:
 * - Each `wire_body` is bounded to 2 MiB at a valid UTF-8 boundary (`truncated = 1` when cut).
 * - Per-chat retention keeps the newest `perChatLimit` snapshots (default 50) per `(cha_id, chat_id)`,
 *   so noisy auxiliary requests or other chats cannot evict a chat's recent comparison window.
 * - Global stored bytes stay within `maxBytes` (default 128 MiB), pruning oldest rows first.
 */

export const PROMPT_SNAPSHOTS_DEFAULT_PER_CHAT = 50;
export const PROMPT_SNAPSHOTS_DEFAULT_MAX_BYTES = 128 * 1024 * 1024;
export const PROMPT_SNAPSHOT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const ROW_OVERHEAD_BYTES = 256;
const SCHEMA_VERSION = 1;

export type PromptSnapshotBegin = {
    requestId: string;
    jobId: string | null;
    chaId: string;
    chatId: string;
    messageId: string | null;
    createdAt?: number;
};

export type PromptSnapshotModel = {
    modelId?: string | null;
    provider?: string | null;
    endpoint?: string | null;
};

export type PromptSnapshots = {
    available(): boolean;
    begin(entry: PromptSnapshotBegin): void;
    describe(requestId: string, model: PromptSnapshotModel): void;
    setWireBody(requestId: string, wireBody: string, endpoint?: string | null): void;
    setUsage(requestId: string, usage: MessageTokenUsage | null, cost: MessageGenerationCost | null): void;
    listByChat(chaId: string, chatId: string): PromptSnapshotSummary[];
    get(idOrRequestId: string): PromptSnapshotRecord | null;
    deleteByChat(chaId: string, chatId: string): number | null;
    deleteAll(): number | null;
    pruneNow(): void;
    incrementalVacuum(options?: VacuumOptions): Promise<void>;
    checkpointWal(): void;
    close(): void;
};

type SnapshotRow = {
    seq: number;
    id: string;
    request_id: string;
    job_id: string | null;
    cha_id: string;
    chat_id: string;
    message_id: string | null;
    model_id: string | null;
    provider: string | null;
    endpoint: string | null;
    created_at: number;
    usage_json: string | null;
    cost_json: string | null;
    wire_body?: string | null;
    has_wire_body?: number;
    wire_body_bytes: number;
    truncated: number;
    bytes: number;
};

function truncateUtf8(
    text: string,
    maxBytes: number,
): { value: string; originalBytes: number; storedBytes: number; truncated: boolean } {
    const buf = Buffer.from(text, "utf8");
    if (buf.length <= maxBytes) {
        return { value: text, originalBytes: buf.length, storedBytes: buf.length, truncated: false };
    }
    // Step back from any multi-byte UTF-8 continuation bytes (`10xxxxxx`).
    let end = maxBytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
    const value = buf.subarray(0, end).toString("utf8");
    return { value, originalBytes: buf.length, storedBytes: end, truncated: true };
}

function boundShort(value: string | null | undefined, maxBytes = 1024): string | null {
    if (typeof value !== "string" || value.length === 0) return null;
    return truncateUtf8(value, maxBytes).value;
}

function parseUsageJson(raw: string | null): MessageTokenUsage | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        return isMessageTokenUsage(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function parseCostJson(raw: string | null): MessageGenerationCost | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        return isMessageGenerationCost(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function rowToSummary(row: SnapshotRow): PromptSnapshotSummary {
    return {
        id: row.id,
        requestId: row.request_id,
        jobId: row.job_id,
        chaId: row.cha_id,
        chatId: row.chat_id,
        messageId: row.message_id,
        messageIndex: null,
        replyPreview: null,
        modelId: row.model_id,
        provider: row.provider,
        endpoint: row.endpoint,
        createdAt: row.created_at,
        usage: parseUsageJson(row.usage_json),
        cost: parseCostJson(row.cost_json),
        hasWireBody:
            row.wire_body !== undefined
                ? typeof row.wire_body === "string" && row.wire_body.length > 0
                : Boolean(row.has_wire_body),
        wireBodyBytes: row.wire_body_bytes,
        truncated: Boolean(row.truncated),
    };
}

function rowToRecord(row: SnapshotRow): PromptSnapshotRecord {
    return {
        ...rowToSummary(row),
        wireBody: row.wire_body ?? null,
    };
}

function sanitizeEndpoint(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        return boundShort(`${parsed.origin}${parsed.pathname}`, 512);
    } catch {
        return boundShort(url.split("?")[0], 512);
    }
}

export function createPromptSnapshots(options: {
    filePath: string;
    perChatLimit?: number;
    maxBytes?: number;
    now?: () => number;
}): PromptSnapshots {
    const perChatLimit = Math.max(
        1,
        Math.min(500, Math.floor(options.perChatLimit ?? PROMPT_SNAPSHOTS_DEFAULT_PER_CHAT)),
    );
    const maxBytes = Math.max(64 * 1024, Math.floor(options.maxBytes ?? PROMPT_SNAPSHOTS_DEFAULT_MAX_BYTES));
    const now = options.now ?? Date.now;

    let db: DatabaseSync | null = null;
    let totalBytes = 0;
    let warned = false;

    const warnOnce = (action: string, error: unknown) => {
        if (!warned) {
            warned = true;
            console.warn(`[PromptSnapshots] ${action} failed:`, error);
        }
    };

    try {
        mkdirSync(path.dirname(options.filePath), { recursive: true });
        const open = new DatabaseSync(options.filePath);
        open.exec("PRAGMA journal_mode = WAL");
        open.exec("PRAGMA synchronous = NORMAL");
        initializeAutoVacuum(open);
        open.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
        const verRow = open.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
            { value: string } | undefined;
        const version = verRow ? Number(verRow.value) : 0;
        if (version > SCHEMA_VERSION) {
            console.warn(`[PromptSnapshots] Newer schema version ${version} (> ${SCHEMA_VERSION}); store inert.`);
            open.close();
        } else {
            open.exec(
                "CREATE TABLE IF NOT EXISTS prompt_snapshots (" +
                    "seq INTEGER PRIMARY KEY AUTOINCREMENT, " +
                    "id TEXT NOT NULL UNIQUE, " +
                    "request_id TEXT NOT NULL UNIQUE, " +
                    "job_id TEXT, " +
                    "cha_id TEXT NOT NULL, " +
                    "chat_id TEXT NOT NULL, " +
                    "message_id TEXT, " +
                    "model_id TEXT, " +
                    "provider TEXT, " +
                    "endpoint TEXT, " +
                    "created_at INTEGER NOT NULL, " +
                    "usage_json TEXT, " +
                    "cost_json TEXT, " +
                    "wire_body TEXT, " +
                    "wire_body_bytes INTEGER NOT NULL DEFAULT 0, " +
                    "truncated INTEGER NOT NULL DEFAULT 0, " +
                    "bytes INTEGER NOT NULL DEFAULT 0" +
                    ")",
            );
            open.exec("CREATE INDEX IF NOT EXISTS prompt_snapshots_chat ON prompt_snapshots (cha_id, chat_id, seq)");
            open.exec(
                "CREATE INDEX IF NOT EXISTS prompt_snapshots_msg ON prompt_snapshots (cha_id, chat_id, message_id, seq) WHERE message_id IS NOT NULL",
            );
            if (version < SCHEMA_VERSION) {
                open.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)").run(
                    String(SCHEMA_VERSION),
                );
            }
            const sumRow = open.prepare("SELECT COALESCE(SUM(bytes), 0) AS total FROM prompt_snapshots").get() as {
                total: number;
            };
            totalBytes = Number(sumRow?.total ?? 0);
            db = open;
        }
    } catch (error) {
        warnOnce("open", error);
        db = null;
    }

    const runSafe = <T>(action: string, fallback: T, fn: (conn: DatabaseSync) => T): T => {
        if (!db) return fallback;
        try {
            return fn(db);
        } catch (error) {
            warnOnce(action, error);
            return fallback;
        }
    };

    const pruneChat = (conn: DatabaseSync, chaId: string, chatId: string) => {
        const overflow = conn
            .prepare(
                "SELECT seq, bytes FROM prompt_snapshots WHERE cha_id = ? AND chat_id = ? ORDER BY seq DESC LIMIT -1 OFFSET ?",
            )
            .all(chaId, chatId, perChatLimit) as { seq: number; bytes: number }[];
        if (overflow.length === 0) return;
        const del = conn.prepare("DELETE FROM prompt_snapshots WHERE seq = ?");
        for (const row of overflow) {
            del.run(row.seq);
            totalBytes = Math.max(0, totalBytes - Number(row.bytes ?? 0));
        }
    };

    const pruneGlobal = (conn: DatabaseSync) => {
        if (totalBytes <= maxBytes) return;
        const rows = conn.prepare("SELECT seq, bytes FROM prompt_snapshots ORDER BY seq ASC").all() as {
            seq: number;
            bytes: number;
        }[];
        const del = conn.prepare("DELETE FROM prompt_snapshots WHERE seq = ?");
        for (const row of rows) {
            if (totalBytes <= maxBytes) break;
            del.run(row.seq);
            totalBytes = Math.max(0, totalBytes - Number(row.bytes ?? 0));
        }
    };

    return {
        available: () => db !== null,

        begin(entry) {
            runSafe("begin", undefined, (conn) => {
                // The per-chat prune, list and delete queries match the whole id, so both ids are stored
                // unchanged. The routes refuse an invalid id, so a snapshot under one could never be
                // listed or cleared per chat.
                if (
                    !entry.requestId ||
                    entry.requestId.length > 256 ||
                    !isValidResourceId(entry.chaId) ||
                    !isValidResourceId(entry.chatId)
                ) {
                    return;
                }
                const createdAt = entry.createdAt ?? now();
                const initialBytes = ROW_OVERHEAD_BYTES;
                const info = conn
                    .prepare(
                        "INSERT OR IGNORE INTO prompt_snapshots " +
                            "(id, request_id, job_id, cha_id, chat_id, message_id, created_at, bytes) " +
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    )
                    .run(
                        entry.requestId,
                        entry.requestId,
                        boundShort(entry.jobId, 256),
                        entry.chaId,
                        entry.chatId,
                        boundShort(entry.messageId, 256),
                        createdAt,
                        initialBytes,
                    );
                if (Number(info.changes) > 0) {
                    totalBytes += initialBytes;
                    pruneChat(conn, entry.chaId, entry.chatId);
                    pruneGlobal(conn);
                }
            });
        },

        describe(requestId, model) {
            runSafe("describe", undefined, (conn) => {
                const sets: string[] = [];
                const params: (string | null)[] = [];
                if (model.modelId !== undefined) {
                    sets.push("model_id = ?");
                    params.push(boundShort(model.modelId, 512));
                }
                if (model.provider !== undefined) {
                    sets.push("provider = ?");
                    params.push(boundShort(model.provider, 256));
                }
                if (model.endpoint !== undefined) {
                    sets.push("endpoint = ?");
                    params.push(sanitizeEndpoint(model.endpoint));
                }
                if (sets.length === 0) return;
                params.push(requestId);
                conn.prepare(`UPDATE prompt_snapshots SET ${sets.join(", ")} WHERE request_id = ?`).run(...params);
            });
        },

        setWireBody(requestId, wireBody, endpoint) {
            runSafe("setWireBody", undefined, (conn) => {
                const existing = conn
                    .prepare("SELECT seq, wire_body, bytes FROM prompt_snapshots WHERE request_id = ?")
                    .get(requestId) as { seq: number; wire_body: string | null; bytes: number } | undefined;
                // Keep the first exchange's wire body (the initial prompt sent to the model).
                if (!existing || existing.wire_body !== null) return;

                const cut = truncateUtf8(wireBody, PROMPT_SNAPSHOT_MAX_BODY_BYTES);
                const newBytes = Number(existing.bytes) + cut.storedBytes;
                const cleanEndpoint = endpoint !== undefined ? sanitizeEndpoint(endpoint) : undefined;
                if (cleanEndpoint !== undefined) {
                    conn.prepare(
                        "UPDATE prompt_snapshots SET wire_body = ?, wire_body_bytes = ?, truncated = ?, endpoint = COALESCE(endpoint, ?), bytes = ? WHERE request_id = ?",
                    ).run(cut.value, cut.originalBytes, cut.truncated ? 1 : 0, cleanEndpoint, newBytes, requestId);
                } else {
                    conn.prepare(
                        "UPDATE prompt_snapshots SET wire_body = ?, wire_body_bytes = ?, truncated = ?, bytes = ? WHERE request_id = ?",
                    ).run(cut.value, cut.originalBytes, cut.truncated ? 1 : 0, newBytes, requestId);
                }
                totalBytes += cut.storedBytes;
                pruneGlobal(conn);
            });
        },

        setUsage(requestId, usage, cost) {
            runSafe("setUsage", undefined, (conn) => {
                const existing = conn
                    .prepare("SELECT usage_json, cost_json, bytes FROM prompt_snapshots WHERE request_id = ?")
                    .get(requestId) as
                    { usage_json: string | null; cost_json: string | null; bytes: number } | undefined;
                if (!existing) return;

                const usageJson = usage ? JSON.stringify(usage) : null;
                const costJson = cost ? JSON.stringify(cost) : null;
                const prevExtra =
                    (existing.usage_json ? Buffer.byteLength(existing.usage_json, "utf8") : 0) +
                    (existing.cost_json ? Buffer.byteLength(existing.cost_json, "utf8") : 0);
                const nextExtra =
                    (usageJson ? Buffer.byteLength(usageJson, "utf8") : 0) +
                    (costJson ? Buffer.byteLength(costJson, "utf8") : 0);
                const delta = nextExtra - prevExtra;
                const newBytes = Math.max(ROW_OVERHEAD_BYTES, Number(existing.bytes) + delta);

                conn.prepare(
                    "UPDATE prompt_snapshots SET usage_json = ?, cost_json = ?, bytes = ? WHERE request_id = ?",
                ).run(usageJson, costJson, newBytes, requestId);
                totalBytes = Math.max(0, totalBytes + delta);
                pruneGlobal(conn);
            });
        },

        listByChat(chaId, chatId) {
            return runSafe("listByChat", [], (conn) => {
                const rows = conn
                    .prepare(
                        "SELECT seq, id, request_id, job_id, cha_id, chat_id, message_id, model_id, provider, endpoint, " +
                            "created_at, usage_json, cost_json, (wire_body IS NOT NULL AND length(wire_body) > 0) AS has_wire_body, " +
                            "wire_body_bytes, truncated, bytes " +
                            "FROM prompt_snapshots WHERE cha_id = ? AND chat_id = ? ORDER BY seq ASC",
                    )
                    .all(chaId, chatId) as SnapshotRow[];
                return rows.map(rowToSummary);
            });
        },

        get(idOrRequestId) {
            return runSafe("get", null, (conn) => {
                const row = conn
                    .prepare(
                        "SELECT seq, id, request_id, job_id, cha_id, chat_id, message_id, model_id, provider, endpoint, " +
                            "created_at, usage_json, cost_json, wire_body, wire_body_bytes, truncated, bytes " +
                            "FROM prompt_snapshots WHERE id = ? OR request_id = ? LIMIT 1",
                    )
                    .get(idOrRequestId, idOrRequestId) as SnapshotRow | undefined;
                return row ? rowToRecord(row) : null;
            });
        },

        deleteByChat(chaId, chatId) {
            return runSafe("deleteByChat", null, (conn) => {
                const sum = conn
                    .prepare(
                        "SELECT COALESCE(SUM(bytes), 0) AS total FROM prompt_snapshots WHERE cha_id = ? AND chat_id = ?",
                    )
                    .get(chaId, chatId) as { total: number };
                const info = conn
                    .prepare("DELETE FROM prompt_snapshots WHERE cha_id = ? AND chat_id = ?")
                    .run(chaId, chatId);
                totalBytes = Math.max(0, totalBytes - Number(sum?.total ?? 0));
                return Number(info.changes);
            });
        },

        deleteAll() {
            return runSafe("deleteAll", null, (conn) => {
                const info = conn.prepare("DELETE FROM prompt_snapshots").run();
                totalBytes = 0;
                return Number(info.changes);
            });
        },

        pruneNow() {
            runSafe("pruneNow", undefined, (conn) => {
                const chats = conn.prepare("SELECT DISTINCT cha_id, chat_id FROM prompt_snapshots").all() as {
                    cha_id: string;
                    chat_id: string;
                }[];
                for (const chat of chats) {
                    pruneChat(conn, chat.cha_id, chat.chat_id);
                }
                pruneGlobal(conn);
            });
        },

        async incrementalVacuum(vacuumOptions) {
            if (!db) return;
            await incrementalVacuum(() => db, vacuumOptions);
        },

        checkpointWal() {
            if (!db) return;
            try {
                checkpointWal(db);
            } catch (error) {
                warnOnce("checkpointWal", error);
            }
        },

        close() {
            if (!db) return;
            const open = db;
            db = null;
            try {
                open.close();
            } catch (error) {
                warnOnce("close", error);
            }
        },
    };
}
