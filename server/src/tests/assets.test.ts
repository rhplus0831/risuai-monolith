// @vitest-environment node
import syncFs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { withAssetLocks } from "../http/assetLeases.ts";
import { createHash } from "node:crypto";
import { writeContentAsset, publishStagedContentAsset } from "../http/contentAsset.ts";
import { serve } from "@hono/node-server";
import { once } from "node:events";
import http from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { retryStagingCleanup } from "../http/spool.ts";
import { diskNeeded, diskWithFree, matureSweep, seedSweepAsset, sweepClock } from "./assetSweepFixtures.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    allowListenerOrigin,
    buildArchive,
    createResourceTestClient,
    hex,
    parseArchive,
    type ResourceTestClient,
    waitFor,
} from "./testSupport.ts";

let s: ResourceTestClient;
let free: number;
const statfs = vi.fn(async () => diskWithFree(free));
beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    free = Number.MAX_SAFE_INTEGER;
    s = await createResourceTestClient({ assetLifecycle: { statfs } });
});
afterEach(async () => {
    await s?.close();
    vi.restoreAllMocks();
    syncBuiltinESMExports();
    vi.useRealTimers();
});

const file = (name: string) => path.join(s.savePath, "assets", name);
const stagedFiles = () => readdirSync(path.join(s.savePath, ".tmp"));
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
const write = (key: string, body: string) =>
    s.request("/api/write", { method: "POST", headers: { "file-path": hex(key) }, body });
const read = (key: string) => s.request("/api/read", { headers: { "file-path": hex(key) } });
const writeBatch = (body: Uint8Array | ReadableStream<Uint8Array>, length?: number, signal?: AbortSignal) =>
    s.request("/api/assets/write", {
        method: "POST",
        headers: {
            "content-type": "application/octet-stream",
            ...(length === undefined ? {} : { "content-length": String(length) }),
        },
        body: body as RequestInit["body"],
        duplex: "half",
        signal,
    } as RequestInit);

function pausedBatch(bytes: Uint8Array, signal?: AbortSignal) {
    const waiting = deferred();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
        {
            start(stream) {
                controller = stream;
                stream.enqueue(bytes.subarray(0, -1));
            },
            pull() {
                waiting.resolve();
            },
            cancel() {
                cancelled = true;
            },
        },
        { highWaterMark: 0 },
    );
    return {
        pending: writeBatch(body, bytes.length, signal),
        waiting: waiting.promise,
        get cancelled() {
            return cancelled;
        },
        finish() {
            if (cancelled) return;
            controller.enqueue(bytes.subarray(-1));
            controller.close();
        },
    };
}

async function observePublication() {
    // Pre-create the target: directory creation has its own durability cost.
    const directory = path.join(s.savePath, "assets");
    mkdirSync(directory, { recursive: true });
    const probe = await fs.open(directory, "r");
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const events: string[] = [];
    const temporaries: string[] = [];
    const files: FileHandle[] = [];
    const sync = prototype.sync;
    vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
        const kind = (await this.stat()).isDirectory() ? "directory" : "file";
        if (kind === "file") {
            files.push(this);
        } else {
            const close = this.close.bind(this);
            vi.spyOn(this, "close").mockImplementation(async () => {
                await close();
                events.push("directory close");
            });
        }
        await sync.call(this);
        events.push(`${kind} sync`);
    });
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        expect(path.dirname(String(from))).toBe(path.join(s.savePath, ".tmp"));
        expect(path.dirname(String(to))).toBe(directory);
        // Node's writeFile captures close before calling sync; the closed fd is observable in both writers.
        expect(files.at(-1)?.fd, "staged file is synced and closed before rename").toBe(-1);
        temporaries.push(String(from));
        await rename(from, to);
        events.push("rename");
    });
    return { events, temporaries };
}

