import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { installFlatDatabase, installFlatDatabaseWithChats } from "../../../storage/tests/installFlatDatabase";
import { FakeResourceServer } from "../../../storage/tests/fakeResourceServer";
import { StoreBackedServer } from "../../../storage/tests/storeBackedServer";
import type { InlayResource } from "../../../../../shared/resources.ts";
import { downloadFile } from "src/ts/globalApi.svelte";
import { sendChat } from "src/ts/process/index.svelte";
import type { AttachmentWait } from "src/ts/process/inputTranslation.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { appendMessage, findChat, selectChat, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { alertError } from "src/ts/alert";
import { language } from "src/lang";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import * as assetClient from "src/ts/storage/assetClient";
import * as serverAuth from "src/ts/storage/serverAuth";
import { getResourceEpoch, setResourceEpoch } from "src/ts/storage/resourceClient";
import * as util from "src/ts/util";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../../../shared/llmSecrets.ts";

// File retrieval uses the tab's real `HypaProcesser` with fake embedding responses and vector storage.
// Nonempty queries rank extracted text. The fake OpenAI endpoint refuses an empty query.

vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);
vi.mock("src/ts/tokenizer", () => ({
    countVoyageTokens: async (text: string) => text.length,
    countVoyageTokensBatch: async (texts: readonly string[]) => texts.map((text) => text.length),
}));

const requests = vi.hoisted(() => [] as { input_type: string; input: string[] | string }[]);
const cacheRead = vi.hoisted(() => vi.fn(async () => null));
const getDocument = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument }));
vi.mock("pdfjs-dist/build/pdf.worker?worker&url", () => ({ default: "pdf.worker.js" }));

function gate<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/network/auxFetch", () => ({
    auxFetchJson: async (
        op: string,
        _url: string,
        init: { body: { input: string[] | string; input_type: string } },
    ) => {
        if (op !== "voyage-embeddings" && op !== "openai-embeddings") throw new Error(`unexpected operation ${op}`);
        requests.push(init.body);
        if (op === "openai-embeddings" && typeof init.body.input === "string" && !init.body.input.trim()) {
            return { ok: false, status: 400, data: "Empty query" };
        }
        const inputs = Array.isArray(init.body.input) ? init.body.input : [init.body.input];
        return { ok: true, status: 200, data: { data: inputs.map((text) => ({ embedding: [1, text.length] })) } };
    },
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("localforage", () => ({
    default: { createInstance: () => ({ getItem: cacheRead, setItem: async () => {}, length: async () => 0 }) },
}));
// PO entries reach the real chat store. Each test controls whether the send runs and appends a reply.
vi.mock("src/ts/process/index.svelte", () => ({ sendChat: vi.fn<typeof sendChat>(async () => true) }));

beforeEach(() => {
    requests.length = 0;
    cacheRead.mockClear();
    vi.mocked(sendChat).mockReset();
    vi.mocked(downloadFile).mockClear();
    vi.mocked(alertError).mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    installFlatDatabase({ hypaModel: "voyage4", voyageApiKey: "" }, "multisend-preset");
    // The server holds the Voyage key; the tab sees only its masked status.
    llmSecretState.queue.length = 0;
    setMaskedSecrets(maskSecrets({ voyageApiKey: "voyage-key" }, "secrets"), [], "secrets");
});

async function pick(files: File[], query = "find a line", wait?: AttachmentWait) {
    const { postChatFile } = await import("../multisend");
    const pending = postChatFile(query, undefined, wait);
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: files });
    input.dispatchEvent(new Event("change"));
    return pending;
}

