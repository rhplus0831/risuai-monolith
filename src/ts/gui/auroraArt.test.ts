import { afterEach, describe, expect, it, vi } from "vitest";
import { createRng, halftoneRadius, mistFade, startAuroraArt } from "./auroraArt";

describe("createRng", () => {
    it("repeats the same sequence for the same seed", () => {
        const a = createRng(42);
        const b = createRng(42);
        const first = Array.from({ length: 8 }, a);
        expect(Array.from({ length: 8 }, b)).toEqual(first);
        expect(Array.from({ length: 8 }, createRng(43))).not.toEqual(first);
    });

    it("stays within [0, 1)", () => {
        const rng = createRng(7);
        for (let i = 0; i < 1000; i++) {
            const value = rng();
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(1);
        }
    });
});

describe("halftoneRadius", () => {
    it("drops dots too faint to see", () => {
        expect(halftoneRadius(0, 6)).toBe(0);
        expect(halftoneRadius(0.02, 6)).toBe(0);
        expect(halftoneRadius(-1, 6)).toBe(0);
    });

    it("grows with coverage and keeps dots inside their cell", () => {
        let last = 0;
        for (let c = 0.05; c <= 1; c += 0.05) {
            const r = halftoneRadius(c, 6);
            expect(r).toBeGreaterThan(last);
            expect(r).toBeLessThan(6);
            last = r;
        }
        expect(halftoneRadius(3, 6)).toBe(halftoneRadius(1, 6));
    });
});

describe("mistFade", () => {
    it("is solid at the top and gone at the bottom", () => {
        expect(mistFade(0)).toBe(1);
        expect(mistFade(0.1)).toBe(1);
        expect(mistFade(1)).toBe(0);
    });

    it("fades monotonically in between", () => {
        let last = 1;
        for (let y = 0.25; y < 0.9; y += 0.05) {
            const value = mistFade(y);
            expect(value).toBeLessThan(last);
            last = value;
        }
    });
});

describe("startAuroraArt", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        document.documentElement.style.removeProperty("--risu-aurora-art");
        document.documentElement.style.removeProperty("--risu-aurora-art-size");
    });

    it("redraws when devicePixelRatio changes without a resize event and cleans up listeners", () => {
        vi.useFakeTimers();
        let ratio = 1;
        Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => ratio });

        const queries: { media: string; listener: (() => void) | undefined; remove: ReturnType<typeof vi.fn> }[] = [];
        vi.spyOn(window, "matchMedia").mockImplementation((media) => {
            const entry = { media, listener: undefined as (() => void) | undefined, remove: vi.fn() };
            queries.push(entry);
            return {
                matches: true,
                media,
                addEventListener: (_type: string, cb: () => void) => {
                    entry.listener = cb;
                },
                removeEventListener: (_type: string, cb: () => void) => {
                    entry.remove(cb);
                    if (entry.listener === cb) entry.listener = undefined;
                },
            } as unknown as MediaQueryList;
        });

        let blobCount = 0;
        const createdUrls: string[] = [];
        const revokedUrls: string[] = [];
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
        vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
            cb(new Blob([`png-${++blobCount}`], { type: "image/png" }));
        });
        vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
            const url = `blob:aurora-${createdUrls.length + 1}`;
            createdUrls.push(url);
            return url;
        });
        vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
            revokedUrls.push(String(url));
        });

        const stop = startAuroraArt(true);
        expect(createdUrls).toEqual(["blob:aurora-1"]);
        expect(queries.map((q) => q.media)).toEqual(["(resolution: 1dppx)"]);
        expect(document.documentElement.style.getPropertyValue("--risu-aurora-art")).toBe('url("blob:aurora-1")');

        // Simulate moving to a 2x display without changing window dimensions or firing resize.
        ratio = 2;
        queries[0].listener?.();
        expect(queries.map((q) => q.media)).toEqual(["(resolution: 1dppx)", "(resolution: 2dppx)"]);
        vi.advanceTimersByTime(250);

        expect(createdUrls).toEqual(["blob:aurora-1", "blob:aurora-2"]);
        expect(revokedUrls).toEqual(["blob:aurora-1"]);
        expect(document.documentElement.style.getPropertyValue("--risu-aurora-art")).toBe('url("blob:aurora-2")');

        stop();
        expect(queries[1].remove).toHaveBeenCalledTimes(1);
        expect(revokedUrls).toEqual(["blob:aurora-1", "blob:aurora-2"]);
        expect(document.documentElement.style.getPropertyValue("--risu-aurora-art")).toBe("");
        expect(document.documentElement.style.getPropertyValue("--risu-aurora-art-size")).toBe("");
    });

    it("handles missing matchMedia and canvas toBlob without throwing", () => {
        const origMatchMedia = window.matchMedia;
        const origToBlob = HTMLCanvasElement.prototype.toBlob;
        Object.defineProperty(window, "matchMedia", { configurable: true, value: undefined });
        Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", { configurable: true, value: undefined });
        try {
            const stop = startAuroraArt(false);
            stop();
            expect(document.documentElement.style.getPropertyValue("--risu-aurora-art")).toBe("");
        } finally {
            Object.defineProperty(window, "matchMedia", { configurable: true, value: origMatchMedia });
            Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", { configurable: true, value: origToBlob });
        }
    });
});
