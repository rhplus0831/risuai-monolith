// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    ChatHistoryLineageSummary,
    ChatHistoryPassResult,
    ChatHistoryStatusAnswer,
} from "../../../../../shared/chatHistory.ts";

// Exercise the panel's DOM and dialog store over the history client's I/O boundary. The Storage
// controller supplies the same byte/date formatting context as the page, without starting its scans.
type History = typeof import("src/ts/checkpoints/chatHistory.svelte");
const mocks = vi.hoisted(() => ({
    status: vi.fn<History["readChatHistoryStatus"]>(),
    list: vi.fn<History["listChatHistoryLineages"]>(),
    run: vi.fn<History["runChatHistoryPass"]>(),
    remove: vi.fn<History["deleteChatHistory"]>(),
    exportFile: vi.fn<History["exportChatHistoryFile"]>(),
    pickFile: vi.fn<History["pickChatHistoryFile"]>(),
    importFile: vi.fn<History["importChatHistoryFile"]>(),
    failureText: vi.fn<History["chatHistoryFailureText"]>(),
    confirm: vi.fn<typeof import("src/ts/alert").alertConfirm>(),
    error: vi.fn<typeof import("src/ts/alert").alertError>(),
}));
vi.mock("src/ts/checkpoints/chatHistory.svelte", async () =>
    (await import("src/ts/checkpoints/tests/chatHistoryMock")).createChatHistoryMock({
        readChatHistoryStatus: mocks.status,
        listChatHistoryLineages: mocks.list,
        runChatHistoryPass: mocks.run,
        deleteChatHistory: mocks.remove,
        exportChatHistoryFile: mocks.exportFile,
        pickChatHistoryFile: mocks.pickFile,
        importChatHistoryFile: mocks.importFile,
        chatHistoryFailureText: mocks.failureText,
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: mocks.confirm, alertError: mocks.error }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);

import { language } from "src/lang";
import { chatHistoryDialog } from "src/ts/checkpoints/chatHistory.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { setStorageController } from "./storageContext";
import { StorageController } from "./storageController.svelte";
import StorageChatHistory from "./StorageChatHistory.svelte";

const labels = language.storagePage.chatHistory.panel;
const pass: ChatHistoryPassResult = {
    at: Date.UTC(2026, 10, 29, 12, 34),
    captured: 5,
    skipped: 3,
    shortage: false,
    hookErrors: 2,
    error: "Capture write failed",
};
const healthy: ChatHistoryStatusAnswer = {
    available: true,
    enabled: true,
    captures: 12,
    lineages: 3,
    countedBytes: 2048,
    fileBytes: 8192,
    lastPass: pass,
    overCap: false,
};
const connected: ChatHistoryLineageSummary = {
    characterId: "character-a",
    chatId: "chat-a",
    characterName: "Harbor keeper",
    chatName: "Arrival",
    captureCount: 4,
    newestAt: pass.at,
    orphanedAt: null,
    state: "active",
};
const gone: ChatHistoryLineageSummary = {
    characterId: "character-b",
    chatId: "chat-b",
    characterName: "Night traveler",
    chatName: "Departure",
    captureCount: 2,
    newestAt: pass.at - 60_000,
    orphanedAt: pass.at,
    state: "chatGone",
};
const characterGone: ChatHistoryLineageSummary = {
    ...gone,
    characterId: "character-c",
    chatId: "chat-c",
    characterName: "Lost guide",
    chatName: "Crossing",
    state: "characterGone",
};
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}
async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}
let target: HTMLDivElement;
let mounted: ReturnType<typeof mount> | undefined;
let controller: StorageController;

