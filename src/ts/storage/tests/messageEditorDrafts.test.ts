import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { flushSync } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeLockManager } from "./fakeLockManager";
import { bootMutations, mutationSync, refK, warmMutationGraph } from "./mutationStoresHarness";
import type { StoreBackedServer } from "./storeBackedServer";

// Text typed into an editor inside the chat (a message, its translation, one paragraph) against the page's real save
// adapter and journal: the question before the page closes, and what the next start offers.

const { server } = vi.hoisted(() => ({ server: { current: null as StoreBackedServer | null } }));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => server.current!.fetch(path, init),
    }),
);
vi.mock("../../alert", async () => (await import("../../tests/alertMock")).createAlertMock());

type Editors = typeof import("../messageEditorDrafts.svelte");
const paragraphs = "First paragraph\n\nSecond paragraph";
/** Opens the editor as its row does. */
const open = {
    message(editors: Editors) {
        const draft = editors.openMessageEditorDraft(refK, "a", "message", { text: "A", base: "A" });
        return { draft, close: () => editors.closeMessageEditorDraft(refK, "a", "message", draft) };
    },
    translation(editors: Editors) {
        const initial = { text: "Stored", base: JSON.stringify({ text: "Stored" }) };
        const draft = editors.openMessageEditorDraft(refK, "a", "translation", initial);
        return { draft, close: () => editors.closeMessageEditorDraft(refK, "a", "translation", draft) };
    },
    "cached translation": (editors: Editors) => editors.openCachedTranslationDraft(refK, "a", "key", null, "Cached"),
    paragraph: (editors: Editors) =>
        editors.openPartialEditorDraft(refK, "a", null, paragraphs, { start: 0, end: "First paragraph".length }),
};
const kinds = Object.keys(open) as (keyof typeof open)[];

/** A page of this tab. Its session storage and the browser's journal outlive it. */
async function boot() {
    vi.resetModules();
    const h = await bootMutations((fake) => {
        server.current = fake;
    });
    const journal = (await import("../draftJournal")).pageDraftJournal();
    expect(await journal.start()).toBe(true);
    const editors = await import("../messageEditorDrafts.svelte");
    const page = {
        ...h,
        journal,
        editors,
        async close() {
            h.sync.stopResourceSync();
            await journal.close();
            h.fake.close();
        },
        /** What Recovered changes offers here. */
        async listed() {
            return (await journal.listDrafts())
                .map((entry) => (entry.scope === "composer" ? [entry.value.editor, entry.value.input] : entry))
                .toSorted();
        },
    };
    closing.push(page.close);
    return page;
}
const closing: (() => Promise<void>)[] = [];

const browserAsks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};
const warns = () => {
    flushSync();
    return browserAsks();
};

beforeAll(() => warmMutationGraph(() => import("../messageEditorDrafts.svelte")), 60_000);
beforeEach(() => {
    sessionStorage.clear();
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("location", { reload: vi.fn() });
    const locks = createFakeLockManager();
    vi.spyOn(navigator, "locks", "get").mockReturnValue(locks);
});
afterEach(async () => {
    mutationSync.stopAll();
    for (const close of closing.splice(0)) await close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    server.current = null;
});

