// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { changeLanguage, language } from "src/lang";
import type { InlayResource } from "../../../shared/resources.ts";

type Inlays = typeof import("src/ts/process/files/inlays");
type Preview = Awaited<ReturnType<Inlays["getInlayAssetBlob"]>>;

const deps = vi.hoisted(() => ({
    listInlayAssets: vi.fn<Inlays["listInlayAssets"]>(),
    getInlayMedia: vi.fn<Inlays["getInlayMedia"]>(),
    holdFileSrc: vi.fn<typeof import("src/ts/globalApi.svelte").holdFileSrc>(),
    getInlayAssetBlob: vi.fn<Inlays["getInlayAssetBlob"]>(),
    removeInlayAsset: vi.fn<Inlays["removeInlayAsset"]>(),
    alertConfirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    alertError: vi.fn<typeof import("src/ts/alert").alertError>(),
}));

vi.mock("src/ts/process/files/inlays", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("inlays", {
        listInlayAssets: deps.listInlayAssets,
        getInlayMedia: deps.getInlayMedia,
        getInlayAssetBlob: deps.getInlayAssetBlob,
        removeInlayAsset: deps.removeInlayAsset,
    }),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ holdFileSrc: deps.holdFileSrc }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: deps.alertConfirm,
        alertError: deps.alertError,
    }),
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
const metadata: InlayResource = { name: "Preview.png", type: "image", ext: "png", asset: "assets/inlay_preview.png" };
const audio: InlayResource = { name: "Sound.mp3", type: "audio", ext: "mp3" };
const loadedPreview: Preview = { ...audio, data: new Blob(["sound"], { type: "audio/mpeg" }) };
const observer = globalThis.IntersectionObserver;
let target: HTMLElement;
let instance: ReturnType<typeof mount> | undefined;
let preview: ReturnType<typeof deferred<Preview>>;
let createObjectURL: MockInstance<typeof URL.createObjectURL>;
let revokeObjectURL: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
    for (const dep of Object.values(deps)) dep.mockReset();
    preview = deferred<Preview>();
    deps.listInlayAssets.mockResolvedValue([[id, audio]]);
    deps.getInlayMedia.mockResolvedValue({ type: "image", asset: metadata.asset! });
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
    globalThis.IntersectionObserver = observer;
    vi.restoreAllMocks();
    await changeLanguage("en");
});

async function openExplorer() {
    instance = mount(PlaygroundInlayExplorer, { target });
    await deps.listInlayAssets.mock.results[0].value;
    await tick();
    flushSync();
}

const buttons = (label: string) =>
    [...target.querySelectorAll("button")].filter((button) => button.textContent.trim() === label);

async function openAudioExplorer() {
    await openExplorer();
    buttons(language.preview)[0].click();
    flushSync();
    expect(deps.getInlayAssetBlob).toHaveBeenCalledWith(id);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(target.querySelector("audio")).toBeNull();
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
        await openAudioExplorer();

        await destroyExplorer();
        await resolvePreview();

        expectNoLeakedURLs();
    });

    it("uses the localized delete button and leaves no object URL when a pending preview resolves after confirmed deletion", async () => {
        await changeLanguage("ko");
        const deletion = deferred<void>();
        deps.removeInlayAsset.mockReturnValue(deletion.promise);
        await openAudioExplorer();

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
        expect(target.textContent).not.toContain(audio.name);

        await resolvePreview();

        expect(target.querySelector("audio")).toBeNull();
        expectNoLeakedURLs();
    });

    it("shows a loaded preview and revokes its object URL on destruction", async () => {
        await openAudioExplorer();
        await resolvePreview();

        expect(target.querySelector("audio")?.getAttribute("src")).toBe("blob:preview-1");
        expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(loadedPreview.data);
        expect(revokeObjectURL).not.toHaveBeenCalled();

        await destroyExplorer();

        expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview-1");
    });
});

