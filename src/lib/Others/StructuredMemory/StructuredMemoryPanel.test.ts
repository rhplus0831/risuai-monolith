// @vitest-environment happy-dom
import { flushSync, mount } from "svelte";
import { fromStore, get, writable } from "svelte/store";
import { expect, it, vi } from "vitest";
import type { ContextReport } from "../../../../shared/contextReport.ts";
import { previewChat, previewChatReport } from "src/ts/process/index.svelte";
import type { Message } from "../../../../shared/database.ts";
import { language } from "src/lang";
import { characterList } from "src/ts/storage/characterStore.svelte";
import {
    applyServerGeneration,
    endServerJob,
    findChat,
    hydrateChat,
    seedChats,
    selectChat,
    setMessageText,
    setChatMeta,
    patchMessage,
    chatHasUnackedWork,
    hasUnsavedChatWork,
} from "src/ts/storage/chatStore.svelte";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import { selection, setChatOpen } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { closePopupEditorSession, hypaV3ModalOpen, loadedStore, popUpEditorStore } from "src/ts/stores.svelte";
import { chatStatusKey } from "src/ts/process/chatStatus.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { followedJobs } from "src/ts/process/serverCommands";
import { noteMemoryTaskFrame, noteMemoryTaskHello, startMemoryTask } from "src/ts/process/memoryTasks.svelte";
import { alertConfirm, alertError, alertToast } from "src/ts/alert";
import { pendingMessageJump } from "src/ts/messageSearch.svelte";
import { requestMemoryPanelTarget, memoryGreetingHash } from "src/ts/process/structuredMemory.svelte";
import {
    memoryCostTokens,
    STRUCTURED_MEMORY_LIMITS,
    type MemoryManifestItem,
    type StructuredMemoryCostAnswer,
} from "../../../../shared/structuredMemory.ts";
import PreviewTab from "./PreviewTab.svelte";
import {
    changeSelect,
    choosePageView,
    chooseTab,
    chooseThreadFilter,
    chooseTimelineView,
    click,
    context,
    deferred,
    expandStatusRows,
    facts,
    included,
    install,
    logRound,
    message,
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
    serveUnsupported,
    settle,
    setupStructuredMemoryPanel,
    target,
    timelineCoverageRoute,
    trackPanelMount,
    unmountPanel,
} from "./tests/panelHarness";

vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

const io = await vi.hoisted(async () => (await import("./tests/panelMocks")).createPanelIo());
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

const memoryReport = (items: NonNullable<ContextReport["memory"]>["items"] = [included("used")]) =>
    context({ kind: "structuredMemory", tokens: 80, coverage: "covered", items });

it("switches Coverage and Log with SegmentedControl and refreshes after each chat fence falls", async () => {
    seedChats(
        [{ characterId: "c", id: "k", revision: revision(1) }],
        [{ characterId: "c", revision: revision(1), ids: ["k", "other"] }],
    );
    await open();
    await chooseTab("coverage");
    expect(target.querySelectorAll("[data-segment-btn]")).toHaveLength(5);
    expect(query("[data-memory-panel-tools]")?.getAttribute("aria-pressed")).toBe("true");
    expect(query('[data-segment-btn][aria-pressed="true"]')?.textContent).toBe(
        language.structuredMemory.panel.coverage,
    );
    const assertFence = (held: boolean) => {
        if (query('[data-memory-status-more][aria-expanded="false"]')) click("[data-memory-status-more]");
        expect(!!query("[data-memory-panel-read-only]")).toBe(held);
        expect(query("[data-memory-coverage]")?.dataset.readOnly).toBe(String(held));
    };
    assertFence(false);
    const foreign = beginLocalSend({ ...ref, chatId: "other" })!;
    releases.push(foreign);
    flushSync();
    assertFence(false);
    foreign();
    const release = beginLocalSend(ref)!;
    releases.push(release);
    flushSync();
    assertFence(true);
    let count = reads().length;
    release();
    await settle();
    assertFence(false);
    expect(reads()).toHaveLength(count + 1);
    followedJobs.set(new Map([["job", chatStatusKey(ref)]]));
    flushSync();
    assertFence(true);
    count = reads().length;
    followedJobs.set(new Map());
    await settle();
    assertFence(false);
    expect(reads()).toHaveLength(count + 1);
    noteMemoryTaskFrame({
        characterId: "c",
        chatId: "k",
        status: { taskId: "task", state: "running", done: 0, total: 1 },
    });
    flushSync();
    assertFence(true);
    count = reads().length;
    noteMemoryTaskFrame({
        characterId: "c",
        chatId: "k",
        status: {
            taskId: "task",
            state: "done",
            done: 1,
            total: 1,
            terminalRevision: revision(2),
            lastCommittedRevision: revision(2),
        },
    });
    await settle();
    assertFence(true);
    expect(reads()).toHaveLength(count);
    hydrateChat({ characterId: "c", id: "k", revision: revision(2), data: JSON.parse(JSON.stringify(findChat(ref))) });
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    assertFence(false);
    expect(reads()).toHaveLength(count + 1);
    count = reads().length;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(reads()).toHaveLength(count + 1);
    await chooseTab("log");
    expect(query('[data-memory-panel="log"]')).not.toBeNull();
    expect(query("[data-memory-log]")?.dataset.readOnly).toBe("false");
    count = reads("runs").length;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(reads("runs")).toHaveLength(count + 1);
    click("[data-memory-panel-close]");
    expect(get(hypaV3ModalOpen)).toBe(false);
});

it("aborts pending contents when switching tabs, switching chats, and unmounting", async () => {
    const requests: { url: string; signal: AbortSignal; answer: ReturnType<typeof deferred<Response>> }[] = [];
    const current = "/api/memory/structured/c/k";
    const other = "/api/memory/structured/c/other";
    const pending = () => requests.filter(({ signal }) => !signal.aborted).map(({ url }) => url);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url !== current && url !== other) {
            return fetch(url, init, options);
        }
        const answer = deferred<Response>();
        requests.push({ url, signal: init!.signal!, answer });
        return answer.promise;
    });
    try {
        await open();
        expect(requests).toHaveLength(1);
        expect(pending()).toEqual([current]);
        // Settings leaves the panel as the only reader. A previously loaded Threads tab can share a pending read.
        await chooseTab("settings");
        expect(requests).toHaveLength(2);
        expect(requests[0].signal.aborted).toBe(true);
        expect(pending()).toEqual([current]);

        await chooseTab("threads");
        expect(pending()).toEqual([current]);
        const beforeSwitch = requests.length;
        selectChat("c", "other");
        await settle();
        expect(requests).toHaveLength(beforeSwitch + 1);
        expect(pending()).toEqual([other]);

        await unmountPanel();
        expect(pending()).toEqual([]);
    } finally {
        for (const { answer } of requests) answer.resolve(Response.json({ revision: "late" }));
    }
});

