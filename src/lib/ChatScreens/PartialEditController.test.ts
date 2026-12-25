// @vitest-environment happy-dom

import { textHash } from "../../../shared/textHash.ts";
import { flushSync, mount, tick, unmount } from "svelte";
import { fromStore, writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The partial editor's translation writes: with a `saveTranslation` callback the controller awaits the
// write, keeps the draft when it is refused or throws, closes only when the edit session that saved is
// still the open one (a cancel or a newer edit started meanwhile leaves the newer editor alone), refuses
// overlapping saves, and never edits the original from a translated view whose translation context is
// missing. Without the callback it dispatches `save` as before, and an original edit still dispatches.

const alerts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { patchMessage } from "src/ts/storage/chatStore.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { press } from "src/ts/tests/pointerPress";
import PartialEditController from "./PartialEditController.svelte";

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

/** An IntersectionObserver that reports every observed element as in view at once. */
class InViewObserver {
    constructor(private readonly callback: (entries: { isIntersecting: boolean; target: Element }[]) => void) {}
    observe(target: Element) {
        this.callback([{ isIntersecting: true, target }]);
    }
    disconnect() {}
}

const mounted: ReturnType<typeof mount>[] = [];
const SOURCE = "Hello world";

type SaveEvent = { newData: string; target: "original" | "translation"; translationKey?: string };

function hoverBlock() {
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 5, clientY: 5, bubbles: true }));
    vi.advanceTimersToNextFrame();
    flushSync();
    expect(document.querySelector<HTMLElement>(".partial-edit-btn-wrapper")?.style.display).toBe("flex");
}

