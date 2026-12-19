import { lstatSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import {
    DATA_HEALTH_LIST_CAP,
    type DataHealthCategorySummary,
    type DataHealthFinding,
    type DataHealthFindingCode,
    type DataHealthRepairAction,
    type DataHealthReport,
} from "../../../shared/dataHealth.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { characterOrder, characterTrashTimes, chatOrder } from "./dataHealthOrders.ts";
import { resolveStorageKey } from "./storageKey.ts";

type ResourceRow = { kind: string; id: string; data: string };

export type DataHealthWorkerInput = { file: string; savePath: string; cancelled: Int32Array };
export type DataHealthWorkerMessage = { type: "done"; report: DataHealthReport } | { type: "error"; message: string };

const { file, savePath, cancelled } = workerData as DataHealthWorkerInput;
const check = () => {
    if (Atomics.load(cancelled, 0)) throw new Error("The data health scan was aborted");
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
        report = scanSnapshot(db, row.value);
    } finally {
        db.close();
    }
    check();
    post({ type: "done", report });
} catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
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

/** Walk a row and one character's chat IDs at a time on the pinned read transaction. */
function scanSnapshot(db: DatabaseSync, epoch: string): DataHealthReport {
    check();
    function* rows<T>(sql: string, ...params: SQLInputValue[]): Generator<T> {
        for (const row of db.prepare(sql).iterate(...params)) {
            check();
            yield row as T;
        }
    }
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
    for (const row of rows<Record<string, unknown>>("PRAGMA integrity_check(10)")) {
        for (const value of Object.values(row)) {
            if (value !== "ok") add("sqlite_integrity", "database", "", String(value), null, "error");
        }
    }
    const characters = characterTrashTimes(db, check);
    for (const chat of rows<{ characterId: string; id: string }>("SELECT characterId, id FROM chats ORDER BY seq")) {
        if (!characters.has(chat.characterId))
            add("orphan_chat", "chats", chat.id, chat.characterId, "remove_orphan_chats", "warning", chat.characterId);
    }
    for (const order of rows<{ characterId: string }>("SELECT characterId FROM chatOrders ORDER BY seq")) {
        if (!characters.has(order.characterId))
            add("orphan_chat_order", "chatOrders", order.characterId, order.characterId, "remove_orphan_chat_orders");
    }
    const selectChatOrder = db.prepare("SELECT ids FROM chatOrders WHERE characterId = ?");
    const selectCharacterChatIds = db.prepare("SELECT id FROM chats WHERE characterId = ? ORDER BY seq");
    for (const id of characters.keys()) {
        check();
        const order = selectChatOrder.get(id) as { ids: string } | undefined;
        const members: string[] = [];
        for (const chat of selectCharacterChatIds.iterate(id) as Iterable<{ id: string }>) {
            check();
            members.push(chat.id);
        }
        const checked = chatOrder(order ? JSON.parse(order.ids) : [], members);
        for (const chatId of checked.dangling)
            add("dangling_chat_order_entry", "chatOrders", id, String(chatId), "repair_chat_orders", "warning", id);
        for (const chatId of checked.missing)
            add("missing_chat_order_entry", "chatOrders", id, chatId, "repair_chat_orders", "warning", id);
    }
    for (const row of rows<ResourceRow>(
        "SELECT kind, id, data FROM resources WHERE kind IN ('characters', 'characterOrder', 'inlays', 'personas', 'modules') ORDER BY seq",
    )) {
        const data: unknown = JSON.parse(row.data);
        if (row.kind === RESOURCE_KIND.characterOrder && row.id === SINGLETON_RESOURCE_ID && Array.isArray(data)) {
            for (const id of characterOrder(data, characters).dangling)
                add("dangling_character_order_entry", row.kind, row.id, id, "repair_character_order");
        }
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
                : (row.kind === RESOURCE_KIND.personas || row.kind === RESOURCE_KIND.modules) && Array.isArray(data)
                  ? data
                  : [];
        for (const record of records) {
            check();
            if (!isPlainObject(record)) continue;
            const assets: unknown[] = [];
            const pairs = (value: unknown) => {
                if (Array.isArray(value)) for (const entry of value) if (Array.isArray(entry)) assets.push(entry[1]);
            };
            if (row.kind === RESOURCE_KIND.characters) {
                assets.push(record.image);
                pairs(record.additionalAssets);
                pairs(record.emotionImages);
            } else if (row.kind === RESOURCE_KIND.personas) assets.push(record.icon);
            else if (row.kind === RESOURCE_KIND.modules) pairs(record.assets);
            for (const asset of assets) {
                check();
                if (typeof asset === "string" && asset.startsWith("assets/") && !filePresent(savePath, asset, false))
                    add("missing_record_asset", row.kind, typeof record.id === "string" ? record.id : row.id, asset);
            }
        }
    }
    const singleton = (kind: string) =>
        db.prepare("SELECT data FROM resources WHERE kind = ? AND id = ?").get(kind, SINGLETON_RESOURCE_ID) as
            { data: string } | undefined;
    check();
    const pluginRow = singleton(RESOURCE_KIND.plugins);
    const plugins: unknown = pluginRow ? JSON.parse(pluginRow.data) : [];
    const storageRow = singleton(RESOURCE_KIND.pluginStorage);
    const storage: unknown = storageRow ? JSON.parse(storageRow.data) : null;
    if (Array.isArray(plugins) && isPlainObject(storage) && isPlainObject(storage._ownedPluginStorage)) {
        const installed = new Set(plugins.map((plugin) => (isPlainObject(plugin) ? plugin.name : undefined)));
        for (const [key, value] of Object.entries(storage._ownedPluginStorage)) {
            check();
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
        epoch,
        scannedAt: Date.now(),
        integrity: categories.has("sqlite_integrity") ? "error" : "ok",
        categories: [...categories.values()],
        totalFindings,
        findings,
        truncated: totalFindings > findings.length,
    };
}
