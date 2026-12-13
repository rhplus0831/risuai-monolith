import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { languageEnglish } from "src/lang/en";
import type { EventFeedFrame } from "../../../shared/events.ts";
import {
    REMOTE_COMMAND_PICKUP_MS,
    type RemoteCommandPostBody,
    type RemoteCommandState,
    type RemoteSendResult,
    type SendReport,
} from "../../../shared/remoteCommands.ts";
import type { ServerSendArg, ServerSendResult } from "../process/serverGeneration";
import { installJobChatInstanceSource } from "../process/tests/jobChatInstanceSource";
import { loreBudgetStopFixture } from "../process/tests/loreBudgetStopFixture";
import { FakeSocket, startTestFeed } from "./tests/eventSocket";

vi.mock("../plugins/plugins.svelte", async () =>
    (await import("../plugins/tests/pluginsMock")).createPluginLoaderMock(),
);

const EPOCH = "11111111-2222-4333-8444-555555555555";
const target = { chaId: "character", chatId: "chat" };
const hostClient = { clientId: "host", name: "Desk", worker: false, host: true };
type SendArg = NonNullable<Parameters<typeof import("../process/index.svelte").sendChat>[1]>;
type Flush = typeof import("../storage/resourceSync.svelte").flushResources;
const stubs = vi.hoisted(() => ({
    fetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    local: vi.fn<typeof import("../process/serverGeneration").sendChatOnServer>(),
    flush: vi.fn<Flush>(),
    refresh: vi.fn<typeof import("../storage/resourceSync.svelte").refreshStaleChat>(),
    prepare: vi.fn<typeof import("../process/serverCommands").prepareServerJob>(),
    read: vi.fn<typeof import("../process/serverCommands").readRecoveringChat>(),
    pin: vi.fn<typeof import("../storage/chatStore.svelte").pinChat>(),
    unpin: vi.fn(),
    error: vi.fn<typeof import("../alert").alertError>(),
    toast: vi.fn<typeof import("../alert").alertToast>(),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: stubs.fetch }),
);
vi.mock("./generationJobs", async () =>
    (await import("./tests/generationJobsMock")).createGenerationJobsMock({ generationClientId: () => "sender" }),
);
vi.mock("../storage/resourceClient", async () =>
    (await import("../storage/tests/resourceClientMock")).createResourceClientMock({
        getResourceEpoch: () => EPOCH,
        listRevisions: async () => ({ epoch: EPOCH, resources: [], chats: [], chatOrders: [] }),
    }),
);
vi.mock("../diagnostics/collector", async () =>
    (await import("../diagnostics/tests/collectorMock")).createCollectorMock(),
);
vi.mock("../storage/chatStore.svelte", async () =>
    (await import("../storage/tests/chatStoreMock")).createChatStoreMock({
        currentChatRef: () => target,
        chatEntry: () => ({
            id: target.chatId,
            name: "Chat",
            fmIndex: -1,
            modelPresetId: "preset",
            promptPresetId: "preset",
            bindedPersona: "persona",
        }),
        ensureChatLoaded: async () => ({ id: target.chatId, name: "Chat", note: "", localLore: [], message: [] }),
        ensureChatWindowLoaded: async () => ({ id: target.chatId, name: "Chat", note: "", localLore: [], message: [] }),
        heldChatRevision: () => "e:1:1",
        pinChat: stubs.pin,
    }),
);
vi.mock("../storage/resourceSync.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../storage/resourceSync.svelte")>();
    return (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        seedResources: actual.seedResources,
        takeBootEventFeedSeed: actual.takeBootEventFeedSeed,
        flushResources: stubs.flush,
        refreshStaleChat: stubs.refresh,
        refusedItems: () => [],
        generatingNoticeCount: () => 0,
    });
});
// Keep the extracted preflight real: the test controls its save/read I/O, not its refusal decision.
vi.mock("../process/serverCommands", async () =>
    (await import("../process/tests/serverCommandsMock")).createServerCommandsMock({
        prepareServerJob: stubs.prepare,
        readRecoveringChat: stubs.read,
    }),
);
vi.mock("../process/serverGeneration", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../process/serverGeneration")>()),
    sendChatOnServer: stubs.local,
}));
vi.mock("../alert", async () =>
    (await import("../tests/alertMock")).createAlertMock({ alertError: stubs.error, alertToast: stubs.toast }),
);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

const success: RemoteSendResult = {
    ok: true,
    outcome: "started",
    settled: true,
    requestUncertain: false,
    blockedChats: [],
    reports: [],
};
const noJob: ServerSendResult = {
    ok: false,
    outcome: "refused",
    settled: true,
    requestUncertain: false,
    refusal: "definite",
};
const unsettled: ServerSendResult = { ok: false, outcome: "unknown", settled: false, requestUncertain: true };
const endSuccess = { outcome: "started" as const, settled: true, requestUncertain: false, blockedChats: [] };
const endRefused = { outcome: "refused" as const, settled: true, requestUncertain: false, blockedChats: [] };
const endUncertain = { outcome: "unknown" as const, settled: false, requestUncertain: true, blockedChats: [] };
const input = {
    target,
    input: "reviewed input",
    inputOriginal: "  original\ninput  ",
    userMessageId: "message",
    requestId: "request",
    continue: false,
    stopOverLoreBudget: true,
} satisfies ServerSendArg;
const state = (value: RemoteCommandState, result?: RemoteSendResult) => ({
    state: value,
    attempted: value !== "queued",
    attempt: 1,
    stopRequested: false,
    ...(result ? { result } : {}),
});
type Answer = () => Response | Promise<Response>;
let postAnswer: Answer;
let statusAnswer: Answer;
let cancelAnswer: Answer;
let remote: typeof import("./remoteSend");
let handoff: typeof import("./handoff");
let host: typeof import("./remoteHost");
let sendChat: typeof import("../process/index.svelte").sendChat;

// Drain dynamic module loads and ready continuations without advancing a production deadline.
async function drain() {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
}
function start(extra: SendArg = {}) {
    const onEnd = vi.fn<NonNullable<SendArg["onEnd"]>>();
    const onServerRefused = vi.fn<NonNullable<SendArg["onServerRefused"]>>();
    const promise = sendChat(-1, { ...input, ...extra, onEnd, onServerRefused });
    return { promise, onEnd, onServerRefused };
}
type Sending = ReturnType<typeof start>;
async function ended(
    sending: Sending,
    ok: boolean,
    end: Parameters<NonNullable<SendArg["onEnd"]>>[0],
    refused?: boolean,
) {
    await drain();
    // Check the callback before awaiting: a broken waiter fails here, never on a real timeout.
    expect(sending.onEnd).toHaveBeenCalledExactlyOnceWith(end);
    if (refused === undefined) expect(sending.onServerRefused).not.toHaveBeenCalled();
    else expect(sending.onServerRefused).toHaveBeenCalledExactlyOnceWith(refused);
    expect(await sending.promise).toBe(ok);
}
function posts(): RemoteCommandPostBody[] {
    return stubs.fetch.mock.calls
        .filter(([url]) => url === "/api/remote-commands")
        .map(([, init]) => JSON.parse(String(init?.body)) as RemoteCommandPostBody);
}
function statusReads() {
    return stubs.fetch.mock.calls.filter(([url]) => String(url).includes("/status?"));
}
function frame(value: Extract<EventFeedFrame, { type: "remoteCommandState" }>["state"], requestId = input.requestId) {
    remote.receiveRemoteCommandState({ type: "remoteCommandState", epoch: EPOCH, commandId: requestId, state: value });
}
function clearCalls() {
    vi.clearAllMocks();
}
function silent() {
    expect(stubs.error).not.toHaveBeenCalled();
    expect(stubs.toast).not.toHaveBeenCalled();
}

