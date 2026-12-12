// @vitest-environment happy-dom
import { expectNoChatWork } from "src/ts/storage/tests/expectNoChatWork";
import { flushSync, unmount } from "svelte";
import { expect, it, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import { language } from "src/lang";
import {
    findChat,
    loadChat,
    seedChats,
    selectChat,
    setChatMeta,
    patchMessage,
    takeChatWork,
    ackChatWork,
} from "src/ts/storage/chatStore.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { noteRemoteCharacterVersion, resetCharacterVersions } from "src/ts/storage/characterVersions.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { chatStatusKey } from "src/ts/process/chatStatus.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { noteGenerationFrame } from "src/ts/process/generationProgress.svelte";
import { followedJobs } from "src/ts/process/serverCommands";
import { noteMemoryTaskFrame, resetMemoryTasks } from "src/ts/process/memoryTasks.svelte";
import { abandonStructuredMemoryRebuild } from "src/ts/process/structuredMemory.svelte";
import { alertConfirm, alertError, alertToast } from "src/ts/alert";
import {
    ADOPTED_WRITER_RUN,
    sealHypaV3Data,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryFlushResult,
} from "../../../../shared/structuredMemory.ts";
import {
    choosePageView,
    chooseTab,
    chooseTimelineView,
    click,
    deferred,
    epoch,
    expandStatusRows,
    install,
    instance,
    logRound,
    mountedPanel,
    open,
    press,
    previewAnswer,
    query,
    reads,
    ref,
    releases,
    revision,
    serveAdoptionContents,
    serveAnchoredEvent,
    serveMemory,
    serveResponseAt,
    settle,
    setupStructuredMemoryPanel,
    target,
    typePageField,
    typeSection,
} from "./tests/panelHarness";

const io = vi.hoisted(() => ({
    selectSingleFileHandle: vi.fn<typeof import("src/ts/util").selectSingleFileHandle>(),
    runServerJob: vi.fn<typeof import("src/ts/process/serverCommands").runServerJob>(),
    authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
    downloadFile: vi.fn<typeof import("src/ts/globalApi.svelte").downloadFile>(),
}));
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFileHandle: io.selectSingleFileHandle,
}));
vi.mock("src/ts/process/serverCommands", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/process/serverCommands")>()),
    runServerJob: io.runServerJob,
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: io.authFetch }),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ downloadFile: io.downloadFile }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupStructuredMemoryPanel(io);

const heldSummaries = () => ({
    summaries: [{ text: "The gate opened.", chatMemos: ["u0", "a0"], isImportant: true }],
});
function holdHypaV3Data(hypaV3Data: Chat["hypaV3Data"]) {
    install(undefined, hypaV3Data);
    flushSync();
}

function serveRebuildContents() {
    const state: StructuredMemoryContentsAnswer = {
        revision: "r1",
        pages: [],
        trash: [],
        events: [],
        threads: [],
        facts: [],
        runs: [],
        adoption: { adoptable: 0, declined: false, resettable: false },
        rebuild: null,
        recordedLanguage: "English",
        health: {
            paused: false,
            lastRunFailed: false,
            storedStale: 0,
            pendingRepairs: 0,
            unsupportedSections: 0,
            overBudgetSections: 0,
        },
        unsupportedPages: [],
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") return Response.json(state);
        if (url.includes("/cost?")) return Response.json({ calls: 1, messages: 2, estimatedTokens: 1700 });
        if (url === "/api/memory/tasks/c/k" && init?.method === "DELETE") return Response.json({ cancelled: true });
        if (url.endsWith("/rebuild/abandon")) {
            state.rebuild = null;
            return Response.json({ revision: "r1", abandoned: true });
        }
        return fetch(url, init, options);
    });
    return state;
}

it("sends the rebuild identity captured before confirmation and refreshes after a conflict", async () => {
    const state = serveRebuildContents();
    state.rebuild = { runId: "first", mode: "rebuild", done: 1, total: 3, resumable: true };
    const replacement = { runId: "replacement", mode: "rebuild" as const, done: 2, total: 5, resumable: true };
    serveResponseAt("/api/memory/structured/c/k/rebuild/abandon", () => {
        state.rebuild = { ...replacement, done: 3 };
        return Response.json({ reason: "changed" }, { status: 409 });
    });

    await open();
    const progress = () => query("[data-memory-rebuild-progress]")?.textContent;
    expect(progress()).toBe(language.structuredMemory.rebuild.progress(1, 3));
    const confirmation = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
    press("[data-memory-rebuild-abandon]");
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.rebuild.abandonConfirm.rebuild);

    state.rebuild = replacement;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(progress()).toBe(language.structuredMemory.rebuild.progress(2, 5));
    expect(reads("rebuild/abandon")).toHaveLength(0);

    confirmation.resolve(true);
    await settle();

    expect(reads("rebuild/abandon").map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ runId: "first" }]);
    expect(progress()).toBe(language.structuredMemory.rebuild.progress(3, 5));
    expect(alertToast).not.toHaveBeenCalled();
});

it("shows only the first of two status rows until the count is expanded and removes the hidden status on collapse", async () => {
    serveAdoptionContents();
    await open();

    expect(query("[data-memory-adopt]")).not.toBeNull();
    expect(query("[data-memory-writer-line]")).toBeNull();
    expect(document.querySelector("[data-memory-writer-line] [role=status]")).toBeNull();
    expect(query("[data-memory-status-more]")?.textContent?.trim()).toBe(language.structuredMemory.panel.statusMore(1));
    expect(query("[data-memory-status-more]")?.getAttribute("aria-expanded")).toBe("false");

    await expandStatusRows();
    const writer = query("[data-memory-writer-line]");
    const status = writer?.querySelector('[role="status"]');
    expect(writer?.dataset.memoryWriterLine).toBe("notAutomatic");
    expect(status).not.toBeNull();
    expect(document.contains(status!)).toBe(true);
    expect(query("[data-memory-adopt]")?.nextElementSibling).toBe(query("[data-memory-status-more]"));
    expect(query("[data-memory-status-more]")?.nextElementSibling).toBe(writer);
    expect(query("[data-memory-status-more]")?.getAttribute("aria-expanded")).toBe("true");
    expect(query("[data-memory-status-more]")?.textContent?.trim()).toBe(language.structuredMemory.panel.statusHide(1));

    click("[data-memory-status-more]");
    await settle();
    expect(query("[data-memory-status-more]")?.getAttribute("aria-expanded")).toBe("false");
    expect(query("[data-memory-status-more]")?.textContent?.trim()).toBe(language.structuredMemory.panel.statusMore(1));
    expect(query("[data-memory-adopt]")).not.toBeNull();
    expect(query("[data-memory-writer-line]")).toBeNull();
    expect(document.contains(status!)).toBe(false);
    expect(document.querySelector("[data-memory-writer-line] [role=status]")).toBeNull();
});

