import {
    appendMessage,
    chatOwnerToken,
    chatWindow,
    currentChatRef,
    ensureChatWindowLoaded,
    findChat,
    loadChatWindow,
    pinChat,
    type ChatRef,
} from "../../storage/chatStore.svelte";
import { sendChat } from "../index.svelte";
import { isChatBusy } from "../chatStatus.svelte";
import { loadOverrideOwner, overrideOwnerUnloaded, refuseOrphanedOverrides } from "../loreOverrides";
import { checkServerJobBinding } from "../serverCommands";
import { downloadFile } from "src/ts/globalApi.svelte";
import { HypaProcesser } from "../memory/hypamemory";
import { BufferToText, selectMultipleFileHandles } from "src/ts/util";
import { postInlayAsset } from "./inlays";
import { alertError } from "src/ts/alert";
import { language } from "src/lang";
import { AssetWriteError } from "../../storage/assetClient";
import { localSendRefusal } from "../../plugins/devicePlugins";

/**
 * Converts picked or supplied files into inlay ids, retrieved text, or PO translation sends.
 * Media storage goes through `src/ts/process/files/inlays.ts`; text, PDF, and XML retrieval uses
 * `HypaProcesser`. PO entries send sequentially to one captured chat, stopping without a download
 * when a send fails or its chat is unavailable, busy, unbound, or has orphaned lore overrides, or while a
 * plugin is withheld here (`localSendRefusal`, alerted before the entry's message). Failed media
 * uploads are alerted and skipped so later files can still be processed.
 */

type sendFileArg = {
    file: string;
    query: string;
};

async function sendPofile(arg: sendFileArg, ref: ChatRef | null, owner: string | undefined) {
    let result = "";
    let msgId = "";
    let note = "";
    let speaker = "";
    let parseMode = 0;
    // Every file and entry shares the batch's destination, even after navigation or another file's send.
    if (
        !ref ||
        chatOwnerToken(ref.chaId) !== owner ||
        !(await ensureChatWindowLoaded(ref)) ||
        chatOwnerToken(ref.chaId) !== owner
    ) {
        return;
    }
    // PO entries append at the true end and read the reply there; older history is not needed.
    if (chatWindow(ref)?.hasNewer && (!(await loadChatWindow(ref)) || chatOwnerToken(ref.chaId) !== owner)) {
        return;
    }
    const newline = arg.file.match(/\r?\n/)?.[0] ?? "\n";
    const lines = arg.file.split("\n");
    const notePrefix = "#. Note =";
    // EOF also finishes an entry, even if the file has no final blank line.
    for (let i = 0; i <= lines.length; i++) {
        const line = lines[i]?.replace(/\r$/, "") ?? "";
        if (line === "") {
            if (msgId === "") {
                if (i < lines.length) result += newline;
                continue;
            }
            let text = msgId;
            if (speaker !== "") {
                text = `Speaker: ${speaker}\n${text}`;
            }
            if (note !== "") {
                text = `Note: ${note}\n${text}`;
            }
            // The override check reads a pinned chat's version snapshot from the cache. Loaded before
            // the checks, which cover whatever this await let change.
            if (overrideOwnerUnloaded(ref)) await loadOverrideOwner(ref);
            if (
                chatOwnerToken(ref.chaId) !== owner ||
                !findChat(ref) ||
                isChatBusy(ref) ||
                refuseOrphanedOverrides(ref) ||
                !checkServerJobBinding(ref)
            ) {
                return;
            }
            const pluginRefusal = localSendRefusal();
            if (pluginRefusal) {
                alertError(pluginRefusal);
                return;
            }
            appendMessage(ref, { role: "user", data: text });
            if (!(await sendChat(-1, { target: ref })) || chatOwnerToken(ref.chaId) !== owner) {
                return;
            }
            const res = findChat(ref)?.message.at(-1);
            if (!res) {
                return;
            }
            const msgStr = res.data
                .split("\n")
                .filter((a) => {
                    return a !== "";
                })
                .map((str) => {
                    return `"${str.replaceAll('"', '\\"')}"`;
                })
                .join(newline);
            result += `msgstr ""${newline}${msgStr}${newline}${newline}`;
            note = "";
            speaker = "";
            msgId = "";
            continue;
        }
        if (line.startsWith(notePrefix)) {
            note = line.slice(notePrefix.length).trim();
            continue;
        }
        if (line.startsWith("#. Speaker =")) {
            speaker = line.replace("#. Speaker =", "").trim();
            continue;
        }
        if (line.startsWith("msgid")) {
            parseMode = 0;
            msgId = line
                .replace("msgid ", "")
                .trim()
                .replaceAll('\\"', "♠#")
                .replaceAll('"', "")
                .replaceAll("♠#", '\\"');
            if (msgId === "") {
                parseMode = 1;
            }
            result += line + newline;
            continue;
        }
        if (parseMode === 1 && line.startsWith('"') && line.endsWith('"')) {
            msgId += line.substring(1, line.length - 1).replaceAll('\\"', '"');
            result += line + newline;
            continue;
        }
        if (line.startsWith("msgstr")) {
            if (msgId === "") {
                result += line + newline;
                parseMode = 0;
            } else {
                parseMode = 2;
            }
            continue;
        }
        if (parseMode === 2 && line.startsWith('"') && line.endsWith('"')) {
            continue;
        }
        result += line + newline;
    }
    await downloadFile("translated.po", result);
}

