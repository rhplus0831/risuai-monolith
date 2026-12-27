import { untrack } from "svelte";
import type { character, Chat, Database, groupChat } from "../../../shared/database.ts";
import { plainClone } from "../../../shared/presets.ts";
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
    type SettingsRootKey,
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
 * preset field is its owning preset's of that pair. JSON copies preserve own `__proto__` keys as data.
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
                    const copy = plainClone(character);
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
                subset[key] = plainClone(data);
                continue;
            }
            const value =
                scope !== null && isForwardedPresetRoot(key)
                    ? readPresetFieldOf(scope, key)
                    : isSettingsRootKey(key)
                      ? readSettingsRoot(key)
                      : undefined;
            subset[key] = plainClone(key === "characterOrder" ? pluginCharacterOrder(value, membership) : value);
        }
        return subset;
    });
}

/**
 * The settings report carries only the settings that these two lists name, so a new one stays out until
 * somebody adds it. Here: numbers and switches, alone or in a group of options. Text in a group is left out.
 */
const REPORT_NUMBERS = [
    // Requests.
    "loreBookToken",
    "requestRetrys",
    "useStreaming",
    "halfStreaming",
    "usePlainFetch",
    "openrouterMiddleOut",
    "openrouterFallback",
    "nanogptUseSubscriptionEndpoint",
    "autofillRequestUrl",
    "generationSeed",
    "newOAIHandle",
    "chainOfThought",
    "genTime",
    "applyAdditionalParamsToAll",
    "autoContinueChat",
    "autoContinueMinTokens",
    "removeIncompleteResponse",
    "useTokenizerCaching",
    "googleClaudeTokenizing",
    "inlayErrorResponse",
    "antiServerOverloads",
    "automaticCachePoint",
    "claudeRetrivalCaching",
    "claudeBatching",
    "claude1HourCaching",
    "openAIFlexProcessing",
    "rememberToolUsage",
    "simplifiedToolUse",
    "streamGeminiThoughts",
    "echoDelay",
    "dynamicModelRegistry",
    "saveSignatures",
    "requestHistoryContent",
    "requestHistoryLimit",
    "minResponseLengthModel",
    "minResponseLengthSubmodel",
    "minResponseLengthMemory",
    "minResponseLengthEmotion",
    "minResponseLengthOtherAx",
    "minResponseLengthTranslate",
    // Lore, images, speech and translation.
    "loreBookDepth",
    "preferDynamicSlot",
    "sdSteps",
    "sdCFG",
    "sdConfig",
    "NAII2I",
    "ttsAutoSpeech",
    "useAutoTranslateInput",
    "imageCompression",
    "inlayPreserveMetadata",
    "noWaitForTranslate",
    "combineTranslation",
    "dynamicAssets",
    "legacyTranslation",
    "falLoraScale",
    "translateBeforeHTMLFormatting",
    "autoTranslateCachedOnly",
    "translatorHistoryMaxTokens",
    "useExperimentalGoogleTranslator",
    "playMessageOnTranslateEnd",
    "newImageHandlingBeta",
    // Interface.
    "askRemoval",
    "jailbreakToggle",
    "zoomsize",
    "playMessage",
    "iconsize",
    "waifuWidth",
    "waifuWidth2",
    "swipe",
    "instantRemove",
    "useSayNothing",
    "didFirstSetup",
    "showUnrecommended",
    "useExperimental",
    "roundIcons",
    "textBorder",
    "textScreenRounded",
    "sendWithEnter",
    "fixedChatTextarea",
    "clickToEdit",
    "enableBlockPartialEdit",
    "enableDragPartialEdit",
    "useAutoSuggestions",
    "autoSuggestClean",
    "useChatCopy",
    "classicMaxWidth",
    "chatScreenWidth",
    "structuredMemoryModalWidth",
    "useChatSticker",
    "useAdditionalAssetsPreview",
    "personaNote",
    "assetWidth",
    "animationSpeed",
    "botSettingAtStart",
    "hideRealm",
    "showMenuChatList",
    "allowAllExtentionFiles",
    "memoryLimitThickness",
    "sideMenuRerollButton",
    "requestInfoInsideChat",
    "textAreaSize",
    "sideBarSize",
    "textAreaTextSize",
    "dynamicAssetsEditDisplay",
    "goCharacterOnImport",
    "lineHeight",
    "useLegacyGUI",
    "unformatQuotes",
    "enableDevTools",
    "customQuotes",
    "notification",
    "assetMaxDifference",
    "menuSideBar",
    "showSavingIcon",
    "showPromptComparison",
    "bulkEnabling",
    "showTranslationLoading",
    "returnCSSError",
    "localActivationInGlobalLorebook",
    "showFolderName",
    "promptInfoInsideChat",
    "promptTextInfoInsideChat",
    "showFirstMessagePages",
    "enableScrollToActiveChar",
    "settingsCloseButtonSize",
    "enableBookmark",
    "hideAllImages",
    "memoMarkdown",
    "autoScrollToNewMessage",
    "alwaysScrollToNewMessage",
    "scrollToReplyStartAfterStreaming",
    "chatLoadInitialPages",
    "chatLoadAdditionalPages",
    "createFolderOnBranch",
    "hamburgerButtonBottom",
    "blockquoteStyling",
    "longPressToPopupEditor",
    "disableAutoPopupMessageEditor",
    "legacyMediaFindings",
    "showMemoryLimit",
    "showDeprecatedTriggerV2",
    "moveInsteadOfCopyOnCMPConvert",
    "pluginDevelopMode",
    "contextMeter",
    "contextMeterFixedWarn",
    "completionWaitMaxSeconds",
    "chatTrashDays",
    "chatHistoryEnabled",
    "chatHistoryMinutes",
    "chatHistoryDays",
    "chatHistoryMaxMb",
    "contextMeterLookahead",
    "loreBudgetStop",
    "generationProgressWindow",
    // The selected prompt preset.
    "temperature",
    "maxResponse",
    "maxContextOverride",
    "maxContextOverrideSize",
    "frequencyPenalty",
    "PresensePenalty",
    "promptPreprocess",
    "NAIsettings",
    "NAIadventure",
    "NAIappendName",
    "top_p",
    "promptSettings",
    "repetition_penalty",
    "min_p",
    "top_a",
    "top_k",
    "jsonSchemaEnabled",
    "strictJsonSchema",
    "seperateParametersEnabled",
    "seperateParameters",
    "reasoningEffort",
    "thinkingTokens",
    "verbosity",
    "dynamicOutput",
    // The selected model preset and its main profile.
    "seperateModelsForAxModels",
    "customAPIFormat",
    "localNetworkMode",
    "localNetworkTimeoutSec",
    "useInstructPrompt",
    "enableCustomFlags",
    "customFlags",
    "outputImageModal",
    "maxContext",
    "ollamaRequestFormat",
    "assumedCacheMinutes",
    "dynamicCompaction",
    "inputPricePerMillion",
    "outputPricePerMillion",
    "cacheReadPricePerMillion",
    "cacheWritePricePerMillion",
    // Counters.
    "statics",
] as const satisfies readonly SettingsRootKey[];

