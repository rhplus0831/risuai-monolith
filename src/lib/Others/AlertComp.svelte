<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    const requestLogsPopupScreen = lazyComponent(() => import("./RequestLogs/RequestLogsPopup.svelte"));
    const upstreamImportReportScreen = lazyComponent(() => import("../Setting/Pages/UpstreamImportReport.svelte"));
    const moduleChatMenuScreen = lazyComponent(() => import("../Setting/Pages/Module/ModuleChatMenu.svelte"));
    import { tick } from "svelte";
    import { alertLayerZIndex, topEscapeOwner, canRestoreLayerFocus } from "src/ts/gui/dialogLayers";
    import { alertStore } from "src/ts/stores.svelte";

    // AlertComp unmounts between queued dialogs, so their original focus survives at module scope.
    let dialogFocus: { previous: HTMLElement; panel: HTMLDivElement } | null = null;

    async function restoreDialogFocus() {
        do {
            await alertStore.idle();
            await tick();
        } while (alertStore.hasDialogs());

        const saved = dialogFocus;
        dialogFocus = null;
        const active = document.activeElement;
        if (
            saved &&
            canRestoreLayerFocus(saved.previous) &&
            (!active || active === document.body || saved.panel.contains(active))
        ) {
            saved.previous.focus();
        }
    }
</script>

