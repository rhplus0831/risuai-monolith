<script lang="ts">
    import { onDestroy, tick, untrack } from "svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError } from "src/ts/alert";
    import { useEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import { chatOwnerToken, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import {
        editStructuredMemory,
        readStructuredMemoryContents,
        readStructuredMemoryFacts,
        type MemoryPanelTabProps,
    } from "src/ts/process/structuredMemory.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import {
        MEMORY_FACT_VISIBILITIES,
        STRUCTURED_MEMORY_LIMITS as limits,
        type MemoryFact,
        type MemoryFactHolder,
        type MemoryFactVisibility,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryEdit,
    } from "../../../../shared/structuredMemory.ts";
    import MemoryFactHolders from "./MemoryFactHolders.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { memoryReadFailureText } from "./memoryText";

    let {
        chatRef,
        readOnly,
        refresh,
        focus,
        open,
        onContents,
        beginContentsRead,
    }: MemoryPanelTabProps & {
        beginContentsRead?: (ref: ChatRef) => (value: StructuredMemoryContentsAnswer) => void;
    } = $props();

    const ROWS_AT_ONCE = 200;
    const BADGES = ["locked", "userCorrected", "suppressed", "unsupported"] as const;
    const text = language.structuredMemory.facts;
    const panelText = language.structuredMemory.panel;
    type Filter = keyof typeof text.filters;
    type FactEdit = Extract<StructuredMemoryEdit, { factId: string } | { kind: "factAdd" }>;
    type Fields = {
        fact: string;
        visibility: MemoryFactVisibility;
        subjectPageId: string;
        holders: Pick<MemoryFactHolder, "pageId" | "stance">[];
    };
    const blank = (): Fields => ({ fact: "", visibility: "common", subjectPageId: "", holders: [] });
    const fieldsOf = (fact: MemoryFact): Fields => ({
        fact: fact.fact,
        visibility: fact.visibility,
        subjectPageId: fact.subjectPageId ?? "",
        holders: fact.holders.map(({ pageId, stance }) => ({ pageId, stance })),
    });

    let contents = $state.raw<StructuredMemoryContentsAnswer | null>(null);
    let facts = $state.raw<MemoryFact[]>([]);
    let failure = $state<string | null>(null);
    let notice = $state<string | null>(null);
    let loading = $state(true);
    let sending = $state(false);
    let controller: AbortController | undefined;
    let readNumber = 0;
    let generation = 0;
    let mounted = true;
    let currentKey = "";
    let list: HTMLUListElement | undefined = $state();
    const controlsOff = $derived(readOnly || sending || loading || failure !== null || contents === null);
    const pages = $derived((contents?.pages ?? []).filter(({ type }) => type !== "scene"));
    const pageTitles = $derived(new Map(pages.map(({ id, title }) => [id, title])));
    const eventTitles = $derived(new Map((contents?.events ?? []).map(({ id, title }) => [id, title])));
    const canAdd = $derived(
        contents !== null && contents.adoption.adoptable === 0 && facts.length < limits.factsPerChat,
    );

    let filter = $state<Filter>("all");
    let query = $state("");
    let pageFilter = $state("");
    let shown = $state(ROWS_AT_ONCE);
    let detailsId = $state<string | null>(null);
    let highlightedId = $state<string | null>(null);
    let addOpen = $state(false);
    let addFields = $state<Fields>(blank());
    let editing = $state.raw<MemoryFact | null>(null);
    let editFields = $state<Fields>(blank());
    let lifetime = $state.raw(untrack(() => ({ ...chatRef, owner: chatOwnerToken(chatRef.chaId) })));
    const addDraft = useEditorDraft(() =>
        addOpen
            ? {
                  identity: { owner: "memory-facts", lifetime, field: "new" },
                  label: text.add,
                  base: blank(),
                  value: { ...addFields, holders: addFields.holders.map((holder) => ({ ...holder })) },
              }
            : null,
    );
    const editDraft = useEditorDraft(() =>
        editing
            ? {
                  identity: { owner: "memory-facts", lifetime, field: editing.id },
                  label: text.edit,
                  base: fieldsOf(editing),
                  value: { ...editFields, holders: editFields.holders.map((holder) => ({ ...holder })) },
              }
            : null,
    );
    const actionsOff = $derived(controlsOff || editing !== null || addOpen);
    const validPages = (fields: Fields) =>
        (!fields.subjectPageId || pageTitles.has(fields.subjectPageId)) &&
        fields.holders.length <= limits.pageRefsPerItem &&
        new Set(fields.holders.map(({ pageId }) => pageId)).size === fields.holders.length &&
        fields.holders.every(({ pageId }) => pageTitles.has(pageId));
    const fits = (fields: Fields) =>
        !!fields.fact.trim() && fields.fact.length <= limits.factChars && validPages(fields);
    const addFits = $derived(fits(addFields));
    const editFits = $derived(fits(editFields));
    const matches = (fact: MemoryFact, value: Filter) =>
        value === "all" ||
        (value === "suppressed"
            ? !!fact.suppressed
            : value === "unsupported"
              ? !!fact.unsupported
              : fact.visibility === value);
    const filters = $derived.by(() =>
        (["all", "common", "secret", "suppressed", "unsupported"] as Filter[]).flatMap((value) => {
            const count = facts.filter((fact) => matches(fact, value)).length;
            return (value === "suppressed" || value === "unsupported") && count === 0 && filter !== value
                ? []
                : [{ value, label: `${text.filters[value]} (${count})` }];
        }),
    );
    const ordered = $derived(facts.toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)));
    const filtered = $derived(
        ordered.filter(
            (fact) =>
                matches(fact, filter) &&
                (!pageFilter ||
                    fact.subjectPageId === pageFilter ||
                    fact.holders.some(({ pageId }) => pageId === pageFilter)) &&
                (!query.trim() || `${fact.fact}\n${fact.quote}`.toLowerCase().includes(query.trim().toLowerCase())),
        ),
    );
    const sameChat = (ref: ChatRef) => ref.chaId === chatRef.chaId && ref.chatId === chatRef.chatId;

    onDestroy(() => {
        mounted = false;
        controller?.abort();
        readNumber++;
        generation++;
    });

    /** Install contents and fact bodies together, retrying a moved revision without mixing reads. */
    async function load() {
        if (!mounted) return;
        const ref = { ...chatRef };
        const number = ++readNumber;
        controller?.abort();
        const request = new AbortController();
        controller = request;
        const current = () => mounted && number === readNumber && !request.signal.aborted && sameChat(ref);
        loading = true;
        for (let attempt = 0; attempt < 3; attempt++) {
            const publish = beginContentsRead?.(ref);
            const listed = await readStructuredMemoryContents(ref, request.signal);
            if (!current()) return;
            if (listed.outcome !== "ok") {
                failure = memoryReadFailureText(listed);
                break;
            }
            const read = await readStructuredMemoryFacts(ref, {
                revision: listed.value.revision,
                signal: request.signal,
            });
            if (!current()) return;
            if (read.outcome !== "ok") {
                if (read.outcome === "refused" && read.reason === "changed" && attempt < 2) continue;
                failure = memoryReadFailureText(read);
                break;
            }
            if (
                editing &&
                JSON.stringify(read.value.facts.find(({ id }) => id === editing?.id)) !== JSON.stringify(editing)
            ) {
                editDraft.preserve(true);
                editing = null;
                notice = text.changed;
            }
            contents = listed.value;
            facts = read.value.facts;
            failure = null;
            if (pageFilter && !pageTitles.has(pageFilter)) pageFilter = "";
            if (publish) publish(listed.value);
            else onContents?.(listed.value, ref);
            break;
        }
        loading = false;
    }

    $effect(() => {
        const key = `${chatRef.chaId}\u0000${chatRef.chatId}`;
        refresh;
        untrack(() => {
            if (key !== currentKey) {
                generation++;
                currentKey = key;
                addDraft.preserve();
                editDraft.preserve();
                contents = null;
                facts = [];
                editing = null;
                addOpen = false;
                lifetime = { ...chatRef, owner: chatOwnerToken(chatRef.chaId) };
                sending = false;
                filter = "all";
                query = "";
                pageFilter = "";
                detailsId = null;
                highlightedId = null;
                notice = null;
                appliedFocus = null;
            }
            if (!sending) void load();
        });
    });
    $effect(() => {
        filter;
        query;
        pageFilter;
        shown = ROWS_AT_ONCE;
    });

    async function reveal(id: string) {
        filter = "all";
        query = "";
        pageFilter = "";
        highlightedId = id;
        detailsId = id;
        const atGeneration = generation;
        await tick();
        if (!mounted || generation !== atGeneration || highlightedId !== id) return;
        shown = Math.max(ROWS_AT_ONCE, ordered.findIndex((fact) => fact.id === id) + 1);
        await tick();
        if (!mounted || generation !== atGeneration || highlightedId !== id) return;
        const row = Array.from(list?.querySelectorAll<HTMLElement>("[data-memory-fact-item]") ?? []).find(
            (element) => element.dataset.memoryFactItem === id,
        );
        row?.scrollIntoView?.({ block: "nearest" });
        row?.focus({ preventScroll: true });
    }
    let appliedFocus: MemoryPanelTabProps["focus"] = null;
    $effect(() => {
        const target = focus;
        if (!loading && !failure && contents && target !== appliedFocus) {
            appliedFocus = target;
            if (target?.tab === "facts" && target.id)
                untrack(() => {
                    if (facts.some(({ id }) => id === target.id)) void reveal(target.id!);
                    else notice = text.focusGone;
                });
        }
    });

    function startAdd() {
        if (controlsOff || !canAdd) return;
        editDraft.preserve();
        editing = null;
        addOpen = true;
        addFields = addDraft.restore() ?? blank();
        notice = null;
    }
    function startEdit(fact: MemoryFact) {
        if (controlsOff) return;
        editDraft.preserve();
        if (editing?.id === fact.id) {
            editing = null;
            return;
        }
        addDraft.preserve();
        addOpen = false;
        editing = fact;
        editFields = editDraft.restore() ?? fieldsOf(fact);
        notice = null;
    }

    /** One mutation at a time; an uncertain write always rereads before allowing another edit. */
    async function change(edit: FactEdit): Promise<boolean> {
        if (controlsOff || !contents || (edit.kind === "factAdd" && !canAdd)) return false;
        const ref = { ...chatRef };
        const atGeneration = generation;
        const before = contents;
        const slot =
            edit.kind === "factAdd"
                ? addDraft
                : edit.kind === "factEdit" && editing?.id === edit.factId
                  ? editDraft
                  : undefined;
        const submitted = slot?.submit();
        sending = true;
        controller?.abort();
        readNumber++;
        const result = await editStructuredMemory(ref, before.revision, edit);
        if (!mounted || generation !== atGeneration || !sameChat(ref)) return false;
        const ok = result.outcome === "ok" && result.value.kind === "facts";
        if (result.outcome === "ok" && result.value.kind === "facts") {
            const { data, revision } = result.value;
            facts = data
                ? [...facts.filter(({ id }) => id !== data.id), data]
                : facts.filter(({ id }) => !("factId" in edit) || id !== edit.factId);
            contents = { ...before, revision };
            if (slot?.saved(submitted)) {
                if (edit.kind === "factAdd") addOpen = false;
                else editing = null;
            }
            if (edit.kind === "factAdd" && data) void reveal(data.id);
        } else {
            if (result.outcome === "ok") alertError(panelText.readFailed(text.changed));
            else if (result.outcome === "failed" || result.reason !== "epoch")
                alertError(memoryReadFailureText(result));
        }
        await load();
        if (mounted && generation === atGeneration && sameChat(ref)) sending = false;
        return ok;
    }
    function saveNew() {
        if (!addFits) return;
        void change({
            kind: "factAdd",
            fact: addFields.fact.trim(),
            visibility: addFields.visibility,
            ...(addFields.subjectPageId ? { subjectPageId: addFields.subjectPageId } : {}),
            holders: addFields.holders.map((holder) => ({ ...holder })),
        });
    }
    function saveEdit() {
        if (!editing || !editFits) return;
        void change({
            kind: "factEdit",
            factId: editing.id,
            fact: editFields.fact.trim(),
            visibility: editFields.visibility,
            subjectPageId: editFields.subjectPageId || null,
            holders: editFields.holders.map((holder) => ({ ...holder })),
        });
    }
    async function confirmChange(fact: MemoryFact, kind: "factDelete" | "factRelease") {
        if (actionsOff) return;
        const ref = { ...chatRef };
        const atGeneration = generation;
        if (
            !(await alertConfirm(
                kind === "factDelete" ? text.deleteConfirm(fact.fact) : text.releaseConfirm(fact.fact),
            )) ||
            !mounted ||
            generation !== atGeneration ||
            !sameChat(ref) ||
            actionsOff ||
            !facts.some(({ id }) => id === fact.id)
        )
            return;
        await change({ kind, factId: fact.id });
    }
