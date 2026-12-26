import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { DataHealthWorkerInput, DataHealthWorkerMessage } from "./dataHealthWorker.ts";
import {
    DATA_HEALTH_REPAIR_ACTIONS,
    type DataHealthRepairAction,
    type DataHealthRepairResult,
    type DataHealthReport,
} from "../../../shared/dataHealth.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { characterOrder, characterTrashTimes, chatOrder } from "./dataHealthOrders.ts";
import type { ResourceStore } from "./resourceStore.ts";
import { nextRevision, ResourceValidationError } from "./storePrimitives.ts";
import { MaintenanceError, type MaintenanceGate, type SnapshotManager } from "./snapshots.ts";

type ChatRow = { seq: number; characterId: string; id: string };
type OrderRow = { seq: number; characterId: string; revision: number; ids: string };
type Repaired = DataHealthRepairResult["repaired"];

/** Await termination before releasing the scan slot. */
function runScan(file: string, savePath: string, signal: AbortSignal): Promise<DataHealthReport> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const cancelled = new Int32Array(new SharedArrayBuffer(4));
        const worker = new Worker(new URL("./dataHealthWorker.ts", import.meta.url), {
            workerData: { file, savePath, cancelled } satisfies DataHealthWorkerInput,
            resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
        });
        let settled = false;
        const settle = (outcome: { report: DataHealthReport } | { error: unknown }) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            void worker
                .terminate()
                .catch(() => {})
                .then(() => {
                    if (signal.aborted) reject(signal.reason);
                    else if ("report" in outcome) resolve(outcome.report);
                    else reject(outcome.error);
                });
        };
        const onAbort = () => {
            Atomics.store(cancelled, 0, 1);
            settle({ error: signal.reason });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        worker.on("message", (message: DataHealthWorkerMessage) => {
            settle(message.type === "done" ? { report: message.report } : { error: new Error(message.message) });
        });
        worker.on("error", (error) => settle({ error: new Error(error.message) }));
        worker.on("exit", (code) =>
            settle({ error: new Error(`The data health scan stopped before it finished (exit code ${code})`) }),
        );
    });
}

export class DataHealthConflictError extends Error {
    constructor(message = "Data health repair is unavailable while generation jobs are running") {
        super(message);
        this.name = "DataHealthConflictError";
    }
}

export function validateDataHealthActions(actions: unknown): DataHealthRepairAction[] {
    if (
        !Array.isArray(actions) ||
        actions.length === 0 ||
        new Set(actions).size !== actions.length ||
        actions.some((action) => !DATA_HEALTH_REPAIR_ACTIONS.includes(action))
    ) {
        throw new ResourceValidationError("Expected non-empty, unique data health repair actions");
    }
    return actions as DataHealthRepairAction[];
}

/** The writer applies repairs. A worker scans the server database file in its own read transaction. */
export function createDataHealthAdapter(
    db: DatabaseSync,
    hooks: {
        assertOpen: () => void;
        assertWritable: () => void;
        token: (seq: number, revision: number) => string;
        putSingleton: (kind: string, data: unknown) => void;
        pruneOwnedStorage: () => number;
        deletedChat: (characterId: string, id: string) => void;
        changedOrder: (characterId: string, revision: string | null) => void;
        countWrite: () => void;
    },
): {
    scan: (savePath: string, signal: AbortSignal) => Promise<DataHealthReport>;
    repair: (actions: readonly DataHealthRepairAction[]) => Repaired;
} {
    return {
        async scan(savePath, signal) {
            hooks.assertOpen();
            signal.throwIfAborted();
            const file = db.location();
            if (!file) throw new Error("Data health scans require a file-backed resource store");
            return runScan(file, savePath, signal);
        },
        repair(actions) {
            hooks.assertWritable();
            if (!db.isTransaction) throw new Error("Data health repairs require a store transaction");
            const repaired: Repaired = {};
            for (const action of actions) {
                let count = 0;
                if (action === "remove_orphan_chats") {
                    const orphanChats = db.prepare(`
                        SELECT seq, characterId, id FROM chats
                        WHERE NOT EXISTS (SELECT 1 FROM resources WHERE kind = 'characters' AND id = chats.characterId)
                        ORDER BY seq
                    `);
                    for (const chat of orphanChats.all() as ChatRow[]) {
                        db.prepare("DELETE FROM chatSummaries WHERE chatSeq = ?").run(chat.seq);
                        db.prepare("DELETE FROM chatMemoryWrites WHERE chatSeq = ?").run(chat.seq);
                        db.prepare("DELETE FROM chats WHERE seq = ?").run(chat.seq);
                        hooks.deletedChat(chat.characterId, chat.id);
                        hooks.countWrite();
                        count++;
                    }
                } else if (action === "remove_orphan_chat_orders") {
                    const orphanOrders = db.prepare(`
                        SELECT seq, characterId FROM chatOrders
                        WHERE NOT EXISTS (SELECT 1 FROM resources WHERE kind = 'characters' AND id = chatOrders.characterId)
                        ORDER BY seq
                    `);
                    for (const order of orphanOrders.all() as { seq: number; characterId: string }[]) {
                        db.prepare("DELETE FROM chatOrders WHERE seq = ?").run(order.seq);
                        hooks.changedOrder(order.characterId, null);
                        hooks.countWrite();
                        count++;
                    }
                } else if (action === "repair_chat_orders") {
                    const characterChats = new Map<string, string[]>();
                    for (const chat of db.prepare("SELECT characterId, id FROM chats ORDER BY seq").iterate()) {
                        const characterId = chat.characterId as string;
                        const ids = characterChats.get(characterId) ?? [];
                        ids.push(chat.id as string);
                        characterChats.set(characterId, ids);
                    }
                    const orders = db
                        .prepare("SELECT seq, characterId, revision, ids FROM chatOrders ORDER BY seq")
                        .all() as OrderRow[];
                    const byCharacter = new Map(orders.map((order) => [order.characterId, order]));
                    const characters = db
                        .prepare("SELECT id FROM resources WHERE kind = 'characters' ORDER BY seq")
                        .all() as { id: string }[];
                    for (const { id } of characters) {
                        const order = byCharacter.get(id);
                        const checked = chatOrder(order ? JSON.parse(order.ids) : [], characterChats.get(id) ?? []);
                        if (!checked.dangling.length && !checked.missing.length) continue;
                        const revision = order ? nextRevision(order.revision, 1) : 1;
                        const ids = JSON.stringify(checked.ids);
                        const seq = order
                            ? order.seq
                            : Number(
                                  db
                                      .prepare("INSERT INTO chatOrders (characterId, revision, ids) VALUES (?, ?, ?)")
                                      .run(id, revision, ids).lastInsertRowid,
                              );
                        if (order)
                            db.prepare("UPDATE chatOrders SET revision = ?, ids = ? WHERE seq = ?").run(
                                revision,
                                ids,
                                seq,
                            );
                        hooks.changedOrder(id, hooks.token(seq, revision));
                        hooks.countWrite();
                        count += checked.dangling.length + checked.missing.length;
                    }
                } else if (action === "repair_character_order") {
                    const row = db
                        .prepare("SELECT data FROM resources WHERE kind = ? AND id = ?")
                        .get(RESOURCE_KIND.characterOrder, SINGLETON_RESOURCE_ID) as { data: string } | undefined;
                    const data: unknown = row ? JSON.parse(row.data) : null;
                    if (Array.isArray(data)) {
                        const checked = characterOrder(data, characterTrashTimes(db));
                        count = checked.dangling.length;
                        if (count) hooks.putSingleton(RESOURCE_KIND.characterOrder, checked.data);
                    }
                } else if (action === "prune_orphan_plugin_storage") count = hooks.pruneOwnedStorage();
                repaired[action] = count;
            }
            return repaired;
        },
    };
}

