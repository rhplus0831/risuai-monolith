// @vitest-environment happy-dom
import { fromStore, writable } from "svelte/store";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { language } from "src/lang";
import { selectChat, patchMessage } from "src/ts/storage/chatStore.svelte";
import { chatStatusKey, noteMemoryThreadEdit } from "src/ts/process/chatStatus.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { followedJobs } from "src/ts/process/serverCommands";
import { alertConfirm, alertSelect, alertError, alertToast } from "src/ts/alert";
import { requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import { STRUCTURED_MEMORY_LIMITS, type MemoryThread } from "../../../../shared/structuredMemory.ts";
import {
    changeSelect,
    chooseTab,
    chooseThreadFilter,
    click,
    context,
    deferred,
    included,
    install,
    message,
    open,
    press,
    previewAnswer,
    query,
    reads,
    ref,
    releases,
    sentEdits,
    serveMemory,
    serveResponseAt,
    settle,
    setupStructuredMemoryPanel,
    target,
    typePageField,
    unmountPanel,
} from "./tests/panelHarness";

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

beforeEach(() => vi.mocked(alertSelect).mockReset().mockResolvedValue("0"));
afterEach(() => {
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
});

function threadTabLabel() {
    const { sections, threads } = language.structuredMemory.panel;
    return [...target.querySelectorAll(`[role="group"][aria-label="${sections}"] [data-segment-btn]`)]
        .map((button) => button.textContent.trim())
        .find((label) => label.startsWith(threads));
}

const threadRows = () =>
    [...target.querySelectorAll<HTMLElement>("[data-memory-thread]")].map((row) => row.dataset.memoryThread);
const threadFilters = () =>
    [...target.querySelectorAll("[data-memory-thread-filter] [data-segment-btn]")].map((button) =>
        button.textContent.trim(),
    );

const reviewLabel = "[data-memory-thread-review]";
const proposalBox = "[data-memory-thread-proposal]";
const reviewButton = () => query(reviewLabel)!.closest("button")!;
const reviewRow = (id: string, state: MemoryThread["state"] = "open", title = id) => ({ id, state, title, bytes: 100 });
function serveReviewRows(
    rows: ReturnType<typeof reviewRow>[],
    options: { chatId?: string; ready?: Promise<void> } = {},
) {
    serveResponseAt(`/api/memory/structured/c/${options.chatId ?? "k"}`, async () => {
        await options.ready;
        return Response.json({ revision: "r1", pages: [], events: [], runs: [], threads: rows });
    });
}
function reportQuiet(quietThreads: { id: string; turns: number }[]) {
    patchMessage(ref, "a1", {
        generationInfo: {
            context: context({
                kind: "structuredMemory",
                tokens: 0,
                coverage: "covered",
                quietThreads,
                quietTotal: quietThreads.length,
            }),
        },
    });
}
function expectReview(ids: string[]) {
    expect(io.runServerJob).toHaveBeenCalledExactlyOnceWith(
        ref,
        expect.objectContaining({
            kind: "command",
            command: { type: "memoryThreadReview", threadIds: ids },
        }),
    );
}

it("groups threads newest first, filters titles as typed and marks used and quiet rows independently", async () => {
    const rows = [
        { id: "letter", title: "Lost letter", state: "open" },
        { id: "door", title: "Door closed", state: "done" },
        { id: "key", title: "Find the key", state: "progress" },
        { id: "map", title: "Lost map", state: "paused" },
        { id: "boat", title: "Boat sold", state: "cancelled" },
        { id: "seal", title: "Repair the seal", state: "partial" },
    ];
    serveResponseAt("/api/memory/structured/c/k", () =>
        Response.json({
            revision: "r1",
            pages: [],
            events: [],
            runs: [],
            threads: rows.map((row) => ({ ...row, bytes: 100 })),
        }),
    );
    patchMessage(ref, "a1", {
        generationInfo: {
            context: context({
                kind: "structuredMemory",
                tokens: 20,
                coverage: "covered",
                items: [{ ...included("key"), kind: "thread", lane: "threads" }],
                quietThreads: [
                    { id: "letter", turns: 21 },
                    { id: "seal", turns: 11 },
                ],
                quietTotal: 7,
            }),
        },
    });
    await open();
    const filters = language.structuredMemory.threads.filters;
    expect(threadTabLabel()).toBe("Threads (3)");
    expect(reads("threads")).toEqual([]);
    await chooseTab("threads");
    expect(threadFilters()).toEqual([
        `${filters.unresolved} (3)`,
        `${filters.onHold} (1)`,
        `${filters.ended} (2)`,
        `${filters.all} (6)`,
        `${filters.quiet} (2)`,
    ]);
    expect(query("[data-memory-thread-filter]")?.dataset.memoryThreadFilter).toBe("unresolved");
    expect(threadRows()).toEqual(["partial", "progress", "open"]);
    expect(query('[data-memory-thread="progress"] [data-memory-thread-used]')?.getAttribute("aria-label")).toBe(
        language.structuredMemory.panel.usedInLastSend,
    );
    expect(target.querySelectorAll("[data-memory-thread-used]")).toHaveLength(1);
    const quietMarks = [...target.querySelectorAll("[data-memory-thread-quiet]")].map((mark) => [
        mark.closest<HTMLElement>("[data-memory-thread]").dataset.memoryThread,
        mark.textContent.trim(),
    ]);
    expect(quietMarks).toEqual([
        ["partial", "Quiet for 11 turns"],
        ["open", "Quiet for 21 turns"],
    ]);

    await chooseThreadFilter("quiet");
    expect(threadRows()).toEqual(["partial", "open"]);
    await chooseThreadFilter("onHold");
    expect(threadRows()).toEqual(["paused"]);
    await chooseThreadFilter("ended");
    expect(threadRows()).toEqual(["cancelled", "done"]);
    await chooseThreadFilter("all");
    const all = ["partial", "progress", "open", "paused", "cancelled", "done"];
    expect(threadRows()).toEqual(all);
    for (const action of ["done", "cancelled"]) {
        expect(
            [...target.querySelectorAll(`[data-memory-thread-action="${action}"]`)].map(
                (button) => button.closest<HTMLElement>("[data-memory-thread]").dataset.memoryThread,
            ),
        ).toEqual(["partial", "progress", "open"]);
    }
    typePageField("[data-memory-thread-title-filter] input", "lost");
    expect(threadRows()).toEqual(["open", "paused"]);
    typePageField("[data-memory-thread-title-filter] input", "");
    expect(threadRows()).toEqual(all);
});

it.each(["done", "cancelled"] as const)(
    "marks an unresolved thread %s from the newest eligible message and updates the tab count",
    async (state) => {
        const memory = serveMemory();
        memory.thread.state = "open";
        patchMessage(ref, "a1", { disabled: true });
        serveResponseAt("/api/memory/structured/c/k/edits", () =>
            Response.json({
                revision: "finished",
                kind: "threads",
                data: { ...memory.thread, state, reminder: { from: "u1" } },
            }),
        );
        await open();
        expect(threadTabLabel()).toBe("Threads (1)");
        await chooseTab("threads");
        press(`[data-memory-thread-action="${state}"]`);
        await settle();
        expect(sentEdits()).toEqual([
            { revision: memory.revision, edit: { kind: "thread", threadId: "t", state, reminder: { from: "u1" } } },
        ]);
        expect(threadRows()).toEqual([]);
        expect(threadTabLabel()).toBe("Threads");
    },
);

it.each([
    {
        history: "skips every hidden message at the end",
        messages: [
            message("u0", "user"),
            message("a0", "char"),
            { ...message("u1", "user"), disabled: true as const },
            { ...message("a1", "char"), disabled: true as const },
        ],
        from: "a0",
    },
    {
        history: "names a message after the cutoff",
        messages: [
            message("u0", "user"),
            { ...message("a0", "char"), disabled: "allBefore" as const },
            message("u1", "user"),
        ],
        from: "u1",
    },
    {
        history: "names nothing at or before the cutoff",
        messages: [
            message("u0", "user"),
            { ...message("a0", "char"), disabled: "allBefore" as const },
            { ...message("u1", "user"), disabled: true as const },
        ],
        from: undefined,
    },
    {
        history: "sends none if the newest id is invalid",
        messages: [message("u0", "user"), message("..", "char")],
        from: undefined,
    },
])("$history when a thread edit restarts its reminder", async ({ messages, from }) => {
    install(messages);
    const memory = serveMemory();
    memory.thread.state = "open";
    serveResponseAt("/api/memory/structured/c/k/edits", () =>
        Response.json({ revision: "finished", kind: "threads", data: { ...memory.thread, state: "done" } }),
    );
    await open();
    await chooseTab("threads");
    press('[data-memory-thread-action="done"]');
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: memory.revision,
            edit: { kind: "thread", threadId: "t", state: "done", ...(from ? { reminder: { from } } : {}) },
        },
    ]);
});

