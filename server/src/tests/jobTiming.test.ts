// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { REQUEST_HISTORY_JOB_SPANS } from "../../../shared/requestHistory.ts";
import { createJobTiming, meteredDeps } from "../jobs/jobTiming.ts";
import type { GenerationRunnerDeps } from "../jobs/runSetup.ts";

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
