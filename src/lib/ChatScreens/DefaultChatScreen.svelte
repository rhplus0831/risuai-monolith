<script lang="ts">
    import { getModelInfoForMode } from "src/ts/model/modellist";
    import { selectedCharacter, characterList } from "src/ts/storage/characterStore.svelte";
    import { effectiveCharacterState, resolvedEffectiveCharacterNow } from "src/ts/storage/characterVersions.svelte";
    import { settings, activePersona, currentPersonaRecord } from "src/ts/storage/settingsViews.svelte";
    import Suggestion from "./Suggestion.svelte";
    import {
        CameraIcon,
        StickyNoteIcon,
        DatabaseIcon,
        GlobeIcon,
        ImagePlusIcon,
        LanguagesIcon,
        Laugh,
        LoaderCircleIcon,
        MenuIcon,
        MessageCircleQuestionIcon,
        MicOffIcon,
        PackageIcon,
        PencilLineIcon,
        PinIcon,
        Plus,
        RefreshCcwIcon,
        ReplyIcon,
        Send,
        StepForwardIcon,
        XIcon,
        BrainIcon,
        ArrowDown,
        ArrowUp,
        ArrowUpToLine,
        ArrowDownToLine,
        ChevronRightIcon,
        CompassIcon,
        Hash,
    } from "@lucide/svelte";
    import {
        PlaygroundStore,
        createSimpleCharacter,
        hypaV3ModalOpen,
        memoPanelOpen,
        onboardingModalStore,
        ShowLatestMessageStore,
        additionalChatMenu,
        additionalFloatingActionButtons,
        chatPanelStore,
        chatBindingDialog,
    } from "../../ts/stores.svelte";
    import { keepClear } from "../../ts/gui/keepClear.svelte";
    import { chatBinding } from "../../ts/storage/chatBinding.svelte";
    import { loadOverrideOwner, overrideOwnerUnloaded, refuseOrphanedOverrides } from "src/ts/process/loreOverrides";
    import { findDynamicSlotMismatch, refuseDynamicSlotMismatch } from "src/ts/process/dynamicSlotGuard";
    import { askLoreBudgetStop, wantsLoreBudgetStop } from "src/ts/process/loreBudgetStop";
    import type { ServerSendResult } from "src/ts/process/serverGeneration";
    import { onDestroy, tick, untrack } from "svelte";
    import Chat from "./Chat.svelte";
    import {
        greetingIndex,
        greetingText,
        nextGreetingIndex,
        previousGreetingIndex,
    } from "../../../shared/greetings.ts";
    import { RISU_APP_INTERNAL_DRAG_TYPE, RISU_SIDEBAR_DRAG_TYPE } from "../../ts/dragTypes";
    import { resolveChatNavStyle, resolveSendKeyMode } from "../../../shared/database.ts";
    import { continueTurn } from "../../../shared/eligibleHistory.ts";
    import { GENERATION_STAGES } from "../../../shared/jobs.ts";
    import { chatMemoryAlgorithm } from "../../../shared/chatMemory.ts";
    import { STRUCTURED_MEMORY_ALGORITHM } from "../../../shared/structuredMemory.ts";
    import { getActiveOnboarding, isOnboardingPending } from "src/ts/onboarding";
    import OnboardingFloatingButton from "../Others/OnboardingFloatingButton.svelte";
    import { ChatStyleRegistry, setChatStyleRegistry } from "../../ts/parser/chatStyles";
    import { type Message } from "../../ts/storage/database.svelte";
    import {
        appendMessage,
        isActiveChat,
        chatOwnerToken,
        type ChatRef,
        currentChatRef,
        ensureChatWindowLoaded,
        ensureFullChatLoaded,
        ensureChatTailLoaded,
        readDetachedChatRows,
        chatWindow,
        heldMessageById,
        isChatMessageMissing,
        loadChatMessageRows,
        loadChatWindow,
        findChat,
        onChatRemoved,
        pinChat,
        retrySelectedChatLoad,
        setChatMeta,
        selectedChat,
        selectedChatLoad,
    } from "../../ts/storage/chatStore.svelte";
    import { getCharImage } from "../../ts/characters";
    import { sendChat } from "../../ts/process/index.svelte";
    import {
        chatStatusKey,
        generatingChatKeys,
        foreignJobChatKeys,
        isChatBusy,
        memoryHealthStates,
    } from "src/ts/process/chatStatus.svelte";
    import { requestMemoryPanelTarget } from "src/ts/process/structuredMemory.svelte";
    import { beginLocalSend, isLocalSend, localSends } from "src/ts/process/localSends";
    import { openOocPanel } from "src/ts/ooc/oocPanel.svelte";
    import { createSendAborts } from "src/ts/process/sendAborts.svelte";
    import { createInputHookRuns } from "src/ts/process/inputHookRuns.svelte";
    import { runInputHook } from "src/ts/process/inputHooks";
    import { draftHookOf, type InputHook } from "../../../shared/inputHooks.ts";
    import { followedJobs, followedJobsOf, loadingJobChats, stopChatJob } from "src/ts/process/serverCommands";
    import HandoffControls from "./HandoffControls.svelte";
    import RemoteSendMarker from "./RemoteSendMarker.svelte";
    import InputHookPicker from "./InputHookPicker.svelte";
    import { jobStages, jobRetries, chatStageOf } from "src/ts/process/jobStages";
    import { foreignGeneration } from "src/ts/process/generationProgress.svelte";
    import { abortGenerationJob, generationClientId } from "src/ts/network/generationJobs";
    import { sleep } from "../../ts/util";
    import { isMobile as isPlatformMobile } from "../../ts/platform";
    import { language } from "../../lang";
    import { isExpTranslator, translate } from "../../ts/translator/translator";
    import { chatTranslationSettings } from "../../ts/translator/chatTranslation.svelte";
    import { usesStoredTranslation } from "../../ts/translator/storedTranslation.svelte";
    import { delayedBusySince } from "../../ts/translator/translationBusy.svelte";
    import {
        alertInput,
        alertClear,
        alertConfirm,
        type alertData,
        alertError,
        alertNormal,
        alertToast,
        alertWait,
    } from "../../ts/alert";
    import sendSound from "../../etc/send.mp3";
    import CreatorQuote from "./CreatorQuote.svelte";
    import { stopTTS } from "src/ts/process/tts";
    import MainMenu from "../UI/MainMenu.svelte";
    import CssImportBanner from "./CssImportBanner.svelte";
    import RefusedDataBanner from "../UI/RefusedDataBanner.svelte";
    import RemoteMediaBanner from "./RemoteMediaBanner.svelte";
    import ClosedChatScreen from "./ClosedChatScreen.svelte";
    import { selection } from "src/ts/storage/selection.svelte";
    import AssetInput from "./AssetInput.svelte";
    import {
        aiLawApplies,
        chatFoldedState,
        chatFoldedStateMessageIndex,
        downloadFile,
        withFileSrcFetch,
    } from "src/ts/globalApi.svelte";
    import { v4 } from "uuid";
    import { neighborCandidateId, rerollCarrier, switchCandidate } from "src/ts/process/rerollCandidates";
    import { rerollTurnStart, restoredScriptstate } from "../../../shared/rerollCandidates.ts";
    import { awaitServerRerollsInPlace, serverRerollsInPlace } from "src/ts/network/eventFeed";
    import { createRerollHistory } from "src/ts/process/rerollHistory";
    import { composerSendText, createSendDrafts, type SendDraft } from "src/ts/process/sendDraft";
    import { composerSendRefusal, localSendRefusal } from "src/ts/plugins/devicePlugins";
    import { remoteSend } from "src/ts/network/remoteSend";
    import { hostMode } from "src/ts/network/remoteHost";
    import { get } from "svelte/store";
    import { createComposer, type ComposerDraft } from "src/ts/process/composerDrafts.svelte";
    import { pageDraftJournal } from "src/ts/storage/draftJournal";
    import { getResourceEpoch } from "src/ts/storage/resourceClient";
    import {
        holdUnloadWarning,
        flushResources,
        GenerationBlockedError,
        refreshStaleChat,
    } from "src/ts/storage/resourceSync.svelte";
    import { createInputTranslation, handleComposerKeydown } from "src/ts/process/inputTranslation.svelte";
    import { isCommandLine, processMultiCommand } from "src/ts/process/command";
    import { postChatFile } from "src/ts/process/files/multisend";
    import { getInlayMedia, getInlayObjectUrl } from "src/ts/process/files/inlays";
    import { composerPlaceholder } from "./composerPlaceholder";
    import Chats from "./Chats.svelte";
    import ContextMeter from "./ContextMeter.svelte";
    import MemoryThreadReminder from "./MemoryThreadReminder.svelte";
    import ChatStatusBadge from "../SideBars/ChatStatusBadge.svelte";
    import { memoryHealthText } from "../SideBars/chatStatus";
    import Button from "../UI/GUI/Button.svelte";
    import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
    import { getAdditionalChatLoadPages, getInitialChatLoadPages } from "src/ts/chatLoadPages";
    import {
        cancelMessageJump,
        claimMessageJump,
        completeMessageJump,
        isMessageJumpCurrent,
        type MessageJump,
        messageJumpStopped,
        pendingMessageJump,
    } from "src/ts/messageSearch.svelte";
    import { runMessageJump, type MessageJumpTarget } from "./messageJump";
    import { clampTurnNumber, computeStepTarget, findVisibleMessageIndex } from "./chatNav";
    import { prepareScreenshotCapture } from "./screenshotCapture";
    import { composeScreenshot, measureScreenshotRow, planScreenshotPages, untilAborted } from "./screenshotExport";
    import {
        screenshotKeyIndex,
        screenshotRowKey,
        screenshotMessageIndex,
        provideScreenshotSelection,
        screenshotSelectionWindow,
        toggleScreenshotRow,
    } from "./screenshotSelection";

    /**
     * The chat screen inside the layout of `ChatScreen.svelte`: the composers, send/reroll, and the menus. It shows
     * the home menu or the playground menu without a selected character, `ClosedChatScreen.svelte` while
     * `selection.chatOpen` is false (the playground chat is always open), a loading or load-failure state while the
     * selected chat loads, and otherwise the chat.
     * Consumed snapshots acquire an inlay owner before clearing; restored drafts acquire the composer
     * owner before releasing it. Send ownership covers lore-stop repeats and ends through detached
     * server confirmation. Unmounted retained drafts hand their claims to the browser journal.
     *
     * The screen owns the transcript's row window (`loadPages`); `Chats.svelte` renders it and asks for trims
     * (`onTrim`), which the screen refuses during a screenshot, a message jump, or an unbounded window. The chat
     * scroller publishes `settings.ui.chatScreenWidth` as `--chat-screen-width`; the transcript, the composer, and
     * the rows around them carry `chat-screen-content-width` (`src/styles.css`), and a new row in the scroller gets
     * the class too.
     */

    const isMobileDevice = () =>
        isPlatformMobile ||
        (typeof window !== "undefined" && Boolean(window.matchMedia?.("(pointer: coarse)")?.matches));
    let navAnchor: {
        chatKey: string;
        owner: ReturnType<typeof chatOwnerToken>;
        startIndex: number;
        loadedCount: number;
        localIndex: number;
        scrollTop: number;
        visibleIndex: number | null;
    } | null = null;
    const subModel = $derived(getModelInfoForMode("submodel").id);
    /** Which memory view the menu row opens. */
    const memoryMenuKind = $derived.by(() => {
        const algorithm = chatMemoryAlgorithm(selectedChat());
        if (algorithm === STRUCTURED_MEMORY_ALGORITHM) return "structuredMemory";
        if (algorithm === "hypaMemoryV3") return "hypaV3";
        return null;
    });
    /** The open chat's memory health state, shown above the composer and opening the panel like the menu row. */
    const memoryHealth = $derived.by(() => {
        const ref = currentChatRef();
        return ref ? (memoryHealthStates().get(chatStatusKey(ref)) ?? null) : null;
    });

    const loadPlaygroundMenu = () => import("../Playground/PlaygroundMenu.svelte").then((m) => m.default);

    interface Props {
        openModuleList?: boolean;
        openChatList?: boolean;
        customStyle?: string;
        /** The width of the area around this screen (`ChatScreen.svelte`), in px. */
        areaWidth?: number;
    }

    const sendDrafts = createSendDrafts();
    const inputHookRuns = createInputHookRuns();
    const isScreenBusy = (ref: ChatRef) => isChatBusy(ref) || inputHookRuns.kindOf(ref) !== null;
    const composer = createComposer({
        journal: pageDraftJournal(),
        epoch: getResourceEpoch,
        adopt: (key, draft) => {
            const [chaId, chatId] = key.split("\u0000");
            sendDrafts.adopt({ chaId, chatId }, draft);
        },
        clearRetry: sendDrafts.clearRetry,
        retryIdFor: (key, draft) => {
            const [chaId, chatId] = key.split("\u0000");
            return sendDrafts.retryIdFor({ chaId, chatId }, draft);
        },
    });

    // Reuse the upload's cached Blob when available. Missing bytes still show the removable placeholder.
    async function attachmentPreview(id: string) {
        const media = await getInlayMedia(id);
        if (!media) return null;
        if (media.type === "signature") return media;
        const url = await getInlayObjectUrl(id);
        return url ? { type: media.type, url } : null;
    }

    let displayGeneration = 0;
    onDestroy(() => {
        displayGeneration++;
        composer.destroy();
        sendDrafts.destroy();
    });
    let openMenu = $state(false);
    const rerollHistory = createRerollHistory();
    /** A reroll press is waiting for the feed's hello; further presses do nothing until it is answered. */
    let rerollAwaitsHello = false;
    const chatKeyOf = (ref: ChatRef) => `${ref.chaId}\u0000${ref.chatId}`;
    let btwPicker: { ref: ChatRef; hooks: InputHook[] } | null = $state.raw(null);
    let btwResults: ReadonlyMap<string, string> = $state.raw(new Map());
    const btwResult = $derived.by(() => {
        const ref = currentChatRef();
        return ref && ref.chaId !== "§playground" ? btwResults.get(chatKeyOf(ref)) : undefined;
    });
    let toggleStickers: boolean = $state(false);
    let showNewMessageButton = $state(false);
    let chatsInstance: any = $state();
    let revealing = $state(false);
    let showOpeningLoading = $state(false);
    // Rows added above the view wait out the reader's scroll; loading more meanwhile would only
    // stack more of them while the transcript's top stays in reach (held rows add no height).
    let rowsHeld = $state(false);
    let greetingInstance: { whenRendered: () => Promise<void> } | undefined = $state();
    // Running jumps to a message: trimming waits for them.
    let scrollingToMessage = $state(0);
    const isScrollingToMessage = $derived(scrollingToMessage > 0);
    /** The chat scroller (`.default-chat-screen`): jumps look their rows and images up under it. */
    let chatScroller: HTMLElement | undefined = $state();
    let takingScreenshot = $state(false);
    /**
     * The screenshot's selection mode (`screenshotSelection.ts`): the menu's Screenshot opens it, a click on a row
     * toggles it (Shift, or the bar's range toggle, adds the rows from the last clicked row), and the bar captures
     * the selected rows or every row. Leaving the chat ends it.
     */
    let screenshotSelecting = $state(false);
    let screenshotSelected = $state.raw(new Set<string>());
    let screenshotRangeMode = $state(false);
    let screenshotAnchor: string | null = null;
    /** The running screenshot's abort (its wait's Cancel, or leaving its chat), and the selection it captures. */
    let screenshotController: AbortController | null = null;
    /** How long a canceled capture's font preparation keeps asset fetches signed (`screenShot`). */
    const FONT_SIGNING_HOLD_MS = 60_000;
    let capturingSelection: { keys: ReadonlySet<string>; chat: string | null } | null = $state.raw(null);
    onDestroy(() => screenshotController?.abort());
    const selectedRows = provideScreenshotSelection();
    const screenshotIndices = $derived.by(() => screenshotMessageIndex(messages));
    const screenshotSelectedCount = $derived(
        [...screenshotSelected].filter((key) => screenshotKeyIndex(key, messages, screenshotIndices) !== null).length,
    );
    // The chat rows' shared stylesheets: one per distinct CSS, after the rows.
    const chatStyles = new ChatStyleRegistry();
    setChatStyleRegistry(chatStyles);
    onDestroy(() => chatStyles.destroy());
    let {
        openModuleList = $bindable(false),
        openChatList = $bindable(false),
        customStyle = "",
        areaWidth,
    }: Props = $props();
    /** The selected character's own record (the head): the target of this screen's character writes. */
    const headCharacter = $derived.by(() => {
        const character = selectedCharacter();
        return character?.type === "character" ? character : undefined;
    });
    /** A pinned chat displays the head while its read-only snapshot loads or is unavailable. */
    const currentCard = $derived(effectiveCharacterState());
    const currentCharacter = $derived(currentCard.character?.type === "character" ? currentCard.character : undefined);
    // Dismissing fallback notes leaves both the arriving snapshot and unpinned chats free to show their notes.
    let dismissedQuote: { versionId: string; character: object } | null = $state.raw(null);
    const quoteDismissed = $derived(
        dismissedQuote !== null &&
            dismissedQuote.versionId === currentCard.versionId &&
            dismissedQuote.character === currentCharacter,
    );
    function dismissQuote() {
        if (currentCard.state === "head" && headCharacter) {
            headCharacter.removedQuotes = true;
        } else if (currentCard.versionId && currentCharacter) {
            dismissedQuote = { versionId: currentCard.versionId, character: currentCharacter };
        }
    }
    let currentChat = $derived(selectedChat());
    const ownedJobIds = $derived.by(() => {
        const ref = currentChatRef();
        return ref ? followedJobsOf($followedJobs, ref) : [];
    });
    // The chat is on screen: its chat is open, or it is the playground chat (always open).
    let chatShown = $derived(
        currentCharacter !== undefined && (selection.chatOpen || currentCharacter.chaId === "§playground"),
    );
    const draftHook = $derived(draftHookOf(settings.inputHooks ?? [], currentChat?.draftHookId));
    /** Mounts the Draft textarea: the chat has a Draft hook, or text is left in the box. */
    const showDraft = $derived(currentCharacter?.chaId !== "§playground" && (!!draftHook || composer.draft !== ""));
    const draftRunning = $derived(inputHookRuns.kindOf(currentChatRef()) === "draft");
    /** Set while the Draft textarea has focus, so emptying it does not collapse the card under the caret. */
    let draftFocused = $state(false);
    /**
     * The mounted Draft card is displayed only with something to review: Draft text, a running Draft hook,
     * or the focused textarea. With a hook selected and nothing to review the composer shows the main box alone.
     */
    const draftCardShown = $derived(composer.draft !== "" || draftRunning || draftFocused);
    /**
     * The main Send runs the Draft hook and sends nothing (`sendMain`), so its button says so. A leading `/`
     * goes through the command pipeline first and keeps the Send icon, also when no command matches it.
     */
    const sendMakesDraft = $derived(
        !!draftHook &&
            currentCharacter?.chaId !== "§playground" &&
            composer.input.trim() !== "" &&
            !composer.input.startsWith("/"),
    );
    // While the selected chat loads (null when it is loaded or nothing is selected).
    let selectedLoad = $derived(selectedChatLoad());
    /**
     * The selected chat cannot be sent until its binding is complete: the send button sets it up, and the
     * main, Draft, and translation composers are `readonly`, not `disabled`, so they keep their text, focus,
     * and the focus hotkey, and Enter still opens the setup (in Draft only when `draftSendDisabled` is false).
     * Nothing can be typed meanwhile, and a pasted image is ignored. Text other controls add (a suggestion, an
     * additional asset) still lands in the draft, which a send keeps until the setup is done; a `/` command
     * line still runs first and is consumed.
     */
    let bindingIncomplete = $derived.by(() => {
        const ref = currentChatRef();
        return ref !== null && chatBinding(ref)?.ok === false;
    });
    let messages = $derived(currentChat?.message ?? []);
    // The greeting and creator notes precede every message. Keep them out of layout until the older rows show.
    const holdGreeting = $derived(
        messages.length > 0 && (revealing || rowsHeld) && !takingScreenshot && !isScrollingToMessage,
    );
    const totalMessages = $derived(chatWindow(currentChatRef())?.totalMessages ?? messages.length);
    // The open chat's identity: only a switch to another chat resets `loadPages`.
    let chatKey = $derived.by(() => {
        const ref = currentChatRef();
        return ref === null ? null : chatKeyOf(ref);
    });
    const autoLaunchedOnboardingChats = new Set<string>();
    $effect(() => {
        const ref = currentChatRef();
        const key = chatKey;
        const chat = currentChat;
        const character = currentCharacter;
        const cardState = currentCard.state;
        if (!chatShown || !ref || !key || !chat || !character || character.chaId === "§playground") {
            return;
        }
        if (cardState !== "head" && cardState !== "ready") {
            return;
        }
        if (chat.message.length > 0 || chatWindow(ref)?.hasOlder) {
            return;
        }
        if (!isOnboardingPending(character, chat) || autoLaunchedOnboardingChats.has(key)) {
            return;
        }
        autoLaunchedOnboardingChats.add(key);
        untrack(() => {
            onboardingModalStore.open = true;
        });
    });
    $effect(() => {
        void chatKey;
        showOpeningLoading = false;
        if (!revealing) return;
        const timer = setTimeout(() => (showOpeningLoading = true), 180);
        return () => clearTimeout(timer);
    });
    /**
     * Auto Translate Input needs a translation language. Its stored value outlives a language set to Disabled,
     * which also hides its menu entry, so on its own it would go on sending typed text.
     */
    const translatesInput = $derived(
        settings.memoryTranslateMedia.useAutoTranslateInput && settings.memoryTranslateMedia.translator !== "",
    );
    const inputTranslation = createInputTranslation({
        reverseDrafts: composer.reverseDrafts,
        translate,
        onError: (error) => alertError(error instanceof Error ? error : String(error)),
        isExperimental: isExpTranslator,
        enabled: () => translatesInput,
        getText: (field) => (field === "main" ? composer.input : composer.translate),
        setText: (field, text) => {
            if (field === "main") composer.input = text;
            else composer.translate = text;
        },
        getChatKey: () => chatKey,
        getStoredLanguage: () => (usesStoredTranslation() ? settings.memoryTranslateMedia.translator : ""),
        // A waiting send must not pick up a new destination, hook, text or attachment.
        getSubmission: () => {
            const ref = currentChatRef();
            return JSON.stringify([
                displayGeneration,
                chatShown,
                chatKey,
                ref && [chatOwnerToken(ref.chaId), chatBinding(ref)],
                currentChat?.characterVersionId,
                currentChat?.draftHookId,
                composer.input,
                composer.translate,
                composer.draft,
                composer.files,
            ]);
        },
        onSendEnded: (key) => alertToast(language.waitingSendEnded(key !== null && composer.removed(key))),
    });
    onDestroy(() => inputTranslation.cancel());
    /**
     * The translation box's icon spins while a provider translation runs, and a send that waits for it says so;
     * both only once the translation has lasted `TRANSLATION_BUSY_DELAY_MS`, so a quick one shows nothing.
     */
    const composerTranslating = delayedBusySince(() => inputTranslation.running);
    /** Files on their way into the shown composer. The line about them has the same delay. */
    const arrivingFiles = $derived(inputTranslation.filesArriving(chatKey));
    const attaching = $derived(arrivingFiles > 0);
    const attachingSince = delayedBusySince(() => attaching);
    /**
     * The press that waits sends a message, unlike a main Send that only makes a Draft of the text in the box or of the
     * translation it waits for.
     */
    const messageHeld = $derived(
        inputTranslation.sendHeld &&
            !(inputTranslation.holds(sendMessage) && (sendMakesDraft || (draftHook && inputTranslation.sendWaiting))),
    );
    // Only this page can still send a message that waits here.
    $effect(() => {
        if (inputTranslation.sendHeld) return holdUnloadWarning();
    });
    onDestroy(
        onChatRemoved(({ chaId, chatId }) => {
            if (chatId === null ? chatKey?.startsWith(chaId + "\u0000") : chatKey === chatKeyOf({ chaId, chatId }))
                inputTranslation.cancel();
        }),
    );
    $effect(() => {
        if (!chatShown || !translatesInput) {
            inputTranslation.cancel();
        }
    });
    /**
     * How many messages render from the end (or from the fold); load more grows it, an append at the bottom may
     * trim it. Unfolding (the show-all button) adds `messages.length - foldedIndex`, so the folded window's oldest
     * row stays shown.
     */
    let loadPages = $derived.by(() => {
        chatKey;
        return untrack(() => getInitialChatLoadPages(settings.ui));
    });
    let windowEnd = $state<number | null>(null);
    // After a remount, the last held row may still be in a historical slice.
    const hasNewerMessages = $derived(windowEnd !== null || chatWindow(currentChatRef())?.hasNewer);
    let paging = false;
    let navigationGeneration = 0;
    $effect(() => {
        chatKey;
        windowEnd = null;
    });
    $effect(() => {
        chatKey;
        chatShown;
        displayGeneration++;
        navigationGeneration++;
    });
    $effect(() => {
        chatKey;
        chatShown;
        untrack(() => {
            endScreenshotSelection();
            screenshotController?.abort();
        });
    });
    // A selected capture's window follows the transcript: a reply appended meanwhile would otherwise push its
    // oldest selected row out. Before the DOM update, so `Chats` never unmounts that row.
    // Only in the capture's own chat: a chat switch aborts it, but this effect runs before that abort settles.
    $effect.pre(() => {
        const capturing = capturingSelection;
        if (!capturing || capturing.chat !== chatKey) return;
        const length = messages.length;
        const folded = chatFoldedStateMessageIndex.index;
        untrack(() => {
            if (length === 0) return;
            loadPages = screenshotSelectionWindow({ keys: capturing.keys, messages, loadPages, folded });
        });
    });
    $effect(() => {
        const wanted = screenshotSelecting ? screenshotSelected : new Set<string>();
        untrack(() => {
            for (const key of selectedRows) if (!wanted.has(key)) selectedRows.delete(key);
            for (const key of wanted) selectedRows.add(key);
        });
    });
    $effect(() => {
        chatKey;
        inputTranslation.cancel();
        untrack(() => {
            composer.switchTo(chatKey);
            const ref = currentChatRef();
            if (ref) {
                const draft = sendDrafts.takeUnplaced(ref, (send) => composerEmptyFor(ref, send));
                if (draft) {
                    if (composer.placeSend(chatKeyOf(ref), draft)) sendDrafts.placed(ref, draft);
                }
            }
            if (ref) {
                void composer
                    .restore(chatKeyOf(ref), {
                        landed: async (userMessageId) => {
                            const release = pinChat(ref);
                            try {
                                const chat = await ensureChatWindowLoaded(ref);
                                if (!chat || chat !== findChat(ref)) return undefined;
                                // Named reads skip held rows. A moved or unavailable read leaves the send unconfirmed.
                                await loadChatMessageRows(ref, [userMessageId]);
                                if (chat !== findChat(ref)) return undefined;
                                const message = heldMessageById(ref, userMessageId);
                                if (message) return message.role === "user";
                                return isChatMessageMissing(ref, userMessageId) ? false : undefined;
                            } catch {
                                return undefined;
                            } finally {
                                release();
                            }
                        },
                    })
                    .then((draft) => {
                        if (draft)
                            sendDrafts.adopt(
                                ref,
                                {
                                    input: draft.text,
                                    userMessageId: draft.userMessageId,
                                    requestId: draft.requestId,
                                    ...(draft.composer ? { composer: draft.composer } : {}),
                                },
                                draft.sharedId,
                            );
                    });
            }
        });
    });

    async function scrollToBottom() {
        const ref = currentChatRef();
        if (ref) await scrollToChatTarget(ref, { bottom: true });
    }
    // A notification's chat, open already or not: its newest message from the start, wherever the
    // reader left it. A chat that opens anew is aligned by its opening too.
    $effect(() => {
        if (ShowLatestMessageStore.value) {
            ShowLatestMessageStore.value = false;
            if (untrack(() => hasNewerMessages)) {
                untrack(() => void scrollToBottom().catch(alertError));
            } else void tick().then(() => chatsInstance?.scrollToLatestMessage());
        }
    });
    // Claim a requested jump once its chat is selected, loaded and shown, before any await.
    $effect(() => {
        const pending = pendingMessageJump();
        if (!pending) return;
        const ref = currentChatRef();
        if (
            ref === null ||
            ref.chaId !== pending.ref.chaId ||
            ref.chatId !== pending.ref.chatId ||
            selectedLoad !== null ||
            !chatShown ||
            !currentChat ||
            !chatsInstance ||
            !chatScroller
        ) {
            return;
        }
        untrack(() => {
            const claimed = claimMessageJump(ref);
            if (claimed) {
                void scrollToMessageId(claimed);
            }
        });
    });

    let destroyed = false;
    /** The active jump and its cancellation when the chat screen changes. */
    let ownedJump: { stop(): void; isCurrent(): boolean } | null = null;
    function stopOwnedJump() {
        const previous = ownedJump;
        ownedJump = null;
        previous?.stop();
    }
    onDestroy(() => {
        destroyed = true;
        stopOwnedJump();
    });
    $effect.pre(() => {
        chatKey;
        chatShown;
        chatsInstance;
        chatScroller;
        untrack(() => {
            if (ownedJump && !ownedJump.isCurrent()) stopOwnedJump();
        });
    });

    /** The transcript as the effect below last saw it: `windowEnd` and the rows array tell a replaced slice from a navigation. */
    let observedTranscript:
        | {
              key: string | null;
              tail?: string;
              hasNewer: boolean;
              endId?: string;
              windowEnd: number | null;
              rows: readonly unknown[];
          }
        | undefined;
    $effect.pre(() => {
        const tail = messages.at(-1)?.chatId;
        const state = chatWindow(currentChatRef());
        const previous = observedTranscript;
        if (previous?.key === chatKey) {
            const end = () =>
                previous.endId ? messages.findIndex((message) => message.chatId === previous.endId) : -1;
            if (previous.hasNewer && !state) {
                // Full hydration reveals an existing tail, not an appended reply. Keep the
                // historical end by id before Chats diffs its rows: Remove subsequent is still
                // awaiting this load and must not lose its mounted row (and pending action).
                const at = end();
                windowEnd = at >= 0 ? at : null;
                if (at < 0) navAnchor = null;
            } else if (previous.hasNewer && previous.rows !== messages && previous.windowEnd === windowEnd) {
                // A refresh or hydration put other rows in place of a detached window: the reader's end
                // stays on its row. When that row is gone it stays near its index, unless the rows now
                // reach a tail the window did not hold, which is followed. A navigation sets `windowEnd`
                // itself, and one that only moved it replaced no rows.
                const at = end();
                const last = messages.length - 1;
                const next =
                    at >= 0
                        ? at
                        : state?.hasNewer || tail === previous.tail
                          ? Math.min(last, previous.windowEnd ?? last)
                          : -1;
                if (at < 0) navAnchor = null;
                // The last row of rows that reach the newest message is the followed tail; an end that
                // was the last held row stays that.
                windowEnd =
                    next < 0 || (next === last && (!state?.hasNewer || previous.windowEnd === null)) ? null : next;
            } else if (!state?.hasNewer && previous.tail && tail !== previous.tail) {
                windowEnd = null;
            }
        }
        observedTranscript = {
            key: chatKey,
            tail,
            hasNewer: state?.hasNewer ?? false,
            endId: messages[windowEnd ?? messages.length - 1]?.chatId,
            windowEnd,
            rows: messages,
        };
    });

    /**
     * Follows the live tail a send installed in place of a detached older window, while the screen
     * still shows that chat. The effect above may run after this: it must find the tail already observed,
     * or it would put the end back on the historical row.
     */
    function followSendTail(ref: ChatRef) {
        if (destroyed || chatKey !== chatKeyOf(ref)) return;
        windowEnd = null;
        navAnchor = null;
        const tail = messages.at(-1)?.chatId;
        observedTranscript = { key: chatKey, tail, hasNewer: false, endId: tail, windowEnd: null, rows: messages };
    }

    async function pageHistory(direction: "older" | "newer") {
        const ref = currentChatRef();
        if (!ref || paging || takingScreenshot) return;
        const owner = chatKey;
        const chatOwner = chatOwnerToken(ref.chaId);
        const generation = ++navigationGeneration;
        stopOwnedJump();
        const isCurrent = () =>
            !destroyed &&
            generation === navigationGeneration &&
            owner === chatKey &&
            chatOwnerToken(ref.chaId) === chatOwner &&
            chatShown;
        const count = getAdditionalChatLoadPages(settings.ui);
        const state = chatWindow(ref);
        const end = windowEnd ?? messages.length - 1;
        if (direction === "older" && end + 1 > loadPages) {
            loadPages += count;
            return;
        }
        if (direction === "newer" && end < messages.length - 1) {
            windowEnd = Math.min(messages.length - 1, end + count);
            if (windowEnd === messages.length - 1 && !state?.hasNewer) windowEnd = null;
            return;
        }
        if (!state || !(direction === "older" ? state.hasOlder : state.hasNewer)) return;
        paging = true;
        const before = messages.length;
        // The end row by id: the effect that keeps a replaced slice's end may already have moved `windowEnd`.
        const endId = windowEnd === null ? undefined : messages[windowEnd]?.chatId;
        try {
            // Fit whole scroll steps into the store's usual 80 rows. A larger step still gets one
            // request, bounded by the server's row limit. Only the requested step becomes visible.
            const limit = Math.min(2000, count * Math.max(1, Math.floor(80 / count)));
            const anchor =
                direction === "older" ? { beforeIndex: state.startIndex } : { startIndex: state.startIndex + before };
            const loaded = await loadChatWindow(ref, { ...anchor, limit }, true, isCurrent);
            if (!loaded || !isCurrent()) return;
            if (direction === "older") {
                if (windowEnd !== null) {
                    const at = endId ? messages.findIndex((message) => message.chatId === endId) : -1;
                    windowEnd = at >= 0 ? at : Math.min(messages.length - 1, end + messages.length - before);
                }
                loadPages += count;
            } else {
                windowEnd = Math.min(messages.length - 1, end + count);
                if (!chatWindow(ref)?.hasNewer && windowEnd === messages.length - 1) windowEnd = null;
            }
        } catch (error) {
            if (isCurrent()) alertError(error);
        } finally {
            paging = false;
        }
    }

    /** Waits until the scroller's images loaded or failed, at most 4 s or until `stopped`. */
    function settleImages(scroller: HTMLElement, stopped: Promise<void>): Promise<void> {
        const viewport = scroller.getBoundingClientRect();
        const images = Array.from(scroller.querySelectorAll("img")).filter((img) => {
            if (img.complete) return false;
            const bounds = img.getBoundingClientRect();
            return bounds.bottom >= viewport.top && bounds.top <= viewport.bottom;
        });
        if (images.length === 0) return Promise.resolve();
        return new Promise((resolve) => {
            let left = images.length;
            const finish = () => {
                clearTimeout(timer);
                for (const img of images) {
                    img.removeEventListener("load", settled);
                    img.removeEventListener("error", settled);
                }
                resolve();
            };
            const seen = new Set<EventTarget>();
            function settled(event: Event) {
                if (event.target && !seen.has(event.target)) {
                    seen.add(event.target);
                    left -= 1;
                    if (left === 0) finish();
                }
            }
            const timer = setTimeout(finish, 4000);
            for (const img of images) {
                img.addEventListener("load", settled);
                img.addEventListener("error", settled);
            }
            void stopped.then(finish);
        });
    }

    /**
     * Runs the screen's claimed jump through `runMessageJump`. A newer jump, a chat switch, a replaced transcript,
     * or the screen's destruction stops it. After every await the chat must still be selected and shown. The jump
     * finds messages by id and the greeting at -1. While it runs, trimming is suspended and the scroll anchor is released.
     */
    async function scrollToMessageId(jump: MessageJump) {
        await scrollToChatTarget(jump.ref, jump.messageId, jump.token);
    }

    async function scrollToChatTarget(
        ref: ChatRef,
        target: MessageJumpTarget | { absoluteIndex: number } | { bottom: true },
        token?: number,
    ) {
        stopOwnedJump();
        const generation = ++navigationGeneration;
        const chats = chatsInstance;
        const scroller = chatScroller;
        if (!chats || !scroller) {
            if (token !== undefined) cancelMessageJump(token);
            return;
        }
        let stop!: () => void;
        const stopped = new Promise<void>((resolve) => {
            stop = resolve;
        });
        if (token !== undefined) void messageJumpStopped(token).then(stop);
        const chatOwner = chatOwnerToken(ref.chaId);
        const owner = {
            stop: () => {
                stop();
                if (token !== undefined) cancelMessageJump(token);
            },
            isCurrent: () => {
                const now = untrack(() => currentChatRef());
                return (
                    !destroyed &&
                    generation === navigationGeneration &&
                    ownedJump === owner &&
                    (token === undefined || isMessageJumpCurrent(token)) &&
                    chatOwnerToken(ref.chaId) === chatOwner &&
                    now?.chaId === ref.chaId &&
                    now.chatId === ref.chatId &&
                    untrack(() => chatShown && chatsInstance === chats && chatScroller === scroller) &&
                    scroller.isConnected
                );
            },
        };
        ownedJump = owner;
        scrollingToMessage += 1;
        const isCurrent = owner.isCurrent;
        const pageSize = Math.min(200, getInitialChatLoadPages(settings.ui));
        const settle = async (wait: Promise<unknown>) => {
            const finished = await Promise.race([wait.then(() => true), stopped.then(() => false)]);
            return finished && isCurrent();
        };
        try {
            if (!isCurrent()) return;
            if (typeof target !== "string" && "bottom" in target) {
                navAnchor = null;
                if (chatWindow(ref)?.hasNewer && !(await settle(loadChatWindow(ref, {}, false, isCurrent)))) return;
                if (chatWindow(ref)?.hasNewer) return;
                chatFoldedState.data = null;
                windowEnd = null;
                loadPages = getInitialChatLoadPages(settings.ui);
                if (!(await settle(tick())) || !(await settle(chats.whenRendered()))) return;
                chats.scrollToLatestMessage();
                return;
            }
            let messageId: MessageJumpTarget;
            if (typeof target !== "string" && "absoluteIndex" in target) {
                const absoluteIndex = target.absoluteIndex;
                const start = chatWindow(ref)?.startIndex ?? 0;
                const count = selectedChat()?.message.length ?? 0;
                if (absoluteIndex < start || absoluteIndex >= start + count) {
                    const limit = pageSize;
                    if (
                        !(await settle(
                            loadChatWindow(
                                ref,
                                {
                                    startIndex: Math.max(0, absoluteIndex - Math.floor(limit / 2)),
                                    limit,
                                },
                                false,
                                isCurrent,
                            ),
                        ))
                    )
                        return;
                }
                const index = absoluteIndex - (chatWindow(ref)?.startIndex ?? 0);
                const id = selectedChat()?.message[index]?.chatId;
                if (!id) return;
                messageId = id;
            } else {
                messageId = target;
            }
            const outcome = await runMessageJump(messageId, {
                isCurrent,
                stopped,
                messages: () => untrack(() => selectedChat()?.message ?? null),
                foldedIndex: () => untrack(() => chatFoldedStateMessageIndex.index),
                clearFold: () => {
                    chatFoldedState.data = null;
                },
                prepareTarget: async (target) => {
                    const state = untrack(() => chatWindow(ref));
                    const current = untrack(() => selectedChat());
                    if (
                        state &&
                        (typeof target !== "string"
                            ? state.hasOlder
                            : !current?.message.some((row) => row.chatId === target))
                    ) {
                        return loadChatWindow(
                            ref,
                            typeof target === "string"
                                ? { messageId: target, limit: pageSize }
                                : { startIndex: 0, limit: pageSize },
                            false,
                            isCurrent,
                        );
                    }
                    return true;
                },
                setWindowEnd: (value) => {
                    if (!isCurrent()) return;
                    const length = untrack(() => selectedChat()?.message.length ?? 0);
                    windowEnd =
                        value === null ||
                        length === 0 ||
                        (value >= length - 1 && !untrack(() => chatWindow(ref)?.hasNewer))
                            ? null
                            : value;
                },
                loadPages: () => untrack(() => loadPages),
                setLoadPages: (value) => {
                    loadPages = value;
                },
                tick,
                whenRendered: (index) =>
                    index === -1 ? (greetingInstance?.whenRendered() ?? Promise.resolve()) : chats.whenRendered(index),
                findRow: (index) => {
                    const row = scroller.querySelector<HTMLElement>(`[data-chat-index="${index}"]`);
                    return row?.isConnected ? row : null;
                },
                scrollTo: (row) => row.scrollIntoView({ behavior: "instant", block: "start" }),
                settleImages: () => settleImages(scroller, stopped),
                ring: (row) => {
                    row.classList.add("ring-2", "ring-primary-500");
                    setTimeout(() => {
                        row.classList.remove("ring-2", "ring-primary-500");
                    }, 2000);
                },
            });
            if (outcome === "gone" && isCurrent()) alertNormal(language.messageSearch.messageGone);
            if (outcome === "loadFailed" && isCurrent()) alertError(language.messageSearch.jumpLoadFailed);
            if (outcome === "done" && isCurrent()) {
                const greeting = typeof messageId !== "string";
                const reachedLocalIndex = greeting
                    ? -1
                    : (untrack(() => selectedChat()?.message.findIndex((row) => row.chatId === messageId)) ?? -1);
                if (greeting || reachedLocalIndex !== -1) {
                    navAnchor = {
                        chatKey: chatKeyOf(ref),
                        owner: chatOwner,
                        startIndex: untrack(() => chatWindow(ref)?.startIndex ?? 0),
                        loadedCount: untrack(() => selectedChat()?.message.length ?? 0),
                        localIndex: reachedLocalIndex,
                        scrollTop: scroller.scrollTop,
                        visibleIndex: findVisibleMessageIndex(scroller),
                    };
                } else {
                    navAnchor = null;
                }
            } else {
                navAnchor = null;
            }
            if (token !== undefined) {
                if (outcome === "stopped" || outcome === "loadFailed" || !isCurrent()) cancelMessageJump(token);
                else completeMessageJump(token);
            }
        } catch (error) {
            navAnchor = null;
            if (token !== undefined) cancelMessageJump(token);
            console.error("The jump to the message failed", error);
        } finally {
            owner.stop();
            if (ownedJump === owner) {
                ownedJump = null;
            }
            scrollingToMessage -= 1;
        }
    }

    function stepMessage(direction: "prev" | "next") {
        const ref = currentChatRef();
        if (!ref || !chatScroller) return;
        const startIndex = chatWindow(ref)?.startIndex ?? 0;
        const visibleIndex = findVisibleMessageIndex(chatScroller);
        const currentIndex =
            navAnchor &&
            navAnchor.chatKey === chatKeyOf(ref) &&
            navAnchor.owner === chatOwnerToken(ref.chaId) &&
            navAnchor.startIndex === startIndex &&
            navAnchor.loadedCount === messages.length &&
            Math.abs(chatScroller.scrollTop - navAnchor.scrollTop) < 2 &&
            visibleIndex === navAnchor.visibleIndex
                ? navAnchor.localIndex
                : ((navAnchor = null), visibleIndex);
        const target = computeStepTarget(currentIndex, direction, {
            startIndex,
            loadedCount: messages.length,
            totalMessages,
            hasGreeting: currentCharacter !== undefined,
        });
        if (!target) return;
        return scrollToChatTarget(
            ref,
            target.kind === "greeting"
                ? { greeting: true }
                : {
                      absoluteIndex: target.kind === "local" ? startIndex + target.localIndex : target.absoluteIndex,
                  },
        );
    }

    function jumpToTop() {
        const ref = currentChatRef();
        if (ref) return scrollToChatTarget(ref, { greeting: true });
    }

    async function jumpToTurn() {
        const ref = currentChatRef();
        if (!ref || totalMessages < 1) return;
        const owner = chatOwnerToken(ref.chaId);
        const display = displayGeneration;
        const raw = await alertInput(language.chatNav.prompt.replace("{total}", String(totalMessages)));
        if (!raw || destroyed || !chatShown || display !== displayGeneration || chatOwnerToken(ref.chaId) !== owner)
            return;
        const now = currentChatRef();
        if (now?.chaId !== ref.chaId || now.chatId !== ref.chatId) return;
        const turn = clampTurnNumber(raw, totalMessages);
        if (turn === null) {
            alertNormal(language.chatNav.invalid.replace("{total}", String(totalMessages)));
            return;
        }
        await scrollToChatTarget(ref, { absoluteIndex: turn - 1 });
    }

    /** A file or a translation still on its way counts as input: a Continue waits for it and takes it along. */
    const canContinue = $derived(
        !chatWindow(currentChatRef())?.hasNewer &&
            messages.length >= 2 &&
            (composer.input || composer.files.length || attaching || (translatesInput && composer.translate)
                ? messages.at(-1)
                : continueTurn(messages)
            )?.role === "char",
    );

    const holdsCommands = () => isCommandLine(composer.input);
    /** The main Send. One function, so that `messageHeld` can tell it from the other sends that wait. */
    function sendMessage() {
        return sendMain(false);
    }
    /** A suggestion's send. Its text replaced the one that is translated, so it waits only for files. */
    async function send() {
        return inputTranslation.sendTranslated(sendMessage, false, holdsCommands);
    }
    function sendDraft() {
        return inputTranslation.sendTranslated(sendDraftMessage, false);
    }
    /**
     * A sent suggestion takes the message box over and the attached files along, so a message in progress asks
     * first. Undefined with nothing to ask about; a yes counts only while the chat it was asked in is shown, and
     * only for what the question named.
     */
    function confirmSuggestionSend(): Promise<boolean> | undefined {
        // Text in the translation box reaches the main box only with its translation, and a send clears both.
        const text = composer.input.trim() !== "" || (translatesInput && composer.translate.trim() !== "");
        const files = composer.files.length + arrivingFiles;
        if (!text && !files) return;
        const ref = currentChatRef();
        const key = chatKey;
        const display = displayGeneration;
        const { input } = composer;
        return alertConfirm(language.sendSuggestionConfirm(text, files > 0)).then((yes) => {
            if (!yes || !chatShown || chatKey !== key || displayGeneration !== display) return false;
            // A file is missing once it failed, which its own dialog says, once it came in as text of the box, or once
            // an earlier press took it along. The reply to that one is running then, and the send says so.
            const fileMissing = composer.files.length + arrivingFiles < files;
            if (fileMissing || (!text && composer.input !== input))
                return confirmSuggestionSend() ?? (ref !== null && isScreenBusy(ref));
            return true;
        });
    }
    function sendTranslated() {
        return submitTranslated(false);
    }
    function sendContinue() {
        return submitTranslated(true);
    }
    function submitTranslated(continueResponse: boolean) {
        const ref = currentChatRef();
        if (!ref || isScreenBusy(ref) || bindingIncomplete) return sendMain(continueResponse);
        const continueReply = () => {
            if (canContinue) return sendMain(true);
            alertToast(language.waitingSendEnded(false));
        };
        inputTranslation.sendTranslated(continueResponse ? continueReply : sendMessage, translatesInput, holdsCommands);
    }

    /** Attaches picked, pasted, or dropped files to `ref`'s composer, even if another chat is shown by then. */
    function attachFiles(ref: ChatRef, query: string | File | File[]) {
        return inputTranslation.attach(
            chatKeyOf(ref),
            async (wait) => {
                if (!Array.isArray(query)) return postChatFile(query, ref, wait);
                // Register the entire drop up front so waiting sends and dropFiles cover every file.
                wait.expect(query.length);
                const results: Awaited<ReturnType<typeof postChatFile>> = [];
                for (const file of query) {
                    if (wait.signal.aborted) break;
                    const loaded = await postChatFile(file, ref, {
                        signal: wait.signal,
                        // Already counted in the batch expectation above (and avoids clearing a waiting send).
                        expect() {},
                        fail: (count) => wait.fail(count),
                    });
                    if (loaded) results.push(...loaded);
                }
                return results;
            },
            (results) => addAttachments(ref, results),
        );
    }

    let chatFileDragDepth = $state(0);
    const chatFileDropOutlineClass = "outline-2 outline-dashed -outline-offset-2 outline-textcolor";
    // Intersection of extensions postChatFile routes to postInlayAsset and the ones postInlayAsset accepts.
    const chatDropFileExtensions = new Set([
        "jpg",
        "jpeg",
        "png",
        "webp",
        "gif",
        "avif",
        "wav",
        "mp3",
        "ogg",
        "flac",
        "mp4",
        "webm",
    ]);

    function isChatDropFile(file: File) {
        const extension = file.name.split(".").at(-1)?.toLowerCase();
        return extension ? chatDropFileExtensions.has(extension) : false;
    }

    function isInternalDrag(e: DragEvent) {
        const types = Array.from(e.dataTransfer?.types ?? []);
        return types.includes(RISU_APP_INTERNAL_DRAG_TYPE) || types.includes(RISU_SIDEBAR_DRAG_TYPE);
    }

    function isExternalMediaDrag(e: DragEvent) {
        if (isInternalDrag(e)) {
            return false;
        }
        const items = Array.from(e.dataTransfer?.items ?? []);
        if (items.length > 0) {
            return items.some(
                (item) =>
                    item.kind === "file" &&
                    (item.type.startsWith("image/") ||
                        item.type.startsWith("audio/") ||
                        item.type.startsWith("video/")),
            );
        }
        return Array.from(e.dataTransfer?.files ?? []).some(isChatDropFile);
    }

    function hasChatDropFileDrag(e: DragEvent) {
        return Boolean(currentChatRef()) && !bindingIncomplete && isExternalMediaDrag(e);
    }

    function handleChatFileDragEnter(e: DragEvent) {
        if (!hasChatDropFileDrag(e)) {
            return;
        }
        e.preventDefault();
        chatFileDragDepth += 1;
    }

    function handleChatFileDragOver(e: DragEvent) {
        if (!isExternalMediaDrag(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
            e.dataTransfer.dropEffect = !currentChatRef() || bindingIncomplete ? "none" : "copy";
        }
    }

    function handleChatFileDragLeave(e: DragEvent) {
        if (!hasChatDropFileDrag(e)) {
            return;
        }
        chatFileDragDepth = Math.max(0, chatFileDragDepth - 1);
    }

    async function handleChatFileDrop(e: DragEvent) {
        chatFileDragDepth = 0;
        if (isInternalDrag(e)) {
            return;
        }
        const files = Array.from(e.dataTransfer?.files ?? []).filter(isChatDropFile);
        if (files.length === 0) {
            return;
        }
        // Consume recognized external media before checking attachment eligibility so App.svelte does not import it.
        e.preventDefault();
        e.stopPropagation();
        const ref = currentChatRef();
        if (!ref || bindingIncomplete) {
            return;
        }
        await attachFiles(ref, files);
    }
    function addAttachments(ref: ChatRef, results: Awaited<ReturnType<typeof postChatFile>>) {
        if (!results) return;
        const key = chatKeyOf(ref);
        const draft = composer.at(key);
        for (const result of results) {
            if (result?.type === "asset") draft.addFile(result.data);
            if (result?.type === "text")
                inputTranslation.appendFile(key, draft, `{{file::${result.name}::${result.data}}}`);
        }
    }

    /**
     * A whole draft snapshot may replace only an entirely empty composer. An ordinary send needs the main and the
     * translation box: text typed into either is another message, whose translation would replace the one put back.
     */
    function composerEmptyFor(ref: ChatRef, send: SendDraft): boolean {
        const draft = composer.at(chatKeyOf(ref));
        return (
            draft.input === "" &&
            draft.translate === "" &&
            (!send.composer || (draft.draft === "" && draft.files.length === 0))
        );
    }

    /** Whether replacing or dropping this chat's Draft would lose text the hook did not write. */
    function draftEdited(key: string) {
        const { draft } = composer.at(key);
        return draft.trim() !== "" && draft !== composer.hookDrafts.get(key);
    }

    /** Asks before an edited Draft goes. A yes counts only while the same chat shows the same Draft. */
    async function confirmDraftLoss(key: string, question: string) {
        const { draft } = composer.at(key);
        const display = displayGeneration;
        return (
            (await alertConfirm(question)) &&
            chatShown &&
            chatKey === key &&
            displayGeneration === display &&
            composer.at(key).draft === draft
        );
    }

    async function runDraftHook(
        ref: ChatRef,
        hook: InputHook,
        submitted?: { input: string; draft: string; revision: number },
    ) {
        const key = chatKeyOf(ref);
        const revision = submitted?.revision ?? composer.textRevision(key);
        if (draftEdited(key)) {
            if (!(await confirmDraftLoss(key, language.inputHooks.remakeDraftConfirm))) return;
            // The hook runs on the text of the press. Once the main box holds another one, its result is dropped.
            if (composer.textRevision(key) !== revision) return;
        }
        if (isChatBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        const run = inputHookRuns.begin(ref, "draft");
        if (!run) {
            alertError(language.chatGenerating);
            return;
        }
        const { signal, release } = sendAborts.begin(ref);
        const display = displayGeneration;
        const eligible = () =>
            !signal.aborted &&
            chatShown &&
            selection.chatOpen &&
            chatKey === key &&
            displayGeneration === display &&
            !!findChat(ref) &&
            composer.textRevision(key) === revision;
        try {
            const draft = composer.at(key);
            const result = await runInputHook(hook, {
                ref,
                content: submitted?.input ?? draft.input,
                draft: submitted?.draft ?? draft.draft,
                signal,
            });
            if (!eligible()) return;
            if (!result.trim()) {
                alertError(language.errors.emptyText);
                return;
            }
            composer.at(key).draft = result;
            composer.hookDrafts.set(key, result);
            await tick();
            if (chatShown && chatKey === key && displayGeneration === display) focusDraftForReview();
        } catch (error) {
            if (eligible()) alertError(error instanceof Error ? error.message : String(error));
        } finally {
            release();
            run.end();
        }
    }

    /**
     * Moves the caret into a finished Draft, so the send key sends it and does not run the hook again.
     * Focus held elsewhere (a dialog, the sidebar) stays there. A touch device moves only from a composer
     * textarea, where the keyboard is already open.
     */
    function focusDraftForReview() {
        const active = document.activeElement;
        const typing = active === inputEle || active === inputTranslateEle || active === inputDraftEle;
        const idle = active === null || active === document.body || draftCardEle?.contains(active) === true;
        if (typing || (idle && !isMobileDevice())) inputDraftEle?.focus();
    }

    /**
     * Hands focus back to the main box when the Draft is sent or discarded, which also lets the emptied
     * card hide (`draftCardShown`). A touch device moves only from the Draft textarea.
     */
    function focusMainAfterDraft() {
        const active = document.activeElement;
        const idle = active === null || active === document.body || draftCardEle?.contains(active) === true;
        if (active === inputDraftEle || (idle && !isMobileDevice())) inputEle?.focus();
    }

    /** Drops the reviewed text, an edited one after a question. The main box keeps the text the hook ran on. */
    async function discardDraft() {
        const key = chatKey;
        if (key === null || bindingIncomplete || draftRunning) return;
        if (draftEdited(key) && !(await confirmDraftLoss(key, language.inputHooks.discardDraftConfirm))) return;
        composer.draft = "";
        inputTranslation.withdrawSend();
        focusMainAfterDraft();
    }

    function chooseBtwHook() {
        openMenu = false;
        const ref = currentChatRef();
        const hooks = (settings.inputHooks ?? []).filter((hook) => hook.type === "btw");
        if (!ref || ref.chaId === "§playground" || hooks.length === 0) return;
        if (hooks.length === 1) {
            void runBtwHook(ref, hooks[0]);
        } else {
            btwPicker = { ref, hooks };
        }
    }

    function runPickedBtwHook(hook: InputHook) {
        const picker = btwPicker;
        if (!picker) return;
        btwPicker = null;
        void runBtwHook(picker.ref, hook);
    }

    /** Keeps a BTW answer for its chat without changing any composer field or persisted record. */
    async function runBtwHook(ref: ChatRef, hook: InputHook) {
        if (!findChat(ref)) return;
        if (isChatBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        const run = inputHookRuns.begin(ref, "btw");
        if (!run) {
            alertError(language.chatGenerating);
            return;
        }
        const { signal, release } = sendAborts.begin(ref);
        const key = chatKeyOf(ref);
        const display = displayGeneration;
        const eligible = () =>
            !signal.aborted &&
            chatShown &&
            selection.chatOpen &&
            chatKey === key &&
            displayGeneration === display &&
            !!findChat(ref);
        try {
            const draft = composer.at(key);
            const result = (await runInputHook(hook, { ref, content: draft.input, draft: draft.draft, signal })).trim();
            if (signal.aborted || !findChat(ref)) return;
            if (!result) {
                if (eligible()) alertError(language.errors.emptyText);
                return;
            }
            btwResults = new Map(btwResults).set(key, result);
        } catch (error) {
            if (eligible()) alertError(error instanceof Error ? error.message : String(error));
        } finally {
            release();
            run.end();
        }
    }

    function dismissBtwResult() {
        const ref = currentChatRef();
        if (!ref) return;
        const next = new Map(btwResults);
        next.delete(chatKeyOf(ref));
        btwResults = next;
    }

    /**
     * The tail work of a send from a detached older window, under one pin. Local work is saved first, and
     * a conflict discard or a refusal of this chat stops the send here: the send preflight's own flush
     * starts later and no longer reports it. `peek` then reads the last stored row and leaves the held
     * window alone, for the checks that come before a confirmation or refusal. `install` puts the bounded
     * live tail window in place of the held one, for a send that is about to consume its input, and the
     * transcript follows it. After every await the character's chats must be the ones the send started
     * with, `shown` (the caller's display check) must hold, and the chat must not be busy.
     * Resolves to the chat's last row (`last: null` for an empty chat), or to null when the send must stop:
     * the reason was alerted, or the screen moved on.
     */
    async function sendTail(
        ref: ChatRef,
        step: "peek" | "install",
        options: { shown?: () => boolean; flushed?: boolean } = {},
    ): Promise<{ last: Pick<Message, "role" | "chatId"> | null } | null> {
        const owner = chatOwnerToken(ref.chaId);
        const current = () => {
            if (chatOwnerToken(ref.chaId) !== owner || options.shown?.() === false) return false;
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return false;
            }
            return true;
        };
        const release = pinChat(ref);
        try {
            if (!options.flushed) {
                try {
                    const { discarded, refused } = await flushResources();
                    if (discarded.length > 0) {
                        alertError(language.serverJob.discarded.send);
                        return null;
                    }
                    if (
                        refused.includes(`chats/${ref.chaId}/${ref.chatId}`) ||
                        refused.includes(`chats/${ref.chaId}`)
                    ) {
                        alertError(language.serverJob.refusedDraft);
                        return null;
                    }
                } catch (error) {
                    alertError(error instanceof GenerationBlockedError ? language.chatGenerating : error);
                    return null;
                }
                if (!current()) return null;
            }
            if (step === "peek") {
                const rows = await readDetachedChatRows(ref, { limit: 1 });
                if (chatOwnerToken(ref.chaId) !== owner || options.shown?.() === false) return null;
                if (rows.status !== "ok") {
                    alertError(isScreenBusy(ref) ? language.chatGenerating : language.error);
                    return null;
                }
                return current() ? { last: rows.messages.at(-1) ?? null } : null;
            }
            try {
                await ensureChatTailLoaded(ref);
            } catch (error) {
                if (chatOwnerToken(ref.chaId) === owner && options.shown?.() !== false)
                    alertError(error instanceof Error ? error : String(error));
                return null;
            }
            // The held rows changed whether or not the send goes on.
            followSendTail(ref);
            if (!current()) return null;
            return { last: findChat(ref)?.message.at(-1) ?? null };
        } finally {
            release();
        }
    }

    /**
     * Send (`send`) and Continue (`sendContinue`) from the selected chat's composer. The checks run in
     * this order, all before the composer or reroll history is consumed:
     * the chat busy or running a hook (`isScreenBusy`), a slash command (`processMultiCommand`, which
     * reserves the chat and consumes its line only if unchanged), the chat busy again after a line that is not
     * a command, an incomplete binding (`chatBindingDialog`), then orphaned lore overrides. A chosen Draft
     * hook runs on nonblank main text and returns without consuming anything; Continue, commands, blank main
     * text, and the playground keep the send path.
     * Last, a send that would run on this tab while a plugin is withheld here is refused
     * (`composerSendRefusal`); one a remote host can take goes on.
     * From a detached older window (`chatWindow(ref).hasNewer`) none of these checks moves the reader: an
     * empty Send reads the chat's last row for its checks (`sendTail`'s `peek`, after the Draft
     * hook branch), and only a send that passed them all, the confirmation below included, installs the
     * live tail window (`install`), right before the input is consumed. The checks run again on that tail,
     * and an empty send whose last row changed meanwhile starts over.
     * While the binding is incomplete the send button reads "Set up this chat" and keeps the
     * `button-icon-send` class, so the send hotkey opens the setup too, and the composers are read-only.
     * The send text is `composerSendText`, which appends the queued `{{inlayed::id}}` tags.
     * An empty Continue requires a reply at the end of the eligible history in the live window.
     * An empty Send can append "*says nothing*" with
     * `useSayNothing` on when the last message is a character reply or the chat is empty. It asks first
     * (`sayNothingConfirm`), after the plugin refusal and before anything is consumed. Both a yes and
     * a changed tail repeat the checks for the same composer snapshot while the same chat is shown.
     * Consuming the input clears the chat's bundle history, and nothing awaits between it and admission.
     *
     * The send asks to stop over the lore budget (`sendChatMain`'s `askLoreStop`). A stop opens the dialog
     * (`offerLoreStop`) when the chat holds the send's user message or there was no input; a stop whose
     * text went back to the composer shows the job's message as an alert instead. The repeat sends the same
     * input under the same `userMessageId` and a new request id, and never reads the composer again.
     */
    async function sendMain(
        continueResponse: boolean,
        retry?: { snapshot: ComposerDraft; sayNothingConfirmed: boolean },
    ) {
        // The chat this send writes to, captured before any await; everything after an await
        // resolves it again by id (and stops when it is gone).
        const ref = currentChatRef();
        if (!ref) {
            return;
        }
        const owner = chatOwnerToken(ref.chaId);
        const display = displayGeneration;
        const key = chatKeyOf(ref);
        const draft = composer.at(key);
        // Only this chat's own work refuses the send (a send of this tab, a followed job, or a lock),
        // before the text, translation draft, attachments, or reroll history are consumed; other chats
        // send at the same time.
        if (isScreenBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        const characterOf = () => characterList().find((character) => character?.chaId === ref.chaId);

        // Only the original press can submit a command. Later typing belongs to the next send.
        if (!retry && draft.input.startsWith("/")) {
            const submitted = draft.input;
            const release = beginLocalSend(ref);
            if (!release) {
                alertError(language.chatGenerating);
                return;
            }
            try {
                const commandProcessed = await processMultiCommand(submitted, ref);
                if (commandProcessed !== false) {
                    if (draft.input === submitted) {
                        draft.input = "";
                        if (chatKey === key) inputTranslation.invalidate();
                    }
                    return;
                }
            } catch (error) {
                alertError(error);
                return;
            } finally {
                release();
            }
            if (draft.input !== submitted) return;
            // Not a command: the chat may have started work meanwhile.
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return;
            }
        }
        const snapshot = retry?.snapshot ?? {
            input: draft.input,
            draft: draft.draft,
            translate: draft.translate,
            files: [...draft.files],
        };
        const composerRevision = composer.textRevision(key);
        const shown = () =>
            displayGeneration === display && chatKey === key && chatShown && chatOwnerToken(ref.chaId) === owner;
        // A pinned chat's override check below reads its version snapshot from the cache. A snapshot
        // that is not loaded is read first, then the owner, display, and busy state are checked again.
        if (overrideOwnerUnloaded(ref)) {
            const release = pinChat(ref);
            try {
                await loadOverrideOwner(ref);
            } finally {
                release();
            }
            if (!shown()) return;
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return;
            }
        }
        // Run again after each later await. An incomplete binding opens its setup before anything is
        // consumed (also for Continue): the text, the translation draft, and the attachments stay in this
        // chat's composer.
        const refused = () => {
            const char = characterOf();
            if (!char || char.type === "group" || !findChat(ref)?.message) return true;
            if (chatBinding(ref)?.ok === false) {
                chatBindingDialog.set(ref);
                return true;
            }
            return refuseOrphanedOverrides(ref);
        };
        if (refused()) {
            return;
        }
        const hook = draftHookOf(settings.inputHooks ?? [], findChat(ref)?.draftHookId);
        if (!continueResponse && ref.chaId !== "§playground" && snapshot.input.trim() && hook) {
            await runDraftHook(ref, hook, { ...snapshot, revision: composerRevision });
            return;
        }

        if (findDynamicSlotMismatch(ref)) {
            if (await refuseDynamicSlotMismatch(ref)) {
                return;
            }
            if (!shown() || refused()) {
                return;
            }
        }

        const input = composerSendText(snapshot);
        // A version read may have changed the displayed tail since the click. An empty Continue
        // must still have a reply, and relay eligibility depends on that reply's own id.
        const emptyContinue = continueResponse && input === "";
        if (emptyContinue && chatWindow(ref)?.hasNewer) return;
        const messages = findChat(ref)?.message ?? [];
        let last: Pick<Message, "role" | "chatId"> | null =
            (emptyContinue ? continueTurn(messages) : messages.at(-1)) ?? null;
        if (emptyContinue && last?.role !== "char") return;
        // Empty Send peeks without changing a detached window so a refusal or a cancelled
        // confirmation leaves the reader where they were.
        let flushed = false;
        if (input === "" && chatWindow(ref)?.hasNewer) {
            const tail = await sendTail(ref, "peek", { shown });
            if (!tail || !shown()) return;
            last = tail.last;
            flushed = true;
            if (refused()) return;
        }
        const emptySend = (row: typeof last) => ({
            saysNothing: !continueResponse && input === "" && settings.ui.useSayNothing && row?.role !== "user",
            unanchoredContinue: continueResponse && input === "" && (row?.chatId ?? null) === null,
        });
        // Check before consuming anything. Empty Send can relay, and empty Continue can relay when
        // it has a last message to name.
        const pluginRefused = (row: typeof last) => {
            const pluginRefusal = composerSendRefusal({
                remoteSend: get(remoteSend),
                hostMode: get(hostMode),
                unanchoredEmptyContinue: emptySend(row).unanchoredContinue,
            });
            if (pluginRefusal) alertError(pluginRefusal);
            return !!pluginRefusal;
        };
        if (pluginRefused(last)) {
            return;
        }
        const { saysNothing } = emptySend(last);
        // An empty Send that would post the placeholder asks first. The chat can change while the dialog is
        // open, so a yes starts over and rechecks everything; Continue never asks.
        if (saysNothing && !retry?.sayNothingConfirmed) {
            if (!(await alertConfirm(language.sayNothingConfirm))) return;
            if (!shown()) return;
            return sendMain(continueResponse, { snapshot, sayNothingConfirmed: true });
        }
        // The send is committed: a detached older window gives way to the live tail the send writes to.
        // The awaits end here, before anything is consumed, and every check above is made again on the tail.
        if (chatWindow(ref)?.hasNewer) {
            const tail = await sendTail(ref, "install", { shown, flushed });
            if (!tail || !shown()) return;
            if (input === "") {
                // Another writer changed the last row since it was read: the answers above are void.
                const before = emptySend(last);
                const now = emptySend(tail.last);
                if (now.saysNothing !== before.saysNothing || now.unanchoredContinue !== before.unanchoredContinue)
                    return sendMain(continueResponse, { snapshot, sayNothingConfirmed: false });
            }
            if (refused() || pluginRefused(tail.last)) return;
        }
        let serverInput: SendDraft | null = null;
        if (input === "") {
            if (saysNothing) {
                // Save the placeholder in chat history so generation can use it without running the input stage.
                appendMessage(ref, { role: "user", data: "*says nothing*" });
            }
        } else {
            // Retried text keeps its id: the server skips an input it already appended under it.
            serverInput = {
                input,
                ...sendDrafts.idsFor(ref, input, !continueResponse),
                translation: inputTranslation.sentPair(key, snapshot, input),
            };
            // Keep the typed text for automatic user translation only while both boxes still
            // match a completed reverse translation. Include the same ordered inlay tags.
            const original = inputTranslation.matchingOriginal(key, snapshot.input, snapshot.translate);
            if (snapshot.translate.trim() && original) {
                const { autoTranslate, translateBotOnly } = chatTranslationSettings(ref);
                if (autoTranslate && !translateBotOnly)
                    serverInput.inputOriginal = composerSendText({ input: original, files: snapshot.files });
            }
            sendDrafts.hold(ref, serverInput, snapshot);
            composer.beginSend(chatKeyOf(ref), {
                snapshot,
                userMessageId: serverInput.userMessageId,
                requestId: continueResponse ? undefined : serverInput.requestId,
            });
        }
        // Hydration may have left newer edits in any field. Consume only the captured values;
        // a changed attachment list stays intact with the newer composer.
        if (draft.files.length === snapshot.files.length && draft.files.every((id, i) => id === snapshot.files[i]))
            draft.files = [];
        inputTranslation.consume(draft, snapshot);
        rerollHistory.clear(ref);
        // The send is admitted without another await after the input is consumed.
        return sendConsumed(continueResponse, ref, serverInput);
    }

    /**
     * Sends the draft box through the ordinary path, retaining the whole composer for a failed send.
     * Capture the composer at the click, before loading a pinned character version or the live tail.
     * Recheck the screen after each wait. Only fields that still match the snapshot are cleared.
     */
    async function sendDraftMessage() {
        const ref = currentChatRef();
        if (!ref || ref.chaId === "§playground") return;
        const owner = chatOwnerToken(ref.chaId);
        const display = displayGeneration;
        const key = chatKeyOf(ref);
        const draft = composer.at(key);
        const snapshot = {
            input: draft.input,
            draft: draft.draft,
            translate: draft.translate,
            files: [...draft.files],
        };
        // The same chat can still be selected after its composer has been destroyed and remounted.
        const selected = () =>
            displayGeneration === display && chatShown && chatKey === key && chatOwnerToken(ref.chaId) === owner;
        // The override check below reads a pinned chat's version snapshot from the cache.
        if (overrideOwnerUnloaded(ref)) {
            const release = pinChat(ref);
            try {
                await loadOverrideOwner(ref);
            } finally {
                release();
            }
            if (!selected()) return;
        }
        // Recheck eligibility after installing the tail, keeping the same submission.
        const refused = () => {
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return true;
            }
            if (!characterList().some((character) => character?.chaId === ref.chaId) || !findChat(ref)?.message)
                return true;
            if (chatBinding(ref)?.ok === false) {
                chatBindingDialog.set(ref);
                return true;
            }
            return refuseOrphanedOverrides(ref);
        };
        if (refused() || !snapshot.draft.trim()) return;
        if (findDynamicSlotMismatch(ref)) {
            if (await refuseDynamicSlotMismatch(ref)) return;
            if (!selected() || refused() || !snapshot.draft.trim()) return;
        }
        const input = composerSendText(snapshot, "draft");
        // A draft send can relay as an ordinary Send. Check before `idsFor` so a refusal keeps an earlier uncertain id.
        const pluginRefused = () => {
            const pluginRefusal = composerSendRefusal({
                remoteSend: get(remoteSend),
                hostMode: get(hostMode),
                unanchoredEmptyContinue: false,
            });
            if (pluginRefusal) alertError(pluginRefusal);
            return !!pluginRefusal;
        };
        if (pluginRefused()) return;
        if (chatWindow(ref)?.hasNewer) {
            if (!(await sendTail(ref, "install", { shown: selected })) || !selected() || refused() || pluginRefused())
                return;
        }
        const hook = draftHookOf(settings.inputHooks ?? [], findChat(ref)?.draftHookId);
        const serverInput: SendDraft = {
            input,
            ...sendDrafts.idsFor(ref, input, true, snapshot),
            composer: snapshot,
            translation: inputTranslation.sentPair(key, snapshot, snapshot.input),
            ...(hook?.translation === true && snapshot.input.trim() !== "" ? { inputOriginal: snapshot.input } : {}),
        };
        sendDrafts.hold(ref, serverInput, snapshot);
        composer.beginSend(key, {
            snapshot,
            userMessageId: serverInput.userMessageId,
            requestId: serverInput.requestId,
            sent: "draft",
        });
        // Keep the whole attachment list if it changed during either read.
        if (draft.files.length === snapshot.files.length && draft.files.every((id, i) => id === snapshot.files[i]))
            draft.files = [];
        if (draft.draft === snapshot.draft) {
            draft.draft = "";
            if (chatKey === key) focusMainAfterDraft();
        }
        inputTranslation.consume(draft, snapshot);
        rerollHistory.clear(ref);
        return sendConsumed(false, ref, serverInput);
    }

    /** Admits a consumed composer immediately and handles the lore-stop choice for either sent box. */
    async function sendConsumed(continueResponse: boolean, ref: ChatRef, serverInput: SendDraft | null) {
        try {
            const end = await sendChatMain(continueResponse, ref, serverInput, undefined, { askLoreStop: true });
            if (!end.loreStop) {
                return;
            }
            const owner = chatOwnerToken(ref.chaId);
            const release = pinChat(ref);
            try {
                if (serverInput && !holdsUserMessage(ref, serverInput.userMessageId)) {
                    // The text is back in the composer (or kept for it): sending it again asks again.
                    alertError(end.loreStop.message);
                    return;
                }
                // The user message is in the chat and its draft is gone, so the repeat names both ids itself:
                // the server skips an input the chat already holds under that id. The stopped request's id
                // would replay its stop.
                const repeated: SendDraft | null = serverInput && {
                    ...serverInput,
                    requestId: v4(),
                    requestUncertain: false,
                };
                await offerLoreStop(ref, owner, end.loreStop, serverInput !== null, () =>
                    sendChatMain(continueResponse, ref, repeated),
                );
            } finally {
                release();
            }
        } finally {
            if (serverInput) sendDrafts.finish(ref, serverInput);
        }
    }

    type LoreStop = NonNullable<ServerSendResult["loreStop"]>;

    /** Whether the loaded chat holds the user message a send appends under `userMessageId`. */
    function holdsUserMessage(ref: ChatRef, userMessageId: string): boolean {
        return (
            findChat(ref)?.message.some((message) => message.chatId === userMessageId && message.role === "user") ??
            false
        );
    }

    /**
     * Asks what to do about a send of `ref` that stopped over the lore budget, once the caller has put the chat
     * back as its failed send leaves it. On "Don't warn in this chat and send" it sets the chat's
     * `loreBudgetWarnOff` and runs `resend`, the caller's own request again (which asks for no stop); any other
     * choice sends nothing. The dialog is awaited, so nothing here reads the selected chat. `owner` is the
     * `chatOwnerToken` the caller took when it saw the stop: the choice is dropped when the character's chats
     * were replaced since, or the chat left the list. The caller keeps `ref` pinned from the stop until this
     * returns, since the flag can be set only on a loaded chat.
     */
    async function offerLoreStop(
        ref: ChatRef,
        owner: string,
        stop: LoreStop,
        messageKept: boolean,
        resend: () => Promise<unknown>,
    ) {
        const choice = await askLoreBudgetStop(ref, stop.lore, { messageKept });
        if (choice !== "warnOffAndSend" || chatOwnerToken(ref.chaId) !== owner || !isActiveChat(ref)) {
            return;
        }
        try {
            setChatMeta(ref, { loreBudgetWarnOff: true });
        } catch (error) {
            alertError(error);
            return;
        }
        await resend();
    }

    // A swiped reply reads from its start, like a new one, while the reader follows the newest
    // message. Read before the swap; the transcript shows it after the next flush.
    function followsSwap() {
        return (
            !!settings.ui.autoScrollToNewMessage &&
            !takingScreenshot &&
            !isScrollingToMessage &&
            (!!settings.ui.alwaysScrollToNewMessage || !!chatsInstance?.followsLatest())
        );
    }
    async function showSwappedReply(ref: ChatRef, follow: boolean) {
        if (!follow) return;
        await tick();
        const now = currentChatRef();
        if (now?.chaId === ref.chaId && now.chatId === ref.chatId) chatsInstance?.scrollToLatestMessage();
    }

    /**
     * Refused while the selected chat is busy. Tries the carrier's next candidate, then bundle history.
     * A new reroll checks lore overrides and regenerates a single reply in place when the connection
     * supports it; while the feed is still connecting it waits for the hello first
     * (`awaitServerRerollsInPlace`), and the press is dropped when the chat changed meanwhile. Other tails
     * use removal, a send, and the bundle history's guarded restoration (`rerollByRemoval`). Both ask to
     * stop over the lore budget; an in-place reroll that stopped always opens the dialog (`offerLoreStop`)
     * and repeats with the same message id and speaker.
     */
    async function reroll() {
        const ref = currentChatRef();
        // Nothing while the selected chat loads, or while an earlier press waits for the hello.
        if (!ref || !currentChat || rerollAwaitsHello) {
            return;
        }
        // Refused while this chat has work of its own (a send of this tab, a followed job, or a lock:
        // the last reply stays locked until its server job releases it).
        if (isScreenBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        if (chatWindow(ref)) {
            const owner = chatOwnerToken(ref.chaId);
            let loaded: Awaited<ReturnType<typeof ensureFullChatLoaded>>;
            try {
                loaded = await ensureFullChatLoaded(ref);
            } catch (error) {
                alertError(error);
                return;
            }
            const current = currentChatRef();
            if (
                !loaded ||
                chatOwnerToken(ref.chaId) !== owner ||
                current?.chaId !== ref.chaId ||
                current.chatId !== ref.chatId ||
                !currentChat ||
                rerollAwaitsHello
            ) {
                return;
            }
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return;
            }
        }
        // The override check further down reads a pinned chat's version snapshot from the cache.
        if (overrideOwnerUnloaded(ref)) {
            const release = pinChat(ref);
            try {
                await loadOverrideOwner(ref);
            } finally {
                release();
            }
            const current = currentChatRef();
            if (current?.chaId !== ref.chaId || current.chatId !== ref.chatId || !currentChat || rerollAwaitsHello) {
                return;
            }
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return;
            }
        }
        let carrier = rerollCarrier(currentChat);
        const next = neighborCandidateId(carrier, 1);
        if (next) {
            const follow = followsSwap();
            try {
                await switchCandidate(ref, carrier.chatId, next);
                void showSwappedReply(ref, follow);
            } catch (error) {
                alertError(error);
            }
            return;
        }
        if (rerollHistory.canForward(ref)) {
            const follow = followsSwap();
            rerollHistory.forward(ref);
            void showSwappedReply(ref, follow);
            return;
        }
        if (carrier && !serverRerollsInPlace()) {
            // The socket is replaced whenever the page comes back: a press right then waits for the hello
            // that is a moment away, so the reply is rerolled in place instead of removed.
            const pressed = carrier.chatId;
            openMenu = false;
            rerollAwaitsHello = true;
            try {
                await awaitServerRerollsInPlace();
            } finally {
                rerollAwaitsHello = false;
            }
            const now = currentChatRef();
            carrier = currentChat ? rerollCarrier(currentChat) : null;
            if (
                now?.chaId !== ref.chaId ||
                now.chatId !== ref.chatId ||
                isScreenBusy(ref) ||
                carrier?.chatId !== pressed ||
                neighborCandidateId(carrier, 1) ||
                rerollHistory.canForward(ref)
            ) {
                return;
            }
        }
        if (refuseOrphanedOverrides(ref)) {
            return;
        }
        if (findDynamicSlotMismatch(ref)) {
            const pressedOwner = chatOwnerToken(ref.chaId);
            const pressedCarrierId = carrier?.chatId ?? null;
            const beforeMessages = currentChat?.message ?? [];
            const beforeTailSignature = JSON.stringify(beforeMessages.slice(rerollTurnStart(beforeMessages)));
            if (await refuseDynamicSlotMismatch(ref)) {
                return;
            }
            const now = currentChatRef();
            carrier = currentChat ? rerollCarrier(currentChat) : null;
            const afterMessages = currentChat?.message ?? [];
            const afterTailSignature = JSON.stringify(afterMessages.slice(rerollTurnStart(afterMessages)));
            if (
                now?.chaId !== ref.chaId ||
                now.chatId !== ref.chatId ||
                chatOwnerToken(ref.chaId) !== pressedOwner ||
                isScreenBusy(ref) ||
                refuseOrphanedOverrides(ref) ||
                (carrier?.chatId ?? null) !== pressedCarrierId ||
                neighborCandidateId(carrier, 1) ||
                rerollHistory.canForward(ref) ||
                afterTailSignature !== beforeTailSignature
            ) {
                return;
            }
        }
        if (carrier && serverRerollsInPlace()) {
            openMenu = false;
            const rerollTarget = {
                rerollMessageId: carrier.chatId,
                ...(carrier.saying ? { speakerChaId: carrier.saying } : {}),
            };
            const end = await sendChatMain(false, ref, null, rerollTarget, { askLoreStop: true });
            if (!end.loreStop) {
                return;
            }
            const owner = chatOwnerToken(ref.chaId);
            const release = pinChat(ref);
            try {
                await offerLoreStop(ref, owner, end.loreStop, false, () =>
                    sendChatMain(false, ref, null, rerollTarget),
                );
            } finally {
                release();
            }
            return;
        }
        if (!currentChat || currentChat.message.length === 0) {
            return;
        }
        openMenu = false;
        await rerollByRemoval(ref, true);
    }

    /**
     * The reroll of a tail that is not regenerated in place: removes `ref`'s replies after its last user
     * message and sends again; a send that brought no reply puts them back (`rerollHistory.restore`). It reads
     * the chat by `ref`, never the selected one, and makes the reroll's checks itself before it removes
     * anything (the chat busy, orphaned lore overrides, a plugin withheld here), because it also runs as the
     * repeat after a lore budget stop, when another chat may be selected.
     *
     * `askLoreStop`: the send asks to stop over the lore budget. A stop opens the dialog (`offerLoreStop`) once
     * the removed replies are back, or when there were none to remove; its repeat is this function again
     * without the ask. A stop whose replies could not be put back shows the job's message as an alert instead
     * (and the unsafe-restoration alert after it).
     */
    async function rerollByRemoval(ref: ChatRef, askLoreStop: boolean) {
        // Before the checks: the override check reads a pinned chat's version snapshot from the cache.
        if (overrideOwnerUnloaded(ref)) {
            const release = pinChat(ref);
            try {
                await loadOverrideOwner(ref);
            } finally {
                release();
            }
        }
        if (isScreenBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        if (refuseOrphanedOverrides(ref)) {
            return;
        }
        if (findDynamicSlotMismatch(ref)) {
            const beforeOwner = chatOwnerToken(ref.chaId);
            const beforeChat = findChat(ref);
            const beforeTailSignature = beforeChat
                ? JSON.stringify(beforeChat.message.slice(rerollTurnStart(beforeChat.message)))
                : null;
            if (await refuseDynamicSlotMismatch(ref)) {
                return;
            }
            const afterChat = findChat(ref);
            const afterTailSignature = afterChat
                ? JSON.stringify(afterChat.message.slice(rerollTurnStart(afterChat.message)))
                : null;
            if (
                chatOwnerToken(ref.chaId) !== beforeOwner ||
                isScreenBusy(ref) ||
                refuseOrphanedOverrides(ref) ||
                beforeTailSignature === null ||
                afterTailSignature !== beforeTailSignature
            ) {
                return;
            }
        }
        const chat = findChat(ref);
        if (!chat) {
            return;
        }
        if (chat.message.length === 0) {
            return;
        }
        // This reroll always runs here: while a plugin is withheld it is refused before the history or the
        // leave question changes.
        const pluginRefusal = localSendRefusal();
        if (pluginRefusal) {
            alertError(pluginRefusal);
            return;
        }
        const start = rerollTurnStart(chat.message);
        const cha = chat.message.slice(0, start);
        const removed = safeStructuredClone(chat.message.slice(start)) as Message[];
        const anchor = cha.at(-1)?.chatId ?? null;
        rerollHistory.begin(ref, anchor, removed);
        // The replies after the last user message go, then the send runs again.
        const owner = chatOwnerToken(ref.chaId);
        const checkpoint = removed.findLast((message) => !message.isComment)?.scriptstateCheckpoint;
        const before = safeStructuredClone(chat.scriptstate ?? null);
        const variables = {
            before,
            after:
                checkpoint?.after !== undefined
                    ? restoredScriptstate(checkpoint.before, checkpoint.after, before)
                    : before,
        };
        // Until the send ends only this tab can put the removed replies back: leaving the page meanwhile asks.
        const releaseUnload = removed.length > 0 ? holdUnloadWarning() : null;
        let release: (() => void) | null = null;
        try {
            // A send that brought no reply (refused, failed, or stopped before one) puts the replies back.
            const end = await sendChatMain(false, ref, null, undefined, {
                askLoreStop,
                rerollByRemoval: true,
                beforeCreate: () => {
                    const current = findChat(ref);
                    return (
                        chatOwnerToken(ref.chaId) === owner &&
                        !!current &&
                        JSON.stringify(current.message.slice(rerollTurnStart(current.message))) ===
                            JSON.stringify(removed)
                    );
                },
            });
            const stop = end.loreStop;
            // From the stop on the chat stays loaded (the dialog's first choice sets a chat flag), and the
            // choice is checked against the owner the chat has now.
            const stopOwner = chatOwnerToken(ref.chaId);
            release = stop ? pinChat(ref) : null;
            let current = true;
            if (end.ran && end.settled && !end.ok) {
                try {
                    await flushResources();
                    current = await refreshStaleChat(ref);
                } catch {
                    current = false;
                }
            }
            const restored = current
                ? await rerollHistory.restore(ref, owner, anchor, removed, end, undefined, variables)
                : "unsafe";
            releaseUnload?.();
            if (stop && (restored === "restored" || removed.length === 0)) {
                await offerLoreStop(ref, stopOwner, stop, false, () => rerollByRemoval(ref, false));
                return;
            }
            if (stop) {
                alertError(stop.message);
            }
            if (restored === "unsafe") {
                alertError(language.rerollRepliesNotRestored);
            }
        } finally {
            releaseUnload?.();
            release?.();
        }
    }

    /** Refused while busy; switches to the previous stored candidate, then falls back to bundle history. */
    async function unReroll() {
        const ref = currentChatRef();
        // Nothing while the selected chat loads.
        if (!ref || !currentChat) {
            return;
        }
        // Refused while this chat has work of its own (a send of this tab, a followed job, or a lock:
        // the last reply stays locked until its server job releases it).
        if (isScreenBusy(ref)) {
            alertError(language.chatGenerating);
            return;
        }
        if (chatWindow(ref)) {
            const owner = chatOwnerToken(ref.chaId);
            let loaded: Awaited<ReturnType<typeof ensureFullChatLoaded>>;
            try {
                loaded = await ensureFullChatLoaded(ref);
            } catch (error) {
                alertError(error);
                return;
            }
            const current = currentChatRef();
            if (
                !loaded ||
                chatOwnerToken(ref.chaId) !== owner ||
                current?.chaId !== ref.chaId ||
                current.chatId !== ref.chatId ||
                !currentChat
            ) {
                return;
            }
            if (isScreenBusy(ref)) {
                alertError(language.chatGenerating);
                return;
            }
        }
        const carrier = rerollCarrier(currentChat);
        const previous = neighborCandidateId(carrier, -1);
        if (previous) {
            const follow = followsSwap();
            try {
                await switchCandidate(ref, carrier.chatId, previous);
                void showSwappedReply(ref, follow);
            } catch (error) {
                alertError(error);
            }
            return;
        }
        const follow = followsSwap();
        if (rerollHistory.back(ref)) void showSwappedReply(ref, follow);
    }

    // This screen's sends and hook runs by chat: Stop aborts the selected chat's.
    const sendAborts = createSendAborts();
    // Stop shows for this screen's send in the selected chat or any followed job of it.
    const stoppable = $derived(sendAborts.has(currentChatRef()) || ownedJobIds.length > 0);
    const retryCount = $derived.by(() => {
        for (let i = ownedJobIds.length - 1; i >= 0; i--) {
            const count = $jobRetries.get(ownedJobIds[i]);
            if (count !== undefined) return count;
        }
        return null;
    });
    const loadingJobChat = $derived.by(() => {
        const ref = currentChatRef();
        return ref !== null && followedJobsOf($loadingJobChats, ref).length > 0;
    });
    const foreignProgress = $derived.by(() => {
        const ref = currentChatRef();
        return ref ? foreignGeneration(ref.chaId, ref.chatId, generationClientId()) : null;
    });
    const foreignProcessStage = $derived(
        foreignProgress?.stage ? GENERATION_STAGES.indexOf(foreignProgress.stage) + 1 : 0,
    );
    const foreignStoppable = $derived.by(() => {
        const ref = currentChatRef();
        return !stoppable && ref !== null && (foreignJobChatKeys().has(chatStatusKey(ref)) || foreignProgress !== null);
    });
    /**
     * The Stop button's `chat-process-stage-<n>`: 1 to 4 for the stage (`GENERATION_STAGES` order) of the selected
     * chat's newest own staged job, falling back to its foreign job's stage while a remote send runs, else 0.
     * Another chat's job never colors it.
     */
    const processStage = $derived.by(() => {
        const ref = currentChatRef();
        const stage = ref ? chatStageOf($jobStages, ref) : null;
        return stage === null ? foreignProcessStage : GENERATION_STAGES.indexOf(stage) + 1;
    });

    /**
     * Sends in `target` (default: the selected chat now), captured by the caller before its awaits.
     * `serverInput`: the input a server job appends (its user message is not part of the reroll).
     * `rerollTarget`: regenerates the named carrier in place, without recording a removed bundle.
     * Without input, Send, Continue anchored to the last eligible turn, and in-place rerolls get a fresh
     * request id for remote eligibility on every call. An unanchored Continue and rerolls by removal
     * stay local. With input, Continue uses the input's fresh ids and continues the message its job appends.
     * `ran`: false for a refusal or an ambiguous create (the job may exist); it does not prove no job ran.
     * `ok`: whether it ran to a reply (`sendChat`'s result: false for a failed, lost, or stopped job too).
     * `settled`: nothing of the send writes to the chat any more (`sendChat`'s `onEnd`; false when it threw).
     * `blockedChats`: the chats a flush refused for a generation waited on.
     * A `target` held as a detached older window gets its live tail first (`sendTail`), shown or not; a tail
     * that cannot be installed is a refusal.
     * It rechecks `target`'s busy state including hook runs, takes the chat's Stop controller (`sendAborts`, from
     * `createSendAborts`), and calls `sendChat` with `target` and `serverInput`'s ids. An input that
     * neither landed nor succeeded keeps its text and `userMessageId` (`sendDrafts.settle`), and the text goes
     * back with that of the translation box, only while both boxes are empty for its chat. A draft send restores
     * its whole raw composer only when all four parts are empty (`composerEmptyFor`). Both restore at once when
     * selected, else when shown next (`takeUnplaced`). The raw boxes never reach `sendChat`.
     *
     * `options.askLoreStop`: the send asks its job to stop before the model request when the lore budget
     * leaves an activated entry out, while the setting is on and the chat has not turned the warning off
     * (`wantsLoreBudgetStop`, read right before the send). Send, Continue, and both reroll paths pass it
     * on the first attempt.
     * `loreStop`: the job stopped that way and no alert was raised for it (`sendChat`'s `onEnd`): the entries
     * left out and the job's English message, for the caller to show (`offerLoreStop`) after its own
     * failure handling.
     */
    async function sendChatMain(
        continued: boolean = false,
        target: ChatRef | null = currentChatRef(),
        serverInput: SendDraft | null = null,
        rerollTarget?: { rerollMessageId: string; speakerChaId?: string },
        options: { askLoreStop?: boolean; rerollByRemoval?: boolean; beforeCreate?: () => boolean } = {},
    ): Promise<{
        ran: boolean;
        ok: boolean;
        settled: boolean;
        blockedChats: readonly ChatRef[];
        loreStop?: LoreStop;
    }> {
        if (!target) {
            return { ran: false, ok: false, settled: true, blockedChats: [] };
        }
        const owner = chatOwnerToken(target.chaId);
        const releasePin = pinChat(target);
        let ok = false;
        let ran = true;
        let end: {
            settled: boolean;
            blockedChats: readonly ChatRef[];
            requestUncertain?: boolean;
            loreStop?: LoreStop;
        } = {
            settled: false,
            blockedChats: [],
        };
        let releaseAbort: (() => void) | null = null;
        try {
            if (chatWindow(target)?.hasNewer) {
                // Repeats after a lore-stop choice may be looking at an older window again. Their chat may
                // no longer be the one shown: the tail is installed either way.
                const tail = await sendTail(target, "install");
                if (!tail || chatOwnerToken(target.chaId) !== owner || !findChat(target)) {
                    ran = false;
                    end = {
                        settled: !serverInput?.requestUncertain,
                        blockedChats: [],
                        requestUncertain: serverInput?.requestUncertain === true,
                    };
                    return { ran, ok, ...end };
                }
            }
            const currentMessages = findChat(target)?.message ?? [];
            // A lore-stop retry can see a different tail. Keep the physical end as the reroll
            // history anchor so trailing comments never count as newly appended replies.
            const reply = continued && !serverInput ? continueTurn(currentMessages) : undefined;
            if (continued && !serverInput && reply?.role !== "char") {
                return { ran: false, ok: false, settled: true, blockedChats: [] };
            }
            const anchor = serverInput
                ? serverInput.userMessageId
                : options.rerollByRemoval
                  ? (currentMessages[rerollTurnStart(currentMessages) - 1]?.chatId ?? null)
                  : (currentMessages.at(-1)?.chatId ?? null);
            // Only this chat's own work refuses it; `sendChat` takes the chat's entry synchronously
            // right after this check.
            if (isScreenBusy(target)) {
                alertError(language.chatGenerating);
                end = {
                    settled: !serverInput?.requestUncertain,
                    blockedChats: [],
                    requestUncertain: serverInput?.requestUncertain === true,
                };
                return { ran: false, ok: false, ...end };
            }
            const { signal, release } = sendAborts.begin(target);
            releaseAbort = release;
            const { composer: consumedComposer, translation: consumedTranslation, ...sendInput } = serverInput ?? {};
            end.settled = false;
            ok = await sendChat(-1, {
                target,
                signal,
                continue: continued,
                ...sendInput,
                ...(!serverInput && !options.rerollByRemoval && (!continued || reply?.chatId || rerollTarget)
                    ? { requestId: v4() }
                    : {}),
                ...(reply?.chatId ? { continueMessageId: reply.chatId } : {}),
                ...rerollTarget,
                ...(options.rerollByRemoval
                    ? { rerollByRemoval: true, localOnly: true, requestId: v4(), beforeCreate: options.beforeCreate }
                    : {}),
                ...(options.askLoreStop && wantsLoreBudgetStop(target) ? { stopOverLoreBudget: true } : {}),
                onServerRefused: () => {
                    ran = false;
                },
                onEnd: (sendEnd) => {
                    end = sendEnd;
                },
            });
            if (!ran) {
                return { ran, ok, ...end };
            }
            const messages = findChat(target)?.message ?? [];
            const anchorIndex = anchor === null ? -1 : messages.findIndex((message) => message.chatId === anchor);
            if (!rerollTarget && (anchor === null || anchorIndex !== -1) && anchorIndex + 1 < messages.length) {
                rerollHistory.record(target, anchor, messages.slice(anchorIndex + 1));
            }
        } catch (error) {
            ran = false;
            console.error(error);
            alertError(error);
        } finally {
            releasePin();
            releaseAbort?.();
            if (serverInput) {
                const landed = holdsUserMessage(target, serverInput.userMessageId);
                const selected = currentChatRef();
                const result = sendDrafts.settle(target, serverInput, {
                    landed,
                    ok,
                    requestUncertain: !continued && (end.requestUncertain ?? !end.settled),
                    selected: selected?.chaId === target.chaId && selected?.chatId === target.chatId,
                    composerEmpty: composerEmptyFor(target, serverInput),
                });
                composer.settleSend(chatKeyOf(target), serverInput.userMessageId, result === "drop", {
                    requestId: continued ? undefined : serverInput.requestId,
                    retainedRequestId: sendDrafts.retryIdFor(
                        target,
                        serverInput.composer ?? {
                            input: serverInput.input,
                            draft: "",
                            translate: "",
                            files: [],
                        },
                    )?.requestId,
                });
                if (result === "restore") {
                    if (composer.placeSend(chatKeyOf(target), serverInput)) sendDrafts.placed(target, serverInput);
                }
            }
        }
        if (ran && settings.ui.playMessage) {
            const audio = new Audio(sendSound);
            audio.play().catch(() => {});
        }
        return { ran, ok, ...end };
    }

    function abortChat() {
        const selected = currentChatRef();
        if (!selected) {
            return;
        }
        sendAborts.abort(selected);
        for (const id of ownedJobIds) {
            void abortGenerationJob(id).catch((error) => console.error("[Generation]", error));
        }
    }

    // The selected chat's bound persona when it exists, else the tab's: the persona view resolves
    // that order itself.
    let { userIconPortrait, currentUsername, userIcon } = $derived.by(() => {
        const persona = currentPersonaRecord();
        return {
            currentUsername: activePersona.name,
            userIconPortrait: persona?.largePortrait,
            userIcon: persona?.icon,
        };
    });
    let inputPlaceholder = $derived(
        composerPlaceholder({
            setupNeeded: bindingIncomplete,
            playground: currentCharacter?.chaId === "§playground",
            persona: currentUsername,
            character: currentCharacter?.name ?? "",
        }),
    );

    let inputHeight = $state("44px");
    let inputEle: HTMLTextAreaElement = $state();
    let inputTranslateHeight = $state("44px");
    let inputTranslateEle: HTMLTextAreaElement = $state();
    let inputDraftHeight = $state("44px");
    let inputDraftEle: HTMLTextAreaElement = $state();
    let draftCardEle: HTMLElement = $state();
    /** Heights in px: the composer block, and the line of chips that it begins with. */
    let composerBlockHeight = $state(0);
    let composerChipsHeight = $state(0);
    // Rounding can leave the reversed scroller a pixel past 0 at the bottom, where Chrome stops skipping scroll anchoring.
    let chatPinnedToBottom = $state(true);

    // Aurora opens the menu right above the composer; this measures how much of the chat's scroll box is left above
    // it so the menu can scroll instead of being cut off. Other themes do not read the variable.
    function fitChatMenu(menu: HTMLElement) {
        const scroller = menu.closest(".default-chat-screen");
        const bar = menu.parentElement;
        if (!scroller || !bar) {
            return;
        }
        const room = bar.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
        menu.style.setProperty("--risu-chat-menu-room", `${Math.max(room, 96)}px`);
    }

    function resizeTextarea(el: HTMLTextAreaElement): string {
        const scrollTop = el.scrollTop;
        el.style.height = "0";
        const height = el.scrollHeight + "px";
        el.style.height = height;
        el.scrollTop = scrollTop;
        return height;
    }

    function updateInputDraftSize() {
        if (inputDraftEle && draftCardShown) {
            inputDraftHeight = resizeTextarea(inputDraftEle);
        }
    }

    function updateInputTranslateSize() {
        if (inputTranslateEle) {
            inputTranslateHeight = resizeTextarea(inputTranslateEle);
        }
    }

    function updateInputSize() {
        if (inputEle) {
            inputHeight = resizeTextarea(inputEle);
        }
    }

    function scheduleTextareaResize(el: HTMLTextAreaElement | null | undefined, resize: () => void) {
        if (!el) return;
        let active = true;
        void tick().then(() => {
            if (active) resize();
        });
        return () => {
            active = false;
        };
    }

    function observeTextareaWidth(el: HTMLTextAreaElement | null | undefined, resize: () => void) {
        if (!el || typeof ResizeObserver === "undefined") return;
        let lastWidth = el.clientWidth;
        const observer = new ResizeObserver(() => {
            const width = el.clientWidth;
            if (width === lastWidth) return;
            lastWidth = width;
            if (width > 0) resize();
        });
        observer.observe(el);
        return () => observer.disconnect();
    }

    // Measure after Svelte flushes `bind:value` into the DOM, so restored or switched drafts resize
    // without waiting for user input.
    $effect(() => {
        composer.input;
        return scheduleTextareaResize(inputEle, updateInputSize);
    });
    $effect(() => {
        composer.translate;
        return scheduleTextareaResize(inputTranslateEle, updateInputTranslateSize);
    });
    $effect(() => {
        composer.draft;
        showDraft;
        // A hidden card measures no height.
        if (!draftCardShown) return;
        return scheduleTextareaResize(inputDraftEle, updateInputDraftSize);
    });
    // Re-measure when layout changes (sidebar toggle, window or chat-width resize) alter line wrapping.
    $effect(() => observeTextareaWidth(inputEle, updateInputSize));
    $effect(() => observeTextareaWidth(inputTranslateEle, updateInputTranslateSize));
    $effect(() => observeTextareaWidth(inputDraftEle, updateInputDraftSize));
    $effect(() => {
        // An unmounted textarea may never report its blur.
        if (!inputDraftEle) draftFocused = false;
    });

    function startScreenshotSelection() {
        if (takingScreenshot) return;
        screenshotSelected = new Set();
        screenshotAnchor = null;
        screenshotRangeMode = false;
        screenshotSelecting = true;
    }

    function endScreenshotSelection() {
        screenshotSelecting = false;
        screenshotSelected = new Set();
        screenshotAnchor = null;
        screenshotRangeMode = false;
    }

    /** Selection mode keeps a focused row form from submitting (Enter in its field), at the scroller's capture phase. */
    function blockScreenshotRowSubmit(event: SubmitEvent) {
        if (!screenshotSelecting) return;
        if (!(event.target as Element | null)?.closest?.(".risu-chat")) return;
        event.preventDefault();
        event.stopPropagation();
    }

    /** Selection mode's row click, at the scroller's capture phase: the row's own controls never see it. */
    function selectScreenshotRow(event: MouseEvent) {
        if (!screenshotSelecting || !chatScroller) return;
        const row = (event.target as Element | null)?.closest?.(".risu-chat");
        if (!(row instanceof HTMLElement) || !chatScroller.contains(row)) return;
        event.preventDefault();
        event.stopPropagation();
        const key = screenshotRowKey(row);
        screenshotSelected = toggleScreenshotRow(screenshotSelected, key, {
            range: event.shiftKey || screenshotRangeMode,
            anchor: screenshotAnchor,
            ordered:
                event.shiftKey || screenshotRangeMode
                    ? [...chatScroller.querySelectorAll<HTMLElement>(".risu-chat")].map(screenshotRowKey)
                    : undefined,
        });
        // A range only adds rows, so the next range may start from this click too.
        screenshotAnchor = key;
    }

    /** Ends selection mode, then captures the given rows (every row without a selection). */
    function captureScreenshot(selection?: ReadonlySet<string>) {
        if (takingScreenshot) return;
        endScreenshotSelection();
        void screenShot(selection);
    }

    /**
     * Captures the transcript as whole-row PNG Blob pages: every row, or only the rows of `selection` (selection
     * mode's keys). `loadPages = Infinity` mounts every row (while folded, every row up to the fold); a selection
     * grows the window just to its oldest row (`screenshotSelectionWindow`, again on every append while it runs:
     * `capturingSelection`). `Chats.svelte` takes either as a
     * capture (`capture={takingScreenshot}`): no staging, reveal batch, held rows, or containment, and
     * `takingScreenshot` suspends trimming.
     * The capture starts only once every row and the greeting have rendered their current markdown
     * (`whenRendered`). The previous window and scroll offset come back in `finally`, only while the same chat is
     * still open.
     *
     * The wait shows a Cancel button from the start, so the mount of a long transcript can be stopped too. Cancel
     * stops at the next check (the row being captured runs to its end) and shows no error; when some pages were
     * already downloaded, a notice says how many of them, since a download cannot be taken back. Leaving the chat
     * cancels the same way, so no row of the next chat is captured, and font preparation is raced against the
     * cancel. Until the full history is loaded the window is untouched: a chat left meanwhile ends as a cancel, so
     * the next chat keeps its own bounded window, and a chat that cannot be loaded in full ends as a failure instead
     * of a partial transcript. One screenshot runs at a time.
     */
    async function screenShot(selection?: ReadonlySet<string>) {
        if (takingScreenshot) return;
        const previousWindow = loadPages;
        // Full hydration shifts local indices. Remember a historical end by row id.
        const previousEndId = hasNewerMessages ? messages[windowEnd ?? messages.length - 1]?.chatId : undefined;
        const capturedChat = chatKey;
        const scroller = chatScroller;
        const previousScroll = scroller?.scrollTop ?? 0;
        const controller = new AbortController();
        screenshotController = controller;
        const { signal } = controller;
        let status: alertData | undefined;
        const installStatus = (data: alertData) => {
            status = data;
        };
        const cancel = () => {
            controller.abort();
            alertWait(language.screenshotCancelling, installStatus);
        };
        const showProgress = (msg: string) => {
            if (!signal.aborted) alertWait(msg, installStatus, cancel);
        };
        /**
         * Ends the capture as a cancel once it was canceled or its chat was left. The effect that aborts on a chat
         * switch runs after the flush, so an await can resume before it: compare the chat here too.
         */
        const stopIfLeft = () => {
            if (chatKey !== capturedChat) controller.abort();
            signal.throwIfAborted();
        };
        let pageCount = 0;
        let savedPages = 0;
        takingScreenshot = true;
        try {
            showProgress(language.screenshotCapturing);
            const captureRef = currentChatRef();
            if (captureRef) {
                const owner = chatOwnerToken(captureRef.chaId);
                const loaded = await ensureFullChatLoaded(captureRef);
                stopIfLeft();
                if (!loaded || chatOwnerToken(captureRef.chaId) !== owner) {
                    throw new Error("The chat could not be loaded in full");
                }
            }
            windowEnd = null;
            capturingSelection = selection ? { keys: selection, chat: capturedChat } : null;
            loadPages = selection
                ? screenshotSelectionWindow({
                      keys: selection,
                      messages,
                      loadPages,
                      folded: chatFoldedStateMessageIndex.index,
                  })
                : Infinity;
            await tick();
            const html2canvas = await untilAborted(import("html-to-image"), signal);
            await untilAborted(Promise.all([chatsInstance?.whenRendered(), greetingInstance?.whenRendered()]), signal);
            // This screen's own rows only.
            let chats = [...(scroller?.querySelectorAll<HTMLElement>(".risu-chat") ?? [])];
            if (selection) chats = chats.filter((row) => selection.has(screenshotRowKey(row)));
            const pages = planScreenshotPages(chats, measureScreenshotRow);
            pageCount = pages.length;
            await withFileSrcFetch(async () => {
                // Font preparation cannot be stopped; a cancel leaves it to finish (and clean up) on its own. The
                // nested scope keeps its asset fetches signed until then, also after this run has ended, but for
                // at most FONT_SIGNING_HOLD_MS, so a font request that never settles does not sign the page's
                // asset reads for good.
                const preparing = prepareScreenshotCapture(
                    html2canvas,
                    pages.flatMap((page) => page.rows.map(({ row }) => row)),
                );
                void withFileSrcFetch(() => Promise.race([preparing.catch(() => {}), sleep(FONT_SIGNING_HOLD_MS)]));
                const capture = await untilAborted(preparing, signal);
                return composeScreenshot({
                    pages,
                    background:
                        getComputedStyle(document.documentElement).getPropertyValue("--risu-theme-bgcolor").trim() ||
                        "#282a36",
                    capture,
                    createCanvas: () => document.createElement("canvas"),
                    download: async (name, blob) => {
                        await downloadFile(name, blob);
                        savedPages++;
                    },
                    baseName: `chat-${v4()}`,
                    onProgress: (done, total) => showProgress(`${language.screenshotCapturing} ${done}/${total}`),
                    signal,
                });
            });
            stopIfLeft();
            alertNormal(language.screenshotSaved);
        } catch (error) {
            if (signal.aborted) {
                if (savedPages > 0) alertNormal(language.screenshotCanceledAfterPages(savedPages, pageCount));
                else alertClear(status);
            } else {
                console.error(error);
                alertError(language.screenshotFailed);
            }
        } finally {
            capturingSelection = null;
            if (screenshotController === controller) screenshotController = null;
            if (chatKey === capturedChat) {
                if (previousEndId) {
                    const end = messages.findIndex((message) => message.chatId === previousEndId);
                    windowEnd = end >= 0 && end < messages.length - 1 ? end : null;
                }
                loadPages = previousWindow;
                await tick();
                if (scroller) scroller.scrollTop = previousScroll;
            }
            takingScreenshot = false;
        }
    }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="w-full h-full relative {chatShown && currentChat
        ? 'grid min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)]'
        : ''}"
    style={customStyle}
    onclick={() => {
        openMenu = false;
    }}
