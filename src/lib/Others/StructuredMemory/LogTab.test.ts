import { flushSync } from "svelte";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import type { CustomModel } from "../../../../shared/database.ts";
import {
    MEMORY_INPUT_BREAKDOWN_BUCKETS,
    type MemoryStageUsage,
    type StructuredMemoryRunsSummary,
} from "../../../../shared/structuredMemory.ts";
import {
    chooseTab,
    click,
    deferred,
    open,
    query,
    reads,
    serveAdoptionContents,
    serveResponseAt,
    settle,
    setupStructuredMemoryPanel,
    target,
} from "./tests/panelHarness";

const io = vi.hoisted(() => ({
    selectSingleFileHandle: vi.fn<typeof import("src/ts/util").selectSingleFileHandle>(),
    runServerJob: vi.fn<typeof import("src/ts/process/serverCommands").runServerJob>(),
    authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
    downloadFile: vi.fn<typeof import("src/ts/globalApi.svelte").downloadFile>(),
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: io.authFetch }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupStructuredMemoryPanel(io);

const { log, pages, receipt, warningKinds } = language.structuredMemory;
const contentsPath = "/api/memory/structured/c/k";
const runsPath = `${contentsPath}/runs?cursor=0&view=summary`;
const summary = () => query("[data-memory-log-summary]")!;
const row = (kind = "record") => query(`[data-memory-run-kind="${kind}"]`)!;
const runHeader = (kind = "record") => row(kind).querySelector("button[aria-expanded]")!;
const round = (
    runs: Record<string, unknown>[],
    extra: Partial<{
        total: number;
        next: number;
        logGeneration: number;
        summary: StructuredMemoryRunsSummary | "unavailable";
    }> = {},
) => Response.json({ revision: "r1", next: null, total: runs.length, runs, ...extra });

function pressButton(container: ParentNode, label: string) {
    const button = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
    expect(button).toBeDefined();
    button!.click();
    flushSync();
}

const id = (first: string) => `${first.repeat(8)}-0000-4000-8000-000000000000`;

it("opens run details while current titles load and resolves live, trashed and stored references when they arrive", async () => {
    const live = id("a");
    const trashed = id("b");
    const savedInReceipt = id("c");
    const savedLabel = id("d");
    const deleted = id("e");
    const ended = id("f");
    const deletedThread = id("1");
    const arbitraryDiagnostic = id("2");
    const eventId = id("3");
    const contents = serveAdoptionContents();
    contents.adoption.adoptable = 0;
    await open();

    const held = deferred<Response>();
    serveResponseAt(contentsPath, () => held.promise);
    serveResponseAt(runsPath, () =>
        round(
            [
                {
                    id: "references",
                    result: "recorded",
                    eventId,
                    labels: { [live]: "Old live name", [trashed]: "Old trashed name", [savedLabel]: "Snapshot only" },
                    analysis: {
                        event: {
                            title: "Recorded scene",
                            participants: [live, trashed, savedInReceipt, savedLabel, deleted, "  initial draft "],
                            stateChanges: [{ pageId: live, section: "currentState", before: "lost", after: "found" }],
                            openThreads: { close: [ended, deletedThread] },
                        },
                        pageCandidates: [
                            { create: { title: "initial draft", type: "location" } },
                            { targetId: live, reason: "More details" },
                        ],
                    },
                    receipt: {
                        patchDeferred: true,
                        pages: [
                            {
                                pageId: live,
                                title: "Initial draft",
                                created: true,
                                sections: [{ heading: "Live facts" }],
                            },
                            { pageId: trashed, title: "Old trashed name", sections: [{ heading: "Archived facts" }] },
                            { pageId: savedInReceipt, title: "Receipt only", sections: [{ heading: "currentState" }] },
                        ],
                        refused: [{ candidate: { targetId: savedLabel }, refusal: "unknownTarget" }],
                        warnings: [
                            { kind: "endedThread", detail: ended },
                            { kind: "unknownThread", detail: deletedThread },
                            {
                                kind: "patchConflict",
                                detail: arbitraryDiagnostic,
                                pageId: live,
                                heading: "currentState",
                            },
                        ],
                    },
                },
            ],
            { total: 2, next: 1 },
        ),
    );
    serveResponseAt(`${contentsPath}/runs?cursor=1&revision=r1&view=summary`, () =>
        round([{ id: "older", result: "skipped" }], { total: 2 }),
    );
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");
    expect(row().textContent).toContain(log.deferredPatch);
    expect(row().textContent).toContain("Receipt only");
    expect(row().textContent).toContain("Snapshot only");
    expect(row().textContent).toContain(log.deletedThread);

    const titleReads = () => io.authFetch.mock.calls.filter(([url]) => url === contentsPath).length;
    const readsBeforePaging = titleReads();
    pressButton(target, log.loadMore);
    await settle();
    expect(target.querySelectorAll("[data-memory-run]")).toHaveLength(2);
    expect(titleReads()).toBe(readsBeforePaging);

    contents.pages = [{ id: live, title: "Renamed live page", type: "location", bytes: 1 }];
    contents.trash = [{ id: trashed, title: "In the trash", bytes: 1 }];
    contents.threads = [{ id: ended, title: "Ended thread title", state: "done", bytes: 1 }];
    contents.events = [{ id: eventId, title: "Recorded scene", status: "active", pendingPatch: true, bytes: 1 }];
    held.resolve(Response.json(contents));
    await settle();

    expect(runHeader().textContent).toContain(log.pendingPatch);
    expect(runHeader().textContent).not.toContain(log.deferredPatch);
    const details = row();
    for (const label of [
        "Renamed live page",
        "In the trash",
        "Receipt only",
        "Snapshot only",
        log.deletedPage,
        log.deletedThread,
        "Ended thread title",
        pages.headings.currentState,
        warningKinds.endedThread,
        arbitraryDiagnostic,
        log.appliedChanges,
        log.newPage,
        log.updateCandidate,
        receipt.refused,
    ]) {
        expect(details.textContent).toContain(label);
    }
    for (const raw of [
        live,
        trashed,
        savedInReceipt,
        savedLabel,
        deleted,
        ended,
        deletedThread,
        "Initial draft",
        "Old live name",
    ]) {
        expect(details.textContent).not.toContain(raw);
    }
    expect(details.querySelector(`[title="${deleted}"]`)?.textContent).toBe(log.deletedPage);
    expect(details.querySelector(`[title="${deletedThread}"]`)?.textContent).toBe(log.deletedThread);
    const buttons = [...details.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(buttons.filter((label) => label === "Renamed live page")).toHaveLength(7);
    expect(buttons.filter((label) => label === "In the trash")).toHaveLength(1);
    const applied = [...details.querySelectorAll("h3")].find(
        (heading) => heading.textContent === log.appliedChanges,
    )!.parentElement!;
    const changes = [...applied.querySelector("ul")!.children];
    expect(
        changes.map((change) => [...change.querySelectorAll("button")].map((button) => button.textContent?.trim())),
    ).toEqual([["Renamed live page", "Live facts"], ["In the trash", "Archived facts"], []]);
    expect(changes[2].textContent).toContain("Receipt only");
    expect(changes[2].textContent).toContain(pages.headings.currentState);
});

it("renders a draft participant as plain text when its receipt title matches two pages", async () => {
    const north = id("a");
    const south = id("b");
    const contents = serveAdoptionContents();
    contents.pages = [
        { id: north, title: "North Gate", type: "location", bytes: 1 },
        { id: south, title: "South Gate", type: "location", bytes: 1 },
    ];
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "recording",
                result: "recorded",
                analysis: { event: { participants: ["Old Gate"] } },
                receipt: {
                    pages: [
                        { pageId: north, title: "old gate", created: true },
                        { pageId: south, title: " OLD GATE ", created: true },
                    ],
                },
            },
        ]),
    );
    await open();
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");

    const participants = [...row().querySelectorAll("p")].find((p) =>
        p.textContent.trim().startsWith(`${log.participants}:`),
    );
    expect(participants?.querySelector("button")).toBeNull();
    expect(participants?.querySelector("span")?.textContent).toBe("Old Gate");
});

