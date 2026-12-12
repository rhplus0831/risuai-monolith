// @vitest-environment node
import { createHash } from "node:crypto";
import path from "node:path";
import { readFileSync } from "node:fs";
import type { Message } from "../../../shared/database.ts";
import { LLMFormat, LLMProvider, LLMTokenizer, type LLMModel } from "../../../shared/llm.ts";
import { strFromU8, strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memoryEntityResolver, memoryTimestampText, storyTimeText } from "src/lib/Others/StructuredMemory/memoryText";
import { changeLanguage, language } from "src/lang";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import {
    greetingCited,
    memoryChapterMark,
    type MemoryChapter,
    type StructuredMemoryCoverageEvent,
    type MemoryEvent,
    type MemoryFact,
    type MemoryPage,
    type MemorySource,
    type MemoryThread,
    type StructuredMemoryImportFile,
    type StructuredMemoryImportRefusal,
} from "../../../shared/structuredMemory.ts";
import { packageFiles, packedMemory } from "./tests/structuredMemoryPackage";
import { setEpochMismatchListener, setResourceEpoch } from "../storage/resourceClient";
import {
    CHAT_MEMORY_WRITE_DEADLINE_MS,
    readStructuredMemoryCost,
    abandonStructuredMemoryRebuild,
    memoryMessageHash,
    memoryGreetingHash,
    memoryGreetingChanged,
    memoryPanelGreeting,
    memoryMessageHasher,
    reconcileMemoryCoverage,
    buildStructuredMemoryPackage,
    buildStructuredMemoryLog,
    readStructuredMemoryCoverage,
    readStructuredMemoryChapters,
    removeStructuredMemoryChapters,
    readStructuredMemoryStoryByIds,
    readStructuredMemoryRuns,
    findStructuredMemory,
    readStructuredMemoryFile,
    joinMemoryCoverage,
    memoryEventView,
    memoryRunView,
    memoryRunSummaryView,
    memoryTimelineRows,
    memoryChapterLayout,
    memoryChapterOutOfDate,
    memoryPageOrder,
    memoryFactPeople,
    parseMemoryPageOrder,
    parseMemoryPagesFolded,
    memoryPageHistoryView,
    memoryBlockEntries,
    memoryReceiptView,
    memoryTestResultView,
    memoryWriterNotice,
    rankMemoryStatusRows,
    standingMemoryReport,
    newestAssistantMessageId,
    readStructuredMemoryContents,
    readStructuredMemoryHealth,
    readStructuredMemoryRecord,
    readStructuredMemorySceneBudget,
    structuredMemoryPageTool,
    importStructuredMemoryPackage,
    restoreStructuredMemory,
} from "./structuredMemory.svelte";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>() }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));

const ref = { chaId: "character/문", chatId: "chat/one" };
const base = "/api/memory/structured/character%2F%EB%AC%B8/chat%2Fone";
beforeEach(() => {
    authFetch.mockReset();
    setResourceEpoch("epoch");
});
afterEach(() => {
    vi.useRealTimers();
    setEpochMismatchListener(null);
    setResourceEpoch("");
});

it("ranks status rows from failures through held recording, runs, updates, and other notices", () => {
    const priority = [
        "transcriptFailure",
        "contentsFailure",
        "adoption",
        "writerPaused",
        "rebuildRun",
        "busy",
        "pendingPatches",
        "transcriptLoading",
        "writer",
        "healthUnavailable",
        "reset",
        "languageChange",
        "unsupportedFacts",
        "overBudgetSections",
        "customPrompt",
    ] as const;
    for (let i = 0; i < priority.length; i++) {
        const applying = priority.slice(i);
        const result = rankMemoryStatusRows([...applying].reverse());
        expect(result.shown[0]).toBe(priority[i]);
        expect(result.hidden).toEqual(applying.filter((row) => row !== priority[i] && row !== "rebuildRun"));
    }
});

it("keeps a rebuild run directly after a higher priority status row", () => {
    expect(rankMemoryStatusRows(["pendingPatches", "rebuildRun", "adoption", "contentsFailure"])).toEqual({
        shown: ["contentsFailure", "rebuildRun"],
        hidden: ["adoption", "pendingPatches"],
    });
});

it("shows a primary rebuild run once and hides lower priority status rows", () => {
    expect(rankMemoryStatusRows(["pendingPatches", "busy", "rebuildRun"])).toEqual({
        shown: ["rebuildRun"],
        hidden: ["busy", "pendingPatches"],
    });
});

it("keeps busy beside a higher priority status row only when keepBusy is set", () => {
    expect(rankMemoryStatusRows(["writerPaused", "busy", "pendingPatches"])).toEqual({
        shown: ["writerPaused"],
        hidden: ["busy", "pendingPatches"],
    });
    expect(rankMemoryStatusRows(["writerPaused", "busy", "pendingPatches"], { keepBusy: true })).toEqual({
        shown: ["writerPaused", "busy"],
        hidden: ["pendingPatches"],
    });
    expect(rankMemoryStatusRows(["adoption", "busy"], { keepBusy: true })).toEqual({
        shown: ["adoption", "busy"],
        hidden: [],
    });
    expect(rankMemoryStatusRows(["busy", "pendingPatches"], { keepBusy: true })).toEqual({
        shown: ["busy"],
        hidden: ["pendingPatches"],
    });
});

it("counts facts once per subject or holder and groups people by count with contents-order ties", () => {
    const pages = [
        { id: "zed", title: "Zed", type: "character" as const },
        { id: "bea", title: "Bea", type: "character" as const },
        { id: "ada", title: "Ada", type: "character" as const },
        { id: "silent", title: "Silent", type: "character" as const },
        { id: "harbor", title: "Harbor", type: "location" as const },
        { id: "scene", title: "Scene", type: "scene" as const },
        { id: "empty", title: "Empty note", type: "note" as const },
    ];
    const fact = (id: string, fields: Partial<MemoryFact>): MemoryFact => ({
        id,
        fact: id,
        visibility: "common",
        holders: [],
        quote: "",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
        ...fields,
    });
    const facts = [
        fact("both", {
            visibility: "secret",
            subjectPageId: "ada",
            holders: [
                { pageId: "ada", stance: "knows" },
                { pageId: "ada", stance: "believes" },
                { pageId: "zed", stance: "knows" },
            ],
        }),
        fact("shared", { subjectPageId: "bea", holders: [{ pageId: "ada", stance: "believes" }] }),
        fact("secret", { visibility: "secret", subjectPageId: "zed", holders: [{ pageId: "bea", stance: "knows" }] }),
        fact("subject-only", { subjectPageId: "ada" }),
        fact("unattached", {}),
        fact("missing", {
            visibility: "secret",
            subjectPageId: "missing",
            holders: [{ pageId: "trashed", stance: "knows" }],
        }),
        fact("scene", { subjectPageId: "scene", holders: [{ pageId: "harbor", stance: "knows" }] }),
    ];

    expect(memoryFactPeople(facts, pages)).toEqual({
        all: { facts: 7, secrets: 3 },
        characters: [
            { id: "ada", title: "Ada", type: "character", facts: 3, secrets: 1, unawareSecrets: 0 },
            { id: "zed", title: "Zed", type: "character", facts: 2, secrets: 1, unawareSecrets: 1 },
            { id: "bea", title: "Bea", type: "character", facts: 2, secrets: 1, unawareSecrets: 0 },
        ],
        others: [{ id: "harbor", title: "Harbor", type: "location", facts: 1, secrets: 0, unawareSecrets: 0 }],
        without: [{ id: "silent", title: "Silent", type: "character", facts: 0, secrets: 0, unawareSecrets: 0 }],
    });
});

it("orders pages by last-send usage, numeric case-insensitive title, or contents order", () => {
    const ten = { id: "ten", title: "Page 10" };
    const two = { id: "two", title: "Page 2" };
    const twenty = { id: "twenty", title: "Page 20" };
    const tied = { id: "tied", title: "page 2" };
    const rows = Object.freeze([ten, two, twenty, tied]);
    const used = new Set(["tied", "ten"]);
    const unused = new Set<string>();

    expect(memoryPageOrder(rows, "used", used)).toEqual([ten, tied, two, twenty]);
    expect(memoryPageOrder(rows, "used", unused)).toEqual([ten, two, twenty, tied]);
    for (const usedIds of [used, unused]) {
        expect(memoryPageOrder(rows, "name", usedIds)).toEqual([two, tied, ten, twenty]);
        expect(memoryPageOrder(rows, "contents", usedIds)).toEqual([ten, two, twenty, tied]);
    }
});

it("defaults an unknown saved page order to used", () => {
    expect(parseMemoryPageOrder("recent")).toBe("used");
    expect(parseMemoryPageOrder("used")).toBe("used");
    expect(parseMemoryPageOrder("name")).toBe("name");
    expect(parseMemoryPageOrder("contents")).toBe("contents");
});

it("reads saved folded page types and ignores the scene and unknown names", () => {
    expect(parseMemoryPagesFolded("location,scene,unknown,note")).toEqual(new Set(["location", "note"]));
    expect(parseMemoryPagesFolded("")).toEqual(new Set());
});

it("accepts well-formed run summaries on the first round and keeps the runs when an optional summary is malformed", async () => {
    const summary = {
        totalRuns: 2,
        inputTokens: 30,
        outputTokens: 10,
        durationMs: 3.5,
        failedRuns: 1,
        deferredRuns: 0,
        detailedRuns: 1,
        byKind: { record: { runs: 1, inputTokens: 20, outputTokens: 10 } },
        byStage: { analysis: { calls: 1, inputTokens: 20, outputTokens: 10 } },
    };
    const round = { revision: "r", total: 2, runs: [{ id: "a" }], next: null };
    for (const accepted of [summary, "unavailable"]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...round, summary: accepted }));
        expect(await readStructuredMemoryRuns(ref)).toEqual({ outcome: "ok", value: { ...round, summary: accepted } });
    }
    for (const invalid of [
        undefined,
        null,
        "busy",
        { ...summary, failedRuns: -1 },
        { ...summary, inputTokens: "30" },
        { ...summary, byKind: { record: { runs: 1 } } },
        { ...summary, byStage: { analysis: { calls: -1, inputTokens: 10, outputTokens: 0 } } },
        { ...summary, byStage: [] },
    ]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...round, summary: invalid }));
        expect(await readStructuredMemoryRuns(ref)).toEqual({ outcome: "ok", value: round });
    }
    authFetch.mockResolvedValueOnce(Response.json({ ...round, summary }));
    expect(await readStructuredMemoryRuns(ref, 2, "r")).toEqual({ outcome: "ok", value: round });
});

it("keeps run metadata, existing-page references and all applied page changes with their available history ids", () => {
    const receipt = {
        state: "recorded",
        patchDeferred: true,
        eventId: "saved-event",
        pages: [
            { pageId: "new", title: "New page", created: true },
            { pageId: "relationships", title: "Contacts", created: false },
            {
                pageId: "updated",
                title: "Updated page",
                created: false,
                sections: [
                    { heading: "state", historyId: "history", highlighted: "edit" },
                    { heading: "goals" },
                    { heading: "inventory", historyId: 123 },
                    { heading: 3 },
                ],
            },
        ],
        refused: [{ candidate: { targetId: "existing" }, refusal: "missingTarget" }],
        warnings: [{ kind: "unknownHeading", detail: "detail", pageId: "updated", heading: "goals" }],
    };
    const stage = {
        stage: "patch",
        calls: 1,
        inputTokens: 20,
        outputTokens: 10,
        durationMs: 0.5,
        model: "id",
        modelName: "Patch model",
        status: "ok",
    };
    const view = memoryRunView({
        kind: "flush",
        trigger: "manual",
        startedAt: 1000,
        modelName: "Run model",
        usage: {
            stages: [
                { ...stage, inputBreakdown: { system: 8, cast: -1, unrelated: 100, estimated: true } },
                { ...stage, stage: "bogus" },
                { ...stage, calls: "1" },
                null,
            ],
        },
        labels: { existing: "Old name", noisy: ["bad"], blank: " " },
        subject: { kind: "flush", events: 1, pages: 3, eventTitles: ["Opened gate", null] },
        analysis: { pageCandidates: [{ targetId: "existing", reason: "Named in the event", confidence: 0.9 }] },
        receipt,
    });
    expect(view).toMatchObject({
        kind: "flush",
        trigger: "manual",
        startedAt: 1000,
        modelName: "Run model",
        subject: { kind: "flush", events: 1, pages: 3, eventTitles: ["Opened gate"] },
        eventId: "saved-event",
        patchDeferred: true,
        candidates: [{ targetId: "existing", title: "existing", created: false }],
        refused: [{ targetId: "existing", candidate: "existing", refusal: "missingTarget" }],
        warnings: [{ kind: "unknownHeading", detail: "detail", pageId: "updated", heading: "goals" }],
    });
    expect(view.labels).toEqual({ existing: "Old name" });
    expect(view.usage).toEqual({ stages: [{ ...stage, inputBreakdown: { system: 8, estimated: true } }] });
    expect(view.changes).toEqual([
        { pageId: "new", title: "New page", created: true, sections: [] },
        { pageId: "relationships", title: "Contacts", created: false, sections: [] },
        {
            pageId: "updated",
            title: "Updated page",
            created: false,
            historyId: "history",
            sections: [
                { heading: "state", historyId: "history", kind: "edit" },
                { heading: "goals" },
                { heading: "inventory" },
            ],
        },
    ]);
    expect(memoryReceiptView(receipt, { newest: true, taskLive: false }).changes).toEqual([
        { pageId: "new", title: "New page" },
        { pageId: "updated", title: "Updated page", heading: "state", historyId: "history", kind: "edit" },
    ]);
    const malformed = memoryRunView({
        kind: ["record"],
        trigger: "unexpected",
        startedAt: Infinity,
        modelName: 1,
        usage: { stages: {} },
        labels: [],
        subject: { kind: "chapter", events: -1 },
        eventId: 1,
        receipt: { patchDeferred: "true" },
    });
    expect(malformed).toMatchObject({ kind: "record", patchDeferred: false, changes: [] });
    for (const field of ["trigger", "startedAt", "modelName", "usage", "labels", "subject", "eventId"]) {
        expect(malformed).not.toHaveProperty(field);
    }
});

