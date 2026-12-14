import type { ChatRef } from "./storage/chatStore.svelte";

/**
 * Reactive controller for the unified Prompt & Cache Inspector modal (`PromptCacheInspectorModal.svelte`).
 * Allows any chat UI surface (`Chat.svelte`, `ContextMeter.svelte`, `AlertComp.svelte`) to open either
 * the chat session overview or a specific message's prompt-cache diff view.
 */

export type PromptInspectorTab = "overview" | "diff";

export interface PromptInspectorRequest {
    chatRef: ChatRef;
    tab: PromptInspectorTab;
    targetMessageId?: string | null;
    targetRequestId?: string | null;
}

export const promptInspectorState = $state<{ active: PromptInspectorRequest | null }>({
    active: null,
});

export function openPromptInspector(request: PromptInspectorRequest): void {
    promptInspectorState.active = {
        chatRef: { chaId: request.chatRef.chaId, chatId: request.chatRef.chatId },
        tab: request.tab,
        targetMessageId: request.targetMessageId ?? null,
        targetRequestId: request.targetRequestId ?? null,
    };
}

export function closePromptInspector(): void {
    promptInspectorState.active = null;
}