it("shows the deferred badge when a stale event still has a pending patch", async () => {
    const eventId = id("a");
    const contents = serveAdoptionContents();
    contents.events = [{ id: eventId, title: "Opening", status: "stale", pendingPatch: true, bytes: 1 }];
    serveResponseAt(runsPath, () =>
        round([{ id: "recording", result: "recorded", eventId, receipt: { patchDeferred: true } }]),
    );
    await open();
    await chooseTab("log");

    expect(runHeader().textContent).toContain(log.deferredPatch);
    expect(runHeader().textContent).not.toContain(log.pendingPatch);
});

it("keeps the log usable when current contents cannot be read", async () => {
    const page = id("a");
    serveAdoptionContents();
    await open();
    serveResponseAt(contentsPath, () => Promise.reject(new Error("Unavailable")));
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "saved",
                result: "recorded",
                labels: { [page]: "Saved participant" },
                analysis: { event: { participants: [page] } },
            },
        ]),
    );
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");
    expect(row().textContent).toContain("Saved participant");
    expect(row().textContent).not.toContain(page);
    expect(query("[data-memory-log] [role='alert']")).toBeNull();
});

it("renders stage usage and normalized prompt slots with reactive custom model names", async () => {
    const custom: CustomModel = {
        id: "xcustom:::log",
        internalId: "log",
        name: "Log model",
        url: "",
        format: 0,
        tokenizer: 1,
        params: "",
        flags: [],
    };
    settings.customModels = [custom];
    const stages: MemoryStageUsage[] = [
        {
            stage: "analysis",
            calls: 1,
            inputTokens: 30,
            outputTokens: 10,
            durationMs: 800,
            model: custom.id,
            modelName: "Saved stage model",
            status: "ok",
            inputBreakdown: Object.fromEntries(MEMORY_INPUT_BREAKDOWN_BUCKETS.map((key) => [key, 5])),
        },
        {
            stage: "compact",
            calls: 2,
            inputTokens: 50,
            outputTokens: 10,
            durationMs: 1200,
            inputBreakdown: { sections: 40, system: 10, estimated: true },
        },
        { stage: "patch", calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, status: "deferred" },
        { stage: "analysis", calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, status: "reused" },
    ];
    const startedAt = Date.now();
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "detailed",
                kind: "record",
                result: "recorded",
                trigger: "auto",
                inputTokens: 80,
                outputTokens: 20,
                durationMs: 2000,
                startedAt,
                model: custom.id,
                modelName: "Saved run model",
                usage: { stages },
            },
        ]),
    );
    await open();
    await chooseTab("log");
    const header = runHeader();
    expect(header.textContent).toContain(custom.name);
    expect(header.textContent).toContain(log.triggers.auto);
    expect(header.textContent).toContain(log.seconds(2000));
    expect(header.textContent).toContain(`${log.stageModels.compact} ×2`);
    expect(header.querySelector("time")?.dateTime).toBe(new Date(startedAt).toISOString());
    expect(header.textContent).toContain(receipt.tokensWithRatio(80, 20, 80, 20));
    const ratio = header.querySelector("[data-memory-token-ratio]")!;
    expect(ratio.querySelector(".bg-primary-500")).toHaveProperty("style.width", "80%");
    expect(ratio.querySelector(".bg-secondary-500")).toHaveProperty("style.width", "20%");
    click("[data-memory-run] button[aria-expanded]");

    const details = row();
    const analysis = details.querySelector('[data-memory-token-stage="analysis"]')!;
    for (const expected of [log.calls(1), log.seconds(800), receipt.tokens(30, 10), log.stageShare(40), custom.name]) {
        expect(analysis.textContent).toContain(expected);
    }
    const slots = [...analysis.querySelectorAll<HTMLElement>("[data-memory-slot]")];
    expect(slots.map((slot) => slot.dataset.memorySlot)).toEqual([...MEMORY_INPUT_BREAKDOWN_BUCKETS]);
    for (const [index, key] of MEMORY_INPUT_BREAKDOWN_BUCKETS.entries()) {
        expect(slots[index].textContent).toContain(log.slots[key]);
        expect(slots[index].textContent).toContain(log.slotTokens(5));
    }
    const widths = [...analysis.querySelectorAll<HTMLElement>("[data-memory-slot-bar] span")];
    const pct = `${100 / MEMORY_INPUT_BREAKDOWN_BUCKETS.length}%`;
    expect(widths.map((bucket) => bucket.style.width)).toEqual(Array(MEMORY_INPUT_BREAKDOWN_BUCKETS.length).fill(pct));
    expect(analysis.textContent).not.toContain(log.estimated);
    const compact = details.querySelector('[data-memory-token-stage="compact"]')!;
    expect(compact.textContent).toContain(log.estimated);
    expect(compact.textContent).toContain(log.calls(2));
    for (const status of ["deferred", "reused"] as const) {
        const stage = details.querySelector(`[data-memory-stage-status="${status}"]`)!.closest("li")!;
        expect(stage.textContent).toContain(log.stageStatuses[status]);
        expect(stage.textContent).not.toContain("%");
        expect(stage.querySelector("[data-memory-stage-share], [data-memory-slot-bar]")).toBeNull();
    }

    settings.customModels = [{ ...custom, name: "New custom name" }];
    flushSync();
    expect(header.textContent).toContain("New custom name");
    expect(analysis.textContent).toContain("New custom name");
    settings.customModels = [];
    flushSync();
    expect(header.textContent).toContain("Saved run model");
    expect(analysis.textContent).toContain("Saved stage model");
    expect(details.textContent).not.toContain(custom.id);
});

