import type { StatsFs } from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { expect, vi } from "vitest";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

/** Each suite cancels pending streams before restoring its own mocks and closing its clients. */
export function createFileImportHarness() {
    const servers: ResourceTestClient[] = [];
    const responses: Response[] = [];

    return {
        async server(options: Parameters<typeof createResourceTestClient>[0] = {}) {
            const client = await createResourceTestClient(options);
            servers.push(client);
            return client;
        },
        track(response: Response) {
            responses.push(response);
            return response;
        },
        async cancelResponses() {
            // An assertion can leave an import generator suspended at a progress line.
            await Promise.all(responses.splice(0).map((res) => res.body?.cancel().catch(() => {})));
        },
        async closeServers() {
            await Promise.all(servers.splice(0).map((s) => s.close()));
        },
    };
}

/** Check the wire format independently of the tab's decoder, including the last delimiter. */
export async function lines(res: Response): Promise<Record<string, unknown>[]> {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text.endsWith("\n")).toBe(true);
    return text
        .slice(0, -1)
        .split("\n")
        .map((line) => JSON.parse(line));
}

export async function refused(res: Response, status: number, error: string) {
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    if (status === 503) expect(res.headers.get("retry-after")).toBe("5");
}

export function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
}

export function diskCapacity(free: number, bsize = 1): StatsFs {
    return {
        bavail: free / bsize,
        bfree: free / bsize,
        blocks: free / bsize,
        bsize,
        frsize: bsize,
        ffree: 0,
        files: 0,
        type: 0,
    };
}

/**
 * Every free-space probe answers `free` bytes. The pre-spool check imports statfs by name and the write
 * loops read it from the default fs object, so undo it with `vi.restoreAllMocks()` and then
 * `syncBuiltinESMExports()`.
 */
export function fakeDisk(free: number) {
    const probe = vi.spyOn(fs, "statfs").mockResolvedValue(diskCapacity(free));
    syncBuiltinESMExports();
    return probe;
}

/** An upload the test sends by hand: `waiting` resolves once the route waits for the next bytes. */
export function pacedBody() {
    let asked = deferred();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>(
        {
            start(c) {
                controller = c;
            },
            pull() {
                asked.resolve();
            },
        },
        { highWaterMark: 0 },
    );
    return {
        body,
        waiting: () => asked.promise,
        send(bytes: Uint8Array) {
            asked = deferred();
            controller.enqueue(bytes);
        },
        /** Also safe after the route cancelled the body. */
        end() {
            try {
                controller.close();
            } catch {}
        },
    };
}

/** Count pulls only when the route actually starts reading the upload. */
export function unreadBody(chunk: Uint8Array = Buffer.from("x")) {
    let reads = 0;
    const body = new ReadableStream<Uint8Array>(
        {
            pull(c) {
                reads++;
                c.enqueue(chunk);
                c.close();
            },
        },
        { highWaterMark: 0 },
    );
    return { body, reads: () => reads };
}
