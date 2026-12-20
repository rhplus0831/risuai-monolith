// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Renaming and removing a bookmark over the real chat store, saved to an in-memory server that another
// tab writes to as well.

const mocks = vi.hoisted(() => ({
    alertInput: vi.fn<typeof import("src/ts/alert").alertInput>(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertInput: mocks.alertInput }),
);
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/characters", async () =>
    (await import("src/ts/tests/characterCatalogMock")).createCharacterCatalogMock(),
);
vi.mock("../ChatScreens/Chat.svelte", () => ({ default: vi.fn() }));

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
/** The first bookmark's (`m0`) button with this icon. */
const button = (icon: string) => target.querySelector<HTMLButtonElement>(`button:has(.lucide-${icon})`)!;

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
    button("pencil").click();
    expect(mocks.alertInput).toHaveBeenCalledOnce();
    return async (name: string) => {
        answer(name);
        for (let i = 0; i < 6; i++) await tick();
    };
}

beforeAll(() => StoreBackedServer.preload());

beforeEach(async () => {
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
    else button("trash").click();
    save();
    expect(stored().data.bookmarks).toEqual(row.bookmarks);
    expect(stored().data.bookmarkNames).toEqual(row.expected);
});

it("writes nothing when the name is given after the chat went to the trash", async () => {
    const answer = askName();
    const trashed = server.store.changeChatTrash(
        "trash",
        { characterId: "c", chatId: "k", revision: stored().revision },
        server.store.epoch(),
        server.chatHeld,
    );
    if ("error" in trashed) throw new Error(trashed.error);
    chatStore.installChatTrashState(ref, trashed.revision, trashed.trashedAt);
    await answer("Pier");
    expectNoChatWork(chatStore);
    expect(chatStore.findChat(ref)?.bookmarkNames).toEqual(names);
});

it("writes no name when it is given after the bookmark was removed", async () => {
    const answer = askName();
    button("trash").click();
    flushSync();
    save();
    await answer("Pier");
    expectNoChatWork(chatStore);
    expect(chatStore.findChat(ref)?.bookmarks).toEqual(["m1"]);
    expect(stored().data.bookmarkNames).toEqual({ m1: "Gate" });
});
