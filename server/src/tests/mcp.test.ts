// @vitest-environment node
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    MAX_MCP_MESSAGE_BYTES,
    MAX_OAUTH_BODY_BYTES,
    MCP_OAUTH_TIMEOUT_MS,
    MAX_TOOL_LIST_BYTES,
    MAX_TOOL_LIST_PAGES,
    MAX_TOOL_LIST_TOOLS,
    McpClient,
    McpClientClosedError,
    type McpIo,
} from "../mcp/client.ts";
import { countByteWork } from "./byteWork.ts";
import {
    accepted,
    type Call,
    type Handler,
    INFO,
    ioOf as harnessIoOf,
    json,
    legacy,
    legacyAnswer,
    methods,
    priv,
    recorder,
    rpcAnswer,
    sseStream,
    streamable,
    tool,
} from "./mcpTestHarness.ts";
import { sleep, waitFor } from "./testSupport.ts";

// The server MCP client's transport, session lifecycle, and OAuth through injected fetch.

vi.mock("node:crypto", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:crypto")>();
    let id = 0;
    return { ...actual, randomUUID: () => `00000000-0000-4000-8000-${(++id).toString(16).padStart(12, "0")}` };
});

const enc = new TextEncoder();
let lastOAuthState: string | null = null;
const ioOf = (overrides: Partial<McpIo> = {}, signal?: AbortSignal) =>
    harnessIoOf(
        {
            ...overrides,
            openUrl: (url) => {
                lastOAuthState = new URL(url).searchParams.get("state");
                overrides.openUrl?.(url);
            },
        },
        signal,
    );

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
}

/** A fetch that answers only when the request is aborted (a server that withholds its headers). */
const withheld = (call: Call) =>
    new Promise<Response>((_, reject) => {
        call.signal.addEventListener("abort", () => reject(call.signal.reason), { once: true });
    });

function client(
    fetchImpl: typeof fetch,
    options: { url?: string; timeoutMs?: number; refresh?: McpIo | unknown } = {},
) {
    return new McpClient(options.url ?? "http://mcp.test/mcp", {
        fetchImpl,
        readRefresh: () => options.refresh as never,
        ...(options.timeoutMs !== undefined ? { requestTimeoutMs: options.timeoutMs } : {}),
    });
}