beforeAll(async () => {
    await Promise.all([import("../process/index.svelte"), import("../storage/tests/installFlatDatabase")]);
    await vi.importActual("src/ts/process/serverCommands");
});
beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(0);
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    stubs.local.mockReset().mockResolvedValue(success);
    stubs.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
    stubs.refresh.mockReset().mockResolvedValue(true);
    stubs.read.mockReset().mockResolvedValue(true);
    stubs.pin.mockReset().mockImplementation(() => stubs.unpin);
    postAnswer = () => Response.json(state("queued"));
    statusAnswer = () => Response.json(state("running"));
    cancelAnswer = () => Response.json({ state: "cancelled", attempt: 1, stopRequested: true });
    stubs.fetch.mockReset().mockImplementation(async (url, init) => {
        expect(init?.headers).toMatchObject({ "x-resource-epoch": EPOCH });
        if (url === "/api/remote-commands") {
            expect(init?.method).toBe("POST");
            return postAnswer();
        }
        if (String(url).endsWith("/cancel")) {
            expect(init?.method).toBe("POST");
            return cancelAnswer();
        }
        expect(url).toMatch(/^\/api\/remote-commands\/[^/]+\/status\?clientId=sender$/);
        expect(init?.method).toBe("GET");
        return statusAnswer();
    });
    const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
    installFlatDatabase({
        botPresets: [{ id: "preset", name: "Preset" }],
        personas: [{ id: "persona", name: "Persona", personaPrompt: "", icon: "", note: "" }],
    });
    // Load before exercising timers; bind the real preflight to this reset's record stores.
    const commands = await vi.importActual<typeof import("../process/serverCommands")>("src/ts/process/serverCommands");
    stubs.prepare.mockReset().mockImplementation(commands.prepareServerJob);
    ({ sendChat } = await import("../process/index.svelte"));
    remote = await import("./remoteSend");
    handoff = await import("./handoff");
    host = await import("./remoteHost");
    host.hostMode.set(false);
    remote.remoteSend.set(true);
    remote.remoteSendHost.set(hostClient.name);
    remote.remoteSendFallback.set(true);
    handoff.replaceConnectedClients([hostClient]);
});
afterEach(async () => {
    await drain();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("saves and refreshes the pinned chat before posting an eligible send with its original ids and input", async () => {
    const instances = await installJobChatInstanceSource();
    const flush = deferred<Awaited<ReturnType<Flush>>>();
    const refresh = deferred<boolean>();
    stubs.flush.mockReturnValueOnce(flush.promise);
    stubs.refresh.mockReturnValueOnce(refresh.promise);
    const sending = start();
    await drain();
    expect(stubs.pin).toHaveBeenCalledExactlyOnceWith(target);
    expect(stubs.flush).toHaveBeenCalledTimes(1);
    expect(posts()).toEqual([]);
    expect(stubs.refresh).not.toHaveBeenCalled();
    flush.resolve({ discarded: [], refused: [] });
    await drain();
    expect(stubs.refresh).toHaveBeenCalledExactlyOnceWith(target);
    expect(posts()).toEqual([]);
    refresh.resolve(true);
    await drain();
    expect(posts()).toEqual([
        {
            clientId: "sender",
            target: "host",
            commandId: "request",
            command: {
                type: "send",
                ...target,
                input: "reviewed input",
                inputOriginal: "  original\ninput  ",
                userMessageId: "message",
                requestId: "request",
                stopOverLoreBudget: true,
            },
        },
    ]);
    expect(sending.onEnd).not.toHaveBeenCalled();
    expect(stubs.unpin).not.toHaveBeenCalled();
    statusAnswer = () => Response.json(state("done", success));
    frame("done");
    await ended(sending, true, endSuccess);
    expect(instances.ensure).not.toHaveBeenCalled();
    expect(stubs.local).not.toHaveBeenCalled();
    expect(stubs.unpin).toHaveBeenCalledTimes(1);
});

it("refuses a discarded or refused write without posting or falling back", async () => {
    for (const flushed of [
        { discarded: ["settings/main"], refused: [] },
        { discarded: [], refused: ["chats/character/chat"] },
    ]) {
        clearCalls();
        stubs.flush.mockResolvedValueOnce(flushed);
        await ended(start(), false, endRefused, false);
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();
        expect(stubs.error).toHaveBeenCalledTimes(1);
        expect(stubs.unpin).toHaveBeenCalledTimes(1);
    }
});

it("routes caller-owned empty Sends, Continue and in-place rerolls remotely with their action fields, but keeps id-less actions local", async () => {
    const actions: [SendArg, Record<string, unknown>][] = [
        [{ input: undefined, userMessageId: undefined }, { input: "" }],
        [
            { continue: true, continueMessageId: "last-reply", input: undefined, userMessageId: undefined },
            { input: "", continue: true, continueMessageId: "last-reply" },
        ],
        [{ continue: true }, { input: "reviewed input", userMessageId: "message", continue: true }],
        [
            { rerollMessageId: "reply", input: "", userMessageId: undefined },
            { input: "", rerollMessageId: "reply" },
        ],
        [
            { rerollMessageId: "reply", speakerChaId: "speaker", input: undefined, userMessageId: undefined },
            { input: "", rerollMessageId: "reply", speakerChaId: "speaker" },
        ],
    ];
    postAnswer = () => Response.json(state("done", success));
    for (const [action, fields] of actions) {
        clearCalls();
        expect(remote.remoteSendEligible({ ...input, ...action })).toBe(true);
        await ended(start(action), true, endSuccess);
        expect(posts()).toEqual([
            {
                clientId: "sender",
                target: "host",
                commandId: "request",
                command: {
                    type: "send",
                    ...target,
                    inputOriginal: "  original\ninput  ",
                    requestId: "request",
                    stopOverLoreBudget: true,
                    ...fields,
                },
            },
        ]);
        expect(stubs.local).not.toHaveBeenCalled();

        clearCalls();
        const idless = { ...action, requestId: undefined };
        expect(remote.remoteSendEligible({ ...input, ...idless })).toBe(false);
        await ended(start(idless), true, endSuccess);
        expect(posts()).toEqual([]);
        expect(stubs.local).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...input, ...idless }));
    }
    for (const action of [
        { input: "", userMessageId: undefined, requestId: undefined },
        { continue: true, userMessageId: undefined },
    ]) {
        clearCalls();
        expect(remote.remoteSendEligible({ ...input, ...action })).toBe(false);
        await ended(start(action), true, endSuccess);
        expect(posts()).toEqual([]);
        expect(stubs.local).toHaveBeenCalledTimes(1);
    }
});

