<script lang="ts">
    import { tick } from "svelte";
    import { Check, ChevronDown, Search, X } from "@lucide/svelte";
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { getHordeModels } from "src/ts/horde/getModels";
    import { language } from "src/lang";
    import CheckInput from "./GUI/CheckInput.svelte";
    import { getModelInfo, getModelList, registerModelDynamic } from "src/ts/model/modellist";

    /**
     * The button shows `getModelInfo(value)`'s full name and opens a two-panel model catalogue
     * grouped by provider (`src/ts/model/modellist.ts` `getModelList`), gateways/other (`@as-is`),
     * custom models, and lazily loaded Horde models (`src/ts/horde/getModels.ts`).
     * Recommended entries are shown by default and registered plugin models are always included.
     * Choosing writes the bindable `value`, which the profile editor binds to `modelId`.
     * With `profileId`, opening also discovers that profile's provider models when the dynamic registry is enabled
     * and refreshes the list after discovery. It fetches nothing on credential changes alone.
     */

    interface Props {
        value?: string;
        profileId?: string;
    }

    interface PickerModelItem {
        id: string;
        name: string;
        subtitle?: string;
        isLegacy?: boolean;
    }

    interface PickerSection {
        key: string;
        label: string;
        models: PickerModelItem[];
        isHorde?: boolean;
    }

    const OTHER_KEY = "__other__";
    const CUSTOM_KEY = "__custom__";
    const HORDE_KEY = "__horde__";

    let { value = $bindable(""), profileId }: Props = $props();
    let openOptions = $state(false);
    let discoveryVersion = $state(0);
    let showUnrec = $state(false);
    let searchQuery = $state("");
    let activeProviderKey = $state("");
    let searchProviderFilter = $state<string | null>(null);
    let searchInputEl = $state<HTMLInputElement | null>(null);
    let listContainerEl = $state<HTMLDivElement | null>(null);
    let hordeModelsPromise = $state<ReturnType<typeof getHordeModels> | null>(null);

    function buildSections(recommendedOnly: boolean): PickerSection[] {
        const grouped = getModelList({
            recommendedOnly,
            groupedByProvider: true,
        });

        const regularSections: PickerSection[] = [];
        const otherModels: PickerModelItem[] = [];
        let pluginSection: PickerSection | null = null;

        for (const group of grouped) {
            if (group.providerName === "@as-is") {
                for (const model of group.models) {
                    otherModels.push({
                        id: model.id,
                        name: model.name,
                        isLegacy: !model.recommended,
                    });
                }
                continue;
            }
            const section: PickerSection = {
                key: `provider:${group.providerName}`,
                label: group.providerName,
                models: group.models.map((model) => ({
                    id: model.id,
                    name: model.name,
                    isLegacy: group.providerName !== "Plugins" && !model.recommended,
                })),
            };
            if (group.providerName === "Plugins") {
                pluginSection = section;
            } else {
                regularSections.push(section);
            }
        }

        if (otherModels.length > 0) {
            regularSections.push({
                key: OTHER_KEY,
                label: language.modelPicker.otherProviders,
                models: otherModels,
            });
        }

        if (settings.customModels?.length > 0) {
            regularSections.push({
                key: CUSTOM_KEY,
                label: language.customModels,
                models: settings.customModels.map((model) => ({
                    id: model.id,
                    name: model.name?.trim() || "Unnamed",
                })),
            });
        }

        if (pluginSection) {
            regularSections.push(pluginSection);
        }

        regularSections.push({
            key: HORDE_KEY,
            label: "Horde",
            models: [],
            isHorde: true,
        });

        return regularSections;
    }

    let sections = $derived.by(() => {
        discoveryVersion;
        return buildSections(!showUnrec);
    });

    let allSections = $derived.by(() => {
        discoveryVersion;
        return showUnrec ? sections : buildSections(false);
    });

    let selectedProviderKey = $derived.by(() => {
        if (!value) return "";
        if (value.startsWith("horde:::")) return HORDE_KEY;
        const inVisible = sections.find((section) => section.models.some((model) => model.id === value));
        if (inVisible) return inVisible.key;
        const inAll = allSections.find((section) => section.models.some((model) => model.id === value));
        if (inAll && sections.some((section) => section.key === inAll.key)) {
            return inAll.key;
        }
        return "";
    });

    let effectiveProviderKey = $derived.by(() => {
        if (activeProviderKey && sections.some((section) => section.key === activeProviderKey)) {
            return activeProviderKey;
        }
        if (selectedProviderKey) {
            return selectedProviderKey;
        }
        return sections[0]?.key ?? "";
    });

    let activeSection = $derived(sections.find((section) => section.key === effectiveProviderKey) ?? null);

    let normalizedTerms = $derived(searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean));
    let isSearching = $derived(normalizedTerms.length > 0);

    function filterSections(source: PickerSection[], terms: string[]): PickerSection[] {
        const result: PickerSection[] = [];
        for (const section of source) {
            if (section.isHorde) continue;
            const matched = section.models.filter((model) => {
                const haystack = `${model.name} ${model.id} ${section.label}`.toLowerCase();
                return terms.every((term) => haystack.includes(term));
            });
            if (matched.length > 0) {
                result.push({
                    ...section,
                    models: matched,
                });
            }
        }
        return result;
    }

    let matchedSections = $derived.by(() => {
        if (!isSearching) return [];
        return filterSections(sections, normalizedTerms);
    });

    let totalSearchMatches = $derived(matchedSections.reduce((sum, section) => sum + section.models.length, 0));

    let displayedSearchSections = $derived.by(() => {
        if (!isSearching) return [];
        if (searchProviderFilter && matchedSections.some((section) => section.key === searchProviderFilter)) {
            return matchedSections.filter((section) => section.key === searchProviderFilter);
        }
        return matchedSections;
    });

    let hiddenUnrecommendedMatches = $derived.by(() => {
        if (!isSearching || showUnrec) return 0;
        const allMatched = filterSections(allSections, normalizedTerms);
        const allCount = allMatched.reduce((sum, section) => sum + section.models.length, 0);
        return Math.max(0, allCount - totalSearchMatches);
    });

    let totalCatalogModels = $derived(sections.reduce((sum, section) => sum + section.models.length, 0));

    let selectedFullName = $derived.by(() => {
        discoveryVersion;
        return getModelInfo(value)?.fullName || language.none;
    });

    $effect(() => {
        if (openOptions && !isSearching && activeSection?.isHorde && !hordeModelsPromise) {
            hordeModelsPromise = getHordeModels();
        }
    });

    async function openModels() {
        searchQuery = "";
        searchProviderFilter = null;
        activeProviderKey = selectedProviderKey || sections[0]?.key || "";
        openOptions = true;
        const discoveryTask = profileId !== undefined ? registerModelDynamic(profileId) : null;
        void tick().then(() => {
            if (openOptions) searchInputEl?.focus();
        });
        if (discoveryTask) {
            await discoveryTask;
            discoveryVersion += 1;
        }
    }

    function closeModal() {
        openOptions = false;
    }

    function selectProvider(key: string) {
        activeProviderKey = key;
        listContainerEl?.scrollTo({ top: 0 });
    }

    function changeModel(id: string) {
        value = id;
        openOptions = false;
    }

    function onWindowKeyDown(event: KeyboardEvent) {
        if (!openOptions) return;
        if (event.key === "Escape") {
            event.preventDefault();
            closeModal();
        }
    }
