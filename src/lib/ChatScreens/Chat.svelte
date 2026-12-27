<script module lang="ts">
    import { characterList, selectedCharacter, findCharacter } from "src/ts/storage/characterStore.svelte";
    import type { Chat as ChatRecord } from "../../../shared/database.ts";
    import { selectLegacyHypa } from "../../../shared/legacyHypa.ts";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";

    // The head: this row reads only its existence, id, and speech mode from it.
    const currentCharacter = $derived.by(() => {
        const character = selectedCharacter();
        return character?.type === "character" ? character : undefined;
    });
    /**
     * The server manual trigger whose id `CurrentTriggerIdStore` holds: only the invocation that set
     * it clears it, so a refused click or an older timer leaves a newer one alone.
     */
    let serverTriggerIdOwner: object | null = null;

    /** A summary resumes at the first unsummarized message. Never move that cursor to a different row. */
    function trimBranchMemory(
        branch: Pick<ChatRecord, "lastMemory" | "supaMemoryData"> & { message: readonly { chatId?: string }[] },
    ) {
        const data = branch.supaMemoryData;
        if (!branch.lastMemory && !data) return;
        const ids = new Set(branch.message.map((message) => message.chatId));
        const kept = (id: unknown) =>
            typeof id === "string" && (id === "NewChat" || id === "firstMessage" || ids.has(id));
        if (branch.lastMemory && !kept(branch.lastMemory)) delete branch.lastMemory;
        if (typeof data !== "string" || data.length <= 4) return;
        const newline = data.indexOf("\n");
        const cursor = newline < 0 ? data : data.slice(0, newline);
        if (!cursor.startsWith("hypa:")) {
            if (!kept(cursor)) delete branch.supaMemoryData;
            return;
        }
        // Legacy HypaMemory stores newest-first checkpoints. An earlier one may still resume the branch.
        try {
            const entries: unknown = JSON.parse(data.slice(newline + 1));
            if (Array.isArray(entries)) {
                const usable = selectLegacyHypa(entries, (entry) => kept(entry?.id));
                if (!usable.length) delete branch.supaMemoryData;
                else if (usable.length !== entries.length) branch.supaMemoryData = `hypa:\n${JSON.stringify(usable)}`;
            }
        } catch {
            // Leave an unrecognized legacy format untouched.
        }
    }
</script>