describe("batch asset routes", () => {
    it("flushes a single /api/write file before rename and its directory before answering", async () => {
        const { events } = await observePublication();
        const response = await write("assets/single.bin", "complete bytes");
        events.push("response");
        expect(response.status).toBe(200);
        expect(events).toEqual(["file sync", "rename", "directory sync", "directory close", "response"]);
        expect(readFileSync(file("single.bin"), "utf8")).toBe("complete bytes");
    });

    it("flushes every batch file and syncs the assets directory once after the last rename before answering", async () => {
        const { events, temporaries } = await observePublication();
        const records: [string, string][] = [
            ["assets/one.bin", "one"],
            ["assets/two.bin", "two"],
            ["assets/empty.bin", ""],
        ];
        const response = await writeBatch(buildArchive(records));
        events.push("response");
        expect(response.status).toBe(200);
        expect(events).toEqual([
            "file sync",
            "rename",
            "file sync",
            "rename",
            "file sync",
            "rename",
            "directory sync",
            "directory close",
            "response",
        ]);
        expect(new Set(temporaries).size).toBe(3);
        for (const [key, content] of records) {
            expect(readFileSync(file(key.slice("assets/".length)), "utf8")).toBe(content);
        }
    });

    it("requires a JWT for both batch routes before accessing assets", async () => {
        for (const [url, body, contentType] of [
            ["/api/assets/write", buildArchive([["assets/private.bin", "secret"]]), "application/octet-stream"],
            ["/api/assets/read", JSON.stringify({ keys: ["assets/private.bin"] }), "application/json"],
        ] as const) {
            const res = await s.app.request(url, {
                method: "POST",
                headers: { "content-type": contentType },
                body: body as RequestInit["body"],
            });
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(res.status).toBeLessThan(500);
        }
        expect(existsSync(file("private.bin"))).toBe(false);
        expect(stagedFiles()).toEqual([]);
    });

    it("writes exact bytes readable by /api/read, overwrites, and creates empty files", async () => {
        expect((await write("assets/existing.bin", "old and longer")).status).toBe(200);
        const records: [string, Uint8Array | string][] = [
            ["assets/a.bin", new Uint8Array([0, 255, 128, 13, 10])],
            ["assets/existing.bin", "new"],
            ["assets/empty.bin", ""],
        ];
        const res = await writeBatch(buildArchive(records));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, written: 3 });
        for (const [key, bytes] of records) {
            const response = await read(key);
            expect(response.status).toBe(200);
            const expected = typeof bytes === "string" ? Buffer.from(bytes) : Buffer.from(bytes);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(expected);
            expect(readFileSync(file(key.slice("assets/".length)))).toEqual(expected);
        }
        expect(stagedFiles()).toEqual([]);
    });

    it("checks reserved batch space per 4 MiB even across small body chunks", async () => {
        const bytes = Buffer.alloc(4 * 1024 ** 2 + 1, 7);
        const batch = buildArchive([["assets/parts", bytes]]);
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                for (let i = 0; i < batch.length; i += 65536) controller.enqueue(batch.subarray(i, i + 65536));
                controller.close();
            },
        });
        statfs.mockClear();
        expect((await writeBatch(body)).status).toBe(200);
        expect(readFileSync(file("parts")).equals(bytes)).toBe(true);
        expect(statfs).toHaveBeenCalledTimes(2);
    });

    it("rechecks space within a large batch chunk before continuing to write", async () => {
        const interval = 4 * 1024 ** 2;
        let stagedBytes = 0;
        statfs.mockResolvedValueOnce(diskWithFree(free)).mockImplementationOnce(async () => {
            stagedBytes = syncFs.statSync(path.join(s.savePath, ".tmp", stagedFiles()[0])).size;
            return diskWithFree(0);
        });
        const response = await writeBatch(buildArchive([["assets/large", Buffer.alloc(interval + 1)]]));
        expect(response.status).toBe(507);
        expect(stagedBytes).toBe(interval);
        expect(existsSync(file("large"))).toBe(false);
        expect(stagedFiles()).toEqual([]);
    });

    it("refuses single and batch uploads before publishing when disk space is exhausted", async () => {
        free = 0;
        const responses = await Promise.all([
            write("assets/one", "a"),
            write("assets/two", "b"),
            writeBatch(buildArchive([["assets/batch", "c"]])),
        ]);
        expect.soft(responses.map((response) => response.status)).toEqual([507, 507, 507]);
        expect.soft(["one", "two", "batch"].filter((name) => existsSync(file(name)))).toEqual([]);
        expect(stagedFiles()).toEqual([]);
    });

    it("counts an unfinished batch against a concurrent single upload and releases capacity on completion", async () => {
        free = diskNeeded(4 * 1024 ** 2);
        const batch = pausedBatch(buildArchive([["assets/batch", "ab"]]));
        try {
            await batch.waiting;
            expect(stagedFiles()).toHaveLength(1);
            expect((await write("assets/single", "c")).status).toBe(507);
            expect(existsSync(file("single"))).toBe(false);
        } finally {
            batch.finish();
            await batch.pending;
        }
        expect((await batch.pending).status).toBe(200);
        expect(readFileSync(file("batch"), "utf8")).toBe("ab");
        expect((await write("assets/single", "c")).status).toBe(200);
        expect(stagedFiles()).toEqual([]);
    });

    it("cancels a paused batch on disconnect and makes its reserved capacity available again", async () => {
        free = diskNeeded(4 * 1024 ** 2);
        const abort = new AbortController();
        const batch = pausedBatch(buildArchive([["assets/aborted", "ab"]]), abort.signal);
        try {
            await batch.waiting;
            abort.abort();
            await nextTurn();
            expect(batch.cancelled).toBe(true);
        } finally {
            batch.finish();
            await batch.pending;
        }
        expect(existsSync(file("aborted"))).toBe(false);
        expect(stagedFiles()).toEqual([]);
        expect((await write("assets/next", "c")).status).toBe(200);
    });

    it("counts a failed upload's staged file until cleanup succeeds", async () => {
        free = diskNeeded(4 * 1024 ** 2);
        const rm = fs.rm;
        const remove = vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
            if (path.dirname(String(target)) === path.join(s.savePath, ".tmp")) {
                throw new Error("temporary removal failure");
            }
            await rm(target, options);
        });
        const archive = buildArchive([["assets/truncated", "ab"]]);
        try {
            expect((await writeBatch(archive.subarray(0, -1))).status).toBe(400);
            expect(stagedFiles()).toHaveLength(1);
            expect((await write("assets/next", "c")).status).toBe(507);
        } finally {
            remove.mockRestore();
            await retryStagingCleanup();
        }
        expect(stagedFiles()).toEqual([]);
        expect((await write("assets/next", "c")).status).toBe(200);
    });

    it("drains an invalid mid-batch key, returns its index, and keeps only earlier records", async () => {
        const chunks = [
            buildArchive([["assets/before.bin", "kept"]]),
            buildArchive([["nope/x", "invalid"]]),
            buildArchive([["assets/after.bin", "not written"]]),
            buildArchive([["assets/last.bin", "also not written"]]),
        ];
        let pulled = 0;
        let cancelled = false;
        let drained = false;
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    if (pulled < chunks.length) controller.enqueue(chunks[pulled++]);
                    else {
                        drained = true;
                        controller.close();
                    }
                },
                cancel() {
                    cancelled = true;
                },
            },
            { highWaterMark: 0 },
        );
        // Content-Length bypasses Hono's buffering, so the route must drain these chunks itself.
        const response = writeBatch(
            body,
            chunks.reduce((size, chunk) => size + chunk.length, 0),
        );
        await expect(response).resolves.toMatchObject({ status: 400 });
        expect(await (await response).json()).toEqual({ error: "Invaild Path", index: 1 });
        expect(pulled).toBe(chunks.length);
        expect(drained).toBe(true);
        expect(cancelled).toBe(false);
        expect(readFileSync(file("before.bin"), "utf8")).toBe("kept");
        expect(readdirSync(path.join(s.savePath, "assets"))).toEqual(["before.bin"]);
        expect(stagedFiles()).toEqual([]);
    });

    it("publishes while counting a chunked batch, removes its staged overflow, and drains the source", async () => {
        const first = buildArchive([["assets/kept.bin", "kept"]]);
        const second = buildArchive([["assets/partial.bin", "unfinished"]]);
        const cut = second.length - 3;
        const chunks = [first, second.subarray(0, cut), second.subarray(cut), new Uint8Array(4), new Uint8Array(4)];
        await s.close();
        s = await createResourceTestClient({ routeLimits: { bodyBytes: first.length + cut } });
        let pulls = 0;
        let ended = false;
        let publishedBeforeOverflow = false;
        let stagedBeforeOverflow: string[] = [];
        const response = await writeBatch(
            new ReadableStream<Uint8Array>(
                {
                    pull(controller) {
                        if (pulls === 2) {
                            publishedBeforeOverflow = existsSync(file("kept.bin"));
                            stagedBeforeOverflow = stagedFiles().map((name) =>
                                readFileSync(path.join(s.savePath, ".tmp", name), "utf8"),
                            );
                        }
                        if (pulls < chunks.length) controller.enqueue(chunks[pulls++]);
                        else {
                            ended = true;
                            controller.close();
                        }
                    },
                },
                { highWaterMark: 0 },
            ),
        );
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: "Request body too large" });
        expect(publishedBeforeOverflow).toBe(true);
        expect(stagedBeforeOverflow).toEqual(["unfinis"]);
        expect(pulls).toBe(chunks.length);
        expect(ended).toBe(true);
        expect(readdirSync(path.join(s.savePath, "assets"))).toEqual(["kept.bin"]);
        expect(readFileSync(file("kept.bin"), "utf8")).toBe("kept");
        expect(stagedFiles()).toEqual([]);
    });

    it("drains an overflowing upload before answering 413 and reuses its live connection", async () => {
        const first = buildArchive([["assets/kept.bin", "kept"]]);
        const second = buildArchive([["assets/refused.bin", "refused"]]);
        const cap = first.length + second.length - 1;
        await s.close();
        s = await createResourceTestClient({ routeLimits: { bodyBytes: cap } });
        const published = deferred();
        const draining = deferred();
        const releaseTail = deferred();
        const handled = deferred();
        const rename = fs.rename;
        vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
            await rename(from, to);
            if (String(to) === file("kept.bin")) published.resolve();
        });
        const node = serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch(request) {
                if (new URL(request.url).pathname !== "/api/assets/write") return s.app.fetch(request);
                // Hold the next adapter read after overflow until the client finishes its tail.
                // A limiter that answers without draining instead settles the response race below.
                const reader = request.body!.getReader();
                let bytes = 0;
                const body = new ReadableStream<Uint8Array>(
                    {
                        async pull(controller) {
                            if (bytes > cap) {
                                draining.resolve();
                                await releaseTail.promise;
                            }
                            try {
                                const next = await reader.read();
                                if (next.done) controller.close();
                                else {
                                    bytes += next.value.byteLength;
                                    controller.enqueue(next.value);
                                }
                            } catch (error) {
                                controller.error(error);
                            }
                        },
                        cancel(reason) {
                            return reader.cancel(reason);
                        },
                    },
                    { highWaterMark: 0 },
                );
                return Promise.resolve(
                    s.app.fetch(new Request(request, { body, duplex: "half" } as RequestInit)),
                ).finally(() => handled.resolve());
            },
        }) as http.Server;
        const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
        let upload: http.ClientRequest | undefined;
        try {
            await once(node, "listening");
            const origin = allowListenerOrigin(node);
            upload = http.request(`${origin}/api/assets/write`, {
                method: "POST",
                agent,
                headers: {
                    ...(await s.headers()),
                    "content-type": "application/octet-stream",
                    "transfer-encoding": "chunked",
                },
            });
            const received = once(upload, "response").then(([response]) => response as http.IncomingMessage);
            const finished = once(upload, "finish");
            let finishedSending = false;
            let responseAfterFinish = false;
            upload.once("finish", () => {
                finishedSending = true;
            });
            upload.once("response", () => {
                responseAfterFinish = finishedSending;
            });
            upload.write(first);
            expect(
                await Promise.race([published.promise.then(() => "published"), received.then(() => "response")]),
            ).toBe("published");
            const socket = upload.socket;
            upload.write(second);
            expect(await Promise.race([draining.promise.then(() => "draining"), received.then(() => "response")])).toBe(
                "draining",
            );
            expect(finishedSending).toBe(false);
            upload.end(buildArchive([["assets/tail.bin", "discarded"]]));
            await finished;
            releaseTail.resolve();
            const response = await received;
            const chunks: Buffer[] = [];
            for await (const chunk of response) chunks.push(Buffer.from(chunk));
            expect(response.statusCode).toBe(413);
            expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual({ error: "Request body too large" });
            expect(responseAfterFinish).toBe(true);
            expect(readFileSync(file("kept.bin"), "utf8")).toBe("kept");
            expect(readdirSync(path.join(s.savePath, "assets"))).toEqual(["kept.bin"]);
            expect(stagedFiles()).toEqual([]);

            const next = http.get(`${origin}/api/test_auth`, { agent, headers: await s.headers() });
            const [nextResponse] = (await once(next, "response")) as [http.IncomingMessage];
            const nextChunks: Buffer[] = [];
            for await (const chunk of nextResponse) nextChunks.push(Buffer.from(chunk));
            expect(next.reusedSocket).toBe(true);
            expect(next.socket).toBe(socket);
            expect(nextResponse.statusCode).toBe(200);
            expect(JSON.parse(Buffer.concat(nextChunks).toString())).toEqual({ status: "success" });
        } finally {
            releaseTail.resolve();
            upload?.destroy();
            agent.destroy();
            node.closeAllConnections();
            await new Promise<void>((resolve) => node.close(() => resolve()));
            if (upload) await handled.promise;
        }
    });

    it("returns 400 for malformed or truncated framing and removes unfinished staged files", async () => {
        const valid = buildArchive([["assets/partial.bin", "unfinished"]]);
        for (const body of [
            valid.subarray(0, valid.length - 1),
            valid.subarray(0, 2),
            new Uint8Array([0, 0, 0, 0]),
            new Uint8Array([1, 16, 0, 0]),
            new Uint8Array([2, 0, 0, 0, 0xc3, 0x28, 0, 0, 0, 0]),
        ]) {
            const res = await writeBatch(body);
            expect(res.status).toBe(400);
            expect(await res.json()).toEqual({ error: "Invalid asset batch" });
            expect(existsSync(file("partial.bin"))).toBe(false);
            expect(stagedFiles()).toEqual([]);
        }
    });

    it("refuses writes with 503 and Retry-After 5 during maintenance while batch reads stay open", async () => {
        await write("assets/existing.bin", "kept");
        const inside = deferred();
        const release = deferred();
        const maintenance = s.context.snapshots.withMaintenance(async () => {
            inside.resolve();
            await release.promise;
        });
        try {
            await inside.promise;
            const res = await writeBatch(
                buildArchive([
                    ["assets/existing.bin", "lost"],
                    ["assets/later.bin", "lost"],
                ]),
            );
            expect(res.status).toBe(503);
            expect(res.headers.get("retry-after")).toBe("5");
            expect(readFileSync(file("existing.bin"), "utf8")).toBe("kept");
            expect(existsSync(file("later.bin"))).toBe(false);
            expect(stagedFiles()).toEqual([]);
            const read = await s.json("/api/assets/read", { keys: ["assets/existing.bin"] });
            expect(read.status).toBe(200);
            expect(parseArchive(new Uint8Array(await read.arrayBuffer()))).toEqual([
                { name: "assets/existing.bin", data: Buffer.from("kept") },
            ]);
        } finally {
            release.resolve();
            await maintenance;
        }
    });

    it("stages incoming bytes and lets maintenance begin while the next record body is paused", async () => {
        const first = buildArchive([["assets/first.bin", "first"]]);
        const second = buildArchive([["assets/second.bin", "second"]]);
        const cut = second.length - 3;
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start(value) {
                controller = value;
            },
        });
        const pending = writeBatch(stream, first.length + second.length);
        controller.enqueue(first);
        controller.enqueue(second.subarray(0, cut));
        const release = deferred();
        let entered = false;
        let maintenance: Promise<unknown> | undefined;
        try {
            await waitFor(() => {
                const names = stagedFiles();
                return (
                    existsSync(file("first.bin")) &&
                    names.length === 1 &&
                    readFileSync(path.join(s.savePath, ".tmp", names[0])).toString() === "sec"
                );
            });
            expect(existsSync(file("second.bin"))).toBe(false);
            maintenance = s.context.snapshots.withMaintenance(async () => {
                entered = true;
                await release.promise;
            });
            await waitFor(() => entered);
            expect(readFileSync(file("first.bin"), "utf8")).toBe("first");
        } finally {
            release.resolve();
            if (entered) await maintenance;
            // Finish the body even on an assertion failure, so a gate regression cannot hang cleanup.
            controller.enqueue(second.subarray(cut));
            controller.close();
            await maintenance;
            await pending;
        }
        const res = await pending;
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, written: 2 });
        expect(readFileSync(file("second.bin"), "utf8")).toBe("second");
        expect(stagedFiles()).toEqual([]);
    });

    it("applies the global 100 MiB body limit to both batch routes without a large allocation", async () => {
        for (const route of ["write", "read"]) {
            const res = await s.request(`/api/assets/${route}`, {
                method: "POST",
                headers: { "content-length": String(100 * 1024 * 1024 + 1) },
                body: "x",
            });
            expect(res.status).toBe(413);
        }
        expect(stagedFiles()).toEqual([]);
    });

    it("keeps a batch of exactly the cap, and rejects the record past it with 400 after keeping the earlier writes", async () => {
        // A three-record cap; the production 2000 is the slow case below and the parser's own test.
        await s.close();
        s = await createResourceTestClient({ routeLimits: { assetBatchRecords: 3 } });
        const records: [string, string][] = [
            ["assets/one.bin", "one"],
            ["assets/two.bin", "two"],
            ["assets/three.bin", "three"],
        ];
        const full = await writeBatch(buildArchive(records));
        expect(full.status).toBe(200);
        expect(await full.json()).toEqual({ success: true, written: 3 });

        const again = records.map(([key, body]): [string, string] => [key, `${body} again`]);
        const res = await writeBatch(buildArchive([...again, ["assets/overflow.bin", "refused"]]));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Invalid asset batch" });
        for (const [key, body] of again) {
            expect(readFileSync(file(key.slice("assets/".length)), "utf8"), key).toBe(body);
        }
        expect(existsSync(file("overflow.bin"))).toBe(false);
        expect(stagedFiles()).toEqual([]);
    });

    it(
        "rejects record 2001 with 400 after keeping the first 2000 writes",
        { tags: ["slow"], timeout: 60_000 },
        async () => {
            const records: [string, string][] = Array.from({ length: 1999 }, () => ["assets/kept.bin", ""]);
            records.push(["assets/last.bin", "record 2000"], ["assets/overflow.bin", "refused"]);
            const res = await writeBatch(buildArchive(records));
            expect(res.status).toBe(400);
            expect(await res.json()).toEqual({ error: "Invalid asset batch" });
            expect(readFileSync(file("kept.bin"))).toEqual(Buffer.alloc(0));
            expect(readFileSync(file("last.bin"), "utf8")).toBe("record 2000");
            expect(existsSync(file("overflow.bin"))).toBe(false);
            expect(stagedFiles()).toEqual([]);
        },
    );

    it("reads stored bytes and empty missing/invalid/symlink/directory records in requested duplicate order", async () => {
        await write("assets/real.bin", "real bytes");
        await write("assets/other.bin", "other bytes");
        symlinkSync(file("real.bin"), file("link.bin"));
        mkdirSync(file("directory"));
        const keys = [
            "assets/other.bin",
            "assets/missing.bin",
            "nope/x",
            "assets/link.bin",
            "assets/directory",
            "assets/real.bin",
            "assets/other.bin",
        ];
        const res = await s.json("/api/assets/read", { keys });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toBe("application/octet-stream");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(parseArchive(new Uint8Array(await res.arrayBuffer()))).toEqual(
            keys.map((name, index) => ({
                name,
                data: Buffer.from(["other bytes", "", "", "", "", "real bytes", "other bytes"][index]),
            })),
        );
    });

    it("accepts 2000 read keys and refuses non-array, empty, over-cap, or non-string key lists", async () => {
        for (const keys of [undefined, "assets/a", [], Array(2001).fill("assets/a"), [42], [""], ["assets/a", null]]) {
            const res = await s.json("/api/assets/read", { keys });
            expect(res.status).toBe(400);
        }
        const res = await s.json("/api/assets/read", { keys: Array(2000).fill("nope/x") });
        expect(res.status).toBe(200);
        expect(parseArchive(new Uint8Array(await res.arrayBuffer()))).toEqual(
            Array.from({ length: 2000 }, () => ({ name: "nope/x", data: Buffer.alloc(0) })),
        );
    });
});

