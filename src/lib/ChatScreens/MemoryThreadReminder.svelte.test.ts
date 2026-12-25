// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { resetChatStatusForTests } from "src/ts/process/chatStatus.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { noteMemoryTaskFrame, resetMemoryTasks } from "src/ts/process/memoryTasks.svelte";
import { takeMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import { findChat, forgetCharacter, patchMessage, seedChats, selectChat } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { authFetch } from "src/ts/storage/serverAuth";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { alertStore, hypaV3ModalOpen } from "src/ts/stores.svelte";
import { mountDraftBox } from "src/ts/tests/draftBox";
import type { ContextReport } from "../../../shared/contextReport.ts";
import type { MemoryThread } from "../../../shared/structuredMemory.ts";
import MemoryThreadReminder from "./MemoryThreadReminder.svelte";

vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);

const ref = { chaId: "c", chatId: "k" };
const threadsPath = (ids = "key") => `/api/memory/structured/c/k/threads?${new URLSearchParams({ ids })}`;
const editsPath = "/api/memory/structured/c/k/edits";
const fetch = vi.mocked(authFetch);
const labels = language.structuredMemory.threads;
const key: MemoryThread = { id: "key", title: "Find the brass key", who: [], state: "progress" };
const map: MemoryThread = { id: "map", title: "Mend the torn map", who: [], state: "partial" };
const from = "latest-eligible";
let target: HTMLElement;
let instance: ReturnType<typeof mount>;

class TrackedDisabledMessage {
    role: "user" | "char";
    data: string;
    chatId: string;
    constructor(
        entry: { role: "user" | "char"; data: string; chatId: string; disabled?: boolean | "allBefore" },
        onReadDisabled: () => void,
    ) {
        this.role = entry.role;
        this.data = entry.data;
        this.chatId = entry.chatId;
        let disabled = entry.disabled;
        Object.defineProperty(this, "disabled", {
            configurable: true,
            enumerable: true,
            get() {
                onReadDisabled();
                return disabled;
            },
            set(next: boolean | "allBefore" | undefined) {
                disabled = next;
            },
        });
    }
}

function report(ids: string[], quietTotal = ids.length): ContextReport {
    return {
        v: 1,
        maxContext: 1000,
        maxResponse: 100,
        input: 250,
        sections: [],
        adjustment: 250,
        attributionExact: true,
        history: { total: 1, kept: 1, totalUser: 1, keptUser: 1, droppedTokens: 0 },
        lore: { budgetUsed: 0, budget: 0, rejectedCount: 0, rejectedTokens: 0, active: 0 },
        tokenScope: "scope",
        historyDigest: "digest",
        memory: {
            kind: "structuredMemory",
            tokens: 0,
            coverage: "covered",
            quietThreads: ids.map((id, i) => ({ id, turns: 30 - i })),
            quietTotal,
        },
    };
}

function render(ids = ["key"], total = ids.length) {
    const chat = {
        id: ref.chatId,
        name: "Quest",
        note: "",
        localLore: [],
        memoryMode: "structuredMemory",
        memoryEnabled: true,
        message: [
            { role: "char", data: "The last reply", chatId: "reply", generationInfo: { context: report(ids, total) } },
            { role: "user", data: "After the report", chatId: from },
            { role: "char", data: "Excluded from history", chatId: "skipped", disabled: true },
        ],
    };
    installFlatDatabaseWithChats({ characters: [{ chaId: ref.chaId, type: "character", name: "C", chats: [chat] }] });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(MemoryThreadReminder, { target, props: { chatRef: ref, height: "44px" } });
    flushSync();
}

const threadRead = (threads: MemoryThread[], revision = "read-r1") => Response.json({ revision, threads, next: null });
const saved = (data: MemoryThread, revision = "edit-r2") => Response.json({ revision, kind: "threads", data });

function holdResponse() {
    let answer!: (response: Response) => void;
    const promise = new Promise<Response>((resolve) => {
        answer = resolve;
    });
    fetch.mockReturnValueOnce(promise);
    return answer;
}

const paths = () => fetch.mock.calls.map(([path]) => path);
const sentEdits = () =>
    fetch.mock.calls
        .filter(([path]) => path === editsPath)
        .map(([, init]) => ({ method: init?.method, ...JSON.parse(String(init?.body)) }));
