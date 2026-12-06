// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import { findChat } from "src/ts/storage/chatStore.svelte";
import {
    type MemoryPage,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryEdit,
    type StructuredMemoryPageTool,
} from "../../../../shared/structuredMemory.ts";
import {
    changeSelect,
    choosePageView,
    chooseTab,
    click,
    open,
    press,
    query,
    ref,
    sentEdits,
    settle,
    setupStructuredMemoryPanel,
    target,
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
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(true);
});

function setInputValue(selector: string, value: string) {
    const el = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!el) throw new Error(`Missing ${selector}`);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

function chooseSelect(selectSelector: string, value: string) {
    const select = target.querySelector<HTMLSelectElement>(selectSelector);
    if (!select) throw new Error(`Missing ${selectSelector}`);
    const nativeQuerySelector = select.querySelector.bind(select);
    const spy = vi
        .spyOn(select, "querySelector")
        .mockImplementation((sel) =>
            sel === ":checked"
                ? ([...select.options].find((o) => o.value === value) ?? null)
                : nativeQuerySelector(sel),
        );
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    spy.mockRestore();
}

function serveTypedPages() {
    let revCount = 1;
    let rev = `rev-${revCount}`;
    const pages: MemoryPage[] = [
        {
            id: "harbor",
            type: "location",
            title: "Harbor",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "overview", body: "Busy port", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            entries: [
                {
                    id: "ent-occ-1",
                    slot: "occupants",
                    label: "Ada",
                    text: "Harbor pilot on watch",
                    targetPageId: "ada",
                    locked: false,
                    provenance: [],
                    sources: [],
                    updatedAt: 3,
                },
            ],
            links: [],
            history: [],
        },
        {
            id: "ada",
            type: "character",
            title: "Ada",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "identity", body: "Pilot", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            links: [],
            history: [],
        },
        {
            id: "journal",
            type: "note",
            title: "Field Note",
            aliases: [],
            contextMode: "auto",
            sections: [{ heading: "Initial", body: "Draft", provenance: [], sources: [], locked: false, updatedAt: 1 }],
            links: [],
            history: [],
        },
    ];
    const toolRequests: StructuredMemoryPageTool[] = [];
    const contents = (): StructuredMemoryContentsAnswer => ({
        revision: rev,
        pages: pages.map(({ id, type, title }) => ({ id, type, title, bytes: 100 })),
        trash: [],
        events: [],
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
            unsupportedSections: 0,
            overBudgetSections: 0,
        },
        unsupportedPages: [],
    });

    io.authFetch.mockImplementation(async (url, init) => {
        if (url === "/api/memory/structured/c/k") return Response.json(contents());
        const match = url.match(/\/api\/memory\/structured\/c\/k\/records\/pages\/([^/]+)$/);
        if (match) {
            const found = pages.find(({ id }) => id === match[1]);
            return found ? Response.json({ revision: rev, data: found }) : new Response("Missing", { status: 404 });
        }
        if (url === "/api/memory/structured/c/k/page-tools") {
            const { tool } = JSON.parse(init!.body as string) as { tool: StructuredMemoryPageTool };
            toolRequests.push(tool);
            rev = `rev-${++revCount}`;
            if (tool.kind === "create") {
                const created: MemoryPage = {
                    id: `created-${revCount}`,
                    type: tool.type ?? "note",
                    title: tool.title,
                    aliases: [],
                    contextMode: "auto",
                    namedByUser: true,
                    sections: [
                        {
                            heading: tool.heading,
                            body: tool.body,
                            provenance: [],
                            sources: [],
                            locked: false,
                            userCorrected: true,
                            updatedAt: 10,
                        },
                    ],
                    links: [],
                    history: [],
                };
                pages.push(created);
                return Response.json({ revision: rev, data: created });
            }
            return Response.json({ revision: rev, data: pages[0] });
        }
        if (url === "/api/memory/structured/c/k/edits") {
            const { edit } = JSON.parse(init!.body as string) as { edit: StructuredMemoryEdit };
            rev = `rev-${++revCount}`;
            const page = pages.find(({ id }) => id === ("pageId" in edit ? edit.pageId : ""))!;
            if (edit.kind === "sectionAdd") {
                page.sections.push({
                    heading: edit.heading,
                    body: edit.body,
                    provenance: [],
                    sources: [],
                    locked: false,
                    userCorrected: true,
                    updatedAt: 20,
                });
            } else if (edit.kind === "entryAdd") {
                page.entries = [
                    ...(page.entries ?? []),
                    {
                        id: `ent-${revCount}`,
                        slot: edit.slot,
                        label: edit.label,
                        text: edit.text,
                        ...(edit.targetPageId ? { targetPageId: edit.targetPageId } : {}),
                        locked: false,
                        userCorrected: true,
                        provenance: [],
                        sources: [],
                        updatedAt: 20,
                    },
                ];
            }
            return Response.json({ revision: rev, kind: "pages", data: page });
        }
        return Response.json({});
    });
    return { pages, toolRequests };
}