it("keeps a rebuild run directly below a contents failure and counts the read-only row and pending updates as hidden", async () => {
    const contents = serveRebuildContents();
    contents.recordedLanguage = null;
    contents.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" };
    (contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">).pendingPatches = 3;
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    await open();

    serveResponseAt("/api/memory/structured/c/k", () => new Response(null, { status: 503 }));
    click("[data-memory-panel-refresh]");
    await settle();

    const failure = query("[data-memory-panel-read-failure]");
    const run = query("[data-memory-rebuild]");
    expect(failure).not.toBeNull();
    expect(failure?.nextElementSibling).toBe(run);
    expect(run?.nextElementSibling).toBe(query("[data-memory-status-more]"));
    expect(query("[data-memory-rebuild-progress]")?.textContent).toBe(language.structuredMemory.rebuild.progress(1, 5));
    expect(query("[data-memory-rebuild-stop]")).not.toBeNull();
    for (const action of ["resume", "abandon"]) {
        expect(query(`[data-memory-rebuild-${action}]`)?.closest("button")?.disabled).toBe(false);
    }
    expect(query("[data-memory-status-more]")?.textContent?.trim()).toBe(language.structuredMemory.panel.statusMore(2));
    expect(query("[data-memory-status-more]")?.getAttribute("aria-expanded")).toBe("false");
    expect(query("[data-memory-panel-read-only]")).toBeNull();
    expect(query("[data-memory-pending-patches]")).toBeNull();
    expect(query("[data-memory-writer-line]")).toBeNull();

    await expandStatusRows();
    const readOnly = query("[data-memory-panel-read-only]");
    const pending = query("[data-memory-pending-patches]");
    expect(readOnly?.textContent?.trim()).toBe(language.structuredMemory.rebuild.readOnly.rebuild);
    expect(query("[data-memory-status-more]")?.nextElementSibling).toBe(readOnly?.parentElement);
    expect(readOnly?.parentElement?.nextElementSibling).toBe(pending);
    expect(pending?.textContent).toContain(language.structuredMemory.flush.pending(3));
    expect(failure?.nextElementSibling).toBe(run);
});

it("offers the rebuild choices last in Settings, off while read-only, a memory task is live, or a press is pending", async () => {
    const contents = serveRebuildContents();
    contents.recordedLanguage = null;
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    const confirm = vi.mocked(alertConfirm);
    await open();
    await expandStatusRows();
    expect(query("[data-memory-rebuild-offer]")).toBeNull();
    expect(query("[data-memory-rebuild-action]")).toBeNull();
    await chooseTab("settings");
    const offer = query("[data-memory-rebuild-offer]");
    const text = language.structuredMemory.rebuild;
    expect(offer).not.toBeNull();
    expect(query("[data-memory-settings]")?.lastElementChild).toBe(offer);
    expect(offer?.textContent).toContain(text.offer);
    expect(
        [...offer!.querySelectorAll<HTMLElement>("[data-memory-rebuild-action]")].map(
            (el) => el.dataset.memoryRebuildAction,
        ),
    ).toEqual(["backfill", "rebuild", "fresh"]);
    const buttons = () => [...offer!.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons().map((button) => button.disabled)).toEqual([false, false, false]);
    expect(io.runServerJob).not.toHaveBeenCalled();

    const release = beginLocalSend(ref)!;
    releases.push(release);
    flushSync();
    expect(buttons().map((button) => button.disabled)).toEqual([true, true, true]);
    buttons().forEach((button) => button.click());
    await settle();
    expect(confirm).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
    release();
    await settle();
    expect(buttons().map((button) => button.disabled)).toEqual([false, false, false]);

    noteMemoryTaskFrame({
        characterId: "c",
        chatId: "k",
        status: { kind: "structuredMemory", taskId: "writer", state: "running", done: 0, total: 1 },
    });
    await settle();
    expect(buttons().map((button) => button.disabled)).toEqual([true, true, true]);
    resetMemoryTasks();
    await settle();
    expect(buttons().map((button) => button.disabled)).toEqual([false, false, false]);

    const answer = deferred<boolean>();
    confirm.mockReturnValueOnce(answer.promise);
    press('[data-memory-rebuild-action="rebuild"]');
    await settle();
    expect(confirm).toHaveBeenLastCalledWith(text.confirmRebuild(text.cost(1, 1700)));
    expect(buttons().map((button) => button.disabled)).toEqual([true, true, true]);
    answer.resolve(false);
    await settle();
    expect(io.runServerJob).not.toHaveBeenCalled();
    expect(buttons().map((button) => button.disabled)).toEqual([false, false, false]);

    contents.adoption.adoptable = 1;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-offer]")).toBeNull();
    contents.adoption.adoptable = 0;
    contents.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true };
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-offer]")).toBeNull();
});

it("opens Settings from the language-change status and replaces that status with the rebuild offer warning", async () => {
    install([]);
    serveRebuildContents();
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    settings.hypaV3Presets.items[0].settings.structured!.language = "Korean";
    await open();
    const warning = language.structuredMemory.rebuild.languageChanged("English", "Korean");
    const notice = query("[data-memory-language-notice]");
    expect(notice?.textContent?.trim()).toBe(warning);
    expect(query("[data-memory-settings]")).toBeNull();
    expect(query("[data-memory-rebuild-offer]")).toBeNull();
    expect(query("[data-memory-rebuild-language]")).toBeNull();
    const button = notice?.parentElement?.querySelector("button");
    expect(button?.textContent?.trim()).toBe(language.structuredMemory.panel.openSettings);
    button!.click();
    await settle();
    expect(query('[data-memory-panel="settings"]')).not.toBeNull();
    expect(query("[data-memory-settings]")).not.toBeNull();
    expect(query("[data-memory-language-notice]")).toBeNull();
    expect(query("[data-memory-rebuild-offer] [data-memory-rebuild-language]")?.textContent?.trim()).toBe(warning);
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("rereads contents and the active tab when the open chat is installed, and when switching chats", async () => {
    // As with an idle checkpoint load, the fixture's local work has already been saved.
    const pending = takeChatWork(new Set());
    ackChatWork(
        pending,
        pending.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: revision(1) })),
        [],
    );
    seedChats(
        [{ characterId: "c", id: "k", revision: revision(1) }],
        [{ characterId: "c", revision: revision(1), ids: ["k", "other"] }],
    );
    const contents = serveAdoptionContents();
    const contentsPath = "/api/memory/structured/c/k";
    const contentsRequests = (path = contentsPath) => io.authFetch.mock.calls.filter(([url]) => url === path);
    let runId = "before-load";
    const loadedChat = { ...JSON.parse(JSON.stringify(findChat(ref))), note: "Loaded checkpoint" };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url.includes("/runs")) return Promise.resolve(Response.json(logRound(runId)));
        if (url === "/api/memory/structured/c/other") return Promise.resolve(Response.json(contents));
        if (url === "/api/resources/read")
            return Promise.resolve(
                Response.json({
                    epoch,
                    items: [],
                    chats: [{ characterId: "c", id: "k", revision: revision(2), trashedAt: null, data: loadedChat }],
                }),
            );
        return fetch(url, init, options);
    });
    await open();
    const beforeCoverage = contentsRequests().length;
    await chooseTab("coverage");
    expect(contentsRequests()).toHaveLength(beforeCoverage);
    expect(reads("coverage")).toHaveLength(1);
    await chooseTab("log");
    const beforeInstall = contentsRequests().length;
    expect(reads("runs").map(([url]) => url)).toEqual([`${contentsPath}/runs?cursor=0&view=summary`]);
    expect(query('[data-memory-panel="log"]')?.textContent).toContain("before-load");
    expect(query("[data-memory-adopt]")).not.toBeNull();

    runId = "loaded-record";
    contents.revision = revision(2);
    contents.adoption.adoptable = 0;
    await loadChat(ref);
    await settle();
    expect(findChat(ref)?.note).toBe("Loaded checkpoint");
    expect(contentsRequests()).toHaveLength(beforeInstall + 1);
    expect(reads("runs")).toHaveLength(2);
    expect(query('[data-memory-panel="log"]')?.textContent).toContain("loaded-record");
    expect(target.textContent).not.toContain("before-load");
    expect(query("[data-memory-adopt]")).toBeNull();

    runId = "other-chat-record";
    selectChat("c", "other");
    await settle();
    expect(contentsRequests("/api/memory/structured/c/other")).toHaveLength(1);
    expect(reads("runs")).toHaveLength(3);
    expect(query('[data-memory-panel="log"]')?.textContent).toContain("other-chat-record");
    expect(target.textContent).not.toContain("loaded-record");
});

