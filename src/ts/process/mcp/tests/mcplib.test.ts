import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNative, openURL } from "src/ts/globalApi.svelte";
import { ensureAuth } from "src/ts/storage/serverAuth";
import type { MCPTool } from "../mcplib";
import { type Call, type Reply, deferred, enc, INFO, reply, rpcJson, streamOf, TOOLS, until } from "./mcpTransport";

// The tab's remote MCP client (`src/ts/process/mcp/mcplib.ts` `MCPClient`) over a fake
// `fetchNative` (no network). Its event stream framed by `shared/mcp/sse.ts` (CRLF, CR, and
// space-less events, an endpoint, a ping answered, several answers in one chunk, an answer split
// inside its CRLF and inside a UTF-8 character, comments and an unfinished tail ignored); the
// session id of an `initialize` answer sent as an event stream or as JSON, carried by the later
// requests and not replaced by a later answer; refresh rotation (the new token registered with the
// stored client data, used by a recreated client that registers the next; nothing registered for a
// missing, empty, or non-string token, or for an answer without a usable access token); and
// retirement (`destroy()`: no request, refresh, discovery, or stream reader started afterwards,
// late answers refused, a cached list refused) against the session reset after a 401 that keeps the
// client usable. Not asserted here: a stream that ends without its answer (JSON-RPC error -32000,
// `mcp.md`; `mcplibStreams.test.ts` covers it). The framer alone: `server/src/tests/mcpSse.test.ts`.

const { calls, server, globalApi } = await vi.hoisted(async () =>
    (await import("./mcpTransport")).createMcpTransport(),
);
vi.mock("src/ts/globalApi.svelte", globalApi);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock(),
);
vi.mock("uuid", async (importOriginal) => {
    const actual = await importOriginal<typeof import("uuid")>();
    let id = 0;
    return { ...actual, v4: () => `00000000-0000-4000-8000-${(++id).toString(16).padStart(12, "0")}` };
});

const sseAnswer = (call: Call, result: unknown, headers: Record<string, string> = {}) =>
    reply({
        stream: streamOf([
            `event:message\r\ndata:${JSON.stringify({ jsonrpc: "2.0", id: call.body.id, result })}\r\n\r\n`,
        ]).stream,
        headers,
    });
const methodsOf = () => calls.map((call) => call.body?.method ?? `${call.method} ${call.url}`);

async function newClient() {
    const { MCPClient } = await import("../mcplib");
    return new MCPClient("http://mcp.test/mcp");
}
const reset = (client: object) => (client as { reset(): void }).reset();

beforeEach(() => {
    calls.length = 0;
    server.handle = null;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("MCPClient event streams", () => {
    it("frames CRLF, CR, and space-less events and dispatches them in order: an endpoint, a ping answered, two answers of one chunk, an answer split inside its CRLF and its UTF-8; comments and an unfinished tail are ignored", async () => {
        const client = await newClient();
        server.handle = () => reply({ status: 202 });
        const dispatched: unknown[] = [];
        const listener = (event: Event) => {
            const detail = (event as CustomEvent).detail;
            if (detail.mcpClientObjectId === client.mcpClientObjectId) {
                dispatched.push(detail.data);
            }
        };
        document.addEventListener("mcp-sse", listener);
        const split = enc.encode('data:{"jsonrpc":"2.0","id":3,"result":"\u{1F600}"}\r\n\r\n');
        const emoji = split.indexOf(0xf0);
        const crlf = split.indexOf(13);
        const { stream } = streamOf([
            ": comment\r\nevent:endpoint\r\ndata:/messages\r\n\r\n",
            'data:{"jsonrpc":"2.0","id":"p1","method":"ping"}\r\r',
            'data: {"jsonrpc":"2.0","id":1,"result":"a"}\n\ndata:{"jsonrpc":"2.0",\r\ndata:"id":2,"result":"b"}\r\n\r\n',
            split.subarray(0, emoji + 2),
            split.subarray(emoji + 2, crlf + 1),
            new Uint8Array(0),
            split.subarray(crlf + 1),
            'data:{"jsonrpc":"2.0","id":"tail"}',
        ]);
        await client.connectSSE(stream);
        document.removeEventListener("mcp-sse", listener);
        expect(dispatched).toEqual([
            { jsonrpc: "2.0", id: "connected", result: { endpoint: "/messages" } },
            { jsonrpc: "2.0", id: 1, result: "a" },
            { jsonrpc: "2.0", id: 2, result: "b" },
            { jsonrpc: "2.0", id: 3, result: "\u{1F600}" },
        ]);
        // The ping was answered, before the answers after it were dispatched.
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
            url: "http://mcp.test/mcp",
            method: "POST",
            body: { jsonrpc: "2.0", id: "p1", result: {} },
        });
    });

    it("takes the session id of an initialize answer sent as an event stream and sends it on every later request; a later answer's id does not replace it", async () => {
        const client = await newClient();
        server.handle = (call) => {
            switch (call.body?.method) {
                case "initialize":
                    return sseAnswer(call, INFO, { "Mcp-Session-Id": "s-1" });
                case "tools/list":
                    return sseAnswer(call, TOOLS, { "Mcp-Session-Id": "other" });
                case "tools/call":
                    return rpcJson(call, { content: [{ type: "text", text: "ok" }] }, { "Mcp-Session-Id": "other2" });
                default:
                    return reply({ status: 202 });
            }
        };
        expect((await client.checkHandshake()).serverInfo.name).toBe("mock");
        expect(client.sessionId).toBe("s-1");
        expect((await client.getToolList()).map((tool) => tool.name)).toEqual(["echo"]);
        expect(await client.callTool("echo", {})).toEqual([{ type: "text", text: "ok" }]);
        expect(methodsOf()).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
        expect(calls[0].headers["Mcp-Session-Id"]).toBeUndefined();
        expect(calls.slice(1).map((call) => call.headers["Mcp-Session-Id"])).toEqual(["s-1", "s-1", "s-1"]);
        expect(client.sessionId).toBe("s-1");
    });

    it("takes the session id of a JSON initialize answer the same way", async () => {
        const client = await newClient();
        server.handle = (call) =>
            call.body?.method === "initialize"
                ? rpcJson(call, INFO, { "Mcp-Session-Id": "j-1" })
                : call.body?.id === undefined
                  ? reply({ status: 202 })
                  : rpcJson(call, TOOLS, { "Mcp-Session-Id": "other" });
        await client.checkHandshake();
        await client.getToolList();
        expect(calls.slice(1).map((call) => call.headers["Mcp-Session-Id"])).toEqual(["j-1", "j-1"]);
        expect(client.sessionId).toBe("j-1");
    });
});

