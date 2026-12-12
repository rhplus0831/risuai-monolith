import type { Attachment } from "svelte/attachments";

/**
 * Closes a dialog from its backdrop: `close` runs for a click only when the press both began and ended on the
 * backdrop element itself. A click's target is the nearest common ancestor of the press and the release, so a text
 * selection dragged from the panel out onto the backdrop (or a press on the backdrop released inside the panel)
 * delivers a click whose target is the backdrop; checking only `event.target` would close the dialog mid-drag.
 */
export function backdropDismiss(close: (event: MouseEvent) => void): Attachment<HTMLElement> {
    return (node) => {
        let pressedOnNode = false;
        let releasedOnNode = false;
        const down = (event: PointerEvent) => {
            pressedOnNode = event.target === node;
            releasedOnNode = false;
        };
        const up = (event: PointerEvent) => {
            // Implicit touch capture keeps the backdrop as the target even after the finger moves over the panel.
            releasedOnNode =
                pressedOnNode &&
                event.target === node &&
                (!node.hasPointerCapture(event.pointerId) ||
                    node.ownerDocument.elementFromPoint(event.clientX, event.clientY) === node);
            pressedOnNode = false;
        };
        const click = (event: MouseEvent) => {
            const dismiss = releasedOnNode && event.target === node;
            releasedOnNode = false;
            if (dismiss) close(event);
        };
        node.addEventListener("pointerdown", down);
        node.addEventListener("pointerup", up);
        node.addEventListener("click", click);
        return () => {
            node.removeEventListener("pointerdown", down);
            node.removeEventListener("pointerup", up);
            node.removeEventListener("click", click);
        };
    };
}
