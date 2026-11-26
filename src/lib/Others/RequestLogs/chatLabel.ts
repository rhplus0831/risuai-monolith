import { findCharacter } from "src/ts/storage/characterStore.svelte";
import { chatEntry } from "src/ts/storage/chatStore.svelte";

/** A history row's chat as `character · chat`, from the names this tab holds; empty when it knows neither. */
export function historyChatLabel(chaId: string | null, chatId: string | null): string {
    if (!chaId) {
        return "";
    }
    const character = findCharacter(chaId)?.name;
    const chat = chatId ? chatEntry({ chaId, chatId })?.name : undefined;
    return [character, chat].filter((part) => !!part).join(" · ");
}