it("cancels the body of an answer with an unexpected Content-Type", async () => {
    const client = await newClient();
    const { stream, state } = streamOf(["<!doctype html>"], { open: true });
    server.handle = () => reply({ stream, headers: { "Content-Type": "text/html" } });
    await expect(client.getToolList()).rejects.toThrow();
    expect(state.cancelled).toBe(1);
});

describe("MCPClient refresh rotation", () => {
    type Stored = { clientId: string; clientSecret: string; refreshToken: string; tokenUrl: string };
    const first: Stored = { clientId: "c1", clientSecret: "s1", refreshToken: "r1", tokenUrl: "http://mcp.test/token" };

    /** A server whose token endpoint rotates (each grant spends its token) and whose MCP needs the issued token. */
    function rotatingServer() {
        const auth = { current: "r1", issued: 0, valid: null as string | null, grants: [] as any[] };
        server.handle = (call) => {
            if (call.url === "http://mcp.test/token") {
                auth.grants.push(call.body);
                if (call.body.refresh_token !== auth.current) {
                    return reply({ status: 400, json: { error: "invalid_grant" } });
                }
                auth.issued++;
                auth.valid = `a${auth.issued}`;
                auth.current = `r${auth.issued + 1}`;
                return reply({ json: { access_token: auth.valid, refresh_token: auth.current } });
            }
            if (call.url.includes("/.well-known/")) {
                throw new Error("no full login here");
            }
            if (!auth.valid || call.headers.Authorization !== `Bearer ${auth.valid}`) {
                return reply({ status: 401 });
            }
            if (call.body?.id === undefined) {
                return reply({ status: 202 });
            }
            return rpcJson(call, call.body.method === "initialize" ? INFO : TOOLS);
        };
        return auth;
    }

    it("registers a rotated refresh token with the stored client data; a recreated client refreshes with it and registers the next", async () => {
        const auth = rotatingServer();
        const store = { record: { ...first } as Stored };
        const wire = async () => {
            const client = await newClient();
            client.getRefreshToken = async () => store.record;
            client.registerRefreshToken = (arg) => {
                store.record = { ...arg };
            };
            return client;
        };

        const one = await wire();
        await one.checkHandshake();
        expect(one.accessToken).toBe("a1");
        expect(store.record).toEqual({ ...first, refreshToken: "r2" });

        // A new client (a reload), no access token: the first 401 refreshes with the stored token.
        auth.valid = null;
        const two = await wire();
        expect((await two.getToolList()).map((tool) => tool.name)).toEqual(["echo"]);
        expect(two.accessToken).toBe("a2");
        expect(store.record).toEqual({ ...first, refreshToken: "r3" });
        expect(auth.grants).toEqual([
            { grant_type: "refresh_token", refresh_token: "r1", client_id: "c1", client_secret: "s1" },
            { grant_type: "refresh_token", refresh_token: "r2", client_id: "c1", client_secret: "s1" },
        ]);
    });

    it("stops after one refused refresh per handshake and lets the next discovery try again", async () => {
        const client = await newClient();
        const auth = rotatingServer();
        let stored = first;
        client.getRefreshToken = async () => stored;
        const register = vi.fn((next: Stored) => {
            stored = next;
        });
        client.registerRefreshToken = register;
        const accept = server.handle!;
        server.handle = (call) => {
            if (call.url === first.tokenUrl) return accept(call);
            // The second refresh would be a bug. Stop the fake there even if the guard regresses.
            return reply({ status: auth.issued > 1 ? 403 : 401 });
        };
        await expect(client.getToolList()).rejects.toThrow("refused the authorization");
        expect(register).toHaveBeenCalledTimes(1);
        expect(client.initialized).toBe(false);
        expect(client.accessToken).toBeNull();

        server.handle = accept;
        expect(await client.getToolList()).toEqual(TOOLS.tools);
        expect(register).toHaveBeenCalledTimes(2);
    });

    it("registers nothing for a missing, empty, or non-string rotated token (the stored one stays)", async () => {
        for (const rotated of [undefined, "", 42, null]) {
            const client = await newClient();
            client.getRefreshToken = async () => first;
            const register = vi.fn();
            client.registerRefreshToken = register;
            server.handle = () => reply({ json: { access_token: "a1", refresh_token: rotated } });
            vi.mocked(fetchNative).mockClear();
            await expect(client.oauthLogin()).resolves.toBeUndefined();
            expect(fetchNative).toHaveBeenCalledExactlyOnceWith(
                first.tokenUrl,
                expect.objectContaining({ method: "POST", body: expect.stringContaining("grant_type=refresh_token") }),
            );
            expect(client.accessToken).toBe("a1");
            expect(register).not.toHaveBeenCalled();
        }
    });

    it("registers a refresh token from a full login only when it is a non-empty string", async () => {
        for (const refreshToken of [undefined, "", 42, null, "from-login"]) {
            calls.length = 0;
            const client = await newClient();
            client.getRefreshToken = async () => undefined;
            const register = vi.fn();
            client.registerRefreshToken = register;
            server.handle = (call) => {
                switch (call.url) {
                    case "http://mcp.test/.well-known/oauth-authorization-server":
                        return reply({ status: 404 });
                    case "http://mcp.test/register":
                        return reply({ status: 201, json: { client_id: "c1", client_secret: "s1" } });
                    case "https://account.sionyw.com/oauthhelper/api": {
                        const opened = vi.mocked(openURL).mock.calls.at(-1)?.[0];
                        const state = opened ? new URL(opened).searchParams.get("state") : null;
                        return reply({ json: { success: true, payload: { code: "server-code", state } } });
                    }
                    case first.tokenUrl:
                        return reply({
                            json: {
                                access_token: "logged-in",
                                ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
                            },
                        });
                    default:
                        throw new Error(`unexpected fetchNative(${call.url})`);
                }
            };

            await client.oauthLogin();
            expect(client.accessToken).toBe("logged-in");
            expect(calls.at(-1)).toMatchObject({
                url: first.tokenUrl,
                method: "POST",
                body: { grant_type: "authorization_code" },
            });
            if (refreshToken === "from-login") {
                expect(register).toHaveBeenCalledExactlyOnceWith({ ...first, refreshToken: "from-login" });
            } else {
                expect(register).not.toHaveBeenCalled();
            }
        }
    });

    it("goes straight to discovery without refreshing when the stored refresh token is missing or empty", async () => {
        for (const record of [
            { clientId: "c1", clientSecret: "s1", tokenUrl: first.tokenUrl },
            { ...first, refreshToken: "" },
        ]) {
            calls.length = 0;
            const client = await newClient();
            client.getRefreshToken = async () => record;
            server.handle = (call) => {
                if (call.url === first.tokenUrl) {
                    return reply({ status: 400, json: { error: "invalid_grant" } });
                }
                throw new Error("discovery reached");
            };

            await expect(client.oauthLogin()).rejects.toThrow("discovery reached");
            expect(calls).toEqual([
                expect.objectContaining({
                    url: "http://mcp.test/.well-known/oauth-authorization-server",
                    method: "GET",
                }),
            ]);
        }
    });

    it("registers no rotated token from an answer without a usable access token or with a failed status: the login goes on to discovery", async () => {
        const answers = [
            () => reply({ json: { refresh_token: "r2" } }),
            () => reply({ json: { access_token: "", refresh_token: "r2" } }),
            () => reply({ json: { access_token: 7, refresh_token: "r2" } }),
            () => reply({ status: 400, json: { access_token: "a1", refresh_token: "r2" } }),
        ];
        for (const answer of answers) {
            calls.length = 0;
            const client = await newClient();
            client.getRefreshToken = async () => first;
            const register = vi.fn();
            client.registerRefreshToken = register;
            server.handle = (call) => {
                if (call.url === first.tokenUrl) {
                    return answer();
                }
                throw new Error("discovery reached");
            };
            await expect(client.oauthLogin()).rejects.toThrow("discovery reached");
            expect(register).not.toHaveBeenCalled();
            expect(client.accessToken).toBeNull();
            expect(calls.map((call) => call.url)).toEqual([
                first.tokenUrl,
                "http://mcp.test/.well-known/oauth-authorization-server",
            ]);
        }
    });
});

