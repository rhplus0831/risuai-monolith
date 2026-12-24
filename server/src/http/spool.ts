import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { HTTPException } from "hono/http-exception";

export const SPACE_CHECK_BYTES = 4 * 1024 * 1024;
/** How long an upload may send nothing. A dead connection would otherwise hold its import for hours. */
const SPOOL_IDLE_TIMEOUT_MS = 60_000;

/**
 * Upload bodies spooled to disk and streamed answers, for the routes that take a whole file as the
 * raw body (the backup import, the module import): the body goes to a staging folder under
 * `save/.tmp/` with a byte count, never into memory, and the module import answers NDJSON lines.
 */

/** A unique staging folder `<prefix>-<uuid>` under `tmpPath` (`save/.tmp`, which the storage routes empty at startup). */
export async function makeStaging(
    tmpPath: string,
    prefix: string,
    beforeCreate?: (directory: string) => Promise<void>,
): Promise<string> {
    await retryStagingCleanup();
    if (failedStaging.size >= 1024) throw new Error("Staging cleanup backlog is full");
    const dir = path.join(tmpPath, `${prefix}-${randomUUID()}`);
    await beforeCreate?.(dir);
    await fs.mkdir(dir, { recursive: true });
    return dir;
}

/**
 * Writes the request body to `file`, counting bytes; false past `limit` (the body is cancelled, and
 * the partial file is left for the caller, which removes its staging folder). An aborted `signal`
 * cancels the body and throws its reason. A body that sends nothing for `SPOOL_IDLE_TIMEOUT_MS` is
 * cancelled too and throws a 408. When supplied, `checkSpace` checks the next write allowance
 * before opening the file and after each 4 MiB written, even within a single body chunk.
 */
export async function spool(
    body: ReadableStream<Uint8Array>,
    file: string,
    limit: number,
    signal?: AbortSignal,
    checkSpace?: (bytes: number) => Promise<void>,
    onChunk?: (chunk: Uint8Array) => void,
    durable = false,
    onWrite?: (bytes: number) => void,
): Promise<boolean> {
    let writeAllowance = Infinity;
    if (checkSpace) {
        writeAllowance = Math.min(limit, SPACE_CHECK_BYTES);
        await checkSpace(writeAllowance);
    }
    const reader = body.getReader();
    const out = await fs.open(file, "wx").catch((error) => {
        reader.releaseLock();
        throw error;
    });
    const onAbort = () => void reader.cancel().catch(() => {});
    let stalled = false;
    let total = 0;
    try {
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) {
            onAbort();
            signal.throwIfAborted();
        }
        while (true) {
            const idle = setTimeout(() => {
                stalled = true;
                onAbort();
            }, SPOOL_IDLE_TIMEOUT_MS);
            const { value, done } = await reader.read().finally(() => clearTimeout(idle));
            signal?.throwIfAborted();
            // A cancelled read ends like a complete body, so the partial file must not pass for one.
            if (stalled) {
                const message = "The upload stopped sending data";
                throw new HTTPException(408, { message, res: Response.json({ error: message }, { status: 408 }) });
            }
            if (done) {
                if (durable) await out.sync();
                return true;
            }
            if (total + value.byteLength > limit) {
                await reader.cancel().catch(() => {});
                return false;
            }
            onChunk?.(value);
            let written = 0;
            while (written < value.byteLength) {
                if (checkSpace && writeAllowance === 0) {
                    writeAllowance = Math.min(limit - total, SPACE_CHECK_BYTES);
                    await checkSpace(writeAllowance);
                }
                signal?.throwIfAborted();
                const length = Math.min(value.byteLength - written, writeAllowance);
                const { bytesWritten } = await out.write(value, written, length);
                onWrite?.(bytesWritten);
                written += bytesWritten;
                total += bytesWritten;
                writeAllowance -= bytesWritten;
            }
        }
    } finally {
        signal?.removeEventListener("abort", onAbort);
        reader.releaseLock();
        await out.close();
    }
}

/** One NDJSON line: `value` as JSON, then `\n`, in UTF-8. */
export function ndjsonLine(value: unknown): Uint8Array {
    return Buffer.from(`${JSON.stringify(value)}\n`, "utf-8");
}

const failedStaging = new Set<string>();
let retrying: Promise<void> | undefined;
/** Best effort immediate removal; a transient failure stays eligible for periodic retry. */
export async function cleanupStaging(file: string): Promise<void> {
    try {
        await fs.rm(file, { recursive: true, force: true });
        failedStaging.delete(file);
    } catch (error) {
        if (!failedStaging.has(file)) console.error("Staging cleanup deferred:", file, error);
        if (failedStaging.size < 1024) failedStaging.add(file);
    }
}
export function retryStagingCleanup(): Promise<void> {
    retrying ??= (async () => {
        for (const file of [...failedStaging]) await cleanupStaging(file);
    })().finally(() => {
        retrying = undefined;
    });
    return retrying;
}
