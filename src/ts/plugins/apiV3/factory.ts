/**
 * Iframe-only plugin execution and bidirectional RPC. `SandboxHost.run` installs the sandbox, CSP,
 * and `GUEST_BRIDGE_SCRIPT`; calls, callbacks, abort signals, and stream credit/cancel cross this bridge.
 * The sandbox allows scripts, downloads and, unless the caller of `run` turns them off, modals.
 * Host callback arguments use the same value conversion as call results.
 * Finalized guest proxies release refs in microtask batches; IDs are monotonic per host and released
 * refs passed back are refused.
 * Host callback wrappers are weakly cached; finalization releases the guest callback only if its
 * send count still matches, so resending a function protects it from an older wrapper's release.
 * Both message listeners check source before data: the host accepts only its iframe window and the
 * guest only its parent. Never log RPC payloads or answers: fetch headers and bodies can contain secrets.
 * Abort controllers outlive a returned stream until every stream finishes or is cleaned up;
 * termination must close bridges in both directions so neither reader waits on a removed iframe.
 * The abort listener put on a caller's `AbortSignal` to forward it is removed when the request or
 * callback it serves is over: on a failed send, an error answer, or a result without streams, and
 * otherwise once every stream of the result finished, failed, or was cancelled. The host removes
 * the ones still attached on termination.
 * Messages are scanned for transferables once per object, so cycles and views sharing a buffer cross.
 * Plugin code and the guest prelude travel in the srcdoc as string literals and run from script
 * elements the bootstrap creates, so none of their text is parsed as HTML (see `SandboxHost.run`).
 */

import { PLUGIN_DATABASE_READ, PLUGIN_STORAGE_REVISION, RPC_DATABASE_INPUT } from "./pluginReadBaselines";
import { chatOutputArguments } from "../pluginHooks";
import { codeServerPolicy, fileServerPolicy } from "./pluginFramePolicy";

// These API reads return JSON data. Other APIs and arbitrary IPC callbacks can carry nested buffers.
const jsonReads = new Set([
    "getDatabase",
    "getChats",
    "getChar",
    "getCharacter",
    "getCharacterFromIndex",
    "getChatFromIndex",
]);

type MsgType =
    | "CALL_ROOT"
    | "CALL_INSTANCE"
    | "INVOKE_CALLBACK"
    | "CALLBACK_RETURN"
    | "RESPONSE"
    | "RELEASE_INSTANCE"
    | "RELEASE_CALLBACK"
    | "ABORT_SIGNAL"
    | "SCRIPT_SETTLED"
    | "FILE_REFUSED";

interface RpcMessage {
    type: MsgType;
    reqId?: string;
    id?: string;
    ids?: string[];
    sendCount?: number;
    method?: string;
    args?: any[];
    result?: any;
    error?: string;
    abortId?: string;
    storageRevision?: number;
    databaseRead?: string;
    // `SCRIPT_SETTLED`: the top-level script threw, or never ran.
    failed?: boolean;
    // `FILE_REFUSED`: the server of a file that the frame's policy blocked, and whether the file is code.
    origin?: string;
    code?: boolean;
}

/**
 * How a guest's start ended (safe boot, `src/ts/safeBoot.ts`): its top-level script settled or waits for the
 * person's answer (`ready`), threw or did not run (`failed`), or the host terminated before either (`stopped`).
 */
export type GuestStartup = "ready" | "failed" | "stopped";

interface RemoteRef {
    __type: "REMOTE_REF";
    id: string;
}

interface CallbackRef {
    __type: "CALLBACK_REF";
    id: string;
    sendCount: number;
}

interface CallbackCacheEntry {
    id: string;
    sendCount: number;
    wrapper: WeakRef<Function>;
}

interface AbortSignalRef {
    __type: "ABORT_SIGNAL_REF";
    abortId: string;
    aborted: boolean;
}

let currentHostCallSignal: AbortSignal | undefined;

/** Like currentContext, read only on an API method's first synchronous line, before any await. */
export function hostCallSignal(): AbortSignal | undefined {
    return currentHostCallSignal;
}

/** Instance methods may be inherited from API classes, but never from the built-in prototypes. */
function getInstanceMethod(instance: any, method: unknown): Function | undefined {
    if (typeof method !== "string" || method === "constructor") return;
    for (let owner = instance; owner && owner !== Object.prototype && owner !== Function.prototype;) {
        if (Object.hasOwn(owner, method)) {
            const fn = instance[method];
            return typeof fn === "function" ? fn : undefined;
        }
        owner = Object.getPrototypeOf(owner);
    }
}

