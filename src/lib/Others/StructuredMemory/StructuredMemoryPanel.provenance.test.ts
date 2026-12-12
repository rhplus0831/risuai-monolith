// @vitest-environment happy-dom
import { flushSync, mount } from "svelte";
import { fromStore, get, writable } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { language } from "src/lang";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { findChat, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { hypaV3ModalOpen } from "src/ts/stores.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { alertConfirm, alertError, alertSelect, alertToast } from "src/ts/alert";
import { pendingMessageJump } from "src/ts/messageSearch.svelte";
import {
    memoryGreetingHash,
    memoryMessageHash,
    memoryPagesFoldedPreference,
    memoryPagesOrderPreference,
    memoryPagesSession,
    requestMemoryPanelTarget,
    type MemoryPanelTarget,
} from "src/ts/process/structuredMemory.svelte";
import { STRUCTURED_MEMORY_LIMITS, type MemoryPage } from "../../../../shared/structuredMemory.ts";
import PagesTab from "./PagesTab.svelte";
import {
    changeSelect,
    choosePageView,
    chooseTab,
    chooseThreadFilter,
    click,
    deferred,
    open,
    press,
    query,
    reads,
    ref,
    releases,
    sentEdits,
    serveMemory,
    serveUnsupported,
    settle,
    setupStructuredMemoryPanel,
    target,
    trackPanelMount,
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

beforeEach(() => {
    memoryPagesSession.compactDraftAcknowledged = false;
    vi.mocked(alertSelect).mockReset().mockResolvedValue("0");
    memoryPagesFoldedPreference.set("");
    memoryPagesOrderPreference.set("used");
});
afterEach(() => {
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    memoryPagesFoldedPreference.set("");
    memoryPagesOrderPreference.set("used");
});

const unsupportedButton = () =>
    [...target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")].find((button) =>
        button.textContent?.startsWith(language.structuredMemory.panel.unsupported),
    );
async function chooseUnsupported() {
    const toggle = query("[data-memory-panel-tools]");
    if (toggle && toggle.getAttribute("aria-pressed") !== "true") {
        toggle.click();
        await settle();
    }
    expect(unsupportedButton()).toBeDefined();
    unsupportedButton()!.click();
    await settle();
    expect(query('[data-memory-panel="unsupported"]')).not.toBeNull();
}
const preserveCheckbox = () =>
    target.querySelector<HTMLInputElement>(`input[alt="${language.structuredMemory.pages.unsupported.preserve}"]`)!;

it("sends one page change with the copy revision and uses each successful answer for the next edit", async () => {
    const state = serveMemory();
    const fetch = io.authFetch.getMockImplementation()!;
    const corrected = {
        ...state.page,
        sections: [{ ...state.page.sections[0], body: "Corrected memory", userCorrected: true }],
    };
    const unlocked = { ...corrected, sections: [{ ...corrected.sections[0], locked: false }] };
    const hidden = { ...unlocked, contextMode: "never" };
    const answers = [corrected, unlocked, hidden, { ...hidden, grade: 3, gradeByUser: true }, hidden];
    let index = 0;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/edits")
            ? Promise.resolve(Response.json({ revision: `saved-${++index}`, kind: "pages", data: answers[index - 1] }))
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("pages");
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-page]")].map((row) => row.dataset.memoryPage),
    ).toEqual(["scene", "p"]);
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("manage");
    expect(query("[data-memory-page-mode]")).toBeNull();
    click('[data-memory-page="p"]');
    await settle();
    press("[data-memory-section-edit]");
    typeSection(" \n");
    expect(query("[data-memory-section-save]")!.closest("button")!.disabled).toBe(true);
    typeSection("x".repeat(STRUCTURED_MEMORY_LIMITS.sectionBodyChars + 1));
    expect(query("[data-memory-section-save]")!.closest("button")!.disabled).toBe(true);
    typeSection("Corrected memory");
    press("[data-memory-section-save]");
    await settle();
    expect(query("textarea")).toBeNull();
    expect(query("[data-memory-section-body]")?.textContent).toBe("Corrected memory");
    click('[data-memory-section] input[type="checkbox"]');
    await settle();
    changeSelect("[data-memory-page-mode]", "never");
    await settle();
    changeSelect("[data-memory-page-grade]", "3");
    await settle();
    changeSelect("[data-memory-page-grade]", "");
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: "read-revision",
            edit: { kind: "section", pageId: "p", heading: "Facts", body: "Corrected memory" },
        },
        { revision: "saved-1", edit: { kind: "sectionLock", pageId: "p", heading: "Facts", locked: false } },
        { revision: "saved-2", edit: { kind: "page", pageId: "p", contextMode: "never" } },
        { revision: "saved-3", edit: { kind: "page", pageId: "p", grade: 3 } },
        { revision: "saved-4", edit: { kind: "page", pageId: "p", grade: null } },
    ]);
});

