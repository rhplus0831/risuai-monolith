import fc from "fast-check";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { InlayResource } from "../../../../../shared/resources.ts";
import { ASSET_LEASE_MS } from "../../../../../shared/assetLifecycle.ts";
import { deferred, FakeResourceServer } from "../../../storage/tests/fakeResourceServer";
import { warmModules } from "../../../storage/tests/mutationStoresHarness";
import { SECTION_KIND } from "../../../../../shared/sections.ts";
import crc32 from "crc/crc32";
import * as fflate from "fflate";
import type { InlayAsset } from "../inlays";

// Inlays over the server: metadata in the `inlays` resource, media bytes as content-addressed
// assets. The fake resource server stands in for the routes; the `assetClient` mock is an in-memory
// asset store; `/api/read` HEAD answers from it for `verifyInlay`.

const { server, assets } = vi.hoisted(() => ({
    server: { current: null as any },
    assets: new Map<string, Uint8Array>(),
}));

vi.mock("../../../storage/serverAuth", () => ({
    authFetch: async (path: string, init: RequestInit = {}) => {
        if (path === "/api/read" && init.method === "HEAD") {
            const key = Buffer.from(new Headers(init.headers).get("file-path")!, "hex").toString("utf-8");
            const bytes = assets.get(key);
            return new Response(null, {
                status: 200,
                headers: bytes ? { "content-length": String(bytes.byteLength) } : {},
            });
        }
        return server.current.fetch(path, init);
    },
}));

vi.mock("../../../storage/assetClient", async () =>
    (await import("../../../storage/tests/assetClientMock")).createAssetClientMock({
        missingAssets: vi.fn(async (names: readonly string[]) => new Set(names.filter((name) => !assets.has(name)))),
        writeAsset: vi.fn(async (key: string, value: Uint8Array) => {
            assets.set(key, new Uint8Array(value));
        }),
        readAsset: vi.fn(async (key: string) => {
            const bytes = assets.get(key);
            return bytes ? Buffer.from(bytes) : null;
        }),
    }),
);

vi.mock("uuid", () => ({ v4: vi.fn(() => "test-uuid-1234") }));
vi.mock(import("src/ts/media"), async () => ({ getImageType: (await import("src/ts/media/imageType")).getImageType }));
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));
vi.mock(import("src/ts/util"), () => ({ asBuffer: (arr: Uint8Array) => arr }) as typeof import("src/ts/util"));

// happy-dom canvas getContext returns null
const fakeCtx: {
    drawImage: ReturnType<typeof vi.fn>;
    getImageData?: ReturnType<typeof vi.fn>;
    putImageData?: ReturnType<typeof vi.fn>;
} = { drawImage: vi.fn() };
let toBlobHandler: (el: HTMLCanvasElement, cb: BlobCallback, type?: string, quality?: number) => void = (el, cb) => {
    cb(new Blob([`png:${el.width}x${el.height}`]));
};
const toBlobSpy = vi.fn((el: HTMLCanvasElement, cb: BlobCallback, type?: string, quality?: number) => {
    toBlobHandler(el, cb, type, quality);
});
const origCreateElement = document.createElement.bind(document);
vi.spyOn(document, "createElement").mockImplementation((tag: string, options?: any) => {
    const el = origCreateElement(tag, options);
    if (tag === "canvas") {
        (el as HTMLCanvasElement).getContext = (() => fakeCtx) as any;
        (el as HTMLCanvasElement).toBlob = ((cb: BlobCallback, type?: string, quality?: number) => {
            toBlobSpy(el as HTMLCanvasElement, cb, type, quality);
        }) as any;
    }
    return el;
});

// Fresh module state per test: the content-addressed blob cache would otherwise let one test's
// upload satisfy another test's write of the same bytes.
let I: typeof import("../inlays");
let client: typeof import("../../../storage/resourceClient");
let records: typeof import("../../../storage/records.svelte");

function makeImage(w: number, h: number, loaded = false): HTMLImageElement {
    const img = new Image();
    Object.defineProperty(img, "width", { get: () => w });
    Object.defineProperty(img, "height", { get: () => h });
    Object.defineProperty(img, "naturalWidth", { get: () => w });
    Object.defineProperty(img, "complete", { get: () => loaded });
    Object.defineProperty(img, "onload", {
        set(fn: () => void) {
            fn?.();
        },
        get() {
            return null;
        },
    });
    return img;
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
    return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
}

const blobOf = (text: string, type = "application/octet-stream") => new Blob([text], { type });
const image = (data: string | Blob, name = "pic.png"): InlayAsset => ({
    data,
    ext: "png",
    type: "image",
    name,
    width: 4,
    height: 2,
});

let fake: FakeResourceServer;

beforeAll(
    () => warmModules(() => Promise.all([import("../../../storage/resourceClient"), import("../inlays")])),
    60_000,
);

beforeEach(async () => {
    vi.resetModules();
    fake = new FakeResourceServer();
    server.current = fake;
    assets.clear();
    client = await import("../../../storage/resourceClient");
    records = await import("../../../storage/records.svelte");
    I = await import("../inlays");
    client.setResourceEpoch(fake.epoch);
    vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
    I.seedInlays([]);
    vi.useRealTimers();
    vi.clearAllMocks();
});

describe("created inlay lease renewal", () => {
    test.each(["removeInlayAsset", "noteRemoteInlay", "seedInlays"] as const)(
        "renews metadata at half the lease and stops after %s",
        async (stop) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            await I.setInlayAsset("pending", image(blobOf("unsent")));
            const reads = () =>
                fake.requests.filter((r) => r.method === "GET" && r.path === "/api/resources/inlays/pending");
            const initialReads = reads().length;
            await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 2 - 1);
            expect(reads()).toHaveLength(initialReads);
            await vi.advanceTimersByTimeAsync(1);
            expect(reads()).toHaveLength(initialReads + 1);
            expect(vi.getTimerCount()).toBe(1);

            if (stop === "removeInlayAsset") await I.removeInlayAsset("pending");
            else if (stop === "noteRemoteInlay") I.noteRemoteInlay("pending", null);
            else I.seedInlays([]);
            const stoppedReads = reads().length;
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
            expect(reads()).toHaveLength(stoppedReads);
            expect(vi.getTimerCount()).toBe(0);
        },
    );
});

