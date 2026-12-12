import type { Chat, character } from "../../../shared/database.ts";
import { orphanedOverrideEntries, type OrphanedOverrideEntry } from "../../../shared/lore/overrides.ts";

/**
 * Admission checks its chat metadata against the effective character whose card supplies the lore.
 * The job scope handles a missing owner.
 */
export function readOrphanedOverrideEntries(
    owner: Pick<character, "globalLore"> | null,
    chat: Pick<Chat, "loreOverrides"> | null,
): OrphanedOverrideEntry[] {
    const overrides = chat?.loreOverrides ?? [];
    if (overrides.length === 0 || !owner) {
        return [];
    }
    return orphanedOverrideEntries(owner.globalLore ?? [], overrides);
}