describe("postChatFile", () => {
    it("skips an oversized TXT before reading its bytes and still retrieves the next file", async () => {
        const big = new File(["unread"], "big.TXT");
        Object.defineProperty(big, "size", { value: 128 * 1024 + 1 });
        const read = vi.spyOn(big, "arrayBuffer");
        const results = await pick([big, new File(["small"], "keep.txt")]);
        expect(results).toMatchObject([{ type: "text", name: "keep.txt" }]);
        expect(read).not.toHaveBeenCalled();
        expect(cacheRead).toHaveBeenCalledOnce();
        expect(requests.map((request) => request.input)).toEqual([["small"], "find a line"]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.textAttachmentLimit(128, 200));
    });

    it("keeps results before and after a picked file that cannot be read", async () => {
        const error = new Error("File read failed");
        const broken = new File(["unreadable"], "broken.mp3");
        vi.spyOn(broken, "arrayBuffer").mockRejectedValueOnce(error);
        const results = await pick([new File(["first"], "one.txt"), broken, new File(["last"], "two.txt")]);
        expect(results).toMatchObject([{ name: "one.txt" }, { name: "two.txt" }]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.attachmentFailed("broken.mp3", "File read failed"));
    });

    it.each([
        ["bytes", "a".repeat(128 * 1024 + 1)],
        ["lines", "line\n".repeat(201)],
    ])("refuses excess TXT %s before vector cache lookups or embedding", async (_unit, content) => {
        const { postChatFile } = await import("../multisend");
        const data = new TextEncoder().encode(content);
        const wait = { signal: new AbortController().signal, expect: vi.fn(), fail: vi.fn() };
        await expect(postChatFile({ name: "notes.txt", data }, null, wait)).resolves.toEqual([]);
        // The composer's waiting send must not go out without the file.
        expect(wait.fail).toHaveBeenCalledOnce();
        expect(cacheRead).not.toHaveBeenCalled();
        expect(requests).toEqual([]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.textAttachmentLimit(128, 200));
    });

    it("counts nonempty lines across files and caps each accepted excerpt at seven lines", async () => {
        const lines = Array.from({ length: 199 }, (_, i) => `line ${i}`);
        const results = await pick([
            new File([lines.join("\r\n\r\n")], "first.txt"),
            new File(["one\ntwo"], "overflow.txt"),
            new File(["last"], "last.txt"),
        ]);
        expect(results).toMatchObject([{ name: "first.txt" }, { name: "last.txt" }]);
        expect(
            requests.filter((request) => request.input_type === "document").flatMap((request) => request.input),
        ).toEqual([...lines, "last"]);
        const text = Buffer.from((results[0] as { data: string }).data, "base64").toString();
        expect(text.match(/line \d+/g)).toHaveLength(7);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.textAttachmentLimit(128, 200));
    });

    it("counts the bytes of the selection before opening an extra file", async () => {
        const extra = new File(["later"], "more.txt");
        const read = vi.spyOn(extra, "arrayBuffer");
        const results = await pick([
            new File(["가".repeat(43690) + "ab"], "limit.txt"),
            extra,
            new File(["skip"], "extra.txt"),
        ]);
        expect(results).toMatchObject([{ name: "limit.txt" }]);
        expect(read).not.toHaveBeenCalled();
        // The second file repeats the notice at the end. The alert queue folds both into one while the first is open.
        const notice = [language.textAttachmentLimit(128, 200)];
        expect(vi.mocked(alertError).mock.calls).toEqual([notice, notice]);
    });

    it("passes the original binary PDF to the parser and ranks its extracted text", async () => {
        settings.ui.allowAllExtentionFiles = true;
        const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0xc3, 0xa9, 0xff]);
        const destroy = vi.fn(async () => {});
        getDocument.mockReturnValueOnce({
            destroy,
            promise: Promise.resolve({
                numPages: 1,
                getPage: async () => ({ getTextContent: async () => ({ items: [{ str: "excerpt" }] }) }),
            }),
        });
        const results = await pick([new File([bytes], "pages.PDF")]);
        expect(getDocument).toHaveBeenCalledWith({ data: bytes });
        expect(destroy).toHaveBeenCalledOnce();
        expect(results).toMatchObject([{ type: "text", name: "pages.PDF" }]);
        expect(requests.map((request) => request.input)).toEqual([["excerpt"], "find a line"]);
    });

    it.each(["", "  "])("uses the first seven lines without embedding a blank query (%j)", async (query) => {
        installFlatDatabase({ hypaModel: "openai3small" }, "multisend-preset");
        const [result] = await pick([new File(["a\nb\nc\nd\ne\nf\ng\nh"], "notes.txt")], query);
        expect(result.type).toBe("text");
        expect(Buffer.from((result as { data: string }).data, "base64").toString()).toBe(
            "<File>\n\na\nb\nc\nd\ne\nf\ng\n</File>\n",
        );
        expect(cacheRead).not.toHaveBeenCalled();
        expect(requests).toEqual([]);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("embeds the TXT lines before the query and attaches the seven highest-scoring lines in order", async () => {
        // With the fake [1, text.length] embeddings a nonempty query ranks longer lines first.
        const lines = ["a", "pear", "go", "elephant", "winter", "pineapple", "sun", "ocean", "orchard"];
        const [result] = await pick([new File([lines.join("\n")], "notes.txt")]);
        expect(requests.map(({ input_type, input }) => [input_type, input])).toEqual([
            ["document", lines],
            ["query", "find a line"],
        ]);
        expect(result.type).toBe("text");
        expect(Buffer.from((result as { data: string }).data, "base64").toString()).toBe(
            "<File>\n\npineapple\nelephant\norchard\nwinter\nocean\npear\nsun\n</File>\n",
        );
    });

    it("embeds an XML file's node texts before it searches them", async () => {
        settings.ui.allowAllExtentionFiles = true;
        const [result] = await pick([new File(["<root><item>gamma</item></root>"], "notes.xml")]);
        expect(requests.map((request) => request.input_type)).toEqual(["document", "query"]);
        const text = Buffer.from((result as { data: string }).data, "base64").toString();
        expect(text).toContain("gamma");
    });
});