it.each(["single", "batch", "content bytes", "staged content", "missing check"])(
    "claims reused keys through %s for the sweep and the next scan",
    async (route) => {
        await s.close();
        vi.useFakeTimers({ toFake: ["performance"] });
        const clock = sweepClock();
        s = await createResourceTestClient({ assetLifecycle: clock.options });
        const bytes = Buffer.from("lease bytes");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const key = `assets/${hash}.png`;
        const target = seedSweepAsset(s, key, bytes.toString());
        await matureSweep(s, clock);
        if (route === "single") expect((await write(key, bytes.toString())).status).toBe(200);
        if (route === "batch") expect((await writeBatch(buildArchive([[key, bytes]]))).status).toBe(200);
        if (route === "content bytes")
            expect(await writeContentAsset(s.savePath, s.context.snapshots, bytes, new AbortController().signal)).toBe(
                key,
            );
        if (route === "staged content") {
            const staged = path.join(s.savePath, ".tmp", "content.png");
            await fs.writeFile(staged, bytes);
            expect(
                await publishStagedContentAsset(
                    s.savePath,
                    s.context.snapshots,
                    staged,
                    hash,
                    new AbortController().signal,
                ),
            ).toBe(key);
        }
        if (route === "missing check")
            expect(await (await s.json("/api/assets/missing", { names: [key] })).json()).toEqual({ missing: [] });
        // Remove youth as an alternative explanation: only the claim protects these bytes.
        await fs.utimes(target, 1, 1);
        expect(await s.context.assetLifecycle.sweep({ dryRun: false })).toMatchObject({
            deleted: [],
            skipped: [{ key, reason: "leased" }],
        });
        expect((await s.context.assetLifecycle.scan()).unreferenced.count).toBe(0);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect((await s.context.assetLifecycle.scan()).unreferenced.count).toBe(1);
        expect(await fs.readFile(target)).toEqual(bytes);
    },
);

