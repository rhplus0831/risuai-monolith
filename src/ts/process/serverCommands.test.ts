import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import { installJobChatInstanceSource } from "./tests/jobChatInstanceSource";
import type { SendReport } from "../../../shared/remoteCommands.ts";
import type { GenerationTerminalEvent } from "../../../shared/jobs.ts";
import {
    setupServerCommandsTests,
    BOUND,
    BusyError,
    EPOCH,
    type Transport,
    commands,
    deferred,
    done,
    drainContinuations,
    endWith,
    failed,
    follows,
    kept,
    ref,
    sleeps,
    status,
    whenAttached,
} from "./tests/serverCommandsHarness";

// The tab's side of a server Lua button (`serverCommands.ts`) over a stubbed transport: one
// lifecycle per job shared by every caller (a button, a busy job of this tab, the boot resume), the
// bounded reattach after a socket closed without the terminal (growing waits, a failed status read
// retried), a job the server no longer knows (gone: no lost alert, the chat read again, then the
// `endedAway` toast) told from a server that stays unreachable (lost), the end reported once, the
// boot discovery joining an active follow and never releasing it, the end read from the job's
// status at boot, and `runServerButton`'s preflight (ids before the flush, a discarding or rejected
// flush runs nothing, a saved revision, the owned-busy path). Also covers stopping jobs, manual
// triggers, and follow diagnostics and state.

const { stubs, BlockedError } = await vi.hoisted(async () => {
    const { createServerCommandStubs, BlockedError } = await import("./tests/serverCommandsHarness");
    return { stubs: createServerCommandStubs(vi), BlockedError };
});

vi.mock("src/lang", async () => (await import("./tests/serverCommandsHarness")).createServerCommandsLanguageMock());
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: stubs.alertError,
        alertJobError: stubs.alertJobError,
        alertToast: stubs.alertToast,
    }),
);
vi.mock("../network/jobChannel", () => ({
    replaySkippedListeners: stubs.replay,
}));
vi.mock("../network/generationJobs", async () =>
    (await import("./tests/serverCommandsHarness")).createServerCommandsGenerationJobsMock(stubs),
);
vi.mock("../storage/chatStore.svelte", async () =>
    (await import("../storage/tests/chatStoreMock")).createChatStoreMock({
        chatEntry: stubs.entry,
        /** By default no chat is open: replies land away from the open chat. */
        currentChatRef: stubs.current,
        findChat: stubs.chat,
        ensureChatLoaded: stubs.load,
        ensureChatWindowLoaded: stubs.load,
        heldChatRevision: stubs.held,
        isChatStale: stubs.stale,
        loadChat: stubs.loadChat,
        markChatStale: stubs.markStale,
        pinChat: stubs.pin,
    }),
);
vi.mock("../storage/resourceClient", async () =>
    (await import("../storage/tests/resourceClientMock")).createResourceClientMock({
        getResourceEpoch: () => EPOCH,
    }),
);
vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        flushResources: stubs.flush,
        refusedItems: stubs.refused,
        refreshStaleChat: stubs.refresh,
        GenerationBlockedError: BlockedError,
        generatingNoticeCount: stubs.notices,
        watchForRestore: stubs.restored,
    }),
);
vi.mock("../util", () => ({ sleep: (ms: number) => stubs.sleep(ms) }));
vi.mock("../diagnostics/collector", async () =>
    (await import("../diagnostics/tests/collectorMock")).createCollectorMock({
        recordClientEvent: (input: unknown) => stubs.record(input),
    }),
);

setupServerCommandsTests(stubs);

