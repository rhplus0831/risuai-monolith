// @vitest-environment happy-dom
import { expectNoChatWork } from "src/ts/storage/tests/expectNoChatWork";
import { flushSync } from "svelte";
import { zipSync, strToU8 } from "fflate";
import { activateLore } from "../../../../shared/lore/activation.ts";
import { expect, it, vi } from "vitest";
import type { Chat } from "../../../../shared/database.ts";
import { language } from "src/lang";
import { characterList } from "src/ts/storage/characterStore.svelte";
import {
    findChat,
    applyRemoteCollection,
    currentChatRef,
    seedChats,
    selectChat,
    setMessageText,
    setChatMeta,
    takeChatWork,
    ackChatWork,
} from "src/ts/storage/chatStore.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { alertConfirm, alertError } from "src/ts/alert";
import { chatStatusKey, memoryHealthStates } from "src/ts/process/chatStatus.svelte";
import { readStructuredMemoryContents, requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import {
    CHARACTER_PROSE_SLOTS,
    CHARACTER_SECTION_SLOTS,
    type MemoryPage,
} from "../../../../shared/structuredMemory.ts";
import {
    changeSelect,
    choosePageView,
    chooseTab,
    chooseTimelineView,
    click,
    deferred,
    editablePage,
    expandStatusRows,
    message,
    open,
    pageViewButton,
    previewAnswer,
    press,
    query,
    reads,
    ref,
    revision,
    sentEdits,
    serveAnchoredEvent,
    servePageTools,
    serveUnsupported,
    settle,
    setupStructuredMemoryPanel,
    target,
    timelineCoverageRoute,
    typePageField,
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

const personalNote = (): MemoryPage => ({
    id: "note",
    type: "note",
    title: "Travel notes",
    aliases: [],
    contextMode: "auto",
    namedByUser: true,
    sections: [
        {
            heading: "Route",
            body: "Bring a map.",
            provenance: [],
            sources: [],
            locked: false,
            userCorrected: true,
            updatedAt: 1,
        },
    ],
    links: [],
    history: [{ id: "created", kind: "create", heading: null, before: null, highlighted: false, at: 1 }],
});

function fillNewNote() {
    press("[data-memory-new-note]");
    typePageField("[data-memory-new-note-title] input", "Travel notes");
    typePageField("[data-memory-new-note-heading] input", "Route");
    typePageField("[data-memory-new-note-body] textarea", "Bring a map.");
}

function chooseMergeTarget(id: string) {
    const select = target.querySelector<HTMLSelectElement>("[data-memory-merge-target]")!;
    const querySelector = select.querySelector.bind(select);
    // happy-dom does not implement :checked for a select's selected option.
    const selectedOption = vi
        .spyOn(select, "querySelector")
        .mockImplementation((selector) =>
            selector === ":checked" ? (select.options[select.selectedIndex] ?? null) : querySelector(selector),
        );
    changeSelect("[data-memory-merge-target]", id);
    selectedOption.mockRestore();
}

it("creates a page of the chosen type, a character under one of its fixed slots", async () => {
    const state = servePageTools();
    const fetch = io.authFetch.getMockImplementation()!;
    const sent: unknown[] = [];
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.endsWith("/page-tools")) {
            const { tool } = JSON.parse(init!.body as string);
            sent.push(tool);
            const made = {
                ...personalNote(),
                id: `made-${sent.length}`,
                type: tool.type,
                title: tool.title,
                sections: [{ ...personalNote().sections[0], heading: tool.heading, body: tool.body }],
            };
            state.pages = [...state.pages, made];
            state.revision = `after-${sent.length}`;
            return Response.json({ revision: state.revision, data: made });
        }
        return fetch(url, init, options);
    });
    await open();
    press("[data-memory-new-note]");
    expect(document.activeElement).toBe(query("[data-memory-new-note-type]"));
    const types = [...target.querySelectorAll<HTMLOptionElement>("[data-memory-new-note-type] option")];
    expect(types.map(({ value }) => value)).toEqual(["character", "location", "faction", "item", "concept", "note"]);
    changeSelect("[data-memory-new-note-type]", "item");
    expect(query("[data-memory-new-note-heading] input")).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLOptionElement>("[data-memory-new-note-heading] option")].map(
            ({ value }) => value,
        ),
    ).toEqual(["overview", "currentState"]);
    typePageField("[data-memory-new-note-title] input", "Brass key");
    typePageField("[data-memory-new-note-body] textarea", "Opens the cellar.");
    press("[data-memory-new-note-save]");
    await settle();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Brass key");

    press("[data-memory-new-note]");
    typePageField("[data-memory-new-note-heading] input", "Left over");
    changeSelect("[data-memory-new-note-type]", "character");
    expect(query("[data-memory-new-note-heading] input")).toBeNull();
    const slots = [...target.querySelectorAll<HTMLOptionElement>("[data-memory-new-note-heading] option")];
    expect(slots.map(({ value }) => value)).toEqual([...CHARACTER_PROSE_SLOTS]);
    typePageField("[data-memory-new-note-title] input", "Mira");
    typePageField("[data-memory-new-note-body] textarea", "A lighthouse keeper.");
    press("[data-memory-new-note-save]");
    await settle();
    expect(sent).toEqual([
        { kind: "create", type: "item", title: "Brass key", heading: "overview", body: "Opens the cellar." },
        { kind: "create", type: "character", title: "Mira", heading: "identity", body: "A lighthouse keeper." },
    ]);

    // Switching from character to another typed type picks that type's slots; switching to note restores a blank free heading.
    press("[data-memory-new-note]");
    changeSelect("[data-memory-new-note-type]", "character");
    changeSelect("[data-memory-new-note-type]", "concept");
    expect(query("[data-memory-new-note-heading] input")).toBeNull();
    expect(
        [...target.querySelectorAll<HTMLOptionElement>("[data-memory-new-note-heading] option")].map(
            ({ value }) => value,
        ),
    ).toEqual(["overview", "rules"]);
    changeSelect("[data-memory-new-note-type]", "note");
    expect(target.querySelector<HTMLInputElement>("[data-memory-new-note-heading] input")?.value).toBe("");
    expect(alertError).not.toHaveBeenCalled();
});