describe("unsent inlay claim owners", () => {
    const reads = (id: string) =>
        fake.requests.filter((request) => request.method === "GET" && request.path === `/api/resources/inlays/${id}`)
            .length;
    const write = (id: string) => I.setInlayAsset(id, { data: "{}", ext: "json", type: "signature", name: id });
    const halfLease = () => vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 2);

    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => vi.clearAllTimers());

    test("uses aged metadata for plain reads while a new owner claims and renews on schedule", async () => {
        const ids = ["render", "preview", "meta"];
        for (const id of ids) fake.set("inlays", id, { name: id, ext: "json", type: "signature", text: id });
        I.seedInlays((await client.readKinds(["inlays"])).kinds.inlays);
        await halfLease();
        expect(await I.getInlayMedia("render")).toEqual({ type: "signature" });
        expect((await I.getInlayAsset("preview"))?.data).toBe("preview");
        expect((await I.getInlayMetadata("meta"))?.text).toBe("meta");
        expect(ids.map(reads)).toEqual([0, 0, 0]);
        I.holdInlayClaims("composer", ["preview"]);
        await vi.advanceTimersByTimeAsync(0);
        expect(ids.map(reads)).toEqual([0, 1, 0]);
        await halfLease();
        expect(ids.map(reads)).toEqual([0, 2, 0]);
    });

    test("listing inlays preserves the renewal schedule of both older and recent claims", async () => {
        const ids = ["attachment", "recent", "unowned"];
        for (const id of ids)
            fake.set("inlays", id, { name: id, ext: "png", type: "image", asset: `assets/${id}.png` });
        I.setInlayClaimSource("composer-journal", async () => ["attachment"], { afterSeed: true });
        I.seedInlays((await client.readKinds(["inlays"])).kinds.inlays);
        await vi.advanceTimersByTimeAsync(0);
        expect(ids.map(reads)).toEqual([1, 0, 0]);

        // Open the explorer at minutes 20 and 45 of a 60-minute lease.
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 3);
        I.holdInlayClaims("composer", ["recent"]);
        await vi.advanceTimersByTimeAsync(0);
        await I.listInlayAssets();
        expect(ids.map(reads)).toEqual([1, 1, 0]);
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 6);
        expect.soft(ids.map(reads)).toEqual([2, 1, 0]);
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 4);
        await I.listInlayAssets();
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 4);
        expect(ids.map(reads)).toEqual([3, 2, 0]);
        expect(vi.getTimerCount()).toBe(1);
    });

    test("reconnect checks the age of the claim across a boot snapshot", async () => {
        // Reconciliation only keeps a cached revision when it has a valid epoch.
        fake.epoch = "00000000-0000-4000-8000-000000000001";
        client.setResourceEpoch(fake.epoch);
        const revision = fake.set("inlays", "owned", { name: "owned", ext: "json", type: "signature", text: "{}" });
        const listed = new Map([["owned", revision]]);
        I.holdInlayClaims("composer", ["owned"]);
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 3);
        I.seedInlays((await client.readKinds(["inlays"])).kinds.inlays);
        I.reconcileInlays(listed);
        await vi.advanceTimersByTimeAsync(0);
        expect(reads("owned")).toBe(1);
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS / 6);
        I.reconcileInlays(listed);
        await vi.advanceTimersByTimeAsync(0);
        expect(reads("owned")).toBe(2);
    });

    test("renews every owned id a half lease after the last response, even with a polled source", async () => {
        await write("fast");
        await write("late");
        I.holdInlayClaims("composer", ["fast", "late"]);
        I.setInlayClaimSource("confirmations", async () => []);
        const response = deferred<void>();
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const record = await fake.fetch(path, init);
                if (path.endsWith("/late")) await response.promise;
                return record;
            },
        };

        await halfLease();
        expect([reads("fast"), reads("late")]).toEqual([1, 1]);
        await vi.advanceTimersByTimeAsync(1);
        response.resolve();
        await halfLease();
        expect([reads("fast"), reads("late")]).toEqual([2, 2]);
    });

    test("renews other inlays during a stalled metadata read and retries the stalled claim after its deadline", async () => {
        await write("stalled");
        await write("independent");
        I.holdInlayClaims("composer", ["stalled", "independent"]);
        await vi.advanceTimersByTimeAsync(0);
        const initial = { stalled: reads("stalled"), independent: reads("independent") };
        const firstRead = deferred<Response>();
        let stalledResponse!: Promise<Response>;
        let stalledSignal: AbortSignal | null | undefined;
        server.current = {
            fetch: (path: string, init?: RequestInit) => {
                const response = fake.fetch(path, init);
                if (path.endsWith("/inlays/stalled") && !stalledResponse) {
                    stalledResponse = response;
                    stalledSignal = init?.signal;
                    return firstRead.promise;
                }
                return response;
            },
        };

        try {
            await halfLease();
            expect(reads("stalled")).toBe(initial.stalled + 1);
            expect.soft(reads("independent")).toBe(initial.independent + 1);
            await vi.advanceTimersByTimeAsync(10_000);
            expect.soft(stalledSignal?.aborted).toBe(true);
            await halfLease();
            expect(reads("stalled")).toBe(initial.stalled + 2);
            expect(reads("independent")).toBe(initial.independent + 2);
        } finally {
            I.releaseInlayClaims("composer");
            firstRead.resolve(await stalledResponse);
            await vi.advanceTimersByTimeAsync(0);
        }
    });

    test("renews once per id while any owner remains, but unowned writes expire within one lease", async () => {
        await write("shared");
        await write("unowned");
        I.holdInlayClaims("composer", ["shared"]);
        I.holdInlayClaims("send", ["shared"]);
        const initial = { shared: reads("shared"), unowned: reads("unowned") };
        await halfLease();
        expect(reads("shared")).toBe(initial.shared + 1);
        expect(reads("unowned")).toBe(initial.unowned + 1);
        await vi.advanceTimersByTimeAsync(ASSET_LEASE_MS);
        expect(reads("shared")).toBe(initial.shared + 3);
        expect(reads("unowned")).toBe(initial.unowned + 1);
        I.releaseInlayClaims("composer");
        await halfLease();
        expect(reads("shared")).toBe(initial.shared + 4);
        I.releaseInlayClaims("send");
        await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
        expect(reads("shared")).toBe(initial.shared + 4);
    });

    test("unowned registration pressure cannot evict an owned inlay", async () => {
        await write("owned");
        I.holdInlayClaims("composer", ["owned"]);
        for (let i = 0; i < 513; i++) await write(`unowned-${i}`);
        const initial = reads("owned");
        await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
        expect(reads("owned")).toBe(initial + 4);
        I.releaseInlayClaims("composer");
        await halfLease();
        expect(reads("owned")).toBe(initial + 4);
    });

    test("deletion suspends an owned inlay's renewal and recreation resumes it", async () => {
        await write("recreated");
        I.holdInlayClaims("composer", ["recreated"]);
        await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
        await I.removeInlayAsset("recreated");
        const deleted = reads("recreated");
        await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
        expect(reads("recreated")).toBe(deleted);
        await write("recreated");
        const recreated = reads("recreated");
        await vi.advanceTimersByTimeAsync(2 * ASSET_LEASE_MS);
        expect(reads("recreated")).toBe(recreated + 4);
        I.releaseInlayClaims("composer");
        await halfLease();
        expect(reads("recreated")).toBe(recreated + 4);
    });
});

describe("setInlayAsset", () => {
    test("stores the bytes under their content hash and the metadata under the id", async () => {
        await I.setInlayAsset("id-1", image(blobOf("hello")));
        const key = `assets/inlay_${await sha256(new TextEncoder().encode("hello"))}.png`;
        expect([...assets.keys()]).toEqual([key]);
        expect(fake.data<InlayResource>("inlays", "id-1")).toEqual({
            name: "pic.png",
            ext: "png",
            type: "image",
            width: 4,
            height: 2,
            asset: key,
            size: 5,
            created: Date.now(),
        });
    });

    test("accepts a data URI and sanitizes the extension in the asset key", async () => {
        await I.setInlayAsset("uri", {
            data: "data:image/png;base64,aGVsbG8=",
            ext: "p/../n g",
            type: "image",
            name: "n",
        });
        const meta = fake.data<InlayResource>("inlays", "uri")!;
        expect(meta.asset).toMatch(/^assets\/inlay_[0-9a-f]{64}\.png$/);
        expect(assets.get(meta.asset!)).toEqual(new TextEncoder().encode("hello"));
    });

    test("writes the same bytes once for two ids and rewrites unchanged metadata on reuse", async () => {
        const { writeAsset } = await import("../../../storage/assetClient");
        await I.setInlayAsset("one", image(blobOf("same")));
        const key = fake.data<InlayResource>("inlays", "one")!.asset!;
        await I.setInlayAsset("two", image(blobOf("same")));
        expect(fake.data<InlayResource>("inlays", "two")!.asset).toBe(key);
        const revision = fake.get("inlays", "one")!.revision;
        const puts = fake.requests.filter((r) => r.method === "PUT").length;
        await I.setInlayAsset("one", image(blobOf("same")));
        expect([...assets.keys()]).toEqual([key]);
        expect(writeAsset).toHaveBeenCalledTimes(1);
        expect(fake.get("inlays", "one")!.revision).not.toBe(revision);
        expect(fake.requests.filter((r) => r.method === "PUT").length).toBe(puts + 1);
    });

    test("stores a signature's JSON in the metadata, without an asset", async () => {
        await I.setInlayAsset("sig", { data: '{"a":1}', ext: "json", type: "signature", name: "sig" });
        expect(fake.data("inlays", "sig")).toEqual({
            name: "sig",
            ext: "json",
            type: "signature",
            text: '{"a":1}',
            created: Date.now(),
        });
        expect(assets.size).toBe(0);
    });

    test("runs same-id writes in call order even when the earlier one prepares slowly", async () => {
        const slow = blobOf("old");
        let release!: () => void;
        const original = slow.arrayBuffer.bind(slow);
        slow.arrayBuffer = () => new Promise<ArrayBuffer>((resolve) => (release = () => resolve(original())));
        const first = I.setInlayAsset("order", image(slow, "old"));
        const second = I.setInlayAsset("order", image(blobOf("new"), "new"));
        await Promise.resolve();
        release();
        await Promise.all([first, second]);
        expect(fake.data<InlayResource>("inlays", "order")!.name).toBe("new");
    });

    test("wins a same-id conflict with another tab after one re-read (last writer wins)", async () => {
        await I.setInlayAsset("lww", image(blobOf("mine"), "mine"));
        fake.set("inlays", "lww", { name: "theirs", ext: "png", type: "image" });
        await I.setInlayAsset("lww", image(blobOf("mine again"), "mine again"));
        expect(fake.data<InlayResource>("inlays", "lww")!.name).toBe("mine again");
        expect(fake.requests.filter((r) => r.method === "PUT" && r.path.endsWith("/lww")).length).toBe(3);
    });

    test("keeps the mark of a picture from the old browser when a script's drawing replaces it", async () => {
        const id = "assets/face.png";
        const moved = { name: id, ext: "png", type: "image", asset: "assets/inlay_lost.png", fromBrowser: true };
        fake.set("inlays", id, moved);
        await I.writeInlayImage(makeImage(4, 2, true), { id });
        expect(fake.data("inlays", id)).toEqual({
            ...moved,
            width: 4,
            height: 2,
            asset: expect.not.stringContaining("lost"),
            size: expect.any(Number),
        });
    });

    test("propagates a 412 (the server was restored) instead of retrying", async () => {
        fake.restore("other-epoch");
        await expect(I.setInlayAsset("x", image(blobOf("x")))).rejects.toBeInstanceOf(
            client.ResourceEpochMismatchError,
        );
    });
});

