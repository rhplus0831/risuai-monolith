import { beforeEach, describe, expect, it, vi } from "vitest";
import { REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN } from "../../../shared/requestHistory.ts";

const deps = vi.hoisted(() => ({ authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>() }));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: deps.authFetch }),
);

import {
    listRequestHistory,
    listRequestHistoryJobs,
    readRequestHistory,
    readRequestHistoryJob,
    RequestHistoryError,
    shareRequestHistory,
} from "./requestHistory";

beforeEach(() => {
    deps.authFetch.mockReset();
});

describe("shareRequestHistory failures", () => {
    it.each([
        {
            name: "preserves the response body's code on RequestHistoryError",
            body: { error: "Older copies remain", code: REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN },
            code: REQUEST_HISTORY_SHARE_OLDER_COPIES_REMAIN,
        },
        {
            name: "sets RequestHistoryError.code to null when the response body has no code",
            body: { error: "The shared copy could not be written" },
            code: null,
        },
    ])("$name", async ({ body, code }) => {
        deps.authFetch.mockResolvedValueOnce(Response.json(body, { status: 500 }));

        const result = shareRequestHistory({ jobId: "0f6c2b1e-9a7d-4c3e-8b21-5d4e6f7a8b9c", shared: true });
        await expect(result).rejects.toBeInstanceOf(RequestHistoryError);
        await expect(result).rejects.toMatchObject({ message: body.error, status: 500, code });
    });
});

it("reports the uncompressed UTF-8 JSON size of a request detail", async () => {
    const record = { id: "detail", prompt: '한글 "quoted"\n', bytes: 20 };
    const text = JSON.stringify(record);
    deps.authFetch.mockResolvedValueOnce(new Response(text, { headers: { "Content-Length": "10" } }));
    const onBodyBytes = vi.fn();
    await expect(readRequestHistory(record.id, { onBodyBytes })).resolves.toEqual(record);
    expect(onBodyBytes).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode(text).byteLength);
});

it("forwards the detail read signal to the authenticated request", async () => {
    const controller = new AbortController();
    deps.authFetch.mockImplementation(
        (_url, init) =>
            new Promise((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
            }),
    );
    const reading = readRequestHistory("a/b", { signal: controller.signal });
    const rejected = expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(deps.authFetch).toHaveBeenCalledExactlyOnceWith("/api/request-history/a%2Fb", {
        cache: "no-store",
        signal: controller.signal,
    });
    controller.abort();
    await rejected;
});

it("forwards status and page size with the request cursor while omitting empty filters", async () => {
    const page = { items: [], next: null };
    deps.authFetch.mockResolvedValueOnce(Response.json(page));
    await expect(
        listRequestHistory({ cursor: "42", limit: 2, status: "error", jobId: "", chatId: null }),
    ).resolves.toEqual(page);
    expect(deps.authFetch).toHaveBeenCalledExactlyOnceWith("/api/request-history?cursor=42&limit=2&status=error", {
        cache: "no-store",
    });
});

describe("the job reads", () => {
    it("lists the jobs with the present filters only", async () => {
        const page = { items: [], next: null };
        deps.authFetch.mockResolvedValue(Response.json(page));
        await expect(listRequestHistoryJobs()).resolves.toEqual(page);
        expect(deps.authFetch).toHaveBeenLastCalledWith("/api/request-history/jobs", { cache: "no-store" });
        deps.authFetch.mockResolvedValue(Response.json(page));
        await listRequestHistoryJobs({ cursor: "12", chaId: "c d", chatId: null, limit: undefined });
        expect(deps.authFetch).toHaveBeenLastCalledWith("/api/request-history/jobs?cursor=12&chaId=c+d", {
            cache: "no-store",
        });
        deps.authFetch.mockResolvedValueOnce(Response.json(page));
        await listRequestHistoryJobs({ limit: 1 });
        expect(deps.authFetch).toHaveBeenLastCalledWith("/api/request-history/jobs?limit=1", { cache: "no-store" });
    });

    it("reads one job by its encoded id, null for a 404, and throws the server's error otherwise", async () => {
        const job = { id: "a/b", status: "done" };
        deps.authFetch.mockResolvedValueOnce(Response.json(job));
        await expect(readRequestHistoryJob("a/b")).resolves.toEqual(job);
        expect(deps.authFetch).toHaveBeenLastCalledWith("/api/request-history/jobs/a%2Fb", { cache: "no-store" });
        deps.authFetch.mockResolvedValueOnce(Response.json({ error: "No such job" }, { status: 404 }));
        await expect(readRequestHistoryJob("gone")).resolves.toBeNull();
        deps.authFetch.mockResolvedValueOnce(
            Response.json({ error: "The request history is unavailable" }, { status: 503 }),
        );
        await expect(readRequestHistoryJob("a")).rejects.toMatchObject({
            message: "The request history is unavailable",
            status: 503,
        });
        deps.authFetch.mockResolvedValueOnce(new Response("", { status: 500 }));
        await expect(listRequestHistoryJobs()).rejects.toBeInstanceOf(RequestHistoryError);
    });
});
