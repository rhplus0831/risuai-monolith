// @vitest-environment happy-dom
import { Sha256 } from "@aws-crypto/sha256-js";
import { flushSync, mount, unmount } from "svelte";
import { fromStore, get, writable } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { language } from "src/lang";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { findChat, patchMessage, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { hypaV3ModalOpen } from "src/ts/stores.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { alertConfirm, alertSelect, alertError, alertToast } from "src/ts/alert";
import { pendingMessageJump } from "src/ts/messageSearch.svelte";
import {
    requestMemoryPanelTarget,
    memoryGreetingHash,
    memoryMessageHash,
    memoryPagesFoldedPreference,
    memoryPagesOrderPreference,
    memoryPagesSession,
    type MemoryPanelTarget,
} from "src/ts/process/structuredMemory.svelte";
import {
    MEMORY_FIND_HITS_MAX,
    memorySourceHashFields,
    STRUCTURED_MEMORY_LIMITS,
    type MemoryPage,
} from "../../../../shared/structuredMemory.ts";
import PagesTab from "./PagesTab.svelte";
import {
    changeSelect,
    choosePageView,
    chooseTab,
    chooseThreadFilter,
    click,
    context,
    included,
    install,
    message,
    deferred,
    instance,
    mountedPanel,
    open,
    pageViewButton,
    previewAnswer,
    press,
    query,
    reads,
    ref,
    releases,
    revision,
    sentEdits,
    serveMemory,
    servePageTools,
    serveResponseAt,
    serveUnsupported,
    settle,
    setupStructuredMemoryPanel,
    storyAnswer,
    storyRoute,
    timelineCoverageRoute,
    target,
    typeSection,
    typePageField,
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

const pane = () => query("[data-memory-two-pane]")?.getAttribute("data-pane");
const visiblePageIds = () =>
    [...target.querySelectorAll<HTMLElement>("[data-memory-page]")].map(({ dataset }) => dataset.memoryPage);
const visiblePageGroups = () =>
    [...target.querySelectorAll<HTMLElement>("li[data-memory-page-group]")].map(
        ({ dataset }) => dataset.memoryPageGroup,
    );
const pageGroupToggle = (type: MemoryPage["type"]) => `[data-memory-page-group-toggle="${type}"]`;
const filterPageTitles = (value: string) => typePageField("[data-memory-page-filter] input", value);
const pageOrderSelect = "[data-memory-page-order]";

it("reveals selected rows and lets Back preserve a draft while Stay declines navigation", async () => {
    serveMemory();
    await open();
    expect(pane()).toBe("list");
    const list = query("[data-memory-pane-list]");
    const detail = query("[data-memory-page-detail]");
    const body = query("[data-memory-pane-body]");
    expect(list).not.toBeNull();
    expect(body).not.toBeNull();
    expect(detail?.contains(body)).toBe(true);
    expect(body?.textContent).toContain(language.structuredMemory.pages.select);

    click('[data-memory-page="p"]');
    await settle();
    expect(pane()).toBe("detail");
    const title = query("[data-memory-page-detail] h2");
    const badge = query("[data-memory-page-detail] [data-memory-page-type]");
    expect(title?.textContent).toBe("The gate");
    expect(badge?.textContent?.trim()).toBe(language.structuredMemory.pages.types.location);
    for (const header of [title, badge, pageViewButton("read"), pageViewButton("manage")]) {
        expect(header).toBeTruthy();
        expect(detail?.contains(header!)).toBe(true);
        expect(body?.contains(header!)).toBe(false);
    }
    expect(body?.querySelector('[data-memory-section="Facts"]')?.textContent).toContain("Original memory");
    expect(
        query("[data-memory-pane-back]")!.compareDocumentPosition(title!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await choosePageView("manage");
    press("[data-memory-section-edit]");
    typeSection("Draft for the gate");
    click("[data-memory-pane-back]");
    await settle();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-pane-list]")).toBe(list);
    expect(query("[data-memory-page-detail]")).toBe(detail);
    expect(query("[data-memory-pane-body]")).toBe(body);
    expect(target.querySelector("textarea")?.value).toBe("Draft for the gate");
    expect(alertSelect).not.toHaveBeenCalled();
    expect(alertConfirm).not.toHaveBeenCalled();

    // The selected row still reveals its detail, without a draft question.
    click('[data-memory-page="p"]');
    await settle();
    expect(pane()).toBe("detail");
    expect(alertSelect).not.toHaveBeenCalled();
    click("[data-memory-pane-back]");
    vi.mocked(alertSelect).mockResolvedValueOnce("0");
    click('[data-memory-page="scene"]');
    await settle();
    expect(alertSelect).toHaveBeenCalledOnce();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(target.querySelector("textarea")?.value).toBe("Draft for the gate");
    expect(sentEdits()).toEqual([]);
});

it("reveals search hits, detail links and page jumps from another tab", async () => {
    const state = serveMemory();
    state.page.links = ["scene"];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) =>
        url.startsWith("/api/memory/structured/c/k/find?q=")
            ? Response.json({
                  revision: state.revision,
                  hits: [{ kind: "page", id: "p", title: "The gate", excerpt: "Original memory" }],
                  next: null,
              })
            : fetch(url, init, options),
    );
    await open();
    typePageField("[data-memory-page-filter] input", "gate");
    click("[data-memory-search-text]");
    await settle();
    expect(pane()).toBe("list");
    click('[data-memory-find-id="p"]');
    await settle();
    expect(pane()).toBe("detail");
    typePageField("[data-memory-page-filter] input", "");
    await settle();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    // Both panes stay mounted, so this also models following a detail link on a wide screen after Back.
    click("[data-memory-pane-back]");
    click('[data-memory-page-link="scene"]');
    await settle();
    expect(pane()).toBe("detail");
    expect(query('[data-memory-page="scene"]')?.getAttribute("aria-current")).toBe("true");

    await chooseTab("threads");
    await chooseThreadFilter("all");
    click("[data-memory-thread] button[aria-expanded]");
    await settle();
    click('[data-memory-link="p"]');
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(pane()).toBe("detail");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The gate");
    expect(sentEdits()).toEqual([]);
});

it("reveals created and trash pages, preserves the pane for tool answers and returns to the list after purge", async () => {
    const state = servePageTools();
    state.pages[1].type = "note";
    const note: MemoryPage = { ...state.pages[0], id: "note", type: "note", title: "Travel notes" };
    const merged = deferred<void>();
    releases.push(() => merged.resolve());
    vi.mocked(alertConfirm).mockResolvedValue(true);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/page-tools")) return fetch(url, init, options);
        const { tool } = JSON.parse(init!.body as string);
        if (tool.kind === "create") {
            state.pages.push(note);
            state.revision = "created";
            return Response.json({ revision: state.revision, data: note });
        }
        if (tool.kind === "merge") {
            await merged.promise;
            state.pages = state.pages.filter(({ id }) => id !== note.id);
            state.trash = [{ ...note, trashedAt: 1 }];
            state.revision = "merged";
            return Response.json({ revision: state.revision, data: state.pages.find(({ id }) => id === "target") });
        }
        expect(tool.kind).toBe("purge");
        state.trash = [];
        state.revision = "purged";
        return Response.json({ revision: state.revision, data: null });
    });
    await open();
    press("[data-memory-new-note]");
    typePageField("[data-memory-new-note-title] input", "Travel notes");
    typePageField("[data-memory-new-note-heading] input", "Facts");
    typePageField("[data-memory-new-note-body] textarea", "Original memory");
    expect(pane()).toBe("list");
    press("[data-memory-new-note-save]");
    await settle();
    expect(pane()).toBe("detail");
    expect(query('[data-memory-page="note"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Travel notes");

    const select = target.querySelector<HTMLSelectElement>("[data-memory-merge-target]")!;
    const querySelector = select.querySelector.bind(select);
    // happy-dom does not implement :checked for a select's selected option.
    const selectedOption = vi
        .spyOn(select, "querySelector")
        .mockImplementation((selector) =>
            selector === ":checked" ? (select.options[select.selectedIndex] ?? null) : querySelector(selector),
        );
    changeSelect("[data-memory-merge-target]", "target");
    selectedOption.mockRestore();
    press("[data-memory-merge]");
    await settle();
    click("[data-memory-pane-back]");
    expect(pane()).toBe("list");
    merged.resolve();
    await settle();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="target"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The harbor");

    click('[data-memory-trash-page="note"]');
    await settle();
    expect(pane()).toBe("detail");
    expect(query('[data-memory-trash-page="note"]')?.getAttribute("aria-current")).toBe("true");
    press("[data-memory-purge]");
    await settle();
    expect(pane()).toBe("list");
    expect(query('[aria-current="true"]')).toBeNull();
    expect(query('[data-memory-trash-page="note"]')).toBeNull();
    expect(query("[data-memory-page-detail] [data-memory-pane-body]")?.textContent).toContain(
        language.structuredMemory.pages.select,
    );
    expect(reads("page-tools").map(([, init]) => JSON.parse(init!.body as string))).toEqual([
        {
            revision: "before-tool",
            tool: { kind: "create", type: "note", title: "Travel notes", heading: "Facts", body: "Original memory" },
        },
        { revision: "created", tool: { kind: "merge", sourceId: "note", targetId: "target" } },
        { revision: "merged", tool: { kind: "purge", pageId: "note" } },
    ]);
});

it("keeps Back available while a page record is pending and after its read fails", async () => {
    serveMemory();
    const record = deferred<Response>();
    releases.push(() => record.resolve(Response.json({ error: "Record unavailable" }, { status: 503 })));
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/records/pages/p") ? record.promise : fetch(url, init, options),
    );
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(reads("records/pages/p")).toHaveLength(1);
    expect(pane()).toBe("detail");
    const detail = query("[data-memory-page-detail]");
    expect(detail?.querySelector("[data-memory-pane-body]")?.textContent).toContain(
        language.structuredMemory.panel.loading,
    );
    expect(detail?.querySelector("[data-memory-pane-back]")).not.toBeNull();
    click("[data-memory-pane-back]");
    await settle();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    click('[data-memory-page="p"]');
    await settle();
    expect(pane()).toBe("detail");
    record.resolve(Response.json({ error: "Record unavailable" }, { status: 503 }));
    await settle();
    expect(query("[data-memory-page-detail]")).toBe(detail);
    expect(detail?.querySelector("[data-memory-pane-body] [data-memory-page-failure]")?.textContent).toContain(
        "Record unavailable",
    );
    expect(pane()).toBe("detail");
    expect(detail?.querySelector("[data-memory-pane-back]")).not.toBeNull();
    click("[data-memory-pane-back]");
    await settle();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(alertSelect).not.toHaveBeenCalled();
    expect(alertConfirm).not.toHaveBeenCalled();
});

