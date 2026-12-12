<script lang="ts">
    import { chatHypaV3Preset, chatMemoryProfileId, legacyMemoryAlgorithm } from "../../../../shared/chatMemory.ts";
    import { chatMemorySettings, setChatMemoryPreset } from "src/ts/storage/chatMemory.svelte";
    import { chatEntry, currentChatRef, streamingEntry, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    // This page shows what the open chat runs with, so it reads the active family on purpose.
    import { activeMainProfile, settings, activePreset } from "src/ts/storage/settingsViews.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import { language } from "src/lang";
    import Help from "src/lib/Others/Help.svelte";
    import { selectSingleFile } from "src/ts/util";
    import { downloadFile } from "src/ts/globalApi.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SecretInput from "src/lib/UI/GUI/SecretInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { onMount, untrack } from "svelte";
    import { scrollToCredential, takeCredentialRequest } from "src/ts/setting/credentialLinks";
    import { tokenizePreset } from "src/ts/process/prompt";
    import { getModelInfoForMode, LLMFormat } from "src/ts/model/modellist";
    import { getCharToken, tokenScopeKey } from "src/ts/tokenizer";
    import { PlusIcon, PencilIcon, TrashIcon, DownloadIcon, HardDriveUploadIcon } from "@lucide/svelte";
    import { alertError, alertInput, alertConfirm, alertNormal } from "src/ts/alert";
    import { createHypaV3Preset } from "src/ts/process/memory/hypav3";
    import { resolveHypaV3Budget, type HypaV3BudgetReduction } from "../../../../shared/hypaV3Presets.ts";
    import { maxContextOverrideOf } from "../../../../shared/sections.ts";
    import {
        VOYAGE_CONTEXT_MODELS,
        VOYAGE_EMBEDDING_MODELS,
        isVoyageContextModel,
        isVoyageEmbeddingModel,
        type HypaV3Settings,
    } from "../../../../shared/memory.ts";
    import {
        storedStructuredMemorySettings,
        readScreeningList,
        defaultRelationshipStandingHardCap,
        resolveLaneTargets,
        STRUCTURED_MEMORY_ALGORITHM,
        STRUCTURED_MEMORY_CADENCES,
        STRUCTURED_MEMORY_HIGHLIGHT_KINDS,
        STRUCTURED_MEMORY_HIGHLIGHT_MODES,
        STRUCTURED_MEMORY_LANE_SPLITS,
        STRUCTURED_MEMORY_LIMITS,
        type StructuredMemoryCadence,
        type StructuredMemoryHighlightKind,
        type StructuredMemoryHighlightMode,
        type StructuredMemoryLaneSplit,
        type StructuredMemorySettings,
    } from "../../../../shared/structuredMemory.ts";
    import SettingRenderer from "../SettingRenderer.svelte";
    import SettingsSections from "../SettingsSections.svelte";
    import StructuredMemoryPrompts from "./StructuredMemoryPrompts.svelte";
    import { memorySettingsSections, memorySupaMemoryItems } from "src/ts/setting/memorySettingsData";

    /**
     * Handwritten memory providers, presets, and embedding model, with registry controls from
     * `src/ts/setting/memorySettingsData.ts`; owns `supaMemoryKey` and the HypaV3 budget controls.
     * The global algorithm selects settings for Legacy chats. HypaV3 and Structured Memory are always
     * available, with one shared preset picker, budget mode, and memory maximum. The open chat's
     * existing memory preset is edited in place; otherwise the page edits the Settings default.
     */

    // The open chat's card: the estimate counts what that chat sends (a pinned chat's snapshot).
    const currentCharacter = $derived(effectiveCharacter());
    const profiles = $derived(settings.modelProfiles ?? []);
    const connectionStages = ["patch", "compact", "chapter", "review"] as const;

    // Summarization (HypaV2's and SupaMemory's OpenAI 3.5 Instruct, `supaMemory.ts`/`hypav2.ts`) and
    // the OpenAI embedding models share `supaMemoryKey`, so it has one input, below the embedding
    // model, while either uses it. The Playground's embedding tool links here and shows it regardless.
    const summaryUsesOpenAI = $derived(
        !settings.memoryTranslateMedia.hanuraiEnable &&
            (settings.memoryTranslateMedia.hypav2 || !settings.memoryTranslateMedia.hypaV3) &&
            settings.memoryTranslateMedia.supaModelType === "instruct35",
    );
    const hasWebGPU = "gpu" in navigator && !!navigator.gpu;
    const localEmbeddings = [
        ["MiniLM", "MiniLM L6 v2"],
        ["nomic", "Nomic Embed Text v1.5"],
        ["bgeSmallEn", "BGE Small English"],
        ["bgem3", "BGE Medium 3"],
        ["multiMiniLM", "Multilingual MiniLM L12 v2"],
        ["bgeM3Ko", "BGE Medium 3 Korean"],
    ] as const;
    const embeddingUsesOpenAI = $derived(
        ["openai3small", "openai3large", "ada"].includes(settings.memoryTranslateMedia.hypaModel),
    );
    const embeddingUsesVoyage = $derived(
        isVoyageContextModel(settings.memoryTranslateMedia.hypaModel) ||
            isVoyageEmbeddingModel(settings.memoryTranslateMedia.hypaModel),
    );
    const revealMemoryKey = takeCredentialRequest("supaMemoryKey");
    onMount(() => {
        if (revealMemoryKey) void scrollToCredential("supaMemoryKey");
    });

    const openChatRef = $derived(currentChatRef());
    const openChat = $derived(openChatRef ? chatEntry(openChatRef) : undefined);
    // Return the stored record: the controls and effects edit its settings in place.
    const currentHypaV3 = $derived(
        chatHypaV3Preset(settings.hypaV3Presets.items, settings.hypaV3Presets.selectedId, openChat),
    );
    const chatOwnsPreset = $derived(
        openChatRef !== null && currentHypaV3 !== undefined && openChat?.memoryPresetId === currentHypaV3.id,
    );
    type PresetTarget = { kind: "chat"; ref: ChatRef } | { kind: "default" };
    function presetTarget(): PresetTarget {
        return chatOwnsPreset && openChatRef ? { kind: "chat", ref: { ...openChatRef } } : { kind: "default" };
    }
    function selectMemoryPreset(id: string, target: PresetTarget = presetTarget()) {
        if (target.kind === "chat") {
            if (chatEntry(target.ref)) setChatMemoryPreset(target.ref, id);
        } else {
            settings.hypaV3Presets.selectedId = id;
        }
    }

    $effect(() => {
        const settings = currentHypaV3?.settings;
        const currentValue = settings?.similarMemoryRatio;

        if (!currentValue) return;

        untrack(() => {
            const newValue = Math.min(currentValue, 1);

            settings.similarMemoryRatio = newValue;

            if (newValue + settings.recentMemoryRatio > 1) {
                settings.recentMemoryRatio = 1 - newValue;
            }
        });
    });

    $effect(() => {
        const settings = currentHypaV3?.settings;
        const currentValue = settings?.recentMemoryRatio;

        if (!currentValue) return;

        untrack(() => {
            const newValue = Math.min(currentValue, 1);

            settings.recentMemoryRatio = newValue;

            if (newValue + settings.similarMemoryRatio > 1) {
                settings.similarMemoryRatio = 1 - newValue;
            }
        });
    });

    // The open chat's memory connection on a plugin provider: the server calls it through the tab, and treats every
    // `pluginmodel:::` id so, even one whose plugin this tab has not registered.
    const memoryUsesPlugin = $derived.by(() => {
        try {
            const info = getModelInfoForMode("memory", undefined, chatMemoryProfileId(openChat));
            return info.format === LLMFormat.Plugin || info.id.startsWith("pluginmodel:::");
        } catch {
            // A gone model preset or named connection: the request refuses it.
            return false;
        }
    });

    // The size the server's prompt assembly uses: the prompt preset's override, else the main profile's.
    const hypaMaxContext = $derived(
        maxContextOverrideOf(activePreset as unknown as Record<string, unknown>) ?? activeMainProfile.maxContext,
    );
    const hypaMaxContextUsable = $derived(Number.isFinite(hypaMaxContext) && hypaMaxContext > 0);

    const activeStream = $derived(streamingEntry(openChatRef));

    function estimateTemplateTokens() {
        const template = activePreset.promptTemplate ?? [];
        // Idle estimates track CBS normally. Starting a stream alone need not recount static text.
        if (!untrack(() => activeStream)) return tokenizePreset(template);

        // Track the end of this stream, template edits and tokenizer changes. Sample CBS once
        // without subscribing to every streamed change to e.g. {{lastmessage}}.
        void activeStream;
        void tokenScopeKey();
        const items = $state.snapshot(template);
        return untrack(() => tokenizePreset(items));
    }

    /**
     * The room the max context leaves for the memory once the prompt template, the character, its lore
     * budget, and three replies are taken out, as a ratio of the max context.
     */
    async function estimateMaxMemoryRatio(): Promise<number> {
        const maxContext = hypaMaxContext;
        const promptTemplateToken = await estimateTemplateTokens();
        const char = currentCharacter;
        const charToken = char ? await getCharToken(char) : { persistant: 0, dynamic: 0 };
        const maxLoreToken = char?.loreSettings?.tokenBudget ?? settings.providers.loreBookToken;
        const maxResponse = activePreset.maxResponse;
        const requiredToken =
            promptTemplateToken + charToken.persistant + Math.min(charToken.dynamic, maxLoreToken) + maxResponse * 3;

        if (maxContext === 0) {
            return 0;
        }

        const maxMemoryRatio = Math.max((maxContext - requiredToken) / maxContext, 0);

        return parseFloat(maxMemoryRatio.toFixed(2));
    }

    const budgetFieldLabels = $derived({
        memory: language.hypaV3Settings.memoryBudgetTokensLabel,
        headroom: language.hypaV3Settings.lookaheadHeadroomTokensLabel,
        extra: language.hypaV3Settings.extraSummarizationTokensLabel,
    } satisfies Record<HypaV3BudgetReduction["field"], string>);

    // Token mode: the amounts the server reduces at the current max context, so a typed value that does
    // not fit is flagged at once.
    const budgetReduced = $derived(
        currentHypaV3?.settings.budgetMode === "tokens"
            ? resolveHypaV3Budget(currentHypaV3.settings, hypaMaxContext, activePreset.maxResponse).reduced
            : [],
    );

    /** A token amount as the preset stores it: an integer >= 0; an empty or invalid entry writes nothing. */
    function setTokenAmount(
        target: HypaV3Settings,
        key: "memoryBudgetTokens" | "lookaheadHeadroomTokens" | "extraSummarizationTokens",
        value: number | null | undefined,
    ) {
        if (typeof value === "number" && Number.isFinite(value)) {
            target[key] = Math.max(0, Math.floor(value));
        }
    }

    // Token amounts from the ratios at the current max context; the ratios stay, so switching back to
    // ratio mode restores them.
    function convertToTokens(target: HypaV3Settings) {
        if (!hypaMaxContextUsable) return;
        const maxContext = hypaMaxContext;
        target.memoryBudgetTokens = Math.floor(maxContext * target.memoryTokensRatio);
        target.lookaheadHeadroomTokens = Math.round(maxContext * target.lookaheadHeadroomRatio);
        target.extraSummarizationTokens = Math.round(maxContext * target.extraSummarizationRatio);
        target.budgetMode = "tokens";
    }
    // End HypaV3

    /** The optional lanes in spending order, which is the order of their rows and of the bar's parts. */
    const STRUCTURED_LANES = ["flow", "pages", "events", "evidence", "threads"] as const;
    type StructuredLane = (typeof STRUCTURED_LANES)[number];
    const LANE_COLORS = {
        flow: "bg-primary-500",
        pages: "bg-secondary-500",
        events: "bg-success-500",
        evidence: "bg-neutral-400",
        threads: "bg-primary-300",
    } satisfies Record<StructuredLane, string>;
    const laneTotal = (lanes: Record<StructuredLane, number>) =>
        STRUCTURED_LANES.reduce((sum, lane) => sum + lanes[lane], 0);

    /**
     * What the lanes divide: the memory maximum a send applies at the current max context, as the
     * server's `readBudget` resolves it in either budget mode. None while the max context is unusable.
     */
    const laneMaximum = $derived(
        currentHypaV3 && hypaMaxContextUsable
            ? resolveHypaV3Budget(currentHypaV3.settings, hypaMaxContext, activePreset.maxResponse).memoryTokens
            : undefined,
    );

    /**
     * A lane's resolved target in the unit its input does not show: tokens beside a share, a percent of
     * the maximum beside a count. Nothing without a maximum to resolve against.
     */
    function laneAmount(structured: StructuredMemorySettings, tokens: number): string {
        const text = language.structuredMemory.settings;
        if (laneMaximum === undefined) return "";
        if (structured.laneSplit !== "manual") return text.laneTokens(tokens.toLocaleString());
        return laneMaximum > 0 ? text.laneOfMaximum(Math.round((tokens / laneMaximum) * 100)) : "";
    }

    /**
     * How far the recent timeline's full lines reach: its resolved token target, where 0 leaves titles
     * only. Without a maximum a share cannot resolve, so it is shown as the stored percent.
     */
    function flowReach(structured: StructuredMemorySettings): { on: boolean; amount: string } {
        const text = language.structuredMemory.settings;
        if (structured.laneSplit !== "manual" && laneMaximum === undefined) {
            const percent = structured.laneShares.flow;
            return { on: percent > 0, amount: `${percent}%` };
        }
        const tokens = resolveLaneTargets(structured, laneMaximum ?? 0).flow;
        return { on: tokens > 0, amount: text.laneTokens(tokens.toLocaleString()) };
    }

    /**
     * Changes the preset's `structured`. A stored value can be partial or damaged, which every reader
     * fills field by field, so a change starts from that reading and stores it whole.
     */
    function setStructured(target: HypaV3Settings, change: (structured: StructuredMemorySettings) => void) {
        const structured = storedStructuredMemorySettings(target.structured);
        change(structured);
        target.structured = structured;
    }

    function setStructuredForPreset(change: (structured: StructuredMemorySettings) => void, presetId: string) {
        const target = settings.hypaV3Presets.items.find((entry) => entry.id === presetId)?.settings;
        if (target) setStructured(target, change);
    }

    type AdvancedWriterField =
        | "writerTemperature"
        | "createConfidence"
        | "pageCandidates"
        | "heldAutoPromote"
        | "patchBatchEvents"
        | "rebuildRecentTurns"
        | "rebuildOlderMaxTurns"
        | "rebuildOlderMaxTokens"
        | "relationshipStandingSoftChars";

    function updateAdvancedWriter(preset: HypaV3Settings, field: AdvancedWriterField, input: HTMLInputElement) {
        if (input.value.trim() === "") return;
        const value = input.valueAsNumber;
        if (!Number.isFinite(value)) return;
        const next = storedStructuredMemorySettings({ ...preset.structured, [field]: value });
        // Keep unfinished digits in the box until change, e.g. the 8 in an 8000-token limit.
        if (next[field] === value) preset.structured = next;
    }

    function commitAdvancedWriter(field: AdvancedWriterField, input: HTMLInputElement) {
        // Removing a focused box can fire change after the selected preset has switched.
        if (!currentHypaV3 || currentHypaV3.id !== input.dataset.presetId) return;
        const preset = currentHypaV3.settings;
        const value = input.valueAsNumber;
        const next = storedStructuredMemorySettings(
            Number.isFinite(value) ? { ...preset.structured, [field]: value } : preset.structured,
        );
        if (Number.isFinite(value)) preset.structured = next;
        input.value = String(next[field]);
    }

    /** A whole number as `storedStructuredMemorySettings` keeps it; an empty or invalid entry writes nothing. */
    function setStructuredCount(
        target: HypaV3Settings,
        value: number | null | undefined,
        min: number,
        write: (structured: StructuredMemorySettings, count: number) => void,
        max = Infinity,
    ) {
        if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
            setStructured(target, (structured) => write(structured, value));
        }
    }

    /** Ticks a highlight kind or not, keeping only kinds offered by the controls. */
    function setHighlightKind(target: HypaV3Settings, kind: StructuredMemoryHighlightKind, ticked: boolean) {
        setStructured(target, (structured) => {
            const others = structured.highlightKinds.filter(
                (entry) => entry !== kind && STRUCTURED_MEMORY_HIGHLIGHT_KINDS.includes(entry),
            );
            structured.highlightKinds = ticked ? [...others, kind] : others;
        });
    }

    const screeningKinds = ["refusal", "format"] as const;
    type ScreeningKind = (typeof screeningKinds)[number];
    type ScreeningDraft = { presetId: string; stored: string; value: string; exceeded: boolean };
    const screeningLimit = $derived(
        language.structuredMemory.settings.screeningLimit(
            STRUCTURED_MEMORY_LIMITS.screeningPhrasesPerList,
            STRUCTURED_MEMORY_LIMITS.screeningPhraseChars,
        ),
    );
    // Preserve blank lines and edits over the limit while the same preset still holds the saved list.
    let screeningDrafts = $state<Partial<Record<ScreeningKind, ScreeningDraft>>>({});

    function screeningField(structured: StructuredMemorySettings, kind: ScreeningKind) {
        const stored = structured.screening[kind].join("\n");
        const draft = screeningDrafts[kind];
        if (draft && draft.presetId === currentHypaV3?.id && draft.stored === stored) {
            return { value: draft.value, warning: draft.exceeded ? screeningLimit : "" };
        }
        const warning = readScreeningList(structured.screening[kind]).exceeded
            ? language.structuredMemory.settings.screeningStoredLimit(
                  STRUCTURED_MEMORY_LIMITS.screeningPhrasesPerList,
                  STRUCTURED_MEMORY_LIMITS.screeningPhraseChars,
              )
            : "";
        return { value: stored, warning };
    }

    function setScreening(
        target: HypaV3Settings,
        structured: StructuredMemorySettings,
        kind: ScreeningKind,
        value: string,
    ) {
        if (!currentHypaV3) return;
        const lines = value.split("\n").filter((line) => line.trim() !== "");
        const { phrases, exceeded } = readScreeningList(lines);
        const stored = (exceeded ? structured.screening[kind] : phrases).join("\n");
        screeningDrafts[kind] = { presetId: currentHypaV3.id, stored, value, exceeded };
        if (!exceeded) setStructured(target, (next) => (next.screening[kind] = phrases));
    }
    const memoryAlgorithm = $derived(legacyMemoryAlgorithm(chatMemorySettings()));
