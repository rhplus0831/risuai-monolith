import { tick } from "svelte";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RESOURCE_KIND } from "../../../../shared/resources.ts";
import { warmMutationGraph } from "./mutationStoresHarness";

const transport = vi.hoisted(() => ({ fetch: vi.fn(), error: vi.fn() }));
vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({ authFetch: transport.fetch }),
);
vi.mock("../../alert", async () =>
    (await import("../../tests/alertMock")).createAlertMock({ alertError: transport.error }),
);
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../process/modules", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../process/modules")>()),
    moduleUpdate: vi.fn(),
    getModules: () => [],
    getModuleLorebooks: () => [],
    getModuleAssets: () => [],
}));
vi.mock("../../parser/parser.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../parser/parser.svelte")>()),
    risuChatParser: (text: string) => text,
}));

// Computed server import keeps the client's non-strict TypeScript project out of the server graph.
// Vite's browser condition selects ws/browser.js in happy-dom; the real HTTP app needs Node's server export.
vi.mock("ws", async () => {
    const ws = (await import("node:module")).createRequire(import.meta.url)("ws");
    return { ...ws, default: ws };
});
const originalBuffer = globalThis.Buffer;
const serverSupport = "../../../../server/src/tests/testSupport.ts";
let close: (() => Promise<void>) | undefined;
let syncUnderTest: typeof import("../resourceSync.svelte") | undefined;
beforeAll(async () => {
    vi.stubGlobal("Buffer", (await import("node:buffer")).Buffer);
    await warmMutationGraph();
    await import(/* @vite-ignore */ serverSupport);
}, 60_000);
afterAll(() => {
    globalThis.Buffer = originalBuffer;
});
afterEach(async () => {
    syncUnderTest?.stopResourceSync();
    vi.clearAllTimers();
    vi.useRealTimers();
    await close?.();
    close = undefined;
    vi.restoreAllMocks();
    vi.clearAllMocks();
});
const leaves = [
    "NAIApiKey",
    "elevenLabKey",
    "voyageApiKey",
    "huggingfaceKey",
    "fishSpeechKey",
    "stabilityKey",
    "falToken",
    "deeplOptions.key",
    "deeplXOptions.token",
    "hypaCustomSettings.key",
    "openaiCompatImage.key",
    "wavespeedImage.key",
    "googleSearchCredentials.apiKey",
];
const valueAt = (data: any, path: string) => path.split(".").reduce((value, part) => value?.[part], data);
async function boot() {
    vi.resetModules();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { createResourceTestClient } = await import(/* @vite-ignore */ serverSupport);
    globalThis.Buffer = (await import("node:buffer")).Buffer;
    const s = await createResourceTestClient();
    close = () => s.close();
    const read = async () => await (await s.get("secrets", "main")).json();
    const put = async (path: string, value: string) => {
        const result = await s.json(
            `/api/secrets/${path.replace(".", "/")}`,
            { value, baseRevision: (await read()).revision },
            { method: "PUT" },
        );
        expect(result.status).toBe(200);
        return await result.json();
    };
    for (const leaf of leaves) await put(leaf, "server-only-SENTINEL-AAAA");
    const readable = await s.put("secrets", "main", {
        baseRevision: (await read()).revision,
        data: {
            deeplXOptions: { url: "https://base.example/translate" },
            wavespeedImage: { model: "base-model", loras: [] },
            googleSearchCredentials: { searchEngineId: "base-engine" },
        },
    });
    expect(readable.status).toBe(200);
    const requests: { path: string; method: string; body: any; headers: Headers; status: number }[] = [];
    let refuse = false;
    transport.fetch.mockImplementation(
        async (path: string, init: RequestInit = {}, options?: { beforeDispatch?: () => void }) => {
            options?.beforeDispatch?.();
            const response =
                path === "/proxy2"
                    ? Response.json({ items: [] })
                    : refuse && path.startsWith("/api/secrets/")
                      ? Response.json({ error: "Credential refused" }, { status: 400 })
                      : await s.request(path, { ...init, headers: Object.fromEntries(new Headers(init.headers)) });
            requests.push({
                path,
                method: init.method ?? "GET",
                body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
                headers: new Headers(init.headers),
                status: response.status,
            });
            return response;
        },
    );
    const client = await import("../resourceClient");
    const sync = (syncUnderTest = await import("../resourceSync.svelte"));
    const bootstrap = await import("../../bootstrap");
    const { settings } = await import("../settingsViews.svelte");
    const secrets = await import("../llmSecrets.svelte");
    const { auxSecretSet } = await import("../auxSecrets");
    globalThis.Buffer = (await import("node:buffer")).Buffer;
    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND));
    sync.seedResources(snapshot);
    bootstrap.installBootRecords(snapshot);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    sync.startResourceSync();
    await tick();
    await sync.flushResources();
    requests.length = 0;
    return {
        s,
        sync,
        settings,
        secrets,
        auxSecretSet,
        read,
        put,
        requests,
        refuse: () => {
            refuse = true;
        },
    };
}