afterEach(() => {
    lastOAuthState = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("McpClient over streamable HTTP", () => {
    it("releases its own streamable session once on retirement and never retries a refusal", async () => {
        for (const session of ["one", undefined]) {
            const serve = streamable({ session });
            const server = recorder((call, index) =>
                call.method === "DELETE" ? new Response(null, { status: 405 }) : serve(call, index),
            );
            const mcp = client(server.fetchImpl);
            await mcp.checkHandshake(ioOf());
            mcp.destroy();
            mcp.destroy();
            const releases = server.calls.filter((call) => call.method === "DELETE");
            expect(releases).toHaveLength(session ? 1 : 0);
            if (session) {
                expect(releases[0]).toMatchObject({
                    url: mcp.url,
                    headers: { "mcp-session-id": session },
                    raw: "",
                });
                expect(releases[0].signal.aborted).toBe(false);
            }
            expect(mcp.isClosed).toBe(true);
            expect(priv(mcp).sessionId).toBeNull();
        }
    });

    it("aborts an open response stream when the matching tool answer arrives", async () => {
        const stream = sseStream();
        const content = [{ type: "text", text: "done" }];
        const server = recorder(
            streamable({
                onCall: (call) => {
                    stream.event({ jsonrpc: "2.0", id: call.rpc.id, result: { content } });
                    return stream.response;
                },
            }),
        );
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.callTool("echo", {}, ioOf())).toEqual(content);
            expect(stream.open).toBe(true);
            expect(server.calls.at(-1)?.signal.aborted).toBe(true);
        } finally {
            stream.close();
            mcp.destroy();
        }
    });

    it("reuses a ping reply slot when its deadline aborts the POST", async () => {
        vi.useFakeTimers();
        const deadlines: AbortController[] = [];
        vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
            const deadline = new AbortController();
            deadlines.push(deadline);
            return deadline.signal;
        });
        let ping = 0;
        const serve = streamable({
            onCall: (call) => {
                const stream = sseStream(call.signal);
                const count = ping === 0 ? 5 : 1;
                for (let i = 0; i < count; i++) {
                    stream.event({ jsonrpc: "2.0", id: `ping-${++ping}`, method: "ping" });
                }
                stream.event({ jsonrpc: "2.0", id: call.rpc.id, result: { content: [] } });
                return stream.response;
            },
        });
        const replies: Call[] = [];
        const server = recorder((call, index) => {
            if (!call.rpc?.method) {
                replies.push(call);
                return withheld(call);
            }
            return serve(call, index);
        });
        const mcp = client(server.fetchImpl);
        try {
            await mcp.callTool("echo", {}, ioOf());
            expect(replies.map((call) => call.rpc.id)).toEqual(["ping-1", "ping-2", "ping-3", "ping-4"]);
            deadlines[0]?.abort(new DOMException("Ping deadline", "TimeoutError"));
            await vi.advanceTimersByTimeAsync(0);
            await mcp.callTool("echo", {}, ioOf());
            expect(replies.map((call) => call.rpc.id)).toEqual(["ping-1", "ping-2", "ping-3", "ping-4", "ping-6"]);
            expect(replies[0].signal.aborted).toBe(true);
        } finally {
            mcp.destroy();
        }
    });

    it("keeps the initialize session id when a JSON listing sends another one", async () => {
        const serve = streamable({ session: "session-a" });
        const server = recorder((call, index) =>
            call.rpc?.method === "tools/list"
                ? rpcAnswer(call, { result: { tools: [tool("echo")] } }, { "Mcp-Session-Id": "session-b" })
                : serve(call, index),
        );
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([tool("echo")]);
            await mcp.callTool("echo", {}, ioOf());
            expect(server.calls.at(-1)).toMatchObject({
                rpc: { method: "tools/call" },
                headers: { "mcp-session-id": "session-a" },
            });
        } finally {
            mcp.destroy();
        }
    });

    it("holds at most four ping replies per client across SSE transports and reuses settled slots", async () => {
        for (const transport of ["streamable", "legacy"] as const) {
            const held: { resolve(response: Response): void; reject(error: Error): void }[] = [];
            let active = 0;
            let peak = 0;
            let wave = 0;
            const remote = legacy();
            const pings = () =>
                Array.from({ length: 8 }, (_, i) => ({ jsonrpc: "2.0", id: `ping-${wave}-${i}`, method: "ping" }));
            const base = streamable({
                onCall: (call) => {
                    const stream = sseStream(call.signal);
                    for (const ping of pings()) stream.event(ping);
                    stream.event({ jsonrpc: "2.0", id: call.rpc.id, result: { content: [] } });
                    stream.close();
                    return stream.response;
                },
            });
            const server = recorder((call, index) => {
                if (call.rpc?.id !== undefined && !call.rpc.method) {
                    expect(call.rpc).toEqual({ jsonrpc: "2.0", id: expect.stringMatching(/^ping-/), result: {} });
                    active++;
                    peak = Math.max(peak, active);
                    return new Promise<Response>((resolve, reject) => {
                        let settled = false;
                        held.push({
                            resolve: (response) => {
                                if (!settled) active--;
                                settled = true;
                                resolve(response);
                            },
                            reject: (error) => {
                                if (!settled) active--;
                                settled = true;
                                reject(error);
                            },
                        });
                    });
                }
                if (transport === "legacy") {
                    if (call.rpc?.method === "tools/call") {
                        for (const ping of pings()) remote.session.event(ping);
                    }
                    return remote.handler(call, index);
                }
                return base(call, index);
            });
            const mcp = client(server.fetchImpl);
            try {
                await mcp.callTool("echo", {}, ioOf());
                // The answer follows all eight pings; none of their fetches has settled.
                expect(held).toHaveLength(4);
                expect(active).toBe(4);
                held[0].resolve(accepted());
                held[1].reject(new Error("reply failed"));
                // Only local promise continuations run: no clock or network polling.
                for (let i = 0; i < 20; i++) await Promise.resolve();
                expect(held).toHaveLength(4);
                wave++;
                await mcp.callTool("echo", {}, ioOf());
                expect(held).toHaveLength(6);
                expect(active).toBe(4);
                expect(peak).toBe(4);
                expect(mcp.isClosed).toBe(false);
            } finally {
                for (const reply of held) reply.resolve(accepted());
                mcp.destroy();
            }
        }
    });

    it("handshakes once with the tab client's bodies and headers, lists every page, caches the list, and calls a tool over JSON, an event stream, and an RPC error", async () => {
        const server = recorder(
            streamable({
                pages: [[tool("echo")], [tool("shout"), tool("fail")]],
                session: "s-1",
                onCall: (call) => {
                    const name = call.rpc.params.name;
                    if (name === "fail") {
                        return rpcAnswer(call, { error: { code: -32000, message: "tool exploded" } });
                    }
                    if (name === "shout") {
                        const stream = sseStream(call.signal);
                        stream.event(
                            { jsonrpc: "2.0", id: call.rpc.id, result: { content: [{ type: "text", text: "SHOUT" }] } },
                            "message",
                        );
                        stream.close();
                        return stream.response;
                    }
                    return rpcAnswer(call, {
                        result: { content: [{ type: "text", text: `echo:${call.rpc.params.arguments.text}` }] },
                    });
                },
            }),
        );
        const mcp = client(server.fetchImpl);
        const io = ioOf();
        const tools = await mcp.getToolList(io);
        expect(tools.map((entry) => entry.name)).toEqual(["echo", "shout", "fail"]);
        expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list"]);
        expect(server.calls[0].rpc).toMatchObject({
            jsonrpc: "2.0",
            id: expect.any(String),
            method: "initialize",
            params: {
                protocolVersion: "2025-03-26",
                capabilities: {},
                clientInfo: { name: "RS-MCP-CLIENT", version: "1.0.0" },
            },
        });
        expect(server.calls[0].headers).toMatchObject({
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
        });
        expect(server.calls[0].headers["mcp-session-id"]).toBeUndefined();
        expect(server.calls[0].headers.authorization).toBeUndefined();
        // The notification has no id and no params; the session id is sent from then on.
        expect(server.calls[1].rpc).toEqual({ jsonrpc: "2.0", method: "notifications/initialized" });
        expect(server.calls[1].headers["mcp-session-id"]).toBe("s-1");
        expect(server.calls[2].rpc.params).toEqual({});
        expect(server.calls[3].rpc.params).toEqual({ cursor: "1" });
        // The non-empty list is cached: no request.
        expect(await mcp.getToolList(io)).toBe(tools);
        expect(server.calls).toHaveLength(4);

        expect(await mcp.callTool("echo", { text: "hi" }, io)).toEqual([{ type: "text", text: "echo:hi" }]);
        expect(server.calls[4].rpc).toMatchObject({
            method: "tools/call",
            params: { name: "echo", arguments: { text: "hi" } },
        });
        expect(await mcp.callTool("shout", {}, io)).toEqual([{ type: "text", text: "SHOUT" }]);
        const failed = await mcp.callTool("fail", {}, io);
        expect(failed).toEqual([{ type: "text", text: expect.stringContaining("Error calling fail") }]);
        expect(failed[0]).toMatchObject({ text: expect.stringContaining("tool exploded") });
        expect(priv(mcp).pending.size).toBe(0);

        mcp.destroy();
        expect(mcp.isClosed).toBe(true);
        await expect(mcp.callTool("echo", {}, io)).rejects.toBeInstanceOf(McpClientClosedError);
    });

    it("settles the answer when its own stream ends first, bounds a JSON body, and answers a bad body or content type as an RPC error", async () => {
        let mode: "eof" | "big" | "bad" | "html" = "eof";
        const server = recorder((call) => {
            if (call.rpc?.id === undefined) {
                return accepted();
            }
            if (call.rpc.method === "initialize") {
                return rpcAnswer(call, { result: INFO });
            }
            switch (mode) {
                case "eof": {
                    const stream = sseStream(call.signal);
                    stream.event({ jsonrpc: "2.0", method: "notifications/progress", params: {} }, "message");
                    stream.close();
                    return stream.response;
                }
                case "big":
                    return rpcAnswer(call, {
                        result: { content: [{ type: "text", text: "x".repeat(MAX_MCP_MESSAGE_BYTES) }] },
                    });
                case "bad":
                    return new Response("{not json", { status: 200, headers: { "content-type": "application/json" } });
                default:
                    return new Response("<html>", { status: 200, headers: { "content-type": "text/html" } });
            }
        });
        const mcp = client(server.fetchImpl);
        const io = ioOf();
        await mcp.checkHandshake(io);
        const text = async () => (await mcp.callTool("echo", {}, io))[0] as { text: string };
        expect((await text()).text).toContain("The MCP stream ended without an answer");
        mode = "big";
        expect((await text()).text).toContain("Internal Error");
        mode = "bad";
        expect((await text()).text).toContain("Internal Error");
        mode = "html";
        expect((await text()).text).toContain("Invalid Content-Type");
        expect(priv(mcp).pending.size).toBe(0);
        mcp.destroy();
    });

    it("ends a request at its deadline and rejects when the caller aborts, leaving no pending entry", async () => {
        vi.useFakeTimers();
        // Resolved once the handler holds a request (its abort listener installed).
        let held: (() => void) | null = null;
        const server = recorder((call) => {
            if (call.rpc?.id === undefined) {
                return accepted();
            }
            if (call.rpc.method === "initialize") {
                return rpcAnswer(call, { result: INFO });
            }
            const response = withheld(call);
            held?.();
            return response;
        });
        const mcp = client(server.fetchImpl, { timeoutMs: 40 });
        try {
            await mcp.checkHandshake(ioOf());
            let settled = false;
            const late = mcp.callTool("echo", {}, ioOf()).finally(() => {
                settled = true;
            });
            await vi.advanceTimersByTimeAsync(39);
            expect(settled).toBe(false);
            expect(server.calls[2].signal.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(((await late)[0] as { text: string }).text).toMatch(/timed out|Internal Error/);
            expect(server.calls[2].signal.aborted).toBe(true);

            const controller = new AbortController();
            const holding = new Promise<void>((resolve) => {
                held = resolve;
            });
            const pending = mcp.callTool("echo", {}, ioOf({}, controller.signal));
            await holding;
            controller.abort(new Error("caller gone"));
            await expect(pending).rejects.toThrow("caller gone");
            expect(server.calls[3].signal.aborted).toBe(true);
            expect(priv(mcp).pending.size).toBe(0);
        } finally {
            mcp.destroy();
        }
    });

    it("resets the session on a 404 with a session id or a 401 with a token and repeats the request once without them", async () => {
        let initializes = 0;
        const server = recorder((call) => {
            if (call.rpc?.id === undefined) {
                return accepted();
            }
            if (call.rpc.method === "initialize") {
                initializes++;
                if (call.headers["mcp-session-id"] === "stale") {
                    return json({}, 404);
                }
                if (call.headers.authorization === "Bearer stale") {
                    return json({}, 401);
                }
                return rpcAnswer(call, { result: INFO }, { "Mcp-Session-Id": "fresh" });
            }
            return rpcAnswer(call, { result: {} });
        });
        for (const stale of ["session", "token"] as const) {
            const mcp = client(server.fetchImpl);
            if (stale === "session") {
                priv(mcp).sessionId = "stale";
            } else {
                priv(mcp).accessToken = "stale";
            }
            expect((await mcp.checkHandshake(ioOf())).serverInfo.name).toBe("mock");
            expect(priv(mcp).sessionId).toBe("fresh");
            expect(priv(mcp).accessToken).toBeNull();
            mcp.destroy();
        }
        expect(initializes).toBe(4);
    });

    it("shares one paginated tool listing across eight concurrent cold callers", async () => {
        vi.useFakeTimers();
        const tools = [tool("alpha"), tool("beta")];
        const firstPageRequested = deferred();
        const releaseFirstPage = deferred();
        const remote = streamable({ pages: [[tools[0]], [tools[1]]] });
        const server = recorder(async (call, index) => {
            if (call.rpc?.method === "tools/list" && call.rpc.params?.cursor === undefined) {
                firstPageRequested.resolve();
                await releaseFirstPage.promise;
            }
            return remote(call, index);
        });
        const mcp = client(server.fetchImpl);
        try {
            const listings = Promise.all(Array.from({ length: 8 }, () => mcp.getToolList(ioOf())));
            await firstPageRequested.promise;
            releaseFirstPage.resolve();
            expect(await listings).toEqual(Array.from({ length: 8 }, () => tools));
            const pages = server.calls.filter((call) => call.rpc?.method === "tools/list");
            expect(pages.map((call) => call.rpc.params?.cursor)).toEqual([undefined, "1"]);
        } finally {
            releaseFirstPage.resolve();
            mcp.destroy();
        }
    });

    it("caches a successful empty tool listing", async () => {
        vi.useFakeTimers();
        const server = recorder(streamable({ pages: [[]] }));
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([]);
            expect(await mcp.getToolList(ioOf())).toEqual([]);
            expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
        } finally {
            mcp.destroy();
        }
    });

    it("refreshes the cached tool list after a session reset", async () => {
        vi.useFakeTimers();
        const before = streamable({ pages: [[tool("old")]], session: "old-session" });
        const after = streamable({ pages: [[tool("new")]], session: "new-session" });
        let expired = false;
        const server = recorder((call, index) => {
            if (expired && call.headers["mcp-session-id"] === "old-session") {
                return json({}, 404);
            }
            return (expired ? after : before)(call, index);
        });
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([tool("old")]);
            expired = true;
            await mcp.callTool("old", {}, ioOf());
            expect(await mcp.getToolList(ioOf())).toEqual([tool("new")]);
            expect(methods(server.calls).filter((method) => method === "initialize")).toHaveLength(2);
            const listings = server.calls.filter((call) => call.rpc?.method === "tools/list");
            expect(listings.map((call) => call.headers["mcp-session-id"])).toEqual(["old-session", "new-session"]);
        } finally {
            mcp.destroy();
        }
    });

    it("refreshes the cached tool list after an SSE tools/list_changed notification", async () => {
        vi.useFakeTimers();
        const content = [{ type: "text", text: "done" }];
        const onCall = (call: Call) => {
            const stream = sseStream(call.signal);
            stream.event({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
            stream.event({ jsonrpc: "2.0", id: call.rpc.id, result: { content } });
            stream.close();
            return stream.response;
        };
        const before = streamable({ pages: [[tool("old")]], onCall });
        const after = streamable({ pages: [[tool("new")]], onCall });
        let changed = false;
        const server = recorder((call, index) => (changed ? after : before)(call, index));
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([tool("old")]);
            changed = true;
            expect(await mcp.callTool("old", {}, ioOf())).toEqual(content);
            expect(await mcp.getToolList(ioOf())).toEqual([tool("new")]);
            expect(methods(server.calls)).toEqual([
                "initialize",
                "notifications/initialized",
                "tools/list",
                "tools/call",
                "tools/list",
            ]);
        } finally {
            mcp.destroy();
        }
    });

    it("replaces a pending tool listing after tools/list_changed and keeps sharing its replacement", async () => {
        vi.useFakeTimers();
        const old = deferred();
        const replacement = deferred();
        const requests: Call[] = [];
        const remote = streamable({
            onCall: (call) => {
                const stream = sseStream(call.signal);
                stream.event({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
                stream.event({ jsonrpc: "2.0", id: call.rpc.id, result: { content: [] } });
                stream.close();
                return stream.response;
            },
        });
        const server = recorder(async (call, index) => {
            if (call.rpc?.method !== "tools/list") return remote(call, index);
            const first = requests.length === 0;
            requests.push(call);
            await (first ? old : replacement).promise;
            return rpcAnswer(call, { result: { tools: first ? [tool("stale")] : [] } });
        });
        const mcp = client(server.fetchImpl);
        const caller = new AbortController();
        const waiters: Promise<unknown>[] = [];
        try {
            const original = mcp.getToolList(ioOf());
            waiters.push(original);
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toHaveLength(1);
            await mcp.callTool("notify", {}, ioOf());

            const fresh = mcp.getToolList(ioOf());
            const cancelled = mcp.getToolList(ioOf({}, caller.signal));
            waiters.push(fresh, cancelled);
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toHaveLength(2);
            old.resolve();
            expect(await original).toEqual([tool("stale")]);

            const joining = mcp.getToolList(ioOf());
            waiters.push(joining);
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toHaveLength(2);
            const reason = new Error("caller left the replacement listing");
            caller.abort(reason);
            await expect(cancelled).rejects.toBe(reason);
            expect(requests[1].signal.aborted).toBe(false);
            replacement.resolve();
            expect(await Promise.all([fresh, joining])).toEqual([[], []]);
            expect(await mcp.getToolList(ioOf())).toEqual([]);
            expect(requests).toHaveLength(2);
        } finally {
            old.resolve();
            replacement.resolve();
            const settled = Promise.allSettled(waiters);
            mcp.destroy();
            await settled;
        }
    });

    it("rejects an aborted tool-list waiter while the shared listing completes for another caller", async () => {
        vi.useFakeTimers();
        const listingRequested = deferred<Call>();
        const releaseListing = deferred();
        const remote = streamable({ pages: [[tool("echo")]] });
        const server = recorder(async (call, index) => {
            if (call.rpc?.method === "tools/list") {
                listingRequested.resolve(call);
                await Promise.race([releaseListing.promise, withheld(call)]);
            }
            return remote(call, index);
        });
        const mcp = client(server.fetchImpl);
        try {
            await mcp.checkHandshake(ioOf());
            const caller = new AbortController();
            const leaving = mcp.getToolList(ioOf({}, caller.signal));
            const staying = Promise.allSettled([mcp.getToolList(ioOf())]);
            const request = await listingRequested.promise;
            const reason = new Error("caller left the listing");
            caller.abort(reason);
            await expect(leaving).rejects.toBe(reason);
            expect(request.signal.aborted).toBe(false);

            releaseListing.resolve();
            expect(await staying).toEqual([{ status: "fulfilled", value: [tool("echo")] }]);
            expect(methods(server.calls).filter((method) => method === "tools/list")).toHaveLength(1);
        } finally {
            releaseListing.resolve();
            mcp.destroy();
        }
    });

    it("rejects a failed later tool-list page and retries every page before caching a complete list", async () => {
        const failures: ((call: Call) => Response)[] = [
            (call) => rpcAnswer(call, { error: { code: -32603, message: "listing failed" } }),
            (call) => rpcAnswer(call, { error: { code: -32603, message: "listing failed" }, result: { tools: [] } }),
            (call) => json({ jsonrpc: "2.0", id: call.rpc.id, result: { tools: [] } }, 503),
            (call) => rpcAnswer(call, { result: {} }),
            (call) => rpcAnswer(call, { result: { tools: {} } }),
        ];
        for (const fail of failures) {
            let healthy = false;
            const pages: string[] = [];
            const server = recorder((call) => {
                if (call.rpc?.id === undefined) return accepted();
                if (call.rpc.method === "initialize") return rpcAnswer(call, { result: INFO });
                const cursor = call.rpc.params?.cursor ?? "first";
                pages.push(cursor);
                if (cursor === "first") {
                    return rpcAnswer(call, { result: { tools: [tool("alpha")], nextCursor: "second" } });
                }
                return healthy ? rpcAnswer(call, { result: { tools: [tool("beta")] } }) : fail(call);
            });
            const mcp = client(server.fetchImpl);
            try {
                await expect(mcp.getToolList(ioOf())).rejects.toThrow("Failed to list MCP tools");
                expect(pages).toEqual(["first", "second"]);
                healthy = true;
                expect(await mcp.getToolList(ioOf())).toEqual([tool("alpha"), tool("beta")]);
                expect(pages).toEqual(["first", "second", "first", "second"]);
                expect(await mcp.getToolList(ioOf())).toEqual([tool("alpha"), tool("beta")]);
                expect(pages).toEqual(["first", "second", "first", "second"]);
            } finally {
                mcp.destroy();
            }
        }
        const server = recorder(streamable({ pages: [[]] }));
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([]);
            expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
        } finally {
            mcp.destroy();
        }
    });

    it("bounds the tool list: a repeated cursor, too many pages, too many tools; a malformed descriptor is left out and a server without tools offers none", async () => {
        const cases: { pages: Record<string, unknown>; error: RegExp | null; names?: string[] }[] = [
            {
                pages: { "": { tools: [tool("a")], nextCursor: "x" }, x: { tools: [tool("b")], nextCursor: "x" } },
                error: /repeats a cursor/,
            },
            {
                pages: Object.fromEntries(
                    Array.from({ length: MAX_TOOL_LIST_PAGES + 1 }, (_, i) => [
                        i === 0 ? "" : String(i),
                        { tools: [tool(`t${i}`)], nextCursor: String(i + 1) },
                    ]),
                ),
                error: /too many pages/,
            },
            {
                pages: { "": { tools: Array.from({ length: MAX_TOOL_LIST_TOOLS + 1 }, (_, i) => tool(`t${i}`)) } },
                error: /too large/,
            },
            {
                pages: {
                    "": {
                        tools: [
                            tool("good"),
                            { name: 7 },
                            { name: "" },
                            { name: "no-schema" },
                            { name: "bad-description", description: 1, inputSchema: {} },
                            { name: "no-description", inputSchema: { type: "object" } },
                            "junk",
                        ],
                    },
                },
                error: null,
                names: ["good", "no-description"],
            },
        ];
        for (const entry of cases) {
            const server = recorder((call) => {
                if (call.rpc?.id === undefined) {
                    return accepted();
                }
                if (call.rpc.method === "initialize") {
                    return rpcAnswer(call, { result: INFO });
                }
                return rpcAnswer(call, { result: entry.pages[call.rpc.params?.cursor ?? ""] ?? { tools: [] } });
            });
            const mcp = client(server.fetchImpl);
            if (entry.error) {
                await expect(mcp.getToolList(ioOf())).rejects.toThrow(entry.error);
            } else {
                const listed = await mcp.getToolList(ioOf());
                expect(listed.map((t) => t.name)).toEqual(entry.names);
                expect(listed[1]).toEqual({ name: "no-description", description: "", inputSchema: { type: "object" } });
            }
            mcp.destroy();
        }
        const server = recorder(streamable({ info: { ...INFO, capabilities: {} } }));
        const mcp = client(server.fetchImpl);
        expect(await mcp.getToolList(ioOf())).toEqual([]);
        await expect(mcp.callTool("echo", {}, ioOf())).rejects.toThrow("does not support tools");
        expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized"]);
        mcp.destroy();
    });

    it("omits tools whose input schema is an array", async () => {
        const valid = tool("valid");
        const serve = streamable();
        const server = recorder((call, index) =>
            call.rpc?.method === "tools/list"
                ? rpcAnswer(call, { result: { tools: [valid, { name: "invalid", inputSchema: [] }] } })
                : serve(call, index),
        );
        const mcp = client(server.fetchImpl);
        try {
            expect(await mcp.getToolList(ioOf())).toEqual([valid]);
        } finally {
            mcp.destroy();
        }
    });

    it("rejects a tool list one byte over the combined page budget and restarts at the first page", async () => {
        const first = tool("first");
        const second = { ...tool("second"), description: "" };
        const size = Buffer.byteLength(JSON.stringify(first)) + Buffer.byteLength(JSON.stringify(second));
        const oversized = { ...second, description: "x".repeat(MAX_TOOL_LIST_BYTES + 1 - size) };
        let serve = streamable({ pages: [[first], [oversized]] });
        const server = recorder((call, index) => serve(call, index));
        const mcp = client(server.fetchImpl);
        try {
            await expect(mcp.getToolList(ioOf())).rejects.toThrow("tool list is too large");
            serve = streamable({ pages: [[first], [second]] });
            expect(await mcp.getToolList(ioOf())).toEqual([first, second]);
            expect(
                server.calls.filter((call) => call.rpc?.method === "tools/list").map((call) => call.rpc.params),
            ).toEqual([{}, { cursor: "1" }, {}, { cursor: "1" }]);
        } finally {
            mcp.destroy();
        }
    });

    it("rejects a cursor that reappears after a different cursor without requesting another page", async () => {
        const serve = streamable();
        const cursors: string[] = [];
        const server = recorder((call, index) => {
            if (call.rpc?.method !== "tools/list") return serve(call, index);
            cursors.push(call.rpc.params.cursor ?? "");
            return rpcAnswer(call, { result: { tools: [], nextCursor: ["A", "B", "A"][cursors.length - 1] } });
        });
        const mcp = client(server.fetchImpl);
        try {
            await expect(mcp.getToolList(ioOf())).rejects.toThrow("tool list repeats a cursor");
            expect(cursors).toEqual(["", "A", "B"]);
        } finally {
            mcp.destroy();
        }
    });
});

