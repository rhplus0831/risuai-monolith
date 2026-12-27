import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ClientCharacter } from "../storage/characterStore.svelte";
import type { AuxSecretPath } from "../storage/auxSecrets";

const deps = vi.hoisted(() => ({
    auxFetch: vi.fn(),
    auxFetchJson: vi.fn(),
    authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    globalFetch: vi.fn(),
    auxSecretSet: vi.fn(),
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
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: deps.authFetch }),
);
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({ globalFetch: deps.globalFetch }),
);
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock());
vi.mock("../stores.svelte", async () => (await import("../tests/storesMock")).createStoresMock());
vi.mock("./request/request", async () => (await import("./request/tests/requestMock")).createRequestMock());

import { clearTTSCache, getElevenTTSVoices, sayTTS } from "./tts";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";

/** An operation name of `AUX_OPS` (server/src/llm/auxOps.ts), kept local so the client type check stays out of server code. */
type AuxOpName = string;

const SENTINEL = "aux-secret-must-stay-on-server";
const rows: {
    name: string;
    op: AuxOpName;
    secret: AuxSecretPath;
    url: string;
    character?: Partial<ClientCharacter>;
    body?: unknown;
    method: string;
}[] = [
    {
        name: "ElevenLabs speech",
        op: "elevenlabs-tts",
        secret: "elevenLabKey",
        url: "https://api.elevenlabs.io/v1/text-to-speech/voice-test",
        character: { ttsMode: "elevenlab", ttsSpeech: "voice-test" },
        method: "POST",
        body: { text: "Hello world", model_id: "eleven_multilingual_v2" },
    },
    {
        name: "NovelAI speech",
        op: "novelai-tts",
        secret: "NAIApiKey",
        url: "https://api.novelai.net/ai/generate-voice?text=Hello%20world&voice=-1&seed=seed%20voice&opus=false&version=v2",
        character: { ttsMode: "novelai", naittsConfig: { voice: "seed voice", version: "v2" } },
        method: "GET",
    },
    {
        name: "Hugging Face speech",
        op: "huggingface-tts",
        secret: "huggingfaceKey",
        url: "https://router.huggingface.co/hf-inference/models/test/voice",
        character: { ttsMode: "huggingface", hfTTS: { model: "test/voice", language: "en" } },
        method: "POST",
        body: { inputs: "Hello world" },
    },
    {
        name: "Fish Speech",
        op: "fishspeech-tts",
        secret: "fishSpeechKey",
        url: "https://api.fish.audio/v1/tts",
        character: {
            ttsMode: "fishspeech",
            fishSpeechConfig: {
                model: { _id: "fish-model", title: "Fish model", description: "Fixture voice" },
                chunk_length: 200,
                normalize: true,
            },
        },
        method: "POST",
        body: {
            text: "Hello world",
            reference_id: "fish-model",
            chunk_length: 200,
            normalize: true,
            format: "mp3",
            mp3_bitrate: 192,
        },
    },
    {
        name: "ElevenLabs voices",
        op: "elevenlabs-voices",
        secret: "elevenLabKey",
        url: "https://api.elevenlabs.io/v1/voices",
        method: "GET",
    },
];

beforeEach(() => {
    vi.clearAllMocks();
    clearTTSCache();
    installFlatDatabase({
        characters: [],
        elevenLabKey: SENTINEL,
        NAIApiKey: SENTINEL,
        huggingfaceKey: SENTINEL,
        fishSpeechKey: SENTINEL,
    });
    // Stop at the provider response: audio decoding/playback is outside credential routing.
    deps.auxFetch.mockImplementation(async () => new Response("provider refused", { status: 401 }));
    deps.auxFetchJson.mockResolvedValue({ ok: true, data: { voices: [] }, status: 200 });
    deps.globalFetch.mockResolvedValue({
        ok: false,
        data: new TextEncoder().encode("provider refused"),
        status: 401,
        headers: {},
    });
});
afterEach(() => {
    clearTTSCache();
    vi.restoreAllMocks();
});