<script lang="ts">
    import { closedMediaAt } from "src/ts/parser/remoteMedia";
    import { mediaGate } from "src/ts/parser/remoteMediaTrust.svelte";
    import { StreamingPrePass } from "src/ts/parser/streamingRender";
    import { isCbsPlainText } from "../../../shared/cbs/evaluator.ts";
    // Only a streaming row keeps the append-only pre-pass state; a finished row parses its text directly.
    let streamingPrePass: StreamingPrePass | undefined;
    type LucideIconName =
        | "arrow-left"
        | "arrow-left-right"
        | "arrow-right"
        | "bookmark"
        | "bot"
        | "copy"
        | "eye"
        | "eye-off"
        | "git-branch"
        | "languages"
        | "pencil"
        | "power-off"
        | "refresh-ccw"
        | "rotate-cw"
        | "scissors"
        | "split"
        | "sticky-note"
        | "trash"
        | "user"
        | "volume-2"
        | "x";
    /** The class tokens `@lucide/svelte` gives an icon, in its order (`lucide-trash-2` is `trash`'s alias). */
    function lucideIconClass(name: LucideIconName, extraClass?: string) {
        const alias = name === "trash" ? " lucide-trash-2" : "";
        return `lucide lucide-${name}${alias} lucide-icon${extraClass ? ` ${extraClass}` : ""}`;
    }
    import { readScreenshotSelection } from "./screenshotSelection";
    const screenshotSelection = readScreenshotSelection();
    import type { TextEditExpectation } from "../../../shared/chats.ts";
    import { textHash } from "../../../shared/textHash.ts";
    import { chatEntry } from "src/ts/storage/chatStore.svelte";
    import {
        adoptPopupDraft,
        closeMessageEditorDraft,
        findMessageEditorDraft,
        messageEditorReplyKey,
        openCachedTranslationDraft,
        openMessageEditorDraft,
        type MessageEditorDraft,
    } from "src/ts/storage/messageEditorDrafts.svelte";
    import { compareRevision } from "../../../shared/resources.ts";
    import { readChatRefsDetached } from "src/ts/storage/chatEdits";
    import { chatMemoryAlgorithm, chatMemoryEnabled } from "../../../shared/chatMemory.ts";
    import { chatMemorySettings } from "src/ts/storage/chatMemory.svelte";
    import { tick } from "svelte";
    import { type CapturedTransform, captureTransform, rerenderMessage } from "src/ts/parser/transformClient";
    import { copyMessage } from "./messageCopy";
    import {
        displayTransformMessageKey,
        displayTransformRetryRound,
        releaseDisplayTransformSource,
        showDisplayTransformSource,
    } from "src/ts/parser/displayTransformRecovery.svelte";
    import { aiLawApplies, changeChatTo, foldChatToMessage, createChatCopyName } from "src/ts/globalApi.svelte";
    import { messageSurface } from "src/ts/gui/colorscheme";
    import { longpress } from "src/ts/gui/longtouch";
    import { getModelInfo } from "src/ts/model/modellist";
    import { createInheritingChat } from "src/ts/process/chatMemoryInherit.svelte";
    import { runServerButton, runServerJob, runServerManualTrigger } from "src/ts/process/serverCommands";
    import { sayTTS } from "src/ts/process/tts";
    import {
        ReloadChatPointer,
        chatRowReload,
        CurrentTriggerIdStore,
        popupStore,
        reloadChatKey,
        closePopupEditorSession,
        isPopupEditorSessionCurrent,
        popUpEditorStore,
    } from "src/ts/stores.svelte";
    import { capitalize, getUserIcon, getUserName, sleep } from "src/ts/util";
    import {
        startPopupEditorSession,
        canApplyPopupEditorResult,
        finishPopupEditorSession,
        popupEditorSessionValue,
    } from "src/ts/popupEditorSession.svelte";
    import { onDestroy, onMount, untrack } from "svelte";
    import { v4 as uuidv4, v4 } from "uuid";
    import { language } from "../../lang";
    import { formatUsd } from "../../../shared/llm/pricing.ts";
    import { cacheHitRate } from "../../../shared/llm/usage.ts";
    import { isChatBusy } from "src/ts/process/chatStatus.svelte";
    import { alertConfirm, alertSelect, alertError, alertInput, alertNormal, alertRequestData } from "../../ts/alert";
    import {
        ParseMarkdown,
        risuChatParser,
        risuChatParserForDisplay,
        isDisplayCbsHistoryFree,
        onStyleHistoryLoaded,
        type ClientCbsParseArg,
        type CbsConditions,
        type simpleCharacterArgument,
    } from "../../ts/parser/parser.svelte";
    import { drawnGuiHtml, guiHtmlStyles } from "../../ts/parser/safeHtml";
    import {
        type Message,
        type MessageGenerationInfo,
        type StreamingDisplayOptimizationMode,
    } from "../../ts/storage/database.svelte";
    import {
        type ChatRef,
        chatSaveVersion,
        chatCoordinates,
        chatInstallVersion,
        chatHasUnackedWork,
        messagePositionOf,
        chatOwnerToken,
        chatWindow,
        chatSelectionVersion,
        currentChatRef,
        chatReadRevision,
        ensureChatWindowLoaded,
        ensureFullChatLoaded,
        findChat,
        isActiveChat,
        isChatGenerating,
        isChatStreamedHere,
        isMessageLocked,
        isMessageStreamed,
        isStreamingMessage,
        loadChatWindow,
        mergeChatMeta,
        patchChatList,
        patchMessage,
        pinChat,
        removeMessages,
        setChatMeta,
        setMessageText,
    } from "../../ts/storage/chatStore.svelte";
    import { CustomCSSStore, HideIconStore, ReloadGUIPointer, SafeModeStore } from "../../ts/stores.svelte";
    import AutoresizeArea from "../UI/GUI/TextAreaResizable.svelte";
    import { STRUCTURED_MEMORY_ALGORITHM } from "../../../shared/structuredMemory.ts";
    import ChatBody from "./ChatBody.svelte";
    import MemoryReceiptLine from "./MemoryReceiptLine.svelte";
    import { waitForSettledRender } from "./settledRender.svelte";
    import { messageSelectionSource, takeMessageSelection, trackMessageSelection } from "./messageSelection";
    import { openMemoPanelWithSource } from "src/ts/gui/memoPanelSource.svelte";
    import PopupButton from "../UI/PopupButton.svelte";
    import PartialEditController from "./PartialEditController.svelte";
    import { chatFolderOf } from "../SideBars/chatFolders";
    import {
        isExpTranslator,
        type LLMCacheEntry,
        llmTranslationCacheKey,
        readLLMCacheEntry,
        writeLLMCacheEntry,
    } from "../../ts/translator/translator";
    import { translationTextHash } from "../../../shared/translation/messageTranslation.ts";
    import {
        beginStoredTranslationEdit,
        cancelStoredTranslation,
        dismissStoredTranslationFailure,
        freshTranslation,
        heldMessage,
        isStoredTranslationPending,
        requestStoredTranslation,
        saveStoredTranslationEdit,
        setStoredTranslationChoice,
        storedTranslationChoice,
        storedTranslationStatus,
        type StoredTranslationEdit,
        type StoredTranslationStatus,
        usesStoredTranslation,
    } from "../../ts/translator/storedTranslation.svelte";
    import {
        createRenderedTranslationId,
        delayedBusySince,
        registerRenderedTranslation,
    } from "../../ts/translator/translationBusy.svelte";
    import TranslationStatus from "./TranslationStatus.svelte";
    import { LoaderCircleIcon } from "@lucide/svelte";
    import { chatAutoTranslate, chatTranslationSettings } from "../../ts/translator/chatTranslation.svelte";
    import type { BilingualInterleaveOptions } from "../../ts/translator/bilingualInterleave";
    import {
        shouldAutoPopupMessageEditor,
        shouldAutoPopupTranslationEditor,
        shouldUseStableMessageEditor,
    } from "./messageEditPopup";

    /**
     * One message row: the transcript's rows (`Chats.svelte`), the greeting, and bookmark previews. The row's
     * look follows `settings.ui.theme`: `mobilechat`, `cardboard`, `customHTML` (the GUI HTML through
     * `renderGuiHtmlPart`, the classic row in safe mode), and classic for every other theme. The body is
     * `ChatBody.svelte`.
     *
     * The row addresses its own chat (`chatRef`, captured from `Chats.svelte` or from the selection at mount):
     * message actions, Lua buttons, manual triggers, and forms write to that chat, never to the selection at the
     * event. A Lua button, a trigger, or a form reloads its row only when its job started (or replayed), so a
     * refused one keeps the values typed beside it.
     *
     * Branching (the branch button) copies the chat up to this message without `pinned`, `oocLog`, or `oocSegment`.
     * The copy keeps SupaMemory and legacy HypaMemory cursors only for retained history.
     * With `createFolderOnBranch`, a source chat that `chatFolderOf` lists under no folder (none, or a dangling
     * `folderId`) first goes into a new "Branches of" folder, which the branch inherits.
     */

    let translating = $state(false);
    /** Both original-message editors share the tab's draft; cancel closes it but retains changed text for reopening. */
    let messageDraft = $state<MessageEditorDraft>();
    const editMode = $derived(messageDraft?.open ?? false);
    let draft = $derived(messageDraft?.text ?? null);
    /**
     * An original or translation editor is open (or loading): `Chats.svelte` neither trims this row away nor
     * contains it meanwhile.
     */
    export function isEditing() {
        return editMode || editTranslationMode || loadingTranslationEdit;
    }
    let statusMessage: string = $state("");
    let loadingTranslationEdit = $state(false);
    let translationDraft = $state<MessageEditorDraft>();
    let editTranslationText = $derived(translationDraft?.text ?? "");
    let observedCacheText = $state<string | null>(null);
    /** What the open translation editor writes back to: a rendered translation's cache key, or a stored translation. */
    let editTranslationTarget = $state.raw<
        | { kind: "cache"; key: string; reply: string | null; session?: ReturnType<typeof openCachedTranslationDraft> }
        | { kind: "stored"; edit: StoredTranslationEdit }
        | null
    >(null);
    /** Renders the body again in place (`ChatBody`'s `renderRevision`), without remounting it. */
    let chatBodyRevision = $state(0);
    /** Whether this message was locked when last seen (the server transform skips a locked message). */
    let wasLocked = false;
    let bodyRoot: HTMLElement | null = $state(null);
    let parsedBody: { whenRendered: () => Promise<void>; currentBody: () => string } | undefined = $state();
    /** What the body shows now, for the instance that replaces this one (`previousBody`). */
    export function currentBody() {
        return parsedBody?.currentBody();
    }
    /**
     * Waits for the current display text and its parsed DOM. Full-history admission can leave the body
     * showing an earlier value, and a reload can replace it while the wait is in progress.
     */
    export async function whenRendered() {
        await tick();
        while (!popupEditorsDestroyed) {
            const pendingDisplay = displayPrePassWaits.display;
            const pendingBilingual = displayPrePassWaits.bilingual;
            if (pendingDisplay || pendingBilingual) {
                await Promise.all([pendingDisplay?.settled, pendingBilingual?.settled]);
                await tick();
                continue;
            }
            const { display, bilingual } = prePassRuns;
            const body = parsedBody;
            await body?.whenRendered();
            await tick();
            if (body === parsedBody && display === prePassRuns.display && bilingual === prePassRuns.bilingual) return;
        }
    }
    interface Props {
        message?: string;
        name?: string;
        largePortrait?: boolean;
        /** Overrides the memory limit line; an explicit false (bookmark previews, the greeting) never draws it. */
        isLastMemory?: boolean;
        img?: string | Promise<string>;
        idx?: number;
        /**
         * The message's id (`Message.chatId`); handlers address the message by it, not by `idx`. A bookmark
         * preview passes none.
         */
        messageId?: string;
        /** The message's position in the full transcript, paired with messageId by the row diff. */
        absoluteChatIndex?: number;
        /** Identifies the preview's editors while its display and row menu keep their preview behavior. */
        bookmarkMessageId?: string;
        chatRef?: ChatRef | null;
        messageGenerationInfo?: MessageGenerationInfo | null;
        rerollIcon?: boolean;
        rerollBusy?: boolean;
        candidateCount?: number;
        candidateIndex?: number;
        candidateCarrier?: boolean;
        role?: string;
        onReroll?: () => void;
        unReroll?: () => void;
        /** The popup replaces the same body, but its underlying field does not need revealing. */
        onOpenInlineEditor?: (reveal?: boolean) => void;
        onCloseInlineEditor?: () => void;
        /** Called when an editor opens, through every path (the automatic popup included), before it renders. */
        onEditing?: () => void;
        character?: simpleCharacterArgument | null;
        firstMessage?: boolean;
        firstMessageDisabled?: boolean;
        onToggleFirstMessageDisabled?: () => void;
        screenBusy?: boolean;
        altGreeting?: boolean;
        currentPage?: number;
        totalPages?: number;
        isComment?: boolean;
        disabled?: boolean | "allBefore";
        isOptimizedStreamingMessage?: boolean;
        /** Whether the message streams, for a row without a `messageId` to look it up (a bookmark preview). */
        streamingOverride?: boolean;
        streamingOptimizationMode?: StreamingDisplayOptimizationMode;
        rawStreamingText?: string;
        /** Keeps the greeting mounted outside layout while newer rows are held. */
        holdLayout?: boolean;
        /** What the instance before this one showed (`ChatBody`). */
        previousBody?: string;
        /** The text is a part of a reply whose last text has not come yet, also when its generation has ended. */
        unfinished?: boolean;
    }

    let {
        message = $bindable(""),
        name = "",
        largePortrait = false,
        isLastMemory,
        img = "",
        idx = -1,
        messageId = undefined,
        absoluteChatIndex,
        bookmarkMessageId,
        chatRef = untrack(currentChatRef),
        rerollIcon = false,
        rerollBusy,
        candidateCount = 1,
        candidateIndex = 0,
        candidateCarrier = false,
        messageGenerationInfo = null,
        role = null,
        onReroll = () => {},
        unReroll = () => {},
        onOpenInlineEditor,
        onCloseInlineEditor,
        onEditing,
        character = null,
        firstMessage = false,
        firstMessageDisabled = false,
        onToggleFirstMessageDisabled,
        screenBusy = false,
        altGreeting = false,
        currentPage = 1,
        totalPages = 1,
        isComment = false,
        disabled = false,
        isOptimizedStreamingMessage = false,
        streamingOverride = undefined,
        streamingOptimizationMode = "off",
        rawStreamingText = message,
        holdLayout = false,
        previousBody = "",
        unfinished = false,
    }: Props = $props();

    const editorMessageId = $derived(messageId ?? bookmarkMessageId);
    const editorReply = $derived(messageEditorReplyKey(chatRef, editorMessageId));
    const editTranslationMode = $derived(
        !!translationDraft?.open &&
            (editTranslationTarget?.kind !== "cache" || editTranslationTarget.reply === editorReply),
    );
    untrack(() => {
        if (!chatRef || !editorMessageId) return;
        const original = findMessageEditorDraft(chatRef, editorMessageId, "message");
        if (original?.open) messageDraft = original;
        if (!messageId) return;
        translationDraft = findMessageEditorDraft(chatRef, messageId, "translation");
        if (translationDraft?.open && translationDraft.translation) {
            editTranslationTarget = { kind: "stored", edit: translationDraft.translation };
        }
    });

    $effect.pre(() => {
        if (onEditing && isEditing()) untrack(onEditing);
    });

    const editedMessage = $derived(chatRef && editorMessageId ? heldMessage(chatRef, editorMessageId) : undefined);
    const messageChangedElsewhere = $derived(
        !!messageDraft && !!editedMessage && editedMessage.data !== messageDraft.base,
    );
    const translationChangedElsewhere = $derived(
        !!translationDraft &&
            (editTranslationTarget?.kind === "cache"
                ? JSON.stringify(observedCacheText) !== translationDraft.base
                : JSON.stringify(editedMessage?.translation) !== translationDraft.base),
    );

    let autoPopupMessageEditorAttempted = false;
    let autoPopupTranslationEditorAttempted = false;
    let autoPopupMessageEditorRun = 0;
    let autoPopupTranslationEditorRun = 0;
    let activeAutoPopupMessageSessionId: number | null = null;
    let activeAutoPopupTranslationSessionId: number | null = null;
    let retainPopupMessageDraft: (() => void) | undefined;
    let retainPopupTranslationDraft: (() => void) | undefined;
    let popupEditorsDestroyed = false;
    let validateMessagePopup: (() => boolean) | undefined;
    let validateTranslationPopup: (() => boolean) | undefined;
    let suppressAutoPopupTranslationEditor = $state(false);
    const autoPopupMessageEditor = $derived(
        shouldAutoPopupMessageEditor({
            editMode,
            index: idx,
            disableAutoPopupMessageEditor: settings.ui.disableAutoPopupMessageEditor,
        }),
    );
    const autoPopupTranslationEditor = $derived(
        shouldAutoPopupTranslationEditor({
            editTranslationMode,
            index: idx,
            disableAutoPopupMessageEditor: settings.ui.disableAutoPopupMessageEditor,
            suppressAutoPopupTranslationEditor,
        }),
    );
    const useStableMessageEditor = $derived(
        shouldUseStableMessageEditor({
            editMode,
            index: idx,
            message: draft ?? message,
            theme: settings.ui.theme,
        }),
    );
    const useStableTranslationEditor = $derived(
        shouldUseStableMessageEditor({
            editMode: editTranslationMode,
            index: idx,
            message: editTranslationText,
            theme: settings.ui.theme,
        }),
    );

    let msgDisplay = $state("");
    let translated = $state(false);
    /** A press turned the rendered translation on, and it has not arrived yet (`ChatBody`). */
    let translationPressed = $state(false);
    /**
     * The text, translator preset and languages a rendered retranslation was asked for. While the row shows
     * something else (another greeting, say), the cached translation of that is not the one to replace.
     */
    let retranslateKey = $state<string | null>(null);
    /** The same key with the row's own text, before CBS. */
    let retranslateSource = "";
    /** The cached translation the body shows (`ChatBody`): what a retranslation is about. */
    const shownTranslation: { entry?: LLMCacheEntry } = {};
    const retranslate = $derived(retranslateKey !== null && retranslateKey === llmTranslationCacheKey(msgDisplay));
    // Left for another text, preset or language, it is over: the way back must not send and pay for it again. A
    // variable or the loaded part of the chat can change what the same text shows, and change it back.
    $effect(() => {
        if (retranslateKey === null || retranslate) return;
        if (retranslateSource !== llmTranslationCacheKey(message)) retranslateKey = null;
    });
    let translationViewControlsDisabled = $derived(editMode || editTranslationMode || loadingTranslationEdit);
    /** The chat this message is shown in (a branched or copied chat shares its source's message ids). */
    let displayedChat = $derived(chatRef);
    /**
     * The held message at this row's index in its own chat, which need not be the selected one. By
     * index, because a bookmark preview has no `messageId`. Undefined without a chat or a message.
     */
    const rowMessage = $derived(displayedChat ? findChat(displayedChat)?.message?.[idx] : undefined);
    /**
     * The memory limit line (`showMemoryLimit`, a `memoryLimitThickness` top border): on the row whose message is
     * its chat's stored `lastMemory`. The no-memory trim in `server/src/prompt/assemble.ts` sets it to the first
     * history entry it kept, before the final token recheck (which can remove more); SupaMemory writes its own
     * marker, and the other memory kinds leave it as it was.
     */
    let memoryBoundary = $derived(
        isLastMemory ??
            (settings.ui.showMemoryLimit &&
                !!messageId &&
                !!displayedChat &&
                findChat(displayedChat)?.lastMemory === messageId),
    );
    /**
     * Whether this message is locked by a server generation job (its edit, delete, and regenerate are
     * off): while it streams and until the job releases it.
     */
    let locked = $derived(isMessageLocked(displayedChat, editorMessageId));
    /**
     * The body keeps its last finished render (`ChatBody`'s `held`): the message is locked by a generation that sent
     * it no stream chunk, so its text arrived whole (Response Streaming off, Half Streaming, a continue or reroll of
     * either) and has not been through the display transform, which skips a locked message. Showing it would flash
     * the raw text for the rest of the job's tail. An empty row (a stream before its first chunk) renders as usual.
     */
    let held = $derived(locked && message !== "" && !isMessageStreamed(displayedChat, editorMessageId));
    const rerollsDisabled = $derived(rerollBusy ?? (displayedChat !== null && isChatGenerating(displayedChat)));
    let originalEditControlDisabled = $derived(editTranslationMode || loadingTranslationEdit || locked);

    // The stored translation: the LLM translator on `llmTranslationTarget: "message"`, for a row of a
    // stored message. Rows without a message id (the greeting, bookmark previews) keep the rendered
    // path. Every read below is tracked: the held chats are deep state, so a refresh that brings a
    // translation re-derives it without remounting the row.
    let storedPath = $derived(usesStoredTranslation() && !!messageId && displayedChat !== null);
    /**
     * Whether the text is still being written. A device that only receives it shows it as finished text, unless the
     * rendered path has a translator that costs money: that one waits for the end there as well.
     */
    let streaming = $derived(
        (streamingOverride ?? isStreamingMessage(displayedChat, messageId)) ||
            ((locked || unfinished) && !storedPath && isExpTranslator()),
    );
    let storedMessage = $derived(
        storedPath && displayedChat && messageId ? heldMessage(displayedChat, messageId) : undefined,
    );
    let storedFresh = $derived(storedMessage ? freshTranslation(storedMessage) : null);
    /** The chat's `autoTranslate` (off for a row outside a chat): its translations show without a click. */
    let chatAutoShow = $derived(chatAutoTranslate(displayedChat));
    // The click overrides this default for the row, including while its body is unmounted for editing.
    // A new message or auto-translation setting starts from the default again.
    let explicitTranslation = $derived.by(() => {
        character?.chaId;
        displayedChat?.chatId;
        editorMessageId ?? idx;
        chatAutoShow;
        return false;
    });
    /** The row asks for the translation: its choice (kept across a remount), else the chat's `autoTranslate`. */
    let storedWanted = $derived(
        storedPath && displayedChat && messageId
            ? (storedTranslationChoice(displayedChat, messageId) ?? chatAutoShow)
            : false,
    );
    let storedPending = $derived(
        storedPath && displayedChat && messageId ? isStoredTranslationPending(displayedChat, messageId) : false,
    );
    /**
     * The row's translation status line and the toggle's spinner. The stored path shows a server run of the message
     * from any tab or device, else this tab's request, at once (whether or not the row shows the translation), and
     * its last failure; its busy state is the toggle's `translating` class. The rendered path shows a running
     * translation only once `translating` has lasted `TRANSLATION_BUSY_DELAY_MS`, since cache hits and cache-only
     * probes flip it briefly; its time counts from the flip.
     */
    const renderedBusySince = delayedBusySince(() => !storedPath && translating);
    const renderedProgressId = createRenderedTranslationId();
    $effect(() => {
        const startedAt = renderedBusySince.current;
        if (startedAt === null) return;
        return registerRenderedTranslation({
            id: renderedProgressId,
            characterId: displayedChat?.chaId ?? null,
            chatId: displayedChat?.chatId ?? null,
            messageId: messageId ?? null,
            startedAt,
        });
    });
    let translationStatus = $derived.by((): StoredTranslationStatus | null => {
        if (storedPath) {
            return displayedChat && messageId ? storedTranslationStatus(displayedChat, messageId) : null;
        }
        const since = renderedBusySince.current;
        return since === null ? null : { kind: "running", startedAt: since };
    });
    let translationBusy = $derived(translationStatus !== null && translationStatus.kind !== "failed");
    /**
     * When the floating progress window is on, in-progress translation states (`waiting`/`running`)
     * live there and the row keeps only failures (`failed` with Retry/Dismiss) under the body. When
     * the window is off, the row falls back to showing in-progress states inline too.
     */
    let showInlineTranslationStatus = $derived(
        translationStatus !== null &&
            !editTranslationMode &&
            (translationStatus.kind === "failed" || !settings.ui.generationProgressWindow),
    );
    /** The stored translation is what the row shows. */
    let storedShown = $derived(storedWanted && storedFresh !== null);
    /**
     * The chat's bilingual display: with the stored translation shown, the row renders it
     * interleaved with the message's text, by line or every `bilingualSentences` sentences, with the
     * chat's emphasis. Null: off, or nothing shown.
     */
    let storedBilingual = $derived.by(() => {
        if (!storedShown || !storedMessage || !displayedChat) {
            return null;
        }
        const chatSettings = chatTranslationSettings(displayedChat);
        if (!chatSettings.bilingualDisplay) {
            return null;
        }
        return {
            source: storedMessage.data,
            options: {
                emphasize: chatSettings.bilingualEmphasis,
                ...(chatSettings.bilingualSentences > 0
                    ? { sentenceBreaks: { sentencesPerParagraph: chatSettings.bilingualSentences } }
                    : {}),
            },
        };
    });
    /** `storedBilingual` with its source after the display CBS pre-pass (`displaya`), as `ChatBody` takes it. */
    let bilingualDisplay = $state<{ source: string; options: BilingualInterleaveOptions } | null>(null);
    /** The translation view is on: shown, or asked for and being requested (the toggle's highlight). */
    let translationViewOn = $derived(storedPath ? storedShown || (storedWanted && storedPending) : translated);
    const translationEditLocked = $derived(
        locked && (editTranslationMode ? editTranslationTarget?.kind === "stored" : storedPath),
    );
    const retranslationDisabled = $derived(
        translationViewControlsDisabled || (storedPath && (storedPending || locked)),
    );
    const translationToggleDisabled = $derived(
        translationViewControlsDisabled ||
            (storedPath && locked && !translationViewOn && !storedPending && storedFresh === null),
    );
    let translationEditControlDisabled = $derived(
        translationEditLocked ||
            translationDraft?.saving ||
            editMode ||
            loadingTranslationEdit ||
            (storedPath && !editTranslationMode && (storedFresh === null || storedPending)),
    );

    /**
     * `Chats` keys a row by its message id and passes these here instead of mounting the row again: a
     * new position (a message before it was added or removed), the text while it streams, the comment flag, and
     * display-only name/image changes. Only the fields given change; name/image never reset ChatBody.
     */
    export function updateRow(update: {
        message?: string;
        isComment?: boolean;
        messageGenerationInfo?: MessageGenerationInfo | null;
        candidateCount?: number;
        candidateIndex?: number;
        candidateCarrier?: boolean;
        rerollIcon?: boolean;
        idx?: number;
        messageId?: string;
        absoluteChatIndex?: number;
        isOptimizedStreamingMessage?: boolean;
        streamingOptimizationMode?: StreamingDisplayOptimizationMode;
        rawStreamingText?: string;
        unfinished?: boolean;
        name?: string;
        img?: string | Promise<string>;
    }) {
        if ("message" in update) message = update.message;
        if ("isComment" in update) isComment = update.isComment;
        if ("messageGenerationInfo" in update) messageGenerationInfo = update.messageGenerationInfo;
        if ("candidateCount" in update) candidateCount = update.candidateCount;
        if ("candidateIndex" in update) candidateIndex = update.candidateIndex;
        if ("candidateCarrier" in update) candidateCarrier = update.candidateCarrier;
        if ("rerollIcon" in update) rerollIcon = update.rerollIcon;
        if ("idx" in update) idx = update.idx;
        if ("messageId" in update) messageId = update.messageId;
        if ("absoluteChatIndex" in update) absoluteChatIndex = update.absoluteChatIndex;
        if ("isOptimizedStreamingMessage" in update) isOptimizedStreamingMessage = update.isOptimizedStreamingMessage;
        if ("streamingOptimizationMode" in update) streamingOptimizationMode = update.streamingOptimizationMode;
        if ("rawStreamingText" in update) rawStreamingText = update.rawStreamingText;
        if ("unfinished" in update) unfinished = update.unfinished;
        if ("name" in update) name = update.name;
        if ("img" in update) img = update.img;
    }

    // A row rendered before its chat's first save had no transform context (the script stage was
    // skipped): it renders again once the save lands.
    let seenSave: { chat: string; version: number } | null = null;
    $effect(() => {
        const chat = displayedChat;
        const key = chat ? JSON.stringify([chat.chaId, chat.chatId]) : "";
        const version = chat ? chatSaveVersion(chat) : 0;
        if (seenSave && seenSave.chat === key && seenSave.version !== version) {
            untrack(() => {
                chatBodyRevision += 1;
            });
        }
        seenSave = { chat: key, version };
    });

    let disposeSettledRender: (() => void) | undefined;
    let settledRenderTarget: { ref: ChatRef; id: string } | null = null;

    function clearSettledRender() {
        disposeSettledRender?.();
        disposeSettledRender = undefined;
        settledRenderTarget = null;
    }

    function renderSettledRow() {
        const target = settledRenderTarget;
        clearSettledRender();
        if (target && isCurrentMessageTarget(target)) chatBodyRevision += 1;
    }

    function onMixedRender(capture: CapturedTransform) {
        const target = { ref: capture.chatRef, id: capture.messageId };
        // Previews without a message id, and answers for a previously displayed chat, do not register.
        if (!target.id || !isCurrentMessageTarget(target)) return;
        if (disposeSettledRender) return;
        settledRenderTarget = target;
        disposeSettledRender = waitForSettledRender(target.ref, renderSettledRow);
    }

    let translationKeyController: AbortController | undefined;
    function resetTranslationKeyController() {
        translationKeyController?.abort();
        translationKeyController = undefined;
    }

    $effect(() => {
        displayedChat?.chaId;
        displayedChat?.chatId;
        messageId;
        return () => {
            clearSettledRender();
            resetTranslationKeyController();
        };
    });

    // Styles can discover history reads after the pre-pass, inside an asynchronous render. Refresh only
    // the rows that used a refused read, resetting ChatBody's cached streaming CSS after hydration.
    $effect(() => {
        const ref = displayedChat;
        const id = messageId;
        if (!ref) return;
        return untrack(() =>
            onStyleHistoryLoaded(ref, id, () => {
                chatBodyRevision += 1;
            }),
        );
    });

    // The server transform shows a locked (streaming) message raw, and a held one keeps its body: it renders again
    // once the lock ends.
    $effect(() => {
        const now = locked;
        if (wasLocked && !now) {
            untrack(() => {
                chatBodyRevision += 1;
            });
        }
        wasLocked = now;
    });

    // Each mounted row retries in place once per round that includes its message.
    let seenRetryRound = untrack(() => displayTransformRetryRound.version);
    $effect(() => {
        const { version, keys } = displayTransformRetryRound;
        if (seenRetryRound === version) return;
        seenRetryRound = version;
        untrack(() => {
            const ref = displayedChat;
            if (ref && messageId && keys.has(displayTransformMessageKey(ref, messageId))) {
                rerenderMessage(ref, messageId);
                chatBodyRevision += 1;
            }
        });
    });

    /** The chat this message belongs to, captured before any await (a later chat switch cannot redirect a write). */
    function messageTarget(id = messageId): { ref: ChatRef; id: string } | null {
        const ref = displayedChat;
        return ref && id ? { ref: { ...ref }, id } : null;
    }

    function isCurrentMessageTarget(target: { ref: ChatRef; id: string }): boolean {
        const current = messageTarget();
        return (
            current !== null &&
            current.id === target.id &&
            current.ref.chaId === target.ref.chaId &&
            current.ref.chatId === target.ref.chatId
        );
    }

    /** Load the source at the cut before opening it. A copied message ID can also match the branch itself. */
    async function openBranchSource(chatId: string, point: string) {
        const branch = displayedChat;
        if (!branch || !chatId || !point || branch.chatId === chatId) return;
        const { chaId } = branch;
        const source = { chaId, chatId };
        const owner = chatOwnerToken(chaId);
        const version = chatSelectionVersion(chaId);
        const marker = msgDisplay;
        const isCurrent = () => {
            const current = currentChatRef();
            return (
                !popupEditorsDestroyed &&
                marker === msgDisplay &&
                current?.chaId === chaId &&
                current.chatId === branch.chatId &&
                chatOwnerToken(chaId) === owner &&
                chatSelectionVersion(chaId) === version
            );
        };
        if (!isCurrent()) return;
        if (!isActiveChat(source)) {
            alertNormal(language.messageSearch.chatGone);
            return;
        }
        const unavailable = language.chatLoadFailed.replace("{0}", language.chatUnavailable);
        const release = pinChat(source);
        try {
            const held = await ensureChatWindowLoaded(source);
            if (!isCurrent() || !isActiveChat(source)) return;
            if (!held) return alertError(unavailable);
            if (chatWindow(source) && messagePositionOf(source, point) === -1) {
                const loaded = await loadChatWindow(source, { messageId: point }, false, isCurrent);
                if (!isCurrent() || !isActiveChat(source)) return;
                if (!loaded) return alertError(unavailable);
            }
            if (messagePositionOf(source, point) === -1) {
                alertNormal(language.messageSearch.messageGone);
                return;
            }
            changeChatTo(chatId);
            const opened = currentChatRef();
            if (opened?.chaId === chaId && opened.chatId === chatId) foldChatToMessage(point);
        } catch {
            if (isCurrent()) alertError(unavailable);
        } finally {
            release();
        }
    }

    /**
     * The popup editor a stored row's original edit opens by itself, once per edit-mode entry
     * (`shouldAutoPopupMessageEditor`, off with `disableAutoPopupMessageEditor`). Closing the popup writes its
     * text to the draft and saves through `edit()`; a refused write keeps the inline editor open with the draft,
     * and the popup does not open again until edit mode is left. A changed message target (chat or message id), a
     * changed draft, ended edit mode, or a superseded popup session preserves the popup's text. Unmounting keeps
     * an owned popup's current text in the draft and closes only this popup's own session.
     */
    async function openAutoPopupMessageEditor() {
        if (activeAutoPopupMessageSessionId !== null || popUpEditorStore.open) return;
        const target = messageTarget();
        if (!target) return;
        const run = ++autoPopupMessageEditorRun;
        const initialDraft = messageDraft;
        const initialBase = initialDraft?.base;
        const baselineIsCurrent = () => !initialDraft || editedMessage?.data === initialBase;
        const initialValue = draft ?? message;
        const editorIsCurrent = () =>
            !popupEditorsDestroyed &&
            run === autoPopupMessageEditorRun &&
            editMode &&
            messageDraft === initialDraft &&
            (draft ?? message) === initialValue &&
            isCurrentMessageTarget(target);
        const retain = (text: string) => {
            if (initialDraft && initialDraft.text === initialValue) initialDraft.text = text;
        };
        const handle = startPopupEditorSession(initialValue, undefined, undefined, () => locked, {
            canAccept: () => editorIsCurrent() && baselineIsCurrent(),
            hasBaselineChanged: () => !baselineIsCurrent(),
            onUnsaved: (text) => {
                retain(text);
                adoptPopupDraft(initialDraft, handle.draftId);
            },
        });
        const sessionId = handle.id;
        activeAutoPopupMessageSessionId = sessionId;
        validateMessagePopup = () => editorIsCurrent() && (locked || baselineIsCurrent());
        retainPopupMessageDraft = () => {
            const text = popupEditorSessionValue(sessionId);
            if (text !== undefined) retain(text);
        };
        const result = await handle.closed;
        let committed = false;
        try {
            if (
                result.reason !== "accept" ||
                !canApplyPopupEditorResult(result) ||
                !editorIsCurrent() ||
                !baselineIsCurrent() ||
                !isPopupEditorSessionCurrent(sessionId) ||
                locked
            )
                return;

            setOriginalDraft(result.value);
            edit();
            // A refused write keeps the existing message draft buffer open with this exact text.
            committed = true;
        } finally {
            finishPopupEditorSession(result, committed);
            if (activeAutoPopupMessageSessionId === sessionId) {
                activeAutoPopupMessageSessionId = null;
                retainPopupMessageDraft = undefined;
                validateMessagePopup = undefined;
            }
        }
    }

    /**
     * The translation edit's popup, by the same rules as `openAutoPopupMessageEditor`, saving through
     * `saveTranslationEdit()`; a changed translation target preserves it too. After its save no other automatic
     * popup opens until translation edit mode is left.
     */
    async function openAutoPopupTranslationEditor() {
        if (activeAutoPopupTranslationSessionId !== null || popUpEditorStore.open) return;
        const target = editTranslationTarget;
        const rowTarget = messageTarget();
        if (!target || !rowTarget) return;
        const run = ++autoPopupTranslationEditorRun;
        const initialDraft = translationDraft;
        const initialBase = initialDraft?.base;
        const baselineIsCurrent = () =>
            JSON.stringify(target.kind === "cache" ? observedCacheText : editedMessage?.translation) === initialBase;
        const initialValue = editTranslationText;
        const editorIsCurrent = () =>
            !popupEditorsDestroyed &&
            run === autoPopupTranslationEditorRun &&
            translationDraft?.open &&
            translationDraft === initialDraft &&
            editTranslationText === initialValue &&
            editTranslationTarget === target &&
            isCurrentMessageTarget(rowTarget);
        const retain = (text: string) => {
            if (target.kind === "cache" && target.session) {
                if (editorIsCurrent()) target.session.setText(text);
            } else if (initialDraft && initialDraft.text === initialValue) initialDraft.text = text;
        };
        const handle = startPopupEditorSession(initialValue, undefined, undefined, () => translationEditLocked, {
            canAccept: () => editorIsCurrent() && baselineIsCurrent(),
            hasBaselineChanged: () => !baselineIsCurrent(),
            onUnsaved: (text) => {
                retain(text);
                adoptPopupDraft(initialDraft, handle.draftId);
            },
        });
        const sessionId = handle.id;
        activeAutoPopupTranslationSessionId = sessionId;
        validateTranslationPopup = () => editorIsCurrent() && (translationEditLocked || baselineIsCurrent());
        retainPopupTranslationDraft = () => {
            const text = popupEditorSessionValue(sessionId);
            if (text !== undefined) retain(text);
        };
        const result = await handle.closed;
        let committed = false;
        try {
            if (
                result.reason !== "accept" ||
                !canApplyPopupEditorResult(result) ||
                !editorIsCurrent() ||
                !baselineIsCurrent() ||
                !isPopupEditorSessionCurrent(sessionId) ||
                translationEditLocked
            )
                return;
            suppressAutoPopupTranslationEditor = true;
            setTranslationDraft(result.value);
            await saveTranslationEdit();
            // A refused write keeps the existing message draft buffer open with this exact text.
            committed = true;
        } finally {
            finishPopupEditorSession(result, committed);
            if (activeAutoPopupTranslationSessionId === sessionId) {
                activeAutoPopupTranslationSessionId = null;
                retainPopupTranslationDraft = undefined;
                validateTranslationPopup = undefined;
            }
        }
    }

    $effect.pre(() => {
        locked;
        translationEditLocked;
        editedMessage?.data;
        editedMessage?.translation;
        observedCacheText;
        editMode;
        draft;
        message;
        messageDraft;
        displayedChat;
        messageId;
        editTranslationMode;
        editTranslationText;
        editTranslationTarget;
        translationDraft;
        const messageValid = validateMessagePopup?.();
        const translationValid = validateTranslationPopup?.();
        untrack(() => {
            if (messageValid === false && activeAutoPopupMessageSessionId !== null)
                closePopupEditorSession(activeAutoPopupMessageSessionId, "invalidate");
            if (translationValid === false && activeAutoPopupTranslationSessionId !== null)
                closePopupEditorSession(activeAutoPopupTranslationSessionId, "invalidate");
        });
    });

    $effect.pre(() => {
        if (!chatRef || !editorMessageId) return;
        const current = findMessageEditorDraft(chatRef, editorMessageId, "message");
        untrack(() => {
            const next = current?.open ? current : undefined;
            if (messageDraft === next) return;
            // A candidate switch can keep the row mounted. Its popup still belongs to the leaving draft.
            retainPopupMessageDraft?.();
            if (activeAutoPopupMessageSessionId !== null) {
                closePopupEditorSession(activeAutoPopupMessageSessionId, "invalidate");
                activeAutoPopupMessageSessionId = null;
                retainPopupMessageDraft = undefined;
            }
            if (messageDraft?.open && !next) onCloseInlineEditor?.();
            messageDraft = next;
        });
    });

    $effect(() => {
        if (!editMode) {
            autoPopupMessageEditorAttempted = false;
            autoPopupMessageEditorRun += 1;
            if (activeAutoPopupMessageSessionId !== null) {
                closePopupEditorSession(activeAutoPopupMessageSessionId, "invalidate");
                activeAutoPopupMessageSessionId = null;
            }
            return;
        }
        if (autoPopupMessageEditor) {
            untrack(() => {
                if (autoPopupMessageEditorAttempted) return;
                autoPopupMessageEditorAttempted = true;
                void openAutoPopupMessageEditor();
            });
        }
    });

    $effect(() => {
        if (!editTranslationMode) {
            const target = editTranslationTarget;
            if (target?.kind === "cache" && target.reply !== editorReply) {
                // Equal-text candidates can switch without remounting this row. Keep the leaving popup's text.
                untrack(() => retainPopupTranslationDraft?.());
                target.session?.release();
                translationDraft = undefined;
                editTranslationTarget = null;
            }
            autoPopupTranslationEditorAttempted = false;
            autoPopupTranslationEditorRun += 1;
            suppressAutoPopupTranslationEditor = false;
            if (activeAutoPopupTranslationSessionId !== null) {
                closePopupEditorSession(activeAutoPopupTranslationSessionId, "invalidate");
                activeAutoPopupTranslationSessionId = null;
            }
            return;
        }
        if (autoPopupTranslationEditor) {
            untrack(() => {
                if (autoPopupTranslationEditorAttempted) return;
                autoPopupTranslationEditorAttempted = true;
                void openAutoPopupTranslationEditor();
            });
        }
    });

    /**
     * Alerts and returns true when a generation locks any of `ids` (checked when the write is made:
     * a continue may have started while a dialog was open, and the button state alone is stale).
     */
    function refuseLocked(ref: ChatRef, ids: readonly string[]): boolean {
        if (ids.some((id) => isMessageLocked(ref, id))) {
            alertError(language.chatGenerating);
            return true;
        }
        return false;
    }

    /** Both switches patch only this held message, including when another row is streaming. */
    async function toggleDisabled(mode: "message" | "allBefore") {
        const target = messageTarget();
        if (!target) return;
        const { ref, id } = target;
        const owner = chatOwnerToken(ref.chaId);
        const release = pinChat(ref);
        try {
            await sleep(1);
            if (chatOwnerToken(ref.chaId) !== owner || !isActiveChat(ref) || !isCurrentMessageTarget(target)) return;
            const current = findChat(ref)?.message[messagePositionOf(ref, id)];
            if (!current || refuseLocked(ref, [id])) return;
            patchMessage(ref, id, {
                disabled:
                    mode === "message" ? !current.disabled : current.disabled === "allBefore" ? false : "allBefore",
            });
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        } finally {
            release();
        }
    }

    type MessageRemovalChoice = "cancel" | "one" | "suffix";

    /**
     * Pins the chat and captures its suffix before asking. Only a window missing newer rows needs
     * hydration. Messages appended during a dialog survive.
     */
    async function removeFromMessage(target: { ref: ChatRef; id: string }, chooseSuffix: boolean, immediate = false) {
        const owner = chatOwnerToken(target.ref.chaId);
        const release = pinChat(target.ref);
        const current = () =>
            !popupEditorsDestroyed && chatOwnerToken(target.ref.chaId) === owner && isCurrentMessageTarget(target);
        try {
            if (chooseSuffix && chatWindow(target.ref)?.hasNewer) {
                const loaded = await ensureFullChatLoaded(target.ref);
                if (!current()) return;
                if (!loaded) throw new Error(language.error);
            }
            const messages = findChat(target.ref)?.message ?? [];
            const index = messages.findIndex((entry) => entry.chatId === target.id);
            if (index === -1) return;
            const suffixIds = chooseSuffix ? messages.slice(index).map((entry) => entry.chatId) : [];
            let choice: MessageRemovalChoice = immediate ? "suffix" : "one";
            if (!immediate) {
                if (settings.ui.askRemoval && !(await alertConfirm(language.removeChat))) return;
                if (chooseSuffix) {
                    const answer = await alertSelect(
                        [language.cancel, language.removeMessageOnly, language.removeMessageSuffix],
                        language.removeMessageChoice,
                    );
                    choice = answer === "1" ? "one" : answer === "2" ? "suffix" : "cancel";
                }
            }
            if (choice === "cancel") return;
            const ids = choice === "suffix" ? suffixIds : [target.id];
            const canRemove = () => {
                if (!current() || messagePositionOf(target.ref, target.id) < 0 || refuseLocked(target.ref, ids))
                    return false;
                if (!locked && !isChatBusy(target.ref)) return true;
                alertError(language.chatGenerating);
                return false;
            };
            if (!canRemove()) return;
            const window = chatWindow(target.ref);
            const rows = findChat(target.ref)?.message;
            // An empty held tail has no row to scroll from or use as the next send's anchor.
            // Before removing every held row, page in the preceding rows at the same revision.
            if (window?.hasOlder && !window.hasNewer && rows?.[0]?.chatId === target.id && rows.length <= ids.length) {
                const loaded = await loadChatWindow(target.ref, { beforeIndex: window.startIndex }, true, current);
                if (!canRemove()) return;
                if (!loaded || messagePositionOf(target.ref, target.id) === 0 || chatWindow(target.ref)?.hasNewer)
                    throw new Error(language.chatUnavailable);
            }
            removeMessages(target.ref, ids);
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        } finally {
            release();
        }
    }

    async function rm(e: MouseEvent, rec?: boolean) {
        const target = messageTarget();
        if (!target || locked) return;
        return removeFromMessage(target, e.shiftKey || !!(settings.ui.instantRemove || rec), e.shiftKey);
    }

    /** A generation can lock the message after editing began. A refused save leaves its draft open. */
    function edit() {
        const target = messageTarget(editorMessageId);
        if (
            target &&
            (findMessageEditorDraft(target.ref, target.id, "message") !== messageDraft ||
                refuseLocked(target.ref, [target.id]))
        ) {
            return;
        }
        if (target) {
            const expectation: TextEditExpectation | undefined =
                messageChangedElsewhere && editedMessage
                    ? {
                          expectBaseLength: editedMessage.data.length,
                          expectBaseHash: textHash(editedMessage.data),
                          expectCandidateId: editedMessage.candidates?.[editedMessage.selected ?? 0]?.id ?? null,
                      }
                    : messageDraft?.textExpectation;
            setMessageText(target.ref, target.id, draft ?? message, expectation);
        }
        message = draft ?? message;
        if (target) closeMessageEditorDraft(target.ref, target.id, "message", messageDraft);
        messageDraft = undefined;
        onCloseInlineEditor?.();
    }

    function startOriginalEdit() {
        if (originalEditControlDisabled) return;
        const target = messageTarget(editorMessageId);
        const initial = { text: message, base: message };
        messageDraft = target
            ? openMessageEditorDraft(target.ref, target.id, "message", initial)
            : (messageDraft ?? { ...initial, open: true });
        messageDraft.open = true;
        onOpenInlineEditor?.(!autoPopupMessageEditor);
    }

    function setOriginalDraft(value: string | null) {
        if (messageDraft) messageDraft.text = value ?? "";
    }

    function cancelOriginalEdit() {
        const target = messageTarget(editorMessageId);
        if (messageDraft) messageDraft.open = false;
        const discard = !!bookmarkMessageId || draft === (editedMessage?.data ?? message);
        if (target && discard) closeMessageEditorDraft(target.ref, target.id, "message", messageDraft);
        if (target || discard) messageDraft = undefined;
        onCloseInlineEditor?.();
    }

    // Lua forms, interactive controls and closed pictures keep body clicks from opening the message editor.
    function isInteractiveBodyTarget(target: EventTarget | null) {
        const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
        const interactive = element?.closest(
            'form[risu-form], [risu-btn], [risu-trigger], input, textarea, select, button, label, a, [contenteditable]:not([contenteditable="false" i])',
        );
        return (!!interactive && !!bodyRoot?.contains(interactive)) || closedMediaAt(target).size > 0;
    }

    function toggleOriginalEdit() {
        if (originalEditControlDisabled) return;

        if (editMode) {
            edit();
        } else {
            startOriginalEdit();
        }
    }

    function toggleTranslation() {
        if (translationToggleDisabled) return;
        if (storedPath) {
            toggleStoredTranslation();
            return;
        }
        explicitTranslation = true;
        translated = !translated;
        translationPressed = translated;
        retranslateKey = null;
    }

    /**
     * The stored path's toggle: hides the translation when it is on; otherwise shows it, and asks the
     * server for one when the message has no fresh translation and none is being requested.
     */
    function toggleStoredTranslation() {
        const ref = displayedChat;
        const id = messageId;
        if (!ref || !id) return;
        if (translationViewOn) {
            setStoredTranslationChoice(ref, id, false);
            return;
        }
        setStoredTranslationChoice(ref, id, true);
        if (storedFresh === null && !storedPending) {
            if (isMessageLocked(ref, id)) {
                alertError(language.chatGenerating);
                return;
            }
            void requestStoredTranslation(ref, id, { force: false });
        }
    }

    async function requestRetranslation() {
        if (retranslationDisabled) return;
        if (!storedPath) {
            if (retranslate) return;
            const key = llmTranslationCacheKey(msgDisplay);
            const source = llmTranslationCacheKey(message);
            const { entry } = shownTranslation;
            if (!(await alertConfirm(language.retranslateConfirm))) return;
            // The row can show another text by now, whose translation the question was not about.
            if (popupEditorsDestroyed || storedPath || key !== llmTranslationCacheKey(msgDisplay)) return;
            // Nor was it about a correction from another tab that the row has rendered meanwhile.
            shownTranslation.entry = entry;
            explicitTranslation = true;
            retranslateKey = key;
            retranslateSource = source;
            return;
        }
        // The message and its chat's owner as the click found them. During the dialog the row can move to
        // another chat or be destroyed, and the character can be recreated under the same id.
        const ref = displayedChat ? { ...displayedChat } : null;
        const id = messageId;
        if (!ref || !id || isStoredTranslationPending(ref, id)) return;
        const owner = chatOwnerToken(ref.chaId);
        // The question is about this translation, not about a hand edit that arrives while it is open.
        const replaces = translationTextHash(heldMessage(ref, id) ?? {});
        if (!(await alertConfirm(language.retranslateConfirm))) return;
        if (popupEditorsDestroyed || chatOwnerToken(ref.chaId) !== owner) return;
        if (!heldMessage(ref, id)) return;
        if (isMessageLocked(ref, id)) {
            alertError(language.chatGenerating);
            return;
        }
        setStoredTranslationChoice(ref, id, true);
        void requestStoredTranslation(ref, id, { force: true, replaces });
    }

    /** The status line's Retry: the failed request again, as forced as it was, with the translation shown. */
    function retryStoredTranslation() {
        const ref = displayedChat;
        const id = messageId;
        const failed = translationStatus;
        if (translationViewControlsDisabled || !storedPath || !ref || !id || failed?.kind !== "failed") return;
        if (isMessageLocked(ref, id)) {
            alertError(language.chatGenerating);
            return;
        }
        setStoredTranslationChoice(ref, id, true);
        void requestStoredTranslation(ref, id, { force: failed.force });
    }

    /** The partial editor's open stored-translation edits, by the key its context handed out. */
    const storedPartialEdits = new Map<string, StoredTranslationEdit>();
    let storedPartialEditSeq = 0;
    /** The cached translation that the partial editor has open. */
    let cachedPartialEdit: LLMCacheEntry | null = null;

    /**
     * Writes the partial editor's translation edit: a stored edit through its captured session, a
     * rendered one to its cache key. False (the editor keeps the draft) when it was not taken.
     */
    async function savePartialTranslation(newData: string, key: string): Promise<boolean> {
        const edit = storedPartialEdits.get(key);
        if (edit) {
            if (!saveStoredTranslationEdit(edit, newData)) {
                return false;
            }
            storedPartialEdits.delete(key);
            return true;
        }
        if (key.startsWith("stored:")) {
            alertError(language.translationEditStale);
            return false;
        }
        const target = messageTarget(editorMessageId);
        if (target && refuseLocked(target.ref, [target.id])) return false;
        const stored = await readLLMCacheEntry(key);
        if (cachedPartialEdit?.key === key && stored !== null && stored !== cachedPartialEdit.value) {
            // Another tab has corrected it: the save would put the old text back around the edit.
            alertError(language.translationEditStale);
            chatBodyRevision += 1;
            return false;
        }
        await updateTranslationCache(key, newData);
        return true;
    }

    async function handlePartialEditSave(
        e: CustomEvent<{
            newData: string;
            target: "original" | "translation";
            translationKey?: string;
            textExpectation?: TextEditExpectation;
        }>,
    ) {
        if (idx < 0) return;

        if (e.detail.target === "translation") {
            if (!e.detail.translationKey) return;

            await savePartialTranslation(e.detail.newData, e.detail.translationKey);
            return;
        }

        const target = messageTarget(editorMessageId);
        if (target && refuseLocked(target.ref, [target.id])) {
            e.preventDefault();
            return;
        }
        message = e.detail.newData;
        if (target) {
            setMessageText(target.ref, target.id, e.detail.newData, e.detail.textExpectation);
        }
    }

    async function updateTranslationCache(key: string, data: string) {
        await writeLLMCacheEntry(key, data);
        // The row renders again now: a retranslation it cuts off must not start over and replace the edit.
        retranslateKey = null;
        chatBodyRevision += 1;
    }

    async function getTranslationPartialEditContext() {
        if (storedPath) {
            // The stored translation as shown; its edit session is captured now (the chat, the
            // message, the source hash, and the translation), so the save lands on what was edited.
            const edit =
                storedShown && !storedPending && displayedChat && messageId
                    ? beginStoredTranslationEdit(displayedChat, messageId)
                    : null;
            if (!edit) {
                return null;
            }
            const key = `stored:${++storedPartialEditSeq}`;
            storedPartialEdits.clear();
            storedPartialEdits.set(key, edit);
            return {
                key,
                data: edit.base.text,
                draftKey: JSON.stringify(["stored", edit.sourceHash, edit.base.targetLanguage, edit.base.presetId]),
            };
        }
        if (!translated || settings.memoryTranslateMedia.translatorType !== "llm") {
            return null;
        }

        const key = await getTranslationCacheKey();
        if (!key) {
            return null;
        }
        const data = await readLLMCacheEntry(key);
        if (data === null) {
            return null;
        }

        cachedPartialEdit = { key, value: data };
        return { key, data };
    }

    function getCbsCondition(): CbsConditions {
        // Chats remounts on role changes. Paging can replace the chat's message array without changing this row.
        return { firstmsg: firstMessage ?? false, chatRole: role ?? rowMessage?.role ?? null };
    }

    /**
     * The full `LLMTranslateCache` key of this message's translation as it is translated now. The
     * editors keep it and write back to it, so an edit lands on the entry it was read from.
     */
    async function getTranslationCacheKey(): Promise<string | null> {
        const transform = captureTransform(idx, {
            chatRef: displayedChat,
            message:
                messageId && absoluteChatIndex !== undefined ? { messageId, chatIndex: absoluteChatIndex } : undefined,
        });
        if (settings.memoryTranslateMedia.translateBeforeHTMLFormatting) {
            return llmTranslationCacheKey(msgDisplay);
        }
        translationKeyController ??= new AbortController();
        const signal = translationKeyController.signal;
        try {
            const source = !settings.memoryTranslateMedia.legacyTranslation
                ? await ParseMarkdown(msgDisplay, character, "pretranslate", idx, getCbsCondition(), transform, signal)
                : await ParseMarkdown(msgDisplay, character, "notrim", idx, getCbsCondition(), transform, signal);
            if (signal.aborted) return null;
            return llmTranslationCacheKey(source);
        } catch (error) {
            if (signal.aborted) return null;
            throw error;
        }
    }

    async function loadTranslationForEdit() {
        if (translationEditControlDisabled || editTranslationMode) return;

        if (storedPath) {
            // Only a fresh stored translation is edited (the button is off without one).
            const edit = displayedChat && messageId ? beginStoredTranslationEdit(displayedChat, messageId) : null;
            if (!edit) return;
            translationDraft = openMessageEditorDraft(edit.ref, edit.messageId, "translation", {
                text: edit.base.text,
                base: JSON.stringify(edit.base),
                translation: edit,
            });
            editTranslationTarget = { kind: "stored", edit };
            onOpenInlineEditor?.(!autoPopupTranslationEditor);
            return;
        }

        loadingTranslationEdit = true;
        const ref = displayedChat;
        const id = editorMessageId;
        const reply = editorReply;
        try {
            const key = await getTranslationCacheKey();
            if (!key) return;
            const cached = await readLLMCacheEntry(key);
            if (
                popupEditorsDestroyed ||
                ref?.chaId !== displayedChat?.chaId ||
                ref?.chatId !== displayedChat?.chatId ||
                id !== editorMessageId ||
                reply !== editorReply
            ) {
                return;
            }
            const session = ref ? openCachedTranslationDraft(ref, id, key, reply, cached) : undefined;
            translationDraft = session?.draft ?? { text: cached ?? "", base: JSON.stringify(cached), open: true };
            observedCacheText = cached;
            editTranslationTarget = { kind: "cache", key, reply, session };
            suppressAutoPopupTranslationEditor = translationChangedElsewhere;
            onOpenInlineEditor?.(!autoPopupTranslationEditor);
        } catch (error) {
            editTranslationTarget = null;
            throw error;
        } finally {
            loadingTranslationEdit = false;
        }
    }

    /** Closes the translation editor without writing. */
    function cancelTranslationEdit() {
        const edit = translationDraft?.translation;
        if (edit) closeMessageEditorDraft(edit.ref, edit.messageId, "translation", translationDraft);
        const target = editTranslationTarget;
        if (target?.kind === "cache") target.session?.close();
        translationDraft = undefined;
        editTranslationTarget = null;
        onCloseInlineEditor?.();
    }

    function setTranslationDraft(value: string) {
        if (editTranslationTarget?.kind === "cache" && editTranslationTarget.session) {
            editTranslationTarget.session.setText(value);
        } else if (translationDraft) {
            translationDraft.text = value;
        }
    }

    async function saveTranslationEdit() {
        const target = editTranslationTarget;
        const draft = translationDraft;
        if (!target || !draft || !editTranslationMode || draft.saving) return;

        if (target.kind === "stored") {
            // A refused write keeps the editor open with the draft. When the outside-change banner
            // is already shown, saving acknowledges that observed translation while still fencing
            // against any further concurrent edit.
            const expected = translationChangedElsewhere ? (editedMessage?.translation ?? null) : target.edit.base;
            if (!saveStoredTranslationEdit(target.edit, editTranslationText, { expectTranslation: expected })) return;
        } else {
            const text = editTranslationText;
            draft.saving = true;
            try {
                const cached = await readLLMCacheEntry(target.key);
                if (
                    popupEditorsDestroyed ||
                    !editTranslationMode ||
                    target !== editTranslationTarget ||
                    text !== editTranslationText
                ) {
                    return;
                }
                if (cached !== observedCacheText) {
                    observedCacheText = cached;
                    if (translationChangedElsewhere) return;
                }
                await updateTranslationCache(target.key, text);
                if (target !== editTranslationTarget || text !== editTranslationText) return;
            } finally {
                draft.saving = false;
            }
        }
        cancelTranslationEdit();
    }

    type DisplaySource = "display" | "bilingual" | "copy";
    type RenderSource = Exclude<DisplaySource, "copy">;
    const prePassRuns = { display: 0, bilingual: 0, copy: 0 };
    const displayPrePassWaits: Partial<Record<RenderSource, { settled: Promise<void>; resolve: () => void }>> = {};
    // Readiness is committed only with the text it belongs to, never reset while its next pre-pass is pending.
    let displayCbsReadiness = $state({ display: false, bilingual: true });
    type DisplayPrePassResult = { text: string; ready: boolean; current: () => boolean };
    let historyAdmission: { scope: string; stamp: string; flight: Promise<void> | null } | undefined;

    // On the stored path the stored translation goes through the normal display path in place of the text.
    let displayMessage = $derived(
        isOptimizedStreamingMessage ? rawStreamingText : storedShown && storedFresh ? storedFresh.text : message,
    );

    // A page can shift the held offset without changing what {{chatindex}} should display.
    const displayIndex = $derived.by(() => {
        if (idx < 0) return undefined;
        const ref = displayedChat;
        if (!ref || !messageId) return absoluteChatIndex ?? (chatCoordinates(ref)?.startIndex ?? 0) + idx;
        const position = messagePositionOf(ref, messageId);
        return position < 0 ? undefined : (chatCoordinates(ref)?.startIndex ?? 0) + position;
    });
    const partialHistory = $derived(!!chatCoordinates(displayedChat)?.partial);

    /** Use the live local offset at evaluation time. The parser tracks total length only for macros that read it. */
    function displayParseArg(includeCoordinates: boolean): ClientCbsParseArg {
        const ref = displayedChat;
        return {
            chara: untrack(() => name),
            chatRef: ref,
            chatID: untrack(() =>
                includeCoordinates && idx >= 0 && ref && messageId ? messagePositionOf(ref, messageId) : idx,
            ),
            absoluteChatIndex: includeCoordinates ? displayIndex : undefined,
            rmVar: true,
            visualize: true,
            cbsConditions: getCbsCondition(),
        };
    }

    // Paging may change whether the same text needs history. Track that decision separately so an
    // unchanged answer leaves the row alone unless the parser's own inputs change.
    function displayAdmission(text: string) {
        if (isCbsPlainText(text)) return "plain";
        return partialHistory && !isDisplayCbsHistoryFree(text, displayParseArg(true)) ? "history" : "ready";
    }
    const textAdmission = $derived(displayAdmission(displayMessage));
    const bilingualAdmission = $derived(displayAdmission(storedBilingual?.source ?? ""));

    /**
     * Pre-pass for displayed text, the stored bilingual source and raw-stream copy. Complete chats, plain
     * text and proven history-free text evaluate at once, preserving synchronous Svelte dependencies.
     * Otherwise it awaits `ensureFullChatLoaded`; display callers keep their previous output while loading.
     * Message id, text, chat and owner lifetime fence the result. After the await, the local offset is
     * resolved again by message id and completeness is checked again. A refused or incomplete load falls
     * back to held rows, with a retry only after the chat's work state or window changes and it is idle,
     * never for each streamed chunk.
     */
    function displayPrePass(
        text: string,
        source: DisplaySource = "display",
    ): DisplayPrePassResult | undefined | Promise<DisplayPrePassResult | undefined> {
        const run = ++prePassRuns[source];
        const mode =
            source === "display" ? textAdmission : source === "bilingual" ? bilingualAdmission : displayAdmission(text);
        const plain = mode === "plain";
        const ref = displayedChat;
        const id = messageId;
        const rowText = message;
        const displayedText = displayMessage;
        const owner = ref ? chatOwnerToken(ref.chaId) : null;
        const current = () =>
            !popupEditorsDestroyed &&
            prePassRuns[source] === run &&
            messageId === id &&
            message === rowText &&
            displayMessage === displayedText &&
            (source !== "bilingual" || storedBilingual?.source === text) &&
            (source !== "copy" || rawStreamingText === text) &&
            displayedChat?.chaId === ref?.chaId &&
            displayedChat?.chatId === ref?.chatId &&
            (!ref || chatOwnerToken(ref.chaId) === owner);
        const admitted = mode !== "history";
        const evaluate = (afterLoad = false) => {
            if (!current()) return undefined;
            const latest = displayParseArg(!plain);
            // A page replacement can remove this row while full hydration is waiting.
            if (afterLoad && ref && id && idx >= 0 && latest.chatID === -1) return undefined;
            const parse = (part: string) => risuChatParserForDisplay(part, latest);
            let parsed: string;
            if (streaming) {
                parsed = (streamingPrePass ??= new StreamingPrePass()).render(
                    text,
                    parse,
                    streaming,
                    JSON.stringify([
                        id,
                        latest.chatID,
                        latest.absoluteChatIndex,
                        plain ? undefined : partialHistory,
                        latest.chara,
                        source,
                    ]),
                );
            } else {
                // What the pre-pass returns when disabled; a later stream starts from fresh state.
                streamingPrePass = undefined;
                parsed = parse(text);
            }
            return { text: parsed, ready: admitted || !partialHistory, current };
        };
        if (admitted || !ref) return evaluate();

        const scope = JSON.stringify([ref.chaId, ref.chatId, owner]);
        const admissionState = () => {
            const busy = chatHasUnackedWork(ref) || isChatGenerating(ref);
            const window = chatWindow(ref);
            return {
                busy,
                stamp: JSON.stringify([
                    chatInstallVersion(ref),
                    busy,
                    window?.startIndex,
                    window?.totalMessages,
                    window?.hasOlder,
                    window?.hasNewer,
                ]),
            };
        };
        const { busy, stamp } = admissionState();
        // A refused load is retried on a settled-state/window change, never for each text chunk.
        if (
            !historyAdmission ||
            historyAdmission.scope !== scope ||
            (!historyAdmission.flight && !busy && historyAdmission.stamp !== stamp)
        ) {
            const admission = { scope, stamp, flight: null as Promise<void> | null };
            historyAdmission = admission;
            admission.flight = ensureFullChatLoaded(ref)
                .then(
                    () => {},
                    () => {},
                )
                .finally(() => {
                    admission.flight = null;
                });
        }
        const flight = historyAdmission.flight;
        if (!flight) return evaluate();
        return flight.then(() => {
            if (!current()) return undefined;
            const settled = admissionState();
            if (partialHistory && !settled.busy && historyAdmission?.stamp !== settled.stamp) {
                return displayPrePass(text, source);
            }
            // Re-read completeness and local position at evaluation. If a stream/write or a new
            // page kept the chat partial, display the available answer and retry when it settles.
            return evaluate(true);
        });
    }

    /** This row's entry in display transform recovery. */
    const shownOwner = {};
    let shownTarget: { ref: ChatRef; id: string } | null = null;
    function publishDisplaySource() {
        untrack(() => {
            const target = messageTarget();
            if (shownTarget) releaseDisplayTransformSource(shownTarget.ref, shownTarget.id, shownOwner);
            shownTarget = target;
            if (target)
                showDisplayTransformSource(target.ref, target.id, shownOwner, {
                    display: msgDisplay,
                    bilingual: bilingualDisplay?.source,
                });
        });
    }

    function clearDisplayPrePass(source: RenderSource) {
        displayPrePassWaits[source]?.resolve();
        delete displayPrePassWaits[source];
    }

    function applyDisplayPrePass(
        source: RenderSource,
        result: ReturnType<typeof displayPrePass>,
        apply: (value: DisplayPrePassResult | undefined) => void,
    ) {
        // Render waiters can move on as soon as another run supersedes this one, even if its load is still pending.
        clearDisplayPrePass(source);
        if (!(result instanceof Promise)) {
            apply(result);
            return;
        }
        let resolve: () => void;
        const settled = new Promise<void>((done) => {
            resolve = done;
        });
        const wait = { settled, resolve };
        displayPrePassWaits[source] = wait;
        const done = () => {
            if (displayPrePassWaits[source] === wait) clearDisplayPrePass(source);
        };
        void result.then(apply).then(done, done);
    }

    /** Stored bilingual sources also pass admission during strong streaming. */
    function updateBilingualDisplay() {
        const stored = storedBilingual;
        if (!stored) {
            ++prePassRuns.bilingual;
            clearDisplayPrePass("bilingual");
            bilingualDisplay = null;
            displayCbsReadiness.bilingual = true;
            publishDisplaySource();
            return;
        }
        const apply = (result: DisplayPrePassResult | undefined) => {
            if (!result?.current()) return;
            bilingualDisplay = { source: result.text, options: stored.options };
            displayCbsReadiness.bilingual = result.ready;
            publishDisplaySource();
        };
        applyDisplayPrePass("bilingual", displayPrePass(stored.source, "bilingual"), apply);
    }

    function displaya(text: string) {
        const apply = (result: DisplayPrePassResult | undefined) => {
            if (!result?.current()) return;
            msgDisplay = result.text;
            displayCbsReadiness.display = result.ready;
            publishDisplaySource();
        };
        // Retain the previous rendered value while the first full read is in flight.
        applyDisplayPrePass("display", displayPrePass(text), apply);
        updateBilingualDisplay();
    }

    const setStatusMessage = (message: string, timeout: number = 0) => {
        statusMessage = message;
        if (timeout === 0) return;
        setTimeout(() => {
            statusMessage = "";
        }, timeout);
    };

    let blankMessage = $derived(
        ((message === "{{none}}" || message === "{{blank}}" || message === "") && idx === -1) || isComment,
    );
    const bubble = $derived(!blankMessage && (settings.ui.theme === "mobilechat" || settings.ui.theme === "cardboard"));
    const surface = $derived(
        messageSurface(bubble ? "bubble" : bookmarkMessageId ? "bookmarks" : "transcript", $CustomCSSStore),
    );
    let renderRawStreaming = $derived(isOptimizedStreamingMessage && streamingOptimizationMode === "strong");

    function updateDisplayedMessage() {
        if (renderRawStreaming) {
            ++prePassRuns.display;
            clearDisplayPrePass("display");
            // A shown stored translation still renders while the text streams (a Continue): its
            // bilingual settings stay current.
            updateBilingualDisplay();
            return;
        }
        displaya(displayMessage);
    }

    // A GUI reset also clears the row counters. Keep both values for the outgoing chat until Chats retires
    // its rows. Only GUI resets rerun the pre-pass, while a row counter replaces just the body.
    let guiReload = $state(0);
    let chatReloadPointer = $state(0);
    $effect.pre(() => {
        const gui = $ReloadGUIPointer;
        const row = chatRowReload(reloadChatKey(messageId, idx));
        const ref = displayedChat;
        const selected = untrack(currentChatRef);
        if (ref && (ref.chaId !== selected?.chaId || ref.chatId !== selected?.chatId)) return;
        guiReload = gui;
        chatReloadPointer = gui + row;
    });

    $effect.pre(() => {
        void guiReload;
        updateDisplayedMessage();
    });

    onMount(trackMessageSelection);

    onDestroy(() => {
        clearSettledRender();
        resetTranslationKeyController();
        if (shownTarget) releaseDisplayTransformSource(shownTarget.ref, shownTarget.id, shownOwner);
        retainPopupMessageDraft?.();
        retainPopupTranslationDraft?.();
        if (editTranslationTarget?.kind === "cache" && editTranslationTarget.session) {
            // The manually expanded textarea hands its value back during this same teardown.
            queueMicrotask(editTranslationTarget.session.release);
        }
        popupEditorsDestroyed = true;
        clearDisplayPrePass("display");
        clearDisplayPrePass("bilingual");
        if (activeAutoPopupMessageSessionId !== null) {
            closePopupEditorSession(activeAutoPopupMessageSessionId, "unmount");
            activeAutoPopupMessageSessionId = null;
        }
        if (activeAutoPopupTranslationSessionId !== null) {
            closePopupEditorSession(activeAutoPopupTranslationSessionId, "unmount");
            activeAutoPopupTranslationSessionId = null;
        }
    });

    function RenderGUIHtml(html: string) {
        try {
            const template = html ?? "";
            const guiStyles = new Set(guiHtmlStyles(template));
            const finished = risuChatParser(template, { cbsConditions: getCbsCondition(), guiStyles });
            return drawnGuiHtml(finished, guiStyles);
        } catch (error) {
            const placeholder = document.createElement("div");
            return placeholder;
        }
    }

    async function handleButtonTriggerWithin(event: UIEvent) {
        const ref = displayedChat;
        if (!ref) return;
        const currentChar = characterList().find((entry) => entry?.chaId === ref.chaId);
        if (!currentChar || currentChar.type === "group") return;

        const target = event.target as HTMLElement;
        const origin = target.closest("[risu-trigger], [risu-btn]");
        if (!origin) {
            return;
        }

        const triggerName = origin.getAttribute("risu-trigger");
        const triggerId = origin.getAttribute("risu-id");
        const btnEvent = origin.getAttribute("risu-btn");

        // The server runs manual triggers and Lua buttons; their changes arrive as the server's
        // records.
        if (triggerName) {
            // `{{trigger_id}}` reads the id as the browser path left it: set once the job exists,
            // cleared 100 ms after it ends.
            const owner = {};
            try {
                const outcome = await runServerManualTrigger(currentChar, triggerName, ref, {
                    triggerId: triggerId || undefined,
                    onStart: () => {
                        serverTriggerIdOwner = owner;
                        CurrentTriggerIdStore.set(triggerId || null);
                    },
                });
                if (outcome === "started" || outcome === "replayed") {
                    ReloadChatPointer.update((v) => {
                        v[reloadChatKey(messageId, idx)] = (v[reloadChatKey(messageId, idx)] ?? 0) + 1;
                        return v;
                    });
                }
            } finally {
                if (triggerId && serverTriggerIdOwner === owner) {
                    setTimeout(() => {
                        if (serverTriggerIdOwner === owner) {
                            serverTriggerIdOwner = null;
                            CurrentTriggerIdStore.set(null);
                        }
                    }, 100); // Small delay to allow display mode to complete
                }
            }
            return;
        }
        if (btnEvent) {
            const outcome = await runServerButton(currentChar, btnEvent, ref);
            if (outcome === "started" || outcome === "replayed") {
                ReloadChatPointer.update((v) => {
                    v[reloadChatKey(messageId, idx)] = (v[reloadChatKey(messageId, idx)] ?? 0) + 1;
                    return v;
                });
            }
        }
    }

    /**
     * Submissions never navigate. The chat is captured before any await and must hold the row's
     * message when `messageId` is present. Only string values are sent, with repeated names as arrays,
     * for the server to run Lua `onFormSubmit`. Only a started (or replayed) job remounts the row, so a refused
     * submit keeps the typed values.
     */
    async function handleFormTriggerWithin(event: SubmitEvent) {
        event.preventDefault();

        const form = event.target;
        if (!(form instanceof HTMLFormElement)) {
            return;
        }
        const key = form.getAttribute("risu-form");
        if (!key) {
            return;
        }
        const ref = displayedChat;
        if (!ref) return;
        const currentChar = characterList().find((entry) => entry?.chaId === ref.chaId);
        if (!currentChar || currentChar.type === "group") return;
        if (messageId !== undefined && !findChat(ref)?.message.some((entry) => entry.chatId === messageId)) {
            return;
        }

        let formData: FormData;
        try {
            formData = new FormData(form, event.submitter ?? undefined);
        } catch {
            formData = new FormData(form);
        }
        const values: Record<string, string | string[]> = Object.create(null);
        for (const [name, value] of formData) {
            if (typeof value !== "string") {
                continue;
            }
            if (Object.hasOwn(values, name)) {
                const previous = values[name];
                if (Array.isArray(previous)) {
                    previous.push(value);
                } else {
                    values[name] = [previous, value];
                }
            } else {
                values[name] = value;
            }
        }

        const reloadKey = reloadChatKey(messageId, idx);
        const { outcome } = await runServerJob(ref, {
            kind: "command",
            command: { type: "form", key, values },
            label: "button",
        });
        if (outcome === "started" || outcome === "replayed") {
            ReloadChatPointer.update((v) => {
                v[reloadKey] = (v[reloadKey] ?? 0) + 1;
                return v;
            });
        }
    }

    let isBookmarked = $derived(
        messageId !== undefined &&
            !!displayedChat &&
            (findChat(displayedChat)?.bookmarks?.includes(messageId) ?? false),
    );

    async function toggleBookmark() {
        const target = messageTarget();
        let chat = target ? findChat(target.ref) : undefined;
        const current = chat?.message.find((entry) => entry.chatId === target?.id);
        if (!target || !chat || !current) return;

        const bookmarkedId = target.id;
        const currentName = chat.bookmarkNames?.[bookmarkedId];
        if (currentName && chat.bookmarks?.includes(bookmarkedId)) {
            const release = pinChat(target.ref);
            try {
                if (!(await alertConfirm(language.bookmarkRemoveConfirm(currentName)))) return;
            } finally {
                release();
            }
            // The chat can have gone to the trash, or the bookmark been removed, while the question was open.
            chat = findChat(target.ref);
            if (!isActiveChat(target.ref) || !chat?.bookmarks?.includes(bookmarkedId)) return;
        }
        if (chat.bookmarks?.includes(bookmarkedId)) {
            // Only this bookmark and its name are sent, so those another tab changed meanwhile stay.
            patchChatList(target.ref, "bookmarks", [], [bookmarkedId]);
            mergeChatMeta(target.ref, "bookmarkNames", {}, [bookmarkedId]);
            return;
        }

        const messageContent = current.data;
        const msgSender = current.role === "user" ? getUserName() : name;
        const ownerToken = chatOwnerToken(target.ref.chaId);
        const release = pinChat(target.ref);
        try {
            const newName = await alertInput(
                language.bookmarkAskNameOrDefault,
                [],
                chat.bookmarkNames?.[bookmarkedId] || "",
            );
            if (chatOwnerToken(target.ref.chaId) !== ownerToken) return;
            const live = findChat(target.ref);
            if (!live?.message.some((entry) => entry.chatId === bookmarkedId)) return;

            let bookmarkName = newName;
            if (!bookmarkName?.trim()) {
                let defaultName;

                const blacklist = [
                    "!",
                    "@",
                    "#",
                    "$",
                    "%",
                    "^",
                    "&",
                    "*",
                    "(",
                    ")",
                    "_",
                    "+",
                    "-",
                    "=",
                    "[",
                    "]",
                    "{",
                    "}",
                    "|",
                    ";",
                    ":",
                    '"',
                    "'",
                    ",",
                    ".",
                    "<",
                    ">",
                    "/",
                    "?",
                ];
                let lines = messageContent.split("\n");
                lines = lines.splice(Math.floor(lines.length * 0.5));
                for (const line of lines) {
                    if (line && !blacklist.some((char) => line.startsWith(char))) {
                        defaultName = line.trim().slice(0, 50) + "...";
                        break;
                    }
                }
                if (!defaultName) {
                    defaultName = messageContent.slice(0, 50) + "...";
                }
                bookmarkName = msgSender + "| " + defaultName;
            }
            patchChatList(target.ref, "bookmarks", [bookmarkedId]);
            mergeChatMeta(target.ref, "bookmarkNames", { [bookmarkedId]: bookmarkName });
        } finally {
            release();
        }
    }
