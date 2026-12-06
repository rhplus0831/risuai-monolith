// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { findChat } from "src/ts/storage/chatStore.svelte";
import {
    STRUCTURED_MEMORY_LIMITS,
    type MemoryPage,
    type StructuredMemoryContentsAnswer,
} from "../../../../shared/structuredMemory.ts";
import {
    changeSelect,
    choosePageView,
    click,
    open,
    press,
    query,
    ref,
    sentEdits,
    settle,
    setupStructuredMemoryPanel,
    target,
    timelineCoverageRoute,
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
afterEach(() => {
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
});

function serveCharacterRelationships(extraPages: MemoryPage[] = []) {
    let revisionCount = 1;
    const nextRev = () => `rev-${++revisionCount}`;
    const pages: MemoryPage[] = [
        {
            id: "alice",
            type: "character",
            title: "Alice",
            aliases: ["Al"],
            contextMode: "auto",
            sections: [
                {
                    heading: "identity",
                    body: "Ranger from the northern watch",
                    provenance: ["e1"],
                    sources: [{ messageId: "u0", hash: "h0", index: 0 }],
                    locked: false,
                    updatedAt: 1,
                },
            ],
            relationships: [
                {
                    id: "rel-bob",
                    target: { kind: "page", pageId: "bob", fallbackName: "Bob" },
                    standing: "Trusted sparring partner",
                    provenance: ["e1"],
                    sources: [{ messageId: "u0", hash: "h0", index: 0 }],
                    locked: false,
                    userCorrected: true,
                    updatedAt: 10,
                },
                {
                    id: "rel-npc",
                    target: { kind: "name", name: "Dockmaster" },
                    standing: "Owes harbor dues",
                    provenance: ["e-retracted"],
                    sources: [],
                    locked: false,
                    unsupported: true,
                    updatedAt: 11,
                },
            ],
            links: ["bob"],
            history: [
                {
                    id: "hist-npc-1",
                    heading: "relationships",
                    before: null,
                    relationshipId: "rel-npc",
                    relationshipBefore: null,
                    kind: "create",
                    highlighted: true,
                    eventId: "e-retracted",
                    at: 11,
                },
            ],
        },
        {
            id: "bob",
            type: "character",
            title: "Bob",
            aliases: [],
            contextMode: "auto",
            sections: [],
            relationships: [],
            links: [],
            history: [],
        },
        {
            id: "carol",
            type: "character",
            title: "Carol",
            aliases: [],
            contextMode: "auto",
            sections: [],
            relationships: [],
            links: [],
            history: [],
        },
        ...extraPages,
    ];
    const events: StructuredMemoryContentsAnswer["events"] = [
        { id: "e1", title: "Arrival", status: "active", bytes: 100 },
        { id: "e-retracted", title: "Old rumor", status: "retracted", bytes: 100 },
    ];
    const baseFetch = io.authFetch.getMockImplementation()!;
    const state = { revision: "rev-1", pages, events };
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === timelineCoverageRoute || url.includes("/coverage")) {
            return Response.json({
                revision: state.revision,
                events: state.events.map((ev) => ({
                    ...ev,
                    messageIds: ["u0"],
                    sourceIndex: 0,
                    sources: [],
                })),
                runs: [],
                next: null,
            });
        }
        if (url === "/api/memory/structured/c/k") {
            const unsupportedCount = state.pages.reduce(
                (acc, p) =>
                    acc +
                    p.sections.filter((s) => s.unsupported).length +
                    (p.relationships ?? []).filter((r) => r.unsupported).length,
                0,
            );
            const contents: StructuredMemoryContentsAnswer = {
                revision: state.revision,
                pages: state.pages.map(({ id, type, title }) => ({ id, type, title, bytes: 100 })),
                trash: [],
                events: state.events,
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
                    unsupportedSections: unsupportedCount,
                    overBudgetSections: 0,
                },
                unsupportedPages: state.pages
                    .filter(
                        (p) =>
                            p.sections.some((s) => s.unsupported) || (p.relationships ?? []).some((r) => r.unsupported),
                    )
                    .map((p) => p.id),
            };
            return Response.json(contents);
        }
        if (url.includes("/records/pages/")) {
            const id = url.split("/").pop()!;
            return Response.json({
                revision: state.revision,
                data: state.pages.find((p) => p.id === id)!,
            });
        }
        if (url.startsWith("/api/memory/structured/c/k/find?page=")) {
            return Response.json({ revision: state.revision, hits: [], next: null });
        }
        if (url === "/api/memory/structured/c/k/edits") {
            const body = JSON.parse(String(init?.body));
            const edit = body.edit;
            const alice = state.pages[0];
            state.revision = nextRev();
            if (edit.kind === "relationshipEdit") {
                const rel = alice.relationships!.find((r) => r.id === edit.relationshipId)!;
                if (edit.standing !== undefined) {
                    alice.history = [
                        ...alice.history,
                        {
                            id: `h-${state.revision}`,
                            heading: "relationships",
                            before: null,
                            relationshipId: rel.id,
                            relationshipBefore: {
                                target: rel.target,
                                standing: rel.standing,
                                provenance: rel.provenance,
                                sources: rel.sources,
                            },
                            kind: "edit",
                            highlighted: false,
                            at: 20,
                        },
                    ];
                    rel.standing = edit.standing;
                    rel.userCorrected = true;
                }
                if (edit.target !== undefined) rel.target = edit.target;
            } else if (edit.kind === "relationshipAdd") {
                alice.relationships = [
                    ...(alice.relationships ?? []),
                    {
                        id: "rel-added",
                        target: edit.target,
                        standing: edit.standing,
                        provenance: [],
                        sources: [],
                        locked: false,
                        userCorrected: true,
                        updatedAt: 30,
                    },
                ];
            } else if (edit.kind === "relationshipLock") {
                const rel = alice.relationships!.find((r) => r.id === edit.relationshipId)!;
                rel.locked = edit.locked;
            } else if (edit.kind === "relationshipRelease") {
                const rel = alice.relationships!.find((r) => r.id === edit.relationshipId)!;
                delete rel.userCorrected;
            } else if (edit.kind === "relationshipDelete") {
                alice.relationships = alice.relationships!.filter((r) => r.id !== edit.relationshipId);
            } else if (edit.kind === "relationshipKeep") {
                const rel = alice.relationships!.find((r) => r.id === edit.relationshipId)!;
                delete rel.unsupported;
                if (edit.preserve) rel.userCorrected = true;
            } else if (edit.kind === "sectionAdd") {
                alice.sections = [
                    ...alice.sections,
                    {
                        heading: edit.heading,
                        body: edit.body,
                        provenance: [],
                        sources: [],
                        locked: false,
                        userCorrected: true,
                        updatedAt: 40,
                    },
                ];
                return Response.json({ revision: state.revision, kind: "pages", data: alice });
            } else if (edit.kind === "sectionDelete") {
                alice.sections = alice.sections.filter((s) => s.heading !== edit.heading);
                return Response.json({ revision: state.revision, kind: "pages", data: alice });
            } else if (edit.kind === "page") {
                const targetPage = state.pages.find((p) => p.id === edit.pageId)!;
                if ("placePageId" in edit) {
                    if (edit.placePageId === null) delete targetPage.placePageId;
                    else targetPage.placePageId = edit.placePageId;
                }
                return Response.json({ revision: state.revision, kind: "pages", data: targetPage });
            }
            return Response.json({ revision: state.revision, kind: "pages", data: alice });
        }
        if (url === "/api/memory/structured/c/k/page-tools") {
            state.revision = nextRev();
            return Response.json({
                revision: state.revision,
                data: {
                    id: "split-out",
                    type: "character",
                    title: "Alice Split",
                    aliases: [],
                    contextMode: "auto",
                    sections: [],
                    relationships: state.pages[0].relationships,
                    links: [],
                    history: [],
                },
            });
        }
        if (url === "/api/memory/structured/c/k/revert") {
            const body = JSON.parse(String(init?.body));
            state.revision = nextRev();
            state.pages[0].relationships = state.pages[0].relationships!.filter((r) => r.id !== "rel-npc");
            state.pages[0].history = state.pages[0].history.map((entry) =>
                entry.id === body.historyId ? { ...entry, revertedBy: "user" } : entry,
            );
            return Response.json({ revision: state.revision, data: state.pages[0], reverted: true, laterEvents: 0 });
        }
        return baseFetch(url, init, options);
    });
    return state;
}