it.each(["single", "batch", "content bytes", "staged content"])(
    "publishes %s after a sweep holding the key lock deletes the old file",
    async (route) => {
        await s.close();
        const clock = sweepClock();
        s = await createResourceTestClient({ assetLifecycle: clock.options });
        const bytes = Buffer.from("republished bytes");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const key = `assets/${hash}.png`;
        const target = seedSweepAsset(s, key, bytes.toString());
        await matureSweep(s, clock);
        const staged = path.join(s.savePath, ".tmp", "reimport.png");
        await fs.writeFile(staged, bytes);
        let publish: Promise<unknown> | undefined;
        const deleted = deferred();
        const unlink = syncFs.unlinkSync;
        vi.spyOn(syncFs, "unlinkSync").mockImplementation((file) => {
            if (String(file) === target) {
                // The synchronous turn owns this key. Start the claim before unlink, without yielding.
                publish =
                    route === "single"
                        ? write(key, bytes.toString())
                        : route === "batch"
                          ? writeBatch(buildArchive([[key, bytes]]))
                          : route === "content bytes"
                            ? writeContentAsset(s.savePath, s.context.snapshots, bytes, new AbortController().signal)
                            : publishStagedContentAsset(
                                  s.savePath,
                                  s.context.snapshots,
                                  staged,
                                  hash,
                                  new AbortController().signal,
                              );
                unlink(file);
                expect(syncFs.existsSync(target)).toBe(false);
                deleted.resolve();
            } else unlink(file);
        });
        syncBuiltinESMExports();
        const result = await s.context.assetLifecycle.sweep({ dryRun: false });
        expect(result.deleted).toEqual([key]);
        await deleted.promise;
        const answer = await publish;
        if (answer instanceof Response) expect(answer.status).toBe(200);
        else expect(answer).toBe(key);
        expect(await fs.readFile(target)).toEqual(bytes);
    },
);

