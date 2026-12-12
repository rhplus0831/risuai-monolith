<script lang="ts">
    import type { Component } from "svelte";
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { customComponents } from "src/ts/setting/customComponents";

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item }: Props = $props();
    let CustomComponent: Component<any> | null = $derived(item.componentId ? customComponents[item.componentId] : null);
</script>

{#if CustomComponent}
    <CustomComponent {...item.componentProps} />
{/if}
