import { language } from "src/lang";
import { alertError } from "../alert";
import { orphanedOverrideEntries, type OrphanedOverrideEntry } from "../../../shared/lore/overrides.ts";
import { resolvedEffectiveCharacterNow, resolveEffectiveCharacter } from "../storage/characterVersions.svelte";
import { findChat, type ChatRef } from "../storage/chatStore.svelte";

/**
 * Checks loaded chat overrides against the lore of the card their chat uses with
 * `shared/lore/overrides.ts` and formats the refusal shared with server-job errors. Callers that
 * clear history or append input must check before those writes; the server's later refusal cannot
 * undo them. Missing chats or owners yield no locally detected orphans.
 *
 * A chat pinned to a character version snapshot is checked against that snapshot's lore, as the
 * server's admission checks it. The check itself is synchronous and reads the snapshot from the
 * tab's cache (`resolvedEffectiveCharacterNow`), since its callers run it inside a step that must
 * not await. So each caller first awaits `loadOverrideOwner` when `overrideOwnerUnloaded` says the
 * snapshot is not loaded (holding its chat pin), then enters its synchronous step and rechecks there
 * whatever the await could have changed. A snapshot the
 * cache does not hold at the check is not compared with the head's lore: the check passes and the
 * server's admission decides.
 */

/**
 * Loads the version snapshot of a pinned chat so the synchronous check that follows can read it.
 * Resolves to nothing and never rejects, so it cannot be taken for a refusal: a snapshot that
 * cannot be read stays unresolved, and one that is gone is refused by the check.
 */
export async function loadOverrideOwner(ref: ChatRef): Promise<void> {
    try {
        await resolveEffectiveCharacter(ref);
    } catch (error) {
        console.error("[CharacterVersions]", error);
    }
}

/**
 * Whether the check cannot read the chat's version snapshot yet (a pinned chat whose snapshot is not
 * in the cache). A caller awaits `loadOverrideOwner` only then, so a chat that follows its owner's
 * card, or whose snapshot is loaded, keeps a path without that await.
 */
export function overrideOwnerUnloaded(ref: ChatRef): boolean {
    return "unresolved" in resolvedEffectiveCharacterNow(ref);
}

/**
 * Orphans in the loaded chat's overrides of the lore of the card it uses, including a group's own
 * lore. None when the chat's version snapshot is not resolved in the cache.
 */
export function chatOrphanedOverrideEntries(ref: ChatRef): OrphanedOverrideEntry[] {
    const chat = findChat(ref);
    if (!chat) {
        return [];
    }
    const overrides = chat.loreOverrides ?? [];
    if (overrides.length === 0) {
        return [];
    }
    const owner = resolvedEffectiveCharacterNow(ref).character;
    return owner ? orphanedOverrideEntries(owner.globalLore ?? [], overrides) : [];
}

/**
 * The alert text of an orphaned-override refusal, the orphans named one per line. Both refusals show it:
 * the local check (`refuseOrphanedOverrides`) and the server's 409 `chatLoreOverrideOrphaned`
 * (`runPinnedServerJob` in `src/ts/process/serverCommands.ts`).
 */
export function chatLoreOverrideRefusalText(entries: readonly OrphanedOverrideEntry[]): string {
    const strings = language.chatLoreOverrides;
    return [strings.refused, ...entries.map((entry) => entry.name), "", strings.fixes].join("\n");
}

/**
 * Alerts the refusal and answers true when the chat cannot be sent as it is: its version snapshot
 * is gone, or it has orphaned overrides. A caller that writes the chat before its send (a cleared
 * history, an appended user message) checks first, since the server refuses the send only after
 * that write. Synchronous; see the module comment for the await that precedes it.
 */
export function refuseOrphanedOverrides(ref: ChatRef): boolean {
    if (resolvedEffectiveCharacterNow(ref).missingVersionId !== undefined) {
        alertError(language.characterVersions.gone);
        return true;
    }
    const orphans = chatOrphanedOverrideEntries(ref);
    if (orphans.length === 0) {
        return false;
    }
    alertError(chatLoreOverrideRefusalText(orphans));
    return true;
}