function chooseSelectValue(selector: string, value: string) {
    const select = target.querySelector<HTMLSelectElement>(selector)!;
    expect(select).not.toBeNull();
    const nativeQuerySelector = select.querySelector.bind(select);
    // happy-dom does not match :checked on <option>; Svelte's <select bind:value> queries it on change.
    const spy = vi
        .spyOn(select, "querySelector")
        .mockImplementation((sel) =>
            sel === ":checked"
                ? ([...select.options].find((o) => o.value === value) ?? null)
                : nativeQuerySelector(sel),
        );
    changeSelect(selector, value);
    spy.mockRestore();
}

it("renders structured relationships in Read view with clickable targets, unlinked badges, and folding past 8 rows", async () => {
    const state = serveCharacterRelationships();
    state.pages[0].relationships = Array.from({ length: 10 }, (_, idx) => ({
        id: `rel-${idx}`,
        target: idx === 0 ? { kind: "page", pageId: "bob" } : { kind: "name", name: `Contact ${idx}` },
        standing: `Standing note ${idx}`,
        provenance: [],
        sources: [],
        locked: idx === 0,
        updatedAt: idx,
    }));
    await open();
    click('[data-memory-page="alice"]');
    await settle();

    const readBlock = query("[data-memory-relationships-read]")!;
    expect(readBlock).not.toBeNull();
    expect(readBlock.querySelectorAll("[data-memory-relationship-row]")).toHaveLength(8);
    expect(query('[data-memory-relationship-row="rel-1"]')?.textContent).toContain(
        language.structuredMemory.pages.relationships.unlinked,
    );

    press("[data-memory-relationships-all]");
    expect(readBlock.querySelectorAll("[data-memory-relationship-row]")).toHaveLength(10);

    // Linked page target navigates directly to Bob's page.
    readBlock.querySelector<HTMLButtonElement>('[data-memory-relationship-row="rel-0"] button')!.click();
    await settle();
    expect(query('[data-memory-page="bob"]')?.getAttribute("aria-current")).toBe("true");
});

