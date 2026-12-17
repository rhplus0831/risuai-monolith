import { chatMemoryAlgorithm, type ChatMemoryInput } from "../../../../shared/chatMemory.ts";
import type { MemoryTaskBase } from "../../../../shared/jobs.ts";
import type { ResourceStore } from "../../data/resourceStore.ts";

/** Read the current algorithm from stored chat metadata, without messages. */
export function storedMemoryAlgorithm(store: Pick<ResourceStore, "chatMeta">, _kinds?: unknown) {
    return (
        input: Pick<MemoryTaskBase, "chatRef">,
        chat: ChatMemoryInput | undefined = store.chatMeta(input.chatRef.chaId, input.chatRef.chatId)?.data,
    ) => chatMemoryAlgorithm(chat);
}
