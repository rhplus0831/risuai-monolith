// The client's `language` strings the request layer shows (`src/lang/en.ts`). Server messages are
// English whatever the tab's language.
/**
 * English request-layer messages independent of the tab's locale. `server/src/llm/request.ts` uses the model/profile
 * refusals and HTTP prefix, `server/src/llm/credentials.ts` builds named-credential refusals,
 * `server/src/llm/requests.ts` uses the missing-plugin text, `server/src/llm/jsonSchema.ts` the schema refusals,
 * `server/src/llm/google.ts` the unreadable-body failures, and `server/src/lua/bindings.ts` the withheld-plugin refusal
 * of a job's model request. Provider adapters may return their own error bodies and literals; this object does not
 * translate or normalize those errors. The consent prompt retains its tool/action placeholders for the caller to
 * substitute.
 */

/** Shared refusal strings, parameterized credential/profile messages, and the MCP consent template. */
export const messages = {
    errors: {
        unsupportedMediaOnly:
            "This connection cannot send audio or video. Add text or switch to a model that accepts the attachment.",
        unknownModel: "Error: Unknown model selected",
        customModelUrlMissing: "Custom model has no URL configured.",
        customModelUrlInvalid: (url: string) => `Custom model URL is invalid: ${url}`,
        httpError: "Error: error in request:",
        openrouterFreeModelUnavailable: "OpenRouter free model: no free model is available.",
        openrouterFreeModelDiscoveryFailed: (reason: string) => `OpenRouter free model discovery failed: ${reason}`,
        modelProfileMissing: (mode: string) =>
            `Cannot request mode "${mode}": the selected connection no longer exists.`,
        modelProfileNamedMissing: "Cannot send the request: the connection it names no longer exists.",
        modelProfileRequired: (model: string) =>
            `Cannot request model "${model}" without a connection: this definition requires connection options or a named-key choice.`,
        credentialRefused: (model: string, name: string | undefined, reason: string) =>
            `Cannot request model "${model}"${name === undefined ? "" : ` with credential "${name}"`}: ${reason}`,
        credentialMissing: "The bound credential no longer exists.",
        credentialEmpty: "The bound credential has no key.",
        credentialTypeMismatch: "The bound credential's type is not accepted by this model.",
        credentialVertexEmailMissing: "The bound Vertex credential has no client email.",
        credentialUnsupportedModel: "This model does not accept a credential binding.",
        // `enableJsonSchema` in `src/lang/en.ts` names the option.
        jsonSchemaEmpty:
            'The JSON schema is empty. Enter a schema in the prompt settings, or turn off "Enable Schema".',
        jsonSchemaInvalid: (reason: string) => `The JSON schema is neither an interface nor valid JSON: ${reason}`,
        jsonSchemaOptionalProperty:
            "The JSON schema interface requires every property. Use JSON Schema directly for optional properties.",
        emptyResponseBody: (status: number) => `The provider returned an empty response body (status: ${status})`,
        responseNotJson: (status: number, body: string) =>
            `The provider's response is not JSON (status: ${status}): ${body}`,
        pluginsWithheld:
            "This model request was not made because a plugin is turned off on the device that started it. Load the plugin there for now, then try again.",
    },
    /**
     * A text the app asked for that a token limit cut off. `maxResponseSize` and `translationResponseSize` in
     * `src/lang/en.ts` name the settings.
     */
    cutOff: {
        summary:
            'The summary was cut off at the output limit, so it was not saved. Raise "Max Response Size" in the prompt preset.',
        translation: (step: string) =>
            `The translation was cut off at the output limit, so it was not saved. Raise "Translation Response Size" of the step "${step}" in the translator preset.`,
        structuredMemory:
            'The model\'s answer was cut off at the output limit, so it was not used. Raise "Max Response Size" in the prompt preset.',
        igp: 'The answer to the IGP Prompt was cut off at the output limit, so it was not added to the reply. Raise "Max Response Size" in the prompt preset.',
    },
    /** The RisuAccess consent prompt (`language.mcpAccessPrompt`). */
    mcpAccessPrompt: '{{tool}} is trying to "{{action}}". Do you want to allow this?',
    pluginProviderNotFound: "Unknown Plugin detected. Please change the model or enable the corresponding plugin.",
};
