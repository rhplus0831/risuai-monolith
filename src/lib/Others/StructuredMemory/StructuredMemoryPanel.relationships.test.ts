// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { beginLocalSend } from "src/ts/process/localSends";
import { requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import { selectChat } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { STRUCTURED_MEMORY_MODAL_WIDTH } from "../../../../shared/database.ts";
import type {
    StructuredMemoryRelationshipEvent,
    StructuredMemoryRelationshipStanding,
} from "../../../../shared/structuredMemory.ts";
import {
    chooseTab,
    click,
    deferred,
    open,
    query,
    ref,
    releases,
    revision,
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

const previousWidth = settings.ui.structuredMemoryModalWidth;
beforeEach(() => {
    settings.ui.structuredMemoryModalWidth = STRUCTURED_MEMORY_MODAL_WIDTH.default;
});
afterEach(() => {
    settings.ui.structuredMemoryModalWidth = previousWidth;
});

function seedRichRelationships(standings: StructuredMemoryRelationshipStanding[] = []) {
    const rev = revision(1);
    const pages = [
        { id: "alice", title: "Alice", type: "character", bytes: 100 },
        { id: "kael", title: "Kael", type: "character", bytes: 100 },
        { id: "mina", title: "Mina", type: "character", bytes: 100 },
        { id: "rian", title: "Rian", type: "character", bytes: 100 },
        { id: "serena", title: "Serena", type: "character", bytes: 100 },
        { id: "dante", title: "Dante", type: "character", bytes: 100 },
        { id: "noah", title: "Noah", type: "character", bytes: 100 },
        { id: "guild", title: "Dawn Guild", type: "faction", bytes: 100 },
        { id: "xss", title: "<script>alert(1)</script>Leo", type: "character", bytes: 100 },
    ];
    const relEvents: StructuredMemoryRelationshipEvent[] = [
        {
            id: "ev8",
            title: "Truce at Dawn",
            sourceIndex: 8,
            storyTime: "Day 4",
            grade: 4,
            shifts: [
                { from: "alice", to: "kael", direction: "guarded truce", note: "Holding back" },
                { from: "kael", to: "alice", direction: "conditional ally", note: "Needs answers" },
            ],
        },
        {
            id: "ev7",
            title: "Pier ambush",
            sourceIndex: 7,
            storyTime: "Day 3",
            grade: 5,
            shifts: [
                { from: "alice", to: "kael", direction: "trust", note: "Saved in ambush" },
                { from: "mina", to: "alice", direction: "reliant", note: "Stays close" },
                { from: "alice", to: "rian", direction: "guilt", note: "Injured defending her" },
            ],
        },
        {
            id: "ev6",
            title: "Checkpoint",
            sourceIndex: 6,
            storyTime: "Day 2",
            grade: 3,
            shifts: [
                { from: "alice", to: "serena", direction: "respect", note: "Sharp partner" },
                { from: "dante", to: "alice", direction: "rivalry", note: "Watches closely" },
                { from: "noah", to: "alice", direction: "quiet aid", note: "Slipped map" },
                { from: "alice", to: "guild", direction: "skeptical", note: "<b>Risky</b> contract" },
                { from: "xss", to: "alice", direction: "loyal", note: "<script>x=1</script>Oath" },
            ],
        },
    ];
    const findHits = relEvents.map((ev) => ({
        kind: "event" as const,
        id: ev.id,
        title: ev.title,
        sourceIndex: ev.sourceIndex,
        excerpt: "",
        mention: {
            grade: ev.grade,
            storyTime: ev.storyTime,
            knowledge: [],
            shifts: ev.shifts,
        },
    }));

    const baseFetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === `/api/memory/structured/${ref.chaId}/${ref.chatId}`) {
            return Response.json({
                revision: rev,
                pages,
                events: relEvents.map((ev) => ({ id: ev.id, title: ev.title, status: "active", bytes: 100 })),
                threads: [],
                runs: [],
                health: {
                    paused: false,
                    lastRunFailed: false,
                    storedStale: 0,
                    pendingRepairs: 0,
                    unsupportedSections: 0,
                    overBudgetSections: 0,
                },
            });
        }
        if (url.includes("/records/pages/")) {
            const id = url.split("/").pop()!;
            const page = pages.find((p) => p.id === id) ?? pages[0];
            return Response.json({
                revision: rev,
                data: {
                    id: page.id,
                    type: page.type,
                    title: page.title,
                    aliases: [],
                    contextMode: "auto",
                    sections: [],
                    links: [],
                    history: [],
                },
            });
        }
        if (url.startsWith(`/api/memory/structured/${ref.chaId}/${ref.chatId}/find?page=`)) {
            const pageId = new URL(url, "http://memory.test").searchParams.get("page")!;
            return Response.json({
                revision: rev,
                hits: findHits.filter((h) => h.mention.shifts.some((s) => s.from === pageId || s.to === pageId)),
                next: null,
            });
        }
        if (url === `/api/memory/structured/${ref.chaId}/${ref.chatId}/relationships`) {
            return Response.json({ revision: rev, events: relEvents, next: null });
        }
        if (url === `/api/memory/structured/${ref.chaId}/${ref.chatId}/relationship-standings`) {
            return Response.json({ revision: rev, standings, next: null });
        }
        if (url.startsWith(`/api/memory/structured/${ref.chaId}/${ref.chatId}/coverage`)) {
            return Response.json({
                revision: rev,
                events: relEvents.map((ev) => ({
                    id: ev.id,
                    title: ev.title,
                    status: "active",
                    messageIds: [],
                    sourceIndex: ev.sourceIndex,
                    sources: [],
                })),
                runs: [],
                next: null,
            });
        }
        if (url.startsWith(`/api/memory/structured/${ref.chaId}/${ref.chatId}/story`)) {
            return Response.json({
                revision: rev,
                events: relEvents.map((ev) => ({
                    id: ev.id,
                    summary: `Summary for ${ev.title}`,
                    storyTime: { text: ev.storyTime },
                    participants: [],
                    grade: ev.grade,
                })),
                next: null,
            });
        }
        return baseFetch(url, init, options);
    });
    return { pages, relEvents };
}

