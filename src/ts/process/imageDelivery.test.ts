// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { flushSync, mount, unmount } from "svelte";
import type { character } from "../storage/database.svelte";
import type { ChannelAnswer } from "../../../shared/jobs.ts";

const deps = vi.hoisted(() => ({
    globalFetch: vi.fn(),
    fetchNative: vi.fn(),
    fetch: vi.fn(),
    auxFetch: vi.fn(),
    auxFetchJson: vi.fn(),
    request: vi.fn(),
    zip: vi.fn(),
    alert: vi.fn(),
    clickResult: vi.fn(),
}));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        globalFetch: deps.globalFetch,
        fetchNative: deps.fetchNative,
    }),
);
// Requests that use a stored key (OpenAI, Gemini, Stability, WaveSpeed, a NovelAI key) go through the server.
vi.mock("../network/auxFetch", () => ({ auxFetch: deps.auxFetch, auxFetchJson: deps.auxFetchJson }));
vi.mock("./request/request", () => ({ requestChatData: deps.request }));
vi.mock("./processzip", () => ({ processZip: deps.zip }));
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: deps.alert,
    }),
);
vi.mock("./modules", () => ({ moduleUpdate: vi.fn() }));
vi.mock("../parser/transformClient", () => ({ resetTransformEffects: vi.fn() }));
vi.mock("../parser/parser.svelte", () => ({
    risuChatParser: (text: string) => text,
    risuChatParserScoped: (text: string) => text,
}));
vi.mock("src/lib/UI/GUI/Button.svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof import("src/lib/UI/GUI/Button.svelte")>();
    return {
        ...actual,
        // Keep the real button and DOM click; expose the event promise so the test can handle
        // a deliberately rejected request instead of leaving an unhandled event rejection.
        default: ((anchor, props) =>
            actual.default(anchor, {
                ...props,
                onclick(event) {
                    const result = props.onclick?.(event);
                    deps.clickResult(result);
                    return result;
                },
            })) satisfies typeof actual.default,
    };
});

import { CharEmotion } from "../stores.svelte";
import { settings } from "../storage/settingsViews.svelte";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";
import * as assetClient from "../storage/assetClient";
import * as resourceSync from "../storage/resourceSync.svelte";
import { ResourceEpochMismatchError } from "../storage/resourceClient";
import { llmSecretState, setMaskedSecrets } from "../storage/llmSecrets.svelte";
import { maskSecrets } from "../../../shared/llmSecrets.ts";
import { hostMode } from "../network/remoteHost";
import { globalFetchFromResponse } from "../tests/globalApiMock";
import { endJobChannel, handleChannelEvent } from "../network/jobChannel";
import { generateAIImage, stableDiff, type ImageGenerationOptions } from "./stableDiff";
import * as inlays from "./files/inlays";

const char = {
    chaId: "image-character",
    type: "character",
    name: "Image character",
    newGenData: { instructions: "Describe the scene.", prompt: "Illustrate {{slot}}", negative: "blurry" },
} as character;
const uri = "data:image/png;base64,AQID";
const original = { [char.chaId]: [["old", "old.png", 1]] as [string, string, number][] };
const newer = { other: [["newer", "newer.png", 2]] as [string, string, number][] };
const imagen = {
    ok: true,
    status: 200,
    data: { predictions: [{ bytesBase64Encoded: "AQID", mimeType: "image/png" }] },
};
const stabilityKey = "stability-fixture-key";
const wavespeedKey = "wavespeed-fixture-key";
const wavespeedOutput = "https://images.test/file";
/** WaveSpeed's submit and result poll, both auxiliary operations with the stored key. */
function wavespeedTask(url: string) {
    if (url === "https://api.wavespeed.ai/api/v3/image-model")
        return { ok: true, status: 200, data: { data: { id: "generated" } } };
    if (url === "https://api.wavespeed.ai/api/v3/predictions/generated/result")
        return { ok: true, status: 200, data: { data: { status: "completed", outputs: [wavespeedOutput] } } };
    throw new Error(`Unexpected WaveSpeed operation URL ${url}`);
}
/** ComfyUI's answers in order: the submitted prompt's id, then one for each read of `/history` or `/view`. */
function comfyAnswers(...reads: (Response | Error)[]) {
    const answers = [Response.json({ prompt_id: "generated" }), ...reads];
    const answer = async () => {
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
    };
    deps.globalFetch.mockReset().mockImplementation((url, arg) => globalFetchFromResponse(answer, url, arg));
}
/** The paths read since ComfyUI took the prompt. */
const comfyReads = () => deps.globalFetch.mock.calls.slice(1).map(([url]) => new URL(url).pathname);
const jobs: string[] = [];
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

