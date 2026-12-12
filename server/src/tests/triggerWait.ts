import { onTestFinished, vi } from "vitest";

/** Hold both the trigger sleep and the job's abort grace period until cancellation is observed. */
export function observeTriggerWait(seconds: number) {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    const schedule = globalThis.setTimeout;
    let sleep: ReturnType<typeof setTimeout> | undefined;
    let entered!: () => void;
    const armed = new Promise<void>((resolve) => (entered = resolve));
    const scheduled = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        fn: (...args: unknown[]) => void,
        ms?: number,
        ...args: unknown[]
    ) => {
        const timer = schedule(fn, ms, ...args);
        if (ms === seconds * 1000) {
            sleep = timer;
            entered();
        }
        return timer;
    }) as typeof setTimeout);
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    const cancelled = () => sleep !== undefined && cleared.mock.calls.some(([timer]) => timer === sleep);
    onTestFinished(async () => {
        try {
            // A failed cancellation must still let the server drain its active job at teardown.
            if (sleep && !cancelled()) await vi.advanceTimersByTimeAsync(seconds * 1000);
        } finally {
            scheduled.mockRestore();
            cleared.mockRestore();
            vi.useRealTimers();
        }
    });
    return {
        entered: (run: Promise<unknown>) =>
            Promise.race([
                armed,
                run.then(() => {
                    throw new Error("The job ended before v2Wait");
                }),
            ]),
        cancelled,
    };
}
