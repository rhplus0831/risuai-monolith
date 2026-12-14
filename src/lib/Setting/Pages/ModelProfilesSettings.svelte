<script module lang="ts">
    // The editor selection outlives the page: switching the Model menu's tabs remounts it
    // (`Settings.svelte` keys the page by the menu index), and a return keeps the connection.
    let selectedId = $state("");
</script>

<script lang="ts">
    import { tick } from "svelte";
    import { ArrowDownIcon, ArrowUpIcon, CopyIcon, GripVerticalIcon, PlusIcon, TrashIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm } from "src/ts/alert";
    import { RISU_MODEL_PROFILE_DRAG_TYPE } from "src/ts/dragTypes";
    import { getModelInfo } from "src/ts/model/modellist";
    import { countChatEntries } from "src/ts/storage/chatStore.svelte";
    import { batchRecordWrites } from "src/ts/storage/records.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        addModelProfile,
        copyModelProfile,
        updateModelProfile,
        deleteModelProfile,
        moveModelProfile,
        presetsUsingModelProfile,
        translatorPresetsUsingModelProfile,
    } from "src/ts/storage/collectionStore.svelte";
    import ModelProfileEditor from "./Model/ModelProfileEditor.svelte";
    import ModelMenuTabs from "./Model/ModelMenuTabs.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { currentJump } from "src/ts/setting/settingJump.svelte";
    import type { ModelProfile } from "../../../../shared/database.ts";
    import { normalizeStructuredMemorySettings } from "../../../../shared/structuredMemory.ts";

    /**
     * Connections (`MODEL_PROFILES_SETTINGS_MENU` in `src/ts/settingsMenu.ts`): manages the ordered
     * connection list (add, reorder via drag or up/down buttons, copy, delete) above one editor card
     * for the selected connection. Editor selection is module state, surviving tab remounts and
     * falling back to the first profile when missing. A `currentJump()` profile id from
     * `src/ts/setting/settingJump.svelte.ts` selects it at mount.
     */

    type DropSlot = { index: number; after: boolean };

    // The editor selection does not change any preset's slot choices; a removed profile falls back
    // to the first.
    const profiles = $derived(settings.modelProfiles ?? []);
    // A search jump to a Connections item selects its target, the main slot's profile, before the
    // editor mounts.
    const jumpProfileId = currentJump()?.profileId;
    if (jumpProfileId !== undefined) selectedId = jumpProfileId;
    const selected = $derived(profiles.find((profile) => profile.id === selectedId) ?? profiles[0]);

    let draggedId = $state<string | null>(null);
    let dragOverSlot = $state<DropSlot | null>(null);

    // Clear an active drag if a live update removes the dragged connection.
    $effect(() => {
        if (draggedId !== null && !profiles.some((profile) => profile.id === draggedId)) {
            clearDrag();
        }
    });

    function clearDrag() {
        draggedId = null;
        dragOverSlot = null;
    }

    async function focusNameInput() {
        await tick();
        document.getElementById("model-profile-name")?.focus();
    }

    async function add() {
        selectedId = addModelProfile({ name: language.modelProfiles.newName });
        await focusNameInput();
    }

    async function copy(id: string, name: string) {
        const sourceIndex = profiles.findIndex((entry) => entry.id === id);
        let copiedId: string | undefined;
        batchRecordWrites(() => {
            copiedId = copyModelProfile(id);
            if (copiedId) {
                updateModelProfile(copiedId, { name: language.modelProfiles.copyName(name) });
                if (sourceIndex !== -1) {
                    moveModelProfile(copiedId, sourceIndex + 1);
                }
            }
        });
        if (copiedId) {
            selectedId = copiedId;
            await focusNameInput();
        }
    }

    function move(id: string, offset: -1 | 1) {
        const from = profiles.findIndex((entry) => entry.id === id);
        if (from === -1) return;
        moveModelProfile(id, from + offset);
    }

    function isProfileDrag(event: DragEvent): boolean {
        return event.dataTransfer?.types.includes(RISU_MODEL_PROFILE_DRAG_TYPE) ?? false;
    }

    function startDrag(event: DragEvent, profile: ModelProfile) {
        if (profiles.length <= 1) {
            event.preventDefault();
            return;
        }
        draggedId = profile.id;
        dragOverSlot = null;
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", profile.name || language.modelProfiles.unnamed);
            event.dataTransfer.setData(RISU_MODEL_PROFILE_DRAG_TYPE, profile.id);
        }
    }

    function rowDropSlot(event: DragEvent & { currentTarget: HTMLElement }, index: number, last: boolean): DropSlot {
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientY < rect.top + rect.height / 2) return { index, after: false };
        return last ? { index, after: true } : { index: index + 1, after: false };
    }

    function markDropSlot(event: DragEvent, slot: DropSlot) {
        if (!isProfileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        dragOverSlot = slot;
    }

    function isDropHighlighted(slot: DropSlot): boolean {
        if (draggedId === null || !dragOverSlot) return false;
        if (dragOverSlot.index !== slot.index || dragOverSlot.after !== slot.after) return false;
        const from = profiles.findIndex((entry) => entry.id === draggedId);
        if (from === -1) return false;
        const insertAt = slot.index + (slot.after ? 1 : 0);
        const to = from < insertAt ? insertAt - 1 : insertAt;
        return to !== from;
    }

    function handleDrop(slot: DropSlot, event: DragEvent) {
        if (!isProfileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const sourceId = event.dataTransfer?.getData(RISU_MODEL_PROFILE_DRAG_TYPE) || draggedId || "";
        clearDrag();
        if (!sourceId) return;
        const from = profiles.findIndex((entry) => entry.id === sourceId);
        if (from === -1) return;
        const insertAt = slot.index + (slot.after ? 1 : 0);
        const to = from < insertAt ? insertAt - 1 : insertAt;
        if (to === from || to < 0 || to >= profiles.length) return;
        moveModelProfile(sourceId, to);
    }

    async function remove(id: string, name: string) {
        if (profiles.length <= 1) return;
        const uses = presetsUsingModelProfile(id)
            .map((preset) => preset.name)
            .join("\n");
        const translatorUses = translatorPresetsUsingModelProfile(id)
            .map((preset) => preset.name)
            .join("\n");
        const inputHookUses = (settings.inputHooks ?? [])
            .filter((hook) => hook.model.mode === "profile" && hook.model.profileId === id)
            .map((hook) => hook.name.trim() || language.inputHooks[hook.type])
            .join("\n");
        const memoryChatCount = countChatEntries((chat) => chat.memoryProfileId === id);
        const memoryPresetUses = (settings.hypaV3Presets.items ?? [])
            .filter((preset) =>
                Object.values(normalizeStructuredMemorySettings(preset.settings.structured).stageProfiles).includes(id),
            )
            .map((preset) => preset.name)
            .join("\n");
        if (
            await alertConfirm(
                language.modelProfiles.deleteConfirm(
                    name,
                    uses,
                    translatorUses,
                    memoryChatCount,
                    memoryPresetUses,
                    inputHookUses,
                ),
            )
        ) {
            deleteModelProfile(id);
        }
    }
</script>

{#snippet dropSlot(slot: DropSlot)}
    {@const highlighted = isDropHighlighted(slot)}
    <div
        aria-hidden="true"
        class={[
            "w-full rounded-full transition-colors duration-150",
            highlighted ? "h-1 my-0.5 bg-primary-500" : "h-0.5 bg-transparent",
        ]}
        ondragover={(event) => markDropSlot(event, slot)}
        ondragleave={() => {
            if (dragOverSlot?.index === slot.index && dragOverSlot?.after === slot.after) {
                dragOverSlot = null;
            }
        }}
        ondrop={(event) => handleDrop(slot, event)}
    ></div>
{/snippet}

<ModelMenuTabs />
<p class="text-textcolor2 text-xs mb-4">{language.modelProfiles.description}</p>

<div class="flex flex-wrap items-center justify-between gap-2 mb-2">
    <div class="flex items-center gap-2 min-w-0">
        <h3 class="text-base font-bold">{language.modelProfiles.title}</h3>
        <span class="rounded-sm border border-darkborderc px-1.5 py-0.5 text-xs text-textcolor2">
            {profiles.length}
        </span>
    </div>
    <Button type="button" size="sm" onclick={add}>
        <span class="inline-flex items-center gap-1">
            <PlusIcon size={16} aria-hidden="true" />
            {language.modelProfiles.add}
        </span>
    </Button>
</div>

<div class="flex flex-col mb-4 p-1.5 rounded-md border border-darkborderc bg-darkbg/30 min-w-0" role="list">
    {#each profiles as profile, index (profile.id)}
        {@const isSelected = selected?.id === profile.id}
        {@const isLast = index === profiles.length - 1}
        {@const modelName = getModelInfo(profile.modelId, undefined, profile).name}
        {@render dropSlot({ index, after: false })}
        <div
            role="listitem"
            data-profile-row={profile.id}
            draggable={profiles.length > 1 ? "true" : "false"}
            class={[
                "flex items-center gap-1.5 rounded-md px-2 py-1.5 min-w-0 border transition-colors",
                isSelected ? "bg-selected border-borderc" : "border-transparent hover:bg-selected/50",
                draggedId === profile.id ? "opacity-50" : "",
            ]}
            ondragstart={(event) => startDrag(event, profile)}
            ondragend={clearDrag}
            ondragover={(event) => {
                if (isProfileDrag(event)) markDropSlot(event, rowDropSlot(event, index, isLast));
            }}
            ondrop={(event) => handleDrop(rowDropSlot(event, index, isLast), event)}
        >
            {#if profiles.length > 1}
                <span
                    class="text-textcolor2/70 hover:text-textcolor cursor-grab active:cursor-grabbing shrink-0 select-none"
                    aria-hidden="true"
                >
                    <GripVerticalIcon size={16} />
                </span>
            {/if}
            <button
                type="button"
                class="flex flex-1 flex-col min-w-0 py-0.5 text-left cursor-pointer rounded-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc"
                aria-pressed={isSelected}
                data-profile-id={profile.id}
                onclick={() => (selectedId = profile.id)}
            >
                <span
                    class={[
                        "text-sm font-medium break-words",
                        !profile.name ? "text-textcolor2 italic" : "text-textcolor",
                    ]}
                >
                    {profile.name || language.modelProfiles.unnamed}
                </span>
                <span class="text-xs text-textcolor2 break-words">{modelName}</span>
            </button>
            <div class="flex items-center gap-0.5 shrink-0">
                {#if profiles.length > 1}
                    <button
                        type="button"
                        class="p-1.5 rounded-sm text-textcolor2 hover:text-textcolor hover:bg-darkbg/60 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc disabled:opacity-35 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-textcolor2"
                        title={language.modelProfiles.moveUp}
                        aria-label={language.modelProfiles.moveUp}
                        disabled={index === 0}
                        onclick={() => move(profile.id, -1)}
                    >
                        <ArrowUpIcon size={15} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded-sm text-textcolor2 hover:text-textcolor hover:bg-darkbg/60 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc disabled:opacity-35 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-textcolor2"
                        title={language.modelProfiles.moveDown}
                        aria-label={language.modelProfiles.moveDown}
                        disabled={isLast}
                        onclick={() => move(profile.id, 1)}
                    >
                        <ArrowDownIcon size={15} aria-hidden="true" />
                    </button>
                    <span class="w-px h-4 bg-darkborderc/80 mx-1" aria-hidden="true"></span>
                {/if}
                <button
                    type="button"
                    class="p-1.5 rounded-sm text-textcolor2 hover:text-textcolor hover:bg-darkbg/60 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc"
                    title={language.modelProfiles.copy}
                    aria-label={language.modelProfiles.copy}
                    onclick={() => copy(profile.id, profile.name)}
                >
                    <CopyIcon size={15} aria-hidden="true" />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded-sm text-textcolor2 hover:text-draculared hover:bg-draculared/10 cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-borderc disabled:opacity-35 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-textcolor2"
                    title={profiles.length <= 1 ? language.modelProfiles.keepOne : language.modelProfiles.delete}
                    aria-label={language.modelProfiles.delete}
                    disabled={profiles.length <= 1}
                    onclick={() => remove(profile.id, profile.name)}
                >
                    <TrashIcon size={15} aria-hidden="true" />
                </button>
            </div>
        </div>
    {/each}
    {#if profiles.length > 0}
        {@render dropSlot({ index: profiles.length - 1, after: true })}
    {/if}
</div>
{#if profiles.length <= 1}
    <p class="text-textcolor2 text-xs -mt-2 mb-4">{language.modelProfiles.keepOne}</p>
{/if}

{#if selected}
    {@const selectedModelName = getModelInfo(selected.modelId, undefined, selected).name}
    <div class="flex flex-col min-w-0 mb-4 p-4 rounded-md border border-darkborderc bg-darkbg/20">
        <div class="flex flex-wrap items-baseline justify-between gap-2 pb-3 mb-3 border-b border-darkborderc/70">
            <div class="flex flex-col min-w-0">
                <span class="text-xs text-textcolor2">{language.modelProfiles.selectedHeading}</span>
                <h3
                    class={[
                        "text-base font-bold break-words",
                        !selected.name ? "text-textcolor2 italic" : "text-textcolor",
                    ]}
                >
                    {selected.name || language.modelProfiles.unnamed}
                </h3>
            </div>
            <span class="rounded-sm border border-darkborderc px-2 py-0.5 text-xs text-textcolor2 break-words">
                {selectedModelName}
            </span>
        </div>
        <label for="model-profile-name" class="text-sm text-textcolor mb-1">{language.name}</label>
        <TextInput
            id="model-profile-name"
            fullwidth
            size="sm"
            bind:value={() => selected.name, (value) => updateModelProfile(selected.id, { name: value })}
        />
        {#key selected.id}
            <ModelProfileEditor profileId={selected.id} />
        {/key}
    </div>
{/if}
