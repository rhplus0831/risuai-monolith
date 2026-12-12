import { flushSync } from "svelte";
import { vi } from "vitest";

/** Reports controlled visibility changes for every mounted lazy preview. */
export class PreviewObserver {
    static live: PreviewObserver[] = [];
    observed: Element[] = [];
    options: IntersectionObserverInit | undefined;
    constructor(
        private callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
    ) {
        this.options = options;
        PreviewObserver.live.push(this);
    }
    observe(element: Element) {
        this.observed.push(element);
    }
    disconnect() {
        PreviewObserver.live = PreviewObserver.live.filter((observer) => observer !== this);
    }
    static install() {
        PreviewObserver.live = [];
        vi.stubGlobal("IntersectionObserver", PreviewObserver);
    }
    static report(isIntersecting: boolean) {
        for (const observer of [...PreviewObserver.live]) {
            const entries = observer.observed.map((target) => ({ target, isIntersecting }));
            observer.callback(
                entries as unknown as IntersectionObserverEntry[],
                observer as unknown as IntersectionObserver,
            );
        }
        flushSync();
    }
}
