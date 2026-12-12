import { expect } from "vitest";
import type { ChatBindingFields } from "../../../../shared/chatBinding.ts";
import type { ChatModule } from "./chatStoreHarness";
import { createChatSaveCycle } from "./chatStoreSave";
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
    const { take, applyAndAck } = createChatSaveCycle(chat, server.store);
    const commit = () => {
        const work = take();
        expect(work.groups.length).toBeLessThanOrEqual(1);
        applyAndAck(work);
        return work.groups[0]?.ops ?? [];
    };
    const summaryOf = (chaId: string, chatId: string) =>
        server.store
            .readRefs([], { chatSummaryCollections: [chaId] })
            .chatSummaryCollections![0].chats.find((summary) => summary.id === chatId);
    return { take, commit, summaryOf };
}