it("totals loaded runs by kind and stage while counting failures, deferrals, and runs with detailed usage", () => {
    const analysis = { stage: "analysis", calls: 1, inputTokens: 8, outputTokens: 1, durationMs: 0.5 };
    const deferred = { stage: "patch", calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, status: "deferred" };
    const runs = [
        { result: "failed", inputTokens: 10, outputTokens: -1, durationMs: 2 },
        {
            result: "recorded",
            inputTokens: 8,
            outputTokens: 1,
            durationMs: 0.5,
            receipt: { patchDeferred: true },
            usage: { stages: [analysis, deferred] },
        },
        {
            kind: "flush",
            inputTokens: 12,
            outputTokens: 2,
            durationMs: 3,
            usage: { stages: [{ ...deferred, calls: 1, inputTokens: 12, outputTokens: 2, status: "ok" }] },
        },
        { kind: "chapter", usage: { stages: [deferred] } },
    ];
    expect(memoryRunSummaryView(runs.map(memoryRunView))).toEqual({
        totalRuns: 4,
        inputTokens: 30,
        outputTokens: 3,
        durationMs: 5.5,
        failedRuns: 1,
        deferredRuns: 2,
        detailedRuns: 3,
        byKind: {
            record: { runs: 2, inputTokens: 18, outputTokens: 1 },
            flush: { runs: 1, inputTokens: 12, outputTokens: 2 },
            chapter: { runs: 1, inputTokens: 0, outputTokens: 0 },
        },
        byStage: {
            analysis: { calls: 1, inputTokens: 8, outputTokens: 1 },
            patch: { calls: 1, inputTokens: 12, outputTokens: 2 },
        },
    });
});

it("resolves memory references by id before receipt draft titles and exposes missing ids only as tooltips", () => {
    const missing = "aaaaaaaa-0000-4000-8000-000000000000";
    const contents = {
        pages: [
            { id: "live", title: "Renamed" },
            { id: "unrelated", title: "Unrelated title" },
        ],
        trash: [{ id: "trash", title: "Trashed name" }],
        threads: [{ id: "live", title: "Saved thread" }],
    };
    const receipt = {
        pages: [
            { pageId: "live", title: " Old name " },
            { pageId: "trash", title: "Old trash title" },
            { pageId: "saved", title: "Snapshot" },
            { pageId: "other", title: " snapshot " },
        ],
    };
    const run = {
        labels: {
            live: "Stale live",
            trash: "Stale trash",
            saved: "Stale snapshot",
            labelled: "Label",
            "Old name": "Named in run",
        },
    };
    const pageLabel = memoryEntityResolver("page", { contents, receipt, run });
    expect(pageLabel("live")).toEqual({ label: "Renamed", id: "live", linkable: true });
    expect(pageLabel("trash")).toEqual({ label: "Trashed name", id: "trash", trashed: true });
    expect(pageLabel("saved")).toEqual({ label: "Snapshot" });
    expect(pageLabel("labelled")).toEqual({ label: "Label" });
    expect(pageLabel("Old name")).toEqual({ label: "Named in run" });
    expect(pageLabel("  OLD NAME")).toEqual({ label: "Renamed", id: "live", linkable: true });
    expect(pageLabel("OLD TRASH TITLE")).toEqual({ label: "Trashed name", id: "trash", trashed: true });
    expect(pageLabel("SNAPSHOT")).toEqual({ label: "SNAPSHOT" });
    expect(pageLabel("unrelated title")).toEqual({ label: "unrelated title" });
    expect(pageLabel(missing)).toEqual({
        label: language.structuredMemory.log.deletedPage,
        missing: true,
        title: missing,
    });
    const threadLabel = memoryEntityResolver("thread", { contents, receipt, run });
    expect(threadLabel("live")).toEqual({ label: "Saved thread", id: "live", linkable: true });
    expect(threadLabel("saved")).toEqual({ label: "Stale snapshot" });
    expect(threadLabel("  OLD NAME")).toEqual({ label: "  OLD NAME" });
    expect(threadLabel(missing)).toEqual({
        label: language.structuredMemory.log.deletedThread,
        missing: true,
        title: missing,
    });
});

it("formats stored run timestamps and leaves unreadable times blank", () => {
    const time = Date.UTC(2026, 10, 12, 15, 16);
    expect(memoryTimestampText(time)).toBe(new Date(time).toLocaleString());
    expect(memoryTimestampText(0)).toBe(new Date(0).toLocaleString());
    expect(memoryTimestampText(NaN)).toBe("");
    expect(memoryTimestampText(undefined)).toBe("");
});

it("returns a failed restore after 30 seconds without the response body", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
        const response = Response.json({ revision: "restored", restored: true });
        const readBody = vi.spyOn(response, "json").mockImplementation(() => new Promise(() => {}));
        authFetch.mockResolvedValueOnce(response);
        const result = vi.fn();
        const rejected = vi.fn();
        void restoreStructuredMemory(ref, { pages: [], events: [], threads: [] }).then(result, rejected);
        await vi.advanceTimersByTimeAsync(0);
        expect(authFetch).toHaveBeenCalledExactlyOnceWith(`${base}/restore`, expect.anything());
        expect(readBody).toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(29_999);
        expect(result).not.toHaveBeenCalled();
        expect(rejected).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(result).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed" }));
        expect(rejected).not.toHaveBeenCalled();
    } finally {
        vi.useRealTimers();
    }
});

const page = (id: string, body = "Current body"): MemoryPage => ({
    id,
    type: "location",
    title: "Place",
    aliases: [],
    contextMode: "auto",
    sections: [{ heading: "Facts", body, provenance: [], sources: [], locked: false, updatedAt: 1 }],
    links: [],
    history: [
        {
            id: "history",
            heading: "Facts",
            before: { body: "HISTORY MUST STAY OUT", provenance: [], sources: [] },
            kind: "edit",
            highlighted: false,
            at: 1,
        },
    ],
});
const event = (id: string, sources: MemorySource[] = [], summary = "Current summary"): MemoryEvent => ({
    id,
    title: `Event ${id}`,
    summary,
    status: "active",
    participants: [],
    storyTime: { text: "Morning" },
    keyLines: [],
    stateChanges: [],
    knowledge: [],
    relationshipShifts: [],
    openThreads: { add: [], close: [], transitions: [] },
    sources,
    writerRun: "run",
    createdRevision: 1,
});
const anchored = (index: number): MemorySource => ({ messageId: `m${index}`, hash: "hash", index });
const unanchored: MemorySource = { messageId: "lost", hash: null, index: null };
const round = (revision: string, pages: MemoryPage[], events: MemoryEvent[], next: number | null) =>
    Response.json({ revision, pages, events, next });
const NO_SCREENING = { refusal: [], format: [] };
const noThreads = (revision: string) => Response.json({ revision, threads: [], next: null });
const noFacts = (revision: string) => Response.json({ revision, facts: [], next: null });

