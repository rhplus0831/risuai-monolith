import { selectedCharacter } from "../storage/characterStore.svelte";
import { resolveEffectiveCharacterSoon } from "../storage/characterVersions.svelte";
import { settings } from "../storage/settingsViews.svelte";
import { getChatVarOf } from "../parser/chatVar.svelte";
import { type Chat, type Message, type loreBook } from "../storage/database.svelte";
import { tokenize } from "../tokenizer";
import { chatDisplayIds } from "../storage/chatBinding.svelte";
import { loreWriteFenced } from "../storage/chatFieldDraft.svelte";
import { risuChatParser } from "../parser/parser.svelte";
import { findCharacterbyId, getUserName, pickHashRand, selectSingleFile } from "../util";
import { alertError, alertNormal } from "../alert";
import { language } from "../../lang";
import { downloadFile } from "../globalApi.svelte";
import { getModuleLorebooks } from "./modules";
import { activateLore } from "../../../shared/lore/activation.ts";
import { v4 } from "uuid";
import {
    type ChatRef,
    chatOwnerToken,
    currentChatRef,
    ensureChatLoaded,
    findChat,
    pinChat,
    selectedChat,
    setChatMeta,
} from "../storage/chatStore.svelte";
import type { DeepReadonly } from "../../../shared/readonly.ts";
import { findCharacter, updateCharacter } from "../storage/characterStore.svelte";
import { giveLoreIds } from "../storage/localLoreDraft.svelte";
import { readLorebookFile, renewClashingLoreKeys } from "./lorebookImport";

/**
 * Provides the tab host for `shared/lore/activation.ts` and lore editor/import/export helpers. Activation pins its
 * captured chat, activates the lore of the card that chat uses (`resolveEffectiveCharacterSoon`: the snapshot of a chat
 * pinned to a character version), and supplies its ref to variables, CBS, and module lookup; token counts use its
 * display ids. The editor, import, and export helpers work on the selected character's own record. The
 * calculator in `src/ts/process/infunctions.ts` still reads the selected chat. Replacing the owner's chats invalidates
 * the run. Local lore writes start from this tab's copy, which is behind once a job writes entries, so they use the
 * draft's `loreWriteFenced` guard, also for jobs announced by the feed. Global lore edits are not fenced. Imports
 * capture their destination before the file dialog.
 */

/** Appends entries to the selected chat's local lore (through the chat module); refused during a job there. */
function appendLocalLore(entries: loreBook[]) {
    const ref = currentChatRef();
    const chat = ref ? findChat(ref) : undefined;
    if (!ref || !chat) {
        return;
    }
    if (loreWriteFenced(ref)) {
        alertError(language.chatGenerating);
        return;
    }
    addToLocalLore(ref, chat, entries);
}

/** Saves `entries` at the end of the chat's local lore, each under an id no other entry of it has. */
function addToLocalLore(ref: ChatRef, chat: DeepReadonly<Chat>, entries: loreBook[]) {
    const stored = chat.localLore ?? [];
    const localLore = [...stored, ...entries] as loreBook[];
    giveLoreIds(stored, localLore);
    setChatMeta(ref, { localLore });
}

/**
 * New entries use bookVersion 2 so re-import keeps literal legacy tags in authored prompts.
 * Adds an empty entry: `type` 0 to the selected character's `globalLore`, written in place and not
 * fenced by a running job; 1 to the selected chat's local lore (`appendLocalLore`, refused during a job
 * there); any other value adds nothing.
 */
export function addLorebook(type: number) {
    const char = selectedCharacter();
    if (type === 0) {
        char.globalLore.push({
            key: "",
            comment: `New Lore ${char.globalLore.length + 1}`,
            content: "",
            mode: "normal",
            bookVersion: 2,
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        });
    } else if (type === 1) {
        appendLocalLore([
            {
                key: "",
                comment: `New Lore ${(selectedChat()?.localLore?.length ?? 0) + 1}`,
                content: "",
                mode: "normal",
                bookVersion: 2,
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            },
        ]);
    }
}

/** `addLorebook` for a folder entry, keyed `\uf000folder:` and a fresh uuid. */
export function addLorebookFolder(type: number) {
    const char = selectedCharacter();
    const id = v4();
    if (type === 0) {
        char.globalLore.push({
            key: "\uf000folder:" + id,
            comment: `New Folder`,
            content: "",
            mode: "folder",
            bookVersion: 2,
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        });
    } else if (type === 1) {
        appendLocalLore([
            {
                key: "\uf000folder:" + id,
                comment: `New Folder`,
                content: "",
                mode: "folder",
                bookVersion: 2,
                insertorder: 100,
                alwaysActive: false,
                secondkey: "",
                selective: false,
            },
        ]);
    }
}

/**
 * The active lore of `chatRef`'s chat (default: the selected character's selected chat): the
 * shared activation (`shared/lore/activation.ts`) with the client's state and detached preview flags.
 */
export async function loadLoreBookV3Prompt(chatRef?: ChatRef | null) {
    const ref = chatRef ?? currentChatRef();
    // The chat stays loaded for the whole activation (its variables are read and written as it goes).
    const release = ref ? pinChat(ref) : null;
    try {
        return await activatePinnedLore(ref);
    } finally {
        release?.();
    }
}

