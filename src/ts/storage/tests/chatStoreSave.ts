import type { ChatGroup, ChatOrderChange } from "../../../../shared/chats.ts";
import type { ChatWork } from "../chatStore.svelte";
import type { ServerStore } from "./storeBackedServer";

/** Drive one fixture's save loop, keeping the steps separate for delayed receipts and conflict tests. */
export function createChatSaveCycle(chat: typeof import("../chatStore.svelte"), store: ServerStore) {
    const take = () => chat.takeChatWork(new Set());
    // Decode the actual wire format so group ids, retry flags and orders reach the server as sent.
    const bodyOf = (work: ChatWork) => {
        const body = chat.chatWorkBody(work);
        return {
            chats: body.chats.map((text): ChatGroup => JSON.parse(text)),
            chatOrders: body.chatOrders.map((text): ChatOrderChange => JSON.parse(text)),
        };
    };
    const apply = (work: ChatWork) =>
        work.groups.length + work.orders.length === 0
            ? { results: [], chats: [], chatOrders: [] }
            : store.applyChanges(bodyOf(work));
    const ack = (work: ChatWork, result: ReturnType<typeof apply>) =>
        chat.ackChatWork(work, result.chats, result.chatOrders);
    const applyAndAck = (work: ChatWork) => {
        const result = apply(work);
        const refresh = ack(work, result);
        return { work, result, refresh };
    };
    return { take, bodyOf, apply, ack, applyAndAck };
}
