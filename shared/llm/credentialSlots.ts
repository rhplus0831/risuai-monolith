import { CREDENTIAL_TYPES, type CredentialType } from "../database.ts";
import { LLMFormat, LLMProvider, type LLMModel } from "../llm.ts";

/**
 * Credential routing metadata consumed by `shared/llm/credentialBinding.ts` in both runtimes.
 * Model-id exceptions precede provider rules: custom endpoints and reverse proxies accept every non-Vertex key
 * type without a flat default, and `keyIdentifier` entries accept only custom keys. A null slot refuses any named
 * binding. Server adapters choose the default key when a model has no named binding.
 */

/** The credential-routing identities, distinct from model-preset slots in `shared/llm/modelSlots.ts`. */
export type CredentialSlotName =
    | "openai"
    | "anthropic"
    | "bedrock"
    | "google"
    | "vertex"
    | "mistral"
    | "cohere"
    | "novelai"
    | "openrouter"
    | "nanogpt"
    | "ollama"
    | "keyIdentifier"
    | "customModel"
    | "reverseProxy";

/** Credential-routing identity and its accepted named-key types. */
export type CredentialSlot = {
    slot: CredentialSlotName;
    accepts: readonly CredentialType[];
};

/** Named credential types accepted by character OpenAI-compatible speech. */
export const CHARACTER_TTS_CREDENTIAL_TYPES: readonly CredentialType[] = ["openai", "custom"];

const stringCredentialTypes = CREDENTIAL_TYPES.filter((type) => type !== "vertex");

/**
 * Returns the slot and named-key types a model accepts, or `null` when it accepts none.
 * The profile's `credentialId` supplies the binding (`shared/llm/credentialBinding.ts`).
 * All NanoGPT formats use the NanoGPT slot. A `keyIdentifier` model uses its own `OaiCompAPIKeys`
 * entry unless a `custom` credential is bound.
 *
 * Give a new provider a row here and prefer `arg.key` in its server adapter. For a new key type, add a
 * `CREDENTIAL_TYPES` entry in `shared/database.ts` and `language.sharedApiKeys.types` and `defaults` strings.
 */
export function credentialSlotOf(
    modelId: string,
    modelInfo: Pick<LLMModel, "provider" | "format" | "keyIdentifier">,
): CredentialSlot | null {
    // Custom definitions and reverse proxies have no flat default key.
    if (modelId.startsWith("xcustom:::")) {
        return { slot: "customModel", accepts: stringCredentialTypes };
    }
    if (modelId === "reverse_proxy") {
        return { slot: "reverseProxy", accepts: stringCredentialTypes };
    }
    // Chat and Responses override their Authorization header with this map entry.
    if (modelInfo.keyIdentifier) {
        return { slot: "keyIdentifier", accepts: ["custom"] };
    }
    // These virtual catalogue entries select their key by id, not provider.
    if (modelId === "openrouter") {
        return { slot: "openrouter", accepts: ["openrouter", "custom"] };
    }
    if (modelId === "nanogpt") {
        return { slot: "nanogpt", accepts: ["nanogpt", "custom"] };
    }
    if (modelId === "ollama-cloud") {
        return { slot: "ollama", accepts: ["ollama", "custom"] };
    }

    switch (modelInfo.provider) {
        case LLMProvider.OpenAI:
            return { slot: "openai", accepts: ["openai", "custom"] };
        case LLMProvider.Anthropic:
            return { slot: "anthropic", accepts: ["anthropic", "custom"] };
        case LLMProvider.AWS:
            return { slot: "bedrock", accepts: ["bedrock"] };
        case LLMProvider.GoogleCloud:
            return { slot: "google", accepts: ["google", "custom"] };
        case LLMProvider.VertexAI:
            return { slot: "vertex", accepts: ["vertex"] };
        case LLMProvider.Mistral:
            return { slot: "mistral", accepts: ["mistral", "custom"] };
        case LLMProvider.Cohere:
            return { slot: "cohere", accepts: ["cohere", "custom"] };
        case LLMProvider.NovelAI:
            return { slot: "novelai", accepts: ["novelai", "custom"] };
        case LLMProvider.AsIs:
        case LLMProvider.DeepSeek:
        case LLMProvider.DeepInfra:
            // Unknown/as-is OpenAI models, or descriptors without a keyIdentifier, read openAIKey.
            if (
                modelInfo.format === LLMFormat.OpenAICompatible ||
                modelInfo.format === LLMFormat.OpenAIResponseAPI ||
                modelInfo.format === LLMFormat.OpenAILegacyInstruct
            ) {
                return { slot: "openai", accepts: ["openai", "custom"] };
            }
            return null;
        default:
            // Mancer, NovelList, Horde, local servers, plugin, WebLLM, and Echo have no named-key slot.
            return null;
    }
}