describe("auxiliary credentials in the tab save cycle", () => {
    it("keeps every mirror leaf blank and sends both credential kinds after readable-only resource batches", async () => {
        const { s, sync, settings, secrets, requests, read } = await boot();
        for (const leaf of leaves) expect(valueAt(settings.secrets, leaf), leaf).toBe("");
        expect(secrets.secretStatus({ kind: "flat", field: "NAIApiKey" }, "secrets")).toEqual({
            set: true,
            hint: "AAAA",
            pending: false,
        });
        settings.secrets.deeplXOptions.url = "https://edited.example/translate";
        settings.ui.zoomsize = 123;
        secrets.setSecret({ kind: "flat", field: "openAIKey" }, "llm-SENTINEL-BBBB");
        secrets.setSecret({ kind: "nested", field: "deeplXOptions" }, "aux-SENTINEL-CCCC", "secrets");
        await sync.flushResources();
        expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
            "POST /api/resources/batch",
            "PUT /api/llm-secrets/openAIKey",
            "PUT /api/secrets/deeplXOptions/token",
        ]);
        const ops = requests[0].body.ops;
        const data = ops.find((op: any) => op.kind === "secrets").data;
        expect(data.deeplXOptions).toEqual({ url: "https://edited.example/translate" });
        for (const leaf of leaves) expect(valueAt(data, leaf), leaf).toBeUndefined();
        expect(requests.every((r) => r.headers.get("x-resource-epoch") === s.epoch)).toBe(true);
        expect(requests.every((r) => r.status === 200)).toBe(true);
        expect((await read()).data.deeplXOptions).toEqual({
            url: "https://edited.example/translate",
            token: { set: true, hint: "CCCC" },
        });
        expect(secrets.llmSecretState.queue).toEqual([]);
        for (const leaf of leaves) expect(valueAt(settings.secrets, leaf), leaf).toBe("");
        expect(settings.llmSecrets.openAIKey).toBe("");
        expect(secrets.secretStatus({ kind: "flat", field: "openAIKey" })).toEqual({
            set: true,
            hint: "BBBB",
            pending: false,
        });
        expect(secrets.secretStatus({ kind: "nested", field: "deeplXOptions" }, "secrets")).toEqual({
            set: true,
            hint: "CCCC",
            pending: false,
        });
        await sync.flushResources();
        expect(requests).toHaveLength(3);
    });

    it("reports refused auxiliary credential writes as secrets/main and blocks auxFetch before dispatch", async () => {
        const { sync, secrets, requests, refuse } = await boot();
        const { auxFetch } = await import("../../network/auxFetch");
        const { language } = await import("src/lang");
        refuse();
        secrets.setSecret({ kind: "flat", field: "voyageApiKey" }, "refused-SENTINEL", "secrets");
        expect(await sync.flushResources()).toMatchObject({ discarded: ["secrets/main"] });
        secrets.setSecret({ kind: "flat", field: "voyageApiKey" }, "refused-again-SENTINEL", "secrets");
        await expect(auxFetch("voyage-embeddings", "https://api.voyageai.com/v1/embeddings")).rejects.toThrow(
            language.auxSettingsSaveFailed,
        );
        expect(requests.filter((r) => r.path.startsWith("/api/secrets/"))).toHaveLength(2);
        expect(requests.some((r) => r.path === "/proxy2")).toBe(false);
        expect(JSON.stringify(transport.error.mock.calls)).not.toContain("SENTINEL");
    });

    it("reads auxiliary presence from the mask with pending replacements and whitespace-only clears applied", async () => {
        const { settings, secrets, auxSecretSet, sync, read } = await boot();
        expect(settings.secrets.deeplXOptions.token).toBe("");
        expect(auxSecretSet("deeplXOptions.token")).toBe(true);
        secrets.setSecret({ kind: "nested", field: "deeplXOptions" }, " \t\n ", "secrets");
        expect(auxSecretSet("deeplXOptions.token")).toBe(false);
        await sync.flushResources();
        expect((await read()).data.deeplXOptions.token).toEqual({ set: false, hint: "" });
        expect(auxSecretSet("deeplXOptions.token")).toBe(false);
        secrets.setSecret({ kind: "nested", field: "deeplXOptions" }, "replacement", "secrets");
        expect(auxSecretSet("deeplXOptions.token")).toBe(true);
        secrets.clearSecret({ kind: "nested", field: "deeplXOptions" }, "secrets");
        expect(auxSecretSet("deeplXOptions.token")).toBe(false);
        expect(auxSecretSet("NAIApiKey")).toBe(true);
    });

    it("merges independent readable top-level fields after a conflict and adopts the server mask", async () => {
        const { s, settings, sync, secrets, read, put, requests } = await boot();
        settings.secrets.deeplXOptions.url = "https://ours.example/translate";
        const remote = await put("deeplXOptions.token", "remote-SENTINEL-ZZZZ");
        const response = await s.put("secrets", "main", {
            baseRevision: remote.revision,
            data: {
                deeplXOptions: { url: "https://base.example/translate" },
                wavespeedImage: { model: "their-model", loras: [{ path: "their-lora", scale: 0.7 }] },
                googleSearchCredentials: { searchEngineId: "base-engine" },
            },
        });
        expect(response.status).toBe(200);
        expect(await sync.flushResources()).toMatchObject({ discarded: [], refused: [] });
        expect(requests.some((r) => r.status === 409)).toBe(true);
        expect((await read()).data).toMatchObject({
            deeplXOptions: { url: "https://ours.example/translate", token: { set: true, hint: "ZZZZ" } },
            wavespeedImage: { model: "their-model", loras: [{ path: "their-lora", scale: 0.7 }] },
        });
        expect(settings.secrets.deeplXOptions.url).toBe("https://ours.example/translate");
        expect(settings.secrets.wavespeedImage.model).toBe("their-model");
        expect(settings.secrets.NAIApiKey).toBe("");
        expect(secrets.secretStatus({ kind: "nested", field: "deeplXOptions" }, "secrets")).toEqual({
            set: true,
            hint: "ZZZZ",
            pending: false,
        });
    });

    it("refuses external updateSettings credential leaves atomically but saves readable siblings", async () => {
        const { settings, sync, requests, read } = await boot();
        const { updateSettings } = await import("../collectionStore.svelte");
        const before = JSON.stringify(settings.secrets);
        for (const leaf of leaves) {
            const [field, nested] = leaf.split(".");
            const value = nested ? { [nested]: "" } : "";
            expect(() =>
                updateSettings({ deeplXOptions: { url: "https://must-not-land.example" }, [field]: value }),
            ).toThrow("Credentials are not written through updateSettings");
            expect(JSON.stringify(settings.secrets)).toBe(before);
        }
        await sync.flushResources();
        expect(requests).toEqual([]);
        updateSettings({
            deeplXOptions: { url: "https://allowed.example" },
            googleSearchCredentials: { searchEngineId: "allowed-engine" },
        });
        await sync.flushResources();
        expect((await read()).data).toMatchObject({
            deeplXOptions: { url: "https://allowed.example", token: { set: true, hint: "AAAA" } },
            googleSearchCredentials: { searchEngineId: "allowed-engine", apiKey: { set: true, hint: "AAAA" } },
        });
    });
});
