import type { ClientCharacter } from "../storage/characterStore.svelte";
import { inlayScreenGenData } from "../../../shared/characters.ts";

/**
 * Changes a character's view screen or its inlay option. A `newGenData` text becomes the new mode's built-in one only
 * while it is empty or still the old mode's, so what the person wrote stays.
 */
export function updateInlayScreen(
    char: ClientCharacter,
    mode: Partial<Pick<ClientCharacter, "viewScreen" | "inlayViewScreen">>,
) {
    const before = inlayScreenGenData(char.viewScreen, char.inlayViewScreen);
    Object.assign(char, mode);
    const texts = inlayScreenGenData(char.viewScreen, char.inlayViewScreen);
    const stored = char.newGenData;
    for (const field of Object.keys(texts) as (keyof typeof texts)[]) {
        if (stored?.[field] && stored[field] !== before[field]) texts[field] = stored[field];
    }
    char.newGenData = { ...stored, ...texts };
}