it("reads well-shaped chapters with their revision and posts the selected chapter ids for removal", async () => {
    const first = { id: "arrival", title: "Arrival", synopsis: "They dock.", events: [{ id: "boat", mark: "a" }] };
    const last = { id: "departure", title: "Departure", synopsis: "They sail.", events: [{ id: "sail", mark: "b" }] };
    authFetch.mockResolvedValueOnce(
        Response.json({
            revision: "r4",
            chapters: [
                first,
                { ...first, id: "bad-title", title: null },
                { ...first, id: "long-synopsis", synopsis: "x".repeat(1201) },
                { ...first, id: "bad-member", events: [...first.events, { id: "other" }] },
                last,
            ],
        }),
    );
    expect(await readStructuredMemoryChapters(ref)).toEqual({
        outcome: "ok",
        value: { revision: "r4", chapters: [first, last] },
    });
    const [readUrl, readInit] = authFetch.mock.calls[0];
    expect(readUrl).toBe(`${base}/chapters`);
    expect(readInit?.method ?? "GET").toBe("GET");
    expect(new Headers(readInit?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");

    authFetch.mockResolvedValueOnce(Response.json({ removed: 2 }));
    expect(await removeStructuredMemoryChapters(ref, [first.id, last.id])).toEqual({
        outcome: "ok",
        value: { removed: 2 },
    });
    const [removeUrl, removeInit] = authFetch.mock.calls[1];
    expect(removeUrl).toBe(`${base}/chapters/remove`);
    expect(removeInit?.method).toBe("POST");
    expect(new Headers(removeInit?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    expect(JSON.parse(removeInit!.body as string)).toEqual({ ids: ["arrival", "departure"] });

    authFetch.mockResolvedValueOnce(Response.json({ chapters: [first] }));
    expect((await readStructuredMemoryChapters(ref)).outcome).toBe("failed");
});

it("places a loose event after the latest first-listed anchor of overlapping chapters", () => {
    const chapter = (id: string, members: string[]): MemoryChapter => ({
        id,
        title: id,
        synopsis: id,
        events: members.map((id) => ({ id, mark: "stored" })),
    });
    const rows = ["a2", "b1", "x", "a1", "b2"].map((id) => ({ id }));
    const elements = memoryChapterLayout(rows, [chapter("A", ["a1", "a2"]), chapter("B", ["b1", "b2"])], 10);
    // The helper returns story order. Read displays the elements newest first, with members still in story order.
    expect(
        elements
            .toReversed()
            .map((element) => [
                element.kind === "chapter" ? element.chapter.id : "group",
                element.events.map(({ id }) => id),
            ]),
    ).toEqual([
        ["group", ["x"]],
        ["A", ["a2", "a1"]],
        ["B", ["b1", "b2"]],
    ]);
});

it("marks changed, missing, retracted or reordered chapter members out of date and ignores loose events", () => {
    const date = { month: 3, day: 8 };
    const summary = "The gate stayed shut.";
    const row = (id: string, changes?: Partial<StructuredMemoryCoverageEvent>) => ({
        event: {
            id,
            title: "Gate watch",
            status: "active" as const,
            sources: [],
            messageIds: [],
            sourceIndex: null,
            ...changes,
        },
    });
    const first = row("first");
    const last = row("last");
    const loose = row("loose");
    // Identical marks keep a change in member order distinguishable only by the listed ids.
    const mark = memoryChapterMark("Gate watch", summary, date);
    const chapter = {
        id: "watch",
        title: "The watch",
        synopsis: "Two quiet shifts.",
        events: [
            { id: "first", mark },
            { id: "last", mark },
        ],
    };
    const story = (id: string) => ({ id, summary, storyTime: { text: "", date }, participants: [] });
    const stories = new Map([
        ["first", story("first")],
        ["last", story("last")],
    ]);
    const rows = [first, loose, last];
    const outOfDate = (currentRows = rows, currentStories = stories) =>
        memoryChapterOutOfDate(chapter, currentRows, currentStories);
    const edited = (change: Partial<ReturnType<typeof story>>) =>
        new Map(stories).set("last", { ...story("last"), ...change });

    expect(outOfDate(), "loose event between members").toBe(false);
    expect(outOfDate([first, loose, row("last", { title: "Gate opened" })]), "edited title").toBe(true);
    expect(outOfDate(rows, edited({ summary: "Someone arrived." })), "edited summary").toBe(true);
    const nextDay = { text: "", date: { month: 3, day: 9 } };
    expect(outOfDate(rows, edited({ storyTime: nextDay })), "changed date").toBe(true);
    expect(outOfDate([first, loose, row("last", { status: "retracted" })]), "retracted member").toBe(true);
    expect(outOfDate([first, loose]), "missing last member").toBe(true);
    expect(outOfDate([last, loose, first]), "reordered members").toBe(true);
});

it("shares pending contents only for the same chat and epoch before a memory write answer settles", async () => {
    const pending: { resolve: (response: Response) => void; promise: Promise<Response> }[] = [];
    authFetch.mockImplementation(() => {
        let resolve!: (response: Response) => void;
        const promise = new Promise<Response>((done) => {
            resolve = done;
        });
        pending.push({ resolve, promise });
        return promise;
    });
    const reads: ReturnType<typeof readStructuredMemoryContents>[] = [];
    const read = (chat = ref) => {
        const answer = readStructuredMemoryContents(chat);
        reads.push(answer);
        return answer;
    };
    const contents = (revision: string) => Response.json({ revision, pages: [], events: [], threads: [], runs: [] });
    try {
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(1);
        read({ ...ref, chatId: "other" });
        expect(authFetch).toHaveBeenCalledTimes(2);
        setResourceEpoch("replacement");
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(3);
        const write = structuredMemoryPageTool(ref, "seen", { kind: "merge", sourceId: "a", targetId: "b" });
        read();
        expect(authFetch).toHaveBeenCalledTimes(4);
        // A refusal is also a settled write answer: it can reveal a newer server revision.
        pending[3].resolve(Response.json({ revision: "changed" }, { status: 409 }));
        expect(await write).toEqual({ outcome: "refused", reason: "changed" });
        read();
        read();
        expect(authFetch).toHaveBeenCalledTimes(5);
        // Settling an older read must leave the newer in-flight read available to share.
        pending[2].resolve(contents("before-write"));
        expect(await reads[3]).toMatchObject({ outcome: "ok", value: { revision: "before-write" } });
        read();
        expect(authFetch).toHaveBeenCalledTimes(5);
        pending[4].resolve(contents("after-write"));
        expect(await reads.at(-1)).toMatchObject({ outcome: "ok", value: { revision: "after-write" } });
        read();
        expect(authFetch).toHaveBeenCalledTimes(6);
    } finally {
        pending.forEach(({ resolve }) => resolve(contents("cleanup")));
        await Promise.all(reads);
    }
});

function deferredResponse() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

const contentsAnswer = (revision: string) =>
    Response.json({ revision, pages: [], events: [], threads: [], facts: [], runs: [] });

it("lets one contents consumer abort without cancelling the shared read", async () => {
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise);
    const first = new AbortController();
    const second = new AbortController();
    const stopped = vi.fn();
    const remaining = vi.fn();
    const reads = [
        readStructuredMemoryContents(ref, first.signal).then(stopped),
        readStructuredMemoryContents(ref, second.signal).then(remaining),
    ];
    try {
        expect(authFetch).toHaveBeenCalledTimes(1);
        const signal = authFetch.mock.calls[0][1]!.signal!;
        first.abort(new Error("First consumer left"));
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", error: "First consumer left" });
        expect(signal.aborted).toBe(false);
        expect(remaining).not.toHaveBeenCalled();

        transport.resolve(contentsAnswer("shared"));
        await Promise.all(reads);
        expect(remaining).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ outcome: "ok", value: expect.objectContaining({ revision: "shared" }) }),
        );
    } finally {
        transport.resolve(contentsAnswer("cleanup"));
        await Promise.all(reads);
    }
});

it("aborts transport for the last contents consumer and starts a fresh read", async () => {
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise).mockResolvedValueOnce(contentsAnswer("fresh"));
    const consumer = new AbortController();
    const pending = readStructuredMemoryContents(ref, consumer.signal);
    const signal = authFetch.mock.calls[0][1]!.signal!;
    consumer.abort(new Error("Panel closed"));
    try {
        expect(signal.aborted).toBe(true);
        expect(await pending).toEqual({ outcome: "failed", error: "Panel closed" });
        const next = readStructuredMemoryContents(ref);
        expect(authFetch).toHaveBeenCalledTimes(2);
        expect(authFetch.mock.calls[1][1]!.signal!.aborted).toBe(false);
        expect(await next).toMatchObject({ outcome: "ok", value: { revision: "fresh" } });
    } finally {
        transport.resolve(contentsAnswer("old"));
        await pending;
    }
});

it("aborts stalled contents at the read deadline even if transport ignores abort", async () => {
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValueOnce(transport.promise);
    const settled = vi.fn();
    const pending = readStructuredMemoryContents(ref).then(settled);
    try {
        const signal = authFetch.mock.calls[0][1]!.signal!;
        await vi.advanceTimersByTimeAsync(CHAT_MEMORY_WRITE_DEADLINE_MS - 1);
        expect(signal.aborted).toBe(false);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(signal.aborted).toBe(true);
        expect(settled).toHaveBeenCalledExactlyOnceWith({ outcome: "failed", error: "The memory read timed out" });
    } finally {
        transport.resolve(contentsAnswer("late"));
        await pending;
    }
});

it("uses the selected language for memory read, write, contents and file deadlines", async () => {
    await changeLanguage("ko");
    vi.useFakeTimers();
    const transport = deferredResponse();
    authFetch.mockReturnValue(transport.promise);
    try {
        const pending = Promise.all([
            readStructuredMemoryChapters(ref),
            removeStructuredMemoryChapters(ref, ["chapter"]),
            readStructuredMemoryContents(ref),
            readStructuredMemoryFile(ref),
        ]);
        await vi.runAllTimersAsync();
        const { readTimedOut, writeTimedOut } = language.structuredMemory.panel;
        expect(await pending).toEqual(
            [readTimedOut, writeTimedOut, readTimedOut, readTimedOut].map((error) => ({ outcome: "failed", error })),
        );
    } finally {
        transport.resolve(contentsAnswer("late"));
        await changeLanguage("en");
    }
});

it("accepts absent or integer pending patch counts and refuses malformed counts in contents and health answers", async () => {
    const facts = {
        paused: false,
        lastRunFailed: false,
        storedStale: 0,
        pendingRepairs: 0,
        unsupportedSections: 0,
        overBudgetSections: 0,
    };
    for (const pendingPatches of [undefined, 0, 2, -1, 1.5, "2", null]) {
        const health = { ...facts, ...(pendingPatches === undefined ? {} : { pendingPatches }) };
        authFetch.mockResolvedValueOnce(
            Response.json({ revision: "r", pages: [], events: [], threads: [], runs: [], health }),
        );
        const contents = await readStructuredMemoryContents(ref);
        authFetch.mockResolvedValueOnce(Response.json({ health: [health] }));
        const batch = await readStructuredMemoryHealth([ref]);
        if (pendingPatches === undefined || pendingPatches === 0 || pendingPatches === 2) {
            expect(contents).toMatchObject({ outcome: "ok", value: { health } });
            expect(batch).toStrictEqual({ outcome: "ok", value: { health: [health] } });
        } else {
            expect(contents, JSON.stringify(pendingPatches)).toMatchObject({ outcome: "failed" });
            expect(batch, JSON.stringify(pendingPatches)).toMatchObject({ outcome: "failed" });
        }
    }
});

it("exports every Log round using decreasing inclusive seq cursors", async () => {
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "newest" }], next: 73 }))
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "middle" }], next: 12 }))
        .mockResolvedValueOnce(Response.json({ revision: "r", total: 3, runs: [{ id: "oldest" }], next: null }));
    const result = await buildStructuredMemoryLog(ref);
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(JSON.parse(strFromU8(result.value.bytes))).toMatchObject({
        revision: "r",
        runs: [{ id: "newest" }, { id: "middle" }, { id: "oldest" }],
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/runs`,
        `${base}/runs?cursor=73&revision=r`,
        `${base}/runs?cursor=12&revision=r`,
    ]);
});

it("restarts a Log export after receipt eviction changes the generation within one revision", async () => {
    const round = (id: string, logGeneration: number, next: number | null) =>
        Response.json({ revision: "r", total: 2, logGeneration, runs: [{ id }], next });
    let starts = 0;
    authFetch.mockImplementation(async (url) => {
        const query = new URL(String(url), "https://risu.test").searchParams;
        if (!query.has("cursor")) {
            starts++;
            return starts === 1 ? round("discarded", 1, 8) : round("current-first", 2, 7);
        }
        if (query.get("logGeneration") === "1") return Response.json({ reason: "changed" }, { status: 409 });
        return round("current-last", 2, null);
    });

    const result = await buildStructuredMemoryLog(ref);
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(JSON.parse(strFromU8(result.value.bytes))).toEqual({
        logVersion: expect.any(Number),
        revision: "r",
        runs: [{ id: "current-first" }, { id: "current-last" }],
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/runs`,
        `${base}/runs?cursor=8&revision=r&logGeneration=1`,
        `${base}/runs`,
        `${base}/runs?cursor=7&revision=r&logGeneration=2`,
    ]);
});

// The import route's own reader, loaded by a computed path: a literal import would put the server's module
// graph into the client type check, whose compiler options it does not build under.
const importPackagePath = "../../../server/src/prompt/memory/structured/importPackage.ts";
const { parseMemoryPackage } = (await import(/* @vite-ignore */ importPackagePath)) as {
    parseMemoryPackage: (files: readonly StructuredMemoryImportFile[]) => {
        pages: MemoryPage[];
        events: Omit<MemoryEvent, "createdRevision">[];
        facts: MemoryFact[];
        threads: MemoryThread[];
        refusals: StructuredMemoryImportRefusal[];
    };
};

function importFiles(files: Record<string, string>): StructuredMemoryImportFile[] {
    return Object.entries(files).map(([path, text]) => ({ path, text }));
}

it("reads with encoded ids and the epoch header and zips every round into Markdown", async () => {
    const pages = [page("a/b"), page("a%2Fb", "Second body")];
    const e = event("event/one");
    const revision = "epoch:1:1";
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision,
                pages: pages.map(({ id, type, title }) => ({ id, type, title, bytes: 1 })),
                events: [{ id: e.id, title: e.title, status: e.status, bytes: 1 }],
                threads: [],
                runs: [],
            }),
        )
        .mockResolvedValueOnce(Response.json({ revision, data: pages[0] }))
        .mockResolvedValueOnce(round(revision, [pages[0]], [], 1))
        .mockResolvedValueOnce(round(revision, [pages[1]], [], 2))
        .mockResolvedValueOnce(round(revision, [], [e], null))
        .mockResolvedValueOnce(noThreads(revision))
        .mockResolvedValueOnce(noFacts(revision))
        .mockResolvedValueOnce(Response.json({ error: "Record not found", reason: "recordGone" }, { status: 404 }))
        .mockResolvedValueOnce(Response.json({ error: "Chat not found", reason: "chatGone" }, { status: 404 }));
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "ok",
        value: { revision, pages: [{ id: "a/b" }, { id: "a%2Fb" }], events: [{ id: e.id }] },
    });
    expect(await readStructuredMemoryRecord(ref, "pages", "a/b")).toEqual({
        outcome: "ok",
        value: { revision, data: pages[0] },
    });
    const files = await packageFiles(ref);
    expect(Object.keys(files)).toHaveLength(5);
    const parsed = parseMemoryPackage(importFiles(files));
    const { createdRevision, ...exportedEvent } = e;
    expect(parsed).toEqual({
        pages: pages.map((page) => ({ ...page, history: [] })),
        events: [exportedEvent],
        facts: [],
        threads: [],
        refusals: [],
    });
    expect(files["timeline.md"]).toContain(`revision: "${revision}"\n`);
    for (const [name, text] of Object.entries(files).filter(([name]) => name.startsWith("pages/"))) {
        expect(name.split("/").slice(0, 2)).toEqual(["pages", "location"]);
        expect(text).not.toContain("HISTORY MUST STAY OUT");
    }
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        base,
        `${base}/records/pages/a%2Fb`,
        `${base}/package`,
        `${base}/package?cursor=1&revision=${encodeURIComponent(revision)}`,
        `${base}/package?cursor=2&revision=${encodeURIComponent(revision)}`,
        `${base}/threads?cursor=0&revision=${encodeURIComponent(revision)}`,
        `${base}/facts?cursor=0&revision=${encodeURIComponent(revision)}`,
    ]);
    for (const [, init] of authFetch.mock.calls) {
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
        expect(init?.cache).toBe("no-store");
    }
    expect(await readStructuredMemoryRecord(ref, "pages", "missing")).toEqual({
        outcome: "refused",
        reason: "recordGone",
    });
    expect(await readStructuredMemoryContents({ ...ref, chatId: "missing" })).toEqual({
        outcome: "refused",
        reason: "chatGone",
    });
});

