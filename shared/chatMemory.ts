import type { Chat } from "./database.ts";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY, type DynamicCompactionPolicy } from "./dynamicCompaction.ts";
import type { HypaV3Preset } from "./memory.ts";
import { selectedHypaV3Preset } from "./hypaV3Presets.ts";
import { normalizeStructuredMemorySettings, STRUCTURED_MEMORY_ALGORITHM } from "./structuredMemory.ts";

/** Flat settings accepted by both the server database and the tab's section adapter. */
export type ChatMemorySettings = Readonly<{
    hypaV3Presets?: HypaV3Preset[];
    hypaV3PresetId?: string;
}>;

/** Unknown stored values are accepted here so readers, rather than migrations, supply defaults. */
export type ChatMemoryInput = Readonly<{
    memoryEnabled?: unknown;
    memoryMode?: unknown;
    memoryPresetId?: unknown;
    memoryProfileId?: unknown;
    memoryTrimAck?: unknown;
}>;
export type ChatMemoryFields = Pick<Chat, "memoryEnabled" | "memoryMode" | "memoryPresetId" | "memoryProfileId">;
export type ChatMemorySummary = ChatMemoryFields & Pick<Chat, "memoryTrimAck">;

export type ResolvedMemoryAlgorithm = "hypaMemoryV3" | typeof STRUCTURED_MEMORY_ALGORITHM | "none";

export function chatMemoryMode(chat: ChatMemoryInput | null | undefined): Chat["memoryMode"] {
    const mode = chat?.memoryMode;
    return mode === "hypaV3" || mode === STRUCTURED_MEMORY_ALGORITHM ? mode : undefined;
}

/** A valid stored mode selects the chat's algorithm; absent or malformed modes resolve to `"none"`. */
export function chatMemoryAlgorithm(chat: ChatMemoryInput | null | undefined): ResolvedMemoryAlgorithm {
    const mode = chatMemoryMode(chat);
    if (mode === STRUCTURED_MEMORY_ALGORITHM) return STRUCTURED_MEMORY_ALGORITHM;
    if (mode === "hypaV3") return "hypaMemoryV3";
    return "none";
}

/** The chat's named preset when it exists; absent, malformed, or deleted ids use the Settings default. */
export function chatHypaV3Preset(
    presets: HypaV3Preset[] | undefined,
    selectedId: string | undefined,
    chat: ChatMemoryInput | null | undefined,
) {
    const id = chat?.memoryPresetId;
    const preset = typeof id === "string" ? presets?.find((preset) => preset.id === id) : undefined;
    return preset ?? selectedHypaV3Preset({ hypaV3Presets: presets, hypaV3PresetId: selectedId });
}

/** A non-empty named connection, including a deleted id so request routing refuses instead of falling back. */
export function chatMemoryProfileId(chat: ChatMemoryInput | null | undefined): string | undefined {
    const id = chat?.memoryProfileId;
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

/** An explicit chat switch wins over the preset default and then the owner's legacy switch. */
export function chatMemoryEnabled(
    chat: ChatMemoryInput | null | undefined,
    owner: Readonly<{ supaMemory?: unknown }> | null | undefined,
    settings: ChatMemorySettings,
): boolean {
    if (typeof chat?.memoryEnabled === "boolean") return chat.memoryEnabled;
    if (chatHypaV3Preset(settings.hypaV3Presets, settings.hypaV3PresetId, chat)?.settings?.alwaysToggleOn) return true;
    return owner?.supaMemory === true;
}

/**
 * The compaction policy a chat brings to its `dynamic` section, before its main connection's own settings
 * go over it (`mainDynamicCompactionPolicy` in `server/src/llm/request.ts`). A chat that runs Structured
 * Memory takes its memory preset's. Any other chat, such as one whose section holds lore alone, takes the
 * built-in policy: it uses no Structured Memory setting, and the preset it would fall back to is one
 * nobody chose for it. `memoryEnabled` is whether this send runs memory (`chatMemoryEnabled`, or the
 * user's answer to the trim question).
 */
export function chatDynamicCompactionPolicy(
    chat: ChatMemoryInput | null | undefined,
    memoryEnabled: boolean,
    settings: ChatMemorySettings,
): DynamicCompactionPolicy {
    if (!memoryEnabled || chatMemoryMode(chat) !== STRUCTURED_MEMORY_ALGORITHM) {
        return { ...DEFAULT_DYNAMIC_COMPACTION_POLICY };
    }
    const preset = chatHypaV3Preset(settings.hypaV3Presets, settings.hypaV3PresetId, chat);
    return normalizeStructuredMemorySettings(preset?.settings?.structured).dynamicCompaction;
}

/** Valid metadata for list entries, without changing the stored chat. */
export function chatMemorySummary(chat: ChatMemoryInput): ChatMemorySummary {
    const result: ChatMemorySummary = {};
    if (typeof chat.memoryEnabled === "boolean") result.memoryEnabled = chat.memoryEnabled;
    const mode = chatMemoryMode(chat);
    if (mode !== undefined) result.memoryMode = mode;
    if (typeof chat.memoryPresetId === "string") result.memoryPresetId = chat.memoryPresetId;
    if (typeof chat.memoryProfileId === "string") result.memoryProfileId = chat.memoryProfileId;
    if (typeof chat.memoryTrimAck === "number" && Number.isFinite(chat.memoryTrimAck))
        result.memoryTrimAck = chat.memoryTrimAck;
    return result;
}
