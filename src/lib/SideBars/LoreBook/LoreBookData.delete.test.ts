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

import { language } from "src/lang";
import { alertConfirm, alertError } from "src/ts/alert";
import { beginLocalSend } from "src/ts/process/localSends";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { findChat, selectChat, setChatWorkListener } from "src/ts/storage/chatStore.svelte";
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

it.each([
    ["no key", undefined],
    ["an empty key", ""],
])("deleting a folder with %s asks once and removes only its own row", async (_, key) => {
    const folder = entry("folder-id", { mode: "folder", key });
    const root = entry("root-id");
    const blank = entry("blank-id", { folder: "" });
    const links = ["root-id", "blank-id"].map((id) => entry(id, { mode: "child", alwaysActive: true }));
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [root, folder, blank],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: links }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();

    const row = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
        element.querySelector("button")?.textContent?.includes("folder-id"),
    )!;
    [...row.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    expect(vi.mocked(alertConfirm).mock.calls).toEqual([[`${language.removeConfirm}folder-id`]]);
    expect(characterList()[0].globalLore).toEqual([root, blank]);
    expect(findChat(ref)!.localLore).toEqual(links);
});

it("deleting one copy of a doubled folder or entry leaves the chat's link to the other", async () => {
    // A lorebook that was imported twice holds every key and id twice.
    const folder = entry("folder-id", { mode: "folder", key: "folder-key" });
    const member = entry("member", { folder: "folder-key" });
    const link = entry("member", { mode: "child", alwaysActive: true });
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [folder, member, folder, member],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: [link] }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();
    const rows = () =>
        [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].filter((row) => row.querySelector("button"));
    const deleteRow = async (row: HTMLElement) => {
        [...row.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        return { lore: characterList()[0].globalLore, links: findChat(ref)!.localLore };
    };

    expect(await deleteRow(rows()[1])).toEqual({ lore: [folder, member, member], links: [link] });
    rows()[0].querySelector("button")!.click();
    flushSync();
    expect(await deleteRow(rows()[1])).toEqual({ lore: [folder, member], links: [link] });
    expect(await deleteRow(rows()[1])).toEqual({ lore: [folder], links: [] });
});

it("preserves pinned chat child links on single and folder head deletes even when fenced", async () => {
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
});

it("deletes nested subfolders and cascades descendant child links while honoring fences", async () => {
    const outer = entry("outer-id", { mode: "folder", key: "outer-key" });
    const inner = entry("inner-id", { mode: "folder", key: "inner-key", folder: "outer-key" });
    const leaf = entry("leaf-id", { folder: "inner-key" });
    const kept = entry("kept-id");
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const initialLocal = [child("leaf-id"), child("kept-id")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [outer, inner, leaf, kept],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: initialLocal }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();

    const outerRow = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
        element.querySelector("button")?.textContent?.includes("outer-id"),
    )!;
    const release = beginLocalSend(ref)!;
    try {
        [...outerRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(characterList()[0].globalLore).toEqual([outer, inner, leaf, kept]);
        expect(findChat(ref)!.localLore).toEqual(initialLocal);
    } finally {
        release();
    }

    vi.mocked(alertError).mockReset();
    [...outerRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(alertError).not.toHaveBeenCalled();
    expect(characterList()[0].globalLore).toEqual([kept]);
    expect(findChat(ref)!.localLore).toEqual([child("kept-id")]);
});

it("keeps entries under a nested subfolder whose key is shared by another live root folder", async () => {
    const outer = entry("outer-id", { mode: "folder", key: "outer-key" });
    const inner = entry("inner-id", { mode: "folder", key: "shared-key", folder: "outer-key" });
    const otherRoot = entry("other-root-id", { mode: "folder", key: "shared-key" });
    const sharedLeaf = entry("shared-leaf-id", { folder: "shared-key" });
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const initialLocal = [child("shared-leaf-id")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [outer, inner, otherRoot, sharedLeaf],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: initialLocal }],
            },
        ],
    });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(LoreBookList, { target, props: { submenu: 0 } });
    flushSync();

    const outerRow = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
        element.querySelector("button")?.textContent?.includes("outer-id"),
    )!;
    [...outerRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    expect(characterList()[0].globalLore).toEqual([otherRoot, sharedLeaf]);
    expect(findChat(ref)!.localLore).toEqual(initialLocal);
});

it("aborts folder deletion when a descendant becomes shared during confirmation, keeping its chat link", async () => {
    const outer = entry("outer-id", { mode: "folder", key: "outer-key" });
    const inner = entry("inner-id", { mode: "folder", key: "shared-key", folder: "outer-key" });
    const leaf = entry("leaf-id", { folder: "shared-key" });
    const duplicateRoot = entry("dup-root-id", { mode: "folder", key: "shared-key" });
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const initialLocal = [child("leaf-id")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [outer, inner, leaf],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: initialLocal }],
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
    const writes = vi.fn();
    setChatWorkListener(writes);

    const outerRow = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
        element.querySelector("button")?.textContent?.includes("outer-id"),
    )!;
    [...outerRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
    expect(alertConfirm).toHaveBeenCalledOnce();

    // While confirmation is open, another root starts sharing the nested folder's key; `outer` stays unshared.
    characterList()[0].globalLore.push(duplicateRoot);
    flushSync();
    confirm(true);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();

    expect(characterList()[0].globalLore).toEqual([outer, inner, leaf, duplicateRoot]);
    expect(findChat(ref)!.localLore).toEqual(initialLocal);
    expect(writes).not.toHaveBeenCalled();
});

it("aborts folder deletion when a descendant loses its duplicate during confirmation, even in a fenced chat", async () => {
    const outer = entry("outer-id", { mode: "folder", key: "outer-key" });
    const inner = entry("inner-id", { mode: "folder", key: "shared-key", folder: "outer-key" });
    const duplicateRoot = entry("dup-root-id", { mode: "folder", key: "shared-key" });
    const leaf = entry("leaf-id", { folder: "shared-key" });
    const child = (id: string) => entry(id, { mode: "child", alwaysActive: true });
    const initialLocal = [child("leaf-id")];
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                globalLore: [outer, inner, duplicateRoot, leaf],
                chats: [{ id: ref.chatId, name: ref.chatId, note: "", message: [], localLore: initialLocal }],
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
    const writes = vi.fn();
    setChatWorkListener(writes);

    const release = beginLocalSend(ref)!;
    try {
        const outerRow = [...target.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].find((element) =>
            element.querySelector("button")?.textContent?.includes("outer-id"),
        )!;
        [...outerRow.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!.click();
        expect(alertConfirm).toHaveBeenCalledOnce();

        // While confirmation is open, the duplicate root disappears so `leaf` would become deleted without a fence check.
        characterList()[0].globalLore.splice(2, 1);
        flushSync();
        confirm(true);
        await vi.advanceTimersByTimeAsync(0);
        flushSync();

        expect(characterList()[0].globalLore).toEqual([outer, inner, leaf]);
        expect(findChat(ref)!.localLore).toEqual(initialLocal);
        expect(writes).not.toHaveBeenCalled();
    } finally {
        release();
    }
});
