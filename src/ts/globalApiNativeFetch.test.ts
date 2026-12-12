import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Keep the real API and its caches; replace unrelated application boot and storage/network I/O.
vi.mock("./storage/characterStore.svelte", () => ({ selectedCharacter: () => null }));
vi.mock("./storage/settingsViews.svelte", () => ({ settings: { providers: {} } }));
vi.mock("./util", () => ({ checkNullish: (x: unknown) => x == null, sleep: async () => {} }));
vi.mock("./storage/database.svelte", () => ({}));
vi.mock("./stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({ bodyIntercepterStore: [] }),
);
vi.mock("./plugins/plugins.svelte", () => ({}));
vi.mock("./alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("./parser/parser.svelte", () => ({}));
vi.mock("./characterCards", () => ({}));
vi.mock("./storage/chatStore.svelte", async () =>
    (await import("./storage/tests/chatStoreMock")).createChatStoreMock(),
);
vi.mock("./storage/selection.svelte", () => ({}));
vi.mock("./storage/resourceClient", async () =>
    (await import("./storage/tests/resourceClientMock")).createResourceClientMock(),
);
vi.mock("./storage/resourceSync.svelte", async () =>
    (await import("./tests/bootMocks")).createBootMock("resourceSync"),
);
vi.mock("./storage/characterOrder", () => ({}));
vi.mock("./storage/assetClient", async () => (await import("./storage/tests/assetClientMock")).createAssetClientMock());
vi.mock("./gui/animation", () => ({}));
vi.mock("./gui/colorscheme", () => ({}));
vi.mock("src/lang", () => ({}));
vi.mock("./gui/guisize", () => ({}));
vi.mock("./process/modules", () => ({}));
vi.mock("./storage/serverAuth", () => ({ getNodeServerProxyAuth: async () => "" }));

import { fetchNative, getFetchLogs, globalFetch } from "./globalApi.svelte";
import { settings } from "./storage/settingsViews.svelte";
const fetchStub = vi.fn<typeof fetch>();
const url = "https://example.test/internal";
const sent = () => fetchStub.mock.calls.at(-1)![1]!;
beforeEach(() => {
    getFetchLogs().length = 0;
    fetchStub.mockReset().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchStub);
    vi.stubGlobal("userScriptFetch", undefined);
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function abortAwareTransport(transport: typeof fetchStub) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
        cancel,
        start(streamController) {
            controller = streamController;
        },
    });
    const upstream = new Response(body);
    transport.mockImplementationOnce(async (_url, options) => {
        options!.signal!.addEventListener(
            "abort",
            () => controller.error(new DOMException("Request aborted", "AbortError")),
            { once: true },
        );
        return upstream;
    });
    return { controller, upstream, cancel };
}

function observeCallerAbort(signal: AbortSignal) {
    const added = vi.spyOn(signal, "addEventListener");
    const removed = vi.spyOn(signal, "removeEventListener");
    return {
        expectAttached() {
            const listeners = added.mock.calls.filter(([event]) => event === "abort");
            expect(listeners.length).toBeGreaterThan(0);
            for (const [, listener] of listeners) {
                expect(removed).not.toHaveBeenCalledWith("abort", listener);
            }
        },
        expectDetached() {
            for (const [event, listener] of added.mock.calls) {
                if (event === "abort") {
                    expect(removed).toHaveBeenCalledWith("abort", listener);
                }
            }
        },
    };
}

