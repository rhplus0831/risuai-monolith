/**
 * Runs export scrubbing off the serving thread and waits for the worker to end before staging can be
 * removed. The worker's heap is limited (`HEAP_MB`), so a database too large to walk ends the worker
 * with an `ArchiveRejectedError` for the user instead of the server running out of memory; the limit
 * does not bound SQLite's own memory. Any other failure is logged and stays a plain error.
 */
import { Worker } from "node:worker_threads";
import { ArchiveRejectedError } from "../archive.ts";
import type { ExportScrubWorkerMessage } from "./worker.ts";

/** The worker's old-generation limit, the restore worker's default. */
const HEAP_MB = 2048;

export type ExportScrubInput = { source: string; output: string; partial: boolean };
export type ExportScrubResult = { selectedKeys: string[]; referencedKeys: string[] };

export function runExportScrubWorker(input: ExportScrubInput, signal?: AbortSignal): Promise<ExportScrubResult> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason);
            return;
        }
        let worker: Worker;
        try {
            worker = new Worker(new URL("./worker.ts", import.meta.url), {
                workerData: input,
                resourceLimits: { maxOldGenerationSizeMb: HEAP_MB, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
            });
        } catch (error) {
            console.error("[Server] Backup export scrub failed:", error);
            reject(error instanceof Error ? error : new Error(String(error)));
            return;
        }
        let settled = false;
        const settle = (outcome: { result: ExportScrubResult } | { error: unknown }) => {
            if (settled) {
                return;
            }
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            void worker
                .terminate()
                .catch(() => {})
                .then(() => ("result" in outcome ? resolve(outcome.result) : reject(outcome.error)));
        };
        const onAbort = () => settle({ error: signal?.reason });
        signal?.addEventListener("abort", onAbort, { once: true });
        const fail = (error: Error) => {
            if (settled) {
                return;
            }
            console.error("[Server] Backup export scrub failed:", error);
            settle({ error });
        };
        worker.on("message", (message: ExportScrubWorkerMessage) => {
            switch (message.type) {
                case "done":
                    settle({ result: message.result });
                    break;
                case "error":
                    fail(new Error(message.message));
                    break;
            }
        });
        worker.on("error", (error: Error & { code?: string }) => {
            if (error.code === "ERR_WORKER_OUT_OF_MEMORY") {
                // A refusal of this database, not a fault: the export route answers it to the user.
                settle({
                    error: new ArchiveRejectedError("The database is too large for this server's export memory limit"),
                });
                return;
            }
            fail(new Error(error.message));
        });
        worker.on("exit", (code) => fail(new Error(`The export scrub stopped before it finished (exit code ${code})`)));
    });
}
