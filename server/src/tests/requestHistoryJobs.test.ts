// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    jobTimingTotals,
    parseJobTiming,
    REQUEST_HISTORY_JOB_SPANS,
    REQUEST_HISTORY_JOBS_PATH,
    type RequestHistoryJob,
    type RequestHistoryJobPage,
} from "../../../shared/requestHistory.ts";
import { createRequestHistory, type RequestHistory } from "../data/requestHistory.ts";
import { createResourceTestClient, type ResourceTestClient, waitFor } from "./testSupport.ts";

// The request history's job rows. The store (`server/src/data/requestHistory.ts`): a `running` row
// begun once per id (an empty or oversized id not begun), finished once with its outcome and its
// timing as `parseJobTiming` keeps it, a malformed timing stored as none; `listJobs` newest first
// through its cursor with the chat filters and each job's count of request rows still held; the
// newest `limit` job rows kept; `deleteAll` removing them with the requests; a reopen sweeping
// `running` to `interrupted`; a file from before the table gaining it; an inert store answering
// empty. `parseJobTiming` (`shared/requestHistory.ts`): whole nonnegative numbers, known stages and
// meters, the span cap; `jobTimingTotals`: each reported stage's spans and each used meter added up.
// The routes on the real app: the JWT first, the page and its 400s, a job by id
// and its 404, a 503 once the store is closed. The wiring: a real job's row is `running` from its
// admission, and its stages and meters reach the row at its end, also for a job that failed; the
// journal's `job` end carries the timing's totals.

const dirs: string[] = [];
const stores: RequestHistory[] = [];
const servers: ResourceTestClient[] = [];

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
    vi.restoreAllMocks();
});
afterEach(async () => {
    for (const store of stores.splice(0)) {
        store.close();
    }
    await Promise.all(servers.splice(0).map((s) => s.close()));
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

function tempFile(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "risu-request-history-jobs-"));
    dirs.push(dir);
    return path.join(dir, "request-history.sqlite");
}
function open(options: Partial<Parameters<typeof createRequestHistory>[0]> = {}) {
    const store = createRequestHistory({ file: options.file ?? tempFile(), ...options });
    stores.push(store);
    return store;
}
const job = (id: string, over: { chaId?: string | null; chatId?: string | null; startedAt?: number } = {}) => ({
    id,
    kind: "send",
    chaId: "c",
    chatId: "k",
    startedAt: 1000,
    ...over,
});
const TIMING = {
    spans: [
        { stage: null, at: 0, ms: 2 },
        { stage: "preparing", at: 2, ms: 40, meters: { scripts: { ms: 30, calls: 12 }, tokens: { ms: 5, calls: 9 } } },
        { stage: "generating", at: 42, ms: 900 },
    ],
    dropped: 0,
};

describe("parseJobTiming", () => {
    it("keeps a well-formed timing as it is", () => {
        expect(parseJobTiming(TIMING)).toEqual(TIMING);
    });

    it("answers null for a value that is no timing", () => {
        for (const value of [null, undefined, "x", 3, [], {}, { spans: "no" }]) {
            expect(parseJobTiming(value)).toBeNull();
        }
    });

    it("rounds times, leaves out malformed spans, unknown meters and empty meters, and caps the spans", () => {
        expect(
            parseJobTiming({
                spans: [
                    {
                        stage: "memory",
                        at: 1.4,
                        ms: 2.6,
                        meters: { tokens: { ms: 0, calls: 0 }, other: { ms: 9, calls: 9 } },
                    },
                    { stage: "thinking", at: 0, ms: 1 },
                    { stage: "memory", at: -1, ms: 1 },
                    { stage: "memory", at: 0, ms: Number.NaN },
                    { stage: "memory", at: 0 },
                    "span",
                    {
                        stage: null,
                        at: 4,
                        ms: 0,
                        meters: { scripts: { ms: 1.5, calls: 2 }, tokens: { ms: "x", calls: 1 } },
                    },
                ],
                dropped: -4,
            }),
        ).toEqual({
            spans: [
                { stage: "memory", at: 1, ms: 3 },
                { stage: null, at: 4, ms: 0, meters: { scripts: { ms: 2, calls: 2 } } },
            ],
            dropped: 0,
        });
        const many = parseJobTiming({
            spans: Array.from({ length: REQUEST_HISTORY_JOB_SPANS + 5 }, (_, at) => ({
                stage: "preparing",
                at,
                ms: 1,
            })),
            dropped: 2,
        });
        expect(many?.spans).toHaveLength(REQUEST_HISTORY_JOB_SPANS);
        expect(many?.dropped).toBe(7);
    });
});