describe.each(["direct fetch", "userscript"] as const)("fetchNative via %s", (branch) => {
    let transport: typeof fetchStub;

    beforeEach(() => {
        transport = fetchStub;
        if (branch === "userscript") {
            transport = vi.fn<typeof fetch>();
            vi.stubGlobal("userScriptFetch", transport);
        }
    });

    const request = (signal: AbortSignal) => fetchNative(url, { method: "GET", signal });

    it("passes the caller signal through and lets it abort a pending body read", async () => {
        const caller = new AbortController();
        abortAwareTransport(transport);
        const response = await request(caller.signal);
        const [target, options] = transport.mock.lastCall!;
        expect(target).toBe(url);
        expect(options!.signal).toBe(caller.signal);

        const read = response.body!.getReader().read();
        caller.abort();
        await expect(read).rejects.toMatchObject({ name: "AbortError" });
    });

    it.each(["read to the end", "errored", "cancelled"] as const)(
        "returns the untouched response when its body is %s",
        async (ending) => {
            const caller = new AbortController();
            const { controller, upstream, cancel } = abortAwareTransport(transport);
            controller.enqueue(new TextEncoder().encode("streamed body"));
            const response = await request(caller.signal);
            expect(response).toBe(upstream);
            expect(response.body!.locked).toBe(false);
            expect(response.bodyUsed).toBe(false);

            if (ending === "read to the end") {
                controller.close();
                await expect(response.text()).resolves.toBe("streamed body");
            } else if (ending === "errored") {
                const failure = new Error("Body transport failed");
                controller.error(failure);
                await expect(response.body!.getReader().read()).rejects.toBe(failure);
            } else {
                await response.body!.cancel("consumer finished");
                expect(cancel).toHaveBeenCalledWith("consumer finished");
            }
        },
    );

    it.each(["rejects", "returns a null body"] as const)(
        "preserves the transport result when it %s",
        async (outcome) => {
            const caller = new AbortController();
            const failure = new Error("Transport failed before headers");
            if (outcome === "rejects") {
                transport.mockRejectedValueOnce(failure);
                await expect(request(caller.signal)).rejects.toBe(failure);
            } else {
                transport.mockResolvedValueOnce(new Response(null));
                expect((await request(caller.signal)).body).toBeNull();
            }
            expect(transport.mock.lastCall![1]!.signal).toBe(caller.signal);
        },
    );
});

describe("internal fetchNative body contract", () => {
    it("masks URL credentials and the MCP session header in Tab Request Logs", async () => {
        const endpoint = "https://user:pass@mcp.test/messages?session_id=private&view=full";
        const headers = { "Mcp-Session-Id": "private-session", Accept: "application/json" };
        await fetchNative(endpoint, { headers });

        expect(fetchStub).toHaveBeenCalledWith(endpoint, expect.objectContaining({ headers }));
        const log = getFetchLogs()[0];
        expect.soft(log.url).toBe("https://mcp.test/messages?session_id=[redacted]&view=full");
        expect(JSON.parse(log.header)).toEqual({ ...headers, "Mcp-Session-Id": "[redacted]" });
    });

    it("sends sign-in credentials unchanged and returns the original response while retaining only redacted request data", async () => {
        const exchange = {
            grant_type: "authorization_code",
            code: "sample-code-value",
            code_verifier: "sample-verifier-value",
            refresh_token: "sample-refresh-token-value",
            client_secret: "sample-client-secret-value",
            client_id: "sample-client",
        };
        for (const encoding of ["form", "JSON"] as const) {
            const body = encoding === "form" ? new URLSearchParams(exchange).toString() : JSON.stringify(exchange);
            const headers = {
                Authorization: "Bearer sample-token-value",
                "X-API-Key": "sample-api-key-value",
                "Content-Type": encoding === "form" ? "application/x-www-form-urlencoded" : "application/json",
            };
            const tokens = { access_token: "sample-access-token-value", refresh_token: "sample-response-token-value" };
            fetchStub.mockResolvedValueOnce(Response.json(tokens));
            const originalHeaders = { ...headers };

            const response = await fetchNative(url, { method: "POST", body, headers });
            expect(sent().headers).toEqual(originalHeaders);
            expect(new TextDecoder().decode(sent().body as Uint8Array)).toBe(body);
            expect(headers).toEqual(originalHeaders);
            await expect(response.json()).resolves.toEqual(tokens);

            const stored = getFetchLogs()[0];
            expect(JSON.parse(stored.header)).toEqual({
                Authorization: "[redacted]",
                "X-API-Key": "[redacted]",
                "Content-Type": headers["Content-Type"],
            });
            const expectedBody = {
                grant_type: "authorization_code",
                code: "[redacted]",
                code_verifier: "[redacted]",
                refresh_token: "[redacted]",
                client_secret: "[redacted]",
                client_id: "sample-client",
            };
            expect(
                encoding === "form" ? Object.fromEntries(new URLSearchParams(stored.body)) : JSON.parse(stored.body),
            ).toEqual(expectedBody);
            expect(stored.response).toBe("Streamed Fetch");
        }
    });

    it("leaves a session cleanup request out of the tab log", async () => {
        await fetchNative(url, { method: "DELETE", logFetch: false });
        expect(sent().method).toBe("DELETE");
        expect(getFetchLogs()).toHaveLength(0);
    });

    it("keeps POST as its default for internal callers", async () => {
        await fetchNative(url);
        expect(sent().method).toBe("POST");
        expect(sent().body).toBeUndefined();
    });
    it("sends bodyless requests for every method including HEAD, POST and PUT", async () => {
        for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"]) {
            await fetchNative(url, { method });
            expect(sent().method).toBe(method);
            expect(sent().body).toBeUndefined();
        }
    });
    it.each(["DELETE", "PATCH"])("preserves %s request bodies", async (method) => {
        await fetchNative(url, { method, body: "retained α" });
        expect(sent().method).toBe(method);
        expect(Array.from(sent().body as Uint8Array)).toEqual(Array.from(new TextEncoder().encode("retained α")));
    });
    it("does not print request body contents to the console", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        await fetchNative(url, { method: "POST", body: "private-body-sentinel" });
        expect(log.mock.calls.flat().join(" ")).not.toContain("private-body-sentinel");
    });
});

