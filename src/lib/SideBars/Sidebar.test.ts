import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the rail, its avatars, the character index, and persisted stores real; the editor panels
// and unrelated services are outside these rendering and drag/drop cases.
const editor = vi.hoisted(() => ({ imports: 0, mount: vi.fn() }));
vi.mock("./CharConfig.svelte", () => {
    editor.imports++;
    return { default: editor.mount };
});
vi.mock("./SideChatList.svelte", () => ({ default: () => {} }));
vi.mock("./OpenChatPanel.svelte", () => ({ default: () => {} }));
vi.mock("./DevTool.svelte", () => ({ default: () => {} }));
vi.mock("src/ts/characters", () => ({
    addCharacter: vi.fn(),
    changeChar: vi.fn(),
    createBlankChar: vi.fn(),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        checkCharOrder: (await import("src/ts/storage/characterOrder")).checkCharOrder,
    }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
// The rail looks its characters up through one index per catalog build; the spy counts those builds.
vi.mock("src/ts/util", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/util")>();
    return { ...actual, getCharacterIndexObject: vi.fn(actual.getCharacterIndexObject) };
});
vi.mock("src/ts/process/modules", () => ({ moduleUpdate: vi.fn() }));
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/process/chatStatus.svelte", async () => {
    const { writable } = await import("svelte/store");
    return {
        chatStatusKey: vi.fn(),
        generatingBadgeKeys: () => new Set<string>(),
        isChatBusy: () => false,
        memoryHealthStates: () => new Map<string, string>(),
        recoveryChatKeys: writable(new Set<string>()),
        unseenChatKeys: writable(new Set<string>()),
    };
});

import { language } from "src/lang";
import { alertSelect } from "src/ts/alert";
import { getCharImage } from "src/ts/characters";
import { characterList } from "src/ts/storage/characterStore.svelte";
import type { Database } from "src/ts/storage/database.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { additionalHamburgerMenu, botMakerMode } from "src/ts/stores.svelte";
import { getCharacterIndexObject } from "src/ts/util";
import Sidebar from "./Sidebar.svelte";

const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    additionalHamburgerMenu.length = 0;
    botMakerMode.set(false);
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.mocked(getCharImage).mockReset();
    vi.useRealTimers();
});

function renderRail(order: Database["characterOrder"], rootId = "root") {
    installFlatDatabaseWithChats({
        characters: [
            { chaId: rootId, name: "Root", type: "character", chats: [] },
            { chaId: "member", name: "Member", type: "character", chats: [] },
            { chaId: "group-root", name: "Group at root", type: "group", chats: [] },
            { chaId: "group-member", name: "Group in folder", type: "group", chats: [] },
            { chaId: "trash-root", name: "Trashed root", type: "character", trashTime: 1, chats: [] },
            { chaId: "trash-member", name: "Trashed member", type: "character", trashTime: 1, chats: [] },
        ],
        characterOrder: order,
        menuSideBar: false,
        showFolderName: true,
    });
    selectCharacter(null);
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(Sidebar, { target }));
    flushSync();
    return target;
}

const folder = (data: string[]) => ({ id: "f", name: "Folder", color: "", data });
const avatars = (target: HTMLElement) =>
    [...target.querySelectorAll<HTMLElement>("[data-char-id]")].map((node) => node.dataset.charId);
const row = (target: HTMLElement, id: string) =>
    target.querySelector(`[data-char-id="${id}"]`)!.closest<HTMLElement>('[role="listitem"][draggable="true"]')!;

function openFolder(target: HTMLElement) {
    const label = [...target.querySelectorAll<HTMLElement>("span")].find((node) => node.textContent === "Folder")!;
    label.click();
    flushSync();
}

/** Drags `source` onto `destination`; `beforeDrop` runs between the drag's start and its drop. */
function drag(source: HTMLElement, destination: HTMLElement, beforeDrop = () => {}) {
    const dataTransfer = new DataTransfer();
    // The native drag preview has no happy-dom implementation; payloads and events stay real.
    dataTransfer.setDragImage = () => {};
    const dispatch = (target: HTMLElement, type: string) => {
        const event = new DragEvent(type, { bubbles: true, cancelable: true });
        // happy-dom does not install dataTransfer from DragEventInit.
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        target.dispatchEvent(event);
    };
    dispatch(source, "dragstart");
    beforeDrop();
    dispatch(destination, "dragover");
    dispatch(destination, "drop");
    dispatch(source, "dragend");
    flushSync();
}

it("defers the character editor module until its tab opens", async () => {
    renderRail(["root"]);
    selectCharacter("root");
    flushSync();
    await vi.dynamicImportSettled();
    expect(editor.imports).toBe(0);

    botMakerMode.set(true);
    flushSync();
    await vi.dynamicImportSettled();
    flushSync();
    expect(editor.imports).toBe(1);
    expect(editor.mount).toHaveBeenCalledOnce();
});

