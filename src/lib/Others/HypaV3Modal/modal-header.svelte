<script lang="ts">
    import { tick } from "svelte";
    import {
        SearchIcon,
        StarIcon,
        SettingsIcon,
        MoreVerticalIcon,
        BarChartIcon,
        Trash2Icon,
        XIcon,
        SquarePenIcon,
        TagIcon,
    } from "@lucide/svelte";
    import { language } from "src/lang";
    import { hypaV3ModalOpen, settingsOpen, SettingsMenuIndex, MEMORY_SETTINGS_MENU } from "src/ts/stores.svelte";
    import type { SearchState, BulkEditState, CategoryManagerState, FilterState } from "./types";

    /**
     * The modal's header: search, the importance and last-selection filters, bulk-edit mode, the
     * category manager, reset (the modal's `onResetData`), the Memory settings link, and close. It
     * edits only the view state it is bound to, never the memory data. The memory task's status line
     * and controls below it belong to `HypaV3Modal.svelte`.
     */

    interface Props {
        readOnly: boolean;
        searchState: SearchState;
        filterImportant: boolean;
        dropdownOpen: boolean;
        filterSelected: boolean;
        bulkEditState?: BulkEditState;
        categoryManagerState?: CategoryManagerState;
        filterState?: FilterState;
        onResetData?: () => Promise<void>;
        onToggleBulkEditMode?: () => void;
        onOpenCategoryManager?: () => void;
    }

    let {
        readOnly,
        searchState = $bindable(),
        filterImportant = $bindable(),
        dropdownOpen = $bindable(),
        filterSelected = $bindable(),
        bulkEditState,
        categoryManagerState,
        filterState,
        onResetData,
        onToggleBulkEditMode,
        onOpenCategoryManager,
    }: Props = $props();

    async function toggleSearch() {
        if (searchState === null) {
            searchState = {
                ref: null,
                query: "",
                results: [],
                currentResultIndex: -1,
                requestedSearchFromIndex: -1,
                isNavigating: false,
            };

            // Focus on search element after it's rendered, unless the search was closed meanwhile
            await tick();

            if (searchState?.ref) {
                searchState.ref.focus();
            }
        } else {
            searchState = null;
        }
    }

    function toggleFilterImportant() {
        filterImportant = !filterImportant;
    }

    function openGlobalSettings() {
        $hypaV3ModalOpen = false;
        $settingsOpen = true;
        $SettingsMenuIndex = MEMORY_SETTINGS_MENU;
    }

    function openDropdown(e: MouseEvent) {
        e.stopPropagation();
        dropdownOpen = !dropdownOpen;
    }

    function toggleFilterSelected() {
        filterSelected = !filterSelected;
    }

    async function resetData() {
        if (onResetData) {
            await onResetData();
        }
    }

    function closeModal() {
        $hypaV3ModalOpen = false;
    }

    function toggleBulkEditMode() {
        if (onToggleBulkEditMode) {
            onToggleBulkEditMode();
        }
    }

    function openCategoryManager() {
        if (onOpenCategoryManager) {
            onOpenCategoryManager();
        }
    }

    const actions = $derived([
        { icon: SearchIcon, onclick: toggleSearch },
        { icon: StarIcon, onclick: toggleFilterImportant, important: filterState?.showImportantOnly },
        ...(bulkEditState
            ? [
                  {
                      icon: SquarePenIcon,
                      onclick: toggleBulkEditMode,
                      active: bulkEditState.isEnabled,
                      disabled: readOnly,
                  },
              ]
            : []),
        ...(categoryManagerState ? [{ icon: TagIcon, onclick: openCategoryManager }] : []),
        { icon: SettingsIcon, onclick: openGlobalSettings },
    ]);

    let availableWidth = $state(0);
    let slotWidth = $state(0);
    // Keep actions visible before layout measurement (or in DOM test runners where clientWidth is 0);
    // once measured, the More button and its leading space occupy one action slot.
    const visibleCount = $derived(slotWidth ? Math.floor(availableWidth / slotWidth) : actions.length);
</script>

{#snippet actionButton(action: (typeof actions)[number])}
    <button
        disabled={action.disabled}
        class="shrink-0 disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors {action.important
            ? 'text-yellow-400 hover:text-yellow-300'
            : action.active
              ? 'text-blue-400 hover:text-blue-300'
              : 'text-zinc-400 hover:text-zinc-200'}"
        tabindex="-1"
        onclick={action.onclick}
    >
        <action.icon class="w-6 h-6" />
    </button>
{/snippet}

<div class="relative flex items-center mb-2 sm:mb-4">
    <h1 class="truncate text-lg font-semibold sm:text-2xl text-zinc-300">
        {language.hypaV3Modal.titleLabel}
    </h1>

    <div class="flex min-w-0 flex-1 justify-end gap-2" bind:clientWidth={availableWidth}>
        {#each actions.slice(0, visibleCount) as action (action.icon)}
            {@render actionButton(action)}
        {/each}
    </div>

    <div class="flex shrink-0 pl-2" bind:clientWidth={slotWidth}>
        <button class="p-2 transition-colors text-zinc-400 hover:text-zinc-200" tabindex="-1" onclick={openDropdown}>
            <MoreVerticalIcon class="w-6 h-6" />
        </button>
    </div>

    {#if dropdownOpen}
        <div
            class="absolute top-full right-0 z-10 flex w-max max-w-full flex-wrap items-center gap-2 p-2 mt-1 border rounded-md shadow-lg border-zinc-700 bg-zinc-800"
        >
            {#each actions.slice(visibleCount) as action (action.icon)}
                {@render actionButton(action)}
            {/each}

            <button
                class="p-2 transition-colors {filterSelected
                    ? 'text-blue-400 hover:text-blue-300'
                    : 'text-zinc-400 hover:text-zinc-200'}"
                tabindex="-1"
                onclick={toggleFilterSelected}
            >
                <BarChartIcon class="w-6 h-6" />
            </button>

            <button
                disabled={readOnly}
                class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors text-zinc-400 hover:text-rose-300"
                tabindex="-1"
                onclick={resetData}
            >
                <Trash2Icon class="w-6 h-6" />
            </button>
        </div>
    {/if}

    <button
        class="shrink-0 ml-2 p-2 transition-colors text-zinc-400 hover:text-zinc-200"
        tabindex="-1"
        onclick={closeModal}
    >
        <XIcon class="w-6 h-6" />
    </button>
</div>
