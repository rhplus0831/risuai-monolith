// @vitest-environment happy-dom
// Open in Manage opens the row as a press does: it reads the record again even when Read had it open.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { memoryMessageHash, memoryRunView, memoryTimelineRows } from "src/ts/process/structuredMemory.svelte";
import { applyServerGeneration, endServerJob, heldMessageById, setMessageText } from "src/ts/storage/chatStore.svelte";
import { ensureAuth } from "src/ts/storage/serverAuth";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import MemoryEventFacts from "./MemoryEventFacts.svelte";
import TimelineTab from "./TimelineTab.svelte";
import { memoryEntityResolver } from "./memoryText";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>() }));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/process/structuredMemory.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/ts/process/structuredMemory.svelte")>();
    return { ...actual, memoryTimelineRows: vi.fn(actual.memoryTimelineRows) };
});
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
const ref = { chaId: "owner", chatId: "chat" };
const route = "/api/memory/structured/owner/chat";
const target = document.createElement("div");
let mounted: ReturnType<typeof mount> | undefined;
async function settle(ms = 0) {
    for (let i = 0; i < 50; i++) {
        await Promise.resolve();
        flushSync();
    }
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 50; i++) {
        await Promise.resolve();
        flushSync();
    }
}
afterEach(async () => {
    if (mounted) await unmount(mounted);
    mounted = undefined;
    target.remove();
    vi.useRealTimers();
    authFetch.mockReset();
    vi.mocked(ensureAuth).mockReset();
});

it("opens resolved fact links by record id and keeps missing records and model text as plain text", () => {
    const missing = "aaaaaaaa-0000-4000-8000-000000000000";
    const contents = {
        pages: [{ id: "gate", title: "<Renamed gate>" }],
        trash: [],
        threads: [{ id: "promise", title: "Keep the promise" }],
    };
    const receipt = { pages: [{ pageId: "gate", title: "Old gate" }] };
    const event = memoryRunView({
        analysis: {
            event: {
                stateChanges: [{ pageId: "OLD GATE", section: "currentState", before: "closed", after: "<open>" }],
                knowledge: [{ pageId: missing, knowers: ["gate", missing], stance: "believes", fact: "A fact" }],
                openThreads: { close: ["promise"] },
            },
        },
    }).event!;
    const onOpenPage = vi.fn();
    const onOpenThread = vi.fn();
    document.body.appendChild(target);
    mounted = mount(MemoryEventFacts, {
        target,
        props: {
            event,
            resolvePage: memoryEntityResolver("page", { contents, receipt }),
            resolveThread: memoryEntityResolver("thread", { contents }),
            onOpenPage,
            onOpenThread,
        },
    });
    flushSync();
    const buttons = [...target.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        "<Renamed gate>",
        "<Renamed gate>",
        "Keep the promise",
    ]);
    buttons[0].click();
    buttons[2].click();
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith("gate");
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("promise");
    expect(target.textContent).toContain(
        `<Renamed gate> / ${language.structuredMemory.pages.headings.currentState}: closed → <open>`,
    );
    expect(target.textContent).not.toContain(missing);
    expect(target.querySelector(`span[title="${missing}"]`)?.textContent).toBe(
        language.structuredMemory.log.deletedPage,
    );
    expect(target.querySelector("open, renamed")).toBeNull();
});

