import type { ChatMemo } from "./database.ts";
import { isValidResourceId } from "./resources.ts";
import { isPlainObject } from "./valueKinds.ts";

/** Maximum number of memos offered by the panel and accepted by the add action. */
export const MAX_CHAT_MEMOS = 200;
/** Maximum memo text length in UTF-16 code units. */
export const MAX_CHAT_MEMO_TEXT = 10_000;
/** Maximum number of message ids a memo may point at. */
export const MAX_CHAT_MEMO_SOURCES = 8;

const memoFields = new Set(["text", "messageIds", "createdAt", "updatedAt", "pinned"]);

/** Checks a memo map without changing it or limiting entries added by concurrent writers. */
export function chatMemosError(value: unknown): string | null {
    if (!isPlainObject(value)) {
        return "chat.memos must be a plain object";
    }
    for (const id of Object.keys(value)) {
        const path = `chat.memos[${id}]`;
        if (id.length === 0 || id.length > 64 || /[^A-Za-z0-9-]/.test(id)) {
            return `${path} must have an id of 1 to 64 ASCII letters, digits, or hyphens`;
        }
        const memo = value[id];
        if (!isPlainObject(memo)) {
            return `${path} must be a plain object`;
        }
        for (const key of Object.keys(memo)) {
            if (!memoFields.has(key)) {
                return `${path}.${key} is not a supported field`;
            }
        }
        if (!Object.hasOwn(memo, "text") || typeof memo.text !== "string" || memo.text.length > MAX_CHAT_MEMO_TEXT) {
            return `${path}.text must be a string of at most ${MAX_CHAT_MEMO_TEXT} UTF-16 code units`;
        }
        if (Object.hasOwn(memo, "messageIds")) {
            if (!Array.isArray(memo.messageIds) || memo.messageIds.length > MAX_CHAT_MEMO_SOURCES) {
                return `${path}.messageIds must be an array of at most ${MAX_CHAT_MEMO_SOURCES} message ids`;
            }
            const seen = new Set<string>();
            for (const [index, messageId] of memo.messageIds.entries()) {
                if (!isValidResourceId(messageId)) {
                    return `${path}.messageIds[${index}] must be a valid resource id`;
                }
                if (seen.has(messageId)) {
                    return `${path}.messageIds must not contain duplicate ids`;
                }
                seen.add(messageId);
            }
        }
        for (const key of ["createdAt", "updatedAt"] as const) {
            if (
                !Object.hasOwn(memo, key) ||
                typeof memo[key] !== "number" ||
                !Number.isFinite(memo[key]) ||
                memo[key] < 0
            ) {
                return `${path}.${key} must be a finite number greater than or equal to zero`;
            }
        }
        if (Object.hasOwn(memo, "pinned") && memo.pinned !== true) {
            return `${path}.pinned must be true when present`;
        }
    }
    return null;
}

/** Recover individual legacy cards without discarding valid neighbors or inventing text. */
export function normalizeLegacyChatMemos(value: unknown): Record<string, ChatMemo> | undefined {
    if (!isPlainObject(value)) return undefined;
    const result: Record<string, ChatMemo> = {};
    const timestamp = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0;
    for (const [id, raw] of Object.entries(value)) {
        if (!isPlainObject(raw) || typeof raw.text !== "string") continue;
        const createdAt = timestamp(raw.createdAt) ? raw.createdAt : timestamp(raw.updatedAt) ? raw.updatedAt : 0;
        const sources = Array.isArray(raw.messageIds)
            ? [...new Set(raw.messageIds.filter(isValidResourceId))].slice(0, MAX_CHAT_MEMO_SOURCES)
            : [];
        const memo: ChatMemo = {
            text: raw.text,
            createdAt,
            updatedAt: timestamp(raw.updatedAt) ? raw.updatedAt : createdAt,
            ...(sources.length ? { messageIds: sources } : {}),
            ...(raw.pinned === true ? { pinned: true } : {}),
        };
        if (chatMemosError({ [id]: memo }) === null) result[id] = memo;
    }
    return Object.keys(result).length || Object.keys(value).length === 0 ? result : undefined;
}
