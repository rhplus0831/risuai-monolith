/**
 * Dispatches one mouse press as a browser does: `pointerdown` on `from`, `pointerup` on `to`, then `click` on the
 * nearest common ancestor of the two. A press dragged from a dialog panel onto its backdrop therefore clicks the
 * backdrop, as a text selection dragged out of the panel does.
 */
export function press(from: Element, to: Element = from): void {
    from.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    to.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    let common: Element | null = from;
    while (common && !common.contains(to)) common = common.parentElement;
    (common ?? to).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
}