it("keeps the chosen pane during automatic Evidence missing selection and advancement", async () => {
    const state = serveUnsupported();
    state.pages.push({ ...state.pages[2], id: "r", title: "Last flagged page" });
    await open();
    await chooseUnsupported();
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The gate");
    expect(query('[data-memory-page-detail] [data-memory-section="Facts"]')).not.toBeNull();
    expect(query('[data-memory-page="clear"]')).toBeNull();

    const resolvePage = async (id: string) => {
        const page = state.pages.find((page) => page.id === id)!;
        page.sections = page.sections.map((section) => ({ ...section, unsupported: false }));
        state.revision = `resolved-${id}`;
        click("[data-memory-panel-refresh]");
        await settle();
        expect(query(`[data-memory-page="${id}"]`)).toBeNull();
    };
    await resolvePage("p");
    expect(pane()).toBe("list");
    expect(query('[data-memory-page="q"]')?.getAttribute("aria-current")).toBe("true");
    click('[data-memory-page="q"]');
    await settle();
    expect(pane()).toBe("detail");
    await resolvePage("q");
    expect(pane()).toBe("detail");
    expect(query('[data-memory-page="r"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Last flagged page");
    expect(sentEdits()).toEqual([]);
});

it("folds the newest valid report's slots in both views of its verified character page", async () => {
    install([message("older", "char"), message("latest", "char"), message("invalid", "char")]);
    const state = serveMemory();
    state.page.type = "character";
    const report = (verified: boolean, slot: "inventory" | "goals") =>
        context({
            kind: "structuredMemory",
            tokens: 80,
            coverage: "covered",
            items: [
                { ...included("Ben"), kind: "page", lane: "pages", slots: { included: ["goals"] } },
                {
                    ...included("p", verified),
                    kind: "page",
                    lane: "pages",
                    slots: {
                        included: [slot],
                        omitted: { identity: "cold" },
                    },
                },
            ],
        });
    patchMessage(ref, "older", { generationInfo: { context: report(true, "goals") } });
    patchMessage(ref, "latest", { generationInfo: { context: report(true, "inventory") } });
    patchMessage(ref, "invalid", { generationInfo: { context: { ...report(true, "goals"), v: 99 } as never } });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    const text = language.structuredMemory;
    await choosePageView("read");
    expect(query("[data-memory-page-slots]")).toBeNull();
    await choosePageView("manage");
    const slots = query("[data-memory-page-slots]")!;
    expect(slots).toBeInstanceOf(HTMLDetailsElement);
    expect(slots.parentElement?.firstElementChild).toBe(slots);
    expect(slots.hasAttribute("open")).toBe(false);
    expect(slots.querySelector("summary")?.textContent?.trim()).toBe(text.pages.slotsSummary(1, 1));
    expect(slots.textContent).toContain(text.manifest.latestStoredSections);
    expect(slots.querySelector("[data-memory-slots-included]")?.textContent?.trim()).toBe(
        `${text.manifest.included}: ${text.pages.headings.inventory}`,
    );
    expect(slots.querySelector('[data-memory-slot-omitted="identity"]')?.textContent?.replace(/\s+/g, " ").trim()).toBe(
        `${text.pages.headings.identity}: ${text.manifest.slotOmissions.cold}`,
    );
    click('[data-memory-page="scene"]');
    await settle();
    expect(query("[data-memory-page-slots]")).toBeNull();
    click('[data-memory-page="p"]');
    await settle();
    patchMessage(ref, "latest", { generationInfo: { context: report(false, "inventory") } });
    await settle();
    expect(query("[data-memory-page-slots]")).toBeNull();
});

it("does not search older reports for slots when the newest valid report predates them", async () => {
    install([message("older", "char"), message("latest", "char")]);
    const state = serveMemory();
    state.page.type = "character";
    const item = { ...included("p"), kind: "page" as const, lane: "pages" as const };
    const memory = { kind: "structuredMemory" as const, tokens: 80, coverage: "covered" as const };
    patchMessage(ref, "older", {
        generationInfo: { context: context({ ...memory, items: [{ ...item, slots: { included: ["inventory"] } }] }) },
    });
    patchMessage(ref, "latest", { generationInfo: { context: context({ ...memory, items: [item] }) } });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-page-detail]")?.textContent).toContain(state.page.title);
    expect(query("[data-memory-page-slots]")).toBeNull();
});

it("searches page and event text, selects hits, and restores the tree when cleared", async () => {
    const state = serveMemory();
    state.page.sections[0].heading = "Watch";
    state.page.sections[0].body = "A <b>beacon</b> shines.\nWait here.";
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith("/api/memory/structured/c/k/find?q=")) {
            expect(new URL(url, "http://memory.test").searchParams.get("q")).toBe("beacon");
            return Response.json({
                revision: state.revision,
                hits: [
                    {
                        kind: "page",
                        id: "p",
                        title: "The gate",
                        heading: "Watch",
                        excerpt: state.page.sections[0].body,
                    },
                    { kind: "event", id: "event", title: "Opening", sourceIndex: 0, excerpt: "The beacon went dark." },
                ],
                next: null,
            });
        }
        return fetch(url, init, options);
    });
    const setFilter = async (value: string) => {
        const input = target.querySelector<HTMLInputElement>("[data-memory-page-filter] input")!;
        expect(input).not.toBeNull();
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
    };

    await open();
    click('[data-memory-page="scene"]');
    await settle();
    // The search action is offered only for typed text whose hits are not already showing.
    expect(query("[data-memory-search-text]")).toBeNull();
    await setFilter("beacon");
    expect(reads("find?q=")).toHaveLength(0);
    expect(query("[data-memory-search-text]")?.textContent?.trim()).toBe(language.structuredMemory.pages.searchText);
    click("[data-memory-search-text]");
    await settle();
    expect(reads("find?q=")).toHaveLength(1);
    expect(query("[data-memory-search-text]")).toBeNull();
    expect(query("[data-memory-page]")).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-find-id]")].map((hit) => [
            hit.dataset.memoryFindKind,
            hit.dataset.memoryFindId,
        ]),
    ).toEqual([
        ["page", "p"],
        ["event", "event"],
    ]);
    const pageHit = query('[data-memory-find-id="p"]')!;
    for (const text of ["The gate", "Watch", state.page.sections[0].body]) expect(pageHit.textContent).toContain(text);
    expect(pageHit.querySelector("b")).toBeNull();
    expect(query('[data-memory-find-id="event"]')?.textContent).toContain("Opening");
    expect(query('[data-memory-find-id="event"]')?.textContent).toContain("The beacon went dark.");

    click('[data-memory-find-id="p"]');
    await settle();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The gate");
    expect(query("[data-memory-page-detail]")?.textContent).toContain(state.page.sections[0].body);
    await setFilter("");
    expect(query("[data-memory-find-hits]")).toBeNull();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-page="scene"]')).not.toBeNull();
    expect(reads("find?q=")).toHaveLength(1);

    await setFilter("beacon");
    query("[data-memory-page-filter]")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(reads("find?q=")).toHaveLength(2);
    click('[data-memory-find-id="event"]');
    await settle();
    expect(query('[data-memory-panel="timeline"]')).not.toBeNull();
    expect(reads("coverage?").map(([url]) => url)).toEqual([timelineCoverageRoute]);
    expect(reads("story").map(([url]) => url)).toEqual([
        `${storyRoute}?${new URLSearchParams({ ids: "event", cursor: "0", revision: state.revision })}`,
    ]);
    expect(query('[data-memory-event="event"] > button')?.getAttribute("aria-expanded")).toBe("true");
    expect(query('[data-memory-event="event"]')?.textContent).toContain("The gate opened");
});

