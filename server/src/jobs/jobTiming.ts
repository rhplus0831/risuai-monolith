import type { GenerationStage } from "../../../shared/jobs.ts";
import {
    REQUEST_HISTORY_JOB_METERS,
    REQUEST_HISTORY_JOB_SPANS,
    type RequestHistoryJobMeter,
    type RequestHistoryJobSpan,
    type RequestHistoryJobTiming,
} from "../../../shared/requestHistory.ts";
import type { RunningJob } from "./generationJobs.ts";
import type { GenerationRunnerDeps } from "./runSetup.ts";

/**
 * Where one job's time went, for its request history row (`RequestHistoryJob.timing`): a span per
 * presentation stage in order, opened by the registry at each stage change, and inside each span
 * the meters the runner reports (`meteredDeps`).
 *
 * The first span has no stage: it runs from the job's admission to its first stage, so a kind that
 * reports no stage is one span. A meter counts the time at least one of its calls was outstanding,
 * so overlapping calls count once; a call that crosses a stage change gives each span its part of
 * the time and counts as a call of the span it ended in. After `REQUEST_HISTORY_JOB_SPANS` spans a
 * stage change is only counted, and the time and calls after it are in no span.
 *
 * `finish` closes the timing once: a later stage, call, or end of a call changes nothing.
 */
export type JobTiming = {
    stage(stage: GenerationStage): void;
    /** Starts one call of `meter`; the returned function ends it (once). */
    enter(meter: RequestHistoryJobMeter): () => void;
    finish(): RequestHistoryJobTiming;
};

/** `clock` is monotonic milliseconds (`performance.now`): the timing reads only its differences. */
export function createJobTiming(clock: () => number): JobTiming {
    type Open = { stage: GenerationStage | null; at: number; meters: Record<RequestHistoryJobMeter, Tally> };
    type Tally = { ms: number; calls: number };
    const tallies = () =>
        Object.fromEntries(REQUEST_HISTORY_JOB_METERS.map((name) => [name, { ms: 0, calls: 0 }])) as Record<
            RequestHistoryJobMeter,
            Tally
        >;
    const origin = clock();
    const spans: RequestHistoryJobSpan[] = [];
    /** Per meter: its outstanding calls, and when the stretch being counted began. */
    const active = Object.fromEntries(
        REQUEST_HISTORY_JOB_METERS.map((name) => [name, { calls: 0, since: 0 }]),
    ) as Record<RequestHistoryJobMeter, { calls: number; since: number }>;
    let open: Open | null = { stage: null, at: origin, meters: tallies() };
    let dropped = 0;
    let finished: RequestHistoryJobTiming | null = null;

    /** Ends the open span at `now`, giving it the outstanding calls' time so far. */
    function close(now: number): void {
        if (!open) {
            return;
        }
        const meters: RequestHistoryJobSpan["meters"] = {};
        for (const name of REQUEST_HISTORY_JOB_METERS) {
            const tally = open.meters[name];
            if (active[name].calls > 0) {
                tally.ms += now - active[name].since;
                active[name].since = now;
            }
            if (tally.ms > 0 || tally.calls > 0) {
                meters[name] = { ms: Math.round(tally.ms), calls: tally.calls };
            }
        }
        spans.push({
            stage: open.stage,
            at: Math.round(open.at - origin),
            ms: Math.round(now - open.at),
            ...(Object.keys(meters).length > 0 ? { meters } : {}),
        });
        open = null;
    }

    return {
        stage(stage) {
            if (finished) {
                return;
            }
            const now = clock();
            close(now);
            if (spans.length >= REQUEST_HISTORY_JOB_SPANS) {
                dropped++;
                return;
            }
            open = { stage, at: now, meters: tallies() };
        },
        enter(meter) {
            if (finished) {
                return () => {};
            }
            const state = active[meter];
            if (state.calls++ === 0) {
                state.since = clock();
            }
            let left = false;
            return () => {
                if (left) {
                    return;
                }
                left = true;
                state.calls--;
                if (finished || !open) {
                    return;
                }
                open.meters[meter].calls++;
                if (state.calls === 0) {
                    open.meters[meter].ms += clock() - state.since;
                }
            };
        },
        finish() {
            if (!finished) {
                close(clock());
                finished = { spans: [...spans], dropped };
            }
            return finished;
        },
    };
}

