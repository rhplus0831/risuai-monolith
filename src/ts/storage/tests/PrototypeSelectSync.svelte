<script lang="ts">
    // Test-only: exercise a select's function binding over the prototype root holder
    // (`prototypeRegistry.ts`). Only explicit choices write to the selected record.
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { candidateGetSettingValue, candidateSetSettingValue } from "./prototypeRegistry";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let processedOptions = $derived(
        (item.options?.selectOptions ?? []).filter((opt) => !opt.condition || opt.condition(ctx)),
    );
</script>

<SelectInput
    bind:value={() => candidateGetSettingValue(item, ctx) ?? null, (v) => candidateSetSettingValue(item, v, ctx)}
>
    {#each processedOptions as opt}
        <OptionInput value={opt.value}>{opt.label}</OptionInput>
    {/each}
</SelectInput>