describe("McpClient over the legacy SSE transport", () => {
    it("keeps a replacement session when the abandoned reader ends", async () => {
        vi.useFakeTimers();
        const remote = legacy();
        const abandoned = sseStream();
        const reading = deferred<AbortSignal>();
        let firstGet = true;
        const server = recorder((call, index) => {
            if (call.method === "GET" && firstGet) {
                firstGet = false;
                reading.resolve(call.signal);
                return abandoned.response;
            }
            return remote.handler(call, index);
        });
        const mcp = client(server.fetchImpl);
        const caller = new AbortController();
        const first = mcp.checkHandshake(ioOf({}, caller.signal)).catch((error: unknown) => error);
        try {
            const signal = await reading.promise;
            await vi.advanceTimersByTimeAsync(0);
            expect(abandoned.response.body?.locked).toBe(true);
            const reason = new Error("caller left");
            caller.abort(reason);
            expect(await first).toBe(reason);
            expect(signal.aborted).toBe(true);

            await mcp.checkHandshake(ioOf());
            abandoned.close();
            await vi.advanceTimersByTimeAsync(0);
            expect(await mcp.callTool("legacy_tool", {}, ioOf())).toEqual([{ type: "text", text: "legacy" }]);
            expect(server.calls.filter((call) => call.method === "GET")).toHaveLength(2);
        } finally {
            abandoned.close();
            mcp.destroy();
        }
    });

    it("keeps legacy POSTs on the configured origin when the endpoint starts with two slashes", async () => {
        const session = sseStream();
        const origin = "http://mcp.test";
        const server = recorder((call) => {
            if (call.method === "GET") {
                session.push("event: endpoint\ndata: //other.test/rpc\n\n");
                return session.response;
            }
            if (call.url === `${origin}/sse`) return json({}, 404);
            if (call.rpc?.id !== undefined) {
                session.event({ jsonrpc: "2.0", id: call.rpc.id, ...legacyAnswer(call.rpc) });
            }
            return accepted();
        });
        const mcp = client(server.fetchImpl, { url: `${origin}/sse` });
        try {
            expect(await mcp.callTool("legacy_tool", {}, ioOf())).toEqual([{ type: "text", text: "legacy" }]);
            expect(
                server.calls.filter((call) => call.method === "POST").map((call) => new URL(call.url).origin),
            ).toEqual([origin, origin, origin, origin]);
        } finally {
            session.close();
            mcp.destroy();
        }
    });

    it("settles a forbidden legacy tool POST without waiting for an SSE answer", async () => {
        vi.useFakeTimers();
        const remote = legacy();
        const server = recorder((call, index) =>
            call.rpc?.method === "tools/call"
                ? new Response(null, { status: 403, statusText: "Forbidden" })
                : remote.handler(call, index),
        );
        const mcp = client(server.fetchImpl);
        let content: Awaited<ReturnType<McpClient["callTool"]>> | undefined;
        const pending = mcp.callTool("legacy_tool", {}, ioOf()).then((value) => (content = value));
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(content).toEqual([{ type: "text", text: expect.stringContaining('"code":403') }]);
        } finally {
            mcp.destroy();
            await pending;
        }
    });

    it.each([
        ["messages", "", "/base/messages"],
        ["http://mcp.test/base/messages", "", "/base/messages"],
        ["messages", "http://mcp.test/base/mcp/", "/base/mcp/messages"],
    ])(
        "resolves the legacy endpoint %s after a 405 with GET response URL '%s'",
        async (target, responseUrl, expected) => {
            const remote = legacy(target, responseUrl);
            const server = recorder((call, index) =>
                call.method === "POST" && call.url.endsWith("/mcp") ? json({}, 405) : remote.handler(call, index),
            );
            const mcp = client(server.fetchImpl, { url: "http://mcp.test/base/mcp" });
            try {
                expect((await mcp.getToolList(ioOf())).map((tool) => tool.name)).toEqual(["legacy_tool"]);
                expect(server.calls.at(-1)?.url).toBe("http://mcp.test" + expected);
                expect(remote.sessions).toHaveLength(1);
                expect(remote.posts[0].params.protocolVersion).toBe("2024-11-05");
            } finally {
                mcp.destroy();
            }
        },
    );

    it("falls back on a 404, posts to the origin's endpoint and reads the answers on the session stream, answers a ping, and drops an unknown id", async () => {
        const remote = legacy();
        const server = recorder(remote.handler);
        const mcp = client(server.fetchImpl, { url: "http://mcp.test/sse" });
        const io = ioOf();
        const tools = await mcp.getToolList(io);
        expect(tools.map((t) => t.name)).toEqual(["legacy_tool"]);
        expect(server.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
            "POST http://mcp.test/sse",
            "GET http://mcp.test/sse",
            "POST http://mcp.test/messages",
            "POST http://mcp.test/messages",
            "POST http://mcp.test/messages",
        ]);
        expect(server.calls[1].headers.accept).toBe("text/event-stream");
        expect(server.calls[2].headers.accept).toBe("*/*");
        expect(server.calls[2].rpc).toMatchObject({ method: "initialize", params: { protocolVersion: "2024-11-05" } });
        expect(remote.posts.map((rpc) => rpc.method)).toEqual([
            "initialize",
            "notifications/initialized",
            "tools/list",
        ]);

        remote.session.event({ jsonrpc: "2.0", id: "ping-1", method: "ping" });
        await waitFor(() => remote.posts.some((rpc) => rpc.id === "ping-1"));
        expect(remote.posts.at(-1)).toEqual({ jsonrpc: "2.0", id: "ping-1", result: {} });
        remote.session.event({ jsonrpc: "2.0", id: "nobody", result: { stray: true } });
        expect(await mcp.callTool("legacy_tool", {}, io)).toEqual([{ type: "text", text: "legacy" }]);
        expect(priv(mcp).pending.size).toBe(0);
        expect(remote.session.open).toBe(true);
        mcp.destroy();
        // The session stream ends with the client.
        expect(remote.session.open).toBe(false);
    });

    it("settles every pending answer when the session stream ends, resets the session, and handshakes again on the next call", async () => {
        const remote = legacy();
        remote.answer = (rpc) => (rpc.method === "tools/call" ? null : legacyAnswer(rpc));
        const server = recorder(remote.handler);
        const mcp = client(server.fetchImpl, { url: "http://mcp.test/sse" });
        const io = ioOf();
        await mcp.checkHandshake(io);
        const pending = mcp.callTool("legacy_tool", {}, io);
        await waitFor(() => remote.posts.some((rpc) => rpc.method === "tools/call"));
        expect(priv(mcp).pending.size).toBe(1);
        remote.session.close();
        expect((await pending)[0]).toMatchObject({
            type: "text",
            text: expect.stringContaining("session stream ended"),
        });
        expect(priv(mcp).pending.size).toBe(0);
        expect(priv(mcp).serverInfo).toBeNull();
        expect(priv(mcp).sseEndpoint).toBeNull();
        expect(priv(mcp).legacy).toBeNull();

        remote.answer = legacyAnswer;
        expect(await mcp.callTool("legacy_tool", {}, io)).toEqual([{ type: "text", text: "legacy" }]);
        expect(server.calls.filter((call) => call.method === "GET")).toHaveLength(2);
        expect(remote.posts.filter((rpc) => rpc.method === "initialize")).toHaveLength(2);
        mcp.destroy();
    });

    it.each(["headers", "endpoint"])(
        "uses one deadline for legacy GET and endpoint discovery (missing %s) and keeps a connected session alive",
        async (missing) => {
            vi.useFakeTimers();
            const remote = legacy();
            const server = recorder(async (call, index) => {
                if (call.method !== "GET" || index !== 1) return remote.handler(call, index);
                if (missing === "headers") return withheld(call);
                // A slow GET leaves just 10 ms to receive the endpoint event.
                await new Promise<void>((resolve) => setTimeout(resolve, 30));
                return sseStream(call.signal).response;
            });
            const mcp = client(server.fetchImpl, { url: "http://mcp.test/sse", timeoutMs: 40 });
            try {
                let settled = false;
                const first = mcp
                    .checkHandshake(ioOf())
                    .catch((error: unknown) => error)
                    .finally(() => {
                        settled = true;
                    });
                await vi.advanceTimersByTimeAsync(39);
                expect(settled).toBe(false);
                expect(server.calls[1].signal.aborted).toBe(false);
                await vi.advanceTimersByTimeAsync(1);
                expect(server.calls[1].signal.aborted).toBe(true);
                expect(settled).toBe(true);
                const failure = await first;
                expect(failure).toBeInstanceOf(Error);
                if (missing === "headers")
                    expect(failure).toMatchObject({ message: expect.stringContaining("did not connect in time") });

                expect((await mcp.checkHandshake(ioOf())).serverInfo.name).toBe("mock");
                await vi.advanceTimersByTimeAsync(100);
                expect(remote.session.open).toBe(true);
                expect(await mcp.callTool("legacy_tool", {}, ioOf())).toEqual([{ type: "text", text: "legacy" }]);
            } finally {
                mcp.destroy();
            }
        },
    );

    it("publishes nothing from a handshake whose session ended right after the initialize answer or during the initialized notification, and handshakes afresh next", async () => {
        for (const endAt of ["initialize", "notifications/initialized"]) {
            const remote = legacy();
            remote.after = (rpc, session) => {
                if (rpc.method === endAt) {
                    session.close();
                }
            };
            const server = recorder(remote.handler);
            const mcp = client(server.fetchImpl, { url: "http://mcp.test/sse" });
            await expect(mcp.checkHandshake(ioOf())).rejects.toThrow("The MCP session ended during the handshake");
            expect(priv(mcp).serverInfo).toBeNull();
            expect(priv(mcp).sseEndpoint).toBeNull();
            expect(priv(mcp).legacy).toBeNull();
            expect(priv(mcp).pending.size).toBe(0);
            // The next call starts over: a new GET, a new initialize, and the session is used.
            remote.after = null;
            expect(await mcp.callTool("legacy_tool", {}, ioOf())).toEqual([{ type: "text", text: "legacy" }]);
            expect(server.calls.filter((call) => call.method === "GET")).toHaveLength(2);
            expect(remote.posts.filter((rpc) => rpc.method === "initialize")).toHaveLength(2);
            expect(priv(mcp).serverInfo).toMatchObject({ serverInfo: { name: "mock" } });
            mcp.destroy();
        }
    });
});

