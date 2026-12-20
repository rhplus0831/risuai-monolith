import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { beforeEach, expect, it, vi } from "vitest";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { afterDraftBrowser, driveDraftIO, installScreenJournal } from "./tests/draftBrowser";
import type { ChatsControl } from "./tests/ChatsStub.svelte";

const io = vi.hoisted(() => ({
    rowClicks: [] as number[],
    rowSubmits: [] as number[],
    rendered: null as null | (() => Promise<void>),
    prepare: null as null | (() => Promise<void>),
    readProps: null as ChatsControl["readProps"],
    alertWait: vi.fn<typeof import("src/ts/alert").alertWait>(),
    alertClear: vi.fn<typeof import("src/ts/alert").alertClear>(),
    alertError: vi.fn<typeof import("src/ts/alert").alertError>(),
    alertNormal: vi.fn<typeof import("src/ts/alert").alertNormal>(),
    plan: vi.fn(),
    compose: vi.fn<typeof import("./screenshotExport").composeScreenshot>(),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertWait: io.alertWait,
        alertClear: io.alertClear,
        alertError: io.alertError,
        alertNormal: io.alertNormal,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);
vi.mock("src/ts/network/generationJobs", async () =>
    (await import("src/ts/network/tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => "this-tab",
    }),
);
// happy-dom has no layout or 2D context: the plan records the rows it is given and composing is the test's to settle.
vi.mock("./screenshotExport", async (original) => ({
    ...(await original<typeof import("./screenshotExport")>()),
    planScreenshotPages: (rows: Iterable<HTMLElement>) => {
        const list = [...rows];
        io.plan(list.map((row) => row.dataset.chatId));
        return [{ rows: list.map((row) => ({ row, y: 0, width: 1, height: 1, pixelRatio: 1 })), width: 1, height: 1 }];
    },
    composeScreenshot: io.compose,
}));
vi.mock("./screenshotCapture", () => ({
    SCREENSHOT_CAPTURE_OPTIONS: { includeQueryParams: true },
    prepareScreenshotCapture: async () => {
        await io.prepare?.();
        return async () => document.createElement("canvas");
    },
}));
vi.mock("./Chats.svelte", async () => {
    const stub = await import("./tests/ChatsStub.svelte");
    const control: ChatsControl = {
        followsLatest: () => false,
        scrollToLatestMessage: () => {},
        readProps: null,
        setHolding: null,
        rows: {
            clicked: (index) => io.rowClicks.push(index),
            submitted: (index) => io.rowSubmits.push(index),
            rendered: () => io.rendered?.() ?? Promise.resolve(),
        },
    };
    stub.setChatsControl(
        new Proxy(control, {
            set(target, key, value) {
                if (key === "readProps") io.readProps = value;
                return Reflect.set(target, key, value);
            },
        }),
    );
    return { default: stub.default };
});
// The greeting row: the capture waits for its render.
vi.doMock("./Chat.svelte", () => ({ default: () => ({ whenRendered: async () => {} }) }));
for (const child of [
    "./Suggestion.svelte",
    "./CreatorQuote.svelte",
    "./ContextMeter.svelte",
    "../UI/MainMenu.svelte",
    "../UI/RefusedDataBanner.svelte",
])
    vi.doMock(child, () => ({ default: () => {} }));

import { language } from "src/lang";
import { appendMessage, forgetCharacter, selectChat } from "src/ts/storage/chatStore.svelte";
import * as drafts from "src/ts/storage/draftJournal";
import { seedResources } from "src/ts/storage/resourceSync.svelte";
import { selectCharacter, selection } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { memoPanelOpen } from "src/ts/stores.svelte";

let journal: drafts.DraftJournal | undefined;
let target: HTMLElement;
let component: ReturnType<typeof mount> | undefined;

async function until(check: () => boolean) {
    // The first capture loads the image module through Vitest's runner, outside the fake clock.
    await vi.dynamicImportSettled();
    for (let step = 0; !check() && step < 2000; step++) {
        await vi.advanceTimersByTimeAsync(1);
        flushSync();
    }
    expect(check()).toBe(true);
}

function holdRows() {
    const started = deferred();
    const finish = deferred();
    io.rendered = () => {
        started.resolve();
        return finish.promise;
    };
    return { started: started.promise, release: finish.resolve };
}

const chat = (id: string, count: number) => ({
    id,
    name: id,
    message: Array.from({ length: count }, (_, index) => ({
        role: index % 2 ? ("char" as const) : ("user" as const),
        data: `${id} message ${index}`,
        chatId: `${id}-${index}`,
    })),
    note: "",
    localLore: [],
});

beforeEach(async () => {
    memoPanelOpen.set(false);
    journal = installScreenJournal(drafts);
    io.rowClicks.length = 0;
    io.rowSubmits.length = 0;
    io.rendered = null;
    io.prepare = null;
    io.plan.mockReset();
    io.compose.mockReset().mockResolvedValue(undefined);
    for (const alert of [io.alertWait, io.alertClear, io.alertError, io.alertNormal]) alert.mockReset();
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "Character",
                image: "",
                firstMessage: "",
                creatorNotes: "",
                alternateGreetings: [],
                globalLore: [],
                customscript: [],
                // `branch` reuses k's message ids, as a branch copy does.
                chats: [chat("k", 4), chat("other", 2), { ...chat("k", 8), id: "branch", name: "branch" }],
            },
        ],
        modules: [],
        plugins: [],
        theme: "classic",
        // A window smaller than the chat, so a selected capture has to grow it.
        chatLoadInitialPages: 2,
        chatLoadAdditionalPages: 1,
    });
    seedResources({ epoch: "11111111-2222-4333-8444-555555555555", kinds: {} });
    selectCharacter("c");
    selectChat("c", "k");
    selection.chatOpen = true;
    await driveDraftIO(journal.start());
    expect(journal.enabled, "The page has an open draft journal").toBe(true);
    const { default: DefaultChatScreen } = await import("./DefaultChatScreen.svelte");
    target = document.createElement("div");
    document.body.append(target);
    component = mount(DefaultChatScreen, { target });
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
});

