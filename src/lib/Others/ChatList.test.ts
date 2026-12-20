// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());

import { alertConfirm, alertError } from "src/ts/alert";
import { activeChatList, installChatTrashState, reorderChats, seedChats } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import ChatList from "./ChatList.svelte";

const revision = "00000000-0000-4000-8000-000000000000:1:1";
let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;

const nameInputs = () => [...target.querySelectorAll("input")];

beforeEach(() => {
    vi.mocked(alertConfirm).mockClear();
    vi.mocked(alertError).mockClear();
    const chat = (id: string, name: string) => ({ id, name, message: [], note: "", localLore: [] });
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "mira",
                type: "character",
                name: "Mira",
                chats: [chat("dawn", "Dawn"), chat("noon", "Noon"), chat("dusk", "Dusk")],
            },
        ],
    });
    seedChats(
        ["dawn", "noon", "dusk"].map((id) => ({ characterId: "mira", id, revision })),
        [{ characterId: "mira", revision, ids: ["dawn", "noon", "dusk"] }],
    );
    selectCharacter("mira");
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(ChatList, { target });
    flushSync();
    // The footer's pencil switches the rows to name inputs.
    target.querySelector<HTMLButtonElement>("button:has(> .lucide-square-pen)")!.click();
    flushSync();
});

afterEach(async () => {
    await unmount(instance);
    target.remove();
    selectCharacter(null);
});

it.each([
    { change: "the list is reordered", run: () => reorderChats("mira", ["dusk", "dawn", "noon"]), shown: 0 },
    {
        change: "a chat above it is removed",
        run: () => installChatTrashState({ chaId: "mira", chatId: "dawn" }, revision, 100),
        shown: 1,
    },
])("keeps a chat's name input when $change", ({ run, shown }) => {
    const input = nameInputs()[2];
    expect(input.value).toBe("Dusk");
    run();
    flushSync();
    expect(nameInputs()[shown]).toBe(input);
    expect(input.value).toBe("Dusk");
});

it("ignores a rename or trash from a row still shown after its character is deselected", async () => {
    const errors: unknown[] = [];
    const rejected = (error: unknown) => errors.push(error);
    const thrown = (event: ErrorEvent) => errors.push(event.error);
    process.on("unhandledRejection", rejected);
    window.addEventListener("error", thrown);
    onTestFinished(() => {
        process.off("unhandledRejection", rejected);
        window.removeEventListener("error", thrown);
    });
    const input = nameInputs()[0];
    const trash = target.querySelector<HTMLElement>('[role="button"]:has(.lucide-trash)')!;

    // The rows stay in the document until the next DOM flush.
    selectCharacter(null);
    input.value = "Renamed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    trash.click();
    // Node reports an unhandled rejection once the microtask queue is empty.
    await new Promise((resolve) => setImmediate(resolve));

    expect(errors).toEqual([]);
    expect(activeChatList("mira").map((chat) => chat.name)).toEqual(["Dawn", "Noon", "Dusk"]);
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(alertError).not.toHaveBeenCalled();
});
