import { onChatRemoved, type ChatRemoval } from "../storage/chatStore.svelte";
import { getResourceEpoch } from "../storage/resourceClient";

const namespace = "risu:ooc-partial:";

export function partialPrefix({ chaId, chatId }: ChatRemoval): string {
    const owner = chatId === null ? JSON.stringify([chaId]).slice(0, -1) + "," : JSON.stringify([chaId, chatId]) + ":";
    return `${namespace}${getResourceEpoch()}:${owner}`;
}

function removePartials(matches: (key: string) => boolean) {
    try {
        for (const key of Object.keys(localStorage)) if (matches(key)) localStorage.removeItem(key);
    } catch {
        /* Browser storage may be unavailable during boot or teardown. */
    }
}

/** Boot loads this module even when the OOC panel is never opened. */
export function discardOldOocPartials(epoch: string) {
    if (!epoch) return;
    const current = `${namespace}${epoch}:`;
    removePartials((key) => key.startsWith(namespace) && !key.startsWith(current));
}

onChatRemoved((removal) => {
    const prefix = partialPrefix(removal);
    removePartials((key) => key.startsWith(prefix));
});
