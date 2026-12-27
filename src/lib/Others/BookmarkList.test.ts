// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Renaming and removing a bookmark over the real chat store, saved to an in-memory server that another
// tab writes to as well.

const mocks = vi.hoisted(() => ({
    alertConfirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    alertInput: vi.fn<typeof import("src/ts/alert").alertInput>(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: mocks.alertConfirm,
        alertInput: mocks.alertInput,
    }),
);
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/characters", async () =>
    (await import("src/ts/tests/characterCatalogMock")).createCharacterCatalogMock(),
);
vi.mock("../ChatScreens/Chat.svelte", () => ({ default: vi.fn() }));

import { language } from "src/lang";
import { closeServerDialog } from "src/ts/gui/serverDialog";
import { shownServerDialog } from "src/ts/gui/tests/shownServerDialog";
import { mediaGate, waitForMedia } from "src/ts/parser/remoteMediaTrust.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { createChatSaveCycle } from "src/ts/storage/tests/chatStoreSave";
import { expectNoChatWork } from "src/ts/storage/tests/expectNoChatWork";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import BookmarkList from "./BookmarkList.svelte";

const ref = { chaId: "c", chatId: "k" };
const names = { m0: "Dock", m1: "Gate" };
let server: StoreBackedServer;
let target: HTMLElement;
let list: ReturnType<typeof mount>;

const stored = () => server.chat("c", "k")!;
/** Opens the first bookmark's (`m0`) overflow menu and returns the requested menu button. */
const menuButton = (icon: string) => {
    target.querySelector<HTMLButtonElement>("button:has(.lucide-ellipsis-vertical)")!.click();
    flushSync();
    return target.querySelector<HTMLButtonElement>(`button:has(.lucide-${icon})`)!;
};

/** Another tab names `m1` again after this tab last read the chat. */
const renameInAnotherTab = () =>
    server.chatBatch([
        {
            characterId: "c",
            chatId: "k",
            baseRevision: stored().revision,
            ops: [{ op: "meta", merge: { bookmarkNames: { m1: "Harbor" } } }],
        },
    ]);

/** Saves this tab's queued work to the server, whose chat may have changed meanwhile. */
const save = () => {
    const { take, applyAndAck } = createChatSaveCycle(chatStore, server.store);
    applyAndAck(take());
};

/** Presses Rename on `m0` and leaves the name dialog open; the returned function answers it. */
function askName() {
    let answer!: (name: string) => void;
    mocks.alertInput.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    menuButton("pencil").click();
    expect(mocks.alertInput).toHaveBeenCalledOnce();
    return async (name: string) => {
        answer(name);
        for (let i = 0; i < 6; i++) await tick();
    };
}

/** Presses Remove on `m0` and leaves the question about "Dock" open; the returned function answers it. */
function askRemoval() {
    let answer!: (confirmed: boolean) => void;
    mocks.alertConfirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    menuButton("trash").click();
    expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Dock"));
    return async (confirmed: boolean) => {
        answer(confirmed);
        for (let i = 0; i < 6; i++) await tick();
    };
}

beforeAll(() => StoreBackedServer.preload());

beforeEach(async () => {
    mocks.alertConfirm.mockReset();
    mocks.alertInput.mockReset();
    server = await StoreBackedServer.create();
    server.set("characters", "c", { chaId: "c", name: "C" });
    server.chatBatch([
        {
            characterId: "c",
            chatId: "k",
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: {
                        id: "k",
                        name: "K",
                        note: "",
                        localLore: [],
                        message: [
                            { role: "user", data: "first", chatId: "m0" },
                            { role: "char", data: "second", chatId: "m1" },
                        ],
                        bookmarks: ["m0", "m1"],
                        bookmarkNames: names,
                    },
                },
            ],
        },
        // The server refuses to trash a character's last active chat.
        {
            characterId: "c",
            chatId: "other",
            baseRevision: null,
            ops: [{ op: "create", chat: { id: "other", name: "Other", note: "", localLore: [], message: [] } }],
        },
    ]);
    installFlatDatabase({ characters: [{ chaId: "c", type: "character", name: "C" }] });
    const read = server.store.readKinds([], { chats: true });
    chatStore.seedChats(read.chats!, read.chatOrders!);
    chatStore.assembleChats(characterList(), read.chats!, read.chatOrders!);
    selectCharacter("c");
    chatStore.selectChat("c", "k");
    target = document.createElement("div");
    document.body.append(target);
    list = mount(BookmarkList, { target });
    flushSync();
    expect(target.textContent).toContain("Dock");
});

afterEach(async () => {
    await unmount(list);
    document.body.replaceChildren();
    chatStore.forgetCharacter("c");
    server.close();
});

it.each([
    { action: "renaming", bookmarks: ["m0", "m1"], expected: { m0: "Pier", m1: "Harbor" } },
    { action: "removing", bookmarks: ["m1"], expected: { m1: "Harbor" } },
])("keeps another tab's new name of one bookmark when $action a different one", async (row) => {
    renameInAnotherTab();
    if (row.action === "renaming") await askName()("Pier");
    else await askRemoval()(true);
    save();
    expect(stored().data.bookmarks).toEqual(row.bookmarks);
    expect(stored().data.bookmarkNames).toEqual(row.expected);
});

