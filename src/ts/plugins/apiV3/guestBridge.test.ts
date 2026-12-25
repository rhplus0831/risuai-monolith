// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getEventListeners } from "node:events";
import path from "node:path";
import { createContext, runInContext } from "node:vm";
import ts from "typescript";
import { SandboxHost } from "./factory";
import { codeServerPolicy } from "./pluginFramePolicy";
import { controlCollection } from "./tests/controlledCollection";
import { createGuestDocument, srcdocScripts } from "./tests/guestDocument";

// Close the fixture's endpoints even when a read or the callback under test never settles.
const fixturePorts: MessagePort[] = [];
function testChannel() {
    const channel = new MessageChannel();
    fixturePorts.push(channel.port1, channel.port2);
    return channel;
}

const guestGlobals = new Map(
    ["HTMLIFrameElement", "window", "ImageBitmap", "FinalizationRegistry", "WeakRef"].map((name) => [
        name,
        Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
);
function restoreGuestGlobals(names: string[]) {
    for (const name of names) {
        const descriptor = guestGlobals.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
}

// The guest half of the sandbox RPC (`GUEST_BRIDGE_SCRIPT`) as the iframe runs it: taken from the
// srcdoc `SandboxHost.run` writes, then evaluated over a fake window. Node's own `ReadableStream`,
// `Response`, and `MessageChannel` stand in for the iframe's, and `createGuestDocument` for its
// document. The srcdoc carries two scripts: the main one (the bridge, which then runs the plugin's
// code as a script element of its own, reporting `SCRIPT_SETTLED` once both settled) and a fallback
// that reports it when the main one never ran.

class FakeIframe {
    style = {};
    sandbox = { add() {} };
    contentWindow: Window | null = null;
    srcdoc = "";
    setAttribute() {}
    addEventListener() {}
    remove() {}
}

type SrcdocScript = ReturnType<typeof srcdocScripts>[number];

function guestHtml(userCode = ""): string {
    const iframe = new FakeIframe();
    vi.stubGlobal("HTMLIFrameElement", FakeIframe);
    vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
    try {
        const host = new SandboxHost({});
        host.run(iframe as unknown as HTMLIFrameElement, userCode);
        host.terminate();
    } finally {
        restoreGuestGlobals(["HTMLIFrameElement", "window"]);
    }
    return iframe.srcdoc;
}

function guestScripts(userCode = ""): { main: SrcdocScript; fallback: SrcdocScript } {
    const scripts = srcdocScripts(guestHtml(userCode));
    if (scripts.length !== 2) throw new Error(`expected two guest scripts in the srcdoc, found ${scripts.length}`);
    return { main: scripts[0], fallback: scripts[1] };
}

type HostMessage = {
    type: string;
    reqId: string;
    ids?: string[];
    method?: string;
    args?: unknown[];
    result?: unknown;
    error?: string;
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

/**
 * Runs the main script. The srcdoc rethrows a failed plugin script on purpose (the iframe's console
 * shows it); with `throws`, the promise that rethrow rejects gets a handler here, since Node would
 * otherwise report it as an unhandled rejection. The script's own `.then` runs synchronously at
 * evaluation, so the patch is in place only for that call.
 */
function evaluateMain(main: SrcdocScript, evaluate: (code: string, document: object) => void, throws: boolean) {
    const guest = createGuestDocument(evaluate);
    const run = () => {
        guest.runParsed(main);
        return guest;
    };
    if (!throws) return run();
    const originalThen = Promise.prototype.then;
    Promise.prototype.then = function (this: Promise<unknown>, onFulfilled?: any, onRejected?: any) {
        const chained = originalThen.call(this, onFulfilled, onRejected);
        originalThen.call(chained, undefined, () => {});
        return chained;
    } as typeof originalThen;
    try {
        return run();
    } finally {
        Promise.prototype.then = originalThen;
    }
}

/**
 * With `sharedGlobal`, every script of the srcdoc runs in one VM context whose global object is the
 * guest window, as a browser runs them: they then share their top-level declarations too.
 */
async function startGuest(
    userCode = "",
    options: { throws?: boolean; sharedGlobal?: boolean; window?: Record<string, unknown> } = {},
) {
    const listeners: ((event: { data: unknown; ports: MessagePort[]; source: unknown }) => Promise<void>)[] = [];
    const calls: HostMessage[] = [];
    const posts: { message: HostMessage; ports: MessagePort[] }[] = [];
    const initialized = deferred<void>();
    /** Reports a file the frame's policy blocked, as the browser does. */
    let blockFile!: (event: { effectiveDirective: string; blockedURI: string; originalPolicy: string }) => void;
    // The host's messages come from the guest's parent window, as `SandboxHost` posts them.
    const deliver = (data: unknown, ports: MessagePort[] = [], source: unknown = guestWindow.parent) => {
        return Promise.all(listeners.map((listener) => listener({ data, ports, source })));
    };
    const guestWindow: Record<string, any> = {
        parent: {
            postMessage(message: HostMessage, _origin: string, transferables: Transferable[] = []) {
                calls.push(message);
                const ports = transferables.filter((value): value is MessagePort => value instanceof MessagePort);
                fixturePorts.push(...ports);
                posts.push({ message, ports });
                // The bridge's start-up calls: no cached properties, no aliases.
                if (message.method === "_getPropertiesForInitialization")
                    queueMicrotask(() => deliver({ type: "RESPONSE", reqId: message.reqId, result: { list: [] } }));
                if (message.method === "_getAliases")
                    queueMicrotask(() => {
                        void deliver({ type: "RESPONSE", reqId: message.reqId, result: {} });
                        initialized.resolve();
                    });
            },
        },
        addEventListener(type: string, listener: (typeof listeners)[number]) {
            if (type === "message") listeners.push(listener);
            if (type === "securitypolicyviolation") blockFile = listener as unknown as typeof blockFile;
        },
        postMessage() {},
        ...options.window,
    };
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { main, fallback } = guestScripts(userCode);
    // Node has no ImageBitmap; the bridge's transferable scan checks for it.
    vi.stubGlobal("ImageBitmap", class {});
    let evaluate = (code: string, document: object) => {
        new Function("window", "document", code)(guestWindow, document);
    };
    if (options.sharedGlobal) {
        Object.assign(guestWindow, { window: guestWindow, console, MessagePort, ImageBitmap });
        createContext(guestWindow);
        evaluate = (code, document) => {
            guestWindow.document = document;
            runInContext(code, guestWindow);
        };
    }
    const { scripts, errors, runParsed } = evaluateMain(main, evaluate, options.throws ?? false);
    if (options.sharedGlobal) runParsed(fallback);
    await initialized.promise;
    const { nonce } = main;
    return {
        risuai: guestWindow.risuai,
        calls,
        posts,
        deliver,
        window: guestWindow,
        scripts,
        errors,
        nonce,
        blockFile,
    };
}

/** Connects both real RPC halves over in-memory windows, including structured cloning. */
function connectHost(guest: Awaited<ReturnType<typeof startGuest>>, api: Record<string, unknown>) {
    const host = new SandboxHost(api);
    let receiveOnHost!: (event: MessageEvent) => void;
    vi.stubGlobal("window", {
        addEventListener(_type: string, listener: typeof receiveOnHost) {
            receiveOnHost = listener;
        },
        removeEventListener() {},
    });
    vi.stubGlobal("HTMLIFrameElement", FakeIframe);
    const iframe = new FakeIframe();
    iframe.contentWindow = guest.window as unknown as Window;
    // Simulate the two window endpoints, including postMessage's structured clone and its transfer of
    // buffers, which refuses a buffer listed twice. Ports are handed over as they are.
    const clone = (message: unknown, transferables: Transferable[]) =>
        structuredClone(message, { transfer: transferables.filter((value) => value instanceof ArrayBuffer) });
    const portsOf = (transferables: Transferable[]) =>
        transferables.filter((value): value is MessagePort => value instanceof MessagePort);
    guest.window.postMessage = (message: unknown, _origin: string, transferables: Transferable[] = []) =>
        guest.deliver(clone(message, transferables), portsOf(transferables));
    const postToHost = guest.window.parent.postMessage;
    guest.window.parent.postMessage = (message: unknown, origin: string, transferables: Transferable[] = []) => {
        postToHost(message, origin, transferables);
        const data = clone(message, transferables);
        receiveOnHost({ data, ports: portsOf(transferables), source: guest.window } as unknown as MessageEvent);
    };
    host.run(iframe as unknown as HTMLIFrameElement, "");
    return host;
}

/** Register through the guest API, then invoke the callback with the host's wire-format signals. */
async function invokeProvider(
    guest: Awaited<ReturnType<typeof startGuest>>,
    callback: (...signals: AbortSignal[]) => unknown,
    abortIds: string[],
) {
    const registering = guest.risuai.addProvider("streaming provider", callback);
    const registration = guest.calls.at(-1)!;
    const ref = registration.args![1] as { __type: string; id: string };
    expect(ref.__type).toBe("CALLBACK_REF");
    await guest.deliver({ type: "RESPONSE", reqId: registration.reqId });
    await registering;
    await guest.deliver({
        type: "INVOKE_CALLBACK",
        reqId: "provider-call",
        id: ref.id,
        args: abortIds.map((abortId) => ({ __type: "ABORT_SIGNAL_REF", abortId, aborted: false })),
    });
    const response = guest.posts.find(
        ({ message }) => message.type === "CALLBACK_RETURN" && message.reqId === "provider-call",
    );
    expect(response).toBeDefined();
    return response!;
}

function pullFromGuest(port: MessagePort) {
    const next = new Promise<unknown>((resolve) => {
        port.onmessage = (event) => resolve(event.data);
    });
    port.postMessage({ pull: true });
    return next;
}

function stubFinalizationRegistry() {
    const registrations: { target: object; heldValue: string }[] = [];
    let cleanup!: (id: string) => void;
    vi.stubGlobal(
        "FinalizationRegistry",
        class {
            constructor(callback: typeof cleanup) {
                cleanup = callback;
            }
            register(target: object, heldValue: string) {
                registrations.push({ target, heldValue });
            }
        },
    );
    return { registrations, finalize: (id: string) => cleanup(id) };
}

async function remoteResult(guest: Awaited<ReturnType<typeof startGuest>>, pending: Promise<any>, id: string) {
    const call = guest.calls.at(-1)!;
    await guest.deliver({ type: "RESPONSE", reqId: call.reqId, result: { __type: "REMOTE_REF", id } });
    return pending;
}

const settledReports = (calls: HostMessage[]) => calls.filter((call) => call.type === "SCRIPT_SETTLED");
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
    for (const port of fixturePorts.splice(0)) port.close();
    vi.restoreAllMocks();
    restoreGuestGlobals([...guestGlobals.keys()]);
});

describe("the guest bridge's remote instance lifetime", () => {
    it("registers result and callback proxies for finalization with only their ref ids", async () => {
        const registry = stubFinalizationRegistry();
        const guest = await startGuest();
        const root = await remoteResult(guest, guest.risuai.getRootDocument(), "document");
        const element = await remoteResult(guest, root.createElement("div"), "element");
        let records: unknown;
        const registering = guest.risuai.createMutationObserver((value: unknown) => {
            records = value;
        });
        const registration = guest.calls.at(-1)!;
        const callback = registration.args![0] as { id: string };
        await guest.deliver({ type: "RESPONSE", reqId: registration.reqId });
        await registering;
        await guest.deliver({
            type: "INVOKE_CALLBACK",
            reqId: "mutation-callback",
            id: callback.id,
            args: [{ __type: "REMOTE_REF", id: "records" }],
        });

        expect(registry.registrations.map(({ heldValue }) => heldValue)).toEqual(["document", "element", "records"]);
        for (const [index, proxy] of [root, element, records].entries()) {
            expect(registry.registrations[index].target).toBe(proxy);
        }
    });

    it("batches finalized refs once per microtask burst without releasing an id again", async () => {
        const registry = stubFinalizationRegistry();
        const guest = await startGuest();
        const ids = ["first", "second", "third", "later"];
        for (const id of ids) await remoteResult(guest, guest.risuai.getRootDocument(), id);
        const releases = () => guest.calls.filter((message) => message.type === "RELEASE_INSTANCE");

        // Simulate each registered proxy being finalized once; no real garbage collection is involved.
        for (const id of ids.slice(0, 3)) registry.finalize(id);
        expect(releases()).toEqual([]);
        await Promise.resolve();
        expect(releases()).toEqual([{ type: "RELEASE_INSTANCE", ids: expect.arrayContaining(ids.slice(0, 3)) }]);
        expect(releases()[0].ids).toHaveLength(3);

        registry.finalize(ids[3]);
        expect(releases()).toHaveLength(1);
        await Promise.resolve();
        expect(releases()).toEqual([
            { type: "RELEASE_INSTANCE", ids: expect.arrayContaining(ids.slice(0, 3)) },
            { type: "RELEASE_INSTANCE", ids: ["later"] },
        ]);
        expect(
            releases()
                .flatMap(({ ids }) => ids)
                .sort(),
        ).toEqual([...ids].sort());
    });
});

describe("the guest bridge's callback lifetime", () => {
    async function register(guest: Awaited<ReturnType<typeof startGuest>>, callback: () => unknown) {
        const registering = guest.risuai.keep(callback);
        const call = guest.calls.at(-1)!;
        await guest.deliver({ type: "RESPONSE", reqId: call.reqId });
        await registering;
        return call.args![0] as { __type: "CALLBACK_REF"; id: string; sendCount: number };
    }

    it("answers a finalized host wrapper's callback invocation with the unknown-callback error", async () => {
        const guest = await startGuest();
        const collection = controlCollection();
        let wrapper!: () => Promise<unknown>;
        const host = connectHost(guest, {
            keep: (fn: typeof wrapper) => {
                wrapper = fn;
            },
        });
        try {
            const callback = vi.fn(() => "before release");
            await guest.risuai.keep(callback);
            const ref = guest.calls.find((call) => call.method === "keep")!.args![0] as { id: string };
            await expect(wrapper()).resolves.toBe("before release");
            collection.collect(wrapper)();

            await guest.deliver({ type: "INVOKE_CALLBACK", id: ref.id, reqId: "released" });
            expect(guest.calls.at(-1)).toEqual({
                type: "CALLBACK_RETURN",
                reqId: "released",
                error: "Callback not found or released",
            });
            expect(callback).toHaveBeenCalledTimes(1);
        } finally {
            host.terminate();
        }
    });

    it("keeps a callback callable when a release predates its latest send", async () => {
        const guest = await startGuest();
        const callback = () => "sent again";
        const first = await register(guest, callback);
        await register(guest, callback);
        await guest.deliver({ type: "RELEASE_CALLBACK", id: first.id, sendCount: first.sendCount });

        await guest.deliver({ type: "INVOKE_CALLBACK", id: first.id, reqId: "resent" });
        expect(guest.calls.at(-1)).toEqual({ type: "CALLBACK_RETURN", reqId: "resent", result: "sent again" });
    });

    it("re-registers a held callback with the same id and a higher count after release", async () => {
        const guest = await startGuest();
        const callback = () => "registered again";
        const first = await register(guest, callback);
        await guest.deliver({ type: "RELEASE_CALLBACK", id: first.id, sendCount: first.sendCount });
        const second = await register(guest, callback);
        expect(second).toEqual({ ...first, sendCount: first.sendCount + 1 });

        await guest.deliver({ type: "INVOKE_CALLBACK", id: second.id, reqId: "restored" });
        expect(guest.calls.at(-1)).toEqual({ type: "CALLBACK_RETURN", reqId: "restored", result: "registered again" });
    });
});

describe("the guest bridge's data copies", () => {
    it("registers the provider without sending its unused legacy tokenizer callback", async () => {
        const guest = await startGuest();
        const addProvider = vi.fn();
        const host = connectHost(guest, { addProvider });
        const tokenizerFunc = vi.fn(() => [1]);
        const options = Object.freeze({ tokenizer: "custom", tokenizerFunc, model: { name: "Example" } });
        const provider = vi.fn(async () => ({ success: true, content: "hello" }));
        try {
            await guest.risuai.addProvider("example", provider, options);
            const [name, registered, forwarded] = addProvider.mock.calls[0];
            expect(name).toBe("example");
            expect(forwarded).toStrictEqual({ tokenizer: "custom", model: options.model });
            expect(options.tokenizerFunc).toBe(tokenizerFunc);
            await expect(registered({ mode: "v3" })).resolves.toEqual({ success: true, content: "hello" });
            expect(provider).toHaveBeenCalledWith({ mode: "v3" });
            expect(tokenizerFunc).not.toHaveBeenCalled();
        } finally {
            host.terminate();
        }
    });

    it("passes remote callback arguments as proxies whose host method calls resolve", async () => {
        const guest = await startGuest();
        const registering = guest.risuai.createMutationObserver(async (records: { length(): Promise<number> }) =>
            records.length(),
        );
        const registration = guest.calls.at(-1)!;
        const callback = registration.args![0] as { __type: string; id: string };
        expect(callback.__type).toBe("CALLBACK_REF");
        await guest.deliver({ type: "RESPONSE", reqId: registration.reqId });
        await registering;

        const invoking = guest.deliver({
            type: "INVOKE_CALLBACK",
            reqId: "mutation-callback",
            id: callback.id,
            args: [{ __type: "REMOTE_REF", id: "mutation-records" }],
        });
        const call = guest.calls.at(-1)!;
        expect(call).toMatchObject({
            type: "CALL_INSTANCE",
            id: "mutation-records",
            method: "length",
            args: [],
        });
        await guest.deliver({ type: "RESPONSE", reqId: call.reqId, result: 1 });
        await invoking;
        expect(guest.calls.find((message) => message.type === "CALLBACK_RETURN")).toEqual({
            type: "CALLBACK_RETURN",
            reqId: "mutation-callback",
            result: 1,
        });
    });

    it("type-checks the declared legacy calls and awaits remote createElement instances across the guest bridge", async () => {
        const declaration = path.resolve(import.meta.dirname, "risuai.d.ts");
        const virtualFile = path.resolve(import.meta.dirname, "guest-api-contract.ts");
        const source = `async function pluginCalls() {
            const buffered: { ok: boolean; data: unknown; headers: Record<string, string>; status: number } =
                await risuai.risuFetch('https://example.test', { method: 'POST', body: { text: 'hello' },
                    headers: { Accept: 'application/json' }, abortSignal: new AbortController().signal,
                    requestTimeoutMs: 100, networkRoute: 'local_network', plainFetchForce: true,
                    plainFetchDeforce: false, rawResponse: false, useRisuToken: true, chatId: 'chat', interceptor: 'plugin' });
            const panel: UIPartResponse = await risuai.setChatPanel('<p>panel</p>', { id: 'panel', className: 'panel' });
            await risuai.setChatPanel(null);
            await risuai.saveSecretHeader('key', 'value');
            await risuai.saveSecretHeader('key', ['value']);
            // @ts-expect-error The runtime accepts only key and value.
            await risuai.saveSecretHeader('key', 'Bearer', 'value');
            // @ts-expect-error Reading an image requires a filename.
            await risuai.readImage();
            const bytes: Uint8Array | null = await risuai.readImage("assets/photo.png");
            const logs = await risuai.getFetchLogs();
            logs?.push({ url: '', body: undefined, response: '', status: undefined });
            for (const entry of logs ?? []) {
                const response: string = entry.response;
                const status: number | undefined = entry.status;
                // @ts-expect-error The host omits the log date.
                entry.timestamp;
                // @ts-expect-error The host exposes no error field.
                entry.error;
            }
            await risuai.addProvider('test', async ({ mode }) => {
                const version: 'v3' = mode;
                return { success: true, content: '' };
            });
            const reply = await risuai.runLLMModel({ messages: [], mode: 'model' });
            // @ts-expect-error Even a buffered reply wraps the text in a result object.
            const raw: string = reply;
            if (reply.type === 'streaming') {
                const stream: ReadableStream<Record<string, string>> = reply.result;
            } else if (reply.type === 'multiline') {
                const lines: ['user' | 'char', string][] = reply.result;
            } else {
                const text: string = reply.result;
            }
            const callTool: Parameters<typeof risuai.registerMCP>[2] = async () => [
                { type: 'resource_link', uri: 'file:///notes', name: 'Notes' },
                { type: 'resource_link', uri: 'file:///guide', name: 'Guide', mimeType: 'text/plain' },
            ];
            // @ts-expect-error Resource links require a name.
            const unnamed: MCPToolCallContent = { type: 'resource_link', uri: 'file:///notes' };
            const root = await risuai.getRootDocument();
            if (!root) return;
            const pending: Promise<SafeElement> = root.createElement('div');
            const element: SafeElement = await pending;
            await element.setAttribute('title', String(buffered.status));
            const rects: DOMRect[] = await element.getClientRects();
        }`;
        const options: ts.CompilerOptions = {
            noEmit: true,
            skipLibCheck: true,
            strict: true,
            target: ts.ScriptTarget.ES2023,
            lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
            types: [],
        };
        const compilerHost = ts.createCompilerHost(options);
        const originalGetSourceFile = compilerHost.getSourceFile.bind(compilerHost);
        compilerHost.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
            file === virtualFile
                ? ts.createSourceFile(file, source, ts.ScriptTarget.ES2023, true)
                : originalGetSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
        const program = ts.createProgram([declaration, virtualFile], options, compilerHost);
        expect(
            ts
                .getPreEmitDiagnostics(program)
                .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
        ).toEqual([]);

        const guest = await startGuest();
        const gettingRoot = guest.risuai.getRootDocument();
        const rootCall = guest.calls.at(-1)!;
        await guest.deliver({
            type: "RESPONSE",
            reqId: rootCall.reqId,
            result: { __type: "REMOTE_REF", id: "document" },
        });
        const root = await gettingRoot;
        const creating = root.createElement("div");
        expect(creating).toBeInstanceOf(Promise);
        const createCall = guest.calls.at(-1)!;
        expect(createCall).toMatchObject({
            type: "CALL_INSTANCE",
            id: "document",
            method: "createElement",
            args: ["div"],
        });
        await guest.deliver({
            type: "RESPONSE",
            reqId: createCall.reqId,
            result: { __type: "REMOTE_REF", id: "element" },
        });
        const element = await creating;
        const setting = element.setAttribute("title", "created asynchronously");
        const setCall = guest.calls.at(-1)!;
        expect(setCall).toMatchObject({
            type: "CALL_INSTANCE",
            id: "element",
            method: "setAttribute",
            args: ["title", "created asynchronously"],
        });
        await guest.deliver({ type: "RESPONSE", reqId: setCall.reqId });
        await setting;
    });

    it("preserves an own __proto__ data property in host results and guest callback returns", async () => {
        const guest = await startGuest();
        const data = () => JSON.parse('{"__proto__":{"stored":"plugin data"}}');
        let returnedOnHost: unknown;
        const host = connectHost(guest, {
            getStoredValue: data,
            async receiveCallback(callback: () => Promise<unknown>) {
                returnedOnHost = await callback();
            },
        });
        try {
            const receivedInGuest = await guest.risuai.getStoredValue();
            await guest.risuai.receiveCallback(data);
            for (const [receiver, value] of [
                ["guest", receivedInGuest],
                ["host", returnedOnHost],
            ] as const) {
                expect.soft(Object.hasOwn(value, "__proto__"), receiver).toBe(true);
                expect.soft(Object.getOwnPropertyDescriptor(value, "__proto__"), receiver).toMatchObject({
                    value: { stored: "plugin data" },
                });
                expect.soft(Object.getPrototypeOf(value), receiver).toBe(Object.prototype);
            }
        } finally {
            host.terminate();
        }
    });
});

describe("the guest bridge's message contents", () => {
    it("carries circular values and views sharing one buffer through calls, callbacks, and both their answers", async () => {
        type Shared = { name: string; self?: Shared; list?: Shared[]; head: Uint8Array; tail: Uint8Array };
        const shared = (name: string) => {
            const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
            const value: Shared = { name, head: new Uint8Array(buffer, 0, 2), tail: new Uint8Array(buffer, 2, 2) };
            value.self = value;
            value.list = [value];
            return value;
        };
        const received: Record<string, Shared> = {};
        const guest = await startGuest();
        const host = connectHost(guest, {
            async exchange(argument: Shared, callback: (value: Shared) => Promise<Shared>) {
                received.argument = argument;
                received.callbackResult = await callback(shared("callbackArgument"));
                return shared("result");
            },
        });
        try {
            received.result = await guest.risuai.exchange(shared("argument"), (value: Shared) => {
                received.callbackArgument = value;
                return shared("callbackResult");
            });
        } finally {
            host.terminate();
        }
        expect(Object.keys(received).sort()).toEqual(["argument", "callbackArgument", "callbackResult", "result"]);
        for (const [name, value] of Object.entries(received)) {
            expect.soft([...value.head, ...value.tail], name).toEqual([1, 2, 3, 4]);
            expect.soft(value.head.buffer, name).toBe(value.tail.buffer);
            // The receiver may rebuild the outermost object, so follow the cycle from the next one.
            const inner = value.self!;
            expect.soft([inner.name, inner.self === inner, inner.list![0] === inner], name).toEqual([name, true, true]);
        }
    });

    it("rejects a request that cannot be cloned and keeps neither its entry nor its abort listener", async () => {
        // What the bridge still holds for a request shows nowhere else, so watch the maps it creates.
        const OriginalMap = globalThis.Map;
        const maps: Map<unknown, unknown>[] = [];
        globalThis.Map = class<K, V> extends OriginalMap<K, V> {
            constructor(entries?: Iterable<readonly [K, V]> | null) {
                super(entries);
                maps.push(this);
            }
        } as MapConstructor;
        let guest: Awaited<ReturnType<typeof startGuest>>;
        try {
            guest = await startGuest();
        } finally {
            globalThis.Map = OriginalMap;
        }
        const lastRequest = () => guest.calls.findLast((call) => call.method === "store")!;
        const isPending = () => maps.some((map) => map.has(lastRequest().reqId));
        const host = connectHost(guest, { store: () => "stored" });
        try {
            const { signal } = new AbortController();
            const refused = guest.risuai.store({ signal, nested: { callback: () => {} } });
            await expect(refused).rejects.toMatchObject({ name: "DataCloneError" });
            expect(isPending()).toBe(false);
            expect(getEventListeners(signal, "abort")).toEqual([]);

            const accepted = guest.risuai.store({ nested: {} });
            expect(isPending()).toBe(true);
            await expect(accepted).resolves.toBe("stored");
        } finally {
            host.terminate();
        }
    });
});

describe("the guest bridge's message sources", () => {
    it("ignores an RPC response and its stream port from another window until the parent responds", async () => {
        const guest = await startGuest();
        const { port1: host, port2 } = testChannel();
        const received: unknown[] = [];
        const marker = { marker: "after the foreign response" };
        const marked = new Promise<void>((resolve) => {
            host.onmessage = (event) => {
                received.push(event.data);
                if (event.data.marker === marker.marker) resolve();
            };
        });
        const fetched: Promise<Response> = guest.risuai.nativeFetch("https://example.test/body");
        let state = "pending";
        void fetched.then(
            () => {
                state = "resolved";
            },
            () => {
                state = "rejected";
            },
        );
        const call = guest.calls.find((message) => message.method === "nativeFetch")!;
        const response = {
            type: "RESPONSE",
            reqId: call.reqId,
            result: {
                __type: "CALLBACK_STREAMS",
                __specialType: "Response",
                value: { __type: "STREAM_PORT", portIndex: 0 },
                init: { status: 200, statusText: "OK", headers: [] },
            },
        };

        guest.deliver(response, [port2], { postMessage() {} });
        // FIFO port delivery puts any guest messages before this marker; promise reactions
        // also finish before its message event, without waiting for a wall-clock delay.
        port2.postMessage(marker);
        await marked;
        expect.soft(received).toEqual([marker]);
        expect.soft(port2.onmessage).toBeNull();
        expect(state).toBe("pending");

        guest.deliver(response, [port2]);
        const result = await fetched;
        expect(result).toBeInstanceOf(Response);
        expect(result.status).toBe(200);
        expect(result.body).toBeInstanceOf(ReadableStream);
    });

    it("ignores an RPC error with a null source until the parent responds", async () => {
        const guest = await startGuest();
        const fetched: Promise<Response> = guest.risuai.nativeFetch("https://example.test/body");
        let state = "pending";
        void fetched.then(
            () => {
                state = "resolved";
            },
            () => {
                state = "rejected";
            },
        );
        const call = guest.calls.find((message) => message.method === "nativeFetch")!;

        guest.deliver({ type: "RESPONSE", reqId: call.reqId, error: "forged error" }, [], null);
        // A rejected RPC promise would run its reaction before this continuation.
        await Promise.resolve();
        expect(state).toBe("pending");

        guest.deliver({
            type: "RESPONSE",
            reqId: call.reqId,
            result: {
                __type: "CALLBACK_STREAMS",
                __specialType: "Response",
                value: null,
                init: { status: 204, statusText: "No Content", headers: [] },
            },
        });
        const result = await fetched;
        expect(result).toBeInstanceOf(Response);
        expect(result.status).toBe(204);
        expect(result.body).toBeNull();
    });
});

describe("the guest bridge's reconstructed streams", () => {
    it("pulls a nativeFetch body from the host only when the plugin reads it", async () => {
        const guest = await startGuest();
        const { port1: host, port2 } = testChannel();
        const received: unknown[] = [];
        // Port delivery takes real event-loop turns: each wait is a latch checked on every host message,
        // not a bounded poll.
        let onReceived = () => {};
        host.onmessage = (event) => {
            received.push(event.data);
            onReceived();
        };
        const arrived = (done: () => boolean) =>
            new Promise<void>((resolve) => {
                onReceived = () => {
                    if (done()) resolve();
                };
                onReceived();
            });
        // Everything the guest sends on its port arrives before a marker posted after it.
        const settled = async (marker: number) => {
            port2.postMessage({ marker });
            await arrived(() => received.some((message) => (message as { marker?: number }).marker === marker));
        };

        const fetched: Promise<Response> = guest.risuai.nativeFetch("https://example.test/body");
        const call = guest.calls.find((message) => message.method === "nativeFetch")!;
        guest.deliver(
            {
                type: "RESPONSE",
                reqId: call.reqId,
                result: {
                    __type: "CALLBACK_STREAMS",
                    __specialType: "Response",
                    value: { __type: "STREAM_PORT", portIndex: 0 },
                    init: { status: 200, statusText: "OK", headers: [] },
                },
            },
            [port2],
        );
        const response = await fetched;
        expect(response.status).toBe(200);

        // Unread: no pull, so the host's unread timer keeps running.
        await settled(1);
        expect(received).toEqual([{ marker: 1 }]);

        // Each read asks for one chunk.
        const reader = response.body!.getReader();
        const read = reader.read();
        await arrived(() => received.length >= 2);
        expect(received).toEqual([{ marker: 1 }, { pull: true }]);
        host.postMessage({ done: false, value: new TextEncoder().encode("chunk") });
        const chunk = await read;
        expect(new TextDecoder().decode(chunk.value)).toBe("chunk");
        await settled(2);
        expect(received).toEqual([{ marker: 1 }, { pull: true }, { marker: 2 }]);

        const end = reader.read();
        await arrived(() => received.length >= 4);
        // A surplus pull would arrive before this marker.
        await settled(3);
        expect(received).toEqual([{ marker: 1 }, { pull: true }, { marker: 2 }, { pull: true }, { marker: 3 }]);
        host.postMessage({ done: true });
        expect((await end).done).toBe(true);
    });
});

describe("the abort signals of a guest request", () => {
    /** Sends a request that carries two signals, and returns the ids the host knows them by. */
    async function request() {
        const guest = await startGuest();
        const controllers = [new AbortController(), new AbortController()];
        const [signal, other] = controllers.map((controller) => controller.signal);
        const answer: Promise<any> = guest.risuai.request({ signal, other });
        const call = guest.calls.at(-1)!;
        const refs = call.args![0] as Record<"signal" | "other", { abortId: string }>;
        const aborts = () => guest.calls.filter((message) => message.type === "ABORT_SIGNAL");
        const listeners = () => [signal, other].map((each) => getEventListeners(each, "abort").length);
        expect(listeners()).toEqual([1, 1]);
        const respond = (response: object, ports: MessagePort[] = []) =>
            guest.deliver({ type: "RESPONSE", reqId: call.reqId, ...response }, ports);
        return { answer, respond, controllers, refs, aborts, listeners };
    }

    it.each([
        { outcome: "an answer without streams", response: { result: { text: "done" } } },
        { outcome: "an empty answer", response: {} },
        { outcome: "an error answer", response: { error: "refused" } },
        {
            outcome: "an answer whose stream port is missing",
            response: { result: { body: { __type: "STREAM_PORT", portIndex: 0 } } },
        },
    ])("lose their listeners at $outcome", async ({ response }) => {
        const { answer, respond, controllers, aborts, listeners } = await request();
        const settled = answer.catch(() => {});
        await respond(response);
        await settled;
        expect(listeners()).toEqual([0, 0]);
        for (const controller of controllers) controller.abort();
        expect(aborts()).toEqual([]);
    });

    it.each(["done", "error", "cancel"] as const)(
        "are forwarded while a stream of the answer is open and lose their listeners after the last one's %s",
        async (ending) => {
            const { answer, respond, controllers, refs, aborts, listeners } = await request();
            const [first, last] = [testChannel(), testChannel()];
            await respond(
                {
                    result: {
                        first: { __type: "STREAM_PORT", portIndex: 0 },
                        last: { __type: "STREAM_PORT", portIndex: 1 },
                    },
                },
                [first.port2, last.port2],
            );
            const streams = (await answer) as Record<"first" | "last", ReadableStream>;
            first.port1.postMessage({ done: true });
            await streams.first.getReader().read();

            // One stream is still open, so both signals still serve the request.
            expect(listeners()).toEqual([1, 1]);
            controllers[1].abort();
            expect(aborts()).toEqual([{ type: "ABORT_SIGNAL", abortId: refs.other.abortId }]);

            if (ending === "cancel") {
                await streams.last.cancel();
            } else {
                last.port1.postMessage({ done: true, ...(ending === "error" ? { error: "upstream failed" } : {}) });
                const read = streams.last.getReader().read();
                if (ending === "error") await expect(read).rejects.toThrow("upstream failed");
                else await expect(read).resolves.toMatchObject({ done: true });
            }
            expect(listeners()).toEqual([0, 0]);
            controllers[0].abort();
            expect(aborts()).toHaveLength(1);
        },
    );
});

describe("the guest callback's abort signals", () => {
    it("forwards a host abort after the callback returned its still-open stream", async () => {
        const guest = await startGuest();
        let signal!: AbortSignal;
        const cancelled = deferred<void>();
        const response = await invokeProvider(
            guest,
            (abortSignal) => {
                signal = abortSignal;
                return new ReadableStream({
                    start: (controller) => controller.enqueue("partial response"),
                    cancel: () => cancelled.resolve(),
                });
            },
            ["request"],
        );
        expect(response.message.result).toEqual({ __type: "STREAM_PORT", portIndex: 0 });
        const [port] = response.ports;
        expect(await pullFromGuest(port)).toEqual({ done: false, value: "partial response" });
        expect(signal.aborted).toBe(false);
        await guest.deliver({ type: "ABORT_SIGNAL", abortId: "request" });
        expect(signal.aborted).toBe(true);
        port.postMessage({ cancel: true });
        await cancelled.promise;
    });

    it.each(["done", "error", "host cancel"] as const)(
        "keeps signals until every returned stream finishes and releases them after %s",
        async (ending) => {
            const guest = await startGuest();
            let signals!: AbortSignal[];
            let lastController!: ReadableStreamDefaultController;
            const cancelled = deferred<void>();
            const response = await invokeProvider(
                guest,
                (...received) => {
                    signals = received;
                    return {
                        first: new ReadableStream({ start: (controller) => controller.close() }),
                        last: new ReadableStream({
                            start: (controller) => {
                                lastController = controller;
                            },
                            cancel: () => cancelled.resolve(),
                        }),
                    };
                },
                ["while-open", "after-finished", "another-after-finished"],
            );
            expect(response.ports).toHaveLength(2);
            const [first, last] = response.ports;
            expect(await pullFromGuest(first)).toEqual({ done: true });
            // One stream ended, but the other still needs the callback's signals.
            await guest.deliver({ type: "ABORT_SIGNAL", abortId: "while-open" });
            expect(signals[0].aborted).toBe(true);
            expect(signals[1].aborted).toBe(false);

            if (ending === "host cancel") {
                last.postMessage({ cancel: true });
                await cancelled.promise;
            } else {
                if (ending === "done") lastController.close();
                else lastController.error(new Error("provider stream failed"));
                expect(await pullFromGuest(last)).toEqual(
                    ending === "done" ? { done: true } : { done: true, error: "provider stream failed" },
                );
            }
            // A late host abort must no longer reach a signal whose streams all ended.
            await guest.deliver({ type: "ABORT_SIGNAL", abortId: "after-finished" });
            expect(signals[1].aborted).toBe(false);
            await guest.deliver({ type: "ABORT_SIGNAL", abortId: "another-after-finished" });
            expect(signals[2].aborted).toBe(false);
        },
    );

    it.each(["returns no stream", "throws"])("releases signals immediately when the callback %s", async (outcome) => {
        const guest = await startGuest();
        let signal!: AbortSignal;
        const response = await invokeProvider(
            guest,
            (abortSignal) => {
                signal = abortSignal;
                if (outcome === "throws") throw new Error("provider failed");
                return { success: true, content: "complete response" };
            },
            ["finished-request"],
        );
        if (outcome === "throws") expect(response.message.error).toBe("provider failed");
        else expect(response.message.result).toEqual({ success: true, content: "complete response" });
        expect(response.ports).toEqual([]);
        await guest.deliver({ type: "ABORT_SIGNAL", abortId: "finished-request" });
        expect(signal.aborted).toBe(false);
    });
});

describe("the plugin's code in the srcdoc", () => {
    const htmlSyntax = "</script><!--<script>\u2028\u2029";

    it("runs as written with script tags, comment openers, and line separators in it, none of them as HTML", async () => {
        const code = [
            `const written = () => { /* ${htmlSyntax} */ return \`${htmlSyntax}\`; };`,
            "window.ran = [written(), written.toString(), (function () { return this !== undefined; })()];",
            "window.awaited = await Promise.resolve('awaited');",
            "if (window.awaited) return;",
            "window.ran = 'went on after the return'; // </script>",
        ].join("\n");
        const guest = await startGuest(code);
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(settledReports(guest.calls)).toEqual([{ type: "SCRIPT_SETTLED" }]);
        expect(guest.window.awaited).toBe("awaited");
        expect(guest.window.ran).toEqual([htmlSyntax, `() => { /* ${htmlSyntax} */ return \`${htmlSyntax}\`; }`, true]);

        const markup = (html: string) => html.match(/<\/?script|<!--/gi);
        expect(markup(guestHtml(code))).toEqual(markup(guestHtml()));
    });

    it("runs under a policy of the nonce alone, without 'unsafe-eval', and one that names no server", () => {
        const html = guestHtml("window.ran = true;");
        const [{ nonce }] = srcdocScripts(html);
        const sources = [...html.matchAll(/script-src ([^;"]*)/g)].map(([, list]) => list.trim().split(/\s+/));
        expect(sources).toEqual([
            [`'nonce-${nonce}'`, "'wasm-unsafe-eval'"],
            ["'unsafe-inline'", "'wasm-unsafe-eval'", "blob:", "data:"],
        ]);
    });

    it("finds the nonce on no script element, even from code that closes the function around it", async () => {
        const guest = await startGuest(`};
            window.probe = [document.currentScript, ...document.querySelectorAll("script")].map((script) =>
                script && [script.nonce, script.getAttribute("nonce"), script.textContent]);
            window.rest = async () => {`);
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        // The probe ran while its own element was the current script.
        expect(guest.window.probe[0]).toEqual(["", null, expect.stringContaining("window.probe")]);
        expect(guest.nonce).not.toBe("");
        expect(JSON.stringify(guest.window.probe)).not.toContain(guest.nonce);
    });

    it("shares the global scope with the srcdoc's scripts without seeing or clashing with their variables", async () => {
        const guest = await startGuest("window.pluginRan = true;", { sharedGlobal: true });
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(settledReports(guest.calls)).toEqual([{ type: "SCRIPT_SETTLED" }]);
        expect(guest.errors).toEqual([]);
        expect(guest.window.pluginRan).toBe(true);

        const declared = new Set(
            guest.scripts.flatMap(({ textContent }) =>
                [...textContent.matchAll(/^\s*(?:async )?(?:const|let|var|function|class) ([\w$]+)/gm)].map(
                    ([, n]) => n,
                ),
            ),
        );
        expect(declared.size).toBeGreaterThan(0);
        expect([...declared].filter((name) => runInContext(`typeof ${name}`, guest.window) !== "undefined")).toEqual(
            [],
        );
    });
});

describe("files the policy blocked", () => {
    it("reaches the host as the server's origin alone, once for each server", async () => {
        const { calls, blockFile } = await startGuest();
        const before = calls.length;
        for (const [effectiveDirective, blockedURI] of [
            ["img-src", "https://a.example.com/picture.png?text=secret"],
            ["media-src", "https://a.example.com/again.mp3"],
            ["font-src", "http://b.example.com:8080/font.woff2"],
            ["style-src-elem", "https://c.example.com/style.css"],
            ["connect-src", "https://d.example.com/data"],
            ["style-src-attr", "inline"],
            ["img-src", "blob"],
        ]) {
            blockFile({ effectiveDirective, blockedURI, originalPolicy: "img-src data:" });
        }
        expect(calls.slice(before)).toEqual(
            ["https://a.example.com", "http://b.example.com:8080", "https://c.example.com"].map((origin) => ({
                type: "FILE_REFUSED",
                origin,
                code: false,
            })),
        );
    });

    it("includes code, but not of a script element, which stays blocked after a Yes", async () => {
        const { calls, blockFile } = await startGuest();
        const before = calls.length;
        const withNonce = "script-src 'nonce-1' 'wasm-unsafe-eval'";
        const block = (blockedURI: string, ...policies: string[]) => {
            for (const originalPolicy of policies) {
                blockFile({ effectiveDirective: "script-src-elem", blockedURI, originalPolicy });
            }
        };
        // Every policy of the frame reports by itself. The first one is there twice, as an attribute and an element.
        block("https://a.example.com/x.js?text=secret", withNonce, withNonce, codeServerPolicy([]));
        block("eval", withNonce, withNonce, codeServerPolicy([]));
        expect(calls.slice(before)).toEqual([]);

        // An import has the nonce of the script that calls it.
        block("https://a.example.com/x.js?text=secret", codeServerPolicy([]));
        expect(calls.slice(before)).toEqual([{ type: "FILE_REFUSED", origin: "https://a.example.com", code: true }]);
    });

    it("are told apart by the host from a page's messages", async () => {
        const guest = await startGuest();
        const refused = vi.fn();
        const host = connectHost(guest, {});
        host.onFileRefused(refused);
        const originalPolicy = "img-src data:";
        guest.blockFile({ effectiveDirective: "img-src", blockedURI: "https://a.example.com/x.png", originalPolicy });
        expect(refused).toHaveBeenCalledExactlyOnceWith("https://a.example.com", false);
        host.terminate();
    });
});

describe("the guest's start-up report", () => {
    it("posts SCRIPT_SETTLED once the bridge started and the plugin's top-level code settled", async () => {
        const guest = await startGuest("");
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(settledReports(guest.calls)).toEqual([{ type: "SCRIPT_SETTLED" }]);
        expect(guest.window.__risuGuestStarted).toBe(true);
    });

    it("posts SCRIPT_SETTLED with failed when the plugin's top-level code throws", async () => {
        const guest = await startGuest("throw new Error('plugin broke');", { throws: true });
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(settledReports(guest.calls)).toEqual([{ type: "SCRIPT_SETTLED", failed: true }]);
    });

    it("posts the failed start after what the browser reports about it", async () => {
        const refused = "https://a.example.com/x.js";
        const guest = await startGuest(`window.refuseImport(); throw new Error("no library");`, {
            throws: true,
            // The browser queues the event before the import fails.
            window: { refuseImport: () => setTimeout(() => blockImport()) },
        });
        const blockImport = () =>
            guest.blockFile({
                effectiveDirective: "script-src-elem",
                blockedURI: refused,
                originalPolicy: codeServerPolicy([]),
            });
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(guest.calls.slice(-2).map(({ type }) => type)).toEqual(["FILE_REFUSED", "SCRIPT_SETTLED"]);
    });

    it("posts nothing while the plugin's top-level code is still pending", async () => {
        const guest = await startGuest("await new Promise(() => {});");
        await flush();
        expect(settledReports(guest.calls)).toEqual([]);
    });

    it("posts SCRIPT_SETTLED with failed when the plugin's code does not parse", async () => {
        const guest = await startGuest("this is not javascript", { throws: true });
        await vi.waitFor(() => expect(settledReports(guest.calls)).toHaveLength(1));
        expect(settledReports(guest.calls)).toEqual([{ type: "SCRIPT_SETTLED", failed: true }]);
        // The browser shows the parse error itself, with its position, in the iframe's console.
        expect(guest.errors).toEqual([expect.any(SyntaxError)]);
    });

    it("has the fallback script report a main script that never ran, and stay quiet otherwise", () => {
        const { fallback } = guestScripts();
        const reports: HostMessage[] = [];
        const parent = { postMessage: (message: HostMessage) => reports.push(message) };
        new Function("window", fallback.code)({ parent });
        expect(reports).toEqual([{ type: "SCRIPT_SETTLED", failed: true }]);

        new Function("window", fallback.code)({ parent, __risuGuestStarted: true });
        expect(reports).toHaveLength(1);
    });
});
