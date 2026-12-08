import { CARD_SNAPSHOT_FIELDS } from "../../../../shared/characterVersions.ts";
import { isValidResourceId } from "../../../../shared/resources.ts";
import { ResourceValidationError } from "../resourceStore.ts";
import { requireObject } from "./shared.ts";

const cardFields: ReadonlySet<string> = new Set(CARD_SNAPSHOT_FIELDS);

/**
 * The `characterVersions` normalizer: a snapshot record is an object whose `id` is its resource id,
 * with its owner's `characterId`, a `label`, a `createdAt` time, and a `card` object. The card may
 * hold only card fields (`CARD_SNAPSHOT_FIELDS`): any other top-level key is refused, not removed,
 * so no pass over stored records or a staged backup ever rewrites a frozen card. Values inside a card
 * field are not inspected and no default is filled in: a snapshot stays exactly what it was written
 * as. An accepted input is returned as it is, which makes the normalizer idempotent.
 */
export function normalizeCharacterVersionRecord(input: unknown, id: string): Record<string, unknown> {
    const version = requireObject(input, "characterVersion");
    if (version.id !== id) {
        throw new ResourceValidationError("characterVersion.id must equal the resource id");
    }
    if (!isValidResourceId(version.characterId)) {
        throw new ResourceValidationError("characterVersion.characterId must be a resource id");
    }
    if (typeof version.label !== "string") {
        throw new ResourceValidationError("characterVersion.label must be a string");
    }
    if (typeof version.createdAt !== "number" || !Number.isFinite(version.createdAt)) {
        throw new ResourceValidationError("characterVersion.createdAt must be a finite number");
    }
    const card = requireObject(version.card, "characterVersion.card");
    for (const field of Object.keys(card)) {
        if (!cardFields.has(field)) {
            throw new ResourceValidationError(`characterVersion.card must not hold ${field}`);
        }
    }
    return version;
}