it("polls only while a task's terminal revision is ahead of the held chat", async ({ onTestFinished }) => {
    seedChats(
        [{ characterId: "c", id: "k", revision: revision(1) }],
        [{ characterId: "c", revision: revision(1), ids: ["k", "other"] }],
    );
    await open();
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    onTestFinished(() => {
        timeouts.mockRestore();
    });
    const polls = () => timeouts.mock.calls.filter(([, delay]) => delay === 1000);
    const status = () => {
        if (query('[data-memory-status-more][aria-expanded="false"]')) click("[data-memory-status-more]");
        return query("[data-memory-panel-read-only]");
    };
    // The memory-task endpoint loses the start answer, leaving an uncertain fence.
    const flush = vi.spyOn(resourceSync, "flushResources").mockResolvedValue({ discarded: [], refused: [] });
    try {
        expect(await startMemoryTask(ref)).toMatchObject({ outcome: "failed", stage: "request" });
    } finally {
        flush.mockRestore();
    }
    await settle();
    expect(status()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(polls()).toHaveLength(0);

    noteMemoryTaskHello([]);
    await settle();
    expect(status()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(polls()).toHaveLength(0);

    noteMemoryTaskFrame({
        characterId: "c",
        chatId: "k",
        status: { taskId: "finished", state: "done", done: 1, total: 1, terminalRevision: revision(2) },
    });
    await settle();
    expect(polls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(polls()).toHaveLength(2);
    expect(status()).not.toBeNull();

    hydrateChat({ characterId: "c", id: "k", revision: revision(2), data: JSON.parse(JSON.stringify(findChat(ref))) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(status()).toBeNull();
    expect(polls()).toHaveLength(2);
});

it("updates Coverage when a streamed reply becomes a turn and reverts when cleared", async ({ onTestFinished }) => {
    const jobId = "coverage-stream";
    onTestFinished(() => {
        endServerJob(jobId);
    });
    setMessageText(ref, "a1", "  ");
    await open();
    await chooseTab("coverage");
    const gap = () => query("[data-memory-coverage-gap]")?.textContent;
    const before = gap();
    const chunk = async (seq: number, text: string) => {
        expect(applyServerGeneration(ref, { jobId, generationId: jobId, messageId: "a1", seq, text })).toBe(true);
        await vi.advanceTimersByTimeAsync(250);
        await settle();
        expect(findChat(ref)?.message.at(-1)?.data).toBe(text);
    };
    await chunk(1, "Start");
    expect(gap()).not.toBe(before);
    const first = gap();
    await chunk(2, "Start of");
    await chunk(3, "Start of the reply");
    expect(gap()).toBe(first);
    await chunk(4, " ");
    expect(gap()).toBe(before);
});

it("shows rows before token counts and ignores counts from an older coverage join", async () => {
    const tokenAnswers: { texts: string[]; answer: ReturnType<typeof deferred<Response>> }[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url !== "/api/tokens/count") return fetch(url, init, options);
        const answer = deferred<Response>();
        tokenAnswers.push({ texts: JSON.parse(init!.body as string).texts, answer });
        return answer.promise;
    });
    await open();
    await chooseTab("coverage");
    expect(query('[data-memory-coverage-row="covered"]')).not.toBeNull();
    expect(tokenAnswers.flatMap(({ texts }) => texts).sort()).toEqual(["a0", "u0"]);
    expect(query("[data-memory-coverage-gap]")?.textContent).toContain(
        language.structuredMemory.coverage.countingTokens,
    );
    const old = tokenAnswers.splice(0);
    setMessageText(ref, "u0", "new covered text");
    await settle();
    expect(tokenAnswers.flatMap(({ texts }) => texts).sort()).toEqual(["a0", "new covered text"]);
    for (const { texts, answer } of tokenAnswers)
        answer.resolve(Response.json({ counts: texts.map((text) => (text === "a0" ? 7 : 19)) }));
    await settle();
    expect(query("[data-memory-coverage-gap]")?.textContent).toContain(
        language.structuredMemory.coverage.aboutTokens(7),
    );
    expect(query("[data-memory-coverage-leaving]")?.textContent).toContain(
        language.structuredMemory.coverage.aboutTokens(19),
    );
    for (const { texts, answer } of old) answer.resolve(Response.json({ counts: texts.map(() => 999) }));
    await settle();
    expect(query("[data-memory-coverage-leaving]")?.textContent).toContain(
        language.structuredMemory.coverage.aboutTokens(19),
    );
    characterList().find(({ chaId }) => chaId === "c")!.supaMemory = false;
    await settle();
    for (const { texts, answer } of tokenAnswers) answer.resolve(Response.json({ counts: texts.map(() => 7) }));
    await settle();
    expect(query("[data-memory-coverage-off]")).not.toBeNull();
    expect(query("[data-memory-coverage-leaving]")?.textContent).toContain(
        language.structuredMemory.coverage.aboutTokens(0),
    );
});

it.each(["coverage", "log"] as const)(
    "ignores older %s reads and another chat's answers, and replaces rows with failures",
    async (tab) => {
        const pending: ReturnType<typeof deferred<Response>>[] = [];
        const fetch = io.authFetch.getMockImplementation()!;
        const route = tab === "coverage" ? "coverage" : "runs";
        io.authFetch.mockImplementation((url, init, options) => {
            if (!url.includes(`/${route}`)) return fetch(url, init, options);
            const answer = deferred<Response>();
            pending.push(answer);
            return answer.promise;
        });
        await open();
        await chooseTab(tab);
        click("[data-memory-panel-refresh]");
        await settle();
        const body = (id: string) => (tab === "coverage" ? facts(id, ["u0"]) : logRound(id));
        pending[1].resolve(Response.json(body("newest-answer")));
        await settle();
        expect(target.textContent).toContain("newest-answer");
        pending[0].resolve(Response.json(body("obsolete-answer")));
        await settle();
        expect(target.textContent).not.toContain("obsolete-answer");
        expect(target.textContent).toContain("newest-answer");
        click("[data-memory-panel-refresh]");
        await settle();
        selectChat("c", "other");
        await settle();
        pending[3].resolve(Response.json(tab === "coverage" ? facts("other-chat", ["other"]) : logRound("other-chat")));
        await settle();
        pending[2].resolve(Response.json(body("foreign-answer")));
        await settle();
        expect(target.textContent).toContain("other-chat");
        expect(target.textContent).not.toContain("foreign-answer");
        click("[data-memory-panel-refresh]");
        await settle();
        pending[4].resolve(Response.json({ reason: "chatGone" }, { status: 404 }));
        await settle();
        expect(query("[data-memory-panel-failure]")).not.toBeNull();
        expect(target.querySelectorAll("[data-memory-coverage-row], [data-memory-run]")).toHaveLength(0);
    },
);

it("pages a long coverage group and renders message text literally", async () => {
    const literal = '<img src=x onerror="alert(1)"> **message**';
    install(
        Array.from({ length: 405 }, (_, index) =>
            message(`m${index}`, "user", index === 0 ? literal : `Message ${index}`),
        ),
    );
    await open();
    await chooseTab("coverage");
    click("[data-memory-coverage-group]");
    expect(target.querySelectorAll("[data-memory-coverage-row]")).toHaveLength(200);
    expect(target.textContent).toContain(literal);
    expect(target.querySelector("img, strong")).toBeNull();
    const more = [...target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === language.structuredMemory.panel.showMore(205),
    )!;
    expect(more).toBeDefined();
    more.click();
    flushSync();
    expect(target.querySelectorAll("[data-memory-coverage-row]")).toHaveLength(400);
    expect(target.textContent).toContain("Message 399");
    expect(target.textContent).not.toContain("Message 400");
});

it("shows run metrics and extracted items beside their verified or unverified quotes as plain text, and exports JSON", async () => {
    const literal = '<img src=x onerror="alert(1)">';
    const run = {
        id: "extracted",
        result: "failed",
        model: literal,
        window: [{ index: 2 }, { index: 5 }],
        inputTokens: 23,
        outputTokens: 17,
        durationMs: 1250,
        error: "provider failure",
        analysis: {
            event: {
                title: "Extracted title",
                summary: "**summary**",
                storyTime: { text: "", date: { month: 10, day: 15 } },
                keyLines: [{ speaker: "Speaker", text: "verbatim" }],
                stateChanges: [
                    { pageId: "door", section: "state", before: "closed", after: "open", quote: "door quote" },
                ],
                knowledge: [{ pageId: "secret", fact: "the fact", stance: "believes", quote: literal, knowers: [] }],
            },
        },
        receipt: { state: "failed", unverified: [{ kind: "knowledge", text: literal, reason: "quoteNotFound" }] },
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.includes("/runs")
            ? Promise.resolve(Response.json({ revision: "export-revision", total: 1, runs: [run], next: null }))
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("log");
    const row = query('[data-memory-run="failed"]')!;
    expect(row.textContent).toContain(language.structuredMemory.log.range(2, 5, 2));
    expect(row.textContent).toContain(language.structuredMemory.receipt.tokensWithRatio(23, 17, 57, 43));
    expect(row.textContent).toContain(language.structuredMemory.log.seconds(1250));
    expect(row.textContent).toContain("provider failure");
    expect(row.textContent).toContain(literal);
    click("[data-memory-run] button");
    const quotes = [...row.querySelectorAll("blockquote")];
    expect(quotes.map((quote) => quote.dataset.memoryQuote)).toEqual([undefined, undefined, "unverified"]);
    expect(quotes.map((quote) => quote.previousElementSibling?.textContent?.trim())).toEqual([
        "Speaker",
        `door / ${language.structuredMemory.pages.headings.state}: closed → open`,
        expect.stringContaining("the fact"),
    ]);
    expect(row.textContent).toContain("Extracted title");
    expect(row.textContent).toContain("**summary**");
    expect([...row.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.trim())).toContain(
        `${language.structuredMemory.log.storyTime}: 10-15`,
    );
    expect(row.querySelector("img, strong")).toBeNull();
    const exportButton = [...target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === language.structuredMemory.log.export,
    )!;
    exportButton.click();
    await settle();
    expect(io.downloadFile).toHaveBeenCalledTimes(1);
    const [name, bytes] = io.downloadFile.mock.calls[0];
    expect(name).toMatch(/\.json$/);
    expect(JSON.parse(new TextDecoder().decode(bytes as Uint8Array))).toEqual({
        logVersion: expect.any(Number),
        revision: "export-revision",
        runs: [run],
    });
});

it("shows only the reported stage models in each Log row header", async () => {
    const runs = [
        {
            id: "complete",
            result: "recorded",
            window: [],
            model: "Complete run model",
            stageModels: { analysis: "analysis-model", patch: "patch-model", compact: "compact-model" },
        },
        {
            id: "partial",
            result: "failed",
            window: [],
            model: "Partial run model",
            stageModels: { analysis: "early-analysis-model" },
        },
        { id: "legacy", result: "skipped", window: [], model: "Legacy run model" },
    ];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url.includes("/runs")
            ? Response.json({ revision: "r1", total: 3, runs, next: null })
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("log");

    const labels = language.structuredMemory.log.stageModels;
    const expectModels = (result: string, runModel: string, ...models: [keyof typeof labels, string][]) => {
        const row = query(`[data-memory-run="${result}"]`);
        const header = row?.querySelector("button");
        expect(header?.textContent).toContain(runModel);
        expect(row!.querySelectorAll("[data-memory-run-stage-model]")).toHaveLength(models.length);
        for (const [stage, model] of models) {
            const display = header!.querySelector(`[data-memory-run-stage-model="${stage}"]`);
            expect(display?.textContent).toContain(labels[stage]);
            expect(display?.textContent).toContain(model);
        }
    };
    expectModels(
        "recorded",
        "Complete run model",
        ["analysis", "analysis-model"],
        ["patch", "patch-model"],
        ["compact", "compact-model"],
    );
    expectModels("failed", "Partial run model", ["analysis", "early-analysis-model"]);
    expectModels("skipped", "Legacy run model");
});

it("opens an applied page and reveals the exact ended thread beyond the first group of rows from Log links", async () => {
    const state = serveMemory();
    const contentsPath = "/api/memory/structured/c/k";
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === contentsPath) {
            const contents = await (await fetch(url, init, options)).json();
            return Response.json({
                ...contents,
                threads: [
                    ...contents.threads,
                    ...Array.from({ length: 201 }, (_, index) => ({
                        id: `other-${index}`,
                        title: `Ended thread ${index}`,
                        state: "done",
                    })),
                    { id: "open-thread", title: "Unresolved thread", state: "open" },
                ],
            });
        }
        if (url.startsWith(`${contentsPath}/runs`)) {
            return Response.json({
                revision: state.revision,
                next: null,
                total: 1,
                runs: [
                    {
                        id: "linked",
                        result: "recorded",
                        receipt: { pages: [{ pageId: state.page.id, title: state.page.title }] },
                        analysis: { event: { openThreads: { close: [state.thread.id] } } },
                    },
                ],
            });
        }
        return fetch(url, init, options);
    });
    await open();
    const pressLink = async (label: string) => {
        await chooseTab("log");
        click("[data-memory-run] button[aria-expanded]");
        const link = [...query("[data-memory-run]")!.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === label,
        );
        expect(link).toBeDefined();
        link!.click();
        await settle();
    };

    await pressLink(state.page.title);
    expect(query('[data-memory-panel="pages"] [data-memory-page-read]')?.textContent).toContain("Original memory");

    await pressLink(state.thread.title);
    expect(query('[data-memory-panel="threads"] [data-memory-thread-filter="ended"]')).not.toBeNull();
    const expanded = [...target.querySelectorAll('[data-memory-thread] button[aria-expanded="true"]')];
    expect(expanded).toHaveLength(1);
    expect(expanded[0].textContent).toContain(state.thread.title);
    expect(query('[data-memory-thread="open"]')).toBeNull();
    expect(reads("records/threads/t")).toHaveLength(1);
});

it("restarts Log pagination on a changed revision without keeping older rows", async () => {
    const fetch = io.authFetch.getMockImplementation()!;
    let requests = 0;
    io.authFetch.mockImplementation((url, init, options) => {
        if (!url.includes("/runs")) return fetch(url, init, options);
        requests++;
        return Promise.resolve(
            requests === 1
                ? Response.json(logRound("discarded", 1))
                : requests === 2
                  ? Response.json({ revision: "r2" }, { status: 409 })
                  : Response.json(logRound("replacement", null, "r2")),
        );
    });
    await open();
    await chooseTab("log");
    const more = [...target.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === language.structuredMemory.log.loadMore,
    )!;
    more.click();
    await settle();
    expect(reads("runs").map(([url]) => url)).toEqual([
        "/api/memory/structured/c/k/runs?cursor=0&view=summary",
        "/api/memory/structured/c/k/runs?cursor=1&revision=r1&view=summary",
        "/api/memory/structured/c/k/runs?cursor=0&view=summary",
    ]);
    expect(target.textContent).toContain("replacement");
    expect(target.textContent).not.toContain("discarded");
    expect(target.querySelectorAll("[data-memory-run]")).toHaveLength(1);
});

it("App mounts the structured panel only for structuredMemory and mounts HypaV3 modal for hypaV3", async () => {
    loadedStore.set(false);
    const { default: App } = await import("../../../App.svelte");
    trackPanelMount(mount(App, { target }));
    flushSync();
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query("[data-risu-memory-task]")).toBeNull();
    setChatMeta(ref, { memoryMode: "hypaV3" });
    flushSync();
    await settle();
    expect(query("[data-memory-panel]")).toBeNull();
    expect(query("[data-risu-memory-task]")).not.toBeNull();
});