it("releases a corrected section from its badge only after the person confirms", async () => {
    const state = serveMemory();
    state.page.sections[0].userCorrected = true;
    const { userCorrected, ...released } = state.page.sections[0];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/edits")
            ? Promise.resolve(
                  Response.json({ revision: "released", kind: "pages", data: { ...state.page, sections: [released] } }),
              )
            : fetch(url, init, options),
    );
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    const badge = '[data-memory-flag="userCorrected"]';
    expect(query(badge)?.textContent?.trim()).toBe(language.structuredMemory.pages.flags.userCorrected);
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press(badge);
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(
        language.structuredMemory.pages.releaseConfirm(language.structuredMemory.pages.headings.Facts ?? "Facts"),
    );
    expect(sentEdits()).toEqual([]);
    expect(query(badge)).not.toBeNull();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press(badge);
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "read-revision", edit: { kind: "sectionRelease", pageId: "p", heading: "Facts" } },
    ]);
    expect(query(badge)).toBeNull();
    expect(query("[data-memory-section-body]")?.textContent).toBe("Original memory");
});

it.each(["pages", "threads"] as const)(
    "undoes a refused %s edit, gives notice, rereads and retains the next successful revision",
    async (tab) => {
        const state = serveMemory();
        const refusal = deferred<Response>();
        const reread = deferred<Response>();
        const fetch = io.authFetch.getMockImplementation()!;
        let holdingRead = false;
        let edits = 0;
        io.authFetch.mockImplementation((url, init, options) => {
            if (url.endsWith("/edits")) {
                edits++;
                if (edits === 1) return refusal.promise;
                return Promise.resolve(
                    Response.json({
                        revision: "success-revision",
                        kind: tab,
                        data:
                            tab === "pages"
                                ? { ...state.page, contextMode: edits === 2 ? "never" : "auto" }
                                : { ...state.thread, state: edits === 2 ? "open" : "done", closedBy: undefined },
                    }),
                );
            }
            if (
                holdingRead &&
                (tab === "pages" ? url.endsWith("/records/pages/p") : url === "/api/memory/structured/c/k")
            )
                return reread.promise;
            return fetch(url, init, options);
        });
        await open();
        await chooseTab(tab);
        if (tab === "pages") {
            click('[data-memory-page="p"]');
            await settle();
            await choosePageView("manage");
        } else {
            // All keeps the done thread listed across its move to open and back.
            await chooseThreadFilter("all");
            click("[data-memory-thread] button");
            await settle();
        }
        const selector = tab === "pages" ? "[data-memory-page-mode]" : "[data-memory-thread-state]";
        const value = () => target.querySelector<HTMLSelectElement>(selector)!.value;
        const before = tab === "pages" ? "auto" : "done";
        const attempted = tab === "pages" ? "never" : "open";
        changeSelect(selector, attempted);
        expect(value()).toBe(attempted);
        expect(target.querySelector<HTMLSelectElement>(selector)!.disabled).toBe(true);
        holdingRead = true;
        const reason = tab === "pages" ? "changed" : "fenced";
        refusal.resolve(Response.json({ reason, revision: "newer" }, { status: 409 }));
        await settle();
        expect(value()).toBe(before);
        expect(alertError).toHaveBeenCalledWith(language.structuredMemory.panel.readRefused[reason]);
        expect(
            io.authFetch.mock.calls.filter(([url]) =>
                tab === "pages" ? url.endsWith("/records/pages/p") : url === "/api/memory/structured/c/k",
            ).length,
        ).toBeGreaterThanOrEqual(2);
        reread.resolve(
            Response.json(
                tab === "pages"
                    ? { revision: "reread-revision", data: state.page }
                    : {
                          revision: "reread-revision",
                          pages: [],
                          events: [],
                          runs: [],
                          threads: [{ ...state.thread, bytes: 100 }],
                      },
            ),
        );
        await settle();
        changeSelect(selector, attempted);
        await settle();
        expect(value()).toBe(attempted);
        changeSelect(selector, before);
        await settle();
        const edit = (value: string) =>
            tab === "pages"
                ? { kind: "page", pageId: "p", contextMode: value }
                : { kind: "thread", threadId: "t", state: value, reminder: { from: "a1" } };
        expect(sentEdits()).toEqual([
            { revision: "read-revision", edit: edit(attempted) },
            { revision: "reread-revision", edit: edit(attempted) },
            { revision: "success-revision", edit: edit(before) },
        ]);
    },
);