describe("MCPClient tool listing", () => {
    it.each(["reset", "notification"])("invalidates cached and pending tool lists on %s", async (change) => {
        const client = await newClient();
        const invalidate = async () => {
            if (change === "reset") return reset(client);
            const event = 'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';
            await client.connectSSE(streamOf([event]).stream);
        };
        const late = deferred<void>();
        let reads = 0;
        server.handle = async (call) => {
            if (call.body.id === undefined) return reply({ status: 202 });
            if (call.body.method === "initialize") return rpcJson(call, INFO);
            const name = "tool" + ++reads;
            if (reads === 2) await late.promise;
            return rpcJson(call, { tools: [{ name, inputSchema: {} }] });
        };
        try {
            expect((await client.getToolList())[0].name).toBe("tool1");
            await invalidate();
            const pending = client.getToolList();
            await until(() => reads === 2);
            await invalidate();
            expect((await client.getToolList())[0].name).toBe("tool3");
            late.resolve();
            expect((await pending)[0].name).toBe("tool2");
            expect((await client.getToolList())[0].name).toBe("tool3");
            expect(reads).toBe(3);
        } finally {
            late.resolve();
            client.destroy();
        }
    });

    it("rejects a failed later tool-list page and retries every page before caching a complete list", async () => {
        const failures: ((call: Call) => Reply)[] = [
            (call) =>
                reply({
                    json: { jsonrpc: "2.0", id: call.body.id, error: { code: -32603, message: "listing failed" } },
                }),
            (call) =>
                reply({
                    json: {
                        jsonrpc: "2.0",
                        id: call.body.id,
                        error: { code: -32603, message: "listing failed" },
                        result: { tools: [] },
                    },
                }),
            (call) => reply({ status: 503, json: { jsonrpc: "2.0", id: call.body.id, result: { tools: [] } } }),
            (call) => rpcJson(call, {}),
            (call) => rpcJson(call, { tools: {} }),
        ];
        const alpha = { name: "alpha", inputSchema: { type: "object" } };
        const beta = { name: "beta", inputSchema: { type: "object" } };
        for (const fail of failures) {
            const client = await newClient();
            let healthy = false;
            const pages: string[] = [];
            server.handle = (call) => {
                if (call.body.id === undefined) return reply({ status: 202 });
                if (call.body.method === "initialize") return rpcJson(call, INFO);
                const cursor = call.body.params?.cursor ?? "first";
                pages.push(cursor);
                if (cursor === "first") return rpcJson(call, { tools: [alpha], nextCursor: "second" });
                return healthy ? rpcJson(call, { tools: [beta] }) : fail(call);
            };
            try {
                await expect(client.getToolList()).rejects.toThrow("Failed to list MCP tools");
                expect(pages).toEqual(["first", "second"]);
                healthy = true;
                expect(await client.getToolList()).toEqual([alpha, beta]);
                expect(pages).toEqual(["first", "second", "first", "second"]);
                expect(await client.getToolList()).toEqual([alpha, beta]);
                expect(pages).toEqual(["first", "second", "first", "second"]);
            } finally {
                client.destroy();
            }
        }
        const client = await newClient();
        server.handle = (call) => {
            if (call.body.id === undefined) return reply({ status: 202 });
            return rpcJson(call, call.body.method === "initialize" ? INFO : { tools: [] });
        };
        try {
            const start = calls.length;
            expect(await client.getToolList()).toEqual([]);
            expect(await client.getToolList()).toEqual([]);
            expect(calls.slice(start).map((call) => call.body.method)).toEqual([
                "initialize",
                "notifications/initialized",
                "tools/list",
            ]);
        } finally {
            client.destroy();
        }
    });
});

