import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { newId } from "../../../shared/ids.ts";
import { draftText, unsavedEditorDrafts } from "../gui/editorDrafts.svelte";
import { pageDraftJournal } from "./draftJournal";
import { isJournalEligible } from "./journalEligibility";

/**
 * Keeps text from an editor, open or left as an unsaved draft, from going with its page. Closing the page asks while
 * such a text exists only here. A phone drops a background tab without asking, so a hidden page files the text in the
 * browser's journal, where the next start offers it among the recovered changes. The row goes once the text is saved,
 * cancelled or discarded.
 */

const page = newId();
/** Drafts whose text was handed to the journal, so a row of theirs may be there. */
const filed = new Set<number>();
/** The text the journal holds for each draft. */
const stored = new SvelteMap<number, string>();
const writes = new Set<Promise<void>>();

async function file(id: number, label: string, text: string | null) {
    const outcome = await pageDraftJournal().putEditorText(`${page}:${id}`, label, text);
    if (text !== null) {
        if (outcome === "written") stored.set(id, text);
    } else if (outcome === "written") stored.delete(id);
    // The row is still there; the next change or hide tries again.
    else if (outcome === "failed") filed.add(id);
}

function start(write: Promise<void>) {
    writes.add(write);
    void write.finally(() => writes.delete(write));
}

function removeSettledTexts() {
    const unsaved = new Set(unsavedEditorDrafts().map(({ id }) => id));
    for (const id of [...filed]) {
        if (unsaved.has(id)) continue;
        filed.delete(id);
        start(file(id, "", null));
    }
}

/**
 * Files every unsaved text, also an unchanged one: its row lives on from here. Resolves once all writes are done; null
 * when there is nothing to write.
 */
export function storeEditorDrafts(): Promise<unknown> | null {
    removeSettledTexts();
    for (const { id, label, value, mayHoldKey } of unsavedEditorDrafts()) {
        const text = draftText(value);
        // An emptied field has nothing to offer, and what it held at an earlier hide was removed on purpose.
        if (!text && filed.delete(id)) start(file(id, label, null));
        if (!text || !isJournalEligible({ scope: "editor", mayHoldKey })) continue;
        filed.add(id);
        start(file(id, label, text));
    }
    return writes.size > 0 ? Promise.all(writes) : null;
}

function storeIfHidden() {
    if (document.visibilityState === "hidden") void storeEditorDrafts();
}

/**
 * Reloads the page: after its own restore replaced the server data, or on the person's own click. Unsaved editor text is
 * filed first, for up to a second, so the browser asks only about one that could not be.
 */
export async function reloadKeepingTexts() {
    const texts = storeEditorDrafts();
    if (texts) await Promise.race([texts, new Promise((resolve) => setTimeout(resolve, 1000))]);
    location.reload();
}

/** `hold` is the adapter's `holdUnloadWarning`. Returns the end of the watch. */
export function guardEditorDrafts(hold: () => () => void): () => void {
    const stop = $effect.root(() => {
        const unstored = $derived(unsavedEditorDrafts().some(({ id, value }) => stored.get(id) !== draftText(value)));
        $effect(() => {
            if (unstored) return hold();
        });
        $effect(() => {
            unsavedEditorDrafts();
            untrack(() => {
                removeSettledTexts();
                // An IME can commit the last syllable after the page was hidden.
                storeIfHidden();
            });
        });
    });
    document.addEventListener("visibilitychange", storeIfHidden);
    window.addEventListener("pagehide", storeEditorDrafts);
    return () => {
        stop();
        document.removeEventListener("visibilitychange", storeIfHidden);
        window.removeEventListener("pagehide", storeEditorDrafts);
    };
}