afterDraftBrowser(async () => {
    memoPanelOpen.set(false);
    try {
        if (component) await unmount(component);
    } finally {
        component = undefined;
        if (journal) await driveDraftIO(journal.close());
        journal = undefined;
    }
    // Queued appends would block the next fixture's window reads under the same chat IDs.
    forgetCharacter("c");
    target?.remove();
    document.head.querySelectorAll("style").forEach((style) => {
        if (style.textContent?.includes(".screenshot-selecting")) style.remove();
    });
});

const click = (element: Element | null | undefined, init: MouseEventInit = {}) => {
    expect(element).toBeTruthy();
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    flushSync();
};
const bar = () => target.querySelector("[data-screenshot-selection-bar]");
const barButton = (label: string) =>
    [...(bar()?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.trim() === label);
const row = (index: number) => target.querySelector(`.risu-chat[data-chat-index="${index}"] .row-control`);
const scroller = () => target.querySelector<HTMLElement>(".default-chat-screen");
function pageOlder() {
    const element = scroller()!;
    Object.defineProperties(element, {
        scrollHeight: { value: 1000 },
        clientHeight: { value: 400 },
    });
    element.scrollTop = -550;
    element.dispatchEvent(new Event("scroll"));
    flushSync();
}
function appendReply() {
    appendMessage({ chaId: "c", chatId: "k" }, { role: "char", chatId: "k-new", data: "New reply" });
    flushSync();
}
function openSelection() {
    click(target.querySelector("svg.lucide-menu")?.closest("button"));
    const item = [...target.querySelectorAll("span")].find((node) => node.textContent === language.screenshot);
    click(item?.parentElement);
}

it("opens the memo panel from the menu item beside Screenshot", () => {
    click(target.querySelector("svg.lucide-menu")?.closest("button"));
    const item = [...target.querySelectorAll("span")].find(
        (node) => node.textContent === language.chatMemos.title,
    )?.parentElement;
    expect(item).toBeDefined();
    expect(item?.tagName).toBe("BUTTON");
    expect((item as HTMLButtonElement).type).toBe("button");
    expect(item?.previousElementSibling?.textContent?.trim()).toBe(language.screenshot);
    expect(get(memoPanelOpen)).toBe(false);
    click(item);
    expect(get(memoPanelOpen)).toBe(true);
    expect(item?.isConnected).toBe(false);
});

it("opens selection mode from the menu without capturing, and toggles rows without reaching their controls", () => {
    openSelection();
    expect(bar()).not.toBeNull();
    expect(scroller()?.classList.contains("screenshot-selecting")).toBe(true);
    expect(io.compose).not.toHaveBeenCalled();
    expect(barButton(language.screenshotCaptureSelected)?.disabled).toBe(true);

    click(row(2));
    expect(io.rowClicks).toEqual([]);
    expect(bar()?.textContent).toContain(language.screenshotSelectedCount(1));
    expect(barButton(language.screenshotCaptureSelected)?.disabled).toBe(false);
    expect(row(2)?.closest<HTMLElement>(".risu-chat")?.dataset.screenshotSelected).toBe("true");
    const injectedStyles = [...document.head.querySelectorAll("style")].filter((style) =>
        style.textContent?.includes('[data-chat-id="k-2"]'),
    );
    expect(injectedStyles).toEqual([]);

    click(row(2));
    expect(bar()?.textContent).toContain(language.screenshotSelectedCount(0));
    expect(row(2)?.closest<HTMLElement>(".risu-chat")?.dataset.screenshotSelected).toBeUndefined();

    click(barButton(language.cancel));
    expect(bar()).toBeNull();
    expect(scroller()?.classList.contains("screenshot-selecting")).toBe(false);
    click(row(2));
    expect(io.rowClicks).toEqual([2]);
});

it("selects the rows between the last plain click and a Shift click, or a tap in range mode", () => {
    openSelection();
    pageOlder();
    click(row(1));
    click(row(3), { shiftKey: true });
    expect(bar()?.textContent).toContain(language.screenshotSelectedCount(3));

    click(barButton(language.cancel));
    openSelection();
    click(barButton(language.screenshotRangeSelect));
    click(row(3));
    click(row(1));
    expect(bar()?.textContent).toContain(language.screenshotSelectedCount(3));
});

it("captures only the selected rows in a bounded capture window, then restores the window", async () => {
    const composing = deferred();
    const finish = deferred();
    io.compose.mockImplementation(() => {
        composing.resolve();
        return finish.promise;
    });
    pageOlder();
    const before = io.readProps!().loadPages;
    openSelection();
    click(row(1));
    click(row(3));
    appendReply();
    expect(row(1)).toBeNull();

    click(barButton(language.screenshotCaptureSelected));
    expect(bar()).toBeNull();
    expect(scroller()?.classList.contains("screenshot-selecting")).toBe(false);
    await composing.promise;
    expect(io.compose).toHaveBeenCalledOnce();
    // Newest first, in DOM order.
    expect(io.plan).toHaveBeenCalledWith(["k-3", "k-1"]);
    expect(row(0)).toBeNull();
    expect(io.readProps!().capture).toBe(true);
    expect(io.readProps!().loadPages).toBe(4);

    // Scroll restoration follows the window update in the capture's cleanup.
    const restored = deferred();
    vi.spyOn(scroller()!, "scrollTop", "set").mockImplementation(() => restored.resolve());
    finish.resolve();
    await restored.promise;
    flushSync();
    expect(io.alertNormal).toHaveBeenCalledExactlyOnceWith(language.screenshotSaved);
    expect(io.readProps!().capture).toBe(false);
    expect(io.readProps!().loadPages).toBe(before);
    expect(row(1)).toBeNull();
});

it("restores a detached window by its last message after capturing the fully loaded chat", async () => {
    const store = await import("src/ts/storage/chatStore.svelte");
    const read = vi.spyOn(await import("src/ts/storage/resourceClient"), "readRefs");
    const epoch = "11111111-2222-4333-8444-555555555555";
    const revision = `${epoch}:1:1`;
    const ref = { chaId: "c", chatId: "k" };
    const body = { characterId: "c", id: "k", revision, trashedAt: null };
    const full = chat("k", 4);
    store.seedChats(
        [{ characterId: "c", id: "k", revision }],
        [{ characterId: "c", ids: ["k", "other", "branch"], revision }],
    );
    read.mockResolvedValueOnce({
        epoch,
        items: [],
        chatWindows: [
            {
                ...body,
                data: { ...full, message: full.message.slice(1, 3) },
                totalMessages: 4,
                startIndex: 1,
                hasOlder: true,
                hasNewer: true,
                omittedMeta: [],
                memoCount: 0,
                oocCount: 0,
            },
        ],
    });
    expect(await driveDraftIO(store.loadChatWindow(ref, { startIndex: 1, limit: 2 }))).toBe(true);
    flushSync();
    expect(io.readProps!().messages.at(-1)?.chatId).toBe("k-2");
    read.mockResolvedValueOnce({ epoch, items: [], chats: [{ ...body, data: full }] });
    scroller()!.scrollTop = -73;
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.alertNormal.mock.calls.length > 0 && !io.readProps!().capture);
    expect(io.plan).toHaveBeenCalledWith(["k-3", "k-2", "k-1", "k-0"]);
    expect(row(2)?.textContent).toBe("k message 2");
    expect(row(3)).toBeNull();
    expect(scroller()!.scrollTop).toBe(-73);
});

