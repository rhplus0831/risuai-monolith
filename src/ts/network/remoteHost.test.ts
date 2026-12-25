import { get } from "svelte/store";
import { afterEach, assert, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    MAX_REMOTE_COMMAND_BODY_BYTES,
    type PluginReloadOutcome,
    type RemoteCommandReadAnswer,
    type RemoteCommandStateBody,
} from "../../../shared/remoteCommands.ts";
import type { ServerSendArg } from "../process/serverGeneration";
import type { RisuPlugin } from "../../../shared/plugins.ts";
import { warmModules } from "../storage/tests/mutationStoresHarness";

const EPOCH = "11111111-2222-4333-8444-555555555555";
const target = { chaId: "character", chatId: "chat" };
const savedKey = "risu-remote-host-commands";
type Send = typeof import("../process/index.svelte").sendChat;
const stubs = vi.hoisted(() => ({
    fetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    send: vi.fn<Send>(),
    started: vi.fn<() => Promise<void>>(),
    reloadPlugins: vi.fn<typeof import("../plugins/plugins.svelte").reloadPluginsWhenIdle>(),
    bootOutcome: Promise.resolve<PluginReloadOutcome>("applied"),
    bootRead: vi.fn(),
    flush: vi.fn<typeof import("../storage/resourceSync.svelte").flushResources>(),
    mark: vi.fn<typeof import("../storage/resourceSync.svelte").beginMutationScope>(),
    releaseCompletion: vi.fn<typeof import("./generationJobs").releaseCompletionHold>(),
    epoch: "11111111-2222-4333-8444-555555555555",
    clientId: "host-client",
    busy: vi.fn<typeof import("../plugins/apiV3/v3.svelte").pluginBusy>(),
    instance: vi.fn<typeof import("../plugins/apiV3/v3.svelte").getV3PluginInstance>(),
    activity: new Set<(name: string) => void>(),
    confirm: vi.fn<typeof import("../alert").alertConfirm>(),
    select: vi.fn<typeof import("../alert").alertSelect>(),
    hold: vi.fn<() => () => void>(),
    release: vi.fn(),
    unpin: vi.fn(),
    pin: vi.fn<typeof import("../storage/chatStore.svelte").pinChat>(),
    entry: vi.fn<typeof import("../storage/chatStore.svelte").chatEntry>(),
    selectChat: vi.fn<typeof import("../storage/chatStore.svelte").selectChat>(),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: stubs.fetch }),
);
vi.mock("./generationJobs", async () =>
    (await import("./tests/generationJobsMock")).createGenerationJobsMock({
        generationClientId: () => stubs.clientId,
        holdGenerationPluginWork: stubs.hold,
        releaseCompletionHold: stubs.releaseCompletion,
    }),
);
vi.mock("../storage/resourceClient", async () =>
    (await import("../storage/tests/resourceClientMock")).createResourceClientMock({
        getResourceEpoch: () => stubs.epoch,
    }),
);
vi.mock("../storage/chatStore.svelte", async () =>
    (await import("../storage/tests/chatStoreMock")).createChatStoreMock({
        chatEntry: stubs.entry,
        pinChat: stubs.pin,
        selectChat: stubs.selectChat,
    }),
);
vi.mock("../plugins/plugins.svelte", async () => ({
    ...(await import("../tests/bootMocks")).createBootMock("plugins", {
        pluginsStarted: stubs.started,
        reloadPluginsWhenIdle: stubs.reloadPlugins,
    }),
    ...(await import("../plugins/tests/pluginsMock")).createPluginLoaderMock({ pluginsStarted: stubs.started }),
    get bootPluginLoadOutcome() {
        stubs.bootRead();
        return stubs.bootOutcome;
    },
}));
vi.mock("../storage/resourceSync.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../storage/resourceSync.svelte")>()),
    flushResources: stubs.flush,
    beginMutationScope: stubs.mark,
}));
vi.mock("../plugins/apiV3/v3.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins/apiV3/v3.svelte")>()),
    pluginBusy: stubs.busy,
    getV3PluginInstance: stubs.instance,
    onPluginActivity: (listener: (name: string) => void) => {
        stubs.activity.add(listener);
        return () => stubs.activity.delete(listener);
    },
}));
vi.mock("../stores.svelte", async () => (await import("../tests/storesMock")).createStoresMock());
vi.mock("../alert", async () =>
    (await import("../tests/alertMock")).createAlertMock({ alertConfirm: stubs.confirm, alertSelect: stubs.select }),
);
vi.mock("../process/serverCommands", async () =>
    (await import("../process/tests/serverCommandsMock")).createServerCommandsMock(),
);
vi.mock("../process/index.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../process/index.svelte")>()),
    sendChat: stubs.send,
}));

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

let host: typeof import("./remoteHost");
let read: RemoteCommandReadAnswer;
let states: RemoteCommandStateBody[];
let deliveries: Promise<void>[];
const frame = { type: "remoteCommand", epoch: EPOCH, commandId: "command-7" } as const;
const end = {
    settled: true,
    outcome: "started",
    requestUncertain: false,
    blockedChats: [],
} as const;

// Import-id resolution and async mock factories can outlive dynamicImportSettled(). Await the
// command itself, or an observable phase when a test deliberately holds the command open.
// A zero polling interval yields to the runner without advancing the fake retry/quiet/deadline clock.
async function until(ready: () => boolean) {
    await expect.poll(ready, { interval: 0, timeout: 60_000 }).toBe(true);
}
function waitForHostIdle() {
    return until(() => !get(host.hostBusy));
}
const sendArgs = () => stubs.send.mock.calls[0]![1]!;
function deliver(extra: { stop?: true } = {}) {
    const delivery = host.receiveHostCommand({ ...frame, ...extra });
    deliveries.push(delivery);
    return delivery;
}
async function finishDeliveries() {
    await Promise.all(deliveries);
}
function reports() {
    // Every emitted report, including repeated running states, must identify the attempt read over HTTP.
    for (const state of states) expect(state).toMatchObject({ clientId: "host-client", attempt: 7 });
    return states;
}

