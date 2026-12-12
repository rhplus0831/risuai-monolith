<script lang="ts">
    import type { Component } from "svelte";
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { getCustomComponents } from "src/ts/setting/customComponents";

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    const customComponents = getCustomComponents();
    let { item }: Props = $props();
    let CustomComponent: Component<any> | null = $derived(item.componentId ? customComponents[item.componentId] : null);
</script>

{#if CustomComponent}
    <CustomComponent {...item.componentProps} />
{/if}