it("offers adoption only after the contents are read and only while the server says the chat waits, whatever the tab holds", async () => {
    holdHypaV3Data(heldSummaries());
    const contents = serveAdoptionContents();
    const pending = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    let contentsPending = true;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url === "/api/memory/structured/c/k" && contentsPending) {
            contentsPending = false;
            return pending.promise;
        }
        return fetch(url, init, options);
    });
    await open();
    expect(query("[data-memory-adopt]")).toBeNull();
    pending.resolve(Response.json(contents));
    await settle();
    expect(query("[data-memory-adopt]")?.textContent).toContain(language.structuredMemory.adopt.offer(1));
    io.authFetch.mockImplementation(fetch);
    contents.adoption.adoptable = 0;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-adopt]")).toBeNull();
    contents.adoption.adoptable = 1;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-adopt]")).not.toBeNull();
    for (const data of [sealHypaV3Data(heldSummaries()), { summaries: [] }, undefined]) {
        holdHypaV3Data(data);
        await settle();
        expect(query("[data-memory-adopt]")).not.toBeNull();
    }
});

it("disables adoption while read-only, posts once without a body, then toasts and rereads so the offer disappears", async () => {
    holdHypaV3Data(heldSummaries());
    const contents = serveAdoptionContents();
    const response = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/adopt") ? response.promise : fetch(url, init, options),
    );
    await open();
    await chooseTab("coverage");
    const held = JSON.parse(JSON.stringify(findChat(ref)));
    const button = () => query("[data-memory-adopt-action]")!.closest("button")!;
    const release = beginLocalSend(ref)!;
    releases.push(release);
    flushSync();
    expect(button().disabled).toBe(true);
    button().click();
    await settle();
    expect(reads("adopt")).toHaveLength(0);
    release();
    await settle();
    expect(button().disabled).toBe(false);
    button().click();
    button().click();
    await settle();
    expect(button().disabled).toBe(true);
    expect(reads("adopt")).toHaveLength(1);
    const [url, init] = reads("adopt")[0];
    expect(url).toBe("/api/memory/structured/c/k/adopt");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();
    const coverageReads = reads().length;
    const contentsReads = io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length;
    contents.events = [{ id: "adopted", title: "The gate opened.", status: "active" }];
    contents.revision = revision(2);
    contents.adoption.adoptable = 0;
    response.resolve(Response.json({ revision: revision(2), adopted: 1, stale: 0 }));
    await settle();
    expect(alertToast).toHaveBeenCalledWith(language.structuredMemory.adopt.done(1, 0));
    expect(reads()).toHaveLength(coverageReads + 1);
    expect(io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k")).toHaveLength(
        contentsReads + 1,
    );
    expect(query("[data-memory-adopt]")).toBeNull();
    expect(findChat(ref)).toEqual(held);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("shows an adoption refusal without changing the held chat or showing a success toast", async () => {
    holdHypaV3Data(heldSummaries());
    serveAdoptionContents();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/adopt")
            ? Promise.resolve(Response.json({ reason: "fenced", error: "Writer holds the chat" }, { status: 409 }))
            : fetch(url, init, options),
    );
    await open();
    const held = JSON.parse(JSON.stringify(findChat(ref)));
    press("[data-memory-adopt-action]");
    await settle();
    expect(reads("adopt")).toHaveLength(1);
    expect(alertError).toHaveBeenCalledWith(language.structuredMemory.panel.readRefused.fenced);
    expect(alertToast).not.toHaveBeenCalled();
    expect(findChat(ref)).toEqual(held);
    expect(query("[data-memory-adopt]")).not.toBeNull();
    expect(query("[data-memory-adopt-action]")?.closest("button")?.disabled).toBe(false);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("shows Originally adopted only in an open event whose writer run is the adoption marker", async () => {
    const state = serveAnchoredEvent();
    state.event.writerRun = ADOPTED_WRITER_RUN;
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    expect(query("[data-memory-event-adopted]")).toBeNull();
    click('[data-memory-event="e"] > button');
    await settle();
    expect(query("[data-memory-event-adopted]")?.textContent).toBe(language.structuredMemory.adopt.adoptedEvent);
    state.event.writerRun = "ordinary-writer-run";
    click('[data-memory-event="e"] > button');
    click('[data-memory-event="e"] > button');
    await settle();
    expect(query("[data-memory-event-adopted]")).toBeNull();
    expect(query('[data-memory-event="e"]')?.textContent).toContain("The gate opened");
});

it("places the adoption choice above the writer line and confirms decline before restoring Record now", async () => {
    holdHypaV3Data(heldSummaries());
    const contents = serveAdoptionContents();
    contents.runs = Array.from({ length: 5 }, (_, index) => ({ id: `failed-${index}`, result: "failed" }));
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "manual";
    patchMessage(ref, "a1", { generationInfo: { memory: { state: "notAutomatic", reason: "awaitingAdoption" } } });
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url.endsWith("/decline")) {
            contents.adoption = { adoptable: 0, declined: true, resettable: false };
            contents.runs = [];
            return Promise.resolve(Response.json({ revision: revision(2), declined: true }));
        }
        return fetch(url, init, options);
    });
    await open();
    await expandStatusRows();
    expect(
        query("[data-memory-adopt]")!.compareDocumentPosition(query("[data-memory-writer-line]")!) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(query("[data-memory-writer-line]")?.textContent).toContain(
        language.structuredMemory.notAutomaticReasons.awaitingAdoption,
    );
    expect(query("[data-memory-writer-action]")).toBeNull();
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press("[data-memory-decline-action]");
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.adopt.declineConfirm);
    expect(reads("decline")).toHaveLength(0);
    expect(query("[data-memory-adopt]")).not.toBeNull();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-decline-action]");
    await settle();
    expect(reads("decline")).toHaveLength(1);
    expect(reads("decline")[0][1]).toMatchObject({ method: "POST" });
    expect(reads("decline")[0][1]?.body).toBeUndefined();
    expect(query("[data-memory-adopt]")).toBeNull();
    expect(query("[data-memory-writer-action]")?.dataset.memoryWriterAction).toBe("record");
    expect(query("[data-memory-writer-line]")?.textContent).toContain(
        language.structuredMemory.notAutomaticReasons.manual,
    );
    expect(findChat(ref)?.hypaV3Data).toEqual(heldSummaries());
});

it("shows Reset only on the server's offer, confirms it and rereads held summaries after every successful answer without a chat write", async () => {
    for (const [reset, newerSummary] of [
        [true, false],
        [true, true],
        [false, false],
    ]) {
        holdHypaV3Data(heldSummaries());
        // Seed revisions first so takeChatWork can drain any queued edits left by an earlier test.
        seedChats(
            [{ characterId: "c", id: "k", revision: revision(1) }],
            [{ characterId: "c", revision: revision(1), ids: ["k", "other"] }],
        );
        const pending = takeChatWork(new Set());
        ackChatWork(
            pending,
            pending.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: revision(1) })),
            [],
        );
        expectNoChatWork(chatStore);
        const original = JSON.parse(JSON.stringify(findChat(ref))) as Chat;
        const contents = serveAdoptionContents();
        contents.adoption = { adoptable: 0, declined: false, resettable: false };
        const replacement = newerSummary
            ? { summaries: [{ text: "Written after reset", chatMemos: ["a1"], isImportant: false }] }
            : sealHypaV3Data(heldSummaries(), revision(1));
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation((url, init, options) => {
            if (url.endsWith("/reset-summaries")) {
                contents.adoption.resettable = false;
                return Promise.resolve(Response.json({ chatRevision: revision(2), reset }));
            }
            if (url === "/api/resources/read")
                return Promise.resolve(
                    Response.json({
                        epoch,
                        items: [],
                        chats: [
                            {
                                characterId: "c",
                                id: "k",
                                revision: revision(newerSummary ? 3 : 2),
                                trashedAt: null,
                                data: { ...original, hypaV3Data: replacement },
                            },
                        ],
                    }),
                );
            return fetch(url, init, options);
        });
        await open();
        expect(query("[data-memory-reset]")).toBeNull();
        contents.adoption.resettable = true;
        click("[data-memory-panel-refresh]");
        await settle();
        await expandStatusRows();
        expect(query("[data-memory-reset]")).not.toBeNull();
        const requests = reads("reset-summaries").length;
        vi.mocked(alertConfirm).mockResolvedValueOnce(false);
        press("[data-memory-reset-action]");
        await settle();
        expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.adopt.resetConfirm);
        expect(reads("reset-summaries")).toHaveLength(requests);
        expect(findChat(ref)?.hypaV3Data).toEqual(heldSummaries());
        expectNoChatWork(chatStore);
        const chatReads = reads("resources/read").length;
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        press("[data-memory-reset-action]");
        await settle();
        expect(reads("reset-summaries")).toHaveLength(requests + 1);
        expect(reads("reset-summaries").at(-1)![1]).toMatchObject({ method: "POST" });
        expect(reads("reset-summaries").at(-1)![1]?.body).toBeUndefined();
        expect(reads("resources/read")).toHaveLength(chatReads + 1);
        expect(findChat(ref)?.hypaV3Data).toEqual(replacement);
        expectNoChatWork(chatStore);
        expect(io.authFetch.mock.calls.filter(([url]) => url === "/api/resources/batch")).toEqual([]);
        expect(query("[data-memory-reset]")).toBeNull();
        await unmount(instance!);
        mountedPanel.instance = undefined;
    }
});

