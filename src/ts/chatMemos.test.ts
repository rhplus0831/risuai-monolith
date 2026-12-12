import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_CHAT_MEMOS } from "../../shared/chatMemos.ts";
import type { Chat, ChatMemo, Message } from "../../shared/database.ts";
import {
    addChatMemo,
    canAddChatMemo,
    chatMemoSourceLine,
    listChatMemos,
    removeChatMemo,
    saveChatMemo,
    setChatMemoPinned,
} from "./chatMemos";
import * as chatStore from "./storage/chatStore.svelte";

vi.mock("./storage/chatStore.svelte", async () =>
    (await import("./storage/tests/chatStoreMock")).createChatStoreMock(),
);

const store = vi.mocked(chatStore);
const ref = { chaId: "character-1", chatId: "chat-1" };
const memoId = "memo-1";
const messageId = "message-1";
const now = 300;
const storedMemo = { text: "Original note", messageIds: [messageId], createdAt: 100, updatedAt: 200 };
const pinnedMemo = { ...storedMemo, pinned: true } satisfies ChatMemo;
const otherMemo = { text: "A different note", createdAt: 70, updatedAt: 70 };

function holdChat(memos?: Chat["memos"], message: Message[] = []) {
    const chat: Chat = { id: ref.chatId, name: "Chat", note: "", localLore: [], message, memos };
    store.findChat.mockImplementation((target) =>
        target.chaId === ref.chaId && target.chatId === ref.chatId ? chat : undefined,
    );
}