it("applies and clamps structuredMemoryModalWidth from display settings onto the panel dialog", async () => {
    seedRichRelationships();
    settings.ui.structuredMemoryModalWidth = 1280;
    await open();
    const dialog = query("[data-memory-panel]") as HTMLElement;
    expect(dialog.style.maxWidth).toBe("1280px");

    settings.ui.structuredMemoryModalWidth = 5000;
    flushSync();
    expect(dialog.style.maxWidth).toBe(`${STRUCTURED_MEMORY_MODAL_WIDTH.max}px`);

    settings.ui.structuredMemoryModalWidth = 100;
    flushSync();
    expect(dialog.style.maxWidth).toBe(`${STRUCTURED_MEMORY_MODAL_WIDTH.min}px`);
});

it("groups shifts by counterparty, caps initial rows, expands history, switches to 1-hop, and opens global network", async () => {
    seedRichRelationships();
    await open();
    click('[data-memory-page="alice"]');
    await settle();

    // 8 counterparties exist for Alice; initial cap shows 6 rows with show-all toggle.
    click("[data-memory-page-records] > summary");
    expect(target.querySelectorAll("[data-memory-page-shift-row]")).toHaveLength(6);
    click("[data-memory-page-shifts-all]");
    expect(target.querySelectorAll("[data-memory-page-shift-row]")).toHaveLength(8);

    // Kael is mutual: both directions appear inside one row.
    const kaelRow = query('[data-memory-page-shift-row="kael"]')!;
    expect(kaelRow.querySelector('[data-memory-page-shift="out"]')?.textContent).toContain("guarded truce");
    expect(kaelRow.querySelector('[data-memory-page-shift="in"]')?.textContent).toContain("conditional ally");

    // Expand Kael's row to inspect chronological history and jump to Timeline.
    kaelRow.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(kaelRow.querySelectorAll("[data-memory-relationship-history] li")).toHaveLength(3);

    // Direction filter "Mutual" leaves only Kael.
    const relText = language.structuredMemory.relationships;
    const mutualFilter = [...query("[data-memory-page-shifts]")!.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === relText.mutual,
    )!;
    mutualFilter.click();
    flushSync();
    expect(target.querySelectorAll("[data-memory-page-shift-row]")).toHaveLength(1);

    // Switch to 1-hop view, select Kael, and center on Kael.
    click('[data-memory-page-shifts-view="onehop"]');
    flushSync();
    click('[data-hop-other="kael"]');
    flushSync();
    const inspector = query("[data-memory-onehop-inspector]")!;
    expect(inspector.textContent).toContain("Kael");
    inspector.querySelectorAll("button")[0].click();
    await settle();
    expect(query('[data-memory-page="kael"]')?.getAttribute("aria-current")).toBe("true");

    // Jump to the global Relationships tab with Kael preselected.
    click("[data-memory-page-records] > summary");
    click("[data-memory-page-shifts-graph]");
    await settle();
    expect(query('[data-memory-panel="relationships"]')).not.toBeNull();
    expect(query('[data-memory-relationship-node-inspector="kael"]')).not.toBeNull();
});