it("shares one contents read when the thread target updates the tab count", async () => {
    const rows = [reviewRow("lost")];
    const ready = deferred<void>();
    serveReviewRows(rows, { ready: ready.promise });
    requestMemoryPanelTarget(ref, { tab: "threads", view: "quiet" });
    await open();
    ready.resolve();
    await settle();
    const requests = () => io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length;
    expect(threadTabLabel()).toBe("Threads (1)");
    expect.soft(requests()).toBe(1);
    rows.push(reviewRow("second"));
    click("[data-memory-panel-refresh]");
    await settle();
    expect(threadTabLabel()).toBe("Threads (2)");
    expect(requests()).toBe(2);
});

it("selects Ended and expands the thread requested before the panel opens", async () => {
    const { thread } = serveMemory();
    thread.state = "done";
    requestMemoryPanelTarget(ref, { tab: "threads", id: thread.id });
    await open();

    const selected = query('[data-memory-thread-filter] button[aria-pressed="true"]');
    expect(selected?.textContent.trim()).toBe(`${language.structuredMemory.threads.filters.ended} (1)`);
    const threadButton = query('[data-memory-thread="done"] button[aria-expanded]');
    expect(threadButton?.textContent ?? "").toContain(thread.title);
    expect(threadButton?.getAttribute("aria-expanded")).toBe("true");
});