it("keeps a section draft selectable through the writer fence and saves the same text after release", async () => {
    const state = serveMemory();
    const answer = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/edits") ? answer.promise : fetch(url, init, options),
    );
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-section-edit]");
    const text = "My pending section revision";
    typeSection(text);
    const field = () => target.querySelector("textarea")!;
    const save = () => query("[data-memory-section-save]")!.closest("button")!;
    expect(field().readOnly).toBe(false);
    expect(save().disabled).toBe(false);

    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect.soft(field().readOnly).toBe(true);
    field().select();
    expect(field().value.slice(field().selectionStart, field().selectionEnd)).toBe(text);
    expect(save().disabled).toBe(true);
    save().click();
    await settle();
    expect(sentEdits()).toEqual([]);

    release();
    await settle();
    expect(field().readOnly).toBe(false);
    expect(field().value).toBe(text);
    expect(save().disabled).toBe(false);
    save().click();
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "read-revision", edit: { kind: "section", pageId: "p", heading: "Facts", body: text } },
    ]);
    expect.soft(field().readOnly, "pending save").toBe(true);
    answer.resolve(
        Response.json({
            revision: "saved-revision",
            kind: "pages",
            data: { ...state.page, sections: [{ ...state.page.sections[0], body: text }] },
        }),
    );
    await settle();
    expect(query("[data-memory-section-body]")?.textContent).toBe(text);
});

it("preserves an overtaken section draft as conflicted with a changed notice when the writer fence falls", async () => {
    const state = serveMemory();
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-section-edit]");
    typeSection("My unsaved draft");
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(target.querySelector("textarea")!.value).toBe("My unsaved draft");
    expect(query("[data-memory-section-save]")!.closest("button")!.disabled).toBe(true);
    state.revision = "writer-revision";
    state.page = { ...state.page, sections: [{ ...state.page.sections[0], body: "New writer text" }] };
    release();
    await settle();
    expect(query("textarea")).toBeNull();
    expect(query("[data-memory-section-body]")?.textContent).toBe("New writer text");
    expect(editorDrafts.records).toMatchObject([{ value: "My unsaved draft", state: "conflicted" }]);
    expect(editorDrafts.records).toHaveLength(1);
    expect(alertError).toHaveBeenCalledWith(language.structuredMemory.panel.readRefused.changed);
    expect(sentEdits()).toEqual([]);
});

