import type { character, groupChat } from "./database.ts";
import { normalizeCharacterOnboardingRecord } from "./onboarding.ts";
import { normalizeMediaAnswers } from "./remoteMedia.ts";
import type { ResourceConflict } from "./resources.ts";

export const CHARACTER_TRASH_RETENTION_MS = 1000 * 60 * 60 * 24 * 3;

/** A positive timestamp within JavaScript's valid date range. Invalid legacy marks never expire. */
export function isValidCharacterTrashTime(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 8_640_000_000_000_000;
}

export type CharacterTrashAction = "trash" | "restore" | "delete";
export type CharacterTrashRequest = { characterId: string; revision: string };
/** Deletes echo the exact observed revision; other actions return the canonical character fields. */
export type CharacterTrashAnswer = { characterId: string; revision: string; trashTime: number | null } & (
    { deleted: true } | { data: Record<string, unknown> }
);
export type CharacterTrashConflict =
    | { error: "stale"; revision: null }
    | { error: "stale" | "notTrashed" | "generating"; revision: string; trashTime: number | null };
export type CharacterTrashResult = CharacterTrashAnswer | CharacterTrashConflict;
/** A generic resource deletion must use the revision captured by the Character Trash confirmation. */
export type CharacterTrashResourceConflict = Omit<ResourceConflict, "reason"> & { reason: "useCharacterTrash" };

/**
 * The character defaults: one pure helper the client applies when a character is created or
 * replaced whole and before it saves one, and the server's `characters` normalizer applies on every
 * write and in its normalization pass. Only deterministic defaults live here: ids, times, chats, the
 * lorebook conversion, and the `postHistoryInstructions` transfer are creation steps
 * (`characterStore.svelte.ts`'s `prepareNewCharacter`).
 */

/** Server retention uses a strict boundary: the character survives at exactly three days. */
export function isCharacterTrashExpired(value: { trashTime?: unknown } | undefined, now: number): boolean {
    const time = value?.trashTime;
    return isValidCharacterTrashTime(time) && Number.isFinite(now) && time + CHARACTER_TRASH_RETENTION_MS < now;
}

/** Thrown when a character's shape cannot be normalized (a group whose `characters` is not a list). */
export class CharacterShapeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CharacterShapeError";
    }
}

/**
 * The owner's memory-toggle count (`supaMemoryOnCount`): a stored nonnegative safe integer, else 0.
 * The tab's toggles and the server's trim question read it the same way.
 */