it.each(["first read failed", "first read succeeded"])(
    "Open in Manage reads the event again after the %s",
    async (initial) => {
        vi.useFakeTimers();
        document.body.appendChild(target);
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "owner",
                    type: "character",
                    name: "Owner",
                    firstMessage: "",
                    chats: [{ id: "chat", name: "Chat", note: "", localLore: [], message: [] }],
                },
            ],
            memoryAlgorithmType: "structuredMemory",
        });
        let count = 0;
        const record = { id: "e", title: "Event", summary: "Original summary", participants: [], keyLines: [] };
        authFetch.mockImplementation(async (url) => {
            if (url === route + "/coverage?direction=desc&limit=200&eventsOnly=1")
                return Response.json({
                    revision: "r1",
                    events: [{ id: "e", title: "Event", status: "active", messageIds: [], sources: [] }],
                    runs: [],
                    next: null,
                });
            if (url.startsWith(route + "/story?ids="))
                return Response.json({ revision: "r1", events: [{ ...record }], next: null });
            if (url === route + "/chapters") return Response.json({ revision: "r1", chapters: [] });
            if (url === route) return Response.json({ revision: "r1", pages: [], events: [], threads: [], runs: [] });
            if (url === route + "/records/events/e") {
                count++;
                if (initial === "first read failed" && count === 1)
                    return Response.json({ error: "Record temporarily unavailable" }, { status: 503 });
                return Response.json({ revision: count === 1 ? "r1" : "r2", data: { ...record } });
            }
            throw Error("Unexpected request " + url);
        });
        mounted = mount(TimelineTab, {
            target,
            props: {
                chatRef: ref,
                transcriptComplete: true,
                readOnly: false,
                refresh: 0,
                focus: null,
                open: vi.fn(),
                jump: vi.fn(),
            },
        });
        await settle();
        const toggle = () => target.querySelector<HTMLButtonElement>('[data-memory-event="e"] > button')!;
        toggle().click();
        await settle();
        expect(count).toBe(1);
        record.summary = "Current summary";
        target.querySelector<HTMLButtonElement>("[data-memory-open-in-manage]")!.click();
        await settle();
        const snapshot = {
            gets: count,
            expanded: toggle().getAttribute("aria-expanded"),
            error: target.querySelector('[data-memory-event="e"] [role=alert]')?.textContent.trim() ?? null,
            summary:
                target.querySelector('[data-memory-event="e"] [data-memory-event-summary]')?.textContent.trim() ?? null,
        };
        expect(snapshot).toEqual({ gets: 2, expanded: "true", error: null, summary: "Current summary" });
    },
);

// The link rereads the record but keeps an open editor: only a changed stored record closes it.
it.each(["Manage segment", "Open in Manage link"])(
    "keeps an unfinished correction to the open event when Read returns through the %s",
    async (wayBack) => {
        vi.useFakeTimers();
        document.body.appendChild(target);
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "owner",
                    type: "character",
                    name: "Owner",
                    firstMessage: "",
                    chats: [{ id: "chat", name: "Chat", note: "", localLore: [], message: [] }],
                },
            ],
            memoryAlgorithmType: "structuredMemory",
        });
        let count = 0;
        const record = { id: "e", title: "Event", summary: "Original summary", participants: [], keyLines: [] };
        authFetch.mockImplementation(async (url) => {
            if (url === route + "/coverage?direction=desc&limit=200&eventsOnly=1")
                return Response.json({
                    revision: "r1",
                    events: [{ id: "e", title: "Event", status: "active", messageIds: [], sources: [] }],
                    runs: [],
                    next: null,
                });
            if (url.startsWith(route + "/story?ids="))
                return Response.json({ revision: "r1", events: [{ ...record }], next: null });
            if (url === route + "/chapters") return Response.json({ revision: "r1", chapters: [] });
            if (url === route) return Response.json({ revision: "r1", pages: [], events: [], threads: [], runs: [] });
            if (url === route + "/records/events/e") {
                count++;
                return Response.json({ revision: "r1", data: { ...record } });
            }
            throw Error("Unexpected request " + url);
        });
        mounted = mount(TimelineTab, {
            target,
            props: {
                chatRef: ref,
                transcriptComplete: true,
                readOnly: false,
                refresh: 0,
                focus: null,
                open: vi.fn(),
                jump: vi.fn(),
            },
        });
        await settle();
        const toggle = () => target.querySelector<HTMLButtonElement>('[data-memory-event="e"] > button')!;
        const draft = () => target.querySelector<HTMLTextAreaElement>("[data-memory-event-editor] textarea");
        const edit = () => target.querySelector<HTMLElement>("[data-memory-event-edit]")!.closest("button")!.click();
        async function segment(name: string) {
            const button = Array.from(target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")).find(
                (node) => node.textContent?.trim() === name,
            );
            expect(button).toBeDefined();
            button!.click();
            await settle();
        }
        await segment("Manage");
        toggle().click();
        await settle();
        edit();
        await settle();
        const text = "Unfinished correction about the gate";
        draft()!.value = text;
        draft()!.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
        expect(draft()!.value).toBe(text);
        await segment("Read");
        expect(toggle().getAttribute("aria-expanded")).toBe("true");
        if (wayBack === "Manage segment") {
            await segment("Manage");
        } else {
            target.querySelector<HTMLButtonElement>("[data-memory-open-in-manage]")!.click();
            await settle();
            expect(count).toBe(2);
        }
        const editorStayedOpen = draft() !== null;
        if (!editorStayedOpen) {
            edit();
            await settle();
        }
        expect(authFetch.mock.calls.some(([url]) => url.endsWith("/edits"))).toBe(false);
        expect({ editorStayedOpen, text: draft()?.value }).toEqual({ editorStayedOpen: true, text });
    },
);