describe.each(["plain fetch", "userscript", "/proxy2"] as const)("globalFetch via %s", (route) => {
    const userScript = vi.fn<typeof fetch>();
    beforeEach(() => {
        fetchStub.mockImplementation(async () => new Response("{}"));
        userScript.mockReset().mockImplementation(async () => new Response("{}"));
        if (route === "userscript") vi.stubGlobal("userScriptFetch", userScript);
        settings.providers.usePlainFetch = route === "plain fetch";
    });
    afterEach(() => {
        settings.providers.usePlainFetch = false;
    });
    // The headers the remote host receives; through `/proxy2` they travel encoded in `risu-header`.
    const upstreamHeaders = (): Record<string, string> => {
        const init = (route === "userscript" ? userScript : fetchStub).mock.lastCall![1]!;
        const headers = init.headers as Record<string, string>;
        return route === "/proxy2" ? JSON.parse(decodeURIComponent(headers["risu-header"])) : headers;
    };

    it.each(["complete", "body error", "caller abort", "timeout"] as const)(
        "keeps the timeout and caller abort active through a buffered read, then releases both on %s",
        async (ending) => {
            vi.useFakeTimers();
            const caller = new AbortController();
            const listener = observeCallerAbort(caller.signal);
            const transport = route === "userscript" ? userScript : fetchStub;
            const { controller } = abortAwareTransport(transport);
            const proxy = route === "/proxy2";
            if (proxy) {
                // Explicit local routing takes precedence over both plain fetch and a userscript.
                settings.providers.usePlainFetch = true;
                vi.stubGlobal("userScriptFetch", userScript);
            }
            const result = globalFetch(proxy ? "http://127.0.0.1:1234/x" : url, {
                method: "GET",
                networkRoute: proxy ? "local_network" : "auto",
                abortSignal: caller.signal,
                requestTimeoutMs: 1_000,
            });
            await vi.advanceTimersByTimeAsync(0);
            listener.expectAttached();
            const [target, options] = transport.mock.lastCall!;
            const signal = options!.signal!;
            expect(String(target)).toBe(proxy ? "/proxy2" : url);
            if (proxy) expect(new Headers(options!.headers).get("risu-timeout-ms")).toBe("1000");

            if (ending === "complete") {
                controller.enqueue(new TextEncoder().encode('{"value":42}'));
                controller.close();
                await expect(result).resolves.toMatchObject({ ok: true, data: { value: 42 } });
            } else {
                if (ending === "body error") controller.error(new Error("Body transport failed"));
                else if (ending === "caller abort") caller.abort();
                else await vi.advanceTimersByTimeAsync(1_000);
                expect(signal.aborted).toBe(ending === "caller abort" || ending === "timeout");
                await expect(result).resolves.toMatchObject({ ok: false, status: 400 });
            }

            listener.expectDetached();
            caller.abort();
            await vi.advanceTimersByTimeAsync(1_001);
            expect(signal.aborted).toBe(ending === "caller abort" || ending === "timeout");
        },
    );

    it.each([200, 422])("returns raw bytes for HTTP %i without serializing them in the log", async (status) => {
        const bytes = Uint8Array.from({ length: 1024 }, (_, i) => i % 256);
        const transport = route === "userscript" ? userScript : fetchStub;
        transport.mockResolvedValueOnce(new Response(bytes, { status }));
        const stringify = vi.spyOn(JSON, "stringify");
        const result = await globalFetch(url, { method: "GET", rawResponse: true, chatId: "chat" });
        const binaryWrites = stringify.mock.calls.filter(([data]) => data instanceof Uint8Array).length;
        stringify.mockRestore();
        const ok = status === 200;
        expect(result).toMatchObject({ status, ok, data: bytes });
        const [log] = getFetchLogs();
        expect(log).toMatchObject({ status, success: ok, url, chatId: "chat" });
        expect(binaryWrites).toBe(0);
        expect(log.response).toBe(JSON.stringify("Uint8Array Response"));
    });

    it("sends a GET with only the caller's headers and gives a POST the JSON content type", async () => {
        // A JSON content type on a cross-origin GET would need a CORS preflight that a plugin's update host may refuse.
        await globalFetch(url, { method: "GET", headers: { Range: "bytes=0-512" }, rawResponse: true });
        expect(upstreamHeaders()).toEqual({ Range: "bytes=0-512" });

        await globalFetch(url, { method: "POST", body: { text: "hi" } });
        expect(upstreamHeaders()).toEqual({ "Content-Type": "application/json" });
    });
});