describe("jobTimingTotals", () => {
    it("adds up each reported stage's spans and each used meter over every span", () => {
        expect(
            jobTimingTotals({
                spans: [
                    { stage: null, at: 0, ms: 9, meters: { scripts: { ms: 4, calls: 1 } } },
                    {
                        stage: "preparing",
                        at: 9,
                        ms: 100,
                        meters: { scripts: { ms: 30, calls: 2 }, tokens: { ms: 0, calls: 5 } },
                    },
                    { stage: "memory", at: 109, ms: 50 },
                    { stage: "preparing", at: 159, ms: 20, meters: { scripts: { ms: 6, calls: 1 } } },
                    { stage: "generating", at: 179, ms: 0 },
                ],
                dropped: 0,
            }),
        ).toEqual({ preparingMs: 120, memoryMs: 50, generatingMs: 0, scriptsMs: 40, tokensMs: 0 });
    });

    it("has no field for a job that reported no stage and used no meter", () => {
        expect(jobTimingTotals({ spans: [{ stage: null, at: 0, ms: 70 }], dropped: 0 })).toEqual({});
    });
});

describe("the store's job rows", () => {
    it.each(["request", "job"] as const)(
        "enforces the other table's cap on a later %s write after a lowered limit or skipped prune",
        (writer) => {
            for (const skipped of [false, true]) {
                let limit = 12;
                let unavailable = skipped;
                const store = open({
                    now: () => 1000,
                    limit: () => {
                        if (unavailable) throw new Error("settings unavailable");
                        return limit;
                    },
                });
                const request = (id: string) =>
                    store.begin({
                        id,
                        jobId: null,
                        source: "send",
                        mode: "main",
                        chaId: null,
                        chatId: null,
                        messageId: null,
                        content: false,
                    });
                request("writer");
                store.beginJob(job("writer"));
                // Only the opposite table exceeds the eventual cap.
                for (let i = 0; i < 12; i++) {
                    if (writer === "request") store.beginJob(job(`j${i}`));
                    else request(`r${i}`);
                }
                limit = 0; // The current getter is clamped to the minimum of ten.
                unavailable = false;
                if (writer === "request") store.finish("writer", { status: "success" });
                else store.finishJob("writer", { status: "done", endedAt: 1100 });
                const newest = Array.from({ length: 10 }, (_, i) => `${writer === "request" ? "j" : "r"}${11 - i}`);
                expect(store.list().items.map((item) => item.id)).toEqual(writer === "request" ? ["writer"] : newest);
                expect(store.listJobs().items.map((item) => item.id)).toEqual(writer === "job" ? ["writer"] : newest);
                if (writer === "job") expect(store.get("r2")?.status).toBe("pending");
            }
        },
    );

    it("keeps independent byte budgets and exact request totals through job finish, pruning, reopen and clear", () => {
        const file = tempFile();
        let store = open({ file, maxBytes: 900, now: () => 1000 });
        const sql = new DatabaseSync(file);
        const check = (ids: string[]) => {
            expect(store.listJobs().items.map((item) => item.id)).toEqual(ids);
            expect(store.stats()).toEqual(
                sql.prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(bytes), 0) AS bytes FROM requests").get(),
            );
            expect(store.list().items.map((item) => item.id)).toEqual(["r"]);
        };
        try {
            store.begin({
                id: "r",
                jobId: null,
                source: "send",
                mode: "main",
                chaId: null,
                chatId: null,
                messageId: null,
                content: false,
            });
            for (const id of ["j0", "j1", "j2"]) store.beginJob(job(id));
            // Each job is 256 overhead + 2 id + 4 kind + 1 character + 1 chat = 264 bytes.
            // Together the tables exceed 900, but each fits its own budget.
            check(["j2", "j1", "j0"]);
            store.beginJob(job("j2"));
            store.finishJob("j2", { status: "error", reason: "한".repeat(60), endedAt: 1100 });
            check(["j2", "j1"]); // 3 * 264 + 180 exceeds 900: only the oldest job goes.
            store.finishJob("j2", { status: "error", reason: "ignored" });
            store.finish("r", { status: "error", error: "끝" });
            check(["j2", "j1"]);
            store.beginJob(job("j3"));
            check(["j3", "j2"]);
            store.close();
            store = open({ file, maxBytes: 900, now: () => 1200 });
            check(["j3", "j2"]);
            store.beginJob(job("j4"));
            check(["j4", "j3"]);
            store.close();
            store = open({ file, maxBytes: 400, now: () => 1200 });
            check(["j4"]);
            store.pruneNow();
            check(["j4"]);
            expect(store.deleteAll()).toBe(1);
            expect(store.stats()).toEqual({ rows: 0, bytes: 0 });
            expect(store.listJobs().items).toEqual([]);
            store.beginJob(job("j5"));
            store.beginJob(job("j6"));
            store.pruneNow();
            expect(store.listJobs().items.map((item) => item.id)).toEqual(["j6"]);
            expect(store.stats()).toEqual(
                sql.prepare("SELECT COUNT(*) AS rows, COALESCE(SUM(bytes), 0) AS bytes FROM requests").get(),
            );
        } finally {
            sql.close();
        }
    });

    it("keeps embeddings in stored spans and adds their milliseconds to job totals", () => {
        const store = open();
        const timing = {
            spans: [
                { stage: null, at: 0, ms: 5, meters: { tokens: { ms: 2, calls: 1 } } },
                {
                    stage: "memory",
                    at: 5,
                    ms: 50,
                    meters: { embeddings: { ms: 35, calls: 2 }, tokens: { ms: 7, calls: 3 } },
                },
                { stage: "preparing", at: 55, ms: 10, meters: { embeddings: { ms: 4, calls: 1 } } },
                { stage: "generating", at: 65, ms: 20 },
            ],
            dropped: 0,
        } satisfies RequestHistoryJob["timing"];
        store.beginJob(job("embedded"));
        store.finishJob("embedded", { status: "done", endedAt: 1085, timing });
        const stored = store.getJob("embedded")!.timing!;
        expect(stored).toEqual(timing);
        expect(parseJobTiming(JSON.parse(JSON.stringify(stored)))).toEqual(timing);
        expect(jobTimingTotals(stored)).toEqual({
            memoryMs: 50,
            preparingMs: 10,
            generatingMs: 20,
            tokensMs: 9,
            embeddingsMs: 39,
        });
    });

    it("begins a running row once per id and finishes it once", () => {
        const store = open({ now: () => 5000 });
        store.beginJob(job("a"));
        store.beginJob({ ...job("a"), kind: "preview", startedAt: 9 });
        expect(store.getJob("a")).toEqual({
            id: "a",
            kind: "send",
            chaId: "c",
            chatId: "k",
            startedAt: 1000,
            endedAt: null,
            status: "running",
            errorStage: null,
            reason: null,
            timing: null,
            requests: 0,
        } satisfies RequestHistoryJob);
        store.finishJob("a", {
            status: "error",
            endedAt: 1950,
            errorStage: "request",
            reason: "provider",
            timing: TIMING,
        });
        store.finishJob("a", { status: "done", endedAt: 9999, timing: { spans: [], dropped: 0 } });
        expect(store.getJob("a")).toMatchObject({
            endedAt: 1950,
            status: "error",
            errorStage: "request",
            reason: "provider",
            timing: TIMING,
        });
    });

    it("does not begin an empty or oversized id, ignores an unknown end status, and stores a malformed timing as none", () => {
        const store = open({ now: () => 5000 });
        store.beginJob(job(""));
        store.beginJob(job("x".repeat(257)));
        expect(store.listJobs().items).toEqual([]);
        store.beginJob({ ...job("a"), startedAt: undefined });
        store.finishJob("a", { status: "running" as never });
        expect(store.getJob("a")).toMatchObject({ status: "running", startedAt: 5000 });
        store.finishJob("a", { status: "aborted", timing: "soon" });
        expect(store.getJob("a")).toMatchObject({ status: "aborted", endedAt: 5000, timing: null });
        store.finishJob("missing", { status: "done" });
        expect(store.getJob("missing")).toBeNull();
    });

    it("lists newest first through its cursor, with the chat filters and the request rows still held", () => {
        const store = open();
        store.beginJob(job("a"));
        store.beginJob(job("b", { chatId: "other" }));
        store.beginJob(job("c", { chaId: "d" }));
        store.beginJob(job("e"));
        for (const [id, jobId] of [
            ["r1", "a"],
            ["r2", "a"],
            ["r3", "e"],
            ["r4", null],
        ] as const) {
            store.begin({
                id,
                jobId,
                source: "send",
                mode: "main",
                chaId: "c",
                chatId: "k",
                messageId: null,
                content: false,
            });
        }
        const first = store.listJobs({ limit: 3 });
        expect(first.items.map((item) => [item.id, item.requests])).toEqual([
            ["e", 1],
            ["c", 0],
            ["b", 0],
        ]);
        expect(first.next).not.toBeNull();
        const second = store.listJobs({ limit: 3, cursor: first.next });
        expect(second).toMatchObject({ items: [{ id: "a", requests: 2 }], next: null });
        expect(store.listJobs({ chaId: "c" }).items.map((item) => item.id)).toEqual(["e", "b", "a"]);
        expect(store.listJobs({ chaId: "c", chatId: "k" }).items.map((item) => item.id)).toEqual(["e", "a"]);
        expect(store.listJobs({ cursor: "not a cursor" }).items).toHaveLength(4);
    });

    it("bounds oldest-job selection by the number to evict, including after a limit drop", () => {
        let limit = 64;
        const store = open({ limit: () => limit });
        for (let i = 0; i < limit; i++) store.beginJob(job(String(i)));
        const all = vi.spyOn(StatementSync.prototype, "all");
        try {
            store.beginJob(job("64"));
            limit = 60;
            store.pruneNow();
            expect(all.mock.calls).toEqual([[1], [4]]);
        } finally {
            all.mockRestore();
        }
        expect(store.getJob("4")).toBeNull();
        expect(store.getJob("5")?.id).toBe("5");
        expect(store.getJob("64")?.id).toBe("64");
    });

    it("keeps the newest `limit` job rows, read at every begin", () => {
        let limit = 12;
        const store = open({ limit: () => limit });
        for (let index = 0; index < 14; index++) {
            store.beginJob(job(`j${index}`));
        }
        expect(store.listJobs().items.map((item) => item.id)).toEqual(
            Array.from({ length: 12 }, (_, index) => `j${13 - index}`),
        );
        limit = 10;
        store.beginJob(job("last"));
        const kept = store.listJobs().items.map((item) => item.id);
        expect(kept).toHaveLength(10);
        expect(kept[0]).toBe("last");
        expect(kept.at(-1)).toBe("j5");
        // The request rows have their own caps: a job row does not count as one.
        expect(store.stats()).toEqual({ rows: 0, bytes: 0 });
    });

    it("removes the job rows with the requests on `deleteAll`, answering the request rows' count", () => {
        const store = open();
        store.beginJob(job("a"));
        store.beginJob(job("b"));
        store.begin({
            id: "r",
            jobId: "a",
            source: "send",
            mode: "main",
            chaId: null,
            chatId: null,
            messageId: null,
            content: false,
        });
        expect(store.deleteAll()).toBe(1);
        expect(store.listJobs()).toEqual({ items: [], next: null });
        expect(store.getJob("a")).toBeNull();
    });

    it("sweeps a running row to interrupted at a reopen and keeps a finished one", () => {
        const file = tempFile();
        const first = open({ file });
        first.beginJob(job("ran"));
        first.beginJob(job("ended"));
        first.finishJob("ended", { status: "done", endedAt: 1200, timing: TIMING });
        first.close();
        const second = open({ file });
        expect(second.getJob("ran")).toMatchObject({ status: "interrupted", endedAt: null, timing: null });
        expect(second.getJob("ended")).toMatchObject({ status: "done", timing: TIMING });
    });

    it("gives a file from before the table its job rows, and keeps that file's requests", () => {
        const file = tempFile();
        const first = open({ file });
        first.begin({
            id: "r",
            jobId: "a",
            source: "send",
            mode: "main",
            chaId: null,
            chatId: null,
            messageId: null,
            content: false,
        });
        first.close();
        const raw = new DatabaseSync(file);
        raw.exec("DROP TABLE jobs");
        raw.close();
        const second = open({ file });
        expect(second.listJobs().items).toEqual([]);
        second.beginJob(job("a"));
        expect(second.getJob("a")).toMatchObject({ status: "running", requests: 1 });
        expect(second.get("r")).toMatchObject({ id: "r", status: "interrupted" });
    });

    it("answers empty, and writes nothing, once it is closed", () => {
        const store = open();
        store.beginJob(job("a"));
        store.close();
        store.beginJob(job("b"));
        store.finishJob("a", { status: "done" });
        expect(store.listJobs()).toEqual({ items: [], next: null });
        expect(store.getJob("a")).toBeNull();
    });
});

