<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { language } from "src/lang";
    import { alertConfirm } from "src/ts/alert";
    import { useEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import {
        pageEntryKey,
        STRUCTURED_MEMORY_LIMITS as LIMITS,
        type MemoryPageEntry,
        type StructuredMemoryEdit,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { codeText } from "./memoryText";
    import { DIVIDED_LIST, DIVIDED_LIST_ROW, SECTION_CONTENT_GAP, SECTION_HEADING } from "./panelStyles";

    type EntryEdit = Extract<StructuredMemoryEdit, { kind: `entry${string}` }>;
    type Fields = { label: string; text: string; targetPageId: string; targetThreadId: string };
    let {
        pageId,
        slot,
        entries,
        pages = [],
        threads = [],
        disabled = false,
        manage = true,
        divided = !manage,
        onlyUnsupported = false,
        highlightEntryId,
        draftLifetime = {},
        onEdit,
        onSelectPage,
        onOpenThread,
    }: {
        pageId: string;
        slot: string;
        entries: readonly MemoryPageEntry[];
        pages?: readonly { id: string; title: string }[];
        threads?: readonly { id: string; title: string }[];
        disabled?: boolean;
        manage?: boolean;
        divided?: boolean;
        onlyUnsupported?: boolean;
        highlightEntryId?: string;
        draftLifetime?: object;
        onEdit: (edit: EntryEdit) => Promise<boolean | void>;
        onSelectPage: (id: string) => void;
        onOpenThread?: (id: string) => void;
    } = $props();
    const copy = language.structuredMemory;
    const pageText = copy.pages;
    const blank = (): Fields => ({ label: "", text: "", targetPageId: "", targetThreadId: "" });
    const fieldsOf = (entry: MemoryPageEntry): Fields => ({
        label: entry.label,
        text: entry.text,
        targetPageId: entry.targetPageId ?? "",
        targetThreadId: entry.targetThreadId ?? "",
    });
    let editing = $state<string | null>(null);
    let adding = $state(false);
    let fields = $state<Fields>(blank());
    let base = $state<Fields>(blank());
    let busy = $state(false);
    let preserve = $state(true);
    let container = $state<HTMLElement>();
    let mounted = true;
    onDestroy(() => (mounted = false));
    const visible = $derived(entries.filter((entry) => entry.slot === slot && (!onlyUnsupported || entry.unsupported)));
    const unavailable = $derived(disabled || busy);
    const valid = $derived(
        fields.label.trim() !== "" &&
            fields.label.trim().length <= LIMITS.labelChars &&
            fields.text.trim() !== "" &&
            fields.text.length <= LIMITS.sectionBodyChars &&
            !entries.some(
                (entry) =>
                    entry.id !== editing && pageEntryKey(entry.slot, entry.label) === pageEntryKey(slot, fields.label),
            ),
    );
    const draft = useEditorDraft(() =>
        adding || editing !== null
            ? {
                  identity: {
                      owner: "memory-pages",
                      lifetime: draftLifetime,
                      field: `${pageId}:entry:${editing ?? `add:${slot}`}`,
                  },
                  label: `${codeText(pageText.headings, slot)}: ${fields.label || copy.entryAdd}`,
                  base,
                  value: { ...fields },
              }
            : null,
    );

    function start(entry?: MemoryPageEntry) {
        draft.preserve();
        editing = entry?.id ?? null;
        adding = !entry;
        base = entry ? fieldsOf(entry) : blank();
        fields = { ...base };
        const restored = draft.restore();
        if (restored) fields = restored;
    }
    function cancel() {
        draft.discard();
        editing = null;
        adding = false;
    }
    async function save() {
        if (unavailable || !valid) return;
        const submitted = draft.submit();
        busy = true;
        try {
            const result = await onEdit(
                editing === null
                    ? {
                          kind: "entryAdd",
                          pageId,
                          slot,
                          label: fields.label.trim(),
                          text: fields.text,
                          ...(fields.targetPageId ? { targetPageId: fields.targetPageId } : {}),
                          ...(fields.targetThreadId ? { targetThreadId: fields.targetThreadId } : {}),
                      }
                    : {
                          kind: "entryEdit",
                          pageId,
                          entryId: editing,
                          label: fields.label.trim(),
                          text: fields.text,
                          targetPageId: fields.targetPageId || null,
                          targetThreadId: fields.targetThreadId || null,
                      },
            );
            if (result !== false && draft.saved(submitted)) {
                editing = null;
                adding = false;
            }
        } finally {
            busy = false;
        }
    }
    /** Deletes only from the page the question was asked on: props are live and can name another page by the answer. */
    async function remove({ id: entryId }: MemoryPageEntry) {
        if (unavailable) return;
        const targetPageId = pageId;
        if (!(await alertConfirm(copy.entryDeleteConfirm)) || !mounted || unavailable) return;
        await onEdit({ kind: "entryDelete", pageId: targetPageId, entryId });
    }
    $effect(() => {
        if (!highlightEntryId || !container) return;
        const row = [...container.querySelectorAll<HTMLElement>("[data-memory-entry-id]")].find(
            ({ dataset }) => dataset.memoryEntryId === highlightEntryId,
        );
        row?.scrollIntoView?.({ block: "nearest" });
    });
    $effect(() => {
        if (busy || editing === null) return;
        const live = entries.find(({ id }) => id === editing);
        if (!live || JSON.stringify(fieldsOf(live)) !== JSON.stringify(base))
            untrack(() => {
                draft.preserve(true);
                editing = null;
            });
    });
    const buttonClass =
        "rounded-sm border border-darkborderc px-2 py-1 text-xs text-textcolor hover:bg-darkbutton disabled:opacity-50";
    const inputClass = "w-full rounded-sm border border-darkborderc bg-darkbg p-2 text-textcolor disabled:opacity-50";
</script>

{#snippet form()}
    <form
        class="flex flex-col gap-2"
        onsubmit={(event) => {
            event.preventDefault();
            void save();
        }}
        data-memory-entry-form
    >
        <fieldset class="flex flex-col gap-2" disabled={unavailable}>
            <label class="flex flex-col gap-1 text-sm text-textcolor2"
                >{copy.entryLabel}
                <input
                    class={inputClass}
                    bind:value={fields.label}
                    maxlength={LIMITS.labelChars}
                    required
                    data-memory-entry-label
                />
            </label>
            <label class="flex flex-col gap-1 text-sm text-textcolor2"
                >{copy.entryText}
                <textarea
                    class={inputClass}
                    bind:value={fields.text}
                    maxlength={LIMITS.sectionBodyChars}
                    rows="3"
                    required
                    data-memory-entry-text></textarea>
            </label>
            <p
                class="text-xs"
                class:text-amber-400={fields.text.length > LIMITS.entryTextWarningChars}
                class:text-textcolor2={fields.text.length <= LIMITS.entryTextWarningChars}
                data-memory-entry-length
            >
                {fields.text.length} / {LIMITS.sectionBodyChars}
                {#if fields.text.length > LIMITS.entryTextWarningChars}<span data-memory-entry-warning
                        >{copy.entryLengthWarning}</span
                    >{/if}
            </p>
            <label class="flex flex-col gap-1 text-sm text-textcolor2"
                >{copy.entryTargetPage}
                <select class={inputClass} bind:value={fields.targetPageId} data-memory-entry-target-page>
                    <option value="">{copy.noTarget}</option>
                    {#if fields.targetPageId && !pages.some(({ id }) => id === fields.targetPageId)}<option
                            value={fields.targetPageId}>{fields.targetPageId}</option
                        >{/if}
                    {#each pages as page (page.id)}<option value={page.id}>{page.title}</option>{/each}
                </select>
            </label>
            <label class="flex flex-col gap-1 text-sm text-textcolor2"
                >{copy.entryTargetThread}
                <select class={inputClass} bind:value={fields.targetThreadId} data-memory-entry-target-thread>
                    <option value="">{copy.noTarget}</option>
                    {#if fields.targetThreadId && !threads.some(({ id }) => id === fields.targetThreadId)}<option
                            value={fields.targetThreadId}>{fields.targetThreadId}</option
                        >{/if}
                    {#each threads as thread (thread.id)}<option value={thread.id}>{thread.title}</option>{/each}
                </select>
            </label>
            <div class="flex gap-2">
                <button type="submit" class={buttonClass} disabled={!valid} data-memory-entry-save
                    >{pageText.save}</button
                >
                <button type="button" class={buttonClass} onclick={cancel} data-memory-entry-cancel
                    >{pageText.cancel}</button
                >
            </div>
        </fieldset>
    </form>
{/snippet}

{#snippet entryRows()}
    {#each visible as entry, index (`${entry.id}:${index}`)}
        <article
            class={["flex flex-col gap-2", divided ? DIVIDED_LIST_ROW : "rounded-sm border border-darkborderc p-2"]}
            class:bg-darkbutton={highlightEntryId === entry.id}
            data-memory-entry-id={entry.id}
            data-memory-entry-highlighted={highlightEntryId === entry.id || undefined}
        >
            <div class="flex flex-wrap items-center gap-2">
                <span class="font-semibold break-words">{entry.label}</span>
                {#if entry.targetPageId}<MemoryLinkButton
                        label={pages.find(({ id }) => id === entry.targetPageId)?.title ?? entry.targetPageId}
                        disabled={unavailable || !pages.some(({ id }) => id === entry.targetPageId)}
                        onclick={() => onSelectPage(entry.targetPageId!)}
                        data-memory-entry-page={entry.targetPageId}
                    />{/if}
                {#if entry.targetThreadId}<MemoryLinkButton
                        label={threads.find(({ id }) => id === entry.targetThreadId)?.title ?? entry.targetThreadId}
                        disabled={unavailable ||
                            !onOpenThread ||
                            !threads.some(({ id }) => id === entry.targetThreadId)}
                        onclick={() => onOpenThread?.(entry.targetThreadId!)}
                        data-memory-entry-thread={entry.targetThreadId}
                    />{/if}
                {#if entry.locked}<span class="text-xs text-textcolor2" data-memory-entry-flag="locked"
                        >{pageText.locked}</span
                    >{/if}
                {#each ["userCorrected", "disputed", "unsupported"] as flag (flag)}
                    {#if entry[flag as "userCorrected" | "disputed" | "unsupported"]}<span
                            class="text-xs text-textcolor2"
                            data-memory-entry-flag={flag}>{codeText(pageText.flags, flag)}</span
                        >{/if}
                {/each}
            </div>
            {#if editing === entry.id}{@render form()}{:else}<p
                    class="whitespace-pre-wrap break-words"
                    data-memory-entry-value
                >
                    {entry.text}
                </p>{/if}
            {#if manage}
                <div class="flex flex-wrap gap-2">
                    <button
                        type="button"
                        class={buttonClass}
                        disabled={unavailable}
                        onclick={() => start(entry)}
                        data-memory-entry-edit>{copy.entryEdit}</button
                    >
                    <button
                        type="button"
                        class={buttonClass}
                        disabled={unavailable}
                        onclick={() => onEdit({ kind: "entryLock", pageId, entryId: entry.id, locked: !entry.locked })}
                        data-memory-entry-lock>{entry.locked ? copy.entryUnlock : copy.entryLock}</button
                    >
                    {#if entry.unsupported}
                        <label class="flex items-center gap-1 text-xs text-textcolor2"
                            ><input
                                type="checkbox"
                                bind:checked={preserve}
                                disabled={unavailable}
                            />{copy.entryPreserve}</label
                        >
                        <button
                            type="button"
                            class={buttonClass}
                            disabled={unavailable}
                            onclick={() => onEdit({ kind: "entryKeep", pageId, entryId: entry.id, preserve })}
                            data-memory-entry-keep>{copy.entryKeep}</button
                        >
                    {/if}
                    {#if entry.userCorrected}<button
                            type="button"
                            class={buttonClass}
                            disabled={unavailable}
                            onclick={() => onEdit({ kind: "entryRelease", pageId, entryId: entry.id })}
                            data-memory-entry-release>{copy.entryRelease}</button
                        >{/if}
                    <button
                        type="button"
                        class={buttonClass}
                        disabled={unavailable}
                        onclick={() => remove(entry)}
                        data-memory-entry-delete>{copy.entryDelete}</button
                    >
                </div>
            {/if}
        </article>
    {/each}
{/snippet}

{#if manage || onlyUnsupported || visible.length > 0}
    <section
        class={["flex max-w-2xl min-w-0 flex-col text-textcolor", SECTION_CONTENT_GAP]}
        bind:this={container}
        data-memory-entry-slot={slot}
    >
        <h3 class={SECTION_HEADING}>{codeText(pageText.headings, slot)}</h3>
        {#if divided && visible.length > 0}
            <div class={DIVIDED_LIST}>
                {@render entryRows()}
            </div>
        {:else}
            {@render entryRows()}
        {/if}
        {#if visible.length === 0}<p class="text-sm text-textcolor2" data-memory-entry-empty>{copy.entryEmpty}</p>{/if}
        {#if manage && !onlyUnsupported}
            {#if adding}{@render form()}{:else}<button
                    type="button"
                    class={`${buttonClass} self-start`}
                    disabled={unavailable || entries.length >= LIMITS.entriesPerPage}
                    onclick={() => start()}
                    data-memory-entry-add>{copy.entryAdd}</button
                >{/if}
            {#if entries.length >= LIMITS.entriesPerPage}<p class="text-xs text-textcolor2">
                    {copy.entryLimitReached}
                </p>{/if}
        {/if}
    </section>
{/if}
