import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
    composeScreenshot,
    MAX_EXPORT_PIXELS,
    MAX_EXPORT_SIDE,
    measureScreenshotRow,
    planScreenshotPages,
    untilAborted,
} from "./screenshotExport";

const baseName = "chat-11111111-2222-4333-8444-555555555555";
const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
const row = (id: string, width: number, height: number) => ({ id, width, height, scaledDown: false, pixelRatio: 1 });
type Row = ReturnType<typeof row>;

function screenshotRow(width: number, height: number) {
    const node = document.createElement("div");
    Object.defineProperties(node, { clientWidth: { value: width }, clientHeight: { value: height } });
    return node;
}

// happy-dom has no 2D context. Record allocations, draws and releases without allocating pixel buffers.
class FakeCanvas {
    readonly widthAssignments: number[] = [];
    readonly heightAssignments: number[] = [];
    readonly fillStyles: string[] = [];
    readonly context = {
        fillStyle: "",
        fillRect: vi.fn(() => {
            this.fillStyles.push(this.context.fillStyle);
        }),
        drawImage: vi.fn((source: HTMLCanvasElement, ..._coordinates: number[]) => {
            const captured = source as unknown as FakeCanvas;
            expect(captured.width).toBeGreaterThan(0);
            expect(captured.height).toBeGreaterThan(0);
            this.events.push(`draw:${captured.id}`);
        }),
    };
    readonly getContext = vi.fn((kind: string) => (kind === "2d" ? this.context : null));
    readonly toBlob = vi.fn((callback: BlobCallback, _type?: string) => {
        this.events.push(`encode:${this.id}`);
        callback(this.blob);
    });

    constructor(
        readonly id: string,
        readonly events: string[],
        private currentWidth = 300,
        private currentHeight = 150,
        readonly blob: Blob | null = png(),
    ) {}

    get width() {
        return this.currentWidth;
    }
    set width(value: number) {
        this.widthAssignments.push(value);
        this.events.push(`${this.id}.width=${value}`);
        this.currentWidth = value;
    }
    get height() {
        return this.currentHeight;
    }
    set height(value: number) {
        this.heightAssignments.push(value);
        this.events.push(`${this.id}.height=${value}`);
        this.currentHeight = value;
    }
    get element() {
        return this as unknown as HTMLCanvasElement;
    }
}

function exportIO(blobs: (Blob | null)[] = [png()]) {
    const events: string[] = [];
    const sources: FakeCanvas[] = [];
    const canvases: FakeCanvas[] = [];
    return {
        events,
        sources,
        canvases,
        capture: vi.fn(async (row: Row) => {
            expect(sources.filter((source) => source.width !== 0 || source.height !== 0)).toEqual([]);
            events.push(`capture:${row.id}`);
            const source = new FakeCanvas(row.id, events, row.width, row.height);
            sources.push(source);
            return source.element;
        }),
        createCanvas: () => {
            const canvas = new FakeCanvas(`page-${canvases.length + 1}`, events, 300, 150, blobs[canvases.length]);
            canvases.push(canvas);
            return canvas.element;
        },
        download: vi.fn(async (_name: string, _blob: Blob) => {}),
        background: "#282a36",
    };
}

let downloadFile: typeof import("src/ts/globalApi.svelte").downloadFile;
beforeAll(async () => {
    ({ downloadFile } = await import("src/ts/globalApi.svelte"));
});

