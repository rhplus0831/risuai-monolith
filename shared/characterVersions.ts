import type { character } from "./database.ts";
import { greetingText } from "./greetings.ts";
import type { OrphanedOverrideEntry } from "./lore/overrides.ts";

/**
 * Character versions: a character record (`characters`, the head) holds the current card, and each
 * earlier card is kept as a frozen snapshot record of the `characterVersions` kind
 * (`CharacterVersion`). The head lists its snapshots in `character.versions`, and a chat names the
 * snapshot it uses in `Chat.characterVersionId` (absent: the head). Every `character` field is in
 * exactly one of four groups: the card fields a snapshot holds (`CARD_SNAPSHOT_FIELDS`), the fields
 * that stay with the head whatever card a chat uses (`HEAD_LOCAL_CHARACTER_FIELDS`), the tab's
 * facades, and `versions` itself. Shared by the client and the server; nothing here writes.
 */

/** A snapshot's entry in its character's `versions` list. */
export type CharacterVersionMeta = {
    /** The id of the `characterVersions` record. */
    id: string;
    /** The name the user gave the snapshot. */
    label: string;
    /** The card's editable version text when the snapshot was made; empty when it had none. */
    characterVersion: string;
    /** When the snapshot was made, in epoch milliseconds. */
    createdAt: number;
};

/** The card fields: what a card defines about the character. A snapshot holds these and nothing else. */
export const CARD_SNAPSHOT_FIELDS = [
    "name",
    "nickname",
    "image",
    "firstMessage",
    "alternateGreetings",
    "group_only_greetings",
    "firstMsgIndex",
    "desc",
    "personality",
    "scenario",
    "exampleMessage",
    "creatorNotes",
    "systemPrompt",
    "postHistoryInstructions",
    "replaceGlobalNote",
    "additionalText",
    "translatorNote",
    "depth_prompt",
    "globalLore",
    "loreSettings",
    "loreExt",
    "lorePlus",
    "customscript",
    "triggerscript",
    "defaultVariables",
    "onboarding",
    "scriptstate",
    "emotionImages",
    "additionalAssets",
    "ccAssets",
    "viewScreen",
    "inlayViewScreen",
    "largePortrait",
    "hideChatIcon",
    "sdData",
    "newGenData",
    "backgroundHTML",
    "backgroundCSS",
    "bias",
    "utilityBot",
    "removedQuotes",
    "escapeOutput",
    "doNotChangeSeperateModels",
    "lowLevelAccess",
    "modules",
    "moduleNamespace",
    "customModuleToggle",
    "prebuiltAssetCommand",
    "prebuiltAssetStyle",
    "prebuiltAssetExclude",
    "tags",
    "creator",
    "characterVersion",
    "additionalData",
    "extentions",
    "license",
    "private",
    "source",
    "creation_date",
    "modification_date",
] as const satisfies readonly (keyof character)[];

export type CardSnapshotField = (typeof CARD_SNAPSHOT_FIELDS)[number];

/**
 * The fields that stay the head's: identity and catalog state, and this server's own settings for the
 * character (speech, the VITS model, memory, the notification text, the servers it may load files from). No
 * snapshot holds them, and `overlayCharacterVersion` leaves them the head's whatever card it applies.
 * `structuredMemoryInstructions` is here although cards carry it: the writer's instructions belong to
 * the character's chats, not to one card.
 */
export const HEAD_LOCAL_CHARACTER_FIELDS = [
    "chaId",
    "type",
    "chatFolders",
    "trashTime",
    "imported",
    "lastInteraction",
    "notes",
    "ttsMode",
    "ttsSpeech",
    "ttsReadOnlyQuoted",
    "oaiVoice",
    "oaiTTSConfig",
    "voicevoxConfig",
    "naittsConfig",
    "gptSoVitsConfig",
    "fishSpeechConfig",
    "hfTTS",
    "vits",
    "supaMemory",
    "supaMemoryOnCount",
    "structuredMemoryLanguage",
    "structuredMemoryInstructions",
    "customNotificationMessage",
    "remoteMedia",
] as const satisfies readonly (keyof character)[];