describe("MCPClient tool pagination limits", () => {
    type Page = { entries: MCPTool[]; nextCursor?: string };
    const entry = { name: "entry", description: "", inputSchema: { type: "object" } };

    function servePages(pages: Page[]) {
        const cursors: (string | undefined)[] = [];
        server.handle = (call) => {
            if (call.body.id === undefined) return reply({ status: 202 });
            if (call.body.method === "initialize") return rpcJson(call, INFO);
            expect(call.body.method).toBe("tools/list");
            const page = pages[cursors.length];
            cursors.push(call.body.params?.cursor);
            if (!page) throw new Error("Unexpected extra listing page");
            return rpcJson(call, { tools: page.entries, nextCursor: page.nextCursor });
        };
        return cursors;
    }

    async function expectFailureThenRecovery(
        pages: Page[],
        error: string,
        expectedCursors: (string | undefined)[],
        recoveryPages: Page[],
    ) {
        const client = await newClient();
        try {
            const cursors = servePages(pages);
            await expect(client.getToolList()).rejects.toThrow(`The MCP server's tool list ${error}`);
            expect(cursors).toEqual(expectedCursors);

            const retryCursors = servePages(recoveryPages);
            const expectedRetry = [undefined, ...recoveryPages.slice(0, -1).map((page) => page.nextCursor)];
            const complete = recoveryPages.flatMap((page) => page.entries);
            expect(await client.getToolList()).toEqual(complete);
            expect(retryCursors).toEqual(expectedRetry);
            expect(await client.getToolList()).toEqual(complete);
            expect(retryCursors).toEqual(expectedRetry);
        } finally {
            client.destroy();
        }
    }

    it("rejects a repeated cursor and restarts discovery from the first page", async () => {
        const first = { entries: [entry], nextCursor: "second" };
        const second = { entries: [{ ...entry, name: "second-entry" }] };
        await expectFailureThenRecovery(
            [first, { ...second, nextCursor: "second" }, second],
            "repeats a cursor",
            [undefined, "second"],
            [first, second],
        );
    });

    it("accepts 32 pages and rejects a cursor for page 33", async () => {
        const firstPages = Array.from({ length: 31 }, (_, index) => ({
            entries: [{ ...entry, name: `entry-${index + 1}` }],
            nextCursor: `page-${index + 2}`,
        }));
        const last = { entries: [{ ...entry, name: "entry-32" }] };
        const extra = { entries: [{ ...entry, name: "entry-33" }] };
        await expectFailureThenRecovery(
            [...firstPages, { ...last, nextCursor: "page-33" }, extra],
            "has too many pages",
            [undefined, ...firstPages.map((page) => page.nextCursor)],
            [...firstPages, last],
        );
    });

    it("accepts 512 entries and rejects a 513th entry across pages", async () => {
        const entries = Array.from({ length: 512 }, (_, index) => ({ ...entry, name: `entry-${index}` }));
        const first = { entries: entries.slice(0, 256), nextCursor: "second" };
        const second = { entries: entries.slice(256) };
        await expectFailureThenRecovery(
            [first, { entries: [...second.entries, { ...entry, name: "extra" }] }],
            "is too large",
            [undefined, "second"],
            [first, second],
        );
    });

    it("accepts 1 MiB of UTF-8 entries and rejects one extra byte across pages", async () => {
        // Each entry is 8 KiB in UTF-8. The fake transport reuses the description across all entries.
        const asciiEntry = { ...entry, name: "entry-000" };
        const padding = 8 * 1024 - JSON.stringify(asciiEntry).length;
        const description = "한".repeat(Math.floor(padding / 3)) + "x".repeat(padding % 3);
        const entries = Array.from({ length: 128 }, (_, index) => ({
            ...entry,
            name: `entry-${String(index).padStart(3, "0")}`,
            description,
        }));
        const first = { entries: entries.slice(0, 64), nextCursor: "second" };
        const second = { entries: entries.slice(64) };
        const extraByte = { ...entries[127], description: description + "x" };
        await expectFailureThenRecovery(
            [first, { entries: [...second.entries.slice(0, -1), extraByte] }],
            "is too large",
            [undefined, "second"],
            [first, second],
        );
    });
});

