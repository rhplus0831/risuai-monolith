<script lang="ts">
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import {
        MEMORY_KNOWLEDGE_STANCES,
        STRUCTURED_MEMORY_LIMITS,
        type MemoryFactHolder,
        type MemoryPage,
    } from "../../../../shared/structuredMemory.ts";

    let {
        value = $bindable(),
        pages,
        disabled = false,
    }: {
        value: Pick<MemoryFactHolder, "pageId" | "stance">[];
        pages: readonly Pick<MemoryPage, "id" | "title" | "type">[];
        disabled?: boolean;
    } = $props();

    const text = language.structuredMemory.facts;
    let adding = $state("");
    const titles = $derived(new Map(pages.map(({ id, title }) => [id, title])));
    const available = $derived(
        pages.filter((page) => page.type !== "scene" && !value.some(({ pageId }) => pageId === page.id)),
    );
    const full = $derived(value.length >= STRUCTURED_MEMORY_LIMITS.pageRefsPerItem);

    function add() {
        if (disabled || full || !available.some(({ id }) => id === adding)) return;
        value = [...value, { pageId: adding, stance: "knows" }];
        adding = "";
    }
</script>

<div class="flex min-w-0 flex-col gap-2" role="group" aria-label={text.holders} data-memory-fact-holders>
    <span class="text-textcolor2">{text.holders}</span>
    {#each value as holder, index (`${holder.pageId}:${index}`)}
        <div class="flex min-w-0 flex-wrap items-center gap-2" data-memory-fact-holder={holder.pageId}>
            <span class="min-w-0 break-words">{titles.get(holder.pageId) ?? text.missingPage(holder.pageId)}</span>
            <SelectInput
                size="sm"
                value={holder.stance}
                {disabled}
                aria-label={`${text.stance}: ${titles.get(holder.pageId) ?? holder.pageId}`}
                onchange={(event) => {
                    const stance = MEMORY_KNOWLEDGE_STANCES.find((entry) => entry === event.currentTarget.value);
                    if (!disabled && stance)
                        value = value.map((entry) => (entry.pageId === holder.pageId ? { ...entry, stance } : entry));
                }}
            >
                {#each MEMORY_KNOWLEDGE_STANCES as stance}
                    <OptionInput value={stance}>{text.stances[stance]}</OptionInput>
                {/each}
            </SelectInput>
            <Button
                size="sm"
                styled="outlined"
                {disabled}
                title={text.removeHolder(titles.get(holder.pageId) ?? holder.pageId)}
                onclick={() => {
                    if (!disabled) value = value.filter(({ pageId }) => pageId !== holder.pageId);
                }}
            >
                {text.removeHolder(titles.get(holder.pageId) ?? holder.pageId)}
            </Button>
        </div>
    {:else}
        <span class="text-xs text-textcolor2">{text.noHolders}</span>
    {/each}
    <div class="flex min-w-0 flex-wrap items-end gap-2">
        <label class="flex min-w-0 flex-col gap-1">
            <span class="text-xs text-textcolor2">{text.holderPage}</span>
            <SelectInput size="sm" bind:value={adding} disabled={disabled || full || available.length === 0}>
                <OptionInput value="">{text.choosePage}</OptionInput>
                {#each available as page (page.id)}
                    <OptionInput value={page.id}>{page.title}</OptionInput>
                {/each}
            </SelectInput>
        </label>
        <Button
            size="sm"
            styled="outlined"
            disabled={disabled || full || !available.some(({ id }) => id === adding)}
            onclick={add}
        >
            <span data-memory-fact-holder-add>{text.addHolder}</span>
        </Button>
    </div>
</div>
