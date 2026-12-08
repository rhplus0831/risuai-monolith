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
    if (mode === "manual") {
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
        button(language.image)!.click();
        await settle();
        const canvas = target.querySelector("canvas")!;
        vi.spyOn(canvas.nextElementSibling!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 400));
        for (const [event, coordinate] of [
            ["pointerdown", 0],
            ["pointermove", 400],
            ["pointerup", 400],
        ] as const) {
            canvas.dispatchEvent(
                new PointerEvent(event, {
                    bubbles: true,
                    clientX: coordinate,
                    clientY: coordinate,
                }),
            );
        }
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
    return { run, output, succeed, canvasContext };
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

    expect(alertError).toHaveBeenCalledOnce();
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