it("refuses a second send throughout the remote wait and the fallback, then releases the reservation", async () => {
    const fallback = deferred<ServerSendResult>();
    stubs.local.mockReturnValueOnce(fallback.promise);
    const first = start();
    await drain();
    expect(posts()).toHaveLength(1);
    await ended(start({ requestId: "second" }), false, endRefused, false);
    expect(stubs.local).not.toHaveBeenCalled();
    frame("expired");
    await drain();
    expect(stubs.local).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(input));
    expect(first.onEnd).not.toHaveBeenCalled();
    expect(stubs.unpin).not.toHaveBeenCalled();
    await ended(start({ requestId: "third" }), false, endRefused, false);
    expect(posts()).toHaveLength(1);
    expect(stubs.local).toHaveBeenCalledTimes(1);
    fallback.resolve(success);
    await ended(first, true, endSuccess);
    expect(stubs.unpin).toHaveBeenCalledTimes(1);
    postAnswer = () => Response.json(state("done", success));
    await ended(start({ requestId: "fourth" }), true, endSuccess);
    expect(posts().map(({ commandId }) => commandId)).toEqual(["request", "fourth"]);
});

const remoteSendText = languageEnglish.serverJob.remoteSend;
const definiteAnswers = [
    { label: "an absent host", reason: remoteSendText.reasons.targetUnavailable, answer: "absent" },
    { label: "404 targetUnavailable", reason: remoteSendText.reasons.targetUnavailable, answer: "targetUnavailable" },
    { label: "409 targetFull", reason: remoteSendText.reasons.targetFull, answer: "targetFull" },
    { label: "413", reason: remoteSendText.reasons.tooLarge, answer: "tooLarge" },
    { label: "an expired command", reason: remoteSendText.reasons.expired, answer: "expired" },
    { label: "a host refusal", reason: remoteSendText.reasons.busy, answer: "refused" },
    {
        label: "an unsupported action",
        reason: remoteSendText.reasons.unsupported,
        answer: "unsupported",
    },
] as const;
it.each(definiteAnswers)(
    "falls back for $label, with a notice, only when enabled and the send is unmarked",
    async ({ answer, reason }) => {
        for (const fallback of [false, true])
            for (const marked of [false, true]) {
                clearCalls();
                remote.remoteSendFallback.set(fallback);
                const requestId = `${answer}-${fallback}-${marked}`;
                handoff.replaceConnectedClients(answer === "absent" ? [] : [hostClient]);
                postAnswer = () =>
                    answer === "targetUnavailable"
                        ? Response.json({ error: answer }, { status: 404 })
                        : answer === "targetFull"
                          ? Response.json({ error: answer }, { status: 409 })
                          : answer === "tooLarge"
                            ? Response.json({ error: "bodyTooLarge" }, { status: 413 })
                            : Response.json(state("queued"));
                const sendArg = {
                    requestId,
                    requestUncertain: marked,
                    ...(answer === "unsupported" ? { continue: true } : {}),
                };
                const sending = start(sendArg);
                await drain();
                if (answer === "expired" || answer === "refused" || answer === "unsupported") {
                    const refusedState = answer === "expired" ? "expired" : "refused";
                    const code = answer === "unsupported" ? "unsupported" : "busy";
                    statusAnswer = () =>
                        Response.json({ ...state(refusedState), ...(refusedState === "refused" ? { code } : {}) });
                    remote.receiveRemoteCommandState({
                        type: "remoteCommandState",
                        epoch: EPOCH,
                        commandId: requestId,
                        state: refusedState,
                        ...(refusedState === "refused" ? { code } : {}),
                    });
                }
                if (fallback && !marked) {
                    await ended(sending, true, endSuccess);
                    expect(stubs.local).toHaveBeenCalledExactlyOnceWith(
                        expect.objectContaining({ ...input, ...sendArg, requestUncertain: false }),
                    );
                    expect(stubs.toast).toHaveBeenCalledExactlyOnceWith(
                        `Remote send through Desk: ${reason} Sending from this device instead.`,
                    );
                    expect(stubs.error).not.toHaveBeenCalled();
                } else {
                    await ended(sending, false, { ...endRefused, settled: !marked, requestUncertain: marked }, marked);
                    expect(stubs.local).not.toHaveBeenCalled();
                    expect(stubs.toast).toHaveBeenCalledExactlyOnceWith(
                        `Remote send through Desk: ${reason}${marked ? ` ${remoteSendText.uncertain}` : ""}`,
                    );
                    expect(stubs.error).not.toHaveBeenCalled();
                }
                if (answer !== "absent") {
                    expect(posts()).toHaveLength(1);
                    expect(posts()[0]).toMatchObject({ commandId: requestId, command: { requestId } });
                    expect(posts()[0].uncertain).toBe(marked ? true : undefined);
                } else expect(posts()).toEqual([]);
            }
    },
);

it("shows commandChanged as an error and preserves uncertainty without falling back", async () => {
    for (const fallback of [false, true]) {
        clearCalls();
        remote.remoteSendFallback.set(fallback);
        postAnswer = () => Response.json({ error: "commandChanged" }, { status: 409 });
        await ended(start(), false, { ...endRefused, settled: false, requestUncertain: true }, true);
        expect(stubs.local).not.toHaveBeenCalled();
        expect(stubs.error).toHaveBeenCalledExactlyOnceWith(remoteSendText.commandChanged);
        expect(stubs.toast).not.toHaveBeenCalled();
    }
});

it.each(["uncertain", "forgotten", "unknownCommand", "unanswered post", "unanswered status", "cancelled"] as const)(
    "keeps the send uncertain after %s with either fallback setting",
    async (answer) => {
        for (const fallback of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            postAnswer =
                answer === "unanswered post"
                    ? () => Promise.reject(new Error("offline"))
                    : () => Response.json(state("queued"));
            statusAnswer =
                answer === "unanswered status"
                    ? () => Promise.reject(new Error("offline"))
                    : answer === "unknownCommand"
                      ? () => Response.json({ error: answer }, { status: 404 })
                      : () => Response.json(state(answer === "cancelled" ? "cancelled" : "uncertain"));
            const sending = start();
            await drain();
            if (answer === "forgotten" || answer === "cancelled") {
                frame(answer);
            } else if (answer !== "unanswered post") {
                frame("done");
            }
            if (answer === "unanswered status") {
                await drain();
                expect(sending.onEnd).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(5_000);
                expect(sending.onEnd).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(5_000);
            }
            await ended(sending, false, endUncertain, true);
            expect(stubs.local).not.toHaveBeenCalled();
            expect(stubs.toast).toHaveBeenCalledExactlyOnceWith(
                `Remote send through Desk: ${remoteSendText.uncertain}`,
            );
        }
    },
);

it("ends uncertain without falling back when the relay post body stalls past its deadline", async () => {
    const pendingBody = deferred<unknown>();
    const response = new Response(null, { status: 200 });
    const json = vi.spyOn(response, "json").mockReturnValue(pendingBody.promise);
    postAnswer = () => response;
    const sending = start();
    const settled = vi.fn();
    void sending.promise.then(settled);
    try {
        await drain();
        expect(posts()).toHaveLength(1);
        expect(json).toHaveBeenCalledTimes(1);
        const signal = stubs.fetch.mock.calls.find(([url]) => url === "/api/remote-commands")?.[1]?.signal;
        await vi.advanceTimersByTimeAsync(14_999);
        expect(signal?.aborted).toBe(false);
        expect(settled).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(signal?.aborted).toBe(true);
        await ended(sending, false, endUncertain, true);
        expect(stubs.local).not.toHaveBeenCalled();
    } finally {
        pendingBody.resolve(state("queued"));
        await drain();
    }
});

