// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN,
    type RequestHistoryJob,
    type RequestHistoryRecord,
    type RequestHistoryShareBody,
    type RequestHistoryShareList,
    type RequestHistoryShareResult,
    type RequestHistorySummary,
} from "../../../../shared/requestHistory.ts";

// Sharing to the diagnostics folder: the viewer's share controls. An expanded row's "Share for support"
// sends the row's job id when it has one (so a withdrawal after the row was pruned still names the job) and
// its request id only for a standalone row; the answer's ids mark every listed row ("Shared" badge, "Update
// shared copy" and "Withdraw share"); one operation per target at a time; a failure is a localized notice,
// the server's "older copy could not be removed" answer (told by its `code`) its own; the "Shared copies" box lists the folder's
// shares with a Withdraw each, keeps the last list when a read fails, and shows the error with Retry.
// The job filter's timeline: the filtered job's spans above the rows when the server timed that job,
// nothing for a job it did not time or a failed read, and gone once the filter is cleared.

const deps = vi.hoisted(() => ({
    listRequestHistory: vi.fn<typeof import("src/ts/network/requestHistory").listRequestHistory>(),
    readRequestHistory: vi.fn<typeof import("src/ts/network/requestHistory").readRequestHistory>(),
    bodyBytes: vi.fn<(record: RequestHistoryRecord) => number>(),
    shareRequestHistory: vi.fn<(body: RequestHistoryShareBody) => Promise<RequestHistoryShareResult>>(),
    listRequestHistoryShares: vi.fn<() => Promise<RequestHistoryShareList>>(),
    readRequestHistoryJob: vi.fn<(id: string) => Promise<RequestHistoryJob | null>>(),
    deleteRequestHistory: vi.fn<() => Promise<void>>(),
    alertConfirm: vi.fn<() => Promise<boolean>>(),
    alertError: vi.fn<(text: string) => void>(),
}));
vi.mock("src/ts/network/requestHistory", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/network/requestHistory")>()),
    listRequestHistory: deps.listRequestHistory,
    readRequestHistory: async (...args: Parameters<typeof deps.readRequestHistory>) => {
        const detail = await deps.readRequestHistory(...args);
        if (detail) args[1]?.onBodyBytes?.(deps.bodyBytes(detail));
        return detail;
    },
    readRequestHistoryJob: deps.readRequestHistoryJob,
    deleteRequestHistory: deps.deleteRequestHistory,
    shareRequestHistory: deps.shareRequestHistory,
    listRequestHistoryShares: deps.listRequestHistoryShares,
}));
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: () => deps.alertConfirm(),
        alertError: (text: string) => deps.alertError(text),
        alertRequestLogs: () => {},
    }),
);
vi.mock("src/ts/storage/characterStore.svelte", () => ({ findCharacter: () => undefined }));
vi.mock("src/ts/storage/chatStore.svelte", async () =>
    (await import("src/ts/storage/tests/chatStoreMock")).createChatStoreMock(),
);

import { language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import { RequestHistoryError } from "src/ts/network/requestHistory";
import ServerRequestHistory from "./ServerRequestHistory.svelte";

const JOB = "0f6c2b1e-9a7d-4c3e-8b21-5d4e6f7a8b9c";
const REQ = (n: number) => `1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c${n.toString(16).padStart(2, "0")}`;
const AT = Date.UTC(2026, 9, 15, 12);

function summary(id: string, jobId: string | null, over: Partial<RequestHistorySummary> = {}): RequestHistorySummary {
    return {
        id,
        jobId,
        source: "send",
        mode: "main",
        chaId: null,
        chatId: null,
        messageId: null,
        modelId: "gpt-5",
        profileId: null,
        profileName: null,
        provider: "OpenAI",
        interceptions: null,
        startedAt: AT,
        firstByteAt: null,
        completedAt: AT + 1000,
        status: "success",
        httpStatus: 200,
        providerCode: null,
        hasError: false,
        requestBytes: 10,
        responseBytes: 10,
        content: true,
        exchangeCount: 0,
        storedExchanges: 0,
        truncated: false,
        sharedAt: null,
        bytes: 100,
        ...over,
    };
}
const record = (item: RequestHistorySummary): RequestHistoryRecord => ({
    ...item,
    error: null,
    prompt: null,
    exchanges: [],
    truncation: {},
});
const CHAT = { chaId: "c", chatId: "k" };
/** Two rows of one job and a standalone one, newest first as the server lists them. */
const ROWS = [
    summary(REQ(3), null, { ...CHAT, modelId: "standalone-model" }),
    summary(REQ(2), JOB, { ...CHAT, modelId: "second-model" }),
    summary(REQ(1), JOB, { ...CHAT, modelId: "first-model" }),
];

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}
const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
};

