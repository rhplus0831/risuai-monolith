// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { alertError } from "src/ts/alert";
import { requestChatData } from "src/ts/process/request/request";
import { selectSingleFile } from "src/ts/util";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import PlaygroundImageTrans from "./PlaygroundImageTrans.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectSingleFile: vi.fn(),
}));

const row = {
    x_min: 0,
    x_max: 1,
    y_min: 0,
    y_max: 1,
    content: "Original",
    translation: "Translated",
    bg_hex_color: "#fff",
    text_hex_color: "#000",
};

async function openPlayground(mode: "manual" | "auto") {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const canvasContext = {
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        measureText: () => ({ width: 10 }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        canvasContext as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA==");
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(async function (this: HTMLImageElement) {
        this.width = this.height = 400;
    });
    vi.mocked(selectSingleFile).mockResolvedValue({ name: "test.png", data: new Uint8Array([0]) });
    const target = document.body.appendChild(document.createElement("div"));
    const component = mount(PlaygroundImageTrans, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
    const settle = async () => {
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    };
    flushSync();
    const switchMode = (next: typeof mode) => {
        mode = next;
        const select = target.querySelector("select")!;
        select.value = mode;
        // Svelte reads :checked during change, which happy-dom does not match for an option.
        const query = select.querySelector.bind(select);
        const selected = vi
            .spyOn(select, "querySelector")
            .mockImplementation((selector) =>
                selector === ":checked" ? select.options[select.selectedIndex] : query(selector),
            );
        select.dispatchEvent(new Event("change", { bubbles: true }));
        selected.mockRestore();
        flushSync();
    };
    const canvas = target.querySelector("canvas")!;
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
    const drag = (...points: [number, number][]) => {
        points.forEach(([clientX, clientY], index) => {
            canvas.dispatchEvent(
                new PointerEvent(index ? "pointermove" : "pointerdown", { bubbles: true, clientX, clientY }),
            );
        });
        const [clientX, clientY] = points.at(-1)!;
        canvas.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX, clientY }));
        flushSync();
    };
    const touch = (type: string, clientX: number, clientY: number, pointerId = 7) => {
        canvas.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId, clientX, clientY }),
        );
        flushSync();
    };
    if (mode === "manual") {
        switchMode(mode);
        button(language.image)!.click();
        await settle();
        drag([0, 0], [400, 400]);
    }
    const output = () => target.querySelectorAll("textarea")[1]?.value;
    const run = async (response: Awaited<ReturnType<typeof requestChatData>>) => {
        const provider = deferred<Awaited<ReturnType<typeof requestChatData>>>();
        vi.mocked(requestChatData).mockReturnValueOnce(provider.promise);
        button(language.imageTranslation)!.click();
        await settle();
        expect(button("loading")).toBeDefined();
        if (mode === "auto") expect(output()).toBeUndefined();
        expect(requestChatData).toHaveBeenLastCalledWith(
            expect.objectContaining({
                schema: expect.stringContaining(mode === "auto" ? '"type":"ARRAY"' : '"type":"object"'),
            }),
            "translate",
        );
        provider.resolve(response);
        await settle();
        expect(button(language.imageTranslation)).toBeDefined();
        expect(button("loading")).toBeUndefined();
    };
    const succeed = () => run({ type: "success", result: JSON.stringify(mode === "auto" ? [row] : row) });
    return { run, output, succeed, canvasContext, button, settle, target, switchMode, canvas, drag, touch };
}

it.each(["manual", "auto"] as const)("alerts once and releases loading after a failed %s translation", async (mode) => {
    const playground = await openPlayground(mode);
    await playground.succeed();
    const previousOutput = playground.output();
    expect(previousOutput).toContain("Translated");
    playground.canvasContext.clearRect.mockClear();

    await playground.run({ type: "fail", result: "Provider failed" });

    expect.soft(vi.mocked(alertError).mock.calls).toEqual([["Provider failed"]]);
    expect.soft(playground.output()).toBe(mode === "manual" ? previousOutput : undefined);
    if (mode === "manual") expect(playground.canvasContext.clearRect).not.toHaveBeenCalled();
});

it.each(["manual", "auto"] as const)("keeps malformed %s translation JSON out of the result", async (mode) => {
    const playground = await openPlayground(mode);
    await playground.succeed();
    const previousOutput = playground.output();

    await playground.run({ type: "success", result: "{malformed" });

    expect(alertError).toHaveBeenCalledExactlyOnceWith(expect.any(SyntaxError));
    expect(playground.output()).toBe(mode === "manual" ? previousOutput : undefined);
});

it.each(["manual", "auto"] as const)(
    "displays JSON and draws the overlay for a successful %s translation",
    async (mode) => {
        const playground = await openPlayground(mode);
        await playground.succeed();

        expect(JSON.parse(playground.output()!)).toEqual(
            mode === "auto" ? [row] : [expect.objectContaining({ ...row, center: true })],
        );
        expect(playground.canvasContext.fillText).toHaveBeenCalledWith(
            expect.stringContaining(row.translation),
            expect.any(Number),
            expect.any(Number),
        );
        expect(alertError).not.toHaveBeenCalled();
    },
);

it("restores the source when clearing the result in manual mode without a change event", async () => {
    const { succeed, switchMode, target, output, canvasContext } = await openPlayground("auto");
    await succeed();
    switchMode("manual");
    const result = target.querySelectorAll("textarea")[1];
    expect(result.value).toContain(row.translation);
    const source = canvasContext.drawImage.mock.calls[0][0];
    vi.clearAllMocks();

    result.value = "[";
    result.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(canvasContext.drawImage).not.toHaveBeenCalled();
    expect(alertError).not.toHaveBeenCalled();

    result.value = "";
    result.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(output()).toBeUndefined();
    expect(canvasContext.clearRect).toHaveBeenCalledExactlyOnceWith(0, 0, 400, 400);
    expect(canvasContext.drawImage).toHaveBeenCalledExactlyOnceWith(source, 0, 0, 400, 400);
    expect(canvasContext.fillRect).not.toHaveBeenCalled();
    expect(canvasContext.fillText).not.toHaveBeenCalled();
    expect(alertError).not.toHaveBeenCalled();
});

