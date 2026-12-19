import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GenerationProgressEntry } from "../../../shared/events.ts";
import {
    generationAverageTokensPerSecond,
    generationElapsedMs,
    generationSamples,
    generationServerNow,
    generationTokensPerSecond,
    noteGenerationFrame,
    replaceGenerations,
    resetGenerationProgress,
    runningGenerations,
} from "./generationProgress.svelte";

const entry: GenerationProgressEntry = {
    jobId: "job",
    characterId: "character",
    chatId: "chat",
    clientId: "device",
    kind: "send",
    startedAt: 8000,
    at: 10000,
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000);
    resetGenerationProgress();
});

afterEach(() => {
    resetGenerationProgress();
    vi.useRealTimers();
});

it("replaces hello snapshots, upserts running jobs, removes ended jobs, and resets the set", () => {
    replaceGenerations([entry, { ...entry, jobId: "stale" }]);
    replaceGenerations([{ ...entry, stage: "memory" }]);
    expect(runningGenerations()).toEqual([{ ...entry, stage: "memory" }]);
    noteGenerationFrame({ ...entry, state: "running", stage: "generating" });
    const other = { ...entry, jobId: "other" };
    noteGenerationFrame({ ...other, state: "running" });
    expect(runningGenerations()).toEqual([{ ...entry, stage: "generating" }, other]);
    noteGenerationFrame({ state: "ended", jobId: entry.jobId, characterId: entry.characterId, chatId: entry.chatId });
    expect(runningGenerations()).toEqual([other]);
    replaceGenerations(undefined);
    expect(runningGenerations()).toEqual([]);
    replaceGenerations([entry]);
    resetGenerationProgress();
    expect(runningGenerations()).toEqual([]);
});

it("drops malformed running frames and hello entries field by field without admitting partial data, and ignores a legacy sequence field", () => {
    replaceGenerations([entry]);
    const invalidFields = [
        { jobId: null },
        { characterId: 1 },
        { chatId: [] },
        { clientId: false },
        { kind: "unknown" },
        { startedAt: NaN },
        { at: Infinity },
        { stage: "unknown" },
        { retry: -1 },
        { retry: 0.5 },
        { output: { tokens: -1, since: 8000, at: 10000 } },
        { output: { tokens: 1, since: "8000", at: 10000 } },
        { output: { tokens: 1, since: 8000, at: NaN } },
        { output: { tokens: 1, since: 8000, at: 10000, rate: -1 } },
        { output: { tokens: 1, since: 8000, at: 10000, rate: "5" } },
        { output: { tokens: 1, since: 8000, at: 10000, rate: Infinity } },
    ];
    for (const fields of invalidFields) {
        noteGenerationFrame({ ...entry, state: "running", ...fields });
        expect(runningGenerations(), JSON.stringify(fields)).toEqual([entry]);
    }
    noteGenerationFrame({ state: "ended", jobId: entry.jobId });
    expect(runningGenerations()).toEqual([entry]);
    replaceGenerations([
        ...invalidFields.map((fields) => ({ ...entry, jobId: "invalid", ...fields })),
        { ...entry, jobId: "valid" },
    ]);
    expect(runningGenerations()).toEqual([{ ...entry, jobId: "valid" }]);
    // An older server's `sequence`, well formed or not, neither drops its entry nor is kept.
    replaceGenerations([{ ...entry, sequence: { sent: "1", total: 2 } }]);
    expect(runningGenerations()).toEqual([entry]);
    noteGenerationFrame({ ...entry, state: "running", stage: "generating", sequence: { sent: 1, total: -2 } });
    expect(runningGenerations()).toEqual([{ ...entry, stage: "generating" }]);
    noteGenerationFrame({ ...entry, state: "running", stage: "memory", sequence: { sent: 1, total: 3 } });
    expect(runningGenerations()).toEqual([{ ...entry, stage: "memory" }]);
});

it("uses the latest server clock offset for elapsed time and clears it on reset", () => {
    noteGenerationFrame({ ...entry, state: "running" });
    vi.setSystemTime(4000);
    expect(generationServerNow()).toBe(13000);
    expect(generationElapsedMs(entry, generationServerNow())).toBe(5000);
    noteGenerationFrame({ ...entry, state: "running", at: 20000 });
    vi.setSystemTime(5000);
    expect(generationElapsedMs(entry, generationServerNow())).toBe(13000);
    resetGenerationProgress();
    expect(generationServerNow()).toBe(5000);
});

it("prefers server-measured recent rate, computes overall average, falls back to sample deltas, and clears on reset", () => {
    const speed = () => generationTokensPerSecond(generationSamples(entry.jobId));
    const avg = () => generationAverageTokensPerSecond(runningGenerations()[0]?.output);
    const output = (tokens: number, at: number, since = 9000, rate?: number) =>
        noteGenerationFrame({
            ...entry,
            state: "running",
            at: 30000,
            output: { tokens, at, since, ...(rate !== undefined ? { rate } : {}) },
        });
    noteGenerationFrame({ ...entry, state: "running" });
    expect(speed()).toBeNull();
    expect(avg()).toBeNull();

    // First sample at `at === since` has neither recent nor average speed yet.
    output(5, 9000, 9000);
    expect(speed()).toBeNull();
    expect(avg()).toBeNull();

    // Server-measured rate is used directly even on a single sample (e.g. mid-stream hello) and when stalled at 0.
    output(60, 15000, 9000, 12);
    expect(speed()).toBe(12);
    expect(avg()).toBe(10);
    output(60, 20000, 9000, 0);
    expect(speed()).toBe(0);
    expect(avg()).toBeCloseTo(60 / 11);

    // Clearing output removes cached samples too.
    noteGenerationFrame({ ...entry, state: "running", at: 30001 });
    expect(generationSamples(entry.jobId)).toEqual([]);
    expect(speed()).toBeNull();
    expect(avg()).toBeNull();

    // Legacy frames without `rate` fall back to the 5-second sample delta window.
    output(10, 10000);
    expect(speed()).toBe(10);
    output(30, 16000);
    output(50, 18000);
    output(90, 21000);
    expect(generationSamples(entry.jobId).map((sample) => sample.at)).toEqual([16000, 18000, 21000]);
    expect(speed()).toBe(12);
    output(120, 22000, 20000);
    expect(speed()).toBe(60);
    output(6, 23000, 20000);
    expect(speed()).toBe(2);
    resetGenerationProgress();
    expect(speed()).toBeNull();
});
