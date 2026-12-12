// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { language } from "src/lang";

vi.mock("src/ts/characters", async () => {
    const { createCharacterCatalogMock } = await import("src/ts/tests/characterCatalogMock");
    const { settings } = await import("src/ts/storage/settingsViews.svelte");
    return createCharacterCatalogMock({
        toggleCharacterFavorite: vi.fn((id: string) => {
            const ids = settings.ui.characterFavorites ?? [];
            const next = !ids.includes(id);
            settings.ui.characterFavorites = next ? [...ids, id] : ids.filter((favorite) => favorite !== id);
            return next;
        }),
    });
});
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({
        popupStore: { children: null, mouseX: 0, mouseY: 0, openId: 0 },
    }),
);

import { changeChar, duplicateCharacter, getCharImage, removeChar, restoreChar } from "src/ts/characters";
import { openPinnedChat } from "src/ts/globalApi.svelte";
import { resetChatStatusForTests, unseenChatKeys } from "src/ts/process/chatStatus.svelte";
import { updateCharacter } from "src/ts/storage/characterStore.svelte";
import { assembleChats, findChat } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import * as catalog from "./characterCatalog";
import GridCatalog from "./GridCatalog.svelte";

const originalObserver = globalThis.IntersectionObserver;
let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    resetChatStatusForTests();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    target?.remove();
    globalThis.IntersectionObserver = originalObserver;
});

function render(endGrid?: () => void) {
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(GridCatalog, { target, props: { endGrid } });
    flushSync();
}

