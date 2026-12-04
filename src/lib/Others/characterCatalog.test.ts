import { afterEach, expect, it, vi } from "vitest";
import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { prepareQuery } from "src/ts/util/koreanSearch";
import {
    readCharacterSortMode,
    sortAndFilterCharacters,
    writeCharacterSortMode,
    type CharacterSortMode,
} from "./characterCatalog";

const characters = [
    { chaId: "z", name: "Zeta", type: "character", lastInteraction: 400 },
    { chaId: "b", name: "Bravo", type: "character", lastInteraction: 100 },
    { chaId: "a", name: "alpha", type: "character", lastInteraction: 300 },
    { chaId: "k", name: "홍길동", type: "character", lastInteraction: 200 },
    { chaId: "trash", name: "홍길동", type: "character", trashTime: 1 },
    { chaId: "group", name: "홍길동", type: "group" },
] as AnyClientCharacter[];

const favoriteIds = new Set(["b", "k"]);
const order = ["b", { id: "folder", name: "Folder", color: "", data: ["b", "a", "z"] }, "a"];

it.each([
    ["default", ["b", "a", "z", "k"]],
    ["name", ["a", "b", "z", "k"]],
    ["recent", ["z", "a", "k", "b"]],
    ["favorite", ["k", "b", "z", "a"]],
] as const)("sorts active characters in %s order", (sortMode, expected) => {
    const rows = sortAndFilterCharacters(characters, {
        sortMode,
        order,
        favoriteIds,
        lastChattedAt: (_id, fallback) => Number(fallback),
    });
    expect(rows.map(({ chaId }) => chaId)).toEqual(expected);
});

it("intersects the favorite filter with a Korean initial-consonant query", () => {
    const filter = { favoritesOnly: true, favoriteIds: new Set(["k", "trash", "group"]) };
    const search = (query: string) => sortAndFilterCharacters(characters, { ...filter, query: prepareQuery(query) });
    expect(search("ㅎㄱㄷ").map(({ chaId }) => chaId)).toEqual(["k"]);
    expect(search("Zeta")).toEqual([]);
    expect(sortAndFilterCharacters(characters, { trash: true }).map(({ chaId }) => chaId)).toEqual(["trash"]);
});

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
});

it("persists the chosen sort and falls back for invalid values or unavailable storage", () => {
    expect(readCharacterSortMode()).toBe("default");
    expect(writeCharacterSortMode("favorite")).toBe("favorite");
    expect(readCharacterSortMode()).toBe("favorite");
    const key = localStorage.key(0)!;
    expect(localStorage.getItem(key)).toBe("favorite");
    localStorage.setItem(key, "obsolete");
    expect(readCharacterSortMode()).toBe("default");
    expect(writeCharacterSortMode("obsolete" as CharacterSortMode)).toBe("default");

    const unavailable = () => {
        throw new Error("storage unavailable");
    };
    vi.stubGlobal("localStorage", { getItem: unavailable, setItem: unavailable });
    expect(readCharacterSortMode()).toBe("default");
    expect(writeCharacterSortMode("name")).toBe("default");
});