</script>

{#snippet presetPicker()}
    <span class="text-textcolor">{language.chatMemory.preset}</span>
    {#if chatOwnsPreset}
        <span class="mb-2 text-sm text-textcolor2" data-chat-memory-preset-note
            >{language.chatMemory.editingChatPreset}</span
        >
    {/if}
    <select
        class={"risu-select border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 text-md px-4 py-2 mb-1"}
        bind:value={() => currentHypaV3?.id, (value) => selectMemoryPreset(value)}
    >
        {#each settings.hypaV3Presets.items as preset (preset.id)}
            <option class="bg-darkbg appearance-none" value={preset.id}>{preset.name}</option>
        {/each}
    </select>

    <div class="flex items-center mb-8">
        <button
            class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
            onclick={() => {
                const newPreset = createHypaV3Preset("New Preset", { budgetMode: "tokens" });
                settings.hypaV3Presets.items.push(newPreset);
                selectMemoryPreset(newPreset.id);
            }}
        >
            <PlusIcon size={24} />
        </button>

        <button
            class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
            onclick={async () => {
                const presets = settings.hypaV3Presets.items;

                if (presets.length === 0) {
                    alertError("There must be least one preset.");
                    return;
                }

                if (!currentHypaV3) return;
                // The dialog awaits; a conflict reload may replace the list, so resolve by id after.
                const { id, name } = currentHypaV3;
                const newName = await alertInput(`Enter new name for ${name}`, [], name);

                if (!newName || newName.trim().length === 0) return;

                const preset = settings.hypaV3Presets.items.find((entry) => entry.id === id);
                if (preset) {
                    preset.name = newName;
                }
            }}
        >
            <PencilIcon size={24} />
        </button>

        <button
            class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
            onclick={async (e) => {
                if (settings.hypaV3Presets.items.length <= 1) {
                    alertError("There must be least one preset.");
                    return;
                }

                if (!currentHypaV3) return;
                const { id, name } = currentHypaV3;
                const confirmed = await alertConfirm(`${language.removeConfirm}${name}`);

                if (!confirmed) return;

                // Resolved again after the dialog: a conflict reload may have replaced the list.
                const presets = settings.hypaV3Presets.items;
                const index = presets.findIndex((entry) => entry.id === id);
                if (index === -1 || presets.length <= 1) return;
                presets.splice(index, 1);
                if (settings.hypaV3Presets.selectedId === id) {
                    settings.hypaV3Presets.selectedId = presets[0].id;
                }
            }}
        >
            <TrashIcon size={24} />
        </button>

        <div class="ml-2 mr-4 w-px h-full bg-darkborderc"></div>

        <button
            class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
            onclick={async () => {
                try {
                    const presets = settings.hypaV3Presets.items;

                    if (presets.length === 0) {
                        alertError("There must be least one preset.");
                        return;
                    }

                    const preset = currentHypaV3;
                    if (!preset) return;
                    const bytesExport = Buffer.from(
                        // The export format has no id; an import assigns a fresh one.
                        JSON.stringify({
                            type: "risu",
                            ver: 1,
                            data: { name: preset.name, settings: preset.settings },
                        }),
                        "utf-8",
                    );

                    await downloadFile(`hypaV3_export_${preset.name}.json`, bytesExport);
                    alertNormal(language.successExport);
                } catch (error) {
                    alertError(`${error}`);
                }
            }}
        >
            <DownloadIcon size={24} />
        </button>

        <button
            class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
            onclick={async () => {
                try {
                    const target = presetTarget();
                    const file = await selectSingleFile(["json"]);
                    if (!file) return;
                    const bytesImport = file.data;

                    if (!bytesImport) return;

                    const objImport = JSON.parse(Buffer.from(bytesImport).toString("utf-8"));

                    if (objImport.type !== "risu" || !objImport.data) return;

                    const screening = objImport.data.settings?.structured?.screening;
                    if (screeningKinds.some((kind) => readScreeningList(screening?.[kind]).exceeded)) {
                        alertError(screeningLimit);
                        return;
                    }

                    const newPreset = createHypaV3Preset(
                        objImport.data.name || "Imported Preset",
                        objImport.data.settings || {},
                    );
                    settings.hypaV3Presets.items.push(newPreset);
                    selectMemoryPreset(newPreset.id, target);

                    alertNormal(language.successImport);
                } catch (error) {
                    alertError(`${error}`);
                }
            }}
        >
            <HardDriveUploadIcon size={24} />
        </button>
    </div>
{/snippet}

{#snippet budgetModeControl(preset: HypaV3Settings)}
    <span class="text-textcolor">{language.hypaV3Settings.budgetModeLabel}</span>
    <SegmentedControl
        bind:value={
            () => preset.budgetMode,
            (value) => {
                preset.budgetMode = value === "tokens" ? "tokens" : "ratio";
            }
        }
        options={[
            { value: "ratio", label: language.hypaV3Settings.budgetModeRatio },
            { value: "tokens", label: language.hypaV3Settings.budgetModeTokens },
        ]}
        label={language.hypaV3Settings.budgetModeLabel}
        size="md"
    />
{/snippet}

{#snippet memoryMaximumControl(preset: HypaV3Settings)}
    {#if preset.budgetMode === "tokens"}
        <span class="text-textcolor"
            >{language.hypaV3Settings.memoryBudgetTokensLabel} <Help key="hypaV3MemoryBudgetTokens" /></span
        >
        <NumberInput
            marginBottom
            size="sm"
            min={0}
            bind:value={() => preset.memoryBudgetTokens, (value) => setTokenAmount(preset, "memoryBudgetTokens", value)}
        />
    {:else}
        {#await estimateMaxMemoryRatio() then maxMemoryRatio}
            <span class="text-textcolor">{language.hypaV3Settings.maxMemoryTokensRatioLabel}</span>
            <NumberInput marginBottom disabled size="sm" value={maxMemoryRatio} />
        {:catch error}
            <span class="mb-4 text-red-400">{language.hypaV3Settings.maxMemoryTokensRatioError}</span>
        {/await}
        <span class="text-textcolor"
            >{language.hypaV3Settings.memoryTokensRatioLabel} <Help key="hypaV3MemoryTokensRatio" /></span
        >
        <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={preset.memoryTokensRatio} />
    {/if}
{/snippet}

{#snippet budgetReducedNotes(reductions: readonly HypaV3BudgetReduction[])}
    {#if reductions.length > 0}
        {@const promptBudget = Math.max(0, hypaMaxContext - activePreset.maxResponse)}
        <div class="-mt-2 mb-4 flex flex-col gap-1">
            {#each reductions as reduction (reduction.field)}
                <span class="text-draculared text-xs" data-hypav3-budget-reduced={reduction.field}
                    >{budgetFieldLabels[reduction.field]}: {language.hypaV3Settings.budgetReducedWarning(
                        hypaMaxContext.toLocaleString(),
                        promptBudget.toLocaleString(),
                        reduction.applied.toLocaleString(),
                    )}</span
                >
            {/each}
        </div>
    {/if}
{/snippet}

{#snippet structuredCount(
    preset: HypaV3Settings,
    label: string,
    min: number,
    read: (structured: StructuredMemorySettings) => number,
    write: (structured: StructuredMemorySettings, count: number) => void,
    max?: number,
    help?: string,
)}
    <span class="text-textcolor">{label}</span>
    <NumberInput
        marginBottom={help === undefined}
        size="sm"
        {min}
        {max}
        bind:value={
            () => read(storedStructuredMemorySettings(preset.structured)),
            (value) => setStructuredCount(preset, value, min, write, max)
        }
    />
    {#if help !== undefined}
        <span class="mt-1 mb-4 text-xs text-textcolor2">{help}</span>
    {/if}
{/snippet}

{#snippet sectionTitle(id: string, title: string, first = false)}
    <h3
        class={["mb-3 text-lg font-semibold text-textcolor", !first && "mt-2 border-t border-darkborderc pt-4"]}
        data-structured-memory-section={id}
    >
        {title}
    </h3>
{/snippet}

{#snippet advancedWriterInput(
    preset: HypaV3Settings,
    structured: StructuredMemorySettings,
    field: AdvancedWriterField,
    label: string,
    min: number,
    max: number,
    step: number,
    help?: string,
)}
    {@const id = `structured-memory-${field}`}
    <div class="flex flex-col items-start gap-1">
        <label for={id} class="text-textcolor">{label}</label>
        <!-- Discard unfinished input even when both presets have the same stored value. -->
        {#key currentHypaV3?.id}
            <input
                {id}
                class="w-28 rounded-md border border-darkborderc bg-transparent px-2 py-1 text-textcolor focus:border-borderc"
                type="number"
                {min}
                {max}
                {step}
                value={structured[field]}
                data-preset-id={currentHypaV3?.id}
                aria-describedby={help ? `${id}-help` : undefined}
                oninput={({ currentTarget }) => updateAdvancedWriter(preset, field, currentTarget)}
                onchange={({ currentTarget }) => commitAdvancedWriter(field, currentTarget)}
            />
        {/key}
        {#if help}
            <p id={`${id}-help`} class="text-xs text-textcolor2">{help}</p>
        {/if}
    </div>
{/snippet}

{#snippet laneBudget(preset: HypaV3Settings, structured: StructuredMemorySettings)}
    {@const text = language.structuredMemory.settings}
    {@const manual = structured.laneSplit === "manual"}
    {@const targets = resolveLaneTargets(structured, laneMaximum ?? 0)}
    {@const scale = Math.max(laneMaximum ?? 0, laneTotal(targets))}
    {#if laneMaximum !== undefined && scale > 0}
        <div
            class="mb-3 flex h-3 w-full shrink-0 gap-px overflow-hidden rounded-sm bg-darkbutton"
            aria-hidden="true"
            data-structured-memory-lane-bar
        >
            {#each STRUCTURED_LANES as lane (lane)}
                <div
                    class="shrink-0 {LANE_COLORS[lane]}"
                    data-structured-memory-lane-part={lane}
                    style:width="{(targets[lane] / scale) * 100}%"
                ></div>
            {/each}
        </div>
    {/if}
    <!-- Keyed by the split, so an entry the other unit refused does not stay in the box. -->
    {#key manual}
        {#each STRUCTURED_LANES as lane (lane)}
            {@const value = manual ? structured.laneTargets[lane] : structured.laneShares[lane]}
            <div
                class="mb-3 grid grid-cols-[auto_minmax(0,1fr)_4rem_auto] items-center gap-x-2 gap-y-1"
                data-structured-memory-lane={lane}
            >
                <span class="h-2.5 w-2.5 rounded-xs {LANE_COLORS[lane]}" aria-hidden="true"></span>
                <span class="text-textcolor">{manual ? text[`${lane}Target`] : text[`${lane}Share`]}</span>
                <NumberInput
                    size="sm"
                    className="w-16"
                    min={0}
                    max={manual ? undefined : 100}
                    bind:value={
                        () => (manual ? structured.laneTargets[lane] : structured.laneShares[lane]),
                        (value) =>
                            setStructuredCount(
                                preset,
                                value,
                                0,
                                (next, count) =>
                                    manual ? (next.laneTargets[lane] = count) : (next.laneShares[lane] = count),
                                manual ? undefined : 100,
                            )
                    }
                />
                {#if value === 0}
                    <span
                        class="rounded bg-darkbutton px-1.5 py-0.5 text-right text-xs text-textcolor2"
                        data-structured-memory-lane-status={lane}
                        >{lane === "flow" ? text.laneStatusTitlesOnly : text.laneStatusOff}</span
                    >
                {:else}
                    <span
                        class="min-w-14 text-right text-xs text-textcolor2 tabular-nums"
                        data-structured-memory-lane-amount>{laneAmount(structured, targets[lane])}</span
                    >
                {/if}
                <span class="col-span-3 col-start-2 text-xs text-textcolor2">{text.laneHelp[lane]}</span>
            </div>
        {/each}
    {/key}
{/snippet}

{#snippet recentTimeline(structured: StructuredMemorySettings)}
    {@const text = language.structuredMemory.settings.timeline}
    {@const flow = flowReach(structured)}
    <div class="mb-1 grid grid-cols-3 gap-2" data-structured-memory-timeline>
        <div
            class="rounded-md border border-dashed border-darkborderc px-3 py-2"
            data-structured-memory-timeline-part="window"
        >
            <div class="text-sm text-textcolor">{text.window}</div>
            <div class="text-xs text-textcolor2">{text.windowValue(structured.windowTurns)}</div>
        </div>
        <div class="rounded-md border border-darkborderc px-3 py-2" data-structured-memory-timeline-part="full">
            <div class="text-sm text-textcolor">{text.full}</div>
            <div class="text-xs text-textcolor2">{flow.on ? text.fullValue(flow.amount) : text.fullOff}</div>
            {#if flow.on && structured.flowKeyLineEvents > 0}
                <div class="text-xs text-textcolor2">{text.keyLines(structured.flowKeyLineEvents)}</div>
            {/if}
        </div>
        <div class="rounded-md border border-darkborderc px-3 py-2" data-structured-memory-timeline-part="titles">
            <div class="text-sm text-textcolor">{text.titles}</div>
            <div class="text-xs text-textcolor2">
                {structured.flowEvents > 0 ? text.titlesValue(structured.flowEvents) : text.off}
            </div>
        </div>
    </div>
    <span class="mb-4 text-xs text-textcolor2">{text.caption}</span>
{/snippet}

<h2 class="mb-2 text-2xl font-bold mt-2">{language.memorySettings}</h2>

<span class="text-textcolor mt-4">{language.chatMemory.legacyAlgorithm}</span>
<span class="mb-2 text-xs text-textcolor2">{language.chatMemory.legacyAlgorithmHelp}</span>

<SelectInput
    className="mb-4"
    value={memoryAlgorithm === "hypaMemoryV2"
        ? "hypaV2"
        : memoryAlgorithm === "hypaMemoryV3"
          ? "hypaV3"
          : memoryAlgorithm}
    onchange={(v) => {
        //@ts-expect-error 'value' doesn't exist on EventTarget, but target is HTMLSelectElement here
        const value = v.target.value;
        if (value === STRUCTURED_MEMORY_ALGORITHM) {
            settings.ui.memoryAlgorithmType = STRUCTURED_MEMORY_ALGORITHM;
            settings.memoryTranslateMedia.supaModelType = "none";
            settings.memoryTranslateMedia.hypav2 = false;
            settings.memoryTranslateMedia.hanuraiEnable = false;
            settings.memoryTranslateMedia.hypaV3 = false;
        } else if (value === "supaMemory") {
            settings.memoryTranslateMedia.supaModelType = "distilbart";
            settings.ui.memoryAlgorithmType = "supaMemory";
            settings.memoryTranslateMedia.hypav2 = false;
            settings.memoryTranslateMedia.hanuraiEnable = false;
            settings.memoryTranslateMedia.hypaV3 = false;
        } else if (value === "hanuraiMemory") {
            settings.memoryTranslateMedia.supaModelType = "none";
            settings.ui.memoryAlgorithmType = "hanuraiMemory";
            settings.memoryTranslateMedia.hypav2 = false;
            settings.memoryTranslateMedia.hanuraiEnable = true;
            settings.memoryTranslateMedia.hypaV3 = false;
        } else if (value === "hypaV2") {
            settings.memoryTranslateMedia.supaModelType = "distilbart";
            settings.ui.memoryAlgorithmType = "hypaMemoryV2";
            settings.memoryTranslateMedia.hypav2 = true;
            settings.memoryTranslateMedia.hanuraiEnable = false;
            settings.memoryTranslateMedia.hypaV3 = false;
        } else if (value === "hypaV3") {
            settings.ui.memoryAlgorithmType = "hypaMemoryV3";
            settings.memoryTranslateMedia.supaModelType = "none";
            settings.memoryTranslateMedia.hanuraiEnable = false;
            settings.memoryTranslateMedia.hypav2 = false;
            settings.memoryTranslateMedia.hypaV3 = true;
        } else {
            settings.memoryTranslateMedia.supaModelType = "none";
            settings.ui.memoryAlgorithmType = "none";
            settings.memoryTranslateMedia.hypav2 = false;
            settings.memoryTranslateMedia.hanuraiEnable = false;
            settings.memoryTranslateMedia.hypaV3 = false;
        }
    }}
>
    <OptionInput value="none">None</OptionInput>
    <OptionInput value="supaMemory">{language.SuperMemory}</OptionInput>
    <OptionInput value="hypaV2">{language.HypaMemory} V2</OptionInput>
    <OptionInput value="hanuraiMemory">{language.hanuraiMemory}</OptionInput>
    <OptionInput value="hypaV3">{language.HypaMemory} V3</OptionInput>
    <OptionInput value={STRUCTURED_MEMORY_ALGORITHM}>{language.structuredMemory.name}</OptionInput>
</SelectInput>

{#if memoryAlgorithm === "hanuraiMemory"}
    <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{language.hanuraiDesc}</span>
    <span>Chunk Size</span>
    <NumberInput size="sm" marginBottom bind:value={settings.memoryTranslateMedia.hanuraiTokens} min={100} />
    <div class="flex mb-4">
        <Check bind:check={settings.memoryTranslateMedia.hanuraiSplit} name="Text Spliting" />
    </div>
{:else if memoryAlgorithm === "hypaMemoryV2"}
    <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{language.hypaV2Desc}</span>
    <span class="text-textcolor mt-4">{language.SuperMemory} {language.model}</span>
    <SelectInput className="mt-2 mb-2" bind:value={settings.memoryTranslateMedia.supaModelType}>
        <OptionInput value="distilbart">distilbart-cnn-6-6 (Free/Local)</OptionInput>
        <OptionInput value="instruct35">OpenAI 3.5 Turbo Instruct</OptionInput>
        <OptionInput value="subModel">{language.submodel}</OptionInput>
    </SelectInput>
    {#if settings.memoryTranslateMedia.supaModelType === "instruct35"}
        <span class="mb-2 text-xs text-textcolor2">{language.supaMemoryKeyBelow}</span>
    {/if}
    <span class="text-textcolor">{language.summarizationPrompt} <Help key="summarizationPrompt" /></span>
    <TextAreaInput
        size="sm"
        bind:value={settings.memoryTranslateMedia.supaMemoryPrompt}
        placeholder="Leave it blank to use default"
    />
    <span class="text-textcolor">{language.hypaChunkSize}</span>
    <NumberInput size="sm" marginBottom bind:value={settings.memoryTranslateMedia.hypaChunkSize} min={100} />
    <span class="text-textcolor">{language.hypaAllocatedTokens}</span>
    <NumberInput size="sm" marginBottom bind:value={settings.memoryTranslateMedia.hypaAllocatedTokens} min={100} />
{:else if memoryAlgorithm === "supaMemory"}
    <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{language.supaDesc}</span>
    <span class="text-textcolor mt-4">{language.SuperMemory} {language.model}</span>
    <SelectInput className="mt-2 mb-2" bind:value={settings.memoryTranslateMedia.supaModelType}>
        <OptionInput value="distilbart">distilbart-cnn-6-6 (Free/Local)</OptionInput>
        <OptionInput value="instruct35">OpenAI 3.5 Turbo Instruct</OptionInput>
        <OptionInput value="subModel">{language.submodel}</OptionInput>
    </SelectInput>
    {#if settings.memoryTranslateMedia.supaModelType === "instruct35"}
        <span class="mb-2 text-xs text-textcolor2">{language.supaMemoryKeyBelow}</span>
    {/if}
    <span class="text-textcolor">{language.maxSupaChunkSize}</span>
    <NumberInput size="sm" marginBottom bind:value={settings.memoryTranslateMedia.maxSupaChunkSize} min={100} />
    {#if settings.memoryTranslateMedia.supaModelType !== "none"}
        <span class="text-textcolor">{language.SuperMemory} Prompt</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={settings.memoryTranslateMedia.supaMemoryPrompt}
            placeholder="Leave it blank to use default"
        />
    {/if}
    <div class="flex mb-4">
        <Check
            bind:check={settings.memoryTranslateMedia.hypaMemory}
            name={language.enable + " " + language.HypaMemory}
        />
    </div>
    <SettingRenderer items={memorySupaMemoryItems} />
{/if}
<h3 class="mb-2 mt-6 text-xl font-bold">{language.chatMemory.sharedPreset}</h3>
<span class="mb-4 text-xs text-textcolor2">{language.chatMemory.sharedPresetHelp}</span>
{@render presetPicker()}
{#if currentHypaV3?.settings}
    <h4 class="mb-2 text-lg font-semibold">{language.chatMemory.sharedBudget}</h4>
    {@render budgetModeControl(currentHypaV3.settings)}
    {@render memoryMaximumControl(currentHypaV3.settings)}
    {@render budgetReducedNotes(budgetReduced.filter(({ field }) => field === "memory"))}
{/if}

<h3 class="mb-2 mt-6 text-xl font-bold">{language.structuredMemory.name}</h3>
<span class="max-w-full mb-6 text-sm text-wrap wrap-break-word text-textcolor2" data-structured-memory-description
    >{language.structuredMemory.settings.description}</span
>

{#if currentHypaV3?.settings}
    {@const text = language.structuredMemory.settings}
    {@const preset = currentHypaV3.settings}
    {@const structured = storedStructuredMemorySettings(preset.structured)}
    {@const autoHardCap = defaultRelationshipStandingHardCap(structured.relationshipStandingSoftChars)}

    {@render sectionTitle("recording", text.sections.recording, true)}
    <span class="text-textcolor">{text.language}</span>
    <TextInput
        marginBottom
        size="sm"
        placeholder={text.languagePlaceholder}
        bind:value={() => structured.language, (value) => setStructured(preset, (next) => (next.language = value))}
    />
    <span class="text-textcolor">{text.cadence}</span>
    <SelectInput
        className="mb-4"
        value={structured.cadence}
        onchange={({ currentTarget }) =>
            setStructured(preset, (next) => (next.cadence = currentTarget.value as StructuredMemoryCadence))}
    >
        {#each STRUCTURED_MEMORY_CADENCES as cadence (cadence)}
            <OptionInput value={cadence}>{text.cadences[cadence]}</OptionInput>
        {/each}
    </SelectInput>
    {#if structured.cadence === "everyK"}
        {@render structuredCount(
            preset,
            text.cadenceTurns,
            1,
            (read) => read.cadenceTurns,
            (next, count) => (next.cadenceTurns = count),
        )}
    {:else if structured.cadence === "tokens" && preset.budgetMode === "tokens"}
        {@render structuredCount(
            preset,
            text.cadenceTokens,
            1,
            (read) => read.cadenceTokens,
            (next, count) => (next.cadenceTokens = count),
        )}
    {:else if structured.cadence === "tokens"}
        <span class="text-textcolor">{text.cadenceRatio}</span>
        <SliderInput
            marginBottom
            min={0.01}
            max={0.99}
            step={0.01}
            fixed={2}
            bind:value={
                () => structured.cadenceRatio, (value) => setStructured(preset, (next) => (next.cadenceRatio = value))
            }
        />
    {/if}
    <details class="mb-4 rounded-md border border-darkborderc p-3" data-structured-memory-advanced-writer>
        <summary class="cursor-pointer font-semibold text-textcolor">{text.advancedWriter.title}</summary>
        <div class="mt-3 grid gap-4">
            {@render advancedWriterInput(
                preset,
                structured,
                "writerTemperature",
                text.advancedWriter.writerTemperature,
                0,
                STRUCTURED_MEMORY_LIMITS.writerTemperatureMax,
                0.05,
            )}
            {#if structured.writerTemperature > 0}
                <div
                    class="rounded-md border border-warning-500/60 bg-warning-500/10 p-3 text-sm text-textcolor"
                    data-structured-memory-temperature-warning="active"
                >
                    <p class="font-semibold">{text.advancedWriter.warning}</p>
                    <p class="mt-1">{text.advancedWriter.writerTemperatureWarning}</p>
                </div>
            {:else}
                <p class="text-xs text-textcolor2" data-structured-memory-temperature-warning="idle">
                    {text.advancedWriter.writerTemperatureWarning}
                </p>
            {/if}
            {@render advancedWriterInput(
                preset,
                structured,
                "createConfidence",
                text.advancedWriter.createConfidence,
                0,
                1,
                0.05,
                text.advancedWriter.createConfidenceHelp,
            )}
            {@render advancedWriterInput(
                preset,
                structured,
                "pageCandidates",
                text.advancedWriter.pageCandidates,
                STRUCTURED_MEMORY_LIMITS.pageCandidatesMin,
                STRUCTURED_MEMORY_LIMITS.pageCandidatesMax,
                1,
                text.advancedWriter.pageCandidatesHelp,
            )}
            {@render advancedWriterInput(
                preset,
                structured,
                "heldAutoPromote",
                text.advancedWriter.heldAutoPromote,
                0,
                STRUCTURED_MEMORY_LIMITS.heldAutoPromoteMax,
                1,
                text.advancedWriter.heldAutoPromoteHelp,
            )}
            {@render advancedWriterInput(
                preset,
                structured,
                "patchBatchEvents",
                text.advancedWriter.patchBatchEvents,
                1,
                10,
                1,
                text.advancedWriter.patchBatchEventsHelp,
            )}
            <div class="flex flex-col items-start gap-1" data-structured-memory-patch-flush-important>
                <Check
                    name={text.advancedWriter.patchFlushImportant}
                    bind:check={
                        () => structured.patchFlushImportant,
                        (value) => setStructured(preset, (next) => (next.patchFlushImportant = value))
                    }
                />
                <p class="text-xs text-textcolor2">
                    {text.advancedWriter.patchFlushImportantHelp(STRUCTURED_MEMORY_LIMITS.importantEventGrade)}
                </p>
            </div>
            <div class="flex flex-col items-start gap-1">
                <Check
                    name={text.advancedWriter.rebuildCompactOlder}
                    bind:check={
                        () => structured.rebuildCompactOlder,
                        (value) => setStructured(preset, (next) => (next.rebuildCompactOlder = value))
                    }
                />
                <p class="text-xs text-textcolor2">{text.advancedWriter.rebuildCompactOlderHelp}</p>
            </div>
            {#if structured.rebuildCompactOlder}
                {@render advancedWriterInput(
                    preset,
                    structured,
                    "rebuildRecentTurns",
                    text.advancedWriter.rebuildRecentTurns,
                    STRUCTURED_MEMORY_LIMITS.rebuildRecentTurnsMin,
                    STRUCTURED_MEMORY_LIMITS.rebuildRecentTurnsMax,
                    1,
                    text.advancedWriter.rebuildRecentTurnsHelp,
                )}
                {@render advancedWriterInput(
                    preset,
                    structured,
                    "rebuildOlderMaxTurns",
                    text.advancedWriter.rebuildOlderMaxTurns,
                    STRUCTURED_MEMORY_LIMITS.rebuildOlderMaxTurnsMin,
                    STRUCTURED_MEMORY_LIMITS.rebuildOlderMaxTurnsMax,
                    1,
                    text.advancedWriter.rebuildOlderMaxTurnsHelp,
                )}
                {@render advancedWriterInput(
                    preset,
                    structured,
                    "rebuildOlderMaxTokens",
                    text.advancedWriter.rebuildOlderMaxTokens,
                    STRUCTURED_MEMORY_LIMITS.rebuildOlderMaxTokensMin,
                    STRUCTURED_MEMORY_LIMITS.rebuildOlderMaxTokensMax,
                    1,
                    text.advancedWriter.rebuildOlderMaxTokensHelp,
                )}
            {/if}
            {@render advancedWriterInput(
                preset,
                structured,
                "relationshipStandingSoftChars",
                text.advancedWriter.relationshipStandingSoftChars,
                STRUCTURED_MEMORY_LIMITS.relationshipStandingSoftMin,
                STRUCTURED_MEMORY_LIMITS.relationshipStandingSoftMax,
                10,
                text.advancedWriter.relationshipStandingSoftCharsHelp,
            )}
            <div class="flex flex-col items-start gap-1">
                <label for="structured-memory-relationshipStandingHardChars" class="text-textcolor"
                    >{text.advancedWriter.relationshipStandingHardChars}</label
                >
                <input
                    id="structured-memory-relationshipStandingHardChars"
                    class="w-28 rounded-md border border-darkborderc bg-transparent px-2 py-1 text-textcolor focus:border-borderc"
                    type="number"
                    min={structured.relationshipStandingSoftChars}
                    max={STRUCTURED_MEMORY_LIMITS.relationshipStandingHardMax}
                    step={10}
                    value={structured.relationshipStandingHardChars ?? ""}
                    placeholder={String(autoHardCap)}
                    data-structured-memory-relationship-hard-cap
                    aria-describedby="structured-memory-relationshipStandingHardChars-help"
                    oninput={({ currentTarget }) => {
                        if (currentTarget.value.trim() === "") {
                            preset.structured = storedStructuredMemorySettings({
                                ...preset.structured,
                                relationshipStandingHardChars: null,
                            });
                        } else if (
                            Number.isInteger(currentTarget.valueAsNumber) &&
                            currentTarget.valueAsNumber >= structured.relationshipStandingSoftChars &&
                            currentTarget.valueAsNumber <= STRUCTURED_MEMORY_LIMITS.relationshipStandingHardMax
                        ) {
                            preset.structured = storedStructuredMemorySettings({
                                ...preset.structured,
                                relationshipStandingHardChars: currentTarget.valueAsNumber,
                            });
                        }
                    }}
                    onchange={({ currentTarget }) => {
                        if (currentTarget.value.trim() === "") {
                            preset.structured = storedStructuredMemorySettings({
                                ...preset.structured,
                                relationshipStandingHardChars: null,
                            });
                            currentTarget.value = "";
                        } else if (Number.isFinite(currentTarget.valueAsNumber)) {
                            const clamped = Math.max(
                                structured.relationshipStandingSoftChars,
                                Math.min(
                                    STRUCTURED_MEMORY_LIMITS.relationshipStandingHardMax,
                                    Math.round(currentTarget.valueAsNumber),
                                ),
                            );
                            const next = storedStructuredMemorySettings({
                                ...preset.structured,
                                relationshipStandingHardChars: clamped,
                            });
                            preset.structured = next;
                            currentTarget.value =
                                next.relationshipStandingHardChars === null
                                    ? ""
                                    : String(next.relationshipStandingHardChars);
                        } else {
                            currentTarget.value =
                                structured.relationshipStandingHardChars === null
                                    ? ""
                                    : String(structured.relationshipStandingHardChars);
                        }
                    }}
                />
                <p id="structured-memory-relationshipStandingHardChars-help" class="text-xs text-textcolor2">
                    {text.advancedWriter.relationshipStandingHardCharsHelp(autoHardCap)}
                </p>
            </div>
        </div>
    </details>
    <details class="mb-4 min-w-0 rounded-md border border-darkborderc p-3" data-structured-memory-stage-profiles>
        <summary class="cursor-pointer font-semibold text-textcolor">{text.stageProfiles.title}</summary>
        <div class="mt-3 grid gap-4">
            <p class="text-xs text-textcolor2">{text.stageProfiles.help}</p>
            {#each connectionStages as stage (stage)}
                {@const id = `structured-memory-stage-${stage}`}
                {@const profileId = structured.stageProfiles[stage]}
                {@const isDeleted = profileId !== "" && !profiles.some((profile) => profile.id === profileId)}
                <div class="flex min-w-0 flex-col gap-1">
                    <label for={id} class="text-textcolor">{text.stageProfiles.stages[stage]}</label>
                    <SelectInput
                        {id}
                        size="sm"
                        className="w-full min-w-0 max-w-full"
                        value={profileId === "" ? "" : `profile:${profileId}`}
                        onchange={({ currentTarget }) =>
                            setStructured(preset, (next) => {
                                next.stageProfiles[stage] = currentTarget.value.slice("profile:".length);
                            })}
                    >
                        <OptionInput value="">{text.stageProfiles.defaultConnection}</OptionInput>
                        {#if isDeleted}
                            <OptionInput value={`profile:${profileId}`}
                                >{text.stageProfiles.deletedConnection(profileId)}</OptionInput
                            >
                        {/if}
                        {#each profiles as profile (profile.id)}
                            <OptionInput value={`profile:${profile.id}`}>{profile.name}</OptionInput>
                        {/each}
                    </SelectInput>
                    {#if isDeleted}
                        <p class="text-xs text-draculared" data-structured-memory-stage-deleted={stage}>
                            {text.stageProfiles.deletedWarning}
                        </p>
                    {/if}
                </div>
            {/each}
        </div>
    </details>
    {@render sectionTitle("budget", text.sections.budget)}
    <span class="text-textcolor">{text.laneSplit}</span>
    <SelectInput
        className="mb-2"
        value={structured.laneSplit}
        onchange={({ currentTarget }) =>
            setStructured(preset, (next) => (next.laneSplit = currentTarget.value as StructuredMemoryLaneSplit))}
    >
        {#each STRUCTURED_MEMORY_LANE_SPLITS as split (split)}
            <OptionInput value={split}>{text.laneSplits[split]}</OptionInput>
        {/each}
    </SelectInput>
    {#if laneMaximum !== undefined}
        <span class="mb-3 text-xs text-textcolor2" data-structured-memory-lane-maximum
            >{text.laneMaximum(laneMaximum.toLocaleString())}</span
        >
    {/if}
    {@render laneBudget(preset, structured)}
    <div class="mb-4 flex flex-col gap-1">
        {#if structured.laneSplit !== "manual"}
            {@const total = laneTotal(structured.laneShares)}
            <span
                class={total > 100 ? "text-xs font-medium text-warning-500" : "text-xs text-textcolor2"}
                data-structured-memory-lane-shares
                data-structured-memory-lane-shares-over={total > 100 ? "true" : undefined}
                >{total > 100 ? text.laneSharesOver(total) : text.laneSharesTotal(total)}</span
            >
        {/if}
        <span class="text-xs text-textcolor2" data-structured-memory-lane-carryover>{text.laneCarryoverHelp}</span>
    </div>
    {@render structuredCount(
        preset,
        text.requiredCap,
        1,
        (read) => read.requiredCap,
        (next, count) => (next.requiredCap = count),
        undefined,
        text.requiredCapHelp,
    )}
    {@render sectionTitle("recent", text.sections.recent)}
    {@render recentTimeline(structured)}
    {@render structuredCount(
        preset,
        text.windowTurns,
        1,
        (read) => read.windowTurns,
        (next, count) => (next.windowTurns = count),
        undefined,
        text.windowTurnsHelp,
    )}
    {@render structuredCount(
        preset,
        text.flowKeyLineEvents,
        0,
        (read) => read.flowKeyLineEvents,
        (next, count) => (next.flowKeyLineEvents = count),
        undefined,
        text.flowKeyLineEventsHelp,
    )}
    {@render structuredCount(
        preset,
        text.flowEvents,
        0,
        (read) => read.flowEvents,
        (next, count) => (next.flowEvents = count),
        undefined,
        text.flowEventsHelp,
    )}
    {@render sectionTitle("prompts", text.sections.prompts)}
    <span class="text-textcolor">{text.instructions}</span>
    <div class="mb-2">
        <TextAreaInput
            size="sm"
            placeholder={text.instructionsPlaceholder}
            popupEditorContext={currentHypaV3?.id}
            bind:value={
                () => structured.instructions, (value) => setStructured(preset, (next) => (next.instructions = value))
            }
        />
    </div>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-instructions-help>{text.instructionsHelp}</span>
    <div class="mb-2 flex items-center" data-structured-memory-key-line-guidance>
        <Check
            name={text.keyLineGuidance}
            bind:check={
                () => structured.keyLineGuidance,
                (value) => setStructured(preset, (next) => (next.keyLineGuidance = value))
            }
        />
    </div>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-key-line-guidance-help
        >{text.keyLineGuidanceHelp}</span
    >
    <div class="mb-2 flex items-center" data-structured-memory-omit-user-messages>
        <Check
            name={text.omitUserMessages}
            bind:check={
                () => structured.omitUserMessages,
                (value) => setStructured(preset, (next) => (next.omitUserMessages = value))
            }
        />
    </div>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-omit-user-messages-help
        >{text.omitUserMessagesHelp}</span
    >
    {#each screeningKinds as kind}
        {@const field = screeningField(structured, kind)}
        <span class="text-textcolor">{kind === "refusal" ? text.screeningRefusal : text.screeningFormat}</span>
        <div class="mb-2" data-structured-memory-screening={kind}>
            <TextAreaInput
                size="sm"
                placeholder={text.screeningPlaceholder}
                popupEditorContext={currentHypaV3?.id}
                bind:value={() => field.value, (value) => setScreening(preset, structured, kind, value)}
            />
            {#if field.warning}
                <span role="alert" class="text-xs text-warning-500">{field.warning}</span>
            {/if}
        </div>
    {/each}
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-screening-help>{text.screeningHelp}</span>
    <StructuredMemoryPrompts {structured} presetId={currentHypaV3.id} setStructured={setStructuredForPreset} />
    {@render sectionTitle("display", text.sections.display)}
    <div class="mb-2 flex items-center" data-structured-memory-volatile-before-last-user>
        <Check
            name={text.volatileBeforeLastUser}
            bind:check={
                () => structured.volatileBeforeLastUser,
                (value) => setStructured(preset, (next) => (next.volatileBeforeLastUser = value))
            }
        />
    </div>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-volatile-before-last-user-help
        >{text.volatileBeforeLastUserHelp}</span
    >
    <span class="text-textcolor">{text.highlightMode}</span>
    <SelectInput
        className="mb-2"
        value={structured.highlightMode}
        onchange={({ currentTarget }) =>
            setStructured(
                preset,
                (next) => (next.highlightMode = currentTarget.value as StructuredMemoryHighlightMode),
            )}
    >
        {#each STRUCTURED_MEMORY_HIGHLIGHT_MODES as mode (mode)}
            <OptionInput value={mode}>{language.structuredMemory.highlightModes[mode]}</OptionInput>
        {/each}
    </SelectInput>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-highlight-help>{text.highlightHelp}</span>
    {#if structured.highlightMode === "important"}
        {#each STRUCTURED_MEMORY_HIGHLIGHT_KINDS as kind (kind)}
            <div class="mb-2 flex items-center">
                <Check
                    name={text.highlightKinds[kind]}
                    bind:check={
                        () => structured.highlightKinds.includes(kind), (value) => setHighlightKind(preset, kind, value)
                    }
                />
            </div>
        {/each}
        {#if structured.highlightKinds.includes("change")}
            {@render structuredCount(
                preset,
                text.highlightChangeGrade,
                0,
                (read) => read.highlightChangeGrade,
                (next, count) => (next.highlightChangeGrade = count),
                STRUCTURED_MEMORY_LIMITS.gradeMax,
            )}
        {/if}
    {/if}
    {@render structuredCount(
        preset,
        text.eventsPerGroup,
        STRUCTURED_MEMORY_LIMITS.eventsPerGroupMin,
        (read) => read.eventsPerGroup,
        (next, count) => (next.eventsPerGroup = count),
        STRUCTURED_MEMORY_LIMITS.eventsPerGroupMax,
        text.eventsPerGroupHelp,
    )}
    {@render structuredCount(
        preset,
        text.threadReminderTurns,
        0,
        (read) => read.threadReminderTurns,
        (next, count) => (next.threadReminderTurns = count),
        STRUCTURED_MEMORY_LIMITS.threadReminderTurnsMax,
        text.threadReminderTurnsHelp,
    )}
    <div class="mb-2 flex items-center" data-structured-memory-chapter-auto>
        <Check
            name={text.chapterAuto}
            bind:check={
                () => structured.chapterAuto, (value) => setStructured(preset, (next) => (next.chapterAuto = value))
            }
        />
    </div>
    <span class="mb-4 text-xs text-textcolor2" data-structured-memory-chapter-auto-help>{text.chapterAutoHelp}</span>
{/if}

<div class="mb-8"></div>
<h3 class="mb-2 mt-6 text-xl font-bold">{language.chatMemory.hypaV3}</h3>
<span class="max-w-full mb-6 text-xs text-wrap wrap-break-word text-textcolor2"
    >{language.hypaV3Settings.descriptionLabel}</span
>

{#if currentHypaV3?.settings}
    {@const settings = currentHypaV3.settings}
    {@const localSummarization = settings.summarizationModel !== "subModel"}

    <span class="text-textcolor">{language.SuperMemory} {language.model}</span>
    <SelectInput className="mb-4" bind:value={settings.summarizationModel}>
        <OptionInput value="subModel">{language.submodel}</OptionInput>
        {#if "gpu" in navigator}
            <OptionInput value="Qwen3-1.7B-q4f32_1-MLC">Qwen3 1.7B (GPU)</OptionInput>
            <OptionInput value="Qwen3-4B-q4f32_1-MLC">Qwen3 4B (GPU)</OptionInput>
            <OptionInput value="Qwen3-8B-q4f32_1-MLC">Qwen3 8B (GPU)</OptionInput>
        {/if}
    </SelectInput>
    {#if localSummarization}
        <span class="text-draculared text-xs mb-2">{language.hypaV3Settings.localSummarizationWarning}</span>
    {:else}
        {#if memoryUsesPlugin}
            <span class="text-draculared text-xs mb-2">{language.hypaV3Settings.pluginMemoryModelWarning}</span>
        {/if}
        <span class="text-textcolor2 text-xs mb-4">{language.hypaV3Settings.requestTriggerNote}</span>
    {/if}
    <span class="text-textcolor">{language.summarizationPrompt} <Help key="summarizationPrompt" /></span>
    <div class="mb-4">
        <TextAreaInput
            size="sm"
            placeholder={language.hypaV3Settings.supaMemoryPromptPlaceHolder}
            bind:value={settings.summarizationPrompt}
            popupEditorContext={currentHypaV3?.id}
        />
    </div>
    <span class="text-textcolor">{language.reSummarizationPrompt} <Help key="reSummarizationPrompt" /></span>
    <div class="mb-4">
        <TextAreaInput
            size="sm"
            placeholder={language.hypaV3Settings.supaMemoryPromptPlaceHolder}
            bind:value={settings.reSummarizationPrompt}
            popupEditorContext={currentHypaV3?.id}
        />
    </div>
    {#if settings.budgetMode === "tokens"}
        <span class="text-textcolor"
            >{language.hypaV3Settings.lookaheadHeadroomTokensLabel}
            <Help key="hypaV3LookaheadHeadroomTokens" /></span
        >
        <NumberInput
            marginBottom
            size="sm"
            min={0}
            bind:value={
                () => settings.lookaheadHeadroomTokens,
                (value) => setTokenAmount(settings, "lookaheadHeadroomTokens", value)
            }
        />
        <span class="text-textcolor"
            >{language.hypaV3Settings.extraSummarizationTokensLabel}
            <Help key="hypaV3ExtraSummarizationTokens" /></span
        >
        <NumberInput
            marginBottom
            size="sm"
            min={0}
            bind:value={
                () => settings.extraSummarizationTokens,
                (value) => setTokenAmount(settings, "extraSummarizationTokens", value)
            }
        />
        {@render budgetReducedNotes(budgetReduced.filter(({ field }) => field !== "memory"))}
    {:else}
        <span class="text-textcolor"
            >{language.hypaV3Settings.extraSummarizationRatioLabel}
            <Help key="hypaV3ExtraSummarizationRatio" /></span
        >
        <SliderInput
            marginBottom
            min={0}
            max={1 - settings.memoryTokensRatio}
            step={0.01}
            fixed={2}
            bind:value={settings.extraSummarizationRatio}
        />
        <span class="text-textcolor"
            >{language.hypaV3Settings.lookaheadHeadroomRatioLabel}
            <Help key="hypaV3LookaheadHeadroomRatio" /></span
        >
        <SliderInput
            marginBottom
            min={0}
            max={0.99}
            step={0.01}
            fixed={2}
            bind:value={settings.lookaheadHeadroomRatio}
        />
        {#if hypaMaxContextUsable}
            <button
                type="button"
                class="mb-4 self-start text-left text-sm text-textcolor2 underline hover:text-textcolor cursor-pointer"
                data-hypav3-convert-to-tokens
                onclick={() => convertToTokens(settings)}
                >{language.hypaV3Settings.convertToTokens(hypaMaxContext.toLocaleString())}</button
            >
        {/if}
    {/if}
    <span class="text-textcolor"
        >{language.hypaV3Settings.maxChatsPerSummaryLabel} <Help key="hypaV3MaxChatsPerSummary" /></span
    >
    <NumberInput marginBottom size="sm" min={1} bind:value={settings.maxChatsPerSummary} />
    <span class="text-textcolor">{language.hypaV3Settings.queryChatCountLabel} <Help key="hypaV3QueryChatCount" /></span
    >
    <NumberInput marginBottom size="sm" min={1} max={20} bind:value={settings.queryChatCount} />
    <span class="text-textcolor"
        >{language.hypaV3Settings.gapConfirmTokensLabel} <Help key="hypaV3GapConfirmTokens" /></span
    >
    <NumberInput marginBottom size="sm" min={0} disabled={localSummarization} bind:value={settings.gapConfirmTokens} />
    <span class="text-textcolor"
        >{language.hypaV3Settings.summaryChunkSeparatorLabel}
        <Help key="hypaV3SummaryChunkSeparator" /></span
    >
    <TextInput marginBottom size="sm" bind:value={settings.summaryChunkSeparator} />
    <span class="text-textcolor"
        >{language.hypaV3Settings.recentMemoryRatioLabel} <Help key="hypaV3RecentMemoryRatio" /></span
    >
    <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={settings.recentMemoryRatio} />
    <span class="text-textcolor"
        >{language.hypaV3Settings.similarMemoryRatioLabel} <Help key="hypaV3SimilarMemoryRatio" /></span
    >
    <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={settings.similarMemoryRatio} />
    <span class="text-textcolor"
        >{language.hypaV3Settings.randomMemoryRatioLabel} <Help key="hypaV3RandomMemoryRatio" /></span
    >
    <NumberInput
        marginBottom
        disabled
        size="sm"
        value={parseFloat((1 - settings.recentMemoryRatio - settings.similarMemoryRatio).toFixed(2))}
    />
    <div class="mb-2 flex items-center">
        <Check
            name={language.hypaV3Settings.preserveOrphanedMemoryLabel}
            bind:check={settings.preserveOrphanedMemory}
        />
        <Help key="hypaV3PreserveOrphanedMemory" />
    </div>
    <div class="mb-2 flex items-center">
        <Check
            name={language.hypaV3Settings.applyRegexScriptWhenRerollingLabel}
            bind:check={settings.processRegexScript}
        />
        <Help key="hypaV3ProcessRegexScript" />
    </div>
    <div class="mb-2 flex items-center">
        <Check
            name={language.hypaV3Settings.doNotSummarizeUserMessageLabel}
            bind:check={settings.doNotSummarizeUserMessage}
        />
        <Help key="hypaV3DoNotSummarizeUserMessage" />
    </div>
    <Accordion name="Advanced Settings" styled>
        <div class="mb-2 flex items-center">
            <Check name="Use Experimental Implementation" bind:check={settings.useExperimentalImpl} />
            <Help key="hypaV3UseExperimentalImpl" />
        </div>
        <div class="mb-2 flex items-center">
            <Check name="Always Toggle On" bind:check={settings.alwaysToggleOn} />
            <Help key="hypaV3AlwaysToggleOn" />
        </div>
        {#if settings.useExperimentalImpl}
            <span class="text-textcolor"
                >Summarization Requests Per Minute <Help key="hypaV3SummarizationRequestsPerMinute" /></span
            >
            <NumberInput marginBottom size="sm" min={1} bind:value={settings.summarizationRequestsPerMinute} />
            <span class="text-textcolor"
                >Summarization Max Concurrent <Help key="hypaV3SummarizationMaxConcurrent" /></span
            >
            <NumberInput marginBottom size="sm" min={1} max={10} bind:value={settings.summarizationMaxConcurrent} />
            <span class="text-textcolor"
                >Embedding Requests Per Minute <Help key="hypaV3EmbeddingRequestsPerMinute" /></span
            >
            <NumberInput marginBottom size="sm" min={1} bind:value={settings.embeddingRequestsPerMinute} />
            <span class="text-textcolor">Embedding Max Concurrent <Help key="hypaV3EmbeddingMaxConcurrent" /></span>
            <NumberInput marginBottom size="sm" min={1} max={10} bind:value={settings.embeddingMaxConcurrent} />
        {:else}
            <div class="mb-2 flex items-center">
                <Check
                    name={language.hypaV3Settings.enableSimilarityCorrectionLabel}
                    disabled={localSummarization}
                    bind:check={
                        () => !localSummarization && settings.enableSimilarityCorrection,
                        (value) => (settings.enableSimilarityCorrection = value)
                    }
                />
                <Help key="hypaV3EnableSimilarityCorrection" />
            </div>
        {/if}
    </Accordion>
{/if}

<div class="mb-8"></div>

<span class="text-textcolor">{language.embedding} <Help key="embedding" /></span>
<SelectInput className="mb-4" bind:value={settings.memoryTranslateMedia.hypaModel}>
    {#each localEmbeddings as [id, name] (id)}
        {@const value = `${id}GPU`}
        {#if hasWebGPU}
            <OptionInput {value}>{name} (GPU)</OptionInput>
        {:else if settings.memoryTranslateMedia.hypaModel === value}
            <OptionInput {value} disabled>{name} (GPU, {language.embeddingCpuFallback})</OptionInput>
        {/if}
    {/each}
    {#each localEmbeddings as [id, name] (id)}
        <OptionInput value={id}>{name} (CPU)</OptionInput>
    {/each}
    <OptionInput value="openai3small">OpenAI text-embedding-3-small</OptionInput>
    <OptionInput value="openai3large">OpenAI text-embedding-3-large</OptionInput>
    <OptionInput value="ada">OpenAI Ada</OptionInput>
    {#each Object.entries(VOYAGE_EMBEDDING_MODELS) as [value, model] (value)}
        <OptionInput {value}>{model.name}</OptionInput>
    {/each}
    {#each Object.entries(VOYAGE_CONTEXT_MODELS) as [value, model] (value)}
        <OptionInput {value}>{model.name}</OptionInput>
    {/each}
    <OptionInput value="custom">Custom (OpenAI-compatible)</OptionInput>
</SelectInput>

{#if summaryUsesOpenAI || embeddingUsesOpenAI || revealMemoryKey}
    <div class="flex flex-col" data-credential="supaMemoryKey">
        <span class="text-textcolor">{language.supaMemoryKeyShared}</span>
        <SecretInput path={{ kind: "flat", field: "supaMemoryKey" }} marginBottom />
    </div>
{/if}

{#if settings.memoryTranslateMedia.hypaModel === "custom"}
    <span class="text-textcolor">URL</span>
    <TextInput size="sm" marginBottom bind:value={settings.secrets.hypaCustomSettings.url} />
    <span class="text-textcolor">Key/Password</span>
    <SecretInput size="sm" marginBottom kind="secrets" path={{ kind: "nested", field: "hypaCustomSettings" }} />
    <span class="text-textcolor">Request Model</span>
    <TextInput size="sm" marginBottom bind:value={settings.secrets.hypaCustomSettings.model} />
{/if}

{#if embeddingUsesVoyage}
    <span class="text-textcolor">Voyage API Key</span>
    <SecretInput size="sm" marginBottom kind="secrets" path={{ kind: "flat", field: "voyageApiKey" }} />
{/if}

<SettingsSections sections={memorySettingsSections} />
