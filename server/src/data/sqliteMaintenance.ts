import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

export type VacuumOptions = { stepPages?: number; maxSteps?: number; shouldStop?: () => boolean };
export type StorageMetrics = ReturnType<typeof vacuumMetrics> & { walBytes: number };

function pragma(db: DatabaseSync, name: string): number {
    return Number(Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]);
}

/** Set before WAL allocates the first page; existing databases keep their original mode. */
export function initializeAutoVacuum(db: DatabaseSync): void {
    if (pragma(db, "page_count") === 0) db.exec("PRAGMA auto_vacuum = INCREMENTAL");
}

/** Snapshot compaction reads only page counts and the vacuum mode of the private copy. */
export function vacuumMetrics(db: DatabaseSync) {
    return {
        pageCount: pragma(db, "page_count"),
        freelistCount: pragma(db, "freelist_count"),
        autoVacuum: pragma(db, "auto_vacuum"),
    };
}

export function storageMetrics(db: DatabaseSync, file: string): StorageMetrics {
    let walBytes = 0;
    try {
        walBytes = statSync(`${file}-wal`).size;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return { ...vacuumMetrics(db), walBytes };
}

/** No busy wait: readers can defer truncation until the next maintenance pass. */
export function checkpointWal(db: DatabaseSync): void {
    const timeout = pragma(db, "busy_timeout");
    try {
        db.exec("PRAGMA busy_timeout = 0");
        const result = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get()!;
        if (Number(result.busy) === 0 && Number(result.log) === Number(result.checkpointed)) {
            db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        }
    } finally {
        db.exec(`PRAGMA busy_timeout = ${timeout}`);
    }
}

/** Bounded synchronous steps, yielding to requests and rechecking admission between each. */
export async function incrementalVacuum(open: () => DatabaseSync | null, options: VacuumOptions = {}) {
    const stepPages = Math.min(256, Math.max(1, Math.floor(options.stepPages ?? 64)));
    const maxSteps = Math.min(64, Math.max(0, Math.floor(options.maxSteps ?? 4)));
    if (!Number.isFinite(stepPages) || !Number.isFinite(maxSteps)) throw new Error("Invalid vacuum limits");
    let pagesFreed = 0;
    for (let step = 0; step < maxSteps; step++) {
        if (options.shouldStop?.()) break;
        const db = open();
        if (!db || db.isTransaction || pragma(db, "auto_vacuum") !== 2) break;
        const before = pragma(db, "freelist_count");
        if (!before) break;
        db.exec(`PRAGMA incremental_vacuum(${stepPages})`);
        const freed = before - pragma(db, "freelist_count");
        pagesFreed += freed;
        if (freed <= 0) break;
        await setImmediate();
    }
    return { pagesFreed };
}
