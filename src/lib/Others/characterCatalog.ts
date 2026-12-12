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

type CatalogFields = Pick<AnyClientCharacter, "chaId" | "type" | "name" | "image" | "creatorNotes">;
type CatalogSource = CatalogFields & Pick<AnyClientCharacter, "trashTime" | "lastInteraction">;
export type CharacterCatalogRow = CatalogFields & { interaction: number };

interface CatalogFilter {
    favoriteIds?: ReadonlySet<string>;
    favoritesOnly?: boolean;
    query?: PreparedQuery | null;
    trash?: boolean;
}

function matchesCatalog(character: CatalogSource, { favoriteIds, favoritesOnly, query, trash = false }: CatalogFilter) {
    return (
        !isArchivedGroup(character) &&
        Boolean(character.trashTime) === trash &&
        (trash ||
            ((!favoritesOnly || favoriteIds?.has(character.chaId)) && (!query || matchesAny([character.name], query))))
    );
}

/** Trash and Recent Chats still show the active catalog count, without displaying its rows. */
export function countCatalogCharacters(characters: readonly CatalogSource[], filter: CatalogFilter): number {
    let count = 0;
    for (const character of characters) {
        if (matchesCatalog(character, filter)) count++;
    }
    return count;
}

export function sortAndFilterCharacters(
    characters: readonly CatalogSource[],
    options: CatalogFilter & {
        sortMode?: CharacterSortMode;
        order?: readonly Database["characterOrder"][number][];
        lastChattedAt?: (chaId: string, fallback?: unknown) => number;
    } = {},
): CharacterCatalogRow[] {
    const { sortMode = "default", favoriteIds = new Set<string>(), lastChattedAt = characterLastChattedAt } = options;
    const positions = new Map(flattenCharacterOrder(options.order).map((id, index) => [id, index]));
    const rows: { row: CharacterCatalogRow; position: number; sortName?: string }[] = [];
    for (const character of characters) {
        if (!matchesCatalog(character, options)) continue;
        // Enumerating the record would subscribe the catalog to every character field.
        const { chaId, type, name, image, creatorNotes, lastInteraction } = character;
        rows.push({
            row: { chaId, type, name, image, creatorNotes, interaction: lastChattedAt(chaId, lastInteraction) },
            // Stable sort keeps unlisted characters in creation order after the sidebar entries.
            position: positions.get(chaId) ?? positions.size,
        });
    }
    const sortName = (entry: (typeof rows)[number]) => (entry.sortName ??= (entry.row.name ?? "").toLocaleLowerCase());
    if (!options.trash) {
        rows.sort((a, b) => {
            const order = a.position - b.position;
            if (sortMode === "default") return order;
            if (sortMode === "favorite") {
                const favorite = Number(favoriteIds.has(b.row.chaId)) - Number(favoriteIds.has(a.row.chaId));
                if (favorite) return favorite;
            }
            if (sortMode !== "name") {
                const recent = b.row.interaction - a.row.interaction;
                if (recent) return recent;
            }
            return sortName(a).localeCompare(sortName(b)) || order;
        });
    }
    return rows.map(({ row }) => row);
}
