import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { chatFoldedStateMessageIndex as folded } from "src/ts/globalApi.svelte";
import { getCharImage } from "src/ts/characters";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import { currentChatRef } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { ReloadChatPointer } from "src/ts/stores.svelte";
import Chats from "../Chats.svelte";
import { createRowsProps, setStreamingState, state, type Message } from "./chatsRowsFixtures.svelte";

export { setStreamingState, state, type Message } from "./chatsRowsFixtures.svelte";

export class Observer {
    static live: Observer[] = [];
    observed = new Set<Element>();
    constructor(
        private callback: IntersectionObserverCallback,
        readonly options: IntersectionObserverInit,
    ) {
        Observer.live.push(this);
    }
    observe(element: Element) {
        this.observed.add(element);
    }
    unobserve(element: Element) {
        this.observed.delete(element);
    }
    disconnect() {
        this.observed.clear();
        Observer.live = Observer.live.filter((item) => item !== this);
    }
    deliver(element: Element, isIntersecting: boolean) {
        expect(this.observed.has(element)).toBe(true);
        this.callback(
            [
                { target: element, isIntersecting, boundingClientRect: new DOMRect(0, 0, 300, 80) },
            ] as IntersectionObserverEntry[],
            this as never,
        );
        flushSync();
    }
}
// The mock's own setter: the real module has none.
export const { setLockedMessages } = chatStore as unknown as {
    setLockedMessages: (ref: { chaId: string; chatId: string }, messageIds: string[], streamedIds?: string[]) => void;
};
export const instances: ReturnType<typeof mount>[] = [];
export const messages = (count: number): Message[] =>
    Array.from({ length: count }, (_, i) => ({ chatId: `m${i}`, data: `text ${i}`, role: i % 2 ? "user" : "char" }));
export const latest = (id: string) => state.rows.filter((row) => row.props.messageId === id).at(-1)!;
export const clearUpdates = () =>
    state.rows.forEach((row) => {
        row.updates.length = 0;
    });
/** What each mounted row holds now, newest first: its mount props with every later update, without the callbacks. */
export const heldValues = (scroller: Element) =>
    [...scroller.querySelectorAll(".chat-message-container")].flatMap((element) => {
        const row = state.rows.findLast((row) => row.element === element);
        if (!row) return [];
        const values: Record<string, unknown> = Object.assign({}, row.props, ...row.updates);
        return [Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value !== "function"))];
    });
export const rect = (top: number, bottom: number) => new DOMRect(0, top, 300, bottom - top);

export function render(
    input = messages(6),
    window = input.length,
    options: { suspendTrim: boolean; scrollTop: number; clientHeight?: number } = { suspendTrim: false, scrollTop: 0 },
    overrides: Partial<ReturnType<typeof createRowsProps>> = {},
) {
    const props = Object.assign(createRowsProps(input, window, options.suspendTrim), overrides);
    const scroller = document.createElement("div");
    document.body.append(scroller);
    // happy-dom has no layout and clamps scroll offsets: provide a reversed scroller explicitly.
    let scrollOffset = options.scrollTop;
    const scrollRead = vi.fn(() => scrollOffset);
    const scrollWrite = vi.fn((value: number) => {
        scrollOffset = value;
    });
    Object.defineProperties(scroller, {
        clientHeight: { get: () => options.clientHeight ?? 400, configurable: true },
        scrollTop: {
            get: scrollRead,
            set: scrollWrite,
            configurable: true,
        },
    });
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rect(100, 500));
    const instance = mount(Chats, { target: scroller, props: props as never });
    instances.push(instance);
    flushSync();
    const ids = () =>
        [...scroller.querySelectorAll<HTMLElement>(".chat-message-container")].map((el) => el.dataset.messageId);
    const append = (role: "char" | "user" = "char") => {
        props.messages.push({ chatId: `m${props.messages.length}`, data: "new reply", role });
        flushSync();
    };
    return { props, scroller, ids, append, scrollRead, scrollWrite, instance };
}

export function setupChatsRows() {
    beforeEach(() => {
        vi.stubGlobal("IntersectionObserver", Observer);
        vi.stubGlobal("ResizeObserver", undefined);
        setStreamingState({ chaId: "c", chatId: "chat" }, null);
        Object.assign(currentChatRef()!, { chaId: "c", chatId: "chat" });
        Object.assign(settings.ui, {
            theme: "standard",
            autoScrollToNewMessage: false,
            alwaysScrollToNewMessage: false,
            scrollToReplyStartAfterStreaming: true,
            chatLoadAdditionalPages: 15,
        });
        setLockedMessages({ chaId: "c", chatId: "chat" }, []);
        folded.index = -1;
        ReloadChatPointer.set({});
        vi.mocked(getCharImage).mockClear();
    });
    afterEach(async () => {
        for (const instance of instances.splice(0)) await unmount(instance);
        state.rows.length = 0;
        state.windowStart = 0;
        document.body.replaceChildren();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
}
