// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const origin = "https://installed.example";

function download() {
    const listeners = new Map<string, (event: unknown) => void>();
    runInNewContext(source, {
        self: {
            location: { origin },
            addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
        },
        Response,
        URL,
        crypto,
        ReadableStream,
        setTimeout,
        clearTimeout,
    });
    const cancel = vi.fn();
    const readable = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(Uint8Array.of(12, 34));
        },
        cancel,
    });
    const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null as (() => void) | null };
    const waitUntil = vi.fn<(done: Promise<void>) => void>();
    const message = listeners.get("message");
    expect(message).toBeDefined();
    message!({
        origin,
        source: { type: "window" },
        data: { type: "risu-download", name: "백업.bin", readable },
        ports: [port],
        waitUntil,
    });
    const path = port.postMessage.mock.calls[0][0];
    expect(path).toMatch(/^\/sw\/download\/[a-f0-9-]+$/);
    function fetchFile(base = origin, method = "GET") {
        const respondWith = vi.fn();
        listeners.get("fetch")!({ request: new Request(new URL(path, base), { method }), respondWith });
        return respondWith.mock.calls[0][0] as Response;
    }
    return { fetchFile, port, cancel, done: waitUntil.mock.calls[0][0] };
}

afterEach(() => vi.useRealTimers());

it("serves a pending stream only once through a same-origin GET, with attachment headers", async () => {
    const { fetchFile, port, cancel, done } = download();
    expect(fetchFile("https://other.example").status).toBe(404);
    expect(fetchFile(origin, "POST").status).toBe(404);
    const result = fetchFile();
    await done;
    expect(port.postMessage).toHaveBeenLastCalledWith("started");
    expect(port.close).toHaveBeenCalledOnce();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(result.headers.get("content-disposition")).toBe(
        "attachment; filename*=UTF-8''" + encodeURIComponent("백업.bin"),
    );
    expect(fetchFile().status).toBe(404);
    const reader = result.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(12, 34));
    await reader.cancel();
    expect(cancel).toHaveBeenCalledOnce();
});

it.each(["expiry", "cancel"])("drops unclaimed downloads on %s", async (kind) => {
    vi.useFakeTimers();
    const { fetchFile, port, cancel, done } = download();
    if (kind === "expiry") {
        await vi.advanceTimersByTimeAsync(29_999);
        expect(cancel).not.toHaveBeenCalled();
        expect(port.close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
    } else {
        port.onmessage!();
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(port.close).toHaveBeenCalledOnce();
    await done;
    expect(fetchFile().status).toBe(404);
    expect(vi.getTimerCount()).toBe(0);
});
