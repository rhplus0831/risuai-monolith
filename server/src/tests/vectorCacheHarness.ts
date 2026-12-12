import { DatabaseSync } from "node:sqlite";
import { createVectorCache } from "../data/vectorCache.ts";

/** Inspect committed rows independently of the cache's accounting and in-memory entries. */
export function openTestVectorCache(options: Parameters<typeof createVectorCache>[0]) {
    return {
        ...createVectorCache(options),
        storedStats() {
            const db = new DatabaseSync(options.file, { readOnly: true });
            try {
                const row = db.prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(bytes), 0) AS bytes FROM vectors").get()!;
                return { rows: Number(row.rows), bytes: Number(row.bytes) };
            } finally {
                db.close();
            }
        },
    };
}