const chip = () => target.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const rows = () => [...dialog()!.querySelectorAll<HTMLElement>("[data-quiet-thread]")];
const rowIds = () => rows().map((row) => row.dataset.quietThread);
function button(label: string, within: HTMLElement = dialog()!) {
    const found = [...within.querySelectorAll("button")].find((node) => node.textContent.trim() === label);
    expect(found, label).toBeDefined();
    return found!;
}

async function settle() {
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}
async function open() {
    const trigger = chip()!;
    // happy-dom has no layout. Give the trigger an on-screen rectangle.
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(300, 400, 45, 20));
    trigger.click();
    await settle();
}

beforeEach(() => {
    vi.useFakeTimers();
    fetch.mockReset();
    resetChatStatusForTests();
    hypaV3ModalOpen.set(false);
    takeMemoryPanelTarget(null);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    // Reinstalling the same chat leaves a prior message edit queued, which blocks window reads.
    forgetCharacter(ref.chaId, { discard: true });
    resetMemoryTasks();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it("closes on an older window and only anchors Still going at the restored tail", async () => {
    render();
    const fixture = chatWindowFixture(ref);
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const still = button(labels.still);
    await fixture.page(0, 1);
    await settle();
    expect(dialog()).toBeNull();
    expect(chip()).toBeNull();
    still.click();
    await settle();
    expect(sentEdits()).toEqual([]);

    await fixture.page(0, 3);
    await settle();
    fetch.mockResolvedValueOnce(threadRead([key], "fresh"));
    await open();
    fetch.mockResolvedValueOnce(saved({ ...key, reminder: { from } }));
    button(labels.still).click();
    await settle();
    expect(sentEdits()).toEqual([
        { method: "POST", revision: "fresh", edit: { kind: "thread", threadId: "key", reminder: { from } } },
    ]);
});

it("counts listed threads and reads their current titles, states and quiet turns on opening", async () => {
    render([]);
    expect(chip()).toBeNull();
    patchMessage(ref, "reply", { generationInfo: { context: report(["map", "ended", "key"]) } });
    await settle();
    expect(chip()?.textContent.trim()).toBe("3");
    expect(chip()?.getAttribute("aria-label")).toBe(labels.reminder.count(3));
    expect(paths()).toEqual([]);

    const answer = holdResponse();
    await open();
    expect(dialog()).not.toBeNull();
    expect(target.contains(dialog())).toBe(false);
    expect(dialog()!.textContent).toContain(language.structuredMemory.panel.loading);
    expect(button("Ask for suggestions").disabled).toBe(true);
    answer(
        threadRead([
            key,
            { ...key, id: "ended", title: "Deliver the letter", state: "done" },
            map,
            { ...key, id: "unlisted", title: "Cross the river" },
        ]),
    );
    await settle();

    expect(fetch.mock.calls.map(([url, init]) => [init?.method ?? "GET", url])).toEqual([
        ["GET", threadsPath("map,ended,key")],
    ]);
    expect(chip()?.textContent.trim()).toBe("2");
    expect(rowIds()).toEqual(["map", "key"]);
    const [first, second] = rows();
    expect(first.textContent).toContain("Mend the torn map");
    expect(first.textContent).toContain(labels.states.partial);
    expect(first.textContent).toContain(labels.quietFor(30));
    expect(second.textContent).toContain("Find the brass key");
    expect(second.textContent).toContain(labels.states.progress);
    expect(second.textContent).toContain(labels.quietFor(28));
});

it("keeps the empty popover open when the read finds the last thread ended", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([{ ...key, state: "done" }]));
    await open();
    expect(rowIds()).toEqual([]);
    expect(dialog()!.textContent).toMatch(/no quiet threads left/i);
    expect(chip()?.textContent.trim()).toBe("0");
    chip()!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(chip()).toBeNull();
});

it("shows the failed read in place of rows and disables suggestions", async () => {
    render();
    fetch.mockResolvedValueOnce(Response.json({ error: "Thread storage offline" }, { status: 503 }));
    await open();
    expect(dialog()?.textContent).toContain(language.structuredMemory.panel.readFailed("Thread storage offline"));
    expect(rowIds()).toEqual([]);
    expect(button("Ask for suggestions").disabled).toBe(true);
});