it("accepts string overBudgetPages and rejects malformed overBudgetPages in contents answers", async () => {
    const revision = "epoch:1:1";
    const baseBody = {
        revision,
        pages: [{ id: "p1", type: "location", title: "Harbor" }],
        events: [],
        threads: [],
        runs: [],
    };
    authFetch
        .mockResolvedValueOnce(Response.json({ ...baseBody, overBudgetPages: ["p1"] }))
        .mockResolvedValueOnce(Response.json({ ...baseBody, overBudgetPages: [42] }));
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "ok",
        value: { revision, overBudgetPages: ["p1"] },
    });
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "failed",
    });
});

it("reads only a page's scene budget through authenticated fetch with an optional plugin model", async () => {
    const revision = "epoch:1:2";
    const sceneBudget = { tokens: 0, requiredTokens: 24, limit: 1500 };
    const pluginModel: LLMModel = {
        id: "pluginmodel:::Budget counter",
        name: "Budget counter",
        provider: LLMProvider.AsIs,
        format: LLMFormat.Plugin,
        tokenizer: LLMTokenizer.tiktokenCl100kBase,
        flags: [],
        parameters: [],
    };
    for (const model of [undefined, pluginModel]) {
        authFetch.mockResolvedValueOnce(Response.json({ revision, sceneBudget }));
        expect(await readStructuredMemorySceneBudget(ref, "scene/문", { pluginModel: model })).toEqual({
            outcome: "ok",
            value: { revision, sceneBudget },
        });
        const [url, init] = authFetch.mock.lastCall!;
        const expectedQuery = new URLSearchParams({ sceneBudget: "only" });
        if (model) expectedQuery.set("pluginModel", JSON.stringify(model));
        expect(url).toBe(`${base}/records/pages/scene%2F%EB%AC%B8?${expectedQuery}`);
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    }
    expect(authFetch).toHaveBeenCalledTimes(2);
});

it("accepts a null scene budget as a successful read without a page body", async () => {
    authFetch.mockResolvedValueOnce(Response.json({ revision: "epoch:1:3", sceneBudget: null }));
    expect(await readStructuredMemorySceneBudget(ref, "scene")).toEqual({
        outcome: "ok",
        value: { revision: "epoch:1:3", sceneBudget: null },
    });
});

it("fails scene budget reads with a malformed budget or a non-string revision", async () => {
    // 1e400 is valid JSON but parses as Infinity: counts must be finite as well as nonnegative.
    for (const body of [
        '{"revision":"r","sceneBudget":{"tokens":-1,"requiredTokens":24,"limit":1500}}',
        '{"revision":"r","sceneBudget":{"tokens":1,"requiredTokens":"24","limit":1500}}',
        '{"revision":"r","sceneBudget":{"tokens":1,"requiredTokens":24,"limit":1e400}}',
        '{"revision":1,"sceneBudget":null}',
    ]) {
        authFetch.mockResolvedValueOnce(new Response(body, { headers: { "Content-Type": "application/json" } }));
        expect(await readStructuredMemorySceneBudget(ref, "scene"), body).toMatchObject({ outcome: "failed" });
    }
});

it("exports a timeline event whose stored row has no sources or summary", async () => {
    const revision = "epoch:1:1";
    const { sources, summary, ...sparse } = event("arrival");
    authFetch
        .mockResolvedValueOnce(Response.json({ revision, pages: [], events: [sparse], next: null }))
        .mockResolvedValueOnce(noThreads(revision))
        .mockResolvedValueOnce(noFacts(revision));

    const files = await packageFiles(ref);

    expect(files["timeline.md"]).toContain("## Event arrival");
    expect(files["timeline.md"]).toContain('id: "arrival"');
    expect(files["timeline.md"]).toContain("summaryLines: 1\n```\n\n\n");
});

it("round trips stored thread reminder answers through a downloaded Markdown package", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
        const revision = "epoch:1:1";
        const threads: MemoryThread[] = [
            { id: "muted", title: "Return", who: [], state: "open", reminder: "never" },
            { id: "rescheduled", title: "Promise", who: [], state: "open", reminder: { from: "turn/문" } },
        ];
        authFetch
            .mockResolvedValueOnce(round(revision, [], [], null))
            .mockResolvedValueOnce(Response.json({ revision, threads, next: null }))
            .mockResolvedValueOnce(noFacts(revision));

        const files = await packageFiles(ref);
        const parsed = parseMemoryPackage(importFiles(files));
        expect(parsed).toStrictEqual({ pages: [], events: [], facts: [], threads, refusals: [] });
    } finally {
        vi.useRealTimers();
    }
});

it("discards partial pages and events on revision changes and can complete the third read", async () => {
    authFetch
        .mockResolvedValueOnce(round("epoch:1:1", [page("discarded-first")], [event("discarded-first")], 2))
        .mockResolvedValueOnce(Response.json({ revision: "epoch:1:2" }, { status: 409 }))
        .mockResolvedValueOnce(round("epoch:1:2", [page("discarded-second")], [event("discarded-second")], 2))
        .mockResolvedValueOnce(Response.json({ revision: "epoch:1:3" }, { status: 409 }))
        .mockResolvedValueOnce(round("epoch:1:3", [page("current")], [], 1))
        .mockResolvedValueOnce(round("epoch:1:3", [], [event("current")], null))
        .mockResolvedValueOnce(noThreads("epoch:1:3"))
        .mockResolvedValueOnce(noFacts("epoch:1:3"));
    const files = await packageFiles(ref);
    expect(Object.keys(files)).toHaveLength(4);
    const parsed = parseMemoryPackage(importFiles(files));
    const { createdRevision, ...exportedEvent } = event("current");
    expect(parsed).toEqual({
        pages: [{ ...page("current"), history: [] }],
        events: [exportedEvent],
        facts: [],
        threads: [],
        refusals: [],
    });
    expect(files["timeline.md"]).toContain('revision: "epoch:1:3"\n');
    expect(JSON.stringify(files)).not.toContain("discarded");
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/package`,
        `${base}/package?cursor=2&revision=epoch%3A1%3A1`,
        `${base}/package`,
        `${base}/package?cursor=2&revision=epoch%3A1%3A2`,
        `${base}/package`,
        `${base}/package?cursor=1&revision=epoch%3A1%3A3`,
        `${base}/threads?cursor=0&revision=epoch%3A1%3A3`,
        `${base}/facts?cursor=0&revision=epoch%3A1%3A3`,
    ]);
});

it("refuses changed memory after three complete read attempts", async () => {
    authFetch.mockImplementation(async () => {
        const request = authFetch.mock.calls.length;
        if (request > 6) throw new Error("Unexpected fourth attempt");
        return request % 2 === 1
            ? round(`epoch:1:${request}`, [page("partial")], [], 1)
            : Response.json({ revision: `epoch:1:${request}` }, { status: 409 });
    });
    expect(await buildStructuredMemoryPackage(ref)).toEqual({ outcome: "refused", reason: "changed" });
    expect(authFetch).toHaveBeenCalledTimes(6);
});

it("stops a partial package immediately on 412 and notifies the epoch mismatch listener", async () => {
    const replaced = vi.fn();
    setEpochMismatchListener(replaced);
    authFetch
        .mockResolvedValueOnce(round("epoch:1:1", [page("partial")], [], 1))
        .mockResolvedValueOnce(Response.json({ error: "EpochMismatch", epoch: "replacement" }, { status: 412 }))
        .mockImplementation(async () => round("replacement:1:1", [], [], null));
    expect(await buildStructuredMemoryPackage(ref)).toEqual({ outcome: "refused", reason: "epoch" });
    expect(authFetch).toHaveBeenCalledTimes(2);
    expect(replaced.mock.calls).toEqual([["replacement"]]);
});

it("round trips personal page naming, section bodies and summaries containing delimiters without page history", async () => {
    const bodies = ["first\n## x\n```md\n---\n```\nlast\n\n", "", "tail\n"];
    const p = page("p");
    p.title = "Harbor";
    p.aliases = ["Place", "Quay"];
    p.namedByUser = true;
    p.sections = bodies.map((body, i) => ({
        ...p.sections[0],
        heading: i === 0 ? "  Section\t 0\n details  " : `Section ${i}`,
        body,
    }));
    const events = bodies.map((body, i) => event(String(i), [], body));
    events[0].pendingPatch = { targets: [{ pageId: "p", reason: "Arrival" }, { pageId: "scene" }] };
    const files = await packedMemory({ pages: [p], events }, "epoch:1:1");
    const parsed = parseMemoryPackage(importFiles(files));
    const text = files["pages/location/Harbor [p].md"];
    expect(parsed).toEqual({
        pages: [{ ...p, history: [] }],
        events: events.map(({ createdRevision, ...event }) => event),
        facts: [],
        threads: [],
        refusals: [],
    });
    expect(text).not.toContain("HISTORY MUST STAY OUT");
});

it("round trips event key lines and quotes resembling metadata and fences without losing the next records", async () => {
    const quoted = event("quoted", [anchored(0)]);
    quoted.title = "  Event\t with\n quotes  ";
    quoted.storyTime = { text: "April 2", date: { month: 4, day: 2 }, ordinal: 10 };
    quoted.participants = ["captain"];
    quoted.keyLines = [
        { speaker: "key", text: '{"id":"not an event","summaryLines":0}' },
        { speaker: "  ```yaml\n ", text: 'id: "forged"\n```\n---\n## x' },
    ];
    const next = event("next", [anchored(1)]);
    const threads = [{ id: "thread", title: "  Next\t step\n ", state: "open" as const, who: [], openedBy: "quoted" }];
    const files = await packedMemory({ events: [quoted, next], threads });
    const parsed = parseMemoryPackage(importFiles(files));
    expect(parsed).toEqual({
        pages: [],
        events: [quoted, next].map(({ createdRevision, ...event }) => event),
        facts: [],
        threads,
        refusals: [],
    });
});

it.each([
    ["missing fields", {}],
    ["fields of the wrong type", { storyTime: "April", keyLines: null, participants: "captain" }],
    ["invalid field contents", { storyTime: { text: "April", date: "04-02" }, keyLines: [null], participants: [7] }],
])("exports events with %s using empty time, key lines and participants", async (_case, fields) => {
    const { storyTime, keyLines, participants, createdRevision, ...record } = event(
        "arrival",
        [],
        "They docked safely.",
    );
    const stored = { ...record, createdRevision, ...fields };
    const original = structuredClone(stored);

    const files = await packedMemory({ events: [stored] });
    const timeline = files["timeline.md"];
    const parsed = parseMemoryPackage(importFiles(files));

    expect(timeline).toContain(record.summary);
    expect(timeline).not.toMatch(/^> /m);
    expect(parsed.refusals).toEqual([]);
    expect(parsed.events).toEqual([{ ...record, storyTime: { text: "" }, keyLines: [], participants: [] }]);
    expect(stored).toEqual(original);
});