it("omits a one-part scene or empty-fact note jump bar and shows the facts jump once a note has facts", async () => {
    serveMemory();
    const state = servePageTools();
    state.pages[1] = { ...state.pages[1], id: "note", type: "note", sections: [] };
    let noteFacts: import("../../../../shared/structuredMemory.ts").MemoryFact[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k") {
            const response = await fetch(url, init, options);
            const body = await response.json();
            return Response.json({
                ...body,
                facts: noteFacts.map(({ id, visibility, fact }) => ({ id, visibility, fact, bytes: 50 })),
            });
        }
        if (url.startsWith("/api/memory/structured/c/k/facts")) {
            return Response.json({ revision: state.revision, facts: noteFacts, next: null, rebuild: null });
        }
        return fetch(url, init, options);
    });
    await open();

    const partNames = () =>
        [...target.querySelectorAll("[data-memory-page-part]")].map((part) =>
            part.getAttribute("data-memory-page-part"),
        );
    click('[data-memory-page="scene"]');
    await settle();
    expect(partNames()).toEqual(["overview"]);
    expect(query("[data-memory-page-jump]")).toBeNull();
    expect(query("[data-memory-page-facts]")).toBeNull();
    expect(query("[data-memory-entry-slot]")).toBeNull();

    click('[data-memory-page="note"]');
    await settle();
    expect(partNames()).toEqual(["overview"]);
    expect(query("[data-memory-page-jump]")).toBeNull();
    expect(query("[data-memory-page-facts]")).toBeNull();
    expect(query('[data-memory-page-part="overview"]')?.textContent).toContain(
        language.structuredMemory.pages.noSections,
    );
    expect(query("[data-memory-entry-slot]")).toBeNull();

    state.revision = "with-note-fact";
    noteFacts = [
        {
            id: "f-note",
            fact: "Beacon schedule",
            visibility: "common",
            subjectPageId: "note",
            holders: [],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: 1,
        },
    ];
    click("[data-memory-panel-refresh]");
    await settle();
    expect(partNames()).toEqual(["overview", "facts"]);
    expect(
        [...target.querySelectorAll<HTMLButtonElement>("button[data-memory-page-jump]")].map(
            (button) => button.dataset.memoryPageJump,
        ),
    ).toEqual(["overview", "facts"]);
});

it("starts the naming read in Read and shows pending and failed Records outside a fold", async () => {
    serveMemory();
    const namingRead = deferred<Response>();
    serveResponseAt("/api/memory/structured/c/k/find?page=scene&view=recent", () => namingRead.promise);
    await open();
    click('[data-memory-page="scene"]');
    await settle();

    const recordsPart = '[data-memory-page-part="records"]';
    expect(reads("find?page=scene")).toHaveLength(1);
    expect(query(recordsPart)?.textContent).toContain(language.structuredMemory.panel.loading);
    expect(query("[data-memory-page-knowledge]")).toBeNull();
    expect(query(recordsPart)?.querySelector("details")).toBeNull();
    expect(query("[data-memory-page-records]")).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLButtonElement>("button[data-memory-page-jump]")].map((button) => [
            button.dataset.memoryPageJump,
            button.textContent?.trim(),
        ]),
    ).toEqual([
        ["overview", language.structuredMemory.pages.headings.overview],
        ["records", language.structuredMemory.pages.records.title],
    ]);

    namingRead.resolve(Response.json({ error: "Unavailable" }, { status: 500 }));
    await settle();
    const failure = query(`${recordsPart} [data-memory-page-events-failure]`);
    expect(failure?.getAttribute("role")).toBe("alert");
    expect(failure?.closest("details")).toBeNull();
    expect(query(recordsPart)?.textContent).not.toContain(language.structuredMemory.panel.loading);
    expect(query("[data-memory-page-records]")).toBeNull();
});

