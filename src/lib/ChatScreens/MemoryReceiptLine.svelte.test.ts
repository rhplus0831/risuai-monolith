// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CustomModel } from "../../../shared/database.ts";
import type { MemoryReceipt } from "../../../shared/structuredMemory.ts";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/serverCommands", async () =>
    (await import("src/ts/process/tests/serverCommandsMock")).createServerCommandsMock(),
);

vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);
import { authFetch } from "src/ts/storage/serverAuth";
import { get } from "svelte/store";
import { hypaV3ModalOpen } from "src/ts/stores.svelte";
import { takeMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
import { alertConfirm, alertToast } from "src/ts/alert";
import { language } from "src/lang";
import { runServerJob } from "src/ts/process/serverCommands";
import { resetMemoryTasks, noteMemoryTaskFrame } from "src/ts/process/memoryTasks.svelte";
import { findCharacter, type AnyClientCharacter } from "src/ts/storage/characterStore.svelte";
import { forgetCharacter, noteRemoteStreaming, patchMessage } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import MemoryReceiptLine from "./MemoryReceiptLine.svelte";

const ref = { chaId: "c", chatId: "k" };
let target: HTMLElement;
const mounted: ReturnType<typeof mount>[] = [];
const receipt = (extra: Partial<MemoryReceipt>): MemoryReceipt => ({
    state: "recorded",
    pages: [],
    refused: [],
    unverified: [],
    warnings: [],
    ...extra,
});
const patch = (memory: MemoryReceipt) => {
    patchMessage(ref, "a2", { generationInfo: { memory } });
    flushSync();
};
const button = (text: string) =>
    [...target.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.trim() === text)!;

beforeEach(() => {
    vi.useFakeTimers();
    resetMemoryTasks();
    vi.mocked(runServerJob).mockClear();
    forgetCharacter(ref.chaId, { discard: true });
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "group",
                name: "Group",
                chatPage: 0,
                chats: [
                    {
                        id: "k",
                        name: "Chat",
                        message: [
                            { chatId: "a1", role: "char", data: "Old reply" },
                            { chatId: "a2", role: "char", data: "Newest reply" },
                        ],
                    },
                ],
            },
        ],
    } as any);
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((component) => unmount(component)));
    document.body.replaceChildren();
    resetMemoryTasks();
    vi.useRealTimers();
});
function render(messageId = "a2", idx = 1) {
    const props = $state({
        chatRef: ref,
        messageId,
        idx,
        locked: false,
        owner: findCharacter("c")! as AnyClientCharacter,
    });
    mounted.push(mount(MemoryReceiptLine, { target, props }));
    flushSync();
    return props;
}

it("updates a held message's collapsible receipt without remounting and names the slot or trigger needing the tab", () => {
    const { receipt: receiptText, notAutomaticReasons, failureReasons } = language.structuredMemory;
    render();
    expect(target.textContent).toContain(receiptText.none);
    patch(
        receipt({
            eventId: "event",
            model: "writer-model",
            inputTokens: 12,
            outputTokens: 7,
            warnings: [{ kind: "unknown", detail: "Check this evidence" }],
        }),
    );
    expect(target.textContent).toContain("Recorded: 1 event");
    expect(target.textContent).not.toContain("writer-model");
    const toggle = target.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    flushSync();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(target.textContent).toContain("writer-model");
    expect(target.textContent).toContain("Check this evidence");
    expect(target.textContent).toContain("Tokens: 12 in (63%), 7 out (37%)");
    toggle.click();
    flushSync();
    expect(target.textContent).not.toContain("Check this evidence");
    for (const reason of ["pluginModel", "requestTrigger"] as const) {
        patch(receipt({ state: "notAutomatic", reason }));
        expect(target.textContent).toContain(receiptText.notAutomatic(notAutomaticReasons[reason]));
    }
    patch(receipt({ state: "failed", reason: "requestFailed" }));
    expect(target.textContent).toContain(receiptText.notRecorded(failureReasons.requestFailed));
});

it("updates an open receipt when its custom model is renamed or deleted and shows no share for zero tokens", () => {
    const model: CustomModel = {
        id: "xcustom:::memory",
        name: "Original model",
        internalId: "memory",
        url: "",
        format: 0,
        tokenizer: 1,
        params: "",
        flags: [],
    };
    settings.customModels = [model];
    render();
    patch(receipt({ model: model.id, inputTokens: 0, outputTokens: 0 }));
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(target.textContent).toContain("Original model");
    expect(target.textContent).toContain("Tokens: 0 in, 0 out");
    expect(target.textContent).not.toContain("%");

    settings.customModels = [{ ...model, name: "Renamed model" }];
    flushSync();
    expect(target.textContent).toContain("Renamed model");
    settings.customModels = [];
    flushSync();
    expect(target.textContent).toContain(language.structuredMemory.log.deletedCustomModel);
    expect(target.textContent).not.toContain(model.id);
    expect(target.querySelector(`[title="${model.id}"]`)).not.toBeNull();
});

