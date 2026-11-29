import { chatMemoryAlgorithm, type ChatMemoryInput, type ChatMemorySettings } from "../../../../shared/chatMemory.ts";
import type { MemoryTaskBase } from "../../../../shared/jobs.ts";
import { RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../../shared/resources.ts";
import type { ResourceKindRegistry } from "../../data/kinds.ts";
import type { ResourceStore } from "../../data/resourceStore.ts";

/** Read the current algorithm from stored metadata and the sections loadJobScope projects, without messages. */
export function storedMemoryAlgorithm(
    store: Pick<ResourceStore, "readRefs" | "chatMeta">,
    kinds: ResourceKindRegistry,
) {
    const refs = [RESOURCE_KIND.ui, RESOURCE_KIND.memoryTranslateMedia].map((name) => {
        const kind = kinds.get(name);
        if (!kind) throw new Error(`Unknown resource kind ${name}`);
        return { kind, id: SINGLETON_RESOURCE_ID };
    });
    return (
        input: Pick<MemoryTaskBase, "chatRef">,
        chat: ChatMemoryInput | undefined = store.chatMeta(input.chatRef.chaId, input.chatRef.chatId)?.data,
    ) => {
        const settings = Object.assign({}, ...store.readRefs(refs).items.map(({ data }) => data)) as ChatMemorySettings;
        return chatMemoryAlgorithm(settings, chat);
    };
}
