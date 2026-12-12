// @vitest-environment happy-dom

import { flushSync } from "svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./Chat.svelte", async () => (await import("./tests/chatsRowsFixtures.svelte")).createChatRowMock());
vi.mock("src/ts/storage/settingsViews.svelte", async () =>
    (await import("./tests/chatsRowsFixtures.svelte")).createRowSettingsMock(),
);
vi.mock("src/ts/characters", async () => (await import("./tests/chatsRowsFixtures.svelte")).createRowCharactersMock());
vi.mock("src/ts/stores.svelte", async () => (await import("./tests/chatsRowsFixtures.svelte")).createRowStoresMock());
vi.mock("src/ts/storage/chatStore.svelte", async () =>
    (await import("./tests/chatsRowsFixtures.svelte")).createRowChatStoreMock(),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("./tests/chatsRowsFixtures.svelte")).createRowGlobalApiMock(),
);

import { currentChatRef } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import {
    latest,
    messages,
    rect,
    render,
    setLockedMessages,
    setStreamingState,
    setupChatsRows,
    state,
    type Message,
} from "./tests/chatsRowsHarness";

setupChatsRows();

const fakeFrames = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
/** Settles the opening's rows and flushes the reveal and held-row release frames (under `fakeFrames`). */
const endReveal = async () => {
    for (const row of state.rows) row.settle();
    await vi.advanceTimersByTimeAsync(16 + 48);
    flushSync();
};

describe("new reply notification", () => {
    it("reads the bottom before a same-chat character append and marks an unread reply", async () => {
        settings.ui.autoScrollToNewMessage = true;
        fakeFrames();
        const { props, scroller, append, ids } = render();
        await endReveal();
        // The reader scrolls away from the newest message the opening showed.
        scroller.dispatchEvent(new Event("wheel"));
        const oldIds = ids();
        const observedIds: (string | undefined)[][] = [];
        Object.defineProperty(scroller, "scrollTop", {
            configurable: true,
            get: () => {
                observedIds.push(ids());
                return -10;
            },
        });
        append();
        expect(observedIds).toEqual([oldIds]);
        expect(props.hasNewUnreadMessage).toBe(true);
    });

    it("does not read bottom for initial mount, user append, disabled auto-scroll or chat switch", () => {
        const { scroller, append, scrollRead } = render();
        expect(scrollRead).not.toHaveBeenCalled();
        const ownRead = vi.fn(() => -10);
        Object.defineProperty(scroller, "scrollTop", { configurable: true, get: ownRead });
        append(); // auto-scroll off
        settings.ui.autoScrollToNewMessage = true;
        append("user");
        currentChatRef()!.chatId = "other";
        append();
        expect(ownRead).not.toHaveBeenCalled();
    });
});

