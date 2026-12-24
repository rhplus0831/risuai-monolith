// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { fromStore, get, writable } from "svelte/store";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { language } from "src/lang";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { findChat, setMessageText, setChatMeta, patchMessage } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { hypaV3ModalOpen } from "src/ts/stores.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { alertConfirm, alertSelect, alertError, alertToast } from "src/ts/alert";
import { pendingMessageJump } from "src/ts/messageSearch.svelte";
import {
    requestMemoryPanelTarget,
    memoryMessageHash,
    memoryGreetingHash,
} from "src/ts/process/structuredMemory.svelte";
import {
    MEMORY_FIND_HITS_MAX,
    MEMORY_FIND_QUERY_CHARS,
    memoryChapterMark,
    type MemoryChapter,
    type MemoryEvent,
    type MemoryThread,
} from "../../../../shared/structuredMemory.ts";
import {
    chapterCostRoute,
    chaptersRoute,
    chooseTab,
    chooseTimelineView,
    click,
    coverageRoute,
    deferred,
    facts,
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
    serveAnchoredEvent,
    serveMemory,
    serveResponseAt,
    settle,
    setupStructuredMemoryPanel,
    storyAnswer,
    storyRoute,
    timelineCoverageRoute,
    target,
    timelineViewButton,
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

/** Serve the same events through the coverage, story and record routes, each with its own fields. */
function serveTimelineEvents(events: (Partial<MemoryEvent> & { id: string; sourceIndex?: number })[]) {
    const { revision } = serveMemory(
        events.map(({ id, title = id, status = "active" }) => ({ id, title, status, bytes: 100 })),
    );
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith(`${coverageRoute}?direction=desc`)) {
            const cursor = new URL(url, "http://test.invalid").searchParams.get("cursor");
            const end = cursor === null ? events.length : Number(cursor);
            const start = Math.max(0, end - 200);
            return Response.json({
                revision,
                runs: [],
                next: start || null,
                events: events
                    .slice(start, end)
                    .reverse()
                    .map(({ id, title = id, status = "active", sources = [], sourceIndex, rerecord }) => ({
                        id,
                        title,
                        status,
                        sources,
                        rerecord,
                        messageIds: sources.map(({ messageId }) => messageId),
                        sourceIndex: sourceIndex ?? sources[0]?.index ?? null,
                    })),
            });
        }
        if (url.startsWith(storyRoute + "?ids=")) {
            const ids = new URL(url, "http://test.invalid").searchParams.get("ids")!.split(",");
            return storyAnswer(
                revision,
                events.filter(({ id }) => ids.includes(id)),
            );
        }
        if (url.includes("/records/events/")) {
            const event = events.find(({ id }) => url.endsWith(`/records/events/${id}`));
            if (event) return Response.json({ revision, data: event });
        }
        return fetch(url, init, options);
    });
    return revision;
}

const timelineRow = (id: string) => `li[data-memory-event="${id}"][data-memory-event-status]`;
const eventToggle = (id: string) => `${timelineRow(id)} > button[aria-expanded]`;
function spyOnRowScroll() {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    releases.push(() => scroll.mockRestore());
    return scroll;
}

/** Members as they were when the server stored the synopsis. */
function chapter(id: string, ...members: (Pick<MemoryEvent, "id"> & Partial<MemoryEvent>)[]): MemoryChapter {
    return {
        id,
        title: `Chapter ${id}`,
        synopsis: `Synopsis of ${id}`,
        events: members.map(({ id, title, summary, storyTime }) => ({
            id,
            mark: memoryChapterMark(title ?? id, summary, storyTime?.date),
        })),
    };
}

function expectChapterCommand(fields: { remake: string } | { limit: number }) {
    expect(io.runServerJob).toHaveBeenCalledExactlyOnceWith(
        ref,
        expect.objectContaining({
            kind: "command",
            command: { type: "memoryChapters", ...fields },
            label: "memoryChapters",
        }),
    );
}

const chapterBox = (id: string) => `[data-memory-chapter="${id}"]`;
const makeSynopses = "[data-memory-chapters-make]";

function serveTextSearch(answer: (query: string) => Response) {
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith("/api/memory/structured/c/k/find?q="))
            return answer(new URL(url, "http://memory.test").searchParams.get("q")!);
        return fetch(url, init, options);
    });
}

const timelineInput = "[data-memory-timeline-search] input";
async function searchTimeline(value: string) {
    typePageField(timelineInput, value);
    click("[data-memory-timeline-search] [data-memory-search-text]");
    await settle();
}

it("sends an opened event's edited title and summary at the revision it was read at and displays the new text", async () => {
    const state = serveAnchoredEvent();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        state.event = {
            ...state.event,
            title: "Gate stayed closed",
            summary: "Mira could not enter.",
            userCorrected: true,
        };
        state.revision = "corrected-revision";
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    press("[data-memory-event-edit]");
    const title = target.querySelector<HTMLInputElement>("[data-memory-event-editor] input")!;
    const summary = target.querySelector<HTMLTextAreaElement>("[data-memory-event-editor] textarea")!;
    expect(title.value).toBe("Gate opened");
    expect(summary.value).toBe("The gate opened");
    title.value = "Gate stayed closed";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    summary.value = "Mira could not enter.";
    summary.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    press("[data-memory-event-save]");
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: "seen-revision",
            edit: { kind: "eventText", eventId: "e", title: "Gate stayed closed", summary: "Mira could not enter." },
        },
    ]);
    expect(query('[data-memory-event="e"] > button')?.textContent).toContain("Gate stayed closed");
    expect(query('[data-memory-event="e"]')?.textContent).toContain("Mira could not enter.");
    expect(query("[data-memory-event-editor]")).toBeNull();
    expect(query("[data-memory-event-corrected]")).not.toBeNull();
});

it("releases an event's correction badge only after confirmation and keeps its text", async () => {
    const state = serveAnchoredEvent();
    state.event.userCorrected = true;
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        const { userCorrected, ...released } = state.event;
        state.event = released;
        state.revision = "released-revision";
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    const badge = "[data-memory-event-corrected]";
    expect(query(badge)?.textContent?.trim()).toBe(language.structuredMemory.timeline.userCorrected);
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press(badge);
    await settle();
    expect(sentEdits()).toEqual([]);
    expect(query(badge)).not.toBeNull();
    const confirmation = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
    press(badge);
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.timeline.releaseConfirm("Gate opened"));
    expect(sentEdits()).toEqual([]);
    confirmation.resolve(true);
    await settle();
    expect(sentEdits()).toEqual([{ revision: "seen-revision", edit: { kind: "eventRelease", eventId: "e" } }]);
    expect(query(badge)).toBeNull();
    expect(query('[data-memory-event="e"] > button')?.textContent).toContain("Gate opened");
    expect(query('[data-memory-event="e"]')?.textContent).toContain("The gate opened");
});

it("shows a retracted event's details without an Edit control", async () => {
    const state = serveAnchoredEvent();
    state.event.status = "retracted";
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    expect(query('[data-memory-event="e"]')?.textContent).toContain("The gate opened");
    expect(query("[data-memory-event-edit]")).toBeNull();
});

it("shows a recorded date without story text when a Timeline title is opened", async () => {
    const state = serveAnchoredEvent();
    state.event.storyTime = { text: "", date: { year: 2025, month: 4, day: 3 } };
    await open();
    await chooseTab("timeline");
    click('[data-memory-event="e"] > button');
    await settle();
    const row = query('[data-memory-event="e"]')!;
    expect([...row.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.trim())).toContain(
        `${language.structuredMemory.log.storyTime}: 2025-04-03`,
    );
});