async function activatePinnedLore(ref: ChatRef | null) {
    // The card the chat uses: a chat pinned to a character version activates that snapshot's lore,
    // as its server job does, and one whose snapshot is gone activates nothing.
    // Only a pinned chat whose snapshot is not loaded yields here: every other activation reads its
    // chat in the caller's own step, before anything queued behind the call runs.
    let char = selectedCharacter();
    if (ref) {
        const soon = resolveEffectiveCharacterSoon(ref);
        const resolved = soon instanceof Promise ? await soon : soon;
        if (resolved.missingVersionId !== undefined) {
            throw new Error(language.characterVersions.gone);
        }
        char = resolved.character;
    }
    const lorechat = ref ? findChat(ref) : selectedChat();
    if (!lorechat) {
        // A chat that is not loaded (the selected one while it loads) has no lore to activate yet.
        throw new Error("The chat is not loaded");
    }
    // The chat's owner now: if its character's chats are replaced during the activation (even under
    // the same ids), its variables are not read or written there and the result is dropped.
    const owner = ref ? chatOwnerToken(ref.chaId) : null;
    // The chat's model preset for the token counts (its display ids), read now: the selected chat
    // can change during the activation. Without a chat, the settings views'.
    const ids = ref ? chatDisplayIds(ref) : null;
    const tokenScope = ids?.presetId && ids.modelPresetId ? ids : undefined;
    const same = () => {
        if (ref && chatOwnerToken(ref.chaId) !== owner) {
            throw new Error("The chat changed during the lore activation");
        }
    };
    // Lore inspections must not consume entries before a real server send can activate them.
    const previewVars = new Map<string, string>();
    const result = await activateLore(
        {
            character: char,
            chat: lorechat,
            moduleLorebooks: getModuleLorebooks(ref),
            loreBookDepth: settings.memoryTranslateMedia.loreBookDepth,
            loreBookToken: settings.providers.loreBookToken,
            userName: getUserName(ref),
        },
        {
            findCharacterName: (id) => findCharacterbyId(id)?.name,
            getChatVar: (key) => {
                same();
                return previewVars.get(key) ?? getChatVarOf(ref, key);
            },
            setChatVar: (key, value) => {
                same();
                previewVars.set(key, value);
            },
            pickHashRand,
            parseCBS: (text) => {
                same();
                return risuChatParser(text, { chara: char, chatRef: ref });
            },
            tokenize: (text) => tokenize(text, tokenScope),
            testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
        },
    );
    same();
    return result;
}

/**
 * Imports a lorebook file (`readLorebookFile`) into the selected character's lore (`"global"`, its
 * `globalLore`) or the selected chat's (`"local"`, its `localLore`, refused with
 * `chatGenerating` during a job there). Those are the only modes: the settings-level lorebook pages
 * (`Database.loreBook`) have none here or in `exportLoreBook`.
 */
export async function importLoreBook(mode: "global" | "local") {
    const chaId = selectedCharacter()?.chaId;
    // The chat (for local lore) is captured before the file dialog, so a chat switch cannot redirect
    // it, with its owner (a replacement of its character's chats meanwhile gets nothing).
    const chatTarget = mode === "local" ? currentChatRef() : null;
    const chatOwner = chatTarget ? chatOwnerToken(chatTarget.chaId) : null;
    const file = await selectSingleFile(["json", "lorebook"]);
    if (!file?.data) return;

    const lore = readLorebookFile(file.data);
    if (!lore) {
        alertError(language.errors.noData);
        return;
    }
    if (!lore.length) return;
    try {
        if (mode === "global") {
            // The character selected when the import started, by id; a character removed meanwhile gets nothing.
            const character = chaId === undefined ? undefined : findCharacter(chaId);
            if (character) {
                const own = character.globalLore ?? [];
                updateCharacter(chaId, { globalLore: [...own, ...renewClashingLoreKeys(own, lore)] });
            }
        } else if (chatTarget) {
            // Loaded again: the dialog may have outlasted the chat's stay in memory.
            const chat = await ensureChatLoaded(chatTarget);
            if (chat && chatOwnerToken(chatTarget.chaId) === chatOwner) {
                // Checked at the write: a job may have started in the chat while the dialog was open.
                if (loreWriteFenced(chatTarget)) {
                    alertError(language.chatGenerating);
                    return;
                }
                addToLocalLore(chatTarget, chat, renewClashingLoreKeys(chat.localLore ?? [], lore));
            }
        }
    } catch (error) {
        alertError(error);
    }
}

/**
 * Downloads the selected character's lore (`"global"`) or the selected chat's local lore (`"local"`)
 * as a Risu export (`lorebook_export.json`). A local export of a chat that is not loaded yet refuses
 * with `localLoreExportNotLoaded`.
 */
export async function exportLoreBook(mode: "global" | "local") {
    try {
        let lore: unknown;
        if (mode === "global") {
            lore = selectedCharacter().globalLore;
        } else {
            const chat = selectedChat();
            if (!chat) {
                // The selected chat is not loaded yet: there is no lorebook to export.
                alertError(language.localLoreExportNotLoaded);
                return;
            }
            lore = chat.localLore ?? [];
        }
        const stringl = Buffer.from(
            JSON.stringify({
                type: "risu",
                ver: 1,
                data: lore,
            }),
            "utf-8",
        );

        await downloadFile(`lorebook_export.json`, stringl);

        alertNormal(language.successExport);
    } catch (error) {
        alertError(error);
    }
}
