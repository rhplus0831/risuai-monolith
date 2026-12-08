import { CharacterShapeError, normalizeCharacter } from "../../../../shared/characters.ts";
import { isValidResourceId } from "../../../../shared/resources.ts";
import { ResourceValidationError } from "../resourceStore.ts";
import { isPlainObject, requireObject } from "./shared.ts";

/**
 * The `characters` normalizer: a character record is an object whose `chaId` is its resource id and
 * which holds no chats (they live in the chat tables), with the shared deterministic defaults filled
 * in (`normalizeCharacter`, `shared/characters.ts`; idempotent, so a run of the normalization pass rewrites a stored
 * character once). Legacy TTS keys are dropped by that shared helper after startup/restore conversion. A group whose `characters` is not a list is refused. A present
 * `versions` must be a list of `{ id, label, characterVersion, createdAt }` entries with distinct
 * resource ids, and is kept as given. The kind is
 * `shallowNormalize`: nothing given is changed, and every field not replaced is kept by reference.
 */
export function normalizeCharacterRecord(input: unknown, id: string): Record<string, unknown> {
    const character = requireObject(input, "character");
    if (character.chaId !== id) {
        throw new ResourceValidationError("character.chaId must equal the resource id");
    }
    if (Object.hasOwn(character, "chats")) {
        throw new ResourceValidationError("character must not hold chats");
    }
    if (character.versions !== undefined) {
        assertCharacterVersionList(character.versions);
    }
    try {
        return normalizeCharacter(character);
    } catch (error) {
        if (error instanceof CharacterShapeError) {
            throw new ResourceValidationError(`character: ${error.message}`);
        }
        throw error;
    }
}

/** `character.versions`: the entries of the character's version snapshots, each under its own record id. */
function assertCharacterVersionList(value: unknown): void {
    if (!Array.isArray(value)) {
        throw new ResourceValidationError("character.versions must be an array");
    }
    const ids = new Set<string>();
    for (const entry of value) {
        if (
            !isPlainObject(entry) ||
            !isValidResourceId(entry.id) ||
            typeof entry.label !== "string" ||
            typeof entry.characterVersion !== "string" ||
            typeof entry.createdAt !== "number" ||
            !Number.isFinite(entry.createdAt)
        ) {
            throw new ResourceValidationError(
                "character.versions must be an array of { id: resource id, label: string, characterVersion: string, createdAt: finite number }",
            );
        }
        if (ids.has(entry.id)) {
            throw new ResourceValidationError(`character.versions lists ${entry.id} twice`);
        }
        ids.add(entry.id);
    }
}
