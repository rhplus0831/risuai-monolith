<script>
    import { ChevronDown, ChevronUp } from "@lucide/svelte";
    import { language } from "../../lang";

    /** @type {{list?: any}} */
    let { list = $bindable([]) } = $props();

    /**
     * Swaps an item with its neighbor. Up on the first item and Down on the last one take the only
     * neighbor there is, so a single item has none and stays.
     * @param {number} i
     * @param {number} neighbor
     */
    function swap(i, neighbor) {
        if (neighbor < 0 || neighbor >= list.length) return;
        const tempList = list;
        const temp = tempList[i];
        tempList[i] = tempList[neighbor];
        tempList[neighbor] = temp;
        list = tempList;
    }
</script>

<div class="list flex flex-col rounded-md border border-selected">
    {#each list as n, i}
        <div class="w-full h-10 flex items-center">
            <span class="ml-2 grow">{language.formating[n]}</span>
            <button class="mr-1" onclick={() => swap(i, i !== 0 ? i - 1 : i + 1)}><ChevronUp /></button>
            <button class="mr-1" onclick={() => swap(i, i !== list.length - 1 ? i + 1 : i - 1)}><ChevronDown /></button>
        </div>
        {#if i !== list.length - 1}
            <div class="border-t w-full border-selected"></div>
        {/if}
    {/each}
</div>