it("shows saved refused-page titles until current titles arrive and keeps refused drafts as text", async () => {
    const id = "aaaaaaaa-0000-4000-8000-000000000000";
    const missing = "bbbbbbbb-0000-4000-8000-000000000000";
    let resolveContents!: (response: Response) => void;
    const read = new Promise<Response>((resolve) => {
        resolveContents = resolve;
    });
    const fetch = vi.mocked(authFetch).mockClear().mockReturnValueOnce(read);
    render();
    patch(
        receipt({
            pages: [{ pageId: id, created: false, title: "Saved title", sections: [] }],
            refused: [
                { candidate: { targetId: id, reason: "", confidence: 0.5 }, refusal: "missingTarget" },
                { candidate: { targetId: missing, reason: "", confidence: 0.5 }, refusal: "missingTarget" },
                {
                    candidate: {
                        create: { title: "<Draft>", type: "location", aliases: [] },
                        reason: "",
                        confidence: 0.5,
                    },
                    refusal: "lowConfidence",
                },
            ],
        }),
    );
    expect(fetch).not.toHaveBeenCalled();
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(target.textContent).toContain("Saved title");
    expect(target.textContent).toContain("<Draft>");
    expect(target.querySelector("draft")).toBeNull();
    expect(target.querySelector(`[title="${missing}"]`)?.textContent).toContain(
        language.structuredMemory.log.deletedPage,
    );
    expect(target.textContent).not.toContain(id);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/memory/structured/c/k", expect.anything());
    resolveContents(
        Response.json({
            revision: "r",
            pages: [{ id, title: "Current title" }],
            threads: [],
            runs: [],
            events: [],
        }),
    );
    for (let i = 0; i < 30; i++) await tick();
    expect(target.textContent).toContain("Current title");
    expect(target.textContent).not.toContain("Saved title");
});

it("shows only the stored receipt on the last reply of a detached older window", async () => {
    const fixture = chatWindowFixture(ref);
    await fixture.page(0, 1);
    render("a1", 0);
    expect(target.querySelector("[data-memory-receipt]")).toBeNull();

    patchMessage(ref, "a1", { generationInfo: { memory: receipt({ eventId: "event" }) } });
    flushSync();
    expect(target.querySelector('[data-memory-receipt="recorded"]')).not.toBeNull();
});

it("records the newest message or resumes the chat through a job, and disables recording while the task or generation owns it", async () => {
    vi.mocked(authFetch).mockImplementation(async () =>
        Response.json({ calls: 1, messages: 2, estimatedTokens: 1700 }),
    );
    const settled = async () => {
        for (let i = 0; i < 30; i++) await tick();
    };
    render("a1", 0);
    expect(target.textContent).toBe("");
    const props = render();
    button("Record now").click();
    await settled();
    expect(runServerJob).toHaveBeenLastCalledWith(findCharacter("c"), ref, {
        kind: "command",
        command: { type: "memoryRecord", messageId: "a2" },
        label: "memoryRecord",
    });
    props.locked = true;
    flushSync();
    expect(button("Record now").disabled).toBe(true);
    props.locked = false;
    noteMemoryTaskFrame({
        type: "memoryTask",
        epoch: "e",
        characterId: "c",
        chatId: "k",
        status: { kind: "structuredMemory", taskId: "task", state: "running", done: 0, total: 1 },
    });
    flushSync();
    expect(target.textContent).toContain(language.structuredMemory.receipt.working);
    expect(target.querySelectorAll("[data-memory-receipt]")).toHaveLength(1);
    expect(button("Record now").disabled).toBe(true);
    resetMemoryTasks();
    patch(receipt({ state: "skipped", reason: "writerPaused" }));
    expect(target.textContent).toContain(language.structuredMemory.receipt.paused);
    button("Resume").click();
    await settled();
    expect(runServerJob).toHaveBeenLastCalledWith(findCharacter("c"), ref, {
        kind: "command",
        command: { type: "memoryRecord" },
        label: "memoryRecord",
    });
});