it("shows translated screenshot progress and errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    io.compose.mockImplementationOnce(async ({ onProgress }) => {
        onProgress?.(1, 4);
        throw new Error("Capture failed");
    });
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.alertError.mock.calls.length === 1);
    expect(io.alertWait.mock.calls.map(([message]) => message)).toEqual([
        language.screenshotCapturing,
        `${language.screenshotCapturing} 1/4`,
    ]);
    expect(io.alertError).toHaveBeenCalledWith(language.screenshotFailed);
});

it("captures every row from the bar's Capture all", async () => {
    openSelection();
    click(row(2));
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.compose.mock.calls.length === 1);
    expect(io.plan).toHaveBeenCalledWith(["k-3", "k-2", "k-1", "k-0"]);
});

it("ends selection mode when the reader opens another chat", async () => {
    openSelection();
    click(row(2));
    selectChat("c", "other");
    await until(() => target.querySelector('.risu-chat[data-chat-id="other-0"]') !== null);
    expect(bar()).toBeNull();
    expect(scroller()?.classList.contains("screenshot-selecting")).toBe(false);
});

it("clears its own wait without an error when the wait's Cancel stops the capture", async () => {
    // Installs the status as the real helper does, so the screen can clear exactly the one it showed.
    io.alertWait.mockImplementation((msg, onInstall, onCancel) => onInstall?.({ type: "wait", msg, onCancel }));
    io.compose.mockImplementation(
        ({ signal }) =>
            new Promise<void>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))),
    );
    const before = io.readProps!().loadPages;
    openSelection();
    click(row(2));
    appendReply();
    click(barButton(language.screenshotCaptureSelected));
    await until(() => io.compose.mock.calls.length === 1);

    const cancel = io.alertWait.mock.calls.at(-1)![2];
    expect(cancel).toBeTypeOf("function");
    cancel!();
    expect(io.alertWait.mock.calls.at(-1)![0]).toBe(language.screenshotCancelling);
    expect(io.alertWait.mock.calls.at(-1)![2]).toBeUndefined();
    await until(() => io.alertClear.mock.calls.length === 1);
    expect(io.alertClear).toHaveBeenCalledWith(expect.objectContaining({ msg: language.screenshotCancelling }));
    expect(io.alertError).not.toHaveBeenCalled();
    expect(io.alertNormal).not.toHaveBeenCalled();
    expect(io.readProps!().loadPages).toBe(before);
});

