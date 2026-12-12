import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// MCP tool listings and calls work on the clients of the call's chat (`syncMCPs`), leased while
// they are used. An initialization for another chat (or an ambient one) that prunes a client in use
// defers its destruction to the end of the last lease; no call reads another chat's client set; the
// same tool name on two servers resolves on the server of the call's chat. The remote `MCPClient`
// is a fake with gated listings and calls.

const { fakes, urls } = vi.hoisted(() => {
    class FakeClient {
        static all: FakeClient[] = [];
        /** Per URL: a promise `getToolList` awaits before answering (a slow listing). */
        static listGates = new Map<string, Promise<void>>();
        static handshakeGates = new Map<string, Promise<void>>();
        static handshakeStarted?: () => void;
        signals: (AbortSignal | undefined)[] = [];
        async waitForGate(gate: Promise<void> | undefined, signal?: AbortSignal) {
            signal?.throwIfAborted();
            if (!gate) return;
            let onAbort: () => void = () => {};
            const cancelled = new Promise<never>((_, reject) => {
                onAbort = () => reject(signal!.reason);
                signal?.addEventListener("abort", onAbort, { once: true });
            });
            try {
                await Promise.race([gate, cancelled]);
            } finally {
                signal?.removeEventListener("abort", onAbort);
            }
        }
        destroyed = false;
        initialized = false;
        handshakes = 0;
        calls: string[] = [];
        registerRefreshToken: unknown;
        getRefreshToken: unknown;
        constructor(public readonly url: string) {
            FakeClient.all.push(this);
        }
        async checkHandshake(signal?: AbortSignal) {
            this.signals.push(signal);
            signal?.throwIfAborted();
            if (this.initialized) return;
            this.handshakes += 1;
            FakeClient.handshakeStarted?.();
            await this.waitForGate(FakeClient.handshakeGates.get(this.url), signal);
            this.initialized = true;
        }
        async getToolList(_context?: unknown, signal?: AbortSignal) {
            this.signals.push(signal);
            await this.waitForGate(FakeClient.listGates.get(this.url), signal);
            return [{ name: "roll", description: `roll at ${this.url}`, inputSchema: { type: "object" } }];
        }
        async callTool(name: string, _args: unknown) {
            this.calls.push(name);
            return [{ type: "text", text: `${name} at ${this.url}` }];
        }
        destroy() {
            this.destroyed = true;
            this.initialized = false;
        }
    }
    return {
        fakes: {
            directoryImport: undefined as Promise<void> | undefined,
            directoryImportStarted: undefined as (() => void) | undefined,
            FakeClient,
            byUrl: (url: string) => FakeClient.all.filter((client) => client.url === url),
        },
        /** The module MCP servers per chat (`chaId/chatId`; "ambient" for a call without a chat). */
        urls: new Map<string, string[]>(),
    };
});

