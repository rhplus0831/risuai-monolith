import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/**
 * The server's persistent token counts: a cache in a file of its own (`save/data/tokenCounts.sqlite`)
 * behind `server/src/prompt/tokens.ts` `count`, kept whatever `useTokenizerCaching` says. Every row
 * can be counted again, so it is in no snapshot and no archive, and a read or write failure is a
 * miss or a skipped write, never the caller's error.
 *
 * A row is one count under the SHA-256 of the caller's key (the family, its count version and the
 * text; `tokenCountKey` in `tokens.ts`), hashed as UTF-16 so two JavaScript strings never share a
 * row unless they are equal. No text is stored. A count depends only on its text and tokenizer,
 * not on the resource database, so a restore or an import leaves the rows as they are.
 *
 * The size bound is on rows (`maxRows`, `TOKEN_COUNT_CACHE_MAX_ROWS` by default). A write that would
 * exceed it starts eviction toward 90%: each set removes at most 256 rows used longest ago in the
 * same transaction as its insert, continuing on later sets until the target is reached. Startup
 * trims to 90% in bounded transactions before serving.
 *
 * The server opens one cache (`server/src/app.ts`), so every client and every job shares its rows.
 */
export type TokenCountCache = {
    /** The count under `key`, or null. */
    get(key: string | CountDigest): number | null;
    /** Stores `count` under `key`; a key already stored is left as it is. */
    set(key: string | CountDigest, count: number): void;
    close(): void;
    /** The row count (0 when the file could not be opened). */
    stats(): { rows: number };
};

/** About 100 bytes a row with the index, so the bound is about 100 MB of file. */
export const TOKEN_COUNT_CACHE_MAX_ROWS = 1_000_000;
/** A hit moves a row's `used_at` only when it is older than this, so reads rarely write. */
const TOUCH_AFTER_MS = 60 * 60 * 1000;
/** The maximum number of rows evicted in one write transaction. */
const TRIM_ROWS_PER_SET = 256;

/** Only the digest of a count key can bypass hashing on the way to SQLite. */
type CountDigest = Buffer & { readonly countDigest: unique symbol };

/** Reuse the scalar cache's digest for the lookup and any subsequent write. */
export function tokenCountCacheKey(key: string | CountDigest): CountDigest {
    if (typeof key !== "string") return key;
    // UTF-16, not UTF-8: two different lone surrogates must not become the same replacement character.
    return createHash("sha256").update(Buffer.from(key, "utf16le")).digest() as CountDigest;
}

/**
 * Opens the cache in `options.file` (WAL mode). A file that cannot be opened leaves a cache that
 * serves and stores nothing, and counting works without it; the first failure of any kind logs one
 * warning. `trimRowsPerSet` and `now` are for tests.
 */
