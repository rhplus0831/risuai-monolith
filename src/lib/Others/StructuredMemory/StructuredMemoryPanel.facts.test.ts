// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { language } from "src/lang";
import { alertConfirm, alertSelect } from "src/ts/alert";
import { beginLocalSend } from "src/ts/process/localSends";
import { createChat, currentChatRef } from "src/ts/storage/chatStore.svelte";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import UnsavedEditorDrafts from "../UnsavedEditorDrafts.svelte";
import { pressMemoryRebuild } from "./memoryRecordPress";
import { requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import {
    type MemoryFact,
    type MemoryPage,
    type StructuredMemoryContentsAnswer,
    type StructuredMemoryEdit,
} from "../../../../shared/structuredMemory.ts";
import {
    choosePageView,
    chooseTab,
    click,
    deferred,
    expandStatusRows,
    open,
    press,
    query,
    reads,
    ref,
    sentEdits,
    settle,
    setupStructuredMemoryPanel,
    target,
    typePageField,
} from "./tests/panelHarness";

const io = await vi.hoisted(async () => (await import("./tests/panelMocks")).createPanelIo());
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
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
});

function chooseSelectElement(select: HTMLSelectElement, value: string) {
    changeSelect(select, value);
    flushSync();
}

function serveFactsAndPages(initialFacts?: MemoryFact[], options: { paused?: boolean; pages?: MemoryPage[] } = {}) {
    let revCount = 1;
    let currentRev = `rev-${revCount}`;
    const pages: MemoryPage[] = options.pages ?? [
        {
            id: "ada",
            type: "character",
            title: "Ada",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            links: [],
            history: [],
        },
        {
            id: "harbor",
            type: "location",
            title: "Harbor",
            aliases: [],
            contextMode: "auto",
            sections: [
                { heading: "Overview", body: "Busy dock", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            links: [],
            history: [],
        },
    ];
    let currentFacts: MemoryFact[] = initialFacts ?? [
        {
            id: "f-secret",
            fact: "Vault key sits inside the iron lantern",
            visibility: "secret",
            subjectPageId: "harbor",
            holders: [{ pageId: "ada", stance: "knows" }],
            quote: "Look inside the iron lantern.",
            provenance: ["e1"],
            sources: [],
            locked: false,
            updatedAt: 30,
        },
        {
            id: "f-unsupported",
            fact: "Old ferry rumor",
            visibility: "common",
            subjectPageId: "harbor",
            holders: [],
            quote: "Ferry might sail.",
            provenance: ["e-gone"],
            sources: [],
            locked: false,
            unsupported: true,
            updatedAt: 20,
        },
        {
            id: "f-suppressed",
            fact: "Suppressed gossip",
            visibility: "common",
            holders: [
                { pageId: "ada", stance: "knows" },
                { pageId: "ada", stance: "believes" },
            ],
            quote: "Rumor.",
            provenance: [],
            sources: [],
            locked: false,
            suppressed: true,
            userCorrected: true,
            updatedAt: 10,
        },
    ];

    const fallback = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, fetchOptions) => {
        if (url === "/api/memory/structured/c/k") {
            const contents: StructuredMemoryContentsAnswer = {
                revision: currentRev,
                pages: pages.map(({ id, type, title }) => ({ id, type, title })),
                trash: [],
                events: [{ id: "e1", title: "Arrival", status: "active" }],
                threads: [],
                facts: currentFacts.map(({ id, visibility }) => ({ id, visibility })),
                runs: [],
                adoption: { adoptable: 0, declined: false, resettable: false },
                rebuild: null,
                recordedLanguage: null,
                health: {
                    paused: Boolean(options.paused),
                    lastRunFailed: false,
                    storedStale: 0,
                    pendingRepairs: 0,
                    unsupportedSections: 0,
                    unsupportedFacts: currentFacts.filter(({ unsupported }) => unsupported).length,
                    overBudgetSections: 0,
                },
                unsupportedPages: [],
            };
            return Response.json(contents);
        }
        if (url.startsWith("/api/memory/structured/c/k/facts")) {
            const stage = new URL(url, "http://localhost").searchParams.get("sceneParticipants") === "1";
            return Response.json({
                revision: currentRev,
                facts: currentFacts,
                next: null,
                rebuild: null,
                sceneParticipants: stage ? pages.find(({ type }) => type === "scene")?.participants : undefined,
            });
        }
        if (url.startsWith("/api/memory/structured/c/k/records/pages/")) {
            const id = decodeURIComponent(url.split("/").pop()!);
            return Response.json({ revision: currentRev, data: pages.find((p) => p.id === id) });
        }
        if (url.startsWith("/api/memory/structured/c/k/find?")) {
            return Response.json({
                revision: currentRev,
                hits: [
                    {
                        kind: "fact",
                        id: "f-secret",
                        fact: "Vault key sits inside the iron lantern",
                        visibility: "secret",
                        subjectPageId: "harbor",
                        holders: [{ pageId: "ada", stance: "knows" }],
                        excerpt: "Vault key sits inside the iron lantern",
                    },
                ],
                next: null,
            });
        }
        if (url === "/api/memory/structured/c/k/edits") {
            const body = JSON.parse(String(init?.body)) as {
                revision: string;
                edit: Extract<StructuredMemoryEdit, { factId: string } | { kind: "factAdd" }>;
            };
            const { edit } = body;
            currentRev = `rev-${++revCount}`;
            if (edit.kind === "factAdd") {
                const created: MemoryFact = {
                    id: `f-added-${revCount}`,
                    fact: edit.fact,
                    visibility: edit.visibility,
                    ...(edit.subjectPageId ? { subjectPageId: edit.subjectPageId } : {}),
                    holders: edit.holders,
                    quote: "",
                    provenance: [],
                    sources: [],
                    locked: false,
                    userCorrected: true,
                    updatedAt: 100,
                };
                currentFacts = [created, ...currentFacts];
                return Response.json({ revision: currentRev, kind: "facts", data: created });
            }
            if (edit.kind === "factDelete") {
                currentFacts = currentFacts.filter(({ id }) => id !== edit.factId);
                return Response.json({ revision: currentRev, kind: "facts", data: null });
            }
            const targetFact = currentFacts.find(({ id }) => id === edit.factId)!;
            let updated = { ...targetFact };
            if (edit.kind === "factEdit") {
                updated = {
                    ...updated,
                    ...(edit.fact !== undefined ? { fact: edit.fact } : {}),
                    ...(edit.visibility !== undefined ? { visibility: edit.visibility } : {}),
                    ...(edit.subjectPageId === null
                        ? {}
                        : edit.subjectPageId !== undefined
                          ? { subjectPageId: edit.subjectPageId }
                          : {}),
                    ...(edit.holders !== undefined ? { holders: edit.holders } : {}),
                    userCorrected: true,
                };
                if (edit.subjectPageId === null) delete updated.subjectPageId;
            } else if (edit.kind === "factLock") {
                updated.locked = edit.locked;
            } else if (edit.kind === "factSuppress") {
                updated.suppressed = edit.suppressed;
            } else if (edit.kind === "factKeep") {
                delete updated.unsupported;
                if (edit.preserve) updated.userCorrected = true;
            } else if (edit.kind === "factRelease") {
                delete updated.userCorrected;
            }
            currentFacts = currentFacts.map((fact) => (fact.id === updated.id ? updated : fact));
            return Response.json({ revision: currentRev, kind: "facts", data: updated });
        }
        return fallback(url, init, fetchOptions);
    });
    return {
        pages,
        replaceFacts(next: MemoryFact[]) {
            currentFacts = next;
            currentRev = `rev-${++revCount}`;
        },
    };
}

