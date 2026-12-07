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
});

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
