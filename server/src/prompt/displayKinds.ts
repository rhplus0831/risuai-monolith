import { COLLECTION_KIND } from "../../../shared/sections.ts";

/** Usage counters change on every send. No display stage reads them, even on a cache miss. */
export const DISPLAY_COLLECTIONS = Object.values(COLLECTION_KIND).filter((kind) => kind !== COLLECTION_KIND.statics);

/**
 * Result-key dependencies of every `jobScopeKinds` kind: whole revisions, scoped content
 * digests, or revisions gated by dynamic display assets. The configuration cache still uses
 * the complete revision vector of the records loaded for display.
 */
export const DISPLAY_KIND_CLASSIFICATION = {
    // Request, tokenizer and lore-activation settings: their Lua calls require safe/lowLevel
    // access, not editDisplay, and the display trigger allowlist offers none of those effects.
    providers: "drop",
    // Dynamic-asset embeddings read hypaCustomSettings and voyageApiKey.
    secrets: "dynamic",
    // Dynamic-asset embeddings read supaMemoryKey from the request projection.
    llmSecrets: "dynamic",
    // CBS reads jailbreakToggle/language; the asset tail reads dynamicAssetsEditDisplay.
    ui: "scoped",
    // The dynamic-asset tail reads dynamicAssets and the embedding model hypaModel.
    memoryTranslateMedia: "dynamic",
    // The lore editor's library; display CBS/Lua read character, chat and module lore instead.
    loreBook: "drop",
    // The regex editor/import-export collection; display combines preset, character and module scripts.
    globalscript: "drop",
    // Browser keyboard bindings; no keyboard dispatch runs in the display transform.
    hotkeys: "drop",
    // Browser ordering; display resolves its owner, members, speakers and sources by id.
    characterOrder: "drop",
    // MCP authentication; the transform removes MCP and display exposes no tool calls.
    authRefreshes: "drop",
    // CBS/Lua global variables and the toggle resolver's legacy fallback: never drop.
    globalChatVariables: "keep",
    // Admission plus persona names, prompts, images and linked modules: never drop.
    personas: "scoped",
    // The translation runner selects these; display runs no translation pipeline.
    translatorPresets: "drop",
    // The memory pipeline selects these; display runs no memory processing.
    hypaV3Presets: "drop",
    // Applying a saved toggle preset writes keyed chat metadata; display reads the resolved variables.
    togglePresets: "drop",
    // Input hooks run in the tab before a send; the display transform reads no hook.
    inputHooks: "drop",
    // CBS model metadata and prefill support resolve custom model definitions.
    customModels: "keep",
    // Merged into LLM request settings; display Lua cannot request, and embeddings use their own keys.
    credentials: "drop",
    // Selects the modules supplying display scripts, lore, assets and toggle definitions.
    enabledModules: "keep",
    // Usage counters written by sends/imports; no display reader consumes them.
    statics: "drop",
    // Admission and CBS model selection: never drop.
    modelPresets: "scoped",
    // Forwarded model/profile roots supply CBS model ids, context size and custom flags.
    modelProfiles: "scoped",
    // The module catalog's grouping; display resolves its modules by id and enablement, never by folder.
    moduleFolders: "drop",
    // The persona page's grouping; display resolves the bound persona by id.
    personaFolders: "drop",
    // Settings list grouping only.
    presetFolders: "drop",
    modelPresetFolders: "drop",
    pluginFolders: "drop",
    // Admission plus CBS prompt roots, regex and default/toggle variables: never drop.
    presets: "scoped",
    // Display scripts, lore, assets and toggle definitions.
    modules: "scoped",
    // Stored JSON without the frozen legacy lastInteraction field, or `missing`, keyed per character.
    characters: "identity",
} as const satisfies Record<string, "keep" | "drop" | "identity" | "scoped" | "dynamic">;

/** Revisions that invalidate the memo of selected content and binding-existence inputs. */
export const DISPLAY_SCOPED_KINDS = [
    ...Object.entries(DISPLAY_KIND_CLASSIFICATION)
        .filter(([, classification]) => classification === "scoped")
        .map(([kind]) => kind),
    "enabledModules",
];

/** Whole revisions in a result key; dynamic dependencies require the flag, unknown kinds stay. */
export function isDisplayKeyKind(kind: string, dynamicAssetsEditDisplay = false): boolean {
    if (!Object.hasOwn(DISPLAY_KIND_CLASSIFICATION, kind)) return true;
    const classification = DISPLAY_KIND_CLASSIFICATION[kind as keyof typeof DISPLAY_KIND_CLASSIFICATION];
    return classification === "keep" || (classification === "dynamic" && dynamicAssetsEditDisplay);
}