it.each(["content bytes", "staged content"])(
    "defers %s reuse until a deletion releases the shared key lock",
    async (route) => {
        const bytes = Buffer.from("locked import");
        const hash = createHash("sha256").update(bytes).digest("hex");
        const key = `assets/${hash}.png`;
        const target = seedSweepAsset(s, key, bytes.toString());
        const staged = path.join(s.savePath, ".tmp", "locked.png");
        await fs.writeFile(staged, bytes);
        const entered = deferred(),
            release = deferred();
        const holding = withAssetLocks([target], async () => {
            entered.resolve();
            await release.promise;
        });
        await entered.promise;
        const open = vi.spyOn(fs, "open");
        const publish =
            route === "content bytes"
                ? writeContentAsset(s.savePath, s.context.snapshots, bytes, new AbortController().signal)
                : publishStagedContentAsset(
                      s.savePath,
                      s.context.snapshots,
                      staged,
                      hash,
                      new AbortController().signal,
                  );
        try {
            // Both APIs enter claim synchronously; verification must not start outside the occupied lock.
            expect(open.mock.calls.filter(([file]) => String(file) === target)).toEqual([]);
            syncFs.unlinkSync(target);
            release.resolve();
            expect(await publish).toBe(key);
            expect(await fs.readFile(target)).toEqual(bytes);
        } finally {
            release.resolve();
            await holding;
            await publish;
        }
    },
);
