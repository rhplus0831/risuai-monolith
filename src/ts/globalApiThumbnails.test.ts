// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./storage/assetClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./storage/assetClient")>()),
    readAsset: vi.fn(),
}));
vi.mock("./alert", async () => (await import("./tests/alertMock")).createAlertMock());
vi.mock("./storage/serverAuth", async () => (await import("./storage/tests/serverAuthMock")).createServerAuthMock());

let api: typeof import("./globalApi.svelte");
let getCharImage: typeof import("./characters").getCharImage;
let assets: typeof import("./storage/assetClient");
let authFetch: ReturnType<typeof vi.mocked<typeof import("./storage/serverAuth").authFetch>>;
let records: typeof import("./storage/records.svelte");

beforeAll(async () => {
    api = await import("./globalApi.svelte");
    ({ getCharImage } = await import("./characters"));
    assets = await import("./storage/assetClient");
    authFetch = vi.mocked((await import("./storage/serverAuth")).authFetch);
    records = await import("./storage/records.svelte");
});

const worker: { controller: object | null } = { controller: {} };
const originalNavigator = globalThis.navigator;
const originalFetch = globalThis.fetch;
const originalCaches = globalThis.caches;
const fetchMock = vi.fn();
const openCache = vi.fn();
let create: ReturnType<typeof vi.spyOn>;
let revoke: ReturnType<typeof vi.spyOn>;
let serial = 0;
const path = () => `assets/thumbnail-${++serial}.png`;
const directUrl = (loc: string) => `/api/asset/${Buffer.from(loc, "utf8").toString("hex")}`;
const variantUrl = (loc: string, size: 256 | 512) => `${directUrl(loc)}?w=${size}&v=2`;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    worker.controller = {};
    authFetch.mockReset().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("navigator", { serviceWorker: worker });
    vi.stubGlobal("fetch", fetchMock.mockReset().mockRejectedValue(new Error("worker unavailable")));
    vi.stubGlobal("caches", { open: openCache.mockReset().mockRejectedValue(new Error("cache unavailable")) });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    create = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:thumbnail-${++serial}`);
    revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.mocked(assets.readAsset)
        .mockReset()
        .mockResolvedValue(Buffer.from([1, 2, 3]));
    records.applyRaw("ui", { hideAllImages: false });
    api.setUsingSw(true);
    api.setDirectAssets(true);
});

afterEach(() => {
    api.invalidateWorkerFileSources();
    api.setUsingSw(false);
    api.setDirectAssets(false);
    records.applyRaw("ui", undefined);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.stubGlobal("navigator", originalNavigator);
    vi.stubGlobal("fetch", originalFetch);
    vi.stubGlobal("caches", originalCaches);
});

describe("direct asset element recovery", () => {
    it("leaves a failed direct image alone while direct assets are usable", async () => {
        const loc = path();
        const image = document.createElement("img");
        const src = await api.getFileSrc(loc);
        image.setAttribute("src", src);
        let attempt: Promise<boolean> | undefined;
        image.addEventListener("error", () => {
            attempt = api.recoverDirectAssetElement(image);
        });
        image.dispatchEvent(new Event("error"));
        expect(await attempt).toBe(false);
        expect(image.getAttribute("src")).toBe(src);
        expect(assets.readAsset).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(openCache).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it("recovers a source once after capability loss and reloads its media parent", async () => {
        const loc = path();
        const video = document.createElement("video");
        const source = document.createElement("source");
        video.append(source);
        source.setAttribute("src", await api.getFileSrc(loc));
        const load = vi.spyOn(video, "load").mockImplementation(() => {});
        const attempts: Promise<boolean>[] = [];
        video.addEventListener(
            "error",
            (event) => {
                attempts.push(api.recoverDirectAssetElement(event.target));
            },
            true,
        );
        api.setDirectAssets(false);
        source.dispatchEvent(new Event("error"));
        source.dispatchEvent(new Event("error"));
        expect(await Promise.all(attempts)).toEqual([true, false]);
        expect(source.getAttribute("src")).toMatch(/^blob:thumbnail-/);
        expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
        expect(create).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledTimes(1);
        source.dispatchEvent(new Event("error"));
        expect(await attempts[2]).toBe(false);
        expect(assets.readAsset).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("keeps a newer image source when the fallback read finishes late", async () => {
        const loc = path();
        const image = document.createElement("img");
        image.setAttribute("src", await api.getThumbSrc(loc, 256));
        let finish!: (bytes: Buffer) => void;
        vi.mocked(assets.readAsset).mockReturnValueOnce(
            new Promise<Buffer>((resolve) => {
                finish = resolve;
            }),
        );
        worker.controller = null;
        const attempt = api.recoverDirectAssetElement(image);
        image.setAttribute("src", "/newer-image.png");
        finish(Buffer.from([1, 2, 3]));
        expect(await attempt).toBe(false);
        expect(image.getAttribute("src")).toBe("/newer-image.png");
        expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
    });
});

describe("thumbnail sources", () => {
    it("shares the signed variant request and cached blob when the page has no worker controller", async () => {
        worker.controller = null;
        const loc = path();
        let answer!: (response: Response) => void;
        const variant = new Promise<Response>((resolve) => (answer = resolve));
        authFetch.mockReturnValueOnce(variant);

        const first = api.getThumbSrc(loc, 256);
        const second = api.getThumbSrc(loc, 256);
        expect(authFetch).toHaveBeenCalledExactlyOnceWith(variantUrl(loc, 256), { mode: "same-origin" });
        answer(new Response(new Blob(["webp"], { type: "image/webp" })));
        const src = await first;
        expect(src).toMatch(/^blob:thumbnail-/);
        expect(await second).toBe(src);
        expect(await api.getThumbSrc(loc, 256)).toBe(src);
        expect(authFetch).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledTimes(1);
        expect(assets.readAsset).not.toHaveBeenCalled();
    });

    it("uses the original file if the signed variant fails", async () => {
        worker.controller = null;
        const loc = path();
        authFetch.mockRejectedValueOnce(new Error("variant unavailable"));
        const thumb = await api.getThumbSrc(loc, 512);
        expect(thumb).toMatch(/^blob:thumbnail-/);
        expect(await api.getFileSrc(loc)).toBe(thumb);
        expect(await api.getThumbSrc(loc, 512)).toBe(thumb);
        expect(authFetch.mock.calls).toEqual([
            [variantUrl(loc, 512), { mode: "same-origin" }],
            [variantUrl(loc, 512), { mode: "same-origin" }],
        ]);
        expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
    });

    it("retries the variant after an empty original fallback", async () => {
        worker.controller = null;
        const loc = path();
        vi.mocked(assets.readAsset).mockResolvedValueOnce(Buffer.alloc(0));
        expect(await api.getThumbSrc(loc, 256)).toBe("");

        authFetch.mockResolvedValueOnce(new Response(new Blob(["webp"], { type: "image/webp" })));
        expect(await api.getThumbSrc(loc, 256)).toMatch(/^blob:thumbnail-/);
        expect(authFetch.mock.calls.map(([url]) => url)).toEqual([variantUrl(loc, 256), variantUrl(loc, 256)]);
        expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
    });

    it("requests a fresh variant when the original fallback blob has been revoked", async () => {
        worker.controller = null;
        const loc = path();
        const original = await api.getThumbSrc(loc, 256);
        expect(original).toMatch(/^blob:/);
        for (let i = 0; i < 256; i++) await api.getFileSrc(path());
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).toHaveBeenCalledWith(original);

        authFetch.mockResolvedValueOnce(new Response(new Blob(["webp"], { type: "image/webp" })));
        const recovered = await api.getThumbSrc(loc, 256);
        expect(recovered).toMatch(/^blob:/);
        expect(recovered).not.toBe(original);
        expect(authFetch.mock.calls.map(([url]) => url)).toEqual([variantUrl(loc, 256), variantUrl(loc, 256)]);
    });

    it("revokes the least recently used variant when the 257th thumbnail is loaded", async () => {
        worker.controller = null;
        authFetch.mockImplementation(async () => new Response(new Blob(["webp"], { type: "image/webp" })));
        const first = path();
        const second = path();
        const firstUrl = await api.getThumbSrc(first, 256);
        const secondUrl = await api.getThumbSrc(second, 256);
        for (let i = 2; i < 256; i++) await api.getThumbSrc(path(), 256);
        expect(revoke).not.toHaveBeenCalled();

        expect(await api.getThumbSrc(first, 256)).toBe(firstUrl);
        await api.getThumbSrc(path(), 256);
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).toHaveBeenCalledExactlyOnceWith(secondUrl);
        expect(await api.getThumbSrc(first, 256)).toBe(firstUrl);
        expect(await api.getThumbSrc(second, 256)).not.toBe(secondUrl);
        expect(assets.readAsset).not.toHaveBeenCalled();
    });

    it("resolves direct variants and empty paths immediately without I/O, allocation, or a retained pin", async () => {
        const loc = "assets/한글 image.png";
        const resolved = vi.fn();
        for (const size of [256, 512] as const) {
            void api.getThumbSrc(loc, size).then((src) => resolved(size, src));
        }
        void api.getThumbSrc("", 256).then((src) => resolved("empty", src));
        await Promise.resolve();
        expect(resolved.mock.calls).toEqual([
            [256, variantUrl(loc, 256)],
            [512, variantUrl(loc, 512)],
            ["empty", ""],
        ]);
        expect(assets.readAsset).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(openCache).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();

        // A subsequent fallback hold of the same path must still be releasable.
        api.setUsingSw(false);
        const held = api.holdFileSrc(loc);
        const src = await held.src;
        expect(src).toMatch(/^blob:/);
        expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
        held.release();
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).toHaveBeenCalledExactlyOnceWith(src);
    });

    it.each(["capability is absent", "worker use is off"])(
        "shares getFileSrc's promise and original load when the %s",
        async (missing) => {
            if (missing === "capability is absent") api.setDirectAssets(false);
            if (missing === "worker use is off") api.setUsingSw(false);

            const loc = path();
            let finish!: (bytes: Buffer) => void;
            const loading = new Promise<Buffer>((resolve) => {
                finish = resolve;
            });
            vi.mocked(assets.readAsset).mockReturnValueOnce(loading);
            const thumbnail = api.getThumbSrc(loc, 256);
            expect(thumbnail).toBe(api.getFileSrc(loc));
            expect(api.getThumbSrc(loc, 512)).toBe(thumbnail);
            finish(Buffer.from([1, 2, 3]));
            const src = await thumbnail;
            expect(src).toMatch(/^blob:/);
            expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
            expect(create).toHaveBeenCalledTimes(1);
            expect(await api.getFileSrc(loc)).toBe(src);

            // Only the thumbnail call pins this second path; getFileSrc cannot mask a missing pin.
            const pinnedPath = path();
            const held = api.holdFileSrc(pinnedPath);
            const pinned = api.getThumbSrc(pinnedPath, 256);
            expect(pinned).toBe(held.src);
            const pinnedUrl = await pinned;
            held.release();
            await vi.advanceTimersByTimeAsync(100);
            expect(revoke).not.toHaveBeenCalledWith(pinnedUrl);
            expect(api.getFileSrc(pinnedPath)).toBe(pinned);
            expect(assets.readAsset).toHaveBeenCalledTimes(2);
            expect(create).toHaveBeenCalledTimes(2);
        },
    );

    it("does not evict pending thumbnail requests before they settle when more than 256 load concurrently", async () => {
        worker.controller = null;
        const answers: Array<(response: Response) => void> = [];
        authFetch.mockImplementation(
            () =>
                new Promise<Response>((resolve) => {
                    answers.push(resolve);
                }),
        );
        const paths = Array.from({ length: 260 }, () => path());
        const pending = paths.map((loc) => api.getThumbSrc(loc, 256));
        expect(answers).toHaveLength(260);
        const repeated = api.getThumbSrc(paths[0], 256);
        expect(authFetch).toHaveBeenCalledTimes(260);
        for (const answer of answers) {
            answer(new Response(new Blob(["webp"], { type: "image/webp" })));
        }
        const urls = await Promise.all(pending);
        expect(await repeated).toBe(urls[0]);
        expect(urls.every((u) => u.startsWith("blob:thumbnail-"))).toBe(true);
        // Evicted URLs stay valid until consumers receive them, then revoke after grace.
        expect(revoke).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(100);
        expect(revoke).toHaveBeenCalledTimes(4);
        authFetch.mockClear();
        await api.getThumbSrc(paths[259], 256);
        expect(authFetch).not.toHaveBeenCalled();
        authFetch.mockResolvedValueOnce(new Response(new Blob(["webp"], { type: "image/webp" })));
        await api.getThumbSrc(paths[0], 256);
        expect(authFetch).toHaveBeenCalledTimes(1);
    });
});

describe("thumbnail holds", () => {
    it("holds a direct thumbnail URL without a fetch or an object URL", async () => {
        const loc = path();
        const held = api.holdFileSrc(loc, { thumbnailSize: 256 });
        expect(await held.src).toBe(variantUrl(loc, 256));
        expect(await held.src).toBe(await api.getThumbSrc(loc, 256));
        held.release();

        expect(authFetch).not.toHaveBeenCalled();
        expect(assets.readAsset).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(revoke).not.toHaveBeenCalled();
    });

    it("holds the original without a signed thumbnail request on a workerless page", async () => {
        worker.controller = null;
        authFetch.mockImplementation(async () => new Response(new Blob(["webp"], { type: "image/webp" })));
        const loc = path();
        const held = api.holdFileSrc(loc, { thumbnailSize: 256 });

        try {
            expect(await held.src).toMatch(/^blob:thumbnail-/);
            expect(authFetch).not.toHaveBeenCalled();
            expect(assets.readAsset).toHaveBeenCalledExactlyOnceWith(loc);
            expect(await api.getFileSrc(loc)).toBe(await held.src);
        } finally {
            held.release();
        }
    });
});

describe("character image thumbnails", () => {
    const types = ["plain", "css", "contain", "lgcss"] as const;

    it("uses the requested variant in every output form and the original URL when thumb is omitted", async () => {
        const loc = path();
        for (const thumb of [undefined, 256, 512] as const) {
            const expected = thumb === undefined ? directUrl(loc) : variantUrl(loc, thumb);
            for (const type of types) {
                const image = await getCharImage(loc, type, thumb);
                if (type === "plain") expect(image).toBe(expected);
                else expect(image).toContain(`url("${expected}")`);
            }
        }
        expect(assets.readAsset).not.toHaveBeenCalled();
    });

    it("keeps hidden-image placeholders with and without a thumbnail", async () => {
        records.applyRaw("ui", { hideAllImages: true });
        for (const thumb of [undefined, 256, 512] as const) {
            for (const loc of [path(), ""]) {
                for (const type of types) {
                    expect(await getCharImage(loc, type, thumb)).toBe(type === "plain" ? "/none.webp" : "");
                }
            }
        }
        expect(assets.readAsset).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("keeps empty-path results with and without a thumbnail", async () => {
        for (const thumb of [undefined, 256, 512] as const) {
            for (const type of types) {
                expect(await getCharImage("", type, thumb)).toBe(type === "css" ? "" : null);
            }
        }
        expect(assets.readAsset).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
