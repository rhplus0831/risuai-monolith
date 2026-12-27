<script lang="ts">
    import { ArrowDown, ArrowUp, ArrowUpDownIcon, GripVerticalIcon, XIcon } from "@lucide/svelte";
    import { onDestroy, onMount } from "svelte";
    import Sortable from "sortablejs/modular/sortable.core.esm.js";
    import { language } from "src/lang";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { recordValueIdentity } from "src/ts/storage/records.svelte";
    import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";
    import { sortableOptions } from "src/ts/util";
    import Button from "../UI/GUI/Button.svelte";

    interface Props {
        onclose: () => void;
        onapply?: () => void;
    }

    interface PluginOrderRow {
        readonly identity: symbol;
        readonly name: string;
        readonly label: string;
        readonly enabled: boolean;
    }

    let { onclose, onapply }: Props = $props();

    const isMovable = (p: RisuPlugin) => p.version === "3.0";
    // Snapshot plain fields so concurrent remote replacements cannot detach rows held in local modal state.
    const originalMovable: PluginOrderRow[] = (settings.plugins ?? []).filter(isMovable).map((p) => ({
        identity: recordValueIdentity(p),
        name: p.name,
        label: p.displayName ?? p.name,
        enabled: Boolean(p.enabled),
    }));

    // Stage the order locally and write settings.plugins only on Apply so Cancel changes nothing.
    let movable: PluginOrderRow[] = $state.raw([...originalMovable]);
    let listElement: HTMLDivElement = $state();
    let sortable: Sortable | null = null;
    let startNextNode: Node | null = null;
    let pressedBackdrop = false;

    const changed = $derived(movable.some((p, i) => p.identity !== originalMovable[i].identity));

    onMount(() => {
        sortable = Sortable.create(listElement, {
            ...sortableOptions,
            // Shorter touch hold than the shared 300ms.
            delay: 70,
            // Arrow taps must not start a drag; preventOnFilter: false keeps their click.
            filter: ".no-sort, button",
            preventOnFilter: false,
            animation: 150,
            // No browser drag image; the row itself moves.
            forceFallback: true,
            fallbackOnBody: true,
            fallbackTolerance: 3,
            fallbackClass: "plugin-order-fallback",
            ghostClass: "plugin-order-ghost",
            chosenClass: "plugin-order-chosen",
            onStart: (evt) => {
                // Capture the following sibling node instead of an index so the last row stays before Svelte's list anchor.
                startNextNode = evt.item.nextSibling;
            },
            onEnd: (evt) => {
                const nextNode = startNextNode;
                startNextNode = null;
                if (evt.oldIndex === undefined || evt.newIndex === undefined || evt.oldIndex === evt.newIndex) {
                    return;
                }
                // Cancel the slide animation and restore the DOM node so Svelte stays the sole owner of list order.
                for (const child of Array.from(evt.from.children) as HTMLElement[]) {
                    child.style.transform = "";
                    child.style.transition = "";
                }
                evt.from.insertBefore(evt.item, nextNode);
                move(evt.oldIndex, evt.newIndex);
            },
        });
    });

    onDestroy(() => {
        sortable?.destroy();
    });

    function move(from: number, to: number) {
        const next = [...movable];
        const [plugin] = next.splice(from, 1);
        next.splice(to, 0, plugin);
        movable = next;
    }

    function apply() {
        if (changed) {
            // Reconcile against the live settings.plugins list by name so concurrent edits or additions stay intact.
            const current: RisuPlugin[] = settings.plugins ?? [];
            const currentMovable = current.filter(isMovable);
            const currentNonMovable = current.filter((p) => !isMovable(p));
            const remaining = new Map<string, RisuPlugin[]>();
            for (const plugin of currentMovable) {
                const bucket = remaining.get(plugin.name);
                if (bucket) bucket.push(plugin);
                else remaining.set(plugin.name, [plugin]);
            }
            const sorted: RisuPlugin[] = [];
            for (const plugin of movable) {
                const bucket = remaining.get(plugin.name);
                if (bucket && bucket.length > 0) {
                    sorted.push(bucket.shift()!);
                }
            }
            const taken = new Set(sorted);
            const added = currentMovable.filter((p) => !taken.has(p));
            const nextMovable = [...sorted, ...added];
            if (nextMovable.some((p, i) => p !== currentMovable[i])) {
                settings.plugins = [...nextMovable, ...currentNonMovable];
                onapply?.();
            }
        }
        onclose();
    }
