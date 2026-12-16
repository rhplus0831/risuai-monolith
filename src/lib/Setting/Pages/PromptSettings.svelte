<script lang="ts">
    import { settings, editedPreset } from "src/ts/storage/settingsViews.svelte";
    import { ArrowLeft, PlusIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import PromptDataItem from "src/lib/UI/PromptDataItem.svelte";
    import { tokenizePreset, type PromptItem } from "src/ts/process/prompt";
    import { loreCacheApplies } from "../../../../shared/prompt.ts";
    import { createTokenCountField } from "src/ts/tokenCountField";
    import { tokenScopeKey } from "src/ts/tokenizer";
    import { templateCheck } from "src/ts/process/templates/templateCheck";

    import Alert from "src/lib/UI/GUI/Alert.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import OocToggleEditor from "../OocToggleEditor.svelte";
    import { oocToggleMap } from "src/ts/ooc/oocToggleSettings.svelte";
    import { onDestroy, onMount } from "svelte";
    import { defaultAutoSuggestPrompt } from "../../../ts/storage/defaultPrompts";

    let tokens = $state(0);
    let extokens = $state(0);
    let draggedIndex = $state(-1);
    let dragOverIndex = $state(-1);
    let draggedPresetId = $state<string>();
    const dragMatchesPreset = $derived(draggedPresetId !== undefined && draggedPresetId === editedPreset.id);
    let openedItemIndices = $state(new Set<number>());
    let newItemType = $state<PromptItem["type"]>("plain");
    const itemDefaults = {
        plain: { type: "plain", text: "", role: "system", type2: "normal" },
        jailbreak: { type: "jailbreak", text: "", role: "system", type2: "normal" },
        cot: { type: "cot", text: "", role: "system", type2: "normal" },
        chat: { type: "chat", rangeStart: -1000, rangeEnd: "end" },
        persona: { type: "persona", role2: "system" },
        description: { type: "description", role2: "system" },
        lorebook: { type: "lorebook", role2: "system" },
        postEverything: { type: "postEverything", role2: "system" },
        memory: { type: "memory", role2: "system" },
        authornote: { type: "authornote", defaultText: "", role2: "system" },
        chatML: { type: "chatML", text: "" },
        cache: { type: "cache", name: "", depth: 1, role: "all" },
        dynamic: { type: "dynamic" },
    } satisfies { [Type in PromptItem["type"]]: PromptItem & { type: Type } };
    const itemTypes = Object.keys(itemDefaults) as PromptItem["type"][];
    /** Shown beside the collapsed OOC toggle section's name; stale keys count, as they are still sent. */
    const oocForcedCount = $derived(Object.keys(oocToggleMap(editedPreset.oocToggles)).length);
    /** The selected preset's template for reading: `[]` while it has none (writes go to the preset). */
    function templateItems(): PromptItem[] {
        return editedPreset.promptTemplate ?? [];
    }
    /** The select's value: a missing or unknown stored value acts as off, so it shows as Off. */
    const loreCacheMode = $derived.by(() => {
        const stored = editedPreset.promptSettings.loreCacheMode;
        return stored === "split" || stored === "snapshot" ? stored : "";
    });
    /** Writes the whole field, so a preset that has no `promptSettings` yet keeps the choice. */
    function setLoreCacheMode(next: string | number) {
        const { loreCacheMode: _stored, ...rest } = editedPreset.promptSettings;
        editedPreset.promptSettings = next === "split" || next === "snapshot" ? { ...rest, loreCacheMode: next } : rest;
    }
    const allItemsOpen = $derived(templateItems().every((_, index) => openedItemIndices.has(index)));
    const anyItemOpen = $derived(templateItems().some((_, index) => openedItemIndices.has(index)));
    let lastPresetId = editedPreset.id;

    $effect.pre(() => {
        const presetId = editedPreset.id;
        const length = templateItems().length;
        if (presetId !== lastPresetId) {
            lastPresetId = presetId;
            if (openedItemIndices.size > 0) openedItemIndices = new Set();
            return;
        }
        for (const index of openedItemIndices) {
            if (index < 0 || index >= length) {
                openedItemIndices = new Set([...openedItemIndices].filter((entry) => entry >= 0 && entry < length));
                break;
            }
        }
    });

    function expandAll() {
        openedItemIndices = new Set(templateItems().map((_, i) => i));
    }

    function collapseAll() {
        openedItemIndices = new Set();
    }

    function addItem() {
        const value = [...templateItems(), { ...itemDefaults[newItemType] }];
        editedPreset.promptTemplate = value;
        openedItemIndices = new Set([...openedItemIndices, value.length - 1]);
    }

    function clearDrag() {
        draggedIndex = -1;
        dragOverIndex = -1;
        draggedPresetId = undefined;
    }

    // A feed update can switch the preset or remove the source row during a drag.
    $effect.pre(() => {
        if (draggedIndex !== -1 && (!dragMatchesPreset || !templateItems()[draggedIndex])) clearDrag();
    });

    interface Props {
        onGoBack?: () => void;
        mode?: "independent" | "inline";
        subMenu?: number;
    }

    let { onGoBack = () => {}, mode = "independent", subMenu = $bindable(0) }: Props = $props();

    type PromptTokenCountInput = { items: PromptItem[]; scope: string } | { error: unknown };

    const consistentTokens = createTokenCountField<PromptTokenCountInput>({
        count: async (input) => {
            if ("error" in input) throw input.error;
            return tokenizePreset(input.items, true);
        },
        apply: (count) => (tokens = count),
        same: (a, b) => !("error" in a) && !("error" in b) && JSON.stringify(a) === JSON.stringify(b),
    });
    const expandedTokens = createTokenCountField<PromptTokenCountInput>({
        count: async (input) => {
            if ("error" in input) throw input.error;
            return tokenizePreset(input.items, false);
        },
        apply: (count) => (extokens = count),
        same: (a, b) => !("error" in a) && !("error" in b) && JSON.stringify(a) === JSON.stringify(b),
    });

    const warns = $derived(subMenu === 0 ? templateCheck({ promptTemplate: editedPreset.promptTemplate }) : []);
    $effect.pre(() => {
        if (subMenu !== 0) {
            consistentTokens.reset();
            expandedTokens.reset();
            return;
        }
        let input: PromptTokenCountInput;
        try {
            input = { items: $state.snapshot(templateItems()), scope: tokenScopeKey() };
        } catch (error) {
            input = { error };
        }
        consistentTokens.update(input);
        expandedTokens.update(input);
    });

    function templateIndices() {
        const indices = templateItems().map((_, i) => i);
        if (
            !dragMatchesPreset ||
            indices[draggedIndex] === undefined ||
            dragOverIndex === -1 ||
            draggedIndex === dragOverIndex
        ) {
            return indices;
        }

        indices.splice(draggedIndex, 1);
        const adjustedDropIndex = draggedIndex < dragOverIndex ? dragOverIndex - 1 : dragOverIndex;
        indices.splice(adjustedDropIndex, 0, draggedIndex);
        return indices;
    }

    function handlePromptDrop() {
        const current = templateItems();
        if (!dragMatchesPreset || !current[draggedIndex]) {
            clearDrag();
            return;
        }
        if (dragOverIndex === -1 || draggedIndex === dragOverIndex) {
            return;
        }

        const templates = [...current];
        const [movedItem] = templates.splice(draggedIndex, 1);

        const adjustedDropIndex = draggedIndex < dragOverIndex ? dragOverIndex - 1 : dragOverIndex;
        templates.splice(adjustedDropIndex, 0, movedItem);

        const newOpenedIndices = new Set<number>();
        openedItemIndices.forEach((index) => {
            if (index === draggedIndex) {
                newOpenedIndices.add(adjustedDropIndex);
            } else if (draggedIndex < adjustedDropIndex) {
                if (index > draggedIndex && index <= adjustedDropIndex) {
                    newOpenedIndices.add(index - 1);
                } else {
                    newOpenedIndices.add(index);
                }
            } else {
                if (index >= adjustedDropIndex && index < draggedIndex) {
                    newOpenedIndices.add(index + 1);
                } else {
                    newOpenedIndices.add(index);
                }
            }
        });
        openedItemIndices = newOpenedIndices;

        editedPreset.promptTemplate = templates;
        clearDrag();
    }

    const handleKeyDown = (e: KeyboardEvent) => {
        if (e.ctrlKey && e.altKey && e.key === "o") {
            if (allItemsOpen) {
                collapseAll();
            } else {
                expandAll();
            }
        }
    };

    onMount(() => {
        document.addEventListener("keydown", handleKeyDown);
    });

    onDestroy(() => {
        consistentTokens.dispose();
        expandedTokens.dispose();
        document.removeEventListener("keydown", handleKeyDown);
    });
</script>

{#if mode === "independent"}
    <h2 class="mb-2 text-2xl font-bold mt-2 items-center flex">
        <button class="mr-2 text-textcolor2 hover:text-textcolor" onclick={onGoBack}>
            <ArrowLeft />
        </button>
        {language.promptTemplate}
    </h2>

    <div class="flex w-full rounded-md border border-selected">
        <button
            onclick={() => {
                subMenu = 0;
            }}
            class="p-2 flex-1"
            class:bg-selected={subMenu === 0}
        >
            <span>{language.template}</span>
        </button>
        <button
            onclick={() => {
                subMenu = 1;
            }}
            class="p-2 flex-1"
            class:bg-selected={subMenu === 1}
        >
            <span>{language.settings}</span>
        </button>
    </div>
{/if}
{#if warns.length > 0}
    <Alert status="warning" title="Warning" className="mt-4">
        {#each warns as warn}
            <span>{warn}</span>
        {/each}
    </Alert>
{/if}

{#if subMenu === 0}
    <div class="mt-4 flex flex-wrap items-center gap-2">
        <Button size="sm" styled="outlined" disabled={allItemsOpen} onclick={expandAll}
            >{language.promptEditor.expandAll}</Button
        >
        <Button size="sm" styled="outlined" disabled={!anyItemOpen} onclick={collapseAll}
            >{language.promptEditor.collapseAll}</Button
        >
        <label class="flex items-center gap-2 text-sm text-textcolor2">
            {language.promptEditor.addByType}
            <SelectInput size="sm" bind:value={newItemType}>
                {#each itemTypes as type (type)}
                    <option value={type}>{language.promptEditor.types[type]}</option>
                {/each}
            </SelectInput>
        </label>
        <button
            type="button"
            class="cursor-pointer text-textcolor2 hover:text-textcolor"
            aria-label={language.promptEditor.add}
            title={language.promptEditor.add}
            onclick={addItem}><PlusIcon size={20} /></button
        >
    </div>
    <div class="contain w-full max-w-full mt-2 flex flex-col p-3 rounded-md">
        {#if templateItems().length === 0}
            <div class="text-textcolor2">No Format</div>
        {/if}
        {#each templateIndices() as originalIndex}
            <PromptDataItem
                bind:promptItem={editedPreset.promptTemplate[originalIndex]}
                popupEditorContext={editedPreset.id}
                promptSettings={editedPreset.promptSettings}
                isDragging={dragMatchesPreset && draggedIndex === originalIndex}
                isOpened={openedItemIndices.has(originalIndex)}
                bind:draggedIndex
                bind:dragOverIndex
                bind:openedItemIndices
                currentIndex={originalIndex}
                onDragStart={() => (draggedPresetId = editedPreset.id)}
                onDrop={handlePromptDrop}
                onRemove={() => {
                    let templates = editedPreset.promptTemplate;
                    templates.splice(originalIndex, 1);
                    editedPreset.promptTemplate = templates;

                    const newOpenedIndices = new Set<number>();
                    openedItemIndices.forEach((index) => {
                        if (index === originalIndex) {
                            return;
                        } else if (index > originalIndex) {
                            newOpenedIndices.add(index - 1);
                        } else {
                            newOpenedIndices.add(index);
                        }
                    });
                    openedItemIndices = newOpenedIndices;

                    clearDrag();
                }}
                moveDown={() => {
                    if (originalIndex === editedPreset.promptTemplate.length - 1) {
                        return;
                    }
                    let templates = editedPreset.promptTemplate;
                    let temp = templates[originalIndex];
                    templates[originalIndex] = templates[originalIndex + 1];
                    templates[originalIndex + 1] = temp;
                    editedPreset.promptTemplate = templates;

                    const newOpenedIndices = new Set<number>();
                    openedItemIndices.forEach((index) => {
                        if (index === originalIndex) {
                            newOpenedIndices.add(originalIndex + 1);
                        } else if (index === originalIndex + 1) {
                            newOpenedIndices.add(originalIndex);
                        } else {
                            newOpenedIndices.add(index);
                        }
                    });
                    openedItemIndices = newOpenedIndices;
                }}
                moveUp={() => {
                    if (originalIndex === 0) {
                        return;
                    }
                    let templates = editedPreset.promptTemplate;
                    let temp = templates[originalIndex];
                    templates[originalIndex] = templates[originalIndex - 1];
                    templates[originalIndex - 1] = temp;
                    editedPreset.promptTemplate = templates;

                    const newOpenedIndices = new Set<number>();
                    openedItemIndices.forEach((index) => {
                        if (index === originalIndex) {
                            newOpenedIndices.add(originalIndex - 1);
                        } else if (index === originalIndex - 1) {
                            newOpenedIndices.add(originalIndex);
                        } else {
                            newOpenedIndices.add(index);
                        }
                    });
                    openedItemIndices = newOpenedIndices;
                }}
            />
        {/each}
    </div>

    <span class="text-textcolor2 text-sm mt-2">{tokens} {language.fixedTokens}</span>
    <span class="text-textcolor2 mb-6 text-sm mt-2">{extokens} {language.exactTokens}</span>
{:else}
    <span class="text-textcolor mt-4">{language.postEndInnerFormat}</span>
    <TextInput bind:value={editedPreset.promptSettings.postEndInnerFormat} />

    <Check
        bind:check={editedPreset.promptSettings.sendChatAsSystem}
        name={language.sendChatAsSystem}
        className="mt-4"
    />
    {#if editedPreset.promptSettings.sendName === true}
        <Check bind:check={editedPreset.promptSettings.sendName} name={language.formatGroupInSingle} className="mt-4" />
    {/if}
    <Check
        bind:check={editedPreset.promptSettings.trimStartNewChat}
        name={language.trimStartNewChat}
        className="mt-4"
    />
    <Check bind:check={editedPreset.promptSettings.utilOverride} name={language.utilOverride} className="mt-4" />
    <Check bind:check={editedPreset.jsonSchemaEnabled} name={language.enableJsonSchema} className="mt-4" />

    <Check bind:check={editedPreset.strictJsonSchema} name={language.strictJsonSchema} className="mt-4" />

    {#if settings.ui.showUnrecommended}
        <Check
            bind:check={editedPreset.promptSettings.customChainOfThought}
            name={language.customChainOfThought}
            className="mt-4"
        >
            <Help unrecommended key="customChainOfThought" />
        </Check>
    {/if}
    <span class="text-textcolor mt-4">{language.maxThoughtTagDepth}</span>
    <NumberInput bind:value={editedPreset.promptSettings.maxThoughtTagDepth} />
    <span class="text-textcolor mt-4">{language.loreCacheMode.label} <Help key="loreCacheMode" /></span>
    <SelectInput bind:value={() => loreCacheMode, setLoreCacheMode} data-lore-cache-mode>
        <option value="">{language.loreCacheMode.off}</option>
        <option value="split">{language.loreCacheMode.split}</option>
        <option value="snapshot">{language.loreCacheMode.snapshot}</option>
    </SelectInput>
    {#if loreCacheMode !== "" && !loreCacheApplies(editedPreset.promptTemplate)}
        <span class="mt-1 text-xs text-textcolor2" data-lore-cache-no-effect>{language.loreCacheMode.noEffect}</span>
    {/if}
    <span class="text-textcolor mt-4"
        >{language.customPromptTemplateToggle} <Help key="customPromptTemplateToggle" /></span
    >
    <TextAreaInput bind:value={editedPreset.customPromptTemplateToggle} popupEditorContext={editedPreset.id} />
    <div class="mt-2 min-w-0" data-preset-ooc-toggles>
        <Accordion
            styled
            name={language.oocToggles.title}
            badge={oocForcedCount ? language.oocToggles.forcedCount(oocForcedCount) : ""}
        >
            <p class="mb-3 text-sm text-textcolor2">{language.oocToggles.help}</p>
            {#key editedPreset.id}
                <OocToggleEditor
                    definitionsText={editedPreset.customPromptTemplateToggle}
                    value={oocToggleMap(editedPreset.oocToggles)}
                    onchange={(next) => (editedPreset.oocToggles = { ...next })}
                />
            {/key}
        </Accordion>
    </div>
    <span class="text-textcolor mt-4">{language.defaultVariables} <Help key="defaultVariables" /></span>
    <TextAreaInput bind:value={editedPreset.templateDefaultVariables} popupEditorContext={editedPreset.id} />
    <span class="text-textcolor mt-4">{language.predictedOutput}</span>
    <TextAreaInput bind:value={settings.providers.OAIPrediction} />
    <span class="text-textcolor mt-4">{language.autoSuggest} <Help key="autoSuggest" /></span>
    <TextAreaInput
        bind:value={editedPreset.autoSuggestPrompt}
        popupEditorContext={editedPreset.id}
        placeholder={defaultAutoSuggestPrompt}
    />
    {#if editedPreset.jsonSchemaEnabled}
        <span class="text-textcolor mt-4">{language.jsonSchema} <Help key="jsonSchema" /></span>
        <TextAreaInput bind:value={editedPreset.jsonSchema} popupEditorContext={editedPreset.id} />
        <span class="text-textcolor mt-4">{language.extractJson} <Help key="extractJson" /></span>
        <TextInput bind:value={editedPreset.extractJson} />
    {/if}
{/if}