it("badges only verified events from the newest valid report on Coverage rows, closed groups and committed Log runs", async () => {
    const ids = ["used", "unverified", "page", "older"];
    install([
        ...ids.flatMap((id) => [message(`${id}-u`, "user"), message(`${id}-a`, "char")]),
        {
            ...message("latest", "char"),
            generationInfo: {
                context: memoryReport([
                    included("used"),
                    included("unverified", false),
                    { ...included("page"), kind: "page" },
                ] as NonNullable<ContextReport["memory"]>["items"]),
            },
        } as Message,
        { ...message("malformed", "char"), generationInfo: { context: { v: 99 } } } as unknown as Message,
    ]);
    patchMessage(ref, "older-a", { generationInfo: { context: memoryReport([included("older")]) } });
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url.includes("/coverage"))
            return Promise.resolve(
                Response.json({
                    revision: "r1",
                    runs: [],
                    next: null,
                    events: ids.map((id) => ({ id, title: id, status: "active", messageIds: [`${id}-u`, `${id}-a`] })),
                }),
            );
        if (url.includes("/runs"))
            return Promise.resolve(
                Response.json({
                    revision: "r1",
                    total: 4,
                    next: null,
                    runs: ids.map((eventId) => ({
                        id: `run-${eventId}`,
                        eventId,
                        model: eventId,
                        result: "recorded",
                        window: [],
                        analysis: { event: { id: "different-extracted-id", title: "Extraction" } },
                    })),
                }),
            );
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("coverage");
    const group = query('[data-memory-coverage-group="covered"]')!;
    expect(group.querySelectorAll("[data-memory-used]")).toHaveLength(1);
    click('[data-memory-coverage-group="covered"]');
    expect(group.querySelector("[data-memory-used]")).toBeNull();
    const badgedRows = () =>
        [...target.querySelectorAll("[data-memory-coverage-row]")].filter((row) =>
            row.querySelector("[data-memory-used]"),
        );
    expect(badgedRows()).toHaveLength(2);
    expect(badgedRows().map((row) => row.textContent)).toEqual([
        expect.stringContaining("used-u"),
        expect.stringContaining("used-a"),
    ]);
    await chooseTab("log");
    const runs = [...target.querySelectorAll("[data-memory-run]")];
    expect(runs.map((row) => !!row.querySelector("[data-memory-used]"))).toEqual([true, false, false, false]);
    // A newer valid report of another kind stops the search; the older structured reports remain stored.
    patchMessage(ref, "malformed", {
        generationInfo: { context: context({ kind: "hypaV3", tokens: 20, coverage: "covered" }) },
    });
    await settle();
    expect(target.querySelectorAll("[data-memory-used]")).toHaveLength(0);
    await chooseTab("coverage");
    expect(target.querySelectorAll("[data-memory-used]")).toHaveLength(0);
    click('[data-memory-coverage-group="covered"]');
    expect(target.querySelectorAll("[data-memory-used]")).toHaveLength(0);
});