it("opens Needs a look when contents arrive and returns to Unresolved as the last quiet thread is acknowledged", async () => {
    const memory = serveMemory();
    memory.thread.state = "open";
    const loaded = deferred<void>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") await loaded.promise;
        return fetch(url, init, options);
    });
    requestMemoryPanelTarget(ref, { tab: "threads", view: "quiet" });
    await open();
    expect(query('[data-memory-panel="threads"]')).not.toBeNull();
    expect(threadRows()).toEqual([]);
    patchMessage(ref, "a0", {
        generationInfo: {
            context: context({
                kind: "structuredMemory",
                tokens: 0,
                coverage: "covered",
                quietThreads: [{ id: "t", turns: 13 }],
                quietTotal: 1,
            }),
        },
    });
    patchMessage(ref, "a1", { disabled: true });
    await settle();
    loaded.resolve();
    await settle();
    expect(query("[data-memory-thread-filter]")?.dataset.memoryThreadFilter).toBe("quiet");
    expect(threadRows()).toEqual(["open"]);
    click("[data-memory-thread] button[aria-expanded]");
    await settle();
    const editPath = "/api/memory/structured/c/k/edits";
    const answer = (revision: string, reminder?: MemoryThread["reminder"]) => {
        memory.thread.reminder = reminder;
        return Response.json({ revision, kind: "threads", data: memory.thread });
    };
    const acknowledgement = deferred<Response>();
    serveResponseAt(editPath, () => acknowledgement.promise);
    press('[data-memory-thread-action="still"]');
    await settle();
    expect(query("[data-memory-thread-quiet]")?.textContent.trim()).toBe("Quiet for 13 turns");
    acknowledgement.resolve(answer("acknowledged", { from: "u1" }));
    await settle();
    const filters = language.structuredMemory.threads.filters;
    expect(query("[data-memory-thread-filter]")?.dataset.memoryThreadFilter).toBe("unresolved");
    expect(threadFilters()).toEqual([
        `${filters.unresolved} (1)`,
        `${filters.onHold} (0)`,
        `${filters.ended} (0)`,
        `${filters.all} (1)`,
    ]);
    expect(threadRows()).toEqual(["open"]);
    expect(query("[data-memory-thread-quiet]")).toBeNull();
    // The same unresolved row can be opened again if changing filters collapsed it.
    const collapsed = query('[data-memory-thread] button[aria-expanded="false"]');
    if (collapsed) {
        collapsed.click();
        await settle();
    }
    serveResponseAt(editPath, () => answer("muted", "never"));
    press('[data-memory-thread-action="never"]');
    await settle();
    expect(query('[data-memory-thread-action="still"]')).toBeNull();
    expect(query('[data-memory-thread-action="never"]')).toBeNull();
    serveResponseAt(editPath, () => answer("enabled"));
    press('[data-memory-thread-action="on"]');
    await settle();
    expect(query('[data-memory-thread-action="on"]')).toBeNull();
    expect(query('[data-memory-thread-action="still"]')).not.toBeNull();
    expect(sentEdits()).toEqual([
        { revision: memory.revision, edit: { kind: "thread", threadId: "t", reminder: { from: "u1" } } },
        { revision: "acknowledged", edit: { kind: "thread", threadId: "t", reminder: "never" } },
        { revision: "muted", edit: { kind: "thread", threadId: "t", reminder: "on" } },
    ]);
});

it("omits Still going and sends a state alone when the chat has no message to name", async () => {
    install([]);
    const memory = serveMemory();
    memory.thread.state = "open";
    serveResponseAt("/api/memory/structured/c/k/edits", () =>
        Response.json({
            revision: "finished",
            kind: "threads",
            data: { ...memory.thread, state: "done" },
        }),
    );
    await open();
    await chooseTab("threads");
    click("[data-memory-thread] button[aria-expanded]");
    await settle();
    expect(query('[data-memory-thread-action="never"]')).not.toBeNull();
    expect(query('[data-memory-thread-action="still"]')).toBeNull();
    press('[data-memory-thread-action="done"]');
    await settle();
    expect(sentEdits()).toEqual([
        { revision: memory.revision, edit: { kind: "thread", threadId: "t", state: "done" } },
    ]);
});

