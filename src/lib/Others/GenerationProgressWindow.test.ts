import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { GenerationProgressEntry } from "../../../shared/events.ts";

const mocks = vi.hoisted(() => ({
    openPinnedChat: vi.fn<typeof import("src/ts/globalApi.svelte").openPinnedChat>(),
    authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
}));

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ openPinnedChat: mocks.openPinnedChat }),
);
vi.mock("src/ts/network/generationJobs", async () =>
    (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => "this-tab",
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { language } from "src/lang";
import { keepClear } from "src/ts/gui/keepClear.svelte";
import { replaceConnectedClients } from "src/ts/network/handoff";
import { replaceGenerations, resetGenerationProgress } from "src/ts/process/generationProgress.svelte";
import { selectChat } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { DynamicGUI, gridOpenStore, settingsOpen, sideBarStore } from "src/ts/stores.svelte";
import { gapUnder, mountDraftBox, type Rows } from "src/ts/tests/draftBox";
import { registerRenderedTranslation, resetRenderedTranslations } from "src/ts/translator/translationBusy.svelte";
import { noteTranslationFrame, resetTranslationRuns } from "src/ts/translator/translationRuns.svelte";
import GenerationProgressWindow from "./GenerationProgressWindow.svelte";

const selected: GenerationProgressEntry = {
    jobId: "selected-job",
    characterId: "alice",
    chatId: "selected",
    clientId: "this-tab",
    kind: "send",
    startedAt: 8000,
    at: 10000,
    stage: "memory",
    retry: 2,
};
let target: HTMLElement;
let component: ReturnType<typeof mount>;
const aside = () => target.querySelector("aside");
const rows = () => [...target.querySelectorAll<HTMLButtonElement>("aside button:not([aria-label])")];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(1000);
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1200);
    resetGenerationProgress();
    resetTranslationRuns();
    resetRenderedTranslations();
    replaceConnectedClients([]);
    mocks.openPinnedChat.mockReset();
    mocks.authFetch.mockReset();
    mocks.authFetch.mockResolvedValue(
        new Response(JSON.stringify({ cancelled: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
        }),
    );
    installFlatDatabaseWithChats({
        generationProgressWindow: true,
        characters: [
            {
                chaId: "alice",
                type: "character",
                name: "Alice",
                chats: [{ id: "selected", name: "Current chat", message: [] }],
            },
            {
                chaId: "bob",
                type: "character",
                name: "Bob",
                chats: [{ id: "remote", name: "Other chat", message: [] }],
            },
        ],
    });
    selectCharacter("alice");
    selectChat("alice", "selected");
    target = document.createElement("div");
    document.body.append(target);
    component = mount(GenerationProgressWindow, { target });
    flushSync();
});