function findButton(label: string) {
    return [...target.querySelectorAll("button")].find(
        (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === label,
    );
}
function button(label: string) {
    const found = findButton(label);
    expect(found, `Button ${label}`).toBeDefined();
    return found!;
}
function row(name: string) {
    const found = [...target.querySelectorAll("li")].find((entry) => entry.textContent?.includes(name));
    expect(found, `Chat ${name}`).toBeDefined();
    return found!;
}
function shownChats() {
    return [...target.querySelectorAll("li")].map((entry) => entry.querySelector("button span")?.textContent);
}
function statusRows() {
    return Object.fromEntries(
        [...target.querySelectorAll("dt")].map((term) => [
            term.textContent?.trim(),
            term.nextElementSibling?.textContent?.replace(/\s+/g, " ").trim(),
        ]),
    );
}
async function open() {
    // mount supplies the component context; this provider sets the page's controller before the panel.
    const WithStorage: typeof StorageChatHistory = (anchor, props) => {
        setStorageController(controller);
        return StorageChatHistory(anchor, props);
    };
    mounted = mount(WithStorage, { target });
    await settle();
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T13:00:00Z"));
    vi.resetAllMocks();
    chatHistoryDialog.set(null);
    mocks.status.mockResolvedValue({ outcome: "ok", value: healthy });
    mocks.list.mockResolvedValue({ outcome: "ok", value: { lineages: [connected, gone], next: null } });
    mocks.remove.mockResolvedValue({
        outcome: "ok",
        value: { captures: 2, lineages: 1, pagesRemoved: 1, bytesFreed: 1024 },
    });
    mocks.failureText.mockReturnValue(language.storagePage.chatHistory.dialog.errors.busy);
    controller = new StorageController();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    controller.dispose();
    target.remove();
    vi.useRealTimers();
});

