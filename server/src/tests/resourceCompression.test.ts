// @vitest-environment node
import zlib from "node:zlib";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResourceBatchResult, ResourceRevisionListing } from "../../../shared/resources.ts";
import type { ResourceKind } from "../data/kinds.ts";
import { COMPRESS_MIN_BYTES, compressedJson, pickEncoding } from "../http/compressedJson.ts";
import { createResourceTestClient, type ResourceTestClient } from "./testSupport.ts";

const servers: ResourceTestClient[] = [];

beforeAll(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
});
afterAll(() => {
    vi.restoreAllMocks();
});
afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
});

const docs: ResourceKind = { name: "docs", schemaVersion: 1, normalize: (input) => input };

/** A server holding one `docs` record whose JSON is well over the compression threshold. */
async function serverWithLargeDoc() {
    const s = await createResourceTestClient({ resourceKinds: [docs], epochKind: "docs" });
    servers.push(s);
    const created = await s.put("docs", "big", { baseRevision: null, data: { text: "x".repeat(COMPRESS_MIN_BYTES) } });
    expect(created.status).toBe(200);
    return s;
}

// Vary HeadersInit across reads and writes so dropping Headers or pairs in the test client breaks
// actual compression negotiation alongside the default request headers.
const reads: { label: string; send: (s: ResourceTestClient, encoding?: string) => Promise<Response> }[] = [
    {
        label: "GET /api/resources",
        send: (s, encoding) =>
            s.request("/api/resources?kinds=docs", { headers: new Headers(acceptHeaders(encoding)) }),
    },
    {
        label: "POST /api/resources/read",
        send: (s, encoding) =>
            s.json(
                "/api/resources/read",
                { refs: [{ kind: "docs", id: "big" }] },
                { headers: acceptHeaders(encoding) },
            ),
    },
    {
        label: "GET /api/resources/:kind",
        send: (s, encoding) => s.request("/api/resources/docs", { headers: Object.entries(acceptHeaders(encoding)) }),
    },
    {
        label: "GET /api/resources/:kind/:id",
        send: (s, encoding) => s.request("/api/resources/docs/big", { headers: acceptHeaders(encoding) }),
    },
];

function acceptHeaders(encoding: string | undefined): Record<string, string> {
    return encoding === undefined ? {} : { "accept-encoding": encoding };
}

function decode(encoding: string | null, bytes: Buffer): unknown {
    const text =
        encoding === "zstd" ? zlib.zstdDecompressSync(bytes) : encoding === "gzip" ? zlib.gunzipSync(bytes) : bytes;
    return JSON.parse(text.toString("utf8"));
}

describe("pickEncoding", () => {
    it.each([
        [undefined, null],
        ["", null],
        ["gzip, deflate, br, zstd", "zstd"],
        ["gzip, deflate, br", "gzip"],
        ["ZSTD", "zstd"],
        ["br, deflate", null],
        ["identity", null],
        ["zstd;q=0, gzip", "gzip"],
        ["gzip;q=1, zstd;q=0.5", "gzip"],
        ["zstd;q=0.5, gzip;q=0.5", null],
        ["gzip ; q = 0.8, identity ; q = 0.5", "gzip"],
        ["gzip;q=0, zstd;q=0, identity;q=0", null],
        ["gzip;q=0, gzip", null],
        ["*", "zstd"],
        ["*;q=1, zstd;q=0", "gzip"],
        ["identity;q=0, *;q=1", "zstd"],
        ["*;q=0", null],
        ["gzip;q=abc", null],
        ["identity;q=1, gzip;q=0.1", null],
        ["gzip;q", null],
        ["gzip;q=", null],
        ["gzip;q=2", null],
        ["gzip;q=-0.5, identity;q=0", null],
        ["identity;q=0.1, gzip;q=0.5", "gzip"],
        ["*;q=0.5", "zstd"],
    ])("%j picks %j", (header, expected) => {
        expect(pickEncoding(header)).toBe(expected);
    });
});

