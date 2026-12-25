import { MessageChannel as NodeMessageChannel, MessagePort as NodeMessagePort } from "node:worker_threads";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const grants = vi.hoisted(() => ({ held: true }));

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(async () => true),
    }),
);
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async () => "hash"),
    risuChatParser: (s: string) => s,
    risuChatParserScoped: (s: string) => s,
    risuUnescape: (s: string) => s,
}));
vi.mock("src/ts/process/modules", () => ({ moduleUpdate: vi.fn(), getModules: () => [], getModuleMcps: () => [] }));
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: () => grants.held,
        getLastGrantTime: () => Date.now(),
        recordPermissionGrants: vi.fn(),
    }),
);

import { alertConfirm } from "src/ts/alert";
import { fetchNative, globalFetch } from "src/ts/globalApi.svelte";
import { hasher } from "src/ts/parser/parser.svelte";
import { PLUGIN_STREAM_READ_TIMEOUT_MS, SandboxHost, UNREAD_PLUGIN_STREAM_TIMEOUT_MS } from "./factory";
import {
    disposeChatInstance,
    executePluginV3,
    getV3PluginInstance,
    loadV3Plugins,
    startChatInstance,
} from "./v3.svelte";

type Reply = {
    data: {
        type: string;
        reqId: string;
        error?: string;
        result?: {
            __type: string;
            __specialType: string;
            value: { __type: string; portIndex: number } | null;
            init: { status: number };
        };
    };
    ports: MessagePort[];
};

const url = "https://example.test/plugin-stream";
let guest: Window;
let host: SandboxHost;
let iframe: HTMLIFrameElement;
/** A new name for each test: the page remembers a plugin's permission answers by its name. */
let pluginName = "";
let pluginCount = 0;
let replyToGuest: (reply: Reply) => void;
const guestPorts = new Set<MessagePort>();
const send = (data: object) => window.dispatchEvent(new MessageEvent("message", { source: guest, data }));
const callNativeFetch = (abortId: string) => {
    const reply = new Promise<Reply>((resolve) => {
        replyToGuest = resolve;
    });
    send({
        type: "CALL_ROOT",
        reqId: abortId,
        method: "nativeFetch",
        args: [url, { signal: { __type: "ABORT_SIGNAL_REF", abortId, aborted: false } }],
    });
    return reply;
};
const bodyPort = (reply: Reply) => {
    expect(reply.data.error).toBeUndefined();
    expect(reply.data.result).toMatchObject({
        __type: "CALLBACK_STREAMS",
        __specialType: "Response",
        value: { __type: "STREAM_PORT", portIndex: 0 },
        init: { status: 200 },
    });
    expect(reply.ports).toHaveLength(1);
    return reply.ports[reply.data.result!.value!.portIndex];
};
const pull = (port: MessagePort) =>
    new Promise<{ done: boolean; value?: Uint8Array; error?: string }>((resolve) => {
        port.onmessage = (event) => {
            port.onmessage = null;
            resolve(event.data);
        };
        port.start();
        port.postMessage({ pull: true });
    });
const hostSignal = () => vi.mocked(fetchNative).mock.calls.at(-1)![1]!.signal!;

beforeEach(async () => {
    vi.mocked(fetchNative).mockReset();
    vi.mocked(globalFetch).mockReset();
    grants.held = true;
    // Use real MessagePorts; only the iframe's guest endpoint is simulated.
    vi.stubGlobal("MessageChannel", NodeMessageChannel);
    vi.stubGlobal("MessagePort", NodeMessagePort);
    if (typeof ImageBitmap === "undefined") vi.stubGlobal("ImageBitmap", class {});
    guest = {
        postMessage(data: Reply["data"], _origin: string, ports: MessagePort[] = []) {
            for (const port of ports) guestPorts.add(port);
            replyToGuest({ data, ports });
        },
    } as unknown as Window;
    vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue(guest);
    // happy-dom must not execute a second guest: the tests speak its protocol below.
    vi.spyOn(HTMLIFrameElement.prototype, "srcdoc", "set").mockImplementation(() => {});
    const run = SandboxHost.prototype.run;
    vi.spyOn(SandboxHost.prototype, "run").mockImplementation(function (this: SandboxHost, ...args) {
        host = this;
        iframe = args[0] as HTMLIFrameElement;
        return run.apply(this, args);
    });
    pluginName = `native-fetch-abort-${++pluginCount}`;
    // Its frame starts without the hash then, and a test can hold the one of a call.
    vi.mocked(hasher).mockRejectedValueOnce(new Error("no digest"));
    await executePluginV3({ name: pluginName, version: "3.0", script: "" } as never);
    send({ type: "SCRIPT_SETTLED" });
});