describe("latest message scroll anchor", () => {
    const chat = { chaId: "c", chatId: "chat" };
    let callbacks: ((entries?: ResizeObserverEntry[]) => void)[] = [];
    // The laid-out rows' sizes, as a ResizeObserver reports them.
    let sizes: () => ResizeObserverEntry[] = () => [];
    const resize = () => {
        const entries = sizes();
        for (const callback of callbacks) callback(entries);
        flushSync();
    };

    beforeEach(() => {
        fakeFrames();
        callbacks = [];
        vi.stubGlobal(
            "ResizeObserver",
            class {
                callback: (entries?: ResizeObserverEntry[]) => void;
                constructor(callback: ResizeObserverCallback) {
                    this.callback = (entries = []) => callback(entries, this as never);
                    callbacks.push(this.callback);
                }
                observe() {}
                unobserve() {}
                disconnect() {
                    callbacks = callbacks.filter((item) => item !== this.callback);
                }
            },
        );
    });

    // Rows are laid out in the 100..500 scroller by their top at scrollTop 0. The scroller is
    // reversed, so a more negative scrollTop moves every row down by as much.
    function anchored(input = messages(6)) {
        const natural = new Map<string, { top: number; height: number }>();
        const ui = render(input);
        const measured = new WeakSet<Element>();
        // Mounted rows only: a row is empty, so unmeasured, until its content mounts.
        const measure = () => {
            for (const row of ui.scroller.querySelectorAll<HTMLElement>(".chat-message-container")) {
                if (measured.has(row)) continue;
                measured.add(row);
                vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => {
                    const box = natural.get(row.dataset.messageId ?? "");
                    if (!box) return new DOMRect(0, 0, 300, 0);
                    return new DOMRect(0, box.top - ui.scroller.scrollTop, 300, box.height);
                });
            }
        };
        measure();
        sizes = () =>
            [...ui.scroller.querySelectorAll<HTMLElement>(".chat-message-container")].flatMap((row) => {
                const box = natural.get(row.dataset.messageId ?? "");
                return box ? [{ target: row, borderBoxSize: [{ blockSize: box.height }] } as never] : [];
            });
        const push = (message: Message) => {
            ui.props.messages.push(message);
            flushSync();
            measure();
        };
        return { ...ui, natural, push, measure };
    }

    it("opens at the newest message's start, keeps it there as it renders, and lets the reader take over", async () => {
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-300);
        // The message renders taller: in the reversed scroller its top moves up.
        ui.natural.set("m5", { top: -400, height: 900 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-500);
        await endReveal();
        ui.scroller.dispatchEvent(new Event("wheel"));
        ui.natural.set("m5", { top: -600, height: 1100 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-500);
    });

    it("keeps the opening's anchor and blocks input until the reveal finishes, reapplying on reveal", async () => {
        const ui = anchored();
        // While hidden, wheel, touch, key and scrollbar movement cannot release or drift the anchor.
        const wheel = new WheelEvent("wheel", { deltaY: -120, cancelable: true });
        const touch = new Event("touchmove", { cancelable: true });
        const key = new KeyboardEvent("keydown", { key: "PageUp", cancelable: true });
        ui.scroller.dispatchEvent(wheel);
        ui.scroller.dispatchEvent(touch);
        ui.scroller.dispatchEvent(key);
        expect([wheel.defaultPrevented, touch.defaultPrevented, key.defaultPrevented]).toEqual([true, true, true]);
        ui.scroller.scrollTop = -250;
        ui.scroller.dispatchEvent(new Event("scroll"));
        expect(ui.scroller.scrollTop).toBe(0);

        // Revealing a short newest row leaves older rows revealing; input stays blocked until reveal ends.
        ui.natural.set("m5", { top: 300, height: 200 });
        latest("m5").settle();
        await vi.advanceTimersByTimeAsync(16);
        flushSync();
        const hidden = [...ui.scroller.querySelectorAll<HTMLElement>(".chat-row-pending")];
        expect(hidden.map((row) => row.dataset.messageId)).toEqual(["m4", "m3", "m2", "m1", "m0"]);
        const midRevealWheel = new WheelEvent("wheel", { deltaY: -120, cancelable: true });
        ui.scroller.dispatchEvent(midRevealWheel);
        expect(midRevealWheel.defaultPrevented).toBe(true);
        // Even without a ResizeObserver tick, revealing m4 reapplies the start anchor for the taller m5.
        ui.natural.set("m5", { top: -200, height: 700 });
        ui.natural.set("m4", { top: -400, height: 200 });
        latest("m4").settle();
        await vi.advanceTimersByTimeAsync(16);
        flushSync();
        expect(ui.props.revealing).toBe(false);
        expect(ui.scroller.scrollTop).toBe(-300);

        // After reveal ends, reader input releases the anchor.
        ui.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
        ui.natural.set("m5", { top: -400, height: 900 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-300);
    });

    it("moves to the start of the row that is newest now when the anchored row is removed or replaced", () => {
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-300);
        // A write that hands the newest message back under a new id replaces its row.
        ui.props.messages.splice(5, 1, { chatId: "m5b", data: "text 5", role: "user" });
        flushSync();
        ui.measure();
        ui.natural.set("m5b", { top: -350, height: 850 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-450);
        // A deletion leaves the message before it as the newest.
        ui.natural.set("m4", { top: -100, height: 600 });
        ui.props.messages.pop();
        flushSync();
        resize();
        expect(ui.scroller.scrollTop).toBe(-200);
    });

    it("keeps the bottom for a newest message shorter than the view", () => {
        const ui = anchored();
        ui.natural.set("m5", { top: 300, height: 200 });
        resize();
        expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
    });

    it("does not release the anchor for a click in a row, keys typed in an input, or a sideways wheel", async () => {
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        await endReveal();
        const row = ui.scroller.querySelector(".chat-message-container")!;
        row.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        const input = document.createElement("textarea");
        ui.scroller.append(input);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
        // A sideways wheel.
        ui.scroller.dispatchEvent(Object.assign(new Event("wheel"), { deltaX: 200, deltaY: 0 }));
        ui.natural.set("m5", { top: -400, height: 900 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-500);
        ui.scroller.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
        ui.natural.set("m5", { top: -600, height: 1100 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-500);
    });

    it("shows a reply that arrives whole from its start, locked or not", async () => {
        settings.ui.autoScrollToNewMessage = true;
        const ui = anchored();
        await endReveal();
        ui.scroller.dispatchEvent(new Event("wheel"));
        ui.push({ chatId: "m6", data: "a whole reply", role: "char" });
        ui.natural.set("m6", { top: -100, height: 600 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-200);

        // The server locks a whole reply until its tail writes; the release keeps its start.
        ui.scroller.dispatchEvent(new Event("wheel"));
        ui.scroller.scrollTop = 0;
        setLockedMessages(chat, ["m7"]);
        ui.push({ chatId: "m7", data: "another whole reply", role: "char" });
        ui.natural.set("m7", { top: -300, height: 800 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-400);
        setLockedMessages(chat, []);
        flushSync();
        expect(ui.scroller.scrollTop).toBe(-400);
    });

    it("leaves a whole reply where the reader scrolled when its lock ends", async () => {
        settings.ui.autoScrollToNewMessage = true;
        const ui = anchored();
        await endReveal();
        setLockedMessages(chat, ["m6"]);
        ui.push({ chatId: "m6", data: "a whole reply", role: "char" });
        ui.natural.set("m6", { top: -300, height: 800 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-400);
        // The reader reads on to the bottom before the job's tail work ends.
        ui.scroller.dispatchEvent(new Event("wheel"));
        ui.scroller.scrollTop = 0;
        setLockedMessages(chat, []);
        flushSync();
        expect(ui.scroller.scrollTop).toBe(0);
    });

    it("keeps the start through a continue that never streams, the streaming setting off", () => {
        settings.ui.autoScrollToNewMessage = true;
        settings.ui.scrollToReplyStartAfterStreaming = false;
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        expect(ui.scroller.scrollTop).toBe(-300);
        // The continue's `accepted` makes the message this tab's streaming entry before any text.
        setLockedMessages(chat, ["m5"]);
        setStreamingState(chat, { messageId: "m5", mode: "off" });
        flushSync();
        expect(ui.scroller.scrollTop).toBe(-300);
        ui.props.messages[5].data = "message 5, continued";
        ui.natural.set("m5", { top: -400, height: 900 });
        resize();
        setStreamingState(chat, null);
        setLockedMessages(chat, []);
        flushSync();
        expect(ui.scroller.scrollTop).toBe(-500);
    });

    it.each([
        ["this tab's stream moves to its start", true, true, -400],
        ["this tab's stream stays at the bottom with the setting off", true, false, 0],
        ["another tab's stream stays at the bottom with the setting off", false, false, 0],
    ])("follows a streamed reply at the bottom and, when it ends, %s", (_name, ownJob, enabled, expected) => {
        settings.ui.autoScrollToNewMessage = true;
        settings.ui.scrollToReplyStartAfterStreaming = enabled;
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        // The reader's send moves a followed transcript to the bottom.
        ui.push({ chatId: "m6", data: "my turn", role: "user" });
        expect(ui.scroller.scrollTop).toBe(0);
        setLockedMessages(chat, ["m7"]);
        ui.push({ chatId: "m7", data: "", role: "char" });
        // Only this tab's job sets a streaming entry; another tab's shows through the feed lock.
        if (ownJob) setStreamingState(chat, { messageId: "m7", mode: "off" });
        setLockedMessages(chat, ["m7"], ["m7"]);
        flushSync();
        ui.props.messages[7].data = "a long streamed reply";
        flushSync();
        ui.natural.set("m7", { top: -300, height: 800 });
        resize();
        expect(ui.scroller.scrollTop).toBe(0);
        setStreamingState(chat, null);
        setLockedMessages(chat, []);
        flushSync();
        expect(ui.scroller.scrollTop).toBe(expected);
    });

    it("opens a chat whose newest message streams at the bottom", () => {
        setLockedMessages(chat, ["m5"], ["m5"]);
        const ui = anchored();
        ui.natural.set("m5", { top: -200, height: 700 });
        resize();
        expect(ui.scroller.scrollTop).toBe(0);
    });

    it("leaves a reader who scrolled up during the stream where they are", async () => {
        settings.ui.autoScrollToNewMessage = true;
        const ui = anchored();
        await endReveal();
        setLockedMessages(chat, ["m6"], ["m6"]);
        ui.push({ chatId: "m6", data: "", role: "char" });
        ui.scroller.dispatchEvent(new Event("wheel"));
        ui.scroller.scrollTop = -120;
        ui.natural.set("m6", { top: -300, height: 800 });
        setLockedMessages(chat, []);
        flushSync();
        expect(ui.scroller.scrollTop).toBe(-120);
    });

    describe("keeping the reader's place through editing", () => {
        const wheel = (scroller: HTMLElement) => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 80 }));

        async function reading(scrollTop = -500) {
            const ui = anchored();
            ui.natural.set("m5", { top: -450, height: 700 });
            ui.natural.set("m4", { top: -650, height: 240 });
            resize();
            await endReveal();
            wheel(ui.scroller);
            ui.scroller.scrollTop = scrollTop;
            ui.scroller.dispatchEvent(new Event("scroll"));
            return ui;
        }

        async function open(ui: Awaited<ReturnType<typeof reading>>, id: string, fieldTop: number, reveal?: boolean) {
            const row = latest(id);
            const field = document.createElement("textarea");
            field.className = "message-edit-area";
            row.props.onOpenInlineEditor?.(reveal);
            row.editing = true;
            row.element.append(field);
            vi.spyOn(field, "getBoundingClientRect").mockImplementation(() => {
                const top = fieldTop - ui.scroller.scrollTop;
                return rect(top, top + 100);
            });
            await vi.advanceTimersByTimeAsync(0);
            return {
                row,
                close() {
                    row.resetRender();
                    row.props.onCloseInlineEditor?.();
                    row.editing = false;
                    field.remove();
                },
            };
        }

        it.each([
            { mode: "inline", action: "cancel", reveal: undefined },
            { mode: "inline", action: "save", reveal: undefined },
            { mode: "popup", action: "close", reveal: false },
            { mode: "popup", action: "save", reveal: false },
        ])("restores the remembered row top once after $mode $action renders", async ({ action, reveal }) => {
            const ui = await reading();
            ui.scrollWrite.mockClear();
            const editor = await open(ui, "m5", -550, reveal);
            expect.soft(ui.scrollWrite.mock.calls).toEqual(reveal === false ? [] : [[-650]]);
            editor.close();
            if (action === "save") {
                ui.props.messages[5].data = "Revised reply";
                flushSync();
                expect(latest("m5")).not.toBe(editor.row);
                editor.row.settle();
            }
            // Model the body moving the row's top after close, while it renders.
            ui.natural.set("m5", { top: -550, height: 700 });
            ui.scrollWrite.mockClear();
            await vi.advanceTimersByTimeAsync(0);
            expect(ui.scrollWrite).not.toHaveBeenCalled();
            latest("m5").settle();
            await vi.advanceTimersByTimeAsync(0);
            expect(ui.scrollWrite.mock.calls).toEqual([[-600]]);
        });

        it("remembers the bottom without revealing the popup field and returns there once after close", async () => {
            const ui = await reading(0);
            ui.scrollWrite.mockClear();
            const editor = await open(ui, "m5", -100, false);
            expect.soft(ui.scrollWrite).not.toHaveBeenCalled();

            // Model layout moving the transcript away from the bottom without reader input.
            ui.scroller.scrollTop = -80;
            ui.scroller.dispatchEvent(new Event("scroll"));
            editor.close();
            ui.natural.set("m5", { top: -550, height: 700 });
            ui.scrollWrite.mockClear();
            editor.row.settle();
            await vi.advanceTimersByTimeAsync(0);
            expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        });

        it.each([
            { mode: "inline", reveal: undefined, offsetOnOpen: -650 },
            { mode: "popup", reveal: false, offsetOnOpen: -500 },
        ])(
            "keeps the reader's later transcript scroll when the $mode editor closes",
            async ({ reveal, offsetOnOpen }) => {
                const ui = await reading();
                const editor = await open(ui, "m5", -550, reveal);
                expect.soft(ui.scroller.scrollTop).toBe(offsetOnOpen);
                wheel(ui.scroller);
                ui.scroller.scrollTop = -720;
                ui.scrollWrite.mockClear();
                // Close before the browser's scroll event is delivered.
                editor.close();
                editor.row.settle();
                await vi.advanceTimersByTimeAsync(0);
                expect(ui.scrollWrite).not.toHaveBeenCalled();
                expect(ui.scroller.scrollTop).toBe(-720);
            },
        );

        it.each(["before the first Save", "while the first close is rendering"])(
            "skips the superseded restore when another editor opens %s",
            async (when) => {
                const ui = await reading();
                Object.defineProperty(ui.scroller, "scrollHeight", { value: 2000 });
                ui.natural.set("m4", { top: -450, height: 200 });
                const earlier = await open(ui, "m4", -350);
                const remounts = when === "before the first Save";
                if (remounts) await open(ui, "m5", -250);

                earlier.close();
                if (remounts) {
                    ui.props.messages[4].data = "Revised earlier reply";
                    flushSync();
                    expect(latest("m4")).not.toBe(earlier.row);
                    earlier.row.settle();
                } else {
                    await open(ui, "m5", -250);
                }
                ui.natural.set("m4", { top: -390, height: 140 });

                ui.scrollWrite.mockClear();
                latest("m4").settle();
                await vi.advanceTimersByTimeAsync(0);
                expect(ui.scrollWrite).not.toHaveBeenCalled();
                expect(ui.scroller.scrollTop).toBe(-500);
            },
        );
    });

    describe("a row mounted again", () => {
        // The reader took over at -500: m5 (700 px) starts 200 px below the view's top.
        async function reading() {
            const ui = anchored();
            ui.natural.set("m5", { top: -200, height: 700 });
            ui.natural.set("m3", { top: -900, height: 300 });
            resize();
            await endReveal();
            ui.scroller.dispatchEvent(new Event("wheel"));
            ui.scroller.scrollTop = -500;
            ui.scroller.dispatchEvent(new Event("scroll"));
            return ui;
        }
        const edit = (ui: Awaited<ReturnType<typeof reading>>, index: number, data: string) => {
            const before = latest(`m${index}`);
            ui.props.messages[index].data = data;
            flushSync();
            expect(latest(`m${index}`)).not.toBe(before);
            return latest(`m${index}`);
        };
        const rendered = async (row: ReturnType<typeof latest>) => {
            row.settle();
            await vi.advanceTimersByTimeAsync(0);
        };

        it("keeps its height until the new instance has rendered, then puts its top back", async () => {
            const ui = await reading();
            const row = edit(ui, 5, "a longer text");
            expect(row.element.style.minHeight).toBe("700px");
            // The new text is 200 px taller: in the reversed scroller the row's top moved up by as much.
            ui.natural.set("m5", { top: -400, height: 900 });
            resize();
            // A second remount before the first rendered keeps the first height, and the first
            // instance's render releases nothing.
            const again = edit(ui, 5, "an even longer text");
            await rendered(row);
            expect(row.element.style.minHeight).toBe("700px");
            await rendered(again);
            expect(row.element.style.minHeight).toBe("");
            expect(ui.scroller.scrollTop).toBe(-700);
        });

        it("leaves the offset alone when it changed, after scroll input, for a row above the view, and under the anchor", async () => {
            const ui = await reading();
            const scrolled = edit(ui, 5, "a longer text");
            ui.natural.set("m5", { top: -400, height: 900 });
            ui.scroller.scrollTop = -450;
            await rendered(scrolled);
            expect(ui.scroller.scrollTop).toBe(-450);
            ui.scroller.dispatchEvent(new Event("scroll"));
            resize();

            // Scroll input since the remount, though the offset is where it was.
            const afterInput = edit(ui, 5, "a text longer still");
            ui.natural.set("m5", { top: -600, height: 1100 });
            ui.scroller.dispatchEvent(new Event("wheel"));
            await rendered(afterInput);
            expect(ui.scroller.scrollTop).toBe(-450);
            resize();

            // m3 ends 100 px above the view's top: its growth moves nothing the reader sees.
            const above = edit(ui, 3, "a longer text");
            ui.natural.set("m3", { top: -1100, height: 500 });
            await rendered(above);
            expect(ui.scroller.scrollTop).toBe(-450);

            // The app's anchor realigns by itself at the next resize.
            ui.props.messages.push({ chatId: "m6", data: "a whole reply", role: "char" });
            flushSync();
            ui.measure();
            ui.natural.set("m6", { top: -100, height: 600 });
            resize();
            settings.ui.autoScrollToNewMessage = true;
            (ui.instance as unknown as { scrollToLatestMessage: () => void }).scrollToLatestMessage();
            expect(ui.scroller.scrollTop).toBe(-200);
            const anchored = edit(ui, 6, "a longer reply");
            ui.natural.set("m6", { top: -300, height: 800 });
            await rendered(anchored);
            expect(anchored.element.style.minHeight).toBe("");
            expect(ui.scroller.scrollTop).toBe(-200);
        });

        it("corrects every row of one flush, and keeps nothing for a row never laid out", async () => {
            const ui = await reading();
            // m4 lies above m5 and inside the view; m1 was never given a size.
            ui.natural.set("m4", { top: -500, height: 300 });
            resize();
            const first = edit(ui, 5, "a longer text");
            const second = edit(ui, 4, "a longer text");
            expect(edit(ui, 1, "another text").element.style.minHeight).toBe("");
            ui.natural.set("m5", { top: -400, height: 900 });
            ui.natural.set("m4", { top: -800, height: 400 });
            await rendered(first);
            expect(ui.scroller.scrollTop).toBe(-700);
            await rendered(second);
            expect(ui.scroller.scrollTop).toBe(-800);
        });
    });
    describe("the reader lock", () => {
        // The reader is at -500 with m3 (300 px) above the view and m5 (700 px) in it; the wheel that took
        // over locked m3. The lock is released three frames after the scroll ends.
        async function scrolling() {
            const ui = anchored();
            ui.natural.set("m5", { top: -200, height: 700 });
            ui.natural.set("m3", { top: -900, height: 300 });
            resize();
            await endReveal();
            ui.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
            ui.scroller.scrollTop = -500;
            ui.scroller.dispatchEvent(new Event("scroll"));
            return ui;
        }
        const locked = (id: string) => {
            const element = latest(id).element;
            return element.classList.contains("chat-row-locked") ? element.style.height : null;
        };
        const settle = async (ui: Awaited<ReturnType<typeof scrolling>>) => {
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await vi.advanceTimersByTimeAsync(48);
        };

        it("keeps rows above the view at their measured height until the scroll has ended", async () => {
            const ui = await scrolling();
            expect(locked("m3")).toBe("300px");
            expect(locked("m5")).toBeNull();
            // A late image in the locked row: its size reaches the layout only after the scroll.
            ui.natural.set("m3", { top: -1500, height: 900 });
            resize();
            expect(locked("m3")).toBe("300px");
            await vi.advanceTimersByTimeAsync(48);
            expect(locked("m3")).toBe("300px");
            await settle(ui);
            expect(locked("m3")).toBeNull();
            expect(latest("m3").element.style.height).toBe("");
        });

        it("ends after 400 ms without scroll input where scrollend is missing", async () => {
            const ui = await scrolling();
            await vi.advanceTimersByTimeAsync(399);
            expect(locked("m3")).toBe("300px");
            await vi.advanceTimersByTimeAsync(1 + 48);
            expect(locked("m3")).toBeNull();
            expect(ui.scroller.scrollTop).toBe(-500);
        });

        it("takes no lock for a sideways or Ctrl wheel, and locks again at the next scroll", async () => {
            const ui = await scrolling();
            await settle(ui);
            ui.scroller.dispatchEvent(new WheelEvent("wheel", { deltaX: 80 }));
            // happy-dom's WheelEvent leaves out the modifier keys of its init.
            const zoom = Object.defineProperty(new WheelEvent("wheel", { deltaY: -100 }), "ctrlKey", { value: true });
            ui.scroller.dispatchEvent(zoom);
            expect(locked("m3")).toBeNull();
            ui.scroller.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
            expect(locked("m3")).toBe("300px");
        });

        it("unlocks a row when an editor opens on it, and every row when an anchor takes over", async () => {
            const ui = await scrolling();
            ui.natural.set("m2", { top: -1300, height: 400 });
            await settle(ui);
            resize();
            ui.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
            expect([locked("m2"), locked("m3")]).toEqual(["400px", "300px"]);
            latest("m3").props.onEditing?.();
            expect([locked("m2"), locked("m3")]).toEqual(["400px", null]);
            ui.instance.scrollToLatestMessage();
            flushSync();
            expect([locked("m2"), locked("m3")]).toEqual([null, null]);
        });

        it("releases a finger's lock when the touched node was detached before the finger lifted", async () => {
            const ui = await scrolling();
            await settle(ui);
            const target = document.createElement("span");
            latest("m5").element.append(target);
            const touchList = (count: number) => Array.from({ length: count }, () => ({ target }));
            ui.scroller.dispatchEvent(
                Object.assign(new Event("touchstart"), { touches: touchList(1), changedTouches: touchList(1) }),
            );
            ui.scroller.dispatchEvent(new Event("touchmove"));
            expect(locked("m3")).toBe("300px");
            // A re-render took the node out: its touchend reaches neither the scroller nor the window.
            target.remove();
            target.dispatchEvent(Object.assign(new Event("touchend"), { touches: [], changedTouches: touchList(1) }));
            await vi.advanceTimersByTimeAsync(400 + 48);
            expect(locked("m3")).toBeNull();
        });
    });
});
