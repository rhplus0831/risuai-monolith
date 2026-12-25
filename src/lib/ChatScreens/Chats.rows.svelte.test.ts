// @vitest-environment happy-dom

import { flushSync, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
import { CHAT_ROW_CAP } from "../../../shared/chatLoadPages.ts";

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
import { getCharImage } from "src/ts/characters";
import { currentChatRef } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { ReloadChatPointer } from "src/ts/stores.svelte";
import {
    Observer,
    clearUpdates,
    heldValues,
    instances,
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

describe("chat row invalidation", () => {
    it("requests original row avatars when mounted under cardboard", () => {
        settings.ui.theme = "cardboard";
        const input = messages(4);
        render(input, input.length, { suspendTrim: true, scrollTop: 0 });

        // Normalize an omitted third argument and an explicit undefined to the same original-image request.
        const requests = vi.mocked(getCharImage).mock.calls.map(([path, type, thumb]) => [path, type, thumb]);
        expect(requests).toEqual(
            expect.arrayContaining([
                ["char.png", "css", undefined],
                ["user.png", "css", undefined],
            ]),
        );
        expect(state.rows).toHaveLength(4);
        for (const row of state.rows) {
            const source = input[row.props.idx].role === "user" ? "user.png" : "char.png";
            expect(row.props.img).toBe(`image:${source}:original`);
        }
    });

    it("switches every shown row between 512 px thumbnails and originals without remounting", () => {
        const input = messages(4);
        render(input, input.length, { suspendTrim: true, scrollTop: 0 });
        const shown = [...state.rows];
        expect(shown).toHaveLength(4);
        expect(getCharImage).toHaveBeenCalledWith("char.png", "css", 512);
        expect(getCharImage).toHaveBeenCalledWith("user.png", "css", 512);
        for (const row of shown) {
            const source = input[row.props.idx].role === "user" ? "user.png" : "char.png";
            expect(row.props.img).toBe(`image:${source}`);
        }

        for (const { theme, thumb, suffix } of [
            { theme: "cardboard", thumb: undefined, suffix: ":original" },
            { theme: "standard", thumb: 512, suffix: "" },
        ]) {
            clearUpdates();
            vi.mocked(getCharImage).mockClear();
            settings.ui.theme = theme;
            flushSync();

            const requests = vi.mocked(getCharImage).mock.calls.map(([path, type, size]) => [path, type, size]);
            expect(requests).toEqual(
                expect.arrayContaining([
                    ["char.png", "css", thumb],
                    ["user.png", "css", thumb],
                ]),
            );
            for (const row of shown) {
                const source = input[row.props.idx].role === "user" ? "user.png" : "char.png";
                expect(row.updates).toContainEqual(expect.objectContaining({ img: `image:${source}${suffix}` }));
                expect(row.destroyed).toBe(false);
                expect(latest(row.props.messageId)).toBe(row);
            }
            expect(state.rows).toHaveLength(shown.length);
        }
    });

    it.each(["off", "balanced", "strong"] as const)("isolates streamed chunks with mode %s", (mode) => {
        setStreamingState({ chaId: "c", chatId: "chat" }, { messageId: "m4", mode });
        const untouchedReads = vi.fn();
        const input = messages(6);
        // A prop getter observes transcript work, including a full diff which emits no updates.
        Object.defineProperty(input[0], "role", {
            enumerable: true,
            get: () => {
                untouchedReads();
                return "char";
            },
        });
        const { props, scroller } = render(input);
        const scrollRead = vi.spyOn(scroller, "scrollTop", "get").mockReturnValue(0);
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        untouchedReads.mockClear();
        clearUpdates();
        for (const text of ["stream 1", "stream 2", "stream 3"]) {
            props.messages[4].data = text;
            flushSync();
        }
        expect(latest("m4").updates).toEqual(
            ["stream 1", "stream 2", "stream 3"].map((text) => ({ message: text, rawStreamingText: text })),
        );
        expect(state.rows).toHaveLength(6);
        expect(state.rows.filter((row) => row.props.messageId !== "m4").flatMap((row) => row.updates)).toEqual([]);
        expect(untouchedReads).not.toHaveBeenCalled();
        expect(scrollRead).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });

    it("keeps a stream on its source chat when a branch reuses the same message id", () => {
        const message = { role: "char" as const, chatId: "shared", data: "Hel" };
        setStreamingState({ chaId: "c", chatId: "chat" }, { messageId: "shared", mode: "off" });
        const { props } = render([message]);
        const source = latest("shared");

        props.messages = [{ ...message, data: "Hello" }];
        flushSync();
        expect(state.rows).toHaveLength(1);
        expect(source.updates).toEqual([{ message: "Hello", rawStreamingText: "Hello" }]);

        currentChatRef()!.chatId = "branch";
        props.messages = [{ ...message }];
        flushSync();
        const branch = latest("shared");
        expect(branch).not.toBe(source);
        props.messages = [{ ...message, data: "Hello" }];
        flushSync();
        expect(branch.destroyed).toBe(true);
        expect(latest("shared").props.message).toBe("Hello");
    });

    it("keeps a row's absolute transform coordinate as paging and hydration shift its local offset", () => {
        const transcript = messages(150);
        state.windowStart = 120;
        const { props } = render(transcript.slice(120));
        const newest = latest("m149");
        expect(newest.props).toMatchObject({ idx: 29, absoluteChatIndex: 149 });
        for (const [start, idx] of [
            [90, 59],
            [0, 149],
        ]) {
            state.windowStart = start;
            props.messages = structuredClone(transcript.slice(start));
            flushSync();
            expect(latest("m149")).toBe(newest);
            expect(Object.assign({}, newest.props, ...newest.updates)).toMatchObject({
                idx,
                messageId: "m149",
                absoluteChatIndex: 149,
            });
        }
    });

    it("reuses rows after reloading cloned legacy disabled values and shifts them on prepend", () => {
        const input = messages(2);
        input[0].data = "first ".repeat(1000);
        input[0].disabled = { legacy: true };
        const { props } = render(input, 3);
        expect(state.rows.map((row) => row.props.message)).toEqual([input[1].data, input[0].data]);

        props.messages = structuredClone(input);
        flushSync();
        expect(state.rows).toHaveLength(2);
        expect(state.rows.flatMap((row) => row.updates)).toEqual([]);

        props.messages = [{ role: "user", data: "Earlier", chatId: "earlier" }, ...structuredClone(input)];
        flushSync();
        expect(state.rows).toHaveLength(3);
        expect(latest("m1").updates).toEqual([{ idx: 2, absoluteChatIndex: 2 }]);
        expect(latest("m0").updates).toEqual([{ idx: 1, absoluteChatIndex: 1 }]);
    });

    it("updates the comment flag both ways without remounting when text and role stay the same", () => {
        const input = messages(6);
        input[2].isComment = false;
        const { props } = render(input);
        const row = latest("m2");
        expect(row.props.isComment).toBe(false);

        for (const isComment of [true, false]) {
            clearUpdates();
            props.messages[2].isComment = isComment;
            flushSync();

            expect(row.updates).toEqual([{ isComment }]);
            expect(latest("m2")).toBe(row);
            expect(row.destroyed).toBe(false);
            expect(state.rows).toHaveLength(6);
        }
    });

    it.each(["text", "reload", "disabled"])("remounts only the row whose %s changes", (field) => {
        const { props } = render();
        const before = [...state.rows];
        if (field === "text") props.messages[2].data = "edited";
        if (field === "disabled") props.messages[2].disabled = true;
        if (field === "reload") ReloadChatPointer.set({ "m:m2": 1 });
        flushSync();
        expect(state.rows.slice(6).map((row) => row.props.messageId)).toEqual(["m2"]);
        expect(before.filter((row) => row.destroyed).map((row) => row.props.messageId)).toEqual(["m2"]);
        expect(before.flatMap((row) => row.updates)).toEqual([]);
        if (field === "text") expect(latest("m2").props.message).toBe("edited");
    });

    it.each(["character", "user"])("remounts only %s rows when their portrait mode changes", (who) => {
        const { props } = render();
        if (who === "character") props.currentCharacter.largePortrait = true;
        else props.userIconPortrait = true;
        flushSync();
        const affected = who === "character" ? ["m4", "m2", "m0"] : ["m5", "m3", "m1"];
        expect(state.rows.slice(6).map((row) => row.props.messageId)).toEqual(affected);
        expect(
            state.rows
                .slice(0, 6)
                .filter((row) => row.destroyed)
                .map((row) => row.props.messageId),
        ).toEqual(affected);
        expect(state.rows.slice(6).every((row) => row.props.largePortrait)).toBe(true);
    });

    it.each(["character", "user"])("updates %s names and images in place", (who) => {
        const { props } = render();
        if (who === "character") props.currentCharacter.name = "Renamed";
        else props.currentUsername = "Renamed";
        flushSync();
        const affected = who === "character" ? ["m4", "m2", "m0"] : ["m5", "m3", "m1"];
        for (const row of state.rows)
            expect(row.updates).toEqual(affected.includes(row.props.messageId) ? [{ name: "Renamed" }] : []);
        clearUpdates();
        if (who === "character") props.currentCharacter.image = "new.png";
        else props.userIcon = "new.png";
        flushSync();
        for (const row of state.rows)
            expect(row.updates).toEqual(affected.includes(row.props.messageId) ? [{ img: "image:new.png" }] : []);
        expect(state.rows).toHaveLength(6);
        expect(state.rows.some((row) => row.destroyed)).toBe(false);
    });

    it("reacts to the folded index and loaded window without showing newer messages", () => {
        const { props, ids } = render(messages(10), 3);
        expect(ids()).toEqual(["m9", "m8", "m7"]);
        folded.index = 2;
        flushSync();
        expect(ids()).toEqual(["m2", "m1", "m0"]);
        const retained = [latest("m2"), latest("m1"), latest("m0")];
        // The owner adds messages.length - foldedIndex when unfolding, preserving these rows.
        props.loadPages += props.messages.length - folded.index;
        folded.index = -1;
        flushSync();
        expect(ids()).toEqual(
            messages(10)
                .map((message) => message.chatId)
                .reverse(),
        );
        expect(retained.every((row) => !row.destroyed)).toBe(true);
        props.loadPages = 2;
        flushSync();
        expect(ids()).toEqual(["m9", "m8"]);
    });
});

describe("rows of a list that keeps changing", () => {
    const withArrows = (scroller: Element) =>
        heldValues(scroller)
            .filter((row) => row.rerollIcon)
            .map((row) => row.messageId);

    it("keeps the arrows on the newest message through deletions and a send", () => {
        const { props, scroller, append } = render(messages(10));
        expect(withArrows(scroller)).toEqual(["m9"]);
        for (const newest of ["m8", "m7", "m6", "m5"]) {
            props.messages.pop();
            flushSync();
            expect(withArrows(scroller)).toEqual([newest]);
        }
        append("user");
        append("char");
        expect(withArrows(scroller)).toEqual(["m7"]);
    });

    it("lets only the row with the arrows ask for another reply", () => {
        const onReroll = vi.fn();
        const unReroll = vi.fn();
        render(messages(4), 4, undefined, { onReroll, unReroll });
        const press = (id: string) => {
            latest(id).props.onReroll();
            latest(id).props.unReroll();
        };
        for (const id of ["m0", "m1", "m2"]) press(id);
        expect(onReroll).not.toHaveBeenCalled();
        expect(unReroll).not.toHaveBeenCalled();
        press("m3");
        expect(onReroll).toHaveBeenCalledOnce();
        expect(unReroll).toHaveBeenCalledOnce();
    });

    // Every step leaves the rows as the same chat shows them when it is opened anew.
    it.each([1, 2, 3])("shows what a new mount shows after each random change (seed %i)", (seed) => {
        let random = seed;
        const below = (limit: number) => {
            random = (Math.imul(random ^ (random >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
            return ((random ^ (random >>> 13)) >>> 0) % limit;
        };
        const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
        let made = 0;
        const message = (role: Message["role"], data = `text ${++made}`): Message => ({
            chatId: `n${++made}`,
            data,
            role,
        });
        const ref = { chaId: "c", chatId: "chat" };
        const { props, scroller } = render(messages(8));
        let removed: Message[] = [];
        let otherChat = messages(5).map((entry) => ({ ...entry, chatId: `other-${entry.chatId}` }));
        const any = () => props.messages[below(props.messages.length)];
        const steps: Record<string, () => void> = {
            "send and stream a reply": () => {
                props.messages.push(message("user"));
                flushSync();
                const reply = message("char", "");
                props.messages.push(reply);
                setLockedMessages(ref, [reply.chatId], [reply.chatId]);
                setStreamingState(ref, { messageId: reply.chatId, mode: below(2) ? "off" : "balanced" });
                flushSync();
                props.messages.at(-1)!.data = "streamed";
                flushSync();
                setStreamingState(ref, null);
                flushSync();
                setLockedMessages(ref, []);
            },
            "delete the newest": () => (removed = props.messages.splice(-1, 1)),
            "delete one": () => (removed = props.messages.splice(below(props.messages.length), 1)),
            "delete from one on": () => (removed = props.messages.splice(-1 - below(3))),
            undo: () => props.messages.push(...removed.splice(0)),
            "add a comment": () => props.messages.push({ ...message("char"), isComment: true }),
            "make a comment or a message": () => {
                const entry = any();
                entry.isComment = !entry.isComment;
            },
            "disable or enable": () => {
                const entry = any();
                entry.disabled = !entry.disabled;
            },
            "reroll in place": () => (props.messages.at(-1)!.data = `rerolled ${++made}`),
            "reroll by removal": () => props.messages.splice(-1, 1, message("char")),
            "edit on another device": () => {
                const list = clone(props.messages);
                list[below(list.length)].data = `edited ${++made}`;
                list.splice(below(list.length), below(2), message("user"));
                props.messages = list;
            },
            "switch the chat": () => {
                const next = otherChat;
                otherChat = clone(props.messages);
                ref.chatId = currentChatRef()!.chatId = ref.chatId === "chat" ? "branch" : "chat";
                props.messages = next;
                removed = [];
            },
            "trim or grow the window": () => (props.loadPages = 2 + below(12)),
            "rename and change pictures": () => {
                props.currentCharacter.name = `Name ${++made}`;
                props.userIcon = `user-${made}.png`;
            },
            "change the theme": () => (settings.ui.theme = settings.ui.theme === "standard" ? "cardboard" : "standard"),
            "reload one row": () => ReloadChatPointer.set({ [`m:${any().chatId}`]: ++made }),
        };
        const names = Object.keys(steps);
        for (let step = 0; step < 60; step++) {
            if (props.messages.length < 4) props.messages.push(message("user"), message("char"));
            const name = names[below(names.length)];
            steps[name]();
            flushSync();
            // The reader's first wheel mounts the older rows of a chat that was just opened.
            scroller.dispatchEvent(new Event("wheel"));
            flushSync();
            const shown = heldValues(scroller);
            const anew = render(
                clone(props.messages),
                props.loadPages,
                { suspendTrim: true, scrollTop: 0 },
                { currentCharacter: clone(props.currentCharacter), userIcon: props.userIcon },
            );
            expect(shown, `step ${step}: ${name}`).toEqual(heldValues(anew.scroller));
            const newest = props.messages.findLast((entry) => !entry.isComment)?.chatId;
            const expected = shown.some((row) => row.messageId === newest) ? [newest] : [];
            expect(withArrows(scroller), `step ${step}: ${name}`).toEqual(expected);
            void unmount(instances.pop()!);
            anew.scroller.remove();
        }
    });
});

function trimmable(visible = 5) {
    const ui = render(messages(200), 250);
    // The opening window mounts only its newest rows; scrolling up mounts the rest before the append.
    ui.scroller.dispatchEvent(new Event("wheel"));
    flushSync();
    for (const row of state.rows)
        vi.spyOn(row.element, "getBoundingClientRect").mockReturnValue(
            row.props.idx >= 200 - visible ? rect(100, 120) : rect(60, 80),
        );
    const onTrim = vi.fn((keep: number) => {
        ui.props.loadPages = keep;
        return keep;
    });
    ui.props.onTrim = onTrim;
    flushSync();
    // The opening reveal batch wrote `scrollTop = 0` once at mount; the trim itself must not scroll.
    ui.scrollWrite.mockClear();
    return { ...ui, onTrim };
}

describe("append-time window trim", () => {
    it.each([149, 150])("enforces the cap on an append from %i mounted rows", (count) => {
        const { props, append, ids } = render(messages(count), 200);
        for (const row of state.rows) vi.spyOn(row.element, "getBoundingClientRect").mockReturnValue(rect(60, 80));
        const onTrim = vi.fn((keep: number) => {
            props.loadPages = keep;
            return keep;
        });
        props.onTrim = onTrim;
        flushSync();
        append();
        expect.soft(onTrim.mock.calls).toEqual(count === 149 ? [] : [[150]]);
        expect(ids()).toHaveLength(150);
    });

    it.each([5, 160])("keeps the cap or visible rows plus a page (%i existing visible rows)", async (visible) => {
        expect(CHAT_ROW_CAP).toBe(150);
        const { props, onTrim, append, ids, scroller, scrollWrite } = trimmable(visible);
        // Include the newly appended reply in the rows at/below the viewport.
        const keep = Math.max(150, visible + 1 + 15);
        const survivors = state.rows.filter((row) => row.props.idx >= 201 - keep);
        const anchor = latest("m199").element;
        // Retired rows are disposed over animation frames, a few per frame: run the frames by hand,
        // and charge 1 ms per clock read so each frame's 4 ms budget covers a few unmounts.
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
        let now = 0;
        vi.spyOn(performance, "now").mockImplementation(() => ++now);
        append();
        expect(onTrim.mock.calls).toEqual([[keep]]);
        expect(props.loadPages).toBe(keep);
        expect(ids()).toEqual(Array.from({ length: keep }, (_, offset) => `m${200 - offset}`));
        expect(survivors.every((row) => row.element.isConnected && !row.destroyed)).toBe(true);
        expect(scroller.scrollTop).toBe(0);
        // happy-dom has no layout: check the stable anchor/order and no scroll offset writes.
        // Actual pixel anchoring still needs a browser.
        expect(latest("m199").element).toBe(anchor);
        expect(scrollWrite).not.toHaveBeenCalled();
        const retired = state.rows.filter((row) => row.props.idx < 201 - keep);
        expect(retired.every((row) => !row.element.isConnected)).toBe(true);
        const destroyed = () => retired.filter((row) => row.destroyed).length;
        expect(destroyed()).toBe(0);
        vi.advanceTimersToNextFrame();
        expect(destroyed()).toBeGreaterThan(0);
        expect(destroyed()).toBeLessThan(retired.length);
        for (let frame = 1; frame < retired.length && destroyed() < retired.length; frame++) {
            vi.advanceTimersToNextFrame();
        }
        expect(destroyed()).toBe(retired.length);
        expect(survivors.every((row) => !row.destroyed)).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each(["scrolled up", "suspended", "capture", "folded", "instance editor", "message editor", "partial editor"])(
        "does not trim when %s",
        (guard) => {
            const { props, onTrim, append, scroller } = trimmable();
            if (guard === "scrolled up") scroller.scrollTop = -4;
            if (guard === "suspended") props.suspendTrim = true;
            if (guard === "capture") props.loadPages = Infinity;
            if (guard === "folded") folded.index = 190;
            if (guard === "instance editor") latest("m0").editing = true;
            if (guard === "message editor" || guard === "partial editor") {
                const editor = document.createElement("div");
                editor.className = guard === "message editor" ? "message-edit-area" : "partial-edit-overlay";
                latest("m0").element.append(editor);
            }
            flushSync();
            append();
            expect(onTrim).not.toHaveBeenCalled();
            expect(latest("m0").element.isConnected).toBe(true);
            expect(latest("m0").destroyed).toBe(false);
        },
    );

    it("allows an editor in a kept row and waits for an append in the same chat", () => {
        const { props, onTrim, append } = trimmable();
        latest("m199").editing = true;
        props.messages[0].data = "edit without append";
        flushSync();
        expect(onTrim).not.toHaveBeenCalled();
        currentChatRef()!.chatId = "other";
        append();
        expect(onTrim).not.toHaveBeenCalled();
        latest("m200").editing = true;
        append();
        expect(onTrim.mock.calls).toEqual([[150]]);
    });
});

describe("distant row containment", () => {
    async function renderOpened() {
        const ui = render();
        for (const row of state.rows) row.settle();
        await ui.instance.whenRendered();
        return ui;
    }

    it("marks only non-intersecting rows far with two scroller heights of margin", async () => {
        const { scroller } = await renderOpened();
        const observer = Observer.live[0];
        expect(observer.options.root).toBe(scroller);
        expect(observer.options.rootMargin).toMatch(/^800px\b/);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
        observer.deliver(latest("m0").element, false);
        observer.deliver(latest("m1").element, true);
        expect(latest("m0").element.classList.contains("far")).toBe(true);
        expect(latest("m1").element.classList.contains("far")).toBe(false);
        observer.deliver(latest("m0").element, true);
        expect(latest("m0").element.classList.contains("far")).toBe(false);
    });

    it("keeps instance, original and partial editors near and clears far for capture", async () => {
        const { props } = await renderOpened();
        latest("m0").editing = true;
        for (const [id, className] of [
            ["m1", "message-edit-area"],
            ["m2", "partial-edit-overlay"],
        ]) {
            const editor = document.createElement("div");
            editor.className = className;
            latest(id).element.append(editor);
        }
        for (const row of state.rows) Observer.live[0].deliver(row.element, false);
        expect(["m0", "m1", "m2"].map((id) => latest(id).element.classList.contains("far"))).toEqual([
            false,
            false,
            false,
        ]);
        expect(latest("m3").element.classList.contains("far")).toBe(true);
        props.loadPages = Infinity;
        flushSync();
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
        for (const row of state.rows) Observer.live[0].deliver(row.element, false);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
    });

    it("clears far for a bounded capture as for an unbounded window, without growing the window", () => {
        const { props } = render();
        const mounted = state.rows.length;
        for (const row of state.rows) Observer.live[0].deliver(row.element, false);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(true);
        props.capture = true;
        flushSync();
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
        for (const row of state.rows) Observer.live.at(-1)!.deliver(row.element, false);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
        expect(state.rows).toHaveLength(mounted);
        props.capture = false;
        flushSync();
        for (const row of state.rows) Observer.live.at(-1)!.deliver(row.element, false);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(true);
    });

    it("does not mark rows far without IntersectionObserver", () => {
        vi.stubGlobal("IntersectionObserver", undefined);
        const { props } = render();
        props.messages[0].data = "changed";
        flushSync();
        expect(Observer.live).toHaveLength(0);
        expect(state.rows.some((row) => row.element.classList.contains("far"))).toBe(false);
    });
});