it("reads what events and threads say of a page, keeps a long event list short, and links to Timeline", async () => {
    const state = serveMemory();
    const pages = language.structuredMemory.pages;
    const mention = { grade: 3, storyTime: "", knowledge: [], shifts: [] };
    // Storage order, as the route answers: the tab's read orders them newest first, unanchored last.
    const events = [
        { id: "unanchored", title: "Undated rumor", sourceIndex: null, mention },
        { id: "e0", title: "Mira arrives", sourceIndex: 0, mention: { ...mention, grade: 6 } },
        { id: "e1", title: "A quiet meal", sourceIndex: 1, mention },
        {
            id: "e2",
            title: "First doubts",
            sourceIndex: 2,
            mention: { ...mention, shifts: [{ from: "scene", to: "p", direction: "wary", note: "" }] },
        },
        { id: "e3", title: "The patrol", sourceIndex: 3, mention },
        {
            id: "e4",
            title: "A letter sent",
            sourceIndex: 4,
            mention: { ...mention, shifts: [{ from: "p", to: "gone", direction: "distant", note: "" }] },
        },
        {
            id: "e5",
            title: "The rescue",
            sourceIndex: 5,
            mention: {
                ...mention,
                shifts: [{ from: "scene", to: "p", direction: "warmer", note: "after the rescue" }],
            },
        },
        {
            id: "e6",
            title: "Gate opens",
            sourceIndex: 6,
            mention: {
                ...mention,
                storyTime: "Dawn",
                knowledge: [
                    { fact: "The <b>hinge</b> is weak", stance: "believes", secret: true },
                    { fact: "The gate opens at dawn", stance: "knows", secret: false },
                ],
            },
        },
    ];
    const threads = [
        { kind: "thread", id: "t-done", title: "Old debt", state: "done" },
        { kind: "thread", id: "t", title: "A promise", state: "open" },
    ];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith("/api/memory/structured/c/k/find?")) {
            expect(new URL(url, "http://memory.test").searchParams.get("page")).toBe("p");
            return Response.json({
                revision: state.revision,
                hits: [...events.map((event) => ({ kind: "event", ...event, excerpt: "" })), ...threads],
                next: null,
            });
        }
        if (url.includes("/coverage"))
            return Response.json({
                revision: state.revision,
                events: events.map(({ mention: _, ...event }) => ({ ...event, status: "active", messageIds: [] })),
                runs: [],
                next: null,
            });
        const stored = (event: (typeof events)[number]) => ({ ...event, summary: `Details: ${event.title}.` });
        const event = events.find(({ id }) => url.endsWith(`/records/events/${id}`));
        if (event) return Response.json({ revision: state.revision, data: stored(event) });
        if (url.startsWith(storyRoute)) return storyAnswer(state.revision, events.map(stored));
        return fetch(url, init, options);
    });
    const eventLinks = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-page-event]")].map(
            (link) => link.dataset.memoryPageEvent,
        );
    const rows = (selector: string) =>
        [...target.querySelectorAll<HTMLElement>(selector)].map((row) => row.textContent?.replace(/\s+/g, " ").trim());

    await open();
    click('[data-memory-page="p"]');
    await settle();
    click("[data-memory-page-records] > summary");
    expect(reads("find")).toHaveLength(1);
    // Read asks at once: the newest five and the one graded important, newest first.
    expect(eventLinks()).toEqual(["e6", "e5", "e4", "e3", "e2", "e0"]);
    expect(query("[data-memory-page-events] > button[aria-expanded]")).toBeNull();
    const first = query('[data-memory-page-event="e6"]')!.closest("li")!;
    expect(first.textContent).toContain("Dawn");
    expect(first.querySelector("[data-memory-page-event-important]")).toBeNull();
    expect(
        query('[data-memory-page-event="e0"]')!.closest("li")!.querySelector("[data-memory-page-event-important]")
            ?.textContent,
    ).toContain(pages.eventImportant);
    expect(query("[data-memory-page-events-all]")?.textContent?.trim()).toBe(pages.showAll(8));
    click("[data-memory-page-events-all]");
    expect(eventLinks()).toEqual(["e6", "e5", "e4", "e3", "e2", "e1", "e0", "unanchored"]);
    expect(query("[data-memory-page-events-all]")?.textContent?.trim()).toBe(pages.showFewer);
    click("[data-memory-page-events-all]");
    expect(eventLinks()).toHaveLength(6);

    const knowledge = query("[data-memory-page-knowledge]")!;
    expect(knowledge).toBeInstanceOf(HTMLDetailsElement);
    expect(knowledge.hasAttribute("open")).toBe(false);
    expect(
        query("[data-memory-page-records]")!.compareDocumentPosition(knowledge) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    click("[data-memory-page-knowledge] > summary");
    expect(knowledge.hasAttribute("open")).toBe(true);
    expect(rows("[data-memory-page-knowledge] li")).toEqual([
        `The <b>hinge</b> is weak ${pages.believes} ${pages.secret} Gate opens`,
        "The gate opens at dawn Gate opens",
    ]);
    expect(query("[data-memory-page-knowledge] b")).toBeNull();
    // Shifts group by counterparty; a page that is gone shows its id, disabled, and defaults to summary-only notes.
    expect(rows("[data-memory-page-shift-row]")).toEqual([
        `Current scene ${pages.types.scene} ${language.structuredMemory.relationships.shiftCount(2)} ${language.structuredMemory.relationships.expand} ← warmer`,
        `gone ${language.structuredMemory.relationships.missingPage} ${language.structuredMemory.relationships.shiftCount(1)} ${language.structuredMemory.relationships.expand} → distant`,
    ]);
    expect(query('[data-memory-page-shift-row="gone"] button')?.hasAttribute("disabled")).toBe(true);
    expect(rows("[data-memory-page-thread]")).toEqual([
        `A promise ${language.structuredMemory.threads.states.open}`,
        `Old debt ${language.structuredMemory.threads.states.done}`,
    ]);

    // Manage keeps the events alone behind its closed row, from the same answer.
    await choosePageView("manage");
    expect(query("[data-memory-page-events] > button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
    expect(query("[data-memory-page-events] > button[aria-expanded]")?.textContent).toContain(pages.eventsNaming);
    expect(eventLinks()).toHaveLength(0);
    for (const block of ["knowledge", "shift", "thread"]) expect(query(`[data-memory-page-${block}]`)).toBeNull();
    click("[data-memory-page-events] > button[aria-expanded]");
    await settle();
    expect(eventLinks()).toHaveLength(6);
    expect(reads("find")).toHaveLength(1);

    click('[data-memory-page-event="e6"]');
    await settle();
    expect(query('[data-memory-panel="timeline"]')).not.toBeNull();
    expect(query('[data-memory-event="e6"] > button')?.getAttribute("aria-expanded")).toBe("true");
    expect(query('[data-memory-event="e6"]')?.textContent).toContain("Details: Gate opens.");
});

it("asks what events say of a page in Manage only when the row opens", async () => {
    serveMemory();
    await open();
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    click('[data-memory-page="scene"]');
    await settle();
    expect(reads("find?page=scene")).toHaveLength(0);
    click("[data-memory-page-events] > button[aria-expanded]");
    await settle();
    expect(reads("find?page=scene")).toHaveLength(1);
    expect(query("[data-memory-page-events]")?.textContent).toContain(language.structuredMemory.pages.eventsNamingNone);
});

it("rereads what events say of a page on refresh, keeping its rows meanwhile, and drops answers that came late", async () => {
    const state = serveMemory();
    const lookups: { page: string | null; answer: ReturnType<typeof deferred<Response>> }[] = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.startsWith("/api/memory/structured/c/k/find?page=")) {
            const answer = deferred<Response>();
            lookups.push({ page: new URL(url, "http://memory.test").searchParams.get("page"), answer });
            return answer.promise;
        }
        return fetch(url, init, options);
    });
    const naming = (id: string) =>
        Response.json({
            revision: state.revision,
            hits: [{ kind: "event", id, title: id, sourceIndex: 0, excerpt: "" }],
            next: null,
        });
    const eventLinks = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-page-event]")].map(
            (link) => link.dataset.memoryPageEvent,
        );

    await open();
    click('[data-memory-page="p"]');
    await settle();
    click('[data-memory-page="scene"]');
    await settle();
    expect(lookups.map(({ page }) => page)).toEqual(["p", "scene"]);
    // The answer for the page left behind changes nothing.
    lookups[0].answer.resolve(naming("for-the-page-left"));
    await settle();
    expect(eventLinks()).toEqual([]);
    lookups[1].answer.resolve(naming("first"));
    await settle();
    expect(eventLinks()).toEqual(["first"]);

    click("[data-memory-panel-refresh]");
    await settle();
    click("[data-memory-panel-refresh]");
    await settle();
    expect(lookups.map(({ page }) => page)).toEqual(["p", "scene", "scene", "scene"]);
    // The rows stay while the reread is out, and the older refresh's answer is dropped.
    expect(eventLinks()).toEqual(["first"]);
    lookups[2].answer.resolve(naming("older-refresh"));
    await settle();
    expect(eventLinks()).toEqual(["first"]);
    lookups[3].answer.resolve(naming("newest"));
    await settle();
    expect(eventLinks()).toEqual(["newest"]);
});

it("says when a page's lookup fails and when its event list was cut", async () => {
    const state = serveMemory();
    let fail = true;
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.startsWith("/api/memory/structured/c/k/find?page=")) return fetch(url, init, options);
        if (fail) return Response.json({ error: "Unavailable" }, { status: 500 });
        return Response.json({
            revision: state.revision,
            hits: Array.from({ length: MEMORY_FIND_HITS_MAX + 1 }, (_, index) => ({
                kind: "event",
                id: `e${index}`,
                title: `Event ${index}`,
                sourceIndex: index,
                excerpt: "",
            })),
            next: null,
        });
    });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-page-events-failure]")?.getAttribute("role")).toBe("alert");
    expect(query("[data-memory-page-event]")).toBeNull();

    fail = false;
    click("[data-memory-panel-refresh]");
    await settle();
    click("[data-memory-page-records] > summary");
    expect(query("[data-memory-page-events-failure]")).toBeNull();
    // The cut drops the oldest event, and the line says the list holds the newest.
    expect(query("[data-memory-page-event]")?.dataset.memoryPageEvent).toBe(`e${MEMORY_FIND_HITS_MAX}`);
    click("[data-memory-page-events-all]");
    expect(target.querySelectorAll("[data-memory-page-event]")).toHaveLength(MEMORY_FIND_HITS_MAX);
    expect(query('[data-memory-page-event="e0"]')).toBeNull();
    expect(query("[data-memory-page-events-more]")?.textContent).toBe(
        language.structuredMemory.pages.eventsMore(MEMORY_FIND_HITS_MAX),
    );
});

