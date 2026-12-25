// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { reactiveProps } from "src/lib/UI/tests/reactiveProps.svelte";

// `LoreBookList` mounted over the real records, selection, chat module, local-lore draft,
// `LoreBookData`, and the real inputs: rows are keyed by entry and bind to the entry captured at
// mount, so an edit that lands while the row is torn down (Chrome fires `change` on a focused,
// edited control as it is removed) goes nowhere once the shown list no longer holds the entry, and
// a binding read after the row's list is gone never reaches a removed record element. happy-dom
// removes nodes silently, so the removal-time `change` is dispatched here from a patched
// `Element.prototype.remove`. SortableJS, the token count route (`authFetch`), and the alert dialogs
// are doubled.

type SortableOptions = Record<string, unknown> & {
    onEnd: (event: {
        item: HTMLElement;
        from: HTMLElement;
        to: HTMLElement;
        oldIndex: number;
        newIndex: number;
    }) => Promise<void>;
};

/** Capture each list's SortableJS options so a test can finish a drop in happy-dom. */
const sortables = vi.hoisted(
    () =>
        [] as {
            el: HTMLElement;
            options: SortableOptions;
            /** The `disabled` option the instance was created with. */
            createdDisabled: boolean;
            destroyed: boolean;
        }[],
);
vi.mock("sortablejs/modular/sortable.core.esm.js", () => {
    class Sortable {
        el: HTMLElement;
        options: SortableOptions;
        createdDisabled: boolean;
        destroyed = false;
        constructor(el: HTMLElement, options: SortableOptions) {
            this.el = el;
            this.options = options;
            this.createdDisabled = !!options.disabled;
            sortables.push(this);
        }
        option(name: string, value?: unknown) {
            if (value === undefined) return this.options[name];
            this.options[name] = value;
        }
        destroy() {
            this.destroyed = true;
        }
        static create(el: HTMLElement, options: SortableOptions) {
            return new Sortable(el, options);
        }
    }
    return { default: Sortable };
});
/** Answers `POST /api/tokens/count` with `count` for every text. */
const countAnswer = vi.hoisted(() => (count: number) => async (_path: string, init?: RequestInit) => {
    const { texts } = JSON.parse(String(init?.body)) as { texts: string[] };
    return Response.json({ counts: texts.map(() => count) });
});
const mocks = vi.hoisted(() => ({
    alertConfirm: vi.fn(async () => true),
    alertError: vi.fn(),
    authFetch: vi.fn(countAnswer(0)),
    selectSingleFile: vi.fn<typeof import("src/ts/util").selectSingleFile>(),
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: mocks.alertConfirm,
        alertError: mocks.alertError,
    }),
);
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: mocks.selectSingleFile,
}));

import LoreBookList from "./LoreBookList.svelte";
import { language } from "src/lang";
import { importLoreBook } from "src/ts/process/lorebook.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import {
    findChat,
    forgetCharacter,
    selectChat,
    setChatMeta,
    setChatWorkListener,
} from "src/ts/storage/chatStore.svelte";
import {
    patchRawCharacter,
    replaceRecordList,
    setCharacterWriteListener,
    setRecordWriteListener,
} from "src/ts/storage/records.svelte";
import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import type { loreBook } from "src/ts/storage/database.svelte";

const entry = (name: string, extra: Partial<loreBook> = {}): loreBook => ({
    key: name,
    comment: name,
    content: `${name} content`,
    mode: "normal",
    insertorder: 100,
    alwaysActive: false,
    secondkey: "",
    selective: false,
    ...extra,
});
const folder = (name: string, key: string) => entry(name, { mode: "folder", key });
const plain = (books: readonly loreBook[]) => books.map((book) => ({ comment: book.comment, content: book.content }));

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | null = null;
const originalRemove = Element.prototype.remove;
/** Controls edited since they were focused: Chrome fires `change` on these when they are removed. */
const edited = new WeakSet<Element>();
let unhandled: unknown[] = [];
const onRejection = (reason: unknown) => unhandled.push(reason);

function install(lists: Record<string, loreBook[]>) {
    installFlatDatabaseWithChats({
        characters: Object.entries(lists).map(([chaId, globalLore]) => ({
            chaId,
            type: "character",
            name: chaId,
            globalLore,
            chatPage: 0,
            chats: [{ id: `k-${chaId}`, name: "K", note: "", localLore: [], message: [] }],
        })),
    } as any);
}
function globalLore(chaId: string): loreBook[] {
    return (characterList().find((character) => character?.chaId === chaId) as any).globalLore;
}
function render(props: Record<string, unknown>) {
    instance = mount(LoreBookList, { target, props: reactiveProps(props) });
    flushSync();
}
/** The rendered entry rows under `root` (nested folder lists included), without the hidden sort markers. */
function rows(root: ParentNode = target) {
    return [...root.querySelectorAll<HTMLElement>("[data-risu-idgroup]")].filter((row) => row.querySelector("button"));
}
const labels = (root: ParentNode = target) => rows(root).map((row) => row.querySelector("button")!.textContent!.trim());
/** The detail block of a row (the entry's fields, or a folder's name and nested list). */
const detail = (row: HTMLElement) => row.querySelector<HTMLElement>(":scope > div.mt-2, :scope > div > div.mt-2");
function open(row: HTMLElement) {
    if (!detail(row)) {
        row.querySelector("button")!.click();
        flushSync();
    }
    return detail(row)!;
}
const nestedRows = (folderRow: HTMLElement) => rows(detail(folderRow)!.querySelector("div.mt-4")!);
const removeButton = (row: HTMLElement) => [...row.querySelector(":scope > div")!.querySelectorAll("button")].at(-1)!;
const liveSortables = (list: HTMLElement | null) =>
    sortables.filter((sortable) => !sortable.destroyed && sortable.el === list);
/** Focuses the control, sets its text, and dispatches `input` (what typing does; `bind:value` writes through). */
function type(control: HTMLInputElement | HTMLTextAreaElement, text: string) {
    control.focus();
    control.value = text;
    control.dispatchEvent(new Event("input", { bubbles: true }));
    edited.add(control);
}
async function settle() {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
}

beforeEach(() => {
    sortables.length = 0;
    unhandled = [];
    process.on("unhandledRejection", onRejection);
    mocks.alertConfirm.mockReset();
    mocks.alertConfirm.mockImplementation(async () => true);
    mocks.alertError.mockReset();
    setRecordWriteListener(() => {});
    setCharacterWriteListener({ character: () => {}, membership: () => {} });
    target = document.createElement("div");
    document.body.append(target);
    Element.prototype.remove = function (this: Element) {
        const active = document.activeElement;
        if (active && this.contains(active) && edited.has(active)) {
            edited.delete(active);
            active.dispatchEvent(new Event("change", { bubbles: true }));
            active.dispatchEvent(new Event("blur"));
        }
        return originalRemove.call(this);
    };
});
afterEach(async () => {
    setChatWorkListener(null);
    Element.prototype.remove = originalRemove;
    process.off("unhandledRejection", onRejection);
    if (instance) await unmount(instance);
    instance = null;
    target.remove();
});

it("marks folder rows as non-sortable while a folder is open", () => {
    install({ alpha: [] });
    selectCharacter("alpha");
    const externalLoreBooks = reactiveProps({
        list: Array.from({ length: 12 }, (_, i) => folder(`Folder ${i}`, String(i))),
    }).list;
    instance = mount(LoreBookList, { target, props: { externalLoreBooks } });
    flushSync();
    const last = rows().at(-1)!;
    open(last);
    expect(rows().filter((row) => row.classList.contains("no-sort"))).toHaveLength(externalLoreBooks.length);
    last.querySelector("button")!.click();
    flushSync();
    expect(target.querySelector(".no-sort")).toBeNull();
});