it("says so when a server from before typed pages stored the new page as a note", async () => {
    const state = servePageTools();
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.endsWith("/page-tools")) {
            state.pages = [...state.pages, personalNote()];
            state.revision = "after-create";
            return Response.json({ revision: state.revision, data: personalNote() });
        }
        return fetch(url, init, options);
    });
    await open();
    press("[data-memory-new-note]");
    changeSelect("[data-memory-new-note-type]", "item");
    typePageField("[data-memory-new-note-title] input", "Travel notes");
    typePageField("[data-memory-new-note-body] textarea", "Bring a map.");
    press("[data-memory-new-note-save]");
    await settle();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(
        language.structuredMemory.pages.tools.newPageSavedAs("Item", "Note"),
    );
    // The page exists, so the tab still shows what was stored.
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Travel notes");
});

it("creates a note at the contents revision, selects it in manage and submits an added section", async () => {
    const state = servePageTools();
    state.pages = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.endsWith("/page-tools")) {
            state.pages = [personalNote()];
            state.revision = "after-create";
            return Response.json({ revision: state.revision, data: state.pages[0] });
        }
        if (url.endsWith("/edits")) {
            state.pages[0] = {
                ...state.pages[0],
                sections: [
                    ...state.pages[0].sections,
                    { ...state.pages[0].sections[0], heading: "Supplies", body: "Pack water." },
                ],
            };
            state.revision = "after-add";
            return Response.json({ revision: state.revision, kind: "pages", data: state.pages[0] });
        }
        return fetch(url, init, options);
    });
    await open();
    expect(query("[data-memory-new-page-hint]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.tools.newPageHint,
    );
    expect(query("[data-memory-new-note]")?.textContent?.trim()).toBe(language.structuredMemory.pages.tools.newPage);
    fillNewNote();
    press("[data-memory-new-note-save]");
    await settle();
    expect(reads("page-tools")).toHaveLength(1);
    const [url, init] = reads("page-tools")[0];
    expect(url).toBe("/api/memory/structured/c/k/page-tools");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init!.body as string)).toEqual({
        revision: "before-tool",
        tool: { kind: "create", type: "note", title: "Travel notes", heading: "Route", body: "Bring a map." },
    });
    expect(query("[data-memory-new-note-form]")).toBeNull();
    expect(query('[data-memory-page="note"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Travel notes");
    expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query("[data-memory-section-body]")?.textContent).toBe("Bring a map.");

    press("[data-memory-section-add]");
    typePageField("[data-memory-section-add-heading] input", "Supplies");
    typePageField("[data-memory-section-add-body] textarea", "Pack water.");
    press("[data-memory-section-add-save]");
    await settle();
    expect(sentEdits()).toEqual([
        {
            revision: "after-create",
            edit: { kind: "sectionAdd", pageId: "note", heading: "Supplies", body: "Pack water." },
        },
    ]);
    expect(query("[data-memory-section-add-form]")).toBeNull();
    expect([...target.querySelectorAll("[data-memory-section-body]")].map((node) => node.textContent)).toEqual([
        "Bring a map.",
        "Pack water.",
    ]);
    expect(alertError).not.toHaveBeenCalled();
});

it("offers section addition on ordinary pages and characters with missing slots, and hides it on full characters, the scene and trash", async () => {
    const state = servePageTools();
    state.pages.push(
        { ...editablePage(), id: "character-open", type: "character", sections: [] },
        {
            ...editablePage(),
            id: "character",
            type: "character",
            sections: CHARACTER_SECTION_SLOTS.filter((slot) => slot !== "relationships").map((heading) => ({
                ...editablePage().sections[0],
                heading,
            })),
        },
    );
    state.trash = [{ ...editablePage(), id: "trashed", trashedAt: 1 }];
    await open();
    for (const selector of ['[data-memory-page="p"]', '[data-memory-page="character-open"]']) {
        click(selector);
        await settle();
        await choosePageView("manage");
        expect(query("[data-memory-section-add]"), selector).not.toBeNull();
    }
    for (const selector of [
        '[data-memory-page="character"]',
        '[data-memory-page="scene"]',
        '[data-memory-trash-page="trashed"]',
    ]) {
        click(selector);
        await settle();
        expect(query("[data-memory-section-add]"), selector).toBeNull();
        expect(query("[data-memory-section-add-form]"), selector).toBeNull();
    }
});

