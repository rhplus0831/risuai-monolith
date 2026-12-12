import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import type { ContextReport } from "../../../../../shared/contextReport.ts";
import type { Chat, Message } from "../../../../../shared/database.ts";
import { language } from "src/lang";
import { findChat, forgetCharacter, selectChat } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { hypaV3ModalOpen } from "src/ts/stores.svelte";
import { resetChatStatusForTests } from "src/ts/process/chatStatus.svelte";
import { resetGenerationProgress } from "src/ts/process/generationProgress.svelte";
import { followedJobs } from "src/ts/process/serverCommands";
import { resetMemoryTasks } from "src/ts/process/memoryTasks.svelte";
import { alertConfirm, alertError, alertToast } from "src/ts/alert";
import { memoryMessageHash } from "src/ts/process/structuredMemory.svelte";
import {
    memorySectionOverBudget,
    writerFailing,
    writerPaused,
    type MemoryEvent,
    type MemoryPage,
    type MemoryThread,
    type StructuredMemoryContentsAnswer,
    type MemoryRun,
} from "../../../../../shared/structuredMemory.ts";
import StructuredMemoryPanel from "../StructuredMemoryPanel.svelte";

type PanelIo = {
    selectSingleFileHandle: ReturnType<typeof vi.fn<typeof import("src/ts/util").selectSingleFileHandle>>;
    runServerJob: ReturnType<typeof vi.fn<typeof import("src/ts/process/serverCommands").runServerJob>>;
    authFetch: ReturnType<typeof vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>>;
    downloadFile: ReturnType<typeof vi.fn<typeof import("src/ts/globalApi.svelte").downloadFile>>;
};
let io: PanelIo;

export const ref = { chaId: "c", chatId: "k" };
export const chaptersRoute = "/api/memory/structured/c/k/chapters";
export const chapterCostRoute = `${chaptersRoute}/cost`;
export const epoch = "0f3d4b9a-0000-4000-8000-000000000001";
export const revision = (n: number) => `${epoch}:1:${n}`;
export const message = (id: string, role: "user" | "char", data = id): Message => ({ chatId: id, role, data });
export const facts = (id = "event", messageIds = ["u0"]) => ({
    revision: "r1",
    events: [{ id, title: id, status: "active", messageIds }],
    runs: [],
    next: null,
});
export const logRound = (id = "run", next: number | null = null, revision = "r1") => ({
    revision,
    runs: [{ id, result: "pending", window: [], model: id }],
    total: 2,
    next,
});
export function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
// Wait for lazy tabs, then drain the promise-only transport and Svelte effects.
export async function settle() {
    await vi.dynamicImportSettled();
    for (let i = 0; i < 80; i++) {
        await Promise.resolve();
        flushSync();
    }
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 80; i++) {
        await Promise.resolve();
        flushSync();
    }
}
export let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

export function trackPanelMount(component: ReturnType<typeof mount>) {
    instance = component;
}

export function unmountPanel() {
    const mounted = instance;
    instance = undefined;
    return mounted ? unmount(mounted) : Promise.resolve();
}

export const releases: (() => void)[] = [];
export const query = (selector: string) => target.querySelector<HTMLElement>(selector);
export const click = (selector: string) => {
    expect(query(selector)).not.toBeNull();
    query(selector)!.click();
    flushSync();
};
export async function expandStatusRows() {
    if (query('[data-memory-status-more][aria-expanded="false"]')) {
        click("[data-memory-status-more]");
        await settle();
    }
}
export const reads = (route = "coverage") => io.authFetch.mock.calls.filter(([url]) => url.includes(`/${route}`));
export async function open() {
    trackPanelMount(mount(StructuredMemoryPanel, { target }));
    flushSync();
    await settle();
}
export function install(
    messages = [message("u0", "user"), message("a0", "char"), message("u1", "user"), message("a1", "char")],
    hypaV3Data?: Chat["hypaV3Data"],
) {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                firstMessage: "",
                supaMemory: true,
                chats: [
                    { id: "k", name: "K", note: "", localLore: [], message: messages, hypaV3Data },
                    { id: "other", name: "Other", note: "", localLore: [], message: [message("other", "char")] },
                ],
            },
        ],
        memoryAlgorithmType: "structuredMemory",
        aiModel: "gpt4om",
        useTokenizerCaching: false,
        hypaV3Presets: [{ id: "memory", name: "Memory", settings: { structured: { windowTurns: 1 } } }],
        hypaV3PresetId: "memory",
    });
    selectCharacter("c");
    selectChat("c", "k");
}

