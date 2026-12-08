import type { Chat, character } from "../../../shared/database.ts";
import { orphanedOverrideEntries, type OrphanedOverrideEntry } from "../../../shared/lore/overrides.ts";
import type { ResourceStore } from "../data/resourceStore.ts";

/**
 * Checks chat metadata against the owner already read at admission: the chat's effective character
 * (`effectiveCharacter.ts`), whose lore is the card the chat uses. `chat` is the chat's metadata when
 * the caller read it in the same synchronous step; otherwise it is read here. The job scope handles a
 * missing owner.
 */
export function readOrphanedOverrideEntries(
    store: ResourceStore,
    ref: { characterId: string; chatId: string },
    owner: Pick<character, "globalLore"> | null,
    chat: Pick<Chat, "loreOverrides"> | null | undefined = store.chatMeta(ref.characterId, ref.chatId)?.data,
): OrphanedOverrideEntry[] {
    const overrides = chat?.loreOverrides ?? [];
    if (overrides.length === 0 || !owner) {
        return [];
    }
    return orphanedOverrideEntries(owner.globalLore ?? [], overrides);
}
