import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import type { DataHealthReport } from "../../../shared/dataHealth.ts";
import { createDataHealthAdapter } from "./dataHealth.ts";

export type DataHealthWorkerInput = { file: string; savePath?: string; cancelled: Int32Array };
export type DataHealthWorkerMessage = { type: "done"; report: DataHealthReport } | { type: "error"; message: string };

const { file, savePath, cancelled } = workerData as DataHealthWorkerInput;
const check = () => {
    if (Atomics.load(cancelled, 0)) throw new Error("The data health scan was aborted");
};
const readOnly = () => {
    throw new Error("A data health scan cannot write");
};
const post = (message: DataHealthWorkerMessage) => parentPort!.postMessage(message);

try {
    check();
    const db = new DatabaseSync(file, { readOnly: true });
    let report: DataHealthReport;
    try {
        db.exec("PRAGMA query_only = ON; BEGIN");
        // The first read pins the epoch and all scanned rows to this same WAL snapshot.
        const row = db.prepare("SELECT value FROM meta WHERE key = 'epoch'").get() as { value: string };
        report = createDataHealthAdapter(db, {
            assertOpen: check,
            assertWritable: readOnly,
            epoch: () => row.value,
            token: readOnly,
            putSingleton: readOnly,
            pruneOwnedStorage: readOnly,
            deletedChat: readOnly,
            changedOrder: readOnly,
            countWrite: readOnly,
        }).scanSnapshot(savePath, check);
    } finally {
        db.close();
    }
    check();
    post({ type: "done", report });
} catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}