describe("Storage chat history", () => {
    it("shows the setting, counts, sizes and last pass, including errors, or no pass yet", async () => {
        await open();
        expect(statusRows()).toMatchObject({
            [labels.newCopies]: labels.on,
            [labels.copies]: "12",
            [labels.chats]: "3",
            [labels.countedBytes]: "2 KiB",
            [labels.fileBytes]: "8 KiB",
        });
        for (const detail of [
            new Date(Date.UTC(2026, 10, 29, 12, 34)).toLocaleString(),
            labels.passCounts(5, 3),
            labels.hookErrors(2),
            labels.passError("Capture write failed"),
        ])
            expect(statusRows()[labels.lastPass]).toContain(detail);
        expect(target.textContent).not.toContain(labels.shortage);
        expect(target.textContent).not.toContain(labels.overCap);
        mocks.status.mockResolvedValue({ outcome: "ok", value: { ...healthy, enabled: false, lastPass: null } });
        button(labels.refresh).click();
        await settle();
        expect(statusRows()).toMatchObject({ [labels.newCopies]: labels.off, [labels.lastPass]: labels.noPass });
        expect(target.textContent).not.toContain(labels.passError("Capture write failed"));
        expect(shownChats()).toEqual(["Arrival", "Departure"]);
    });

    it.each([
        { state: "short of free space", shortage: true, overCap: false, notice: labels.shortage },
        { state: "over the cap", shortage: false, overCap: true, notice: labels.overCap },
    ])("shows the notice when the store is $state", async ({ shortage, overCap, notice }) => {
        mocks.status.mockResolvedValue({
            outcome: "ok",
            value: { ...healthy, overCap, lastPass: { ...pass, shortage } },
        });
        await open();
        expect(target.textContent).toContain(notice);
        expect(target.textContent).not.toContain(shortage ? labels.overCap : labels.shortage);
        expect(shownChats()).toEqual(["Arrival", "Departure"]);
    });

    it("shows an unavailable store's reason and removes the list and delete actions", async () => {
        await open();
        mocks.status.mockResolvedValue({
            outcome: "ok",
            value: { available: false, enabled: true, reason: "History file is unreadable" },
        });
        button(labels.refresh).click();
        await settle();
        expect(target.textContent).toContain(labels.unavailable("History file is unreadable"));
        expect(shownChats()).toEqual([]);
        expect(target.querySelector("section")).toBeNull();
        expect(findButton(labels.deleteAll)).toBeUndefined();
        expect(findButton(labels.deleteNotConnected)).toBeUndefined();
        expect(findButton(labels.deleteChat("Departure"))).toBeUndefined();
        expect(mocks.list).toHaveBeenCalledTimes(1);
        expect(mocks.remove).not.toHaveBeenCalled();
    });

    it("follows each next cursor and restarts the list when Not connected only changes", async () => {
        mocks.list
            .mockResolvedValueOnce({ outcome: "ok", value: { lineages: [connected], next: 73 } })
            .mockResolvedValueOnce({ outcome: "ok", value: { lineages: [gone], next: null } })
            .mockResolvedValueOnce({ outcome: "ok", value: { lineages: [gone], next: 109 } })
            .mockResolvedValueOnce({ outcome: "ok", value: { lineages: [characterGone], next: null } });
        await open();
        expect(shownChats()).toEqual(["Arrival"]);
        expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, notConnected: false });
        button(labels.loadMore).click();
        await settle();
        expect(mocks.list).toHaveBeenLastCalledWith({ cursor: 73, limit: 50, notConnected: false });
        expect(shownChats()).toEqual(["Arrival", "Departure"]);
        expect(findButton(labels.loadMore)).toBeUndefined();
        const filter = target.querySelector<HTMLInputElement>("input[type=checkbox]")!;
        expect(filter.closest("label")?.textContent).toContain(labels.notConnectedOnly);
        filter.click();
        await settle();
        expect(filter.checked).toBe(true);
        expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, notConnected: true });
        expect(shownChats()).toEqual(["Departure"]);
        button(labels.loadMore).click();
        await settle();
        expect(mocks.list).toHaveBeenLastCalledWith({ cursor: 109, limit: 50, notConnected: true });
        expect(shownChats()).toEqual(["Departure", "Crossing"]);
        expect(findButton(labels.loadMore)).toBeUndefined();
        filter.click();
        await settle();
        expect(filter.checked).toBe(false);
        expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, notConnected: false });
        expect(shownChats()).toEqual(["Arrival", "Departure"]);
        expect(mocks.list).toHaveBeenCalledTimes(5);
    });

    it("opens the chosen lineage's capture dialog and rereads status and chats when it closes", async () => {
        await open();
        row("Departure").querySelector("button")!.click();
        await settle();
        expect(get(chatHistoryDialog)).toEqual({
            characterId: "character-b",
            chatId: "chat-b",
            chatName: "Departure",
            characterName: "Night traveler",
        });
        mocks.status.mockResolvedValue({ outcome: "ok", value: { ...healthy, captures: 10, lineages: 2 } });
        mocks.list.mockResolvedValue({ outcome: "ok", value: { lineages: [connected], next: null } });
        chatHistoryDialog.set(null);
        await settle();
        expect(mocks.status).toHaveBeenCalledTimes(2);
        expect(mocks.list).toHaveBeenCalledTimes(2);
        expect(statusRows()).toMatchObject({ [labels.copies]: "10", [labels.chats]: "2" });
        expect(shownChats()).toEqual(["Arrival"]);
    });

    it.each([
        {
            action: "a chat's captures",
            label: labels.deleteChat("Departure"),
            question: labels.deleteChatConfirm("Departure"),
            scope: { scope: "lineage", characterId: "character-b", chatId: "chat-b" },
        },
        {
            action: "all not-connected captures",
            label: labels.deleteNotConnected,
            question: labels.deleteNotConnectedConfirm,
            scope: { scope: "notConnected" },
        },
        {
            action: "the whole history",
            label: labels.deleteAll,
            question: labels.deleteAllConfirm,
            scope: { scope: "all" },
        },
    ] as const)("asks once before deleting $action and sends nothing on cancel", async ({ label, question, scope }) => {
        await open();
        for (const confirmed of [false, true]) {
            const answer = deferred<boolean>();
            mocks.confirm.mockClear().mockReturnValueOnce(answer.promise);
            mocks.remove.mockClear();
            button(label).click();
            await settle();
            expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(question);
            expect(mocks.remove).not.toHaveBeenCalled();
            answer.resolve(confirmed);
            await settle();
            expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(question);
            if (confirmed) expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(scope);
            else expect(mocks.remove).not.toHaveBeenCalled();
        }
    });

    it("keeps Run now disabled until the pass answers and shows a busy notice for an already running pass", async () => {
        const running = deferred<Awaited<ReturnType<History["runChatHistoryPass"]>>>();
        mocks.run.mockReturnValueOnce(running.promise);
        await open();
        button(labels.runNow).click();
        await settle();
        const run = button(labels.running);
        expect(run.disabled).toBe(true);
        expect(button(labels.exportFile).disabled).toBe(true);
        expect(button(labels.importFile).disabled).toBe(true);
        run.click();
        await vi.advanceTimersByTimeAsync(30_001);
        flushSync();
        expect(run.disabled).toBe(true);
        expect(mocks.run).toHaveBeenCalledTimes(1);
        running.resolve({ outcome: "ok", value: { outcome: "ran", result: pass } });
        await settle();
        expect(button(labels.runNow).disabled).toBe(false);
        expect(mocks.error).not.toHaveBeenCalled();
        mocks.run.mockResolvedValueOnce({ outcome: "refused", reason: "running" });
        button(labels.runNow).click();
        await settle();
        expect(mocks.failureText).toHaveBeenCalledExactlyOnceWith({ outcome: "refused", reason: "running" });
        expect(mocks.error).toHaveBeenCalledExactlyOnceWith(language.storagePage.chatHistory.dialog.errors.busy);
        expect(button(labels.runNow).disabled).toBe(false);
    });

    it("exports the history once and holds the actions until the download finishes", async () => {
        const download = deferred<Awaited<ReturnType<History["exportChatHistoryFile"]>>>();
        mocks.exportFile.mockReturnValueOnce(download.promise);
        await open();
        button(labels.exportFile).click();
        await settle();
        expect(mocks.exportFile).toHaveBeenCalledExactlyOnceWith();
        for (const label of [labels.exportFile, labels.importFile, labels.runNow, labels.deleteAll]) {
            expect(button(label).disabled).toBe(true);
            button(label).click();
        }
        expect(mocks.exportFile).toHaveBeenCalledTimes(1);
        expect(mocks.pickFile).not.toHaveBeenCalled();
        expect(mocks.run).not.toHaveBeenCalled();
        expect(mocks.confirm).not.toHaveBeenCalled();
        download.resolve({ outcome: "ok" });
        await settle();
        expect(button(labels.exportFile).disabled).toBe(false);
        expect(button(labels.importFile).disabled).toBe(false);
    });

    it.each([false, true])("confirms a known replacement before uploading when confirmed=%s", async (confirmed) => {
        const file = new File(["history"], "chat-history.sqlite");
        const generation = "shown-generation";
        mocks.status.mockResolvedValueOnce({ outcome: "ok", value: { ...healthy, generation } });
        mocks.pickFile.mockResolvedValueOnce(file);
        const answer = deferred<boolean>();
        mocks.confirm.mockReturnValueOnce(answer.promise);
        mocks.importFile.mockResolvedValue({ outcome: "replaceRequired", captures: 13, generation: "changed" });
        await open();
        button(labels.importFile).click();
        await settle();
        expect(mocks.importFile).not.toHaveBeenCalled();
        mocks.status.mockResolvedValueOnce({
            outcome: "ok",
            value: { ...healthy, captures: 13, generation: "changed" },
        });
        button(labels.refresh).click();
        await settle();
        answer.resolve(confirmed);
        await settle();
        expect(mocks.importFile.mock.calls).toEqual(confirmed ? [[file, true, generation]] : []);
        expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(labels.confirmImportReplacement(12));
        if (confirmed) expect(mocks.error).toHaveBeenCalledExactlyOnceWith(labels.importChanged);
        else expect(mocks.error).not.toHaveBeenCalled();
    });

    it.each(["ok", "refused"] as const)("sends the picked file once without confirmation on %s", async (outcome) => {
        mocks.status.mockResolvedValueOnce({ outcome: "ok", value: { ...healthy, captures: 0, generation: "empty" } });
        const picked = deferred<File | null>();
        const upload = deferred<Awaited<ReturnType<History["importChatHistoryFile"]>>>();
        const file = new File(["history"], "chat-history.sqlite");
        mocks.pickFile.mockReturnValueOnce(picked.promise);
        mocks.importFile.mockReturnValueOnce(upload.promise);
        await open();
        button(labels.importFile).click();
        await settle();
        expect(mocks.pickFile).toHaveBeenCalledExactlyOnceWith();
        expect(button(labels.importFile).disabled).toBe(true);
        expect(button(labels.exportFile).disabled).toBe(true);
        expect(mocks.importFile).not.toHaveBeenCalled();
        picked.resolve(file);
        await settle();
        expect(mocks.importFile).toHaveBeenCalledExactlyOnceWith(file, false);
        expect(mocks.importFile.mock.calls[0][0]).toBe(file);
        expect(button(labels.importing).disabled).toBe(true);
        expect(button(labels.exportFile).disabled).toBe(true);
        expect(mocks.confirm).not.toHaveBeenCalled();
        upload.resolve(
            outcome === "ok"
                ? { outcome: "ok", value: { captures: 7, lineages: 2, pages: 3, countedBytes: 50 } }
                : { outcome: "refused", reason: "invalidFile" },
        );
        await settle();
        expect(mocks.confirm).not.toHaveBeenCalled();
        expect(mocks.importFile).toHaveBeenCalledTimes(1);
        expect(button(labels.importFile).disabled).toBe(false);
        expect(button(labels.exportFile).disabled).toBe(false);
        if (outcome === "ok") expect(target.textContent).toContain(labels.importComplete(7, 2));
        else expect(mocks.error).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])(
        "asks once and retries with the challenged generation when confirmed=%s",
        async (confirmed) => {
            const file = new File(["history"], "chat-history.sqlite");
            const generation = "first-generation";
            const confirmation = deferred<boolean>();
            mocks.pickFile.mockResolvedValueOnce(file);
            mocks.importFile.mockResolvedValueOnce({ outcome: "replaceRequired", captures: 31, generation });
            mocks.importFile.mockResolvedValueOnce({
                outcome: "replaceRequired",
                captures: 32,
                generation: "next-generation",
            });
            mocks.confirm.mockReturnValueOnce(confirmation.promise);
            await open();
            button(labels.importFile).click();
            await settle();
            expect(mocks.importFile).toHaveBeenCalledExactlyOnceWith(file, false);
            expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(labels.confirmImportReplacement(31));
            expect(mocks.confirm.mock.calls[0][0]).toMatch(
                /Imported pins are kept.*Cleanup may remove unpinned backups/i,
            );
            expect(button(labels.importFile).disabled).toBe(true);
            expect(button(labels.exportFile).disabled).toBe(true);
            confirmation.resolve(confirmed);
            await settle();
            expect(mocks.confirm).toHaveBeenCalledTimes(1);
            expect(mocks.pickFile).toHaveBeenCalledTimes(1);
            expect(mocks.importFile.mock.calls).toEqual(
                confirmed
                    ? [
                          [file, false],
                          [file, true, generation],
                      ]
                    : [[file, false]],
            );
            for (const [sent] of mocks.importFile.mock.calls) expect(sent).toBe(file);
            if (confirmed) expect(mocks.error).toHaveBeenCalledExactlyOnceWith(labels.importChanged);
            else expect(mocks.error).not.toHaveBeenCalled();
            expect(button(labels.importFile).disabled).toBe(false);
        },
    );

    it("labels active and trashed backups of archived groups distinctly without changing normal character labels", async () => {
        installFlatDatabaseWithChats({
            characters: [
                { chaId: "character-a", type: "character", name: "Harbor keeper", chats: [] },
                { chaId: "group-1", type: "group", name: "Old party", characters: [], chats: [] },
            ],
        });
        try {
            const archivedActive: ChatHistoryLineageSummary = {
                ...connected,
                characterId: "group-1",
                chatId: "group-chat-active",
                characterName: "Old party",
                chatName: "Campfire",
                state: "active",
            };
            const archivedTrashed: ChatHistoryLineageSummary = {
                ...connected,
                characterId: "group-1",
                chatId: "group-chat-trashed",
                characterName: "Old party",
                chatName: "Ruins",
                state: "trashed",
            };
            mocks.list.mockResolvedValueOnce({
                outcome: "ok",
                value: { lineages: [connected, archivedActive, archivedTrashed], next: null },
            });
            await open();
            expect(row("Arrival").textContent).toContain(labels.states.active);
            expect(row("Campfire").textContent).toContain(labels.states.archivedGroup);
            expect(row("Campfire").textContent).not.toContain(labels.states.active);
            expect(row("Ruins").textContent).toContain(labels.states.archivedGroupTrashed);
        } finally {
            installFlatDatabaseWithChats({ characters: [] });
        }
    });
});

it("mounts up to 100 lineages and navigates loaded windows without fetching them again", async () => {
    const lineages = Array.from({ length: 102 }, (_, index) => ({
        ...connected,
        chatId: `chat-${index}`,
        chatName: `Chat ${index}`,
    }));
    mocks.list.mockImplementation(async ({ cursor = 0 }) => ({
        outcome: "ok",
        value: { lineages: lineages.slice(cursor, cursor + 50), next: cursor < 100 ? cursor + 50 : null },
    }));
    await open();
    for (let page = 0; page < 2; page++) {
        button(labels.loadMore).click();
        await settle();
    }
    expect(shownChats()).toEqual(["Chat 100", "Chat 101"]);
    button(language.listWindow.previous).click();
    await settle();
    expect(shownChats()).toEqual(lineages.slice(0, 100).map(({ chatName }) => chatName));
    button(language.listWindow.next).click();
    await settle();
    expect(shownChats()).toEqual(["Chat 100", "Chat 101"]);
    expect(mocks.list).toHaveBeenCalledTimes(3);
});