describe("followJobToEnd", () => {
    it("notifies the owner when another client stopped its job and keeps other aborts silent", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            for (const abortedBy of [undefined, "other"] as const) {
                stubs.alertToast.mockClear();
                const attached = new Promise<void>((resolve) => {
                    stubs.attached = resolve;
                });
                const end = commands.followJobToEnd(abortedBy ?? "self", ref);
                await attached;
                follows().at(-1)!.onEvent({ type: "handoff", epoch: EPOCH, owner: "other" });
                stubs.alertToast.mockClear();
                const terminal: GenerationTerminalEvent = {
                    type: "error",
                    epoch: EPOCH,
                    status: 499,
                    message: "aborted",
                    reason: "aborted",
                    ...(abortedBy ? { abortedBy } : {}),
                };
                endWith(follows().at(-1)!, terminal);
                expect(await end).toEqual(terminal);
                if (abortedBy) {
                    expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("stopped elsewhere");
                } else {
                    expect(stubs.alertToast).not.toHaveBeenCalled();
                }
                expect(stubs.alertError).not.toHaveBeenCalled();
                expect(stubs.alertJobError).not.toHaveBeenCalled();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it("shares one lifecycle per job: two callers get one socket and the same terminal, applied once, with no release or alert for `done`", async () => {
        const first = commands.followJobToEnd("j", ref);
        const second = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        expect(follows()).toHaveLength(1);
        endWith(follows()[0], done);
        expect(await first).toEqual(done);
        expect(await second).toEqual(done);
        expect(stubs.apply).toHaveBeenCalledTimes(1);
        expect(stubs.apply).toHaveBeenCalledWith("j", ref, done, expect.anything());
        expect(stubs.release).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
        // The lifecycle is over: a later call starts a new one.
        void commands.followJobToEnd("j", ref);
        await whenAttached(2);
        expect(follows()).toHaveLength(2);
    });

    it("attaches again after a socket closed without the terminal, retrying a failed status read, and reports an error terminal once", async () => {
        stubs.read.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(status);
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        follows()[0].end(null);
        await whenAttached(2);
        expect(follows()).toHaveLength(2);
        follows()[1].end(null);
        await whenAttached(3);
        expect(follows()).toHaveLength(3);
        endWith(follows()[2], failed);
        expect(await end).toEqual(failed);
        // A job's error goes through `alertJobError` with its id and terminal (the alert's debug actions).
        expect(stubs.alertJobError).toHaveBeenCalledTimes(1);
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", failed);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.release).not.toHaveBeenCalled();
    });

    it("releases a job the server no longer knows (or of another epoch) as gone: no lost alert, the chat marked stale and read again, then the `endedAway` toast with its `notice` event; the caller gets `lost`; an aborted end is not alerted", async () => {
        stubs.read.mockResolvedValueOnce(null);
        const gone = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        follows()[0].end(null);
        expect(await gone).toBe("lost");
        expect(stubs.release).toHaveBeenCalledWith("j");
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledWith(ref);
        expect(stubs.alertToast).toHaveBeenCalledTimes(1);
        expect(stubs.alertToast).toHaveBeenCalledWith("ended away");
        expect(stubs.record.mock.calls.map(([input]) => input)).toEqual([
            { kind: "jobLink", phase: "gone", jobId: "j" },
            { kind: "jobLink", phase: "recovered", jobId: "j" },
            { kind: "notice", notice: "serverJobEndedAway" },
        ]);
        // Read before the toast: the toast tells of a chat already reloaded.
        expect(stubs.refresh.mock.invocationCallOrder[0]).toBeLessThan(stubs.alertToast.mock.invocationCallOrder[0]);

        stubs.read.mockResolvedValueOnce({ ...status, epoch: "other" });
        const other = commands.followJobToEnd("j2", ref);
        await whenAttached(2);
        follows()[1].end(null);
        expect(await other).toBe("lost");
        expect(stubs.release).toHaveBeenCalledWith("j2");
        expect(stubs.alertToast).toHaveBeenCalledTimes(2);

        const aborted = commands.followJobToEnd("j3", ref);
        await whenAttached(3);
        endWith(follows()[2], { type: "error", epoch: EPOCH, message: "stopped", status: 499, reason: "aborted" });
        await aborted;
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        // A live end: nothing to read again.
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
    });

    it("detaches an unreachable job as lost but releases a gone job, keeping the lost diagnostic, alert and recovery read", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        // Every attach closes without an answer; only the status read distinguishes lost from gone.
        stubs.attached = () => follows().at(-1)!.end(null);
        stubs.read.mockRejectedValue(new Error("offline"));
        expect(await commands.followJobToEnd("unreachable", ref)).toBe("lost");
        expect(get(commands.followedJobs).has("unreachable")).toBe(false);

        const goneRef = { chaId: "c", chatId: "gone-chat" };
        stubs.read.mockResolvedValue(null);
        expect(await commands.followJobToEnd("gone", goneRef)).toBe("lost");

        expect(stubs.detach.mock.calls).toEqual([["unreachable"]]);
        expect(stubs.release.mock.calls).toEqual([["gone"]]);
        expect(stubs.record).toHaveBeenCalledWith({ kind: "jobLink", phase: "lost", jobId: "unreachable" });
        expect(stubs.record).toHaveBeenCalledWith({ kind: "jobLink", phase: "gone", jobId: "gone" });
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh.mock.calls).toEqual([[ref], [goneRef]]);
    });

    it("gives up after the bounded number of attaches, waiting 1, 2, 4, then 8 s between them, detaches the job as lost with its alert, and reads the chat again", async () => {
        stubs.read.mockResolvedValue(status);
        const end = commands.followJobToEnd("j", ref);
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(attach + 1);
            follows()[attach].end(null);
        }
        expect(await end).toBe("lost");
        expect(follows()).toHaveLength(5);
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000]);
        // Each status read is bounded.
        expect(stubs.read).toHaveBeenCalledTimes(5);
        expect(stubs.read).toHaveBeenCalledWith("j", { deadlineMs: 10_000 });
        expect(stubs.detach).toHaveBeenCalledWith("j");
        expect(stubs.release).not.toHaveBeenCalledWith("j");
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledWith(ref);
        expect(stubs.alertToast).not.toHaveBeenCalled();
    });

    it("leaves a job a restore or import ended (`maintenance`) to the restore watch: no alert when the data was replaced, its error once when nothing was, timed at the terminal's receipt", async () => {
        const maintenance: GenerationTerminalEvent = {
            type: "error",
            epoch: EPOCH,
            message: "The server is under maintenance",
            status: 503,
            reason: "maintenance",
        };
        let answer!: (replaced: boolean) => void;
        stubs.restored.mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
                answer = resolve;
            }),
        );
        const replaced = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        endWith(follows()[0], maintenance);
        expect(await replaced).toEqual(maintenance);
        expect(stubs.restored).toHaveBeenCalledTimes(1);
        // The watch is still reading: nothing is shown yet, and nothing once the data was replaced.
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        answer(true);
        await drainContinuations();
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();

        // Nothing replaced: the job's error, with the time the terminal arrived, not the time the
        // restore watch (up to minutes) gave up.
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            vi.setSystemTime(1_000_000);
            let giveUp!: (replaced: boolean) => void;
            stubs.restored.mockReturnValueOnce(
                new Promise<boolean>((resolve) => {
                    giveUp = resolve;
                }),
            );
            const unchanged = commands.followJobToEnd("j2", ref);
            await whenAttached(2);
            endWith(follows()[1], maintenance);
            await unchanged;
            vi.setSystemTime(1_120_000);
            const reported = deferred();
            stubs.alertJobError.mockImplementationOnce(() => reported.resolve());
            giveUp(false);
            await reported.promise;
            expect(stubs.restored).toHaveBeenCalledTimes(2);
            expect(stubs.alertJobError).toHaveBeenCalledTimes(1);
            expect(stubs.alertJobError).toHaveBeenCalledWith("j2", maintenance, 1_000_000);
            expect(stubs.alertError).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("resumeServerJobs (boot)", () => {
    it("discovers a saved job's chat from its status, retrying a failed read inside the shared lifecycle with growing waits, and detaches it as lost when the reads keep failing", async () => {
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockRejectedValue(new Error("offline"));
        await commands.resumeServerJobs();
        expect(stubs.read).toHaveBeenCalledTimes(5);
        expect(stubs.read).toHaveBeenCalledWith("j", { deadlineMs: 10_000 });
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000]);
        expect(follows()).toHaveLength(0);
        expect(stubs.detach).toHaveBeenCalledWith("j");
        expect(stubs.release).not.toHaveBeenCalledWith("j");
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
        // No chat is known: nothing to read again.
        expect(stubs.refresh).not.toHaveBeenCalled();
    });

    it("joins an active follow of the job instead of discovering it, and never releases it", async () => {
        const active = commands.followJobToEnd("j", ref);
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockRejectedValue(new Error("would have failed"));
        const boot = commands.resumeServerJobs();
        await whenAttached(1);
        expect(stubs.read).not.toHaveBeenCalled();
        expect(follows()).toHaveLength(1);
        endWith(follows()[0], done);
        expect(await active).toEqual(done);
        await boot;
        expect(stubs.release).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("lets a button caller join a discovery boot started, so one socket follows the job", async () => {
        let answer!: (value: unknown) => void;
        stubs.read.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        stubs.saved.mockReturnValue(["j"]);
        const boot = commands.resumeServerJobs();
        const button = commands.followJobToEnd("j", ref);
        await drainContinuations();
        expect(follows()).toHaveLength(0);
        answer(status);
        await whenAttached(1);
        expect(follows()).toHaveLength(1);
        endWith(follows()[0], done);
        expect(await button).toEqual(done);
        await boot;
        expect(stubs.read).toHaveBeenCalledTimes(1);
        expect(stubs.release).not.toHaveBeenCalled();
    });

    it("ends a job with the outcome its discovery read when the server is unreachable afterwards: a kept outcome without an attach, an ended one after the attaches run out or when its chat cannot be loaded", async () => {
        const shutdown: GenerationTerminalEvent = {
            type: "error",
            epoch: EPOCH,
            status: 503,
            reason: "shutdown",
            message: "The server stopped while this job ran",
        };
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValueOnce(kept(shutdown)).mockRejectedValue(new Error("offline"));
        await commands.resumeServerJobs();
        expect(follows()).toHaveLength(0);
        expect(stubs.read).toHaveBeenCalledTimes(1);
        expect(stubs.apply).toHaveBeenCalledWith("j", ref, shutdown);
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", shutdown);
        expect(stubs.alertError).not.toHaveBeenCalled();

        stubs.read.mockReset().mockResolvedValueOnce({ ...status, state: "ended", terminal: done });
        stubs.read.mockRejectedValue(new Error("offline"));
        stubs.attached = () => queueMicrotask(() => follows().at(-1)!.end(null));
        await commands.resumeServerJobs();
        expect(follows()).toHaveLength(5);
        expect(stubs.apply).toHaveBeenLastCalledWith("j", ref, done);
        expect(stubs.alertError).not.toHaveBeenCalled();

        stubs.read.mockReset().mockResolvedValueOnce({ ...status, state: "ended", terminal: failed });
        stubs.load.mockRejectedValue(new Error("offline"));
        await commands.resumeServerJobs();
        expect(follows()).toHaveLength(5);
        expect(stubs.apply).toHaveBeenLastCalledWith("j", ref, failed);
        expect(stubs.alertJobError).toHaveBeenLastCalledWith("j", failed);
        expect(stubs.alertError).not.toHaveBeenCalled();
    });
});