it("pairs patch token counts with the target pages and event data labels", async () => {
    const patch: MemoryStageUsage = {
        stage: "patch",
        calls: 1,
        inputTokens: 30,
        outputTokens: 5,
        durationMs: 10,
        inputBreakdown: { cast: 11, previous: 19 },
    };
    serveResponseAt(runsPath, () =>
        round([{ id: "patch", result: "recorded", inputTokens: 30, outputTokens: 5, usage: { stages: [patch] } }]),
    );
    await open();
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");

    const stage = row().querySelector('[data-memory-token-stage="patch"]');
    expect(stage?.querySelector('[data-memory-slot="cast"]')?.textContent.trim()).toBe(
        `${log.slots.targetPages} · ${log.slotTokens(11)}`,
    );
    expect(stage?.querySelector('[data-memory-slot="previous"]')?.textContent.trim()).toBe(
        `${log.slots.eventData} · ${log.slotTokens(19)}`,
    );
});

it("shows legacy ratios and omits percentages for zero-token runs and summaries", async () => {
    let inputTokens = 75;
    let outputTokens = 25;
    serveResponseAt(runsPath, () =>
        round([{ id: "legacy", result: "recorded", inputTokens, outputTokens, model: "xcustom:::gone" }]),
    );
    await open();
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");
    expect(row().textContent).toContain(log.legacyBreakdown);
    expect(row().textContent).toContain(log.deletedCustomModel);
    expect(row().textContent).not.toContain("xcustom:::gone");
    expect(row().querySelectorAll("[data-memory-token-ratio]")).toHaveLength(2);
    expect(row().querySelector("[data-memory-token-stage]")).toBeNull();

    inputTokens = 0;
    outputTokens = 0;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(summary().textContent).toContain(log.totalTokens(0));
    expect(summary().textContent).toContain(log.averageTokens(0));
    expect(row().textContent).toContain(receipt.tokens(0, 0));
    expect(query("[data-memory-token-ratio]")).toBeNull();
    expect(target.textContent).not.toContain("%");
});

