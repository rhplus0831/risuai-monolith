import type { NAIImageGenOptions } from "../../../shared/naiImageOptions.ts";

function normalizePosition(value: number | undefined): number {
    return typeof value === "number" && Number.isFinite(value) ? Math.min(0.9, Math.max(0, value)) : 0;
}

/** Converts SD-style parentheses to NovelAI emphasis and preserves escaped parentheses as literals. */
export function naiEmphasis(prompt: string): string {
    return prompt
        .replaceAll("\\(", "♧")
        .replaceAll("\\)", "♤")
        .replaceAll("(", "{")
        .replaceAll(")", "}")
        .replaceAll("♧", "(")
        .replaceAll("♤", ")");
}

/** Builds the per-character fields shared by NovelAI v4 and v4.5 generation requests. */
export function buildNAICharacterPrompts(options?: NAIImageGenOptions) {
    const characters = Array.isArray(options?.characters) ? options.characters : [];
    const characterPrompts = characters.map((character) => ({
        prompt: naiEmphasis(character?.prompt ?? ""),
        uc: character?.negative ?? "",
        center: {
            x: normalizePosition(character?.position?.x),
            y: normalizePosition(character?.position?.y),
        },
        enabled: true,
    }));
    // NovelAI treats (0, 0) as automatic placement.
    const useCoords =
        typeof options?.use_coords === "boolean"
            ? options.use_coords
            : characterPrompts.some(({ center }) => center.x !== 0 || center.y !== 0);

    return {
        useCoords,
        posCharCaptions: characterPrompts.map(({ prompt, center }) => ({ char_caption: prompt, centers: [center] })),
        negCharCaptions: characterPrompts.map(({ uc, center }) => ({ char_caption: uc, centers: [center] })),
        characterPrompts: characterPrompts.length ? characterPrompts : undefined,
    };
}