describe("postChatFile with inlays", () => {
    let server: FakeResourceServer;
    let assets: Map<string, Uint8Array>;

    beforeEach(() => {
        server = new FakeResourceServer();
        assets = new Map();
        setResourceEpoch(server.epoch);
        vi.spyOn(serverAuth, "authFetch").mockImplementation(server.fetch);
        vi.spyOn(assetClient, "writeAsset").mockImplementation(async (key, bytes) => {
            assets.set(key, new Uint8Array(bytes));
        });
        vi.spyOn(assetClient, "missingAssets").mockImplementation(
            async (keys) => new Set(keys.filter((key) => !assets.has(key))),
        );
        vi.spyOn(util, "selectMultipleFileHandles").mockResolvedValue([]);

        // Image loading and canvas encoding are browser I/O; the inlay writer stays real.
        vi.stubGlobal(
            "Image",
            class {
                complete = true;
                naturalWidth = 2;
                width = 2;
                height = 2;
                src = "";
            },
        );
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:chat-attachment");
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
            drawImage: vi.fn(),
        } as unknown as CanvasRenderingContext2D);
        vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) =>
            callback(new Blob(["encoded image"], { type: "image/png" })),
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("offers only stored inlay extensions and text or PO files in the picker", async () => {
        const { postChatFile } = await import("../multisend");
        await postChatFile("attachment query");
        expect(util.selectMultipleFileHandles).toHaveBeenCalledTimes(1);
        const [extensions] = vi.mocked(util.selectMultipleFileHandles).mock.calls[0];
        const media = ["jpg", "jpeg", "png", "webp", "gif", "avif", "wav", "mp3", "ogg", "flac", "mp4", "webm"];
        expect([...extensions].sort()).toEqual([...media, "txt", "po"].sort());

        for (const extension of media) {
            const file = { name: `attachment.${extension}`, data: new TextEncoder().encode(extension) };
            const results = await postChatFile(file);
            expect(results, extension).toEqual([{ type: "asset", data: expect.any(String) }]);
            const [result] = results;
            if (result.type !== "asset") throw new Error(`Expected an inlay for ${extension}`);
            const stored = server.data<InlayResource>("inlays", result.data);
            expect(stored, extension).toMatchObject({ name: file.name, asset: expect.any(String) });
            expect(assets.has(stored!.asset!), extension).toBe(true);
        }
        expect(alertError).not.toHaveBeenCalled();
    });

    it("names each unsupported file from an unrestricted picker and keeps the next attachment", async () => {
        settings.ui.allowAllExtentionFiles = true;
        vi.mocked(util.selectMultipleFileHandles).mockRestore();
        const results = await pick([
            new File(["clip"], "clip.MKV"),
            new File(["other"], "other.bin"),
            new File(["ok"], "ok.webm"),
        ]);
        expect(
            results.map((result) => result.type === "asset" && server.data<InlayResource>("inlays", result.data)?.name),
        ).toEqual(["ok.webm"]);
        expect(assets.size).toBe(1);
        expect(vi.mocked(alertError).mock.calls).toEqual([
            [language.attachmentFailed("clip.MKV", language.attachmentUnsupported)],
            [language.attachmentFailed("other.bin", language.attachmentUnsupported)],
        ]);
    });

    it("names files of a type that the picker does not offer, which many devices hand over all the same", async () => {
        vi.mocked(util.selectMultipleFileHandles).mockRestore();
        const wait = { signal: new AbortController().signal, expect: vi.fn(), fail: vi.fn() };
        const unsupported = [new File(["clip"], "clip.mov"), new File(["photo"], "image:31")];
        const results = await pick([unsupported[0], new File(["ok"], "ok.webm"), unsupported[1]], "", wait);
        expect(
            results.map((result) => result.type === "asset" && server.data<InlayResource>("inlays", result.data)?.name),
        ).toEqual(["ok.webm"]);
        const named = unsupported.map(({ name }) => language.attachmentFailed(name, language.attachmentUnsupported));
        expect(alertError).toHaveBeenCalledExactlyOnceWith(named.join("\n"));
        expect(wait.expect).toHaveBeenCalledExactlyOnceWith(1);

        // The composer hears of a pick without any file for it too: it was made after a send that still waits.
        await pick(unsupported, "", wait);
        expect(wait.expect).toHaveBeenLastCalledWith(0);
        expect(alertError).toHaveBeenCalledTimes(2);
    });

    it("stores picked media with mixed-case extensions and preserves the selected filenames", async () => {
        vi.mocked(util.selectMultipleFileHandles).mockRestore();
        const results = await pick([new File(["photo"], "IMG_0001.JPG"), new File(["audio"], "Track.01.Mp3")]);
        const inlays = results.map(
            (result) => result.type === "asset" && server.data<InlayResource>("inlays", result.data),
        );
        expect(inlays).toMatchObject([
            { type: "image", name: "IMG_0001.JPG", ext: "png" },
            { type: "audio", name: "Track.01.Mp3", ext: "mp3" },
        ]);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("reports a pasted image write failure and resolves without an attachment", async () => {
        const { postChatFile } = await import("../multisend");
        const error = new Error("Image upload failed");
        vi.mocked(assetClient.writeAsset).mockRejectedValueOnce(error);

        await expect(postChatFile({ name: "pasted.png", data: new Uint8Array([1, 2, 3]) })).resolves.toEqual([]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            language.attachmentFailed("pasted.png", "Image upload failed"),
        );
        expect(server.records.size).toBe(0);
    });

    it("names the size limit when a media write is refused with 413", async () => {
        const { postChatFile } = await import("../multisend");
        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce([
            new File([new Uint8Array([1, 2])], "large.mp4"),
        ]);
        vi.mocked(assetClient.writeAsset).mockRejectedValueOnce(new assetClient.AssetWriteError(413));

        await expect(postChatFile("attachment query")).resolves.toEqual([]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            language.attachmentFailed("large.mp4", language.attachmentTooLarge),
        );
        expect(server.records.size).toBe(0);
    });

    it.each(["txt", "xml", "pdf"])("keeps media before and after a failed %s conversion", async (extension) => {
        const { postChatFile } = await import("../multisend");
        const error = new Error("Conversion failed");
        const destroy = vi.fn().mockRejectedValue(new Error("PDF cleanup failed"));
        if (extension === "pdf")
            getDocument.mockImplementationOnce(() => ({ promise: Promise.reject(error), destroy }));
        else cacheRead.mockRejectedValueOnce(error);
        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce([
            new File(["first"], "before.mp3"),
            new File(["<root>document</root>"], `broken.${extension}`),
            new File(["last"], "after.mp3"),
        ]);

        const results = await postChatFile("attachment query");
        expect(
            results.map((result) => result.type === "asset" && server.data<InlayResource>("inlays", result.data)?.name),
        ).toEqual(["before.mp3", "after.mp3"]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            language.attachmentFailed(`broken.${extension}`, "Conversion failed"),
        );
        if (extension === "pdf") expect(destroy).toHaveBeenCalledOnce();
    });

    it("reports a picked media write failure and returns attachments before and after it", async () => {
        const { postChatFile } = await import("../multisend");
        const files = [
            { name: "before.mp3", data: new Uint8Array([1, 2]) },
            { name: "broken.mp4", data: new Uint8Array([3, 4]) },
            { name: "after.webm", data: new Uint8Array([5, 6]) },
        ];
        const error = new Error("Video upload failed");
        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce(
            files.map(({ name, data }) => new File([data], name)),
        );
        vi.mocked(assetClient.writeAsset)
            .mockImplementationOnce(async (key, bytes) => {
                assets.set(key, new Uint8Array(bytes));
            })
            .mockRejectedValueOnce(error);

        const results = await postChatFile("attachment query");
        expect(results).toEqual([
            { type: "asset", data: expect.any(String) },
            { type: "asset", data: expect.any(String) },
        ]);
        const stored = results.map((result) =>
            server.data<InlayResource>("inlays", (result as { data: string }).data)!,
        );
        expect(stored.map((inlay) => inlay.name)).toEqual(["before.mp3", "after.webm"]);
        expect(stored.map((inlay) => assets.get(inlay.asset!))).toEqual([files[0].data, files[2].data]);
        expect(server.records.size).toBe(2);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            language.attachmentFailed("broken.mp4", "Video upload failed"),
        );
    });

    it("counts a pick's files for the composer, without a PO file, and tells of each that fails", async () => {
        const { postChatFile } = await import("../multisend");
        const wait = { signal: new AbortController().signal, expect: vi.fn(), fail: vi.fn() };
        await postChatFile("", null, wait);
        expect(wait.expect).not.toHaveBeenCalled();

        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce([
            new File(["broken"], "broken.mp3"),
            new File([""], "lines.PO"),
            new File(["photo"], "photo.heic"),
            new File(["clip"], "clip.mp4"),
        ]);
        vi.mocked(assetClient.writeAsset).mockRejectedValueOnce(new Error("Upload failed"));
        const results = await postChatFile("", null, wait);
        expect(results).toEqual([{ type: "void" }, { type: "asset", data: expect.any(String) }]);
        expect(wait.expect).toHaveBeenCalledExactlyOnceWith(3);
        expect(wait.fail).toHaveBeenCalledTimes(2);
    });

    it.each([
        { first: "a file that the picker refused", more: [new File(["clip"], "clip.mov")] },
        { first: "the first file that failed", more: [] },
    ])("names $first at once and all others in one dialog at the end of the pick", async ({ more }) => {
        vi.mocked(util.selectMultipleFileHandles).mockRestore();
        const wait = { signal: new AbortController().signal, expect: vi.fn(), fail: vi.fn() };
        const [started, last] = [gate<void>(), gate<void>()];
        vi.mocked(assetClient.writeAsset)
            .mockRejectedValueOnce(new assetClient.AssetWriteError(413))
            .mockRejectedValueOnce(new Error("Upload failed"))
            .mockImplementationOnce(() => {
                started.resolve();
                return last.promise;
            });
        const long = "line\n".repeat(201);
        const picked = [
            new File(["large"], "large.mp4"),
            new File([long], "long.txt"),
            new File([long], "longer.txt"),
            new File(["broken"], "broken.mp3"),
            new File(["last"], "last.mp3"),
        ];
        const pending = pick([...picked, ...more], "", wait);
        await started.promise;
        const failures = [
            language.attachmentFailed("large.mp4", language.attachmentTooLarge),
            language.textAttachmentLimit(128, 200),
            language.attachmentFailed("broken.mp3", "Upload failed"),
        ];
        const first = more.length
            ? language.attachmentFailed("clip.mov", language.attachmentUnsupported)
            : failures.shift();
        expect(vi.mocked(alertError).mock.calls).toEqual([[first]]);
        // The composer hears of a failure when the person does.
        expect(wait.expect).toHaveBeenCalledExactlyOnceWith(5);
        expect(wait.fail.mock.calls).toEqual(more.length ? [] : [[1]]);
        last.resolve();
        await expect(pending).resolves.toEqual([{ type: "asset", data: expect.any(String) }]);
        expect(vi.mocked(alertError).mock.calls).toEqual([[first], [failures.join("\n")]]);
        expect(wait.fail.mock.calls).toEqual(more.length ? [[4]] : [[1], [3]]);
    });

    it("stops the upload and skips the rest without an error once the composer no longer wants the files", async () => {
        const { postChatFile } = await import("../multisend");
        const composer = new AbortController();
        const started = gate<void>();
        const next = new File(["next"], "next.mp3");
        const read = vi.spyOn(next, "arrayBuffer");
        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce([new File(["slow"], "slow.mp4"), next]);
        vi.mocked(assetClient.writeAsset).mockImplementationOnce((_key, _bytes, options) => {
            started.resolve();
            return new Promise((_, reject) =>
                options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason)),
            );
        });
        const fail = vi.fn();
        const pending = postChatFile("", null, { signal: composer.signal, expect: vi.fn(), fail });
        await started.promise;
        composer.abort();
        await expect(pending).resolves.toEqual([]);
        expect(read).not.toHaveBeenCalled();
        expect(fail).not.toHaveBeenCalled();
        expect(alertError).not.toHaveBeenCalled();
        expect(server.records.size).toBe(0);
    });

    it("names no further failure of a pick once the composer no longer wants the files", async () => {
        const { postChatFile } = await import("../multisend");
        const composer = new AbortController();
        const started = gate<void>();
        vi.mocked(assetClient.writeAsset)
            .mockRejectedValueOnce(new Error("Upload failed"))
            .mockRejectedValueOnce(new Error("Upload failed"))
            .mockImplementationOnce((_key, _bytes, options) => {
                started.resolve();
                return new Promise((_, reject) =>
                    options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason)),
                );
            });
        vi.mocked(util.selectMultipleFileHandles).mockResolvedValueOnce(
            ["one.mp3", "two.mp3", "three.mp3"].map((name) => new File(["sound"], name)),
        );
        const pending = postChatFile("", null, { signal: composer.signal, expect: vi.fn(), fail: vi.fn() });
        await started.promise;
        composer.abort();
        await expect(pending).resolves.toEqual([]);
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.attachmentFailed("one.mp3", "Upload failed"));
    });
});

