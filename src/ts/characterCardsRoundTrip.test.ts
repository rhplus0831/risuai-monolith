import { captureCardAssets } from "./tests/importMocks";
import crc32 from "crc/crc32";
import * as fflate from "fflate";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { languageEnglish } from "src/lang/en";
import { languageKorean } from "src/lang/ko";
import { cardV2, cardV3, charx, exportedPngText } from "./storage/tests/importFixtures";
import { bootMutations, mutationSync, warmMutationGraph } from "./storage/tests/mutationStoresHarness";

// Card export round trips: a CharX archive's `embeded://` references name the members the zip writer
// actually wrote (sanitized, collision-renamed, and extensionless names included), a card's
// `depth_prompt` extension lands in the native field and the server record (JSON V3 and V2, CharX),
// and a PNG card exported from a portrait that carries other `tEXt` chunks is a CRC-valid PNG that
// keeps those chunks, drops the old card chunk, and imports back. The exporters, the zip writer, the
// PNG stream writer, the importers, and the store are real; dialogs, the asset store, image
// compression, and the RPack map fetch are isolated as in `characterCardsImport.test.ts`.

const { server, alerts, assets } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        confirm: vi.fn(async () => true),
        store: { set: vi.fn(), subscribe: vi.fn() },
    },
    assets: { saved: [] as Uint8Array[] },
}));

vi.mock("./storage/serverAuth", async () =>
    (await import("./storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
    }),
);
vi.mock("./alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertConfirm: alerts.confirm,
        alertStore: alerts.store,
    }),
);
vi.mock("./parser/parser.svelte", async () => (await import("src/ts/tests/importMocks")).createImportParserMock());
vi.mock("./process/index.svelte", () => ({}));
vi.mock("./translator/translator", () => ({ translateHTML: vi.fn() }));
vi.mock("./process/inlayScreen", () => ({ updateInlayScreen: vi.fn() }));
// The PNG branch of the real reencoder returns the bytes unchanged; the identity here matches it.
vi.mock("./process/files/inlays", () => ({
    reencodeImage: vi.fn(async (img: Uint8Array) => img),
    getInlayAsset: vi.fn(),
    writeInlayImage: vi.fn(),
}));
vi.mock("./tokenizer", () => ({ tokenize: vi.fn(async () => 0) }));

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const GIF = new Uint8Array([71, 73, 70, 56, 57, 97]);

async function boot() {
    vi.resetModules();
    const booted = await bootMutations((fake) => {
        server.current = fake;
    });
    const globalApi = await import("./globalApi.svelte");
    captureCardAssets(globalApi, assets.saved);
    const util = await import("./util");
    vi.spyOn(util, "sleep").mockResolvedValue(undefined);
    const media = await import("./media");
    vi.spyOn(media, "compressImage").mockImplementation(async (bytes: Uint8Array) => bytes);
    const cards = await import("./characterCards");
    const ids = () => booted.characterList().map((entry: any) => entry.chaId as string);
    /** The server record of the character added since `before`, after a save cycle. */
    const saved = async (before: string[]) => {
        const chaId = ids().find((id) => !before.includes(id))!;
        expect(chaId).toBeDefined();
        await booted.sync.flushResources();
        return booted.record("characters", chaId);
    };
    return { ...booted, cards, globalApi, ids, saved };
}

/** A character as the exporters read it, with the given extra assets. */
function fixtureCharacter(extra: Record<string, unknown> = {}) {
    return {
        name: "Roundtrip",
        type: "character",
        image: "assets/icon.png",
        desc: "description",
        firstMessage: "hello",
        globalLore: [],
        emotionImages: [],
        additionalAssets: [],
        customscript: [],
        triggerscript: [],
        bias: [],
        viewScreen: "none",
        utilityBot: false,
        sdData: {},
        additionalData: { creator: "test", character_version: "1" },
        ...extra,
    } as any;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
    const typeBytes = new TextEncoder().encode(type);
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, data.byteLength);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(Buffer.concat([typeBytes, data])) >>> 0);
    return Buffer.concat([length, typeBytes, data, crc]);
}

