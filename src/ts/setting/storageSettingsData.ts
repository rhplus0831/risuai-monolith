import {
    CHAT_HISTORY_DAYS,
    CHAT_HISTORY_MAX_MB,
    CHAT_HISTORY_MINUTES,
    CHAT_TRASH_DAYS,
    normalizeChatHistoryDays,
    normalizeChatHistoryMaxMb,
    normalizeChatHistoryMinutes,
} from "../../../shared/database.ts";
import type { SettingItem, SettingSection } from "./types";
import { itemsById } from "./sections";

/** The Storage page's leaf items, shared by its renderers and settings search. */
export const storageSettingsItems: SettingItem[] = [
    {
        type: "header",
        id: "storage.header",
        labelKey: "storagePage.title",
        options: { level: "h2" },
        classes: "!mb-0",
    },
    {
        type: "header",
        id: "storage.description",
        labelKey: "storagePage.description",
        options: { level: "span" },
        classes: "!mt-1 !mb-0 text-sm !text-textcolor2",
    },
    {
        type: "custom",
        id: "adv.storagePanel",
        labelKey: "storagePage.overview.title",
        componentId: "StorageOverview",
        keywords: ["storage", "disk", "저장소", "용량"],
    },
    {
        type: "custom",
        id: "storage.cleanupPanel",
        labelKey: "storagePage.cleanup.title",
        componentId: "StorageCleanup",
        keywords: ["assets", "cleanup", "에셋", "정리"],
    },
    {
        type: "number",
        id: "storage.chatTrashDays",
        labelKey: "storagePage.chatTrash.retentionDays",
        helpKey: "chatTrashDays",
        bindKey: "chatTrashDays",
        options: {
            min: CHAT_TRASH_DAYS.min,
            max: CHAT_TRASH_DAYS.max,
            // The server keeps whole days (`normalizeChatTrashDays`); the field shows what it keeps.
            clampOnCommit: { defaultValue: CHAT_TRASH_DAYS.default, wholeNumber: true },
        },
        keywords: ["chat", "trash", "retention", "purge", "채팅", "휴지통", "보관 기간", "삭제"],
    },
    {
        type: "check",
        id: "storage.chatHistoryEnabled",
        labelKey: "storagePage.chatHistory.enabled",
        helpKey: "chatHistoryEnabled",
        bindKey: "chatHistoryEnabled",
        keywords: ["chat", "history", "capture", "copy", "restore", "채팅", "기록", "사본", "복원"],
    },
    {
        type: "number",
        id: "storage.chatHistoryMinutes",
        labelKey: "storagePage.chatHistory.intervalMinutes",
        helpKey: "chatHistoryMinutes",
        bindKey: "chatHistoryMinutes",
        options: {
            min: CHAT_HISTORY_MINUTES.min,
            max: CHAT_HISTORY_MINUTES.max,
            // The field shows what the server keeps (`normalizeChatHistoryMinutes`).
            clampOnCommit: { defaultValue: CHAT_HISTORY_MINUTES.default, normalize: normalizeChatHistoryMinutes },
        },
        keywords: ["chat", "history", "interval", "minutes", "채팅", "기록", "간격", "분"],
    },
    {
        type: "number",
        id: "storage.chatHistoryDays",
        labelKey: "storagePage.chatHistory.retentionDays",
        helpKey: "chatHistoryDays",
        bindKey: "chatHistoryDays",
        options: {
            min: CHAT_HISTORY_DAYS.min,
            max: CHAT_HISTORY_DAYS.max,
            clampOnCommit: { defaultValue: CHAT_HISTORY_DAYS.default, normalize: normalizeChatHistoryDays },
        },
        keywords: ["chat", "history", "retention", "days", "채팅", "기록", "보관 기간", "일"],
    },
    {
        type: "number",
        id: "storage.chatHistoryMaxMb",
        labelKey: "storagePage.chatHistory.maxMb",
        helpKey: "chatHistoryMaxMb",
        bindKey: "chatHistoryMaxMb",
        options: {
            // 0 turns the cap off; any other value is raised to `CHAT_HISTORY_MAX_MB.min`.
            min: 0,
            max: CHAT_HISTORY_MAX_MB.max,
            clampOnCommit: { defaultValue: CHAT_HISTORY_MAX_MB.default, normalize: normalizeChatHistoryMaxMb },
        },
        keywords: ["chat", "history", "size", "limit", "cap", "MB", "채팅", "기록", "용량", "제한"],
    },
    {
        type: "custom",
        id: "storage.chatHistoryPanel",
        labelKey: "storagePage.chatHistory.panel.title",
        componentId: "StorageChatHistory",
        keywords: [
            "chat",
            "history",
            "copy",
            "copies",
            "run",
            "not connected",
            "delete",
            "채팅",
            "기록",
            "사본",
            "실행",
            "연결되지 않음",
            "삭제",
        ],
    },
    {
        type: "custom",
        id: "storage.snapshotsPanel",
        labelKey: "storagePage.snapshots.title",
        componentId: "StorageSnapshots",
        keywords: ["snapshot", "backup", "restore", "스냅샷", "백업", "복원"],
    },
    {
        type: "custom",
        id: "storage.ownersPanel",
        labelKey: "storagePage.owners.title",
        componentId: "StorageOwners",
        keywords: ["owners", "usage", "소유자", "사용량"],
    },
    {
        type: "custom",
        id: "storage.detailsPanel",
        labelKey: "storagePage.details.title",
        componentId: "StorageDetails",
        keywords: ["totals", "bytes", "세부", "합계"],
    },
];

/** The page heading and description, above the sections. */
export const storageSettingsHeader = itemsById(storageSettingsItems, ["storage.header", "storage.description"]);

/** Main controls stay visible; owner attribution and detailed totals open on demand. */
export const storageSettingsSections: SettingSection[] = [
    {
        id: "storage.overview",
        labelKey: "storagePage.overview.title",
        items: itemsById(storageSettingsItems, ["adv.storagePanel"]),
    },
    {
        id: "storage.cleanup",
        labelKey: "storagePage.cleanup.title",
        items: itemsById(storageSettingsItems, ["storage.cleanupPanel"]),
    },
    {
        id: "storage.chatTrash",
        labelKey: "storagePage.chatTrash.title",
        items: itemsById(storageSettingsItems, ["storage.chatTrashDays"]),
    },
    {
        id: "storage.chatHistory",
        labelKey: "storagePage.chatHistory.title",
        items: itemsById(storageSettingsItems, [
            "storage.chatHistoryEnabled",
            "storage.chatHistoryMinutes",
            "storage.chatHistoryDays",
            "storage.chatHistoryMaxMb",
            "storage.chatHistoryPanel",
        ]),
    },
    {
        id: "storage.snapshots",
        labelKey: "storagePage.snapshots.title",
        items: itemsById(storageSettingsItems, ["storage.snapshotsPanel"]),
    },
    {
        id: "storage.owners",
        labelKey: "storagePage.owners.title",
        collapsible: true,
        items: itemsById(storageSettingsItems, ["storage.ownersPanel"]),
    },
    {
        id: "storage.details",
        labelKey: "storagePage.details.title",
        collapsible: true,
        items: itemsById(storageSettingsItems, ["storage.detailsPanel"]),
    },
];