vi.mock("src/ts/process/mcp/mcplib", () => ({ MCPClient: fakes.FakeClient }));
// The registry always adds `internal:risuai` (`callOnlyMCPUrls`): its client is the fake too (the
// directory import and its index, whichever the dynamic import resolves to).
vi.mock("src/ts/process/mcp/risuaccess", () => ({ RisuAccessClient: fakes.FakeClient }));
vi.mock("src/ts/process/mcp/risuaccess/index", () => ({ RisuAccessClient: fakes.FakeClient }));
vi.mock("src/ts/process/mcp/risuaccess/client", () => ({ RisuAccessClient: fakes.FakeClient }));
vi.mock("src/ts/process/mcp/googlesearchclient", () => ({
    GoogleSearchClient: class extends fakes.FakeClient {
        constructor() {
            super("internal:googlesearch");
        }
    },
}));
vi.mock("src/ts/process/mcp/pluginmcp", () => ({ registeredCustomPluginMCPs: new Map() }));
vi.mock("src/ts/process/modules", () => ({
    getModuleMcps: (chatRef?: { chaId: string; chatId: string }) => [
        ...(urls.get(chatRef ? `${chatRef.chaId}/${chatRef.chatId}` : "ambient") ?? []),
    ],
}));
vi.mock("src/ts/storage/settingsViews.svelte", () => ({ settings: { authRefreshes: [] } }));
vi.mock("src/ts/storage/collectionStore.svelte", () => ({ addAuthRefresh: vi.fn(), addModule: vi.fn() }));
vi.mock("src/ts/storage/chatStore.svelte", async () =>
    (await import("src/ts/storage/tests/chatStoreMock")).createChatStoreMock(),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

type Mcp = typeof import("../mcp");
let mcp: Mcp;

const refA = { chaId: "a", chatId: "1" };
const refB = { chaId: "b", chatId: "1" };
const X = "http://x.test/mcp";
const Y = "http://y.test/mcp";
const settleMicrotasks = async () => {
    for (let i = 0; i < 50; i++) {
        await Promise.resolve();
    }
};
/** Holds `url`'s tool listing until the returned function is called. */
function holdListing(url: string) {
    let release!: () => void;
    fakes.FakeClient.listGates.set(url, new Promise<void>((resolve) => (release = resolve)));
    return () => {
        fakes.FakeClient.listGates.delete(url);
        release();
    };
}
const live = (url: string) => fakes.byUrl(url).filter((client) => !client.destroyed);

beforeEach(async () => {
    vi.resetModules();
    // A cached mock skips its import gate. Register a fresh factory even if a prior test loaded this client.
    vi.doMock("src/ts/process/mcp/filesystemclient", async () => {
        fakes.directoryImportStarted?.();
        await fakes.directoryImport;
        return {
            FileSystemClient: class extends fakes.FakeClient {
                constructor() {
                    super("internal:fs");
                }
            },
        };
    });
    fakes.FakeClient.all.length = 0;
    fakes.FakeClient.listGates.clear();
    fakes.FakeClient.handshakeGates.clear();
    fakes.FakeClient.handshakeStarted = undefined;
    urls.clear();
    urls.set("a/1", [X]);
    urls.set("b/1", [Y]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    mcp = await import("../mcp");
});

afterEach(() => {
    vi.doUnmock("src/ts/process/mcp/filesystemclient");
    vi.restoreAllMocks();
});

describe("the leased MCP clients", () => {
    it("a listing for chat A (server X) and a call for chat B (server Y) keep their own clients: B's initialization prunes X from the registry but destroys it only when A's listing ends; the same tool name resolves on the server of the call's chat", async () => {
        const releaseX = holdListing(X);
        const listing = mcp.getMCPTools(undefined, refA);
        await settleMicrotasks();
        expect(live(X)).toHaveLength(1);
        const [x] = live(X);
        expect(mcp.MCPs[X]).toBe(x);

        // B's call while A's listing waits: Y connected, X pruned from the registry, not destroyed (leased).
        expect(await mcp.callMCPTool("roll", { sides: 6 }, refB)).toEqual([{ type: "text", text: `roll at ${Y}` }]);
        expect(x.destroyed).toBe(false);
        expect(x.calls).toEqual([]);
        expect(mcp.MCPs[X]).toBeUndefined();
        expect(live(Y)).toHaveLength(1);
        expect(live(Y)[0].calls).toEqual(["roll"]);

        // A's listing answers X's tools, then X's lease ends and it is destroyed.
        releaseX();
        const tools = await listing;
        expect(tools.map((tool) => [tool.name, tool.mcpURL])).toEqual([["roll", X]]);
        expect(x.destroyed).toBe(true);
        // Y, pruned by nothing, stays; a call for A afterwards connects X again and prunes Y.
        expect(live(Y)).toHaveLength(1);
        expect(await mcp.callMCPTool("roll", {}, refA)).toEqual([{ type: "text", text: `roll at ${X}` }]);
        expect(live(X)).toHaveLength(1);
        expect(live(X)[0]).not.toBe(x);
        expect(live(Y)).toHaveLength(0);
    });

    it("the other order: B's call runs while A's listing is out, and an ambient initialization (no chat) in between destroys neither client in use", async () => {
        const releaseX = holdListing(X);
        const releaseY = holdListing(Y);
        const listingA = mcp.getMCPTools(undefined, refA);
        await settleMicrotasks();
        const callB = mcp.callMCPTool("roll", {}, refB);
        await settleMicrotasks();
        const [x] = live(X);
        const [y] = live(Y);
        expect(x).toBeDefined();
        expect(y).toBeDefined();
        // The playground's ambient initialization: no module servers; both leased clients survive it.
        await mcp.initializeMCPs();
        expect(x.destroyed).toBe(false);
        expect(y.destroyed).toBe(false);
        expect(mcp.MCPs[X]).toBeUndefined();
        expect(mcp.MCPs[Y]).toBeUndefined();
        releaseY();
        expect(await callB).toEqual([{ type: "text", text: `roll at ${Y}` }]);
        expect(y.destroyed).toBe(true);
        expect(x.destroyed).toBe(false);
        releaseX();
        expect((await listingA).map((tool) => tool.mcpURL)).toEqual([X]);
        expect(x.destroyed).toBe(true);
        // An unleased client the prune meets is destroyed at once.
        await mcp.initializeMCPs(undefined, refA);
        const [again] = live(X);
        await mcp.initializeMCPs(undefined, refB);
        expect(again.destroyed).toBe(true);
    });

    it("reuses a pruned remote only while an earlier listing still holds its lease", async () => {
        const release = holdListing(X);
        const listing = mcp.getMCPTools(undefined, refA);
        await settleMicrotasks();
        const [first] = live(X);
        await mcp.initializeMCPs(undefined, refB);
        expect(mcp.MCPs[X]).toBeUndefined();
        await mcp.initializeMCPs(undefined, refA);
        release();
        await listing;
        expect(fakes.byUrl(X)).toHaveLength(1);
        expect(mcp.MCPs[X]).toBe(first);
        expect(first.destroyed).toBe(false);
        await mcp.initializeMCPs(undefined, refB);
        expect(first.destroyed).toBe(true);
    });

    it.each(["finish", "cancel"])(
        "leases an already connected remote while an earlier module connects (%s)",
        async (outcome) => {
            await mcp.getTools(refA);
            const [x] = live(X);
            urls.set("b/1", [Y, X]);
            let release!: () => void;
            fakes.FakeClient.handshakeGates.set(Y, new Promise<void>((resolve) => (release = resolve)));
            const controller = new AbortController();
            const listing = mcp.getTools(refB, undefined, controller.signal);
            try {
                // The Playground prunes X while B is waiting for Y.
                await mcp.initializeMCPs();
                expect(mcp.MCPs[X]).toBeUndefined();
                if (outcome === "cancel") {
                    expect(x.destroyed).toBe(false);
                    controller.abort();
                    await expect(listing).rejects.toBe(controller.signal.reason);
                } else {
                    release();
                    expect((await listing).map((tool) => tool.mcpURL)).toEqual([Y, X]);
                    expect(fakes.byUrl(X).map((client) => client.handshakes)).toEqual([1]);
                    expect(mcp.MCPs[X]).toBe(x);
                    await mcp.initializeMCPs();
                }
                expect(x.destroyed).toBe(true);
                expect(live(Y)).toHaveLength(0);
            } finally {
                release();
                await Promise.allSettled([listing]);
            }
        },
    );

    it("two initializations of one server at once create one client, and a listing's leases are released on a failure too", async () => {
        const first = mcp.getMCPTools(undefined, refA);
        const second = mcp.getMCPTools(undefined, refA);
        expect((await first).map((tool) => tool.mcpURL)).toEqual([X]);
        expect((await second).map((tool) => tool.mcpURL)).toEqual([X]);
        expect(live(X)).toHaveLength(1);
        expect(fakes.byUrl(X)).toHaveLength(1);
        const [x] = live(X);
        // A failed listing releases its lease: the next prune destroys the client at once.
        vi.spyOn(x, "getToolList").mockRejectedValueOnce(new Error("boom"));
        await expect(mcp.getMCPTools(undefined, refA)).rejects.toThrow("boom");
        await mcp.initializeMCPs(undefined, refB);
        expect(x.destroyed).toBe(true);
    });
});

it("releases a cancelled listing's lease while an independent chat keeps working", async () => {
    const release = holdListing(X);
    const controller = new AbortController();
    const reason = new Error("listing cancelled");
    let failure: unknown;
    const listing = mcp.getMCPTools(undefined, refA, undefined, controller.signal).catch((error) => {
        failure = error;
    });
    try {
        await settleMicrotasks();
        const [x] = live(X);
        expect(x).toBeDefined();
        await mcp.getMCPTools(undefined, refB);
        expect(x.destroyed).toBe(false);
        controller.abort(reason);
        await settleMicrotasks();
        expect(failure).toBe(reason);
        expect(x.signals).toContain(controller.signal);
        expect(x.destroyed).toBe(true);
        expect((await mcp.getMCPTools(undefined, refB)).map((tool) => tool.mcpURL)).toEqual([Y]);
    } finally {
        release();
        await listing;
    }
});

it("lets one discovery leave without retiring another caller's connecting client", async () => {
    let release!: () => void;
    fakes.FakeClient.handshakeGates.set(X, new Promise<void>((resolve) => (release = resolve)));
    const controller = new AbortController();
    const first = mcp.getMCPTools(undefined, refA, undefined, controller.signal);
    const second = mcp.getMCPTools(undefined, refA);
    controller.abort();
    await expect(first).rejects.toBe(controller.signal.reason);
    release();
    expect(await second).toMatchObject([{ mcpURL: X }]);
    expect(fakes.byUrl(X)).toMatchObject([{ destroyed: false }]);
});

it("attempts a failed remote once per discovery when several modules name it", async () => {
    urls.set("a/1", [X, Y, X, X]);
    fakes.FakeClient.handshakeGates.set(X, Promise.reject(new Error("unavailable")));
    expect(await mcp.getTools(refA)).toMatchObject([{ mcpURL: Y }]);
    expect(fakes.byUrl(X)).toMatchObject([{ handshakes: 1, destroyed: true }]);

    fakes.FakeClient.handshakeGates.delete(X);
    expect(await mcp.getTools(refA)).toMatchObject([{ mcpURL: X }, { mcpURL: Y }]);
    expect(await mcp.callTool("roll", {}, refA)).toEqual([{ type: "text", text: `roll at ${X}` }]);
});

it("shares a failed connection across simultaneous discoveries and retries on the next request", async () => {
    fakes.FakeClient.handshakeGates.set(X, Promise.reject(new Error("unavailable")));
    const discover = () => mcp.getMCPTools(undefined, refA);
    expect(await Promise.all([discover(), discover()])).toEqual([[], []]);
    expect(fakes.byUrl(X)).toMatchObject([{ destroyed: true }]);
    fakes.FakeClient.handshakeGates.delete(X);
    expect(await discover()).toMatchObject([{ mcpURL: X }]);
    expect(fakes.byUrl(X)).toHaveLength(2);
});

it.each(["before the answer", "as the answer arrives"])(
    "retires a discovery client without publishing it when cancelled %s",
    async (when) => {
        let release!: () => void;
        fakes.FakeClient.handshakeGates.set(X, new Promise<void>((resolve) => (release = resolve)));
        const started = new Promise<void>((resolve) => (fakes.FakeClient.handshakeStarted = resolve));
        const controller = new AbortController();
        const reason = new Error("discovery cancelled");
        const discovery = mcp.getMCPTools(undefined, refA, undefined, controller.signal);
        try {
            await started;
            const [x] = live(X);
            // When the answer wins the gate, cancellation still precedes the registry continuation.
            if (when === "as the answer arrives") release();
            controller.abort(reason);
            await expect(Promise.race([discovery, settleMicrotasks()])).rejects.toBe(reason);
            expect(mcp.MCPs[X]).toBeUndefined();
            expect(x.destroyed).toBe(true);
        } finally {
            release();
            await Promise.allSettled([discovery]);
        }
    },
);

it("does not start a directory picker if cancelled while the tab client is dynamically imported", async () => {
    let release!: () => void;
    fakes.directoryImport = new Promise<void>((resolve) => {
        release = resolve;
    });
    const importing = new Promise<void>((resolve) => (fakes.directoryImportStarted = resolve));
    const controller = new AbortController();
    const reason = new Error("picker callback cancelled");
    const ready = mcp.readyTabClient("internal:fs", controller.signal);
    try {
        await importing;
        controller.abort(reason);
        await expect(Promise.race([ready, settleMicrotasks()])).rejects.toBe(reason);
    } finally {
        release();
        fakes.directoryImport = undefined;
        fakes.directoryImportStarted = undefined;
        await vi.dynamicImportSettled();
    }
    expect(fakes.byUrl("internal:fs").map((client) => client.handshakes)).toEqual([0]);
});

it.each(["internal:fs", "internal:googlesearch"])(
    "releases a pruned remote on abort while a second caller still awaits the %s prompt",
    async (identifier) => {
        await mcp.getTools(refA);
        const [remote] = live(X);
        urls.set("b/1", [identifier, X]);
        let release!: () => void;
        fakes.FakeClient.handshakeGates.set(identifier, new Promise<void>((resolve) => (release = resolve)));
        const controller = new AbortController();
        const prompting = new Promise<void>((resolve) => (fakes.FakeClient.handshakeStarted = resolve));
        const listing = mcp.getTools(refB, undefined, controller.signal);
        const other = mcp.readyTabClient(identifier);
        try {
            await prompting;
            await mcp.initializeMCPs();
            expect(mcp.MCPs[X]).toBeUndefined();
            expect(remote.destroyed).toBe(false);
            controller.abort();
            await expect(Promise.race([listing, settleMicrotasks()])).rejects.toBe(controller.signal.reason);
            expect(remote.destroyed).toBe(true);
            release();
            expect(await other).toBe(live(identifier)[0]);
            expect(fakes.byUrl(identifier)).toMatchObject([{ handshakes: 1 }]);
            expect(mcp.MCPs[identifier]).toBeUndefined();
        } finally {
            release();
            await Promise.allSettled([listing, other]);
        }
    },
);

it.each(["internal:fs", "internal:googlesearch"])("retries %s after the first handshake fails", async (url) => {
    urls.set("ambient", [url]);
    vi.spyOn(fakes.FakeClient.prototype, "checkHandshake").mockRejectedValueOnce(new Error("cancelled"));
    await expect(mcp.getMCPTools()).rejects.toThrow("cancelled");
    expect(mcp.MCPs[url]).toBeUndefined();
    expect(await mcp.getMCPTools()).toMatchObject([{ mcpURL: url }]);
    // The mock rejects the first attempt. Only the retry increments the client's count.
    expect(fakes.byUrl(url)).toMatchObject([{ handshakes: 1 }]);
});