it("orders timeline events by valid sources and exports the original source list", async () => {
    const sources = [null, anchored(1)];
    const first = { ...event("first"), sources };
    const last = event("last", [anchored(3)]);

    const timeline = (await packedMemory({ events: [last, first] }))["timeline.md"];

    expect(timeline.match(/^## .+$/gm)).toEqual(["## Event first", "## Event last"]);
    expect(timeline).toContain(`sources: ${JSON.stringify([null, anchored(1)])}`);
    expect(first.sources).toEqual([null, anchored(1)]);
});

it("orders events by their smallest anchored source index, preserving arrival ties and placing unanchored events last", async () => {
    const events = [
        event("no-sources"),
        event("later", [anchored(4)]),
        event("first-tie", [anchored(9), unanchored, anchored(1)]),
        event("second-tie", [anchored(1)]),
        event("unanchored", [unanchored]),
        event("earliest", [anchored(0)]),
    ];
    events[2].status = "retracted";
    events[4].status = "stale";
    const parsed = parseMemoryPackage(importFiles(await packedMemory({ events }, "revision")));
    expect(parsed.refusals).toEqual([]);
    expect(parsed.events.map(({ id }) => id)).toEqual([
        "earliest",
        "first-tie",
        "second-tie",
        "later",
        "no-sources",
        "unanchored",
    ]);
});

it("keeps page files inside their type folder and gives distinct ids distinct paths", async () => {
    const ids = [
        "/../../outside",
        "%2F..%2F..%2Foutside",
        "a/b",
        "a%2Fb",
        "a\\b",
        "*",
        "%2A",
        "문/😀",
        "x".repeat(512),
    ];
    const pages = ids.map((id) => ({ ...page(id), title: '../Places\\folder/unsafe:*?"<>|[]' }));
    const paths = Object.keys(await packedMemory({ pages })).filter((name) => name.startsWith("pages/"));
    for (const filename of paths) {
        expect(filename.split("/")).toHaveLength(3);
        expect(filename.startsWith("pages/location/")).toBe(true);
        expect(filename).not.toContain("\\");
        expect(path.posix.dirname(filename)).toBe("pages/location");
    }
    expect(new Set(paths).size).toBe(ids.length);
});

it("shows missing receipts only on the newest eligible assistant and distinguishes recorded, failed, paused, and tab-bound turns", () => {
    const message = (chatId: string, role: "user" | "char", disabled?: true | "allBefore") => ({
        chatId,
        role,
        data: chatId,
        disabled,
    });
    const messages = [
        message("a0", "char"),
        message("reset", "user", "allBefore"),
        message("a1", "char"),
        message("u2", "user"),
        message("disabled", "char", true),
    ];
    expect(newestAssistantMessageId(messages)).toBe("a1");
    expect(newestAssistantMessageId(messages.slice(0, 2))).toBeUndefined();
    for (const taskLive of [true, false]) {
        for (const row of messages) {
            expect(memoryReceiptView(undefined, { newest: row.chatId === "a1", taskLive })).toMatchObject({
                kind: row.chatId !== "a1" ? "hidden" : taskLive ? "working" : "none",
                action: row.chatId === "a1" ? "record" : null,
            });
        }
    }
    for (const [receipt, kind, action] of [
        [{ state: "recorded", eventId: "event" }, "recorded", null],
        [{ state: "failed", reason: "requestFailed" }, "failed", "record"],
        [{ state: "notAutomatic", reason: "pluginModel" }, "notAutomatic", "record"],
        [{ state: "notAutomatic", reason: "requestTrigger" }, "notAutomatic", "record"],
        [{ state: "skipped", reason: "writerPaused" }, "paused", "resume"],
    ] as const) {
        expect(memoryReceiptView(receipt, { newest: false, taskLive: false })).toMatchObject({ kind, action });
    }
});

it("discards partial stories on a revision conflict, then normalizes only rows requested at the new revision", async () => {
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    {
                        id: "discarded",
                        summary: "This version must not survive.",
                        storyTime: { text: "Yesterday" },
                        participants: ["old"],
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(Response.json({ revision: "r2" }, { status: 409 }))
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    {
                        id: "current",
                        summary: "Mira arrived.",
                        storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                        participants: ["mira"],
                    },
                ],
                next: 1,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r2",
                events: [
                    { id: "restored" },
                    { id: "malformed-date", storyTime: { text: "Night", ordinal: 4, date: { month: 2, day: 30 } } },
                    { id: "outside-window" },
                ],
                next: null,
            }),
        );

    expect(await readStructuredMemoryStoryByIds(ref, ["discarded", "current"], { revision: "r1" })).toStrictEqual({
        outcome: "refused",
        reason: "changed",
    });
    const ids = ["current", "restored", "malformed-date"];
    expect(await readStructuredMemoryStoryByIds(ref, ids, { revision: "r2" })).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r2",
            events: [
                {
                    id: "current",
                    summary: "Mira arrived.",
                    storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                    participants: ["mira"],
                },
                { id: "restored", summary: "", storyTime: { text: "" }, participants: [] },
                { id: "malformed-date", summary: "", storyTime: { text: "Night", ordinal: 4 }, participants: [] },
            ],
        },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/story?ids=discarded%2Ccurrent&cursor=0&revision=r1`,
        `${base}/story?ids=discarded%2Ccurrent&cursor=1&revision=r1`,
        `${base}/story?ids=current%2Crestored%2Cmalformed-date&cursor=0&revision=r2`,
        `${base}/story?ids=current%2Crestored%2Cmalformed-date&cursor=1&revision=r2`,
    ]);
});

it("keeps valid Timeline dates and grades on partial rows and drops malformed values", async () => {
    const date = { year: 2025, month: 4, day: 3 };
    const emptyFields = { summary: "", storyTime: { text: "" }, participants: [] };
    authFetch
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    { id: "dated", storyTime: { date } },
                    { id: "malformed-date", storyTime: { date: { month: 2, day: 30 } } },
                ],
                next: 2,
            }),
        )
        .mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                events: [
                    { id: "zero-grade", grade: 0 },
                    { id: "max-grade", grade: 9 },
                    { id: "string-grade", grade: "5" },
                    { id: "fractional-grade", grade: 1.5 },
                    { id: "above-max-grade", grade: 10 },
                ],
                next: null,
            }),
        );

    const ids = [
        "dated",
        "malformed-date",
        "zero-grade",
        "max-grade",
        "string-grade",
        "fractional-grade",
        "above-max-grade",
    ];
    expect(await readStructuredMemoryStoryByIds(ref, ids, { revision: "r1" })).toStrictEqual({
        outcome: "ok",
        value: {
            revision: "r1",
            events: [
                { id: "dated", summary: "", storyTime: { text: "", date }, participants: [] },
                { id: "malformed-date", summary: "", storyTime: { text: "" }, participants: [] },
                { id: "zero-grade", ...emptyFields, grade: 0 },
                { id: "max-grade", ...emptyFields, grade: 9 },
                { id: "string-grade", ...emptyFields },
                { id: "fractional-grade", ...emptyFields },
                { id: "above-max-grade", ...emptyFields },
            ],
        },
    });
});

it("formats the ordinal alike for a story row and an opened record when story-time text is missing", async () => {
    const stored = { id: "dated", storyTime: { date: { year: 2025, month: 4, day: 3 }, ordinal: 7 } };
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", events: [stored], next: null }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", data: stored }));

    const story = await readStructuredMemoryStoryByIds(ref, [stored.id], { revision: "r1" });
    if (story.outcome !== "ok") throw new Error(JSON.stringify(story));
    const opened = await readStructuredMemoryRecord(ref, "events", stored.id);
    if (opened.outcome !== "ok") throw new Error(JSON.stringify(opened));

    expect({
        row: storyTimeText(story.value.events[0].storyTime),
        opened: storyTimeText(memoryEventView(opened.value.data).storyTime),
    }).toEqual({ row: "2025-04-03 (7)", opened: "2025-04-03 (7)" });
});

it("stops collecting find rounds at 200 hits and reports more", async () => {
    const hits = Array.from({ length: 201 }, (_, index) => ({
        kind: "event" as const,
        id: `event-${index}`,
        title: `Event ${index}`,
        sourceIndex: index,
        excerpt: "The gate & door opened.",
    }));
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: hits.slice(0, 199), next: 310 }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: hits.slice(199), next: 500 }))
        .mockImplementation(async () => {
            throw new Error("Read beyond the hit cap");
        });

    expect(await findStructuredMemory(ref, { q: "gate & door" })).toEqual({
        outcome: "ok",
        value: { revision: "r1", hits: hits.slice(0, 200), more: true },
    });
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/find?q=gate%20%26%20door`,
        `${base}/find?q=gate%20%26%20door&cursor=310&revision=r1`,
    ]);
});

it("reads every round of a page lookup and keeps its newest 200 events, then its threads", async () => {
    const mention = {
        grade: 7,
        storyTime: "Dawn",
        knowledge: [
            { fact: "The gate is weak", stance: "believes", secret: true },
            { fact: "No stance", stance: "guesses" },
        ],
        shifts: [{ from: "p", to: "other", direction: "closer" }, { from: "p" }],
    };
    // Storage order is oldest first, so a cap that stopped reading would keep the oldest events.
    const events = Array.from({ length: 201 }, (_, index) => ({
        kind: "event" as const,
        id: `event-${index}`,
        title: `Event ${index}`,
        sourceIndex: index === 150 ? null : index,
        excerpt: "",
        ...(index === 200 ? { mention } : {}),
    }));
    const threads = [
        { kind: "thread", id: "t", title: "A promise", state: "open" },
        { kind: "thread", id: "odd", title: "Unknown state", state: "lost" },
    ];
    authFetch
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: events.slice(0, 200), next: 310 }))
        .mockResolvedValueOnce(Response.json({ revision: "r1", hits: [events[200], ...threads], next: null }));

    const result = await findStructuredMemory(ref, { page: "p" });
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    const { hits, more } = result.value;
    expect(more).toBe(true);
    // The one event with no known position sorts last, so it is the one the cap drops.
    expect(hits.map(({ id }) => id)).toEqual([
        ...Array.from({ length: 201 }, (_, index) => `event-${200 - index}`).filter((id) => id !== "event-150"),
        "t",
    ]);
    expect(hits[0]).toEqual({
        ...events[200],
        mention: {
            grade: 7,
            storyTime: "Dawn",
            knowledge: [{ fact: "The gate is weak", stance: "believes", secret: true }],
            shifts: [{ from: "p", to: "other", direction: "closer", note: "" }],
        },
    });
    expect(hits[1]).not.toHaveProperty("mention");
    expect(hits.at(-1)).toEqual(threads[0]);
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
        `${base}/find?page=p&view=recent`,
        `${base}/find?page=p&view=recent&cursor=310&revision=r1`,
    ]);
});

it("caps a page lookup's fact hits without reporting missing events", async () => {
    const event = { kind: "event", id: "e", title: "Arrived", sourceIndex: 0 };
    const facts = Array.from({ length: 201 }, (_, i) => ({
        kind: "fact",
        id: `fact-${i}`,
        fact: "Lives at the port",
        subjectPageId: "p",
        visibility: "common",
        holders: [],
    }));
    authFetch.mockResolvedValueOnce(Response.json({ revision: "r", hits: [event, ...facts], next: null }));
    const result = await findStructuredMemory(ref, { page: "p" });
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    expect(result.value.hits.map(({ id }) => id)).toEqual([event.id, ...facts.slice(1).map(({ id }) => id)]);
    expect(result.value.more).toBe(false);
});

it.each(["coverage", "log"])(
    "restarts the %s read from nothing and exports only the successful revision",
    async (kind) => {
        const response = (revision: string, id: string, next: number | null) =>
            Response.json({ revision, events: [{ id }], runs: [{ id }], total: 2, next });
        authFetch
            .mockResolvedValueOnce(response("r1", "discarded-first", 1))
            .mockResolvedValueOnce(Response.json({ revision: "r2" }, { status: 409 }))
            .mockResolvedValueOnce(response("r2", "discarded-second", 1))
            .mockResolvedValueOnce(Response.json({ revision: "r3" }, { status: 409 }))
            .mockResolvedValueOnce(response("r3", "current-first", 1))
            .mockResolvedValueOnce(response("r3", "current-last", null));
        const result =
            kind === "coverage" ? await readStructuredMemoryCoverage(ref) : await buildStructuredMemoryLog(ref);
        expect(result.outcome).toBe("ok");
        if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
        const value = "bytes" in result.value ? JSON.parse(strFromU8(result.value.bytes)) : result.value;
        expect(value).toEqual(
            kind === "coverage"
                ? {
                      revision: "r3",
                      events: [{ id: "current-first" }, { id: "current-last" }],
                      runs: [{ id: "current-first" }, { id: "current-last" }],
                  }
                : {
                      logVersion: expect.any(Number),
                      revision: "r3",
                      runs: [{ id: "current-first" }, { id: "current-last" }],
                  },
        );
        if ("name" in result.value) expect(result.value.name).toMatch(/\.json$/);
        const route = kind === "coverage" ? "coverage" : "runs";
        expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r1`,
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r2`,
            `${base}/${route}`,
            `${base}/${route}?cursor=1&revision=r3`,
        ]);
        for (const [, init] of authFetch.mock.calls)
            expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
    },
);