export type HeadLocalCharacterField = (typeof HEAD_LOCAL_CHARACTER_FIELDS)[number];

/** The tab's views on a character, and the snapshot list itself: no snapshot holds them. */
type UnsnapshottedCharacterField = "chats" | "chatPage" | "reloadKeys" | "versions";

type NoField<T extends never> = T;

/**
 * Does not compile when a `character` field is in none of the groups or in two of them, so a new
 * field must be given to the card or to the head before the type check passes.
 */
export type CharacterFieldGroupsAreAPartition = NoField<
    | Exclude<keyof character, CardSnapshotField | HeadLocalCharacterField | UnsnapshottedCharacterField>
    | Extract<CardSnapshotField, HeadLocalCharacterField | UnsnapshottedCharacterField>
    | Extract<HeadLocalCharacterField, UnsnapshottedCharacterField>
>;

/**
 * A frozen card: the card fields of a character as they were stored. A field the character lacked
 * is absent, and absence is part of the card (`overlayCharacterVersion`).
 */
export type CharacterCardSnapshot = Pick<character, CardSnapshotField>;

/** A `characterVersions` record: one frozen card of character `characterId`, keyed by `id`. */
export type CharacterVersion = {
    id: string;
    /** The `chaId` of the character that lists this snapshot in its `versions`. */
    characterId: string;
    label: string;
    createdAt: number;
    card: CharacterCardSnapshot;
};

/**
 * The card of `source`: a new object with its own card fields that are not `undefined`, in
 * `CARD_SNAPSHOT_FIELDS` order, and nothing else. The values are `source`'s own (a shallow copy).
 */
export function extractCardSnapshot(source: CharacterCardSnapshot): CharacterCardSnapshot {
    const card: Record<string, unknown> = {};
    for (const field of CARD_SNAPSHOT_FIELDS) {
        if (Object.hasOwn(source, field) && source[field] !== undefined) {
            card[field] = source[field];
        }
    }
    return card as CharacterCardSnapshot;
}

/**
 * `base` with the card `snapshot`: a shallow copy of `base` in which every card field is the
 * snapshot's. A card field the snapshot lacks is removed, so an optional field that `base` gained
 * after the snapshot was made does not show through. Every other field stays `base`'s. Fills no
 * default: the result holds exactly what the two inputs held.
 */
export function overlayCharacterVersion<T extends CharacterCardSnapshot>(base: T, snapshot: CharacterCardSnapshot): T {
    const out: Record<string, unknown> = { ...base };
    for (const field of CARD_SNAPSHOT_FIELDS) {
        if (Object.hasOwn(snapshot, field) && snapshot[field] !== undefined) {
            out[field] = snapshot[field];
        } else {
            delete out[field];
        }
    }
    return out as T;
}

type GreetingCard = { firstMessage: string; alternateGreetings?: readonly string[] | null };

/**
 * The `Chat.fmIndex` of a chat that moves from card `from` to card `to` and keeps the greeting it
 * showed: the place of that exact text among `to`'s greetings (-1 for `firstMessage`, else the first
 * matching alternate). When `to` has no greeting with that text, the stored index is returned as it
 * is, and readers resolve it against `to` through `greetingIndex`. `group_only_greetings` is not a
 * chat greeting and is not looked at.
 */
export function transitionGreetingIndex(
    from: GreetingCard,
    to: GreetingCard,
    storedFmIndex: number | undefined,
): number | undefined {
    const shown = greetingText(from, storedFmIndex);
    if (typeof shown !== "string") {
        return storedFmIndex;
    }
    if (to.firstMessage === shown) {
        return -1;
    }
    const alternate = (to.alternateGreetings ?? []).indexOf(shown);
    return alternate === -1 ? storedFmIndex : alternate;
}

