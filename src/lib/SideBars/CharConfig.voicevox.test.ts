// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const io = vi.hoisted(() => ({ server: null as any }));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: async (path, init, options) => {
            options?.beforeDispatch?.();
            return io.server.fetch(path, init);
        },
    }),
);

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        holdFileSrc: () => ({ src: Promise.resolve(""), release: () => {} }),
        getFileSrc: vi.fn(async () => ""),
    }),
);
vi.mock("src/ts/characters", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/characters")>()),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    countTokens: vi.fn(async () => 0),
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/RegexList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));

import { language } from "src/lang";
import { CharConfigSubMenu } from "src/ts/stores.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { bootMutations, warmMutationGraph } from "src/ts/storage/tests/mutationStoresHarness";
import { getVOICEVOXVoices } from "src/ts/process/tts";
import CharConfig from "./CharConfig.svelte";

let target: HTMLDivElement;
let instance: ReturnType<typeof mount>;

beforeAll(() => warmMutationGraph());

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify([]))),
    );
    installFlatDatabaseWithChats({
        voicevoxUrl: "http://voicevox.test",
        characters: [
            {
                chaId: "voicevox-character",
                type: "character",
                name: "Voice",
                desc: "",
                firstMessage: "",
                ttsMode: "VOICEVOX",
                voicevoxConfig: { SPEED_SCALE: 1, PITCH_SCALE: 0, VOLUME_SCALE: 1, INTONATION_SCALE: 1 },
                chatPage: 0,
                chats: [{ id: "voice-chat", name: "Chat", note: "", localLore: [], message: [] }],
            },
        ],
    });
    selectCharacter("voicevox-character");
    CharConfigSubMenu.set(5);
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
});

afterEach(async () => {
    await unmount(instance);
    target.remove();
    CharConfigSubMenu.set(0);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it("shows the Web Speech fallback when the browser has no speechSynthesis global", () => {
    vi.stubGlobal("speechSynthesis", undefined);
    Reflect.deleteProperty(globalThis, "speechSynthesis");
    flushSync(() => {
        selectedCharacter()!.ttsMode = "webspeech";
    });
    expect(target.textContent).toContain("Web Speech isn't supported");
});

describe("the VOICEVOX speaker list", () => {
    const speaker = JSON.stringify([{ name: "Normal", id: "3" }]);

    /** Opens the tab on a character with a stored speaker, and returns the speaker select once the voices settled. */
    async function openWithStoredSpeaker() {
        await unmount(instance);
        selectedCharacter()!.voicevoxConfig.speaker = speaker;
        instance = mount(CharConfig, { target });
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        const caption = [...target.querySelectorAll("span")].find((node) => node.textContent === "Speaker")!;
        return caption.nextElementSibling as HTMLSelectElement;
    }

    it.each([
        ["the server URL is invalid", "not a url", async () => Response.json([])],
        ["the request fails", "http://voicevox.test", () => Promise.reject(new TypeError("Failed to fetch"))],
        ["the server fails", "http://voicevox.test", async () => Response.json({ detail: "down" }, { status: 500 })],
    ])("is empty and keeps the stored speaker when %s", async (_, url, answer) => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        onTestFinished(() => logged.mockRestore());
        settings.memoryTranslateMedia.voicevoxUrl = url;
        vi.stubGlobal("fetch", vi.fn(answer));

        await expect(getVOICEVOXVoices()).resolves.toEqual([]);
        const select = await openWithStoredSpeaker();
        expect(select.options).toHaveLength(0);
        expect(selectedCharacter()!.voicevoxConfig.speaker).toBe(speaker);
    });

    it("offers the server's speakers after a None entry", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => Response.json([{ name: "Zundamon", styles: [{ name: "Normal", id: 3 }] }])),
        );
        const select = await openWithStoredSpeaker();
        expect([...select.options].map((option) => option.textContent)).toEqual(["None", "Zundamon"]);
        expect(select.value).toBe(speaker);
        expect(selectedCharacter()!.voicevoxConfig.speaker).toBe(speaker);
    });
});

