// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SummaryWriterLease } from "../../../../shared/jobs.ts";
import type { RunningJob } from "../../jobs/generationJobs.ts";
import type { JobScope } from "../../jobs/jobScope.ts";
import type { GenerationRunnerDeps, RunSetup } from "../../jobs/runSetup.ts";
import type { EmbeddingEnv } from "../embeddings.ts";
import * as runner from "../runner.ts";
import {
    acquireJobWriter,
    chatMessageOverhead,
    createJobMemoryHost,
    jobChatTokenCounter,
    jobMemoryBlockingReason,
    jobMemoryTaskBase,
    openJobMemoryRun,
} from "./jobHost.ts";

function fakeJob(overrides: Partial<RunningJob> = {}): RunningJob {
    return {
        id: "job-1",
        epoch: "epoch-1",
        context: {
            characterId: "char-1",
            chatId: "chat-1",
            chatRevision: "rev-1",
            presetId: "preset-1",
            modelPresetId: "mp-1",
            personaId: "persona-1",
        },
        ...overrides,
    } as unknown as RunningJob;
}

function fakeSetup(
    overrides: {
        signal?: AbortSignal;
        check?: () => void;
        notice?: ReturnType<typeof vi.fn>;
        request?: ReturnType<typeof vi.fn>;
        detached?: boolean;
        memoryProfileId?: string;
    } = {},
): {
    setup: RunSetup;
    check: ReturnType<typeof vi.fn>;
    notice: ReturnType<typeof vi.fn>;
    request: ReturnType<typeof vi.fn>;
} {
    const check = vi.fn(overrides.check ?? (() => {}));
    const notice = overrides.notice ?? vi.fn();
    const request = overrides.request ?? vi.fn(async () => ({ type: "success" as const, result: "ok" }));
    const signal = overrides.signal ?? new AbortController().signal;
    const setup = {
        scope: {
            db: { aiModel: "claude-3-5-sonnet" },
            detached: overrides.detached,
            memoryProfileId: overrides.memoryProfileId,
            effectivePersona: { name: "User" },
        } as unknown as JobScope,
        nativeCtx: { signal },
        check,
        bindings: {
            services: {
                tokenize: vi.fn(async (text: string) => text.length),
                request,
                notice,
            },
            evaluator: {
                risuChatParser: vi.fn((text: string) => text),
            },
        },
    } as unknown as RunSetup;
    return { setup, check, notice, request };
}

