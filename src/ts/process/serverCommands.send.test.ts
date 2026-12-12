import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installJobChatInstanceSource } from "./tests/jobChatInstanceSource";
import { loreBudgetTerminal } from "./tests/loreBudgetStopFixture";
import type { SendReport } from "../../../shared/remoteCommands.ts";
import type { GenerationTerminalEvent } from "../../../shared/jobs.ts";
import { ResourceEpochMismatchError, ResourceRequestError } from "../storage/resourceClient";
import { warmModules } from "../storage/tests/mutationStoresHarness";
import {
    setupServerCommandsTests,
    BOUND,
    BindingRefusedError,
    BusyError,
    EPOCH,
    LoreOverrideOrphanedError,
    type Module,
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

// The shared server job runner and local sends waiting for a save response. `runServerJob`
// itself: the send kinds with their context, the `unknown` outcome of a create request without an
// answer, the abort signal (passed to the create, which cancels by request id; a DELETE for a
// started job, for a followed busy job, and for a job the create answered as the signal fired, none
// for a job its cancel answered; nothing posted after an abort before the flush ends), and a plugin
// call's identity. Also covers chat binding, loading, and pinning.

const { stubs, BlockedError } = await vi.hoisted(async () => {
    const { createServerCommandStubs, BlockedError } = await import("./tests/serverCommandsHarness");
    return { stubs: createServerCommandStubs(vi), BlockedError };
});

vi.mock("src/lang", async () => {
    const mock = (await import("./tests/serverCommandsHarness")).createServerCommandsLanguageMock();
    return {
        language: {
            ...mock.language,
            devicePlugins: (await import("src/lang/en")).languageEnglish.devicePlugins,
            characterVersions: (await import("src/lang/en")).languageEnglish.characterVersions,
        },
    };
});
vi.mock("../plugins/plugins.svelte", async () =>
    (await import("../plugins/tests/pluginsMock")).createPluginLoaderMock(),
);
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

/** A create signals dispatch before the test aborts or answers it. */
function holdCreate() {
    const started = deferred();
    const answer = deferred<Awaited<ReturnType<Transport["createGenerationJob"]>>>();
    stubs.create.mockImplementationOnce(() => {
        started.resolve();
        return answer.promise;
    });
    return { started: started.promise, resolve: answer.resolve };
}

describe("local sends waiting for a save response", () => {
    const deadline = 30_000;
    type SendArg = NonNullable<Parameters<typeof import("./index.svelte").sendChat>[1]>;
    let sendChat: typeof import("./index.svelte").sendChat;
    let isLocalSend: typeof import("./localSends").isLocalSend;
    let answerSave: () => void;

    beforeAll(() => warmModules(() => import("./index.svelte")));
    beforeEach(async () => {
        const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
        installFlatDatabase({
            characters: [{ chaId: ref.chaId, type: "character", name: "c" }],
            botPresets: [{ id: "preset", name: "preset" }],
            personas: [{ id: "selected", name: "Selected", personaPrompt: "", icon: "", note: "" }],
        });
        ({ sendChat } = await import("./index.svelte"));
        ({ isLocalSend } = await import("./localSends"));
        const flush = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        stubs.flush.mockReturnValue(flush.promise);
        answerSave = () => flush.resolve({ discarded: [], refused: [] });
    });
    afterEach(async () => {
        answerSave();
        await drainContinuations();
    });

    function start(extra: SendArg = {}) {
        const reports: SendReport[] = [];
        const onEnd = vi.fn<NonNullable<SendArg["onEnd"]>>();
        const promise = sendChat(-1, {
            target: ref,
            localOnly: true,
            input: "Composer text",
            userMessageId: "message",
            requestId: "request",
            ...extra,
            reports,
            onEnd,
        });
        return { promise, onEnd, reports };
    }

    async function refused(sending: ReturnType<typeof start>, uncertain = false) {
        await drainContinuations();
        expect(sending.onEnd).toHaveBeenCalledExactlyOnceWith({
            outcome: "refused",
            settled: !uncertain,
            requestUncertain: uncertain,
            blockedChats: [],
        });
        expect(await sending.promise).toBe(false);
        expect(isLocalSend(ref)).toBe(false);
        expect(stubs.create).not.toHaveBeenCalled();
    }

    it("releases the send reservation on Stop while the save response is still pending", async () => {
        const controller = new AbortController();
        const sending = start({ signal: controller.signal });
        await drainContinuations();
        expect(stubs.flush).toHaveBeenCalledExactlyOnceWith({ deferStatics: true });
        expect(isLocalSend(ref)).toBe(true);

        controller.abort();
        await refused(sending);
        expect(sending.reports).toEqual([]);

        answerSave();
        await drainContinuations();
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it.each([
        { request: "a fresh request", uncertain: false },
        { request: "an uncertain request", uncertain: true },
    ])("refuses $request at the save deadline and ignores a late save response", async ({ uncertain }) => {
        const sending = start({ requestUncertain: uncertain });
        await vi.advanceTimersByTimeAsync(deadline + 1);
        await refused(sending, uncertain);
        expect(sending.reports).toEqual([{ kind: "error", text: "save response timed out" }]);

        answerSave();
        await drainContinuations();
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it("gives a retry its own deadline while it waits for the same save response", async () => {
        const first = start();
        await vi.advanceTimersByTimeAsync(deadline + 1);
        await refused(first);

        const retry = start({ requestId: "retry" });
        await vi.advanceTimersByTimeAsync(deadline - 1);
        expect(stubs.flush).toHaveBeenCalledTimes(2);
        expect(isLocalSend(ref)).toBe(true);
        expect(retry.onEnd).not.toHaveBeenCalled();
        expect(stubs.create).not.toHaveBeenCalled();

        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        answerSave();
        await drainContinuations();
        expect(stubs.create).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ requestId: "retry" }),
            expect.anything(),
        );
        expect(follows()).toHaveLength(1);
        endWith(follows()[0], done);
        expect(await retry.promise).toBe(true);
        expect(isLocalSend(ref)).toBe(false);
    });
});

// The shared job runner the sends use (`sendChatOnServer` maps its outcome).
describe("runServerJob", () => {
    const char = { chaId: "c", type: "character" } as never;
    const send = (
        context: Record<string, unknown>,
        options: Parameters<Module["runServerJob"]>[2] = {},
        kind = "send" as const,
    ) => commands.runServerJob(ref, { kind, label: "send", context }, options);

    it.each([
        { name: "job error", terminal: failed, expected: [{ kind: "error", text: "boom" }] },
        {
            name: "skipped hooks and missed callbacks",
            terminal: {
                ...done,
                skipped: [
                    { name: "editoutput" },
                    { name: "editoutput" },
                    { name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } },
                ],
                missed: [{ name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } }],
            },
            expected: [{ kind: "notice", text: "hooks skipped: editoutput output callback missed" }],
        },
        {
            name: "stopped elsewhere notice",
            terminal: {
                type: "error",
                epoch: EPOCH,
                reason: "aborted",
                abortedBy: "other",
                status: 499,
                message: "aborted",
            },
            expected: [{ kind: "notice", text: "stopped elsewhere" }],
        },
    ] satisfies { name: string; terminal: GenerationTerminalEvent; expected: SendReport[] }[])(
        "collects its own $name without showing it on the host",
        async ({ terminal, expected }) => {
            const reports: SendReport[] = [];
            stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
            const run = send({}, { reports });
            await whenAttached(1);
            endWith(follows()[0], terminal);
            const result = await run;
            expect(result).toMatchObject({ outcome: "started", terminal });
            expect(result).not.toHaveProperty("reportShownElsewhere");
            expect(reports).toEqual(expected);
            expect(stubs.alertError).not.toHaveBeenCalled();
            expect(stubs.alertJobError).not.toHaveBeenCalled();
            expect(stubs.alertToast).not.toHaveBeenCalled();
        },
    );

    it("collects a lost follow as an error while leaving the request uncertain", async () => {
        const reports: SendReport[] = [];
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        stubs.read.mockResolvedValue(status);
        const run = send({}, { reports });
        for (let attach = 0; attach < 5; attach++) {
            await whenAttached(attach + 1);
            follows()[attach].end(null);
        }
        expect(await run).toMatchObject({ outcome: "started", terminal: "lost", requestUncertain: true });
        expect(reports).toEqual([{ kind: "error", text: "job lost" }]);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
    });

    it("collects admission refusal text from a discarded save and a server refusal without alerting", async () => {
        const reports: SendReport[] = [];
        stubs.flush.mockResolvedValueOnce({ discarded: ["chats/c/k"], refused: [] });
        expect(await send({}, { reports })).toMatchObject({ outcome: "refused", requestUncertain: false });
        expect(stubs.create).not.toHaveBeenCalled();
        expect(reports).toEqual([{ kind: "error", text: "discarded: send" }]);
        reports.length = 0;
        stubs.create.mockRejectedValueOnce(
            new ResourceRequestError(503, "The server is not accepting generations now"),
        );
        expect(await send({}, { reports })).toMatchObject({ outcome: "refused", requestUncertain: false });
        expect(reports).toEqual([{ kind: "error", text: "The server is not accepting generations now" }]);
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
    });

    it("collects a blocked flush even when the save layer already showed its generation notice", async () => {
        const reports: SendReport[] = [];
        stubs.notices.mockReturnValueOnce(0).mockReturnValue(1);
        stubs.flush.mockRejectedValueOnce(new BlockedError([ref]));
        expect(await send({}, { reports })).toMatchObject({
            outcome: "refused",
            blockedChats: [ref],
            requestUncertain: false,
        });
        expect(reports).toEqual([{ kind: "error", text: "generating" }]);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("omits preferred handoff for a host create while preserving this tab's preference", async () => {
        const { preferHandoff } = await import("../network/handoff");
        preferHandoff.set(true);
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        const run = send({}, { noHandoffPreference: true, reports: [] });
        await whenAttached(1);
        expect(stubs.create.mock.calls[0][0]).not.toHaveProperty("handoff");
        expect(get(preferHandoff)).toBe(true);
        endWith(follows()[0], done);
        expect(await run).toMatchObject({ outcome: "started", terminal: done });
    });

    it("marks another follow's displayed error without marking its done, stop or caller-owned lore stop", async () => {
        for (const [terminal, shown, loreStopCaller] of [
            [failed, true, false],
            [done, false, false],
            [{ type: "error", epoch: EPOCH, reason: "aborted", status: 499, message: "aborted" }, false, false],
            [loreBudgetTerminal(EPOCH), false, true],
        ] as const) {
            stubs.alertJobError.mockClear();
            const reports: SendReport[] = [];
            stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
            const prior = send({ stopOverLoreBudget: loreStopCaller });
            await whenAttached(follows().length + 1);
            stubs.create.mockResolvedValueOnce({ outcome: "replayed", jobId: "j", owned: true, status });
            const run = send({}, { reports });
            await drainContinuations();
            endWith(follows().at(-1)!, terminal);
            const owner = await prior;
            expect(owner).toMatchObject({ outcome: "started", terminal });
            expect(owner.loreStopFollow === true).toBe(loreStopCaller);
            const result = await run;
            expect(result).toMatchObject({ outcome: "replayed", terminal });
            expect(result).not.toHaveProperty("loreStopFollow");
            if (shown) {
                expect(result).toHaveProperty("reportShownElsewhere", true);
                expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", failed);
            } else {
                expect(result).not.toHaveProperty("reportShownElsewhere");
                expect(stubs.alertJobError).not.toHaveBeenCalled();
            }
            expect(reports).toEqual([]);
        }
    });

    it("keeps handoff attribution, maintenance restoration and gone-job recovery notices on the host", async () => {
        const reports: SendReport[] = [];
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = send({}, { reports });
        await whenAttached(1);
        follows()[0].onEvent({ type: "handoff", epoch: EPOCH, owner: "other" });
        expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("taken by another device");
        const maintenance: GenerationTerminalEvent = {
            type: "error",
            epoch: EPOCH,
            reason: "maintenance",
            status: 503,
            message: "The server is under maintenance",
        };
        endWith(follows()[0], maintenance);
        await run;
        await drainContinuations();
        expect(stubs.restored).toHaveBeenCalledTimes(1);
        expect(stubs.alertJobError).toHaveBeenCalledWith("j", maintenance, expect.any(Number));
        expect(reports).toEqual([]);
        stubs.alertToast.mockClear();
        stubs.alertJobError.mockClear();
        stubs.read.mockResolvedValue(null);
        const gone = send({}, { reports });
        await whenAttached(2);
        follows()[1].end(null);
        expect(await gone).toMatchObject({ terminal: "lost" });
        expect(stubs.alertToast).toHaveBeenCalledExactlyOnceWith("ended away");
        expect(stubs.alertJobError).not.toHaveBeenCalled();
        expect(reports).toEqual([]);
    });

    const oocEnd: Extract<GenerationTerminalEvent, { type: "error" }> = {
        type: "error",
        epoch: EPOCH,
        code: "oocMemoryAhead",
        message: "Memory moved past the OOC anchor",
        status: 500,
        reason: "failed",
    };
    const oocPreview = () =>
        commands.runServerJob(ref, {
            kind: "preview",
            label: "send",
            context: { oocExchangeId: "exchange" },
            callerErrorCodes: ["oocMemoryAhead"],
        });

    it.each(["started", "replayed"] as const)(
        "hands a registered OOC error to the caller of its own %s preview without a global alert",
        async (outcome) => {
            stubs.create.mockResolvedValueOnce(
                outcome === "started"
                    ? { outcome: "created", jobId: "j" }
                    : { outcome: "replayed", jobId: "j", owned: true, status },
            );
            const run = oocPreview();
            await whenAttached(1);
            expect(stubs.create.mock.calls[0][0]).toMatchObject({
                kind: "preview",
                context: { oocExchangeId: "exchange" },
            });
            endWith(follows()[0], oocEnd);
            expect(await run).toEqual({ outcome, terminal: oocEnd, requestUncertain: false });
            expect(stubs.alertJobError).not.toHaveBeenCalled();
            expect(stubs.alertError).not.toHaveBeenCalled();
        },
    );

    it("still alerts for an OOC error the preview caller did not register", async () => {
        const terminal: GenerationTerminalEvent = { ...oocEnd, code: "oocAnchorGone" };
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        const run = oocPreview();
        await whenAttached(1);
        endWith(follows()[0], terminal);
        expect(await run).toMatchObject({ outcome: "started", terminal });
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", terminal);
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("keeps an earlier follow's OOC error alert when a caller joins with that code", async () => {
        const earlier = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        const run = oocPreview();
        await drainContinuations();
        expect(follows()).toHaveLength(1);
        endWith(follows()[0], oocEnd);
        expect(await earlier).toEqual(oocEnd);
        const result = await run;
        expect(result).toMatchObject({ outcome: "started", terminal: oocEnd, reportShownElsewhere: true });
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", oocEnd);
    });

    it("keeps a busy job's OOC error alert instead of assigning it to the refused preview", async () => {
        stubs.create.mockRejectedValueOnce(new BusyError("j"));
        stubs.read.mockResolvedValueOnce(status);
        const run = oocPreview();
        await whenAttached(1);
        endWith(follows()[0], oocEnd);
        const result = await run;
        expect(result).toMatchObject({ outcome: "followed", terminal: oocEnd, reportShownElsewhere: true });
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", oocEnd);
    });

    it("alerts for an OOC error when a saved job is resumed after reload", async () => {
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        const boot = commands.resumeServerJobs();
        await whenAttached(1);
        endWith(follows()[0], oocEnd);
        await boot;
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", oocEnd);
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it.each(["started", "replayed"] as const)(
        "hands a lore budget end to the waiting caller of a %s job without an ordinary alert",
        async (outcome) => {
            const terminal = loreBudgetTerminal(EPOCH);
            stubs.create.mockResolvedValueOnce(
                outcome === "started"
                    ? { outcome: "created" as const, jobId: "j" }
                    : {
                          outcome: "replayed",
                          jobId: "j",
                          owned: true,
                          status,
                      },
            );
            const run = send({ stopOverLoreBudget: true });
            await whenAttached(1);
            endWith(follows()[0], terminal);
            expect(await run).toMatchObject({ outcome, terminal, loreStopFollow: true });
            expect(stubs.alertJobError).not.toHaveBeenCalled();
            expect(stubs.alertError).not.toHaveBeenCalled();
        },
    );

    it("alerts for a lore budget end resumed at boot without a waiting caller", async () => {
        const terminal = loreBudgetTerminal(EPOCH);
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        const boot = commands.resumeServerJobs();
        await whenAttached(1);
        endWith(follows()[0], terminal);
        await boot;
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", terminal);
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("keeps an existing follow's ordinary alert when a requesting call joins it", async () => {
        const terminal = loreBudgetTerminal(EPOCH);
        const existing = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        const run = send({ stopOverLoreBudget: true });
        await drainContinuations();
        endWith(follows()[0], terminal);
        expect(await existing).toEqual(terminal);
        expect(await run).not.toHaveProperty("loreStopFollow");
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", terminal);
    });

    it("alerts for another action's followed job and returns no lore stop ownership", async () => {
        const terminal = loreBudgetTerminal(EPOCH);
        stubs.create.mockRejectedValueOnce(new BusyError("j"));
        stubs.read.mockResolvedValueOnce(status);
        const run = send({ stopOverLoreBudget: true });
        await whenAttached(1);
        endWith(follows()[0], terminal);
        const result = await run;
        expect(result).toMatchObject({ outcome: "followed", terminal });
        expect(result).not.toHaveProperty("loreStopFollow");
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", terminal);
    });

    it("alerts for an unparseable lore payload even when its caller asked for a stop", async () => {
        const terminal = {
            ...loreBudgetTerminal(EPOCH),
            lore: { budget: "invalid" },
        } as unknown as GenerationTerminalEvent;
        stubs.create.mockResolvedValueOnce({ outcome: "created", jobId: "j" });
        const run = send({ stopOverLoreBudget: true });
        await whenAttached(1);
        endWith(follows()[0], terminal);
        const result = await run;
        expect(result.terminal).toEqual(terminal);
        expect(stubs.alertJobError).toHaveBeenCalledExactlyOnceWith("j", terminal);
    });

    it.each([
        { refusal: "maintenance", message: "The server is not accepting generations now" },
        { refusal: "shutdown", message: "The server is shutting down" },
        { refusal: "busy", message: "generating" },
        { refusal: "binding", message: "cannot send\nPrompt preset: deleted" },
        { refusal: "orphaned override", message: "overrides lost their entries\nLost entry\n\ndelete or move them" },
    ])(
        "keeps an uncertain $refusal refusal and its own alert without following another job",
        async ({ refusal, message }) => {
            const { GenerationCreateError } = await import("../network/generationJobs");
            const cause =
                refusal === "busy"
                    ? new BusyError("busy-job")
                    : refusal === "binding"
                      ? new BindingRefusedError("chatBindingIncomplete", [{ field: "promptPresetId", reason: "gone" }])
                      : refusal === "orphaned override"
                        ? new LoreOverrideOrphanedError([{ id: "lost", name: "Lost entry" }])
                        : new ResourceRequestError(503, message);
            stubs.create.mockRejectedValueOnce(new GenerationCreateError(cause, true));
            // Even if the busy job is this tab's, this request must stay an ambiguous refusal.
            stubs.read.mockResolvedValue({ ...status, jobId: "busy-job" });
            const onStart = vi.fn();
            const result = await send({ input: "same text" }, { onStart });
            expect(result).toEqual({
                outcome: "refused",
                terminal: null,
                requestUncertain: true,
                ...(refusal === "busy" ? { blockedChats: [ref] } : {}),
            });
            expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith(message);
            expect(stubs.read).not.toHaveBeenCalled();
            expect(follows()).toHaveLength(0);
            expect(onStart).not.toHaveBeenCalled();
        },
    );

    it("follows a running replay once and calls onStart once after a lost create answer", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const instances = await installJobChatInstanceSource();
        const transport = await vi.importActual<Transport>("../network/generationJobs");
        const { NO_GENERATION_HOOKS } = await import("../../../shared/jobs.ts");
        const auth = await import("../storage/serverAuth");
        const post = vi
            .spyOn(auth, "authFetch")
            .mockRejectedValueOnce(new TypeError("answer lost"))
            .mockResolvedValueOnce(Response.json({ jobId: "j", replayed: true, owned: true, status }));
        stubs.create.mockImplementation((body, options) =>
            transport.createGenerationJob({ ...body, hooks: NO_GENERATION_HOOKS }, options),
        );
        const onStart = vi.fn();
        try {
            const run = commands.runServerJob(
                ref,
                {
                    kind: "send",
                    label: "send",
                    requestId: "send-request",
                    context: { input: "hello", userMessageId: "user-one" },
                },
                { onStart },
            );
            await vi.advanceTimersByTimeAsync(0);
            expect(post).toHaveBeenCalledTimes(1);
            expect(onStart).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            expect(post).toHaveBeenCalledTimes(2);
            expect(post.mock.calls[1][1]!.body).toBe(post.mock.calls[0][1]!.body);
            expect(JSON.parse(String(post.mock.calls[1][1]!.body)).requestId).toBe("send-request");
            expect(follows()).toHaveLength(1);
            expect(onStart).toHaveBeenCalledTimes(1);
            expect(instances.bind).toHaveBeenCalledExactlyOnceWith("j");
            expect(instances.jobs.has("j")).toBe(true);
            endWith(follows()[0], done);
            expect(await run).toEqual({ outcome: "replayed", terminal: done, requestUncertain: false });
            expect(follows()).toHaveLength(1);
            expect(onStart).toHaveBeenCalledTimes(1);
        } finally {
            transport.releaseGenerationJob("j");
            vi.useRealTimers();
        }
    });

    it("settles a replay without a terminal only after a successful chat read and no running job", async () => {
        for (const current of [false, true]) {
            stubs.create.mockResolvedValueOnce({ outcome: "replayed", jobId: "j", owned: true, status: null });
            stubs.refresh.mockResolvedValueOnce(true).mockResolvedValueOnce(current);
            expect(await send({})).toEqual({ outcome: "replayed", terminal: null, requestUncertain: !current });
            expect(stubs.refresh).toHaveBeenCalledTimes(2);
            stubs.refresh.mockClear();
        }
        stubs.create.mockResolvedValueOnce({ outcome: "replayed", jobId: "j", owned: false, status, cancelled: true });
        expect(await send({})).toEqual({ outcome: "replayed", terminal: null, requestUncertain: true });
        expect(stubs.refresh).toHaveBeenCalledTimes(2);
        expect(follows()).toHaveLength(0);
    });

    it("returns an owned replay terminal even when subsequent chat reads fail, and refuses a foreign running replay", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const terminal: GenerationTerminalEvent = { ...done, result: ["kept preview"] };
            stubs.create.mockResolvedValueOnce({
                outcome: "replayed",
                jobId: "j",
                owned: true,
                status: kept(terminal),
            });
            stubs.refresh.mockResolvedValueOnce(true).mockRejectedValue(new Error("chat read offline"));
            stubs.read.mockRejectedValue(new Error("status read offline"));
            const onStart = vi.fn();
            const result = await send({ input: "hello" }, { onStart });
            expect(result).toEqual({ outcome: "replayed", terminal, requestUncertain: false });
            expect(stubs.apply).toHaveBeenCalledWith("j", ref, terminal);
            expect(stubs.refresh).toHaveBeenCalledTimes(2);
            expect(follows()).toHaveLength(0);
            expect(onStart).not.toHaveBeenCalled();
            stubs.load.mockResolvedValue({});
            stubs.refresh.mockResolvedValue(true);
            window.dispatchEvent(new Event("online"));
            await vi.advanceTimersByTimeAsync(0);
            stubs.create.mockResolvedValueOnce({
                outcome: "replayed",
                jobId: "foreign",
                owned: false,
                status: { ...status, jobId: "foreign" },
            });
            expect(await send({ input: "hello" }, { onStart })).toMatchObject({
                outcome: "refused",
                terminal: null,
                blockedChats: [ref],
            });
            expect(follows()).toHaveLength(0);
            expect(onStart).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("blocks send, button, and trigger jobs for refused targets or orders while allowing healthy chats", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const { language } = await import("src/lang");
            const refusals = [
                { kind: "chat", chaId: "c", chatId: "k", key: "chats\u0000c\u0000k", reason: "invalid chat" },
                { kind: "order", chaId: "c", key: "chatOrder\u0000c", reason: "invalid order" },
            ] satisfies ReturnType<typeof stubs.refused>;
            // An unexpected create answers immediately, so a missing guard fails without waiting
            // for a job terminal that a refused caller should never need.
            stubs.create.mockRejectedValue(new ResourceRequestError(400, "unexpected job creation"));
            for (const item of refusals) {
                const key = item.kind === "chat" ? "chats/c/k" : "chats/c";
                for (const source of ["inventory", "flush"] as const) {
                    stubs.refused.mockReturnValue(source === "inventory" ? [item] : []);
                    stubs.flush.mockResolvedValue({ discarded: [], refused: source === "flush" ? [key] : [] });
                    stubs.alertError.mockClear();
                    expect(await send({ input: "hi" })).toEqual({
                        outcome: "refused",
                        terminal: null,
                        requestUncertain: false,
                    });
                    expect(await commands.runServerButton(char, "go", ref)).toBe("refused");
                    expect(await commands.runServerManualTrigger(char, "greet", ref)).toBe("refused");
                    expect(stubs.create).not.toHaveBeenCalled();
                    expect(stubs.alertError.mock.calls).toEqual([
                        [language.serverJob.refusedDraft],
                        [language.serverJob.refusedDraft],
                        [language.serverJob.refusedDraft],
                    ]);
                }
            }

            stubs.alertError.mockClear();
            for (const item of refusals) {
                // A sibling chat is healthy despite k's refusal; an order refusal belongs only
                // to its character, even when another character uses the same chat id.
                const healthy = item.kind === "chat" ? { chaId: "c", chatId: "j" } : { chaId: "other", chatId: "k" };
                stubs.refused.mockReturnValue([item]);
                stubs.flush.mockResolvedValue({
                    discarded: [],
                    refused: [item.kind === "chat" ? "chats/c/k" : "chats/c"],
                });
                stubs.create.mockReset().mockResolvedValue({ outcome: "created", jobId: `job-${item.kind}` });
                stubs.follows.length = 0;
                const run = commands.runServerJob(healthy, {
                    kind: "send",
                    label: "send",
                    context: { input: "hi" },
                });
                await whenAttached(1);
                expect(follows()).toHaveLength(1);
                expect(stubs.create).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        context: expect.objectContaining({ characterId: healthy.chaId, chatId: healthy.chatId }),
                    }),
                    { signal: undefined, requestUncertain: undefined },
                );
                endWith(follows()[0], done);
                expect(await run).toEqual({ outcome: "started", terminal: done, requestUncertain: false });
            }
            expect(stubs.alertError).not.toHaveBeenCalled();
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });

    it("posts the kind with the caller's context fields and no command, and reports `started` with the terminal", async () => {
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = send({ input: "hi", userMessageId: "u1", continueMessageId: "m9" });
        await whenAttached(1);
        const body = stubs.create.mock.calls[0][0] as {
            kind: string;
            command?: unknown;
            context: Record<string, unknown>;
        };
        expect(body.kind).toBe("send");
        expect("command" in body).toBe(false);
        expect(body.context).toMatchObject({
            characterId: "c",
            chatId: "k",
            presetId: "preset",
            modelPresetId: "preset",
            personaId: "selected",
            input: "hi",
            userMessageId: "u1",
            continueMessageId: "m9",
            chatRevision: "e:1:1",
        });
        expect(body.context).not.toHaveProperty("mode");
        endWith(follows()[0], done);
        expect(await run).toEqual({ outcome: "started", terminal: done, requestUncertain: false });
        expect(stubs.abort).not.toHaveBeenCalled();
    });

    it("takes a plugin call's captured ids as the identity instead of the binding, once the chat's binding is complete", async () => {
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = send(
            { input: "" },
            { identity: { presetId: "plug-preset", modelPresetId: "plug-model", personaId: "plug-persona" } },
        );
        await whenAttached(1);
        const body = stubs.create.mock.calls[0][0] as { context: Record<string, unknown> };
        expect(body.context).toMatchObject({
            presetId: "plug-preset",
            modelPresetId: "plug-model",
            personaId: "plug-persona",
        });
        expect(body.context).not.toHaveProperty("selectedPersonaId");
        endWith(follows()[0], done);
        await run;
    });

    // The send guard: a chat whose binding is not complete runs nothing, before the flush and the
    // create, never on the tab's selection; the server's 409s are shown the same way.
    it("refuses a chat whose binding is not complete before the flush, listing each problem, and never falls back to the selection", async () => {
        stubs.entry.mockReturnValue({ bindedPersona: "nope", bindingReview: true });
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(
            await send(
                { input: "hi" },
                { identity: { presetId: "preset", modelPresetId: "preset", personaId: "selected" } },
            ),
        ).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(await commands.runServerButton(char, "go", ref)).toBe("refused");
        expect(await commands.runServerManualTrigger(char, "greet", ref, { triggerId: "t" })).toBe("refused");
        expect(stubs.flush).not.toHaveBeenCalled();
        expect(stubs.create).not.toHaveBeenCalled();
        expect(follows()).toHaveLength(0);
        expect(stubs.alertError).toHaveBeenCalledTimes(4);
        expect(stubs.alertError.mock.calls[0][0]).toBe(
            [
                "cannot send",
                "Model preset: not set",
                "Prompt preset: not set",
                "Persona: deleted",
                "needs a confirmation",
            ].join("\n"),
        );
        // A chat that is not listed: refused with the header alone (no fields to list).
        stubs.entry.mockReturnValue(undefined);
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.alertError).toHaveBeenLastCalledWith("cannot send");
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it("shows the server's 409 binding refusals: a mismatch reads the chat again and asks to send again, an incomplete binding lists its problems", async () => {
        stubs.create.mockRejectedValueOnce(new BindingRefusedError("chatBindingMismatch"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.loadChat).toHaveBeenCalledTimes(1);
        expect(stubs.loadChat).toHaveBeenCalledWith(ref);
        expect(stubs.alertError).toHaveBeenLastCalledWith("binding changed");
        stubs.create.mockRejectedValueOnce(
            new BindingRefusedError("chatBindingIncomplete", [{ field: "promptPresetId", reason: "gone" }]),
        );
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.loadChat).toHaveBeenCalledTimes(1);
        expect(stubs.alertError).toHaveBeenLastCalledWith("cannot send\nPrompt preset: deleted");
        expect(follows()).toHaveLength(0);
        expect(stubs.alertError).toHaveBeenCalledTimes(2);
        // A failed re-read is logged, not shown twice.
        stubs.loadChat.mockRejectedValueOnce(new Error("offline"));
        stubs.create.mockRejectedValueOnce(new BindingRefusedError("chatBindingMismatch"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.alertError).toHaveBeenCalledTimes(3);
    });

    it.each(["chatTrashed", "groupArchived"] as const)(
        "localizes a %s refusal and retains uncertainty from any earlier unanswered create",
        async (code) => {
            const { language } = await import("src/lang");
            const { GenerationCreateError } = await import("../network/generationJobs");
            for (const requestUncertain of [false, true]) {
                const error = new ResourceRequestError(409, code);
                stubs.create.mockRejectedValueOnce(requestUncertain ? new GenerationCreateError(error, true) : error);
                expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain });
                expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith(language.serverJob[code]);
                stubs.alertError.mockClear();
            }
        },
    );

    it("refuses a send with the deleted-version message when admission returns CharacterVersionGoneError", async () => {
        const { CharacterVersionGoneError } = await import("../network/generationJobs");
        const { language } = await import("src/lang");
        stubs.create.mockRejectedValueOnce(new CharacterVersionGoneError("v1"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith(language.characterVersions.gone);
        expect(follows()).toHaveLength(0);
    });

    it("reports refused for orphaned lore overrides and alerts once with localized text naming every entry", async () => {
        const entries = [
            { id: "deleted-title", name: "Lost title" },
            { id: "deleted-key", name: "Lost key" },
            { id: "deleted-off", name: "deleted-off" },
        ];
        stubs.create.mockRejectedValueOnce(new LoreOverrideOrphanedError(entries));
        const onStart = vi.fn();

        expect(await send({ input: "hi" }, { onStart })).toEqual({
            outcome: "refused",
            terminal: null,
            requestUncertain: false,
        });
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
        const [message] = stubs.alertError.mock.calls[0];
        expect(message).toContain("overrides lost their entries");
        expect(message).toContain("delete or move them");
        for (const name of ["Lost title", "Lost key", "deleted-off"]) {
            expect(message).toContain(name);
        }
        expect(onStart).not.toHaveBeenCalled();
        expect(follows()).toHaveLength(0);
    });

    it.each([
        { answer: "a directly answered create", uncertain: false },
        { answer: "a retry after an unanswered create", uncertain: true },
    ])(
        "shows the localized memory rebuild refusal for $answer with requestUncertain=$uncertain",
        async ({ uncertain }) => {
            const { GenerationCreateError } = await import("../network/generationJobs");
            const refusal = new ResourceRequestError(409, "memoryRebuilding");
            stubs.create.mockRejectedValueOnce(uncertain ? new GenerationCreateError(refusal, true) : refusal);
            const onStart = vi.fn();

            expect(await send({ input: "hi" }, { onStart })).toEqual({
                outcome: "refused",
                terminal: null,
                requestUncertain: uncertain,
            });
            expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith("memory rebuilding");
            expect(onStart).not.toHaveBeenCalled();
            expect(follows()).toHaveLength(0);
        },
    );

    it("keeps an earlier uncertainty through a stale or binding-mismatch refusal and shows the refusal's own text", async () => {
        // Another creator of the request id (a remote host) may still admit it: this refusal must not release the id.
        const { GenerationCreateError, GenerationStaleError } = await import("../network/generationJobs");
        const kept = { outcome: "refused", terminal: null, requestUncertain: true };
        stubs.create.mockRejectedValueOnce(new GenerationCreateError(new GenerationStaleError(), true));
        expect(await send({ input: "hi" })).toEqual(kept);
        expect(stubs.alertError).toHaveBeenLastCalledWith("The chat changed on the server; reload it and send again");
        stubs.create.mockRejectedValueOnce(
            new GenerationCreateError(new BindingRefusedError("chatBindingMismatch"), true),
        );
        expect(await send({ input: "hi" })).toEqual(kept);
        expect(stubs.loadChat).toHaveBeenCalledExactlyOnceWith(ref);
        expect(stubs.alertError).toHaveBeenLastCalledWith("binding changed");
        expect(stubs.alertError).toHaveBeenCalledTimes(2);
        expect(follows()).toHaveLength(0);
    });

    it("reports `unknown` for a create request without an answer and `refused` for an answered refusal, alerting once each", async () => {
        const { GenerationCreateError, GenerationStaleError } = await import("../network/generationJobs");
        const uncertain = { outcome: "unknown", terminal: null, requestUncertain: true };
        const definite = { outcome: "refused", terminal: null, requestUncertain: false };
        // The transport's retries ended with no answer (or an answer the registry did not give).
        stubs.create.mockRejectedValueOnce(
            new GenerationCreateError(new ResourceRequestError(0, "fetch failed"), true),
        );
        expect(await send({ input: "hi" })).toEqual(uncertain);
        stubs.create.mockRejectedValueOnce(
            new GenerationCreateError(new ResourceRequestError(429, "Too many requests"), true),
        );
        expect(await send({ input: "hi" })).toEqual(uncertain);
        stubs.create.mockRejectedValueOnce(new TypeError("fetch failed"));
        expect(await send({ input: "hi" })).toEqual(uncertain);
        stubs.create.mockRejectedValueOnce(new ResourceRequestError(0, "The network is unreachable"));
        expect(await send({ input: "hi" })).toEqual(uncertain);
        stubs.create.mockRejectedValueOnce(new ResourceRequestError(400, "context.userMessageId must be an id"));
        expect(await send({ input: "hi" })).toEqual(definite);
        stubs.create.mockRejectedValueOnce(new ResourceRequestError(409, "stale"));
        expect(await send({ input: "hi" })).toEqual(definite);
        // The registry's stale refusal and the restore's 412 are answers too: nothing ran.
        stubs.create.mockRejectedValueOnce(new GenerationStaleError());
        expect(await send({ input: "hi" })).toEqual(definite);
        stubs.create.mockRejectedValueOnce(new ResourceEpochMismatchError("other"));
        expect(await send({ input: "hi" })).toEqual(definite);
        expect(follows()).toHaveLength(0);
        expect(stubs.alertError.mock.calls.map((call) => String(call[0]))).toEqual([
            "job lost",
            "job lost",
            "fetch failed",
            "The network is unreachable",
            "context.userMessageId must be an id",
            "stale",
            "The chat changed on the server; reload it and send again",
            "The server data was replaced by a restore",
        ]);
    });

    it("aborts the job it started when the signal fires, and one created as the signal fired as soon as it exists; a create answered by its cancel is not aborted again", async () => {
        const stopped: GenerationTerminalEvent = {
            type: "error",
            epoch: EPOCH,
            message: "stopped",
            status: 499,
            reason: "aborted",
        };
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const controller = new AbortController();
        const run = send({ input: "hi" }, { signal: controller.signal });
        await whenAttached(1);
        // The transport gets the signal: it cancels a dispatched create by its request id.
        expect(stubs.create).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ signal: controller.signal }),
        );
        expect(follows()[0]?.jobId).toBe("j");
        controller.abort();
        expect(stubs.abort).toHaveBeenCalledWith("j");
        endWith(follows()[0], stopped);
        expect((await run).outcome).toBe("started");

        // A job the create answered as the signal fired is aborted once it exists.
        const lateCreate = holdCreate();
        const during = new AbortController();
        const late = send({ input: "hi" }, { signal: during.signal });
        await lateCreate.started;
        during.abort();
        lateCreate.resolve({ outcome: "created", jobId: "j2" });
        await whenAttached(2);
        expect(stubs.abort).toHaveBeenLastCalledWith("j2");
        endWith(follows()[1], stopped);
        expect((await late).outcome).toBe("started");

        // The transport's cancel found this request's own job and aborted it: followed as a replay to
        // its terminal, without onStart and without a second abort.
        stubs.abort.mockClear();
        const onStart = vi.fn();
        const replayCreate = holdCreate();
        const cancelling = new AbortController();
        const replayed = send({ input: "hi" }, { signal: cancelling.signal, onStart });
        await replayCreate.started;
        cancelling.abort();
        replayCreate.resolve({
            outcome: "replayed",
            jobId: "j3",
            owned: true,
            status: { ...status, jobId: "j3" },
            cancelled: true,
        });
        await whenAttached(3);
        expect(follows()[2]?.jobId).toBe("j3");
        endWith(follows()[2], stopped);
        expect(await replayed).toEqual({ outcome: "replayed", terminal: stopped, requestUncertain: false });
        expect(onStart).not.toHaveBeenCalled();
        expect(stubs.abort).not.toHaveBeenCalled();

        // The cancel answered before any job existed: nothing ran, and nothing is followed or aborted.
        const cancelledCreate = holdCreate();
        const before = new AbortController();
        const none = send({ input: "hi" }, { signal: before.signal, onStart });
        await cancelledCreate.started;
        before.abort();
        cancelledCreate.resolve({ outcome: "cancelled" });
        expect(await none).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(follows()).toHaveLength(3);
        expect(onStart).not.toHaveBeenCalled();
        expect(stubs.abort).not.toHaveBeenCalled();
    });

    it("aborts this tab's busy job it follows instead, reporting `followed` without onStart", async () => {
        stubs.create.mockRejectedValueOnce(new BusyError("mine"));
        stubs.read.mockResolvedValueOnce(status);
        const onStart = vi.fn();
        const controller = new AbortController();
        const run = send({ input: "hi" }, { signal: controller.signal, onStart });
        await whenAttached(1);
        expect(follows()[0]?.jobId).toBe("mine");
        controller.abort();
        expect(stubs.abort).toHaveBeenCalledWith("mine");
        endWith(follows()[0], done);
        expect(await run).toEqual({ outcome: "followed", terminal: done, requestUncertain: false });
        expect(onStart).not.toHaveBeenCalled();
    });

    it("posts nothing for a signal already aborted when the flush ends", async () => {
        const controller = new AbortController();
        stubs.flush.mockImplementationOnce(async () => {
            controller.abort();
            return { discarded: [], refused: [] };
        });
        expect(await send({ input: "hi" }, { signal: controller.signal })).toEqual({
            outcome: "refused",
            terminal: null,
            requestUncertain: false,
        });
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.abort).not.toHaveBeenCalled();
    });

    // A flush refused because a change waits for a generation (another tab's job) is reported as
    // `chatGenerating`, not as a save error, and only once with the adapter's.
    it("shows chatGenerating for a flush refused for a generation unless the adapter's recovery showed it during the flush, and posts nothing", async () => {
        // Refused at once (no recovery during this flush): the send shows the notice itself.
        // The chats the flush waited on are passed on (a reroll restores its replies unless its own chat waits).
        const other = { chaId: "c2", chatId: "k2" };
        stubs.flush.mockRejectedValueOnce(new BlockedError([other]));
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [other],
            requestUncertain: false,
        });
        expect(stubs.alertError.mock.calls).toEqual([["generating"]]);
        // The flush's conflict recovery showed it (the count moved during the flush): no second alert.
        let count = 0;
        stubs.notices.mockImplementation(() => count);
        stubs.flush.mockImplementationOnce(async () => {
            count += 1;
            throw new BlockedError();
        });
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [],
            requestUncertain: false,
        });
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
        // Another explicit send in the same episode (the adapter does not show it again): feedback again.
        stubs.flush.mockRejectedValueOnce(new BlockedError());
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [],
            requestUncertain: false,
        });
        expect(stubs.alertError.mock.calls).toEqual([["generating"], ["generating"]]);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(follows()).toHaveLength(0);
    });

    it("keeps a plain Error with the generation text, and any other flush error, on the save-error path", async () => {
        stubs.flush.mockRejectedValueOnce(
            new Error("A character is still being generated; try again when it finishes"),
        );
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        stubs.flush.mockRejectedValueOnce(new Error("offline"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.alertError.mock.calls.map((call) => String(call[0]))).toEqual([
            "save failed: A character is still being generated; try again when it finishes",
            "save failed: offline",
        ]);
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it("shows a send's refusals as `language.serverJob` entries, the error's text in their `{0}` taken literally", async () => {
        stubs.flush.mockResolvedValueOnce({ discarded: ["x"], refused: [] });
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        stubs.flush.mockRejectedValueOnce(new Error("quota $& {0} $1"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        stubs.refresh.mockRejectedValueOnce(new Error("offline $'"));
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        stubs.held.mockReturnValueOnce(null);
        expect(await send({ input: "hi" })).toEqual({ outcome: "refused", terminal: null, requestUncertain: false });
        expect(stubs.alertError.mock.calls.map((call) => String(call[0]))).toEqual([
            "discarded: send",
            "save failed: quota $& {0} $1",
            "load failed: offline $'",
            "not saved",
        ]);
        expect(stubs.create).not.toHaveBeenCalled();
    });

    it("reads the notice count before the flush: a count moved before this send started does not hide its notice", async () => {
        let count = 3;
        stubs.notices.mockImplementation(() => count);
        stubs.flush.mockRejectedValueOnce(new BlockedError());
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [],
            requestUncertain: false,
        });
        expect(stubs.alertError.mock.calls).toEqual([["generating"]]);
        count = 4;
        stubs.flush.mockRejectedValueOnce(new BlockedError());
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [],
            requestUncertain: false,
        });
        expect(stubs.alertError.mock.calls).toEqual([["generating"], ["generating"]]);
    });

    it("still reports another tab's busy job at the create as chatGenerating after a successful flush, naming the target as blocked", async () => {
        stubs.create.mockRejectedValueOnce(new BusyError("theirs"));
        stubs.read.mockResolvedValueOnce(null);
        // Its job may hold no lock this tab knows of yet: a reroll must not restore into the chat.
        expect(await send({ input: "hi" })).toEqual({
            outcome: "refused",
            terminal: null,
            blockedChats: [ref],
            requestUncertain: false,
        });
        expect(stubs.alertError.mock.calls).toEqual([["generating"]]);
        expect(follows()).toHaveLength(0);
    });
});

