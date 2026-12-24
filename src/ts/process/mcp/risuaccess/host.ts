import { settings } from "../../../storage/settingsViews.svelte";
import { language } from "src/lang";
import { alertConfirm, openAlertDialog } from "src/ts/alert";
import { findCharacter, updateCharacter, characterList } from "src/ts/storage/characterStore.svelte";
import { findModule, setModuleEnabled, updateModule } from "src/ts/storage/collectionStore.svelte";
import {
    chatVersionPin,
    patchesCharacterCard,
    resolvedEffectiveCharacterNow,
} from "src/ts/storage/characterVersions.svelte";
import { CHARACTER_FIXED_FIELDS, MutationValidationError } from "src/ts/storage/mutationValidation";
import type { RisuAccessHost, RisuAccessWrite } from "../../../../../shared/mcp/risuaccess/host.ts";
import { createChatReads } from "../../../../../shared/mcp/risuaccess/reads.ts";
import { getCharacter } from "./utils";
import {
    type ChatRef,
    chatCoordinates,
    chatOwnerToken,
    chatReadRevision,
    ensureChatLoaded,
    findChat,
    isChatBehind,
    pinChat,
    readDetachedChatRows,
    selectedChatId,
} from "src/ts/storage/chatStore.svelte";

/** Keep the screen's window in place and page older rows at one revision, even across byte limits. */
async function historyPage(ref: ChatRef, count: number, offset: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const held = findChat(ref);
    const coordinates = isChatBehind(ref) ? undefined : chatCoordinates(ref);
    const end = coordinates ? Math.max(0, coordinates.totalMessages - offset) : undefined;
    if (end === 0) return [];
    if (held && coordinates && end !== undefined) {
        const start = Math.max(0, end - count);
        const first = coordinates.startIndex;
        if (start >= first && end <= first + held.message.length) return held.message.slice(start - first, end - first);
    }

    const release = pinChat(ref);
    try {
        const owner = chatOwnerToken(ref.chaId);
        const revision = chatReadRevision(ref);
        let beforeIndex = offset ? end : undefined;
        let rows: Awaited<ReturnType<RisuAccessHost["currentMessages"]>> = [];
        while (rows.length < count) {
            // For an unloaded chat an offset first needs the total, available on even a one-row read.
            const limit = offset && beforeIndex === undefined ? 1 : count - rows.length;
            const page = await readDetachedChatRows(ref, { limit, beforeIndex }, signal);
            signal?.throwIfAborted();
            if (owner !== chatOwnerToken(ref.chaId) || page.status === "gone" || page.status === "cancelled") return [];
            if (page.status !== "ok" || page.revision !== revision || chatReadRevision(ref) !== revision) break;
            if (offset && beforeIndex === undefined) {
                if (offset >= page.totalMessages) return [];
                beforeIndex = page.totalMessages - offset;
                continue;
            }
            if (page.startIndex + page.messages.length !== (beforeIndex ?? page.totalMessages)) break;
            rows = [...page.messages, ...rows];
            if (rows.length === count || page.startIndex === 0) return rows;
            if (!page.messages.length) break;
            beforeIndex = page.startIndex;
        }
        // Let the chat store reconcile local changes or a moved revision before taking a slice.
        const messages = (await ensureChatLoaded(ref))?.message ?? [];
        signal?.throwIfAborted();
        const last = Math.max(0, messages.length - offset);
        return messages.slice(Math.max(0, last - count), last);
    } finally {
        release();
    }
}

/** A mutation's outcome as the shared handlers take it: a refused value is an answer, not a throw. */
function written(write: () => boolean): RisuAccessWrite {
    try {
        return write() ? { ok: true } : { ok: false, notFound: true };
    } catch (error) {
        if (error instanceof MutationValidationError) {
            return { ok: false, error: error.message };
        }
        throw error;
    }
}

const readsOf = createChatReads();