/** A PNG with an `IHDR` placeholder and one raw `tEXt` chunk per entry, in order. */
function portrait(text: [string, string][]): Uint8Array {
    const encoder = new TextEncoder();
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk("IHDR", new Uint8Array(13)),
        ...text.map(([key, value]) =>
            pngChunk("tEXt", Buffer.concat([encoder.encode(key), new Uint8Array([0]), encoder.encode(value)])),
        ),
        pngChunk("IEND", new Uint8Array(0)),
    ]);
}

beforeAll(
    () =>
        warmMutationGraph(() =>
            Promise.all([
                import("./storage/database.svelte"),
                import("./globalApi.svelte"),
                import("./util"),
                import("./media"),
                import("./characterCards"),
                import("./process/processzip"),
            ]),
        ),
    60_000,
);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn() });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    assets.saved.length = 0;
});

afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close();
});

describe("CharXImporter asset admission", () => {
    it("rejects parse and done with the original ZIP decoder error and clears assets while aborting pending uploads", async () => {
        const { globalApi } = await boot();
        const { CharXImporter } = await import("./process/processzip");
        const bytes = fflate.zipSync(
            {
                "card.json": encode(cardV3("Broken ZIP")),
                "module.risum": new Uint8Array([1]),
                "assets/saved.png": new Uint8Array([1]),
                "assets/pending.png": new Uint8Array([2]),
                "assets/broken.png": new Uint8Array([3]),
            },
            { level: 0 },
        );
        const brokenHeader = Buffer.from(bytes).indexOf("assets/broken.png") - 30;
        // An unsupported compression method makes fflate call ondata with its ZIP error and null data.
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint16(brokenHeader + 8, 0xffff, true);

        let startUpload!: () => void;
        const started = new Promise<void>((resolve) => {
            startUpload = resolve;
        });
        let finishUpload!: (key: string) => void;
        let abortUpload!: (error: unknown) => void;
        const pending = new Promise<string>((resolve, reject) => {
            finishUpload = resolve;
            abortUpload = reject;
        });
        let uploadSignal: AbortSignal | undefined;
        let uploadStopped = false;
        vi.mocked(globalApi.saveAsset).mockImplementation(async (data, _id, _name, options) => {
            if (data[0] === 1) return "assets/already-saved.png";
            uploadSignal = options?.signal;
            uploadSignal?.addEventListener("abort", () => abortUpload(uploadSignal!.reason), { once: true });
            startUpload();
            try {
                return await pending;
            } finally {
                uploadStopped = true;
            }
        });

        const importer = new CharXImporter();
        let zipError: Error | undefined;
        const handle = importer.unzip.onfile!;
        importer.unzip.onfile = (file) => {
            const start = file.start.bind(file);
            file.start = () => {
                const ondata = file.ondata!;
                file.ondata = (error, data, final) => {
                    if (error) {
                        zipError = error;
                        expect(data).toBeNull();
                    }
                    ondata(error, data, final);
                };
                start();
            };
            handle(file);
        };
        let input!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                input = controller;
            },
        });
        // Observe rejection immediately; feed the bad entry only after a save is registered and another is pending.
        const parsing = importer.parse(stream).catch((error: unknown) => error);
        try {
            input.enqueue(bytes.subarray(0, brokenHeader));
            await started;
            await vi.advanceTimersByTimeAsync(0);
            expect(importer.assets).toEqual({ "assets/saved.png": "assets/already-saved.png" });
            expect(uploadStopped).toBe(false);

            input.enqueue(bytes.subarray(brokenHeader));
            const failure = await parsing;
            expect(zipError).toBeInstanceOf(Error);
            expect(failure).not.toBeInstanceOf(TypeError);
            expect(failure).toBe(zipError);
            await expect(importer.done()).rejects.toBe(zipError);
            expect(uploadSignal?.aborted).toBe(true);
            expect(uploadStopped).toBe(true);
            expect(importer.assets).toEqual({});
        } finally {
            finishUpload("assets/late-save.png");
        }
    });

    it("holds about ten decoded unsaved assets while uploads of forty 96 KiB entries are stalled", async () => {
        const { globalApi } = await boot();
        const { CharXImporter, CharXWriter } = await import("./process/processzip");
        const output = new globalApi.VirtualWriter();
        const writer = new CharXWriter(output);
        for (let i = 0; i < 40; i++) {
            // Each entry stays larger than a 64 KiB feed slice in the zip (level 0 keeps the
            // deflate stream stored), so a single synchronous unzip push cannot complete more than
            // one asset.
            // These deterministic bytes cannot contain a PK ZIP signature. Level 0 still keeps
            // all 96 KiB in the archive, preserving the feed-slice and backpressure checks.
            const data = new Uint8Array(96 * 1024).fill(i);
            await writer.write(`assets/${i}.png`, data, 0);
        }
        await writer.write("card.json", JSON.stringify(cardV3("Backpressure")));
        await writer.end();
        let release!: () => void;
        const stalled = new Promise<void>((resolve) => {
            release = resolve;
        });
        vi.mocked(globalApi.saveAsset).mockImplementation(async (data) => {
            await stalled;
            return `assets/saved-${data[0]}.png`;
        });
        const importer = new CharXImporter();
        // Observe completed decodes at the real unzip boundary. Counting saves alone would miss
        // decoded buffers retained by items waiting for admission to the save queue.
        let decoded = 0;
        const handle = importer.unzip.onfile!;
        importer.unzip.onfile = (file) => {
            handle(file);
            if (file.ondata && file.name.startsWith("assets/")) {
                const ondata = file.ondata;
                file.ondata = (error, data, final) => {
                    if (final) decoded++;
                    ondata(error, data, final);
                };
            }
        };
        let parsed = false;
        const parsing = importer.parse(output.buf.buffer).then(() => {
            parsed = true;
        });
        await vi.advanceTimersByTimeAsync(0);
        const beforeRelease = { decoded, saves: vi.mocked(globalApi.saveAsset).mock.calls.length, parsed };
        release();
        await parsing;
        await importer.done();
        expect(beforeRelease.saves).toBe(10);
        expect(beforeRelease.parsed).toBe(false);
        // Keep the allowance for entries completed by one synchronous feed slice.
        expect(beforeRelease.decoded).toBeLessThanOrEqual(12);
        expect(Object.keys(importer.assets)).toHaveLength(40);
        expect(JSON.parse(importer.cardData!).data.name).toBe("Backpressure");
    });

    it("skips a header-sized 50 MiB asset before decoding and lists it in excludedFiles", async () => {
        const { globalApi } = await boot();
        const { CharXImporter, CharXWriter } = await import("./process/processzip");
        const output = new globalApi.VirtualWriter();
        const writer = new CharXWriter(output);
        const name = await writer.write("assets/oversized.png", new Uint8Array(1024), 6);
        await writer.write("card.json", JSON.stringify(cardV3("Size limit")));
        await writer.end();
        const bytes = output.buf.buffer;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const central = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        expect(central).toBeGreaterThan(0);
        // CharXWriter streams with a trailing size descriptor. Supply the sizes in the first
        // local header, as a non-streaming zip producer does. The deliberately small payload is
        // a tripwire: a header-rejected file must never be inflated or reach saveAsset.
        view.setUint16(6, view.getUint16(6, true) & ~8, true);
        view.setUint32(18, view.getUint32(central + 20, true), true);
        view.setUint32(22, 50 * 1024 * 1024, true);
        view.setUint32(central + 24, 50 * 1024 * 1024, true);
        const importer = new CharXImporter();
        const handle = importer.unzip.onfile!;
        const starts = vi.fn();
        const sizes: number[] = [];
        importer.unzip.onfile = (file) => {
            if (file.name === name) {
                sizes.push(file.originalSize!);
                const start = file.start.bind(file);
                file.start = () => {
                    starts();
                    start();
                };
            }
            handle(file);
        };
        await importer.parse(bytes);
        await importer.done();
        expect(sizes).toEqual([50 * 1024 * 1024]);
        expect(importer.excludedFiles).toEqual([name]);
        expect(starts).not.toHaveBeenCalled();
        expect(globalApi.saveAsset).not.toHaveBeenCalled();
        expect(importer.assets).toEqual({});
        expect(JSON.parse(importer.cardData!).data.name).toBe("Size limit");
    });
});

