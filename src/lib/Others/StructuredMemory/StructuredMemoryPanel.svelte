<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    import type { Component } from "svelte";
    import type { MemoryPanelTabProps } from "src/ts/process/structuredMemory.svelte";

    const tabLoaders = {
        pages: lazyComponent(() => import("./PagesTab.svelte")),
        relationships: lazyComponent(() => import("./RelationshipsTab.svelte")),
        facts: lazyComponent(() => import("./FactsTab.svelte")),
        held: lazyComponent(() => import("./HeldTab.svelte")),
        timeline: lazyComponent(() => import("./TimelineTab.svelte")),
        threads: lazyComponent(() => import("./ThreadsTab.svelte")),
        unsupported: lazyComponent(() => import("./UnsupportedTab.svelte")),
        coverage: lazyComponent(() => import("./CoverageTab.svelte")),
        preview: lazyComponent(() => import("./PreviewTab.svelte")),
        log: lazyComponent(() => import("./LogTab.svelte")),
        settings: lazyComponent(() => import("./SettingsTab.svelte")),
    };

    const STORY_TAB_VALUES = ["pages", "relationships", "facts", "timeline", "threads"] as const;
    const TOOL_TAB_VALUES = ["held", "unsupported", "coverage", "preview", "log", "settings"] as const;
    const STORY_TAB_SET = new Set<keyof typeof tabLoaders>(STORY_TAB_VALUES);
    const TOOL_TAB_SET = new Set<keyof typeof tabLoaders>(TOOL_TAB_VALUES);
</script>