</script>

<svelte:window onkeydown={onWindowKeyDown} />

{#snippet modelRow(item: PickerModelItem)}
    {@const isSelected = value === item.id}
    <button
        type="button"
        data-model-id={item.id}
        aria-pressed={isSelected}
        class={[
            "w-full flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-colors",
            isSelected
                ? "border-borderc bg-selected text-textcolor"
                : "border-darkborderc/70 bg-darkbg/25 text-textcolor hover:border-borderc/70 hover:bg-selected/60",
        ]}
        onclick={() => changeModel(item.id)}
    >
        <div class="min-w-0 flex-1 flex flex-col gap-0.5">
            <div class="flex items-center gap-2 min-w-0">
                <span class="text-sm font-semibold text-textcolor truncate">{item.name}</span>
                {#if item.isLegacy}
                    <span
                        class="shrink-0 rounded border border-darkborderc px-1.5 py-0.5 text-[10px] leading-none text-textcolor2"
                    >
                        {language.modelPicker.legacyBadge}
                    </span>
                {/if}
            </div>
            <span class="text-xs text-textcolor2 font-mono truncate">{item.subtitle ?? item.id}</span>
        </div>
        {#if isSelected}
            <Check size={16} class="shrink-0 text-primary-400" aria-hidden="true" />
        {/if}
    </button>
{/snippet}

{#if openOptions}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
        class="fixed inset-0 bg-black/60 z-50 flex justify-center items-center p-2 sm:p-4"
        {@attach backdropDismiss(closeModal)}
    >
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
            class="w-full max-w-3xl h-[min(82vh,44rem)] max-h-[90vh] flex flex-col overflow-hidden rounded-xl border border-darkborderc bg-bgcolor text-textcolor shadow-2xl risu-model-list"
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-picker-title"
            tabindex="-1"
            onclick={(e) => e.stopPropagation()}
        >
            <!-- Header -->
            <div class="shrink-0 border-b border-darkborderc bg-darkbg/40 px-4 py-3 flex flex-col gap-3">
                <div class="flex items-center justify-between gap-3">
                    <div class="min-w-0 flex flex-col">
                        <h2 id="model-picker-title" class="text-lg font-semibold text-textcolor leading-tight">
                            {language.model}
                        </h2>
                        <span class="text-xs text-textcolor2 truncate">
                            {language.modelPicker.currentSelection}:
                            <span class="text-textcolor">{selectedFullName}</span>
                        </span>
                    </div>
                    <button
                        type="button"
                        data-model-picker-close
                        class="shrink-0 flex items-center justify-center p-2 rounded-lg text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors"
                        onclick={closeModal}
                        aria-label={language.modelPicker.close}
                        title={language.modelPicker.close}
                    >
                        <X size={18} aria-hidden="true" />
                    </button>
                </div>

                <!-- Search bar -->
                <div class="relative flex items-center">
                    <Search size={16} class="pointer-events-none absolute left-3 text-textcolor2" aria-hidden="true" />
                    <input
                        bind:this={searchInputEl}
                        type="text"
                        bind:value={searchQuery}
                        oninput={() => {
                            searchProviderFilter = null;
                        }}
                        placeholder={language.modelPicker.searchPlaceholder}
                        aria-label={language.modelPicker.searchPlaceholder}
                        class="w-full rounded-lg border border-darkborderc bg-darkbg py-2 pl-9 pr-9 text-sm text-textcolor placeholder:text-textcolor2 focus:border-borderc focus:outline-hidden"
                    />
                    {#if searchQuery}
                        <button
                            type="button"
                            class="absolute right-2 flex items-center justify-center rounded p-1 text-textcolor2 hover:bg-selected hover:text-textcolor transition-colors"
                            onclick={() => {
                                searchQuery = "";
                                searchProviderFilter = null;
                                searchInputEl?.focus();
                            }}
                            aria-label={language.modelPicker.clearSearch}
                            title={language.modelPicker.clearSearch}
                        >
                            <X size={14} aria-hidden="true" />
                        </button>
                    {/if}
                </div>
            </div>

            <!-- Mobile provider chips -->
            {#if !isSearching}
                <div
                    class="sm:hidden shrink-0 flex gap-1.5 overflow-x-auto border-b border-darkborderc bg-darkbg/30 px-3 py-2"
                    role="tablist"
                    aria-label={language.model}
                >
                    {#each sections as section (section.key)}
                        {@const isActive = section.key === effectiveProviderKey}
                        {@const hasSelected = section.key === selectedProviderKey}
                        <button
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            data-provider-tab={section.key}
                            class={[
                                "shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                                isActive
                                    ? "border-borderc bg-selected text-textcolor font-semibold"
                                    : "border-darkborderc bg-darkbg/50 text-textcolor2 hover:text-textcolor hover:bg-selected/50",
                            ]}
                            onclick={() => selectProvider(section.key)}
                        >
                            {#if hasSelected}
                                <span class="h-1.5 w-1.5 rounded-full bg-primary-400" aria-hidden="true"></span>
                            {/if}
                            <span>{section.label}</span>
                            {#if !section.isHorde}
                                <span class="text-[11px] opacity-75">{section.models.length}</span>
                            {/if}
                        </button>
                    {/each}
                </div>
            {/if}

            <!-- Main two-panel body -->
            <div class="flex-1 min-h-0 flex overflow-hidden">
                <!-- Desktop left provider rail -->
                <aside
                    class="hidden sm:flex sm:flex-col sm:w-56 shrink-0 border-r border-darkborderc bg-darkbg/30 overflow-y-auto p-2 gap-1"
                    aria-label={language.model}
                >
                    {#if isSearching}
                        <button
                            type="button"
                            class={[
                                "w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                                searchProviderFilter === null
                                    ? "border-borderc bg-selected text-textcolor font-semibold"
                                    : "border-transparent text-textcolor2 hover:bg-selected/50 hover:text-textcolor",
                            ]}
                            onclick={() => {
                                searchProviderFilter = null;
                                listContainerEl?.scrollTo({ top: 0 });
                            }}
                        >
                            <span class="truncate">{language.modelPicker.allResults}</span>
                            <span class="shrink-0 text-xs text-textcolor2">{totalSearchMatches}</span>
                        </button>
                        {#each matchedSections as section (section.key)}
                            {@const isActive = searchProviderFilter === section.key}
                            <button
                                type="button"
                                class={[
                                    "w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                                    isActive
                                        ? "border-borderc bg-selected text-textcolor font-semibold"
                                        : "border-transparent text-textcolor2 hover:bg-selected/50 hover:text-textcolor",
                                ]}
                                onclick={() => {
                                    searchProviderFilter = section.key;
                                    listContainerEl?.scrollTo({ top: 0 });
                                }}
                            >
                                <span class="truncate">{section.label}</span>
                                <span class="shrink-0 text-xs text-textcolor2">{section.models.length}</span>
                            </button>
                        {/each}
                    {:else}
                        {#each sections as section (section.key)}
                            {@const isActive = section.key === effectiveProviderKey}
                            {@const hasSelected = section.key === selectedProviderKey}
                            <button
                                type="button"
                                data-provider-rail={section.key}
                                aria-current={isActive ? "true" : undefined}
                                class={[
                                    "w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                                    isActive
                                        ? "border-borderc bg-selected text-textcolor font-semibold"
                                        : "border-transparent text-textcolor2 hover:bg-selected/50 hover:text-textcolor",
                                ]}
                                onclick={() => selectProvider(section.key)}
                            >
                                <span class="min-w-0 flex items-center gap-2">
                                    {#if hasSelected}
                                        <span
                                            class="h-1.5 w-1.5 shrink-0 rounded-full bg-primary-400"
                                            aria-hidden="true"
                                        ></span>
                                    {/if}
                                    <span class="truncate">{section.label}</span>
                                </span>
                                {#if !section.isHorde}
                                    <span class="shrink-0 text-xs text-textcolor2">{section.models.length}</span>
                                {/if}
                            </button>
                        {/each}
                    {/if}
                </aside>

                <!-- Right model list pane -->
                <div bind:this={listContainerEl} class="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4">
                    {#if isSearching}
                        {#if displayedSearchSections.length > 0}
                            <div class="flex flex-col gap-5">
                                {#each displayedSearchSections as section (section.key)}
                                    <section class="flex flex-col gap-1.5">
                                        <div class="flex items-baseline justify-between gap-2 px-1">
                                            <h3 class="text-xs font-semibold uppercase tracking-wide text-textcolor2">
                                                {section.label}
                                            </h3>
                                            <span class="text-xs text-textcolor2">
                                                {language.modelPicker.modelCount(section.models.length)}
                                            </span>
                                        </div>
                                        <div class="flex flex-col gap-1.5">
                                            {#each section.models as item (item.id)}
                                                {@render modelRow(item)}
                                            {/each}
                                        </div>
                                    </section>
                                {/each}
                            </div>
                        {:else}
                            <div class="py-10 text-center flex flex-col items-center gap-3">
                                <p class="text-sm text-textcolor2">
                                    {language.modelPicker.noResults(searchQuery.trim())}
                                </p>
                            </div>
                        {/if}

                        {#if hiddenUnrecommendedMatches > 0}
                            <div class="mt-4 flex justify-center">
                                <button
                                    type="button"
                                    class="rounded-lg border border-darkborderc bg-darkbutton px-3.5 py-2 text-xs text-textcolor hover:border-borderc hover:bg-selected transition-colors"
                                    onclick={() => {
                                        showUnrec = true;
                                    }}
                                >
                                    {language.modelPicker.showHiddenMatches(hiddenUnrecommendedMatches)}
                                </button>
                            </div>
                        {/if}
                    {:else if activeSection?.isHorde}
                        <div class="flex flex-col gap-3">
                            <div class="flex items-baseline justify-between gap-2 px-1">
                                <h3 class="text-base font-semibold text-textcolor">Horde</h3>
                            </div>
                            {#if hordeModelsPromise}
                                {#await hordeModelsPromise}
                                    <p class="py-6 text-center text-sm text-textcolor2">
                                        {language.modelPicker.hordeLoading}
                                    </p>
                                {:then hordeModels}
                                    <div class="flex flex-col gap-1.5">
                                        {@render modelRow({
                                            id: "horde:::auto",
                                            name: "Auto Model",
                                            subtitle: language.modelPicker.hordePerformance("Auto"),
                                        })}
                                        {#each hordeModels as model, idx (`${model.name}-${idx}`)}
                                            {@render modelRow({
                                                id: "horde:::" + model.name,
                                                name: model.name.trim(),
                                                subtitle: language.modelPicker.hordePerformance(
                                                    model.performance.toFixed(1),
                                                ),
                                            })}
                                        {/each}
                                    </div>
                                    {#if hordeModels.length === 0}
                                        <p class="py-2 text-center text-xs text-textcolor2">
                                            {language.modelPicker.hordeEmpty}
                                        </p>
                                    {/if}
                                {/await}
                            {/if}
                        </div>
                    {:else if activeSection}
                        <div class="flex flex-col gap-3">
                            <div class="flex items-baseline justify-between gap-2 px-1">
                                <h3 class="text-base font-semibold text-textcolor">{activeSection.label}</h3>
                                <span class="text-xs text-textcolor2">
                                    {language.modelPicker.modelCount(activeSection.models.length)}
                                </span>
                            </div>
                            <div class="flex flex-col gap-1.5">
                                {#each activeSection.models as item (item.id)}
                                    {@render modelRow(item)}
                                {/each}
                            </div>
                        </div>
                    {/if}
                </div>
            </div>

            <!-- Footer -->
            <div
                class="shrink-0 border-t border-darkborderc bg-darkbg/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
                <div class="text-xs text-textcolor2">
                    <CheckInput name={language.showUnrecommended} grayText bind:check={showUnrec} />
                </div>
                <span class="text-xs text-textcolor2">
                    {#if isSearching}
                        {language.modelPicker.matchCount(totalSearchMatches)}
                    {:else}
                        {language.modelPicker.modelCount(totalCatalogModels)}
                    {/if}
                </span>
            </div>
        </div>
    </div>
{/if}

<button
    type="button"
    onclick={openModels}
    class="drop-shadow-lg px-4 py-3 flex justify-between items-center gap-2 ml-2 mr-2 rounded-lg bg-darkbutton border-darkborderc border my-4 hover:border-borderc hover:bg-selected/70 transition-colors text-left"
>
    <span class="truncate text-textcolor">{selectedFullName}</span>
    <ChevronDown size={16} class="shrink-0 text-textcolor2" aria-hidden="true" />
</button>