it("says whether a VOICEVOX or Huggingface voice's text is translated first, and by which translator", () => {
    const media = settings.memoryTranslateMedia;
    const shows = (line: string) => [...target.querySelectorAll("span")].some((node) => node.textContent === line);
    const { ttsTextAsIs, ttsTextTranslated, ttsTextTranslationOff } = language;
    media.translatorType = "google";
    flushSync(() => (media.translator = ""));
    expect(shows(ttsTextTranslationOff)).toBe(true);
    flushSync(() => (media.translator = "ko"));
    expect(shows(ttsTextTranslated("Google"))).toBe(true);
    flushSync(() => (media.translatorType = "deepl"));
    expect(shows(ttsTextTranslated("DeepL"))).toBe(true);

    flushSync(() => {
        selectedCharacter()!.hfTTS = { model: "test/voice", language: "ja" };
        selectedCharacter()!.ttsMode = "huggingface";
    });
    expect(shows(ttsTextTranslated("DeepL"))).toBe(true);
    flushSync(() => (media.translator = ""));
    expect(shows(ttsTextTranslationOff)).toBe(true);
    // An English voice never translates, whatever the setting says.
    for (const translator of ["", "ko"]) {
        flushSync(() => {
            media.translator = translator;
            selectedCharacter()!.hfTTS.language = "en";
        });
        expect(shows(ttsTextAsIs)).toBe(true);
    }
});

it.each([
    ["Speed scale", "SPEED_SCALE", 1, 1.4],
    ["Pitch scale", "PITCH_SCALE", 0, -0.25],
    ["Volume scale", "VOLUME_SCALE", 1, 0.6],
    ["Intonation scale", "INTONATION_SCALE", 1, 1.2],
] as const)("stores finite %s input and restores its default on an empty change", (label, key, fallback, finite) => {
    const caption = [...target.querySelectorAll("span")].find((node) => node.textContent === label)!;
    const input = caption.nextElementSibling as HTMLInputElement;
    expect(input.type).toBe("number");

    for (const [typed, expected] of [
        [String(finite), finite],
        ["", fallback],
    ] as const) {
        input.value = typed;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
        const config = selectedCharacter()!.voicevoxConfig;
        expect(config[key]).toBe(expected);
        expect(JSON.parse(JSON.stringify(config))[key]).toBe(expected);
        expect(input.value).toBe(String(expected));
    }
});

it("keeps every focused blank VOICEVOX scale out of persisted records until change restores its default", async () => {
    await unmount(instance);
    const { fake, sync, characterStore, record } = await bootMutations((server) => (io.server = server));
    try {
        settings.memoryTranslateMedia.voicevoxUrl = "http://voicevox.test";
        characterStore.updateCharacter("c", {
            ttsMode: "VOICEVOX",
            voicevoxConfig: { SPEED_SCALE: 1, PITCH_SCALE: 0, VOLUME_SCALE: 1, INTONATION_SCALE: 1 },
        });
        selectCharacter("c");
        CharConfigSubMenu.set(5);
        instance = mount(CharConfig, { target });
        flushSync();

        for (const [label, key, fallback, finite] of [
            ["Speed scale", "SPEED_SCALE", 1, 1.4],
            ["Pitch scale", "PITCH_SCALE", 0, -0.25],
            ["Volume scale", "VOLUME_SCALE", 1, 0.6],
            ["Intonation scale", "INTONATION_SCALE", 1, 1.2],
        ] as const) {
            const caption = [...target.querySelectorAll("span")].find((node) => node.textContent === label)!;
            const input = caption.nextElementSibling as HTMLInputElement;
            input.focus();
            input.value = String(finite);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
            await sync.flushResources();
            expect(record("characters", "c").voicevoxConfig[key], label).toBe(finite);

            input.value = "";
            input.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
            await sync.flushResources();
            expect(document.activeElement).toBe(input);
            expect(input.value, label).toBe("");
            expect(selectedCharacter()!.voicevoxConfig[key], label).toBe(finite);
            expect(record("characters", "c").voicevoxConfig[key], label).toBe(finite);

            input.dispatchEvent(new Event("change", { bubbles: true }));
            flushSync();
            await sync.flushResources();
            expect(input.value, label).toBe(String(fallback));
            expect(record("characters", "c").voicevoxConfig[key], label).toBe(fallback);
        }
    } finally {
        sync.stopResourceSync();
        fake.close();
    }
});