describe("CharX export names its assets as the zip writer wrote them", () => {
    it("sanitized, colliding, and extensionless names import back through the app's own importer", async () => {
        const app = await boot();
        // The portrait is read alone; the assets come through the batch read, one record per asked
        // key.
        vi.spyOn(app.globalApi, "readImage").mockResolvedValue(GIF);
        vi.spyOn(app.globalApi, "loadAssets").mockImplementation(async (keys) => keys.map(() => GIF));
        const char = fixtureCharacter({
            additionalAssets: [
                ["smile?", "assets/smile.gif", "gif"],
                ["a?", "assets/a.gif", "png"],
                ["a_", "assets/b.gif", "png"],
            ],
            // A CC asset keeps an empty `ext` (an extra asset's empty ext becomes `png`).
            ccAssets: [
                { type: "background", uri: "assets/c.gif", name: "bare", ext: "" },
                { type: "background", uri: "assets/d.gif", name: "scenes/", ext: "" },
            ],
        });
        const writer = new app.globalApi.VirtualWriter();
        await app.cards.exportCharacterCard(char, "charx", { spec: "v3", writer });
        expect(alerts.error).not.toHaveBeenCalled();
        const bytes = writer.buf.buffer;
        const zip = fflate.unzipSync(bytes);
        const card = JSON.parse(new TextDecoder().decode(zip["card.json"]));
        const uriOf = (name: string) => card.data.assets.find((asset: any) => asset.name === name)?.uri;
        expect(["smile?", "a?", "a_", "bare", "scenes/"].map(uriOf)).toEqual([
            "embeded://assets/other/image/smile_.gif",
            "embeded://assets/other/image/a_.png",
            "embeded://assets/other/image/a__1.png",
            "embeded://assets/background/other/bare",
            // A name ending in `/` would be a folder, which importers ignore.
            "embeded://assets/background/other/scenes",
        ]);
        for (const asset of card.data.assets) {
            if (asset.uri.startsWith("embeded://")) {
                expect(zip[asset.uri.slice("embeded://".length)], asset.uri).toBeDefined();
            }
        }
        const imported = await app.cards.importCharacterProcess({
            name: "roundtrip.charx",
            data: bytes,
            returnCharacter: true,
        });
        expect(imported).toMatchObject({
            name: "Roundtrip",
            additionalAssets: [
                ["smile?", expect.stringMatching(/^asset-\d+$/), "gif"],
                ["a?", expect.stringMatching(/^asset-\d+$/), "png"],
                ["a_", expect.stringMatching(/^asset-\d+$/), "png"],
            ],
        });
        for (const name of ["bare", "scenes/"]) {
            expect((imported as any).ccAssets).toContainEqual({
                type: "background",
                name,
                ext: "",
                uri: expect.stringMatching(/^asset-\d+$/),
            });
        }
    });
});