describe("MCPClient retirement (destroy) against the session reset", () => {
    const stored = { clientId: "c1", clientSecret: "s1", refreshToken: "r1", tokenUrl: "http://mcp.test/token" };

    it("releases its own streamable session once, even when cleanup fails", async () => {
        for (const session of ["one", undefined]) {
            calls.length = 0;
            const client = await newClient();
            server.handle = (call) => {
                if (call.method === "DELETE") throw new Error("offline");
                return call.body?.method === "initialize"
                    ? rpcJson(call, INFO, session ? { "Mcp-Session-Id": session } : {})
                    : reply({ status: 202 });
            };
            await client.checkHandshake();
            client.destroy();
            client.destroy();
            const releases = calls.filter((call) => call.method === "DELETE");
            expect(releases).toHaveLength(session ? 1 : 0);
            if (session) {
                expect(releases[0]).toMatchObject({
                    url: client.url,
                    headers: { "Mcp-Session-Id": session },
                    body: null,
                });
                expect(releases[0].signal?.aborted).toBe(false);
            }
            expect(client.sessionId).toBeNull();
            expect(() => client.checkHandshake()).toThrow("The MCP client was closed");
        }
    });

    it("refuses a refresh answer that arrives after destroy(): nothing registered, no access token; across a session reset the same answer is taken", async () => {
        for (const end of ["destroy", "reset"] as const) {
            calls.length = 0;
            const client = await newClient();
            client.getRefreshToken = async () => stored;
            const register = vi.fn();
            client.registerRefreshToken = register;
            const answer = deferred<Reply>();
            server.handle = () => answer.promise;
            const login = client.oauthLogin();
            await until(() => calls.length === 1);
            if (end === "destroy") {
                client.destroy();
            } else {
                reset(client);
            }
            answer.resolve(reply({ json: { access_token: "late", refresh_token: "r2" } }));
            if (end === "destroy") {
                await expect(login).rejects.toThrow("The MCP client was closed");
                expect(register).not.toHaveBeenCalled();
                expect(client.accessToken).toBeNull();
            } else {
                await login;
                expect(register).toHaveBeenCalledWith({ ...stored, refreshToken: "r2" });
                expect(client.accessToken).toBe("late");
            }
        }
    });

    it("starts no refresh after destroy() while the stored token is read, and no discovery after destroy() while a failed refresh is out", async () => {
        const reading = await newClient();
        const record = deferred<typeof stored>();
        reading.getRefreshToken = () => record.promise;
        server.handle = () => reply({ json: { access_token: "a" } });
        const first = reading.oauthLogin();
        reading.destroy();
        record.resolve(stored);
        await expect(first).rejects.toThrow("The MCP client was closed");
        expect(calls).toEqual([]);

        const failing = await newClient();
        failing.getRefreshToken = async () => stored;
        const answer = deferred<Reply>();
        server.handle = () => answer.promise;
        const second = failing.oauthLogin();
        await until(() => calls.length === 1);
        failing.destroy();
        answer.resolve(reply({ status: 400, json: { error: "invalid_grant" } }));
        await expect(second).rejects.toThrow("The MCP client was closed");
        expect(calls.map((call) => call.url)).toEqual([stored.tokenUrl]);
    });

    it("refuses a late initialize answer: a 401 starts no refresh, and a successful one publishes no session or initialized state and sends no notification", async () => {
        for (const late of ["unauthorized", "ok"] as const) {
            calls.length = 0;
            const client = await newClient();
            client.getRefreshToken = async () => stored;
            const answer = deferred<Reply>();
            server.handle = () => answer.promise;
            const handshake = client.checkHandshake();
            await until(() => calls.length === 1);
            client.destroy();
            answer.resolve(
                late === "unauthorized"
                    ? reply({ status: 401 })
                    : reply({
                          json: { jsonrpc: "2.0", id: calls[0].body.id, result: INFO },
                          headers: { "Mcp-Session-Id": "late" },
                      }),
            );
            await expect(handshake).rejects.toThrow("The MCP client was closed");
            expect(methodsOf()).toEqual(["initialize"]);
            expect(client.initialized).toBe(false);
            expect(client.sessionId).toBeNull();
        }
    });

    it("cancels a legacy session stream that arrives after destroy() and reads nothing from it; connectSSE on a retired client cancels its stream", async () => {
        const client = await newClient();
        const connection = deferred<Reply>();
        server.handle = (call) => (call.method === "GET" ? connection.promise : reply({ status: 404 }));
        const handshake = client.checkHandshake();
        await until(() => calls.length === 2);
        expect(calls[1]).toMatchObject({ method: "GET", url: "http://mcp.test/mcp" });
        client.destroy();
        const session = streamOf(["event: endpoint\ndata: /messages\n\n"], { open: true });
        connection.resolve(reply({ stream: session.stream }));
        await expect(handshake).rejects.toThrow("The MCP client was closed");
        expect(session.state.cancelled).toBe(1);
        expect(session.stream.locked).toBe(false);
        expect(client.sses).toEqual([]);
        expect(client.sseEndpoint).toBeNull();

        const later = streamOf([], { open: true });
        await client.connectSSE(later.stream);
        expect(later.state.cancelled).toBe(1);
        expect(later.stream.locked).toBe(false);
        expect(client.sses).toEqual([]);
    });

    it("refuses a tool list whose body completes after destroy(), caching nothing; refuses a cached list after destroy(), while a live client answers it from the cache", async () => {
        const live = async () => {
            const client = await newClient();
            client.initialized = true;
            client.serverInfo = INFO;
            return client;
        };
        const late = await live();
        const body = deferred<unknown>();
        let reading = false;
        server.handle = () =>
            reply({
                json: () => {
                    reading = true;
                    return body.promise;
                },
            });
        const list = late.getToolList();
        await until(() => reading, "tool listing is waiting for the JSON body");
        late.destroy();
        body.resolve({ jsonrpc: "2.0", id: calls[0].body.id, result: TOOLS });
        await expect(list).rejects.toThrow("The MCP client was closed");
        expect(late.cached.tools).toEqual([]);

        calls.length = 0;
        const cached = await live();
        server.handle = (call) => rpcJson(call, TOOLS);
        expect((await cached.getToolList()).map((tool) => tool.name)).toEqual(["echo"]);
        expect((await cached.getToolList()).map((tool) => tool.name)).toEqual(["echo"]);
        expect(calls).toHaveLength(1);
        const afterRetire = cached.getToolList();
        cached.destroy();
        await expect(afterRetire).rejects.toThrow("The MCP client was closed");
        await expect(cached.getToolList()).rejects.toThrow("The MCP client was closed");
        await expect(cached.callTool("echo", {})).rejects.toThrow("The MCP client was closed");
        expect(calls).toHaveLength(1);
    });

    it("resets the session on a 401 with a token and repeats the request once without it; the client stays usable", async () => {
        const client = await newClient();
        client.accessToken = "old";
        client.sessionId = "s-old";
        server.handle = (call) =>
            call.headers.Authorization ? reply({ status: 401 }) : rpcJson(call, { ok: call.body.method });
        expect((await client.request("ping")).rpc.result).toEqual({ ok: "ping" });
        expect(
            calls.map((call) => [call.headers.Authorization ?? null, call.headers["Mcp-Session-Id"] ?? null]),
        ).toEqual([
            ["Bearer old", "s-old"],
            [null, null],
        ]);
        expect(client.accessToken).toBeNull();
        expect((await client.request("tools/list")).rpc.result).toEqual({ ok: "tools/list" });
    });
});