it("creates a note using the accepted section edit revision while the contents refresh is pending", async () => {
    const state = servePageTools();
    const fetch = io.authFetch.getMockImplementation()!;
    const pending = deferred<Response>();
    let holdContents = false;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url === "/api/memory/structured/c/k" && holdContents) return (await pending.promise).clone();
        if (url.endsWith("/edits")) {
            state.pages[0] = {
                ...state.pages[0],
                sections: [{ ...state.pages[0].sections[0], body: "Corrected memory", userCorrected: true }],
            };
            state.revision = "after-edit";
            holdContents = true;
            return Response.json({ revision: state.revision, kind: "pages", data: state.pages[0] });
        }
        if (url.endsWith("/page-tools")) {
            if (JSON.parse(init!.body as string).revision !== "after-edit") {
                return Response.json({ error: "RevisionConflict", revision: "after-edit" }, { status: 409 });
            }
            state.pages.push(personalNote());
            state.revision = "after-create";
            return Response.json({ revision: state.revision, data: state.pages.at(-1) });
        }
        return fetch(url, init, options);
    });
    await open();
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-section-edit]");
    typeSection("Corrected memory");
    press("[data-memory-section-save]");
    try {
        await settle();
        expect(query("[data-memory-section-body]")?.textContent).toBe("Corrected memory");
        fillNewNote();
        press("[data-memory-new-note-save]");
        await settle();
        expect(reads("page-tools")).toHaveLength(1);
        expect(JSON.parse(reads("page-tools")[0][1]!.body as string)).toEqual({
            revision: "after-edit",
            tool: { kind: "create", type: "note", title: "Travel notes", heading: "Route", body: "Bring a map." },
        });
        expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Travel notes");
        expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
        expect(alertError).not.toHaveBeenCalled();
    } finally {
        holdContents = false;
        pending.resolve(await fetch("/api/memory/structured/c/k"));
        await settle();
    }
});

it("selects the page named by a merge answer and rereads contents, then restores a refused tool's copy", async () => {
    const state = servePageTools();
    vi.mocked(alertConfirm).mockResolvedValue(true);
    const fetch = io.authFetch.getMockImplementation()!;
    let refuse = false;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/page-tools")) return fetch(url, init, options);
        if (refuse) return Response.json({ error: "Try again later" }, { status: 400 });
        expect(JSON.parse(init!.body as string)).toEqual({
            revision: "before-tool",
            tool: { kind: "merge", sourceId: "p", targetId: "target" },
        });
        state.pages = state.pages.filter(({ id }) => id !== "p");
        state.pages[0] = {
            ...state.pages[0],
            sections: [{ ...state.pages[0].sections[0], body: "Combined harbor memory" }],
        };
        state.trash = [{ ...editablePage(), trashedAt: 1 }];
        state.revision = "after-tool";
        return Response.json({ revision: state.revision, data: state.pages[0] });
    });
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    chooseMergeTarget("target");
    await settle();
    press("[data-memory-merge]");
    await settle();
    expect(query('[data-memory-page="target"]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-page="p"]')).toBeNull();
    expect(query('[data-memory-trash-page="p"]')).not.toBeNull();
    expect(target.textContent).toContain("Combined harbor memory");
    refuse = true;
    press("[data-memory-trash]");
    await settle();
    expect(query('[data-memory-page="target"]')?.getAttribute("aria-current")).toBe("true");
    expect(target.textContent).toContain("Combined harbor memory");
    expect(query("[data-memory-trashed]")).toBeNull();
    expect(alertError).toHaveBeenCalledWith(language.structuredMemory.pages.tools.refused("Try again later"));
});

it("accepts legacy contents without trashBytes and refuses malformed byte counts", async () => {
    const contents = { revision: revision(1), pages: [], trash: [], events: [], threads: [], runs: [] };
    for (const value of [contents, { ...contents, trashBytes: 0 }]) {
        io.authFetch.mockResolvedValueOnce(Response.json(value));
        expect(await readStructuredMemoryContents(ref)).toMatchObject({ outcome: "ok", value });
    }

    for (const trashBytes of [-1, 1.5, "2048", null]) {
        io.authFetch.mockResolvedValueOnce(Response.json({ ...contents, trashBytes }));
        expect(await readStructuredMemoryContents(ref), JSON.stringify(trashBytes)).toMatchObject({
            outcome: "failed",
        });
    }
});

