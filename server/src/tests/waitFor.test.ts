// @vitest-environment node
import { getEventListeners } from "node:events";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollUntil, waitFor } from "./waitFor.ts";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it.each([
    { tick: "ordinary delay", cap: undefined },
    { tick: "final event-loop turn", cap: 5 },
])("cancels the $tick on the clock that scheduled it", async ({ cap }) => {
    const controller = new AbortController();
    const condition = vi.fn(() => false);
    const waiting = pollUntil(condition, cap, 10, controller.signal);
    await vi.advanceTimersByTimeAsync(10);
    expect(condition).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);

    // A fixture can replace the clock while a poll is pending.
    vi.spyOn(globalThis, "clearTimeout").mockImplementation(() => {});
    vi.spyOn(globalThis, "clearImmediate").mockImplementation(() => {});
    controller.abort(new Error("cancelled"));
    await expect(waiting).rejects.toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
});

it("stops waiting for an outstanding read and ignores its late answer", async () => {
    const controller = new AbortController();
    let release!: (ready: boolean) => void;
    const read = new Promise<boolean>((resolve) => (release = resolve));
    const condition = vi.fn(() => read);
    let failure: unknown;
    const waiting = pollUntil(condition, undefined, 10, controller.signal).catch((error) => (failure = error));
    controller.abort(new Error("cancelled"));
    await vi.advanceTimersByTimeAsync(0);
    expect(failure).toBe(controller.signal.reason);
    release(false);
    await waiting;
    await vi.advanceTimersByTimeAsync(0);
    expect(condition).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});

it("keeps an uncapped wait on its interval across a wall-clock jump", async () => {
    const condition = vi.fn(() => true).mockReturnValueOnce(false);
    const waiting = pollUntil(condition, undefined, 25);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(24);
    expect(condition).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(condition).toHaveBeenCalledTimes(2);
});

it("makes a final probe after the cap, even when the first late check was false", async () => {
    for (const ready of [true, false]) {
        let available = false;
        const result = pollUntil(() => available, 5, 10).catch((error) => error);
        await vi.advanceTimersByTimeAsync(10);
        available = ready;
        await vi.runAllTimersAsync();
        if (ready) expect(await result).toBeUndefined();
        else expect(await result).toEqual(new Error("waitFor: condition not met in time"));
    }
});

it("does not start a cancelled read and releases the listener on success or predicate failure", async () => {
    const controller = new AbortController();
    const failure = new Error("read failed");
    const condition = vi.fn(async () => true).mockRejectedValueOnce(failure);
    const poll = () => pollUntil(condition, undefined, 10, controller.signal);
    await expect(poll()).rejects.toBe(failure);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    await poll();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort();
    await expect(poll()).rejects.toBe(controller.signal.reason);
    expect(condition).toHaveBeenCalledTimes(2);
});

describe("the Node test scope", () => {
    let release!: (ready: boolean) => void;
    let result: Promise<unknown> | undefined;

    it("retires an outstanding wait when its test ends", () => {
        const answer = new Promise<boolean>((resolve) => (release = resolve));
        const read = vi.fn(() => answer);
        result = waitFor(read).catch((error) => error);
        expect(read).toHaveBeenCalledOnce();
    });

    // Vitest runs onTestFinished inside aroundEach. Check the outcome once that scope has exited.
    afterAll(async () => {
        if (!result) return;
        release(true);
        expect(await result).toMatchObject({ name: "AbortError" });
    });
});