it("renders facts with duplicate holder keys safely, filters by visibility/search/page, and focuses requested fact targets", async () => {
    serveFactsAndPages();
    await open();
    await chooseTab("facts");
    await settle();

    const items = () => [...target.querySelectorAll<HTMLElement>("[data-memory-fact-item]")];
    expect(query("[data-memory-fact-filter]")?.getAttribute("data-memory-fact-filter")).toBe("asymmetric");
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret"]);

    const filterGroup = query("[data-memory-fact-filter]")!;
    const allButton = [...filterGroup.querySelectorAll("button")].find((btn) =>
        btn.textContent?.startsWith(`${language.structuredMemory.facts.filters.all} (`),
    )!;
    allButton.click();
    flushSync();
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret", "f-unsupported", "f-suppressed"]);

    const secretButton = [...filterGroup.querySelectorAll("button")].find((btn) =>
        btn.textContent?.startsWith(`${language.structuredMemory.facts.filters.secret} (`),
    )!;
    secretButton.click();
    flushSync();
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret"]);

    allButton.click();
    flushSync();

    const searchInput = target.querySelector<HTMLInputElement>(
        `[data-memory-facts] input[placeholder="${language.structuredMemory.facts.search}"]`,
    )!;
    searchInput.value = "ferry";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-unsupported"]);

    searchInput.value = "";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const pageSelect = [...target.querySelectorAll<HTMLSelectElement>("[data-memory-facts] select")][0];
    chooseSelectElement(pageSelect, "ada");
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret", "f-suppressed"]);
});

it("opens directly to a requested fact target when opened via requestMemoryPanelTarget", async () => {
    serveFactsAndPages();
    requestMemoryPanelTarget(ref, { tab: "facts", id: "f-suppressed" });
    await open();
    expect(query('[data-memory-fact-item="f-suppressed"]')?.getAttribute("aria-current")).toBe("true");
});

it("opens the evidence review from Pages and clears a previous person, search and matrix view on Facts", async () => {
    serveFactsAndPages([
        fact("ferry", { unsupported: true, provenance: ["gone"], subjectPageId: "harbor" }),
        fact("key", { visibility: "secret", holders: [{ pageId: "ada", stance: "knows" }] }),
    ]);
    await open();
    await expandStatusRows();
    const review = async () => {
        press("[data-memory-unsupported-facts]");
        await settle();
        expect(query('[data-memory-fact-filter="unsupported"]')).not.toBeNull();
        expect(factIds()).toEqual(["ferry"]);
        expect(document.activeElement).toBe(query(factHead("ferry")));
    };
    await review();

    chooseFactFilter("asymmetric");
    click('[data-memory-fact-person="ada"]');
    typePageField(factSearch, "key");
    expect(factIds()).toEqual(["key"]);
    const matrix = [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-view] button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.facts.views.matrix,
    );
    matrix!.click();
    flushSync();
    expect(query("[data-memory-fact-matrix]")).not.toBeNull();
    await review();
    expect(personSelect().value).toBe("");
    expect(target.querySelector<HTMLInputElement>(factSearch)!.value).toBe("");
});

it("keeps a new fact draft when leaving it to review the only common fact", async () => {
    serveFactsAndPages([fact("ferry", { unsupported: true, provenance: ["gone"] })]);
    await open();
    await chooseTab("facts");
    await expandStatusRows();
    expect(factIds()).toEqual([]);
    press("[data-memory-fact-add-open]");
    const input = "[data-memory-fact-add] input";
    typePageField(input, "Unfinished fact");
    vi.mocked(alertSelect).mockResolvedValueOnce("0");
    press("[data-memory-unsupported-facts]");
    await settle();
    expect(query(input)).not.toBeNull();
    expect(factIds()).toEqual([]);
    vi.mocked(alertSelect).mockResolvedValueOnce("1");
    press("[data-memory-unsupported-facts]");
    await settle();
    expect(query(input)).toBeNull();
    expect(factIds()).toEqual(["ferry"]);
    press("[data-memory-fact-add-open]");
    expect(target.querySelector<HTMLInputElement>(input)!.value).toBe("Unfinished fact");
});

it("lists the facts that a chat's first added fact stored from its old events", async () => {
    const server = serveFactsAndPages([]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    const serve = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation((url, init, options) => {
        if (url === "/api/memory/structured/c/k/edits") server.replaceFacts([fact("from-event")]);
        return serve(url, init, options);
    });
    click("[data-memory-fact-add-open]");
    typePageField("[data-memory-fact-add] input", "New watchtower signal");
    click("[data-memory-fact-add-save]");
    await settle();
    expect(factIds()).toHaveLength(2);
    expect(factIds()).toContain("from-event");
});

it("creates, edits, reveals, locks, suppresses, keeps, releases, and deletes facts and respects readOnly", async () => {
    serveFactsAndPages();
    await open();
    await chooseTab("facts");
    await settle();
    chooseFactFilter("all");
    const factReads = reads("facts").length;

    click("[data-memory-fact-add-open]");
    expect(document.activeElement).toBe(query("[data-memory-fact-add] input"));
    typePageField("[data-memory-fact-add] input", "New watchtower signal");
    const addSelects = [...target.querySelectorAll<HTMLSelectElement>("[data-memory-fact-add] select")];
    chooseSelectElement(addSelects[0], "secret");
    chooseSelectElement(addSelects[1], "harbor");
    chooseSelectElement(addSelects[2], "ada");
    const addHolderButton = [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-add] button")].find(
        (btn) => btn.textContent?.includes(language.structuredMemory.facts.addHolder),
    )!;
    addHolderButton.click();
    flushSync();
    click("[data-memory-fact-add-save]");
    await settle();

    expect(sentEdits().at(-1)?.edit).toEqual({
        kind: "factAdd",
        fact: "New watchtower signal",
        visibility: "secret",
        subjectPageId: "harbor",
        holders: [{ pageId: "ada", stance: "knows" }],
    });

    // A row's actions render only once its head is pressed.
    click('[data-memory-fact-item="f-secret"] [data-memory-fact-toggle]');
    click('[data-memory-fact-item="f-secret"] [data-memory-fact-reveal]');
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factEdit", factId: "f-secret", visibility: "common" });

    click('[data-memory-fact-item="f-secret"] [data-memory-fact-edit]');
    typePageField('[data-memory-fact-item="f-secret"] [data-memory-fact-edit-form] input', "Updated vault secret");
    const editSaveBtn = [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-edit-form] button")].find(
        (btn) => btn.textContent?.trim() === language.structuredMemory.pages.save,
    )!;
    editSaveBtn.click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toMatchObject({
        kind: "factEdit",
        factId: "f-secret",
        fact: "Updated vault secret",
    });

    const btnByText = (itemId: string, label: string) =>
        [...target.querySelectorAll<HTMLButtonElement>(`[data-memory-fact-item="${itemId}"] button`)].find(
            (btn) => btn.textContent?.trim() === label,
        )!;
    btnByText("f-secret", language.structuredMemory.facts.lock).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factLock", factId: "f-secret", locked: true });

    btnByText("f-secret", language.structuredMemory.facts.suppress).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factSuppress", factId: "f-secret", suppressed: true });

    click('[data-memory-fact-item="f-unsupported"] [data-memory-fact-toggle]');
    btnByText("f-unsupported", language.structuredMemory.facts.keepPreserve).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factKeep", factId: "f-unsupported", preserve: true });

    click('[data-memory-fact-item="f-suppressed"] [data-memory-fact-toggle]');
    btnByText("f-suppressed", language.structuredMemory.facts.release).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factRelease", factId: "f-suppressed" });

    click('[data-memory-fact-item="f-suppressed"] [data-memory-fact-delete]');
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factDelete", factId: "f-suppressed" });
    expect(query('[data-memory-fact-item="f-suppressed"]')).toBeNull();

    expect(reads("facts").length - factReads).toBe(0);

    // readOnly mode disables fact mutation buttons
    click('[data-memory-fact-item="f-secret"] [data-memory-fact-toggle]');
    const endSend = beginLocalSend(ref)!;
    flushSync();
    expect(query("[data-memory-facts]")?.getAttribute("data-read-only")).toBe("true");
    expect(
        (query('[data-memory-fact-item="f-secret"] [data-memory-fact-edit]')?.closest("button") as HTMLButtonElement)
            .disabled,
    ).toBe(true);
    endSend();
    flushSync();
});