it.each([
    { label: "Empty trash", selector: "[data-memory-trash-empty]", policy: { mode: "all" } },
    {
        label: "Prune older than 30 days",
        selector: "[data-memory-trash-prune]",
        policy: { mode: "olderThan", maxAgeDays: 30 },
    },
])(
    "confirms $label before sending it and re-reads Page Trash after it succeeds",
    async ({ label, selector, policy }) => {
        const state = servePageTools();
        const older = { ...editablePage(), id: "older", trashedAt: Date.now() - 31 * 86_400_000 };
        const newer = { ...editablePage(), id: "newer", trashedAt: Date.now() };
        state.trash = [older, newer];
        state.revision = revision(1);
        let trashBytes = 2048;
        const contentsRoute = "/api/memory/structured/c/k";
        const pruneRoute = `${contentsRoute}/trash/prune`;
        const remainingTrash = policy.mode === "all" ? [] : [newer];
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) => {
            if (url === pruneRoute) {
                state.trash = remainingTrash;
                state.revision = revision(2);
                trashBytes = remainingTrash.length * 512;
                return Response.json({ revision: state.revision, removed: 2 - remainingTrash.length, trashBytes });
            }
            const response = await fetch(url, init, options);
            return url === contentsRoute ? Response.json({ ...(await response.json()), trashBytes }) : response;
        });
        await open();
        await chooseTab("pages");
        expect(query("[data-memory-trash-group] [data-memory-trash-count]")?.textContent).toBe("2 pages");
        expect(query("[data-memory-trash-group] [data-memory-trash-size]")?.textContent).toBe("2.0 KiB");
        expect(query(selector)?.closest("button")?.textContent?.trim()).toBe(label);
        const writes = () => io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST");
        expect(writes()).toHaveLength(0);

        vi.mocked(alertConfirm).mockResolvedValueOnce(false);
        press(selector);
        await settle();
        expect(alertConfirm).toHaveBeenCalledTimes(1);
        expect(writes()).toHaveLength(0);

        const confirmation = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
        press(selector);
        expect(alertConfirm).toHaveBeenCalledTimes(2);
        expect(writes()).toHaveLength(0);
        confirmation.resolve(true);
        await settle();
        expect(writes()).toHaveLength(1);
        const [write] = writes();
        expect(write[0]).toBe(pruneRoute);
        expect(JSON.parse(write[1]!.body as string)).toEqual({ revision: revision(1), ...policy });
        const laterCalls = io.authFetch.mock.calls.slice(io.authFetch.mock.calls.indexOf(write) + 1);
        expect(laterCalls.some(([url, init]) => url === contentsRoute && (init?.method ?? "GET") === "GET")).toBe(true);
        expect(query('[data-memory-trash-page="older"]')).toBeNull();
        if (policy.mode === "all") {
            for (const field of ["group", "count", "size", "empty", "prune"]) {
                expect(query(`[data-memory-trash-${field}]`)).toBeNull();
            }
        } else {
            expect(query('[data-memory-trash-page="newer"]')).not.toBeNull();
            expect(query("[data-memory-trash-count]")?.textContent).toBe("1 page");
            expect(query("[data-memory-trash-size]")?.textContent).toBe("512 B");
        }
    },
);

it("sends rename and alias drafts through page tools and displays the answered page", async () => {
    const state = servePageTools();
    state.pages[0].aliases = ["Gatehouse"];
    const fetch = io.authFetch.getMockImplementation()!;
    const requests: unknown[] = [];
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/page-tools")) return fetch(url, init, options);
        expect(url).toBe("/api/memory/structured/c/k/page-tools");
        expect(init?.method).toBe("POST");
        const body = JSON.parse(init!.body as string);
        requests.push(body);
        if (requests.length === 1) {
            state.pages[0] = {
                ...state.pages[0],
                title: "North gate",
                aliases: ["Gatehouse", "The gate"],
                namedByUser: true,
            };
            state.revision = "after-rename";
        } else {
            state.pages[0] = { ...state.pages[0], aliases: ["The gate", "Watchtower"], namedByUser: true };
            state.revision = "after-aliases";
        }
        return Response.json({ revision: state.revision, data: state.pages[0] });
    });
    const type = (selector: string, value: string) => {
        const input = target.querySelector<HTMLInputElement>(selector)!;
        expect(input).not.toBeNull();
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    await open();
    click('[data-memory-page="p"]');
    await settle();
    expect(query("[data-memory-rename]")).toBeNull();
    expect(query("[data-memory-aliases-edit]")).toBeNull();
    await choosePageView("manage");

    press("[data-memory-rename]");
    type("[data-memory-rename-input] input", "Discarded name");
    press("[data-memory-rename-cancel]");
    expect(query("[data-memory-rename-input]")).toBeNull();
    expect(requests).toEqual([]);
    press("[data-memory-rename]");
    expect(target.querySelector<HTMLInputElement>("[data-memory-rename-input] input")!.value).toBe("The gate");
    type("[data-memory-rename-input] input", "North gate");
    press("[data-memory-rename-save]");
    await settle();
    expect(requests).toEqual([{ revision: "before-tool", tool: { kind: "rename", pageId: "p", title: "North gate" } }]);
    expect(query("[data-memory-rename-input]")).toBeNull();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("North gate");
    expect(query("[data-memory-page-detail]")?.textContent).toContain("Gatehouse, The gate");
    expect(query('[data-memory-page="p"]')?.textContent).toContain("North gate");

    press("[data-memory-aliases-edit]");
    press('[data-memory-alias-remove="0"]');
    type("[data-memory-alias-input] input", "Discarded alias");
    press("[data-memory-alias-add]");
    press("[data-memory-aliases-cancel]");
    expect(query("[data-memory-alias-input]")).toBeNull();
    expect(requests).toHaveLength(1);
    expect(query("[data-memory-page-detail]")?.textContent).toContain("Gatehouse, The gate");

    press("[data-memory-aliases-edit]");
    press('[data-memory-alias-remove="0"]');
    type("[data-memory-alias-input] input", "Watchtower");
    press("[data-memory-alias-add]");
    press("[data-memory-aliases-save]");
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({
        revision: "after-rename",
        tool: { kind: "aliases", pageId: "p", aliases: ["The gate", "Watchtower"] },
    });
    expect(query("[data-memory-alias-input]")).toBeNull();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("North gate");
    expect(query("[data-memory-page-detail]")?.textContent).toContain("The gate, Watchtower");
    expect(query("[data-memory-page-detail]")?.textContent).not.toContain("Gatehouse");
    expect(alertError).not.toHaveBeenCalled();
});