function render(props: {
    translatedView?: boolean;
    context?: () => Promise<{ key: string; data: string } | null>;
    saveTranslation?: (newData: string, key: string) => Promise<boolean> | boolean;
    /** The message's source (default `SOURCE`) and its rendered HTML (default one paragraph of it). */
    source?: string;
    html?: string;
    /** Which rendered block the pointer is over (default the first paragraph). */
    hovered?: (bodyRoot: HTMLElement) => HTMLElement;
    dragEditEnabled?: boolean;
    chatRef?: { chaId: string; chatId: string };
    /** A body another controller already has (default a new one built from `html`). */
    body?: HTMLElement;
}) {
    const source = props.source ?? SOURCE;
    const target = document.createElement("div");
    document.body.appendChild(target);
    const bodyRoot = props.body ?? document.createElement("div");
    if (!props.body) {
        bodyRoot.innerHTML = props.html ?? `<p>${source}</p>`;
        target.appendChild(bodyRoot);
    }
    // Props the test can change while the controller is mounted.
    const modes = writable({ block: true, drag: props.dragEditEnabled ?? false });
    const currentModes = fromStore(modes);
    const block = props.hovered?.(bodyRoot) ?? bodyRoot.querySelector("p")!;
    // The hover detection asks the document what is under the pointer.
    vi.spyOn(document, "elementFromPoint").mockReturnValue(block);
    const saved: SaveEvent[] = [];
    const instance = mount(PartialEditController, {
        target,
        props: {
            chatRef: props.chatRef,
            messageId: props.chatRef ? "reply" : undefined,
            messageData: source,
            bodyRoot,
            get blockEditEnabled() {
                return currentModes.current.block;
            },
            get dragEditEnabled() {
                return currentModes.current.drag;
            },
            translatedView: props.translatedView ?? false,
            getTranslationEditContext: props.context,
            saveTranslation: props.saveTranslation,
        },
        events: {
            save: (event: CustomEvent<SaveEvent>) => {
                saved.push(event.detail);
            },
        },
    });
    mounted.push(instance);
    flushSync();

    const query = <T extends Element>(selector: string) => document.querySelector<T>(selector);
    const anyModal = () =>
        query(".partial-edit-modal") ??
        query(".partial-delete-modal") ??
        query(".partial-match-failed-modal") ??
        query(".partial-match-selection-modal");
    /** Waits for the editor or a modal, then (unless `settle` is false) for the editor's focus and scroll timers. */
    const opened = async ({ settle = true } = {}) => {
        // Drain async matching and Svelte bindings before advancing the focus and scroll timers.
        await vi.advanceTimersByTimeAsync(0);
        expect(anyModal()).not.toBeNull();
        // `proceedWithEdit` focuses the textarea 10 ms after opening and scrolls its buttons 200 ms later.
        if (settle) {
            await vi.advanceTimersByTimeAsync(10);
            await vi.advanceTimersByTimeAsync(200);
            const area = query<HTMLTextAreaElement>(".partial-edit-textarea");
            if (area) {
                expect(document.activeElement).toBe(area);
                const buttons = area.closest(".partial-edit-modal")!.querySelector(".partial-edit-buttons");
                expect(buttons).not.toBeNull();
                expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(buttons);
            }
        }
    };
    /** Hovers the block and clicks its edit (or delete) button, then `opened`. */
    const start = async (action: "edit" | "delete", { settle = true } = {}) => {
        hoverBlock();
        query<HTMLButtonElement>(`.partial-edit-btn-${action}`)!.click();
        await opened({ settle });
    };
    /** Selects the first `text` of the rendered body as a drag would; it may cross elements. */
    const select = (text: string) => {
        const walker = document.createTreeWalker(bodyRoot, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const from = bodyRoot.textContent!.indexOf(text);
        const to = from + text.length;
        let offset = 0;
        let node: Node | null;
        while ((node = walker.nextNode())) {
            const end = offset + node.textContent!.length;
            if (from >= offset && from < end) range.setStart(node, from - offset);
            if (to > offset && to <= end) range.setEnd(node, to - offset);
            offset = end;
        }
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        expect(window.getSelection()!.toString()).toBe(text);
        document.dispatchEvent(new Event("selectionchange"));
    };
    /**
     * Selects `text`, lets the controller's debounce see it, and clicks the drag edit (or delete)
     * button, then `opened`.
     */
    const dragStart = async (text: string, action: "edit" | "delete") => {
        select(text);
        await vi.advanceTimersToNextTimerAsync();
        expect(query<HTMLElement>(".partial-edit-drag-btn-wrapper")?.style.display).toBe("flex");
        query<HTMLButtonElement>(`.partial-edit-drag-btn-wrapper .partial-edit-btn-${action}`)!.click();
        await opened();
    };
    /** The chooser's rows, with the source text each one would edit. */
    const choices = () =>
        Array.from(document.querySelectorAll(".partial-match-selection-modal .match-item")).map((item) =>
            item.querySelector(".match-text")!.textContent!.trim(),
        );
    const choose = async (index: number) => {
        document.querySelectorAll<HTMLElement>(".partial-match-selection-modal .match-item")[index]!.click();
        flushSync();
        expect(query(".partial-match-selection-modal")).toBeNull();
        await opened();
    };
    const confirmDelete = () => {
        query<HTMLButtonElement>(".partial-delete-confirm-btn")!.click();
        flushSync();
    };
    const textarea = () => query<HTMLTextAreaElement>(".partial-edit-textarea");
    const type = (text: string) => {
        const area = textarea()!;
        area.value = text;
        area.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const save = () => {
        query<HTMLButtonElement>(".partial-edit-modal .partial-edit-save-btn")!.click();
        flushSync();
    };
    const cancel = () => {
        query<HTMLButtonElement>(".partial-edit-modal .partial-edit-cancel-btn")!.click();
        flushSync();
    };
    const setModes = (next: { block: boolean; drag: boolean }) => {
        modes.set(next);
        flushSync();
    };
    const remove = async () => {
        await unmount(instance);
        mounted.splice(mounted.indexOf(instance), 1);
        target.remove();
    };
    return {
        saved,
        start,
        select,
        dragStart,
        setModes,
        choices,
        choose,
        confirmDelete,
        textarea,
        type,
        save,
        cancel,
        query,
        block,
        bodyRoot,
        remove,
    };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    vi.spyOn(Element.prototype, "scrollIntoView");
    alerts.error.mockReset();
    vi.stubGlobal("IntersectionObserver", InViewObserver);
    installFlatDatabase({ zoomsize: 100, lineHeight: 1.25 });
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) {
        await unmount(instance);
    }
    // Happy DOM retains a drag range after unmount, which suppresses block hover on the next row.
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("PartialEditController block hover", () => {
    it.each(["editor", "chooser"])("leaves block contents in place when cancelling the %s", async (modal) => {
        const ui = render({
            source: modal === "editor" ? SOURCE : SOURCE + " " + SOURCE,
            html: `<p><video></video>${SOURCE}</p>`,
        });
        const video = ui.block.firstChild;
        await ui.start("edit");
        expect(ui.query(modal === "editor" ? ".partial-edit-modal" : ".partial-match-selection-modal")).not.toBeNull();
        ui.query<HTMLButtonElement>(".partial-edit-cancel-btn")!.click();
        flushSync();
        expect(ui.query(".partial-edit-overlay")).toBeNull();
        expect(ui.block.firstChild).toBe(video);
        expect(ui.saved).toEqual([]);
    });

    it("measures a stable block once across ten frames and hides hover when text becomes blank", () => {
        const frames = new Map<number, FrameRequestCallback>();
        let nextFrameId = 0;
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
            frames.set(++nextFrameId, callback);
            return nextFrameId;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

        const ui = render({
            html: "<p><audio></audio><em>Hello world</em><button><b>Play</b></button></p>",
            hovered: (root) => root.querySelector("em")!,
        });
        const paragraph = ui.block.closest("p")!;
        // happy-dom has no layout. Give the paragraph a rectangle, then count calls through that stub.
        paragraph.getBoundingClientRect = () => new DOMRect(100, 100, 300, 100);
        const rect = vi.spyOn(paragraph, "getBoundingClientRect");
        const move = (offset: number) => {
            document.dispatchEvent(
                new MouseEvent("mousemove", { clientX: 120 + offset, clientY: 120 + offset, bubbles: true }),
            );
            expect(frames.size).toBe(1);
            const pending = [...frames.values()];
            frames.clear();
            for (const callback of pending) callback(0);
            flushSync();
        };

        for (let i = 0; i < 10; i++) move(i);

        expect(rect).toHaveBeenCalledTimes(1);
        expect(ui.query<HTMLElement>(".partial-edit-btn-wrapper")!.style.display).toBe("flex");

        // The pointer still hits the same child and paragraph, but the cached positive result is now stale.
        ui.block.textContent = "   ";
        move(10);
        expect(ui.query<HTMLElement>(".partial-edit-btn-wrapper")!.style.display).toBe("none");
    });
});

describe("PartialEditController translation writes", () => {
    it("awaits the callback, refuses an overlapping save, and a save that ends after a cancel and a newer edit leaves the newer editor alone", async () => {
        const first = deferred<boolean>();
        const saveTranslation = vi.fn(() => first.promise);
        const ui = render({
            translatedView: true,
            context: async () => ({ key: "stored:1", data: SOURCE }),
            saveTranslation,
        });

        await ui.start("edit");
        expect(ui.textarea()!.value).toBe(SOURCE);
        ui.type("Hola world");
        ui.save();
        ui.save();
        await tick();
        expect(saveTranslation).toHaveBeenCalledTimes(1);
        expect(saveTranslation).toHaveBeenCalledWith("Hola world", "stored:1");
        // Still open while the write runs.
        expect(ui.query(".partial-edit-modal")).not.toBeNull();

        ui.cancel();
        expect(ui.query(".partial-edit-modal")).toBeNull();

        await ui.start("edit");
        ui.type("A newer draft");
        first.resolve(true);
        await tick();
        await vi.advanceTimersByTimeAsync(0);
        // The first save's completion does not close the editor opened after it.
        expect(ui.query(".partial-edit-modal")).not.toBeNull();
        expect(ui.textarea()!.value).toBe("A newer draft");
        expect(ui.saved).toEqual([]);
    });

    it("keeps the draft open when the write is refused, alerts and keeps it when the callback throws, and closes when it is taken", async () => {
        let outcome: "refuse" | "throw" | "take" = "refuse";
        const saveTranslation = vi.fn(async () => {
            if (outcome === "throw") {
                throw new Error("write exploded");
            }
            return outcome === "take";
        });
        const ui = render({
            translatedView: true,
            context: async () => ({ key: "stored:7", data: SOURCE }),
            saveTranslation,
        });

        await ui.start("edit");
        ui.type("Draft one");
        ui.save();
        await vi.waitFor(() => expect(saveTranslation).toHaveBeenCalledTimes(1));
        await tick();
        expect(ui.query(".partial-edit-modal")).not.toBeNull();
        expect(ui.textarea()!.value).toBe("Draft one");
        expect(alerts.error).not.toHaveBeenCalled();

        outcome = "throw";
        ui.save();
        await vi.waitFor(() => expect(alerts.error).toHaveBeenCalledWith("write exploded"));
        await tick();
        expect(ui.query(".partial-edit-modal")).not.toBeNull();
        expect(ui.textarea()!.value).toBe("Draft one");

        outcome = "take";
        ui.save();
        await vi.waitFor(() => expect(ui.query(".partial-edit-modal")).toBeNull());
        expect(saveTranslation).toHaveBeenCalledTimes(3);
        expect(saveTranslation).toHaveBeenLastCalledWith("Draft one", "stored:7");
        // Taken by the callback: nothing is dispatched.
        expect(ui.saved).toEqual([]);
    });

    it("shows the match failure instead of editing the original when a translated view has no translation context", async () => {
        const saveTranslation = vi.fn(async () => true);
        const ui = render({ translatedView: true, context: async () => null, saveTranslation });
        await ui.start("edit");
        expect(ui.query(".partial-match-failed-modal")).not.toBeNull();
        expect(ui.query(".partial-edit-modal")).toBeNull();
        expect(saveTranslation).not.toHaveBeenCalled();
        expect(ui.saved).toEqual([]);
    });

    it.each([true, false])(
        "closes the translated delete dialog without a fallback save when the callback returns %s",
        async (taken) => {
            const saveTranslation = vi.fn(async () => taken);
            const ui = render({
                translatedView: true,
                context: async () => ({ key: "stored:2", data: SOURCE }),
                saveTranslation,
            });
            await ui.start("delete");
            expect(ui.query(".partial-delete-modal")).not.toBeNull();
            ui.confirmDelete();
            await vi.advanceTimersByTimeAsync(0);
            expect(saveTranslation).toHaveBeenCalledExactlyOnceWith("", "stored:2");
            expect(ui.query(".partial-delete-modal")).toBeNull();
            expect(ui.saved).toEqual([]);
        },
    );

    it("without a callback a translation edit is dispatched as `save` with its key and closes, as before", async () => {
        const ui = render({
            translatedView: true,
            context: async () => ({ key: "llm:abc:Hello world", data: SOURCE }),
        });
        await ui.start("edit");
        ui.type("Hola world");
        ui.save();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0]).toEqual({
            newData: "Hola world",
            target: "translation",
            translationKey: "llm:abc:Hello world",
        });
        expect(ui.query(".partial-edit-modal")).toBeNull();
    });

    it("an editor closed before its scroll timer runs leaves the timer nothing to do (no error)", async () => {
        const timers = vi.spyOn(globalThis, "setTimeout");
        const ui = render({ translatedView: false });
        await ui.start("edit", { settle: false });
        await vi.advanceTimersByTimeAsync(10);
        expect(document.activeElement).toBe(ui.textarea());
        expect(timers).toHaveBeenCalledWith(expect.any(Function), 200);
        expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
        ui.cancel();
        await tick();
        expect(ui.query(".partial-edit-modal")).toBeNull();
        // The 10 ms focus timer saw the editor; its 200 ms scroll timer runs after the editor closed.
        // An error thrown there fails the run as an unhandled error.
        await vi.advanceTimersByTimeAsync(200);
        expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
        expect(ui.saved).toEqual([]);
    });

    it("an original edit dispatches `save` on the original and never calls the translation callback", async () => {
        const saveTranslation = vi.fn(async () => true);
        const ui = render({
            translatedView: false,
            context: async () => ({ key: "stored:9", data: "X" }),
            saveTranslation,
        });
        await ui.start("edit");
        expect(ui.textarea()!.value).toBe(SOURCE);
        ui.type("Hello there");
        ui.save();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0]).toEqual({ newData: "Hello there", target: "original", translationKey: undefined });
        expect(saveTranslation).not.toHaveBeenCalled();
        expect(ui.query(".partial-edit-modal")).toBeNull();
    });
});