const GUEST_BRIDGE_SCRIPT = `
await (async function() {
    const storageRevisionKey = '${PLUGIN_STORAGE_REVISION}';
    // A spread copy of the database takes a symbol property along, and nothing lists or clones it.
    const databaseReadKey = Symbol('databaseRead');
    const pendingRequests = new Map();
    const callbackRegistry = new Map();
    const callbackIdByFunction = new WeakMap();
    const proxyRefRegistry = new WeakMap();
    const pendingReleases = [];
    const releaseRegistry = new FinalizationRegistry((id) => {
        pendingReleases.push(id);
        if (pendingReleases.length !== 1) return;
        queueMicrotask(() => {
            const ids = pendingReleases.splice(0);
            try {
                send({ type: 'RELEASE_INSTANCE', ids });
            } catch (_) {
                // The frame may be tearing down; termination clears the host registry.
            }
        });
    });
    const abortControllers = new Map();

    // Each abort listener added here leaves its removal in abortListeners, for the request that sends arg.
    function serializeArg(arg, abortListeners) {
        if (typeof arg === 'function') {
            let registration = callbackIdByFunction.get(arg);
            if (!registration) {
                registration = { id: 'cb_' + Math.random().toString(36).substring(2), sendCount: 0 };
                callbackIdByFunction.set(arg, registration);
            }
            registration.sendCount++;
            callbackRegistry.set(registration.id, { fn: arg, sendCount: registration.sendCount });
            return { __type: 'CALLBACK_REF', ...registration };
        }
        if (arg && typeof arg === 'object') {
            const refId = proxyRefRegistry.get(arg);
            if (refId) {
                return { __type: 'REMOTE_REF', id: refId };
            }
            if (arg.constructor === Object) {
                let out = null;
                for (const [key, val] of Object.entries(arg)) {
                    if (val instanceof AbortSignal) {
                        if (!out) out = { ...arg };
                        const abortId = 'abort_' + Math.random().toString(36).substring(2);

                        if (!val.aborted) {
                            const forward = () => {
                                send({ type: 'ABORT_SIGNAL', abortId });
                            };
                            val.addEventListener('abort', forward, { once: true });
                            abortListeners.push(() => val.removeEventListener('abort', forward));
                        }

                        out[key] = { __type: 'ABORT_SIGNAL_REF', abortId, aborted: val.aborted };
                    }
                }
                if (out) return out;
            }
        }
        return arg;
    }

    function deserializeResult(val) {
        if (val && typeof val === 'object' && val.__type === 'REMOTE_REF') {
            const proxy = new Proxy({}, {
                get: (target, prop) => {
                    if (prop === 'then') return undefined;
                    if (prop === 'release') {
                        return () => send({ type: 'RELEASE_INSTANCE', id: val.id });
                    }
                    // Reading the ID through the owner keeps it alive while an extracted method is held.
                    return (...args) => sendRequest('CALL_INSTANCE', {
                        id: proxyRefRegistry.get(proxy),
                        method: prop,
                        args: args
                    });
                }
            });
            // Store the mapping so we can serialize it back
            proxyRefRegistry.set(proxy, val.id);
            // The held value is only the ID, so the registry cannot retain the proxy.
            releaseRegistry.register(proxy, val.id);
            return proxy;
        }
        if (val && typeof val === 'object' && val.__type === 'CALLBACK_STREAMS') {
            //specialType, one of
            // - Response
            // - none
            const specialType = val.__specialType;
            if (specialType === 'Response') {
                return new Response(val.value, val.init);
            }
            return val.value;
        }
        return val;
    }

    // seen holds every object visited for one message: a cycle ends there and a buffer is listed once.
    // Ports already in transferables keep their places, which the receiver indexes.
    function collectTransferables(obj, transferables = [], seen = new WeakSet(transferables)) {
        if (!obj || typeof obj !== 'object' || seen.has(obj)) return transferables;
        seen.add(obj);

        if (obj instanceof ArrayBuffer ||
            obj instanceof MessagePort ||
            obj instanceof ImageBitmap ||
            (typeof OffscreenCanvas !== 'undefined' && obj instanceof OffscreenCanvas)) {
            transferables.push(obj);
        }
        else if (ArrayBuffer.isView(obj) && obj.buffer instanceof ArrayBuffer) {
            collectTransferables(obj.buffer, transferables, seen);
        }
        else if (Array.isArray(obj)) {
            obj.forEach(item => collectTransferables(item, transferables, seen));
        }
        else if (obj.constructor === Object) {
            Object.values(obj).forEach(value => collectTransferables(value, transferables, seen));
        }

        return transferables;
    }

    function replaceStreamsWithPorts(obj, onStreamsFinished) {
        const ports = [];
        const cleanups = [];
        let remainingStreams = 0;
        if (!obj || typeof obj !== 'object') return { result: obj, ports, cleanups };

        function replace(val) {
            if (!(val instanceof ReadableStream)) return val;

            const ch = new MessageChannel();
            let reader;
            try {
                reader = val.getReader();
            } catch (error) {
                ch.port1.close();
                ch.port2.close();
                throw error;
            }
            ports.push(ch.port2);

            let credits = 0;
            let reading = false;
            let finished = false;

            function finish() {
                if (finished) return;
                finished = true;
                ch.port1.onmessage = null;
                ch.port1.close();
                if (--remainingStreams === 0) onStreamsFinished?.();
            }

            function cleanup() {
                ch.port2.close();
                if (finished) return;
                reader.cancel().catch(() => {});
                finish();
            }
            cleanups.push(cleanup);
            remainingStreams++;

            async function pump() {
                if (reading || finished) return;
                reading = true;
                try {
                    while (credits > 0 && !finished) {
                        credits--;
                        const { done, value } = await reader.read();
                        if (finished) return;
                        if (done) { ch.port1.postMessage({ done: true }); finish(); return; }
                        ch.port1.postMessage({ done: false, value });
                    }
                } catch (e) {
                    if (finished) return;
                    try { ch.port1.postMessage({ done: true, error: e.message }); } catch(_) {}
                    reader.cancel().catch(() => {});
                    finish();
                } finally {
                    reading = false;
                }
            }

            ch.port1.onmessage = (e) => {
                if (e.data?.cancel) {
                    cleanup();
                } else if (e.data?.pull) {
                    credits++;
                    pump();
                }
            };

            return { __type: 'STREAM_PORT', portIndex: ports.length - 1 };
        }

        try {
            if (obj instanceof ReadableStream) return { result: replace(obj), ports, cleanups };
            if (obj.constructor === Object) {
                const out = {};
                for (const k of Object.keys(obj)) {
                    Object.defineProperty(out, k, { value: replace(obj[k]), enumerable: true, writable: true, configurable: true });
                }
                return { result: out, ports, cleanups };
            }
        } catch (error) {
            for (const cleanup of cleanups) cleanup();
            throw error;
        }

        return { result: obj, ports, cleanups };
    }

    // onStreamsFinished runs once every stream built here finished, failed, or was cancelled, and at
    // once when none was built. It does not run when the reconstruction throws.
    function reconstructStreamsFromPorts(obj, ports, onStreamsFinished) {
        let openStreams = 0;

        function reconstruct(val) {
            if (!val || val.__type !== 'STREAM_PORT' || typeof val.portIndex !== 'number') return val;

            const port = ports[val.portIndex];
            if (!port) throw new Error('Stream port at index ' + val.portIndex + ' not received');

            openStreams++;
            let finished = false;
            function finish() {
                port.onmessage = null;
                port.close();
                if (finished) return;
                finished = true;
                if (--openStreams === 0) onStreamsFinished?.();
            }

            // A zero high-water mark pulls only for a pending read, so a pull tells the host the plugin reads
            // (the host cancels a body nobody pulled from).
            return new ReadableStream({
                start(controller) {
                    port.onmessage = (e) => {
                        if (e.data.done) {
                            if (e.data.error) controller.error(new Error(e.data.error));
                            else controller.close();
                            finish();
                        } else {
                            controller.enqueue(e.data.value);
                        }
                    };
                },
                pull() {
                    port.postMessage({ pull: true });
                },
                cancel() {
                    port.postMessage({ cancel: true });
                    finish();
                }
            }, { highWaterMark: 0 });
        }

        let result = obj;
        if (obj && typeof obj === 'object') {
            if (obj.__type === 'STREAM_PORT') result = reconstruct(obj);
            else if (obj.constructor === Object) {
                result = {};
                for (const k of Object.keys(obj)) {
                    Object.defineProperty(result, k, { value: reconstruct(obj[k]), enumerable: true, writable: true, configurable: true });
                }
            }
        }
        if (openStreams === 0) onStreamsFinished?.();
        return result;
    }

    function send(payload, transferables = []) {
        window.parent.postMessage(payload, '*', transferables);
    }

    function sendRequest(type, payload) {
        return new Promise((resolve, reject) => {
            const reqId = Math.random().toString(36).substring(7);
            const abortListeners = [];
            // Run when the request is over: at its answer, or once the streams of its result have ended.
            const removeAbortListeners = () => {
                for (const remove of abortListeners.splice(0)) remove();
            };
            pendingRequests.set(reqId, { resolve, reject, removeAbortListeners });

            try {
                const database = type === 'CALL_ROOT' &&
                    (payload.method === 'setDatabase' || payload.method === 'setDatabaseLite') &&
                    payload.args?.[0];
                const revision = database?.[storageRevisionKey];
                const databaseRead = database?.[databaseReadKey];
                // postMessage cannot clone the legacy nested callback. Token counting uses the tokenizer name.
                const provider = type === 'CALL_ROOT' && payload.method === 'addProvider' && payload.args?.[2];
                if (provider && Object.hasOwn(provider, 'tokenizerFunc')) {
                    const { tokenizerFunc, ...options } = provider;
                    payload.args[2] = options;
                }
                if (payload.args) {
                    payload.args = payload.args.map(arg => serializeArg(arg, abortListeners));
                }
                const message = { type: type, reqId: reqId, ...payload };
                if (typeof revision === 'number') message.storageRevision = revision;
                if (typeof databaseRead === 'string') message.databaseRead = databaseRead;
                const transferables = collectTransferables(message);
                send(message, transferables);
            } catch (error) {
                // Never sent: no answer will come to settle it.
                pendingRequests.delete(reqId);
                removeAbortListeners();
                reject(error);
            }
        });
    }

    
    
    
    window.addEventListener('message', async (event) => {
        if (event.source !== window.parent) return;

        const data = event.data;
        if (!data) return;


        if (data.type === 'RESPONSE' && data.reqId) {
            const req = pendingRequests.get(data.reqId);
            if (req) {
                if (data.error) {
                    req.removeAbortListeners();
                    req.reject(new Error(data.error));
                }
                else {
                    try {
                        // A streamed result keeps the request's signals forwarded until its streams end.
                        const result = deserializeResult(reconstructStreamsFromPorts(data.result, event.ports, req.removeAbortListeners));
                        if (typeof data.storageRevision === 'number' && result && typeof result === 'object') {
                            Object.defineProperty(result, storageRevisionKey, { value: data.storageRevision });
                        }
                        if (typeof data.databaseRead === 'string' && result && typeof result === 'object') {
                            result[databaseReadKey] = data.databaseRead;
                        }
                        req.resolve(result);
                    } catch (e) {
                        req.removeAbortListeners();
                        req.reject(e);
                    }
                }
                pendingRequests.delete(data.reqId);
            }
        }

        else if (data.type === 'ABORT_SIGNAL' && data.abortId) {
            const controller = abortControllers.get(data.abortId);
            if (controller) {
                controller.abort();
                abortControllers.delete(data.abortId);
            }
        }

        else if (data.type === 'RELEASE_CALLBACK' && data.id) {
            if (callbackRegistry.get(data.id)?.sendCount === data.sendCount) {
                callbackRegistry.delete(data.id);
            }
        }

        else if (data.type === 'INVOKE_CALLBACK' && data.id) {
            const fn = callbackRegistry.get(data.id)?.fn;
            const response = { type: 'CALLBACK_RETURN', reqId: data.reqId };
            const usedAbortIds = [];
            let transferables = [];
            let streamCleanups = [];

            const releaseAbortControllers = () => {
                for (const id of usedAbortIds) abortControllers.delete(id);
                usedAbortIds.length = 0;
            };

            const rollbackStreams = () => {
                for (const cleanup of streamCleanups) {
                    try { cleanup(); } catch(_) {}
                }
                streamCleanups = [];
            };

            try {
                if (!fn) throw new Error("Callback not found or released");
                const deserializedArgs = (data.args || []).map(function(a) {
                    if (a && typeof a === 'object' && a.__type === 'ABORT_SIGNAL_REF') {
                        const controller = new AbortController();
                        abortControllers.set(a.abortId, controller);
                        usedAbortIds.push(a.abortId);
                        if (a.aborted) { controller.abort(); }
                        return controller.signal;
                    }
                    return deserializeResult(a);
                });
                const result = await fn(...deserializedArgs);
                response.result = result;
                const { result: streamResult, ports: streamPorts, cleanups } = replaceStreamsWithPorts(response.result, releaseAbortControllers);
                response.result = streamResult;
                streamCleanups = cleanups;
                transferables = collectTransferables(response, streamPorts);
            } catch (e) {
                rollbackStreams();
                delete response.result;
                response.error = (e && e.message) || String(e || "Guest callback error");
            } finally {
                // Streaming callbacks keep their signals until every stream finishes or is cleaned up.
                if (streamCleanups.length === 0) releaseAbortControllers();
            }
            try {
                send(response, transferables);
            } catch (e) {
                rollbackStreams();
                try {
                    send({
                        type: 'CALLBACK_RETURN',
                        reqId: data.reqId,
                        error: 'Failed to post message to parent: ' + ((e && e.message) || String(e || "Unknown error"))
                    });
                } catch(_) {}
            }
        }
    });





    // The policy of this frame blocked a file. The host may ask for its server, and learns nothing else of the address.
    const refusedServers = new Set();
    let refusedElement;
    window.addEventListener('securitypolicyviolation', (event) => {
        if (!/^(img|media|font|style|script)-src/.test(event.effectiveDirective)) return;
        const code = event.effectiveDirective.startsWith('script-src');
        if (code) {
            // The policy with the nonce refuses a script element too, just before, and would go on doing so after a Yes.
            const ofElement = refusedElement === event.blockedURI;
            refusedElement = event.originalPolicy.includes("'nonce-") ? event.blockedURI : undefined;
            if (ofElement || refusedElement) return;
        }
        let origin;
        try {
            origin = new URL(event.blockedURI).origin;
        } catch (_) {
            return;
        }
        if (refusedServers.has(origin)) return;
        refusedServers.add(origin);
        send({ type: 'FILE_REFUSED', origin, code });
    });

    const propertyCache = new Map();

    window.risuai = new Proxy({}, {
        get: (target, prop) => {
            if (propertyCache.has(prop)) {
                return propertyCache.get(prop);
            }
            return (...args) => sendRequest('CALL_ROOT', { method: prop, args: args });
        }
    });
    window.Risuai = window.risuai;

    try {
        // Initialize cached properties
        const propsToInit = await window.risuai._getPropertiesForInitialization();
        console.log('Initializing risuai properties:', JSON.stringify(propsToInit.list));
        for (let i = 0; i < propsToInit.list.length; i++) {
            const key = propsToInit.list[i];
            const value = propsToInit[key];
            propertyCache.set(key, value);
        }

        // Initialize aliases
        const aliases = await window.risuai._getAliases();
        const aliasKeys = Object.keys(aliases);
        for (let i = 0; i < aliasKeys.length; i++) {
            const aliasKey = aliasKeys[i];
            const childrens = Object.keys(aliases[aliasKey]);
            const aliasObj = {};
            for (let j = 0; j < childrens.length; j++) {
                const childKey = childrens[j];
                aliasObj[childKey] = risuai[aliases[aliasKey][childKey]];
            }
            propertyCache.set(aliasKey, aliasObj);
        }

        // Initialize helper functions defined in the guest

        propertyCache.set('unwarpSafeArray', async (safeArray) => {
            const length = await safeArray.length();
            const result = [];
            for (let i = 0; i < length; i++) {
                const item = await safeArray.at(i);
                result.push(item);
            }
            return result;
        });
    } catch (e) {
        console.error('Failed to initialize risuai properties:', e);
    }

    Object.freeze(window.postMessage);
})();
`;