it("shows and clears the off-override notice for child links in the root and a nested list", () => {
    const ref = { chaId: "alpha", chatId: "k-alpha" };
    const books = Array.from({ length: 6 }, (_, i) => entry(`Entry ${i}`, { id: String(i) }));
    install({ alpha: books });
    selectCharacter(ref.chaId);
    selectChat(ref.chaId, ref.chatId);
    setChatMeta(ref, {
        localLore: [
            folder("Folder", "f"),
            ...books.map(({ id }, i) =>
                entry("", { mode: "child", id, folder: i % 2 ? "f" : undefined, alwaysActive: true }),
            ),
        ],
    });
    render({ submenu: 1 });
    open(rows()[0]);
    setChatMeta(ref, { loreOverrides: [{ entry: books[1], off: true }] });
    flushSync();
    expect(target.textContent).toContain(language.chatLoreOverrides.linkOffNotice);
    setChatMeta(ref, { loreOverrides: [] });
    flushSync();
    expect(target.textContent).not.toContain(language.chatLoreOverrides.linkOffNotice);
});

it("marks an entry added inside a folder as current lore", () => {
    install({ alpha: [folder("F", "fkey")] });
    selectCharacter("alpha");
    render({ submenu: 0 });
    open(rows()[0]).querySelector<HTMLButtonElement>("button:has(.lucide-plus)")!.click();
    flushSync();
    expect(globalLore("alpha")[1]).toMatchObject({ mode: "normal", bookVersion: 2, folder: "fkey" });
});

describe.each([
    ["no key", undefined],
    ["an empty key", ""],
])("a folder with %s", (_, key) => {
    /** The folder beside the two kinds of root entry its missing key could be mistaken for. */
    const keylessLibrary = () => [
        entry("Folder", { mode: "folder", key }),
        entry("root"),
        entry("blank folder", { folder: "" }),
    ];

    it("changes only its own flag when its active button is clicked", () => {
        install({ alpha: keylessLibrary() });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const toggle = () => {
            rows()[0].querySelectorAll<HTMLButtonElement>(":scope > div > button")[1].click();
            flushSync();
            return globalLore("alpha").map((book) => [book.comment, book.alwaysActive]);
        };
        const others = [
            ["root", false],
            ["blank folder", false],
        ];
        expect(toggle()).toEqual([["Folder", true], ...others]);
        expect(toggle()).toEqual([["Folder", false], ...others]);
    });

    it("nests no root entries when opened, and gets its own key with the first entry added inside", () => {
        install({ alpha: keylessLibrary() });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const folderRow = rows()[0];
        const body = open(folderRow);
        expect(labels(body)).toEqual([]);
        expect(labels()).toEqual(["Folder", "root", "blank folder"]);

        body.querySelector<HTMLButtonElement>("button:has(.lucide-plus)")!.click();
        flushSync();
        const [owner, root, blank, added, ...rest] = globalLore("alpha");
        // Activation skips a folder row by this prefix.
        expect(owner.key).toMatch(/^\uf000folder:.+/);
        expect(added).toMatchObject({ mode: "normal", folder: owner.key });
        expect([root, blank]).toEqual([entry("root"), entry("blank folder", { folder: "" })]);
        expect(rest).toEqual([]);
        expect(nestedRows(folderRow)).toHaveLength(1);
        expect(labels(body)).toEqual(["Unnamed Lore"]);
    });
});

describe("LoreBookList token counts", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mocks.authFetch.mockReset().mockImplementation(countAnswer(29));
    });
    afterEach(() => {
        mocks.authFetch.mockReset().mockImplementation(countAnswer(0));
        vi.useRealTimers();
    });

    it("counts an entry immediately on opening and cancels a pending count on closing", async () => {
        install({ alpha: [entry("Lore")] });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const row = rows()[0];
        expect(detail(row)).toBeNull();
        await vi.advanceTimersByTimeAsync(400);
        expect(mocks.authFetch).not.toHaveBeenCalled();

        const fields = open(row);
        expect(mocks.authFetch).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(fields.textContent).toContain(`29 ${language.tokens}`);
        mocks.authFetch.mockClear();

        type(fields.querySelector("textarea")!, "edited lore content");
        flushSync();
        expect(globalLore("alpha")[0].content).toBe("edited lore content");
        await vi.advanceTimersByTimeAsync(399);
        expect(mocks.authFetch).not.toHaveBeenCalled();
        row.querySelector("button")!.click();
        flushSync();
        expect(detail(row)).toBeNull();
        await vi.advanceTimersByTimeAsync(400);

        expect(mocks.authFetch).not.toHaveBeenCalled();
    });
});

