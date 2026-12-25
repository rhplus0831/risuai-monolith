/** OOC toggle settings use the chat's display preset and remember suggestion decisions on this device. */
import { oocToggleValues } from "../../../shared/ooc.ts";
import { parseToggleSyntax, toggleKindOf, valueToggles } from "../../../shared/prompt/toggles.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { chatDisplayIds } from "../storage/chatBinding.svelte";
import { findChat, setChatMeta, type ChatRef } from "../storage/chatStore.svelte";
import { readPresetFieldOf, writePresetField } from "../storage/settingsViews.svelte";

/** A detached map of bare toggle keys; malformed imported values never reach the editor or writes. */
export function oocToggleMap(value: unknown): Record<string, string> {
    return Object.fromEntries(
        isPlainObject(value)
            ? Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")
            : [],
    );
}

export function presetOocToggles(ref: ChatRef) {
    const { presetId, modelPresetId } = chatDisplayIds(ref);
    const scope = { presetId, modelPresetId };
    return { scope, map: oocToggleMap(readPresetFieldOf(scope, "oocToggles")) };
}

/**
 * The keys and names of the toggles whose typed text is lost with the chat's own map: a text the preset holds too
 * comes back with the next copy. Outside a text toggle a number is a choice. A toggle that is no longer defined goes
 * by its key.
 */
export function ownOocTexts(ref: ChatRef, definitionsText: string): [key: string, name: string][] {
    const { map: preset } = presetOocToggles(ref);
    const toggles = new Map(valueToggles(parseToggleSyntax(definitionsText)).map((toggle) => [toggle.key, toggle]));
    return Object.entries(oocToggleMap(findChat(ref)?.oocToggles)).flatMap(([key, value]) => {
        const toggle = toggles.get(key);
        const isText = toggle?.type === "text" || toggle?.type === "textarea";
        const typed = value.trim() !== "" && (isText || !/^\d+$/.test(value));
        return typed && value !== preset[key] ? [[key, toggle?.value ?? key]] : [];
    });
}

/** An own map replaces the preset whole, including when the copied map is empty. */
export function useOwnOocToggles(ref: ChatRef, enabled: boolean): void {
    if (!findChat(ref)) return;
    if (enabled) {
        const { map } = presetOocToggles(ref);
        setChatMeta(ref, { oocToggles: map });
    } else {
        setChatMeta(ref, {}, ["oocToggles"]);
    }
}

/**
 * Returns only the first checkbox match when the effective map forces no values.
 * A chat's own plain-object map, even an empty one, replaces the preset and suppresses its suggestion.
 */
export function oocToggleSuggestion(definitionsText: string, chatMap: unknown, presetMap: unknown) {
    if (isPlainObject(chatMap)) return undefined;
    if (Object.keys(oocToggleValues(chatMap, presetMap)).length) return undefined;
    const toggle = valueToggles(parseToggleSyntax(definitionsText)).find(
        (toggle) => toggleKindOf(toggle) === "checkbox" && /ooc/i.test(`${toggle.key}\n${toggle.value}`),
    );
    return toggle ? { key: toggle.key, label: toggle.value } : undefined;
}

const STORAGE_KEY = "risu-ooc-toggle-offered-presets";
let unsaved: string[] | null = null;
let decisionRevision = $state(0);

function offeredPresetIds(): string[] {
    if (unsaved !== null) return unsaved;
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
        return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

export function oocToggleOfferHandled(presetId: string): boolean {
    // Storage itself is not reactive; a decision also invalidates mounted panels in this tab.
    void decisionRevision;
    return offeredPresetIds().includes(presetId);
}

function rememberOffer(presetId: string): void {
    const ids = [...new Set([...offeredPresetIds(), presetId])];
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
        unsaved = null;
    } catch {
        unsaved = ids;
    }
    decisionRevision++;
}

/** Re-check the captured chat and offer at click time; a late event never changes a different preset. */
export function answerOocToggleOffer(ref: ChatRef, presetId: string, key: string, force: boolean): void {
    const chat = findChat(ref);
    if (!chat) return;
    const { scope, map } = presetOocToggles(ref);
    if (scope.presetId !== presetId || oocToggleOfferHandled(presetId)) return;
    if (force) writePresetField(scope, "oocToggles", { ...map, [key]: "1" });
    rememberOffer(presetId);
}