/** Ids of built-in choices and model ids, carried as stored. Text or an address a person types is not one of them. */
const REPORT_CHOICES = [
    // Requests.
    "nanogptSubscriptionState",
    "gptVisionQuality",
    "ollamaThinkingMode",
    "vertexRegion",
    "banCharacterset",
    // Lore, images, speech and translation.
    "translator",
    "sdProvider",
    "NAIImgModel",
    "emotionProcesser",
    "translatorType",
    "translatorInputLanguage",
    "dallEQuality",
    "stabilityModel",
    "stabllityStyle",
    "falModel",
    "llmTranslationTarget",
    "inlayImageFormat",
    "inlayImageQuality",
    "ImagenModel",
    "ImagenImageSize",
    "ImagenAspectRatio",
    "ImagenPersonGeneration",
    // Interface.
    "language",
    "theme",
    "textTheme",
    "colorSchemeName",
    "heightMode",
    "font",
    "promptDiffPrefs",
    "newMessageButtonStyle",
    "streamingDisplayOptimizationMode",
    "newChatBinding",
    "keepSessionAlive",
    "contextMeterTurnUnit",
    "progressIndicatorPosition",
    "chatNavStyle",
    // The selected prompt preset.
    "formatingOrder",
    "groupOtherBotRole",
    "thinkingType",
    "deepseekThinkingType",
    "adaptiveThinkingEffort",
    "deepseekReasoningEffort",
    // The selected model preset and its main profile.
    "aiModel",
    "subModel",
    "seperateModels",
    "currentPluginProvider",
    "openrouterRequestModel",
    "openrouterProvider",
    "systemRoleReplacement",
    "instructChatTemplate",
    "modelTools",
    "nanogptRequestModel",
    "nanogptRequestModelName",
    "nanogptProvider",
    "ollamaModel",
    "ollamaModelName",
    "ollamaModelSource",
    "ollamaInputMode",
    "ollamaCloudModel",
    "ollamaCloudModelName",
    "customTokenizer",
] as const satisfies readonly SettingsRootKey[];

/** A copy of a setting without its text. */
function withoutText(value: unknown): unknown {
    if (Array.isArray(value)) return value.filter((entry) => typeof entry !== "string").map(withoutText);
    if (isPlainObject(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutText(entry)]));
    }
    return typeof value === "string" ? undefined : value;
}

/**
 * The settings report for a bug report, a file made for other people: the listed settings from the legacy
 * flat shape (`rootSnapshot`), the three selection indexes, and `meta`.
 */
export function buildSettingsReport(): Record<string, unknown> {
    const report = settingsSnapshot([...REPORT_NUMBERS, ...REPORT_CHOICES]);
    for (const key of REPORT_NUMBERS) {
        report[key] = withoutText(report[key]);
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
