<script lang="ts">
    import { language } from "src/lang";
    import { getModelInfo, isFallbackEligibleProfile } from "src/ts/model/modellist";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { setAuxFallbackSlot, setSubFallbackSlot } from "src/ts/storage/collectionStore.svelte";
    import type { AuxFallbackSlot, AuxModelMode } from "../../../../../shared/database.ts";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";

    interface Props {
        presetId: string;
        mode: "submodel" | AuxModelMode;
        label: string;
    }
    let { presetId, mode, label }: Props = $props();
    const preset = $derived(settings.modelPresets.find((entry) => entry.id === presetId));
    const auxiliary = $derived(mode !== "submodel");
    const slot: AuxFallbackSlot | undefined = $derived(
        mode === "submodel" ? preset?.subFallbackSlot : preset?.auxFallbackSlots?.[mode],
    );
    const profiles = $derived(settings.modelProfiles ?? []);
    const eligibleProfiles = $derived(profiles.filter((profile) => isFallbackEligibleProfile(profile)));
    const boundProfile = $derived(
        slot && "profileId" in slot ? profiles.find((profile) => profile.id === slot.profileId) : undefined,
    );
    const missing = $derived(slot !== undefined && "profileId" in slot && boundProfile === undefined);
    const unsupported = $derived(boundProfile !== undefined && !isFallbackEligibleProfile(boundProfile));
    const selected = $derived(!slot ? "" : "profileId" in slot ? `profile:${slot.profileId}` : "none");

    function choose(value: string | number) {
        if (typeof value !== "string") return;
        if (mode === "submodel") {
            if (value === "") {
                setSubFallbackSlot(presetId, null);
            } else if (value.startsWith("profile:")) {
                setSubFallbackSlot(presetId, value.slice("profile:".length));
            }
            return;
        }
        if (value === "") {
            setAuxFallbackSlot(presetId, mode, null);
        } else if (value === "none") {
            setAuxFallbackSlot(presetId, mode, { none: true });
        } else if (value.startsWith("profile:")) {
            setAuxFallbackSlot(presetId, mode, value.slice("profile:".length));
        }
    }
</script>

<div class="flex flex-col gap-1 mt-2 min-w-0" data-model-fallback-slot={mode}>
    <label class="flex flex-col gap-1 min-w-0">
        <span class="text-textcolor2 text-sm">{label}</span>
        <SelectInput size="sm" className="w-full min-w-0" bind:value={() => selected, choose}>
            {#if auxiliary}
                <OptionInput value="">{language.modelProfiles.useSubFallback}</OptionInput>
                <OptionInput value="none">{language.modelProfiles.noFallback}</OptionInput>
            {:else}
                <OptionInput value="">{language.modelProfiles.noFallback}</OptionInput>
            {/if}
            {#if missing && slot && "profileId" in slot}
                <OptionInput value={selected} disabled selected
                    >{language.modelProfiles.missingProfile(slot.profileId)}</OptionInput
                >
            {/if}
            {#if unsupported && boundProfile}
                <OptionInput value={selected} disabled selected
                    >{language.modelProfiles.unsupportedFallbackProfile(boundProfile.name)}</OptionInput
                >
            {/if}
            {#each eligibleProfiles as profile (profile.id)}
                <OptionInput value={`profile:${profile.id}`}
                    >{language.modelProfiles.profileLabel(
                        profile.name,
                        getModelInfo(profile.modelId, undefined, profile).name,
                    )}</OptionInput
                >
            {/each}
        </SelectInput>
    </label>
    {#if missing}
        <p class="text-draculared text-xs">{language.modelProfiles.missingFallbackHint}</p>
    {:else if unsupported}
        <p class="text-draculared text-xs">{language.modelProfiles.unsupportedFallbackHint}</p>
    {/if}
</div>
