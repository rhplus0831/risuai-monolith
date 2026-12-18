import { debugLog } from "../diagnostics/debugLog";
import {
    activeMainProfile,
    resolveModelFallback,
    resolveModelSlot,
    settings,
    activePreset,
    scopedPresetRoot,
    type PresetScope,
} from "../storage/settingsViews.svelte";
import {
    LLMFlags,
    LLMProvider,
    LLMFormat,
    LLMTokenizer,
    ProviderNames,
    OpenAIParameters,
    ClaudeParameters,
    type LLMModel,
} from "./types";
import { BASE_LLM_MODELS, dynamicModelOf, resolveModelInfo } from "../../../shared/llm/models.ts";
import { isBrowserOnlyFallbackModel, type FallbackProfileResolution } from "../../../shared/llm/modelSlots.ts";
import { applyReverseProxyOverride } from "../../../shared/llm/reverseProxy.ts";
import { credentialSlotOf } from "../../../shared/llm/credentialSlots.ts";
import type { ModelProfile } from "../../../shared/database.ts";
import type { ModelModeExtended } from "../../../shared/llm/request.ts";
import { presetFieldValue } from "../../../shared/presets.ts";
import { auxFetch } from "../network/auxFetch";
import { secretStatus, secretVersion } from "../storage/llmSecrets.svelte";
import { customV3ProviderMetaStore } from "../plugins/apiV3/providerMeta";

/**
 * The tab's model catalogue, discovery registry, and picker grouping over `shared/llm/models.ts`.
 * Discovery appends to a detached base catalogue. Plugin descriptors are added only when listing or resolving.
 * Profile capability overrides follow an explicit profile or captured preset scope, with null selecting schema
 * defaults. Provider discovery uses server-held default or profile credentials through `src/ts/network/auxFetch.ts`.
 * Dynamic ids resolve even before discovery runs.
 */

// Re-export types for backwards compatibility
export { LLMFlags, LLMProvider, LLMFormat, LLMTokenizer, ProviderNames, OpenAIParameters, ClaudeParameters };
export type { LLMModel };

/**
 * This tab's catalogue: the static list (`shared/llm/models.ts`) plus what `registerModelDynamic`
 * appends. Dynamic ids resolve through the shared builder on both runtimes; this tab keeps
 * the provider display names.
 */
export const LLMModels: LLMModel[] = structuredClone(BASE_LLM_MODELS) as LLMModel[];

const discoveryDefaults = {
    google: { kind: "nested", field: "google" },
    anthropic: { kind: "flat", field: "claudeAPIKey" },
    openai: { kind: "flat", field: "openAIKey" },
} as const;
type DiscoverySlot = keyof typeof discoveryDefaults;
const discoveries = new Map<DiscoverySlot, { binding: string; expires: number; task: Promise<boolean> }>();

/**
 * When `dynamicModelRegistry` is on, fetches the Google (models with `generateContent` only), Anthropic, and OpenAI
 * (`gpt-` ids only) model lists. With `profileId`, only that stored profile's credential slot is discovered, using
 * its binding (including the server's default/refusal rules); otherwise each provider needs its default key set.
 * Keeps one pending or successful nonempty discovery per provider for a minute, keyed by binding and key version.
 * Appends to `LLMModels` every model whose id or `internalID` is not already listed. Every descriptor field comes from
 * `shared/llm/models.ts` `dynamicModelOf` except the display names and recommendations; an OpenAI model also gets its
 * `-response-api` twin. A failed list is logged (OpenAI's silently dropped) and the others still register.
 */