it("shows a page with nothing said of it without empty blocks, the current state first, a replaced value's line folded", async () => {
    const state = serveMemory();
    state.page.sections[0].body = "The gate is open.\n(was: The gate is shut.)\n(was: The gate is barred.)";
    state.page.sections.push({ ...state.page.sections[0], heading: "currentState", body: "Guarded." });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(reads("find?page=p")).toHaveLength(1);
    for (const block of ["knowledge", "shifts", "threads", "events"])
        expect(query(`[data-memory-page-${block}]`)).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-section]")].map(
            (section) => section.dataset.memorySection,
        ),
    ).toEqual(["currentState", "Facts"]);
    const parts = () =>
        [...target.querySelectorAll<HTMLElement>('[data-memory-section="Facts"] [data-memory-section-body] p')].map(
            (part) => [part.textContent, part.classList.contains("text-textcolor2")],
        );
    const toggle = () => query('[data-memory-section="Facts"] [data-memory-section-was]');
    expect(query('[data-memory-section="currentState"] [data-memory-section-was]')).toBeNull();
    expect(parts()).toEqual([["The gate is open.", false]]);
    expect(toggle()?.textContent?.trim()).toBe(language.structuredMemory.pages.wasLines(2));
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    click('[data-memory-section="Facts"] [data-memory-section-was]');
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(parts()).toEqual([
        ["The gate is open.", false],
        ["(was: The gate is shut.)\n(was: The gate is barred.)", true],
    ]);
    // Another page starts folded, and so does this one when it is selected again.
    click('[data-memory-page="scene"]');
    await settle();
    click('[data-memory-page="p"]');
    await settle();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(parts()).toEqual([["The gate is open.", false]]);
});

it("reads page text without editing controls and remembers Manage across page selections", async () => {
    const state = serveUnsupported();
    const page = state.pages[0];
    page.aliases = ["North entrance", "Old gate"];
    page.sections = [
        {
            ...page.sections[0],
            body: "The <em>gate</em> stays shut.\nWait for dawn.",
            disputed: true,
            userCorrected: true,
        },
        { ...page.sections[0], heading: "Blank", body: " \n\t", unsupported: false },
    ];
    page.history = [
        {
            id: "writer-change",
            heading: "Facts",
            kind: "change",
            highlighted: false,
            before: { body: "Earlier memory", provenance: [], sources: [] },
            at: 1,
        },
    ];
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-section-body]")?.textContent).toBe("The <em>gate</em> stays shut.\nWait for dawn.");
    expect(query("[data-memory-section-edit]")).toBeNull();
    expect(pageViewButton("read")?.getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The gate");
    expect(query("[data-memory-page-detail] [data-memory-page-type]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.types.location,
    );
    expect(query("[data-memory-page-aliases]")?.textContent).toContain("North entrance, Old gate");
    expect(query('[data-memory-section="Facts"] h3')?.textContent).toBe("Facts");
    expect(query('[data-memory-section="Blank"]')).toBeNull();
    expect(query("[data-memory-section-body] em")).toBeNull();
    for (const flag of ["disputed", "unsupported", "userCorrected"] as const) {
        const badge = query(`[data-memory-flag="${flag}"]`);
        expect(badge?.textContent?.trim()).toBe(language.structuredMemory.pages.flags[flag]);
        expect(badge?.closest("button")).toBeNull();
    }
    expect(query('[data-memory-section="Facts"]')?.textContent).toContain(language.structuredMemory.pages.locked);
    for (const selector of [
        '[data-memory-section] input[type="checkbox"]',
        "[data-memory-provenance]",
        "[data-memory-source]",
        "[data-memory-page-tools]",
        "[data-memory-page-mode]",
        "[data-memory-page-grade]",
        "[data-memory-history-id]",
    ]) {
        expect(query(selector)).toBeNull();
    }

    await choosePageView("manage");
    expect(query("[data-memory-section-edit]")).not.toBeNull();
    expect(query('[data-memory-section] input[type="checkbox"]')).not.toBeNull();
    expect(query('[data-memory-provenance="event"]')).not.toBeNull();
    expect(query('[data-memory-source="u0"]')).not.toBeNull();
    expect(query("[data-memory-page-tools]")).not.toBeNull();
    expect(query('[data-memory-history-id="writer-change"]')).not.toBeNull();
    click('[data-memory-page="clear"]');
    await settle();
    expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-memory-section-edit]")).not.toBeNull();

    await choosePageView("read");
    click('[data-memory-page="p"]');
    await settle();
    expect(pageViewButton("read")?.getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-memory-section-edit]")).toBeNull();
    click('[data-memory-trash-page="trash"]');
    await settle();
    expect(query("[data-memory-page-detail] [data-segment-btn]")).toBeNull();
    expect(query("[data-memory-page-tools]")).not.toBeNull();
    expect(query("[data-memory-untrash]")).not.toBeNull();
    click('[data-memory-page="p"]');
    await settle();
    expect(pageViewButton("read")?.getAttribute("aria-pressed")).toBe("true");

    await chooseUnsupported();
    expect(query("[data-memory-page-detail] [data-segment-btn]")).toBeNull();
    expect(query("[data-memory-page-filter]")).toBeNull();
    expect(query("[data-memory-section-edit]")).not.toBeNull();
    expect(query("[data-memory-section-keep]")).not.toBeNull();
});

it("opens Manage and the requested history diff for a page history target", async () => {
    const state = serveMemory();
    state.page.history = [
        {
            id: "older-change",
            heading: "Facts",
            kind: "change",
            highlighted: false,
            before: { body: "First memory", provenance: [], sources: [] },
            at: 1,
        },
        {
            id: "writer-change",
            heading: "Facts",
            kind: "change",
            highlighted: false,
            before: { body: "Earlier memory", provenance: [], sources: [] },
            at: 2,
        },
    ];
    requestMemoryPanelTarget(ref, { tab: "pages", id: "p", historyId: "writer-change" });
    await open();
    expect(query('[data-memory-panel="pages"]')).not.toBeNull();
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-memory-section-edit]")).not.toBeNull();
    const row = '[data-memory-history-id="writer-change"]';
    expect(query(`${row} button[aria-expanded]`)?.getAttribute("aria-expanded")).toBe("true");
    expect(query(`${row} [data-memory-history-diff] [data-memory-diff="removed"]`)?.textContent).toBe("Earlier");
    expect(query(`${row} [data-memory-history-diff] [data-memory-diff="added"]`)?.textContent).toBe("Original");
    expect(query('[data-memory-history-id="older-change"] button[aria-expanded]')?.getAttribute("aria-expanded")).toBe(
        "false",
    );
    expect(query('[data-memory-history-id="older-change"] [data-memory-history-diff]')).toBeNull();
});

it("filters page titles without case or surrounding spaces and removes empty type groups", async () => {
    const state = servePageTools();
    state.pages[1].aliases = ["Gate"];
    state.pages[1].sections[0].body = "Gate is mentioned only in this body";
    state.pages[2].title = "Current scene";
    await open();
    await chooseTab("pages");
    click('[data-memory-page="target"]');
    await settle();
    expect(query("[data-memory-section-body]")?.textContent).toBe("Gate is mentioned only in this body");
    const input = target.querySelector<HTMLInputElement>("[data-memory-page-filter] input")!;
    expect(input).not.toBeNull();
    expect(
        query("[data-memory-page-filter]")!.compareDocumentPosition(query("[data-memory-page]")!) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(query('[data-memory-page-group="scene"]')).not.toBeNull();
    expect(query('[data-memory-page-group="location"]')).not.toBeNull();
    const filter = async (value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
    };
    await filter("  GaTe  ");
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-page]")].map(({ dataset }) => dataset.memoryPage),
    ).toEqual(["p"]);
    expect(query('[data-memory-page="p"]')?.textContent).toContain("The gate");
    expect(query('[data-memory-page-group="location"]')).not.toBeNull();
    expect(query('[data-memory-page-group="scene"]')).toBeNull();
    expect(query("[data-memory-page-filter-none]")).toBeNull();

    await filter("no such title");
    expect(target.querySelectorAll("[data-memory-page]")).toHaveLength(0);
    expect(target.querySelectorAll("[data-memory-page-group]")).toHaveLength(0);
    expect(target.querySelectorAll("[data-memory-page-filter-none]")).toHaveLength(1);
    expect(query("[data-memory-page-filter-none]")?.textContent).toBe(language.structuredMemory.pages.filterNone);

    await filter(" \t ");
    expect(target.querySelectorAll("[data-memory-page]")).toHaveLength(3);
    expect(query('[data-memory-page-group="scene"]')).not.toBeNull();
    expect(query("[data-memory-page-filter-none]")).toBeNull();
});

