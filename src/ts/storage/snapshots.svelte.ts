import { untrack } from "svelte";
import type { character, Chat, Database, groupChat } from "../../../shared/database.ts";
import { isAdditionalHeaderParam, redactUrlCredentials } from "../../../shared/logRedaction.ts";
import { plainClone } from "../../../shared/presets.ts";
import { SECTION_FIELDS } from "../../../shared/sections.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import { isArchivedGroup } from "./archivedGroup";
import { characterList, type AnyClientCharacter } from "./characterStore.svelte";
import { characterData, hasRecord, recordData } from "./records.svelte";
import { characterLastChattedAt, chatSummaryList, withChatsCopy } from "./chatStore.svelte";
import {
    isForwardedPresetRoot,
    isSettingsRootKey,
    readPresetFieldOf,
    readSettingsRoot,
    type PresetScope,
    SETTINGS_ROOT_KEYS,
    settings,
    selectedLoreBookPage,
    selectedPersonaIndex,
    selectedPresetIndex,
} from "./settingsViews.svelte";

/**
 * The snapshot builders: the consumers that need the legacy whole-database shape
 * (the plugin `getDatabase`, the settings report, the backup's asset inventory) get a fresh plain
 * object built from the records when they ask. None is reactive, cached, or written back: a builder
 * reads its records once, untracked, and copies every value it returns.
 */

/**
 * The legacy flat shape of the settings, as the removed facade answered a snapshot of it: every
 * root name the views serve (`SETTINGS_ROOT_KEYS`) and the three per-tab selection indexes. Each value is a plain copy (`undefined` kept as an
 * own key); the characters are not part of it. User-keyed maps go through JSON, so an own
 * `__proto__` key stays data.
 */
export function rootSnapshot(): Record<string, unknown> {
    return settingsSnapshot(SETTINGS_ROOT_KEYS);
}

function settingsSnapshot(keys: readonly string[]): Record<string, unknown> {
    return untrack(() => {
        const snapshot: Record<string, unknown> = {};
        for (const key of keys) {
            snapshot[key] = plainClone(readSettingsRoot(key));
        }
        snapshot.botPresetsId = selectedPresetIndex();
        snapshot.selectedPersona = selectedPersonaIndex();
        snapshot.loreBookPage = selectedLoreBookPage();
        return snapshot;
    });
}

/** Plugin indexes follow storage order with archived groups skipped. */
export function pluginCharacterList() {
    return characterList().filter((character) => !isArchivedGroup(character));
}

export function archivedGroupIds() {
    return new Set(
        characterList()
            .filter(isArchivedGroup)
            .map((character) => character.chaId),
    );
}

/** Drop known group ids without repairing the order. Invalid writes still reach the order validator. */
export function pluginCharacterOrder(order: unknown, membership?: ReadonlySet<string>): unknown {
    if (!Array.isArray(order)) return order;
    const groups = archivedGroupIds();
    if (!groups.size && !membership) return order;
    const keep = (id: unknown) => typeof id !== "string" || (!groups.has(id) && (!membership || membership.has(id)));
    return Array.from(order)
        .filter(keep)
        .map((entry) =>
            isPlainObject(entry) && Array.isArray(entry.data) ? { ...entry, data: entry.data.filter(keep) } : entry,
        );
}

/**
 * The plugin `getDatabase` subset (`allowedDbKeys`, filtered by the caller): `characters` in the
 * legacy shape with their chats (`withChatsCopy`: the caller pins loaded chats and supplies plain
 * unloaded copies in `detached`, or loads all chats first, then calls this synchronously).
 * A captured full-read membership keeps newly synced characters out until their chats can be prepared;
 * surviving ids use current character objects, and order entries follow that same membership.
 * In summaries mode, characters instead have `chatSummaries` from the tab's held metadata, no
 * `chats` or `chatPage`, and the same derived activity fallback, without preparing any chats.
 * `characterOrder` omits archived groups. `selectedPersona` is the selected persona's index.
 * With `scope` (a hook's captured presets, checked by the caller), a
 * preset field is its owning preset's of that pair. `pluginCustomStorage`, a user-keyed map, is copied through JSON.
 */
export function buildDatabaseSubset(
    keys: readonly string[],
    scope: PresetScope | null,
    detached?: ReadonlyMap<string, ReadonlyMap<string, Chat>>,
    chats: "full" | "summaries" = "full",
    characterIds?: readonly string[],
): Record<string, unknown> {
    return untrack(() => {
        const captured = chats === "full" && characterIds !== undefined ? new Set(characterIds) : undefined;
        // Copy directly from live state. Reading through the write-through wrappers would retain a
        // wrapper for every nested object visited while building these detached snapshots.
        const characters =
            captured || keys.includes("characters")
                ? (characterData() as unknown as AnyClientCharacter[]).filter(
                      (character) => !isArchivedGroup(character) && (!captured || captured.has(character.chaId)),
                  )
                : [];
        const membership = captured ? new Set(characters.map((character) => character.chaId)) : undefined;
        const subset: Record<string, unknown> = {};
        for (const key of keys) {
            if (key === "characters") {
                subset[key] = characters.map((character) => {
                    const copy = $state.snapshot(character);
                    if (chats === "summaries") {
                        const lastChatted = characterLastChattedAt(copy.chaId, copy.lastInteraction);
                        return {
                            ...copy,
                            ...(lastChatted > 0 ? { lastInteraction: lastChatted } : {}),
                            chatSummaries: chatSummaryList(copy.chaId),
                        };
                    }
                    return withChatsCopy(copy, undefined, detached?.get(character.chaId));
                });
                continue;
            }
            if (key === "selectedPersona") {
                subset[key] = selectedPersonaIndex();
                continue;
            }
            if (
                key === "pluginCustomStorage" ||
                key === "modules" ||
                key === "plugins" ||
                key === "personas" ||
                key === "enabledModules"
            ) {
                const kind = key === "pluginCustomStorage" ? "pluginStorage" : key;
                const data = hasRecord(kind) ? recordData(kind) : undefined;
                subset[key] = kind === "pluginStorage" ? plainClone(data) : $state.snapshot(data);
                continue;
            }
            const value =
                scope !== null && isForwardedPresetRoot(key)
                    ? readPresetFieldOf(scope, key)
                    : isSettingsRootKey(key)
                      ? readSettingsRoot(key)
                      : undefined;
            subset[key] = $state.snapshot(key === "characterOrder" ? pluginCharacterOrder(value, membership) : value);
        }
        return subset;
    });
}