describe("caller cancellation and deadlines", () => {
    function waitForAbort({ signal }: Call): Promise<never> {
        if (!signal) throw new Error("Expected an abortable request");
        return new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
    }

    it("aborts discovery before headers with the caller reason and installs no handshake", async () => {
        const client = await newClient();
        const controller = new AbortController();
        const reason = new Error("discovery cancelled");
        server.handle = waitForAbort;
        const answer = client.getToolList(undefined, controller.signal);
        let failure: unknown;
        const settled = answer.catch((error) => {
            failure = error;
        });
        try {
            await until(() => calls.length === 1);
            controller.abort(reason);
            await until(() => failure !== undefined);
            expect(failure).toBe(reason);
            expect(calls[0].signal?.aborted).toBe(true);
            expect(client.initialized).toBe(false);
        } finally {
            client.destroy();
        }
        await settled;
    });

    it("aborts a tool call before headers and releases the caller's abort listener", async () => {
        const client = await newClient();
        server.handle = (call) => (call.body.method === "initialize" ? rpcJson(call, INFO) : reply({ status: 202 }));
        await client.checkHandshake();
        const controller = new AbortController();
        const reason = new Error("tool cancelled");
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        server.handle = waitForAbort;
        let failure: unknown;
        const call = client.callTool("echo", {}, undefined, controller.signal).catch((error) => {
            failure = error;
        });
        try {
            await until(() => calls.some((call) => call.body.method === "tools/call"));
            controller.abort(reason);
            await until(() => failure !== undefined);
            expect(failure).toBe(reason);
            expect(calls[calls.length - 1].signal?.aborted).toBe(true);
            expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
        } finally {
            client.destroy();
        }
        await call;
    });

    it("rejects an aborted paginated JSON listing and never caches its late page", async () => {
        const client = await newClient();
        const controller = new AbortController();
        const late = deferred<unknown>();
        let waiting = false;
        let lists = 0;
        server.handle = (call) => {
            if (call.body.method === "initialize") return rpcJson(call, INFO);
            if (call.body.id === undefined) return reply({ status: 202 });
            if (++lists === 1)
                return rpcJson(call, { tools: [{ name: "first", inputSchema: {} }], nextCursor: "page2" });
            if (lists === 2)
                return reply({
                    json: async () => {
                        waiting = true;
                        return late.promise;
                    },
                });
            return rpcJson(call, TOOLS);
        };
        try {
            const listing = client.getToolList(undefined, controller.signal);
            await until(() => waiting);
            const reason = new Error("listing cancelled");
            controller.abort(reason);
            late.resolve({
                jsonrpc: "2.0",
                id: calls[calls.length - 1].body.id,
                result: { tools: [{ name: "late", inputSchema: {} }] },
            });
            await expect(listing).rejects.toBe(reason);
            expect((await client.getToolList()).map((tool) => tool.name)).toEqual(["echo"]);
            expect(calls.filter((call) => call.body.method === "tools/list")[1].body.params).toEqual({
                cursor: "page2",
            });
        } finally {
            client.destroy();
        }
    });

    it("aborts a POST waiting for headers at five minutes and removes the caller listener and timer", async () => {
        const client = await newClient();
        vi.useFakeTimers();
        const controller = new AbortController();
        const added = vi.spyOn(controller.signal, "addEventListener");
        const removed = vi.spyOn(controller.signal, "removeEventListener");
        server.handle = waitForAbort;
        try {
            const request = client.request("tools/list", {}, { signal: controller.signal });
            const rejected = expect(request).rejects.toThrow("The MCP request timed out");
            await until(() => calls.length === 1);
            expect(calls[0].method).toBe("POST");
            await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
            expect(calls[0].signal?.aborted).toBe(false);
            expect(removed).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(calls[0].signal?.aborted).toBe(true);
            await rejected;
            expect(removed).toHaveBeenCalledWith("abort", added.mock.calls[0][1]);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            client.destroy();
        }
    });

    it("lets a caller leave an OAuth prompt without waiting for the prompt answer", async () => {
        const client = await newClient();
        const controller = new AbortController();
        const login = deferred<void>();
        const prompt = vi.spyOn(client, "oauthLogin").mockImplementation(() => login.promise);
        server.handle = () => reply({ status: 401 });
        const reason = new Error("owner left prompt");
        const handshake = client.checkHandshake(controller.signal);
        let failure: unknown;
        const settled = Promise.resolve(handshake).catch((error) => {
            failure = error;
        });
        try {
            await until(() => prompt.mock.calls.length === 1);
            controller.abort(reason);
            await until(() => failure !== undefined);
            expect(failure).toBe(reason);
            expect(client.initialized).toBe(false);
        } finally {
            client.destroy();
            login.resolve();
        }
        await settled;
    });
});