it("imports version and toggle text for the editor and V3 export, including older cards", async () => {
    const app = await boot();
    const toggle = "weather=Weather";
    for (const [card, version, toggles] of [
        [cardV2("Missing", { character_version: undefined }), "", ""],
        [cardV3("No extensions", { extensions: undefined }), "1", ""],
        [cardV3("Legacy", { character_version: null }, { toggles: {} }), "", ""],
        [cardV2("Numeric", { character_version: 0 }, { toggles: toggle }), "0", toggle],
    ] as const) {
        const before = app.ids();
        await app.cards.importCharacterProcess({ name: "card.json", data: encode(card) });
        const saved = await app.saved(before);
        expect.soft(saved, card.data.name).toMatchObject({
            characterVersion: version,
            additionalData: { character_version: version },
            customModuleToggle: toggles,
        });
        expect.soft(app.cards.createBaseV3(saved).data, card.data.name).toMatchObject({
            character_version: version,
            extensions: { risuai: { toggles } },
        });
    }
});

it("exports empty text for missing versions and legacy object toggles", async () => {
    const app = await boot();
    const char = fixtureCharacter({ additionalData: {}, customModuleToggle: {} });
    vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
    const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
    await app.cards.exportCharacterCard(char, "json", { spec: "v2", writer: new app.globalApi.VirtualWriter() });
    const v2 = JSON.parse(new TextDecoder().decode(download.mock.calls[0][1] as Uint8Array));
    expect.soft(v2.data.character_version).toBe("");
    expect(app.cards.createBaseV3(char).data).toMatchObject({
        character_version: "",
        extensions: { risuai: { toggles: "" } },
    });
});

