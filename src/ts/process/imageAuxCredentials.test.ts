import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { character } from "../storage/database.svelte";
import type { AuxSecretPath } from "../storage/auxSecrets";
import { resolveNovelAIImageTarget, resolveOpenAICompatImageTarget } from "../../../shared/auxTargets.ts";

const deps = vi.hoisted(() => ({
    auxFetch: vi.fn(),
    auxFetchJson: vi.fn(),
    globalFetch: vi.fn(),
    fetchNative: vi.fn(),
    auxSecretSet: vi.fn(),
    alert: vi.fn(),
}));
vi.mock("../network/auxFetch", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../network/auxFetch")>()),
    auxFetch: deps.auxFetch,
    auxFetchJson: deps.auxFetchJson,
}));
vi.mock("../storage/auxSecrets", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../storage/auxSecrets")>()),
    auxSecretSet: deps.auxSecretSet,
}));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        globalFetch: deps.globalFetch,
        fetchNative: deps.fetchNative,
    }),
);
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock({ alertError: deps.alert }));
vi.mock("../stores.svelte", async () => (await import("../tests/storesMock")).createStoresMock());
vi.mock("./request/request", async () => (await import("./request/tests/requestMock")).createRequestMock());

import { generateAIImage } from "./stableDiff";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";
import { settings } from "../storage/settingsViews.svelte";

/** An operation name of `AUX_OPS` (server/src/llm/auxOps.ts), kept local so the client type check stays out of server code. */
type AuxOpName = string;

