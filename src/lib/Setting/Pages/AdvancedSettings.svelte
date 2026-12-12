<script lang="ts">
    import { advancedSettingsHeader, advancedSettingsSections } from "src/ts/setting/advancedSettingsData";
    import SettingRenderer from "../SettingRenderer.svelte";
    import SettingsSections from "../SettingsSections.svelte";
    import { setCustomComponents } from "src/ts/setting/customComponents";
    import SettingsExportButtons from "./Advanced/SettingsExportButtons.svelte";
    import DiagnosticsPanel from "./Advanced/DiagnosticsPanel.svelte";
    import BrowserLogPanel from "./Advanced/BrowserLogPanel.svelte";
    import TrafficPanel from "./Advanced/TrafficPanel.svelte";

    setCustomComponents<"Advanced">({ SettingsExportButtons, DiagnosticsPanel, BrowserLogPanel, TrafficPanel });
</script>

<SettingRenderer items={advancedSettingsHeader} />
<SettingsSections sections={advancedSettingsSections} />