it("offers only restore and permanent deletion for trash and only export as a scene page tool", async () => {
    const state = servePageTools();
    const corrected = editablePage();
    corrected.sections[0].userCorrected = true;
    state.trash = [{ ...corrected, id: "trashed", trashedAt: 1 }];
    await open();
    await chooseTab("pages");
    click('[data-memory-trash-page="trashed"]');
    await settle();
    expect(query('[data-memory-flag="userCorrected"]')?.tagName).toBe("SPAN");
    expect(query("[data-memory-untrash]")?.textContent).toBe(language.structuredMemory.pages.tools.restore);
    expect(query("[data-memory-purge]")?.textContent).toBe(language.structuredMemory.pages.tools.purge);
    expect(target.querySelectorAll("[data-memory-page-tools] button")).toHaveLength(2);
    expect(query("[data-memory-section-edit]")).toBeNull();
    expect(query("[data-memory-page-mode]")).toBeNull();
    expect(query("[data-memory-export-lore]")).toBeNull();
    expect(query("[data-memory-rename]")).toBeNull();
    expect(query("[data-memory-aliases-edit]")).toBeNull();
    click('[data-memory-page="scene"]');
    await settle();
    await choosePageView("manage");
    expect(target.querySelectorAll("[data-memory-page-tools] button")).toHaveLength(1);
    expect(query("[data-memory-export-lore]")).not.toBeNull();
    expect(query("[data-memory-trash]")).toBeNull();
    expect(query("[data-memory-split-open]")).toBeNull();
    expect(query("[data-memory-merge]")).toBeNull();
    expect(query("[data-memory-rename]")).toBeNull();
    expect(query("[data-memory-aliases-edit]")).toBeNull();
});

it("appends an inactive lore entry that cannot activate even when a section names the activate decorator", async () => {
    const state = servePageTools();
    state.pages[0].sections[0] = { ...state.pages[0].sections[0], heading: "@@activate", body: "Page secret" };
    const existing = {
        key: "gate",
        secondkey: "",
        comment: "Existing lore",
        content: "Existing text",
        insertorder: 100,
        mode: "normal" as const,
        alwaysActive: true,
        selective: false,
    };
    setChatMeta(ref, { localLore: [existing] });
    const ownerBefore = structuredClone(characterList()[0].globalLore);
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-export-lore]");
    await settle();
    const chat = JSON.parse(JSON.stringify(findChat(ref)!)) as Chat;
    expect(chat.localLore).toHaveLength(2);
    expect(chat.localLore[0]).toEqual(existing);
    expect(chat.localLore[1]).toMatchObject({
        bookVersion: 2,
        comment: "The gate",
        key: "The gate",
        alwaysActive: false,
        content: "@@dont_activate\n\n## @@activate\nPage secret",
    });
    expect(characterList()[0].globalLore).toEqual(ownerBefore);
    const activation = await activateLore(
        {
            character: { name: "C", globalLore: [], loreSettings: undefined },
            chat: { ...chat, message: [message("match", "user", "The gate")] },
            moduleLorebooks: [],
            userName: "User",
            loreBookDepth: 10,
            loreBookToken: 10_000,
        },
        {
            findCharacterName: () => undefined,
            getChatVar: () => "null",
            setChatVar: () => {},
            pickHashRand: () => 0,
            parseCBS: (text) => text,
            tokenize: async (text) => text.length,
            testRegex: (pattern, flags, text) => new RegExp(pattern, flags).test(text),
        },
    );
    expect(activation.actives.map(({ prompt }) => prompt)).toEqual(["Existing text"]);
});

it("imports only into an empty Pages tab and displays every refused file", async () => {
    const state = servePageTools();
    state.pages = [];
    state.trash = [{ ...editablePage(), trashedAt: 1 }];
    await open();
    await chooseTab("pages");
    expect(query("[data-memory-import]")).toBeNull();
    state.trash = [];
    await chooseTab("timeline");
    await chooseTab("pages");
    expect(query("[data-memory-import]")).not.toBeNull();
    const zip = zipSync({ "pages/location/ok.md": strToU8("page text") });
    io.selectSingleFileHandle.mockResolvedValue(new File([zip], "memory.zip"));
    vi.mocked(alertConfirm).mockResolvedValue(true);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/import")) return fetch(url, init, options);
        expect(JSON.parse(init!.body as string)).toEqual({
            revision: "before-tool",
            files: [{ path: "pages/location/ok.md", text: "page text" }],
        });
        state.pages = [editablePage()];
        return Response.json({
            revision: "imported",
            imported: { pages: 1, events: 0, threads: 0 },
            refusals: [
                { file: "bad.md", reason: "unreadable", detail: "bad header" },
                { file: "new.md", reason: "newerVersion" },
            ],
        });
    });
    press("[data-memory-import]");
    await settle();
    expect(query("[data-memory-import]")).toBeNull();
    expect(query('[data-memory-page="p"]')).not.toBeNull();
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-import-refusal]")].map(
            (row) => row.dataset.memoryImportRefusal,
        ),
    ).toEqual(["bad.md", "new.md"]);
    expect(query('[data-memory-import-refusal="bad.md"]')?.textContent).toContain("bad header");
    expect(query('[data-memory-import-refusal="new.md"]')?.textContent).toContain(
        language.structuredMemory.pages.tools.importReasons.newerVersion,
    );
});