/** The chats a card change would leave with lore overrides whose owner entries the new card lacks. */
export type CharacterVersionOrphanedOverrides = {
    error: "chatLoreOverrideOrphaned";
    chats: { chatId: string; name: string; entries: OrphanedOverrideEntry[] }[];
    /** Identifies the full overrides behind this list, including their contents. */
    pruneToken: string;
};

/**
 * `POST /api/character-versions/merge`: the card of character `sourceChaId` becomes the head card of
 * `targetChaId`, whose previous card is kept as a new snapshot named `snapshotLabel`. Both revisions
 * must be the stored ones. `existingChatsMode` decides the target's chats that name no snapshot:
 * `pinPrevious` pins them to the new snapshot, `followLatest` leaves them on the head. The source
 * character and its chats are not changed.
 */
export type CharacterVersionMergeRequest = {
    targetChaId: string;
    sourceChaId: string;
    targetRevision: string;
    sourceRevision: string;
    snapshotLabel: string;
    existingChatsMode: "pinPrevious" | "followLatest";
    /** With `followLatest`, confirm the exact overrides from a `chatLoreOverrideOrphaned` refusal. */
    pruneToken?: string;
};

/** The target after a merge: its new revision and the entry of the snapshot that holds its previous card. */
export type CharacterVersionMergeAnswer = { characterId: string; revision: string; version: CharacterVersionMeta };

/**
 * A merge's 409: `groupArchived` (either character is a group), `stale` (either is missing, in the
 * trash, or at another revision), `generating` (either is held by a job, a chat lock, or a memory
 * rebuild), or the chats whose overrides `followLatest` would orphan.
 */
export type CharacterVersionMergeRefusal =
    { error: "groupArchived" | "stale" | "generating" } | CharacterVersionOrphanedOverrides;

/**
 * `POST /api/character-versions/activate`: snapshot `versionId` of `characterId` becomes the head
 * card, and the head card it replaces is kept as a new snapshot named `snapshotLabel`. `revision`
 * must be the character's stored one. The activated snapshot stays, with the chats pinned to it.
 */
export type CharacterVersionActivateRequest = {
    characterId: string;
    versionId: string;
    revision: string;
    snapshotLabel: string;
    /** Pin the chats that name no snapshot to the new snapshot of the replaced head; otherwise they follow the head. */
    pinUnpinnedChats?: boolean;
    /** Without pinning, confirm the exact overrides from a `chatLoreOverrideOrphaned` refusal. */
    pruneToken?: string;
};

/** The character after an activation: its new revision and the entry of the snapshot that holds the replaced head. */
export type CharacterVersionActivateAnswer = { characterId: string; revision: string; version: CharacterVersionMeta };

/**
 * An activation's 409: `groupArchived` (the character is a group), `stale` (the character is missing,
 * in the trash, or at another revision), `generating` (it is held by a job, a chat lock, or a memory
 * rebuild), `characterVersionGone` (the character's `versions` does not list `versionId`, or its
 * record is missing or names another character), or the chats whose overrides following the head
 * would orphan.
 */
export type CharacterVersionActivateRefusal =
    | { error: "groupArchived" | "stale" | "generating" }
    | { error: "characterVersionGone"; versionId: string }
    | CharacterVersionOrphanedOverrides;

/**
 * `POST /api/character-versions/delete`: removes snapshot `versionId` from `characterId`'s `versions`
 * and deletes its record when that record names this character. `revision` must be the character's
 * stored one.
 */
export type CharacterVersionDeleteRequest = { characterId: string; versionId: string; revision: string };

/** The character after a snapshot's deletion: its new revision. */
export type CharacterVersionDeleteAnswer = { characterId: string; revision: string };

/**
 * A deletion's 409: `stale` (the character is missing, in the trash, or at another revision),
 * `characterVersionGone` (the character's `versions` does not list `versionId`), or `versionInUse`
 * with the number of the character's chats, trashed ones included, that name the snapshot.
 */
export type CharacterVersionDeleteRefusal =
    | { error: "stale" }
    | { error: "characterVersionGone"; versionId: string }
    | { error: "versionInUse"; chatCount: number };
