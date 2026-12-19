// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Sha256 } from "@aws-crypto/sha256-js";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/parser/assetSearch", async (original) => {
    const actual = await original<typeof import("src/ts/parser/assetSearch")>();
    return { ...actual, findAssetPrefix: vi.fn(actual.findAssetPrefix) };
});
vi.mock("src/ts/translator/translator", () => ({
    applyEdittransToStoredTranslation: (text: string) => text,
    getLLMCache: async () => null,
    translateHTML: async (html: string) => html,
}));
vi.mock("src/ts/parser/transformClient", async (original) => ({
    ...(await original<typeof import("src/ts/parser/transformClient")>()),
    captureTransform: vi.fn(() => null),
    serverProcessScript: vi.fn(async (_char: unknown, data: string) => ({ data, emoChanged: false })),
}));
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import ChatBody from "./ChatBody.svelte";
import { captureTransform, serverProcessScript, type CapturedTransform } from "src/ts/parser/transformClient";
import * as inlays from "src/ts/process/files/inlays";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { isRecordWrapper, resetRecords } from "src/ts/storage/records.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { getModuleAssets } from "src/ts/process/modules";
import { findAssetPrefix } from "src/ts/parser/assetSearch";
import { getFileSrc } from "src/ts/globalApi.svelte";