describe("resource read compression", () => {
    it("GET /api/resources/revisions negotiates compression without changing the listing", async () => {
        const s = await createResourceTestClient({ resourceKinds: [docs], epochKind: "docs" });
        servers.push(s);
        const ops = Array.from({ length: Math.ceil(COMPRESS_MIN_BYTES / 40) }, (_, index) => ({
            kind: "docs",
            id: `doc-${index}`,
            baseRevision: null,
            data: { text: "not in the listing" },
        }));
        const batch = await s.batch(ops);
        expect(batch.status).toBe(200);
        const { results } = (await batch.json()) as ResourceBatchResult;
        expect(results).toHaveLength(ops.length);
        const resources = ops.map(({ kind, id }, index) => ({ kind, id, revision: results[index].revision }));
        const expected = { epoch: s.epoch, resources, chats: [], chatOrders: [] };
        expect(Buffer.byteLength(JSON.stringify(expected))).toBeGreaterThan(COMPRESS_MIN_BYTES);
        for (const [accept, encoding] of [
            ["identity", null],
            ["gzip, zstd", "zstd"],
            ["zstd;q=0, gzip", "gzip"],
        ] as const) {
            const response = await s.request("/api/resources/revisions", { headers: acceptHeaders(accept) });
            expect(response.status).toBe(200);
            expect(response.headers.get("content-encoding")).toBe(encoding);
            expect(response.headers.get("vary")).toContain("Accept-Encoding");
            const listing = decode(encoding, Buffer.from(await response.arrayBuffer())) as typeof expected;
            expect({ ...listing, resources: [...listing.resources].sort((a, b) => a.id.localeCompare(b.id)) }).toEqual({
                ...expected,
                resources: [...resources].sort((a, b) => a.id.localeCompare(b.id)),
            });
        }
    });

    it.each(reads)("$label answers zstd, gzip, and identity with the same JSON", async ({ send }) => {
        const s = await serverWithLargeDoc();
        const plain = await send(s);
        expect(plain.status).toBe(200);
        expect(plain.headers.get("content-encoding")).toBeNull();
        expect(plain.headers.get("vary")).toContain("Accept-Encoding");
        const expected = await plain.json();

        for (const [header, encoding] of [
            ["gzip, deflate, br, zstd", "zstd"],
            ["gzip, deflate, br", "gzip"],
        ] as const) {
            const res = await send(s, header);
            expect(res.status, header).toBe(200);
            expect(res.headers.get("content-encoding"), header).toBe(encoding);
            expect(res.headers.get("content-type"), header).toBe("application/json");
            expect(res.headers.get("vary"), header).toContain("Accept-Encoding");
            expect(res.headers.get("cache-control"), header).toBe("no-store");
            expect(res.headers.get("ratelimit-limit"), header).not.toBeNull();
            const bytes = Buffer.from(await res.arrayBuffer());
            expect(Number(res.headers.get("content-length")), header).toBe(bytes.byteLength);
            expect(bytes.byteLength, header).toBeLessThan(COMPRESS_MIN_BYTES / 4);
            expect(decode(encoding, bytes), header).toEqual(expected);
        }
    });

    it("sends a body under the threshold uncompressed, still varying on Accept-Encoding", async () => {
        const s = await createResourceTestClient({ resourceKinds: [docs], epochKind: "docs" });
        servers.push(s);
        await s.put("docs", "small", { baseRevision: null, data: { text: "short" } });
        const res = await s.request("/api/resources/docs/small", { headers: { "accept-encoding": "zstd, gzip" } });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-encoding")).toBeNull();
        expect(res.headers.get("vary")).toContain("Accept-Encoding");
        expect(((await res.json()) as { data: unknown }).data).toEqual({ text: "short" });
    });

    it("leaves error answers as they were", async () => {
        const s = await serverWithLargeDoc();
        const missing = await s.request("/api/resources/docs/absent", { headers: { "accept-encoding": "zstd" } });
        expect(missing.status).toBe(404);
        expect(missing.headers.get("content-encoding")).toBeNull();
        expect(missing.headers.get("vary")).toBeNull();
        expect(await missing.json()).toEqual({ error: "Resource not found", epoch: s.epoch });

        const empty = await s.json("/api/resources/read", { refs: [] }, { headers: { "accept-encoding": "zstd" } });
        expect(empty.status).toBe(400);
        expect(empty.headers.get("content-encoding")).toBeNull();
        expect(empty.headers.get("vary")).toBeNull();
    });
});

describe("write and job-list compression", () => {
    it.each(["PUT /api/resources/docs/big", "POST /api/resources/batch"])(
        "%s negotiates large acknowledgements without changing their JSON",
        async (route) => {
            const s = await createResourceTestClient({ resourceKinds: [docs], epochKind: "docs" });
            servers.push(s);
            const data = { text: route.startsWith("PUT") ? "한".repeat(COMPRESS_MIN_BYTES) : "batch data" };
            const ids = route.startsWith("PUT")
                ? ["big"]
                : Array.from({ length: Math.ceil(COMPRESS_MIN_BYTES / 64) }, (_, i) => `doc-${i}`);
            const revisions = new Map<string, string>();
            for (const [accept, encoding] of [
                ["gzip, zstd", "zstd"],
                ["zstd;q=0, gzip", "gzip"],
                ["identity", null],
            ] as const) {
                const ops = ids.map((id) => ({
                    kind: "docs",
                    id,
                    baseRevision: revisions.get(id) ?? null,
                    data,
                }));
                const response = route.startsWith("PUT")
                    ? await s.json(
                          "/api/resources/docs/big",
                          { baseRevision: ops[0].baseRevision, data },
                          { method: "PUT", headers: new Headers(acceptHeaders(accept)) },
                      )
                    : await s.json("/api/resources/batch", { ops }, { headers: [["accept-encoding", accept]] });
                const listing = (await (await s.request("/api/resources/revisions")).json()) as ResourceRevisionListing;
                for (const row of listing.resources) revisions.set(row.id, row.revision);
                const expected = route.startsWith("PUT")
                    ? { epoch: s.epoch, revision: revisions.get("big"), data }
                    : {
                          epoch: s.epoch,
                          chats: [],
                          chatOrders: [],
                          results: ids.map((id) => ({
                              kind: "docs",
                              id,
                              revision: revisions.get(id),
                          })),
                      };
                expect(Buffer.byteLength(JSON.stringify(expected))).toBeGreaterThan(COMPRESS_MIN_BYTES);
                expect(response.status).toBe(200);
                expect(response.headers.get("content-encoding")).toBe(encoding);
                expect(response.headers.get("vary")).toContain("Accept-Encoding");
                expect(decode(encoding, Buffer.from(await response.arrayBuffer()))).toEqual(expected);
            }
        },
    );

    it("GET /api/request-history/jobs negotiates a large page without changing its rows", async () => {
        const s = await createResourceTestClient();
        servers.push(s);
        const items = Array.from({ length: 40 }, (_, i) => ({
            id: `job-${i}`,
            kind: "send",
            chaId: "c".repeat(1024),
            chatId: "k",
            startedAt: 1000 + i,
            endedAt: null,
            status: "running",
            errorStage: null,
            reason: null,
            timing: null,
            requests: 0,
        }));
        for (const item of items) s.context.requestHistory.beginJob(item);
        const expected = { items: [...items].reverse(), next: null };
        expect(Buffer.byteLength(JSON.stringify(expected))).toBeGreaterThan(COMPRESS_MIN_BYTES);
        for (const [accept, encoding] of [
            ["gzip, zstd", "zstd"],
            ["zstd;q=0, gzip", "gzip"],
            ["identity", null],
        ] as const) {
            const response = await s.request("/api/request-history/jobs", { headers: acceptHeaders(accept) });
            expect(response.status).toBe(200);
            expect(response.headers.get("content-encoding")).toBe(encoding);
            expect(response.headers.get("vary")).toContain("Accept-Encoding");
            expect(decode(encoding, Buffer.from(await response.arrayBuffer()))).toEqual(expected);
        }
    });
});

