<script module lang="ts">
    import { EDITABLE_BLOCK_SELECTORS } from "src/ts/parser/partialEdit";

    /*
     * The document listeners every mounted controller shares, so one pointer move, scroll or selection
     * costs the same however many rows are near the viewport. A controller registers its body for each
     * active mode. An event reaches the row that owns its target, found by walking up to a registered
     * body, and the rows that show a button. Plain collections: nothing renders from them.
     */

    /** A controller in block (hover) mode. */
    type BlockRow = {
        isEditing: () => boolean;
        hideButton: () => void;
        /** The pointer rests at this point, over `block` when it is an editable block inside this row's body. */
        pointerAt: (x: number, y: number, block: HTMLElement | null) => void;
    };
    /** A controller in drag-selection mode. */
    type DragRow = {
        isEditing: () => boolean;
        /** Editing, confirming a delete, or choosing a match. */
        isBusy: () => boolean;
        hideButton: () => void;
        ownsButton: (target: Node) => boolean;
        showButton: (text: string, rect: DOMRect) => void;
    };

    const BLOCK_SELECTOR = EDITABLE_BLOCK_SELECTORS.join(", ");
    // Min drag selection length
    const MIN_DRAG_SELECTION_LENGTH = 5;
    const SELECTION_SETTLE_MS = 150;

    const blockRows = new Map<Element, BlockRow>();
    const dragRows = new Map<Element, DragRow>();
    const shownBlockRows = new Set<BlockRow>();
    const shownDragRows = new Set<DragRow>();

    let pointerX = 0;
    let pointerY = 0;
    let pointerFrame: number | null = null;
    let selectionTimer: ReturnType<typeof setTimeout> | null = null;

    /** The row whose registered body is `element` or its nearest registered ancestor. */
    function rowAt<Row>(rows: Map<Element, Row>, element: Element | null): Row | undefined {
        for (let el = element; el; el = el.parentElement) {
            const row = rows.get(el);
            if (row) return row;
        }
        return undefined;
    }

    function handlePointerMove(e: MouseEvent) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) {
            for (const row of shownBlockRows) {
                if (!row.isEditing()) row.hideButton();
            }
            return;
        }
        pointerX = e.clientX;
        pointerY = e.clientY;
        pointerFrame ??= requestAnimationFrame(dispatchPointer);
    }

    function dispatchPointer() {
        pointerFrame = null;
        // elementFromPoint for precise detection
        const block = document.elementFromPoint(pointerX, pointerY)?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
        // From the parent: a block that is a row's body itself belongs to no row.
        const owner = block ? rowAt(blockRows, block.parentElement) : undefined;
        const targets = new Set(shownBlockRows);
        if (owner) targets.add(owner);
        for (const row of targets) {
            if (!row.isEditing()) row.pointerAt(pointerX, pointerY, row === owner ? block : null);
        }
    }

    function handleScroll() {
        for (const row of shownBlockRows) {
            if (!row.isEditing()) row.hideButton();
        }
        for (const row of shownDragRows) {
            if (!row.isEditing()) row.hideButton();
        }
    }

    function handleMouseDown(e: MouseEvent) {
        for (const row of shownDragRows) {
            if (!row.isBusy() && !row.ownsButton(e.target as Node)) row.hideButton();
        }
    }

    // Debounce: wait for selection to stabilize
    function handleSelectionChange() {
        if (selectionTimer !== null) clearTimeout(selectionTimer);
        selectionTimer = setTimeout(dispatchSelection, SELECTION_SETTLE_MS);
    }

    function dispatchSelection() {
        selectionTimer = null;
        const selected = editableSelection();
        for (const row of shownDragRows) {
            if (row !== selected?.row && !row.isBusy()) row.hideButton();
        }
        selected?.row.showButton(selected.text, selected.rect);
    }

    /** The selection when it can be edited: long enough, visible, and inside the body of a row that is not busy. */
    function editableSelection(): { row: DragRow; text: string; rect: DOMRect } | null {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) return null;
        const text = sel.toString();
        if (!text.trim() || text.length < MIN_DRAG_SELECTION_LENGTH) return null;

        const range = sel.getRangeAt(0);
        const ancestor = range.commonAncestorContainer;
        const row = rowAt(
            dragRows,
            ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement,
        );
        if (!row || row.isBusy()) return null;

        const rect = range.getBoundingClientRect();
        return rect.width === 0 && rect.height === 0 ? null : { row, text, rect };
    }

    const listening = new Set<string>();

    /** Adds or removes the one document listener of an event type, as `wanted` says. */
    function setListening<Type extends keyof DocumentEventMap>(
        type: Type,
        handler: (e: DocumentEventMap[Type]) => void,
        wanted: boolean,
        capture = false,
    ) {
        if (wanted === listening.has(type)) return;
        if (wanted) {
            listening.add(type);
            document.addEventListener(type, handler, capture);
        } else {
            listening.delete(type);
            document.removeEventListener(type, handler, capture);
        }
    }

    function syncListeners() {
        const block = blockRows.size > 0;
        const drag = dragRows.size > 0;
        // Listen at document level to include button area
        setListening("mousemove", handlePointerMove, block);
        setListening("selectionchange", handleSelectionChange, drag);
        setListening("mousedown", handleMouseDown, drag);
        setListening("scroll", handleScroll, block || drag, true);
        // A pending id left behind would block every later frame.
        if (!block && pointerFrame !== null) {
            cancelAnimationFrame(pointerFrame);
            pointerFrame = null;
        }
        if (!drag && selectionTimer !== null) {
            clearTimeout(selectionTimer);
            selectionTimer = null;
        }
    }

    /**
     * Registers a row for its body until the returned cleanup. A remounted controller can register the
     * same body before the old one leaves, so the cleanup removes only its own registration.
     */
    function register<Row extends BlockRow | DragRow>(rows: Map<Element, Row>, root: Element, row: Row): () => void {
        rows.set(root, row);
        syncListeners();
        return () => {
            if (rows.get(root) === row) rows.delete(root);
            syncListeners();
            row.hideButton();
        };
    }