export function supaMemoryOnCount(owner: { supaMemoryOnCount?: unknown } | undefined): number {
    const value = owner?.supaMemoryOnCount;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** The default image-generation prompt table (a fresh copy each call). */
export function defaultSdData(): [string, string][] {
    return [
        ["always", "solo, 1girl"],
        ["negative", ""],
        ["|character's appearance", ""],
        ["current situation", ""],
        ["$character's pose", ""],
        ["$character's emotion", ""],
        ["current location", ""],
    ];
}

/** The `newGenData` a view screen implies (`updateInlayScreen`; a fresh object each call). */
export function inlayScreenGenData(
    viewScreen: unknown,
    inlay: unknown,
): { prompt: string; negative: string; instructions: string; emotionInstructions: string } {
    switch (viewScreen) {
        case "emotion":
            return inlay
                ? {
                      prompt: "",
                      negative: "",
                      instructions: "",
                      emotionInstructions: `You must always output the character's emotional image as a command at the end of a conversation. The command must be selected from a given list, and it's better to have variety than to repeat images used in previous chats. Use one image, depending on the character's emotion. See the list below. Form: <Emotion="<image command>"> Example: <Emotion="Agree"> List of commands: {{slot}}`,
                  }
                : {
                      prompt: "",
                      negative: "",
                      instructions: "",
                      emotionInstructions: `You must always output the character's emotional image as a command. The command must be selected from a given list, only output the command, depending on the character's emotion. List of commands: {{slot}}`,
                  };
        case "imggen":
            return inlay
                ? {
                      prompt: "best quality, {{slot}}",
                      negative: "worse quality",
                      instructions:
                          'You must always output the character\'s image as a keyword-formatted prompts that can be used in stable diffusion  at the end of a conversation. Use one image, depending on character, place, situation, etc. keyword should be long enough. Form: <ImgGen="<keyword-formatted prompt>">',
                      emotionInstructions: "",
                  }
                : {
                      prompt: "best quality, {{slot}}",
                      negative: "worse quality",
                      instructions:
                          "You must always output the character's image as a keyword-formatted prompts that can be used in stable diffusion. only output the that prompt, depending on character, place, situation, etc. keyword should be long enough.",
                      emotionInstructions: "",
                  };
        default:
            return {
                prompt: "",
                negative: "",
                instructions: "",
                emotionInstructions: "",
            };
    }
}

/** The version in the character editor, including an explicit blank. Older imports may have only a
 * top-level version, or the stringified value of a missing card field. */
export function characterCardVersion(card: {
    additionalData?: { character_version?: unknown };
    characterVersion?: unknown;
}): string {
    const edited = card.additionalData?.character_version;
    if (typeof edited === "string") return edited;
    const legacy = card.characterVersion;
    return typeof legacy === "string" && legacy !== "undefined" && legacy !== "null" ? legacy : "";
}

type Defaults = readonly (readonly [string, (record: Record<string, unknown>) => unknown])[];

export const VOICEVOX_CONFIG_DEFAULTS = {
    SPEED_SCALE: 1,
    PITCH_SCALE: 0,
    INTONATION_SCALE: 1,
    VOLUME_SCALE: 1,
} as const;

const EVERY_CHARACTER: Defaults = [
    ["name", () => ""],
    ["firstMessage", () => ""],
    ["globalLore", () => []],
    ["customscript", () => []],
    ["emotionImages", () => []],
    ["viewScreen", () => "none"],
];

const SINGLE_CHARACTER: Defaults = [
    ["desc", () => ""],
    ["bias", () => []],
    ["sdData", defaultSdData],
    ["utilityBot", () => false],
    ["triggerscript", () => []],
    ["alternateGreetings", () => []],
    ["exampleMessage", () => ""],
    ["creatorNotes", () => ""],
    ["systemPrompt", () => ""],
    ["tags", () => []],
    ["creator", () => ""],
    ["characterVersion", () => ""],
    ["personality", () => ""],
    ["scenario", () => ""],
    ["firstMsgIndex", () => -1],
    [
        "additionalData",
        ({ characterVersion }) => ({
            tag: [],
            creator: "",
            character_version: characterCardVersion({ characterVersion }),
        }),
    ],
    ["voicevoxConfig", () => ({ ...VOICEVOX_CONFIG_DEFAULTS })],
    ["additionalText", () => ""],
    ["depth_prompt", () => ({ depth: 0, prompt: "" })],
    ["hfTTS", () => ({ model: "", language: "en" })],
    ["backgroundHTML", () => ""],
    ["backgroundCSS", () => ""],
    ["ttsMode", () => ""],
];

const missing = (value: unknown) => value === undefined || value === null;

/**
 * The fields `normalizeCharacter` reads by value; it reads every other field only for being missing.
 * The client's save loop relies on this list to run the helper without parsing a whole character
 * (`resourceSync.svelte.ts`, `canonicalShape`): a new by-value read must be added here.
 */
export const CHARACTER_SHAPE_FIELDS: readonly string[] = [
    "type",
    "name",
    "creatorNotes",
    "characterVersion",
    "characters",
    "characterTalks",
    "characterActive",
    "viewScreen",
    "inlayViewScreen",
    "oaiTTSConfig",
    "remoteMedia",
    "onboarding",
];

/**
 * A character with its defaults: a new object (the input is not changed) with the input's own fields
 * in their order, defaults set where a field is `undefined` or `null` (absent fields are appended
 * in the fixed order above). The catalog needs strings for `name` and a single character's
 * `creatorNotes`, so other values also get the empty default, including on older stored cards.
 * Never touches `chats`, `chatPage`, `reloadKeys`, or `chaId`. A group's `characterTalks` and
 * `characterActive` are rebuilt when they are not lists as long as its `characters`.
 * A supplied `oaiTTSConfig.apiKey` is dropped; characters name write-only credentials instead.
 * A supplied `remoteMedia` is put in order (`normalizeMediaAnswers`).
 * A supplied `onboarding` is checked and deterministically repaired (`normalizeCharacterOnboardingRecord`), or dropped when not an object.
 * Idempotent. Throws `CharacterShapeError` for a group whose `characters` is set but not a list. Reads
 * only `CHARACTER_SHAPE_FIELDS` by value; keep that list current.
 */
export function normalizeCharacter<T extends character | groupChat | Record<string, unknown>>(input: T): T {
    const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    const config = out.oaiTTSConfig;
    if (config && typeof config === "object" && Object.hasOwn(config, "apiKey")) {
        const clean = { ...config } as Record<string, unknown>;
        delete clean.apiKey;
        out.oaiTTSConfig = clean;
    }
    if (!missing(out.remoteMedia)) out.remoteMedia = normalizeMediaAnswers(out.remoteMedia);
    if (out.onboarding !== undefined) {
        const onboarding = normalizeCharacterOnboardingRecord(out.onboarding);
        if (onboarding === undefined) delete out.onboarding;
        else out.onboarding = onboarding;
    }
    const fill = (defaults: Defaults) => {
        for (const [field, make] of defaults) {
            const catalogText = field === "name" || field === "creatorNotes";
            if (catalogText ? typeof out[field] !== "string" : missing(out[field])) {
                out[field] = make(out);
            }
        }
    };
    if (missing(out.type)) {
        out.type = "character";
    }
    fill(EVERY_CHARACTER);
    if (out.type === "group") {
        if (missing(out.characters)) {
            out.characters = [];
        }
        if (!Array.isArray(out.characters)) {
            throw new CharacterShapeError("a group's characters must be a list");
        }
        const members = out.characters.length;
        if (!Array.isArray(out.characterTalks) || out.characterTalks.length !== members) {
            out.characterTalks = Array.from({ length: members }, () => (1 / 6) * 4);
        }
        if (!Array.isArray(out.characterActive) || out.characterActive.length !== members) {
            out.characterActive = Array.from({ length: members }, () => true);
        }
    } else {
        fill(SINGLE_CHARACTER);
        if (missing(out.newGenData)) {
            out.newGenData = inlayScreenGenData(out.viewScreen, out.inlayViewScreen);
        }
    }
    return out as T;
}