it("captures nothing of the next chat when the reader leaves the chat while its rows render", async () => {
    const paint = holdRows();
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await paint.started;
    selectChat("c", "other");
    await until(() => target.querySelector('.risu-chat[data-chat-id="other-0"]') !== null);
    paint.release();
    await until(() => io.alertClear.mock.calls.length === 1);
    expect(io.compose).not.toHaveBeenCalled();
    expect(io.plan).not.toHaveBeenCalled();
    expect(io.alertNormal).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
    expect(io.readProps!().capture).toBe(false);
});

it("grows a selected capture's window when a reply is appended while its rows render", async () => {
    const paint = holdRows();
    openSelection();
    click(row(2));
    click(barButton(language.screenshotCaptureSelected));
    await paint.started;
    // Appending would evict the oldest mounted row, k-2, from a two-row window.
    appendReply();
    paint.release();
    await until(() => io.compose.mock.calls.length === 1);
    expect(io.plan).toHaveBeenCalledWith(["k-2"]);
});

it("settles a cancel while font preparation is still pending", async () => {
    const fonts = deferred();
    io.prepare = () => fonts.promise;
    io.alertWait.mockImplementation((msg, onInstall, onCancel) => onInstall?.({ type: "wait", msg, onCancel }));
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.plan.mock.calls.length === 1);
    io.alertWait.mock.calls.at(-1)![2]!();
    await until(() => io.alertClear.mock.calls.length === 1);
    expect(io.compose).not.toHaveBeenCalled();
    expect(io.readProps!().capture).toBe(false);
    expect(Number.isFinite(io.readProps!().loadPages)).toBe(true);
    fonts.resolve();
});

