// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import {
    STRUCTURED_MEMORY_LIMITS as LIMITS,
    type MemoryPage,
    type MemoryThread,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryEdit,
} from "../../../../shared/structuredMemory.ts";
import {
    choosePageView,
    chooseTab,
    click,
    open,
    query,
    reads,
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
    // happy-dom does not match :checked on <option>; Svelte's <select bind:value> queries it on change.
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

function serveEntryPages() {
    let revCount = 1;
    let rev = `rev-${revCount}`;
    const threads: MemoryThread[] = [{ id: "t1", title: "Lighthouse Pact", who: ["alice"], state: "open" }];
    const pages: MemoryPage[] = [
        {
            id: "alice",
            type: "character",
            title: "Alice",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "identity", body: "Harbor pilot", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            entries: [
                {
                    id: "ent-1",
                    slot: "inventory",
                    label: "Brass Key",
                    text: "Unlocks pier shed",
                    targetPageId: "harbor",
                    targetThreadId: "t1",
                    locked: false,
                    unsupported: true,
                    userCorrected: true,
                    provenance: [],
                    sources: [],
                    updatedAt: 5,
                },
            ],
            links: [],
            history: [
                {
                    id: "h-ent-1",
                    heading: "inventory",
                    before: null,
                    entryId: "ent-1",
                    entryBefore: {
                        slot: "inventory",
                        label: "Brass Key",
                        text: "Lost key",
                        provenance: ["ev-1"],
                        sources: [],
                    },
                    kind: "change",
                    highlighted: false,
                    eventId: "ev-1",
                    at: 4,
                },
            ],
        },
        {
            id: "harbor",
            type: "location",
            title: "North Harbor",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "overview", body: "Misty harbor", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            links: [],
            history: [],
        },
    ];
    const contents = (): StructuredMemoryContentsAnswer => ({
        revision: rev,
        pages: pages.map(({ id, type, title }) => ({ id, type, title, bytes: 100 })),
        trash: [],
        events: [],
        threads: threads.map(({ id, title, state }) => ({ id, title, state, bytes: 50 })),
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
            unsupportedSections: pages[0].entries?.some((e) => e.unsupported) ? 1 : 0,
            overBudgetSections: 0,
        },
        unsupportedPages: pages[0].entries?.some((e) => e.unsupported) ? ["alice"] : [],
    });

    io.authFetch.mockImplementation(async (url, init) => {
        if (url === "/api/memory/structured/c/k") return Response.json(contents());
        if (url === "/api/memory/structured/c/k/records/pages/alice")
            return Response.json({ revision: rev, data: pages[0] });
        if (url === "/api/memory/structured/c/k/records/pages/harbor")
            return Response.json({ revision: rev, data: pages[1] });
        if (url.startsWith("/api/memory/structured/c/k/threads?")) {
            return Response.json({ revision: rev, threads, next: null, rebuild: null });
        }
        if (url.includes("/find?")) {
            return Response.json({
                revision: rev,
                hits: [
                    {
                        kind: "page",
                        id: "alice",
                        title: "Alice",
                        heading: "inventory",
                        excerpt: "Brass Key: Unlocks pier shed",
                        entryId: "ent-1",
                    },
                ],
                next: null,
            });
        }
        if (url === "/api/memory/structured/c/k/edits") {
            const { edit } = JSON.parse(init!.body as string) as { edit: StructuredMemoryEdit };
            rev = `rev-${++revCount}`;
            const alice = pages[0];
            if (edit.kind === "entryAdd") {
                const created = {
                    id: `ent-${revCount}`,
                    slot: edit.slot,
                    label: edit.label,
                    text: edit.text,
                    ...(edit.targetPageId ? { targetPageId: edit.targetPageId } : {}),
                    ...(edit.targetThreadId ? { targetThreadId: edit.targetThreadId } : {}),
                    locked: false,
                    userCorrected: true,
                    provenance: [],
                    sources: [],
                    updatedAt: 10,
                };
                alice.entries = [...(alice.entries ?? []), created];
            } else if (edit.kind === "entryEdit") {
                alice.entries = alice.entries!.map((e) => {
                    if (e.id !== edit.entryId) return e;
                    const next = { ...e, label: edit.label ?? e.label, text: edit.text ?? e.text };
                    if (edit.targetPageId === null) delete next.targetPageId;
                    else if (edit.targetPageId !== undefined) next.targetPageId = edit.targetPageId;
                    if (edit.targetThreadId === null) delete next.targetThreadId;
                    else if (edit.targetThreadId !== undefined) next.targetThreadId = edit.targetThreadId;
                    return next;
                });
            } else if (edit.kind === "entryLock") {
                alice.entries = alice.entries!.map((e) => (e.id === edit.entryId ? { ...e, locked: edit.locked } : e));
            } else if (edit.kind === "entryKeep") {
                alice.entries = alice.entries!.map((e) => {
                    if (e.id !== edit.entryId) return e;
                    const { unsupported: _u, ...rest } = e;
                    return rest;
                });
            } else if (edit.kind === "entryRelease") {
                alice.entries = alice.entries!.map((e) => {
                    if (e.id !== edit.entryId) return e;
                    const { userCorrected: _c, ...rest } = e;
                    return rest;
                });
            } else if (edit.kind === "entryDelete") {
                alice.entries = alice.entries!.filter((e) => e.id !== edit.entryId);
            }
            return Response.json({ revision: rev, kind: "pages", data: alice });
        }
        return Response.json({});
    });
    return () => rev;
}

