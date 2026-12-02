import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The OpenAI TTS routing of `sayTTS`. The stored OpenAI key is write-only and only reaches
// `api.openai.com`, through the server's `openai-tts` operation (`auxFetch`); a character bound to a
// named key goes through the server's `openai-tts-character` operation with its id and no key, to any
// base URL; a custom base URL with the stored key but no binding is refused with `ttsCustomUrlNeedsKey`;
// a keyless custom endpoint is called as before.

const { deps } = vi.hoisted(() => ({
    deps: {
        auxFetch: vi.fn(),
        globalFetch: vi.fn(),
        isSecretSet: vi.fn(),
        alertError: vi.fn(),
        db: {} as Record<string, unknown>,
    },
}));

vi.mock("../network/auxFetch", () => ({ auxFetch: (...args: unknown[]) => deps.auxFetch(...args) }));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        globalFetch: (...args: unknown[]) => deps.globalFetch(...args),
    }),
);
vi.mock("../storage/llmSecrets.svelte", () => ({ isSecretSet: (path: unknown) => deps.isSecretSet(path) }));
vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: (message: string) => deps.alertError(message),
    }),
);
vi.mock("../storage/database.svelte", () => ({
    getDatabase: () => deps.db,
    getCurrentCharacter: () => null,
    // The stores' module effect (`modules.ts`' `getModules`) reads the selected chat; none is selected here.
    getCurrentChat: () => undefined,
}));
vi.mock("../translator/translator", () => ({ runTranslator: vi.fn(), translateVox: vi.fn() }));
vi.mock("../util", () => ({ sleep: vi.fn(), checkPersonaBinded: () => null }));
vi.mock("./transformers", () => ({ runVITS: vi.fn() }));
vi.mock("src/lang", () => ({
    language: { ttsCustomUrlNeedsKey: "custom-url-needs-key", errors: { httpError: "HTTP error: " } },
}));

import { clearTTSCache, sayTTS } from "./tts";

const OFFICIAL = "https://api.openai.com/v1";
const CUSTOM = "https://tts.example.test/v1";

function character(config: { baseURL?: string; apiKey?: string } = {}) {
    return {
        chaId: "c1",
        ttsMode: "openai",
        oaiTTSConfig: {
            enabled: true,
            baseURL: config.baseURL ?? "",
            apiKey: config.apiKey ?? "",
            model: "tts-1",
            voice: "nova",
            format: "mp3",
        },
    } as never;
}

/** A refused answer, so the call ends in an alert and never reaches the audio pipeline. */
const refused = (body: unknown) => ({ ok: false, data: body });

beforeEach(() => {
    clearTTSCache();
    deps.db = {};
    deps.isSecretSet.mockReturnValue(true);
    deps.auxFetch.mockResolvedValue(Response.json({ error: { message: "nope" } }, { status: 401 }));
    deps.globalFetch.mockResolvedValue(refused({ error: { message: "nope" } }));
});

afterEach(() => {
    vi.clearAllMocks();
});