async function sendPDFFile(arg: sendFileArg) {
    const pdfjsLib = await import("pdfjs-dist");
    const pdfjsWorker = await import("pdfjs-dist/build/pdf.worker?worker&url");
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker.default;
    const pdf = await pdfjsLib.getDocument({ data: arg.file }).promise;
    const texts: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        const items = content.items as { str: string }[];
        for (const item of items) {
            texts.push(item.str);
        }
    }
    const hypa = new HypaProcesser();
    await hypa.addText(texts);
    const result = await hypa.similaritySearch(arg.query);
    let message = "";
    for (let i = 0; i < result.length; i++) {
        message += "\n" + result[i];
        if (i > 5) {
            break;
        }
    }
    return Buffer.from(`<File>\n${message}\n</File>\n`).toString("base64");
}

// Reading is bounded in bytes, but each nonempty line also costs a vector lookup and potentially
// a document embedding. One file at the line limit fills four 50-text batches.
const TXT_KIB = 128;
const TXT_LINES = 200;

async function sendTxtFile(lines: string[], query: string) {
    if (!lines.length) return Buffer.from("<File>\n\n</File>\n").toString("base64");
    const hypa = new HypaProcesser();
    await hypa.addText(lines);
    const result = await hypa.similaritySearch(query);
    let message = "";
    for (let i = 0; i < result.length; i++) {
        message += "\n" + result[i];
        if (i > 5) {
            break;
        }
    }
    return Buffer.from(`<File>\n${message}\n</File>\n`).toString("base64");
}

async function sendXMLFile(arg: sendFileArg) {
    const hypa = new HypaProcesser();
    let nodeTexts: string[] = [];
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(arg.file, "text/xml");
    const nodes = xmlDoc.getElementsByTagName("*");
    for (const node of nodes) {
        nodeTexts.push(node.textContent);
    }
    await hypa.addText(nodeTexts);
    const result = await hypa.similaritySearch(arg.query);
    let message = "";
    for (let i = 0; i < result.length; i++) {
        message += "\n" + result[i];
        if (i > 5) {
            break;
        }
    }
    return Buffer.from(`<File>\n${message}\n</File>\n`).toString("base64");
}

type postFileResult = postFileResultAsset | postFileResultVoid | postFileResultText;

type postFileResultAsset = {
    data: string;
    type: "asset";
};

type postFileResultVoid = {
    type: "void";
};

type postFileResultText = {
    data: string;
    type: "text";
    name: string;
};
/**
 * Turns files into composer attachments, by extension: images, audio, and video become inlays
 * (`postInlayAsset`; its id as `asset`), `txt`, `pdf`, and `xml` become `text` for the caller to append
 * as a `{{file::name::data}}` tag, and a `po` file runs its translation sends and download (`void`);
 * any other extension adds nothing. Failed reads and inlay writes show an error and skip that file, continuing
 * with the remaining files. TXT files share byte and line limits per selection. Files that do not
 * fit are skipped whole with a notice. A string `query` opens the file picker and ranks retrieved text.
 * The picker offers only media extensions stored by `postInlayAsset`, plus `po`
 * and `txt`. The picker's own list offers no `pdf` or `xml`, and the screen's other
 * caller passes only pasted images, so those arrive only when the picker accepts every extension
 * (`selectFileByDom` in `src/ts/util.ts`: `allowAllExtentionFiles` on, or iOS).
 */