</script>

<!--
    The row's action icons, copied from @lucide/svelte 1.65.0 as static markup with the same attributes and classes
    its icon components render: every mounted row shows several, and a component instance per icon is the larger
    part of a row's mount cost.
-->
{#snippet lucideIcon(name: LucideIconName, size: number | string = 24, extraClass?: string)}
    <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class={lucideIconClass(name, extraClass)}
        aria-hidden="true"
    >
        {#if name === "arrow-left"}
            <path d="m12 19-7-7 7-7" /><path d="M19 12H5" />
        {:else if name === "arrow-left-right"}
            <path d="M8 3 4 7l4 4" /><path d="M4 7h16" /><path d="m16 21 4-4-4-4" /><path d="M20 17H4" />
        {:else if name === "arrow-right"}
            <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
        {:else if name === "bookmark"}
            <path
                d="M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"
            />
        {:else if name === "bot"}
            <path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path
                d="M20 14h2"
            /><path d="M15 13v2" /><path d="M9 13v2" />
        {:else if name === "copy"}
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path
                d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"
            />
        {:else if name === "eye"}
            <path
                d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"
            /><circle cx="12" cy="12" r="3" />
        {:else if name === "eye-off"}
            <path
                d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"
            /><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /><path
                d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"
            /><path d="m2 2 20 20" />
        {:else if name === "git-branch"}
            <path d="M15 6a9 9 0 0 0-9 9V3" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" />
        {:else if name === "languages"}
            <path d="m5 8 6 6" /><path d="m4 14 6-6 2-3" /><path d="M2 5h12" /><path d="M7 2h1" /><path
                d="m22 22-5-10-5 10"
            /><path d="M14 18h6" />
        {:else if name === "pencil"}
            <path
                d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
            /><path d="m15 5 4 4" />
        {:else if name === "power-off"}
            <path d="M18.36 6.64A9 9 0 0 1 20.77 15" /><path d="M6.16 6.16a9 9 0 1 0 12.68 12.68" /><path
                d="M12 2v4"
            /><path d="m2 2 20 20" />
        {:else if name === "refresh-ccw"}
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path
                d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"
            /><path d="M16 16h5v5" />
        {:else if name === "rotate-cw"}
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" />
        {:else if name === "scissors"}
            <circle cx="6" cy="6" r="3" /><path d="M8.12 8.12 12 12" /><path d="M20 4 8.12 15.88" /><circle
                cx="6"
                cy="18"
                r="3"
            /><path d="M14.8 14.8 20 20" />
        {:else if name === "split"}
            <path d="M16 3h5v5" /><path d="M8 3H3v5" /><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" /><path
                d="m15 9 6-6"
            />
        {:else if name === "sticky-note"}
            <path
                d="M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"
            /><path d="M15 3v5a1 1 0 0 0 1 1h5" />
        {:else if name === "trash"}
            <path d="M10 11v6" /><path d="M14 11v6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path
                d="M3 6h18"
            /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        {:else if name === "user"}
            <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
        {:else if name === "volume-2"}
            <path
                d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"
            /><path d="M16 9a5 5 0 0 1 0 6" /><path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
        {:else if name === "x"}
            <path d="M18 6 6 18" /><path d="m6 6 12 12" />
        {/if}
    </svg>
{/snippet}

{#snippet memoryReceipt()}
    {@const owner = displayedChat ? findCharacter(displayedChat.chaId) : undefined}
    {#if chatMemoryAlgorithm(displayedChat ? chatEntry(displayedChat) : undefined) === STRUCTURED_MEMORY_ALGORITHM && role === "char" && idx >= 0 && messageId !== undefined && displayedChat && !disabled && owner && chatMemoryEnabled(chatEntry(displayedChat), owner, chatMemorySettings())}
        <MemoryReceiptLine chatRef={displayedChat} {messageId} {idx} {locked} />
    {/if}
{/snippet}

{#snippet cancelEditButton(onclick: () => void)}
    <button
        class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center hover:ring-darkbutton hover:ring-3 hover:text-textcolor"
        {onclick}
    >
        {@render lucideIcon("x", 20)}
        <span class="ml-1">
            {language.cancel}
        </span>
    </button>
{/snippet}

{#snippet genInfo()}
    <div class="flex flex-col items-end">
        {#if messageGenerationInfo?.truncated}
            <div
                class="text-sm p-1 text-draculared border-darkborderc float-end mr-2 my-1 rounded-md flex justify-center items-center"
                title={language.truncatedMessage}
                data-truncated-badge
            >
                {@render lucideIcon("scissors", 20)}
                <span class="ml-1">
                    {language.truncated}
                </span>
            </div>
        {/if}
        {#if messageGenerationInfo?.model && (settings.ui.requestInfoInsideChat || aiLawApplies())}
            <button
                class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1
                    hover:ring-darkbutton hover:ring-3 rounded-md hover:text-textcolor transition-all flex justify-center items-center"
                onclick={() => {
                    const liveMessage =
                        displayedChat && messageId !== undefined ? heldMessage(displayedChat, messageId) : rowMessage;
                    const currentGenerationInfo = liveMessage?.generationInfo ?? messageGenerationInfo;

                    // The dialog keeps its own copy of the message: it may wait behind another dialog.
                    alertRequestData({
                        genInfo: currentGenerationInfo,
                        idx: idx,
                        message: liveMessage ? $state.snapshot(liveMessage) : undefined,
                        chatRef: displayedChat ?? undefined,
                    });
                }}
            >
                {@render lucideIcon("bot", 20)}
                <span class="ml-1">
                    {capitalize(getModelInfo(messageGenerationInfo.model).shortName)}
                </span>
                {#if messageGenerationInfo.usage || messageGenerationInfo.cost}
                    {@const hit = cacheHitRate(messageGenerationInfo.usage)}
                    {@const tone =
                        hit === null
                            ? "text-textcolor2"
                            : hit >= 0.7
                              ? "text-emerald-400"
                              : hit > 0
                                ? "text-amber-400"
                                : "text-rose-400"}
                    <span class="ml-1.5 text-xs tabular-nums opacity-90" data-geninfo-usage-badge>
                        {#if hit !== null}
                            <span class={tone}>{Math.round(hit * 100)}%</span>
                        {/if}
                        {#if messageGenerationInfo.cost}
                            {#if hit !== null}<span class="mx-0.5 text-textcolor2">·</span>{/if}
                            <span>{formatUsd(messageGenerationInfo.cost.totalUsd)}</span>
                        {/if}
                    </span>
                {/if}
            </button>
        {/if}
        {@render memoryReceipt()}
        <!-- An open translation editor keeps its Save and Cancel whatever the settings do meanwhile (it writes to its captured target). -->
        {#if editTranslationMode || (settings.memoryTranslateMedia.translatorType === "llm" && (storedPath ? storedWanted : translated))}
            {#if editTranslationMode}
                {@render cancelEditButton(cancelTranslationEdit)}
            {/if}
            {#if !isOptimizedStreamingMessage && !streaming}
                <button
                    class={"text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center " +
                        (retranslationDisabled
                            ? "opacity-50 cursor-not-allowed"
                            : "hover:ring-darkbutton hover:ring-3 hover:text-textcolor")}
                    disabled={retranslationDisabled}
                    onclick={requestRetranslation}
                >
                    {@render lucideIcon("refresh-ccw", 20)}
                    <span class="ml-1">
                        {language.retranslate}
                    </span>
                </button>
            {/if}
            <button
                class={"text-sm p-1 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center " +
                    (translationEditControlDisabled
                        ? "text-textcolor2 opacity-50 cursor-not-allowed"
                        : editTranslationMode
                          ? "text-blue-400 hover:ring-darkbutton hover:ring-3 hover:text-textcolor"
                          : "text-textcolor2 hover:ring-darkbutton hover:ring-3 hover:text-textcolor")}
                disabled={translationEditControlDisabled}
                onclick={() => {
                    if (editTranslationMode) {
                        saveTranslationEdit();
                    } else {
                        loadTranslationForEdit();
                    }
                }}
            >
                {@render lucideIcon("pencil", 20)}
                <span class="ml-1">
                    {editTranslationMode ? language.editTranslationSave : language.editTranslation}
                </span>
            </button>
        {/if}
    </div>
{/snippet}

<!-- `withSave`: the layout draws no row of buttons, whose pencil saves the open editor elsewhere. -->
{#snippet textBox(withSave = false)}
    {#if editTranslationMode}
        {#if translationChangedElsewhere}
            <div class="text-sm text-textcolor2 mb-2" role="status">{language.translationEditorChangedElsewhere}</div>
        {/if}
        <AutoresizeArea
            bind:value={() => editTranslationText, setTranslationDraft}
            readonly={translationEditLocked}
            retainPopupDraftOnUnmount
            onPopupUnsaved={(draftId) => adoptPopupDraft(translationDraft, draftId)}
            popupEditor
            ariaLabel={language.editTranslation}
            stableHeight={useStableTranslationEditor}
        />
    {/if}
    {#if editMode}
        {@render messageEditorNotice()}
        <div class="flex justify-end">
            {#if withSave}
                <button
                    class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center enabled:hover:ring-darkbutton enabled:hover:ring-3 enabled:hover:text-textcolor disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={originalEditControlDisabled}
                    onclick={toggleOriginalEdit}
                >
                    {@render lucideIcon("pencil", 20)}
                    <span class="ml-1">
                        {language.partialEdit.save}
                    </span>
                </button>
            {/if}
            {@render cancelEditButton(cancelOriginalEdit)}
        </div>
        {#each messageDraft ? [messageDraft] : [] as original (original)}
            <AutoresizeArea
                bind:value={
                    () => original.text,
                    (text) => {
                        original.text = text ?? "";
                    }
                }
                readonly={locked}
                retainPopupDraftOnUnmount
                onPopupUnsaved={(draftId) => adoptPopupDraft(original, draftId)}
                popupEditor
                ariaLabel={language.input}
                stableHeight={useStableMessageEditor}
            />
        {/each}
    {:else if isComment}
        <div class="w-full flex justify-center text-textcolor2 italic mb-12">
            {#if msgDisplay.startsWith("{{specialcomment")}
                {@const parts = msgDisplay.split("::")}
                {@const type = parts[1]}

                {#if type === "branchedfrom"}
                    <!-- The title can contain ::. The message ID precedes the closing field. -->
                    {@const pointIndex = Math.max(4, parts.length - 2)}
                    <button
                        class="text-blue-500 hover:underline"
                        onclick={() => openBranchSource(parts[2] ?? "", parts[pointIndex] ?? "")}
                    >
                        {@render lucideIcon("git-branch", 20, "inline-block mr-1")}
                        {language.branchedText.replace("{}", () => parts.slice(3, pointIndex).join("::"))}
                    </button>
                {/if}
            {:else}
                {msgDisplay}
            {/if}
        </div>
    {:else if blankMessage}
        <div class="w-full flex justify-center text-textcolor2 italic mb-12">
            {language.noMessage}
        </div>
    {:else}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <span
            class="text chat-width chattext prose minw-0"
            data-memo-source={displayedChat && messageId ? messageSelectionSource(displayedChat, messageId) : undefined}
            class:opacity-50={firstMessage && firstMessageDisabled}
            class:hidden={editTranslationMode}
            class:prose-invert={surface.type === "dark"}
            data-light-tones={surface.lightTones}
            data-dark-page={surface.darkPage}
            style={surface.boxStyle}
            bind:this={bodyRoot}
            onclick={(event) => {
                if (
                    settings.ui.clickToEdit &&
                    idx > -1 &&
                    !isOptimizedStreamingMessage &&
                    !isInteractiveBodyTarget(event.target)
                ) {
                    startOriginalEdit();
                }
            }}
            style:font-size="{0.875 * (settings.ui.zoomsize / 100)}rem"
            style:line-height="{(settings.ui.lineHeight ?? 1.25) * (settings.ui.zoomsize / 100)}rem"
        >
            {#key chatReloadPointer}
                <ChatBody
                    bind:this={parsedBody}
                    {character}
                    {firstMessage}
                    {idx}
                    {messageId}
                    {absoluteChatIndex}
                    chatRef={displayedChat}
                    {msgDisplay}
                    displayCbsReady={displayCbsReadiness.display && displayCbsReadiness.bilingual}
                    {bodyRoot}
                    renderRevision={chatBodyRevision}
                    {onMixedRender}
                    role={role ?? null}
                    {explicitTranslation}
                    bind:translated
                    bind:translationPressed
                    bind:translating
                    bind:retranslate={
                        () => retranslate,
                        (running) => {
                            if (!running) retranslateKey = null;
                        }
                    }
                    {shownTranslation}
                    {previousBody}
                    {streaming}
                    {held}
                    {renderRawStreaming}
                    {rawStreamingText}
                    {storedPath}
                    autoTranslate={chatAutoShow}
                    storedTranslationShown={storedShown}
                    storedPending={storedPending && storedWanted}
                    bilingual={bilingualDisplay}
                />
            {/key}
        </span>
        {#if showInlineTranslationStatus && translationStatus}
            <TranslationStatus
                status={translationStatus}
                onRetry={retryStoredTranslation}
                onDismiss={() => {
                    if (displayedChat && messageId) dismissStoredTranslationFailure(displayedChat, messageId);
                }}
                onCancel={storedPath
                    ? () => {
                          if (displayedChat && messageId) void cancelStoredTranslation(displayedChat, messageId);
                      }
                    : undefined}
            />
        {/if}
        {#if idx >= 0 && !editMode && !editTranslationMode && !isOptimizedStreamingMessage && !locked && storedBilingual === null && (settings.ui.enableBlockPartialEdit || settings.ui.enableDragPartialEdit)}
            {#key [editorReply, storedShown ? storedFresh?.text : message]}
                <PartialEditController
                    messageData={message}
                    chatRef={displayedChat}
                    messageId={editorMessageId}
                    {bodyRoot}
                    blockEditEnabled={settings.ui.enableBlockPartialEdit}
                    dragEditEnabled={settings.ui.enableDragPartialEdit}
                    translatedView={storedPath ? storedShown : translated}
                    getTranslationEditContext={getTranslationPartialEditContext}
                    saveTranslation={savePartialTranslation}
                    on:save={handlePartialEditSave}
                />
            {/key}
        {/if}
    {/if}
{/snippet}

{#snippet messageEditorNotice()}
    {#if messageChangedElsewhere}
        <div class="text-sm text-textcolor2 mb-2" role="status">{language.messageEditorChangedElsewhere}</div>
    {/if}
{/snippet}

{#snippet iconButtons(options: { applyTextColors?: boolean } = {})}
    <div class="grow flex items-center justify-end" class:text-textcolor2={options?.applyTextColors !== false}>
        {#if isComment}
            <button
                class="flex items-center hover:text-blue-500 transition-colors button-icon-remove"
                onclick={async (e) => {
                    await rm(e, true);
                }}
            >
                {@render lucideIcon("trash", 20)}
            </button>
        {:else}
            <span class="text-xs">{statusMessage}</span>
            <div class="flex items-center ml-2 gap-2">
                {@render translationButton()}
                {#if window.innerWidth >= 640}
                    {@render majorIconButtonsBody(false)}
                    {#if currentCharacter}
                        <PopupButton>
                            {@render minorIconButtonsBody(true)}
                        </PopupButton>
                    {/if}
                {:else}
                    {#if currentCharacter}
                        <PopupButton>
                            {@render majorIconButtonsBody(true)}
                            {@render minorIconButtonsBody(true)}
                        </PopupButton>
                    {:else}
                        {@render majorIconButtonsBody(false)}
                    {/if}
                {/if}
                {@render rerolls()}
            </div>
        {/if}
    </div>
{/snippet}

{#snippet majorIconButtonsBody(showNames: boolean)}
    {#if settings.ui.useChatCopy && !blankMessage}
        <button
            class="flex items-center hover:text-blue-500 transition-colors button-icon-copy"
            onclick={async () => {
                // Capture this row's sender before parsing. Navigation can change the selected chat
                // while the clipboard is waiting for the body or the pinned character's avatar.
                const ref = displayedChat;
                const card = effectiveCharacter(ref ?? undefined);
                const user = role === "user";
                const source = renderRawStreaming ? displayPrePass(rawStreamingText, "copy") : { text: msgDisplay };
                if (!source) return;
                const result = await copyMessage({
                    text: source instanceof Promise ? source.then((value) => value?.text) : source.text,
                    sender: user ? getUserName(ref) : name,
                    icon: user ? getUserIcon(ref) : card?.image,
                    model: user
                        ? undefined
                        : messageGenerationInfo?.model
                          ? capitalize(getModelInfo(messageGenerationInfo.model).shortName)
                          : "AI",
                    render: (text, signal) =>
                        ParseMarkdown(text, card, "normal", idx, getCbsCondition(), undefined, signal, {
                            mayLoad: mediaGate(ref?.chaId).mayLoad,
                        }),
                });
                if (result === "plain") setStatusMessage(language.copied);
            }}
        >
            {@render lucideIcon("copy", 20)}
            {#if showNames}
                <span class="ml-1">{language.copy}</span>
            {/if}
        </button>
    {/if}
    {#if idx > -1}
        {#if currentCharacter?.ttsMode && currentCharacter.ttsMode !== "none"}
            <button
                class="flex items-center hover:text-blue-500 transition-colors button-icon-tts"
                onclick={() => {
                    return sayTTS(null, isOptimizedStreamingMessage ? rawStreamingText : message);
                }}
            >
                {@render lucideIcon("volume-2", 20)}
                {#if showNames}
                    <span class="ml-1">TTS</span>
                {/if}
            </button>
        {/if}
        <button
            class={"flex items-center transition-colors button-icon-remove " +
                (locked ? "opacity-50 cursor-not-allowed" : "hover:text-blue-500")}
            disabled={locked}
            onclick={(e) => rm(e, false)}
            use:longpress={(e) => rm(e, true)}
        >
            {@render lucideIcon("trash", 20)}

            {#if showNames}
                <span class="ml-1">{language.remove}</span>
            {/if}
        </button>
    {/if}
{/snippet}

{#snippet translationButton(showNames = false)}
    {#if settings.memoryTranslateMedia.translator !== "" && !blankMessage && !isOptimizedStreamingMessage && !streaming}
        <button
            class={"flex items-center transition-colors button-icon-translate " +
                (translationToggleDisabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:text-blue-500") +
                (translationViewOn ? " text-blue-400" : "")}
            class:translating={storedPath ? translationBusy : translating}
            disabled={translationToggleDisabled}
            onclick={toggleTranslation}
            title={translationBusy
                ? translationStatus?.kind === "waiting"
                    ? language.translationStatus.waiting
                    : language.translationStatus.running
                : undefined}
        >
            {#if translationBusy}
                <!-- The component only while busy: an idle row keeps its static icon markup. -->
                <LoaderCircleIcon class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {:else}
                {@render lucideIcon("languages")}
            {/if}
            {#if showNames}
                <span class="ml-1">{language.translate}</span>
            {/if}
        </button>
    {/if}
    {#if idx > -1 && !isOptimizedStreamingMessage}
        <button
            class={"flex items-center transition-colors button-icon-edit " +
                (originalEditControlDisabled
                    ? "opacity-50 cursor-not-allowed"
                    : editMode
                      ? "text-blue-400 hover:text-blue-500"
                      : "hover:text-blue-500")}
            disabled={originalEditControlDisabled}
            onclick={toggleOriginalEdit}
        >
            {@render lucideIcon("pencil", 20)}

            {#if showNames}
                <span class="ml-1">{language.edit}</span>
            {/if}
        </button>
    {/if}
{/snippet}

{#snippet candidateCounter()}
    <span
        class="flex items-center text-xs text-textcolor2"
        aria-label={language.rerollCandidateCounter
            .replace("{index}", String(candidateIndex + 1))
            .replace("{count}", String(candidateCount))}>{candidateIndex + 1}/{candidateCount}</span
    >
{/snippet}

{#snippet rerolls()}
    {#if candidateCount >= 2 && !candidateCarrier && !rerollIcon}
        {@render candidateCounter()}
    {:else if rerollIcon || altGreeting || candidateCarrier}
        {#if settings.ui.swipe || altGreeting || (candidateCarrier && candidateCount >= 2)}
            <button
                class="flex items-center enabled:hover:text-blue-500 disabled:cursor-not-allowed transition-colors button-icon-unreroll"
                class:opacity-50={rerollsDisabled}
                disabled={rerollsDisabled}
                onclick={unReroll}
            >
                {@render lucideIcon("arrow-left", 22)}
            </button>
            {#if candidateCarrier && candidateCount >= 2}
                {@render candidateCounter()}
            {:else if firstMessage && settings.ui.swipe && settings.ui.showFirstMessagePages}
                <span class="flex items-center text-xs text-textcolor2">{currentPage}/{totalPages}</span>
            {/if}
            <button
                class="flex items-center enabled:hover:text-blue-500 disabled:cursor-not-allowed transition-colors button-icon-reroll"
                class:opacity-50={rerollsDisabled}
                disabled={rerollsDisabled}
                onclick={onReroll}
            >
                {@render lucideIcon("arrow-right", 22)}
            </button>
        {:else}
            <button
                class="flex items-center enabled:hover:text-blue-500 disabled:cursor-not-allowed transition-colors button-icon-reroll"
                class:opacity-50={rerollsDisabled}
                disabled={rerollsDisabled}
                onclick={onReroll}
            >
                {@render lucideIcon("refresh-ccw", 20)}
            </button>
        {/if}
    {/if}
{/snippet}

{#snippet minorIconButtonsBody(showNames: boolean)}
    {#if messageId}
        <button
            class="flex items-center hover:text-primary-500 transition-colors button-icon-memo"
            title={language.chatMemos.addFromMessage}
            onclick={() => {
                const target = messageTarget();
                const current = currentChatRef();
                if (!target || current?.chaId !== target.ref.chaId || current?.chatId !== target.ref.chatId) return;
                openMemoPanelWithSource(
                    target.ref,
                    target.id,
                    takeMessageSelection(messageSelectionSource(target.ref, target.id)),
                );
            }}
        >
            {@render lucideIcon("sticky-note", 20)}
            {#if showNames}
                <span class="ml-1">{language.chatMemos.addFromMessage}</span>
            {/if}
        </button>
        <!-- The server transform keeps a message as first rendered: this renders it again, bypassing the cache. -->
        <button
            class="flex items-center hover:text-blue-500 transition-colors button-icon-rerender"
            title={language.rerender}
            onclick={() => {
                const target = messageTarget();
                if (!target) {
                    return;
                }
                rerenderMessage(target.ref, target.id);
                ReloadChatPointer.update((v) => {
                    v[reloadChatKey(messageId, idx)] = (v[reloadChatKey(messageId, idx)] ?? 0) + 1;
                    return v;
                });
            }}
        >
            {@render lucideIcon("rotate-cw", 20)}
            {#if showNames}
                <span class="ml-1">{language.rerender}</span>
            {/if}
        </button>
    {/if}
    {#if settings.ui.enableBookmark}
        <button
            class="flex items-center hover:text-blue-500 transition-colors button-icon-bookmark {isBookmarked
                ? 'text-yellow-400'
                : ''}"
            onclick={async () => {
                await sleep(1);
                toggleBookmark();
            }}
        >
            {@render lucideIcon("bookmark", 20)}
            {#if showNames}
                <span class="ml-1">{isBookmarked ? language.bookmarkRemove : language.bookmark}</span>
            {/if}
        </button>
    {/if}

    <button
        class={"flex items-center transition-colors " +
            (locked ? "opacity-50 cursor-not-allowed" : "hover:text-blue-500")}
        disabled={locked}
        onclick={async () => {
            const target = messageTarget();
            if (!target) return;
            // A newer selection stays selected. A replacement owner gets no branch.
            const ownerToken = chatOwnerToken(target.ref.chaId);
            const selectedVersion = chatSelectionVersion(target.ref.chaId);
            const release = pinChat(target.ref);
            let heldChat;
            let detached: ChatRecord | undefined;
            try {
                await sleep(1);
                if (chatOwnerToken(target.ref.chaId) !== ownerToken || !isActiveChat(target.ref)) return;
                if (chatWindow(target.ref) && isChatStreamedHere(target.ref)) {
                    // Installing a full copy would overwrite live chunks. Read a complete branch source
                    // separately, refusing unsaved edits and any copy behind the held revision.
                    const { chaId, chatId } = target.ref;
                    heldChat = findChat(target.ref);
                    const read = (await readChatRefsDetached([target.ref])).get(chaId)?.get(chatId);
                    if (
                        !read ||
                        typeof read === "string" ||
                        read.trashedAt !== null ||
                        read.data.id !== chatId ||
                        chatHasUnackedWork(target.ref) ||
                        (compareRevision(read.revision, chatReadRevision(target.ref)) ?? -1) < 0
                    )
                        throw new Error(language.chatUnavailable);
                    detached = read.data;
                } else {
                    heldChat = await ensureFullChatLoaded(target.ref);
                }
            } catch {
                alertError(language.chatLoadFailed.replace("{0}", language.chatUnavailable));
                return;
            } finally {
                release();
            }
            const currentChat = detached ?? heldChat;
            const branchIndex = currentChat?.message.findIndex((entry) => entry.chatId === target.id) ?? -1;
            const owner = characterList().find((entry) => entry?.chaId === target.ref.chaId);
            const window = chatWindow(target.ref);
            if (
                !heldChat ||
                !currentChat ||
                findChat(target.ref) !== heldChat ||
                !isActiveChat(target.ref) ||
                (!detached && (window?.hasOlder || window?.hasNewer)) ||
                !owner ||
                chatOwnerToken(target.ref.chaId) !== ownerToken ||
                branchIndex === -1 ||
                isMessageLocked(target.ref, target.id)
            ) {
                return;
            }

            if (settings.ui.createFolderOnBranch && chatFolderOf(currentChat, owner.chatFolders) == null) {
                const folderId = v4();
                owner.chatFolders ??= [];
                owner.chatFolders.unshift({
                    id: folderId,
                    name: `Branches of ${currentChat.name}`,
                    folded: false,
                });
                setChatMeta(target.ref, { folderId });
                if (detached) detached.folderId = folderId;
            }

            const currentMessage = currentChat.message[branchIndex];
            const source = detached ?? $state.snapshot(currentChat);
            const branchComment: Message = {
                role: "char",
                data:
                    "{{specialcomment::branchedfrom::" +
                    currentChat.id +
                    "::" +
                    currentChat.name +
                    "::" +
                    currentMessage.chatId +
                    "::}}",
                isComment: true,
                disabled: true,
                chatId: v4(),
            };
            const newChat = {
                ...source,
                name: createChatCopyName(source.name, "Branch", target.ref.chaId),
                id: v4(),
                message: [...source.message.slice(0, branchIndex + 1), branchComment],
            };
            delete newChat.pinned;
            delete newChat.oocLog;
            delete newChat.oocSegment;
            trimBranchMemory(newChat);

            // Selected by id in its own character (the selection of another character is not changed),
            // unless that character's selection changed while the branch was made.
            createInheritingChat(target.ref, newChat, {
                index: 0,
                select: chatSelectionVersion(target.ref.chaId) === selectedVersion,
            });
        }}
    >
        {@render lucideIcon("split", 20)}
        {#if showNames}
            <span class="ml-1">{language.branch}</span>
        {/if}
    </button>

    <button
        class="flex items-center hover:text-blue-500 transition-colors"
        class:opacity-50={locked}
        disabled={locked}
        onclick={() => toggleDisabled("message")}
    >
        {@render lucideIcon("power-off", 20)}
        {#if showNames}
            <span class="ml-1">{language.disableMessage}</span>
        {/if}
    </button>

    <button
        class="flex items-center hover:text-blue-500 transition-colors"
        class:opacity-50={locked}
        disabled={locked}
        onclick={() => toggleDisabled("allBefore")}
    >
        {@render lucideIcon("scissors", 20)}
        {#if showNames}
            <span class="ml-1">{language.disableAbove}</span>
        {/if}
    </button>
{/snippet}

{#snippet senderIcon(options: { rounded?: boolean; styleFix?: string } = {})}
    {#if !blankMessage && !$HideIconStore}
        {#if currentCharacter?.chaId === "§playground"}
            <div
                class="shadow-lg border-textcolor2 border flex justify-center items-center text-textcolor2"
                style={options?.styleFix ??
                    `height:${(settings.ui.iconsize * 3.5) / 100}rem;width:${(settings.ui.iconsize * 3.5) / 100}rem;min-width:${(settings.ui.iconsize * 3.5) / 100}rem`}
                class:rounded-md={options?.rounded}
                class:rounded-full={options?.rounded}
            >
                {#if name === "assistant"}
                    {@render lucideIcon("bot")}
                {:else}
                    {@render lucideIcon("user")}
                {/if}
            </div>
        {:else}
            {#await img}
                <div
                    class="shadow-lg bg-textcolor2"
                    style={options?.styleFix ??
                        `height:${(settings.ui.iconsize * 3.5) / 100}rem;width:${(settings.ui.iconsize * 3.5) / 100}rem;min-width:${(settings.ui.iconsize * 3.5) / 100}rem`}
                    class:rounded-md={!options?.rounded}
                    class:rounded-full={options?.rounded}
                ></div>
            {:then m}
                {#if largePortrait && !options?.rounded}
                    <div
                        class="shadow-lg bg-textcolor2"
                        style={m +
                            (options?.styleFix ??
                                `height:${(settings.ui.iconsize * 3.5) / 100 / 0.75}rem;width:${(settings.ui.iconsize * 3.5) / 100}rem;min-width:${(settings.ui.iconsize * 3.5) / 100}rem`)}
                        class:rounded-md={!options?.rounded}
                        class:rounded-full={options?.rounded}
                    ></div>
                {:else}
                    <div
                        class="shadow-lg bg-textcolor2"
                        style={m +
                            (options?.styleFix ??
                                `height:${(settings.ui.iconsize * 3.5) / 100}rem;width:${(settings.ui.iconsize * 3.5) / 100}rem;min-width:${(settings.ui.iconsize * 3.5) / 100}rem`)}
                        class:rounded-md={!options?.rounded}
                        class:rounded-full={options?.rounded}
                    ></div>
                {/if}
            {/await}
        {/if}
    {/if}
{/snippet}

{#snippet renderGuiHtmlPart(dom: HTMLElement)}
    {#if dom.tagName === "IMG"}
        <img class={dom.getAttribute("class") ?? ""} alt="" style={dom.getAttribute("style") ?? ""} />
    {:else if dom.tagName === "A"}
        <a
            target="_blank"
            rel="noreferrer"
            href={dom.getAttribute("href") && dom.getAttribute("href").startsWith("https")
                ? dom.getAttribute("href")
                : ""}
            class={dom.getAttribute("class") ?? ""}
            style={dom.getAttribute("style") ?? ""}
        >
            {@render renderChilds(dom)}
        </a>
    {:else if dom.tagName === "SPAN"}
        <span class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </span>
    {:else if dom.tagName === "DIV"}
        <div class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </div>
    {:else if dom.tagName === "P"}
        <p class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </p>
    {:else if dom.tagName === "H1"}
        <h1 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h1>
    {:else if dom.tagName === "H2"}
        <h2 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h2>
    {:else if dom.tagName === "H3"}
        <h3 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h3>
    {:else if dom.tagName === "H4"}
        <h4 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h4>
    {:else if dom.tagName === "H5"}
        <h5 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h5>
    {:else if dom.tagName === "H6"}
        <h6 class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </h6>
    {:else if dom.tagName === "UL"}
        <ul class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </ul>
    {:else if dom.tagName === "OL"}
        <ol class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </ol>
    {:else if dom.tagName === "LI"}
        <li class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </li>
    {:else if dom.tagName === "TABLE"}
        <table class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </table>
    {:else if dom.tagName === "TR"}
        <tr class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </tr>
    {:else if dom.tagName === "TD"}
        <td class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </td>
    {:else if dom.tagName === "TH"}
        <th class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </th>
    {:else if dom.tagName === "HR"}
        <hr class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""} />
    {:else if dom.tagName === "BR"}
        <br class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""} />
    {:else if dom.tagName === "CODE"}
        <code class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </code>
    {:else if dom.tagName === "PRE"}
        <pre class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </pre>
    {:else if dom.tagName === "BLOCKQUOTE"}
        <blockquote class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </blockquote>
    {:else if dom.tagName === "EM"}
        <em class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </em>
    {:else if dom.tagName === "STRONG"}
        <strong class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </strong>
    {:else if dom.tagName === "U"}
        <u class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </u>
    {:else if dom.tagName === "DEL"}
        <del class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </del>
    {:else if dom.tagName === "BUTTON"}
        <button class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </button>
    {:else if dom.tagName === "RISUTEXTBOX"}
        {@render textBox(!dom.ownerDocument.querySelector("risubuttons"))}
    {:else if dom.tagName === "RISUICON"}
        {@render senderIcon()}
    {:else if dom.tagName === "RISUBUTTONS"}
        {@render iconButtons()}
    {:else if dom.tagName === "RISUGENINFO"}
        {@render genInfo()}
    {:else if dom.tagName === "STYLE"}
        <svelte:element this={"style"}>
            {dom.innerHTML}
        </svelte:element>
    {:else}
        <div class={dom.getAttribute("class") ?? ""} style={dom.getAttribute("style") ?? ""}>
            {@render renderChilds(dom)}
        </div>
    {/if}
{/snippet}

{#snippet renderChilds(dom: HTMLElement)}
    {#each dom.childNodes as node}
        {#if node.nodeType === Node.TEXT_NODE}
            {node.textContent}
        {:else if node.nodeType === Node.ELEMENT_NODE}
            {@render renderGuiHtmlPart(node as HTMLElement)}
        {/if}
    {/each}
{/snippet}

{#if disabled === true}
    <div class="w-full border-t-2 border-dashed border-blue-500"></div>
{/if}
<div
    class="flex max-w-full justify-center risu-chat"
    class:flex-col={firstMessage && !!onToggleFirstMessageDisabled}
    class:chat-row-held={holdLayout}
    data-chat-index={idx}
    data-chat-id={rowMessage?.chatId ?? ""}
    data-screenshot-selected={screenshotSelection?.has(messageId ? `id:${messageId}` : `#${idx}`) || undefined}
    data-message-surface={bubble ? undefined : surface.type}
    style={(memoryBoundary ? `border-top:${settings.ui.memoryLimitThickness}px solid rgba(98, 114, 164, 0.7);` : "") +
        (bubble ? "" : surface.style)}
    onclickcapture={handleButtonTriggerWithin}
    onsubmitcapture={handleFormTriggerWithin}
>
    <div
        class="text-textcolor mt-1 ml-4 mr-4 mb-1 p-2 bg-transparent grow border-t-gray-900 border-opacity/30 border-transparent flexium items-start max-w-full"
    >
        {#if settings.ui.theme === "mobilechat" && !blankMessage}
            <div class={role === "user" ? "flex items-start w-full justify-end" : "flex items-start"}>
                {#if role !== "user"}
                    {@render senderIcon({ rounded: true })}
                {/if}
                <div
                    class="bg-gray-100 rounded-lg p-3 max-w-[70%] mx-2"
                    class:rounded-tl-none={role !== "user"}
                    class:rounded-tr-none={role === "user"}
                    data-message-surface={surface.type}
                    style={surface.style}
                >
                    <p class="text-gray-800">{@render textBox(true)}</p>
                    {#if rowMessage?.time}
                        <span class="text-xs text-textcolor2 mt-1 block">
                            {new Intl.DateTimeFormat(undefined, {
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                                month: "2-digit",
                                day: "2-digit",
                                hour12: false,
                            }).format(rowMessage.time)}
                        </span>
                    {/if}
                    {@render memoryReceipt()}
                </div>
                {#if role === "user"}
                    {@render senderIcon({ rounded: true })}
                {/if}
            </div>
        {:else if settings.ui.theme === "cardboard" && !blankMessage}
            <div
                class="w-full flex flex-col px-0 sm:px-4 py-4 relative"
                data-message-surface={surface.type}
                style={surface.style}
            >
                <div
                    class="bg-linear-to-b from-gray-100 to-gray-200 rounded-lg shadow-lg border-gray-400 border p-4 flex flex-col"
                >
                    <div class="flex gap-4 mt-2 flex-col sm:flex-row">
                        <div class="flex flex-col items-center">
                            <div class="sm:h-96 sm:w-72 sm:min-w-72 w-48 h-64">
                                {@render senderIcon({ rounded: false, styleFix: "height:100%;width:100%;" })}
                            </div>
                            <h2 class="text-base font-bold text-gray-600 text-center mt-2 max-w-full text-ellipsis">
                                {name}
                            </h2>
                        </div>
                        {#if editMode}
                            {@render messageEditorNotice()}
                            <textarea
                                class="grow h-138 sm:h-96 overflow-y-auto bg-transparent text-black p-2 mb-2 resize-none message-edit-area"
                                readonly={locked}
                                bind:value={() => draft, setOriginalDraft}></textarea>
                            <div class="self-start">{@render cancelEditButton(cancelOriginalEdit)}</div>
                        {:else}
                            <div class="grow h-138 sm:h-96 overflow-y-auto p-2 mb-2 sm:mb-0">
                                {@render textBox()}
                            </div>
                        {/if}
                    </div>
                    {@render memoryReceipt()}
                </div>
                <!-- The counters take the bar's own color: it is darker than the bubble. -->
                <div
                    class="absolute bottom-0 right-0 bg-linear-to-b from-gray-200 to-gray-300 p-2 rounded-md border border-gray-400 text-gray-600"
                    style:--color-textcolor2="currentcolor"
                >
                    {@render iconButtons({ applyTextColors: false })}
                </div>
            </div>
        {:else if settings.ui.theme === "customHTML" && !blankMessage && !$SafeModeStore}
            <!-- Safe mode (the CSS hotkey or a safe boot) shows the classic row instead of the GUI HTML. -->
            {@render renderGuiHtmlPart(RenderGUIHtml(settings.ui.guiHTML))}
        {:else if settings.ui.theme === "aurora" && !blankMessage && displayedChat?.chaId !== "§playground"}
            <!-- Aurora: the user's turns sit in bubbles on the right, replies flow as plain text -->
            {#if role === "user"}
                <div class="risu-aurora-msg risu-aurora-user">
                    <div class="risu-aurora-bubble">
                        {@render textBox()}
                    </div>
                    <div class="risu-aurora-tools">
                        {@render iconButtons()}
                    </div>
                    <div class="risu-aurora-meta">
                        {@render genInfo()}
                    </div>
                </div>
            {:else}
                <div class="risu-aurora-msg risu-aurora-char">
                    <div class="risu-aurora-head">
                        {#if !$HideIconStore}
                            {@render senderIcon({
                                rounded: true,
                                styleFix: "height:1.75rem;width:1.75rem;min-width:1.75rem",
                            })}
                            <span class="risu-aurora-name">{name}</span>
                        {/if}
                        <div class="risu-aurora-meta">
                            {@render genInfo()}
                        </div>
                        <div class="risu-aurora-tools">
                            {@render iconButtons()}
                        </div>
                    </div>
                    {@render textBox()}
                </div>
            {/if}
        {:else}
            {@render senderIcon({ rounded: settings.ui.roundIcons })}
            <span class="flex flex-col ml-4 w-full max-w-full min-w-0 text-black">
                <div class="flexium items-center chat-width">
                    {#if displayedChat?.chaId === "§playground" && !blankMessage && rowMessage}
                        <span class="chat-width text-xl border-darkborderc flex items-center text-textcolor">
                            <span>{rowMessage.role === "char" ? "Assistant" : "User"}</span>
                            <button
                                class="ml-2 text-textcolor2 hover:text-textcolor"
                                class:opacity-50={locked}
                                disabled={locked}
                                onclick={() => {
                                    const target = messageTarget();
                                    const current = target
                                        ? findChat(target.ref)?.message.find((entry) => entry.chatId === target.id)
                                        : undefined;
                                    if (target && current && !refuseLocked(target.ref, [target.id])) {
                                        patchMessage(target.ref, target.id, {
                                            role: current.role === "char" ? "user" : "char",
                                        });
                                    }
                                    ReloadChatPointer.update((v) => {
                                        v[reloadChatKey(messageId, idx)] = (v[reloadChatKey(messageId, idx)] ?? 0) + 1;
                                        return v;
                                    });
                                }}>{@render lucideIcon("arrow-left-right", "18")}</button
                            >
                        </span>
                    {:else if !blankMessage && !$HideIconStore}
                        <div class="chat-width text-xl unmargin text-textcolor flex items-center">
                            <span>{name}</span>
                        </div>
                    {/if}
                    {@render iconButtons()}
                </div>
                {@render genInfo()}
                {@render textBox()}
            </span>
        {/if}
    </div>
    {#if firstMessage && onToggleFirstMessageDisabled}
        <div class="flex items-center justify-end gap-2 mx-4 mb-1 text-textcolor2">
            {#if firstMessageDisabled}
                <span class="rounded-full bg-darkbutton px-2 py-0.5 text-xs">
                    {language.chatFirstMessageToggle.disabled}
                </span>
            {/if}
            <button
                type="button"
                data-toggle-first-message
                class="rounded p-1 enabled:hover:bg-darkbutton disabled:opacity-50 disabled:cursor-not-allowed"
                aria-label={firstMessageDisabled
                    ? language.chatFirstMessageToggle.enable
                    : language.chatFirstMessageToggle.disable}
                title={firstMessageDisabled
                    ? language.chatFirstMessageToggle.enable
                    : language.chatFirstMessageToggle.disable}
                aria-pressed={firstMessageDisabled}
                disabled={rerollsDisabled || screenBusy}
                onclick={onToggleFirstMessageDisabled}
            >
                {#if firstMessageDisabled}{@render lucideIcon("eye-off", 18)}{:else}{@render lucideIcon("eye", 18)}{/if}
            </button>
        </div>
    {/if}
</div>

{#if disabled}
    <div
        class={{
            "w-full border-t-2 border-dashed": true,
            "border-blue-500": disabled === true,
            "border-amber-500": disabled === "allBefore",
        }}
    ></div>
{/if}