it.each(["Preview", "context meter"] as const)(
    "renders stored slot and events diagnostics in %s and hides them for older reports",
    async (surface) => {
        const stored = context({
            kind: "structuredMemory",
            tokens: 80,
            coverage: "covered",
            eventsStatus: "embedding-cold",
            items: [
                {
                    ...included("p"),
                    kind: "page",
                    lane: "pages",
                    slots: {
                        included: ["currentState", "inventory"],
                        omitted: {
                            identity: "cold",
                            condition: "empty",
                            relationships: "filtered",
                            goals: "not-matched",
                            abilities: "budget",
                        },
                    },
                },
                { ...included("scene"), kind: "page", lane: "required" },
            ],
        });
        install([{ ...message("reply", "char"), generationInfo: { context: stored } }]);
        serveMemory();
        if (surface === "Preview") {
            io.runServerJob.mockResolvedValue(previewAnswer({ messages: [], context: stored }));
            await open();
            await chooseTab("preview");
            click("[data-memory-preview-run]");
        } else {
            const { default: ContextMeter } = await import("../../ChatScreens/ContextMeter.svelte");
            settings.ui.contextMeter = true;
            trackPanelMount(
                mount(ContextMeter, {
                    target,
                    props: { chatRef: ref, height: "40px" },
                }),
            );
            await settle();
            vi.spyOn(query(".context-meter-chip")!, "getBoundingClientRect").mockReturnValue(
                new DOMRect(500, 500, 100, 40),
            );
            click(".context-meter-chip");
        }
        await settle();
        const root = surface === "Preview" ? target : document.body;
        const manifest = () => root.querySelector("[data-memory-manifest]")!;
        const text = language.structuredMemory.manifest;
        const headings = language.structuredMemory.pages.headings;
        expect(manifest().querySelector('[data-memory-events-status="embedding-cold"]')?.textContent).toContain(
            text.eventsStatuses["embedding-cold"],
        );
        const slots = manifest().querySelector('[data-memory-manifest-slots="p"]')!;
        expect(slots).not.toBeNull();
        expect(slots.querySelector("[data-memory-slots-included]")?.textContent).toContain(
            `${headings.currentState}, ${headings.inventory}`,
        );
        for (const [slot, reason] of [
            ["identity", "cold"],
            ["condition", "empty"],
            ["relationships", "filtered"],
            ["goals", "not-matched"],
            ["abilities", "budget"],
        ] as const) {
            expect(
                slots.querySelector(`[data-memory-slot-omitted="${slot}"]`)?.textContent?.replace(/\s+/g, " ").trim(),
            ).toBe(`${headings[slot]}: ${text.slotOmissions[reason]}`);
        }
        expect(manifest().querySelector('[data-memory-manifest-slots="scene"]')).toBeNull();
        const legacy = memoryReport([{ ...included("p"), kind: "page", lane: "pages" }]);
        if (surface === "Preview") {
            io.runServerJob.mockResolvedValue(previewAnswer({ messages: [], context: legacy }));
            click("[data-memory-preview-run]");
        } else {
            patchMessage(ref, "reply", { generationInfo: { context: legacy } });
        }
        await settle();
        expect(manifest()).not.toBeNull();
        expect(manifest().querySelector("[data-memory-events-status]")).toBeNull();
        expect(manifest().querySelector("[data-memory-manifest-slots]")).toBeNull();
    },
);

it("runs Preview only on its button and keeps the job's memory block and manifest across its own fence refresh", async () => {
    const pending = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
    releases.push(() => pending.resolve(previewAnswer({ messages: [], context: memoryReport() })));
    io.runServerJob.mockReturnValueOnce(pending.promise);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url === "/api/memory/structured/c/k"
            ? Promise.resolve(
                  Response.json({
                      revision: "r1",
                      pages: [],
                      threads: [],
                      runs: [],
                      events: [{ id: "used", title: "Remembered promise" }],
                  }),
              )
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("preview");
    click("[data-memory-panel-refresh]");
    await settle();
    expect(io.runServerJob).not.toHaveBeenCalled();
    click("[data-memory-preview-run]");
    await settle();
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    expect(io.runServerJob.mock.calls[0][0]).toEqual(ref);
    expect(io.runServerJob.mock.calls[0][1]).toMatchObject({ kind: "preview", context: { input: "" } });
    expect(query("[data-memory-panel-read-only]")).not.toBeNull();
    const messages = [
        { role: "system", content: "<b>A promise</b>" },
        { role: "system", content: "An unrelated old memory", memo: "supaMemory" },
        { role: "user", content: "Next question" },
    ];
    pending.resolve(previewAnswer({ messages, context: memoryReport(), memoryBlock: [0] }));
    await settle();
    expect(query("[data-memory-panel-read-only]")).toBeNull();
    expect([...target.querySelectorAll("[data-memory-preview-entry]")].map((row) => row.textContent?.trim())).toEqual([
        "<b>A promise</b>",
    ]);
    expect(query("[data-memory-preview-block] b")).toBeNull();
    expect(query("[data-memory-manifest-item]")?.textContent).toContain("Remembered promise");
    expect(query('[data-memory-manifest-verified="true"]')).not.toBeNull();
    click("[data-memory-panel-refresh]");
    await settle();
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    expect(query("[data-memory-preview-entry]")).not.toBeNull();
    // Both public preview consumers still unpack the server's new result envelope.
    io.runServerJob.mockResolvedValue(previewAnswer({ messages, context: memoryReport(), memoryBlock: [0] }));
    expect(await previewChat("preview", ref)).toEqual(messages);
    expect(await previewChatReport(ref)).toEqual({ messages, report: memoryReport(), memoryBlock: [0] });
    io.runServerJob.mockResolvedValue(previewAnswer({ messages, context: { v: 99 } }));
    expect(await previewChatReport(ref)).toEqual({ messages, report: null });
});

it("shows the story-date anchor with the separately placed dated event in Preview", async () => {
    serveMemory([{ id: "old", title: "Bridge crossing", status: "active" }]);
    const eventText = "(2 days ago) Bridge crossing: We crossed the bridge.";
    // Use the real card text in the job mock. A computed import keeps the server type graph out of svelte-check.
    const cardPath = "../../../../server/src/prompt/memory/structured/card.ts";
    const { buildMemoryCard } = await import(/* @vite-ignore */ cardPath);
    const card:
        | { type: "card"; stable: string; volatile: string; items: MemoryManifestItem[] }
        | {
              type: "requiredOverLimit";
          } = await buildMemoryCard(
        { tokenizeChat: async ({ content }: { content: string }) => content.length },
        {
            maximum: 1000,
            storyDate: { year: 2025, month: 4, day: 3 },
            useDynamicSlot: true,
            lanes: [
                {
                    lane: "events",
                    target: 1000,
                    items: [
                        {
                            id: "old",
                            lane: "events",
                            kind: "event",
                            reason: "selected",
                            score: 1,
                            order: 0,
                            line: `[m:old] ${eventText}`,
                        },
                    ],
                },
            ],
        },
    );
    if (card.type !== "card") throw new Error("The memory card refused");
    expect(card.stable).toBe("");
    io.runServerJob.mockResolvedValueOnce(
        previewAnswer({
            messages: [
                { role: "system", content: card.volatile.replace("[m:old] ", "") },
                { role: "user", content: "Do you remember the bridge?" },
            ],
            context: memoryReport(card.items.map((item) => ({ ...item, verified: true }))),
            memoryBlock: [0],
        }),
    );
    await open();
    await chooseTab("preview");
    click("[data-memory-preview-run]");
    await settle();

    const rule =
        "These records are authoritative for the past, and the scene for the present; recent messages win over both.";
    const anchor = "Story date at the newest record: 2025-04-03.";
    expect([...target.querySelectorAll("[data-memory-preview-entry]")].map((row) => row.textContent?.trim())).toEqual([
        `${rule}\n\nEarlier events:\n${eventText}\n\n${anchor}`,
    ]);
});

it("never displays a pending preview's answer after the user switches chats", async () => {
    const pending = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
    releases.push(() => pending.resolve(previewAnswer({ messages: [], context: memoryReport() })));
    io.runServerJob.mockReturnValueOnce(pending.promise);
    io.authFetch.mockImplementation(async (url) => {
        if (url === "/api/memory/structured/c/k")
            return Response.json({ revision: "r1", pages: [], events: [], threads: [], runs: [] });
        throw new Error(`Unexpected request: ${url}`);
    });
    const selectedRef = writable(ref);
    const state = fromStore(selectedRef);
    trackPanelMount(
        mount(PreviewTab, {
            target,
            props: {
                get chatRef() {
                    return state.current;
                },
                readOnly: false,
                refresh: 0,
            },
        }),
    );
    flushSync();
    click("[data-memory-preview-run]");
    await settle();
    selectedRef.set({ chaId: "c", chatId: "other" });
    selectChat("c", "other");
    await settle();
    pending.resolve(
        previewAnswer({
            messages: [{ role: "system", content: "Foreign memory" }],
            context: memoryReport(),
            memoryBlock: [0],
        }),
    );
    await settle();
    expect(query("[data-memory-preview]")).not.toBeNull();
    expect(query("[data-memory-preview-block]")).toBeNull();
    expect(query("[data-memory-manifest]")).toBeNull();
    expect(target.textContent).not.toContain("Foreign memory");
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
});