<script lang="ts">
    import { STRUCTURED_MEMORY_MODAL_WIDTH } from "../../../../shared/database.ts";
    import * as chatStore from "src/ts/storage/chatStore.svelte";
    import { chatEntry } from "src/ts/storage/chatStore.svelte";
    import { chatHypaV3Preset, chatMemoryEnabled } from "../../../../shared/chatMemory.ts";
    import { chatMemorySettings } from "src/ts/storage/chatMemory.svelte";
    import { RefreshCcwIcon, XIcon } from "@lucide/svelte";
    import { getAbortSignal, onDestroy, setContext, untrack } from "svelte";
    import { get } from "svelte/store";
    import { hostMode } from "src/ts/network/remoteHost";
    import { topEscapeOwner } from "src/ts/gui/dialogLayers";
    import { isImeComposing } from "src/ts/ime";
    import { createEditorDraftScope, draftScopeContext } from "src/ts/gui/editorDrafts.svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertError, alertToast } from "src/ts/alert";
    import { requestMessageJump } from "src/ts/messageSearch.svelte";
    import { chatStatusKey, generatingChatKeys, noteMemoryHealth } from "src/ts/process/chatStatus.svelte";
    import { runningGenerations } from "src/ts/process/generationProgress.svelte";
    import { isLocalSend, localSends } from "src/ts/process/localSends";
    import {
        cancelMemoryTask,
        memoryTaskAwaitingSync,
        memoryTaskNeedsRevisionPoll,
        memoryTaskFenced,
        memoryTaskRequestPending,
        memoryTaskStatus,
    } from "src/ts/process/memoryTasks.svelte";
    import {
        abandonStructuredMemoryRebuild,
        adoptStructuredMemory,
        declineStructuredMemory,
        memoryWriterNotice,
        rankMemoryStatusRows,
        memoryThreadGroup,
        memoryTranscriptGate,
        newestAssistantMessageId,
        newestMemoryReceipt,
        readStructuredMemoryContents,
        resetStructuredMemorySummaries,
        takeMemoryPanelTarget,
        type MemoryPanelTarget,
        type MemoryStatusRow,
        type StructuredMemoryResult,
    } from "src/ts/process/structuredMemory.svelte";
    import { findCharacter } from "src/ts/storage/characterStore.svelte";
    import {
        chatInstallVersion,
        chatOwnerToken,
        currentChatRef,
        findChat,
        markChatStale,
        type ChatRef,
    } from "src/ts/storage/chatStore.svelte";
    import { refreshStaleChat } from "src/ts/storage/resourceSync.svelte";
    import { setChatOpen } from "src/ts/storage/selection.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { hypaV3ModalOpen } from "src/ts/stores.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import {
        isAsymmetricMemoryFact,
        normalizeStructuredMemorySettings,
        structuredMemoryWriterLanguage,
        writerPaused,
        type StructuredMemoryContentsAnswer,
        type StructuredMemoryRebuild,
        type StructuredMemoryRebuildMode,
    } from "../../../../shared/structuredMemory.ts";
    import { memoryTaskActionNotice, memoryTaskStatusLine } from "../HypaV3Modal/taskStatusLine";
    import {
        pressMemoryFlush,
        pressMemoryRebuild,
        pressMemoryRebuildResume,
        pressMemoryRecord,
    } from "./memoryRecordPress";
    import { memoryReadFailureText, memoryReasonText } from "./memoryText";

    /**
     * The memory panel mounted by src/App.svelte under the shared `hypaV3ModalOpen` store. Each `TABS`
     * component takes `MemoryPanelTabProps` and exists only while selected. `open` carries a record or view target
     * between tabs; `jump` opens the chat before requesting its message and closing the panel. Receipt links
     * arrive before mount through src/ts/process/structuredMemory.svelte.ts's `requestMemoryPanelTarget`.
     *
     * A tab rereads when `refresh` moves: on demand, on an install of the chat (a checkpoint load, another
     * tab's edit), when read-only or the chat's job ends, and when a rebuild's task ends while its run
     * still holds read-only up. This catches record-now work and another tab's page update flush too.
     * Held-message edits need no read. Preview alone runs on its button, since its local send moves refresh.
     * The fence's wait for a held revision notifies nothing, so that wait is checked each second.
     *
     * Pages, Timeline, and Threads write through the memory routes; read-only disables their controls
     * before the server's write fence decides. Settings writes chat fields through
     * src/ts/storage/chatStore.svelte.ts's `setChatMeta`, with read-only disabling its controls locally.
     * The writer line uses current contents and settings, since receipts are copies.
     * The pending-updates row counts events with waiting page updates and offers a flush. It is off during a
     * press, read-only state, a live memory task, or any job the chat's feed lists.
     * Evidence missing shares Pages under a filter. Unavailable health keeps counts unknown and offers
     * inspection; when even live pages exceed the scan budget, only the ordinary Pages list is offered.
     * With available health the filter stays visible at zero only while selected, and
     * Tabs share contents to keep the evidence, unresolved, and held counts current.
     * Adoption, reset, rebuild, and recorded language come from server/src/routes/structuredMemory.ts's
     * contents answer, never the tab's HypaV3 mirror. Decline and reset ask first; adoption sends directly.
     * A confirmed choice is dropped when the panel closed or the chat changed meanwhile; decline, reset and
     * the rebuild offer are also dropped once the panel is read-only or a memory task is live. Abandon is
     * not, since the run it ends is itself what holds read-only. The server rechecks every choice.
     *
     * Status rows rank as: transcript then contents failures; adoption then a paused writer; a rebuild
     * run then the read-only/task/sync wrapper; pending page updates; then transcript loading, an ordinary
     * writer notice, unavailable health, reset, language change, unsupported facts, and custom prompt.
     * The first applying row shows and the rest wait behind a count button. The expanded choice lasts
     * for this chat while the panel is open. A rebuild run's row is never hidden and follows the first
     * row when it is not first itself, so pause, resume and abandon stay a press away; a non-rebuild
     * live memory task likewise keeps the busy row visible with its Cancel button.
     *
     * Settings ends with the rebuild offer: backfill, rebuild and start over, priced and asked first.
     * A language change keeps a status row outside Settings that opens that tab. A chat that holds a run
     * shows the run instead of the offer: the run is the server's and outlives this panel, so it stays
     * read-only until the swap or an abandon, and the writer line's buttons stay off. The contents are
     * read again when the run's task ends.
     */

    const draftScope = createEditorDraftScope();
    setContext(draftScopeContext, draftScope);
    let mounted = true;
    onDestroy(() => {
        draftScope.dispose();
        mounted = false;
    });
    function escape(event: KeyboardEvent) {
        if (event.key !== "Escape" || isImeComposing(event) || topEscapeOwner() !== "memory" || get(hostMode)) return;
        event.stopPropagation();
        event.preventDefault();
        if (!event.repeat && !isImeComposing(event)) void close();
    }

    const text = language.structuredMemory.panel;
    const receiptText = language.structuredMemory.receipt;
    const adoptText = language.structuredMemory.adopt;
    const rebuildText = language.structuredMemory.rebuild;
    type TabProps = MemoryPanelTabProps & { beginContentsRead?: typeof beginContentsRead; manualRefresh?: number };
    const TABS: { value: keyof typeof tabLoaders; label: string }[] = [
        { value: "pages", label: text.pages },
        { value: "relationships", label: text.relationships },
        { value: "facts", label: text.facts },
        { value: "held", label: text.held },
        { value: "timeline", label: text.timeline },
        { value: "threads", label: text.threads },
        { value: "unsupported", label: text.unsupported },
        { value: "coverage", label: text.coverage },
        { value: "preview", label: text.preview },
        { value: "log", label: text.log },
        { value: "settings", label: text.settings },
    ];

    const modalWidth = $derived.by(() => {
        const width = settings.ui.structuredMemoryModalWidth;
        return typeof width === "number" && Number.isFinite(width)
            ? Math.min(STRUCTURED_MEMORY_MODAL_WIDTH.max, Math.max(STRUCTURED_MEMORY_MODAL_WIDTH.min, width))
            : STRUCTURED_MEMORY_MODAL_WIDTH.default;
    });

    let tab = $state<string | number>(TABS[0].value);
    let refresh = $state(0);
    let manualRefresh = $state(0);
    function refreshPanel() {
        manualRefresh++;
        refresh++;
    }
    let lastStoryTab = $state<keyof typeof tabLoaders>("pages");
    let lastToolTab = $state<keyof typeof tabLoaders | null>(null);

    const storyTabs = $derived(
        TABS.filter(({ value }) => STORY_TAB_SET.has(value)).map((entry) => {
            if (entry.value === "facts" && factsCount > 0) return { ...entry, label: `${text.facts} (${factsCount})` };
            if (entry.value === "threads" && unresolvedThreads > 0)
                return { ...entry, label: `${text.threads} (${unresolvedThreads})` };
            return entry;
        }),
    );
    const toolTabs = $derived(
        TABS.filter(
            ({ value }) =>
                TOOL_TAB_SET.has(value) &&
                (value !== "unsupported" ||
                    (!unsupportedPagesUnavailable &&
                        (healthUnavailable ||
                            (unsupportedSections !== null && unsupportedSections > 0) ||
                            tab === "unsupported"))),
        ).map((entry) => {
            if (entry.value === "unsupported")
                return {
                    ...entry,
                    label:
                        healthUnavailable && unsupportedPages !== null
                            ? text.unsupportedPages(unsupportedPages)
                            : unsupportedSections === null
                              ? text.unsupported
                              : `${text.unsupported} (${unsupportedSections})`,
                };
            if (entry.value === "held" && heldCount > 0) return { ...entry, label: `${text.held} (${heldCount})` };
            return entry;
        }),
    );
    const allTabs = $derived([...storyTabs, ...toolTabs]);
    const activeTab = $derived(allTabs.find(({ value }) => value === tab) ?? storyTabs[0]);
    const toolsView = $derived(TOOL_TAB_SET.has(activeTab.value));
    const tabs = $derived(toolsView ? toolTabs : storyTabs);
    const chatRef = $derived(currentChatRef());
    const transcript = memoryTranscriptGate(() => chatRef, chatStore);
    const ActiveTab: Component<TabProps> | undefined = $derived(
        chatRef ? tabLoaders[activeTab.value].component : undefined,
    );
    const chatKey = $derived(chatRef ? chatStatusKey(chatRef) : null);
    let statusesExpanded = $state(false);
    $effect(() => {
        chatKey;
        statusesExpanded = false;
    });
    let tabHistoryChatKey = untrack(() => chatKey);
    // Count/label refreshes must not restore the previous chat's remembered tab.
    const activeTabValue = $derived(activeTab.value);
    $effect(() => {
        const value = activeTabValue;
        if (tabHistoryChatKey !== chatKey) {
            tabHistoryChatKey = chatKey;
            lastStoryTab = "pages";
            lastToolTab = null;
            return;
        }
        if (STORY_TAB_SET.has(value)) lastStoryTab = value;
        if (TOOL_TAB_SET.has(value)) lastToolTab = value;
    });
    const installVersion = $derived(chatRef ? chatInstallVersion(chatRef) : 0);
    const chatIdentity = $derived.by(() => {
        installVersion;
        return chatRef ? `${chatKey}\u0000${chatOwnerToken(chatRef.chaId)}` : null;
    });

    // A held revision catching up notifies nothing: while the fence only waits for it, check again
    // every second so the read-only state follows.
    let syncCheck = $state(0);
    $effect(() => {
        syncCheck;
        if (!chatRef || !memoryTaskNeedsRevisionPoll(chatRef)) {
            return;
        }
        const timer = setTimeout(() => (syncCheck += 1), 1000);
        return () => clearTimeout(timer);
    });
    const awaitingSync = $derived.by(() => {
        syncCheck;
        return chatRef !== null && memoryTaskAwaitingSync(chatRef);
    });

    /** What the chat's contents say and which chat they were read for; a read that failed says nothing. */
    let contentsFacts = $state.raw<{
        chatIdentity: string | null;
        paused: boolean;
        healthUnavailable: boolean;
        pendingRepairs: number | null;
        pendingPatches: number;
        pendingPatchStatus?: StructuredMemoryContentsAnswer["pendingPatchStatus"];
        unsupportedSections: number | null;
        unsupportedPages: number;
        unsupportedPagesUnavailable: boolean;
        unresolvedThreads: number;
        heldCount: number;
        factsCount: number;
        unsupportedFacts: number;
        overBudgetSections: number;
        adoptable: number;
        resettable: boolean;
        rebuild: StructuredMemoryRebuild | null;
        recordedLanguage: string | null;
        writerBlockingReason?: "pluginModel" | "requestTrigger" | null;
    } | null>(null);
    let contentsFailure = $state.raw<Exclude<StructuredMemoryResult<never>, { outcome: "ok" }> | null>(null);
    let contentsRead = 0;
    let acceptedContentsRead = 0;
    onDestroy(() => (acceptedContentsRead = ++contentsRead));
    const heldFacts = $derived(contentsFacts?.chatIdentity === chatIdentity ? contentsFacts : null);
    const healthUnavailable = $derived(heldFacts?.healthUnavailable ?? false);
    const unsupportedSections = $derived(heldFacts?.unsupportedSections ?? null);
    const unsupportedPages = $derived(heldFacts?.unsupportedPages ?? null);
    const unsupportedPagesUnavailable = $derived(heldFacts?.unsupportedPagesUnavailable ?? false);
    const unresolvedThreads = $derived(heldFacts?.unresolvedThreads ?? 0);
    const factsCount = $derived(heldFacts?.factsCount ?? 0);
    const unsupportedFacts = $derived(heldFacts?.unsupportedFacts ?? 0);
    const overBudgetSections = $derived(heldFacts?.overBudgetSections ?? 0);
    const heldCount = $derived(heldFacts?.heldCount ?? 0);
    const toolsAttention = $derived(
        heldCount +
            (!unsupportedPagesUnavailable
                ? healthUnavailable
                    ? (unsupportedPages ?? 0)
                    : (unsupportedSections ?? 0)
                : 0),
    );
    const pendingPatches = $derived(heldFacts?.pendingPatches ?? 0);
    const pendingPatchStatus = $derived(heldFacts?.pendingPatchStatus);
    /** The chat's rebuild as the server last said: a run holds the chat whether or not its task is live. */
    const rebuild = $derived(heldFacts?.rebuild ?? null);

    /**
     * A send of this tab, a job this tab knows of, the chat's memory task fence (`memoryWriteFence` in the
     * modal), or the chat's rebuild.
     */
    const readOnly = $derived.by(() => {
        syncCheck;
        return (
            chatRef !== null &&
            (isLocalSend(chatRef, $localSends) ||
                generatingChatKeys().has(chatStatusKey(chatRef)) ||
                memoryTaskFenced(chatRef) ||
                rebuild !== null)
        );
    });
    const taskStatus = $derived(chatRef ? memoryTaskStatus(chatRef) : null);
    const taskLine = $derived(memoryTaskStatusLine(taskStatus));
    const taskLive = $derived(taskStatus?.state === "queued" || taskStatus?.state === "running");
    const taskRequestPending = $derived(chatRef ? memoryTaskRequestPending(chatRef) : false);
    const jobRunning = $derived.by(() => {
        const ref = chatRef;
        return (
            ref !== null &&
            (generatingChatKeys().has(chatStatusKey(ref)) ||
                runningGenerations().some((job) => job.characterId === ref.chaId && job.chatId === ref.chatId))
        );
    });

    let lastJobRefresh: { chatKey: string | null } | undefined;
    // The chat the last check saw: another chat's tab reads on its own, as it mounts. A run holds read-only
    // up past its task's end, so that end reads the contents too, which is what lets read-only fall.
    let seen: {
        chatKey: string | null;
        installVersion: number;
        readOnly: boolean;
        taskLive: boolean;
        jobRunning: boolean;
    } | null = null;
    $effect(() => {
        const now = { chatKey, installVersion, readOnly, taskLive, jobRunning };
        const runTaskEnded = seen?.taskLive === true && !now.taskLive && untrack(() => rebuild !== null);
        if (
            seen?.chatKey === now.chatKey &&
            (seen.installVersion !== now.installVersion ||
                (seen.readOnly && !now.readOnly) ||
                (seen.jobRunning && !now.jobRunning) ||
                runTaskEnded)
        ) {
            if (seen.jobRunning && !now.jobRunning) lastJobRefresh = now;
            untrack(() => (refresh += 1));
        }
        seen = now;
    });

    /** The panel and Pages number their reads at launch, so an older answer cannot replace newer facts. */
    function keepContents(
        value: StructuredMemoryContentsAnswer,
        ref: ChatRef,
        number = ++contentsRead,
        identity = chatIdentity,
    ) {
        if (chatStatusKey(ref) !== chatKey || identity !== chatIdentity || number <= acceptedContentsRead) {
            return;
        }
        acceptedContentsRead = number;
        noteMemoryHealth(ref, value.health);
        contentsFailure = null;
        contentsFacts = {
            chatIdentity,
            healthUnavailable: value.health === "unavailable",
            paused: value.health === "unavailable" ? writerPaused(value.runs) : value.health.paused,
            pendingRepairs: value.health === "unavailable" ? null : value.health.pendingRepairs,
            pendingPatches:
                value.health === "unavailable"
                    ? value.events.filter(({ status, pendingPatch }) => status === "active" && pendingPatch === true)
                          .length
                    : (value.health.pendingPatches ?? 0),
            pendingPatchStatus: value.health === "unavailable" ? undefined : value.pendingPatchStatus,
            unsupportedSections: value.health === "unavailable" ? null : value.health.unsupportedSections,
            unsupportedPages: value.unsupportedPages.length,
            unsupportedPagesUnavailable: value.unsupportedPagesUnavailable === true,
            unresolvedThreads: value.threads.filter(({ state }) => memoryThreadGroup(state) === "unresolved").length,
            factsCount: value.facts.filter(isAsymmetricMemoryFact).length,
            unsupportedFacts: value.health === "unavailable" ? 0 : (value.health.unsupportedFacts ?? 0),
            overBudgetSections: value.health === "unavailable" ? 0 : value.health.overBudgetSections,
            heldCount: value.heldCandidates?.filter(({ dismissed }) => !dismissed).length ?? 0,
            adoptable: value.adoption.adoptable,
            resettable: value.adoption.resettable,
            rebuild: value.rebuild,
            recordedLanguage: value.recordedLanguage,
            writerBlockingReason: value.writerBlockingReason,
        };
        if (value.unsupportedPagesUnavailable && tab === "unsupported") {
            tab = "pages";
            asked = null;
        }
    }

    function beginContentsRead(ref: ChatRef) {
        const number = ++contentsRead;
        const identity = chatIdentity;
        return (value: StructuredMemoryContentsAnswer) => keepContents(value, ref, number, identity);
    }

    async function readContents(signal: AbortSignal) {
        const ref = chatRef;
        if (!ref) return;
        const identity = chatIdentity;
        const number = ++contentsRead;
        const result = await readStructuredMemoryContents(ref, signal);
        if (signal.aborted) return;
        if (result.outcome === "ok") {
            keepContents(result.value, ref, number, identity);
        } else if (number > acceptedContentsRead && identity === chatIdentity) {
            // A failed refresh cannot establish that a durable rebuild has ended.
            acceptedContentsRead = number;
            contentsFailure = result;
        }
    }

    let contentsIdentity: string | null = null;
    let contentsRefresh: number | undefined;
    $effect(() => {
        const atRefresh = refresh;
        // A tab change cancels an outstanding read. A new count in the same tab's label keeps it.
        activeTabValue;
        const identity = chatIdentity;
        if (contentsIdentity !== identity) {
            contentsIdentity = identity;
            contentsRefresh = undefined;
            contentsFacts = null;
            contentsFailure = null;
        }
        if (!identity || contentsRefresh === atRefresh) return;
        const signal = getAbortSignal();
        untrack(
            () =>
                void readContents(signal).then(() => {
                    if (!signal.aborted) contentsRefresh = atRefresh;
                }),
        );
    });

    const messages = $derived(transcript.complete && chatRef ? (findChat(chatRef)?.message ?? []) : []);
    const newestReply = $derived(newestAssistantMessageId(messages));
    const writerSettings = $derived(
        normalizeStructuredMemorySettings(
            chatHypaV3Preset(
                settings.hypaV3Presets.items,
                settings.hypaV3Presets.selectedId,
                chatRef ? chatEntry(chatRef) : undefined,
            )?.settings.structured,
        ),
    );
    const cadence = $derived(writerSettings.cadence);
    /** The events the held chat's summaries would adopt, 0 for a chat the server does not hold. */
    const adoptable = $derived(heldFacts?.adoptable ?? 0);
    const notice = $derived(
        memoryWriterNotice({
            memoryOn:
                chatRef !== null &&
                chatMemoryEnabled(chatEntry(chatRef), findCharacter(chatRef.chaId), chatMemorySettings()),
            cadence,
            paused: heldFacts?.paused ?? false,
            pendingRepairs: heldFacts?.pendingRepairs ?? null,
            adoptionHeld: adoptable > 0,
            receipt: newestMemoryReceipt(messages),
            taskLive,
            writerBlockingReason: heldFacts?.writerBlockingReason,
        }),
    );
    /** Record names the newest reply, so a chat without one has nothing to press, and a rebuild's run holds the chat. */
    const writerAction = $derived(
        rebuild !== null || (notice.action === "record" && newestReply === undefined) ? null : notice.action,
    );
    const writerText = $derived.by(() => {
        switch (notice.kind) {
            case "memoryOff":
                return text.memoryOff;
            case "paused":
                return receiptText.paused;
            case "repair":
                return receiptText.repairPending;
            case "notAutomatic":
                return receiptText.notAutomatic(memoryReasonText(notice.reason));
            default:
                return null;
        }
    });

    /** What the chat's records were last written in, when the writer would now write in something else. */
    const languageChange = $derived.by(() => {
        const recorded = heldFacts?.recordedLanguage ?? null;
        const current = chatRef
            ? structuredMemoryWriterLanguage(
                  findChat(chatRef),
                  findCharacter(chatRef.chaId),
                  writerSettings.language,
                  settings.ui.language,
              )
            : recorded;
        return recorded !== null && current !== recorded ? { recorded, current } : null;
    });
    /** A live task's count is newer than the contents, read before it ran. */
    const rebuildProgress = $derived(taskLive && taskStatus && taskStatus.total > 0 ? taskStatus : rebuild);
    const rebuildLine = $derived.by(() => {
        const { done = 0, total = 0 } = rebuildProgress ?? {};
        return rebuild?.mode === "backfill"
            ? rebuildText.backfillProgress(done, total)
            : rebuild?.mode === "fresh"
              ? rebuildText.freshProgress(done, total)
              : rebuildText.progress(done, total);
    });
    /** Why the run is not going on, past what the task line says while its terminal is retained. */
    const rebuildStop = $derived.by(() => {
        if (!rebuild || taskLive) {
            return null;
        }
        if (!rebuild.resumable) {
            return rebuildText.replaced[rebuild.mode];
        }
        if (rebuild.error !== undefined) {
            return rebuildText.stopped(rebuild.error);
        }
        const { reason } = rebuild;
        if (reason === undefined) {
            return rebuildText.paused;
        }
        const { stopReasons } = rebuildText;
        return rebuildText.stopped(Object.hasOwn(stopReasons, reason) ? stopReasons[reason] : memoryReasonText(reason));
    });

    let pressing = $state(false);

    const rebuildOffer = $derived<MemoryPanelTabProps["rebuildOffer"]>(
        chatRef && heldFacts && adoptable === 0 && !rebuild
            ? { press: pressRebuild, disabled: pressing || readOnly || taskLive, languageChange }
            : undefined,
    );
    const statusRows = $derived.by(() => {
        const applying: MemoryStatusRow[] = [];
        if (!transcript.complete)
            applying.push(transcript.failure === null ? "transcriptLoading" : "transcriptFailure");
        if (contentsFailure) applying.push("contentsFailure");
        if (chatRef && adoptable > 0) applying.push("adoption");
        if (transcript.complete && chatRef && (writerText !== null || writerAction !== null))
            applying.push(notice.kind === "paused" ? "writerPaused" : "writer");
        if (chatRef && rebuild) applying.push("rebuildRun");
        if (readOnly || taskLine || awaitingSync) applying.push("busy");
        if (chatRef && pendingPatches > 0) applying.push("pendingPatches");
        if (chatRef && healthUnavailable) applying.push("healthUnavailable");
        if (chatRef && heldFacts?.resettable) applying.push("reset");
        if (rebuildOffer && languageChange && activeTab.value !== "settings") applying.push("languageChange");
        if (unsupportedFacts > 0) applying.push("unsupportedFacts");
        if (overBudgetSections > 0 && !unsupportedPagesUnavailable) applying.push("overBudgetSections");
        if (chatRef && writerSettings.fineTuning) applying.push("customPrompt");
        return rankMemoryStatusRows(applying, { keepBusy: taskLive && !rebuild });
    });

    /** Whether the panel is still open on the chat a press started in, asked after its waits. */
    const stillIn = (identity: string | null) => mounted && identity === chatIdentity;
    /** Whether a write other than ending the run can start, as the controls for it say. */
    const writable = () => !readOnly && !taskLive;

    async function pressWriter() {
        const ref = chatRef;
        if (!ref || !findCharacter(ref.chaId) || pressing || !transcript.complete) {
            return;
        }
        pressing = true;
        try {
            await pressMemoryRecord(ref, writerAction === "resume" ? undefined : newestReply);
        } finally {
            pressing = false;
        }
    }

    /**
     * One press of the adoption choice or the reset: asks `question` first when it has one, because those
     * cannot be taken back, then sends, shows what came of it, and reads the contents again. An `epoch`
     * refusal already raised its own notice, so it adds none, as in Timeline's repairs. A confirmed press
     * goes on only in the chat it was made in and while `allowed` holds, and an answer for a chat the
     * panel has left rereads nothing.
     */
    async function pressChoice<T>(
        send: (ref: ChatRef) => Promise<StructuredMemoryResult<T>>,
        answered: (value: T, ref: ChatRef) => void | Promise<void>,
        question?: string,
        allowed: () => boolean = () => true,
    ) {
        const ref = chatRef;
        if (!ref || pressing) {
            return;
        }
        const identity = chatIdentity;
        pressing = true;
        try {
            if (question !== undefined && (!(await alertConfirm(question)) || !stillIn(identity) || !allowed())) {
                return;
            }
            const result = await send(ref);
            if (result.outcome === "ok") {
                await answered(result.value, ref);
                if (stillIn(identity)) refresh += 1;
            } else if (result.outcome === "failed" || result.reason !== "epoch") {
                alertError(memoryReadFailureText(result));
            }
        } finally {
            pressing = false;
        }
    }

    function pressAdopt() {
        return pressChoice(adoptStructuredMemory, ({ adopted, stale }) => {
            alertToast(adopted > 0 ? adoptText.done(adopted, stale) : adoptText.nothing);
        });
    }

    function pressDecline() {
        return pressChoice(
            declineStructuredMemory,
            ({ declined }) => {
                alertToast(declined ? adoptText.declined : adoptText.declineNothing);
            },
            adoptText.declineConfirm,
            writable,
        );
    }

    /**
     * Every successful reset answer reads the chat, including a repeat after a lost answer to a committed
     * reset. The reset is a write of the server's, so the tab's held summaries go with a read and it writes
     * nothing back. The chat is marked first: the idle refresh then reads it once local work is done, or
     * after a read that failed, and a whole read brings the projection in their place.
     */
    async function readResetChat(ref: ChatRef) {
        try {
            if (markChatStale(ref)) {
                await refreshStaleChat(ref);
            }
        } catch (error) {
            console.error("[Memory]", error);
        }
    }

    function pressReset() {
        return pressChoice(
            resetStructuredMemorySummaries,
            async ({ reset }, ref) => {
                alertToast(reset ? adoptText.resetDone : adoptText.resetNothing);
                await readResetChat(ref);
            },
            adoptText.resetConfirm,
            writable,
        );
    }

    /** One command press, followed by a contents read to show its page changes or rebuild run. */
    async function pressRun(run: (ref: ChatRef) => Promise<void | "clear">) {
        const ref = chatRef;
        if (!ref || !findCharacter(ref.chaId) || pressing) {
            return;
        }
        const identity = chatIdentity;
        pressing = true;
        const before = lastJobRefresh;
        try {
            const action = await run(ref);
            // A followed job normally triggers its own refresh before the command resolves. A direct
            // clear can still write after a different job ended while confirmation was open.
            if (
                stillIn(identity) &&
                (action === "clear" || lastJobRefresh === before || lastJobRefresh?.chatKey !== chatStatusKey(ref))
            ) {
                refresh += 1;
            }
        } finally {
            pressing = false;
        }
    }

    function pressRebuild(mode: StructuredMemoryRebuildMode) {
        const identity = chatIdentity;
        return pressRun((ref) => pressMemoryRebuild(ref, mode, () => stillIn(identity) && writable()));
    }

    /** Ends a non-rebuild queued or running background memory task for this chat. */
    async function pressCancelTask() {
        const ref = chatRef;
        if (!ref || taskRequestPending) {
            return;
        }
        const notice = memoryTaskActionNotice(await cancelMemoryTask(ref), "cancel");
        if (notice?.kind === "error") {
            alertError(notice.text);
        }
    }

    /** Ends the run's task: the run stays, stopped, and the task's end reads the contents. */
    async function pressPause() {
        const ref = chatRef;
        if (!ref || pressing) {
            return;
        }
        pressing = true;
        try {
            const result = await cancelMemoryTask(ref);
            if (result.outcome === "failed") {
                alertError(rebuildText.pauseFailed(result.error));
            } else if (result.outcome === "refused" && result.reason !== "epoch") {
                alertError(rebuildText.pauseFailed(result.reason));
            }
        } finally {
            pressing = false;
        }
    }

    /**
     * The question and the toast name the run by its mode, as the progress line does. Read-only does not
     * stop it: the run it ends is what holds read-only.
     */
    function pressAbandon() {
        const run = rebuild;
        if (!run) {
            return;
        }
        const { mode, runId } = run;
        const identity = chatIdentity;
        return pressChoice(
            async (ref) => {
                const result = await abandonStructuredMemoryRebuild(ref, runId);
                if (result.outcome === "refused" && result.reason === "changed" && stillIn(identity)) refresh += 1;
                return result;
            },
            ({ abandoned }) => {
                alertToast(abandoned ? rebuildText.abandoned[mode] : rebuildText.abandonNothing);
            },
            rebuildText.abandonConfirm[mode],
        );
    }

    async function close() {
        const identity = chatIdentity;
        if ((!draftScope.dirty() || (await draftScope.leave())) && mounted && identity === chatIdentity)
            $hypaV3ModalOpen = false;
    }

    /** What a jump between tabs asked the tab to show, in the chat it was asked in. */
    let asked = $state.raw<(MemoryPanelTarget & { chatKey: string | null }) | null>(null);
    const focus = $derived(asked?.chatKey === chatKey ? asked : null);

    async function open(target: MemoryPanelTarget) {
        const identity = chatIdentity;
        if ((draftScope.dirty() && !(await draftScope.leave())) || !mounted || identity !== chatIdentity) return;
        tab = target.tab;
        asked = { ...target, chatKey };
    }

    const requested = untrack(() => takeMemoryPanelTarget(chatRef));
    if (requested) {
        open(requested);
    }

    /** A person's choice of tab: nothing a jump asked for carries over. */
    async function chooseTab(value: string | number) {
        if (value === tab) return;
        const identity = chatIdentity;
        if ((draftScope.dirty() && !(await draftScope.leave())) || !mounted || identity !== chatIdentity) return;
        tab = value;
        asked = null;
    }

    function toggleTools() {
        if (toolsView) {
            void chooseTab(lastStoryTab);
            return;
        }
        const targetToolTab =
            lastToolTab && toolTabs.some(({ value }) => value === lastToolTab)
                ? lastToolTab
                : toolTabs.some(({ value }) => value === "unsupported") &&
                    ((unsupportedSections ?? 0) > 0 || (healthUnavailable && (unsupportedPages ?? 0) > 0))
                  ? "unsupported"
                  : heldCount > 0
                    ? "held"
                    : "settings";
        void chooseTab(targetToolTab);
    }

    /** Leaves for the message. The panel can sit over a closed chat, so the jump opens it. */
    async function jump(messageId: Parameters<typeof requestMessageJump>[1]) {
        const identity = chatIdentity;
        if ((draftScope.dirty() && !(await draftScope.leave())) || !mounted || identity !== chatIdentity) return;
        if (chatRef) {
            setChatOpen(true);
            requestMessageJump(chatRef, messageId);
            $hypaV3ModalOpen = false;
        }
    }