it.each(["retract", "purge", "merge", "split"] as const)(
    "keeps a pending %s request on the confirmed chat after the panel switches chats",
    async (action) => {
        if (action === "retract") {
            serveAnchoredEvent();
            setMessageText(ref, "a0", "Edited after recording");
        } else {
            const state = servePageTools();
            state.trash = [{ ...editablePage(), id: "trashed", trashedAt: 1 }];
            state.pages[0].sections.push({ ...state.pages[0].sections[0], heading: "Access", body: "By boat" });
        }
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) => {
            if (init?.method === "POST")
                return Response.json({ error: "Memory changed", reason: "revisionConflict" }, { status: 409 });
            if (url === "/api/memory/structured/c/other")
                return Response.json({
                    revision: "other-revision",
                    pages: [],
                    trash: [],
                    events: [],
                    threads: [],
                    runs: [],
                });
            return fetch(url, init, options);
        });
        await open();
        if (action === "retract") {
            await chooseTab("timeline");
            expect(reads().map(([url]) => url)).toEqual([timelineCoverageRoute]);
            await chooseTimelineView("manage");
            click('[data-memory-event="e"] > button');
        } else {
            await chooseTab("pages");
            click(action === "purge" ? '[data-memory-trash-page="trashed"]' : '[data-memory-page="p"]');
        }
        await settle();
        if (action === "merge" || action === "split") await choosePageView("manage");
        if (action === "merge") chooseMergeTarget("target");
        if (action === "split") {
            press("[data-memory-split-open]");
            click('[data-memory-split-heading="Access"] input');
            typePageField("[data-memory-split-title] input", "New note");
        }
        const answer = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(answer.promise);
        press(action === "retract" ? '[data-memory-repair="retract"]' : `[data-memory-${action}]`);
        expect(alertConfirm).toHaveBeenCalled();
        expect(io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
        const other = { ...ref, chatId: "other" };
        const before = JSON.parse(JSON.stringify(findChat(other)));
        selectChat("c", "other");
        await settle();
        answer.resolve(true);
        await settle();
        const writes = io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST");
        expect(writes.map(([url]) => url)).toEqual([
            `/api/memory/structured/c/k/${action === "retract" ? "edits" : "page-tools"}`,
        ]);
        const body = JSON.parse(writes[0][1]!.body as string);
        expect(action === "retract" ? body.edit : body.tool).toEqual(
            action === "retract"
                ? { kind: "event", eventId: "e", repair: "retract" }
                : action === "purge"
                  ? { kind: "purge", pageId: "trashed" }
                  : action === "merge"
                    ? { kind: "merge", sourceId: "p", targetId: "target" }
                    : { kind: "split", pageId: "p", headings: ["Access"], aliases: [], title: "New note" },
        );
        expect(findChat(other)).toEqual(before);
        expect(currentChatRef()).toEqual(other);
    },
);

it("keeps a package import on its saved chat and revision when remote deletion selects a fallback during the picker", async () => {
    const state = servePageTools();
    state.pages = [];
    seedChats(
        ["k", "other"].map((id) => ({ characterId: "c", id, revision: revision(1) })),
        [{ characterId: "c", revision: revision(1), ids: ["k", "other"] }],
    );
    const other = { ...ref, chatId: "other" };
    const before = JSON.parse(JSON.stringify(findChat(other)));
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (url.endsWith("/import")) return Response.json({ error: "Deleted chat" }, { status: 404 });
        if (url === "/api/memory/structured/c/other")
            return Response.json({
                revision: "fallback-revision",
                pages: [],
                trash: [],
                events: [],
                threads: [],
                runs: [],
            });
        return fetch(url, init, options);
    });
    await open();
    await chooseTab("pages");
    const picker = deferred<File>();
    io.selectSingleFileHandle.mockReturnValueOnce(picker.promise);
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-import]");
    expect(io.selectSingleFileHandle).toHaveBeenLastCalledWith(["zip"]);
    // The fixture's chat defaults have been saved, as in an idle persisted chat receiving a live update.
    const pending = takeChatWork(new Set());
    ackChatWork(
        pending,
        pending.groups.map(({ characterId, chatId }) => ({ characterId, id: chatId, revision: revision(1) })),
        [],
    );
    expectNoChatWork(chatStore);
    expect(
        applyRemoteCollection({
            characterId: "c",
            order: { characterId: "c", revision: revision(2), ids: ["other"] },
            chats: [{ characterId: "c", id: "other", revision: revision(1), trashedAt: null, data: before }],
        }),
    ).toBe(true);
    await settle();
    expect(currentChatRef()).toEqual(other);
    picker.resolve(new File([zipSync({ "pages/location/p.md": strToU8("page text") })], "memory.zip"));
    await settle();
    const writes = io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes.map(([url]) => url)).toEqual(["/api/memory/structured/c/k/import"]);
    expect(JSON.parse(writes[0][1]!.body as string)).toEqual({
        revision: "before-tool",
        files: [{ path: "pages/location/p.md", text: "page text" }],
    });
    expect(findChat(ref)).toBeUndefined();
    expect(findChat(other)).toEqual(before);
    expect(currentChatRef()).toEqual(other);
});

