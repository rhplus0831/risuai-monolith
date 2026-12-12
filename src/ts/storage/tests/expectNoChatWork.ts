import { expect } from "vitest";

type ChatStore = typeof import("../chatStore.svelte");

/** Check the save loop's write and refresh paths without taking or settling any work. */
export function expectNoChatWork(chat: ChatStore) {
    expect(chat.hasUnsavedChatWork()).toBe(false);
    expect(chat.deferredReloads()).toEqual([]);
    expect(chat.hasIdleRefresh()).toBe(false);
}
