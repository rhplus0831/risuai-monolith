<script lang="ts">
    import { language } from "src/lang";
    import type { MemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import {
        filterCounterpartyGroups,
        groupPageShifts,
        sortCounterpartyGroups,
        type RelationshipInput,
        type RelationshipDirection,
        type RelationshipSort,
        type ResolveRelationshipMeta,
    } from "./relationshipGraph";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import MemoryRelationshipHistory from "./MemoryRelationshipHistory.svelte";
    import MemoryOneHop from "./MemoryOneHop.svelte";
    import { SECTION_HEADING } from "./panelStyles";

    let {
        pageId,
        events,
        resolveMeta,
        onSelectPage,
        open,
        disabled = false,
    }: {
        pageId: string;
        events: readonly RelationshipInput[];
        resolveMeta: ResolveRelationshipMeta;
        onSelectPage: (id: string) => void;
        open: (target: MemoryPanelTarget) => void;
        disabled?: boolean;
    } = $props();
    const text = language.structuredMemory.relationships;
    const SHIFTS_AT_ONCE = 6;
    const pill = "rounded-full border border-darkborderc px-2.5 py-1 text-xs transition-colors hover:bg-darkbutton";
    let view = $state<"list" | "onehop">("list");
    let direction = $state<RelationshipDirection>("all");
    let sortBy = $state<RelationshipSort>("recent");
    let query = $state("");
    let notes = $state(false);
    let all = $state(false);
    let expanded = $state<string[]>([]);
    const groups = $derived(groupPageShifts(pageId, events, resolveMeta));
    const filtered = $derived(sortCounterpartyGroups(filterCounterpartyGroups(groups, { direction, query }), sortBy));
    const count = $derived(groups.reduce((sum, group) => sum + group.history.length, 0));
    $effect(() => {
        pageId;
        view = "list";
        direction = "all";
        query = "";
        all = false;
        expanded = [];
    });
</script>

{#if groups.length}
    <section class="flex w-full min-w-0 flex-col gap-3 break-words" data-memory-page-shifts>
        <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class={SECTION_HEADING}>{language.structuredMemory.pages.shifts} · {count}</h3>
            <div class="flex flex-wrap items-center gap-1">
                {#each ["list", "onehop"] as mode}
                    <button
                        type="button"
                        class={pill}
                        class:bg-selected={view === mode}
                        aria-pressed={view === mode}
                        data-memory-page-shifts-view={mode}
                        onclick={() => (view = mode as typeof view)}
                    >
                        {mode === "list" ? text.list : text.oneHop}
                    </button>
                {/each}
                <button
                    type="button"
                    class={pill}
                    {disabled}
                    data-memory-page-shifts-graph
                    onclick={() => open({ tab: "relationships", id: pageId })}>{text.network}</button
                >
            </div>
        </div>
        {#if view === "list"}
            <div class="flex flex-wrap items-center gap-2">
                {#each ["all", "out", "in", "mutual"] as value}
                    <button
                        type="button"
                        class={pill}
                        class:bg-selected={direction === value}
                        aria-pressed={direction === value}
                        onclick={() => {
                            direction = value as RelationshipDirection;
                            all = false;
                        }}>{text[value as RelationshipDirection]}</button
                    >
                {/each}
                <select
                    class="rounded-md border border-darkborderc bg-darkbg px-2 py-1 text-xs"
                    aria-label={text.sort}
                    bind:value={sortBy}
                >
                    <option value="recent">{text.recent}</option><option value="count">{text.count}</option><option
                        value="name">{text.name}</option
                    >
                </select>
                <button type="button" class={pill} aria-pressed={notes} onclick={() => (notes = !notes)}
                    >{notes ? text.hideNotes : text.showNotes}</button
                >
                {#if groups.length > 5}
                    <input
                        type="search"
                        class="min-w-0 rounded-md border border-darkborderc bg-darkbg px-2 py-1 text-xs"
                        placeholder={text.nameFilter}
                        aria-label={text.nameFilter}
                        bind:value={query}
                    />
                {/if}
            </div>
            <ul class="min-w-0 divide-y divide-darkborderc border-y border-darkborderc">
                {#each all ? filtered : filtered.slice(0, SHIFTS_AT_ONCE) as group (group.other)}
                    {@const isOpen = expanded.includes(group.other)}
                    <li class="min-w-0 space-y-2 py-3" data-memory-page-shift-row={group.other}>
                        <div class="flex min-w-0 flex-wrap items-center gap-2">
                            <MemoryLinkButton
                                quiet
                                label={group.meta.title}
                                disabled={disabled || group.meta.missing}
                                onclick={() => onSelectPage(group.other)}
                            />
                            <span class="rounded-full bg-darkbutton px-2 py-0.5 text-xs text-textcolor2">
                                {language.structuredMemory.pages.types[group.meta.type] ?? text.missingPage}
                            </span>
                            {#if group.mutual}<span class="rounded-full bg-selected px-2 py-0.5 text-xs"
                                    >{text.mutualBadge}</span
                                >{/if}
                            <span class="text-xs text-textcolor2">{text.shiftCount(group.history.length)}</span>
                            <button
                                type="button"
                                class="ml-auto text-xs text-textcolor2 hover:text-textcolor"
                                aria-expanded={isOpen}
                                onclick={() =>
                                    (expanded = isOpen
                                        ? expanded.filter((id) => id !== group.other)
                                        : [...expanded, group.other])}
                            >
                                {isOpen ? text.collapse : text.expand}
                            </button>
                        </div>
                        <div class="flex flex-wrap gap-2">
                            {#each ["out", "in"] as side}
                                {@const shift = side === "out" ? group.latestOut : group.latestIn}
                                {#if shift}
                                    <div class="min-w-0 space-y-1">
                                        <span
                                            class="inline-block rounded-full border border-darkborderc bg-darkbutton px-2.5 py-1 text-xs"
                                            data-memory-page-shift={side}
                                            aria-label={side === "out" ? text.out : text.in}
                                        >
                                            {side === "out" ? "→" : "←"}
                                            {shift.direction || text.noDirection}
                                        </span>
                                        {#if notes && shift.note}<p class="whitespace-pre-wrap text-sm text-textcolor2">
                                                {shift.note}
                                            </p>{/if}
                                    </div>
                                {/if}
                            {/each}
                        </div>
                        {#if isOpen}<MemoryRelationshipHistory
                                history={group.history}
                                {resolveMeta}
                                {open}
                                {disabled}
                            />{/if}
                    </li>
                {:else}<li class="py-3 text-sm text-textcolor2">{text.noMatches}</li>{/each}
            </ul>
            {#if filtered.length > SHIFTS_AT_ONCE}
                <button
                    type="button"
                    class="self-start text-xs text-textcolor2 hover:text-textcolor"
                    data-memory-page-shifts-all
                    onclick={() => (all = !all)}>{all ? text.collapse : text.showAll(filtered.length)}</button
                >
            {/if}
        {:else}
            <MemoryOneHop {pageId} {groups} {resolveMeta} {onSelectPage} {open} {disabled} />
        {/if}
    </section>
{/if}