let target: HTMLElement;
const mounted: object[] = [];
beforeEach(() => {
    vi.useFakeTimers();
    for (const dep of Object.values(deps)) {
        dep.mockReset();
    }
    deps.bodyBytes.mockImplementation((detail) => detail.bytes);
    deps.listRequestHistory.mockResolvedValue({ items: ROWS, next: null });
    deps.readRequestHistory.mockImplementation(async (id) => {
        const item = ROWS.find((row) => row.id === id);
        return item ? record(item) : null;
    });
    deps.listRequestHistoryShares.mockResolvedValue({ items: [] });
    deps.readRequestHistoryJob.mockResolvedValue(null);
    deps.deleteRequestHistory.mockResolvedValue(undefined);
    deps.alertConfirm.mockResolvedValue(false);
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    target.remove();
    vi.useRealTimers();
});

async function open(jobId: string | null = null) {
    mounted.push(mount(ServerRequestHistory, { target, props: { jobId } }));
    await settle();
    const buttons = () => [...target.querySelectorAll("button")];
    const button = (label: string, within: Element = target) =>
        [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
    /** The fixture's distinct model labels stay visible when filtering changes row positions. */
    const rowBox = (id: string) => {
        const model = ROWS.find((row) => row.id === id)!.modelId!;
        const row = buttons().find((button) => button.textContent?.includes(model));
        if (!row) throw new Error(`Missing request for ${model}`);
        return row.parentElement!;
    };
    const expand = async (id: string) => {
        (rowBox(id).querySelector("button") as HTMLButtonElement).click();
        await settle();
    };
    const badges = () => buttons().filter((b) => b.textContent?.includes(language.requestHistoryShared)).length;
    return { button, rowBox, expand, badges, text: () => target.textContent ?? "" };
}

describe("ServerRequestHistory: interception counts", () => {
    it("shows Inserted prompts with the prompt count in expanded details, using singular for one", async () => {
        deps.readRequestHistory.mockImplementation(async (id) =>
            record(summary(id, null, { interceptions: id === REQ(1) ? 2 : 1 })),
        );
        const view = await open();
        expect(view.text()).not.toContain("Inserted prompts");
        for (const [id, text] of [
            [REQ(1), "2 prompts"],
            [REQ(2), "1 prompt"],
        ] as const) {
            await view.expand(id);
            const labels = [...view.rowBox(id).querySelectorAll("span")].filter(
                (span) => span.textContent?.trim() === "Inserted prompts",
            );
            expect(labels).toHaveLength(1);
            expect(labels[0].nextElementSibling?.textContent?.trim()).toBe(text);
        }
    });

    it("omits the Inserted prompts row from expanded details when the count is null or zero", async () => {
        deps.readRequestHistory.mockImplementation(async (id) =>
            record(summary(id, null, { interceptions: id === REQ(1) ? null : 0 })),
        );
        const view = await open();
        for (const id of [REQ(1), REQ(2)]) {
            await view.expand(id);
            const box = view.rowBox(id);
            // Confirm that the details loaded before asserting the row's absence.
            expect(box.textContent).toContain(id);
            expect(box.textContent).not.toContain("Inserted prompts");
            expect(box.textContent).not.toContain("0 prompts");
        }
    });
});

describe("ServerRequestHistory: sharing for support", () => {
    it("shares a row's job by job id, marks every row the answer names, and offers Update and Withdraw (by job id) on them; a standalone row goes by request id", async () => {
        const view = await open();
        expect(deps.listRequestHistoryShares).toHaveBeenCalledTimes(1);
        expect(view.badges()).toBe(0);
        await view.expand(REQ(1));
        const box = view.rowBox(REQ(1));
        expect(view.button(language.requestHistoryShare, box)).not.toBeNull();
        expect(view.button(language.requestHistoryShareWithdraw, box)).toBeNull();
        expect(box.textContent).toContain(language.requestHistoryShareHelp);
        const pending = deferred<RequestHistoryShareResult>();
        deps.shareRequestHistory.mockReturnValueOnce(pending.promise);
        view.button(language.requestHistoryShare, box)!.click();
        flushSync();
        expect(deps.shareRequestHistory).toHaveBeenCalledWith({ jobId: JOB, shared: true });
        expect(view.button(language.requestHistoryShare, box)!.disabled).toBe(true);
        // The same target from another row of the job is held too.
        await view.expand(REQ(2));
        expect(view.button(language.requestHistoryShare, view.rowBox(REQ(2)))!.disabled).toBe(true);
        view.button(language.requestHistoryShare, view.rowBox(REQ(2)))!.click();
        expect(deps.shareRequestHistory).toHaveBeenCalledTimes(1);
        pending.resolve({ jobId: JOB, requestId: null, shared: true, sharedAt: AT + 5000, ids: [REQ(1), REQ(2)] });
        await settle();
        expect(view.badges()).toBe(2);
        for (const id of [REQ(1), REQ(2)]) {
            const row = view.rowBox(id);
            expect(row.textContent).toContain(
                language.requestHistorySharedAt.replace("{{time}}", new Date(AT + 5000).toLocaleString()),
            );
            expect(view.button(language.requestHistoryShareUpdate, row)!.disabled).toBe(false);
            expect(view.button(language.requestHistoryShareWithdraw, row)!.disabled).toBe(false);
            expect(view.button(language.requestHistoryShare, row)).toBeNull();
        }
        expect(deps.listRequestHistoryShares).toHaveBeenCalledTimes(2);
        deps.shareRequestHistory.mockResolvedValueOnce({
            jobId: JOB,
            requestId: null,
            shared: true,
            sharedAt: AT + 6000,
            ids: [REQ(1), REQ(2)],
        });
        view.button(language.requestHistoryShareUpdate, view.rowBox(REQ(2)))!.click();
        await settle();
        expect(deps.shareRequestHistory).toHaveBeenLastCalledWith({ jobId: JOB, shared: true });
        deps.shareRequestHistory.mockResolvedValueOnce({
            jobId: JOB,
            requestId: null,
            shared: false,
            sharedAt: null,
            ids: [REQ(1), REQ(2)],
        });
        view.button(language.requestHistoryShareWithdraw, view.rowBox(REQ(1)))!.click();
        await settle();
        expect(deps.shareRequestHistory).toHaveBeenLastCalledWith({ jobId: JOB, shared: false });
        expect(view.badges()).toBe(0);
        expect(view.button(language.requestHistoryShare, view.rowBox(REQ(1)))).not.toBeNull();

        await view.expand(REQ(3));
        deps.shareRequestHistory.mockResolvedValueOnce({
            jobId: null,
            requestId: REQ(3),
            shared: true,
            sharedAt: AT,
            ids: [REQ(3)],
        });
        view.button(language.requestHistoryShare, view.rowBox(REQ(3)))!.click();
        await settle();
        expect(deps.shareRequestHistory).toHaveBeenLastCalledWith({ requestId: REQ(3), shared: true });
        expect(view.badges()).toBe(1);
        expect(deps.alertError).not.toHaveBeenCalled();
    });

    it("shows a failed share as a localized notice (the server's older-copy answer as its own), leaving the marks as they were", async () => {
        const view = await open();
        await view.expand(REQ(1));
        deps.shareRequestHistory.mockRejectedValueOnce(new Error("The shared copy could not be written"));
        view.button(language.requestHistoryShare, view.rowBox(REQ(1)))!.click();
        await settle();
        expect(deps.alertError).toHaveBeenLastCalledWith(
            language.requestHistoryShareFailed.replace("{{error}}", "The shared copy could not be written"),
        );
        expect(view.badges()).toBe(0);
        expect(view.button(language.requestHistoryShare, view.rowBox(REQ(1)))!.disabled).toBe(false);
        // The older-copy answer is told by its code, not by its English text.
        deps.shareRequestHistory.mockRejectedValueOnce(new Error(languageEnglish.requestHistoryShareOlderCopiesRemain));
        view.button(language.requestHistoryShare, view.rowBox(REQ(1)))!.click();
        await settle();
        expect(deps.alertError).toHaveBeenLastCalledWith(
            language.requestHistoryShareFailed.replace(
                "{{error}}",
                languageEnglish.requestHistoryShareOlderCopiesRemain,
            ),
        );
        deps.shareRequestHistory.mockRejectedValueOnce(
            new RequestHistoryError("Older copy remains", 500, REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN),
        );
        view.button(language.requestHistoryShare, view.rowBox(REQ(1)))!.click();
        await settle();
        expect(deps.alertError).toHaveBeenLastCalledWith(language.requestHistoryShareOlderCopiesRemain);
    });

    it("lists the folder's shared copies with a Withdraw each (by job id or request id), keeps the last list when a read fails, and shows the error with Retry", async () => {
        const entries = [
            { jobId: JOB, requestId: null, sharedAt: AT + 100 },
            { jobId: null, requestId: REQ(9), sharedAt: AT },
        ];
        deps.listRequestHistoryShares.mockResolvedValue({ items: entries });
        const view = await open();
        expect(view.text()).toContain(language.requestHistoryShares);
        const box = target.querySelector(":scope > div.border.rounded-lg.mb-3")!;
        const compact = () => box.textContent!.replace(/\s+/g, " ");
        expect(compact()).toContain(`${language.requestHistorySameJob}: ${JOB.slice(0, 8)}`);
        expect(compact()).toContain(`${language.requestHistoryLabels.request}: ${REQ(9).slice(0, 8)}`);
        const withdraws = [...box.querySelectorAll("button")].filter(
            (b) => b.textContent?.trim() === language.requestHistoryShareWithdraw,
        );
        expect(withdraws).toHaveLength(2);
        deps.shareRequestHistory.mockResolvedValueOnce({
            jobId: null,
            requestId: REQ(9),
            shared: false,
            sharedAt: null,
            ids: [],
        });
        // The next list read fails: the entries stay, the error shows with Retry.
        deps.listRequestHistoryShares.mockRejectedValueOnce(new Error("offline"));
        withdraws[1].click();
        await settle();
        expect(deps.shareRequestHistory).toHaveBeenLastCalledWith({ requestId: REQ(9), shared: false });
        expect(box.textContent).toContain(language.requestHistorySharesLoadFailed.replace("{{error}}", "offline"));
        expect(compact()).toContain(`${language.requestHistoryLabels.request}: ${REQ(9).slice(0, 8)}`);
        deps.listRequestHistoryShares.mockResolvedValueOnce({ items: [entries[0]] });
        view.button(language.requestHistoryRetry, box)!.click();
        await settle();
        expect(box.textContent).not.toContain(language.requestHistorySharesLoadFailed.replace("{{error}}", "offline"));
        expect(box.textContent).not.toContain(REQ(9).slice(0, 8));
        deps.shareRequestHistory.mockResolvedValueOnce({
            jobId: JOB,
            requestId: null,
            shared: false,
            sharedAt: null,
            ids: [REQ(1), REQ(2)],
        });
        deps.listRequestHistoryShares.mockResolvedValueOnce({ items: [] });
        view.button(language.requestHistoryShareWithdraw, box)!.click();
        await settle();
        expect(deps.shareRequestHistory).toHaveBeenLastCalledWith({ jobId: JOB, shared: false });
        // No shares and no error: the box is gone.
        expect(view.text()).not.toContain(language.requestHistoryShares);
    });
});

describe("ServerRequestHistory: the filtered job's timeline", () => {
    const timed: RequestHistoryJob = {
        id: JOB,
        kind: "send",
        chaId: null,
        chatId: null,
        startedAt: AT,
        endedAt: AT + 3000,
        status: "done",
        errorStage: null,
        reason: null,
        timing: {
            spans: [
                { stage: "preparing", at: 0, ms: 1000 },
                { stage: "generating", at: 1000, ms: 2000 },
            ],
            dropped: 0,
        },
        requests: 2,
    };
    const stages = () =>
        [...target.querySelectorAll("tbody tr td:first-child")].map((cell) => cell.textContent?.trim());

    it("shows the job's spans above its rows, and drops them with the filter", async () => {
        deps.readRequestHistoryJob.mockResolvedValue(timed);
        const view = await open(JOB);
        expect(deps.readRequestHistoryJob).toHaveBeenCalledWith(JOB);
        expect(stages()).toEqual(["Preparing", "Generating", "Total"]);
        (target.querySelector(`button[title="${language.requestHistoryLabels.clearFilter}"]`) as HTMLElement).click();
        await settle();
        expect(target.querySelector("table")).toBeNull();
        expect(view.text()).not.toContain("Preparing");
    });

    it("keeps the newer timed snapshot when an earlier lookup of the reselected job resolves", async () => {
        const pending = deferred<RequestHistoryJob>();
        deps.readRequestHistoryJob.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(timed);
        const view = await open(JOB);
        target
            .querySelector<HTMLButtonElement>(`button[title="${language.requestHistoryLabels.clearFilter}"]`)!
            .click();
        await settle();
        await view.expand(REQ(1));
        view.button(language.requestHistoryShowJob)!.click();
        await settle();
        expect(stages()).toEqual(["Preparing", "Generating", "Total"]);

        pending.resolve({ ...timed, timing: null });
        await settle();

        expect(deps.readRequestHistoryJob.mock.calls).toEqual([[JOB], [JOB]]);
        expect(stages()).toEqual(["Preparing", "Generating", "Total"]);
    });

    it("shows none without a filter, for a job the server did not time, or when the read failed", async () => {
        await open();
        expect(deps.readRequestHistoryJob).not.toHaveBeenCalled();
        expect(target.querySelector("table")).toBeNull();
        await open(JOB);
        expect(target.querySelector("table")).toBeNull();
        deps.readRequestHistoryJob.mockRejectedValue(new Error("offline"));
        await open(JOB);
        expect(target.querySelector("table")).toBeNull();
    });
});

describe("ServerRequestHistory: abandoned reads and filter reuse", () => {
    it("aborts collapsed reads and ignores their late answers and abort rejections when the row is reopened", async () => {
        const view = await open();
        for (const finish of ["answer", "abort"] as const) {
            const abandoned = deferred<RequestHistoryRecord | null>();
            const current = deferred<RequestHistoryRecord | null>();
            deps.readRequestHistory
                .mockClear()
                .mockReturnValueOnce(abandoned.promise)
                .mockReturnValueOnce(current.promise);
            await view.expand(REQ(1));
            const signal = deps.readRequestHistory.mock.calls[0][1]?.signal;
            expect(signal).toBeInstanceOf(AbortSignal);
            expect(signal?.aborted).toBe(false);
            await view.expand(REQ(1));
            expect(signal?.aborted).toBe(true);
            await view.expand(REQ(1));
            expect(deps.readRequestHistory).toHaveBeenCalledTimes(2);
            if (finish === "answer") abandoned.resolve({ ...record(ROWS[2]), prompt: "Abandoned prompt" });
            else abandoned.reject(new DOMException("Abandoned read", "AbortError"));
            await settle();
            expect(view.text()).not.toContain("Abandoned prompt");
            expect(view.text()).not.toContain("Abandoned read");
            expect(view.text()).not.toContain(REQ(1));
            // Collapse the newer read before resolving it too: neither abandoned answer may populate the cache.
            await view.expand(REQ(1));
            current.resolve({ ...record(ROWS[2]), prompt: "Second abandoned prompt" });
            await settle();
            deps.readRequestHistory.mockResolvedValueOnce(null);
            await view.expand(REQ(1));
            expect(deps.readRequestHistory).toHaveBeenCalledTimes(3);
            expect(view.text()).not.toContain("Abandoned prompt");
            expect(view.text()).not.toContain("Second abandoned prompt");
            await view.expand(REQ(1));
        }
    });

    it("aborts every outstanding detail read on unmount", async () => {
        const first = deferred<RequestHistoryRecord | null>();
        const second = deferred<RequestHistoryRecord | null>();
        deps.readRequestHistory.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const view = await open();
        await view.expand(REQ(1));
        await view.expand(REQ(2));
        const signals = deps.readRequestHistory.mock.calls.map(([, options]) => options?.signal);
        expect(signals).toHaveLength(2);
        for (const signal of signals) expect(signal?.aborted).toBe(false);
        await unmount(mounted.pop()!);
        for (const signal of signals) expect(signal?.aborted).toBe(true);
        first.resolve({ ...record(ROWS[2]), prompt: "Unmounted prompt" });
        second.reject(new DOMException("Unmounted read", "AbortError"));
        await settle();
        expect(target.textContent).toBe("");
        await open();
        await view.expand(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(3);
        expect(view.text()).not.toContain("Unmounted prompt");
    });

    it("collapses rows on chat and job filters while reusing completed details and the global shares list until Delete all", async () => {
        const { currentChatRef } = await import("src/ts/storage/chatStore.svelte");
        vi.mocked(currentChatRef).mockReturnValueOnce(CHAT);
        const allRows = [
            summary(REQ(5), null, { chaId: "other", chatId: "k", modelId: "other-owner-model" }),
            summary(REQ(4), null, { chaId: "c", chatId: "other", modelId: "other-chat-model" }),
            ...ROWS,
        ];
        deps.listRequestHistory.mockImplementation(async ({ chaId, chatId, jobId } = {}) => ({
            items: allRows.filter(
                (row) =>
                    (!chaId || chaId === row.chaId) &&
                    (!chatId || chatId === row.chatId) &&
                    (!jobId || jobId === row.jobId),
            ),
            next: null,
        }));
        const view = await open();
        expect(view.text()).toContain("other-owner-model");
        expect(view.text()).toContain("other-chat-model");
        expect(view.text()).toContain("standalone-model");
        await view.expand(REQ(1));
        expect(view.text()).toContain(REQ(1));
        expect(deps.listRequestHistoryShares).toHaveBeenCalledTimes(1);
        for (const filter of ["chat", "job", "clear job"] as const) {
            deps.listRequestHistory.mockClear();
            deps.readRequestHistory.mockClear();
            if (filter === "chat") target.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
            else if (filter === "job") view.button(language.requestHistoryShowJob, view.rowBox(REQ(1)))!.click();
            else
                target
                    .querySelector<HTMLButtonElement>(`button[title="${language.requestHistoryLabels.clearFilter}"]`)!
                    .click();
            await settle();
            expect(deps.listRequestHistory).toHaveBeenCalledTimes(1);
            const [query] = deps.listRequestHistory.mock.calls[0];
            expect(query).toMatchObject(CHAT);
            expect(query?.jobId ?? null).toBe(filter === "job" ? JOB : null);
            expect(view.text()).not.toContain("other-owner-model");
            expect(view.text()).not.toContain("other-chat-model");
            expect(view.text().includes("standalone-model")).toBe(filter !== "job");
            expect(view.text()).toContain("first-model");
            expect(view.text()).not.toContain(REQ(1));
            await view.expand(REQ(1));
            expect(view.text()).toContain(REQ(1));
            expect(deps.readRequestHistory).not.toHaveBeenCalled();
            expect(deps.listRequestHistoryShares).toHaveBeenCalledTimes(1);
        }
        await view.expand(REQ(1));
        deps.alertConfirm.mockResolvedValueOnce(true);
        view.button(language.requestHistoryDeleteAll)!.click();
        await settle();
        expect(deps.deleteRequestHistory).toHaveBeenCalledTimes(1);
        await view.expand(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);
    });
});

describe("ServerRequestHistory: terminal detail LRU cache", () => {
    it.each([0, 1])("caches a decoded response at 4 MiB and refetches at 4 MiB plus %i bytes", async (extra) => {
        const row = summary(REQ(1), null);
        deps.bodyBytes.mockReturnValue(4 * 1024 * 1024 + extra);
        deps.readRequestHistory.mockResolvedValue(record(row));
        const view = await openCustom([row]);
        await view.toggleById(row.id);
        await view.toggleById(row.id);
        await view.toggleById(row.id);
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1 + extra);
    });

    function openCustom(rows: RequestHistorySummary[]) {
        deps.listRequestHistory.mockResolvedValue({ items: rows, next: null });
        const toggleById = async (id: string) => {
            const boxes = [...target.querySelectorAll(":scope > div.flex.flex-col > div")];
            const box = boxes[rows.findIndex((r) => r.id === id)];
            (box.querySelector("button") as HTMLButtonElement).click();
            await settle();
        };
        return open().then((view) => ({ ...view, toggleById }));
    }

    it("reuses completed details across collapse/reopen within TTL, expires after 60s, and never caches pending, error, or missing rows", async () => {
        const rows = [
            summary(REQ(1), null, { status: "success" }),
            summary(REQ(2), null, { status: "pending", completedAt: null, httpStatus: null }),
            summary(REQ(3), null, { status: "success" }),
            summary(REQ(4), null, { status: "success" }),
        ];
        deps.readRequestHistory.mockImplementation(async (id) => {
            if (id === REQ(3)) throw new Error("boom");
            if (id === REQ(4)) return null;
            return record(rows.find((r) => r.id === id)!);
        });

        const view = await openCustom(rows);
        // Terminal row: fetched once, dropped from DOM on collapse, reused on reopen without a second GET.
        await view.toggleById(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);
        expect(view.text()).toContain(REQ(1));
        await view.toggleById(REQ(1));
        expect(view.text()).not.toContain(REQ(1));
        await view.toggleById(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);
        expect(view.text()).toContain(REQ(1));

        // After 60s TTL, reopening refetches.
        await view.toggleById(REQ(1));
        vi.advanceTimersByTime(60_000);
        await view.toggleById(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(2);

        // Pending, error, and missing rows always refetch on reopen.
        for (const id of [REQ(2), REQ(3), REQ(4)]) {
            deps.readRequestHistory.mockClear();
            await view.toggleById(id);
            await view.toggleById(id);
            await view.toggleById(id);
            expect(deps.readRequestHistory, id).toHaveBeenCalledTimes(2);
        }
    });

    it("enforces the 8-entry LRU cap, 4 MiB byte cap, and skips >4 MiB entries without evicting existing ones", async () => {
        const rows = Array.from({ length: 10 }, (_, i) => summary(REQ(i + 1), null));
        deps.readRequestHistory.mockImplementation(async (id) => record(rows.find((r) => r.id === id)!));
        const view = await openCustom(rows);

        // Load 1..8 (fill 8-entry cache), touch 1 to make 2 the LRU, then load 9 -> 2 evicted, 1 kept.
        for (let i = 1; i <= 8; i++) {
            await view.toggleById(REQ(i));
            await view.toggleById(REQ(i));
        }
        deps.readRequestHistory.mockClear();
        await view.toggleById(REQ(1));
        await view.toggleById(REQ(1));
        expect(deps.readRequestHistory).not.toHaveBeenCalled();

        await view.toggleById(REQ(9));
        await view.toggleById(REQ(9));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);

        deps.readRequestHistory.mockClear();
        await view.toggleById(REQ(1));
        await view.toggleById(REQ(1));
        expect(deps.readRequestHistory).not.toHaveBeenCalled();

        await view.toggleById(REQ(2));
        await view.toggleById(REQ(2));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);

        // Byte cap (4 MiB): two ~2.2 MiB records evict older entries; one >4 MiB record is skipped leaving earlier cached entry intact.
        const bigBody = "a".repeat(2_200_000);
        const hugeBody = "b".repeat(4_300_000);
        deps.readRequestHistory.mockImplementation(async (id) => {
            const base = record(rows.find((r) => r.id === id)!);
            if (id === REQ(3) || id === REQ(4)) return { ...base, prompt: bigBody, bytes: bigBody.length };
            if (id === REQ(10)) return { ...base, prompt: hugeBody, bytes: hugeBody.length };
            return base;
        });
        await view.toggleById(REQ(3));
        await view.toggleById(REQ(3));
        await view.toggleById(REQ(4));
        await view.toggleById(REQ(4));
        // REQ(4) (~2.2 MiB) evicted REQ(3) (~2.2 MiB) to stay <= 4 MiB.
        deps.readRequestHistory.mockClear();
        await view.toggleById(REQ(4));
        await view.toggleById(REQ(4));
        expect(deps.readRequestHistory).not.toHaveBeenCalled();

        // Loading oversized REQ(10) (>4 MiB) must NOT evict REQ(4), and REQ(10) itself is not cached.
        await view.toggleById(REQ(10));
        expect(target.querySelector("pre")!.textContent).toHaveLength(16 * 1024);
        await view.toggleById(REQ(10));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);

        deps.readRequestHistory.mockClear();
        await view.toggleById(REQ(4));
        await view.toggleById(REQ(4));
        expect(deps.readRequestHistory).not.toHaveBeenCalled();

        await view.toggleById(REQ(10));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);
        await view.toggleById(REQ(3));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(2);
    });

    it("evicts affected IDs on share change and clears cache on deleteAll and unmount", async () => {
        deps.shareRequestHistory.mockResolvedValue({
            jobId: JOB,
            requestId: null,
            shared: true,
            sharedAt: AT + 5000,
            ids: [REQ(1), REQ(2)],
        });
        const view = await open();

        // Populate cache for REQ(1) and REQ(3).
        await view.expand(REQ(1));
        await view.expand(REQ(3));
        await view.expand(REQ(3));
        deps.readRequestHistory.mockClear();

        // Share REQ(1) (job JOB -> affects REQ(1) & REQ(2)); REQ(1) evicted, REQ(3) stays cached.
        view.button(language.requestHistoryShare, view.rowBox(REQ(1)))!.click();
        await settle();
        await view.expand(REQ(1)); // collapse
        await view.expand(REQ(1)); // reopen -> must refetch
        expect(deps.readRequestHistory.mock.calls.map(([id]) => id)).toEqual([REQ(1)]);
        await view.expand(REQ(3)); // unaffected -> cached hit
        expect(deps.readRequestHistory.mock.calls.map(([id]) => id)).toEqual([REQ(1)]);

        // Successful deleteAll clears cache.
        await view.expand(REQ(1)); // collapse
        deps.alertConfirm.mockResolvedValueOnce(true);
        view.button(language.requestHistoryDeleteAll)!.click();
        await settle();
        expect(deps.deleteRequestHistory).toHaveBeenCalledTimes(1);
        deps.readRequestHistory.mockClear();
        await view.expand(REQ(1));
        expect(deps.readRequestHistory).toHaveBeenCalledTimes(1);

        // Unmount invalidates in-flight detail read so late settlement does not throw or refill state.
        const late = deferred<RequestHistoryRecord | null>();
        deps.readRequestHistory.mockReturnValueOnce(late.promise);
        await view.expand(REQ(2));
        await unmount(mounted.pop()!);
        late.resolve(record(ROWS[1]));
        await settle();
    });
});
