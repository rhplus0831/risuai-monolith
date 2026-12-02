import type { Chat } from "../../../../shared/database.ts";
import {
    applyChatResult,
    captureChatBaseline,
    chatOwnerToken,
    type ChatRef,
    ensureChatLoaded,
    findChat,
    pinChat,
} from "../chatStore.svelte";

/**
 * Runs `edit` on a copy of a chat (it may await) and applies its changes. Does nothing when the chat
 * is gone. The chat is pinned (kept loaded) from its load until the changes are applied.
 */
export async function editChat(ref: ChatRef, edit: (chat: Chat) => void | Promise<void>): Promise<void> {
    const owner = chatOwnerToken(ref.chaId);
    const release = pinChat(ref);
    try {
        // A chat deleted meanwhile, or whose character's chats were replaced (even under the same
        // ids), is left alone.
        if (!(await ensureChatLoaded(ref)) || chatOwnerToken(ref.chaId) !== owner || !findChat(ref)) {
            return;
        }
        const baseline = captureChatBaseline(ref);
        const draft = structuredClone(baseline.chat);
        await edit(draft);
        applyChatResult(baseline, draft);
    } finally {
        release();
    }
}