beforeAll(
    () =>
        warmModules(() =>
            Promise.all([
                import("./remoteHost"),
                import("../process/index.svelte"),
                import("../plugins/plugins.svelte"),
                import("../storage/resourceSync.svelte"),
                import("../safeBoot"),
                import("../storage/tests/installFlatDatabase"),
            ]),
        ),
    60_000,
);
beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
    states = [];
    deliveries = [];
    read = {
        command: {
            type: "send",
            ...target,
            input: "reviewed input",
            inputOriginal: "  original\ninput  ",
            userMessageId: "sender-message",
            requestId: "sender-request",
            stopOverLoreBudget: true,
        },
        state: "delivered",
        attempted: false,
        stopRequested: false,
        attempt: 7,
    };
    stubs.fetch.mockReset().mockImplementation(async (url, init) => {
        if (init?.method === "GET") return Response.json(read);
        expect(url).toBe(`/api/remote-commands/${frame.commandId}/state`);
        const state = JSON.parse(String(init?.body)) as RemoteCommandStateBody;
        states.push(state);
        return Response.json({ state: state.state, attempt: 7, stopRequested: false });
    });
    stubs.send.mockReset().mockImplementation(async (_index, arg) => {
        arg?.onEnd?.(end);
        return true;
    });
    stubs.started.mockReset().mockResolvedValue(undefined);
    stubs.reloadPlugins.mockReset().mockResolvedValue("applied");
    stubs.bootOutcome = Promise.resolve("applied");
    stubs.flush.mockReset().mockResolvedValue({ discarded: [], refused: [] });
    stubs.mark.mockReset().mockReturnValue({ resource: 11, chat: 17 });
    stubs.releaseCompletion.mockReset().mockResolvedValue(true);
    stubs.epoch = EPOCH;
    stubs.clientId = "host-client";
    stubs.busy.mockReset().mockReturnValue(false);
    stubs.instance.mockReset();
    stubs.activity.clear();
    stubs.confirm.mockReset().mockResolvedValue(true);
    stubs.select.mockReset().mockResolvedValue("1");
    stubs.hold.mockReset().mockImplementation(() => stubs.release);
    stubs.pin.mockReset().mockImplementation(() => stubs.unpin);
    stubs.entry.mockReset().mockReturnValue({ id: target.chatId, name: "Chat", fmIndex: -1 });
    const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
    installFlatDatabase({ characters: [{ chaId: target.chaId, name: "Character", type: "character" }] });
    // Warm dynamic boundaries before driving gates, including the real selection and local-send stores.
    await Promise.all([
        import("../process/index.svelte"),
        import("../plugins/plugins.svelte"),
        import("../storage/resourceSync.svelte"),
        import("../safeBoot"),
    ]);
    host = await import("./remoteHost");
    host.hostMode.set(true);
});
afterEach(async () => {
    try {
        await finishDeliveries();
    } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    }
});