it("halts on an epoch mismatch without a fallback", async () => {
    const resources = await import("../storage/resourceClient");
    for (const fallback of [false, true]) {
        clearCalls();
        remote.remoteSendFallback.set(fallback);
        postAnswer = () => Response.json({ epoch: "replacement-epoch" }, { status: 412 });
        await ended(start(), false, endRefused, false);
        expect(resources.epochMismatch).toHaveBeenCalledExactlyOnceWith("replacement-epoch");
        expect(stubs.local).not.toHaveBeenCalled();
        silent();
    }
});

it.each(["queued", "delivered", "running", "uncertain"] as const)(
    "waits for a host outcome when the post answers %s even with a result attached",
    async (answer) => {
        for (const fallback of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            postAnswer = () => Response.json(state(answer, success));
            const sending = start();
            await drain();
            expect(posts()).toHaveLength(1);
            expect(sending.onEnd).not.toHaveBeenCalled();
            expect(stubs.read).not.toHaveBeenCalled();
            statusAnswer = () => Response.json(state("done", success));
            frame("done");
            await ended(sending, true, endSuccess);
            expect(stubs.local).not.toHaveBeenCalled();
        }
    },
);

it("ends a re-post answered uncertain after the pickup interval without a new frame", async () => {
    postAnswer = statusAnswer = () => Response.json(state("uncertain"));
    const sending = start({ requestUncertain: true });
    await drain();
    expect(posts()[0]).toMatchObject({ commandId: "request", uncertain: true, command: { requestId: "request" } });
    await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS - 1);
    expect(sending.onEnd).not.toHaveBeenCalled();
    expect(statusReads()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await ended(sending, false, endUncertain, true);
    expect(statusReads()).toHaveLength(1);
    expect(stubs.local).not.toHaveBeenCalled();
});

it("skips status reads for progress frames and reads on same-epoch hello, pickup interval, and done", async () => {
    const sending = start();
    await drain();
    expect(posts()).toHaveLength(1);
    frame("delivered");
    await drain();
    expect(statusReads()).toHaveLength(0);
    frame("running");
    await drain();
    expect(statusReads()).toHaveLength(0);
    remote.reconcileRemoteSends("old-epoch");
    await drain();
    expect(statusReads()).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
        remote.reconcileRemoteSends(EPOCH);
        await drain();
        expect(statusReads()).toHaveLength(1 + i);
    }
    for (let i = 0; i < 2; i++) {
        await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
        expect(statusReads()).toHaveLength(3 + i);
        expect(sending.onEnd).not.toHaveBeenCalled();
    }
    statusAnswer = () => Response.json(state("done", success));
    remote.reconcileRemoteSends(EPOCH);
    await ended(sending, true, endSuccess);
    expect(statusReads()).toHaveLength(5);
    expect(stubs.local).not.toHaveBeenCalled();
});

it("reconciles a waiting send on every feed hello and receives its outcome from a feed frame", async () => {
    const feed = await import("./eventFeed");
    const stopFeed = startTestFeed(feed);
    try {
        await drain();
        const socket = FakeSocket.instances.at(-1)!;
        expect(socket).toBeDefined();
        socket.open();
        const hello = { type: "hello", epoch: EPOCH, clients: [hostClient] };
        socket.frame(hello);
        await drain();
        const sending = start();
        await drain();
        expect(posts()).toHaveLength(1);
        expect(statusReads()).toHaveLength(0);
        for (let i = 1; i <= 2; i++) {
            socket.frame(hello);
            await drain();
            expect(statusReads()).toHaveLength(i);
            expect(sending.onEnd).not.toHaveBeenCalled();
        }
        statusAnswer = () => Response.json(state("done", success));
        socket.frame({ type: "remoteCommandState", epoch: EPOCH, commandId: "request", state: "done" });
        await ended(sending, true, endSuccess);
        expect(statusReads()).toHaveLength(3);
        expect(stubs.local).not.toHaveBeenCalled();
    } finally {
        stopFeed();
        vi.unstubAllGlobals();
    }
});

it("keeps an uncertain frame uncertain when its status read or a later frame says done", async () => {
    const post = deferred<Response>();
    postAnswer = () => post.promise;
    statusAnswer = () => Response.json(state("done", success));
    const sending = start();
    await drain();
    expect(posts()).toHaveLength(1);
    frame("uncertain");
    frame("done");
    post.resolve(Response.json(state("queued")));
    await ended(sending, false, endUncertain, true);
    expect(statusReads()).toHaveLength(1);
    frame("done");
    remote.reconcileRemoteSends(EPOCH);
    await drain();
    expect(sending.onEnd).toHaveBeenCalledTimes(1);
    expect(stubs.read).not.toHaveBeenCalled();
    expect(stubs.local).not.toHaveBeenCalled();
});

it("settles frame-only outcomes directly, backs off polling on a current feed and coalesces done reads", async () => {
    for (const outcome of ["expired", "refused", "forgotten", "cancelled"] as const) {
        clearCalls();
        remote.remoteSendFallback.set(false);
        postAnswer = () => Response.json(state("queued"));
        const sending = start();
        await drain();
        frame(outcome);
        if (outcome === "expired" || outcome === "refused") {
            await ended(sending, false, endRefused, false);
        } else {
            await ended(sending, false, endUncertain, true);
        }
        expect(statusReads()).toHaveLength(0);
    }

    // Coalesces duplicate done frames and backs off polling while the live feed is current.
    clearCalls();
    const feed = await import("./eventFeed");
    const { revisionDigest } = await import("../../../shared/resources.ts");
    const bootListing = { epoch: EPOCH, kinds: {}, chatSummaries: [], chatOrders: [] };
    const sync = await import("../storage/resourceSync.svelte");
    sync.seedResources(bootListing);
    const stopFeed = startTestFeed(feed);
    try {
        expect(sync.takeBootEventFeedSeed()).toBeNull();
        await drain();
        const socket = FakeSocket.instances.at(-1)!;
        socket.open();
        socket.frame({
            type: "hello",
            epoch: EPOCH,
            digest: revisionDigest({ epoch: EPOCH, resources: [], chats: [], chatOrders: [] }),
            streaming: [],
            memoryTasks: [],
            clients: [hostClient],
        });
        await drain();
        expect(feed.liveFeedCurrent()).toBe(true);
        const sending = start();
        await drain();
        const expectPoll = async (delay: number, count: number) => {
            // Keep the feed current without sending command progress, which resets the backoff.
            for (let at = 15_000; at < delay; at += 15_000) setTimeout(() => socket.frame({ type: "ping" }), at);
            await vi.advanceTimersByTimeAsync(delay - 1);
            expect(feed.liveFeedCurrent()).toBe(true);
            expect(statusReads()).toHaveLength(count - 1);
            await vi.advanceTimersByTimeAsync(1);
            expect(statusReads()).toHaveLength(count);
        };
        await expectPoll(60_000, 1);
        await expectPoll(120_000, 2);
        await expectPoll(120_000, 3);
        frame("running");
        await expectPoll(60_000, 4);

        const statusReply = deferred<Response>();
        statusAnswer = () => statusReply.promise;
        frame("done");
        frame("done");
        await drain();
        expect(statusReads()).toHaveLength(5);
        statusReply.resolve(Response.json(state("done", success)));
        await ended(sending, true, endSuccess);
        expect(statusReads()).toHaveLength(5);
    } finally {
        stopFeed();
        vi.unstubAllGlobals();
    }
});

