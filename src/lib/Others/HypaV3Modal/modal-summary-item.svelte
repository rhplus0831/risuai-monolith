<script lang="ts">
    import { tick, untrack } from "svelte";
    import {
        LanguagesIcon,
        StarIcon,
        RefreshCw,
        Trash2Icon,
        ScissorsLineDashed,
        XIcon,
        CheckIcon,
        TagIcon,
        ChevronUpIcon,
        ChevronDownIcon,
    } from "@lucide/svelte";
    import { language } from "src/lang";
    import {
        type SerializableHypaV3Data,
        type SerializableSummary,
        summarize,
        getCurrentHypaV3Preset,
    } from "src/ts/process/memory/hypav3";
    import { type OpenAIChat } from "src/ts/process/index.svelte";
    import { type DeepReadonly, type Message } from "src/ts/storage/database.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        type LLMCacheEntry,
        llmTranslationCacheKey,
        readLLMCacheEntry,
        translateHTML,
    } from "src/ts/translator/translator";
    import { alertConfirm } from "src/ts/alert";
    import { type ChatRef, currentChatRef, findChat, messagePositionOf } from "src/ts/storage/chatStore.svelte";
    import { capturePluginContext } from "src/ts/plugins/apiV3/pluginContext";
    import {
        createEditorDraft,
        discardEditorDraft,
        preserveEditorDraft,
        updateEditorDraft,
    } from "src/ts/gui/editorDrafts.svelte";
    import type {
        SummaryItemState,
        RerollPreview,
        ExpandedMessageState,
        SearchState,
        Category,
        BulkEditState,
        UIState,
    } from "./types";
    import {
        alertConfirmTwice,
        handleDualAction,
        getFirstMessage,
        processRegexScript,
        getCategoryName,
        summaryMemos,
    } from "./utils";

    /**
     * One summary: its text, importance, category and tags, covered messages, translation, and reroll.
     * It edits that summary's importance and applies a reroll in the modal's copy; deletion and the
     * tag manager go through the modal's callbacks (`onDeleteSummaries`, `onOpenTagManager`). A
     * reroll reads the covered messages that are left, does not start without any, and covers only
     * those once it is applied.
     *
     * Typed text stays in the row and reaches the copy through `onCommitText` once: 300 ms after the
     * last keystroke, when the field is left, or when the modal flushes `textFlushes`. A keystroke the
     * modal refuses (`onBeginTextEdit`) drops the typed text.
     */

    interface Props {
        readOnly: boolean;
        transcriptComplete: boolean;
        summaryIndex: number;
        hypaV3Data: SerializableHypaV3Data;
        summaryItemStateMap: WeakMap<SerializableSummary, SummaryItemState>;
        /** The modal's reroll previews. */
        rerolls: Map<SerializableSummary, RerollPreview>;
        expandedMessageState: ExpandedMessageState;
        searchState: SearchState;
        filterSelected: boolean;
        categories: Category[];
        bulkEditState?: BulkEditState;
        uiState?: UIState;
        onToggleSummarySelection?: (index: number) => void;
        onOpenTagManager?: (index: number) => void;
        onToggleCollapse?: (index: number) => void;
        onDeleteSummaries: (target: SerializableSummary, after: boolean) => void;
        /** The modal's pending text commits. This row's is listed while typed text waits to be written. */
        textFlushes: Set<() => void>;
        /** The selected chat when its memory may be edited; else null, after the modal showed why. */
        onBeginTextEdit: () => ChatRef | null;
        /** Writes typed text to `summary` of the chat it was typed in, unless either was replaced. */
        onCommitText: (ref: ChatRef, summary: SerializableSummary, text: string) => void;
    }

    let {
        readOnly,
        transcriptComplete,
        summaryIndex,
        hypaV3Data,
        summaryItemStateMap,
        rerolls,
        expandedMessageState = $bindable(),
        searchState = $bindable(),
        filterSelected,
        categories,
        bulkEditState,
        uiState,
        onToggleSummarySelection,
        onOpenTagManager,
        onToggleCollapse,
        onDeleteSummaries,
        textFlushes,
        onBeginTextEdit,
        onCommitText,
    }: Props = $props();

    const summary = $derived(hypaV3Data.summaries[summaryIndex]);
    const chatMemos = $derived(summaryMemos(summary));
    const summaryItemState = $state<SummaryItemState>({
        originalRef: null,
        translationRef: null,
        rerolledTranslationRef: null,
        chatMemoRefs: null,
        // A new copy discards the summary's translation, also one waiting for a response.
        hasPreview: () => !!(translation || isTranslating),
    });

    let isTranslating = $state(false);
    let translation = $state<string | null>(null);
    const reroll = $derived(rerolls.get(summary) ?? null);

    // The text being typed, shown in place of `summary.text` until it is committed.
    let draftText = $state<string | null>(null);
    // Plain values, so the timer and the modal can commit while the row is being destroyed. The row
    // does not commit when it is destroyed: `$state` read in a teardown is from before the update
    // that destroys it, and the commit could write a list that was just replaced.
    let pendingText: {
        ref: ChatRef;
        summary: SerializableSummary;
        text: string;
        timer: ReturnType<typeof setTimeout>;
    } | null = null;

    function takePendingText() {
        const edit = pendingText;
        if (edit) {
            clearTimeout(edit.timer);
            pendingText = null;
            textFlushes.delete(flushText);
            draftText = null;
        }
        return edit;
    }

    function flushText() {
        const edit = takePendingText();
        if (edit) onCommitText(edit.ref, edit.summary, edit.text);
    }

    function editText(text: string) {
        const ref = onBeginTextEdit();
        if (!ref) {
            takePendingText();
            // The binding reads the value again only after a tick.
            if (summaryItemState.originalRef) summaryItemState.originalRef.value = summary.text;
            return;
        }
        clearTimeout(pendingText?.timer);
        pendingText = { ref, summary, text, timer: setTimeout(flushText, 300) };
        textFlushes.add(flushText);
        draftText = text;
    }

    $effect.pre(() => {
        const current = summary;
        summaryItemStateMap.set(current, summaryItemState);
        // A replacement of the copy that keeps this row keeps its typed text, for the new summary object.
        if (pendingText) pendingText.summary = current;
        return () => {
            summaryItemStateMap.delete(current);
        };
    });

    $effect.pre(() => {
        chatMemos.length;

        untrack(() => {
            // A search can mount a previously filtered row. Only reset it when the row's memos change.
            if (summaryItemState.chatMemoRefs !== null) {
                expandedMessageState = null;
                searchState = null;
            }
            summaryItemState.chatMemoRefs = new Array(chatMemos.length).fill(null);
        });
    });

    async function toggleTranslate(regenerate: boolean): Promise<void> {
        if (isTranslating) return;

        if (translation) {
            translation = null;
            return;
        }

        isTranslating = true;
        translation = "Loading...";

        // Focus on translation element after it's rendered
        await tick();

        if (summaryItemState.translationRef) {
            summaryItemState.translationRef.focus();
            summaryItemState.translationRef.scrollIntoView({
                behavior: "smooth",
                block: "nearest",
            });
        }

        // Translate
        const result = await translate(summary.text, regenerate);

        translation = result;
        isTranslating = false;
    }

    /** The stored translation that a new one of `text` would replace. Only the LLM translator keeps one to correct. */
    async function replacedTranslation(text: string): Promise<LLMCacheEntry | null> {
        if (settings.memoryTranslateMedia.translatorType !== "llm") return null;
        const key = llmTranslationCacheKey(text);
        const value = await readLLMCacheEntry(key).catch(() => null);
        return value === null ? null : { key, value };
    }

    async function translate(text: string, regenerate: boolean | LLMCacheEntry): Promise<string> {
        try {
            return await translateHTML(text, false, "", -1, regenerate);
        } catch (error) {
            return `Translation failed: ${error}`;
        }
    }

    function toggleImportant(): void {
        summary.isImportant = !summary.isImportant;
    }

    /** The covered messages the chat still holds. A summary that lost only some can stay (`cleanOrphanedSummary`). */
    function storedMemos(): (string | null)[] {
        const ref = currentChatRef();
        // Without a chat the selected one is loading (the modal closes over it).
        if (!ref || !findChat(ref)) return chatMemos;
        return chatMemos.filter((memo) => (memo == null ? !!getFirstMessage() : messagePositionOf(ref, memo) !== -1));
    }

    function isOrphan(): boolean {
        return transcriptComplete && chatMemos.length > 0 && storedMemos().length === 0;
    }

    async function toggleReroll(): Promise<void> {
        if (!transcriptComplete || reroll?.status === "pending") return;
        if (isOrphan()) return;

        // An edited text that the new one replaces stays in the list of unsaved editor drafts.
        if (reroll?.draftId !== undefined) preserveEditorDraft(reroll.draftId);
        const request = new AbortController();
        const { signal } = request;
        const sources = storedMemos();
        // The answer is written to this object, as the row can be hidden or rebuilt before it arrives.
        const preview = $state<RerollPreview>({ status: "pending", text: "Loading...", request, chatMemos: sources });
        rerolls.set(summary, preview);
        // The open chat when the reroll began: the summary request is that chat's.
        const summarizeRef = currentChatRef();
        const summarizeContext = { chatRef: summarizeRef, pluginContext: capturePluginContext(summarizeRef), signal };

        try {
            const toSummarize: OpenAIChat[] = await Promise.all(
                sources.map(async (chatMemo) => {
                    const message = await getMessageFromChatMemo(chatMemo);

                    return {
                        role: (message.role === "char" ? "assistant" : message.role) as OpenAIChat["role"],
                        content: message.data,
                    };
                }),
            );

            if (signal.aborted) return;
            const summarizeResult = await summarize(toSummarize, false, summarizeContext);
            if (!signal.aborted) Object.assign(preview, { status: "ready", text: summarizeResult });
        } catch (error) {
            // A summary that was cut off says which limit to raise.
            const text = error?.cause === "length" ? error.message : "Reroll failed";
            if (!signal.aborted) Object.assign(preview, { status: "failed", text });
        }
    }

    async function getMessageFromChatMemo(chatMemo: string | null): Promise<DeepReadonly<Message> | null> {
        if (!transcriptComplete) return null;
        const ref = currentChatRef();
        const chat = ref && findChat(ref);
        if (!chat) {
            return null;
        }
        const shouldProcess = getCurrentHypaV3Preset(chat).settings.processRegexScript;

        let msg = null;
        let msgIndex = -1;

        if (chatMemo == null) {
            const firstMessage = getFirstMessage();

            if (!firstMessage) return null;
            msg = { role: "char", data: firstMessage };
        } else {
            msgIndex = messagePositionOf(ref, chatMemo);
            if (msgIndex === -1) return null;
            msg = chat.message[msgIndex];
        }

        return shouldProcess ? await processRegexScript(msg, msgIndex) : msg;
    }

    async function deleteThis(): Promise<void> {
        const target = summary;
        if (await alertConfirm(language.hypaV3Modal.deleteThisConfirmMessage)) {
            onDeleteSummaries(target, false);
        }
    }

    async function deleteAfter(): Promise<void> {
        const target = summary;
        if (
            await alertConfirmTwice(
                language.hypaV3Modal.deleteAfterConfirmMessage,
                language.hypaV3Modal.deleteAfterConfirmSecondMessage,
            )
        ) {
            onDeleteSummaries(target, true);
        }
    }

    async function toggleTranslateRerolled(regenerate: boolean): Promise<void> {
        const preview = reroll;
        if (preview?.status !== "ready" || preview.translating) return;

        if (preview.translation) {
            preview.translation = undefined;
            return;
        }

        if (!preview.text) return;

        preview.translating = true;
        preview.translation = "Loading...";

        // Focus on rerolled translation element after it's rendered
        await tick();
        if (reroll !== preview) return;

        if (summaryItemState.rerolledTranslationRef) {
            summaryItemState.rerolledTranslationRef.focus();
            summaryItemState.rerolledTranslationRef.scrollIntoView({
                behavior: "smooth",
                block: "nearest",
            });
        }

        preview.translation = await translate(preview.text, regenerate);
        preview.translating = false;
    }

    function cancelRerolled(): void {
        reroll?.request.abort();
        if (reroll?.draftId !== undefined) discardEditorDraft(reroll.draftId);
        rerolls.delete(summary);
    }

    function editRerolled(text: string): void {
        if (readOnly || reroll?.status !== "ready") return;
        const number = language.hypaV3Modal.summaryNumberLabel.replace("{0}", (summaryIndex + 1).toString());
        reroll.draftId ??= createEditorDraft({
            label: `${number}: ${language.hypaV3Modal.rerolledSummaryLabel}`,
            base: reroll.text,
            value: reroll.text,
        });
        reroll.text = text;
        updateEditorDraft(reroll.draftId, text);
    }

    function applyRerolled(): void {
        if (readOnly || reroll?.status !== "ready" || !reroll.text) return;
        summary.text = reroll.text;
        // With the id of a deleted message, the next send would drop the last summary and summarize its messages again.
        if (reroll.chatMemos.length < chatMemos.length) summary.chatMemos = reroll.chatMemos;
        translation = null;
        cancelRerolled();
    }

    async function toggleTranslateExpandedMessage(regenerate: boolean): Promise<void> {
        const expanded = expandedMessageState;
        const current = () => transcriptComplete && expandedMessageState === expanded;
        if (!transcriptComplete || !expanded || expanded.isTranslating) return;

        if (expanded.translation) {
            expanded.translation = null;
            return;
        }

        expanded.isTranslating = true;
        try {
            const message = await getMessageFromChatMemo(expanded.selectedChatMemo);
            if (!current() || !message) return;
            // The chat row's translation of the same text, which can be corrected by hand there: ask as it does.
            const replaces = regenerate ? await replacedTranslation(message.data) : null;
            if (replaces && !(await alertConfirm(language.retranslateConfirm))) return;
            if (!current()) return;

            expanded.translation = "Loading...";
            // Focus the translation once it has rendered.
            await tick();
            if (!current()) return;

            if (expanded.translationRef) {
                expanded.translationRef.focus();
                expanded.translationRef.scrollIntoView({
                    behavior: "smooth",
                    block: "nearest",
                });
            }

            const result = await translate(message.data, replaces ?? regenerate);
            if (current()) expanded.translation = result;
        } finally {
            expanded.isTranslating = false;
        }
    }

    function isMessageExpanded(chatMemo: string | null): boolean {
        if (!expandedMessageState) return false;

        return expandedMessageState.summaryIndex === summaryIndex && expandedMessageState.selectedChatMemo === chatMemo;
    }

    function toggleExpandMessage(chatMemo: string | null): void {
        expandedMessageState = isMessageExpanded(chatMemo)
            ? null
            : {
                  summaryIndex,
                  selectedChatMemo: chatMemo,
                  isTranslating: false,
                  translation: null,
                  translationRef: null,
              };
    }

    function toggleSummaryCollapse(): void {
        if (onToggleCollapse) {
            onToggleCollapse(summaryIndex);
        }
    }

    function isCollapsed(): boolean {
        return uiState?.collapsedSummaries?.has(summaryIndex) ?? false;
    }

    function isSelected(): boolean {
        return bulkEditState?.selectedSummaries?.has(summaryIndex) ?? false;
    }