async function server(options: Parameters<typeof createResourceTestClient>[0] = {}) {
    const s = await createResourceTestClient(options);
    servers.push(s);
    return s;
}

describe("the job routes", () => {
    it("rejects malformed job-history chat filters and job IDs while omitting empty filters", async () => {
        const s = await server();
        s.context.requestHistory.beginJob(job("saved"));
        const empty = await s.request(`${REQUEST_HISTORY_JOBS_PATH}?chaId=&chatId=`);
        expect(empty.status).toBe(200);
        expect(await empty.json()).toMatchObject({ items: [{ id: "saved" }], next: null });
        for (const suffix of ["?chaId=%00", "?chatId=%00", "/%00"]) {
            expect.soft((await s.request(`${REQUEST_HISTORY_JOBS_PATH}${suffix}`)).status, suffix).toBe(400);
        }
    });

    it("pages the jobs newest first behind the JWT, refuses a malformed page, and reads one by id", async () => {
        const s = await server();
        const history = s.context.requestHistory;
        for (const id of ["a", "b", "c"]) {
            history.beginJob(job(id, { chatId: id === "b" ? "other" : "k" }));
        }
        history.finishJob("c", { status: "done", endedAt: 1900, timing: TIMING });
        const denied = await s.app.request(REQUEST_HISTORY_JOBS_PATH);
        expect(denied.status).toBe(400);
        expect(denied.headers.get("cache-control")).toBe("no-store");
        const first = await s.request(`${REQUEST_HISTORY_JOBS_PATH}?limit=2&chaId=`);
        expect(first.status).toBe(200);
        expect(first.headers.get("cache-control")).toBe("no-store");
        const page = (await first.json()) as RequestHistoryJobPage;
        expect(page.items.map((item) => item.id)).toEqual(["c", "b"]);
        expect(page.items[0]).toMatchObject({ status: "done", endedAt: 1900, timing: TIMING });
        const rest = (await (
            await s.request(`${REQUEST_HISTORY_JOBS_PATH}?limit=2&cursor=${page.next}`)
        ).json()) as RequestHistoryJobPage;
        expect(rest).toMatchObject({ items: [{ id: "a" }], next: null });
        const filtered = (await (
            await s.request(`${REQUEST_HISTORY_JOBS_PATH}?chaId=c&chatId=k`)
        ).json()) as RequestHistoryJobPage;
        expect(filtered.items.map((item) => item.id)).toEqual(["c", "a"]);
        for (const query of ["?cursor=0", "?cursor=x", "?limit=-1", "?limit=12345"]) {
            expect((await s.request(`${REQUEST_HISTORY_JOBS_PATH}${query}`)).status).toBe(400);
        }
        const one = await s.request(`${REQUEST_HISTORY_JOBS_PATH}/c`);
        expect(await one.json()).toMatchObject({ id: "c", kind: "send", timing: TIMING });
        const missing = await s.request(`${REQUEST_HISTORY_JOBS_PATH}/none`);
        expect(missing.status).toBe(404);
        expect(missing.headers.get("cache-control")).toBe("no-store");
        // `jobs` is not read as a request id.
        expect((await s.request(`${REQUEST_HISTORY_JOBS_PATH}`)).status).toBe(200);
    });

    it("answers 503 with Retry-After once the store is closed", async () => {
        const s = await server();
        s.context.requestHistory.close();
        for (const route of [REQUEST_HISTORY_JOBS_PATH, `${REQUEST_HISTORY_JOBS_PATH}/a`]) {
            const res = await s.request(route);
            expect(res.status).toBe(503);
            expect(res.headers.get("retry-after")).toBe("5");
        }
    });
});

