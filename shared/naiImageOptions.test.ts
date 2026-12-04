import { describe, expect, it } from "vitest";
import {
    MAX_IMAGE_OPTIONS_JSON_BYTES,
    MAX_NAI_CHARACTERS,
    MAX_NAI_CHARACTER_PROMPT_LENGTH,
    parseLuaImageOptions,
    validateLuaImageOptions,
} from "./naiImageOptions.ts";

describe("Lua image options", () => {
    it("accepts absent options and empty Lua tables", () => {
        expect(parseLuaImageOptions(undefined)).toEqual({ ok: true, options: {} });
        expect(parseLuaImageOptions("{}")).toEqual({ ok: true, options: {} });
        expect(parseLuaImageOptions('{"characters":{}}')).toEqual({ ok: true, options: { characters: [] } });
    });

    it("accepts six characters with 4,096 UTF-16 code units and rejects a seventh", () => {
        expect(MAX_NAI_CHARACTERS).toBe(6);
        expect(MAX_NAI_CHARACTER_PROMPT_LENGTH).toBe(4096);
        const prompt = "🌳".repeat(2048);
        const characters = Array.from({ length: 6 }, () => ({ prompt, negative: prompt }));
        expect(validateLuaImageOptions({ characters })).toEqual({ ok: true, options: { characters } });
        expect(validateLuaImageOptions({ characters: [...characters, { prompt: "extra" }] })).toEqual({
            ok: false,
            error: "Error: Image characters must contain at most 6 entries",
        });
    });

    it.each(["prompt", "negative"])("rejects a character %s over 4,096 code units", (field) => {
        expect(validateLuaImageOptions({ characters: [{ prompt: "tree", [field]: "🌳".repeat(2048) + "x" }] })).toEqual(
            {
                ok: false,
                error: `Error: Image character 1 ${field} must be at most 4096 characters`,
            },
        );
    });

    it("rejects non-string negative captions and non-boolean use_coords", () => {
        expect(validateLuaImageOptions({ characters: [{ prompt: "tree", negative: 7 }] })).toEqual({
            ok: false,
            error: "Error: Image character 1 negative must be a string",
        });
        expect(validateLuaImageOptions({ use_coords: 0 })).toEqual({
            ok: false,
            error: "Error: Image use_coords must be a boolean",
        });
    });

    it("limits the JSON bridge to 65,536 UTF-8 bytes", () => {
        expect(MAX_IMAGE_OPTIONS_JSON_BYTES).toBe(65536);
        // {"extra":""} contributes 12 bytes and each tree contributes four.
        const extra = "🌳".repeat((65536 - 12) / 4);
        expect(parseLuaImageOptions(JSON.stringify({ extra }))).toEqual({ ok: true, options: {} });
        expect(parseLuaImageOptions(JSON.stringify({ extra: extra + "x" }))).toEqual({
            ok: false,
            error: "Error: Image options must be at most 65536 JSON bytes",
        });
    });

    it("defaults non-finite and non-numeric axes to automatic placement", () => {
        expect(
            validateLuaImageOptions({
                characters: [
                    { prompt: "one", position: { x: NaN, y: Infinity } },
                    { prompt: "two", position: { x: "0.5", y: 0.25 } },
                ],
            }),
        ).toEqual({
            ok: true,
            options: {
                characters: [
                    { prompt: "one", negative: "", position: { x: 0, y: 0 } },
                    { prompt: "two", negative: "", position: { x: 0, y: 0.25 } },
                ],
            },
        });
    });
});