describe("chat instance bindings", () => {
    const request = { kind: "send", label: "send", requestId: "request" } as const;

    it("waits before the flush and sends the persona and presets captured before the wait", async () => {
        const source = await installJobChatInstanceSource();
        const gate = deferred();
        source.ensure.mockReturnValue({ wait: gate.promise, bind: source.bind });
        stubs.entry.mockReturnValue({ ...BOUND, bindedPersona: "bound" });
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = commands.runServerJob(ref, request);
        await drainContinuations();
        expect(source.ensure.mock.calls.map(([target]) => target)).toEqual([ref]);
        expect(stubs.flush).not.toHaveBeenCalled();
        stubs.entry.mockReturnValue({ ...BOUND, promptPresetId: "other-preset", modelPresetId: "other-preset" });
        gate.resolve();
        await whenAttached(1);
        expect(stubs.flush).toHaveBeenCalledOnce();
        expect(stubs.create.mock.calls[0][0].context).toMatchObject({
            personaId: "bound",
            presetId: "preset",
            modelPresetId: "preset",
        });
        endWith(follows()[0], done);
        await run;
    });

    it("stops a waiting send and leaves no binding after either stop or a refused save", async () => {
        const source = await installJobChatInstanceSource();
        const stop = new AbortController();
        source.ensure.mockImplementationOnce((_ref, signal) => ({
            bind: source.bind,
            wait: new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true })),
        }));
        const stopped = vi.fn();
        void commands.runServerJob(ref, request, { signal: stop.signal }).then(stopped);
        expect(source.ensure).toHaveBeenCalledOnce();
        stop.abort();
        await drainContinuations();
        expect(stopped).toHaveBeenCalledWith(expect.objectContaining({ outcome: "refused" }));
        expect(stubs.flush).not.toHaveBeenCalled();
        stubs.flush.mockResolvedValueOnce({ discarded: ["write"], refused: [] });
        expect(await commands.runServerJob(ref, request)).toMatchObject({ outcome: "refused" });
        expect(stubs.create).not.toHaveBeenCalled();
        expect(source.bind).not.toHaveBeenCalled();
    });

    it("keeps the created job bound across socket replacement until its late listener replay finishes", async () => {
        const source = await installJobChatInstanceSource();
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        stubs.read.mockResolvedValue(status);
        stubs.held.mockReturnValue(`${EPOCH}:1:2`);
        const replay = deferred();
        stubs.replay.mockReturnValueOnce(replay.promise);
        const run = commands.runServerJob(ref, request);
        await whenAttached(1);
        expect(source.jobs.has("j")).toBe(true);
        follows()[0].resume();
        await whenAttached(2);
        expect(source.jobs.has("j")).toBe(true);
        const terminal = {
            ...done,
            revision: `${EPOCH}:1:2`,
            skipped: [{ name: "chatOutput", payload: { messageId: "reply", speakerId: "c" } }],
        } satisfies GenerationTerminalEvent;
        endWith(follows()[1], terminal);
        await drainContinuations();
        expect(stubs.replay).toHaveBeenCalledExactlyOnceWith(ref, terminal, "j");
        expect(source.jobs.has("j")).toBe(true);
        replay.resolve();
        await run;
        expect(source.jobs.has("j")).toBe(false);
    });

    it("leaves earlier, foreign and cancelled replay jobs unbound", async () => {
        const source = await installJobChatInstanceSource();
        const replay = { outcome: "replayed", jobId: "j", owned: true, status } as const;
        for (const [answer, uncertain] of [
            [replay, true],
            [{ ...replay, owned: false }, false],
            [{ ...replay, cancelled: true }, false],
        ] as const) {
            stubs.create.mockResolvedValueOnce(answer);
            const run = commands.runServerJob(ref, { ...request, requestUncertain: uncertain });
            await drainContinuations();
            if (answer.owned) endWith(follows().at(-1)!, done);
            expect((await run).outcome).toBe(answer.owned ? "replayed" : "refused");
            expect(source.bind).not.toHaveBeenCalled();
        }
        expect(source.ensure).toHaveBeenCalledTimes(3);
    });

    it("follows a resumed job and a worker takeover without binding either", async () => {
        const source = await installJobChatInstanceSource();
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        const resume = commands.resumeServerJobs();
        await whenAttached(1);
        endWith(follows()[0], done);
        await resume;
        const worker = commands.followJobToEnd("taken", ref, undefined, { ticket: "ticket" });
        await whenAttached(2);
        follows()[1].onEvent({ type: "handoff", epoch: EPOCH, owner: "self" });
        endWith(follows()[1], done);
        await worker;
        expect(source.ensure).not.toHaveBeenCalled();
        expect(source.bind).not.toHaveBeenCalled();
    });
});

