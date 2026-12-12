import type { ModelProfile } from "../../../shared/database.ts";
import { auxFetch } from "../network/auxFetch";
import type { ModelGridItem } from "./modelGrid";

/**
 * Ollama model discovery for the model picker. The cloud tag list goes through `auxFetch`
 * (`src/ts/network/auxFetch.ts`) with the edited profile, so the server sends that profile's bound Ollama key, or the
 * flat default key when it binds none. A refused binding fails on the server (`server/src/llm/auxOps.ts`
 * `planAuxOp`) and reads as an empty list. The profile editor takes local model names as free text.
 */

type OllamaTagModel = {
    name?: string;
    model?: string;
    remote_model?: string;
    remote_host?: string;
    modified_at?: string | Date;
    size?: number;
    digest?: string;
    details?: {
        format?: string;
        family?: string;
        families?: string[] | null;
        parameter_size?: string;
        quantization_level?: string;
    };
};

/** Cloud model tags for the edited profile. Failed requests and invalid responses return an empty list. */
export async function getOllamaModels(profile?: ModelProfile): Promise<ModelGridItem[]> {
    try {
        const response = await auxFetch("ollama-cloud-tags", "https://ollama.com/api/tags", {
            method: "GET",
            profileId: profile?.id,
            interceptor: "ollama_models",
        });
        if (!response.ok) return [];
        const models = ((await response.json()) as { models?: OllamaTagModel[] })?.models ?? [];
        return models.map(toModelGridItem);
    } catch {
        return [];
    }
}

/** Maps cloud tag metadata to a grid row with no prices or known context length. */
function toModelGridItem(model: OllamaTagModel): ModelGridItem {
    const id = model.model || model.name || "";
    const details = model.details;
    const descriptionParts = [
        model.remote_model ? `Remote: ${model.remote_model}` : null,
        model.remote_host ? `Host: ${model.remote_host}` : null,
        details?.parameter_size,
        details?.quantization_level,
        details?.format,
        details?.family,
    ].filter(Boolean);

    return {
        id,
        displayName: model.name || id,
        providerName: "Cloud",
        description: descriptionParts.join(" / "),
        context_length: 0,
        sortPrice: 1,
        prices: [],
    };
}