it("shows nothing to record only when a backfill has neither calls nor folds", async () => {
    serveRebuildContents();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url.includes("/cost?")
            ? Response.json({ calls: 0, messages: 0, estimatedTokens: 0, folds: 0 })
            : fetch(url, init, options),
    );
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
    await open();
    await chooseTab("settings");
    press('[data-memory-rebuild-action="backfill"]');
    await settle();
    expect(alertToast).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.rebuild.nothing);
    expect(alertConfirm).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("confirms a fold-only backfill without a model cost and starts it only on yes", async () => {
    serveRebuildContents();
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url.includes("/cost?")
            ? Response.json({ calls: 0, messages: 0, estimatedTokens: 0, folds: 3 })
            : fetch(url, init, options),
    );
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    await open();
    await chooseTab("settings");
    press('[data-memory-rebuild-action="backfill"]');
    await settle();
    const text = language.structuredMemory.rebuild;
    expect(confirm).toHaveBeenCalledExactlyOnceWith(text.confirmBackfillFolds(3));
    expect(confirm.mock.calls[0][0]).toMatch(/no model call/i);
    expect(alertToast).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    press('[data-memory-rebuild-action="backfill"]');
    await settle();
    expect(io.runServerJob).toHaveBeenCalledExactlyOnceWith(ref, {
        kind: "command",
        command: { type: "memoryRebuild", mode: "backfill", turns: 1 },
        label: "memoryRebuild",
    });
    expect(alertToast).not.toHaveBeenCalledWith(text.nothing);
});

it("includes both model cost and folds in a mixed backfill confirmation", async () => {
    serveRebuildContents();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url.includes("/cost?")
            ? Response.json({ calls: 2, messages: 4, estimatedTokens: 6400, folds: 3 })
            : fetch(url, init, options),
    );
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    await open();
    await chooseTab("settings");
    press('[data-memory-rebuild-action="backfill"]');
    await settle();
    const text = language.structuredMemory.rebuild;
    expect(confirm).toHaveBeenCalledExactlyOnceWith(text.confirmBackfill(`${text.cost(2, 6400)} ${text.folds(3)}`));
    expect(alertToast).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("starts over a chat with no turn to record by clearing its records, asking first and starting no job", async () => {
    const state = serveRebuildContents();
    state.events = [{ id: "e", title: "Left behind", status: "retracted" }];
    const cleared: unknown[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/cost?")) return Response.json({ calls: 0, messages: 0, estimatedTokens: 0 });
        if (url.endsWith("/clear")) {
            cleared.push(JSON.parse(String(init?.body)));
            state.events = [];
            state.revision = "r2";
            return Response.json({ revision: "r2", cleared: true });
        }
        return fetch(url, init, options);
    });
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    const text = language.structuredMemory.rebuild;
    await open();
    await chooseTab("settings");
    press('[data-memory-rebuild-action="fresh"]');
    await settle();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(text.confirmFreshEmpty);
    expect(cleared).toEqual([]);
    const answer = deferred<boolean>();
    confirm.mockReturnValueOnce(answer.promise);
    press('[data-memory-rebuild-action="fresh"]');
    await settle();
    // A job ending while the question is open cannot refresh a later direct clear.
    followedJobs.set(new Map([["unrelated", chatStatusKey(ref)]]));
    await settle();
    followedJobs.set(new Map());
    await settle();
    const reads = () => io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length;
    const beforeClear = reads();
    answer.resolve(true);
    await settle();
    expect(reads()).toBe(beforeClear + 1);
    expect(cleared).toEqual([{ revision: "r1" }]);
    expect(alertToast).toHaveBeenLastCalledWith(text.cleared);
    // A rebuild of the same chat still has nothing to do, and so has a start over once no record is left.
    for (const mode of ["rebuild", "fresh"] as const) {
        vi.mocked(alertToast).mockClear();
        press(`[data-memory-rebuild-action="${mode}"]`);
        await settle();
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(text.nothing);
    }
    expect(cleared).toHaveLength(1);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("offers a language rebuild without starting it and confirms rebuild, start over, and fill gaps even for one call, hiding them while held", async () => {
    const state = serveRebuildContents();
    settings.hypaV3Presets.items[0].settings.structured!.language = "Korean";
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    await open();
    await chooseTab("settings");
    expect(query("[data-memory-rebuild-language]")?.textContent).toContain("English");
    expect(query("[data-memory-rebuild-language]")?.textContent).toContain("Korean");
    expect(io.runServerJob).not.toHaveBeenCalled();
    const text = language.structuredMemory.rebuild;
    const questions = { rebuild: text.confirmRebuild, fresh: text.confirmFresh, backfill: text.confirmBackfill };
    for (const mode of ["rebuild", "fresh", "backfill"] as const) {
        confirm.mockResolvedValue(false);
        const prior = io.runServerJob.mock.calls.length;
        press(`[data-memory-rebuild-action="${mode}"]`);
        await settle();
        expect(confirm).toHaveBeenLastCalledWith(questions[mode](text.cost(1, 1700)));
        expect(io.runServerJob).toHaveBeenCalledTimes(prior);
        confirm.mockResolvedValue(true);
        press(`[data-memory-rebuild-action="${mode}"]`);
        await settle();
        expect(io.runServerJob).toHaveBeenLastCalledWith(ref, {
            kind: "command",
            command: { type: "memoryRebuild", mode, turns: 1 },
            label: "memoryRebuild",
        });
        expect(alertToast).toHaveBeenLastCalledWith(text.started[mode]);
    }
    state.adoption.adoptable = 1;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-offer]")).toBeNull();
});

it("includes the older-turn grouping note in rebuild confirmations only when cost reports groupedOlder", async () => {
    serveRebuildContents();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/cost?")) {
            return Response.json({ calls: 4, messages: 16, estimatedTokens: 14000, groupedOlder: true });
        }
        return fetch(url, init, options);
    });
    const preset = settings.hypaV3Presets.items[0].settings.structured!;
    preset.rebuildRecentTurns = 30;
    preset.rebuildOlderMaxTurns = 5;
    preset.rebuildOlderMaxTokens = 6000;
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    await open();
    await chooseTab("settings");
    press('[data-memory-rebuild-action="fresh"]');
    await settle();
    const text = language.structuredMemory.rebuild;
    expect(confirm).toHaveBeenLastCalledWith(
        text.confirmFresh(`${text.cost(4, 14000)} ${text.olderGroupingNote(30, 5, 6000)}`),
    );
});

it("keeps a rebuild abandoned when an unmounted Pages tab finishes its older read", async () => {
    const state = serveRebuildContents();
    state.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" };
    await open();
    const stale = structuredClone(state);
    const pending = deferred<void>();
    const fetch = io.authFetch.getMockImplementation()!;
    let heldReads = 0;
    let hold = true;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (hold && url === "/api/memory/structured/c/k") {
            heldReads += 1;
            await pending.promise;
            return Response.json(stale);
        }
        return fetch(url, init, options);
    });
    try {
        click("[data-memory-panel-refresh]");
        await settle();
        expect(heldReads).toBe(1);
        hold = false;
        await chooseTab("settings");
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        press("[data-memory-rebuild-abandon]");
        await settle();
        expect(query("[data-memory-rebuild]")).toBeNull();
        expect(query("[data-memory-panel-read-only]")).toBeNull();
    } finally {
        pending.resolve();
        await settle();
    }

    expect(query("[data-memory-rebuild]")).toBeNull();
    expect(query("[data-memory-panel-read-only]")).toBeNull();
});