afterEach(async () => {
    vi.useRealTimers();
    await loadV3Plugins([]);
    for (const port of guestPorts) port.close();
    guestPorts.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("nativeFetch aborts through SandboxHost", () => {
    it("aborts the host fetch after headers while the guest is reading the body", async () => {
        // The cancel crosses a real MessagePort: await the body's cancel itself, not a bounded poll.
        let bodyCancelled!: () => void;
        const cancelledOnce = new Promise<void>((resolve) => (bodyCancelled = resolve));
        const cancelled = vi.fn(() => bodyCancelled());
        vi.mocked(fetchNative).mockResolvedValue(
            new Response(
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode("first chunk"));
                    },
                    cancel: cancelled,
                }),
            ),
        );
        const reply = await callNativeFetch("reading-body");
        expect(reply.data).toMatchObject({ type: "RESPONSE", reqId: "reading-body" });
        const port = bodyPort(reply);
        const signal = hostSignal();
        const aborted = vi.fn();
        signal.addEventListener("abort", aborted);
        expect(signal.aborted).toBe(false);
        const chunk = await pull(port);
        expect(chunk.done).toBe(false);
        expect(new TextDecoder().decode(chunk.value)).toBe("first chunk");

        send({ type: "ABORT_SIGNAL", abortId: "reading-body" });
        expect(signal.aborted).toBe(true);
        expect(aborted).toHaveBeenCalledTimes(1);
        port.postMessage({ cancel: true });
        await cancelledOnce;
        expect(cancelled).toHaveBeenCalledTimes(1);
    });

    it("ignores late aborts after body completion, a bodyless response or a thrown fetch", async () => {
        for (const outcome of ["finished", "bodyless", "thrown"] as const) {
            if (outcome === "thrown") vi.mocked(fetchNative).mockRejectedValueOnce(new Error("fetch failed"));
            else vi.mocked(fetchNative).mockResolvedValueOnce(new Response(outcome === "finished" ? "done" : null));

            const reply = await callNativeFetch(outcome);
            expect(reply.data).toMatchObject({ type: "RESPONSE", reqId: outcome });
            if (outcome === "finished") {
                const port = bodyPort(reply);
                const chunk = await pull(port);
                expect(chunk.done).toBe(false);
                expect(new TextDecoder().decode(chunk.value)).toBe("done");
                expect(await pull(port)).toEqual({ done: true });
            } else {
                expect(reply.ports).toEqual([]);
                if (outcome === "thrown") expect(reply.data.error).toBe("fetch failed");
                else {
                    expect(reply.data.error).toBeUndefined();
                    expect(reply.data.result).toMatchObject({ __specialType: "Response", value: null });
                }
            }

            const signal = hostSignal();
            const aborted = vi.fn();
            signal.addEventListener("abort", aborted);
            expect(signal.aborted, outcome).toBe(false);
            send({ type: "ABORT_SIGNAL", abortId: outcome });
            expect(signal.aborted, outcome).toBe(false);
            expect(aborted, outcome).not.toHaveBeenCalled();
        }
    });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const bodyOf = (chunks: string[], cancel: () => void) =>
    new Response(
        new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(bytes(chunk));
            },
            cancel,
        }),
    );
const signalRef = (abortId: string) => ({ signal: { __type: "ABORT_SIGNAL_REF", abortId, aborted: false } });

