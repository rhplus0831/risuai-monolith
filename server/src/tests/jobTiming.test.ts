// @vitest-environment node
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { REQUEST_HISTORY_JOB_SPANS } from "../../../shared/requestHistory.ts";
import { createVectorCache } from "../data/vectorCache.ts";
import { createJobTiming, meteredDeps } from "../jobs/jobTiming.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";
import { createEmbeddings, HypaProcesser, type EmbeddingEnv } from "../prompt/embeddings.ts";
import type { TransformersService } from "../prompt/transformers.ts";

// A job's timing (`server/src/jobs/jobTiming.ts`). The spans: the first has no stage and runs from
// the creation to the first stage, each stage change closes one and opens the next, the last one
// ends at `finish`, and after the span cap a change is only counted. The meters: the time at least
// one call was outstanding (overlapping calls once), a call counted in the span it ended in, a call
// across a stage change split between the spans, a span with no call carrying no meters. `finish`
// closes the timing: the same answer again, and a later stage, call, or end of a call changes
// nothing. `meteredDeps`: the services' calls enter and leave their meter and return the service's
// own promise (a rejection and a synchronous throw included), and a job without a meter keeps its
// deps.

/** A clock a test steps by hand. */
function stepped() {
    let now = 1000;
    return { clock: () => now, advance: (ms: number) => (now += ms) };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

describe("createJobTiming", () => {
    it("opens a span per stage in order, the first without a stage, and ends the last at finish", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        advance(5);
        timing.stage("preparing");
        advance(40);
        timing.stage("memory");
        advance(100);
        timing.stage("preparing");
        advance(10);
        timing.stage("generating");
        advance(2000);
        timing.stage("finishing");
        advance(3);
        expect(timing.finish()).toEqual({
            spans: [
                { stage: null, at: 0, ms: 5 },
                { stage: "preparing", at: 5, ms: 40 },
                { stage: "memory", at: 45, ms: 100 },
                { stage: "preparing", at: 145, ms: 10 },
                { stage: "generating", at: 155, ms: 2000 },
                { stage: "finishing", at: 2155, ms: 3 },
            ],
            dropped: 0,
        });
    });

    it("keeps a job that reports no stage as one span", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        advance(70);
        expect(timing.finish()).toEqual({ spans: [{ stage: null, at: 0, ms: 70 }], dropped: 0 });
    });

    it("counts overlapping calls of a meter once, and each call in the span it ended in", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        timing.stage("preparing");
        const first = timing.enter("tokens");
        advance(10);
        const second = timing.enter("tokens");
        advance(10);
        first();
        advance(10);
        second();
        // Idle: no call is outstanding.
        advance(50);
        const third = timing.enter("tokens");
        advance(4);
        third();
        const script = timing.enter("scripts");
        advance(7);
        script();
        expect(timing.finish().spans[1]).toEqual({
            stage: "preparing",
            at: 0,
            ms: 91,
            meters: { tokens: { ms: 34, calls: 3 }, scripts: { ms: 7, calls: 1 } },
        });
    });

    it("splits a call that crosses a stage change between the spans", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        timing.stage("preparing");
        const leave = timing.enter("scripts");
        advance(30);
        timing.stage("memory");
        advance(20);
        leave();
        advance(5);
        const { spans } = timing.finish();
        expect(spans[1]).toEqual({ stage: "preparing", at: 0, ms: 30, meters: { scripts: { ms: 30, calls: 0 } } });
        expect(spans[2]).toEqual({ stage: "memory", at: 30, ms: 25, meters: { scripts: { ms: 20, calls: 1 } } });
    });

    it("ends a call once, however often its end is called", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        const leave = timing.enter("tokens");
        advance(3);
        leave();
        leave();
        const other = timing.enter("tokens");
        advance(4);
        other();
        expect(timing.finish().spans[0].meters).toEqual({ tokens: { ms: 7, calls: 2 } });
    });

    it("only counts a stage change after the span cap", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        for (let index = 0; index < REQUEST_HISTORY_JOB_SPANS + 2; index++) {
            advance(1);
            timing.stage(index % 2 === 0 ? "preparing" : "generating");
        }
        timing.enter("tokens")();
        advance(9);
        const result = timing.finish();
        expect(result.spans).toHaveLength(REQUEST_HISTORY_JOB_SPANS);
        // The first span and 63 stages are kept; the last three changes are counted.
        expect(result.dropped).toBe(3);
        expect(result.spans.at(-1)).toEqual({ stage: "preparing", at: 63, ms: 1 });
    });

    it("is closed by finish: the same answer again, whatever comes later", () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        const late = timing.enter("scripts");
        advance(8);
        const result = timing.finish();
        expect(result).toEqual({
            spans: [{ stage: null, at: 0, ms: 8, meters: { scripts: { ms: 8, calls: 0 } } }],
            dropped: 0,
        });
        advance(100);
        late();
        timing.stage("generating");
        timing.enter("tokens")();
        expect(timing.finish()).toBe(result);
        expect(result.spans).toHaveLength(1);
    });
});

