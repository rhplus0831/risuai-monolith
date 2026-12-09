// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import type { Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatHistoryCaptureSummary } from "../../../shared/chatHistory.ts";

type History = typeof import("src/ts/checkpoints/chatHistory.svelte");
const mocks = vi.hoisted(() => ({
    list: vi.fn<History["listChatHistoryCaptures"]>(),
    create: vi.fn<History["newChatFromCapture"]>(),
    save: vi.fn<History["saveCaptureFile"]>(),
    pin: vi.fn<History["pinChatHistoryCapture"]>(),
    remove: vi.fn<History["deleteChatHistory"]>(),
    failureText: vi.fn<History["chatHistoryFailureText"]>(),
    confirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    error: vi.fn(),
    stores: { busy: null as Writable<boolean> | null },
}));
vi.mock("src/ts/checkpoints/chatHistory.svelte", async () => {
    const { writable } = await import("svelte/store");
    mocks.stores.busy = writable(false);
    return (await import("src/ts/checkpoints/tests/chatHistoryMock")).createChatHistoryMock({
        chatHistoryBusy: mocks.stores.busy,
        listChatHistoryCaptures: mocks.list,
        newChatFromCapture: mocks.create,
        saveCaptureFile: mocks.save,
        pinChatHistoryCapture: mocks.pin,
        deleteChatHistory: mocks.remove,
        chatHistoryFailureText: mocks.failureText,
        runChatHistoryAction: async (action) => {
            mocks.stores.busy!.set(true);
            try {
                await action();
                return true;
            } finally {
                mocks.stores.busy!.set(false);
            }
        },
    });
});
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: mocks.confirm, alertError: mocks.error }),
);
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("src/ts/parser/parser.svelte", () => ({ risuChatParser: vi.fn((text: string) => text) }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import ChatHistoryDialog from "./ChatHistoryDialog.svelte";

const lineage = { characterId: "c", chatId: "k", characterName: "Character", chatName: "Story" };
const labels = language.storagePage.chatHistory.dialog;
const close = vi.fn();
let target: HTMLDivElement;
let mounted: ReturnType<typeof mount> | undefined;
let rows: ChatHistoryCaptureSummary[];

/** The endpoint orders the rows newest first; each page boundary is independent of the day boundary. */
function row(index: number): ChatHistoryCaptureSummary {
    return {
        id: `capture-${index}`,
        characterId: "c",
        chatId: "k",
        createdAt: new Date(2025, 2, 4 - Math.floor(index / 25), 17, 59 - (index % 25)).getTime(),
        reason: "timed",
        pinned: false,
        hasMemos: false,
        messageCount: 6,
        userTurns: 3,
        preview: { messages: [{ role: "char", text: `Reply ${index}` }], summaries: 0, loreEntries: 0, variables: 0 },
    };
}
async function settle() {
    for (let i = 0; i < 12; i++) await tick();
    flushSync();
}
function findButton(label: string) {
    return [...target.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.getAttribute("aria-label") === label || button.textContent?.trim() === label,
    );
}
function button(label: string) {
    const found = findButton(label);
    expect(found, `Button ${label}`).toBeDefined();
    return found!;
}
function select(capture: ChatHistoryCaptureSummary) {
    const time = target.querySelector(`time[datetime="${new Date(capture.createdAt).toISOString()}"]`);
    expect(time).not.toBeNull();
    time!.closest("button")!.click();
    flushSync();
}
function listedTimes() {
    return [...target.querySelectorAll("li time")].map((time) => time.getAttribute("datetime"));
}
function listRequests() {
    return mocks.list.mock.calls.map(([target, cursor, limit = 50]) => ({ target, cursor, limit }));
}
async function render() {
    mounted = mount(ChatHistoryDialog, { target, props: { target: lineage, close } });
    flushSync();
    await settle();
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.stores.busy!.set(false);
    installFlatDatabaseWithChats({ characters: [{ chaId: "c", name: "Character", chats: [] }] });
    rows = Array.from({ length: 51 }, (_, index) => row(index));
    mocks.list.mockImplementation(async (_target, cursor, limit = 50) => {
        // Omitting limit uses the route's documented 50; an explicit different page size is a regression.
        expect(limit).toBe(50);
        return {
            outcome: "ok",
            value: {
                captures: cursor === undefined ? rows.slice(0, 50) : rows.slice(50),
                next: cursor === undefined && rows.length > 50 ? 17 : null,
            },
        };
    });
    mocks.confirm.mockResolvedValue(true);
    mocks.save.mockResolvedValue({ outcome: "ok" });
    mocks.failureText.mockReturnValue(labels.errors.corrupt);
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    target.remove();
});

describe("capture action refreshes", () => {
    it("keeps both pages without listing after saving a file or cancelling a delete", async () => {
        await render();
        button(labels.loadMore).click();
        await settle();
        const selected = rows[50];
        select(selected);
        mocks.list.mockClear();
        button(labels.saveFile).click();
        await settle();
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(lineage, selected);
        expect(mocks.list).not.toHaveBeenCalled();
        mocks.confirm.mockResolvedValueOnce(false);
        button(labels.delete).click();
        await settle();
        expect(mocks.remove).not.toHaveBeenCalled();
        expect(mocks.list).not.toHaveBeenCalled();
        expect(listedTimes()).toHaveLength(51);
    });

    it("reloads at most two pages after New chat, refused answers, and thrown actions", async () => {
        await render();
        button(labels.loadMore).click();
        await settle();
        const actions = [
            {
                label: labels.newChat,
                prepare: () =>
                    mocks.create.mockResolvedValueOnce({
                        outcome: "ok",
                        name: "Created",
                        chatId: "new",
                        memoryOutcome: "none",
                    }),
            },
            {
                label: labels.saveFile,
                prepare: () => mocks.save.mockResolvedValueOnce({ outcome: "refused", reason: "corrupt" }),
            },
            {
                label: labels.pin,
                prepare: () => mocks.pin.mockResolvedValueOnce({ outcome: "refused", reason: "missing" }),
            },
            {
                label: labels.delete,
                prepare: () => mocks.remove.mockResolvedValueOnce({ outcome: "refused", reason: "missing" }),
            },
            { label: labels.saveFile, prepare: () => mocks.save.mockRejectedValueOnce(new Error("offline")) },
        ];
        for (const { label, prepare } of actions) {
            select(rows[0]);
            prepare();
            rows[0] = { ...rows[0], messageCount: rows[0].messageCount + 1 };
            // A third page is now offered, but an action refresh must stop at two.
            mocks.list.mockImplementation(async (_target, cursor) => ({
                outcome: "ok",
                value: {
                    captures: cursor === undefined ? rows.slice(0, 50) : rows.slice(50),
                    next: cursor === undefined ? 17 : 99,
                },
            }));
            mocks.list.mockClear();
            button(label).click();
            await settle();
            expect(listRequests(), label).toEqual([
                { target: lineage, cursor: undefined, limit: 50 },
                { target: lineage, cursor: 17, limit: 50 },
            ]);
            expect(target.querySelector("li")?.textContent).toContain(labels.messageCount(rows[0].messageCount));
        }
    });
});

describe("chat history dialog", () => {
    it("lists captures newest first in local day groups and appends the next 50-item page", async () => {
        await render();
        expect(listRequests()).toEqual([{ target: lineage, cursor: undefined, limit: 50 }]);
        const groups = [...target.querySelectorAll("section")].filter((section) => section.querySelector("ul"));
        expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
            new Date(2025, 2, 4).toLocaleDateString(),
            new Date(2025, 2, 3).toLocaleDateString(),
        ]);
        expect(groups.map((group) => group.querySelectorAll("li").length)).toEqual([25, 25]);
        expect(listedTimes()).toEqual(rows.slice(0, 50).map((capture) => new Date(capture.createdAt).toISOString()));
        button(labels.loadMore).click();
        await settle();
        expect(listRequests()).toEqual([
            { target: lineage, cursor: undefined, limit: 50 },
            { target: lineage, cursor: 17, limit: 50 },
        ]);
        expect(listedTimes()).toEqual(rows.map((capture) => new Date(capture.createdAt).toISOString()));
        expect(findButton(labels.loadMore)).toBeUndefined();
    });

    it("pins, unpins and deletes the selected capture in place without listing the captures again", async () => {
        await render();
        button(labels.loadMore).click();
        await settle();
        const selected = rows[50];
        select(selected);
        mocks.pin.mockImplementation(async (id, pinned) => {
            rows = rows.map((row) => (row.id === id ? { ...row, pinned } : row));
            return { outcome: "ok", value: { ...selected, pinned } };
        });
        for (const [label, pinned] of [
            [labels.pin, true],
            [labels.unpin, false],
        ] as const) {
            mocks.list.mockClear();
            button(label).click();
            await settle();
            expect(mocks.pin).toHaveBeenLastCalledWith(selected.id, pinned);
            expect(listRequests()).toEqual([]);
            expect(button(pinned ? labels.unpin : labels.pin).disabled).toBe(false);
            expect(target.querySelectorAll(`span[title="${labels.pinned}"]`)).toHaveLength(pinned ? 1 : 0);
        }
        mocks.remove.mockImplementation(async () => {
            rows = rows.filter((row) => row.id !== selected.id);
            return { outcome: "ok", value: { captures: 1, lineages: 0, pagesRemoved: 1, bytesFreed: 10 } };
        });
        mocks.list.mockClear();
        button(labels.delete).click();
        await settle();
        expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(
            labels.deleteConfirm(new Date(selected.createdAt).toLocaleString()),
        );
        expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ scope: "captures", ids: [selected.id] });
        expect(listRequests()).toEqual([]);
        expect(listedTimes()).toEqual(rows.map((capture) => new Date(capture.createdAt).toISOString()));
        expect(button(labels.delete).disabled).toBe(true);
    });

    it("mounts two pages per window and patches pins and deletions in a longer list without refetching", async () => {
        rows = Array.from({ length: 102 }, (_, index) => row(index));
        mocks.list.mockImplementation(async (_target, cursor = 0, limit = 50) => ({
            outcome: "ok",
            value: { captures: rows.slice(cursor, cursor + limit), next: cursor < 100 ? cursor + limit : null },
        }));
        const times = (captures: ChatHistoryCaptureSummary[]) =>
            captures.map(({ createdAt }) => new Date(createdAt).toISOString());
        await render();
        for (let page = 0; page < 2; page++) {
            button(labels.loadMore).click();
            await settle();
        }
        expect(listedTimes()).toEqual(times(rows.slice(100)));
        button(language.listWindow.previous).click();
        await settle();
        expect(listedTimes()).toEqual(times(rows.slice(0, 100)));
        button(language.listWindow.next).click();
        await settle();

        const selected = rows[100];
        select(selected);
        mocks.pin.mockResolvedValue({ outcome: "ok", value: { ...selected, pinned: true } });
        button(labels.pin).click();
        await settle();
        expect(mocks.pin).toHaveBeenCalledExactlyOnceWith(selected.id, true);
        expect(button(labels.unpin).disabled).toBe(false);
        expect(target.querySelectorAll(`span[title="${labels.pinned}"]`)).toHaveLength(1);
        expect(listedTimes()).toEqual(times(rows.slice(100)));

        mocks.remove.mockResolvedValue({
            outcome: "ok",
            value: { captures: 1, lineages: 0, pagesRemoved: 1, bytesFreed: 10 },
        });
        button(labels.delete).click();
        await settle();
        expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({ scope: "captures", ids: [selected.id] });
        expect(listedTimes()).toEqual(times(rows.slice(101)));
        expect(listRequests().map(({ cursor }) => cursor)).toEqual([undefined, 50, 100]);
    });

    it("reports a character gone during creation, hides New chat and still saves the selected capture", async () => {
        rows = [row(0)];
        let resolve!: (result: Awaited<ReturnType<History["newChatFromCapture"]>>) => void;
        mocks.create.mockReturnValue(
            new Promise((done) => {
                resolve = done;
            }),
        );
        await render();
        select(rows[0]);
        button(labels.newChat).click();
        await settle();
        expect(mocks.create).toHaveBeenCalledExactlyOnceWith(lineage, rows[0]);
        installFlatDatabaseWithChats({ characters: [] });
        resolve({ outcome: "characterGone" });
        await settle();
        expect(mocks.error).toHaveBeenCalledExactlyOnceWith(labels.errors.characterGone);
        expect(findButton(labels.newChat)).toBeUndefined();
        expect(target.textContent).toContain(labels.characterGone);
        button(labels.saveFile).click();
        await settle();
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(lineage, rows[0]);
        expect(close).not.toHaveBeenCalled();
    });

    it("shows a corrupt capture's error and keeps it listed as damaged after refreshing", async () => {
        rows = [row(0)];
        mocks.save.mockResolvedValue({ outcome: "refused", reason: "corrupt" });
        await render();
        select(rows[0]);
        button(labels.saveFile).click();
        await settle();
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(lineage, rows[0]);
        expect(mocks.failureText).toHaveBeenCalledExactlyOnceWith({ outcome: "refused", reason: "corrupt" });
        expect(mocks.error).toHaveBeenCalledExactlyOnceWith(labels.errors.corrupt);
        expect(mocks.list).toHaveBeenCalledTimes(2);
        expect(listedTimes()).toEqual([new Date(rows[0].createdAt).toISOString()]);
        expect(target.querySelector("li")?.textContent).toContain(labels.damaged);
        expect(close).not.toHaveBeenCalled();
    });

    it("hides New chat and explains why for an archived group while keeping Save as file", async () => {
        installFlatDatabaseWithChats({
            characters: [{ chaId: "c", type: "group", name: "Old group", characters: [], chats: [] }],
        });
        rows = [row(0)];
        mocks.save.mockResolvedValue({ outcome: "ok" });
        await render();
        select(rows[0]);
        expect(findButton(labels.newChat)).toBeUndefined();
        expect(target.textContent).toContain(labels.groupArchived);
        expect(target.textContent).not.toContain(labels.characterGone);
        button(labels.saveFile).click();
        await settle();
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(lineage, rows[0]);
    });
});
