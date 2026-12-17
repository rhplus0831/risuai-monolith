import type { SettingItem, SettingSection } from "./types";
import { itemsById } from "./sections";

// The Memory page (`MemorySettings.svelte`, handwritten) renders these items, moved from Advanced and
// Accessibility: the dynamic-slot toggle at the top and the lorebook limits and options in their own
// section at the end of the page.
export const memorySettingsItems: SettingItem[] = [
    {
        id: "memory.preferDynamicSlot",
        type: "check",
        labelKey: "preferDynamicSlot",
        bindKey: "preferDynamicSlot",
        keywords: ["dynamic", "slot", "cache", "prompt", "memory", "lorebook"],
    },
    {
        id: "adv.lbDepth",
        type: "number",
        labelKey: "loreBookDepth",
        bindKey: "loreBookDepth",
        options: { min: 0, max: 20 },
    },
    {
        id: "adv.lbToken",
        type: "number",
        labelKey: "loreBookToken",
        bindKey: "loreBookToken",
        options: { min: 0 },
    },
    {
        id: "acc.localActivationInGlobalLorebook",
        type: "check",
        labelKey: "localActivationInGlobalLorebook",
        bindKey: "localActivationInGlobalLorebook",
        keywords: ["local", "activation", "global", "lorebook"],
    },
    {
        id: "acc.bulkEnabling",
        type: "check",
        labelKey: "bulkEnabling",
        bindKey: "bulkEnabling",
        keywords: ["bulk", "enable", "multiple"],
    },
];

/** Rendered at the very top of `MemorySettings.svelte`. */
export const memoryTopItems: SettingItem[] = itemsById(memorySettingsItems, ["memory.preferDynamicSlot"]);

/** The page's sections, after its handwritten memory controls. */
export const memorySettingsSections: SettingSection[] = [
    {
        id: "memory.lorebook",
        labelKey: "loreBook",
        items: itemsById(memorySettingsItems, [
            "adv.lbDepth",
            "adv.lbToken",
            "acc.localActivationInGlobalLorebook",
            "acc.bulkEnabling",
        ]),
    },
];