describe("a card's depth prompt survives import", () => {
    const depthPrompt = { depth: 2, prompt: "DEPTH_INSTRUCTION" };

    it("a V3 JSON card the app exported stores the prompt and depth on the server", async () => {
        const app = await boot();
        const card = app.cards.createBaseV3(fixtureCharacter({ depth_prompt: depthPrompt }));
        expect(card.data.extensions.depth_prompt).toEqual(depthPrompt);
        const before = app.ids();
        await app.cards.importCharacterProcess({ name: "depth.json", data: encode(card) });
        expect((await app.saved(before)).depth_prompt).toEqual(depthPrompt);
    });

    it("a V2 JSON card and a CharX card carry it too; only the depth and the prompt are kept", async () => {
        const app = await boot();
        let before = app.ids();
        const v2 = cardV2("DepthV2", { extensions: { depth_prompt: { ...depthPrompt, role: "system" } } });
        await app.cards.importCharacterProcess({ name: "depth-v2.json", data: encode(v2) });
        expect((await app.saved(before)).depth_prompt).toEqual(depthPrompt);
        before = app.ids();
        const v3 = cardV3("DepthCharx", { extensions: { depth_prompt: { depth: 4, prompt: "FROM_CHARX" } } });
        await app.cards.importCharacterProcess({ name: "depth.charx", data: charx(v3) });
        expect((await app.saved(before)).depth_prompt).toEqual({ depth: 4, prompt: "FROM_CHARX" });
    });

    it("a malformed extension leaves the default", async () => {
        const app = await boot();
        const before = app.ids();
        const card = cardV3("BadDepth", { extensions: { depth_prompt: { depth: "2", prompt: "x" } } });
        await app.cards.importCharacterProcess({ name: "bad-depth.json", data: encode(card) });
        expect((await app.saved(before)).depth_prompt).toEqual({ depth: 0, prompt: "" });
    });
});

it.each(["json", "png", "charx"] as const)(
    "round-trips VITS bytes and file mappings with Structured Memory instructions through V3 %s",
    async (type) => {
        const app = await boot();
        const instructions = "Keep speaker identities.\nPreserve 한글 and literal {{char}}.";
        const files = { "voice.onnx": "assets/voice.bin", "config.json": "assets/config.json" };
        const source = new Map([
            [files["voice.onnx"], new Uint8Array([0, 255, 17, 128, 42])],
            [files["config.json"], encode({ speaker: "한글", scale: 0.75 })],
        ]);
        const saved = new Map<string, Uint8Array>();
        vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
        vi.spyOn(app.globalApi, "loadAssets").mockImplementation(async (keys) => keys.map((key) => source.get(key)!));
        vi.mocked(app.globalApi.saveAsset).mockImplementation(async (bytes) => {
            const key = `assets/imported-${saved.size}.bin`;
            saved.set(key, new Uint8Array(bytes));
            return key;
        });
        // Data-URI/PNG imports use batch saves; give different payloads distinct real asset keys.
        vi.spyOn(app.globalApi, "assetKey").mockImplementation(
            async (bytes) => `assets/${Buffer.from(bytes).toString("hex")}.bin`,
        );
        vi.spyOn(app.globalApi, "saveAssetBatch").mockImplementation(async (items) => {
            for (const { key, bytes } of items) saved.set(key, new Uint8Array(bytes));
        });
        const media = await import("./media");
        // A binary routed through image compression must fail the byte comparison.
        vi.mocked(media.compressImage).mockImplementation(async (bytes) =>
            [...source.values()].some((value) => Buffer.from(value).equals(Buffer.from(bytes)))
                ? new Uint8Array([99])
                : bytes,
        );
        const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
        const writer = new app.globalApi.VirtualWriter();
        await app.cards.exportCharacterCard(
            fixtureCharacter({
                ttsMode: "vits",
                vits: { id: "voice", name: "Voice", files },
                structuredMemoryInstructions: instructions,
            }),
            type,
            { spec: "v3", writer },
        );
        const data = type === "json" ? (download.mock.calls[0][1] as Uint8Array) : writer.buf.buffer;
        const before = app.ids();
        await app.cards.importCharacterProcess({ name: `voice.${type}`, data });
        const imported = await app.saved(before);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(imported.ttsMode).toBe("vits");
        expect(imported.structuredMemoryInstructions).toBe(instructions);
        expect(Object.keys(imported.vits.files).sort()).toEqual(Object.keys(files).sort());
        for (const [name, key] of Object.entries(files)) {
            expect(saved.get(imported.vits.files[name]), name).toEqual(source.get(key));
        }
        expect(imported.ccAssets ?? []).toEqual([]);
    },
);

