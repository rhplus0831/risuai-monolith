import { isValidCharacterTrashTime } from "../../../shared/characters.ts";
import { lstatSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
    DATA_HEALTH_LIST_CAP,
    DATA_HEALTH_REPAIR_ACTIONS,
    type DataHealthCategorySummary,
    type DataHealthFinding,
    type DataHealthFindingCode,
    type DataHealthRepairAction,
    type DataHealthRepairResult,
    type DataHealthReport,
} from "../../../shared/dataHealth.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { resolveStorageKey } from "../routes/storage.ts";
import { nextRevision, ResourceValidationError, type ResourceStore } from "./resourceStore.ts";
import { MaintenanceError, type MaintenanceGate, type SnapshotManager } from "./snapshots.ts";

type ResourceRow = { kind: string; id: string; data: string };
type ChatRow = { seq: number; characterId: string; id: string; trashedAt: number | null };
type OrderRow = { seq: number; characterId: string; revision: number; ids: string };
type Repaired = DataHealthRepairResult["repaired"];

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

/** SQL stays on the store's writer connection, including for in-memory stores. */
export function createDataHealthAdapter(
    db: DatabaseSync,
    hooks: {
        assertOpen: () => void;
        assertWritable: () => void;
        epoch: () => string;
        token: (seq: number, revision: number) => string;
        putSingleton: (kind: string, data: unknown) => void;
        pruneOwnedStorage: () => number;
        deletedChat: (characterId: string, id: string) => void;
        changedOrder: (characterId: string, revision: string | null) => void;
        countWrite: () => void;
    },
): { scan: (savePath?: string) => DataHealthReport; repair: (actions: readonly DataHealthRepairAction[]) => Repaired } {
    function state() {
        const resources = db
            .prepare(
                "SELECT kind, id, data FROM resources WHERE kind IN ('characters', 'characterOrder', 'inlays', 'personas', 'modules', 'plugins', 'pluginStorage') ORDER BY seq",
            )
            .all() as ResourceRow[];
        const characters = new Map(
            resources
                .filter((row) => row.kind === RESOURCE_KIND.characters)
                .map((row) => [row.id, JSON.parse(row.data) as Record<string, unknown>]),
        );
        const chats = db.prepare("SELECT seq, characterId, id, trashedAt FROM chats ORDER BY seq").all() as ChatRow[];
        const orders = db
            .prepare("SELECT seq, characterId, revision, ids FROM chatOrders ORDER BY seq")
            .all() as OrderRow[];
        const activeChats = new Map<string, string[]>();
        for (const chat of chats) {
            if (chat.trashedAt !== null) continue;
            const ids = activeChats.get(chat.characterId) ?? [];
            ids.push(chat.id);
            activeChats.set(chat.characterId, ids);
        }
        return { resources, characters, chats, orders, activeChats };
    }

    function chatOrder(ids: unknown[], active: string[]) {
        const valid = new Set(active);
        const seen = new Set<string>();
        const dangling: unknown[] = [];
        const kept: string[] = [];
        for (const id of ids) {
            if (typeof id !== "string" || !valid.has(id) || seen.has(id)) dangling.push(id);
            else {
                seen.add(id);
                kept.push(id);
            }
        }
        const missing = active.filter((id) => !seen.has(id));
        return { dangling, missing, ids: [...kept, ...missing] };
    }

    function characterOrder(data: unknown[], characters: Map<string, Record<string, unknown>>) {
        const seen = new Set<string>();
        const dangling: string[] = [];
        const keep = (id: string) => {
            const character = characters.get(id);
            if (!character || isValidCharacterTrashTime(character.trashTime) || seen.has(id)) {
                dangling.push(id);
                return false;
            }
            seen.add(id);
            return true;
        };
        const repaired = data.flatMap((entry) => {
            if (typeof entry === "string") return keep(entry) ? [entry] : [];
            if (isPlainObject(entry) && Array.isArray(entry.data)) {
                return [{ ...entry, data: entry.data.filter((id) => typeof id !== "string" || keep(id)) }];
            }
            return [entry];
        });
        return { dangling, data: repaired };
    }

    function filePresent(savePath: string, asset: string, nonEmpty: boolean): boolean {
        const file = resolveStorageKey(savePath, asset);
        if (!file) return false;
        try {
            const stat = lstatSync(file);
            return stat.isFile() && (!nonEmpty || stat.size > 0);
        } catch (error) {
            if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
            throw error;
        }
    }

    return {
        scan(savePath) {
            hooks.assertOpen();
            const categories = new Map<DataHealthFindingCode, DataHealthCategorySummary>();
            const findings: DataHealthFinding[] = [];
            let totalFindings = 0;
            function add(
                code: DataHealthFindingCode,
                kind: string,
                id: string,
                detail: string,
                repairAction: DataHealthRepairAction | null = null,
                severity: "warning" | "error" = "warning",
                characterId?: string,
            ) {
                const category = categories.get(code) ?? { code, severity, repairAction, count: 0 };
                category.count++;
                categories.set(code, category);
                totalFindings++;
                if (findings.length < DATA_HEALTH_LIST_CAP)
                    findings.push({
                        code,
                        severity,
                        repairAction,
                        kind,
                        id,
                        detail,
                        ...(characterId === undefined ? {} : { characterId }),
                    });
            }
            for (const row of db.prepare("PRAGMA integrity_check(10)").all()) {
                for (const value of Object.values(row)) {
                    if (value !== "ok") add("sqlite_integrity", "database", "", String(value), null, "error");
                }
            }
            const { resources, characters, chats, orders, activeChats } = state();
            for (const chat of chats) {
                if (!characters.has(chat.characterId))
                    add(
                        "orphan_chat",
                        "chats",
                        chat.id,
                        chat.characterId,
                        "remove_orphan_chats",
                        "warning",
                        chat.characterId,
                    );
            }
            const byCharacter = new Map(orders.map((order) => [order.characterId, order]));
            for (const order of orders) {
                if (!characters.has(order.characterId))
                    add(
                        "orphan_chat_order",
                        "chatOrders",
                        order.characterId,
                        order.characterId,
                        "remove_orphan_chat_orders",
                    );
            }
            for (const id of characters.keys()) {
                const order = byCharacter.get(id);
                const checked = chatOrder(order ? JSON.parse(order.ids) : [], activeChats.get(id) ?? []);
                for (const chatId of checked.dangling)
                    add(
                        "dangling_chat_order_entry",
                        "chatOrders",
                        id,
                        String(chatId),
                        "repair_chat_orders",
                        "warning",
                        id,
                    );
                for (const chatId of checked.missing)
                    add("missing_chat_order_entry", "chatOrders", id, chatId, "repair_chat_orders", "warning", id);
            }
            for (const row of resources) {
                const data: unknown = JSON.parse(row.data);
                if (
                    row.kind === RESOURCE_KIND.characterOrder &&
                    row.id === SINGLETON_RESOURCE_ID &&
                    Array.isArray(data)
                ) {
                    for (const id of characterOrder(data, characters).dangling)
                        add("dangling_character_order_entry", row.kind, row.id, id, "repair_character_order");
                }
                if (!savePath) continue;
                if (
                    row.kind === RESOURCE_KIND.inlays &&
                    isPlainObject(data) &&
                    typeof data.asset === "string" &&
                    !filePresent(savePath, data.asset, true)
                ) {
                    add("missing_inlay_asset", row.kind, row.id, data.asset, null, "error");
                }
                const records =
                    row.kind === RESOURCE_KIND.characters
                        ? [data]
                        : (row.kind === RESOURCE_KIND.personas || row.kind === RESOURCE_KIND.modules) &&
                            Array.isArray(data)
                          ? data
                          : [];
                for (const record of records) {
                    if (!isPlainObject(record)) continue;
                    const assets: unknown[] = [];
                    const pairs = (value: unknown) => {
                        if (Array.isArray(value))
                            for (const entry of value) if (Array.isArray(entry)) assets.push(entry[1]);
                    };
                    if (row.kind === RESOURCE_KIND.characters) {
                        assets.push(record.image);
                        pairs(record.additionalAssets);
                        pairs(record.emotionImages);
                    } else if (row.kind === RESOURCE_KIND.personas) assets.push(record.icon);
                    else if (row.kind === RESOURCE_KIND.modules) pairs(record.assets);
                    for (const asset of assets) {
                        if (
                            typeof asset === "string" &&
                            asset.startsWith("assets/") &&
                            !filePresent(savePath, asset, false)
                        )
                            add(
                                "missing_record_asset",
                                row.kind,
                                typeof record.id === "string" ? record.id : row.id,
                                asset,
                            );
                    }
                }
            }
            const pluginRow = resources.find(
                (row) => row.kind === RESOURCE_KIND.plugins && row.id === SINGLETON_RESOURCE_ID,
            );
            const plugins: unknown = pluginRow ? JSON.parse(pluginRow.data) : [];
            const storageRow = resources.find(
                (row) => row.kind === RESOURCE_KIND.pluginStorage && row.id === SINGLETON_RESOURCE_ID,
            );
            const storage: unknown = storageRow ? JSON.parse(storageRow.data) : null;
            if (Array.isArray(plugins) && isPlainObject(storage) && isPlainObject(storage._ownedPluginStorage)) {
                const installed = new Set(plugins.map((plugin) => (isPlainObject(plugin) ? plugin.name : undefined)));
                for (const [key, value] of Object.entries(storage._ownedPluginStorage)) {
                    if ((key.includes("\u0000") || isPlainObject(value)) && !installed.has(key.split("\u0000", 1)[0]))
                        add(
                            "orphan_owned_plugin_storage",
                            RESOURCE_KIND.pluginStorage,
                            SINGLETON_RESOURCE_ID,
                            key,
                            "prune_orphan_plugin_storage",
                        );
                }
            }
            return {
                epoch: hooks.epoch(),
                scannedAt: Date.now(),
                integrity: categories.has("sqlite_integrity") ? "error" : "ok",
                categories: [...categories.values()],
                totalFindings,
                findings,
                truncated: totalFindings > findings.length,
            };
        },
        repair(actions) {
            hooks.assertWritable();
            if (!db.isTransaction) throw new Error("Data health repairs require a store transaction");
            const { resources, characters, chats, orders, activeChats } = state();
            const repaired: Repaired = {};
            for (const action of actions) {
                let count = 0;
                if (action === "remove_orphan_chats") {
                    for (const chat of chats) {
                        if (characters.has(chat.characterId)) continue;
                        db.prepare("DELETE FROM chatSummaries WHERE chatSeq = ?").run(chat.seq);
                        db.prepare("DELETE FROM chatMemoryWrites WHERE chatSeq = ?").run(chat.seq);
                        db.prepare("DELETE FROM chats WHERE seq = ?").run(chat.seq);
                        hooks.deletedChat(chat.characterId, chat.id);
                        hooks.countWrite();
                        count++;
                    }
                } else if (action === "remove_orphan_chat_orders") {
                    for (const order of orders) {
                        if (characters.has(order.characterId)) continue;
                        db.prepare("DELETE FROM chatOrders WHERE seq = ?").run(order.seq);
                        hooks.changedOrder(order.characterId, null);
                        hooks.countWrite();
                        count++;
                    }
                } else if (action === "repair_chat_orders") {
                    const byCharacter = new Map(orders.map((order) => [order.characterId, order]));
                    for (const id of characters.keys()) {
                        const order = byCharacter.get(id);
                        const checked = chatOrder(order ? JSON.parse(order.ids) : [], activeChats.get(id) ?? []);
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
                    const row = resources.find(
                        (row) => row.kind === RESOURCE_KIND.characterOrder && row.id === SINGLETON_RESOURCE_ID,
                    );
                    const data: unknown = row ? JSON.parse(row.data) : null;
                    if (Array.isArray(data)) {
                        const checked = characterOrder(data, characters);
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
    savePath?: string;
}) {
    const { store, snapshots, maintenance, hasActiveGenerations, shuttingDown, savePath } = options;
    let repairing = false;
    function admit(expectedEpoch: string | undefined, repair: boolean) {
        if (shuttingDown()) throw new MaintenanceError("The server is shutting down");
        maintenance.assertOpen();
        store.assertEpoch(expectedEpoch);
        if (repair && hasActiveGenerations()) throw new DataHealthConflictError();
    }
    return {
        scan(expectedEpoch: string | undefined): DataHealthReport {
            admit(expectedEpoch, false);
            return store.dataHealth.scan(savePath);
        },
        async repair(
            rawActions: unknown,
            expectedEpoch: string | undefined,
            signal: AbortSignal,
        ): Promise<DataHealthRepairResult> {
            signal.throwIfAborted();
            const actions = validateDataHealthActions(rawActions);
            admit(expectedEpoch, true);
            if (repairing) throw new DataHealthConflictError("Another data health repair is already running");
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
                return { snapshotId: snapshot.id, repaired, report: store.dataHealth.scan(savePath) };
            } finally {
                repairing = false;
            }
        },
    };
}