describe("inlay creation timestamps", () => {
    const signature: import("../inlays").InlaySignature = { signatures: [], sourceFormat: 0, source: "model" };

    test("stamps new uploads, image writes and signatures and retains the timestamp through rewrites", async () => {
        const before = Date.now();
        const id = "test-uuid-1234";
        const uploaded = () => I.postInlayAsset({ name: "clip.mp3", data: new Uint8Array([0xff, 0xfb]) });
        const drawn = () => I.writeInlayImage(makeImage(4, 2, true), { id: "drawn" });
        const signed = () => I.saveInlayedSignature("signed", signature);
        const writes = [
            [id, uploaded],
            ["drawn", drawn],
            ["signed", signed],
        ] as const;
        for (const [id, write] of writes) {
            expect(await write()).toBe(id);
            const created = fake.data<InlayResource>("inlays", id)!.created;
            expect(Number.isFinite(created)).toBe(true);
            expect(created).toBeGreaterThanOrEqual(before);
        }

        vi.setSystemTime(before + 1000);
        for (const [id, write] of writes) {
            await write();
            expect((await I.getInlayMetadata(id))?.created).toBe(before);
        }
    });

    test("preserves epoch zero and absent legacy timestamps through media repair, rewrites and reads", async () => {
        const key = `assets/inlay_${await sha256(new TextEncoder().encode("abc"))}.wav`;
        const original = { name: "old", ext: "wav", type: "audio", asset: key, size: 3 };
        const audio: InlayAsset = { data: blobOf("abc"), ext: "wav", type: "audio", name: "updated" };
        for (const [id, meta] of [
            ["epoch", { ...original, created: 0 }],
            ["legacy", original],
        ] as const) {
            assets.delete(key);
            fake.set("inlays", id, meta);
            expect(await I.repairInlayMedia(id, audio)).toBe(true);
            expect(fake.data("inlays", id)).toEqual(meta);

            I.seedInlays([]);
            fake.requests.length = 0;
            await I.setInlayAsset(id, audio);
            expect(fake.requests.map(({ method }) => method)).toEqual(["PUT", "GET", "PUT"]);
            expect(fake.data("inlays", id)).toEqual({ ...meta, name: "updated" });
            for (const read of [I.getInlayMetadata, I.getInlayAsset, I.getInlayAssetBlob]) {
                const asset = await read(id);
                expect(asset).not.toBeNull();
                if (id === "epoch") expect(asset).toHaveProperty("created", 0);
                else expect(asset).not.toHaveProperty("created");
            }
        }
    });

    test("keeps the timestamp explicitly supplied to setInlayAsset", async () => {
        const created = 1234567890;
        await I.setInlayAsset("imported", { ...image(blobOf("imported image")), created });
        expect(fake.data<InlayResource>("inlays", "imported")?.created).toBe(created);
        expect((await I.getInlayAssetBlob("imported"))?.created).toBe(created);
    });
});

describe("reads", () => {
    test("getInlayAsset returns a data URI with the media type; getInlayAssetBlob a typed Blob", async () => {
        await I.setInlayAsset("img", image(blobOf("hello")));
        const uri = await I.getInlayAsset("img");
        expect(uri).toMatchObject({ name: "pic.png", ext: "png", type: "image", width: 4, height: 2 });
        expect(uri!.data).toBe(`data:image/png;base64,${btoa("hello")}`);
        const blob = await I.getInlayAssetBlob("img");
        expect(blob!.data).toBeInstanceOf(Blob);
        expect(blob!.data.type).toBe("image/png");
        expect(await blob!.data.text()).toBe("hello");
    });

    test("reconstructs MIME types for audio, video, and jpg", async () => {
        await I.setInlayAsset("a", { data: blobOf("a"), ext: "mp3", type: "audio", name: "a" });
        await I.setInlayAsset("v", { data: blobOf("v"), ext: "webm", type: "video", name: "v" });
        await I.setInlayAsset("j", { data: blobOf("j"), ext: "jpg", type: "image", name: "j" });
        expect((await I.getInlayAssetBlob("a"))!.data.type).toBe("audio/mpeg");
        expect((await I.getInlayAssetBlob("v"))!.data.type).toBe("video/webm");
        expect((await I.getInlayAsset("j"))!.data.startsWith("data:image/jpeg;base64,")).toBe(true);
    });

    test("a signature reads back as its JSON text and as an application/json Blob", async () => {
        await I.saveInlayedSignature("sig", { signatures: [], sourceFormat: 0, source: "s" });
        const text = await I.getInlayAsset("sig");
        expect(JSON.parse(text!.data)).toEqual({ signatures: [], sourceFormat: 0, source: "s" });
        expect(text).toMatchObject({ type: "signature", ext: "json" });
        expect((await I.getInlayAssetBlob("sig"))!.data.type).toBe("application/json");
    });

    test("returns null for an unknown id, without width/height keys on a metadata hit that lacks them", async () => {
        expect(await I.getInlayAsset("missing")).toBeNull();
        expect(await I.getInlayAssetBlob("missing")).toBeNull();
        await I.setInlayAsset("nodims", { data: blobOf("x"), ext: "png", type: "image", name: "n" });
        expect(await I.getInlayAsset("nodims")).not.toHaveProperty("width");
    });

    test("getInlayMedia gives the type and asset key without reading bytes, a signature without an asset, and null for a miss", async () => {
        // Bytes this tab has not cached: any read would reach the asset store.
        assets.set("assets/elsewhere.png", new TextEncoder().encode("hello"));
        fake.set("inlays", "img", { name: "i", ext: "png", type: "image", asset: "assets/elsewhere.png" });
        fake.set("inlays", "sig", { name: "s", ext: "json", type: "signature", text: "t" });
        const { readAsset } = await import("../../../storage/assetClient");
        expect(await I.getInlayMedia("img")).toEqual({ type: "image", asset: "assets/elsewhere.png" });
        expect(readAsset).not.toHaveBeenCalled();
        expect(await I.getInlayMedia("sig")).toEqual({ type: "signature" });
        expect(await I.getInlayMedia("missing")).toBeNull();
    });

    test("getInlayObjectUrl makes one typed URL per asset key, shared by ids and concurrent calls", async () => {
        const created: Blob[] = [];
        const create = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
            created.push(blob as Blob);
            return `blob:test-${created.length}`;
        });
        try {
            await I.setInlayAsset("a1", { data: blobOf("sound"), ext: "mp3", type: "audio", name: "a" });
            await I.setInlayAsset("a2", { data: blobOf("sound"), ext: "mp3", type: "audio", name: "a" });
            const urls = await Promise.all([
                I.getInlayObjectUrl("a1"),
                I.getInlayObjectUrl("a2"),
                I.getInlayObjectUrl("a1"),
            ]);
            expect(new Set(urls)).toEqual(new Set(["blob:test-1"]));
            expect(created.map((blob) => blob.type)).toEqual(["audio/mpeg"]);
            expect(await I.getInlayObjectUrl("a1")).toBe("blob:test-1");

            // A same-id rewrite names new bytes, so it gets its own URL (never the old media).
            await I.setInlayAsset("a1", { data: blobOf("other"), ext: "webm", type: "video", name: "v" });
            expect(await I.getInlayObjectUrl("a1")).toBe("blob:test-2");
            expect(created[1].type).toBe("video/webm");
            expect(await I.getInlayObjectUrl("a2")).toBe("blob:test-1");

            await I.saveInlayedSignature("sig", { signatures: [], sourceFormat: 0, source: "s" });
            expect(await I.getInlayObjectUrl("sig")).toBeNull();
            expect(await I.getInlayObjectUrl("missing")).toBeNull();
            expect(create).toHaveBeenCalledTimes(2);
        } finally {
            create.mockRestore();
        }
    });

    test("hands no playlist to an element, which would request the files it names, but keeps its bytes readable", async () => {
        const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:playlist");
        try {
            const list = "#EXTM3U\n#EXTINF:4,\nhttps://files.example/a.ts\n";
            await I.setInlayAsset("list", { data: blobOf(list), ext: "mp3", type: "audio", name: "a" });
            expect(await I.getInlayObjectUrl("list")).toBeNull();
            expect(await I.getInlayAssetBlob("list")).toBeNull();
            expect(create).not.toHaveBeenCalled();
            expect((await I.getInlayAsset("list"))!.data).toBe(`data:audio/mpeg;base64,${btoa(list)}`);
        } finally {
            create.mockRestore();
        }
    });

    test("returns null when the metadata exists but the media file is gone", async () => {
        await I.setInlayAsset("gone", image(blobOf("bytes")));
        assets.clear();
        // The blob cache still holds the bytes of this tab's own write; another tab's metadata
        // naming a file that is not there reads as null.
        const revision = fake.set("inlays", "gone", {
            ...fake.data<InlayResource>("inlays", "gone")!,
            asset: "assets/inlay_nowhere.png",
        });
        I.noteRemoteInlay("gone", revision);
        expect(await I.getInlayAssetBlob("gone")).toBeNull();
    });

    test("getInlayObjectUrl uses canonical MIME types for fallback media blobs", async () => {
        const created: Blob[] = [];
        const create = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
            created.push(blob as Blob);
            return `blob:fallback-${created.length}`;
        });
        try {
            for (const [type, ext, mime] of [
                ["video", "mkv", "video/x-matroska"],
                ["audio", "flac", "audio/flac"],
                ["audio", "m4a", "audio/mp4"],
            ] as const) {
                const key = `assets/fallback.${ext}`;
                const bytes = `fallback ${ext} bytes`;
                assets.set(key, new TextEncoder().encode(bytes));
                fake.set("inlays", ext, { name: ext, type, ext, asset: key });

                expect(await I.getInlayObjectUrl(ext)).not.toBeNull();
                expect(created.at(-1)!.type, ext).toBe(mime);
                expect(await created.at(-1)!.text(), ext).toBe(bytes);
            }
            expect(create).toHaveBeenCalledTimes(3);
        } finally {
            create.mockRestore();
        }
    });
});