it("round-trips Structured Memory instructions through V2 JSON", async () => {
    const app = await boot();
    vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
    const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
    const instructions = "Remember commitments.\nKeep 한글 and {{user}} intact.";
    await app.cards.exportCharacterCard(fixtureCharacter({ structuredMemoryInstructions: instructions }), "json", {
        spec: "v2",
        writer: new app.globalApi.VirtualWriter(),
    });
    const before = app.ids();
    await app.cards.importCharacterProcess({ name: "memory-v2.json", data: download.mock.calls[0][1] as Uint8Array });
    expect((await app.saved(before)).structuredMemoryInstructions).toBe(instructions);
    expect(alerts.error).not.toHaveBeenCalled();
});

it("says in the help of the Structured Memory instructions that an exported card carries them", async () => {
    const app = await boot();
    vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
    const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
    await app.cards.exportCharacterCard(fixtureCharacter({ structuredMemoryInstructions: "Track the key." }), "json", {
        spec: "v3",
        writer: new app.globalApi.VirtualWriter(),
    });
    expect(Buffer.from(download.mock.calls[0][1] as Uint8Array).toString()).toContain("Track the key.");

    const help = [languageEnglish, languageKorean].map(
        ({ structuredMemory }) => structuredMemory.settingsTab.ownerInstructionsHelp,
    );
    expect(help[0]).toContain("Stored on this server and included in every card you export.");
    expect(help[1]).toContain("이 서버에 저장되며, 내보내는 모든 카드에 포함됩니다.");
});

it("preserves current lore text through V3 PNG/JSON and V2 PNG, while unversioned cards still migrate", async () => {
    const app = await boot();
    vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
    vi.spyOn(app.globalApi, "saveAssetBatch").mockImplementation(async (items) => {
        for (const { bytes } of items) assets.saved.push(bytes);
    });
    const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
    const content = "Keep literal <user> and <char> tags.\n@@end";
    const lore = {
        bookVersion: 2,
        key: "example",
        secondkey: "",
        insertorder: 100,
        comment: "Literal tags",
        content,
        mode: "normal",
        alwaysActive: true,
        selective: false,
    };
    for (const [spec, type] of [
        ["v3", "png"],
        ["v3", "json"],
        ["v2", "png"],
    ] as const) {
        const writer = new app.globalApi.VirtualWriter();
        await app.cards.exportCharacterCard(fixtureCharacter({ globalLore: [{ ...lore }] }), type, { spec, writer });
        const data = type === "json" ? (download.mock.calls.at(-1)![1] as Uint8Array) : writer.buf.buffer;
        const before = app.ids();
        await app.cards.importCharacterProcess({ name: `lore-${spec}.${type}`, data });
        expect((await app.saved(before)).globalLore, `${spec} ${type}`).toEqual([
            expect.objectContaining({ content, bookVersion: 2 }),
        ]);
    }

    // Older cards lack the native version extension and still need the creation migration.
    const legacy = JSON.parse(new TextDecoder().decode(download.mock.calls[0][1] as Uint8Array));
    delete legacy.data.character_book.entries[0].extensions.risu_bookVersion;
    const before = app.ids();
    await app.cards.importCharacterProcess({ name: "legacy-lore.json", data: encode(legacy) });
    expect((await app.saved(before)).globalLore).toEqual([
        expect.objectContaining({ content: "Keep literal {{user}} and {{char}} tags.\n@@depth 0", bookVersion: 2 }),
    ]);
    expect(alerts.error).not.toHaveBeenCalled();
});