it("reads the chat before showing each error from a failed done", async () => {
    for (const fallback of [false, true]) {
        clearCalls();
        remote.remoteSendFallback.set(fallback);
        const read = deferred<boolean>();
        stubs.read.mockReturnValueOnce(read.promise);
        postAnswer = () =>
            Response.json(
                state("done", {
                    ...success,
                    ok: false,
                    reports: [
                        { kind: "error", text: "Provider failed" },
                        { kind: "error", text: "Hook failed" },
                    ],
                }),
            );
        const sending = start();
        await drain();
        expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
        expect(sending.onEnd).not.toHaveBeenCalled();
        expect(stubs.unpin).not.toHaveBeenCalled();
        expect(stubs.error).not.toHaveBeenCalled();
        read.resolve(true);
        await ended(sending, false, endSuccess);
        expect(stubs.error.mock.calls).toEqual([["Provider failed"], ["Hook failed"]]);
        expect(stubs.local).not.toHaveBeenCalled();
    }
});

it("leaves a failed done unsettled if its chat read cannot be adopted", async () => {
    stubs.read.mockResolvedValue(false);
    postAnswer = () =>
        Response.json(state("done", { ...success, ok: false, reports: [{ kind: "error", text: "Provider failed" }] }));
    await ended(start(), false, { ...endSuccess, settled: false, requestUncertain: true });
    expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
    expect(stubs.error).toHaveBeenCalledExactlyOnceWith("Provider failed");
    expect(stubs.local).not.toHaveBeenCalled();
});

it("skips a recovery read only for a current mirror covering the host's successful job", async () => {
    const feed = await import("./eventFeed");
    const chats = await import("../storage/chatStore.svelte");
    const current = vi.spyOn(feed, "liveFeedCurrent").mockReturnValue(true);
    const held = vi.spyOn(chats, "heldChatRevision").mockReturnValue(`${EPOCH}:7:42`);
    vi.spyOn(chats, "findChat").mockReturnValue({
        id: target.chatId,
        name: "Chat",
        note: "",
        localLore: [],
        message: [],
    });
    const behind = vi.spyOn(chats, "isChatBehind").mockReturnValue(false);
    const window = vi.spyOn(chats, "chatWindow");
    const tail = {
        startIndex: 1,
        totalMessages: 2,
        hasOlder: true,
        hasNewer: false,
        omittedMeta: [],
        memoCount: 0,
        oocCount: 0,
    };
    const chatRevision = `${EPOCH}:7:42`;
    postAnswer = () => Response.json(state("done", { ...success, chatRevision }));
    await ended(start(), true, endSuccess);
    held.mockReturnValue(`${EPOCH}:7:43`);
    window.mockReturnValue(tail);
    await ended(start(), true, endSuccess);
    expect(stubs.read).not.toHaveBeenCalled();
    expect(stubs.unpin).toHaveBeenCalledTimes(2);

    async function checkRecovery() {
        stubs.read.mockClear();
        await ended(start(), true, endSuccess);
        expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
    }
    for (const revision of [`${EPOCH}:7:41`, `${EPOCH}:8:1`, "22222222-2222-4333-8444-555555555555:7:42", "invalid"]) {
        held.mockReturnValue(revision);
        await checkRecovery();
    }
    held.mockReturnValue(chatRevision);
    window.mockReturnValueOnce({ ...tail, hasNewer: true, totalMessages: 3 });
    await checkRecovery();
    vi.spyOn(chats, "chatHydrationHold").mockReturnValueOnce("saving");
    await checkRecovery();
    behind.mockReturnValueOnce(true);
    await checkRecovery();
    current.mockReturnValue(false);
    await checkRecovery();
    current.mockReturnValue(true);
    for (const chatRevision of [undefined, "invalid"]) {
        postAnswer = () => Response.json(state("done", { ...success, chatRevision }));
        await checkRecovery();
    }
});

it("shows successful done notices together and awaits the chat read without making a failed read uncertain", async () => {
    for (const fallback of [false, true])
        for (const adopted of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            const read = deferred<boolean>();
            stubs.read.mockReturnValueOnce(read.promise);
            postAnswer = () =>
                Response.json(
                    state("done", {
                        ...success,
                        reports: [
                            { kind: "notice", text: "Hook skipped" },
                            { kind: "notice", text: "Used cached context" },
                        ],
                    }),
                );
            const sending = start();
            await drain();
            expect(stubs.toast).toHaveBeenCalledExactlyOnceWith("Hook skipped\nUsed cached context");
            expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
            expect(sending.onEnd).not.toHaveBeenCalled();
            read.resolve(adopted);
            await ended(sending, true, endSuccess);
            expect(stubs.error).not.toHaveBeenCalled();
            expect(stubs.local).not.toHaveBeenCalled();
        }
});

it("keeps a done reply with a missing or unrecognized host outcome uncertain without a local retry", async () => {
    remote.remoteSendFallback.set(true);
    for (const outcome of [undefined, "unsupported"]) {
        clearCalls();
        postAnswer = () => Response.json({ ...state("done"), result: { ...success, outcome } });
        await ended(start(), false, endUncertain, true);
        expect(stubs.local).not.toHaveBeenCalled();
        expect(stubs.read).not.toHaveBeenCalled();
    }
});

it("passes a definite refusal inside done to the screen without falling back", async () => {
    for (const fallback of [false, true]) {
        clearCalls();
        remote.remoteSendFallback.set(fallback);
        postAnswer = () =>
            Response.json(
                state("done", {
                    ...success,
                    ...noJob,
                    requestUncertain: false,
                    blockedChats: [target],
                    reports: [{ kind: "error", text: "Write refused" }],
                }),
            );
        await ended(start(), false, { ...endRefused, blockedChats: [target] }, false);
        expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
        expect(stubs.error).toHaveBeenCalledExactlyOnceWith("Write refused");
        expect(stubs.local).not.toHaveBeenCalled();
    }
});

it("passes a lore stop to onEnd without showing an error or falling back", async () => {
    const loreStop = { lore: loreBudgetStopFixture, message: "Activated lorebook entries exceeded the token limit." };
    postAnswer = () =>
        Response.json(
            state("done", {
                ...success,
                ok: false,
                loreStop,
                reportShownElsewhere: true,
                reports: [{ kind: "error", text: loreStop.message }],
            }),
        );
    await ended(start(), false, { ...endSuccess, loreStop, reportShownElsewhere: true });
    expect(stubs.read).toHaveBeenCalledExactlyOnceWith(target);
    expect(stubs.local).not.toHaveBeenCalled();
    silent();
});

it("shows a host's elsewhere report but infers no error from an unreported failed done", async () => {
    for (const elsewhere of [false, true]) {
        clearCalls();
        postAnswer = () =>
            Response.json(
                state("done", { ...success, ok: false, ...(elsewhere ? { reportShownElsewhere: true } : {}) }),
            );
        await ended(start(), false, { ...endSuccess, ...(elsewhere ? { reportShownElsewhere: true as const } : {}) });
        expect(stubs.error.mock.calls).toEqual(elsewhere ? [["The send's error was shown on host Desk."]] : []);
        expect(stubs.local).not.toHaveBeenCalled();
    }
});