describe("text typed into an editor inside the chat", () => {
    it.each(kinds)("asks before the page closes only while the %s editor holds it unsaved", async (kind) => {
        const { editors } = await boot();
        const editor = open[kind](editors);
        expect(warns()).toBe(false);
        editor.draft.text = "Typed text";
        expect(warns()).toBe(true);
        // Cancel in the row: the text waits for the next Edit, but nothing asks for it.
        editor.draft.open = false;
        expect(warns()).toBe(false);
        editor.draft.open = true;
        expect(warns()).toBe(true);
        editor.close();
        expect(warns()).toBe(false);
    });

    it.each(kinds)("stays in the list of unsaved drafts once the message of the %s editor is gone", async (kind) => {
        const { editors, chat } = await boot();
        const { editorDrafts } = await import("../../gui/editorDrafts.svelte");
        const listed = () => editorDrafts.records.filter(({ state }) => state !== "editing").map(({ value }) => value);
        const editor = open[kind](editors);
        editor.draft.text = "Typed text";
        flushSync();
        expect(listed()).toEqual([]);
        chat.removeMessages(refK, ["a"]);
        expect(listed()).toEqual(["Typed text"]);
    });

    it.each(["was not changed", "was cancelled"])("is not listed once its message is gone when it %s", async (how) => {
        const { editors, chat } = await boot();
        const { editorDrafts } = await import("../../gui/editorDrafts.svelte");
        for (const kind of kinds) {
            const { draft } = open[kind](editors);
            if (how === "was cancelled") Object.assign(draft, { text: "Typed text", open: false });
        }
        flushSync();
        chat.removeMessages(refK, ["a"]);
        expect(editorDrafts.records).toEqual([]);
    });

    it.each(["cached translation", "paragraph"] as const)(
        "is in the list once the %s was left with it, until it is opened again",
        async (kind) => {
            const { editors } = await boot();
            const { editorDrafts } = await import("../../gui/editorDrafts.svelte");
            const listed = () =>
                editorDrafts.records.filter(({ state }) => state !== "editing").map(({ value }) => value);
            const left = open[kind](editors);
            left.setText("Typed text");
            left.release();
            expect(listed()).toEqual(["Typed text"]);
            expect(warns()).toBe(true);
            const again = open[kind](editors);
            expect(warns()).toBe(true);
            expect(again.draft.text).toBe("Typed text");
            expect(listed()).toEqual([]);
            again.setText("Typed text, longer");
            again.release();
            expect(listed()).toEqual(["Typed text, longer"]);
        },
    );

    it.each(["cached translation", "paragraph"] as const)(
        "does not come back into the %s after it was discarded in the list",
        async (kind) => {
            const { editors } = await boot();
            const { discardEditorDraft, editorDrafts } = await import("../../gui/editorDrafts.svelte");
            const left = open[kind](editors);
            const saved = left.draft.text;
            left.setText("Typed text");
            left.release();
            flushSync();
            discardEditorDraft(editorDrafts.records[0].id);
            flushSync();
            expect(open[kind](editors).draft.text).toBe(saved);
            expect(warns()).toBe(false);
        },
    );

    it("stays in the list when newer unsaved texts of the same message take its place", async () => {
        const { editors } = await boot();
        const { editorDrafts } = await import("../../gui/editorDrafts.svelte");
        const listed = () => editorDrafts.records.filter(({ state }) => state !== "editing").map(({ value }) => value);
        const cached = (index: number) => editors.openCachedTranslationDraft(refK, "a", `key-${index}`, null, "Cached");
        const typed = Array.from({ length: 9 }, (_, index) => `Typed ${index}`);
        for (const [index, text] of typed.entries()) {
            const editor = cached(index);
            editor.setText(text);
            editor.release();
        }
        flushSync();
        expect(listed()).toEqual(typed);
        expect([cached(0).draft.text, cached(8).draft.text]).toEqual(["Cached", "Typed 8"]);
        expect(listed()).toEqual(typed.slice(0, 8));
    });

    it("is listed after the next start when the phone dropped the page, unless it was saved or cancelled", async () => {
        const page = await boot();
        for (const kind of kinds) open[kind](page.editors).draft.text = `Typed ${kind}`;
        flushSync();
        window.dispatchEvent(new Event("pagehide"));
        page.editors.closeMessageEditorDraft(refK, "a", "translation");
        flushSync();
        await page.close();

        expect(await (await boot()).listed()).toEqual([
            ["Message · K", "Typed message"],
            ["Part of a message · K", "Typed paragraph"],
            ["Translation · K", "Typed cached translation"],
        ]);
    });
});

describe("a reload by this page's own restore or by the person's click", () => {
    /** Reloads as those do; whether the browser would ask at that moment. */
    async function reload() {
        const { reloadKeepingTexts } = await import("../editorDraftGuard.svelte");
        const asked: boolean[] = [];
        vi.mocked(location.reload).mockImplementation(() => void asked.push(browserAsks()));
        return { asked, reloaded: reloadKeepingTexts() };
    }

    it("needs no question by the browser, and the text is listed after the next start", async () => {
        const page = await boot();
        open.message(page.editors).draft.text = "Typed text";
        expect(warns()).toBe(true);
        const { asked, reloaded } = await reload();
        await reloaded;
        expect(asked).toEqual([false]);
        await page.close();
        expect(await (await boot()).listed()).toEqual([["Message · K", "Typed text"]]);
    });

    it("lets the browser ask when the text could not be stored within a second", async () => {
        const page = await boot();
        open.message(page.editors).draft.text = "Typed text";
        flushSync();
        vi.spyOn(page.journal, "putEditorText").mockReturnValue(new Promise(() => {}));
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const { asked, reloaded } = await reload();
            await vi.advanceTimersByTimeAsync(999);
            expect(asked).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            await reloaded;
            expect(asked).toEqual([true]);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("a restore elsewhere that reloads this page", () => {
    /** Another device restored a backup: the notice covers the page. Returns its OK. */
    async function restore() {
        const { alertTerminal } = await import("../../alert");
        const { epochMismatch } = await import("../resourceClient");
        let acknowledge!: () => void;
        vi.mocked(alertTerminal).mockImplementationOnce(() => new Promise<void>((resolve) => (acknowledge = resolve)));
        epochMismatch("restored-epoch");
        expect(alertTerminal).toHaveBeenCalledOnce();
        return acknowledge;
    }

    it("offers the text of the open editors after the reload, with what the IME commits as the notice opens", async () => {
        const page = await boot();
        const { popUpEditorStore, startPopupEditorSession } = await import("../../popupEditorSession.svelte");
        const { draft } = open.message(page.editors);
        draft.text = "안녕하세";
        startPopupEditorSession("Saved note", undefined, undefined, undefined, { label: "Note" });
        popUpEditorStore.value = "Typed note";
        flushSync();
        const reloaded = new Promise<void>((resolve) => vi.mocked(location.reload).mockImplementation(resolve));

        const acknowledge = await restore();
        draft.text = "안녕하세요";
        flushSync();
        acknowledge();
        await reloaded;
        await page.close();

        expect(await (await boot()).listed()).toEqual([
            ["Message · K", "안녕하세요"],
            ["Note", "Typed note"],
        ]);
    });

    it("reloads one second after OK when the text cannot be stored", async () => {
        const page = await boot();
        open.message(page.editors).draft.text = "Typed message";
        flushSync();
        vi.spyOn(page.journal, "putEditorText").mockReturnValue(new Promise(() => {}));
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            (await restore())();
            await vi.advanceTimersByTimeAsync(999);
            expect(location.reload).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(location.reload).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });
});
