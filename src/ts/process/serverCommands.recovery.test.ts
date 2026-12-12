import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { GenerationEvent, GenerationTerminalEvent } from "../../../shared/jobs.ts";
import { ResourceRequestError } from "../storage/resourceClient";
import {
    setupServerCommandsTests,
    EPOCH,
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

// Server job recovery covers the end read from the job's status (the server's kept outcome of a
// collected job, or the last ended status when the attaches run out), a job the server no longer
// knows (gone: no lost alert, the chat read again, then the `endedAway` toast) told from a server
// that stays unreachable (lost), the chat read again after a lost or gone follow with its one
// retry at the next visible or online (a lost follow leaving `followedJobs` before that read; one
// chat's recovery reads one at a time, each marking the chat stale first), the chat read again for
// a completion push (`refreshChatAfterPush`) and for a lost chat viewed (`readChatAgain`).
// Also covers handoffs and the bounded reattach after a socket closed without the terminal (an
// opened socket the transport replaced on the page's return attached again at once and not
// counted, a socket that delivered a frame starting the budget again, a close while the page is
// hidden or offline not counted).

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
        ensureChatLoaded: (...args) => (stubs.load as (...args: unknown[]) => Promise<any>)(...args),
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

/** A recovery read signals its start and stays out until the test supplies its answer. */
function holdRefresh() {
    const started = deferred();
    const answer = deferred<boolean>();
    stubs.refresh.mockImplementationOnce(() => {
        started.resolve();
        return answer.promise;
    });
    return { started: started.promise, resolve: answer.resolve };
}

/** The pin's release signals completion of a void readChatAgain/refreshChatAfterPush call. */
async function whenReleased(release: ReturnType<typeof vi.fn>) {
    if (release.mock.calls.length) return;
    await new Promise<void>((resolve) => release.mockImplementationOnce(resolve));
}

// After a socket closed without the terminal, the follow reads the job's status: the server's kept
// outcome of a collected job is the end (applied as the socket's terminal would be), a job the server
// no longer knows is gone, a failed read attaches again. After a lost or gone follow, and after an end
// read from the status that this tab's copy may lack, the chat is marked stale and read again within
// the step deadline, with one retry at the next visible or online.
describe("the end read from the job's status, and the chat read after the follow", () => {
    const links = () => stubs.record.mock.calls.map(([input]) => input);
    /** Closes the newest follow without a terminal, so the status is read. */
    const closeLatest = async () => {
        await whenAttached();
        follows().at(-1)!.end(null);
    };
    const unseen = async () => get((await import("src/ts/process/chatStatus.svelte")).unseenChatKeys);

    it("runs the listeners a `done` lists as skipped once this tab holds its revision (after a read when it does not, a socket terminal included), under a plugin-work hold from before the terminal's application until after; names the other skipped hooks once in a toast; runs none after a read that did not take", async () => {
        const held = `${EPOCH}:1:1`;
        const newer = `${EPOCH}:1:2`;
        stubs.held.mockReturnValue(held);
        // The read brings this tab's copy to the terminal's revision.
        stubs.refresh.mockImplementation(async () => {
            stubs.held.mockReturnValue(newer);
            return true;
        });
        const listeners = { name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } } as const;
        const done = {
            type: "done",
            epoch: EPOCH,
            revision: newer,
            messageId: "reply",
            skipped: [listeners, { name: "editoutput" }, { name: "replacerafterRequest" }, { name: "editoutput" }],
        } satisfies GenerationTerminalEvent;
        stubs.read.mockResolvedValueOnce(kept(done));
        const end = commands.followJobToEnd("j", ref);
        await closeLatest();
        expect(await end).toEqual(done);
        // The listeners need the reply: they run after the chat read brought it.
        expect(stubs.replay).toHaveBeenCalledExactlyOnceWith(ref, done, "j");
        expect(stubs.refresh.mock.invocationCallOrder[0]).toBeLessThan(stubs.replay.mock.invocationCallOrder[0]);
        // Plugin work is held from before the terminal's application (no reload empties the
        // registry meanwhile) until the listeners ran.
        expect(stubs.hold).toHaveBeenCalledTimes(1);
        expect(stubs.hold.mock.invocationCallOrder[0]).toBeLessThan(stubs.apply.mock.invocationCallOrder[0]);
        expect(stubs.unhold).toHaveBeenCalledTimes(1);
        expect(stubs.unhold.mock.invocationCallOrder[0]).toBeGreaterThan(stubs.replay.mock.invocationCallOrder[0]);
        expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("hooks skipped: editoutput, replacerafterRequest");
        expect(stubs.alertError).not.toHaveBeenCalled();

        // A socket terminal (applied as it came) whose final hydration did not take: this tab is
        // behind the terminal's revision, so the chat is read first; listeners only, nothing to name.
        for (const mock of [stubs.replay, stubs.alertToast, stubs.refresh, stubs.markStale, stubs.hold, stubs.unhold]) {
            mock.mockClear();
        }
        stubs.held.mockReturnValue(held);
        const live = commands.followJobToEnd("j2", ref);
        await whenAttached(2);
        endWith(follows().at(-1)!, { ...done, skipped: [listeners] });
        await live;
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        expect(stubs.replay).toHaveBeenCalledExactlyOnceWith(ref, { ...done, skipped: [listeners] }, "j2");
        expect(stubs.hold.mock.invocationCallOrder[0]).toBeLessThan(stubs.apply.mock.invocationCallOrder.at(-1)!);
        expect(stubs.unhold).toHaveBeenCalledTimes(1);
        expect(stubs.alertToast).not.toHaveBeenCalled();

        // The read did not take within the deadline: the listeners do not run (the chat is read
        // again later, without the job), and the hold is still released.
        for (const mock of [stubs.replay, stubs.hold, stubs.unhold]) {
            mock.mockClear();
        }
        stubs.held.mockReturnValue(held);
        stubs.refresh.mockReset().mockResolvedValue(false);
        stubs.read.mockResolvedValueOnce(kept(done));
        const stale = commands.followJobToEnd("j3", ref);
        await closeLatest();
        await stale;
        expect(stubs.replay).not.toHaveBeenCalled();
        expect(stubs.unhold).toHaveBeenCalledTimes(1);

        // A done without the field, the common case: nothing runs, nothing is held, nothing is shown.
        for (const mock of [stubs.alertToast, stubs.hold]) {
            mock.mockClear();
        }
        stubs.refresh.mockReset().mockResolvedValue(true);
        stubs.read.mockResolvedValueOnce(kept({ type: "done", epoch: EPOCH, revision: newer, messageId: "reply" }));
        const plain = commands.followJobToEnd("j4", ref);
        await closeLatest();
        await plain;
        expect(stubs.replay).not.toHaveBeenCalled();
        expect(stubs.hold).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
    });

    it("applies a kept `done` as the job's end: the unseen reply marked, the chat read again only when the terminal's revision is newer than the held one, no notice", async () => {
        // Real revision tokens, so the comparison is the shared one (not "incomparable, so newer").
        const held = `${EPOCH}:1:1`;
        const newer = `${EPOCH}:1:2`;
        stubs.held.mockReturnValue(held);
        const done = { type: "done", epoch: EPOCH, revision: newer } satisfies GenerationTerminalEvent;
        stubs.read.mockResolvedValueOnce(kept(done));
        const end = commands.followJobToEnd("j", ref);
        await closeLatest();
        expect(await end).toEqual(done);
        expect(follows()).toHaveLength(1);
        // Released as the socket's terminal would release it, not as a lost job.
        expect(stubs.apply).toHaveBeenCalledWith("j", ref, done);
        expect(stubs.release).not.toHaveBeenCalled();
        expect(await unseen()).toEqual(new Set());
        expect(links()).toEqual([{ kind: "jobLink", phase: "kept", jobId: "j" }]);
        // Newer than the held revision: read again, silently.
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledWith(ref);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();

        // A reply the tab did not see: the sidebar's unseen mark needs the message id.
        stubs.read.mockResolvedValueOnce(kept({ ...done, messageId: "reply" }));
        stubs.refresh.mockClear();
        const marked = commands.followJobToEnd("j2", ref);
        await closeLatest();
        await marked;
        expect(await unseen()).toEqual(new Set(["c\u0000k"]));
        expect(stubs.refresh).toHaveBeenCalledTimes(1);

        // The held revision already: nothing to read.
        stubs.refresh.mockClear();
        stubs.markStale.mockClear();
        stubs.read.mockResolvedValueOnce(kept({ ...done, revision: held }));
        const same = commands.followJobToEnd("j3", ref);
        await closeLatest();
        expect(await same).toEqual({ ...done, revision: held });
        stubs.read.mockResolvedValueOnce(kept({ ...done, revision: null }));
        const none = commands.followJobToEnd("j4", ref);
        await closeLatest();
        await none;
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(stubs.refresh).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("applies a kept `error` as the job's end: the same alert as when watched live, and the chat read again", async () => {
        stubs.read.mockResolvedValueOnce(kept(failed));
        const end = commands.followJobToEnd("j", ref);
        await closeLatest();
        expect(await end).toEqual(failed);
        expect(stubs.apply).toHaveBeenCalledWith("j", ref, failed);
        expect(stubs.alertJobError).toHaveBeenCalledTimes(1);
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", failed);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.release).not.toHaveBeenCalled();
        expect(stubs.refresh).toHaveBeenCalledWith(ref);
        expect(links()).toEqual([{ kind: "jobLink", phase: "kept", jobId: "j" }]);
    });

    it("keeps an ended status's terminal as the end when a later read finds the job unknown (the server restarted) or the attaches run out, applying it once; another epoch's terminal is not kept", async () => {
        // Ended but still live on the server (inside its grace): attached again for its final records;
        // the next read answers 404.
        stubs.read.mockResolvedValueOnce({ ...status, state: "ended", terminal: failed }).mockResolvedValueOnce(null);
        const restarted = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        follows()[0].end(null);
        await whenAttached(2);
        expect(follows()).toHaveLength(2);
        follows()[1].end(null);
        expect(await restarted).toEqual(failed);
        expect(stubs.apply).toHaveBeenCalledTimes(1);
        expect(stubs.apply).toHaveBeenCalledWith("j", ref, failed);
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", failed);
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(stubs.release).not.toHaveBeenCalled();
        expect(links().filter((link) => (link as { phase: string }).phase !== "reattach")).toEqual([]);

        // Ended and live through every attach (sockets that never deliver): the last read's terminal.
        stubs.apply.mockClear();
        stubs.refresh.mockClear();
        stubs.read.mockReset().mockResolvedValue({ ...status, state: "ended", terminal: done });
        const exhausted = commands.followJobToEnd("j2", ref);
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(3 + attach);
            follows()[2 + attach].end(null);
        }
        expect(await exhausted).toEqual(done);
        expect(stubs.apply).toHaveBeenCalledTimes(1);
        expect(stubs.apply).toHaveBeenCalledWith("j2", ref, done);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.refresh).toHaveBeenCalledWith(ref);
        expect(links().filter((link) => (link as { phase: string }).phase === "lost")).toEqual([]);

        // The terminal read names another epoch: a 404 after it is a gone job, not that end.
        stubs.apply.mockClear();
        stubs.read
            .mockReset()
            .mockResolvedValueOnce({ ...status, state: "ended", terminal: { ...failed, epoch: "other" } })
            .mockResolvedValueOnce(null);
        const replaced = commands.followJobToEnd("j3", ref);
        await whenAttached(8);
        follows()[7].end(null);
        await whenAttached(9);
        follows()[8].end(null);
        expect(await replaced).toBe("lost");
        expect(stubs.apply).not.toHaveBeenCalled();
        expect(stubs.release).toHaveBeenCalledWith("j3");
        expect(stubs.alertToast).toHaveBeenCalledWith("ended away");
    });

    it("attaches again at once, not counting the attach, after the transport replaced an opened socket on the page's return (`resumed`); a close the transport gave up counts and waits", async () => {
        stubs.read.mockResolvedValue(status);
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        expect(follows()).toHaveLength(1);
        // Four replaced sockets: a status read each, no wait, nothing of the budget spent.
        for (let replaced = 0; replaced < 4; replaced += 1) {
            follows().at(-1)!.resume();
            await whenAttached(2 + replaced);
            expect(follows()).toHaveLength(2 + replaced);
        }
        expect(stubs.read).toHaveBeenCalledTimes(4);
        expect(sleeps()).toEqual([]);
        expect(links().filter((link) => (link as { phase: string }).phase === "reattach")).toEqual(
            Array(4).fill({ kind: "jobLink", phase: "reattach", jobId: "j", attempt: 0 }),
        );
        // Five closes the transport gave up spend the whole budget with the growing waits: lost.
        for (let attach = 0; attach < 5; attach += 1) {
            follows().at(-1)!.end(null);
            if (attach < 4) await whenAttached(6 + attach);
        }
        expect(await end).toBe("lost");
        expect(follows()).toHaveLength(9);
        expect(stubs.read).toHaveBeenCalledTimes(9);
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000]);
        expect(stubs.detach).toHaveBeenCalledWith("j");
        expect(stubs.release).not.toHaveBeenCalledWith("j");
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
    });

    const reattachAttempts = () =>
        links()
            .filter((link) => (link as { phase: string }).phase === "reattach")
            .map((link) => (link as { attempt: number }).attempt);
    const closedAway = () => links().filter((link) => (link as { phase: string }).phase === "closedAway");
    /** Closes the newest socket without a terminal and lets the follow read the status and attach again. */
    const cut = async () => {
        const attached = whenAttached();
        follows().at(-1)!.end(null);
        await attached;
    };

    it("starts the attach budget again after a socket that delivered a frame: only links that failed in a row count", async () => {
        stubs.read.mockResolvedValue(status);
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        // Four failed links spend four of the five attaches.
        for (let failed = 0; failed < 4; failed += 1) {
            await cut();
        }
        expect(follows()).toHaveLength(5);
        // The fifth socket opens and gets a frame before the network cuts it: the server was reached,
        // so this close spends nothing and the next attach waits the first wait again.
        const reached = follows().at(-1)!;
        reached.open();
        reached.frame();
        await cut();
        expect(follows()).toHaveLength(6);
        expect(reattachAttempts()).toEqual([1, 2, 3, 4, 0]);
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000, 1000]);
        // Five failed links in a row again before the follow is lost.
        for (let failed = 0; failed < 4; failed += 1) {
            await cut();
        }
        follows().at(-1)!.end(null);
        expect(await end).toBe("lost");
        expect(follows()).toHaveLength(10);
        expect(reattachAttempts()).toEqual([1, 2, 3, 4, 0, 1, 2, 3, 4]);
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000, 1000, 1000, 2000, 4000, 8000]);
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
        expect(closedAway()).toEqual([]);
    });

    it("does not count a close while the page is hidden or the browser is offline (`closedAway`): the follow keeps attaching on the schedule, and the budget applies once the page is back", async () => {
        stubs.read.mockRejectedValue(new ResourceRequestError(0, "offline"));
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
        try {
            const end = commands.followJobToEnd("j", ref);
            await whenAttached(1);
            // Seven links fail while the page is hidden: none counted, the last wait repeated.
            for (let failed = 0; failed < 7; failed += 1) {
                await cut();
            }
            expect(follows()).toHaveLength(8);
            expect(closedAway()).toEqual(Array(7).fill({ kind: "jobLink", phase: "closedAway", jobId: "j" }));
            expect(reattachAttempts()).toEqual(Array(7).fill(0));
            expect(sleeps()).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000]);
            // Visible but offline: not counted either.
            visibility.mockReturnValue("visible");
            online.mockReturnValue(false);
            await cut();
            expect(follows()).toHaveLength(9);
            expect(closedAway()).toHaveLength(8);
            // Back online in front of the user: five failed links spend the budget.
            online.mockReturnValue(true);
            for (let failed = 0; failed < 4; failed += 1) {
                await cut();
            }
            follows().at(-1)!.end(null);
            expect(await end).toBe("lost");
            expect(follows()).toHaveLength(13);
            expect(closedAway()).toHaveLength(8);
            expect(reattachAttempts().slice(8)).toEqual([1, 2, 3, 4]);
            expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
        } finally {
            visibility.mockRestore();
            online.mockRestore();
        }
    });

    it("a lost follow leaves `followedJobs` before its recovery read, so a completion push meanwhile reads the chat again: one chat's recovery reads run one at a time, the newer after the older's copy settled and marking the chat stale again first", async () => {
        // The recovery reads' 10 s deadlines stay on the fake clock: no read here may lose to one.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        stubs.read.mockRejectedValue(new ResourceRequestError(0, "offline"));
        const firstRead = holdRefresh();
        const end = commands.followJobToEnd("j", ref);
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(attach + 1);
            follows()[attach].end(null);
        }
        await firstRead.started;
        // Lost: detached and no longer listed while its recovery read is still out.
        expect(stubs.detach).toHaveBeenCalledWith("j");
        expect(stubs.release).not.toHaveBeenCalledWith("j");
        expect(commands.followedJobsOf(get(commands.followedJobs), ref)).toEqual([]);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        // The push of the job that finished meanwhile: read again, after the pending read.
        stubs.markStale.mockClear();
        commands.refreshChatAfterPush({ ...ref });
        await drainContinuations();
        expect(links()).toContainEqual({ kind: "push", phase: "chatRefresh" });
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        const nextRead = deferred();
        stubs.refresh.mockImplementationOnce(async () => {
            nextRead.resolve();
            return true;
        });
        firstRead.resolve(true);
        await nextRead.promise;
        // Marked stale again right before its own read (the older copy may have cleared the mark).
        expect(stubs.markStale).toHaveBeenCalledExactlyOnceWith(ref);
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(await end).toBe("lost");
        // The push's read is no recovery of its own: the lost recovery still reports its read.
        expect(links()).toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j" });
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
    });

    it("readChatAgain reads a chat again once, pinned meanwhile, with no notice and no record, and a gone job's pending recovery keeps its notice", async () => {
        // The recovery reads' 10 s deadlines stay on the fake clock: no read here may lose to one.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        // A gone job's recovery read is out when the chat is viewed: the view's read waits behind it,
        // and the recovery's `endedAway` toast still shows once its own read took.
        const goneRead = holdRefresh();
        stubs.read.mockResolvedValue(null);
        const gone = commands.followJobToEnd("g", ref);
        await closeLatest();
        await goneRead.started;
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        commands.readChatAgain({ ...ref });
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        const viewedRelease = stubs.pin.mock.results.at(-1)!.value as ReturnType<typeof vi.fn>;
        goneRead.resolve(true);
        expect(await gone).toBe("lost");
        await whenReleased(viewedRelease);
        expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("ended away");
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        stubs.refresh.mockClear();
        stubs.markStale.mockClear();
        stubs.record.mockClear();
        stubs.alertToast.mockClear();

        stubs.pin.mockClear();
        commands.readChatAgain({ ...ref });
        expect(stubs.pin).toHaveBeenCalledExactlyOnceWith(ref);
        const release = stubs.pin.mock.results[0].value as ReturnType<typeof vi.fn>;
        await whenReleased(release);
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledExactlyOnceWith(ref);
        expect(release).toHaveBeenCalledTimes(1);
        expect(links()).toEqual([]);
        expect(stubs.alertToast).not.toHaveBeenCalled();
        // Not held: nothing read.
        stubs.markStale.mockReturnValueOnce(false);
        commands.readChatAgain({ ...ref });
        await whenReleased(stubs.pin.mock.results.at(-1)!.value as ReturnType<typeof vi.fn>);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
    });

    it("skips completion reads already covered by a finished follow or the feed", async () => {
        const revision = `${EPOCH}:1:3`;
        const end = commands.followJobToEnd("j", ref);
        await whenAttached();
        stubs.held.mockReturnValue(revision);
        stubs.stale.mockReturnValue(false);
        endWith(follows()[0], { type: "done", epoch: EPOCH, revision });
        await end;
        stubs.pin.mockClear();
        commands.refreshChatAfterPush(ref, revision);
        stubs.held.mockReturnValue(`${EPOCH}:1:4`);
        commands.refreshChatAfterPush(ref, revision);
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(0);
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(stubs.pin).not.toHaveBeenCalled();
        expect(links()).not.toContainEqual({ kind: "push", phase: "chatRefresh" });
    });

    it("rereads for a newer or incomparable push revision, or when the held revision is stale", async () => {
        const revision = `${EPOCH}:1:3`;
        stubs.held.mockReturnValue(revision);
        stubs.stale.mockReturnValue(false);
        for (const token of [`${EPOCH}:1:4`, `${EPOCH}:2:1`, "00000000-0000-4000-8000-000000000000:1:1", "unknown"]) {
            commands.refreshChatAfterPush(ref, token);
        }
        stubs.stale.mockReturnValue(true);
        commands.refreshChatAfterPush(ref, revision);
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(5);
        expect(stubs.markStale).toHaveBeenCalledTimes(5);
    });

    it("refreshChatAfterPush reads a chat again for a completion push, pinned meanwhile and recording `chatRefresh`, unless a follow of this tab covers it or the tab does not hold it", async () => {
        const quiet: GenerationTerminalEvent = { type: "done", epoch: EPOCH, revision: null };
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        commands.refreshChatAfterPush({ ...ref });
        await drainContinuations();
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(stubs.refresh).not.toHaveBeenCalled();
        endWith(follows()[0], quiet);
        expect(await end).toEqual(quiet);
        expect(stubs.refresh).not.toHaveBeenCalled();
        stubs.pin.mockClear();
        commands.refreshChatAfterPush({ ...ref });
        expect(stubs.pin).toHaveBeenCalledExactlyOnceWith(ref);
        const release = stubs.pin.mock.results[0].value as ReturnType<typeof vi.fn>;
        expect(release).not.toHaveBeenCalled();
        await whenReleased(release);
        expect(stubs.markStale).toHaveBeenCalledWith(ref);
        expect(stubs.refresh).toHaveBeenCalledExactlyOnceWith(ref);
        expect(release).toHaveBeenCalledTimes(1);
        expect(links()).toEqual([{ kind: "push", phase: "chatRefresh" }]);
        expect(stubs.alertToast).not.toHaveBeenCalled();
        // Not held: nothing read.
        stubs.markStale.mockReturnValueOnce(false);
        commands.refreshChatAfterPush({ ...ref });
        await whenReleased(stubs.pin.mock.results.at(-1)!.value as ReturnType<typeof vi.fn>);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
    });

    it("reports an unreachable server as lost and reads the chat once more at the next `online` or visible, once, unless the stale mark is gone by then", async () => {
        stubs.read.mockRejectedValue(new ResourceRequestError(0, "offline"));
        stubs.refresh.mockResolvedValueOnce(false);
        const end = commands.followJobToEnd("j", ref);
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(attach + 1);
            follows()[attach].end(null);
        }
        expect(await end).toBe("lost");
        expect(stubs.alertError.mock.calls).toEqual([["job lost"]]);
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        expect(links()).toContainEqual({ kind: "jobLink", phase: "lost", jobId: "j" });
        expect(links()).not.toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j" });
        // Hidden: not yet.
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("online"));
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        const recovered = deferred();
        stubs.record.mockImplementation((event) => {
            if ((event as { phase?: string }).phase === "recovered") recovered.resolve();
        });
        visibility.mockReturnValue("visible");
        window.dispatchEvent(new Event("online"));
        await recovered.promise;
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(links()).toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j" });
        // Once: the listeners are gone.
        window.dispatchEvent(new Event("online"));
        document.dispatchEvent(new Event("visibilitychange"));
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        visibility.mockRestore();

        // A gone job whose read did not take: its toast waits for the retry's read.
        stubs.refresh.mockClear();
        stubs.read.mockReset().mockResolvedValue(null);
        stubs.refresh.mockResolvedValueOnce(false);
        const gone = commands.followJobToEnd("j2", ref);
        await whenAttached(6);
        follows()[5].end(null);
        expect(await gone).toBe("lost");
        expect(stubs.alertToast).not.toHaveBeenCalled();
        const noticed = deferred();
        stubs.alertToast.mockImplementationOnce(() => noticed.resolve());
        document.dispatchEvent(new Event("visibilitychange"));
        await noticed.promise;
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(stubs.alertToast).toHaveBeenCalledWith("ended away");

        // The stale mark gone by the retry (the chat was read another way): no read, no toast.
        stubs.refresh.mockClear();
        stubs.alertToast.mockClear();
        stubs.refresh.mockResolvedValueOnce(false);
        const elsewhere = commands.followJobToEnd("j3", ref);
        await whenAttached(7);
        follows()[6].end(null);
        await elsewhere;
        stubs.stale.mockReturnValue(false);
        window.dispatchEvent(new Event("online"));
        await drainContinuations();
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        expect(stubs.alertToast).not.toHaveBeenCalled();
    });

    it("retains online and visible wakes that arrive during the initial recovery read deadline", async () => {
        for (const eventKind of ["online", "visibilitychange"] as const) {
            stubs.refresh.mockReset();
            stubs.record.mockReset();
            stubs.alertToast.mockReset();
            stubs.read.mockReset().mockResolvedValue(null);
            stubs.stale.mockReturnValue(true);

            const initial = holdRefresh();
            const countBefore = follows().length;
            const follow = commands.followJobToEnd(`wake-${eventKind}`, ref);
            await whenAttached(countBefore + 1);
            follows().at(-1)!.end(null);
            await initial.started;

            const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
            try {
                if (eventKind === "online") {
                    window.dispatchEvent(new Event("online"));
                } else {
                    document.dispatchEvent(new Event("visibilitychange"));
                }

                // Step deadline expires while initial read is still hung; settling initial read lets the
                // retained wake run its retry immediately without a second wake event.
                await vi.advanceTimersByTimeAsync(10_000);
                expect(await follow).toBe("lost");
                const retryRead = holdRefresh();
                initial.resolve(false);
                await retryRead.started;
                expect(stubs.refresh).toHaveBeenCalledTimes(2);
                retryRead.resolve(true);
                await drainContinuations();
            } finally {
                visibility.mockRestore();
            }
        }
    });

    it("does not read a chat this tab does not hold, and runs one chat's recovery reads one at a time: a newer recovery ends the older's reporting and reads after its copy settled, marking the chat stale again first", async () => {
        // The recovery reads' 10 s deadlines stay on the fake clock: no read here may lose to one.
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        stubs.markStale.mockReturnValueOnce(false);
        stubs.read.mockResolvedValue(null);
        const unheld = commands.followJobToEnd("j", ref);
        await closeLatest();
        expect(await unheld).toBe("lost");
        expect(stubs.refresh).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(links()).toEqual([{ kind: "jobLink", phase: "gone", jobId: "j" }]);

        const firstRead = holdRefresh();
        const first = commands.followJobToEnd("j2", ref);
        await whenAttached(2);
        follows()[1].end(null);
        await firstRead.started;
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        const second = commands.followJobToEnd("j3", ref);
        await whenAttached(3);
        follows()[2].end(null);
        await drainContinuations();
        // The newer recovery waits for the older's read: nothing read or reported yet.
        expect(stubs.refresh).toHaveBeenCalledTimes(1);
        expect(stubs.alertToast).not.toHaveBeenCalled();
        stubs.markStale.mockClear();
        firstRead.resolve(true);
        expect(await second).toBe("lost");
        // Marked stale again before its own read, which took: the gone toast, `recovered` for j3 only.
        expect(stubs.markStale).toHaveBeenCalledTimes(1);
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(stubs.alertToast).toHaveBeenCalledTimes(1);
        expect(links()).toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j3" });
        expect(await first).toBe("lost");
        expect(stubs.alertToast).toHaveBeenCalledTimes(1);
        expect(links()).not.toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j2" });
    });

    it("bounds the chat's read to 10 s: a kept outcome's follow ends at the deadline while its read has not taken, a lost follow's late read still counts", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const tick = () => vi.advanceTimersByTimeAsync(0);
            let answer!: (current: boolean) => void;
            stubs.refresh.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
            stubs.read.mockResolvedValueOnce(kept(done));
            const end = commands.followJobToEnd("j", ref);
            let ended = false;
            void end.then(() => (ended = true));
            await tick();
            follows()[0].end(null);
            await vi.advanceTimersByTimeAsync(9_999);
            expect(ended).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(await end).toEqual(done);
            expect(stubs.alertError).not.toHaveBeenCalled();
            answer(true);
            await tick();

            stubs.refresh.mockReset();
            let late!: (current: boolean) => void;
            stubs.refresh.mockReturnValueOnce(new Promise<boolean>((resolve) => (late = resolve)));
            stubs.read.mockReset().mockRejectedValue(new ResourceRequestError(0, "offline"));
            const lost = commands.followJobToEnd("j2", ref);
            for (let attach = 0; attach < 5; attach++) {
                await tick();
                follows()[1 + attach].end(null);
            }
            await vi.advanceTimersByTimeAsync(10_000);
            expect(await lost).toBe("lost");
            expect(links()).not.toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j2" });
            late(true);
            await tick();
            expect(links()).toContainEqual({ kind: "jobLink", phase: "recovered", jobId: "j2" });
            // Recovered: the retry listeners are gone.
            window.dispatchEvent(new Event("online"));
            await tick();
            expect(stubs.refresh).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("handoff lifecycles", () => {
    const attached = () =>
        new Promise<void>((resolve) => {
            stubs.attached = resolve;
        });
    const role = (owner: "self" | "other", extra: { pending?: true; clientName?: string } = {}): GenerationEvent => ({
        type: "handoff",
        epoch: EPOCH,
        owner,
        ...extra,
    });

    const expectQuietDetach = async (jobId: string) => {
        const { foreignJobs, recoveryChatKeys } = await import("./chatStatus.svelte");
        expect(stubs.detach).toHaveBeenCalledExactlyOnceWith(jobId);
        expect(stubs.release).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        for (const phase of ["gone", "lost"]) {
            expect(stubs.record).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "jobLink", phase }));
        }
        expect(get(recoveryChatKeys).size).toBe(0);
        expect(stubs.refresh).not.toHaveBeenCalled();
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(stubs.loadChat).not.toHaveBeenCalled();
        expect(stubs.load).toHaveBeenCalledExactlyOnceWith(ref);
        expect(get(foreignJobs).get("c\u0000k")).toBe(jobId);
        expect(get(commands.followedJobs).has(jobId)).toBe(false);
        expect(stubs.pin.mock.results[0].value).toHaveBeenCalledTimes(1);
    };

    it("quietly detaches a former worker whose viewer reconnect finds no accessible job status", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { readChatGeneration } = await import("../network/generationJobs");
        stubs.read.mockResolvedValueOnce(status).mockResolvedValueOnce(null);
        let ready = attached();
        const end = commands.followJobToEnd("j", ref, undefined, { ticket: "worker-ticket" });
        await ready;
        const worker = follows().at(-1)!;
        worker.open();
        worker.frame();
        worker.onEvent(role("self"));
        expect(get(commands.followedJobs).get("j")).toBe("c\u0000k");
        worker.onEvent(role("other"));
        ready = attached();
        worker.end(null);
        await ready;
        const viewer = follows().at(-1)!;
        expect(viewer).not.toBe(worker);
        expect(viewer.options).toEqual({ initiallyViewing: true, chatRevision: null, chatView: expect.any(Function) });
        viewer.end(null);

        expect(await end).toBe("lost");
        expect(stubs.read).toHaveBeenCalledTimes(2);
        expect(readChatGeneration).not.toHaveBeenCalled();
        await expectQuietDetach("j");
    });

    it("quietly detaches an uncertain owner when the chat's current view still names the same job", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { readChatGeneration } = await import("../network/generationJobs");
        vi.mocked(readChatGeneration).mockResolvedValueOnce({ jobId: "j", kind: "command", owned: false });
        stubs.read.mockResolvedValueOnce(null);
        const ready = attached();
        const end = commands.followJobToEnd("j", ref, undefined, { ticket: "worker-ticket" });
        await ready;
        const worker = follows().at(-1)!;
        worker.open();
        worker.onEvent(role("self"));
        worker.end(null);

        expect(await end).toBe("lost");
        expect(readChatGeneration).toHaveBeenCalledExactlyOnceWith(ref);
        await expectQuietDetach("j");
    });

    it.each(["another job", "no job"] as const)(
        "keeps gone handling for an uncertain owner when the chat's current view names %s",
        async (current) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            const { readChatGeneration } = await import("../network/generationJobs");
            const { recoveryChatKeys } = await import("./chatStatus.svelte");
            vi.mocked(readChatGeneration).mockResolvedValueOnce(
                current === "another job" ? { jobId: "another", kind: "command", owned: false } : null,
            );
            stubs.read.mockResolvedValueOnce(null);
            const ready = attached();
            const end = commands.followJobToEnd("j", ref, undefined, { ticket: "worker-ticket" });
            await ready;
            const worker = follows().at(-1)!;
            worker.open();
            worker.onEvent(role("self"));
            worker.end(null);

            expect(await end).toBe("lost");
            expect(readChatGeneration).toHaveBeenCalledExactlyOnceWith(ref);
            expect(stubs.release).toHaveBeenCalledExactlyOnceWith("j");
            expect(stubs.detach).not.toHaveBeenCalled();
            expect(stubs.markStale).toHaveBeenCalledWith(ref);
            expect(stubs.refresh).toHaveBeenCalledExactlyOnceWith(ref);
            expect(get(recoveryChatKeys).get("c\u0000k")).toBe("j");
            expect(stubs.alertError).not.toHaveBeenCalled();
            expect(stubs.alertJobError).not.toHaveBeenCalled();
            expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("ended away");
            expect(stubs.record).toHaveBeenCalledWith({ kind: "jobLink", phase: "gone", jobId: "j" });
        },
    );

    it("tracks creator viewers for Take back and reuses their follow when a ticket returns ownership", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let ready = attached();
        const end = commands.followJobToEnd("take-back", ref);
        await ready;
        const viewer = follows().at(-1)!;
        expect([...get(commands.viewingJobs)]).toEqual([]);
        viewer.onEvent(role("other"));
        expect([...get(commands.viewingJobs)]).toEqual(["take-back"]);
        ready = attached();
        expect(commands.followJobToEnd("take-back", ref, undefined, { ticket: "take-back-ticket" })).toBe(end);
        await ready;
        const owner = follows().at(-1)!;
        expect(owner).not.toBe(viewer);
        expect(owner.options).toEqual({
            ticket: "take-back-ticket",
            initiallyViewing: true,
            chatRevision: null,
            chatView: expect.any(Function),
        });
        owner.onEvent(role("self"));
        expect([...get(commands.viewingJobs)]).toEqual([]);
        owner.onEvent(role("other"));
        expect([...get(commands.viewingJobs)]).toEqual(["take-back"]);
        endWith(owner, done);
        await end;
        expect([...get(commands.viewingJobs)]).toEqual([]);

        ready = attached();
        const foreign = commands.followJobToEnd("foreign-job", ref, undefined, { ticket: "worker-ticket" });
        await ready;
        const worker = follows().at(-1)!;
        worker.onEvent(role("other", { pending: true }));
        expect([...get(commands.viewingJobs)]).toEqual([]);
        worker.onEvent(role("other"));
        expect([...get(commands.viewingJobs)]).toEqual([]);
        endWith(worker, done);
        await foreign;
    });

    it("releases a refused or closed pending takeover without chat recovery or loss notices", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { recoveryChatKeys } = await import("./chatStatus.svelte");
        for (const pending of [false, true]) {
            const ready = attached();
            const end = commands.followJobToEnd(`worker-${pending}`, ref, undefined, { ticket: "claim" });
            await ready;
            const socket = follows().at(-1)!;
            expect(socket.options?.ticket).toBe("claim");
            if (pending) {
                socket.open();
                socket.onEvent(role("other", { pending: true }));
            }
            socket.end(null);
            expect(await end).toBe("lost");
            expect(stubs.pin.mock.results.at(-1)!.value).toHaveBeenCalledTimes(1);
            expect(get(commands.followedJobs).size).toBe(0);
        }
        expect(stubs.refresh).not.toHaveBeenCalled();
        expect(stubs.markStale).not.toHaveBeenCalled();
        expect(get(recoveryChatKeys).size).toBe(0);
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
    });

    it("switches the creator's viewer socket with a ticket and resumes viewing after a lost claim in the same lifecycle", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { acceptHandoffs } = await import("../network/handoff");
        acceptHandoffs.set(false);
        for (const pending of [false, true]) {
            stubs.pin.mockClear();
            stubs.alertToast.mockClear();
            const jobId = `creator-${pending}`;
            let ready = attached();
            const end = commands.followJobToEnd(jobId, ref);
            await ready;
            const viewer = follows().at(-1)!;
            const other = role("other", pending ? {} : { clientName: "Desk worker" });
            viewer.onEvent(other);
            viewer.onEvent(other);
            expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith(
                pending ? "taken by another device" : "taken by Desk worker",
            );
            expect(get(commands.followedJobs).get(jobId)).toBe("c\u0000k");
            ready = attached();
            expect(commands.followJobToEnd(jobId, ref, undefined, { ticket: "expired" })).toBe(end);
            await ready;
            const claim = follows().at(-1)!;
            expect(claim).not.toBe(viewer);
            expect(claim.options).toEqual({
                ticket: "expired",
                initiallyViewing: true,
                chatRevision: null,
                chatView: expect.any(Function),
            });
            if (pending) claim.onEvent(role("other", { pending: true }));
            ready = attached();
            claim.end(null);
            await ready;
            const resumed = follows().at(-1)!;
            expect(resumed.options).toEqual({
                initiallyViewing: true,
                chatRevision: null,
                chatView: expect.any(Function),
            });
            resumed.onEvent(other);
            expect(commands.followJobToEnd(jobId, ref)).toBe(end);
            ready = attached();
            expect(commands.followJobToEnd(jobId, ref, undefined, { ticket: "take-back" })).toBe(end);
            await ready;
            const owner = follows().at(-1)!;
            expect(owner.options?.ticket).toBe("take-back");
            owner.onEvent(role("self"));
            endWith(owner, done);
            expect(await end).toEqual(done);
            expect(stubs.pin).toHaveBeenCalledTimes(1);
            expect(stubs.pin.mock.results[0].value).toHaveBeenCalledTimes(1);
            expect(stubs.alertToast).toHaveBeenCalledTimes(1);
        }
        expect(stubs.refresh).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("shows pending and working status and ends a never-promoted worker as a viewer", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { handoffWork } = await import("../network/handoff");
        const { mount, unmount, flushSync } = await import("svelte");
        const { default: HandoffStatus } = await import("../../lib/Others/HandoffStatus.svelte");
        const target = document.createElement("div");
        const component = mount(HandoffStatus, { target });
        try {
            for (const promote of [false, true]) {
                const jobId = `pending-${promote}`;
                const ready = attached();
                const end = commands.followJobToEnd(jobId, ref, undefined, { ticket: "ticket" });
                await ready;
                const socket = follows().at(-1)!;
                socket.onEvent(role("other", { pending: true }));
                flushSync();
                expect(get(handoffWork).get(jobId)).toEqual({ jobId, characterName: "c", phase: "pending" });
                expect(target.querySelector('[role="status"]')?.textContent?.trim()).toBe("waiting for c");
                expect(get(commands.followedJobs).has(jobId)).toBe(false);
                if (promote) {
                    socket.onEvent(role("self"));
                    flushSync();
                    expect(get(handoffWork).get(jobId)?.phase).toBe("working");
                    expect(target.querySelector('[role="status"]')?.textContent?.trim()).toBe("working for c");
                }
                const terminal: GenerationTerminalEvent = {
                    ...done,
                    messageId: "reply",
                    skipped: [],
                    missed: [{ name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } }],
                };
                endWith(socket, terminal);
                expect(await end).toEqual(terminal);
                flushSync();
                expect(get(handoffWork).size).toBe(0);
                expect(target.querySelector('[role="status"]')).toBeNull();
                expect(stubs.pin.mock.results.at(-1)!.value).toHaveBeenCalledTimes(1);
            }
            expect(stubs.refresh).not.toHaveBeenCalled();
            expect(stubs.replay).not.toHaveBeenCalled();
            expect(stubs.alertToast).not.toHaveBeenCalled();
            expect(stubs.alertError).not.toHaveBeenCalled();
        } finally {
            await unmount(component);
        }
    });

    it("resumes a handed-off saved job as a viewer and follows the first role event", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue({ ...status, handedOff: true });
        const ready = attached();
        const boot = commands.resumeServerJobs();
        await ready;
        const socket = follows()[0];
        expect(socket.options).toEqual({ initiallyViewing: true, chatRevision: null, chatView: expect.any(Function) });
        const { handoffWork } = await import("../network/handoff");
        socket.onEvent(role("other", { pending: true }));
        expect(get(handoffWork).get("j")?.phase).toBe("pending");
        expect(stubs.alertToast).not.toHaveBeenCalled();
        socket.onEvent(role("other"));
        expect(get(handoffWork).size).toBe(0);
        expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("taken by another device");
        endWith(socket, done);
        await boot;
        expect(follows()).toHaveLength(1);
        expect(stubs.pin.mock.results[0].value).toHaveBeenCalledTimes(1);
    });

    it("warns the creator once about missed callbacks from live and resumed ends, combining skipped-hook text and replaying only skipped listeners", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const listener = { name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } } as const;
        for (const source of ["live", "boot"] as const) {
            for (const skipped of [[], [listener, { name: "editoutput" as const }]]) {
                stubs.alertToast.mockClear();
                stubs.replay.mockClear();
                stubs.held.mockReturnValue(`${EPOCH}:1:2`);
                const terminal: GenerationTerminalEvent = {
                    ...done,
                    revision: `${EPOCH}:1:2`,
                    missed: [listener],
                    skipped,
                };
                if (source === "live") {
                    const ready = attached();
                    const end = commands.followJobToEnd("missed", ref);
                    const joined = commands.followJobToEnd("missed", ref);
                    await ready;
                    endWith(follows().at(-1)!, terminal);
                    await Promise.all([end, joined]);
                } else {
                    stubs.saved.mockReturnValue(["missed"]);
                    stubs.read.mockResolvedValue({ ...kept(terminal), jobId: "missed", handedOff: true });
                    await commands.resumeServerJobs();
                }
                expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith(
                    skipped.length ? "hooks skipped: editoutput output callback missed" : "output callback missed",
                );
                if (skipped.length) expect(stubs.replay).toHaveBeenCalledExactlyOnceWith(ref, terminal, "missed");
                else expect(stubs.replay).not.toHaveBeenCalled();
            }
        }
    });

    it("adds the local handoff preference to new jobs only while enabled", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { preferHandoff } = await import("../network/handoff");
        for (const enabled of [false, true]) {
            preferHandoff.set(enabled);
            stubs.stale.mockReturnValue(false);
            stubs.create.mockResolvedValue({ outcome: "created", jobId: `create-${enabled}` });
            const ready = attached();
            const run = commands.runServerJob({ chaId: "c", type: "character" } as never, ref, {
                kind: "send",
                label: "send",
            });
            await ready;
            const body = stubs.create.mock.calls.at(-1)![0];
            if (enabled) expect(body).toHaveProperty("handoff", "prefer");
            else expect(body).not.toHaveProperty("handoff");
            endWith(follows().at(-1)!, done);
            expect((await run).outcome).toBe("started");
        }
    });
});