describe("LoreBookList rows keyed by entry", () => {
    it.each([
        ["a matching entry", "beta", [entry("b0"), entry("b1")]],
        ["a shorter list", "gamma", [entry("g0")]],
        ["an empty list", "delta", []],
    ])(
        "keeps every entry but the edited one when the character switches under a focused prompt (%s)",
        async (_, next, nextLore) => {
            install({ alpha: [entry("a0"), entry("a1")], [next]: nextLore });
            selectCharacter("alpha");
            render({ submenu: 0 });
            const prompt = open(rows()[1]).querySelector("textarea")!;
            type(prompt, "a1 EDITED");
            expect(document.activeElement).toBe(prompt);

            // The keyboard switch (Ctrl+]) removes alpha's rows while the prompt is focused.
            selectCharacter(next);
            expect(() => flushSync()).not.toThrow();
            await settle();

            expect(plain(globalLore("alpha"))).toEqual([
                { comment: "a0", content: "a0 content" },
                { comment: "a1", content: "a1 EDITED" },
            ]);
            expect(plain(globalLore(next))).toEqual(plain(nextLore));
            expect(labels()).toEqual(nextLore.map((book) => book.comment));
            expect(unhandled).toEqual([]);
        },
    );

    it("drops a nested row's binding read after its folder's list is torn down in the same task", async () => {
        // The nested list (a folder's `LoreBookList`) is destroyed with the folder row; the child's
        // name input still has a pending post-tick binding read (Svelte's `bind_value`).
        install({ alpha: [folder("F", "fkey"), entry("child", { folder: "fkey" }), entry("a2")] });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const folderRow = rows()[0];
        open(folderRow);
        const childRow = nestedRows(folderRow)[0];
        const name = open(childRow).querySelector("input")!;
        type(name, "child renamed");

        const list = globalLore("alpha");
        replaceRecordList(
            list,
            list.filter((book) => book !== list[0] && book.folder !== "fkey"),
        );
        expect(() => flushSync()).not.toThrow();
        await settle();

        expect(unhandled).toEqual([]);
        expect(plain(globalLore("alpha"))).toEqual([{ comment: "a2", content: "a2 content" }]);
        expect(labels()).toEqual(["a2"]);
    });

    it("drops a nested prompt's removal-time change when its folder leaves the list, and the rows follow the record", () => {
        // A removal that does not blur first (a remote, plugin, or job write): the nested list is
        // inert while Chrome fires `change` on the focused prompt inside the row's DOM removal.
        install({ alpha: [folder("F", "fkey"), entry("child", { folder: "fkey" }), entry("a2")] });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const folderRow = rows()[0];
        open(folderRow);
        const prompt = open(nestedRows(folderRow)[0]).querySelector("textarea")!;
        type(prompt, "child EDITED");

        const list = globalLore("alpha");
        replaceRecordList(
            list,
            list.filter((book) => book !== list[0] && book.folder !== "fkey"),
        );
        expect(() => flushSync()).not.toThrow();

        expect(plain(globalLore("alpha"))).toEqual([{ comment: "a2", content: "a2 content" }]);
        expect(labels()).toEqual(["a2"]);
    });

    it("keeps a nested prompt's edit on its own entry when the character switches", async () => {
        install({
            alpha: [folder("F", "fkey"), entry("child", { folder: "fkey" }), entry("a2")],
            beta: [entry("b0"), entry("b1"), entry("b2")],
        });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const folderRow = rows()[0];
        open(folderRow);
        const prompt = open(nestedRows(folderRow)[0]).querySelector("textarea")!;
        type(prompt, "child EDITED");

        selectCharacter("beta");
        expect(() => flushSync()).not.toThrow();
        await settle();

        expect(plain(globalLore("alpha"))).toEqual([
            { comment: "F", content: "F content" },
            { comment: "child", content: "child EDITED" },
            { comment: "a2", content: "a2 content" },
        ]);
        expect(plain(globalLore("beta"))).toEqual(plain([entry("b0"), entry("b1"), entry("b2")]));
        expect(labels()).toEqual(["b0", "b1", "b2"]);
        expect(unhandled).toEqual([]);
    });

    it("removes the entry, or a folder with its entries, the row was mounted for", async () => {
        install({
            alpha: [entry("a0"), folder("F", "fkey"), entry("child", { folder: "fkey" }), entry("a3")],
        });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const kept = globalLore("alpha")[3];

        removeButton(rows()[0]).click();
        await settle();
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1);
        expect(labels()).toEqual(["F", "a3"]);

        // A folder holding entries asks twice, then goes with its entries in one list replacement.
        removeButton(rows()[0]).click();
        await settle();
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(3);
        expect(plain(globalLore("alpha"))).toEqual([{ comment: "a3", content: "a3 content" }]);
        expect(globalLore("alpha")[0]).toBe(kept);
        expect(labels()).toEqual(["a3"]);
        expect(unhandled).toEqual([]);
    });

    it("removes one of a folder's two copies, and only its entries, after the lore was imported into its own list", async () => {
        const key = "\uf000folder:own";
        const own = [folder("F", key), entry("child", { folder: key })];
        install({ alpha: structuredClone(own) });
        selectCharacter("alpha");
        mocks.selectSingleFile.mockResolvedValueOnce({
            name: "lorebook_export.json",
            data: new TextEncoder().encode(JSON.stringify({ type: "risu", ver: 1, data: own })),
        });
        await importLoreBook("global");
        render({ submenu: 0 });
        expect(labels()).toEqual(["F", "F"]);

        removeButton(rows()[1]).click();
        await settle();
        expect(globalLore("alpha")).toEqual(own);
        expect(labels()).toEqual(["F"]);
        expect(unhandled).toEqual([]);
    });

    describe("two folders with the same key", () => {
        const names = (books: readonly Pick<loreBook, "comment">[]) => books.map((book) => book.comment);
        const inside = (name: string, key = "k") => entry(name, { folder: key });
        const questions = () => mocks.alertConfirm.mock.calls.map(([question]: unknown[]) => question);

        it.each(["character", "chat", "module"] as const)(
            "deletes one alone and leaves the entries in the other, which goes with them (%s)",
            async (owner) => {
                const lore = [folder("first", "k"), inside("a"), folder("second", "k"), inside("b"), entry("root")];
                install({ alpha: owner === "character" ? lore : [] });
                selectCharacter("alpha");
                const ref = { chaId: "alpha", chatId: "k-alpha" };
                selectChat(ref.chaId, ref.chatId);
                if (owner === "chat") setChatMeta(ref, { localLore: lore });
                const props = reactiveProps({ externalLoreBooks: lore });
                render(owner === "module" ? props : { submenu: owner === "chat" ? 1 : 0 });
                const list = () => {
                    if (owner === "module") return props.externalLoreBooks;
                    return owner === "chat" ? findChat(ref)!.localLore : globalLore("alpha");
                };

                removeButton(rows()[1]).click();
                await settle();
                expect(questions()).toEqual([language.sharedFolderRemoveConfirm, `${language.removeConfirm}second`]);
                expect(names(list())).toEqual(["first", "a", "b", "root"]);
                expect(labels(open(rows()[0]))).toEqual(["a", "b"]);

                mocks.alertConfirm.mockClear();
                removeButton(rows()[0]).click();
                await settle();
                expect(questions()).toEqual([language.folderRemoveConfirm, `${language.removeConfirm}first`]);
                expect(names(list())).toEqual(["root"]);
                expect(unhandled).toEqual([]);
            },
        );

        it.each([
            ["itself", [{ ...folder("copy", "k"), folder: "k" }]],
            [
                "a folder inside it",
                [
                    { ...folder("sub", "s"), folder: "k" },
                    { ...folder("copy", "k"), folder: "s" },
                ],
            ],
        ])("deletes the entries too when the other folder lies in %s", async (_, inner) => {
            install({ alpha: [folder("outer", "k"), ...inner, inside("a"), entry("root")] });
            selectCharacter("alpha");
            render({ submenu: 0 });

            removeButton(rows()[0]).click();
            await settle();
            expect(questions()).toEqual([language.folderRemoveConfirm, `${language.removeConfirm}outer`]);
            expect(names(globalLore("alpha"))).not.toContain("a");
            expect(labels()).toEqual(["root"]);
        });

        it("deletes nothing when the other folder came or went while the question was open", async () => {
            install({ alpha: [folder("first", "k"), inside("a")] });
            selectCharacter("alpha");
            render({ submenu: 0 });
            const answerAfter = async (change: () => void) => {
                const answer = deferred<boolean>();
                mocks.alertConfirm.mockReturnValueOnce(answer.promise);
                removeButton(rows()[0]).click();
                change();
                flushSync();
                answer.resolve(true);
                await settle();
            };

            await answerAfter(() => globalLore("alpha").push(folder("second", "k")));
            expect(names(globalLore("alpha"))).toEqual(["first", "a", "second"]);
            await answerAfter(() => globalLore("alpha").splice(2, 1));
            expect(names(globalLore("alpha"))).toEqual(["first", "a"]);
        });
    });

    it("removes nothing and deactivates no chat links when deletion is confirmed after a character switch", async () => {
        const link = entry("", { id: "linked", mode: "child", alwaysActive: true });
        installFlatDatabaseWithChats({
            characters: ["alpha", "beta"].map((chaId) => ({
                chaId,
                type: "character",
                name: chaId,
                globalLore: [entry(`${chaId} kept`), entry(`${chaId} linked`, { id: "linked" })],
                chatPage: 0,
                chats: [{ id: `k-${chaId}`, name: "K", note: "", localLore: [{ ...link }], message: [] }],
            })),
        });
        selectCharacter("alpha");
        selectChat("alpha", "k-alpha");
        render({ submenu: 0 });
        let confirm!: (answer: boolean) => void;
        mocks.alertConfirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (confirm = resolve)));

        removeButton(rows()[1]).click();
        await Promise.resolve();
        selectCharacter("beta");
        selectChat("beta", "k-beta");
        flushSync();
        confirm(true);
        await settle();

        for (const chaId of ["alpha", "beta"]) {
            expect(globalLore(chaId)).toEqual([entry(`${chaId} kept`), entry(`${chaId} linked`, { id: "linked" })]);
            expect(findChat({ chaId, chatId: `k-${chaId}` })!.localLore).toEqual([link]);
        }
        expect(labels()).toEqual(["beta kept", "beta linked"]);
        expect(unhandled).toEqual([]);
    });

    it("deactivates a deleted character entry only in the chat selected before confirmation", async () => {
        const link = entry("", { id: "linked", mode: "child", alwaysActive: true });
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "alpha",
                    type: "character",
                    name: "alpha",
                    globalLore: [entry("kept"), entry("linked", { id: "linked" })],
                    chatPage: 0,
                    chats: ["k1", "k2"].map((id) => ({
                        id,
                        name: id,
                        note: "",
                        localLore: [{ ...link }],
                        message: [],
                    })),
                },
            ],
        });
        selectCharacter("alpha");
        selectChat("alpha", "k1");
        render({ submenu: 0 });
        let confirm!: (answer: boolean) => void;
        mocks.alertConfirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (confirm = resolve)));

        removeButton(rows()[1]).click();
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1);
        selectChat("alpha", "k2");
        flushSync();
        confirm(true);
        await settle();

        expect(globalLore("alpha")).toEqual([entry("kept")]);
        expect(labels()).toEqual(["kept"]);
        expect(findChat({ chaId: "alpha", chatId: "k1" })!.localLore).toEqual([]);
        expect(findChat({ chaId: "alpha", chatId: "k2" })!.localLore).toEqual([link]);
        expect(unhandled).toEqual([]);
    });

    it("keeps drag enabled after deleting a closed row and after opening and closing another detail", async () => {
        install({ alpha: [entry("deleted"), entry("kept")] });
        selectCharacter("alpha");
        render({ submenu: 0 });
        const list = rows()[0].parentElement;
        expect(detail(rows()[0])).toBeNull();

        removeButton(rows()[0]).click();
        await settle();

        expect(labels()).toEqual(["kept"]);
        expect(liveSortables(list).map((sortable) => sortable.options.disabled)).toEqual([false]);
        const kept = rows()[0];
        expect(open(kept)).not.toBeNull();
        kept.querySelector("button")!.click();
        await settle();

        expect(detail(kept)).toBeNull();
        expect(liveSortables(list).map((sortable) => sortable.options.disabled)).toEqual([false]);
    });

    it.each(["character", "chat"] as const)(
        "enables drag for the new list after a %s switch with an open detail",
        async (owner) => {
            installFlatDatabaseWithChats({
                characters: ["alpha", "beta"].map((chaId) => ({
                    chaId,
                    type: "character",
                    name: chaId,
                    globalLore: [entry(chaId)],
                    chatPage: 0,
                    chats: ["first", "second"].map((name) => ({
                        id: `${chaId}-${name}`,
                        name,
                        note: "",
                        localLore: [entry(name)],
                        message: [],
                    })),
                })),
            });
            selectCharacter("alpha");
            selectChat("alpha", "alpha-first");
            render({ submenu: owner === "chat" ? 1 : 0 });
            expect(liveSortables(rows()[0].parentElement).map((sortable) => sortable.options.disabled)).toEqual([
                false,
            ]);
            open(rows()[0]);
            expect(liveSortables(rows()[0].parentElement)).toEqual([]);

            if (owner === "character") selectCharacter("beta");
            else selectChat("alpha", "alpha-second");
            await settle();

            expect(labels()).toEqual([owner === "character" ? "beta" : "second"]);
            expect(detail(rows()[0])).toBeNull();
            expect(liveSortables(rows()[0].parentElement).map((sortable) => sortable.options.disabled)).toEqual([
                false,
            ]);
        },
    );

    it("mounts a folder's one-way external list and toggles its sub-folder's members without ownership warnings", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            install({
                alpha: [
                    folder("Outer", "outer"),
                    { ...folder("Inner", "inner"), folder: "outer" },
                    entry("first", { folder: "inner" }),
                    entry("second", { folder: "inner" }),
                ],
            });
            selectCharacter("alpha");
            render({ submenu: 0 });
            const outer = rows()[0];
            open(outer);
            const inner = nestedRows(outer)[0];
            expect(labels(detail(outer)!)).toEqual(["Inner"]);

            // The second header button is the sun/link toggle; the nested list receives its
            // external array one-way, just like ModuleMenu's list.
            inner.querySelectorAll<HTMLButtonElement>(":scope > div > button")[1].click();
            await settle();

            expect(globalLore("alpha").map((book) => [book.comment, book.alwaysActive])).toEqual([
                ["Outer", false],
                ["Inner", true],
                ["first", true],
                ["second", true],
            ]);
            expect(
                warn.mock.calls
                    .flat()
                    .map(String)
                    .filter((message) => message.includes("ownership_invalid")),
            ).toEqual([]);
        } finally {
            warn.mockRestore();
        }
    });

    it("saves a local-lore edit to its chat and leaves the next chat's entries alone across a chat switch", async () => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "c",
                    globalLore: [],
                    chatPage: 0,
                    chats: [
                        { id: "k1", name: "K1", note: "", localLore: [entry("l0"), entry("l1")], message: [] },
                        { id: "k2", name: "K2", note: "", localLore: [entry("m0"), entry("m1")], message: [] },
                    ],
                },
            ],
        } as any);
        selectCharacter("c");
        selectChat("c", "k1");
        flushSync();
        render({ submenu: 1 });
        const prompt = open(rows()[1]).querySelector("textarea")!;
        type(prompt, "l1 EDITED");
        flushSync();

        selectChat("c", "k2");
        expect(() => flushSync()).not.toThrow();
        await settle();

        expect(findChat({ chaId: "c", chatId: "k1" })!.localLore.map((book) => book.content)).toEqual([
            "l0 content",
            "l1 EDITED",
        ]);
        expect(findChat({ chaId: "c", chatId: "k2" })!.localLore.map((book) => book.content)).toEqual([
            "m0 content",
            "m1 content",
        ]);
        expect(labels()).toEqual(["m0", "m1"]);
        expect(unhandled).toEqual([]);
    });

    it("removes an entry of an external list in place and re-renders", async () => {
        // A module's lorebook is passed without a binding (`ModuleMenu`): the delete must change
        // the owner's list, not a local copy of the prop.
        install({ alpha: [] });
        selectCharacter("alpha");
        const props = reactiveProps({ externalLoreBooks: [entry("x0"), entry("x1"), entry("x2")] as loreBook[] });
        instance = mount(LoreBookList, { target, props });
        flushSync();

        removeButton(rows()[1]).click();
        await settle();

        expect(props.externalLoreBooks.map((book) => book.comment)).toEqual(["x0", "x2"]);
        expect(labels()).toEqual(["x0", "x2"]);
    });

    it("keeps shifted entry or folder and child links intact across concurrent patchRawCharacter reordering during confirmation, and deletes the shifted row when clicked after shift", async () => {
        const child = (id: string) => entry("", { id, mode: "child", alwaysActive: true });
        const initialLore = [
            entry("First", { id: "id-1" }),
            entry("Second", { id: "id-2" }),
            { ...folder("FolderA", "fa"), id: "fa-id" },
            entry("MemA", { id: "ma-id", folder: "fa" }),
            { ...folder("FolderB", "fb"), id: "fb-id" },
            entry("MemB", { id: "mb-id", folder: "fb" }),
        ];
        const initialLinks = ["id-1", "id-2", "fa-id", "ma-id", "fb-id", "mb-id"].map(child);
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "alpha",
                    type: "character",
                    name: "alpha",
                    globalLore: initialLore,
                    chatPage: 0,
                    chats: [{ id: "k-alpha", name: "K", note: "", localLore: initialLinks, message: [] }],
                },
            ],
        });
        selectCharacter("alpha");
        selectChat("alpha", "k-alpha");
        render({ submenu: 0 });
        const chatWrites = vi.fn();
        setChatWorkListener(chatWrites);

        // Single entry shifted while confirmation is open: neither entry nor child link is removed.
        let confirmSingle!: (answer: boolean) => void;
        mocks.alertConfirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (confirmSingle = resolve)));
        removeButton(rows()[0]).click();
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(1);
        const swappedEntries = [
            entry("Second", { id: "id-2" }),
            entry("First", { id: "id-1" }),
            { ...folder("FolderA", "fa"), id: "fa-id" },
            entry("MemA", { id: "ma-id", folder: "fa" }),
            { ...folder("FolderB", "fb"), id: "fb-id" },
            entry("MemB", { id: "mb-id", folder: "fb" }),
        ];
        patchRawCharacter("alpha", [["globalLore", swappedEntries]]);
        flushSync();
        confirmSingle(true);
        await settle();

        expect(globalLore("alpha").map((book) => book.comment)).toEqual([
            "Second",
            "First",
            "FolderA",
            "MemA",
            "FolderB",
            "MemB",
        ]);
        expect(findChat({ chaId: "alpha", chatId: "k-alpha" })!.localLore).toEqual(initialLinks);
        expect(chatWrites).not.toHaveBeenCalled();

        // Clicking row 0 after the shift captures the shifted entry ("Second") and deletes it with its child link.
        removeButton(rows()[0]).click();
        await settle();
        expect(globalLore("alpha").map((book) => book.comment)).toEqual([
            "First",
            "FolderA",
            "MemA",
            "FolderB",
            "MemB",
        ]);
        expect(findChat({ chaId: "alpha", chatId: "k-alpha" })!.localLore.map((book) => book.id)).toEqual([
            "id-1",
            "fa-id",
            "ma-id",
            "fb-id",
            "mb-id",
        ]);

        // Folder shifted while second confirmation is open: folder, members, and child links stay intact.
        chatWrites.mockClear();
        mocks.alertConfirm.mockResolvedValueOnce(true);
        let confirmFolder!: (answer: boolean) => void;
        mocks.alertConfirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => (confirmFolder = resolve)));
        removeButton(rows()[1]).click();
        await settle();
        const swappedFolders = [
            entry("First", { id: "id-1" }),
            { ...folder("FolderB", "fb"), id: "fb-id" },
            entry("MemB", { id: "mb-id", folder: "fb" }),
            { ...folder("FolderA", "fa"), id: "fa-id" },
            entry("MemA", { id: "ma-id", folder: "fa" }),
        ];
        patchRawCharacter("alpha", [["globalLore", swappedFolders]]);
        flushSync();
        confirmFolder(true);
        await settle();

        expect(globalLore("alpha").map((book) => book.comment)).toEqual([
            "First",
            "FolderB",
            "MemB",
            "FolderA",
            "MemA",
        ]);
        expect(findChat({ chaId: "alpha", chatId: "k-alpha" })!.localLore.map((book) => book.id)).toEqual([
            "id-1",
            "fa-id",
            "ma-id",
            "fb-id",
            "mb-id",
        ]);
        expect(chatWrites).not.toHaveBeenCalled();

        // Clicking row 1 after the shift deletes the shifted folder ("FolderB") with its member and child links.
        removeButton(rows()[1]).click();
        await settle();
        expect(globalLore("alpha").map((book) => book.comment)).toEqual(["First", "FolderA", "MemA"]);
        expect(findChat({ chaId: "alpha", chatId: "k-alpha" })!.localLore.map((book) => book.id)).toEqual([
            "id-1",
            "fa-id",
            "ma-id",
        ]);
    });
});