it.each([
    { tab: "held", duringWrite: false },
    { tab: "held", duringWrite: true },
    { tab: "threads", duringWrite: false },
] as const)(
    "keeps the panel writable when an older $tab contents read finishes after refresh (refresh during write $duringWrite)",
    async ({ tab, duringWrite }) => {
        const state = serveRebuildContents();
        state.heldCandidates = [
            {
                id: "shrine",
                type: "location",
                title: "A shrine",
                aliases: [],
                reason: "Seen by the river",
                firstAt: 1,
                lastAt: 2,
                mentions: 1,
                bestConfidence: 0.6,
                lastConfidence: 0.6,
            },
        ];
        const stale = deferred<Response>();
        const pending = deferred<void>();
        const fetch = io.authFetch.getMockImplementation()!;
        let holdNext = false;
        let held = false;
        let refreshed = false;
        io.authFetch.mockImplementation(async (url, init, options) => {
            if (url === "/api/memory/structured/c/k") {
                if (holdNext) {
                    holdNext = false;
                    held = true;
                    return stale.promise;
                }
                if (held) refreshed = true;
            }
            if (url.endsWith("/held")) {
                if (duringWrite) await pending.promise;
                holdNext = true;
                if (!duringWrite) return Response.json({ reason: "changed" }, { status: 409 });
                state.heldCandidates = [];
                return Response.json({ revision: "r2", heldCandidates: [] });
            }
            if (url.endsWith("/edits")) {
                holdNext = true;
                return Response.json({
                    revision: "r2",
                    kind: "threads",
                    data: { id: "t", title: "Find the key", who: [], state: "open" },
                });
            }
            return fetch(url, init, options);
        });
        await open();
        await chooseTab(tab);
        if (tab === "held") {
            [...target.querySelectorAll<HTMLButtonElement>("[data-memory-held] button")]
                .find((button) => button.textContent?.trim() === language.structuredMemory.held.dismiss)!
                .click();
            if (duringWrite) {
                await settle();
                click("[data-memory-panel-refresh]");
                await settle();
                pending.resolve();
            }
        } else {
            press("[data-memory-thread-add]");
            typePageField("[data-memory-thread-add-title] input", "Find the key");
            press("[data-memory-thread-add-save]");
        }
        await settle();
        expect(held).toBe(true);
        // The settled abandon makes the refresh start a new request while the tab still awaits the old one.
        expect(await abandonStructuredMemoryRebuild(ref, "run")).toMatchObject({ outcome: "ok" });
        click("[data-memory-panel-refresh]");
        await settle();
        expect(refreshed).toBe(true);
        expect(query("[data-memory-panel-read-only]")).toBeNull();

        stale.resolve(
            Response.json({
                ...state,
                rebuild: { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" },
            }),
        );
        await settle();
        expect(query("[data-memory-rebuild]")).toBeNull();
        expect(query("[data-memory-panel-read-only]")).toBeNull();
    },
);

it("retains stopped rebuild controls and the write fence until a refresh confirms the rebuild ended", async () => {
    const state = serveRebuildContents();
    state.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" };
    await open();

    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url === "/api/memory/structured/c/k" ? new Response(null, { status: 503 }) : fetch(url, init, options),
    );
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-stop]")).not.toBeNull();
    expect(query("[data-memory-rebuild-resume]")).not.toBeNull();
    expect(query("[data-memory-rebuild-abandon]")).not.toBeNull();
    const readOnly = () => query("[data-memory-panel-read-only]");
    await expandStatusRows();
    expect(readOnly()?.textContent).toContain(language.structuredMemory.rebuild.readOnly.rebuild);
    expect(query("[data-memory-panel-read-failure]")).not.toBeNull();

    io.authFetch.mockImplementation(fetch);
    state.rebuild = null;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild]")).toBeNull();
    expect(readOnly()).toBeNull();
});

it("shows run progress and pause or resumable controls and always permits abandon while read-only", async () => {
    const state = serveRebuildContents();
    state.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true, reason: "cancelled" };
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
    await open();
    await expandStatusRows();
    expect(query("[data-memory-panel-read-only]")?.textContent?.trim()).toBe(
        language.structuredMemory.rebuild.readOnly.rebuild,
    );
    expect(query("[data-memory-rebuild-progress]")?.textContent).toBe(language.structuredMemory.rebuild.progress(1, 5));
    state.rebuild = { ...state.rebuild, mode: "fresh" };
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-progress]")?.textContent).toBe(
        language.structuredMemory.rebuild.freshProgress(1, 5),
    );
    expect(query("[data-memory-panel-read-only]")?.textContent?.trim()).toBe(
        language.structuredMemory.rebuild.readOnly.fresh,
    );
    state.rebuild = { ...state.rebuild, mode: "rebuild" };
    press("[data-memory-rebuild-resume]");
    await settle();
    expect(io.runServerJob).toHaveBeenLastCalledWith(ref, {
        kind: "command",
        command: { type: "memoryRebuild", resume: true },
        label: "memoryRebuild",
    });
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch,
        characterId: "c",
        chatId: "k",
        status: { taskId: "rebuild", kind: "structuredMemory", state: "running", done: 3, total: 5 },
    });
    await settle();
    expect(query("[data-memory-rebuild-progress]")?.textContent).toBe(language.structuredMemory.rebuild.progress(3, 5));
    expect(query("[data-memory-rebuild-resume]")).toBeNull();
    press("[data-memory-rebuild-pause]");
    await settle();
    expect(io.authFetch.mock.calls).toContainEqual([
        "/api/memory/tasks/c/k",
        expect.objectContaining({ method: "DELETE" }),
    ]);
    expect(query("[data-memory-rebuild-abandon]")!.closest("button")!.disabled).toBe(false);
    state.rebuild = { runId: "run", mode: "backfill", done: 3, total: 5, resumable: false };
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch,
        characterId: "c",
        chatId: "k",
        status: {
            taskId: "rebuild",
            kind: "structuredMemory",
            state: "cancelled",
            done: 3,
            total: 5,
            terminalRevision: null,
        },
    });
    await settle();
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-rebuild-resume]")).toBeNull();
    expect(query("[data-memory-rebuild-pause]")).toBeNull();
    expect(query("[data-memory-rebuild-progress]")?.textContent).toBe(
        language.structuredMemory.rebuild.backfillProgress(3, 5),
    );
    // A fill gaps is named as one wherever the run is: the same words under a rebuild's name read as a
    // rebuild being abandoned.
    expect(query("[data-memory-panel-read-only]")?.textContent?.trim()).toBe(
        language.structuredMemory.rebuild.readOnly.backfill,
    );
    expect(query("[data-memory-rebuild-stop]")?.textContent).toBe(language.structuredMemory.rebuild.replaced.backfill);
    press("[data-memory-rebuild-abandon]");
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.rebuild.abandonConfirm.backfill);
    expect(alertToast).toHaveBeenLastCalledWith(language.structuredMemory.rebuild.abandoned.backfill);
    expect(query("[data-memory-rebuild]")).toBeNull();
    expect(query("[data-memory-panel-read-only]")).toBeNull();
});

