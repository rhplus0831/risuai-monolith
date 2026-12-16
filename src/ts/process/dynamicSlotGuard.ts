import { language } from "src/lang";
import { chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
import {
    checkDynamicSlotPreference,
    insertDynamicSlotBeforeLastTurn,
    type DynamicSlotMismatch,
} from "../../../shared/prompt.ts";
import type { botPreset } from "../../../shared/database.ts";
import { STRUCTURED_MEMORY_ALGORITHM } from "../../../shared/structuredMemory.ts";
import { alertSelect } from "../alert";
import { PROMPT_SETTINGS_MENU } from "../settingsMenu";
import { openSetting } from "../setting/settingJump.svelte";
import { chatBinding } from "../storage/chatBinding.svelte";
import { chatMemorySettings } from "../storage/chatMemory.svelte";
import { chatEntry, type ChatRef } from "../storage/chatStore.svelte";
import { findCharacter } from "../storage/characterStore.svelte";
import { resolvedEffectiveCharacterNow } from "../storage/characterVersions.svelte";
import { selectPreset } from "../storage/selection.svelte";
import { settings } from "../storage/settingsViews.svelte";

export type ChatDynamicSlotMismatch = {
    mismatch: DynamicSlotMismatch;
    preset: botPreset;
};

/**
 * Checks whether the chat's bound prompt preset conflicts with `preferDynamicSlot` when Structured
 * Memory or Lorebook prompt caching is active. Returns null when the chat can send without prompting.
 */
export function findDynamicSlotMismatch(ref: ChatRef): ChatDynamicSlotMismatch | null {
    const chat = chatEntry(ref);
    const char = resolvedEffectiveCharacterNow(ref).character ?? findCharacter(ref.chaId);
    if (!chat || !char || char.type === "group") {
        return null;
    }
    const binding = chatBinding(ref);
    if (!binding?.ok) {
        return null;
    }
    const preset = settings.presets.find((entry) => entry.id === binding.ids.promptPresetId);
    if (!preset) {
        return null;
    }
    if (char.utilityBot && !(preset.promptTemplate && preset.promptSettings?.utilOverride)) {
        return null;
    }
    const memory = chatMemorySettings();
    const structuredActive =
        chatMemoryAlgorithm(memory, chat) === STRUCTURED_MEMORY_ALGORITHM && chatMemoryEnabled(chat, char, memory);
    const loreCacheConfigured =
        !!preset.promptTemplate &&
        (preset.promptSettings?.loreCacheMode === "split" || preset.promptSettings?.loreCacheMode === "snapshot");
    const mismatch = checkDynamicSlotPreference({
        preferDynamicSlot: settings.memoryTranslateMedia.preferDynamicSlot !== false,
        promptTemplate: preset.promptTemplate,
        ignoreDynamicSlotPreference: preset.promptSettings?.ignoreDynamicSlotPreference,
        usesDynamicContent: structuredActive || loreCacheConfigured,
    });
    return mismatch ? { mismatch, preset } : null;
}

/** Open Settings directly on the preset's Parameters & Cache tab. */
export function openPromptCacheSettings(presetId: string): void {
    selectPreset(presetId);
    openSetting({
        kind: "page",
        id: "prompt.cache",
        label: language.parametersAndCache,
        breadcrumb: [language.prompt, language.parametersAndCache],
        target: { menu: PROMPT_SETTINGS_MENU, tab: 1 },
        available: true,
    });
}

/**
 * Guards a send before writing history: when the bound prompt preset disagrees with
 * `preferDynamicSlot`, opens a resolution dialog offering auto-insert, per-preset opt-out,
 * or jumping to Prompt & Cache settings.
 *
 * Returns `true` when the send must stop (cancelled or navigated to settings), and `false` when
 * there is no mismatch or the user applied a fix and wants to proceed.
 */
export async function refuseDynamicSlotMismatch(ref: ChatRef): Promise<boolean> {
    const found = findDynamicSlotMismatch(ref);
    if (!found) {
        return false;
    }
    const { mismatch, preset } = found;
    const text = language.promptCacheSection;
    const presetName = preset.name || preset.id;
    const promptText =
        mismatch === "missing" ? text.mismatchMissingTitle(presetName) : text.mismatchUnexpectedTitle(presetName);

    const canAutoInsert = mismatch === "missing" && Array.isArray(preset.promptTemplate);
    type Action = "insert" | "optOut" | "openSettings" | "cancel";
    const actions: { action: Action; label: string }[] = [
        ...(canAutoInsert ? [{ action: "insert" as const, label: text.mismatchInsertAction }] : []),
        { action: "optOut", label: text.mismatchOptOutAction },
        { action: "openSettings", label: text.mismatchOpenSettingsAction },
        { action: "cancel", label: text.mismatchCancelAction },
    ];

    const picked = await alertSelect(
        actions.map((entry) => entry.label),
        promptText,
    );
    const index = Number.parseInt(picked, 10);
    const chosen = Number.isInteger(index) && index >= 0 && index < actions.length ? actions[index].action : "cancel";

    if (chosen === "insert" && Array.isArray(preset.promptTemplate)) {
        preset.promptTemplate = insertDynamicSlotBeforeLastTurn(preset.promptTemplate);
        return false;
    }
    if (chosen === "optOut") {
        preset.promptSettings = {
            ...preset.promptSettings,
            ignoreDynamicSlotPreference: true,
        };
        return false;
    }
    if (chosen === "openSettings") {
        openPromptCacheSettings(preset.id);
        return true;
    }
    return true;
}