beforeEach(() => {
    vi.resetAllMocks();
    installFlatDatabase({
        characters: [structuredClone(char)],
        sdProvider: "Imagen",
        ImagenModel: "imagen-4.0-generate-001",
        ImagenImageSize: "1K",
        ImagenAspectRatio: "1:1",
        ImagenPersonGeneration: "allow_all",
        webUiUrl: "https://webui.test/",
        sdConfig: { width: 512, height: 512 },
        NAIImgModel: "nai-diffusion-3",
        NAIImgConfig: {},
        NAIImgUrl: "https://novelai.test",
        stabilityModel: "core",
        // The mirror never holds a credential; the stored keys' status is the mask below.
        stabilityKey: "",
        falModel: "fal-ai/flux-pro",
        comfyUiUrl: "https://comfy.test",
        comfyConfig: {
            workflow: JSON.stringify({
                "1": { inputs: { text: "{{risu_prompt}}" } },
                "2": { inputs: { text: "{{risu_neg}}" } },
            }),
            posNodeID: "1",
            posInputName: "text",
            negNodeID: "2",
            negInputName: "text",
            timeout: 10,
        },
        openaiCompatImage: { url: "https://compat.test" },
        wavespeedImage: { key: "", model: "image-model" },
    });
    llmSecretState.queue.length = 0;
    setMaskedSecrets(maskSecrets({ stabilityKey, wavespeedImage: { key: wavespeedKey } }, "secrets"), [], "secrets");
    deps.request.mockResolvedValue({ type: "success", result: "a quiet garden" });
    deps.auxFetchJson.mockResolvedValue(imagen);
    CharEmotion.set(structuredClone(original));
    vi.spyOn(resourceSync, "flushResources").mockResolvedValue({ discarded: [], refused: [] });
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("fetch", deps.fetch);
});
afterEach(() => {
    jobs.splice(0).forEach((jobId) => endJobChannel(jobId));
    hostMode.set(false);
    CharEmotion.set({});
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("generated image delivery", () => {
    it("returns the Playground Generate button to idle after generation rejects and allows another run", async () => {
        const { default: PlaygroundImageGen } = await import("src/lib/Playground/PlaygroundImageGen.svelte");
        const pending = deferred<typeof imagen>();
        const error = new Error("Image provider unavailable");
        // Imagen passes on a rejection of its request, such as a body that breaks off.
        deps.auxFetchJson.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(imagen);
        deps.clickResult.mockImplementation((result: Promise<void>) => result.catch(() => {}));
        const target = document.createElement("div");
        document.body.appendChild(target);
        const component = mount(PlaygroundImageGen, { target });
        try {
            flushSync();
            const button = [...target.querySelectorAll("button")].find((b) => b.textContent.trim() === "Generate")!;
            button.click();
            flushSync();
            expect(button.textContent.trim()).toBe("");
            expect(button.querySelector(".loadmove")).not.toBeNull();
            pending.reject(error);
            await expect(deps.clickResult.mock.lastCall![0]).rejects.toBe(error);
            flushSync();

            expect(button.textContent.trim()).toBe("Generate");
            expect(button.querySelector(".loadmove")).toBeNull();
            button.click();
            await deps.clickResult.mock.lastCall![0];
            flushSync();
            expect(deps.auxFetchJson.mock.calls.map(([op]) => op)).toEqual(["google-imagen", "google-imagen"]);
            expect(deps.fetchNative).not.toHaveBeenCalled();
            expect(target.querySelector("img")?.getAttribute("src")).toBe(uri);
        } finally {
            await unmount(component);
            target.remove();
        }
    });

    it("replaces the displayed image with Imagen through stableDiff and returns an empty string", async () => {
        const start = Date.now();
        await expect(stableDiff(char, "describe the garden")).resolves.toBe("");
        expect(deps.request).toHaveBeenCalledWith(expect.anything(), "submodel", undefined);
        expect(deps.auxFetchJson).toHaveBeenCalledWith(
            "google-imagen",
            "https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict",
            expect.objectContaining({
                body: expect.objectContaining({ instances: [{ prompt: "Illustrate a quiet garden" }] }),
            }),
        );
        expect(get(CharEmotion)[char.chaId]).toEqual([[uri, uri, expect.any(Number)]]);
        expect(get(CharEmotion)[char.chaId][0][2]).toBeGreaterThanOrEqual(start);
        expect(get(CharEmotion)[char.chaId][0][2]).toBeLessThanOrEqual(Date.now());
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it("returns an Imagen inlay URI without writing to CharEmotion", async () => {
        const before = get(CharEmotion);
        const writes = vi.fn();
        const unsubscribe = CharEmotion.subscribe(writes);
        writes.mockClear();
        try {
            await expect(generateAIImage("garden", char, "blurry", "inlay")).resolves.toBe(uri);
            expect(get(CharEmotion)).toBe(before);
            expect(writes).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
        }
    });

    it.each([
        ["dalle", { error: { message: "prompt refused" } }, '{"error":{"message":"prompt refused"}}'],
        ["wavespeed", { message: "unknown model" }, 'Submit task failed 400: {"message":"unknown model"}'],
        ["dalle", "request failed", "request failed"],
        ["wavespeed", "request failed", "Submit task failed 400: request failed"],
    ] as const)("alerts the %s error body %j without changing the displayed image", async (provider, data, message) => {
        settings.memoryTranslateMedia.sdProvider = provider;
        deps.auxFetchJson.mockResolvedValueOnce({ ok: false, status: 400, data });
        const before = get(CharEmotion);

        await expect(stableDiff(char, "describe the garden")).resolves.toBe(false);
        expect(deps.alert).toHaveBeenCalledExactlyOnceWith(message);
        expect(deps.auxFetchJson).toHaveBeenCalledOnce();
        expect(get(CharEmotion)).toBe(before);
    });

    it.each([false, true])("generates an imggen display image only outside host mode (host %s)", async (host) => {
        hostMode.set(host);
        const jobId = "image-delivery-job";
        jobs.push(jobId);
        const sent = deferred<ChannelAnswer>();
        let displayedAtAnswer: Record<string, [string, string, number][]>;
        handleChannelEvent(
            jobId,
            {
                type: "callback",
                epoch: "test",
                id: `image-callback-${host}`,
                jobId,
                name: "imggen",
                targets: {
                    chatRef: { chaId: char.chaId, chatId: "image-chat" },
                    presetId: "fixture-preset",
                    modelPresetId: "fixture-preset",
                    personaId: "",
                },
                revisions: [],
                deadline: Date.now() + 10_000,
                payload: { characterId: char.chaId, text: "garden conversation" },
            },
            {
                send: (message) => {
                    displayedAtAnswer = get(CharEmotion);
                    sent.resolve(message as ChannelAnswer);
                    return true;
                },
            },
        );
        const answer = await sent.promise;
        expect([deps.request.mock.calls.length, deps.auxFetchJson.mock.calls.length]).toEqual(host ? [0, 0] : [1, 1]);
        expect(answer).toMatchObject({
            type: "answer",
            id: `image-callback-${host}`,
            outcome: "answered",
            value: !host,
        });
        expect(displayedAtAnswer[char.chaId]).toEqual(host ? original[char.chaId] : [[uri, uri, expect.any(Number)]]);
    });

    it("preserves newer CharEmotion writes while every backend awaits its image, including NovelAI ZIP processing", async () => {
        for (const provider of [
            "webui",
            "novelai",
            "dalle",
            "stability",
            "comfy",
            "comfyui",
            "fal",
            "Imagen",
            "openai-compat",
            "wavespeed",
        ]) {
            settings.memoryTranslateMedia.sdProvider = provider;
            CharEmotion.set(structuredClone(original));
            let reached = false;
            const release = deferred<void>();
            async function delayed<T>(result: T) {
                reached = true;
                await release.promise;
                return result;
            }
            const bytes = () => new Response(new Uint8Array([1, 2, 3]));
            const comfy = async (url: string) => {
                switch (new URL(url).pathname) {
                    case "/prompt":
                        return Response.json({ prompt_id: "generated" });
                    case "/history/generated":
                        return Response.json({
                            generated: {
                                outputs: {
                                    "1": { images: [{ filename: "image.png", subfolder: "", type: "output" }] },
                                },
                            },
                        });
                    default:
                        return delayed(bytes());
                }
            };
            deps.globalFetch.mockImplementation(async (url: string, arg) => {
                switch (provider) {
                    case "webui":
                        return delayed({ ok: true, data: { images: ["AQID"] } });
                    case "novelai":
                        return { ok: true, data: new Uint8Array([1, 2, 3]) };
                    case "comfy":
                    case "comfyui":
                        return globalFetchFromResponse(comfy, url, arg);
                    case "fal":
                        return delayed({ ok: true, data: { images: [{ url: "https://images.test/result.png" }] } });
                    case "openai-compat":
                        return delayed({ ok: true, data: { data: [{ b64_json: "AQID" }] } });
                    case "wavespeed":
                        // Only the output download, which carries no key, stays on globalFetch.
                        if (url !== wavespeedOutput) throw new Error(`Unexpected WaveSpeed globalFetch ${url}`);
                        return delayed({
                            ok: true,
                            data: new Uint8Array([1, 2, 3]),
                            headers: { "content-type": "image/png" },
                        });
                    default:
                        throw new Error(`Unexpected transport for ${provider}`);
                }
            });
            deps.zip.mockImplementation(() => delayed(uri));
            deps.auxFetchJson.mockImplementation(async (_op: string, url: string) =>
                provider === "wavespeed"
                    ? wavespeedTask(url)
                    : delayed(provider === "Imagen" ? imagen : { ok: true, data: { data: [{ b64_json: "AQID" }] } }),
            );
            deps.auxFetch.mockImplementation(async (op: string) => {
                if (provider !== "stability" || op !== "stability-image") {
                    throw new Error(`Unexpected auxFetch ${op} for ${provider}`);
                }
                return delayed(bytes());
            });
            const work = generateAIImage("garden", char, "blurry", "");
            await vi.waitFor(() => {
                expect(deps.alert, provider).not.toHaveBeenCalled();
                expect(reached, provider).toBe(true);
            });
            // A different character's image arrives after generation (and, for NovelAI, ZIP decoding) began.
            CharEmotion.set({ ...get(CharEmotion), ...newer });
            release.resolve();
            await expect(work, provider).resolves.toBe("");
            const expectedUri = provider === "fal" ? "https://images.test/result.png" : uri;
            expect(get(CharEmotion), provider).toEqual({
                ...newer,
                [char.chaId]: [[expectedUri, expectedUri, expect.any(Number)]],
            });
            expect(deps.alert, provider).not.toHaveBeenCalled();
        }
    });
});

describe("uploaded image references", () => {
    it.each(["novelai", "wavespeed"] as const)(
        "sends the saved %s image bytes with the caller's signal",
        async (provider) => {
            const { signal } = new AbortController();
            const asset = "assets/input.png";
            const read = vi.spyOn(assetClient, "readAsset").mockResolvedValue(Buffer.from([1, 2, 3]));
            const media = settings.memoryTranslateMedia;
            media.sdProvider = provider;
            media.NAII2I = true;
            media.NAIImgConfig.image = asset;
            Object.assign(settings.secrets.wavespeedImage, { reference_mode: "image", reference_image: asset });
            deps.globalFetch.mockResolvedValue({
                ok: true,
                data: new Uint8Array([1, 2, 3]),
                headers: { "content-type": "image/png" },
            });
            deps.auxFetchJson.mockImplementation(async (_op, url) => wavespeedTask(url));
            deps.zip.mockResolvedValue(uri);

            const work = generateAIImage("garden", char, "blurry", "inlay", { signal });
            // A settings edit during the read must not route the previous image to the next model.
            media.NAIImgUrl = "https://other.test";
            media.NAIImgConfig.strength = 0.2;
            settings.secrets.wavespeedImage.model = "another-model";
            await expect(work).resolves.toBe(uri);
            expect(read).toHaveBeenCalledExactlyOnceWith(asset, { signal });
            if (provider === "novelai") {
                expect(deps.globalFetch.mock.calls[0][0]).toBe("https://novelai.test");
                expect(deps.globalFetch.mock.calls[0][1].body).toMatchObject({
                    action: "img2img",
                    parameters: { image: "AQID", strength: 0.7 },
                });
            } else {
                expect(deps.auxFetchJson.mock.calls[0][2].body.images).toEqual(["AQID"]);
            }
        },
    );

    it.each([
        { model: "v4full", info: 0, expected: "zero" },
        { model: "v4full", info: 0.25, expected: "quarter" },
        { model: "v4full", info: 0.5, expected: "half" },
        { model: "v4full", info: undefined, expected: "one" },
        { model: "v4full", info: 0.75, expected: undefined },
        { model: "v4full", info: "invalid", expected: undefined },
        { model: undefined, info: 1, expected: "half" },
    ])(
        "builds NovelAI Vibe request arrays for model $model and information $info",
        async ({ model, info, expected }) => {
            const media = settings.memoryTranslateMedia;
            media.sdProvider = "novelai";
            media.NAIImgModel = "nai-diffusion-4-full";
            Object.assign(media.NAIImgConfig, {
                reference_mode: "vibe",
                vibe_model_selection: model,
                InfoExtracted: info,
                reference_image_multiple: ["legacy"],
                reference_strength_multiple: [0.4],
                vibe_data: {
                    version: 1,
                    identifier: "novelai-vibe-transfer",
                    encodings: {
                        v4full: {
                            first: { params: { information_extracted: 0.5 }, encoding: "half" },
                            blank: { params: { information_extracted: " " }, encoding: "blank" },
                            zero: { params: { information_extracted: 0 }, encoding: "zero" },
                            quarter: { params: { information_extracted: "0.25" }, encoding: "quarter" },
                            one: { params: { information_extracted: 1 }, encoding: "one" },
                        },
                    },
                },
            });
            deps.globalFetch.mockResolvedValue({ ok: true, data: new Uint8Array([1, 2, 3]) });
            deps.zip.mockResolvedValue(uri);
            await generateAIImage("garden", char, "blurry", "inlay");
            expect(deps.globalFetch.mock.calls[0][1].body.parameters).toMatchObject({
                reference_image_multiple: expected ? [expected] : [],
                reference_strength_multiple: expected ? [0.4] : [],
            });
        },
    );

    it("stops before submitting when a WaveSpeed reference is missing", async () => {
        settings.memoryTranslateMedia.sdProvider = "wavespeed";
        Object.assign(settings.secrets.wavespeedImage, { reference_mode: "image", reference_image: "assets/gone.png" });
        vi.spyOn(assetClient, "readAsset").mockResolvedValue(null);
        deps.auxFetchJson.mockResolvedValue({ ok: false, status: 400, data: "refused" });
        expect(await generateAIImage("garden", char, "blurry", "inlay")).toBe(false);
        expect(deps.alert).toHaveBeenCalledOnce();
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
    });

    it("cancels a pending NovelAI image read before submitting", async () => {
        const media = settings.memoryTranslateMedia;
        media.sdProvider = "novelai";
        media.NAII2I = true;
        media.NAIImgConfig.image = "assets/input.png";
        const controller = new AbortController();
        const reading = deferred<Buffer>();
        vi.spyOn(assetClient, "readAsset").mockReturnValue(reading.promise);
        const work = generateAIImage("garden", char, "blurry", "inlay", { signal: controller.signal });
        controller.abort();
        reading.resolve(Buffer.from([1, 2, 3]));
        await expect(work).rejects.toBe(controller.signal.reason);
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.alert).not.toHaveBeenCalled();
    });
});

describe("NovelAI per-character prompts", () => {
    it.each([
        ["nai-diffusion-4-full", false],
        ["nai-diffusion-4-full", true],
        ["nai-diffusion-4-5-full", false],
        ["nai-diffusion-4-5-full", true],
        ["nai-diffusion-5-full", false],
        ["nai-diffusion-5-full", true],
    ] as const)(
        "%s forwards character captions with img2img=%s and preserves the empty request",
        async (model, img2img) => {
            const media = settings.memoryTranslateMedia;
            media.sdProvider = "novelai";
            media.NAIImgModel = model;
            media.NAII2I = img2img;
            media.NAIImgConfig.image = img2img ? "source.png" : "";
            media.NAIImgConfig.base64image = img2img ? "AQID" : "";
            deps.globalFetch.mockResolvedValue({ ok: true, data: new Uint8Array([1, 2, 3]) });
            deps.zip.mockResolvedValue(uri);

            const request = async (options?: ImageGenerationOptions) => {
                await expect(generateAIImage("(garden)", char, "(blurry)", "inlay", options)).resolves.toBe(uri);
                const body = deps.globalFetch.mock.lastCall![1].body;
                const { seed, extra_noise_seed, ...parameters } = body.parameters;
                return { ...body, parameters };
            };

            const baseline = await request();
            expect(baseline).toMatchObject({
                model,
                input: "{garden}",
                action: img2img ? "img2img" : "generate",
                parameters: { image: img2img ? "AQID" : undefined, negative_prompt: "(blurry)" },
            });
            expect(baseline.parameters).not.toHaveProperty("characterPrompts");
            const emptyPrompt = {
                caption: { base_caption: "{garden}", char_captions: [] },
                use_coords: false,
                use_order: true,
            };
            const emptyNegative = {
                caption: { base_caption: "(blurry)", char_captions: [] },
                legacy_uc: media.NAIImgConfig.legacy_uc,
            };
            expect(baseline.parameters.use_coords).toBe(false);
            expect(baseline.parameters.v4_prompt).toStrictEqual(emptyPrompt);
            expect(baseline.parameters.v4_negative_prompt).toStrictEqual(emptyNegative);
            expect(await request({})).toStrictEqual(baseline);

            const center = { x: 0.9, y: 0 };
            const automatic = { x: 0, y: 0 };
            const characters = [
                { prompt: "(fox)", negative: "(fog)", position: { x: 1.5, y: -0.2 } },
                { prompt: "owl" },
            ];
            expect(await request({ characters })).toStrictEqual({
                ...baseline,
                parameters: {
                    ...baseline.parameters,
                    use_coords: true,
                    v4_prompt: {
                        ...emptyPrompt,
                        use_coords: true,
                        caption: {
                            base_caption: "{garden}",
                            char_captions: [
                                { char_caption: "{fox}", centers: [center] },
                                { char_caption: "owl", centers: [automatic] },
                            ],
                        },
                    },
                    v4_negative_prompt: {
                        ...emptyNegative,
                        caption: {
                            base_caption: "(blurry)",
                            char_captions: [
                                { char_caption: "(fog)", centers: [center] },
                                { char_caption: "", centers: [automatic] },
                            ],
                        },
                    },
                    characterPrompts: [
                        { prompt: "{fox}", uc: "(fog)", center, enabled: true },
                        { prompt: "owl", uc: "", center: automatic, enabled: true },
                    ],
                },
            });
        },
    );
});

describe("image orientation", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        settings.memoryTranslateMedia.sdProvider = "novelai";
        deps.globalFetch.mockResolvedValue({ ok: true, data: new Uint8Array([1, 2, 3]) });
        deps.zip.mockResolvedValue(uri);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it.each([
        { width: 832, height: 1216 },
        { width: 1216, height: 832 },
    ])(
        "uses the requested NovelAI orientation and preserves an omitted orientation for $width×$height",
        async ({ width, height }) => {
            settings.memoryTranslateMedia.NAIImgConfig.width = width;
            settings.memoryTranslateMedia.NAIImgConfig.height = height;
            for (const [options, expected] of [
                [{ orientation: "landscape" }, { width: 1216, height: 832 }],
                [{ orientation: "portrait" }, { width: 832, height: 1216 }],
                [undefined, { width, height }],
            ] as const) {
                deps.globalFetch.mockClear();
                await expect(generateAIImage("garden", char, "blurry", "inlay", options)).resolves.toBe(uri);
                const parameters = deps.globalFetch.mock.lastCall?.[1].body.parameters;
                expect(
                    { width: parameters?.width, height: parameters?.height },
                    options?.orientation ?? "configured",
                ).toEqual(expected);
            }
        },
    );

    it("sends no NovelAI key in the request and none to the console", async () => {
        const key = "pst-console-leak-check";
        settings.secrets.NAIApiKey = key;
        const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
        const spies = consoleMethods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
        deps.auxFetch.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3])));

        for (const img2img of [false, true]) {
            settings.memoryTranslateMedia.NAII2I = img2img;
            settings.memoryTranslateMedia.NAIImgConfig.image = img2img ? "configured.png" : "";
            settings.memoryTranslateMedia.NAIImgConfig.base64image = img2img ? "AQID" : "";
            deps.auxFetch.mockClear();
            deps.zip.mockClear();
            await expect(generateAIImage("garden", char, "blurry", "inlay")).resolves.toBe(uri);
            // The stored key stays on the server: not in the headers, the URL or the body.
            expect(deps.auxFetch, `NAII2I=${img2img}`).toHaveBeenCalledOnce();
            const [op, url, request] = deps.auxFetch.mock.lastCall!;
            expect(op, `NAII2I=${img2img}`).toBe("novelai-image");
            expect(url, `NAII2I=${img2img}`).toBe("https://novelai.test");
            expect(request.headers?.Authorization, `NAII2I=${img2img}`).toBeUndefined();
            expect(JSON.stringify(deps.auxFetch.mock.lastCall), `NAII2I=${img2img}`).not.toContain(key);
            expect(request.body.action, `NAII2I=${img2img}`).toBe(img2img ? "img2img" : "generate");
            // The zip bytes are read from the server's Response.
            expect([...deps.zip.mock.lastCall![0]], `NAII2I=${img2img}`).toEqual([1, 2, 3]);
        }
        expect(deps.globalFetch).not.toHaveBeenCalled();

        const printed = spies.flatMap((spy) => spy.mock.calls).map((args) => JSON.stringify(args));
        expect(printed.filter((line) => line.includes(key))).toEqual([]);
    });

    it("requests the callback's NovelAI orientation and keeps the configured size when the field is absent", async () => {
        settings.memoryTranslateMedia.NAIImgConfig.width = 832;
        settings.memoryTranslateMedia.NAIImgConfig.height = 1216;
        // Canvas rendering and inlay persistence are I/O boundaries after the provider request.
        vi.spyOn(inlays, "writeInlayImage").mockResolvedValue("generated-inlay");

        for (const [orientation, expected] of [
            ["landscape", { width: 1216, height: 832 }],
            [undefined, { width: 832, height: 1216 }],
        ] as const) {
            deps.globalFetch.mockClear();
            const jobId = `image-orientation-${orientation ?? "configured"}`;
            jobs.push(jobId);
            const sent = deferred<ChannelAnswer>();
            handleChannelEvent(
                jobId,
                {
                    type: "callback",
                    epoch: "test",
                    id: jobId,
                    jobId,
                    name: "generateImage",
                    targets: {
                        chatRef: { chaId: char.chaId, chatId: "image-chat" },
                        presetId: "fixture-preset",
                        modelPresetId: "fixture-preset",
                        personaId: "",
                    },
                    revisions: [],
                    deadline: Date.now() + 10_000,
                    payload: {
                        characterId: char.chaId,
                        prompt: "garden",
                        negative: "blurry",
                        ...(orientation === undefined ? {} : { orientation }),
                    },
                },
                {
                    send: (message) => {
                        sent.resolve(message as ChannelAnswer);
                        return true;
                    },
                },
            );
            await expect(sent.promise).resolves.toMatchObject({ outcome: "answered" });
            const parameters = deps.globalFetch.mock.lastCall?.[1].body.parameters;
            expect({ width: parameters?.width, height: parameters?.height }, orientation ?? "configured").toEqual(
                expected,
            );
        }
    });

    it("keeps WebUI's configured dimensions for either orientation", async () => {
        settings.memoryTranslateMedia.sdProvider = "webui";
        settings.memoryTranslateMedia.sdConfig.width = 832;
        settings.memoryTranslateMedia.sdConfig.height = 1216;
        deps.globalFetch.mockResolvedValue({ ok: true, data: { images: ["AQID"] } });
        for (const orientation of ["landscape", "portrait"] as const) {
            deps.globalFetch.mockClear();
            await expect(generateAIImage("garden", char, "blurry", "inlay", { orientation })).resolves.toBe(uri);
            const body = deps.globalFetch.mock.lastCall?.[1].body;
            expect({ width: body?.width, height: body?.height }, orientation).toEqual({ width: 832, height: 1216 });
        }
    });
});