/**
 * The RisuAccess tools' host in the tab (`shared/mcp/risuaccess/host.ts`): the mirror records, the
 * mutation modules, and the consent prompt. The handlers themselves are shared with the server.
 *
 * `chatRef` is the chat a request's tool call is for (`callMCPTool`): an empty character id names its
 * character, and that character's history is that chat, as a server job's scope does
 * (`server/src/mcp/internal.ts`). Another character's history is its selected chat in this tab.
 * `null` is a request without a chat: an empty id names no character. `undefined` (a call without a
 * request, the Playground) keeps the selection and reads the stored records. A request's chat that is
 * pinned to a character version reads its character under that snapshot's card (`asRead`), also when a
 * lookup by id or name resolves to it, and refuses a patch of that character's card fields, as the
 * server host does; the catalog listing stays the stored records. A request's host is built per call by
 * `src/ts/process/mcp/risuaccess/client.ts`; failures retain the tab's behavior: a character with
 * no selected chat reads as an empty history when its history is resolved through that selection.
 */
export function tabRisuAccessHostFor(chatRef: ChatRef | null | undefined, signal?: AbortSignal): RisuAccessHost {
    /**
     * `found` as a tool reads it: the request chat's character under the card that chat uses now,
     * any other character as stored. The host is synchronous, so a pinned chat's snapshot comes
     * from the cache, which the call's entry filled (`RisuAccessClient.callToolForChat`). A
     * snapshot that is gone or not loaded answers no character, never the stored card the chat
     * does not use.
     */
    const asRead = <T extends { chaId: string }>(found: T | undefined): T | undefined =>
        chatRef && found?.chaId === chatRef.chaId
            ? (resolvedEffectiveCharacterNow(chatRef).character as unknown as T | undefined)
            : found;
    return {
        // The lookup is by the stored id or name; the request chat's character is then read as its chat uses it.
        getCharacter: (id) => {
            if (id || chatRef === undefined) {
                return asRead(getCharacter(id));
            }
            return chatRef ? asRead(findCharacter(chatRef.chaId)) : undefined;
        },
        findCharacter: (chaId) => asRead(findCharacter(chaId)),
        characters: () => characterList(),
        // The request's chat for its character, else the character's selected chat in this tab, loaded first.
        currentMessages: async (char, count, offset = 0) => {
            const chatId = chatRef && char.chaId === chatRef.chaId ? chatRef.chatId : selectedChatId(char.chaId);
            if (chatId === null) return [];
            const ref = { chaId: char.chaId, chatId };
            if (count === undefined) return (await ensureChatLoaded(ref))?.message ?? [];
            return historyPage(ref, count, offset, signal);
        },
        updateCharacter: (chaId, patch) => {
            signal?.throwIfAborted();
            // The chat's pin as it is now, in the same synchronous step as the write: a tool's consent
            // prompt can stay open while the chat is pinned. A patch with a fixed field goes on to
            // the write's own refusal, as the server's validation precedes its pin check.
            const fields = Object.keys(patch);
            if (
                chatRef &&
                chaId === chatRef.chaId &&
                patchesCharacterCard(fields) &&
                !fields.some((field) => CHARACTER_FIXED_FIELDS.has(field)) &&
                chatVersionPin(chatRef) !== undefined
            ) {
                return findCharacter(chaId)
                    ? {
                          ok: false,
                          error: "This chat uses a saved version of the character, so the character's card cannot be changed from it; nothing was changed",
                      }
                    : { ok: false, notFound: true };
            }
            return written(() => updateCharacter(chaId, patch));
        },
        modules: () => settings.modules,
        enabledModules: () => settings.enabledModules || [],
        findModule,
        updateModule: (id, patch, enabled) => {
            signal?.throwIfAborted();
            const result = written(() => updateModule(id, patch));
            if (result.ok && enabled !== undefined) {
                setModuleEnabled(id, enabled);
            }
            return result;
        },
        // Calls without a chat share one memory.
        reads: readsOf(chatRef?.chaId, chatRef?.chatId),
        confirm: (tool, action) => {
            const prompt = language.mcpAccessPrompt.replace("{{tool}}", () => tool).replace("{{action}}", () => action);
            if (!signal) return alertConfirm(prompt);
            signal.throwIfAborted();
            const { value, dialog } = openAlertDialog(() => alertConfirm(prompt));
            const cancel = () => dialog?.cancel();
            signal.addEventListener("abort", cancel, { once: true });
            if (signal.aborted) cancel();
            // Await the prompt directly in writeConfirmed so a queued edit cannot overtake the write.
            const cleanup = () => signal.removeEventListener("abort", cancel);
            void value.then(cleanup, cleanup);
            return value;
        },
    };
}

/** The host for a call without a request: the selected character and chat. */
export const tabRisuAccessHost: RisuAccessHost = tabRisuAccessHostFor(undefined);
