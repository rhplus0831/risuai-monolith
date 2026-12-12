/**
 * Polls `condition` (awaited when it returns a promise) every `stepMs` until it holds. Without
 * `timeoutMs` there is no polling deadline of its own: the test's Vitest timeout reports a condition
 * that never holds as a failure. The Node test scope in `vitest.setup.ts` stops polling on
 * cancellation. A slow-tier cap yields one event-loop turn (`setImmediate`) and re-checks before throwing.
 */
export function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs?: number, stepMs = 10) {
    const signal: AbortSignal | undefined = Reflect.get(globalThis, Symbol.for("risu.test.pollSignal"))?.();
    return pollUntil(condition, timeoutMs, stepMs, signal);
}

/** Reject promptly even during an outstanding I/O read. A late predicate must start no more work. */
export async function pollUntil(
    condition: () => boolean | Promise<boolean>,
    timeoutMs: number | undefined,
    stepMs: number,
    signal?: AbortSignal,
) {
    const deadline = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs;
    let cancelTick: (() => void) | undefined;
    async function poll() {
        let last = false;
        for (;;) {
            signal?.throwIfAborted();
            if (await condition()) return;
            signal?.throwIfAborted();
            if (last) throw new Error("waitFor: condition not met in time");
            last = Date.now() > deadline;
            await new Promise<void>((resolve) => {
                // Pair each handle with its own clock even if the fixture restores real timers.
                if (last) {
                    const clear = clearImmediate;
                    const id = setImmediate(resolve);
                    cancelTick = () => clear(id);
                } else {
                    const clear = clearTimeout;
                    const id = setTimeout(resolve, stepMs);
                    cancelTick = () => clear(id);
                }
            });
            cancelTick = undefined;
        }
    }

    if (!signal) return poll();
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
        abort = () => {
            cancelTick?.();
            reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
    });
    try {
        await Promise.race([poll(), cancelled]);
    } finally {
        signal.removeEventListener("abort", abort);
    }
}