export const context = (memory: ContextReport["memory"]): ContextReport => ({
    v: 1,
    maxContext: 1000,
    maxResponse: 100,
    input: 300,
    sections: [],
    adjustment: 300,
    attributionExact: true,
    history: { total: 8, kept: 4, totalUser: 4, keptUser: 2, droppedTokens: 100 },
    lore: { budgetUsed: 0, budget: 0, rejectedCount: 0, rejectedTokens: 0, active: 0 },
    tokenScope: "scope",
    historyDigest: "digest",
    memory,
});
export const included = (id: string, verified = true) => ({
    id,
    kind: "event" as const,
    lane: "flow" as const,
    tokens: 20,
    reason: "recent",
    verified,
});

export const previewAnswer = (result: unknown): Awaited<ReturnType<typeof io.runServerJob>> => ({
    outcome: "started",
    terminal: { type: "done", epoch: "e", revision: null, result },
});

export const editablePage = (): MemoryPage => ({
    id: "p",
    title: "The gate",
    type: "location",
    aliases: [],
    contextMode: "auto",
    sections: [
        {
            heading: "Facts",
            body: "Original memory",
            provenance: ["event"],
            sources: [{ messageId: "u0", hash: "hash", index: 0 }],
            locked: true,
            updatedAt: 1,
        },
    ],
    history: [],
    links: [],
});
const editableThread = (): MemoryThread => ({
    id: "t",
    title: "A promise",
    state: "done",
    who: ["p"],
    openedBy: "event",
    closedBy: "event",
});
export const coverageRoute = "/api/memory/structured/c/k/coverage";
export const timelineCoverageRoute = `${coverageRoute}?direction=desc&limit=200&eventsOnly=1`;
export const storyRoute = "/api/memory/structured/c/k/story";
/** One story round carrying each stored event's display fields as stored. */
export const storyAnswer = (revision: string, events: readonly Partial<MemoryEvent>[]) =>
    Response.json({
        revision,
        events: events.map(({ id, summary, storyTime, participants, grade }) => ({
            id,
            summary,
            storyTime,
            participants,
            grade,
        })),
        next: null,
    });
export function serveMemory(
    eventIndex: StructuredMemoryContentsAnswer["events"] = [{ id: "event", title: "Opening", status: "active" }],
) {
    const state = {
        page: editablePage(),
        thread: editableThread(),
        event: { id: "event", summary: "The gate opened", participants: ["p"] } as Partial<MemoryEvent>,
        revision: "read-revision",
        runs: [] as { id: string; result: string }[],
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === timelineCoverageRoute) return Response.json({ ...facts(), revision: state.revision });
        if (url === "/api/memory/structured/c/k")
            return Response.json({
                revision: state.revision,
                pages: [
                    { id: "p", title: "The gate", type: "location" },
                    { id: "scene", title: "Current scene", type: "scene" },
                ],
                events: eventIndex,
                threads: [{ id: "t", title: "A promise", state: state.thread.state }],
                facts: [],
                runs: state.runs,
                health: {
                    paused: writerPaused(state.runs as MemoryRun[]),
                    lastRunFailed: writerFailing(state.runs as MemoryRun[]),
                    storedStale: 0,
                    pendingRepairs: 0,
                    unsupportedSections: 0,
                    overBudgetSections: 0,
                },
            });
        if (url.endsWith("/records/pages/p")) return Response.json({ revision: state.revision, data: state.page });
        if (url.endsWith("/records/pages/scene"))
            return Response.json({
                revision: state.revision,
                data: { ...state.page, id: "scene", type: "scene", contextMode: "always" },
            });
        if (url.startsWith("/api/memory/structured/c/k/find?page="))
            return Response.json({ revision: state.revision, hits: [], next: null });
        if (url.endsWith("/records/threads/t")) return Response.json({ revision: state.revision, data: state.thread });
        if (url.endsWith("/records/events/event"))
            return Response.json({ revision: state.revision, data: state.event });
        if (url === chaptersRoute) return Response.json({ revision: state.revision, chapters: [] });
        if (url.startsWith("/api/memory/structured/c/k/facts"))
            return Response.json({ revision: state.revision, facts: [], next: null, rebuild: null });
        if (url.startsWith(storyRoute + "?ids=")) return storyAnswer(state.revision, [state.event]);
        return fetch(url, init, options);
    });
    return state;
}
const TOOL_TABS = new Set(["held", "coverage", "preview", "log", "settings"]);

