import { describe, expect, it } from "vitest";
import { chatHypaV3Preset, chatMemoryAlgorithm, chatMemoryEnabled, chatMemoryMode } from "../chatMemory.ts";
import { createHypaV3Preset } from "../hypaV3Presets.ts";

const presets = [
    createHypaV3Preset("Manual", { alwaysToggleOn: false }, "manual"),
    createHypaV3Preset("Automatic", { alwaysToggleOn: true }, "automatic"),
];
const automatic = { hypaV3Presets: presets, hypaV3PresetId: "automatic" };
const manual = { hypaV3Presets: presets, hypaV3PresetId: "manual" };

describe("chat memory resolution", () => {
    it("resolves only explicit HypaV3 and Structured Memory modes without a global fallback", () => {
        expect(chatMemoryMode({ memoryMode: "hypaV3" })).toBe("hypaV3");
        expect(chatMemoryMode({ memoryMode: "structuredMemory" })).toBe("structuredMemory");
        expect(chatMemoryAlgorithm({ memoryMode: "hypaV3" })).toBe("hypaMemoryV3");
        expect(chatMemoryAlgorithm({ memoryMode: "structuredMemory" })).toBe("structuredMemory");

        for (const bad of [
            undefined,
            null,
            "",
            "legacy",
            "supaMemory",
            "hypaMemoryV2",
            "hanuraiMemory",
            ["structuredMemory"],
        ]) {
            expect(chatMemoryMode({ memoryMode: bad })).toBeUndefined();
            expect(chatMemoryAlgorithm({ memoryMode: bad })).toBe("none");
        }
        expect(chatMemoryAlgorithm(undefined)).toBe("none");
        expect(chatMemoryAlgorithm(null)).toBe("none");
    });

    it("defaults to the selected preset's alwaysToggleOn even when memoryMode is unset, then falls back to the owner", () => {
        expect(chatMemoryEnabled({}, { supaMemory: false }, automatic)).toBe(true);
        expect(chatMemoryEnabled({}, { supaMemory: false }, manual)).toBe(false);
        expect(chatMemoryEnabled(undefined, { supaMemory: true }, manual)).toBe(true);
        expect(chatMemoryEnabled(null, undefined, manual)).toBe(false);
        expect(chatMemoryEnabled({}, { supaMemory: "true" }, manual)).toBe(false);
    });

    it("lets an explicit switch win over the owner and alwaysToggleOn", () => {
        expect(chatMemoryEnabled({ memoryEnabled: false }, { supaMemory: true }, automatic)).toBe(false);
        expect(chatMemoryEnabled({ memoryEnabled: false, memoryMode: "hypaV3" }, { supaMemory: true }, automatic)).toBe(
            false,
        );
        expect(
            chatMemoryEnabled(
                { memoryEnabled: false, memoryMode: "structuredMemory" },
                { supaMemory: true },
                automatic,
            ),
        ).toBe(false);
        expect(chatMemoryEnabled({ memoryEnabled: true }, { supaMemory: false }, manual)).toBe(true);
        expect(chatMemoryEnabled({ memoryEnabled: true }, { supaMemory: false }, {})).toBe(true);
    });

    it("reads a malformed switch as absent, so the preset and owner decide the default", () => {
        for (const memoryEnabled of ["false", 0, null, {}]) {
            const chat = {
                memoryEnabled,
                memoryMode: "structuredMemory",
                memoryPresetId: "automatic",
                memoryProfileId: "connection",
            };
            expect(chatMemoryEnabled(chat, { supaMemory: true }, {})).toBe(true);
            expect(chatMemoryEnabled(chat, { supaMemory: false }, manual)).toBe(true);
            expect(chatMemoryEnabled({ ...chat, memoryPresetId: "manual" }, { supaMemory: false }, automatic)).toBe(
                false,
            );
            expect(chatMemoryEnabled(chat, { supaMemory: false }, automatic)).toBe(true);
        }
    });
});

it("resolves an existing chat preset and falls back for absent, malformed and deleted ids without rewriting them", () => {
    for (const [memoryPresetId, expectedId] of [
        ["manual", "manual"],
        [undefined, "automatic"],
        [7, "automatic"],
        ["deleted", "automatic"],
    ] as const) {
        const chat = memoryPresetId === undefined ? {} : { memoryPresetId };
        const before = structuredClone(chat);
        expect(chatHypaV3Preset(presets, "automatic", chat)?.id).toBe(expectedId);
        expect(chat).toEqual(before);
    }
});

it("uses the chat preset's alwaysToggleOn for both memory algorithms", () => {
    for (const memoryMode of ["hypaV3", "structuredMemory"]) {
        expect(chatMemoryEnabled({ memoryMode, memoryPresetId: "manual" }, { supaMemory: false }, automatic)).toBe(
            false,
        );
        expect(
            chatMemoryEnabled(
                { memoryMode, memoryPresetId: "automatic" },
                { supaMemory: false },
                { ...automatic, hypaV3PresetId: "manual" },
            ),
        ).toBe(true);
    }
});