// The job's chat is pinned from the start and loaded after the flush, before the job is created (a
// failed load alerts and runs nothing); a followed job's chat is pinned once it is known and loaded
// before the follow attaches (retried like a status read; a load that keeps failing makes the job
// lost); the follow-ups take their own pin. Every exit releases the pin once.
describe("the job's chat", () => {
    const char = { chaId: "c", type: "character" } as never;
    /** Whether every pin taken so far was released exactly once. */
    const pinsBalanced = () =>
        stubs.pin.mock.results.every((result) => (result.value as ReturnType<typeof vi.fn>).mock.calls.length === 1);
    const order = (fn: { mock: { invocationCallOrder: number[] } }, index = 0) => fn.mock.invocationCallOrder[index];

    it("keeps a boot-discovered chat loading and stoppable across a failed read and retry, then clears loading before attaching", async () => {
        const reading = deferred();
        const first = deferred<unknown>();
        const retrying = deferred();
        const retry = deferred();
        stubs.saved.mockReturnValue(["j"]);
        stubs.read.mockResolvedValue(status);
        stubs.load.mockImplementationOnce(() => {
            reading.resolve();
            return first.promise.then(() => {
                throw new Error("offline");
            });
        });
        stubs.sleep.mockImplementationOnce(() => {
            retrying.resolve();
            return retry.promise;
        });
        const boot = commands.resumeServerJobs();
        await reading.promise;
        expect([...get(commands.loadingJobChats)]).toEqual([["j", "c\u0000k"]]);
        expect(commands.followedJobsOf(get(commands.followedJobs), ref)).toEqual(["j"]);
        // This is the same cancellation entrypoint the participant Stop uses during the load.
        await (await import("../network/generationJobs")).abortGenerationJob("j");
        expect(stubs.abort).toHaveBeenCalledExactlyOnceWith("j");
        first.resolve(undefined);
        await retrying.promise;
        expect([...get(commands.loadingJobChats)]).toEqual([["j", "c\u0000k"]]);
        retry.resolve();
        await whenAttached(1);
        expect(get(commands.loadingJobChats).size).toBe(0);
        expect(commands.followedJobsOf(get(commands.followedJobs), ref)).toEqual(["j"]);
        endWith(follows()[0], done);
        await boot;
        // An authoritative replay never starts a load or leaves a loading marker behind.
        stubs.load.mockClear();
        expect(await commands.followJobToEnd("replay", ref, kept(done))).toEqual(done);
        expect(stubs.load).not.toHaveBeenCalled();
        expect(get(commands.loadingJobChats).size).toBe(0);
    });

    it.each(["gone", "rejected"] as const)(
        "clears a discovered chat's loading marker after %s reads",
        async (outcome) => {
            const reading = deferred();
            const answer = deferred();
            stubs.read.mockResolvedValue(status);
            stubs.load.mockImplementation(async () => {
                reading.resolve();
                await answer.promise;
                if (outcome === "rejected") throw new Error("offline");
                return undefined;
            });
            const end = commands.followJobToEnd("j");
            await reading.promise;
            expect([...get(commands.loadingJobChats)]).toEqual([["j", "c\u0000k"]]);
            answer.resolve();
            expect(await end).toBe("lost");
            expect(stubs.load).toHaveBeenCalledTimes(outcome === "gone" ? 1 : 5);
            expect(get(commands.loadingJobChats).size).toBe(0);
            expect(get(commands.followedJobs).size).toBe(0);
        },
    );

    it("clears only the settled job's loading marker when two jobs share a chat and another chat loads", async () => {
        const answers = [deferred<unknown>(), deferred<unknown>(), deferred<unknown>()];
        const started = [deferred(), deferred(), deferred()];
        for (let i = 0; i < answers.length; i++)
            stubs.load.mockImplementationOnce(() => {
                started[i].resolve();
                return answers[i].promise;
            });
        const other = { chaId: "c", chatId: "other" };
        const ends = [
            commands.followJobToEnd("old", ref),
            commands.followJobToEnd("new", ref),
            commands.followJobToEnd("other", other),
        ];
        await Promise.all(started.map((gate) => gate.promise));
        expect([...get(commands.loadingJobChats)]).toEqual([
            ["old", "c\u0000k"],
            ["new", "c\u0000k"],
            ["other", "c\u0000other"],
        ]);
        answers[0].resolve({});
        await whenAttached(1);
        expect([...get(commands.loadingJobChats)]).toEqual([
            ["new", "c\u0000k"],
            ["other", "c\u0000other"],
        ]);
        endWith(follows()[0], done);
        await ends[0];
        answers[2].resolve({});
        await whenAttached(2);
        expect([...get(commands.loadingJobChats)]).toEqual([["new", "c\u0000k"]]);
        endWith(follows()[1], done);
        await ends[2];
        answers[1].resolve({});
        await whenAttached(3);
        endWith(follows()[2], done);
        await ends[1];
        expect(get(commands.loadingJobChats).size).toBe(0);
    });

    it("pins the target before the flush, loads it after the flush and before the create, holds the pin while the job runs, and releases it once on every exit", async () => {
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "j" });
        const run = commands.runServerButton(char, "go", ref);
        await whenAttached(1);
        expect(stubs.pin).toHaveBeenCalledWith(ref);
        expect(order(stubs.pin)).toBeLessThan(order(stubs.flush));
        expect(stubs.load).toHaveBeenCalledWith(ref);
        expect(order(stubs.load)).toBeGreaterThan(order(stubs.flush));
        expect(order(stubs.load)).toBeLessThan(order(stubs.create));
        // Held while the job runs (the runner's pin and the follow's).
        expect(pinsBalanced()).toBe(false);
        endWith(follows()[0], done);
        await run;
        expect(pinsBalanced()).toBe(true);

        // A failed load: alerted, nothing created, the pin released.
        stubs.load.mockRejectedValueOnce(new Error("offline"));
        await commands.runServerButton(char, "go", ref);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        expect(stubs.alertError).toHaveBeenLastCalledWith("load failed: offline");
        expect(pinsBalanced()).toBe(true);
        // A refused flush and a target that is not listed: nothing created, the pin released.
        stubs.flush.mockRejectedValueOnce(new Error("offline"));
        await commands.runServerButton(char, "go", ref);
        stubs.load.mockResolvedValueOnce(undefined);
        await commands.runServerButton(char, "go", ref);
        expect(stubs.create).toHaveBeenCalledTimes(1);
        expect(stubs.pin).toHaveBeenCalledTimes(5);
        expect(pinsBalanced()).toBe(true);
    });

    it("followJobToEnd loads the job's chat before attaching, retrying a failed load; a load that keeps failing, or a chat that is not listed, detaches the job as lost", async () => {
        stubs.load.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
        const end = commands.followJobToEnd("j", ref);
        await whenAttached(1);
        expect(stubs.load).toHaveBeenCalledTimes(2);
        expect(follows()).toHaveLength(1);
        // Pinned before the load, loaded before the attach.
        expect(order(stubs.pin)).toBeLessThan(order(stubs.load));
        endWith(follows()[0], done);
        expect(await end).toEqual(done);
        expect(stubs.release).not.toHaveBeenCalled();
        expect(pinsBalanced()).toBe(true);

        stubs.load.mockReset().mockRejectedValue(new Error("offline"));
        stubs.sleep.mockClear();
        expect(await commands.followJobToEnd("j2", ref)).toBe("lost");
        expect(stubs.load).toHaveBeenCalledTimes(5);
        expect(sleeps()).toEqual([1000, 2000, 4000, 8000]);
        expect(follows()).toHaveLength(1);
        expect(stubs.detach).toHaveBeenCalledWith("j2");
        expect(stubs.release).not.toHaveBeenCalledWith("j2");
        expect(stubs.alertError).toHaveBeenCalledTimes(1);
        expect(stubs.alertError.mock.calls[0][0]).toBe("job lost");
        expect(pinsBalanced()).toBe(true);

        stubs.load.mockReset().mockResolvedValue(undefined);
        expect(await commands.followJobToEnd("j3", ref)).toBe("lost");
        expect(stubs.load).toHaveBeenCalledTimes(1);
        expect(stubs.detach).toHaveBeenCalledWith("j3");
        expect(stubs.release).not.toHaveBeenCalledWith("j3");
        expect(pinsBalanced()).toBe(true);
    });

    it("a job discovered at boot pins its chat once the status names it, and releases the pin at the end", async () => {
        stubs.read.mockResolvedValue(status);
        const end = commands.followJobToEnd("j");
        await whenAttached(1);
        expect(stubs.pin).toHaveBeenCalledTimes(1);
        expect(stubs.pin).toHaveBeenCalledWith({ chaId: "c", chatId: "k" });
        expect(order(stubs.read)).toBeLessThan(order(stubs.pin));
        expect(stubs.load).toHaveBeenCalledWith({ chaId: "c", chatId: "k" });
        endWith(follows()[0], done);
        await end;
        expect(stubs.pin).toHaveBeenCalledTimes(1);
        expect(pinsBalanced()).toBe(true);
    });
});

