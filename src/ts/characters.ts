import { selectCharacter, selection } from "./storage/selection.svelte";
import { isArchivedGroup } from "./storage/archivedGroup";
import { settings } from "./storage/settingsViews.svelte";
import { writable } from "svelte/store";
import escapeRegExp from "lodash/escapeRegExp";
import { saveImage, type character, type Chat, type ChatFolder, defaultSdDataFunc } from "./storage/database.svelte";
import { plainClone } from "../../shared/presets.ts";
import { isValidCharacterTrashTime } from "../../shared/characters.ts";
import { normalizeIdList } from "../../shared/ids.ts";
import { withoutCandidateCheckpoints } from "../../shared/rerollCandidates.ts";
import { expandLegacyHypa } from "../../shared/legacyHypa.ts";
import { normalizeLegacyChatMemos } from "../../shared/chatMemos.ts";
import { greetingText } from "../../shared/greetings.ts";
import type { StructuredMemoryFileEntry, StructuredMemoryFileRecords } from "../../shared/structuredMemory.ts";
import { isSealedHypaV3Data } from "../../shared/structuredMemory.ts";
import { isPlainObject } from "../../shared/valueKinds.ts";
import { alertAddCharacter, alertConfirm, alertError, alertNormal, alertSelect, alertWait } from "./alert";
import { language } from "../lang";
import { checkNullish, findCharacterbyId, getUserName, selectMultipleFileHandles, selectSingleFile } from "./util";
import { v4 as uuidv4, v4 } from "uuid";
import { getImageType } from "./media";
import { OpenRealmStore } from "./stores.svelte";
import {
    addCharacter as addCharacterRecord,
    findCharacter,
    selectedCharacter,
    updateCharacter,
    characterList,
    characterSnapshot,
    prepareNewCharacter,
    addPreparedCharacter,
} from "./storage/characterStore.svelte";
import { resolveEffectiveCharacterOrAlert } from "./storage/characterVersions.svelte";
import { AppendableBuffer, changeChatTo, downloadFile, getFileSrc, getThumbSrc } from "./globalApi.svelte";
import { parseMarkdownSafe } from "./parser/parser.svelte";
import { escapeHtml, sanitizeExportHtml } from "./parser/safeHtml";
import { translateHTML } from "./translator/translator";
import { freshTranslation, usesStoredTranslation } from "./translator/storedTranslation.svelte";
import { captureTransform } from "./parser/transformClient";
import {
    activeChatList,
    chatOwnerToken,
    chatWindow,
    ensureFullChatLoaded,
    isActiveChat,
    createChat,
    ensureChat,
    findChat,
    pinChat,
    validateChatInput,
    type ChatRef,
} from "./storage/chatStore.svelte";
import { importedChatBinding } from "./storage/chatBinding.svelte";
import { importedChatTranslation } from "./translator/chatTranslation.svelte";
import { importedChatTogglePreset } from "./toggles/chatToggles.svelte";
import { readChatsDetached } from "./storage/chatEdits";
import {
    beginMutationScope,
    captureCharacterTrash,
    deleteCharacterForever,
    restoreCharacter,
    trashCharacter,
    type CharacterTrashCapture,
} from "./storage/resourceSync.svelte";
import {
    type ChatMemoryRestore,
    restoreChatMemory,
    waitForChatMemoryTransfer,
    withoutMessageMemoryReceipts,
} from "./process/chatMemoryInherit.svelte";
import { chatFileMemory, exportChatMemory, readStructuredMemoryFile } from "./process/structuredMemory.svelte";
import { importCharacter } from "./characterCards";
import { savePickedFiles } from "./storage/assetQueue";
import { PngChunk } from "./pngChunk";

/**
 * Characters in the tab: creation (`createNewCharacter` and the add dialog
 * `addCharacter`), selection (`changeChar`), deletion (`removeChar`, `restoreChar`), a character's chats as files
 * (`importChat` and its v2 importer `importChatEnvelope`, `exportChat`, `exportAllChats`), its images
 * (`selectCharImg`, `changeCharImage`), and its emotion images (`addCharEmotion`, `rmCharEmotion`).
 *
 * An importer or a creator adds a character only through `addCharacter` of `src/ts/storage/characterStore.svelte.ts`
 * (imported here as `addCharacterRecord`); this module's own `addCharacter` is the add dialog. An action that awaits a
 * dialog or a save captures the character's id first and finds its record again afterwards, since it can be deleted
 * meanwhile.
 */

export function createNewCharacter() {
    return addCharacterRecord(createBlankChar());
}

export async function getCharImage(loc: string, type: "plain" | "css" | "contain" | "lgcss", thumb?: 256 | 512) {
    // Return placeholder when hideAllImages is enabled
    if (settings.ui.hideAllImages) {
        if (type === "plain") {
            return "/none.webp";
        }
        return ""; // For CSS types, return empty to show default ? icon
    }

    if (!loc || loc === "") {
        if (type === "css") {
            return "";
        }
        return null;
    }
    const filesrc = await (thumb ? getThumbSrc(loc, thumb) : getFileSrc(loc));
    if (type === "plain") {
        return filesrc;
    } else if (type === "css") {
        return `background: url("${filesrc}");background-size: cover;`;
    } else if (type === "lgcss") {
        return `background: url("${filesrc}");background-size: cover;height: 10.66rem;`;
    } else {
        return `background: url("${filesrc}");background-size: contain;background-repeat: no-repeat;background-position: center;`;
    }
}

/** The character record with `chaId` (its writable wrapper), or `undefined`. */
function characterRecord(chaId: string) {
    return characterList().find((entry) => entry?.chaId === chaId);
}