describe("remote host sends", () => {
    it("reports the successful job's terminal chat revision through the local send", async () => {
        const { runServerJob } = await import("../process/serverCommands");
        const { sendChat } = await vi.importActual<typeof import("../process/index.svelte")>("../process/index.svelte");
        const revision = `${EPOCH}:7:42`;
        vi.mocked(runServerJob).mockResolvedValueOnce({
            outcome: "started",
            terminal: { type: "done", epoch: EPOCH, revision },
        });
        stubs.send.mockImplementationOnce(sendChat);
        await deliver();
        expect(reports().at(-1)).toMatchObject({ state: "done", result: { ok: true, chatRevision: revision } });
    });

    it("passes Continue and in-place reroll fields from a command frame to the local send unchanged", async () => {
        for (const action of [
            { input: "", userMessageId: undefined, continue: true as const, continueMessageId: "last-reply" },
            { input: "continued input", userMessageId: "draft-message", continue: true as const },
            { input: "", userMessageId: undefined, rerollMessageId: "reply", speakerChaId: "speaker" },
        ]) {
            stubs.send.mockClear();
            read.command = { type: "send", ...target, requestId: "sender-request", ...action };
            await deliver();
            expect(stubs.send).toHaveBeenCalledExactlyOnceWith(
                -1,
                expect.objectContaining({
                    target,
                    requestId: "sender-request",
                    localOnly: true,
                    continue: action.continue === true,
                    continueMessageId: action.continueMessageId,
                    rerollMessageId: action.rerollMessageId,
                    speakerChaId: action.speakerChaId,
                    input: action.input,
                    userMessageId: action.userMessageId,
                }),
            );
        }
    });

    it("refuses a command for an existing group chat before selecting or sending", async () => {
        const { patchRawCharacter } = await import("../storage/records.svelte");
        patchRawCharacter(target.chaId, [["type", "group"]]);
        await deliver();
        expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "refused", code: "chatMissing" }]);
        expect(stubs.selectChat).not.toHaveBeenCalled();
        expect(stubs.send).not.toHaveBeenCalled();
    });

    it("keeps delivery pending through pickup, terminal acknowledgement and command cleanup", async () => {
        const pickup = deferred();
        const acknowledge = deferred();
        const fetch = stubs.fetch.getMockImplementation()!;
        stubs.fetch.mockImplementation(async (url, init, options) => {
            const response = await fetch(url, init, options);
            if (init?.method === "GET") await pickup.promise;
            else if (JSON.parse(String(init?.body)).state === "done") await acknowledge.promise;
            return response;
        });
        const now = Date.now();
        let finished = false;
        const delivery = Promise.resolve(deliver()).then(() => (finished = true));
        try {
            await until(() => stubs.fetch.mock.calls.length === 1);
            expect(finished).toBe(false);
            expect(stubs.send).not.toHaveBeenCalled();
            pickup.resolve();
            await until(() => states.at(-1)?.state === "done");
            expect(finished).toBe(false);
            expect(stubs.send).toHaveBeenCalledTimes(1);
            expect(stubs.unpin).not.toHaveBeenCalled();
            expect(sessionStorage.getItem(savedKey)).not.toBeNull();

            acknowledge.resolve();
            await delivery;
            expect(stubs.unpin).toHaveBeenCalledTimes(1);
            expect(sessionStorage.getItem(savedKey)).toBeNull();
            expect(vi.getTimerCount()).toBe(0);
            expect(Date.now()).toBe(now);
            // Completion includes removing the active run, so the same id can be picked up again.
            await deliver();
            expect(stubs.send).toHaveBeenCalledTimes(2);
        } finally {
            pickup.resolve();
            acknowledge.resolve();
            await finishDeliveries();
        }
    });

    it("waits for plugins under a hold, selects the chat and runs the sender's local-only request once", async () => {
        const startup = deferred();
        const sending = deferred<boolean>();
        stubs.started.mockReturnValue(startup.promise);
        stubs.send.mockReturnValue(sending.promise);
        const stores = await import("../stores.svelte");
        stores.settingsOpen.set(true);
        stores.gridOpenStore.set(true);
        try {
            void deliver();
            await until(() => stubs.started.mock.calls.length === 1);
            expect(stubs.fetch).toHaveBeenCalledWith(
                "/api/remote-commands/command-7?clientId=host-client&contractVersion=2",
                expect.objectContaining({ method: "GET", headers: { "x-resource-epoch": EPOCH } }),
            );
            expect(stubs.hold).toHaveBeenCalledTimes(1);
            expect(stubs.release).not.toHaveBeenCalled();
            expect(stubs.send).not.toHaveBeenCalled();
            expect(states).toEqual([]);
            startup.resolve();
            await until(() => stubs.send.mock.calls.length === 1);
            expect(stubs.send).toHaveBeenCalledTimes(1);
            expect(stubs.send.mock.calls[0]![0]).toBe(-1);
            expect(sendArgs()).toMatchObject({
                target,
                input: "reviewed input",
                inputOriginal: "  original\ninput  ",
                userMessageId: "sender-message",
                requestId: "sender-request",
                stopOverLoreBudget: true,
                localOnly: true,
                noHandoffPreference: true,
                reports: [],
                signal: expect.any(AbortSignal),
            } satisfies Partial<ServerSendArg>);
            expect(sendArgs().requestUncertain).not.toBe(true);
            expect(stubs.pin).toHaveBeenCalledWith(target);
            expect(stubs.selectChat).toHaveBeenCalledWith(target.chaId, target.chatId);
            expect((await import("../storage/selection.svelte")).selection).toMatchObject({
                characterId: target.chaId,
                chatOpen: true,
            });
            expect(get(stores.settingsOpen)).toBe(false);
            expect(get(stores.gridOpenStore)).toBe(false);
            expect(stubs.unpin).not.toHaveBeenCalled();
            expect(JSON.parse(sessionStorage.getItem(savedKey)!)).toEqual([
                { commandId: "command-7", epoch: EPOCH, attempt: 7, clientId: "host-client" },
            ]);
            expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "running" }]);
            await deliver();
            expect(stubs.send).toHaveBeenCalledTimes(1);
            expect(stubs.fetch.mock.calls.filter(([, init]) => init?.method === "GET")).toHaveLength(1);
            expect(reports().at(-1)?.state).toBe("running");
            sendArgs().onEnd?.(end);
        } finally {
            startup.resolve();
            sending.resolve(true);
            await finishDeliveries();
        }
        expect(stubs.release).toHaveBeenCalledTimes(1);
        expect(stubs.unpin).toHaveBeenCalledTimes(1);
        expect(sessionStorage.getItem(savedKey)).toBeNull();
    });

    it.each(["stopped", "pluginsOff", "missing character", "missing chat", "busy"] as const)(
        "certifies %s only before an attempt and never starts a refused send",
        async (reason) => {
            const locals = await import("../process/localSends");
            const localCheck = vi.spyOn(locals, "isLocalSend");
            const release = reason === "busy" ? locals.beginLocalSend(target) : null;
            if (reason === "pluginsOff") {
                history.replaceState(null, "", "/?safe=plugins");
                (await import("../safeBoot")).beginSafeBoot();
            }
            if (reason === "missing character") {
                (await import("../storage/tests/installFlatDatabase")).installFlatDatabase({ characters: [] });
            }
            if (reason === "missing chat") stubs.entry.mockReturnValue(undefined);
            const code = reason.startsWith("missing") ? "chatMissing" : reason;
            try {
                read.stopRequested = reason === "stopped";
                await deliver();
                expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "refused", code }]);
                expect(stubs.send).not.toHaveBeenCalled();
                expect(stubs.started).not.toHaveBeenCalled();
                expect(get(host.hostCommandLog)[0]).toMatchObject({ commandId: "command-7", state: "refused", code });
                states.length = 0;
                localCheck.mockClear();
                read.attempted = true;
                await deliver();
                expect(localCheck).not.toHaveBeenCalled();
                if (reason === "busy") {
                    expect(stubs.send).toHaveBeenCalledTimes(1);
                    expect(sendArgs()).toMatchObject({ target, requestId: "sender-request", requestUncertain: true });
                    expect(reports().map(({ state }) => state)).toEqual(["running", "done"]);
                } else {
                    expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "uncertain" }]);
                    expect(stubs.send).not.toHaveBeenCalled();
                    expect(stubs.started).not.toHaveBeenCalled();
                }
            } finally {
                release?.();
            }
        },
    );

    it.each([true, false])(
        "reports a settled=%s end with its result, even when the send returned false",
        async (settled) => {
            const returnedEnd = {
                settled,
                outcome: "refused" as const,
                requestUncertain: !settled,
                blockedChats: [target],
            };
            stubs.send.mockImplementation(async (_index, arg) => {
                arg!.reports!.push({ kind: "error", text: "cannot send" });
                arg!.onServerRefused?.(!settled);
                arg!.onEnd?.(returnedEnd);
                return false;
            });
            await deliver();
            expect(reports()).toEqual([
                { clientId: "host-client", attempt: 7, state: "running" },
                {
                    clientId: "host-client",
                    attempt: 7,
                    state: settled ? "done" : "uncertain",
                    result: {
                        ...returnedEnd,
                        ok: false,
                        refusal: settled ? "definite" : "ambiguous",
                        reports: [{ kind: "error", text: "cannot send" }],
                    },
                },
            ]);
            expect(sessionStorage.getItem(savedKey)).toBeNull();
        },
    );

    it("shortens an oversized report text without ending it inside a surrogate pair", async () => {
        // An odd number of pairs: half of the UTF-16 length falls between the two halves of one.
        const text = "😀".repeat(300_001);
        stubs.send.mockImplementation(async (_index, arg) => {
            arg!.reports!.push({ kind: "error", text });
            arg!.onEnd?.(end);
            return false;
        });
        await deliver();
        const body = String(stubs.fetch.mock.calls.at(-1)![1]!.body);
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_REMOTE_COMMAND_BODY_BYTES);
        const last = reports().at(-1);
        assert(last?.state === "done" && Array.isArray(last.result?.reports));
        expect(last.result).toMatchObject({ ...end, ok: false, truncated: true, reports: [{ kind: "error" }] });
        const shortened: unknown = last.result.reports[0].text;
        assert(typeof shortened === "string");
        expect(shortened.length).toBeGreaterThan(0);
        expect(shortened.length).toBeLessThan(text.length);
        expect(text.startsWith(shortened)).toBe(true);
        expect(shortened.endsWith("😀")).toBe(true);
    });

    it("returns an uncertain result with collected reports when the send throws", async () => {
        stubs.send.mockImplementation(async (_index, arg) => {
            arg!.reports!.push({ kind: "notice", text: "hooks skipped" });
            throw new Error("send failed");
        });
        await deliver();
        expect(reports().at(-1)).toEqual({
            clientId: "host-client",
            attempt: 7,
            state: "uncertain",
            result: {
                ok: false,
                settled: false,
                requestUncertain: true,
                outcome: "unknown",
                blockedChats: [],
                reports: [
                    { kind: "notice", text: "hooks skipped" },
                    { kind: "error", text: "send failed" },
                ],
            },
        });
    });

    it.each(["frame", "state acknowledgement"])("aborts a running send on a stop from a %s", async (source) => {
        const sending = deferred<boolean>();
        stubs.send.mockReturnValue(sending.promise);
        try {
            void deliver();
            await until(() => stubs.send.mock.calls.length === 1);
            expect(sendArgs().signal?.aborted).toBe(false);
            if (source === "state acknowledgement")
                stubs.fetch.mockResolvedValueOnce(Response.json({ state: "running", attempt: 7, stopRequested: true }));
            await deliver(source === "frame" ? { stop: true } : {});
            expect(stubs.send).toHaveBeenCalledTimes(1);
            expect(sendArgs().signal?.aborted).toBe(true);
            reports();
            sendArgs().onEnd?.(end);
        } finally {
            sending.resolve(false);
            await finishDeliveries();
        }
    });

    it.each([false, true])("ends a stopped startup wait without sending when attempted=%s", async (attempted) => {
        read.attempted = attempted;
        const startup = deferred();
        stubs.started.mockReturnValue(startup.promise);
        try {
            void deliver();
            await until(() => stubs.started.mock.calls.length === 1);
            expect(stubs.started).toHaveBeenCalledTimes(1);
            expect(stubs.send).not.toHaveBeenCalled();
            await deliver({ stop: true });
            await finishDeliveries();
            expect(reports()).toEqual([
                {
                    clientId: "host-client",
                    attempt: 7,
                    ...(attempted ? { state: "uncertain" } : { state: "refused", code: "stopped" }),
                },
            ]);
            expect(stubs.send).not.toHaveBeenCalled();
            expect(stubs.release).toHaveBeenCalledTimes(1);
        } finally {
            startup.resolve();
            await finishDeliveries();
        }
    });

    it("retries a rate-limited completion report after one second and clears the attempt on acknowledgement", async () => {
        const timers = vi.spyOn(globalThis, "setTimeout");
        const acknowledge = deferred();
        const terminalBodies: unknown[] = [];
        const fetch = stubs.fetch.getMockImplementation()!;
        stubs.fetch.mockImplementation(async (url, init, options) => {
            const response = await fetch(url, init, options);
            if (init?.method !== "POST" || states.at(-1)?.state !== "done") return response;
            terminalBodies.push(init.body);
            if (terminalBodies.length === 1) return Response.json({}, { status: 429 });
            await acknowledge.promise;
            return response;
        });

        try {
            void deliver();
            await until(() => timers.mock.calls.some(([, delay]) => delay === 1_000));
            expect(reports().map(({ state }) => state)).toEqual(["running", "done"]);
            expect(JSON.parse(sessionStorage.getItem(savedKey)!)).toEqual([
                { commandId: frame.commandId, epoch: EPOCH, attempt: 7, clientId: "host-client" },
            ]);
            await vi.advanceTimersByTimeAsync(999);
            expect(terminalBodies).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(terminalBodies).toEqual([terminalBodies[0], terminalBodies[0]]);
            expect(sessionStorage.getItem(savedKey)).not.toBeNull();
        } finally {
            acknowledge.resolve();
            await finishDeliveries();
        }
        expect(sessionStorage.getItem(savedKey)).toBeNull();
    });

    it("aborts an unanswered pickup at fifteen seconds and reads again on redelivery", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        stubs.fetch.mockImplementationOnce(
            (_url, init) =>
                new Promise<Response>((_resolve, reject) => {
                    const signal = init!.signal!;
                    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
                }),
        );
        const pickup = deliver();
        await until(() => stubs.fetch.mock.calls.length === 1);
        const first = stubs.fetch.mock.calls[0]?.[1];
        expect(first?.method).toBe("GET");
        await vi.advanceTimersByTimeAsync(14_999);
        expect(first?.signal?.aborted).toBe(false);
        expect(stubs.send).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await pickup;
        expect(first?.signal?.aborted).toBe(true);
        await deliver();
        const reads = stubs.fetch.mock.calls.filter(([, init]) => init?.method === "GET");
        expect(reads).toHaveLength(2);
        expect(reads[1][0]).toBe(reads[0][0]);
        expect(reads[1][1]?.signal?.aborted).toBe(false);
        expect(stubs.send).toHaveBeenCalledTimes(1);
    });

    it("reports the saved attempt uncertain after reload and removes it after acknowledgement", async () => {
        host.hostMode.set(false);
        sessionStorage.setItem(savedKey, JSON.stringify([{ commandId: "command-7", epoch: EPOCH, attempt: 7 }]));
        await host.recoverHostCommands(EPOCH);
        expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "uncertain" }]);
        expect(stubs.send).not.toHaveBeenCalled();
        expect(stubs.fetch.mock.calls.every(([, init]) => init?.method === "POST")).toBe(true);
        expect(sessionStorage.getItem(savedKey)).toBeNull();
        expect(get(host.hostCommandLog)[0]).toMatchObject({ commandId: "command-7", state: "uncertain" });
    });
});

