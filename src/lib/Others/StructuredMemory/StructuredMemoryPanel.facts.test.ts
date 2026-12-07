// @vitest-environment happy-dom
import { flushSync } from "svelte";
import { beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import { beginLocalSend } from "src/ts/process/localSends";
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

function chooseSelectElement(select: HTMLSelectElement, value: string) {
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

function serveFactsAndPages(initialFacts?: MemoryFact[], options: { paused?: boolean } = {}) {
    let revCount = 1;
    let currentRev = `rev-${revCount}`;
    const pages: MemoryPage[] = [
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
                pages: pages.map(({ id, type, title }) => ({ id, type, title, bytes: 100 })),
                trash: [],
                events: [{ id: "e1", title: "Arrival", status: "active", bytes: 100 }],
                threads: [],
                facts: currentFacts.map(({ id, visibility, fact }) => ({ id, visibility, fact, bytes: 100 })),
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
            return Response.json({ revision: currentRev, facts: currentFacts, next: null, rebuild: null });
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
}

it("renders facts with duplicate holder keys safely, filters by visibility/search/page, and focuses requested fact targets", async () => {
    serveFactsAndPages();
    await open();
    await chooseTab("facts");
    await settle();

    const items = () => [...target.querySelectorAll<HTMLElement>("[data-memory-fact-item]")];
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret", "f-unsupported", "f-suppressed"]);

    const filterGroup = query("[data-memory-fact-filter]")!;
    const secretButton = [...filterGroup.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes(language.structuredMemory.facts.filters.secret),
    )!;
    secretButton.click();
    flushSync();
    expect(items().map((el) => el.dataset.memoryFactItem)).toEqual(["f-secret"]);

    const allButton = [...filterGroup.querySelectorAll("button")].find((btn) =>
        btn.textContent?.includes(language.structuredMemory.facts.filters.all),
    )!;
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

it("creates, edits, reveals, locks, suppresses, keeps, releases, and deletes facts and respects readOnly", async () => {
    serveFactsAndPages();
    await open();
    await chooseTab("facts");
    await settle();

    click("[data-memory-fact-add-open]");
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

    btnByText("f-unsupported", language.structuredMemory.facts.keepPreserve).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factKeep", factId: "f-unsupported", preserve: true });

    btnByText("f-suppressed", language.structuredMemory.facts.release).click();
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factRelease", factId: "f-suppressed" });

    click('[data-memory-fact-item="f-suppressed"] [data-memory-fact-delete]');
    await settle();
    expect(sentEdits().at(-1)?.edit).toEqual({ kind: "factDelete", factId: "f-suppressed" });
    expect(query('[data-memory-fact-item="f-suppressed"]')).toBeNull();

    // readOnly mode disables fact mutation buttons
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
                facts: [{ id: "f1", visibility: "common", fact: "Lonely fact", bytes: 42 }],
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
    await pressMemoryRebuild(
        { chaId: "c", chats: [], chatPage: 0, name: "C", type: "character" } as never,
        ref,
        "fresh",
    );
    expect(io.authFetch.mock.calls.some(([url]) => url === "/api/memory/structured/c/k/clear")).toBe(true);
});