export async function registerModelDynamic(profileId?: string) {
    if (!settings.providers.dynamicModelRegistry) {
        return;
    }
    const profile = profileId === undefined ? undefined : settings.modelProfiles.find((p) => p.id === profileId);
    if (profileId !== undefined && !profile) return;
    const profileSlot = profile
        ? credentialSlotOf(profile.modelId, getModelInfo(profile.modelId, undefined, profile))?.slot
        : undefined;
    for (const slot of Object.keys(discoveryDefaults) as DiscoverySlot[]) {
        if (profile && profileSlot !== slot) continue;
        const id = profile && Object.hasOwn(profile, "credentialId") ? profile.credentialId : undefined;
        const path =
            typeof id === "string" ? ({ kind: "entry", field: "credentials", id } as const) : discoveryDefaults[slot];
        const status = secretStatus(path);
        if (!profile && !status.set) continue;

        // An unbound profile can reuse discovery from boot. A pending key write bypasses reuse until saved.
        const binding = JSON.stringify([
            id === undefined ? null : profileId,
            id,
            id === undefined ? null : settings.credentials?.find((entry) => entry.id === id)?.type,
            status.set,
            secretVersion(path),
        ]);
        const recent = discoveries.get(slot);
        if (!status.pending && recent?.binding === binding && recent.expires > Date.now()) {
            await recent.task;
            continue;
        }

        const task = loadModels(slot, profileId);
        if (status.pending) discoveries.delete(slot);
        else discoveries.set(slot, { binding, expires: Date.now() + 60_000, task });
        if (!(await task) && discoveries.get(slot)?.task === task) discoveries.delete(slot);
    }
}

async function loadModels(slot: DiscoverySlot, profileId?: string): Promise<boolean> {
    try {
        if (slot === "google") {
            const res = await auxFetch("google-models", "https://generativelanguage.googleapis.com/v1beta/models", {
                method: "GET",
                profileId,
            });
            const json = await res.json();
            debugLog("Google models response", json);
            const models = json?.models || [];
            for (let model of models) {
                if (
                    !model.supportedGenerationMethods ||
                    !model.supportedGenerationMethods.includes("generateContent")
                ) {
                    continue;
                }

                const id = model.name.startsWith("models/") ? model.name.replace("models/", "") : model.name;
                const exists = LLMModels.find((m) => m.id === id || m.internalID === id);

                if (!exists) {
                    LLMModels.push({
                        ...dynamicModelOf("dynamic_google_" + id)!,
                        name: model.displayName || id,
                        shortName: model.displayName || id,
                        fullName: model.displayName || id,
                    });
                }
            }
            return res.ok && models.length > 0;
        }

        if (slot === "anthropic") {
            const res = await auxFetch("anthropic-models", "https://api.anthropic.com/v1/models", {
                method: "GET",
                profileId,
                headers: {
                    "anthropic-version": "2023-06-01",
                },
            });

            const json = await res.json();
            debugLog("Anthropic models response", json);
            const models: {
                id: string;
                display_name: string;
            }[] = json?.data || [];

            for (let model of models) {
                const exists = LLMModels.find((m) => m.id === model.id || m.internalID === model.id);
                if (!exists) {
                    LLMModels.push({
                        ...dynamicModelOf(`dynamic_anthropic_${model.id}`)!,
                        name: model.display_name || model.id,
                        shortName: model.display_name || model.id,
                        fullName: model.display_name || model.id,
                        recommended: true,
                    });
                }
            }
            return res.ok && models.length > 0;
        }

        if (slot === "openai") {
            const res = await auxFetch("openai-models", "https://api.openai.com/v1/models", {
                method: "GET",
                profileId,
            });
            const json = await res.json();
            debugLog(json);
            if (!json.data) {
                throw "Invaild Openai Model Response";
            }
            let i = 0;
            for (const model of json.data) {
                const exists = LLMModels.find((m) => m.id === model.id || m.internalID === model.id);

                if (exists) {
                    continue;
                }

                if (!model.id.startsWith("gpt-")) {
                    continue;
                }
                i++;

                const a = dynamicModelOf(model.id);
                if (!a) continue;
                LLMModels.push({ ...a, recommended: i < 8 });
                LLMModels.push({
                    ...dynamicModelOf(`${a.id}-response-api`)!,
                    name: `${a.name} (Response API)`,
                    shortName: a.shortName,
                    fullName: `${a.fullName ?? a.name} (Response API)`,
                    recommended: false,
                });
            }
            return res.ok && json.data.length > 0;
        }
    } catch (error) {
        if (slot === "google") console.error("Error fetching Google models", error);
        if (slot === "anthropic") console.error("Error fetching Anthropic models", error);
    }
    return false;
}

//testing purpose only, not used in production
globalThis.registerModelDynamic = registerModelDynamic;

/**
 * A definition with the main profile's flags (the captured pair when supplied), or an explicit
 * profile's flags. Null means no profile and uses schema defaults, never the active main profile.
 * It is `shared/llm/models.ts` `resolveModelInfo` over those custom flags (`profile`, else the main profile of
 * `scope`'s model preset, a request's captured pair, else of the selected one), `settings.customModels` (the record
 * views), this tab's `LLMModels`, and `customV3ProviderMetaStore` (the plugin models).
 */