function chooseOptionIndex(select: HTMLSelectElement, index: number) {
    const nativeQuerySelector = select.querySelector.bind(select);
    // happy-dom does not implement :checked on <option>; Svelte's <select bind:value> queries it on change.
    const spy = vi
        .spyOn(select, "querySelector")
        .mockImplementation((selector) =>
            selector === ":checked" ? (select.options[select.selectedIndex] ?? null) : nativeQuerySelector(selector),
        );
    select.selectedIndex = index;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    spy.mockRestore();
}

it("keeps the relationship search, filters and chosen node while a reply refreshes the same chat", async () => {
    const { pages } = seedRichRelationships();
    requestMemoryPanelTarget(ref, { tab: "relationships", id: "alice" });
    await open();
    expect(query('[data-memory-relationship-node-inspector="alice"]')).not.toBeNull();
    const filters = "[data-memory-relationships-filters]";
    click(`${filters} input[type="checkbox"]`);
    const search = query(`${filters} input[type="search"]`) as HTMLInputElement;
    search.value = "kael";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    query('[data-relationship-node="kael"]')!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    flushSync();
    expect(query('[data-memory-relationship-node-inspector="kael"]')).not.toBeNull();

    const release = beginLocalSend(ref)!;
    releases.push(release);
    flushSync();
    const fetch = io.authFetch.getMockImplementation()!;
    const pending = deferred<Response>();
    serveResponseAt("/api/memory/structured/c/k/relationship-standings", () => pending.promise);
    pages.find((page) => page.id === "kael")!.title = "Kael II";
    release();
    await settle();
    expect(query("[data-memory-relationships]")?.getAttribute("aria-busy")).toBe("true");
    expect(query(`${filters} input[type="search"]`)).toBe(search);
    pending.resolve(Response.json({ revision: revision(1), standings: [], next: null }));
    await settle();
    expect(query("[data-memory-relationships]")?.getAttribute("aria-busy")).toBe("false");
    expect(query('[data-memory-relationship-node-inspector="kael"]')?.textContent).toContain("Kael II");
    expect((query(`${filters} input[type="search"]`) as HTMLInputElement).value).toBe("kael");
    expect(query('[data-relationship-node="guild"]')).toBeNull();

    // Use the same graph data in another chat so identical IDs cannot hide a leaked selection.
    io.authFetch.mockImplementation((url, init, options) => fetch(url.replace("/c/other", "/c/k"), init, options));
    selectChat("c", "other");
    await settle();
    expect((query(`${filters} input[type="search"]`) as HTMLInputElement).value).toBe("");
    expect(query("[data-memory-relationship-node-inspector]")).toBeNull();
    expect(query('[data-relationship-node="guild"]')).not.toBeNull();
});