describe("job history admission", () => {
    it.each([
        "no plugin",
        "disabled plugin",
        "running v3",
        "enabled plugin",
        "all enabled plugins withheld",
        "one enabled plugin not withheld",
        "chatOutput listener",
        "provider",
        "wanted instances",
    ])("loads the history needed by %s before both job creation and following", async (plugin) => {
        /** This device's plugin list as another tab writes it (`risu-plugins-off-here`); `null` clears it. */
        function setOffHere(newValue: string | null) {
            const key = "risu-plugins-off-here";
            if (newValue === null) localStorage.removeItem(key);
            else localStorage.setItem(key, newValue);
            // `window` below names this test's window-load spy.
            globalThis.window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
        }
        const chat = await import("../storage/chatStore.svelte");
        const { settings } = await import("../storage/settingsViews.svelte");
        const runtime = await import("../plugins/apiV3/runtime");
        const instances = await import("../plugins/jobChatInstances");
        const { pluginHooks } = await import("../plugins/pluginHooks");
        for (const hooks of Object.values(pluginHooks)) hooks.clear();
        settings.plugins =
            plugin === "enabled plugin" || plugin === "disabled plugin"
                ? [{ name: "test", enabled: plugin === "enabled plugin" } as never]
                : [];
        if (plugin === "all enabled plugins withheld" || plugin === "one enabled plugin not withheld") {
            const offHere = ["notes", "search"];
            const installed = plugin === "all enabled plugins withheld" ? offHere : [...offHere, "formatter"];
            settings.plugins = installed.map((name) => ({ name, enabled: true, version: "3.0" }) as never);
            setOffHere(JSON.stringify(JSON.stringify(offHere)));
        }
        vi.spyOn(runtime, "hasRunningV3Plugins").mockReturnValue(plugin === "running v3");
        vi.spyOn(instances, "jobChatInstancesWanted").mockReturnValue(plugin === "wanted instances");
        if (plugin === "chatOutput listener") pluginHooks.chatOutput.add(() => {});
        if (plugin === "provider") pluginHooks.providers.set("test", async () => ({ success: true, content: "reply" }));
        const whole = vi.spyOn(chat, "ensureChatLoaded").mockResolvedValue({ id: "k", message: [] } as never);
        const window = vi.spyOn(chat, "ensureChatWindowLoaded").mockResolvedValue({ id: "k", message: [] } as never);
        stubs.stale.mockReturnValue(false);
        stubs.held.mockReturnValue(`${EPOCH}:1:1`);
        const needsFull = !["no plugin", "disabled plugin", "all enabled plugins withheld"].includes(plugin);
        function expectLoad() {
            expect(needsFull ? whole : window).toHaveBeenCalledWith(ref);
            expect(needsFull ? window : whole).not.toHaveBeenCalled();
        }
        try {
            const created = deferred();
            stubs.create.mockImplementationOnce(async () => {
                created.resolve();
                return { outcome: "created", jobId: "window-job" };
            });
            const run = commands.runServerJob({ chaId: "c", type: "character" } as never, ref, {
                kind: "send",
                label: "send",
            });
            expect(await Promise.race([created.promise.then(() => "created"), run])).toBe("created");
            expectLoad();
            await whenAttached(1);
            endWith(follows()[0], { type: "done", epoch: EPOCH, revision: `${EPOCH}:1:1` });
            expect((await run).outcome).toBe("started");
            whole.mockClear();
            window.mockClear();
            const follow = commands.followJobToEnd("resumed-job", ref);
            expect(await Promise.race([whenAttached(2).then(() => "attached"), follow])).toBe("attached");
            expectLoad();
            endWith(follows()[1], { type: "done", epoch: EPOCH, revision: `${EPOCH}:1:1` });
            expect(await follow).toMatchObject({ type: "done" });
        } finally {
            for (const hooks of Object.values(pluginHooks)) hooks.clear();
            setOffHere(null);
        }
    });
});