export function getModelInfo(id?: string | null, scope?: PresetScope, profile?: ModelProfile | null): LLMModel {
    const field = (name: "enableCustomFlags" | "customFlags") =>
        profile === undefined
            ? scope
                ? scopedPresetRoot(scope, name)
                : activeMainProfile[name]
            : presetFieldValue((profile ?? undefined) as unknown as Record<string, unknown> | undefined, name);
    return resolveModelInfo(id, {
        enableCustomFlags: field("enableCustomFlags") as boolean,
        customFlags: field("customFlags") as LLMFlags[],
        customModels: settings.customModels,
        extraModels: LLMModels,
        pluginModels: customV3ProviderMetaStore,
    });
}

/** Catalogue metadata for a mode, using the same profile routing as requests on both runtimes. */
export function getModelInfoForMode(mode: ModelModeExtended, scope?: PresetScope, profileId?: string): LLMModel {
    const resolved = resolveModelSlot(mode, scope, undefined, profileId);
    return getModelInfo(resolved.modelId ?? "", scope, resolved.kind === "profile" ? resolved.profile : null);
}

/** Whether a model profile resolves to a server-capable (non-Plugin, non-WebLLM) model for fallback use. */
export function isFallbackEligibleProfile(profile: ModelProfile): boolean {
    const raw = getModelInfo(profile.modelId, undefined, profile);
    const info: LLMModel = {
        ...raw,
        flags: [...raw.flags],
        parameters: [...raw.parameters],
    };
    applyReverseProxyOverride(profile.modelId, info, {
        customProxyRequestModel: presetFieldValue(
            profile as unknown as Record<string, unknown>,
            "customProxyRequestModel",
        ) as string,
        customAPIFormat: presetFieldValue(
            profile as unknown as Record<string, unknown>,
            "customAPIFormat",
        ) as LLMFormat,
    });
    return !isBrowserOnlyFallbackModel(profile.modelId, info.format);
}

/** Resolves the model preset's eligible fallback profile for `mode` in the given or active scope. */
export function resolveTabFallbackProfile(
    mode: ModelModeExtended,
    scope?: PresetScope,
    options?: { staticModel?: string; primaryProfileId?: string },
): FallbackProfileResolution {
    return resolveModelFallback(
        mode,
        {
            staticModel: options?.staticModel,
            primaryProfileId: options?.primaryProfileId,
            isEligible: isFallbackEligibleProfile,
        },
        scope,
    );
}

interface GetModelListGroup {
    providerName: string;
    models: LLMModel[];
}

/**
 * The models for the UI: grouped by provider name (each AsIs and NanoGPT model its own `@as-is` group, plugin models
 * last as `Plugins`), or a new ungrouped array of the catalogue then the plugin models. Listing never appends plugins
 * to `LLMModels`.
 */
export function getModelList<T extends boolean>(
    arg: {
        recommendedOnly?: boolean;
        groupedByProvider?: T;
    } = {},
): T extends true ? GetModelListGroup[] : LLMModel[] {
    let models = [...LLMModels];
    if (arg.recommendedOnly) {
        models = models.filter((model) => model.recommended);
    }
    const pluginGroup: GetModelListGroup = {
        providerName: "Plugins",
        models: customV3ProviderMetaStore,
    };

    if (arg.groupedByProvider) {
        let group: GetModelListGroup[] = [];
        for (let model of models) {
            if (model.provider === LLMProvider.AsIs || model.provider === LLMProvider.NanoGPT) {
                group.push({
                    providerName: "@as-is",
                    models: [model],
                });
                continue;
            }

            let providerName = ProviderNames.get(model.provider) || "Unknown";
            let groupIndex = group.findIndex((g) => g.providerName === providerName);
            if (groupIndex === -1) {
                group.push({
                    providerName,
                    models: [model],
                });
            } else {
                group[groupIndex].models.push(model);
            }
        }

        if (pluginGroup.models.length > 0) {
            group.push(pluginGroup);
        }
        return group as any;
    } else {
        for (const model of pluginGroup.models) {
            models.push(model);
        }
    }

    return models as any;
}
