import { afterAll, afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { cardV3, charx, pngWithText } from "./storage/tests/importFixtures";
import { bootMutations, mutationSync, warmMutationGraph } from "./storage/tests/mutationStoresHarness";

const boundary = vi.hoisted(() => ({ fetch: vi.fn(), error: vi.fn() }));
vi.mock("./storage/serverAuth", async () =>
    (await import("./storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: boundary.fetch }),
);
vi.mock("./alert", async () =>
    (await import("./tests/alertMock")).createAlertMock({
        alertError: boundary.error,
        alertConfirm: vi.fn(async () => true),
    }),
);
vi.mock("./process/files/inlays", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./process/files/inlays")>()),
    reencodeImage: vi.fn(async (image: Uint8Array) => image),
}));
// Vite's browser condition selects ws/browser.js in happy-dom; the real HTTP app needs Node's server export.
vi.mock("ws", async () => {
    const ws = (await import("node:module")).createRequire(import.meta.url)("ws");
    return { ...ws, default: ws };
});
// A computed server import keeps the client's type check out of the server's sources.
const SERVER_SUPPORT = "../../server/src/tests/testSupport.ts";

let booted: Awaited<ReturnType<typeof bootMutations>> | undefined;
const originalBuffer = globalThis.Buffer;
beforeAll(async () => {
    await warmMutationGraph(() => import("./characterCards"));
    await import(/* @vite-ignore */ SERVER_SUPPORT);
}, 60_000);
afterAll(() => {
    globalThis.Buffer = originalBuffer;
});
beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    vi.stubGlobal("location", new URL("http://localhost/"));
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
});
afterEach(() => {
    mutationSync.stopAll();
    booted?.fake.close();
    booted = undefined;
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

it.each(["present", "missing"])("claims server-imported card keys at the record boundary when %s", async (state) => {
    booted = await bootMutations((fake) => boundary.fetch.mockImplementation((url, init) => fake.fetch(url, init)));
    const b = booted;
    const before = b.characterList().map((c) => c.chaId);
    const checked: string[][] = [];
    boundary.fetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
        if (url === "/api/assets/missing") {
            const { names } = JSON.parse(init.body as string);
            checked.push(names);
            expect(b.characterList().map((c) => c.chaId)).toEqual(before);
            return Response.json({ missing: state === "missing" ? names : [] });
        }
        return b.fake.fetch(url, init);
    });
    const util = await import("./util");
    vi.spyOn(util, "sleep").mockResolvedValue(undefined);
    const cards = await import("./characterCards");
    const bytes = new TextEncoder().encode("imported backdrop");
    const archive = charx(
        cardV3("Claimed card", {
            assets: [{ type: "x-risu-asset", name: "Backdrop", uri: "embeded://assets/backdrop.png", ext: "png" }],
        }),
        { "assets/backdrop.png": bytes },
    );
    const result = await cards.importCharacterProcess({
        name: "claimed.charx",
        data: new File([new Uint8Array(archive)], "claimed.charx"),
    });
    const key = `assets/${Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")}.png`;
    expect(checked).toEqual([[key]]);
    if (state === "missing") {
        expect(result).toBeNull();
        expect(b.characterList().map((c) => c.chaId)).toEqual(before);
        expect(boundary.error).toHaveBeenCalledWith(language.errors.cardAssetsUnavailable);
    } else {
        expect(result).toEqual(expect.any(String));
        expect(b.characterList()).toHaveLength(before.length + 1);
        expect(boundary.error).not.toHaveBeenCalled();
        await b.sync.flushResources();
        expect(b.fake.record("characters", result as string)?.data).toMatchObject({
            additionalAssets: [["Backdrop", key, "png"]],
        });
    }
});

it.each(["charx", "png"] as const)(
    "imports the app's own %s export of a character with a missing asset",
    async (type) => {
        // The server's code needs Node's Buffer, which the tab's boot replaces with its polyfill.
        const { Buffer: NodeBuffer } = await import("node:buffer");
        const { createResourceTestClient } = await import(/* @vite-ignore */ SERVER_SUPPORT);
        globalThis.Buffer = NodeBuffer;
        const server = await createResourceTestClient();
        onTestFinished(() => server.close());
        booted = await bootMutations((fake) => boundary.fetch.mockImplementation((url, init) => fake.fetch(url, init)));
        const b = booted;
        boundary.fetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
            if (!/^\/api\/(assets?\/|write$|import\/)/.test(url)) return b.fake.fetch(url, init);
            const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
            return server.request(url, { ...init, body });
        });
        const util = await import("./util");
        vi.spyOn(util, "sleep").mockResolvedValue(undefined);
        const media = await import("./media");
        vi.spyOn(media, "compressImage").mockImplementation(async (bytes: Uint8Array) => bytes);
        const { loadAssets, saveAsset, VirtualWriter } = await import("./globalApi.svelte");
        const { createBlankChar } = await import("./characters");
        const cards = await import("./characterCards");
        globalThis.Buffer = NodeBuffer;
        const kept = await saveAsset(new TextEncoder().encode("kept clip"), "", "kept.mp4");
        const image = await saveAsset(pngWithText({}), "", "portrait.png");
        const writer = new VirtualWriter();
        const exported = await cards.exportCharacterCard(
            {
                ...createBlankChar(),
                name: "Lost clip",
                image,
                additionalAssets: [
                    ["Kept", kept, "mp4"],
                    ["Lost", `assets/${"0".repeat(64)}.mp4`, "mp4"],
                ],
            },
            type,
            { spec: "v3", writer },
        );
        expect(exported?.missingAssets).toBe(1);

        const before = b.characterList().length;
        const id = await cards.importCharacterProcess({
            name: `own.${type}`,
            data: new File([new Uint8Array(writer.buf.buffer)], `own.${type}`),
        });
        expect(boundary.error).not.toHaveBeenCalled();
        expect(b.characterList()).toHaveLength(before + 1);
        const [[keptName, keptKey], [lostName, lostKey]] = b.character(id as string).additionalAssets;
        expect([keptName, lostName]).toEqual(["Kept", "Lost"]);
        const [keptBytes, lostBytes] = await loadAssets([keptKey, lostKey]);
        expect(new TextDecoder().decode(keptBytes!)).toBe("kept clip");
        expect(lostBytes?.length ?? 0).toBe(0);
    },
);