it("reads story once per refresh in Read, grouping unretracted summaries by recorded date and keeping retracted events in Manage and titles on failure", async () => {
    serveMemory();
    const messages = findChat(ref)!.message;
    // A backfilled early event comes after the later event in storage and in both route answers.
    const events = [
        { id: "later", title: "Gate opens", status: "active", index: 2 },
        { id: "retracted", title: "Withdrawn rumor", status: "retracted", index: 1 },
        { id: "earlier", title: "Mira arrives", status: "active", index: 0 },
        { id: "missing", title: "An untold ending", status: "active", index: 3 },
    ];
    const earlySummary = "The <em>gate</em> waited.\n**Mira arrived.**";
    let storyFails = false;
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage"))
            return Response.json({
                revision: "r1",
                events: events.map(({ index, ...event }) => ({
                    ...event,
                    messageIds: [messages[index].chatId],
                    sourceIndex: index,
                    sources: [{ messageId: messages[index].chatId, index, hash: memoryMessageHash(messages[index]) }],
                })),
                runs: [],
                next: null,
            });
        if (url.includes("/story")) {
            if (storyFails) throw new Error("story offline");
            return Response.json({
                revision: "r1",
                events: [
                    {
                        id: "later",
                        summary: "The gate opened.",
                        storyTime: { text: "", date: { month: 10, day: 15 } },
                        participants: [],
                    },
                    { id: "retracted", summary: "A discarded rumor.", storyTime: { text: "Night" }, participants: [] },
                    {
                        id: "earlier",
                        summary: earlySummary,
                        storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                        participants: ["mira"],
                    },
                ],
                next: null,
            });
        }
        if (url.endsWith("/records/events/earlier"))
            return Response.json({
                revision: "r1",
                data: {
                    id: "earlier",
                    summary: "Details of Mira's arrival.",
                    storyTime: { text: "Dawn", ordinal: 3, date: { year: 2025, month: 4, day: 3 } },
                },
            });
        return fetch(url, init, options);
    });
    const rowIds = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-event]")].map((row) => row.dataset.memoryEvent);
    const summaries = () =>
        [...target.querySelectorAll("[data-memory-event-summary]")].map((summary) => summary.textContent?.trim());
    const groupHeads = () => [...target.querySelectorAll<HTMLButtonElement>("[data-memory-group] > button")];

    await open();
    await chooseTab("timeline");
    expect(timelineViewButton("read")?.getAttribute("aria-pressed")).toBe("true");
    expect(reads("story")).toHaveLength(1);
    expect(query("[data-memory-panel-failure]")).toBeNull();
    // Message order runs 2025-04-03 (earlier), then 10-15 (later, with the undated event after it).
    // The newest group comes first and alone opens; events keep message order inside it.
    expect(groupHeads().map((head) => head.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    expect(groupHeads()[0].textContent).toContain("10-15");
    expect(groupHeads()[1].textContent).toContain("2025-04-03");
    expect(rowIds()).toEqual(["later", "missing"]);
    expect(summaries()).toEqual(["The gate opened."]);
    expect(query('[data-memory-event="missing"]')?.textContent).toContain("An untold ending");
    expect(query('[data-memory-event="missing"] [data-memory-event-summary]')).toBeNull();
    groupHeads()[1].click();
    await settle();
    expect(rowIds()).toEqual(["later", "missing", "earlier"]);
    expect(rowIds()).not.toContain("retracted");
    expect(summaries()).toEqual(["The gate opened.", earlySummary]);
    expect(query('[data-memory-event="earlier"]')?.textContent).toContain("Mira arrives");
    expect(query('[data-memory-event="earlier"] [data-memory-event-summary]')?.childElementCount).toBe(0);

    click('[data-memory-event="earlier"] > button');
    await settle();
    expect(query('[data-memory-event="earlier"] > button')?.getAttribute("aria-expanded")).toBe("true");
    expect(
        [...query('[data-memory-event="earlier"]')!.querySelectorAll("p")].map((paragraph) =>
            paragraph.textContent?.trim(),
        ),
    ).toContain(`${language.structuredMemory.log.storyTime}: 2025-04-03 · Dawn (3)`);
    // Manage keeps the open event and shows the record's own summary.
    await chooseTimelineView("manage");
    expect(query('[data-memory-event="earlier"] > button')?.getAttribute("aria-expanded")).toBe("true");
    expect(query('[data-memory-event="earlier"]')?.textContent).toContain("Details of Mira's arrival.");
    click('[data-memory-event="earlier"] > button');
    expect(summaries()).toEqual([]);
    expect(rowIds()).toEqual(["missing", "later", "retracted", "earlier"]);
    await chooseTimelineView("read");
    expect(reads("story")).toHaveLength(1);
    expect(summaries()).toEqual(["The gate opened.", earlySummary]);

    storyFails = true;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(reads("story")).toHaveLength(2);
    expect(query("[data-memory-panel-failure]")?.textContent).toContain("story offline");
    // Without dates every title falls into one date-less group, in message order.
    expect(groupHeads()).toHaveLength(1);
    expect(groupHeads()[0].getAttribute("aria-expanded")).toBe("true");
    expect(groupHeads()[0].textContent).not.toMatch(/\d{2}-\d{2}/);
    expect(rowIds()).toEqual(["earlier", "later", "missing"]);
    for (const title of ["Mira arrives", "Gate opens", "An untold ending"]) expect(target.textContent).toContain(title);
    expect(summaries()).toEqual([]);
});

it("interleaves loose runs with chapters at their first surviving member and opens only the newest", async () => {
    const ids = ["withdrawn", "before", "boat", "between", "arrival", "landing"];
    const messages = ids.map((id) => message(id, "char"));
    install(messages);
    const events = ids.map((id, index) => ({
        id,
        status: id === "withdrawn" ? ("retracted" as const) : ("active" as const),
        sources: [{ index, messageId: id, hash: memoryMessageHash(messages[index]) }],
        storyTime: { text: "", date: { month: 4, day: id === "landing" ? 4 : 3 } },
    }));
    const revision = serveTimelineEvents(events);
    const voyage = {
        ...chapter("voyage", events[2]),
        title: "The <b>voyage</b>",
        synopsis: "A <em>quiet</em> crossing.",
    };
    const arrival = chapter("shore", events[0], events[4], events[5]);
    serveResponseAt(chaptersRoute, () =>
        Response.json({
            revision,
            chapters: [voyage, arrival, chapter("lost", { id: "missing" })],
        }),
    );
    await open();
    await chooseTab("timeline");

    const elements = [...target.querySelectorAll<HTMLElement>("[data-memory-group], [data-memory-chapter]")];
    expect(elements.map((el) => el.dataset.memoryChapter ?? "group")).toEqual(["shore", "group", "voyage", "group"]);
    const heads = elements.map((el) => el.querySelector<HTMLButtonElement>("button[aria-expanded]")!);
    expect(heads.map((head) => head.getAttribute("aria-expanded"))).toEqual(["true", "false", "false", "false"]);
    const rowIds = (el: HTMLElement) =>
        [...el.querySelectorAll<HTMLElement>("[data-memory-event]")].map((row) => row.dataset.memoryEvent);
    const synopses = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-memory-chapter-synopsis]")];
    const eventsToggle = (el: HTMLElement) => el.querySelector<HTMLButtonElement>("[data-memory-chapter-events]");
    const { timeline } = language.structuredMemory;
    for (const label of [arrival.title, "04-03", "04-04", timeline.eventCount(2), timeline.turnsAgoRange(1, 2)])
        expect(heads[0].textContent).toContain(label);
    // An open chapter reads as its synopsis, below the heading; its events wait behind their own toggle.
    expect(synopses(elements[0]).map((el) => el.textContent?.trim())).toEqual([arrival.synopsis]);
    expect(heads[0].contains(synopses(elements[0])[0])).toBe(false);
    expect(rowIds(elements[0])).toEqual([]);
    expect(eventsToggle(elements[0])?.getAttribute("aria-expanded")).toBe("false");
    expect(eventsToggle(elements[0])?.textContent?.trim()).toBe(timeline.eventCount(2));
    expect(elements[0].querySelector("[data-memory-chapter-remove]")?.getAttribute("aria-label")).toBe(
        timeline.chapters.remove,
    );
    // A closed chapter keeps only a preview of the synopsis, inside the heading that opens it.
    expect(heads[2].textContent).toContain(voyage.title);
    expect(synopses(elements[2]).map((el) => el.textContent?.trim())).toEqual([voyage.synopsis]);
    expect(heads[2].contains(synopses(elements[2])[0])).toBe(true);
    for (const control of ["remake", "remove", "events"])
        expect(elements[2].querySelector(`[data-memory-chapter-${control}]`), control).toBeNull();
    for (const index of [1, 2, 3]) heads[index].click();
    await settle();
    expect(elements.map(rowIds)).toEqual([[], ["between"], [], ["before"]]);
    expect(heads[2].contains(synopses(elements[2])[0])).toBe(false);
    for (const index of [0, 2]) eventsToggle(elements[index])!.click();
    await settle();
    expect(elements.map(rowIds)).toEqual([["arrival", "landing"], ["between"], ["boat"], ["before"]]);
    expect(eventsToggle(elements[0])?.getAttribute("aria-expanded")).toBe("true");
    // Closing the chapter folds its events with it; reopening shows them as they were left.
    heads[0].click();
    await settle();
    expect(rowIds(elements[0])).toEqual([]);
    heads[0].click();
    await settle();
    expect(rowIds(elements[0])).toEqual(["arrival", "landing"]);

    await chooseTimelineView("manage");
    expect(query("[data-memory-chapter]")).toBeNull();
    expect(query(makeSynopses)).toBeNull();
    expect(query(timelineRow("withdrawn"))).not.toBeNull();
});

it("withholds the out-of-date label until coverage, story and chapters agree on a revision", async () => {
    const state = serveAnchoredEvent();
    const stored = chapter("gate", { ...state.event, title: "Before the edit" });
    let chapterRevision = state.revision;
    let storyRevision = state.revision;
    serveResponseAt(chaptersRoute, () => Response.json({ revision: chapterRevision, chapters: [stored] }));
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.startsWith(storyRoute + "?ids=")
            ? Promise.resolve(storyAnswer(storyRevision, [state.event]))
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("timeline");
    expect(query("[data-memory-chapter-stale]")?.textContent?.trim()).toBe(
        language.structuredMemory.timeline.chapters.stale,
    );
    expect(query("[data-memory-chapter-remake]")?.textContent?.trim()).toBe(
        language.structuredMemory.timeline.chapters.remake,
    );
    for (const [coverage, story, chapters] of [
        ["r2", "r1", "r1"],
        ["r1", "r2", "r1"],
        ["r1", "r1", "r2"],
    ]) {
        state.revision = coverage;
        storyRevision = story;
        chapterRevision = chapters;
        click("[data-memory-panel-refresh]");
        await settle();
        expect(query(chapterBox(stored.id))?.textContent).toContain(stored.synopsis);
        expect(query("[data-memory-chapter-stale]"), [coverage, story, chapters].join("/")).toBeNull();
        expect(query("[data-memory-chapter-remake]")).toBeNull();
    }
});