it("preserves compatible prose headings and free-heading drafts when switching new-page types", async () => {
    const { toolRequests } = serveTypedPages();
    await open();
    await chooseTab("pages");
    press("[data-memory-new-note]");

    // Type a free heading while note is selected, switch through compatible typed pages, then return to note.
    typePageField("[data-memory-new-note-heading] input", "Custom free heading");
    changeSelect("[data-memory-new-note-type]", "location");
    expect(query("[data-memory-new-note-heading] input")).toBeNull();
    chooseSelect("[data-memory-new-note-heading] select", "currentState");
    changeSelect("[data-memory-new-note-type]", "faction");
    expect(target.querySelector<HTMLSelectElement>("[data-memory-new-note-heading] select")?.value).toBe(
        "currentState",
    );
    changeSelect("[data-memory-new-note-type]", "concept");
    expect(target.querySelector<HTMLSelectElement>("[data-memory-new-note-heading] select")?.value).toBe("overview");

    changeSelect("[data-memory-new-note-type]", "note");
    expect(target.querySelector<HTMLInputElement>("[data-memory-new-note-heading] input")?.value).toBe(
        "Custom free heading",
    );

    typePageField("[data-memory-new-note-title] input", "Port Charter");
    typePageField("[data-memory-new-note-body] textarea", "Docking rules.");
    press("[data-memory-new-note-save]");
    await settle();
    expect(toolRequests).toEqual([
        { kind: "create", type: "note", title: "Port Charter", heading: "Custom free heading", body: "Docking rules." },
    ]);
});

it("manages typed prose slots and structured entry lists on non-character pages and exports them to localLore", async () => {
    serveTypedPages();
    await open();
    await chooseTab("pages");

    // Read view of Harbor location shows both overview prose and structured occupants entries with localized labels.
    click('[data-memory-page="harbor"]');
    await settle();
    expect(target.textContent).toContain(language.structuredMemory.pages.headings.overview);
    expect(target.textContent).toContain(language.structuredMemory.pages.headings.occupants);
    expect(target.textContent).toContain("Harbor pilot on watch");

    // Manage view offers only missing prose slots ("currentState") via SelectInput, and allows adding a features entry.
    await choosePageView("manage");
    press("[data-memory-section-add]");
    expect(query("[data-memory-section-add-heading] input")).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLOptionElement>("[data-memory-section-add-heading] option")].map(
            ({ value }) => value,
        ),
    ).toEqual(["currentState"]);
    typePageField("[data-memory-section-add-body] textarea", "Crowded piers");
    press("[data-memory-section-add-save]");
    await settle();

    click('[data-memory-entry-slot="features"] [data-memory-entry-add]');
    flushSync();
    setInputValue('[data-memory-entry-slot="features"] [data-memory-entry-label]', "Beacon");
    setInputValue('[data-memory-entry-slot="features"] [data-memory-entry-text]', "Guides ships in fog");
    click('[data-memory-entry-slot="features"] [data-memory-entry-save]');
    await settle();

    expect(sentEdits().map(({ edit }) => edit)).toEqual([
        { kind: "sectionAdd", pageId: "harbor", heading: "currentState", body: "Crowded piers" },
        { kind: "entryAdd", pageId: "harbor", slot: "features", label: "Beacon", text: "Guides ships in fog" },
    ]);

    // Export to localLore includes structured entries from non-character typed pages.
    press("[data-memory-export-lore]");
    const chat = findChat(ref);
    const exported = chat?.localLore?.at(-1)?.content ?? "";
    expect(exported).toContain(language.structuredMemory.pages.headings.occupants);
    expect(exported).toContain("- Ada: Harbor pilot on watch");
    expect(exported).toContain(language.structuredMemory.pages.headings.features);
    expect(exported).toContain("- Beacon: Guides ships in fog");

    // Note page keeps free-heading TextInput for sectionAdd and renders no structured entry lists.
    click('[data-memory-page="journal"]');
    await settle();
    await choosePageView("manage");
    expect(query("[data-memory-entry-slot]")).toBeNull();
    press("[data-memory-section-add]");
    expect(query("[data-memory-section-add-heading] select")).toBeNull();
    expect(query("[data-memory-section-add-heading] input")).not.toBeNull();
});