it("opens Pages by default and Timeline for a pending target, with reading tabs first", async () => {
    serveMemory();
    await open();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query('[data-memory-page="p"]')?.textContent).toContain("The gate");
    const tabs = language.structuredMemory.panel;
    const tabLabels = () =>
        [
            ...target.querySelectorAll<HTMLButtonElement>(
                `[role="group"][aria-label="${tabs.sections}"] [data-segment-btn]`,
            ),
        ].map((button) => button.textContent?.trim());
    expect(tabLabels()).toEqual([tabs.pages, tabs.relationships, tabs.facts, tabs.timeline, tabs.threads]);
    expect(query("[data-memory-panel-tools]")?.getAttribute("aria-pressed")).toBe("false");
    expect(query("[data-memory-panel-tools]")?.textContent?.trim()).toBe(tabs.tools);

    click("[data-memory-panel-tools]");
    await settle();
    expect(query("[data-memory-panel-tools]")?.getAttribute("aria-pressed")).toBe("true");
    expect(query('[data-memory-panel="settings"]')).not.toBeNull();
    expect(tabLabels()).toEqual([tabs.held, tabs.coverage, tabs.preview, tabs.log, tabs.settings]);
    click("[data-memory-panel-tools]");
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();

    await unmountPanel();
    requestMemoryPanelTarget(ref, { tab: "timeline", id: "event" });
    await open();
    expect(query('[data-memory-panel="timeline"]')).not.toBeNull();
    expect(query('[data-memory-panel="pages"]')).toBeNull();
    expect(target.textContent).toContain("The gate opened");

    serveUnsupported();
    click("[data-memory-panel-refresh]");
    await settle();
    expect(tabLabels()).toEqual([tabs.pages, tabs.relationships, tabs.facts, tabs.timeline, tabs.threads]);
    expect(query("[data-memory-panel-tools]")?.textContent?.trim()).toBe(`${tabs.tools} (3)`);
    click("[data-memory-panel-tools]");
    await settle();
    expect(query('[data-memory-panel="unsupported"]')).not.toBeNull();
    expect(tabLabels()).toEqual([
        tabs.held,
        `${tabs.unsupported} (3)`,
        tabs.coverage,
        tabs.preview,
        tabs.log,
        tabs.settings,
    ]);
});

it.each(["pages", "threads"] as const)("makes exactly one contents request per refresh with %s open", async (tab) => {
    const state = serveMemory();
    await open();
    await chooseTab(tab);
    // The fixture's only thread is done, which the default Unresolved filter hides.
    if (tab === "threads") await chooseThreadFilter("all");
    const fetch = io.authFetch.getMockImplementation()!;
    const pending = deferred<Response>();
    const contentsPath = "/api/memory/structured/c/k";
    io.authFetch.mockImplementation((url, init, options) =>
        url === contentsPath ? pending.promise.then((response) => response.clone()) : fetch(url, init, options),
    );
    io.authFetch.mockClear();
    click("[data-memory-panel-refresh]");
    await settle();
    const contentsRequests = () => io.authFetch.mock.calls.filter(([url]) => url === contentsPath);
    try {
        expect(contentsRequests()).toHaveLength(1);
        expect(contentsRequests()[0][1]?.method ?? "GET").toBe("GET");
    } finally {
        // Every caller gets its own Response when sharing is broken, so body reuse cannot mask the count.
        const response = await fetch(contentsPath);
        pending.resolve(response);
        await settle();
    }
    expect(contentsRequests()).toHaveLength(1);
    expect(query(`[data-memory-panel="${tab}"]`)?.textContent).toContain(
        tab === "pages" ? state.page.title : state.thread.title,
    );
});

it("badges only verified Pages and Timeline records from the newest valid report", async () => {
    install([
        message("u0", "user"),
        message("a0", "char"),
        message("u1", "user"),
        message("a1", "char"),
        message("invalid", "char"),
    ]);
    serveMemory();
    patchMessage(ref, "a0", {
        generationInfo: { context: memoryReport([{ ...included("scene"), kind: "page" }, included("older")]) },
    });
    patchMessage(ref, "a1", {
        generationInfo: {
            context: memoryReport([
                included("event"),
                included("unverified", false),
                { ...included("p"), kind: "page" },
                { ...included("scene", false), kind: "page" },
            ]),
        },
    });
    // An invalid later report does not hide the newest valid one.
    patchMessage(ref, "invalid", { generationInfo: { context: { v: 99 } as unknown as ContextReport } });
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.includes("/coverage")
            ? Promise.resolve(
                  Response.json({
                      revision: "r1",
                      runs: [],
                      next: null,
                      events: ["older", "unverified", "event", "p"].map((id) => ({
                          id,
                          title: id,
                          status: "active",
                          messageIds: ["u0"],
                      })),
                  }),
              )
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("pages");
    const badged = (selector: string, attribute: string) =>
        [...target.querySelectorAll(selector)]
            .filter((row) => row.querySelector("[data-memory-used]"))
            .map((row) => row.getAttribute(attribute));
    expect(badged("[data-memory-page]", "data-memory-page")).toEqual(["p"]);
    // The row carries a dot that names itself, and one legend line counts the pages the send used.
    const dot = query('[data-memory-page="p"] [data-memory-used]')!;
    expect(dot.textContent).toBe("");
    expect(dot.getAttribute("aria-label")).toBe(language.structuredMemory.panel.usedInLastSend);
    expect(query("[data-memory-used-legend]")?.textContent?.trim()).toBe(language.structuredMemory.pages.usedLegend(1));
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    expect(badged("[data-memory-event]", "data-memory-event")).toEqual(["event"]);
    patchMessage(ref, "a1", {
        generationInfo: { context: context({ kind: "hypaV3", tokens: 10, coverage: "covered" }) },
    });
    await settle();
    expect(query("[data-memory-used]")).toBeNull();
    await chooseTab("pages");
    expect(query("[data-memory-used]")).toBeNull();
    expect(query("[data-memory-used-legend]")).toBeNull();
});

it("follows record links between tabs and jumps to the chosen Pages and Timeline citations", async () => {
    const memory = serveMemory();
    serveResponseAt(timelineCoverageRoute, () =>
        Response.json({ ...facts("event", ["u0", "u1"]), revision: memory.revision }),
    );
    setChatOpen(false);
    await open();
    await chooseTab("threads");
    await chooseThreadFilter("all");
    click("[data-memory-thread] button");
    await settle();
    click('[data-memory-link="p"]');
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-section-body]")?.textContent).toBe("Original memory");
    await choosePageView("manage");
    click('[data-memory-provenance="event"]');
    await settle();
    expect(query('[data-memory-panel="timeline"]')).not.toBeNull();
    expect(query('[data-memory-event="event"] button')?.getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain("The gate opened");
    click('[data-memory-participant="p"]');
    await settle();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    await choosePageView("manage");
    click('[data-memory-source="u0"]');
    expect(selection.chatOpen).toBe(true);
    expect(pendingMessageJump()).toMatchObject({ ref, messageId: "u0" });
    expect(get(hypaV3ModalOpen)).toBe(false);
    setChatOpen(false);
    hypaV3ModalOpen.set(true);
    await chooseTab("timeline");
    click('[data-memory-event="event"] button');
    await settle();
    click('[data-memory-source="u1"]');
    expect(selection.chatOpen).toBe(true);
    expect(pendingMessageJump()).toMatchObject({ ref, messageId: "u1" });
    expect(get(hypaV3ModalOpen)).toBe(false);
});