it("keeps page groups folded after remounting and ignores invalid saved group names", async () => {
    memoryPagesFoldedPreference.set("scene,unknown");
    serveMemory();
    await open();

    const scene = query('li[data-memory-page-group="scene"]');
    expect(scene?.textContent?.trim()).toBe(language.structuredMemory.pages.types.scene);
    expect(scene?.querySelector("button")).toBeNull();
    expect(visiblePageGroups()).toEqual(["scene", "location"]);
    expect(visiblePageIds()).toEqual(["scene", "p"]);

    const location = pageGroupToggle("location");
    expect(query(location)).toBeInstanceOf(HTMLButtonElement);
    expect(query(location)?.closest("li")?.dataset.memoryPageGroup).toBe("location");
    expect(query(location)?.getAttribute("aria-expanded")).toBe("true");
    expect(query(location)?.querySelector('svg[aria-hidden="true"]')).toBeInstanceOf(SVGElement);
    press(location);
    expect(query(location)?.getAttribute("aria-expanded")).toBe("false");
    expect(visiblePageIds()).toEqual(["scene"]);
    expect(localStorage.getItem("risu-memory-pages-folded")).toBe(JSON.stringify("location"));

    await unmount(instance!);
    mountedPanel.instance = undefined;
    await open();
    expect(query(location)?.getAttribute("aria-expanded")).toBe("false");
    expect(visiblePageIds()).toEqual(["scene"]);
    press(location);
    expect(query(location)?.getAttribute("aria-expanded")).toBe("true");
    expect(visiblePageIds()).toEqual(["scene", "p"]);
    expect(localStorage.getItem("risu-memory-pages-folded")).toBe(JSON.stringify(""));
});

it("opens filtered and selected page groups and counts only title matches", async () => {
    memoryPagesFoldedPreference.set("location,note");
    const state = servePageTools();
    state.pages[2].title = "Current scene";
    state.pages.push({ ...state.pages[0], id: "note", type: "note", title: "Gate notes" });
    await open();

    const location = pageGroupToggle("location");
    const note = pageGroupToggle("note");
    const expectHeader = (selector: string, label: string, count: number, expanded: boolean) => {
        expect(query(selector)?.textContent?.trim().replace(/\s+/g, " ")).toBe(`${label} ${count}`);
        expect(query(selector)?.getAttribute("aria-expanded")).toBe(String(expanded));
    };
    const labels = language.structuredMemory.pages.types;
    expectHeader(location, labels.location, 2, false);
    expectHeader(note, labels.note, 1, false);
    expect(visiblePageIds()).toEqual(["scene"]);

    filterPageTitles("gate");
    expect(visiblePageGroups()).toEqual(["location", "note"]);
    expectHeader(location, labels.location, 1, true);
    expectHeader(note, labels.note, 1, true);
    expect(visiblePageIds()).toEqual(["p", "note"]);
    press('[data-memory-page="p"]');
    await settle();
    press("[data-memory-pane-back]");

    filterPageTitles("");
    expectHeader(location, labels.location, 2, true);
    expectHeader(note, labels.note, 1, false);
    expect(visiblePageIds()).toEqual(["scene", "p", "target"]);
    expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
    press('[data-memory-page="scene"]');
    await settle();
    expectHeader(location, labels.location, 2, false);
    expect(visiblePageIds()).toEqual(["scene"]);
});

it("defaults to last-send usage and sorts pages within their existing groups", async () => {
    memoryPagesOrderPreference.set("recent");
    const state = servePageTools();
    state.pages[0].title = "Page 10";
    state.pages[1].title = "Page 2";
    state.pages.push(
        { ...state.pages[0], id: "note", title: "Aardvark", type: "note" },
        { ...state.pages[0], id: "cast", title: "Zed", type: "character" },
        { ...state.pages[0], id: "last", title: "Page 20" },
    );
    await open();

    const select = target.querySelector<HTMLSelectElement>(pageOrderSelect)!;
    expect(select).not.toBeNull();
    expect([...select.options].map(({ value }) => value)).toEqual(["used", "name", "contents"]);
    expect(select.value).toBe("used");
    expect(visiblePageIds()).toEqual(["scene", "cast", "p", "target", "last", "note"]);

    patchMessage(ref, "a1", {
        generationInfo: {
            context: context({
                kind: "structuredMemory",
                tokens: 80,
                coverage: "covered",
                items: [
                    { ...included("note"), kind: "page", lane: "pages" },
                    { ...included("last"), kind: "page", lane: "pages" },
                ],
            }),
        },
    });
    await settle();
    expect(visiblePageIds()).toEqual(["scene", "cast", "last", "p", "target", "note"]);

    changeSelect(pageOrderSelect, "name");
    const groupedRows = [...target.querySelectorAll<HTMLElement>("li[data-memory-page-group], [data-memory-page]")].map(
        ({ dataset }) => dataset.memoryPage ?? `group-${dataset.memoryPageGroup}`,
    );
    expect(groupedRows).toEqual([
        "group-scene",
        "scene",
        "group-character",
        "cast",
        "group-location",
        "target",
        "p",
        "last",
        "group-note",
        "note",
    ]);
    expect(localStorage.getItem("risu-memory-pages-order")).toBe(JSON.stringify("name"));
    changeSelect(pageOrderSelect, "contents");
    expect(visiblePageIds()).toEqual(["scene", "cast", "p", "target", "last", "note"]);
    changeSelect(pageOrderSelect, "used");
    expect(visiblePageIds()).toEqual(["scene", "cast", "last", "p", "target", "note"]);
});

it("budgets only open rows and renders through the selected page as the list changes", async () => {
    memoryPagesOrderPreference.set("contents");
    const state = servePageTools();
    const page = state.pages[0];
    state.pages = [
        { ...page, id: "cast", type: "character", title: "Cast" },
        { ...state.pages[2], title: "Current scene" },
        ...Array.from({ length: 200 }, (_, i) => ({ ...page, id: `archive-${i + 1}`, title: `Archive ${i + 1}` })),
        { ...page, id: "selected", title: "Marker" },
        { ...page, id: "archive-201", title: "Archive 201" },
        { ...page, id: "last", title: "Zulu" },
    ];
    await open();

    const cast = pageGroupToggle("character");
    const expectWindow = (length: number, last: string) => {
        const ids = visiblePageIds();
        expect(ids).toHaveLength(length);
        expect(ids.at(-1)).toBe(last);
    };
    expectWindow(200, "archive-198");
    press(cast);
    expectWindow(200, "archive-199");
    const showMore = [...target.querySelectorAll<HTMLButtonElement>("[data-memory-pane-list] button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.panel.showMore(4),
    );
    expect(showMore).toBeDefined();
    showMore!.click();
    flushSync();
    expectWindow(204, "last");
    press(cast);

    filterPageTitles("Marker");
    press('[data-memory-page="selected"]');
    await settle();
    press("[data-memory-pane-back]");

    const expectSelected = (length: number) => {
        expect(query('[data-memory-page="selected"]')?.getAttribute("aria-current")).toBe("true");
        expectWindow(length, "selected");
    };
    filterPageTitles("");
    expectSelected(203);
    press(cast);
    expectSelected(202);
    changeSelect(pageOrderSelect, "name");
    expectSelected(203);
    expect(query('[data-memory-page="archive-201"]')).not.toBeNull();
});

it("keeps the Evidence missing list grouped in contents order with plain headers", async () => {
    memoryPagesFoldedPreference.set("location,note");
    memoryPagesOrderPreference.set("name");
    const state = serveUnsupported();
    state.pages[0].title = "Zulu";
    state.pages[2].title = "Alpha";
    state.pages.push(
        { ...state.pages[0], id: "note", type: "note", title: "Flagged note" },
        { ...state.pages[0], id: "scene", type: "scene", title: "Current scene" },
    );
    await open();
    await chooseUnsupported();

    expect(visiblePageGroups()).toEqual(["scene", "location", "note"]);
    expect(query("[data-memory-page-group-toggle]")).toBeNull();
    expect(query("li[data-memory-page-group] button")).toBeNull();
    expect(query(pageOrderSelect)).toBeNull();
    expect(visiblePageIds()).toEqual(["scene", "p", "q", "note"]);
});

it("follows live page links by title in both views and disables unknown page ids", async () => {
    const state = servePageTools();
    state.pages[0].links = ["target", "missing-page"];
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    for (const view of ["read", "manage"] as const) {
        if (view === "manage") await choosePageView(view);
        expect(pageViewButton(view)?.getAttribute("aria-pressed")).toBe("true");
        const live = target.querySelector<HTMLButtonElement>(
            '[data-memory-page-links] [data-memory-page-link="target"]',
        )!;
        const missing = target.querySelector<HTMLButtonElement>(
            '[data-memory-page-links] [data-memory-page-link="missing-page"]',
        )!;
        expect(live?.textContent).toBe("The harbor");
        expect(live?.disabled).toBe(false);
        expect(missing?.textContent).toBe("missing-page");
        expect(missing?.disabled).toBe(true);
        missing.click();
        await settle();
        expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe("true");
        click('[data-memory-page-link="target"]');
        await settle();
        expect(query('[data-memory-page="target"]')?.getAttribute("aria-current")).toBe("true");
        expect(query("[data-memory-page-detail] h2")?.textContent).toBe("The harbor");
        expect(query("[data-memory-page-links]")).toBeNull();
        click('[data-memory-page="p"]');
        await settle();
    }
});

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
    await open();
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("manage");

    const budget = () => query("[data-memory-scene-budget]")?.textContent ?? "";
    const pagesText = language.structuredMemory.pages;
    const warning = pagesText.sceneOverCap;
    expect(budget()).toContain(pagesText.sceneTokens(14, 14));
    expect(budget()).not.toContain(warning);
    const counts = () => reads("records/pages/scene?sceneBudget=only").length;
    await choosePageView("read");
    await choosePageView("manage");
    const endSend = beginLocalSend(ref)!;
    flushSync();
    endSend();
    await settle();
    expect(counts()).toBe(1);
    expect(budget()).toContain(pagesText.sceneTokens(14, 14));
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
    expect(budget()).toContain(pagesText.sceneTokens(15, 14));
    expect(budget()).toContain(warning);

    await save("돌다리 B");
    expect(query("[data-memory-scene-budget]")).toBeNull();
    expect(target.textContent).toContain(pagesText.sceneCountUnavailable);
    expect(counts()).toBe(4);
    charges.set("돌다리 B", 10);
    await choosePageView("read");
    await choosePageView("manage");
    expect(budget()).toContain(pagesText.sceneTokens(10, 14));
    expect(counts()).toBe(5);
    limit = 150;
    settings.hypaV3Presets.items[0].settings.structured.requiredCap = limit;
    await settle();
    expect(budget()).toContain(pagesText.sceneTokens(10, limit));
    expect(counts()).toBe(6);
});