describe("remote host completion holds", () => {
    const plugin = (overrides: Partial<RisuPlugin> = {}): RisuPlugin => ({
        name: "illustrator",
        script: "",
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
        version: "3.0",
        enabled: true,
        completionWait: true,
        completionQuietSeconds: 3,
        ...overrides,
    });
    const clean = { discarded: [], refused: [] };
    const activity = () => {
        for (const listener of stubs.activity) listener("illustrator");
    };
    let settings: typeof import("../storage/settingsViews.svelte").settings;

    beforeEach(async () => {
        settings = (await import("../storage/settingsViews.svelte")).settings;
        settings.plugins = [plugin()];
        settings.ui.notification = true;
        settings.ui.completionWaitMaxSeconds = 10;
        // Only instance presence crosses this boundary; no sandbox is executed.
        stubs.instance.mockImplementation((name) =>
            name === "unloaded" ? undefined : ({ name } as NonNullable<ReturnType<typeof stubs.instance>>),
        );
    });

    afterEach(async () => {
        stubs.epoch = "replaced-epoch";
        await vi.advanceTimersByTimeAsync(600_000);
        await waitForHostIdle();
    });

    it.each(["no target", "notifications off"] as const)(
        "keeps the send arguments unchanged and never releases with %s",
        async (reason) => {
            if (reason === "notifications off") settings.ui.notification = false;
            else
                settings.plugins = [
                    plugin({ name: "disabled", enabled: false }),
                    plugin({ name: "legacy", version: undefined }),
                    plugin({ name: "opted-out", completionWait: false }),
                    plugin({ name: "unloaded" }),
                ];
            await deliver();
            expect(sendArgs()).not.toHaveProperty("completionHoldMs");
            expect(sendArgs()).toEqual({
                target,
                input: "reviewed input",
                inputOriginal: "  original\ninput  ",
                userMessageId: "sender-message",
                requestId: "sender-request",
                continue: false,
                continueMessageId: undefined,
                rerollMessageId: undefined,
                speakerChaId: undefined,
                stopOverLoreBudget: true,
                signal: expect.any(AbortSignal),
                localOnly: true,
                noHandoffPreference: true,
                reports: [],
                onServerRefused: expect.any(Function),
                onEnd: expect.any(Function),
            });
            await vi.advanceTimersByTimeAsync(10_000);
            await waitForHostIdle();
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            expect(stubs.flush).not.toHaveBeenCalled();
        },
    );

    it.each([
        { seconds: 0, holdMs: 40_000 },
        { seconds: 25, holdMs: 55_000 },
        { seconds: 601, holdMs: 630_000 },
    ])("passes a $holdMs ms hold for a target with a $seconds second limit", async ({ seconds, holdMs }) => {
        settings.ui.completionWaitMaxSeconds = seconds;
        await deliver();
        expect(sendArgs().completionHoldMs).toBe(holdMs);
        await vi.advanceTimersByTimeAsync(3_000);
        await waitForHostIdle();
        expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("sender-request", EPOCH);
    });

    it("returns a local plugin send before waiting for quiet and flushing its completion hold", async () => {
        const generation = await import("../process/serverGeneration");
        const serverSend = vi.spyOn(generation, "sendChatOnServer").mockResolvedValue({ ...end, ok: true });
        const { sendChat } = await vi.importActual<typeof import("../process/index.svelte")>("../process/index.svelte");
        const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        stubs.flush.mockReturnValueOnce(save.promise);
        stubs.busy.mockReturnValue(true);
        const finished = vi.fn();
        const sending = sendChat(-1, {
            target,
            input: "Plugin prompt",
            requestId: "plugin-send",
            localOnly: true,
        }).then((ok) => {
            finished(ok);
            stubs.busy.mockReturnValue(false);
            activity();
        });

        try {
            await sending;
            expect(finished).toHaveBeenCalledExactlyOnceWith(true);
            expect(get(host.hostBusy)).toBe(true);
            expect(serverSend).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    target,
                    requestId: "plugin-send",
                    completionHoldMs: 40_000,
                }),
            );
            await vi.advanceTimersByTimeAsync(2_999);
            expect(stubs.flush).not.toHaveBeenCalled();
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(stubs.flush).toHaveBeenCalledExactlyOnceWith({ scope: { resource: 11, chat: 17 } });
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            save.resolve(clean);
            await waitForHostIdle();
            expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("plugin-send", EPOCH);
        } finally {
            save.resolve(clean);
            await sending;
        }
    });

    it("waits for quiet and the pre-send scope's flush independently of reporting and send cleanup", async () => {
        const report = deferred<Response>();
        const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        const beforeSend = { resource: 11, chat: 17 };
        let scope = beforeSend;
        stubs.mark.mockImplementation(() => scope);
        stubs.send.mockImplementation(async (_index, arg) => {
            scope = { resource: 19, chat: 23 };
            arg?.onEnd?.(end);
            return true;
        });
        const fetch = stubs.fetch.getMockImplementation()!;
        stubs.fetch.mockImplementation((url, init, options) => {
            if (init?.method === "POST" && JSON.parse(String(init.body)).state === "running") {
                states.push(JSON.parse(String(init.body)));
                return report.promise;
            }
            return fetch(url, init, options);
        });
        stubs.flush.mockReturnValue(save.promise);
        try {
            void deliver();
            await until(() => stubs.release.mock.calls.length === 1);
            expect(reports().map(({ state }) => state)).toEqual(["running"]);
            expect(stubs.release).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(2_999);
            expect(stubs.flush).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(stubs.flush).toHaveBeenCalledExactlyOnceWith({ scope: beforeSend });
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            expect(stubs.unpin).not.toHaveBeenCalled();
            report.resolve(Response.json({ state: "running", attempt: 7, stopRequested: false }));
            await finishDeliveries();
            expect(reports().at(-1)).toMatchObject({ state: "done", result: { ok: true, settled: true } });
            expect(stubs.unpin).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            save.resolve(clean);
            await waitForHostIdle();
            expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("sender-request", EPOCH);
        } finally {
            report.resolve(Response.json({ state: "running", attempt: 7, stopRequested: false }));
            save.resolve(clean);
        }
    });

    it.each(["rejected", "discarded", "refused"] as const)("releases at the cap after a %s flush", async (failure) => {
        if (failure === "rejected") stubs.flush.mockRejectedValueOnce(new Error("save failed"));
        else stubs.flush.mockResolvedValueOnce({ ...clean, [failure]: ["chats:character:chat"] });
        await deliver();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(stubs.flush).toHaveBeenCalledTimes(1);
        expect(stubs.releaseCompletion).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(6_999);
        expect(stubs.releaseCompletion).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await waitForHostIdle();
        expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("sender-request", EPOCH);
    });

    it.each(["activity report", "busy without a report"] as const)(
        "waits for quiet and flushes again after %s during a flush",
        async (change) => {
            const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
            stubs.flush.mockReturnValueOnce(save.promise);
            await deliver();
            await vi.advanceTimersByTimeAsync(3_000);
            expect(stubs.flush).toHaveBeenCalledTimes(1);
            if (change === "activity report") activity();
            else stubs.busy.mockReturnValue(true);
            save.resolve(clean);
            // The completion release and the new quiet wait each subscribe to plugin activity.
            await until(() => stubs.activity.size === 2);
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            if (change === "busy without a report") {
                stubs.busy.mockReturnValue(false);
                activity();
            }
            await vi.advanceTimersByTimeAsync(2_999);
            expect(stubs.flush).toHaveBeenCalledTimes(1);
            expect(stubs.releaseCompletion).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            await waitForHostIdle();
            expect(stubs.flush).toHaveBeenCalledTimes(2);
            expect(stubs.flush.mock.calls[1]).toEqual([{ scope: { resource: 11, chat: 17 } }]);
            expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("sender-request", EPOCH);
        },
    );

    it.each(["busy plugin", "pending flush"] as const)(
        "counts the cap from the terminal report with a %s",
        async (pending) => {
            const sending = deferred<boolean>();
            const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
            stubs.send.mockReturnValue(sending.promise);
            if (pending === "busy plugin") stubs.busy.mockReturnValue(true);
            else stubs.flush.mockReturnValue(save.promise);
            try {
                void deliver();
                await until(() => stubs.send.mock.calls.length === 1);
                await vi.advanceTimersByTimeAsync(20_000);
                expect(stubs.releaseCompletion).not.toHaveBeenCalled();
                sendArgs().onEnd?.(end);
                sending.resolve(true);
                await finishDeliveries();
                expect(reports().at(-1)).toMatchObject({ state: "done", result: { ok: true } });
                await vi.advanceTimersByTimeAsync(9_999);
                expect(stubs.releaseCompletion).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
                await waitForHostIdle();
                expect(stubs.releaseCompletion).toHaveBeenCalledExactlyOnceWith("sender-request", EPOCH);
            } finally {
                sending.resolve(true);
                save.resolve(clean);
            }
        },
    );

    it.each([
        { ok: false, settled: true, releases: 1 },
        { ok: false, settled: false, releases: 0 },
        { ok: true, settled: false, releases: 0 },
    ])("releases $releases holds after ok=$ok, settled=$settled", async ({ ok, settled, releases }) => {
        stubs.busy.mockReturnValue(true);
        stubs.send.mockImplementation(async (_index, arg) => {
            arg?.onEnd?.({ ...end, settled, requestUncertain: !settled });
            return ok;
        });
        await deliver();
        expect(reports().at(-1)).toMatchObject({ state: settled ? "done" : "uncertain", result: { ok, settled } });
        expect(stubs.releaseCompletion).toHaveBeenCalledTimes(releases);
        await vi.advanceTimersByTimeAsync(10_000);
        await waitForHostIdle();
        expect(stubs.releaseCompletion.mock.calls).toEqual(releases ? [["sender-request", EPOCH]] : []);
        expect(stubs.flush).not.toHaveBeenCalled();
    });

    it("ends the completion wait without releasing after the resource epoch changes", async () => {
        const save = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        stubs.flush.mockReturnValue(save.promise);
        await deliver();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(stubs.flush).toHaveBeenCalledTimes(1);
        stubs.epoch = "66666666-7777-4888-8999-aaaaaaaaaaaa";
        save.resolve(clean);
        await waitForHostIdle();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(stubs.releaseCompletion).not.toHaveBeenCalled();
    });
});