it("keeps a named bookmark until its removal is confirmed", async () => {
    const answer = askRemoval();
    expect(chatStore.findChat(ref)).toMatchObject({ bookmarks: ["m0", "m1"], bookmarkNames: names });
    await answer(false);
    expectNoChatWork(chatStore);
    expect(chatStore.findChat(ref)).toMatchObject({ bookmarks: ["m0", "m1"], bookmarkNames: names });
});

it.each([
    { change: "added", bookmarks: ["m0", "m1", "m2"], names: { m2: "Tower" }, removed: [], left: ["m1", "m2"] },
    { change: "removed", bookmarks: ["m0"], names: {}, removed: ["m1"], left: [] },
])("keeps the bookmark another tab $change when removing a different one", async (row) => {
    // A page that still runs older code sends its whole list.
    server.chatBatch([
        {
            characterId: "c",
            chatId: "k",
            baseRevision: stored().revision,
            ops: [
                { op: "append", messages: [{ role: "user", data: "third", chatId: "m2" }], anchor: { end: true } },
                {
                    op: "meta",
                    set: { bookmarks: row.bookmarks },
                    merge: { bookmarkNames: row.names },
                    mergeUnset: { bookmarkNames: row.removed },
                },
            ],
        },
    ]);
    await askRemoval()(true);
    save();
    expect(stored().data.bookmarks).toEqual(row.left);
    expect(Object.keys(stored().data.bookmarkNames!)).toEqual(row.left);
});

it("asks about the servers of an opened bookmark inside the dialog, which covers the chat", () => {
    const question = () => target.querySelector(`[aria-label="${language.remoteMedia.askInChat}"]`);
    expect(question()).toBeNull();
    const release = waitForMedia(mediaGate("c"), new Map([["a.example", "https://a.example/a.png"]]));
    flushSync();
    question()!.querySelector("button")!.click();
    expect(shownServerDialog()?.textContent).toContain("a.example");
    closeServerDialog();
    release();
});

it("removes a bookmark without a name at once", () => {
    chatStore.mergeChatMeta(ref, "bookmarkNames", {}, ["m0"]);
    menuButton("trash").click();
    expect(mocks.alertConfirm).not.toHaveBeenCalled();
    save();
    expect(stored().data.bookmarks).toEqual(["m1"]);
    expect(stored().data.bookmarkNames).toEqual({ m1: "Gate" });
});

it("sorts indexed bookmarks in message order by default, keeps detached rows last without #-1, and toggles order", () => {
    // Re-add bookmarks out of order and remove m1's name so its excerpt is shown.
    chatStore.patchChatList(ref, "bookmarks", [], ["m0", "m1"]);
    chatStore.patchChatList(ref, "bookmarks", ["m1", "detached-a", "m0", "detached-b"], []);
    chatStore.mergeChatMeta(ref, "bookmarkNames", {}, ["m0", "m1"]);
    vi.spyOn(chatStore, "heldMessageById").mockImplementation((_ref, id) => {
        if (id === "m0") return { role: "user", data: "<p>zero   text</p>", chatId: "m0" };
        if (id === "m1") return { role: "char", data: "<b>one</b> text", chatId: "m1" };
        return { role: "char", data: `preview ${id}`, chatId: id };
    });
    vi.spyOn(chatStore, "messagePositionOf").mockImplementation((_ref, id) => {
        if (id === "m0") return 0;
        if (id === "m1") return 1;
        return -1;
    });
    flushSync();

    const rowTexts = () =>
        [...target.querySelectorAll('[role="button"] .line-clamp-2')].map((el) => el.textContent?.trim());

    expect(rowTexts()).toEqual(["#0zero text", "#1one text", "preview detached-a", "preview detached-b"]);
    expect(target.textContent).not.toContain("#-1");

    target.querySelector<HTMLButtonElement>(`button[title="${language.sortByAddedOrder}"]`)!.click();
    flushSync();
    expect(rowTexts()).toEqual(["#1one text", "preview detached-a", "#0zero text", "preview detached-b"]);
});

it("closes an open overflow menu on Escape before closing the bookmark modal", () => {
    target.querySelector<HTMLButtonElement>("button:has(.lucide-ellipsis-vertical)")!.click();
    flushSync();
    expect(target.querySelector("button:has(.lucide-pencil)")).not.toBeNull();

    const first = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(first);
    flushSync();
    expect(first.defaultPrevented).toBe(true);
    expect(target.querySelector("button:has(.lucide-pencil)")).toBeNull();
});

it.each([
    { given: "the name is given", ask: askName, reply: "Pier" },
    { given: "the removal is confirmed", ask: askRemoval, reply: true },
])("writes nothing when $given after the chat went to the trash", async ({ ask, reply }) => {
    const answer = ask() as (reply: string | boolean) => Promise<void>;
    const trashed = server.store.changeChatTrash(
        "trash",
        { characterId: "c", chatId: "k", revision: stored().revision },
        server.store.epoch(),
        server.chatHeld,
    );
    if ("error" in trashed) throw new Error(trashed.error);
    chatStore.installChatTrashState(ref, trashed.revision, trashed.trashedAt);
    await answer(reply);
    expectNoChatWork(chatStore);
    expect(chatStore.findChat(ref)?.bookmarkNames).toEqual(names);
});

it("writes no name when it is given after the bookmark was removed", async () => {
    const answer = askName();
    await askRemoval()(true);
    flushSync();
    save();
    await answer("Pier");
    expectNoChatWork(chatStore);
    expect(chatStore.findChat(ref)?.bookmarks).toEqual(["m1"]);
    expect(stored().data.bookmarkNames).toEqual({ m1: "Gate" });
});