it.each([
    { label: labels.done, change: { state: "done", reminder: { from } } },
    { label: labels.cancel, change: { state: "cancelled", reminder: { from } } },
    { label: labels.states.paused, change: { state: "paused", reminder: { from } } },
    { label: labels.still, change: { reminder: { from } } },
    { label: labels.never, change: { reminder: "never" } },
] as const)("pressing $label sends its edit and removes the answered row", async ({ label, change }) => {
    render(["map", "key"]);
    fetch.mockResolvedValueOnce(threadRead([key, map]));
    await open();
    fetch.mockResolvedValueOnce(saved({ ...key, ...change }));
    button(label, rows()[1]).click();
    await settle();
    expect(sentEdits()).toEqual([
        { method: "POST", revision: "read-r1", edit: { kind: "thread", threadId: "key", ...change } },
    ]);
    expect(rowIds()).toEqual(["map"]);
    expect(chip()?.textContent.trim()).toBe("1");
});

it("keeps focus on the popover while the focused row is saved and removed", async () => {
    render(["key", "map"]);
    fetch.mockResolvedValueOnce(threadRead([map, key]));
    await open();
    const answer = holdResponse();
    const done = button("Done", rows()[0]);
    done.focus();
    expect(document.activeElement).toBe(done);
    done.click();
    await settle();
    expect(dialog()?.matches(":focus")).toBe(true);
    expect(rowIds()).toEqual(["key", "map"]);
    for (const row of rows()) expect(row.querySelector("button:enabled")).toBeNull();

    answer(saved({ ...key, state: "done", reminder: { from } }));
    await settle();
    expect(rowIds()).toEqual(["map"]);
    expect(dialog()?.matches(":focus")).toBe(true);
    expect(button("Done", rows()[0]).disabled).toBe(false);
});

it("disables Ask for suggestions and row actions during a local send", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const release = beginLocalSend(ref)!;
    try {
        flushSync();
        expect(rowIds()).toEqual([key.id]);
        expect(rows()[0].querySelector("button:enabled")).toBeNull();
        expect(button("Ask for suggestions").disabled).toBe(true);
    } finally {
        release();
    }
});

async function openStoppedRebuild() {
    render();
    fetch.mockResolvedValueOnce(
        Response.json({
            revision: "read-r1",
            threads: [key],
            next: null,
            rebuild: { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" },
        }),
    );
    await open();

    expect(paths()).toEqual([threadsPath()]);
    expect(rowIds()).toEqual([key.id]);
    expect(button(labels.done, rows()[0]).disabled).toBe(true);
    expect([...rows()[0].querySelectorAll("button")].every((action) => action.disabled)).toBe(true);
    expect(button(labels.reminder.suggestions).disabled).toBe(true);
    expect(dialog()?.textContent).toContain(language.structuredMemory.rebuild.readOnly.rebuild);
}

it("disables reminder writes for a stopped rebuild and can still open the memory panel", async () => {
    await openStoppedRebuild();
    const panel = button("Open memory panel");
    expect(panel.disabled).toBe(false);
    panel.click();
    expect(get(hypaV3ModalOpen)).toBe(true);
    expect(takeMemoryPanelTarget(ref)).toEqual({ tab: "threads", view: "quiet" });
});

it("refreshes a stopped rebuild in the open popover when a task ends at the same revision", async () => {
    const chatRevision = "00000000-0000-4000-8000-000000000001:1:1";
    const chat = { characterId: ref.chaId, chatId: ref.chatId };
    seedChats([{ characterId: ref.chaId, id: ref.chatId, revision: chatRevision }], []);
    await openStoppedRebuild();
    const task = { kind: "structuredMemory", taskId: "run", total: 5 };
    noteMemoryTaskFrame({ ...chat, status: { ...task, state: "running", done: 1 } });
    await settle();
    expect(paths()).toEqual([threadsPath()]);

    const answer = holdResponse();
    try {
        noteMemoryTaskFrame({ ...chat, status: { ...task, state: "done", done: 5, terminalRevision: chatRevision } });
        await settle();
        expect(fetch.mock.calls.map(([path, init]) => [init?.method ?? "GET", path])).toEqual([
            ["GET", threadsPath()],
            ["GET", threadsPath()],
        ]);
        expect(dialog()?.querySelector("[data-quiet-thread] button:enabled")).toBeNull();
        expect(button(labels.reminder.suggestions).disabled).toBe(true);
    } finally {
        // The memory revision and quiet report are unchanged. Only the rebuild marker has gone.
        answer(threadRead([key]));
        await settle();
    }
    expect(dialog()?.textContent).not.toContain(language.structuredMemory.rebuild.readOnly.rebuild);
    expect(rowIds()).toEqual([key.id]);
    expect(button(labels.done, rows()[0]).disabled).toBe(false);
    expect(rows()[0].querySelector("button:disabled")).toBeNull();
    expect(button(labels.reminder.suggestions).disabled).toBe(false);
});

it("keeps the popover open when Ask for suggestions is clicked during a local send", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const release = beginLocalSend(ref)!;
    try {
        flushSync();
        button("Ask for suggestions").click();
        await settle();

        expect(get(alertStore)).toMatchObject({ type: "none" });
        expect(dialog()).not.toBeNull();
        expect(get(hypaV3ModalOpen)).toBe(false);
        expect(paths()).toEqual([threadsPath()]);
    } finally {
        release();
        alertStore.answer("");
    }
});