it("cancels an auto pick without encoding or submitting the previous image", async () => {
    const { succeed, output, button, settle } = await openPlayground("auto");
    await succeed();
    const previous = output();
    vi.mocked(selectSingleFile).mockResolvedValueOnce(null);
    button(language.imageTranslation)!.click();
    await settle();

    expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledOnce();
    expect(requestChatData).toHaveBeenCalledOnce();
    expect(output()).toBe(previous);
    expect(button(language.imageTranslation)).toBeDefined();
    expect(alertError).not.toHaveBeenCalled();
});

it("reports a decode failure without submitting the canvas", async () => {
    const { button, settle } = await openPlayground("auto");
    const failure = new DOMException("Cannot decode this image", "EncodingError");
    vi.mocked(HTMLImageElement.prototype.decode).mockRejectedValueOnce(failure);
    button(language.imageTranslation)!.click();
    await settle();

    expect(alertError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(requestChatData).not.toHaveBeenCalled();
    expect(button(language.imageTranslation)).toBeDefined();
});

it("keeps prompt edits when changing the font and output after a mode switch", async () => {
    const { succeed, switchMode, target, button, settle, output, canvasContext } = await openPlayground("auto");
    await succeed();
    const [prompt, result] = target.querySelectorAll("textarea");
    const previous = prompt.value;
    switchMode("manual");
    expect(prompt.value).not.toBe(previous);

    const edit = (field: HTMLTextAreaElement | HTMLInputElement, value: string) => {
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
    };
    edit(prompt, "Custom prompt");
    edit(target.querySelectorAll("input")[1], "serif");
    expect.soft(prompt.value).toBe("Custom prompt");
    edit(result, JSON.stringify([{ ...row, translation: "Edited" }]));
    expect(canvasContext.fillText).toHaveBeenCalledWith(
        expect.stringContaining("Edited"),
        expect.any(Number),
        expect.any(Number),
    );
    expect.soft(prompt.value).toBe("Custom prompt");

    button(language.image)!.click();
    await settle();
    expect(output()).toBeUndefined();
    expect(prompt.value).toBe("Custom prompt");
    expect(alertError).not.toHaveBeenCalled();
});

it("sends the selected source pixels and places the overlay in the same bounds", async () => {
    const { drag, canvas, canvasContext, succeed, output } = await openPlayground("manual");
    vi.mocked(canvas.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 200, 200));
    const crop = "data:image/png;base64,AQ==";
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementation(function (this: HTMLCanvasElement) {
        return this === canvas ? "data:image/png;base64,AA==" : crop;
    });
    drag([25, 50], [125, 75]);
    await succeed();

    const encoded = vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.contexts[0] as HTMLCanvasElement;
    expect([encoded.width, encoded.height]).toEqual([200, 50]);
    expect(canvasContext.drawImage).toHaveBeenCalledWith(expect.any(Image), 50, 100, 200, 50, 0, 0, 200, 50);
    expect(vi.mocked(requestChatData).mock.calls[0][0].formated).toMatchObject([
        { role: "user", multimodals: [{ type: "image", base64: crop }] },
    ]);
    expect(JSON.parse(output()!)[0]).toMatchObject({ x_min: 0.125, x_max: 0.625, y_min: 0.25, y_max: 0.375 });
});

it("keeps the drag origin across consecutive leftward and upward moves", async () => {
    const { drag, canvas } = await openPlayground("manual");
    drag([300, 250], [250, 230], [200, 100]);
    const { left, top, width, height } = (canvas.nextElementSibling as HTMLDivElement).style;
    expect([left, top, width, height]).toEqual(["200px", "100px", "100px", "150px"]);
});

it.each(["pointercancel", "lostpointercapture"])("discards a partial touch crop on %s", async (end) => {
    const { button, canvas, drag, succeed, touch } = await openPlayground("manual");
    const submit = button(language.imageTranslation)!;
    touch("pointerdown", 70, 210);
    touch("pointermove", 84, 200);
    expect.soft(submit.disabled).toBe(true);
    touch(end, 84, 200);
    expect.soft(submit.disabled).toBe(true);
    expect.soft((canvas.nextElementSibling as HTMLElement).style.width).toBe("0px");
    submit.click();
    expect(requestChatData).not.toHaveBeenCalled();

    drag([70, 210], [210, 110]);
    await succeed();
    const crop = vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.contexts[0] as HTMLCanvasElement;
    expect([crop.width, crop.height]).toEqual([140, 100]);
});

it("reserves single-finger dragging for manual crops and uses the releasing pointer's position", async () => {
    const { canvas, succeed, switchMode, touch } = await openPlayground("manual");
    expect.soft(getComputedStyle(canvas).touchAction).toBe("pinch-zoom");
    touch("pointerdown", 70, 210);
    touch("pointermove", 84, 200);
    touch("pointerdown", 30, 20, 8);
    touch("pointercancel", 30, 20, 8);
    touch("pointerup", 210, 110);
    touch("lostpointercapture", 210, 110);
    await succeed();
    const crop = vi.mocked(HTMLCanvasElement.prototype.toDataURL).mock.contexts[0] as HTMLCanvasElement;
    expect([crop.width, crop.height]).toEqual([140, 100]);
    switchMode("auto");
    expect(getComputedStyle(canvas).touchAction).not.toBe("pinch-zoom");
});