it("opens a requested page history diff, scrolls only that jump, and reverts from history", async () => {
    const state = serveMemory();
    const before = { body: "Earlier memory", provenance: ["old"], sources: [] };
    state.page.history = [
        { id: "writer-change", heading: "Facts", kind: "change", eventId: "event", highlighted: true, before, at: 1 },
    ];
    const scrolls: HTMLElement[] = [];
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
        scrolls.push(this);
    });
    releases.push(() => scroll.mockRestore());
    requestMemoryPanelTarget(ref, { tab: "pages", id: "p", historyId: "writer-change" });
    await open();
    const row = '[data-memory-history-id="writer-change"]';
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query(`${row} [data-memory-history-diff]`)?.textContent).toContain("Earlier");
    expect(query(`${row} [data-memory-history-diff]`)?.textContent).toContain("Original");
    expect(scrolls).toEqual([query(row)]);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    scroll.mockClear();
    click(`${row} button[aria-expanded]`);
    await settle();
    click(`${row} button[aria-expanded]`);
    await settle();
    expect(query(`${row} [data-memory-history-diff]`)).not.toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/revert")) return fetch(url, init, options);
        state.page = {
            ...state.page,
            sections: [{ ...state.page.sections[0], ...before }],
            history: [
                { ...state.page.history[0], revertedBy: "user" },
                {
                    id: "undo",
                    heading: "Facts",
                    kind: "revert",
                    highlighted: false,
                    at: 2,
                    before: { body: "Original memory", provenance: ["event"], sources: [] },
                },
            ],
        };
        state.revision = "reverted-revision";
        return Response.json({ revision: state.revision, data: state.page, reverted: true, laterEvents: 1 });
    });
    press(`${row} [data-memory-history-revert]`);
    await settle();
    expect(reads("revert").map(([, init]) => JSON.parse(init!.body as string))).toEqual([
        { revision: "read-revision", pageId: "p", historyId: "writer-change" },
    ]);
    expect(query(`${row} [data-memory-history-reverted]`)).not.toBeNull();
    expect(query(`${row} [data-memory-history-revert]`)).toBeNull();
    expect(query('[data-memory-history-id="undo"] [data-memory-history-revert]')).toBeNull();
    expect(alertToast).toHaveBeenLastCalledWith(language.structuredMemory.revert.done(1));
});

it("scrolls the requested history row exactly once after delayed contents render", async () => {
    const state = serveMemory();
    state.page.history = [
        {
            id: "writer-change",
            heading: "Facts",
            kind: "change",
            highlighted: true,
            before: { body: "Earlier memory", provenance: [], sources: [] },
            at: 1,
        },
    ];
    const contents = deferred<void>();
    releases.push(() => contents.resolve());
    const fetch = io.authFetch.getMockImplementation()!;
    let recordAnswered = false;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") await contents.promise;
        const answer = await fetch(url, init, options);
        if (url.endsWith("/records/pages/p")) recordAnswered = true;
        return answer;
    });
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    releases.push(() => scroll.mockRestore());
    requestMemoryPanelTarget(ref, { tab: "pages", id: "p", historyId: "writer-change" });
    await open();
    expect(recordAnswered).toBe(true);
    expect(query("[data-memory-page-detail]")).toBeNull();
    expect(scroll).not.toHaveBeenCalled();

    contents.resolve();
    await settle();
    const row = query('[data-memory-history-id="writer-change"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
    expect(row!.querySelector("[data-memory-history-diff]")?.textContent).toContain("Earlier");
    expect(row!.querySelector("[data-memory-history-diff]")?.textContent).toContain("Original");
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scroll.mock.contexts).toEqual([row]);
    await settle();
    expect(scroll).toHaveBeenCalledTimes(1);
});