it.each(["replaced", "removed", "kept"] as const)(
    "reports a %s remake and displays the reread chapters",
    async (remade) => {
        const current = { id: "boat", title: "The boat sailed" };
        const revision = serveTimelineEvents([current]);
        const old = chapter("moored", { ...current, title: "The boat docked" });
        const fresh = chapter("sailed", current);
        let stored = [old];
        const getChapters = vi.fn(() => Response.json({ revision, chapters: stored }));
        serveResponseAt(chaptersRoute, getChapters);
        const job = deferred<Awaited<ReturnType<typeof io.runServerJob>>>();
        io.runServerJob.mockReturnValueOnce(job.promise);
        await open();
        await chooseTab("timeline");
        expect(query(`${chapterBox(old.id)} [data-memory-chapter-stale]`)?.textContent?.trim()).toBe("Out of date");
        // Another tab can have removed the displayed chapter before the remake reaches the server.
        if (remade === "removed") stored = [];
        click(`${chapterBox(old.id)} [data-memory-chapter-remake]`);
        await settle();
        expectChapterCommand({ remake: old.id });
        if (remade === "replaced") stored = [fresh];
        job.resolve(previewAnswer({ kind: "memoryChapters", remade }));
        await settle();
        expect(alertToast).toHaveBeenCalledWith(language.structuredMemory.timeline.chapters[remade]);
        if (remade === "kept") expect(query(chapterBox(old.id))?.textContent).toContain(old.synopsis);
        else expect(query(chapterBox(old.id))).toBeNull();
        if (remade === "replaced") {
            expect(query(chapterBox(fresh.id))?.textContent).toContain(fresh.synopsis);
            expect(query("[data-memory-chapter-stale]")).toBeNull();
        }
        if (remade === "removed") expect(query(`[data-memory-group] ${timelineRow("boat")}`)).not.toBeNull();
        expect(getChapters).toHaveBeenCalledTimes(2);
    },
);

it("removes only after confirmation and ignores a pre-removal read that finishes after the reread", async () => {
    const event = { id: "boat" };
    const revision = serveTimelineEvents([event, { id: "pier" }]);
    const old = chapter("voyage", event);
    const remaining = chapter("harbor", { id: "pier" });
    const held = deferred<Response>();
    const getChapters = vi
        .fn<() => Response | Promise<Response>>()
        .mockImplementationOnce(() => Response.json({ revision, chapters: [old] }))
        .mockReturnValueOnce(held.promise)
        .mockImplementation(() => Response.json({ revision, chapters: [remaining] }));
    serveResponseAt(chaptersRoute, getChapters);
    serveResponseAt(`${chaptersRoute}/remove`, () => Response.json({ removed: 1 }));
    const confirmation = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);

    await open();
    await chooseTab("timeline");
    expect(query(chapterBox(old.id))?.textContent).toContain(old.title);
    click("[data-memory-panel-refresh]");
    await settle();
    expect(getChapters).toHaveBeenCalledTimes(2);
    // The loose event after it is the newest element, so the chapter starts closed, without its actions.
    expect(query(`${chapterBox(old.id)} [data-memory-chapter-remove]`)).toBeNull();
    click(`${chapterBox(old.id)} > button`);
    click(`${chapterBox(old.id)} [data-memory-chapter-remove]`);
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(old.title));
    expect(reads("chapters/remove")).toHaveLength(0);
    confirmation.resolve(true);
    await settle();
    const posts = reads("chapters/remove");
    expect(posts).toHaveLength(1);
    expect(posts[0][1]?.method).toBe("POST");
    expect(JSON.parse(posts[0][1]!.body as string)).toEqual({ ids: [old.id] });
    expect(getChapters).toHaveBeenCalledTimes(3);
    expect(query(chapterBox(old.id))).toBeNull();
    expect(query(chapterBox(remaining.id))?.textContent).toContain(remaining.synopsis);

    held.resolve(Response.json({ revision, chapters: [old] }));
    await settle();
    expect(query(chapterBox(old.id))).toBeNull();
    expect(query(chapterBox(remaining.id))?.textContent).toContain(remaining.synopsis);

    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    click(`${chapterBox(remaining.id)} [data-memory-chapter-remove]`);
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(expect.stringContaining(remaining.title));
    expect(reads("chapters/remove")).toHaveLength(1);
    expect(query(chapterBox(remaining.id))).not.toBeNull();
});

it("keeps a chapter with only retracted members in Manage until its synopsis is deleted", async () => {
    const state = serveAnchoredEvent();
    setMessageText(ref, "a0", "Edited reply");
    const retired = { id: "withdrawn", status: "retracted" as const, title: "Withdrawn rumor", messageIds: [] };
    const live = { id: "live", status: "active" as const, title: "The gate closed", messageIds: [] };
    const olderLive = { ...live, id: "on-older-page", title: "The party reached the gate" };
    const retained = { ...chapter("gate", state.event), synopsis: "The gate opened. The party crossed before dawn." };
    const mixed = chapter("mixed", retired, live);
    const older = chapter("older", retired, olderLive);
    let chapters = [retained, mixed, older];
    serveResponseAt(chaptersRoute, () => Response.json({ revision: state.revision, chapters }));
    serveResponseAt(timelineCoverageRoute, () =>
        Response.json({
            revision: state.revision,
            events: [{ ...state.event, messageIds: ["u0", "a0"], sourceIndex: 0 }, live, retired],
            runs: [],
            next: 1,
        }),
    );
    serveResponseAt("/api/memory/structured/c/k/edits", () => {
        state.event = { ...state.event, status: "retracted" };
        state.revision = "retracted-revision";
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    serveResponseAt(`${coverageRoute}?direction=desc&cursor=1&limit=200&revision=retracted-revision&eventsOnly=1`, () =>
        Response.json({ revision: state.revision, events: [olderLive], runs: [], next: null }),
    );
    serveResponseAt(`${chaptersRoute}/remove`, () => {
        chapters = [mixed, older];
        return Response.json({ removed: 1 });
    });

    await open();
    await chooseTab("timeline");
    expect(query(chapterBox(retained.id))).not.toBeNull();
    await chooseTimelineView("manage");
    expect(query(chapterBox(retained.id))).toBeNull();
    click(eventToggle(state.event.id));
    await settle();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press('[data-memory-repair="retract"]');
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "seen-revision", edit: { kind: "event", eventId: state.event.id, repair: "retract" } },
    ]);

    const card = chapterBox(retained.id);
    const deleteButton = () => target.querySelector<HTMLButtonElement>(`${card} [data-memory-chapter-remove]`);
    const retractedRow = `${timelineRow(state.event.id)}[data-memory-event-status="retracted"]`;
    expect(query(`${card} [data-memory-chapter-synopsis]`)?.textContent?.trim()).toBe(retained.synopsis);
    expect(query(`${card} [data-memory-chapter-title]`)?.textContent?.trim()).toBe(retained.title);
    expect(query(`${card} [data-memory-event]`)).toBeNull();
    expect(query(retractedRow)).not.toBeNull();
    expect(query(chapterBox(mixed.id))).toBeNull();
    expect(query(chapterBox(older.id))).toBeNull();
    expect(query(timelineRow(olderLive.id))).toBeNull();
    const loadMore = [...target.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.log.loadMore,
    );
    expect(loadMore).toBeDefined();
    loadMore!.click();
    await settle();
    expect(query(timelineRow(olderLive.id))).not.toBeNull();
    expect(query(chapterBox(older.id))).toBeNull();
    await chooseTimelineView("read");
    expect(query(card)).toBeNull();
    expect(query(retractedRow)).toBeNull();
    await chooseTimelineView("manage");

    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(deleteButton()?.disabled).toBe(true);
    deleteButton()?.click();
    await settle();
    expect(reads("chapters/remove")).toHaveLength(0);
    release();
    await settle();
    expect(deleteButton()?.disabled).toBe(false);
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    deleteButton()?.click();
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(expect.stringContaining(retained.title));
    expect(reads("chapters/remove").map(([, init]) => [init?.method, JSON.parse(init?.body as string)])).toEqual([
        ["POST", { ids: [retained.id] }],
    ]);
    expect(query(card)).toBeNull();
    expect(query(retractedRow)).not.toBeNull();
});

