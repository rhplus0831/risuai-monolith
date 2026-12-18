import type { AuxFallbackSlot, AuxModelMode, ModelPreset, ModelProfile, ModelSlot } from "../database.ts";
import { LLMFormat } from "../llm.ts";
import type { ModelModeExtended } from "./request.ts";

/**
 * Model preset slot routing, which the tab (`src/ts/storage/settingsViews.svelte.ts` `resolveModelSlot`) and the
 * server both call: never keep a local copy of these rules. A "slot" here is a model preset's routing position
 * (`mainSlot`, `subSlot`, `auxSlots`), not a credential slot (`shared/llm/credentialSlots.ts`, the kind of key a model
 * accepts). `ModelSlot`, `ModelPreset`, and the profile record `ModelProfile` are declared in `shared/database.ts`.
 */

const profileDefinitions = new Set([
    "reverse_proxy",
    "openrouter",
    "nanogpt",
    "ollama-hosted",
    "ollama-cloud",
    "ooba",
    "mancer",
    "kobold",
    "custom",
]);

/**
 * Definitions whose connection options or key choice require a profile. Only definition ids matter;
 * catalogue descriptors and custom flags cannot change this rule.
 */
export function definitionNeedsProfile(modelId: string): boolean {
    return profileDefinitions.has(modelId) || modelId.startsWith("xcustom:::");
}

/** A resolved profile, a bare model using defaults, or a refusal that forbids fallback routing. */
export type SlotProfileResolution =
    | { kind: "profile"; profile: ModelProfile; modelId: string }
    | { kind: "none"; modelId: string }
    | { kind: "refused"; reason: "missingProfile" | "missingNamedProfile" | "needsProfile"; modelId?: string };

function bareModel(modelId: string): SlotProfileResolution {
    return definitionNeedsProfile(modelId)
        ? { kind: "refused", reason: "needsProfile", modelId }
        : { kind: "none", modelId };
}

/**
 * One slot-routing decision for the tab and server. A request that names a profile (`profileId`, a
 * translator step's model) runs on it whatever its mode, `staticModel` included, and refuses with
 * `missingNamedProfile` when it is gone. A static model reuses only a matching main profile;
 * auxiliary slots fall back to sub when disabled or unset, and `submodel` always uses sub. Dangling
 * profile ids refuse, never redirect. A bare definition uses profile field defaults and its flat
 * default key unless it requires a profile.
 *
 * `none` means the profile fields read at their schema defaults and the adapter's default credential. Refusals:
 * `missingNamedProfile` (the named `profileId` is gone), `missingProfile` (the slot's profile is gone), `needsProfile`
 * (a bare model that `definitionNeedsProfile` names).
 *
 * Order: a named `profileId` first. Then a supplied `staticModel` short-circuits slot routing: it uses the main
 * profile only when that profile's `modelId` matches, otherwise it resolves as a bare static model with no profile
 * (refused if `definitionNeedsProfile`). With no `staticModel`, `model` uses main; with `seperateModelsForAxModels`
 * on, an auxiliary mode uses its slot (sub when unset); every other mode, `submodel` included, uses sub. No alternate
 * profile is ever tried.
 *
 * Both runtimes already hold the profile collection as an array; no lookup needs to be built.
 */
export function resolveSlotProfile(
    modelPreset: ModelPreset,
    profiles: readonly ModelProfile[],
    mode: ModelModeExtended,
    staticModel?: string,
    profileId?: string,
): SlotProfileResolution {
    if (profileId !== undefined) {
        const profile = profiles.find((entry) => entry.id === profileId);
        return profile
            ? { kind: "profile", profile, modelId: profile.modelId }
            : { kind: "refused", reason: "missingNamedProfile" };
    }
    if (staticModel !== undefined) {
        const profile = profiles.find((entry) => entry.id === modelPreset.mainSlot.profileId);
        return profile?.modelId === staticModel
            ? { kind: "profile", profile, modelId: staticModel }
            : bareModel(staticModel);
    }

    let slot: ModelSlot = mode === "model" ? modelPreset.mainSlot : modelPreset.subSlot;
    if (modelPreset.seperateModelsForAxModels && mode !== "model" && mode !== "submodel") {
        slot = modelPreset.auxSlots[mode] ?? modelPreset.subSlot;
    }
    if ("modelId" in slot) {
        return bareModel(slot.modelId);
    }
    const slotProfileId = slot.profileId;
    const profile = profiles.find((entry) => entry.id === slotProfileId);
    return profile
        ? { kind: "profile", profile, modelId: profile.modelId }
        : { kind: "refused", reason: "missingProfile" };
}

