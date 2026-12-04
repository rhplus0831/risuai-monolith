import { afterEach, beforeEach, expect, it, vi } from "vitest";

const key = "risu-module-folders-folded";
const deviceStorage = localStorage;
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
});

afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", storageDescriptor);
    vi.restoreAllMocks();
    localStorage.clear();
});

it("opens a folder by default without writing device storage", async () => {
    const { isFolderFolded } = await import("./itemFolderFold.svelte");

    expect(isFolderFolded("moduleFolders", "folder")).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
});

it("keeps fold and unfold changes in memory when the device refuses a storage write", async () => {
    const { isFolderFolded, setFolderFolded } = await import("./itemFolderFold.svelte");
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => deviceStorage.getItem(key),
            setItem: () => {
                throw new Error("Device storage unavailable");
            },
        },
    });

    setFolderFolded("moduleFolders", "folder", true, ["folder"]);
    expect(isFolderFolded("moduleFolders", "folder")).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();

    setFolderFolded("moduleFolders", "folder", false, ["folder"]);
    expect(isFolderFolded("moduleFolders", "folder")).toBe(false);
});

it.each([
    ["moduleFolders", key],
    ["presetFolders", "risu-preset-folders-folded"],
    ["modelPresetFolders", "risu-model-preset-folders-folded"],
    ["pluginFolders", "risu-plugin-folders-folded"],
] as const)("prunes deleted %s ids and stores fold changes separately", async (kind, storageKey) => {
    localStorage.setItem(storageKey, JSON.stringify(["deleted", "kept"]));
    const { isFolderFolded, setFolderFolded } = await import("./itemFolderFold.svelte");

    setFolderFolded(kind, "added", true, ["kept", "added"]);

    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(["kept", "added"]);
    expect(isFolderFolded(kind, "deleted")).toBe(false);
    expect(isFolderFolded(kind, "kept")).toBe(true);
    expect(isFolderFolded(kind, "added")).toBe(true);
    expect(isFolderFolded("personaFolders", "added")).toBe(false);
    setFolderFolded(kind, "added", false, ["kept", "added"]);
    expect(isFolderFolded(kind, "added")).toBe(false);
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual(["kept"]);
});