describe("Sidebar character rail", () => {
    it("exposes hamburger plugin actions in the menu sidebar until unregistered", () => {
        const target = renderRail(["root"]);
        settings.ui.menuSideBar = true;
        flushSync();
        const callback = vi.fn();
        additionalHamburgerMenu.push({ id: "notes", name: "Show notes", icon: "", iconType: "none", callback });
        flushSync();
        const button = () =>
            [...target.querySelectorAll<HTMLButtonElement>(".rs-sidebar button")].find(
                (node) => node.textContent?.trim() === "Show notes",
            );
        expect(button()).toBeDefined();
        button()!.click();
        expect(callback).toHaveBeenCalledTimes(1);
        additionalHamburgerMenu.pop();
        flushSync();
        expect(button()).toBeUndefined();
    });

    it("hides groups and trashed characters at the root and inside an open folder", () => {
        const target = renderRail([
            "trash-root",
            "group-root",
            "root",
            folder(["trash-member", "group-member", "member"]),
        ]);
        expect(avatars(target)).toEqual(["root"]);
        openFolder(target);
        expect(avatars(target)).toEqual(["root", "member"]);
    });

    it("skips unknown and prototype-named ids at the root and in an open folder without throwing", () => {
        const target = renderRail([
            "unknown-root",
            "toString",
            "root",
            folder(["unknown-member", "toString", "member"]),
        ]);
        expect(avatars(target)).toEqual(["root"]);
        openFolder(target);
        expect(avatars(target)).toEqual(["root", "member"]);
    });

    it("moves the visible member to a root slot and back using raw positions, leaving hidden ids in place", () => {
        const target = renderRail(["hidden-root", "root", folder(["hidden-member", "member"])]);
        openFolder(target);
        expect(avatars(target)).toEqual(["root", "member"]);

        // The insertion slot after Root follows a hidden persisted root entry.
        const rootSlot = row(target, "root").nextElementSibling as HTMLElement;
        expect(rootSlot.getAttribute("role")).toBe("listitem");
        drag(row(target, "member"), rootSlot);
        expect(settings.characterOrder).toEqual(["hidden-root", "root", "member", folder(["hidden-member"])]);
        expect(avatars(target)).toEqual(["root", "member"]);

        // Now both the dragged root avatar and its folder target have hidden entries before them.
        const folderRow = [...target.querySelectorAll<HTMLElement>('[role="listitem"][draggable="true"]')].find(
            (node) => node.textContent?.trim() === "Folder",
        )!;
        drag(row(target, "member"), folderRow);
        expect(settings.characterOrder).toEqual(["hidden-root", "root", folder(["hidden-member", "member"])]);
        expect(avatars(target)).toEqual(["root", "member"]);
    });

    it.each<
        [
            string,
            {
                order: Database["characterOrder"];
                dragged: string;
                /** The slot above the first root row, the slot above the folder's members, or a character. */
                drop: "root slot" | "folder slot" | "root";
                changed: Database["characterOrder"];
            },
        ]
    >([
        [
            "its source folder is gone at a root slot",
            { order: ["root", folder(["member"])], dragged: "member", drop: "root slot", changed: ["member", "root"] },
        ],
        [
            "its source folder is gone over a character",
            { order: ["root", folder(["member"])], dragged: "member", drop: "root", changed: ["member", "root"] },
        ],
        [
            "its target folder is gone",
            { order: ["root", folder(["member"])], dragged: "root", drop: "folder slot", changed: ["root", "member"] },
        ],
        [
            "the dragged root position is past the order's end",
            { order: [folder(["member"]), "root"], dragged: "root", drop: "root slot", changed: ["root"] },
        ],
        [
            "the dragged folder position is past the folder's end",
            {
                order: ["root", folder(["hidden-member", "member"])],
                dragged: "member",
                drop: "root slot",
                changed: ["root", folder(["hidden-member"])],
            },
        ],
    ])("drops nothing when the order changed during the drag and %s", (_, { order, dragged, drop, changed }) => {
        const target = renderRail(order);
        openFolder(target);
        const slotAbove = (id: string) => row(target, id).previousElementSibling as HTMLElement;
        const firstRow = target.querySelector<HTMLElement>('[role="listitem"][draggable="true"]')!;
        const destination =
            drop === "root"
                ? row(target, "root")
                : drop === "folder slot"
                  ? slotAbove("member")
                  : (firstRow.previousElementSibling as HTMLElement);
        expect(destination.getAttribute("role")).toBe("listitem");
        // A throwing drop handler reaches the window or, caught, the console.
        const errors = vi.fn((event: ErrorEvent) => event.preventDefault());
        window.addEventListener("error", errors);
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            // Another tab's write, arriving before the rail renders it: the drop still finds its old target.
            drag(row(target, dragged), destination, () => (settings.characterOrder = structuredClone(changed)));
        } finally {
            window.removeEventListener("error", errors);
        }
        expect(errors).not.toHaveBeenCalled();
        expect(logged).not.toHaveBeenCalled();
        expect(settings.characterOrder).toEqual(changed);
    });

    it("edits folder name, color, and icon in the folder settings dialog without mutating on cancel", async () => {
        const target = renderRail(["root", { ...folder(["member"]), color: "green" }]);
        const openDialog = () => {
            const label = [...target.querySelectorAll("span")].find((node) => node.textContent === "Folder")!;
            label.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            flushSync();
            return document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!;
        };

        const dialog = openDialog();
        expect(dialog).not.toBeNull();
        expect(alertSelect).not.toHaveBeenCalled();

        dialog.querySelector<HTMLButtonElement>('button[aria-label="blue"]')!.click();
        dialog.querySelector<HTMLButtonElement>('button[aria-label="star"]')!.click();
        const cancelBtn = [...dialog.querySelectorAll("button")].find(
            (btn) => btn.textContent?.trim() === language.cancel,
        )!;
        cancelBtn.click();
        flushSync();
        expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
        expect(settings.characterOrder).toEqual(["root", { ...folder(["member"]), color: "green" }]);

        const dialog2 = openDialog();
        const input = dialog2.querySelector<HTMLInputElement>("input")!;
        input.value = "  Starred  ";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        dialog2.querySelector<HTMLButtonElement>('button[aria-label="blue"]')!.click();
        dialog2.querySelector<HTMLButtonElement>('button[aria-label="star"]')!.click();
        const applyBtn = [...dialog2.querySelectorAll("button")].find(
            (btn) => btn.textContent?.trim() === language.apply,
        )!;
        applyBtn.click();
        flushSync();
        await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull());
        expect(settings.characterOrder).toEqual([
            "root",
            { ...folder(["member"]), name: "Starred", color: "blue", icon: "star" },
        ]);
    });

    it("scrolls to the selected character by an id with backslashes and brackets, but not once unmounted", async () => {
        vi.useFakeTimers();
        const id = String.raw`a\b[c]\]`;
        const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
        renderRail([id], id);
        selectCharacter(id);
        flushSync();
        window.dispatchEvent(new Event("scrollToActiveCharacter"));
        vi.advanceTimersByTime(100);
        expect(scroll.mock.contexts.map((element) => (element as HTMLElement).dataset.charId)).toEqual([id]);

        // The rail mounted next shows the same avatar, which a timer left by the first rail would find.
        scroll.mockClear();
        window.dispatchEvent(new Event("scrollToActiveCharacter"));
        await unmount(mounted.pop()!);
        expect(avatars(renderRail([id], id))).toEqual([id]);
        vi.advanceTimersByTime(1000);
        expect(scroll).not.toHaveBeenCalled();
    });

    it("shows a rounding, name, or image change without rebuilding its catalog, and folder edits at once", async () => {
        // Without an observer an icon loads its image at once.
        vi.stubGlobal("IntersectionObserver", undefined);
        vi.mocked(getCharImage).mockImplementation(async (path) => `/image/${path}`);
        const target = renderRail(["root", folder(["member"])]);
        openFolder(target);
        const avatar = (id: string) => target.querySelector<HTMLElement>(`[data-char-id="${id}"]`)!;
        const rounded = () => ["root", "member"].map((id) => !!avatar(id).querySelector(".rounded-full"));
        const shownName = (id: string) =>
            (avatar(id) as HTMLElement & { _tippy: { props: { content: string } } })._tippy.props.content;
        const builds = vi.mocked(getCharacterIndexObject);
        expect(builds).toHaveBeenCalled();
        builds.mockClear();

        expect(rounded()).toEqual([false, false]);
        settings.ui.roundIcons = true;
        flushSync();
        expect(rounded()).toEqual([true, true]);

        const [root, member] = characterList();
        root.name = "Renamed root";
        member.name = "Renamed member";
        member.image = "new.png";
        flushSync();
        expect(["root", "member"].map(shownName)).toEqual(["Renamed root", "Renamed member"]);
        await vi.waitFor(() => expect(avatar("member").querySelector("img")?.src).toMatch(/\/image\/new\.png$/));
        expect(builds).not.toHaveBeenCalled();

        const stored = settings.characterOrder[1] as ReturnType<typeof folder>;
        stored.name = "Renamed folder";
        stored.color = "red";
        flushSync();
        const folderIcon = [...target.querySelectorAll(".sidebar-avatar")].find(
            (node) => node.textContent === "Renamed folder",
        );
        expect(folderIcon?.className).toContain("bg-red");
    });
});