/**
 * Browser-only formats (`Plugin`, `WebLLM`) and raw `pluginmodel:::` ids are excluded from fallback
 * selection and skipped at runtime so detached server work and background memory stay self-contained.
 */
export function isBrowserOnlyFallbackModel(modelId: string, format: LLMFormat): boolean {
    return modelId.startsWith("pluginmodel:::") || format === LLMFormat.Plugin || format === LLMFormat.WebLLM;
}

/** The model preset's configured fallback target for `mode`, before profile lookup and eligibility checks. */
export type FallbackSlotSelection = { kind: "none" } | { kind: "profile"; profileId: string };

/**
 * Resolves the fallback slot configured on `modelPreset` for `mode`:
 * - `model` (main chat) never falls back.
 * - `submodel` uses `subFallbackSlot` when set.
 * - Auxiliary modes use `auxFallbackSlots[mode]` when `seperateModelsForAxModels` is on: `{ none: true }`
 *   explicitly disables fallback, `{ profileId }` selects that profile, and an absent entry inherits
 *   `subFallbackSlot`. When `seperateModelsForAxModels` is off, every auxiliary mode inherits `subFallbackSlot`.
 */
export function resolveFallbackSlot(
    modelPreset: Pick<ModelPreset, "subFallbackSlot" | "auxFallbackSlots" | "seperateModelsForAxModels">,
    mode: ModelModeExtended,
): FallbackSlotSelection {
    if (mode === "model") {
        return { kind: "none" };
    }
    if (mode !== "submodel" && modelPreset.seperateModelsForAxModels) {
        const aux: AuxFallbackSlot | undefined = modelPreset.auxFallbackSlots?.[mode as AuxModelMode];
        if (aux && "none" in aux && aux.none) {
            return { kind: "none" };
        }
        if (aux && "profileId" in aux) {
            return { kind: "profile", profileId: aux.profileId };
        }
    }
    return modelPreset.subFallbackSlot
        ? { kind: "profile", profileId: modelPreset.subFallbackSlot.profileId }
        : { kind: "none" };
}

/** A resolved eligible fallback profile, an unavailable one (deleted or browser-only), or none. */
export type FallbackProfileResolution =
    | { kind: "none" }
    | { kind: "profile"; profile: ModelProfile; modelId: string }
    | { kind: "unavailable"; reason: "missingProfile"; profileId: string }
    | { kind: "unavailable"; reason: "unsupportedModel"; profile: ModelProfile };

/**
 * Resolves the fallback profile for a request on `mode`, including requests with an explicit `profileId`
 * override (chat memory connection, structured memory stage, translator step, input hook). Skips fallback
 * when `staticModel` is supplied, when the fallback names the same profile as the primary request, when
 * the fallback profile was deleted, or when `isEligible` rejects it (Plugin/WebLLM).
 */
export function resolveFallbackProfile(
    modelPreset: ModelPreset,
    profiles: readonly ModelProfile[],
    mode: ModelModeExtended,
    options: {
        staticModel?: string;
        primaryProfileId?: string;
        isEligible: (profile: ModelProfile) => boolean;
    },
): FallbackProfileResolution {
    if (options.staticModel !== undefined) {
        return { kind: "none" };
    }
    const selected = resolveFallbackSlot(modelPreset, mode);
    if (selected.kind === "none") {
        return { kind: "none" };
    }
    let primaryProfileId = options.primaryProfileId;
    if (primaryProfileId === undefined) {
        const primary = resolveSlotProfile(modelPreset, profiles, mode);
        if (primary.kind === "profile") {
            primaryProfileId = primary.profile.id;
        }
    }
    if (primaryProfileId !== undefined && selected.profileId === primaryProfileId) {
        return { kind: "none" };
    }
    const profile = profiles.find((entry) => entry.id === selected.profileId);
    if (!profile) {
        return { kind: "unavailable", reason: "missingProfile", profileId: selected.profileId };
    }
    if (!options.isEligible(profile)) {
        return { kind: "unavailable", reason: "unsupportedModel", profile };
    }
    return { kind: "profile", profile, modelId: profile.modelId };
}