describe("unread nativeFetch bodies expire", () => {
    it("cancels a body the plugin never pulls from at 60 s and tells the plugin why", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const cancelled = vi.fn();
        vi.mocked(fetchNative).mockResolvedValue(bodyOf(["never read"], cancelled));
        const port = bodyPort(await callNativeFetch("unread"));
        const received: unknown[] = [];
        // Fake timers do not deliver port messages: latch the first one before the deadline passes.
        const firstMessage = new Promise<void>((resolve) => {
            port.onmessage = (event) => {
                received.push(event.data);
                resolve();
            };
        });
        port.start();

        await vi.advanceTimersByTimeAsync(UNREAD_PLUGIN_STREAM_TIMEOUT_MS - 1);
        expect(cancelled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(cancelled).toHaveBeenCalledTimes(1);
        await firstMessage;
        expect(received).toEqual([{ done: true, error: "Unread plugin response expired" }]);

        // The stream's end released the call's abort controller.
        const signal = hostSignal();
        send({ type: "ABORT_SIGNAL", abortId: "unread" });
        expect(signal.aborted).toBe(false);
    });

    it("keeps delivering chunks while the plugin pulls before each idle deadline", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const cancelled = vi.fn();
        const chunks = ["first", "second", "third"];
        vi.mocked(fetchNative).mockResolvedValue(bodyOf(chunks, cancelled));
        const port = bodyPort(await callNativeFetch("pulled"));

        for (const expected of chunks) {
            await vi.advanceTimersByTimeAsync(UNREAD_PLUGIN_STREAM_TIMEOUT_MS - 1);
            const chunk = await pull(port);
            expect(chunk.done).toBe(false);
            expect(new TextDecoder().decode(chunk.value)).toBe(expected);
            expect(host.isIdle()).toBe(false);
        }
        expect(cancelled).not.toHaveBeenCalled();
    });

    it.each([
        { stalled: false, timeout: UNREAD_PLUGIN_STREAM_TIMEOUT_MS, error: "Unread plugin response expired" },
        { stalled: true, timeout: PLUGIN_STREAM_READ_TIMEOUT_MS, error: "Plugin response read timed out" },
    ])("releases a partially read body with $error", async ({ stalled, timeout, error }) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const cancelled = vi.fn();
        let startedReading!: () => void;
        const reading = new Promise<void>((resolve) => {
            startedReading = resolve;
        });
        vi.mocked(fetchNative).mockResolvedValue(
            new Response(
                new ReadableStream<Uint8Array>(
                    {
                        start(controller) {
                            controller.enqueue(bytes("first"));
                        },
                        pull() {
                            startedReading();
                        },
                        cancel: cancelled,
                    },
                    { highWaterMark: 0 },
                ),
            ),
        );
        const port = bodyPort(await callNativeFetch("partial"));
        expect(await pull(port)).toMatchObject({ done: false, value: bytes("first") });
        const message = stalled
            ? pull(port)
            : new Promise((resolve) => {
                  port.onmessage = (event) => resolve(event.data);
              });
        if (stalled) await reading;

        expect(host.isIdle()).toBe(false);
        await vi.advanceTimersByTimeAsync(timeout - 1);
        expect(cancelled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(await message).toEqual({ done: true, error });
        expect(host.isIdle()).toBe(true);
    });
});

describe("terminate ends host calls", () => {
    it("aborts a nativeFetch without a guest signal when unloaded before headers arrive", async () => {
        let resolveFetch!: (response: Response) => void;
        let fetchStarted!: () => void;
        const started = new Promise<void>((resolve) => (fetchStarted = resolve));
        vi.mocked(fetchNative).mockImplementationOnce(
            () =>
                new Promise<Response>((resolve) => {
                    resolveFetch = resolve;
                    fetchStarted();
                }),
        );
        replyToGuest = () => {};
        send({ type: "CALL_ROOT", reqId: "unsignalled", method: "nativeFetch", args: [url] });
        await started;
        const signal = hostSignal();
        try {
            expect(signal).toBeDefined();
            expect(signal.aborted).toBe(false);
            await loadV3Plugins([]);
            expect(signal.aborted).toBe(true);
        } finally {
            resolveFetch(new Response(null, { status: 204 }));
        }
    });

    it("aborts a nativeFetch still waiting for headers, and bridges nothing when it resolves later", async () => {
        let resolveFetch!: (response: Response) => void;
        vi.mocked(fetchNative).mockImplementationOnce(
            () =>
                new Promise<Response>((resolve) => {
                    resolveFetch = resolve;
                }),
        );
        const replies: Reply[] = [];
        replyToGuest = (reply) => replies.push(reply);
        send({ type: "CALL_ROOT", reqId: "late", method: "nativeFetch", args: [url, signalRef("late")] });
        await vi.waitFor(() => expect(fetchNative).toHaveBeenCalledTimes(1));
        const signal = hostSignal();
        expect(signal.aborted).toBe(false);

        let channels = 0;
        vi.stubGlobal(
            "MessageChannel",
            class extends NodeMessageChannel {
                constructor() {
                    super();
                    channels++;
                }
            },
        );
        await loadV3Plugins([]);
        expect(signal.aborted).toBe(true);

        // A fetch that ignores its signal still resolves; its body is cancelled, never bridged.
        const cancelled = vi.fn();
        resolveFetch(bodyOf(["late"], cancelled));
        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
        expect(channels).toBe(0);
        expect(replies.filter((reply) => reply.data.reqId === "late")).toEqual([]);
    });
});

