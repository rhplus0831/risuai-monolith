import { describe, expect, it, vi } from "vitest";
import * as fflate from "fflate";
import { decode as decodeMsgpack, encode as encodeMsgpack } from "msgpackr/index-no-eval";

vi.mock("src/ts/util", () => ({
    encryptBuffer: async (data: Uint8Array) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    decryptBuffer: async (data: Uint8Array) => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    fileNamePart: (value: string, fallback: string) => `<${value}|${fallback}>`,
}));

// Identity RPack lets these assertions inspect and construct the unencoded msgpack containers.
vi.mock("src/ts/rpack/rpack_js.js", () => ({
    encodeRPack: async (data: Uint8Array) => data,
    decodeRPack: async (data: Uint8Array) => data,
}));

import {
    createTranslatorPreset,
    decodeTranslatorPresetFile,
    encodeTranslatorPresetFile,
    getCurrentTranslatorPresetFromState,
    getTranslatorPresetDownloadName,
    translatorPresetImportExtensions,
    type TranslatorPresetStateLike,
} from "./presets";
import { withoutIds } from "./tests/presetFields";

// The list's defaults and the id's validity are the server `translatorPresets` normalizer's job
// (`server/src/tests/normalizeCollections.test.ts`); the client only selects.
describe("getCurrentTranslatorPresetFromState", () => {
    it("selects the preset by id, falls back to the first one, and never writes the state", () => {
        const presets = [
            createTranslatorPreset("Default", {
                prompt: "Default prompt",
                maxResponse: 128,
            }),
            createTranslatorPreset("Detailed", {
                prompt: "Detailed prompt",
                maxResponse: 256,
            }),
        ];
        const state: TranslatorPresetStateLike = {
            translatorPresets: presets,
            translatorPresetId: presets[1].id,
        };

        const preset = getCurrentTranslatorPresetFromState(state);

        expect(preset).toBe(presets[1]);
        expect(state.translatorPresets).toBe(presets);
        expect(state).toEqual({ translatorPresets: presets, translatorPresetId: presets[1].id });

        // An id no preset has (another client deleted it) or no id at all: the first preset.
        const stale: TranslatorPresetStateLike = { translatorPresets: presets, translatorPresetId: "gone" };
        expect(getCurrentTranslatorPresetFromState(stale)).toBe(presets[0]);
        expect(stale).toEqual({ translatorPresets: presets, translatorPresetId: "gone" });
        expect(getCurrentTranslatorPresetFromState({ translatorPresets: presets })).toBe(presets[0]);
    });
});

