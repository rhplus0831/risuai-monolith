import { onDestroy, untrack } from "svelte";
import { fromStore } from "svelte/store";
import { language } from "src/lang";
import { alertError } from "../alert";
import { chatStatusKey, generatingChatKeys } from "../process/chatStatus.svelte";
import { runningGenerations } from "../process/generationProgress.svelte";
import { isLocalSend, localSends } from "../process/localSends";
import { type ChatRef, chatInstallVersion, currentChatRef, findChat, isChatBehind } from "./chatStore.svelte";
import type { DeepReadonly } from "../../../shared/readonly.ts";

// Lazily observed by draft effects; structural actions can also read the current fence.
let sendsView: { current: ReadonlyMap<string, ChatRef | null> } | undefined;

/** Whether a send of this tab or a job this tab knows of runs in `ref` (reactive). */
export function loreWriteFenced(ref: ChatRef): boolean {
    return (
        isLocalSend(ref, (sendsView ??= fromStore(localSends)).current) ||
        generatingChatKeys().has(chatStatusKey(ref)) ||
        runningGenerations().some((job) => job.characterId === ref.chaId && job.chatId === ref.chatId)
    );
}

/** A memory write announced by a job can still be waiting for an idle read when the job ends. */
export function memoryEditorWriteFence(ref: ChatRef): string | null {
    if (loreWriteFenced(ref)) return language.chatGenerating;
    chatInstallVersion(ref);
    return isChatBehind(ref) ? language.memoryTasks.awaitingSync : null;
}

/**
 * Creates an independent, lazily started editing copy of the selected chat's array field. Editors
 * bind to and mutate `draft.value`, including nested fields; every change is saved through `write`.
 * Mounted editors share the effects until the last one leaves. Standalone callers can start a pinned copy.
 * A chat switch or another writer's change to the stored field replaces the copy. Synchronization
 * itself never writes, so opening a chat cannot create an absent optional field.
 *
 * While a send of this tab or a job this tab knows of runs in the chat, nothing is written. A job
 * can write the array from the chat as stored then (for example Lua `upsertLocalLoreBook` writes
 * the lorebook), and the server refuses a change made from a copy that lacks the job's entries.
 * A refused change is undone in the copy with the notice, never kept to be written later. The
 * job's write replaces the copy when it reaches the chat.
 */
export function createChatFieldDraft<T>(
    read: (chat: NonNullable<ReturnType<typeof findChat>>) => DeepReadonly<T[]> | undefined,
    write: (ref: ChatRef, value: T[]) => void,
    /** Completes edited rows inside the copy before they are saved, so their open editors stay mounted. */
    complete?: (stored: T[], value: T[]) => void,
) {
    const UNSET = Symbol();
    const draft = $state({ value: [] as T[], key: "" });
    let synced = "[]";
    let lastSource: DeepReadonly<T[]> | undefined | typeof UNSET = UNSET;
    let mounts = 0;
    let pinned = false;
    let stop: (() => void) | undefined;

    function release() {
        mounts--;
        if (mounts !== 0 || pinned) return;
        stop?.();
        stop = undefined;
        lastSource = UNSET;
        synced = "[]";
        draft.key = "";
        draft.value = [];
    }

    function start() {
        return $effect.root(() => {
            $effect.pre(() => {
                const ref = currentChatRef();
                const chat = ref ? findChat(ref) : undefined;
                const key = ref && chat ? `${ref.chaId}\u0000${ref.chatId}` : "";
                const source = chat && read(chat);
                untrack(() => {
                    // The chat store replaces the field array when a writer changes it.
                    if (source === lastSource && key === draft.key) return;
                    lastSource = source;
                    const text = JSON.stringify(source ?? []);
                    if (key !== draft.key || text !== synced) {
                        draft.key = key;
                        synced = text;
                        draft.value = JSON.parse(text);
                    }
                });
            });
            $effect(() => {
                // JSON reads the proxy's own keys directly, including `__proto__` data.
                const text = JSON.stringify(draft.value);
                const ref = currentChatRef();
                untrack(() => {
                    if (text === synced || !ref || `${ref.chaId}\u0000${ref.chatId}` !== draft.key) {
                        return;
                    }
                    // Check at the write. Progress frames alone must not resnapshot the draft.
                    if (loreWriteFenced(ref)) {
                        alertError(language.chatGenerating);
                        draft.value = JSON.parse(synced);
                        return;
                    }
                    complete?.(JSON.parse(synced), draft.value);
                    const saved = complete ? JSON.stringify(draft.value) : text;
                    const value: T[] = JSON.parse(saved);
                    write(ref, value);
                    const chat = findChat(ref);
                    lastSource = chat && read(chat);
                    synced = saved;
                    // The store can drop duplicate override ids when it installs the array.
                    if (lastSource && lastSource.length !== value.length) {
                        synced = JSON.stringify(lastSource);
                        draft.value = JSON.parse(synced);
                    }
                });
            });
        });
    }

    function useDraft(): typeof draft {
        try {
            onDestroy(release);
            mounts++;
        } catch (error) {
            if (!(error instanceof Error) || !error.message.includes("lifecycle_outside_component")) throw error;
            // Editor event handlers reuse the mounted copy. Only a standalone start pins it.
            if (mounts === 0) pinned = true;
        }
        stop ??= start();
        return draft;
    }
    return { draft, useDraft };
}