describe("jobHost", () => {
    it("computes GPT vs non-GPT chat message overhead and wires jobChatTokenCounter defaults and signal", async () => {
        const makeScope = (aiModel: string, requestOverrides: Record<string, unknown> = {}) =>
            ({
                db: {
                    aiModel,
                    gptVisionQuality: "low",
                    customModels: [],
                    customFlags: [],
                    enableCustomFlags: false,
                },
                request: {
                    db: {
                        aiModel,
                        customModels: [],
                        customFlags: [],
                        enableCustomFlags: false,
                        pluginModels: [],
                        ...requestOverrides,
                    },
                },
            }) as unknown as JobScope;

        const gptScope = makeScope("gpt-4o");
        const claudeScope = makeScope("claude-3-5-sonnet");
        expect(chatMessageOverhead(gptScope)).toBe(5);
        expect(chatMessageOverhead(claudeScope)).toBe(3);

        const count = vi.fn(async (text: string, _scope: unknown, _signal?: AbortSignal) => text.length);
        const controller = new AbortController();
        const deps = { tokens: { count } } as unknown as Pick<GenerationRunnerDeps, "tokens">;

        // GPT uses overhead 5 and omits name tokens ("noName"); non-GPT uses overhead 3 and counts name + 1.
        const gptCounter = jobChatTokenCounter(deps, gptScope, undefined, controller.signal);
        expect(await gptCounter.tokenizeChat({ role: "assistant", name: "Alice", content: "hi" })).toBe(2 + 5);
        expect(count).toHaveBeenCalledWith("hi", expect.anything(), controller.signal);

        count.mockClear();
        const claudeCounter = jobChatTokenCounter(deps, claudeScope, undefined, controller.signal);
        expect(await claudeCounter.tokenizeChat({ role: "assistant", name: "Alice", content: "hi" })).toBe(
            2 + 3 + 5 + 1,
        );
        expect(count).toHaveBeenNthCalledWith(1, "hi", expect.anything(), controller.signal);
        expect(count).toHaveBeenNthCalledWith(2, "Alice", expect.anything(), controller.signal);

        const customCounter = jobChatTokenCounter(deps, claudeScope, 10);
        expect(await customCounter.tokenizeChat({ role: "user", content: "abc" })).toBe(3 + 10);
    });

    it("returns a no-op writer lease without checking the fence when no memory task service exists", async () => {
        const { setup, check } = fakeSetup({
            check: () => {
                throw new Error("should not be called");
            },
        });
        const lease = await acquireJobWriter(fakeJob(), {} as GenerationRunnerDeps, setup);
        expect(() => lease.release()).not.toThrow();
        expect(check).not.toHaveBeenCalled();
    });

    it("releases a late-granted writer lease when aborted while waiting", async () => {
        const controller = new AbortController();
        const { setup } = fakeSetup({ signal: controller.signal });
        let grant!: (lease: SummaryWriterLease) => void;
        const pending = new Promise<SummaryWriterLease>((resolve) => {
            grant = resolve;
        });
        const acquireSummaryWriter = vi.fn(() => pending);
        const deps = { memoryTasks: { acquireSummaryWriter } } as unknown as GenerationRunnerDeps;

        const acquiring = acquireJobWriter(fakeJob(), deps, setup);
        const abortError = new Error("aborted while waiting");
        controller.abort(abortError);
        await expect(acquiring).rejects.toBe(abortError);

        const release = vi.fn();
        grant({ release });
        await Promise.resolve();
        await Promise.resolve();
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("releases an acquired writer lease if post-await setup.check throws", async () => {
        let checks = 0;
        const postError = new Error("fenced after await");
        const { setup } = fakeSetup({
            check: () => {
                checks += 1;
                if (checks === 2) throw postError;
            },
        });
        const release = vi.fn();
        const deps = {
            memoryTasks: {
                acquireSummaryWriter: vi.fn(async () => ({ release })),
            },
        } as unknown as GenerationRunnerDeps;

        await expect(acquireJobWriter(fakeJob(), deps, setup)).rejects.toBe(postError);
        expect(checks).toBe(2);
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("emits memoryProgress notices and stop registrations cleanly across openJobMemoryRun lifecycle", () => {
        const registerMemoryControl = vi.fn((_runId: string) => ({
            stopRequested: () => false,
            release: () => {},
        }));
        const job = fakeJob({ registerMemoryControl });
        const { setup, notice } = fakeSetup();

        // Closing before any update emits nothing.
        const unopened = openJobMemoryRun(job, setup, "selection", null);
        unopened.close();
        expect(notice).not.toHaveBeenCalled();

        // Update opens, close emits open:false once, and later updates/closes are ignored.
        const run = openJobMemoryRun(job, setup, "initial", "gap");
        const stop = run.registerStop();
        expect(stop).not.toBeNull();
        expect(registerMemoryControl).toHaveBeenCalledTimes(1);
        const runId = registerMemoryControl.mock.calls[0]![0];

        run.update({ done: 1, total: 3 });
        run.close();
        run.close();
        run.update({ done: 2, total: 3 });

        expect(notice).toHaveBeenCalledTimes(2);
        expect(notice).toHaveBeenNthCalledWith(1, {
            kind: "memoryProgress",
            payload: {
                chatRef: { chaId: "char-1", chatId: "chat-1" },
                runId,
                open: true,
                phase: "initial",
                reason: "gap",
                done: 1,
                total: 3,
            },
        });
        expect(notice).toHaveBeenNthCalledWith(2, {
            kind: "memoryProgress",
            payload: {
                chatRef: { chaId: "char-1", chatId: "chat-1" },
                runId,
                open: false,
            },
        });

        // Without registerMemoryControl on the job, registerStop returns null.
        const noStopRun = openJobMemoryRun(fakeJob(), setup, "blocking", "pluginModel");
        expect(noStopRun.registerStop()).toBeNull();
    });

    it("forwards request metadata, fences, and progress hooks in createJobMemoryHost", async () => {
        const onProgress = vi.fn();
        const { setup, check, notice, request } = fakeSetup({ detached: false, memoryProfileId: "mem-slot" });
        const embeddingEnv = {
            redact: (text: string) => text.replace("SECRET", "[REDACTED]"),
        } as unknown as EmbeddingEnv;
        const host = createJobMemoryHost({
            deps: { scriptWorkers: { regex: vi.fn() } } as unknown as GenerationRunnerDeps,
            setup,
            chatRef: { chaId: "char-1", chatId: "chat-1" },
            embeddingEnv,
            onProgress,
        });

        // No meta arg when neither detached nor disableFallback.
        await host.request([{ role: "user", content: "hi" }]);
        expect(check).toHaveBeenCalledTimes(2);
        expect(request).toHaveBeenLastCalledWith(
            expect.objectContaining({ profileId: "mem-slot", useStreaming: false, noMultiGen: true }),
            "memory",
            setup.nativeCtx,
            "memory",
        );

        // Explicit profileId override + disableFallback adds meta 5th arg.
        await host.request([{ role: "user", content: "hi" }], { profileId: "stage-1", disableFallback: true });
        expect(request).toHaveBeenLastCalledWith(
            expect.objectContaining({ profileId: "stage-1" }),
            "memory",
            setup.nativeCtx,
            "memory",
            { disableFallback: true },
        );

        // Detached scope sets toolSet: null.
        const detached = fakeSetup({ detached: true });
        const detachedHost = createJobMemoryHost({
            deps: { scriptWorkers: { regex: vi.fn() } } as unknown as GenerationRunnerDeps,
            setup: detached.setup,
            chatRef: { chaId: "char-1", chatId: "chat-1" },
            embeddingEnv,
        });
        await detachedHost.request([{ role: "user", content: "hi" }], { disableFallback: true });
        expect(detached.request).toHaveBeenLastCalledWith(
            expect.not.objectContaining({ profileId: expect.anything() }),
            "memory",
            detached.setup.nativeCtx,
            "memory",
            { toolSet: null, disableFallback: true },
        );

        host.progress({ open: true, miniMsg: "m", msg: "msg", subMsg: "" });
        expect(onProgress).toHaveBeenCalledWith(true);
        expect(notice).toHaveBeenCalledWith({
            kind: "progress",
            payload: { open: true, miniMsg: "m", msg: "msg", subMsg: "" },
        });
        expect(host.random).toBe(Math.random);
        expect(host.separatorLimits).toBeUndefined();
        expect(host.redact("key=SECRET")).toBe("key=[REDACTED]");
    });

    it("preserves public re-exports from runner.ts", () => {
        expect(runner.jobMemoryTaskBase).toBe(jobMemoryTaskBase);
        expect(runner.jobMemoryBlockingReason).toBe(jobMemoryBlockingReason);
        expect(runner.createJobMemoryHost).toBe(createJobMemoryHost);
        expect(runner.jobChatTokenCounter).toBe(jobChatTokenCounter);
        expect(runner.acquireJobWriter).toBe(acquireJobWriter);
        expect(runner.openJobMemoryRun).toBe(openJobMemoryRun);
    });
});