it("records one-call work immediately and asks before multiple calls or an unreadable cost preview", async () => {
    vi.mocked(runServerJob).mockResolvedValue({ outcome: "started", terminal: null });
    const confirm = vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    const fetch = vi.mocked(authFetch);
    let calls: number | null = 1;
    fetch.mockImplementation(async (url) => {
        expect(url).toContain("/api/memory/structured/c/k/cost?mode=record&turns=1&through=a2");
        return calls === null
            ? Response.json({ error: "Unavailable" }, { status: 503 })
            : Response.json({ calls, messages: calls * 2, estimatedTokens: 3000 });
    });
    render();
    const press = async () => {
        button("Record now").click();
        for (let i = 0; i < 30; i++) await tick();
    };
    await press();
    expect(runServerJob).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    calls = 2;
    await press();
    expect(confirm).toHaveBeenLastCalledWith(language.structuredMemory.receipt.recordCost(2, 3000));
    expect(runServerJob).toHaveBeenCalledTimes(1);
    calls = null;
    await press();
    expect(confirm).toHaveBeenLastCalledWith(language.structuredMemory.receipt.recordCostUnknown);
    expect(runServerJob).toHaveBeenCalledTimes(1);
    confirm.mockResolvedValue(true);
    await press();
    expect(runServerJob).toHaveBeenCalledTimes(2);
    expect(runServerJob).toHaveBeenLastCalledWith(findCharacter("c"), ref, {
        kind: "command",
        command: { type: "memoryRecord", messageId: "a2" },
        label: "memoryRecord",
    });
});

it("labels highlighted creates without a revert and links sections to history with reverts only for highlighted sections", async () => {
    const fetch = vi
        .mocked(authFetch)
        .mockReset()
        .mockImplementation(async (url, init) => {
            if (url.endsWith("/records/pages/p")) return Response.json({ revision: "fresh", data: { id: "p" } });
            if (url.endsWith("/revert")) {
                expect(JSON.parse(String(init?.body))).toEqual({
                    revision: "fresh",
                    pageId: "p",
                    historyId: "highlighted",
                });
                return Response.json({ revision: "after", data: { id: "p" }, reverted: true, laterEvents: 2 });
            }
            throw new Error(`Unexpected request: ${url}`);
        });
    vi.mocked(alertToast).mockClear();
    render();
    patch(
        receipt({
            pages: [
                {
                    pageId: "p",
                    title: "Harbor",
                    created: false,
                    sections: [
                        { heading: "Gate", historyId: "highlighted", highlighted: "contradiction" },
                        { heading: "Hearth", historyId: "ordinary" },
                    ],
                },
                { pageId: "legacy", created: false, sections: [{ heading: "Old facts", historyId: "old" }] },
                { pageId: "created", title: "Lighthouse", created: true, highlighted: "create", sections: [] },
            ],
        }),
    );
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    const rows = [...target.querySelectorAll<HTMLElement>("[data-memory-receipt-change]")];
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.querySelector("button")!.textContent?.trim())).toEqual([
        "Harbor: Gate",
        "Harbor: Hearth",
        "Old facts",
        "Lighthouse",
    ]);
    expect(rows[3].querySelector('[data-memory-receipt-kind="create"]')?.textContent?.trim()).toBe("Created");
    expect(rows.map((row) => !!row.querySelector("[data-memory-receipt-revert]"))).toEqual([true, false, false, false]);
    for (const [index, expected] of [
        { tab: "pages", id: "p", historyId: "highlighted" },
        { tab: "pages", id: "p", historyId: "ordinary" },
        { tab: "pages", id: "legacy", historyId: "old" },
        { tab: "pages", id: "created" },
    ].entries()) {
        hypaV3ModalOpen.set(false);
        rows[index].querySelector<HTMLButtonElement>("button")!.click();
        flushSync();
        expect(get(hypaV3ModalOpen)).toBe(true);
        expect(takeMemoryPanelTarget(ref)).toEqual(expected);
    }
    rows[0].querySelector<HTMLButtonElement>("[data-memory-receipt-revert]")!.click();
    for (let i = 0; i < 30; i++) await tick();
    flushSync();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/revert"))).toHaveLength(1);
    expect(alertToast).toHaveBeenLastCalledWith(language.structuredMemory.revert.done(2));
    expect(rows[0].querySelector("[data-memory-receipt-revert]")).toBeNull();
    expect(rows[0].querySelector("[data-memory-receipt-reverted]")).not.toBeNull();
    hypaV3ModalOpen.set(false);
});

it("labels relationship receipts with target names and localizes relationship patch warning kinds", () => {
    render();
    patch(
        receipt({
            pages: [
                {
                    pageId: "alice",
                    title: "Alice",
                    created: false,
                    sections: [
                        {
                            heading: "relationships",
                            relationshipId: "rel-bob",
                            relationshipTarget: "Bob",
                            historyId: "h-rel",
                            highlighted: "change",
                        },
                    ],
                },
            ],
            warnings: [
                { kind: "relationshipTooLong", detail: "Alice → Bob" },
                { kind: "invalidRelationshipTarget" },
                { kind: "tooManyRelationships" },
                { kind: "duplicateRelationship" },
            ],
        }),
    );
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(querySelectorText("[data-memory-receipt-change] button")).toBe(
        `Alice: ${language.structuredMemory.pages.headings.relationships} (Bob)`,
    );
    for (const kind of [
        "relationshipTooLong",
        "invalidRelationshipTarget",
        "tooManyRelationships",
        "duplicateRelationship",
    ] as const) {
        expect(target.textContent).toContain(language.structuredMemory.warningKinds[kind]);
    }

    function querySelectorText(selector: string) {
        return target.querySelector<HTMLElement>(selector)?.textContent?.trim();
    }
});

