// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { press } from "src/ts/tests/pointerPress";
import { backdropDismiss } from "./backdropDismiss";

let backdrop: HTMLDivElement;
let field: HTMLInputElement;
let close: ReturnType<typeof vi.fn<(event: MouseEvent) => void>>;
let detach: (() => void) | undefined;

beforeEach(() => {
    backdrop = document.createElement("div");
    const panel = document.createElement("div");
    field = document.createElement("input");
    panel.append(field);
    backdrop.append(panel);
    document.body.append(backdrop);
    close = vi.fn<(event: MouseEvent) => void>();
    const cleanup = backdropDismiss(close)(backdrop);
    detach = typeof cleanup === "function" ? cleanup : undefined;
});

afterEach(() => {
    detach?.();
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function capturedTouch(releaseX: number) {
    const pointer = { pointerId: 7, pointerType: "touch", bubbles: true, clientY: 400 };
    backdrop.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: 13 }));
    backdrop.setPointerCapture(pointer.pointerId);
    backdrop.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: releaseX }));
    backdrop.releasePointerCapture(pointer.pointerId);
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 13, clientY: 400, detail: 1 }));
}

it("closes when the press starts and ends on the backdrop", () => {
    press(backdrop);
    expect(close).toHaveBeenCalledOnce();
});

it("stays open when a text selection is dragged from the panel out onto the backdrop", () => {
    press(field, backdrop);
    expect(close).not.toHaveBeenCalled();
});

it("stays open when a press on the backdrop is released inside the panel", () => {
    press(backdrop, field);
    expect(close).not.toHaveBeenCalled();
});

it("stays open when a captured touch ends over the panel but still clicks the backdrop", () => {
    const hitTest = vi.spyOn(document, "elementFromPoint").mockReturnValue(field);
    capturedTouch(19);
    expect(close).not.toHaveBeenCalled();
    expect(hitTest).toHaveBeenCalledWith(19, 400);
});

it("closes once when a captured touch ends on the backdrop", () => {
    vi.spyOn(document, "elementFromPoint").mockReturnValue(backdrop);
    capturedTouch(14);
    expect(close).toHaveBeenCalledOnce();
});

it("stays open for a click inside the panel", () => {
    press(field);
    expect(close).not.toHaveBeenCalled();
});

it("stops listening once detached", () => {
    detach?.();
    detach = undefined;
    press(backdrop);
    expect(close).not.toHaveBeenCalled();
});
