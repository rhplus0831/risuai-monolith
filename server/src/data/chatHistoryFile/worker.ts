import { parentPort, workerData } from "node:worker_threads";
import { copyChatHistoryFile } from "./copy.ts";
import type { ChatHistoryFileTask, ChatHistoryFileWorkerMessage } from "./runner.ts";
import { ChatHistoryFileRefusal, validateChatHistoryFile } from "./validate.ts";

/**
 * The history file worker: one `worker_threads` thread per task, started by `runner.ts`, so SQLite's
 * copy and the import's walk never block the serving thread. It runs its one task and posts one answer
 * or one error, never a row.
 */

const task = workerData as ChatHistoryFileTask;
const post = (message: ChatHistoryFileWorkerMessage) => parentPort!.postMessage(message);

try {
    const result =
        task.task === "copy" ? copyChatHistoryFile(task.source, task.output) : validateChatHistoryFile(task.file);
    post({ type: "done", result });
} catch (error) {
    post({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
        known: error instanceof ChatHistoryFileRefusal,
    });
}