it("reviews up to forty matching unresolved threads, quietest first even beyond Show more, and holds the chat until done", async () => {
    const matches = Array.from({ length: 205 }, (_, i) => reviewRow(`t${i}`, "open", `Harbor ${i}`));
    serveReviewRows([...matches, reviewRow("other"), reviewRow("paused", "paused", "Harbor on hold")]);
    reportQuiet([
        { id: "t1", turns: 12 },
        { id: "paused", turns: 50 },
        { id: "other", turns: 45 },
        { id: "t0", turns: 24 },
    ]);
    const pending = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
    releases.push(() => pending.resolve(previewAnswer({ reviews: [] })));
    io.runServerJob.mockReturnValueOnce(pending.promise);
    await open();
    await chooseTab("threads");
    await chooseThreadFilter("all");
    typePageField("[data-memory-thread-title-filter] input", "Harbor");
    expect(query("[data-memory-thread-show-more]")).not.toBeNull();
    expect(target.textContent).not.toContain("Harbor 0");
    expect(reviewButton().textContent.trim()).toBe(language.structuredMemory.threads.review);
    expect(
        reviewButton().compareDocumentPosition(query("[data-memory-thread]")!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    press(reviewLabel);
    await settle();
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    const command = io.runServerJob.mock.calls[0][1].command;
    expect(command?.type).toBe("memoryThreadReview");
    if (command?.type !== "memoryThreadReview") throw new Error("Missing thread review");
    expect(command.threadIds.slice(0, 2)).toEqual(["t0", "t1"]);
    expect(command.threadIds).toHaveLength(40);
    expect(new Set(command.threadIds).size).toBe(40);
    expect(matches.map((row) => row.id)).toEqual(expect.arrayContaining(command.threadIds));
    expect(reviewButton().disabled).toBe(true);
    expect(query("[data-memory-panel-read-only]")).not.toBeNull();
    const secondSend = beginLocalSend(ref);
    if (secondSend) releases.push(secondSend);
    expect(secondSend).toBeNull();
    pending.resolve(previewAnswer({ reviews: [{ threadId: "t0", verdict: "keep", reason: "Still waiting." }] }));
    await settle();
    expect(query("[data-memory-panel-read-only]")).toBeNull();
    expect(reviewButton().disabled).toBe(false);
    expect(target.textContent).toContain(language.structuredMemory.threads.noSuggestions);
    expect(query(proposalBox)).toBeNull();

    await chooseThreadFilter("quiet");
    io.runServerJob.mockClear().mockResolvedValueOnce(previewAnswer({ reviews: [] }));
    press(reviewLabel);
    await settle();
    expectReview(["t0", "t1"]);
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("accepts or dismisses individual proposals and clears a suggestion on an ordinary thread edit", async () => {
    const text = language.structuredMemory.threads;
    serveReviewRows([reviewRow("gate", "open"), reviewRow("ferry", "partial"), reviewRow("crew", "progress")]);
    patchMessage(ref, "a1", { disabled: true });
    const gate = '[data-memory-thread="open"]';
    const ferry = '[data-memory-thread="partial"]';
    const crew = '[data-memory-thread="progress"]';
    const suggestions = [
        { threadId: "gate", verdict: "cancelled", reason: "The gate was removed." },
        { threadId: "ferry", verdict: "done", reason: "The boat arrived." },
        { threadId: "crew", verdict: "done", reason: "Everyone signed." },
    ] as const;
    io.runServerJob.mockResolvedValueOnce(previewAnswer({ reviews: suggestions }));
    await open();
    await chooseTab("threads");
    await chooseThreadFilter("all");
    press(reviewLabel);
    await settle();
    expect([...target.querySelectorAll("button")].some((button) => /accept all/i.test(button.textContent))).toBe(false);
    for (const [i, row] of [gate, ferry, crew].entries()) {
        const proposal = query(`${row} ${proposalBox}`);
        expect(proposal?.textContent).toContain(text.proposal(text.states[suggestions[i].verdict]));
        expect(proposal?.textContent).toContain(suggestions[i].reason);
        for (const action of ["accept", "dismiss"])
            expect(proposal?.querySelector(`[data-memory-thread-proposal-action="${action}"]`)).not.toBeNull();
    }
    press(`${ferry} [data-memory-thread-proposal-action="dismiss"]`);
    expect(query(`${ferry} ${proposalBox}`)).toBeNull();
    expect(sentEdits()).toEqual([]);

    const accepted = deferred<Response>();
    serveResponseAt("/api/memory/structured/c/k/edits", () => accepted.promise);
    press(`${gate} [data-memory-thread-proposal-action="accept"]`);
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "r1", edit: { kind: "thread", threadId: "gate", state: "cancelled", reminder: { from: "u1" } } },
    ]);
    expect(reviewButton().disabled).toBe(true);
    accepted.resolve(
        Response.json({ revision: "r2", kind: "threads", data: { ...reviewRow("gate", "cancelled"), who: [] } }),
    );
    await settle();
    expect(reviewButton().disabled).toBe(false);
    expect(query('[data-memory-thread="cancelled"]')?.textContent).toContain("gate");
    expect(target.querySelectorAll(proposalBox)).toHaveLength(1);
    expect(query(`${crew} ${proposalBox}`)?.textContent).toContain("Everyone signed.");

    // Leave the thread unresolved, so losing its proposal can only be due to the edit itself.
    click(`${crew} button[aria-expanded]`);
    serveResponseAt("/api/memory/structured/c/k/edits", () =>
        Response.json({ revision: "r3", kind: "threads", data: { ...reviewRow("crew", "open"), who: [] } }),
    );
    changeSelect('[data-memory-thread-state="crew"]', "open");
    await settle();
    expect(sentEdits()[1]).toEqual({
        revision: "r2",
        edit: { kind: "thread", threadId: "crew", state: "open", reminder: { from: "u1" } },
    });
    expect(query(proposalBox)).toBeNull();
});

it("forgets removed and resolved proposals after a read and clears remaining proposals on leaving Threads", async () => {
    const rows = ["letter", "gate", "crew"].map((id) => reviewRow(id));
    serveReviewRows(rows);
    io.runServerJob.mockResolvedValueOnce(
        previewAnswer({ reviews: rows.map(({ id }) => ({ threadId: id, verdict: "done", reason: "Resolved " + id })) }),
    );
    await open();
    await chooseTab("threads");
    await chooseThreadFilter("all");
    press(reviewLabel);
    await settle();
    expect(target.querySelectorAll(proposalBox)).toHaveLength(3);
    rows.shift();
    rows[0].state = "paused";
    click("[data-memory-panel-refresh]");
    await settle();
    expect([...target.querySelectorAll(proposalBox)].map((el) => el.textContent)).toEqual([
        expect.stringContaining("Resolved crew"),
    ]);
    rows.push(reviewRow("letter"));
    rows[0].state = "open";
    click("[data-memory-panel-refresh]");
    await settle();
    expect(threadRows()).toHaveLength(3);
    expect(target.querySelectorAll(proposalBox)).toHaveLength(1);
    await chooseTab("coverage");
    await chooseTab("threads");
    expect(threadRows()).toHaveLength(3);
    expect(query(proposalBox)).toBeNull();
});

it("reviews only standing quiet threads once after contents arrive, including across refresh and chat switches", async () => {
    const ready = deferred<void>();
    const rows = [reviewRow("gate"), reviewRow("ferry", "partial"), reviewRow("held", "paused"), reviewRow("fresh")];
    serveReviewRows(rows, { ready: ready.promise });
    serveReviewRows(rows, { chatId: "other" });
    reportQuiet([
        { id: "ferry", turns: 12 },
        { id: "gate", turns: 20 },
        { id: "held", turns: 30 },
        { id: "missing", turns: 40 },
    ]);
    io.runServerJob.mockResolvedValue(
        previewAnswer({ reviews: [{ threadId: "gate", verdict: "done", reason: "The gate opened." }] }),
    );
    requestMemoryPanelTarget(ref, { tab: "threads", view: "quiet", review: true });
    await open();
    expect(io.runServerJob).not.toHaveBeenCalled();
    ready.resolve();
    await settle();
    expectReview(["gate", "ferry"]);
    expect(query(proposalBox)?.textContent).toContain("The gate opened.");
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query(proposalBox)?.textContent).toContain("The gate opened.");
    for (const chatId of ["other", "k"]) {
        selectChat("c", chatId);
        await settle();
        expect(threadRows().length).toBeGreaterThan(0);
        expectReview(["gate", "ferry"]);
        expect(query(proposalBox)).toBeNull();
    }
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("leaves the fallback Unresolved list unreviewed when no standing quiet threads remain", async () => {
    const ready = deferred<void>();
    serveReviewRows([reviewRow("acknowledged")], { ready: ready.promise });
    reportQuiet([{ id: "acknowledged", turns: 20 }]);
    io.runServerJob.mockResolvedValue(previewAnswer({ reviews: [] }));
    requestMemoryPanelTarget(ref, { tab: "threads", view: "quiet", review: true });
    await open();
    noteMemoryThreadEdit(ref, {
        id: "acknowledged",
        title: "Still underway",
        state: "open",
        who: [],
        reminder: { from: "a1" },
    });
    ready.resolve();
    await settle();
    expect(query("[data-memory-thread-filter]")?.dataset.memoryThreadFilter).toBe("unresolved");
    expect(threadRows()).toEqual(["open"]);
    expect(io.runServerJob).not.toHaveBeenCalled();
    expect(alertToast).not.toHaveBeenCalled();
});

it("reports a busy review target once and keeps Review disabled while the panel is read-only", async () => {
    serveReviewRows([reviewRow("gate")]);
    reportQuiet([{ id: "gate", turns: 20 }]);
    followedJobs.set(new Map([["another-job", chatStatusKey(ref)]]));
    io.runServerJob.mockResolvedValue(previewAnswer({ reviews: [] }));
    requestMemoryPanelTarget(ref, { tab: "threads", view: "quiet", review: true });
    await open();
    expect(reviewButton().disabled).toBe(true);
    expect(alertToast).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.threads.reviewBusy);
    followedJobs.set(new Map());
    await settle();
    expect(reviewButton().disabled).toBe(false);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("explains a busy chat or unavailable review result and releases the reservation after each job", async () => {
    serveReviewRows([reviewRow("gate")]);
    await open();
    await chooseTab("threads");
    const text = language.structuredMemory.threads;
    // The chat was taken since the button rendered.
    const release = beginLocalSend(ref)!;
    releases.push(release);
    reviewButton().click();
    await settle();
    expect(alertToast).toHaveBeenCalledExactlyOnceWith(text.reviewBusy);
    expect(io.runServerJob).not.toHaveBeenCalled();
    release();
    await settle();
    const outcomes: [Awaited<ReturnType<typeof io.runServerJob>>, string][] = [
        [{ outcome: "followed", terminal: null }, language.structuredMemory.receipt.busy],
        [{ outcome: "started", terminal: "lost" }, text.reviewLost],
        [{ outcome: "started", terminal: { type: "done", epoch: "e", revision: null } }, text.reviewLost],
        [previewAnswer({ reviews: [{ threadId: "gate", verdict: "done", reason: 42 }] }), text.reviewLost],
    ];
    for (const [answer, notice] of outcomes) {
        vi.mocked(alertToast).mockClear();
        io.runServerJob.mockResolvedValueOnce(answer);
        press(reviewLabel);
        await settle();
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(notice);
        expect(reviewButton().disabled).toBe(false);
        expect(query(proposalBox)).toBeNull();
        expect(target.textContent).not.toContain(text.noSuggestions);
    }
});

const threadHeader = "[data-memory-thread] button[aria-expanded]";
const renameField = "[data-memory-thread-rename-title] input";
const renameSave = "[data-memory-thread-rename-save]";
const renameInput = () => target.querySelector<HTMLInputElement>(renameField);

async function openThreadRename() {
    const memory = serveMemory();
    memory.thread.state = "open";
    await open();
    await chooseTab("threads");
    click(threadHeader);
    await settle();
    press("[data-memory-thread-rename]");
    return memory;
}

it("prefills the rename, validates its title and shows the saved title after a title-only edit", async () => {
    const memory = await openThreadRename();
    const title = "Find the missing key";
    serveResponseAt("/api/memory/structured/c/k/edits", () =>
        Response.json({ revision: "renamed", kind: "threads", data: { ...memory.thread, title } }),
    );
    const limit = STRUCTURED_MEMORY_LIMITS.threadTitleChars;
    expect(renameInput()?.value).toBe("A promise");
    for (const value of ["  A promise  ", "   ", ` ${"x".repeat(limit + 1)} `]) {
        typePageField(renameField, value);
        expect(query(renameSave)?.closest("button")?.disabled).toBe(true);
    }
    expect(query("[data-memory-thread-rename-count]")?.textContent.trim()).toBe(
        language.structuredMemory.pages.characters(limit + 1, limit),
    );

    typePageField(renameField, `  ${title}  `);
    press(renameSave);
    await settle();

    expect(sentEdits()).toEqual([{ revision: memory.revision, edit: { kind: "thread", threadId: "t", title } }]);
    expect(query(threadHeader)?.textContent).toContain(title);
    expect(query("[data-memory-thread-rename-form]")).toBeNull();
});

it.each([
    { status: 400, body: { error: "Invalid title" }, rollback: false },
    {
        status: 400,
        body: { error: "An unresolved thread already goes by that title", reason: "duplicateThreadTitle" },
        rollback: true,
    },
    { status: 409, body: { revision: "new-revision" }, rollback: false },
])("restores the thread after HTTP $status (reset duplicate input: $rollback)", async ({ status, body, rollback }) => {
    await openThreadRename();
    const memoryPath = "/api/memory/structured/c/k";
    const title = "The sealed letter";
    const typed = `  ${title}  `;
    const refusal = Response.json(body, { status });
    const reply = deferred<Response>();
    const reread = deferred<void>();
    releases.push(
        () => reply.resolve(refusal),
        () => reread.resolve(),
    );
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === memoryPath) await reread.promise;
        return fetch(url, init, options);
    });
    serveResponseAt(`${memoryPath}/edits`, () => reply.promise);

    typePageField(renameField, typed);
    press(renameSave);
    expect(query(threadHeader)?.textContent).toContain(title);

    reply.resolve(refusal);
    await settle();
    expect(query(threadHeader)?.textContent).toContain("A promise");
    expect(query("[data-memory-thread-rename-form]")).not.toBeNull();
    reread.resolve();
    await settle();
    expect(renameInput()?.value).toBe(rollback ? "A promise" : typed);
    if (rollback) {
        expect(alertError).toHaveBeenCalledWith("An unresolved thread already goes by that title.");
        expect(editorDrafts.records).toHaveLength(0);
    }
});