it.each(["png", "json"] as const)("preserves regex lore through V2 %s export and import", async (type) => {
    const app = await boot();
    vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
    const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
    const writer = new app.globalApi.VirtualWriter();
    const lore = {
        key: "/harbou?r/i",
        comment: "Harbor",
        content: "The fog rolls in.",
        useRegex: true,
        bookVersion: 2,
    };
    await app.cards.exportCharacterCard(fixtureCharacter({ globalLore: [lore] }), type, { spec: "v2", writer });

    const bytes = type === "json" ? (download.mock.calls[0][1] as Uint8Array) : writer.buf.buffer;
    const json =
        type === "json"
            ? new TextDecoder().decode(bytes)
            : Buffer.from(exportedPngText(bytes).chara, "base64").toString("utf-8");
    expect.soft(JSON.parse(json).data.character_book.entries).toMatchObject([{ use_regex: true, keys: [lore.key] }]);
    const before = app.ids();
    await app.cards.importCharacterProcess({ name: `regex.${type}`, data: bytes });
    expect((await app.saved(before)).globalLore).toMatchObject([lore]);
});

describe("a stored picture that was a card or persona file", () => {
    const base64 = (text: string) => Buffer.from(text).toString("base64");
    const own: [string, string][] = [
        ["Comment", "Painted by me"],
        ["parameters", "steps: 20, sampler: euler"],
    ];
    const foreign: [string, string][] = [
        ["chara", base64(JSON.stringify(cardV2("Private card")))],
        ["ccv3", base64(JSON.stringify(cardV3("Private card")))],
        ["persona", base64(JSON.stringify({ name: "Me", personaPrompt: "Private persona" }))],
        ["chara-ext-asset_:1", base64("A private picture")],
    ];

    // `compressImage` answers its input here, as it does with image compression off.
    async function exported(type: "charx" | "png" | "json") {
        const app = await boot();
        const stored = portrait([...foreign, ["Unknown", "Kept in the picture"], ...own]);
        vi.spyOn(app.globalApi, "readImage").mockResolvedValue(stored);
        vi.spyOn(app.globalApi, "loadAssets").mockImplementation(async (keys) => keys.map(() => stored));
        const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
        const writer = new app.globalApi.VirtualWriter();
        const char = fixtureCharacter({ emotionImages: [["smile", "assets/smile.png"]] });
        await app.cards.exportCharacterCard(char, type, { spec: "v3", writer });
        return type === "json" ? (download.mock.calls[0][1] as Uint8Array) : writer.buf.buffer;
    }

    it("gives a CharX card's metadata files only its own text", async () => {
        const zip = fflate.unzipSync(await exported("charx"));
        const metadata = Object.keys(zip).filter((name) => name.startsWith("x_meta/"));
        expect(metadata.sort()).toEqual(["x_meta/main.json", "x_meta/smile.json"]);
        for (const name of metadata) {
            expect(JSON.parse(new TextDecoder().decode(zip[name])), name).toEqual(Object.fromEntries(own));
        }
    });

    it.each(["charx", "png", "json"] as const)("is embedded in a V3 %s card without that file's text", async (type) => {
        const bytes = await exported(type);
        let pictures: Uint8Array[];
        if (type === "charx") {
            const zip = fflate.unzipSync(bytes);
            pictures = Object.keys(zip)
                .filter((name) => name.startsWith("assets/"))
                .map((name) => zip[name]);
        } else if (type === "png") {
            pictures = [Buffer.from(exportedPngText(bytes)["chara-ext-asset_:1"], "base64")];
        } else {
            const card = JSON.parse(new TextDecoder().decode(bytes));
            pictures = card.data.assets.map(({ uri }: { uri: string }) => Buffer.from(uri.split(",")[1], "base64"));
        }
        expect(pictures).toHaveLength(type === "png" ? 1 : 2);
        const clean = Buffer.from(portrait([["Unknown", "Kept in the picture"], ...own]));
        for (const picture of pictures) {
            expect(clean.equals(Buffer.from(picture))).toBe(true);
        }
    });
});

