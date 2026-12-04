import type { ClientCharacter } from "../storage/characterStore.svelte";
import { inlayScreenGenData } from "../../../shared/characters.ts";

export function updateInlayScreen(char: ClientCharacter) {
    char.newGenData = inlayScreenGenData(char.viewScreen, char.inlayViewScreen);
    return char;
}