it("manages per-target relationships, warns cleanly at 500+ chars without blocking, exports lorebook, and includes relationships in Split", async () => {
    serveCharacterRelationships();
    await open();
    click('[data-memory-page="alice"]');
    await settle();
    await choosePageView("manage");

    // History formats relationship target name cleanly.
    expect(target.querySelector('[data-memory-history-id="hist-npc-1"]')?.textContent).toContain(
        `${language.structuredMemory.pages.headings.relationships} (Dockmaster)`,
    );

    // Edit rel-bob past 500 chars: shows non-blocking warning while typing, allows save, and keeps warning persistently on the row.
    const longStanding = "A".repeat(STRUCTURED_MEMORY_LIMITS.relationshipStandingWarningChars + 10);
    click('[data-memory-relationship-row="rel-bob"] [data-memory-relationship-edit]');
    flushSync();
    typePageField("[data-memory-relationship-text] textarea", longStanding);
    expect(query('[data-memory-relationship-row="rel-bob"] [data-memory-relationship-long]')?.textContent).toContain(
        String(STRUCTURED_MEMORY_LIMITS.relationshipStandingWarningChars),
    );
    const saveBtn = query("[data-memory-relationship-save]")!.closest("button")!;
    expect(saveBtn.disabled).toBe(false);
    saveBtn.click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "relationshipEdit",
        pageId: "alice",
        relationshipId: "rel-bob",
        standing: longStanding,
    });
    expect(query('[data-memory-relationship-row="rel-bob"] [data-memory-relationship-long]')).not.toBeNull();

    // Link rel-npc (name -> page) to Carol.
    click('[data-memory-relationship-row="rel-npc"] [data-memory-relationship-link]');
    flushSync();
    chooseSelectValue("[data-memory-relationship-link-form] select", "carol");
    const linkSave = [...query("[data-memory-relationship-link-form]")!.querySelectorAll("button")].at(-1)!;
    linkSave.click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "relationshipEdit",
        pageId: "alice",
        relationshipId: "rel-npc",
        target: { kind: "page", pageId: "carol" },
    });

    // Lock, release userCorrected, and add a name-only relationship.
    const lockInput = query('[data-memory-relationship-row="rel-bob"] input[type="checkbox"]') as HTMLInputElement;
    lockInput.click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "relationshipLock",
        pageId: "alice",
        relationshipId: "rel-bob",
        locked: true,
    });

    click('[data-memory-relationship-row="rel-bob"] [data-memory-flag="userCorrected"]');
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "relationshipRelease",
        pageId: "alice",
        relationshipId: "rel-bob",
    });

    click("[data-memory-relationship-add]");
    flushSync();
    const nameModeRadio = query(
        '[data-memory-relationship-add-form] input[type="radio"][value="name"]',
    ) as HTMLInputElement;
    nameModeRadio.click();
    flushSync();
    typePageField("[data-memory-relationship-target-name]", "Harbor Guard");
    typePageField("[data-memory-relationship-text] textarea", "Suspicious of smuggled crates");
    click("[data-memory-relationship-add-save]");
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "relationshipAdd",
        pageId: "alice",
        target: { kind: "name", name: "Harbor Guard" },
        standing: "Suspicious of smuggled crates",
    });

    // Export to localLore includes structured relationships.
    press("[data-memory-export-lore]");
    flushSync();
    const lore = findChat(ref)!.localLore!;
    expect(lore.at(-1)!.content).toContain(`## ${language.structuredMemory.pages.headings.relationships}`);
    expect(lore.at(-1)!.content).toContain(`- Bob: ${longStanding}`);

    // Split form offers "relationships" when structured relationships exist alongside a section.
    press("[data-memory-split-open]");
    flushSync();
    expect(query('[data-memory-split-heading="relationships"]')).not.toBeNull();
    click('[data-memory-split-heading="relationships"] input');
    typePageField("[data-memory-split-title] input", "Alice Split");
    press("[data-memory-split]");
    await settle();
    expect(
        io.authFetch.mock.calls.some(
            ([url, init]) =>
                url.endsWith("/page-tools") && JSON.parse(String(init?.body)).tool.headings.includes("relationships"),
        ),
    ).toBe(true);
});