it("keeps a focused row form from submitting in selection mode", () => {
    openSelection();
    const form = target.querySelector<HTMLFormElement>('.risu-chat[data-chat-index="2"] .row-form')!;
    form.requestSubmit();
    flushSync();
    expect(io.rowSubmits).toEqual([]);
    click(barButton(language.cancel));
    form.requestSubmit();
    expect(io.rowSubmits).toEqual([2]);
});

it("opens no selection and starts no second capture while a screenshot runs", async () => {
    const paint = holdRows();
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await paint.started;
    openSelection();
    expect(bar()).toBeNull();
    paint.release();
    await until(() => io.compose.mock.calls.length === 1);
    await until(() => io.alertNormal.mock.calls.length === 1);
    expect(io.compose).toHaveBeenCalledOnce();
});

it("leaves the next chat's window alone when a selected capture is aborted by opening it", async () => {
    const paint = holdRows();
    openSelection();
    click(row(2));
    click(barButton(language.screenshotCaptureSelected));
    await paint.started;
    selectChat("c", "branch");
    await until(() => target.querySelector('.risu-chat[data-chat-index="7"]') !== null);
    await until(() => io.alertClear.mock.calls.length === 1);
    // The branch reuses k-2, but only its two newest rows should be mounted.
    expect(row(2)).toBeNull();
    expect(io.readProps!().loadPages).toBe(2);
    paint.release();
});

it("keeps asset fetches signed until a canceled capture's font preparation settles", async () => {
    const fonts = deferred();
    io.prepare = () => fonts.promise;
    const unsigned = globalThis.fetch;
    io.alertWait.mockImplementation((msg, onInstall, onCancel) => onInstall?.({ type: "wait", msg, onCancel }));
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.plan.mock.calls.length === 1);
    expect(globalThis.fetch).not.toBe(unsigned);
    io.alertWait.mock.calls.at(-1)![2]!();
    await until(() => io.alertClear.mock.calls.length === 1);
    expect(globalThis.fetch).not.toBe(unsigned);
    fonts.resolve();
    await until(() => globalThis.fetch === unsigned);
});

it("stops signing asset fetches a minute after a cancel when font preparation never settles", async () => {
    const fonts = deferred();
    io.prepare = () => fonts.promise;
    const unsigned = globalThis.fetch;
    io.alertWait.mockImplementation((msg, onInstall, onCancel) => onInstall?.({ type: "wait", msg, onCancel }));
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => io.plan.mock.calls.length === 1);
    io.alertWait.mock.calls.at(-1)![2]!();
    await until(() => io.alertClear.mock.calls.length === 1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(globalThis.fetch).not.toBe(unsigned);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(globalThis.fetch).toBe(unsigned);
    fonts.resolve();
});

it("captures nothing when the screen is destroyed while its rows render", async () => {
    const paint = holdRows();
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await paint.started;
    await unmount(component!);
    component = undefined;
    paint.release();
    await until(() => io.alertClear.mock.calls.length === 1);
    expect(io.plan).not.toHaveBeenCalled();
    expect(io.compose).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
});

/** Holds the capture's full-history load; what it answers, and when, is the test's to decide. */
async function holdFullLoad() {
    const store = await import("src/ts/storage/chatStore.svelte");
    const load = deferred<Awaited<ReturnType<typeof store.ensureFullChatLoaded>>>();
    const ensure = vi.spyOn(store, "ensureFullChatLoaded").mockReturnValue(load.promise);
    return { ensure, full: store.findChat({ chaId: "c", chatId: "k" }), resolve: load.resolve };
}