it("disables Make synopses while read-only or when chat memory is off", async () => {
    serveTimelineEvents([]);
    await open();
    await chooseTab("timeline");
    const button = () => target.querySelector<HTMLButtonElement>(makeSynopses)!;
    expect(button().textContent?.trim()).toBe("Make synopses");
    expect(button().disabled).toBe(false);
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(button().disabled).toBe(true);
    button().click();
    release();
    await settle();
    expect(button().disabled).toBe(false);
    setChatMeta(ref, { memoryEnabled: false });
    await settle();
    expect(button().disabled).toBe(true);
    button().click();
    await settle();
    expect(reads("chapters/cost")).toHaveLength(0);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("explains an empty or failed chapter cost without asking or sending a command", async () => {
    serveTimelineEvents([]);
    const confirm = vi.mocked(alertConfirm);
    await open();
    await chooseTab("timeline");
    click(makeSynopses);
    await settle();
    expect(alertToast).toHaveBeenCalledWith(language.structuredMemory.timeline.chapters.nothing);

    io.runServerJob.mockResolvedValue(previewAnswer({ kind: "memoryChapters", made: 1, failed: 0, left: 0 }));
    serveResponseAt(chapterCostRoute, () => Response.json({ error: "Chapter count offline" }, { status: 503 }));
    click(makeSynopses);
    await settle();
    expect(alertError).toHaveBeenCalledWith(expect.stringContaining("Chapter count offline"));
    expect(confirm).not.toHaveBeenCalled();
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("sends one due chapter request on a single press without confirmation", async () => {
    serveTimelineEvents([]);
    serveResponseAt(chapterCostRoute, () => Response.json({ units: 1 }));
    const confirm = vi.mocked(alertConfirm);
    io.runServerJob.mockResolvedValueOnce(previewAnswer({ kind: "memoryChapters", made: 1, failed: 0, left: 0 }));
    await open();
    await chooseTab("timeline");
    click(makeSynopses);
    await settle();
    const cost = reads("chapters/cost");
    expect(cost).toHaveLength(1);
    expect(cost[0][0]).toBe(chapterCostRoute);
    expect(cost[0][1]?.method ?? "GET").toBe("GET");
    expect(confirm).not.toHaveBeenCalled();
    expectChapterCommand({ limit: 1 });
    expect(alertToast).toHaveBeenCalledWith(language.structuredMemory.timeline.chapters.result(1, 0, 0));
});

it.each([
    [2, 2],
    [21, 20],
])("quotes and sends only the confirmed limit when %i chapter requests are due", async (units, limit) => {
    serveTimelineEvents([]);
    serveResponseAt(chapterCostRoute, () => Response.json({ units }));
    const confirm = vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    const text = language.structuredMemory.timeline.chapters;
    const result = { kind: "memoryChapters", made: limit - 2, failed: 2, left: units - limit };
    io.runServerJob.mockResolvedValueOnce(previewAnswer(result));
    await open();
    await chooseTab("timeline");
    click(makeSynopses);
    await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    const [question] = confirm.mock.calls[0];
    expect(question).toContain(text.confirm(limit));
    if (units > limit) expect(question).toContain(text.more);
    else expect(question).not.toContain(text.more);
    expect(io.runServerJob).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    click(makeSynopses);
    await settle();
    expect(confirm).toHaveBeenCalledTimes(2);
    expectChapterCommand({ limit });
    expect(alertToast).toHaveBeenCalledWith(text.result(result.made, result.failed, result.left));
});

it.each(["together", "after the story"])(
    "opens and scrolls to a focused chapter event when chapters arrive %s",
    async (arrival) => {
        const member = { id: "boat", sourceIndex: 0 };
        const revision = serveTimelineEvents([member, { id: "shore", sourceIndex: 1 }]);
        const response = Response.json({ revision, chapters: [chapter("voyage", member)] });
        const held = deferred<Response>();
        serveResponseAt(chaptersRoute, () => (arrival === "together" ? response : held.promise));
        const scroll = spyOnRowScroll();
        requestMemoryPanelTarget(ref, { tab: "timeline", id: "boat" });
        await open();
        if (arrival === "after the story") {
            // Scrolling to the loose row now would consume the focus before its chapter arrives.
            expect(scroll.mock.contexts.some((el) => el instanceof Element && el.matches(timelineRow("boat")))).toBe(
                false,
            );
            held.resolve(response);
            await settle();
        }
        expect(query(`${chapterBox("voyage")} > button`)?.getAttribute("aria-expanded")).toBe("true");
        expect(query(`${chapterBox("voyage")} ${eventToggle("boat")}`)?.getAttribute("aria-expanded")).toBe("true");
        expect(scroll.mock.contexts).toContain(query(timelineRow("boat")));
    },
);

it("reveals a retracted event in Manage while the chapters read is pending", async () => {
    const revision = serveTimelineEvents([{ id: "retired", status: "retracted" }]);
    const held = deferred<Response>();
    const getChapters = vi.fn(() => held.promise);
    serveResponseAt(chaptersRoute, getChapters);
    const scroll = spyOnRowScroll();
    requestMemoryPanelTarget(ref, { tab: "timeline", id: "retired" });
    await open();
    expect(getChapters).toHaveBeenCalledTimes(1);
    expect(timelineViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query(eventToggle("retired"))?.getAttribute("aria-expanded")).toBe("true");
    expect(scroll.mock.contexts).toContain(query(timelineRow("retired")));
    held.resolve(Response.json({ revision, chapters: [] }));
    await settle();
});

it("keeps dated groups and their events readable when a chapters read fails", async () => {
    const event = { id: "boat", storyTime: { text: "", date: { month: 4, day: 3 } } };
    const revision = serveTimelineEvents([event]);
    const stored = chapter("voyage", event);
    serveResponseAt(chaptersRoute, () => Response.json({ revision, chapters: [stored] }));
    await open();
    await chooseTab("timeline");
    expect(query(chapterBox(stored.id))).not.toBeNull();
    serveResponseAt(chaptersRoute, () => Response.json({ error: "Chapters offline" }, { status: 503 }));
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-chapters-failure]")?.textContent).toContain("Chapters offline");
    expect(query(chapterBox(stored.id))).toBeNull();
    expect(query("[data-memory-group] > button")?.textContent).toContain("04-03");
    expect(query(`[data-memory-group] ${timelineRow("boat")}`)?.textContent).toContain("boat");
});

it("replaces Timeline groups with submitted text hits, restores them on clear, and opens an event in its group", async () => {
    const revision = serveTimelineEvents([
        { id: "watch", title: "Morning watch", summary: "The watch saw the signal." },
    ]);
    const hits = [
        { kind: "event", id: "watch", title: "Morning watch", sourceIndex: 0, excerpt: "The beacon went dark." },
        { kind: "page", id: "p", title: "The gate", heading: "Signals", excerpt: "A <b>beacon</b> shines." },
        { kind: "thread", id: "t", title: "The missing beacon", state: "open" },
    ];
    serveTextSearch((q) => Response.json({ revision, hits: q === "beacon" ? hits : [], next: null }));
    await open();
    await chooseTab("timeline");

    typePageField(timelineInput, "  beacon  ");
    const input = target.querySelector<HTMLInputElement>(timelineInput)!;
    await settle();
    expect(reads("find?q=")).toHaveLength(0);
    input.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    input.form!.requestSubmit();
    await settle();
    expect(reads("find?q=")).toHaveLength(0);
    input.dispatchEvent(new Event("compositionend", { bubbles: true }));
    // Enter in a native text field submits the form.
    input.form!.requestSubmit();
    await settle();
    expect(query("[data-memory-group]")).toBeNull();
    const list = query("[data-memory-find-hits]");
    expect(list?.querySelectorAll("[data-memory-find-kind]")).toHaveLength(2);
    expect(list?.textContent).not.toContain("The missing beacon");
    const eventHit = query('[data-memory-find-kind="event"][data-memory-find-id="watch"]');
    expect(eventHit?.textContent).toContain("Morning watch");
    expect(eventHit?.textContent).toContain("The beacon went dark.");
    const pageHit = query('[data-memory-find-kind="page"][data-memory-find-id="p"]');
    for (const text of ["The gate", "Signals", "A <b>beacon</b> shines."]) expect(pageHit?.textContent).toContain(text);

    click("[data-memory-search-clear]");
    await settle();
    expect(target.querySelector<HTMLInputElement>(timelineInput)?.value).toBe("");
    expect(query("[data-memory-find-hits]")).toBeNull();
    expect(query(`[data-memory-group] ${eventToggle("watch")}`)?.getAttribute("aria-expanded")).toBe("false");
    // Hide the group so revealing a hit has to open both the group and its event.
    click("[data-memory-group] > button");
    expect(query(eventToggle("watch"))).toBeNull();
    await searchTimeline("beacon");
    click('[data-memory-find-id="watch"]');
    await settle();
    expect(target.querySelector<HTMLInputElement>(timelineInput)?.value).toBe("");
    expect(query("[data-memory-find-hits]")).toBeNull();
    expect(query(`[data-memory-group] ${eventToggle("watch")}`)?.getAttribute("aria-expanded")).toBe("true");
});

it("rereads coverage before reporting a missing Timeline hit and opens a retracted hit in Manage", async () => {
    const revision = serveTimelineEvents([{ id: "retired", status: "retracted", summary: "An earlier account." }]);
    const hits = ["missing", "retired"].map((id) => ({
        kind: "event",
        id,
        title: id,
        sourceIndex: 0,
        excerpt: "gate",
    }));
    serveTextSearch(() => Response.json({ revision, hits, next: null }));
    await open();
    await chooseTab("timeline");
    await searchTimeline("gate");

    const reread = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.includes("/coverage") ? reread.promise : fetch(url, init, options),
    );
    const before = reads().length;
    click('[data-memory-find-id="missing"]');
    await settle();
    expect(reads()).toHaveLength(before + 1);
    expect(query("[data-memory-event-gone]")).toBeNull();
    reread.resolve(
        Response.json({
            revision,
            runs: [],
            next: null,
            events: [{ id: "retired", title: "Earlier account", status: "retracted", messageIds: [] }],
        }),
    );
    await settle();
    expect(query("[data-memory-event-gone]")?.textContent?.trim()).toBe(language.structuredMemory.timeline.eventGone);
    expect(reads()).toHaveLength(before + 1);

    await searchTimeline("gate");
    click('[data-memory-find-id="retired"]');
    await settle();
    expect(timelineViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query(eventToggle("retired"))?.getAttribute("aria-expanded")).toBe("true");
    expect(query("[data-memory-event-gone]")).toBeNull();
});

it("searches Timeline with pages and no events, shows search notices, and opens the matched page", async () => {
    const revision = serveTimelineEvents([]);
    const { pages, panel } = language.structuredMemory;
    serveTextSearch((q) => {
        if (q === "offline") return Response.json({ error: "Find offline" }, { status: 503 });
        if (q !== "gate") return Response.json({ revision, hits: [], next: null });
        const hits = Array.from({ length: MEMORY_FIND_HITS_MAX }, (_, i) => ({
            kind: "page",
            id: "p",
            title: "The gate",
            heading: `Watch ${i + 1}`,
            excerpt: "Keeping watch at the gate.",
        }));
        return Response.json({ revision, hits, next: MEMORY_FIND_HITS_MAX });
    });
    await open();
    await chooseTab("timeline");
    expect(query("[data-memory-group]")).toBeNull();
    const input = target.querySelector<HTMLInputElement>(timelineInput);
    expect(input, "Timeline search with no events").toBeInstanceOf(HTMLInputElement);
    expect(input!.maxLength).toBe(MEMORY_FIND_QUERY_CHARS);

    await searchTimeline("absent");
    expect(query("[data-memory-find-hits]")?.textContent?.trim()).toBe(pages.searchNone);
    await searchTimeline("offline");
    expect(query("[data-memory-find-failure]")?.textContent?.trim()).toBe(panel.readFailed("Find offline"));

    await searchTimeline("gate");
    expect(query("[data-memory-find-more]")?.textContent?.trim()).toBe(pages.findMore(MEMORY_FIND_HITS_MAX));
    click('[data-memory-find-kind="page"][data-memory-find-id="p"]');
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The gate");
});

it("splits a story day using the chat's preset and regroups Read without server requests when its size changes", async () => {
    const { createHypaV3Preset } = await import("../../../../shared/hypaV3Presets.ts");
    settings.hypaV3Presets.items.push(
        createHypaV3Preset("Chat timeline", { structured: { eventsPerGroup: 4 } }, "chat-timeline"),
    );
    setChatMeta(ref, { memoryPresetId: "chat-timeline" });
    serveTimelineEvents(
        Array.from({ length: 10 }, (_, index) => ({
            id: `e${index}`,
            sourceIndex: index,
            storyTime: { text: "", date: { month: 4, day: 3 } },
        })),
    );
    const expectParts = (sizes: number[]) => {
        const heads = [...target.querySelectorAll("[data-memory-group] > button")];
        expect(heads).toHaveLength(sizes.length);
        for (const [index, count] of sizes.entries()) {
            expect(heads[index].textContent).toContain(`04-03 (${sizes.length - index})`);
            expect(heads[index].textContent).toContain(language.structuredMemory.timeline.eventCount(count));
        }
    };

    await open();
    await chooseTab("timeline");
    expect(timelineViewButton("read")?.getAttribute("aria-pressed")).toBe("true");
    // Ten events at a maximum of four make three parts, newest first.
    expectParts([3, 3, 4]);
    const requests = io.authFetch.mock.calls.length;

    settings.hypaV3Presets.items.find(({ id }) => id === "chat-timeline")!.settings.structured.eventsPerGroup = 6;
    await settle();
    expectParts([5, 5]);
    expect(io.authFetch).toHaveBeenCalledTimes(requests);
});

it("stars Read events at grades six and above", async () => {
    serveTimelineEvents([5, 6, 7].map((grade) => ({ id: `grade-${grade}`, grade })));
    await open();
    await chooseTab("timeline");
    for (const grade of [5, 6, 7]) {
        const row = query(timelineRow(`grade-${grade}`));
        expect(row?.textContent).toContain(`grade-${grade}`);
        const star = row!.querySelector("[data-memory-event-star]");
        expect(star !== null, `grade ${grade}`).toBe(grade >= 6);
        if (star) {
            const afterStar = document.createRange();
            afterStar.selectNodeContents(row!);
            afterStar.setStartAfter(star);
            expect(afterStar.toString()).toContain(`grade-${grade}`);
        }
    }
});

it("counts each event needing a check once and reveals the first in Manage with unplaced rows last", async () => {
    const sources = (index: number) => {
        const msg = findChat(ref)!.message[index];
        return [{ index, messageId: msg.chatId!, hash: memoryMessageHash(msg) }];
    };
    serveTimelineEvents([
        { id: "unplaced", status: "retracted", rerecord: true },
        { id: "marked", sources: sources(0), rerecord: true },
        { id: "stale", sources: sources(1) },
        { id: "both", sources: sources(2), rerecord: true },
        { id: "healthy", sources: sources(3) },
    ]);
    const scroll = spyOnRowScroll();
    await open();
    await chooseTab("timeline");
    const notice = "[data-memory-check-notice]";
    expect(query(notice)?.textContent).toContain(language.structuredMemory.timeline.checkNotice(3));
    setMessageText(ref, "a0", "A different reply");
    await settle();
    expect(query(notice)?.textContent).toContain(language.structuredMemory.timeline.checkNotice(4));
    setMessageText(ref, "u1", "A different question");
    await settle();
    expect(query(notice)?.textContent).toContain(language.structuredMemory.timeline.checkNotice(4));
    expect(query("[data-memory-event-badge]")).toBeNull();
    click(`${notice} button`);
    await settle();
    expect(timelineViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    const rows = target.querySelectorAll("li[data-memory-event][data-memory-event-status]");
    expect(rows[rows.length - 1].getAttribute("data-memory-event")).toBe("unplaced");
    expect(query(eventToggle("both"))?.getAttribute("aria-expanded")).toBe("false");
    expect(scroll.mock.contexts).toContain(query(timelineRow("both")));
});

it("offers the changed greeting jump alone in Read and its label and repairs in Manage", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected a solo character");
    owner.firstMessage = "Welcome back.";
    setChatMeta(ref, { fmIndex: -1 });
    const { event } = serveAnchoredEvent();
    event.greeting = { fmIndex: -1, hash: memoryGreetingHash("Welcome home.") };
    await open();
    await chooseTab("timeline");
    click(eventToggle("e"));
    await settle();

    const { greeting, timeline, rebuild } = language.structuredMemory;
    const citation = '[data-memory-greeting-source="e"]';
    const actions = () =>
        [...target.querySelectorAll(`${citation} button`)].map((button) => button.textContent?.trim());
    expect(query("[data-memory-check-notice]")).toBeNull();
    expect(query("[data-memory-greeting-changed]")).toBeNull();
    expect(actions()).toEqual([greeting.source]);

    await chooseTimelineView("manage");
    expect(query(`${citation} [data-memory-greeting-changed]`)?.textContent?.trim()).toBe(greeting.changed);
    expect(actions()).toEqual(
        expect.arrayContaining([greeting.source, timeline.repairs.rerecord, rebuild.rebuild, greeting.keep]),
    );

    await chooseTimelineView("read");
    click(`${citation} button`);
    await settle();
    expect(pendingMessageJump()).toMatchObject({ ref, messageId: { greeting: true } });
    expect(get(hypaV3ModalOpen)).toBe(false);
});

it("keeps the edited Read summary when a pre-edit story arrives after returning from Manage", async () => {
    const state = serveAnchoredEvent();
    const oldStory = deferred<Response>();
    const original = storyAnswer(state.revision, [state.event]);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith(storyRoute) && reads("story").length === 1) return oldStory.promise;
        if (url.endsWith("/edits")) {
            state.event.summary = JSON.parse(init!.body as string).edit.summary;
            state.revision = "edited";
            return Response.json({ revision: state.revision, kind: "events", data: state.event });
        }
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click(eventToggle("e"));
    await settle();
    press("[data-memory-event-edit]");
    typePageField("[data-memory-event-editor] textarea", "The gate stayed locked.");
    press("[data-memory-event-save]");
    await settle();
    expect(reads("story")).toHaveLength(1);
    await chooseTimelineView("read");

    const summary = () => query(`${timelineRow("e")} [data-memory-event-summary]`)?.textContent?.trim();
    expect(summary()).toBe("The gate stayed locked.");
    oldStory.resolve(original);
    await settle();
    expect(summary()).toBe("The gate stayed locked.");
});

it("scrolls a focus to its dated group beyond the first 30 and opens the same event beyond 200 rows in Manage", async () => {
    // Seven events a day put the oldest event in group 31 in Read and row 211 in Manage.
    const events = Array.from({ length: 211 }, (_, i) => ({
        id: `e${i}`,
        title: `Entry ${i}`,
        summary: `Summary ${i}`,
        sourceIndex: i,
        storyTime: { text: "", date: { month: 1, day: 1 + Math.floor(i / 7) } },
    }));
    const revision = serveTimelineEvents(events);
    await open();
    await chooseTab("timeline");
    expect(target.querySelectorAll("[data-memory-group]")).toHaveLength(30);
    await chooseTimelineView("manage");
    expect(target.querySelectorAll("li[data-memory-event]")).toHaveLength(200);
    expect(query(timelineRow("e0"))).toBeNull();
    expect(reads().map(([url]) => url)).toEqual([timelineCoverageRoute]);
    await unmountPanel();

    const story = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.startsWith(storyRoute + "?ids=e11%2C") ? story.promise : fetch(url, init, options),
    );
    const scroll = spyOnRowScroll();
    requestMemoryPanelTarget(ref, { tab: "timeline", id: "e0" });
    await open();
    // Count scrolls to the final dated row even if it reuses a node from the undated list.
    scroll.mockClear();
    story.resolve(storyAnswer(revision, events.slice(11)));
    await settle();

    expect(
        reads()
            .slice(1)
            .map(([url]) => url),
    ).toEqual([
        timelineCoverageRoute,
        `${coverageRoute}?direction=desc&cursor=11&limit=200&revision=${revision}&eventsOnly=1`,
    ]);
    expect(timelineViewButton("read")?.getAttribute("aria-pressed")).toBe("true");
    const row = query(timelineRow("e0"));
    expect(query(eventToggle("e0"))?.getAttribute("aria-expanded"), "focused Read event e0").toBe("true");
    const heading = row?.closest("[data-memory-group]")?.querySelector(":scope > button[aria-expanded]");
    expect(heading?.textContent).toContain("01-01");
    expect(heading?.getAttribute("aria-expanded")).toBe("true");
    expect(scroll.mock.contexts).toContain(row);

    scroll.mockClear();
    click(`${timelineRow("e0")} [data-memory-open-in-manage]`);
    await settle();
    expect(timelineViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query(eventToggle("e0"))?.getAttribute("aria-expanded"), "event e0 opened in Manage").toBe("true");
    expect(query(timelineRow("e0"))?.textContent).toContain("Summary 0");
    expect(scroll.mock.contexts).toContain(query(timelineRow("e0")));
});