export async function postChatFile(
    query:
        | string
        | {
              name: string;
              data: Uint8Array;
          },
    ref: ChatRef | null = currentChatRef(),
): Promise<postFileResult[]> {
    const owner = ref ? chatOwnerToken(ref.chaId) : undefined;
    const release = ref ? pinChat(ref) : undefined;
    try {
        const files =
            typeof query === "string"
                ? await selectMultipleFileHandles([
                      //image format
                      "jpg",
                      "jpeg",
                      "png",
                      "webp",
                      "gif",
                      "avif",

                      //audio format
                      "wav",
                      "mp3",
                      "ogg",
                      "flac",

                      //video format
                      "mp4",
                      "webm",

                      //other format
                      "po",
                      // 'pdf',
                      "txt",
                  ])
                : [query];

        if (!files) {
            return null;
        }

        const xquery = typeof query === "string" ? query : "";
        const results: postFileResult[] = [];
        let bytesLeft = TXT_KIB * 1024;
        let linesLeft = TXT_LINES;
        let warned = false;
        function warnTextLimit() {
            if (!warned) alertError(language.textAttachmentLimit(TXT_KIB, TXT_LINES));
            warned = true;
        }

        for (const picked of files) {
            const extension = picked.name.split(".").at(-1)?.toLowerCase();
            if (extension === "txt" && ("data" in picked ? picked.data.byteLength : picked.size) > bytesLeft) {
                warnTextLimit();
                continue;
            }
            let data: Uint8Array;
            try {
                data = "data" in picked ? picked.data : new Uint8Array(await picked.arrayBuffer());
            } catch (error) {
                alertError(error instanceof Error ? error : String(error));
                continue;
            }
            const file = { name: picked.name, data };

            switch (extension) {
                case "po": {
                    await sendPofile(
                        {
                            file: BufferToText(file.data),
                            query: xquery,
                        },
                        ref,
                        owner,
                    );
                    results.push({
                        type: "void",
                    });
                    break;
                }
                case "pdf": {
                    results.push({
                        type: "text",
                        data: await sendPDFFile({
                            file: BufferToText(file.data),
                            query: xquery,
                        }),
                        name: file.name,
                    });
                    break;
                }
                case "xml": {
                    results.push({
                        type: "text",
                        data: await sendXMLFile({
                            file: BufferToText(file.data),
                            query: xquery,
                        }),
                        name: file.name,
                    });
                    break;
                }

                //image format
                case "jpg":
                case "jpeg":
                case "png":
                case "webp":
                case "gif":
                case "avif":

                //audio format
                case "wav":
                case "mp3":
                case "ogg":
                case "flac":

                //video format
                case "mp4":
                case "webm": {
                    let postData: string | null;
                    try {
                        postData = await postInlayAsset(file);
                    } catch (error) {
                        alertError(
                            error instanceof AssetWriteError && error.status === 413
                                ? language.attachmentTooLarge
                                : error,
                        );
                        continue;
                    }
                    if (!postData) {
                        continue;
                    }
                    results.push({
                        data: postData,
                        type: "asset",
                    });
                    break;
                }
                case "txt": {
                    // Charge the read even if this file later exceeds the remaining line count.
                    bytesLeft -= file.data.byteLength;
                    const lines = BufferToText(file.data).split(/\r?\n/).filter(Boolean);
                    if (lines.length > linesLeft) {
                        warnTextLimit();
                        continue;
                    }
                    linesLeft -= lines.length;
                    results.push({
                        type: "text",
                        data: await sendTxtFile(lines, xquery),
                        name: file.name,
                    });
                    break;
                }
            }
        }

        return results;
    } finally {
        release?.();
    }
}