</script>

{#snippet badge(text: string)}
    <span class="shrink-0 px-2 py-0.5 rounded text-xs font-medium bg-textcolor/10 text-textcolor/60">{text}</span>
{/snippet}

{#snippet row(plugin: PluginOrderRow, index: number)}
    <div
        class="flex items-center gap-2 px-3 py-2 rounded-md border border-darkborderc bg-textcolor/5 cursor-grab hover:bg-textcolor/10 transition-colors"
        class:opacity-50={!plugin.enabled}
    >
        <GripVerticalIcon size={16} class="shrink-0 text-textcolor2" />
        <span class="plugin-order-number shrink-0 w-5 text-center text-sm text-textcolor2"></span>
        <span class="flex-1 min-w-0 truncate text-sm text-textcolor">{plugin.label}</span>
        {#if !plugin.enabled}
            {@render badge(language.disabled)}
        {/if}
        <button
            type="button"
            class="plugin-order-up shrink-0 p-1 text-textcolor2 hover:text-textcolor transition-colors"
            disabled={index === 0}
            aria-label="Move up"
            onclick={() => move(index, index - 1)}
        >
            <ArrowUp size={16} />
        </button>
        <button
            type="button"
            class="plugin-order-down shrink-0 p-1 text-textcolor2 hover:text-textcolor transition-colors"
            disabled={index === movable.length - 1}
            aria-label="Move down"
            onclick={() => move(index, index + 1)}
        >
            <ArrowDown size={16} />
        </button>
    </div>
{/snippet}

<!-- Close only when the press also started on the backdrop; a drag released outside the window would otherwise close it. -->
<div
    class="fixed inset-0 z-50 bg-black/60 flex justify-center items-center p-4"
    role="presentation"
    onpointerdown={(e) => {
        pressedBackdrop = e.target === e.currentTarget;
    }}
    onclick={(e) => {
        if (pressedBackdrop && e.target === e.currentTarget) onclose();
    }}
>
    <div class="bg-darkbg rounded-lg flex flex-col w-full max-w-lg max-h-[90vh] overflow-hidden shadow-xl">
        <div class="flex items-center justify-between gap-2 px-5 py-3 border-b border-textcolor/10 shrink-0">
            <span class="flex items-center gap-2 min-w-0 text-base font-semibold text-textcolor/90">
                <ArrowUpDownIcon size={18} class="shrink-0" />
                <span class="truncate">{language.pluginLoadOrder}</span>
            </span>
            <button
                type="button"
                class="text-textcolor/50 hover:text-textcolor/90 transition-colors"
                onclick={onclose}
                aria-label="Close"
            >
                <XIcon size={18} />
            </button>
        </div>

        <div class="overflow-y-auto flex-1 px-5 py-4 flex flex-col gap-3 break-any">
            <p class="text-sm text-textcolor/70">{language.pluginLoadOrderDesc}</p>
            <div class="plugin-order-list flex flex-col gap-1.5" bind:this={listElement}>
                {#each movable as plugin, i (plugin.identity)}
                    {@render row(plugin, i)}
                {/each}
            </div>
        </div>

        <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-textcolor/10 shrink-0">
            <Button styled="outlined" size="sm" onclick={onclose}>{language.cancel}</Button>
            <Button size="sm" onclick={apply} disabled={!changed}>{language.apply}</Button>
        </div>
    </div>
</div>

<style>
    :global(.plugin-order-fallback) {
        opacity: 0 !important;
    }

    :global(.plugin-order-ghost) {
        background-color: var(--risu-theme-selected);
        border-color: var(--risu-theme-borderc);
    }

    /* Touch only: a mouse has no delay, so this would flash on every arrow click. */
    @media (pointer: coarse) {
        :global(.plugin-order-chosen) {
            background-color: var(--risu-theme-selected);
            border-color: var(--risu-theme-borderc);
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
        }
    }

    /* Numbered by CSS so the numbers follow the rows during a drag. */
    .plugin-order-list {
        counter-reset: plugin-order;
    }

    .plugin-order-list > :global(div) {
        counter-increment: plugin-order;
    }

    .plugin-order-number::before {
        content: counter(plugin-order);
    }

    /* Dimmed by DOM position so end arrows follow rows during a drag. */
    .plugin-order-list > div:first-child .plugin-order-up,
    .plugin-order-list > div:last-child .plugin-order-down {
        opacity: 0.3;
    }
</style>