describe("auxiliary TTS credentials", () => {
    it("translates English into the Hugging Face voice language before requesting speech", async () => {
        installFlatDatabase({
            characters: [],
            translatorType: "deeplX",
            noWaitForTranslate: true,
            deeplXOptions: { url: "https://deeplx.test" },
        });
        deps.auxSecretSet.mockReturnValue(true);
        deps.auxFetchJson.mockResolvedValueOnce({ ok: true, status: 200, data: { data: "こんにちは" } });
        const speaker = {
            chaId: "voice-character",
            ttsMode: "huggingface",
            hfTTS: { model: "test/voice", language: "ja" },
        } as ClientCharacter;

        await sayTTS(speaker, "Hello");

        expect(deps.auxFetchJson).toHaveBeenCalledExactlyOnceWith(
            "deeplx-translate",
            "https://deeplx.test/translate",
            expect.objectContaining({ body: { text: "Hello", source_lang: "EN", target_lang: "JA" } }),
        );
        expect(deps.auxFetch).toHaveBeenCalledExactlyOnceWith(
            "huggingface-tts",
            "https://router.huggingface.co/hf-inference/models/test/voice",
            expect.objectContaining({ body: { inputs: "こんにちは" } }),
        );
    });

    it.each([
        {
            name: "VOICEVOX",
            voice: {
                ttsMode: "VOICEVOX",
                ttsSpeech: "3",
                voicevoxConfig: { SPEED_SCALE: 1, PITCH_SCALE: 0, VOLUME_SCALE: 1, INTONATION_SCALE: 1 },
            },
            spoken: "https://voicevox.test/audio_query?text=Hello&speaker=3",
        },
        {
            name: "a Japanese Hugging Face voice",
            voice: { ttsMode: "huggingface", hfTTS: { model: "test/voice", language: "ja" } },
            spoken: "https://router.huggingface.co/hf-inference/models/test/voice",
        },
    ])("sends no speech text to a translator through $name while Translator Language is Disabled", async (row) => {
        installFlatDatabase({
            characters: [],
            translator: "",
            translatorType: "google",
            voicevoxUrl: "https://voicevox.test",
        });
        deps.auxSecretSet.mockReturnValue(false);
        const voicevox = vi.fn(async (_url: URL) => new Response("engine refused", { status: 500 }));
        vi.stubGlobal("fetch", voicevox);
        onTestFinished(() => void vi.unstubAllGlobals());

        await sayTTS({ chaId: "voice-character", ...row.voice } as ClientCharacter, "Hello");

        const requests = [...deps.globalFetch.mock.calls, ...voicevox.mock.calls].map(([url]) => String(url));
        expect(requests).toEqual([row.spoken]);
        if (row.voice.ttsMode === "huggingface") {
            expect(deps.globalFetch.mock.calls[0][1].body).toEqual({ inputs: "Hello" });
        }
    });

    it("sends a normalized Hugging Face model URL through /proxy2", async () => {
        const { auxFetch } = await vi.importActual<typeof import("../network/auxFetch")>("../network/auxFetch");
        deps.auxFetch.mockImplementationOnce(auxFetch);
        deps.auxSecretSet.mockReturnValue(true);
        deps.authFetch.mockResolvedValueOnce(new Response("provider refused", { status: 401 }));
        const speaker = {
            chaId: "voice-character",
            ttsMode: "huggingface",
            hfTTS: { model: "  test/voice/// \n", language: "en" },
        } as ClientCharacter;

        await sayTTS(speaker, "Hello world");

        expect(deps.authFetch).toHaveBeenCalledOnce();
        const [path, request] = deps.authFetch.mock.calls[0];
        expect(path).toBe("/proxy2");
        expect(request).toMatchObject({
            method: "POST",
            headers: {
                "risu-aux-op": "huggingface-tts",
                "risu-url": encodeURIComponent("https://router.huggingface.co/hf-inference/models/test/voice"),
            },
            body: JSON.stringify({ inputs: "Hello world" }),
        });
    });

    it.each(rows)("$name uses the keyed operation without a key and preserves keyless globalFetch", async (row) => {
        const invoke = () =>
            row.character
                ? sayTTS({ chaId: "voice-character", ...row.character } as ClientCharacter, "Hello *world*")
                : getElevenTTSVoices();
        deps.auxSecretSet.mockReturnValue(true);
        await invoke();
        const transport = row.character ? deps.auxFetch : deps.auxFetchJson;
        expect(transport).toHaveBeenCalledTimes(1);
        const [op, url, init] = transport.mock.calls[0];
        expect([op, url, init.method, init.body]).toEqual([row.op, row.url, row.method, row.body]);
        expect(JSON.stringify(transport.mock.calls)).not.toContain(SENTINEL);
        expect(Object.keys(init.headers ?? {}).map((key) => key.toLowerCase())).not.toEqual(
            expect.arrayContaining(["authorization"]),
        );
        expect(init.headers ?? {}).not.toHaveProperty("xi-api-key");
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);

        vi.clearAllMocks();
        clearTTSCache();
        // Leave the sentinel in settings: only auxSecretSet may decide which transport to use.
        deps.auxSecretSet.mockReturnValue(false);
        if (!row.character) deps.globalFetch.mockResolvedValue({ ok: true, data: { voices: [] }, status: 200 });
        await invoke();
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(deps.auxFetchJson).not.toHaveBeenCalled();
        expect(deps.globalFetch).toHaveBeenCalledTimes(1);
        const [keylessUrl, keylessInit] = deps.globalFetch.mock.calls[0];
        expect([keylessUrl, keylessInit.method, keylessInit.body]).toEqual([row.url, row.method, row.body]);
        if (row.character) expect(keylessInit.rawResponse).toBe(true);
        expect(JSON.stringify(deps.globalFetch.mock.calls)).not.toContain(SENTINEL);
        expect(deps.auxSecretSet).toHaveBeenCalledWith(row.secret);
    });
});