describe("LoreBookList bulk selection", () => {
    const ref = { chaId: "alpha", chatId: "k-alpha" };
    const button = (label: string) =>
        [...target.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label)!;
    const click = (label: string) => {
        button(label).click();
        flushSync();
    };
    const holdConfirmation = () => {
        const answer = deferred<boolean>();
        mocks.alertConfirm.mockReturnValueOnce(answer.promise);
        return answer.resolve;
    };
    const boxes = () => [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const selected = () =>
        boxes()
            .filter((box) => box.checked)
            .map((box) => box.getAttribute("aria-label"));
    const dragDisabled = () =>
        sortables.filter((sortable) => !sortable.destroyed).map(({ options }) => options.disabled);
    const start = (globalLore: loreBook[], localLore: loreBook[] = [], submenu = 0) => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: ref.chaId,
                    name: "Alpha",
                    type: "character",
                    globalLore,
                    chats: [{ id: ref.chatId, name: "K", note: "", localLore, message: [] }],
                },
            ],
        });
        selectCharacter(ref.chaId);
        selectChat(ref.chaId, ref.chatId);
        render({ submenu });
    };

    it("selects visible root and nested entries, clears selection, and restores drag on Done", () => {
        start([
            entry("Match root"),
            entry("Hidden root"),
            folder("Archive", "archive"),
            entry("Match inside", { folder: "archive" }),
            entry("Hidden inside", { folder: "archive" }),
        ]);
        expect(boxes()).toHaveLength(0);
        expect(dragDisabled()).toEqual([false]);
        click(language.loreBulk.select);
        expect(dragDisabled()).toEqual([true]);
        const filter = target.querySelector<HTMLInputElement>(":scope > input")!;
        type(filter, "match");
        flushSync();
        expect(dragDisabled()).toEqual([true, true]);
        expect(boxes().map((box) => box.getAttribute("aria-label"))).toEqual(
            ["Match root", "Hidden root", "Match inside", "Hidden inside"].map(language.loreBulk.selectEntry),
        );
        click(language.loreBulk.selectVisible);
        expect(selected()).toEqual(["Match root", "Match inside"].map(language.loreBulk.selectEntry));
        click(language.loreBulk.clear);
        expect(selected()).toEqual([]);
        expect(button(language.loreBulk.clear).disabled).toBe(true);
        type(filter, "");
        flushSync();
        expect(dragDisabled()).toEqual([true]);
        click(language.loreBulk.done);
        expect(boxes()).toHaveLength(0);
        expect(dragDisabled()).toEqual([false]);
    });

    it("writes selected active flags in one local lore update and preserves active child links", () => {
        start(
            [entry("Linked", { id: "link" })],
            [
                entry("One"),
                entry("Two"),
                entry("Untouched"),
                entry("", { id: "link", mode: "child", alwaysActive: true }),
            ],
            1,
        );
        const write = vi.fn();
        setChatWorkListener(write);
        click(language.loreBulk.select);
        const [one, two, , child] = boxes();
        for (const box of [one, two, child]) box.click();
        flushSync();
        expect(selected()).toEqual(["One", "Two", "Linked"].map(language.loreBulk.selectEntry));

        for (const [control, active] of [
            [language.loreBulk.alwaysActiveOn, true],
            [language.loreBulk.alwaysActiveOff, false],
        ] as const) {
            write.mockClear();
            click(control);
            expect(findChat(ref)?.localLore.map((book) => book.alwaysActive)).toEqual([active, active, false, true]);
            expect(write).toHaveBeenCalledTimes(1);
        }
    });

    it("moves the selected entries into a folder and back to root in one character write each", () => {
        start([
            entry("One"),
            entry("Two"),
            folder("Archive", "archive"),
            entry("Already filed", { folder: "archive" }),
        ]);
        click(language.loreBulk.select);
        click(language.loreBulk.selectVisible);
        const write = vi.fn();
        setCharacterWriteListener({ character: write, membership: vi.fn() });
        const destination = target.querySelector("select")!;
        for (const folder of ["archive", ""]) {
            write.mockClear();
            changeSelect(destination, folder);
            flushSync();
            click(language.loreBulk.apply);
            expect(globalLore(ref.chaId).map((book) => book.folder ?? "")).toEqual([folder, folder, "", "archive"]);
            expect(write).toHaveBeenCalledTimes(1);
        }
    });

    it.each(["single", "bulk"])("keeps the chat window when a %s deletion removes a child link", async (action) => {
        forgetCharacter(ref.chaId);
        start([entry("Book", { id: "book" })], [entry("", { mode: "child", id: "book" })]);
        const fixture = chatWindowFixture(ref);
        fixture.stored.message = [
            { chatId: "m0", role: "user", data: "Older" },
            { chatId: "m1", role: "user", data: "Shown" },
        ];
        await fixture.page(1, 1);
        flushSync();
        const written = new Promise<void>((resolve) =>
            setCharacterWriteListener({ character: () => resolve(), membership: vi.fn() }),
        );
        if (action === "single") {
            removeButton(rows()[0]).click();
        } else {
            click(language.loreBulk.select);
            click(language.loreBulk.selectVisible);
            click(language.loreBulk.deleteSelected);
        }
        await written;
        flushSync();
        expect(globalLore(ref.chaId)).toEqual([]);
        expect(findChat(ref)?.localLore).toEqual([]);
        expect(fixture.fullReads()).toBe(0);
        expect(findChat(ref)?.message.map((row) => row.chatId)).toEqual(["m1"]);
    });

    it("keeps a chat's link in a bulk deletion while an entry with the same id stays", async () => {
        const link = entry("", { id: "book", mode: "child", alwaysActive: true });
        start([entry("Book", { id: "book" }), entry("Copy", { id: "book" })], [link]);
        click(language.loreBulk.select);
        for (const [left, links] of [
            [["Copy"], [link]],
            [[], []],
        ]) {
            boxes()[0].click();
            flushSync();
            click(language.loreBulk.deleteSelected);
            await settle();
            expect(globalLore(ref.chaId).map((book) => book.comment)).toEqual(left);
            expect(findChat(ref)?.localLore).toEqual(links);
        }
    });

    it("refuses a linked bulk deletion if a send starts before or during confirmation and permits a retry", async () => {
        const kept = entry("Kept", { id: "kept" });
        const books = [entry("One", { id: "one" }), entry("Two", { id: "two" }), kept];
        const links = books.map(({ id }) => entry("", { id, mode: "child", alwaysActive: true }));
        start(books, links);
        click(language.loreBulk.select);
        for (const box of boxes().slice(0, 2)) box.click();
        flushSync();
        const chatWrite = vi.fn();
        setChatWorkListener(chatWrite);
        const committed = deferred();
        const characterWrite = vi.fn(() => committed.resolve());
        setCharacterWriteListener({ character: characterWrite, membership: vi.fn() });
        const unchanged = () => {
            expect(globalLore(ref.chaId)).toEqual(books);
            expect(findChat(ref)?.localLore).toEqual(links);
            expect(chatWrite).not.toHaveBeenCalled();
            expect(characterWrite).not.toHaveBeenCalled();
        };

        const release = beginLocalSend(ref)!;
        try {
            click(language.loreBulk.deleteSelected);
            expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(language.chatGenerating);
            expect(mocks.alertConfirm).not.toHaveBeenCalled();
            unchanged();
        } finally {
            release();
        }

        mocks.alertConfirm.mockResolvedValueOnce(false);
        click(language.loreBulk.deleteSelected);
        expect(mocks.alertConfirm).toHaveBeenCalledExactlyOnceWith(language.loreBulk.deleteConfirm(2));
        await tick();
        flushSync();
        unchanged();

        const confirm = holdConfirmation();
        const refused = deferred();
        mocks.alertError.mockClear().mockImplementationOnce(() => refused.resolve());
        click(language.loreBulk.deleteSelected);
        expect(button(language.loreBulk.deleteSelected).disabled).toBe(true);
        const releaseDuringConfirm = beginLocalSend(ref)!;
        try {
            confirm(true);
            await Promise.race([refused.promise, committed.promise]);
            flushSync();
            unchanged();
            expect(mocks.alertError).toHaveBeenCalledExactlyOnceWith(language.chatGenerating);
        } finally {
            releaseDuringConfirm();
        }

        expect(button(language.loreBulk.deleteSelected).disabled).toBe(false);
        click(language.loreBulk.deleteSelected);
        await committed.promise;
        flushSync();
        expect(mocks.alertConfirm).toHaveBeenCalledTimes(3);
        expect(globalLore(ref.chaId)).toEqual([kept]);
        expect(findChat(ref)?.localLore).toEqual([links[2]]);
        expect(chatWrite).toHaveBeenCalledTimes(1);
        expect(characterWrite).toHaveBeenCalledTimes(1);
    });

    it("drops selection and leaves replacements untouched when a remote replacement shifts wrapper positions", async () => {
        const entryA = entry("Alpha", { id: "id-a" });
        const entryB = entry("Beta", { id: "id-b" });
        start([entryA, entryB]);
        click(language.loreBulk.select);
        boxes()[0].click();
        flushSync();
        expect(selected()).toEqual([language.loreBulk.selectEntry("Alpha")]);

        // Remote replacement removes Alpha so positional wrapper [0] now wraps Beta.
        patchRawCharacter(ref.chaId, [["globalLore", [entry("Beta", { id: "id-b" })]]]);
        flushSync();
        expect(selected()).toEqual([]);

        // Remote replacement while delete confirmation is open also refuses to delete shifted Beta.
        patchRawCharacter(ref.chaId, [["globalLore", [entry("Gamma", { id: "id-g" }), entry("Beta", { id: "id-b" })]]]);
        flushSync();
        boxes()[0].click();
        flushSync();
        expect(selected()).toEqual([language.loreBulk.selectEntry("Gamma")]);
        const resolveConfirm = holdConfirmation();
        click(language.loreBulk.deleteSelected);
        patchRawCharacter(ref.chaId, [["globalLore", [entry("Beta", { id: "id-b" })]]]);
        flushSync();
        resolveConfirm(true);
        await tick();
        flushSync();
        expect(globalLore(ref.chaId).map((book) => book.comment)).toEqual(["Beta"]);
    });

    it("preserves pinned chat child links on bulk head deletes even when pinned during confirmation or fenced", async () => {
        const books = [entry("One", { id: "one" }), entry("Two", { id: "two" }), entry("Kept", { id: "kept" })];
        const links = books.map(({ id }) => entry("", { id, mode: "child", alwaysActive: true }));
        start(books, links);
        setChatMeta(ref, { characterVersionId: "v1" });
        flushSync();

        const chatWrite = vi.fn();
        setChatWorkListener(chatWrite);
        click(language.loreBulk.select);
        boxes()[0].click();
        flushSync();

        // Already pinned and fenced: bulk delete removes the head entry without touching pinned chat links or refusing.
        const releasePinned = beginLocalSend(ref)!;
        try {
            click(language.loreBulk.deleteSelected);
            await settle();
            expect(mocks.alertError).not.toHaveBeenCalled();
            expect(globalLore(ref.chaId).map((book) => book.comment)).toEqual(["Two", "Kept"]);
            expect(findChat(ref)?.localLore).toEqual(links);
            expect(chatWrite).not.toHaveBeenCalled();
        } finally {
            releasePinned();
        }

        // Unpinned at click time, then pinned and fenced during confirmation: child links stay intact.
        setChatMeta(ref, {}, ["characterVersionId"]);
        flushSync();
        boxes()[0].click();
        flushSync();
        mocks.alertConfirm.mockClear();
        const resolveConfirm = holdConfirmation();
        click(language.loreBulk.deleteSelected);
        expect(mocks.alertConfirm).toHaveBeenCalledOnce();
        setChatMeta(ref, { characterVersionId: "v1" });
        chatWrite.mockClear();
        const releaseDuringConfirm = beginLocalSend(ref)!;
        try {
            flushSync();
            resolveConfirm(true);
            await settle();
            expect(mocks.alertError).not.toHaveBeenCalled();
            expect(globalLore(ref.chaId).map((book) => book.comment)).toEqual(["Kept"]);
            expect(findChat(ref)?.localLore).toEqual(links);
            expect(chatWrite).not.toHaveBeenCalled();
        } finally {
            releaseDuringConfirm();
        }
    });
});

