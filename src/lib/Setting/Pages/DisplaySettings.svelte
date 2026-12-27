<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { language } from "src/lang";
    import { takeRequestedDisplayTab } from "src/ts/setting/settingJump.svelte";
    import { languageText } from "src/ts/setting/utils";
    import SettingsSections from "../SettingsSections.svelte";
    import { setCustomComponents } from "src/ts/setting/customComponents";
    import ColorSchemeSelect from "./Display/ColorSchemeSelect.svelte";
    import CssImportHosts from "./Display/CssImportHosts.svelte";
    import CustomColorSchemeEditor from "./Display/CustomColorSchemeEditor.svelte";
    import CustomTextThemeEditor from "./Display/CustomTextThemeEditor.svelte";
    import CustomBackgroundToggle from "./Display/CustomBackgroundToggle.svelte";
    import NullableTextColorToggle from "./Display/NullableTextColorToggle.svelte";
    import NotificationToggle from "./Display/NotificationToggle.svelte";
    import { displaySettingsSections, displaySettingsTabs } from "src/ts/setting/displaySettingsData.svelte";

    setCustomComponents<"Display">({
        ColorSchemeSelect,
        CssImportHosts,
        CustomColorSchemeEditor,
        CustomTextThemeEditor,
        CustomBackgroundToggle,
        NullableTextColorToggle,
        NotificationToggle,
    });

    /**
     * Heading/tab bar and the selected tab's sections. At mount, consume `takeRequestedDisplayTab`
     * from `src/ts/setting/settingJump.svelte.ts`, defaulting to Theme. `useLegacyGUI`, also
     * read at mount, removes the tab bar and stacks `displaySettingsSections` in tab order (-1).
     */

    const requestedId = takeRequestedDisplayTab();
    const requestedTab = Math.max(
        0,
        displaySettingsTabs.findIndex((tab) => tab.id === requestedId),
    );
    let submenu = $state(settings.ui.useLegacyGUI ? -1 : requestedTab);
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.display}</h2>

{#if submenu !== -1}
    <!-- Four columns, or two rows of two on a phone; the hairlines are the grid's gaps. -->
    <div
        class="mb-4 grid shrink-0 grid-cols-2 gap-px overflow-hidden rounded-md border border-darkborderc bg-darkborderc sm:grid-cols-4 risu-seg-grid"
    >
        {#each displaySettingsTabs as tab, index (tab.id)}
            <button
                onclick={() => {
                    submenu = index;
                }}
                class="min-h-12 p-2"
                class:bg-bgcolor={submenu !== index}
                class:bg-darkbutton={submenu === index}
                aria-pressed={submenu === index}
            >
                <span>{languageText(tab.labelKey)}</span>
            </button>
        {/each}
    </div>
    <SettingsSections sections={displaySettingsTabs[submenu].sections} />
{:else}
    <SettingsSections sections={displaySettingsSections} />
{/if}
