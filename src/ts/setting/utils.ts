import type { SettingItem, SettingContext, SettingSection } from "./types";
import type { LLMModel } from "../model/types";
import {
    editedMainProfile,
    editedModelPreset,
    editedPreset,
    readEditedRoot,
    settings,
    writeEditedRoot,
    type ModelProfileView,
} from "../storage/settingsViews.svelte";
import { language } from "src/lang";

/** Resolve a flat or dotted language key to a string; missing and non-string values have no label. */
export function resolveLanguageText(source: unknown, key: string | undefined): string {
    if (!key) return "";
    let value = source;
    for (const segment of key.split(".")) {
        if (value === null || typeof value !== "object") return "";
        value = (value as Record<string, unknown>)[segment];
    }
    return typeof value === "string" ? value : "";
}

/** The current language's string for a flat or dotted key, or `""` when it has none. */
export function languageText(key: string | undefined): string {
    return resolveLanguageText(language, key);
}

/** The current language's `labelKey`, then `fallbackLabel`, else an empty label. */
export function getLabel(item: SettingItem): string {
    return languageText(item.labelKey) || (item.fallbackLabel ?? "");
}

/**
 * The context the conditions and wrappers read (`SettingRenderer`, `SettingsSections`): the settings
 * views, the edited presets, the given model profile or else the edited main
 * slot's, and the model info the caller derived. Call it inside `$derived` so it follows the views.
 */
export function settingContext(parts: { modelProfile?: ModelProfileView; modelInfo: LLMModel }): SettingContext {
    return {
        settings,
        preset: editedPreset,
        modelPreset: editedModelPreset,
        modelProfile: parts.modelProfile ?? editedMainProfile,
        modelInfo: parts.modelInfo,
    };
}

/**
 * Value precedence: `getValue`, then `bindPath`, then `bindKey`. Bindings read their root through
 * `readEditedRoot` in `src/ts/storage/settingsViews.svelte.ts`.
 */
export function getSettingValue(item: SettingItem, ctx: SettingContext): any {
    if (item.getValue) {
        return item.getValue(ctx);
    }
    if (item.bindPath) {
        const [root, ...parts] = item.bindPath.split(".");
        let value: any = readEditedRoot(root);
        for (const part of parts) {
            value = value?.[part];
        }
        return value;
    }
    if (item.bindKey) {
        return readEditedRoot(item.bindKey);
    }
    return undefined;
}

/**
 * Write through `setValue`, else `bindPath`, else `bindKey`, then call `onChange`. Bindings use
 * `src/ts/storage/settingsViews.svelte.ts`'s root readers/writers; dotted paths create missing objects
 * and mutate the resolved root's leaf. Unlike `updateSettingValue`, this does not skip equal values.
 */
export function setSettingValue(item: SettingItem, newValue: any, ctx: SettingContext): void {
    if (item.setValue) {
        item.setValue(newValue, ctx);
    } else if (item.bindPath) {
        const [root, ...parts] = item.bindPath.split(".");
        if (parts.length === 0) {
            writeEditedRoot(root, newValue);
        } else {
            let obj: any = readEditedRoot(root);
            if (obj === undefined || obj === null) {
                obj = {};
                writeEditedRoot(root, obj);
                obj = readEditedRoot(root);
            }
            for (let i = 0; i < parts.length - 1; i++) {
                obj = obj[parts[i]] ??= {};
            }
            obj[parts[parts.length - 1]] = newValue;
        }
    } else if (item.bindKey) {
        writeEditedRoot(item.bindKey, newValue);
    }

    if (item.onChange) {
        item.onChange(newValue, ctx);
    }
}

/**
 * The write of a settings wrapper's function binding: the user's edit goes through
 * `setSettingValue` synchronously, in the same task as the input, so a forwarded field lands in the
 * preset selected at that moment (a copy written back from an `$effect` could land after a
 * switch). A write of the value already there is skipped, so `onChange` fires once per edit.
 */
export function updateSettingValue(item: SettingItem, newValue: any, ctx: SettingContext): void {
    if (newValue !== getSettingValue(item, ctx)) {
        setSettingValue(item, newValue, ctx);
    }
}

/**
 * Check if item should be visible based on condition
 */
export function checkCondition(item: SettingItem, ctx: SettingContext): boolean {
    if (!item.condition) return true;
    return item.condition(ctx);
}

/** Whether any item of the section passes its condition; a section with none renders nothing. */
export function sectionHasVisibleItems(section: SettingSection, ctx: SettingContext): boolean {
    return section.items.some((item) => checkCondition(item, ctx));
}