it("disables Ask for suggestions and row actions while a row edit awaits its response", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const answer = holdResponse();
    try {
        button("Done", rows()[0]).click();
        await settle();
        expect(paths()).toEqual([threadsPath(), editsPath]);
        expect(rowIds()).toEqual([key.id]);
        expect(rows()[0].querySelector("button:enabled")).toBeNull();
        expect(button("Ask for suggestions").disabled).toBe(true);
    } finally {
        answer(saved({ ...key, state: "done", reminder: { from } }));
        await settle();
    }
});

it("shows an edit refusal and rereads the current thread", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    fetch.mockResolvedValueOnce(Response.json({ reason: "changed" }, { status: 409 }));
    fetch.mockResolvedValueOnce(threadRead([{ ...key, title: "Return the brass key" }], "reread-r3"));
    button("Done", rows()[0]).click();
    await settle();
    try {
        expect(get(alertStore)).toMatchObject({
            type: "error",
            msg: language.structuredMemory.panel.readRefused.changed,
        });
        expect(paths()).toEqual([threadsPath(), editsPath, threadsPath()]);
        // The alert receives pointer and focus events outside the popover.
        const dismiss = document.createElement("button");
        document.body.append(dismiss);
        dismiss.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        dismiss.focus();
        await settle();
        expect(rows()[0].textContent).toContain("Return the brass key");
    } finally {
        alertStore.answer("");
    }
});

it("keeps the box of unsaved editor drafts off the open popover", async () => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const box = await mountDraftBox({ "[role=dialog]": [300, 760] });
    expect(box()).toBe(500);
});

it("closes on Escape or an outside press and returns focus to the chip on Escape", async () => {
    render();
    fetch.mockImplementation(async () => threadRead([key]));
    await open();
    expect(dialog()?.matches(":focus")).toBe(true);
    dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();
    expect(dialog()).toBeNull();
    expect(chip()?.matches(":focus")).toBe(true);

    await open();
    expect(dialog()).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(dialog()).toBeNull();
});

it("lists twenty of twenty-one quiet threads and retires the chip after all twenty are answered", async () => {
    const records = Array.from({ length: 21 }, (_, i) => ({ ...key, id: `quest-${i + 1}`, title: `Quest ${i + 1}` }));
    const listed = records.slice(0, 20);
    render(
        listed.map(({ id }) => id),
        21,
    );
    fetch.mockResolvedValueOnce(threadRead(listed, "r0"));
    await open();
    expect(paths()).toEqual([threadsPath(listed.map(({ id }) => id).join(","))]);
    expect(chip()?.textContent.trim()).toBe("20");
    expect(rowIds()).toEqual(listed.map(({ id }) => id));
    expect(dialog()?.textContent).toContain(labels.reminder.unlisted(1));

    for (const [index, record] of listed.entries()) {
        fetch.mockResolvedValueOnce(saved({ ...record, state: "done", reminder: { from } }, `r${index + 1}`));
        button("Done", rows()[0]).click();
        await settle();
    }
    expect(sentEdits().map(({ revision, edit }) => [revision, edit.threadId])).toEqual(
        listed.map(({ id }, i) => [`r${i}`, id]),
    );
    expect(rowIds()).toEqual([]);
    expect(dialog()!.textContent).toMatch(/no quiet threads left/i);
    expect(button("Ask for suggestions").disabled).toBe(true);
    chip()!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(chip()).toBeNull();
});

