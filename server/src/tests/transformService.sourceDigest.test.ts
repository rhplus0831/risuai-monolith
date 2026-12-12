// @vitest-environment node
import { createHash } from "node:crypto";
import { gunzipSync, type CompressCallback, type InputType, type ZlibOptions } from "node:zlib";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    TransformContinueRequest,
    TransformRequest,
    TransformResponse,
    TransformTarget,
} from "../../../shared/transform.ts";
import { createTransformService } from "../prompt/transform.ts";
import { createAuthStore } from "../routes/auth.ts";
import { registerTransformRoutes } from "../routes/transform.ts";
import type { AppEnv } from "../types.ts";
import { harness, type Harness } from "./transformServiceHarness.ts";

const { byteLimit, compression } = vi.hoisted(() => ({
    byteLimit: 48 * 1024,
    compression: { hold: undefined as ((callback: CompressCallback, finish: () => void) => void) | undefined },
}));
vi.mock("../../../shared/transform.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../shared/transform.ts")>()),
    MAX_TRANSFORM_REQUEST_TEXT_BYTES: byteLimit,
}));
vi.mock("node:zlib", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:zlib")>();
    return {
        ...actual,
        default: {
            ...actual,
            gzip(input: InputType, options: ZlibOptions, callback: CompressCallback) {
                const finish = () => actual.gzip(input, options, callback);
                if (compression.hold) compression.hold(callback, finish);
                else finish();
            },
        },
    };
});

let current: Harness | null = null;
const open = () => (current = harness());
function openBackground() {
    const h = open();
    h.setHold(false);
    const kind = h.kinds.get("characters")!;
    const stored = h.store.get(kind, "a")!;
    h.store.put(
        kind,
        "a",
        {
            ...(stored.data as object),
            customscript: [{ comment: "", in: "X", out: "Y", type: "editdisplay", flag: "g" }],
        },
        stored.revision,
    );
    return h;
}
beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    current?.dispose();
    current = null;
    compression.hold = undefined;
});
const signal = () => new AbortController().signal;
const keyOf = (response: TransformResponse) => {
    const result = response.results[0];
    if (!result.ok) throw new Error(result.error);
    return result.key;
};
const okText = (response: TransformResponse) =>
    response.results.map((result) => (result.ok ? `${result.id}=${result.text}` : `${result.id}!${result.error}`));

function routeFixture(onTestFinished: (close: () => Promise<void>) => void) {
    const h = open();
    h.setHold(false);
    const service = createTransformService(h.deps);
    onTestFinished(() => service.close());
    const app = new Hono<AppEnv>();
    const errors = vi.fn<(error: Error) => void>();
    app.onError((error, c) => {
        errors(error);
        return c.text("Internal Server Error", 500);
    });
    registerTransformRoutes(app, {
        transforms: service,
        store: h.store,
        auth: createAuthStore(h.dir, { bypass: true }),
        limiter: async (_c, next) => next(),
        assertRunning: () => {},
    });
    const send = async (
        path: string,
        body: TransformRequest | TransformContinueRequest,
        encoding = "identity",
    ): Promise<Response> =>
        app.request(path, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-resource-epoch": h.store.epoch(),
                "accept-encoding": encoding,
            },
            body: JSON.stringify(body),
        });
    return {
        h,
        service,
        errors,
        render: (body: TransformRequest, encoding?: string) => send("/api/transform", body, encoding),
        resume: (body: TransformContinueRequest, encoding?: string) => send("/api/transform/continue", body, encoding),
    };
}

const retryableRefusal = (id: string) => ({
    id,
    ok: false,
    error: "The render's texts are over the limit of one request",
});

async function boundedAnswer(response: Response): Promise<TransformResponse> {
    expect(response.status).toBe(200);
    const wire = await response.text();
    expect.soft(Buffer.byteLength(wire)).toBeLessThanOrEqual(byteLimit);
    return JSON.parse(wire) as TransformResponse;
}