afterEach(async () => {
    await unmount(component);
    target.remove();
    resetGenerationProgress();
    resetTranslationRuns();
    resetRenderedTranslations();
    replaceConnectedClients([]);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("stays hidden without listed jobs, for either preview kind, and while the setting is off", () => {
    expect(aside()).toBeNull();
    replaceGenerations([
        { ...selected, kind: "preview" },
        { ...selected, jobId: "prompt-preview", kind: "previewPrompt" },
    ]);
    flushSync();
    expect(aside()).toBeNull();
    replaceGenerations([selected]);
    flushSync();
    expect(aside()).not.toBeNull();
    settings.ui.generationProgressWindow = false;
    flushSync();
    expect(aside()).toBeNull();
});

it("shows selected-chat progress first, names and output when known, and a ticking collapsed pill", async () => {
    const remote: GenerationProgressEntry = {
        ...selected,
        jobId: "remote-job",
        characterId: "bob",
        chatId: "remote",
        clientId: "laptop",
        startedAt: 0,
        output: { tokens: 42, since: 4000, at: 10000, rate: 5.5 },
    };
    const unknown = {
        ...selected,
        jobId: "unknown-job",
        characterId: "missing",
        chatId: "missing",
        clientId: "unlisted-device",
        startedAt: 4000,
    };
    replaceConnectedClients([{ clientId: "laptop", name: "Work laptop", worker: false }]);
    replaceGenerations([unknown, remote, selected, { ...selected, jobId: "preview", kind: "preview" }]);
    flushSync();
    const [currentRow, remoteRow, unknownRow] = rows();
    expect(rows()).toHaveLength(3);
    expect(currentRow.textContent).toContain("Alice");
    expect(currentRow.textContent).toContain("Current chat");
    expect(currentRow.textContent).toContain(language.serverJob.stopOther.stages.memory);
    expect(currentRow.textContent).toContain(language.serverJob.retried.replace("{count}", "2"));
    expect(currentRow.textContent).toContain("0:02");
    expect(currentRow.textContent).not.toMatch(/≈|tokens/);
    expect(currentRow.textContent).not.toContain(language.generationProgress.anotherDevice);
    expect(remoteRow.textContent).toContain("Bob");
    expect(remoteRow.textContent).toContain("Other chat");
    expect(remoteRow.textContent).toContain("Work laptop");
    expect(remoteRow.textContent).toContain("≈42 tokens");
    expect(remoteRow.textContent).toContain("5.5 tokens/s");
    expect(remoteRow.textContent).toContain("(avg 7.0)");
    expect(unknownRow.textContent).toContain(language.generationProgress.character);
    expect(unknownRow.textContent).toContain(language.generationProgress.chat);
    expect(unknownRow.textContent).toContain(language.generationProgress.anotherDevice);
    expect(aside()?.querySelector(`[aria-label="${language.serverJob.stopOther.label}"]`)).toBeNull();

    settingsOpen.set(true);
    gridOpenStore.set(true);
    sideBarStore.set(true);
    DynamicGUI.set(true);
    mocks.openPinnedChat.mockImplementationOnce((_ref, reset) => reset?.());
    remoteRow.click();
    expect(mocks.openPinnedChat.mock.calls[0][0]).toEqual({ chaId: "bob", chatId: "remote" });
    expect(get(settingsOpen)).toBe(false);
    expect(get(gridOpenStore)).toBe(false);
    expect(get(sideBarStore)).toBe(false);
    DynamicGUI.set(false);
    await vi.advanceTimersByTimeAsync(1000);
    flushSync();
    expect(currentRow.textContent).toContain("0:03");
    target.querySelector<HTMLButtonElement>(`[aria-label="${language.generationProgress.collapse}"]`)!.click();
    flushSync();
    const pill = target.querySelector<HTMLButtonElement>(`[aria-label="${language.generationProgress.expand}"]`)!;
    expect(pill.textContent).toContain(language.generationProgress.jobs.replace("{count}", "3"));
    expect(pill.textContent).toContain("0:03");
    expect(rows()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    flushSync();
    expect(pill.textContent).toContain("0:04");
    pill.click();
    flushSync();
    expect(rows()).toHaveLength(3);
});

it("defaults to bottom-right, follows progressIndicatorPosition, and stacks away from the memory pill", async () => {
    replaceGenerations([selected]);
    flushSync();
    expect(aside()?.dataset.progressPosition).toBe("bottom-right");
    expect(aside()?.style.bottom).toBe("calc(0px + 0.75rem)");
    expect(aside()?.className).toContain("right-4");

    settings.ui.progressIndicatorPosition = "bottom-left";
    flushSync();
    expect(aside()?.dataset.progressPosition).toBe("bottom-left");
    expect(aside()?.className).toContain("bottom-20");
    expect(aside()?.className).toContain("left-4");
    expect(aside()?.style.bottom).toBe("");

    settings.ui.progressIndicatorPosition = "top-right";
    flushSync();
    expect(aside()?.dataset.progressPosition).toBe("top-right");
    expect(aside()?.className).toContain("top-4");
    expect(aside()?.className).toContain("right-4");
    expect(aside()?.style.bottom).toBe("");

    await unmount(component);
    settings.ui.progressIndicatorPosition = "bottom-left";
    component = mount(GenerationProgressWindow, { target, props: { memoryProgressShown: true } });
    flushSync();
    expect(aside()?.className).toContain("bottom-[8.5rem]");
    expect(aside()?.className).toContain("left-4");

    settings.ui.progressIndicatorPosition = "top-right";
    flushSync();
    expect(aside()?.className).toContain("top-[4.5rem]");
    expect(aside()?.className).toContain("right-4");
});

it("stands above the message box at the lower right, with a list that stays on the screen", async () => {
    const message = document.body.insertBefore(document.createElement("div"), target);
    message.id = "message";
    const removeMessage = keepClear(message) as () => void;
    onTestFinished(() => {
        removeMessage();
        message.remove();
    });
    replaceGenerations([selected]);
    const rows: Rows = { "#message": [740, 800], aside: 120 };
    await mountDraftBox(rows);
    const list = () => aside()!.querySelector<HTMLElement>(".overflow-y-auto")!.style.maxHeight;
    expect([gapUnder(aside()!), list()]).toEqual([60, "min(24rem, 740px - 4.25rem)"]);
    rows["#message"] = [600, 800];
    message.dispatchEvent(new Event("scroll"));
    flushSync();
    expect([gapUnder(aside()!), list()]).toEqual([200, "min(24rem, 600px - 4.25rem)"]);
    settings.ui.progressIndicatorPosition = "top-right";
    flushSync();
    expect(list()).toBe("");
});

it("measures the message box only while it is shown at the lower right", () => {
    const message = document.body.insertBefore(document.createElement("div"), target);
    const removeMessage = keepClear(message) as () => void;
    onTestFinished(() => {
        removeMessage();
        message.remove();
    });
    const measured = vi.spyOn(message, "getBoundingClientRect");
    const scroll = () => {
        flushSync();
        measured.mockClear();
        message.dispatchEvent(new Event("scroll"));
        return measured.mock.calls.length;
    };
    expect(scroll()).toBe(0);
    replaceGenerations([selected]);
    expect(scroll()).toBe(1);
    settings.ui.progressIndicatorPosition = "bottom-left";
    expect(scroll()).toBe(0);
    settings.ui.progressIndicatorPosition = "bottom-right";
    expect(scroll()).toBe(1);
    resetGenerationProgress();
    expect(scroll()).toBe(0);
});

it("keeps the box of unsaved editor drafts off the window, except on the left", async () => {
    replaceGenerations([selected]);
    const box = await mountDraftBox({ aside: [680, 760] });
    expect(box()).toBe(120);
    settings.ui.progressIndicatorPosition = "bottom-left";
    expect(box()).toBe(0);
});

it("lists active stored and rendered translations alongside generations, with Cancel on stored translations", async () => {
    vi.setSystemTime(100_000);
    noteTranslationFrame({
        state: "running",
        runId: "tr-remote",
        characterId: "bob",
        chatId: "remote",
        messageId: "m-remote",
        startedAt: 1_000,
        at: 13_000,
        part: { index: 2, total: 6 },
        retry: 1,
    });
    const cleanupRendered = registerRenderedTranslation({
        id: "rendered-1",
        characterId: "alice",
        chatId: "selected",
        messageId: "m-local",
        startedAt: 95_000,
    });
    flushSync();

    expect(aside()).not.toBeNull();
    expect(rows()).toHaveLength(2);
    // Selected chat's rendered translation sorts before another chat's stored translation.
    const [renderedRow, storedRow] = rows();
    expect(renderedRow.textContent).toContain("Alice");
    expect(renderedRow.textContent).toContain("Current chat");
    expect(renderedRow.textContent).toContain(language.translationStatus.running);
    expect(renderedRow.textContent).toContain("0:05");
    expect(renderedRow.closest("[data-progress-kind]")?.querySelector("[data-translation-cancel]")).toBeNull();

    expect(storedRow.textContent).toContain("Bob");
    expect(storedRow.textContent).toContain("Other chat");
    expect(storedRow.textContent).toContain(language.translationStatus.running);
    expect(storedRow.textContent).toContain("2/6");
    expect(storedRow.textContent).toContain("0:12");
    expect(storedRow.textContent).toContain(language.serverJob.retried.replace("{count}", "1"));

    // Clicking the stored translation row opens its chat; clicking Cancel sends DELETE without opening.
    storedRow.click();
    expect(mocks.openPinnedChat).toHaveBeenCalledTimes(1);
    expect(mocks.openPinnedChat.mock.calls[0][0]).toEqual({ chaId: "bob", chatId: "remote" });

    const cancelButton = target.querySelector<HTMLButtonElement>("[data-translation-cancel]")!;
    expect(cancelButton).not.toBeNull();
    cancelButton.click();
    await vi.waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(1));
    expect(mocks.authFetch.mock.calls[0][0]).toBe("/api/translate/message/bob/remote/m-remote");
    expect(mocks.authFetch.mock.calls[0][1]?.method).toBe("DELETE");
    expect(mocks.openPinnedChat).toHaveBeenCalledTimes(1);

    // Ticking updates elapsed time and collapsed pill shows total count and first item's elapsed time.
    await vi.advanceTimersByTimeAsync(2_000);
    flushSync();
    expect(renderedRow.textContent).toContain("0:07");
    expect(storedRow.textContent).toContain("0:14");
    target.querySelector<HTMLButtonElement>(`[aria-label="${language.generationProgress.collapse}"]`)!.click();
    flushSync();
    const pill = target.querySelector<HTMLButtonElement>(`[aria-label="${language.generationProgress.expand}"]`)!;
    expect(pill.textContent).toContain(language.generationProgress.jobs.replace("{count}", "2"));
    expect(pill.textContent).toContain("0:07");

    cleanupRendered();
    noteTranslationFrame({
        state: "ended",
        runId: "tr-remote",
        characterId: "bob",
        chatId: "remote",
        messageId: "m-remote",
        outcome: "cancelled",
    });
    flushSync();
    expect(aside()).toBeNull();
});
