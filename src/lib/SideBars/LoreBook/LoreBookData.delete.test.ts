// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { loreBook } from "src/ts/storage/database.svelte";

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: vi.fn(async () => true) }),
);
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);

import { alertConfirm, alertError } from "src/ts/alert";
import { beginLocalSend } from "src/ts/process/localSends";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { findChat, selectChat, setChatMeta, setChatWorkListener } from "src/ts/storage/chatStore.svelte";
import { patchRawCharacter } from "src/ts/storage/records.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import LoreBookList from "./LoreBookList.svelte";

const ref = { chaId: "owner", chatId: "captured" };
const other = { chaId: "owner", chatId: "other" };
const entry = (id: string, extra: Partial<loreBook> = {}): loreBook => ({
    id,
    key: id,
    comment: id,
    content: `${id} content`,
    mode: "normal",
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
    ...extra,
});
let instance: ReturnType<typeof mount>;
let target: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
    vi.mocked(alertError).mockReset();
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    setChatWorkListener(null);
    if (instance) await unmount(instance);
    target.remove();
    vi.useRealTimers();
});

it.each([true, false])(
    "deleting a folder removes every member's child links in one write to the captured chat (folder link present: %s)",
    async (folderLinked) => {
        const folder = entry("folder-id", { mode: "folder", key: "folder-key" });
        const memberA = entry("member-a", { folder: "folder-key" });
        const memberB = entry("member-b", { folder: "folder-key" });
        const unrelated = entry("unrelated", { folder: "another-folder" });
        const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
        const kept = [child("unrelated"), entry("member-a"), entry("folder-id"), entry("local-only")];
        const localLore = [
            ...(folderLinked ? [child("folder-id")] : []),
            child("member-a"),
            child("member-b"),
            child("member-a"),
            ...kept,
        ];
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: ref.chaId,
                    type: "character",
                    name: "Owner",
                    globalLore: [folder, memberA, memberB, unrelated],
                    chats: [ref, other].map(({ chatId }) => ({
                        id: chatId,
                        name: chatId,
                        note: "",
                        message: [],
                        localLore,
                    })),
                },
            ],
        });
        selectCharacter(ref.chaId);
        selectChat(ref.chaId, ref.chatId);
        instance = mount(LoreBookList, { target, props: { submenu: 0 } });
        flushSync();
        let confirm!: (value: boolean) => void;
        vi.mocked(alertConfirm).mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    confirm = resolve;
                }),
        );
        const writes = vi.fn(() => JSON.parse(JSON.stringify(findChat(ref)!.localLore)));
        setChatWorkListener(writes);

        const row = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
            element.querySelector("button"),
        )!;
        [...row.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
        expect(alertConfirm).toHaveBeenCalledOnce();
        selectChat(other.chaId, other.chatId);
        flushSync();
        confirm(true);
        await vi.advanceTimersByTimeAsync(0);
        flushSync();

        expect(characterList()[0].globalLore).toEqual([unrelated]);
        expect(findChat(ref)!.localLore).toEqual(kept);
        expect(findChat(other)!.localLore).toEqual(localLore);
        expect(writes).toHaveBeenCalledOnce();
        expect(writes.mock.results[0].value).toEqual(kept);
    },
);

it("preserves pinned chat child links on single and folder head deletes, even when pinned during confirmation or fenced", async () => {
    const single = entry("single-id");
    const folder = entry("folder-id", { mode: "folder", key: "folder-key" });
    const member = entry("member-a", { folder: "folder-key" });
    const kept = entry("kept-id");
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const initialLocal = [child("single-id"), child("folder-id"), child("member-a")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [single, folder, member, kept],
                chats: [
                    {
                        id: ref.chatId,
                        name: ref.chatId,
                        note: "",
                        message: [],
                        localLore: initialLocal,
                        characterVersionId: "v1",
                    },
                    {
                        id: other.chatId,
                        name: other.chatId,
                        note: "",
                        message: [],
                        localLore: initialLocal,
                    },
                ],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();

    const writes = vi.fn();
    setChatWorkListener(writes);

    const rows = () =>
        [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].filter((element) =>
            element.querySelector("button"),
        );
    const deleteRow = (idx: number) =>
        [...rows()[idx].querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();

    const releasePinned = beginLocalSend(ref)!;
    try {
        deleteRow(0);
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(alertError).not.toHaveBeenCalled();
        expect(characterList()[0].globalLore).toEqual([folder, member, kept]);
        expect(findChat(ref)!.localLore).toEqual(initialLocal);

        deleteRow(0);
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(alertError).not.toHaveBeenCalled();
        expect(characterList()[0].globalLore).toEqual([kept]);
        expect(findChat(ref)!.localLore).toEqual(initialLocal);
        expect(writes).not.toHaveBeenCalled();
    } finally {
        releasePinned();
    }

    // Switch to an initially unpinned chat, pin and fence it while confirmation is open.
    selectChat(other.chaId, other.chatId);
    flushSync();
    vi.mocked(alertConfirm).mockClear();
    let confirm!: (value: boolean) => void;
    vi.mocked(alertConfirm).mockImplementationOnce(
        () =>
            new Promise<boolean>((resolve) => {
                confirm = resolve;
            }),
    );
    deleteRow(0);
    expect(alertConfirm).toHaveBeenCalledOnce();
    setChatMeta(other, { characterVersionId: "v1" });
    writes.mockClear();
    const releaseOther = beginLocalSend(other)!;
    try {
        flushSync();
        confirm(true);
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(alertError).not.toHaveBeenCalled();
        expect(characterList()[0].globalLore).toEqual([]);
        expect(findChat(other)!.localLore).toEqual(initialLocal);
        expect(writes).not.toHaveBeenCalled();
    } finally {
        releaseOther();
    }
});

it("skips entry removal and child-link cascade when concurrent replacement reorders globalLore during confirmation", async () => {
    const first = entry("first-id");
    const second = entry("second-id");
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const localLore = [child("first-id"), child("second-id")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [first, second],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();

    const writes = vi.fn();
    setChatWorkListener(writes);
    let confirm!: (value: boolean) => void;
    vi.mocked(alertConfirm).mockImplementationOnce(
        () =>
            new Promise<boolean>((resolve) => {
                confirm = resolve;
            }),
    );

    const firstRow = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
        element.querySelector("button"),
    )!;
    [...firstRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
    expect(alertConfirm).toHaveBeenCalledOnce();

    patchRawCharacter(ref.chaId, [["globalLore", [second, first]]]);
    flushSync();

    confirm(true);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    expect(characterList()[0].globalLore).toEqual([second, first]);
    expect(findChat(ref)!.localLore).toEqual(localLore);
    expect(writes).not.toHaveBeenCalled();
});
