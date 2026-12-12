// @vitest-environment happy-dom

import { flushSync, unmount } from "svelte";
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

import { chatFoldedStateMessageIndex as folded } from "src/ts/globalApi.svelte";
import { currentChatRef } from "src/ts/storage/chatStore.svelte";
import { ReloadChatPointer } from "src/ts/stores.svelte";
import {
    Observer,
    clearUpdates,
    instances,
    latest,
    messages,
    rect,
    render,
    setStreamingState,
    setupChatsRows,
    state,
} from "./tests/chatsRowsHarness";

setupChatsRows();

describe("opening row reveal", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    });

    // No row fills the viewport unless a test explicitly gives it that geometry.
    function opening(input = messages(3), window = input.length, options = { suspendTrim: false, scrollTop: 0 }) {
        const ui = render(input, window, options);
        for (const row of state.rows) vi.spyOn(row.element, "getBoundingClientRect").mockReturnValue(rect(200, 280));
        return {
            ...ui,
            pending: () =>
                [...ui.scroller.querySelectorAll<HTMLElement>(".chat-row-pending")].map((el) => el.dataset.messageId),
        };
    }
    async function flushSettles() {
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    }
    async function frame() {
        await vi.advanceTimersByTimeAsync(16);
        flushSync();
    }

    it("reveals only the newest-first settled prefix in an animation frame", async () => {
        const ui = opening(messages(4));
        expect(ui.ids()).toEqual(["m3", "m2", "m1", "m0"]);
        expect(ui.pending()).toEqual(["m3", "m2", "m1", "m0"]);
        const images = ["load", "error"].map(() => {
            const img = document.createElement("img");
            Object.defineProperty(img, "complete", { value: false });
            latest("m2").element.append(img);
            return img;
        });
        await flushSettles();
        latest("m0").settle();
        latest("m2").settle();
        await frame();
        expect(ui.pending()).toEqual(["m3", "m2", "m1", "m0"]);
        latest("m3").settle();
        await flushSettles();
        expect(ui.pending()).toEqual(["m3", "m2", "m1", "m0"]);
        await frame();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        images[0].dispatchEvent(new Event("load"));
        await frame();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        images[1].dispatchEvent(new Event("error"));
        await flushSettles();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        await frame();
        expect(ui.pending()).toEqual(["m1", "m0"]);
        latest("m1").reject(new Error("render failed"));
        await frame();
        expect(ui.pending()).toEqual([]);
        expect(ui.props.revealing).toBe(false);
    });

    it("never hides rows on append, load-more, mixed update, remount or unfold", async () => {
        const ui = opening(messages(5), 3);
        state.rows.forEach((row) => row.settle());
        await frame();
        expect(ui.pending()).toEqual([]);
        const assertVisible = () => {
            expect(ui.pending()).toEqual([]);
            expect(ui.props.revealing).toBe(false);
            expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        };
        ui.append();
        expect(ui.ids()).toEqual(["m5", "m4", "m3"]);
        assertVisible();
        ui.props.loadPages = 6;
        flushSync();
        expect(ui.ids()).toEqual(["m5", "m4", "m3", "m2", "m1", "m0"]);
        assertVisible();
        ui.props.messages = ui.props.messages.filter((message) => message.chatId !== "m1");
        ui.props.messages.push({ chatId: "replacement", role: "char", data: "new" });
        flushSync();
        expect(ui.ids()).toEqual(["replacement", "m5", "m4", "m3", "m2", "m0"]);
        assertVisible();
        ui.props.messages[0].data = "edited";
        flushSync();
        assertVisible();
        folded.index = 2;
        flushSync();
        assertVisible();
        ui.props.loadPages += ui.props.messages.length - folded.index;
        folded.index = -1;
        flushSync();
        expect(ui.ids()).toEqual(["replacement", "m5", "m4", "m3", "m2", "m0"]);
        assertVisible();
        // All newly mounted instances are still waiting, so visibility cannot be due to settling.
        await frame();
        assertVisible();
    });

    it.each(["capture", "suspendTrim"] as const)(
        "%s releases a batch immediately and skips opening gates",
        async (mode) => {
            const ui = opening(messages(3), 2);
            expect(ui.pending()).toEqual(["m2", "m1"]);
            expect(ui.props.revealing).toBe(true);
            await vi.advanceTimersByTimeAsync(400);
            if (mode === "capture") ui.props.loadPages = Infinity;
            else ui.props.suspendTrim = true;
            flushSync();
            expect(ui.pending()).toEqual([]);
            expect(ui.props.revealing).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
            const skipped = opening(messages(2), mode === "capture" ? Infinity : 2, {
                suspendTrim: mode === "suspendTrim",
                scrollTop: -90,
            });
            expect(skipped.pending()).toEqual([]);
            expect(skipped.props.revealing).toBe(false);
            expect(skipped.scrollWrite).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
            // Turning the bypass off is not a new window and must not hide existing rows.
            ui.props.loadPages = 3;
            ui.props.suspendTrim = false;
            flushSync();
            state.rows.forEach((row) => row.settle());
            await frame();
            expect(ui.pending()).toEqual([]);
            // The page loaded above shows over three frames (see "rows added above the view").
            await frame();
            await frame();
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    it("releases every remaining row at one 1200 ms deadline from batch start", async () => {
        const ui = opening();
        await vi.advanceTimersByTimeAsync(1000);
        ui.props.messages[1].data = "remounted near the deadline";
        flushSync();
        await vi.advanceTimersByTimeAsync(199);
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        expect(ui.props.revealing).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(ui.pending()).toEqual([]);
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("stops a removed unsettled row from blocking older settled rows", async () => {
        const ui = opening();
        latest("m2").settle();
        latest("m0").settle();
        await frame();
        expect(ui.pending()).toEqual(["m1", "m0"]);
        ui.props.messages.splice(1, 1);
        flushSync();
        expect(ui.ids()).toEqual(["m2", "m0"]);
        await frame();
        expect(ui.pending()).toEqual([]);
        expect(ui.props.revealing).toBe(false);
    });

    it("waits again for a hidden remount and ignores its obsolete instance settling", async () => {
        const ui = opening();
        const obsoleteNewest = latest("m2");
        latest("m1").settle();
        latest("m0").settle();
        await frame();
        ui.props.messages[1].data = "edited after settling but still hidden";
        ui.props.messages[2].data = "edited while still waiting";
        flushSync();
        expect(latest("m2")).not.toBe(obsoleteNewest);
        obsoleteNewest.settle();
        await frame();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        latest("m2").settle();
        await frame();
        expect(ui.pending()).toEqual(["m1", "m0"]);
        latest("m1").settle();
        await frame();
        expect(ui.pending()).toEqual([]);
    });

    it("releases the rest when the oldest revealed top reaches the scroller top", async () => {
        const ui = opening(messages(4));
        vi.mocked(latest("m3").element.getBoundingClientRect).mockReturnValue(rect(101, 180));
        vi.mocked(latest("m2").element.getBoundingClientRect).mockReturnValue(rect(100, 101));
        latest("m3").settle();
        await frame();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        latest("m2").settle();
        await flushSettles();
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        await frame();
        expect(ui.pending()).toEqual([]);
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("releases the rest when the newest top sits within a pixel below the scroller top", async () => {
        // The start anchor scrolls in whole pixels, leaving a fractional row top just below the scroller's.
        const ui = opening(messages(4));
        vi.mocked(latest("m3").element.getBoundingClientRect).mockReturnValue(rect(100.391, 2309));
        latest("m3").settle();
        await frame();
        expect(ui.pending()).toEqual([]);
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("waits only for unfinished images in the transcript's view, not lazy ones outside it", async () => {
        // A tall newest message anchored at its start: images further down stay unloaded while hidden.
        const ui = opening(messages(4));
        vi.mocked(latest("m3").element.getBoundingClientRect).mockReturnValue(rect(100, 6000));
        const [near, far] = ["near", "far"].map(() => {
            const img = document.createElement("img");
            Object.defineProperty(img, "complete", { value: false });
            latest("m3").element.append(img);
            return img;
        });
        latest("m3").settle();
        await flushSettles();
        const images = Observer.live.find((observer) => observer.observed.has(near))!;
        expect(images.options.root).toBe(ui.scroller);
        images.deliver(far, false);
        await frame();
        // The near image has no observation yet.
        expect(ui.pending()).toEqual(["m3", "m2", "m1", "m0"]);
        images.deliver(near, true);
        await frame();
        expect(ui.pending()).toEqual(["m3", "m2", "m1", "m0"]);
        near.dispatchEvent(new Event("load"));
        await frame();
        expect(ui.pending()).toEqual([]);
        expect(Observer.live).not.toContain(images);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("resets scrollTop and binds revealing for each opening, releasing on switch and destroy", async () => {
        const ui = opening([], 3, { suspendTrim: false, scrollTop: -90 });
        expect(ui.props.revealing).toBe(false);
        expect(ui.scrollWrite).not.toHaveBeenCalled();
        ui.props.messages = messages(3);
        flushSync();
        expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        expect(ui.scroller.scrollTop).toBe(0);
        expect(ui.props.revealing).toBe(true);
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        const oldRows = [...state.rows];
        await vi.advanceTimersByTimeAsync(600);
        ui.scroller.scrollTop = -240;
        ui.scrollWrite.mockClear();
        currentChatRef()!.chatId = "other";
        flushSync();
        expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        expect(ui.scroller.scrollTop).toBe(0);
        expect(oldRows.every((row) => !row.element.classList.contains("chat-row-pending"))).toBe(true);
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        expect(ui.props.revealing).toBe(true);
        // The first chat's deadline and late completions must not release the replacement batch.
        oldRows.forEach((row) => row.settle());
        await vi.advanceTimersByTimeAsync(600);
        expect(ui.pending()).toEqual(["m2", "m1", "m0"]);
        const newRows = state.rows.slice(3);
        await unmount(ui.instance);
        instances.splice(instances.indexOf(ui.instance), 1);
        expect(newRows.every((row) => !row.element.classList.contains("chat-row-pending"))).toBe(true);
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe("opening staged mounting", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    });

    const longMessages = (count = 12) => messages(count).map((message) => ({ ...message, data: "x".repeat(2400) }));
    const containers = (ui: ReturnType<typeof render>) => [
        ...ui.scroller.querySelectorAll<HTMLElement>(".chat-message-container"),
    ];
    const mountedIds = () => state.rows.filter((row) => !row.destroyed).map((row) => row.props.messageId);
    async function flushWaits(ms = 0) {
        await vi.advanceTimersByTimeAsync(ms);
        flushSync();
    }
    // The nine older rows in these twelve-row openings take two frames after the first three settle.
    async function flushMountFrames(ms = 0) {
        await flushWaits(ms);
        for (let frame = 0; frame < 2; frame++) {
            vi.advanceTimersToNextFrame();
            await flushWaits();
        }
    }
    function staged() {
        const ui = render(longMessages(), 12, { suspendTrim: false, scrollTop: -90 });
        // Keep reveal geometry independent of happy-dom's zero-sized rectangles.
        for (const element of containers(ui))
            vi.spyOn(element, "getBoundingClientRect").mockReturnValue(rect(200, 280));
        return ui;
    }

    // Literal expectations from min(480, 48 + length * .2), independent of production helpers.
    it.each([
        { label: "exact viewport", length: 260, height: 400, count: 12, expected: 4 }, // 4 * 100
        { label: "minimum three", length: 2400, height: 400, count: 12, expected: 3 },
        { label: "maximum six", length: 0, height: 1000, count: 12, expected: 6 },
        { label: "zero-height scroller", length: 2400, height: 0, count: 12, expected: 6 },
        { label: "short window", length: 2400, height: 400, count: 2, expected: 2 },
    ])("mounts the newest viewport estimate: $label", ({ length, height, count, expected }) => {
        const input = messages(count).map((message) => ({ ...message, data: "x".repeat(length) }));
        const ui = render(input, count, { suspendTrim: false, scrollTop: -90, clientHeight: height });
        const elements = containers(ui);
        expect(mountedIds()).toEqual(Array.from({ length: expected }, (_, i) => `m${count - 1 - i}`));
        expect(elements).toHaveLength(count);
        expect(state.rows.map((row) => row.element)).toEqual(elements.slice(0, expected));
        expect(elements.slice(expected).every((element) => element.childNodes.length === 0)).toBe(true);
        expect(elements.every((element) => element.classList.contains("chat-row-pending"))).toBe(true);
        expect(ui.props.revealing).toBe(true);
        expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        // Arming fills the existing containers, preserving newest-to-oldest DOM order.
        ui.scroller.dispatchEvent(new Event("wheel"));
        flushSync();
        expect(containers(ui)).toEqual(elements);
        expect(ui.ids()).toEqual(input.map((message) => message.chatId).reverse());
    });

    it("uses newest-row text lengths rather than older rows to fill the viewport", () => {
        const input = longMessages();
        for (const message of input.slice(-5)) message.data = "x".repeat(260); // newest four are 400px
        const ui = render(input);
        expect(mountedIds()).toEqual(["m11", "m10", "m9", "m8"]);
        expect(containers(ui)).toHaveLength(12);
    });

    it("arms after every first-stage render settles or rejects without waiting for images", async () => {
        const ui = staged();
        const first = [...state.rows];
        const image = document.createElement("img");
        Object.defineProperty(image, "complete", { value: false });
        first[0].element.append(image);
        await flushWaits();
        first[0].settle();
        first[1].reject(new Error("failed parse"));
        await flushWaits();
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        first[2].settle();
        await flushMountFrames();
        expect(ui.ids()).toEqual(
            longMessages()
                .map((message) => message.chatId)
                .reverse(),
        );
        expect(state.rows).toHaveLength(12);
        await flushWaits(16);
        // The newest image still blocks visibility, but no longer blocks mounting older rows.
        expect(containers(ui).every((element) => element.classList.contains("chat-row-pending"))).toBe(true);
        image.dispatchEvent(new Event("load"));
        await flushWaits(16);
        expect(containers(ui).filter((element) => !element.classList.contains("chat-row-pending"))).toEqual(
            first.map((row) => row.element),
        );
        latest("m0").settle();
        await flushWaits(16);
        expect(latest("m0").element.classList.contains("chat-row-pending")).toBe(true);
        for (const row of state.rows.slice(3)) row.settle();
        // The held older rows show over three frames (see "rows added above the view").
        await flushWaits(48);
        expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("follows a pending first-stage remount instead of its obsolete render promise", async () => {
        const ui = staged();
        const obsolete = latest("m11");
        await flushWaits();
        ui.props.messages[11].data = "edited before parsing finished";
        flushSync();
        expect(obsolete.destroyed).toBe(true);
        expect(latest("m11")).not.toBe(obsolete);
        obsolete.settle();
        latest("m10").settle();
        latest("m9").settle();
        await flushWaits();
        expect(mountedIds()).toHaveLength(3);
        latest("m11").settle();
        await flushMountFrames();
        expect(mountedIds()).toHaveLength(12);
    });

    it("reveals at 1200ms but starts mounting deferred rows only at the 3000ms batch deadline", async () => {
        const ui = staged();
        await flushWaits(1199);
        expect(containers(ui).every((element) => element.classList.contains("chat-row-pending"))).toBe(true);
        await flushWaits(1);
        expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(ui.props.revealing).toBe(false);
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        ui.props.messages[0].data = "edited after visibility release";
        flushSync();
        await flushWaits(1799);
        expect(mountedIds()).toHaveLength(3);
        await flushMountFrames(1);
        expect(mountedIds()).toHaveLength(12);
        expect(latest("m0").props.message).toBe("edited after visibility release");
        expect(latest("m0").updates).toEqual([]);
        expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("viewport-filled visibility release does not arm deferred rows", async () => {
        const ui = staged();
        vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(100, 200));
        latest("m11").settle();
        await flushWaits(16);
        expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(ui.props.revealing).toBe(false);
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        latest("m10").settle();
        latest("m9").settle();
        await flushMountFrames();
        expect(mountedIds()).toHaveLength(12);
    });

    it("does no component or transcript work for deferred stream chunks", async () => {
        setStreamingState({ chaId: "c", chatId: "chat" }, { messageId: "m0", mode: "off" });
        const input = longMessages();
        const structureRead = vi.fn(() => "char" as const);
        Object.defineProperty(input[2], "role", { enumerable: true, get: structureRead });
        const ui = render(input);
        const first = [...state.rows];
        const geometry = vi.spyOn(ui.scroller, "clientHeight", "get");
        structureRead.mockClear();
        clearUpdates();
        for (const text of ["chunk one", "chunk two", "latest chunk"]) {
            ui.props.messages[0].data = text;
            flushSync();
        }
        expect(state.rows).toEqual(first);
        expect(state.rows).toHaveLength(3);
        expect(state.rows.flatMap((row) => row.updates)).toEqual([]);
        expect(state.rows.some((row) => row.destroyed)).toBe(false);
        expect(structureRead).not.toHaveBeenCalled();
        expect(geometry).not.toHaveBeenCalled();
        expect(ui.scrollRead).not.toHaveBeenCalled();
        expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        first.forEach((row) => row.settle());
        await flushMountFrames();
        expect(latest("m0").props).toMatchObject({ message: "latest chunk", rawStreamingText: "latest chunk" });
        expect(latest("m0").updates).toEqual([]);
        expect(state.rows).toHaveLength(12);
    });

    it("applies deferred text edits only at mount and never mounts a removed deferred row", async () => {
        const ui = staged();
        const elements = containers(ui);
        ui.props.messages[0].data = "first edit";
        flushSync();
        ui.props.messages[0].data = "final edit";
        ui.props.messages[1].data = "removed before mounting";
        flushSync();
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        expect(state.rows.flatMap((row) => row.updates)).toEqual([]);
        ui.props.messages.splice(1, 1);
        flushSync();
        expect(state.rows.some((row) => row.props.messageId === "m1")).toBe(false);
        expect(elements[10].isConnected).toBe(false);
        expect(latest("m0").props).toMatchObject({ message: "final edit", idx: 0 });
        expect(latest("m0").updates).toEqual([]);
        expect(mountedIds()).toHaveLength(11);
        await flushWaits(3000);
        expect(state.rows.some((row) => row.props.messageId === "m1")).toBe(false);
    });

    it.each(["reload", "name context", "image context"])(
        "a %s that shows the same rows keeps the opening's staging",
        async (change) => {
            const ui = staged();
            const first = [...state.rows];
            clearUpdates();
            if (change === "reload") ReloadChatPointer.set({});
            if (change === "name context") ui.props.currentUsername = "New user";
            if (change === "image context") ui.props.currentCharacter.image = "new.png";
            flushSync();
            expect(state.rows).toEqual(first);
            expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
            if (change === "name context") expect(latest("m11").updates).toEqual([{ name: "New user" }]);
            if (change === "image context") expect(latest("m10").updates).toEqual([{ img: "image:new.png" }]);
            expect(ui.props.revealing).toBe(true);
            first.forEach((row) => row.settle());
            await flushMountFrames();
            expect(mountedIds()).toHaveLength(12);
            if (change === "name context") expect(latest("m1").props.name).toBe("New user");
            if (change === "image context") expect(latest("m0").props).toMatchObject({ img: "image:new.png" });
        },
    );

    it.each(["append", "load-more", "unfold"])(
        "%s arms all rows immediately without starting another reveal batch",
        (change) => {
            if (change === "unfold") folded.index = 8;
            const ui = render(longMessages(20), 12);
            expect(state.rows).toHaveLength(3);
            const oldElements = containers(ui);
            if (change === "append") ui.append();
            if (change === "load-more") ui.props.loadPages = 20;
            if (change === "unfold") {
                ui.props.loadPages = 20;
                folded.index = -1;
            }
            flushSync();
            const expected = ui.props.messages
                .slice(-ui.props.loadPages)
                .map((message) => message.chatId)
                .reverse();
            expect(ui.ids()).toEqual(expected);
            expect(mountedIds()).toHaveLength(expected.length);
            expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
            for (const element of containers(ui).filter((element) => !oldElements.includes(element)))
                expect(element.classList.contains("chat-row-pending")).toBe(false);
        },
    );

    it.each(["wheel", "touchmove", "pointerdown"])(
        "%s on the scroller arms rows before render waits settle",
        (event) => {
            const ui = staged();
            expect(mountedIds()).toHaveLength(3);
            ui.scroller.dispatchEvent(new Event(event));
            flushSync();
            expect(mountedIds()).toHaveLength(12);
            expect(containers(ui).every((element) => element.classList.contains("chat-row-pending"))).toBe(true);
            expect(ui.props.revealing).toBe(true);
            expect(ui.scrollWrite.mock.calls).toEqual([[0]]);
        },
    );

    it.each(["capture", "suspendTrim"])("%s arms an active batch and bypasses staging on open", (mode) => {
        const ui = staged();
        expect(mountedIds()).toHaveLength(3);
        if (mode === "capture") ui.props.loadPages = Infinity;
        else ui.props.suspendTrim = true;
        flushSync();
        expect(mountedIds()).toHaveLength(12);
        expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        const bypassed = render(longMessages(), mode === "capture" ? Infinity : 12, {
            suspendTrim: mode === "suspendTrim",
            scrollTop: -90,
        });
        expect(state.rows).toHaveLength(24);
        expect(bypassed.ids()).toEqual(
            longMessages()
                .map((message) => message.chatId)
                .reverse(),
        );
        expect(bypassed.scroller.querySelector(".chat-row-pending")).toBeNull();
        expect(bypassed.props.revealing).toBe(false);
        expect(bypassed.scrollWrite).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("a jump waits for its deferred target while a capture waits for every row", async () => {
        const ui = staged();
        expect(mountedIds()).not.toContain("m2");
        const completed: string[] = [];
        const jump = ui.instance.whenRendered(2).then(() => completed.push("jump"));
        await flushWaits();
        expect(completed).toEqual([]);

        const capture = ui.instance.whenRendered().then(() => completed.push("capture"));
        latest("m2").settle();
        await flushWaits();
        expect(completed).toEqual(["jump"]);

        for (const row of state.rows) row.settle();
        await Promise.all([jump, capture]);
        expect(completed).toEqual(["jump", "capture"]);
    });

    it.each([false, true])(
        "whenRendered arms every row before waiting (pending opening diff: %s)",
        async (pendingDiff) => {
            const ui = staged();
            if (pendingDiff) currentChatRef()!.chatId = "switch-before-flush";
            let done = false;
            const wait = ui.instance.whenRendered().then(() => {
                done = true;
            });
            await flushWaits();
            expect(mountedIds()).toHaveLength(12);
            expect(ui.scroller.querySelector(".chat-row-pending")).toBeNull();
            expect(ui.props.revealing).toBe(false);
            expect(done).toBe(false);
            for (const row of state.rows.filter((row) => !row.destroyed && row.props.messageId !== "m0")) row.settle();
            await flushWaits();
            expect(done).toBe(false);
            latest("m0").settle();
            await wait;
            expect(done).toBe(true);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    describe("rows added above the view", () => {
        const held = (ui: ReturnType<typeof render>) =>
            containers(ui)
                .filter((element) => element.classList.contains("chat-row-held"))
                .map((element) => element.dataset.messageId ?? "unmounted");
        const touch = (type: string, fingers: number) =>
            Object.assign(new Event(type), { touches: Array.from({ length: fingers }, () => ({})) });
        // The scroll gate's commit, up to two batches of six rows, then lifting the gate.
        const releaseFrames = () => flushWaits(64);
        // Settle the first stage, mount the remaining rows, then settle those.
        async function renderAll() {
            state.rows.forEach((row) => row.settle());
            await flushMountFrames();
            state.rows.forEach((row) => row.settle());
            await flushWaits();
        }

        // Finishes the opening reveal with a viewport-filling newest row so older rows wait on the scroll gate.
        async function revealedStaged() {
            const ui = staged();
            vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(100, 600));
            latest("m11").settle();
            await flushWaits(16);
            expect(ui.props.revealing).toBe(false);
            return ui;
        }

        it("holds an opening's older rows until they render and the reader stops scrolling", async () => {
            const ui = staged();
            expect(containers(ui).map((element) => element.classList.contains("chat-row-held"))).toEqual([
                false,
                ...Array(11).fill(true),
            ]);
            expect(ui.props.holding).toBe(true);
            vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(100, 600));
            latest("m11").settle();
            await flushWaits(16);
            expect(ui.props.revealing).toBe(false);
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            for (const row of state.rows.filter((row) => row.props.messageId !== "m0")) row.settle();
            await releaseFrames();
            // Rendered, but the reader is still scrolling.
            expect(held(ui)).toHaveLength(11);
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await releaseFrames();
            // m0 has not rendered yet.
            expect(held(ui)).toEqual(["m0"]);
            expect(ui.props.holding).toBe(true);
            latest("m0").settle();
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            expect(ui.props.holding).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("ends a scroll without scrollend after 400 ms without scroll input", async () => {
            const ui = await revealedStaged();
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            state.rows.forEach((row) => row.settle());
            await flushWaits(399);
            ui.scroller.dispatchEvent(new Event("scroll"));
            await flushWaits(399);
            expect(held(ui)).toHaveLength(11);
            await flushWaits(1);
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            expect(ui.props.holding).toBe(false);
        });

        it("keeps holding while a finger is down, even past scrollend", async () => {
            const ui = await revealedStaged();
            ui.scroller.dispatchEvent(touch("touchstart", 1));
            flushSync();
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            state.rows.forEach((row) => row.settle());
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await flushWaits(1000);
            expect(held(ui)).toHaveLength(11);
            ui.scroller.dispatchEvent(touch("touchend", 0));
            await flushWaits(399);
            expect(held(ui)).toHaveLength(11);
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("checks for a scroll again in the frame that would show the rows", async () => {
            const ui = await revealedStaged();
            state.rows.forEach((row) => row.settle());
            await flushWaits(16);
            // The release is scheduled but has not run. The wheel also mounts the last three rows.
            expect(mountedIds()).toHaveLength(9);
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            expect(mountedIds()).toHaveLength(12);
            state.rows.forEach((row) => row.settle());
            await releaseFrames();
            expect(held(ui)).toHaveLength(11);
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("pauses the next layout batch if the reader scrolls after the first six rows appear", async () => {
            const ui = await revealedStaged();
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            state.rows.forEach((row) => row.settle());
            await flushWaits();
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await flushWaits(32);
            expect(held(ui)).toEqual(["m4", "m3", "m2", "m1", "m0"]);
            ui.scroller.dispatchEvent(new Event("wheel"));
            await flushWaits(64);
            expect(held(ui)).toHaveLength(5);
            expect(ui.props.holding).toBe(true);
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            expect(ui.props.holding).toBe(false);
        });

        it("makes new scrolls wait for the main thread from a frame before the rows show to a frame after", async () => {
            const ui = await revealedStaged();
            const add = vi.spyOn(ui.scroller, "addEventListener");
            const remove = vi.spyOn(ui.scroller, "removeEventListener");
            const gates = () =>
                add.mock.calls
                    .filter(([, , options]) => (options as AddEventListenerOptions)?.passive === false)
                    .map(([event]) => event);
            state.rows.forEach((row) => row.settle());
            await flushWaits();
            expect(gates()).toEqual(["wheel", "touchstart"]);
            const gate = add.mock.calls.find(
                ([, , options]) => (options as AddEventListenerOptions)?.passive === false,
            )![1];
            // The gate's commit frame mounts the first six older rows.
            vi.advanceTimersToNextFrame();
            await flushWaits();
            state.rows.forEach((row) => row.settle());
            await flushWaits();
            expect(held(ui)).toHaveLength(11);
            await flushWaits(16);
            // Two rendered rows and three just mounted wait for the next layout batch.
            expect(held(ui)).toEqual(["m4", "m3", "m2", "m1", "m0"]);
            expect(remove.mock.calls.filter(([, listener]) => listener === gate)).toEqual([]);
            state.rows.slice(9).forEach((row) => row.settle());
            await flushWaits(16);
            expect(held(ui)).toEqual([]);
            expect(remove.mock.calls.filter(([, listener]) => listener === gate)).toEqual([]);
            await flushWaits(16);
            expect(remove.mock.calls.filter(([, listener]) => listener === gate).map(([event]) => event)).toEqual([
                "wheel",
                "touchstart",
            ]);
            expect(vi.getTimerCount()).toBe(0);
        });

        it("blocks scroll input during reveal without blocking zoom, sideways wheel, or controls", async () => {
            const ui = staged();
            expect(ui.scroller.classList.contains("chat-opening")).toBe(true);
            const verticalWheel = new WheelEvent("wheel", { deltaY: -120, cancelable: true });
            const sidewaysWheel = new WheelEvent("wheel", { deltaX: 80, deltaY: 0, cancelable: true });
            const zoomWheel = Object.defineProperty(
                new WheelEvent("wheel", { deltaY: -120, cancelable: true }),
                "ctrlKey",
                {
                    value: true,
                },
            );
            const touchMove = new Event("touchmove", { cancelable: true });
            const nonCancelableTouch = new Event("touchmove", { cancelable: false });
            const pageUp = new KeyboardEvent("keydown", { key: "PageUp", cancelable: true });
            const button = document.createElement("button");
            const textarea = document.createElement("textarea");
            ui.scroller.append(button, textarea);
            const buttonSpace = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
            const inputArrow = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });

            ui.scroller.dispatchEvent(verticalWheel);
            ui.scroller.dispatchEvent(sidewaysWheel);
            ui.scroller.dispatchEvent(zoomWheel);
            ui.scroller.dispatchEvent(touchMove);
            ui.scroller.dispatchEvent(nonCancelableTouch);
            ui.scroller.dispatchEvent(pageUp);
            button.dispatchEvent(buttonSpace);
            textarea.dispatchEvent(inputArrow);

            expect(verticalWheel.defaultPrevented).toBe(true);
            expect(sidewaysWheel.defaultPrevented).toBe(false);
            expect(zoomWheel.defaultPrevented).toBe(false);
            expect(touchMove.defaultPrevented).toBe(true);
            expect(nonCancelableTouch.defaultPrevented).toBe(false);
            expect(pageUp.defaultPrevented).toBe(true);
            expect(buttonSpace.defaultPrevented).toBe(false);
            expect(inputArrow.defaultPrevented).toBe(false);

            // Blocked opening inputs must not mark readerScrolling and delay held-row release by 400 ms.
            vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(100, 600));
            await renderAll();
            await flushWaits(16);
            expect(ui.props.revealing).toBe(false);
            expect(ui.scroller.classList.contains("chat-opening")).toBe(false);
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("un-holds older first-stage rows on demand when the newest row is short and waits for their in-view images", async () => {
            const ui = render(messages(4), 4, { suspendTrim: false, scrollTop: 0 });
            vi.spyOn(latest("m3").element, "getBoundingClientRect").mockReturnValue(rect(300, 480));
            vi.spyOn(latest("m2").element, "getBoundingClientRect").mockReturnValue(rect(90, 300));
            vi.spyOn(latest("m1").element, "getBoundingClientRect").mockReturnValue(rect(-100, 90));
            vi.spyOn(latest("m0").element, "getBoundingClientRect").mockReturnValue(rect(-300, -100));
            const img = document.createElement("img");
            Object.defineProperty(img, "complete", { value: false });
            latest("m2").element.append(img);

            expect(held(ui)).toEqual(["m2", "m1", "m0"]);
            state.rows.forEach((row) => row.settle());
            await flushWaits(16);
            // m3 revealed and m2 entered layout to load its in-view image; m1 and m0 stay held.
            expect(latest("m3").element.classList.contains("chat-row-pending")).toBe(false);
            expect(latest("m2").element.classList.contains("chat-row-held")).toBe(false);
            expect(latest("m2").element.classList.contains("chat-row-pending")).toBe(true);
            expect(held(ui)).toEqual(["m1", "m0"]);

            img.dispatchEvent(new Event("load"));
            await flushWaits(16);
            expect(ui.props.revealing).toBe(false);
            expect(latest("m2").element.classList.contains("chat-row-pending")).toBe(false);
            expect(held(ui)).toEqual(["m1", "m0"]);
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("keeps older rows held and protects the newest row's anchor past the 1200 ms deadline until it renders", async () => {
            const ui = staged();
            vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(0, 0));
            for (const row of state.rows.filter((row) => row.props.messageId !== "m11")) row.settle();
            await flushWaits(1200);
            expect(ui.props.revealing).toBe(false);
            expect(ui.scroller.classList.contains("chat-opening")).toBe(false);
            // Older rows stay out of layout while the newest row has still not settled its first render.
            await releaseFrames();
            expect(held(ui)).toHaveLength(11);
            // Scroll attempts during opening protection snap back instead of releasing the anchor.
            ui.scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
            ui.scroller.scrollTop = -240;
            ui.scroller.dispatchEvent(new Event("scroll"));
            expect(ui.scroller.scrollTop).toBe(0);
            // Once m11 settles, the anchor aligns and older rows release safely.
            vi.mocked(latest("m11").element.getBoundingClientRect).mockReturnValue(rect(-100, 600));
            latest("m11").settle();
            await flushWaits(0);
            expect(ui.scroller.scrollTop).toBe(-200);
            state.rows.forEach((row) => row.settle());
            await flushWaits(400);
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("clears opening protection and releases older rows when a newer reply supersedes the unrendered tail", async () => {
            const ui = staged();
            for (const row of state.rows.filter((row) => row.props.messageId !== "m11")) row.settle();
            await flushWaits(1200);
            expect(held(ui)).toHaveLength(11);
            ui.append("char");
            state.rows.forEach((row) => row.settle());
            await releaseFrames();
            expect(held(ui)).toEqual([]);
        });

        it("contains a held row only after it is shown and measured", async () => {
            const ui = staged();
            const observer = Observer.live.at(-1)!;
            await renderAll();
            const element = latest("m0").element;
            observer.deliver(element, false);
            expect(element.classList.contains("far")).toBe(false);
            expect(element.style.containIntrinsicBlockSize).toBe("");
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            observer.deliver(element, false);
            expect(element.classList.contains("far")).toBe(true);
            expect(element.style.containIntrinsicBlockSize).not.toBe("");
        });

        it("holds a loaded page above the view, never an appended reply", async () => {
            const ui = render(longMessages(20), 12);
            await renderAll();
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            ui.scroller.dispatchEvent(new Event("wheel"));
            ui.props.loadPages = 20;
            flushSync();
            expect(held(ui)).toEqual(["m7", "m6", "m5", "m4", "m3", "m2", "m1", "m0"]);
            expect(ui.props.holding).toBe(true);
            ui.append();
            // The window keeps the newest 20: m0 leaves it.
            expect(containers(ui)[0].dataset.messageId).toBe("m20");
            expect(held(ui)).toEqual(["m7", "m6", "m5", "m4", "m3", "m2", "m1"]);
            state.rows.forEach((row) => row.settle());
            ui.scroller.dispatchEvent(new Event("scrollend"));
            await releaseFrames();
            expect(held(ui)).toEqual([]);
            expect(ui.props.holding).toBe(false);
        });

        it.each(["capture", "suspendTrim", "whenRendered"])("%s shows held rows at once", async (mode) => {
            const ui = staged();
            ui.scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            if (mode === "capture") ui.props.loadPages = Infinity;
            if (mode === "suspendTrim") ui.props.suspendTrim = true;
            if (mode === "whenRendered") void ui.instance.whenRendered();
            await flushWaits();
            expect(held(ui)).toEqual([]);
            expect(ui.props.holding).toBe(false);
        });
    });

    it("a new opening and destroy cancel old staging without mounting removed rows", async () => {
        const ui = staged();
        const oldElements = containers(ui);
        const oldRows = [...state.rows];
        await flushWaits(1000);
        currentChatRef()!.chatId = "other";
        flushSync();
        expect(state.rows).toHaveLength(6);
        expect(oldRows.every((row) => row.destroyed)).toBe(true);
        expect(
            oldElements.every((element) => !element.isConnected && !element.classList.contains("chat-row-pending")),
        ).toBe(true);
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        expect(ui.scrollWrite.mock.calls).toEqual([[0], [0]]);
        oldRows.forEach((row) => row.settle());
        await flushWaits(200); // old visibility deadline
        expect(ui.props.revealing).toBe(true);
        await flushWaits(1800); // old mounting deadline; replacement has only aged 2000ms
        expect(mountedIds()).toEqual(["m11", "m10", "m9"]);
        const replacementElements = containers(ui);
        await unmount(ui.instance);
        instances.splice(instances.indexOf(ui.instance), 1);
        expect(state.rows).toHaveLength(6);
        expect(state.rows.every((row) => row.destroyed)).toBe(true);
        expect(replacementElements.every((element) => !element.classList.contains("chat-row-pending"))).toBe(true);
        expect(ui.props.revealing).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        ui.scroller.dispatchEvent(new Event("wheel"));
        state.rows.forEach((row) => row.settle());
        await flushWaits(3000);
        expect(state.rows).toHaveLength(6);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe("deferred transcript mount frames", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    });

    const transcript = (count: number) => messages(count).map((message) => ({ ...message, data: "x".repeat(2400) }));
    const newestFirst = (count: number) => Array.from({ length: count }, (_, i) => `m${count - 1 - i}`);
    const mountIds = (since = 0) => state.rows.slice(since).map((row) => row.props.messageId);

    async function flushSettles() {
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
    }

    async function nextFrame() {
        vi.advanceTimersToNextFrame();
        await flushSettles();
    }

    function switchChat(ui: ReturnType<typeof render>, chatId: string, input: ReturnType<typeof messages>) {
        flushSync(() => {
            currentChatRef()!.chatId = chatId;
            ui.props.messages = input;
        });
    }

    async function startChunking() {
        const ui = render(transcript(34));
        expect(mountIds()).toEqual(newestFirst(34).slice(0, 3));
        state.rows.forEach((row) => row.settle());
        await flushSettles();
        await nextFrame();
        expect(mountIds()).toEqual(newestFirst(34).slice(0, 9));
        return ui;
    }

    it("mounts six older rows per frame, newest first, after the newest rows settle on a warm return", async () => {
        const input = transcript(101);
        const ui = render(input);
        const initialRender = ui.instance.whenRendered();
        flushSync();
        state.rows.forEach((row) => row.settle());
        await initialRender;
        switchChat(ui, "other", [{ chatId: "other-0", data: "Another chat", role: "char" }]);
        const since = state.rows.length;
        switchChat(ui, "chat", input);

        const expected = newestFirst(101);
        const first = state.rows.slice(since);
        expect(mountIds(since)).toEqual(expected.slice(0, 3));
        for (const row of first.slice(0, -1)) row.settle();
        await flushSettles();
        await nextFrame();
        expect(mountIds(since)).toEqual(expected.slice(0, 3));

        first.at(-1)!.settle();
        await flushSettles();
        expect(mountIds(since)).toEqual(expected.slice(0, 3));
        for (let mounted = 3; mounted < expected.length; mounted += 6) {
            await nextFrame();
            expect(mountIds(since)).toEqual(expected.slice(0, mounted + 6));
        }
        expect(ui.ids()).toEqual(expected);
    });

    it("starts frame-sized mounts at the 3000 ms fallback when the newest rows have not settled", async () => {
        render(transcript(34));
        const expected = newestFirst(34);
        await vi.advanceTimersByTimeAsync(2999);
        expect(mountIds()).toEqual(expected.slice(0, 3));
        await vi.advanceTimersByTimeAsync(1);
        flushSync();
        expect(mountIds()).toEqual(expected.slice(0, 3));

        for (const count of [9, 15, 21, 27, 33, 34]) {
            await nextFrame();
            expect(mountIds()).toEqual(expected.slice(0, count));
        }
    });

    it.each(["wheel", "touchmove", "pointerdown", "capture", "suspendTrim"] as const)(
        "%s mounts the remaining rows without waiting for another frame",
        async (trigger) => {
            const ui = await startChunking();
            flushSync(() => {
                if (trigger === "capture" || trigger === "suspendTrim") ui.props[trigger] = true;
                else ui.scroller.dispatchEvent(new Event(trigger));
            });
            expect(ui.ids()).toEqual(newestFirst(34));
            expect(mountIds()).toHaveLength(34);
        },
    );

    it("whenRendered lays out the remaining rows before waiting for their renders", async () => {
        const ui = await startChunking();
        let rendered = false;
        const wait = ui.instance.whenRendered().then(() => (rendered = true));
        flushSync();
        expect(ui.ids()).toEqual(newestFirst(34));
        expect(ui.scroller.querySelector(".chat-row-held, .chat-row-pending")).toBeNull();
        expect(vi.getTimerCount()).toBe(0);

        for (const row of state.rows) {
            if (row.props.messageId !== "m0") row.settle();
        }
        await flushSettles();
        expect(rendered).toBe(false);
        latest("m0").settle();
        await wait;
        expect(rendered).toBe(true);
    });

    it("replacing an opening cancels its pending frame and never mounts its remaining rows", async () => {
        const ui = await startChunking();
        const oldRows = [...state.rows];
        switchChat(ui, "other", [{ chatId: "other-0", data: "Another chat", role: "char" }]);
        expect(mountIds(oldRows.length)).toEqual(["other-0"]);
        expect(oldRows.every((row) => row.destroyed)).toBe(true);
        // The short replacement needs only its own reveal deadline.
        expect(vi.getTimerCount()).toBe(1);

        latest("other-0").settle();
        await flushSettles();
        await nextFrame();
        expect(mountIds(oldRows.length)).toEqual(["other-0"]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("unmounting during chunking drops the remaining rows and scheduled work", async () => {
        const ui = await startChunking();
        const before = mountIds();
        await unmount(ui.instance);
        instances.splice(instances.indexOf(ui.instance), 1);
        expect(state.rows.every((row) => row.destroyed)).toBe(true);
        expect(vi.getTimerCount()).toBe(0);

        state.rows.forEach((row) => row.settle());
        await flushSettles();
        expect(mountIds()).toEqual(before);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("removing a deferred row during chunking mounts the surviving rows immediately", async () => {
        const ui = await startChunking();
        flushSync(() => ui.props.messages.splice(18, 1));

        const expected = newestFirst(34).filter((id) => id !== "m18");
        expect(ui.ids()).toEqual(expected);
        expect(mountIds()).toHaveLength(expected.length);
        await nextFrame();
        expect(mountIds()).toHaveLength(expected.length);
        expect(mountIds()).not.toContain("m18");
    });

    it("takes the next chunk from the new viewport order when the same rows are reordered", async () => {
        const ui = await startChunking();
        flushSync(() => {
            const input = ui.props.messages;
            [input[0], input[24]] = [input[24], input[0]];
        });
        expect(mountIds()).toHaveLength(9);

        await nextFrame();
        expect(mountIds(9)).toEqual(["m0", "m23", "m22", "m21", "m20", "m19"]);
        for (const count of [21, 27, 33, 34]) {
            await nextFrame();
            expect(mountIds()).toHaveLength(count);
        }
        expect(mountIds(15)).toEqual([...newestFirst(19).slice(0, -1), "m24"]);
    });
});