it("shows uncertain reports once across retries without settling or accepting a later done", async () => {
    for (const fallback of [false, true]) {
        clearCalls();
        remote.remoteSendFallback.set(fallback);
        const requestId = `reports-${fallback}`;
        const result: RemoteSendResult = {
            ...success,
            ok: false,
            reports: [
                { kind: "notice", text: "Host notice" },
                { kind: "error", text: "Host error" },
            ],
        };
        statusAnswer = () => Response.json(state("uncertain", result));
        const first = start({ requestId });
        await drain();
        frame("uncertain", requestId);
        await ended(first, false, { ...endSuccess, settled: false, requestUncertain: true });
        expect(stubs.error.mock.calls).toEqual([["Host error"]]);
        expect(stubs.toast.mock.calls).toEqual([["Host notice"]]);
        frame("done", requestId);
        await drain();
        expect(first.onEnd).toHaveBeenCalledTimes(1);
        const retry = start({ requestId, requestUncertain: true });
        await drain();
        expect(posts()[1]).toMatchObject({ commandId: requestId, uncertain: true });
        frame("uncertain", requestId);
        await ended(retry, false, { ...endSuccess, settled: false, requestUncertain: true });
        expect(stubs.error.mock.calls).toEqual([["Host error"]]);
        expect(stubs.toast.mock.calls).toEqual([["Host notice"]]);
        expect(stubs.local).not.toHaveBeenCalled();
    }
});

it.each(["cancelled", "stopRequested", "404", "unanswered"] as const)(
    "cancels the relay and generation independently when relay cancel answers %s",
    async (answer) => {
        for (const fallback of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            const relay = deferred<Response>();
            cancelAnswer = () => relay.promise;
            const callerReports: SendReport[] = [];
            let initialReports: SendReport[] | undefined;
            stubs.local.mockImplementationOnce(async (arg) => {
                initialReports = arg.reports?.slice();
                arg.reports?.push({ kind: "error", text: "discarded cancellation report" });
                return noJob;
            });
            const controller = new AbortController();
            const sending = start({ signal: controller.signal, reports: callerReports });
            await drain();
            expect(posts()).toHaveLength(1);
            controller.abort();
            await ended(sending, false, endRefused, false);
            expect(stubs.local).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    ...input,
                    signal: controller.signal,
                    requestUncertain: true,
                    reports: [{ kind: "error", text: "discarded cancellation report" }],
                }),
            );
            expect(stubs.local.mock.calls[0][0].signal?.aborted).toBe(true);
            expect(initialReports).toEqual([]);
            expect(stubs.local.mock.calls[0][0].reports).not.toBe(callerReports);
            expect(stubs.fetch).toHaveBeenCalledWith(
                "/api/remote-commands/request/cancel",
                expect.objectContaining({
                    method: "POST",
                    body: JSON.stringify({ clientId: "sender" }),
                }),
            );
            expect(callerReports).toEqual([]);
            silent();
            if (answer === "unanswered") await vi.advanceTimersByTimeAsync(15_000);
            else
                relay.resolve(
                    Response.json(
                        answer === "404"
                            ? { error: "unknownCommand" }
                            : {
                                  state: answer === "cancelled" ? "cancelled" : "running",
                                  stopRequested: true,
                                  attempt: 1,
                              },
                        { status: answer === "404" ? 404 : 200 },
                    ),
                );
            statusAnswer = () =>
                Response.json(state("done", { ...success, reports: [{ kind: "notice", text: "late host notice" }] }));
            frame("done");
            await drain();
            expect(sending.onEnd).toHaveBeenCalledTimes(1);
            expect(stubs.local).toHaveBeenCalledTimes(1);
            silent();
        }
    },
);

it("waits for the host's closed state after an unsettled generation cancel and suppresses its reports", async () => {
    stubs.local.mockResolvedValue(unsettled);
    const controller = new AbortController();
    const sending = start({ signal: controller.signal });
    await drain();
    controller.abort();
    await drain();
    expect(stubs.local).toHaveBeenCalledTimes(1);
    expect(sending.onEnd).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
    expect(sending.onEnd).not.toHaveBeenCalled();
    statusAnswer = () =>
        Response.json(
            state("done", {
                ...success,
                ok: false,
                reports: [
                    { kind: "notice", text: "Stopped notice" },
                    { kind: "error", text: "Stopped error" },
                ],
            }),
        );
    frame("done");
    await ended(sending, false, endSuccess);
    expect(stubs.local).toHaveBeenCalledTimes(1);
    silent();
});

it("posts nothing when an unmarked send is stopped during preflight", async () => {
    const flush = deferred<Awaited<ReturnType<Flush>>>();
    stubs.flush.mockReturnValueOnce(flush.promise);
    const controller = new AbortController();
    const sending = start({ signal: controller.signal });
    await drain();
    expect(stubs.flush).toHaveBeenCalledTimes(1);
    controller.abort();
    flush.resolve({ discarded: [], refused: [] });
    await ended(sending, false, endRefused, false);
    expect(stubs.fetch).not.toHaveBeenCalled();
    expect(stubs.local).not.toHaveBeenCalled();
    silent();
});

describe("remote sends waiting for a save response", () => {
    const deadline = 30_000;
    let answerSave: () => void;
    let isLocalSend: typeof import("../process/localSends").isLocalSend;

    beforeEach(async () => {
        ({ isLocalSend } = await import("../process/localSends"));
        const flush = deferred<Awaited<ReturnType<Flush>>>();
        stubs.flush.mockReturnValue(flush.promise);
        answerSave = () => flush.resolve({ discarded: [], refused: [] });
    });
    afterEach(async () => {
        answerSave();
        await drain();
    });

    it("releases the send reservation on Stop while the save response is still pending", async () => {
        const controller = new AbortController();
        const sending = start({ signal: controller.signal });
        await drain();
        expect(stubs.flush).toHaveBeenCalledExactlyOnceWith({ deferStatics: true });
        expect(isLocalSend(target)).toBe(true);

        controller.abort();
        await ended(sending, false, endRefused, false);
        expect(isLocalSend(target)).toBe(false);
        expect(stubs.unpin).toHaveBeenCalledOnce();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();
        silent();

        answerSave();
        await drain();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();
    });

    it.each([
        { request: "a fresh request", uncertain: false },
        { request: "an uncertain request", uncertain: true },
    ])("refuses $request at the save deadline and ignores a late save response", async ({ uncertain }) => {
        const reports: SendReport[] = [];
        const sending = start({ requestUncertain: uncertain, reports });
        await drain();
        await vi.advanceTimersByTimeAsync(deadline + 1);
        await ended(sending, false, { ...endRefused, settled: !uncertain, requestUncertain: uncertain }, uncertain);
        expect(reports).toEqual([
            { kind: "error", text: "The send timed out waiting for a save response. Please send again." },
        ]);
        expect(isLocalSend(target)).toBe(false);
        expect(stubs.unpin).toHaveBeenCalledOnce();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();

        answerSave();
        await drain();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();
    });

    it("gives a retry its own deadline while it waits for the same save response", async () => {
        const first = start();
        await drain();
        await vi.advanceTimersByTimeAsync(deadline + 1);
        await ended(first, false, endRefused, false);
        expect(isLocalSend(target)).toBe(false);

        const retry = start({ requestId: "retry" });
        await drain();
        await vi.advanceTimersByTimeAsync(deadline - 1);
        expect(stubs.flush).toHaveBeenCalledTimes(2);
        expect(isLocalSend(target)).toBe(true);
        expect(retry.onEnd).not.toHaveBeenCalled();
        expect(stubs.fetch).not.toHaveBeenCalled();
        expect(stubs.local).not.toHaveBeenCalled();

        postAnswer = () => Response.json(state("done", success));
        answerSave();
        await ended(retry, true, endSuccess);
        expect(posts()).toEqual([
            expect.objectContaining({ commandId: "retry", command: expect.objectContaining({ requestId: "retry" }) }),
        ]);
        expect(isLocalSend(target)).toBe(false);
        expect(stubs.local).not.toHaveBeenCalled();
    });
});

