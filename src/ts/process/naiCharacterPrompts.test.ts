import { describe, expect, it } from "vitest";
import { buildNAICharacterPrompts } from "./naiCharacterPrompts";

describe("NovelAI character prompts", () => {
    it("normalizes centers and applies emphasis only to positive captions", () => {
        const first = { x: 0, y: 0.9 };
        const second = { x: 0.4, y: 0 };
        const third = { x: 0, y: 0 };
        const normalized = buildNAICharacterPrompts({
            characters: [
                {
                    prompt: String.raw`(fox) \(literal\)`,
                    negative: String.raw`(blur) \(literal\)`,
                    position: { x: -1, y: 2 },
                },
                { prompt: "owl", position: { x: 0.4, y: Infinity } },
                { prompt: "cat", position: { x: NaN, y: -Infinity } },
            ],
        });

        expect(normalized).toEqual({
            useCoords: true,
            posCharCaptions: [
                { char_caption: "{fox} (literal)", centers: [first] },
                { char_caption: "owl", centers: [second] },
                { char_caption: "cat", centers: [third] },
            ],
            negCharCaptions: [
                { char_caption: String.raw`(blur) \(literal\)`, centers: [first] },
                { char_caption: "", centers: [second] },
                { char_caption: "", centers: [third] },
            ],
            characterPrompts: [
                { prompt: "{fox} (literal)", uc: String.raw`(blur) \(literal\)`, center: first, enabled: true },
                { prompt: "owl", uc: "", center: second, enabled: true },
                { prompt: "cat", uc: "", center: third, enabled: true },
            ],
        });
    });

    it.each([
        [undefined, -1, false],
        [undefined, 0.5, true],
        [false, 0.5, false],
        [true, 0, true],
    ] as const)("uses coordinates %s with x=%s as %s", (use_coords, x, useCoords) => {
        expect(
            buildNAICharacterPrompts({ use_coords, characters: [{ prompt: "fox", position: { x, y: 0 } }] }).useCoords,
        ).toBe(useCoords);
    });

    it("builds empty captions and no characterPrompts value when there are no characters", () => {
        const empty = { useCoords: false, posCharCaptions: [], negCharCaptions: [], characterPrompts: undefined };
        expect(buildNAICharacterPrompts()).toStrictEqual(empty);
        expect(buildNAICharacterPrompts({ characters: [] })).toStrictEqual(empty);
    });
});
