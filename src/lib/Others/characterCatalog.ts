import type { Database } from "../../../shared/database.ts";
import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { isArchivedGroup } from "src/ts/storage/archivedGroup";
import { characterLastChattedAt } from "src/ts/storage/chatStore.svelte";
import { matchesAny, type PreparedQuery } from "src/ts/util/koreanSearch";

export const CHARACTER_SORT_MODES = ["default", "name", "recent", "favorite"] as const;
export type CharacterSortMode = (typeof CHARACTER_SORT_MODES)[number];
const SORT_KEY = "risu-character-catalog-sort";

function validSort(value: unknown): CharacterSortMode {
    return CHARACTER_SORT_MODES.includes(value as CharacterSortMode) ? (value as CharacterSortMode) : "default";
}

export function readCharacterSortMode(): CharacterSortMode {
    try {
        return validSort(localStorage.getItem(SORT_KEY));
    } catch {
        return "default";
    }
}

export function writeCharacterSortMode(mode: CharacterSortMode): CharacterSortMode {
    const value = validSort(mode);
    try {
        localStorage.setItem(SORT_KEY, value);
        return value;
    } catch {
        return "default";
    }
}

/** Sidebar order, with folder members expanded in place. First occurrences win. */
export function flattenCharacterOrder(order: readonly Database["characterOrder"][number][] = []): string[] {
    return [...new Set(order.flatMap((entry) => (typeof entry === "string" ? [entry] : entry.data)))];
}

export function sortAndFilterCharacters<T extends AnyClientCharacter>(
    characters: readonly T[],
    options: {
        sortMode?: CharacterSortMode;
        order?: readonly Database["characterOrder"][number][];
        favoriteIds?: ReadonlySet<string>;
        favoritesOnly?: boolean;
        query?: PreparedQuery | null;
        trash?: boolean;
        lastChattedAt?: (chaId: string, fallback?: unknown) => number;
    } = {},
): (T & { interaction: number })[] {
    const { sortMode = "default", favoriteIds = new Set<string>(), query, trash = false } = options;
    const positions = new Map(flattenCharacterOrder(options.order).map((id, index) => [id, index]));
    const lastChattedAt = options.lastChattedAt ?? characterLastChattedAt;
    const rows = characters
        .map((character, index) => ({ character, index }))
        .filter(
            ({ character: c }) =>
                !isArchivedGroup(c) &&
                Boolean(c.trashTime) === trash &&
                (trash ||
                    ((!options.favoritesOnly || favoriteIds.has(c.chaId)) && (!query || matchesAny([c.name], query)))),
        )
        .map(({ character, index }) => ({
            character,
            index,
            interaction: lastChattedAt(character.chaId, character.lastInteraction),
        }));
    const orderOf = (row: (typeof rows)[number]) => positions.get(row.character.chaId) ?? positions.size + row.index;
    if (!trash)
        rows.sort((a, b) => {
            const order = orderOf(a) - orderOf(b) || a.index - b.index;
            const name = (a.character.name ?? "")
                .toLocaleLowerCase()
                .localeCompare((b.character.name ?? "").toLocaleLowerCase());
            if (sortMode === "default") return order;
            if (sortMode === "name") return name || order;
            const favorite =
                sortMode === "favorite"
                    ? Number(favoriteIds.has(b.character.chaId)) - Number(favoriteIds.has(a.character.chaId))
                    : 0;
            return favorite || b.interaction - a.interaction || name || order;
        });
    return rows.map(({ character, interaction }) => ({ ...character, interaction }));
}
