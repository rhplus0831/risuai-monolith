// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestHistoryJob, RequestHistoryJobPage } from "../../../../shared/requestHistory.ts";

// The request log popup's Jobs tab (`ServerJobHistory.svelte`) and its timeline (`JobTimeline.svelte`).
// The list: a row per job with its status, kind and length ("…" while it runs), the next page appended
// by "Load more", "This chat only" reloading with the open chat's ids, a failed load with Retry, the
// empty notice. An expanded row: the failure's stage and reason, a span per row with its start, its
// length and its meters ("-" without one), the span without a stage named for what it is (the whole job
// when it is the only one), bar segments as wide as each span's share, the total, the notice of dropped
// stage changes, the notice for a job without a timing, and "Show its requests" only for a job that
// has some, answering with its id.

const deps = vi.hoisted(() => ({
    listRequestHistoryJobs: vi.fn<typeof import("src/ts/network/requestHistory").listRequestHistoryJobs>(),
}));
vi.mock("src/ts/network/requestHistory", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/network/requestHistory")>()),
    listRequestHistoryJobs: deps.listRequestHistoryJobs,
}));
vi.mock("src/ts/storage/characterStore.svelte", () => ({
    findCharacter: (id: string) => (id === "c" ? { name: "Rin" } : undefined),
}));
vi.mock("src/ts/storage/chatStore.svelte", async () =>
    (await import("src/ts/storage/tests/chatStoreMock")).createChatStoreMock({
        currentChatRef: () => ({ chaId: "c", chatId: "k" }),
        chatEntry: () => ({ name: "First chat" }) as never,
    }),
);

import { language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import ServerJobHistory from "./ServerJobHistory.svelte";

const AT = Date.UTC(2026, 10, 26, 12);

function job(id: string, over: Partial<RequestHistoryJob> = {}): RequestHistoryJob {
    return {
        id,
        kind: "send",
        chaId: "c",
        chatId: "k",
        startedAt: AT,
        endedAt: AT + 4000,
        status: "done",
        errorStage: null,
        reason: null,
        timing: {
            spans: [
                { stage: null, at: 0, ms: 0 },
                { stage: "preparing", at: 0, ms: 1000, meters: { scripts: { ms: 800, calls: 12 } } },
                { stage: "memory", at: 1000, ms: 500, meters: { tokens: { ms: 90, calls: 1 } } },
                { stage: "generating", at: 1500, ms: 2500 },
            ],
            dropped: 0,
        },
        requests: 2,
        ...over,
    };
}

const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
};

let target: HTMLElement;
const mounted: object[] = [];
beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(language, languageEnglish);
    deps.listRequestHistoryJobs.mockReset();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    target.remove();
    vi.useRealTimers();
});

async function open(props: { onShowRequests?: (jobId: string) => void } = {}) {
    mounted.push(mount(ServerJobHistory, { target, props }));
    await settle();
}
const button = (text: string) =>
    [...target.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === text);
const rows = () => [...target.querySelectorAll("button.w-full")];
async function click(element: Element | undefined) {
    expect(element).toBeDefined();
    (element as HTMLElement).click();
    await settle();
}

describe("the jobs list", () => {
    it("shows each job's status, kind, length and chat, and appends the next page", async () => {
        deps.listRequestHistoryJobs.mockResolvedValueOnce({
            items: [
                job("b", { status: "running", endedAt: null, timing: null, kind: "preview" }),
                job("a", { status: "error", endedAt: AT + 850 }),
            ],
            next: "7",
        });
        await open();
        expect(deps.listRequestHistoryJobs).toHaveBeenLastCalledWith({ cursor: null, chaId: null, chatId: null });
        expect(rows().map((row) => row.textContent?.replace(/\s+/g, " ").trim())).toEqual([
            expect.stringMatching(/^Running .* Preview … Rin · First chat$/),
            expect.stringMatching(/^Error .* Send 850 ms Rin · First chat$/),
        ]);
        deps.listRequestHistoryJobs.mockResolvedValueOnce({ items: [job("0", { kind: "command" })], next: null });
        await click(button("Load more"));
        expect(deps.listRequestHistoryJobs).toHaveBeenLastCalledWith({ cursor: "7", chaId: null, chatId: null });
        expect(rows()).toHaveLength(3);
        expect(rows()[2].textContent).toContain("Command");
        expect(rows()[2].textContent).toContain("4.0 s");
        expect(button("Load more")).toBeUndefined();
    });

    it("keeps only this chat's jobs when an older Load more page arrives after the filter changed", async () => {
        let finishPage!: (page: RequestHistoryJobPage) => void;
        const pending = new Promise<RequestHistoryJobPage>((resolve) => (finishPage = resolve));
        deps.listRequestHistoryJobs
            .mockResolvedValueOnce({ items: [job("all", { chatId: "elsewhere" })], next: "7" })
            .mockReturnValueOnce(pending)
            .mockResolvedValueOnce({ items: [job("here", { kind: "command" })], next: null });
        await open();
        await click(button("Load more"));
        expect(deps.listRequestHistoryJobs).toHaveBeenLastCalledWith({ cursor: "7", chaId: null, chatId: null });
        const check = target.querySelector<HTMLInputElement>("input[type=checkbox]");
        check!.click();
        await settle();
        expect(deps.listRequestHistoryJobs).toHaveBeenLastCalledWith({ cursor: null, chaId: "c", chatId: "k" });
        expect(rows()[0].textContent).toContain("Command");
        finishPage({ items: [job("late", { kind: "preview", chatId: "elsewhere" })], next: "3" });
        await settle();
        expect(rows()).toHaveLength(1);
        expect(rows()[0].textContent).toContain("Command");
        expect(button("Load more")).toBeUndefined();
    });

    it("shows a failed load with Retry, and the empty notice", async () => {
        deps.listRequestHistoryJobs.mockRejectedValueOnce(new Error("The request history is unavailable"));
        await open();
        expect(target.textContent).toContain(
            language.requestHistoryJobs.loadFailed.replace("{{error}}", "The request history is unavailable"),
        );
        deps.listRequestHistoryJobs.mockResolvedValueOnce({ items: [], next: null });
        await click(button("Retry"));
        expect(target.textContent).toContain(language.requestHistoryJobs.empty);
        expect(target.textContent).not.toContain("Could not load");
    });
});