<script lang="ts">
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { registerAlertLayer } from "src/ts/alertQueue";
    import { openPromptInspector } from "src/ts/promptInspector.svelte";
    import { parseContextReport, type ContextReport } from "../../../shared/contextReport.ts";
    import { formatUsd } from "../../../shared/llm/pricing.ts";
    import { cacheHitRate, isMessageTokenUsage, type MessageTokenUsage } from "../../../shared/llm/usage.ts";
    import {
        activeChatList,
        chatInstallVersion,
        chatWindow,
        findChat,
        isChatGenerating,
        loadChats,
        pinChats,
        setChatMeta,
    } from "src/ts/storage/chatStore.svelte";
    import { memoryEditorWriteFence } from "src/ts/storage/chatFieldDraft.svelte";
    import { greetingText } from "../../../shared/greetings.ts";
    import { onDestroy, untrack } from "svelte";
    import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { alertRequestLogs, type alertData } from "../../ts/alert";
    import { jobDebugInfo } from "../../ts/diagnostics/jobDebugInfo";

    import { ParseMarkdown } from "../../ts/parser/parser.svelte";
    import { ChevronRightIcon } from "@lucide/svelte";
    import { isCharacterHasAssets } from "src/ts/characterCards";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { aiLawApplies, openURL } from "src/ts/globalApi.svelte";
    import { REALM_PRIVACY_URL, REALM_TERMS_URL } from "src/ts/realmTerms";
    import Button from "../UI/GUI/Button.svelte";
    import { XIcon, CopyIcon, CheckIcon } from "@lucide/svelte";
    import AlertToast from "./AlertToast.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import { language } from "src/lang";
    import { tokenize } from "src/ts/tokenizer";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
    import { getChatBranches } from "src/ts/gui/branches";
    import { getDetailedOSLabel, getFallbackOSLabel, getRisuEnvironmentLabel } from "src/ts/platform";
    import versionData from "../../../version.json";
    import { buildId } from "src/ts/buildInfo";

    /**
     * Renders the alert slot from `src/ts/stores.svelte.ts`. A UI dismissal must answer
     * the shown dialog so its waiting caller settles. Render branches outside the first
     * guard must also be excluded from that guard.
     *
     * Dialog keyboard handling belongs to `src/ts/hotkey.ts`: handled Escape answers
     * ""; eligible Enter shortcuts answer ask/normal/error or the alert input's value.
     * Focused buttons retain gated native activation. The hotkey handler can return
     * early for other text-entry targets.
     *
     * Answer this error before opening request history. Trace translation results and
     * failures from `src/ts/sourcemap.ts` are ignored after the alert changes or this
     * component is destroyed, so a later error cannot inherit an earlier result.
     */

    const currentCharacter = $derived(selectedCharacter());
    const hypaV2Ref = $derived($alertStore.type === "hypaV2" ? $alertStore.chatRef : undefined);
    const hypaV2Data = $derived(hypaV2Ref ? findChat(hypaV2Ref)?.hypaV2Data : undefined);
    const hypaV2Fence = $derived(hypaV2Ref ? memoryEditorWriteFence(hypaV2Ref) : null);
    /** A `requestdata` dialog's own generation info and message, captured when it was opened. */
    const requestInfo = $derived($alertStore.type === "requestdata" ? $alertStore.generationInfo : undefined);
    const requestMessage = $derived(requestInfo?.message);
    const requestContext = $derived(requestInfo ? parseContextReport(requestInfo.genInfo.context) : null);
    const requestUsage = $derived<MessageTokenUsage | null>(
        requestInfo && isMessageTokenUsage(requestInfo.genInfo.usage) ? requestInfo.genInfo.usage : null,
    );

    function formatLongTermPlacement(context: ContextReport): string | null {
        if (context.memory?.kind !== "structuredMemory") return null;
        const pi = language.promptInspector;
        const placement = context.memory.placement;
        if (!placement || placement.action === "unknown") return pi.diagUnavailable;
        switch (placement.action) {
            case "initial":
                return pi.longTermInitial;
            case "reused":
                return placement.staged ? pi.longTermReusedStaged : pi.longTermReused;
            case "rebuilt":
                return placement.reason ? pi.longTermRebuiltReasons[placement.reason] : pi.diagUnavailable;
            case "none":
                return pi.longTermNone;
            case "unsplit":
                return pi.longTermUnsplit;
        }
    }

    function formatDynamicDiagnostics(context: ContextReport): string | null {
        const pi = language.promptInspector;
        if (context.memory?.kind === "structuredMemory") {
            const placement = context.memory.placement;
            if (placement?.action === "unsplit") return pi.dynamicNotUsed;
            const parts: string[] = [];
            if (placement?.midTermIncluded === true) {
                parts.push(pi.dynamicMidTermIncluded);
            } else if (placement?.midTermIncluded === false) {
                parts.push(pi.dynamicMidTermAbsent);
            }
            if (context.memory.dynamic !== undefined) {
                parts.push(pi.dynamicMemoryTokens(context.memory.dynamic.toLocaleString()));
            } else if (parts.length > 0) {
                parts.push(pi.dynamicMemoryUnknown);
            }
            return parts.length > 0 ? parts.join(" · ") : pi.diagUnavailable;
        }
        if (context.lore.cache) {
            return pi.dynamicLoreTokens(context.lore.cache.tail.toLocaleString());
        }
        return null;
    }

    function formatLorebookDiagnostics(context: ContextReport): string {
        const pi = language.promptInspector;
        const cache = context.lore.cache;
        if (!cache) return pi.loreCacheOff;
        if (cache.mode === "split") return pi.loreCacheSplit;
        if (!cache.reason) return pi.loreSnapshotReused;
        return pi.loreSnapshotReasons[cache.reason];
    }

    function formatProviderCacheDiagnostics(usage: MessageTokenUsage | null): string {
        const pi = language.promptInspector;
        if (!usage) return pi.diagUnavailable;
        return pi.providerCacheSummary(
            usage.inputTokens.toLocaleString(),
            usage.cacheReadTokens.toLocaleString(),
            usage.cacheWriteTokens !== undefined ? usage.cacheWriteTokens.toLocaleString() : undefined,
        );
    }
    /** The alert shown now, for closes that must close only this one (a later write after an await). */
    const shown = $derived($alertStore);
    const shownHandle = $derived.by(() => {
        $alertStore;
        return alertStore.visibleHandle();
    });
    const alertZIndex = $derived.by(() => {
        $alertStore;
        return alertLayerZIndex();
    });
    let showDetails = $state(false);
    let translatedStackTrace = $state("");
    let stackTraceTranslationFailed = $state(false);
    let isTranslating = $state(false);
    let traceRun = 0;
    onDestroy(() => {
        traceRun += 1;
    });
    let osLabel = $state(getFallbackOSLabel());
    const displayedStackTrace = $derived(translatedStackTrace || $alertStore.stackTrace || "");
    const risuVersion = versionData.version;
    const risuEnvironment = getRisuEnvironmentLabel();
    const userAgent = typeof navigator === "undefined" ? "Unknown" : navigator.userAgent || "Unknown";
    const stackTraceCodeBlock = $derived.by(() => {
        const lines = [
            `Risu version: ${risuVersion}`,
            `Risu build: ${buildId}`,
            `OS: ${osLabel}`,
            `User-Agent: ${userAgent}`,
            `Risu environment: ${risuEnvironment}`,
        ];

        if (stackTraceTranslationFailed) {
            lines.push(language.stackTraceTranslationFailed);
        } else if (isTranslating) {
            lines.push(language.translating);
        }

        if (displayedStackTrace) {
            lines.push("", displayedStackTrace);
        }

        return lines.join("\n");
    });

    let dialogPanel = $state<HTMLDivElement | null>(null);
    let focusedAlert: alertData | null = null;
    let input = $state("");
    let cardExportType = $state("");
    let cardExportType2 = $state("charxJpeg");
    let cardLicense = $state("");
    let generationInfoMenuIndex = $state(0);
    let branchHover: null | {
        x: number;
        y: number;
        content: string;
    } = $state(null);
    let copiedKey: string | null = $state(null);

    $effect(() => {
        void loadDetailedOSLabel();
    });

    function selectContents(data: alertData) {
        if (data.selection) return data.selection;
        // A direct store write may supply only a legacy message.
        const prefix = "__DISPLAY__";
        const hasDisplay = data.msg.startsWith(prefix);
        const options = (hasDisplay ? data.msg.slice(prefix.length) : data.msg).split("||");
        return { display: hasDisplay ? options.shift() : undefined, options };
    }

    function cancelCardExport() {
        alertStore.answer(JSON.stringify({ type: "cancel", type2: cardExportType2 }));
    }

    async function copyToClipboard(text: string, key: string) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            // fallback
            const textarea = document.createElement("textarea");
            textarea.value = text;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand("copy");
            document.body.removeChild(textarea);
        }
        copiedKey = key;
        setTimeout(() => {
            if (copiedKey === key) copiedKey = null;
        }, 1500);
    }

    async function loadDetailedOSLabel() {
        try {
            osLabel = await getDetailedOSLabel();
        } catch (error) {
            console.warn("Failed to load detailed OS information:", error);
        }
    }

    $effect.pre(() => {
        traceRun += 1;
        showDetails = false;
        translatedStackTrace = "";
        stackTraceTranslationFailed = false;
        isTranslating = false;
        if ($alertStore.type !== "input") {
            input = "";
        }
        if ($alertStore.type !== "branches") {
            branchHover = null;
        }
        if ($alertStore.type !== "cardexport") {
            cardExportType = "";
            cardExportType2 = "charxJpeg";
            cardLicense = "";
        }
    });

    $effect(() => {
        const alert = shown;
        const panel = dialogPanel;
        if (
            topEscapeOwner() === "popupEditor" ||
            !panel ||
            !alertStore.dialogVisible() ||
            alert.type === "wait" ||
            alert.type === "progress" ||
            alert === focusedAlert
        ) {
            return;
        }
        focusedAlert = alert;

        if (dialogFocus) {
            dialogFocus.panel = panel;
        }
        const active = document.activeElement;
        if (panel.contains(active)) {
            return;
        }
        if (!dialogFocus && active instanceof HTMLElement && !active.closest("[data-alert-dialog]")) {
            dialogFocus = { previous: active, panel };
            void restoreDialogFocus();
        }
        const target = alert.type === "input" ? panel.querySelector<HTMLInputElement>("#alert-input") : panel;
        target?.focus();
    });

    const branchCharacter = $derived($alertStore.type === "branches" ? ($alertStore.chaId ?? null) : null);
    const branchEntries = $derived(branchCharacter === null ? [] : activeChatList(branchCharacter));
    const branchesReady = $derived.by(() => {
        const chaId = branchCharacter;
        if (chaId === null) return false;
        return branchEntries.every(({ id }) => {
            const ref = { chaId, chatId: id };
            const window = chatWindow(ref);
            return !!findChat(ref) && !window?.hasOlder && !window?.hasNewer;
        });
    });

    $effect(() => {
        if (branchCharacter !== null) return pinChats(branchCharacter);
    });
    $effect(() => {
        const chaId = branchCharacter;
        if (chaId !== null && !branchesReady) {
            untrack(() => void loadChats(chaId).catch(console.error));
        }
    });

    const branches = $derived.by(() => {
        const chaId = branchCharacter;
        if (chaId === null || !branchesReady) return [];
        // Follow greeting edits and stored installs without rebuilding the tree on every stream chunk.
        // Each chat's greeting is its own card's (`effectiveCharacter`): a snapshot that arrives rebuilds the tree.
        for (const { id, fmIndex } of branchEntries) {
            chatInstallVersion({ chaId, chatId: id });
            const character = effectiveCharacter({ chaId, chatId: id });
            if (character) greetingText(character, fmIndex);
        }
        return untrack(() => getChatBranches(chaId));
    });

    /** The text of a branch node: the message at its depth in the chat it was first seen in. */
    function branchText(chatId: string, y: number): string {
        return branchCharacter === null
            ? ""
            : (findChat({ chaId: branchCharacter, chatId })?.message[y - 1]?.data ?? "");
    }

    function toggleErrorDetails() {
        showDetails = !showDetails;
        if (showDetails) void loadTranslatedTrace();
    }

    async function loadTranslatedTrace() {
        if (isTranslating || translatedStackTrace || stackTraceTranslationFailed || !$alertStore.stackTrace) return;
        const run = ++traceRun;
        const stackTrace = $alertStore.stackTrace;
        isTranslating = true;
        try {
            const { translateStackTrace } = await import("../../ts/sourcemap");
            if (run !== traceRun) return;
            const result = await translateStackTrace(stackTrace);
            if (run !== traceRun) return;
            if (result.didTranslate) {
                translatedStackTrace = result.stackTrace;
            } else {
                stackTraceTranslationFailed = true;
            }
        } catch (e) {
            if (run === traceRun) {
                console.error("Failed to translate stack trace:", e);
                stackTraceTranslationFailed = true;
            }
        } finally {
            if (run === traceRun) isTranslating = false;
        }
    }

    /** Edits one chunk in the dialog's captured chat, saving the whole memory data through the chat module. */
    function setHypaV2ChunkText(list: "chunks" | "mainChunks", index: number, text: string) {
        const ref = hypaV2Ref;
        const data = ref ? findChat(ref)?.hypaV2Data : undefined;
        if (!ref || !data?.[list]?.[index] || memoryEditorWriteFence(ref)) {
            return;
        }
        // setChatMeta snapshots the write, so only copy the path to the edited row here.
        const rows = data[list].slice();
        rows[index] = { ...rows[index], text };
        setChatMeta(ref, { hypaV2Data: { ...data, [list]: rows } });
    }
