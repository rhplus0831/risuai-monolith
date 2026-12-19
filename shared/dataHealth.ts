export const DATA_HEALTH_SCAN_PATH = "/api/storage/health/scan";
export const DATA_HEALTH_REPAIR_PATH = "/api/storage/health/repair";
export const DATA_HEALTH_LIST_CAP = 500;
export const DATA_HEALTH_REPAIR_ACTIONS = [
    "remove_orphan_chats",
    "remove_orphan_chat_orders",
    "repair_chat_orders",
    "repair_character_order",
    "prune_orphan_plugin_storage",
] as const;
export type DataHealthRepairAction = (typeof DATA_HEALTH_REPAIR_ACTIONS)[number];
export type DataHealthFindingCode =
    | "sqlite_integrity"
    | "orphan_chat"
    | "orphan_chat_order"
    | "dangling_chat_order_entry"
    | "missing_chat_order_entry"
    | "dangling_character_order_entry"
    | "missing_inlay_asset"
    | "missing_record_asset"
    | "orphan_owned_plugin_storage";
export type DataHealthCategorySummary = {
    code: DataHealthFindingCode;
    severity: "warning" | "error";
    count: number;
    repairAction: DataHealthRepairAction | null;
};
export type DataHealthFinding = Omit<DataHealthCategorySummary, "count"> & {
    kind: string;
    id: string;
    characterId?: string;
    detail: string;
};
export type DataHealthReport = {
    epoch: string;
    scannedAt: number;
    integrity: "ok" | "error";
    categories: DataHealthCategorySummary[];
    totalFindings: number;
    findings: DataHealthFinding[];
    truncated: boolean;
};
export type DataHealthRepairRequest = { actions: DataHealthRepairAction[] };
export type DataHealthRepairResult = {
    snapshotId: string;
    repaired: Partial<Record<DataHealthRepairAction, number>>;
    report: DataHealthReport | null;
    rescanError?: string;
};
