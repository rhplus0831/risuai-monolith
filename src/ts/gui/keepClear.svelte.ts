import type { Attachment } from "svelte/attachments";
import { SvelteSet } from "svelte/reactivity";

const marked = new SvelteSet<Element>();

/** Marks what a person types into, presses or reads at the lower right of the screen: `freeSpace` keeps off it. */
export const keepClear: Attachment = (element) => {
    marked.add(element);
    return () => marked.delete(element);
};

/** The height of a closed box with its margin, in pixels. */
const CLOSED = 60;

/**
 * Room for a box at the lower right of the screen: the lowest gap between the marked elements that it fits into while it
 * is closed. `bottom` pixels lie under the gap (0 with nothing there), `height` pixels from there to the upper edge of
 * what is visible. Measured for as long as the calling component is mounted.
 */
export function freeSpace(): { readonly bottom: number; readonly height: number } {
    const space = $state({ bottom: 0, height: 0 });
    $effect(() => {
        const elements = [...marked];
        const measure = () => {
            const page = document.documentElement.clientHeight;
            let floor = page;
            const rects = elements.map((element) => element.getBoundingClientRect());
            for (const { top, bottom } of rects.sort((one, other) => other.bottom - one.bottom))
                if (bottom > floor - CLOSED) floor = Math.min(floor, top);
            // An open keyboard leaves the page its size and moves the visible part over it. So does zooming in.
            const visible = window.visualViewport;
            space.bottom = page - floor;
            space.height = floor - (visible?.scale === 1 ? visible.offsetTop : 0);
        };
        measure();
        const observer = new ResizeObserver(measure);
        for (const element of elements) observer.observe(element);
        const listeners = new AbortController();
        const { signal } = listeners;
        // The message box scrolls with the transcript unless it is fixed. Scrolling does not bubble.
        window.addEventListener("scroll", measure, { capture: true, passive: true, signal });
        window.addEventListener("resize", measure, { signal });
        window.visualViewport?.addEventListener("scroll", measure, { signal });
        window.visualViewport?.addEventListener("resize", measure, { signal });
        return () => {
            observer.disconnect();
            listeners.abort();
        };
    });
    return space;
}