export async function chooseTab(
    name:
        | "pages"
        | "relationships"
        | "facts"
        | "held"
        | "timeline"
        | "threads"
        | "coverage"
        | "preview"
        | "log"
        | "settings",
) {
    const wantTools = TOOL_TABS.has(name);
    const toggle = query("[data-memory-panel-tools]");
    if (toggle && toggle.getAttribute("aria-pressed") !== String(wantTools)) {
        toggle.click();
        await settle();
    }
    // A label can carry a count, as "Threads (2)" does.
    const label = language.structuredMemory.panel[name];
    const button = [
        ...target.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${language.structuredMemory.panel.sections}"] [data-segment-btn]`,
        ),
    ].find((button) => {
        const text = button.textContent?.trim();
        return text === label || text?.startsWith(`${label} (`);
    });
    expect(button).toBeDefined();
    button!.click();
    await settle();
    expect(query(`[data-memory-panel="${name}"]`)).not.toBeNull();
}
export async function chooseThreadFilter(name: keyof typeof language.structuredMemory.threads.filters) {
    const label = language.structuredMemory.threads.filters[name];
    const button = [
        ...target.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${language.structuredMemory.threads.filterGroup}"] [data-segment-btn]`,
        ),
    ].find((button) => button.textContent?.trim().startsWith(`${label} (`));
    expect(button).toBeDefined();
    button!.click();
    await settle();
    expect(button!.getAttribute("aria-pressed")).toBe("true");
}

export const pageViewButton = (view: "read" | "manage") =>
    [...target.querySelectorAll<HTMLButtonElement>("[data-memory-page-detail] [data-segment-btn]")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.pages.views[view],
    );
export async function choosePageView(view: "read" | "manage") {
    const button = pageViewButton(view);
    expect(button).toBeDefined();
    button!.click();
    await settle();
    expect(button!.getAttribute("aria-pressed")).toBe("true");
}

export function press(selector: string) {
    const button = query(selector)?.closest("button");
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    button!.click();
    flushSync();
}
export function changeSelect(selector: string, value: string) {
    const input = target.querySelector<HTMLSelectElement>(selector)!;
    expect(input).not.toBeNull();
    expect(input.disabled).toBe(false);
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
}
export function typeSection(value: string) {
    const input = target.querySelector("textarea")!;
    expect(input).not.toBeNull();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}
export const sentEdits = () => reads("edits").map(([, init]) => JSON.parse(init!.body as string));

/** Coverage, record and story I/O for the real Timeline; anchors come from the initial held chat. */
export function serveAnchoredEvent() {
    const messages = findChat(ref)!.message;
    const event: MemoryEvent = {
        id: "e",
        title: "Gate opened",
        summary: "The gate opened",
        status: "active",
        sources: messages.slice(0, 2).map((m, index) => ({ messageId: m.chatId!, index, hash: memoryMessageHash(m) })),
        participants: [],
        storyTime: { text: "" },
        keyLines: [],
        stateChanges: [],
        knowledge: [],
        relationshipShifts: [],
        openThreads: { add: [], close: [], transitions: [] },
        writerRun: "r",
        createdRevision: 1,
    };
    const state = { event, revision: "seen-revision" };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage"))
            return Response.json({
                revision: state.revision,
                events: [{ ...state.event, messageIds: ["u0", "a0"], sourceIndex: 0 }],
                runs: [],
                next: null,
            });
        if (url.endsWith("/records/events/e")) return Response.json({ revision: state.revision, data: state.event });
        if (url === chaptersRoute) return Response.json({ revision: state.revision, chapters: [] });
        if (url.startsWith(storyRoute + "?ids=")) return storyAnswer(state.revision, [state.event]);
        if (url === "/api/memory/structured/c/k")
            return Response.json({
                revision: state.revision,
                events: [{ id: "e", title: state.event.title, status: state.event.status }],
                pages: [],
                threads: [],
                runs: [],
            });
        return fetch(url, init, options);
    });
    return state;
}

export const timelineViewButton = (view: "read" | "manage") =>
    [...target.querySelectorAll<HTMLButtonElement>("[data-memory-timeline] [data-segment-btn]")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.timeline.views[view],
    );
/** Timeline opens in Read on each mount; edits, repairs, badges and retracted events live in Manage. */
export async function chooseTimelineView(view: "read" | "manage") {
    const button = timelineViewButton(view);
    expect(button).toBeDefined();
    button!.click();
    await settle();
    expect(button!.getAttribute("aria-pressed")).toBe("true");
}

export function serveResponseAt(route: string, answer: () => Response | Promise<Response>) {
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url === route ? answer() : fetch(url, init, options),
    );
}

export function serveAdoptionContents() {
    const contents: StructuredMemoryContentsAnswer = {
        revision: revision(1),
        pages: [],
        trash: [],
        events: [],
        threads: [],
        facts: [],
        runs: [{ id: "failed", result: "failed" }],
        adoption: { adoptable: 1, declined: false, resettable: false },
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
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url === "/api/memory/structured/c/k" ? Promise.resolve(Response.json(contents)) : fetch(url, init, options),
    );
    return contents;
}