describe("remote MCP OAuth", () => {
    const discoveryUrl = "http://mcp.test/.well-known/oauth-authorization-server";
    const registrationUrl = "http://mcp.test/register";
    const helperUrl = "https://account.sionyw.com/oauthhelper/api";
    const refreshToken = {
        clientId: "c1",
        clientSecret: "s1",
        refreshToken: "stored-refresh",
        tokenUrl: "http://mcp.test/token",
    };
    const credentials = (attempt: string) => ({
        access_token: `${attempt}-access`,
        refresh_token: `${attempt}-refresh`,
    });

    function oauthResponse(call: Call): Reply {
        switch (call.url) {
            case discoveryUrl:
                return reply({
                    json: {
                        authorization_endpoint: "http://mcp.test/authorize",
                        registration_endpoint: registrationUrl,
                        token_endpoint: refreshToken.tokenUrl,
                    },
                });
            case registrationUrl:
                return reply({ status: 201, json: { client_id: "c1", client_secret: "s1" } });
            case helperUrl: {
                const opened = vi.mocked(openURL).mock.calls.at(-1)?.[0];
                const state = opened ? new URL(opened).searchParams.get("state") : null;
                return reply({ json: { success: true, payload: { code: "server-code", state } } });
            }
            case refreshToken.tokenUrl:
                return reply({ json: credentials("current") });
            case "http://mcp.test/mcp":
                if (!call.headers.Authorization) return reply({ status: 401 });
                if (call.body.id === undefined) return reply({ status: 202 });
                return rpcJson(call, call.body.method === "initialize" ? INFO : TOOLS);
            default:
                throw new Error(`Unexpected fetchNative(${call.url})`);
        }
    }

    beforeEach(() => {
        vi.spyOn(crypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(32));
        vi.mocked(openURL).mockClear();
    });

    it("uses an empty form value for a missing registration or stored client secret", async () => {
        const client = await newClient();
        server.handle = (call) =>
            call.url === registrationUrl ? reply({ status: 201, json: { client_id: "c1" } }) : oauthResponse(call);
        const stored = vi.fn();
        client.registerRefreshToken = stored;
        await client.oauthLogin();
        client.getRefreshToken = async () => ({ ...refreshToken, clientSecret: undefined });
        await client.oauthLogin();
        expect(
            calls.filter((call) => call.url === refreshToken.tokenUrl).map((call) => call.body.client_secret),
        ).toEqual(["", ""]);
        expect(stored.mock.calls.map(([record]) => record.clientSecret)).toEqual(["", ""]);
    });

    it("rejects an FTP authorization endpoint before opening it or calling the code helper", async () => {
        const client = await newClient();
        server.handle = (call) =>
            call.url === discoveryUrl
                ? reply({
                      json: {
                          authorization_endpoint: "ftp://mcp.test/authorize",
                          registration_endpoint: registrationUrl,
                          token_endpoint: refreshToken.tokenUrl,
                      },
                  })
                : oauthResponse(call);
        try {
            await expect(client.oauthLogin()).rejects.toThrow("The OAuth authorization endpoint is not a web address");
            expect(openURL).not.toHaveBeenCalled();
            expect(methodsOf()).toEqual([`GET ${discoveryUrl}`, `POST ${registrationUrl}`]);
        } finally {
            client.destroy();
        }
    });

    it.each([
        ["a missing", {}],
        ["an empty", { access_token: "" }],
        ["a non-string", { access_token: 7 }],
    ])("fails the login and stores no refresh token for %s access token", async (_title, token) => {
        const client = await newClient();
        const register = vi.fn();
        client.registerRefreshToken = register;
        server.handle = (call) =>
            call.url === refreshToken.tokenUrl
                ? reply({ json: { ...token, refresh_token: "issued" } })
                : oauthResponse(call);
        await expect(client.oauthLogin()).rejects.toThrow();
        expect(calls.at(-1)?.url).toBe(refreshToken.tokenUrl);
        expect(register).not.toHaveBeenCalled();
        expect(client.accessToken).toBeNull();
    });

    it.each([
        { stage: "discovery", url: discoveryUrl, completes: true },
        { stage: "client registration", url: registrationUrl, completes: false },
        { stage: "token exchange", url: refreshToken.tokenUrl, completes: false },
    ])("cancels the body of a $stage answer with an unexpected status", async ({ url, completes }) => {
        const client = await newClient();
        const { stream, state } = streamOf(["refused"], { open: true });
        server.handle = (call) => (call.url === url ? reply({ status: 503, stream }) : oauthResponse(call));
        const login = client.oauthLogin().then(
            () => true,
            () => false,
        );
        expect(await login).toBe(completes);
        expect(state.cancelled).toBe(1);
    });

    it("submits a PKCE verifier whose SHA-256 digest matches the opened S256 challenge", async () => {
        vi.mocked(crypto.subtle.digest).mockRestore();
        const client = await newClient();
        server.handle = oauthResponse;
        try {
            await client.oauthLogin();
            expect(openURL).toHaveBeenCalledTimes(1);
            const { searchParams } = new URL(vi.mocked(openURL).mock.calls[0][0]);
            const verifier = calls.find((call) => call.url === refreshToken.tokenUrl)?.body.code_verifier;
            expect(verifier).toEqual(expect.stringMatching(/.+/));
            expect(searchParams.get("code_challenge_method")).toBe("S256");
            expect(searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
        } finally {
            client.destroy();
        }
    });

    it.each([
        ["a different state", { success: true, payload: { code: "server-code", state: "other-state" } }],
        ["no state", { success: true, payload: { code: "server-code" } }],
        ["no payload", { success: true }],
    ])("rejects an OAuth helper answer with %s before exchanging the code", async (_label, body) => {
        const client = await newClient();
        server.handle = (call) => (call.url === helperUrl ? reply({ json: body }) : oauthResponse(call));
        try {
            await expect(client.oauthLogin()).rejects.toThrow(/state/i);
            expect(calls.map((call) => call.url)).not.toContain(refreshToken.tokenUrl);
            expect(client.accessToken).toBeNull();
        } finally {
            client.destroy();
        }
    });

    it("disables request logging for OAuth refresh, registration, helper, and token exchange calls", async () => {
        const client = await newClient();
        server.handle = oauthResponse;
        try {
            expect(await client.getToolList()).toEqual(TOOLS.tools);
            expect(fetchNative).toHaveBeenCalledWith(registrationUrl, expect.objectContaining({ logFetch: false }));
            expect(fetchNative).toHaveBeenCalledWith(helperUrl, expect.objectContaining({ logFetch: false }));
            expect(fetchNative).toHaveBeenCalledWith(
                refreshToken.tokenUrl,
                expect.objectContaining({
                    logFetch: false,
                    body: expect.stringContaining("grant_type=authorization_code"),
                }),
            );
            vi.mocked(fetchNative).mockClear();
            client.getRefreshToken = async () => refreshToken;
            await client.oauthLogin();
            expect(fetchNative).toHaveBeenCalledWith(
                refreshToken.tokenUrl,
                expect.objectContaining({
                    logFetch: false,
                    body: expect.stringContaining("grant_type=refresh_token"),
                }),
            );
        } finally {
            client.destroy();
        }
    });

    it.each([
        { stage: "discovery", url: discoveryUrl, part: "headers" },
        { stage: "client registration", url: registrationUrl, part: "JSON body" },
        { stage: "authorization-code helper", url: helperUrl, part: "headers" },
        { stage: "token exchange", url: refreshToken.tokenUrl, part: "JSON body" },
        { stage: "token refresh", url: refreshToken.tokenUrl, part: "JSON body" },
    ])("fails a tool listing at 30 seconds when $stage stalls on $part", async ({ stage, url, part }) => {
        const client = await newClient();
        vi.useFakeTimers();
        const signedIn = deferred<void>();
        const discovered = deferred<void>();
        const released = deferred<void>();
        const followsDiscovery = stage !== "discovery" && stage !== "token refresh";
        if (stage === "token refresh") client.getRefreshToken = async () => refreshToken;
        if (stage === "discovery") vi.mocked(ensureAuth).mockReturnValueOnce(signedIn.promise);
        let waiting: Call | undefined;
        server.handle = (call) => {
            const answer = oauthResponse(call);
            if (followsDiscovery && call.url === discoveryUrl) return discovered.promise.then(() => answer);
            if (call.url !== url) return answer;
            if (part === "headers") {
                waiting = call;
                return released.promise.then(() => answer);
            }
            return {
                ...answer,
                json: async () => {
                    waiting = call;
                    await released.promise;
                    return answer.json();
                },
            };
        };
        let failure: unknown;
        const listing = client.getToolList().catch((error: unknown) => {
            failure = error;
        });
        try {
            if (stage === "discovery") {
                await vi.advanceTimersByTimeAsync(30_001);
                expect(waiting, "OAuth exchange during sign-in").toBeUndefined();
                expect(failure).toBeUndefined();
                signedIn.resolve();
            }
            if (followsDiscovery) {
                await vi.advanceTimersByTimeAsync(0);
                expect(calls.at(-1)?.url).toBe(discoveryUrl);
                await vi.advanceTimersByTimeAsync(10_000);
                discovered.resolve();
            }
            await vi.advanceTimersByTimeAsync(0);
            expect(waiting?.url).toBe(url);
            await vi.advanceTimersByTimeAsync(29_999);
            expect(failure).toBeUndefined();
            expect(waiting?.signal?.aborted).not.toBe(true);
            await vi.advanceTimersByTimeAsync(1);
            expect(failure).toMatchObject({ message: "MCP Handshake Failed" });
            expect(waiting?.signal?.aborted).toBe(true);
        } finally {
            client.destroy();
            signedIn.resolve();
            discovered.resolve();
            released.resolve();
            await listing;
            vi.mocked(ensureAuth).mockReset();
        }
    });

    it.each([
        { stage: "token exchange", grantType: "authorization_code" },
        { stage: "token refresh", grantType: "refresh_token" },
    ])("keeps the replacement credentials when an abandoned $stage answers", async ({ grantType }) => {
        const client = await newClient();
        if (grantType === "refresh_token") client.getRefreshToken = async () => refreshToken;
        const register = vi.fn();
        client.registerRefreshToken = register;
        const late = deferred<ReturnType<typeof credentials>>();
        let abandoned: Call | undefined;
        server.handle = (call) => {
            if (call.url === refreshToken.tokenUrl && call.body.grant_type === grantType && !abandoned) {
                return reply({
                    json: () => {
                        abandoned = call;
                        return late.promise;
                    },
                });
            }
            return oauthResponse(call);
        };
        // A direct handshake can be superseded. Two ordinary listings would share the attempt.
        const first = client.handshake().catch((error: unknown) => error);
        try {
            await until(() => abandoned !== undefined);
            expect(await client.getToolList()).toEqual(TOOLS.tools);
            late.resolve(credentials("abandoned"));
            const result = await first;

            expect(client.accessToken).toBe("current-access");
            expect(register).toHaveBeenCalledExactlyOnceWith({ ...refreshToken, refreshToken: "current-refresh" });
            expect(result).toMatchObject({ message: "MCP Handshake Failed" });
            expect(abandoned?.signal?.aborted).toBe(true);
        } finally {
            client.destroy();
            late.resolve(credentials("abandoned"));
            await first;
        }
    });
});