it.each(["coverage", "log"])(
    "refuses the %s read after three revision changes and returns I/O failures",
    async (kind) => {
        const read = kind === "coverage" ? readStructuredMemoryCoverage : buildStructuredMemoryLog;
        authFetch.mockResolvedValue(Response.json({ revision: "new" }, { status: 409 }));
        expect(await read(ref)).toEqual({ outcome: "refused", reason: "changed" });
        expect(authFetch).toHaveBeenCalledTimes(3);
        authFetch.mockReset().mockRejectedValue(new Error("offline"));
        expect(await read(ref)).toEqual({ outcome: "failed", error: "offline" });
        expect(authFetch).toHaveBeenCalledTimes(1);
    },
);

it("joins coverage by eligibility, event precedence, newest run and receipt notices, never missing receipts", () => {
    const ids = [
        "before",
        "reset",
        "disabled",
        "covered",
        "stale",
        "suppressed",
        "retracted",
        "failed",
        "skipped",
        "running",
        "notice",
        "paused",
        "receipt-only",
        "missing",
    ];
    const messages: Message[] = ids.map((chatId) => ({
        chatId,
        role: "char" as const,
        data: chatId,
        ...(chatId === "reset" ? { disabled: "allBefore" as const } : chatId === "disabled" ? { disabled: true } : {}),
        generationInfo: {
            memory: {
                pages: [],
                refused: [],
                unverified: [],
                warnings: [],
                ...(chatId === "notice"
                    ? { state: "notAutomatic" as const, reason: "pluginModel" }
                    : chatId === "paused"
                      ? { state: "skipped" as const, reason: "writerPaused" }
                      : { state: "recorded" as const, eventId: "receipt-is-not-proof" }),
            },
        },
    }));
    delete messages.at(-1)!.generationInfo;
    const facts = {
        events: [
            { id: "active", title: "Active", status: "active" as const, messageIds: ["before", "disabled", "covered"] },
            {
                id: "stale-event",
                title: "Stale",
                status: "stale" as const,
                staleReason: "changed" as const,
                messageIds: ["covered", "stale"],
            },
            {
                id: "suppressed-event",
                title: "Suppressed",
                status: "active" as const,
                suppressed: true,
                messageIds: ["covered", "stale", "suppressed"],
            },
            {
                id: "retracted-event",
                title: "Retracted",
                status: "retracted" as const,
                messageIds: ["covered", "stale", "suppressed", "retracted"],
            },
        ],
        runs: [
            // The notice and no-receipt rows are named by no run.
            { id: "older", result: "skipped" as const, reason: "writerPaused", messageIds: ids.slice(0, 10) },
            {
                id: "failed-run",
                result: "failed" as const,
                reason: "requestFailed",
                messageIds: ["covered", "stale", "suppressed", "retracted", "failed"],
            },
            { id: "skipped-run", result: "skipped" as const, reason: "emptyWindow", messageIds: ["skipped"] },
            { id: "pending-run", result: "pending" as const, messageIds: ["running"] },
        ],
    };
    const joined = joinMemoryCoverage(messages, facts, { windowTurns: 1, memoryOn: true, screening: NO_SCREENING });
    expect(joined.rows.map(({ state, reason }) => [state, reason])).toEqual([
        ["excluded", "disabled"],
        ["excluded", "disabled"],
        ["excluded", "disabled"],
        ["covered", undefined],
        ["stale", "changed"],
        ["excluded", "suppressed"],
        ["excluded", "retracted"],
        ["failed", "requestFailed"],
        ["skipped", "emptyWindow"],
        ["pending", undefined],
        ["skipped", "pluginModel"],
        ["skipped", "writerPaused"],
        ["pending", undefined],
        ["pending", undefined],
    ]);
    expect(joined.counts).toEqual({ covered: 1, stale: 1, excluded: 5, failed: 1, skipped: 3, pending: 3 });
});

it("counts the raw window in assistant turns and leaves only covered eligible history when memory is on", () => {
    const messages = [
        { chatId: "disabled", role: "char" as const, data: "disabled", disabled: true },
        { chatId: "u0", role: "user" as const, data: "old question" },
        { chatId: "a0", role: "char" as const, data: "old answer" },
        { chatId: "u1", role: "user" as const, data: "new question" },
        { chatId: "blank", role: "char" as const, data: "  " },
        { chatId: "a1", role: "char" as const, data: "new answer" },
        { chatId: "tail", role: "user" as const, data: "next question" },
    ];
    const facts = {
        events: [{ id: "event", title: "Event", status: "active" as const, messageIds: ["disabled", "u0", "a1"] }],
        runs: [],
    };
    expect(
        joinMemoryCoverage(messages, facts, { windowTurns: 1, memoryOn: true, screening: NO_SCREENING }),
    ).toMatchObject({
        gap: [2],
        leaving: [1],
    });
    expect(
        joinMemoryCoverage(messages, facts, { windowTurns: 1, memoryOn: false, screening: NO_SCREENING }),
    ).toMatchObject({
        gap: [2],
        leaving: [],
    });
    expect(
        joinMemoryCoverage(messages, facts, { windowTurns: 2, memoryOn: true, screening: NO_SCREENING }),
    ).toMatchObject({
        gap: [],
        leaving: [],
    });
});

it.each([
    { name: "event", view: (storyTime: unknown) => memoryEventView({ storyTime }).storyTime },
    {
        name: "run",
        view: (storyTime: unknown) => memoryRunView({ analysis: { event: { storyTime } } }).event?.storyTime,
    },
])("$name views preserve valid story dates and omit malformed dates without changing text or ordinal", ({ view }) => {
    expect(view({ text: "아침", ordinal: 3, date: { year: 2025, month: 4, day: 3 } })).toStrictEqual({
        text: "아침",
        ordinal: 3,
        date: { year: 2025, month: 4, day: 3 },
    });
    expect(view({ text: "Night", ordinal: 4, date: { year: 2025, month: 2, day: 30 } })).toStrictEqual({
        text: "Night",
        ordinal: 4,
    });
});

it("reads malformed stored runs without throwing or inventing an extraction", () => {
    for (const run of [
        null,
        [],
        "broken",
        {
            id: "wrong",
            window: [null, 3, { index: "2" }],
            model: {},
            inputTokens: {},
            analysis: { event: [] },
            receipt: { unverified: "wrong" },
            answer: 3,
        },
    ]) {
        expect(memoryRunView(run)).toMatchObject({
            range: null,
            event: null,
            candidates: [],
            unverified: [],
            warnings: [],
        });
        expect(memoryRunView(run)).not.toHaveProperty("inputTokens");
        expect(memoryRunView(run)).not.toHaveProperty("model");
        expect(memoryRunView(run)).not.toHaveProperty("answer");
    }
    expect(memoryRunView({ answer: '{"patches": [' }).answer).toBe('{"patches": [');
});

it("keeps only non-empty string stage models from a stored run", () => {
    const view = memoryRunView({ stageModels: { analysis: "analysis-model", patch: 17, compact: "" } });
    expect(view.stageModels).toStrictEqual({
        analysis: "analysis-model",
    });
    for (const stageModels of [null, "broken", { analysis: "", patch: 17 }]) {
        expect(memoryRunView({ stageModels })).not.toHaveProperty("stageModels");
    }
});

it("extracts the final messages a preview's memory block names, in its order, skipping indexes it cannot read", () => {
    const messages = [
        { role: "system", content: "Unrelated legacy block", memo: "supaMemory" },
        { role: "system", content: "Stable promise" },
        { role: "user", content: "What now?", memo: "last" },
        { role: "system", content: "Volatile door is open", memo: "rewritten-by-script" },
    ];
    expect(memoryBlockEntries(messages, [1, 3])).toEqual([messages[1], messages[3]]);
    expect(memoryBlockEntries(messages, [1, -1, 4, 1.5, "3", null])).toEqual([messages[1]]);
    expect(memoryBlockEntries(messages, [])).toEqual([]);
    for (const block of [undefined, null, "1", { 0: 1 }]) {
        expect(memoryBlockEntries(messages, block)).toEqual([]);
    }
});

it("orders Timeline by surviving messages then stored positions and ages from the newest surviving source", () => {
    const messages: Message[] = [
        { chatId: "before", role: "char", data: "Before boundary" },
        { chatId: "boundary", role: "user", data: "Boundary", disabled: "allBefore" },
        { chatId: "a", role: "char", data: "First reply" },
        { chatId: "disabled", role: "char", data: "Not read", disabled: true },
        { chatId: "blank", role: "char", data: " \n" },
        { chatId: "b", role: "char", data: "Second reply" },
        { chatId: "tail", role: "user", data: "Latest question" },
    ];
    const events = [
        { id: "unknown", messageIds: ["gone"] },
        { id: "late", messageIds: ["tail"], sourceIndex: 0 },
        { id: "tie-first", messageIds: [], sourceIndex: 2 },
        { id: "spanning", messageIds: ["b", "gone", "a"], sourceIndex: 99 },
        { id: "tie-last", messageIds: ["a"] },
        { id: "fallback", messageIds: ["gone"], sourceIndex: 1 },
        { id: "old", messageIds: ["before"] },
        { id: "unknown-last", messageIds: [] },
    ].map((row) => ({ sourceIndex: null, ...row, title: row.id, status: "active" as const }));
    expect(memoryTimelineRows(events, messages).map(({ event, turnsAgo }) => [event.id, turnsAgo])).toEqual([
        ["old", 2],
        ["fallback", null],
        ["tie-first", null],
        ["spanning", 1],
        ["tie-last", 2],
        ["late", 1],
        ["unknown", null],
        ["unknown-last", null],
    ]);
});

it("compares page history only with the next entry of its heading or the live section", () => {
    const p = page("p", "Facts now");
    p.sections.push({ ...p.sections[0], heading: "Other", body: "Other now" });
    const entry = (id: string, heading: string | null, body: string | null, at: number) => ({
        id,
        heading,
        before: body === null ? null : { body, provenance: [], sources: [] },
        kind: "edit" as const,
        highlighted: false,
        at,
    });
    p.history = [
        entry("created", "Facts", null, 1),
        entry("other", "Other", "Other before", 2),
        entry("updated", "Facts", "Facts before", 3),
        entry("page", null, null, 4),
    ];
    const marks = { highlighted: false, reverted: false, revertable: false };
    expect(memoryPageHistoryView(p)).toEqual([
        { ...marks, id: "page", heading: null, kind: "edit", at: 4, before: null, after: null },
        { ...marks, id: "updated", heading: "Facts", kind: "edit", at: 3, before: "Facts before", after: "Facts now" },
        { ...marks, id: "other", heading: "Other", kind: "edit", at: 2, before: "Other before", after: "Other now" },
        { ...marks, id: "created", heading: "Facts", kind: "edit", at: 1, before: null, after: "Facts before" },
    ]);
});

const pagesPath = "../../../server/src/prompt/memory/structured/pages.ts";
const { prunePageHistory } = (await import(/* @vite-ignore */ pagesPath)) as {
    prunePageHistory: (history: MemoryPage["history"], max: number) => MemoryPage["history"];
};

it("shows the original merge and split diffs after repeated history pruning", () => {
    const p = page("p", "Today");
    const snapshot = (body: string) => ({ body, provenance: [], sources: [] });
    const base = { heading: "Facts", before: snapshot("Original"), highlighted: false, at: 1 };
    for (const kind of ["merge", "split"] as const) {
        p.history = [{ ...base, id: "tool", kind }];
        for (const [i, body] of [kind === "merge" ? "Merged" : null, "Later", "Later still", "Yesterday"].entries()) {
            p.history = prunePageHistory(
                [
                    ...p.history,
                    { ...base, id: `h${i}`, at: i + 2, kind: "edit", before: body === null ? null : snapshot(body) },
                ],
                3,
            );
        }
        expect(memoryPageHistoryView(p).map(({ id, before, after }) => [id, before, after])).toEqual([
            ["h3", "Yesterday", "Today"],
            ["h2", "Later still", "Yesterday"],
            ["tool", "Original", kind === "merge" ? "Merged" : null],
        ]);
    }
});

it("keeps merged item and relationship text separate when pruning interleaved changes", () => {
    const history: MemoryPage["history"] = [];
    const evidence = { provenance: [], sources: [] };
    for (const at of [1, 2, 3, 4]) {
        const kind = at === 1 ? "merge" : "edit";
        const base = { at, before: null, highlighted: false };
        history.push(
            {
                ...base,
                kind,
                id: `item-${at}`,
                heading: "inventory",
                entryId: "a",
                entryBefore: { ...evidence, slot: "inventory", label: "Key", text: `Key ${at}` },
            },
            {
                ...base,
                kind,
                id: `rel-${at}`,
                heading: "relationships",
                relationshipId: "a",
                relationshipBefore: { ...evidence, target: { kind: "name", name: "Bob" }, standing: `Ally ${at}` },
            },
        );
    }
    const rows = memoryPageHistoryView({ sections: [], history: prunePageHistory(history, 6) });
    expect(rows.slice(-2)).toMatchObject([
        { id: "rel-1", before: "Ally 1", after: "Ally 2" },
        { id: "item-1", before: "Key 1", after: "Key 2" },
    ]);
});