// The list filter: the outermost list owns the one query field; an entry matches on `comment`,
// `key` and `secondkey` (a chat's `child` link also on the entry it links), never on `content`; a
// folder on its own name. A match inside a folder shows the folder expanded (its stored expansion
// untouched) with only the matching entries, a folder-name match all of them. Hidden rows stay
// mounted with the `hidden` class, so visibility is read through the row and its ancestors. Every
// Sortable instance is disabled while filtered, including those created meanwhile, and enabled
// again after clearing. The query resets when the list's owner changes.
describe("LoreBookList filter", () => {
    const library = (): loreBook[] => [
        entry("Sword", { key: "excalibur" }),
        entry("Shield", { key: "shield", content: "forged beside excalibur" }),
        entry("Helm", { key: "helm", secondkey: "zeta" }),
        entry("해적선", { key: "ship" }),
        folder("Folder", "fkey"),
        entry("Beta", { key: "beta", folder: "fkey" }),
        entry("Gamma", { key: "gamma", folder: "fkey" }),
    ];
    const filterField = () => target.querySelector<HTMLInputElement>(":scope > input")!;
    /** Every filter field rendered anywhere under the root (the nested lists must render none). */
    const filterFields = () =>
        [...target.querySelectorAll<HTMLInputElement>("input")].filter(
            (input) => input.placeholder === filterField().placeholder,
        );
    function search(text: string) {
        const field = filterField();
        field.value = text;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    }
    /** Whether the filter shows the row: neither it nor a row above it carries `hidden`. */
    const shown = (row: HTMLElement) => {
        for (let node: HTMLElement | null = row; node && node !== target; node = node.parentElement) {
            if (node.classList.contains("hidden")) return false;
        }
        return true;
    };
    const label = (row: HTMLElement) => row.querySelector("button")!.textContent!.trim();
    const visibleLabels = (root: ParentNode = target) => rows(root).filter(shown).map(label);
    const folderRow = () => rows().find((row) => label(row) === "Folder")!;
    const live = () => sortables.filter((sortable) => !sortable.destroyed);
    function renderExternal() {
        install({ alpha: [] });
        selectCharacter("alpha");
        const props = reactiveProps({ externalLoreBooks: library() });
        instance = mount(LoreBookList, { target, props });
        flushSync();
        return props;
    }

    it("shows only the entries a key, a second key, or a choseong comment query matches, never a content match", () => {
        renderExternal();
        expect(filterFields()).toHaveLength(1);
        expect(visibleLabels()).toEqual(["Sword", "Shield", "Helm", "해적선", "Folder"]);

        search("excal");
        // Shield holds "excalibur" in its content only.
        expect(visibleLabels()).toEqual(["Sword"]);
        expect(labels()).toEqual(["Sword", "Shield", "Helm", "해적선", "Folder"]);

        search("zeta");
        expect(visibleLabels()).toEqual(["Helm"]);

        search("ㅎㅈ");
        expect(visibleLabels()).toEqual(["해적선"]);

        search("");
        expect(visibleLabels()).toEqual(["Sword", "Shield", "Helm", "해적선", "Folder"]);
        expect(filterField().value).toBe("");
    });

    it("expands a folder to the matching entry only, with no second field, and collapses it back on clearing", () => {
        renderExternal();
        expect(detail(folderRow())).toBeNull();

        search("beta");
        expect(visibleLabels()).toEqual(["Folder", "Beta"]);
        expect(detail(folderRow())).not.toBeNull();
        expect(nestedRows(folderRow()).map((row) => [label(row), shown(row)])).toEqual([
            ["Beta", true],
            ["Gamma", false],
        ]);
        expect(filterFields()).toHaveLength(1);

        // The forced folder's toggle does nothing: no stored expansion is written.
        folderRow().querySelector("button")!.click();
        flushSync();
        expect(detail(folderRow())).not.toBeNull();
        expect(visibleLabels()).toEqual(["Folder", "Beta"]);

        search("");
        expect(visibleLabels()).toEqual(["Sword", "Shield", "Helm", "해적선", "Folder"]);
        expect(detail(folderRow())).toBeNull();
    });

    it("shows host additions and an entry added inside a filter-expanded folder until the query changes", () => {
        const props = renderExternal();
        expect(detail(folderRow())).toBeNull();

        search("beta");
        const expanded = detail(folderRow())!;
        expect(visibleLabels()).toEqual(["Folder", "Beta"]);

        props.externalLoreBooks.push(entry("Lantern"), folder("Archive", "archive"));
        flushSync();
        expect(visibleLabels()).toEqual(["Folder", "Beta", "Lantern", "Archive"]);

        expanded.querySelector<HTMLButtonElement>(":scope > div.mt-2 > button")!.click();
        flushSync();
        expect(props.externalLoreBooks.at(-1)).toMatchObject({ mode: "normal", folder: "fkey" });
        expect(detail(folderRow())).toBe(expanded);
        expect(nestedRows(folderRow()).map((row) => [label(row), shown(row)])).toEqual([
            ["Beta", true],
            ["Gamma", false],
            ["Unnamed Lore", true],
        ]);
        expect(visibleLabels()).toEqual(["Folder", "Beta", "Unnamed Lore", "Lantern", "Archive"]);

        search("gamma");
        expect(visibleLabels()).toEqual(["Folder", "Gamma"]);
        expect(nestedRows(folderRow()).map((row) => [label(row), shown(row)])).toEqual([
            ["Beta", false],
            ["Gamma", true],
            ["Unnamed Lore", false],
        ]);

        search("lantern");
        expect(visibleLabels()).toEqual(["Lantern"]);

        search("archive");
        expect(visibleLabels()).toEqual(["Archive"]);
    });

    it("keeps a detail opened inside a filter-expanded folder mounted across query changes", () => {
        renderExternal();
        const folder = folderRow();
        expect(detail(folder)).toBeNull();

        search("beta");
        const expanded = detail(folder)!;
        const beta = nestedRows(folder)[0];
        const betaDetail = open(beta);
        expect(visibleLabels()).toEqual(["Folder", "Beta"]);
        expect(betaDetail).not.toBeNull();

        search("excal");
        expect(visibleLabels()).toEqual(["Sword"]);
        expect(shown(folder)).toBe(false);
        expect(detail(folder)).toBe(expanded);
        expect(detail(beta)).toBe(betaDetail);
        expect(betaDetail.isConnected).toBe(true);

        search("beta");
        expect(visibleLabels()).toEqual(["Folder", "Beta"]);
        expect(shown(beta)).toBe(true);
        expect(detail(folder)).toBe(expanded);
        expect(detail(beta)).toBe(betaDetail);
        expect(betaDetail.isConnected).toBe(true);
    });

    it("shows every entry of a folder whose name matches", () => {
        renderExternal();

        search("fold");
        expect(visibleLabels()).toEqual(["Folder", "Beta", "Gamma"]);
        expect(nestedRows(folderRow()).map(shown)).toEqual([true, true]);
    });

    it("shows the no-match message at the root while keeping unmatched rows mounted and hidden", () => {
        renderExternal();
        open(folderRow());
        const mountedRows = rows();
        const message = "No lorebook entries match the search.";
        expect(target.textContent).not.toContain(message);

        search("no such lorebook");

        const notices = [...target.querySelectorAll("span")].filter((span) => span.textContent === message);
        expect(notices).toHaveLength(1);
        expect(notices[0].parentElement).toBe(mountedRows[0].parentElement);
        expect(visibleLabels()).toEqual([]);
        expect(rows()).toHaveLength(mountedRows.length);
        mountedRows.forEach((row, index) => {
            expect(rows()[index]).toBe(row);
            expect(row.isConnected).toBe(true);
            expect(shown(row)).toBe(false);
        });

        search("");
        expect(target.textContent).not.toContain(message);
        expect(rows().every(shown)).toBe(true);
    });

    it("disables drag while filtered on every list and commits a drop after clearing", async () => {
        install({ alpha: library() });
        selectCharacter("alpha");
        render({ submenu: 0 });
        expect(live().map((sortable) => sortable.options.disabled)).toEqual([false]);
        const root = live()[0];

        search("beta");
        expect(root.options.disabled).toBe(true);
        // The forced folder's nested list starts its instance disabled.
        expect(
            live().map((sortable) => [sortable === root, sortable.createdDisabled, sortable.options.disabled]),
        ).toEqual([
            [true, false, true],
            [false, true, true],
        ]);

        // An instance created while filtered by closing a detail (nested and root) is disabled too. Opening Beta
        // keeps its folder open, so the nested list stays mounted (hidden) after the query moves on.
        const beta = nestedRows(folderRow())[0];
        open(beta);
        beta.querySelector("button")!.click();
        flushSync();
        search("excal");
        const sword = rows()[0];
        open(sword);
        const nested = live();
        expect(
            nested.map((sortable) => [sortable === root, sortable.createdDisabled, sortable.options.disabled]),
        ).toEqual([[false, true, true]]);
        sword.querySelector("button")!.click();
        flushSync();
        expect(
            live().map((sortable) => [sortable === nested[0], sortable.createdDisabled, sortable.options.disabled]),
        ).toEqual([
            [true, true, true],
            [false, true, true],
        ]);
        expect(sortables.filter((sortable) => sortable.createdDisabled)).toHaveLength(3);

        search("");
        expect(live().map((sortable) => [sortable.createdDisabled, sortable.options.disabled])).toEqual([
            [true, false],
            [true, false],
        ]);
        expect(visibleLabels()).toEqual(["Sword", "Shield", "Helm", "해적선", "Folder", "Beta", "Gamma"]);

        // Sortable moves the DOM row before calling onEnd. Observe the stored list and the rerender.
        const [first, second] = rows();
        const [list] = liveSortables(first.parentElement);
        vi.useFakeTimers();
        try {
            second.after(first);
            const dropped = list.options.onEnd({ item: first, from: list.el, to: list.el, oldIndex: 0, newIndex: 1 });
            await vi.runAllTimersAsync();
            await dropped;
            flushSync();
        } finally {
            vi.useRealTimers();
        }
        const reordered = ["Shield", "Sword", "Helm", "해적선", "Folder", "Beta", "Gamma"];
        expect(globalLore("alpha").map(({ comment }) => comment)).toEqual(reordered);
        expect(visibleLabels()).toEqual(reordered);
    });

    it("keeps hidden rows mounted with their open details, and an entry renamed under the filter stays shown", () => {
        renderExternal();
        const nested = open(folderRow());
        const beta = nestedRows(folderRow())[0];
        open(beta);

        search("excal");
        expect(shown(folderRow())).toBe(false);
        expect(detail(folderRow())).toBe(nested);
        expect(detail(beta)).not.toBeNull();

        const sword = rows()[0];
        type(open(sword).querySelector("input")!, "Other");
        flushSync();
        expect(visibleLabels()).toEqual(["Other"]);

        search("");
        expect(visibleLabels()).toEqual(["Other", "Shield", "Helm", "해적선", "Folder", "Beta", "Gamma"]);
        expect(detail(folderRow())).toBe(nested);
        expect(detail(beta)).not.toBeNull();
    });

    it("uses the first matching owner id for child names and search", () => {
        const ref = { chaId: "alpha", chatId: "k-alpha" };
        const books = Array.from({ length: 12 }, (_, i) => entry(`Entry ${i}`, { id: String(i) }));
        install({ alpha: [...books, entry("Duplicate", { id: "11" })] });
        selectCharacter(ref.chaId);
        selectChat(ref.chaId, ref.chatId);
        setChatMeta(ref, { localLore: books.map(({ id }) => entry("", { mode: "child", id, alwaysActive: true })) });
        render({ submenu: 1 });
        search("Entry 11");
        expect(visibleLabels()).toEqual(["Entry 11"]);
        search("Duplicate");
        expect(visibleLabels()).toEqual([]);
        globalLore(ref.chaId)[11].id = "other";
        flushSync();
        // Editing the owner does not refilter until the query changes.
        expect(visibleLabels()).toEqual([]);
        search("Dup");
        expect(visibleLabels()).toEqual(["Duplicate"]);
    });

    it("matches a chat's child link on the linked entry, and resets the query when the character, the tab, or the chat changes", () => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "alpha",
                    type: "character",
                    name: "alpha",
                    globalLore: [entry("Sword", { key: "excalibur" }), entry("Dragon", { id: "g1" })],
                    chatPage: 0,
                    chats: [
                        {
                            id: "k1",
                            name: "K1",
                            note: "",
                            localLore: [
                                entry("Lantern"),
                                { ...entry(""), mode: "child", id: "g1", alwaysActive: true } as loreBook,
                            ],
                            message: [],
                        },
                        { id: "k2", name: "K2", note: "", localLore: [entry("Mirror")], message: [] },
                    ],
                },
                {
                    chaId: "beta",
                    type: "character",
                    name: "beta",
                    globalLore: [entry("Sword", { key: "excalibur" }), entry("Shield")],
                    chatPage: 0,
                    chats: [{ id: "k3", name: "K3", note: "", localLore: [], message: [] }],
                },
            ],
        } as any);
        selectCharacter("alpha");
        selectChat("alpha", "k1");
        flushSync();
        const props = reactiveProps({ submenu: 0 });
        instance = mount(LoreBookList, { target, props });
        flushSync();

        search("excal");
        expect(visibleLabels()).toEqual(["Sword"]);
        selectCharacter("beta");
        flushSync();
        expect(filterField().value).toBe("");
        expect(visibleLabels()).toEqual(["Sword", "Shield"]);

        search("shie");
        expect(visibleLabels()).toEqual(["Shield"]);
        selectCharacter("alpha");
        flushSync();
        search("excal");
        expect(visibleLabels()).toEqual(["Sword"]);
        props.submenu = 1;
        flushSync();
        expect(filterField().value).toBe("");
        expect(visibleLabels()).toEqual(["Lantern", "Dragon"]);

        // The child link has empty fields of its own: it matches on the entry it links.
        search("drag");
        expect(visibleLabels()).toEqual(["Dragon"]);
        selectChat("alpha", "k2");
        flushSync();
        expect(filterField().value).toBe("");
        expect(visibleLabels()).toEqual(["Mirror"]);
        expect(unhandled).toEqual([]);
    });

    it("preserves nested subfolder children, orphan order, and cyclic folder keys during drag reorder", async () => {
        install({
            alpha: [
                folder("Parent", "f-parent"),
                entry("ParentItem", { folder: "f-parent" }),
                { ...folder("Sub", "f-sub"), folder: "f-parent" },
                entry("SubItem", { folder: "f-sub" }),
                entry("Orphan", { folder: "f-missing" }),
                { ...folder("CycleA", "f-ca"), folder: "f-cb" },
                { ...folder("CycleB", "f-cb"), folder: "f-ca" },
                entry("CycleChild", { folder: "f-ca" }),
                entry("TopFirst"),
                entry("TopSecond"),
            ],
        });
        selectCharacter("alpha");
        selectChat("alpha", "k-alpha");
        render({ submenu: 0 });

        const topRows = rows();
        const rootList = liveSortables(topRows[0].parentElement)[0];
        vi.useFakeTimers();
        try {
            // Drag TopSecond (last index 9) before TopFirst (index 8).
            const dropped = rootList.options.onEnd({
                item: topRows.at(-1)!,
                from: rootList.el,
                to: rootList.el,
                oldIndex: 9,
                newIndex: 8,
            });
            await vi.runAllTimersAsync();
            await dropped;
            flushSync();
        } finally {
            vi.useRealTimers();
        }

        expect(globalLore("alpha").map(({ comment }) => comment)).toEqual([
            "Parent",
            "ParentItem",
            "Sub",
            "SubItem",
            "Orphan",
            "TopSecond",
            "TopFirst",
            "CycleA",
            "CycleB",
            "CycleChild",
        ]);
    });
});