describe("source digest cache probes", () => {
    it("confirms a background digest with the source-bearing entry's key without running Lua or regex again", async () => {
        const h = openBackground();
        const service = createTransformService(h.deps);
        const source = "<div>배경 🙂</div>";
        const background = { id: "background", kind: "background", sourceId: "a", chatIndex: -1 } as const;
        const request = h.request("unused", { mode: "editdisplay", targets: [{ ...background, source }] });
        try {
            const first = await service.transform(request, signal());
            expect(okText(first)).toEqual(["background=<div>배경 🙂</div>!"]);
            expect(h.counts.lua).toBeGreaterThan(0);
            expect(h.counts.regex).toBeGreaterThan(0);
            const stages = { ...h.counts };
            const knownKey = keyOf(first);
            expect(
                await service.transform(
                    {
                        ...request,
                        targets: [
                            {
                                ...background,
                                sourceDigest: createHash("sha256").update(source, "utf8").digest("hex"),
                                knownKey,
                            },
                        ],
                    },
                    signal(),
                ),
            ).toEqual({ results: [], same: [{ id: "background", key: knownKey }] });
            expect(h.counts).toEqual(stages);
            expect(service.stats()).toMatchObject({ cached: 1, snapshots: 0 });
        } finally {
            await service.close();
        }
    });

    it("requests a cold background digest's source without running Lua or regex or caching a result", async () => {
        const h = openBackground();
        const service = createTransformService(h.deps);
        const request = h.request("unused", {
            mode: "editdisplay",
            targets: [
                {
                    id: "background",
                    kind: "background",
                    sourceId: "a",
                    chatIndex: -1,
                    sourceDigest: createHash("sha256").update("<div>배경 🙂</div>", "utf8").digest("hex"),
                    knownKey: "a".repeat(64),
                },
            ],
        });
        try {
            // Cover a cold scope load and the subsequent memoized probe, neither of which has source.
            for (let attempt = 0; attempt < 2; attempt++) {
                expect(await service.transform(request, signal())).toEqual({
                    results: [],
                    needSource: [{ id: "background" }],
                });
                expect(h.counts).toEqual({ lua: 0, regex: 0 });
                expect(service.stats()).toMatchObject({ cached: 0, snapshots: 0 });
            }
        } finally {
            await service.close();
        }
    });

    it("answers message source digests with the source's same key or a full cached variant", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const source = "{{role}} 한글🙂\nprepared";
        const request = h.request("unused", {
            targets: ["user", "char"].map((chatRole) => ({
                id: chatRole,
                kind: "message",
                sourceId: "a",
                messageId: "m0",
                chatIndex: 0,
                source,
                cbsConditions: { chatRole },
            })),
        });
        try {
            const first = await service.transform(request, signal());
            expect(okText(first)).toEqual(["user=user 한글🙂\nprepared!", "char=char 한글🙂\nprepared!"]);
            const knownKey = keyOf(first);
            const stages = { ...h.counts };
            const probe = await service.transform(
                {
                    ...request,
                    targets: request.targets.map(({ source: _source, ...target }) => ({
                        ...target,
                        sourceDigest: createHash("sha256").update(source, "utf8").digest("hex"),
                        knownKey,
                    })),
                },
                signal(),
            );
            expect(probe).toEqual({
                results: [{ ...first.results[1], cached: true }],
                same: [{ id: "user", key: knownKey }],
            });
            expect(h.counts).toEqual(stages);
        } finally {
            await service.close();
        }
    });

    it("answers cold message digests only in needSource while a source-bearing sibling runs and resumes", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const digest = {
            id: "missing",
            kind: "message" as const,
            sourceId: "a",
            messageId: "m0",
            chatIndex: 0,
            sourceDigest: createHash("sha256").update("Xmissing", "utf8").digest("hex"),
            knownKey: "a".repeat(64),
        };
        const request = h.request("unused", { targets: [digest] });
        try {
            // Exercise both a cold load and the subsequent cache probe without uploading source.
            for (let attempt = 0; attempt < 2; attempt++) {
                expect(await service.transform(request, signal())).toEqual({
                    results: [],
                    needSource: [{ id: "missing" }],
                });
                expect(h.counts).toEqual({ lua: 0, regex: 0 });
                expect(service.stats()).toMatchObject({ cached: 0, snapshots: 0 });
            }
            const mixed = await service.transform(
                { ...request, handlers: "display-plugin", targets: [digest, h.request("fresh").targets[0]] },
                signal(),
            );
            expect(mixed).toEqual({
                results: [],
                needSource: [{ id: "missing" }],
                pending: [{ id: "fresh", text: "Xfresh" }],
                snapshotId: expect.any(String),
            });
            const resumed = await service.resume(
                { clientId: "tab", snapshotId: mixed.snapshotId!, texts: [{ id: "fresh", text: "Xfresh+plugin" }] },
                signal(),
            );
            expect(resumed).not.toHaveProperty("needSource");
            expect(okText(resumed)).toEqual(["fresh=Xfresh+plugin!"]);
            expect(h.counts).toEqual({ lua: 0, regex: 1 });
            expect(service.stats()).toMatchObject({ cached: 1, snapshots: 0 });
        } finally {
            await service.close();
        }
    });

    it("serializes each delivered text once across the two HTTP answers", async ({ onTestFinished }) => {
        const { h, render, resume } = routeFixture(onTestFinished);
        const request = h.request("row", { handlers: "plugin" }, "render-marker");
        const stringify = vi.spyOn(JSON, "stringify");
        const first = await boundedAnswer(await render(request));
        if (!first.snapshotId || !first.pending) throw new Error("Missing continuation");
        const second = await boundedAnswer(
            await resume({
                clientId: request.clientId,
                snapshotId: first.snapshotId,
                texts: [{ id: "row", text: "continue-marker" }],
            }),
        );
        const encoded = stringify.mock.results.map(({ value }) => value as string);
        stringify.mockRestore();
        expect(first.pending).toEqual([{ id: "row", text: "render-marker" }]);
        expect(second.results).toMatchObject([{ id: "row", text: "continue-marker!" }]);
        expect.soft(encoded.filter((text) => text?.includes('"text":"render-marker"'))).toHaveLength(1);
        expect.soft(encoded.filter((text) => text?.includes('"text":"continue-marker!"'))).toHaveLength(1);
    });

    it("bounds the serialized text of repeated stale-key digest hits without rendering again", async ({
        onTestFinished,
    }) => {
        const { h, render } = routeFixture(onTestFinished);
        const source = "\\".repeat(4 * 1024);
        const identity = { kind: "message", sourceId: "a", messageId: "m0", chatIndex: 0 } as const;
        const request = h.request("unused", { targets: [{ id: "warm", ...identity, source }] });
        expect((await boundedAnswer(await render(request))).results).toMatchObject([{ ok: true, text: source + "!" }]);
        const sourceDigest = createHash("sha256").update(source).digest("hex");
        const targets = Array.from({ length: 8 }, (_, i) => ({
            ...identity,
            id: `hit-${i}`,
            sourceDigest,
            knownKey: "0".repeat(64),
        }));
        const stages = { ...h.counts };
        const { results, needSource } = await boundedAnswer(await render({ ...request, targets }));
        expect(needSource).toBeUndefined();
        expect(results.map(({ id }) => id)).toEqual(targets.map(({ id }) => id));
        expect(results[0]).toMatchObject({ ok: true, cached: true, text: source + "!" });
        expect(results.filter(({ ok }) => !ok)).toContainEqual(retryableRefusal("hit-7"));
        expect(h.counts).toEqual(stages);
    });

    it("shares the response budget between cached results and pending texts and resumes only the delivered targets", async ({
        onTestFinished,
    }) => {
        const { h, render, resume } = routeFixture(onTestFinished);
        const source = "\\".repeat(4 * 1024);
        const identity = { kind: "message", sourceId: "a", messageId: "m0", chatIndex: 0 } as const;
        const request = h.request("unused", {
            handlers: "plugin",
            targets: [{ id: "warm", ...identity, source }],
        });
        const warm = await boundedAnswer(await render(request));
        if (!warm.snapshotId || !warm.pending) throw new Error("Missing warm-up continuation");
        await boundedAnswer(
            await resume({ clientId: request.clientId, snapshotId: warm.snapshotId, texts: warm.pending }),
        );
        const sourceDigest = createHash("sha256").update(source).digest("hex");
        const hits = ["hit-a", "hit-b", "hit-c"].map((id) => ({
            ...identity,
            id,
            sourceDigest,
            knownKey: "0".repeat(64),
        }));
        const pending = ["pending-a", "pending-b", "pending-c"].map((id): TransformTarget => ({
            id,
            kind: "text",
            sourceId: "a",
            chatIndex: -1,
            source: id + source,
        }));
        const mixed = await boundedAnswer(await render({ ...request, targets: [...hits, ...pending] }));
        expect(mixed.results.filter((entry) => entry.ok && entry.cached).map(({ id }) => id)).toEqual(
            hits.map(({ id }) => id),
        );
        expect(mixed.results.filter(({ ok }) => !ok)).toEqual([retryableRefusal("pending-c")]);
        if (!mixed.snapshotId || !mixed.pending) throw new Error("Missing mixed continuation");
        expect(mixed.pending.map(({ id }) => id)).toEqual(["pending-a", "pending-b"]);
        const answer = await boundedAnswer(
            await resume({ clientId: request.clientId, snapshotId: mixed.snapshotId, texts: mixed.pending }),
        );
        expect(answer.results.map(({ id, ok }) => [id, ok])).toEqual([
            ["pending-a", true],
            ["pending-b", true],
        ]);
    });

    it("bounds escaped texts in continuation responses", async ({ onTestFinished }) => {
        const { h, render, resume } = routeFixture(onTestFinished);
        const request = h.request("unused", {
            handlers: "plugin",
            targets: ["a", "b"].map((id) => h.request(id).targets[0]),
        });
        const first = await boundedAnswer(await render(request));
        if (!first.snapshotId || !first.pending) throw new Error("Missing continuation");
        const text = "\\".repeat(14 * 1024);
        const result = await boundedAnswer(
            await resume({
                clientId: request.clientId,
                snapshotId: first.snapshotId,
                texts: first.pending.map(({ id }) => ({ id, text })),
            }),
        );
        expect(result.results[0]).toMatchObject({ id: "a", ok: true, text: text + "!" });
        expect(result.results.filter(({ ok }) => !ok)).toEqual([retryableRefusal("b")]);
    });

    it("holds admission until a cached digest answer finishes gzip compression", async ({ onTestFinished }) => {
        const { h, service, render } = routeFixture(onTestFinished);
        const source = "x".repeat(34 * 1024);
        const target = { id: "hit", kind: "message", sourceId: "a", messageId: "m0", chatIndex: 0 } as const;
        const request = h.request("unused", { targets: [{ ...target, source }] });
        await boundedAnswer(await render(request));
        const sourceDigest = createHash("sha256").update(source).digest("hex");
        const entered = new Promise<() => void>((resolve) => {
            compression.hold = (_callback, finish) => resolve(finish);
        });
        const pending = render(
            { ...request, targets: [{ ...target, sourceDigest, knownKey: "0".repeat(64) }] },
            "gzip",
        );
        const finish = await Promise.race([entered, pending]);
        if (typeof finish !== "function") throw new Error(`Gzip was not started: ${finish.status}`);
        try {
            expect.soft(service.stats().active).toBe(1);
        } finally {
            finish();
        }
        const response = await pending;
        expect(response.status).toBe(200);
        expect(response.headers.get("content-encoding")).toBe("gzip");
        const decoded: unknown = JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8"));
        expect(decoded).toMatchObject({ results: [{ id: "hit", ok: true, cached: true, text: source + "!" }] });
        expect(service.stats().active).toBe(0);
    });

    it("holds admission during gzip and releases it and an undelivered snapshot on compression failure", async ({
        onTestFinished,
    }) => {
        const { h, service, errors, render } = routeFixture(onTestFinished);
        const request = h.request("gzip", { handlers: "plugin" }, "x".repeat(34 * 1024));
        const entered = new Promise<CompressCallback>((resolve) => {
            compression.hold = resolve;
        });
        const pending = render(request, "gzip");
        const compress = await Promise.race([entered, pending]);
        if (typeof compress !== "function") throw new Error(`Gzip was not started: ${compress.status}`);
        const failure = new Error("gzip failed");
        try {
            expect.soft(service.stats()).toMatchObject({ active: 1, snapshots: 1 });
        } finally {
            compress(failure, Buffer.alloc(0));
        }
        expect((await pending).status).toBe(500);
        expect(errors).toHaveBeenCalledWith(failure);
        expect.soft(service.stats()).toMatchObject({ active: 0, snapshots: 0 });
        expect((await render(h.request("next"))).status).toBe(200);
    });
});