it("resolves unsupported relationships via Keep and Revert in the Unsupported tab", async () => {
    serveCharacterRelationships();
    await open();
    const unsupportedBtn = [...target.querySelectorAll<HTMLButtonElement>("[data-segment-btn]")].find((b) =>
        b.textContent?.startsWith(language.structuredMemory.panel.unsupported),
    )!;
    unsupportedBtn.click();
    await settle();
    expect(query('[data-memory-panel="unsupported"]')).not.toBeNull();

    const npcRow = query('[data-memory-relationship-row="rel-npc"]')!;
    expect(npcRow).not.toBeNull();
    expect(npcRow.querySelector("[data-memory-relationship-revert]")).not.toBeNull();

    click("[data-memory-keep-all]");
    await settle();
    expect(sentEdits().map((req) => req.edit.kind)).toContain("relationshipKeep");
});

it("supports adding missing character slots, deleting non-scene sections, and managing scene location links", async () => {
    serveCharacterRelationships([
        {
            id: "harbor",
            type: "location",
            title: "North Harbor",
            aliases: [],
            contextMode: "auto",
            sections: [],
            links: [],
            history: [],
        },
        {
            id: "scene",
            type: "scene",
            title: "Scene",
            aliases: [],
            contextMode: "always",
            participants: ["alice"],
            placePageId: "harbor",
            sections: [
                { heading: "place", body: "North Harbor", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            links: [],
            history: [],
        },
    ]);
    await open();
    click('[data-memory-page="alice"]');
    await settle();

    await choosePageView("manage");
    press("[data-memory-section-add]");
    flushSync();
    chooseSelectValue("[data-memory-section-add-heading] select", "currentState");
    typePageField("[data-memory-section-add-body] textarea", "Protect the harbor");
    press("[data-memory-section-add-save]");
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "sectionAdd",
        pageId: "alice",
        heading: "currentState",
        body: "Protect the harbor",
    });

    click('[data-memory-section-delete="currentState"]');
    await settle();
    expect(alertConfirm).toHaveBeenCalled();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "sectionDelete",
        pageId: "alice",
        heading: "currentState",
    });

    // Switch to Scene: Read view links North Harbor; Manage view selector clears placePageId.
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("read");
    expect(query('[data-memory-scene-place-link="harbor"]')?.textContent).toContain("North Harbor");

    await choosePageView("manage");
    chooseSelectValue("[data-memory-scene-place-page]", "");
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "page",
        pageId: "scene",
        placePageId: null,
    });
});