describe("inlay card media previews", () => {
    const video: InlayResource = { name: "Clip.mp4", type: "video", ext: "mp4" };
    const audioBlob = loadedPreview.data;
    const videoBlob = new Blob(["clip"], { type: "video/mp4" });

    beforeEach(() => {
        globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
    });

    it("asks for thumbnails across a page of images and releases them on unmount", async () => {
        const cards = Array.from({ length: 36 }, (_, i): [string, InlayResource] => [
            String(i),
            { ...metadata, asset: `assets/inlay_${i}.png` },
        ]);
        deps.listInlayAssets.mockResolvedValue(cards);
        deps.getInlayMedia.mockImplementation(async (id) => ({
            type: "image" as const,
            asset: `assets/inlay_${id}.png`,
        }));
        const release = vi.fn();
        deps.holdFileSrc.mockImplementation((path) => ({ src: Promise.resolve(path), release }));
        await openExplorer();
        await tick();
        await tick();

        expect(deps.getInlayAssetBlob).not.toHaveBeenCalled();
        expect(deps.holdFileSrc.mock.calls).toEqual(cards.map(([, image]) => [image.asset, { thumbnailSize: 256 }]));
        expect(target.querySelectorAll("img")).toHaveLength(cards.length);
        expect(target.querySelector("img")?.alt).toBe(metadata.name);
        await destroyExplorer();
        expect(release).toHaveBeenCalledTimes(cards.length);
    });

    it("loads the current image and reads audio and video only after each card's Preview is clicked", async () => {
        const pendingAudio = deferred<Preview>();
        const pendingVideo = deferred<Preview>();
        const release = vi.fn();
        deps.listInlayAssets.mockResolvedValue([
            [id, metadata],
            ["sound", audio],
            ["clip", video],
        ]);
        deps.getInlayMedia.mockResolvedValue({ type: "image", asset: "assets/inlay_updated.png" });
        deps.holdFileSrc.mockReturnValue({ src: Promise.resolve("blob:thumbnail"), release });
        deps.getInlayAssetBlob.mockImplementation((assetId) =>
            assetId === "sound" ? pendingAudio.promise : pendingVideo.promise,
        );
        await openExplorer();
        await tick();
        await tick();

        expect(deps.getInlayAssetBlob).not.toHaveBeenCalled();
        expect(deps.holdFileSrc).toHaveBeenCalledExactlyOnceWith("assets/inlay_updated.png", { thumbnailSize: 256 });
        expect(target.querySelector("img")?.getAttribute("src")).toBe("blob:thumbnail");
        expect(target.querySelector("audio, video")).toBeNull();

        const [playAudio, playVideo] = buttons(language.preview);
        playVideo.click();
        flushSync();
        expect(deps.getInlayAssetBlob.mock.calls).toEqual([["clip"]]);
        await resolvePreview({ ...video, data: videoBlob }, pendingVideo);
        expect(target.querySelector("video")?.getAttribute("src")).toBe("blob:preview-1");
        expect(target.querySelector("audio")).toBeNull();

        playAudio.click();
        flushSync();
        expect(deps.getInlayAssetBlob.mock.calls).toEqual([["clip"], ["sound"]]);
        await resolvePreview({ ...audio, data: audioBlob }, pendingAudio);
        expect(target.querySelector("audio")?.getAttribute("src")).toBe("blob:preview-2");

        buttons(language.playground.inlayDelete)[0].click();
        await deps.alertConfirm.mock.results[0].value;
        await tick();
        expect(deps.removeInlayAsset).toHaveBeenCalledExactlyOnceWith(id);
        await deps.removeInlayAsset.mock.results[0].value;
        await tick();
        expect(target.querySelector("img")).toBeNull();
        expect(release).toHaveBeenCalledOnce();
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

describe("inlay deletion", () => {
    const sounds = ["one", "two", "three"];

    /** Runs the pending promise steps of a deletion whose mocks have all been answered. */
    async function settle() {
        for (let i = 0; i < 10; i++) await tick();
        flushSync();
    }

    beforeEach(async () => {
        deps.listInlayAssets.mockResolvedValue(
            sounds.map((name): [string, InlayResource] => [name, { ...audio, name }]),
        );
        await openExplorer();
    });

    const listed = () => [...target.querySelectorAll("p[title]")].map((name) => name.textContent);
    const card = (name: string) => target.querySelector(`p[title="${name}"]`)!.closest<HTMLElement>(".border")!;
    const checkbox = (name: string) => card(name).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const checkboxes = () => [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const deletedIds = () => deps.removeInlayAsset.mock.calls.map(([assetId]) => assetId);
    const headerButtons = () => [...target.querySelectorAll<HTMLButtonElement>("header button")];

    function click(element: HTMLElement) {
        element.click();
        flushSync();
    }
    const clickIn = (name: string, label: string) =>
        click([...card(name).querySelectorAll("button")].find((button) => button.textContent.trim() === label)!);
    const clickDeleteSelected = () => click(buttons(language.playground.inlayDeleteSelected)[0]);

    it("deletes the inlays selected when the confirmation opened and locks the selection meanwhile", async () => {
        const confirmation = deferred<boolean>();
        deps.alertConfirm.mockReturnValue(confirmation.promise);
        const deletions = { one: deferred<void>(), two: deferred<void>() };
        deps.removeInlayAsset.mockImplementation((assetId) => deletions[assetId as keyof typeof deletions].promise);
        click(checkbox("one"));
        click(checkbox("two"));
        clickDeleteSelected();

        click(checkbox("two"));
        click(checkbox("three"));
        expect(sounds.map((name) => checkbox(name).checked)).toEqual([true, false, true]);
        confirmation.resolve(true);
        await settle();

        expect(headerButtons()).toHaveLength(2);
        expect([...headerButtons(), ...checkboxes()].map((control) => control.disabled)).toEqual(Array(5).fill(true));
        click(checkbox("three"));
        deletions.one.resolve();
        await settle();
        expect(listed()).toEqual(["two", "three"]);
        deletions.two.resolve();
        await settle();

        expect(deletedIds()).toEqual(["one", "two"]);
        expect(listed()).toEqual(["three"]);
        expect([...headerButtons(), ...checkboxes()].map((control) => control.disabled)).toEqual(Array(3).fill(false));
    });

    it("reports a failed deletion in a batch, keeps that inlay and its preview, and deletes the rest", async () => {
        const failure = new Error("two is locked");
        deps.removeInlayAsset.mockImplementation(async (assetId) => {
            if (assetId === "two") throw failure;
        });
        clickIn("two", language.preview);
        click(buttons(language.playground.inlaySelectAll)[0]);
        clickDeleteSelected();
        await settle();

        expect(deps.alertError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(deletedIds()).toEqual(sounds);
        expect(listed()).toEqual(["two"]);
        await resolvePreview();
        expect(card("two").querySelector("audio")?.getAttribute("src")).toBe("blob:preview-1");
        expect(revokeObjectURL).not.toHaveBeenCalled();
    });

    it("reports a failed single deletion and still loads the preview of the kept inlay", async () => {
        const failure = new Error("two is locked");
        deps.removeInlayAsset.mockRejectedValue(failure);
        clickIn("two", language.playground.inlayDelete);
        await settle();

        expect(deps.alertError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(listed()).toEqual(sounds);
        clickIn("two", language.preview);
        await resolvePreview();
        expect(card("two").querySelector("audio")?.getAttribute("src")).toBe("blob:preview-1");
    });
});

describe("inlay creation dates", () => {
    it.each([1_700_000_000_000, 0, undefined])("renders the creation date for %s", async (created) => {
        await changeLanguage("ko");
        deps.listInlayAssets.mockResolvedValue([[id, created === undefined ? metadata : { ...metadata, created }]]);
        await openExplorer();

        const label = created === undefined ? language.playground.inlayUnknownDate : new Date(created).toLocaleString();
        expect(target.textContent).toContain(label);
    });
});