describe("translator preset file codec", () => {
    it("limits the picker to .risutl files and names a download after the preset", () => {
        expect(translatorPresetImportExtensions).toEqual(["risutl"]);
        expect(getTranslatorPresetDownloadName("My/Preset")).toBe("translator_preset_<My/Preset|preset>.risutl");
    });

    // Identity codecs allow hand-built input and direct inspection of version and shape.
    // presetsCodec.test.ts checks the full encrypted round trips.
    const fileOf = (encoded: Uint8Array) => {
        const container = decodeMsgpack(fflate.decompressSync(encoded)) as {
            translatorPresetVersion: number;
            type: string;
            preset: Uint8Array;
        };
        return {
            version: container.translatorPresetVersion,
            type: container.type,
            payload: decodeMsgpack(new Uint8Array(container.preset)) as Record<string, unknown>,
        };
    };
    const fileWith = (version: number, payload: unknown) =>
        fflate.compressSync(
            encodeMsgpack({
                translatorPresetVersion: version,
                type: "translator-preset",
                preset: encodeMsgpack(payload),
            }),
        );
    const INVALID = "Invalid translator preset file.";
    const stepPayload = (overrides: Record<string, unknown> = {}) => ({
        name: "Step",
        enabled: true,
        prompt: "p {{slot::content}}",
        maxResponse: 100,
        model: { mode: "inherit" },
        ...overrides,
    });

    it("writes version 1 only for one enabled default step without a profile or output key", async () => {
        const v1 = createTranslatorPreset("One", { prompt: "a", maxResponse: 7 });
        const bytes = await encodeTranslatorPresetFile(v1);
        expect(() => JSON.parse(new TextDecoder().decode(bytes))).toThrow();
        expect(fileOf(bytes)).toStrictEqual({
            version: 1,
            type: "translator-preset",
            payload: { name: "One", prompt: "a", maxResponse: 7 },
        });
        // Each of these would lose something in version 1.
        const lossy: Record<string, Parameters<typeof createTranslatorPreset>[1]> = {
            "two steps": { steps: [{ prompt: "a" }, { prompt: "b" }] },
            "a disabled second step": { steps: [{ prompt: "a" }, { prompt: "b", enabled: false }] },
            "a profile step": { steps: [{ prompt: "a", model: { mode: "profile", profileId: "pr" } }] },
            "a named step": { steps: [{ name: "Named", prompt: "a" }] },
            "a disabled step": { steps: [{ enabled: false, prompt: "a" }] },
            "an output key": { steps: [{ prompt: "a", outputKey: "k" }] },
        };
        for (const [label, input] of Object.entries(lossy)) {
            const preset = createTranslatorPreset("P", input);
            const encoded = await encodeTranslatorPresetFile(preset);
            expect(fileOf(encoded).version, label).toBe(2);
            expect(withoutIds(await decodeTranslatorPresetFile(encoded)), label).toStrictEqual(withoutIds(preset));
        }
    });

    it("reads a version 2 payload only in its exact shape at every level, and names a blank import", async () => {
        const valid = { name: "V2", steps: [stepPayload(), stepPayload({ outputKey: "k_1", enabled: false })] };
        const decoded = await decodeTranslatorPresetFile(fileWith(2, valid));
        expect(withoutIds(decoded)).toStrictEqual(withoutIds(createTranslatorPreset("V2", { steps: valid.steps })));
        expect(decoded.steps[1].outputKey).toBe("k_1");
        expect(await decodeTranslatorPresetFile(fileWith(2, { ...valid, name: "  " }))).toMatchObject({
            name: "Imported Preset",
        });

        const refused: Record<string, unknown> = {
            // The Fastify fork's file carries the preset's own fields beside the steps.
            "a Fastify-shaped payload": { ...valid, prompt: "p", maxResponse: 1 },
            "a preset id": { ...valid, id: "keep-me" },
            "a missing name": { steps: valid.steps },
            "a non-string name": { ...valid, name: 3 },
            "no steps": { name: "V2", steps: [] },
            "six steps": { name: "V2", steps: Array.from({ length: 6 }, () => stepPayload()) },
            "steps not a list": { name: "V2", steps: stepPayload() },
            "a step id": { name: "V2", steps: [stepPayload({ id: "s-1" })] },
            "a step without a model": { name: "V2", steps: [{ ...stepPayload(), model: undefined }] },
            "a step missing enabled": { name: "V2", steps: [{ ...stepPayload(), enabled: undefined }] },
            "a non-boolean enabled": { name: "V2", steps: [stepPayload({ enabled: 1 })] },
            "a non-string prompt": { name: "V2", steps: [stepPayload({ prompt: null })] },
            "a non-finite size": { name: "V2", steps: [stepPayload({ maxResponse: Infinity })] },
            "a string size": { name: "V2", steps: [stepPayload({ maxResponse: "100" })] },
            "an unknown step field": { name: "V2", steps: [stepPayload({ extra: true })] },
            "an unknown model mode": { name: "V2", steps: [stepPayload({ model: { mode: "slot" } })] },
            "a profile model without an id": { name: "V2", steps: [stepPayload({ model: { mode: "profile" } })] },
            "a profile model with an empty id": {
                name: "V2",
                steps: [stepPayload({ model: { mode: "profile", profileId: "" } })],
            },
            "an inherit model with extra fields": {
                name: "V2",
                steps: [stepPayload({ model: { mode: "inherit", profileId: "x" } })],
            },
            "an invalid output key": { name: "V2", steps: [stepPayload({ outputKey: "1bad" })] },
            "a non-string output key": { name: "V2", steps: [stepPayload({ outputKey: 5 })] },
            "a repeated output key": {
                name: "V2",
                steps: [stepPayload({ outputKey: "k" }), stepPayload({ outputKey: "k" })],
            },
            "a version 1 payload": { name: "V1", prompt: "p", maxResponse: 1 },
        };
        for (const [label, payload] of Object.entries(refused)) {
            await expect(decodeTranslatorPresetFile(fileWith(2, payload)), label).rejects.toThrow(INVALID);
        }
        // The version is the container's: a version 1 container holds no steps, and no other version exists.
        await expect(decodeTranslatorPresetFile(fileWith(1, valid))).rejects.toThrow(INVALID);
        await expect(decodeTranslatorPresetFile(fileWith(3, valid))).rejects.toThrow(INVALID);
        await expect(decodeTranslatorPresetFile(fileWith(2, "not a record"))).rejects.toThrow(INVALID);
    });

    const flags = ["sendTextAsIs", "excludeThoughts"] as const;

    it.each(flags)("omits %s from files when it is false or absent", async (flag) => {
        const one = createTranslatorPreset("Off", { prompt: "a", maxResponse: 7 });
        const off = fileOf(await encodeTranslatorPresetFile({ ...one, [flag]: false }));
        expect(off.version).toBe(1);
        expect(off.payload).toStrictEqual({ name: "Off", prompt: "a", maxResponse: 7 });

        const two = createTranslatorPreset("Two", { steps: [{ prompt: "a" }, { prompt: "b" }] });
        const absent = fileOf(await encodeTranslatorPresetFile(two));
        expect(absent.version).toBe(2);
        expect(absent.payload).not.toHaveProperty(flag);
    });

    it("tolerates unrelated legacy fields in version 1 and assigns a fresh id", async () => {
        const v1 = { name: "V1", prompt: "p", maxResponse: 1 };
        const decoded = await decodeTranslatorPresetFile(fileWith(1, { ...v1, id: "old", extra: 1 }));
        expect(withoutIds(decoded)).toStrictEqual(withoutIds(createTranslatorPreset("V1", v1)));
        expect(decoded.id).not.toBe("old");
    });

    it.each(flags)("accepts only boolean %s in version 2 and rejects the field in version 1", async (flag) => {
        const valid = { name: "V2", steps: [stepPayload()] };
        expect((await decodeTranslatorPresetFile(fileWith(2, { ...valid, [flag]: true })))[flag]).toBe(true);
        const off = await decodeTranslatorPresetFile(fileWith(2, { ...valid, [flag]: false }));
        expect(Object.hasOwn(off, flag)).toBe(false);
        expect(withoutIds(off)).toStrictEqual(withoutIds(createTranslatorPreset("V2", { steps: valid.steps })));
        // Msgpack preserves an own key with value undefined, so it must pass the same type check.
        expect(Object.hasOwn(decodeMsgpack(encodeMsgpack({ ...valid, [flag]: undefined })), flag)).toBe(true);
        const invalid: Record<string, unknown> = {
            undefined: undefined,
            null: null,
            number: 1,
            string: "true",
            object: {},
        };
        for (const [label, value] of Object.entries(invalid)) {
            await expect(decodeTranslatorPresetFile(fileWith(2, { ...valid, [flag]: value })), label).rejects.toThrow(
                INVALID,
            );
        }
        const v1 = { name: "V1", prompt: "p", maxResponse: 1 };
        for (const value of [true, false, undefined, null]) {
            await expect(
                decodeTranslatorPresetFile(fileWith(1, { ...v1, [flag]: value })),
                String(value),
            ).rejects.toThrow(INVALID);
        }
    });

    it("rejects plain JSON translator preset payloads", async () => {
        const plainJsonPayload = new TextEncoder().encode(
            JSON.stringify({
                type: "risu",
                ver: 1,
                data: {
                    name: "Plain JSON Preset",
                    prompt: "Plain JSON prompt",
                    maxResponse: 111,
                },
            }),
        );

        await expect(decodeTranslatorPresetFile(plainJsonPayload)).rejects.toThrow("Invalid translator preset file.");
    });

    it("rejects non-translator preset payloads", async () => {
        const hypaLikePayload = new TextEncoder().encode(
            JSON.stringify({
                type: "risu",
                ver: 1,
                data: {
                    name: "HypaV3",
                    settings: {
                        summarizationPrompt: "not a translator preset",
                    },
                },
            }),
        );

        await expect(decodeTranslatorPresetFile(hypaLikePayload)).rejects.toThrow("Invalid translator preset file.");
    });
});