describe("an expanded job", () => {
    const cells = () =>
        [...target.querySelectorAll("tbody tr")].map((row) =>
            [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim()),
        );

    it("shows Embeddings duration and calls, with dashes for unmetered spans and legacy jobs", async () => {
        deps.listRequestHistoryJobs.mockResolvedValue({
            items: [
                job("embedded", {
                    timing: {
                        spans: [
                            {
                                stage: "memory",
                                at: 0,
                                ms: 1000,
                                meters: { embeddings: { ms: 850, calls: 2 }, tokens: { ms: 90, calls: 1 } },
                            },
                            { stage: "preparing", at: 1000, ms: 1000, meters: { embeddings: { ms: 500, calls: 1 } } },
                            { stage: "generating", at: 2000, ms: 2000 },
                        ],
                        dropped: 0,
                    },
                }),
                job("legacy"),
            ],
            next: null,
        });
        await open();
        await click(rows()[0]);
        await click(rows()[1]);
        const tables = [...target.querySelectorAll("table")];
        expect(tables).toHaveLength(2);
        const embeddingCells = tables.map((table) => {
            const headers = [...table.querySelectorAll("thead th")].map((cell) => cell.textContent?.trim());
            expect(headers).toContain("Embeddings");
            const column = headers.indexOf("Embeddings");
            return [...table.querySelectorAll("tbody tr")].map((row) =>
                row.querySelectorAll("td")[column]?.textContent?.trim(),
            );
        });
        expect(embeddingCells).toEqual([
            ["850 ms · 2 calls", "500 ms · 1 call", "-", ""],
            ["-", "-", "-", "-", ""],
        ]);
    });

    it("shows a span per row with its start, length and meters, the bar's shares, and the total", async () => {
        deps.listRequestHistoryJobs.mockResolvedValue({ items: [job("a")], next: null });
        await open();
        await click(rows()[0]);
        expect(cells()).toEqual([
            ["Before the first stage", "+0 ms", "0 ms", "-", "-", "-"],
            ["Preparing", "+0 ms", "1.0 s", "800 ms · 12 calls", "-", "-"],
            ["Memory", "+1.0 s", "500 ms", "-", "90 ms · 1 call", "-"],
            ["Generating", "+1.5 s", "2.5 s", "-", "-", "-"],
            ["Total", "", "4.0 s", "", "", ""],
        ]);
        const bar = target.querySelector("[data-testid=job-timeline-bar]")!;
        // The span of no length has no segment.
        expect([...bar.children].map((segment) => (segment as HTMLElement).style.width)).toEqual([
            "25%",
            "12.5%",
            "62.5%",
        ]);
        expect([...bar.children].map((segment) => segment.getAttribute("title"))).toEqual([
            "Preparing: 1.0 s",
            "Memory: 500 ms",
            "Generating: 2.5 s",
        ]);
        expect(target.textContent).not.toContain("were not kept");
        await click(rows()[0]);
        expect(target.querySelector("table")).toBeNull();
    });

    it("names a lone span the whole job, and tells of dropped stage changes and of a failure", async () => {
        deps.listRequestHistoryJobs.mockResolvedValue({
            items: [
                job("a", {
                    kind: "command",
                    status: "error",
                    errorStage: "script",
                    reason: "failed",
                    endedAt: AT + 300,
                    timing: { spans: [{ stage: null, at: 0, ms: 300 }], dropped: 4 },
                }),
            ],
            next: null,
        });
        await open();
        await click(rows()[0]);
        expect(cells()[0]).toEqual(["Whole job", "+0 ms", "300 ms", "-", "-", "-"]);
        expect(target.textContent).toContain("4 later stage changes were not kept.");
        expect(target.textContent).toMatch(/Failed at\s*script/);
        expect(target.textContent).toMatch(/Reason\s*failed/);
    });

    it("says so for a job without a timing", async () => {
        deps.listRequestHistoryJobs.mockResolvedValue({
            items: [job("a", { status: "interrupted", endedAt: null, timing: null })],
            next: null,
        });
        await open();
        expect(rows()[0].textContent).toContain("-");
        await click(rows()[0]);
        expect(target.textContent).toContain(language.requestHistoryJobs.noTiming);
        expect(target.querySelector("table")).toBeNull();
    });

    it("offers a job's requests only when it has some, answering with its id", async () => {
        const shown: string[] = [];
        deps.listRequestHistoryJobs.mockResolvedValue({
            items: [job("with", { requests: 3 }), job("without", { requests: 0 })],
            next: null,
        });
        await open({ onShowRequests: (id) => shown.push(id) });
        await click(rows()[0]);
        await click(rows()[1]);
        const offers = [...target.querySelectorAll("button")].filter((entry) =>
            entry.textContent?.includes("Show its requests"),
        );
        expect(offers.map((entry) => entry.textContent?.trim())).toEqual(["Show its requests (3)"]);
        await click(offers[0]);
        expect(shown).toEqual(["with"]);
    });
});
