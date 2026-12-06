<script lang="ts">
    import { tick } from "svelte";
    import { language } from "src/lang";
    import type { MemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import {
        filterCounterpartyGroups,
        relationshipMeta,
        sortCounterpartyGroups,
        type CounterpartyGroup,
        type ResolveRelationshipMeta,
    } from "./relationshipGraph";
    import MemoryRelationshipHistory from "./MemoryRelationshipHistory.svelte";

    let {
        pageId,
        groups,
        resolveMeta,
        onSelectPage,
        open,
        disabled = false,
    }: {
        pageId: string;
        groups: readonly CounterpartyGroup[];
        resolveMeta: ResolveRelationshipMeta;
        onSelectPage: (id: string) => void;
        open: (target: MemoryPanelTarget) => void;
        disabled?: boolean;
    } = $props();
    const text = language.structuredMemory.relationships;
    const uid = $props.id();
    const markerId = `${uid}-hop-arrow`;
    let cap = $state(8);
    let onlyCharacters = $state(false);
    let query = $state("");
    let selected = $state<string | null>(null);
    let hovered = $state<string | null>(null);
    let stage = $state<HTMLDivElement>();
    let curves = $state<{ other: string; side: string; d: string }[]>([]);
    const shown = $derived(
        sortCounterpartyGroups(filterCounterpartyGroups(groups, { onlyCharacters, query }), "count").slice(
            0,
            cap || undefined,
        ),
    );
    const selectedGroup = $derived(shown.find(({ other }) => other === selected));
    const active = $derived(hovered ?? selected);
    const center = $derived(relationshipMeta(pageId, resolveMeta));

    function measure() {
        if (!stage) return;
        const root = stage.getBoundingClientRect();
        const middle = stage.querySelector<HTMLElement>("[data-hop-center]")?.getBoundingClientRect();
        if (!middle || root.width <= 0 || root.height <= 0 || middle.width <= 0) {
            curves = [];
            return;
        }
        curves = [...stage.querySelectorAll<HTMLButtonElement>("[data-hop-other]")].flatMap((element) => {
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return [];
            const incoming = element.dataset.hopSide === "in";
            const sx = (incoming ? rect.right : middle.right) - root.left;
            const sy = (incoming ? (rect.top + rect.bottom) / 2 : (middle.top + middle.bottom) / 2) - root.top;
            const tx = (incoming ? middle.left : rect.left) - root.left;
            const ty = (incoming ? (middle.top + middle.bottom) / 2 : (rect.top + rect.bottom) / 2) - root.top;
            const mx = (sx + tx) / 2;
            return [
                {
                    other: element.dataset.hopOther!,
                    side: incoming ? "in" : "out",
                    d: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`,
                },
            ];
        });
    }
    $effect(() => {
        shown;
        const element = stage;
        let live = true;
        void tick().then(() => {
            if (live) measure();
        });
        const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
        if (element) observer?.observe(element);
        return () => {
            live = false;
            observer?.disconnect();
        };
    });
</script>

<svelte:window onresize={measure} />

{#snippet card(group: CounterpartyGroup, side: "in" | "out")}
    {@const shift = side === "in" ? group.latestIn : group.latestOut}
    <button
        type="button"
        class="relative z-10 min-w-0 rounded-lg border border-darkborderc bg-darkbg p-3 text-left transition-opacity hover:bg-darkbutton"
        class:bg-selected={selected === group.other}
        class:opacity-30={active !== null && active !== group.other}
        aria-pressed={selected === group.other}
        data-hop-other={group.other}
        data-hop-side={side}
        onpointerenter={() => (hovered = group.other)}
        onpointerleave={() => (hovered = null)}
        onfocus={() => (hovered = group.other)}
        onblur={() => (hovered = null)}
        onclick={() => (selected = group.other)}
        ondblclick={() => {
            if (!disabled && !group.meta.missing) onSelectPage(group.other);
        }}
    >
        <span class="block truncate text-sm font-semibold">{group.meta.title}</span>
        <span class="mt-1 block break-words text-xs text-textcolor2"
            >{side === "in" ? "←" : "→"} {shift?.direction || text.noDirection}</span
        >
        {#if group.mutual}<span class="mt-1 block text-xs text-textcolor2">{text.mutualBadge}</span>{/if}
    </button>
{/snippet}

<div class="flex flex-wrap items-center gap-2 text-xs">
    {#each [8, 15, 0] as value}
        <button
            type="button"
            class="rounded-full border border-darkborderc px-2.5 py-1 hover:bg-darkbutton"
            class:bg-selected={cap === value}
            aria-pressed={cap === value}
            onclick={() => (cap = value)}>{value ? text.top(value) : text.all}</button
        >
    {/each}
    <label class="flex items-center gap-1"
        ><input type="checkbox" bind:checked={onlyCharacters} />{text.onlyCharacters}</label
    >
    <input
        type="search"
        class="min-w-0 rounded-md border border-darkborderc bg-darkbg px-2 py-1"
        aria-label={text.nameFilter}
        placeholder={text.nameFilter}
        bind:value={query}
    />
</div>
<p class="text-xs text-textcolor2">{text.oneHopHelp}</p>
<div
    class="relative hidden grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)] gap-6 rounded-lg border border-darkborderc p-3 sm:grid"
    bind:this={stage}
>
    <svg class="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        <defs
            ><marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"
                ><path d="M 0 1 L 9 5 L 0 9" fill="#8ba3c7" /></marker
            ></defs
        >
        {#each curves as curve}
            <path
                d={curve.d}
                fill="none"
                stroke={curve.side === "in" ? "#fb923c" : "#60a5fa"}
                stroke-width={active === curve.other ? 2.5 : 1.5}
                opacity={active && active !== curve.other ? 0.12 : 0.7}
                marker-end={`url(#${markerId})`}
            />
        {/each}
    </svg>
    <div class="flex min-w-0 flex-col gap-3">
        <h4 class="text-xs text-textcolor2">{text.incoming}</h4>
        {#each shown.filter((group) => group.latestIn) as group (group.other)}{@render card(group, "in")}{/each}
    </div>
    <div class="flex min-w-0 items-center justify-center">
        <div
            class="relative z-10 w-full break-words rounded-xl border border-darkborderc bg-selected p-3 text-center text-sm font-semibold"
            data-hop-center
        >
            {center.title}
        </div>
    </div>
    <div class="flex min-w-0 flex-col gap-3">
        <h4 class="text-xs text-textcolor2">{text.outgoing}</h4>
        {#each shown.filter((group) => group.latestOut) as group (group.other)}{@render card(group, "out")}{/each}
    </div>
</div>
<div class="flex min-w-0 flex-col gap-3 sm:hidden">
    <h4 class="text-xs text-textcolor2">{text.incoming}</h4>
    <div class="grid grid-cols-2 gap-2">
        {#each shown.filter((group) => group.latestIn) as group (group.other)}{@render card(group, "in")}{/each}
    </div>
    <div class="break-words rounded-xl border border-darkborderc bg-selected p-3 text-center font-semibold">
        {center.title}
    </div>
    <h4 class="text-xs text-textcolor2">{text.outgoing}</h4>
    <div class="grid grid-cols-2 gap-2">
        {#each shown.filter((group) => group.latestOut) as group (group.other)}{@render card(group, "out")}{/each}
    </div>
</div>
{#if !shown.length}<p class="text-sm text-textcolor2">{text.noMatches}</p>{/if}
{#if selectedGroup}
    <aside
        class="min-w-0 space-y-3 rounded-lg border border-darkborderc bg-darkbutton/30 p-3"
        data-memory-onehop-inspector
    >
        <div class="flex flex-wrap items-center justify-between gap-2">
            <h4 class="font-semibold">{selectedGroup.meta.title}</h4>
            <button
                type="button"
                class="rounded-md border border-darkborderc px-2 py-1 text-xs disabled:opacity-50"
                disabled={disabled || selectedGroup.meta.missing}
                onclick={() => onSelectPage(selectedGroup.other)}>{text.centerOn(selectedGroup.meta.title)}</button
            >
        </div>
        <MemoryRelationshipHistory history={selectedGroup.history} {resolveMeta} {open} {disabled} />
    </aside>
{/if}
