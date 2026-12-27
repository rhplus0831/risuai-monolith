<script lang="ts">
    import { editedScope, settings, editedPreset, editedPresetRecord } from "src/ts/storage/settingsViews.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import { language } from "src/lang";
    import Help from "src/lib/Others/Help.svelte";

    import { downloadFile } from "src/ts/globalApi.svelte";
    import { countTokens, tokenCountInput, type TokenCountInput } from "src/ts/tokenizer";
    import { createTokenCountField } from "src/ts/tokenCountField";
    import { onDestroy } from "svelte";
    import DropList from "src/lib/SideBars/DropList.svelte";
    import { PlusIcon, TrashIcon, HardDriveUploadIcon, DownloadIcon, UploadIcon, ListIcon } from "@lucide/svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OobaSettings from "./OobaSettings.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import PromptSettings from "./PromptSettings.svelte";
    import { openPresetList } from "src/ts/stores.svelte";
    import { selectSingleFile } from "src/ts/util";
    import { alertError } from "src/ts/alert";
    import { isBiasEntry } from "../../../../shared/presets.ts";
    import {
        canInsertDynamicSlotBeforeLastTurn,
        dynamicSlotBeforeChat,
        dynamicSlotBeforeMemory,
        hasDynamicSlot,
        insertDynamicSlotBeforeLastTurn,
        loreCacheApplies,
        templateFromTexts,
    } from "../../../../shared/prompt.ts";
    import { getModelInfoForMode, LLMFormat } from "src/ts/model/modellist";
    import RegexList from "src/lib/SideBars/Scripts/RegexList.svelte";
    import SettingRenderer from "../SettingRenderer.svelte";
    import { allBasicParameterItems } from "src/ts/setting/botSettingsParamsData";
    import SettingsSections from "../SettingsSections.svelte";
    import { setCustomComponents } from "src/ts/setting/customComponents";
    import BanCharacterSetSettings from "./Advanced/BanCharacterSetSettings.svelte";
    import { promptCacheGlobalItems, promptSettingsSections } from "src/ts/setting/promptSettingsData";
    import { currentJump, openSetting } from "src/ts/setting/settingJump.svelte";
    import { MEMORY_SETTINGS_MENU } from "src/ts/settingsMenu";

    setCustomComponents<"PromptPreset">({ BanCharacterSetSettings });

    /**
     * The prompt preset's page: the selected prompt preset's sampling parameters, prompts and
     * template, bias, regex, module integration, and icon. The parameters shown follow the selected
     * model preset's model.
     * Parameters renders `allBasicParameterItems` from `src/ts/setting/botSettingsParamsData.ts` plus
     * handwritten model controls; Prompt is handwritten, Others mixes handwritten controls with
     * `src/ts/setting/promptSettingsData.ts`'s sections. A search jump sets the tab at mount, including
     * unavailable hits; the legacy GUI stacks every tab. Image/bias imports capture the preset id
     * before the dialog and write only if that record still exists afterward.
     */

    let mainPromptTokens = $state(0);
    let jailbreakTokens = $state(0);
    let globalNoteTokens = $state(0);

    interface Props {
        goPromptTemplate?: any;
    }

    let { goPromptTemplate = () => {} }: Props = $props();

    function trackTokens(key: "mainPrompt" | "jailbreak" | "globalNote", apply: (count: number) => void) {
        const field = createTokenCountField<TokenCountInput>({
            count: async (input, signal) => {
                if ("error" in input) throw input.error;
                return countTokens(input.expanded, undefined, signal);
            },
            apply,
            same: (a, b) => !("error" in a) && !("error" in b) && a.expanded === b.expanded && a.scope === b.scope,
        });
        // Each field tracks its own text, CBS dependencies and tokenizer scope.
        $effect(() => {
            if ((submenu === 2 || submenu === -1) && !editedPreset.promptTemplate) {
                field.update(tokenCountInput(editedPreset[key]));
            } else {
                field.reset();
            }
        });
        onDestroy(field.dispose);
    }

    trackTokens("mainPrompt", (count) => (mainPromptTokens = count));
    trackTokens("jailbreak", (count) => (jailbreakTokens = count));
    trackTokens("globalNote", (count) => (globalNoteTokens = count));

    async function importBias() {
        const presetId = editedPreset.id;
        let parsed: unknown;
        try {
            const file = await selectSingleFile(["json"]);
            if (!file) return;
            parsed = JSON.parse(new TextDecoder().decode(file.data));
        } catch {
            parsed = null;
        }
        if (!Array.isArray(parsed) || !parsed.every(isBiasEntry)) {
            alertError(language.errors.invalidBias);
            return;
        }
        const target = settings.presets.find((preset) => preset.id === presetId);
        if (target) target.bias = parsed;
    }

    // A search jump opens its tab (1 parameters, 3 others), also for a hidden item; the legacy GUI shows
    // every tab.
    const jumpTab = currentJump()?.tab;
    let submenu = $state(settings.ui.useLegacyGUI ? -1 : typeof jumpTab === "number" ? jumpTab : 1);
    let modelInfo = $derived(getModelInfoForMode("model", editedScope()));

    const loreCacheMode = $derived.by(() => {
        const stored = editedPreset.promptSettings.loreCacheMode;
        return stored === "split" || stored === "snapshot" ? stored : "";
    });
    function setLoreCacheMode(next: string | number) {
        const { loreCacheMode: _stored, ...rest } = editedPreset.promptSettings;
        editedPreset.promptSettings = next === "split" || next === "snapshot" ? { ...rest, loreCacheMode: next } : rest;
    }
    const ignoreDynamicSlotPreference = $derived(editedPreset.promptSettings.ignoreDynamicSlotPreference === true);
    function setIgnoreDynamicSlotPreference(next: boolean) {
        const { ignoreDynamicSlotPreference: _stored, ...rest } = editedPreset.promptSettings;
        editedPreset.promptSettings = next ? { ...rest, ignoreDynamicSlotPreference: true } : rest;
    }
    const preferDynamicSlot = $derived(settings.memoryTranslateMedia.preferDynamicSlot !== false);
    const presetHasTemplate = $derived(Array.isArray(editedPreset.promptTemplate));
    const presetHasDynamicSlot = $derived(hasDynamicSlot(editedPreset.promptTemplate));
    const presetCanAutoInsertDynamic = $derived(canInsertDynamicSlotBeforeLastTurn(editedPreset.promptTemplate));
    const presetDynamicBeforeChat = $derived(dynamicSlotBeforeChat(editedPreset.promptTemplate));
    const presetDynamicBeforeMemory = $derived(dynamicSlotBeforeMemory(editedPreset.promptTemplate));
    const presetPreferenceMismatch = $derived.by(() => {
        if (ignoreDynamicSlotPreference) return null;
        if (preferDynamicSlot && !presetHasDynamicSlot) return "missing" as const;
        if (!preferDynamicSlot && presetHasDynamicSlot) return "unexpected" as const;
        return null;
    });
    function addDynamicSlotToPreset() {
        if (
            !Array.isArray(editedPreset.promptTemplate) ||
            !canInsertDynamicSlotBeforeLastTurn(editedPreset.promptTemplate)
        ) {
            return;
        }
        editedPreset.promptTemplate = insertDynamicSlotBeforeLastTurn(editedPreset.promptTemplate);
    }
    function openPreferDynamicSlotSetting() {
        openSetting({
            kind: "item",
            id: "memory.preferDynamicSlot",
            label: language.preferDynamicSlot,
            breadcrumb: [language.memorySettings],
            target: { menu: MEMORY_SETTINGS_MENU },
            available: true,
        });
    }
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.prompt}</h2>

