import { expect } from "vitest";
import type { ChatBindingFields } from "../../../../shared/chatBinding.ts";
import type { ChatModule } from "./chatStoreHarness";
import type { StoreBackedServer } from "./storeBackedServer";

export const ref = (chatId: string, chaId = "c") => ({ chaId, chatId });

/** Seed one chat with a loadable body and the binding fields the scenario names. */
export const bindingChat = (characterId: string, id: string, binding: ChatBindingFields) => ({
    characterId,
    chatId: id,
    baseRevision: null,
    ops: [
        {
            op: "create",
            chat: {
                id,
                name: id.toUpperCase(),
                note: "",
                localLore: [],
                message: [{ role: "user", data: `${id} text`, chatId: `${id}-0` }],
                ...binding,
            },
        },
    ],
});

/** Save the current test's chat work through the same serialized groups and orders as the save loop. */
export function bindingPersistence(chat: ChatModule, server: StoreBackedServer) {
    const take = () => chat.takeChatWork(new Set());
    const commit = () => {
        const work = take();
        expect(work.groups.length).toBeLessThanOrEqual(1);
        const body = chat.chatWorkBody(work);
        const receipt =
            work.groups.length + work.orders.length === 0
                ? { chats: [], chatOrders: [] }
                : server.store.applyChanges({
                      chats: body.chats.map((text) => JSON.parse(text)),
                      chatOrders: body.chatOrders.map((text) => JSON.parse(text)),
                  });
        chat.ackChatWork(work, receipt.chats, receipt.chatOrders);
        return work.groups[0]?.ops ?? [];
    };
    const summaryOf = (chaId: string, chatId: string) =>
        server.store
            .readRefs([], { chatSummaryCollections: [chaId] })
            .chatSummaryCollections![0].chats.find((summary) => summary.id === chatId);
    return { take, commit, summaryOf };
}