/** The keys the settings report leaves out, besides the secret fields and the credential-like names. */
const REPORT_REMOVED_KEYS: ReadonlySet<string> = new Set([
    "characters",
    "allowedCssImportHosts",
    "blockedRealmCreators",
    "irisDialogue",
    "googleSearchCredentials",
    "pluginCustomStorage",
    "loreBook",
    "plugins",
    "personas",
    "username",
    "userIcon",
    "userNote",
    "modules",
    "enabledModules",
    "botPresets",
    "modelPresets",
    "modelProfiles",
    "characterOrder",
    "webUiUrl",
    "hordeConfig",
    "novelai",
    "koboldURL",
    "ooba",
    "ainconfig",
    "personaPrompt",
    "promptTemplate",
    "deeplOptions",
    "google",
    "customPromptTemplateToggle",
    "globalChatVariables",
    "togglePresets",
    "comfyConfig",
    "comfyUiUrl",
    "translatorPrompt",
    "translatorPresets",
    "translatorPresetId",
    "customModels",
    "inputHooks",
    "moduleFolders",
    "personaFolders",
    "presetFolders",
    "modelPresetFolders",
    "pluginFolders",
    "requestInterceptions",
    "credentials",
    "mcpURLs",
    "authRefreshes",
]);

const llmSecretFields: ReadonlySet<string> = new Set(SECTION_FIELDS.llmSecrets as readonly string[]);
const auxiliarySecretFields: ReadonlySet<string> = new Set(SECTION_FIELDS.secrets as readonly string[]);

/**
 * The settings report for a bug report: the legacy flat settings (`rootSnapshot`) without the
 * personal and bulky keys (`REPORT_REMOVED_KEYS`), every `llmSecrets` or auxiliary `secrets` field,
 * and every key whose name contains `key`, `proxy`, or `hypa` (any case). Removes request header overrides and
 * masks URL credentials in retained endpoint settings.
 */
export function buildSettingsReport(): Record<string, unknown> {
    const keys = SETTINGS_ROOT_KEYS.filter((key) => {
        const lower = key.toLowerCase();
        return (
            !REPORT_REMOVED_KEYS.has(key) &&
            !llmSecretFields.has(key) &&
            !auxiliarySecretFields.has(key) &&
            !lower.includes("key") &&
            !lower.includes("proxy") &&
            !lower.includes("hypa")
        );
    });
    const report = settingsSnapshot(keys);
    for (const key of keys) {
        if (key.toLowerCase().endsWith("url") && typeof report[key] === "string") {
            report[key] = redactUrlCredentials(report[key]);
        }
    }
    if (Array.isArray(report.additionalParams)) {
        report.additionalParams = report.additionalParams.filter((entry) => !isAdditionalHeaderParam(entry));
    }
    report.meta = {
        isNodeServer: true,
        protocol: location.protocol,
    };
    return report;
}

/** The asset fields of a character the backup inventory reads (a group has the first three). */
export type BackupCharacterAssets = Pick<character, "name" | "image" | "emotionImages"> &
    Partial<Pick<character, "additionalAssets" | "vits" | "ccAssets">> & {
        type: character["type"] | groupChat["type"];
    };

/** What the backup's missing-asset report and partial backup read (`drive/backuplocal.ts`). */
export type BackupInventory = {
    characters: BackupCharacterAssets[];
    NAIImgConfig: Pick<Database["NAIImgConfig"], "image" | "character_image">;
    wavespeedImage: Pick<Database["wavespeedImage"], "reference_image">;
} & Pick<Database, "userIcon" | "customBackground" | "personas" | "characterOrder" | "botPresets">;

/** The backup inventory: the characters' asset fields and the settings that name assets, copied. */
export function buildBackupInventory(): BackupInventory {
    return untrack(() => ({
        characters: characterList()
            .filter((character) => !!character)
            .map((character) => {
                const assets = character as unknown as Record<string, unknown>;
                return plainClone({
                    name: assets.name,
                    type: assets.type,
                    image: assets.image,
                    emotionImages: assets.emotionImages,
                    additionalAssets: assets.additionalAssets,
                    vits: assets.vits,
                    ccAssets: assets.ccAssets,
                }) as BackupCharacterAssets;
            }),
        NAIImgConfig: {
            image: settings.memoryTranslateMedia.NAIImgConfig?.image,
            character_image: settings.memoryTranslateMedia.NAIImgConfig?.character_image,
        },
        wavespeedImage: {
            reference_image: settings.secrets.wavespeedImage?.reference_image,
        },
        userIcon: plainClone(readSettingsRoot("userIcon")) as Database["userIcon"],
        customBackground: plainClone(readSettingsRoot("customBackground")) as Database["customBackground"],
        personas: plainClone(readSettingsRoot("personas")) as Database["personas"],
        characterOrder: plainClone(readSettingsRoot("characterOrder")) as Database["characterOrder"],
        botPresets: plainClone(readSettingsRoot("botPresets")) as Database["botPresets"],
    }));
}
