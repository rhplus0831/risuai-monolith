import { IDBDatabase, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { expect, vi } from "vitest";
import { forgetCharacter } from "../../storage/chatStore.svelte";
import {
    composerKey,
    createDraftJournal,
    JOURNAL_DB_NAME,
    MAX_JOURNAL_TOTAL_BYTES,
    type ComposerEntry,
    type DraftJournal,
} from "../../storage/draftJournal";
import { createFakeLockManager } from "../../storage/tests/fakeLockManager";
import { createComposer } from "../composerDrafts.svelte";
import { createSendDrafts } from "../sendDraft";

export const a = "c\u0000a";
export const b = "c\u0000b";

export const T0 = 1_700_000_000_000;
export const HOUR = 60 * 60 * 1000;
export const checks = { landed: async () => false, inlayExists: async () => true };
export const snapshot = (composer: ReturnType<typeof createComposer>) => ({
    input: composer.input,
    translate: composer.translate,
    files: [...composer.files],
});

// Only fake time advances: fake-indexeddb's tasks and the journal's deadlines use this clock.
export async function drive<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const result = promise.finally(() => {
        done = true;
    });
    for (let step = 0; !done && step < 2000; step++) await vi.advanceTimersByTimeAsync(1);
    expect(done, "IndexedDB operation settled under the controlled clock").toBe(true);
    return result;
}
/** Lets writes and reads nobody waits for finish: IndexedDB needs turns of the real event loop. */
export async function settle() {
    for (let turn = 0; turn < 50; turn++) await vi.advanceTimersByTimeAsync(1);
}

export function openJournal(factory: IDBFactory): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const open = factory.open(JOURNAL_DB_NAME);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
}

/** Uses up the journal's size budget with one small row it cannot evict, so later writes are skipped. */
export async function fillJournal(factory: IDBFactory): Promise<void> {
    const db = await openJournal(factory);
    try {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("entries", "readwrite");
            tx.objectStore("entries").put({ format: 99, size: MAX_JOURNAL_TOTAL_BYTES }, "opaque");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function row(factory: IDBFactory, key: string): Promise<ComposerEntry | undefined> {
    const db = await openJournal(factory);
    try {
        return await new Promise((resolve, reject) => {
            const request = db.transaction("entries").objectStore("entries").get(composerKey(key));
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    } finally {
        db.close();
    }
}

/** The running test's browser storage and journal, which `startJournal` replaces before each test. */
export let factory: IDBFactory;
export let journal: DraftJournal;
export const mounted: ReturnType<typeof createComposer>[] = [];
/** Beside an earlier composer this is a reload or another tab: a lost page never runs `destroy()`. */
export function composer(retryIdFor?: NonNullable<Parameters<typeof createComposer>[0]>["retryIdFor"]) {
    const value = createComposer({ journal, retryIdFor });
    mounted.push(value);
    return value;
}
/** The composer and its send ids, connected as in `DefaultChatScreen.svelte`. */
export const ref = { chaId: "c", chatId: "a" };
export function screen() {
    const sends = createSendDrafts();
    const value = createComposer({
        journal,
        epoch: () => "epoch",
        adopt: (_, send) => sends.adopt(ref, send),
        clearRetry: sends.clearRetry,
        retryIdFor: (_, draft) => sends.retryIdFor(ref, draft),
    });
    mounted.push(value);
    return { value, sends };
}

/** Before each test: fake time, an empty browser storage and a journal that reads its time from `now`. */
export async function startJournal(now: () => number) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    factory = new IDBFactory();
    let ids = 0;
    journal = createDraftJournal({
        indexedDB: factory,
        locks: createFakeLockManager(),
        storage: () => sessionStorage,
        now,
        newId: () => `composer-test-${++ids}`,
        report: () => {},
    });
    expect(await drive(journal.start())).toBe(true);
}
/** Takes the browser storage away from the running test. */
export function withoutStorage() {
    journal = createDraftJournal({ indexedDB: null, report: () => {} });
}
export async function closeJournal() {
    for (const value of mounted.splice(0)) value.destroy();
    // The page keeps closed screens' text and unwritten sends: drop both before the next test.
    for (const id of ["c", "other"]) forgetCharacter(id, { discard: true });
    await drive(journal.removeComposersOf("c"));
    await drive(journal.close());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
}