export async function selectCharImg(chaId: string) {
    const target = characterRecord(chaId);
    if (!target) {
        return;
    }
    const isCharacter = target.type === "character";
    const selected = await selectSingleFile(["png", "webp", "gif", "jpg", "jpeg"]);
    if (!selected) {
        return;
    }
    let img = selected.data;
    const pngExif: Record<string, string> = {};

    const type = getImageType(img);

    try {
        if (type === "PNG" && isCharacter) {
            const allowedChunk = [
                "parameters",
                "Comment",
                "Title",
                "Description",
                "Author",
                "Software",
                "Source",
                "Disclaimer",
                "Warning",
                "Copyright",
            ];
            // A picked card contributes its picture, never its card JSON or embedded assets.
            // Keep every other byte, including unrecognized text and its original CRC.
            const kept: Uint8Array[] = [];
            let from = 0;
            const gen = PngChunk.readGenerator(img, {
                ranges: "chunk",
                decodeValue: (key) => allowedChunk.includes(key),
            });
            for await (const chunk of gen) {
                if (!chunk || chunk instanceof AppendableBuffer) continue;
                if (chunk.key === "chara" || chunk.key === "ccv3" || chunk.key.startsWith("chara-ext-asset_")) {
                    kept.push(img.subarray(from, chunk.start));
                    from = chunk.end;
                } else if (allowedChunk.includes(chunk.key) && chunk.value.length <= 20_000) {
                    pngExif[chunk.key] = chunk.value;
                }
            }
            if (from) img = Buffer.concat([...kept, img.subarray(from)]);
        }
    } catch (error) {
        console.error(error);
    }

    const imgp = await saveImage(img);
    const current = characterRecord(chaId);
    if (!current) {
        return;
    }
    if (current.type === "character" && Object.keys(pngExif).length > 0) {
        current.extentions ??= {};
        current.extentions.pngExif = { ...current.extentions.pngExif, ...pngExif };
    }
    dumpCharImage(chaId);
    current.image = imgp;
}

export function dumpCharImage(chaId: string) {
    const char = characterRecord(chaId) as character | undefined;
    if (!char || !char.image || char.image === "") {
        return;
    }
    // The asset list is immutable: an edit replaces it.
    char.ccAssets = [
        ...(char.ccAssets ?? []),
        {
            type: "icon",
            name: "iconx",
            uri: char.image,
            ext: "png",
        },
    ];
    char.image = "";
}

export function changeCharImage(chaId: string, changeIndex: number) {
    const char = characterRecord(chaId) as character | undefined;
    if (!char) {
        return;
    }
    const image = char.ccAssets[changeIndex].uri;
    char.ccAssets = char.ccAssets.filter((_, index) => index !== changeIndex);
    dumpCharImage(chaId);
    char.image = image;
}

export const addingEmotion = writable(false);

/**
 * Adds picked images as emotion images of `chaId`: the files are saved first (`savePickedFiles`), then every row is
 * appended in one write to the list as it then is, if the character still exists; a failed save alerts and adds none.
 */
export async function addCharEmotion(chaId: string) {
    addingEmotion.set(true);
    try {
        const selected = await selectMultipleFileHandles(["png", "webp", "gif"]);
        if (selected.length === 0) {
            return;
        }
        const keys = await savePickedFiles(selected);
        // Found again after the saves: the character can be deleted meanwhile.
        const dbChar = characterRecord(chaId);
        if (dbChar && dbChar.type !== "group") {
            // The list is immutable: appended to the latest one, replaced whole.
            dbChar.emotionImages = [
                ...(dbChar.emotionImages ?? []),
                ...selected.map((f, i): [string, string] => [f.name.replace(".png", "").replace(".webp", ""), keys[i]]),
            ];
        }
    } catch (error) {
        alertError(error);
    } finally {
        addingEmotion.set(false);
    }
}

export function rmCharEmotion(chaId: string, emotionId: number) {
    const dbChar = characterRecord(chaId);
    if (dbChar && dbChar.type !== "group") {
        dbChar.emotionImages = dbChar.emotionImages.filter((_, index) => index !== emotionId);
    }
}

export async function confirmExportChatMemos(question: string) {
    const { exportLeaveOut, exportInclude } = language.chatMemos;
    return (await alertSelect([exportLeaveOut, exportInclude], question)) === "1";
}

/** Match across inline formatting. Emit each mask in the text node where the name starts, keeping every tag. */
function maskInlineName(nodes: Text[], name: RegExp) {
    if (!nodes.length) return;
    const text = nodes.map((node) => node.data).join("");
    const matches = text.matchAll(name);
    let match = matches.next().value;
    let end = 0;
    let consumed = 0;
    for (const node of nodes) {
        if (!match && consumed === end) break;
        end += node.length;
        let masked = "";
        while (match && match.index < end) {
            masked += text.slice(consumed, match.index) + "×××";
            // A name may consume text from one or more following nodes.
            consumed = match.index + match[0].length;
            match = matches.next().value;
        }
        node.data = masked + text.slice(consumed, end);
        consumed = Math.max(consumed, end);
    }
}

const htmlTextBreaks = new Set(
    (
        "address article aside blockquote br caption dd details dialog div dl dt fieldset figcaption figure footer form " +
        "h1 h2 h3 h4 h5 h6 header hr img li main nav ol p pre section summary table td th tr ul"
    ).split(" "),
);