describe("compressedJson threshold", () => {
    const app = new Hono();
    app.get("/:units", (c) => compressedJson(c, { text: "한".repeat(Number(c.req.param("units"))) }));
    app.post("/accepted/:units", (c) => compressedJson(c, { text: "x".repeat(Number(c.req.param("units"))) }, 202));

    it("counts UTF-8 bytes, not UTF-16 code units", async () => {
        // `{"text":"…"}` adds 11 bytes; each 한 is 3 UTF-8 bytes and 1 code unit.
        const under = Math.floor((COMPRESS_MIN_BYTES - 11) / 3) - 1;
        const over = Math.ceil((COMPRESS_MIN_BYTES - 11) / 3);
        expect(over).toBeLessThan(COMPRESS_MIN_BYTES);

        const small = await app.request(`/${under}`, { headers: { "accept-encoding": "gzip" } });
        expect(small.headers.get("content-encoding")).toBeNull();

        const large = await app.request(`/${over}`, { headers: { "accept-encoding": "gzip" } });
        expect(large.headers.get("content-encoding")).toBe("gzip");
        expect(decode("gzip", Buffer.from(await large.arrayBuffer()))).toEqual({ text: "한".repeat(over) });
    });

    it("preserves HTTP 202 for both uncompressed and compressed JSON bodies", async () => {
        const small = await app.request("/accepted/10", {
            method: "POST",
            headers: { "accept-encoding": "zstd, gzip" },
        });
        expect(small.status).toBe(202);
        expect(small.headers.get("content-encoding")).toBeNull();
        expect(small.headers.get("vary")).toContain("Accept-Encoding");
        expect(await small.json()).toEqual({ text: "x".repeat(10) });

        for (const [accept, encoding] of [
            ["zstd, gzip", "zstd"],
            ["gzip", "gzip"],
            ["identity", null],
        ] as const) {
            const res = await app.request(`/accepted/${COMPRESS_MIN_BYTES}`, {
                method: "POST",
                headers: { "accept-encoding": accept },
            });
            expect(res.status, accept).toBe(202);
            expect(res.headers.get("content-encoding"), accept).toBe(encoding);
            expect(res.headers.get("vary"), accept).toContain("Accept-Encoding");
            expect(decode(encoding, Buffer.from(await res.arrayBuffer())), accept).toEqual({
                text: "x".repeat(COMPRESS_MIN_BYTES),
            });
        }
    });
});

it("POST /api/assets/missing compresses a large missing list and preserves no-store", async () => {
    const s = await createResourceTestClient();
    servers.push(s);
    const names = Array.from({ length: 512 }, (_, i) => `assets/${i.toString(16).padStart(64, "0")}.png`);
    const expected = { missing: names };
    expect(Buffer.byteLength(JSON.stringify(expected))).toBeGreaterThan(COMPRESS_MIN_BYTES);
    for (const [accept, encoding] of [
        ["identity", null],
        ["gzip, zstd", "zstd"],
        ["gzip", "gzip"],
    ] as const) {
        const response = await s.json("/api/assets/missing", { names }, { headers: acceptHeaders(accept) });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-encoding")).toBe(encoding);
        expect(response.headers.get("vary")).toContain("Accept-Encoding");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(decode(encoding, Buffer.from(await response.arrayBuffer()))).toEqual(expected);
    }
});