describe("globalFetch plugin proxy header", () => {
    beforeEach(() => {
        fetchStub.mockImplementation(async () => new Response("{}"));
        vi.stubGlobal("userScriptFetch", undefined);
        settings.providers.usePlainFetch = false;
    });

    it("sends outer risu-plugin-fetch: 1 on /proxy2 when pluginFetch is true and strips any caller header", async () => {
        await globalFetch(url, {
            method: "POST",
            body: { ok: true },
            headers: { "Risu-Plugin-Fetch": "0", "X-Keep": "1" },
            pluginFetch: true,
        });
        const [, init] = fetchStub.mock.lastCall!;
        const outerHeaders = init!.headers as Record<string, string>;
        expect(outerHeaders["risu-plugin-fetch"]).toBe("1");
        const encodedUpstreamHeaders = JSON.parse(decodeURIComponent(outerHeaders["risu-header"])) as Record<
            string,
            string
        >;
        expect(encodedUpstreamHeaders["X-Keep"]).toBe("1");
        expect(Object.keys(encodedUpstreamHeaders).some((k) => k.toLowerCase() === "risu-plugin-fetch")).toBe(false);

        await globalFetch(url, { method: "POST", body: { ok: true } });
        const nonPluginOuter = fetchStub.mock.lastCall![1]!.headers as Record<string, string>;
        expect(nonPluginOuter["risu-plugin-fetch"]).toBeUndefined();
    });
});