</script>

<div
    class="flex flex-col p-2 border rounded-lg sm:p-4 border-zinc-700 bg-zinc-800/50 {isSelected()
        ? 'ring-2 ring-blue-500'
        : ''}"
>
    <!-- Original Summary Header -->
    <div class="flex items-center justify-between">
        <!-- Summary Number / Metrics Container -->
        <div class="flex items-center gap-2">
            <!-- Bulk Edit Checkbox -->
            {#if bulkEditState?.isEnabled}
                <input
                    type="checkbox"
                    disabled={readOnly}
                    class="disabled:opacity-50 disabled:cursor-not-allowed w-4 h-4 text-blue-600 bg-zinc-900 border-zinc-600 rounded-sm focus:ring-blue-500"
                    checked={isSelected()}
                    onchange={() => onToggleSummarySelection?.(summaryIndex)}
                />
            {/if}

            <span class="text-sm text-zinc-400"
                >{language.hypaV3Modal.summaryNumberLabel.replace("{0}", (summaryIndex + 1).toString())}</span
            >

            <!-- Category Tag -->
            <span class="px-2 py-1 text-xs rounded-full bg-zinc-700 text-zinc-300">
                <TagIcon class="w-3 h-3 inline mr-1" />
                {getCategoryName(summary.categoryId, categories)}
            </span>

            <!-- Individual Tags -->
            {#if summary.tags && summary.tags.length > 0}
                {#each summary.tags as tag}
                    <button
                        disabled={readOnly}
                        class="disabled:opacity-50 disabled:cursor-not-allowed px-2 py-1 text-xs rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors"
                        onclick={() => onOpenTagManager?.(summaryIndex)}
                    >
                        #{tag}
                    </button>
                {/each}
            {/if}

            <!-- Add Tag Button -->
            <button
                disabled={readOnly}
                class="disabled:opacity-50 disabled:cursor-not-allowed px-2 py-1 text-xs rounded-full bg-zinc-600 hover:bg-zinc-500 text-zinc-300 transition-colors"
                onclick={() => onOpenTagManager?.(summaryIndex)}
                title={language.hypaV3Modal.tagManager}
            >
                + {language.hypaV3Modal.tag}
            </button>

            {#if hypaV3Data.metrics?.lastDeferredSummaries?.includes(summaryIndex)}
                <span
                    class="px-1.5 py-0.5 rounded-full text-xs whitespace-nowrap text-zinc-300 bg-zinc-700"
                    title={language.hypaV3Modal.readyBadgeHelp}
                    data-hypa-ready
                >
                    {language.hypaV3Modal.readyBadge}
                </span>
            {/if}

            {#if filterSelected && hypaV3Data.metrics}
                <div class="flex flex-wrap gap-1">
                    {#if hypaV3Data.metrics.lastImportantSummaries.includes(summaryIndex)}
                        <span
                            class="px-1.5 py-0.5 rounded-full text-xs whitespace-nowrap text-purple-200 bg-purple-900/70"
                        >
                            Important
                        </span>
                    {/if}
                    {#if hypaV3Data.metrics.lastRecentSummaries.includes(summaryIndex)}
                        <span class="px-1.5 py-0.5 rounded-full text-xs whitespace-nowrap text-blue-200 bg-blue-900/70">
                            Recent
                        </span>
                    {/if}
                    {#if hypaV3Data.metrics.lastSimilarSummaries.includes(summaryIndex)}
                        <span
                            class="px-1.5 py-0.5 rounded-full text-xs whitespace-nowrap text-green-200 bg-green-900/70"
                        >
                            Similar
                        </span>
                    {/if}
                    {#if hypaV3Data.metrics.lastRandomSummaries.includes(summaryIndex)}
                        <span
                            class="px-1.5 py-0.5 rounded-full text-xs whitespace-nowrap text-yellow-200 bg-yellow-900/70"
                        >
                            Random
                        </span>
                    {/if}
                </div>
            {/if}
        </div>

        <!-- Buttons Container -->
        <div class="flex items-center gap-2">
            <!-- Translate Button -->
            <button
                class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                tabindex="-1"
                use:handleDualAction={{
                    onMainAction: () => toggleTranslate(false),
                    onAlternativeAction: () => toggleTranslate(true),
                }}
            >
                <LanguagesIcon class="w-4 h-4" />
            </button>

            <!-- Important Button -->
            <button
                disabled={readOnly}
                class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors {summary.isImportant
                    ? 'text-yellow-400 hover:text-yellow-300'
                    : 'text-zinc-400 hover:text-zinc-200'}"
                tabindex="-1"
                onclick={toggleImportant}
            >
                <StarIcon class="w-4 h-4" />
            </button>

            <!-- Reroll Button -->
            <button
                class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                tabindex="-1"
                disabled={readOnly || !transcriptComplete || isOrphan()}
                onclick={async () => await toggleReroll()}
            >
                <RefreshCw class="w-4 h-4" />
            </button>

            <!-- Delete This Button -->
            <button
                disabled={readOnly}
                class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors text-zinc-400 hover:text-rose-300"
                tabindex="-1"
                onclick={async () => await deleteThis()}
            >
                <Trash2Icon class="w-4 h-4" />
            </button>

            <!-- Delete After Button -->
            <button
                disabled={readOnly}
                class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors text-zinc-400 hover:text-rose-300"
                tabindex="-1"
                onclick={async () => await deleteAfter()}
            >
                <ScissorsLineDashed class="w-4 h-4" />
            </button>
        </div>
    </div>

    <!-- Original Summary -->
    <div class="mt-2 sm:mt-4">
        <textarea
            class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden focus:ring-2 focus:ring-zinc-500 text-zinc-200 bg-zinc-900"
            bind:this={summaryItemState.originalRef}
            readonly={readOnly}
            bind:value={() => draftText ?? summary.text, editText}
            onblur={flushText}
            onchange={flushText}
            onfocus={() => {
                if (searchState && !searchState.isNavigating) {
                    searchState.requestedSearchFromIndex = summaryIndex;
                }
            }}></textarea>
    </div>

    <!-- Original Summary Translation -->
    {#if translation}
        <div class="mt-2 sm:mt-4">
            <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
                {language.hypaV3Modal.translationLabel}
            </div>

            <textarea
                class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
                readonly
                tabindex="-1"
                bind:this={summaryItemState.translationRef}
                value={translation}></textarea>
        </div>
    {/if}

    {#if reroll}
        <!-- Rerolled Summary Header -->
        <div class="mt-2 sm:mt-4">
            <div class="flex items-center justify-between">
                <span class="text-sm text-zinc-400">{language.hypaV3Modal.rerolledSummaryLabel}</span>
                <div class="flex items-center gap-2">
                    <!-- Translate Rerolled Button -->
                    <button
                        disabled={reroll.status !== "ready" || !reroll.text}
                        class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                        tabindex="-1"
                        use:handleDualAction={{
                            onMainAction: () => toggleTranslateRerolled(false),
                            onAlternativeAction: () => toggleTranslateRerolled(true),
                        }}
                    >
                        <LanguagesIcon class="w-4 h-4" />
                    </button>

                    <!-- Cancel Button -->
                    <button
                        class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                        tabindex="-1"
                        onclick={cancelRerolled}
                    >
                        <XIcon class="w-4 h-4" />
                    </button>

                    <!-- Apply Button -->
                    <button
                        disabled={readOnly || reroll.status !== "ready" || !reroll.text}
                        class="disabled:opacity-50 disabled:cursor-not-allowed p-2 transition-colors text-zinc-400 hover:text-rose-300"
                        tabindex="-1"
                        onclick={applyRerolled}
                    >
                        <CheckIcon class="w-4 h-4" />
                    </button>
                </div>
            </div>
        </div>

        <!-- Rerolled Summary -->
        <div class="mt-2 sm:mt-4">
            <textarea
                class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden focus:ring-2 focus:ring-zinc-500 text-zinc-200 bg-zinc-900"
                tabindex="-1"
                readonly={readOnly || reroll.status !== "ready"}
                bind:value={() => reroll?.text ?? "", editRerolled}></textarea>
        </div>

        <!-- Rerolled Summary Translation -->
        {#if reroll.translation}
            <div class="mt-2 sm:mt-4">
                <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
                    {language.hypaV3Modal.rerolledTranslationLabel}
                </div>

                <textarea
                    class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
                    readonly
                    tabindex="-1"
                    bind:this={summaryItemState.rerolledTranslationRef}
                    value={reroll.translation}></textarea>
            </div>
        {/if}
    {/if}

    <!-- Connected Messages Header -->
    <div class="mt-2 sm:mt-4">
        <div class="flex items-center justify-between">
            <button
                class="flex items-center gap-2 text-sm text-zinc-400 hover:text-zinc-200 transition-colors"
                tabindex="-1"
                onclick={toggleSummaryCollapse}
            >
                {#if isCollapsed()}
                    <ChevronDownIcon class="w-4 h-4" />
                {:else}
                    <ChevronUpIcon class="w-4 h-4" />
                {/if}
                <span
                    >{language.hypaV3Modal.connectedMessageCountLabel.replace("{0}", chatMemos.length.toString())}</span
                >
            </button>

            <div class="flex items-center gap-2">
                <!-- Translate Message Button -->
                <button
                    class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                    tabindex="-1"
                    use:handleDualAction={{
                        onMainAction: () => toggleTranslateExpandedMessage(false),
                        onAlternativeAction: () => toggleTranslateExpandedMessage(true),
                    }}
                    disabled={!transcriptComplete}
                >
                    <LanguagesIcon class="w-4 h-4" />
                </button>
            </div>
        </div>
    </div>

    {#if !isCollapsed()}
        <!-- Connected Message IDs -->
        <div class="flex flex-wrap gap-2 mt-2 sm:mt-4">
            {#key chatMemos.length}
                {#each chatMemos as chatMemo, memoIndex (chatMemo)}
                    <button
                        class="px-3 py-2 rounded-full text-xs text-zinc-200 hover:bg-zinc-700 transition-colors bg-zinc-900 {isMessageExpanded(
                            chatMemo,
                        )
                            ? 'ring-2 ring-zinc-500'
                            : ''}"
                        tabindex="-1"
                        bind:this={summaryItemState.chatMemoRefs[memoIndex]}
                        onclick={() => toggleExpandMessage(chatMemo)}
                    >
                        {chatMemo == null ? language.hypaV3Modal.connectedFirstMessageLabel : chatMemo}
                    </button>
                {/each}
            {/key}
        </div>

        {#if expandedMessageState?.summaryIndex === summaryIndex}
            <!-- Expanded Message -->
            <div class="mt-2 sm:mt-4">
                {#if !transcriptComplete}
                    <span role="status">{language.serverJob.chatLoading}</span>
                {:else}
                    {#await getMessageFromChatMemo(expandedMessageState.selectedChatMemo) then expandedMessage}
                        {#if expandedMessage}
                            <!-- Role -->
                            <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
                                {language.hypaV3Modal.connectedMessageRoleLabel.replace("{0}", expandedMessage.role)}
                            </div>

                            <!-- Content -->
                            <textarea
                                class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
                                readonly
                                tabindex="-1"
                                value={expandedMessage.data}></textarea>
                        {:else}
                            <span class="text-sm text-red-400"
                                >{language.hypaV3Modal.connectedMessageNotFoundLabel}</span
                            >
                        {/if}
                    {:catch error}
                        <span class="text-sm text-red-400"
                            >{language.hypaV3Modal.connectedMessageLoadingError.replace("{0}", error.message)}</span
                        >
                    {/await}
                {/if}
            </div>

            <!-- Expanded Message Translation -->
            {#if transcriptComplete && expandedMessageState.translation}
                <div class="mt-2 sm:mt-4">
                    <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
                        {language.hypaV3Modal.connectedMessageTranslationLabel}
                    </div>

                    <textarea
                        class="w-full p-2 transition-colors border rounded-sm sm:p-4 min-h-40 sm:min-h-56 resize-vertical border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
                        readonly
                        tabindex="-1"
                        bind:this={expandedMessageState.translationRef}
                        value={expandedMessageState.translation}></textarea>
                </div>
            {/if}
        {/if}
    {/if}
</div>
