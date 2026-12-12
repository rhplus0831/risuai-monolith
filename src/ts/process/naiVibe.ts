/** Vibe files can store numeric strings. Keep the imported data intact and compare the picker's numeric values. */
export function vibeInformation(value: unknown): number | undefined {
    if (typeof value === "string" && value.trim() !== "") value = Number(value);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function defaultVibeModel(imageModel: string): string | undefined {
    if (imageModel.includes("nai-diffusion-4-full")) return "v4full";
    if (imageModel.includes("nai-diffusion-4-curated")) return "v4curated";
    if (imageModel.includes("nai-diffusion-4-5-full")) return "v4-5full";
    if (imageModel.includes("nai-diffusion-4-5-curated")) return "v4-5curated";
    return undefined;
}