it.each(["merge", "split"] as const)(
    "submits the revision from before %s confirmation even after the selected page refreshes",
    async (action) => {
        const state = servePageTools();
        state.pages[0].sections.push({ ...state.pages[0].sections[0], heading: "Access", body: "By boat" });
        const fetch = io.authFetch.getMockImplementation()!;
        io.authFetch.mockImplementation(async (url, init, options) =>
            url.endsWith("/page-tools")
                ? Response.json({ error: "Memory changed", reason: "revisionConflict" }, { status: 409 })
                : fetch(url, init, options),
        );
        await open();
        await chooseTab("pages");
        click('[data-memory-page="p"]');
        await settle();
        await choosePageView("manage");
        if (action === "merge") chooseMergeTarget("target");
        else {
            press("[data-memory-split-open]");
            click('[data-memory-split-heading="Access"] input');
            typePageField("[data-memory-split-title] input", "New note");
        }
        const confirmation = deferred<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(confirmation.promise);
        press(`[data-memory-${action}]`);
        expect(alertConfirm).toHaveBeenCalledOnce();

        state.revision = "refreshed-during-confirmation";
        state.pages[0].title = "Changed during confirmation";
        click("[data-memory-panel-refresh]");
        await settle();
        expect(target.textContent).toContain("Changed during confirmation");
        confirmation.resolve(true);
        await settle();

        const writes = io.authFetch.mock.calls.filter(([, init]) => init?.method === "POST");
        expect(writes.map(([url, init]) => [url, JSON.parse(init!.body as string)])).toEqual([
            [
                "/api/memory/structured/c/k/page-tools",
                {
                    revision: "before-tool",
                    tool:
                        action === "merge"
                            ? { kind: "merge", sourceId: "p", targetId: "target" }
                            : { kind: "split", pageId: "p", headings: ["Access"], aliases: [], title: "New note" },
                },
            ],
        ]);
    },
);

it.each(["picker", "confirmation"] as const)(
    "cancels package import if Pages unmounts on the same chat during the %s",
    async (stage) => {
        const state = servePageTools();
        state.pages = [];
        const file = new File([zipSync({ "pages/location/p.md": strToU8("page text") })], "memory.zip");
        const picker = deferred<File>();
        const confirmation = deferred<boolean>();
        io.selectSingleFileHandle.mockReturnValueOnce(stage === "picker" ? picker.promise : Promise.resolve(file));
        vi.mocked(alertConfirm).mockReturnValueOnce(
            stage === "confirmation" ? confirmation.promise : Promise.resolve(true),
        );
        await open();
        await chooseTab("pages");
        press("[data-memory-import]");
        await settle();
        expect(io.selectSingleFileHandle).toHaveBeenCalledExactlyOnceWith(["zip"]);
        expect(alertConfirm).toHaveBeenCalledTimes(stage === "picker" ? 0 : 1);

        await chooseTab("timeline");
        expect(query("[data-memory-import]")).toBeNull();
        expect(currentChatRef()).toEqual(ref);
        picker.resolve(file);
        confirmation.resolve(true);
        await settle();

        expect(io.authFetch.mock.calls.filter(([url]) => url.endsWith("/import"))).toEqual([]);
        expect(alertConfirm).toHaveBeenCalledTimes(stage === "picker" ? 0 : 1);
    },
);