describe("cancellable image generation", () => {
    const completedHistory = {
        generated: {
            outputs: { "1": { images: [{ filename: "image.png", subfolder: "", type: "output" }] } },
        },
    };
    const bytes = () => new Response(new Uint8Array([1, 2, 3]));

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("alerts on a failed ComfyUI view response without delivering its HTTP error page", async () => {
        settings.memoryTranslateMedia.sdProvider = "comfyui";
        for (const delivery of ["", "inlay"]) {
            deps.alert.mockClear();
            comfyAnswers(
                Response.json(completedHistory),
                new Response("<html>Service unavailable</html>", {
                    status: 503,
                    headers: { "content-type": "text/html" },
                }),
            );
            const before = get(CharEmotion);

            await expect(generateAIImage("garden", char, "blurry", delivery)).resolves.toBe(false);
            expect(deps.alert).toHaveBeenCalledOnce();
            expect(get(CharEmotion)).toBe(before);
        }
    });

    it.each(["comfyui", "comfy"])(
        "%s fetches the image from a ComfyUI on another computer, which the browser itself cannot read",
        async (provider) => {
            const url = "http://192.168.0.20:8188";
            Object.assign(settings.memoryTranslateMedia, { sdProvider: provider, comfyUiUrl: url });
            deps.fetchNative.mockRejectedValue(new TypeError("Failed to fetch"));
            deps.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
            comfyAnswers(Response.json(completedHistory), bytes());

            await expect(generateAIImage("garden", char, "blurry", "inlay")).resolves.toBe(uri);
            expect(deps.globalFetch.mock.calls.map(([target]) => new URL(target).origin)).toEqual([url, url, url]);
            expect(comfyReads()).toEqual(["/history/generated", "/view"]);
            for (const [, options] of deps.globalFetch.mock.calls.slice(1)) {
                // A raw read keeps the status of an answer that is not JSON, and a header would need a CORS preflight.
                expect(options).toMatchObject({ method: "GET", rawResponse: true });
                expect(options).not.toHaveProperty("headers");
            }
            expect(deps.alert).not.toHaveBeenCalled();
        },
    );

    it.each(["comfyui", "comfy"])("%s delivers the image of a later node than one with only text", async (provider) => {
        settings.memoryTranslateMedia.sdProvider = provider;
        const image = { filename: "image.png", subfolder: "", type: "output" };
        comfyAnswers(
            Response.json({ generated: { outputs: { "3": { text: ["ok"] }, "9": { images: [image] } } } }),
            bytes(),
        );

        await expect(generateAIImage("garden", char, "blurry", "inlay")).resolves.toBe(uri);
        const view = new URL(deps.globalFetch.mock.lastCall![0]);
        expect(view.pathname).toBe("/view");
        expect(Object.fromEntries(view.searchParams)).toEqual(image);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it.each(["comfyui", "comfy"])(
        "%s alerts once and requests no view when a run ends without an image",
        async (provider) => {
            settings.memoryTranslateMedia.sdProvider = provider;
            const before = get(CharEmotion);
            for (const outputs of [{}, { "3": { text: ["ok"] } }, { "9": { images: [] } }]) {
                deps.alert.mockClear();
                comfyAnswers(Response.json({ generated: { outputs } }));

                await expect(generateAIImage("garden", char, "blurry", "")).resolves.toBe(false);
                expect(deps.alert).toHaveBeenCalledOnce();
                expect(comfyReads()).toEqual(["/history/generated"]);
                expect(get(CharEmotion)).toBe(before);
            }
        },
    );

    describe("Stability transport failures", () => {
        const brokenBody = () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        controller.error(new TypeError("Connection lost"));
                    },
                }),
            );
        const answers: [string, () => Promise<Response>][] = [
            ["a network error", () => Promise.reject(new TypeError("Failed to fetch"))],
            [
                "a server answer for another resource epoch",
                () => Promise.reject(new ResourceEpochMismatchError("restored")),
            ],
            ["a body that breaks off", () => Promise.resolve(brokenBody())],
        ];

        beforeEach(() => {
            settings.memoryTranslateMedia.sdProvider = "stability";
        });

        it.each(answers)("alerts once and delivers no image for %s", async (_, answer) => {
            for (const delivery of ["", "inlay"]) {
                deps.alert.mockClear();
                deps.auxFetch.mockImplementationOnce(answer);
                const before = get(CharEmotion);

                await expect(generateAIImage("garden", char, "blurry", delivery)).resolves.toBe(false);
                expect(deps.alert).toHaveBeenCalledOnce();
                expect(get(CharEmotion)).toBe(before);
            }
        });

        it.each(answers)("rejects with the abort reason and no alert when cancelled before %s", async (_, answer) => {
            const controller = new AbortController();
            const reason = { message: "Image cancelled by caller" };
            deps.auxFetch.mockImplementationOnce(async () => {
                controller.abort(reason);
                return answer();
            });
            const before = get(CharEmotion);

            await expect(generateAIImage("garden", char, "blurry", "", { signal: controller.signal })).rejects.toBe(
                reason,
            );
            expect(deps.alert).not.toHaveBeenCalled();
            expect(get(CharEmotion)).toBe(before);
        });
    });

    it("alerts on a Stability JSON response without delivering the JSON as an image", async () => {
        settings.memoryTranslateMedia.sdProvider = "stability";
        const errorBody = JSON.stringify({ errors: ["Image generation failed"] });
        for (const delivery of ["", "inlay"]) {
            deps.alert.mockClear();
            // A successful HTTP status still does not make a JSON body an image.
            deps.auxFetch.mockResolvedValueOnce(
                new Response(errorBody, {
                    status: 200,
                    headers: { "Content-Type": "application/json; charset=utf-8" },
                }),
            );
            const before = get(CharEmotion);

            await expect(generateAIImage("garden", char, "blurry", delivery)).resolves.toBe(false);
            expect(deps.alert).toHaveBeenCalledOnce();
            expect(deps.auxFetch.mock.lastCall![0]).toBe("stability-image");
            expect(get(CharEmotion)).toBe(before);
        }
        expect(deps.fetchNative).not.toHaveBeenCalled();
    });

    it("sends Stability's form as multipart bytes with the boundary they were encoded with", async () => {
        settings.memoryTranslateMedia.sdProvider = "stability";
        deps.auxFetch.mockResolvedValueOnce(
            new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
        );

        await expect(generateAIImage("garden", char, "blurry", "inlay")).resolves.toBe(uri);
        expect(deps.fetchNative).not.toHaveBeenCalled();
        expect(deps.auxFetch).toHaveBeenCalledOnce();
        const [op, url, init] = deps.auxFetch.mock.calls[0];
        expect(op).toBe("stability-image");
        expect(url).toBe("https://api.stability.ai/v2beta/stable-image/generate/core");
        expect(init.method).toBe("POST");
        expect(init.headers).toMatchObject({ accept: "image/*" });
        expect(init.body).toBeInstanceOf(Uint8Array);
        // The stored key stays on the server: not in the headers, the URL or the body.
        expect(Object.keys(init.headers).map((name) => name.toLowerCase())).not.toContain("authorization");
        expect(JSON.stringify([url, init.headers])).not.toContain(stabilityKey);
        expect(new TextDecoder().decode(init.body)).not.toContain(stabilityKey);
        // The bytes read back as the form only under the boundary in the header sent with them.
        const form = await new Response(init.body, {
            headers: { "content-type": init.headers["content-type"] },
        }).formData();
        expect([...form.entries()]).toEqual([["prompt", "garden"]]);
    });

    describe("NovelAI character reference decoding", () => {
        const reference = Buffer.from("undecodable character reference").toString("base64");
        class ControlledImage {
            onload: (() => void) | null = null;
            onerror: ((error: Event) => void) | null = null;
            src = "";
            constructor() {
                image = this;
                decoding.resolve();
            }
        }
        let image: ControlledImage;
        let decoding: ReturnType<typeof deferred<void>>;
        beforeEach(() => {
            settings.memoryTranslateMedia.sdProvider = "novelai";
            settings.memoryTranslateMedia.NAIImgModel = "nai-diffusion-4-5-full";
            settings.memoryTranslateMedia.NAIImgConfig.reference_mode = "character";
            settings.memoryTranslateMedia.NAIImgConfig.character_image = "reference.png";
            settings.memoryTranslateMedia.NAIImgConfig.character_base64image = reference;
            deps.globalFetch.mockResolvedValue({ ok: true, data: new Uint8Array([1, 2, 3]) });
            deps.zip.mockResolvedValue(uri);
            vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as any);
            vi.spyOn(console, "warn").mockImplementation(() => {});
            decoding = deferred<void>();
            vi.stubGlobal("Image", ControlledImage);
        });

        it.each(["legacy", "asset"])(
            "finishes with the original %s NovelAI character reference when image decoding fails",
            async (source) => {
                const read = vi.spyOn(assetClient, "readAsset").mockResolvedValue(Buffer.from(reference, "base64"));
                if (source === "asset") {
                    settings.memoryTranslateMedia.NAIImgConfig.character_image = "assets/reference.png";
                    settings.memoryTranslateMedia.NAIImgConfig.character_base64image = "";
                }
                let result: string | false | undefined;
                const work = generateAIImage("garden", char, "blurry", "inlay").then((value) => {
                    result = value;
                });
                await decoding.promise;
                expect(read).toHaveBeenCalledTimes(source === "asset" ? 1 : 0);
                expect(image.src).toBe(`data:image/png;base64,${reference}`);
                image.onerror?.(new Event("error"));
                await vi.advanceTimersByTimeAsync(0);

                expect(result).toBe(uri);
                await work;
                expect(deps.globalFetch.mock.lastCall![1].body.parameters.director_reference_images).toEqual([
                    reference,
                ]);
                expect(deps.alert).not.toHaveBeenCalled();
            },
        );

        it("settles a cancellation while the NovelAI character reference is still decoding", async () => {
            const controller = new AbortController();
            const reason = new DOMException("Stopped", "AbortError");
            const resolved = vi.fn();
            const rejected = vi.fn();
            const before = get(CharEmotion);
            const work = generateAIImage("garden", char, "blurry", "", { signal: controller.signal }).then(
                resolved,
                rejected,
            );
            await decoding.promise;
            controller.abort(reason);
            // No load/error event arrives after Stop: cancellation itself must settle the run.
            await vi.advanceTimersByTimeAsync(0);

            expect(rejected).toHaveBeenCalledWith(reason);
            await work;
            expect(resolved).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();
            expect(get(CharEmotion)).toBe(before);
            expect(deps.alert).not.toHaveBeenCalled();
        });
    });

    const viaGlobalFetch = [[deps.globalFetch, "abortSignal", 1]] as const;
    // The prompt, its history and the image.
    const comfyRequests = [[deps.globalFetch, "abortSignal", 3]] as const;
    it.each([
        ["webui", viaGlobalFetch],
        ["novelai", viaGlobalFetch],
        ["dalle", [[deps.auxFetchJson, "signal", 1]]],
        ["stability", [[deps.auxFetch, "signal", 1]]],
        ["comfy", comfyRequests],
        ["comfyui", comfyRequests],
        ["fal", viaGlobalFetch],
        ["Imagen", [[deps.auxFetchJson, "signal", 1]]],
        ["openai-compat", viaGlobalFetch],
        // Submit and result poll go through the server; the keyless output download stays on globalFetch.
        [
            "wavespeed",
            [
                [deps.auxFetchJson, "signal", 2],
                [deps.globalFetch, "abortSignal", 1],
            ],
        ],
    ] as const)("passes the caller's signal to every %s request", async (provider, transports) => {
        settings.memoryTranslateMedia.sdProvider = provider;
        const { signal } = new AbortController();
        const comfy = [Response.json({ prompt_id: "generated" }), Response.json(completedHistory), bytes()];
        deps.globalFetch.mockImplementation(async (url: string, arg) => {
            switch (provider) {
                case "webui":
                    return { ok: true, data: { images: ["AQID"] } };
                case "novelai":
                    return { ok: true, data: new Uint8Array([1, 2, 3]) };
                case "comfy":
                case "comfyui":
                    return globalFetchFromResponse(async () => comfy.shift()!, url, arg);
                case "fal":
                    return { ok: true, data: { images: [{ url: "https://images.test/result.png" }] } };
                case "openai-compat":
                    return { ok: true, data: { data: [{ b64_json: "AQID" }] } };
                case "wavespeed":
                    if (url !== wavespeedOutput) throw new Error(`Unexpected WaveSpeed globalFetch ${url}`);
                    return { ok: true, data: new Uint8Array([1, 2, 3]), headers: { "content-type": "image/png" } };
                default:
                    throw new Error(`Unexpected transport for ${provider}`);
            }
        });
        deps.zip.mockResolvedValue(uri);
        deps.auxFetchJson.mockImplementation(async (_op: string, url: string) =>
            provider === "wavespeed"
                ? wavespeedTask(url)
                : provider === "Imagen"
                  ? imagen
                  : { ok: true, data: { data: [{ b64_json: "AQID" }] } },
        );
        deps.auxFetch.mockImplementation(async () => bytes());

        await expect(generateAIImage("garden", char, "blurry", "inlay", { signal })).resolves.toBe(
            provider === "fal" ? "https://images.test/result.png" : uri,
        );
        for (const [transport, signalKey, requests] of transports) {
            expect(transport).toHaveBeenCalledTimes(requests);
            const optionsIndex = transport === deps.globalFetch ? 1 : 2;
            for (const call of transport.mock.calls) {
                expect(call[optionsIndex][signalKey]).toBe(signal);
            }
        }
        if (provider === "stability") {
            expect(deps.auxFetch.mock.calls[0][0]).toBe("stability-image");
            expect(deps.fetchNative).not.toHaveBeenCalled();
        }
        if (provider === "wavespeed") {
            expect(deps.auxFetchJson.mock.calls.map(([op]) => op)).toEqual(["wavespeed-submit", "wavespeed-result"]);
            // No request the tab sends carries the WaveSpeed key, including the output download.
            expect(deps.globalFetch.mock.calls[0][0]).toBe(wavespeedOutput);
            expect(deps.globalFetch.mock.calls[0][1].headers?.Authorization).toBeUndefined();
            expect(JSON.stringify([deps.auxFetchJson.mock.calls, deps.globalFetch.mock.calls])).not.toContain(
                wavespeedKey,
            );
        }
    });

    it("passes the stableDiff signal to the prompt request and image generation", async () => {
        const { signal } = new AbortController();
        await expect(stableDiff(char, "describe the garden", { signal })).resolves.toBe("");
        expect(deps.request).toHaveBeenCalledOnce();
        expect(deps.request.mock.calls[0][2]).toBe(signal);
        expect(deps.auxFetchJson).toHaveBeenCalledOnce();
        expect(deps.auxFetchJson.mock.calls[0][2].signal).toBe(signal);
    });

    it("rejects an abort during ComfyUI polling without another fetch or image delivery", async () => {
        settings.memoryTranslateMedia.sdProvider = "comfyui";
        comfyAnswers(Response.json({}), Response.json(completedHistory), bytes());
        const controller = new AbortController();
        const reason = { message: "Image cancelled by caller" };
        const writes = vi.fn();
        const unsubscribe = CharEmotion.subscribe(writes);
        writes.mockClear();
        const delivered = vi.fn();
        const rejected = vi.fn();
        const settled = generateAIImage("garden", char, "blurry", "", { signal: controller.signal }).then(
            delivered,
            rejected,
        );
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(comfyReads()).toHaveLength(1);

            controller.abort(reason);
            await vi.advanceTimersByTimeAsync(0);
            expect(rejected).toHaveBeenCalledOnce();
            expect(rejected.mock.calls[0][0]).toBe(reason);
            await vi.advanceTimersByTimeAsync(1000);

            expect(comfyReads()).toHaveLength(1);
            expect(delivered).not.toHaveBeenCalled();
            expect(writes).not.toHaveBeenCalled();
            expect(deps.alert).not.toHaveBeenCalled();
        } finally {
            await vi.runAllTimersAsync();
            await settled;
            unsubscribe();
        }
    });

    it("polls only the submitted ComfyUI prompt's scoped history", async () => {
        settings.memoryTranslateMedia.sdProvider = "comfyui";
        comfyAnswers(
            Response.json({ unrelated: completedHistory.generated }),
            Response.json(completedHistory),
            bytes(),
        );

        const work = generateAIImage("garden", char, "blurry", "inlay");
        await vi.runAllTimersAsync();
        await expect(work).resolves.toBe(uri);
        expect(comfyReads()).toEqual(["/history/generated", "/history/generated", "/view"]);
    });

    it.each([404, 405])("keeps using unscoped ComfyUI history after a scoped %s response", async (status) => {
        settings.memoryTranslateMedia.sdProvider = "comfyui";
        comfyAnswers(
            new Response("Scoped history is unsupported", { status }),
            Response.json({}),
            Response.json(completedHistory),
            bytes(),
        );

        const work = generateAIImage("garden", char, "blurry", "inlay");
        await vi.runAllTimersAsync();
        await expect(work).resolves.toBe(uri);
        expect(comfyReads()).toEqual(["/history/generated", "/history", "/history", "/view"]);
        expect(deps.alert).not.toHaveBeenCalled();
    });

    it.each([
        { failure: "an HTTP error", answer: () => Response.json({}, { status: 503 }), message: "503" },
        { failure: "a lost connection", answer: () => new TypeError("Failed to fetch"), message: "Failed to fetch" },
    ])(
        "alerts and stops on a ComfyUI history failure other than unsupported scoped history: $failure",
        async ({ answer, message }) => {
            settings.memoryTranslateMedia.sdProvider = "comfyui";
            comfyAnswers(answer(), Response.json(completedHistory), bytes());
            const before = get(CharEmotion);

            const work = generateAIImage("garden", char, "blurry", "");
            await vi.runAllTimersAsync();
            await work;
            expect(deps.alert.mock.calls.map(([error]) => String(error))).toEqual([expect.stringContaining(message)]);
            expect(comfyReads()).toHaveLength(1);
            expect(get(CharEmotion)).toBe(before);
        },
    );

    it.each([
        ["display", ""],
        ["inlay", "inlay"],
    ])(
        "rejects a late provider answer after abort without alerting or delivering the %s image",
        async (_, delivery) => {
            settings.memoryTranslateMedia.sdProvider = "webui";
            const answer = deferred<{ ok: boolean; data: { images: string[] } }>();
            deps.globalFetch.mockReturnValue(answer.promise);
            const controller = new AbortController();
            const reason = { message: "Image cancelled by caller" };
            const before = get(CharEmotion);
            const writes = vi.fn();
            const unsubscribe = CharEmotion.subscribe(writes);
            writes.mockClear();
            try {
                const work = generateAIImage("garden", char, "blurry", delivery, { signal: controller.signal });
                expect(deps.globalFetch).toHaveBeenCalledOnce();
                controller.abort(reason);
                answer.resolve({ ok: true, data: { images: ["AQID"] } });

                await expect(work).rejects.toBe(reason);
                expect(get(CharEmotion)).toBe(before);
                expect(writes).not.toHaveBeenCalled();
                expect(deps.alert).not.toHaveBeenCalled();
            } finally {
                unsubscribe();
            }
        },
    );

    it.each([false, true])(
        "fails closed with alertError and zero network requests when NovelAI img2img has no valid reference image (storedKey=%s)",
        async (hasStoredKey) => {
            settings.memoryTranslateMedia.sdProvider = "novelai";
            settings.memoryTranslateMedia.NAII2I = true;
            settings.secrets.NAIApiKey = hasStoredKey ? "pst-fixture-key" : "";

            // 1. Empty character avatar image without uploaded image
            const noAvatarChar = { ...structuredClone(char), image: "" };
            const read = vi.spyOn(assetClient, "readAsset");
            await expect(generateAIImage("garden", noAvatarChar, "blurry", "inlay")).resolves.toBe(false);
            expect(read).not.toHaveBeenCalled();
            expect(deps.alert).toHaveBeenCalledTimes(1);
            expect(deps.auxFetch).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();

            // 2. Character avatar read returns null or 0-byte buffer
            for (const emptyBytes of [null, Buffer.alloc(0)]) {
                deps.alert.mockClear();
                read.mockResolvedValueOnce(emptyBytes as any);
                const withAvatar = { ...structuredClone(char), image: "assets/avatar.png" };
                await expect(generateAIImage("garden", withAvatar, "blurry", "")).resolves.toBe(false);
                expect(deps.alert).toHaveBeenCalledTimes(1);
                expect(deps.auxFetch).not.toHaveBeenCalled();
                expect(deps.globalFetch).not.toHaveBeenCalled();
            }

            // 3. Character avatar read throws
            deps.alert.mockClear();
            read.mockRejectedValueOnce(new Error("storage unavailable"));
            await expect(
                generateAIImage("garden", { ...structuredClone(char), image: "assets/avatar.png" }, "blurry", ""),
            ).resolves.toBe(false);
            expect(deps.alert).toHaveBeenCalledTimes(1);
            expect(deps.auxFetch).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();

            // 4. Uploaded reference asset returns 0-byte buffer
            deps.alert.mockClear();
            settings.memoryTranslateMedia.NAIImgConfig.image = "assets/upload.png";
            settings.memoryTranslateMedia.NAIImgConfig.base64image = "";
            read.mockResolvedValueOnce(Buffer.alloc(0));
            await expect(generateAIImage("garden", noAvatarChar, "blurry", "inlay")).resolves.toBe(false);
            expect(deps.alert).toHaveBeenCalledTimes(1);
            expect(deps.auxFetch).not.toHaveBeenCalled();
            expect(deps.globalFetch).not.toHaveBeenCalled();
        },
    );
});