const SENTINEL = "aux-secret-must-stay-on-server";
const NOVEL_URL = "http://novelai.test/custom/generate-image";
const COMPAT_URL = "http://images.test/custom/images/generations";
const character = { chaId: "image-character", type: "character", name: "Image" } as character;
const generate = () => generateAIImage("a quiet garden", character, "blurry", "inlay");
const rows: { name: string; provider: string; op: AuxOpName; secret: AuxSecretPath; url: string; binary?: boolean }[] =
    [
        {
            name: "NovelAI image",
            provider: "novelai",
            op: "novelai-image",
            secret: "NAIApiKey",
            url: resolveNovelAIImageTarget(NOVEL_URL),
            binary: true,
        },
        {
            name: "Stability",
            provider: "stability",
            op: "stability-image",
            secret: "stabilityKey",
            url: "https://api.stability.ai/v2beta/stable-image/generate/sd3",
            binary: true,
        },
        {
            name: "fal.ai",
            provider: "fal",
            op: "fal-image",
            secret: "falToken",
            url: "https://fal.run/fal-ai/flux-pro",
        },
        {
            name: "OpenAI-compatible image",
            provider: "openai-compat",
            op: "openai-compat-image",
            secret: "openaiCompatImage.key",
            url: resolveOpenAICompatImageTarget(COMPAT_URL),
        },
    ];

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    installFlatDatabase({
        characters: [],
        NAIApiKey: SENTINEL,
        stabilityKey: SENTINEL,
        falToken: SENTINEL,
        NAIImgUrl: NOVEL_URL,
        NAIImgModel: "nai-diffusion-3",
        NAIImgConfig: { width: 512, height: 768 },
        stabilityModel: "sd3-large",
        sdConfig: { width: 512, height: 768 },
        falModel: "fal-ai/flux-pro",
        openaiCompatImage: { key: SENTINEL, url: COMPAT_URL, model: "image-model" },
        wavespeedImage: { key: SENTINEL, model: "wavespeed-ai/flux-dev" },
    });
    deps.auxFetch.mockImplementation(async () => new Response("provider refused", { status: 401 }));
    deps.fetchNative.mockImplementation(async () => new Response("provider refused", { status: 401 }));
    deps.auxFetchJson.mockResolvedValue({ ok: false, data: "provider refused", status: 401 });
    deps.globalFetch.mockResolvedValue({ ok: false, data: "provider refused", status: 401 });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function checkRequest(init: { body?: any; headers?: Record<string, string> }, provider: string) {
    expect(JSON.stringify(init)).not.toContain(SENTINEL);
    expect(Object.keys(init.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("authorization");
    if (provider === "stability") {
        const types = Object.entries(init.headers ?? {}).filter(([key]) => key.toLowerCase() === "content-type");
        expect(types).toHaveLength(1);
        expect(types[0][1]).toMatch(/^multipart\/form-data; boundary=/);
        expect(init.body).toBeInstanceOf(Uint8Array);
        const text = new TextDecoder().decode(init.body);
        expect(text).not.toContain(SENTINEL);
        expect(text).toContain(`--${types[0][1].split("boundary=")[1]}`);
        const form = await new Response(init.body, { headers: { "content-type": types[0][1] } }).formData();
        expect(Object.fromEntries(form.entries())).toEqual({
            prompt: "a quiet garden",
            negative_prompt: "blurry",
            model: "sd3-large",
        });
    } else {
        expect(init.body).toMatchObject(
            provider === "novelai" ? { input: "a quiet garden", action: "generate" } : { prompt: "a quiet garden" },
        );
    }
}

describe("auxiliary image credentials", () => {
    it.each(rows)("$name uses its keyed operation and preserves its keyless transport", async (row) => {
        settings.memoryTranslateMedia.sdProvider = row.provider;
        deps.auxSecretSet.mockReturnValue(true);
        await generate();
        const transport = row.binary ? deps.auxFetch : deps.auxFetchJson;
        expect(transport).toHaveBeenCalledTimes(1);
        const [op, url, init] = transport.mock.calls[0];
        expect([op, url]).toEqual([row.op, row.url]);
        expect(JSON.stringify(transport.mock.calls)).not.toContain(SENTINEL);
        await checkRequest(init, row.provider);
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.fetchNative).not.toHaveBeenCalled();
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);

        vi.clearAllMocks();
        // Stale plaintext must not override the helper's masked status.
        deps.auxSecretSet.mockReturnValue(false);
        await generate();
        const keyless = row.provider === "stability" ? deps.fetchNative : deps.globalFetch;
        expect(keyless).toHaveBeenCalledTimes(1);
        expect(keyless.mock.calls[0][0]).toBe(row.url);
        await checkRequest(keyless.mock.calls[0][1], row.provider);
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);
    });

    it("WaveSpeed submits and polls with auxiliary operations, downloads without credentials, and keeps the missing-key refusal", async () => {
        settings.memoryTranslateMedia.sdProvider = "wavespeed";
        deps.auxSecretSet.mockReturnValue(true);
        deps.auxFetchJson
            .mockResolvedValueOnce({ ok: true, data: { data: { id: "task-123" } } })
            .mockResolvedValueOnce({
                ok: true,
                data: { data: { status: "completed", outputs: ["https://cdn.test/output.png"] } },
            });
        deps.globalFetch.mockResolvedValue({
            ok: true,
            data: new Uint8Array([1, 2, 3]),
            headers: { "content-type": "image/png" },
        });
        expect(await generate()).toBe("data:image/png;base64,AQID");
        expect(deps.auxFetchJson.mock.calls).toEqual([
            [
                "wavespeed-submit",
                "https://api.wavespeed.ai/api/v3/wavespeed-ai/flux-dev",
                expect.objectContaining({ body: { prompt: "a quiet garden" } }),
            ],
            [
                "wavespeed-result",
                "https://api.wavespeed.ai/api/v3/predictions/task-123/result",
                expect.objectContaining({ method: "GET" }),
            ],
        ]);
        expect(deps.globalFetch).toHaveBeenCalledExactlyOnceWith(
            "https://cdn.test/output.png",
            expect.objectContaining({ method: "GET", rawResponse: true }),
        );
        for (const [, , init] of deps.auxFetchJson.mock.calls) {
            expect(Object.keys(init.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("authorization");
        }
        const download = deps.globalFetch.mock.calls[0][1];
        expect(Object.keys(download.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("authorization");
        expect(JSON.stringify([deps.auxFetchJson.mock.calls, deps.globalFetch.mock.calls])).not.toContain(SENTINEL);
        expect(deps.auxSecretSet).toHaveBeenCalledWith("wavespeedImage.key");

        vi.clearAllMocks();
        deps.auxSecretSet.mockReturnValue(false);
        expect(await generate()).toBe(false);
        expect(deps.alert).toHaveBeenCalledWith("Please enter wavespeed API key");
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.fetchNative).not.toHaveBeenCalled();
    });
});
