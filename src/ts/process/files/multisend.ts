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
import type { AttachmentWait } from "../inputTranslation.svelte";

/**
 * Converts picked or supplied files into inlay ids, retrieved text, or PO translation sends.
 * Media storage goes through `src/ts/process/files/inlays.ts`; text, PDF, and XML retrieval uses
 * `HypaProcesser`. PO entries send sequentially to one captured chat, stopping without a download
 * when a send fails or its chat is unavailable, busy, unbound, or has orphaned lore overrides, or while a
 * plugin is withheld here (`localSendRefusal`, alerted before the entry's message). Failed uploads
 * and retrievals are alerted and skipped so later files can still be processed.
 */

async function sendPofile(file: string, ref: ChatRef | null, owner: string | undefined) {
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
    const newline = file.match(/\r?\n/)?.[0] ?? "\n";
    const lines = file.split("\n");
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

async function readPDFTexts(data: Uint8Array) {
    const pdfjsLib = await import("pdfjs-dist");
    const pdfjsWorker = await import("pdfjs-dist/build/pdf.worker?worker&url");
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker.default;
    const task = pdfjsLib.getDocument({ data });
    try {
        const pdf = await task.promise;
        const texts: string[] = [];
        for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            for (const item of content.items) {
                if ("str" in item && item.str) texts.push(item.str);
            }
        }
        return texts;
    } finally {
        try {
            await task.destroy();
        } catch {
            // Worker cleanup must preserve the extracted text or the original conversion failure.
        }
    }
}

function readXMLTexts(file: string) {
    const xmlDoc = new DOMParser().parseFromString(file, "text/xml");
    const texts: string[] = [];
    for (const node of xmlDoc.getElementsByTagName("*")) {
        const text = node.textContent;
        if (text) texts.push(text);
    }
    return texts;
}

// With a query, each nonempty TXT line costs a vector lookup and potentially a document embedding.
// One file at the line limit fills four 50-text batches.
const TXT_KIB = 128;
const TXT_LINES = 200;

async function fileExcerpt(texts: string[], query: string) {
    // Without a search term, keep the file's order and avoid submitting an empty embedding input.
    let matches = texts;
    if (query.trim() && texts.length) {
        const hypa = new HypaProcesser();
        await hypa.addText(texts);
        matches = await hypa.similaritySearch(query);
    }
    const message = matches
        .slice(0, 7)
        .map((text) => "\n" + text)
        .join("");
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
 * as a `{{file::name::data}}` tag, and a `po` file runs its translation sends and download (`void`).
 * Any other extension (also of a file that the picker filters out), a failed read, text conversion or inlay write
 * shows an error that names the file and skips it. TXT files share byte and line limits per selection. Files that do
 * not fit are skipped whole with a notice. A string `query` opens the picker and ranks retrieved text when nonblank.
 * `wait` hears how many files are meant for the composer as soon as they are known, and of each that will not reach it.
 * The picker offers only media extensions stored by `postInlayAsset`, plus `po`
 * and `txt`. The picker's own list offers no `pdf` or `xml`, and the screen's other
 * caller passes only pasted images, so those arrive only when the picker accepts every extension
 * (`selectFileByDom` in `src/ts/util.ts`: `allowAllExtentionFiles` on, or iOS).
 */
export async function postChatFile(
    query:
        | string
        | File
        | {
              name: string;
              data: Uint8Array;
          },
    ref: ChatRef | null = currentChatRef(),
    wait?: AttachmentWait,
): Promise<postFileResult[]> {
    const owner = ref ? chatOwnerToken(ref.chaId) : undefined;
    const release = ref ? pinChat(ref) : undefined;
    // Android devices and computers take the list of types as a hint and hand over other files too.
    const refused: string[] = [];
    // The first failure shows at once, the others together once the pick is done: two dialogs at most. The composer
    // hears of each when the person does, so that no message goes out without a file that nothing has named yet.
    let told = false;
    const later: string[] = [];
    let laterAwaited = 0;
    function showFailure(text: string, awaited = 1) {
        if (wait?.signal.aborted) return;
        if (told) {
            later.push(text);
            laterAwaited += awaited;
            return;
        }
        told = true;
        wait?.fail(awaited);
        alertError(text);
    }
    try {
        const files =
            typeof query === "string"
                ? await selectMultipleFileHandles(
                      [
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
                      ],
                      (file) => refused.push(file.name),
                  )
                : [query];

        if (!files) {
            return null;
        }
        const extensionOf = (file: { name: string }) => file.name.split(".").at(-1)?.toLowerCase();
        const awaited = files.filter((file) => extensionOf(file) !== "po").length;
        if (awaited || refused.length) wait?.expect(awaited);
        if (refused.length) {
            told = true;
            alertError(
                refused.map((name) => language.attachmentFailed(name, language.attachmentUnsupported)).join("\n"),
            );
        }

        const xquery = typeof query === "string" ? query : "";
        const results: postFileResult[] = [];
        let bytesLeft = TXT_KIB * 1024;
        let linesLeft = TXT_LINES;
        function warnTextLimit() {
            showFailure(language.textAttachmentLimit(TXT_KIB, TXT_LINES));
        }
        function reportFailure(file: string, error: unknown, awaited = 1) {
            const tooLarge = error instanceof AssetWriteError && error.status === 413;
            const message = error instanceof Error ? error.message : String(error);
            showFailure(language.attachmentFailed(file, tooLarge ? language.attachmentTooLarge : message), awaited);
        }

        for (const picked of files) {
            const extension = extensionOf(picked);
            if (wait?.signal.aborted && extension !== "po") continue;
            if (extension === "txt" && ("data" in picked ? picked.data.byteLength : picked.size) > bytesLeft) {
                warnTextLimit();
                continue;
            }
            let data: Uint8Array;
            try {
                data = "data" in picked ? picked.data : new Uint8Array(await picked.arrayBuffer());
            } catch (error) {
                // The composer does not wait for a PO file.
                reportFailure(picked.name, error, extension === "po" ? 0 : 1);
                continue;
            }
            const file = { name: picked.name, data };

            switch (extension) {
                case "po": {
                    await sendPofile(BufferToText(data), ref, owner);
                    results.push({ type: "void" });
                    break;
                }
                case "pdf":
                case "xml":
                case "txt": {
                    try {
                        let texts: string[];
                        if (extension === "pdf") {
                            texts = await readPDFTexts(data);
                        } else if (extension === "xml") {
                            texts = readXMLTexts(BufferToText(data));
                        } else {
                            // Charge the read even if this file later exceeds the remaining line count.
                            bytesLeft -= data.byteLength;
                            texts = BufferToText(data).split(/\r?\n/).filter(Boolean);
                            if (texts.length > linesLeft) {
                                warnTextLimit();
                                continue;
                            }
                            linesLeft -= texts.length;
                        }
                        results.push({ type: "text", data: await fileExcerpt(texts, xquery), name: file.name });
                    } catch (error) {
                        reportFailure(file.name, error);
                    }
                    break;
                }

                default: {
                    let postData: string | null;
                    try {
                        postData = await postInlayAsset(file, wait?.signal);
                    } catch (error) {
                        reportFailure(file.name, error);
                        continue;
                    }
                    if (!postData) {
                        reportFailure(file.name, language.attachmentUnsupported);
                        continue;
                    }
                    results.push({
                        data: postData,
                        type: "asset",
                    });
                    break;
                }
            }
        }

        return results;
    } finally {
        release?.();
        if (later.length && !wait?.signal.aborted) {
            wait?.fail(laterAwaited);
            alertError([...new Set(later)].join("\n"));
        }
    }
}