describe("pre-send dynamic import failures and hostBusy", () => {
    it.each([false, true])(
        "handles a stale-chunk dynamic import error before sendChat with attempted=%s",
        async (attempted) => {
            read.attempted = attempted;
            stubs.started.mockRejectedValueOnce(
                new TypeError(
                    "Failed to fetch dynamically imported module: http://127.0.0.1:6039/assets/v3.svelte-CwTg8ren.js",
                ),
            );
            await deliver();
            expect(stubs.send).not.toHaveBeenCalled();
            expect(sessionStorage.getItem(savedKey)).toBeNull();
            expect(reports()).toEqual([
                attempted
                    ? { clientId: "host-client", attempt: 7, state: "uncertain" }
                    : { clientId: "host-client", attempt: 7, state: "refused", code: "unsupported" },
            ]);
        },
    );

    it("reports uncertain when a non-import error happens before sendChat starts", async () => {
        stubs.started.mockRejectedValueOnce(new Error("plugin boot failed"));
        await deliver();
        expect(stubs.send).not.toHaveBeenCalled();
        expect(reports().at(-1)).toMatchObject({
            clientId: "host-client",
            attempt: 7,
            state: "uncertain",
            result: expect.objectContaining({
                reports: [{ kind: "error", text: "plugin boot failed" }],
            }),
        });
    });

    it("reports uncertain when a dynamic import error happens after sendChat starts", async () => {
        stubs.send.mockRejectedValueOnce(
            new TypeError("Failed to fetch dynamically imported module: http://127.0.0.1:6039/assets/later.js"),
        );
        await deliver();
        expect(stubs.send).toHaveBeenCalledTimes(1);
        expect(reports().at(-1)).toMatchObject({
            clientId: "host-client",
            attempt: 7,
            state: "uncertain",
        });
    });

    it("tracks hostBusy while a command run and its completion release are active", async () => {
        expect(get(host.hostBusy)).toBe(false);
        const sending = deferred<boolean>();
        stubs.send.mockImplementation(async (_index, arg) => {
            const ok = await sending.promise;
            arg?.onEnd?.(end);
            return ok;
        });
        const { settings } = await import("../storage/settingsViews.svelte");
        const { pluginFixture } = await import("../plugins/tests/pluginsMock");
        settings.ui.notification = true;
        settings.ui.completionWaitMaxSeconds = 10;
        settings.plugins = [pluginFixture("notes", { completionWait: true, completionQuietSeconds: 1 })];
        stubs.instance.mockReturnValue({} as ReturnType<typeof stubs.instance>);
        const flush = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
        stubs.flush.mockReturnValue(flush.promise);

        try {
            const delivery = deliver();
            await until(() => stubs.send.mock.calls.length === 1);
            expect(get(host.hostBusy)).toBe(true);

            sending.resolve(true);
            await delivery;
            expect(get(host.hostBusy)).toBe(true);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(stubs.flush).toHaveBeenCalledTimes(1);
            expect(get(host.hostBusy)).toBe(true);

            flush.resolve({ discarded: [], refused: [] });
            await waitForHostIdle();
            expect(get(host.hostBusy)).toBe(false);
        } finally {
            sending.resolve(true);
            flush.resolve({ discarded: [], refused: [] });
            await finishDeliveries();
            await waitForHostIdle();
        }
    });
});