it("renders, creates, warns at 500 chars, edits links, toggles flags, navigates, highlights search hits, and deletes entries", async () => {
    const currentRevision = serveEntryPages();
    await open();
    await chooseTab("pages");
    click('[data-memory-page="alice"]');
    await settle();
    await choosePageView("manage");

    // Verify existing entry, target links, flags, and entry history row
    const existing = target.querySelector('[data-memory-entry-id="ent-1"]')!;
    expect(existing.textContent).toContain("Brass Key");
    expect(existing.textContent).toContain("North Harbor");
    expect(existing.textContent).toContain("Lighthouse Pact");
    expect(target.querySelector('[data-memory-history-id="h-ent-1"]')?.textContent).toContain("Brass Key");

    // Navigate via targetPageId link button
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-page="harbor"]');
    await settle();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("North Harbor");

    // Search hit highlight selects character and marks entry
    typePageField("[data-memory-page-filter] input", "Unlocks pier");
    await settle();
    click("[data-memory-search-text]");
    await settle();
    click('[data-memory-find-kind="page"][data-memory-find-id="alice"]');
    await settle();
    expect(query('[data-memory-entry-id="ent-1"]')?.getAttribute("data-memory-entry-highlighted")).toBe("true");

    // Edit entry, check 500-char warning, and clear both links to none
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-edit]');
    flushSync();
    setInputValue("[data-memory-entry-text]", "x".repeat(LIMITS.entryTextWarningChars + 1));
    expect(query("[data-memory-entry-warning]")?.textContent).toBe(language.structuredMemory.entryLengthWarning);
    setInputValue("[data-memory-entry-text]", "Re-keyed lock");
    chooseSelect("[data-memory-entry-target-page]", "");
    chooseSelect("[data-memory-entry-target-thread]", "");
    click("[data-memory-entry-save]");
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "entryEdit",
        pageId: "alice",
        entryId: "ent-1",
        label: "Brass Key",
        text: "Re-keyed lock",
        targetPageId: null,
        targetThreadId: null,
    });

    // Lock, Keep and Release the existing entry.
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-lock]');
    await settle();
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-keep]');
    await settle();
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-release]');
    await settle();

    // Abilities slot renders with its English heading in Manage mode
    expect(query('[data-memory-entry-slot="abilities"]')?.textContent).toContain("Abilities and traits");

    // Add a new goal entry in goals slot
    click('[data-memory-entry-slot="goals"] [data-memory-entry-add]');
    flushSync();
    setInputValue('[data-memory-entry-slot="goals"] [data-memory-entry-label]', "Beacon");
    setInputValue('[data-memory-entry-slot="goals"] [data-memory-entry-text]', "Light the signal");
    chooseSelect('[data-memory-entry-slot="goals"] [data-memory-entry-target-page]', "harbor");
    click('[data-memory-entry-slot="goals"] [data-memory-entry-save]');
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "entryAdd",
        pageId: "alice",
        slot: "goals",
        label: "Beacon",
        text: "Light the signal",
        targetPageId: "harbor",
    });

    const revision = currentRevision();
    click('[data-memory-entry-id="ent-1"] [data-memory-entry-delete]');
    await settle();
    const edits = sentEdits();
    expect(edits.map(({ edit }) => edit.kind)).toEqual([
        "entryEdit",
        "entryLock",
        "entryKeep",
        "entryRelease",
        "entryAdd",
        "entryDelete",
    ]);

    const [path, request] = reads("edits").at(-1)!;
    expect(path).toBe("/api/memory/structured/c/k/edits");
    expect(request?.method).toBe("POST");
    expect(edits.at(-1)).toEqual({
        revision,
        edit: { kind: "entryDelete", pageId: "alice", entryId: "ent-1" },
    });
    expect(query('[data-memory-entry-id="ent-1"]')).toBeNull();
    expect(query('[data-memory-entry-slot="goals"] [data-memory-entry-id]')?.textContent).toContain("Beacon");

    await chooseTab("threads");
});
