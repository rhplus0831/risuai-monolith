// @vitest-environment happy-dom

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { runMessageJump, type MessageJumpDeps, type MessageJumpTarget } from "./messageJump";

type Hooks = Partial<Record<"tick" | "whenRendered" | "settleImages", () => void>>;

/**
 * A chat screen in miniature: messages by id, the fold and window, rows rendered for the window as
 * `Chats.svelte` would (connected elements with `data-chat-index` and `data-chat-id`), the three
 * waits as resolved promises whose hooks run when the wait starts (the chat changes under the
 * jump there), and a log of the scrolls and the ring.
 */
function screen(ids: string[], options: { loadPages?: number; folded?: number } = {}) {
    const state = {
        messages: ids.map((chatId) => ({ chatId })),
        loadPages: options.loadPages ?? 10,
        folded: options.folded ?? -1,
        windowEnds: [] as (number | null)[],
        prepared: [] as MessageJumpTarget[],
        rendered: [] as number[],
        current: true,
        clearFoldCalls: 0,
        setLoadPagesCalls: [] as number[],
        scrolled: [] as string[],
        rung: [] as string[],
        isCurrentCalls: 0,
    };
    const hooks: Hooks = {};
    const container = document.createElement("div");
    document.body.appendChild(container);
    onTestFinished(() => container.remove());
    const render = () => {
        container.replaceChildren();
        // Chats renders newest first. The screen mounts the greeting when the window reaches the start.
        const last = state.messages.length - 1;
        const end = Math.min(state.windowEnds.at(-1) ?? last, last);
        for (let index = end; index >= Math.max(0, end + 1 - state.loadPages); index--) {
            const row = document.createElement("div");
            row.dataset.chatIndex = String(index);
            row.dataset.chatId = state.messages[index].chatId;
            container.appendChild(row);
        }
        if (end < state.loadPages) {
            const greeting = document.createElement("div");
            greeting.dataset.chatIndex = "-1";
            container.appendChild(greeting);
        }
    };
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => {
        stop = resolve;
    });
    const deps: MessageJumpDeps = {
        isCurrent: () => {
            state.isCurrentCalls += 1;
            return state.current;
        },
        stopped,
        messages: () => state.messages,
        foldedIndex: () => state.folded,
        clearFold: () => {
            state.clearFoldCalls += 1;
            // `chatFoldedStateMessageIndex` follows `chatFoldedState.data` in an effect: after the tick.
            hooks.tick = hooks.tick ?? (() => {});
            const inner = hooks.tick;
            hooks.tick = () => {
                state.folded = -1;
                hooks.tick = inner;
                inner();
            };
        },
        prepareTarget: async (target) => {
            state.prepared.push(target);
            return true;
        },
        setWindowEnd: (value) => state.windowEnds.push(value),
        loadPages: () => state.loadPages,
        setLoadPages: (value) => {
            state.loadPages = value;
            state.setLoadPagesCalls.push(value);
        },
        tick: async () => {
            hooks.tick?.();
            render();
        },
        whenRendered: async (index) => {
            state.rendered.push(index);
            hooks.whenRendered?.();
            render();
        },
        findRow: (index) => {
            const row = container.querySelector<HTMLElement>(`[data-chat-index="${index}"]`);
            return row?.isConnected ? row : null;
        },
        scrollTo: (row) => {
            state.scrolled.push(`${row.dataset.chatIndex}:${row.dataset.chatId}`);
        },
        settleImages: async () => {
            hooks.settleImages?.();
            render();
        },
        ring: (row) => {
            state.rung.push(`${row.dataset.chatIndex}:${row.dataset.chatId}`);
        },
    };
    return { state, deps, hooks, stop };
}

const ids = (count: number) => Array.from({ length: count }, (_, i) => `m${i}`);