it("closes a rename as a conflicted draft when a read finds a title given on another device", async () => {
    const memory = await openThreadRename();
    typePageField(renameField, "Find the missing key");
    memory.thread.title = "The sealed letter";
    memory.revision = "renamed-elsewhere";
    click("[data-memory-panel-refresh]");
    await settle();
    query(renameSave)?.closest("button")?.click();
    await settle();

    expect(sentEdits()).toEqual([]);
    expect(query(threadHeader)?.textContent).toContain("The sealed letter");
    expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: "Find the missing key" }]);
});

it("blocks adding and changing thread state until the full transcript supplies the now anchor", async () => {
    install([message("u0", "user"), message("a0", "char")]);
    const window = fromStore(
        writable<ReturnType<typeof chatStore.chatWindow>>({
            startIndex: 0,
            totalMessages: 4,
            hasOlder: false,
            hasNewer: true,
            omittedMeta: [],
            memoCount: 0,
            oocCount: 0,
        }),
    );
    const residency = vi.spyOn(chatStore, "chatWindow").mockImplementation(() => window.current);
    const full = deferred<Awaited<ReturnType<typeof chatStore.ensureFullChatLoaded>>>();
    const load = vi.spyOn(chatStore, "ensureFullChatLoaded").mockReturnValue(full.promise);
    releases.push(() => {
        residency.mockRestore();
        load.mockRestore();
    });
    const memory = serveMemory();
    memory.thread.state = "open";
    serveResponseAt("/api/memory/structured/c/k/edits", () =>
        Response.json({
            revision: "changed",
            kind: "threads",
            data: { ...memory.thread, state: "done", reminder: { from: "a1" } },
        }),
    );
    await open();
    await chooseTab("threads");
    click("[data-memory-thread] button[aria-expanded]");
    await settle();
    const state = () => target.querySelector<HTMLSelectElement>('[data-memory-thread-state="t"]')!;
    const done = () => query('[data-memory-thread-action="done"]')!.closest("button")!;
    press("[data-memory-thread-add]");
    typePageField("[data-memory-thread-add-title] input", "Find the key");
    const save = () => query("[data-memory-thread-add-save]")!.closest("button")!;
    expect(state().disabled).toBe(true);
    expect(done().disabled).toBe(true);
    expect(save().disabled).toBe(true);
    done().click();
    save().click();
    await settle();
    expect(sentEdits()).toEqual([]);
    expect(load).toHaveBeenCalledExactlyOnceWith(ref);

    // The loader installs the missing rows before it releases the window state.
    chatStore.replaceChat(ref, {
        ...chatStore.findChat(ref)!,
        message: [message("u0", "user"), message("a0", "char"), message("u1", "user"), message("a1", "char")],
    });
    window.current = undefined;
    full.resolve(chatStore.findChat(ref));
    await settle();
    expect(state().disabled).toBe(false);
    expect(done().disabled).toBe(false);
    expect(save().disabled).toBe(false);
    done().click();
    await settle();
    expect(sentEdits()).toEqual([
        { revision: memory.revision, edit: { kind: "thread", threadId: "t", state: "done", reminder: { from: "a1" } } },
    ]);
});