describe("caches", () => {
    test("serves a seeded id without a request and a miss from the negative cache until it expires", async () => {
        fake.set("inlays", "seeded", { name: "s", ext: "json", type: "signature", text: "t" });
        I.seedInlays((await client.readKinds(["inlays"])).kinds.inlays);
        fake.requests.length = 0;
        expect((await I.getInlayAsset("seeded"))!.data).toBe("t");
        expect(fake.requests).toHaveLength(0);

        expect(await I.getInlayMetadata("absent")).toBeNull();
        expect(await I.getInlayMetadata("absent")).toBeNull();
        expect(fake.requests.filter((r) => r.path.endsWith("/absent"))).toHaveLength(1);
        fake.set("inlays", "absent", { name: "now", ext: "json", type: "signature", text: "now" });
        expect(await I.getInlayMetadata("absent")).toBeNull();
        vi.setSystemTime(Date.now() + 31_000);
        expect((await I.getInlayMetadata("absent"))?.text).toBe("now");
    });

    test("de-duplicates concurrent reads of one id", async () => {
        fake.set("inlays", "dup", { name: "d", ext: "json", type: "signature", text: "d" });
        await Promise.all([I.getInlayMetadata("dup"), I.getInlayMetadata("dup"), I.getInlayMetadata("dup")]);
        expect(fake.requests.filter((r) => r.path.endsWith("/dup"))).toHaveLength(1);
    });

    test("an empty boot snapshot drops both cached metadata and remembered misses", async () => {
        expect(await I.getInlayMetadata("late")).toBeNull();
        await I.saveInlayedSignature("sig", { signatures: [], sourceFormat: 0, source: "before" });
        fake.set("inlays", "late", { name: "l", ext: "json", type: "signature", text: "created" });
        fake.set("inlays", "sig", { name: "sig", ext: "json", type: "signature", text: "after" });
        expect(await I.getInlayMetadata("late")).toBeNull();
        expect(JSON.parse((await I.getInlayAsset("sig"))!.data).source).toBe("before");
        I.seedInlays([]);
        expect((await I.getInlayMetadata("late"))?.text).toBe("created");
        expect((await I.getInlayAsset("sig"))!.data).toBe("after");
    });

    test("listInlayAssets returns fresh metadata and replaces the cached view", async () => {
        expect(await I.listInlayAssets()).toEqual([]);
        await I.setInlayAsset("a", image(blobOf("a"), "a.png"));
        await I.saveInlayedSignature("b", { signatures: [], sourceFormat: 0, source: "b" });
        expect(await I.getInlayMetadata("stale-miss")).toBeNull();
        fake.set("inlays", "stale-miss", { name: "m", ext: "json", type: "signature", text: "m" });
        fake.delete("inlays", "b");
        const listed = await I.listInlayAssets();
        expect(listed.map(([id, meta]) => [id, meta.name]).sort()).toEqual([
            ["a", "a.png"],
            ["stale-miss", "m"],
        ]);
        expect(listed.find(([id]) => id === "a")![1]).not.toHaveProperty("data");
        expect(await I.getInlayMetadata("b")).toBeNull();
        expect((await I.getInlayMetadata("stale-miss"))?.text).toBe("m");
    });
});