it("retains the whole-chat summary across pages and aggregates loaded runs after refresh", async () => {
    const first = {
        id: "first",
        result: "recorded",
        inputTokens: 30,
        outputTokens: 10,
        usage: { stages: [{ stage: "analysis", calls: 1, inputTokens: 30, outputTokens: 10, durationMs: 1 }] },
    };
    const older = { id: "older", result: "failed", inputTokens: 10, outputTokens: 0, receipt: { patchDeferred: true } };
    const wholeChat: StructuredMemoryRunsSummary = {
        totalRuns: 5,
        inputTokens: 150,
        outputTokens: 50,
        failedRuns: 2,
        deferredRuns: 3,
        detailedRuns: 2,
        durationMs: 3,
        byKind: { record: { runs: 5, inputTokens: 150, outputTokens: 50 } },
        byStage: { analysis: { calls: 2, inputTokens: 60, outputTokens: 20 } },
    };
    let reported: StructuredMemoryRunsSummary | "unavailable" | undefined = wholeChat;
    serveResponseAt(runsPath, () => round([first], { total: 5, next: 1, summary: reported }));
    serveResponseAt(`${contentsPath}/runs?cursor=1&revision=r1&view=summary`, () => round([older], { total: 5 }));
    await open();
    await chooseTab("log");
    for (const value of [
        log.wholeChat,
        log.totalTokens(200),
        log.averageTokens(40),
        log.failedRuns(2),
        log.deferredRuns(3),
        log.byStage,
        log.byKind,
        log.detailedRuns(2, 5),
        receipt.tokensWithRatio(150, 50, 75, 25),
    ]) {
        expect(summary().textContent).toContain(value);
    }
    pressButton(target, log.loadMore);
    await settle();
    expect(summary().textContent).toContain(log.wholeChat);
    expect(summary().textContent).toContain(log.totalTokens(200));

    reported = "unavailable";
    click("[data-memory-panel-refresh]");
    await settle();
    expect(summary().textContent).toContain(log.loadedRuns);
    expect(summary().textContent).toContain(log.totalTokens(40));
    pressButton(target, log.loadMore);
    await settle();
    expect(summary().textContent).toContain(log.totalTokens(50));
    expect(summary().textContent).toContain(log.averageTokens(25));
    expect(summary().textContent).toContain(log.failedRuns(1));
    expect(summary().textContent).toContain(log.deferredRuns(1));
    expect(summary().textContent).toContain(log.detailedRuns(1, 2));

    reported = wholeChat;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(summary().textContent).toContain(log.wholeChat);
    reported = undefined;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(summary().textContent).toContain(log.loadedRuns);
    expect(summary().textContent).toContain(log.totalTokens(40));
});

