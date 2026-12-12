<script lang="ts">
    import { deviceLinkSettingsHeader, deviceLinkSettingsSections } from "src/ts/setting/deviceLinkSettingsData";
    import SettingRenderer from "../SettingRenderer.svelte";
    import SettingsSections from "../SettingsSections.svelte";
    import { setCustomComponents } from "src/ts/setting/customComponents";
    import DeviceNameInput from "./Device/DeviceNameInput.svelte";
    import HostModeButton from "./Device/HostModeButton.svelte";
    import HandoffToggles from "./Device/HandoffToggles.svelte";
    import RemoteHostControls from "./Device/RemoteHostControls.svelte";

    setCustomComponents<"DeviceLink">({ DeviceNameInput, HostModeButton, HandoffToggles, RemoteHostControls });

    /** The header items, then each section of `deviceLinkSettingsSections` with a rule between them. */
</script>

<SettingRenderer items={deviceLinkSettingsHeader} />
{#each deviceLinkSettingsSections as section, index (section.id)}
    {#if index > 0}
        <hr class="mt-6 border-darkborderc" />
    {/if}
    <SettingsSections sections={[section]} />
{/each}