it("opens a focused retracted event in Manage when the coverage reread finds it", async () => {
    const { event } = serveAnchoredEvent();
    event.status = "retracted";
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage") && reads().length === 1) return Response.json({ ...facts(), events: [] });
        return fetch(url, init, options);
    });
    const scroll = spyOnRowScroll();
    requestMemoryPanelTarget(ref, { tab: "timeline", id: "e" });
    await open();
    expect(timelineViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query(eventToggle("e"))?.getAttribute("aria-expanded")).toBe("true");
    expect(query(timelineRow("e"))?.textContent).toContain("The gate opened");
    expect(scroll.mock.contexts).toContain(query(timelineRow("e")));
});

it.each([
    {
        outcome: "confirms the event is gone",
        response: (revision: string) => Response.json({ ...facts(), revision }),
        gone: ["This event is no longer recorded."],
        failure: null,
    },
    {
        outcome: "reports the coverage error",
        response: () => Response.json({ error: "Coverage offline" }, { status: 500 }),
        gone: [],
        failure: language.structuredMemory.panel.readFailed("Coverage offline"),
    },
])("rereads coverage for a missing focus and $outcome", async ({ response, gone, failure }) => {
    const { revision } = serveMemory();
    const reread = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.includes("/coverage") && reads().length > 1 ? reread.promise : fetch(url, init, options),
    );
    requestMemoryPanelTarget(ref, { tab: "timeline", id: "missing" });
    await open();
    expect(reads()).toHaveLength(2);
    expect(query("[data-memory-event-gone]")).toBeNull();
    reread.resolve(response(revision));
    await settle();
    expect([...target.querySelectorAll("[data-memory-event-gone]")].map((line) => line.textContent?.trim())).toEqual(
        gone,
    );
    expect(query("[data-memory-panel-failure]")?.textContent?.trim() ?? null).toBe(failure);
    expect(reads()).toHaveLength(2);
});

