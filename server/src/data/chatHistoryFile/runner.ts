import { Worker } from "node:worker_threads";
import type { ChatHistoryFileReport } from "../chatHistoryStore.ts";
import { ChatHistoryFileRefusal } from "./validate.ts";

/**
 * Runs one history file task in a new worker (`worker.ts`): `copy` writes the export's compact copy of
 * the live history file (`copy.ts`), `validate` walks an uploaded file before its import
 * (`validate.ts`). The worker's old generation is limited (`HEAP_MB`), so a file too large to walk ends
 * the worker and refuses the file instead of the server running out of memory.
 */

export type ChatHistoryFileTask = { task: "copy"; source: string; output: string } | { task: "validate"; file: string };

type TaskResults = { copy: { size: number }; validate: ChatHistoryFileReport };

export type ChatHistoryFileWorkerMessage =
    | { type: "done"; result: TaskResults[ChatHistoryFileTask["task"]] }
    /** `known`: a refusal of the file (its message is for the user); otherwise an unexpected failure. */
    | { type: "error"; message: string; known: boolean };

/** The worker's old-generation limit, the restore worker's default. */
const HEAP_MB = 2048;

/**
 * Runs `task` and settles once, only after the worker has ended (`terminate` awaited), so nothing
 * writes into a staging folder its caller removes afterwards: with the task's answer; with a
 * `ChatHistoryFileRefusal` for a refusal the worker reported or a walk past the memory limit; with an
 * `Error` for any other failure, which is logged; or with `signal`'s reason once it aborts, which
 * terminates the worker.
 */
export function runChatHistoryFileWorker<T extends ChatHistoryFileTask>(
    task: T,
    options: { signal: AbortSignal },
): Promise<TaskResults[T["task"]]> {
    const { signal } = options;
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason);
            return;
        }
        let worker: Worker;
        try {
            worker = new Worker(new URL("./worker.ts", import.meta.url), {
                workerData: task,
                resourceLimits: { maxOldGenerationSizeMb: HEAP_MB, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
            });
        } catch (error) {
            reject(error);
            return;
        }
        let settled = false;
        const settle = (outcome: { result: TaskResults[T["task"]] } | { error: unknown }) => {
            if (settled) {
                return;
            }
            settled = true;
            signal.removeEventListener("abort", onAbort);
            void worker
                .terminate()
                .catch(() => {})
                .then(() => ("result" in outcome ? resolve(outcome.result) : reject(outcome.error)));
        };
        const fail = (error: Error) => {
            console.error(`[ChatHistory] The history file ${task.task} failed:`, error.message);
            settle({ error });
        };
        const onAbort = () => settle({ error: signal.reason });
        signal.addEventListener("abort", onAbort, { once: true });
        worker.on("message", (message: ChatHistoryFileWorkerMessage) => {
            if (settled) {
                return;
            }
            if (message.type === "done") {
                settle({ result: message.result as TaskResults[T["task"]] });
            } else if (message.known) {
                settle({ error: new ChatHistoryFileRefusal(message.message) });
            } else {
                fail(new Error(message.message));
            }
        });
        worker.on("error", (error: Error & { code?: string }) => {
            if (settled) {
                return;
            }
            if (error.code === "ERR_WORKER_OUT_OF_MEMORY") {
                settle({
                    error: new ChatHistoryFileRefusal("The file is too large for this server's memory limit"),
                });
                return;
            }
            fail(new Error(error.message));
        });
        worker.on("exit", (code) => {
            if (!settled) {
                fail(new Error(`The history file ${task.task} stopped before it finished (exit code ${code})`));
            }
        });
    });
}
