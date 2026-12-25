// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    extractCardSnapshot,
    overlayCharacterVersion,
    transitionGreetingIndex,
    type CharacterCardSnapshot,
} from "../characterVersions.ts";

const local = {
    chaId: "owner",
    type: "character",
    chatFolders: [{ id: "folder", name: "Stories" }],
    trashTime: 123,
    versions: [{ id: "v1", label: "Original", characterVersion: "1", createdAt: 10 }],
    imported: true,
    lastInteraction: 42,
    notes: "Personal notes",
    ttsMode: "vits",
    ttsSpeech: "voice",
    ttsReadOnlyQuoted: true,
    oaiVoice: "nova",
    oaiTTSConfig: { model: "tts-1" },
    voicevoxConfig: { SPEED_SCALE: 1.2 },
    naittsConfig: { voice: "seed" },
    gptSoVitsConfig: { text_lang: "en" },
    fishSpeechConfig: { reference_id: "fish" },
    hfTTS: { model: "local", language: "en" },
    vits: { files: { model: "assets/model.bin" } },
    supaMemory: true,
    supaMemoryOnCount: 5,
    structuredMemoryLanguage: "ko",
    structuredMemoryInstructions: "Keep my timeline",
    customNotificationMessage: "Ready",
    remoteMedia: { allowed: ["pics.example"], refused: [] },
    chats: [{ id: "chat" }],
    chatPage: 2,
    reloadKeys: 3,
};
const card = {
    name: "Old card",
    firstMessage: "Hello",
    alternateGreetings: ["Welcome"],
    desc: "Old description",
    image: "assets/old.png",
    globalLore: [],
    customscript: [],
    triggerscript: [],
    modules: ["live-module"],
    backgroundCSS: ".old {}",
    characterVersion: "1",
};
const asCard = (value: unknown) => value as CharacterCardSnapshot;

describe("character card snapshots", () => {
    it("extracts only present card fields without changing the character or filling absent fields", () => {
        const character = { ...local, ...card };
        const before = structuredClone(character);
        const extracted = extractCardSnapshot(asCard(character));
        expect(extracted).toStrictEqual(card);
        expect(extracted).not.toBe(character);
        expect(extracted).not.toHaveProperty("nickname");
        expect(character).toStrictEqual(before);
    });

    it("replaces the whole card domain including absence while preserving every head-local setting", () => {
        const base = {
            ...local,
            ...card,
            name: "New head",
            nickname: "Only on the new head",
            translatorNote: "New note",
        };
        const snapshot = asCard({ ...card, name: "Archived card" });
        const before = structuredClone({ base, snapshot });
        const overlaid = overlayCharacterVersion(base as typeof base & CharacterCardSnapshot, snapshot);
        expect(overlaid).toStrictEqual({ ...local, ...card, name: "Archived card" });
        expect(overlaid).not.toBe(base);
        expect(overlaid).not.toHaveProperty("nickname");
        expect(overlaid).not.toHaveProperty("translatorNote");
        expect({ base, snapshot }).toStrictEqual(before);
    });

    it("keeps the exact displayed greeting across main and alternate moves, choosing the first match or retaining the stored index", () => {
        const from = { firstMessage: "Main", alternateGreetings: ["Alternate", "Repeated"] };
        const cases = [
            { stored: -1, to: { firstMessage: "New", alternateGreetings: ["Other", "Main", "Main"] }, expected: 1 },
            { stored: 0, to: { firstMessage: "Alternate", alternateGreetings: ["Alternate"] }, expected: -1 },
            { stored: 1, to: { firstMessage: "New", alternateGreetings: ["Repeated", "Repeated"] }, expected: 0 },
            { stored: -1, to: { firstMessage: "Main", alternateGreetings: ["Main"] }, expected: -1 },
            {
                stored: 0,
                to: { firstMessage: "New", alternateGreetings: ["Other", "alternate", "Alternate "] },
                expected: 0,
            },
            { stored: 9, to: { firstMessage: "New", alternateGreetings: ["Main"] }, expected: 0 },
            { stored: 9, to: { firstMessage: "New", alternateGreetings: [] }, expected: 9 },
            { stored: undefined, to: { firstMessage: "New", alternateGreetings: [] }, expected: undefined },
            { stored: 1, to: { firstMessage: "New", group_only_greetings: ["Repeated"] }, expected: 1 },
        ];
        for (const { stored, to, expected } of cases) {
            expect(transitionGreetingIndex(from, to, stored), JSON.stringify({ stored, to })).toBe(expected);
        }
    });
});