// The PO run (`sendPofile`): each entry is appended to the chat selected at the start and sent; the
// run stops, downloading no `translated.po`, when that chat is busy before an entry or an entry's
// send does not run (it used to read the last message of a send that never ran).
describe("postChatFile with a PO file", () => {
    const ref = { chaId: "c", chatId: "k" };
    const poEntries = (...sources: string[]) =>
        new TextEncoder().encode(sources.map((text) => `msgid "${text}"\nmsgstr ""\n\n`).join(""));
    const po = poEntries("hello", "world");
    const texts = () => findChat(ref)!.message.map((message) => message.data);

    beforeEach(() => {
        installFlatDatabaseWithChats(
            {
                characters: [
                    {
                        chaId: "c",
                        type: "character",
                        name: "C",
                        chatPage: 0,
                        chats: [
                            {
                                id: "k",
                                name: "K",
                                note: "",
                                localLore: [],
                                message: [],
                                promptPresetId: "multisend-po-preset",
                                modelPresetId: "multisend-po-preset",
                                bindedPersona: "persona",
                            },
                        ],
                    },
                ],
                hypaModel: "voyage4",
                voyageApiKey: "",
                botPresets: [{ id: "multisend-po-preset", name: "Prompt" }],
                personas: [{ id: "persona", name: "Persona" }],
            },
            "multisend-po-preset",
        );
        selectCharacter("c");
        selectChat("c", "k");
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([
        ...(["picker", "send"] as const).flatMap((wait) =>
            (["switch", "delete", "replace"] as const).map((change) => ({ wait, change })),
        ),
        { wait: "picker", change: "cancel" } as const,
        { wait: "picker", change: "fail" } as const,
    ])("uses only its captured PO batch destination across $wait ($change)", async ({ wait, change }) => {
        const { postChatFile } = await import("../multisend");
        const chatStore = await import("src/ts/storage/chatStore.svelte");
        const { addCharacter } = await import("src/ts/storage/characterStore.svelte");
        const emptyChat = (id: string) => ({ id, name: id, note: "", localLore: [], message: [] });
        chatStore.createChat("c", emptyChat("other"));
        addCharacter({ chaId: "d", name: "D", chats: [emptyChat("k")] });
        const files = ["hello", "world"].map((text) => new File([poEntries(text)], `${text}.po`));
        const originalPin = chatStore.pinChat;
        const releases: ReturnType<typeof vi.fn>[] = [];
        vi.spyOn(chatStore, "pinChat").mockImplementation((target) => {
            const release = vi.fn(originalPin(target));
            releases.push(release);
            return release;
        });
        const picker = gate<typeof files>();
        vi.spyOn(util, "selectMultipleFileHandles").mockReturnValueOnce(picker.promise);
        const sending = gate<void>();
        const sent = gate<boolean>();
        if (wait === "send") {
            vi.mocked(sendChat).mockImplementationOnce(() => {
                sending.resolve();
                return sent.promise;
            });
        }
        const running = postChatFile("translate these files");
        expect(util.selectMultipleFileHandles).toHaveBeenCalledOnce();
        if (change === "cancel" || change === "fail") {
            if (change === "cancel") {
                picker.resolve([]);
                await expect(running).resolves.toEqual([]);
            } else {
                const error = new Error("Picker failed");
                const failed = expect(running).rejects.toBe(error);
                picker.reject(error);
                await failed;
            }
            expect(texts()).toEqual([]);
            expect(sendChat).not.toHaveBeenCalled();
            expect(downloadFile).not.toHaveBeenCalled();
            expect(releases).toHaveLength(1);
            expect(releases[0]).toHaveBeenCalledExactlyOnceWith();
            return;
        }
        if (wait === "send") {
            picker.resolve(files);
            await sending.promise;
            expect(texts()).toEqual(["hello"]);
        }
        for (const release of releases) expect(release).not.toHaveBeenCalled();
        selectCharacter("d");
        // Another tab deleted the chat for good; a whole read finds it gone.
        if (change === "delete")
            chatStore.acceptRemoteChat({ characterId: ref.chaId, id: ref.chatId, revision: null, data: null });
        if (change === "replace") chatStore.installCharacterChats("c", [emptyChat("k")], {});
        picker.resolve(files);
        sent.resolve(true);
        await running;

        expect(findChat({ chaId: "d", chatId: "k" })!.message).toEqual([]);
        if (change === "switch") {
            expect(texts()).toEqual(["hello", "world"]);
            expect(vi.mocked(sendChat).mock.calls).toEqual([
                [-1, { target: ref }],
                [-1, { target: ref }],
            ]);
            expect(vi.mocked(downloadFile).mock.calls.map(([name, data]) => [name, data])).toEqual([
                ["translated.po", 'msgid "hello"\nmsgstr ""\n"hello"\n\n\n'],
                ["translated.po", 'msgid "world"\nmsgstr ""\n"world"\n\n\n'],
            ]);
        } else {
            expect(sendChat).toHaveBeenCalledTimes(wait === "send" ? 1 : 0);
            expect(downloadFile).not.toHaveBeenCalled();
            if (change === "delete") expect(findChat(ref)).toBeUndefined();
            else expect(texts()).toEqual([]);
        }
        expect(releases).toHaveLength(1);
        expect(releases[0]).toHaveBeenCalledExactlyOnceWith();
    });

    it("refuses the PO loop before appending when a plugin is off here", async () => {
        const { settings } = await import("src/ts/storage/settingsViews.svelte");
        const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
        const device = await import("src/ts/plugins/devicePlugins");
        settings.plugins = [pluginFixture("notes")];
        await device.setPluginOffHere("notes", true);
        try {
            const { postChatFile } = await import("../multisend");
            await postChatFile({ name: "lines.po", data: po });
            expect(texts()).toEqual([]);
            expect(sendChat).not.toHaveBeenCalled();
            expect(downloadFile).not.toHaveBeenCalled();
            expect(alertError).toHaveBeenCalledExactlyOnceWith(
                expect.stringContaining("notes is turned off on this device"),
            );
        } finally {
            await device.setPluginOffHere("notes", false);
        }
    });

    it("sends every entry in the selected chat and downloads the translation", async () => {
        const { postChatFile } = await import("../multisend");
        await postChatFile({ name: "lines.po", data: po });
        expect(vi.mocked(sendChat).mock.calls).toEqual([
            [-1, { target: ref }],
            [-1, { target: ref }],
        ]);
        expect(texts()).toEqual(["hello", "world"]);
        expect(downloadFile).toHaveBeenCalledTimes(1);
        expect(vi.mocked(downloadFile).mock.calls[0][0]).toBe("translated.po");
    });

    it("translates from the latest chat window when an older window is open", async () => {
        const { postChatFile } = await import("../multisend");
        const windowRef = { chaId: "c", chatId: "translation-window" };
        const chatStore = await import("src/ts/storage/chatStore.svelte");
        const server = await StoreBackedServer.create();
        const previousEpoch = getResourceEpoch();
        onTestFinished(() => {
            setResourceEpoch(previousEpoch);
            server.close();
        });
        setResourceEpoch(server.store.epoch());
        const fetch = vi.spyOn(serverAuth, "authFetch").mockImplementation(server.fetch);
        const characters = server.kind("characters");
        server.store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: windowRef.chatId,
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                ...findChat(ref)!,
                                id: windowRef.chatId,
                                message: Array.from({ length: 85 }, (_, i) => ({
                                    chatId: `history-${i}`,
                                    role: "char" as const,
                                    data: `History ${i}`,
                                })),
                            },
                        },
                    ],
                },
            ],
        });
        const read = server.store.readKinds([characters], { chats: true });
        chatStore.seedChats(read.chats!, read.chatOrders!);
        chatStore.assembleChats([{ chaId: "c" }], read.chats!, read.chatOrders!);
        selectChat("c", windowRef.chatId);
        expect(await chatStore.loadChatWindow(windowRef, { startIndex: 0, limit: 2 })).toBe(true);
        expect(chatStore.chatWindow(windowRef)?.hasNewer).toBe(true);
        fetch.mockClear();
        vi.mocked(sendChat).mockImplementationOnce(async () => {
            appendMessage(windowRef, { chatId: "translation", role: "char", data: "bonjour" });
            return true;
        });
        const data = new TextEncoder().encode('msgid "hello"\nmsgstr ""\n\n');

        await postChatFile({ name: "lines.po", data });

        expect(sendChat).toHaveBeenCalledExactlyOnceWith(-1, { target: windowRef });
        const windowTexts = findChat(windowRef)!.message.map(({ data }) => data);
        expect(windowTexts.slice(-3)).toEqual(["History 84", "hello", "bonjour"]);
        expect(windowTexts).not.toContain("History 0");
        expect(fetch).toHaveBeenCalledOnce();
        expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
            chatWindows: [{ characterId: "c", id: windowRef.chatId }],
        });
        expect(downloadFile).toHaveBeenCalledExactlyOnceWith("translated.po", expect.stringContaining('"bonjour"'));
    });

    it("sends the singular PO note as plain context for its entry", async () => {
        const { postChatFile } = await import("../multisend");
        const catalog = '#. Note =   A greeting\nmsgid "hello"\nmsgstr ""\n';
        const data = new TextEncoder().encode(catalog);

        await postChatFile({ name: "lines.po", data });

        expect(sendChat).toHaveBeenCalledExactlyOnceWith(-1, { target: ref });
        expect(texts()).toEqual(["Note: A greeting\nhello"]);
    });

    it.each([
        { boundary: "CRLF blank lines", newline: "\r\n", ending: "\r\n\r\n" },
        { boundary: "the final entry ending at EOF", newline: "\n", ending: "" },
        { boundary: "an ordinary comment past line 100", newline: "\n", ending: "\n\n", comment: "# Translator note" },
    ])("downloads every translation with $boundary", async ({ newline, ending, comment }) => {
        const { postChatFile } = await import("../multisend");
        const entry = (source: string) => `msgid "${source}"${newline}msgstr ""`;
        const between = comment ? `${newline.repeat(100)}${comment}${newline}` : "";
        const catalog = [entry("hello"), `${between}${entry("world")}${ending}`].join(newline.repeat(2));
        const lastSendStarted = gate<void>();
        const finishLastSend = gate<void>();
        let downloadedBeforeLastReply = false;

        await vi.mocked(sendChat).withImplementation(
            async () => {
                const source = texts().at(-1);
                if (source === "world") {
                    lastSendStarted.resolve();
                    await finishLastSend.promise;
                }
                appendMessage(ref, { role: "char", data: source === "hello" ? "bonjour\nsalut" : "monde" });
                return true;
            },
            async () => {
                const translating = postChatFile({ name: "lines.po", data: new TextEncoder().encode(catalog) });
                await Promise.race([lastSendStarted.promise, translating]);
                downloadedBeforeLastReply = vi.mocked(downloadFile).mock.calls.length > 0;
                finishLastSend.resolve();
                await translating;
            },
        );

        expect(texts()).toEqual(["hello", "bonjour\nsalut", "world", "monde"]);
        expect(sendChat).toHaveBeenCalledTimes(2);
        expect(downloadedBeforeLastReply).toBe(false);
        expect(downloadFile).toHaveBeenCalledExactlyOnceWith("translated.po", expect.any(String));
        const output = String(vi.mocked(downloadFile).mock.calls[0][1]);
        expect(output.replaceAll(newline, "")).not.toMatch(/[\r\n]/);
        expect(output.split(newline).filter(Boolean)).toEqual([
            'msgid "hello"',
            'msgstr ""',
            '"bonjour"',
            '"salut"',
            ...(comment ? [comment] : []),
            'msgid "world"',
            'msgstr ""',
            '"monde"',
        ]);
    });

    it("stops at an entry whose send did not run, appending nothing more and downloading nothing", async () => {
        const { postChatFile } = await import("../multisend");
        vi.mocked(sendChat)
            .mockImplementationOnce(async () => {
                appendMessage(ref, { role: "char", data: "bonjour" });
                return true;
            })
            .mockResolvedValueOnce(false);
        await postChatFile({ name: "lines.po", data: poEntries("hello", "world", "never sent") });
        expect(sendChat).toHaveBeenCalledTimes(2);
        expect(texts()).toEqual(["hello", "bonjour", "world"]);
        expect(downloadFile).not.toHaveBeenCalled();
    });

    it("stops before an entry while the chat has a send of its own, appending nothing", async () => {
        const { postChatFile } = await import("../multisend");
        const release = beginLocalSend(ref)!;
        try {
            await postChatFile({ name: "lines.po", data: po });
        } finally {
            release();
        }
        expect(sendChat).not.toHaveBeenCalled();
        expect(texts()).toEqual([]);
        expect(downloadFile).not.toHaveBeenCalled();
    });

    it("stops before an entry while the chat has orphaned lore overrides, appending nothing", async () => {
        const { postChatFile } = await import("../multisend");
        // An override whose owner entry is gone (the character has no lore).
        setChatMeta(ref, {
            loreOverrides: [{ entry: { id: "gone", key: "", comment: "Gone entry", content: "" }, off: false }],
        });
        await postChatFile({ name: "lines.po", data: po });
        expect(sendChat).not.toHaveBeenCalled();
        expect(texts()).toEqual([]);
        expect(downloadFile).not.toHaveBeenCalled();
        expect(vi.mocked(alertError).mock.calls).toEqual([[expect.stringContaining("Gone entry")]]);
    });

    it("checks again before each entry: an orphan made during an entry's send stops the next, downloading nothing", async () => {
        const { postChatFile } = await import("../multisend");
        vi.mocked(sendChat).mockImplementationOnce(async () => {
            setChatMeta(ref, {
                loreOverrides: [{ entry: { id: "gone", key: "", comment: "Gone entry", content: "" }, off: false }],
            });
            return true;
        });
        await postChatFile({ name: "lines.po", data: po });
        expect(sendChat).toHaveBeenCalledTimes(1);
        expect(texts()).toEqual(["hello"]);
        expect(downloadFile).not.toHaveBeenCalled();
        expect(alertError).toHaveBeenCalledTimes(1);
    });

    it("stops before appending the next entry when a PO send leaves the binding pending review", async () => {
        const { postChatFile } = await import("../multisend");
        vi.mocked(sendChat).mockImplementationOnce(async () => {
            setChatMeta(ref, { bindingReview: true });
            return true;
        });

        await postChatFile({ name: "lines.po", data: po });

        expect(texts()).toEqual(["hello"]);
        expect(sendChat).toHaveBeenCalledOnce();
        expect(downloadFile).not.toHaveBeenCalled();
        expect(alertError).toHaveBeenCalledExactlyOnceWith(
            `${language.chatBinding.refused}\n${language.chatBinding.review}`,
        );
    });
});