it("derives the writer line from current state and dispatches record and resume through the job client", async () => {
    install([
        message("u0", "user"),
        message("a0", "char"),
        message("u1", "user"),
        message("a1", "char"),
        message("latest-question", "user"),
    ]);
    const state = serveMemory();
    const owner = characterList().find(({ chaId }) => chaId === "c")!;
    const action = () => query("[data-memory-writer-action]");
    const line = () => query("[data-memory-writer-line]");
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    await open();
    expect(action()?.dataset.memoryWriterAction).toBe("record");
    press("[data-memory-writer-action]");
    await settle();
    expect(io.runServerJob.mock.calls[0]).toEqual([
        ref,
        {
            kind: "command",
            command: { type: "memoryRecord", messageId: "a1" },
            label: "memoryRecord",
        },
    ]);
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "manual";
    await settle();
    expect(line()?.textContent).toContain(language.structuredMemory.notAutomaticReasons.manual);
    patchMessage(ref, "a1", { generationInfo: { memory: { state: "notAutomatic", reason: "pluginModel" } } });
    await settle();
    expect(line()?.textContent).toContain(language.structuredMemory.notAutomaticReasons.pluginModel);
    state.runs = Array.from({ length: STRUCTURED_MEMORY_LIMITS.consecutiveFailures }, (_, i) => ({
        id: String(i),
        result: "failed",
    }));
    click("[data-memory-panel-refresh]");
    await settle();
    expect(action()?.dataset.memoryWriterAction).toBe("resume");
    press("[data-memory-writer-action]");
    await settle();
    expect(io.runServerJob.mock.calls[1]).toEqual([
        ref,
        {
            kind: "command",
            command: { type: "memoryRecord" },
            label: "memoryRecord",
        },
    ]);
    state.runs = [];
    patchMessage(ref, "a1", { generationInfo: { memory: { state: "skipped", reason: "writerPaused" } } });
    click("[data-memory-panel-refresh]");
    await settle();
    expect(action()?.dataset.memoryWriterAction).toBe("resume");
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(action()!.closest("button")!.disabled).toBe(true);
    action()!.closest("button")!.click();
    expect(io.runServerJob).toHaveBeenCalledTimes(2);
    release();
    owner.supaMemory = false;
    await settle();
    expect(line()?.dataset.memoryWriterLine).toBe("memoryOff");
    expect(action()).toBeNull();
});

it("asks before recording a marked greeting repair and a confirmed turn and cancels when declined", async () => {
    install([message("u0", "user", "Hello"), message("a0", "char", "Welcome")]);
    serveMemory();
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected a solo character");
    owner.firstMessage = "어서 오세요";
    setChatMeta(ref, { fmIndex: -1 });
    const chat = findChat(ref)!;
    const repair = {
        id: "greeting",
        status: "active",
        sources: [],
        greeting: { fmIndex: -1, hash: memoryGreetingHash(owner.firstMessage) },
        rerecord: true,
    };
    const store = {
        readChatSource: () => ({ data: chat }),
        get: () => ({ data: owner }),
        memory: {
            forEachEvent: (_chaId: string, _chatId: string, visit: (event: typeof repair) => void) => visit(repair),
            readWriterSettings: () => ({ screening: { refusal: [], format: [] }, omitUserMessages: false }),
        },
    };
    // Keep the server module graph out of the client type check.
    const serverPath = "../../../../server/src/prompt/memory/structured/rebuild.ts";
    const { memoryWorkCost } = await import(/* @vite-ignore */ serverPath);
    const costRoute = "/api/memory/structured/c/k/cost?mode=record&turns=1&through=a0";
    serveResponseAt(costRoute, async () => {
        const cost: StructuredMemoryCostAnswer | null = await memoryWorkCost(
            store,
            ref,
            { mode: "record", turns: 1, through: "a0" },
            { name: "characters" },
        );
        return Response.json(cost);
    });
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    io.runServerJob.mockResolvedValue(previewAnswer({}));

    await open();
    click('[data-memory-writer-action="record"]');
    await settle();

    const estimatedTokens = memoryCostTokens(new TextEncoder().encode("HelloWelcome" + owner.firstMessage).length, 2);
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(
        language.structuredMemory.receipt.recordCost(2, estimatedTokens),
    );
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("shows a send's stale reason in the panel manifest", async () => {
    serveAnchoredEvent();
    const context = memoryReport();
    context.memory = {
        kind: "structuredMemory",
        tokens: 0,
        coverage: "gap",
        items: [],
        excluded: [{ id: "e", kind: "event", lane: "events", reason: "stale", staleReason: "moved" }],
        excludedTotal: 1,
    };
    io.runServerJob.mockResolvedValue(previewAnswer({ messages: [], context }));
    await open();
    await chooseTab("preview");
    click("[data-memory-preview-run]");
    await settle();
    expect(query('[data-memory-manifest-excluded="stale"]')?.textContent).toContain("Gate opened");
    expect(query('[data-memory-manifest-stale-reason="moved"]')?.textContent).toBe(
        language.structuredMemory.coverage.reasons.moved,
    );
});

it("writes and clears the chat highlight override from Settings without changing another chat", async () => {
    serveMemory();
    await open();
    await chooseTab("settings");
    const selector = "[data-memory-highlight-mode]";
    expect(target.querySelector<HTMLSelectElement>(selector)!.value).toBe("");
    for (const mode of ["none", "important", "all"]) {
        changeSelect(selector, mode);
        expect(findChat(ref)!.structuredMemoryHighlight).toBe(mode);
        expect(findChat({ ...ref, chatId: "other" })!.structuredMemoryHighlight).toBeUndefined();
    }
    changeSelect(selector, "");
    expect(findChat(ref)!.structuredMemoryHighlight).toBeUndefined();
});

it("shows the current custom mode on the panel and the stored custom mode on Log rows", async () => {
    const structured = settings.hypaV3Presets.items[0].settings.structured!;
    structured.fineTuning = true;
    io.authFetch.mockImplementation(async (url) => {
        if (url.includes("/coverage")) return Response.json(facts());
        if (url.includes("/runs"))
            return Response.json({
                revision: "r1",
                total: 1,
                next: null,
                runs: [{ id: "custom", result: "failed", customPrompt: true, error: "Missing scene", window: [] }],
            });
        throw new Error(`Unexpected request: ${url}`);
    });
    await open();
    await expandStatusRows();
    expect(query("[data-memory-custom-prompt]")?.textContent).toContain("Custom prompt");
    structured.fineTuning = false;
    flushSync();
    expect(query("[data-memory-custom-prompt]")).toBeNull();
    await chooseTab("log");
    expect(query('[data-memory-run="failed"]')?.textContent).toContain("Custom prompt");
});

it("writes and clears the chat language through chat edits and locks both Settings overrides while read-only", async () => {
    serveMemory();
    await open();
    await chooseTab("pages");
    expect(query("[data-memory-highlight-mode]")).toBeNull();
    await chooseTab("settings");
    const input = target.querySelector<HTMLInputElement>("[data-memory-language] input")!;
    const setLanguage = (value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
    };
    setLanguage("  Korean  ");
    expect(findChat(ref)!.structuredMemoryLanguage).toBe("Korean");
    expect(findChat({ ...ref, chatId: "other" })!.structuredMemoryLanguage).toBeUndefined();
    expect(chatHasUnackedWork(ref)).toBe(true);
    expect(hasUnsavedChatWork()).toBe(true);
    setLanguage("   ");
    expect(findChat(ref)!.structuredMemoryLanguage).toBeUndefined();
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(input.disabled).toBe(true);
    const highlight = target.querySelector<HTMLSelectElement>("[data-memory-highlight-mode]")!;
    expect(highlight.disabled).toBe(true);
    setLanguage("Blocked");
    highlight.value = "all";
    highlight.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(findChat(ref)!.structuredMemoryLanguage).toBeUndefined();
    expect(findChat(ref)!.structuredMemoryHighlight).toBeUndefined();
});

it("writes and clears the owner's instructions and keeps the textarea mounted while read-only", async () => {
    serveMemory();
    await open();
    await chooseTab("settings");
    const owner = () => characterList().find(({ chaId }) => chaId === ref.chaId)!;
    const field = () => target.querySelector<HTMLTextAreaElement>("[data-memory-owner-instructions] textarea");
    const type = (value: string) => {
        field()!.value = value;
        field()!.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const limit = STRUCTURED_MEMORY_LIMITS.ownerInstructionsChars;
    const count = () => query("[data-memory-owner-instructions-count]")!;
    type("Always record HP and MP.\n");
    expect(owner().structuredMemoryInstructions).toBe("Always record HP and MP.\n");
    expect(count().textContent).toContain(`25 / ${limit}`);
    expect(count().className).not.toContain("text-draculared");
    type("x".repeat(limit + 1));
    expect(count().className).toContain("text-draculared");
    type(" \n");
    expect(owner()).not.toHaveProperty("structuredMemoryInstructions");
    // The writer sends the text as written, so its popup must not preview it through CBS.
    target.querySelector<HTMLButtonElement>("[data-memory-owner-instructions] button")!.click();
    flushSync();
    expect(popUpEditorStore).toMatchObject({ open: true, mode: "literal" });
    closePopupEditorSession(popUpEditorStore.sessionId);
    flushSync();
    type("Kept while locked");
    const textarea = field()!;
    expect(textarea.readOnly).toBe(false);
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(field()).toBe(textarea);
    expect(textarea).toMatchObject({ readOnly: true, value: "Kept while locked" });
});

it("shows pending repairs from health on the writer line below paused", async () => {
    const contents = serveAdoptionContents();
    contents.adoption.adoptable = 0;
    const health = {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 1,
        unsupportedSections: 0,
        overBudgetSections: 0,
    };
    contents.health = health;
    await open();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("repair");
    expect(query("[data-memory-writer-action]")?.dataset.memoryWriterAction).toBe("record");
    health.paused = true;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("paused");
});

it.each([false, true])(
    "shows unavailable health without zero counts and keeps page inspection when live pages are over cap: %s",
    async (overCap) => {
        serveUnsupported();
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) => {
            const response = await fetch(url, init, options);
            if (url !== "/api/memory/structured/c/k") return response;
            return Response.json({
                ...(await response.json()),
                health: "unavailable",
                unsupportedPages: overCap ? [] : ["p", "q"],
                ...(overCap ? { unsupportedPagesUnavailable: true } : {}),
            });
        });
        await open();
        await expandStatusRows();
        const notice = query("[data-memory-health-unavailable]");
        expect(notice?.textContent).toContain("The health check is unavailable");
        expect(target.textContent).not.toMatch(/0 unsupported sections|0 pending repairs|Missing evidence \(0/);
        const button = notice!.querySelector<HTMLButtonElement>("button")!;
        expect(button.textContent?.trim()).toBe(overCap ? "View pages" : "Missing evidence");
        const storyTabLabels = [...target.querySelectorAll("[data-segment-btn]")].map((tab) => tab.textContent?.trim());
        expect(storyTabLabels.some((label) => label?.startsWith("Missing evidence"))).toBe(false);
        expect(query("[data-memory-panel-tools]")?.textContent?.trim()).toBe(
            overCap ? language.structuredMemory.panel.tools : `${language.structuredMemory.panel.tools} (2)`,
        );
        button.click();
        await settle();
        expect(query(`[data-memory-panel="${overCap ? "pages" : "unsupported"}"]`)).not.toBeNull();
        expect(query("[data-memory-panel-tools]")?.getAttribute("aria-pressed")).toBe(overCap ? "false" : "true");
        if (!overCap) {
            const toolTabLabels = [...target.querySelectorAll("[data-segment-btn]")].map((tab) =>
                tab.textContent?.trim(),
            );
            expect(toolTabLabels).toContain("Missing evidence (2 pages)");
        }
        expect(query('[data-memory-page="p"]')).not.toBeNull();
        expect(query('[data-memory-page="clear"]') !== null).toBe(overCap);
    },
);

it.each([0, 2])(
    "explains held updates alongside %s actionable events and leaves Apply now enabled",
    async (actionable) => {
        const contents = serveAdoptionContents();
        contents.adoption.adoptable = 0;
        contents.pendingPatchStatus = { actionable, held: 3 };
        if (contents.health === "unavailable") throw new Error("Expected available health");
        contents.health.pendingPatches = actionable + 3;
        await open();
        const line = query("[data-memory-pending-patches]");
        expect(line?.textContent).toContain(`Page updates waiting for ${actionable + 3} events`);
        expect(line?.textContent).toContain(`${actionable} events ready to apply · 3 events held`);
        if (!actionable) {
            expect(line?.textContent).toContain("Updates are held on pages in the trash or with every section locked.");
            expect(line?.textContent).toContain("Restore the pages or unlock sections");
        }
        const button = query("[data-memory-pending-patches-action]")!.closest("button")!;
        expect(button.textContent?.trim()).toBe("Apply now");
        expect(button.disabled).toBe(false);
    },
);

it("shows the paused writer from contents runs when health is unavailable", async () => {
    const contents = serveAdoptionContents();
    contents.adoption.adoptable = 0;
    contents.health = "unavailable";
    contents.runs = Array.from({ length: STRUCTURED_MEMORY_LIMITS.consecutiveFailures }, (_, i) => ({
        id: `failed-${i}`,
        result: "failed",
    }));
    await open();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("paused");
    expect(query("[data-memory-writer-line]")?.textContent).toContain(language.structuredMemory.receipt.paused);
    expect(query("[data-memory-writer-action]")?.dataset.memoryWriterAction).toBe("resume");

    contents.runs.push({ id: "recorded", result: "recorded" });
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("none");
    expect(query("[data-memory-writer-line]")?.textContent).not.toContain(
        language.structuredMemory.receipt.repairPending,
    );
});

it("shows a new chat's request-trigger writer warning from contents before its first send", async () => {
    install([]);
    const fetch = io.authFetch.getMockImplementation()!;
    let writerBlockingReason: "requestTrigger" | null = "requestTrigger";
    io.authFetch.mockImplementation(async (url, init, options) =>
        url === "/api/memory/structured/c/k"
            ? Response.json({ revision: "r1", pages: [], events: [], threads: [], runs: [], writerBlockingReason })
            : fetch(url, init, options),
    );
    await open();
    expect(query("[data-memory-writer-line]")?.textContent ?? "").toContain(
        language.structuredMemory.notAutomaticReasons.requestTrigger,
    );
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("notAutomatic");
    expect(io.runServerJob).not.toHaveBeenCalled();
    writerBlockingReason = null;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-writer-line]")?.textContent ?? "").not.toContain(
        language.structuredMemory.notAutomaticReasons.requestTrigger,
    );
});