</script>

{#snippet fields(draft: Fields)}
    <label class="flex min-w-0 flex-col gap-1">
        <span class="text-textcolor2">{text.fact}</span>
        <TextInput size="sm" bind:value={draft.fact} maxlength={limits.factChars} disabled={controlsOff} fullwidth />
    </label>
    <span class="text-xs text-textcolor2">{text.characters(draft.fact.length, limits.factChars)}</span>
    <div class="flex min-w-0 flex-wrap gap-2">
        <label class="flex min-w-0 flex-col gap-1">
            <span class="text-textcolor2">{text.visibility}</span>
            <SelectInput size="sm" bind:value={draft.visibility} disabled={controlsOff}>
                {#each MEMORY_FACT_VISIBILITIES as visibility}<OptionInput value={visibility}
                        >{text.visibilities[visibility]}</OptionInput
                    >{/each}
            </SelectInput>
        </label>
        <label class="flex min-w-0 flex-col gap-1">
            <span class="text-textcolor2">{text.subject}</span>
            <SelectInput size="sm" bind:value={draft.subjectPageId} disabled={controlsOff}>
                <OptionInput value="">{text.noSubject}</OptionInput>
                {#if draft.subjectPageId && !pageTitles.has(draft.subjectPageId)}<OptionInput
                        value={draft.subjectPageId}>{text.missingPage(draft.subjectPageId)}</OptionInput
                    >{/if}
                {#each pages as page (page.id)}<OptionInput value={page.id}>{page.title}</OptionInput>{/each}
            </SelectInput>
        </label>
    </div>
    <MemoryFactHolders bind:value={draft.holders} {pages} disabled={controlsOff} />
    {#if !validPages(draft)}<p class="text-warning-500" role="status">{text.invalidPages}</p>{/if}
{/snippet}

{#snippet pageLink(id: string)}
    {#if pageTitles.has(id)}
        <MemoryLinkButton label={pageTitles.get(id)!} disabled={sending} onclick={() => open({ tab: "pages", id })} />
    {:else}<span class="text-textcolor2">{text.missingPage(id)}</span>{/if}
{/snippet}

<div
    class="flex min-w-0 flex-col gap-3 text-sm"
    data-memory-facts
    data-read-only={readOnly}
    aria-busy={loading || sending}
>
    {#if failure}
        <p role="alert" class="text-draculared" data-memory-panel-failure>{failure}</p>
        <Button size="sm" styled="outlined" disabled={loading || sending} onclick={() => load()}>{text.retry}</Button>
    {/if}
    {#if notice}<p role="status" class="text-textcolor2">{notice}</p>{/if}
    {#if !contents && loading}<p class="text-textcolor2">{panelText.loading}</p>{/if}
    {#if contents}
        <div class="max-w-full overflow-x-auto" data-memory-fact-filter={filter}>
            <SegmentedControl
                bind:value={() => filter, (value) => (filter = value as Filter)}
                options={filters}
                size="sm"
                margin={false}
                label={text.filterGroup}
            />
        </div>
        <div class="flex min-w-0 flex-wrap items-end gap-2">
            <label class="min-w-0 flex-1"
                ><span class="sr-only">{text.search}</span><TextInput
                    size="sm"
                    bind:value={query}
                    placeholder={text.search}
                    fullwidth
                /></label
            >
            <label class="flex min-w-0 flex-col gap-1"
                ><span class="text-xs text-textcolor2">{text.pageFilter}</span>
                <SelectInput size="sm" bind:value={pageFilter}
                    ><OptionInput value="">{text.allPages}</OptionInput>{#each pages as page (page.id)}<OptionInput
                            value={page.id}>{page.title}</OptionInput
                        >{/each}</SelectInput
                >
            </label>
        </div>
        {#if !addOpen}<Button
                size="sm"
                styled="outlined"
                className="self-start"
                disabled={controlsOff || !canAdd || editing !== null}
                onclick={startAdd}><span data-memory-fact-add-open>{text.add}</span></Button
            >{/if}
        {#if contents.adoption.adoptable > 0}<p class="text-textcolor2">{text.addHeld}</p>{/if}
        {#if facts.length >= limits.factsPerChat}<p class="text-textcolor2">
                {text.limitReached(limits.factsPerChat)}
            </p>{/if}
        {#if addOpen}
            <fieldset
                class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-3"
                disabled={controlsOff || !canAdd}
                data-memory-fact-add
            >
                <legend>{text.add}</legend>
                {@render fields(addFields)}
                <div class="flex justify-end gap-2">
                    <Button
                        size="sm"
                        styled="outlined"
                        disabled={sending}
                        onclick={() => {
                            addDraft.discard();
                            addOpen = false;
                        }}>{text.cancel}</Button
                    >
                    <Button size="sm" disabled={controlsOff || !canAdd || !addFits} onclick={saveNew}
                        ><span data-memory-fact-add-save>{text.add}</span></Button
                    >
                </div>
            </fieldset>
        {/if}
        <ul class="flex min-w-0 flex-col gap-2" bind:this={list}>
            {#each filtered.slice(0, shown) as fact (fact.id)}
                <li
                    class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-3 focus:outline-hidden focus:ring-2 focus:ring-borderc"
                    class:bg-selected={highlightedId === fact.id}
                    tabindex="-1"
                    aria-current={highlightedId === fact.id ? "true" : undefined}
                    data-memory-fact-item={fact.id}
                >
                    <p class="whitespace-pre-wrap break-words font-medium">{fact.fact}</p>
                    <div class="flex min-w-0 flex-wrap items-center gap-1 text-xs text-textcolor2">
                        <span class="rounded-sm bg-darkbutton px-1.5">{text.visibilities[fact.visibility]}</span>
                        {#each BADGES as flag}
                            {#if fact[flag]}<span class="rounded-sm bg-darkbutton px-1.5">{text.badges[flag]}</span
                                >{/if}
                        {/each}
                        {#if fact.subjectPageId}<span>{text.about}:</span>{@render pageLink(fact.subjectPageId)}{/if}
                    </div>
                    <div class="flex min-w-0 flex-wrap items-center gap-1" aria-label={text.holders}>
                        {#each fact.holders as holder, index (`${holder.pageId}:${index}`)}
                            <span
                                class="inline-flex max-w-full items-center gap-1 rounded-full border border-darkborderc px-2 py-0.5 text-xs"
                                >{@render pageLink(holder.pageId)}{#if holder.stance === "believes"}<span
                                        >{text.stances.believes}</span
                                    >{/if}</span
                            >
                        {:else}<span class="text-xs text-textcolor2">{text.noHolders}</span>{/each}
                    </div>
                    <div class="flex flex-wrap gap-2">
                        {#if fact.visibility === "secret"}<Button
                                size="sm"
                                styled="outlined"
                                disabled={actionsOff}
                                onclick={() => change({ kind: "factEdit", factId: fact.id, visibility: "common" })}
                                ><span data-memory-fact-reveal>{text.reveal}</span></Button
                            >{/if}
                        <Button size="sm" styled="outlined" disabled={controlsOff} onclick={() => startEdit(fact)}
                            ><span data-memory-fact-edit>{text.edit}</span></Button
                        >
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={actionsOff}
                            onclick={() => change({ kind: "factLock", factId: fact.id, locked: !fact.locked })}
                            >{fact.locked ? text.unlock : text.lock}</Button
                        >
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={actionsOff}
                            onclick={() =>
                                change({ kind: "factSuppress", factId: fact.id, suppressed: !fact.suppressed })}
                            >{fact.suppressed ? text.show : text.suppress}</Button
                        >
                        {#if fact.unsupported}
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={actionsOff}
                                onclick={() => change({ kind: "factKeep", factId: fact.id, preserve: false })}
                                >{text.keep}</Button
                            >
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={actionsOff}
                                onclick={() => change({ kind: "factKeep", factId: fact.id, preserve: true })}
                                >{text.keepPreserve}</Button
                            >
                        {/if}
                        {#if fact.userCorrected}<Button
                                size="sm"
                                styled="outlined"
                                disabled={actionsOff}
                                onclick={() => confirmChange(fact, "factRelease")}>{text.release}</Button
                            >{/if}
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={actionsOff}
                            onclick={() => confirmChange(fact, "factDelete")}
                            ><span data-memory-fact-delete>{text.delete}</span></Button
                        >
                    </div>
                    {#if fact.unsupported}<p class="text-xs text-textcolor2">{text.keepHint}</p>{/if}
                    {#if editing?.id === fact.id}
                        <fieldset
                            class="flex min-w-0 flex-col gap-2 rounded-md border border-darkborderc p-2"
                            disabled={controlsOff}
                            data-memory-fact-edit-form
                        >
                            <legend>{text.edit}</legend>
                            {@render fields(editFields)}
                            <div class="flex justify-end gap-2">
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={sending}
                                    onclick={() => {
                                        editDraft.discard();
                                        editing = null;
                                    }}>{text.cancel}</Button
                                >
                                <Button size="sm" disabled={controlsOff || !editFits} onclick={saveEdit}
                                    >{text.save}</Button
                                >
                            </div>
                        </fieldset>
                    {/if}
                    <button
                        type="button"
                        class="self-start text-xs text-textcolor2 underline decoration-dotted underline-offset-4 hover:text-textcolor"
                        aria-expanded={detailsId === fact.id}
                        onclick={() => (detailsId = detailsId === fact.id ? null : fact.id)}>{text.details}</button
                    >
                    {#if detailsId === fact.id}
                        <div class="flex min-w-0 flex-col gap-2 text-xs" data-memory-fact-evidence>
                            {#if fact.quote}<div>
                                    <h3 class="font-semibold text-textcolor2">{text.quote}</h3>
                                    <blockquote
                                        class="whitespace-pre-wrap break-words border-l-2 border-darkborderc pl-2"
                                    >
                                        {fact.quote}
                                    </blockquote>
                                </div>{/if}
                            {#if fact.provenance.length}
                                <div class="flex min-w-0 flex-wrap items-center gap-1">
                                    <span class="text-textcolor2">{text.provenance}:</span>
                                    {#each fact.provenance as id}<MemoryLinkButton
                                            label={eventTitles.get(id) ?? id}
                                            disabled={sending}
                                            onclick={() => open({ tab: "timeline", id })}
                                        />{/each}
                                </div>
                            {:else}<p class="text-textcolor2">{text.noEvidence}</p>{/if}
                        </div>
                    {/if}
                </li>
            {:else}<li class="text-textcolor2">{facts.length ? text.emptyFilter : text.empty}</li>{/each}
        </ul>
        {#if filtered.length > shown}<Button
                size="sm"
                styled="outlined"
                className="self-start"
                onclick={() => (shown += ROWS_AT_ONCE)}>{panelText.showMore(filtered.length - shown)}</Button
            >{/if}
    {/if}
</div>
