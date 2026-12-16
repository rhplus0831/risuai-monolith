import { language } from "src/lang";
import { chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
import {
    canInsertDynamicSlotBeforeLastTurn,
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
import { resolvedEffectiveCharacterNow } from "../storage/characterVersions.svelte";
import { selectPreset } from "../storage/selection.svelte";
import { settings } from "../storage/settingsViews.svelte";

export type ChatDynamicSlotMismatch = {
    mismatch: DynamicSlotMismatch;
    preset: botPreset;
    presetId: string;
};

/**
 * Checks whether the chat's bound prompt preset conflicts with `preferDynamicSlot` when Structured
 * Memory or Lorebook prompt caching is active. Returns null when the chat can send without prompting
 * or when a pinned character version is unresolved (left to server preflight).
 */
export function findDynamicSlotMismatch(ref: ChatRef): ChatDynamicSlotMismatch | null {
    const chat = chatEntry(ref);
    const resolved = resolvedEffectiveCharacterNow(ref);
    if ("unresolved" in resolved || resolved.missingVersionId !== undefined) {
        return null;
    }
    const char = resolved.character;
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
        preset.promptSettings?.loreCacheMode === "split" || preset.promptSettings?.loreCacheMode === "snapshot";
    const mismatch = checkDynamicSlotPreference({
        preferDynamicSlot: settings.memoryTranslateMedia.preferDynamicSlot !== false,
        promptTemplate: preset.promptTemplate,
        ignoreDynamicSlotPreference: preset.promptSettings?.ignoreDynamicSlotPreference,
        usesDynamicContent: structuredActive || loreCacheConfigured,
    });
    return mismatch ? { mismatch, preset, presetId: preset.id } : null;
}

/** Open Settings directly on the preset's Parameters & Cache -> Prompt Cache section. */
export function openPromptCacheSettings(presetId: string): void {
    selectPreset(presetId);
    openSetting({
        kind: "section",
        id: "prompt.cache",
        label: language.promptCacheSection.title,
        breadcrumb: [language.prompt, language.parametersAndCache],
        target: { menu: PROMPT_SETTINGS_MENU, tab: 1, sectionId: "prompt.cache" },
        available: true,
    });
}

/**
 * Guards a send before writing history: when the bound prompt preset disagrees with
 * `preferDynamicSlot`, opens a resolution dialog offering auto-insert, per-preset opt-out,
 * or jumping to Prompt & Cache settings.
 *
 * Returns `true` when the send must stop (cancelled, navigated to settings, or state changed while
 * awaiting), and `false` when there is no mismatch or the user applied a fix and wants to proceed.
 */
export async function refuseDynamicSlotMismatch(ref: ChatRef): Promise<boolean> {
    const found = findDynamicSlotMismatch(ref);
    if (!found) {
        return false;
    }
    const { mismatch, preset, presetId } = found;
    const text = language.promptCacheSection;
    const presetName = preset.name || presetId;
    const promptText =
        mismatch === "missing" ? text.mismatchMissingTitle(presetName) : text.mismatchUnexpectedTitle(presetName);

    const canAutoInsert = mismatch === "missing" && canInsertDynamicSlotBeforeLastTurn(preset.promptTemplate);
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

    if (chosen === "cancel") {
        return true;
    }

    // Re-resolve after the async dialog so concurrent preset deletion or binding changes never
    // mutate a stale/detached preset or proceed under a different binding.
    const current = findDynamicSlotMismatch(ref);
    if (!current || current.presetId !== presetId || current.mismatch !== mismatch) {
        if (chosen === "openSettings") {
            const targetId = current?.presetId ?? settings.presets.find((entry) => entry.id === presetId)?.id;
            if (targetId) {
                openPromptCacheSettings(targetId);
            }
        }
        return true;
    }

    if (chosen === "insert") {
        if (
            !Array.isArray(current.preset.promptTemplate) ||
            !canInsertDynamicSlotBeforeLastTurn(current.preset.promptTemplate)
        ) {
            return true;
        }
        current.preset.promptTemplate = insertDynamicSlotBeforeLastTurn(current.preset.promptTemplate);
        return false;
    }
    if (chosen === "optOut") {
        current.preset.promptSettings = {
            ...current.preset.promptSettings,
            ignoreDynamicSlotPreference: true,
        };
        return false;
    }
    if (chosen === "openSettings") {
        openPromptCacheSettings(current.presetId);
        return true;
    }
    return true;
}
