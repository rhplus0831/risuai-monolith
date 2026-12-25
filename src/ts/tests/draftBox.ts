import { onTestFinished, vi } from "vitest";

/**
 * By selector, the rows of an 800 px window that its elements take: `[top, bottom]`, or only their number for a window
 * that `freeSpace` places.
 */
export type Rows = Record<string, [top: number, bottom: number] | number>;

/** The pixels under the gap in which a window stands, from the place that `freeSpace` gave it. */
export const gapUnder = (window: HTMLElement) => Number.parseFloat(window.style.bottom.replace("calc(", ""));

/**
 * Lists an unsaved draft and says how many pixels are left under its box beside the elements in `rows`, which a test may
 * change. happy-dom has no layout: here a block spans what it holds, except for what is placed over it.
 */
export async function mountDraftBox(rows: Rows) {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const held = Object.entries(rows).flatMap(([selector, row]) => {
            const element = [this, ...this.querySelectorAll(selector)].find((element) => {
                const layer = element.parentElement?.closest(".absolute, .fixed");
                return element.matches(selector) && (!layer || layer.contains(this));
            });
            if (!element) return [];
            if (typeof row !== "number") return [row];
            const last = 800 - gapUnder(element as HTMLElement) - 12;
            return [[last - row, last]];
        });
        if (held.length === 0) return new DOMRect();
        const top = Math.min(...held.map(([first]) => first));
        return new DOMRect(0, top, 300, Math.max(...held.map(([, last]) => last)) - top);
    });
    const page = vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
    // After `vi.resetModules()` only an import from here reaches the modules of the mounted screen.
    const { flushSync, mount, unmount } = await import("svelte");
    const drafts = await import("src/ts/gui/editorDrafts.svelte");
    const { default: UnsavedEditorDrafts } = await import("src/lib/Others/UnsavedEditorDrafts.svelte");
    const id = drafts.createEditorDraft({ label: "Note", base: "", value: "typed" });
    drafts.preserveEditorDraft(id);
    const target = document.body.appendChild(document.createElement("div"));
    const box = mount(UnsavedEditorDrafts, { target });
    onTestFinished(async () => {
        await unmount(box);
        target.remove();
        drafts.discardEditorDraft(id);
        rect.mockRestore();
        page.mockRestore();
    });
    return () => {
        flushSync();
        return gapUnder(target.querySelector("details")!);
    };
}