export function createTokenCountCache(options: {
    file: string;
    maxRows?: number;
    now?: () => number;
    trimRowsPerSet?: number;
}): TokenCountCache {
    const maxRows =
        Number.isSafeInteger(options.maxRows) && options.maxRows! > 0 ? options.maxRows! : TOKEN_COUNT_CACHE_MAX_ROWS;
    const trimRowsPerSet =
        Number.isSafeInteger(options.trimRowsPerSet) && options.trimRowsPerSet! > 0
            ? options.trimRowsPerSet!
            : TRIM_ROWS_PER_SET;
    const trimTarget = Math.floor(maxRows * 0.9);
    const now = options.now ?? Date.now;
    let db: DatabaseSync | null = null;
    let statements: {
        get: StatementSync;
        touch: StatementSync;
        put: StatementSync;
        oldest: StatementSync;
        remove: StatementSync;
        count: StatementSync;
    } | null = null;
    let rows = 0;
    let trimming = false;
    let warned = false;

    const warn = (error: unknown) => {
        if (!warned) {
            warned = true;
            console.warn(
                "[TokenCountCache] The token count cache failed; counts are computed without it:",
                error instanceof Error ? error.message : String(error),
            );
        }
    };

    try {
        mkdirSync(path.dirname(options.file), { recursive: true });
        db = new DatabaseSync(options.file);
        db.exec("PRAGMA journal_mode = WAL");
        db.exec("PRAGMA synchronous = NORMAL");
        db.exec(
            "CREATE TABLE IF NOT EXISTS counts (key BLOB PRIMARY KEY, count INTEGER NOT NULL, used_at INTEGER NOT NULL) WITHOUT ROWID",
        );
        db.exec("CREATE INDEX IF NOT EXISTS counts_used_at ON counts (used_at)");
        statements = {
            get: db.prepare("SELECT count, used_at FROM counts WHERE key = ?"),
            touch: db.prepare("UPDATE counts SET used_at = ? WHERE key = ?"),
            put: db.prepare("INSERT OR IGNORE INTO counts (key, count, used_at) VALUES (?, ?, ?)"),
            oldest: db.prepare("SELECT key FROM counts ORDER BY used_at ASC LIMIT ?"),
            remove: db.prepare("DELETE FROM counts WHERE key = ?"),
            count: db.prepare("SELECT COUNT(*) AS rows FROM counts"),
        };
        rows = Number((statements.count.get() as { rows: number }).rows);
        trimAtStartup();
    } catch (error) {
        warn(error);
        try {
            db?.close();
        } catch {}
        db = null;
        statements = null;
    }

    /** Removes up to `limit` rows used longest ago; returns how many went. */
    function evictOldest(limit: number): number {
        const oldest = statements!.oldest.all(limit) as { key: Uint8Array }[];
        let removed = 0;
        for (const row of oldest) {
            removed += Number(statements!.remove.run(row.key).changes);
        }
        return removed;
    }

    /** Before serving, a lowered bound is reached in transactions of at most the row budget each. */
    function trimAtStartup(): void {
        if (!db || !statements || rows <= maxRows) {
            return;
        }
        while (rows > trimTarget) {
            let removed: number;
            db.exec("BEGIN IMMEDIATE");
            try {
                removed = evictOldest(Math.min(trimRowsPerSet, rows - trimTarget));
                db.exec("COMMIT");
            } catch (error) {
                try {
                    db.exec("ROLLBACK");
                } catch {}
                throw error;
            }
            rows -= removed;
            if (removed === 0) {
                return;
            }
        }
    }

    return {
        get(key) {
            if (!statements) {
                return null;
            }
            try {
                const hashed = tokenCountCacheKey(key);
                const row = statements.get.get(hashed) as { count: number; used_at: number } | undefined;
                if (!row) {
                    return null;
                }
                const at = now();
                if (at - Number(row.used_at) > TOUCH_AFTER_MS) {
                    statements.touch.run(at, hashed);
                }
                return Number(row.count);
            } catch (error) {
                warn(error);
                return null;
            }
        },
        set(key, count) {
            if (!db || !statements || !Number.isSafeInteger(count) || count < 0) {
                return;
            }
            try {
                const hashed = tokenCountCacheKey(key);
                const nextTrimming = trimming || rows + 1 > maxRows;
                if (!nextTrimming) {
                    rows += Number(statements.put.run(hashed, count, now()).changes);
                    return;
                }
                let nextRows = rows;
                db.exec("BEGIN IMMEDIATE");
                try {
                    nextRows -= evictOldest(Math.min(trimRowsPerSet, Math.max(1, nextRows + 1 - trimTarget)));
                    if (nextRows < maxRows) {
                        nextRows += Number(statements.put.run(hashed, count, now()).changes);
                    }
                    db.exec("COMMIT");
                } catch (error) {
                    try {
                        db.exec("ROLLBACK");
                    } catch {}
                    throw error;
                }
                rows = nextRows;
                trimming = rows > trimTarget;
            } catch (error) {
                warn(error);
            }
        },
        close() {
            const open = db;
            db = null;
            statements = null;
            try {
                open?.close();
            } catch {}
        },
        stats() {
            if (!statements) {
                return { rows: 0 };
            }
            try {
                return { rows: Number((statements.count.get() as { rows: number }).rows) };
            } catch (error) {
                warn(error);
                return { rows: 0 };
            }
        },
    };
}