it.each([
    { label: "Ask for suggestions", target: { tab: "threads", view: "quiet", review: true } },
    { label: "Open memory panel", target: { tab: "threads", view: "quiet" } },
])("$label queues its destination before the memory panel opens", async ({ label, target: destination }) => {
    render();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    const destinations: ReturnType<typeof takeMemoryPanelTarget>[] = [];
    const stop = hypaV3ModalOpen.subscribe((visible) => {
        if (visible) destinations.push(takeMemoryPanelTarget(ref));
    });
    try {
        button(label).click();
        await settle();
        expect(destinations).toEqual([destination]);
        expect(dialog()).toBeNull();
    } finally {
        stop();
    }
});

it.each([
    {
        name: "omits reminder source when the latest history marker is allBefore",
        extra: [
            { role: "char" as const, data: "Reset", chatId: "reset", disabled: "allBefore" as const },
            { role: "user" as const, data: "Skipped tail", chatId: "tail", disabled: true },
        ],
    },
    {
        name: "omits reminder source instead of falling back when the latest eligible message has an invalid id",
        extra: [
            { role: "user" as const, data: "Invalid id", chatId: ".." },
            { role: "char" as const, data: "Skipped tail", chatId: "tail", disabled: true },
        ],
    },
])("$name", async ({ extra }) => {
    const chat = {
        id: ref.chatId,
        name: "Quest",
        note: "",
        localLore: [],
        memoryMode: "structuredMemory",
        memoryEnabled: true,
        message: [
            {
                role: "char" as const,
                data: "The last reply",
                chatId: "reply",
                generationInfo: { context: report(["key"]) },
            },
            { role: "user" as const, data: "Valid earlier message", chatId: from },
            ...extra,
        ],
    };
    installFlatDatabaseWithChats({ characters: [{ chaId: ref.chaId, type: "character", name: "C", chats: [chat] }] });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    instance = mount(MemoryThreadReminder, { target, props: { chatRef: ref, height: "44px" } });
    flushSync();

    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    expect(dialog()!.querySelector(".thread-still-going")).toBeNull();

    fetch.mockResolvedValueOnce(saved({ ...key, state: "done" }));
    button(labels.done, rows()[0]).click();
    await settle();
    expect(sentEdits()).toEqual([
        { method: "POST", revision: "read-r1", edit: { kind: "thread", threadId: "key", state: "done" } },
    ]);
});

it("stops scanning backward once it finds the latest eligible message", async () => {
    const chat = {
        id: ref.chatId,
        name: "Quest",
        note: "",
        localLore: [],
        memoryMode: "structuredMemory",
        memoryEnabled: true,
        message: [
            { role: "user" as const, data: "Older 1", chatId: "old-1" },
            { role: "char" as const, data: "Older 2", chatId: "old-2" },
            {
                role: "char" as const,
                data: "The last reply",
                chatId: "reply",
                generationInfo: { context: report(["key"]) },
            },
            { role: "user" as const, data: "After the report", chatId: from },
            { role: "char" as const, data: "Excluded tail", chatId: "skipped", disabled: true },
        ],
    };
    installFlatDatabaseWithChats({ characters: [{ chaId: ref.chaId, type: "character", name: "C", chats: [chat] }] });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    const liveMessages = findChat(ref)!.message as unknown as unknown[];
    let olderDisabledReads = 0;
    for (const index of [0, 1]) {
        liveMessages[index] = new TrackedDisabledMessage(chat.message[index], () => {
            olderDisabledReads++;
        });
    }

    instance = mount(MemoryThreadReminder, { target, props: { chatRef: ref, height: "44px" } });
    flushSync();
    fetch.mockResolvedValueOnce(threadRead([key]));
    await open();
    fetch.mockResolvedValueOnce(saved({ ...key, state: "done", reminder: { from } }));
    button(labels.done, rows()[0]).click();
    await settle();

    expect(olderDisabledReads).toBe(0);
    expect(sentEdits()).toEqual([
        {
            method: "POST",
            revision: "read-r1",
            edit: { kind: "thread", threadId: "key", state: "done", reminder: { from } },
        },
    ]);
});