it("keeps a live non-rebuild background task visible with Cancel, reports cancel errors, and hides it during rebuilds", async () => {
    const state = serveRebuildContents();
    (state.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">).paused = true;
    await open();

    // Without a live task, writerPaused ranks first and no cancel control shows.
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("paused");
    expect(query("[data-memory-task-cancel]")).toBeNull();

    // A queued or running non-rebuild task stays visible right below writerPaused without expanding +N more.
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch,
        characterId: "c",
        chatId: "k",
        status: { taskId: "writer-1", kind: "structuredMemory", state: "running", done: 1, total: 3 },
    });
    await settle();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("paused");
    const cancelBtn = () => query("[data-memory-task-cancel]")?.closest("button") ?? null;
    expect(cancelBtn()).not.toBeNull();
    expect(cancelBtn()!.disabled).toBe(false);

    const pendingDelete = deferred<Response>();
    const prevFetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url === "/api/memory/tasks/c/k" && init?.method === "DELETE") {
            return pendingDelete.promise;
        }
        return prevFetch(url, init, options);
    });

    press("[data-memory-task-cancel]");
    flushSync();
    expect(cancelBtn()!.disabled).toBe(true);
    await settle();
    expect(io.authFetch.mock.calls).toContainEqual([
        "/api/memory/tasks/c/k",
        expect.objectContaining({ method: "DELETE" }),
    ]);

    pendingDelete.resolve(Response.json({ cancelled: true }, { status: 200 }));
    await settle();
    expect(cancelBtn()!.disabled).toBe(false);

    // Cancel failures alert with the localized cancelFailed message.
    vi.mocked(alertError).mockClear();
    io.authFetch.mockImplementation((url, init, options) => {
        if (url === "/api/memory/tasks/c/k" && init?.method === "DELETE") {
            return Promise.reject(new Error("server unreachable"));
        }
        return prevFetch(url, init, options);
    });
    press("[data-memory-task-cancel]");
    await settle();
    expect(alertError).toHaveBeenLastCalledWith(language.memoryTasks.cancelFailed("server unreachable"));
    io.authFetch.mockImplementation(prevFetch);

    // Once cancelled, the cancel control disappears.
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch,
        characterId: "c",
        chatId: "k",
        status: {
            taskId: "writer-1",
            kind: "structuredMemory",
            state: "cancelled",
            done: 1,
            total: 3,
            terminalRevision: null,
        },
    });
    await settle();
    expect(query("[data-memory-task-cancel]")).toBeNull();

    // During a rebuild run, rebuildRun owns pausing and [data-memory-task-cancel] is not rendered.
    state.rebuild = { runId: "run", mode: "rebuild", done: 1, total: 5, resumable: true };
    click("[data-memory-panel-refresh]");
    await settle();
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch,
        characterId: "c",
        chatId: "k",
        status: { taskId: "rebuild-1", kind: "structuredMemory", state: "running", done: 2, total: 5 },
    });
    await settle();
    expect(query("[data-memory-rebuild-pause]")).not.toBeNull();
    await expandStatusRows();
    expect(query("[data-memory-task-cancel]")).toBeNull();
});

it("shows held candidate count badge and supports dismiss, restore, and promote in HeldTab", async () => {
    let revision = "r1";
    let heldCandidates: {
        id: string;
        type: "location";
        title: string;
        aliases: string[];
        reason: string;
        bestConfidence: number;
        lastConfidence: number;
        mentions: number;
        firstAt: number;
        lastAt: number;
        dismissed?: true;
    }[] = [
        {
            id: "h1",
            type: "location" as const,
            title: "Mossy Shrine",
            aliases: ["Old Shrine"],
            reason: "Hidden shrine behind the falls",
            bestConfidence: 0.7,
            lastConfidence: 0.65,
            mentions: 2,
            firstAt: 10,
            lastAt: 20,
        },
    ];
    const promotedPage = {
        id: "promoted-1",
        type: "location" as const,
        title: "Mossy Shrine",
        aliases: ["Old Shrine"],
        contextMode: "auto" as const,
        namedByUser: true as const,
        sections: [
            {
                heading: "overview",
                body: "Hidden shrine behind the falls",
                provenance: [],
                sources: [],
                locked: false,
                updatedAt: 30,
            },
        ],
        links: [],
        history: [],
    };
    const pages: (typeof promotedPage)[] = [];
    const baseFetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") {
            return Response.json({
                revision,
                heldCandidates,
                pages: pages.map(({ id, type, title }) => ({ id, type, title })),
                trash: [],
                events: [],
                threads: [],
                runs: [],
                adoption: { adoptable: 0, declined: false, resettable: false },
                rebuild: null,
                recordedLanguage: null,
                health: {
                    paused: false,
                    lastRunFailed: false,
                    storedStale: 0,
                    pendingRepairs: 0,
                    unsupportedSections: 0,
                    overBudgetSections: 0,
                },
                unsupportedPages: [],
            });
        }
        if (url === "/api/memory/structured/c/k/held") {
            const body = JSON.parse(init!.body as string);
            revision = revision === "r1" ? "r2" : revision === "r2" ? "r3" : "r4";
            if (body.action === "dismiss") {
                heldCandidates = heldCandidates.map((entry) => ({ ...entry, dismissed: true as const }));
                return Response.json({ revision, heldCandidates });
            }
            if (body.action === "restore") {
                heldCandidates = heldCandidates.map(({ dismissed: _, ...rest }) => rest);
                return Response.json({ revision, heldCandidates });
            }
            if (body.action === "promote") {
                heldCandidates = [];
                pages.push(promotedPage);
                return Response.json({ revision, heldCandidates, page: promotedPage });
            }
        }
        if (url === `/api/memory/structured/c/k/records/pages/${promotedPage.id}`) {
            return Response.json({ revision, data: promotedPage });
        }
        return baseFetch(url, init, options);
    });

    await open();
    const toolsLabel = () => query("[data-memory-panel-tools]")?.textContent?.trim();
    expect(toolsLabel()).toBe(`${language.structuredMemory.panel.tools} (1)`);
    click("[data-memory-panel-tools]");
    await settle();
    const heldLabel = () =>
        [
            ...target.querySelectorAll(
                `[role="group"][aria-label="${language.structuredMemory.panel.sections}"] [data-segment-btn]`,
            ),
        ]
            .map((button) => button.textContent?.trim())
            .find((label) => label?.startsWith(language.structuredMemory.panel.held));

    expect(heldLabel()).toBe(`${language.structuredMemory.panel.held} (1)`);
    await chooseTab("held");
    expect(query('[data-memory-held-candidate="h1"]')?.textContent).toContain("Mossy Shrine");

    // Dismiss hides it from active count and moves it to the dismissed section.
    const contentsReads = () => io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length;
    const before = contentsReads();
    const buttonNamed = (label: string) =>
        [...target.querySelectorAll<HTMLButtonElement>("[data-memory-held] button")].find(
            (button) => button.textContent?.trim() === label,
        )!;
    buttonNamed(language.structuredMemory.held.dismiss).click();
    await settle();
    expect(heldLabel()).toBe(language.structuredMemory.panel.held);
    expect(toolsLabel()).toBe(language.structuredMemory.panel.tools);

    // Restore brings it back, then Promote creates the page and opens Pages tab.
    buttonNamed(language.structuredMemory.held.restore).click();
    await settle();
    expect(heldLabel()).toBe(`${language.structuredMemory.panel.held} (1)`);
    expect(toolsLabel()).toBe(`${language.structuredMemory.panel.tools} (1)`);

    expect(contentsReads() - before).toBe(0);
    expect(reads("held").map(([, init]) => JSON.parse(init!.body as string).revision)).toEqual(["r1", "r2"]);
    buttonNamed(language.structuredMemory.held.promote).click();
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Mossy Shrine");
});

it("shows the waiting event count from health and hides the line for zero or absent counts", async () => {
    const contents = serveRebuildContents();
    const health = contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">;
    // Available health is authoritative even if the event index contains a pending row.
    contents.events = [{ id: "waiting", title: "", status: "active", pendingPatch: true }];
    await open();
    expect(query("[data-memory-pending-patches]")).toBeNull();
    expect(query("[data-memory-pending-patches-action]")).toBeNull();
    for (const count of [3, 0]) {
        health.pendingPatches = count;
        click("[data-memory-panel-refresh]");
        await settle();
        const line = query("[data-memory-pending-patches]");
        if (count === 0) {
            expect(line).toBeNull();
            expect(query("[data-memory-pending-patches-action]")).toBeNull();
        } else {
            expect(line?.dataset.memoryPendingPatches).toBe("3");
            expect(line?.textContent).toContain(language.structuredMemory.flush.pending(3));
            expect(query("[data-memory-pending-patches-action]")?.textContent).toBe(
                language.structuredMemory.flush.button,
            );
        }
    }
});

