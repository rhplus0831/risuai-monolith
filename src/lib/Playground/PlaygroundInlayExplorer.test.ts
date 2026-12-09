// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { changeLanguage, language } from "src/lang";
import type { InlayResource } from "../../../shared/resources.ts";

type Inlays = typeof import("src/ts/process/files/inlays");
type Preview = Awaited<ReturnType<Inlays["getInlayAssetBlob"]>>;

const deps = vi.hoisted(() => ({
    listInlayAssets: vi.fn<Inlays["listInlayAssets"]>(),
    getInlayAssetBlob: vi.fn<Inlays["getInlayAssetBlob"]>(),
    removeInlayAsset: vi.fn<Inlays["removeInlayAsset"]>(),
    alertConfirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
}));

vi.mock("src/ts/process/files/inlays", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("inlays", {
        listInlayAssets: deps.listInlayAssets,
        getInlayAssetBlob: deps.getInlayAssetBlob,
        removeInlayAsset: deps.removeInlayAsset,
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: deps.alertConfirm }),
);

import PlaygroundInlayExplorer from "./PlaygroundInlayExplorer.svelte";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

const id = "preview-inlay";
const metadata: InlayResource = { name: "Preview.png", type: "image", ext: "png" };
const loadedPreview: Preview = { ...metadata, data: new Blob(["image"], { type: "image/png" }) };
let target: HTMLElement;
let instance: ReturnType<typeof mount> | undefined;
let preview: ReturnType<typeof deferred<Preview>>;
let createObjectURL: MockInstance<typeof URL.createObjectURL>;
let revokeObjectURL: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
    for (const dep of Object.values(deps)) dep.mockReset();
    preview = deferred<Preview>();
    deps.listInlayAssets.mockResolvedValue([[id, metadata]]);
    deps.getInlayAssetBlob.mockReturnValue(preview.promise);
    deps.alertConfirm.mockResolvedValue(true);
    deps.removeInlayAsset.mockResolvedValue(undefined);
    let nextURL = 0;
    createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:preview-${++nextURL}`);
    revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    if (instance) await destroyExplorer();
    target.remove();
    vi.restoreAllMocks();
    await changeLanguage("en");
});

async function openExplorer() {
    instance = mount(PlaygroundInlayExplorer, { target });
    await deps.listInlayAssets.mock.results[0].value;
    await tick();
    flushSync();
}

async function openImageExplorer() {
    await openExplorer();
    expect(deps.getInlayAssetBlob).toHaveBeenCalledWith(id);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(target.querySelector("img")).toBeNull();
}

async function destroyExplorer() {
    await unmount(instance!);
    instance = undefined;
}

async function resolvePreview(result = loadedPreview, pending = preview) {
    pending.resolve(result);
    await pending.promise;
    await tick();
    flushSync();
}

function expectNoLeakedURLs() {
    expect(revokeObjectURL.mock.calls.map(([url]) => url)).toEqual(
        createObjectURL.mock.results.map(({ value }) => value),
    );
}

describe("inlay preview object URLs", () => {
    it("leaves no object URL when a pending preview resolves after destruction", async () => {
        await openImageExplorer();

        await destroyExplorer();
        await resolvePreview();

        expectNoLeakedURLs();
    });

    it("uses the localized delete button and leaves no object URL when a pending preview resolves after confirmed deletion", async () => {
        await changeLanguage("ko");
        const deletion = deferred<void>();
        deps.removeInlayAsset.mockReturnValue(deletion.promise);
        await openImageExplorer();

        const deleteButton = [...target.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === language.playground.inlayDelete,
        );
        expect(deleteButton).toBeDefined();
        deleteButton!.click();
        await deps.alertConfirm.mock.results[0].value;
        await tick();
        expect(deps.removeInlayAsset).toHaveBeenCalledExactlyOnceWith(id);
        deletion.resolve();
        await deletion.promise;
        await tick();
        flushSync();
        expect(target.textContent).not.toContain(metadata.name);

        await resolvePreview();

        expect(target.querySelector("img")).toBeNull();
        expectNoLeakedURLs();
    });

    it("shows a loaded preview and revokes its object URL on destruction", async () => {
        await openImageExplorer();
        await resolvePreview();

        const image = target.querySelector("img");
        expect(image?.alt).toBe(metadata.name);
        expect(image?.getAttribute("src")).toBe("blob:preview-1");
        expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(loadedPreview.data);
        expect(revokeObjectURL).not.toHaveBeenCalled();

        await destroyExplorer();

        expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview-1");
    });
});

describe("inlay card media previews", () => {
    const audio: InlayResource = { name: "Sound.mp3", type: "audio", ext: "mp3" };
    const video: InlayResource = { name: "Clip.mp4", type: "video", ext: "mp4" };
    const audioBlob = new Blob(["sound"], { type: "audio/mpeg" });
    const videoBlob = new Blob(["clip"], { type: "video/mp4" });
    const buttons = (label: string) =>
        [...target.querySelectorAll("button")].filter((button) => button.textContent.trim() === label);

    it("loads the image on display and reads audio and video only after each card's Preview is clicked", async () => {
        const pendingAudio = deferred<Preview>();
        const pendingVideo = deferred<Preview>();
        deps.listInlayAssets.mockResolvedValue([
            [id, metadata],
            ["sound", audio],
            ["clip", video],
        ]);
        deps.getInlayAssetBlob.mockImplementation((assetId) => {
            if (assetId === "sound") return pendingAudio.promise;
            if (assetId === "clip") return pendingVideo.promise;
            return preview.promise;
        });
        await openExplorer();
        await resolvePreview();

        expect(deps.getInlayAssetBlob).toHaveBeenCalledExactlyOnceWith(id);
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:preview-1");
        expect(target.querySelector("audio, video")).toBeNull();

        const [playAudio, playVideo] = buttons(language.preview);
        playVideo.click();
        flushSync();
        expect(deps.getInlayAssetBlob.mock.calls).toEqual([[id], ["clip"]]);
        await resolvePreview({ ...video, data: videoBlob }, pendingVideo);
        expect(target.querySelector("video")?.getAttribute("src")).toBe("blob:preview-2");
        expect(target.querySelector("audio")).toBeNull();

        playAudio.click();
        flushSync();
        expect(deps.getInlayAssetBlob.mock.calls).toEqual([[id], ["clip"], ["sound"]]);
        await resolvePreview({ ...audio, data: audioBlob }, pendingAudio);
        expect(target.querySelector("audio")?.getAttribute("src")).toBe("blob:preview-3");
    });

    it("keeps loaded media mounted when selection changes and revokes its URL on deletion", async () => {
        deps.listInlayAssets.mockResolvedValue([["sound", audio]]);
        const deletion = deferred<void>();
        deps.removeInlayAsset.mockReturnValue(deletion.promise);
        await openExplorer();
        buttons(language.preview)[0].click();
        await resolvePreview({ ...audio, data: audioBlob });
        const player = target.querySelector("audio");
        expect(player?.getAttribute("src")).toBe("blob:preview-1");

        target.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        await tick();
        expect(target.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
        expect(target.querySelector("audio")).toBe(player);
        expect(player?.getAttribute("src")).toBe("blob:preview-1");
        expect(deps.getInlayAssetBlob).toHaveBeenCalledExactlyOnceWith("sound");
        expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(audioBlob);
        expect(revokeObjectURL).not.toHaveBeenCalled();

        buttons(language.playground.inlayDelete)[0].click();
        await deps.alertConfirm.mock.results[0].value;
        await tick();
        expect(deps.removeInlayAsset).toHaveBeenCalledExactlyOnceWith("sound");
        deletion.resolve();
        await deletion.promise;
        await tick();
        flushSync();
        expect(target.querySelector("audio")).toBeNull();
        expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview-1");
    });
});

describe("inlay creation dates", () => {
    it.each([1_700_000_000_000, 0, undefined])("renders the creation date for %s", async (created) => {
        await changeLanguage("ko");
        deps.listInlayAssets.mockResolvedValue([[id, created === undefined ? metadata : { ...metadata, created }]]);
        await openImageExplorer();

        const label = created === undefined ? language.playground.inlayUnknownDate : new Date(created).toLocaleString();
        expect(target.textContent).toContain(label);
    });
});