it("shows an opened Timeline event's changes below its key lines, using page and thread titles with id fallbacks", async () => {
    const state = serveAnchoredEvent();
    state.event.keyLines = [{ speaker: "Mira", text: "I opened the gate and kept my promise." }];
    state.event.stateChanges = [
        { pageId: "gate-page", section: "state", before: "closed", after: "open", quote: "I opened the gate" },
        { pageId: "missing-page", section: "state", before: "locked", after: "unlocked", quote: "" },
    ];
    state.event.knowledge = [
        {
            pageId: "secret-page",
            fact: "The watch changes at dawn",
            stance: "believes",
            knowers: ["mira-page", "missing-knower"],
            quote: "The watch changes at dawn",
        },
    ];
    state.event.relationshipShifts = [
        { from: "mira-page", to: "captain-page", direction: "trust increases", note: "the promise was kept" },
    ];
    state.event.openThreads = {
        add: [],
        close: ["promise-thread", "missing-thread"],
        transitions: [{ threadId: "search-thread", to: "progress" }],
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage")) return Response.json({ ...facts("e", ["u0", "a0"]), revision: state.revision });
        if (url === "/api/memory/structured/c/k")
            return Response.json({
                revision: state.revision,
                pages: [
                    { id: "gate-page", title: "The gate", type: "location", bytes: 100 },
                    { id: "secret-page", title: "Watch schedule", type: "concept", bytes: 100 },
                    { id: "mira-page", title: "Mira", type: "character", bytes: 100 },
                    { id: "captain-page", title: "The captain", type: "character", bytes: 100 },
                ],
                threads: [
                    { id: "promise-thread", title: "A promise", state: "done", bytes: 100 },
                    { id: "search-thread", title: "Find the key", state: "progress", bytes: 100 },
                ],
                events: [{ id: "e", title: state.event.title, status: "active", bytes: 100 }],
                runs: [],
            });
        return fetch(url, init, options);
    });

    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();

    const row = query('[data-memory-event="e"]')!;
    expect(row.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(row.textContent).toContain("I opened the gate and kept my promise.");
    const changes = [
        `The gate / ${language.structuredMemory.pages.headings.state}: closed → open`,
        `missing-page / ${language.structuredMemory.pages.headings.state}: locked → unlocked`,
        "Watch schedule (believes): The watch changes at dawn",
        `${language.structuredMemory.log.knowers}: Mira, missing-knower`,
        "Mira → The captain: trust increases (the promise was kept)",
        `${language.structuredMemory.log.threadClosed}: A promise`,
        `${language.structuredMemory.log.threadClosed}: missing-thread`,
        `Find the key → ${language.structuredMemory.threads.states.progress}`,
    ];
    const paragraphs = [...row.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.trim());
    expect(paragraphs).toEqual(expect.arrayContaining(changes));
    for (const change of changes) {
        expect(row.textContent!.indexOf(change)).toBeGreaterThan(
            row.textContent!.indexOf("I opened the gate and kept my promise."),
        );
    }
    for (const id of ["gate-page", "secret-page", "mira-page", "captain-page", "promise-thread", "search-thread"]) {
        expect(row.textContent).not.toContain(id);
    }
});

it.each([
    { to: "paused", label: language.structuredMemory.threads.states.paused, description: "the on-hold label" },
    { to: "awaiting-reply", label: "awaiting-reply", description: "the stored code of an unknown state" },
])("shows $description in a Timeline thread transition", async ({ to, label }) => {
    const { event } = serveAnchoredEvent();
    event.openThreads.transitions = [{ threadId: "promise", to: to as MemoryThread["state"] }];

    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();

    const row = query('[data-memory-event="e"]')!;
    expect([...row.querySelectorAll("p")].map((paragraph) => paragraph.textContent?.trim())).toContain(
        `promise → ${label}`,
    );
});

it("moves edited held sources from covered to stale in Coverage and Timeline without rereading memory", async () => {
    serveAnchoredEvent();
    await open();
    await chooseTab("coverage");
    expect(query('[data-memory-coverage-count="covered"]')?.textContent).toContain("2");
    const requests = reads().length;
    setMessageText(ref, "a0", "Edited reply");
    await settle();
    expect(query('[data-memory-coverage-count="stale"]')?.textContent).toContain("2");
    expect(query('[data-memory-coverage-count="covered"]')?.textContent).toContain("0");
    click('[data-memory-coverage-group="stale"]');
    expect(query('[data-memory-coverage-row="stale"]')?.textContent).toContain(
        language.structuredMemory.coverage.reasons.changed,
    );
    expect(query("[data-memory-coverage-leaving]")?.textContent).toContain(
        language.structuredMemory.coverage.leaving(1, 0, language.structuredMemory.coverage.aboutTokens(0)),
    );
    expect(reads()).toHaveLength(requests);
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("stale");
    expect(query('[data-memory-event-badge="stale"]')?.textContent).toContain(
        language.structuredMemory.coverage.reasons.changed,
    );
    const timelineReads = io.authFetch.mock.calls.length;
    setMessageText(ref, "a0", "a0");
    await settle();
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("active");
    setMessageText(ref, "a0", "Another edit");
    await settle();
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("stale");
    expect(io.authFetch).toHaveBeenCalledTimes(timelineReads);
});

it("sends the seen keep state, explains a refusal, and confirms before retracting a stale event", async () => {
    const state = serveAnchoredEvent();
    setMessageText(ref, "a0", "Edited reply");
    const fetch = io.authFetch.getMockImplementation()!;
    let edits = 0;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        edits++;
        if (edits === 1) {
            state.revision = "fresh-revision";
            return Response.json({ reason: "changed", error: "Chat moved on" }, { status: 409 });
        }
        state.event = { ...state.event, status: "retracted" };
        state.revision = "retired-revision";
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    const held = findChat(ref)!.message;
    const expectedState = JSON.stringify([
        ["u0", memoryMessageHash(held[0]), 0],
        ["a0", memoryMessageHash(held[1]), 1],
    ]);
    press('[data-memory-repair="keep"]');
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "seen-revision", edit: { kind: "event", eventId: "e", repair: "keep", state: expectedState } },
    ]);
    expect(alertError).toHaveBeenCalledWith(language.structuredMemory.panel.readRefused.changed);
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("stale");
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press('[data-memory-repair="retract"]');
    await settle();
    expect(sentEdits()).toHaveLength(1);
    const confirmation = deferred<boolean>();
    vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
    press('[data-memory-repair="retract"]');
    await settle();
    expect(sentEdits()).toHaveLength(1);
    expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.timeline.repairs.retractConfirm);
    confirmation.resolve(true);
    await settle();
    expect(sentEdits()[1]).toEqual({
        revision: "fresh-revision",
        edit: { kind: "event", eventId: "e", repair: "retract" },
    });
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("retracted");
    // A retracted event has one control left: taking it out of the records.
    expect(target.querySelectorAll("[data-memory-repair]")).toHaveLength(1);
    expect(query('[data-memory-repair="remove"]')).not.toBeNull();
});

