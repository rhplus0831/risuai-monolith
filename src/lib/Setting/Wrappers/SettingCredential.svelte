<script lang="ts">
    import type { SettingItem, SettingContext } from "src/ts/setting/types";
    import { getLabel } from "src/ts/setting/utils";
    import SecretInput from "src/lib/UI/GUI/SecretInput.svelte";
    import Help from "src/lib/Others/Help.svelte";

    let { item }: { item: SettingItem; ctx: SettingContext } = $props();
</script>

{#if item.credential}
    <span class="text-textcolor {item.classes ?? ''}">
        {getLabel(item)}
        {#if item.helpKey}<Help key={item.helpKey as any} />{/if}
    </span>
    <SecretInput kind={item.credential.kind} path={item.credential.path} placeholder={item.options?.placeholder} />
{/if}