it("adds a thread at the contents revision, anchored at the newest eligible message, and opens it", async () => {
    const memory = serveMemory();
    memory.thread.state = "open";
    const threads = [{ id: "t", title: "A promise", state: "open", bytes: 100 }];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") {
            const contents = await (await fetch(url, init, options)).json();
            return Response.json({
                ...contents,
                pages: [...contents.pages, { id: "mira", title: "Mira", type: "character", bytes: 100 }],
                threads,
            });
        }
        if (url.endsWith("/edits")) {
            const { edit } = JSON.parse(init!.body as string);
            const data = {
                id: "made",
                title: edit.title.trim(),
                who: edit.who,
                state: "open",
                reminder: edit.reminder,
            };
            threads.push({ id: data.id, title: data.title, state: "open", bytes: 100 });
            memory.revision = "after-add";
            return Response.json({ revision: memory.revision, kind: "threads", data });
        }
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("threads");
    expect(threadTabLabel()).toBe("Threads (1)");
    press("[data-memory-thread-add]");
    expect(query("[data-memory-thread-add]")).toBeNull();
    expect(query("[data-memory-thread-add-save]")?.closest("button")?.disabled).toBe(true);
    // Only character pages are offered as the people involved.
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-thread-add-who]")].map(
            (button) => button.dataset.memoryThreadAddWho,
        ),
    ).toEqual(["mira"]);
    typePageField("[data-memory-thread-add-title] input", "Who hid the key?");
    press('[data-memory-thread-add-who="mira"]');
    expect(query('[data-memory-thread-add-who="mira"]')?.getAttribute("aria-pressed")).toBe("true");
    press("[data-memory-thread-add-save]");
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: "read-revision",
            edit: { kind: "threadAdd", title: "Who hid the key?", who: ["mira"], reminder: { from: "a1" } },
        },
    ]);
    expect(query("[data-memory-thread-add-form]")).toBeNull();
    expect(threadRows()).toEqual(["open", "open"]);
    expect(threadTabLabel()).toBe("Threads (2)");
    expect(
        [...target.querySelectorAll("[data-memory-thread] button[aria-expanded]")].map((button) =>
            button.getAttribute("aria-expanded"),
        ),
    ).toEqual(["true", "false"]);
    expect(alertError).not.toHaveBeenCalled();
});

