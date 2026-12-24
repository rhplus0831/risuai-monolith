import { type AnyClientCharacter, selectedCharacter, characterList } from "../../../storage/characterStore.svelte";
import { isValidCharacterTrashTime } from "../../../../../shared/characters.ts";
import { onlyCharacterNamed } from "../../../../../shared/mcp/risuaccess/entries.ts";
import type { DeepReadonly } from "../../../../../shared/readonly.ts";

/**
 * The record of the character a tool names (by `chaId`, else by name; the selected one for an
 * empty id), typed read-only: the write tools change it only through `updateCharacter`. Its chats
 * are the chat module's (the host's `currentMessages` loads them). One in the Trash is not found.
 */
export function getCharacter(id: string): DeepReadonly<AnyClientCharacter> | undefined {
    if (!id) return selectedCharacter();
    const active = characterList().filter((c) => !isValidCharacterTrashTime(c.trashTime));
    return (
        active.find((c) => c.chaId === id) ??
        onlyCharacterNamed(
            id,
            active.filter((c) => c.name === id),
        )
    );
}
