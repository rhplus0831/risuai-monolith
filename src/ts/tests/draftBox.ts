import { onTestFinished, vi } from "vitest";

/** By selector, the rows of an 800 px window that its elements take: `[top, bottom]`. */
export type Rows = Record<string, [top: number, bottom: number]>;

/**
 * Lists an unsaved draft and says how many pixels are left under its box beside the elements in `rows`, which a test may
 * change. happy-dom has no layout: here a block spans what it holds, except for what is placed over it.
 */
export async function mountDraftBox(rows: Rows) {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const held = Object.entries(rows).filter(([selector]) =>
            [this, ...this.querySelectorAll(selector)].some((element) => {
                const layer = element.parentElement?.closest(".absolute, .fixed");
                return element.matches(selector) && (!layer || layer.contains(this));
            }),
        );
        if (held.length === 0) return new DOMRect();
        const top = Math.min(...held.map(([, [first]]) => first));
        return new DOMRect(0, top, 300, Math.max(...held.map(([, [, last]]) => last)) - top);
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
        return Number.parseFloat(target.querySelector("details")!.style.bottom.replace("calc(", ""));
    };
}