</script>

<!-- Positioned wrappers keep delegated alerts in the same coordinated layer. -->
{#if $alertStore.type !== "none" && $alertStore.type !== "toast" && $alertStore.type !== "cardexport" && $alertStore.type !== "branches" && $alertStore.type !== "selectModule" && $alertStore.type !== "requestlogs" && $alertStore.type !== "upstreamImportReport"}
    <div
        data-alert-dialog
        use:registerAlertLayer={shownHandle}
        style:z-index={alertZIndex}
        class="absolute w-full h-full bg-black/50 flex justify-center items-center"
    >
        <div
            bind:this={dialogPanel}
            tabindex="-1"
            class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl max-h-full overflow-y-auto focus:outline-none"
        >
            {#if $alertStore.type === "error"}
                <h2 class="text-red-700 mt-0 mb-2 w-40 max-w-full">Error</h2>
            {:else if $alertStore.type === "ask"}
                <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Confirm</h2>
            {:else if $alertStore.type === "realmTerms"}
                <h2 class="text-green-700 mt-0 mb-2 max-w-full">{language.realmTerms.title}</h2>
            {:else if $alertStore.type === "input"}
                <h2 class="text-green-700 mt-0 mb-2 w-40 max-w-full">Input</h2>
            {/if}
            {#if $alertStore.type === "markdown"}
                <div class="overflow-y-auto">
                    <span
                        class="text-gray-300 chattext prose chattext2"
                        class:prose-invert={$ColorSchemeTypeStore !== "light"}
                    >
                        {#await ParseMarkdown($alertStore.msg) then msg}
                            {@html msg}
                        {/await}
                    </span>
                </div>
            {:else if $alertStore.type === "realmTerms"}
                <div class="text-textcolor whitespace-pre-wrap">{language.realmTerms.body}</div>
                <div class="flex flex-wrap gap-4 mt-4">
                    <button
                        class="text-green-600 hover:text-green-500 transition-colors duration-200"
                        onclick={() => openURL(REALM_TERMS_URL)}>{language.realmTerms.termsOfService}</button
                    >
                    <button
                        class="text-green-600 hover:text-green-500 transition-colors duration-200"
                        onclick={() => openURL(REALM_PRIVACY_URL)}>{language.realmTerms.privacyPolicy}</button
                    >
                </div>
            {:else if $alertStore.type !== "select" && $alertStore.type !== "requestdata" && $alertStore.type !== "addchar" && $alertStore.type !== "hypaV2" && $alertStore.type !== "chatOptions"}
                <span class="text-gray-300 whitespace-pre-wrap">{$alertStore.msg}</span>
                {#if $alertStore.submsg && $alertStore.type !== "progress"}
                    <span class="text-gray-500 text-sm">{$alertStore.submsg}</span>
                {/if}
                {#if $alertStore.type === "wait" && $alertStore.onCancel}
                    <Button styled="outlined" className="mt-4 self-end" onclick={$alertStore.onCancel}>
                        {language.cancel}
                    </Button>
                {/if}

                {#if $alertStore.type === "error" && $alertStore.stackTrace}
                    <div class="mt-4">
                        <Button styled="outlined" size="sm" onclick={toggleErrorDetails}>
                            {showDetails ? language.hideErrorDetails : language.showErrorDetails}
                            {#if showDetails}
                                <XIcon class="inline ml-2" />
                            {:else}
                                <ChevronRightIcon class="inline ml-2" />
                            {/if}
                        </Button>
                        {#if showDetails}
                            <div class="stack-trace-wrap">
                                <button
                                    class="stack-trace-copy"
                                    onclick={() => copyToClipboard(stackTraceCodeBlock, "stack-trace")}
                                    title={language.copy}
                                    aria-label={language.copy}
                                >
                                    {#if copiedKey === "stack-trace"}
                                        <CheckIcon size={14} />
                                    {:else}
                                        <CopyIcon size={14} />
                                    {/if}
                                </button>
                                <pre class="stack-trace">{stackTraceCodeBlock}</pre>
                            </div>
                        {/if}
                    </div>
                {/if}

                {#if $alertStore.type === "error" && $alertStore.jobFailure}
                    {@const failure = $alertStore.jobFailure}
                    <div class="mt-4 flex flex-wrap gap-2">
                        <Button
                            styled="outlined"
                            size="sm"
                            onclick={() => copyToClipboard(jobDebugInfo(failure, risuVersion, buildId), "job-debug")}
                        >
                            {#if copiedKey === "job-debug"}
                                <CheckIcon size={14} class="inline mr-2 text-success-500" />
                            {:else}
                                <CopyIcon size={14} class="inline mr-2" />
                            {/if}
                            {language.copyDebugInfo}
                        </Button>
                        <Button
                            styled="outlined"
                            size="sm"
                            onclick={() => {
                                // The history replaces this error: close it first (the viewer queues behind it otherwise).
                                const jobId = failure.jobId;
                                const own = shown;
                                alertStore.answer("", own);
                                alertRequestLogs({ jobId });
                            }}
                        >
                            {language.openInRequestHistory}
                        </Button>
                    </div>
                {/if}
            {/if}
            {#if $alertStore.type === "progress"}
                <div class="w-full min-w-64 md:min-w-138 h-2 bg-darkbg border border-darkborderc rounded-md mt-6">
                    <div
                        class="h-full bg-linear-to-r from-blue-500 to-purple-800 saving-animation transition-[width]"
                        style:width={$alertStore.submsg + "%"}
                    ></div>
                </div>
                <div class="w-full flex justify-center mt-6">
                    <span class="text-gray-500 text-sm">{$alertStore.submsg + "%"}</span>
                </div>
            {/if}

            {#if $alertStore.type === "ask"}
                {#if shown.confirmCheckbox}
                    <label class="mt-4 flex items-center gap-2 text-textcolor">
                        <input
                            type="checkbox"
                            checked={shown.confirmCheckbox.checked}
                            onchange={(event) => alertStore.setConfirmChecked(event.currentTarget.checked, shown)}
                        />
                        <span>{shown.confirmCheckbox.label}</span>
                    </label>
                {/if}
                {#if shown.confirmChecklist}
                    <div class="mt-4 flex flex-col gap-2">
                        {#each shown.confirmChecklist as item (item.id)}
                            <label class="flex items-start gap-2 text-textcolor">
                                <input
                                    class="mt-1"
                                    type="checkbox"
                                    checked={item.checked}
                                    onchange={(event) =>
                                        alertStore.setConfirmChecked(event.currentTarget.checked, shown, item.id)}
                                />
                                <span>{item.label}</span>
                            </label>
                        {/each}
                    </div>
                {/if}
                <div class="flex gap-2 w-full">
                    <Button
                        className="mt-4 grow"
                        onclick={() => {
                            alertStore.answerConfirm(true, shown);
                        }}>YES</Button
                    >
                    <Button
                        className="mt-4 grow"
                        onclick={() => {
                            alertStore.answerConfirm(false, shown);
                        }}>NO</Button
                    >
                </div>
            {:else if $alertStore.type === "realmTerms"}
                <div class="flex gap-2 w-full">
                    <Button
                        className="mt-4 grow"
                        onclick={() => {
                            alertStore.answer("yes");
                        }}>{language.realmTerms.accept}</Button
                    >
                    <Button
                        styled="outlined"
                        className="mt-4 grow"
                        onclick={() => {
                            alertStore.answer("no");
                        }}>{language.realmTerms.decline}</Button
                    >
                </div>
            {:else if $alertStore.type === "select"}
                {@const { display, options } = selectContents($alertStore)}
                {#if display !== undefined}
                    <div class="mb-4 text-textcolor">{display}</div>
                {/if}
                {#each options as option, i}
                    <Button className="mt-4" onclick={() => alertStore.answer(i.toString())}>{option}</Button>
                {/each}
            {:else if $alertStore.type === "error" || $alertStore.type === "normal" || $alertStore.type === "markdown"}
                <Button
                    className="mt-4"
                    onclick={() => {
                        alertStore.answer("");
                    }}>OK</Button
                >
            {:else if $alertStore.type === "input"}
                <TextInput
                    value={$alertStore.defaultValue}
                    id="alert-input"
                    secret={$alertStore.secret}
                    autocomplete="off"
                    marginTop
                    list="alert-input-list"
                />
                <Button
                    className="mt-4"
                    onclick={() => {
                        alertStore.answer(
                            (document.querySelector("#alert-input") as HTMLInputElement | null)?.value ?? "",
                        );
                    }}>OK</Button
                >
                {#if $alertStore.datalist}
                    <datalist id="alert-input-list">
                        {#each $alertStore.datalist as item}
                            <option value={item[0]} label={item[1] ? item[1] : item[0]}
                                >{item[1] ? item[1] : item[0]}</option
                            >
                        {/each}
                    </datalist>
                {/if}
            {:else if $alertStore.type === "requestdata" && requestInfo}
                {#if aiLawApplies()}
                    <div>
                        {language.generatedByAIDisclaimer}
                    </div>
                {/if}
                <div class="flex flex-wrap gap-2">
                    <Button
                        selected={generationInfoMenuIndex === 0}
                        size="sm"
                        onclick={() => {
                            generationInfoMenuIndex = 0;
                        }}
                    >
                        {language.tokens}
                    </Button>
                    <Button
                        selected={generationInfoMenuIndex === 1}
                        size="sm"
                        onclick={() => {
                            generationInfoMenuIndex = 1;
                        }}
                    >
                        {language.metaData}
                    </Button>
                    <Button
                        selected={generationInfoMenuIndex === 2}
                        size="sm"
                        onclick={() => {
                            generationInfoMenuIndex = 2;
                        }}
                    >
                        {language.prompt}
                    </Button>
                    {#if requestInfo.chatRef}
                        <Button
                            size="sm"
                            onclick={() => {
                                const chatRef = requestInfo.chatRef!;
                                const targetMessageId = requestMessage?.chatId ?? null;
                                const targetRequestId = requestInfo.genInfo.requestId ?? null;
                                alertStore.answer("");
                                openPromptInspector({
                                    chatRef,
                                    tab: "diff",
                                    targetMessageId,
                                    targetRequestId,
                                });
                            }}
                        >
                            {language.promptInspector.openInspector}
                        </Button>
                    {/if}
                    <button
                        class="ml-auto"
                        onclick={() => {
                            alertStore.answer("");
                        }}>✖</button
                    >
                </div>
                {#if generationInfoMenuIndex === 0}
                    {@const showPlacementDiagnostics =
                        requestContext !== null &&
                        (requestContext.memory?.kind === "structuredMemory" || requestContext.lore.cache !== undefined)}
                    {#if requestUsage || showPlacementDiagnostics}
                        <div
                            class="mt-3 grid grid-cols-1 gap-3 {requestUsage && showPlacementDiagnostics
                                ? 'md:grid-cols-2'
                                : ''}"
                        >
                            {#if requestUsage}
                                {@const u = requestUsage}
                                {@const hit = cacheHitRate(u)}
                                <div
                                    class="rounded-md border border-darkborderc bg-bgcolor/70 p-3 text-sm"
                                    data-geninfo-provider-usage
                                >
                                    <div
                                        class="mb-2 flex items-center justify-between text-xs font-semibold text-textcolor2"
                                    >
                                        <span>{language.promptInspector.actualUsage}</span>
                                        {#if requestInfo.genInfo.cost}
                                            <span class="text-textcolor tabular-nums">
                                                {formatUsd(requestInfo.genInfo.cost.totalUsd)}
                                                {#if requestInfo.genInfo.cost.savedUsd}
                                                    <span class="ml-1 text-emerald-400">
                                                        (-{formatUsd(requestInfo.genInfo.cost.savedUsd)})
                                                    </span>
                                                {/if}
                                            </span>
                                        {/if}
                                    </div>
                                    <div class="grid grid-cols-2 gap-x-4 gap-y-1 text-xs tabular-nums">
                                        <span class="text-emerald-400">{language.promptInspector.cacheRead}</span>
                                        <span class="justify-self-end text-emerald-400">
                                            {u.cacheReadTokens.toLocaleString()}
                                            {language.tokens}
                                            {#if hit !== null}({Math.round(hit * 100)}%){/if}
                                        </span>
                                        <span class="text-amber-400">{language.promptInspector.uncachedInput}</span>
                                        <span class="justify-self-end text-amber-400">
                                            {u.uncachedInputTokens.toLocaleString()}
                                            {language.tokens}
                                        </span>
                                        {#if u.cacheWriteTokens}
                                            <span class="text-sky-400">{language.promptInspector.cacheWrite}</span>
                                            <span class="justify-self-end text-sky-400">
                                                {u.cacheWriteTokens.toLocaleString()}
                                                {language.tokens}
                                            </span>
                                        {/if}
                                        {#if u.reasoningTokens}
                                            <span class="text-violet-400"
                                                >{language.promptInspector.thinkingTokens}</span
                                            >
                                            <span class="justify-self-end text-violet-400">
                                                {u.reasoningTokens.toLocaleString()}
                                                {language.tokens}
                                            </span>
                                        {/if}
                                        <span class="text-textcolor2">{language.promptInspector.outputTokens}</span>
                                        <span class="justify-self-end text-textcolor2">
                                            {u.outputTokens.toLocaleString()}
                                            {language.tokens}
                                        </span>
                                    </div>
                                </div>
                            {/if}
                            {#if showPlacementDiagnostics && requestContext}
                                {@const longTermLine = formatLongTermPlacement(requestContext)}
                                {@const dynamicLine = formatDynamicDiagnostics(requestContext)}
                                <div
                                    class="rounded-md border border-darkborderc bg-bgcolor/70 p-3 text-sm"
                                    data-geninfo-cache-diagnostics
                                >
                                    <div class="mb-2 text-xs font-semibold text-textcolor2">
                                        {language.promptInspector.replyDiagnosticsTitle}
                                    </div>
                                    <div class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                                        {#if longTermLine !== null}
                                            <span class="text-textcolor2">{language.promptInspector.diagLongTerm}</span>
                                            <span
                                                class="justify-self-end text-right text-textcolor"
                                                data-geninfo-long-term
                                            >
                                                {longTermLine}
                                            </span>
                                        {/if}
                                        {#if dynamicLine !== null}
                                            <span class="text-textcolor2">{language.promptInspector.diagDynamic}</span>
                                            <span
                                                class="justify-self-end text-right text-textcolor tabular-nums"
                                                data-geninfo-dynamic
                                            >
                                                {dynamicLine}
                                            </span>
                                        {/if}
                                        <span class="text-textcolor2">{language.promptInspector.diagLorebook}</span>
                                        <span class="justify-self-end text-right text-textcolor" data-geninfo-lorebook>
                                            {formatLorebookDiagnostics(requestContext)}
                                        </span>
                                        <span class="text-textcolor2">{language.promptInspector.diagProviderCache}</span
                                        >
                                        <span
                                            class="justify-self-end text-right text-textcolor tabular-nums"
                                            data-geninfo-provider-cache
                                        >
                                            {formatProviderCacheDiagnostics(requestUsage)}
                                        </span>
                                    </div>
                                </div>
                            {/if}
                        </div>
                    {/if}
                    <div class="mt-4 flex justify-center w-full">
                        <div
                            class="w-32 h-32 border-darkborderc border-4 rounded-lg"
                            style:background={`linear-gradient(0deg,
                            rgb(59,130,246) 0%,
                            rgb(59,130,246) ${(requestInfo.genInfo.inputTokens / requestInfo.genInfo.maxContext) * 100}%,
                            rgb(34 197 94) ${(requestInfo.genInfo.inputTokens / requestInfo.genInfo.maxContext) * 100}%,
                            rgb(34 197 94) ${((requestInfo.genInfo.outputTokens + requestInfo.genInfo.inputTokens) / requestInfo.genInfo.maxContext) * 100}%,
                            rgb(156 163 175) ${((requestInfo.genInfo.outputTokens + requestInfo.genInfo.inputTokens) / requestInfo.genInfo.maxContext) * 100}%,
                            rgb(156 163 175) 100%)`}
                        ></div>
                    </div>
                    <div class="grid grid-cols-2 gap-y-2 gap-x-4 mt-4">
                        <span class="text-blue-500">{language.inputTokens}</span>
                        <span class="text-blue-500 justify-self-end"
                            >{requestInfo.genInfo.inputTokens ?? "?"} {language.tokens}</span
                        >
                        <span class="text-green-500">{language.outputTokens}</span>
                        <span class="text-green-500 justify-self-end"
                            >{requestInfo.genInfo.outputTokens ?? "?"} {language.tokens}</span
                        >
                        <span class="text-gray-400">{language.maxContextSize}</span>
                        <span class="text-gray-400 justify-self-end"
                            >{requestInfo.genInfo.maxContext ?? "?"} {language.tokens}</span
                        >
                    </div>
                    <span class="text-textcolor2 text-sm">{language.tokenWarning}</span>
                {/if}
                {#if generationInfoMenuIndex === 1}
                    <div class="grid grid-cols-2 gap-y-2 gap-x-4 mt-4">
                        <span class="text-blue-500">Index</span>
                        <span class="text-blue-500 justify-self-end">{requestInfo.idx}</span>
                        <span class="text-amber-500">Model</span>
                        <span class="text-amber-500 justify-self-end">{requestInfo.genInfo.model}</span>
                        <span class="text-green-500">ID</span>
                        <span class="text-green-500 justify-self-end">{requestMessage?.chatId ?? "None"}</span>
                        <span class="text-red-500">GenID</span>
                        <span class="text-red-500 justify-self-end">{requestInfo.genInfo.generationId}</span>
                        <span class="text-cyan-500">Saying</span>
                        <span class="text-cyan-500 justify-self-end">{requestMessage?.saying ?? ""}</span>
                        <span class="text-purple-500">Size</span>
                        <span class="text-purple-500 justify-self-end"
                            >{requestMessage ? JSON.stringify(requestMessage).length : 0} Bytes</span
                        >
                        <span class="text-yellow-500">Time</span>
                        <span class="text-yellow-500 justify-self-end"
                            >{new Date(requestMessage?.time ?? 0).toLocaleString()}</span
                        >
                        {#if requestInfo.genInfo.stageTiming}
                            {@const stage1 = parseFloat(
                                ((requestInfo.genInfo.stageTiming.stage1 ?? 0) / 1000).toFixed(1),
                            )}
                            {@const stage2 = parseFloat(
                                ((requestInfo.genInfo.stageTiming.stage2 ?? 0) / 1000).toFixed(1),
                            )}
                            {@const stage3 = parseFloat(
                                ((requestInfo.genInfo.stageTiming.stage3 ?? 0) / 1000).toFixed(1),
                            )}
                            {@const stage4 = parseFloat(
                                ((requestInfo.genInfo.stageTiming.stage4 ?? 0) / 1000).toFixed(1),
                            )}
                            {@const totalRounded = (stage1 + stage2 + stage3 + stage4).toFixed(1)}
                            <span class="text-gray-400">Timing</span>
                            <span class="text-gray-400 justify-self-end">
                                <span style="color: #60a5fa;">{stage1}</span> +
                                <span style="color: #db2777;">{stage2}</span> +
                                <span style="color: #34d399;">{stage3}</span> +
                                <span style="color: #8b5cf6;">{stage4}</span> =
                                <span class="text-white font-bold">{totalRounded}s</span>
                            </span>
                        {/if}

                        <span class="text-green-500">Tokens</span>
                        {#await tokenize(requestMessage?.data ?? "")}
                            <span class="text-green-500 justify-self-end">Loading</span>
                        {:then tokens}
                            <span class="text-green-500 justify-self-end">{tokens}</span>
                        {/await}
                    </div>
                {/if}
                {#if generationInfoMenuIndex === 2}
                    {@const promptInfo = requestMessage?.promptInfo}
                    {#if !promptInfo || Object.keys(promptInfo).length === 0}
                        <div class="text-gray-300 text-lg mt-2">{language.promptInfoEmptyMessage}</div>
                    {:else}
                        {@const toggles = Array.isArray(promptInfo.promptToggles)
                            ? promptInfo.promptToggles.filter(
                                  (row) => typeof row?.key === "string" && typeof row.value === "string",
                              )
                            : []}
                        {@const blocks = Array.isArray(promptInfo.promptText)
                            ? promptInfo.promptText.filter(
                                  (row) => typeof row?.role === "string" && typeof row.content === "string",
                              )
                            : []}
                        <div class="grid grid-cols-2 gap-y-2 gap-x-4 mt-4">
                            <span class="text-blue-500">Preset Name</span>
                            <span class="text-blue-500 justify-self-end"
                                >{typeof promptInfo.promptName === "string" ? promptInfo.promptName : ""}</span
                            >
                            <span class="text-purple-500">Toggles</span>
                            <div
                                class="col-span-2 max-h-32 overflow-y-auto border border-stone-500 rounded-sm p-2 bg-gray-900"
                            >
                                {#if !toggles.length}
                                    <div class="text-gray-500 italic text-center py-4">
                                        {language.promptInfoEmptyToggle}
                                    </div>
                                {:else}
                                    <div class="grid grid-cols-2 gap-y-2 gap-x-4">
                                        {#each toggles as toggle}
                                            <span class="text-gray-200 truncate">{toggle.key}</span>
                                            <span class="text-gray-200 justify-self-end truncate">{toggle.value}</span>
                                        {/each}
                                    </div>
                                {/if}
                            </div>
                            <span class="text-red-500">Prompt Text</span>
                            <div
                                class="col-span-2 max-h-80 overflow-y-auto border border-stone-500 rounded-sm p-4 bg-gray-900"
                            >
                                {#if !blocks.length}
                                    <div class="text-gray-500 italic text-center py-4">
                                        {language.promptInfoEmptyText}
                                    </div>
                                {:else}
                                    {#each blocks as block}
                                        <div class="mb-2">
                                            <div class="font-bold text-gray-600">{block.role}</div>
                                            <pre
                                                class="whitespace-pre-wrap text-sm bg-stone-900 p-2 rounded-sm border border-stone-500">{block.content}</pre>
                                        </div>
                                    {/each}
                                {/if}
                            </div>
                        </div>
                    {/if}
                {/if}
            {:else if $alertStore.type === "hypaV2"}
                <div class="flex flex-wrap gap-2 mb-4 max-w-full w-124">
                    <Button
                        selected={generationInfoMenuIndex === 0}
                        size="sm"
                        onclick={() => {
                            generationInfoMenuIndex = 0;
                        }}
                    >
                        Chunks
                    </Button>
                    <Button
                        selected={generationInfoMenuIndex === 1}
                        size="sm"
                        onclick={() => {
                            generationInfoMenuIndex = 1;
                        }}
                    >
                        Summarized
                    </Button>
                    <button
                        class="ml-auto"
                        onclick={() => {
                            alertStore.answer("");
                        }}>✖</button
                    >
                </div>
                {#if hypaV2Fence}
                    <p class="text-sm text-textcolor2 mb-2" role="status">{hypaV2Fence}</p>
                {/if}
                {#if generationInfoMenuIndex === 0}
                    <div class="flex flex-col gap-2 w-full">
                        {#each hypaV2Data?.chunks ?? [] as chunk, i}
                            <TextAreaInput
                                readonly={!!hypaV2Fence}
                                bind:value={() => chunk.text, (text) => setHypaV2ChunkText("chunks", i, text)}
                            />
                        {/each}

                        <!-- Adding non-bound chunk is not okay, change the user flow to edit existing ones. -->
                    </div>
                {:else}
                    {#each hypaV2Data?.mainChunks ?? [] as chunk, i}
                        <!-- Summarized should be mainChunks, afaik. Be aware of that chunks are created with mainChunks, however this editing would not change related chunks. -->
                        <div class="flex flex-col p-2 rounded-md border-darkborderc border">
                            {#if i === 0}
                                <span class="text-green-500">Active</span>
                            {:else}
                                <span>Inactive</span>
                            {/if}
                            <TextAreaInput
                                readonly={!!hypaV2Fence}
                                bind:value={() => chunk.text, (text) => setHypaV2ChunkText("mainChunks", i, text)}
                            />
                        </div>
                    {/each}
                {/if}
            {:else if $alertStore.type === "addchar"}
                <div class="w-2xl flex flex-col max-w-full">
                    <button
                        class="border-darkborderc border py-12 px-8 flex rounded-md hover:ring-2 justify-center items-center"
                        onclick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            alertStore.answer("importFromRealm");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span class="text-2xl font-bold">{language.importFromRealm}</span>
                            <span class="text-textcolor2">{language.importFromRealmDesc}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            alertStore.answer("importCharacter");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.importCharacter}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            alertStore.answer("createfromScratch");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.createfromScratch}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            alertStore.answer("cancel");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.cancel}</span>
                        </div>
                    </button>
                </div>
            {:else if $alertStore.type === "chatOptions"}
                <div class="w-2xl flex flex-col max-w-full">
                    <h1 class="text-xl mb-4 font-bold">
                        {language.chatOptions}
                    </h1>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md enabled:hover:ring-2 items-center mt-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        disabled={$alertStore.chatRef !== undefined && isChatGenerating($alertStore.chatRef)}
                        onclick={() => {
                            alertStore.answer("0");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.createCopy}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={() => {
                            alertStore.answer("1");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.createSettingsCopy}</span>
                            <span class="text-sm text-textcolor2">{language.createSettingsCopyDesc}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={() => {
                            alertStore.answer("2");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.chatBinding.chatSettings}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={() => {
                            alertStore.answer("3");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.chatCheckpoints.title}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={() => {
                            alertStore.answer("4");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.storagePage.chatHistory.title}</span>
                        </div>
                        <div class="ml-9 float-right flex-1 flex justify-end">
                            <ChevronRightIcon />
                        </div>
                    </button>
                    <button
                        class="border-darkborderc border py-2 px-8 flex rounded-md hover:ring-2 items-center mt-2"
                        onclick={() => {
                            alertStore.answer("cancel");
                        }}
                    >
                        <div class="flex flex-col justify-start items-start">
                            <span>{language.cancel}</span>
                        </div>
                    </button>
                </div>
            {/if}
        </div>
    </div>
{:else if $alertStore.type === "cardexport"}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
        data-alert-dialog
        use:registerAlertLayer={shownHandle}
        style:z-index={alertZIndex}
        class="fixed top-0 left-0 h-full w-full bg-black/50 flex flex-col items-center justify-center"
        role="button"
        tabindex="0"
        {@attach backdropDismiss(() => cancelCardExport())}
    >
        <div
            class="bg-darkbg rounded-md p-4 max-w-full flex flex-col w-2xl"
            role="button"
            tabindex="0"
            onclick={(e) => {
                e.stopPropagation();
            }}
        >
            <h1 class="font-bold text-2xl w-full">
                <span>
                    {language.shareExport}
                </span>
                <button class="float-right text-textcolor2 hover:text-green-500" onclick={cancelCardExport}>
                    <XIcon />
                </button>
            </h1>
            <span class="text-textcolor mt-4">{language.type}</span>
            {#if cardExportType === ""}
                <span class="text-textcolor2 text-sm">{language.ccv3Desc}</span>
                {#if cardExportType2 !== "charx" && cardExportType2 !== "charxJpeg" && isCharacterHasAssets(currentCharacter)}
                    <span class="text-red-500 text-sm">{language.notCharxWarn}</span>
                {/if}
            {:else if cardExportType === "ccv2"}
                <span class="text-textcolor2 text-sm">{language.ccv2Desc}</span>
                <span class="text-red-500 text-sm">{language.v2Warning}</span>
            {/if}
            <div class="flex items-center flex-wrap mt-2">
                <button
                    class="bg-bgcolor px-2 py-4 rounded-lg flex-1"
                    class:ring-1={cardExportType === ""}
                    onclick={() => {
                        cardExportType = "";
                        cardExportType2 = "charxJpeg";
                    }}>Character Card V3</button
                >
                <button
                    class="bg-bgcolor px-2 py-4 rounded-lg ml-2 flex-1"
                    class:ring-1={cardExportType === "ccv2"}
                    onclick={() => {
                        cardExportType = "ccv2";
                    }}>Character Card V2</button
                >
            </div>
            {#if cardExportType === ""}
                <span class="text-textcolor mt-4">{language.format}</span>
                <SelectInput bind:value={cardExportType2} className="mt-2">
                    <OptionInput value="charx">CHARX</OptionInput>
                    <OptionInput value="charxJpeg">CHARX-JPEG</OptionInput>
                    <OptionInput value="">PNG</OptionInput>
                    <OptionInput value="json">JSON</OptionInput>
                </SelectInput>
            {/if}
            <Button
                className="mt-4"
                onclick={() => {
                    alertStore.answer(
                        JSON.stringify({
                            type: cardExportType,
                            type2: cardExportType2,
                        }),
                    );
                }}>{language.export}</Button
            >
        </div>
    </div>
{:else if $alertStore.type === "toast"}
    <!-- Keyed: each toast runs its own timer, and its close clears the status only while it is still that toast. -->
    {#each [$alertStore] as toast (toast)}
        <div class="fixed inset-0 pointer-events-none [&>*]:pointer-events-auto" style:z-index={alertZIndex}>
            <AlertToast msg={toast.msg} onclose={() => alertStore.clearStatus(toast)} />
        </div>
    {/each}
{:else if $alertStore.type === "selectModule"}
    <div data-alert-dialog use:registerAlertLayer={shownHandle} style:z-index={alertZIndex} class="fixed inset-0">
        {#if moduleChatMenuScreen.component}
            <moduleChatMenuScreen.component
                alertMode
                close={(d) => {
                    alertStore.answer(d);
                }}
            />
        {/if}
    </div>
{:else if $alertStore.type === "branches"}
    <div
        data-alert-dialog
        use:registerAlertLayer={shownHandle}
        style:z-index={alertZIndex}
        class="absolute w-full h-full bg-black/80 flex justify-center items-center overflow-x-auto overflow-y-auto"
    >
        {#if branchHover !== null}
            <div
                class="z-30 whitespace-pre-wrap p-4 text-textcolor bg-darkbg border-darkborderc border rounded-md absolute"
                style="top: {branchHover.y * 80 + 24}px; left: {(branchHover.x + 1) * 80 + 24}px"
            >
                {branchHover.content}
            </div>
        {/if}

        <div class="x-50 right-2 top-2 absolute">
            <button
                class="bg-darkbg border-darkborderc border p-2 rounded-md"
                onclick={() => {
                    alertStore.answer("");
                }}
            >
                <XIcon />
            </button>
        </div>

        {#each branches as obj}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
            <div
                role="table"
                class="peer w-12 h-12 z-20 bg-bgcolor border border-darkborderc rounded-full flex justify-center items-center overflow-y-auto absolute"
                style="top: {obj.y * 80 + 24}px; left: {obj.x * 80 + 24}px"
                onmouseenter={() => {
                    if (branchHover === null) {
                        branchHover = {
                            x: obj.x,
                            y: obj.y,
                            content: branchText(obj.chatId, obj.y),
                        };
                    }
                }}
                onclick={() => {
                    if (branchHover === null) {
                        branchHover = {
                            x: obj.x,
                            y: obj.y,
                            content: branchText(obj.chatId, obj.y),
                        };
                    }
                }}
                onmouseleave={() => {
                    branchHover = null;
                }}
            ></div>
            {#if obj.connectX === obj.x}
                {#if obj.multiChild}
                    <div
                        class="w-0 h-20 border-x border-x-red-500 absolute"
                        style="top: {(obj.y - 1) * 80 + 24}px; left: {obj.x * 80 + 45}px"
                    ></div>
                {:else}
                    <div
                        class="w-0 h-20 border-x border-x-blue-500 absolute"
                        style="top: {(obj.y - 1) * 80 + 24}px; left: {obj.x * 80 + 45}px"
                    ></div>
                {/if}
            {:else if obj.connectX !== -1}
                <div
                    class="w-0 h-10 border-x border-x-red-500 absolute"
                    style="top: {obj.y * 80}px; left: {obj.x * 80 + 45}px"
                ></div>
                <div
                    class="h-0 border-y border-y-red-500 absolute"
                    style="top: {obj.y * 80}px; left: {obj.connectX * 80 + 46}px"
                    style:width={Math.abs((obj.x - obj.connectX) * 80) + "px"}
                ></div>
            {/if}
        {/each}
    </div>
{:else if $alertStore.type === "requestlogs"}
    <div data-alert-dialog use:registerAlertLayer={shownHandle} style:z-index={alertZIndex} class="fixed inset-0">
        {#if requestLogsPopupScreen.component}
            <requestLogsPopupScreen.component />
        {/if}
    </div>
{:else if $alertStore.type === "upstreamImportReport"}
    <div data-alert-dialog use:registerAlertLayer={shownHandle} style:z-index={alertZIndex} class="fixed inset-0">
        {#if upstreamImportReportScreen.component}
            <upstreamImportReportScreen.component />
        {/if}
    </div>
{/if}

<style>
    .break-any {
        word-break: normal;
        overflow-wrap: anywhere;
    }

    .stack-trace-wrap {
        position: relative;
        margin-top: 0.5rem;
    }

    .stack-trace {
        background-color: var(--risu-theme-bgcolor);
        color: var(--risu-theme-textcolor2);
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 0.25rem;
        padding: 0.75rem 2.75rem 0.75rem 0.75rem;
        font-family: monospace;
        font-size: 0.75rem;
        white-space: pre-wrap;
        word-break: break-all;
        max-height: 200px;
        overflow-y: auto;
    }

    .stack-trace-copy {
        position: absolute;
        top: 0.5rem;
        right: 0.5rem;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.75rem;
        height: 1.75rem;
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 0.375rem;
        background-color: var(--risu-theme-darkbg);
        color: var(--risu-theme-textcolor2);
        transition:
            background-color 0.2s ease,
            color 0.2s ease,
            border-color 0.2s ease;
    }

    .stack-trace-copy:hover {
        background-color: var(--risu-theme-bgcolor);
        color: var(--risu-theme-textcolor);
    }
</style>
