// @vitest-environment happy-dom
import { createRawSnippet, flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewObserver } from "../tests/previewObserver";
import { reactiveProps } from "../tests/reactiveProps.svelte";

const holds = vi.hoisted(() => vi.fn<typeof import("src/ts/globalApi.svelte").holdFileSrc>());
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ holdFileSrc: holds }),
);
import LazyFileSrc from "./LazyFileSrc.svelte";

const preview = createRawSnippet((src: () => string) => ({ render: () => `<img src="${src()}">` }));
let target: HTMLElement;
let instance: ReturnType<typeof mount> | null;
const shown = () => target.querySelector("img")?.getAttribute("src") ?? null;

function render(path: string, thumbnailSize?: 256 | 512) {
    const props = reactiveProps({ path, children: preview, class: "w-16 h-16", thumbnailSize });
    instance = mount(LazyFileSrc, { target, props });
    flushSync();
    return props;
}

async function remove() {
    if (instance) await unmount(instance);
    instance = null;
}

function nextHold(src: string | Promise<string>) {
    const release = vi.fn();
    holds.mockReturnValueOnce({ src: Promise.resolve(src), release });
    return release;
}

function pendingHold() {
    let resolve!: (url: string) => void;
    const release = nextHold(new Promise<string>((done) => (resolve = done)));
    return { resolve, release };
}

beforeEach(() => {
    holds.mockReset();
    PreviewObserver.install();
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    await remove();
    target.remove();
    vi.unstubAllGlobals();
});

describe("LazyFileSrc", () => {
    it("holds each path only when visible and releases it on replacement or unmount", async () => {
        const releaseA = nextHold("blob:a");
        const releaseB = nextHold("blob:b");
        const props = render("assets/a.png");
        PreviewObserver.report(false);
        expect(holds).not.toHaveBeenCalled();
        expect(shown()).toBeNull();
        expect(target.firstElementChild?.className).toBe("w-16 h-16");
        expect(PreviewObserver.live[0].options).toMatchObject({ rootMargin: "200px" });

        PreviewObserver.report(true);
        await tick();
        expect(PreviewObserver.live).toHaveLength(0);
        expect(shown()).toBe("blob:a");
        expect(releaseA).not.toHaveBeenCalled();

        props.path = "assets/b.png";
        flushSync();
        expect(releaseA).toHaveBeenCalledOnce();
        expect(shown()).toBeNull();
        expect(holds.mock.calls.map(([path]) => path)).toEqual(["assets/a.png"]);
        PreviewObserver.report(true);
        await tick();
        expect(shown()).toBe("blob:b");
        expect(holds.mock.calls.map(([path]) => path)).toEqual(["assets/a.png", "assets/b.png"]);

        await remove();
        expect(releaseA).toHaveBeenCalledOnce();
        expect(releaseB).toHaveBeenCalledOnce();
    });

    it("releases a pending hold on replacement and ignores its answer after the new preview loads", async () => {
        const old = pendingHold();
        const releaseNew = nextHold("blob:new");
        const props = render("assets/old.png");
        PreviewObserver.report(true);
        props.path = "assets/new.png";
        flushSync();
        expect(old.release).toHaveBeenCalledOnce();
        PreviewObserver.report(true);
        await tick();
        expect(shown()).toBe("blob:new");

        old.resolve("blob:old");
        await tick();
        expect(shown()).toBe("blob:new");
        expect(old.release).toHaveBeenCalledOnce();
        expect(releaseNew).not.toHaveBeenCalled();
    });

    it("releases an unresolved hold on unmount and ignores its late result", async () => {
        const pending = pendingHold();
        render("assets/a.png");
        PreviewObserver.report(true);
        expect(pending.release).not.toHaveBeenCalled();
        await remove();
        expect(pending.release).toHaveBeenCalledOnce();

        pending.resolve("blob:a");
        await tick();
        expect(shown()).toBeNull();
        expect(pending.release).toHaveBeenCalledOnce();
    });

    it("renders no preview when a failed read returns an empty source", async () => {
        nextHold("");
        render("missing.png");
        PreviewObserver.report(true);
        await tick();
        expect(holds).toHaveBeenCalledOnce();
        expect(shown()).toBeNull();
    });

    it("loads at once without IntersectionObserver", async () => {
        vi.stubGlobal("IntersectionObserver", undefined);
        nextHold("/sw/img/a.png");
        render("a.png");
        await tick();
        expect(holds.mock.calls.map(([path]) => path)).toEqual(["a.png"]);
        expect(shown()).toBe("/sw/img/a.png");
    });

    it("stops observing when unmounted before it is seen", async () => {
        render("a.png");
        expect(PreviewObserver.live).toHaveLength(1);
        await remove();
        expect(PreviewObserver.live).toHaveLength(0);
        expect(holds).not.toHaveBeenCalled();
    });

    it("passes the requested thumbnail size to the visible preview hold", async () => {
        const path = "assets/preview.png";
        const src = `/api/asset/${Buffer.from(path).toString("hex")}?w=256&v=2`;
        nextHold(src);
        render(path, 256);
        PreviewObserver.report(true);
        await tick();
        expect(holds).toHaveBeenCalledExactlyOnceWith(path, { thumbnailSize: 256 });
        expect(shown()).toBe(src);
    });
});