describe("McpClient OAuth", () => {
    const discoveryUrl = "http://mcp.test/.well-known/oauth-authorization-server";
    const helperUrl = "https://account.sionyw.com/oauthhelper/api";
    const endpoints = {
        authorization_endpoint: "http://mcp.test/authorize",
        token_endpoint: "http://mcp.test/token",
        registration_endpoint: "http://mcp.test/register",
    };

    type OAuthOptions = {
        /** What the refresh grant answers. */
        refresh?: "ok" | "empty" | "html" | "denied" | "network";
        /** The authorization-code exchange answer. */
        exchange?: Record<string, unknown>;
        /** The server keeps answering 401 after the login. */
        stillUnauthorized?: boolean;
        /** Discovery answers these endpoints (404 when `discovery` is false). */
        endpoints?: Record<string, unknown>;
        discovery?: boolean;
    };
    function oauthServer(options: OAuthOptions = {}) {
        const refreshes: Record<string, string>[] = [];
        const exchanges: Record<string, string>[] = [];
        const registrations: unknown[] = [];
        const helper: unknown[] = [];
        const serve = streamable();
        const handler: Handler = (call, index) => {
            if (call.url === "http://mcp.test/token") {
                const form = Object.fromEntries(new URLSearchParams(call.raw));
                if (form.grant_type === "refresh_token") {
                    refreshes.push(form);
                    switch (options.refresh) {
                        case "ok":
                            return json({ access_token: "refreshed" });
                        case "empty":
                            return json({ token_type: "bearer" });
                        case "html":
                            return new Response("<html>", { status: 200 });
                        case "network":
                            throw new TypeError("fetch failed");
                        default:
                            return json({ error: "invalid_grant" }, 400);
                    }
                }
                exchanges.push(form);
                return json(options.exchange ?? { access_token: "logged-in", refresh_token: "rt-new" });
            }
            if (call.url === discoveryUrl) {
                return options.discovery === false
                    ? json({ error: "not found" }, 404)
                    : json({ ...endpoints, ...options.endpoints });
            }
            if (call.url === "http://mcp.test/register") {
                registrations.push(call.rpc);
                return json({ client_id: "cid", client_secret: "csec" }, 201);
            }
            if (call.url === helperUrl) {
                helper.push(call.rpc);
                return json({ success: true, payload: { code: "server-code", state: lastOAuthState } });
            }
            const token = call.headers.authorization;
            const authorized =
                token === "Bearer refreshed" || (token === "Bearer logged-in" && !options.stillUnauthorized);
            return authorized ? serve(call, index) : json({ error: "unauthorized" }, 401);
        };
        return { handler, refreshes, exchanges, registrations, helper };
    }
    const stored = { clientId: "c", clientSecret: "s", refreshToken: "rt", tokenUrl: "http://mcp.test/token" };
    const askCode = async () => "user-code";

    it("starts discovery without posting a stored refresh grant to an FTP URL", async () => {
        const { handler } = oauthServer();
        const server = recorder(handler);
        const refresh = { ...stored, tokenUrl: "ftp://mcp.test/token" };
        const mcp = client(server.fetchImpl, { refresh });
        try {
            await mcp.checkHandshake(ioOf({ askCode }));
            expect(server.calls).toContainEqual(expect.objectContaining({ url: discoveryUrl, method: "GET" }));
            expect(
                server.calls.filter((call) => new URLSearchParams(call.raw).get("grant_type") === "refresh_token"),
            ).toEqual([]);
        } finally {
            mcp.destroy();
        }
    });

    it("rejects OAuth discovery one byte over the response budget before registration", async () => {
        const { handler, registrations } = oauthServer();
        const body = JSON.stringify(endpoints).padEnd(MAX_OAUTH_BODY_BYTES + 1);
        const server = recorder((call, index) =>
            call.url === discoveryUrl
                ? new Response(body, { headers: { "content-type": "application/json" } })
                : handler(call, index),
        );
        const mcp = client(server.fetchImpl);
        try {
            await expect(mcp.checkHandshake(ioOf({ askCode }))).rejects.toThrow("server's answer is too large");
            expect(registrations).toEqual([]);
        } finally {
            mcp.destroy();
        }
    });

    it("opens authorization URLs with distinct state values on consecutive full logins", async () => {
        const { handler, exchanges } = oauthServer();
        const server = recorder(handler);
        const states: (string | null)[] = [];
        const io = ioOf({ askCode, openUrl: (url) => states.push(new URL(url).searchParams.get("state")) });
        for (let login = 0; login < 2; login++) {
            const mcp = client(server.fetchImpl);
            try {
                await mcp.checkHandshake(io);
            } finally {
                mcp.destroy();
            }
        }
        expect(exchanges).toHaveLength(2);
        expect(states).toEqual([expect.stringMatching(/.+/), expect.stringMatching(/.+/)]);
        expect(states[0]).not.toBe(states[1]);
    });

    it.each([
        ["a different state", { success: true, payload: { code: "server-code", state: "other-state" } }],
        ["no state", { success: true, payload: { code: "server-code" } }],
        ["no payload", { success: true }],
    ])("rejects an OAuth helper answer with %s before posting the code to the token endpoint", async (_label, body) => {
        const { handler, exchanges } = oauthServer();
        const server = recorder((call, index) => (call.url === helperUrl ? json(body) : handler(call, index)));
        const mcp = client(server.fetchImpl);
        try {
            await expect(mcp.checkHandshake(ioOf({ askCode }))).rejects.toThrow(/state/i);
            expect(exchanges).toEqual([]);
            expect(priv(mcp).accessToken).toBeNull();
        } finally {
            mcp.destroy();
        }
    });

    it("requires boolean success from the OAuth helper before posting the code to the token endpoint", async () => {
        const { handler, exchanges } = oauthServer();
        const server = recorder((call, index) =>
            call.url === helperUrl
                ? json({ success: "false", payload: { code: "server-code" } })
                : handler(call, index),
        );
        const mcp = client(server.fetchImpl);
        try {
            await expect(mcp.checkHandshake(ioOf({ askCode }))).rejects.toThrow(
                "Failed to get authorization code from helper",
            );
            expect(exchanges).toEqual([]);
        } finally {
            mcp.destroy();
        }
    });

    it("rejects an empty access token without persisting the refresh token", async () => {
        const { handler } = oauthServer({ exchange: { access_token: "", refresh_token: "rt-new" } });
        const mcp = client(recorder(handler).fetchImpl);
        const writeRefresh = vi.fn();
        try {
            await expect(mcp.checkHandshake(ioOf({ askCode, writeRefresh }))).rejects.toThrow(
                "Failed to exchange authorization code for access token",
            );
            expect(writeRefresh).not.toHaveBeenCalled();
        } finally {
            mcp.destroy();
        }
    });

    it("does not persist credentials when a code exchange answers after the client closes", async () => {
        vi.useFakeTimers();
        const { handler } = oauthServer();
        const exchanging = deferred<AbortSignal>();
        const answer = deferred<Response>();
        const server = recorder((call, index) => {
            if (call.url !== endpoints.token_endpoint) return handler(call, index);
            exchanging.resolve(call.signal);
            return answer.promise;
        });
        const mcp = client(server.fetchImpl);
        const writeRefresh = vi.fn();
        const pending = mcp.checkHandshake(ioOf({ askCode, writeRefresh })).catch((error: unknown) => error);
        const release = () => answer.resolve(json({ access_token: "late", refresh_token: "rt-new" }));
        try {
            const signal = await exchanging.promise;
            mcp.destroy();
            expect(await pending).toBeInstanceOf(McpClientClosedError);
            expect(signal.aborted).toBe(true);
            release();
            await vi.advanceTimersByTimeAsync(0);
            expect(writeRefresh).not.toHaveBeenCalled();
        } finally {
            mcp.destroy();
            release();
        }
    });

    it("uses a stored refresh token when the token endpoint answers 200 with a token, and asks the owner nothing", async () => {
        const oauth = oauthServer({ refresh: "ok" });
        const server = recorder(oauth.handler);
        const mcp = client(server.fetchImpl, { refresh: stored });
        const openUrl = vi.fn();
        const askCode = vi.fn(async () => "never");
        expect((await mcp.checkHandshake(ioOf({ openUrl, askCode }))).serverInfo.name).toBe("mock");
        expect(server.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
            "POST http://mcp.test/mcp",
            "POST http://mcp.test/token",
            "POST http://mcp.test/mcp",
            "POST http://mcp.test/mcp",
        ]);
        expect(oauth.refreshes).toEqual([
            { grant_type: "refresh_token", refresh_token: "rt", client_id: "c", client_secret: "s" },
        ]);
        expect(server.calls[1].headers["content-type"]).toBe("application/x-www-form-urlencoded");
        expect(server.calls[2].headers.authorization).toBe("Bearer refreshed");
        expect(openUrl).not.toHaveBeenCalled();
        expect(askCode).not.toHaveBeenCalled();
        expect(priv(mcp).accessToken).toBe("refreshed");
        mcp.destroy();
    });

    it("logs in fully without a refresh request when the stored refresh token is missing or empty", async () => {
        vi.useFakeTimers();
        for (const refresh of [
            { clientId: "c", clientSecret: "s", tokenUrl: stored.tokenUrl },
            { ...stored, refreshToken: "" },
        ]) {
            const oauth = oauthServer({ refresh: "ok" });
            const server = recorder(oauth.handler);
            const mcp = client(server.fetchImpl, { refresh });
            const askCode = vi.fn(async () => "user-code");
            try {
                expect((await mcp.checkHandshake(ioOf({ askCode }))).serverInfo.name).toBe("mock");
                expect(oauth.refreshes).toEqual([]);
                expect(server.calls[1]).toMatchObject({
                    url: "http://mcp.test/.well-known/oauth-authorization-server",
                    method: "GET",
                });
                expect(oauth.registrations).toHaveLength(1);
                expect(oauth.exchanges).toHaveLength(1);
                expect(askCode).toHaveBeenCalledTimes(1);
            } finally {
                mcp.destroy();
            }
        }
    });

    it("omits unusable refresh tokens from full-login records so a recreated client logs in fully again without refreshing", async () => {
        vi.useFakeTimers();
        for (const refreshToken of [undefined, "", 42, null]) {
            const oauth = oauthServer({
                refresh: "ok",
                exchange: {
                    access_token: "logged-in",
                    ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
                },
            });
            const server = recorder(oauth.handler);
            const written: unknown[] = [];
            const askCode = vi.fn(async () => "user-code");
            const io = ioOf({ askCode, writeRefresh: (entry) => written.push(entry) });
            for (let login = 0; login < 2; login++) {
                const mcp = client(server.fetchImpl, { refresh: written.at(-1) });
                try {
                    expect((await mcp.checkHandshake(io)).serverInfo.name).toBe("mock");
                } finally {
                    mcp.destroy();
                }
            }
            const expected = { clientId: "cid", clientSecret: "csec", tokenUrl: "http://mcp.test/token" };
            expect(written).toStrictEqual([expected, expected]);
            expect(oauth.refreshes).toEqual([]);
            expect(oauth.registrations).toHaveLength(2);
            expect(oauth.exchanges).toHaveLength(2);
            expect(askCode).toHaveBeenCalledTimes(2);
        }
    });

    it("logs in fully when the refresh answers without a token, with no JSON, or with an error, and when nothing is stored: discovery, registration, PKCE, the owner's code through the helper, the refresh record written", async () => {
        for (const refresh of ["empty", "html", "denied", undefined] as const) {
            const oauth = oauthServer(refresh ? { refresh } : {});
            const server = recorder(oauth.handler);
            const mcp = client(server.fetchImpl, { refresh: refresh ? stored : undefined });
            const opened: string[] = [];
            const written: unknown[] = [];
            const io = ioOf({
                openUrl: (url) => opened.push(url),
                askCode: async () => "user-code",
                writeRefresh: (entry) => written.push(entry),
            });
            expect((await mcp.checkHandshake(io)).serverInfo.name).toBe("mock");
            expect(oauth.refreshes).toHaveLength(refresh ? 1 : 0);
            expect(oauth.registrations).toEqual([
                {
                    client_name: "RS-MCP-CLIENT",
                    redirect_uris: ["https://account.sionyw.com/oauthhelper"],
                    response_types: ["code"],
                    grant_types: ["authorization_code"],
                    token_endpoint_auth_method: "client_secret_basic",
                },
            ]);
            expect(opened).toHaveLength(1);
            const url = new URL(opened[0]);
            expect(`${url.origin}${url.pathname}`).toBe("http://mcp.test/authorize");
            expect(Object.fromEntries(url.searchParams)).toMatchObject({
                client_id: "cid",
                response_type: "code",
                redirect_uri: "https://account.sionyw.com/oauthhelper",
                scope: "",
                code_challenge_method: "S256",
            });
            expect(url.searchParams.get("state")).toMatch(/^[0-9a-f-]{36}$/);
            expect(oauth.helper).toEqual([{ code: "user-code" }]);
            expect(oauth.exchanges).toHaveLength(1);
            expect(oauth.exchanges[0]).toMatchObject({
                grant_type: "authorization_code",
                code: "server-code",
                redirect_uri: "https://account.sionyw.com/oauthhelper",
                client_id: "cid",
                client_secret: "csec",
            });
            // PKCE: the challenge opened is the hash of the verifier exchanged.
            const verifier = oauth.exchanges[0].code_verifier;
            expect(verifier).toMatch(/^[0-9a-f]{64}$/);
            expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
                url.searchParams.get("code_challenge"),
            );
            expect(written).toEqual([
                { clientId: "cid", clientSecret: "csec", refreshToken: "rt-new", tokenUrl: "http://mcp.test/token" },
            ]);
            expect(server.calls.at(-2)!.headers.authorization).toBe("Bearer logged-in");
            expect(priv(mcp).accessToken).toBe("logged-in");
            mcp.destroy();
        }
    });

    it("falls back to the origin's endpoints when discovery fails, refuses endpoints that are not web addresses before opening anything, and fails the handshake when the refresh exchange fails on the network", async () => {
        const fallback = oauthServer({ discovery: false });
        let server = recorder(fallback.handler);
        let mcp = client(server.fetchImpl);
        const opened: string[] = [];
        await mcp.checkHandshake(ioOf({ openUrl: (url) => opened.push(url), askCode: async () => "code" }));
        expect(opened[0]).toMatch(/^http:\/\/mcp\.test\/authorize\?/);
        expect(fallback.registrations).toHaveLength(1);
        mcp.destroy();

        for (const endpoints of [
            { authorization_endpoint: "javascript:alert(1)" },
            { token_endpoint: "ftp://mcp.test/token" },
            { registration_endpoint: 7 },
        ]) {
            const hostile = oauthServer({ endpoints });
            server = recorder(hostile.handler);
            mcp = client(server.fetchImpl);
            const openUrl = vi.fn();
            await expect(mcp.checkHandshake(ioOf({ openUrl }))).rejects.toThrow("not web addresses");
            expect(openUrl).not.toHaveBeenCalled();
            expect(hostile.registrations).toEqual([]);
            expect(priv(mcp).accessToken).toBeNull();
            mcp.destroy();
        }

        const offline = oauthServer({ refresh: "network" });
        server = recorder(offline.handler);
        mcp = client(server.fetchImpl, { refresh: stored });
        await expect(mcp.checkHandshake(ioOf())).rejects.toThrow("fetch failed");
        expect(server.calls.map((call) => call.url)).toEqual(["http://mcp.test/mcp", "http://mcp.test/token"]);
        mcp.destroy();
    });

    it("logs in at most once per handshake: a server that still refuses the token fails the handshake", async () => {
        const oauth = oauthServer({ stillUnauthorized: true });
        const server = recorder(oauth.handler);
        const mcp = client(server.fetchImpl);
        const askCode = vi.fn(async () => "code");
        await expect(mcp.checkHandshake(ioOf({ askCode }))).rejects.toThrow("refused the authorization");
        expect(askCode).toHaveBeenCalledTimes(1);
        expect(oauth.registrations).toHaveLength(1);
        expect(oauth.exchanges).toHaveLength(1);
        // initialize (401), discovery, register, helper, token, initialize with the token (401), reset, retry without (401).
        expect(server.calls.filter((call) => call.url === "http://mcp.test/mcp")).toHaveLength(3);
        expect(priv(mcp).accessToken).toBeNull();
        mcp.destroy();
    });

    it("withdraws the owner's question and settles its callers when the client is closed during the login; a late answer publishes nothing", async () => {
        const oauth = oauthServer();
        const server = recorder(oauth.handler);
        const mcp = client(server.fetchImpl);
        let cancel: AbortSignal | null = null;
        let answer!: (code: string) => void;
        const io = ioOf({
            askCode: (signal) =>
                new Promise<string>((resolve) => {
                    cancel = signal;
                    answer = resolve;
                }),
        });
        const waiting = mcp.checkHandshake(io);
        const other = mcp.checkHandshake(ioOf());
        await waitFor(() => cancel !== null);
        expect(cancel!.aborted).toBe(false);
        mcp.destroy();
        await expect(waiting).rejects.toBeInstanceOf(McpClientClosedError);
        await expect(other).rejects.toBeInstanceOf(McpClientClosedError);
        expect(cancel!.aborted).toBe(true);
        answer("late");
        await sleep(20);
        expect(oauth.helper).toEqual([]);
        expect(oauth.exchanges).toEqual([]);
        expect(priv(mcp).accessToken).toBeNull();

        // The caller's own abort during the question rejects with its reason.
        const second = client(recorder(oauthServer().handler).fetchImpl);
        const controller = new AbortController();
        let asked = false;
        const aborted = second.checkHandshake(
            ioOf(
                {
                    askCode: () =>
                        new Promise<string>(() => {
                            asked = true;
                        }),
                },
                controller.signal,
            ),
        );
        await waitFor(() => asked);
        controller.abort(new Error("owner left"));
        await expect(aborted).rejects.toThrow("owner left");
        second.destroy();
    });

    it("shares one handshake between concurrent callers; when the caller that started it is aborted the next one starts its own, and another failure fails every waiter", async () => {
        let hold: (() => void) | null = null;
        let initializes = 0;
        let failAll = false;
        const server = recorder((call) => {
            if (call.rpc?.id === undefined) {
                return accepted();
            }
            if (call.rpc.method !== "initialize") {
                return rpcAnswer(call, { result: {} });
            }
            initializes++;
            if (failAll) {
                return rpcAnswer(call, { error: { code: -32000, message: "nope" } });
            }
            if (initializes === 1) {
                return new Promise<Response>((resolve, reject) => {
                    hold = () => resolve(rpcAnswer(call, { result: INFO }));
                    call.signal.addEventListener("abort", () => reject(call.signal.reason), { once: true });
                });
            }
            return rpcAnswer(call, { result: INFO });
        });
        const mcp = client(server.fetchImpl);
        const leader = new AbortController();
        const first = mcp.checkHandshake(ioOf({}, leader.signal));
        const second = mcp.checkHandshake(ioOf());
        await waitFor(() => hold !== null);
        leader.abort(new Error("leader left"));
        await expect(first).rejects.toThrow("leader left");
        expect((await second).serverInfo.name).toBe("mock");
        expect(initializes).toBe(2);
        mcp.destroy();

        initializes = 0;
        hold = null;
        const shared = client(server.fetchImpl);
        const a = shared.checkHandshake(ioOf());
        const b = shared.checkHandshake(ioOf());
        await waitFor(() => hold !== null);
        hold!();
        expect((await a).serverInfo.name).toBe("mock");
        expect((await b).serverInfo.name).toBe("mock");
        expect(initializes).toBe(1);
        shared.destroy();

        initializes = 0;
        failAll = true;
        const failing = client(server.fetchImpl);
        const results = await Promise.allSettled([failing.checkHandshake(ioOf()), failing.checkHandshake(ioOf())]);
        expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
        expect((results[1] as PromiseRejectedResult).reason.message).toBe("MCP Handshake Failed");
        expect(initializes).toBe(1);
        failing.destroy();
    });

    it("untilOver leaves no listener behind after the promise settles or the client closes", async () => {
        const mcp = client(recorder(() => accepted()).fetchImpl);
        const controller = new AbortController();
        expect(await priv(mcp).untilOver(Promise.resolve(1), ioOf({}, controller.signal))).toBe(1);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
        expect(getEventListeners(priv(mcp).closing.signal, "abort")).toHaveLength(0);
        let finish!: (value: number) => void;
        const held = priv(mcp).untilOver(
            new Promise<number>((resolve) => {
                finish = resolve;
            }),
            ioOf({}, controller.signal),
        );
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);
        mcp.destroy();
        await expect(held).rejects.toBeInstanceOf(McpClientClosedError);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
        finish(2);
    });
});

