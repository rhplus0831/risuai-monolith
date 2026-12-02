import { settings } from "./settingsViews.svelte";

export type AuxSecretPath =
    | "NAIApiKey"
    | "elevenLabKey"
    | "voyageApiKey"
    | "huggingfaceKey"
    | "fishSpeechKey"
    | "stabilityKey"
    | "falToken"
    | "deeplOptions.key"
    | "deeplXOptions.token"
    | "hypaCustomSettings.key"
    | "openaiCompatImage.key"
    | "wavespeedImage.key"
    | "googleSearchCredentials.apiKey";

/**
 * Whether the stored auxiliary credential is a nonblank string. This reads settings today;
 * a later change will answer from the masked credential status instead.
 */
export function auxSecretSet(path: AuxSecretPath): boolean {
    let value: unknown = settings.secrets;
    for (const part of path.split(".")) {
        if (!value || typeof value !== "object") return false;
        value = (value as Record<string, unknown>)[part];
    }
    return typeof value === "string" && value.trim().length > 0;
}