describe("stopChatJob", () => {
    it.each(["lookup", "stop"] as const)(
        "releases the chat after a %s timeout so another Stop looks it up again",
        async (phase) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            const actual = await vi.importActual<Transport>("../network/generationJobs");
            const mocked = await import("../network/generationJobs");
            vi.mocked(mocked.readChatGeneration).mockImplementation(actual.readChatGeneration);
            vi.mocked(mocked.stopChatGeneration).mockImplementation(actual.stopChatGeneration);
            const { alertConfirm } = await import("../alert");
            vi.mocked(alertConfirm).mockResolvedValue(true);
            const auth = await import("../storage/serverAuth");
            const post = vi.spyOn(auth, "authFetch");
            if (phase === "stop")
                post.mockResolvedValueOnce(
                    Response.json({ jobId: "confirmed-job", kind: "send", owned: false, state: "running" }),
                );
            post.mockImplementationOnce(() => new Promise<Response>(() => {}));
            const ended = vi.fn();
            const run = commands.stopChatJob(ref).then(ended);
            try {
                await vi.advanceTimersByTimeAsync(0);
                const calls = phase === "lookup" ? 1 : 2;
                expect(post).toHaveBeenCalledTimes(calls);
                await commands.stopChatJob(ref);
                expect(post).toHaveBeenCalledTimes(calls);
                await vi.advanceTimersByTimeAsync(10_000);
                expect(ended).toHaveBeenCalledTimes(1);
                await run;
                expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith(
                    phase === "lookup" ? "Current job lookup timed out" : "Stop request timed out",
                );
                post.mockResolvedValueOnce(Response.json(null));
                await commands.stopChatJob(ref);
                expect(post).toHaveBeenCalledTimes(calls + 1);
                expect(post.mock.calls.at(-1)![0]).toContain("/api/generations/current?");
                expect(mocked.readChatGeneration).toHaveBeenNthCalledWith(2, ref);
                if (phase === "stop")
                    expect(mocked.stopChatGeneration).toHaveBeenCalledExactlyOnceWith(ref, "confirmed-job");
            } finally {
                vi.useRealTimers();
            }
        },
    );
});

