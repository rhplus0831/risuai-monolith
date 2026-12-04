import { expect, it } from "vitest";
import { folderEnableAction, pluginCatalog } from "./pluginCatalog";

function row(name: string, enabled?: boolean) {
    return {
        identity: Symbol(name),
        plugin: { name, script: "", arguments: {}, realArg: {}, customLink: [], argMeta: {}, enabled },
    };
}

it("groups duplicate plugin names together without losing row identity or stored row order", () => {
    const first = row("shared", true);
    const second = row("shared", false);
    const root = row("root");
    const result = pluginCatalog(
        [second, root, first],
        [
            { id: "z", name: "Zebra", data: ["shared", "gone"] },
            { id: "a", name: "apple", data: ["shared"] },
        ],
    );

    expect(result.root.map(({ identity }) => identity)).toEqual([root.identity]);
    expect(result.folders.map(({ folder, items }) => [folder.id, items.map(({ identity }) => identity)])).toEqual([
        ["a", []],
        ["z", [second.identity, first.identity]],
    ]);
    expect(folderEnableAction(result.folders[1].items)).toEqual({ enabledCount: 1, totalCount: 2, enable: true });
    expect(folderEnableAction([first])).toEqual({ enabledCount: 1, totalCount: 1, enable: false });
    expect(folderEnableAction([root])).toEqual({ enabledCount: 0, totalCount: 1, enable: true });
    expect(folderEnableAction([])).toEqual({ enabledCount: 0, totalCount: 0, enable: false });
});
