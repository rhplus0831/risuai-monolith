import { createHash } from "node:crypto";
import {
    CARD_SNAPSHOT_FIELDS,
    type CharacterVersion,
    overlayCharacterVersion,
} from "../../../shared/characterVersions.ts";
import type { Chat, character, groupChat } from "../../../shared/database.ts";
import { RESOURCE_KIND } from "../../../shared/resources.ts";
import type { ResourceKind, ResourceKindRegistry } from "../data/kinds.ts";
import type { ResourceStore, StoredResource } from "../data/resourceStore.ts";

/**
 * The effective character of a chat: the character whose card the chat uses. A chat that names no
 * snapshot (`Chat.characterVersionId` unset) uses its owner's stored record, the head. A pinned
 * chat uses the head with the card of the `characterVersions` record it names laid over it
 * (`overlayCharacterVersion`): the card fields are the snapshot's and every other field stays the
 * head's. Server readers that act for one chat (generation, display transforms, memory) resolve the
 * character here, so a pinned chat never reads the head's card. Nothing here writes.
 *
 * A pin whose snapshot is gone is reported, never resolved to the head. The error a job or a route
 * throws for it, `CharacterVersionGoneError`, is in `jobScope.ts`: it extends the registry's
 * `GenerationRunnerError`, and the registry (`generationJobs.ts`) imports this module for admission,
 * so this module imports nothing from it.
 */

/** The machine code of a pin whose snapshot is gone: the `error` of the 409 body and the job failure code. */
export const CHARACTER_VERSION_GONE = "characterVersionGone";

/** The 409 body of a chat pinned to a snapshot that is gone. */
export type CharacterVersionGoneBody = { error: typeof CHARACTER_VERSION_GONE; versionId: string };

export function characterVersionGoneBody(versionId: string): CharacterVersionGoneBody {
    return { error: CHARACTER_VERSION_GONE, versionId };
}

/** The part of a chat a resolution reads: stored metadata, a summary, or a whole chat all carry it. */
type PinnedChat = Pick<Chat, "characterVersionId"> | null | undefined;

/** The fields of an owner record a resolution reads; a character, a group, or a projection shell. */
type OwnerLike = { chaId?: unknown; type?: unknown; versions?: unknown };

/**
 * A resolution's answer. `character` alone: the chat follows the head (or the owner is a group,
 * which has no snapshots). With `versionId`: the head under the named snapshot's card, and the
 * revision of the snapshot record read. `missingVersionId`: the chat names a snapshot that the
 * owner does not list, that has no record, or whose record belongs to another character; no
 * character is given, so a caller cannot fall back to the head by accident.
 */
export type EffectiveCharacter<T> =
    | { character: T; versionId?: undefined; versionRevision?: undefined; missingVersionId?: undefined }
    | {
          character: T;
          versionId: string;
          versionRevision: string;
          versionData: CharacterVersion;
          missingVersionId?: undefined;
      }
    | { character?: undefined; versionId?: undefined; versionRevision?: undefined; missingVersionId: string };

/** The snapshot `chat` names, or undefined when it follows its owner's head. */
export function pinnedVersionId(chat: PinnedChat): string | undefined {
    const id = chat?.characterVersionId;
    return typeof id === "string" && id !== "" ? id : undefined;
}

const cardFields: ReadonlySet<string> = new Set(CARD_SNAPSHOT_FIELDS);

/**
 * Whether a patch of a character record with these top-level fields changes its card. A job refuses
 * such a write to the owner of a pinned chat: the chat reads its snapshot's card, which is frozen,
 * and the owner's current card is what its other chats use.
 */
export function patchesCard(fields: Iterable<string>): boolean {
    for (const field of fields) {
        if (cardFields.has(field)) {
            return true;
        }
    }
    return false;
}

/** The `characterVersions` kind; undefined in a registry without it, where every pin resolves as gone. */
export function characterVersionsKind(kinds: ResourceKindRegistry): ResourceKind | undefined {
    return kinds.get(RESOURCE_KIND.characterVersions);
}

/**
 * The two kinds a resolution reads, for a reader that holds kinds instead of the registry. Without
 * `versions` no snapshot can be read: an unpinned chat resolves as always and every pin as gone.
 */
export type CharacterKinds = { characters: ResourceKind; versions: ResourceKind | undefined };

/**
 * The effective character of `chat` over an owner already read (`owner`, a stored record or a
 * projection shell of it). An unpinned chat and a group owner answer `owner` itself with no store
 * read. A pinned chat costs one `get` of the snapshot record, after the membership check on
 * `owner.versions`, unless admission supplied the same snapshot at its checked revision.
 */
export function overlayPinnedVersion<T extends OwnerLike>(
    store: Pick<ResourceStore, "get">,
    versionsKind: ResourceKind | undefined,
    owner: T,
    chat: PinnedChat,
    cached?: StoredResource<unknown>,
): EffectiveCharacter<T> {
    const versionId = pinnedVersionId(chat);
    if (versionId === undefined || owner.type === "group") {
        return { character: owner };
    }
    const listed =
        Array.isArray(owner.versions) && owner.versions.some((version: { id?: unknown }) => version?.id === versionId);
    const record =
        listed && versionsKind ? (cached?.id === versionId ? cached : store.get(versionsKind, versionId)) : null;
    const version = record?.data as CharacterVersion | undefined;
    if (
        !record ||
        !version ||
        version.characterId !== owner.chaId ||
        typeof version.card !== "object" ||
        version.card === null
    ) {
        return { missingVersionId: versionId };
    }
    return {
        // The overlay reads and writes card fields only, whatever else the owner object holds.
        character: overlayCharacterVersion(owner as never, version.card) as T,
        versionId,
        versionRevision: record.revision,
        versionData: version,
    };
}

/**
 * The effective character of `chat`, whose owner is `characterId`, as stored now: reads the stored
 * head, then `overlayPinnedVersion`. Null when the owner has no record (a caller reports the missing
 * owner as it did before pins existed). An unpinned chat costs the one read of the head.
 */
export function readEffectiveCharacter<T extends OwnerLike = character | groupChat>(
    store: Pick<ResourceStore, "get">,
    kinds: CharacterKinds,
    characterId: string,
    chat: PinnedChat,
): EffectiveCharacter<T> | null {
    const owner = store.get(kinds.characters, characterId)?.data as T | undefined;
    if (!owner) {
        return null;
    }
    return overlayPinnedVersion(store, kinds.versions, owner, chat);
}

/** `readEffectiveCharacter` with the kinds of a registry; null too when it has no `characters` kind. */
export function resolveEffectiveCharacter<T extends OwnerLike = character | groupChat>(
    store: Pick<ResourceStore, "get">,
    kinds: ResourceKindRegistry,
    characterId: string,
    chat: PinnedChat,
): EffectiveCharacter<T> | null {
    const characters = kinds.get(RESOURCE_KIND.characters);
    return characters
        ? readEffectiveCharacter(store, { characters, versions: characterVersionsKind(kinds) }, characterId, chat)
        : null;
}

/**
 * The identity of a chat's owner for the display transform caches: the head's identity for an
 * unpinned chat, unchanged, and for a pinned chat a digest of the head's identity, the snapshot's
 * id, and the snapshot record's revision (null: no such record), so the renders of two snapshots
 * and of the head never share an entry.
 */
export function pinnedOwnerIdentity(
    headIdentity: string,
    versionId: string | undefined,
    versionRevision: string | null,
): string {
    if (versionId === undefined) {
        return headIdentity;
    }
    return createHash("sha256")
        .update(JSON.stringify([headIdentity, versionId, versionRevision]))
        .digest("base64url");
}
