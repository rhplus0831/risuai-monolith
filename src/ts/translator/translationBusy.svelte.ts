import { SvelteMap } from "svelte/reactivity";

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

/** An active rendered-path message translation reported by a mounted `Chat` row once past the busy delay. */
export interface RenderedTranslationEntry {
    id: string;
    characterId: string | null;
    chatId: string | null;
    messageId: string | null;
    /** Tab-clock time (`Date.now()`) the translation started. */
    startedAt: number;
}

const renderedTranslations = new SvelteMap<string, RenderedTranslationEntry>();
let nextRenderedId = 0;

/** Allocates a unique id for a row's rendered-path translation indicator entry. */
export function createRenderedTranslationId(): string {
    nextRenderedId += 1;
    return `rendered-${nextRenderedId}`;
}

/** Registers an active rendered-path translation and returns a cleanup callback. */
export function registerRenderedTranslation(entry: RenderedTranslationEntry): () => void {
    renderedTranslations.set(entry.id, entry);
    return () => {
        if (renderedTranslations.get(entry.id) === entry) {
            renderedTranslations.delete(entry.id);
        }
    };
}

/** Every active rendered-path message translation that has passed the busy delay. Tracked. */
export function runningRenderedTranslations(): RenderedTranslationEntry[] {
    return [...renderedTranslations.values()];
}

/** Clears every registered rendered-path translation. */
export function resetRenderedTranslations(): void {
    renderedTranslations.clear();
}
