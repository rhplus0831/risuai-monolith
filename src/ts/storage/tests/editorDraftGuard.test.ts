import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeLockManager } from "./fakeLockManager";

// Text typed into an editor outlives its page: a hidden page files it in the browser's journal, the next start lists
// it among the recovered changes, and a saved, cancelled or discarded text never comes back. A fresh module graph is
// a page; the tab keeps its session storage, and only a page that is gone gives up its owner lock.

async function openPage() {
    vi.resetModules();
    const { pageDraftJournal } = await import("../draftJournal");
    const journal = pageDraftJournal();
    expect(await journal.start()).toBe(true);
    const drafts = await import("../../gui/editorDrafts.svelte");
    const { guardEditorDrafts, storeEditorDrafts } = await import("../editorDraftGuard.svelte");
    const holds = { count: 0 };
    const stop = guardEditorDrafts(() => {
        holds.count++;
        return () => void holds.count--;
    });
    const page = {
        drafts,
        journal,
        storeEditorDrafts,
        /** The warning the page would show now, once running writes are done. */
        async warns() {
            await journal.listDrafts();
            flushSync();
            return holds.count > 0;
        },
        async close() {
            stop();
            await journal.close();
        },
        /** What Recovered changes offers here. */
        async listed() {
            return (await journal.listDrafts()).map((entry) =>
                entry.scope === "composer" ? [entry.value.editor, entry.value.input] : entry,
            );
        },
        /** A draft of an editor that opened on "saved", with the person's text. */
        type(text: unknown, over: object = {}) {
            const id = drafts.createEditorDraft({ label: "Note", base: "saved", value: "saved", ...over });
            drafts.updateEditorDraft(id, text);
            flushSync();
            return id;
        },
    };
    closing.push(page.close);
    return page;
}
const closing: (() => Promise<void>)[] = [];

/** The browser throws the page away, and the tab starts again. */
async function reopen(page: { close(): Promise<void> }) {
    await page.close();
    return openPage();
}

function setVisibility(state: DocumentVisibilityState) {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const locks = createFakeLockManager();
    vi.spyOn(navigator, "locks", "get").mockReturnValue(locks);
});
afterEach(async () => {
    for (const close of closing.splice(0)) await close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("text of an open editor when its page is thrown away", () => {
    it("lists text and form values after the next start, and nothing while the editor's page is there", async () => {
        const page = await openPage();
        page.type("typed text");
        page.type({ title: "typed title" }, { label: "Form", base: { title: "" }, value: { title: "" } });
        setVisibility("hidden");
        expect(await page.listed()).toEqual([]);

        const next = await reopen(page);
        expect((await next.listed()).toSorted()).toEqual([
            ["Form", '{\n  "title": "typed title"\n}'],
            ["Note", "typed text"],
        ]);
    });

    it("lists the text in another tab only once the editor's tab is gone", async () => {
        const page = await openPage();
        page.type("typed text");
        window.dispatchEvent(new Event("pagehide"));
        sessionStorage.clear();
        const other = await openPage();
        expect(await other.listed()).toEqual([]);

        await page.close();
        expect(await other.listed()).toEqual([["Note", "typed text"]]);
        const [entry] = await other.journal.listDrafts();
        expect(await other.journal.removeDraft(entry.id)).toBe(true);
        expect(await other.listed()).toEqual([]);
    });

    it("lists the text in each of two listings that run at the same time", async () => {
        // Between the processes of a browser every message to a lock and back takes a task of its own.
        const locks = createFakeLockManager();
        const task = () => new Promise<void>((resolve) => setTimeout(resolve));
        const request = async (name: string, options: LockOptions, granted: LockGrantedCallback<unknown>) => {
            await task();
            return locks.request(name, options, async (lock) => {
                await task();
                return granted(lock);
            });
        };
        const remote = { request, query: locks.query } as unknown as LockManager;
        vi.spyOn(navigator, "locks", "get").mockReturnValue(remote);
        const page = await openPage();
        page.type("typed text");
        setVisibility("hidden");
        await page.warns();
        await page.close();
        sessionStorage.clear();
        const other = await openPage();
        const listings = await Promise.all([other.listed(), other.listed()]);
        expect(listings).toEqual([[["Note", "typed text"]], [["Note", "typed text"]]]);
    });

    it("files what an IME commits after the page was hidden", async () => {
        const page = await openPage();
        const id = page.type("안녕하세");
        setVisibility("hidden");
        page.drafts.updateEditorDraft(id, "안녕하세요");
        flushSync();
        expect(await (await reopen(page)).listed()).toEqual([["Note", "안녕하세요"]]);
    });

    it.each(["saved", "discarded", "typed back"] as const)("never lists a text that was %s", async (end) => {
        const page = await openPage();
        const id = page.type("typed text");
        setVisibility("hidden");
        setVisibility("visible");
        // The write is still running.
        if (end === "saved") page.drafts.savedEditorDraft(page.drafts.submitEditorDraft(id));
        else if (end === "discarded") page.drafts.discardEditorDraft(id);
        else page.drafts.updateEditorDraft(id, "saved");
        flushSync();
        expect(await (await reopen(page)).listed()).toEqual([]);
    });

    it("does not list an older text of a field that was emptied since", async () => {
        const page = await openPage();
        const id = page.type("typed text");
        setVisibility("hidden");
        setVisibility("visible");
        page.drafts.updateEditorDraft(id, "");
        flushSync();
        expect(await page.warns()).toBe(true);
        setVisibility("hidden");
        expect(await (await reopen(page)).listed()).toEqual([]);
    });

    it("tries again at the next hide to drop the row of a discarded text", async () => {
        const page = await openPage();
        const id = page.type("typed text");
        setVisibility("hidden");
        setVisibility("visible");
        expect(await page.warns()).toBe(false);
        const put = vi.spyOn(page.journal, "putEditorText").mockResolvedValueOnce("failed");
        page.drafts.discardEditorDraft(id);
        flushSync();
        expect(put).toHaveBeenCalledOnce();
        await page.warns();
        setVisibility("hidden");
        expect(await (await reopen(page)).listed()).toEqual([]);
    });
});

describe("the question before the page closes", () => {
    it("ends once the text is stored and comes back with the next change", async () => {
        const page = await openPage();
        const id = page.type("typed text");
        expect(await page.warns()).toBe(true);
        setVisibility("hidden");
        setVisibility("visible");
        expect(await page.warns()).toBe(false);
        page.drafts.updateEditorDraft(id, "typed text, longer");
        flushSync();
        expect(await page.warns()).toBe(true);
    });

    it("stays for text that may hold a key, which never reaches the journal", async () => {
        const page = await openPage();
        const put = vi.spyOn(page.journal, "putEditorText");
        page.type("key-for-a", { mayHoldKey: true });
        setVisibility("hidden");
        setVisibility("visible");
        expect(await page.warns()).toBe(true);
        expect(put).not.toHaveBeenCalled();
    });

    it("stays while the browser stores nothing", async () => {
        const page = await openPage();
        await page.journal.close();
        page.type("typed text");
        await page.storeEditorDrafts();
        expect(await page.warns()).toBe(true);
    });
});