</script>

<script lang="ts">
    import { backdropDismiss } from "src/ts/gui/backdropDismiss";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { CheckIcon, XIcon } from "@lucide/svelte";
    import { createEventDispatcher, onDestroy } from "svelte";
    import { language } from "src/lang";
    import { alertError } from "src/ts/alert";
    import { isImeComposing } from "src/ts/ime";
    import { heldMessageById, type ChatRef } from "src/ts/storage/chatStore.svelte";
    import type { TextEditExpectation } from "../../../shared/chats.ts";
    import { textHash } from "../../../shared/textHash.ts";
    import { openPartialEditorDraft, type MessageEditorDraft } from "src/ts/storage/messageEditorDrafts.svelte";
    import {
        findAllOriginalRangesFromHtml,
        findAllOriginalRangesFromText,
        replaceRange,
        type MatchingMode,
        type RangeResult,
        type RangeResultWithContext,
    } from "src/ts/parser/partialEdit";

    /**
     * Hover (block) and drag-select (5 characters or more) editing of a rendered message, active while its body
     * is near the viewport. A block or selection is mapped back to source ranges (`src/ts/parser/partialEdit.ts`):
     * exactly one match at 0.95 confidence or more, or a single match, proceeds; several open a chooser; none, the
     * match-failed dialog. For a block's delete, a fuzzy or bigram match is extended toward its line end (at most
     * 5,000 characters further) and its start moves back to just after a newline found within 4 characters before
     * it, spaces and tabs skipped; a dragged passage is never extended. After a delete, runs of blank lines
     * collapse and the text is trimmed. The delete's question shows all of the text that goes unless the passage
     * was found exactly.
     * - The result is dispatched as `save` (`Chat.svelte` `handlePartialEditSave`). In a translated view with
     *   `getTranslationEditContext`, it edits the translation or nothing, never the original; a translation edit
     *   goes through the awaitable `saveTranslation` instead when it is passed, and the draft stays open when that
     *   write is refused (a delete's confirmation closes either way).
     * - Escape leaves the editor and Ctrl/Meta+Enter saves, neither while an IME composes
     *   (`src/ts/ime.ts` `isImeComposing`). Only Cancel discards changed text.
     * - The edit buttons live on `document.body` and hide before any dialog opens. A mode's button also hides
     *   when that mode turns off, the row leaves the viewport, or the component unmounts.
     * - Pointer, scroll and selection listeners are on `document`, one per event type shared by every mounted
     *   controller (the module script). Only `mouseleave` is per row.
     */

    interface Props {
        messageData: string;
        chatRef?: ChatRef | null;
        messageId?: string;
        bodyRoot: HTMLElement | null;
        blockEditEnabled?: boolean;
        dragEditEnabled?: boolean;
        translatedView?: boolean;
        getTranslationEditContext?: () => Promise<{ key: string; data: string; draftKey?: string } | null>;
        /**
         * Writes a translation edit (the context's key). False when it was not taken: an edit keeps
         * its draft open. Without it a translation edit is dispatched as `save` and not checked.
         */
        saveTranslation?: (newData: string, key: string) => Promise<boolean> | boolean;
    }

    let {
        messageData = $bindable(""),
        chatRef = null,
        messageId,
        bodyRoot,
        blockEditEnabled = false,
        dragEditEnabled = false,
        translatedView = false,
        getTranslationEditContext,
        saveTranslation,
    }: Props = $props();

    const dispatch = createEventDispatcher<{
        save: {
            newData: string;
            target: "original" | "translation";
            translationKey?: string;
            textExpectation?: TextEditExpectation;
        };
    }>();

    const emptyDraft = { text: "", base: "", open: false };
    let editDraft = $state<MessageEditorDraft>(emptyDraft);
    let isEditing = $derived(editDraft.open);
    let draftSession: ReturnType<typeof openPartialEditorDraft> | undefined;
    let textareaRef: HTMLTextAreaElement | null = $state(null);

    let isConfirmingDelete = $state(false);

    // Unified matching state: tracks both edit and delete operations
    type PartialEditTarget = "original" | "translation";
    type MatchingState = {
        mode: MatchingMode | null;
        foundMatches: RangeResultWithContext[];
        selectedRange: RangeResult | null;
        sourceType: PartialEditTarget;
        sourceData: string;
        translationKey: string | null;
        draftKey: string | null;
        textExpectation?: TextEditExpectation;
    };

    function createMatchingState(): MatchingState {
        return {
            mode: null,
            foundMatches: [],
            selectedRange: null,
            sourceType: "original",
            sourceData: messageData,
            translationKey: null,
            draftKey: null,
        };
    }

    let matchingState = $state<MatchingState>(createMatchingState());
    let matchingRequestId = 0;

    function resetMatchingState() {
        matchingRequestId += 1;
        matchingState = createMatchingState();
    }

    let showMatchFailedModal = $state(false);

    // Block edit state
    let blockButtonWrapper: HTMLDivElement | null = null;
    let currentHoveredBlock: HTMLElement | null = null;

    // Drag edit state
    let dragButtonWrapper: HTMLDivElement | null = null;
    let currentDragSelectedText: string = "";

    let isInViewport = $state(false);
    // One value for both modes: turning one off keeps the observer, and so the other mode's button.
    let isAnyModeEnabled = $derived(blockEditEnabled || dragEditEnabled);
    let isBlockActive = $derived(blockEditEnabled && isInViewport);
    let isDragActive = $derived(dragEditEnabled && isInViewport);

    const textContentCache = new WeakMap<HTMLElement, { text: string | null; result: boolean }>();

    // Check if element has text content (excluding buttons)
    function hasTextContent(el: HTMLElement): boolean {
        const text = el.textContent;
        const cached = textContentCache.get(el);
        if (cached && cached.text === text) return cached.result;

        // Stop at the first nonblank text node outside buttons, without cloning media.
        const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT, (node) => {
            if (!node.textContent?.trim()) return NodeFilter.FILTER_SKIP;
            const button = node.parentElement?.closest("button");
            return button && el.contains(button) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_ACCEPT;
        });
        const result = !!walker.nextNode();
        textContentCache.set(el, { text, result });
        return result;
    }

    // Create edit/delete button pair
    function createButton(
        className: string,
        onEdit: () => void,
        onDelete: () => void,
        onMouseLeave?: (e: MouseEvent) => void,
    ): HTMLDivElement {
        const wrapper = document.createElement("div");
        wrapper.className = className;
        wrapper.innerHTML = `
            <button type="button" class="partial-edit-btn partial-edit-btn-edit">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                    <path d="m15 5 4 4"/>
                </svg>
            </button>
            <button type="button" class="partial-edit-btn partial-edit-btn-delete">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 6h18"/>
                    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
            </button>
        `;

        const editBtn = wrapper.querySelector(".partial-edit-btn-edit")!;
        editBtn.setAttribute("title", language.partialEdit.editButtonTooltip);
        editBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            e.preventDefault();
            onEdit();
        });

        const deleteBtn = wrapper.querySelector(".partial-edit-btn-delete")!;
        deleteBtn.setAttribute("title", language.partialEdit.deleteButtonTooltip);
        deleteBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            e.preventDefault();
            onDelete();
        });

        if (onMouseLeave) {
            wrapper.addEventListener("mouseleave", onMouseLeave);
        }

        return wrapper;
    }

    // Show/hide block edit button
    function showBlockButton(block: HTMLElement) {
        if (currentHoveredBlock === block && blockButtonWrapper?.style.display === "flex") return;

        currentHoveredBlock = block;

        if (!blockButtonWrapper) {
            blockButtonWrapper = createButton(
                "partial-edit-btn-wrapper",
                startBlockEdit,
                startBlockDelete,
                (e: MouseEvent) => {
                    const relatedTarget = e.relatedTarget as HTMLElement | null;
                    if (!relatedTarget || !currentHoveredBlock?.contains(relatedTarget)) {
                        hideBlockButton();
                    }
                },
            );
            document.body.appendChild(blockButtonWrapper);
        }

        // Calculate button position (fixed to viewport)
        // Place button at top-left of block
        const rect = block.getBoundingClientRect();
        const buttonHeight = 32;
        blockButtonWrapper.style.position = "fixed";
        blockButtonWrapper.style.top = `${rect.top - buttonHeight - 4}px`;
        blockButtonWrapper.style.left = `${rect.left}px`;
        blockButtonWrapper.style.display = "flex";
        blockButtonWrapper.style.gap = "4px";
        blockButtonWrapper.style.zIndex = "1000";
        shownBlockRows.add(blockRow);
    }

    function hideBlockButton() {
        if (blockButtonWrapper) {
            blockButtonWrapper.style.display = "none";
        }
        currentHoveredBlock = null;
        shownBlockRows.delete(blockRow);
    }

    // Show/hide drag edit button
    function showDragButton(rect: DOMRect) {
        if (!dragButtonWrapper) {
            dragButtonWrapper = createButton(
                "partial-edit-btn-wrapper partial-edit-drag-btn-wrapper",
                startDragEdit,
                startDragDelete,
            );
            document.body.appendChild(dragButtonWrapper);
        }

        // 72px: 2 buttons (32px*2) + gap(4px) + margin
        const buttonTotalWidth = 72;
        const centerX = (rect.left + rect.right) / 2;

        dragButtonWrapper.style.position = "fixed";
        dragButtonWrapper.style.top = `${rect.bottom + 4}px`;
        dragButtonWrapper.style.left = `${centerX - buttonTotalWidth / 2}px`;
        dragButtonWrapper.style.display = "flex";
        dragButtonWrapper.style.gap = "4px";
        dragButtonWrapper.style.zIndex = "1000";
        shownDragRows.add(dragRow);
    }

    function hideDragButton() {
        if (dragButtonWrapper) {
            dragButtonWrapper.style.display = "none";
        }
        currentDragSelectedText = "";
        shownDragRows.delete(dragRow);
    }

    async function getTranslationContextIfNeeded() {
        if (!translatedView || !getTranslationEditContext) {
            return null;
        }

        return await getTranslationEditContext();
    }

    async function findAndProcessMatches(
        mode: MatchingMode,
        elementOrText: HTMLElement | string,
        proceedCallback: (match: RangeResultWithContext) => void,
    ) {
        if (!elementOrText || !messageData) return;

        // Hidden before any dialog opens: the buttons live on `document.body`, above the chat screen's
        // stacking context (`isolate`) that holds the dialogs.
        hideBlockButton();
        hideDragButton();
        const requestId = ++matchingRequestId;
        const originalSource = messageData;
        const originalMessage = chatRef && messageId ? heldMessageById(chatRef, messageId) : undefined;
        const textExpectation: TextEditExpectation = {
            expectBaseLength: originalSource.length,
            expectBaseHash: textHash(originalSource),
            expectCandidateId: originalMessage?.candidates?.[originalMessage.selected ?? 0]?.id ?? null,
        };

        // A selection in a translated view edits the translation, or nothing: never the original.
        const translationRequested = translatedView && !!getTranslationEditContext;
        const translationContext = await getTranslationContextIfNeeded();
        if (requestId !== matchingRequestId) return;
        // A hover during the await may have shown them again.
        hideBlockButton();
        hideDragButton();
        if (translationRequested && !translationContext) {
            matchingState = createMatchingState();
            showMatchFailedModal = true;
            return;
        }

        const sourceType: PartialEditTarget = translationContext ? "translation" : "original";
        const sourceData = translationContext?.data ?? originalSource;
        const nextState = createMatchingState();
        nextState.sourceType = sourceType;
        nextState.sourceData = sourceData;
        if (sourceType === "original" && originalMessage) nextState.textExpectation = textExpectation;
        nextState.translationKey = translationContext?.key ?? null;
        nextState.draftKey = translationContext?.draftKey ?? nextState.translationKey;

        // Determine if matching from HTML element or text
        if (typeof elementOrText === "string") {
            // A dragged passage ends where the person let go: a delete must not take the rest of the line too.
            nextState.foundMatches = findAllOriginalRangesFromText(sourceData, elementOrText, "edit");
        } else {
            nextState.foundMatches = findAllOriginalRangesFromHtml(sourceData, elementOrText, mode);
        }

        matchingState = nextState;

        if (nextState.foundMatches.length === 0) {
            showMatchFailedModal = true;
            return;
        }

        // Filter high-confidence matches
        const highConfidenceMatches = nextState.foundMatches.filter((m) => m.confidence >= 0.95);

        if (highConfidenceMatches.length === 1) {
            proceedCallback(highConfidenceMatches[0]);
        } else if (nextState.foundMatches.length === 1) {
            proceedCallback(nextState.foundMatches[0]);
        } else {
            matchingState.mode = mode;
        }
    }

    // Start block edit/delete
    function startBlockEdit() {
        if (!currentHoveredBlock) return;
        findAndProcessMatches("edit", currentHoveredBlock, proceedWithEdit);
    }

    function startBlockDelete() {
        if (!currentHoveredBlock) return;
        findAndProcessMatches("delete", currentHoveredBlock, proceedWithDelete);
    }

    // Start drag edit/delete
    function startDragEdit() {
        if (!currentDragSelectedText) return;
        findAndProcessMatches("edit", currentDragSelectedText, proceedWithEdit);
    }

    function startDragDelete() {
        if (!currentDragSelectedText) return;
        findAndProcessMatches("delete", currentDragSelectedText, proceedWithDelete);
    }

    // Proceed with edit/delete after match found
    function proceedWithEdit(match: RangeResultWithContext) {
        matchingState.selectedRange = match;
        matchingState.mode = null;
        const source = matchingState.sourceData;
        if (chatRef && messageId) {
            draftSession = openPartialEditorDraft(chatRef, messageId, matchingState.draftKey, source, match);
            editDraft = draftSession.draft;
            // Save puts kept text into the message that this window shows, so it expects that message.
            editDraft.textExpectation = matchingState.textExpectation;
        } else {
            const base = source.slice(match.start, match.end);
            editDraft = { text: base, base, open: true };
        }

        // Focus textarea on next tick
        setTimeout(() => {
            if (textareaRef) {
                textareaRef.focus();
                adjustHeight();
                setTimeout(() => {
                    // The editor may have closed since (`textareaRef` null).
                    const buttonsEl = textareaRef
                        ?.closest(".partial-edit-modal")
                        ?.querySelector(".partial-edit-buttons");
                    if (buttonsEl) {
                        (buttonsEl as HTMLElement).scrollIntoView({ behavior: "instant", block: "nearest" });
                    }
                }, 200);
            }
        }, 10);
    }

    // Select match from list
    function selectMatchAtIndex(index: number) {
        const match = matchingState.foundMatches[index];
        if (!match) return;

        if (matchingState.mode === "edit") {
            proceedWithEdit(match);
        } else if (matchingState.mode === "delete") {
            proceedWithDelete(match);
        }
    }

    /** A translation write through `saveTranslation` is running: the save and delete controls wait for it. */
    let writingTranslation = false;

    /**
     * Writes a translation edit through `saveTranslation`; null when the caller has none (dispatched
     * instead). A failed callback alerts and counts as not taken.
     */
    async function writeTranslation(newData: string, key: string | null): Promise<boolean | null> {
        if (!saveTranslation) {
            return null;
        }
        if (!key) {
            return false;
        }
        writingTranslation = true;
        try {
            return await saveTranslation(newData, key);
        } catch (error) {
            alertError(error instanceof Error ? error.message : String(error));
            return false;
        } finally {
            writingTranslation = false;
        }
    }

    // Save edited text
    async function handleSave() {
        if (!matchingState.selectedRange || !isEditing || writingTranslation) return;

        const draft = editDraft;
        const text = draft.text;
        const newData = replaceRange(matchingState.sourceData, matchingState.selectedRange, text);
        const target = matchingState.sourceType;
        const translationKey = matchingState.translationKey;
        if (target === "translation") {
            // The edit session this save belongs to: a cancel or another edit started meanwhile ends it.
            const session = matchingRequestId;
            const discard = draftSession?.close;
            const written = await writeTranslation(newData, translationKey);
            if (draft.text !== text) return;
            if (session !== matchingRequestId) {
                if (written) discard?.();
                return;
            }
            if (written === false) {
                // Not taken (the caller alerted): the draft stays open.
                return;
            }
            if (written === true) {
                closeEdit();
                return;
            }
        }
        if (
            dispatch(
                "save",
                {
                    newData,
                    target,
                    translationKey: translationKey ?? undefined,
                    ...((editDraft.textExpectation ?? matchingState.textExpectation)
                        ? { textExpectation: editDraft.textExpectation ?? matchingState.textExpectation }
                        : {}),
                },
                { cancelable: true },
            )
        ) {
            closeEdit();
        }
    }

    // Close edit mode
    function closeEdit() {
        draftSession?.close();
        draftSession = undefined;
        editDraft = emptyDraft;
        resetMatchingState();
    }

    /** Escape or a press beside the window: typed text waits for the next edit of this paragraph. */
    function leaveEdit() {
        if (editDraft.text !== editDraft.base) {
            draftSession?.release();
            draftSession = undefined;
        }
        closeEdit();
    }

    /** What the delete's question shows. Only a passage found exactly is known without reading it to its end. */
    const deletePreview = $derived.by(() => {
        const range = matchingState.selectedRange;
        if (!range) return "";
        const text = matchingState.sourceData.slice(range.start, range.end);
        return range.method === "exact" && text.length > 200 ? `${text.slice(0, 200)}...` : text;
    });

    // Proceed with delete after match selected
    function proceedWithDelete(match: RangeResultWithContext) {
        matchingState.selectedRange = match;
        matchingState.mode = null;
        isConfirmingDelete = true;
    }

    // Confirm deletion
    async function handleConfirmDelete() {
        if (!matchingState.selectedRange || writingTranslation) return;

        let newData = replaceRange(matchingState.sourceData, matchingState.selectedRange, "");
        newData = newData.replace(/\n{3,}/g, "\n\n").trim();
        const target = matchingState.sourceType;
        const translationKey = matchingState.translationKey;

        if (target === "translation") {
            const session = matchingRequestId;
            const written = await writeTranslation(newData, translationKey);
            if (session !== matchingRequestId) {
                return;
            }
            if (written !== null) {
                // Taken or refused (the caller alerted): the confirmation ends either way.
                closeDeleteConfirm();
                return;
            }
        }
        dispatch("save", {
            newData,
            target,
            translationKey: translationKey ?? undefined,
            ...(matchingState.textExpectation ? { textExpectation: matchingState.textExpectation } : {}),
        });
        closeDeleteConfirm();
    }

    // Cancel deletion
    function handleCancelDelete() {
        closeDeleteConfirm();
    }

    // Close delete confirmation
    function closeDeleteConfirm() {
        isConfirmingDelete = false;
        resetMatchingState();
    }

    function handleKeydown(e: KeyboardEvent) {
        if (isImeComposing(e)) {
            return;
        }
        if (e.key === "Escape") {
            leaveEdit();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            handleSave();
        }
    }

    // Auto-adjust textarea height
    function adjustHeight() {
        if (textareaRef) {
            textareaRef.style.height = "auto";
            textareaRef.style.height = Math.max(60, textareaRef.scrollHeight) + "px";
        }
    }

    // Check if mouse is over block button
    function isMouseOnBlockButton(mouseX: number, mouseY: number): boolean {
        if (!blockButtonWrapper || blockButtonWrapper.style.display === "none") return false;
        const rect = blockButtonWrapper.getBoundingClientRect();
        return mouseX >= rect.left && mouseX <= rect.right && mouseY >= rect.top && mouseY <= rect.bottom;
    }

    // Check if mouse is in extended button zone above block
    function isMouseInButtonZone(mouseX: number, mouseY: number, block: HTMLElement): boolean {
        const rect = block.getBoundingClientRect();
        const buttonHeight = 32;
        const gap = 4;
        const extendedTop = rect.top - buttonHeight - gap - 8;

        return mouseX >= rect.left && mouseX <= rect.right && mouseY >= extendedTop && mouseY < rect.top;
    }

    // Viewport detection (enable block/drag edit when in view)
    $effect(() => {
        if (!bodyRoot || !isAnyModeEnabled) return;

        const observer = new IntersectionObserver(
            ([entry]) => {
                isInViewport = entry.isIntersecting;
                if (!entry.isIntersecting) {
                    hideBlockButton();
                    hideDragButton();
                }
            },
            {
                threshold: [0, 0.1, 0.5, 1.0],
                rootMargin: "300px",
            },
        );

        observer.observe(bodyRoot);

        return () => {
            observer.disconnect();
            isInViewport = false;
        };
    });

    const blockRow: BlockRow = {
        isEditing: () => isEditing,
        hideButton: hideBlockButton,
        pointerAt(x, y, block) {
            if (isMouseOnBlockButton(x, y)) return;
            const editable = block && hasTextContent(block) ? block : null;
            if (currentHoveredBlock && editable !== currentHoveredBlock) {
                if (isMouseInButtonZone(x, y, currentHoveredBlock)) return;
            }
            // Measures nothing while the same block stays hovered.
            if (editable) showBlockButton(editable);
            else hideBlockButton();
        },
    };

    const dragRow: DragRow = {
        isEditing: () => isEditing,
        isBusy: () => isEditing || isConfirmingDelete || matchingState.mode !== null,
        hideButton: hideDragButton,
        ownsButton: (target) => !!dragButtonWrapper?.contains(target),
        showButton(text, rect) {
            currentDragSelectedText = text;
            showDragButton(rect);
        },
    };

    // Block hover detection
    $effect(() => {
        if (!bodyRoot || !isBlockActive) return;

        const root = bodyRoot;
        const handleLeave = (e: MouseEvent) => {
            if (isEditing) return;

            const relatedTarget = e.relatedTarget as HTMLElement | null;

            if (relatedTarget && blockButtonWrapper?.contains(relatedTarget)) {
                return;
            }

            hideBlockButton();
        };

        root.addEventListener("mouseleave", handleLeave);
        const unregister = register(blockRows, root, blockRow);

        return () => {
            root.removeEventListener("mouseleave", handleLeave);
            unregister();
        };
    });

    // Drag selection detection
    $effect(() => {
        if (!bodyRoot || !isDragActive) return;

        return register(dragRows, bodyRoot, dragRow);
    });

    // Cleanup on component unmount
    onDestroy(() => {
        matchingRequestId += 1;
        draftSession?.release();
        if (blockButtonWrapper) {
            blockButtonWrapper.remove();
            blockButtonWrapper = null;
        }
        if (dragButtonWrapper) {
            dragButtonWrapper.remove();
            dragButtonWrapper = null;
        }
    });
