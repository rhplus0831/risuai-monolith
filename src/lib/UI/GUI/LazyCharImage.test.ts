// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewObserver } from "../tests/previewObserver";
import { reactiveProps } from "../tests/reactiveProps.svelte";

// The lazy character icon the long lists use: `getCharImage` runs only once the wrapper nears the
// viewport, for the path it was seen with; until then the icon is given a promise that never
// settles, so its `{#await}` (`LazyCharImageFixture.svelte`) stays on the loading placeholder. The
// list-level check over a real list: `src/lib/Mobile/MobileCharacters.test.ts`.

const getCharImage = vi.fn(async (path: string, type: string, _thumb?: 256 | 512) => `${type}:${path}`);
vi.mock("src/ts/characters", () => ({
    getCharImage: (path: string, type: string, thumb?: 256 | 512) => getCharImage(path, type, thumb),
}));

import LazyCharImageFixture from "../tests/LazyCharImageFixture.svelte";

let target: HTMLElement;
let instance: ReturnType<typeof mount> | null = null;

function render(path: string, thumb?: 256 | 512) {
    const props = reactiveProps({ path, thumb, type: "css" as const, class: "shrink-0" });
    instance = mount(LazyCharImageFixture, { target, props });
    flushSync();
    return props;
}

const shown = () => target.querySelector(".icon")?.textContent ?? null;
const settle = async () => {
    for (let i = 0; i < 3; i++) {
        await Promise.resolve();
        flushSync();
    }
};

beforeEach(() => {
    getCharImage.mockClear();
    PreviewObserver.install();
    target = document.createElement("div");
    document.body.appendChild(target);
});

afterEach(async () => {
    if (instance) {
        await unmount(instance);
        instance = null;
    }
    target.remove();
    vi.unstubAllGlobals();
});

describe("LazyCharImage", () => {
    it("keeps an off-screen icon on its placeholder without calling getCharImage", async () => {
        render("assets/a.png");
        PreviewObserver.report(false);
        await settle();
        expect(getCharImage).not.toHaveBeenCalled();
        expect(shown()).toBe("pending");
        expect(target.firstElementChild?.className).toBe("shrink-0");
        expect(PreviewObserver.live).toHaveLength(1);
        expect(PreviewObserver.live[0].options).toEqual({ rootMargin: "200px" });
    });

    it("calls getCharImage once the wrapper nears the viewport and renders its result", async () => {
        render("assets/a.png");
        PreviewObserver.report(true);
        await settle();
        expect(getCharImage.mock.calls).toEqual([["assets/a.png", "css", undefined]]);
        expect(shown()).toBe("css:assets/a.png");
        expect(PreviewObserver.live).toHaveLength(0);
    });

    it("forwards the thumbnail size through the fixture once the icon is visible", async () => {
        render("assets/thumbnail.png", 256);
        expect(getCharImage).not.toHaveBeenCalled();
        PreviewObserver.report(true);
        await settle();
        expect(getCharImage).toHaveBeenCalledExactlyOnceWith("assets/thumbnail.png", "css", 256);
        expect(shown()).toBe("css:assets/thumbnail.png");
    });

    it("waits to be seen again after its path changes, back on the placeholder", async () => {
        const props = render("assets/a.png");
        PreviewObserver.report(true);
        await settle();

        props.path = "assets/b.png";
        flushSync();
        await settle();
        expect(shown()).toBe("pending");
        expect(getCharImage.mock.calls).toEqual([["assets/a.png", "css", undefined]]);

        PreviewObserver.report(true);
        await settle();
        expect(getCharImage.mock.calls).toEqual([
            ["assets/a.png", "css", undefined],
            ["assets/b.png", "css", undefined],
        ]);
        expect(shown()).toBe("css:assets/b.png");
    });

    it("loads at once where there is no IntersectionObserver", async () => {
        vi.stubGlobal("IntersectionObserver", undefined);
        render("assets/a.png");
        await settle();
        expect(getCharImage.mock.calls).toEqual([["assets/a.png", "css", undefined]]);
        expect(shown()).toBe("css:assets/a.png");
    });

    it("stops observing when unmounted before it is seen", async () => {
        render("assets/a.png");
        expect(PreviewObserver.live).toHaveLength(1);
        await unmount(instance!);
        instance = null;
        expect(PreviewObserver.live).toHaveLength(0);
        expect(getCharImage).not.toHaveBeenCalled();
    });
});