export function createDataHealth(options: {
    store: ResourceStore;
    snapshots: Pick<SnapshotManager, "snapshotNow">;
    maintenance: MaintenanceGate;
    hasActiveGenerations: () => boolean;
    shuttingDown: () => boolean;
    savePath: string;
    shutdown: AbortSignal;
}) {
    const { store, snapshots, maintenance, hasActiveGenerations, shuttingDown, savePath } = options;
    let repairing = false;
    let scanning = false;
    const scanSignal = (signal: AbortSignal) => AbortSignal.any([signal, options.shutdown]);
    function reserveScan() {
        if (scanning) throw new DataHealthConflictError("DataHealthScanBusy");
        scanning = true;
    }
    function admit(expectedEpoch: string | undefined, repair: boolean) {
        if (shuttingDown()) throw new MaintenanceError("The server is shutting down");
        maintenance.assertOpen();
        store.assertEpoch(expectedEpoch);
        if (repair && hasActiveGenerations()) throw new DataHealthConflictError();
    }
    return {
        async scan(expectedEpoch: string | undefined, signal: AbortSignal): Promise<DataHealthReport> {
            signal = scanSignal(signal);
            signal.throwIfAborted();
            admit(expectedEpoch, false);
            reserveScan();
            try {
                const report = await store.dataHealth.scan(savePath, signal);
                signal.throwIfAborted();
                admit(expectedEpoch, false);
                return report;
            } finally {
                scanning = false;
            }
        },
        async repair(
            rawActions: unknown,
            expectedEpoch: string | undefined,
            signal: AbortSignal,
        ): Promise<DataHealthRepairResult> {
            signal = scanSignal(signal);
            signal.throwIfAborted();
            const actions = validateDataHealthActions(rawActions);
            admit(expectedEpoch, true);
            if (repairing) throw new DataHealthConflictError("Another data health repair is already running");
            reserveScan();
            repairing = true;
            try {
                const beforeWriteCount = store.writeCount();
                const snapshot = await snapshots.snapshotNow({ label: "Before data health repair", signal });
                // Nothing may await between this admission and the transaction on the writer connection.
                signal.throwIfAborted();
                admit(expectedEpoch, true);
                if (store.writeCount() !== beforeWriteCount) {
                    throw new DataHealthConflictError(
                        "Store changed while creating safety snapshot; scan and try again",
                    );
                }
                const repaired = store.transaction(() => store.dataHealth.repair(actions));
                try {
                    const report = await store.dataHealth.scan(savePath, signal);
                    signal.throwIfAborted();
                    admit(expectedEpoch, false);
                    return { snapshotId: snapshot.id, repaired, report };
                } catch (error) {
                    if (signal.aborted) throw error;
                    return {
                        snapshotId: snapshot.id,
                        repaired,
                        report: null,
                        rescanError: error instanceof Error ? error.message : String(error),
                    };
                }
            } finally {
                repairing = false;
                scanning = false;
            }
        },
    };
}
