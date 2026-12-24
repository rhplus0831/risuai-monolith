<script lang="ts">
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { getLabel, getSettingValue, updateSettingValue } from "src/ts/setting/utils";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import Help from "src/lib/Others/Help.svelte";

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    function commit(value: number) {
        const { min, max, clampOnCommit, writeOnCommit } = item.options ?? {};
        if (!Number.isFinite(value)) {
            if (clampOnCommit && !writeOnCommit) updateSettingValue(item, clampOnCommit.defaultValue, ctx);
        } else if (!clampOnCommit) {
            if (writeOnCommit) updateSettingValue(item, value, ctx);
        } else if (clampOnCommit.normalize) {
            updateSettingValue(item, clampOnCommit.normalize(value), ctx);
        } else if (min !== undefined && max !== undefined) {
            const whole = clampOnCommit.wholeNumber ? Math.floor(value) : value;
            updateSettingValue(item, Math.min(max, Math.max(min, whole)), ctx);
        }
    }

    function onChange(input: HTMLInputElement) {
        const value = input.valueAsNumber;
        if (!item.options?.writeOnCommit || input === document.activeElement) {
            commit(value);
            return;
        }
        // Chrome also fires `change` while it removes an edited box, which would save a number the page closed over.
        // By the next microtask that removal is complete and the box is out of the document.
        queueMicrotask(() => {
            if (input.isConnected) commit(value);
        });
    }
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={item.helpKey as any} />{/if}
</span>
<NumberInput
    marginBottom={false}
    size="sm"
    min={item.options?.min}
    max={item.options?.max}
    bind:value={
        () => getSettingValue(item, ctx),
        (value) => {
            if (item.options?.writeOnCommit) return;
            if (!item.options?.clampOnCommit || Number.isFinite(value)) {
                updateSettingValue(item, value, ctx);
            }
        }
    }
    onChange={(event) => onChange(event.currentTarget)}
/>
