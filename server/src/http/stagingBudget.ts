import fs from "node:fs/promises";
import { freeBytes, InsufficientStorageError, type DiskStatfs } from "./diskSpace.ts";
import { cleanupStaging } from "./spool.ts";

export type StagingBudget = ReturnType<typeof createStagingBudget>;
type Lease = { bytes: number; written: number; file: string; abandoned: boolean };

/** Shared by uploads and exports for one save directory, including files awaiting cleanup. */
export function createStagingBudget(directory: string, options: { statfs?: DiskStatfs; maxBytes?: number } = {}) {
    const maxBytes = options.maxBytes ?? 16 * 1024 ** 3;
    const leases = new Set<Lease>();
    let ceiling = Infinity;
    let tail: Promise<unknown> = Promise.resolve();
    const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
        const next = tail.then(run, run);
        tail = next.catch(() => {});
        return next;
    };
    const release = (lease: Lease) => {
        leases.delete(lease);
        if (!leases.size) ceiling = Infinity;
    };
    return {
        create(file: string) {
            const lease = { bytes: 0, written: 0, file, abandoned: false };
            let closed = false;
            return {
                reserve(bytes: number, signal?: AbortSignal) {
                    return exclusive(async () => {
                        signal?.throwIfAborted();
                        if (closed || !Number.isSafeInteger(bytes) || bytes < 0)
                            throw new Error("Invalid staging reservation");
                        for (const old of leases) {
                            if (!old.abandoned) continue;
                            const gone = await fs.lstat(old.file).then(
                                () => false,
                                (error: NodeJS.ErrnoException) => error.code === "ENOENT",
                            );
                            if (gone) release(old);
                        }
                        const total = [...leases].reduce((sum, item) => sum + item.bytes, 0) + bytes;
                        if (total > maxBytes) throw new InsufficientStorageError(total, maxBytes);
                        const disk = await freeBytes(directory, options);
                        signal?.throwIfAborted();
                        if (disk) {
                            // Keep the admission ceiling while leases overlap. Add back only completed
                            // writes: fresh statfs already deducted those bytes from available space.
                            const written = [...leases].reduce((sum, item) => sum + item.written, 0);
                            ceiling = Math.min(ceiling, disk.free + written);
                            const needed = Math.ceil(total + Math.max(total * 0.05, 64 * 1024 ** 2));
                            if (needed > ceiling) {
                                const available = ceiling;
                                if (!leases.size) ceiling = Infinity;
                                throw new InsufficientStorageError(needed, available);
                            }
                        }
                        lease.bytes += bytes;
                        leases.add(lease);
                    });
                },
                written(bytes: number) {
                    lease.written = Math.min(lease.bytes, lease.written + bytes);
                },
                async cleanup() {
                    closed = true;
                    await cleanupStaging(file);
                    await exclusive(async () => {
                        const gone = await fs.lstat(file).then(
                            () => false,
                            (error: NodeJS.ErrnoException) => error.code === "ENOENT",
                        );
                        if (gone) release(lease);
                        else lease.abandoned = true;
                    });
                },
            };
        },
    };
}