it("hashes role and Unicode text exactly like server source anchors including a lone surrogate", () => {
    // Fixed server messageSourceHash values; no server imports in the Node client test.
    const message = { role: "char", data: '문 😀\ud800\nquote: "' } as const;
    const v1 = "db8d581f5fb0f0005aa6337e8568fca94baa45dc48b0a9ec2a01cbda9197f8b5";
    const v2 = "v2:fb3ad95bd266b99de71f60e1303e8a2f65c85f886e4bf8960ba96330341313b5";
    // Version 3 digests the markup-stripped text, which equals this plain text.
    const v3 = "v3:fb3ad95bd266b99de71f60e1303e8a2f65c85f886e4bf8960ba96330341313b5";
    expect(memoryMessageHash(message)).toBe(v3);
    expect(memoryMessageHash(message, v1)).toBe(v1);
    expect(memoryMessageHash(message, v2)).toBe(v2);
    // Display markup leaves the version 3 hash alone; version 2 still reads it raw.
    const marked = { ...message, data: '문 <b>😀</b>\ud800\nquote: "\n\n<div class="am"><img src="x"></div>\n' };
    expect(memoryMessageHash(marked)).toBe(v3);
    expect(memoryMessageHash(marked, v2)).toBe("v2:c6c056e5def16121e6d4f71ca9c8d42a2fdba67eb560f92e3bfe3ef0f783cf05");
});

it("joins reconciled held messages as stale with no leaving coverage or request and restores them immediately", () => {
    const messages: Message[] = [
        { chatId: "u", role: "user", data: "Question" },
        { chatId: "a", role: "char", data: "Answer" },
        { chatId: "tail", role: "char", data: "Newest reply" },
    ];
    const sources = messages
        .slice(0, 2)
        .map((m, index) => ({ messageId: m.chatId!, index, hash: memoryMessageHash(m) }));
    const facts = {
        revision: "r1",
        events: [{ ...event("e", sources), messageIds: ["u", "a"], sourceIndex: 0 }],
        runs: [],
    };
    const before = structuredClone(facts);
    const hash = memoryMessageHasher();
    const join = () =>
        joinMemoryCoverage(messages, reconcileMemoryCoverage(facts, messages, hash), {
            windowTurns: 1,
            memoryOn: true,
            screening: NO_SCREENING,
        });
    expect(join().leaving).toEqual([0, 1]);
    messages[1].data = "Edited answer";
    const stale = join();
    expect(stale.rows.slice(0, 2).map(({ state, reason }) => [state, reason])).toEqual([
        ["stale", "changed"],
        ["stale", "changed"],
    ]);
    expect(stale.counts).toMatchObject({ covered: 0, stale: 2 });
    expect(stale.leaving).toEqual([]);
    expect(stale.gap).toEqual([0, 1]);
    messages[1].data = "Answer";
    expect(join().leaving).toEqual([0, 1]);
    expect(facts).toEqual(before);
    expect(authFetch).not.toHaveBeenCalled();
});

it("reads whole chat files across package and thread rounds, restarting both at a moved revision", async () => {
    vi.useFakeTimers();
    try {
        const contents = (revision: string) =>
            Response.json({
                revision,
                pages: [{ id: "page" }],
                events: [{ id: "event" }],
                threads: [{ id: "thread" }],
                facts: [],
                runs: [{ id: "private-run" }],
            });
        const threads = [
            { id: "t1", title: "Return", who: ["page"], state: "open", reminder: "never" },
            { id: "t2", title: "Promise", who: [], state: "done", closedBy: "event", reminder: { from: "turn/문" } },
        ];
        const p = page("page");
        const e = event("event", [anchored(0)]);
        authFetch
            .mockResolvedValueOnce(contents("old"))
            .mockResolvedValueOnce(round("old", [page("abandoned")], [], null))
            .mockResolvedValueOnce(
                Response.json({ revision: "old", threads: [{ ...threads[0], id: "abandoned" }], next: 1 }),
            )
            .mockResolvedValueOnce(Response.json({ reason: "changed", revision: "new" }, { status: 409 }))
            .mockResolvedValueOnce(contents("new"))
            .mockResolvedValueOnce(round("new", [p], [], 1))
            .mockResolvedValueOnce(round("new", [], [e], null))
            .mockResolvedValueOnce(Response.json({ revision: "new", threads: [threads[0]], next: 1 }))
            .mockResolvedValueOnce(Response.json({ revision: "new", threads: [threads[1]], next: null }))
            .mockResolvedValueOnce(noFacts("new"));
        expect(await readStructuredMemoryFile(ref)).toEqual({
            outcome: "ok",
            value: { rows: true, pages: [p], events: [e], threads, facts: [] },
        });
        expect(authFetch.mock.calls.map(([url]) => url)).toEqual([
            `${base}?view=export`,
            `${base}/package?includeTrash=1&cursor=0&revision=old`,
            `${base}/threads?cursor=0&revision=old`,
            `${base}/threads?cursor=1&revision=old`,
            `${base}?view=export`,
            `${base}/package?includeTrash=1&cursor=0&revision=new`,
            `${base}/package?includeTrash=1&cursor=1&revision=new`,
            `${base}/threads?cursor=0&revision=new`,
            `${base}/threads?cursor=1&revision=new`,
            `${base}/facts?cursor=0&revision=new`,
        ]);
    } finally {
        vi.useRealTimers();
    }
});

it("refuses a changing or vanished chat file without partial records, but treats initial chatGone as empty", async () => {
    vi.useFakeTimers();
    try {
        const contents = () =>
            Response.json({ revision: "r", pages: [{ id: "p" }], events: [], threads: [], facts: [], runs: [] });
        const gone = () => Response.json({ reason: "chatGone" }, { status: 404 });
        authFetch.mockResolvedValueOnce(gone());
        expect(await readStructuredMemoryFile(ref)).toEqual({
            outcome: "ok",
            value: { rows: false, pages: [], events: [], threads: [], facts: [] },
        });
        for (const disappearsAfterRestart of [false, true]) {
            authFetch
                .mockReset()
                .mockResolvedValueOnce(contents())
                .mockResolvedValueOnce(round("r", [page("partial")], [], null));
            if (disappearsAfterRestart) {
                authFetch
                    .mockResolvedValueOnce(Response.json({ reason: "changed" }, { status: 409 }))
                    .mockResolvedValueOnce(gone());
            } else {
                authFetch.mockResolvedValueOnce(gone());
            }
            expect(await readStructuredMemoryFile(ref)).toEqual({ outcome: "refused", reason: "chatGone" });
        }
        authFetch.mockReset();
        for (let attempt = 0; attempt < 3; attempt++) {
            authFetch
                .mockResolvedValueOnce(contents())
                .mockResolvedValueOnce(round("r", [page("partial")], [], null))
                .mockResolvedValueOnce(Response.json({ reason: "changed" }, { status: 409 }));
        }
        expect(await readStructuredMemoryFile(ref)).toEqual({ outcome: "refused", reason: "changed" });
        expect(authFetch).toHaveBeenCalledTimes(9);
    } finally {
        vi.useRealTimers();
    }
});

it("keeps the adoption reason on a receipt but restores the writer action after the choice", () => {
    const receipt = { state: "notAutomatic", reason: "awaitingAdoption" };
    expect(memoryReceiptView(receipt, { newest: true, taskLive: false })).toMatchObject({
        kind: "notAutomatic",
        reason: "awaitingAdoption",
        action: null,
    });
    for (const cadence of ["everyTurn", "manual"] as const) {
        const current = { memoryOn: true, cadence, paused: false, pendingRepairs: 0, receipt, taskLive: false };
        expect(memoryWriterNotice({ ...current, adoptionHeld: true })).toEqual({
            kind: "notAutomatic",
            reason: "awaitingAdoption",
            action: null,
        });
        expect(memoryWriterNotice({ ...current, adoptionHeld: true, paused: true })).toEqual({
            kind: "notAutomatic",
            reason: "awaitingAdoption",
            action: null,
        });
        expect(memoryWriterNotice({ ...current, adoptionHeld: false })).toEqual(
            cadence === "manual"
                ? { kind: "notAutomatic", reason: "manual", action: "record" }
                : { kind: null, action: "record" },
        );
    }
});

it("preserves a cost preview's fold count and leaves an absent count absent", async () => {
    const cost = { calls: 0, messages: 0, estimatedTokens: 0 };
    for (const value of [{ ...cost, folds: 3 }, { ...cost, folds: 0 }, cost]) {
        authFetch.mockResolvedValueOnce(Response.json(value));
        expect(await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).toEqual({ outcome: "ok", value });
    }
});

it("reads malformed fold counts as zero without discarding the cost preview", async () => {
    const cost = { calls: 1, messages: 2, estimatedTokens: 3000 };
    for (const folds of [null, "3", -1, 1.5, true, {}, Number.MAX_SAFE_INTEGER + 1]) {
        authFetch.mockResolvedValueOnce(Response.json({ ...cost, folds }));
        expect(await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).toEqual({
            outcome: "ok",
            value: { ...cost, folds: 0 },
        });
    }
});

it("reads cost previews and durable run metadata and abandons through the epoch-bound chat endpoint", async () => {
    authFetch.mockImplementation(async (url, init) => {
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
        if (url === `${base}/cost?mode=record&turns=2&through=reply%2F%EB%AC%B8`) {
            expect(init?.method ?? "GET").toBe("GET");
            return Response.json({ calls: 2, messages: 3, estimatedTokens: 4000 });
        }
        if (url === base)
            return Response.json({
                revision: "r1",
                pages: [],
                events: [],
                threads: [],
                runs: [],
                rebuild: {
                    runId: "run",
                    mode: "backfill",
                    done: 2,
                    total: 5,
                    resumable: false,
                    reason: "sourceReplaced",
                },
                recordedLanguage: "Korean",
            });
        if (url === `${base}/rebuild/abandon`) {
            expect(init?.method).toBe("POST");
            expect(JSON.parse(String(init?.body))).toEqual({ runId: "run" });
            return Response.json({ revision: "r1", abandoned: true });
        }
        throw new Error(`Unexpected request: ${url}`);
    });
    expect(await readStructuredMemoryCost(ref, { mode: "record", turns: 2, through: "reply/문" })).toEqual({
        outcome: "ok",
        value: { calls: 2, messages: 3, estimatedTokens: 4000 },
    });
    expect(await readStructuredMemoryContents(ref)).toMatchObject({
        outcome: "ok",
        value: {
            recordedLanguage: "Korean",
            rebuild: { runId: "run", mode: "backfill", done: 2, total: 5, resumable: false },
        },
    });
    expect(await abandonStructuredMemoryRebuild(ref, "run")).toEqual({
        outcome: "ok",
        value: { revision: "r1", abandoned: true },
    });
    authFetch.mockResolvedValue(Response.json({ calls: 2, messages: 3 }));
    expect((await readStructuredMemoryCost(ref, { mode: "backfill", turns: 1 })).outcome).toBe("failed");
});

