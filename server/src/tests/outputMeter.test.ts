// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOutputMeter, OUTPUT_COUNT_INTERVAL_MS, OUTPUT_RATE_WINDOW_MS } from "../prompt/outputMeter.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe("local output metering", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(10_000);
    });
    afterEach(() => vi.useRealTimers());

    function setup(count = vi.fn(async (text: string) => text.length)) {
        const report = vi.fn();
        const log = vi.fn();
        const meter = createOutputMeter({ count, report, log, now: Date.now, setTimeout, clearTimeout });
        return { meter, count, report, log };
    }

    it("counts the first chunk immediately without a rate, then measures on a fixed 1 s cadence", async () => {
        const { meter, count, report } = setup();
        expect(OUTPUT_COUNT_INTERVAL_MS).toBe(1000);
        expect(OUTPUT_RATE_WINDOW_MS).toBe(5000);
        try {
            meter.note("");
            await vi.advanceTimersByTimeAsync(1000);
            expect(count).not.toHaveBeenCalled();
            expect(report).not.toHaveBeenCalled();

            meter.note("ab");
            await vi.advanceTimersByTimeAsync(200);
            meter.note("abc");
            await vi.advanceTimersByTimeAsync(200);
            meter.note("abcde");
            await vi.advanceTimersByTimeAsync(599);
            expect(count.mock.calls).toEqual([["ab"]]);
            expect(report.mock.calls).toEqual([[{ tokens: 2, since: 11_000, at: 11_000 }]]);

            await vi.advanceTimersByTimeAsync(1);
            expect(count.mock.calls).toEqual([["ab"], ["cde"]]);
            expect(report.mock.calls).toEqual([
                [{ tokens: 2, since: 11_000, at: 11_000 }],
                [{ tokens: 5, since: 11_000, at: 12_000, rate: 5 }],
            ]);

            meter.note("x");
            await vi.advanceTimersByTimeAsync(1000);
            expect(count.mock.calls).toEqual([["ab"], ["cde"], ["x"]]);
            expect(report.mock.calls.at(-1)).toEqual([{ tokens: 1, since: 11_000, at: 13_000, rate: 0.5 }]);
        } finally {
            meter.stop();
        }
    });

    it("decays the 5 s sliding-window rate toward zero during a stall without re-counting, then recovers cleanly", async () => {
        const { meter, count, report } = setup();
        try {
            // 10 tokens/s for 6 seconds -> total 60 tokens at t=16_000.
            let text = "a".repeat(2);
            meter.note(text);
            for (let sec = 1; sec <= 6; sec += 1) {
                text = "a".repeat(sec * 10);
                meter.note(text);
                await vi.advanceTimersByTimeAsync(1000);
            }
            expect(report.mock.calls.at(-1)).toEqual([{ tokens: 60, since: 10_000, at: 16_000, rate: 10 }]);
            const countCallsBeforeStall = count.mock.calls.length;

            // Stall for 5 seconds: rate steps down 8 -> 6 -> 4 -> 2 -> 0 without invoking count again.
            const stalledRates: number[] = [];
            for (let sec = 1; sec <= 5; sec += 1) {
                await vi.advanceTimersByTimeAsync(1000);
                stalledRates.push(report.mock.calls.at(-1)![0].rate);
            }
            expect(count.mock.calls.length).toBe(countCallsBeforeStall);
            expect(stalledRates).toEqual([8, 6, 4, 2, 0]);
            expect(report.mock.calls.at(-1)).toEqual([{ tokens: 60, since: 10_000, at: 21_000, rate: 0 }]);

            // Resume with 10 new tokens: 5 s window reflects 10 / 5 s = 2, not lifetime average.
            meter.note("a".repeat(70));
            await vi.advanceTimersByTimeAsync(1000);
            expect(report.mock.calls.at(-1)).toEqual([{ tokens: 70, since: 10_000, at: 22_000, rate: 2 }]);
        } finally {
            meter.stop();
        }
    });

    it("stamps at snapshot time, waits for an in-flight count, and catches up overdue ticks", async () => {
        const first = deferred<number>();
        const { meter, count, report } = setup(
            vi.fn(async (text: string) => text.length).mockImplementationOnce(() => first.promise),
        );
        try {
            meter.note("ab");
            await vi.advanceTimersByTimeAsync(100);
            meter.note("abc");
            await vi.advanceTimersByTimeAsync(1100);
            meter.note("abcde");
            expect(count.mock.calls).toEqual([["ab"]]);
            expect(report).not.toHaveBeenCalled();

            // First count completes at 11_200 (> 11_000 tick): keeps its 10_000 snapshot timestamp and runs overdue tick.
            first.resolve(2);
            await vi.advanceTimersByTimeAsync(0);
            expect(count.mock.calls).toEqual([["ab"], ["cde"]]);
            expect(report.mock.calls).toEqual([
                [{ tokens: 2, since: 10_000, at: 10_000 }],
                [{ tokens: 5, since: 10_000, at: 11_200, rate: 5 / 1.2 }],
            ]);

            // Next tick aligns to 12_000 (800 ms later), not a burst of missed ticks.
            await vi.advanceTimersByTimeAsync(799);
            expect(report).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(report).toHaveBeenCalledTimes(3);
            expect(report.mock.calls.at(-1)).toEqual([{ tokens: 5, since: 10_000, at: 12_000, rate: 2.5 }]);
        } finally {
            first.resolve(2);
            meter.stop();
        }
    });

    it.each(["throws", "rejects"] as const)(
        "logs once and stops without escaping when counting %s",
        async (failure) => {
            const error = new Error("tokenizer unavailable");
            const count = vi.fn((_text: string): Promise<number> => {
                if (failure === "throws") throw error;
                return Promise.reject(error);
            });
            const { meter, report, log } = setup(count);
            await expect(Promise.resolve().then(() => meter.note("abc"))).resolves.toBeUndefined();
            await vi.advanceTimersByTimeAsync(500);
            meter.note("abcdef");
            await vi.advanceTimersByTimeAsync(1000);
            expect(count).toHaveBeenCalledTimes(1);
            expect(log.mock.calls).toEqual([[error]]);
            expect(report).not.toHaveBeenCalled();
            meter.stop();
        },
    );

    it("discards a scheduled count and a result still in flight when stopped", async () => {
        const pending = setup();
        const unresolved = deferred<number>();
        const active = setup(vi.fn((_text: string) => unresolved.promise));
        pending.meter.note("ab");
        active.meter.note("ab");
        await vi.advanceTimersByTimeAsync(100);
        pending.meter.note("abc");
        active.meter.note("abc");
        pending.meter.stop();
        active.meter.stop();
        unresolved.resolve(2);
        pending.meter.note("abcd");
        active.meter.note("abcd");
        await vi.advanceTimersByTimeAsync(1000);
        expect(pending.count.mock.calls).toEqual([["ab"]]);
        expect(active.count.mock.calls).toEqual([["ab"]]);
        expect(pending.report.mock.calls).toEqual([[{ tokens: 2, since: 10_000, at: 10_000 }]]);
        expect(active.report).not.toHaveBeenCalled();
    });
});