/** Match decoded display text after translation. Keep URLs and other non-display attributes intact. */
function maskHtmlPersona(html: string, name: RegExp) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const run: Text[] = [];
    // Walk iteratively. A null marker ends a block so adjacent paragraphs never form one name.
    const pending: (Node | null)[] = [null, template.content];
    while (pending.length) {
        const node = pending.pop();
        if (node instanceof Text) {
            run.push(node);
            continue;
        }
        if (!node || (node instanceof Element && htmlTextBreaks.has(node.localName))) {
            maskInlineName(run, name);
            run.length = 0;
            if (!node) continue;
            pending.push(null);
        }
        if (node instanceof Element) {
            for (const key of ["alt", "title"]) {
                const value = node.getAttribute(key);
                if (value) node.setAttribute(key, value.replace(name, "×××"));
            }
        }
        for (let child = node.lastChild; child; child = child.previousSibling) pending.push(child);
    }
    return template.innerHTML;
}

/** Stands for "no note" in an HTML file: RisuAI's import refuses a chat whose note is empty. */
const BLANK_HTML_NOTE = " ";

/**
 * The copy an HTML file carries for its import: the messages its page shows, with the ids and switches
 * that keep them working. The page shows nothing else of the chat, so nobody would know it was shared.
 */
function htmlImportCopy({ id, name, fmIndex, firstMessageDisabled, message }: Chat): Chat {
    return {
        id,
        name,
        note: BLANK_HTML_NOTE,
        localLore: [],
        fmIndex,
        firstMessageDisabled,
        message: message.map(({ role, data, saying, chatId, time, disabled, isComment }) => ({
            role,
            data,
            saying,
            chatId,
            time,
            disabled,
            isComment,
        })),
    };
}

