import { flushSync } from "svelte";
import { onTestFinished, vi } from "vitest";

/**
 * Types into a focused box and leaves its `change` pending as Chrome does: it fires once, when the box loses focus or
 * is taken out of the document while focused. happy-dom fires none for either. Returns the mock that fired it.
 */
export function typeWithPendingChange(box: HTMLInputElement | HTMLTextAreaElement, text: string) {
    const change = vi.fn(() => box.dispatchEvent(new Event("change", { bubbles: true })));
    const commit = () => {
        if (document.activeElement === box && change.mock.calls.length === 0) change();
    };
    const { blur } = HTMLElement.prototype;
    const { remove } = Element.prototype;
    const spies = [
        vi.spyOn(HTMLElement.prototype, "blur").mockImplementation(function (this: HTMLElement) {
            if (this === box) commit();
            blur.call(this);
        }),
        vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
            if (this.contains(box)) commit();
            remove.call(this);
        }),
    ];
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    box.focus();
    box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    return change;
}