it("cancels the relay and generation when a marked send stops before its post", async () => {
    const flush = deferred<Awaited<ReturnType<Flush>>>();
    stubs.flush.mockReturnValueOnce(flush.promise);
    stubs.local.mockResolvedValue(noJob);
    const controller = new AbortController();
    const sending = start({ signal: controller.signal, requestUncertain: true });
    await drain();
    expect(stubs.flush).toHaveBeenCalledTimes(1);
    controller.abort();
    await drain();
    expect(stubs.fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/remote-commands/request/cancel",
        expect.objectContaining({
            method: "POST",
            body: JSON.stringify({ clientId: "sender" }),
        }),
    );
    expect(stubs.local).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
            requestId: "request",
            signal: controller.signal,
            requestUncertain: true,
            reports: [],
        }),
    );
    flush.resolve({ discarded: [], refused: [] });
    await ended(sending, false, endRefused, false);
    expect(posts()).toEqual([]);
    silent();
});

it("re-posts the same request as uncertain to its original connected host after an uncertain Stop", async () => {
    stubs.local.mockResolvedValue(unsettled);
    const controller = new AbortController();
    const first = start({ signal: controller.signal });
    await drain();
    controller.abort();
    await drain();
    expect(first.onEnd).not.toHaveBeenCalled();
    statusAnswer = () => Promise.reject(new Error("offline"));
    remote.reconcileRemoteSends(EPOCH);
    await ended(first, false, endUncertain, true);
    silent();
    handoff.replaceConnectedClients([
        { ...hostClient, clientId: "newer-host" },
        hostClient,
        { ...hostClient, clientId: "other-host", name: "Other" },
    ]);
    remote.remoteSendHost.set("Other");
    const retry = start({ requestUncertain: true });
    await drain();
    expect(posts()).toHaveLength(2);
    expect(posts()[0]).not.toHaveProperty("uncertain");
    expect(posts()[1]).toEqual({ ...posts()[0], uncertain: true });
    expect(posts()[1]).toMatchObject({ target: "host", commandId: "request", command: { requestId: "request" } });
    statusAnswer = () => Response.json(state("done", success));
    frame("done");
    await ended(retry, true, endSuccess);
    expect(stubs.local).toHaveBeenCalledTimes(1);
});

it("forgets a non-retryable action's host after an uncertain result or a thrown send", async () => {
    const otherHost = { ...hostClient, clientId: "other-host", name: "Other" };
    handoff.replaceConnectedClients([hostClient, otherHost]);
    for (const action of [
        { input: undefined, userMessageId: undefined, rerollMessageId: "reply" },
        { continue: true },
    ]) {
        for (const ending of ["uncertain", "throw"]) {
            clearCalls();
            remote.remoteSendHost.set("Desk");
            const arg = { ...input, ...action };
            if (ending === "throw") {
                postAnswer = () => Response.json(state("done", success));
                stubs.read.mockRejectedValueOnce(new Error("chat read failed"));
                await expect(remote.sendChatRemotely(arg)).rejects.toThrow("chat read failed");
            } else {
                postAnswer = () => Promise.reject(new Error("post answer lost"));
                expect(await remote.sendChatRemotely(arg)).toMatchObject({
                    ok: false,
                    outcome: "unknown",
                    settled: false,
                    requestUncertain: true,
                });
            }
            expect(posts()).toHaveLength(1);
            expect(posts()[0].target).toBe("host");

            // Reusing the id at the adapter boundary exposes whether it retained the old host.
            // The screen itself gives these actions a fresh id on every press.
            remote.remoteSendHost.set("Other");
            postAnswer = () => Response.json(state("done", success));
            expect(await remote.sendChatRemotely(arg)).toMatchObject(endSuccess);
            expect(posts()).toHaveLength(2);
            expect(posts()[1].target).toBe("other-host");
        }
    }
});

it("ends uncertain only after the host has been continuously absent for sixty seconds", async () => {
    const feed = await import("./eventFeed");
    const stopFeed = startTestFeed(feed);
    try {
        await drain();
        const socket = FakeSocket.instances.at(-1)!;
        socket.open();
        socket.frame({ type: "hello", epoch: EPOCH, streaming: [], memoryTasks: [], clients: [hostClient] });
        await drain();
        for (const fallback of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            socket.frame({ type: "clients", clients: [hostClient] });
            const sending = start();
            await drain();
            expect(posts()).toHaveLength(1);
            socket.frame({ type: "clients", clients: [] });
            for (let at = 15_000; at < 60_000; at += 15_000) setTimeout(() => socket.frame({ type: "ping" }), at);
            await vi.advanceTimersByTimeAsync(59_999);
            expect(sending.onEnd).not.toHaveBeenCalled();
            socket.frame({ type: "clients", clients: [hostClient] });
            await vi.advanceTimersByTimeAsync(1);
            expect(sending.onEnd).not.toHaveBeenCalled();
            socket.frame({ type: "clients", clients: [] });
            for (let at = 15_000; at < 60_000; at += 15_000) setTimeout(() => socket.frame({ type: "ping" }), at);
            await vi.advanceTimersByTimeAsync(59_999);
            expect(sending.onEnd).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await ended(sending, false, endUncertain, true);
            expect(stubs.local).not.toHaveBeenCalled();
        }
    } finally {
        stopFeed();
        vi.unstubAllGlobals();
    }
});

it("keeps host, local-only, preview, plugin and id-less sends on the server path", async () => {
    const excluded: [string, SendArg][] = [
        ["localOnly", { localOnly: true }],
        ["preview", { preview: true }],
        ["previewPrompt", { previewPrompt: true }],
        [
            "pluginContext",
            {
                pluginContext: {
                    chatRef: target,
                    presetId: "preset",
                    modelPresetId: "preset",
                    personaId: "persona",
                },
            },
        ],
        ["userMessageId", { userMessageId: undefined }],
        ["requestId", { requestId: undefined }],
        ["host mode", {}],
        ["remote sending off", {}],
    ];
    for (const [label, overrides] of excluded) {
        clearCalls();
        host.hostMode.set(label === "host mode");
        remote.remoteSend.set(label !== "remote sending off");
        await ended(start(overrides), true, endSuccess);
        expect(stubs.local, label).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...input, ...overrides }));
        expect(stubs.fetch, label).not.toHaveBeenCalled();
        expect(stubs.flush, label).not.toHaveBeenCalled();
    }
});