it.each([
    { phase: "the full history loads", how: "opens another chat" },
    { phase: "the full history loads", how: "cancels" },
    { phase: "the last page is composed", how: "opens another chat" },
    { phase: "the last page is composed", how: "cancels" },
])("reports nothing saved and keeps the window bounded when the reader $how as $phase", async ({ phase, how }) => {
    io.alertWait.mockImplementation((msg, onInstall, onCancel) => onInstall?.({ type: "wait", msg, onCancel }));
    const loading = phase === "the full history loads";
    const load = loading ? await holdFullLoad() : null;
    const composed = deferred();
    io.compose.mockReturnValue(composed.promise);
    openSelection();
    click(barButton(language.screenshotCaptureAll));
    await until(() => (load ? load.ensure : io.compose).mock.calls.length === 1);

    // A capture that goes on mounts the whole transcript before it stops, even when it then restores the window.
    const mountedRows = new Set<string | undefined>();
    const observer = new MutationObserver((records) => {
        for (const { addedNodes } of records)
            for (const node of addedNodes)
                if (node instanceof HTMLElement)
                    for (const row of [node, ...node.querySelectorAll<HTMLElement>(".risu-chat")])
                        if (row.matches(".risu-chat[data-chat-id]")) mountedRows.add(row.dataset.chatId);
    });
    observer.observe(target, { childList: true, subtree: true });
    // Svelte flushes a chat switch, and with it the effect that aborts the capture, in a microtask. Hold that
    // back so the capture always resumes between the switch and its flush.
    const flushes: VoidFunction[] = [];
    const scheduling = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((flush) => void flushes.push(flush));
    if (how === "cancels") io.alertWait.mock.calls.at(-1)![2]!();
    else selectChat("c", "branch");
    load?.resolve(load.full);
    composed.resolve();
    await vi.advanceTimersByTimeAsync(0);
    scheduling.mockRestore();
    for (const flush of flushes) flush();
    await until(() => io.alertClear.mock.calls.length === 1 && !io.readProps!().capture);

    expect(io.alertClear).toHaveBeenCalledWith(
        expect.objectContaining({
            msg: how === "cancels" ? language.screenshotCancelling : language.screenshotCapturing,
        }),
    );
    expect(io.alertNormal).not.toHaveBeenCalled();
    expect(io.alertError).not.toHaveBeenCalled();
    expect(io.compose).toHaveBeenCalledTimes(loading ? 0 : 1);
    expect(io.readProps!()).toMatchObject({ loadPages: 2, windowEnd: null });
    const shown = [...target.querySelectorAll<HTMLElement>(".risu-chat[data-chat-id]")];
    expect(shown.map((row) => row.dataset.chatId)).toEqual(how === "cancels" ? ["k-3", "k-2"] : ["k-7", "k-6"]);
    expect(mountedRows).toEqual(new Set(how === "cancels" ? [] : ["k-7", "k-6"]));
    observer.disconnect();
});

it.each(["the load finds no chat", "the character's chats are replaced"])(
    "fails without a partial transcript when the open chat cannot be loaded in full because %s",
    async (reason) => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const load = await holdFullLoad();
        openSelection();
        click(barButton(language.screenshotCaptureAll));
        await until(() => load.ensure.mock.calls.length === 1);
        if (reason === "the load finds no chat") {
            load.resolve(undefined);
        } else {
            const { assembleChats } = await import("src/ts/storage/chatStore.svelte");
            assembleChats(
                [{ chaId: "c" }],
                [{ characterId: "c", id: "k", revision: "r2", data: chat("k", 1), trashedAt: null }],
                [{ characterId: "c", ids: ["k"], revision: "o2" }],
            );
            load.resolve(load.full);
        }
        await until(() => io.alertError.mock.calls.length + io.alertNormal.mock.calls.length > 0);
        await until(() => !io.readProps!().capture);
        // The error takes the place of the wait.
        expect(io.alertError).toHaveBeenCalledExactlyOnceWith(language.screenshotFailed);
        expect(io.alertNormal).not.toHaveBeenCalled();
        expect(io.plan).not.toHaveBeenCalled();
        expect(io.compose).not.toHaveBeenCalled();
        expect(io.readProps!().loadPages).toBe(2);
    },
);
