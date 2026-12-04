import { inputHookHistoryCounts, inputHookMessages, type InputHook } from "../../../shared/inputHooks.ts";
import { buildTranslatorHistory, type TranslatorHistory } from "../../../shared/translation/historySlots.ts";
import type { Message } from "../../../shared/database.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { language } from "../../lang";
import { capturePluginContext } from "../plugins/apiV3/pluginContext";
import {
    chatOwnerToken,
    chatWindow,
    chatHasUnackedWork,
    isChatStreamedHere,
    readDetachedChatRows,
    ensureFullChatLoaded,
    findChat,
    pinChat,
    type ChatRef,
} from "../storage/chatStore.svelte";
import { settings } from "../storage/settingsViews.svelte";
import { countTokensBatchInScope, tabTokenScope } from "../tokenizer";
import { requestChatData } from "./request/request";

/**
 * Input hooks are tab requests on the chat's bound presets: the otherAx slot, or the hook's model
 * profile. `tools: []` keeps tool records out of the chat; plugins' request replacers still run.
 * The chat stays pinned through history preparation, the request, and cancellation of a returned stream.
 */

/**
 * Reads only the history requested by a hook, with a tokenizer scope captured from
 * the chat's presets before yielding. Complete chats start history preparation synchronously.
 * Requests one buffered reply and returns its trimmed text (an empty string included).
 * Missing history chats, request failures, streams, and multiline replies throw; aborts propagate.
 */
export async function runInputHook(
    hook: InputHook,
    { ref, content, draft, signal }: { ref: ChatRef; content: string; draft: string; signal: AbortSignal },
): Promise<string> {
    const owner = chatOwnerToken(ref.chaId);
    const release = pinChat(ref);
    try {
        const { presetId, modelPresetId } = capturePluginContext(ref)!;
        const captured = tabTokenScope({ presetId, modelPresetId });
        if (signal.aborted) {
            throw signal.reason;
        }

        let history: TranslatorHistory | undefined;
        const counts = inputHookHistoryCounts(hook.prompt);
        if (counts.length > 0) {
            let messages = findChat(ref)?.message;
            const window = chatWindow(ref);
            if (window) {
                const count = Math.max(...counts);
                const held = takeHistoryRows(messages ?? [], count);
                if (window.hasNewer || (!held.complete && window.startIndex > 0)) {
                    messages = await readInputHistory(ref, count, signal, owner);
                    signal.throwIfAborted();
                    if (chatOwnerToken(ref.chaId) !== owner || !findChat(ref)) throw new Error(language.error);
                }
            }
            if (messages === undefined) {
                throw new Error(language.error);
            }
            history = await buildTranslatorHistory({
                messages,
                messageIndex: messages.length,
                counts,
                maxTokens: settings.memoryTranslateMedia.translatorHistoryMaxTokens,
                countTokensBatch: (texts) => countTokensBatchInScope(texts, captured, signal),
            });
        }

        signal.throwIfAborted();
        const response = await requestChatData(
            {
                formated: inputHookMessages(hook, { content, draft }, history),
                bias: {},
                chatRef: ref,
                chatOwner: owner,
                tools: [],
                useStreaming: false,
                noMultiGen: true,
                ...(hook.model.mode === "profile" ? { profileId: hook.model.profileId } : {}),
            },
            "otherAx",
            signal,
        );
        if (response.type === "streaming") {
            try {
                await response.result.cancel();
            } catch {
                // Cancellation still releases the transport's pin when it rejects.
            }
        }
        if (signal.aborted) {
            throw signal.reason;
        }
        if (response.type === "fail") {
            throw new Error(response.result);
        }
        if (response.type !== "success") {
            throw new Error(language.error);
        }
        return response.result.trim();
    } finally {
        release();
    }
}

/** Matches translator history eligibility, retaining only rows that can contribute to its slots. */
function takeHistoryRows(messages: readonly DeepReadonly<Message>[], count: number) {
    const rows: DeepReadonly<Message>[] = [];
    for (let index = messages.length - 1; index >= 0; index--) {
        const row = messages[index];
        if (row.disabled === "allBefore") return { rows: rows.reverse(), complete: true };
        if (row.disabled === true || row.isComment === true) continue;
        rows.push(row);
        if (rows.length >= count) return { rows: rows.reverse(), complete: true };
    }
    return { rows: rows.reverse(), complete: false };
}

async function readInputHistory(ref: ChatRef, count: number, signal: AbortSignal, owner: string) {
    const checkCurrent = () => {
        signal.throwIfAborted();
        if (chatOwnerToken(ref.chaId) !== owner || !findChat(ref)) throw new Error(language.error);
    };
    attempts: for (let attempt = 0; attempt < 3; attempt++) {
        let revision: string | undefined;
        let beforeIndex: number | undefined;
        let rows: DeepReadonly<Message>[] = [];
        while (true) {
            const page = await readDetachedChatRows(ref, { limit: 80, beforeIndex }, signal);
            checkCurrent();
            if (page.status === "gone" || page.status === "cancelled") throw new Error(language.error);
            if (page.status !== "ok" || chatHasUnackedWork(ref) || isChatStreamedHere(ref)) break attempts;
            if (revision !== undefined && page.revision !== revision) continue attempts;
            revision = page.revision;
            const taken = takeHistoryRows(page.messages, count - rows.length);
            rows = [...taken.rows, ...rows];
            if (taken.complete || page.startIndex === 0) return rows;
            if (!page.messages.length || (beforeIndex !== undefined && page.startIndex >= beforeIndex)) break attempts;
            beforeIndex = page.startIndex;
        }
    }
    const loaded = await ensureFullChatLoaded(ref);
    checkCurrent();
    if (!loaded) throw new Error(language.error);
    return loaded.message;
}