async function saveFirstPageFact() {
    await open();
    click('[data-memory-page="ada"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-page-fact-add-open]");
    typePageField("[data-memory-page-fact-add] input", "New watchtower signal");
    press("[data-memory-page-fact-add-save]");
    await settle();
}

it("shows the first saved fact once in Manage and Read and keeps it when adding a non-selected sibling chat", async () => {
    serveFactsAndPages([]);
    await saveFirstPageFact();

    const rows = () => [...target.querySelectorAll("[data-memory-page-fact-item] p")].map((row) => row.textContent);
    expect(sentEdits()).toMatchObject([{ revision: "rev-1", edit: { kind: "factAdd" } }]);
    expect(rows()).toEqual(["New watchtower signal"]);
    await choosePageView("read");
    expect(rows()).toEqual(["New watchtower signal"]);
    expect(query("[data-memory-page-empty-fields]")?.textContent).not.toContain(
        language.structuredMemory.pages.facts.title,
    );
    expect(reads("facts")).toHaveLength(1);
    expect(reads("records/pages/ada")).toHaveLength(1);
    createChat("c", { message: [], note: "", name: "Other", localLore: [] }, { select: false });
    await settle();
    expect(currentChatRef()).toEqual(ref);
    expect(rows()).toEqual(["New watchtower signal"]);
    expect(reads("facts")).toHaveLength(1);
});

it.each(["refresh", "newer contents"])("rereads the page after %s during a fact edit", async (change) => {
    const state = serveFactsAndPages([]);
    const serve = io.authFetch.getMockImplementation()!;
    const edit = deferred<void>();
    io.authFetch.mockImplementation(async (url, init, options) => {
        const answer = await serve(url, init, options);
        if (url.endsWith("/edits")) await edit.promise;
        return answer;
    });
    await saveFirstPageFact();
    if (change === "refresh") {
        click("[data-memory-panel-refresh]");
        await settle();
    } else {
        state.pages[0].sections[0].body = "Tower guard";
        state.replaceFacts([]);
    }
    expect(reads("records/pages/ada")).toHaveLength(1);
    edit.resolve();
    await settle();
    expect(reads("records/pages/ada")).toHaveLength(2);
    expect(query("[data-memory-section-body]")?.textContent).toBe(state.pages[0].sections[0].body);
});

it("ignores a late facts response when a refresh replaces the first saved fact", async () => {
    const state = serveFactsAndPages([]);
    const serve = io.authFetch.getMockImplementation()!;
    const firstRead = deferred<void>();
    io.authFetch.mockImplementation(async (url, init, options) => {
        const answer = await serve(url, init, options);
        if (url.includes("/facts") && reads("facts").length === 1) await firstRead.promise;
        return answer;
    });
    await saveFirstPageFact();
    expect(reads("facts")).toHaveLength(1);

    state.replaceFacts([fact("replacement", { holders: [{ pageId: "ada", stance: "knows" }] })]);
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query('[data-memory-page-fact-item="replacement"]')).not.toBeNull();
    expect(reads("facts")[0][1]?.signal?.aborted).toBe(true);
    firstRead.resolve();
    await settle();
    expect(query('[data-memory-page-fact-item="replacement"]')).not.toBeNull();
    expect(query("[data-memory-page-facts]")?.textContent).not.toContain("New watchtower signal");
});

it("keeps page fact edits in Manage and opens Facts from Read rows and search hits", async () => {
    serveFactsAndPages();
    await open();
    await chooseTab("pages");

    click('[data-memory-page="ada"]');
    await settle();
    await choosePageView("read");
    const secret = '[data-memory-page-fact-item="f-secret"]';
    const factText = language.structuredMemory.facts;
    const factButton = (label: string) => {
        const row = query(secret);
        expect(row).not.toBeNull();
        return [...row!.querySelectorAll("button")].find((button) => button.textContent?.trim() === label);
    };
    const expectReadFactControlsHidden = () => {
        for (const selector of [
            "[data-memory-page-fact-reveal]",
            "[data-memory-page-fact-delete]",
            "[data-memory-page-fact-add-open]",
            "[data-memory-page-fact-add]",
            "[data-memory-page-fact-add-save]",
        ]) {
            expect(query(selector), selector).toBeNull();
        }
        expect(factButton(factText.lock)).toBeUndefined();
        expect(factButton(factText.unlock)).toBeUndefined();
    };
    expectReadFactControlsHidden();

    const openInFacts = factButton(language.structuredMemory.pages.facts.openInFacts)!;
    openInFacts.click();
    await settle();
    expect(query('[data-memory-fact-item="f-secret"]')?.getAttribute("aria-current")).toBe("true");

    await chooseTab("pages");
    typePageField("[data-memory-page-filter] input", "lantern");
    await settle();
    click("[data-memory-search-text]");
    await settle();
    click('[data-memory-find-kind="fact"]');
    await settle();
    expect(query('[data-memory-fact-item="f-secret"]')?.getAttribute("aria-current")).toBe("true");

    await chooseTab("pages");
    click('[data-memory-page="ada"]');
    await settle();
    await choosePageView("manage");
    press("[data-memory-page-fact-add-open]");
    expect(query("[data-memory-page-fact-add]")).not.toBeNull();
    await choosePageView("read");
    expectReadFactControlsHidden();
    await choosePageView("manage");
    typePageField("[data-memory-page-fact-add] input", "New watchtower signal");
    press("[data-memory-page-fact-add-save]");
    await settle();

    press(`${secret} [data-memory-page-fact-reveal]`);
    await settle();
    const lock = factButton(factText.lock);
    expect(lock?.disabled).toBe(false);
    lock!.click();
    await settle();
    press(`${secret} [data-memory-page-fact-delete]`);
    await settle();

    expect(sentEdits().map(({ edit }) => edit)).toEqual([
        {
            kind: "factAdd",
            fact: "New watchtower signal",
            visibility: "common",
            holders: [{ pageId: "ada", stance: "knows" }],
        },
        { kind: "factEdit", factId: "f-secret", visibility: "common" },
        { kind: "factLock", factId: "f-secret", locked: true },
        { kind: "factDelete", factId: "f-secret" },
    ]);
});