function expectMemoMerge(entries: Record<string, ChatMemo>, removals: readonly string[] = []) {
    expect(store.mergeChatMeta).toHaveBeenCalledTimes(1);
    const [[target, key, added, removed = []]] = store.mergeChatMeta.mock.calls;
    expect({ target, key, added, removed }).toStrictEqual({
        target: ref,
        key: "memos",
        added: entries,
        removed: removals,
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    store.chatWindow.mockReturnValue(undefined);
    holdChat();
    store.heldMessageById.mockImplementation((target, id) =>
        store.findChat(target)?.message.find((message) => message.chatId === id),
    );
});

afterEach(() => {
    expect(store.setChatMeta).not.toHaveBeenCalled();
});

test("lists pinned memos first, newest by creation time first, and ties by ascending id", () => {
    const memos = {
        "recent-unpinned": { text: "Recent", createdAt: 90, updatedAt: 90 },
        "old-pin": { text: "Earlier pin", pinned: true, createdAt: 10, updatedAt: 100 },
        "pin-z": { text: "Z pin", pinned: true, createdAt: 20, updatedAt: 50 },
        "old-unpinned": { text: "Earlier", createdAt: 80, updatedAt: 120 },
        "pin-a": { text: "A pin", pinned: true, createdAt: 20, updatedAt: 20 },
    } satisfies Record<string, ChatMemo>;
    holdChat(memos);

    expect(listChatMemos(ref)).toStrictEqual([
        { id: "pin-a", memo: memos["pin-a"] },
        { id: "pin-z", memo: memos["pin-z"] },
        { id: "old-pin", memo: memos["old-pin"] },
        { id: "recent-unpinned", memo: memos["recent-unpinned"] },
        { id: "old-unpinned", memo: memos["old-unpinned"] },
    ]);
});

test("adds a memo with only a source in one merge under its new id", () => {
    holdChat({ other: otherMemo });

    expect(addChatMemo(ref, "", [messageId], now, () => memoId)).toStrictEqual({ ok: true, id: memoId });

    expectMemoMerge({ [memoId]: { text: "", messageIds: [messageId], createdAt: now, updatedAt: now } });
});

test("saves one whole memo with a new update time and its original creation time and pin", () => {
    holdChat({ [memoId]: pinnedMemo, other: otherMemo });

    expect(saveChatMemo(ref, memoId, "Revised note", ["message-2"], now)).toStrictEqual({ ok: true, id: memoId });

    expectMemoMerge({
        [memoId]: { text: "Revised note", messageIds: ["message-2"], createdAt: 100, updatedAt: now, pinned: true },
    });
});

test("removes only the requested memo id in one merge", () => {
    holdChat({ [memoId]: storedMemo, other: otherMemo });

    expect(removeChatMemo(ref, memoId)).toStrictEqual({ ok: true, id: memoId });

    expectMemoMerge({}, [memoId]);
});

test("pins only the memo flag so a stale tab cannot overwrite newer text", () => {
    holdChat({ [memoId]: storedMemo, other: otherMemo });

    expect(setChatMemoPinned(ref, memoId, true)).toStrictEqual({ ok: true, id: memoId });

    expect(store.mergeChatMeta).toHaveBeenCalledExactlyOnceWith(ref, "memos", {}, [], undefined, "write", {
        [memoId]: true,
    });
});

test("unpins only the memo flag so a stale tab cannot overwrite newer text", () => {
    holdChat({ [memoId]: pinnedMemo, other: otherMemo });

    expect(setChatMemoPinned(ref, memoId, false)).toStrictEqual({ ok: true, id: memoId });

    expect(store.mergeChatMeta).toHaveBeenCalledExactlyOnceWith(ref, "memos", {}, [], undefined, "write", {
        [memoId]: false,
    });
});

test("refuses to add a memo at the chat's memo limit without writing", () => {
    holdChat(Object.fromEntries(Array.from({ length: MAX_CHAT_MEMOS }, (_, i) => [`existing-${i}`, otherMemo])));

    expect(addChatMemo(ref, "One more", undefined, now, () => memoId)).toStrictEqual({ ok: false, reason: "limit" });

    expect(store.mergeChatMeta).not.toHaveBeenCalled();
});

test("refuses writes while a newer chat window omits the memo map, even if older entries are still visible", () => {
    holdChat({ [memoId]: storedMemo });
    store.chatWindow.mockReturnValue({
        startIndex: 1,
        totalMessages: 2,
        hasOlder: true,
        hasNewer: false,
        omittedMeta: ["memos"],
        memoCount: 1,
        oocCount: 0,
    });
    const missing = { ok: false, reason: "missing" };
    expect(canAddChatMemo(ref)).toBe(false);
    expect(addChatMemo(ref, "New memo")).toEqual(missing);
    expect(saveChatMemo(ref, memoId, "Edited memo")).toEqual(missing);
    expect(removeChatMemo(ref, memoId)).toEqual(missing);
    expect(setChatMemoPinned(ref, memoId, true)).toEqual(missing);
    expect(store.mergeChatMeta).not.toHaveBeenCalled();
});

test("reports the validator's refusal for duplicate sources without writing", () => {
    const duplicateSources = [messageId, messageId];
    const refusal = (id: string) => ({
        ok: false,
        reason: "invalid",
        error: expect.stringContaining(`chat.memos[${id}].messageIds`),
    });
    holdChat({ [memoId]: storedMemo });

    expect(addChatMemo(ref, "New note", duplicateSources, now, () => "new-memo")).toStrictEqual(refusal("new-memo"));
    expect(saveChatMemo(ref, memoId, "Revised note", duplicateSources, now)).toStrictEqual(refusal(memoId));

    expect(store.mergeChatMeta).not.toHaveBeenCalled();
});

test("refuses to add or save an empty memo without a source", () => {
    holdChat({ [memoId]: storedMemo });

    expect(addChatMemo(ref, "", undefined, now, () => "new-memo")).toStrictEqual({ ok: false, reason: "empty" });
    expect(saveChatMemo(ref, memoId, "", [], now)).toStrictEqual({ ok: false, reason: "empty" });

    expect(store.mergeChatMeta).not.toHaveBeenCalled();
});

test("reads the source message's role, saying, and current text", () => {
    const message: Message = { chatId: messageId, role: "char", saying: "Mira", data: "Original reply" };
    holdChat(undefined, [message]);

    expect(chatMemoSourceLine(ref, messageId)).toStrictEqual({
        present: true,
        role: "char",
        saying: "Mira",
        preview: "Original reply",
    });

    message.data = "Edited reply";
    expect(chatMemoSourceLine(ref, messageId)).toStrictEqual({
        present: true,
        role: "char",
        saying: "Mira",
        preview: "Edited reply",
    });
});

test("collapses whitespace before cutting the source preview to 80 characters", () => {
    const emoji = "🌙".repeat(69);
    holdChat(undefined, [
        { chatId: messageId, role: "user", saying: "Author", data: ` \tFirst \n\tline\n${emoji}extra` },
    ]);

    expect(chatMemoSourceLine(ref, messageId)).toStrictEqual({
        present: true,
        role: "user",
        saying: "Author",
        preview: `First line ${emoji}`,
    });
});

test("reports a memo's source as gone when its message id is absent from the chat", () => {
    holdChat({ [memoId]: storedMemo }, [{ chatId: "message-2", role: "user", data: "An unrelated message" }]);

    expect(chatMemoSourceLine(ref, messageId)).toStrictEqual({ present: false });
});