it("reads test results of unknown shape and preserves custom prompt receipt and run details", () => {
    for (const value of [
        undefined,
        null,
        7,
        "text",
        [],
        {},
        { kind: "preview" },
        { kind: "memoryTest", outcome: "unknown" },
    ])
        expect(memoryTestResultView(value)).toBeNull();
    const result = memoryTestResultView({
        kind: "memoryTest",
        outcome: "failed",
        customPrompt: true,
        messageIds: ["m1", null, 2],
        patchCalled: true,
        analysis: { event: { title: "<b>Title</b>" } },
        patches: [{ body: "<script>text</script>" }],
        error: "Missing scene",
        slots: { analysis: { unquoted: ["rules", 1], unknown: ["typo"] }, patch: null },
        warnings: null,
        refused: [{ candidate: { targetId: "Gate" }, refusal: "lockedSection" }],
        unverified: null,
        inputTokens: 12,
        outputTokens: {},
    });
    expect(result).toMatchObject({
        outcome: "failed",
        customPrompt: true,
        messageIds: ["m1"],
        patchCalled: true,
        analysis: { event: { title: "<b>Title</b>" } },
        patches: [{ body: "<script>text</script>" }],
        error: "Missing scene",
        slots: { analysis: { unquoted: ["rules"], unknown: ["typo"] }, patch: { unquoted: [], unknown: [] } },
        warnings: [],
        refused: [{ candidate: "Gate", refusal: "lockedSection" }],
        unverified: [],
        inputTokens: 12,
        outputTokens: 0,
    });
    const receipt = { state: "failed", customPrompt: true, error: "Missing scene", reason: "customPromptInvalid" };
    expect(memoryReceiptView(receipt, { newest: true, taskLive: false })).toMatchObject({
        customPrompt: true,
        error: "Missing scene",
    });
    expect(memoryRunView({ customPrompt: true, error: "Missing scene", receipt })).toMatchObject({
        customPrompt: true,
        error: "Missing scene",
        reason: "customPromptInvalid",
    });
    expect(
        memoryReceiptView({ ...receipt, customPrompt: "true", error: 4 }, { newest: true, taskLive: false }),
    ).toMatchObject({ customPrompt: false });
    expect(memoryRunView({ customPrompt: "true" }).customPrompt).toBe(false);
});

it("renders the literal import fixtures with exact bodies, whitespace headings and key lines", async () => {
    const body = '## x\n---\n```yaml\nid: "not metadata"\n```\n> quote\n';
    const p = page("place", body);
    p.sections[0].heading = "  Facts\t  and\n details  ";
    p.aliases = ["Port"];
    p.reshaped = true;
    const e = event("event", [anchored(0)], body);
    e.keyLines = [{ speaker: "  Captain\tName ", text: "one\n  two" }];
    e.openThreads = {
        add: [{ title: "Return", who: ["place"] }],
        close: ["t"],
        transitions: [{ threadId: "t", to: "done" }],
    };
    const threads = [
        {
            id: "t",
            title: "  Return\t soon  ",
            state: "done" as const,
            who: ["place"],
            openedBy: "event",
            closedBy: "event",
        },
    ];
    const archive = await packedMemory({ pages: [p], events: [e], threads });
    const files = ["pages/location/Place [place].md", "timeline.md", "threads.md"].map((path) => ({
        path,
        text: archive[path],
    }));
    expect(files[1].text).toContain("packageVersion: 3\n");
    expect(files[2].text).toContain("packageVersion: 3\n");
    const fixture = new URL("../../../server/src/tests/fixtures/memoryPackage.json", import.meta.url);
    expect(files).toEqual(JSON.parse(readFileSync(fixture, "utf8")));
    const { createdRevision, ...exportedEvent } = e;
    expect(parseMemoryPackage(files)).toEqual({
        pages: [{ ...p, history: [] }],
        events: [exportedEvent],
        facts: [],
        threads,
        refusals: [],
    });
});

it("sends page tools and unzipped package files with the displayed revision and current epoch", async () => {
    const p = page("selected");
    authFetch.mockImplementation(async (url, init) => {
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get(RESOURCE_EPOCH_HEADER)).toBe("epoch");
        if (url.endsWith("/page-tools")) {
            expect(JSON.parse(init!.body as string)).toEqual({
                revision: "displayed",
                tool: { kind: "merge", sourceId: "source", targetId: "selected" },
            });
            return Response.json({ revision: "saved", data: p });
        }
        expect(url).toBe(`${base}/import`);
        expect(JSON.parse(init!.body as string)).toEqual({
            revision: "empty",
            files: [
                { path: "timeline.md", text: "timeline text" },
                { path: "threads.md", text: "thread text" },
            ],
        });
        return Response.json({
            revision: "imported",
            imported: { pages: 0, events: 1, threads: 1 },
            refusals: [{ file: "bad.md", reason: "unreadable" }],
        });
    });
    expect(
        await structuredMemoryPageTool(ref, "displayed", { kind: "merge", sourceId: "source", targetId: "selected" }),
    ).toEqual({ outcome: "ok", value: { revision: "saved", data: p } });
    const zip = zipSync({ "timeline.md": strToU8("timeline text"), "threads.md": strToU8("thread text") });
    expect(await importStructuredMemoryPackage(ref, "empty", zip)).toEqual({
        outcome: "ok",
        value: {
            revision: "imported",
            imported: { pages: 0, events: 1, facts: 0, threads: 1 },
            refusals: [{ file: "bad.md", reason: "unreadable" }],
        },
    });
});

it("keeps citations above live screening and screening above runs and receipts without adding screened gaps", () => {
    const messages: Message[] = [
        { chatId: "cited", role: "char", data: "Cannot help: bad format" },
        { chatId: "refusal", role: "char", data: "Prefix CANNOT HELP: BAD FORMAT suffix" },
        {
            chatId: "format",
            role: "char",
            data: "Bad Format",
            generationInfo: {
                memory: {
                    state: "skipped",
                    reason: "writerPaused",
                    pages: [],
                    refused: [],
                    unverified: [],
                    warnings: [],
                },
            },
        },
        { chatId: "user", role: "user", data: "Cannot help: bad format" },
        { chatId: "latest", role: "char", data: "Answer" },
    ];
    const facts = {
        events: [{ id: "e", title: "Recorded", status: "active" as const, messageIds: ["cited"] }],
        runs: [{ id: "failed", result: "failed" as const, messageIds: ["refusal"] }],
    };
    const screening = { refusal: ["cannot help"], format: ["bad format"] };
    const join = () => joinMemoryCoverage(messages, facts, { windowTurns: 1, memoryOn: true, screening });
    const before = structuredClone(facts);
    expect(join().rows.map(({ state, reason }) => ({ state, reason }))).toEqual([
        { state: "covered", reason: undefined },
        { state: "excluded", reason: "screenedRefusal" },
        { state: "excluded", reason: "screenedFormat" },
        { state: "pending", reason: undefined },
        { state: "pending", reason: undefined },
    ]);
    expect(join()).toMatchObject({ gap: [], leaving: [0] });
    screening.refusal = [];
    expect(join().rows[1]).toMatchObject({ state: "excluded", reason: "screenedFormat" });
    messages[1].data = "Corrected answer";
    expect(join().rows[1]).toMatchObject({ state: "failed", runId: "failed" });
    expect(join().gap).toEqual([1]);
    expect(facts).toEqual(before);
});

it("lets a report's failed writer stand only while the chat's runs still end in a failure", () => {
    const failed = { coverage: "covered" as const, writer: { state: "failed" as const } };
    const over = { lastRunFailed: false };
    // No facts read, or facts that confirm it: the report is all there is.
    expect(standingMemoryReport(failed, null, undefined)).toBe(failed);
    expect(standingMemoryReport(failed, { lastRunFailed: true }, { state: "recorded" })).toBe(failed);
    // A later run made it good. A fill gaps leaves no receipt, so nothing says whether the newest reply waits.
    for (const receipt of [undefined, null, "recorded", { state: "failed" }, { state: "notAutomatic" }]) {
        const standing = standingMemoryReport(failed, over, receipt);
        expect(standing).toEqual({ coverage: "covered" });
        expect("writer" in standing).toBe(false);
    }
    expect(standingMemoryReport(failed, over, { state: "recorded", eventId: "e" })).toEqual({
        coverage: "covered",
        writer: { state: "recorded" },
    });
    expect(failed.writer).toEqual({ state: "failed" });
    // Every other state is the send's own word, whatever the runs say now.
    for (const state of ["recorded", "pending", "paused", "notAutomatic"] as const) {
        const memory = { writer: { state, reason: "repair" } };
        expect(standingMemoryReport(memory, over, { state: "recorded" })).toBe(memory);
    }
    const none: { coverage: "gap"; writer?: { state: "failed" } } = { coverage: "gap" };
    expect(standingMemoryReport(none, over, undefined)).toBe(none);
});

it("prefers the current writer rule, clears old tab-bound warnings on null, and keeps receipt fallback when absent", () => {
    const current = {
        memoryOn: true,
        cadence: "everyTurn" as const,
        paused: false,
        pendingRepairs: 0,
        adoptionHeld: false,
        taskLive: false,
    };
    for (const reason of ["pluginModel", "requestTrigger"] as const) {
        const receipt = { state: "notAutomatic", reason };
        const other = reason === "pluginModel" ? "requestTrigger" : "pluginModel";
        expect(memoryWriterNotice({ ...current, receipt, writerBlockingReason: other })).toEqual({
            kind: "notAutomatic",
            reason: other,
            action: "record",
        });
        expect(memoryWriterNotice({ ...current, receipt, writerBlockingReason: null })).toEqual({
            kind: null,
            action: "record",
        });
        expect(memoryWriterNotice({ ...current, receipt })).toEqual({
            kind: "notAutomatic",
            reason,
            action: "record",
        });
        expect(memoryWriterNotice({ ...current, receipt: undefined, writerBlockingReason: reason })).toEqual({
            kind: "notAutomatic",
            reason,
            action: "record",
        });
    }
});

it("hashes the unexpanded greeting identically in the tab and server with the greeting domain", async () => {
    // A computed import keeps the server graph outside the tab TypeScript project.
    const serverPath = path.resolve(import.meta.dirname, "../../../server/src/data/memoryStore.ts");
    const { greetingSourceHash } = (await import(/* @vite-ignore */ serverPath)) as {
        greetingSourceHash(text: string): string;
    };
    const text = "Welcome {{user}}, says {{char}}. 문 😀";
    const expected = `v3:${createHash("sha256")
        .update(JSON.stringify(["greeting", text]))
        .digest("hex")}`;
    for (const stored of [text, `<p class="old">${text}</p>`, ` <div data-new="yes">${text}</div><!-- hidden --> `]) {
        expect(greetingSourceHash(stored)).toBe(expected);
        expect(memoryGreetingHash(stored)).toBe(expected);
    }
});

it("keeps a moved greeting citation unchanged while exact slot matching rejects it", () => {
    const text = "The beacon is blue.";
    const card = { firstMessage: "Welcome.", alternateGreetings: [text, "Come in."] };
    const movedCard = { ...card, alternateGreetings: ["Come in.", `<p>${text}</p>`] };
    const original = memoryPanelGreeting(card, { fmIndex: 0, message: [] })!.source!;
    const moved = memoryPanelGreeting(movedCard, { fmIndex: 1, message: [] })!.source!;
    expect(moved).toEqual({ fmIndex: 1, hash: original.hash });
    expect(greetingCited(original, moved)).toBe(false);
    expect(memoryGreetingChanged({ greeting: original }, moved)).toBe(false);
});

it("joins the greeting as the first coverage row and orders its event before surviving message sources", () => {
    const messages: Message[] = [
        { chatId: "old", role: "char", data: "Old reply" },
        { chatId: "recent", role: "char", data: "Recent reply" },
    ];
    const greeting = { fmIndex: -1, hash: memoryGreetingHash("Original greeting") };
    const current = { fmIndex: 0, hash: memoryGreetingHash("Swiped greeting") };
    const early = { ...event("early", []), messageIds: ["old"], sourceIndex: 0 };
    const opening = { ...event("opening", []), greeting, messageIds: ["recent"], sourceIndex: 1 };
    const facts = { revision: "r1", events: [early, opening], runs: [] };
    const before = structuredClone(facts);
    const reconciled = reconcileMemoryCoverage(facts, messages, memoryMessageHasher(), current);
    expect(reconciled.events[1]).toEqual({ ...opening, greetingChanged: true });
    const options = { windowTurns: 1, memoryOn: true, screening: NO_SCREENING };
    const joined = joinMemoryCoverage(messages, reconciled, options, { source: current, text: "Swiped greeting" });
    expect(joined.rows.map(({ role, index }) => [role, index])).toEqual([
        ["greeting", -1],
        ["char", 0],
        ["char", 1],
    ]);
    expect(joined.rows[0]).toMatchObject({ state: "covered", eventId: "opening", greetingChanged: ["opening"] });
    expect(joined.leaving).toEqual([0, 1]);
    expect(memoryTimelineRows(facts.events, messages).map(({ event }) => event.id)).toEqual(["opening", "early"]);
    expect(
        joinMemoryCoverage(messages, { events: [], runs: [] }, options, { source: null, text: "" }).rows.map(
            ({ role }) => role,
        ),
    ).toEqual(["char", "char"]);
    expect(joinMemoryCoverage(messages, facts, options, { source: null, text: "" }).rows[0]).toMatchObject({
        role: "greeting",
        state: "covered",
    });
    expect(facts).toEqual(before);
});
