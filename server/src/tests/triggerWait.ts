import { onTestFinished, vi } from "vitest";

/** Hold both the trigger sleep and the job's abort grace period until cancellation is observed. */
export function observeTriggerWait(seconds: number) {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    const schedule = globalThis.setTimeout;
    let entered!: (timer: ReturnType<typeof setTimeout>) => void;
    const armed = new Promise<ReturnType<typeof setTimeout>>((resolve) => (entered = resolve));
    const scheduled = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        fn: (...args: unknown[]) => void,
        ms?: number,
        ...args: unknown[]
    ) => {
        const timer = schedule(fn, ms, ...args);
        if (ms === seconds * 1000) entered(timer);
        return timer;
    }) as typeof setTimeout);
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    onTestFinished(() => {
        scheduled.mockRestore();
        cleared.mockRestore();
        vi.useRealTimers();
    });
    return { armed, cleared };
}