it.each(definiteAnswers)(
    "does not fall back for $label while a plugin is withheld, with either preference",
    async ({ answer, reason }) => {
        const { settings } = await import("../storage/settingsViews.svelte");
        const { pluginFixture } = await import("../plugins/tests/pluginsMock");
        settings.plugins = [pluginFixture("notes")];
        const { setPluginOffHere } = await import("../plugins/devicePlugins");
        await setPluginOffHere("notes", true);
        for (const fallback of [false, true]) {
            clearCalls();
            remote.remoteSendFallback.set(fallback);
            const requestId = `withheld-${answer}-${fallback}`;
            handoff.replaceConnectedClients(answer === "absent" ? [] : [hostClient]);
            postAnswer = () =>
                answer === "targetUnavailable"
                    ? Response.json({ error: answer }, { status: 404 })
                    : answer === "targetFull"
                      ? Response.json({ error: answer }, { status: 409 })
                      : answer === "tooLarge"
                        ? Response.json({ error: "bodyTooLarge" }, { status: 413 })
                        : Response.json(state("queued"));
            const sending = start({ requestId, ...(answer === "unsupported" ? { continue: true } : {}) });
            await drain();
            if (answer === "expired" || answer === "refused" || answer === "unsupported") {
                remote.receiveRemoteCommandState({
                    type: "remoteCommandState",
                    epoch: EPOCH,
                    commandId: requestId,
                    state: answer === "expired" ? "expired" : "refused",
                    ...(answer === "expired" ? {} : { code: answer === "unsupported" ? "unsupported" : "busy" }),
                });
            }
            await ended(sending, false, endRefused, false);
            expect(stubs.local).not.toHaveBeenCalled();
            expect(stubs.toast).toHaveBeenCalledExactlyOnceWith(
                `Remote send through Desk: ${reason} ${languageEnglish.devicePlugins.relayNotSentHere}`,
            );
            expect(stubs.error).not.toHaveBeenCalled();
            expect(localStorage.getItem("risu-remote-send-fallback")).toBe(JSON.stringify(fallback));
        }
    },
);

it("retries transient status poll errors and ignores 404 while the initial post is still in flight", async () => {
    const post = deferred<Response>();
    postAnswer = () => post.promise;
    let statusCalls = 0;
    statusAnswer = () => {
        statusCalls++;
        if (statusCalls === 1) return Response.json({ error: "unknownCommand" }, { status: 404 });
        if (statusCalls === 2) return Promise.reject(new Error("offline"));
        if (statusCalls === 3) return Response.json({ error: "unavailable" }, { status: 503 });
        if (statusCalls === 4) return Response.json(state("running"));
        if (statusCalls === 5) return Response.json({ error: "rate limited" }, { status: 429 });
        return Response.json(state("done", success));
    };
    const sending = start();
    await drain();
    expect(posts()).toHaveLength(1);

    // A hello-triggered status read racing the in-flight POST gets 404 and must not fail the send.
    remote.reconcileRemoteSends(EPOCH);
    await drain();
    expect(statusReads()).toHaveLength(1);
    expect(sending.onEnd).not.toHaveBeenCalled();

    post.resolve(Response.json(state("queued")));
    await drain();

    // Two consecutive transient visible status errors (network error + 503) do not settle as uncertain.
    await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
    expect(statusReads()).toHaveLength(2);
    expect(sending.onEnd).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
    expect(statusReads()).toHaveLength(3);
    expect(sending.onEnd).not.toHaveBeenCalled();

    // A healthy status resets the failure streak; a later transient 429 on `done` retries promptly.
    await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
    expect(statusReads()).toHaveLength(4);
    expect(sending.onEnd).not.toHaveBeenCalled();

    frame("done");
    await drain();
    expect(statusReads()).toHaveLength(5);
    expect(sending.onEnd).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(statusReads()).toHaveLength(6);
    await ended(sending, true, endSuccess);
    silent();
});

it("does not burn status failure retries while hidden and reconciles immediately on return to visible", async () => {
    let visibility: DocumentVisibilityState = "hidden";
    const visSpy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    try {
        statusAnswer = () => Promise.reject(new Error("suspended"));
        const sending = start();
        await drain();
        for (let i = 0; i < 4; i++) {
            await vi.advanceTimersByTimeAsync(REMOTE_COMMAND_PICKUP_MS);
            expect(sending.onEnd).not.toHaveBeenCalled();
        }
        expect(statusReads()).toHaveLength(4);

        statusAnswer = () => Response.json(state("done", success));
        visibility = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
        await ended(sending, true, endSuccess);
        expect(statusReads()).toHaveLength(5);
        silent();
    } finally {
        visSpy.mockRestore();
    }
});

it("does not count sender feed disconnection toward the 60-second host absence timeout", async () => {
    const feed = await import("./eventFeed");
    const stopFeed = startTestFeed(feed);
    try {
        await drain();
        const socket = FakeSocket.instances.at(-1)!;
        socket.open();
        socket.frame({ type: "hello", epoch: EPOCH, streaming: [], memoryTasks: [], clients: [hostClient] });
        await drain();

        const sending = start();
        await drain();
        expect(posts()).toHaveLength(1);

        // Sender's own feed disconnects, wiping connectedClients while feedConnected becomes false.
        socket.close();
        await drain();
        expect(sending.onEnd).not.toHaveBeenCalled();

        // Staying disconnected past HOST_ABSENCE_MS keeps waiting instead of falsely ending uncertain.
        await vi.advanceTimersByTimeAsync(90_000);
        expect(sending.onEnd).not.toHaveBeenCalled();

        // Reconnect hello reconciles and settles the completed command cleanly.
        statusAnswer = () => Response.json(state("done", success));
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(250);
        await drain();
        const reconnected = FakeSocket.instances.at(-1)!;
        reconnected.open();
        reconnected.frame({ type: "hello", epoch: EPOCH, streaming: [], memoryTasks: [], clients: [hostClient] });
        await ended(sending, true, endSuccess);
        silent();
    } finally {
        stopFeed();
        vi.unstubAllGlobals();
    }
});

it("suppresses the uncertain toast when a non-preview foreign generation or chat lock is active", async () => {
    const progress = await import("../process/generationProgress.svelte");
    const chats = await import("../storage/chatStore.svelte");
    const remoteSendText = languageEnglish.serverJob.remoteSend;

    try {
        // Active non-preview foreign generation on this chat suppresses the redundant uncertain toast.
        progress.noteGenerationFrame({
            state: "running",
            jobId: "job-1",
            characterId: target.chaId,
            chatId: target.chatId,
            clientId: hostClient.clientId,
            kind: "send",
            startedAt: 100,
            at: 100,
        });
        postAnswer = () => Promise.reject(new Error("post answer lost"));
        await ended(start(), false, endUncertain, true);
        expect(stubs.local).not.toHaveBeenCalled();
        silent();

        // Preview-only or another chat's foreign job still shows the uncertain toast.
        clearCalls();
        progress.resetGenerationProgress();
        progress.noteGenerationFrame({
            state: "running",
            jobId: "job-preview",
            characterId: target.chaId,
            chatId: target.chatId,
            clientId: hostClient.clientId,
            kind: "preview",
            startedAt: 100,
            at: 100,
        });
        progress.noteGenerationFrame({
            state: "running",
            jobId: "job-other",
            characterId: target.chaId,
            chatId: "other-chat",
            clientId: hostClient.clientId,
            kind: "send",
            startedAt: 100,
            at: 100,
        });
        await ended(start(), false, endUncertain, true);
        expect(stubs.toast).toHaveBeenCalledExactlyOnceWith(`Remote send through Desk: ${remoteSendText.uncertain}`);

        // A server generation write lock on this chat also suppresses the uncertain toast.
        clearCalls();
        progress.resetGenerationProgress();
        vi.mocked(chats.lockedChatKeys).mockReturnValueOnce(new Set([`${target.chaId}\u0000${target.chatId}`]));
        await ended(start(), false, endUncertain, true);
        silent();
    } finally {
        progress.resetGenerationProgress();
    }
});