// A restored partial event (no string summary) reads as "" in the view the editor starts from.
it.each([undefined, null])(
    "keeps an unfinished correction to an open event stored with a %s summary when Read returns through the link",
    async (stored) => {
        const wayBack: string = "Open in Manage link";
        vi.useFakeTimers();
        document.body.appendChild(target);
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "owner",
                    type: "character",
                    name: "Owner",
                    firstMessage: "",
                    chats: [{ id: "chat", name: "Chat", note: "", localLore: [], message: [] }],
                },
            ],
            memoryAlgorithmType: "structuredMemory",
        });
        let count = 0;
        const record: Record<string, unknown> = { id: "e", title: "Event", participants: [], keyLines: [] };
        if (stored === null) record.summary = null;
        authFetch.mockImplementation(async (url) => {
            if (url === route + "/coverage?direction=desc&limit=200&eventsOnly=1")
                return Response.json({
                    revision: "r1",
                    events: [{ id: "e", title: "Event", status: "active", messageIds: [], sources: [] }],
                    runs: [],
                    next: null,
                });
            if (url.startsWith(route + "/story?ids="))
                return Response.json({ revision: "r1", events: [{ ...record }], next: null });
            if (url === route + "/chapters") return Response.json({ revision: "r1", chapters: [] });
            if (url === route) return Response.json({ revision: "r1", pages: [], events: [], threads: [], runs: [] });
            if (url === route + "/records/events/e") {
                count++;
                return Response.json({ revision: "r1", data: { ...record } });
            }
            throw Error("Unexpected request " + url);
        });
        mounted = mount(TimelineTab, {
            target,
            props: {
                chatRef: ref,
                transcriptComplete: true,
                readOnly: false,
                refresh: 0,
                focus: null,
                open: vi.fn(),
                jump: vi.fn(),
            },
        });
        await settle();
        const toggle = () => target.querySelector<HTMLButtonElement>('[data-memory-event="e"] > button')!;
        const draft = () => target.querySelector<HTMLTextAreaElement>("[data-memory-event-editor] textarea");
        const edit = () => target.querySelector<HTMLElement>("[data-memory-event-edit]")!.closest("button")!.click();
        async function segment(name: string) {
            const button = Array.from(target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")).find(
                (node) => node.textContent?.trim() === name,
            );
            expect(button).toBeDefined();
            button!.click();
            await settle();
        }
        await segment("Manage");
        toggle().click();
        await settle();
        edit();
        await settle();
        const text = "Unfinished correction about the gate";
        draft()!.value = text;
        draft()!.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
        expect(draft()!.value).toBe(text);
        await segment("Read");
        expect(toggle().getAttribute("aria-expanded")).toBe("true");
        if (wayBack === "Manage segment") {
            await segment("Manage");
        } else {
            target.querySelector<HTMLButtonElement>("[data-memory-open-in-manage]")!.click();
            await settle();
            expect(count).toBe(2);
        }
        const editorStayedOpen = draft() !== null;
        if (!editorStayedOpen) {
            edit();
            await settle();
        }
        expect(authFetch.mock.calls.some(([url]) => url.endsWith("/edits"))).toBe(false);
        expect({ editorStayedOpen, text: draft()?.value }).toEqual({ editorStayedOpen: true, text });
    },
);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