export function servePageTools() {
    const state = {
        revision: "before-tool",
        pages: [
            editablePage(),
            { ...editablePage(), id: "target", title: "The harbor" },
            { ...editablePage(), id: "scene", type: "scene" as const },
        ],
        trash: [] as MemoryPage[],
    };
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k")
            return Response.json({
                revision: state.revision,
                pages: state.pages.map(({ id, title, type }) => ({ id, title, type })),
                trash: state.trash.map(({ id, title }) => ({ id, title })),
                events: [],
                threads: [],
                runs: [],
            });
        if (url.includes("/records/pages/"))
            return Response.json({
                revision: state.revision,
                data: [...state.pages, ...state.trash].find(({ id }) => url.endsWith(`/${id}`)),
            });
        return fetch(url, init, options);
    });
    return state;
}

export function typePageField(selector: string, value: string) {
    const input = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    expect(input).not.toBeNull();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

export function serveUnsupported() {
    const state = servePageTools();
    const p = editablePage();
    p.sections = [
        { ...p.sections[0], unsupported: true },
        { ...p.sections[0], heading: "Rumor", body: "Unconfirmed rumor", unsupported: true },
        { ...p.sections[0], heading: "Safe", body: "Supported text" },
    ];
    state.pages = [
        p,
        { ...editablePage(), id: "clear" },
        { ...editablePage(), id: "q", sections: [{ ...p.sections[0] }] },
    ];
    state.trash = [{ ...p, id: "trash", trashedAt: 1 }];
    const events: StructuredMemoryContentsAnswer["events"] = [
        { id: "event", title: "Retracted turn", status: "retracted" },
        { id: "standing", title: "Standing turn", status: "active" },
    ];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url !== "/api/memory/structured/c/k") return fetch(url, init, options);
        const overBudgetSections = state.pages.reduce(
            (sum, page) =>
                sum +
                page.sections.filter((section) => memorySectionOverBudget(page.type, section.body, section.heading))
                    .length,
            0,
        );
        const overBudgetPages = state.pages
            .filter((page) =>
                page.sections.some((section) => memorySectionOverBudget(page.type, section.body, section.heading)),
            )
            .map(({ id }) => id);
        const contents: StructuredMemoryContentsAnswer = {
            revision: state.revision,
            pages: state.pages.map(({ id, title, type }) => ({ id, title, type })),
            trash: state.trash.map(({ id, title }) => ({ id, title })),
            events,
            threads: [],
            facts: [],
            runs: [],
            adoption: { adoptable: 0, declined: false, resettable: false },
            rebuild: null,
            recordedLanguage: null,
            health: {
                paused: false,
                lastRunFailed: false,
                storedStale: 0,
                pendingRepairs: 0,
                unsupportedSections: state.pages
                    .flatMap(({ sections }) => sections)
                    .filter(({ unsupported }) => unsupported).length,
                overBudgetSections,
            },
            unsupportedPages: state.pages
                .filter(({ sections }) => sections.some(({ unsupported }) => unsupported))
                .map(({ id }) => id),
            ...(overBudgetPages.length > 0 ? { overBudgetPages } : {}),
        };
        return Response.json(contents);
    });
    return state;
}

async function loadDiff() {
    await import("diff");
}

function preparePanel() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    io.authFetch.mockReset().mockImplementation(async (url, init) => {
        if (url === "/api/tokens/count")
            return Response.json({ counts: JSON.parse(init!.body as string).texts.map(() => 1) });
        if (url.includes("/coverage")) return Response.json(facts());
        if (url.includes("/runs")) return Response.json(logRound());
        if (url === chaptersRoute) return Response.json({ revision: facts().revision, chapters: [] });
        if (url === chapterCostRoute) return Response.json({ units: 0 });
        if (url.includes("/cost?")) return Response.json({ calls: 1, messages: 2, estimatedTokens: 1700 });
        throw new Error(`Unexpected request: ${url}`);
    });
    io.runServerJob.mockReset();
    vi.mocked(alertConfirm).mockReset();
    vi.mocked(alertError).mockClear();
    vi.mocked(alertToast).mockClear();
    io.downloadFile.mockReset().mockResolvedValue(undefined);
    resetMemoryTasks();
    followedJobs.set(new Map());
    install();
    hypaV3ModalOpen.set(true);
    target = document.createElement("div");
    document.body.append(target);
}

async function cleanUpPanel() {
    await unmountPanel();
    for (const release of releases.splice(0)) release();
    await settle();
    // Reinstalling the chat data leaves queued edits that can block hydration in the next test.
    forgetCharacter(ref.chaId);
    resetMemoryTasks();
    resetGenerationProgress();
    resetChatStatusForTests();
    followedJobs.set(new Map());
    hypaV3ModalOpen.set(false);
    target.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
}

export function setupStructuredMemoryPanel(handles: PanelIo) {
    io = handles;
    beforeAll(loadDiff);
    beforeEach(preparePanel);
    afterEach(cleanUpPanel);
}
