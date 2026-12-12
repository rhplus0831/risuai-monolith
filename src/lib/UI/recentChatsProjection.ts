import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { isArchivedGroup } from "src/ts/storage/archivedGroup";
import { matchesAny, type PreparedQuery } from "src/ts/util/koreanSearch";
import { makeCharacterAgoText, type CharacterAgoTextOptions } from "./mainMenuProjection";

export const HOME_RECENT_CHATS_COLLAPSED_LIMIT = 6;

export interface RecentChatItem {
    chaId: string;
    chatId: string;
    chatName: string;
    characterName: string;
    characterImage: string;
    lastMessageAt: number;
    agoText: string;
    preview?: string;
}

type RecentChatSummary = {
    id: string;
    name: string;
    lastMessageAt?: number;
    lastMessagePreview?: string;
    trashedAt?: number;
};

/** A read-only projection of active summaries; never hydrates a conversation. */
export function collectRecentChats(
    characters: readonly AnyClientCharacter[],
    chatSummariesOf: (chaId: string) => readonly RecentChatSummary[],
    options: CharacterAgoTextOptions,
): RecentChatItem[] {
    const items: RecentChatItem[] = [];
    for (const character of characters) {
        if (character.trashTime || isArchivedGroup(character) || character.chaId === "§playground") continue;
        for (const chat of chatSummariesOf(character.chaId)) {
            const time = chat.lastMessageAt;
            if (chat.trashedAt !== undefined || typeof time !== "number" || !Number.isFinite(time) || time <= 0)
                continue;
            const item: RecentChatItem = {
                chaId: character.chaId,
                chatId: chat.id,
                chatName: chat.name,
                characterName: character.name || "Unnamed",
                characterImage: character.image ?? "",
                lastMessageAt: time,
                agoText: makeCharacterAgoText(time, options),
                // Only visible rows and an active search subscribe to a live preview.
                get preview() {
                    return chat.lastMessagePreview;
                },
            };
            items.push(item);
        }
    }
    return items.sort(
        (a, b) =>
            b.lastMessageAt - a.lastMessageAt ||
            a.characterName.localeCompare(b.characterName) ||
            a.chatName.localeCompare(b.chatName) ||
            a.chatId.localeCompare(b.chatId),
    );
}

/** Search the projected rows without rebuilding summaries, relative times, or sort order. */
export function filterRecentChats(items: readonly RecentChatItem[], query: PreparedQuery | null) {
    return query
        ? items.filter((item) => matchesAny([item.chatName, item.characterName, item.preview ?? ""], query))
        : items;
}