async function openTimelineEditor() {
    vi.useFakeTimers();
    document.body.appendChild(target);
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "owner",
                type: "character",
                name: "Owner",
                firstMessage: "",
                chats: [{ id: "chat", name: "Chat", note: "", localLore: [], message: [] }],
            },
        ],
        memoryAlgorithmType: "structuredMemory",
    });
    const original = "Original summary";
    const updated = "Corrected summary";
    const events = ["e", "other"].map((id) => ({
        id,
        title: id,
        summary: original,
        status: "stale",
        staleReason: "changed",
        participants: [],
        keyLines: [],
    }));
    let revision = "r1";
    const signIn = deferred<void>();
    const save = deferred<Response>();
    const reread = deferred<Response>();
    const recordAnswer = () => Response.json({ revision, data: events[0] });
    let rereading = false;
    let saveSignal: AbortSignal | null | undefined;
    authFetch.mockImplementation(async (url, init) => {
        if (url === route + "/coverage?direction=desc&limit=200&eventsOnly=1")
            return Response.json({
                revision,
                events: events.map(({ id, title, status, staleReason }) => ({
                    id,
                    title,
                    status,
                    staleReason,
                    messageIds: [],
                    sources: [],
                })),
                runs: [],
                next: null,
            });
        if (url.startsWith(route + "/story?ids=")) return Response.json({ revision, events, next: null });
        if (url === route + "/chapters") return Response.json({ revision, chapters: [] });
        if (url === route) return Response.json({ revision, pages: [], events: [], threads: [], runs: [] });
        if (url === route + "/records/events/other") return Response.json({ revision, data: events[1] });
        if (url === route + "/records/events/e") {
            if (revision === "r1") return recordAnswer();
            rereading = true;
            return reread.promise;
        }
        if (url === route + "/edits") {
            await signIn.promise;
            saveSignal = init?.signal;
            const { edit } = JSON.parse(String(init?.body));
            events[0].summary = edit.summary;
            revision = "r2";
            return save.promise;
        }
        throw Error("Unexpected request " + url);
    });
    const button = (selector: string) => target.querySelector<HTMLElement>(selector)!.closest("button")!;
    const row = (id: string) => button(`[data-memory-event="${id}"] > button`);
    const edit = () => button("[data-memory-event-edit]");
    const repair = () => button('[data-memory-repair="keep"]');
    mounted = mount(TimelineTab, {
        target,
        props: {
            chatRef: ref,
            transcriptComplete: true,
            readOnly: false,
            refresh: 0,
            focus: null,
            open: vi.fn(),
            jump: vi.fn(),
        },
    });
    await settle();
    [...target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")]
        .find((node) => node.textContent?.trim() === "Manage")!
        .click();
    await settle();
    row("e").click();
    await settle();
    edit().click();
    await settle();
    const draft = target.querySelector<HTMLTextAreaElement>("[data-memory-event-editor] textarea")!;
    draft.value = updated;
    draft.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    return {
        signIn,
        save: () => button("[data-memory-event-save]").click(),
        answerSave: () => save.resolve(Response.json({ revision, kind: "events", data: events[0] })),
        answerReread: () => reread.resolve(recordAnswer()),
        rereading: () => rereading,
        saveSignal: () => saveSignal,
        cancel: () => button("[data-memory-event-cancel]"),
        summary: () => target.querySelector("[data-memory-event-summary]")?.textContent?.trim(),
        row,
        edit,
        repair,
        updated,
    };
}

