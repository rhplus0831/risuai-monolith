// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { longpress } from "./longtouch";

let release: () => void = () => {};

function render(hold: (event: MouseEvent) => void) {
    const node = document.createElement("button");
    document.body.append(node);
    const { destroy } = longpress(node, hold);
    release = destroy;
    return node;
}

function pointer(node: Element, type: string, pointerType = "touch", clientY = 0) {
    node.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerType, pointerId: 1, clientY }));
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    release();
    document.body.replaceChildren();
    vi.useRealTimers();
});

it.each(["touch", "mouse"])("fires once for a %s hold without also clicking, then allows taps", (kind) => {
    const hold = vi.fn();
    const click = vi.fn();
    const node = render(hold);
    node.addEventListener("click", click);
    pointer(node, "pointerdown", kind);
    // Pressing the control may take focus from another one.
    document.body.dispatchEvent(new FocusEvent("blur"));
    if (kind === "touch") pointer(node, "pointermove", kind, 2);
    vi.advanceTimersByTime(499);
    expect(hold).not.toHaveBeenCalled();
    vi.advanceTimersByTime(501);
    expect(hold).toHaveBeenCalledTimes(1);
    pointer(node, "pointerup", kind);
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(click).not.toHaveBeenCalled();

    pointer(node, "pointerdown", kind);
    pointer(node, "pointerup", kind);
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    vi.advanceTimersByTime(500);
    expect(click).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledTimes(1);
});

it("cancels touch holds on scrolling, cancellation, release outside the control and unmount", () => {
    const hold = vi.fn();
    const node = render(hold);
    for (const event of ["pointermove", "pointercancel", "pointerup"]) {
        pointer(node, "pointerdown");
        pointer(document.body, event, "touch", 30);
        vi.advanceTimersByTime(500);
        expect(hold).not.toHaveBeenCalled();
    }
    pointer(node, "pointerdown");
    release();
    vi.advanceTimersByTime(500);
    expect(hold).not.toHaveBeenCalled();
});
