/** Let one MCP caller stop waiting while a shared import, handshake or prompt continues. */
export function waitWithSignal<T>(work: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> {
    if (!signal) return work;
    return new Promise<T>((resolve, reject) => {
        const cleanup = () => signal.removeEventListener("abort", aborted);
        const aborted = () => {
            cleanup();
            onAbort?.();
            reject(signal.reason);
        };
        signal.addEventListener("abort", aborted, { once: true });
        if (signal.aborted) aborted();
        work.then(
            (value) => {
                cleanup();
                resolve(value);
            },
            (error) => {
                cleanup();
                reject(error);
            },
        );
    });
}