it("filters loaded recordings, page updates, chapters and reviews without requesting older runs", async () => {
    serveResponseAt(runsPath, () =>
        round(
            [
                {
                    id: "record",
                    result: "recorded",
                    receipt: { warnings: [{ kind: "unknownThread", detail: "No thread" }] },
                },
                {
                    id: "flush",
                    result: "recorded",
                    kind: "flush",
                    subject: { kind: "flush", events: 3, pages: 2, eventTitles: ["The train left"] },
                },
                {
                    id: "chapter",
                    result: "recorded",
                    kind: "chapter",
                    subject: { kind: "chapter", title: "Before dawn", events: 2, remake: true },
                },
                {
                    id: "review",
                    result: "failed",
                    kind: "threadReview",
                    subject: { kind: "threadReview", threads: 4, verdicts: { done: 1, cancelled: 1, keep: 2 } },
                    error: "No connection",
                },
            ],
            { total: 8, next: 4 },
        ),
    );
    await open();
    await chooseTab("log");
    expect(runHeader("flush").textContent).toContain(log.flushSubject(3));
    expect(runHeader("chapter").textContent).toContain("Before dawn");
    expect(runHeader("threadReview").textContent).toContain(log.threadReviewSubject(4));
    for (const [kind, details] of [
        ["flush", [log.flushPages(2), "The train left"]],
        ["chapter", [log.chapterSubject(2), log.chapterRemade]],
        ["threadReview", [log.reviewVerdicts(1, 1, 2), "No connection"]],
    ] as const) {
        click(`[data-memory-run-kind="${kind}"] button[aria-expanded]`);
        for (const detail of details) expect(row(kind).textContent).toContain(detail);
    }
    const visibleKinds = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-run-kind]")].map((run) => run.dataset.memoryRunKind);
    for (const [filter, expected] of [
        ["record", ["record"]],
        ["flush", ["flush"]],
        ["review", ["chapter", "threadReview"]],
        ["issues", ["record", "threadReview"]],
        ["all", ["record", "flush", "chapter", "threadReview"]],
    ] as const) {
        pressButton(target, log.filters[filter]);
        expect(visibleKinds()).toEqual(expected);
    }
    expect(target.textContent).toContain(log.loadMore);
    expect(reads("runs")).toHaveLength(1);
});