afterEach(() => {
    if (vi.isFakeTimers()) vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

it("fills every page with the passed background color around narrower rows", async () => {
    const background = "#123456";
    const rows = [row("a", 100, 1), row("b", 200, 8192), row("c", 100, 1), row("d", 200, 8192)];
    const pages = planScreenshotPages(rows, (row) => row);
    const io = exportIO([png(), png()]);

    await composeScreenshot({ ...io, background, pages, baseName });

    expect(io.canvases).toHaveLength(2);
    for (const [index, canvas] of io.canvases.entries()) {
        expect(canvas.fillStyles).toEqual([background]);
        expect(canvas.context.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, pages[index].width, pages[index].height);
    }
});

it("sizes a page once and releases each source after drawing it before capturing the next row", async () => {
    const rows = [row("a", 200, 40), row("b", 100, 30), row("c", 300, 20)];
    const blob = png();
    const io = exportIO([blob]);

    await composeScreenshot({ ...io, pages: planScreenshotPages(rows, (row) => row), baseName });

    expect(io.canvases).toHaveLength(1);
    const [page] = io.canvases;
    // Zeroing a canvas releases its buffer; only the nonzero assignments allocate the page.
    expect(page.widthAssignments.filter((value) => value !== 0)).toEqual([300]);
    expect(page.heightAssignments.filter((value) => value !== 0)).toEqual([90]);
    expect(io.sources).toHaveLength(3);
    for (const source of io.sources) {
        expect(source.widthAssignments).toEqual([0]);
        expect(source.heightAssignments).toEqual([0]);
    }
    expect(io.events.filter((event) => !event.includes("page-"))).toEqual([
        "capture:c",
        "draw:c",
        "c.width=0",
        "c.height=0",
        "capture:b",
        "draw:b",
        "b.width=0",
        "b.height=0",
        "capture:a",
        "draw:a",
        "a.width=0",
        "a.height=0",
    ]);
    expect(page.context.drawImage.mock.calls).toEqual([
        [io.sources[0].element, 0, 0],
        [io.sources[1].element, 0, 20],
        [io.sources[2].element, 0, 50],
    ]);
    expect(page.toBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
    expect(io.download).toHaveBeenCalledExactlyOnceWith(`${baseName}.png`, blob);
    expect(io.download.mock.calls[0][1]).toBe(blob);
});

it.each([
    {
        limit: "pixel budget",
        rows: [row("a", 8000, 1), row("b", 1000, 4000), row("c", 8000, 4000)],
        expected: [
            {
                width: 8000,
                height: 8000,
                rows: [
                    ["c", 0, 8000, 4000],
                    ["b", 4000, 1000, 4000],
                ],
            },
            { width: 8000, height: 1, rows: [["a", 0, 8000, 1]] },
        ],
    },
    {
        limit: "side limit",
        rows: [row("a", 10, 1), row("b", 10, 8192), row("c", 10, 8192)],
        expected: [
            {
                width: 10,
                height: 16384,
                rows: [
                    ["c", 0, 10, 8192],
                    ["b", 8192, 10, 8192],
                ],
            },
            { width: 10, height: 1, rows: [["a", 0, 10, 1]] },
        ],
    },
])(
    "splits whole rows at the $limit in reverse DOM order and downloads one numbered PNG Blob per page",
    async ({ rows, expected }) => {
        expect(MAX_EXPORT_PIXELS).toBe(64_000_000);
        expect(MAX_EXPORT_SIDE).toBe(16_384);
        const pages = planScreenshotPages(rows, (row) => row);
        expect(
            pages.map((page) => ({
                width: page.width,
                height: page.height,
                rows: page.rows.map((slot) => [slot.row.id, slot.y, slot.width, slot.height]),
            })),
        ).toEqual(expected);
        for (const page of pages) {
            expect(page.width * page.height).toBeLessThanOrEqual(64_000_000);
            expect(page.width).toBeLessThanOrEqual(16_384);
            expect(page.height).toBeLessThanOrEqual(16_384);
        }

        const blobs = [png(), png()];
        const io = exportIO(blobs);
        await composeScreenshot({ ...io, pages, baseName });

        expect(io.capture.mock.calls.map(([row]) => row.id)).toEqual(["c", "b", "a"]);
        expect(io.canvases).toHaveLength(2);
        for (const [index, canvas] of io.canvases.entries()) {
            expect(canvas.widthAssignments.filter((value) => value !== 0)).toEqual([expected[index].width]);
            expect(canvas.heightAssignments.filter((value) => value !== 0)).toEqual([expected[index].height]);
            expect(canvas.toBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
        }
        expect(io.download.mock.calls).toEqual([
            [`${baseName}-1of2.png`, blobs[0]],
            [`${baseName}-2of2.png`, blobs[1]],
        ]);
        expect(io.download.mock.calls[0][1]).toBe(blobs[0]);
        expect(io.download.mock.calls[1][1]).toBe(blobs[1]);
    },
);

it("exports an area-limited row alone at the planned pixel ratio with neighbours on other pages", async () => {
    vi.stubEnv("devicePixelRatio", "2");
    const before = screenshotRow(2, 5);
    const oversized = screenshotRow(2400, 8192);
    const after = screenshotRow(3, 4);
    // Solve (2400 * ratio) * (8192 * ratio) = 64,000,000 using the original CSS size.
    const expectedRatio = Math.sqrt(64_000_000 / (2400 * 8192));
    expect(measureScreenshotRow(oversized)).toEqual({
        width: 4330,
        height: 14780,
        scaledDown: true,
        pixelRatio: expectedRatio,
    });
    const pages = planScreenshotPages([before, oversized, after], measureScreenshotRow);
    expect(pages).toEqual([
        { width: 6, height: 8, rows: [{ row: after, y: 0, width: 6, height: 8, pixelRatio: 2 }] },
        {
            width: 4330,
            height: 14780,
            rows: [{ row: oversized, y: 0, width: 4330, height: 14780, pixelRatio: expectedRatio }],
        },
        { width: 4, height: 10, rows: [{ row: before, y: 0, width: 4, height: 10, pixelRatio: 2 }] },
    ]);
    const io = exportIO([png(), png(), png()]);
    const capture = vi.fn(async (node: HTMLElement, pixelRatio = 2) => {
        return new FakeCanvas(
            "row",
            io.events,
            Math.trunc(node.clientWidth * pixelRatio),
            Math.trunc(node.clientHeight * pixelRatio),
        ).element;
    });
    const warn = vi.fn();

    await composeScreenshot({ ...io, capture, pages, baseName, warn });

    expect(capture.mock.calls).toEqual([
        [after, 2],
        [oversized, expectedRatio],
        [before, 2],
    ]);
    expect(io.canvases.map((canvas) => [canvas.widthAssignments[0], canvas.heightAssignments[0]])).toEqual([
        [6, 8],
        [4330, 14780],
        [4, 10],
    ]);
    for (const canvas of io.canvases) {
        expect(canvas.widthAssignments[0] * canvas.heightAssignments[0]).toBeLessThanOrEqual(64_000_000);
        expect(canvas.widthAssignments[0]).toBeLessThanOrEqual(16_384);
        expect(canvas.heightAssignments[0]).toBeLessThanOrEqual(16_384);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(io.download.mock.calls.map(([name]) => name)).toEqual([
        `${baseName}-1of3.png`,
        `${baseName}-2of3.png`,
        `${baseName}-3of3.png`,
    ]);
});

it("keeps an in-budget row at the device pixel ratio and shares its page", () => {
    vi.stubEnv("devicePixelRatio", "2");
    const large = screenshotRow(2400, 6000);
    const neighbour = screenshotRow(300, 400);

    expect(measureScreenshotRow(large)).toEqual({ width: 4800, height: 12000, scaledDown: false, pixelRatio: 2 });
    expect(planScreenshotPages([large, neighbour], measureScreenshotRow)).toEqual([
        {
            width: 4800,
            height: 12800,
            rows: [
                { row: neighbour, y: 0, width: 600, height: 800, pixelRatio: 2 },
                { row: large, y: 800, width: 4800, height: 12000, pixelRatio: 2 },
            ],
        },
    ]);
});

it.each([
    { side: "tall", width: 1000, height: 20000, scaledWidth: 819, scaledHeight: 16384 },
    { side: "wide", width: 20000, height: 1000, scaledWidth: 16384, scaledHeight: 819 },
])("gives a $side autoscaled row its own page at its measured size", ({ width, height, scaledWidth, scaledHeight }) => {
    // html-to-image reads the environment override before window.devicePixelRatio.
    vi.stubEnv("devicePixelRatio", "2");
    const before = screenshotRow(2, 5);
    const oversized = screenshotRow(width, height);
    const after = screenshotRow(3, 4);
    // The side limit bounds the ratio from the original CSS size: 16,384 / the longer side.
    const pixelRatio = 16_384 / Math.max(width, height);

    expect(measureScreenshotRow(before)).toEqual({ width: 4, height: 10, scaledDown: false, pixelRatio: 2 });
    expect(measureScreenshotRow(oversized)).toEqual({
        width: scaledWidth,
        height: scaledHeight,
        scaledDown: true,
        pixelRatio,
    });
    expect(planScreenshotPages([before, oversized, after], measureScreenshotRow)).toEqual([
        { width: 6, height: 8, rows: [{ row: after, y: 0, width: 6, height: 8, pixelRatio: 2 }] },
        {
            width: scaledWidth,
            height: scaledHeight,
            rows: [{ row: oversized, y: 0, width: scaledWidth, height: scaledHeight, pixelRatio }],
        },
        { width: 4, height: 10, rows: [{ row: before, y: 0, width: 4, height: 10, pixelRatio: 2 }] },
    ]);
});

it("clips a capture taller than its measured slot and emits one console warning", async () => {
    const growing = row("growing", 10, 4);
    const pages = planScreenshotPages([growing, row("preceding", 10, 3)], (row) => row);
    growing.height = 8;
    const io = exportIO();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await composeScreenshot({ ...io, pages, baseName });

    expect(io.canvases[0].context.drawImage).toHaveBeenNthCalledWith(
        2,
        io.sources[1].element,
        0,
        0,
        10,
        4,
        0,
        3,
        10,
        4,
    );
    expect(io.canvases[0].context.drawImage).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
});

it.each([
    { result: "a null", blob: null },
    { result: "an empty", blob: new Blob([], { type: "image/png" }) },
])("rejects $result PNG Blob without downloading it", async ({ blob }) => {
    const io = exportIO([blob]);
    const pages = planScreenshotPages([row("a", 10, 10)], (row) => row);

    await expect(composeScreenshot({ ...io, pages, baseName })).rejects.toThrow();

    expect(io.canvases[0].toBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Function), "image/png");
    expect(io.download).not.toHaveBeenCalled();
});

it("passes the original Blob to URL.createObjectURL when downloading a file", async () => {
    vi.useFakeTimers();
    const blob = png();
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:screenshot");
    const links: string[][] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        links.push([this.download, this.href]);
    });

    await downloadFile(`${baseName}.png`, blob);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createObjectURL.mock.calls[0][0]).toBe(blob);
    expect(links).toEqual([[`${baseName}.png`, "blob:screenshot"]]);
});

it("stops after the capture that saw the abort, releasing its canvas undrawn, and downloads nothing", async () => {
    const controller = new AbortController();
    const rows = [row("a", 100, 10), row("b", 100, 10)];
    const io = exportIO();
    const capture = io.capture;
    io.capture = vi.fn(async (row: Row) => {
        const source = await capture(row);
        controller.abort();
        return source;
    });
    const onProgress = vi.fn();

    await expect(
        composeScreenshot({
            ...io,
            pages: planScreenshotPages(rows, (row) => row),
            baseName,
            onProgress,
            signal: controller.signal,
        }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(io.capture).toHaveBeenCalledOnce();
    expect(io.sources[0].widthAssignments).toEqual([0]);
    expect(io.sources[0].heightAssignments).toEqual([0]);
    expect(io.canvases[0].context.drawImage).not.toHaveBeenCalled();
    expect(io.canvases[0].toBlob).not.toHaveBeenCalled();
    expect(io.canvases[0].width).toBe(0);
    expect(io.canvases[0].height).toBe(0);
    expect(onProgress).not.toHaveBeenCalled();
    expect(io.download).not.toHaveBeenCalled();
});

it("keeps the pages downloaded before an abort and creates no later page", async () => {
    const controller = new AbortController();
    // Each row fills most of a page's side, so every row gets a page of its own.
    const rows = [row("a", 100, 10_000), row("b", 100, 10_000), row("c", 100, 10_000)];
    const io = exportIO([png(), png(), png()]);
    io.download.mockImplementation(async () => controller.abort());

    await expect(
        composeScreenshot({
            ...io,
            pages: planScreenshotPages(rows, (row) => row),
            baseName,
            signal: controller.signal,
        }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(io.download.mock.calls.map(([name]) => name)).toEqual([`${baseName}-1of3.png`]);
    expect(io.canvases).toHaveLength(1);
    expect(io.canvases[0].width).toBe(0);
});

it("skips the download of a page whose encoding finished after the abort", async () => {
    const controller = new AbortController();
    const io = exportIO();
    const createCanvas = io.createCanvas;
    io.createCanvas = () => {
        const canvas = createCanvas();
        const page = io.canvases.at(-1)!;
        const encode = page.toBlob.getMockImplementation()!;
        page.toBlob.mockImplementation((callback, type) => {
            controller.abort();
            encode(callback, type);
        });
        return canvas;
    };

    await expect(
        composeScreenshot({
            ...io,
            pages: planScreenshotPages([row("a", 100, 10)], (row) => row),
            baseName,
            signal: controller.signal,
        }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(io.download).not.toHaveBeenCalled();
    expect(io.canvases[0].width).toBe(0);
});

it("creates no canvas and captures nothing for an already aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const io = exportIO();

    await expect(
        composeScreenshot({
            ...io,
            pages: planScreenshotPages([row("a", 100, 10)], (row) => row),
            baseName,
            signal: controller.signal,
        }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(io.canvases).toHaveLength(0);
    expect(io.capture).not.toHaveBeenCalled();
});

it("untilAborted rejects on abort while the promise is pending and otherwise settles as the promise does", async () => {
    const controller = new AbortController();
    let resolvePending!: (value: string) => void;
    const pending = untilAborted(new Promise<string>((resolve) => (resolvePending = resolve)), controller.signal);
    controller.abort();
    resolvePending("late");
    await expect(pending).rejects.toBe(controller.signal.reason);

    const live = new AbortController();
    await expect(untilAborted(Promise.resolve("done"), live.signal)).resolves.toBe("done");
    const failure = new Error("render failed");
    await expect(untilAborted(Promise.reject(failure), live.signal)).rejects.toBe(failure);
});

it("untilAborted handles a later rejection of a promise it gave up on", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
        const controller = new AbortController();
        controller.abort();
        let rejectLater!: (error: Error) => void;
        const given = untilAborted(new Promise<never>((_, reject) => (rejectLater = reject)), controller.signal);
        await expect(given).rejects.toBe(controller.signal.reason);
        rejectLater(new Error("render failed later"));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(unhandled).not.toHaveBeenCalled();
    } finally {
        process.off("unhandledRejection", unhandled);
    }
});
