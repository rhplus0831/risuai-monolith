<script lang="ts">
    import { settings, editedPreset, editedModelPreset } from "src/ts/storage/settingsViews.svelte";
    import { alertConfirm, alertError, alertInput, alertSelect } from "../../ts/alert";
    import { language } from "src/lang";
    import {
        copyModelPreset,
        copyPreset,
        downloadPreset,
        importPreset,
        removeModelPreset,
    } from "../../ts/storage/presets.svelte";
    import {
        addItemFolder,
        addModelPreset,
        dropItemFromFolders,
        moveItemToFolder,
        removeItemFolder,
        renameItemFolder,
    } from "../../ts/storage/collectionStore.svelte";
    import {
        ArchiveIcon,
        ArchiveRestoreIcon,
        CopyIcon,
        FolderInputIcon,
        FolderPlusIcon,
        Share2Icon,
        PencilIcon,
        HardDriveUploadIcon,
        PlusIcon,
        TrashIcon,
        XIcon,
        GitCompare,
    } from "@lucide/svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { prebuiltPresets } from "src/ts/process/templates/templates";
    import { MODEL_PRESET_DEFAULT_NAME, normalizePreset } from "../../../shared/presets.ts";
    import PromptDiffModal from "../Others/PromptDiffModal.svelte";
    import { RISU_PRESET_DRAG_TYPE } from "src/ts/dragTypes";
    import { moveRecordListItem } from "src/ts/storage/records.svelte";
    import { chatEntry, isActiveChat, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { chatsBoundTo, pickedId } from "src/ts/storage/chatBinding.svelte";
    import { pickBinding } from "src/ts/storage/chatBindingPick";
    import { selectPreset, selection } from "src/ts/storage/selection.svelte";
    import { isFolderFolded, setFolderFolded } from "src/ts/gui/itemFolderFold.svelte";
    import ModuleFolderRow from "./Pages/Module/ModuleFolderRow.svelte";
    import { choiceForAnswer } from "./Pages/Module/moduleCatalog";
    import { presetFolderCatalog, type ListedPreset, type PresetEntry } from "./presetFolders";

    /**
     * Prompt/model preset picker. A supplied `chatRef` binds that chat and closes the list if that
     * chat disappears or moves to the Trash (`isActiveChat`), and `pickBinding` refuses a pick for such
     * a chat; without it, picks select for the tab.
     * Both lists pick, reorder, copy, add,
     * rename, and delete, preserving the last preset; prompt presets also import/export, diff, archive,
     * and show Ctrl+1..9 numbering handled by `src/ts/hotkey.ts`.
     *
     * Archiving only changes list metadata, leaving selection and bindings intact; archived presets
     * remain selectable. Numbers count active rows; the archived view hides numbers, add, and import.
     * Drag/drop and diff picks carry ids and resolve current positions on action. Drops between rows
     * reorder the list, while drops on a folder or the root section change membership.
     */

    let editMode = $state(false);
    let isDragging = $state(false);
    /** The slot before a shown row or after the final row in a section. */
    type DropSlot = { index: number; after: boolean };
    type DropTarget = DropSlot | { folderId: string | null };
    let dragOverTarget = $state<DropTarget | null>(null);
    /** The prompt list's archived view: only archived presets (the default view hides them). */
    let showArchived = $state(false);
    let viewToggle = $state<HTMLButtonElement>();
    let renaming = $state<string | null>(null);

    interface Props {
        close?: any;
        /** Which presets the list shows: the prompt presets (`settings.presets`) or the model presets. */
        kind?: "prompt" | "model";
        /** The chat whose binding a pick changes (the binding panel's row); without it, the tab's selection. */
        chatRef?: ChatRef;
    }

    let { close = () => {}, kind = "prompt", chatRef }: Props = $props();
    const isPrompt = $derived(kind === "prompt");
    const field = $derived<"promptPresetId" | "modelPresetId">(isPrompt ? "promptPresetId" : "modelPresetId");
    /** The records of this kind, in list order. */
    const presets = $derived<ListedPreset[]>(isPrompt ? settings.presets : settings.modelPresets);
    const folderKind = $derived(isPrompt ? "presetFolders" : "modelPresetFolders");
    const folders = $derived(settings[folderKind] ?? []);
    const catalog = $derived(
        presetFolderCatalog(presets, folders, isPrompt ? showArchived : null, language.itemFolders),
    );
    const layout = $derived.by(() => {
        const entries: (PresetEntry & { folderId: string | null })[] = [];
        const sections = catalog.folders.map((group) => {
            const open = !isFolderFolded(folderKind, group.folder.id);
            const start = entries.length;
            if (open) {
                for (const entry of group.items) entries.push({ ...entry, folderId: group.folder.id });
            }
            return { ...group, open, start };
        });
        const rootStart = entries.length;
        for (const entry of catalog.root) entries.push({ ...entry, folderId: null });
        return { sections, rootStart, entries };
    });
    const visibleEntries = $derived(layout.entries);
    const shownChatName = $derived(chatRef ? chatEntry(chatRef)?.name : undefined);
    // Read once per render, not once per row (the selected index searched the list for every row).
    const selectedPresetId = $derived(
        pickedId(field, chatRef ?? null, isPrompt ? editedPreset.id : editedModelPreset.id),
    );

    // A list opened for a chat closes when that chat is gone or in the Trash; it never falls back to the open chat.
    $effect(() => {
        if (chatRef && !isActiveChat(chatRef)) {
            close();
        }
    });

    /** A remote archive must move focus away from the editor whose preset left the view. */
    $effect(() => {
        if (renaming !== null && !visibleEntries.some((entry) => entry.preset.id === renaming)) {
            renaming = null;
            viewToggle?.focus();
        }
    });

    /** Picks preset `id` for the given chat, or the tab's selection when no chat was named. */
    function selectListed(id: string): boolean {
        return pickBinding(field, id, chatRef ?? null);
    }

    function copyListed(id: string) {
        if (isPrompt) {
            copyPreset(id);
        } else {
            copyModelPreset(id);
        }
    }

    function addListed() {
        if (isPrompt) {
            settings.presets.push(normalizePreset({ ...prebuiltPresets.OAI2, name: `New Preset` }));
        } else {
            addModelPreset({ name: MODEL_PRESET_DEFAULT_NAME });
        }
    }

    function toggleArchiveView() {
        isDragging = false;
        dragOverTarget = null;
        showArchived = !showArchived;
    }

    function toggleFolder(folderId: string) {
        setFolderFolded(
            folderKind,
            folderId,
            !isFolderFolded(folderKind, folderId),
            folders.map((folder) => folder.id),
        );
    }

    async function newFolder() {
        const targetKind = folderKind;
        const name = (await alertInput(language.itemFolders.folderName)).trim();
        if (name) addItemFolder(targetKind, name);
    }

    async function renameFolder(folderId: string, currentName: string) {
        const targetKind = folderKind;
        const name = (await alertInput(language.itemFolders.rename, [], currentName)).trim();
        if (name) renameItemFolder(targetKind, folderId, name);
    }

    async function deleteFolder(folderId: string) {
        const targetKind = folderKind;
        if (await alertConfirm(language.itemFolders.deleteConfirm)) {
            removeItemFolder(targetKind, folderId);
            setFolderFolded(
                targetKind,
                folderId,
                false,
                (settings[targetKind] ?? []).map((folder) => folder.id),
            );
        }
    }

    async function moveListedToFolder(id: string) {
        const targetKind = folderKind;
        const choices = catalog.choices;
        const answer = await alertSelect(
            choices.map((choice) => choice.label),
            language.itemFolders.moveToWhich,
        );
        const choice = choiceForAnswer(choices, answer);
        const current = targetKind === "presetFolders" ? settings.presets : settings.modelPresets;
        if (choice && current.some((preset) => preset.id === id)) moveItemToFolder(targetKind, id, choice.id);
    }

    /**
     * Archives or restores prompt preset `id` (by id: the list can change). Only its list metadata
     * changes: the tab's selection and the chats bound to it stay. Its row leaves the view, so the
     * focus moves to the view toggle instead of staying on the control the next row reuses.
     */
    function setArchived(id: string, archived: boolean) {
        const target = settings.presets.find((preset) => preset.id === id);
        if (!target || (target.archived === true) === archived) {
            return;
        }
        target.archived = archived;
        viewToggle?.focus();
    }

    /** Removes preset `id` after the dialog; the list can change meanwhile, so it acts by id. */
    async function removeListed(id: string, name: string) {
        if (presets.length === 1) {
            alertError(language.errors.onlyOneChat);
            return;
        }
        const bound = chatsBoundTo(field, id);
        const d = await alertConfirm(
            `${language.removeConfirm}${name}` + (bound > 0 ? `\n\n${language.chatBinding.usedByChats(bound)}` : ""),
        );
        if (!d) {
            return;
        }
        if (!isPrompt) {
            if (!removeModelPreset(id)) {
                alertError(language.errors.onlyOneChat);
            }
            return;
        }
        const botPresets = settings.presets;
        const index = botPresets.findIndex((entry) => entry.id === id);
        if (index === -1) {
            return;
        }
        if (botPresets.length === 1) {
            alertError(language.errors.onlyOneChat);
            return;
        }
        // Chats bound to it keep the id and show it as deleted; only the tab's selection moves on.
        if (selection.presetId === id) {
            const next =
                botPresets.find((entry) => entry.id !== id && entry.archived !== true) ??
                botPresets.find((entry) => entry.id !== id);
            selectPreset(next.id);
        }
        botPresets.splice(index, 1);
        dropItemFromFolders("presetFolders", id);
    }

    // The comparison picks by preset id (a reorder, deletion, or the view toggle in between leaves
    // them on the same presets); `PromptDiffModal` takes positions, resolved when it opens.
    let showDiffModal = $state(false);
    let selectedDiffPreset = $state<string | null>(null);
    let firstPresetId = $state<string | null>(null);
    let diffPair = $state<{ first: number; second: number } | null>(null);

    function movePreset(fromIndex: number, toIndex: number) {
        if (fromIndex === toIndex) return;
        if (fromIndex < 0 || toIndex < 0 || fromIndex >= presets.length || toIndex > presets.length) return;

        const adjustedToIndex = fromIndex < toIndex ? toIndex - 1 : toIndex;
        if (adjustedToIndex === fromIndex) return;
        // One write of the presets record (a reorder through the record's wrappers ran past a frame
        // budget). The selection is by id, so a reorder leaves it on the same preset.
        moveRecordListItem(isPrompt ? settings.presets : settings.modelPresets, fromIndex, adjustedToIndex);
    }

    function isPresetDrag(e: DragEvent) {
        return e.dataTransfer?.types.includes(RISU_PRESET_DRAG_TYPE) ?? false;
    }

    /** The drag carries the preset's id, resolved on drop: the list can change during a drag. */
    function markPresetDrag(e: DragEvent, id: string) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "preset");
        e.dataTransfer.setData(RISU_PRESET_DRAG_TYPE, id);
    }

    function rowDropSlot(e: DragEvent & { currentTarget: HTMLButtonElement }, index: number, last: boolean): DropSlot {
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) return { index, after: false };
        return last ? { index, after: true } : { index: index + 1, after: false };
    }

    function markDropTarget(e: DragEvent, target: DropTarget) {
        if (!isPresetDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        dragOverTarget = target;
    }

    function folderDropHighlighted(folderId: string | null) {
        return isDragging && dragOverTarget && "folderId" in dragOverTarget && dragOverTarget.folderId === folderId;
    }

    function handlePresetDrop(drop: DropTarget, e: DragEvent) {
        if (!isPresetDrag(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        isDragging = false;
        dragOverTarget = null;
        const sourceId = e.dataTransfer?.getData(RISU_PRESET_DRAG_TYPE) ?? "";
        const sourceSlot = visibleEntries.findIndex((entry) => entry.id === sourceId);
        const source = visibleEntries[sourceSlot];
        if (!source) return;
        if ("folderId" in drop) {
            if (!showArchived && source.folderId !== drop.folderId) {
                moveItemToFolder(folderKind, source.id, drop.folderId);
            }
            return;
        }
        const target = visibleEntries[drop.index];
        if (!target || sourceSlot === drop.index) return;
        // An unchanged position within a section must not move hidden rows or queue a write.
        if (source.folderId === target.folderId && sourceSlot === drop.index + (drop.after ? 1 : -1)) {
            return;
        }
        if (!showArchived && source.folderId !== target.folderId) {
            moveItemToFolder(folderKind, source.id, target.folderId);
        }
        movePreset(source.index, target.index + (drop.after ? 1 : 0));
    }

    function handleDiffMode(id: string) {
        if (selectedDiffPreset === id) {
            selectedDiffPreset = null;
            firstPresetId = null;
            return;
        }

        selectedDiffPreset = id;

        if (firstPresetId === null) {
            firstPresetId = id;
            return;
        }

        const first = settings.presets.findIndex((preset) => preset.id === firstPresetId);
        const second = settings.presets.findIndex((preset) => preset.id === id);
        selectedDiffPreset = null;
        firstPresetId = null;
        if (first === -1 || second === -1) {
            return;
        }
        diffPair = { first, second };
        showDiffModal = true;
    }

    function closeDiff() {
        showDiffModal = false;
        diffPair = null;
        firstPresetId = null;
        selectedDiffPreset = null;
    }
</script>

<div class="absolute w-full h-full z-40 bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-124 max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="mt-0 mb-0">{isPrompt ? language.promptPresets : language.modelPresets}</h2>
            <div class="grow flex justify-end items-center">
                {#if isPrompt}
                    <button
                        type="button"
                        bind:this={viewToggle}
                        data-preset-archive-view
                        class="flex items-center gap-1 rounded-sm border border-darkborderc px-2 py-1 mr-2 text-sm cursor-pointer hover:text-green-500"
                        class:text-textcolor={showArchived}
                        class:text-textcolor2={!showArchived}
                        aria-label={showArchived
                            ? language.showActivePromptPresets
                            : language.showArchivedPromptPresets}
                        title={showArchived ? language.showActivePromptPresets : language.showArchivedPromptPresets}
                        onclick={toggleArchiveView}
                    >
                        {#if showArchived}
                            <ArchiveRestoreIcon size={18} />
                            <span>{language.activePromptPresets}</span>
                        {:else}
                            <ArchiveIcon size={18} />
                            <span>{language.archivedPromptPresets}</span>
                        {/if}
                    </button>
                {/if}
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={close}>
                    <XIcon size={24} />
                </button>
            </div>
        </div>
        {#if chatRef}
            <span class="text-textcolor2 text-sm mb-2">{language.chatBinding.forChat(shownChatName ?? "")}</span>
        {/if}
        {#if isPrompt && catalog.count === 0}
            <span class="text-textcolor2 text-sm" data-preset-empty-state>
                {showArchived ? language.noArchivedPromptPresets : language.noActivePromptPresets}
            </span>
        {/if}
        {#snippet dropSlot(index: number, after: boolean)}
            {@const highlighted =
                isDragging &&
                dragOverTarget &&
                "index" in dragOverTarget &&
                dragOverTarget.index === index &&
                dragOverTarget.after === after}
            <div
                class="w-full transition-all duration-200"
                class:h-0.5={!highlighted}
                class:h-1={highlighted}
                class:bg-blue-500={highlighted}
                class:shadow-lg={highlighted}
                class:hover:bg-gray-600={!isDragging}
                role="listitem"
                ondragover={(e) => markDropTarget(e, { index, after })}
                ondragleave={() => (dragOverTarget = null)}
                ondrop={(e) => handlePresetDrop({ index, after }, e)}
            ></div>
        {/snippet}

        {#snippet presetSection(items: PresetEntry[], start: number)}
            {#each items as { preset, visibleIndex }, position}
                {@const slot = start + position}
                {@const lastInSection = position === items.length - 1}
                {@render dropSlot(slot, false)}

                <button
                    onclick={() => {
                        if (!editMode && selectListed(preset.id)) {
                            close();
                        }
                    }}
                    class="flex items-center text-textcolor border-t-1 border-solid border-0 border-darkborderc p-2 cursor-pointer"
                    class:bg-selected={preset.id === selectedPresetId}
                    class:draggable-preset={!editMode}
                    draggable={!editMode ? "true" : "false"}
                    onfocusin={() => (renaming = preset.id)}
                    onfocusout={() => (renaming = null)}
                    ondragstart={(e) => {
                        if (editMode) {
                            e.preventDefault();
                            return;
                        }
                        isDragging = true;
                        markPresetDrag(e, preset.id);

                        const dragElement = document.createElement("div");
                        dragElement.textContent = preset?.name || "Unnamed Preset";
                        dragElement.className =
                            "absolute -top-96 -left-96 px-4 py-2 bg-darkbg text-textcolor2 rounded-sm text-sm whitespace-nowrap shadow-lg pointer-events-none z-50";
                        document.body.appendChild(dragElement);
                        e.dataTransfer?.setDragImage(dragElement, 10, 10);

                        setTimeout(() => {
                            dragElement.remove();
                        }, 0);
                    }}
                    ondragend={() => {
                        isDragging = false;
                        dragOverTarget = null;
                    }}
                    ondragover={(e) => {
                        if (isPresetDrag(e)) markDropTarget(e, rowDropSlot(e, slot, lastInSection));
                    }}
                    ondrop={(e) => handlePresetDrop(rowDropSlot(e, slot, lastInSection), e)}
                >
                    {#if editMode}
                        {#key preset.id}
                            <TextInput
                                bind:value={() => preset.name, (value) => (preset.name = value)}
                                placeholder="string"
                                padding={false}
                            />
                        {/key}
                    {:else}
                        <!-- The Ctrl+1..9 numbers count the active presets (`hotkey.ts`), so the archived view has none. -->
                        {#if isPrompt && !showArchived && visibleIndex < 9}
                            <span class="w-2 text-center mr-2 text-textcolor2">{visibleIndex + 1}</span>
                        {/if}
                        {#if isPrompt && preset.image}
                            <img
                                src={preset.image}
                                alt="icon"
                                class="mr-2 min-w-6 min-h-6 w-6 h-6 rounded-md"
                                decoding="async"
                            />
                        {/if}
                        <span>{preset.name}</span>
                    {/if}
                    <div class="grow flex justify-end">
                        {#if !showArchived}
                            <div
                                class="text-textcolor2 hover:text-green-500 cursor-pointer mr-2"
                                role="button"
                                tabindex="0"
                                aria-label={language.itemFolders.moveToFolder}
                                title={language.itemFolders.moveToFolder}
                                onclick={(e) => {
                                    e.stopPropagation();
                                    void moveListedToFolder(preset.id);
                                }}
                                onkeydown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        e.currentTarget.click();
                                    }
                                }}
                            >
                                <FolderInputIcon size={18} />
                            </div>
                        {/if}
                        {#if isPrompt && settings.ui.showPromptComparison}
                            <div
                                class="{selectedDiffPreset === preset.id
                                    ? 'text-green-500'
                                    : 'text-textcolor2 hover:text-green-500'} cursor-pointer mr-2"
                                role="button"
                                tabindex="0"
                                onclick={(e) => {
                                    e.stopPropagation();
                                    handleDiffMode(preset.id);
                                }}
                                onkeydown={(e) => {
                                    if (e.key === "Enter" && e.currentTarget instanceof HTMLElement) {
                                        e.currentTarget.click();
                                    }
                                }}
                            >
                                <GitCompare size={18} />
                            </div>
                        {/if}
                        <div
                            class="text-textcolor2 hover:text-green-500 cursor-pointer mr-2"
                            role="button"
                            tabindex="0"
                            onclick={(e) => {
                                e.stopPropagation();
                                copyListed(preset.id);
                            }}
                            onkeydown={(e) => {
                                if (e.key === "Enter" && e.currentTarget instanceof HTMLElement) {
                                    e.currentTarget.click();
                                }
                            }}
                        >
                            <CopyIcon size={18} />
                        </div>
                        {#if isPrompt}
                            {@const archiveLabel =
                                preset.archived === true ? language.restorePromptPreset : language.archivePromptPreset}
                            <div
                                class="text-textcolor2 hover:text-green-500 cursor-pointer mr-2"
                                role="button"
                                tabindex="0"
                                data-preset-archive-action
                                aria-label={`${archiveLabel}: ${preset.name ?? ""}`}
                                title={archiveLabel}
                                onclick={(e) => {
                                    e.stopPropagation();
                                    setArchived(preset.id, preset.archived !== true);
                                }}
                                onkeydown={(e) => {
                                    if (
                                        (e.key === "Enter" || e.key === " ") &&
                                        e.currentTarget instanceof HTMLElement
                                    ) {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        e.currentTarget.click();
                                    }
                                }}
                            >
                                {#if preset.archived === true}
                                    <ArchiveRestoreIcon size={18} />
                                {:else}
                                    <ArchiveIcon size={18} />
                                {/if}
                            </div>
                            <div
                                class="text-textcolor2 hover:text-green-500 cursor-pointer mr-2"
                                role="button"
                                tabindex="0"
                                onclick={async (e) => {
                                    e.stopPropagation();
                                    downloadPreset(preset.id, "risupreset");
                                }}
                                onkeydown={(e) => {
                                    if (e.key === "Enter" && e.currentTarget instanceof HTMLElement) {
                                        e.currentTarget.click();
                                    }
                                }}
                            >
                                <Share2Icon size={18} />
                            </div>
                        {/if}
                        <div
                            class="text-textcolor2 hover:text-green-500 cursor-pointer"
                            role="button"
                            tabindex="0"
                            onclick={async (e) => {
                                e.stopPropagation();
                                await removeListed(preset.id, preset.name);
                            }}
                            onkeydown={(e) => {
                                if (e.key === "Enter" && e.currentTarget instanceof HTMLElement) {
                                    e.currentTarget.click();
                                }
                            }}
                        >
                            <TrashIcon size={18} />
                        </div>
                    </div>
                </button>
            {/each}
            {#if items.length > 0}
                {@render dropSlot(start + items.length - 1, true)}
            {/if}
        {/snippet}

        {#each layout.sections as { folder, items, name, open, start } (folder.id)}
            <div
                role="group"
                aria-label={name}
                class="rounded-sm"
                class:bg-selected={folderDropHighlighted(folder.id)}
                ondragover={(e) => markDropTarget(e, { folderId: folder.id })}
                ondragleave={() => (dragOverTarget = null)}
                ondrop={(e) => handlePresetDrop({ folderId: folder.id }, e)}
            >
                <ModuleFolderRow
                    name={folder.name}
                    count={items.length}
                    {open}
                    ontoggle={() => toggleFolder(folder.id)}
                >
                    {#snippet buttons()}
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                            aria-label={`${language.itemFolders.rename}: ${name}`}
                            title={language.itemFolders.rename}
                            onclick={() => renameFolder(folder.id, folder.name)}
                        >
                            <PencilIcon size={18} />
                        </button>
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                            aria-label={`${language.itemFolders.remove}: ${name}`}
                            title={language.itemFolders.remove}
                            onclick={() => deleteFolder(folder.id)}
                        >
                            <TrashIcon size={18} />
                        </button>
                    {/snippet}
                </ModuleFolderRow>
                {#if open}
                    <div class="ml-6 flex flex-col" class:min-h-6={isDragging && items.length === 0}>
                        {@render presetSection(items, start)}
                    </div>
                {/if}
            </div>
        {/each}
        <div
            role="group"
            aria-label={language.itemFolders.noFolder}
            class="flex flex-col rounded-sm"
            class:bg-selected={folderDropHighlighted(null)}
            ondragover={(e) => {
                if (!showArchived) markDropTarget(e, { folderId: null });
            }}
            ondragleave={() => (dragOverTarget = null)}
            ondrop={(e) => handlePresetDrop({ folderId: null }, e)}
        >
            {#if layout.sections.length > 0 && (isDragging || catalog.root.length === 0)}
                <span class="px-3 py-2 text-sm text-textcolor2">{language.itemFolders.noFolder}</span>
            {/if}
            {@render presetSection(catalog.root, layout.rootStart)}
        </div>

        <div class="flex mt-2 items-center">
            <!-- The archived view only lists: a new or imported preset starts active. -->
            {#if !showArchived}
                <button
                    class="text-textcolor2 hover:text-green-500 cursor-pointer mr-1"
                    onclick={() => {
                        addListed();
                    }}
                >
                    <PlusIcon />
                </button>
                <button
                    type="button"
                    class="text-textcolor2 hover:text-green-500 cursor-pointer mr-2"
                    aria-label={language.itemFolders.newFolder}
                    title={language.itemFolders.newFolder}
                    onclick={newFolder}
                >
                    <FolderPlusIcon size={18} />
                </button>
                {#if isPrompt}
                    <button
                        class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                        onclick={() => {
                            importPreset();
                        }}
                    >
                        <HardDriveUploadIcon size={18} />
                    </button>
                {/if}
            {/if}
            <button
                class="text-textcolor2 hover:text-green-500 cursor-pointer"
                onclick={() => {
                    editMode = !editMode;
                }}
            >
                <PencilIcon size={18} />
            </button>
        </div>
        {#if isPrompt && !showArchived}
            <span class="text-textcolor2 text-sm">{language.quickPreset}</span>
        {/if}
    </div>
</div>

{#if showDiffModal && diffPair}
    <PromptDiffModal firstPresetId={diffPair.first} secondPresetId={diffPair.second} onClose={closeDiff} />
{/if}

<style>
    .break-any {
        word-break: normal;
        overflow-wrap: anywhere;
    }

    /* Drag and drop styles */
    .draggable-preset:hover {
        cursor: grab;
    }

    .draggable-preset:active {
        cursor: grabbing;
    }

    .h-0\.5 {
        min-height: 2px;
        height: 2px;
    }

    .h-1 {
        min-height: 4px;
        height: 4px;
    }
</style>