it("holds thread edits until the list has the added thread, so an edit cannot publish the list from before it", async () => {
    const memory = serveMemory();
    memory.thread.state = "open";
    const threads = [{ id: "t", title: "A promise", state: "open", bytes: 100 }];
    const reread = deferred<void>();
    let added = false;
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") {
            if (added) await reread.promise;
            const contents = await (await fetch(url, init, options)).json();
            return Response.json({ ...contents, threads });
        }
        if (url.endsWith("/edits")) {
            const { edit } = JSON.parse(init!.body as string);
            added = true;
            threads.push({ id: "made", title: edit.title, state: "open", bytes: 100 });
            memory.revision = "after-add";
            return Response.json({
                revision: memory.revision,
                kind: "threads",
                data: { id: "made", title: edit.title, who: [], state: "open" },
            });
        }
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("threads");
    press("[data-memory-thread-add]");
    typePageField("[data-memory-thread-add-title] input", "Who hid the key?");
    press("[data-memory-thread-add-save]");
    await settle();
    expect(threadRows()).toEqual(["open"]);
    expect(query('[data-memory-thread-action="done"]')?.closest("button")?.disabled).toBe(true);
    reread.resolve();
    await settle();
    expect(threadRows()).toEqual(["open", "open"]);
    expect(threadTabLabel()).toBe("Threads (2)");
    expect(query('[data-memory-thread-action="done"]')?.closest("button")?.disabled).toBe(false);
});