describe("requests of a plugin that ends", () => {
    const sentRequests = () => [...vi.mocked(fetchNative).mock.calls, ...vi.mocked(globalFetch).mock.calls];
    // Nothing here waits for I/O: a request still on its way is sent before the next event-loop turn.
    const settle = () => setImmediate();

    function latch<T = void>() {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>((done) => (resolve = done));
        return { promise, resolve };
    }
    /** Stands in for one awaited step: `reached` resolves once the request waits there, until `release`. */
    function heldStep<T>(value: T) {
        const reached = latch();
        const held = latch<T>();
        const step = () => {
            reached.resolve();
            return held.promise;
        };
        return { step, reached: reached.promise, release: () => held.resolve(value) };
    }
    const call = (reqId: string, method: string, args: unknown[]) => {
        const reply = new Promise<Reply>((resolve) => {
            replyToGuest = (message) => {
                if (message.data.type === "RESPONSE" && message.data.reqId === reqId) resolve(message);
            };
        });
        send({ type: "CALL_ROOT", reqId, method, args });
        return reply;
    };
    /** Begins unloading with an `onUnload` callback that keeps the sandbox alive until `finish`. */
    async function beginUnload() {
        await call("register", "onUnload", [{ __type: "CALLBACK_REF", id: "cleanup", sendCount: 1 }]);
        return () => {
            const invoked = latch<string>();
            replyToGuest = ({ data }) => {
                if (data.type === "INVOKE_CALLBACK") invoked.resolve(data.reqId);
            };
            const unloading = loadV3Plugins([]);
            return async () => {
                send({ type: "CALLBACK_RETURN", reqId: await invoked.promise });
                await unloading;
            };
        };
    }

    describe.each(["nativeFetch", "risuFetch"])("%s", (method) => {
        it.each(["permission hash", "consent prompt"])("is not sent once terminated during its %s", async (stage) => {
            const hash = heldStep("hash");
            const consent = heldStep(true);
            const waiting = stage === "permission hash" ? hash : consent;
            if (waiting === hash) vi.mocked(hasher).mockImplementationOnce(hash.step);
            else {
                grants.held = false;
                vi.mocked(alertConfirm).mockImplementationOnce(consent.step);
            }
            void call("held", method, [url]);
            await waiting.reached;
            host.terminate();
            waiting.release();
            await settle();
            expect(sentRequests()).toEqual([]);
        });

        it("is refused while the plugin's onUnload callback is awaited", async () => {
            const unload = await beginUnload();
            const finish = unload();
            const reply = await call("during-unload", method, [url]);
            await finish();
            expect(reply.data.error).toEqual(expect.any(String));
            expect(sentRequests()).toEqual([]);
        });

        it("is not sent by a chat instance disposed during its permission hash", async () => {
            const [mainFrame, mainGuest] = [iframe, guest];
            // A window of its own, so that its calls reach only its own sandbox.
            guest = { postMessage: mainGuest.postMessage } as unknown as Window;
            vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockImplementation(function (
                this: HTMLIFrameElement,
            ) {
                return this === mainFrame ? mainGuest : guest;
            });
            const main = getV3PluginInstance(pluginName)!;
            const chat = startChatInstance(main, { chaId: "character", chatId: "chat" });
            const hash = heldStep("hash");
            vi.mocked(hasher).mockImplementationOnce(hash.step);
            void call("held", method, [url]);
            await hash.reached;
            await disposeChatInstance(chat);
            hash.release();
            await settle();
            expect(sentRequests()).toEqual([]);
        });
    });

    it.each(["unloading", "termination"])(
        "a nativeFetch is not sent when %s begins while its Blob is read",
        async (end) => {
            const unload = await beginUnload();
            const body = heldStep(new ArrayBuffer(4));
            vi.spyOn(Blob.prototype, "arrayBuffer").mockImplementationOnce(body.step);
            void call("blob", "nativeFetch", [url, { method: "POST", body: new Blob(["body"]) }]);
            await body.reached;
            const finish = end === "unloading" ? unload() : undefined;
            if (!finish) host.terminate();
            body.release();
            await settle();
            const sent = sentRequests();
            await finish?.();
            expect(sent).toEqual([]);
        },
    );

    it.each([
        { signals: "no signal", options: undefined },
        { signals: "a signal of the guest", options: { abortSignal: signalRef("running").signal } },
    ])("a running risuFetch with $signals is aborted by termination", async ({ options }) => {
        const started = latch<AbortSignal | undefined>();
        vi.mocked(globalFetch).mockImplementationOnce((_url, request) => {
            started.resolve(request?.abortSignal);
            return new Promise(() => {});
        });
        void call("running", "risuFetch", [url, options]);
        const signal = await started.promise;
        expect(signal?.aborted).toBe(false);
        await loadV3Plugins([]);
        expect(signal?.aborted).toBe(true);
    });
});
