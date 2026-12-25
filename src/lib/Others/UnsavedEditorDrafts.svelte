<script lang="ts">
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { discardEditorDraft, draftText, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
    import { dialogLayerZ } from "src/ts/gui/dialogLayers";
    import { freeSpace } from "src/ts/gui/keepClear.svelte";

    const drafts = $derived(editorDrafts.records.filter((record) => record.state !== "editing"));
    const space = freeSpace();
    let copied = $state<number | null>(null);
    async function copy(id: number, value: unknown) {
        try {
            await navigator.clipboard.writeText(draftText(value));
            copied = id;
        } catch (error) {
            alertError(String(error));
        }
    }
    async function discard(id: number, label: string, value: unknown) {
        if (draftText(value) && !(await alertConfirm(language.unsavedEditorDrafts.discardConfirm(label)))) return;
        // An editor that took the draft back while the question was open keeps it.
        if (drafts.some((record) => record.id === id)) discardEditorDraft(id);
    }
</script>

{#if drafts.length > 0}
    <details
        class="fixed right-3 max-w-lg overflow-auto rounded-lg border border-darkborderc bg-darkbg p-3 text-textcolor shadow-lg"
        style:z-index={dialogLayerZ.panel}
        style:bottom="calc({space.bottom}px + 0.75rem)"
        style:max-height="min({space.height}px - 1.5rem, 70vh)"
    >
        <summary class="cursor-pointer text-sm">{language.unsavedEditorDrafts.title} ({drafts.length})</summary>
        <div class="flex flex-col gap-3 pt-3">
            {#each drafts as record (record.id)}
                <section class="min-w-0 rounded-md border border-darkborderc p-2">
                    <h2 class="text-base">{record.label}</h2>
                    {#if record.state === "conflicted"}
                        <p class="text-sm text-warning-500">{language.unsavedEditorDrafts.conflict}</p>
                    {/if}
                    <textarea
                        readonly
                        aria-label={record.label}
                        value={draftText(record.value)}
                        class="my-2 h-32 w-full min-w-64 resize-y select-text rounded border border-darkborderc bg-bgcolor p-2 text-textcolor"
                    ></textarea>
                    <div class="flex gap-2">
                        <button
                            type="button"
                            class="rounded border border-darkborderc px-3 py-1 hover:bg-selected"
                            onclick={() => copy(record.id, record.value)}
                        >
                            {copied === record.id
                                ? language.unsavedEditorDrafts.copied
                                : language.unsavedEditorDrafts.copy}
                        </button>
                        <button
                            type="button"
                            class="rounded border border-darkborderc px-3 py-1 hover:bg-selected"
                            onclick={() => discard(record.id, record.label, record.value)}
                        >
                            {language.unsavedEditorDrafts.discard}
                        </button>
                    </div>
                </section>
            {/each}
        </div>
    </details>
{/if}
