import { expect, it } from "vitest";
import { choiceForAnswer } from "./Pages/Module/moduleCatalog";
import { presetFolderCatalog } from "./presetFolders";

it("orders folders by name, keeps the first membership, and preserves prompt shortcut positions", () => {
    const presets = [
        { id: "root", name: "Root" },
        { id: "archive", archived: true },
        { id: "two", name: "Zebra" },
        { id: "three", name: "Apple" },
    ];
    const folders = [
        { id: "z", name: "Zebra|Pack", data: ["three", "two", "archive", "missing"] },
        { id: "a", name: "apple", data: ["two"] },
        { id: "blank", name: " ", data: [] },
    ];
    const labels = { unnamed: "Unnamed", noFolder: "No folder" };
    const active = presetFolderCatalog(presets, folders, false, labels);
    const positions = (items: typeof active.root) =>
        items.map(({ id, index, visibleIndex }) => [id, index, visibleIndex]);

    expect(active.count).toBe(3);
    expect(active.folders.map(({ name, items }) => [name, positions(items)])).toEqual([
        ["Unnamed", []],
        ["apple", []],
        [
            "Zebra|Pack",
            [
                ["two", 2, 1],
                ["three", 3, 2],
            ],
        ],
    ]);
    expect(positions(active.root)).toEqual([["root", 0, 0]]);
    expect(active.choices).toEqual([
        { id: "blank", label: "Unnamed" },
        { id: "a", label: "apple" },
        { id: "z", label: "Zebra｜Pack" },
        { id: null, label: "No folder" },
    ]);
    expect(choiceForAnswer(active.choices, "2")?.id).toBe("z");
    expect(choiceForAnswer(active.choices, "")).toBeNull();

    const archived = presetFolderCatalog(presets, folders, true, labels);
    expect(positions(archived.root)).toEqual([["archive", 1, 0]]);
    expect(archived.folders).toEqual([]);
    expect(archived.choices).toEqual([{ id: null, label: "No folder" }]);
});