</script>

<svelte:window onkeydowncapture={escape} />

<div class="fixed inset-0 z-40 p-1 sm:p-2 bg-black/50">
    <div class="flex justify-center w-full h-full">
        <div
            class="flex flex-col w-full h-full gap-2 p-3 rounded-lg sm:p-6 bg-darkbg text-textcolor"
            style:max-width="{modalWidth}px"
            role="dialog"
            aria-modal="true"
            aria-label={text.title}
            data-memory-panel={activeTab.value}
        >
            <div class="flex items-center justify-between">
                <h1 class="text-lg font-semibold sm:text-2xl">{text.title}</h1>
                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        class="rounded-md border border-darkborderc px-2.5 py-1 text-xs sm:text-sm transition-colors {toolsView
                            ? 'bg-selected text-textcolor'
                            : 'text-textcolor2 hover:text-textcolor'}"
                        aria-pressed={toolsView}
                        onclick={toggleTools}
                        data-memory-panel-tools
                    >
                        {toolsAttention > 0 ? `${text.tools} (${toolsAttention})` : text.tools}
                    </button>
                    <button
                        type="button"
                        class="p-2 transition-colors text-textcolor2 hover:text-textcolor"
                        aria-label={text.refresh}
                        title={text.refresh}
                        onclick={refreshPanel}
                        data-memory-panel-refresh
                    >
                        <RefreshCcwIcon class="w-6 h-6" />
                    </button>
                    <button
                        type="button"
                        class="p-2 transition-colors text-textcolor2 hover:text-textcolor"
                        aria-label={text.close}
                        title={text.close}
                        onclick={close}
                        data-memory-panel-close
                    >
                        <XIcon class="w-6 h-6" />
                    </button>
                </div>
            </div>

            <div class="max-w-full overflow-x-auto shrink-0">
                <SegmentedControl
                    bind:value={() => tab, chooseTab}
                    options={tabs}
                    size="sm"
                    margin={false}
                    label={text.sections}
                />
            </div>

            {#snippet statusRow(row: MemoryStatusRow)}
                {#if row === "unsupportedFacts" && unsupportedFacts > 0}
                    <button
                        type="button"
                        class="self-start text-xs text-warning-500 underline decoration-dotted underline-offset-4"
                        onclick={() => open({ tab: "facts", filter: "unsupported" })}
                        data-memory-unsupported-facts
                    >
                        {language.structuredMemory.facts.unsupportedCount(unsupportedFacts)}
                    </button>
                {:else if row === "overBudgetSections" && overBudgetSections > 0}
                    <button
                        type="button"
                        class="self-start text-xs text-warning-500 underline decoration-dotted underline-offset-4"
                        onclick={() => open({ tab: "pages", filter: "overBudget" })}
                        data-memory-over-budget-sections
                    >
                        {language.structuredMemory.pages.overBudgetCount(overBudgetSections)}
                    </button>
                {:else if (row === "transcriptFailure" || row === "transcriptLoading") && !transcript.complete}
                    {@const detail = transcript.failure}
                    <div class="flex items-center gap-2 text-sm text-textcolor2" role="status">
                        <span
                            >{detail === null
                                ? language.serverJob.chatLoading
                                : language.chatLoadFailed.replace("{0}", () => detail)}</span
                        >
                        {#if detail !== null}
                            <Button size="sm" styled="outlined" onclick={transcript.retry}
                                >{language.chatLoadRetry}</Button
                            >
                        {/if}
                    </div>
                {:else if row === "contentsFailure" && contentsFailure}
                    <div class="flex items-center gap-2 text-sm text-textcolor2" data-memory-panel-read-failure>
                        <span role="status">{memoryReadFailureText(contentsFailure)}</span>
                        <Button size="sm" styled="outlined" onclick={refreshPanel}>{text.refresh}</Button>
                    </div>
                {:else if row === "busy" && (readOnly || taskLine || awaitingSync)}
                    <div class="flex flex-col gap-1 text-sm text-textcolor2">
                        {#if readOnly}
                            <span role="status" data-memory-panel-read-only>
                                {rebuild ? rebuildText.readOnly[rebuild.mode] : text.readOnly}
                            </span>
                        {/if}
                        {#if taskLine || (taskLive && !rebuild)}
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                {#if taskLine}
                                    <span role="status" class="min-w-0">{taskLine}</span>
                                {/if}
                                {#if taskLive && !rebuild}
                                    <Button
                                        size="sm"
                                        styled="outlined"
                                        disabled={taskRequestPending}
                                        onclick={pressCancelTask}
                                    >
                                        <span data-memory-task-cancel>{language.memoryTasks.cancel}</span>
                                    </Button>
                                {/if}
                            </div>
                        {/if}
                        {#if awaitingSync}
                            <span role="status">{language.memoryTasks.awaitingSync}</span>
                        {/if}
                    </div>
                {:else if row === "adoption" && chatRef && adoptable > 0}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-adopt
                    >
                        <span class="min-w-0">{adoptText.offer(adoptable)}</span>
                        <div class="flex flex-wrap gap-2">
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={pressing || readOnly || taskLive}
                                onclick={pressAdopt}
                            >
                                <span data-memory-adopt-action>{adoptText.button}</span>
                            </Button>
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={pressing || readOnly || taskLive}
                                onclick={pressDecline}
                            >
                                <span data-memory-decline-action>{adoptText.decline}</span>
                            </Button>
                        </div>
                    </div>
                {:else if (row === "writerPaused" || row === "writer") && transcript.complete && chatRef && (writerText !== null || writerAction !== null)}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-writer-line={notice.kind ?? "none"}
                    >
                        {#if writerText !== null}
                            <span role="status" class="min-w-0">{writerText}</span>
                        {/if}
                        {#if writerAction !== null}
                            <Button
                                size="sm"
                                styled="outlined"
                                disabled={pressing || readOnly || taskLive}
                                onclick={pressWriter}
                            >
                                <span data-memory-writer-action={writerAction}>
                                    {writerAction === "resume" ? receiptText.resume : receiptText.recordNow}
                                </span>
                            </Button>
                        {/if}
                    </div>
                {:else if row === "healthUnavailable" && chatRef && healthUnavailable}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-health-unavailable
                    >
                        <span role="status" class="min-w-0">{text.healthUnavailable}</span>
                        <Button
                            size="sm"
                            styled="outlined"
                            onclick={() => chooseTab(unsupportedPagesUnavailable ? "pages" : "unsupported")}
                        >
                            {unsupportedPagesUnavailable ? text.inspectPages : text.unsupported}
                        </Button>
                    </div>
                {:else if row === "pendingPatches" && chatRef && pendingPatches > 0}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-pending-patches={pendingPatches}
                    >
                        <div role="status" class="min-w-0 flex flex-col gap-1">
                            <span>{language.structuredMemory.flush.pending(pendingPatches)}</span>
                            {#if pendingPatchStatus && pendingPatchStatus.held > 0}
                                <span
                                    >{language.structuredMemory.flush.status(
                                        pendingPatchStatus.actionable,
                                        pendingPatchStatus.held,
                                    )}</span
                                >
                                {#if pendingPatchStatus.actionable === 0}
                                    <span>{language.structuredMemory.flush.heldHelp}</span>
                                {/if}
                            {/if}
                        </div>
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={pressing || readOnly || taskLive || jobRunning}
                            onclick={() => pressRun(pressMemoryFlush)}
                        >
                            <span data-memory-pending-patches-action>{language.structuredMemory.flush.button}</span>
                        </Button>
                    </div>
                {:else if row === "customPrompt" && chatRef && writerSettings.fineTuning}
                    <div class="text-sm text-textcolor2" data-memory-custom-prompt>{receiptText.customPrompt}</div>
                {:else if row === "reset" && chatRef && heldFacts?.resettable}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-reset
                    >
                        <span class="min-w-0">{adoptText.resetOffer}</span>
                        <Button
                            size="sm"
                            styled="outlined"
                            disabled={pressing || readOnly || taskLive}
                            onclick={pressReset}
                        >
                            <span data-memory-reset-action>{adoptText.reset}</span>
                        </Button>
                    </div>
                {:else if row === "rebuildRun" && chatRef && rebuild}
                    <div
                        class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2"
                        data-memory-rebuild={rebuild.mode}
                    >
                        <div class="flex flex-col min-w-0 gap-1">
                            <span role="status" data-memory-rebuild-progress>{rebuildLine}</span>
                            {#if rebuildStop !== null}
                                <span role="status" data-memory-rebuild-stop>{rebuildStop}</span>
                            {/if}
                        </div>
                        <div class="flex flex-wrap gap-2">
                            {#if taskLive}
                                <Button size="sm" styled="outlined" disabled={pressing} onclick={pressPause}>
                                    <span data-memory-rebuild-pause>{rebuildText.pause}</span>
                                </Button>
                            {:else if rebuild.resumable}
                                <Button
                                    size="sm"
                                    styled="outlined"
                                    disabled={pressing}
                                    onclick={() => pressRun((ref) => pressMemoryRebuildResume(ref, rebuild.mode))}
                                >
                                    <span data-memory-rebuild-resume>{rebuildText.resume}</span>
                                </Button>
                            {/if}
                            <Button size="sm" styled="outlined" disabled={pressing} onclick={pressAbandon}>
                                <span data-memory-rebuild-abandon>{rebuildText.abandon}</span>
                            </Button>
                        </div>
                    </div>
                {:else if row === "languageChange" && rebuildOffer && languageChange && activeTab.value !== "settings"}
                    <div class="flex flex-wrap items-center justify-between gap-2 text-sm text-textcolor2">
                        <span class="min-w-0 text-warning-500" data-memory-language-notice>
                            {rebuildText.languageChanged(languageChange.recorded, languageChange.current)}
                        </span>
                        <Button size="sm" styled="outlined" onclick={() => chooseTab("settings")}>
                            {text.openSettings}
                        </Button>
                    </div>
                {/if}
            {/snippet}

            {#each statusRows.shown as row (row)}
                {@render statusRow(row)}
            {/each}
            {#if statusRows.hidden.length > 0}
                <button
                    type="button"
                    class="self-start rounded-md border border-darkborderc px-2 py-1 text-sm text-textcolor2 hover:bg-darkbg focus:outline-hidden focus:ring-2 focus:ring-selected"
                    data-memory-status-more
                    aria-expanded={statusesExpanded}
                    onclick={() => (statusesExpanded = !statusesExpanded)}
                >
                    {statusesExpanded
                        ? text.statusHide(statusRows.hidden.length)
                        : text.statusMore(statusRows.hidden.length)}
                </button>
                {#if statusesExpanded}
                    {#each statusRows.hidden as row (row)}
                        {@render statusRow(row)}
                    {/each}
                {/if}
            {/if}

            <div class="flex flex-col flex-1 min-h-0 overflow-y-auto" tabindex="-1">
                {#if chatRef && ActiveTab && (activeTab.value !== "log" || transcript.complete)}
                    {#key chatIdentity}
                        <ActiveTab
                            {chatRef}
                            transcriptComplete={transcript.complete}
                            {readOnly}
                            {refresh}
                            {manualRefresh}
                            {focus}
                            {open}
                            {jump}
                            rebuild={() => pressRebuild("rebuild")}
                            {rebuildOffer}
                            onContents={keepContents}
                            {beginContentsRead}
                        />
                    {/key}
                {/if}
            </div>
        </div>
    </div>
</div>