>
    <!-- The chat menu opens where the button stands. -->
    {#if chatShown && !openMenu && (showNewMessageButton || hasNewerMessages)}
        {@const latestLabel = showNewMessageButton ? language.newMessage : language.latestMessages}
        <!-- Its places suit a message box with one line. What the block of a fixed one holds beyond that lifts those at the
             bottom, and by half the one in the middle, but the line of chips does not count. Inside the block they would
             leave the edges of a wide screen. -->
        {@const oneLine = settings.ui.useChatSticker ? 64 : 60}
        {@const lift = settings.ui.fixedChatTextarea
            ? Math.max(0, composerBlockHeight - composerChipsHeight - oneLine)
            : 0}
        {#if settings.ui.newMessageButtonStyle === "bottom-center" || !settings.ui.newMessageButtonStyle}
            <button
                class="absolute bottom-16 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
                style:margin-bottom="{lift}px"
                onclick={scrollToBottom}
                {@attach keepClear}
            >
                <ArrowDown size={16} />
                <span>{latestLabel}</span>
            </button>
        {/if}

        {#if settings.ui.newMessageButtonStyle === "bottom-right"}
            <button
                class="absolute bottom-20 right-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
                style:margin-bottom="{lift}px"
                onclick={scrollToBottom}
                {@attach keepClear}
            >
                <ArrowDown size={16} />
                <span>{latestLabel}</span>
            </button>
        {/if}

        {#if settings.ui.newMessageButtonStyle === "bottom-left"}
            <button
                class="absolute bottom-20 left-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
                style:margin-bottom="{lift}px"
                onclick={scrollToBottom}
                {@attach keepClear}
            >
                <ArrowDown size={16} />
                <span>{latestLabel}</span>
            </button>
        {/if}

        {#if settings.ui.newMessageButtonStyle === "floating-circle"}
            <button
                class="absolute bottom-36 right-4 bg-blue-500 text-white w-12 h-12 rounded-full shadow-lg z-50 flex items-center justify-center hover:bg-blue-600 transition-colors"
                style:margin-bottom="{lift}px"
                onclick={scrollToBottom}
                title={latestLabel}
                aria-label={latestLabel}
                {@attach keepClear}
            >
                <ArrowDown size={20} />
            </button>
        {/if}

        {#if settings.ui.newMessageButtonStyle === "right-center"}
            <button
                class="absolute top-1/2 right-2 -translate-y-1/2 bg-blue-500 text-white px-2 py-3 rounded-l-lg shadow-lg z-50 flex flex-col items-center gap-1 hover:bg-blue-600 transition-colors"
                style:margin-top="{-lift / 2}px"
                onclick={scrollToBottom}
                {@attach keepClear}
            >
                <ArrowDown size={14} />
                <span class="text-xs" style:writing-mode="vertical-rl">{latestLabel}</span>
            </button>
        {/if}

        {#if settings.ui.newMessageButtonStyle === "top-bar"}
            <button
                class="absolute top-2 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-6 py-1.5 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors text-sm"
                onclick={scrollToBottom}
            >
                <ArrowDown size={14} />
                <span>{latestLabel}</span>
            </button>
        {/if}
    {/if}
    {#if screenshotSelecting && chatShown && currentChat}
        <div
            class="absolute top-2 left-1/2 -translate-x-1/2 z-50 flex w-max max-w-[calc(100%-2rem)] flex-col items-center gap-2 rounded-md border border-darkborderc bg-darkbg px-4 py-2 text-textcolor shadow-lg"
            role="toolbar"
            aria-label={language.screenshot}
            data-screenshot-selection-bar
        >
            <span class="text-sm text-textcolor2">{language.screenshotSelectHint}</span>
            <div class="flex flex-wrap items-center justify-center gap-2">
                <span class="text-sm font-semibold">{language.screenshotSelectedCount(screenshotSelectedCount)}</span>
                <Button
                    size="sm"
                    styled={screenshotRangeMode ? "primary" : "outlined"}
                    onclick={() => (screenshotRangeMode = !screenshotRangeMode)}
                >
                    {language.screenshotRangeSelect}
                </Button>
                <Button
                    size="sm"
                    disabled={screenshotSelectedCount === 0}
                    onclick={() => captureScreenshot(screenshotSelected)}
                >
                    {language.screenshotCaptureSelected}
                </Button>
                <Button size="sm" styled="outlined" onclick={() => captureScreenshot()}>
                    {language.screenshotCaptureAll}
                </Button>
                <Button size="sm" styled="outlined" onclick={endScreenshotSelection}>
                    {language.cancel}
                </Button>
            </div>
        </div>
    {/if}
    {#if isScrollingToMessage}
        <div
            class="absolute inset-0 z-50 flex items-center justify-center bg-black/50 text-white text-xl font-bold backdrop-blur-sm"
        >
            {language.loading}
        </div>
    {/if}
    {#if currentCharacter === undefined}
        {#if $PlaygroundStore === 0}
            <MainMenu />
        {:else}
            {#await loadPlaygroundMenu() then PlaygroundMenu}
                <PlaygroundMenu />
            {/await}
        {/if}
    {:else if !chatShown}
        <ClosedChatScreen character={headCharacter ?? currentCharacter} />
    {:else if currentChat}
        {@const displayedChat = currentChatRef()}
        {@const screenBusy =
            displayedChat !== null && (isLocalSend(displayedChat, $localSends) || isScreenBusy(displayedChat))}
        {@const draftSendDisabled = !composer.draft.trim() || screenBusy}
        {#if displayedChat}
            <div
                class="chat-screen-content-width chat-screen-bars col-start-1 row-start-1"
                style:--chat-screen-width="{settings.ui.chatScreenWidth ?? 900}px"
                style:--chat-area-width={areaWidth === undefined ? undefined : `${areaWidth}px`}
            >
                <!-- Another chat gets new bars, which closes the dialog of the old ones. -->
                {#key displayedChat.chatId}
                    <CssImportBanner />
                    <RemoteMediaBanner chaId={displayedChat.chaId} />
                {/key}
                <RefusedDataBanner form="chat" chaId={displayedChat.chaId} chatId={displayedChat.chatId} />
            </div>
        {/if}
        <!-- Anchor the floating controls to the transcript row so the banners can wrap above them. -->
        {#if !screenshotSelecting}
            {@const chatNavStyle = resolveChatNavStyle(settings.ui.chatNavStyle)}
            <nav
                data-chat-nav
                data-chat-nav-style={chatNavStyle}
                aria-label={language.chatNav.label}
                class="absolute col-start-1 col-end-2 row-start-2 row-end-3 right-3 z-30 flex items-center gap-0.5 rounded-full border border-darkborderc bg-bgcolor/95 p-1 text-textcolor shadow-md {chatNavStyle ===
                'right-middle'
                    ? 'top-1/2 -translate-y-1/2 flex-col'
                    : 'top-3 flex-row'}"
            >
                <button
                    type="button"
                    class="rounded-full p-2 hover:bg-darkbutton"
                    aria-label={language.chatNav.top}
                    title={language.chatNav.top}
                    onclick={jumpToTop}><ArrowUpToLine size={18} /></button
                >
                <button
                    type="button"
                    class="rounded-full p-2 hover:bg-darkbutton"
                    aria-label={language.chatNav.prev}
                    title={language.chatNav.prev}
                    onclick={() => stepMessage("prev")}><ArrowUp size={18} /></button
                >
                <button
                    type="button"
                    class="rounded-full p-2 enabled:hover:bg-darkbutton disabled:opacity-50"
                    aria-label={language.chatNav.turn}
                    title={language.chatNav.turn}
                    disabled={totalMessages === 0}
                    onclick={jumpToTurn}><Hash size={18} /></button
                >
                <button
                    type="button"
                    class="rounded-full p-2 hover:bg-darkbutton"
                    aria-label={language.chatNav.next}
                    title={language.chatNav.next}
                    onclick={() => stepMessage("next")}><ArrowDown size={18} /></button
                >
                <button
                    type="button"
                    class="rounded-full p-2 hover:bg-darkbutton"
                    aria-label={language.chatNav.bottom}
                    title={language.chatNav.bottom}
                    onclick={scrollToBottom}><ArrowDownToLine size={18} /></button
                >
            </nav>
        {/if}
        <div
            class="col-start-1 row-start-2 min-h-0 w-full flex flex-col-reverse overflow-y-auto relative default-chat-screen"
            bind:this={chatScroller}
            class:metatron-chat-theme={settings.ui.theme === "metatron"}
            class:risu-chat-pinned={chatPinnedToBottom}
            class:screenshot-selecting={screenshotSelecting}
            onclickcapture={selectScreenshotRow}
            onsubmitcapture={blockScreenshotRowSubmit}
            style:--chat-screen-width="{settings.ui.chatScreenWidth ?? 900}px"
            onscroll={(e) => {
                chatPinnedToBottom = (e.currentTarget as HTMLElement).scrollTop > -2;
                if (revealing) return;
                //@ts-expect-error scrollHeight/clientHeight/scrollTop don't exist on EventTarget, but target is HTMLElement here
                const scrolled = e.target.scrollHeight - e.target.clientHeight + e.target.scrollTop;
                if (scrolled < 100 && !rowsHeld && !paging && !isScrollingToMessage) void pageHistory("older");
                const chatTarget = e.target as HTMLElement;
                if (!isScrollingToMessage && navAnchor && Math.abs(chatTarget.scrollTop - navAnchor.scrollTop) >= 2) {
                    navAnchor = null;
                }
                if (hasNewerMessages && chatTarget.scrollTop > -100 && !paging && !isScrollingToMessage)
                    void pageHistory("newer");
                if (!showNewMessageButton) return;
                const chatsContainer =
                    settings.ui.fixedChatTextarea && chatTarget.children[1]
                        ? chatTarget.children[1]
                        : chatTarget.children[0];
                const lastEl = chatsContainer?.firstElementChild;
                const isAtBottom = lastEl
                    ? lastEl.getBoundingClientRect().top <= chatTarget.getBoundingClientRect().bottom + 100
                    : true;
                if (isAtBottom) {
                    showNewMessageButton = false;
                }
            }}
        >
            <div
                class="{settings.ui.fixedChatTextarea
                    ? 'sticky pt-2 pb-2 right-0 bottom-0 bg-bgcolor'
                    : 'relative mt-2 mb-2'} chat-screen-content-width flex flex-col w-full risu-chat-composer"
                style={settings.ui.fixedChatTextarea ? "z-index:29;" : ""}
                bind:offsetHeight={composerBlockHeight}
                {@attach keepClear}
            >
                <!-- On narrow screens the reminder and meter wrap together above the left-hand badges. -->
                <div class="flex min-w-0 flex-wrap-reverse items-center" bind:offsetHeight={composerChipsHeight}>
                    {#if currentCharacter?.chaId !== "§playground"}
                        <RemoteSendMarker />
                    {/if}
                    {#if displayedChat && memoryHealth}
                        <!-- The memory health badge, left of the meter's chip; shown with the meter off too. -->
                        <div class="mb-1 ml-4 flex min-w-0">
                            <button
                                type="button"
                                class="flex max-w-full min-w-0 items-center hover:underline"
                                title={memoryHealthText(memoryHealth)}
                                onclick={() => {
                                    if (displayedChat && memoryHealth === "pageOverBudget") {
                                        requestMemoryPanelTarget(displayedChat, { tab: "pages", filter: "overBudget" });
                                    }
                                    $hypaV3ModalOpen = true;
                                }}
                                data-memory-health-badge={memoryHealth}
                            >
                                <ChatStatusBadge
                                    status="health"
                                    health={memoryHealth}
                                    inline
                                    label={memoryHealthText(memoryHealth)}
                                />
                            </button>
                        </div>
                    {/if}
                    {#if displayedChat}
                        {#key chatKey}
                            <div
                                class="ml-auto contents min-w-0 items-center gap-1 has-[.memory-thread-reminder-chip]:flex [&>:not(:first-child)]:ml-0"
                            >
                                <MemoryThreadReminder chatRef={displayedChat} height={inputHeight} />
                                <ContextMeter
                                    chatRef={displayedChat}
                                    height={inputHeight}
                                    draft={composer.input}
                                    generating={stoppable ||
                                        isLocalSend(displayedChat, $localSends) ||
                                        generatingChatKeys().has(chatStatusKey(displayedChat))}
                                />
                            </div>
                        {/key}
                    {/if}
                </div>
                {#if btwResult}
                    <!-- `pl-4 pr-2` lines the panel up with the composer row below it. -->
                    <div class="chat-screen-content-width pl-4 pr-2 mb-2">
                        <section
                            class="flex flex-col gap-2 rounded-md border border-darkborderc bg-darkbg p-3 text-textcolor"
                            aria-label={language.inputHooks.btwResult}
                        >
                            <div class="flex items-center gap-2">
                                <h2 class="m-0 text-sm font-medium text-textcolor2">{language.inputHooks.btwResult}</h2>
                                <button
                                    type="button"
                                    class="ml-auto text-textcolor2 hover:text-textcolor transition-colors"
                                    aria-label={language.inputHooks.btwDismiss}
                                    onclick={dismissBtwResult}
                                >
                                    <XIcon size={18} />
                                </button>
                            </div>
                            <div class="max-h-[30vh] overflow-y-auto whitespace-pre-wrap break-words text-sm">
                                {btwResult}
                            </div>
                        </section>
                    </div>
                {/if}
                {#if showDraft}
                    <!-- Directly above the main box and inside its block, so both stay together when it is fixed. -->
                    <div class="chat-screen-content-width pl-4 pr-2 mb-2" class:hidden={!draftCardShown}>
                        <section
                            class="flex flex-col rounded-md border border-darkborderc bg-darkbg text-textcolor transition-colors focus-within:border-textcolor"
                            bind:this={draftCardEle}
                        >
                            <div class="flex items-center pl-3 pr-1 pt-1">
                                <label
                                    for="messageInputDraft"
                                    class="min-w-0 truncate text-sm font-medium text-textcolor2"
                                    >{language.inputHooks.draft}{draftHook ? ` · ${draftHook.name}` : ""}</label
                                >
                                <button
                                    type="button"
                                    class="ml-auto p-2 text-textcolor2 enabled:hover:text-textcolor transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    aria-label={language.inputHooks.remakeDraft}
                                    title={language.inputHooks.remakeDraft}
                                    disabled={!sendMakesDraft || screenBusy}
                                    onclick={sendTranslated}
                                >
                                    <RefreshCcwIcon size={18} />
                                </button>
                                <button
                                    type="button"
                                    class="p-2 text-textcolor2 enabled:hover:text-textcolor transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    aria-label={language.inputHooks.discardDraft}
                                    title={language.inputHooks.discardDraft}
                                    disabled={composer.draft === "" || draftRunning || bindingIncomplete}
                                    onclick={discardDraft}
                                >
                                    <XIcon size={18} />
                                </button>
                            </div>
                            <div class="flex items-end gap-2 pl-1 pr-2 pb-2">
                                <!-- Capped, so a long Draft in a fixed composer leaves the transcript visible. -->
                                <textarea
                                    id="messageInputDraft"
                                    class="text-textcolor rounded-md p-2 min-w-0 bg-transparent input-text text-xl grow resize-none outline-hidden max-h-[40vh] overflow-y-auto overflow-x-hidden max-w-full read-only:cursor-not-allowed"
                                    readonly={bindingIncomplete}
                                    bind:value={composer.draft}
                                    bind:this={inputDraftEle}
                                    onfocus={() => (draftFocused = true)}
                                    onblur={() => (draftFocused = false)}
                                    onkeydown={(event) =>
                                        handleComposerKeydown(event, {
                                            sendKeyMode: resolveSendKeyMode(settings.ui, isMobileDevice()),
                                            send: () => {
                                                if (!draftSendDisabled) void sendDraft();
                                            },
                                            reroll,
                                        })}
                                    oninput={() => {
                                        updateInputDraftSize();
                                        inputTranslation.withdrawSend();
                                    }}
                                    placeholder={draftRunning
                                        ? language.inputHooks.runningDraft
                                        : language.inputHooks.draftPlaceholder}
                                    style:height={inputDraftHeight}></textarea>
                                <button
                                    type="button"
                                    class="flex shrink-0 items-center rounded-md border border-darkborderc bg-darkbutton px-3 py-2 text-sm text-textcolor enabled:hover:bg-selected transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    disabled={draftSendDisabled}
                                    onclick={sendDraft}
                                >
                                    <Send size={16} />
                                    <span class="ml-2 whitespace-nowrap">{language.inputHooks.sendDraft}</span>
                                </button>
                            </div>
                        </section>
                    </div>
                {/if}
                {#if attaching}
                    <!-- Inside the main box's block, so it stays in view when that is fixed. The text follows the
                         region, so that a screen reader announces it. -->
                    <div class="flex items-center gap-1 pl-4 text-sm text-textcolor2">
                        <span role="status" data-composer-attachment-status>
                            {#if attachingSince.current !== null}
                                {language.attachingFiles(arrivingFiles, messageHeld)}
                            {/if}
                        </span>
                        {#if attachingSince.current !== null}
                            <button
                                type="button"
                                class="p-1 hover:text-textcolor transition-colors"
                                aria-label={language.removeAttachment}
                                title={language.removeAttachment}
                                onclick={() => inputTranslation.dropFiles(chatKey)}
                            >
                                <XIcon size={18} />
                            </button>
                        {/if}
                    </div>
                {/if}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                    class="relative flex items-stretch w-full risu-chat-input-bar {chatFileDragDepth > 0
                        ? chatFileDropOutlineClass
                        : ''}"
                    ondragenter={handleChatFileDragEnter}
                    ondragover={handleChatFileDragOver}
                    ondragleave={handleChatFileDragLeave}
                    ondrop={handleChatFileDrop}
                >
                    {#if settings.ui.useChatSticker}
                        <div
                            onclick={() => {
                                toggleStickers = !toggleStickers;
                            }}
                            class={"ml-4 bg-textcolor2 flex justify-center items-center  w-12 h-12 rounded-md hover:bg-blue-500 transition-colors " +
                                (toggleStickers ? "text-green-500" : "text-textcolor")}
                        >
                            <Laugh />
                        </div>
                    {/if}

                    <textarea
                        class="peer text-input-area focus:border-textcolor transition-colors outline-hidden text-textcolor p-2 min-w-0 border border-r-0 bg-transparent rounded-md rounded-r-none input-text text-xl grow ml-4 border-darkborderc resize-none overflow-y-hidden overflow-x-hidden max-w-full placeholder:whitespace-pre placeholder:overflow-hidden placeholder:text-ellipsis read-only:cursor-not-allowed"
                        placeholder={inputPlaceholder}
                        readonly={bindingIncomplete}
                        bind:value={composer.input}
                        bind:this={inputEle}
                        oncompositionstart={() => inputTranslation.compositionStart("main")}
                        oncompositionend={() => inputTranslation.compositionEnd("main")}
                        onkeydown={(e) =>
                            handleComposerKeydown(e, {
                                sendKeyMode: resolveSendKeyMode(settings.ui, isMobileDevice()),
                                send: sendTranslated,
                                reroll,
                            })}
                        onpaste={(e) => {
                            const ref = currentChatRef();
                            if (!ref || bindingIncomplete) return;
                            const items = e.clipboardData?.items;
                            if (!items) {
                                return;
                            }
                            let canceled = false;

                            for (const item of items) {
                                if (item.kind === "file" && item.type.startsWith("image")) {
                                    if (!canceled) {
                                        e.preventDefault();
                                        canceled = true;
                                    }
                                    const file = item.getAsFile();
                                    if (file) void attachFiles(ref, file);
                                }
                            }
                        }}
                        oninput={() => {
                            updateInputSize();
                            inputTranslation.run(false);
                        }}
                        style:height={inputHeight}></textarea>

                    {#if stoppable}
                        <button
                            aria-labelledby="cancel"
                            class="peer-focus:border-textcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 hover:bg-blue-500 hover:text-white transition-colors"
                            onclick={abortChat}
                            style:height={inputHeight}
                        >
                            <div class="loadmove chat-process-stage-{processStage}"></div>
                            {#if inputHookRuns.kindOf(currentChatRef()) === "draft"}
                                <span class="ml-2 text-sm whitespace-nowrap" role="status"
                                    >{language.inputHooks.runningDraft}</span
                                >
                            {:else if inputHookRuns.kindOf(currentChatRef()) === "btw"}
                                <span class="ml-2 text-sm whitespace-nowrap" role="status"
                                    >{language.inputHooks.runningBtw}</span
                                >
                            {/if}
                            {#if loadingJobChat}
                                <span class="ml-2 text-sm whitespace-nowrap" role="status"
                                    >{language.serverJob.chatLoading}</span
                                >
                            {/if}
                            {#if retryCount !== null}
                                <span class="ml-2 text-sm whitespace-nowrap" role="status"
                                    >{language.serverJob.retried.replace("{count}", () => String(retryCount))}</span
                                >
                            {/if}
                        </button>
                        <HandoffControls jobIds={ownedJobIds} height={inputHeight} />
                    {:else if bindingIncomplete}
                        <!-- Keeps `button-icon-send`: the send hotkey clicks it and opens the setup too. -->
                        <button
                            onclick={() => {
                                const ref = currentChatRef();
                                if (ref) {
                                    chatBindingDialog.set(ref);
                                }
                            }}
                            class="flex justify-center border-y border-darkborderc items-center text-draculared text-sm p-3 peer-focus:border-textcolor hover:bg-blue-500 hover:text-white transition-colors button-icon-send whitespace-nowrap"
                            style:height={inputHeight}
                        >
                            {language.chatBinding.setUp}
                        </button>
                    {:else}
                        {@const draftAction =
                            composer.draft === "" ? language.inputHooks.makeDraft : language.inputHooks.remakeDraft}
                        <button
                            onclick={sendTranslated}
                            class="flex justify-center border-y border-darkborderc items-center text-textcolor p-3 peer-focus:border-textcolor hover:bg-blue-500 hover:text-white transition-colors button-icon-send"
                            style:height={inputHeight}
                            title={sendMakesDraft ? draftAction : undefined}
                            aria-label={sendMakesDraft ? draftAction : undefined}
                        >
                            {#if sendMakesDraft}
                                <PencilLineIcon />
                                <!-- With a Draft to review, the card's Send Draft is the labeled action. -->
                                {#if composer.draft === ""}
                                    <span class="ml-2 hidden text-sm whitespace-nowrap sm:inline"
                                        >{language.inputHooks.makeDraft}</span
                                    >
                                {/if}
                            {:else}
                                <Send />
                            {/if}
                        </button>
                    {/if}
                    {#if foreignStoppable}
                        <button
                            aria-label={language.serverJob.stopOther.label}
                            title={language.serverJob.stopOther.label}
                            class="peer-focus:border-textcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 hover:bg-darkbutton transition-colors"
                            onclick={() => {
                                const ref = currentChatRef();
                                if (ref) void stopChatJob(ref);
                            }}
                            style:height={inputHeight}
                        >
                            <div class="loadmove chat-process-stage-{foreignProcessStage}"></div>
                            {#if loadingJobChat}
                                <span class="ml-2 text-sm whitespace-nowrap" role="status"
                                    >{language.serverJob.chatLoading}</span
                                >
                            {/if}
                        </button>
                    {/if}
                    {#if currentCharacter?.chaId !== "§playground"}
                        <button
                            onclick={(e) => {
                                openMenu = !openMenu;
                                e.stopPropagation();
                            }}
                            class="peer-focus:border-textcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors risu-chat-menu-toggle"
                            style:height={inputHeight}
                        >
                            <MenuIcon />
                        </button>
                    {:else}
                        <div
                            onclick={(e) => {
                                const ref = currentChatRef();
                                if (ref) {
                                    appendMessage(ref, { role: "char", data: "" });
                                }
                            }}
                            class="peer-focus:border-textcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors risu-chat-menu-toggle"
                            style:height={inputHeight}
                        >
                            <Plus />
                        </div>
                    {/if}

                    <!-- Anchored to the composer row so it opens above the menu button inside the chat column. -->
                    {#if openMenu}
                        <div
                            class="absolute right-2 bottom-full mb-2 z-30 p-5 bg-darkbg flex flex-col gap-3 text-textcolor rounded-md risu-chat-menu"
                            onclick={(e) => {
                                e.stopPropagation();
                            }}
                            {@attach keepClear}
                            {@attach fitChatMenu}
                        >
                            <!-- svelte-ignore block_empty -->
                            {#if currentCharacter.ttsMode}
                                <div
                                    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                    onclick={() => {
                                        stopTTS();
                                    }}
                                >
                                    <MicOffIcon />
                                    <span class="ml-2">{language.ttsStop}</span>
                                </div>
                            {/if}

                            <button
                                type="button"
                                class="flex items-center enabled:hover:text-green-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                disabled={screenBusy || !canContinue}
                                onclick={() => {
                                    if (canContinue) void sendContinue();
                                }}
                            >
                                <StepForwardIcon />
                                <span class="ml-2">{language.continueResponse}</span>
                            </button>

                            <div
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                onclick={() => {
                                    const ref = currentChatRef();
                                    if (ref) {
                                        if (currentChat.pinned === true) {
                                            setChatMeta(ref, {}, ["pinned"]);
                                        } else {
                                            setChatMeta(ref, { pinned: true });
                                        }
                                    }
                                    openMenu = false;
                                }}
                            >
                                <PinIcon />
                                <span class="ml-2"
                                    >{currentChat.pinned === true ? language.unpinChat : language.pinChat}</span
                                >
                            </div>

                            {#if settings.ui.showMenuChatList}
                                <div
                                    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                    onclick={() => {
                                        openChatList = true;
                                        openMenu = false;
                                    }}
                                >
                                    <DatabaseIcon />
                                    <span class="ml-2">{language.chatList}</span>
                                </div>
                            {/if}

                            {#each additionalChatMenu as menu}
                                <div
                                    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                    onclick={() => {
                                        menu.callback();
                                        openMenu = false;
                                    }}
                                >
                                    <PluginDefinedIcon ico={menu} />
                                    <span class="ml-2">{menu.name}</span>
                                </div>
                            {/each}

                            {#if memoryMenuKind}
                                <div
                                    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                    onclick={() => {
                                        $hypaV3ModalOpen = true;
                                        openMenu = false;
                                    }}
                                >
                                    <BrainIcon />
                                    <span class="ml-2">
                                        {memoryMenuKind === "structuredMemory"
                                            ? language.structuredMemory.panel.title
                                            : language.hypaMemoryV3Modal}
                                    </span>
                                </div>
                            {/if}

                            <div
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                onclick={() => {
                                    openOocPanel();
                                    openMenu = false;
                                }}
                            >
                                <MessageCircleQuestionIcon />
                                <span class="ml-2">{language.oocPanel.title}</span>
                            </div>

                            {#if currentCharacter.chaId !== "§playground" && (settings.inputHooks ?? []).some((hook) => hook.type === "btw")}
                                <button
                                    type="button"
                                    class="flex items-center hover:text-green-500 transition-colors"
                                    onclick={chooseBtwHook}
                                >
                                    <MessageCircleQuestionIcon />
                                    <span class="ml-2">{language.inputHooks.btw}</span>
                                </button>
                            {/if}

                            {#if settings.memoryTranslateMedia.translator !== ""}
                                <div
                                    class={"flex items-center cursor-pointer " +
                                        (settings.memoryTranslateMedia.useAutoTranslateInput
                                            ? "text-green-500"
                                            : "lg:hover:text-green-500")}
                                    onclick={() => {
                                        settings.memoryTranslateMedia.useAutoTranslateInput =
                                            !settings.memoryTranslateMedia.useAutoTranslateInput;
                                    }}
                                >
                                    <GlobeIcon />
                                    <span class="ml-2">{language.autoTranslateInput}</span>
                                </div>
                            {/if}

                            <div
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                onclick={() => {
                                    startScreenshotSelection();
                                }}
                            >
                                <CameraIcon />
                                <span class="ml-2">{language.screenshot}</span>
                            </div>

                            <button
                                type="button"
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors bg-transparent border-0 p-0 text-left"
                                onclick={() => {
                                    $memoPanelOpen = true;
                                    openMenu = false;
                                }}
                            >
                                <StickyNoteIcon />
                                <span class="ml-2">{language.chatMemos.title}</span>
                            </button>

                            <div
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                onclick={() => {
                                    const ref = currentChatRef();
                                    if (ref) void attachFiles(ref, composer.at(chatKeyOf(ref)).input);
                                }}
                            >
                                <ImagePlusIcon />
                                <span class="ml-2">{language.postFile}</span>
                            </div>

                            <div
                                class={"flex items-center cursor-pointer " +
                                    (settings.ui.useAutoSuggestions ? "text-green-500" : "lg:hover:text-green-500")}
                                onclick={async () => {
                                    settings.ui.useAutoSuggestions = !settings.ui.useAutoSuggestions;
                                }}
                            >
                                <ReplyIcon />
                                <span class="ml-2">{language.autoSuggest}</span>
                            </div>

                            <div
                                class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                                onclick={() => {
                                    openModuleList = true;
                                    openMenu = false;
                                }}
                            >
                                <PackageIcon />
                                <span class="ml-2">{language.modules}</span>
                            </div>

                            {#if getActiveOnboarding(currentCharacter)}
                                <button
                                    type="button"
                                    class="flex items-center cursor-pointer hover:text-green-500 transition-colors bg-transparent border-0 p-0 text-left"
                                    onclick={() => {
                                        onboardingModalStore.open = true;
                                        openMenu = false;
                                    }}
                                >
                                    <CompassIcon />
                                    <span class="ml-2">{language.onboarding}</span>
                                </button>
                            {/if}

                            {#if settings.ui.sideMenuRerollButton}
                                <button
                                    type="button"
                                    class="flex items-center enabled:hover:text-green-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    disabled={screenBusy}
                                    onclick={reroll}
                                >
                                    <RefreshCcwIcon />
                                    <span class="ml-2">{language.reroll}</span>
                                </button>
                            {/if}
                        </div>
                    {/if}
                </div>
            </div>
            {#if translatesInput && currentCharacter?.chaId !== "§playground"}
                <div class="chat-screen-content-width relative flex items-center mt-2 mb-2" {@attach keepClear}>
                    <label for="messageInputTranslate" class="text-textcolor ml-4">
                        {#if composerTranslating.current !== null}
                            <LoaderCircleIcon class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        {:else}
                            <LanguagesIcon />
                        {/if}
                    </label>
                    <textarea
                        id="messageInputTranslate"
                        class="text-textcolor rounded-md p-2 min-w-0 bg-transparent input-text text-xl grow ml-4 mr-2 border-darkbutton resize-none focus:bg-selected overflow-y-hidden overflow-x-hidden max-w-full read-only:cursor-not-allowed"
                        readonly={bindingIncomplete}
                        bind:value={composer.translate}
                        bind:this={inputTranslateEle}
                        oncompositionstart={() => inputTranslation.compositionStart("translation")}
                        oncompositionend={() => inputTranslation.compositionEnd("translation")}
                        onkeydown={(e) =>
                            handleComposerKeydown(e, {
                                sendKeyMode: resolveSendKeyMode(settings.ui, isMobileDevice()),
                                send: sendTranslated,
                                reroll,
                            })}
                        oninput={() => {
                            updateInputTranslateSize();
                            inputTranslation.run(true);
                        }}
                        placeholder={language.enterMessageForTranslateToEnglish}
                        style:height={inputTranslateHeight}></textarea>
                    <!-- Over the box's bottom edge, so it never moves the textarea. -->
                    <span
                        class="pointer-events-none absolute bottom-1 right-4 text-xs text-textcolor2"
                        role="status"
                        data-composer-translation-status
                    >
                        {#if inputTranslation.sendWaiting && messageHeld && composerTranslating.current !== null}
                            <span class="rounded-sm bg-bgcolor/90 px-1.5 py-0.5"
                                >{language.translationStatus.sendsAfterTranslation}</span
                            >
                        {/if}
                    </span>
                </div>
            {/if}

            {#if composer.files.length > 0}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                    class="chat-screen-content-width flex items-center ml-4 flex-wrap p-2 m-2 border-darkborderc border rounded-md {chatFileDragDepth >
                    0
                        ? chatFileDropOutlineClass
                        : ''}"
                    ondragenter={handleChatFileDragEnter}
                    ondragover={handleChatFileDragOver}
                    ondragleave={handleChatFileDragLeave}
                    ondrop={handleChatFileDrop}
                    {@attach keepClear}
                >
                    {#each composer.files as file, i}
                        <div class="relative">
                            {#await attachmentPreview(file).catch(() => null)}
                                <span class="pr-6">{language.loading}</span>
                            {:then inlayAsset}
                                {#if !inlayAsset}
                                    <span class="pr-6">{language.attachmentPreviewUnavailable}</span>
                                {:else if inlayAsset.type === "image"}
                                    <img
                                        src={inlayAsset.url}
                                        alt={language.image}
                                        class="max-w-48 max-h-48 border border-darkborderc"
                                    />
                                {:else if inlayAsset.type === "video"}
                                    <video controls class="max-w-48 max-h-48 border border-darkborderc">
                                        <source src={inlayAsset.url} />
                                        <track kind="captions" />
                                        {language.attachmentPreviewUnavailable}
                                    </video>
                                {:else if inlayAsset.type === "audio"}
                                    <audio controls class="max-w-48 max-h-24 border border-darkborderc">
                                        <source src={inlayAsset.url} />
                                        {language.attachmentPreviewUnavailable}
                                    </audio>
                                {:else}
                                    <div class="max-w-24 max-h-24">{file}</div>
                                {/if}
                            {/await}
                            <button
                                aria-label={language.removeAttachment}
                                class="absolute -right-1 -top-1 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared"
                                onclick={() => {
                                    composer.removeFileAt(i);
                                    inputTranslation.withdrawSend();
                                }}
                            >
                                <XIcon size={18} />
                            </button>
                        </div>
                    {/each}
                </div>
            {/if}

            {#if toggleStickers}
                <div class="chat-screen-content-width ml-4 flex flex-wrap" {@attach keepClear}>
                    <AssetInput
                        {currentCharacter}
                        onSelect={(additionalAsset) => {
                            let fileType = "img";
                            if (additionalAsset.length > 2 && additionalAsset[2]) {
                                const fileExtension = additionalAsset[2];
                                if (fileExtension === "mp4" || fileExtension === "webm") fileType = "video";
                                else if (fileExtension === "mp3" || fileExtension === "wav") fileType = "audio";
                            }
                            inputTranslation.appendFile(
                                chatKey,
                                composer,
                                `<span class='notranslate' translate='no'>{{${fileType}::${additionalAsset[0]}}}</span> *${additionalAsset[0]} added*`,
                            );
                        }}
                    />
                </div>
            {/if}

            {#if settings.ui.useAutoSuggestions}
                <Suggestion
                    messageInput={(msg, add) => {
                        const text =
                            (subModel === "textgen_webui" || subModel === "mancer" || subModel.startsWith("local_")) &&
                            settings.ui.autoSuggestClean
                                ? msg.replace(/ +\(.+?\) *$| - [^"'*]*?$/, "")
                                : msg;
                        if (!add || chatKey === null) {
                            composer.input = text;
                            return;
                        }
                        // What is added stays below the translation of the other box, which may still be on its way.
                        const typed = composer.input || (translatesInput ? composer.translate : "");
                        const marker = typed === "" || typed.endsWith("\n") ? text : `\n${text}`;
                        inputTranslation.appendFile(chatKey, composer.at(chatKey), marker);
                    }}
                    confirmSend={confirmSuggestionSend}
                    {send}
                />
            {/if}

            {#if chatPanelStore.length > 0}
                <div class="chat-screen-content-width mx-4 my-2 flex flex-col gap-2" {@attach keepClear}>
                    {#each chatPanelStore as panel (panel.id)}
                        <!-- Keep plugin positioning inside the panel and plugin attributes off its containment boundary. -->
                        <section
                            class="contain-paint rounded-md border border-darkborderc bg-darkbg/80 p-3 text-textcolor"
                        >
                            <div class={panel.className ?? ""} data-plugin-chat-panel={panel.id}>
                                {@html panel.html}
                            </div>
                        </section>
                    {/each}
                </div>
            {/if}

            {#if chatFoldedStateMessageIndex.index !== -1}
                <button class="chat-screen-content-width w-full flex justify-center max-w-full p-4">
                    <Button
                        className="max-w-xl w-full"
                        onclick={() => {
                            loadPages += messages.length - chatFoldedStateMessageIndex.index;
                            chatFoldedState.data = null;
                        }}
                    >
                        {language.loadMore}
                    </Button>
                </button>
            {/if}

            <Chats
                bind:this={chatsInstance}
                bind:revealing
                bind:holding={rowsHeld}
                {messages}
                {loadPages}
                {windowEnd}
                suspendTrim={takingScreenshot || isScrollingToMessage}
                capture={takingScreenshot}
                onTrim={(keep) => {
                    if (windowEnd !== null || takingScreenshot || isScrollingToMessage || !Number.isFinite(loadPages))
                        return;
                    loadPages = keep;
                    return keep;
                }}
                onReroll={reroll}
                rerollBusy={screenBusy}
                {unReroll}
                {currentCharacter}
                {currentUsername}
                {userIcon}
                {userIconPortrait}
                bind:hasNewUnreadMessage={showNewMessageButton}
            />

            {#if !chatWindow(displayedChat)?.hasOlder && (windowEnd ?? currentChat.message.length - 1) < loadPages}
                {#key chatKey}
                    {@const greetingChatRef = untrack(currentChatRef)}
                    <Chat
                        bind:this={greetingInstance}
                        chatRef={greetingChatRef}
                        holdLayout={holdGreeting}
                        character={createSimpleCharacter(currentCharacter)}
                        name={currentCharacter.name}
                        message={greetingText(currentCharacter, currentChat?.fmIndex)}
                        role="char"
                        img={getCharImage(
                            currentCharacter.image,
                            "css",
                            settings.ui.theme === "cardboard" ? undefined : 512,
                        )}
                        idx={-1}
                        altGreeting={currentCharacter.alternateGreetings.length > 0}
                        rerollBusy={screenBusy}
                        largePortrait={currentCharacter.largePortrait}
                        firstMessage={true}
                        firstMessageDisabled={currentChat?.firstMessageDisabled === true}
                        {screenBusy}
                        onToggleFirstMessageDisabled={() => {
                            const ref = greetingChatRef;
                            const cha = characterList().find((entry) => entry.chaId === ref?.chaId);
                            const chat = ref ? findChat(ref) : undefined;
                            if (!screenBusy && ref && chat && cha && cha.type !== "group" && !isScreenBusy(ref)) {
                                setChatMeta(ref, { firstMessageDisabled: !chat.firstMessageDisabled });
                            }
                        }}
                        onReroll={() => {
                            const ref = greetingChatRef;
                            // The greetings of the card the chat uses; nothing moves while its snapshot loads.
                            const cha = ref ? resolvedEffectiveCharacterNow(ref).character : undefined;
                            const chat = ref ? findChat(ref) : undefined;
                            if (cha && cha.type !== "group" && ref && chat) {
                                setChatMeta(ref, {
                                    fmIndex: nextGreetingIndex(chat.fmIndex, cha.alternateGreetings.length),
                                });
                            }
                        }}
                        unReroll={() => {
                            const ref = greetingChatRef;
                            const cha = ref ? resolvedEffectiveCharacterNow(ref).character : undefined;
                            const chat = ref ? findChat(ref) : undefined;
                            if (cha && cha.type !== "group" && ref && chat) {
                                setChatMeta(ref, {
                                    fmIndex: previousGreetingIndex(chat.fmIndex, cha.alternateGreetings.length),
                                });
                            }
                        }}
                        isLastMemory={false}
                        currentPage={greetingIndex(currentChat?.fmIndex, currentCharacter.alternateGreetings.length) +
                            2}
                        totalPages={currentCharacter.alternateGreetings.length + 1}
                    />
                {/key}
                {#if aiLawApplies() && currentChat.message.length === 0}
                    <div
                        class="chat-screen-content-width ml-auto mr-auto mt-4 text-textcolor2 italic max-w-2/3 wrap-break-word text-center"
                    >
                        {language.aiGenerationWarning}
                    </div>
                {/if}
                {#if !holdGreeting && !currentCharacter.removedQuotes && currentCharacter.creatorNotes.length >= 2 && !quoteDismissed}
                    <CreatorQuote
                        quote={currentCharacter.creatorNotes}
                        chaId={currentCharacter.chaId}
                        onRemove={dismissQuote}
                    />
                {/if}
                {#if isOnboardingPending(currentCharacter, currentChat)}
                    <div class="chat-screen-content-width mx-4 my-2 flex justify-center">
                        <button
                            type="button"
                            class="w-full max-w-xl flex items-center gap-3 px-4 py-3 rounded-md border border-darkborderc bg-darkbg text-left text-textcolor hover:bg-selected transition-colors risu-card"
                            onclick={() => {
                                onboardingModalStore.open = true;
                            }}
                        >
                            <CompassIcon size={20} class="shrink-0 text-textcolor2" />
                            <span class="flex flex-col min-w-0 flex-1">
                                <span class="text-sm font-semibold">{language.onboardingAvailable}</span>
                                <span class="text-xs text-textcolor2">{language.onboardingAvailableDesc}</span>
                            </span>
                            <ChevronRightIcon size={18} class="shrink-0 text-textcolor2" />
                        </button>
                    </div>
                {/if}
            {/if}

            <!-- The rows' shared stylesheets, after the rows (and the greeting) as their own copies were. -->
            <div hidden {@attach chatStyles.attach}></div>
        </div>
        {#if revealing && showOpeningLoading}
            <div class="pointer-events-none absolute inset-x-0 top-12 z-30 flex justify-center" role="status">
                <span class="rounded-full border border-darkborderc bg-darkbg/95 px-3 py-1 text-xs text-textcolor2">
                    {language.loading}
                </span>
            </div>
        {/if}
    {:else}
        <!-- The selected chat loads: nothing chat-dependent renders until it is here. -->
        <div class="h-full w-full flex flex-col items-center justify-center gap-2 text-textcolor2">
            {#if selectedLoad?.error}
                <span>{language.chatLoadFailed.replace("{0}", selectedLoad.error)}</span>
                <Button onclick={() => retrySelectedChatLoad()}>{language.chatLoadRetry}</Button>
            {:else}
                <span>{language.loading}</span>
            {/if}
        </div>
    {/if}
</div>

{#if btwPicker}
    <InputHookPicker hooks={btwPicker.hooks} onchoose={runPickedBtwHook} onclose={() => (btwPicker = null)} />
{/if}

{#if additionalFloatingActionButtons.length > 0 || getActiveOnboarding(currentCharacter)?.floatingButton}
    {@const activeOnboarding = getActiveOnboarding(currentCharacter)}
    <div class="fixed top-4 right-4 flex flex-col items-end gap-3 z-50">
        {#if activeOnboarding?.floatingButton && currentCharacter}
            <OnboardingFloatingButton
                char={currentCharacter}
                onboarding={activeOnboarding}
                chatRef={currentChatRef()}
                onclick={() => {
                    onboardingModalStore.open = true;
                }}
            />
        {/if}
        {#each additionalFloatingActionButtons as button}
            <button
                class="bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-blue-600 transition-colors"
                onclick={() => {
                    button.callback();
                }}
            >
                <PluginDefinedIcon ico={button} />
            </button>
        {/each}
    </div>
{/if}

<style>
    /* The Stop button's ring for preparing, memory, generating, and finishing.
       `display.customCSS` can target these classes. */
    .chat-process-stage-1 {
        border-top: 0.4rem solid #60a5fa;
        border-left: 0.4rem solid #60a5fa;
    }

    .chat-process-stage-2 {
        border-top: 0.4rem solid #db2777;
        border-left: 0.4rem solid #db2777;
    }

    .chat-process-stage-3 {
        border-top: 0.4rem solid #34d399;
        border-left: 0.4rem solid #34d399;
    }

    .chat-process-stage-4 {
        border-top: 0.4rem solid #8b5cf6;
        border-left: 0.4rem solid #8b5cf6;
    }
</style>