describe("runServerButton", () => {
    const char = { chaId: "c", type: "character" } as never;

    it("takes the target and the chat's binding before the flush, saves first, and runs a command job it then follows", async () => {
        const instances = await installJobChatInstanceSource();
        instances.wanted.mockReturnValue(false);
        stubs.entry.mockReturnValue({ ...BOUND, bindedPersona: "bound" });
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = commands.runServerButton(char, "go", ref);
        expect(instances.ensure).not.toHaveBeenCalled();
        expect(stubs.flush).toHaveBeenCalledOnce();
        // The binding was read: a change before the flush ends does not move the job.
        stubs.entry.mockReturnValue({ ...BOUND, promptPresetId: "other-preset", modelPresetId: "other-preset" });
        await whenAttached(1);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        const body = stubs.create.mock.calls[0][0] as {
            kind: string;
            command: unknown;
            context: Record<string, unknown>;
        };
        expect(body.kind).toBe("command");
        expect(body.command).toEqual({ type: "button", data: "go" });
        expect(body.context).toMatchObject({
            characterId: "c",
            chatId: "k",
            presetId: "preset",
            modelPresetId: "preset",
            personaId: "bound",
            chatRevision: "e:1:1",
        });
        expect(body.context).not.toHaveProperty("mode");
        // A chat job has one persona, the chat's: no selected persona is sent.
        expect(body.context).not.toHaveProperty("selectedPersonaId");
        expect(body.context.client).toMatchObject({ viewport: { width: expect.any(Number) } });
        expect(stubs.flush).toHaveBeenCalledTimes(1);
        expect(follows()[0]?.jobId).toBe("j");
        endWith(follows()[0], done);
        expect(await run).toBe("started");
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("reads a chat this tab knows is behind the server after the flush and before the create, saving and reading once more when the first read did not bring it current, and goes on after two attempts; a failed read runs nothing", async () => {
        const order = (fn: { mock: { invocationCallOrder: number[] } }, index = 0) =>
            fn.mock.invocationCallOrder[index];
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        // Behind after the first read (a change landed meanwhile): saved and read once more.
        stubs.refresh.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        let run = commands.runServerButton(char, "go", ref);
        await whenAttached(1);
        expect(stubs.refresh.mock.calls).toEqual([[ref], [ref]]);
        expect(stubs.flush).toHaveBeenCalledTimes(2);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        expect(order(stubs.flush, 0)).toBeLessThan(order(stubs.refresh, 0));
        expect(order(stubs.refresh, 0)).toBeLessThan(order(stubs.flush, 1));
        expect(order(stubs.flush, 1)).toBeLessThan(order(stubs.refresh, 1));
        expect(order(stubs.refresh, 1)).toBeLessThan(order(stubs.load));
        expect(order(stubs.load)).toBeLessThan(order(stubs.create));
        endWith(follows()[0], done);
        await run;
        // Current after the first read: one flush, one read.
        stubs.flush.mockClear();
        stubs.refresh.mockClear();
        stubs.create.mockClear();
        run = commands.runServerButton(char, "go", ref);
        await whenAttached(2);
        expect(stubs.flush).toHaveBeenCalledTimes(1);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        endWith(follows()[1], done);
        await run;
        // Still behind after two attempts: the job goes as it is (the server refuses an old revision).
        stubs.flush.mockClear();
        stubs.refresh.mockClear();
        stubs.create.mockClear();
        stubs.refresh.mockResolvedValue(false);
        run = commands.runServerButton(char, "go", ref);
        await whenAttached(3);
        expect(stubs.flush).toHaveBeenCalledTimes(2);
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        endWith(follows()[2], done);
        await run;
        expect(stubs.alertError).not.toHaveBeenCalled();
        // A failed read: alerted, nothing created.
        stubs.create.mockClear();
        stubs.refresh.mockReset().mockRejectedValueOnce(new Error("offline"));
        await commands.runServerButton(char, "go", ref);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
        expect(stubs.alertError).toHaveBeenLastCalledWith("load failed: offline");
    });

    it("runs nothing for a group, a discarding or rejected flush, a chat gone meanwhile, or an unsaved chat", async () => {
        await commands.runServerButton({ chaId: "g", type: "group" } as never, "go", ref);
        stubs.flush.mockResolvedValueOnce({ discarded: ["x"], refused: [] });
        await commands.runServerButton(char, "go", ref);
        stubs.flush.mockRejectedValueOnce(new Error("offline"));
        await commands.runServerButton(char, "go", ref);
        stubs.load.mockResolvedValueOnce(undefined);
        await commands.runServerButton(char, "go", ref);
        stubs.held.mockReturnValueOnce(null);
        await commands.runServerButton(char, "go", ref);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.alertError.mock.calls.map((call) => String(call[0]))).toEqual([
            "discarded: button",
            "save failed: offline",
            "not saved",
        ]);
    });

    it("follows this tab's own busy job instead of running the button again, and reports another owner's job as busy", async () => {
        stubs.create.mockRejectedValueOnce(new BusyError("mine"));
        stubs.read.mockResolvedValueOnce(status);
        const own = commands.runServerButton(char, "go", ref);
        await whenAttached(1);
        expect(follows()[0]?.jobId).toBe("mine");
        endWith(follows()[0], done);
        await own;
        expect(stubs.alertError).not.toHaveBeenCalled();

        stubs.create.mockRejectedValueOnce(new BusyError("theirs"));
        stubs.read.mockResolvedValueOnce(null);
        await commands.runServerButton(char, "go", ref);
        expect(follows()).toHaveLength(1);
        expect(stubs.alertError).toHaveBeenCalledWith("generating");
    });
});

describe("command jobs waiting for a save response", () => {
    it.each([
        { interruption: "Stop", reports: [] },
        { interruption: "the save deadline", reports: [{ kind: "error", text: "command save response timed out" }] },
    ])("refuses a command on $interruption while the save is still pending", async ({ interruption, reports }) => {
        const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        stubs.flush.mockReturnValueOnce(save.promise);
        const controller = new AbortController();
        const actualReports: SendReport[] = [];
        const settled = vi.fn();
        const char = { chaId: "c", type: "character" } as never;
        const command = commands
            .runServerJob(
                char,
                ref,
                { kind: "command", label: "button", command: { type: "button", data: "go" } },
                { signal: controller.signal, reports: actualReports },
            )
            .then(settled);
        try {
            await drainContinuations();
            expect(stubs.flush).toHaveBeenCalledExactlyOnceWith();
            expect(settled).not.toHaveBeenCalled();

            if (interruption === "Stop") {
                controller.abort();
                await drainContinuations();
            } else {
                await vi.advanceTimersByTimeAsync(29_999);
                expect(settled).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
            }
            expect(settled).toHaveBeenCalledExactlyOnceWith({
                outcome: "refused",
                terminal: null,
                requestUncertain: false,
            });
            expect(actualReports).toEqual(reports);
            expect(stubs.refresh).not.toHaveBeenCalled();
            expect(stubs.create).not.toHaveBeenCalled();
        } finally {
            save.resolve({ discarded: [], refused: [] });
            await command;
        }
        expect(stubs.create).not.toHaveBeenCalled();
    });
});

// A manual trigger through the same preflight and follow, with its typed outcome and `onStart` (the
// tab sets `CurrentTriggerIdStore` there: only once the job exists).
describe("runServerManualTrigger", () => {
    const char = { chaId: "c", type: "character" } as never;

    it("posts a manual command with the trigger id in the context, calls onStart once the job exists and before the follow, and reports `started`", async () => {
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const onStart = vi.fn(() => {
            expect(stubs.create).toHaveBeenCalledTimes(1);
            expect(follows()).toHaveLength(0);
        });
        const run = commands.runServerManualTrigger(char, "greet", ref, { triggerId: "btn-1", onStart });
        await whenAttached(1);
        const body = stubs.create.mock.calls[0][0] as {
            kind: string;
            command: unknown;
            context: Record<string, unknown>;
        };
        expect(body.kind).toBe("command");
        expect(body.command).toEqual({ type: "manual", name: "greet" });
        expect(body.context).toMatchObject({
            characterId: "c",
            chatId: "k",
            presetId: "preset",
            personaId: "selected",
            chatRevision: "e:1:1",
            triggerId: "btn-1",
        });
        expect(body.context).not.toHaveProperty("mode");
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(follows()[0]?.jobId).toBe("j");
        endWith(follows()[0], done);
        expect(await run).toBe("started");
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("omits an absent trigger id and reports `started` for an error terminal too (the follow alerts it)", async () => {
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = commands.runServerManualTrigger(char, "greet", ref);
        await whenAttached(1);
        const body = stubs.create.mock.calls[0][0] as { context: Record<string, unknown> };
        expect("triggerId" in body.context).toBe(false);
        endWith(follows()[0], failed);
        expect(await run).toBe("started");
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", failed);
    });

    it("reports `refused` without onStart for a group, a discarding or rejected flush, a chat gone meanwhile, an unsaved chat, or another owner's busy job", async () => {
        const onStart = vi.fn();
        const outcomes: string[] = [];
        outcomes.push(
            await commands.runServerManualTrigger({ chaId: "g", type: "group" } as never, "greet", ref, { onStart }),
        );
        stubs.flush.mockResolvedValueOnce({ discarded: ["x"], refused: [] });
        outcomes.push(await commands.runServerManualTrigger(char, "greet", ref, { onStart }));
        stubs.flush.mockRejectedValueOnce(new Error("offline"));
        outcomes.push(await commands.runServerManualTrigger(char, "greet", ref, { onStart }));
        stubs.load.mockResolvedValueOnce(undefined);
        outcomes.push(await commands.runServerManualTrigger(char, "greet", ref, { onStart }));
        stubs.held.mockReturnValueOnce(null);
        outcomes.push(await commands.runServerManualTrigger(char, "greet", ref, { onStart }));
        stubs.create.mockRejectedValueOnce(new BusyError("theirs"));
        stubs.read.mockResolvedValueOnce(null);
        outcomes.push(await commands.runServerManualTrigger(char, "greet", ref, { onStart }));
        expect(outcomes).toEqual(["refused", "refused", "refused", "refused", "refused", "refused"]);
        expect(onStart).not.toHaveBeenCalled();
        expect(follows()).toHaveLength(0);
        expect(stubs.alertError.mock.calls.map((call) => String(call[0]))).toEqual([
            "discarded: trigger",
            "save failed: offline",
            "not saved",
            "generating",
        ]);
    });

    it("reports `followed` without onStart when this tab's own job is busy", async () => {
        const onStart = vi.fn();
        stubs.create.mockRejectedValueOnce(new BusyError("mine"));
        stubs.read.mockResolvedValueOnce(status);
        const run = commands.runServerManualTrigger(char, "greet", ref, { triggerId: "btn-1", onStart });
        await whenAttached(1);
        expect(follows()[0]?.jobId).toBe("mine");
        endWith(follows()[0], done);
        expect(await run).toBe("followed");
        expect(onStart).not.toHaveBeenCalled();
    });
});

describe("the follow's diagnostics", () => {
    const links = () => stubs.record.mock.calls.map(([input]) => input);

    it("records `reattach` with its attempt before every attach after the first, `lost` once when the attaches run out with the `serverJobLost` notice it alerts, and `recovered` when the chat's read after it took", async () => {
        stubs.read.mockResolvedValue(status);
        const end = commands.followJobToEnd("j", ref);
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(attach + 1);
            follows()[attach].end(null);
        }
        expect(await end).toBe("lost");
        expect(links()).toEqual([
            { kind: "jobLink", phase: "reattach", jobId: "j", attempt: 1 },
            { kind: "jobLink", phase: "reattach", jobId: "j", attempt: 2 },
            { kind: "jobLink", phase: "reattach", jobId: "j", attempt: 3 },
            { kind: "jobLink", phase: "reattach", jobId: "j", attempt: 4 },
            { kind: "jobLink", phase: "lost", jobId: "j" },
            { kind: "notice", notice: "serverJobLost" },
            { kind: "jobLink", phase: "recovered", jobId: "j" },
        ]);
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
    });

    it("records `gone` once for a job the server does not know at boot, `lost` for a chat that cannot be loaded, and nothing for a job that ends", async () => {
        stubs.read.mockResolvedValue(null);
        expect(await commands.followJobToEnd("gone")).toBe("lost");
        expect(links()).toEqual([{ kind: "jobLink", phase: "gone", jobId: "gone" }]);
        stubs.record.mockClear();
        stubs.load.mockResolvedValue(undefined);
        // A chat that could not be loaded is not held: nothing is marked or read again.
        stubs.markStale.mockReturnValueOnce(false);
        expect(await commands.followJobToEnd("unloaded", ref)).toBe("lost");
        expect(links()).toEqual([
            { kind: "jobLink", phase: "lost", jobId: "unloaded" },
            { kind: "notice", notice: "serverJobLost" },
        ]);
        expect(stubs.refresh).not.toHaveBeenCalled();
        stubs.record.mockClear();
        stubs.load.mockResolvedValue({});
        const end = commands.followJobToEnd("fine", ref);
        await whenAttached(1);
        endWith(follows().at(-1)!, failed);
        expect(await end).toEqual(failed);
        expect(links()).toEqual([]);
    });

    it("records `resume` per saved job before its follow starts", async () => {
        stubs.saved.mockReturnValue(["a", "b"]);
        stubs.read.mockResolvedValue(status);
        const resumed = commands.resumeServerJobs();
        expect(links()).toEqual([
            { kind: "jobLink", phase: "resume", jobId: "a" },
            { kind: "jobLink", phase: "resume", jobId: "b" },
        ]);
        await whenAttached(2);
        expect(follows()).toHaveLength(2);
        for (const follow of follows()) {
            endWith(follow, done);
        }
        await resumed;
        expect(links()).toHaveLength(2);
    });
});

describe("followedJobs", () => {
    const jobsOf = (chat: { chaId: string; chatId: string }) =>
        commands.followedJobsOf(get(commands.followedJobs), chat);

    it("lists a followed job under its chat from the follow's start until its end, for done and for an error, and drops its stage with it", async () => {
        const { jobStages, setJobStage } = await import("./jobStages");
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        setJobStage("j", ref, "finishing");
        expect(jobsOf(ref)).toEqual(["j"]);
        expect(jobsOf({ chaId: "c", chatId: "other" })).toEqual([]);
        endWith(follows()[0], done);
        expect(await end).toEqual(done);
        expect(jobsOf(ref)).toEqual([]);
        expect(get(jobStages).has("j")).toBe(false);

        const failing = commands.followJobToEnd("j2", ref);
        await whenAttached(2);
        setJobStage("j2", ref, "generating");
        expect(jobsOf(ref)).toEqual(["j2"]);
        endWith(follows()[1], failed);
        await failing;
        expect(jobsOf(ref)).toEqual([]);
        expect(get(jobStages).has("j2")).toBe(false);
    });

    it("lists a job resumed at boot under the chat its status names, and drops it and its stage when the job is lost", async () => {
        const { jobStages, setJobStage } = await import("./jobStages");
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        const boot = commands.resumeServerJobs();
        await whenAttached(1);
        setJobStage("j", ref, "memory");
        expect(jobsOf({ chaId: status.characterId, chatId: status.chatId })).toEqual(["j"]);
        // The socket closes without a terminal and the server no longer knows the job: gone.
        stubs.read.mockResolvedValue(null);
        follows()[0].end(null);
        await boot;
        expect(jobsOf({ chaId: status.characterId, chatId: status.chatId })).toEqual([]);
        expect(get(jobStages).has("j")).toBe(false);
    });

    it("keeps a newer job of the same chat listed, with its stage, when the older follow ends after it started", async () => {
        const { jobStages, setJobStage, chatStageOf } = await import("./jobStages");
        const older = commands.followJobToEnd("old", ref);
        await whenAttached(1);
        setJobStage("old", ref, "finishing");
        const newer = commands.followJobToEnd("new", ref);
        await whenAttached(2);
        setJobStage("new", ref, "generating");
        expect(jobsOf(ref).sort()).toEqual(["new", "old"]);
        endWith(follows()[0], done);
        await older;
        expect(jobsOf(ref)).toEqual(["new"]);
        expect([...get(jobStages)]).toEqual([["new", { chatKey: "c\u0000k", stage: "generating" }]]);
        expect(chatStageOf(get(jobStages), ref)).toBe("generating");
        endWith(follows()[1], done);
        await newer;
        expect(jobsOf(ref)).toEqual([]);
        expect(get(jobStages).size).toBe(0);
    });

    it("drops a job whose chat cannot be loaded, and its stage, once the follow ends as lost, and never keeps a job the server does not know", async () => {
        const { jobStages, setJobStage } = await import("./jobStages");
        stubs.load.mockReset().mockRejectedValue(new Error("offline"));
        const end = commands.followJobToEnd("j", ref);
        setJobStage("j", ref, "preparing");
        expect(await end).toBe("lost");
        expect(jobsOf(ref)).toEqual([]);
        expect(get(jobStages).has("j")).toBe(false);

        stubs.saved.mockReturnValue(["gone"]);
        stubs.read.mockResolvedValue(null);
        const boot = commands.resumeServerJobs();
        setJobStage("gone", ref, "memory");
        await boot;
        expect(get(commands.followedJobs).size).toBe(0);
        expect(get(jobStages).has("gone")).toBe(false);
    });
});
