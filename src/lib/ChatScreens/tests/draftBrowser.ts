import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, vi } from "vitest";
import { createFakeLockManager } from "src/ts/storage/tests/fakeLockManager";

/** Reloads keep the previous page's IndexedDB and Web Locks, but start a new clock at its last time. */
export function setDraftClock(now: number) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(now);
}

export function installDraftBrowser(now: number) {
    setDraftClock(now);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
}

/** Suites that keep their module graph would otherwise reuse the first test's closed page journal. */
export function installScreenJournal(drafts: typeof import("src/ts/storage/draftJournal")) {
    installDraftBrowser(2000);
    vi.spyOn(drafts, "pageDraftJournal").mockReturnValue(drafts.createDraftJournal());
    return drafts.pageDraftJournal();
}

/** Observe rejection immediately, then propagate the original outcome once timer-driven I/O settles. */
export async function driveDraftIO<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const finish = () => {
        done = true;
    };
    void promise.then(finish, finish);
    for (let step = 0; !done && step < 2000; step++) await vi.advanceTimersByTimeAsync(1);
    expect(done, "I/O completed under the controlled clock").toBe(true);
    return promise;
}

/** Unmount and close the page's journal before restoring the browser, even after a failed setup. */
export function afterDraftBrowser(cleanup: () => Promise<void>) {
    afterEach(async () => {
        try {
            await cleanup();
        } finally {
            if (vi.isFakeTimers()) vi.clearAllTimers();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        }
    });
}
