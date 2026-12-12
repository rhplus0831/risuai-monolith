import { afterEach, beforeEach, vi } from "vitest";
import { NO_GENERATION_HOOKS } from "../../../../shared/jobs.ts";
import { captureResumeListeners } from "./eventSocket";
import type { GenerationJobsTransportStubs } from "./generationJobsTransportMocks";

export const EPOCH = "11111111-2222-4333-8444-555555555555";

export type Transport = typeof import("../generationJobs");
export type Client = typeof import("../../storage/resourceClient");

/** A WebSocket double: the test opens it, feeds it messages, and sees what was sent and closed. */
export class FakeSocket {
    static instances: FakeSocket[] = [];
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = FakeSocket.CONNECTING;
    sent: string[] = [];
    closeCalls = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    constructor(readonly url: string) {
        FakeSocket.instances.push(this);
    }
    open() {
        this.readyState = FakeSocket.OPEN;
        this.onopen?.();
    }
    message(event: unknown) {
        this.onmessage?.({ data: JSON.stringify(event) });
    }
    send(text: string) {
        this.sent.push(text);
    }
    close() {
        this.closeCalls += 1;
        this.readyState = FakeSocket.CLOSED;
        queueMicrotask(() => this.onclose?.({ code: 1000 }));
    }
    get stamp() {
        return Number(new URL(this.url).searchParams.get("attach"));
    }
}

// Drain ready continuations without spending connect, request, or liveness time.
export const flush = () => vi.advanceTimersByTimeAsync(0);
/** Microtask-only observations while timeout and interval clocks are held. */
export const microtasks = async () => {
    for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
    }
};
export const settled = async <T>(promise: Promise<T>) =>
    Promise.race([promise.then(() => "settled" as const), flush().then(() => "pending" as const)]);
export function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

/** Inspect the per-chat keys written to this page's storage alongside its resumable job ids. */
export function storedJobs(storage: Storage = sessionStorage): unknown {
    return JSON.parse(storage.getItem("risu-generation-jobs") ?? "{}");
}

export let transport: Transport;
export let client: Client;
const originalFollowGlobals = new Map(
    ["WebSocket", "location", "sessionStorage", "window"].map((name) => [
        name,
        Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
);

/** The follows a test started: each owns a connect timer and a resume subscription, so the test's end closes them. */
const startedFollows: ReturnType<Transport["followGenerationJob"]>[] = [];
export const startFollow: Transport["followGenerationJob"] = (jobId, onEvent, options) => {
    const follow = transport.followGenerationJob(jobId, onEvent, options);
    startedFollows.push(follow);
    return follow;
};

export function setupGenerationJobsTests(stubs: GenerationJobsTransportStubs) {
    let removeListeners: (() => void) | undefined;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.resetModules();
        stubs.auth.length = 0;
        FakeSocket.instances = [];
        vi.stubGlobal("WebSocket", FakeSocket);
        vi.stubGlobal("location", { protocol: "https:", host: "risu.test" });
        sessionStorage.clear();
        vi.spyOn(console, "error").mockImplementation(() => {});
        stubs.registeredHooks.mockResolvedValue(NO_GENERATION_HOOKS);
        client = await import("../../storage/resourceClient");
        client.setResourceEpoch(EPOCH);
        // Each module import registers page lifecycle handlers before the first follow starts.
        removeListeners = captureResumeListeners("pagehide", "pageshow");
        transport = await import("../generationJobs");
    });

    afterEach(() => {
        try {
            try {
                for (const follow of startedFollows.splice(0)) follow.close();
            } finally {
                removeListeners?.();
            }
        } finally {
            removeListeners = undefined;
            vi.useRealTimers();
            vi.restoreAllMocks();
            vi.clearAllMocks();
            for (const [name, descriptor] of originalFollowGlobals) {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            }
            stubs.isChatStale.mockReset().mockReturnValue(false);
            stubs.chatHydrationHold.mockReset().mockReturnValue("none");
            stubs.flushResources.mockReset().mockResolvedValue({ discarded: [], refused: [] });
            stubs.applyWindowHydration.mockReset().mockReturnValue("applied");
            stubs.applyPatchHydration.mockReset().mockReturnValue("applied");
            stubs.applyHydration.mockReset().mockReturnValue(true);
            stubs.applyServerGenerationChunk.mockReset().mockReturnValue(true);
        }
    });
}
