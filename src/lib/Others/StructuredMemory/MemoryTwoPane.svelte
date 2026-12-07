<script lang="ts">
    import { onMount, untrack, type Snippet } from "svelte";
    import type { HTMLAttributes } from "svelte/elements";

    let {
        listHeader,
        list,
        header,
        body,
        pane = $bindable("list"),
        narrow = "switch",
        resetKey = null,
        backLabel,
        detailAttributes = {},
    }: {
        listHeader?: Snippet;
        list: Snippet;
        header?: Snippet;
        body: Snippet;
        pane?: "list" | "detail";
        narrow?: "switch" | "detail";
        resetKey?: string | number | null;
        backLabel: string;
        detailAttributes?: HTMLAttributes<HTMLDivElement>;
    } = $props();

    let detailPane: HTMLDivElement | undefined = $state();
    let detailBody: HTMLDivElement | undefined = $state();
    let wide = $state(false);
    const effectivePane = $derived(narrow === "detail" ? "detail" : pane);
    // Mounting a held record must leave its entry highlight's scroll alone.
    let previousResetKey = untrack(() => resetKey);
    let resetPending = false;

    onMount(() => {
        const media = window.matchMedia("(min-width: 640px)");
        const update = () => (wide = media.matches);
        update();
        media.addEventListener("change", update);
        return () => media.removeEventListener("change", update);
    });

    $effect.pre(() => {
        if (resetKey !== previousResetKey) {
            previousResetKey = resetKey;
            resetPending = true;
        }
        if (!detailPane || !detailBody || (effectivePane !== "detail" && !wide) || !resetPending) return;

        // Apply the impending reveal before scrolling: Chromium ignores scrollTop inside display:none.
        // Doing this before render also lets history-entry and search-hit effects scroll afterward.
        if (effectivePane === "detail") {
            detailPane.classList.remove("hidden");
            detailPane.classList.add("flex");
        }
        detailBody.scrollTop = 0;
        resetPending = false;
    });
</script>

<div class="flex flex-1 min-w-0 min-h-80 gap-3" data-memory-two-pane data-pane={effectivePane}>
    <div
        class="flex-col flex-1 min-w-0 min-h-0 gap-2 sm:flex sm:w-52 sm:flex-none"
        class:flex={effectivePane === "list"}
        class:hidden={effectivePane !== "list"}
    >
        {#if listHeader}
            <div class="shrink-0">{@render listHeader()}</div>
        {/if}
        <div class="flex-1 min-h-0 overflow-y-auto" data-memory-pane-list>
            <div class="flex flex-col min-w-0 gap-2">{@render list()}</div>
        </div>
    </div>
    <div
        {...detailAttributes}
        class="flex-col flex-1 min-w-0 min-h-0 gap-2 sm:flex"
        class:flex={effectivePane === "detail"}
        class:hidden={effectivePane !== "detail"}
        bind:this={detailPane}
    >
        {#if narrow === "switch" && effectivePane === "detail"}
            <button
                type="button"
                class="self-start shrink-0 px-2 py-1 text-xs transition-colors border rounded-md border-darkborderc text-textcolor2 hover:text-textcolor sm:hidden"
                onclick={() => (pane = "list")}
                data-memory-pane-back
            >
                {backLabel}
            </button>
        {/if}
        {#if header}
            <div class="shrink-0">{@render header()}</div>
        {/if}
        <div class="flex-1 min-h-0 overflow-y-auto" bind:this={detailBody} data-memory-pane-body>
            <div class="flex flex-col min-w-0 gap-2">{@render body()}</div>
        </div>
    </div>
</div>
