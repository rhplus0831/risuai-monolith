import { unsavedEditorDrafts } from "../gui/editorDrafts.svelte";

/**
 * Asks before the page closes while text from an editor exists only here, whether its editor is still open or left
 * the text as an unsaved draft. `hold` is the adapter's `holdUnloadWarning`. Returns the end of the watch.
 */
export function guardEditorDrafts(hold: () => () => void): () => void {
    return $effect.root(() => {
        const unsaved = $derived(unsavedEditorDrafts().length > 0);
        $effect(() => {
            if (unsaved) return hold();
        });
    });
}
