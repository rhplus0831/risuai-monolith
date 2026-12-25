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

const warns = () => {
    flushSync();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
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