<div class="flex items-center gap-2 mb-4 p-2 rounded-md border border-darkborderc">
    <span class="text-textcolor2 text-sm shrink-0">{language.promptPreset}</span>
    {#if editedPresetRecord()?.image}
        <img src={editedPresetRecord()?.image} alt="icon" class="w-6 h-6 rounded-md" decoding="async" />
    {/if}
    <span class="grow truncate">{editedPreset.name}</span>
    <Button
        size="sm"
        onclick={() => {
            $openPresetList = true;
        }}
    >
        <ListIcon size={16} />
    </Button>
</div>

{#if submenu !== -1}
    <div class="flex w-full rounded-md border border-darkborderc mb-4 risu-seg">
        <button
            onclick={() => {
                submenu = 1;
            }}
            class="p-2 flex-1 border-r border-darkborderc"
            class:bg-darkbutton={submenu === 1}
        >
            <span>{language.parametersAndCache}</span>
        </button>
        <button
            onclick={() => {
                submenu = 2;
            }}
            class="p-2 flex-1 border-r border-darkborderc"
            class:bg-darkbutton={submenu === 2}
        >
            <span>{language.prompt}</span>
        </button>
        <button
            onclick={() => {
                submenu = 3;
            }}
            class="p-2 flex-1"
            class:bg-darkbutton={submenu === 3}
        >
            <span>{language.others}</span>
        </button>
    </div>
{/if}

{#if submenu === 1 || submenu === -1}
    <!-- Data-driven basic parameters -->
    <SettingRenderer items={allBasicParameterItems} {modelInfo} />
    {#if modelInfo.id === "textgen_webui" || modelInfo.id === "mancer" || modelInfo.id.startsWith("local_") || modelInfo.id.startsWith("hf:::")}
        <span class="text-textcolor first-handwritten-parameter">Repetition Penalty</span>
        <SliderInput
            min={1}
            max={1.5}
            step={0.01}
            fixed={2}
            marginBottom
            bind:value={editedPreset.ooba.repetition_penalty}
        />
        <span class="text-textcolor">Length Penalty</span>
        <SliderInput
            min={-5}
            max={5}
            step={0.05}
            marginBottom
            fixed={2}
            bind:value={editedPreset.ooba.length_penalty}
        />
        <span class="text-textcolor">Top K</span>
        <SliderInput min={0} max={100} step={1} marginBottom bind:value={editedPreset.ooba.top_k} />
        <span class="text-textcolor">Top P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ooba.top_p} />
        <span class="text-textcolor">Typical P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ooba.typical_p} />
        <span class="text-textcolor">No Repeat n-gram Size</span>
        <SliderInput min={0} max={20} step={1} marginBottom bind:value={editedPreset.ooba.no_repeat_ngram_size} />
        <div class="flex items-center mt-4">
            <Check bind:check={editedPreset.ooba.do_sample} name={"Do Sample"} />
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={editedPreset.ooba.add_bos_token} name={"Add BOS Token"} />
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={editedPreset.ooba.ban_eos_token} name={"Ban EOS Token"} />
        </div>
        <div class="flex items-center mt-4">
            <Check
                check={!!editedPreset.localStopStrings}
                name={language.customStopWords}
                onChange={() => {
                    if (!editedPreset.localStopStrings) {
                        editedPreset.localStopStrings = [];
                    } else {
                        editedPreset.localStopStrings = null;
                    }
                }}
            />
        </div>
        {#if editedPreset.localStopStrings}
            <div class="flex flex-col p-2 rounded-sm border border-selected mt-2 gap-1">
                <div class="p-2">
                    <button
                        class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full"
                        onclick={() => {
                            let localStopStrings = editedPreset.localStopStrings;
                            localStopStrings.push("");
                            editedPreset.localStopStrings = localStopStrings;
                        }}><PlusIcon /></button
                    >
                </div>
                {#each editedPreset.localStopStrings as stopString, i}
                    <div class="flex w-full">
                        <div class="grow">
                            <TextInput marginBottom bind:value={editedPreset.localStopStrings[i]} fullwidth fullh />
                        </div>
                        <div>
                            <button
                                class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full"
                                onclick={() => {
                                    let localStopStrings = editedPreset.localStopStrings;
                                    localStopStrings.splice(i, 1);
                                    editedPreset.localStopStrings = localStopStrings;
                                }}><TrashIcon /></button
                            >
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
    {:else if modelInfo.format === LLMFormat.NovelAI}
        <Check bind:check={editedPreset.NAIadventure} name={language.textAdventureNAI} />
        <Check bind:check={editedPreset.NAIappendName} name={language.appendNameNAI} />
        <div class="flex flex-col p-3 bg-darkbg mt-4">
            <span class="text-textcolor">Starter</span>
            <TextInput bind:value={editedPreset.NAISettings.starter} placeholder={"⁂"} />
            <span class="text-textcolor">Seperator</span>
            <TextInput bind:value={editedPreset.NAISettings.seperator} placeholder={"\\n"} />
        </div>
        <span class="text-textcolor">Top P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.NAISettings.topP} />
        <span class="text-textcolor">Top K</span>
        <SliderInput min={0} max={100} step={1} marginBottom bind:value={editedPreset.NAISettings.topK} />
        <span class="text-textcolor">Top A</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.NAISettings.topA} />
        <span class="text-textcolor">Tailfree Sampling</span>
        <SliderInput
            min={0}
            max={1}
            step={0.001}
            marginBottom
            fixed={3}
            bind:value={editedPreset.NAISettings.tailFreeSampling}
        />
        <span class="text-textcolor">Typical P</span>
        <SliderInput
            min={0}
            max={1}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.typicalp}
        />
        <span class="text-textcolor">Repetition Penalty</span>
        <SliderInput
            min={0}
            max={3}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.repetitionPenalty}
        />
        <span class="text-textcolor">Repetition Penalty Range</span>
        <SliderInput
            min={0}
            max={8192}
            step={1}
            marginBottom
            fixed={0}
            bind:value={editedPreset.NAISettings.repetitionPenaltyRange}
        />
        <span class="text-textcolor">Repetition Penalty Slope</span>
        <SliderInput
            min={0}
            max={10}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.repetitionPenaltySlope}
        />
        <span class="text-textcolor">Frequency Penalty</span>
        <SliderInput
            min={-2}
            max={2}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.frequencyPenalty}
        />
        <span class="text-textcolor">Presence Penalty</span>
        <SliderInput
            min={-2}
            max={2}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.presencePenalty}
        />
        <span class="text-textcolor">Mirostat LR</span>
        <SliderInput
            min={0}
            max={1}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.mirostat_lr}
        />
        <span class="text-textcolor">Mirostat Tau</span>
        <SliderInput
            min={0}
            max={6}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.mirostat_tau}
        />
        <span class="text-textcolor">Cfg Scale</span>
        <SliderInput
            min={1}
            max={3}
            step={0.01}
            marginBottom
            fixed={2}
            bind:value={editedPreset.NAISettings.cfg_scale}
        />
    {:else if modelInfo.format === LLMFormat.NovelList}
        <span class="text-textcolor first-handwritten-parameter">Top P</span>
        <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ainconfig.top_p} />
        <span class="text-textcolor">Reputation Penalty</span>
        <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ainconfig.rep_pen} />
        <span class="text-textcolor">Reputation Penalty Range</span>
        <SliderInput
            min={0}
            max={2048}
            step={1}
            marginBottom
            fixed={2}
            bind:value={editedPreset.ainconfig.rep_pen_range}
        />
        <span class="text-textcolor">Reputation Penalty Slope</span>
        <SliderInput
            min={0}
            max={10}
            step={0.1}
            marginBottom
            fixed={2}
            bind:value={editedPreset.ainconfig.rep_pen_slope}
        />
        <span class="text-textcolor">Top K</span>
        <SliderInput min={1} max={500} step={1} marginBottom fixed={2} bind:value={editedPreset.ainconfig.top_k} />
        <span class="text-textcolor">Top A</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ainconfig.top_a} />
        <span class="text-textcolor">Typical P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={editedPreset.ainconfig.typical_p} />
    {:else}
        <!-- Standard parameters now handled by SettingRenderer above -->
    {/if}

    {#if (settings.providers.reverseProxyOobaMode && modelInfo.id === "reverse_proxy") || modelInfo.id === "ooba"}
        <!-- An unticked field keeps its value for the next tick, which must not reach another preset. -->
        {#key editedPreset.id}
            <OobaSettings instructionMode={modelInfo.id === "ooba"} />
        {/key}
    {/if}

    <div
        class="mt-6 flex flex-col border-t border-darkborderc pt-4"
        data-prompt-cache-section
        data-settings-section="prompt.cache"
    >
        <h3 class="text-lg font-semibold text-textcolor">{language.promptCacheSection.title}</h3>
        <div
            class="mt-2 flex flex-col gap-1.5 rounded-md border border-darkborderc bg-bgcolor/40 p-3 text-xs text-textcolor2"
            data-dynamic-slot-status
        >
            <span>
                {!presetHasTemplate
                    ? language.promptCacheSection.statusNoTemplate
                    : presetHasDynamicSlot
                      ? language.promptCacheSection.statusHasSlot
                      : language.promptCacheSection.statusNoSlot}
            </span>
            {#if presetDynamicBeforeMemory}
                <span class="text-warning-500" data-dynamic-slot-before-memory>
                    {language.promptCacheSection.statusBeforeMemory}
                </span>
            {/if}
            {#if presetDynamicBeforeChat}
                <span class="text-textcolor2" data-dynamic-slot-before-chat>
                    {language.promptCacheSection.statusBeforeChat}
                </span>
            {/if}
            {#if presetPreferenceMismatch === "missing"}
                <span class="text-warning-500" data-dynamic-slot-mismatch="missing">
                    {language.promptCacheSection.statusMismatchMissing}
                </span>
            {:else if presetPreferenceMismatch === "unexpected"}
                <span class="text-warning-500" data-dynamic-slot-mismatch="unexpected">
                    {language.promptCacheSection.statusMismatchUnexpected}
                </span>
            {/if}
            <div class="mt-1 flex flex-wrap items-center gap-2">
                {#if presetCanAutoInsertDynamic}
                    <span data-add-dynamic-slot>
                        <Button size="sm" styled="outlined" onclick={addDynamicSlotToPreset}>
                            {language.promptCacheSection.addDynamicSlot}
                        </Button>
                    </span>
                {/if}
                <span data-open-memory-dynamic-setting>
                    <Button size="sm" styled="outlined" onclick={openPreferDynamicSlotSetting}>
                        {language.promptCacheSection.openMemorySetting}
                    </Button>
                </span>
            </div>
        </div>

        <div class="mt-4 flex items-center" data-ignore-dynamic-slot-preference>
            <Check
                name={language.promptCacheSection.ignorePreference}
                bind:check={() => ignoreDynamicSlotPreference, setIgnoreDynamicSlotPreference}
            />
        </div>
        <span class="mt-1 text-xs text-textcolor2">{language.promptCacheSection.ignorePreferenceHelp}</span>

        <label class="mt-4 text-textcolor" for="prompt-lore-cache-mode"
            >{language.loreCacheMode.label} <Help key="loreCacheMode" /></label
        >
        <SelectInput
            id="prompt-lore-cache-mode"
            bind:value={() => loreCacheMode, setLoreCacheMode}
            data-lore-cache-mode
        >
            <option value="">{language.loreCacheMode.off}</option>
            <option value="split">{language.loreCacheMode.split}</option>
            <option value="snapshot">{language.loreCacheMode.snapshot}</option>
        </SelectInput>
        {#if loreCacheMode !== "" && !loreCacheApplies(editedPreset.promptTemplate)}
            <span class="mt-1 text-xs text-textcolor2" data-lore-cache-no-effect>{language.loreCacheMode.noEffect}</span
            >
        {/if}

        <div class="mt-6 flex flex-col border-t border-darkborderc pt-4" data-prompt-cache-global>
            <span class="text-sm font-medium text-textcolor">{language.promptCacheSection.globalTitle}</span>
            <span class="mb-2 text-xs text-textcolor2">{language.promptCacheSection.globalDesc}</span>
            <SettingRenderer items={promptCacheGlobalItems} {modelInfo} />
        </div>
    </div>
{/if}

{#if submenu === 3 || submenu === -1}
    <Accordion styled name="Bias " help="bias">
        <table class="contain w-full max-w-full tabler">
            <tbody>
                <tr>
                    <th class="font-medium">Bias</th>
                    <th class="font-medium">{language.value}</th>
                    <th>
                        <button
                            class="font-medium cursor-pointer hover:text-green-500 w-full flex justify-center items-center"
                            onclick={() => {
                                let bia = editedPreset.bias;
                                bia.push(["", 0]);
                                editedPreset.bias = bia;
                            }}><PlusIcon /></button
                        >
                    </th>
                </tr>
                {#if editedPreset.bias.length === 0}
                    <tr>
                        <td colspan="3" class="text-textcolor2">{language.noBias}</td>
                    </tr>
                {/if}
                {#each editedPreset.bias as bias, i}
                    <tr>
                        <td class="font-medium truncate">
                            <TextInput bind:value={editedPreset.bias[i][0]} size="lg" fullwidth />
                        </td>
                        <td class="font-medium truncate">
                            <NumberInput
                                bind:value={
                                    () => editedPreset.bias[i][1],
                                    (weight) => {
                                        if (Number.isFinite(weight)) editedPreset.bias[i][1] = weight;
                                    }
                                }
                                max={100}
                                min={-101}
                                size="lg"
                                fullwidth
                            />
                        </td>
                        <td>
                            <button
                                class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full"
                                onclick={() => {
                                    let bia = editedPreset.bias;
                                    bia.splice(i, 1);
                                    editedPreset.bias = bia;
                                }}><TrashIcon /></button
                            >
                        </td>
                    </tr>
                {/each}
            </tbody>
        </table>
        <div class="text-textcolor2 mt-2 flex items-center gap-2">
            <button
                class="font-medium cursor-pointer hover:text-textcolor gap-2"
                onclick={() => {
                    const data = JSON.stringify(editedPreset.bias, null, 2);
                    downloadFile("bias.json", data);
                }}><DownloadIcon /></button
            >
            <button class="font-medium cursor-pointer hover:text-textcolor" onclick={importBias}
                ><HardDriveUploadIcon /></button
            >
        </div>
    </Accordion>

    <Accordion styled name={language.promptTemplate}>
        {#if editedPreset.promptTemplate}
            {#if submenu !== -1}
                <PromptSettings mode="inline" subMenu={1} />
            {/if}
        {:else}
            <Check
                check={false}
                name={language.usePromptTemplate}
                onChange={() => {
                    // The texts leave the page and the request with this tick, so the template starts with them.
                    editedPreset.promptTemplate = templateFromTexts(editedPreset, settings.providers.additionalPrompt);
                }}
            />
        {/if}
    </Accordion>

    <Accordion styled name={language.moduleIntergration} help="moduleIntergration">
        <TextAreaInput
            bind:value={editedPreset.moduleIntergration}
            popupEditorContext={editedPreset.id}
            fullwidth
            height={"32"}
            autocomplete="off"
        />
    </Accordion>

    <Accordion styled name={language.regexScript}>
        <RegexList bind:value={editedPreset.regex} popupEditorContext={editedPreset.id} buttons />
    </Accordion>

    <Accordion styled name={language.icon}>
        <div class="p-2 rounded-md border border-darkborderc flex flex-col items-center gap-2">
            <span>
                {language.preview}
            </span>
            <div class="flex items-center justify-center gap-2">
                {#if editedPresetRecord()?.image}
                    <img src={editedPresetRecord()?.image} alt="icon" class="w-6 h-6 rounded-md" decoding="async" />
                    <span class="text-textcolor2">{editedPresetRecord()?.name}</span>
                {:else}
                    <span class="text-textcolor2">{language.noImages}</span>
                {/if}
            </div>
        </div>
        <button
            class="mt-2 text-textcolor2 hover:text-textcolor focus-within:text-textcolor"
            onclick={async () => {
                // The selection can change while the file dialog is open: the image goes to this preset.
                const presetId = editedPreset.id;
                const sel = await selectSingleFile(["png", "jpg", "jpeg", "webp"]);
                if (!sel) {
                    return;
                }
                const canvas = document.createElement("canvas");
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    alertError(language.pngEncodingFailed);
                    return;
                }
                const img = new Image();
                //@ts-expect-error Uint8Array buffer type (ArrayBufferLike) is incompatible with BlobPart's ArrayBuffer
                const blob = new Blob([sel.data], { type: "image/png" });
                const url = URL.createObjectURL(blob);
                img.src = url;
                try {
                    await img.decode();
                } catch {
                    alertError(language.errors.noData);
                    return;
                } finally {
                    URL.revokeObjectURL(url);
                }
                canvas.width = 48;
                canvas.height = 48;
                ctx.drawImage(img, 0, 0, 48, 48);
                const data = canvas.toDataURL("image/jpeg", 0.7);
                const target = settings.presets.find((preset) => preset.id === presetId);
                if (target) {
                    target.image = data; //Since its small (max 2304 pixels), its okay to store it directly
                }
            }}
        >
            <UploadIcon />
        </button>
    </Accordion>

    <SettingsSections sections={promptSettingsSections} />
{/if}

{#if submenu === 2 || submenu === -1}
    {#if !editedPreset.promptTemplate}
        <span class="text-textcolor">{language.mainPrompt} <Help key="mainprompt" /></span>
        <TextAreaInput
            fullwidth
            autocomplete="off"
            height={"32"}
            bind:value={editedPreset.mainPrompt}
            popupEditorContext={editedPreset.id}
        ></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{mainPromptTokens} {language.tokens}</span>
        <span class="text-textcolor">{language.jailbreakPrompt} <Help key="jailbreak" /></span>
        <TextAreaInput
            fullwidth
            autocomplete="off"
            height={"32"}
            bind:value={editedPreset.jailbreak}
            popupEditorContext={editedPreset.id}
        ></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{jailbreakTokens} {language.tokens}</span>
        <span class="text-textcolor">{language.globalNote} <Help key="globalNote" /></span>
        <TextAreaInput
            fullwidth
            autocomplete="off"
            height={"32"}
            bind:value={editedPreset.globalNote}
            popupEditorContext={editedPreset.id}
        ></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{globalNoteTokens} {language.tokens}</span>
        <span class="text-textcolor mb-2 mt-4">{language.formatingOrder} <Help key="formatOrder" /></span>
        <DropList bind:list={editedPreset.formatingOrder} />
        <div class="flex items-center mt-4">
            <Check bind:check={editedPreset.promptPreprocess} name={language.promptPreprocess} />
        </div>
    {:else if submenu === 2}
        <PromptSettings mode="inline" />
    {/if}
{/if}

{#if editedPreset.promptTemplate && submenu === -1}
    <div class="mt-2">
        <Button onclick={goPromptTemplate} size="sm">{language.promptTemplate}</Button>
    </div>
{/if}

<style>
    /* A preceding field already supplies this gap through SettingRenderer. */
    :global([data-spacing-kind="row"]) + .first-handwritten-parameter {
        margin-top: 1rem;
    }
</style>