async function openDirtyThread() {
    serveMemory();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        const response = await fetch(url, init, options);
        if (url !== "/api/memory/structured/c/k") return response;
        const contents = await response.json();
        return Response.json({
            ...contents,
            pages: [...contents.pages, { id: "mira", title: "Mira", type: "character", bytes: 100 }],
        });
    });
    await open();
    await chooseTab("threads");
    press("[data-memory-thread-add]");
    typePageField("[data-memory-thread-add-title] input", "Who kept the key?");
    press('[data-memory-thread-add-who="mira"]');
    await settle();
}

async function reopenNewThread() {
    await chooseTab("threads");
    press("[data-memory-thread-add]");
    await settle();
}

function expectNewThreadFields(title: string, miraSelected: boolean) {
    expect(target.querySelector<HTMLInputElement>("[data-memory-thread-add-title] input")?.value).toBe(title);
    expect(query('[data-memory-thread-add-who="mira"]')?.getAttribute("aria-pressed")).toBe(String(miraSelected));
}

it.each(["stay", "keep", "discard"] as const)(
    "%s decides a tab switch with an unsaved thread title and selected people",
    async (choice) => {
        await openDirtyThread();
        vi.mocked(alertSelect).mockResolvedValueOnce({ stay: "0", keep: "1", discard: "2" }[choice]);
        const pages = [
            ...target.querySelectorAll<HTMLButtonElement>(
                `[role="group"][aria-label="${language.structuredMemory.panel.sections}"] button`,
            ),
        ].find((button) => button.textContent?.trim() === language.structuredMemory.panel.pages)!;
        pages.click();
        await settle();
        expect(query(`[data-memory-panel="${choice === "stay" ? "threads" : "pages"}"]`)).not.toBeNull();
        expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
        if (choice === "keep")
            expect(editorDrafts.records[0]).toMatchObject({
                state: "preserved",
                value: { title: "Who kept the key?", who: ["mira"] },
            });
        if (choice !== "stay") await reopenNewThread();
        if (choice === "discard") expectNewThreadFields("", false);
        else expectNewThreadFields("Who kept the key?", true);
        expect(sentEdits()).toEqual([]);
    },
);

it("restores a new thread's title and selected people after reopening the panel", async () => {
    await openDirtyThread();
    await unmountPanel();
    expect(editorDrafts.records).toMatchObject([
        { state: "preserved", value: { title: "Who kept the key?", who: ["mira"] } },
    ]);
    expect(editorDrafts.records).toHaveLength(1);
    await open();
    await reopenNewThread();
    expectNewThreadFields("Who kept the key?", true);
    expect(sentEdits()).toEqual([]);
});