function switchTo(label: string) {
    [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!.click();
    flushSync();
}

it("hides groups in the mobile list, grid and list and keeps restore and permanent delete in trash", () => {
    installFlatDatabase({
        characters: [
            { chaId: "solo", type: "character", name: "Solo actor" },
            { chaId: "group", type: "group", name: "Hidden cast" },
            { chaId: "trash", type: "group", name: "Trashed cast", trashTime: 1 },
            { chaId: "actor", type: "character", name: "Trashed actor", trashTime: 2 },
        ],
    });
    render();
    const headings = () => [...target.querySelectorAll("h4")].map((heading) => heading.textContent);
    expect(target.textContent).toContain("Solo actor");
    expect(target.textContent).not.toContain("Hidden cast");
    expect(target.textContent).not.toContain("Trashed cast");
    expect(target.textContent).not.toContain("Trashed actor");

    switchTo(language.grid);
    const icons = target.querySelectorAll<HTMLButtonElement>("button.ico");
    expect(icons).toHaveLength(1);
    icons[0].click();
    expect(changeChar).toHaveBeenLastCalledWith("solo");

    switchTo(language.list);
    expect(headings()).toEqual(["Solo actor"]);
    switchTo(language.trash);
    expect(headings()).toEqual(["Trashed cast", "Trashed actor"]);
    for (const action of target.querySelector("h4")!.parentElement!.querySelectorAll("button")) action.click();
    expect(restoreChar).toHaveBeenCalledWith("trash");
    expect(removeChar).toHaveBeenCalledWith("trash", "Trashed cast", "permanent");
});

it("requests the 256 thumbnail class for a catalog grid icon", () => {
    const character = { chaId: "alice", type: "character", name: "Alice", image: "assets/alice.png" };
    installFlatDatabase({ characters: [character] });
    globalThis.IntersectionObserver = undefined as unknown as typeof IntersectionObserver;
    render();

    vi.mocked(getCharImage).mockClear();
    switchTo(language.grid);

    expect(getCharImage).toHaveBeenCalledWith(character.image, "css", 256);
});

function searchFor(value: string) {
    const input = target.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

it("shares the simple rows with the count and tracks only catalog fields", () => {
    installFlatDatabase({
        characters: [
            { chaId: "a", type: "character", name: "Alice", desc: "Before" },
            { chaId: "b", type: "character", name: "Bob" },
        ],
    });
    const project = vi.spyOn(catalog, "sortAndFilterCharacters");
    render();
    const initial = project.mock.calls.length;
    project.mockClear();
    searchFor("Alice");
    const search = project.mock.calls.length;
    expect(target.querySelectorAll('[role="group"]')).toHaveLength(1);
    project.mockClear();
    updateCharacter("a", { desc: "After" });
    flushSync();
    expect({ initial, search, unrelated: project.mock.calls.length }).toEqual({ initial: 1, search: 1, unrelated: 0 });
    updateCharacter("a", { name: "Carol" });
    flushSync();
    expect(target.querySelectorAll('[role="group"]')).toHaveLength(0);
});

it.each(["trash", "recent"])("counts matching active characters in %s without sorting them", (tab) => {
    installFlatDatabase({
        characters: [
            { chaId: "a", type: "character", name: "Alice" },
            { chaId: "b", type: "character", name: "Bob" },
            { chaId: "c", type: "group", name: "Alice Group" },
            { chaId: "t", type: "character", name: "Alice Trash", trashTime: 1 },
        ],
    });
    render();
    switchTo(tab === "trash" ? language.trash : language.recentChats.tab);
    const project = vi.spyOn(catalog, "sortAndFilterCharacters");
    const text = () => target.textContent?.replace(/\s+/g, " ");
    expect(text()).toContain(`2 ${language.character}`);
    searchFor("Alice");
    expect(text()).toContain(`1 ${language.character}`);
    expect(project).not.toHaveBeenCalled();
});

it("sorts and filters the simple view and dispatches actions from the character menus", () => {
    installFlatDatabase({
        characters: [
            { chaId: "z", name: "Zoe", type: "character" },
            { chaId: "a", name: "Alice", type: "character" },
        ],
        characterOrder: ["z", "a"],
        characterFavorites: [],
    });
    render();

    const copy = language.characterCatalog;
    const button = (selector: string) => target.querySelector<HTMLButtonElement>(selector)!;
    const rows = () =>
        [...target.querySelectorAll("[data-character-menu-trigger]")].map((entry) => entry.getAttribute("aria-label"));
    const menu = () => target.querySelector('[role="menu"]');
    const action = (label: string) =>
        [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
            (entry) => entry.textContent?.trim() === label,
        )!;
    expect(rows()).toEqual([`${copy.menu}: Zoe`, `${copy.menu}: Alice`]);
    const sort = target.querySelector<HTMLSelectElement>("[data-character-sort]")!;
    expect([...sort.options].map(({ value }) => value)).toEqual(["default", "name", "recent", "favorite"]);
    sort.value = "name";
    sort.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(rows()).toEqual([`${copy.menu}: Alice`, `${copy.menu}: Zoe`]);

    const star = () => button(`[aria-label="${copy.addFavorite}: Zoe"], [aria-label="${copy.removeFavorite}: Zoe"]`);
    star().click();
    flushSync();
    expect(star().getAttribute("aria-pressed")).toBe("true");
    button("[data-character-favorites-filter]").click();
    flushSync();
    expect(rows()).toEqual([`${copy.menu}: Zoe`]);

    const opener = button("[data-character-menu-trigger]");
    opener.click();
    flushSync();
    expect(menu()?.getAttribute("aria-label")).toBe(`${copy.menu}: Zoe`);
    expect(document.activeElement).toBe(action(copy.removeFavorite));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    flushSync();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(opener);

    switchTo(language.grid);
    const rightClick = () => {
        const row = target.querySelector<HTMLElement>('[role="group"][aria-label="Zoe"]')!;
        const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        row.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        flushSync();
    };
    rightClick();
    document.body.click();
    flushSync();
    expect(menu()).toBeNull();

    rightClick();
    action(copy.duplicate).click();
    flushSync();
    expect(duplicateCharacter).toHaveBeenCalledExactlyOnceWith("z");
    expect(menu()).toBeNull();

    rightClick();
    action(copy.delete).click();
    flushSync();
    expect(removeChar).toHaveBeenCalledExactlyOnceWith("z", "Zoe");
    rightClick();
    action(copy.removeFavorite).click();
    flushSync();
    expect(settings.ui.characterFavorites).toEqual([]);
    expect(rows()).toEqual([]);
    expect(changeChar).not.toHaveBeenCalled();
});

it("searches recent summary previews in the Recent Chats tab and closes GridCatalog after opening one", async ({
    onTestFinished,
}) => {
    const projections = vi.spyOn(await import("../UI/recentChatsProjection"), "collectRecentChats");
    const matches = vi.spyOn(await import("src/ts/util/koreanSearch"), "matchesAny");
    onTestFinished(() => {
        projections.mockRestore();
        matches.mockRestore();
    });
    const characters = [
        { chaId: "a", name: "Alice", type: "character" },
        { chaId: "b", name: "Bob", type: "character" },
    ];
    installFlatDatabase({ characters });
    assembleChats(
        characters,
        [
            {
                characterId: "a",
                id: "older",
                name: "Older",
                lastMessageAt: 100,
                lastMessagePreview: "First line",
                fmIndex: -1,
                revision: "r1",
            },
            {
                characterId: "b",
                id: "newer",
                name: "Newer",
                lastMessageAt: 200,
                lastMessagePreview: "Second line",
                fmIndex: -1,
                revision: "r2",
            },
        ],
        characters.map(({ chaId }, i) => ({
            characterId: chaId,
            ids: [i === 0 ? "older" : "newer"],
            revision: "order",
        })),
    );
    expect(findChat({ chaId: "a", chatId: "older" })).toBeUndefined();
    const endGrid = vi.fn();
    render(endGrid);

    const tab = target.querySelector<HTMLButtonElement>('[data-catalog-tab="recent-chats"]')!;
    const rows = () => [...target.querySelectorAll<HTMLButtonElement>("[data-recent-chat]")];
    expect(rows()).toEqual([]);
    tab.click();
    flushSync();
    expect(tab.getAttribute("aria-pressed")).toBe("true");
    expect(rows().map((row) => row.dataset.recentChat)).toEqual(["newer", "older"]);
    expect(findChat({ chaId: "b", chatId: "newer" })).toBeUndefined();

    const input = target.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    projections.mockClear();
    matches.mockClear();
    input.value = "First line";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(rows().map((row) => row.dataset.recentChat)).toEqual(["older"]);
    expect({
        projections: projections.mock.calls.length,
        chatMatches: matches.mock.calls.filter(([fields]) => fields.length === 3).length,
    }).toEqual({ projections: 0, chatMatches: 2 });
    rows()[0].click();
    await tick();
    expect(openPinnedChat).toHaveBeenCalledExactlyOnceWith({ chaId: "a", chatId: "older" });
    expect(endGrid).toHaveBeenCalledOnce();
});

it("renders reactive status badges on rows in the Recent Chats tab", () => {
    const characters = [
        { chaId: "a", name: "Alice", type: "character" },
        { chaId: "b", name: "Bob", type: "character" },
    ];
    installFlatDatabase({ characters });
    assembleChats(
        characters,
        [
            { characterId: "a", id: "older", name: "Older", lastMessageAt: 100, fmIndex: -1, revision: "r1" },
            { characterId: "b", id: "newer", name: "Newer", lastMessageAt: 200, fmIndex: -1, revision: "r2" },
        ],
        characters.map(({ chaId }, i) => ({
            characterId: chaId,
            ids: [i === 0 ? "older" : "newer"],
            revision: "order",
        })),
    );
    unseenChatKeys.set(new Set(["b\u0000newer"]));
    render();
    target.querySelector<HTMLButtonElement>('[data-catalog-tab="recent-chats"]')!.click();
    flushSync();

    const badge = (chatId: string) =>
        target.querySelector<HTMLElement>(`[data-recent-chat="${chatId}"] [data-risu-chat-status]`);
    expect(badge("newer")?.dataset.risuChatStatus).toBe("unseen");
    expect(badge("older")).toBeNull();

    unseenChatKeys.set(new Set());
    flushSync();
    expect(badge("newer")).toBeNull();
});

it("highlights image-less grid rows by selected id without scanning the catalog for each icon", async () => {
    const { selectCharacter } = await import("src/ts/storage/selection.svelte");
    const characters = ["Alice", "Carol", "Laura"].map((name) => ({ chaId: name, type: "character", name }));
    installFlatDatabase({ characters });
    selectCharacter("Laura");
    render();
    const lookup = vi.spyOn(await import("src/ts/storage/characterStore.svelte"), "selectedCharacter");
    try {
        switchTo(language.grid);
        const highlighted = () =>
            [...target.querySelectorAll("button.ico")]
                .filter((button) => button.getAttribute("style")?.includes("--risu-theme-selected"))
                .map((button) => button.closest('[role="group"]')?.getAttribute("aria-label"));
        expect(highlighted()).toEqual(["Laura"]);
        expect(lookup).not.toHaveBeenCalled();
        selectCharacter("Carol");
        flushSync();
        expect(highlighted()).toEqual(["Carol"]);
        selectCharacter(null);
        flushSync();
        expect(highlighted()).toEqual([]);
    } finally {
        lookup.mockRestore();
        selectCharacter(null);
    }
});