it("counts only active events marked pending when health is unavailable", async () => {
    const contents = serveRebuildContents();
    contents.health = "unavailable";
    contents.events = [
        { id: "waiting-1", title: "", status: "active", pendingPatch: true },
        { id: "waiting-2", title: "", status: "active", pendingPatch: true },
        { id: "retracted", title: "", status: "retracted", pendingPatch: true },
        { id: "older", title: "", status: "active" },
    ];
    await open();
    expect(query("[data-memory-pending-patches]")?.dataset.memoryPendingPatches).toBe("2");
    expect(query("[data-memory-pending-patches]")?.textContent).toContain(language.structuredMemory.flush.pending(2));
});

it("applies waiting updates once per press, reports every result count, and rereads contents afterwards", async () => {
    const contents = serveRebuildContents();
    const health = contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">;
    health.pendingPatches = 3;
    const pending = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
    const result: StructuredMemoryFlushResult = {
        kind: "memoryFlush",
        events: ["event-1", "event-2"],
        pages: [{ pageId: "page-1", created: false, sections: [] }],
        refused: Array.from({ length: 3 }, (_, index) => ({
            candidate: {
                create: { type: "note" as const, title: `Candidate ${index}`, aliases: [] },
                reason: "New subject",
                confidence: 0.2,
            },
            refusal: "lowConfidence",
        })),
        warnings: Array.from({ length: 4 }, () => ({ kind: "unknown" as const })),
        inputTokens: 100,
        outputTokens: 20,
    };
    releases.push(() => pending.resolve(previewAnswer(result)));
    io.runServerJob.mockReturnValueOnce(pending.promise);
    await open();
    press("[data-memory-pending-patches-action]");
    await settle();
    expect(io.runServerJob).toHaveBeenCalledExactlyOnceWith(ref, {
        kind: "command",
        command: { type: "memoryFlush" },
        label: "memoryFlush",
    });
    const button = query("[data-memory-pending-patches-action]")!.closest("button")!;
    expect(button.disabled).toBe(true);
    button.click();
    await settle();
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    expect(alertToast).not.toHaveBeenCalled();
    health.pendingPatches = 1;
    pending.resolve(previewAnswer(result));
    await settle();
    expect(alertToast).toHaveBeenCalledExactlyOnceWith(
        language.structuredMemory.flush.result({ events: 2, pages: 1, refused: 3, warnings: 4 }),
    );
    expect(query("[data-memory-pending-patches]")?.textContent).toContain(language.structuredMemory.flush.pending(1));
    expect(query("[data-memory-pending-patches-action]")!.closest("button")!.disabled).toBe(false);
});

it("reads contents and the open tab once after the followed flush ends", async () => {
    const contents = serveRebuildContents();
    const health = contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">;
    health.pendingPatches = 1;
    const done = deferred<void>();
    releases.push(() => done.resolve());
    io.runServerJob.mockImplementationOnce(async () => {
        followedJobs.set(new Map([["flush", chatStatusKey(ref)]]));
        await done.promise;
        health.pendingPatches = 0;
        followedJobs.set(new Map());
        return previewAnswer({});
    });
    await open();
    await chooseTab("coverage");
    press("[data-memory-pending-patches-action]");
    await settle();
    expect(query("[data-memory-panel-read-only]")).not.toBeNull();
    io.authFetch.mockClear();
    done.resolve();
    await settle();
    expect(query("[data-memory-pending-patches]")).toBeNull();
    expect(query("[data-memory-panel-read-only]")).toBeNull();
    expect({
        contents: io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length,
        coverage: reads("coverage").length,
    }).toEqual({ contents: 1, coverage: 1 });
});