describe("local sends with plugins off on this device", () => {
    beforeEach(async () => {
        const { addCharacter } = await import("../storage/characterStore.svelte");
        addCharacter({ chaId: ref.chaId, type: "character", name: "C" });
        const { settings } = await import("../storage/settingsViews.svelte");
        const { pluginFixture } = await import("../plugins/tests/pluginsMock");
        settings.plugins = [pluginFixture("notes", { displayName: "Reading Notes" }), pluginFixture("search")];
        const { setPluginOffHere } = await import("../plugins/devicePlugins");
        await setPluginOffHere("notes", true);
        await setPluginOffHere("search", true);
        stubs.create.mockRejectedValue(new Error("unexpected job creation"));
    });

    it.each([
        ["send", {}],
        ["continue", { continue: true }],
        ["reroll", { rerollMessageId: "reply" }],
    ] as const)("refuses %s before creating a job and explains both ways to send", async (_kind, action) => {
        const { sendChatOnServer } = await import("./serverGeneration");
        const result = await sendChatOnServer({ target: ref, ...action });
        expect(result).toEqual({
            ok: false,
            outcome: "refused",
            settled: true,
            refusal: "definite",
            requestUncertain: false,
        });
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.alertError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Reading Notes, search"));
    });

    it("reports a refused uncertain send only to its sink, keeping the uncertainty", async () => {
        const { sendChatOnServer } = await import("./serverGeneration");
        const reports: SendReport[] = [];
        const result = await sendChatOnServer({ target: ref, requestId: "uncertain", requestUncertain: true, reports });
        expect(result).toEqual({
            ok: false,
            outcome: "refused",
            settled: false,
            refusal: "ambiguous",
            requestUncertain: true,
        });
        expect(reports).toEqual([
            {
                kind: "error",
                text: expect.stringContaining("Reading Notes, search"),
            },
        ]);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(stubs.alertError).not.toHaveBeenCalled();
        expect(stubs.alertToast).not.toHaveBeenCalled();
        expect(stubs.alertJobError).not.toHaveBeenCalled();
    });

    it.each(["preview", "previewPrompt"] as const)("still creates and returns a %s job", async (kind) => {
        const { sendChatOnServer } = await import("./serverGeneration");
        stubs.create.mockResolvedValue({ outcome: "created", jobId: "preview-job" });
        stubs.attached = () =>
            queueMicrotask(() => endWith(follows().at(-1)!, { ...done, result: ["preview result"] }));
        const result = await sendChatOnServer({ target: ref, [kind]: true });
        expect(stubs.create).toHaveBeenCalledOnce();
        expect(stubs.create.mock.calls[0][0]).toMatchObject({ kind });
        expect(result).toMatchObject({ ok: true, result: ["preview result"] });
        expect(stubs.alertError).not.toHaveBeenCalled();
    });

    it("cancels an aborted uncertain remote request without creating a job or alerting", async () => {
        const { sendChatOnServer } = await import("./serverGeneration");
        const { cancelGenerationRequest } = await import("../network/generationJobs");
        const controller = new AbortController();
        controller.abort();
        const reports: SendReport[] = [];
        const result = await sendChatOnServer({
            target: ref,
            requestId: "stopped-relay",
            requestUncertain: true,
            signal: controller.signal,
            reports,
        });
        expect(cancelGenerationRequest).toHaveBeenCalledExactlyOnceWith("stopped-relay", ref);
        expect(stubs.create).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, settled: true, requestUncertain: false });
        expect(reports).toEqual([]);
        expect(stubs.alertError).not.toHaveBeenCalled();
    });
});