describe("runMessageJump", () => {
    it.each([
        { initial: 1, size: 11, first: 145, end: 155 },
        { initial: 11, size: 11, first: 145, end: 155 },
        { initial: 80, size: 80, first: 111, end: 190 },
        { initial: 201, size: 200, first: 51, end: 250 },
    ])("bounds a $initial-row window around the target", async ({ initial, size, first, end }) => {
        const { deps, state } = screen(ids(1000), { loadPages: initial });
        await expect(runMessageJump("m150", deps)).resolves.toBe("done");
        expect(state.windowEnds).toEqual([end]);
        expect(state.loadPages).toBe(size);
        expect(state.setLoadPagesCalls).toEqual(size === initial ? [] : [size]);
        expect(deps.findRow(first - 1)).toBeNull();
        expect(deps.findRow(first)?.dataset.chatId).toBe(`m${first}`);
        expect(deps.findRow(end)?.dataset.chatId).toBe(`m${end}`);
        expect(deps.findRow(end + 1)).toBeNull();
        expect(state.rung).toEqual(["150:m150"]);
    });

    it("finds the message by id, scrolls a row before it first, then the row twice and rings it", async () => {
        const { state, deps } = screen(ids(50));
        await expect(runMessageJump("m10", deps)).resolves.toBe("done");
        expect(state.setLoadPagesCalls).toEqual([11]);
        expect(state.windowEnds).toEqual([15]);
        expect(state.clearFoldCalls).toBe(0);
        expect(state.scrolled).toEqual(["7:m7", "10:m10", "10:m10"]);
        expect(state.rung).toEqual(["10:m10"]);
        // After preparation, at the start of the round, and after each of the four render waits.
        expect(state.isCurrentCalls).toBe(6);
    });

    it("answers gone for an id the chat does not hold, without touching the window", async () => {
        const { state, deps } = screen(ids(5));
        await expect(runMessageJump("other", deps)).resolves.toBe("gone");
        expect(state.setLoadPagesCalls).toEqual([]);
        expect(state.windowEnds).toEqual([]);
        expect(state.scrolled).toEqual([]);
    });

    it("stops once the jump lost the screen after an await, without scrolling", async () => {
        const { state, deps, hooks } = screen(ids(50));
        hooks.whenRendered = () => {
            state.current = false;
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("stopped");
        expect(state.setLoadPagesCalls).toEqual([11]);
        expect(state.windowEnds).toEqual([15]);
        expect(state.scrolled).toEqual([]);
        expect(state.rung).toEqual([]);
    });

    it("stops when the jump is dropped while a wait never settles, and when the chat is not loaded", async () => {
        const { state, deps, stop } = screen(ids(50));
        const rendering = new Promise<void>((started) => {
            deps.whenRendered = () => new Promise<void>(() => started());
        });
        const run = runMessageJump("m10", deps);
        let settled = false;
        void run.then(() => {
            settled = true;
        });
        await rendering;
        expect(settled).toBe(false);
        state.current = false;
        stop();
        await expect(run).resolves.toBe("stopped");
        expect(state.scrolled).toEqual([]);

        const unloaded = screen(ids(5));
        unloaded.deps.messages = () => null;
        await expect(runMessageJump("m1", unloaded.deps)).resolves.toBe("stopped");
    });

    it("clears a fold before, at or after the target without expanding to the tail", async () => {
        for (const folded of [20, 30, 40]) {
            const { state, deps } = screen(ids(50), { loadPages: 10, folded });
            await expect(runMessageJump("m30", deps)).resolves.toBe("done");
            expect(state.clearFoldCalls).toBe(1);
            expect(state.folded).toBe(-1);
            expect(state.windowEnds).toEqual([35]);
            expect(state.setLoadPagesCalls).toEqual([11]);
            expect(state.rung).toEqual(["30:m30"]);
        }
    });

    it("follows the message when an older message is inserted while the rows mount", async () => {
        const { state, deps, hooks } = screen(ids(50));
        hooks.tick = () => {
            state.messages = [{ chatId: "older" }, ...state.messages];
            hooks.tick = undefined;
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("done");
        expect(state.scrolled).toEqual(["8:m7", "11:m10", "11:m10"]);
        expect(state.rung).toEqual(["11:m10"]);
    });

    it("plans again when older messages push the target past the mounted end", async () => {
        const { state, deps, hooks } = screen(ids(50));
        hooks.whenRendered = () => {
            state.messages = [...ids(10).map((id) => ({ chatId: `old-${id}` })), ...state.messages];
            hooks.whenRendered = undefined;
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("done");
        expect(state.setLoadPagesCalls).toEqual([11]);
        expect(state.windowEnds).toEqual([15, 25]);
        expect(state.rendered).toEqual([10, 20]);
        expect(state.rung).toEqual(["20:m10"]);
    });

    it("answers gone when the message is deleted while the images settle, without the final scroll", async () => {
        const { state, deps, hooks } = screen(ids(50));
        hooks.settleImages = () => {
            state.messages = state.messages.filter((message) => message.chatId !== "m10");
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("gone");
        expect(state.scrolled).toEqual(["7:m7"]);
        expect(state.rung).toEqual([]);
    });

    it("gives up after five rounds when the row never renders the message", async () => {
        const { state, deps } = screen(ids(50));
        const findRow = deps.findRow;
        deps.findRow = (index) => {
            const row = findRow(index);
            if (row) row.dataset.chatId = "someone-else";
            return row;
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("stopped");
        expect(state.setLoadPagesCalls).toEqual([11]);
        expect(state.windowEnds).toEqual(Array(5).fill(15));
        expect(state.scrolled).toEqual([]);
        // Preparation, then the start of each round and both waits before looking up the row.
        expect(state.isCurrentCalls).toBe(1 + 5 * 3);
    });

    it("does not scroll a stale row: the final lookups are by the current index and id", async () => {
        const { state, deps, hooks } = screen(ids(50));
        const scrollTo = vi.fn(deps.scrollTo);
        deps.scrollTo = scrollTo;
        // The final tick inserts an older message: the last scroll and the ring use the shifted row.
        let ticks = 0;
        hooks.tick = () => {
            ticks += 1;
            if (ticks === 2) state.messages = [{ chatId: "older" }, ...state.messages];
        };
        await expect(runMessageJump("m10", deps)).resolves.toBe("done");
        expect(state.scrolled).toEqual(["7:m7", "10:m10", "11:m10"]);
        expect(state.rung).toEqual(["11:m10"]);
        expect(scrollTo).toHaveBeenCalledTimes(3);
    });

    it("opens the start of the chat and scrolls to the greeting without mounting the whole history", async () => {
        const { state, deps } = screen(ids(50), { loadPages: 10, folded: 20 });
        await expect(runMessageJump({ greeting: true }, deps)).resolves.toBe("done");
        expect(state.prepared).toEqual([{ greeting: true }]);
        expect(state.rendered).toEqual([-1]);
        expect(state.folded).toBe(-1);
        expect(state.loadPages).toBe(11);
        expect(state.windowEnds).toEqual([5]);
        expect(state.scrolled).toEqual(["-1:undefined", "-1:undefined", "-1:undefined"]);
        expect(state.rung).toEqual(["-1:undefined"]);
    });

    it("distinguishes a failed target load from a missing message and stops stale jumps", async () => {
        const { deps, state } = screen(ids(5));
        deps.prepareTarget = async () => {
            throw new Error("offline");
        };
        await expect(runMessageJump("other", deps)).resolves.toBe("loadFailed");
        deps.prepareTarget = async () => false;
        await expect(runMessageJump("other", deps)).resolves.toBe("loadFailed");
        await expect(runMessageJump({ greeting: true }, deps)).resolves.toBe("loadFailed");
        deps.prepareTarget = async () => true;
        await expect(runMessageJump("other", deps)).resolves.toBe("gone");
        deps.prepareTarget = async () => {
            state.current = false;
            return false;
        };
        await expect(runMessageJump("other", deps)).resolves.toBe("stopped");
        expect(state.scrolled).toEqual([]);
        expect(state.windowEnds).toEqual([]);
    });

    it("mounts only a bounded neighborhood around an old target and awaits only the target row", async () => {
        const { state, deps } = screen(ids(1000), { loadPages: 30 });
        await expect(runMessageJump("m5", deps)).resolves.toBe("done");
        expect(state.prepared).toEqual(["m5"]);
        expect(state.loadPages).toBe(30);
        expect(state.windowEnds).toEqual([20]);
        expect(state.rendered).toEqual([5]);
        expect(state.rung).toEqual(["5:m5"]);
    });

    it("bounds windowEnd to length - 1 near the live tail and null on an empty greeting", async () => {
        const { deps, state } = screen(ids(100), { loadPages: 30 });
        await expect(runMessageJump("m98", deps)).resolves.toBe("done");
        expect(state.windowEnds).toEqual([99]);

        const empty = screen([], { loadPages: 30 });
        await expect(runMessageJump({ greeting: true }, empty.deps)).resolves.toBe("done");
        expect(empty.state.windowEnds).toEqual([null]);
    });
});
