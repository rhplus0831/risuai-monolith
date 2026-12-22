<script lang="ts">
    import { language } from "src/lang";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import {
        DEFAULT_DYNAMIC_COMPACTION_POLICY,
        DYNAMIC_COMPACTION_LIMITS,
        DYNAMIC_COMPACTION_MAXIMUMS,
        isDynamicCompactionLimit,
        type DynamicCompactionLimit,
        type DynamicCompactionOverrides,
    } from "../../../../shared/dynamicCompaction.ts";

    /**
     * The limits that compact the `dynamic` card's section, for a memory preset (a whole policy) or for a
     * model connection (`inheritable`: only what it sets itself, so each field can also be inherited).
     * "No limit" stores `null` and inheriting removes the field. An emptied or invalid number box writes
     * neither: it keeps the stored number.
     */

    interface Props {
        /** The stored settings, normalized. */
        value: DynamicCompactionOverrides;
        inheritable?: boolean;
        /** Prefix of the controls' ids, unique on the page. */
        id: string;
        /** Receives the whole changed settings as a new object. */
        onchange: (next: DynamicCompactionOverrides) => void;
    }

    let { value, inheritable = false, id, onchange }: Props = $props();

    const text = language.dynamicCompaction;
    type LimitMode = keyof typeof text.modes;
    const limitMode = (limit: DynamicCompactionLimit): LimitMode => {
        const stored = value[limit];
        return stored === undefined ? "inherit" : stored === null ? "off" : "limit";
    };
    const limitModes: LimitMode[] = $derived(inheritable ? ["inherit", "limit", "off"] : ["limit", "off"]);
    const expiryMode = $derived(value.onCacheExpiry === undefined ? "inherit" : value.onCacheExpiry ? "on" : "off");
    const nothingAutomatic = $derived(
        value.onCacheExpiry === false && DYNAMIC_COMPACTION_LIMITS.every((limit) => value[limit] === null),
    );

    /** The settings with `field` set, or without it when `next` is `undefined`. */
    function set<K extends keyof DynamicCompactionOverrides>(field: K, next: DynamicCompactionOverrides[K]) {
        const changed = { ...value };
        if (next === undefined) delete changed[field];
        else changed[field] = next;
        onchange(changed);
    }

    function setLimitMode(limit: DynamicCompactionLimit, mode: LimitMode) {
        if (mode === "limit") set(limit, DEFAULT_DYNAMIC_COMPACTION_POLICY[limit]);
        else set(limit, mode === "off" ? null : undefined);
    }
</script>

{#each DYNAMIC_COMPACTION_LIMITS as limit (limit)}
    {@const mode = limitMode(limit)}
    <div class="mb-4 flex flex-col gap-1" data-dynamic-compaction={limit}>
        <label for={`${id}-${limit}`} class="text-textcolor">{text.limits[limit]}</label>
        <div class="flex items-center gap-2">
            <SelectInput
                id={`${id}-${limit}`}
                size="sm"
                value={mode}
                onchange={({ currentTarget }) => setLimitMode(limit, currentTarget.value as LimitMode)}
            >
                {#each limitModes as option (option)}
                    <OptionInput value={option}>{text.modes[option]}</OptionInput>
                {/each}
            </SelectInput>
            {#if mode === "limit"}
                <NumberInput
                    id={`${id}-${limit}-value`}
                    size="sm"
                    className="w-28"
                    min={1}
                    max={DYNAMIC_COMPACTION_MAXIMUMS[limit]}
                    bind:value={
                        () => value[limit] as number,
                        (next) => {
                            if (isDynamicCompactionLimit(limit, next)) set(limit, next);
                        }
                    }
                />
            {/if}
        </div>
        <span class="text-xs text-textcolor2">{text.limitHelp[limit]}</span>
    </div>
{/each}
<div class="mb-4 flex flex-col gap-1" data-dynamic-compaction="onCacheExpiry">
    {#if inheritable}
        <label for={`${id}-onCacheExpiry`} class="text-textcolor">{text.onCacheExpiry}</label>
        <div class="flex items-center gap-2">
            <SelectInput
                id={`${id}-onCacheExpiry`}
                size="sm"
                value={expiryMode}
                onchange={({ currentTarget }) =>
                    set("onCacheExpiry", currentTarget.value === "inherit" ? undefined : currentTarget.value === "on")}
            >
                <OptionInput value="inherit">{text.modes.inherit}</OptionInput>
                <OptionInput value="on">{text.expiryOn}</OptionInput>
                <OptionInput value="off">{text.expiryOff}</OptionInput>
            </SelectInput>
        </div>
    {:else}
        <Check
            name={text.onCacheExpiry}
            bind:check={() => value.onCacheExpiry === true, (next) => set("onCacheExpiry", next)}
        />
    {/if}
    <span class="text-xs text-textcolor2">{text.onCacheExpiryHelp}</span>
</div>
<span class="mb-4 text-xs text-textcolor2">{text.defaultsNote}</span>
{#if nothingAutomatic}
    <span class="mb-4 text-xs text-warning-500" data-dynamic-compaction-off>{text.allOff}</span>
{/if}