// Occurrence targeting: two identical rendered blocks on one source line are offered as a choice and
// the chosen one is the one edited or deleted; a drag selection ending in a typographic ellipsis
// edits exactly the selection.
describe("PartialEditController occurrence targeting", () => {
    const TWO_BLOCKS = "<p>Hello</p><p>Hello</p>";
    const second = (bodyRoot: HTMLElement) => bodyRoot.querySelectorAll("p")[1] as HTMLElement;

    it("editing the second of two identical blocks on one line offers both and edits the chosen one", async () => {
        const ui = render({ source: TWO_BLOCKS, html: TWO_BLOCKS, hovered: second });
        await ui.start("edit");
        expect(ui.query(".partial-edit-modal")).toBeNull();
        expect(ui.choices()).toEqual(["Hello", "Hello"]);
        await ui.choose(1);
        expect(ui.textarea()!.value).toBe("Hello");
        ui.type("EDIT");
        ui.save();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0].newData).toBe("<p>Hello</p><p>EDIT</p>");
    });

    it("deleting the second of two identical blocks on one line removes the chosen one", async () => {
        const ui = render({ source: TWO_BLOCKS, html: TWO_BLOCKS, hovered: second });
        await ui.start("delete");
        expect(ui.query(".partial-delete-modal")).toBeNull();
        expect(ui.choices()).toHaveLength(2);
        await ui.choose(1);
        expect(ui.query(".partial-delete-modal")).not.toBeNull();
        ui.confirmDelete();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        // The block's range is its text (the matcher maps rendered text, not tags), so the chosen
        // paragraph is emptied and the first one is untouched.
        expect(ui.saved[0].newData).toBe("<p>Hello</p><p></p>");
    });

    it("a drag selection ending in an ellipsis edits the selection and keeps the character after it", async () => {
        // happy-dom's ranges have no layout; the controller hides the button for a rect without size.
        vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 40, 16));
        const ui = render({ source: "Wait…Next", dragEditEnabled: true });
        await ui.dragStart("Wait…", "edit");
        expect(ui.textarea()!.value).toBe("Wait…");
        ui.type("EDIT");
        ui.save();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0].newData).toBe("EDITNext");
    });

    it("block-delete of paragraph 3 with shared openings preserves paragraphs 1 and 2", async () => {
        const p1 = "She stepped quietly into the old library and checked the shelves.";
        const p2 = "She stepped quietly into the sunlit garden and counted the roses.";
        const p3 = "She stepped quietly into the *hidden* cellar and lit a small lantern.";
        const source = `${p1}\n\n${p2}\n\n${p3}`;
        const html = `<p>${p1}</p><p>${p2}</p><p>She stepped quietly into the <em>hidden</em> cellar and lit a small lantern.</p>`;
        const ui = render({ source, html, hovered: (root) => root.querySelectorAll("p")[2]! });
        await ui.start("delete");
        expect(ui.query(".partial-delete-modal")).not.toBeNull();
        ui.confirmDelete();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0].newData).toBe(`${p1}\n\n${p2}`);
    });

    describe("a passage found only approximately", () => {
        const before = "The rain had not stopped since the morning, and the street below the window was empty. ";
        const emphasized = "She paused for a moment, holding her breath,";
        const after =
            " and looked at the letter on the table. Nobody had opened it in all those years, although everyone in the " +
            "house knew who had sent it. The seal was still whole and the paper had turned yellow at the corners. " +
            "Downstairs the clock struck nine. She put the letter back into the drawer, locked it, and walked to the " +
            "window to see whether the carriage had arrived. The yard was dark and nothing moved between the trees, " +
            "so she sat down again and waited.";
        const source = `${before}*${emphasized}*${after}`;
        const html = `<p>${before}<em>${emphasized}</em>${after}</p>`;
        const asked = (ui: ReturnType<typeof render>) => ui.query(".partial-delete-preview")!.textContent!.trim();

        // From "paused" both ends of the passage are found; from "breath" the closing marker is in the way.
        it.each(["paused", "breath"])(
            "leaves the text after a selection dragged from '%s' and asks with all of the text that goes",
            async (first) => {
                vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 10, 40, 16));
                const ui = render({ source, html, dragEditEnabled: true });
                const rendered = before + emphasized + after;
                const from = rendered.indexOf(first);
                await ui.dragStart(rendered.slice(from, from + 250), "delete");
                const question = asked(ui);
                ui.confirmDelete();
                await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
                const { newData } = ui.saved[0];
                expect.soft(newData.slice(-150)).toBe(rendered.slice(-150));
                expect(source.replace(question, "")).toBe(newData);
            },
        );

        it("asks with all of a long block", async () => {
            const ui = render({ source, html });
            await ui.start("delete");
            expect(asked(ui)).toBe(source);
            ui.confirmDelete();
            await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
            expect(ui.saved[0].newData).toBe("");
        });
    });

    it("opens the chooser for two identical emphasis paragraphs and edits the chosen one", async () => {
        const line = "She walked *quietly* into the room.";
        const source = `${line}\n\n${line}`;
        const html =
            "<p>She walked <em>quietly</em> into the room.</p><p>She walked <em>quietly</em> into the room.</p>";
        const ui = render({ source, html, hovered: (root) => root.querySelectorAll("p")[1]! });
        await ui.start("edit");
        expect(ui.query(".partial-edit-modal")).toBeNull();
        expect(ui.choices()).toEqual([line, line]);
        await ui.choose(1);
        ui.type("She ran quickly into the hall.");
        ui.save();
        await vi.waitFor(() => expect(ui.saved).toHaveLength(1));
        expect(ui.saved[0].newData).toBe(`${line}\n\nShe ran quickly into the hall.`);
    });
});