/** Seeds a character and a bound chat, and starts a command job on it. */
async function createCommandJob(s: ResourceTestClient): Promise<string> {
    const firstId = async (kind: string) =>
        ((await (await s.request(`/api/resources/${kind}/main`)).json()) as { data: { id: string }[] }).data[0].id;
    const bound = {
        presetId: await firstId("presets"),
        modelPresetId: await firstId("modelPresets"),
        personaId: await firstId("personas"),
    };
    const seeded = await s.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            name: "K",
                            modelPresetId: bound.modelPresetId,
                            promptPresetId: bound.presetId,
                            bindedPersona: bound.personaId,
                            message: [{ role: "user", data: "hi", chatId: "u" }],
                        },
                    },
                ],
            },
        ],
    });
    expect(seeded.status).toBe(200);
    const read = (await (await s.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] })).json()) as {
        chats: { revision: string }[];
    };
    const res = await s.json("/api/generations", {
        kind: "command",
        context: {
            characterId: "c",
            chatId: "k",
            ...bound,
            input: "",
            chatRevision: read.chats[0].revision,
        },
        clientId: "tab",
        command: { type: "button", data: "" },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { jobId: string }).jobId;
}

describe("a real job's row", () => {
    it("is begun at admission and finished with the job's stages and meters", async () => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const s = await server({
            generationRunner: async (running) => {
                await held;
                running.emit({ type: "stage", stage: "preparing" });
                running.meter!("scripts")();
                running.meter!("tokens")();
                running.meter!("tokens")();
                running.emit({ type: "stage", stage: "generating" });
                running.emit({ type: "done", revision: running.context.chatRevision });
            },
        });
        const jobId = await createCommandJob(s);
        const read = async () =>
            (await (await s.request(`${REQUEST_HISTORY_JOBS_PATH}/${jobId}`)).json()) as RequestHistoryJob;
        expect(await read()).toMatchObject({
            id: jobId,
            kind: "command",
            chaId: "c",
            chatId: "k",
            status: "running",
            timing: null,
        });
        release();
        await waitFor(async () => (await read()).status !== "running");
        const ended = await read();
        expect(ended).toMatchObject({ status: "done", errorStage: null, reason: null, requests: 0 });
        expect(ended.endedAt).toBeGreaterThanOrEqual(ended.startedAt);
        expect(ended.timing?.spans.map((span) => span.stage)).toEqual([null, "preparing", "generating"]);
        expect(ended.timing?.spans[1].meters?.scripts?.calls).toBe(1);
        expect(ended.timing?.spans[1].meters?.tokens?.calls).toBe(2);
        expect(ended.timing?.spans[2].meters).toBeUndefined();
        // The journal's end of the job carries the same timing as totals, and its admission none.
        const [accepted, done] = s.context.diagnostics.recent().filter((event) => event.kind === "job");
        expect(Object.keys(accepted)).not.toContain("preparingMs");
        expect(done).toMatchObject({
            phase: "done",
            jobId,
            durationMs: expect.any(Number),
            preparingMs: ended.timing!.spans[1].ms,
            generatingMs: ended.timing!.spans[2].ms,
            scriptsMs: ended.timing!.spans[1].meters!.scripts!.ms,
            tokensMs: ended.timing!.spans[1].meters!.tokens!.ms,
        });
        expect(Object.keys(done)).not.toContain("memoryMs");
        expect(Object.keys(done)).not.toContain("finishingMs");
    });

    it("is finished for a job that failed, with its reason", async () => {
        const s = await server({
            generationRunner: async (running) => {
                running.emit({ type: "stage", stage: "preparing" });
                throw new Error("the runner failed");
            },
        });
        const jobId = await createCommandJob(s);
        await waitFor(() => s.context.requestHistory.getJob(jobId)?.status !== "running");
        const ended = s.context.requestHistory.getJob(jobId)!;
        expect(ended.status).toBe("error");
        expect(ended.reason).toEqual(expect.any(String));
        expect(ended.timing?.spans.map((span) => span.stage)).toEqual([null, "preparing"]);
        expect(
            (await (await s.request(`${REQUEST_HISTORY_JOBS_PATH}?chaId=c`)).json()) as RequestHistoryJobPage,
        ).toMatchObject({
            items: [{ id: jobId, status: "error" }],
        });
    });
});