describe("fallback inlay URLs", () => {
    let revoke: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        let serial = 0;
        vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:inlay-${++serial}`);
        revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.mocked(URL.createObjectURL).mockRestore();
        vi.mocked(URL.revokeObjectURL).mockRestore();
    });

    const save = (id: string, sound = id) =>
        I.setInlayAsset(id, { data: blobOf(sound), ext: "mp3", type: "audio", name: id });

    test("retries a remembered missing id while keeping cached metadata and its media URL", async () => {
        const audio: InlayResource = { name: "sound", ext: "mp3", type: "audio", asset: "assets/sound.mp3" };
        fake.set("inlays", "cached", audio);
        assets.set("assets/sound.mp3", new TextEncoder().encode("sound"));
        expect(await I.getInlayMetadata("cached")).toMatchObject(audio);
        const url = await I.getInlayObjectUrl("cached");
        expect(url).toBe("blob:inlay-1");

        expect(await I.getInlayMetadata("late")).toBeNull();
        fake.set("inlays", "late", { name: "New inlay", ext: "json", type: "signature", text: "created" });
        fake.requests.length = 0;
        expect(await I.getInlayMetadata("late")).toBeNull();
        expect(fake.requests).toHaveLength(0);

        I.clearMissingInlayCache();

        expect(await I.getInlayMetadata("cached")).toMatchObject(audio);
        expect(await I.getInlayObjectUrl("cached")).toBe(url);
        expect(revoke).not.toHaveBeenCalled();
        expect(fake.requests).toHaveLength(0);
        expect(await I.getInlayMetadata("late")).toMatchObject({ text: "created" });
        expect(fake.requests.map(({ method, path }) => [method, path])).toEqual([
            ["GET", "/api/resources/inlays/late"],
        ]);
    });

    test.each([
        { count: 64, bytes: 1 },
        { count: 2, bytes: 32 * 1024 * 1024 },
    ])("revokes the least recently used URL when exceeding $count assets of $bytes bytes", async ({ count, bytes }) => {
        const ids = Array.from({ length: count + 1 }, (_, index) => `audio-${index}`);
        for (const id of ids) await save(id);
        const size = vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(bytes);
        try {
            const first = await I.getInlayObjectUrl(ids[0]);
            const second = await I.getInlayObjectUrl(ids[1]);
            for (const id of ids.slice(2, count)) await I.getInlayObjectUrl(id);
            expect(revoke).not.toHaveBeenCalled();

            expect(await I.getInlayObjectUrl(ids[0])).toBe(first);
            await I.getInlayObjectUrl(ids[count]);
            expect(revoke).toHaveBeenCalledExactlyOnceWith(second);
            expect(await I.getInlayObjectUrl(ids[0])).toBe(first);
            expect(await I.getInlayObjectUrl(ids[1])).not.toBe(second);
        } finally {
            size.mockRestore();
        }
    });

    test("keeps shared asset URLs until their last inlay reference is removed or rewritten", async () => {
        await save("one", "shared");
        await save("two", "shared");
        const shared = await I.getInlayObjectUrl("one");
        expect(await I.getInlayObjectUrl("two")).toBe(shared);

        await save("one", "different");
        expect(revoke).not.toHaveBeenCalled();
        expect(await I.getInlayObjectUrl("two")).toBe(shared);
        const rewritten = await I.getInlayObjectUrl("one");
        expect(rewritten).not.toBe(shared);

        await I.removeInlayAsset("two");
        expect(revoke).toHaveBeenCalledExactlyOnceWith(shared);
        await save("one", "new sound");
        expect(revoke.mock.calls).toEqual([[shared], [rewritten]]);

        const latest = await I.getInlayObjectUrl("one");
        I.seedInlays((await client.readKinds(["inlays"])).kinds.inlays);
        expect(revoke.mock.calls).toEqual([[shared], [rewritten], [latest]]);
        expect(await I.getInlayObjectUrl("one")).not.toBe(latest);
    });
});

describe("removeInlayAsset", () => {
    test("deletes the metadata, keeps the media file, and tolerates an unknown id", async () => {
        await I.setInlayAsset("rm", image(blobOf("keep me")));
        await I.removeInlayAsset("rm");
        expect(fake.get("inlays", "rm")).toBeNull();
        expect(assets.size).toBe(1);
        expect(await I.getInlayAsset("rm")).toBeNull();
        await expect(I.removeInlayAsset("never")).resolves.toBeUndefined();
    });

    test("retries once after another tab's write and then deletes", async () => {
        await I.setInlayAsset("rm2", image(blobOf("x")));
        fake.set("inlays", "rm2", { name: "theirs", ext: "png", type: "image" });
        await I.removeInlayAsset("rm2");
        expect(fake.get("inlays", "rm2")).toBeNull();
    });
});

describe("verifyInlay and repairInlayMedia (browser-local import)", () => {
    test("verifies metadata and the media size on the server", async () => {
        await I.setInlayAsset("v", image(blobOf("bytes")));
        const meta = fake.data<InlayResource>("inlays", "v")!;
        expect(await I.verifyInlay("v", meta)).toBe(true);
        expect(await I.verifyInlay("v", { ...meta, name: "other" })).toBe(false);
        assets.clear();
        expect(await I.verifyInlay("v", meta)).toBe(false);
        expect(await I.verifyInlay("nothing", meta)).toBe(false);
    });

    test("repairs a missing media file only when the local bytes are the file the metadata names", async () => {
        const key = `assets/inlay_${await sha256(new TextEncoder().encode("abc"))}.wav`;
        fake.set("inlays", "partial", { name: "s", ext: "wav", type: "audio", asset: key, size: 3 });
        expect(await I.repairInlayMedia("partial", { data: blobOf("xyz"), ext: "wav", type: "audio", name: "s" })).toBe(
            false,
        );
        expect(assets.size).toBe(0);
        expect(await I.repairInlayMedia("partial", { data: blobOf("abc"), ext: "wav", type: "audio", name: "s" })).toBe(
            true,
        );
        expect(assets.get(key)).toEqual(new TextEncoder().encode("abc"));
        expect(await I.verifyInlay("partial", fake.data<InlayResource>("inlays", "partial")!)).toBe(true);
        expect(await I.repairInlayMedia("nothing", { data: blobOf("abc"), ext: "wav", type: "audio", name: "s" })).toBe(
            false,
        );
        expect(await I.repairInlayMedia("partial", { data: "{}", ext: "json", type: "signature", name: "s" })).toBe(
            false,
        );
    });
});

describe("postInlayAsset", () => {
    test("stores audio and video under a new id and returns it", async () => {
        expect(await I.postInlayAsset({ name: "clip.mp3", data: new Uint8Array([0xff, 0xfb]) })).toBe("test-uuid-1234");
        expect(fake.data("inlays", "test-uuid-1234")).toMatchObject({
            ext: "mp3",
            name: "clip.mp3",
            type: "audio",
            size: 2,
        });
        expect(await I.postInlayAsset({ name: "video.webm", data: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]) })).toBe(
            "test-uuid-1234",
        );
        expect(fake.data("inlays", "test-uuid-1234")).toMatchObject({ ext: "webm", type: "video", size: 4 });
    });

    test("returns null for any unsupported extension", async () => {
        const supported = ["wav", "mp3", "ogg", "flac", "webm", "mp4", "jpg", "jpeg", "png", "gif", "webp", "avif"];
        expect(await I.postInlayAsset({ name: "clip.MKV", data: new Uint8Array([0]) })).toBeNull();
        await fc.assert(
            fc.asyncProperty(
                fc
                    .string({ minLength: 1, maxLength: 10 })
                    .filter((ext) => !ext.includes(".") && !supported.includes(ext.toLowerCase())),
                async (ext) => {
                    expect(await I.postInlayAsset({ name: `file.${ext}`, data: new Uint8Array([0x00]) })).toBeNull();
                },
            ),
        );
    });
});

describe("one-shot decode URLs", () => {
    // The image the code under test creates with `new Image()`.
    function stubImage(img: HTMLImageElement) {
        vi.stubGlobal("Image", function () {
            return img;
        } as unknown as typeof Image);
    }

    let create: ReturnType<typeof vi.spyOn>;
    let revoke: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:decode-1");
        revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        fakeCtx.drawImage.mockClear();
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        create.mockRestore();
        revoke.mockRestore();
    });

    test("postInlayAsset revokes an image's URL once it is drawn and stored", async () => {
        const img = makeImage(30, 20, true);
        stubImage(img);
        revoke.mockImplementation(() => {
            // Released only after the draw and the write.
            expect(fakeCtx.drawImage).toHaveBeenCalledTimes(1);
            expect(fake.data("inlays", "test-uuid-1234")).toMatchObject({ type: "image", name: "pic.png" });
        });
        expect(await I.postInlayAsset({ name: "pic.png", data: new Uint8Array([1, 2, 3]) })).toBe("test-uuid-1234");
        expect(img.src).toBe("blob:decode-1");
        expect(revoke).toHaveBeenCalledTimes(1);
        expect(revoke).toHaveBeenCalledWith("blob:decode-1");
    });

    test("postInlayAsset revokes the URL of an image that fails to load", async () => {
        const img = makeImage(0, 0, true);
        stubImage(img);
        await expect(I.postInlayAsset({ name: "broken.webp", data: new Uint8Array([0]) })).rejects.toThrow(
            "could not be loaded",
        );
        expect(revoke).toHaveBeenCalledWith("blob:decode-1");
        expect(fake.data("inlays", "test-uuid-1234")).toBeNull();
    });

    describe("createInlayFromData", () => {
        const png = Buffer.from("89504e470d0a1a0a", "hex");
        const dataURL = (format: string, bytes: Buffer) => `data:image/${format};base64,${bytes.toString("base64")}`;

        test.each([
            ["png", png],
            ["jpeg", Buffer.from("ffd8ffd900", "hex")],
            ["webp", Buffer.from("RIFF\0\0\0\0WEBP")],
            ["gif", Buffer.from("GIF89a")],
            ["avif", Buffer.from("\0\0\0\0ftypavif")],
            ["bmp", Buffer.from("BM")],
        ] as const)("decodes a %s data URL and writes a PNG", async (format, bytes) => {
            const img = makeImage(30, 20, true);
            stubImage(img);
            const name = "n".repeat(200);
            const id = await I.createInlayFromData(dataURL(format, bytes), { name });
            expect(id).toBe("test-uuid-1234");
            const meta = fake.data<InlayResource>("inlays", id)!;
            expect(meta).toMatchObject({ name, type: "image", ext: "png", width: 30, height: 20 });
            expect(Buffer.from(assets.get(meta.asset!)!).toString()).toBe("png:30x20");
            const blob = create.mock.calls[0][0] as Blob;
            expect(blob.type).toBe(`image/${format}`);
            expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(bytes));
            expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:decode-1");
        });

        test("downscales a raster Uint8Array to at most 1024² pixels", async () => {
            const img = makeImage(2048, 1024, true);
            stubImage(img);
            const id = await I.createInlayFromData(new Uint8Array(png));
            expect(fakeCtx.drawImage).toHaveBeenCalledExactlyOnceWith(img, 0, 0, 1448, 724);
            expect(fake.data("inlays", id)).toMatchObject({ width: 1448, height: 724, name: id });
            expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:decode-1");
        });

        test("revokes the temporary URL when image loading fails without persisting media", async () => {
            stubImage(makeImage(0, 0, true));
            await expect(I.createInlayFromData(new Uint8Array(png))).rejects.toThrow("could not be loaded");
            expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:decode-1");
            expect(assets.size).toBe(0);
            expect(fake.data("inlays", "test-uuid-1234")).toBeNull();
        });

        test.each([
            ["SVG", "data:image/svg+xml;base64,PHN2Zy8+", /raster image data URL/],
            ["bare base64", png.toString("base64"), /raster image data URL/],
            ["HTTP URL", "https://example.test/image.png", /raster image data URL/],
            ["blob URL", "blob:example", /raster image data URL/],
            ["invalid alphabet", "data:image/png;base64,!VBORw0KGgo=", /Invalid base64/],
            ["missing padding", "data:image/png;base64,iVBORw0KGgo", /Invalid base64/],
            ["noncanonical padding bits", "data:image/png;base64,iVBORw0KGgp=", /Invalid base64/],
            ["signature mismatch", dataURL("jpeg", png), /match a supported raster image format/],
            ["empty byte input", new Uint8Array(), /between 1 byte and 32 MiB/],
        ] as const)("rejects %s before decoding or writing", async (_case, data, message) => {
            await expect(I.createInlayFromData(data)).rejects.toThrow(message);
            expect(create).not.toHaveBeenCalled();
            expect(assets.size).toBe(0);
        });

        test("rejects bytes above 32 MiB before decoding", async () => {
            const oversized = new Uint8Array(32 * 1024 * 1024 + 1);
            oversized.set(png);
            await expect(I.createInlayFromData(oversized)).rejects.toThrow(/32 MiB/);
            expect(create).not.toHaveBeenCalled();
        });

        test.each(["n".repeat(201), 42])("rejects an invalid name (%j) before decoding", async (name) => {
            await expect(I.createInlayFromData(new Uint8Array(png), { name: name as string })).rejects.toThrow(
                /Inlay name/,
            );
            expect(create).not.toHaveBeenCalled();
        });
    });

    test.each(["data:,", "data:image/png;base64,AQID"])(
        "reencodeImage rejects a failed canvas encoding (%s)",
        async (url) => {
            const img = makeImage(8, 4, true);
            img.decode = vi.fn(async () => {});
            stubImage(img);
            const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(url);
            try {
                await expect(I.reencodeImage(new Uint8Array([0xff, 0xd8]))).rejects.toThrow(/PNG/);
                expect(revoke).toHaveBeenCalledWith("blob:decode-1");
            } finally {
                encode.mockRestore();
            }
        },
    );

    test("reencodeImage rejects a missing canvas context before drawing", async () => {
        const img = makeImage(8, 4, true);
        img.decode = vi.fn(async () => {});
        stubImage(img);
        const canvas = origCreateElement("canvas");
        canvas.getContext = () => null;
        vi.mocked(document.createElement).mockReturnValueOnce(canvas);
        await expect(I.reencodeImage(new Uint8Array([0xff, 0xd8]))).rejects.toThrow(/PNG/);
    });

    test("reencodeImage revokes its URL after the decode, before drawing, and also when the decode fails", async () => {
        const png = Buffer.from("89504e470d0a1a0a", "hex");
        const toDataURL = vi
            .spyOn(HTMLCanvasElement.prototype, "toDataURL")
            .mockReturnValue(`data:image/png;base64,${png.toString("base64")}`);
        try {
            // Both made before the stub replaces `Image`.
            const img = makeImage(8, 4, true);
            const failing = makeImage(8, 4, false);
            img.decode = vi.fn(async () => {
                expect(revoke).not.toHaveBeenCalled();
            });
            stubImage(img);
            const out = await I.reencodeImage(new Uint8Array([0xff, 0xd8]));
            expect(Buffer.from(out)).toEqual(png);
            expect(revoke).toHaveBeenCalledWith("blob:decode-1");
            expect(revoke.mock.invocationCallOrder[0]).toBeLessThan(fakeCtx.drawImage.mock.invocationCallOrder[0]);

            revoke.mockClear();
            failing.decode = vi.fn(async () => {
                throw new Error("EncodingError");
            });
            stubImage(failing);
            await expect(I.reencodeImage(new Uint8Array([0xff, 0xd8]))).rejects.toThrow("EncodingError");
            expect(revoke).toHaveBeenCalledWith("blob:decode-1");
        } finally {
            toDataURL.mockRestore();
        }
    });
});

describe("writeInlayImage", () => {
    test("stores a PNG with the drawn size under the given id (or a new uuid) and waits for a loading image", async () => {
        expect(await I.writeInlayImage(makeImage(200, 100), { name: "photo.jpg", ext: "jpg", id: "custom-id" })).toBe(
            "custom-id",
        );
        expect(fake.data("inlays", "custom-id")).toMatchObject({
            ext: "png",
            height: 100,
            width: 200,
            name: "photo.jpg",
            type: "image",
        });
        expect(await I.writeInlayImage(makeImage(50, 50, true))).toBe("test-uuid-1234");
        expect(fake.data<InlayResource>("inlays", "test-uuid-1234")!.name).toBe("test-uuid-1234");
    });

    test("rejects an image that finished loading without pixels, and the id's queue moves on", async () => {
        const broken = makeImage(0, 0, true);
        await expect(I.writeInlayImage(broken, { id: "broken" })).rejects.toThrow(/could not be loaded/);
        await I.saveInlayedSignature("broken", { signatures: [], sourceFormat: 0, source: "after" });
        expect(fake.data<InlayResource>("inlays", "broken")!.type).toBe("signature");
    });

    test("stops where `check` throws: before anything, after hashing (no upload), or after the upload (no metadata)", async () => {
        // A server job's callback that was cancelled meanwhile: `check` runs at the start, after the
        // image loaded, before the media write (after hashing), and before the metadata write; a
        // throw there leaves nothing newer behind.
        const { writeAsset } = await import("../../../storage/assetClient");
        const setItem = writeAsset as unknown as { mock: { calls: unknown[][] } };
        const stopAt = (n: number) => {
            let calls = 0;
            return () => {
                if (++calls >= n) {
                    throw new Error("cancelled");
                }
            };
        };
        await expect(I.writeInlayImage(makeImage(4, 2, true), { id: "c1", check: stopAt(1) })).rejects.toThrow(
            "cancelled",
        );
        expect(setItem.mock.calls).toHaveLength(0);
        expect(fake.data("inlays", "c1")).toBeNull();
        // The media key is hashed before the presence check; a cancel there uploads nothing.
        await expect(I.writeInlayImage(makeImage(4, 2, true), { id: "c2", check: stopAt(4) })).rejects.toThrow(
            "cancelled",
        );
        expect(setItem.mock.calls).toHaveLength(0);
        expect(fake.data("inlays", "c2")).toBeNull();
        // A cancel during/after the presence check still uploads nothing and writes no metadata.
        await expect(I.writeInlayImage(makeImage(4, 2, true), { id: "c2b", check: stopAt(5) })).rejects.toThrow(
            "cancelled",
        );
        expect(setItem.mock.calls).toHaveLength(0);
        expect(fake.data("inlays", "c2b")).toBeNull();
        // A cancel after the upload writes no metadata (the bytes are content-addressed and inert).
        await expect(I.writeInlayImage(makeImage(4, 2, true), { id: "c3", check: stopAt(6) })).rejects.toThrow(
            "cancelled",
        );
        expect(setItem.mock.calls).toHaveLength(1);
        expect(fake.data("inlays", "c3")).toBeNull();
        // Without a cancel the same image lands, and the id's queue moved on.
        expect(await I.writeInlayImage(makeImage(4, 2, true), { id: "c3", check: () => {} })).toBe("c3");
        expect(fake.data<InlayResource>("inlays", "c3")).toMatchObject({ type: "image", width: 4, height: 2 });
    });

    test("checks server presence on a cold blobCache miss, skips upload when present, and falls back to upload on miss or check error", async () => {
        const { missingAssets, writeAsset } = await import("../../../storage/assetClient");
        const missingMock = vi.mocked(missingAssets);
        const writeMock = vi.mocked(writeAsset);

        const bytes = new TextEncoder().encode("already-on-server-cold");
        const key = `assets/inlay_${await sha256(bytes)}.wav`;
        // Present on the server, never cached in this tab's blobCache.
        assets.set(key, bytes);
        missingMock.mockClear();
        writeMock.mockClear();

        await I.setInlayAsset("cold-present", {
            data: blobOf("already-on-server-cold"),
            ext: "wav",
            type: "audio",
            name: "a",
        });
        expect(missingMock).toHaveBeenCalledWith([key]);
        expect(writeMock).not.toHaveBeenCalled();
        expect(fake.data<InlayResource>("inlays", "cold-present")).toMatchObject({ asset: key, type: "audio" });

        // Missing on server -> uploads once.
        const missingBytes = new TextEncoder().encode("missing-from-server-cold");
        const missingKey = `assets/inlay_${await sha256(missingBytes)}.wav`;
        missingMock.mockClear();
        writeMock.mockClear();
        await I.setInlayAsset("cold-missing", {
            data: blobOf("missing-from-server-cold"),
            ext: "wav",
            type: "audio",
            name: "b",
        });
        expect(missingMock).toHaveBeenCalledWith([missingKey]);
        expect(writeMock).toHaveBeenCalledTimes(1);
        expect(assets.has(missingKey)).toBe(true);

        // Presence check failure -> falls back to uploading.
        const errBytes = new TextEncoder().encode("presence-error-fallback");
        const errKey = `assets/inlay_${await sha256(errBytes)}.wav`;
        assets.set(errKey, errBytes);
        missingMock.mockRejectedValueOnce(new Error("offline"));
        writeMock.mockClear();
        await I.setInlayAsset("cold-error", {
            data: blobOf("presence-error-fallback"),
            ext: "wav",
            type: "audio",
            name: "c",
        });
        expect(writeMock).toHaveBeenCalledTimes(1);
        expect(fake.data<InlayResource>("inlays", "cold-error")).toMatchObject({ asset: errKey, type: "audio" });
    });

    test("output pixels never exceed 1024 * 1024 and the aspect ratio survives downscaling", async () => {
        await fc.assert(
            fc.asyncProperty(fc.integer({ min: 1, max: 10000 }), fc.integer({ min: 1, max: 10000 }), async (w, h) => {
                await I.writeInlayImage(makeImage(w, h), { id: "prop-img" });
                const stored = fake.data<InlayResource>("inlays", "prop-img")!;
                expect(stored.width! * stored.height!).toBeLessThanOrEqual(1024 * 1024);
                expect(stored.width).toBeGreaterThan(0);
                expect(stored.height).toBeGreaterThan(0);
                if (w * h <= 1024 * 1024) {
                    expect([stored.width, stored.height]).toEqual([w, h]);
                } else if (w > 1024 && h > 1024) {
                    expect(Math.abs(w / h - stored.width! / stored.height!) / (w / h)).toBeLessThan(0.01);
                }
            }),
            { numRuns: 40 },
        );
    });
});

// Live updates: another writer's inlay change reaches this tab as a feed notice
// (`noteRemoteInlay`) or a reconnect's listing (`reconcileInlays`); a read, a listing, or this tab's
// own write that overlaps one must not put an older copy back into the metadata cache. The fake's
// revisions are made real tokens here, since the cache compares them.
describe("live updates", () => {
    const EPOCH = "00000000-0000-4000-8000-000000000001";
    let counter = 0;
    /** Holds the next request whose path ends with `suffix` after it was answered (a snapshot of that moment). */
    const gate = { suffix: null as string | null, release: null as (() => void) | null };
    const sig = (text: string) => ({ name: "s", ext: "json", type: "signature" as const, text });
    const metaReads = (id: string) =>
        fake.requests.filter((r) => r.method === "GET" && r.path === `/api/resources/inlays/${id}`).length;

    beforeEach(() => {
        counter = 0;
        fake.epoch = EPOCH;
        client.setResourceEpoch(EPOCH);
        const set = fake.set.bind(fake);
        fake.set = (kind: string, id: string, data: unknown) => {
            set(kind, id, data);
            const token = `${EPOCH}:1:${++counter}`;
            fake.records.get(fake.key(kind, id))!.revision = token;
            return token;
        };
        gate.suffix = null;
        gate.release = null;
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const response = fake.fetch(path, init);
                if (gate.suffix !== null && path.endsWith(gate.suffix)) {
                    gate.suffix = null;
                    await new Promise<void>((resolve) => (gate.release = resolve));
                }
                return response;
            },
        };
    });

    const until = async (condition: () => boolean) => {
        for (let i = 0; i < 50 && !condition(); i += 1) {
            await Promise.resolve();
            await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
        }
        expect(condition()).toBe(true);
    };

    test("a notice drops cached metadata older than its revision, keeps one at or above it, and a deletion drops it", async () => {
        const r1 = fake.set("inlays", "a", sig("one"));
        expect((await I.getInlayMetadata("a"))?.text).toBe("one");
        I.noteRemoteInlay("a", r1);
        expect((await I.getInlayMetadata("a"))?.text).toBe("one");
        expect(metaReads("a")).toBe(1);
        const r2 = fake.set("inlays", "a", sig("two"));
        I.noteRemoteInlay("a", r2);
        expect((await I.getInlayMetadata("a"))?.text).toBe("two");
        expect(metaReads("a")).toBe(2);
        fake.delete("inlays", "a");
        I.noteRemoteInlay("a", null);
        expect(await I.getInlayMetadata("a")).toBeNull();
    });

    test("a notice during a metadata read: the read's older answer is not cached, the read asks again", async () => {
        fake.set("inlays", "a", sig("one"));
        gate.suffix = "/inlays/a";
        const reading = I.getInlayMetadata("a");
        await until(() => gate.release !== null);
        const r2 = fake.set("inlays", "a", sig("two"));
        I.noteRemoteInlay("a", r2);
        gate.release!();
        expect((await reading)?.text).toBe("two");
        expect(metaReads("a")).toBe(2);
        // The newer copy is cached.
        expect((await I.getInlayMetadata("a"))?.text).toBe("two");
        expect(metaReads("a")).toBe(2);
    });

    test("finishing a listing keeps a notice relevant to an older pending metadata read", async () => {
        fake.set("inlays", "a", sig("one"));
        gate.suffix = "/inlays/a";
        const reading = I.getInlayMetadata("a");
        await until(() => gate.release !== null);
        I.noteRemoteInlay("a", fake.set("inlays", "a", sig("two")));
        await I.listInlayAssets();
        gate.release!();
        expect((await reading)?.text).toBe("two");
        expect(metaReads("a")).toBe(2);
    });

    test("this tab's own write during a listing: the listing's older copy never replaces the written one", async () => {
        await I.saveInlayedSignature("sig", { signatures: [], sourceFormat: 0, source: "one" });
        gate.suffix = "kinds=inlays";
        const listing = I.listInlayAssets();
        await until(() => gate.release !== null);
        // The write's base is cached: it does not wait for the listing.
        await I.saveInlayedSignature("sig", { signatures: [], sourceFormat: 0, source: "two" });
        gate.release!();
        await listing;
        // The listing clears the cache it replaces and does not fill this id (it changed during the
        // listing), so the next read may ask the server again; it never serves the listed "one".
        expect(JSON.parse((await I.getInlayAsset("sig"))!.data).source).toBe("two");
    });

    test("a listing that began before a notice does not put that inlay's older copy back", async () => {
        fake.set("inlays", "a", sig("one"));
        fake.set("inlays", "b", sig("b"));
        gate.suffix = "kinds=inlays";
        const listing = I.listInlayAssets();
        await until(() => gate.release !== null);
        const r2 = fake.set("inlays", "a", sig("two"));
        I.noteRemoteInlay("a", r2);
        gate.release!();
        await listing;
        const before = metaReads("a");
        expect((await I.getInlayMetadata("a"))?.text).toBe("two");
        expect(metaReads("a")).toBe(before + 1);
        // The other inlay's listed copy was cached.
        expect((await I.getInlayMetadata("b"))?.text).toBe("b");
        expect(metaReads("b")).toBe(0);
    });

    test("a reconnect's listing drops metadata of removed and older inlays, keeps current ones, and forgets a listed miss", async () => {
        const ra = fake.set("inlays", "a", sig("a"));
        fake.set("inlays", "b", sig("b1"));
        fake.set("inlays", "gone", sig("gone"));
        for (const id of ["a", "b", "gone"]) {
            await I.getInlayMetadata(id);
        }
        expect(await I.getInlayMetadata("new")).toBeNull();
        const rb = fake.set("inlays", "b", sig("b2"));
        fake.delete("inlays", "gone");
        const rn = fake.set("inlays", "new", sig("new"));
        fake.requests.length = 0;
        I.reconcileInlays(
            new Map([
                ["a", ra],
                ["b", rb],
                ["new", rn],
            ]),
        );
        expect((await I.getInlayMetadata("a"))?.text).toBe("a");
        expect(metaReads("a")).toBe(0);
        expect((await I.getInlayMetadata("b"))?.text).toBe("b2");
        expect(await I.getInlayMetadata("gone")).toBeNull();
        expect((await I.getInlayMetadata("new"))?.text).toBe("new");
    });

    test("a reconnect during a metadata read keeps that read's answer out of the cache", async () => {
        fake.set("inlays", "a", sig("one"));
        gate.suffix = "/inlays/a";
        const reading = I.getInlayMetadata("a");
        await until(() => gate.release !== null);
        const revision = fake.set("inlays", "a", sig("two"));
        I.reconcileInlays(new Map([["a", revision]]));
        gate.release!();
        expect((await reading)?.text).toBe("two");
        expect((await I.getInlayMetadata("a"))?.text).toBe("two");
        expect(metaReads("a")).toBe(2);
    });
});

test.each(["present", "swept"])("checks a cached inlay's %s media before writing a new record", async (presence) => {
    const assetClient = await import("../../../storage/assetClient");
    await I.setInlayAsset("old", image(blobOf("cached media")));
    const key = fake.data<InlayResource>("inlays", "old")!.asset!;
    if (presence === "swept") assets.delete(key);
    vi.mocked(assetClient.writeAsset).mockClear();
    vi.mocked(assetClient.missingAssets).mockClear();
    const fetch = fake.fetch.bind(fake);
    const write = vi.spyOn(fake, "fetch").mockImplementation(async (url, init) => {
        if (url.includes("/inlays/new") && init?.method === "PUT") {
            expect(assetClient.missingAssets).toHaveBeenCalledWith([key]);
            expect(assets.get(key)).toEqual(new TextEncoder().encode("cached media"));
        }
        return fetch(url, init);
    });
    try {
        await I.setInlayAsset("new", image(blobOf("cached media")));
        expect(assetClient.writeAsset).toHaveBeenCalledTimes(presence === "swept" ? 1 : 0);
        expect(fake.data<InlayResource>("inlays", "new")!.asset).toBe(key);
    } finally {
        write.mockRestore();
    }
});

describe("writeInlayImage format, quality, and metadata options", () => {
    function minimalPng(chunks: { type: string; data: Uint8Array }[] = []): Uint8Array<ArrayBuffer> {
        const encChunk = (type: string, data: Uint8Array) => {
            const out = new Uint8Array(12 + data.length);
            const view = new DataView(out.buffer);
            view.setUint32(0, data.length, false);
            for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
            out.set(data, 8);
            view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length) as Buffer) >>> 0, false);
            return out;
        };
        const parts = [
            new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            encChunk("IHDR", new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
            ...chunks.map((c) => encChunk(c.type, c.data)),
            encChunk("IDAT", fflate.zlibSync(new Uint8Array([0, 0, 0, 0]))),
            encChunk("IEND", new Uint8Array(0)),
        ];
        const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
        let off = 0;
        for (const p of parts) {
            out.set(p, off);
            off += p.length;
        }
        return out;
    }

    beforeEach(() => {
        toBlobSpy.mockClear();
        delete fakeCtx.getImageData;
        delete fakeCtx.putImageData;
        toBlobHandler = (el, cb) => {
            cb(new Blob([`png:${el.width}x${el.height}`]));
        };
        records.resetRecords();
    });

    afterEach(() => {
        delete fakeCtx.getImageData;
        delete fakeCtx.putImageData;
        toBlobHandler = (el, cb) => {
            cb(new Blob([`png:${el.width}x${el.height}`]));
        };
        records.resetRecords();
    });

    test("encodes WebP with selected quality preset and flattens NAI alpha=254 pixels", async () => {
        records.replaceRecord(SECTION_KIND.memoryTranslateMedia, {
            inlayImageFormat: "webp",
            inlayImageQuality: "high",
            inlayPreserveMetadata: false,
        });
        const pixels = new Uint8ClampedArray([10, 20, 30, 254, 40, 50, 60, 255]);
        fakeCtx.getImageData = vi.fn(() => ({ data: pixels }));
        fakeCtx.putImageData = vi.fn();
        toBlobHandler = (_el, cb, type) => {
            cb(new Blob(["fake-webp"], { type: type ?? "image/png" }));
        };

        await I.writeInlayImage(makeImage(2, 1, true), { id: "webp-id" });

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(Function), "image/webp", 0.92);
        expect(fakeCtx.putImageData).toHaveBeenCalledTimes(1);
        expect(pixels[3]).toBe(255);
        expect(pixels[7]).toBe(255);
        const stored = fake.data<InlayResource>("inlays", "webp-id")!;
        expect(stored.ext).toBe("webp");
        expect(stored.asset).toMatch(/\.webp$/);
    });

    test("falls back from WebP to JPEG for opaque images when browser lacks WebP encoding", async () => {
        records.replaceRecord(SECTION_KIND.memoryTranslateMedia, {
            inlayImageFormat: "webp",
            inlayImageQuality: "balanced",
            inlayPreserveMetadata: false,
        });
        fakeCtx.getImageData = vi.fn(() => ({ data: new Uint8ClampedArray([10, 20, 30, 255]) }));
        toBlobHandler = (_el, cb, type) => {
            if (type === "image/webp") {
                cb(new Blob(["fallback-png"], { type: "image/png" }));
            } else {
                cb(new Blob(["fake-jpeg"], { type: type ?? "image/png" }));
            }
        };

        await I.writeInlayImage(makeImage(1, 1, true), { id: "fallback-jpeg" });

        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(Function), "image/webp", 0.85);
        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(Function), "image/jpeg", 0.85);
        expect(fake.data<InlayResource>("inlays", "fallback-jpeg")!.ext).toBe("jpeg");
    });

    test("keeps PNG when JPEG is selected and image has transparency", async () => {
        records.replaceRecord(SECTION_KIND.memoryTranslateMedia, {
            inlayImageFormat: "jpeg",
            inlayImageQuality: "low",
            inlayPreserveMetadata: false,
        });
        fakeCtx.getImageData = vi.fn(() => ({ data: new Uint8ClampedArray([10, 20, 30, 0]) }));
        toBlobHandler = (_el, cb, type) => {
            cb(new Blob(["fake-png"], { type: type ?? "image/png" }));
        };

        await I.writeInlayImage(makeImage(1, 1, true), { id: "transparent-png" });

        expect(toBlobSpy).toHaveBeenCalledTimes(1);
        expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Object), expect.any(Function), "image/png", undefined);
        expect(fake.data<InlayResource>("inlays", "transparent-png")!.ext).toBe("png");
    });

    test("preserves PNG tEXt metadata from sourceData when inlayPreserveMetadata is enabled", async () => {
        records.replaceRecord(SECTION_KIND.memoryTranslateMedia, {
            inlayImageFormat: "png",
            inlayImageQuality: "balanced",
            inlayPreserveMetadata: true,
        });
        const enc = new TextEncoder();
        const sourcePng = minimalPng([
            { type: "tEXt", data: new Uint8Array([...enc.encode("Software"), 0, ...enc.encode("NovelAI")]) },
        ]);
        const encodedPng = minimalPng();
        toBlobHandler = (_el, cb) => {
            cb(new Blob([encodedPng], { type: "image/png" }));
        };

        await I.writeInlayImage(makeImage(1, 1, true), { id: "meta-png", sourceData: sourcePng });

        const meta = fake.data<InlayResource>("inlays", "meta-png")!;
        const storedBytes = assets.get(meta.asset!)!;
        const { extractMetadataFromBytes } = await import("../inlayMetadata");
        expect(extractMetadataFromBytes(storedBytes).textChunks).toEqual({ Software: "NovelAI" });
    });
});
