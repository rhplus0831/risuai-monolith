<script lang="ts">
    import * as chatStore from "src/ts/storage/chatStore.svelte";
    import { onDestroy, tick, untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import { unloadEngine } from "src/ts/process/webllm";
    import { ChevronUpIcon, ChevronDownIcon } from "@lucide/svelte";
    import { type SerializableSummary, summarize } from "src/ts/process/memory/hypav3";
    import { alertError, alertNormal, alertNormalWait } from "src/ts/alert";
    import { hypaV3ModalOpen } from "src/ts/stores.svelte";
    import { language } from "src/lang";
    import { preserveEditorDraft } from "src/ts/gui/editorDrafts.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { memoryTranscriptGate } from "src/ts/process/structuredMemory.svelte";
    import { translateHTML } from "src/ts/translator/translator";
    import { alertConfirmTwice } from "./HypaV3Modal/utils";
    import { memoryTaskActionNotice, memoryTaskStatusLine } from "./HypaV3Modal/taskStatusLine";
    import ModalHeader from "./HypaV3Modal/modal-header.svelte";
    import ModalSummaryItem from "./HypaV3Modal/modal-summary-item.svelte";
    import ModalFooter from "./HypaV3Modal/modal-footer.svelte";
    import CategoryManagerModal from "./HypaV3Modal/category-manager-modal.svelte";
    import TagManagerModal from "./HypaV3Modal/tag-manager-modal.svelte";
    import BulkEditActions from "./HypaV3Modal/bulk-edit-actions.svelte";
    import BulkResummaryResult from "./HypaV3Modal/bulk-resummary-result.svelte";

    import type {
        SummaryItemState,
        RerollPreview,
        ExpandedMessageState,
        SearchState,
        SearchResult,
        BulkResummaryState,
        BulkResummaryTarget,
        CategoryManagerState,
        TagManagerState,
        BulkEditState,
        FilterState,
        UIState,
    } from "./HypaV3Modal/types";

    import { shouldShowSummary, isGuidLike, parseSelectionInput, summaryMemos } from "./HypaV3Modal/utils";
    import type { OpenAIChat } from "src/ts/process/index.svelte";

    import {
        type ChatRef,
        currentChatRef,
        findChat,
        isActiveChat,
        setChatMeta,
        selectedChat,
    } from "src/ts/storage/chatStore.svelte";
    import { chatStatusKey, generatingChatKeys } from "src/ts/process/chatStatus.svelte";
    import {
        cancelMemoryTask,
        memoryTaskAwaitingSync,
        memoryTaskFenced,
        memoryTaskNeedsRevisionPoll,
        memoryTaskPendingManual,
        memoryTaskRequestPending,
        memoryTaskStatus,
        startMemoryTask,
        type MemoryTaskActionResult,
    } from "src/ts/process/memoryTasks.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import { capturePluginContext } from "src/ts/plugins/apiV3/pluginContext";
    import type { SerializableHypaV3Data } from "src/ts/process/memory/hypav3";
    import { remapHypaV3Metrics, summaryKey } from "../../../shared/memory.ts";
    import { isSealedHypaV3Data } from "../../../shared/structuredMemory.ts";

    /**
     * The HypaV3 memory editor of the selected chat. It and its children (`HypaV3Modal/`)
     * edit a synced copy of the chat's `hypaV3Data`, and every change
     * is saved with `setChatMeta`: search, filters, categories, tags, bulk edit, resummarize and
     * reroll, reset, and the V2→V3 conversion. A send's memory data is written by the job and by the
     * background memory task, never here; while either can write, edits are refused (`memoryWriteFence`).
     *
     * - A change of the copy is saved by the saving effect. Text typed in a summary is the exception:
     *   its row holds it and `commitSummaryText` writes it once per burst, to the chat it was typed in.
     * - Opening writes nothing. The empty default of a chat without memory data stays in the copy until
     *   the first edit: this tab may be behind, and the server would take the empty value over summaries
     *   made elsewhere. A refused conversion reports no success.
     * - A replacement of the copy by another writer, or a fenced edit's undo, clears the bulk-edit
     *   selection and closes the tag manager; a bulk resummary's Apply closes it too. A fenced text
     *   edit is dropped in its row and leaves the copy, the selection and the tag manager as they are.
     * - Resummarize and reroll capture the open chat (`currentChatRef`) and its plugin context
     *   (`capturePluginContext`) when the action begins and pass them to `summarize`, so the request
     *   is that chat's whatever is selected when it runs.
     * - Closing, cancelling or replacing a bulk resummary aborts its request, and so does selecting
     *   another chat, which also removes its result. The same signal guards against late summary and
     *   translation results, including failures.
     * - Tag handlers and rendering ignore a missing summary, and a delete confirmation resolves the
     *   summary it captured by object identity before removing anything (`deleteSummaries`).
     * - Under the header: the chat's memory task status (`memoryTaskStatusLine`: queued, running
     *   `k/n`, or the last notable end with its reason), "Summarize now" (`startMemoryTask`), and,
     *   while a task is live or a manual start waits, "Cancel" (`cancelMemoryTask`). The lore editor's
     *   writes are not fenced by tasks (`src/ts/process/memoryTasks.svelte.ts`).
     */

    // The modal is the only local summary caller. Unload after queued generations finish.
    onDestroy(() => {
        void unloadEngine().catch(() => console.warn("[WebLLM] Could not unload the summary model."));
    });

    const currentChat = $derived(selectedChat());
    const taskRef = $derived(currentChatRef());
    /**
     * The selected chat's memory data as the chat holds it (read-only). A projection, which a chat can
     * still hold after another algorithm was selected, is no data here: the first edit is a real write.
     */
    const chatHypaV3Data = $derived.by(() => {
        const data = currentChat?.hypaV3Data;
        if (!data || isSealedHypaV3Data(data)) return undefined;
        // Use the same empty list for the copy and its save baseline to prevent a write on open.
        return Array.isArray(data.summaries) ? data : { ...data, summaries: [] };
    });

    // The modal and its children edit a copy of the memory data; a change of the copy is written to
    // the chat through the chat module (typed summary text once per burst, `commitSummaryText`), and
    // a change of the chat's copy from elsewhere (a summary made by a send) replaces the copy.
    //
    // While a send of this tab or a job this tab knows of runs in the chat, nothing is written: the
    // job writes the memory data from the chat as stored then (`mergeHypaV3Write`), and a whole value
    // written from this copy afterwards would drop the job's summaries. The same holds while the
    // chat's background memory task is queued or running, and until this tab holds what a task
    // committed (`memoryTaskFenced`). A refused change is undone in the copy with the notice (never
    // kept to be written later); the job's or task's write replaces the copy when it reaches the chat.

    /**
     * The notice a write of `ref`'s memory data is refused with, or null when it may be written: a
     * send of this tab (`isLocalSend`) or a job this tab knows of (`generatingChatKeys`: a followed job
     * or a server lock this tab saw) runs in it, with `chatGenerating`; or its memory task fence holds
     * (`memoryTaskFenced`), with `memoryTasks.editFenced` (reactive, except that a held revision
     * catching up alone does not notify).
     */
    function memoryWriteFence(ref: ChatRef): string | null {
        if (isLocalSend(ref, $localSends) || generatingChatKeys().has(chatStatusKey(ref))) {
            return language.chatGenerating;
        }
        return memoryTaskFenced(ref) ? language.memoryTasks.editFenced : null;
    }

    /** The memory data of a chat that has none yet. */
    function emptyHypaV3Data(): SerializableHypaV3Data {
        return {
            summaries: [],
            categories: [{ id: "", name: language.hypaV3Modal.unclassified }],
        };
    }

    // Keep DOM keys separate from the copy's object identities. A saved copy must still
    // invalidate pending confirmations and force bulk actions to re-resolve their targets.
    const rowKeys = new WeakMap<SerializableSummary, symbol>();
    function rowKey(summary: SerializableSummary) {
        let key = rowKeys.get(summary);
        if (!key) {
            key = Symbol();
            rowKeys.set(summary, key);
        }
        return key;
    }

    // Only transfer keys between matching positions. Duplicate or missing memo lists are legal.
    function reuseRows(previous: SerializableSummary[]) {
        hypaV3Data.summaries.forEach((summary, i) => {
            const before = previous[i];
            if (!before || before.text !== summary.text || summaryItemStateMap.get(before)?.hasPreview()) return;
            const memos = summaryMemos(before);
            const next = summaryMemos(summary);
            if (memos.length === next.length && memos.every((id, index) => id === next[index])) {
                rowKeys.set(summary, rowKey(before));
            }
        });
    }

    /**
     * The reroll previews, by the copy's summary. They are kept here, so a row that a filter hides or a new
     * copy rebuilds shows its preview again, also one still waiting for its answer. A preview ends with its
     * summary, its chat or this window, and when another writer changes the summary's text, which Apply
     * would undo.
     */
    const rerolls = new SvelteMap<SerializableSummary, RerollPreview>();

    /** Ends a preview its row neither applied nor cancelled: edited text stays in the list of unsaved editor drafts. */
    function endReroll(summary: SerializableSummary, conflict = false) {
        const reroll = rerolls.get(summary);
        if (!reroll) return;
        reroll.request.abort();
        if (reroll.draftId !== undefined) preserveEditorDraft(reroll.draftId, conflict);
        rerolls.delete(summary);
    }
    function endRerolls() {
        for (const summary of [...rerolls.keys()]) endReroll(summary);
    }
    onDestroy(endRerolls);

    /** Moves the previews to a new copy's summaries, each to the one with its identity and text. */
    function carryRerolls() {
        const summaries = [...hypaV3Data.summaries];
        for (const [before, reroll] of [...rerolls]) {
            const key = summaryKey(before);
            const index = summaries.findIndex((summary) => summary.text === before.text && summaryKey(summary) === key);
            if (index === -1) {
                endReroll(before, true);
            } else {
                rerolls.delete(before);
                rerolls.set(summaries.splice(index, 1)[0], reroll);
            }
        }
    }

    // Initial values; the effects below keep both in step afterwards.
    let hypaV3Data = $state<SerializableHypaV3Data>(
        untrack(() =>
            chatHypaV3Data
                ? (structuredClone($state.snapshot(chatHypaV3Data)) as SerializableHypaV3Data)
                : emptyHypaV3Data(),
        ),
    );
    let syncedHypaV3Text = untrack(() => JSON.stringify($state.snapshot(chatHypaV3Data)));
    // The `chatHypaV3Data` object the copy was last synced with. The chat store replaces the object
    // on every change, so the same object needs no comparison by text.
    let lastSource: unknown = untrack(() => chatHypaV3Data);
    const chatKey = $derived(taskRef && chatStatusKey(taskRef));
    let syncedChatKey = untrack(() => chatKey);

    // The rows' commits of typed text that still waits for its delay (`modal-summary-item.svelte`).
    const textFlushes = new Set<() => void>();
    function flushSummaryTexts() {
        for (const flush of [...textFlushes]) flush();
    }
    // A microtask later: `$state` read in a teardown is from before the update that closes the modal,
    // which would hide a change of the chat made in that update.
    onDestroy(() => queueMicrotask(flushSummaryTexts));
    // In the capture phase, so the save loop's own listeners find the text already queued.
    $effect(() => {
        window.addEventListener("beforeunload", flushSummaryTexts, true);
        window.addEventListener("pagehide", flushSummaryTexts, true);
        return () => {
            window.removeEventListener("beforeunload", flushSummaryTexts, true);
            window.removeEventListener("pagehide", flushSummaryTexts, true);
        };
    });

    $effect.pre(() => {
        const key = chatKey;
        const source = chatHypaV3Data;
        untrack(() => {
            if (source === lastSource && key === syncedChatKey) return;
            if (key !== syncedChatKey) {
                // Typed text goes to the chat it was typed in, and that chat's bulk resummary and rerolls end.
                flushSummaryTexts();
                cancelBulkResummary();
                endRerolls();
            }
            const text = JSON.stringify($state.snapshot(source));
            if (text !== syncedHypaV3Text || key !== syncedChatKey) {
                const previous = hypaV3Data.summaries;
                syncedHypaV3Text = text;
                hypaV3Data = text === undefined ? emptyHypaV3Data() : JSON.parse(text);
                if (key === syncedChatKey) reuseRows(previous);
                carryRerolls();
                syncedChatKey = key;
                bulkEditState.selectedSummaries = new Set();
                closeTagManager();
            }
            lastSource = source;
        });
    });

    /**
     * Writes the copy (`snapshot`, with `text` as its JSON) to `ref` and notes the object the chat
     * holds afterwards (a clone), so the write is not read back and compared.
     */
    function saveCopy(ref: ChatRef, snapshot: SerializableHypaV3Data, text: string) {
        syncedHypaV3Text = text;
        setChatMeta(ref, { hypaV3Data: snapshot });
        lastSource = findChat(ref)?.hypaV3Data;
    }

    $effect(() => {
        const snapshot = $state.snapshot(hypaV3Data);
        const text = JSON.stringify(snapshot);
        const ref = currentChatRef();
        const fence = ref === null ? null : memoryWriteFence(ref);
        untrack(() => {
            if (text === syncedHypaV3Text || text === undefined || !ref) {
                return;
            }
            // The empty default is not an edit.
            const chatText = syncedHypaV3Text ?? JSON.stringify(emptyHypaV3Data());
            if (text === chatText) {
                return;
            }
            if (fence !== null) {
                alertError(fence);
                hypaV3Data = JSON.parse(chatText);
                carryRerolls();
                bulkEditState.selectedSummaries = new Set();
                closeTagManager();
                return;
            }
            saveCopy(ref, snapshot, text);
        });
    });

    /** The selected chat when its memory may be edited now; else null, with the fence's notice. */
    function beginSummaryTextEdit(): ChatRef | null {
        const ref = currentChatRef();
        const fence = ref && memoryWriteFence(ref);
        if (fence) {
            alertError(fence);
            return null;
        }
        return ref;
    }

    /**
     * Sets a summary's typed text in the copy and writes the copy to `ref`, the chat it was typed in.
     * Nothing happens when the copy is another chat's, the chat is in the trash, the chat's memory
     * data is not what the copy was synced with (another writer's change has not reached the copy,
     * and the whole list written from it would undo that change), or the copy no longer holds
     * `summary`. While fenced, the notice is shown and nothing changes.
     */
    function commitSummaryText(ref: ChatRef, summary: SerializableSummary, text: string) {
        if (
            chatStatusKey(ref) !== syncedChatKey ||
            !isActiveChat(ref) ||
            findChat(ref)?.hypaV3Data !== lastSource ||
            !hypaV3Data.summaries.includes(summary) ||
            text === summary.text
        ) {
            return;
        }
        const fence = memoryWriteFence(ref);
        if (fence !== null) {
            alertError(fence);
            return;
        }
        summary.text = text;
        const snapshot = $state.snapshot(hypaV3Data);
        saveCopy(ref, snapshot, JSON.stringify(snapshot));
    }

    /**
     * Writes new memory data to the supplied chat, or the selected chat (the copy follows). False when nothing was written:
     * no chat, or it is fenced (`memoryWriteFence`; with the notice).
     */
    function writeHypaV3Data(data: SerializableHypaV3Data, ref = currentChatRef()): boolean {
        if (!ref) {
            return false;
        }
        const fence = untrack(() => memoryWriteFence(ref));
        if (fence !== null) {
            alertError(fence);
            return false;
        }
        setChatMeta(ref, { hypaV3Data: data });
        return true;
    }

    // The selected chat's background memory task: its status line and the manual controls.
    const transcript = memoryTranscriptGate(() => taskRef, chatStore);
    const taskStatus = $derived(taskRef ? memoryTaskStatus(taskRef) : null);
    const taskLive = $derived(taskStatus?.state === "queued" || taskStatus?.state === "running");
    const taskPendingManual = $derived(taskRef ? memoryTaskPendingManual(taskRef) : false);
    const taskRequestPending = $derived(taskRef ? memoryTaskRequestPending(taskRef) : false);
    // A held revision catching up notifies nothing: while the fence only waits for it, check again
    // every second so the line and the fence state follow without an edit.
    let syncCheck = $state(0);
    $effect(() => {
        syncCheck;
        if (!taskRef || !memoryTaskNeedsRevisionPoll(taskRef)) {
            return;
        }
        const timer = setTimeout(() => (syncCheck += 1), 1000);
        return () => clearTimeout(timer);
    });
    const taskAwaitingSync = $derived.by(() => {
        syncCheck;
        return taskRef !== null && memoryTaskAwaitingSync(taskRef);
    });
    const readOnly = $derived.by(() => {
        syncCheck;
        return taskRef !== null && memoryWriteFence(taskRef) !== null;
    });

    const taskStatusLine = $derived(memoryTaskStatusLine(taskStatus));

    /**
     * Shows the notice of a start or cancel that did not simply run. A start refused before it reached
     * the server says why: local changes a conflict discarded (`memoryTasks.discarded`), changes the
     * server refused (`serverJob.refusedDraft`), or a send in the chat; `pendingManual` says the next
     * reply in the chat hands it off.
     */
    function showMemoryTaskResult(result: MemoryTaskActionResult, action: "start" | "cancel") {
        const notice = memoryTaskActionNotice(result, action);
        if (!notice) return;
        if (notice.kind === "normal") alertNormal(notice.text);
        else alertError(notice.text);
    }

    async function handleSummarizeNow() {
        const ref = currentChatRef();
        if (ref) {
            showMemoryTaskResult(await startMemoryTask(ref), "start");
        }
    }

    async function handleCancelMemoryTask() {
        const ref = currentChatRef();
        if (ref) {
            showMemoryTaskResult(await cancelMemoryTask(ref), "cancel");
        }
    }

    let categories = $derived(
        (() => {
            const savedCategories = hypaV3Data.categories || [];
            const uncategorized = { id: "", name: language.hypaV3Modal.unclassified };

            const hasUncategorized = savedCategories.some((c) => c.id === "");

            if (hasUncategorized) {
                return [uncategorized, ...savedCategories.filter((c) => c.id !== "")];
            } else {
                return [uncategorized, ...savedCategories];
            }
        })(),
    );

    let summaryItemStateMap = new WeakMap<SerializableSummary, SummaryItemState>();
    let expandedMessageState = $state<ExpandedMessageState>(null);
    let searchState = $state<SearchState>(null);
    let filterSelected = $state(false);
    let bulkResummaryState = $state<BulkResummaryState | null>(null);
    let bulkResummaryRequest: AbortController | undefined;
    $effect(() => () => bulkResummaryRequest?.abort());

    function beginBulkResummary() {
        bulkResummaryRequest?.abort();
        bulkResummaryRequest = new AbortController();
        const chatRef = currentChatRef();
        return { chatRef, pluginContext: capturePluginContext(chatRef), signal: bulkResummaryRequest.signal };
    }

    /**
     * Whether a bulk request's answer no longer applies: it was aborted, or another chat is selected
     * (the effect that ends the request on a chat switch may not have run yet).
     */
    function bulkResummaryEnded(context: ReturnType<typeof beginBulkResummary>) {
        const current = currentChatRef();
        return (
            context.signal.aborted ||
            current?.chaId !== context.chatRef?.chaId ||
            current?.chatId !== context.chatRef?.chatId
        );
    }

    let categoryManagerState = $state<CategoryManagerState>({
        isOpen: false,
        editingCategory: null,
        selectedCategoryFilter: "all",
    });

    let tagManagerState = $state<TagManagerState>({
        isOpen: false,
        currentSummaryIndex: -1,
        editingTag: "",
        editingTagIndex: -1,
    });

    let bulkEditState = $state<BulkEditState>({
        isEnabled: false,
        selectedSummaries: new Set(),
        selectedCategory: "",
        bulkSelectInput: "",
    });

    let filterState = $state<FilterState>({
        showImportantOnly: false,
        selectedCategoryFilter: "all",
    });

    let uiState = $state<UIState>({
        collapsedSummaries: new Set(),
        dropdownOpen: false,
    });

    $effect.pre(() => {
        hypaV3Data?.summaries?.length;
        filterSelected;

        untrack(() => {
            expandedMessageState = null;
            searchState = null;

            uiState.collapsedSummaries = new Set(hypaV3Data.summaries.map((_, index) => index));
        });
    });

    $effect(() => {
        if ($hypaV3ModalOpen) {
            const currentImportantCount = untrack(() => hypaV3Data.summaries.filter((s) => s.isImportant).length);

            if (currentImportantCount > 0) {
                categoryManagerState.selectedCategoryFilter = "all";
                filterState.selectedCategoryFilter = "all";
                filterState.showImportantOnly = true;
            } else {
                categoryManagerState.selectedCategoryFilter = "";
                filterState.selectedCategoryFilter = "";
                filterState.showImportantOnly = false;
            }
        }
    });

    function handleToggleSummarySelection(summaryIndex: number) {
        const newSelection = new Set(bulkEditState.selectedSummaries);
        if (newSelection.has(summaryIndex)) {
            newSelection.delete(summaryIndex);
        } else {
            newSelection.add(summaryIndex);
        }
        bulkEditState.selectedSummaries = newSelection;
    }

    function handleOpenTagManager(summaryIndex: number) {
        if (!hypaV3Data.summaries[summaryIndex]) return;
        tagManagerState.currentSummaryIndex = summaryIndex;
        tagManagerState.isOpen = true;
    }

    function closeTagManager() {
        tagManagerState.isOpen = false;
        tagManagerState.currentSummaryIndex = -1;
        tagManagerState.editingTag = "";
        tagManagerState.editingTagIndex = -1;
    }

    /**
     * The last selection's `metrics` (indices into the summaries) moved through `map` before a change
     * of the list made here, so its badges stay on their summaries; a summary that leaves loses them.
     */
    function moveMetrics(map: (index: number) => number | undefined) {
        if (hypaV3Data.metrics) {
            hypaV3Data.metrics = remapHypaV3Metrics(
                $state.snapshot(hypaV3Data.metrics),
                hypaV3Data.summaries.length,
                map,
            );
        }
    }

    /**
     * Removes `target` (by object identity; nothing when the copy no longer holds it), or every summary
     * after it. Deleted selection indexes are dropped and later ones shift down, the last selection's
     * badges move with their summaries, and a tag manager whose summary is deleted or shifts closes
     * and resets its editing state (`closeTagManager`).
     */
    function deleteSummaries(target: SerializableSummary, after: boolean) {
        const index = hypaV3Data.summaries.indexOf(target);
        if (index === -1) return;
        const start = after ? index + 1 : index;
        const count = after ? hypaV3Data.summaries.length - start : 1;
        if (count <= 0) return;
        bulkEditState.selectedSummaries = new Set(
            [...bulkEditState.selectedSummaries]
                .filter((index) => index < start || index >= start + count)
                .map((index) => (index < start ? index : index - count)),
        );
        if (tagManagerState.currentSummaryIndex >= start) closeTagManager();
        moveMetrics((index) => (index < start ? index : index >= start + count ? index - count : undefined));
        for (const summary of hypaV3Data.summaries.splice(start, count)) endReroll(summary);
    }

    // Search functionality
    function onSearch(e: KeyboardEvent) {
        if (e.key === "Enter") {
            if (!searchState || !searchState.query.trim()) return;

            // Perform search
            performSearch(searchState.query, e.shiftKey);
        }
    }

    function performSearch(query: string, backward: boolean = false) {
        if (!searchState) return;

        // Reset results if query changed
        if (searchState.results.length === 0) {
            searchState.results = findAllMatches(query);
            searchState.currentResultIndex = -1;
        }

        // Navigate to next/previous result
        const result = getNextSearchResult(backward);
        if (result) {
            navigateToSearchResult(result);
        }
    }

    function findAllMatches(query: string): SearchResult[] {
        const results: SearchResult[] = [];
        const lowerQuery = query.toLowerCase();

        hypaV3Data.summaries.forEach((summary, summaryIndex) => {
            // Search in summary text
            const summaryText = summary.text.toLowerCase();
            let index = 0;
            while ((index = summaryText.indexOf(lowerQuery, index)) !== -1) {
                results.push({
                    type: "summary",
                    summaryIndex,
                    start: index,
                    end: index + query.length,
                });
                index += query.length;
            }

            // Search in chat memos (if they're GUIDs)
            if (isGuidLike(query)) {
                summaryMemos(summary).forEach((chatMemo, memoIndex) => {
                    if (typeof chatMemo === "string" && chatMemo.toLowerCase().includes(lowerQuery)) {
                        results.push({
                            type: "chatmemo",
                            summaryIndex,
                            memoIndex,
                        });
                    }
                });
            }
        });

        return results;
    }

    /**
     * The summaries a bulk resummary merges, found in the current copy (in index order): each by
     * object while the copy still holds it, else, when its identity (`summaryKey`) was unique at the
     * selection, the one summary that has it now. Null when the chat is no longer the selected one, or
     * a summary is gone or ambiguous: the copy can be replaced during the summarization await (a job's
     * memory write, a change from another tab), and the indices captured before it would name other
     * summaries. Apply and Retry refuse a null with `hypaV3Modal.bulkResummaryTargetsGone` and change
     * nothing; the result stays shown until Cancel or until another chat is selected. Apply also refuses
     * when a summary's text is no longer the one the request sent. Retry sends the text as it is then.
     */
    function resolveBulkTargets(state: BulkResummaryState): BulkResummaryTarget[] | null {
        const ref = currentChatRef();
        if (!ref || chatStatusKey(ref) !== state.chatKey) {
            return null;
        }
        const summaries = hypaV3Data.summaries;
        const keys = summaries.map((summary) => summaryKey(summary));
        const resolved: BulkResummaryTarget[] = [];
        for (const target of state.targets) {
            let found = summaries.indexOf(target.summary);
            if (found === -1 && target.unique) {
                const matches = keys.flatMap((other, i) => (other === target.key ? [i] : []));
                found = matches.length === 1 ? matches[0] : -1;
            }
            if (found === -1 || resolved.some((other) => other.index === found)) {
                return null;
            }
            resolved.push({ ...target, index: found, summary: summaries[found] });
        }
        return resolved.sort((a, b) => a.index - b.index);
    }

    /**
     * Merges the selected summaries (two or more) into one summary request. The selection is kept as
     * `BulkResummaryState.targets` (each by object and `summaryKey`), which Apply and Retry resolve
     * again in the copy as it is then (`resolveBulkTargets`).
     */
    async function resummarizeBulkSelected() {
        if (bulkEditState.selectedSummaries.size < 2) return;

        const sortedIndices = Array.from(bulkEditState.selectedSummaries).sort((a, b) => a - b);
        if (sortedIndices.some((index) => !hypaV3Data.summaries[index])) return;
        // The selection by object and identity, resolved again in the copy at Apply and Retry.
        const keys = hypaV3Data.summaries.map((summary) => summaryKey(summary));
        const targets: BulkResummaryTarget[] = sortedIndices.map((index) => ({
            index,
            summary: hypaV3Data.summaries[index],
            text: hypaV3Data.summaries[index].text,
            key: keys[index],
            unique: keys.filter((key) => key === keys[index]).length === 1,
        }));
        // The open chat when the action began: the summary request is that chat's, whatever is selected when it runs.
        const summarizeContext = beginBulkResummary();
        const chatKey = summarizeContext.chatRef ? chatStatusKey(summarizeContext.chatRef) : null;

        try {
            bulkResummaryState = {
                isProcessing: true,
                result: null,
                chatKey,
                targets,
                mergedChatMemos: [],
                isTranslating: false,
                translation: null,
            };

            const selectedSummaryTexts = sortedIndices.map((index) => hypaV3Data.summaries[index].text);

            const oaiMessages: OpenAIChat[] = selectedSummaryTexts.map((text) => ({
                role: "user",
                content: text,
            }));

            const mergedChatMemos: (string | null)[] = [];
            for (const index of sortedIndices) {
                const summary = hypaV3Data.summaries[index];
                mergedChatMemos.push(...summaryMemos(summary));
            }

            const uniqueChatMemos = [...new Set(mergedChatMemos)];

            const resummary = await summarize(oaiMessages, true, summarizeContext);
            if (bulkResummaryEnded(summarizeContext)) return;

            bulkResummaryState = {
                isProcessing: false,
                result: resummary,
                chatKey,
                targets,
                mergedChatMemos: uniqueChatMemos,
                isTranslating: false,
                translation: null,
            };
        } catch (error) {
            if (bulkResummaryEnded(summarizeContext)) return;
            console.error("Re-summarize Failed:", error);
            bulkResummaryState = null;
            await alertNormalWait(`Re-summarize Failed: ${error.message || error}`);
        }
    }

    async function applyBulkResummary() {
        if (!bulkResummaryState || !bulkResummaryState.result) return;

        const targets = resolveBulkTargets(bulkResummaryState);
        // The result was made from the texts sent: it would undo a correction made since.
        if (!targets || targets.some(({ summary, text }) => summary.text !== text)) {
            alertError(language.hypaV3Modal.bulkResummaryTargetsGone);
            return;
        }
        const minIndex = targets[0].index;
        for (const { summary } of targets) endReroll(summary);
        closeTagManager();
        // The merged summary is new: no target keeps the last selection's badges. The first target's
        // place stays (the merge goes there); the later targets leave.
        const merged = new Set(targets.map((target) => target.index));
        const removed = targets.slice(1).map((target) => target.index);
        moveMetrics((index) =>
            merged.has(index) ? undefined : index - removed.filter((other) => other < index).length,
        );

        hypaV3Data.summaries[minIndex] = {
            text: bulkResummaryState.result,
            chatMemos: bulkResummaryState.mergedChatMemos,
            isImportant: hypaV3Data.summaries[minIndex].isImportant,
            categoryId: hypaV3Data.summaries[minIndex].categoryId,
            tags: hypaV3Data.summaries[minIndex].tags,
        };

        for (let i = targets.length - 1; i > 0; i--) {
            hypaV3Data.summaries.splice(targets[i].index, 1);
        }

        uiState.collapsedSummaries = new Set(hypaV3Data.summaries.map((_, index) => index));

        cancelBulkResummary();
    }

    async function rerollBulkResummary() {
        if (!bulkResummaryState) return;

        const targets = resolveBulkTargets(bulkResummaryState);
        if (!targets) {
            alertError(language.hypaV3Modal.bulkResummaryTargetsGone);
            return;
        }
        const summarizeContext = beginBulkResummary();

        try {
            bulkResummaryState = {
                ...bulkResummaryState,
                isProcessing: true,
                result: null,
                targets: targets.map((target) => ({ ...target, text: target.summary.text })),
                isTranslating: false,
                translation: null,
            };

            const selectedSummaryTexts = targets.map(({ index }) => hypaV3Data.summaries[index].text);

            const oaiMessages: OpenAIChat[] = selectedSummaryTexts.map((text) => ({
                role: "user",
                content: text,
            }));

            const resummary = await summarize(oaiMessages, true, summarizeContext);
            if (bulkResummaryEnded(summarizeContext)) return;

            bulkResummaryState = {
                ...bulkResummaryState,
                isProcessing: false,
                result: resummary,
                isTranslating: false,
                translation: null,
            };
        } catch (error) {
            if (bulkResummaryEnded(summarizeContext)) return;
            console.error("Re-summarize Retry Failed:", error);
            bulkResummaryState = null;
            await alertNormalWait(`Re-summarize Retry Failed: ${error.message || error}`);
        }
    }

    function cancelBulkResummary() {
        bulkResummaryRequest?.abort();
        bulkResummaryRequest = undefined;
        bulkResummaryState = null;
        bulkEditState.selectedSummaries = new Set();
    }

    async function toggleBulkResummaryTranslation(regenerate: boolean = false) {
        if (!bulkResummaryState || !bulkResummaryState.result) return;

        if (bulkResummaryState.isTranslating) return;

        if (bulkResummaryState.translation) {
            bulkResummaryState.translation = null;
            return;
        }

        const signal = bulkResummaryRequest?.signal;
        bulkResummaryState.isTranslating = true;
        bulkResummaryState.translation = "Loading...";

        try {
            const result = await translateHTML(bulkResummaryState.result, false, "", -1, regenerate);

            if (!signal?.aborted && bulkResummaryState) {
                bulkResummaryState.translation = result;
            }
        } catch (error) {
            if (!signal?.aborted && bulkResummaryState) {
                bulkResummaryState.translation = `Translation failed: ${error}`;
            }
        } finally {
            if (!signal?.aborted && bulkResummaryState) {
                bulkResummaryState.isTranslating = false;
            }
        }
    }

    async function handleResetData() {
        const ref = currentChatRef();
        if (!ref) return;
        if (
            await alertConfirmTwice(
                language.hypaV3Modal.resetConfirmMessage,
                language.hypaV3Modal.resetConfirmSecondMessage,
            )
        ) {
            const current = currentChatRef();
            if (current?.chaId !== ref.chaId || current?.chatId !== ref.chatId) return;
            writeHypaV3Data({ summaries: [] }, ref);
        }
    }

    function handleToggleBulkEditMode() {
        bulkEditState.isEnabled = !bulkEditState.isEnabled;
        if (!bulkEditState.isEnabled) {
            bulkEditState.selectedSummaries = new Set();
        }
    }

    function handleBulkEditClearSelection() {
        bulkEditState.selectedSummaries = new Set();
    }

    function handleBulkEditUpdateSelectedCategory(categoryId: string) {
        bulkEditState.selectedCategory = categoryId;
    }

    function handleBulkEditUpdateBulkSelectInput(input: string) {
        bulkEditState.bulkSelectInput = input;
    }

    function handleBulkEditApplyCategory() {
        if (bulkEditState.selectedSummaries.size === 0) return;

        for (const summaryIndex of bulkEditState.selectedSummaries) {
            hypaV3Data.summaries[summaryIndex].categoryId = bulkEditState.selectedCategory || undefined;
        }

        handleBulkEditClearSelection();
    }

    function handleBulkEditToggleImportant() {
        if (bulkEditState.selectedSummaries.size === 0) return;
        const selectedIndices = Array.from(bulkEditState.selectedSummaries);
        const hasNonImportant = selectedIndices.some((index) => !hypaV3Data.summaries[index].isImportant);

        selectedIndices.forEach((index) => {
            const summary = hypaV3Data.summaries[index];
            hasNonImportant ? (summary.isImportant = true) : (summary.isImportant = false);
        });
        handleBulkEditClearSelection();
    }

    function handleBulkEditParseAndSelectSummaries() {
        if (!bulkEditState.bulkSelectInput.trim()) return;

        const newSelection = parseSelectionInput(bulkEditState.bulkSelectInput, hypaV3Data.summaries.length);
        const filteredSelection = new Set<number>();

        for (const index of newSelection) {
            if (
                shouldShowSummary(
                    hypaV3Data.summaries[index],
                    index,
                    filterState.showImportantOnly,
                    filterState.selectedCategoryFilter,
                )
            ) {
                filteredSelection.add(index);
            }
        }

        bulkEditState.selectedSummaries = filteredSelection;
        bulkEditState.bulkSelectInput = "";
    }

    function handleOpenCategoryManager() {
        categoryManagerState.isOpen = true;
    }

    function handleCategoryFilter(categoryId: string) {
        filterState.selectedCategoryFilter = categoryId;
    }

    function handleToggleCollapse(summaryIndex: number) {
        const newCollapsed = new Set(uiState.collapsedSummaries);
        if (newCollapsed.has(summaryIndex)) {
            newCollapsed.delete(summaryIndex);
        } else {
            newCollapsed.add(summaryIndex);
        }
        uiState.collapsedSummaries = newCollapsed;
    }

    function getNextSearchResult(backward: boolean): SearchResult | null {
        if (!searchState || searchState.results.length === 0) return null;

        let nextIndex: number;

        if (searchState.requestedSearchFromIndex !== -1) {
            const fromSummaryIndex = searchState.requestedSearchFromIndex;

            nextIndex = backward
                ? searchState.results.findLastIndex((r) => r.summaryIndex <= fromSummaryIndex)
                : searchState.results.findIndex((r) => r.summaryIndex >= fromSummaryIndex);

            if (nextIndex === -1) {
                nextIndex = backward ? searchState.results.length - 1 : 0;
            }

            searchState.requestedSearchFromIndex = -1;
        } else {
            const delta = backward ? -1 : 1;

            nextIndex =
                (searchState.currentResultIndex + delta + searchState.results.length) % searchState.results.length;
        }

        searchState.currentResultIndex = nextIndex;
        return searchState.results[nextIndex];
    }

    async function navigateToSearchResult(result: SearchResult) {
        const search = searchState;
        const summary = hypaV3Data.summaries[result.summaryIndex];
        if (!search || !summary) return;
        if (result.type === "chatmemo" && uiState.collapsedSummaries.has(result.summaryIndex)) {
            handleToggleCollapse(result.summaryIndex);
        }

        // The active result can reveal a filtered row and expand its connected messages.
        await tick();
        if (searchState !== search || search.results[search.currentResultIndex] !== result) return;
        const item = summaryItemStateMap.get(summary);

        if (result.type === "summary") {
            const textarea = item?.originalRef;
            if (!textarea) return;
            textarea.scrollIntoView({ behavior: "instant", block: "center" });
            if (result.start === result.end) return;
            textarea.setSelectionRange(result.start, result.end);
            scrollToSelection(textarea);

            if (!("ontouchend" in window)) {
                textarea.readOnly = true;
                search.isNavigating = true;
                try {
                    textarea.focus();
                } finally {
                    search.isNavigating = false;
                }
                window.setTimeout(() => {
                    if (searchState === search) search.ref?.focus();
                    textarea.readOnly = readOnly; // A memory write fence may have arrived during the highlight.
                }, 300);
            }
        } else {
            const button = item?.chatMemoRefs?.[result.memoIndex];
            if (!button) return;
            button.scrollIntoView({ behavior: "instant", block: "center" });
            button.classList.add("ring-2", "ring-zinc-500");
            window.setTimeout(() => {
                button.classList.remove("ring-2", "ring-zinc-500");
            }, 1000);
        }
    }

    function scrollToSelection(textarea: HTMLTextAreaElement) {
        const { selectionStart, selectionEnd } = textarea;

        if (selectionStart === null || selectionEnd === null || selectionStart === selectionEnd) {
            return; // Exit if there is no selected text
        }

        // Calculate the text before the selected position based on the textarea's text
        const textBeforeSelection = textarea.value.substring(0, selectionStart);

        // Use a temporary DOM element to calculate the exact position of the selected text
        const tempDiv = document.createElement("div");
        tempDiv.style.position = "absolute";
        tempDiv.style.whiteSpace = "pre-wrap";
        tempDiv.style.overflowWrap = "break-word";
        tempDiv.style.font = window.getComputedStyle(textarea).font;
        tempDiv.style.width = `${textarea.offsetWidth}px`;
        tempDiv.style.visibility = "hidden"; // Set it to be invisible

        tempDiv.textContent = textBeforeSelection;
        document.body.appendChild(tempDiv);

        // Calculate the position of the selected text within the textarea
        const selectionTop = tempDiv.offsetHeight;
        document.body.removeChild(tempDiv);

        // Adjust the scroll so that the selected text is centered on the screen
        textarea.scrollTop = selectionTop - textarea.clientHeight / 2;
    }

    function isSummaryVisible(index: number): boolean {
        const summary = hypaV3Data.summaries[index];

        // Search covers all summaries. Reveal just the current match without changing any filters.
        if (searchState?.results[searchState.currentResultIndex]?.summaryIndex === index) return true;
        return (
            shouldShowSummary(summary, index, filterState.showImportantOnly, filterState.selectedCategoryFilter) &&
            (!filterSelected ||
                !hypaV3Data.metrics ||
                hypaV3Data.metrics.lastImportantSummaries.includes(index) ||
                hypaV3Data.metrics.lastRecentSummaries.includes(index) ||
                hypaV3Data.metrics.lastSimilarSummaries.includes(index) ||
                hypaV3Data.metrics.lastRandomSummaries.includes(index))
        );
    }

    function isHypaV2ConversionPossible(): boolean {
        const chat = selectedChat();

        return (chatHypaV3Data?.summaries.length ?? 0) === 0 && chat?.hypaV2Data != null;
    }

    function convertHypaV2ToV3(): { success: boolean; error?: string } {
        try {
            const chat = selectedChat();
            const hypaV2Data = chat.hypaV2Data;

            if (chatHypaV3Data?.summaries.length > 0) {
                return {
                    success: false,
                    error: "HypaV3 data already exists.",
                };
            }

            if (!hypaV2Data) {
                return {
                    success: false,
                    error: "HypaV2 data not found.",
                };
            }

            if (hypaV2Data.mainChunks.length === 0) {
                return {
                    success: false,
                    error: "No main chunks found.",
                };
            }

            for (let i = 0; i < hypaV2Data.mainChunks.length; i++) {
                const mainChunk = hypaV2Data.mainChunks[i];

                if (!Array.isArray(mainChunk.chatMemos)) {
                    return {
                        success: false,
                        error: `Chunk ${i}'s chatMemos is not an array.`,
                    };
                }

                if (mainChunk.chatMemos.length === 0) {
                    return {
                        success: false,
                        error: `Chunk ${i}'s chatMemos is empty.`,
                    };
                }
            }

            const newHypaV3Data = {
                summaries: hypaV2Data.mainChunks.map((mainChunk) => ({
                    text: mainChunk.text,
                    chatMemos: [...mainChunk.chatMemos],
                    isImportant: false,
                })),
            };

            // Refused while the chat is fenced (the notice is shown).
            if (!writeHypaV3Data(newHypaV3Data)) {
                return { success: false };
            }

            return {
                success: true,
            };
        } catch (error) {
            return {
                success: false,
                error: `Error occurred: ${error.message}`,
            };
        }
    }
</script>

<!-- Modal Backdrop -->
<div class="fixed inset-0 z-40 p-1 sm:p-2 bg-black/50">
    <!-- Modal Wrapper -->
    <div class="flex justify-center w-full h-full">
        <!-- Modal Window -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
            class="flex flex-col w-full max-w-3xl p-3 rounded-lg sm:p-6 bg-zinc-900 {hypaV3Data.summaries.length === 0
                ? 'h-fit'
                : 'h-full'}"
            onclickcapture={flushSummaryTexts}
            onclick={(e) => {
                e.stopPropagation();
                uiState.dropdownOpen = false;
            }}
        >
            <!-- Header -->
            <ModalHeader
                {readOnly}
                bind:searchState
                bind:filterImportant={filterState.showImportantOnly}
                bind:dropdownOpen={uiState.dropdownOpen}
                bind:filterSelected
                {bulkEditState}
                {categoryManagerState}
                {filterState}
                onResetData={handleResetData}
                onToggleBulkEditMode={handleToggleBulkEditMode}
                onOpenCategoryManager={handleOpenCategoryManager}
            />

            {#if !transcript.complete}
                {@const detail = transcript.failure}
                <div class="flex items-center gap-2 text-sm text-textcolor2" role="status">
                    <span
                        >{detail === null
                            ? language.serverJob.chatLoading
                            : language.chatLoadFailed.replace("{0}", () => detail)}</span
                    >
                    {#if detail !== null}
                        <Button size="sm" styled="outlined" onclick={transcript.retry}>{language.chatLoadRetry}</Button>
                    {/if}
                </div>
            {/if}

            <!-- Background memory task -->
            {#if taskRef}
                <div
                    class="flex flex-wrap items-center gap-2 px-1 py-2 text-sm text-textcolor2"
                    data-risu-memory-task={taskStatus?.state ?? "none"}
                >
                    <div class="flex min-w-0 flex-1 flex-col gap-1">
                        {#if taskStatusLine}
                            <span role="status">{taskStatusLine}</span>
                        {/if}
                        {#if taskAwaitingSync}
                            <span role="status" data-risu-memory-task-sync>{language.memoryTasks.awaitingSync}</span>
                        {/if}
                        {#if taskPendingManual}
                            <span role="status">{language.memoryTasks.pendingManual}</span>
                        {/if}
                    </div>
                    <button
                        type="button"
                        class="rounded-md bg-darkbutton px-3 py-1 text-textcolor transition-colors hover:bg-selected disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={taskLive || taskRequestPending}
                        onclick={handleSummarizeNow}
                        data-risu-memory-task-start
                    >
                        {language.memoryTasks.summarizeNow}
                    </button>
                    {#if taskLive || taskPendingManual}
                        <button
                            type="button"
                            class="rounded-md bg-darkbutton px-3 py-1 text-textcolor transition-colors hover:bg-selected disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={taskRequestPending}
                            onclick={handleCancelMemoryTask}
                            data-risu-memory-task-cancel
                        >
                            {language.memoryTasks.cancel}
                        </button>
                    {/if}
                </div>
            {/if}

            <!-- Scrollable Container -->
            <div class="flex flex-col gap-2 overflow-y-auto sm:gap-4" tabindex="-1">
                {#if hypaV3Data.summaries.length === 0}
                    <!-- Conversion Section -->
                    {#if isHypaV2ConversionPossible()}
                        <div class="flex flex-col p-2 border rounded-lg sm:p-4 border-zinc-700 bg-zinc-800/50">
                            <div class="flex flex-col items-center">
                                <div class="my-1 text-center sm:my-2 text-zinc-300">
                                    {language.hypaV3Modal.convertLabel}
                                </div>
                                <button
                                    class="px-4 py-2 my-1 font-semibold transition-colors rounded-md sm:my-2 text-zinc-300 bg-zinc-700 hover:bg-zinc-500 disabled:opacity-50 disabled:cursor-not-allowed"
                                    disabled={readOnly}
                                    tabindex="-1"
                                    onclick={async () => {
                                        const conversionResult = convertHypaV2ToV3();

                                        if (conversionResult.success) {
                                            await alertNormalWait(language.hypaV3Modal.convertSuccessMessage);
                                        } else if (conversionResult.error) {
                                            await alertNormalWait(
                                                language.hypaV3Modal.convertErrorMessage.replace(
                                                    "{0}",
                                                    conversionResult.error,
                                                ),
                                            );
                                        }
                                    }}
                                >
                                    {language.hypaV3Modal.convertButton}
                                </button>
                            </div>
                        </div>
                    {:else}
                        <div class="p-4 text-center sm:p-3 md:p-4 text-zinc-400">
                            {language.hypaV3Modal.noSummariesLabel}
                        </div>
                    {/if}

                    <!-- Search Bar -->
                {:else if searchState}
                    <div class="sticky top-0 p-2 sm:p-3 bg-zinc-800">
                        <div class="flex items-center gap-2">
                            <div class="relative flex items-center flex-1">
                                <form
                                    class="w-full"
                                    onsubmit={(e) => {
                                        e.preventDefault();
                                        onSearch({ key: "Enter" } as KeyboardEvent);
                                    }}
                                >
                                    <input
                                        class="w-full px-2 py-2 border rounded-sm sm:px-4 sm:py-3 border-zinc-700 focus:outline-hidden focus:ring-2 focus:ring-zinc-500 text-zinc-200 bg-zinc-900"
                                        placeholder={language.hypaV3Modal.searchPlaceholder}
                                        bind:this={searchState.ref}
                                        bind:value={searchState.query}
                                        oninput={() => {
                                            if (searchState) {
                                                searchState.results = [];
                                                searchState.currentResultIndex = -1;
                                            }
                                        }}
                                        onkeydown={(e) => onSearch(e)}
                                    />
                                </form>

                                {#if searchState.results.length > 0}
                                    <span
                                        class="absolute right-3 top-1/2 -translate-y-1/2 px-1.5 sm:px-3 py-1 sm:py-2 rounded-sm text-sm font-semibold text-zinc-100 bg-zinc-700/65"
                                    >
                                        {searchState.currentResultIndex + 1}/{searchState.results.length}
                                    </span>
                                {/if}
                            </div>

                            <!-- Previous Button -->
                            <button
                                class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                                tabindex="-1"
                                onclick={() => {
                                    onSearch({ shiftKey: true, key: "Enter" } as KeyboardEvent);
                                }}
                            >
                                <ChevronUpIcon class="w-6 h-6" />
                            </button>

                            <!-- Next Button -->
                            <button
                                class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
                                tabindex="-1"
                                onclick={() => {
                                    onSearch({ key: "Enter" } as KeyboardEvent);
                                }}
                            >
                                <ChevronDownIcon class="w-6 h-6" />
                            </button>
                        </div>
                    </div>
                {/if}

                <!-- Summaries List -->
                {#each hypaV3Data.summaries as summary, i (rowKey(summary))}
                    {#if isSummaryVisible(i)}
                        <!-- Summary Item  -->
                        <ModalSummaryItem
                            transcriptComplete={transcript.complete}
                            {readOnly}
                            summaryIndex={i}
                            {hypaV3Data}
                            {summaryItemStateMap}
                            {rerolls}
                            bind:expandedMessageState
                            bind:searchState
                            {filterSelected}
                            {categories}
                            {bulkEditState}
                            {uiState}
                            onToggleSummarySelection={handleToggleSummarySelection}
                            onOpenTagManager={handleOpenTagManager}
                            onToggleCollapse={handleToggleCollapse}
                            onDeleteSummaries={deleteSummaries}
                            {textFlushes}
                            onBeginTextEdit={beginSummaryTextEdit}
                            onCommitText={commitSummaryText}
                        />
                    {/if}
                {/each}

                <!-- Footer -->
                <ModalFooter {hypaV3Data} transcriptComplete={transcript.complete} />
            </div>

            <!-- Bulk Resummary Result -->
            <BulkResummaryResult
                {readOnly}
                {bulkResummaryState}
                onToggleTranslation={toggleBulkResummaryTranslation}
                onReroll={rerollBulkResummary}
                onApply={applyBulkResummary}
                onCancel={cancelBulkResummary}
            />

            <!-- Bulk Edit Actions -->
            <BulkEditActions
                {readOnly}
                {bulkEditState}
                {categories}
                onResummarize={resummarizeBulkSelected}
                onClearSelection={handleBulkEditClearSelection}
                onUpdateSelectedCategory={handleBulkEditUpdateSelectedCategory}
                onUpdateBulkSelectInput={handleBulkEditUpdateBulkSelectInput}
                onApplyCategory={handleBulkEditApplyCategory}
                onToggleImportant={handleBulkEditToggleImportant}
                onParseAndSelectSummaries={handleBulkEditParseAndSelectSummaries}
            />
        </div>
    </div>
</div>

<!-- Component Modals -->
<CategoryManagerModal
    {readOnly}
    {hypaV3Data}
    bind:categoryManagerState
    bind:searchState
    {filterState}
    onCategoryFilter={handleCategoryFilter}
/>

<TagManagerModal {readOnly} {hypaV3Data} bind:tagManagerState />