it("shows the long scene field badge only above 600 characters while editing", async () => {
    const state = serveMemory();
    state.page.sections[0] = { ...state.page.sections[0], heading: "state", body: "S".repeat(600), locked: false };
    await open();
    await chooseTab("pages");
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("manage");
    const badge = language.structuredMemory.pages.sceneLongField;
    expect(target.textContent).not.toContain(badge);
    press("[data-memory-section-edit]");
    typeSection("S".repeat(601));
    expect(target.textContent).toContain(badge);
    expect(query("[data-memory-section-count]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.characters(601, 4000),
    );
    typeSection("S".repeat(600));
    expect(target.textContent).not.toContain(badge);
});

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
    mountedPanel.instance = mount(PagesTab, {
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
    });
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

it("shows a page's provenance greeting and jumps to it without hashing cited messages", async () => {
    const owner = characterList()[0];
    if (owner.type !== "character") throw new Error("Expected a solo character");
    owner.firstMessage = "Welcome home.";
    setChatMeta(ref, { fmIndex: -1 });
    const state = serveMemory();
    state.page.sections[0].sources = [];
    const greeting = { fmIndex: -1, hash: memoryGreetingHash("Welcome home.") };
    const messages = findChat(ref)!.message;
    const sources = messages.map((row, index) => ({ messageId: row.chatId, index, hash: memoryMessageHash(row) }));
    const cited = new Set(messages.map((row) => memorySourceHashFields(row, 3)));
    const hashes = vi.spyOn(Sha256.prototype, "update");
    releases.push(() => hashes.mockRestore());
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
    expect(hashes.mock.calls.filter(([input]) => typeof input === "string" && cited.has(input))).toHaveLength(0);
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

const pageForms = [
    { name: "section", open: "[data-memory-section-edit]", field: "textarea", value: "Unsaved section" },
    { name: "rename", open: "[data-memory-rename]", field: "[data-memory-rename-input] input", value: "Unsaved name" },
    {
        name: "new note",
        open: "[data-memory-new-note]",
        field: "[data-memory-new-note-title] input",
        value: "Unsaved note",
    },
    {
        name: "section addition",
        open: "[data-memory-section-add]",
        field: "[data-memory-section-add-body] textarea",
        value: "Unsaved new section",
    },
    {
        name: "split",
        open: "[data-memory-split-open]",
        field: "[data-memory-split-title] input",
        value: "Unsaved split",
    },
];
const pageDraftValue = (name: string, value: string) =>
    name === "section" || name === "rename" ? value : name === "section addition" ? { body: value } : { title: value };
const tabButton = (name: "threads" | "pages") =>
    [
        ...target.querySelectorAll<HTMLButtonElement>(
            `[role="group"][aria-label="${language.structuredMemory.panel.sections}"] button`,
        ),
    ].find((button) => button.textContent?.trim().startsWith(language.structuredMemory.panel[name]))!;

it.each(pageForms)(
    "Stay blocks a tab switch for $name; Keep restores it and unmount preserves it once",
    async (form) => {
        const state = servePageTools();
        state.pages[0].sections.push({ ...state.pages[0].sections[0], heading: "Another section" });
        await open();
        await chooseTab("pages");
        click('[data-memory-page="p"]');
        await settle();
        await choosePageView("manage");
        press(form.open);
        typePageField(form.field, form.value);
        await settle();
        tabButton("threads").click();
        await settle();
        expect(alertSelect).toHaveBeenCalledOnce();
        expect(query('[data-memory-panel="pages"]')).not.toBeNull();
        expect(target.querySelector<HTMLInputElement>(form.field)?.value).toBe(form.value);
        vi.mocked(alertSelect).mockResolvedValueOnce("1");
        await chooseTab("threads");
        expect(editorDrafts.records).toHaveLength(1);
        expect(editorDrafts.records[0]).toMatchObject({
            state: "preserved",
            value: pageDraftValue(form.name, form.value),
        });
        expect(sentEdits()).toEqual([]);

        await chooseTab("pages");
        click('[data-memory-page="p"]');
        await settle();
        await choosePageView("manage");
        press(form.open);
        expect(target.querySelector<HTMLInputElement>(form.field)?.value).toBe(form.value);
        await unmount(instance!);
        mountedPanel.instance = undefined;
        expect(editorDrafts.records).toHaveLength(1);
        expect(editorDrafts.records[0]).toMatchObject({
            state: "preserved",
            value: pageDraftValue(form.name, form.value),
        });
        expect(sentEdits()).toEqual([]);
    },
);

it.each(["stay", "keep", "discard"] as const)(
    "%s decides whether a dirty section can move to another page",
    async (choice) => {
        serveMemory();
        await open();
        await chooseTab("pages");
        click('[data-memory-page="p"]');
        await settle();
        await choosePageView("manage");
        press("[data-memory-section-edit]");
        typeSection("Draft for the gate");
        vi.mocked(alertSelect).mockResolvedValueOnce({ stay: "0", keep: "1", discard: "2" }[choice]);
        click('[data-memory-page="scene"]');
        await settle();
        expect(query('[data-memory-page="p"]')?.getAttribute("aria-current")).toBe(
            choice === "stay" ? "true" : "false",
        );
        if (choice === "stay") expect(target.querySelector("textarea")?.value).toBe("Draft for the gate");
        expect(editorDrafts.records).toHaveLength(choice === "discard" ? 0 : 1);
        if (choice === "keep")
            expect(editorDrafts.records[0]).toMatchObject({ value: "Draft for the gate", state: "preserved" });
        expect(sentEdits()).toEqual([]);
    },
);

it("keeps owner instructions mounted and selectable while a temporary writer fence makes them read-only", async () => {
    serveMemory();
    await open();
    await chooseTab("settings");
    const label = language.structuredMemory.settingsTab.ownerInstructions;
    const field = target.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    expect(field).not.toBeNull();
    expect(field.readOnly).toBe(false);
    const release = beginLocalSend(ref)!;
    releases.push(release);
    await settle();
    expect(target.querySelector(`textarea[aria-label="${label}"]`)).toBe(field);
    expect(field.readOnly).toBe(true);
    expect(field.disabled).toBe(false);
    field.focus();
    field.select();
    expect(document.activeElement).toBe(field);
    release();
    await settle();
    expect(target.querySelector(`textarea[aria-label="${label}"]`)).toBe(field);
    expect(field.readOnly).toBe(false);
});

function serveCompactPreview() {
    const state = serveMemory();
    state.page.sections[0].locked = false;
    const result = {
        kind: "memoryCompactPreview" as const,
        pageId: "p",
        heading: "Facts",
        revision: state.revision,
        fromHash: "a".repeat(64),
        fromChars: "Original memory".length,
        body: "Memory",
        bodyChars: "Memory".length,
    };
    io.runServerJob.mockResolvedValue(previewAnswer(result));
    return { state, result };
}
async function openCompactSection() {
    await open();
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
}

it.each([false, true])(
    "compares and applies compact text with the preview revision and hash (corrected=%s)",
    async (corrected) => {
        const { state, result } = serveCompactPreview();
        if (corrected) state.page.sections[0].userCorrected = true;
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) => {
            if (!url.endsWith("/edits")) return fetch(url, init, options);
            state.revision = "compacted";
            state.page.sections[0].body = "Memory";
            return Response.json({ kind: "pages", revision: state.revision, data: state.page });
        });
        await openCompactSection();
        const expectedConfirm = corrected
            ? language.structuredMemory.pages.compact.confirm
            : language.structuredMemory.pages.compact.confirmFirst;
        vi.mocked(alertConfirm).mockResolvedValueOnce(false);
        press("[data-memory-compact-preview]");
        await settle();
        expect(alertConfirm).toHaveBeenCalledWith(expectedConfirm);
        expect(io.runServerJob).not.toHaveBeenCalled();
        const confirmation = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
        press("[data-memory-compact-preview]");
        await settle();
        expect(io.runServerJob).not.toHaveBeenCalled();
        confirmation.resolve(true);
        await settle();
        expect(io.runServerJob).toHaveBeenCalledTimes(1);
        expect(io.runServerJob.mock.calls[0]).toMatchObject([
            ref,
            {
                kind: "command",
                command: {
                    type: "memoryCompactPreview",
                    pageId: "p",
                    heading: "Facts",
                    ...(corrected ? { allowUserCorrected: true } : {}),
                },
            },
        ]);
        if (!corrected) {
            expect(alertConfirm).not.toHaveBeenCalledWith(language.structuredMemory.pages.compact.confirm);
            expect(io.runServerJob.mock.calls[0][1].command).not.toHaveProperty("allowUserCorrected");
        }
        const comparison = query("[data-memory-compact-comparison]")!;
        expect(comparison.querySelector("[data-memory-compact-before]")?.textContent).toBe("Original memory");
        expect(comparison.querySelector("[data-memory-compact-after]")?.textContent).toBe("Memory");
        expect(comparison.textContent).toContain(language.structuredMemory.pages.compact.characters(15));
        expect(comparison.textContent).toContain(language.structuredMemory.pages.compact.characters(6));
        expect(sentEdits()).toEqual([]);
        press("[data-memory-compact-apply]");
        await settle();
        expect(sentEdits()).toEqual([
            {
                revision: result.revision,
                edit: {
                    kind: "sectionCompact",
                    pageId: "p",
                    heading: "Facts",
                    expectedBodyHash: result.fromHash,
                    body: "Memory",
                    ...(corrected ? { allowUserCorrected: true } : {}),
                },
            },
        ]);
        expect(query("[data-memory-compact-comparison]")).toBeNull();
        expect(query("[data-memory-section-body]")?.textContent).toBe("Memory");
    },
);

it("keeps a refused compact comparison until Discard without retrying the edit", async () => {
    serveCompactPreview();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) =>
        url.endsWith("/edits")
            ? Promise.resolve(Response.json({ error: "The section changed", reason: "changed" }, { status: 409 }))
            : fetch(url, init, options),
    );
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    press("[data-memory-compact-apply]");
    await settle();
    expect(sentEdits()).toHaveLength(1);
    expect(query("[data-memory-compact-before]")?.textContent).toBe("Original memory");
    expect(query("[data-memory-compact-after]")?.textContent).toBe("Memory");
    press("[data-memory-compact-discard]");
    await settle();
    expect(query("[data-memory-compact-comparison]")).toBeNull();
    expect(sentEdits()).toHaveLength(1);
});