describe("sayTTS with the OpenAI provider", () => {
    it("uses the stored key through the server for the official endpoint, without the key in the request", async () => {
        await sayTTS(character(), "Hello *world*");
        expect(deps.auxFetch).toHaveBeenCalledTimes(1);
        const [op, url, init] = deps.auxFetch.mock.calls[0] as [string, string, Record<string, unknown>];
        expect(op).toBe("openai-tts");
        expect(url).toBe(`${OFFICIAL}/audio/speech`);
        expect(init.method).toBe("POST");
        expect(init.headers).toEqual({ "Content-Type": "application/json" });
        expect(init.body).toEqual({ model: "tts-1", input: "Hello world", voice: "nova", response_format: "mp3" });
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.isSecretSet).toHaveBeenCalledWith({ kind: "flat", field: "openAIKey" });
        // The same for the official URL with a trailing slash, and a blank key of its own.
        await sayTTS(character({ baseURL: `${OFFICIAL}/`, apiKey: "   " }), "again");
        expect(deps.auxFetch).toHaveBeenCalledTimes(2);
        expect(deps.globalFetch).not.toHaveBeenCalled();
    });

    it("refuses a custom base URL with the stored key and no key of its own, sending nothing", async () => {
        await sayTTS(character({ baseURL: CUSTOM }), "Hello");
        expect(deps.alertError).toHaveBeenCalledWith("custom-url-needs-key");
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(deps.globalFetch).not.toHaveBeenCalled();
    });

    it("sends a character bound to a named key through the server's character operation with its id, to any base URL, with no key from the tab", async () => {
        const bound = (baseURL: string) =>
            ({
                chaId: "c1",
                ttsMode: "openai",
                oaiTTSConfig: {
                    enabled: true,
                    baseURL,
                    credentialId: "cred-tts",
                    model: "tts-1",
                    voice: "nova",
                    format: "mp3",
                },
            }) as never;
        // A custom base URL with the stored key set: the binding, not the stored key, decides; no refusal.
        await sayTTS(bound(CUSTOM), "Hello");
        // The official URL with the stored key set: still the character's operation, not `openai-tts`.
        await sayTTS(bound(`${OFFICIAL}/`), "Hello");
        // No stored key at all: the binding alone routes through the server.
        deps.isSecretSet.mockReturnValue(false);
        await sayTTS(bound(CUSTOM), "Again");
        expect(deps.globalFetch).not.toHaveBeenCalled();
        expect(deps.alertError).not.toHaveBeenCalledWith("custom-url-needs-key");
        expect(deps.auxFetch).toHaveBeenCalledTimes(3);
        const calls = deps.auxFetch.mock.calls as [string, string, Record<string, unknown>][];
        expect(calls.map(([op, url]) => [op, url])).toEqual([
            ["openai-tts-character", `${CUSTOM}/audio/speech`],
            ["openai-tts-character", `${OFFICIAL}/audio/speech`],
            ["openai-tts-character", `${CUSTOM}/audio/speech`],
        ]);
        for (const [, , init] of calls) {
            expect(init.characterId).toBe("c1");
            expect(init.method).toBe("POST");
            expect(init.headers).toEqual({ "Content-Type": "application/json" });
        }
        expect(calls[0][2].body).toEqual({ model: "tts-1", input: "Hello", voice: "nova", response_format: "mp3" });
        // Nothing the tab sends names a key or an Authorization header.
        const sent = JSON.stringify(calls);
        expect(sent).not.toMatch(/authorization|bearer|apiKey/i);
    });

    it("calls a keyless endpoint without any Authorization header when no key is stored", async () => {
        deps.isSecretSet.mockReturnValue(false);
        await sayTTS(character({ baseURL: CUSTOM }), "Hello");
        await sayTTS(character(), "Hello");
        expect(deps.auxFetch).not.toHaveBeenCalled();
        expect(deps.globalFetch).toHaveBeenCalledTimes(2);
        for (const call of deps.globalFetch.mock.calls as [string, Record<string, any>][]) {
            expect(call[1].headers).toEqual({ "Content-Type": "application/json" });
        }
        expect(deps.globalFetch.mock.calls.map(([url]) => url)).toEqual([
            `${CUSTOM}/audio/speech`,
            `${OFFICIAL}/audio/speech`,
        ]);
        expect(deps.alertError).not.toHaveBeenCalledWith("custom-url-needs-key");
    });
});

describe("sayTTS with a character credential binding", () => {
    it("ignores a disabled character binding and uses the global official endpoint", async () => {
        await sayTTS(
            {
                chaId: "c1",
                ttsMode: "openai",
                oaiTTSConfig: { enabled: false, credentialId: "speech", baseURL: CUSTOM },
            } as never,
            "Disabled override",
        );
        expect(deps.auxFetch).toHaveBeenCalledTimes(1);
        expect(deps.auxFetch.mock.calls[0][0]).toBe("openai-tts");
        expect(deps.auxFetch.mock.calls[0][1]).toBe(`${OFFICIAL}/audio/speech`);
        expect(deps.auxFetch.mock.calls[0][2]).not.toHaveProperty("characterId");
        expect(deps.globalFetch).not.toHaveBeenCalled();
    });
});