it("shows the first eight page facts in Read with secrets first and resets expansion on page selection", async () => {
    const factsReadOrder = [
        "common-3",
        "secret-2",
        "common-1",
        "common-4",
        "secret-1",
        "common-2",
        "common-7",
        "common-5",
        "common-6",
    ];
    serveFactsAndPages(
        factsReadOrder.map((id, index) => ({
            id,
            fact: `Fact ${id}`,
            visibility: id.startsWith("secret") ? "secret" : "common",
            subjectPageId: "ada",
            holders: id.startsWith("secret") ? [{ pageId: "ada", stance: "knows" }] : [],
            quote: "",
            provenance: [],
            sources: [],
            locked: false,
            updatedAt: index + 1,
        })),
    );
    await open();
    await chooseTab("pages");
    click('[data-memory-page="ada"]');
    await settle();

    const renderedIds = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-page-fact-item]")].map(
            (row) => row.dataset.memoryPageFactItem,
        );
    const firstEight = ["secret-2", "secret-1", "common-3", "common-1", "common-4", "common-2", "common-7", "common-5"];
    expect(renderedIds()).toEqual(firstEight);
    click("[data-memory-page-facts-all]");
    expect(renderedIds()).toEqual([...firstEight, "common-6"]);

    click('[data-memory-page="harbor"]');
    await settle();
    expect(query("[data-memory-page-detail] h2")?.textContent).toBe("Harbor");
    click('[data-memory-page="ada"]');
    await settle();
    expect(renderedIds()).toEqual(firstEight);

    await choosePageView("manage");
    expect(renderedIds()).toEqual(factsReadOrder);
    expect(query("[data-memory-page-facts-all]")).toBeNull();
});

it("clears facts-only chats on Start over instead of skipping /clear", async () => {
    io.authFetch.mockImplementation(async (url) => {
        if (url.includes("/cost?")) return Response.json({ calls: 0, messages: 0, estimatedTokens: 0 });
        if (url === "/api/memory/structured/c/k") {
            return Response.json({
                revision: "rev-facts-only",
                pages: [],
                trash: [],
                events: [],
                threads: [],
                facts: [{ id: "f1", visibility: "common" }],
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
        }
        if (url === "/api/memory/structured/c/k/clear") return Response.json({ cleared: true });
        throw new Error(`Unexpected url: ${url}`);
    });
    await pressMemoryRebuild(ref, "fresh");
    expect(io.authFetch.mock.calls.some(([url]) => url === "/api/memory/structured/c/k/clear")).toBe(true);
});

function fact(id: string, fields: Partial<MemoryFact> = {}): MemoryFact {
    return {
        id,
        fact: id,
        visibility: "common",
        holders: [],
        quote: "",
        provenance: [],
        sources: [],
        locked: false,
        updatedAt: 1,
        ...fields,
    };
}

function person(id: string, type: MemoryPage["type"] = "character"): MemoryPage {
    return { id, type, title: id, aliases: [], contextMode: "auto", sections: [], links: [], history: [] };
}

const factRow = (id: string) => `[data-memory-fact-item="${id}"]`;
const factHead = (id: string) => `${factRow(id)} [data-memory-fact-toggle]`;
const factIds = (root: ParentNode = target) =>
    [...root.querySelectorAll<HTMLElement>("[data-memory-fact-item]")].map((row) => row.dataset.memoryFactItem);
const personSelect = () => target.querySelector<HTMLSelectElement>("[data-memory-fact-person-select]")!;
const factInput = () => target.querySelector<HTMLInputElement>("[data-memory-fact-edit-form] input")!;
const factSearch = `[data-memory-facts] input[placeholder="${language.structuredMemory.facts.search}"]`;
const filterButtons = () => [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-filter] button")];
function chooseFactFilter(value: keyof typeof language.structuredMemory.facts.filters) {
    const button = filterButtons().find((button) =>
        button.textContent?.trim().startsWith(`${language.structuredMemory.facts.filters[value]} (`),
    );
    expect(button).toBeDefined();
    button!.click();
    flushSync();
}
function factAction(id: string, label: string) {
    const button = [...query(factRow(id))!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === label,
    );
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    button!.click();
    flushSync();
}

it("groups facts under All and narrows counts and belief marks to the chosen person", async () => {
    serveFactsAndPages(
        [
            fact("recent-common", { subjectPageId: "ada", updatedAt: 50 }),
            fact("old-secret", {
                visibility: "secret",
                holders: [{ pageId: "ada", stance: "believes" }],
                updatedAt: 10,
            }),
            fact("new-secret", {
                visibility: "secret",
                subjectPageId: "harbor",
                holders: [{ pageId: "ada", stance: "knows" }],
                updatedAt: 30,
            }),
            fact("suppressed", { holders: [{ pageId: "bea", stance: "knows" }], suppressed: true, updatedAt: 40 }),
            fact("unsupported", { subjectPageId: "bea", unsupported: true, updatedAt: 20 }),
            fact("missing", { subjectPageId: "gone" }),
        ],
        {
            pages: [
                person("bea"),
                person("ada"),
                person("silent"),
                person("harbor", "location"),
                person("empty", "note"),
                person("scene", "scene"),
            ],
        },
    );
    await open();
    await chooseTab("facts");
    expect(factIds()).toEqual(["new-secret", "old-secret"]);
    chooseFactFilter("all");

    expect(query('[data-memory-fact-person=""]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-fact-person=""]')?.textContent).toContain(language.structuredMemory.facts.factCount(6));
    expect(query('[data-memory-fact-person=""]')?.textContent).toContain(
        language.structuredMemory.facts.secretCount(2),
    );
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-fact-person]")].map(
            (row) => row.dataset.memoryFactPerson,
        ),
    ).toEqual(["", "ada", "bea"]);
    for (const group of ["others", "without"]) {
        expect(query(`[data-memory-fact-people-group="${group}"]`)?.getAttribute("aria-expanded")).toBe("false");
    }
    expect(query('[data-memory-fact-person="harbor"]')).toBeNull();
    expect(query('[data-memory-fact-person="silent"]')).toBeNull();
    expect([...personSelect().options].map((option) => option.value)).toEqual(["", "ada", "bea", "harbor", "silent"]);
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-fact-group]")].map(
            (group) => group.dataset.memoryFactGroup,
        ),
    ).toEqual(["secret", "common"]);
    expect(query('[data-memory-fact-group="secret"] h3')?.textContent).toBe(
        `${language.structuredMemory.facts.groups.secret} (2)`,
    );
    expect(query('[data-memory-fact-group="common"] h3')?.textContent).toBe(
        `${language.structuredMemory.facts.groups.common} (4)`,
    );
    expect(factIds()).toEqual(["new-secret", "old-secret", "recent-common", "suppressed", "unsupported", "missing"]);
    expect(query(factHead("missing"))?.textContent).toContain(language.structuredMemory.facts.missingPage("gone"));
    expect(query(factHead("old-secret"))?.textContent).toContain(language.structuredMemory.facts.believedBy);

    click('[data-memory-fact-person="ada"]');
    expect(personSelect().value).toBe("ada");
    expect(factIds()).toEqual(["new-secret", "old-secret", "recent-common"]);
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-fact-role-group]")].map(
            (group) => group.dataset.memoryFactRoleGroup,
        ),
    ).toEqual(["knows", "believes", "about"]);
    expect(filterButtons().map((button) => button.textContent?.trim())).toEqual([
        `${language.structuredMemory.facts.filters.asymmetric} (2)`,
        `${language.structuredMemory.facts.filters.secret} (2)`,
        `${language.structuredMemory.facts.filters.common} (1)`,
        `${language.structuredMemory.facts.filters.all} (3)`,
    ]);
    expect(query(factHead("old-secret"))?.textContent).toContain(language.structuredMemory.facts.stances.believes);
    expect(query(factHead("recent-common"))?.textContent).not.toContain(
        language.structuredMemory.facts.stances.believes,
    );
    chooseFactFilter("common");
    expect(factIds()).toEqual(["recent-common"]);
    expect(query("[data-memory-fact-group]")).toBeNull();

    for (const special of ["suppressed", "unsupported"] as const) {
        click('[data-memory-fact-person="bea"]');
        chooseFactFilter(special);
        expect(factIds()).toEqual([special]);
        click('[data-memory-fact-person="ada"]');
        expect(factIds()).toEqual([]);
        expect(query("[data-memory-fact-filter]")?.getAttribute("data-memory-fact-filter")).toBe(special);
        expect(filterButtons().map((button) => button.textContent?.trim())).toContain(
            `${language.structuredMemory.facts.filters[special]} (0)`,
        );
        chooseFactFilter("all");
        expect(filterButtons()).toHaveLength(4);
    }
});