it("waits for the pinned full transcript and retries a failed load before offering an orphan sweep", async () => {
    install([message("u1", "user"), message("a1", "char")]);
    const window = fromStore(
        writable<ReturnType<typeof chatStore.chatWindow>>({
            startIndex: 2,
            totalMessages: 4,
            hasOlder: true,
            hasNewer: false,
            omittedMeta: [],
            memoCount: 0,
            oocCount: 0,
        }),
    );
    const residency = vi.spyOn(chatStore, "chatWindow").mockImplementation(() => window.current);
    const firstLoad = deferred<void>();
    const retryLoad = deferred<Awaited<ReturnType<typeof chatStore.ensureFullChatLoaded>>>();
    const load = vi
        .spyOn(chatStore, "ensureFullChatLoaded")
        .mockImplementationOnce(async () => {
            await firstLoad.promise;
            throw new Error("Transcript unavailable");
        })
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(retryLoad.promise);
    const releasePin = vi.fn();
    const pin = vi.spyOn(chatStore, "pinChat").mockReturnValue(releasePin);
    releases.push(() => {
        residency.mockRestore();
        load.mockRestore();
        pin.mockRestore();
    });
    const revision = serveTimelineEvents([
        { id: "outside-window", status: "retracted", sources: [{ messageId: "u0", index: 0, hash: "old" }] },
        { id: "orphan", status: "retracted", sources: [{ messageId: "gone", index: 4, hash: "old" }] },
    ]);
    serveResponseAt("/api/memory/structured/c/k/events/remove", () => Response.json({ revision: "swept", removed: 1 }));
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    expect(query("[data-memory-retracted-events]")?.textContent).toContain(
        language.structuredMemory.timeline.repairs.retractedCount(2),
    );
    expect(query("[data-memory-remove-orphans]")).toBeNull();
    expect(target.textContent).toContain(language.serverJob.chatLoading);
    expect(load).toHaveBeenCalledExactlyOnceWith(ref);
    expect(pin).toHaveBeenCalledWith(ref);
    expect(releasePin).not.toHaveBeenCalled();

    firstLoad.resolve();
    await settle();
    expect(target.textContent).toContain(language.chatLoadFailed.replace("{0}", "Transcript unavailable"));
    expect(query("[data-memory-remove-orphans]")).toBeNull();
    const retry = () =>
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === language.chatLoadRetry)!;
    retry().click();
    await settle();
    expect(target.textContent).toContain(language.chatLoadFailed.replace("{0}", language.chatLoadPendingWrites));
    expect(query("[data-memory-remove-orphans]")).toBeNull();
    retry().click();
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenLastCalledWith(ref);
    expect(query("[data-memory-remove-orphans]")).toBeNull();

    // The loader installs the missing rows before it releases the window state.
    chatStore.replaceChat(ref, {
        ...chatStore.findChat(ref)!,
        message: [message("u0", "user"), message("a0", "char"), message("u1", "user"), message("a1", "char")],
    });
    window.current = undefined;
    retryLoad.resolve(chatStore.findChat(ref));
    await settle();
    expect(target.textContent).not.toContain(language.serverJob.chatLoading);
    expect(query("[data-memory-remove-orphans]")?.textContent?.trim()).toBe(
        language.structuredMemory.timeline.repairs.removeOrphans(1),
    );
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-remove-orphans]");
    await settle();
    expect(reads("events/remove").map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
        { revision, ids: ["orphan"], orphans: true },
    ]);
    await unmountPanel();
    // Every pin the gate took is released with the panel.
    expect(releasePin).toHaveBeenCalledTimes(pin.mock.calls.length);
});

it("deletes retracted events after asking, sweeps the ones whose messages are gone, and warns when the source remains", async () => {
    const state = serveAnchoredEvent();
    const repairs = language.structuredMemory.timeline.repairs;
    let events = [
        { ...state.event, status: "retracted" as const, messageIds: ["u0", "a0"], sourceIndex: 0 },
        {
            ...state.event,
            id: "o",
            title: "Left behind",
            status: "retracted" as const,
            sources: [{ messageId: "gone", index: 7, hash: "v3:gone" }],
            messageIds: ["gone"],
            sourceIndex: 7,
        },
    ];
    const sent: { revision: string; ids: string[] }[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage")) {
            return Response.json({ revision: state.revision, events, runs: [], next: null });
        }
        if (url.endsWith("/events/remove")) {
            const body = JSON.parse(String(init?.body)) as { revision: string; ids: string[] };
            sent.push(body);
            const before = events.length;
            events = events.filter(({ id }) => !body.ids.includes(id));
            state.revision = `after-${sent.length}`;
            return Response.json({ revision: state.revision, removed: before - events.length });
        }
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    expect(query("[data-memory-retracted-events]")?.textContent).toContain(repairs.retractedCount(2));
    expect(query("[data-memory-remove-orphans]")?.textContent?.trim()).toBe(repairs.removeOrphans(1));

    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press("[data-memory-remove-orphans]");
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(repairs.removeOrphansConfirm(1));
    expect(sent).toEqual([]);
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-remove-orphans]");
    await settle();
    // Only the event nothing in the chat stands behind goes with the sweep.
    expect(sent).toEqual([{ revision: "seen-revision", ids: ["o"], orphans: true }]);
    expect(alertToast).toHaveBeenLastCalledWith(repairs.removed(1));
    expect(query('[data-memory-event="o"]')).toBeNull();
    expect(query("[data-memory-remove-orphans]")).toBeNull();
    expect(query("[data-memory-retracted-events]")?.textContent).toContain(repairs.retractedCount(1));

    click('[data-memory-event="e"] > button');
    await settle();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press('[data-memory-repair="remove"]');
    await settle();
    // Its messages are still held, so the question says they can be recorded again.
    expect(alertConfirm).toHaveBeenLastCalledWith(repairs.removeConfirmSources);
    expect(sent[1]).toEqual({ revision: "after-1", ids: ["e"] });
    expect(query('[data-memory-event="e"]')).toBeNull();
    expect(query("[data-memory-retracted-events]")).toBeNull();
});

it("marks before pressing rerecord, retries a marked event, and disables it when the last eligible source is a user", async () => {
    const state = serveAnchoredEvent();
    setMessageText(ref, "a0", "Edited reply");
    const marked = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/edits") ? marked.promise : fetch(url, init, options),
    );
    io.runServerJob.mockResolvedValue(previewAnswer({}));
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    press('[data-memory-repair="rerecord"]');
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "seen-revision", edit: { kind: "event", eventId: "e", repair: "rerecord" } },
    ]);
    expect(io.runServerJob).not.toHaveBeenCalled();
    state.event = { ...state.event, rerecord: true };
    state.revision = "marked-revision";
    marked.resolve(Response.json({ revision: state.revision, kind: "events", data: state.event }));
    await settle();
    expect(io.runServerJob.mock.calls[0][1]).toMatchObject({
        kind: "command",
        command: { type: "memoryRecord", messageId: "a0" },
    });
    expect(query('[data-memory-event-badge="rerecord"]')).not.toBeNull();
    press('[data-memory-repair="rerecord"]');
    await settle();
    expect(sentEdits()).toHaveLength(1);
    expect(io.runServerJob).toHaveBeenCalledTimes(2);
    patchMessage(ref, "a0", { disabled: true });
    await settle();
    const button = query('[data-memory-repair="rerecord"]')!.closest("button")!;
    expect(button.disabled).toBe(true);
    button.click();
    await settle();
    expect(io.runServerJob).toHaveBeenCalledTimes(2);
});

it("labels changed greeting citations without changing history and hides the label only for the kept greeting", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected a solo character");
    owner.firstMessage = "Welcome home.";
    owner.alternateGreetings = ["Welcome home.", "Welcome elsewhere."];
    setChatMeta(ref, { fmIndex: -1 });
    const state = serveAnchoredEvent();
    state.event.greeting = { fmIndex: -1, hash: memoryGreetingHash("Welcome home.") };
    const original = structuredClone(state.event);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        state.event = { ...state.event, greetingKept: { fmIndex: 1, hash: memoryGreetingHash("Welcome elsewhere.") } };
        state.revision = "kept-revision";
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    const source = () => query('[data-memory-greeting-source="e"]');
    const changed = () => query("[data-memory-greeting-changed]");
    expect(source()).not.toBeNull();
    expect(source()!.textContent).toContain(language.structuredMemory.greeting.source);
    expect(source()?.textContent).not.toContain(language.structuredMemory.pages.messageGone);
    expect(changed()).toBeNull();
    owner.firstMessage = '<b class="new">Welcome home.</b>';
    await settle();
    expect(changed()).toBeNull();
    owner.firstMessage = "Welcome back.";
    await settle();
    expect(changed()?.textContent).toBe(language.structuredMemory.greeting.changed);
    owner.firstMessage = "Welcome home.";
    await settle();
    expect(changed()).toBeNull();
    setChatMeta(ref, { fmIndex: 0 });
    await settle();
    expect(changed()).toBeNull();
    setChatMeta(ref, { fmIndex: 1 });
    await settle();
    expect(changed()?.textContent).toBe(language.structuredMemory.greeting.changed);
    expect(query('[data-memory-event="e"]')?.dataset.memoryEventStatus).toBe("active");
    const actions = [...source()!.querySelectorAll("button")].map((button) => button.textContent?.trim());
    expect(actions).toEqual(
        expect.arrayContaining([
            language.structuredMemory.timeline.repairs.rerecord,
            language.structuredMemory.rebuild.rebuild,
            language.structuredMemory.greeting.keep,
        ]),
    );
    expect(state.event).toEqual(original);
    expect(sentEdits()).toEqual([]);
    expect(io.runServerJob).not.toHaveBeenCalled();
    await chooseTab("coverage");
    expect(query('[data-memory-greeting-source="e"] [data-memory-greeting-changed]')).not.toBeNull();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    if (!source()) {
        click('[data-memory-event="e"] > button');
        await settle();
    }
    const keep = [...source()!.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.greeting.keep,
    )!;
    keep.click();
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: "seen-revision",
            edit: {
                kind: "event",
                eventId: "e",
                repair: "keepGreeting",
                greeting: { fmIndex: 1, hash: memoryGreetingHash("Welcome elsewhere.") },
            },
        },
    ]);
    expect(changed()).toBeNull();
    expect(state.event).toEqual({
        ...original,
        greetingKept: { fmIndex: 1, hash: memoryGreetingHash("Welcome elsewhere.") },
    });
    owner.alternateGreetings = ["Welcome home.", "Welcome somewhere new."];
    await settle();
    expect(changed()?.textContent).toBe(language.structuredMemory.greeting.changed);
    expect(io.runServerJob).not.toHaveBeenCalled();
});