describe("the SSE reader (readSse)", () => {
    /** Reads `chunks` with a recording event handler; `events` are the finished events' text. */
    function reading(chunks: Uint8Array[]) {
        const mcp = client(recorder(() => accepted()).fetchImpl);
        const events: string[] = [];
        priv(mcp).handleEvent = (part) => {
            // The real handler drops an event without data (two blank lines in a row).
            if (part !== "") {
                events.push(part);
            }
        };
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                for (const chunk of chunks) {
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });
        return { run: priv(mcp).readSse(stream), events, stream, mcp };
    }
    const bytes = (text: string) => enc.encode(text);

    it("measures an event in bytes at the limit, with a four-byte character split after a previous delimiter", async () => {
        for (const size of [MAX_MCP_MESSAGE_BYTES - 1, MAX_MCP_MESSAGE_BYTES, MAX_MCP_MESSAGE_BYTES + 1]) {
            // A blank line, then the first three bytes of U+1F600; the rest comes with the next chunk.
            const head = Uint8Array.from([10, 10, 0xf0, 0x9f, 0x98]);
            const tail = Buffer.concat([Buffer.from([0x80]), Buffer.alloc(size - 4, 0x78), Buffer.from("\n\n")]);
            const { run, events, stream, mcp } = reading([head, tail]);
            if (size > MAX_MCP_MESSAGE_BYTES) {
                await expect(run).rejects.toThrow("An MCP event is too large");
                expect(events).toEqual([]);
            } else {
                await run;
                expect(events).toHaveLength(1);
                expect(Buffer.byteLength(events[0])).toBe(size);
                expect(events[0].startsWith("\u{1F600}x")).toBe(true);
            }
            // The reader's lock is released whatever ended the read.
            expect(stream.locked).toBe(false);
            mcp.destroy();
        }
    });

    it("finds the blank line across chunks, several events in one chunk, and drops an unfinished tail at the end", async () => {
        const spanning = reading([bytes("data: a\n"), bytes("\ndata: b\n\n")]);
        await spanning.run;
        expect(spanning.events).toEqual(["data: a", "data: b"]);

        const several = reading([bytes("data: 1\n\nevent: message\ndata: 2\n\n\n"), bytes("data: unfinished")]);
        await several.run;
        expect(several.events).toEqual(["data: 1", "event: message\ndata: 2"]);

        // One byte over an event in a held tail is allowed: it may be the first half of the blank line.
        const slack = reading([Buffer.alloc(MAX_MCP_MESSAGE_BYTES, 0x78), bytes("\n"), bytes("\n")]);
        await slack.run;
        expect(slack.events.map((event) => Buffer.byteLength(event))).toEqual([MAX_MCP_MESSAGE_BYTES]);

        const tooLong = reading([Buffer.alloc(MAX_MCP_MESSAGE_BYTES + 1, 0x78), bytes("\n\n")]);
        await expect(tooLong.run).rejects.toThrow("too large");
        expect(tooLong.stream.locked).toBe(false);

        const unfinished = reading([Buffer.alloc(MAX_MCP_MESSAGE_BYTES + 2, 0x78)]);
        await expect(unfinished.run).rejects.toThrow("too large");
    });

    it("reads a limit-sized event delivered in small chunks without rescanning or recopying it", async () => {
        // Plain `Uint8Array` chunks, as a fetch body yields them (`countByteWork` sees their searches and copies).
        const chunk = 64 * 1024;
        const chunks: Uint8Array[] = [bytes("data: ")];
        const payload = new Uint8Array(MAX_MCP_MESSAGE_BYTES - 6).fill(0x78);
        for (let offset = 0; offset < payload.length; offset += chunk) {
            chunks.push(payload.subarray(offset, Math.min(offset + chunk, payload.length)));
        }
        chunks.push(bytes("\n\n"));
        const input = chunks.reduce((total, part) => total + part.length, 0);
        const {
            result: events,
            scanned,
            copied,
        } = await countByteWork(async () => {
            const read = reading(chunks);
            await read.run;
            return read.events;
        });
        expect(events).toHaveLength(1);
        expect(Buffer.byteLength(events[0])).toBe(MAX_MCP_MESSAGE_BYTES);
        // Linear: each chunk is searched for both line ends once, kept once, and joined once. Searching
        // or joining what the event already holds on every chunk is about 64 times the input here.
        // The lower bounds only prove the counters were active.
        expect(scanned).toBeGreaterThanOrEqual(input);
        expect(scanned).toBeLessThanOrEqual(2 * input + 64);
        expect(copied).toBeGreaterThan(0);
        expect(copied).toBeLessThanOrEqual(2 * input + 64);
    });

    it("dispatches an endpoint event, a ping, and a message by id, and ignores events it cannot parse", async () => {
        const posts: Call[] = [];
        const mcp = client(
            recorder((call) => {
                posts.push(call);
                return accepted();
            }).fetchImpl,
        );
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes("event: endpoint\ndata: /post\n\n"));
                controller.enqueue(bytes("data: not json\n\n"));
                controller.enqueue(bytes("data: [1]\n\n"));
                controller.enqueue(bytes('data: {"jsonrpc":"2.0","id":"p","method":"ping"}\n\n'));
                controller.enqueue(bytes('data: {"jsonrpc":"2.0",\ndata: "id":"nobody","result":1}\n\n'));
                controller.close();
            },
        });
        const connected: unknown[] = [];
        priv(mcp).pending.set("connected", (rpc: unknown) => connected.push(rpc));
        await priv(mcp).readSse(stream);
        expect(connected).toEqual([{ jsonrpc: "2.0", id: "connected", result: { endpoint: "/post" } }]);
        await waitFor(() => posts.length === 1);
        expect(posts[0].rpc).toEqual({ jsonrpc: "2.0", id: "p", result: {} });
        mcp.destroy();
    });
});