// `imageAssets` (the module-level `$derived` over the selected character's `additionalAssets`) on
// the real records: the character's list is a frozen leaf, read without a wrapper,
// and an edit replaces it whole.
type Asset = [string, string, string];
const modules = $state({ assets: [] as Asset[] });
const mounted: ReturnType<typeof mount>[] = [];
const character = () =>
    characterList().find((entry) => entry?.chaId === "c")! as unknown as { additionalAssets: Asset[] };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.mocked(captureTransform).mockReturnValue(null);
    // ChatBody's shared derived value must track this list even if a finished row mounts first.
    vi.mocked(getModuleAssets).mockImplementation(() => modules.assets);
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    modules.assets = [];
    document.body.innerHTML = "";
    resetRecords();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function settle() {
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

function render(additionalAssets: Asset[]) {
    installFlatDatabase({
        newImageHandlingBeta: true,
        characters: [
            { chaId: "c", type: "character", name: "C", additionalAssets, emotionImages: [], customscript: [] },
        ],
    });
    selectCharacter("c");
    const target = document.createElement("div");
    document.body.append(target);
    const props = $state({
        msgDisplay: '<img src="pose.png">',
        bodyRoot: target,
        role: "char",
        translated: false,
        translating: false,
        retranslate: false,
    });
    mounted.push(mount(ChatBody, { target, props }));
    return { target, props };
}

describe("ChatBody image asset fallback", () => {
    it("still finds a valid image beside a malformed module or character asset", async () => {
        modules.assets = [[1, "blob:invalid", "jpg"] as unknown as Asset];
        const { target } = render([
            [null, "blob:invalid", "png"] as unknown as Asset,
            ["pose.jpg", "blob:pose", "jpg"],
        ]);
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:pose");
    });

    it("renders the first prefix minimum from module and character assets, retaining an empty-path winner", async () => {
        modules.assets = [["pose.jpg", "blob:first", "jpg"]];
        const { target, props } = render([
            ["pose.gif", "blob:tie", "gif"],
            ["posf.png", "blob:wrong-prefix", "png"],
        ]);
        expect(isRecordWrapper(character().additionalAssets)).toBe(false);
        expect(Object.isFrozen(character().additionalAssets)).toBe(true);
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:first");
        // A still closer non-prefix candidate must never win.
        modules.assets = [["pose.jpg", "", "jpg"]];
        props.msgDisplay = '<p>empty winner</p><img src="pose.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("noimage")).toBe("true");
        expect(target.querySelector("img")?.getAttribute("src")).toBe("pose.png");
    });

    it("checks the original image names after a module edit even when the HTML is unchanged", async () => {
        modules.assets = [["pose.png", "blob:before", "png"]];
        const { target } = render([]);
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:before");
        modules.assets = [["pose.png", "blob:after", "png"]];
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:after");
    });

    it("memoizes unresolved names across renders and rescans when the character's list is replaced", async () => {
        const { target, props } = render([]);
        props.msgDisplay = '<p>first</p><img src="missing.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("noimage")).toBe("true");
        expect(findAssetPrefix).toHaveBeenCalledTimes(1);
        props.msgDisplay = '<p>second</p><img src="missing.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("noimage")).toBe("true");
        expect(findAssetPrefix).toHaveBeenCalledTimes(1);
        // The list is immutable: an in-place write is refused, a replacement is seen.
        expect(() => character().additionalAssets.push(["missing.jpg", "blob:found", "jpg"])).toThrow(TypeError);
        character().additionalAssets = [["missing.jpg", "blob:found", "jpg"]];
        props.msgDisplay = '<p>third</p><img src="missing.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:found");
        expect(findAssetPrefix).toHaveBeenCalledTimes(2);
        props.msgDisplay = '<p>fourth</p><img src="missing.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:found");
        expect(findAssetPrefix).toHaveBeenCalledTimes(2);
        // A rename built from the old list (its other tuples shared) rescans too.
        character().additionalAssets = character().additionalAssets.map((asset) => ["renamed.jpg", asset[1], asset[2]]);
        props.msgDisplay = '<p>fifth</p><img src="missing.png">';
        await settle();
        expect(target.querySelector("img")?.getAttribute("noimage")).toBe("true");
        expect(findAssetPrefix).toHaveBeenCalledTimes(3);
    });
});

// Each source is unique: finished rows intentionally live beyond a component or test.
function finishedRow(msgDisplay: string, overrides: Partial<import("svelte").ComponentProps<typeof ChatBody>> = {}) {
    const target = document.createElement("div");
    document.body.append(target);
    const props = $state({
        msgDisplay,
        character: "c",
        bodyRoot: target,
        role: "char",
        translated: false,
        translating: false,
        retranslate: false,
        displayCbsReady: true,
        ...overrides,
    });
    const instance = mount(ChatBody, { target, props });
    mounted.push(instance);
    return {
        target,
        props,
        async ready() {
            await settle();
            await instance.whenRendered();
            flushSync();
        },
        async close() {
            mounted.splice(mounted.indexOf(instance), 1);
            await unmount(instance);
            target.remove();
        },
    };
}

function captured(): CapturedTransform {
    return {
        chatRef: { chaId: "c", chatId: "finished" },
        context: {
            characterId: "c",
            chatId: "finished",
            presetId: "",
            modelPresetId: "",
            personaId: "",
            selectedPersonaId: "",
        },
        pluginContext: undefined,
        generation: 0,
        cacheGeneration: 0,
        noCache: false,
        locked: false,
        installVersion: 0,
        hadUnackedWork: false,
        mixedDisplay: false,
    };
}

function assetCharacter(additionalAssets: Asset[]) {
    installFlatDatabase({
        hideAllImages: false,
        characters: [
            { chaId: "c", type: "character", name: "C", additionalAssets, emotionImages: [], customscript: [] },
        ],
    });
    selectCharacter("c");
    vi.mocked(captureTransform).mockImplementation(captured);
}

describe("ChatBody finished asset renders", () => {
    it("reuses sanitized finished HTML on remount after both asset passes, the transform and inlays", async () => {
        assetCharacter([
            ["before", "/before-one.png", "png"],
            ["after", "/after.png", "png"],
        ]);
        const input = "Finished asset reuse {{raw::before}}";
        const transformed =
            '**Finished asset reuse** {{img::after}} {{inlay::finished-reuse}} <img src="/safe.png" onerror="bad()">';
        vi.mocked(serverProcessScript).mockResolvedValue({ data: transformed, emoChanged: false });
        const media = vi.spyOn(inlays, "getInlayMedia").mockResolvedValue({ type: "image", asset: "/inlay.png" });
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        const first = finishedRow(input);
        await first.ready();
        expect(first.target.querySelector("strong")?.textContent).toBe("Finished asset reuse");
        expect([...first.target.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
            "/after.png",
            "/inlay.png",
            "/safe.png",
        ]);
        expect(first.target.querySelector("[onerror]")).toBeNull();
        expect(markdown).toHaveBeenCalled();
        expect(sanitize).toHaveBeenCalled();
        const html = first.target.innerHTML;
        await first.close();
        // This changes the first pass, but the transform still returns exactly the same text.
        character().additionalAssets = [
            ["before", "/before-two.png", "png"],
            ["after", "/after.png", "png"],
        ];
        markdown.mockClear();
        sanitize.mockClear();
        media.mockClear();
        vi.mocked(serverProcessScript).mockClear();
        const second = finishedRow(input);
        await second.ready();
        expect(second.target.innerHTML).toBe(html);
        expect(vi.mocked(serverProcessScript).mock.calls.map((call) => call[1])).toEqual([
            "Finished asset reuse /before-two.png",
        ]);
        expect(media).toHaveBeenCalledExactlyOnceWith("finished-reuse");
        expect(markdown).not.toHaveBeenCalled();
        expect(sanitize).not.toHaveBeenCalled();
    });

    it("renders a changed character asset on remount under unchanged transform text", async () => {
        assetCharacter([["portrait", "/portrait-old.png", "png"]]);
        vi.mocked(serverProcessScript).mockResolvedValue({
            data: "**Changed finished asset** {{img::portrait}}",
            emoChanged: false,
        });
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const first = finishedRow("Changed asset source");
        await first.ready();
        expect(first.target.querySelector("img")?.getAttribute("src")).toBe("/portrait-old.png");
        await first.close();
        character().additionalAssets = [["portrait", "/portrait-new.png", "png"]];
        markdown.mockClear();
        const second = finishedRow("Changed asset source");
        await second.ready();
        expect(second.target.querySelector("strong")?.textContent).toBe("Changed finished asset");
        expect(second.target.querySelector("img")?.getAttribute("src")).toBe("/portrait-new.png");
        expect(markdown).toHaveBeenCalled();
    });

    it("formats revocable blob media again on every remount", async () => {
        assetCharacter([]);
        const text = '**Finished blob bypass** <img src="blob:finished-media">';
        vi.mocked(serverProcessScript).mockResolvedValue({ data: text, emoChanged: false });
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        const first = finishedRow(text);
        await first.ready();
        expect(first.target.querySelector("img")?.getAttribute("src")).toBe("blob:finished-media");
        await first.close();
        markdown.mockClear();
        sanitize.mockClear();
        const second = finishedRow(text);
        await second.ready();
        expect(second.target.querySelector("img")?.getAttribute("src")).toBe("blob:finished-media");
        expect(markdown).toHaveBeenCalled();
        expect(sanitize).toHaveBeenCalled();
    });

    it("skips finished cache digests while streaming and before display CBS is ready", async () => {
        assetCharacter([]);
        vi.mocked(serverProcessScript).mockImplementation(async (_char, data) => ({ data, emoChanged: false }));
        const digest = vi.spyOn(Sha256.prototype, "digestSync");
        const row = finishedRow("<strong>Frame</strong>", { streaming: true });
        await row.ready();
        expect(row.target.textContent?.trim()).toBe("Frame");
        row.props.displayCbsReady = false;
        row.props.streaming = false;
        await row.ready();
        expect(digest).not.toHaveBeenCalled();
        row.props.displayCbsReady = true;
        await row.ready();
        expect(digest).toHaveBeenCalledOnce();
    });

    it("bypasses a warm finished entry for unready, streaming and Re-render captures and keeps held rows pending", async () => {
        assetCharacter([]);
        const text = "**Finished eligibility guards**";
        vi.mocked(serverProcessScript).mockResolvedValue({ data: text, emoChanged: false });
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const first = finishedRow(text);
        await first.ready();
        expect(first.target.querySelector("strong")?.textContent).toBe("Finished eligibility guards");
        await first.close();
        for (const mode of ["unready", "streaming", "noCache"] as const) {
            vi.mocked(captureTransform).mockImplementation(() => ({ ...captured(), noCache: mode === "noCache" }));
            markdown.mockClear();
            const row = finishedRow(text, { displayCbsReady: mode !== "unready", streaming: mode === "streaming" });
            await row.ready();
            expect(row.target.querySelector("strong")?.textContent).toBe("Finished eligibility guards");
            expect(markdown, mode).toHaveBeenCalled();
            await row.close();
        }
        markdown.mockClear();
        const held = finishedRow(text, { held: true });
        await held.ready();
        expect(held.target.textContent).not.toContain("Finished eligibility guards");
        expect(markdown).not.toHaveBeenCalled();
    });

    it("resolves exact-match module images without throwing when no character is selected and skips overwriting a mutated img.src", async () => {
        modules.assets = [["pose.png", "blob:module-pose", "png"]];
        installFlatDatabase({
            newImageHandlingBeta: true,
            characters: [],
        });
        selectCharacter(null);

        const target = document.createElement("div");
        document.body.append(target);
        const props = $state({
            msgDisplay: '<img src="pose.png">',
            bodyRoot: target,
            role: "char",
            translated: false,
            translating: false,
            retranslate: false,
        });
        mounted.push(mount(ChatBody, { target, props }));
        await settle();
        const img = target.querySelector("img")!;
        expect(img.getAttribute("src")).toBe("blob:module-pose");
        expect(img.classList.contains("root-loaded-image")).toBe(true);

        let resolveSrc!: (src: string) => void;
        vi.mocked(getFileSrc).mockImplementationOnce(
            () =>
                new Promise<string>((resolve) => {
                    resolveSrc = resolve;
                }),
        );
        modules.assets = [["next.png", "blob:next-pose", "png"]];
        props.msgDisplay = '<img src="next.png">';
        await settle();
        const mutatedImg = target.querySelector("img")!;
        mutatedImg.setAttribute("src", "different.png");
        resolveSrc("blob:next-pose");
        await settle();
        expect(mutatedImg.getAttribute("src")).toBe("different.png");
        expect(mutatedImg.classList.contains("root-loaded-image")).toBe(false);
    });
});
