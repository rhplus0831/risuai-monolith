import { Buffer } from "buffer";
import { resourceToDataURL } from "html-to-image/lib/dataurl.js";
import { SCREENSHOT_CAPTURE_OPTIONS } from "src/lib/ChatScreens/screenshotCapture";
import { withFileSrcFetch } from "./globalApi.svelte";
import { clearHtmlToImageResourceCache } from "./process/files/htmlToImageDataUrl";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
    clearHtmlToImageResourceCache();
    vi.unstubAllGlobals();
});

it("fetches and embeds the original and each thumbnail size separately after a thumbnail capture", async () => {
    const asset = `https://app.test/api/asset/${Buffer.from("assets/screenshot-cache-portrait.png", "utf8").toString("hex")}`;
    const images = [
        { url: `${asset}?w=512`, bytes: "thumbnail 512 bytes", contentType: "image/webp" },
        { url: asset, bytes: "original bytes", contentType: "image/png" },
        { url: `${asset}?w=256`, bytes: "thumbnail 256 bytes", contentType: "image/webp" },
    ];
    const requestedUrls: string[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async (input) => {
            const url = String(input);
            requestedUrls.push(url);
            const image = images.find((image) => image.url === url);
            if (!image) throw new Error(`Unexpected asset URL: ${url}`);
            return new Response(image.bytes, { headers: { "Content-Type": image.contentType } });
        }),
    );

    for (const image of images) {
        const embedded = await resourceToDataURL(image.url, "", SCREENSHOT_CAPTURE_OPTIONS);
        expect.soft(embedded).toBe(`data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`);
    }
    expect(requestedUrls).toEqual(expect.arrayContaining(images.map((image) => image.url)));
});

const resource = (id: string | number) => `https://app.test/resource-${id}.png`;
const embed = (id: string | number) => resourceToDataURL(resource(id), "image/png", SCREENSHOT_CAPTURE_OPTIONS);

it.each([
    { count: 256, length: 4 },
    { count: 2, length: 4 * 1024 * 1024 - 128 },
])("evicts the least recently used resource past $count entries of $length characters", async ({ count, length }) => {
    // Synthesize the encoded payload without allocating or encoding large image fixtures.
    const encoded = "A".repeat(length);
    vi.stubGlobal(
        "FileReader",
        class {
            result = `data:image/png;base64,${encoded}`;
            onloadend?: () => void;
            readAsDataURL() {
                this.onloadend?.();
            }
        },
    );
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("image"));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < count; i++) await embed(i);
    await embed(0);
    expect(fetch).toHaveBeenCalledTimes(count);
    await embed(count);
    fetch.mockClear();

    await embed(0);
    await embed(count);
    expect(fetch).not.toHaveBeenCalled();
    await embed(1);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([resource(1)]);
});

it.each(["clear", "capture completes", "capture aborts"])(
    "clears cached resources and discards older in-flight results when %s",
    async (end) => {
        let resolveLate!: (response: Response) => void;
        const late = new Promise<Response>((resolve) => {
            resolveLate = resolve;
        });
        const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("fresh"));
        vi.stubGlobal("fetch", fetch);
        let pending!: Promise<string>;
        const start = async () => {
            await embed("cached");
            fetch.mockReturnValueOnce(late);
            pending = embed("pending");
        };
        if (end === "clear") {
            await start();
            clearHtmlToImageResourceCache();
        } else if (end === "capture completes") {
            await withFileSrcFetch(start);
        } else {
            const controller = new AbortController();
            const capture = withFileSrcFetch(async () => {
                await start();
                controller.abort();
                controller.signal.throwIfAborted();
            });
            await expect(capture).rejects.toMatchObject({ name: "AbortError" });
        }

        resolveLate(new Response("old"));
        expect(await pending).toBe("data:image/png;base64,b2xk");
        fetch.mockClear();
        expect(await embed("cached")).toBe("data:image/png;base64,ZnJlc2g=");
        expect(await embed("pending")).toBe("data:image/png;base64,ZnJlc2g=");
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([resource("cached"), resource("pending")]);
    },
);