describe("remote host reloads", () => {
    it.each(["applied", "failed", "pluginsOff"] as const)(
        "reports running then done with %s for a plugins reload, without a work hold or duplicate execution",
        async (outcome) => {
            read.command = { type: "reload", mode: "plugins" };
            const loading = deferred<PluginReloadOutcome>();
            stubs.reloadPlugins.mockReturnValue(loading.promise);
            try {
                void deliver();
                await until(() => stubs.reloadPlugins.mock.calls.length === 1);
                expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "running" }]);
                expect(stubs.hold).not.toHaveBeenCalled();
                expect(stubs.reloadPlugins).toHaveBeenCalledTimes(1);
                await deliver();
                expect(reports()).toEqual([
                    { clientId: "host-client", attempt: 7, state: "running" },
                    { clientId: "host-client", attempt: 7, state: "running" },
                ]);
                loading.resolve(outcome);
                await finishDeliveries();
                expect(reports()).toEqual([
                    { clientId: "host-client", attempt: 7, state: "running" },
                    { clientId: "host-client", attempt: 7, state: "running" },
                    { clientId: "host-client", attempt: 7, state: "done", result: { outcome } },
                ]);
                await deliver();
                expect(stubs.fetch.mock.calls.filter(([, init]) => init?.method === "GET")).toHaveLength(1);
                expect(stubs.reloadPlugins).toHaveBeenCalledTimes(1);
                expect(stubs.hold).not.toHaveBeenCalled();
                expect(stubs.send).not.toHaveBeenCalled();
                expect(get(host.hostCommandLog)[0]).toMatchObject({ type: "reload", state: "done" });
            } finally {
                loading.resolve(outcome);
                await finishDeliveries();
            }
        },
    );

    it.each(["applied", "failed", "pluginsOff"] as const)(
        "saves a page reload across boot and reports %s once after the boot load, retaining the id until accepted",
        async (outcome) => {
            read.command = { type: "reload", mode: "page" };
            const flush = deferred<Awaited<ReturnType<typeof stubs.flush>>>();
            const boot = deferred<PluginReloadOutcome>();
            const accepted = deferred<Response>();
            const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
            stubs.flush.mockReturnValue(flush.promise);
            try {
                void deliver();
                await until(() => stubs.flush.mock.calls.length === 1);
                const saved = sessionStorage.getItem(savedKey);
                expect(JSON.parse(saved!)).toEqual([
                    { commandId: "command-7", epoch: EPOCH, attempt: 7, kind: "page", clientId: "host-client" },
                ]);
                expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "running" }]);
                expect(stubs.flush).toHaveBeenCalledTimes(1);
                expect(reload).not.toHaveBeenCalled();
                expect(stubs.hold).not.toHaveBeenCalled();
                // A normal flush completes; a stuck write is bounded by the pending fake deadline.
                if (outcome === "applied") flush.resolve({ discarded: [], refused: [] });
                else await vi.runOnlyPendingTimersAsync();
                await finishDeliveries();
                expect(reload).toHaveBeenCalledTimes(1);
                expect(sessionStorage.getItem(savedKey)).toBe(saved);

                // A navigation creates a new module lifetime but preserves sessionStorage.
                vi.resetModules();
                stubs.bootOutcome = boot.promise;
                host = await import("./remoteHost");
                states.length = 0;
                stubs.fetch.mockReset().mockImplementation(async (url, init) => {
                    expect(url).toBe(`/api/remote-commands/${frame.commandId}/state`);
                    expect(init?.method).toBe("POST");
                    states.push(JSON.parse(String(init?.body)) as RemoteCommandStateBody);
                    return accepted.promise;
                });
                host.hostMode.set(false);
                const recovering = host.recoverHostCommands(EPOCH);
                deliveries.push(recovering);
                host.hostMode.set(true);
                // Registration may immediately re-notify this id, before recovery's imports resolve.
                await deliver();
                await until(() => stubs.bootRead.mock.calls.length === 1);
                expect(reports()).toEqual([]);
                expect(stubs.fetch).not.toHaveBeenCalled();
                expect(sessionStorage.getItem(savedKey)).toBe(saved);
                boot.resolve(outcome);
                await until(() => states.length === 1);
                expect(reports()).toEqual([
                    { clientId: "host-client", attempt: 7, state: "done", result: { outcome } },
                ]);
                expect(sessionStorage.getItem(savedKey)).toBe(saved);
                accepted.resolve(Response.json({ state: "done", attempt: 7, stopRequested: false }));
                await recovering;
                expect(sessionStorage.getItem(savedKey)).toBeNull();
                await host.recoverHostCommands(EPOCH);
                await deliver();
                expect(stubs.fetch).toHaveBeenCalledTimes(1);
                expect(reports()).toEqual([
                    { clientId: "host-client", attempt: 7, state: "done", result: { outcome } },
                ]);
                expect(reload).toHaveBeenCalledTimes(1);
                expect(stubs.reloadPlugins).not.toHaveBeenCalled();
            } finally {
                flush.resolve({ discarded: [], refused: [] });
                boot.resolve(outcome);
                accepted.resolve(Response.json({ state: "done", attempt: 7, stopRequested: false }));
                await finishDeliveries();
            }
        },
    );

    it("reports a page reload under the client id the command addressed when the next page holds another id", async () => {
        read.command = { type: "reload", mode: "page" };
        const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
        await deliver();
        expect(reload).toHaveBeenCalledTimes(1);

        // The relay accepts a report only from the command's target, and the next page may not keep that id.
        vi.resetModules();
        stubs.clientId = "page-after-reload";
        host = await import("./remoteHost");
        states.length = 0;
        await host.recoverHostCommands(EPOCH);
        expect(states).toEqual([
            { clientId: "host-client", attempt: 7, state: "done", result: { outcome: "applied" } },
        ]);
        expect(sessionStorage.getItem(savedKey)).toBeNull();
    });

    it("reports notReloaded without navigating when the page reload id cannot be saved", async () => {
        read.command = { type: "reload", mode: "page" };
        vi.spyOn(console, "warn").mockImplementation(() => {});
        // happy-dom's storage proxy retains an instance spy on setItem after mock restoration.
        vi.stubGlobal("sessionStorage", {
            getItem: sessionStorage.getItem.bind(sessionStorage),
            removeItem: sessionStorage.removeItem.bind(sessionStorage),
            setItem() {
                throw new Error("storage unavailable");
            },
        } satisfies Pick<Storage, "getItem" | "removeItem" | "setItem">);
        const reload = vi.spyOn(location, "reload").mockImplementation(() => {});
        await deliver();
        expect(reports()).toEqual([
            { clientId: "host-client", attempt: 7, state: "done", result: { outcome: "notReloaded" } },
        ]);
        await deliver();
        expect(stubs.fetch.mock.calls.filter(([, init]) => init?.method === "GET")).toHaveLength(1);
        expect(reload).not.toHaveBeenCalled();
        expect(stubs.flush).not.toHaveBeenCalled();
    });

    it.each([
        {
            why: "its unsaved work",
            result: { outcome: "notReloaded", reason: "unsavedWork" },
            label: "reloadUnsavedWork",
        },
        { why: "no reason of its own", result: { outcome: "notReloaded" }, label: "reloadNotReloaded" },
    ] as const)("tells the requester that the host kept its page for $why", async ({ result, label }) => {
        stubs.fetch.mockImplementation(async (_url, init) =>
            Response.json(
                init?.method === "POST"
                    ? { state: "queued", attempted: false, stopRequested: false, attempt: 0 }
                    : { state: "done", attempted: true, stopRequested: false, attempt: 1, result },
            ),
        );
        stubs.confirm.mockResolvedValueOnce(true);
        const [{ alertToast }, { language }] = await Promise.all([import("../alert"), import("../../lang")]);
        const labels = language.serverJob.remoteHost;
        await host.requestHostReload({ clientId: "desk", name: "Desk" }, "page");
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(
            labels.reloadOutcome.replace("{name}", "Desk").replace("{outcome}", labels[label]),
        );
    });

    it.each(["page", undefined] as const)("confirms a page reload before posting with mode %s", async (mode) => {
        // No running job is required for confirmation, including when page mode comes from the chooser.
        stubs.fetch.mockImplementation(async (_url, init) =>
            Response.json(
                init?.method === "POST"
                    ? { state: "queued", attempted: false, stopRequested: false, attempt: 0 }
                    : {
                          state: "done",
                          attempted: true,
                          stopRequested: false,
                          attempt: 1,
                          result: { outcome: "applied" },
                      },
            ),
        );
        const confirmed = deferred<boolean>();
        stubs.confirm.mockReturnValueOnce(confirmed.promise);
        const targetHost = { clientId: "desk", name: "Desk" };
        const requesting = host.requestHostReload(targetHost, mode);
        try {
            await until(() => stubs.confirm.mock.calls.length === 1);
            expect(stubs.confirm).toHaveBeenCalledTimes(1);
            expect(stubs.fetch).not.toHaveBeenCalled();
            confirmed.resolve(false);
            await requesting;
            expect(stubs.fetch).not.toHaveBeenCalled();
        } finally {
            confirmed.resolve(false);
            await requesting;
        }

        await host.requestHostReload(targetHost, mode);
        expect(stubs.confirm).toHaveBeenCalledTimes(2);
        const posts = stubs.fetch.mock.calls.filter(([, init]) => init?.method === "POST");
        expect(posts).toHaveLength(1);
        expect(posts[0]![0]).toBe("/api/remote-commands");
        expect(JSON.parse(String(posts[0]![1]?.body))).toEqual({
            clientId: "host-client",
            target: "desk",
            commandId: expect.any(String),
            command: { type: "reload", mode: "page" },
        });
    });
});