/** Exports the named chat. A bare chat id uses the character selected before the dialogs. */
export async function exportChat(target: string | ChatRef) {
    try {
        const { chaId, chatId } =
            typeof target === "string" ? { chaId: selectedCharacter()?.chaId, chatId: target } : target;
        const owner = chaId === undefined ? undefined : chatOwnerToken(chaId);
        const mode = await alertSelect([
            "Export as JSON",
            "Export as TXT",
            "Export as HTML File",
            "Export as HTML Embed",
        ]);
        if (mode !== "0" && mode !== "1" && mode !== "2" && mode !== "3") return;
        const doTranslate =
            mode === "2" || mode === "3"
                ? (await alertSelect([language.translateContent, language.doNotTranslate])) === "0"
                : false;
        let anonymous = false;
        if (mode === "2" || mode === "3") {
            const choice = await alertSelect(
                [language.includePersonaName, language.hidePersonaName],
                mode === "2" ? language.hidePersonaNameFileNotice : undefined,
            );
            if (choice === "") return;
            anonymous = choice === "1";
        }
        if (chaId === undefined || chatOwnerToken(chaId) !== owner) {
            return;
        }
        const ref = { chaId, chatId };
        const release = pinChat(ref);
        let char: ReturnType<typeof characterRecord>;
        let chat: Chat | undefined;
        let memory: Awaited<ReturnType<typeof readStructuredMemoryFile>> | undefined;
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                await ensureFullChatLoaded(ref);
                if (chatOwnerToken(chaId) !== owner) return;
                // Read memory first so its records never get ahead of the transcript they cite.
                memory =
                    mode === "0" || mode === "2"
                        ? await readStructuredMemoryFile(ref, { rowsOnly: mode === "2" })
                        : undefined;
                if (chatOwnerToken(chaId) !== owner) return;
                char = characterRecord(chaId);
                const found = char ? findChat(ref) : undefined;
                if (!found) return;
                // A jump can replace the held transcript during the memory read, even with the pin held.
                const state = chatWindow(ref);
                if (state?.hasOlder || state?.hasNewer || (state?.omittedMeta.length ?? 0) > 0) continue;
                chat = JSON.parse(JSON.stringify(found)) as Chat;
                break;
            }
            if (!chat) {
                alertError(language.chatExportIncomplete);
                return;
            }
            // TXT and HTML name the character and print its greeting: both come from the card this
            // chat uses, and a chat whose version snapshot is gone is not exported under another
            // card. The JSON file holds the chat only, and its folders are the owner's own.
            if (mode !== "0") {
                const effective = await resolveEffectiveCharacterOrAlert(ref);
                if (!effective || chatOwnerToken(chaId) !== owner) {
                    return;
                }
                char = effective;
            }
        } finally {
            release();
        }
        if (chat.supaMemoryData && mode === "0") {
            chat.supaMemoryData = expandLegacyHypa(chat.supaMemoryData);
        }
        const fileMemory = mode === "0" && memory ? exportChatMemory(chat, memory) : undefined;
        // The exported chat's persona name and render context, read now: it need not be the selected
        // chat, and the selection can change during the awaits below.
        const userName = getUserName(ref);
        // Before its first save the chat has no server transform, but still owns the translation.
        const translation = doTranslate
            ? { chatRef: ref, owner, transform: captureTransform(-1, { chatRef: ref }) }
            : null;
        const date = new Date().toJSON();
        // Avoid masking parts of longer words while still matching names next to Korean particles.
        const hiddenName =
            anonymous && userName.trim() ? new RegExp(`(?<!\\w)${escapeRegExp(userName.trim())}(?!\\w)`, "giu") : null;
        const speaker = (message: Chat["message"][number]) => {
            if (anonymous && message.role === "user") return "×××";
            if (message.saying) return message.saying === chaId ? char.name : findCharacterbyId(message.saying).name;
            return message.role === "char" ? char.name : userName;
        };
        // "original" marks the person's own words, kept beside the translation that was sent for them.
        const shownLanguages = [settings.memoryTranslateMedia.translator || "en", "original"];
        const htmlChatParse = async (v: string, message?: Chat["message"][number]) => {
            // The chat shows the stored translation: it holds the person's corrections and is already paid for.
            const stored = translation && message && usesStoredTranslation() ? freshTranslation(message) : null;
            const reuse = stored !== null && shownLanguages.includes(stored.targetLanguage);
            v = parseMarkdownSafe(reuse ? stored.text : v);

            if (translation && !reuse) {
                v = await translateHTML(v, false, "", -1, false, translation);
            }

            return sanitizeExportHtml(hiddenName ? maskHtmlPersona(v, hiddenName) : v);
        };

        if (mode === "0") {
            const includeMemos =
                Object.keys(chat.memos ?? {}).length > 0 &&
                (await confirmExportChatMemos(language.chatMemos.exportQuestion));
            if (!includeMemos) {
                delete chat.memos;
            }
            let folders = [];
            if (chat.folderId) {
                folders = char.chatFolders?.filter((f) => f.id === chat.folderId);
            }
            const stringl = Buffer.from(
                JSON.stringify({
                    type: "risuChat",
                    ver: 2,
                    data: chat,
                    folders: folders,
                    ...(fileMemory?.entry ? { structuredMemory: [fileMemory.entry] } : {}),
                }),
                "utf-8",
            );

            await downloadFile(`${char.name}_${date}_chat`.replace(/[<>:"/\\|?*\.\,]/g, "") + ".json", stringl);
        } else if (mode === "2") {
            let chatContentHTML = "";

            let i = 0;
            for (const v of chat.message) {
                alertWait(`Translating... ${i++}/${chat.message.length}`);
                const name = speaker(v);
                chatContentHTML += `<div class="chat">
                    <h2>${escapeHtml(name)}</h2>
                    <div>${await htmlChatParse(v.data, v)}</div>
                </div>`;
            }

            // The import copy holds the transcript with the persona's name unmasked.
            const embeddedChat = anonymous
                ? ""
                : `<div class="idat" hidden>${escapeHtml(JSON.stringify(htmlImportCopy(chat)))}</div>`;
            const doc = `
                <!DOCTYPE html>
                <html>
                    <head>
                        <title>${escapeHtml(char.name)} Chat</title>
                        <style>
                            body{
                                font-family: Arial, sans-serif;
                                display: flex;
                                justify-content: center;
                            }
                            .container{
                                max-width: 800px;
                                padding: 1rem;
                                border-radius: 10px;
                                display: flex;
                                flex-direction: column;
                                gap: 1rem;
                            }
                            .chat{
                                background: #f0f0f0;
                                padding: 1rem;
                                border-radius: 10px;
                                display: flex;
                                flex-direction: column;
                            }
                            h2{
                                margin: 0;
                            }
                            .chat div{
                                margin-top: 0.5rem;
                                break-word: break-all;
                            }
                        </style>
                    </head>
                    <body>
                        <div class="container">
                            <div class="chat">
                                <h2>${escapeHtml(char.name)}</h2>
                                <div>${await htmlChatParse(greetingText(char, chat.fmIndex))}</div>
                            </div>
                            ${chatContentHTML}
                        </div>
                        ${embeddedChat}
                    </body>
            `;

            await downloadFile(
                `${char.name}_${date}_chat`.replace(/[<>:"/\\|?*\.\,]/g, "") + ".html",
                Buffer.from(doc, "utf-8"),
            );
        } else if (mode === "3") {
            //create a html table
            let chatContentHTML = "";

            let i = 0;
            for (const v of chat.message) {
                alertWait(`Translating... ${i++}/${chat.message.length}`);
                const name = speaker(v);
                chatContentHTML += `<tr>
                    <td>${escapeHtml(name)}</td>
                    <td>${await htmlChatParse(v.data, v)}</td>
                </tr>`;
            }

            const template = `
                <table>
                    <tr>
                        <th>Character</th>
                        <th>Message</th>
                    </tr>
                    <tr>
                        <td>${escapeHtml(char.name)}</td>
                        <td>${await htmlChatParse(greetingText(char, chat.fmIndex))}</td>
                    </tr>
                    ${chatContentHTML}
                </table>
                <p>Chat from Risuai</p>
            `;

            //copy to clipboard

            const item = new ClipboardItem({
                "text/html": new Blob([template], { type: "text/html" }),
                "text/plain": new Blob([template], { type: "text/plain" }),
            });
            await navigator.clipboard.write([item]);

            alertNormal(language.clipboardSuccess);
            return;
        } else {
            let stringl = chat.message.map((v) => `--${speaker(v)}\n${v.data}`).join("\n\n");

            if (char.type !== "group") {
                stringl = `--${char.name}\n${greetingText(char, chat.fmIndex)}\n\n` + stringl;
            }

            await downloadFile(
                `${char.name}_${date}_chat`.replace(/[<>:"/\\|?*\.\,]/g, "") + ".txt",
                Buffer.from(stringl, "utf-8"),
            );
        }
        // Only JSON can hold records, and one dialog at a time: both of these queue.
        if (mode === "0" && fileMemory?.failed) {
            alertError(language.structuredMemory.memoryFile.exportedWithoutRecords);
        } else if (mode === "2" && (memory?.outcome !== "ok" || memory.value.rows)) {
            alertNormal(`${language.successExport}\n\n${language.structuredMemory.memoryFile.htmlWithoutRecords}`);
        } else {
            alertNormal(language.successExport);
        }
    } catch (error) {
        alertError(error);
    }
}

function normalizeImportedChatMemos(chat: unknown) {
    if (!isPlainObject(chat) || !Object.hasOwn(chat, "memos")) return;
    const memos = normalizeLegacyChatMemos(chat.memos);
    if (memos === undefined) delete chat.memos;
    else chat.memos = memos;
}

/**
 * Adds imported chats at the top of `chaId`'s list, in their order (new chat and message ids where
 * needed), and answers the ids `createChat` gave them. Every format passes here: each chat keeps only the
 * bound ids that exist here and waits for the user's confirmation before its first send
 * (`importedChatBinding`), and keeps its translator and toggle presets only when they exist here
 * (`importedChatTranslation`, `importedChatTogglePreset`). Its memory preset and connection ids are kept only
 * when they exist here, and its character version pin only when `chaId` lists that snapshot. `records` holds
 * what the file held of each chat's memory, by the chat's place in `chats`; the restores run behind the
 * action. Every chat is validated before the first write, so a refused chat leaves the import unapplied.
 */
function addChats(chaId: string, chats: Chat[], records: (StructuredMemoryFileRecords | undefined)[] = []): string[] {
    chats.forEach(normalizeImportedChatMemos);
    chats.forEach(validateChatInput);
    const scope = beginMutationScope();
    const restores: ChatMemoryRestore[] = [];
    const created: string[] = [];
    const owner = findCharacter(chaId);
    const versions = owner?.type === "character" ? (owner.versions ?? []) : [];
    try {
        chats.forEach((chat, index) => {
            delete chat.pinned;
            importedChatBinding(chat);
            importedChatTranslation(chat);
            importedChatTogglePreset(chat);
            if (!settings.hypaV3Presets.items.some((preset) => preset.id === chat.memoryPresetId)) {
                delete chat.memoryPresetId;
            }
            if (!settings.modelProfiles.some((profile) => profile.id === chat.memoryProfileId)) {
                delete chat.memoryProfileId;
            }
            // A pin names a snapshot of the character the file came from; here it holds only when this
            // character lists that snapshot.
            if (!versions.some((version) => version?.id === chat.characterVersionId)) {
                delete chat.characterVersionId;
            }
            const { id, name } = createChat(chaId, chat, { index });
            created.push(id);
            if (records[index]) {
                restores.push({ chatId: id, name, records: records[index] });
            }
        });
    } finally {
        restoreChatMemory(chaId, restores, scope);
    }
    return created;
}

/**
 * A chat file's v2 envelope: one chat (`risuChat`) or a list (`risuAllChats`), the folders its chats name,
 * and its structured memory by the file's chat ids. It is the parsed file, unchecked.
 */
export type ChatFileEnvelope = {
    type: "risuChat" | "risuAllChats";
    ver: 2;
    data: Chat | Chat[];
    folders?: ChatFolder[];
    structuredMemory?: unknown;
};

/** How `importChatEnvelope` ended: the ids of the chats it created, or nothing written for a gone character. */
export type ChatFileEnvelopeImport = { outcome: "imported"; chatIds: string[] } | { outcome: "characterGone" };

/**
 * Imports a v2 chat file `envelope` into the character `chaId`, synchronously, changing the envelope in
 * place. Every chat is validated first (a refused one throws before any write); the character is then found
 * again (`characterGone`, writing nothing, when it is gone). A folder whose id the character has gets a new id
 * and its chats follow it; the folders are added to the character's, which a file without folders leaves
 * unwritten. Each chat's memory is found by the file's chat id, and then every chat gets a fresh id, also one
 * that is free here (`createChat` keeps a free id), before `addChats`.
 */
export function importChatEnvelope(chaId: string, envelope: ChatFileEnvelope): ChatFileEnvelopeImport {
    const folders = envelope.folders || [];
    const chats = Array.isArray(envelope.data) ? envelope.data : [envelope.data];
    chats.forEach(normalizeImportedChatMemos);
    chats.forEach(validateChatInput);
    const target = findCharacter(chaId);
    if (!target) {
        return { outcome: "characterGone" };
    }
    const folderIdMap: Record<string, string> = {};
    folders.forEach((folder) => {
        if (target.chatFolders?.some((f) => f.id === folder.id)) {
            const newId = uuidv4();
            folderIdMap[folder.id] = newId;
            folder.id = newId;
        } else {
            folderIdMap[folder.id] = folder.id;
        }
    });
    // A file without folders leaves the character untouched: a chat import changes no character field, and
    // writing the list back unchanged would still replace the character's record.
    if (folders.length > 0) {
        updateCharacter(chaId, { chatFolders: [...(target.chatFolders ?? []), ...folders] });
    }
    const fileMemory = chatFileMemory(envelope.structuredMemory);
    const records = chats.map((chat) => fileMemory.get(chat.id));
    chats.forEach((chat) => {
        if (chat.folderId && folderIdMap[chat.folderId]) {
            chat.folderId = folderIdMap[chat.folderId];
        }
        chat.id = v4();
    });
    return { outcome: "imported", chatIds: addChats(chaId, chats, records) };
}

/**
 * Imports chats from a file into the character selected when it starts: its id is captured before the file dialog
 * and resolved again afterwards (a deleted one stops with `importTargetGone`). Only the Tavern `.jsonl` import
 * switches to the new chat, and only while that character is still selected; the JSON and HTML imports leave the open
 * chat as it is, and a `.txt` file adds nothing and alerts nothing.
 */
export async function importChat() {
    // The character is the one selected when the import starts, captured by id before the file dialog.
    const chaId = selectedCharacter()?.chaId;
    if (!chaId) {
        return;
    }
    const dat = await selectSingleFile(["json", "jsonl", "txt", "html"]);
    if (!dat) {
        return;
    }
    try {
        const target = findCharacter(chaId);
        if (!target) {
            alertError(language.errors.importTargetGone);
            return;
        }
        if (dat.name.endsWith("jsonl")) {
            const lines = Buffer.from(dat.data).toString("utf-8").split("\n");
            let newChat: Chat = {
                message: [],
                note: "",
                name: "Imported Chat",
                localLore: [],
                fmIndex: -1,
                id: v4(),
            };

            let isFirst = true;
            for (const line of lines) {
                const presedLine = JSON.parse(line);
                if ((presedLine.name && presedLine.is_user, presedLine.mes)) {
                    if (!isFirst) {
                        newChat.message.push({
                            role: presedLine.is_user ? "user" : "char",
                            data: formatTavernChat(presedLine.mes, target.name),
                        });
                    }
                }

                isFirst = false;
            }

            if (newChat.message.length === 0) {
                alertError(language.errors.noData);
                return;
            }

            if ((target.chatFolders ?? []).filter((folder) => folder.id === newChat.folderId).length === 0) {
                newChat.folderId = null;
            }

            addChats(chaId, [newChat]);
            // Only while the importing character is still the one on screen.
            if (selectedCharacter()?.chaId === chaId) {
                changeChatTo(0);
            }
            alertNormal(language.successImport);
        } else if (dat.name.endsWith("json")) {
            const json = JSON.parse(Buffer.from(dat.data).toString("utf-8"));
            if ((json.type === "risuAllChats" || json.type === "risuChat") && json.ver === 2) {
                const imported = importChatEnvelope(chaId, json);
                if (imported.outcome === "characterGone") {
                    alertError(language.errors.importTargetGone);
                    return;
                }
                const restored = await Promise.all(
                    imported.chatIds.map((chatId) => waitForChatMemoryTransfer({ chaId, chatId })),
                );
                if (restored.every(({ ok }) => ok)) alertNormal(language.successImport);
                return;
            }
            if (json.type === "risuAllChats" && json.ver === 1) {
                const chats = json.data;
                if (Array.isArray(chats) && chats.length > 0) {
                    addChats(
                        chaId,
                        chats.map((v) => {
                            if (!v.id) {
                                v.id = uuidv4();
                            }
                            if (!v.localLore) {
                                v.localLore = [];
                            }
                            v.fmIndex ??= -1;
                            return v;
                        }),
                    );
                    alertNormal(language.successImport);
                    return;
                } else {
                    alertError(language.errors.noData);
                    return;
                }
            }
            if (json.type === "risuChat" && json.ver === 1) {
                const das: Chat = json.data;
                if (!(
                    checkNullish(das.message) ||
                    checkNullish(das.note) ||
                    checkNullish(das.name) ||
                    checkNullish(das.localLore)
                )) {
                    das.fmIndex ??= -1;
                    das.id = v4();
                    addChats(chaId, [das]);
                    alertNormal(language.successImport);
                    return;
                } else {
                    alertError(language.errors.noData);
                    return;
                }
            } else {
                alertError(language.errors.noData);
                return;
            }
        } else if (dat.name.endsWith("html")) {
            const doc = new DOMParser().parseFromString(Buffer.from(dat.data).toString("utf-8"), "text/html");
            const chat = doc.querySelector(".idat")?.textContent;
            if (!chat) {
                alertError(language.errors.noData);
                return;
            }
            const json = JSON.parse(chat);
            if (json.message && (json.note || json.note === "") && json.name && json.localLore) {
                if (json.note === BLANK_HTML_NOTE) json.note = "";
                addChats(chaId, [json]);
                alertNormal(language.successImport);
            } else {
                alertError(language.errors.noData);
            }
        }
    } catch (error) {
        alertError(error);
    }
}

export async function exportAllChats() {
    try {
        const char = selectedCharacter();
        if (!char) {
            return;
        }
        const date = new Date().toISOString().replace(/[:.]/g, "-");
        // The character, name, and folders as the export starts; the chats as saved, read from the server.
        const chaId = char.chaId;
        const name = char.name;
        const allFolders = JSON.parse(JSON.stringify(char.chatFolders ?? []));
        const records = (await readChatsDetached([chaId])).get(chaId) ?? [];
        const allChats = records.filter((record) => record.trashedAt == null).map((record) => record.data);
        // One chat at a time: one that cannot be read goes out with no records, and the others go on.
        const structuredMemory: StructuredMemoryFileEntry[] = [];
        let withoutRecords = 0;
        for (const chat of allChats) {
            if (chat.supaMemoryData) chat.supaMemoryData = expandLegacyHypa(chat.supaMemoryData);
            const memory = await readStructuredMemoryFile({ chaId, chatId: chat.id });
            const { entry, failed } = exportChatMemory(chat, memory);
            if (entry) {
                structuredMemory.push(entry);
            }
            withoutRecords += failed ? 1 : 0;
        }
        const includeMemos =
            allChats.some((chat) => Object.keys(chat.memos ?? {}).length > 0) &&
            (await confirmExportChatMemos(language.chatMemos.exportAllQuestion));
        const data = includeMemos ? allChats : allChats.map(({ memos, ...chat }) => chat);
        const stringl = Buffer.from(
            JSON.stringify({
                type: "risuAllChats",
                ver: 2,
                data,
                folders: allFolders,
                ...(structuredMemory.length > 0 ? { structuredMemory } : {}),
            }),
            "utf-8",
        );
        await downloadFile(`${name}_all_chats_${date}`.replace(/[<>:"/\\|?*.,]/g, "") + ".json", stringl);
        if (withoutRecords > 0) {
            alertError(language.structuredMemory.memoryFile.allExportedWithoutRecords(withoutRecords));
        } else {
            alertNormal(language.successExport);
        }
    } catch (error) {
        alertError(error);
    }
}

function formatTavernChat(chat: string, charName: string) {
    return chat
        .replace(/<([Uu]ser)>|\{\{([Uu]ser)\}\}/g, getUserName())
        .replace(/((\{\{)|<)([Cc]har)(=.+)?((\}\})|>)/g, charName);
}

export function createBlankChar(): character {
    return {
        name: "",
        firstMessage: "",
        desc: "",
        notes: "",
        chats: [
            {
                id: uuidv4(),
                message: [],
                note: "",
                name: "Chat 1",
                localLore: [],
            },
        ],
        chatFolders: [],
        chatPage: 0,
        emotionImages: [],
        bias: [],
        viewScreen: "none",
        globalLore: [],
        chaId: uuidv4(),
        type: "character",
        sdData: defaultSdDataFunc(),
        utilityBot: false,
        customscript: [],
        exampleMessage: "",
        creatorNotes: "",
        systemPrompt: "",
        postHistoryInstructions: "",
        alternateGreetings: [],
        tags: [],
        creator: "",
        characterVersion: "",
        personality: "",
        scenario: "",
        firstMsgIndex: -1,
        replaceGlobalNote: "",
        triggerscript: [
            {
                comment: "",
                type: "manual",
                conditions: [],
                effect: [
                    {
                        type: "v2Header",
                        code: "",
                        indent: 0,
                    },
                ],
            },
            {
                comment: "New Event",
                type: "manual",
                conditions: [],
                effect: [],
            },
        ],
        additionalText: "",
    };
}

export function toggleCharacterFavorite(chaId: string): boolean {
    const favorites = normalizeIdList(settings.ui.characterFavorites);
    const favorite = !favorites.includes(chaId);
    settings.ui.characterFavorites = favorite ? [...favorites, chaId] : favorites.filter((id) => id !== chaId);
    return favorite;
}

const duplicatingCharacters = new Set<string>();

/**
 * Snapshot all active conversations before admitting any part of the new character. The copy holds
 * the head without `versions` and the chats that follow it; chats pinned to a version snapshot are
 * left out, and a notice says how many (with none left, the copy gets the default first chat).
 */
export async function duplicateCharacter(chaId: string): Promise<string | null> {
    if (duplicatingCharacters.has(chaId)) return null;
    const source = characterSnapshot(chaId);
    if (!source || source.trashTime || isArchivedGroup(source)) return null;
    duplicatingCharacters.add(chaId);
    const refs = activeChatList(chaId).map((entry) => ({ chaId, chatId: entry.id }));
    const releases = refs.map((ref) => pinChat(ref));
    try {
        // Snapshot each chat the instant its full load settles so a later loadChatWindow on another view cannot shrink it.
        const snapshots = await Promise.all(
            refs.map(async (ref) => {
                const loaded = await ensureFullChatLoaded(ref);
                const state = chatWindow(ref);
                if (!loaded || state?.hasOlder || state?.hasNewer || (state?.omittedMeta.length ?? 0) > 0) {
                    return null;
                }
                return plainClone(loaded) as Chat;
            }),
        );
        const owner = findCharacter(chaId);
        if (
            !owner ||
            owner.trashTime ||
            isArchivedGroup(owner) ||
            snapshots.some((chat) => !chat) ||
            refs.some((ref) => !isActiveChat(ref))
        ) {
            alertError(language.characterCatalog.duplicateFailed);
            return null;
        }
        const cloned = plainClone(source);
        cloned.chaId = uuidv4();
        // The snapshots stay the source's: the copy starts without versions, and a chat pinned to one
        // has no card to run on in the copy, so it is left out.
        if ("versions" in cloned) delete cloned.versions;
        const unpinned = snapshots.filter((chat) => !chat!.characterVersionId);
        const leftOut = snapshots.length - unpinned.length;
        const copiedChats = unpinned.map((chat) => {
            const copyChat = chat!;
            copyChat.id = uuidv4();
            delete copyChat.pinned;
            delete copyChat.folderId;
            delete copyChat.isStreaming;
            delete copyChat.activeStreamingDisplayOptimizationMode;
            const messageIdMap = new Map<string, string>();
            copyChat.message = copyChat.message.map((message) => {
                // Checkpoints, revision counters and memory receipts belong to the source chat.
                const copy = withoutMessageMemoryReceipts(withoutCandidateCheckpoints(message));
                delete copy.candidatesRevision;
                if (copy.saying === chaId) copy.saying = cloned.chaId;
                const oldId = copy.chatId;
                const nextId = uuidv4();
                copy.chatId = nextId;
                if (typeof oldId === "string" && oldId !== "") {
                    messageIdMap.set(oldId, nextId);
                }
                return copy;
            });
            const remapId = (id: string) => messageIdMap.get(id) ?? id;
            if (Array.isArray(copyChat.bookmarks)) {
                copyChat.bookmarks = [...new Set(copyChat.bookmarks.map(remapId))];
            }
            if (isPlainObject(copyChat.bookmarkNames)) {
                const nextNames: Record<string, string> = {};
                for (const [id, label] of Object.entries(copyChat.bookmarkNames)) {
                    if (typeof label === "string") nextNames[remapId(id)] = label;
                }
                copyChat.bookmarkNames = nextNames;
            }
            if (isPlainObject(copyChat.memos)) {
                for (const memo of Object.values(copyChat.memos)) {
                    if (isPlainObject(memo) && Array.isArray(memo.messageIds)) {
                        memo.messageIds = [...new Set(memo.messageIds.map(remapId))];
                    }
                }
            }
            if (isPlainObject(copyChat.oocSegment) && typeof copyChat.oocSegment.anchorMessageId === "string") {
                copyChat.oocSegment.anchorMessageId = remapId(copyChat.oocSegment.anchorMessageId);
            }
            if (isPlainObject(copyChat.oocLog)) {
                for (const exchange of Object.values(copyChat.oocLog)) {
                    if (isPlainObject(exchange) && typeof exchange.anchorMessageId === "string") {
                        exchange.anchorMessageId = remapId(exchange.anchorMessageId);
                    }
                }
            }
            if (typeof copyChat.lastMemory === "string" && copyChat.lastMemory !== "") {
                copyChat.lastMemory = remapId(copyChat.lastMemory);
            }
            if (typeof copyChat.supaMemoryData === "string" && copyChat.supaMemoryData.length > 4) {
                const newline = copyChat.supaMemoryData.indexOf("\n");
                if (newline !== -1) {
                    const head = copyChat.supaMemoryData.slice(0, newline);
                    const body = copyChat.supaMemoryData.slice(newline + 1);
                    if (head.startsWith("hypa:")) {
                        try {
                            const parsed = JSON.parse(body.trim()) as unknown;
                            if (Array.isArray(parsed)) {
                                const remapped = parsed.map((entry) =>
                                    isPlainObject(entry) && typeof entry.id === "string"
                                        ? { ...entry, id: remapId(entry.id) }
                                        : entry,
                                );
                                copyChat.supaMemoryData = `${head}\n${JSON.stringify(remapped)}`;
                            }
                        } catch {
                            // Leave malformed legacy hypa JSON untouched.
                        }
                    } else {
                        copyChat.supaMemoryData = `${remapId(head)}\n${body}`;
                    }
                }
            }
            if (isPlainObject(copyChat.hypaV2Data) && Array.isArray(copyChat.hypaV2Data.mainChunks)) {
                for (const chunk of copyChat.hypaV2Data.mainChunks) {
                    if (Array.isArray(chunk.chatMemos)) {
                        chunk.chatMemos = chunk.chatMemos.map(remapId);
                    }
                    if (typeof chunk.lastChatMemo === "string" && chunk.lastChatMemo !== "") {
                        chunk.lastChatMemo = remapId(chunk.lastChatMemo);
                    }
                }
            }
            if (isSealedHypaV3Data(copyChat.hypaV3Data)) {
                delete copyChat.hypaV3Data;
            } else if (isPlainObject(copyChat.hypaV3Data) && Array.isArray(copyChat.hypaV3Data.summaries)) {
                for (const summary of copyChat.hypaV3Data.summaries) {
                    if (Array.isArray(summary.chatMemos)) {
                        summary.chatMemos = summary.chatMemos.map((memo) => (memo === null ? null : remapId(memo)));
                    }
                }
            }
            return copyChat;
        });
        cloned.name = `${source.name || "Unnamed"} Copy`;
        delete cloned.trashTime;
        delete cloned.lastInteraction;
        if ("creation_date" in cloned) delete cloned.creation_date;
        const created = addPreparedCharacter(prepareNewCharacter({ ...cloned, chats: copiedChats, chatPage: 0 }));
        if (leftOut > 0) {
            alertNormal(language.characterVersions.duplicateLeftOut(leftOut));
        }
        return created;
    } catch {
        alertError(language.characterCatalog.duplicateFailed);
        return null;
    } finally {
        for (const release of releases) release();
        duplicatingCharacters.delete(chaId);
    }
}

export async function restoreChar(chaId: string) {
    await restoreCharacter(chaId);
}

/** The delete identity is captured before either dialog and never refreshed by the confirmation. */
export async function removeChar(
    identifier: string | number,
    name: string,
    type: "normal" | "permanent" | "permanentForce" = "normal",
) {
    const chaId = typeof identifier === "string" ? identifier : characterList()[identifier]?.chaId;
    if (chaId === undefined || !findCharacter(chaId)) return;
    const permanent = type !== "normal";
    let captured: CharacterTrashCapture | undefined;
    if (permanent) {
        try {
            captured = await captureCharacterTrash(chaId);
        } catch (error) {
            alertError(error instanceof Error ? error.message : language.characterTrash.notSent);
            return;
        }
    }
    if (type !== "permanentForce") {
        if (!(await alertConfirm(language.removeConfirm + name))) return;
        if (!(await alertConfirm(language.removeConfirm2 + name))) return;
    }
    const changed = captured ? await deleteCharacterForever(captured) : await trashCharacter(chaId);
    if (changed) {
        if (permanent) {
            settings.ui.characterFavorites = normalizeIdList(settings.ui.characterFavorites).filter(
                (id) => id !== chaId,
            );
        }
        if (selection.characterId === chaId) selectCharacter(null);
    }
}

/**
 * Opens the card file picker (`importCharacter`) and selects the last character it imported; nothing is selected when
 * it imported none. The add dialog's import choice and the home screen's import card both run it.
 */
export async function importCharacterAndSelect() {
    const created = await importCharacter();
    if (created) {
        changeChar(created);
    }
}

/** Opens Realm or selects the character created from scratch or imported from a card. */
export async function addCharacter(
    arg: {
        reseter?: () => any;
    } = {},
) {
    const reseter = arg.reseter ?? (() => {});
    const r = await alertAddCharacter();
    if (r === "importFromRealm") {
        selectCharacter(null);
        OpenRealmStore.set(true);
        return;
    }
    reseter();
    // The character this call created or imported is selected (not whichever is last in the list).
    switch (r) {
        case "createfromScratch":
            changeChar(createNewCharacter());
            return;
        case "importCharacter":
            await importCharacterAndSelect();
            return;
        default:
            return;
    }
}

/**
 * Selects `chaId`, first making sure it has a chat (`ensureChat`). An archived group or a trashed
 * character cannot be opened: the call does nothing. An unknown id selects home.
 */
export async function changeChar(
    chaId: string,
    arg: {
        reseter?: () => any;
    } = {},
) {
    const character = characterRecord(chaId);
    if (isArchivedGroup(character) || isValidCharacterTrashTime(character?.trashTime)) return;
    arg.reseter?.();
    // A selection only makes sure the character has a chat and shows it. Last-chatted time comes
    // from the chats; defaults come from creation and the server.
    if (character) {
        ensureChat(chaId);
    }
    selectCharacter(chaId);
}
