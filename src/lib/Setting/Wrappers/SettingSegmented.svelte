<script lang="ts">
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { getLabel, getSettingValue, updateSettingValue } from "src/ts/setting/utils";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import { language } from "src/lang";

    /**
     * Presets can be shared across models. When the current model hides the saved choice, leave
     * every segment unpressed so the user can explicitly choose any available value.
     */

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    // Transform options: filter by condition + resolve labelKey translations
    let processedOptions = $derived(
        (item.options?.segmentOptions ?? [])
            .filter((opt) => !opt.condition || opt.condition(ctx))
            .map((opt) => ({
                value: opt.value,
                label: opt.labelKey ? ((language as any)[opt.labelKey] ?? opt.label ?? "") : (opt.label ?? ""),
            })),
    );
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.showExperimental}<Help key="experimental" />{/if}
    {#if item.helpKey}<Help key={item.helpKey as any} unrecommended={item.helpUnrecommended ?? false} />{/if}
</span>
<SegmentedControl
    margin={false}
    bind:value={() => getSettingValue(item, ctx), (value) => updateSettingValue(item, value, ctx)}
    options={processedOptions}
/>