describe("meteredDeps", () => {
    function services() {
        const scriptWorkers = {
            runLua: vi.fn(async () => "lua"),
            runScripts: vi.fn(async () => "scripts"),
            regex: vi.fn(async () => "regex"),
            createBudget: vi.fn(() => "budget"),
        };
        const tokens = {
            count: vi.fn(async () => 3),
            countLocal: vi.fn(async () => 4),
            encode: vi.fn(async () => [1, 2]),
        };
        return {
            deps: { scriptWorkers, tokens, rootDir: "/root" } as unknown as GenerationRunnerDeps,
            scriptWorkers,
            tokens,
        };
    }

    /** A meter that logs each call's start and end. */
    function meter() {
        const log: string[] = [];
        return { log, meter: (name: string) => (log.push(`+${name}`), () => void log.push(`-${name}`)) };
    }

    function embeddingServices(fetchImpl: typeof fetch, runEmbedding: TransformersService["runEmbedding"]) {
        const cache = createVectorCache({ file: ":memory:" });
        onTestFinished(() => cache.close());
        const transformers: TransformersService = {
            runEmbedding,
            runSummarizer: async () => "",
            runImageCaption: async () => "",
            runTextGeneration: async () => "",
            dispose: async () => {},
        };
        return { ...services().deps, embeddings: createEmbeddings({ cache, transformers, fetchImpl }) };
    }
    const embeddingJob = () => ({
        db: {
            hypaModel: "MiniLM",
            hypaCustomSettings: { url: "", key: "", model: "" },
            voyageApiKey: "",
        } satisfies EmbeddingEnv["db"],
        supaMemoryKey: "",
        signal: new AbortController().signal,
    });

    it("meters remote body reads and overlapping local embeddings once, preserves the response, and leaves cache hits unmetered", async () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        const fetched = deferred<Response>();
        let body!: ReadableStreamDefaultController<Uint8Array>;
        const reading = deferred<void>();
        const local = deferred<Float32Array[]>();
        const fetchImpl = vi.fn<typeof fetch>(() => fetched.promise);
        const runEmbedding = vi.fn<TransformersService["runEmbedding"]>(() => local.promise);
        const env = meteredDeps(embeddingServices(fetchImpl, runEmbedding), { meter: timing.enter }).embeddings.forJob(
            embeddingJob(),
        );
        const response = new Response(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    body = controller;
                },
            }),
            { status: 429, statusText: "Too Many Requests" },
        );
        const readText = response.text.bind(response);
        vi.spyOn(response, "text").mockImplementation(() => {
            reading.resolve();
            return readText();
        });
        const text = ' \r\n{"error":"다시 🧭", "n":1}\n ';
        timing.stage("memory");
        const remote = env.fetchImpl("https://embedding.test/v1/embeddings", {
            method: "POST",
            body: "{}",
            signal: env.signal,
        });
        advance(10);
        fetched.resolve(response);
        await reading.promise;
        body.enqueue(new TextEncoder().encode(' \r\n{"error":'));
        advance(10);
        const embedding = new HypaProcesser(env).getCachedQueries("the gate");
        // The worker call carries its shared batch's own signal, not the job's.
        expect(runEmbedding).toHaveBeenCalledWith(["the gate"], "Xenova/all-MiniLM-L6-v2", expect.any(AbortSignal));
        advance(25);
        body.enqueue(new TextEncoder().encode('"다시 🧭", "n":1}\n '));
        body.close();
        const received = await remote;
        expect(received).toBe(response);
        expect(received.status).toBe(429);
        expect(received.ok).toBe(false);
        expect(await received.text()).toBe(text);
        advance(10);
        local.resolve([new Float32Array([1, 0.5])]);
        expect(await embedding).toEqual([new Float32Array([1, 0.5])]);
        // Remote [0,45] and local [20,55] cover 55 ms, not their sum of 80 ms.
        advance(5);
        timing.stage("generating");
        advance(10);
        expect(await new HypaProcesser(env).getCachedQueries("the gate")).toEqual([new Float32Array([1, 0.5])]);
        advance(20);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(runEmbedding).toHaveBeenCalledTimes(1);
        expect(timing.finish()).toEqual({
            spans: [
                { stage: null, at: 0, ms: 0 },
                { stage: "memory", at: 0, ms: 60, meters: { embeddings: { ms: 55, calls: 2 } } },
                { stage: "generating", at: 60, ms: 30 },
            ],
            dropped: 0,
        });
    });

    it("propagates remote fetch and body-read rejections and stops metering each failed call", async () => {
        const { clock, advance } = stepped();
        const timing = createJobTiming(clock);
        const fetched = deferred<Response>();
        const body = deferred<string>();
        const reading = deferred<void>();
        const response = new Response();
        vi.spyOn(response, "text").mockImplementation(() => {
            reading.resolve();
            return body.promise;
        });
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockImplementationOnce(() => fetched.promise)
            .mockResolvedValueOnce(response);
        const env = meteredDeps(
            embeddingServices(fetchImpl, async () => []),
            { meter: timing.enter },
        ).embeddings.forJob(embeddingJob());
        const fetchError = new Error("provider disconnected");
        const first = expect(env.fetchImpl("https://embedding.test/embeddings")).rejects.toBe(fetchError);
        advance(7);
        fetched.reject(fetchError);
        await first;
        advance(13);
        const bodyError = new Error("body interrupted");
        const second = expect(env.fetchImpl("https://embedding.test/embeddings")).rejects.toBe(bodyError);
        await reading.promise;
        advance(11);
        body.reject(bodyError);
        await second;
        advance(19);
        expect(timing.finish()).toEqual({
            spans: [{ stage: null, at: 0, ms: 50, meters: { embeddings: { ms: 18, calls: 2 } } }],
            dropped: 0,
        });
    });

    it("returns the deps themselves for a job without a meter", () => {
        const { deps } = services();
        expect(meteredDeps(deps, {})).toBe(deps);
    });

    it("meters every script worker and token counter call and passes the rest through", async () => {
        const { deps, scriptWorkers, tokens } = services();
        const { log, meter: report } = meter();
        const metered = meteredDeps(deps, { meter: report });
        expect(metered.rootDir).toBe("/root");
        expect(metered.scriptWorkers.createBudget()).toBe("budget");
        expect(log).toEqual([]);
        const calls: [string, () => Promise<unknown>, ReturnType<typeof vi.fn>][] = [
            ["scripts", () => metered.scriptWorkers.runLua({} as never), scriptWorkers.runLua],
            ["scripts", () => metered.scriptWorkers.runScripts({} as never, {} as never), scriptWorkers.runScripts],
            ["scripts", () => metered.scriptWorkers.regex({} as never), scriptWorkers.regex],
            ["tokens", () => metered.tokens.count("a", {} as never), tokens.count],
            ["tokens", () => metered.tokens.countLocal("a", {} as never), tokens.countLocal],
            ["tokens", () => metered.tokens.encode("a", {} as never), tokens.encode],
        ];
        for (const [name, call, service] of calls) {
            log.length = 0;
            const pending = call();
            expect(log).toEqual([`+${name}`]);
            expect(pending).toBe(service.mock.results[0].value);
            await pending;
            expect(log).toEqual([`+${name}`, `-${name}`]);
        }
        expect(tokens.count).toHaveBeenCalledWith("a", {});
    });

    it("ends the call of a rejected promise and of a synchronous throw, and hands both to the caller", async () => {
        const { deps, scriptWorkers, tokens } = services();
        const { log, meter: report } = meter();
        const metered = meteredDeps(deps, { meter: report });
        tokens.count.mockRejectedValueOnce(new Error("no tokenizer"));
        await expect(metered.tokens.count("a", {} as never)).rejects.toThrow("no tokenizer");
        scriptWorkers.regex.mockImplementationOnce(() => {
            throw new Error("disposed");
        });
        expect(() => metered.scriptWorkers.regex({} as never)).toThrow("disposed");
        expect(log).toEqual(["+tokens", "-tokens", "+scripts", "-scripts"]);
    });
});
