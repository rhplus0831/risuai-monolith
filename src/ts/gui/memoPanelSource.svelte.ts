import { memoPanelOpen } from "src/ts/screenVisibility";
import type { ChatRef } from "src/ts/storage/chatStore.svelte";

export const memoPanelSource = $state({
    pending: null as { ref: ChatRef; messageId: string; text: string } | null,
});

export function openMemoPanelWithSource(ref: ChatRef, messageId: string, text: string): void {
    memoPanelSource.pending = { ref: { ...ref }, messageId, text };
    memoPanelOpen.set(true);
}
