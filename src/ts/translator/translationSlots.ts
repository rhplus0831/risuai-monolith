/** FIFO permits for one class of translation work. Abort withdraws only a queued acquisition. */
export function createTranslationSlots(limit: number) {
    let active = 0;
    const waiters = new Set<() => void>();

    function release() {
        const next = waiters.values().next().value;
        if (next) next();
        else active -= 1;
    }

    return (signal: AbortSignal): Promise<() => void> => {
        signal.throwIfAborted();
        if (active < limit) {
            active += 1;
            return Promise.resolve(release);
        }
        return new Promise((resolve, reject) => {
            const grant = () => {
                waiters.delete(grant);
                signal.removeEventListener("abort", onAbort);
                resolve(release);
            };
            const onAbort = () => {
                if (waiters.delete(grant)) reject(signal.reason);
            };
            waiters.add(grant);
            signal.addEventListener("abort", onAbort, { once: true });
        });
    };
}