it("cancels a pending history scroll when a new target omits the history entry", async () => {
    const state = serveMemory();
    state.page.history = [
        {
            id: "writer-change",
            heading: "Facts",
            kind: "change",
            highlighted: true,
            before: { body: "Earlier memory", provenance: [], sources: [] },
            at: 1,
        },
    ];
    const contents = deferred<void>();
    releases.push(() => contents.resolve());
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") await contents.promise;
        return fetch(url, init, options);
    });
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    releases.push(() => scroll.mockRestore());
    const focus = fromStore(writable<MemoryPanelTarget>({ tab: "pages", id: "p", historyId: "writer-change" }));
    trackPanelMount(
        mount(PagesTab, {
            target,
            props: {
                chatRef: ref,
                transcriptComplete: true,
                readOnly: false,
                refresh: 0,
                get focus() {
                    return focus.current;
                },
                open: vi.fn(),
                jump: vi.fn(),
            },
        }),
    );
    await settle();
    expect(query("[data-memory-page-detail]")).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    focus.current = { tab: "pages", id: "p" };
    await settle();

    contents.resolve();
    await settle();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-history-id="writer-change"] [data-memory-history-diff]')).not.toBeNull();
    expect(scroll).not.toHaveBeenCalled();
});

it("filters missing evidence, keeps with the tab preference, advances pages and retains the resolved tab until leaving it", async () => {
    const state = serveUnsupported();
    const fetch = io.authFetch.getMockImplementation()!;
    let saved = 0;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        const { edit } = JSON.parse(init!.body as string);
        const p = state.pages.find(({ id }) => id === edit.pageId)!;
        const section = p.sections.find(({ heading }) => heading === edit.heading)!;
        delete section.unsupported;
        section.provenance = [];
        if (edit.preserve) section.userCorrected = true;
        state.revision = `kept-${++saved}`;
        return Response.json({ revision: state.revision, kind: "pages", data: p });
    });
    await open();
    expect(query("[data-memory-panel-tools]")?.textContent?.trim()).toBe(
        `${language.structuredMemory.panel.tools} (3)`,
    );
    await chooseUnsupported();
    const labels = [...target.querySelectorAll("[data-segment-btn]")].map((button) => button.textContent?.trim());
    expect(labels).toContain(`${language.structuredMemory.panel.unsupported} (3)`);
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-page]")].map(({ dataset }) => dataset.memoryPage),
    ).toEqual(["p", "q"]);
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-section]")].map(({ dataset }) => dataset.memorySection),
    ).toEqual(["Facts", "Rumor"]);
    expect(query("[data-memory-trash-group]")).toBeNull();
    expect(query("[data-memory-import]")).toBeNull();
    expect(
        target.querySelectorAll(`input[alt="${language.structuredMemory.pages.unsupported.preserve}"]`),
    ).toHaveLength(1);
    expect(preserveCheckbox().checked).toBe(true);
    press('[data-memory-section="Facts"] [data-memory-section-keep]');
    await settle();
    expect(unsupportedButton()?.textContent).toContain("(2)");
    preserveCheckbox().click();
    flushSync();
    press('[data-memory-section="Rumor"] [data-memory-section-keep]');
    await settle();
    expect(query('[data-memory-page="q"]')?.getAttribute("aria-current")).toBe("true");
    expect(preserveCheckbox().checked).toBe(false);
    press("[data-memory-section-keep]");
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "before-tool", edit: { kind: "sectionKeep", pageId: "p", heading: "Facts", preserve: true } },
        { revision: "kept-1", edit: { kind: "sectionKeep", pageId: "p", heading: "Rumor", preserve: false } },
        { revision: "kept-2", edit: { kind: "sectionKeep", pageId: "q", heading: "Facts", preserve: false } },
    ]);
    expect(unsupportedButton()).toBeDefined();
    expect(unsupportedButton()?.textContent).toContain("(0)");
    expect(query("[data-memory-unsupported-resolved]")?.textContent).toBe(
        language.structuredMemory.pages.unsupported.resolved,
    );
    expect(query("[data-memory-import]")).toBeNull();
    await chooseTab("pages");
    expect(unsupportedButton()).toBeUndefined();
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-page]")].map(({ dataset }) => dataset.memoryPage),
    ).toEqual(["p", "clear", "q"]);
    expect(query('[data-memory-trash-page="trash"]')).not.toBeNull();
    click('[data-memory-page="p"]');
    await settle();
    expect(target.querySelectorAll("[data-memory-section]")).toHaveLength(3);
    expect(query("[data-memory-section-keep]")).toBeNull();
    expect(query("[data-memory-section-revert]")).toBeNull();
    expect(query("[data-memory-keep-all]")).toBeNull();
    expect(preserveCheckbox()).toBeNull();
});

