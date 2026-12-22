<script lang="ts">
    import type { DynamicSlotFigures } from "../../../shared/contextReport.ts";
    import { dynamicSectionRows } from "./dynamicSectionRows";

    /**
     * One request's `dynamic` card as `dynamicSectionRows` describes it: the context meter's dynamic block and
     * the prompt inspector's per-request diagnostics both mount it, so both read the same figures. `totals`
     * adds what the card sent, which the meter shows in its own heading.
     */
    interface Props {
        figures: DynamicSlotFigures;
        totals?: boolean;
    }

    let { figures, totals = false }: Props = $props();

    const rows = $derived(dynamicSectionRows(figures, { totals }));
</script>

{#if rows.length > 0}
    <dl
        class="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs text-textcolor2"
        data-dynamic-section-details
    >
        {#each rows as row (row.key)}
            <dt class="min-w-0" title={row.help}>{row.label}</dt>
            <dd
                class="min-w-0 text-right tabular-nums {row.reached ? 'font-semibold text-textcolor' : ''}"
                data-dynamic-row={row.key}
                data-dynamic-reached={row.reached ? "true" : undefined}
            >
                {row.value}
            </dd>
        {/each}
    </dl>
{/if}