</script>

{#snippet MatchSelectionModal(matches: RangeResultWithContext[], title: string)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="partial-edit-overlay" {@attach backdropDismiss(() => resetMatchingState())}>
        <div class="partial-match-selection-modal">
            <div class="match-selection-header">
                <span class="match-selection-title">{title}</span>
                <span class="match-count">{matches.length} {language.partialEdit.matchesFound}</span>
            </div>
            <div class="match-list">
                {#each matches as match, i}
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <div class="match-item" onclick={() => selectMatchAtIndex(i)}>
                        <div class="match-meta">
                            <span class="match-line">{language.partialEdit.lineNumber(match.lineNumber)}</span>
                            <span
                                class="match-confidence"
                                class:high-confidence={match.confidence >= 0.95}
                                class:medium-confidence={match.confidence >= 0.7 && match.confidence < 0.95}
                                class:low-confidence={match.confidence < 0.7}
                            >
                                {(match.confidence * 100).toFixed(0)}%
                            </span>
                            <span class="match-method">{match.method}</span>
                        </div>
                        {#if match.contextBefore}
                            <div class="match-context-before">{match.contextBefore}</div>
                        {/if}
                        <div class="match-text">
                            {matchingState.sourceData
                                .slice(match.start, match.end)
                                .slice(0, 150)}{matchingState.sourceData.slice(match.start, match.end).length > 150
                                ? "..."
                                : ""}
                        </div>
                        {#if match.contextAfter}
                            <div class="match-context-after">{match.contextAfter}</div>
                        {/if}
                    </div>
                {/each}
            </div>
            <div class="partial-edit-buttons">
                <button type="button" class="partial-edit-cancel-btn" onclick={resetMatchingState}>
                    <XIcon size={14} />
                    <span>{language.cancel}</span>
                </button>
            </div>
        </div>
    </div>
{/snippet}

<!-- Match failed modal -->
{#if showMatchFailedModal}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="partial-edit-overlay" {@attach backdropDismiss(() => (showMatchFailedModal = false))}>
        <div class="partial-match-failed-modal">
            <div class="partial-match-failed-header">
                <span class="partial-match-failed-title">{language.partialEdit.matchFailedTitle}</span>
            </div>
            <p class="partial-match-failed-message">{language.partialEdit.matchFailedMessage}</p>
            <div class="partial-edit-buttons">
                <button type="button" class="partial-edit-save-btn" onclick={() => (showMatchFailedModal = false)}>
                    <CheckIcon size={14} />
                    <span>{language.confirm}</span>
                </button>
            </div>
        </div>
    </div>
{/if}

<!-- Delete confirmation modal -->
{#if isConfirmingDelete}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="partial-edit-overlay" {@attach backdropDismiss(() => handleCancelDelete())}>
        <div class="partial-delete-modal">
            <div class="partial-delete-header">
                <span class="partial-delete-title">{language.partialEdit.deleteModalTitle}</span>
                <div class="partial-match-meta">
                    <span class="partial-match-hint">
                        {language.partialEdit.matchFound(matchingState.selectedRange.method)}
                    </span>
                    <span
                        class="partial-match-confidence"
                        class:low-confidence={matchingState.selectedRange.confidence < 0.7}
                    >
                        {(matchingState.selectedRange.confidence * 100).toFixed(0)}%
                    </span>
                </div>
            </div>
            <p class="partial-delete-message">{language.partialEdit.deleteConfirmMessage}</p>
            <div class="partial-delete-preview">{deletePreview}</div>
            <div class="partial-edit-buttons">
                <button type="button" class="partial-delete-confirm-btn" onclick={handleConfirmDelete}>
                    <CheckIcon size={14} />
                    <span>{language.partialEdit.deleteYes}</span>
                </button>
                <button type="button" class="partial-edit-cancel-btn" onclick={handleCancelDelete}>
                    <XIcon size={14} />
                    <span>{language.partialEdit.deleteNo}</span>
                </button>
            </div>
        </div>
    </div>
{/if}

<!-- Match selection modal (shared for edit/delete) -->
{#if matchingState.mode === "edit"}
    {@render MatchSelectionModal(matchingState.foundMatches, language.partialEdit.selectMatch)}
{:else if matchingState.mode === "delete"}
    {@render MatchSelectionModal(matchingState.foundMatches, language.partialEdit.selectDeleteMatch)}
{/if}

<!-- Edit modal (shown only during edit) -->
{#if isEditing && matchingState.selectedRange}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="partial-edit-overlay" {@attach backdropDismiss(() => leaveEdit())}>
        <div class="partial-edit-modal">
            <div class="partial-edit-header">
                <span class="partial-edit-title">{language.partialEdit.editModalTitle}</span>
                <div class="partial-match-meta">
                    <span class="partial-match-hint">
                        {language.partialEdit.matchFound(matchingState.selectedRange.method)}
                    </span>
                    <span
                        class="partial-match-confidence"
                        class:low-confidence={matchingState.selectedRange.confidence < 0.7}
                    >
                        {(matchingState.selectedRange.confidence * 100).toFixed(0)}%
                    </span>
                </div>
            </div>
            {#if editDraft.base !== matchingState.sourceData.slice(matchingState.selectedRange.start, matchingState.selectedRange.end)}
                <div class="text-sm text-textcolor2 mb-2" role="status">
                    {matchingState.sourceType === "translation"
                        ? language.translationEditorChangedElsewhere
                        : language.messageEditorChangedElsewhere}
                </div>
            {/if}
            <textarea
                bind:this={textareaRef}
                bind:value={
                    () => editDraft.text,
                    (value) => {
                        if (draftSession) draftSession.setText(value);
                        else editDraft.text = value;
                    }
                }
                class="partial-edit-textarea"
                onkeydown={handleKeydown}
                oninput={adjustHeight}
                style:font-size="{0.875 * (settings.ui.zoomsize / 100)}rem"
                style:line-height="{(settings.ui.lineHeight ?? 1.25) * (settings.ui.zoomsize / 100)}rem"></textarea>
            <div class="partial-edit-buttons">
                <button
                    type="button"
                    class="partial-edit-save-btn"
                    onclick={handleSave}
                    title={language.partialEdit.saveShortcut}
                >
                    <CheckIcon size={14} />
                    <span>{language.partialEdit.save}</span>
                </button>
                <button
                    type="button"
                    class="partial-edit-cancel-btn"
                    onclick={closeEdit}
                    title={language.partialEdit.cancelTitle}
                >
                    <XIcon size={14} />
                    <span>{language.partialEdit.cancel}</span>
                </button>
            </div>
        </div>
    </div>
{/if}

<style>
    :global(.partial-edit-btn-wrapper) {
        display: none;
    }

    :global(.partial-edit-btn) {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        padding: 8px;
        background: rgba(255, 255, 255, 0.95);
        border: 1px solid rgba(0, 0, 0, 0.15);
        border-radius: 6px;
        cursor: pointer;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
        transition: all 0.15s ease;
        color: #666;
    }

    :global(.partial-edit-btn-edit:hover) {
        background: #e0f2fe;
        border-color: #3b82f6;
        color: #3b82f6;
    }

    :global(.partial-edit-btn-delete:hover) {
        background: #fee2e2;
        border-color: #ef4444;
        color: #ef4444;
    }

    .partial-match-failed-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 500px;
        min-width: 320px;
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-match-failed-header {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .partial-match-failed-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-match-failed-message {
        font-size: 14px;
        color: var(--risu-theme-textcolor, #000);
        margin: 0;
        line-height: 1.5;
    }

    .partial-delete-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1600px;
        min-width: 400px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-delete-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .partial-delete-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-delete-message {
        font-size: 14px;
        color: var(--risu-theme-textcolor, #000);
        margin: 0;
    }

    .partial-delete-preview {
        padding: 12px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        border-radius: 8px;
        font-size: 13px;
        color: var(--risu-theme-textcolor, #000);
        max-height: 40vh;
        overflow-y: auto;
        overflow-wrap: anywhere;
    }

    .partial-delete-confirm-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 16px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
        background: #ef4444;
        color: white;
    }

    .partial-delete-confirm-btn:hover {
        background: #dc2626;
    }

    .partial-edit-overlay {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.4);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 10000;
    }

    .partial-edit-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1600px;
        min-width: 400px;
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-edit-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .partial-edit-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-match-meta {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .partial-match-hint {
        font-size: 12px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-match-confidence {
        font-size: 11px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 4px;
        background: #10b981;
        color: white;
    }

    .partial-match-confidence.low-confidence {
        background: #f59e0b;
    }

    .partial-edit-textarea {
        width: 100%;
        min-height: 120px;
        max-height: 50vh;
        padding: 12px;
        border: 1px solid var(--risu-theme-darkborderc, #ddd);
        border-radius: 8px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        color: var(--risu-theme-textcolor, #000);
        font-family: inherit;
        resize: vertical;
        box-sizing: border-box;
    }

    .partial-edit-textarea:focus {
        outline: none;
        border-color: #3b82f6;
        box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.15);
    }

    .partial-edit-buttons {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
    }

    .partial-edit-save-btn,
    .partial-edit-cancel-btn {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 16px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .partial-edit-save-btn {
        background: #3b82f6;
        color: white;
    }

    .partial-edit-save-btn:hover {
        background: #2563eb;
    }

    .partial-edit-cancel-btn {
        background: #6b7280;
        color: white;
    }

    .partial-edit-cancel-btn:hover {
        background: #4b5563;
    }

    /* Match Selection Modal */
    .partial-match-selection-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1200px;
        min-width: 400px;
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .match-selection-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--risu-theme-darkborderc, #ddd);
    }

    .match-selection-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .match-count {
        font-size: 13px;
        font-weight: 500;
        padding: 4px 10px;
        border-radius: 12px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        color: var(--risu-theme-textcolor, #000);
    }

    .match-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow-y: auto;
        max-height: calc(80vh - 160px);
        padding: 4px;
    }

    .match-item {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 16px;
        border: 1px solid var(--risu-theme-darkborderc, #ddd);
        border-radius: 8px;
        background: var(--risu-theme-darkbg, #f9f9f9);
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .match-item:hover {
        background: var(--risu-theme-bgcolor, #fff);
        border-color: #3b82f6;
        box-shadow: 0 2px 8px rgba(59, 130, 246, 0.2);
        transform: translateY(-1px);
    }

    .match-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }

    .match-line {
        font-size: 12px;
        font-weight: 500;
        color: var(--risu-theme-textcolor, #000);
        background: var(--risu-theme-bgcolor, #fff);
        padding: 2px 8px;
        border-radius: 4px;
    }

    .match-confidence {
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 4px;
        color: white;
    }

    .match-confidence.high-confidence {
        background: #10b981;
    }

    .match-confidence.medium-confidence {
        background: #3b82f6;
    }

    .match-confidence.low-confidence {
        background: #f59e0b;
    }

    .match-method {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--risu-theme-bgcolor, #fff);
        color: var(--risu-theme-textcolor, #000);
        font-family: monospace;
    }

    .match-context-before,
    .match-context-after {
        font-size: 12px;
        color: var(--risu-theme-textcolor, #000);
        padding: 8px 12px;
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 6px;
        border-left: 3px solid var(--risu-theme-darkborderc, #ddd);
        line-height: 1.5;
        font-style: italic;
        white-space: pre-line;
    }

    .match-text {
        font-size: 13px;
        color: var(--risu-theme-textcolor, #000);
        padding: 10px 12px;
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 6px;
        border-left: 3px solid #3b82f6;
        line-height: 1.5;
        font-weight: 500;
        white-space: pre-line;
    }
</style>