it("offers a section revert only for its newest standing revertable writer change from a retracted or removed event", async () => {
    const state = serveUnsupported();
    const p = state.pages[0];
    const headings = ["Writer", "Person", "Active", "Reverted", "Compacted", "Orphan compact", "Removed"];
    p.sections = headings.map((heading) => ({ ...p.sections[0], heading }));
    const entry = (id: string, heading: string, eventId = "event"): MemoryPage["history"][number] => ({
        id,
        heading,
        eventId,
        kind: "change",
        highlighted: false,
        at: 1,
        before: { body: "Before the turn", provenance: ["standing"], sources: [] },
    });
    p.history = [
        entry("writer", "Writer"),
        { ...entry("undone-later", "Writer", "standing"), revertedBy: "user" },
        { ...entry("person-revert", "Writer"), kind: "revert" },
        entry("old-writer", "Person"),
        { ...entry("person", "Person"), kind: "edit", eventId: undefined },
        entry("old-active", "Active"),
        entry("active", "Active", "standing"),
        { ...entry("reverted", "Reverted"), revertedBy: "user" },
        entry("compact-patch", "Compacted"),
        { ...entry("compact", "Compacted"), kind: "compact" },
        { ...entry("orphan", "Orphan compact"), kind: "compact" },
        // A person deleted this retracted event: the flagged section's change is as unsupported as before.
        entry("removed", "Removed", "deleted-since"),
    ];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/revert")) return fetch(url, init, options);
        state.revision = "reverted";
        p.sections[0] = { ...p.sections[0], body: "Before the turn", provenance: ["standing"], unsupported: false };
        return Response.json({ revision: state.revision, data: p, reverted: true, laterEvents: 0 });
    });
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-section-revert]")).toBeNull();
    expect(query("[data-memory-section-keep]")).toBeNull();
    await chooseUnsupported();
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-section-revert]")].map(
            (button) => button.closest<HTMLElement>("[data-memory-section]")!.dataset.memorySection,
        ),
    ).toEqual(["Writer", "Compacted", "Removed"]);
    expect(target.querySelectorAll("[data-memory-section-keep]")).toHaveLength(7);
    press('[data-memory-section="Writer"] [data-memory-section-revert]');
    await settle();
    expect(reads("revert").map(([, init]) => JSON.parse(init!.body as string))).toEqual([
        { revision: "before-tool", pageId: "p", historyId: "writer" },
    ]);
    expect(query('[data-memory-section="Writer"]')).toBeNull();
});