describe("PNG export from a portrait with other text chunks", () => {
    const text: [string, string][] = [
        ["Comment", "Synthetic portrait"],
        ["parameters", "steps: 20, sampler: euler"],
        ["chara", Buffer.from(JSON.stringify(cardV2("Old"))).toString("base64")],
    ];

    async function exported(spec: "v2" | "v3", foreign: [string, string][] = []) {
        const app = await boot();
        vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([...foreign, ...text]));
        const writer = new app.globalApi.VirtualWriter();
        await app.cards.exportCharacterCard(fixtureCharacter({ name: "PNG roundtrip" }), "png", { spec, writer });
        expect(alerts.error).not.toHaveBeenCalled();
        return { ...app, output: writer.buf.buffer };
    }

    it("a V3 card keeps the Comment and parameters chunks, drops the old card chunk, and imports back", async () => {
        const app = await exported("v3");
        const chunks = exportedPngText(app.output);
        expect(Object.keys(chunks).sort()).toEqual(["Comment", "ccv3", "parameters"]);
        expect(chunks.Comment).toBe("Synthetic portrait");
        expect(chunks.parameters).toBe("steps: 20, sampler: euler");
        const before = app.ids();
        const id = await app.cards.importCharacterProcess({ name: "roundtrip.png", data: app.output });
        expect(typeof id).toBe("string");
        expect(app.ids()).toHaveLength(before.length + 1);
        expect(app.character(id!).name).toBe("PNG roundtrip");
    });

    it("a V2 card is CRC-valid with its Comment chunk kept and one chara chunk", async () => {
        const app = await exported("v2");
        const chunks = exportedPngText(app.output);
        expect(Object.keys(chunks).sort()).toEqual(["Comment", "chara", "parameters"]);
        expect(chunks.Comment).toBe("Synthetic portrait");
        expect(chunks.parameters).toBe("steps: 20, sampler: euler");
        expect(JSON.parse(Buffer.from(chunks.chara, "base64").toString("utf-8")).data.name).toBe("PNG roundtrip");
    });

    it.each([
        ["v3", "ccv3"],
        ["v2", "chara"],
    ] as const)(
        "a %s card leaves out the persona and the assets of the file a stored portrait came from",
        async (spec, key) => {
            const persona = { name: "Me", personaPrompt: "Only for my own chats", note: "" };
            const app = await exported(spec, [
                ["persona", Buffer.from(JSON.stringify(persona)).toString("base64")],
                ["chara-ext-asset_:9", Buffer.from("Another card's picture").toString("base64")],
            ]);
            expect(Object.keys(exportedPngText(app.output)).sort()).toEqual(["Comment", key, "parameters"].sort());
        },
    );
});

describe("onboarding card round trip", () => {
    const onboarding = {
        enabled: true,
        mode: "html" as const,
        title: "Welcome",
        description: "Configure chat",
        html: '<button risu-change-var-name="route" risu-change-var-value="a">A</button>',
        fullCustomHTML: true,
        floatingButton: true,
        floatingButtonHTML: "<span>Setup</span>",
        questions: [
            {
                id: "q-1",
                title: "Role",
                description: "",
                type: "single" as const,
                varName: "role",
                required: true,
                placeholder: "",
                options: [{ label: "Mage", value: "mage" }],
            },
        ],
    };

    it.each([
        ["v3", "json"],
        ["v3", "png"],
        ["v3", "charx"],
        ["v2", "png"],
    ] as const)("round-trips extensions.risuai.onboarding through %s %s", async (spec, type) => {
        const app = await boot();
        vi.spyOn(app.globalApi, "readImage").mockResolvedValue(portrait([]));
        const download = vi.spyOn(app.globalApi, "downloadFile").mockResolvedValue(undefined);
        const writer = new app.globalApi.VirtualWriter();
        await app.cards.exportCharacterCard(fixtureCharacter({ name: "Onboarder", onboarding }), type, {
            spec,
            writer,
        });
        expect(alerts.error).not.toHaveBeenCalled();

        const data = type === "json" ? (download.mock.calls[0][1] as Uint8Array) : writer.buf.buffer;
        const before = app.ids();
        const id = await app.cards.importCharacterProcess({
            name: `onboarding.${type}`,
            data,
        });
        expect(typeof id).toBe("string");
        expect((await app.saved(before)).onboarding).toEqual(onboarding);
    });
});
