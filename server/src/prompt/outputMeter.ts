import type { GenerationProgressEntry } from "../../../shared/events.ts";
import { logEvent } from "../diagnostics/log.ts";

/** Fixed interval between periodic local output measurements. */
export const OUTPUT_COUNT_INTERVAL_MS = 1000;

/** Sliding window used for the server-reported recent output rate. */
export const OUTPUT_RATE_WINDOW_MS = 5000;

type RateSample = { tokens: number; at: number };

/**
 * Counts cumulative raw reply snapshots without blocking their delivery. The first non-empty text
 * starts an immediate count (without a rate) and a fixed 1-second measurement cadence. Each tick
 * counts only new suffixes (or replaces the total on a rewrite), skips tokenization while text is
 * unchanged, and reports both the cumulative count and the recent 5-second sliding-window rate so
 * stalled streams decay toward zero and every tab sees the same rate. Stopping discards pending
 * work and late results.
 */
export function createOutputMeter(options: {
    count: (text: string) => Promise<number>;
    report: (output: NonNullable<GenerationProgressEntry["output"]>) => void | Promise<void>;
    now?: () => number;
    log?: (error: unknown) => void;
    setTimeout?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
    clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
    const now = options.now ?? Date.now;
    const log = options.log ?? ((error: unknown) => logEvent("generation.outputCount", {}, error));
    const schedule = options.setTimeout ?? setTimeout;
    const cancel = options.clearTimeout ?? clearTimeout;
    let newest = "";
    let counted = "";
    let tokens = 0;
    let since: number | undefined;
    let nextTickAt: number | undefined;
    let history: RateSample[] = [];
    let inFlight = false;
    let stopped = false;
    let logged = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function logOnce(error: unknown) {
        if (logged) return;
        logged = true;
        try {
            log(error);
        } catch {}
    }

    function clearTimer() {
        const pending = timer;
        timer = null;
        if (pending !== null) cancel(pending);
    }

    function stop() {
        stopped = true;
        try {
            clearTimer();
        } catch (error) {
            logOnce(error);
        }
    }

    function fail(error: unknown) {
        stop();
        logOnce(error);
    }

    function recordRate(nextTokens: number, sampleAt: number): number | undefined {
        history.push({ tokens: nextTokens, at: sampleAt });
        const cutoff = sampleAt - OUTPUT_RATE_WINDOW_MS;
        let startIndex = 0;
        while (startIndex + 1 < history.length && history[startIndex + 1].at <= cutoff) {
            startIndex += 1;
        }
        if (startIndex > 0) {
            history.splice(0, startIndex);
        }
        const anchor = history[0];
        const duration = sampleAt - anchor.at;
        return duration > 0 ? Math.max(0, nextTokens - anchor.tokens) / (duration / 1000) : undefined;
    }

    function advanceNextTick(sampleAt: number) {
        if (nextTickAt === undefined) {
            nextTickAt = sampleAt + OUTPUT_COUNT_INTERVAL_MS;
            return;
        }
        if (sampleAt >= nextTickAt) {
            const missed = Math.floor((sampleAt - nextTickAt) / OUTPUT_COUNT_INTERVAL_MS) + 1;
            nextTickAt += missed * OUTPUT_COUNT_INTERVAL_MS;
        }
    }

    function scheduleNext() {
        if (stopped || inFlight || nextTickAt === undefined) return;
        const delay = nextTickAt - now();
        if (delay <= 0) {
            runTick();
            return;
        }
        if (timer === null) {
            timer = schedule(() => {
                timer = null;
                runTick();
            }, delay);
            (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
        }
    }

    async function measure(text: string, sampleAt: number, includeRate: boolean) {
        try {
            if (text !== counted) {
                const extendsCounted = text.startsWith(counted);
                const suffix = extendsCounted ? text.slice(counted.length) : text;
                const base = extendsCounted ? tokens : 0;
                const count = await options.count(suffix);
                if (stopped) return;
                tokens = base + count;
                counted = text;
            }
            const rate = includeRate ? recordRate(tokens, sampleAt) : undefined;
            await options.report({
                tokens,
                since: since!,
                at: sampleAt,
                ...(rate !== undefined ? { rate } : {}),
            });
        } catch (error) {
            fail(error);
        } finally {
            inFlight = false;
            scheduleNext();
        }
    }

    function runTick() {
        try {
            if (stopped || inFlight || since === undefined) return;
            clearTimer();
            const sampleAt = now();
            advanceNextTick(sampleAt);
            inFlight = true;
            void measure(newest, sampleAt, true);
        } catch (error) {
            fail(error);
        }
    }

    return {
        note(raw: string) {
            try {
                if (stopped) return;
                newest = raw;
                if (since === undefined) {
                    if (raw.length === 0) return;
                    const start = now();
                    since = start;
                    history = [{ tokens: 0, at: start }];
                    nextTickAt = start + OUTPUT_COUNT_INTERVAL_MS;
                    inFlight = true;
                    void measure(raw, start, false);
                }
            } catch (error) {
                fail(error);
            }
        },
        stop,
    };
}