describe("retained paragraph edits", () => {
    const chatRef = { chaId: "c", chatId: "paragraph-drafts" };

    beforeEach(() => {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    chats: [
                        { id: chatRef.chatId, message: [{ chatId: "reply", role: "char", data: "Opening\n\nEnding" }] },
                    ],
                },
            ],
            zoomsize: 100,
            lineHeight: 1.25,
        });
    });

    const leaving = [
        { way: "a press beside the window", leave: () => press(document.querySelector(".partial-edit-overlay")!) },
        {
            way: "Escape",
            leave: () =>
                document
                    .querySelector(".partial-edit-textarea")!
                    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        },
    ];

    it.each(leaving)("brings typed text back to the same paragraph after $way, until Cancel", async ({ leave }) => {
        const row = render({ chatRef, source: "Opening\n\nEnding", html: "<p>Opening</p><p>Ending</p>" });
        await row.start("edit", { settle: false });
        row.type("My opening");
        leave();
        flushSync();
        expect(row.query(".partial-edit-modal")).toBeNull();
        expect(row.saved).toEqual([]);
        await row.start("edit", { settle: false });
        expect(row.textarea()?.value).toBe("My opening");
        row.cancel();
        await row.start("edit", { settle: false });
        expect(row.textarea()?.value).toBe("Opening");
    });

    it.each(leaving)("keeps nothing of a paragraph left unchanged by $way", async ({ leave }) => {
        const row = render({ chatRef, source: "Opening\n\nEnding", html: "<p>Opening</p><p>Ending</p>" });
        await row.start("edit", { settle: false });
        leave();
        await row.remove();

        const rewritten = render({
            chatRef,
            source: "An outside rewrite\n\nEnding",
            html: "<p>An outside rewrite</p><p>Ending</p>",
        });
        await rewritten.start("edit", { settle: false });
        expect(rewritten.textarea()?.value).toBe("An outside rewrite");
    });

    it("recovers a paragraph after the row is replaced and saves it alongside the outside edit", async () => {
        const row = render({ chatRef, source: "Opening\n\nEnding", html: "<p>Opening</p><p>Ending</p>" });
        await row.start("edit", { settle: false });
        row.type("My opening");
        await row.remove();

        const replacement = render({
            chatRef,
            source: "Opening\n\nNew ending",
            html: "<p>Opening</p><p>New ending</p>",
        });
        await replacement.start("edit", { settle: false });
        expect(replacement.textarea()?.value).toBe("My opening");
        replacement.cancel();
        await replacement.start("edit", { settle: false });
        expect(replacement.textarea()?.value).toBe("Opening");
        replacement.type("My opening");
        replacement.save();
        expect(replacement.saved).toEqual([
            {
                newData: "My opening\n\nNew ending",
                target: "original",
                translationKey: undefined,
                textExpectation: {
                    expectBaseLength: "Opening\n\nNew ending".length,
                    expectBaseHash: textHash("Opening\n\nNew ending"),
                    expectCandidateId: null,
                },
            },
        ]);
    });

    it.each(leaving)("saves text kept after $way although another paragraph was edited since", async ({ leave }) => {
        const row = render({ chatRef, source: "Opening\n\nEnding", html: "<p>Opening</p><p>Ending</p>" });
        await row.start("edit", { settle: false });
        row.type("My opening");
        leave();
        await row.remove();

        const source = "Opening\n\nNew ending";
        const replacement = render({ chatRef, source, html: "<p>Opening</p><p>New ending</p>" });
        await replacement.start("edit", { settle: false });
        expect(replacement.textarea()?.value).toBe("My opening");
        expect(replacement.query('.partial-edit-modal [role="status"]')).toBeNull();
        replacement.save();
        expect(replacement.saved).toMatchObject([
            {
                newData: "My opening\n\nNew ending",
                textExpectation: { expectBaseLength: source.length, expectBaseHash: textHash(source) },
            },
        ]);
    });

    it("keeps the draft from a removed repeat away from the remaining repeated paragraph", async () => {
        const row = render({
            chatRef,
            source: "Repeat\n\nRepeat\n\nEnding",
            html: "<p>Repeat</p><p>Repeat</p><p>Ending</p>",
        });
        await row.start("edit", { settle: false });
        expect(row.choices()).toEqual(["Repeat", "Repeat"]);
        await row.choose(0);
        row.type("Draft on the first repeat");
        await row.remove();

        const replacement = render({ chatRef, source: "Repeat\n\nEnding", html: "<p>Repeat</p><p>Ending</p>" });
        await replacement.start("edit", { settle: false });
        replacement.save();
        expect(replacement.saved).toEqual([
            {
                newData: "Repeat\n\nEnding",
                target: "original",
                translationKey: undefined,
                textExpectation: {
                    expectBaseLength: "Repeat\n\nEnding".length,
                    expectBaseHash: textHash("Repeat\n\nEnding"),
                    expectCandidateId: null,
                },
            },
        ]);
    });

    it("recovers an overwritten paragraph between unchanged neighbors and shows the overwrite notice", async () => {
        const hovered = (bodyRoot: HTMLElement) => bodyRoot.querySelectorAll("p")[1];
        const row = render({
            chatRef,
            source: "Opening\n\nMiddle\n\nEnding",
            html: "<p>Opening</p><p>Middle</p><p>Ending</p>",
            hovered,
        });
        await row.start("edit", { settle: false });
        row.type("My middle paragraph");
        await row.remove();

        const replacement = render({
            chatRef,
            source: "Opening\n\nAn outside rewrite\n\nEnding",
            html: "<p>Opening</p><p>An outside rewrite</p><p>Ending</p>",
            hovered,
        });
        await replacement.start("edit", { settle: false });
        expect(replacement.textarea()?.value).toBe("My middle paragraph");
        expect(replacement.query('.partial-edit-modal [role="status"]')?.textContent?.trim()).toBe(
            language.messageEditorChangedElsewhere,
        );
        replacement.save();
        expect(replacement.saved).toEqual([
            {
                newData: "Opening\n\nMy middle paragraph\n\nEnding",
                target: "original",
                translationKey: undefined,
                textExpectation: {
                    expectBaseLength: "Opening\n\nAn outside rewrite\n\nEnding".length,
                    expectBaseHash: textHash("Opening\n\nAn outside rewrite\n\nEnding"),
                    expectCandidateId: null,
                },
            },
        ]);
    });

    it("saves a paragraph typed before the reply had rerolls into the first of them", async () => {
        const source = "Opening\n\nEnding";
        const generationInfo = { generationId: "first" };
        patchMessage(chatRef, "reply", { generationInfo });
        const first = { chatRef, source, html: "<p>Opening</p><p>Ending</p>" };
        const row = render(first);
        await row.start("edit", { settle: false });
        row.type("My opening");
        await row.remove();

        const candidates = [
            { id: "first", data: source, generationInfo },
            { id: "second", data: "Another reply" },
        ];
        patchMessage(chatRef, "reply", { candidates, selected: 0 });
        const replacement = render(first);
        await replacement.start("edit", { settle: false });
        expect(replacement.textarea()?.value).toBe("My opening");
        replacement.save();
        expect(replacement.saved).toMatchObject([
            { newData: "My opening\n\nEnding", textExpectation: { expectCandidateId: "first" } },
        ]);
    });

    it.each([
        { place: "first", index: 0, saved: "My words\n\nEnding, continued", changed: false },
        { place: "last", index: 1, saved: "Opening\n\nMy words", changed: true },
    ])(
        "recovers the $place paragraph once the reply was continued and saves it into the continued text",
        async ({ index, saved, changed }) => {
            const hovered = (bodyRoot: HTMLElement) => bodyRoot.querySelectorAll("p")[index];
            const info = (generationId: string) => ({ generationInfo: { generationId } });
            patchMessage(chatRef, "reply", info("first"));
            const row = render({ chatRef, source: "Opening\n\nEnding", html: "<p>Opening</p><p>Ending</p>", hovered });
            await row.start("edit", { settle: false });
            row.type("My words");
            await row.remove();

            const source = "Opening\n\nEnding, continued";
            patchMessage(chatRef, "reply", { data: source, ...info("continue") });
            const continued = render({
                chatRef,
                source,
                html: "<p>Opening</p><p>Ending, continued</p>",
                hovered,
            });
            await continued.start("edit", { settle: false });
            expect(continued.textarea()?.value).toBe("My words");
            const notice = continued.query('.partial-edit-modal [role="status"]')?.textContent?.trim();
            expect(notice).toBe(changed ? language.messageEditorChangedElsewhere : undefined);
            continued.save();
            expect(continued.saved).toEqual([
                {
                    newData: saved,
                    target: "original",
                    translationKey: undefined,
                    textExpectation: {
                        expectBaseLength: source.length,
                        expectBaseHash: textHash(source),
                        expectCandidateId: null,
                    },
                },
            ]);
        },
    );
});