it("expands the folded other pages and characters without facts", async () => {
    serveFactsAndPages([fact("harbor-fact", { subjectPageId: "harbor" })], {
        pages: [person("harbor", "location"), person("silent")],
    });
    await open();
    await chooseTab("facts");
    for (const [group, id] of [
        ["others", "harbor"],
        ["without", "silent"],
    ]) {
        const toggle = `[data-memory-fact-people-group="${group}"]`;
        expect(query(toggle)?.getAttribute("aria-expanded")).toBe("false");
        expect(query(`[data-memory-fact-person="${id}"]`)).toBeNull();
        click(toggle);
        expect(query(toggle)?.getAttribute("aria-expanded")).toBe("true");
        expect(query(`[data-memory-fact-person="${id}"]`)).not.toBeNull();
    }
});

it("shares the person select with the people list and resets All when a page leaves the list", async () => {
    serveFactsAndPages([
        fact("harbor-fact", { subjectPageId: "harbor" }),
        fact("ada-fact", { holders: [{ pageId: "ada", stance: "knows" }] }),
    ]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    chooseSelectElement(personSelect(), "harbor");
    expect(query('[data-memory-fact-person="harbor"]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-fact-people-group="others"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(factIds()).toEqual(["harbor-fact"]);
    click('[data-memory-fact-person="ada"]');
    expect(personSelect().value).toBe("ada");
    expect(factIds()).toEqual(["ada-fact"]);
    chooseSelectElement(personSelect(), "harbor");
    click(factHead("harbor-fact"));
    press(`${factRow("harbor-fact")} [data-memory-fact-delete]`);
    await settle();
    expect(personSelect().value).toBe("");
    expect(query('[data-memory-fact-person=""]')?.getAttribute("aria-current")).toBe("true");
    expect(query('[data-memory-fact-person="harbor"]')).toBeNull();
    expect([...personSelect().options].map((option) => option.value)).toEqual(["", "ada"]);
    expect(factIds()).toEqual(["ada-fact"]);
});

it("reuses fact bodies and the stage only while the accepted edit revision still matches", async () => {
    const scene = { ...person("scene", "scene"), participants: ["ada"] };
    const secret = fact("secret", { visibility: "secret", holders: [{ pageId: "cora", stance: "knows" }] });
    const state = serveFactsAndPages([secret], {
        pages: [person("ada"), person("bea"), person("cora"), scene],
    });
    requestMemoryPanelTarget(ref, { tab: "facts", id: "secret" });
    await open();
    const contentsReads = () => io.authFetch.mock.calls.filter(([url]) => url === "/api/memory/structured/c/k").length;
    const before = contentsReads();
    const stage = (id: string) => query(`${factRow(id)} [data-memory-fact-unaware-stage]`)?.textContent;
    expect(stage("secret")).toContain("ada");

    const factReads = reads("facts").length;
    const sceneReads = reads("records/pages/scene").length;
    factAction("secret", language.structuredMemory.facts.lock);
    await settle();
    expect(contentsReads() - before).toBe(1);
    expect([reads("facts").length - factReads, reads("records/pages/scene").length - sceneReads]).toEqual([0, 0]);
    expect(stage("secret")).toContain("ada");

    const serve = io.authFetch.getMockImplementation()!;
    io.authFetch.mockImplementation(async (url, init, options) => {
        const answer = await serve(url, init, options);
        if (url.endsWith("/edits")) {
            scene.participants = ["bea"];
            state.replaceFacts([{ ...secret, id: "replacement" }]);
        }
        return answer;
    });
    factAction("secret", language.structuredMemory.facts.unlock);
    await settle();
    expect(sentEdits().map(({ revision }) => revision)).toEqual(["rev-1", "rev-2"]);
    expect(reads("facts")).toHaveLength(factReads + 1);
    expect(factIds()).toEqual(["replacement"]);
    expect(stage("replacement")).toContain("bea");
});

it.each(["refused", "missing body"])("rereads facts after an unconfirmed lock (%s)", async (reason) => {
    serveFactsAndPages([fact("secret", { visibility: "secret" })]);
    requestMemoryPanelTarget(ref, { tab: "facts", id: "secret" });
    await open();
    io.authFetch.mockResolvedValueOnce(
        reason === "refused"
            ? Response.json({ reason: "changed" }, { status: 409 })
            : Response.json({ revision: "rev-1", kind: "facts", data: null }),
    );
    factAction("secret", language.structuredMemory.facts.lock);
    await settle();
    expect(reads("facts")).toHaveLength(2);
    expect(factIds()).toEqual(["secret"]);
});

it("shows evidence and actions only for the pressed row and sends its fact edits", async () => {
    serveFactsAndPages([
        fact("secret", { visibility: "secret", quote: "The lantern holds the key.", provenance: ["e1"] }),
        fact("keep", { unsupported: true }),
        fact("preserve", { unsupported: true }),
    ]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    for (const id of ["secret", "keep", "preserve"]) {
        expect(query(factHead(id))?.getAttribute("aria-expanded")).toBe("false");
        expect(query(factRow(id))!.querySelectorAll("button")).toHaveLength(1);
        expect(query(`${factRow(id)} [data-memory-fact-evidence]`)).toBeNull();
    }
    click(factHead("secret"));
    expect(query(factHead("secret"))?.getAttribute("aria-expanded")).toBe("true");
    expect(query(`${factRow("secret")} [data-memory-fact-evidence]`)?.textContent).toContain(
        "The lantern holds the key.",
    );
    expect(query(`${factRow("secret")} [data-memory-fact-evidence]`)?.textContent).toContain("Arrival");
    press(`${factRow("secret")} [data-memory-fact-reveal]`);
    await settle();
    press(`${factRow("secret")} [data-memory-fact-edit]`);
    typePageField("[data-memory-fact-edit-form] input", "The key moved");
    factAction("secret", language.structuredMemory.facts.save);
    await settle();
    for (const label of ["lock", "unlock", "suppress", "show"] as const) {
        factAction("secret", language.structuredMemory.facts[label]);
        await settle();
    }
    click(factHead("keep"));
    expect(query(factRow("secret"))!.querySelectorAll("button")).toHaveLength(1);
    expect(query(`${factRow("secret")} [data-memory-fact-evidence]`)).toBeNull();
    factAction("keep", language.structuredMemory.facts.keep);
    await settle();
    click(factHead("preserve"));
    factAction("preserve", language.structuredMemory.facts.keepPreserve);
    await settle();
    factAction("preserve", language.structuredMemory.facts.release);
    await settle();
    press(`${factRow("preserve")} [data-memory-fact-delete]`);
    await settle();
    expect(sentEdits().map(({ edit }) => edit)).toEqual([
        { kind: "factEdit", factId: "secret", visibility: "common" },
        {
            kind: "factEdit",
            factId: "secret",
            fact: "The key moved",
            visibility: "common",
            subjectPageId: null,
            holders: [],
        },
        { kind: "factLock", factId: "secret", locked: true },
        { kind: "factLock", factId: "secret", locked: false },
        { kind: "factSuppress", factId: "secret", suppressed: true },
        { kind: "factSuppress", factId: "secret", suppressed: false },
        { kind: "factKeep", factId: "keep", preserve: false },
        { kind: "factKeep", factId: "preserve", preserve: true },
        { kind: "factRelease", factId: "preserve" },
        { kind: "factDelete", factId: "preserve" },
    ]);
});

it("puts away and restores a draft when its row closes or navigation removes it", async () => {
    serveFactsAndPages([
        fact("draft", { visibility: "secret", holders: [{ pageId: "ada", stance: "knows" }] }),
        fact("other", { subjectPageId: "harbor" }),
    ]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    const departures = [
        () => click(factHead("draft")),
        () => click(factHead("other")),
        () => chooseSelectElement(personSelect(), "harbor"),
        () => chooseFactFilter("common"),
        () => typePageField(factSearch, "other"),
    ];
    for (const depart of departures) {
        if (query(factHead("draft"))?.getAttribute("aria-expanded") !== "true") click(factHead("draft"));
        press(`${factRow("draft")} [data-memory-fact-edit]`);
        typePageField("[data-memory-fact-edit-form] input", "My unfinished correction");
        depart();
        expect(query("[data-memory-fact-edit-form]")).toBeNull();
        expect(query("[data-memory-fact-add-open]")!.closest("button")!.disabled).toBe(false);
        expect(editorDrafts.records).toMatchObject([
            { state: "preserved", value: { fact: "My unfinished correction" } },
        ]);
        chooseSelectElement(personSelect(), "");
        chooseFactFilter("all");
        typePageField(factSearch, "");
        if (query(factHead("draft"))?.getAttribute("aria-expanded") !== "true") click(factHead("draft"));
        expect(query("[data-memory-fact-edit-form]")).toBeNull();
        press(`${factRow("draft")} [data-memory-fact-edit]`);
        expect(factInput().value).toBe("My unfinished correction");
        // Put the restored form away before trying the next way of leaving its row.
        press(`${factRow("draft")} [data-memory-fact-edit]`);
    }
    expect(sentEdits()).toEqual([]);
});

it("opens the current fact after Reveal and keeps the old draft as a copyable conflict", async () => {
    serveFactsAndPages([fact("secret", { fact: "Saved secret", visibility: "secret" })]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    const recovery = mount(UnsavedEditorDrafts, { target });
    try {
        click(factHead("secret"));
        press(`${factRow("secret")} [data-memory-fact-edit]`);
        typePageField("[data-memory-fact-edit-form] input", "My unsaved secret");
        click(factHead("secret"));
        click(factHead("secret"));
        press(`${factRow("secret")} [data-memory-fact-reveal]`);
        await settle();
        press(`${factRow("secret")} [data-memory-fact-edit]`);
        expect(factInput().value).toBe("Saved secret");
        expect(target.querySelector<HTMLSelectElement>("[data-memory-fact-edit-form] select")!.value).toBe("common");
        const recoveryList = [...target.querySelectorAll("details")].find((details) =>
            details.querySelector("summary")?.textContent?.includes(language.unsavedEditorDrafts.title),
        )!;
        expect(recoveryList).toBeDefined();
        expect(recoveryList.textContent).toContain(language.unsavedEditorDrafts.conflict);
        expect(JSON.parse(recoveryList.querySelector("textarea")!.value)).toMatchObject({
            fact: "My unsaved secret",
            visibility: "secret",
        });
        expect(recoveryList.querySelector("textarea")!.readOnly).toBe(true);
        expect(sentEdits().map(({ edit }) => edit)).toEqual([
            { kind: "factEdit", factId: "secret", visibility: "common" },
        ]);
    } finally {
        await unmount(recovery);
    }
});

it("cuts secrets before common facts and opens a jumped common fact beyond the cut under All", async () => {
    const common = fact("common-target", { fact: "Common lantern record", subjectPageId: "harbor", updatedAt: 1000 });
    const secrets = Array.from({ length: 201 }, (_, i) =>
        fact(`secret-${i}`, { visibility: "secret", updatedAt: i + 1 }),
    );
    serveFactsAndPages([common, ...secrets]);
    await open();
    await chooseTab("facts");
    expect(factIds()).toEqual(Array.from({ length: 200 }, (_, i) => `secret-${200 - i}`));
    expect(query('[data-memory-fact-group="common"]')).toBeNull();
    await chooseTab("pages");
    click('[data-memory-page="harbor"]');
    await settle();
    await choosePageView("read");
    const link = [...query('[data-memory-page-fact-item="common-target"]')!.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.pages.facts.openInFacts,
    )!;
    link.click();
    await settle();
    expect(query('[data-memory-fact-person=""]')?.getAttribute("aria-current")).toBe("true");
    expect(query("[data-memory-fact-filter]")?.getAttribute("data-memory-fact-filter")).toBe("all");
    expect(target.querySelector<HTMLInputElement>(factSearch)!.value).toBe("");
    expect(factIds()).toEqual([...Array.from({ length: 201 }, (_, i) => `secret-${200 - i}`), "common-target"]);
    expect(query(factHead("common-target"))?.getAttribute("aria-expanded")).toBe("true");
    expect(query(`${factRow("common-target")} [data-memory-fact-edit]`)).not.toBeNull();

    // A search narrows to this row; clearing it restores the 200-row cut and puts the edit away.
    typePageField(factSearch, "Common lantern record");
    press(`${factRow("common-target")} [data-memory-fact-edit]`);
    typePageField("[data-memory-fact-edit-form] input", "Draft beyond the cut");
    typePageField(factSearch, "");
    expect(query(factRow("common-target"))).toBeNull();
    expect(query("[data-memory-fact-edit-form]")).toBeNull();
    expect(query("[data-memory-fact-add-open]")!.closest("button")!.disabled).toBe(false);
    typePageField(factSearch, "Common lantern record");
    press(`${factRow("common-target")} [data-memory-fact-edit]`);
    expect(factInput().value).toBe("Draft beyond the cut");
});

it("preserves an edited fact as a conflict when a reread removes it", async () => {
    const state = serveFactsAndPages([fact("gone", { subjectPageId: "harbor" }), fact("remaining")]);
    await open();
    await chooseTab("facts");
    chooseFactFilter("all");
    click(factHead("gone"));
    press(`${factRow("gone")} [data-memory-fact-edit]`);
    typePageField("[data-memory-fact-edit-form] input", "Draft of a removed fact");
    state.replaceFacts([fact("remaining")]);
    click("[data-memory-panel-refresh]");
    await settle();
    expect(query(factRow("gone"))).toBeNull();
    expect(query("[data-memory-fact-edit-form]")).toBeNull();
    expect(query("[data-memory-fact-add-open]")!.closest("button")!.disabled).toBe(false);
    expect(target.textContent).toContain(language.structuredMemory.facts.changed);
    expect(editorDrafts.records).toMatchObject([{ state: "conflicted", value: { fact: "Draft of a removed fact" } }]);
    expect(sentEdits()).toEqual([]);
});

it("highlights unaware subjects and on-stage characters, role groups, and the read-only Matrix view", async () => {
    const pages: MemoryPage[] = [
        person("ada"),
        person("bea"),
        person("cora"),
        person("dan"),
        { ...person("scene", "scene"), participants: ["ada", "cora"] },
    ];
    const factsList: MemoryFact[] = [
        fact("secret-unaware", {
            fact: "Ada is the missing heir",
            visibility: "secret",
            subjectPageId: "ada",
            holders: [{ pageId: "bea", stance: "knows" }],
            updatedAt: 40,
        }),
        fact("common-belief", {
            fact: "The harbor lighthouse is haunted",
            visibility: "common",
            holders: [{ pageId: "ada", stance: "believes" }],
            updatedAt: 30,
        }),
        fact("common-plain", {
            fact: "Tide rises at noon",
            visibility: "common",
            subjectPageId: "cora",
            holders: [{ pageId: "ada", stance: "knows" }],
            updatedAt: 20,
        }),
        fact("suppressed-secret", {
            fact: "Forgotten secret",
            visibility: "secret",
            suppressed: true,
            updatedAt: 10,
        }),
    ];
    serveFactsAndPages(factsList, { pages });
    requestMemoryPanelTarget(ref, { tab: "facts" });
    await open();

    expect(reads("records/pages/scene")).toHaveLength(0);
    // Default filter is asymmetric: shows secret + common-belief, omits plain common and suppressed secret.
    expect(factIds()).toEqual(["secret-unaware", "common-belief"]);
    expect(query(`${factRow("secret-unaware")} [data-memory-fact-unaware-subject]`)?.textContent).toContain("ada");
    expect(query(`${factRow("secret-unaware")} [data-memory-fact-unaware-stage]`)?.textContent).toContain("cora");
    expect(query(`${factRow("secret-unaware")} [data-memory-fact-unaware-stage]`)?.textContent).not.toContain("dan");

    // Ada has an unaware secret kept from her; Bea holds 1 secret and 0 unaware secrets.
    expect(query('[data-memory-fact-person="ada"] [data-memory-fact-person-unaware]')?.textContent?.trim()).toBe("1");
    expect(query('[data-memory-fact-person="bea"] [data-memory-fact-person-unaware]')).toBeNull();

    // Selecting Ada shows her unaware secret under the unaware role group.
    click('[data-memory-fact-person="ada"]');
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-fact-role-group]")].map(
            (group) => group.dataset.memoryFactRoleGroup,
        ),
    ).toEqual(["believes", "unaware"]);
    click('[data-memory-fact-person=""]');

    // Editing a fact and toggling to Matrix preserves the draft and closes the form cleanly.
    click(factHead("secret-unaware"));
    press(`${factRow("secret-unaware")} [data-memory-fact-edit]`);
    typePageField("[data-memory-fact-edit-form] input", "Preserved before matrix");

    const viewButtons = () => [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-view] button")];
    viewButtons()
        .find((btn) => btn.textContent?.trim() === language.structuredMemory.facts.views.matrix)!
        .click();
    flushSync();

    expect(query("[data-memory-fact-matrix]")).not.toBeNull();
    expect(query("[data-memory-fact-edit-form]")).toBeNull();
    expect(editorDrafts.records).toMatchObject([{ state: "preserved", value: { fact: "Preserved before matrix" } }]);

    // Relevant scope shows ada, cora (stage), bea (holder), omitting dan (offstage & unreferenced).
    const headers = () =>
        [...target.querySelectorAll<HTMLElement>("[data-memory-fact-matrix] thead th")]
            .slice(1)
            .map((th) => th.textContent?.trim());
    expect(headers().some((text) => text?.startsWith("dan"))).toBe(false);
    expect(headers().some((text) => text?.startsWith("ada"))).toBe(true);
    expect(headers().some((text) => text?.startsWith("bea"))).toBe(true);
    expect(headers().some((text) => text?.startsWith("cora"))).toBe(true);

    // Switch scope to all characters and check dan appears.
    const scopeButtons = () => [
        ...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-matrix-scope] button"),
    ];
    scopeButtons()
        .find((btn) => btn.textContent?.trim() === language.structuredMemory.facts.matrix.scopes.all)!
        .click();
    flushSync();
    expect(headers().some((text) => text?.startsWith("dan"))).toBe(true);

    // Cell stances reflect knows, believes, unaware-subject, unaware, and common.
    expect(query('[data-memory-fact-cell="secret-unaware:bea"]')?.getAttribute("data-stance")).toBe("knows");
    expect(query('[data-memory-fact-cell="secret-unaware:ada"]')?.getAttribute("data-stance")).toBe("unaware-subject");
    expect(query('[data-memory-fact-cell="secret-unaware:cora"]')?.getAttribute("data-stance")).toBe("unaware");
    expect(query('[data-memory-fact-cell="common-belief:ada"]')?.getAttribute("data-stance")).toBe("believes");
    expect(query('[data-memory-fact-cell="common-belief:bea"]')?.getAttribute("data-stance")).toBe("common");

    // Clicking a matrix row switches back to List with that fact expanded and highlighted.
    click("[data-memory-fact-matrix] tbody th button");
    await settle();
    expect(query("[data-memory-fact-matrix]")).toBeNull();
    expect(query('[data-memory-fact-item="secret-unaware"]')?.getAttribute("aria-current")).toBe("true");
    expect(query(factHead("secret-unaware"))?.getAttribute("aria-expanded")).toBe("true");
});

const matrixRows = () =>
    [...target.querySelectorAll("[data-memory-fact-matrix] tbody th button > span:last-child")].map(
        (fact) => fact.textContent,
    );
const matrixColumns = () =>
    [...target.querySelectorAll("[data-memory-fact-matrix] thead th")].slice(1).map((th) => th.textContent?.trim());
const matrixButton = (label: string) =>
    [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-matrix] button")].find(
        (button) => button.textContent?.trim() === label,
    );
function pressMatrixButton(label: string) {
    const button = matrixButton(label);
    expect(button, label).toBeDefined();
    button!.click();
    flushSync();
}
const { showMore } = language.structuredMemory.panel;
/** Secrets in the order the tab lists them: `record-0` is the newest. Ada knows all but one, which is about her. */
const matrixFacts = (count: number) =>
    Array.from({ length: count }, (_, i) =>
        fact(`record-${i}`, {
            visibility: "secret",
            updatedAt: 1000 - i,
            ...(i === 110
                ? { subjectPageId: "ada", holders: [{ pageId: "bea", stance: "believes" as const }] }
                : { holders: [{ pageId: "ada", stance: "knows" as const }] }),
        }),
    );
const recordIds = (count: number) => Array.from({ length: count }, (_, i) => `record-${i}`);
async function openFactMatrix(facts: MemoryFact[]) {
    const state = serveFactsAndPages(facts, { pages: [person("ada"), person("bea"), person("cora")] });
    await open();
    await chooseTab("facts");
    const matrix = [...target.querySelectorAll<HTMLButtonElement>("[data-memory-fact-view] button")].find(
        (button) => button.textContent?.trim() === language.structuredMemory.facts.views.matrix,
    );
    expect(matrix).toBeDefined();
    matrix!.click();
    flushSync();
    return state;
}

it("adds fifty matrix rows per Show more, keeps them over a refresh and takes columns from facts not yet shown", async () => {
    const state = await openFactMatrix(matrixFacts(120));
    expect(matrixRows()).toEqual(recordIds(50));
    // Only `record-110` names Bea, and no fact names Cora.
    expect(matrixColumns()).toEqual(["ada", "bea"]);
    expect(query('[data-memory-fact-cell="record-110:bea"]')).toBeNull();

    pressMatrixButton(showMore(70));
    expect(matrixRows()).toEqual(recordIds(100));
    state.replaceFacts(matrixFacts(121));
    click("[data-memory-panel-refresh]");
    await settle();
    expect(matrixRows()).toEqual(recordIds(100));

    pressMatrixButton(showMore(21));
    expect(matrixRows()).toEqual(recordIds(121));
    expect([...target.querySelectorAll("[data-memory-fact-matrix] > button")]).toEqual([]);
    const stance = (cell: string) => query(`[data-memory-fact-cell="${cell}"]`)?.dataset.stance;
    expect(stance("record-110:ada")).toBe("unaware-subject");
    expect(stance("record-110:bea")).toBe("believes");
    expect(stance("record-111:ada")).toBe("knows");
    expect(stance("record-111:bea")).toBe("unaware");
});

// Each change leaves the same 110 facts listed, so only the change itself can shorten the table.
it.each([
    { change: "filter", apply: () => chooseFactFilter("all") },
    { change: "search text", apply: () => typePageField(factSearch, "record") },
    { change: "chosen person", apply: () => click('[data-memory-fact-person="ada"]') },
    { change: "scope", apply: () => pressMatrixButton(language.structuredMemory.facts.matrix.scopes.all) },
])("shows the first fifty matrix rows again when the $change changes", async ({ apply }) => {
    await openFactMatrix(matrixFacts(110));
    pressMatrixButton(showMore(60));
    expect(matrixRows()).toEqual(recordIds(100));
    apply();
    expect(matrixRows()).toEqual(recordIds(50));
    expect(matrixButton(showMore(60))).toBeDefined();
});

it("groups character page Read facts by perspective and hides empty slots with an Add in Manage line", async () => {
    const pages: MemoryPage[] = [
        {
            ...person("ada"),
            sections: [
                { heading: "identity", body: "Watchman", provenance: [], sources: [], locked: false, updatedAt: 1 },
            ],
            entries: [
                {
                    id: "e-inv",
                    slot: "inventory",
                    label: "Lantern",
                    text: "Iron lantern",
                    provenance: [],
                    sources: [],
                    locked: false,
                    updatedAt: 1,
                },
            ],
        },
        person("bea"),
    ];
    const factsList: MemoryFact[] = [
        fact("f-knows", {
            fact: "Harbor gate code",
            visibility: "secret",
            holders: [{ pageId: "ada", stance: "knows" }],
            locked: true,
            userCorrected: true,
            updatedAt: 40,
        }),
        fact("f-believes", {
            fact: "The pier is safe",
            visibility: "common",
            holders: [{ pageId: "ada", stance: "believes" }],
            updatedAt: 30,
        }),
        fact("f-unaware", {
            fact: "Ada is being watched",
            visibility: "secret",
            subjectPageId: "ada",
            holders: [{ pageId: "bea", stance: "knows" }],
            updatedAt: 20,
        }),
        fact("f-about", {
            fact: "Ada works night shifts",
            visibility: "common",
            subjectPageId: "ada",
            holders: [],
            updatedAt: 10,
        }),
    ];
    serveFactsAndPages(factsList, { pages });
    await open();
    await chooseTab("pages");
    click('[data-memory-page="ada"]');
    await settle();

    // Empty entry slots and their placeholder lines are hidden in Read mode; empty fields appear in one line.
    expect(query('[data-memory-entry-slot="inventory"]')).not.toBeNull();
    for (const emptySlot of ["condition", "abilities", "goals", "openContinuity"]) {
        expect(query(`[data-memory-entry-slot="${emptySlot}"]`)).toBeNull();
    }
    expect(query("[data-memory-entry-empty]")).toBeNull();
    const emptyLine = query("[data-memory-page-empty-fields]");
    expect(emptyLine?.textContent).toContain(language.structuredMemory.pages.headings.currentState);
    expect(emptyLine?.textContent).toContain(language.structuredMemory.pages.headings.condition);
    expect(emptyLine?.textContent).toContain(language.structuredMemory.pages.headings.abilities);
    expect(emptyLine?.textContent).toContain(language.structuredMemory.pages.headings.relationships);
    expect(emptyLine?.textContent).not.toContain(language.structuredMemory.pages.headings.inventory);

    // Character Read view groups facts by perspective and hides internal lock/userCorrected badges.
    expect(
        [...target.querySelectorAll<HTMLElement>("[data-memory-page-fact-group]")].map(
            (group) => group.dataset.memoryPageFactGroup,
        ),
    ).toEqual(["knows", "believes", "unaware", "about"]);
    expect(query('[data-memory-page-fact-item="f-knows"]')?.textContent).not.toContain(
        language.structuredMemory.facts.badges.locked,
    );
    expect(query('[data-memory-page-fact-item="f-knows"]')?.textContent).not.toContain(
        language.structuredMemory.facts.badges.userCorrected,
    );
    expect(query('[data-memory-page-fact-item="f-unaware"]')?.textContent).toContain(
        language.structuredMemory.pages.facts.unawareBadge,
    );

    // Clicking "Add in Manage" switches to Manage where empty entry slots and maintenance badges appear.
    click("[data-memory-page-empty-manage]");
    await settle();
    expect(query('[data-memory-entry-slot="abilities"]')?.textContent).toContain(
        language.structuredMemory.pages.headings.abilities,
    );
    expect(query('[data-memory-entry-slot="abilities"] [data-memory-entry-empty]')).not.toBeNull();
    expect(query('[data-memory-entry-slot="goals"] [data-memory-entry-empty]')).not.toBeNull();
    expect(query('[data-memory-page-fact-item="f-knows"]')?.textContent).toContain(
        language.structuredMemory.facts.badges.locked,
    );
});
