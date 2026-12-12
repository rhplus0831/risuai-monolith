import { v4 as uuid } from "uuid";
import { chatMemosError, MAX_CHAT_MEMOS } from "../../shared/chatMemos.ts";
import type { Chat, ChatMemo, Message } from "../../shared/database.ts";
import type { DeepReadonly } from "../../shared/readonly.ts";
import { chatWindow, findChat, heldMessageById, mergeChatMeta, type ChatRef } from "./storage/chatStore.svelte";

export type ChatMemoItem = { readonly id: string; readonly memo: DeepReadonly<ChatMemo> };

export type ChatMemoWriteResult =
    | { ok: true; id: string }
    | { ok: false; reason: "limit" | "empty" | "missing" }
    | { ok: false; reason: "invalid"; error: string };

export type ChatMemoSourceLine =
    { present: true; role: Message["role"]; saying: Message["saying"]; preview: string } | { present: false };

type MemoMap = DeepReadonly<Chat["memos"]>;

// A merge retains the other cards' live memo objects. Keep their keyed panel items stable too.
const memoItems = new WeakMap<DeepReadonly<ChatMemo>, ChatMemoItem>();

/** Reads the held memos reactively, ordered by pin, newest creation time, then ascending id. */
export function listChatMemos(ref: ChatRef): ChatMemoItem[] {
    return Object.entries(findChat(ref)?.memos ?? {})
        .map(([id, memo]) => {
            const item = memoItems.get(memo);
            if (item?.id === id) return item;
            const next = Object.freeze({ id, memo });
            memoItems.set(memo, next);
            return next;
        })
        .sort(
            (a, b) =>
                Number(b.memo.pinned === true) - Number(a.memo.pinned === true) ||
                b.memo.createdAt - a.memo.createdAt ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
}

/** A newer window can omit memos while the previous revision's cards remain visible. */
function chatWithLoadedMemos(ref: ChatRef) {
    return chatWindow(ref)?.omittedMeta.includes("memos") ? undefined : findChat(ref);
}

/** Whether the memo map is loaded and has room for another memo. */
export function canAddChatMemo(ref: ChatRef): boolean {
    const chat = chatWithLoadedMemos(ref);
    return chat !== undefined && hasMemoSpace(chat.memos);
}

function hasMemoSpace(memos: MemoMap): boolean {
    return Object.keys(memos ?? {}).length < MAX_CHAT_MEMOS;
}

function memoById(memos: MemoMap, id: string): DeepReadonly<ChatMemo> | undefined {
    return memos && Object.hasOwn(memos, id) ? memos[id] : undefined;
}

function editedMemo(
    text: string,
    messageIds: readonly string[] | undefined,
    now: number,
    stored?: DeepReadonly<ChatMemo>,
): DeepReadonly<ChatMemo> | undefined {
    const omitSources = messageIds === undefined || (Array.isArray(messageIds) && messageIds.length === 0);
    if (typeof text === "string" && !text.trim() && omitSources) return undefined;
    return {
        text,
        ...(omitSources ? {} : { messageIds }),
        createdAt: stored === undefined ? now : stored.createdAt,
        updatedAt: now,
        ...(stored && Object.hasOwn(stored, "pinned") ? { pinned: stored.pinned } : {}),
    };
}

function writeMemo(ref: ChatRef, id: string, memo: DeepReadonly<ChatMemo>): ChatMemoWriteResult {
    const entries = { [id]: memo };
    // A refused merge holds the chat's queued writes, so validate the entry before queuing it.
    const error = chatMemosError(entries);
    if (error !== null) return { ok: false, reason: "invalid", error };
    mergeChatMeta(ref, "memos", entries);
    return { ok: true, id };
}

/** Adds a memo with the given text and optional message ids. */
export function addChatMemo(
    ref: ChatRef,
    text: string,
    messageIds?: readonly string[],
    now = Date.now(),
    createId: () => string = uuid,
): ChatMemoWriteResult {
    const chat = chatWithLoadedMemos(ref);
    if (!chat) return { ok: false, reason: "missing" };
    if (!hasMemoSpace(chat.memos)) return { ok: false, reason: "limit" };
    const memo = editedMemo(text, messageIds, now);
    if (!memo) return { ok: false, reason: "empty" };
    return writeMemo(ref, createId(), memo);
}

/** Saves a memo's text and sources, recreating it under the same id if it was removed. */
export function saveChatMemo(
    ref: ChatRef,
    id: string,
    text: string,
    messageIds?: readonly string[],
    now = Date.now(),
): ChatMemoWriteResult {
    const chat = chatWithLoadedMemos(ref);
    if (!chat) return { ok: false, reason: "missing" };
    const stored = memoById(chat.memos, id);
    if (!stored && !hasMemoSpace(chat.memos)) return { ok: false, reason: "limit" };
    const memo = editedMemo(text, messageIds, now, stored);
    if (!memo) return { ok: false, reason: "empty" };
    return writeMemo(ref, id, memo);
}

/** Queues a removal even if the loaded chat already lacks this memo. */
export function removeChatMemo(ref: ChatRef, id: string): ChatMemoWriteResult {
    if (!chatWithLoadedMemos(ref)) return { ok: false, reason: "missing" };
    mergeChatMeta(ref, "memos", {}, [id]);
    return { ok: true, id };
}

/** Pins or unpins a stored memo without changing either timestamp. */
export function setChatMemoPinned(ref: ChatRef, id: string, pinned: boolean): ChatMemoWriteResult {
    const stored = memoById(chatWithLoadedMemos(ref)?.memos, id);
    if (!stored) return { ok: false, reason: "missing" };
    mergeChatMeta(ref, "memos", {}, [], undefined, "write", { [id]: pinned });
    return { ok: true, id };
}

/** Reads a source reactively from the held message, using up to 80 code points of its current text. */
export function chatMemoSourceLine(ref: ChatRef, messageId: string): ChatMemoSourceLine {
    const message = heldMessageById(ref, messageId, "preview");
    if (!message) return { present: false };
    const preview = [...message.data.replace(/\s+/g, " ").trim()].slice(0, 80).join("");
    return { present: true, role: message.role, saying: message.saying, preview };
}