describe("the hover buttons over a dialog", () => {
    // The buttons live on `document.body`, above the chat screen's stacking context (`isolate`) that
    // holds the dialogs: a dialog opens with them hidden, or they would stay clickable over it.
    const wrapper = () => document.querySelector<HTMLElement>(".partial-edit-btn-wrapper");

    it("hides them when the match failure opens", async () => {
        const ui = render({
            translatedView: true,
            context: async () => null,
            saveTranslation: vi.fn(async () => true),
        });
        await ui.start("edit", { settle: false });
        expect(ui.query(".partial-match-failed-modal")).not.toBeNull();
        expect(wrapper()!.style.display).toBe("none");
    });

    it("hides them again when a hover showed them while the translation context loaded", async () => {
        const context = deferred<null>();
        const ui = render({
            translatedView: true,
            context: () => context.promise,
            saveTranslation: vi.fn(async () => true),
        });
        hoverBlock();
        ui.query<HTMLButtonElement>(".partial-edit-btn-edit")!.click();
        hoverBlock();
        context.resolve(null);
        await vi.advanceTimersByTimeAsync(0);
        expect(ui.query(".partial-match-failed-modal")).not.toBeNull();
        expect(wrapper()!.style.display).toBe("none");
    });
});

// The rows near the viewport share one set of document listeners. happy-dom has no layout, so each row
// gets a rectangle of its own, and a shown button is told apart by the left edge of the row it is for.
describe("the edit buttons of several rows", () => {
    type Row = ReturnType<typeof render>;
    const TEXTS = ["First row text", "Second row text", "Third row text"];
    const LEFTS = [100, 200, 300];
    let rows: Row[];

    const rectOf = (element: Element) => element.getBoundingClientRect();

    /** Mounts a row in both modes at place `index`; with `body`, a second controller for that body. */
    function addRow(index: number, body?: HTMLElement) {
        const row = render({ source: TEXTS[index], dragEditEnabled: true, body });
        // 72px wide: the drag button is centered under the selection and is as wide.
        row.block.getBoundingClientRect = () => new DOMRect(LEFTS[index], 100 + index * 200, 72, 40);
        rows.push(row);
        vi.mocked(document.elementFromPoint).mockImplementation(
            (x, y) =>
                rows
                    .map(({ block }) => block)
                    .find((block) => {
                        const rect = rectOf(block);
                        return (
                            block.isConnected && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
                        );
                    }) ?? null,
        );
        return row;
    }

    const movePointerTo = (row: Row) => {
        const rect = rectOf(row.block);
        document.dispatchEvent(
            new MouseEvent("mousemove", { clientX: rect.left + 20, clientY: rect.top + 20, bubbles: true }),
        );
    };
    const selectIn = (row: Row) => row.select(row.block.textContent!);
    const settleFrame = () => void vi.advanceTimersToNextFrame();
    const settleSelection = () => void vi.advanceTimersByTime(150);

    /** The left edges of the rows whose block (or drag) button shows. */
    const shown = (mode: "block" | "drag") =>
        [...document.querySelectorAll<HTMLElement>(".partial-edit-btn-wrapper")]
            .filter((button) => button.classList.contains("partial-edit-drag-btn-wrapper") === (mode === "drag"))
            .filter((button) => button.style.display === "flex")
            .map((button) => parseFloat(button.style.left));

    /** Shows both buttons of the first row. Hovering shows nothing while text is selected, so the selection goes first. */
    const showBoth = (row: Row) => {
        selectIn(row);
        settleSelection();
        window.getSelection()!.removeAllRanges();
        movePointerTo(row);
        settleFrame();
        expect([shown("block"), shown("drag")]).toEqual([[LEFTS[0]], [LEFTS[0]]]);
    };

    beforeEach(() => {
        rows = [];
        vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
            return rectOf(this.startContainer.parentElement!);
        });
    });

    it.each(["block", "drag"] as const)("turning %s mode off hides its button and leaves the other mode's", (off) => {
        const row = addRow(0);
        showBoth(row);
        row.setModes({ block: off !== "block", drag: off !== "drag" });
        expect(shown(off)).toEqual([]);
        expect(shown(off === "block" ? "drag" : "block")).toEqual([100]);
    });

    it("listens once on the document per event type however many rows are mounted, and not at all after the last leaves", async () => {
        const types = ["mousemove", "scroll", "selectionchange", "mousedown"] as const;
        const live = Object.fromEntries(types.map((type) => [type, new Set<string>()]));
        const ids = new Map<unknown, number>();
        // The DOM tells listeners of a type apart by function and capture.
        const identity = (listener: unknown, options: unknown) => {
            if (!ids.has(listener)) ids.set(listener, ids.size);
            const capture = typeof options === "object" ? !!(options as { capture?: boolean })?.capture : !!options;
            return `${ids.get(listener)}:${capture}`;
        };
        const { addEventListener, removeEventListener } = document;
        vi.spyOn(document, "addEventListener").mockImplementation((type: string, listener: any, options?: any) => {
            live[type]?.add(identity(listener, options));
            addEventListener.call(document, type, listener, options);
        });
        vi.spyOn(document, "removeEventListener").mockImplementation((type: string, listener: any, options?: any) => {
            live[type]?.delete(identity(listener, options));
            removeEventListener.call(document, type, listener, options);
        });
        const counts = () => types.map((type) => live[type].size);

        const [first, second, third] = [addRow(0), addRow(1), addRow(2)];
        expect(counts()).toEqual([1, 1, 1, 1]);
        await second.remove();
        await first.remove();
        expect(counts()).toEqual([1, 1, 1, 1]);
        await third.remove();
        expect(counts()).toEqual([0, 0, 0, 0]);
    });

    it("looks under the pointer once per frame and shows the button on the row found there only", () => {
        const [first, , third] = [addRow(0), addRow(1), addRow(2)];
        const lookups = vi.mocked(document.elementFromPoint);
        lookups.mockClear();

        movePointerTo(third);
        movePointerTo(first);
        settleFrame();
        expect(lookups).toHaveBeenCalledTimes(1);
        expect(shown("block")).toEqual([100]);

        movePointerTo(third);
        settleFrame();
        expect(lookups).toHaveBeenCalledTimes(2);
        expect(shown("block")).toEqual([300]);
    });

    it("shows the drag button on the row holding the selection only and moves it with the selection", () => {
        const [first, , third] = [addRow(0), addRow(1), addRow(2)];
        selectIn(first);
        settleSelection();
        expect(shown("drag")).toEqual([100]);
        selectIn(third);
        settleSelection();
        expect(shown("drag")).toEqual([300]);
    });

    it("hides both buttons when a container around the row scrolls, whose scroll event does not bubble", () => {
        const row = addRow(0);
        showBoth(row);
        row.bodyRoot.parentElement!.dispatchEvent(new Event("scroll", { bubbles: false }));
        expect([shown("block"), shown("drag")]).toEqual([[], []]);
    });

    it("hides the drag button on a mousedown outside it and keeps it on its own, so the click edits the selection", async () => {
        const row = addRow(0);
        const press = (element: Element) => element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        selectIn(row);
        settleSelection();
        expect(shown("drag")).toEqual([100]);
        press(row.block);
        expect(shown("drag")).toEqual([]);

        selectIn(row);
        settleSelection();
        const edit = row.query<HTMLButtonElement>(".partial-edit-drag-btn-wrapper .partial-edit-btn-edit")!;
        press(edit);
        expect(shown("drag")).toEqual([100]);
        edit.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(row.textarea()?.value).toBe(TEXTS[0]);
    });

    it.each([
        { pending: "pointer frame", mode: "block", act: movePointerTo, settle: settleFrame },
        { pending: "selection debounce", mode: "drag", act: selectIn, settle: settleSelection },
    ] as const)(
        "a row leaving during a pending $pending stops neither the rows left nor one mounted after the last",
        async ({ mode, act, settle }) => {
            const [first, second] = [addRow(0), addRow(1)];
            act(second);
            await first.remove();
            settle();
            expect(shown(mode)).toEqual([200]);

            act(second);
            await second.remove();
            expect(shown(mode)).toEqual([]);
            const next = addRow(2);
            act(next);
            settle();
            expect(shown(mode)).toEqual([300]);
        },
    );

    it("a new controller for the same body keeps working when the old one is destroyed after it mounted", async () => {
        const old = addRow(0);
        const replacement = addRow(0, old.bodyRoot);
        // The body outlives the old controller's own container.
        document.body.appendChild(old.bodyRoot);
        await old.remove();

        movePointerTo(replacement);
        settleFrame();
        expect(shown("block")).toEqual([100]);
        selectIn(replacement);
        settleSelection();
        expect(shown("drag")).toEqual([100]);
    });
});