/**
 * `deps` with the job's metered services: every script worker call (`runLua`, `runScripts`, `regex`)
 * reports to the job's `scripts` meter and every token counter call (`count`, `countLocal`, `encode`)
 * to its `tokens` meter. The embedding env's remote requests and local Transformers calls report to
 * `embeddings`; this includes the env's legacy SupaMemory completions request, but not vector cache hits.
 * The calls return what the services return, the same promise included, except a remote embedding
 * fetch answers the original response after reading its body inside the meter. A job without a
 * meter (no request history behind the registry) gets `deps` as it is.
 */
export function meteredDeps(deps: GenerationRunnerDeps, job: Pick<RunningJob, "meter">): GenerationRunnerDeps {
    if (!job.meter) {
        return deps;
    }
    const enter = (name: RequestHistoryJobMeter) => job.meter!(name);
    const metered =
        <A extends unknown[], R>(name: RequestHistoryJobMeter, call: (...args: A) => Promise<R>) =>
        (...args: A): Promise<R> => {
            const leave = enter(name);
            let result: Promise<R>;
            try {
                result = call(...args);
            } catch (error) {
                leave();
                throw error;
            }
            // The caller keeps the service's own promise: a rejection reaches it there.
            result.then(leave, leave);
            return result;
        };
    const { scriptWorkers, tokens } = deps;
    return {
        ...deps,
        // Each call reads the service's method when it runs, as an unmetered call does.
        scriptWorkers: {
            ...scriptWorkers,
            runLua: metered("scripts", (...args: Parameters<typeof scriptWorkers.runLua>) =>
                scriptWorkers.runLua(...args),
            ),
            runScripts: metered("scripts", (...args: Parameters<typeof scriptWorkers.runScripts>) =>
                scriptWorkers.runScripts(...args),
            ),
            regex: metered("scripts", (...args: Parameters<typeof scriptWorkers.regex>) =>
                scriptWorkers.regex(...args),
            ),
        },
        tokens: {
            ...tokens,
            count: metered("tokens", (...args: Parameters<typeof tokens.count>) => tokens.count(...args)),
            countLocal: metered("tokens", (...args: Parameters<typeof tokens.countLocal>) =>
                tokens.countLocal(...args),
            ),
            encode: metered("tokens", (...args: Parameters<typeof tokens.encode>) => tokens.encode(...args)),
        },
        embeddings: {
            ...deps.embeddings,
            forJob: (arg) => {
                const env = deps.embeddings.forJob(arg);
                return {
                    ...env,
                    fetchImpl: (...args) => {
                        const leave = enter("embeddings");
                        let result: ReturnType<typeof env.fetchImpl>;
                        try {
                            result = env.fetchImpl(...args);
                        } catch (error) {
                            leave();
                            throw error;
                        }
                        return result.then(
                            async (response) => {
                                try {
                                    const text = await response.text();
                                    // Keep the response's status and decoded text exactly as received.
                                    Object.defineProperty(response, "text", {
                                        value: async () => text,
                                        configurable: true,
                                        writable: true,
                                    });
                                    return response;
                                } finally {
                                    leave();
                                }
                            },
                            (error) => {
                                leave();
                                throw error;
                            },
                        );
                    },
                    transformers: {
                        ...env.transformers,
                        runEmbedding: metered(
                            "embeddings",
                            (...args: Parameters<typeof env.transformers.runEmbedding>) =>
                                env.transformers.runEmbedding(...args),
                        ),
                    },
                };
            },
        },
    };
}
