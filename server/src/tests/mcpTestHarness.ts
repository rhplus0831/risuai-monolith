import type { ToolDescriptor } from "../../../shared/llm/request.ts";
import type { McpClient, McpIo } from "../mcp/client.ts";

const enc = new TextEncoder();
export const INFO = {
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "mock", version: "1" },
};
export const tool = (name: string): ToolDescriptor => ({
    name,
    description: `The ${name} tool`,
    inputSchema: { type: "object", properties: {} },
});

export type Call = {
    url: string;
    method: string;
    headers: Record<string, string>;
    raw: string;
    rpc: any;
    signal: AbortSignal;
};
export type Handler = (call: Call, index: number) => Response | Promise<Response>;

/** An injected `fetch` that records every call (headers lower-cased by `Headers`) and asks `handler`. */
export function recorder(handler: Handler) {
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const raw = typeof init.body === "string" ? init.body : "";
        let rpc: unknown = null;
        try {
            rpc = raw ? JSON.parse(raw) : null;
        } catch {
            rpc = null;
        }
        const call: Call = {
            url,
            method: init.method ?? "GET",
            headers: Object.fromEntries(new Headers(init.headers as Record<string, string>)),
            raw,
            rpc,
            signal: init.signal as AbortSignal,
        };
        calls.push(call);
        if (call.signal?.aborted) {
            throw new DOMException("This operation was aborted", "AbortError");
        }
        return await handler(call, calls.length - 1);
    }) as typeof fetch;
    return { calls, fetchImpl };
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
export const rpcAnswer = (call: Call, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    json({ jsonrpc: "2.0", id: call.rpc.id, ...body }, 200, headers);
export const accepted = () => new Response(null, { status: 202 });
export const methods = (calls: Call[]) => calls.map((call) => call.rpc?.method ?? `${call.method} ${call.url}`);

/** A streamable-HTTP server: `pages` of tools, `session` as its id, `onCall` answering `tools/call`. */
export function streamable(
    options: {
        pages?: ToolDescriptor[][];
        session?: string;
        info?: unknown;
        onCall?: (call: Call) => Response | Promise<Response>;
    } = {},
): Handler {
    const pages = options.pages ?? [[tool("echo")]];
    return (call) => {
        const rpc = call.rpc;
        if (!rpc || rpc.id === undefined) {
            return accepted();
        }
        switch (rpc.method) {
            case "initialize":
                return rpcAnswer(
                    call,
                    { result: options.info ?? INFO },
                    options.session ? { "Mcp-Session-Id": options.session } : {},
                );
            case "tools/list": {
                const index = rpc.params?.cursor ? Number(rpc.params.cursor) : 0;
                const next = index + 1 < pages.length ? { nextCursor: String(index + 1) } : {};
                return rpcAnswer(call, { result: { tools: pages[index] ?? [], ...next } });
            }
            case "tools/call":
                return options.onCall
                    ? options.onCall(call)
                    : rpcAnswer(call, {
                          result: {
                              content: [
                                  { type: "text", text: `${rpc.params.name}:${JSON.stringify(rpc.params.arguments)}` },
                              ],
                          },
                      });
            default:
                return rpcAnswer(call, { result: {} });
        }
    };
}

/** An SSE response the test writes to; `signal` errors the body when the fetch is aborted, as a socket would. */
export function sseStream(signal?: AbortSignal) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
        start(c) {
            controller = c;
        },
    });
    const end = (error?: unknown) => {
        if (!open) {
            return;
        }
        open = false;
        if (error) {
            controller.error(error);
        } else {
            controller.close();
        }
    };
    signal?.addEventListener("abort", () => end(signal.reason ?? new Error("aborted")), { once: true });
    return {
        response: new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
        push(text: string) {
            if (open) {
                controller.enqueue(enc.encode(text));
            }
        },
        event(data: unknown, name?: string) {
            this.push(`${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
        },
        close: () => end(),
        get open() {
            return open;
        },
    };
}

export const legacyAnswer = (rpc: any): Record<string, unknown> | null => {
    switch (rpc.method) {
        case "initialize":
            return { result: { ...INFO, protocolVersion: "2024-11-05" } };
        case "tools/list":
            return { result: { tools: [tool("legacy_tool")] } };
        case "tools/call":
            return { result: { content: [{ type: "text", text: "legacy" }] } };
        default:
            return { result: {} };
    }
};

/** The legacy transport: 404 for the streamable POST, a session stream from the GET, answers pushed on it. */
export function legacy(endpoint = "/messages", responseUrl?: string) {
    const sessions: ReturnType<typeof sseStream>[] = [];
    const posts: any[] = [];
    const server = {
        sessions,
        posts,
        /** The answer to a POST with an id (null: none, the caller waits). */
        answer: legacyAnswer,
        /** Called after every POST to the endpoint was handled (a test closes the stream here). */
        after: null as null | ((rpc: any, session: ReturnType<typeof sseStream>) => void),
        get session() {
            return sessions[sessions.length - 1];
        },
        handler: ((call) => {
            if (call.method === "GET") {
                const session = sseStream(call.signal);
                sessions.push(session);
                if (responseUrl) Object.defineProperty(session.response, "url", { value: responseUrl });
                session.push(`event: endpoint\ndata: ${endpoint}\n\n`);
                return session.response;
            }
            if (call.url.endsWith("/messages")) {
                posts.push(call.rpc);
                const session = server.session;
                if (call.rpc?.id !== undefined && call.rpc.method && session?.open) {
                    const body = server.answer(call.rpc);
                    if (body) {
                        session.event({ jsonrpc: "2.0", id: call.rpc.id, ...body }, "message");
                    }
                }
                server.after?.(call.rpc, session);
                return accepted();
            }
            return json({ error: "no streamable transport" }, 404);
        }) as Handler,
    };
    return server;
}

export function ioOf(overrides: Partial<McpIo> = {}, signal = new AbortController().signal): McpIo {
    return { signal, openUrl() {}, askCode: async () => "", writeRefresh() {}, ...overrides };
}

/** The client's private state, for the assertions on what it keeps. */
export const priv = (client: McpClient) =>
    client as unknown as {
        pending: Map<unknown, unknown>;
        generation: number;
        legacy: AbortController | null;
        serverInfo: unknown;
        accessToken: string | null;
        sessionId: string | null;
        sseEndpoint: string | null;
        closing: AbortController;
        readSse(stream: ReadableStream<Uint8Array>): Promise<void>;
        handleEvent(part: string): void;
        untilOver<T>(promise: Promise<T>, io: McpIo): Promise<T>;
    };