it("keeps zoom and a selected pair across fresh relationship data until its connection disappears", async () => {
    const { relEvents } = seedRichRelationships();
    await open();
    await chooseTab("relationships");
    const transform = () => query('[data-relationship-node="kael"]')!.getAttribute("transform");
    const initial = transform();
    click(`button[aria-label="${language.structuredMemory.relationships.zoomIn}"]`);
    const zoomed = transform();
    expect(zoomed).not.toBe(initial);
    const edge = query('[data-relationship-edge][aria-label^="Kael → Alice"]')!;
    edge.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flushSync();
    expect(query("[data-memory-relationship-pair-inspector]")).not.toBeNull();
    relEvents[0].shifts[1].direction = "trusted";
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-relationship-pair-inspector]")?.textContent).toContain("trusted");
    expect(transform()).toBe(zoomed);
    const rearrange = [...query("[data-memory-relationships]")!.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.relationships.rearrange,
    );
    rearrange!.click();
    flushSync();
    expect(transform()).toBe(initial);
    relEvents.length = 0;
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query("[data-memory-relationship-pair-inspector]")).toBeNull();
});

it("renders RelationshipsTab with constant screen-space fonts on zoom, filters, inspectors, and XSS-safe plain text", async () => {
    seedRichRelationships();
    await open();
    await chooseTab("relationships");

    const graph = query("[data-memory-relationships-graph]")!;
    expect(graph.querySelectorAll("[data-relationship-node]")).toHaveLength(9);

    // Show all labels, zoom out twice, and verify node/edge label font sizes stay >= 13 / 12.
    const relText = language.structuredMemory.relationships;
    const labelSelect = query(`select[aria-label="${relText.labels}"]`) as HTMLSelectElement;
    chooseOptionIndex(labelSelect, 1);

    const zoomOutBtn = query(`button[aria-label="${relText.zoomOut}"]`)!;
    zoomOutBtn.click();
    zoomOutBtn.click();
    flushSync();

    expect(Number(graph.querySelector("[data-relationship-node] text")?.getAttribute("font-size"))).toBe(13);
    expect(Number(graph.querySelector('g[aria-hidden="true"] text')?.getAttribute("font-size"))).toBe(12);

    // Large font toggle raises node/edge font sizes to 15 / 13.5.
    const fontSelect = query(`select[aria-label="${relText.font}"]`) as HTMLSelectElement;
    chooseOptionIndex(fontSelect, 1);
    expect(Number(graph.querySelector("[data-relationship-node] text")?.getAttribute("font-size"))).toBe(15);
    expect(Number(graph.querySelector('g[aria-hidden="true"] text')?.getAttribute("font-size"))).toBe(13.5);

    // XSS-safe rendering: script/b tags remain plain text, never executed or parsed as HTML elements.
    expect(graph.textContent).toContain("<script>alert(1)</script>Leo");
    expect(graph.querySelector("script")).toBeNull();
    expect(graph.querySelector("b")).toBeNull();

    // Filters: onlyCharacters hides faction node ("guild"), mutualOnly leaves only Alice <-> Kael.
    const filterCheckboxes = [
        ...query("[data-memory-relationships-filters]")!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ];
    filterCheckboxes[0].click();
    flushSync();
    expect(graph.querySelectorAll("[data-relationship-node]")).toHaveLength(8);
    filterCheckboxes[1].click();
    flushSync();
    expect(graph.querySelectorAll("[data-relationship-node]")).toHaveLength(2);
    filterCheckboxes[1].click();
    filterCheckboxes[0].click();
    flushSync();
    expect(graph.querySelectorAll("[data-relationship-node]")).toHaveLength(9);

    // Pointer-capture-safe node selection (pointerdown + pointerup without move) opens node inspector.
    const kaelNode = query('[data-relationship-node="kael"]')!;
    kaelNode.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
    kaelNode.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }));
    flushSync();
    expect(query('[data-memory-relationship-node-inspector="kael"]')).not.toBeNull();

    // Clicking an edge opens pair inspector and clicking event jumps to Timeline.
    const firstEdge = query("[data-relationship-edge]")!;
    firstEdge.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2 }));
    firstEdge.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 2 }));
    flushSync();
    const pairInspector = query("[data-memory-relationship-pair-inspector]")!;
    pairInspector.querySelector<HTMLButtonElement>("[data-memory-relationship-event]")!.click();
    await settle();
    expect(query('[data-memory-panel="timeline"]')).not.toBeNull();
});