it("uses the chat switch for the writer notice when it disagrees with the owner", async () => {
    serveMemory();
    const owner = characterList().find(({ chaId }) => chaId === "c")!;
    setChatMeta(ref, { memoryEnabled: false });
    await open();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).toBe("memoryOff");
    expect(query("[data-memory-writer-action]")).toBeNull();
    owner.supaMemory = false;
    setChatMeta(ref, { memoryEnabled: true });
    await settle();
    expect(query("[data-memory-writer-line]")?.dataset.memoryWriterLine).not.toBe("memoryOff");
    expect(query("[data-memory-writer-action]")?.dataset.memoryWriterAction).toBe("record");
});

it("App mounts the selected chat's panel independently per chat", async () => {
    loadedStore.set(false);
    setChatMeta(ref, { memoryMode: "structuredMemory" });
    setChatMeta({ ...ref, chatId: "other" }, { memoryMode: "hypaV3" });
    const { default: App } = await import("../../../App.svelte");
    trackPanelMount(mount(App, { target }));
    flushSync();
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query("[data-risu-memory-task]")).toBeNull();
    selectChat("c", "other");
    flushSync();
    await settle();
    expect(query("[data-memory-panel]")).toBeNull();
    expect(query("[data-risu-memory-task]")).not.toBeNull();
    selectChat("c", "k");
    flushSync();
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query("[data-risu-memory-task]")).toBeNull();
});

it("shows the chat preset's manual cadence and follows the default when its preset is deleted", async () => {
    const { createHypaV3Preset } = await import("../../../../shared/hypaV3Presets.ts");
    serveMemory();
    settings.hypaV3Presets.items[0].settings.structured!.cadence = "everyTurn";
    settings.hypaV3Presets.items.push(
        createHypaV3Preset("Manual chat", { structured: { cadence: "manual" } }, "manual-chat"),
    );
    setChatMeta(ref, { memoryPresetId: "manual-chat" });
    await open();
    const line = () => query("[data-memory-writer-line]")?.textContent;
    expect(line()).toContain(language.structuredMemory.notAutomaticReasons.manual);
    settings.hypaV3Presets.items = settings.hypaV3Presets.items.filter(({ id }) => id !== "manual-chat");
    await settle();
    expect(line()).not.toContain(language.structuredMemory.notAutomaticReasons.manual);
    expect(findChat(ref)).toHaveProperty("memoryPresetId", "manual-chat");
    expect(settings.hypaV3Presets.selectedId).toBe("memory");
});