it("sends only selected headings and aliases from the split form and opens the new page", async () => {
    const state = servePageTools();
    state.pages[0].aliases = ["Boat", "Gate"];
    state.pages[0].sections.push({ ...state.pages[0].sections[0], heading: "Access", body: "By boat" });
    vi.mocked(alertConfirm).mockResolvedValue(true);
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/page-tools")) return fetch(url, init, options);
        expect(JSON.parse(init!.body as string)).toEqual({
            revision: "before-tool",
            tool: { kind: "split", pageId: "p", headings: ["Access"], aliases: ["Boat"], title: "Landing" },
        });
        const created = {
            ...state.pages[0],
            id: "new",
            title: "Landing",
            aliases: ["Boat"],
            sections: [state.pages[0].sections[1]],
        };
        state.pages.push(created);
        state.pages[0] = { ...state.pages[0], aliases: ["Gate"], sections: [state.pages[0].sections[0]] };
        state.revision = "after-split";
        return Response.json({ revision: state.revision, data: created });
    });
    await open();
    await chooseTab("pages");
    click('[data-memory-page="p"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-split-open]");
    click('[data-memory-split-heading="Access"] input');
    click('[data-memory-split-alias="Boat"] input');
    const title = target.querySelector<HTMLInputElement>("[data-memory-split-title] input")!;
    title.value = "Landing";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    press("[data-memory-split]");
    await settle();
    expect(query('[data-memory-page="new"]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-split-form]")).toBeNull();
    expect(target.textContent).toContain("By boat");
    expect(target.textContent).not.toContain("Original memory");
});

it("filters over-budget pages from a panel target and status row, showing page, section, and editor budget badges", async () => {
    const state = serveUnsupported();
    const overLoc: MemoryPage = {
        ...state.pages[1],
        id: "harbor",
        title: "Harbor",
        type: "location",
        sections: [{ ...state.pages[1].sections[0], heading: "overview", body: "x".repeat(1500), locked: false }],
    };
    const overChar: MemoryPage = {
        ...state.pages[1],
        id: "ada",
        title: "Ada",
        type: "character",
        sections: [{ ...state.pages[1].sections[0], heading: "identity", body: "y".repeat(650), locked: false }],
    };
    const cleanPage: MemoryPage = {
        ...state.pages[1],
        id: "clean",
        title: "Clean Note",
        type: "note",
        sections: [{ ...state.pages[1].sections[0], heading: "Notes", body: "Short", locked: false }],
    };
    state.pages = [cleanPage, overLoc, overChar];
    state.trash = [];

    requestMemoryPanelTarget(ref, { tab: "pages", filter: "overBudget" });
    await open();
    await expandStatusRows();

    // Filtered to over-budget pages in Manage view with the first over-budget page selected.
    expect(query('[data-memory-page="clean"]')).toBeNull();
    expect(query('[data-memory-page="harbor"] [data-memory-page-over-budget]')?.textContent?.trim()).toBe(
        language.structuredMemory.pages.overBudgetBadge,
    );
    expect(query('[data-memory-page="ada"] [data-memory-page-over-budget]')?.textContent?.trim()).toBe(
        language.structuredMemory.pages.overBudgetBadge,
    );
    expect(query('[data-memory-page="harbor"]')?.getAttribute("aria-current")).toBe("true");
    expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
    expect(query('[data-memory-section="overview"] [data-memory-flag="overBudget"]')?.textContent?.trim()).toBe(
        language.structuredMemory.pages.overBudgetSectionBadge(1500, 1200),
    );
    expect(query("[data-memory-over-budget-sections]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.overBudgetCount(2),
    );

    // Editing shows the section's length budget beside the editor's character count.
    press("[data-memory-section-edit]");
    await settle();
    expect(query("[data-memory-section-budget]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.sectionBudget(1200),
    );
    press("[data-memory-section-cancel]");
    await settle();

    // Turning off the filter shows all pages; pressing the status row re-enables the over-budget filter.
    press("[data-memory-page-over-budget-filter]");
    await settle();
    expect(query('[data-memory-page="clean"]')).not.toBeNull();
    click('[data-memory-page="clean"]');
    await settle();
    await choosePageView("read");
    press("[data-memory-over-budget-sections]");
    await settle();
    expect(query('[data-memory-page="clean"]')).toBeNull();
    expect(query('[data-memory-page="harbor"]')?.getAttribute("aria-current")).toBe("true");
    expect(pageViewButton("manage")?.getAttribute("aria-pressed")).toBe("true");
});

it("warns in compaction preview when a shorter draft still exceeds the section length budget", async () => {
    const state = serveUnsupported();
    const overLoc: MemoryPage = {
        ...state.pages[1],
        id: "harbor",
        title: "Harbor",
        type: "location",
        sections: [{ ...state.pages[1].sections[0], heading: "overview", body: "x".repeat(1500), locked: false }],
    };
    state.pages = [overLoc];
    state.trash = [];
    const stillLong = "y".repeat(1250);
    io.runServerJob.mockResolvedValue(
        previewAnswer({
            kind: "memoryCompactPreview",
            pageId: "harbor",
            heading: "overview",
            revision: state.revision,
            fromHash: "a".repeat(64),
            fromChars: 1500,
            body: stillLong,
            bodyChars: stillLong.length,
        }),
    );

    requestMemoryPanelTarget(ref, { tab: "pages", filter: "overBudget" });
    await open();
    await expandStatusRows();
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    press("[data-memory-compact-preview]");
    await settle();
    expect(query("[data-memory-compact-still-over]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.compact.stillOverBudget(1200),
    );
});

it("clears pageOverBudget health immediately while open and shows the resolved notice when the last over-budget section is fixed", async () => {
    const state = serveUnsupported();
    const overLoc: MemoryPage = {
        ...state.pages[1],
        id: "harbor",
        title: "Harbor",
        type: "location",
        sections: [{ ...state.pages[1].sections[0], heading: "overview", body: "x".repeat(1500), locked: false }],
    };
    state.pages = [overLoc];
    state.trash = [];
    const fetch = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        if (!url.endsWith("/edits")) return fetch(url, init, options);
        const { edit } = JSON.parse(init!.body as string);
        state.revision = "trimmed";
        overLoc.sections[0].body = edit.body;
        return Response.json({ kind: "pages", revision: state.revision, data: overLoc });
    });

    requestMemoryPanelTarget(ref, { tab: "pages", filter: "overBudget" });
    await open();
    await expandStatusRows();
    expect(memoryHealthStates().get(chatStatusKey(ref))).toBe("pageOverBudget");
    expect(query("[data-memory-over-budget-sections]")).not.toBeNull();

    press("[data-memory-section-edit]");
    await settle();
    typeSection("Shortened harbor summary.");
    press("[data-memory-section-save]");
    await settle();

    expect(memoryHealthStates().get(chatStatusKey(ref))).toBeUndefined();
    expect(query("[data-memory-over-budget-sections]")).toBeNull();
    expect(query("[data-memory-over-budget-resolved]")?.textContent?.trim()).toBe(
        language.structuredMemory.pages.overBudgetResolved,
    );
});
