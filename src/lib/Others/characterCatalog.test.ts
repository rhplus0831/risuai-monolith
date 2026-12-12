import { afterEach, expect, it, vi } from "vitest";
import type { AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { prepareQuery } from "src/ts/util/koreanSearch";
import {
    countCatalogCharacters,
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

it("reads only the catalog fields of matching records", () => {
    const unrelated = vi.fn(() => "unused");
    const records = characters.map((character) => ({
        ...character,
        get desc() {
            return unrelated();
        },
    }));
    const rows = sortAndFilterCharacters(records);
    expect(rows).toHaveLength(4);
    expect(unrelated).not.toHaveBeenCalled();
    expect(rows[0]).not.toHaveProperty("desc");
});

it("folds each name at most once and skips name work when other keys decide the order", () => {
    const fold = vi.spyOn(String.prototype, "toLocaleLowerCase");
    const compare = vi.spyOn(String.prototype, "localeCompare");
    const counts = (sortMode: CharacterSortMode) => {
        fold.mockClear();
        compare.mockClear();
        sortAndFilterCharacters(characters, { sortMode, order, favoriteIds, lastChattedAt: (_, time) => Number(time) });
        return [fold.mock.calls.length, compare.mock.calls.length];
    };
    try {
        const normal = counts("default");
        const recent = counts("recent");
        const [nameFolds] = counts("name");
        expect({ normal, recent, nameFolds }).toEqual({ normal: [0, 0], recent: [0, 0], nameFolds: 4 });
    } finally {
        fold.mockRestore();
        compare.mockRestore();
    }
});

it("breaks equal activity by name, then sidebar position, then creation order", () => {
    const ties = ["first", "z", "a", "last", "b"].map((chaId) => ({ chaId, name: chaId === "z" ? "Alpha" : "Beta" }));
    const rows = sortAndFilterCharacters(ties, { sortMode: "recent", order, lastChattedAt: () => 1 });
    expect(rows.map(({ chaId }) => chaId)).toEqual(["z", "b", "a", "first", "last"]);
});

it("intersects the favorite filter with a Korean initial-consonant query", () => {
    const filter = { favoritesOnly: true, favoriteIds: new Set(["k", "trash", "group"]) };
    const search = (query: string) => sortAndFilterCharacters(characters, { ...filter, query: prepareQuery(query) });
    expect(search("ㅎㄱㄷ").map(({ chaId }) => chaId)).toEqual(["k"]);
    expect(search("Zeta")).toEqual([]);
    expect(countCatalogCharacters(characters, { ...filter, query: prepareQuery("ㅎㄱㄷ") })).toBe(1);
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