it.each(["answers", "times out"])(
    "keeps Timeline edit and repair controls disabled until the recovery reread %s",
    async (outcome) => {
        const timeline = await openTimelineEditor();
        try {
            if (outcome === "answers") {
                vi.mocked(ensureAuth).mockReturnValueOnce(timeline.signIn.promise);
                timeline.save();
                await settle(30_001);
                expect(timeline.saveSignal()).toBeUndefined();
                expect(timeline.rereading()).toBe(false);
                expect(timeline.cancel().disabled).toBe(true);
            } else {
                timeline.save();
            }
            timeline.signIn.resolve();
            await settle();
            await settle(29_999);
            expect(timeline.rereading()).toBe(false);
            expect(timeline.cancel().disabled).toBe(true);
            await settle(1);
            expect(timeline.rereading(), "The timed-out save starts a recovery reread").toBe(true);
            expect(timeline.saveSignal()?.aborted).toBe(true);
            expect(timeline.edit().disabled).toBe(true);
            expect(timeline.repair().disabled).toBe(true);

            await settle(29_999);
            expect(timeline.cancel().disabled).toBe(true);
            expect(timeline.repair().disabled).toBe(true);
            if (outcome === "answers") {
                timeline.answerReread();
                await settle();
                expect(timeline.summary()).toBe(timeline.updated);
            } else {
                await settle(1);
                expect(target.querySelector('[data-memory-event="e"] [role="alert"]')?.textContent).toContain(
                    "The memory read timed out",
                );
            }
            timeline.row("other").click();
            await settle();
            expect(timeline.edit().disabled).toBe(false);
            expect(timeline.repair().disabled).toBe(false);
        } finally {
            timeline.signIn.resolve();
            timeline.answerSave();
            timeline.answerReread();
            await settle();
        }
    },
);

it("displays the corrected summary and allows another edit when the save answers", async () => {
    const timeline = await openTimelineEditor();
    timeline.signIn.resolve();
    timeline.save();
    await settle();
    timeline.answerSave();
    await settle();
    timeline.answerReread();
    await settle();
    expect(timeline.summary()).toBe(timeline.updated);
    timeline.row("other").click();
    await settle();
    timeline.edit().click();
    await settle();
    expect(target.querySelector("[data-memory-event-editor]")).not.toBeNull();
});