describe("job chat view admission", () => {
    it("recomputes the held view and eligible revision on every attach, including an unloaded resume", async () => {
        const chat = await import("../storage/chatStore.svelte");
        const window = vi.spyOn(chat, "chatWindow");
        stubs.stale.mockReturnValue(false);
        stubs.held.mockReturnValue(`${EPOCH}:1:7`);
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        const run = commands.resumeServerJobs();
        await whenAttached(1);
        expect(follows()[0].options?.chatRevision).toBeNull();
        expect(follows()[0].options?.chatView?.()).toEqual({ chatView: "tail", omitMeta: ["memos", "oocLog"] });
        const heldWindow = {
            startIndex: 120,
            totalMessages: 150,
            hasOlder: true,
            hasNewer: false,
            omittedMeta: ["memos", "oocLog"] as ("memos" | "oocLog")[],
            memoCount: 2,
            oocCount: 1,
        };
        const cases = [
            {
                state: heldWindow,
                view: { chatView: "tail", tailFromMessageId: "m120", omitMeta: ["memos", "oocLog"] },
                revision: `${EPOCH}:1:7`,
            },
            {
                state: { ...heldWindow, omittedMeta: [] },
                view: { chatView: "tail", tailFromMessageId: "m120", omitMeta: [] },
                revision: `${EPOCH}:1:7`,
            },
            {
                state: { ...heldWindow, hasNewer: true },
                view: { chatView: "tail", omitMeta: ["memos", "oocLog"] },
                revision: null,
            },
            { state: undefined, view: { chatView: "full" }, revision: `${EPOCH}:1:7` },
        ];
        for (const [index, { state, view, revision }] of cases.entries()) {
            stubs.chat.mockReturnValue({ id: "k", message: [{ chatId: "m120" }] });
            window.mockReturnValue(state);
            // The existing follow supplies a live view for resync, before any new attach.
            expect(follows().at(-1)!.options?.chatView?.()).toEqual(view);
            follows().at(-1)!.resume();
            await whenAttached(index + 2);
            expect(follows().at(-1)!.options?.chatView?.()).toEqual(view);
            expect(follows().at(-1)!.options?.chatRevision).toBe(revision);
        }
        endWith(follows().at(-1)!, { type: "done", epoch: EPOCH, revision: `${EPOCH}:1:7` });
        await run;
    });

    it("asks for the chat whole while a tab plugin could ask for full history", async () => {
        const chat = await import("../storage/chatStore.svelte");
        const runtime = await import("../plugins/apiV3/runtime");
        const { pluginHooks } = await import("../plugins/pluginHooks");
        const running = vi.spyOn(runtime, "hasRunningV3Plugins");
        vi.spyOn(chat, "chatWindow").mockReturnValue({
            startIndex: 10,
            totalMessages: 150,
            hasOlder: true,
            hasNewer: true,
            omittedMeta: ["memos", "oocLog"],
            memoCount: 0,
            oocCount: 0,
        });
        stubs.chat.mockReturnValue({ id: "k", message: [{ chatId: "m10" }] });
        stubs.held.mockReturnValue(`${EPOCH}:1:7`);
        stubs.stale.mockReturnValue(false);
        // `loadJobTarget`'s admission tests cover every capability; the view follows the same rule.
        const cases = ["running v3", "listener"] as const;
        try {
            for (const [index, capability] of cases.entries()) {
                for (const hooks of Object.values(pluginHooks)) hooks.clear();
                running.mockReturnValue(capability === "running v3");
                if (capability === "listener") pluginHooks.chatOutput.add(() => {});
                const run = commands.followJobToEnd(`plugin-${index}`, ref);
                await whenAttached(index + 1);
                expect(follows()[index].options?.chatView?.(), capability).toEqual({ chatView: "full" });
                expect(follows()[index].options?.chatRevision, capability).toBe(`${EPOCH}:1:7`);
                endWith(follows()[index], { type: "done", epoch: EPOCH, revision: `${EPOCH}:1:7` });
                await run;
            }
        } finally {
            for (const hooks of Object.values(pluginHooks)) hooks.clear();
        }
    });
});