it("confirms Keep all, sends keeps sequentially with returned revisions and stops on a refusal", async () => {
    const state = serveUnsupported();
    state.pages[0].sections = ["First", "Second", "Third"].map((heading) => ({
        ...state.pages[0].sections[0],
        heading,
    }));
    const confirm = deferred<boolean>();
    vi.mocked(alertConfirm).mockReset().mockReturnValueOnce(confirm.promise).mockResolvedValue(true);
    const first = deferred<Response>();
    const fetch = io.authFetch.getMockImplementation()!;
    let attempts = 0;
    const kept = (heading: string) => {
        delete state.pages[0].sections.find((section) => section.heading === heading)!.unsupported;
        state.revision = `batch-${attempts}`;
        return Response.json({ revision: state.revision, kind: "pages", data: state.pages[0] });
    };
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        attempts++;
        if (attempts === 1) return first.promise;
        if (attempts === 2)
            return Response.json({ error: "Memory changed", reason: "revisionConflict" }, { status: 409 });
        return kept(JSON.parse(init!.body as string).edit.heading);
    });
    await open();
    await chooseUnsupported();
    preserveCheckbox().click();
    flushSync();
    press("[data-memory-keep-all]");
    await settle();
    expect(alertConfirm).toHaveBeenLastCalledWith(
        language.structuredMemory.pages.unsupported.keepAllConfirm(state.pages[0].title),
    );
    expect(sentEdits()).toEqual([]);
    confirm.resolve(true);
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "before-tool", edit: { kind: "sectionKeep", pageId: "p", heading: "First", preserve: false } },
    ]);
    first.resolve(kept("First"));
    await settle();
    expect(sentEdits()).toEqual([
        { revision: "before-tool", edit: { kind: "sectionKeep", pageId: "p", heading: "First", preserve: false } },
        { revision: "batch-1", edit: { kind: "sectionKeep", pageId: "p", heading: "Second", preserve: false } },
    ]);
    expect(alertError).toHaveBeenCalled();
    // Retry the two unresolved headings; the successful batch must use its own answers too.
    press("[data-memory-keep-all]");
    await settle();
    expect(sentEdits().slice(2)).toEqual([
        { revision: "batch-1", edit: { kind: "sectionKeep", pageId: "p", heading: "Second", preserve: false } },
        { revision: "batch-3", edit: { kind: "sectionKeep", pageId: "p", heading: "Third", preserve: false } },
    ]);
    expect(query('[data-memory-page="q"]')?.getAttribute("aria-current")).toBe("true");
});

it("reads coverage rounds only for Manage and reuses them until a refresh", async () => {
    const state = serveMemory();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.includes("/coverage")) return fetch(url, init, options);
        const first = url.endsWith("/coverage");
        return Response.json({
            revision: state.revision,
            events: [{ id: first ? "other" : "event", title: "Opening", status: "active", messageIds: [] }],
            runs: [],
            next: first ? 1 : null,
        });
    });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    click("[data-memory-panel-refresh]");
    await settle();
    expect(reads("coverage")).toHaveLength(0);
    await choosePageView("manage");
    expect(reads("coverage")).toHaveLength(2);
    await choosePageView("read");
    await choosePageView("manage");
    expect(reads("coverage")).toHaveLength(2);
    click("[data-memory-panel-refresh]");
    await settle();
    expect(reads("coverage")).toHaveLength(4);
});

it("shows a page's provenance greeting, tracks edits, and jumps to it", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected a solo character");
    owner.firstMessage = "Welcome home.";
    setChatMeta(ref, { fmIndex: -1 });
    const state = serveMemory();
    state.page.sections[0].sources = [];
    const greeting = { fmIndex: -1, hash: memoryGreetingHash("Welcome home.") };
    const messages = findChat(ref)!.message;
    const sources = messages.map((row, index) => ({ messageId: row.chatId, index, hash: memoryMessageHash(row) }));
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.includes("/coverage"))
            return Response.json({
                revision: state.revision,
                events: [
                    {
                        id: "event",
                        title: "Opening",
                        status: "active",
                        messageIds: sources.map((row) => row.messageId),
                        sources,
                        greeting,
                    },
                ],
                runs: [],
                next: null,
            });
        return fetch(url, init, options);
    });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    const source = query('[data-memory-greeting-source="event"]');
    expect(source).not.toBeNull();
    expect(source!.textContent).toContain(language.structuredMemory.greeting.source);
    expect(query("[data-memory-greeting-changed]")).toBeNull();
    owner.firstMessage = "Welcome back.";
    await settle();
    expect(query("[data-memory-greeting-changed]")).not.toBeNull();
    expect(source?.textContent).not.toContain(language.structuredMemory.pages.messageGone);
    source!.querySelector("button")!.click();
    await settle();
    expect(pendingMessageJump()).toMatchObject({ ref, messageId: { greeting: true } });
    expect(get(hypaV3ModalOpen)).toBe(false);
});