it("renders 0-shift page standings as distinct edges, separates current standing from shifts, and keeps name entries out of graph nodes", async () => {
    const standings: StructuredMemoryRelationshipStanding[] = [
        {
            from: "kael",
            id: "rel-serena",
            target: { kind: "page", pageId: "serena", fallbackName: "Serena" },
            standing: "Old sword instructors from the academy",
            updatedAt: 50,
            locked: true,
        },
        {
            from: "kael",
            id: "rel-innkeeper",
            target: { kind: "name", name: "Dockside Quartermaster" },
            standing: "Owes two silver coins",
            updatedAt: 51,
            userCorrected: true,
        },
    ];
    seedRichRelationships(standings);
    await open();
    await chooseTab("relationships");

    const graph = query("[data-memory-relationships-graph]")!;
    // Unlinked "Dockside Quartermaster" never creates a graph node.
    expect(graph.querySelectorAll("[data-relationship-node]")).toHaveLength(9);
    const standingEdge = query('[data-relationship-edge-kind="standing"]');
    expect(standingEdge).not.toBeNull();
    expect(standingEdge!.querySelector("path")?.getAttribute("stroke-dasharray")).toBe("5 4");

    // Inspecting Kael shows Current Standing, Unlinked Relationships, and Relationship Shifts (without counting standings as shifts).
    const kaelNode = query('[data-relationship-node="kael"]')!;
    kaelNode.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 11 }));
    kaelNode.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 11 }));
    flushSync();
    const nodeInspector = query('[data-memory-relationship-node-inspector="kael"]')!;
    expect(nodeInspector.querySelector("[data-memory-relationship-node-standings]")?.textContent).toContain(
        "Old sword instructors from the academy",
    );
    expect(nodeInspector.querySelector("[data-memory-relationship-unlinked]")?.textContent).toContain(
        "Dockside Quartermaster",
    );
    expect(nodeInspector.querySelector("[data-memory-relationship-unlinked]")?.textContent).toContain(
        language.structuredMemory.relationships.unlinkedBadge,
    );
    const nodeShifts = nodeInspector.querySelector("[data-memory-relationship-node-shifts]")!;
    expect(nodeShifts.textContent).toContain(language.structuredMemory.relationships.shiftCount(3));
    expect(nodeShifts.textContent).not.toContain("Serena");

    // Opening the standing-only edge shows Current Standing and empty shifts notice.
    standingEdge!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 12 }));
    standingEdge!.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 12 }));
    flushSync();
    const pairInspector = query("[data-memory-relationship-pair-inspector]")!;
    expect(pairInspector.querySelector("[data-memory-relationship-pair-standings]")?.textContent).toContain(
        "Old sword instructors from the academy",
    );
    expect(pairInspector.querySelector("[data-memory-relationship-pair-shifts]")?.textContent).toContain(
        language.structuredMemory.relationships.noShiftsForPair,
    );

    // Filtering minShifts to 1+ hides the standing-only edge cleanly.
    const minShiftsSelect = query(
        `select[aria-label="${language.structuredMemory.relationships.minShiftsLabel}"]`,
    ) as HTMLSelectElement;
    chooseOptionIndex(minShiftsSelect, 1);
    expect(query('[data-relationship-edge-kind="standing"]')).toBeNull();
});