it("shows one plugin warning above the Structured Memory preview only while withheld", async () => {
    const { pluginFixture } = await import("src/ts/plugins/tests/pluginsMock");
    const device = await import("src/ts/plugins/devicePlugins");
    settings.plugins = [pluginFixture("notes"), pluginFixture("search")];
    io.runServerJob.mockResolvedValue(
        previewAnswer({
            messages: [{ role: "system", content: "Preview memory" }],
            context: memoryReport(),
            memoryBlock: [0],
        }),
    );
    await open();
    await chooseTab("preview");
    try {
        for (const withheld of [true, false]) {
            await device.setPluginOffHere("notes", withheld);
            await device.setPluginOffHere("search", withheld);
            click("[data-memory-preview-run]");
            await settle();
            const result = query("[data-memory-preview-block]")!;
            expect(result.textContent).toContain("Preview memory");
            const notes = target.querySelectorAll("[data-memory-preview-withheld]");
            expect(notes).toHaveLength(withheld ? 1 : 0);
            if (withheld) {
                expect(notes[0].textContent).toContain("notes, search");
                expect(notes[0].compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            }
        }
    } finally {
        await device.setPluginOffHere("notes", false);
        await device.setPluginOffHere("search", false);
    }
});

it("counts only asymmetric facts on the Facts tab badge and remembers Story/Tool tabs across toggles", async () => {
    const state = serveMemory();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") {
            return Response.json({
                revision: state.revision,
                pages: [{ id: "p", title: "The gate", type: "location" }],
                trash: [],
                events: [],
                threads: [],
                facts: [
                    { id: "f-common", visibility: "common" },
                    { id: "f-believes", visibility: "common", believes: true },
                    { id: "f-secret", visibility: "secret" },
                    {
                        id: "f-suppressed-secret",
                        visibility: "secret",
                        suppressed: true,
                    },
                ],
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
        return fetch(url, init, options);
    });
    await open();

    const tabs = language.structuredMemory.panel;
    const labels = () =>
        [
            ...target.querySelectorAll<HTMLButtonElement>(
                `[role="group"][aria-label="${tabs.sections}"] [data-segment-btn]`,
            ),
        ].map((button) => button.textContent?.trim());

    expect(labels()).toContain(`${tabs.facts} (2)`);
    await chooseTab("threads");
    click("[data-memory-panel-tools]");
    await settle();
    expect(query('[data-memory-panel="settings"]')).not.toBeNull();
    await chooseTab("log");
    click("[data-memory-panel-tools]");
    await settle();
    expect(query('[data-memory-panel="threads"]')).not.toBeNull();
    click("[data-memory-panel-tools]");
    await settle();
    expect(query('[data-memory-panel="log"]')).not.toBeNull();
});

const otherContentsRoute = "/api/memory/structured/c/other";
/** Contents of the open chat and of the chat a test switches to, which has nothing to choose. */
function serveChoiceContents() {
    const contents = serveAdoptionContents();
    const other = { ...contents, adoption: { adoptable: 0, declined: false, resettable: false } };
    serveResponseAt(otherContentsRoute, () => Response.json(other));
    return contents;
}
/** What reached the server: every write request and every job. */
const sentWrites = () => [
    ...io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST").map(([url]) => url),
    ...io.runServerJob.mock.calls.map(([chat]) => chat),
];
async function showOtherChat() {
    selectChat("c", "other");
    await settle();
    expect(io.authFetch.mock.calls.filter(([url]) => url === otherContentsRoute)).not.toHaveLength(0);
}

const rebuildText = language.structuredMemory.rebuild;
/** Rebuild stands for every priced offer: start over and fill gaps ask and send through the same step. */
const askedChoices = {
    "Decline adoption": {
        button: "[data-memory-decline-action]",
        question: language.structuredMemory.adopt.declineConfirm,
    },
    Reset: { button: "[data-memory-reset-action]", question: language.structuredMemory.adopt.resetConfirm },
    Rebuild: {
        button: '[data-memory-rebuild-action="rebuild"]',
        question: rebuildText.confirmRebuild(rebuildText.cost(1, 1700)),
    },
    "Start over with no turn to record": {
        button: '[data-memory-rebuild-action="fresh"]',
        question: rebuildText.confirmFreshEmpty,
    },
};
const changesWhileAsked = {
    "the chat switches": showOtherChat,
    "the panel closes": async () => {
        await unmountPanel();
        expect(query("[data-memory-panel-refresh]")).toBeNull();
    },
    "a send makes the panel read-only": async () => {
        releases.push(beginLocalSend(ref)!);
        await settle();
        await expandStatusRows();
        expect(query("[data-memory-panel-read-only]")).not.toBeNull();
    },
};
type AskedChoice = keyof typeof askedChoices;
type ChangeWhileAsked = keyof typeof changesWhileAsked;

it.each(
    (Object.keys(askedChoices) as AskedChoice[]).flatMap((choice) =>
        (Object.keys(changesWhileAsked) as ChangeWhileAsked[]).map((change) => ({ choice, change })),
    ),
)("$choice sends nothing when confirmed after $change", async ({ choice, change }) => {
    const contents = serveChoiceContents();
    contents.events = [{ id: "e", title: "Left behind", status: "active" }];
    contents.adoption = {
        adoptable: choice === "Decline adoption" ? 1 : 0,
        declined: false,
        resettable: choice === "Reset",
    };
    if (choice === "Start over with no turn to record") {
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) =>
            url.includes("/cost?")
                ? Response.json({ calls: 0, messages: 0, estimatedTokens: 0 })
                : fetch(url, init, options),
        );
    }
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    await open();
    const { button, question } = askedChoices[choice];
    if (button.includes("rebuild-action")) await chooseTab("settings");
    else await expandStatusRows();
    const answer = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
    press(button);
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(question);

    await changesWhileAsked[change]();
    answer.resolve(true);
    await settle();
    expect(sentWrites()).toEqual([]);
    expect(alertToast).not.toHaveBeenCalled();
    expect(alertError).not.toHaveBeenCalled();
});

const abandonRoute = "/api/memory/structured/c/k/rebuild/abandon";
const heldRebuild = { runId: "run", mode: "rebuild" as const, done: 1, total: 3, resumable: true };

it.each([
    { change: "the run still holds the panel read-only", outcome: "ends the run", sent: [abandonRoute] },
    { change: "the chat switches", outcome: "sends nothing", sent: [] },
    { change: "the panel closes", outcome: "sends nothing", sent: [] },
] as const)("Abandon $outcome when, at the answer, $change", async ({ change, sent }) => {
    const contents = serveChoiceContents();
    contents.adoption.adoptable = 0;
    contents.rebuild = heldRebuild;
    serveResponseAt(abandonRoute, () => Response.json({ revision: revision(1), abandoned: true }));
    await open();
    await expandStatusRows();
    const answer = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
    press("[data-memory-rebuild-abandon]");
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(rebuildText.abandonConfirm.rebuild);

    if (change === "the run still holds the panel read-only") {
        expect(query("[data-memory-panel-read-only]")?.textContent?.trim()).toBe(rebuildText.readOnly.rebuild);
    } else {
        await changesWhileAsked[change]();
    }
    answer.resolve(true);
    await settle();
    expect(sentWrites()).toEqual(sent);
    expect(alertError).not.toHaveBeenCalled();
});

it.each(["an adoption", "a started rebuild", "a refused Abandon"] as const)(
    "does not read the new chat's contents again when the answer to %s arrives after the chat switches",
    async (request) => {
        const contents = serveChoiceContents();
        contents.adoption.adoptable = request === "an adoption" ? 1 : 0;
        if (request === "a refused Abandon") contents.rebuild = heldRebuild;
        const answer = deferred<Response>();
        const job = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
        serveResponseAt("/api/memory/structured/c/k/adopt", () => answer.promise);
        serveResponseAt(abandonRoute, () => answer.promise);
        io.runServerJob.mockReturnValue(job.promise);
        vi.mocked(alertConfirm).mockResolvedValue(true);
        await open();
        if (request === "a started rebuild") await chooseTab("settings");
        else await expandStatusRows();
        press(
            {
                "an adoption": "[data-memory-adopt-action]",
                "a started rebuild": '[data-memory-rebuild-action="rebuild"]',
                "a refused Abandon": "[data-memory-rebuild-abandon]",
            }[request],
        );
        await settle();
        expect(sentWrites()).toHaveLength(1);

        await showOtherChat();
        const otherReads = () => io.authFetch.mock.calls.filter(([url]) => url === otherContentsRoute).length;
        const before = otherReads();
        job.resolve(previewAnswer({}));
        answer.resolve(
            request === "a refused Abandon"
                ? Response.json({ reason: "changed" }, { status: 409 })
                : Response.json({ revision: revision(2), adopted: 1, stale: 0 }),
        );
        await settle();
        expect(vi.mocked(request === "a refused Abandon" ? alertError : alertToast)).toHaveBeenCalledOnce();
        expect(otherReads()).toBe(before);
    },
);