it("shows more loaded groups before fetching older coverage and only reads the stories in each window", async () => {
    vi.useFakeTimers();
    document.body.append(target);
    installFlatDatabaseWithChats({
        characters: [{ chaId: ref.chaId, name: "Owner", type: "character", chats: [{ id: ref.chatId, message: [] }] }],
    });
    const revision = "r1";
    const first = Array.from({ length: 31 }, (_, index) => ({
        id: `event-${31 - index}`,
        title: `Event ${31 - index}`,
        status: "active",
        messageIds: [],
        sourceIndex: 31 - index,
    }));
    const older = { id: "older", title: "Older event", status: "active", messageIds: [], sourceIndex: 0 };
    const coverage = `${route}/coverage?direction=desc&limit=200&eventsOnly=1`;
    const olderCoverage = `${route}/coverage?direction=desc&cursor=1&limit=200&revision=${revision}&eventsOnly=1`;
    const story = (ids: string[]) =>
        `${route}/story?${new URLSearchParams({ ids: ids.join(","), cursor: "0", revision })}`;
    const firstStory = story(first.map(({ id }) => id).reverse());
    const olderStory = story([older.id]);
    authFetch.mockImplementation(async (url) => {
        if (url === coverage) return Response.json({ revision, events: first, runs: [], next: 1 });
        if (url === olderCoverage) return Response.json({ revision, events: [older], runs: [], next: null });
        if (url === firstStory || url === olderStory) {
            const events = url === firstStory ? first : [older];
            return Response.json({
                revision,
                next: null,
                events: events.map(({ id, title, sourceIndex }) => ({
                    id,
                    summary: title,
                    storyTime: { text: "", date: sourceIndex ? { month: 3, day: sourceIndex } : { month: 1, day: 1 } },
                    participants: [],
                })),
            });
        }
        if (url === route + "/chapters") return Response.json({ revision, chapters: [] });
        throw new Error(`Unexpected request: ${url}`);
    });
    const windowReads = () =>
        authFetch.mock.calls.map(([url]) => url).filter((url) => /\/(coverage|story)\?/.test(url));
    const show = async (label: string) => {
        const button = [...target.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
        expect(button).toBeDefined();
        button!.click();
        await settle();
    };

    mounted = mount(TimelineTab, {
        target,
        props: {
            chatRef: ref,
            transcriptComplete: true,
            readOnly: false,
            refresh: 0,
            focus: null,
            open: vi.fn(),
            jump: vi.fn(),
        },
    });
    flushSync();
    await settle();
    expect(windowReads()).toEqual([coverage, firstStory]);
    expect(target.querySelectorAll("[data-memory-group]")).toHaveLength(30);

    await show(language.structuredMemory.panel.showMore(1));
    expect(target.querySelectorAll("[data-memory-group]")).toHaveLength(31);
    expect(windowReads()).toEqual([coverage, firstStory]);

    await show(language.structuredMemory.log.loadMore);
    expect(target.querySelectorAll("[data-memory-group]")).toHaveLength(32);
    expect(windowReads()).toEqual([coverage, firstStory, olderCoverage, olderStory]);
    expect(target.textContent).toContain("01-01");
});

it("rescans Timeline for turn eligibility and cited edits while a growing uncited reply leaves rows alone", async ({
    onTestFinished,
}) => {
    vi.useFakeTimers();
    document.body.appendChild(target);
    const cited = { chatId: "cited", role: "char" as const, data: "An event happened" };
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                name: "Owner",
                type: "character",
                chats: [{ id: ref.chatId, message: [cited, { chatId: "tail", role: "char", data: "" }] }],
            },
        ],
        memoryAlgorithmType: "structuredMemory",
    });
    authFetch.mockImplementation(async (url) => {
        if (url.includes("/coverage?"))
            return Response.json({
                revision: "r1",
                next: null,
                runs: [],
                events: [
                    {
                        id: "event",
                        title: "Event",
                        status: "active",
                        messageIds: [cited.chatId],
                        sources: [{ messageId: cited.chatId, hash: memoryMessageHash(cited), index: 0 }],
                    },
                ],
            });
        if (url.includes("/story?")) return Response.json({ revision: "r1", next: null, events: [] });
        if (url === route + "/chapters") return Response.json({ revision: "r1", chapters: [] });
        throw new Error(`Unexpected request ${url}`);
    });
    mounted = mount(TimelineTab, {
        target,
        props: {
            chatRef: ref,
            transcriptComplete: true,
            readOnly: false,
            refresh: 0,
            focus: null,
            open: vi.fn(),
            jump: vi.fn(),
        },
    });
    await settle();
    const timeline = language.structuredMemory.timeline;
    [...target.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === timeline.views.manage)!
        .click();
    await settle();
    const row = () => target.querySelector<HTMLElement>('[data-memory-event="event"]')!;
    expect(row().dataset.memoryEventStatus).toBe("active");
    expect(row().textContent).toContain(timeline.turnsAgo(1));

    const scans = vi.mocked(memoryTimelineRows);
    scans.mockClear();
    const jobId = "timeline-stream";
    const chunk = (seq: number, text: string) =>
        applyServerGeneration(ref, { jobId, generationId: jobId, messageId: "tail", seq, text });
    onTestFinished(() => endServerJob(jobId));
    expect(chunk(1, "Start")).toBe(true);
    await settle();
    expect(scans).toHaveBeenCalled();
    expect(row().textContent).toContain(timeline.turnsAgo(2));
    scans.mockClear();
    expect(chunk(2, "Start of a growing reply")).toBe(true);
    await settle(250);
    expect(heldMessageById(ref, "tail")?.data).toBe("Start of a growing reply");
    expect(scans).not.toHaveBeenCalled();
    expect(row().textContent).toContain(timeline.turnsAgo(2));

    setMessageText(ref, cited.chatId, "The source was edited");
    await settle();
    expect(scans).toHaveBeenCalled();
    expect(row().dataset.memoryEventStatus).toBe("stale");
});