it("shows notSmaller without Apply and lets the person discard the preview", async () => {
    const { result } = serveCompactPreview();
    const { body, bodyChars, ...base } = result;
    io.runServerJob.mockResolvedValue(previewAnswer({ ...base, outcome: "notSmaller" }));
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    expect(query("[data-memory-compact-comparison]")?.textContent).toContain(
        language.structuredMemory.pages.compact.notSmaller,
    );
    expect(query("[data-memory-compact-apply]")).toBeNull();
    press("[data-memory-compact-discard]");
    await settle();
    expect(query("[data-memory-compact-comparison]")).toBeNull();
    expect(sentEdits()).toEqual([]);
});

it.each(["revision", "length"] as const)(
    "disables compact Apply when the held section's %s differs from the preview",
    async (changed) => {
        const { result } = serveCompactPreview();
        io.runServerJob.mockResolvedValue(
            previewAnswer({
                ...result,
                ...(changed === "revision" ? { revision: "older" } : { fromChars: result.fromChars + 1 }),
            }),
        );
        await openCompactSection();
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        press("[data-memory-compact-preview]");
        await settle();
        expect(query("[data-memory-compact-after]")?.textContent).toBe("Memory");
        expect(query("[data-memory-compact-changed]")?.textContent).toBe(
            language.structuredMemory.pages.compact.changed,
        );
        expect(query("[data-memory-compact-apply]")?.closest("button")?.disabled).toBe(true);
        expect(sentEdits()).toEqual([]);
    },
);

it.each(["scene", "blank", "locked", "disputed"] as const)(
    "does not offer a compact preview for a %s section",
    async (reason) => {
        const { state } = serveCompactPreview();
        if (reason === "scene") state.page.type = "scene";
        if (reason === "blank") state.page.sections[0].body = " \n";
        if (reason === "locked" || reason === "disputed") state.page.sections[0][reason] = true;
        await openCompactSection();
        expect(query("[data-memory-compact-preview]")).toBeNull();
        expect(io.runServerJob).not.toHaveBeenCalled();
    },
);

it("renders Draft compaction only in Manage view with its explanatory tooltip", async () => {
    serveCompactPreview();
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-compact-preview]")).toBeNull();
    await choosePageView("manage");
    const label = query("[data-memory-compact-preview]")!;
    expect(label).not.toBeNull();
    expect(label.textContent).toBe(language.structuredMemory.pages.compact.action);
    expect(label.closest("button")?.title).toBe(language.structuredMemory.pages.compact.hint);
});

it("remembers first normal compaction confirmation across remounts in the session", async () => {
    serveCompactPreview();
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    expect(alertConfirm).toHaveBeenCalledWith(language.structuredMemory.pages.compact.confirmFirst);
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    press("[data-memory-compact-discard]");
    await settle();

    await unmount(instance!);
    mountedPanel.instance = undefined;
    await openCompactSection();
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    expect(io.runServerJob).toHaveBeenCalledTimes(2);
});

it("skips the first-use prompt on a normal section after confirming a userCorrected section", async () => {
    const { state } = serveCompactPreview();
    state.page.sections[0].userCorrected = true;
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.pages.compact.confirm);
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    press("[data-memory-compact-discard]");
    await settle();

    state.page.sections[0].userCorrected = false;
    await unmount(instance!);
    mountedPanel.instance = undefined;
    await openCompactSection();
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledTimes(1);
    expect(io.runServerJob).toHaveBeenCalledTimes(2);
});

it("still requires userCorrected confirmation even after a normal section was acknowledged", async () => {
    const { state } = serveCompactPreview();
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.structuredMemory.pages.compact.confirmFirst);
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
    press("[data-memory-compact-discard]");
    await settle();

    state.page.sections[0].userCorrected = true;
    await unmount(instance!);
    mountedPanel.instance = undefined;
    await openCompactSection();
    vi.mocked(alertConfirm).mockResolvedValueOnce(false);
    press("[data-memory-compact-preview]");
    await settle();
    expect(alertConfirm).toHaveBeenCalledTimes(2);
    expect(alertConfirm).toHaveBeenLastCalledWith(language.structuredMemory.pages.compact.confirm);
    expect(io.runServerJob).toHaveBeenCalledTimes(1);
});
