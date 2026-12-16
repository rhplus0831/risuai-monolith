import type { SettingItem, SettingSection } from "./types";
import { itemsById } from "./sections";

/**
 * Global prompt-cache options rendered at the bottom of the Parameters & Cache tab in
 * `src/lib/Setting/Pages/PromptPresetSettings.svelte`. Keeps the stable `adv.exp.cachePoint` id.
 */
export const promptCacheGlobalItems: SettingItem[] = [
    {
        id: "adv.exp.cachePoint",
        type: "check",
        labelKey: "automaticCachePoint",
        bindKey: "automaticCachePoint",
        helpKey: "automaticCachePoint",
        showExperimental: true,
        keywords: ["cache", "point", "prompt", "automatic", "experimental", "lorebook", "dynamic"],
    },
];

/** The Prompt Cache section in Parameters & Cache (`PromptPresetSettings.svelte`). */
export const promptCacheSections: SettingSection[] = [
    {
        id: "prompt.cache",
        labelKey: "promptCacheSection.title",
        items: promptCacheGlobalItems,
    },
];

/**
 * Registry items below the handwritten Others-tab accordions in
 * `src/lib/Setting/Pages/PromptPresetSettings.svelte`: global `providers`/`ui` options shared by every preset.
 */

export const promptSettingsItems: SettingItem[] = [
    {
        id: "adv.addPrompt",
        type: "text",
        labelKey: "additionalPrompt",
        bindKey: "additionalPrompt",
        helpKey: "additionalPrompt",
    },
    {
        id: "adv.descPrefix",
        type: "text",
        labelKey: "descriptionPrefix",
        bindKey: "descriptionPrefix",
    },
    {
        id: "adv.presetChain",
        type: "text",
        labelKey: "presetChain",
        bindKey: "presetChain",
        helpKey: "presetChain",
        options: { placeholder: "Leave it blank to not use" },
    },
    {
        id: "adv.sayNothing",
        type: "check",
        labelKey: "sayNothing",
        bindKey: "useSayNothing",
        helpKey: "sayNothing",
    },
    {
        id: "adv.cot",
        type: "check",
        labelKey: "cot",
        bindKey: "chainOfThought",
        condition: (ctx) => ctx.settings.ui.showUnrecommended,
        helpKey: "customChainOfThought",
        helpUnrecommended: true,
    },
    // From Display, by way of Advanced.
    {
        id: "display.showPromptComparison",
        type: "check",
        labelKey: "showPromptComparison",
        bindKey: "showPromptComparison",
        keywords: ["prompt", "comparison"],
    },
    {
        type: "custom",
        id: "adv.banChar",
        componentId: "BanCharacterSetSettings",
    },
];

/** The Others tab's sections, below its handwritten accordions. */
export const promptSettingsSections: SettingSection[] = [
    {
        id: "prompt.advanced",
        labelKey: "settingsSectionPromptAdvanced",
        descriptionKey: "settingsSectionPromptAdvancedDesc",
        collapsible: true,
        items: itemsById(promptSettingsItems, [
            "adv.addPrompt",
            "adv.descPrefix",
            "adv.presetChain",
            "adv.sayNothing",
            "adv.cot",
            "display.showPromptComparison",
            "adv.banChar",
        ]),
    },
];
