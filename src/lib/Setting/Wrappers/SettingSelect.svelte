<script lang="ts">
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { getLabel, getSettingValue, updateSettingValue } from "src/ts/setting/utils";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import { language } from "src/lang";

    /**
     * Show a saved choice outside the available options as disabled until the user replaces it.
     * An option's `labelKey` has no label fallback; missing translations rely on `src/lang/index.ts`'s merge.
     */

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let processedOptions = $derived(
        (item.options?.selectOptions ?? []).filter((opt) => !opt.condition || opt.condition(ctx)),
    );

    // Svelte initializes an undefined binding from the first selected option on mount.
    let value = $derived(getSettingValue(item, ctx) ?? null);
    let unavailable = $derived(typeof value === "string" && !processedOptions.some((opt) => opt.value === value));
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={item.helpKey as any} />{/if}
</span>
<SelectInput bind:value={() => value, (v) => updateSettingValue(item, v, ctx)}>
    {#if unavailable}
        <OptionInput {value} disabled selected>{value}</OptionInput>
    {/if}
    {#each processedOptions as opt}
        <OptionInput value={opt.value}>
            {opt.labelKey ? (language as any)[opt.labelKey] : opt.label}
        </OptionInput>
    {/each}
</SelectInput>