it("disables Revert on an older receipt only while a newer reply in its own chat generates", async () => {
    const fetch = vi.mocked(authFetch).mockReset();
    fetch.mockResolvedValue(Response.json({ error: "Memory is fenced" }, { status: 409 }));
    render("a1", 0);
    patchMessage(ref, "a1", {
        generationInfo: {
            memory: receipt({
                pages: [
                    {
                        pageId: "p",
                        title: "Harbor",
                        created: false,
                        sections: [{ heading: "Gate", historyId: "old", highlighted: "contradiction" }],
                    },
                ],
            }),
        },
    });
    flushSync();
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    const revert = target.querySelector<HTMLButtonElement>("[data-memory-receipt-revert]")!;
    const setLock = (chatId: string, held: boolean) => {
        noteRemoteStreaming([
            {
                characterId: ref.chaId,
                id: chatId,
                streaming: held ? [{ messageId: "a2", generationId: `reply-${chatId}`, seq: 0 }] : [],
            },
        ]);
        flushSync();
    };
    try {
        setLock("other", true);
        expect(revert.disabled).toBe(false);
        setLock(ref.chatId, true);
        expect.soft(revert.disabled).toBe(true);
        revert.click();
        for (let i = 0; i < 30; i++) await tick();
        expect.soft(fetch).not.toHaveBeenCalled();
    } finally {
        setLock(ref.chatId, false);
        setLock("other", false);
    }
    expect(revert.disabled).toBe(false);
    fetch
        .mockClear()
        .mockImplementation(async (url) =>
            url.endsWith("/revert")
                ? Response.json({ revision: "after", data: { id: "p" }, reverted: true, laterEvents: 0 })
                : Response.json({ revision: "fresh", data: { id: "p" } }),
        );
    revert.click();
    for (let i = 0; i < 30; i++) await tick();
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/revert"))).toHaveLength(1);
    expect(target.querySelector("[data-memory-receipt-reverted]")).not.toBeNull();
});

it("shows the stored custom prompt label and failure as text on the receipt", () => {
    render();
    const error = "Missing {{slot::scene}} <img src=x onerror=alert(1)>";
    patch(receipt({ state: "failed", reason: "customPromptInvalid", customPrompt: true, error }));
    expect(target.textContent).toContain("Custom prompt");
    target.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(target.textContent).toContain(error);
    expect(target.querySelector("img")).toBeNull();
    patch(receipt({ state: "recorded" }));
    expect(target.textContent).not.toContain("Custom prompt");
    expect(target.textContent).not.toContain(error);
});

it("shows deferred page updates on the collapsed receipt and leaves other receipts unchanged", () => {
    render();
    const text = language.structuredMemory.receipt;
    const recorded = text.recorded({ events: 1, pages: 0, refused: 0, unverified: 0 });
    for (const patchDeferred of [undefined, true, undefined] as const) {
        patch(
            receipt({
                eventId: "event",
                model: "writer-model",
                ...(patchDeferred === undefined ? {} : { patchDeferred }),
            }),
        );
        const line = target.querySelector("[data-memory-receipt]")!;
        expect(line.querySelector("button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
        expect(line.textContent).not.toContain("writer-model");
        const deferred = line.querySelector("[data-memory-receipt-deferred]");
        if (patchDeferred) {
            expect(deferred?.textContent).toBe(text.patchDeferred);
            expect(line.textContent?.replace(/\s+/g, " ").trim()).toBe(`${recorded} ${text.patchDeferred}`);
        } else {
            expect(deferred).toBeNull();
            expect(line.textContent?.trim()).toBe(recorded);
        }
    }
});

it("reports finished, queued, or requested recording from the command result on a receipt press", async () => {
    vi.mocked(authFetch).mockImplementation(async () =>
        Response.json({ calls: 1, messages: 2, estimatedTokens: 1700 }),
    );
    render();
    for (const [result, text] of [
        [{ memoryRecord: "completed" }, "Recording finished"],
        [{ memoryRecord: "queued" }, "Recording queued"],
        [undefined, "Recording requested"],
        [{ memoryRecord: "future-result" }, "Recording requested"],
    ] as const) {
        vi.mocked(runServerJob).mockResolvedValue({
            outcome: "started",
            terminal: { type: "done", epoch: "e", revision: null, ...(result === undefined ? {} : { result }) },
        });
        vi.mocked(alertToast).mockClear();
        button("Record now").click();
        for (let i = 0; i < 30; i++) await tick();
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(text);
    }
});