it("keeps Make again disabled on a stale chapter while the chat's memory is off", async () => {
    const current = { id: "boat", title: "New title" };
    const revision = serveTimelineEvents([current]);
    const old = chapter("old", { ...current, title: "Old title" });
    serveResponseAt(chaptersRoute, () => Response.json({ revision, chapters: [old] }));
    setChatMeta(ref, { memoryEnabled: false });
    await open();
    await chooseTab("timeline");
    expect((query("[data-memory-chapters-make]") as HTMLButtonElement).disabled).toBe(true);
    const remake = query("[data-memory-chapter-remake]") as HTMLButtonElement;
    expect(remake.disabled).toBe(true);
    remake.click();
    await settle();
    expect(io.runServerJob).not.toHaveBeenCalled();
    // Remove needs no writer call and stays available.
    expect((query(`${chapterBox("old")} [data-memory-chapter-remove]`) as HTMLButtonElement).disabled).toBe(false);
});

it("releases the chapter buttons when a newer refresh installs before a removal's own reread", async () => {
    const current = { id: "boat", sourceIndex: 1 };
    const earlier = { id: "dock", sourceIndex: 0 };
    const revision = serveTimelineEvents([earlier, current]);
    const stale = chapter("old", current);
    const fresh = chapter("fresh", earlier);
    const held = deferred<Response>();
    let count = 0;
    serveResponseAt(chaptersRoute, () => {
        ++count;
        if (count === 2) return held.promise;
        return Response.json({ revision, chapters: count === 1 ? [fresh, stale] : [fresh] });
    });
    serveResponseAt(chaptersRoute + "/remove", () => Response.json({ removed: 1 }));
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    await open();
    await chooseTab("timeline");
    click(chapterBox("old") + " [data-memory-chapter-remove]");
    await settle();
    expect(count).toBe(2);
    click("[data-memory-panel-refresh]");
    await settle();
    expect(count).toBe(3);
    expect(query(chapterBox("old"))).toBeNull();
    const make = () => query("[data-memory-chapters-make]") as HTMLButtonElement;
    expect(make().disabled).toBe(false);
    // The superseded reread changes nothing when it lands.
    held.resolve(Response.json({ revision, chapters: [fresh, stale] }));
    await settle();
    expect(make().disabled).toBe(false);
    expect(query(chapterBox("old"))).toBeNull();
});

async function openDirtyEvent() {
    const state = serveAnchoredEvent();
    const second = { ...state.event, id: "second", title: "Second event" };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith(storyRoute)) return storyAnswer(state.revision, [state.event, second]);
        if (url.endsWith("/records/events/second")) return Response.json({ revision: state.revision, data: second });
        if (url.includes("/coverage"))
            return Response.json({
                revision: state.revision,
                events: [state.event, second].map((event) => ({ ...event, messageIds: ["u0", "a0"], sourceIndex: 0 })),
                runs: [],
                next: null,
            });
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("timeline");
    await chooseTimelineView("manage");
    click('[data-memory-event="e"] > button');
    await settle();
    press("[data-memory-event-edit]");
    typePageField("[data-memory-event-editor] input", "My event title");
    typePageField("[data-memory-event-editor] textarea", "My unsaved event summary");
    await settle();
    return state;
}
const eventValue = { draftTitle: "My event title", draftSummary: "My unsaved event summary" };

it.each(["stay", "keep", "discard"] as const)("%s decides a tab switch with an event draft", async (choice) => {
    await openDirtyEvent();
    vi.mocked(alertSelect).mockResolvedValueOnce({ stay: "0", keep: "1", discard: "2" }[choice]);
    const pages = [
        ...target.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${language.structuredMemory.panel.sections}"] button`,
        ),
    ].find((button) => button.textContent?.trim() === language.structuredMemory.panel.pages)!;
    pages.click();
    await settle();
    expect(query(`[data-memory-panel="${choice === "stay" ? "timeline" : "pages"}"]`)).not.toBeNull();
    if (choice === "stay")
        expect(target.querySelector<HTMLTextAreaElement>("[data-memory-event-editor] textarea")?.value).toBe(
            eventValue.draftSummary,
        );
    expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
    if (choice === "keep") expect(editorDrafts.records[0]).toMatchObject({ state: "preserved", value: eventValue });
    expect(sentEdits()).toEqual([]);
});

it.each(["stay", "keep", "discard"] as const)("%s decides a row switch with an event draft", async (choice) => {
    await openDirtyEvent();
    vi.mocked(alertSelect).mockResolvedValueOnce({ stay: "0", keep: "1", discard: "2" }[choice]);
    click('[data-memory-event="second"] > button');
    await settle();
    expect(query('[data-memory-event="e"] > button')?.getAttribute("aria-expanded")).toBe(
        choice === "stay" ? "true" : "false",
    );
    expect(query('[data-memory-event="second"] > button')?.getAttribute("aria-expanded")).toBe(
        choice === "stay" ? "false" : "true",
    );
    expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
    if (choice === "keep") expect(editorDrafts.records[0]).toMatchObject({ state: "preserved", value: eventValue });
    expect(sentEdits()).toEqual([]);
});

it("preserves an event draft as conflicted when a remote replacement overtakes its base", async () => {
    const state = await openDirtyEvent();
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    state.event = { ...state.event, summary: "Remote event summary" };
    state.revision = "remote-revision";
    release();
    await settle();
    expect(query("[data-memory-event-editor]")).toBeNull();
    expect(target.textContent).toContain("Remote event summary");
    expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: eventValue }]);
    expect(editorDrafts.records).toHaveLength(1);
    expect(sentEdits()).toEqual([]);
});

/** Refuses an edit named at another revision than the stored one, and lists the kinds it accepted. */
function serveRevisionBoundEdits(state: Awaited<ReturnType<typeof openDirtyEvent>>) {
    const accepted: string[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        const { revision, edit } = JSON.parse(init!.body as string);
        if (revision !== state.revision)
            return Response.json({ reason: "changed", error: "Memory moved on" }, { status: 409 });
        accepted.push(edit.kind);
        if (edit.kind === "eventText")
            state.event = { ...state.event, title: edit.title, summary: edit.summary, userCorrected: true };
        state.revision = `after-edit-${accepted.length}`;
        return Response.json({ revision: state.revision, kind: "events", data: state.event });
    });
    return accepted;
}

it.each(["a refused repair", "a story read"])(
    "keeps an event text saved on another device when %s reads coverage past it",
    async (cause) => {
        const state = await openDirtyEvent();
        const accepted = serveRevisionBoundEdits(state);
        setMessageText(ref, "a0", "Edited reply");
        // Read asks for the stories again after a refresh made in Manage.
        click("[data-memory-panel-refresh]");
        await settle();
        const coverageReads = reads().length;
        state.event = { ...state.event, summary: "Remote event summary" };
        state.revision = "remote-revision";
        if (cause === "a refused repair") {
            press('[data-memory-repair="keep"]');
            await settle();
        } else {
            await chooseTimelineView("read");
            await chooseTimelineView("manage");
        }
        expect(reads()).toHaveLength(coverageReads + 1);
        query("[data-memory-event-save]")?.closest("button")?.click();
        await settle();

        expect(accepted).toEqual([]);
        expect(state.event.summary).toBe("Remote event summary");
        expect(query("[data-memory-event-editor]")).toBeNull();
        expect(query("[data-memory-event-summary]")?.textContent).toBe("Remote event summary");
        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.panel.readRefused.changed);
        expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: eventValue }]);
    },
);

it("saves an event draft at the first press after a repair made while it was open", async () => {
    const state = await openDirtyEvent();
    const accepted = serveRevisionBoundEdits(state);
    setMessageText(ref, "a0", "Edited reply");
    await settle();
    press('[data-memory-repair="keep"]');
    await settle();
    press("[data-memory-event-save]");
    await settle();

    expect(accepted).toEqual(["event", "eventText"]);
    expect(state.event).toMatchObject({ title: eventValue.draftTitle, summary: eventValue.draftSummary });
    expect(alertError).not.toHaveBeenCalled();
    expect(editorDrafts.records).toEqual([]);
});

it("preserves the event title and summary once when the panel unmounts", async () => {
    await openDirtyEvent();
    await unmountPanel();
    expect(editorDrafts.records).toMatchObject([{ state: "preserved", value: eventValue }]);
    expect(editorDrafts.records).toHaveLength(1);
    expect(alertSelect).not.toHaveBeenCalled();
    expect(sentEdits()).toEqual([]);
});