it("disables applying waiting updates while read-only, a memory task is live, or a followed job runs", async () => {
    const contents = serveRebuildContents();
    (contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">).pendingPatches = 2;
    await open();
    const button = () => query("[data-memory-pending-patches-action]")!.closest("button")!;
    const assertDisabled = async () => {
        flushSync();
        await expandStatusRows();
        expect(button().disabled).toBe(true);
        button().click();
        await settle();
        expect(io.runServerJob).not.toHaveBeenCalled();
    };
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await assertDisabled();
    release();
    await settle();
    expect(button().disabled).toBe(false);
    for (const state of ["queued", "running"] as const) {
        noteMemoryTaskFrame({
            characterId: "c",
            chatId: "k",
            status: { kind: "structuredMemory", taskId: "writer", state, done: 0, total: 1 },
        });
        await assertDisabled();
    }
    resetMemoryTasks();
    await settle();
    expect(button().disabled).toBe(false);
    followedJobs.set(new Map([["job", chatStatusKey(ref)]]));
    await assertDisabled();
    followedJobs.set(new Map());
    await settle();
    expect(button().disabled).toBe(false);
});

it.each(["command", "preview", "previewPrompt"] as const)(
    "disables applying updates for a feed-only %s job and rereads contents when it ends",
    async (kind) => {
        const contents = serveRebuildContents();
        const health = contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">;
        health.pendingPatches = 2;
        await open();
        const frame = {
            type: "generation",
            epoch,
            state: "running",
            jobId: "foreign",
            characterId: "c",
            chatId: "other",
            clientId: "another-device",
            kind,
            startedAt: Date.now(),
            at: Date.now(),
        };
        noteGenerationFrame(frame);
        await settle();
        const button = () => query("[data-memory-pending-patches-action]")!.closest("button")!;
        expect(button().disabled).toBe(false);
        noteGenerationFrame({ ...frame, chatId: "k" });
        await settle();
        expect(query("[data-memory-panel-read-only]")).toBeNull();
        expect.soft(button().disabled).toBe(true);
        health.pendingPatches = 1;
        noteGenerationFrame({ ...frame, chatId: "k", state: "ended" });
        await settle();
        expect(button().disabled).toBe(false);
        expect(query("[data-memory-pending-patches]")?.textContent).toContain(
            language.structuredMemory.flush.pending(1),
        );
    },
);

it("shows the command's refusal text once without a success or lost-result notice", async () => {
    const contents = serveRebuildContents();
    (contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">).pendingPatches = 1;
    // An incomplete chat binding is refused by the real command entrypoint before transport.
    setChatMeta(ref, { modelPresetId: null, promptPresetId: null, bindedPersona: null });
    const actual = await vi.importActual<typeof import("src/ts/process/serverCommands")>(
        "src/ts/process/serverCommands",
    );
    io.runServerJob.mockImplementation(actual.runServerJob);
    await open();
    press("[data-memory-pending-patches-action]");
    await settle();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(
        [
            language.chatBinding.refused,
            `${language.chatBinding.fields.modelPresetId}: ${language.chatBinding.unset}`,
            `${language.chatBinding.fields.promptPresetId}: ${language.chatBinding.unset}`,
            `${language.chatBinding.fields.personaId}: ${language.chatBinding.unset}`,
        ].join("\n"),
    );
    expect(alertToast).not.toHaveBeenCalled();
    expect(query("[data-memory-pending-patches-action]")!.closest("button")!.disabled).toBe(false);
});

it("distinguishes settled events with no page changes, no settled events, and lost flush results", async () => {
    const contents = serveRebuildContents();
    (contents.health as Exclude<StructuredMemoryContentsAnswer["health"], "unavailable">).pendingPatches = 1;
    await open();
    const empty: StructuredMemoryFlushResult = {
        kind: "memoryFlush",
        events: [],
        pages: [],
        refused: [],
        warnings: [],
        inputTokens: 0,
        outputTokens: 0,
    };
    const cases: [Awaited<ReturnType<typeof io.runServerJob>>, string][] = [
        [
            previewAnswer({ ...empty, events: ["event"] }),
            language.structuredMemory.flush.result({ events: 1, pages: 0, refused: 0, warnings: 0 }),
        ],
        [
            previewAnswer(empty),
            language.structuredMemory.flush.result({ events: 0, pages: 0, refused: 0, warnings: 0 }),
        ],
        [{ outcome: "started", terminal: "lost" }, language.structuredMemory.flush.lost],
        [previewAnswer(undefined), language.structuredMemory.flush.lost],
    ];
    for (const [answer, text] of cases) {
        io.runServerJob.mockResolvedValueOnce(answer);
        vi.mocked(alertToast).mockClear();
        press("[data-memory-pending-patches-action]");
        await settle();
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(text);
    }
});

const sceneCountRoute = "records/pages/scene?sceneBudget=only";
const sceneCharge = (revision: string, requiredTokens: number) =>
    Response.json({ revision, sceneBudget: { tokens: 8, requiredTokens, limit: 14 } });
const sceneBudgetText = () => query("[data-memory-scene-budget]")?.textContent ?? "";

async function manageScene() {
    await open();
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("manage");
}

it("shows the saved scene charge and warns only above the required-page limit", async () => {
    const state = serveMemory();
    const scene = {
        ...state.page,
        id: "scene",
        type: "scene",
        contextMode: "always",
        sections: [{ ...state.page.sections[0], heading: "place", body: "돌다리" }],
    };
    const fetch = io.authFetch.getMockImplementation()!;
    const route = "/api/memory/structured/c/k/records/pages/scene";
    let limit = 14;
    const charges = new Map([
        ["돌다리", limit],
        ["돌다리 A", limit + 1],
    ]);
    let savedRevision = 1;
    let data = scene;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === route) return Response.json({ revision: state.revision, data });
        // The budget-only read answers the count and revision without the page.
        if (url === `${route}?sceneBudget=only`) {
            const tokens = charges.get(data.sections[0].body);
            return Response.json({
                revision: state.revision,
                sceneBudget: tokens === undefined ? null : { tokens, requiredTokens: tokens, limit },
            });
        }
        if (url.endsWith("/edits")) {
            const { edit } = JSON.parse(init!.body as string);
            data = { ...scene, sections: [{ ...scene.sections[0], body: edit.body }] };
            state.revision = revision(++savedRevision);
            return Response.json({ revision: state.revision, kind: "pages", data });
        }
        return fetch(url, init, options);
    });
    await manageScene();

    const pagesText = language.structuredMemory.pages;
    const warning = pagesText.sceneOverCap;
    expect(sceneBudgetText()).toContain(pagesText.sceneTokens(14, 14));
    expect(sceneBudgetText()).not.toContain(warning);
    const counts = () => reads(sceneCountRoute).length;
    await choosePageView("read");
    await choosePageView("manage");
    const endSend = beginLocalSend(ref)!;
    flushSync();
    endSend();
    await settle();
    expect(counts()).toBe(1);
    expect(sceneBudgetText()).toContain(pagesText.sceneTokens(14, 14));
    click("[data-memory-panel-refresh]");
    await settle();
    expect(counts()).toBe(2);

    const save = async (body: string) => {
        press("[data-memory-section-edit]");
        typeSection(body);
        press("[data-memory-section-save]");
        await settle();
        expect(query("[data-memory-section-body]")?.textContent).toBe(body);
    };
    await save("돌다리 A");
    expect(sceneBudgetText()).toContain(pagesText.sceneTokens(15, 14));
    expect(sceneBudgetText()).toContain(warning);

    await save("돌다리 B");
    expect(query("[data-memory-scene-budget]")).toBeNull();
    expect(target.textContent).toContain(pagesText.sceneCountUnavailable);
    expect(counts()).toBe(4);
    charges.set("돌다리 B", 10);
    await choosePageView("read");
    await choosePageView("manage");
    expect(sceneBudgetText()).toContain(pagesText.sceneTokens(10, 14));
    expect(counts()).toBe(5);
    limit = 150;
    settings.hypaV3Presets.items[0].settings.structured.requiredCap = limit;
    await settle();
    expect(sceneBudgetText()).toContain(pagesText.sceneTokens(10, limit));
    expect(counts()).toBe(6);
});

it("rechecks the required charge when the greeting changes and discards superseded counts", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected character");
    owner.firstMessage = "Welcome.";
    const { revision } = serveMemory();
    const late = deferred<Response>();
    serveResponseAt(`/api/memory/structured/c/k/${sceneCountRoute}`, () =>
        owner.firstMessage === "Waiting."
            ? late.promise
            : sceneCharge(revision, owner.firstMessage.includes("Orin") ? 18 : 8),
    );
    await manageScene();
    const { sceneTokens, sceneOverCap } = language.structuredMemory.pages;
    expect(sceneBudgetText()).toContain(sceneTokens(8, 14));
    expect(sceneBudgetText()).not.toContain(sceneOverCap);
    await choosePageView("read");
    // Name matching can see text in markup even when the citation hash stays the same.
    owner.firstMessage = "Welcome. <Orin>";
    await settle();
    expect(reads(sceneCountRoute)).toHaveLength(1);
    await choosePageView("manage");
    expect(sceneBudgetText()).toContain(sceneOverCap);
    expect(reads(sceneCountRoute)).toHaveLength(2);

    owner.firstMessage = "Waiting.";
    await settle();
    expect(query("[data-memory-scene-budget]")).toBeNull();
    owner.firstMessage = "Welcome.";
    await settle();
    expect(reads(sceneCountRoute)).toHaveLength(4);
    late.resolve(sceneCharge(revision, 18));
    await settle();
    expect(sceneBudgetText()).toContain(sceneTokens(8, 14));
    expect(sceneBudgetText()).not.toContain(sceneOverCap);
    await choosePageView("read");
    await choosePageView("manage");
    expect(sceneBudgetText()).not.toContain(sceneOverCap);
    expect(reads(sceneCountRoute)).toHaveLength(4);
});

it("uses the pinned card's selected greeting for the scene count, ignoring head edits", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected character");
    owner.versions = [{ id: "v1", label: "V1", characterVersion: "v1", createdAt: 1 }];
    owner.alternateGreetings = ["Head."];
    setChatMeta(ref, { characterVersionId: "v1", fmIndex: 0 });
    releases.push(resetCharacterVersions);
    const { revision } = serveMemory();
    let alternate = "Welcome.";
    let cardRevision = "r1";
    serveResponseAt("/api/resources/read", () =>
        Response.json({
            epoch: "",
            items: [
                {
                    kind: "characterVersions",
                    id: "v1",
                    revision: cardRevision,
                    data: { characterId: "c", card: { firstMessage: "Hi.", alternateGreetings: [alternate] } },
                },
            ],
        }),
    );
    serveResponseAt(`/api/memory/structured/c/k/${sceneCountRoute}`, () =>
        sceneCharge(revision, alternate.includes("Orin") ? 18 : 8),
    );
    await manageScene();
    const { sceneOverCap, sceneTokens, sceneCountUnavailable } = language.structuredMemory.pages;
    expect(sceneBudgetText()).toContain(sceneTokens(8, 14));
    expect(sceneBudgetText()).not.toContain(sceneOverCap);
    owner.alternateGreetings = ["Orin arrives."];
    await settle();
    expect(reads(sceneCountRoute)).toHaveLength(1);
    alternate = "Orin arrives.";
    cardRevision = "r2";
    noteRemoteCharacterVersion("v1", cardRevision);
    await settle();
    expect(sceneBudgetText()).toContain(sceneOverCap);
    expect(reads(sceneCountRoute)).toHaveLength(2);
    noteRemoteCharacterVersion("v1", null);
    await settle();
    expect(query("[data-memory-scene-budget]")).toBeNull();
    expect(target.textContent).toContain(sceneCountUnavailable);
    expect(reads(sceneCountRoute)).toHaveLength(2);
});
