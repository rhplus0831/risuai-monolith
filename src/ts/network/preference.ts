import { writable, type Writable } from "svelte/store";

/**
 * A device-local preference: a boolean or a string kept in `localStorage` under `key` as JSON, which
 * follows `storage` events, so the tabs of one origin in one browser profile share the value. A
 * stored value of another type, or one that does not parse, reads as `fallback`; `resetOnLoad` can
 * discard a stored value at load. This module imports nothing else, so any module can read a
 * preference at load without an import cycle.
 */
export function preference<T extends boolean | string>(
    key: string,
    fallback: T,
    resetOnLoad?: (stored: T) => boolean,
): Writable<T> {
    const read = (): T => {
        try {
            const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
            return typeof value === typeof fallback ? (value as T) : fallback;
        } catch {
            return fallback;
        }
    };
    const stored = read();
    const store = writable(resetOnLoad?.(stored) ? fallback : stored);
    let fromStorage = false;
    store.subscribe((value) => {
        if (fromStorage) return;
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {}
    });
    if (typeof window !== "undefined") {
        window.addEventListener("storage", (event) => {
            if (event.key !== key && event.key !== null) return;
            fromStorage = true;
            try {
                store.set(read());
            } finally {
                fromStorage = false;
            }
        });
    }
    return store;
}