it("renders unparsed model answers as plain text", async () => {
    const literal = '<img src="x" onerror="alert(1)"> <strong>Text</strong>';
    serveResponseAt(runsPath, () =>
        round([{ id: "parse-failure", result: "failed", model: literal, answer: literal }]),
    );
    await open();
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");
    expect(runHeader().textContent).toContain(literal);
    expect(query("[data-memory-run-answer]")?.textContent).toBe(literal);
    expect(row().querySelector("img, strong, [onerror]")).toBeNull();
});

it("loads a summary first and reuses its details after collapsing the card", async () => {
    const summary = { id: "on-demand", result: "failed", model: "Writer", detailOmitted: true };
    const detailPath = `${contentsPath}/runs/on-demand?revision=r1`;
    const detail = deferred<Response>();
    serveResponseAt(runsPath, () => round([summary]));
    serveResponseAt(detailPath, () => detail.promise);
    const requests = () => reads("runs").map(([url]) => url);

    await open();
    await chooseTab("log");
    expect(runHeader().textContent).toContain("Writer");
    expect(requests()).toEqual([runsPath]);

    click("[data-memory-run] button[aria-expanded]");
    await settle();
    expect(requests()).toEqual([runsPath, detailPath]);
    expect(query("[data-memory-run-answer]")).toBeNull();
    detail.resolve(
        Response.json({
            revision: "r1",
            run: { id: summary.id, result: summary.result, model: summary.model, answer: "Stored diagnostic detail" },
        }),
    );
    await settle();
    expect(query("[data-memory-run-answer]")?.textContent).toBe("Stored diagnostic detail");

    click("[data-memory-run] button[aria-expanded]");
    expect(query("[data-memory-run-answer]")).toBeNull();
    click("[data-memory-run] button[aria-expanded]");
    await settle();
    expect(query("[data-memory-run-answer]")?.textContent).toBe("Stored diagnostic detail");
    expect(requests()).toEqual([runsPath, detailPath]);
});

it.each(["pagination", "details"])("refreshes the Log when eviction invalidates %s", async (read) => {
    let generation = 0;
    serveResponseAt(runsPath, () =>
        generation === 0
            ? round([{ id: "stale", result: "failed", model: "Old writer", detailOmitted: true }], {
                  logGeneration: 0,
                  total: 2,
                  next: 1,
              })
            : round([{ id: "fresh", result: "recorded", model: "New writer" }], { logGeneration: 1 }),
    );
    const stalePath =
        read === "pagination"
            ? `${contentsPath}/runs?cursor=1&revision=r1&logGeneration=0&view=summary`
            : `${contentsPath}/runs/stale?revision=r1&logGeneration=0`;
    serveResponseAt(stalePath, () => Response.json({ reason: "changed" }, { status: 409 }));
    await open();
    await chooseTab("log");
    expect(runHeader().textContent).toContain("Old writer");
    generation++;
    if (read === "pagination") pressButton(target, log.loadMore);
    else click("[data-memory-run] button[aria-expanded]");
    await settle();
    expect(reads("runs").map(([url]) => url)).toEqual([runsPath, stalePath, runsPath]);
    expect(runHeader().textContent).toContain("New writer");
    expect(target.textContent).not.toContain("Old writer");
});

it("mounts up to 100 runs, moves between windows and starts filtered runs from the first window", async () => {
    const runs = Array.from({ length: 102 }, (_, index) => ({
        id: `run-${index}`,
        kind: "record",
        result: "recorded",
        modelName: `Model ${index}`,
    }));
    await open();
    serveResponseAt(runsPath, () => round(runs.slice(0, 100), { total: 102, next: 100 }));
    serveResponseAt(`${contentsPath}/runs?cursor=100&revision=r1&view=summary`, () =>
        round(runs.slice(100), { total: 102 }),
    );
    await chooseTab("log");
    const rows = () => [...target.querySelectorAll("li[data-memory-run]")];
    const { next, previous } = language.listWindow;
    expect(rows()).toHaveLength(100);

    pressButton(target, log.loadMore);
    await settle();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain("Model 100");
    pressButton(target, previous);
    expect(rows()).toHaveLength(100);
    expect(rows()[0].textContent).toContain("Model 0");
    pressButton(target, next);
    expect(rows()).toHaveLength(2);
    pressButton(target, log.filters.record);
    expect(rows()).toHaveLength(100);
    expect(rows()[0].textContent).toContain("Model 0");
    expect(reads("runs")).toHaveLength(2);
});