it.each(["on arrival", "during startup"] as const)(
    "refuses a relayed send with pluginsOff when withheld %s",
    async (when) => {
        const { settings } = await import("../storage/settingsViews.svelte");
        const { pluginFixture } = await import("../plugins/tests/pluginsMock");
        const device = await import("../plugins/devicePlugins");
        settings.plugins = [pluginFixture("notes")];
        const startup = deferred();
        const starting = deferred();
        stubs.started.mockImplementation(() => {
            starting.resolve();
            return startup.promise;
        });
        if (when === "on arrival") await device.setPluginOffHere("notes", true);
        const delivery = deliver();
        try {
            if (when === "during startup") {
                await starting.promise;
                await device.setPluginOffHere("notes", true);
            } else {
                // An already-withheld host refuses without waiting for plugin startup.
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(0);
                expect(reports()).toEqual([
                    { clientId: "host-client", attempt: 7, state: "refused", code: "pluginsOff" },
                ]);
            }
        } finally {
            startup.resolve();
        }
        await delivery;
        expect(reports()).toEqual([{ clientId: "host-client", attempt: 7, state: "refused", code: "pluginsOff" }]);
        expect(stubs.send).not.toHaveBeenCalled();
        expect(stubs.selectChat).not.toHaveBeenCalled();
    },
);
