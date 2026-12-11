export type SupaModel = "distilbart" | "subModel" | "gpt-3.5-turbo-instruct";

export const UNSUPPORTED_SUPA_MODEL =
    "The saved SupaMemory model is unsupported. Choose a different model in Settings > Memory.";

/** Keep imported model names intact and check them only when a new summary is needed. */
export function resolveSupaModel(type: string): SupaModel | undefined {
    if (type === "distilbart" || type === "subModel") return type;
    if (type === "instruct35") return "gpt-3.5-turbo-instruct";
    return undefined;
}