/**
 * A JavaScript string literal for `text` that is safe inside an inline script: no `<` or `>` is left
 * for the HTML parser to read as `</script>` or `<!--`, and the two line separators are escaped too.
 */
function inlineScriptString(text: string): string {
    return JSON.stringify(text)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

/**
 * A host stream left without a guest pull for 60 s (initially or between pulls after a partial read)
 * errors with `Unread plugin response expired` and cancels its reader, ending the fetch and `/proxy`
 * upstream. The guest reconstructs with `highWaterMark: 0`, so only a pending read grants credit;
 * prefetch must not defeat this expiry. `PLUGIN_STREAM_READ_TIMEOUT_MS` separately bounds stalled
 * upstream reads.
 */
export const UNREAD_PLUGIN_STREAM_TIMEOUT_MS = 60_000;
export const PLUGIN_STREAM_READ_TIMEOUT_MS = 60_000;

/** Owns one guest's RPC, startup, and activity lifetime; callers must terminate it when unloading. */
export class SandboxHost {
    private iframe: HTMLIFrameElement;
    private apiFactory: any;
    private nonce = crypto.randomUUID();
    private csp: string;
    private codePolicy: string;

    private instanceRegistry = new Map<string, any>();
    private refIdCounter = 0;
    private abortControllers = new Map<string, AbortController>();
    private hostCallControllers = new Set<AbortController>();
    private messageHandlerRef: ((event: MessageEvent) => void) | null = null;
    private callbackWrapperCache = new Map<string, CallbackCacheEntry>();
    private callbackReleaseRegistry = new FinalizationRegistry<CallbackCacheEntry>((entry) => {
        if (this.callbackWrapperCache.get(entry.id) === entry) this.callbackWrapperCache.delete(entry.id);
        if (this.terminated) return;
        try {
            this.iframe?.contentWindow?.postMessage(
                { type: "RELEASE_CALLBACK", id: entry.id, sendCount: entry.sendCount } as RpcMessage,
                "*",
            );
        } catch (_) {
            // Termination clears the guest registry if its window is already gone.
        }
    });

    private pendingCallbacks = new Map<
        string,
        { resolve: Function; reject: Function; removeAbortListeners: () => void }
    >();
    // One per callback that still forwards a host `AbortSignal` to the guest; each removes its own listeners.
    private abortListenerRemovals = new Set<() => void>();

    // Teardown hooks for streams bridged over MessagePort. MessagePort has no
    // 'close' event in stable browsers, so without these the other side of an
    // active stream would wait forever once the iframe is gone.
    private activeStreamCleanups = new Set<() => void>();
    private terminated = false;
    // The srcdoc has loaded: the frame's next load is another document.
    private documentLoaded = false;
    private replacedListener: (() => void) | null = null;
    private fileRefusedListener: ((origin: unknown, code: boolean) => void) | null = null;

    // Plugin activity: a plugin reload waits until every host is idle.
    // Guest-to-host calls still running (a `nativeFetch` awaiting headers included).
    private pendingHostCalls = 0;
    // The guest's top-level script has settled (`SCRIPT_SETTLED`).
    private scriptSettled = false;
    private activityListener: (() => void) | null = null;
    private failedStartup: GuestStartup = "failed";
    private settleStartup!: (startup: GuestStartup) => void;
    /** Resolves once the guest's start ended; a thrown script still counts as settled for `isIdle`. */
    public readonly startup: Promise<GuestStartup> = new Promise((resolve) => (this.settleStartup = resolve));

    /** `fileServers`: where the frame may load files from, code included (`pluginFramePolicy.ts`). */
    constructor(apiFactory: any, fileServers: readonly string[] = []) {
        this.apiFactory = apiFactory;
        this.csp = `connect-src 'none'; script-src 'nonce-${this.nonce}' 'wasm-unsafe-eval'; frame-src 'none'; object-src 'none'; default-src 'none'; base-uri 'none'; ${fileServerPolicy(fileServers)};`;
        this.codePolicy = codeServerPolicy(fileServers);
    }

    /** The guest waits for an answer that may never come: for whoever waits for its start, it has started. */
    public countAsStarted() {
        this.settleStartup("ready");
    }

    /** The guest was refused code it may need, and an answer brings it later: a start that fails now counts as started. */
    public excuseFailedStart() {
        this.failedStartup = "ready";
    }

    /** Whether the guest's own top-level script still runs. */
    public isStarting(): boolean {
        return !this.scriptSettled && !this.terminated;
    }

    /** Called whenever this host may have become idle. */
    public onActivityChanged(listener: () => void) {
        this.activityListener = listener;
    }

    /** Called once when this host ended itself because its frame loaded another document (see `run`). */
    public onDocumentReplaced(listener: () => void) {
        this.replacedListener = listener;
    }

    /** Called with the origin of each server a file of which the frame's policy blocked, as the guest reports it. */
    public onFileRefused(listener: (origin: unknown, code: boolean) => void) {
        this.fileRefusedListener = listener;
    }

    /**
     * No plugin work in flight: the guest finished starting, and no guest-to-host call, host-to-guest
     * callback, or bridged stream (either way) is open. A terminated host is idle.
     */
    public isIdle(): boolean {
        return (
            this.terminated ||
            (this.scriptSettled &&
                this.pendingHostCalls === 0 &&
                this.pendingCallbacks.size === 0 &&
                this.activeStreamCleanups.size === 0)
        );
    }

    private activityChanged() {
        try {
            this.activityListener?.();
        } catch (error) {
            console.error(error);
        }
    }

    /**
     * `seen` holds every object visited for one message, so a cycle ends there and a buffer shared by
     * several views is listed once. Ports already in `transferables` keep their places, which the
     * receiver indexes.
     */
    private collectTransferables(
        obj: any,
        transferables: Transferable[] = [],
        seen = new WeakSet<object>(transferables),
    ): Transferable[] {
        if (!obj || typeof obj !== "object" || seen.has(obj)) return transferables;
        seen.add(obj);

        if (
            obj instanceof ArrayBuffer ||
            obj instanceof MessagePort ||
            obj instanceof ImageBitmap ||
            obj instanceof WritableStream ||
            obj instanceof TransformStream ||
            (typeof OffscreenCanvas !== "undefined" && obj instanceof OffscreenCanvas)
        ) {
            transferables.push(obj);
        } else if (ArrayBuffer.isView(obj) && obj.buffer instanceof ArrayBuffer) {
            this.collectTransferables(obj.buffer, transferables, seen);
        } else if (Array.isArray(obj)) {
            obj.forEach((item) => this.collectTransferables(item, transferables, seen));
        } else if (obj.constructor === Object) {
            Object.values(obj).forEach((value) => this.collectTransferables(value, transferables, seen));
        }

        return transferables;
    }

    private serialize(val: any, allocatedRefs?: string[]): any {
        if (val && (typeof val === "object" || typeof val === "function") && val.__classType === "REMOTE_REQUIRED") {
            if (val === null) return null;
            if (Array.isArray(val)) return val;

            const id = "ref_" + ++this.refIdCounter;
            this.instanceRegistry.set(id, val);
            allocatedRefs?.push(id);
            return { __type: "REMOTE_REF", id } as RemoteRef;
        }

        if (val instanceof Response) {
            return {
                __type: "CALLBACK_STREAMS",
                __specialType: "Response",
                value: val.body,
                init: {
                    status: val.status,
                    statusText: val.statusText,
                    headers: Array.from(val.headers.entries()),
                },
            };
        }

        if (val instanceof WritableStream || val instanceof TransformStream) {
            return {
                __type: "CALLBACK_STREAMS",
                __specialType: "none",
                value: val,
            };
        }
        return val;
    }

    /**
     * Callback wrappers must remove pending entries if preparation or posting fails, including a
     * missing guest window: no reply can arrive to release them or make the sandbox idle.
     * Refs allocated for an undelivered callback are rolled back; earlier refs remain registered.
     * The abort listeners a callback adds to its `AbortSignal` arguments are removed when it fails to
     * post, when its answer is an error or carries no stream, once the streams of its answer have all
     * ended, or on termination.
     */
    private deserializeArgs(args: any[], usedAbortIds?: string[]) {
        return args.map((arg) => {
            if (arg && arg.__type === "CALLBACK_REF") {
                const cbRef = arg as CallbackRef;

                const cached = this.callbackWrapperCache.get(cbRef.id);
                const retained = cached?.wrapper.deref();
                if (retained) {
                    cached.sendCount = Math.max(cached.sendCount, cbRef.sendCount);
                    return retained;
                }

                const wrapper = async (...innerArgs: any[]) => {
                    return new Promise((resolve, reject) => {
                        if (this.terminated) {
                            reject(new Error("The plugin was unloaded"));
                            return;
                        }
                        const reqId = "cb_req_" + Math.random().toString(36).substring(2);
                        const abortListeners: (() => void)[] = [];
                        const removeAbortListeners = () => {
                            this.abortListenerRemovals.delete(removeAbortListeners);
                            for (const remove of abortListeners.splice(0)) remove();
                        };
                        this.pendingCallbacks.set(reqId, { resolve, reject, removeAbortListeners });
                        const allocatedRefs: string[] = [];

                        try {
                            const receiver = this.iframe?.contentWindow;
                            if (!receiver) {
                                throw new Error("The plugin was unloaded");
                            }
                            // AbortSignal cannot be structured-cloned for postMessage.
                            // Convert to a serializable ref and forward abort events
                            // via a separate ABORT_SIGNAL message.
                            const sanitizedArgs = innerArgs.map((arg) => {
                                if (arg instanceof AbortSignal) {
                                    const abortId = "abort_" + Math.random().toString(36).substring(2);
                                    const ref: AbortSignalRef = {
                                        __type: "ABORT_SIGNAL_REF",
                                        abortId,
                                        aborted: arg.aborted,
                                    };
                                    if (!arg.aborted) {
                                        const forward = () => {
                                            try {
                                                this.iframe.contentWindow?.postMessage(
                                                    {
                                                        type: "ABORT_SIGNAL",
                                                        abortId,
                                                    } as RpcMessage,
                                                    "*",
                                                );
                                            } catch (_) {
                                                /* iframe already removed */
                                            }
                                        };
                                        arg.addEventListener("abort", forward, { once: true });
                                        abortListeners.push(() => arg.removeEventListener("abort", forward));
                                        this.abortListenerRemovals.add(removeAbortListeners);
                                    }
                                    return ref;
                                }
                                return this.serialize(arg, allocatedRefs);
                            });

                            const message = {
                                type: "INVOKE_CALLBACK",
                                id: cbRef.id,
                                reqId,
                                args: sanitizedArgs,
                            };
                            const transferables: Transferable[] = [];
                            const seen = new WeakSet<object>();
                            for (const arg of sanitizedArgs) {
                                if (!chatOutputArguments.has(arg)) this.collectTransferables(arg, transferables, seen);
                            }
                            receiver.postMessage(message, "*", transferables);
                        } catch (error) {
                            removeAbortListeners();
                            for (const id of allocatedRefs) this.instanceRegistry.delete(id);
                            // Never delivered: no answer will come, so it is not pending.
                            this.pendingCallbacks.delete(reqId);
                            this.activityChanged();
                            reject(error);
                        }
                    });
                };
                const entry = { id: cbRef.id, sendCount: cbRef.sendCount, wrapper: new WeakRef(wrapper) };
                this.callbackWrapperCache.set(cbRef.id, entry);
                this.callbackReleaseRegistry.register(wrapper, entry);
                return wrapper;
            }
            if (arg && arg.__type === "REMOTE_REF") {
                const remoteRef = arg as RemoteRef;
                const instance = this.instanceRegistry.get(remoteRef.id);
                if (instance) {
                    return instance;
                }
                throw new Error("Instance not found or released");
            }
            if (arg && typeof arg === "object" && arg.constructor === Object) {
                let out: any = null;
                for (const [key, val] of Object.entries<any>(arg)) {
                    if (val && val.__type === "ABORT_SIGNAL_REF") {
                        if (!out) out = { ...arg };
                        const abortRef = val as AbortSignalRef,
                            controller = new AbortController();

                        if (abortRef.aborted) controller.abort();
                        else this.abortControllers.set(abortRef.abortId, controller);

                        usedAbortIds?.push(abortRef.abortId);
                        out[key] = controller.signal;
                    }
                }
                if (out) return out;
            }
            return arg;
        });
    }

    private replaceStreamsWithPorts(
        obj: any,
        onStreamsFinished?: () => void,
    ): { result: any; ports: MessagePort[]; cleanups: (() => void)[] } {
        const ports: MessagePort[] = [];
        const cleanups: (() => void)[] = [];
        let remainingStreams = 0;
        if (!obj || typeof obj !== "object") return { result: obj, ports, cleanups };

        const replace = (val: any): any => {
            if (!(val instanceof ReadableStream)) return val;

            const ch = new MessageChannel();
            ports.push(ch.port2);

            const reader = val.getReader();
            let credits = 0;
            let reading = false;
            let finished = false;
            let idleTimeout: ReturnType<typeof setTimeout> | undefined;
            let readTimeout: ReturnType<typeof setTimeout> | undefined;

            const cleanup = () => {
                if (finished) return;
                finished = true;
                clearTimeout(idleTimeout);
                clearTimeout(readTimeout);
                void reader.cancel().catch(() => {});
                ch.port1.onmessage = null;
                ch.port1.close();
                this.activeStreamCleanups.delete(cleanup);
                if (--remainingStreams === 0) onStreamsFinished?.();
                this.activityChanged();
            };

            const fail = (error: string) => {
                try {
                    ch.port1.postMessage({ done: true, error });
                } catch (_) {}
                cleanup();
            };

            const waitForPull = () => {
                clearTimeout(idleTimeout);
                idleTimeout = setTimeout(() => fail("Unread plugin response expired"), UNREAD_PLUGIN_STREAM_TIMEOUT_MS);
            };

            this.activeStreamCleanups.add(cleanup);
            cleanups.push(cleanup);
            remainingStreams++;
            waitForPull();

            const pump = async () => {
                if (reading || finished) return;
                reading = true;
                clearTimeout(idleTimeout);
                try {
                    while (credits > 0 && !finished) {
                        credits--;
                        readTimeout = setTimeout(
                            () => fail("Plugin response read timed out"),
                            PLUGIN_STREAM_READ_TIMEOUT_MS,
                        );
                        const { done, value } = await reader.read();
                        clearTimeout(readTimeout);
                        if (finished) return;
                        if (done) {
                            ch.port1.postMessage({ done: true });
                            cleanup();
                            return;
                        }
                        ch.port1.postMessage({ done: false, value });
                    }
                } catch (error) {
                    if (!finished) fail(error instanceof Error ? error.message : String(error));
                } finally {
                    reading = false;
                    if (!finished) waitForPull();
                }
            };

            ch.port1.onmessage = (e: MessageEvent) => {
                if (e.data?.cancel) {
                    cleanup();
                } else if (e.data?.pull) {
                    credits++;
                    void pump();
                }
            };

            return { __type: "STREAM_PORT", portIndex: ports.length - 1 };
        };

        try {
            if (obj instanceof ReadableStream) return { result: replace(obj), ports, cleanups };
            if (obj.constructor === Object) {
                const out: any = {};
                for (const k of Object.keys(obj)) {
                    Object.defineProperty(out, k, {
                        value: replace(obj[k]),
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    });
                }
                return { result: out, ports, cleanups };
            }
        } catch (error) {
            for (const cleanup of cleanups) cleanup();
            throw error;
        }

        return { result: obj, ports, cleanups };
    }

    /**
     * A failed reconstruction cancels every guest stream already built. `CALLBACK_RETURN` resolves a
     * result or rejects an error and removes the pending entry in both cases.
     * `onStreamsFinished` runs once every stream built here finished, failed, or was cancelled, and at
     * once when none was built. Termination ends the streams without it.
     */
    private reconstructStreamsFromPorts(obj: any, ports: readonly MessagePort[], onStreamsFinished?: () => void): any {
        if (!obj || typeof obj !== "object") {
            onStreamsFinished?.();
            return obj;
        }

        let openStreams = 0;
        // The streams built so far, ended if a later one fails (the result is never delivered).
        const rollbacks: (() => void)[] = [];
        const reconstruct = (val: any): any => {
            if (val?.__type !== "STREAM_PORT" || typeof val.portIndex !== "number") return val;

            const port = ports[val.portIndex];
            if (!port) throw new Error(`Stream port at index ${val.portIndex} not received`);

            const cleanups = this.activeStreamCleanups;
            const activityChanged = () => this.activityChanged();
            let cleanup: (() => void) | null = null;
            const unregister = () => {
                if (cleanup) {
                    cleanups.delete(cleanup);
                    cleanup = null;
                    if (--openStreams === 0) onStreamsFinished?.();
                    activityChanged();
                }
            };
            rollbacks.push(() => {
                const registered = cleanup;
                try {
                    if (registered) port.postMessage({ cancel: true });
                } finally {
                    unregister();
                    registered?.();
                }
            });

            return new ReadableStream({
                start(controller) {
                    port.onmessage = (e: MessageEvent) => {
                        if (e.data.done) {
                            if (e.data.error) controller.error(new Error(e.data.error));
                            else controller.close();
                            port.onmessage = null;
                            port.close();
                            unregister();
                        } else {
                            controller.enqueue(e.data.value);
                        }
                    };
                    cleanup = () => {
                        controller.error(new Error("Sandbox terminated"));
                        port.onmessage = null;
                        port.close();
                    };
                    cleanups.add(cleanup);
                    openStreams++;
                },
                pull() {
                    port.postMessage({ pull: true });
                },
                cancel() {
                    port.postMessage({ cancel: true });
                    port.onmessage = null;
                    port.close();
                    unregister();
                },
            });
        };

        let result = obj;
        try {
            if (obj.__type === "STREAM_PORT") result = reconstruct(obj);
            else if (obj.constructor === Object) {
                result = {};
                for (const k of Object.keys(obj)) {
                    Object.defineProperty(result, k, {
                        value: reconstruct(obj[k]),
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    });
                }
            }
        } catch (error) {
            for (const rollback of rollbacks) {
                try {
                    rollback();
                } catch (_) {}
            }
            throw error;
        }

        if (openStreams === 0) onStreamsFinished?.();
        return result;
    }

    private disposeUndeliveredResult(result: any) {
        const dispose = (value: any) => {
            if (value instanceof Response) value = value.body;
            if (value instanceof ReadableStream) void value.cancel().catch(() => {});
            else if (value instanceof WritableStream) void value.abort().catch(() => {});
            else if (value instanceof TransformStream) {
                void value.readable.cancel().catch(() => {});
                void value.writable.abort().catch(() => {});
            }
        };
        dispose(result);
        if (result && result.constructor === Object) Object.values(result).forEach(dispose);
    }

    private closeActiveStreams() {
        for (const cleanup of [...this.activeStreamCleanups]) {
            try {
                cleanup();
            } catch (_) {}
        }
        this.activeStreamCleanups.clear();
    }

    /**
     * The optional guest prelude runs to completion after bridge initialization, before the plugin's code.
     * Both are written into the srcdoc as string literals and run from script elements the bootstrap
     * creates, so their text is never parsed as HTML and the policy needs no `'unsafe-eval'`. Such an
     * element only defines a runner around the code, which keeps its top-level `await` and `return`,
     * sloppy mode, and the window as `this`.
     * The bootstrap reads the nonce from its own script element instead of its text, and every script
     * element gives up its nonce and leaves the document as it starts. The function that appends an
     * element and calls its runner is strict, which keeps the frames below plugin code out of
     * `arguments.callee.caller` and V8 call sites, and it forgets the nonce before the plugin's
     * element is appended.
     * `modals: false` leaves `allow-modals` out of the sandbox: the guest's native `alert`, `confirm`,
     * `prompt` and `print` then open nothing.
     * A page the plugin opens in place of its own document would get the bridge with every permission of the
     * plugin, so the host terminates when a second document has loaded. The browser reports only finished loads.
     */
    public run(
        container: HTMLElement | HTMLIFrameElement,
        userCode: string,
        options?: { guestPrelude?: string; modals?: boolean },
    ) {
        if (container instanceof HTMLIFrameElement) {
            this.iframe = container;
        } else {
            this.iframe = document.createElement("iframe");
            container.appendChild(this.iframe);
        }

        this.iframe.style.width = "100%";
        this.iframe.style.height = "100%";
        this.iframe.style.border = "none";

        this.iframe.style.backgroundColor = "transparent";
        this.iframe.setAttribute("allowTransparency", "true");

        this.iframe.sandbox.add("allow-scripts");
        if (options?.modals !== false) this.iframe.sandbox.add("allow-modals");
        this.iframe.sandbox.add("allow-downloads");

        this.iframe.setAttribute("csp", this.csp);

        this.iframe.addEventListener("load", () => {
            // The empty page a frame starts with is the app's own and readable. A sandboxed document never is.
            if (this.terminated || this.iframe.contentDocument) return;
            if (!this.documentLoaded) {
                this.documentLoaded = true;
                return;
            }
            this.terminate();
            this.replacedListener?.();
        });

        const messageHandler = async (event: MessageEvent) => {
            if (event.source !== this.iframe.contentWindow) return;
            const data = event.data as RpcMessage;

            if (data.type === "CALLBACK_RETURN") {
                const req = this.pendingCallbacks.get(data.reqId!);
                if (req) {
                    if (data.error) {
                        req.removeAbortListeners();
                        req.reject(new Error(data.error));
                    } else {
                        try {
                            // A streamed result keeps the callback's signals forwarded until its streams end.
                            req.resolve(
                                this.reconstructStreamsFromPorts(data.result, event.ports, req.removeAbortListeners),
                            );
                        } catch (e) {
                            req.removeAbortListeners();
                            req.reject(e);
                        }
                    }
                    this.pendingCallbacks.delete(data.reqId!);
                    this.activityChanged();
                }
                return;
            }

            if (data.type === "SCRIPT_SETTLED") {
                this.scriptSettled = true;
                this.settleStartup(data.failed ? this.failedStartup : "ready");
                this.activityChanged();
                return;
            }

            if (data.type === "FILE_REFUSED") {
                this.fileRefusedListener?.(data.origin, data.code === true);
                return;
            }

            if (data.type === "ABORT_SIGNAL") {
                const controller = this.abortControllers.get(data.abortId!);
                if (controller) {
                    controller.abort();
                    this.abortControllers.delete(data.abortId!);
                }
                return;
            }

            if (data.type === "RELEASE_INSTANCE") {
                if (typeof data.id === "string") this.instanceRegistry.delete(data.id);
                if (Array.isArray(data.ids)) {
                    for (const id of data.ids) {
                        if (typeof id === "string") this.instanceRegistry.delete(id);
                    }
                }
                return;
            }

            if (data.type === "CALL_ROOT" || data.type === "CALL_INSTANCE") {
                const response: RpcMessage = { type: "RESPONSE", reqId: data.reqId };
                const usedAbortIds: string[] = [];
                const callController = new AbortController();
                this.hostCallControllers.add(callController);
                let transferables: Transferable[] = [];
                let streamCleanups: (() => void)[] = [];

                const releaseAbortControllers = () => {
                    for (const id of usedAbortIds) this.abortControllers.delete(id);
                    this.hostCallControllers.delete(callController);
                };

                const rollbackStreams = () => {
                    for (const cleanup of streamCleanups) {
                        try {
                            cleanup();
                        } catch (_) {}
                    }
                    streamCleanups = [];
                };

                this.pendingHostCalls++;
                try {
                    const args = this.deserializeArgs(data.args || [], usedAbortIds);
                    const methodName = typeof data.method === "string" ? data.method : "<non-string>";
                    if (
                        data.type === "CALL_ROOT" &&
                        (methodName === "setDatabase" || methodName === "setDatabaseLite") &&
                        args[0] &&
                        typeof args[0] === "object"
                    ) {
                        if (typeof data.storageRevision === "number")
                            Object.defineProperty(args[0], PLUGIN_STORAGE_REVISION, { value: data.storageRevision });
                        if (typeof data.databaseRead === "string")
                            Object.defineProperty(args[0], PLUGIN_DATABASE_READ, { value: data.databaseRead });
                        // Deserialization can substitute a host instance or a signal-bearing object.
                        if (args[0] === data.args?.[0] && Object.getPrototypeOf(args[0]) === Object.prototype)
                            Object.defineProperty(args[0], RPC_DATABASE_INPUT, { value: true });
                    }
                    let result: any;

                    const previousCallSignal = currentHostCallSignal;
                    currentHostCallSignal = callController.signal;
                    try {
                        if (data.type === "CALL_ROOT") {
                            const fn =
                                typeof data.method === "string" && Object.hasOwn(this.apiFactory, data.method)
                                    ? this.apiFactory[data.method]
                                    : undefined;
                            if (typeof fn !== "function") throw new Error(`API method ${methodName} not found`);
                            result = fn(...args);
                        } else {
                            const instance = this.instanceRegistry.get(data.id!);
                            if (!instance) throw new Error("Instance not found or released");
                            const fn = getInstanceMethod(instance, data.method);
                            if (!fn) throw new Error(`Method ${methodName} missing on instance`);
                            result = fn.apply(instance, args);
                        }
                    } finally {
                        currentHostCallSignal = previousCallSignal;
                    }
                    result = await result;

                    // Unloaded while the call ran: bridge nothing, and end the streams nobody will read.
                    if (this.terminated) {
                        this.disposeUndeliveredResult(result);
                        return;
                    }
                    response.result = this.serialize(result);
                    if (data.type === "CALL_ROOT" && methodName === "getDatabase") {
                        const revision = result?.[PLUGIN_STORAGE_REVISION];
                        if (typeof revision === "number") response.storageRevision = revision;
                        const databaseRead = result?.[PLUGIN_DATABASE_READ];
                        if (typeof databaseRead === "string") response.databaseRead = databaseRead;
                    }
                    const {
                        result: streamResult,
                        ports: streamPorts,
                        cleanups,
                    } = this.replaceStreamsWithPorts(response.result, releaseAbortControllers);
                    response.result = streamResult;
                    streamCleanups = cleanups;
                    transferables =
                        data.type === "CALL_ROOT" && jsonReads.has(methodName)
                            ? streamPorts
                            : this.collectTransferables(streamResult, streamPorts);
                } catch (err: any) {
                    rollbackStreams();
                    delete response.result;
                    response.error = err?.message || String(err || "Host execution error");
                } finally {
                    // Streaming responses keep their signals until every stream finishes or is cleaned up.
                    if (streamCleanups.length === 0) releaseAbortControllers();
                    // Its streams, if any, are open now and keep the host busy until they finish.
                    this.pendingHostCalls--;
                    this.activityChanged();
                }

                if (this.terminated) return;
                try {
                    this.iframe.contentWindow?.postMessage(response, "*", transferables);
                } catch (error) {
                    rollbackStreams();
                    try {
                        this.iframe.contentWindow?.postMessage(
                            {
                                type: "RESPONSE",
                                reqId: data.reqId,
                                error:
                                    "Failed to post message to iframe: " +
                                    ((error as any)?.message || String(error || "Unknown error")),
                            },
                            "*",
                        );
                    } catch (_) {}
                    console.error("Failed to post message to iframe:", error);
                }
            }
        };

        this.messageHandlerRef = messageHandler;
        window.addEventListener("message", this.messageHandlerRef);

        const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy" content="${this.csp}" id="csp-meta">
        <meta http-equiv="Content-Security-Policy" content="${this.codePolicy}">
      </head>
      <body>
        <style>
            body {
                background-color: transparent;
            }
        </style>
        <script nonce="${this.nonce}">
        (() => {
            window.__risuGuestStarted = true;
            // The policy is applied by now. Its element and this one leave the document, and the
            // nonce stays only in this closure until the plugin's script element has it.
            let nonce = "";
            if (typeof document !== "undefined") {
                document.querySelector('meta#csp-meta')?.remove();
                const own = document.currentScript;
                if (own) {
                    nonce = own.nonce;
                    own.nonce = "";
                    own.removeAttribute("nonce");
                    own.remove();
                }
            }

            // Strict, and the runner is called from here: code in the element cannot reach this
            // function or its callers through the stack.
            async function runGuestCode(code, last) {
                "use strict";
                const script = document.createElement("script");
                // Some engines read the attribute; the property is set last and holds the nonce at append.
                script.setAttribute("nonce", nonce);
                script.nonce = nonce;
                if (last) nonce = "";
                // The first statement runs before any token of the code: code that closes the runner
                // early still finds its element out of the document and without the nonce.
                script.textContent =
                    '{ const own = document.currentScript; if (own) { own.nonce = ""; own.removeAttribute("nonce"); own.remove(); } }\\n' +
                    'window.__risuGuestRunner = async () => {\\n' + code + '\\n};';
                try {
                    document.body.appendChild(script);
                } finally {
                    script.nonce = "";
                    script.removeAttribute("nonce");
                    script.remove();
                }
                const runner = window.__risuGuestRunner;
                delete window.__risuGuestRunner;
                // A browser reports a script it cannot parse to the console and throws nothing here.
                if (typeof runner !== "function") throw new SyntaxError("The plugin script could not be parsed");
                await runner();
            }

            (async () => {
                ${GUEST_BRIDGE_SCRIPT}${
                    options?.guestPrelude
                        ? `\n                await runGuestCode(${inlineScriptString(options.guestPrelude)}, false);`
                        : ""
                }
                await runGuestCode(${inlineScriptString(userCode)}, true);
            })().then(
                () => {
                    // The top-level script settled: the host counts this guest as started.
                    try { window.parent.postMessage({ type: "SCRIPT_SETTLED" }, "*"); } catch (_) {}
                },
                (error) => {
                    // It threw: started for the activity count, failed for safe boot. The browser's report of a refused
                    // import may still be queued and goes first.
                    setTimeout(() => {
                        try { window.parent.postMessage({ type: "SCRIPT_SETTLED", failed: true }, "*"); } catch (_) {}
                    });
                    throw error;
                },
            );
        })();
        </script>
        <script nonce="${this.nonce}">
        (() => {
            const own = typeof document !== "undefined" ? document.currentScript : null;
            if (own) {
                own.nonce = "";
                own.removeAttribute("nonce");
                own.remove();
            }
            // The script above did not run at all: nothing will settle, so report it now.
            if (!window.__risuGuestStarted) {
                try { window.parent.postMessage({ type: "SCRIPT_SETTLED", failed: true }, "*"); } catch (_) {}
            }
        })();
        </script>
      </body>
      </html>
    `;

        this.iframe.srcdoc = html;

        return () => {
            this.terminate();
        };
    }

    /**
     * Aborts retained host-call and guest-signal controllers before closing streams and rejecting
     * callbacks, then removes the abort listeners its callbacks still have on host signals. A call
     * resolving after termination posts nothing, creates no bridge, and cancels its undelivered
     * response streams.
     */
    public terminate() {
        this.terminated = true;
        // A start still pending ends here (a no-op once the guest reported).
        this.settleStartup("stopped");
        // An in-flight host call (a `nativeFetch` still waiting for headers) stops with its sandbox.
        for (const controller of this.abortControllers.values()) controller.abort();
        for (const controller of this.hostCallControllers) controller.abort();
        if (this.messageHandlerRef) {
            window.removeEventListener("message", this.messageHandlerRef);
            this.messageHandlerRef = null;
        }
        if (this.iframe) {
            this.iframe.remove();
        }
        this.closeActiveStreams();
        this.instanceRegistry.clear();
        // A host runner awaiting one of this plugin's callbacks (a hook) settles instead of waiting forever.
        for (const pending of this.pendingCallbacks.values()) {
            pending.reject(new Error("The plugin was unloaded"));
        }
        this.pendingCallbacks.clear();
        for (const remove of [...this.abortListenerRemovals]) remove();
        this.abortControllers.clear();
        this.hostCallControllers.clear();
        this.callbackWrapperCache.clear();
        this.activityChanged();
        this.activityListener = null;
    }
}
