/** How long a translation stays busy before it shows: cache hits and cache-only probes settle sooner. */
export const TRANSLATION_BUSY_DELAY_MS = 300;

/**
 * Follows a busy flag for an indicator: `current` is the time (`Date.now()`) the flag turned on, but
 * only once it has stayed on for `delayMs`, and null otherwise, so a brief flip shows nothing. Creates
 * an effect: call it while a component initializes.
 */
export function delayedBusySince(busy: () => boolean, delayMs = TRANSLATION_BUSY_DELAY_MS) {
    let since = $state<number | null>(null);
    $effect(() => {
        if (!busy()) return;
        const startedAt = Date.now();
        const timer = setTimeout(() => {
            since = startedAt;
        }, delayMs);
        return () => {
            clearTimeout(timer);
            since = null;
        };
    });
    return {
        get current() {
            return since;
        },
    };
}
