import { Worker } from "node:worker_threads";
import type { ChatHistoryExamineResult } from "../chatHistoryStore.ts";

export type ChatHistoryExamineRequest = { id: number; characterId: string; chatId: string; now: number };
export type ChatHistoryExamineReply = { id: number; result: ChatHistoryExamineResult; changed: boolean };

/** One bounded worker per pass, with one outstanding request and no chat rows crossing threads. */
export function createChatHistoryExamineWorker(options: {
    file: string;
    databaseFile: string;
    signal: AbortSignal;
    noteExternalWrite: () => void;
    beginCaptureFlight: () => () => void;
}) {
    const { signal, noteExternalWrite } = options;
    signal.throwIfAborted();
    const worker = new Worker(new URL("./examineWorker.ts", import.meta.url), {
        workerData: { file: options.file, databaseFile: options.databaseFile },
        resourceLimits: { maxOldGenerationSizeMb: 2048, maxYoungGenerationSizeMb: 64, stackSizeMb: 4 },
    });
    let nextId = 0;
    let pending:
        | {
              id: number;
              resolve: (result: ChatHistoryExamineResult) => void;
              reject: (error: unknown) => void;
              release: () => void;
          }
        | undefined;
    let ending: Promise<void> | undefined;
    let failure: unknown;

    function close(error: unknown = new Error("The chat history worker closed")): Promise<void> {
        if (ending) return ending;
        failure = error;
        signal.removeEventListener("abort", onAbort);
        ending = worker
            .terminate()
            .catch(() => {})
            .then(() => {
                // Termination can land after COMMIT but before its reply. Conservatively invalidate an
                // asset scan for an unanswered request, after the worker can no longer commit anything.
                if (pending) {
                    noteExternalWrite();
                    pending.release();
                    pending.reject(error);
                    pending = undefined;
                }
            });
        return ending;
    }
    const onAbort = () => {
        void close(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    worker.on("message", (reply: ChatHistoryExamineReply) => {
        if (ending || !pending || reply.id !== pending.id) return;
        if (reply.changed) noteExternalWrite();
        pending.release();
        pending.resolve(reply.result);
        pending = undefined;
    });
    worker.on("error", (error) => {
        void close(error);
    });
    worker.on("exit", (code) => {
        if (!ending) void close(new Error(`The chat history worker exited before closing (exit code ${code})`));
    });

    return {
        examine(characterId: string, chatId: string, now: number): Promise<ChatHistoryExamineResult> {
            if (ending) return Promise.reject(failure);
            if (pending) return Promise.reject(new Error("The chat history worker is already examining a chat"));
            return new Promise((resolve, reject) => {
                const id = ++nextId;
                pending = { id, resolve, reject, release: options.beginCaptureFlight() };
                try {
                    worker.postMessage({ id, characterId, chatId, now } satisfies ChatHistoryExamineRequest);
                } catch (error) {
                    void close(error);
                }
            });
        },
        close,
    };
}