describe("McpClient: event framing, the session id, and refresh token rotation", () => {
    /** An event-stream response whose body is `chunks`, as given. */
    const eventStream = (chunks: string[], headers: Record<string, string> = {}) =>
        new Response(
            new ReadableStream<Uint8Array>({
                start(controller) {
                    for (const chunk of chunks) {
                        controller.enqueue(enc.encode(chunk));
                    }
                    controller.close();
                },
            }),
            { status: 200, headers: { "content-type": "text/event-stream", ...headers } },
        );

    it("reads CRLF, CR, and space-less events, takes the session id of an event-stream initialize answer, and sends it on every later request; a later answer's id does not replace it", async () => {
        const server = recorder((call) => {
            const rpc = call.rpc;
            if (rpc?.id === undefined) {
                return accepted();
            }
            const message = (result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result });
            switch (rpc.method) {
                case "initialize": {
                    // CRLF line ends, `data:` without the space, the answer split inside a CRLF.
                    const text = `: hello\r\nevent:message\r\ndata:${message(INFO)}\r\n\r\n`;
                    const cut = text.lastIndexOf("\r\n\r\n") + 1;
                    return eventStream([text.slice(0, cut), text.slice(cut)], { "Mcp-Session-Id": "s-1" });
                }
                case "tools/list": {
                    // The JSON split over two data lines, CRLF line ends; another session id on the answer.
                    const body = message({ tools: [tool("echo")] });
                    const half = body.indexOf(',"result"');
                    return eventStream([`data:${body.slice(0, half)}\r\ndata:${body.slice(half)}\r\n\r\n`], {
                        "Mcp-Session-Id": "other",
                    });
                }
                case "tools/call":
                    // CR line ends only.
                    return eventStream([
                        `event: message\rdata: ${message({ content: [{ type: "text", text: "cr" }] })}\r\r`,
                    ]);
                default:
                    return eventStream([`data:${message({})}\n\n`]);
            }
        });
        const mcp = client(server.fetchImpl);
        expect((await mcp.checkHandshake(ioOf())).serverInfo.name).toBe("mock");
        expect(priv(mcp).sessionId).toBe("s-1");
        expect((await mcp.getToolList(ioOf())).map((d) => d.name)).toEqual(["echo"]);
        expect(await mcp.callTool("echo", {}, ioOf())).toEqual([{ type: "text", text: "cr" }]);
        expect(methods(server.calls)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
        expect(server.calls[0].headers["mcp-session-id"]).toBeUndefined();
        expect(server.calls.slice(1).map((call) => call.headers["mcp-session-id"])).toEqual(["s-1", "s-1", "s-1"]);
        expect(priv(mcp).sessionId).toBe("s-1");
        mcp.destroy();
    });

    /** A server that answers 401 until the refresh grant `answer` gives a token, then serves. */
    function refreshServer(answer: () => Response | Promise<Response>) {
        const refreshes: Record<string, string>[] = [];
        let token: string | null = null;
        const server = recorder(async (call, index) => {
            if (call.url === "http://mcp.test/token") {
                const form = Object.fromEntries(new URLSearchParams(call.raw));
                if (form.grant_type === "refresh_token") {
                    refreshes.push(form);
                    const response = await answer();
                    const body = (await response
                        .clone()
                        .json()
                        .catch(() => null)) as { access_token?: unknown } | null;
                    if (response.status === 200 && typeof body?.access_token === "string") {
                        token = body.access_token;
                    }
                    return response;
                }
                token = "logged-in";
                return json({ access_token: "logged-in", refresh_token: "from-login" });
            }
            if (call.url === "http://mcp.test/.well-known/oauth-authorization-server") {
                return json({ error: "not found" }, 404);
            }
            if (call.url === "http://mcp.test/register") {
                return json({ client_id: "cid", client_secret: "csec" }, 201);
            }
            if (call.url === "https://account.sionyw.com/oauthhelper/api") {
                return json({ success: true, payload: { code: "code", state: lastOAuthState } });
            }
            return token && call.headers.authorization === `Bearer ${token}`
                ? streamable()(call, index)
                : json({ error: "unauthorized" }, 401);
        });
        return { ...server, refreshes };
    }
    const stored = { clientId: "c", clientSecret: "s", refreshToken: "r1", tokenUrl: "http://mcp.test/token" };

    it("writes nothing for a refresh answer whose new refresh token is missing, empty, or not a string (the stored one stays)", async () => {
        for (const rotated of [undefined, "", 42, null, { token: "x" }]) {
            const server = refreshServer(() => json({ access_token: "a1", refresh_token: rotated }));
            const mcp = client(server.fetchImpl, { refresh: stored });
            const writeRefresh = vi.fn();
            await mcp.checkHandshake(ioOf({ writeRefresh }));
            expect(server.refreshes.map((form) => form.refresh_token)).toEqual(["r1"]);
            expect(priv(mcp).accessToken).toBe("a1");
            expect(writeRefresh).not.toHaveBeenCalled();
            mcp.destroy();
        }
    });

    it("never stores the refresh token of an answer that gives no usable access token or fails: the full login writes its own record", async () => {
        const answers = [
            () => json({ refresh_token: "r2" }),
            () => json({ access_token: "", refresh_token: "r2" }),
            () => json({ access_token: 7, refresh_token: "r2" }),
            () => json({ access_token: "a1", refresh_token: "r2" }, 400),
        ];
        for (const answer of answers) {
            const server = refreshServer(answer);
            const mcp = client(server.fetchImpl, { refresh: stored });
            const written: unknown[] = [];
            await mcp.checkHandshake(ioOf({ writeRefresh: (entry) => written.push(entry) }));
            expect(written).toEqual([
                {
                    clientId: "cid",
                    clientSecret: "csec",
                    refreshToken: "from-login",
                    tokenUrl: "http://mcp.test/token",
                },
            ]);
            expect(priv(mcp).accessToken).toBe("logged-in");
            mcp.destroy();
        }
    });

    it("keeps a dispatched refresh alive after caller abort but aborts it at the OAuth deadline", async () => {
        vi.useFakeTimers();
        vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(new DOMException("OAuth deadline", "TimeoutError")), ms);
            return controller.signal;
        });
        const server = recorder((call) => (call.url === stored.tokenUrl ? withheld(call) : json({}, 401)));
        const mcp = client(server.fetchImpl, { refresh: stored });
        const controller = new AbortController();
        const writeRefresh = vi.fn<McpIo["writeRefresh"]>();
        const handshake = mcp.checkHandshake(ioOf({ writeRefresh }, controller.signal));
        const rejected = expect(handshake).rejects.toThrow("caller ended");
        try {
            for (let i = 0; i < 1000 && !server.calls.some((call) => call.url === stored.tokenUrl); i++)
                await Promise.resolve();
            const grant = server.calls.find((call) => call.url === stored.tokenUrl)!;
            expect(grant).toBeDefined();
            controller.abort(new Error("caller ended"));
            await rejected;
            expect(grant.signal.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(MCP_OAUTH_TIMEOUT_MS - 1);
            expect(grant.signal.aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(grant.signal.aborted).toBe(true);
            expect(writeRefresh).not.toHaveBeenCalled();
            expect(priv(mcp).accessToken).toBeNull();
        } finally {
            mcp.destroy();
        }
    });

    it("does not persist missing or invalid rotations from a refresh completed after client close", async () => {
        for (const rotation of [undefined, "", 4]) {
            let release!: () => void;
            const server = refreshServer(
                () =>
                    new Promise<Response>((resolve) => {
                        release = () => resolve(json({ access_token: "late", refresh_token: rotation }));
                    }),
            );
            const mcp = client(server.fetchImpl, { refresh: stored });
            const writeRefresh = vi.fn<McpIo["writeRefresh"]>();
            const handshake = mcp.checkHandshake(ioOf({ writeRefresh }));
            const rejected = expect(handshake).rejects.toBeInstanceOf(McpClientClosedError);
            try {
                for (let i = 0; i < 1000 && server.refreshes.length === 0; i++) await Promise.resolve();
                expect(server.refreshes).toHaveLength(1);
                mcp.destroy();
                await rejected;
                expect(server.calls.find((call) => call.url === stored.tokenUrl)!.signal.aborted).toBe(false);
                release();
                for (let i = 0; i < 1000; i++) await Promise.resolve();
                expect(writeRefresh).not.toHaveBeenCalled();
                expect(priv(mcp).accessToken).toBeNull();
            } finally {
                release?.();
                mcp.destroy();
            }
        }
    });

    it("stores a rotated token and publishes no access token when the job ends or the client closes while the refresh answer is out", async () => {
        for (const end of ["abort", "close"] as const) {
            let release!: () => void;
            const server = refreshServer(
                () =>
                    new Promise<Response>((resolve) => {
                        release = () => resolve(json({ access_token: "late", refresh_token: "r2" }));
                    }),
            );
            const mcp = client(server.fetchImpl, { refresh: stored });
            const controller = new AbortController();
            const writeRefresh = vi.fn();
            const handshake = mcp.checkHandshake(ioOf({ writeRefresh }, controller.signal));
            await waitFor(() => server.refreshes.length === 1);
            if (end === "abort") {
                controller.abort(new Error("job ended"));
            } else {
                mcp.destroy();
            }
            release();
            if (end === "abort") {
                await expect(handshake).rejects.toThrow("job ended");
            } else {
                await expect(handshake).rejects.toBeInstanceOf(McpClientClosedError);
            }
            await sleep(20);
            expect(writeRefresh).toHaveBeenCalledExactlyOnceWith({ ...stored, refreshToken: "r2" });
            expect(priv(mcp).accessToken).toBeNull();
            mcp.destroy();
        }
    });
});