it("shows compact run subjects and usage in Chapters and reviews", async () => {
    const contents = serveAdoptionContents();
    contents.pages = [{ id: "p", title: "Harbor", type: "location", bytes: 1 }];
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "compact",
                kind: "compact",
                result: "recorded",
                trigger: "manual",
                inputTokens: 30,
                outputTokens: 10,
                subject: {
                    kind: "compact",
                    pageId: "p",
                    title: "Harbor",
                    heading: "Facts",
                    fromChars: 90,
                    bodyChars: 45,
                },
                usage: { stages: [{ stage: "compact", calls: 1, inputTokens: 30, outputTokens: 10, durationMs: 0 }] },
            },
            { id: "writer", result: "recorded" },
        ]),
    );
    await open();
    await chooseTab("log");
    pressButton(target, log.filters.review);
    expect(target.querySelectorAll("[data-memory-run]")).toHaveLength(1);
    expect(runHeader("compact").textContent).toContain(log.kinds.compact);
    expect(runHeader("compact").textContent).toContain(log.results.done);
    expect(runHeader("compact").textContent).not.toContain(log.results.recorded);
    click('[data-memory-run-kind="compact"] button[aria-expanded]');
    const details = row("compact");
    expect(details.textContent).toContain(log.compactSubject("Harbor", "Facts"));
    expect(details.textContent).toContain(log.compactChars(90, 45));
    expect(details.querySelector('[data-memory-token-stage="compact"]')?.textContent).toContain(receipt.tokens(30, 10));
    expect(details.textContent).toContain(log.calls(1));
});

it("shows Failed on failed compact runs and keeps Recorded on normal runs", async () => {
    serveAdoptionContents();
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "compact-fail",
                kind: "compact",
                result: "failed",
                trigger: "manual",
                subject: {
                    kind: "compact",
                    pageId: "p",
                    title: "Harbor",
                    heading: "Facts",
                    fromChars: 90,
                },
            },
            { id: "writer", kind: "record", result: "recorded" },
        ]),
    );
    await open();
    await chooseTab("log");
    expect(runHeader("compact").textContent).toContain(log.kinds.compact);
    expect(runHeader("compact").textContent).toContain(log.results.failed);
    expect(runHeader("compact").textContent).not.toContain(log.results.done);
    expect(runHeader("record").textContent).toContain(log.kinds.record);
    expect(runHeader("record").textContent).toContain(log.results.recorded);
    expect(runHeader("record").textContent).not.toContain(log.results.done);
});

it("formats relationship target labels in applied changes and localizes relationship warnings in Log", async () => {
    const contents = serveAdoptionContents();
    contents.pages = [{ id: "alice", title: "Alice", type: "character", bytes: 1 }];
    serveResponseAt(runsPath, () =>
        round([
            {
                id: "rel-run",
                kind: "record",
                result: "recorded",
                receipt: {
                    pages: [
                        {
                            pageId: "alice",
                            title: "Alice",
                            created: false,
                            sections: [
                                {
                                    heading: "relationships",
                                    relationshipId: "r1",
                                    relationshipTarget: "Bob",
                                    historyId: "h1",
                                    highlighted: "change",
                                },
                            ],
                        },
                    ],
                    warnings: [
                        { kind: "relationshipTooLong", pageId: "alice", heading: "relationships", detail: "Bob" },
                        { kind: "duplicateRelationship", pageId: "alice", heading: "relationships" },
                    ],
                },
            },
        ]),
    );
    await open();
    await chooseTab("log");
    click("[data-memory-run] button[aria-expanded]");
    const details = row();
    expect(details.textContent).toContain(`${pages.headings.relationships} (Bob)`);
    expect(details.textContent).toContain(warningKinds.relationshipTooLong);
    expect(details.textContent).toContain(warningKinds.duplicateRelationship);
});
