<script lang="ts">
    import { translationSettingsHeader, translationSettingsSections } from "src/ts/setting/translationSettingsData";
    import SettingRenderer from "../SettingRenderer.svelte";
    import SettingsSections from "../SettingsSections.svelte";
    import { setCustomComponents } from "src/ts/setting/customComponents";
    import TranslatorPresetSettings from "./Translation/TranslatorPresetSettings.svelte";

    setCustomComponents<"Translation">({ TranslatorPresetSettings });
</script>

<SettingRenderer items={translationSettingsHeader} />
<SettingsSections sections={translationSettingsSections} />
