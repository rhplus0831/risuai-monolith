import { expect, vi } from "vitest";

export type Call = { url: string; method: string; headers: Record<string, string>; body: any; signal?: AbortSignal };
export type Reply = {
    status: number;
    statusText: string;
    headers: Headers;
    body: ReadableStream<Uint8Array> | null;
    json(): Promise<any>;
};

type FetchOptions = NonNullable<Parameters<typeof import("src/ts/globalApi.svelte").fetchNative>[1]>;

/** One fake fetchNative and request log per browser client suite. */
export function createMcpTransport() {
    const calls: Call[] = [];
    const server: { handle: null | ((call: Call) => Reply | Promise<Reply>) } = { handle: null };
    const fetchNative = vi.fn(async (url: string, init: FetchOptions = {}) => {
        const method = init.method ?? "POST";
        let body: unknown = method === "GET" || method === "HEAD" ? null : (init.body ?? null);
        if (typeof body === "string") {
            const text = body;
            try {
                body = JSON.parse(text);
            } catch {
                body = Object.fromEntries(new URLSearchParams(text));
            }
        }
        const call = { url, method, headers: { ...init.headers }, body, signal: init.signal };
        calls.push(call);
        if (!server.handle) throw new Error(`unexpected fetchNative(${url})`);
        return await server.handle(call);
    });
    return {
        calls,
        server,
        globalApi: async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({ fetchNative }),
    };
}

export const enc = new TextEncoder();

/** A stream of `chunks` that then closes, or stays open (`open`); `cancelled` counts its cancellations. */
export function streamOf(chunks: (string | Uint8Array)[], options: { open?: boolean } = {}) {
    const state = { cancelled: 0, controller: null as null | ReadableStreamDefaultController<Uint8Array> };
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            state.controller = controller;
            for (const chunk of chunks) {
                controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk);
            }
            if (!options.open) {
                controller.close();
            }
        },
        cancel() {
            state.cancelled++;
        },
    });
    return { stream, state };
}

export function reply(
    options: {
        status?: number;
        headers?: Record<string, string>;
        json?: unknown | (() => Promise<unknown>);
        stream?: ReadableStream<Uint8Array>;
    } = {},
): Reply {
    const headers = new Headers({
        ...(options.json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.stream ? { "Content-Type": "text/event-stream" } : {}),
        ...options.headers,
    });
    const body = options.stream ?? streamOf([]).stream;
    return {
        status: options.status ?? 200,
        statusText: "",
        headers,
        body,
        json: async () =>
            typeof options.json === "function" ? await (options.json as () => Promise<unknown>)() : options.json,
    };
}
export const rpcJson = (call: Call, result: unknown, headers: Record<string, string> = {}) =>
    reply({ json: { jsonrpc: "2.0", id: call.body.id, result }, headers });
export const INFO = {
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "mock", version: "1" },
};
export const TOOLS = { tools: [{ name: "echo", inputSchema: {} }] };

/** A deferred value: `promise` settles when `resolve` is called. */
export function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

/** The fake transport schedules only local promise continuations. Fail a stranded call without waiting on a real timer. */
export async function until(predicate: () => boolean, label?: string) {
    for (let i = 0; i < 200 && !predicate(); i++) await Promise.resolve();
    expect(predicate(), label).toBe(true);
}
