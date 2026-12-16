import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TranslationProgressEntry } from "../../../shared/events.ts";
import {
    noteTranslationFrame,
    onTranslationRunEnd,
    replaceTranslationRuns,
    resetTranslationRuns,
    runningTranslationRuns,
    translationRunFor,
    type TranslationRunEnd,
} from "./translationRuns.svelte";

// The feed's translation runs in the tab: hello replaces them, frames upsert or remove one run by its
// id, a run's start is converted to this tab's clock once, and a run's end goes to the listeners.

const ref = { chaId: "c", chatId: "k" };
const entry: TranslationProgressEntry = {
    runId: "run",
    characterId: "c",
    chatId: "k",
    messageId: "m",
    startedAt: 8_000,
    at: 10_000,
};
const ended = (runId: string, outcome = "applied", messageId = "m") => ({
    state: "ended",
    runId,
    characterId: "c",
    chatId: "k",
    messageId,
    outcome,
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100_000);
    resetTranslationRuns();
});

afterEach(() => {
    resetTranslationRuns();
    vi.useRealTimers();
});

it("replaces the runs with each hello and keeps the first conversion of a run's start to this tab's clock", () => {
    replaceTranslationRuns([entry, { ...entry, runId: "other", messageId: "n" }]);
    // Two seconds had passed on the server: the run started two seconds before this tab received it.
    expect(translationRunFor(ref, "m")).toEqual({
        runId: "run",
        characterId: "c",
        chatId: "k",
        messageId: "m",
        startedAt: 98_000,
        serverStartedAt: 8_000,
    });
    expect(translationRunFor(ref, "n")?.runId).toBe("other");

    // A later hello lists the run with a later sample delivered after a different delay: its start stays.
    vi.setSystemTime(103_500);
    replaceTranslationRuns([{ ...entry, at: 13_000, part: { index: 2, total: 6 }, retry: 1 }]);
    expect(translationRunFor(ref, "m")).toMatchObject({ startedAt: 98_000, part: { index: 2, total: 6 }, retry: 1 });
    expect(translationRunFor(ref, "n")).toBeNull();
    // A running frame keeps it too, and a frame without a retry drops the old count.
    noteTranslationFrame({ state: "running", ...entry, at: 20_000, part: { index: 3, total: 6 } });
    expect(translationRunFor(ref, "m")).toEqual({
        runId: "run",
        characterId: "c",
        chatId: "k",
        messageId: "m",
        startedAt: 98_000,
        serverStartedAt: 8_000,
        part: { index: 3, total: 6 },
    });
    replaceTranslationRuns(undefined);
    expect(translationRunFor(ref, "m")).toBeNull();

    // A run listed again after it was gone is converted again.
    replaceTranslationRuns([{ ...entry, at: 9_000 }]);
    expect(translationRunFor(ref, "m")?.startedAt).toBe(102_500);
    resetTranslationRuns();
    expect(translationRunFor(ref, "m")).toBeNull();
});

it("shows a message's newest run: an older run's late end leaves the newer one, in either order", () => {
    noteTranslationFrame({ state: "running", ...entry, runId: "old", startedAt: 1_000, at: 1_000 });
    noteTranslationFrame({ state: "running", ...entry, runId: "new", startedAt: 2_000, at: 2_000 });
    expect(translationRunFor(ref, "m")?.runId).toBe("new");
    expect(runningTranslationRuns().map((run) => run.runId)).toEqual(["new"]);
    noteTranslationFrame(ended("old", "ignored"));
    expect(translationRunFor(ref, "m")?.runId).toBe("new");

    // The replacement's start can also come before the end of the run it replaced.
    noteTranslationFrame({ state: "running", ...entry, runId: "newer", startedAt: 3_000, at: 3_000 });
    noteTranslationFrame(ended("new", "ignored"));
    expect(translationRunFor(ref, "m")?.runId).toBe("newer");
    noteTranslationFrame(ended("newer"));
    expect(translationRunFor(ref, "m")).toBeNull();
    // Another chat or message is another key.
    noteTranslationFrame({ state: "running", ...entry, chatId: "other" });
    expect(translationRunFor(ref, "m")).toBeNull();
    expect(translationRunFor({ chaId: "c", chatId: "other" }, "m")?.runId).toBe("run");
});

it("drops malformed entries field by field, and an end without its fields or a known outcome", () => {
    const invalid = [
        { runId: 1 },
        { characterId: null },
        { chatId: [] },
        { messageId: undefined },
        { startedAt: NaN },
        { at: "now" },
        { part: { index: 0, total: 2 } },
        { part: { index: 3, total: 2 } },
        { part: { index: 1.5, total: 2 } },
        { part: { index: 1 } },
        { part: [1, 2] },
        { retry: -1 },
        { retry: 0.5 },
        { retry: "1" },
    ];
    for (const fields of invalid) {
        replaceTranslationRuns([{ ...entry, ...fields }]);
        expect(translationRunFor(ref, "m"), JSON.stringify(fields)).toBeNull();
        noteTranslationFrame({ state: "running", ...entry, ...fields });
        expect(translationRunFor(ref, "m"), JSON.stringify(fields)).toBeNull();
    }
    // One malformed entry of a hello does not drop the others.
    replaceTranslationRuns([{ ...entry, runId: 5 }, { ...entry, messageId: "n" }, null, "x"]);
    expect(translationRunFor(ref, "n")?.runId).toBe("run");

    const ends: TranslationRunEnd[] = [];
    const stop = onTranslationRunEnd((end) => ends.push(end));
    noteTranslationFrame({ state: "running", ...entry, messageId: "m", runId: "kept" });
    for (const frame of [
        { ...ended("kept"), outcome: "done" },
        { ...ended("kept"), messageId: 1 },
        { ...ended("kept"), state: "stopped" },
        null,
    ]) {
        noteTranslationFrame(frame);
    }
    expect(ends).toEqual([]);
    expect(translationRunFor(ref, "m")?.runId).toBe("kept");
    stop();
});

it("tells every listener each end, whether the run was listed, and keeps going past a listener that throws", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const first: TranslationRunEnd[] = [];
    const second: TranslationRunEnd[] = [];
    const stopThrowing = onTranslationRunEnd(() => {
        throw new Error("listener");
    });
    const stopFirst = onTranslationRunEnd((end) => first.push(end));
    const stopSecond = onTranslationRunEnd((end) => second.push(end));
    replaceTranslationRuns([entry]);
    noteTranslationFrame(ended("run", "failed"));
    noteTranslationFrame(ended("unknown", "cancelled", "n"));
    const expected = [
        { runId: "run", characterId: "c", chatId: "k", messageId: "m", outcome: "failed", seen: true },
        { runId: "unknown", characterId: "c", chatId: "k", messageId: "n", outcome: "cancelled", seen: false },
    ];
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    expect(logged).toHaveBeenCalledTimes(2);
    stopFirst();
    noteTranslationFrame(ended("again"));
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(3);
    stopSecond();
    stopThrowing();
    logged.mockRestore();
});
