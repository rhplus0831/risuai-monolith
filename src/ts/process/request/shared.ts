import { settings, scopedPresetRoot, type PresetScope, type SettingsRootKey } from "../../storage/settingsViews.svelte";
import { parseAdditionalParamJsonValue } from "./additionalParams";

/**
 * Tab-side request parameter selection and mutation for Plugin/WebLLM preparation in
 * `src/ts/process/request/request.ts`; server adapters use `server/src/llm/shared.ts` instead.
 * Preset values come from the captured scope, and a deleted captured preset throws rather than reading another.
 * Additional parameters are trusted user configuration applied in order: dotted writes refuse `__proto__`,
 * `constructor`, or `prototype` segments with a warning before any mutation and traverse own properties only,
 * creating objects for missing, inherited, or falsy intermediates. Deletions target literal keys.
 */

/** The main, sub, and auxiliary model-slot modes accepted by tab requests. */
export type ModelModeExtended = "model" | "submodel" | "memory" | "emotion" | "otherAx" | "translate";

/**
 * Mutates and returns `obj` at a dot-separated path, traversing own properties only and replacing missing, inherited,
 * or falsy intermediates with objects. A `__proto__`, `constructor`, or `prototype` segment refuses the entire key
 * with a warning before any mutation. Traversal through a truthy primitive can throw.
 */
export function setObjectValue<T>(obj: T, key: string, value: any): T {
    const splitKey = key.split(".");
    if (splitKey.some((segment) => segment === "__proto__" || segment === "constructor" || segment === "prototype")) {
        console.warn(`Skipping parameter "${key}": forbidden path segment.`);
        return obj;
    }

    let target = obj as any;
    for (let i = 0; i < splitKey.length - 1; i++) {
        const segment = splitKey[i];
        if (!Object.hasOwn(target, segment)) {
            Object.defineProperty(target, segment, {
                value: {},
                writable: true,
                enumerable: true,
                configurable: true,
            });
        } else if (!target[segment]) {
            target[segment] = {};
        }
        target = target[segment];
    }

    target[splitKey[splitKey.length - 1]] = value;
    return obj;
}

/**
 * Returns provider-wide pairs for reverse_proxy or opted-in ordinary models, and a custom model's own newline
 * `key=value` pairs for xcustom ids. Missing ids or custom definitions return []; text is not trimmed and later
 * equals signs remain in the value. Returned arrays are new, while provider-wide pair entries are shared.
 */
export function getAdditionalParameters(aiModel?: string): [string, string][] {
    if (!aiModel) {
        return [];
    }

    if (aiModel === "reverse_proxy") {
        return [...(settings.providers.additionalParams ?? [])];
    }

    if (!aiModel.startsWith("xcustom:::")) {
        return settings.providers.applyAdditionalParamsToAll ? [...(settings.providers.additionalParams ?? [])] : [];
    }

    const found = settings.customModels.find((model) => model.id === aiModel);
    const params = found?.params;
    if (!params) {
        return [];
    }

    const additionalParams: [string, string][] = [];
    for (const line of params.split("\n")) {
        const split = line.split("=");
        if (split.length >= 2) {
            additionalParams.push([split[0], split.slice(1).join("=")]);
        }
    }

    return additionalParams;
}

/**
 * The additional parameters (`getAdditionalParameters`), applied to a built body so they can override or delete body
 * fields and headers; an adapter may still set fields after them (the OpenAI Chat and Responses adapters set
 * `stream`). A `header::` key targets a header and takes its value as a literal string; `{{none}}` deletes the field
 * or header. For body fields only, a `json::` value is parsed as JSON (an unparsable one is skipped), quotes are
 * removed, `true`/`false`/`null` and numbers are typed, and a dotted key sets a nested field (a delete takes the key
 * as written). These are trusted user configuration. The server's copy is `server/src/llm/shared.ts`.
 */
export function applyAdditionalParameters<T extends Record<string, any>>(
    body: T,
    headers: Record<string, string>,
    additionalParams: [string, string][],
): T {
    for (const [rawKey, rawValue] of additionalParams) {
        let key = rawKey;
        let value = rawValue;

        if (!key || !value) {
            continue;
        }

        if (value === "{{none}}") {
            if (key.startsWith("header::")) {
                delete headers[key.replace("header::", "")];
            } else {
                delete body[key];
            }
            continue;
        }

        if (key.startsWith("header::")) {
            headers[key.replace("header::", "")] = value;
            continue;
        }

        if (value.startsWith("json::")) {
            const parsedValue = parseAdditionalParamJsonValue(value.replace("json::", ""));
            if (parsedValue !== undefined) {
                body = setObjectValue(body, key, parsedValue);
            }
            continue;
        }

        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            body = setObjectValue(body, key, value.slice(1, -1));
            continue;
        }

        if (value === "true" || value === "false") {
            body = setObjectValue(body, key, value === "true");
            continue;
        }

        if (value === "null") {
            body = setObjectValue(body, key, null);
            continue;
        }

        const num = Number(value);
        body = setObjectValue(body, key, isNaN(num) ? value : num);
    }

    return body;
}

type SamplingParameter =
    "frequency_penalty" | "min_p" | "presence_penalty" | "repetition_penalty" | "top_k" | "top_p" | "temperature";

/** Plugin sampling fields and WebLLM temperature. The WebLLM override is already in provider units. */
export function applyParameters(
    data: Record<string, any>,
    parameters: readonly SamplingParameter[],
    arg: { scope?: PresetScope; temperature?: number } = {},
): Record<string, any> {
    const preset = (key: SettingsRootKey) => scopedPresetRoot(arg.scope, key) as number;
    const percentage = (key: SettingsRootKey) => {
        const value = preset(key);
        return value === -1000 ? value : value / 100;
    };
    for (const parameter of parameters) {
        let value: number;
        switch (parameter) {
            case "temperature":
                value = arg.temperature ?? percentage("temperature");
                break;
            case "frequency_penalty":
                value = percentage("frequencyPenalty");
                break;
            case "presence_penalty":
                value = percentage("PresensePenalty");
                break;
            default:
                value = preset(parameter);
        }
        if (value !== -1000) data[parameter] = value;
    }
    return data;
}
