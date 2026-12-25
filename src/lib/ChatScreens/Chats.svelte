<script lang="ts">
    import type { AnyClientCharacter, ClientCharacter } from "src/ts/storage/characterStore.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import type { DeepReadonly, Message, StreamingDisplayOptimizationMode } from "src/ts/storage/database.svelte";
    import { getAllContexts, mount, onDestroy, tick, unmount, untrack } from "svelte";
    import Chat from "./Chat.svelte";
    import { getCharImage } from "src/ts/characters";
    import { createSimpleCharacter, chatRowReload, reloadChatKey } from "src/ts/stores.svelte";
    import {
        awaitsLastText,
        type ChatRef,
        chatWindow,
        currentChatRef,
        heldMessageById,
        isMessageLocked,
        isMessageStreamed,
        messagePositionOf,
        selectedChatId,
        streamingEntry,
    } from "src/ts/storage/chatStore.svelte";
    import { chatFoldedStateMessageIndex } from "src/ts/globalApi.svelte";
    import { isRerollCarrier } from "../../../shared/rerollCandidates.ts";
    import { CHAT_ROW_CAP, getAdditionalChatLoadPages } from "src/ts/chatLoadPages";

    /**
     * The transcript of the chat screen (`DefaultChatScreen.svelte`), in a reversed scroller: the newest row comes
     * first and `scrollTop` 0 is the bottom. Rows (`Chat.svelte`) are mounted by hand, keyed by the chat and
     * `Message.chatId`. The structural diff tracks row identity and order, the streaming entry, the window, and
     * the reload inputs, never message text; each row's own effect sends its text and display updates
     * (`updateRow`), so a stream chunk reaches only that chat's active row.
     *
     * Rows that come in above every shown row (an opening's deferred rows, a loaded or unfolded page) are held
     * out of the layout until rendered and the reader is not scrolling; appended or newer rows never wait. A new
     * path that adds rows above the shown ones goes through this hold too (`holdRow`). Rows already shown
     * whose top is above the view keep their height while the reader scrolls (`lockRowsAboveView`) and are
     * released with the held rows.
     *
     * A row whose `Chat` is mounted again (a text change, a stream's end, a reload) keeps its height until the
     * new instance has rendered, and its top is put back after (`keepRowHeight`, `settleRowHeight`). Text that a
     * generation streamed stays in it until then too (`previousBody`). A held row (a whole reply its generation
     * still locks) takes text changes and its release as updates instead.
     *
     * Scrolling follows a scroll anchor (`ScrollAnchor`) that input releases to the reader. `suspendTrim` (a
     * screenshot or a message jump) and a capture (`loadPages === Infinity` or `capture`, a screenshot) skip the
     * opening's staging and reveal, show held rows at once, and release the anchor; only a capture also turns
     * containment off. Trimming stops for `suspendTrim` and for an unbounded window, not for `capture` alone (the
     * screenshot passes both).
     */

    const getCurrentChatRoomId = () => {
        const ref = currentChatRef();
        return ref ? `${ref.chaId}\u0000${ref.chatId}` : null;
    };

    let {
        messages,
        currentCharacter,
        onReroll,
        unReroll,
        rerollBusy,
        currentUsername,
        userIcon,
        loadPages,
        windowEnd = null,
        userIconPortrait,
        onTrim,
        suspendTrim = false,
        capture = false,
        hasNewUnreadMessage = $bindable(false),
        revealing = $bindable(false),
        holding = $bindable(false),
    }: {
        messages: readonly DeepReadonly<Message>[];
        currentCharacter: AnyClientCharacter;
        onReroll: () => void;
        unReroll: () => void;
        rerollBusy?: boolean;
        currentUsername: string;
        userIcon: string;
        loadPages: number;
        windowEnd?: number | null;
        userIconPortrait?: boolean;
        onTrim?: (keep: number) => number | undefined;
        suspendTrim?: boolean;
        /** A screenshot of a bounded window (selected rows): treated as the unbounded window's capture. */
        capture?: boolean;
        hasNewUnreadMessage?: boolean;
        revealing?: boolean;
        /** Whether rows added above the view are still held out of the layout. */
        holding?: boolean;
    } = $props();

    const rerollRowId = $derived(
        chatWindow(currentChatRef())?.hasNewer ? null : messages.findLast((message) => !message.isComment)?.chatId,
    );
    const carrierId = $derived(rerollRowId && isRerollCarrier({ message: messages }, rerollRowId) ? rerollRowId : null);

    let chatBody: HTMLDivElement = $state();
    type RowUpdate = {
        message: string;
        isComment: boolean;
        messageGenerationInfo: Message["generationInfo"] | null;
        candidateCount: number;
        candidateIndex: number;
        candidateCarrier: boolean;
        rerollIcon: boolean;
        idx: number;
        messageId: string | undefined;
        absoluteChatIndex: number;
        isOptimizedStreamingMessage: boolean;
        streamingOptimizationMode: StreamingDisplayOptimizationMode;
        rawStreamingText: string;
        unfinished: boolean;
        name: string;
        img: string | Promise<string>;
    };
    type MountKey = { text: string | null; rest: string };
    type RowInput = {
        message: DeepReadonly<Message>;
        idx: number;
        messageId: string | undefined;
        absoluteChatIndex: number;
        streaming: boolean;
        optimized: boolean;
        mode: StreamingDisplayOptimizationMode;
    };
    type EditorPlace = {
        openId: number;
        top: number | "bottom";
        offset: number;
        inputs: number;
        anchor: ScrollAnchor | null;
    };
    type Row = {
        instance: {
            updateRow?: (update: Partial<RowUpdate>) => void;
            isEditing?: () => boolean;
            whenRendered?: () => Promise<void>;
            currentBody?: () => string | undefined;
        };
        element: HTMLDivElement;
        input: RowInput;
        armed: boolean;
        held: boolean;
        /** The instance whose render a held row last finished. */
        renderedInstance?: Row["instance"];
        /** The height held until the new body renders, including when an editor closes in place. */
        kept?: { height: number; scrollTop: number; inputs: number; editor?: EditorPlace | null };
        editorPlace?: EditorPlace;
        dispose: () => void;
    };
    const rows = new Map<string, Row>();
    const rowElements = new WeakMap<Element, Row>();
    // The rows are mounted by hand; they get this component's contexts (the chat screen's shared
    // stylesheets among them) explicitly rather than from whichever effect mounts them.
    const rowContexts = getAllContexts();
    const capturing = $derived(capture || loadPages === Infinity);
    const avatarThumb: 512 | undefined = $derived(settings.ui.theme === "cardboard" ? undefined : 512);

    // Mounting outlives the visibility batch: neither images nor its 1200 ms deadline arm rows.
    type MountBatch = { pending: Map<Row, Row["instance"]>; deferred: Row[] };
    let mountBatch: MountBatch | undefined;
    let mountTimer: ReturnType<typeof setTimeout>;
    let deferredFrame: number | undefined;
    // Svelte mounts armed rows in one flush before paint. Bound both mounting and the later
    // layout of ready rows, since several frames' worth of renders can finish together.
    const ROW_BATCH_SIZE = 6;

    /**
     * Mounts an opening's deferred older rows. An opening mounts its newest rows first (`firstStage`); once those
     * have rendered (`settleFirstStageRow`) or after 3 s, the rest are armed up to `ROW_BATCH_SIZE` per animation
     * frame, nearest the view first (`deferred` keeps the shown order, newest first), so a warm switch over many
     * cached rows does not mount them all in one task. Calling it while a frame is scheduled changes nothing.
     */
    function startDeferredArming() {
        clearTimeout(mountTimer);
        if (!mountBatch || deferredFrame !== undefined) return;
        deferredFrame = requestAnimationFrame(armDeferredChunk);
    }

    function armDeferredChunk() {
        deferredFrame = undefined;
        const batch = mountBatch;
        if (!batch) return;
        let armed = 0;
        while (armed < ROW_BATCH_SIZE && batch.deferred.length) {
            const row = batch.deferred.shift();
            if (!rowElements.has(row.element)) continue;
            row.armed = true;
            armed++;
        }
        if (batch.deferred.length) deferredFrame = requestAnimationFrame(armDeferredChunk);
        else mountBatch = undefined;
    }

    /**
     * Arms every remaining deferred row at once, for callers that need the rows laid out now: a render wait
     * (`whenRendered`), the reader's first wheel, touch, or press on the scroller, a capture or suspension, and a
     * diff that changes the shown rows (one that shows the same rows keeps the staging). `keep` limits the arming to
     * the rows that diff still shows.
     */
    function armDeferredRowsNow(keep?: ReadonlySet<Row>) {
        const batch = mountBatch;
        cancelDeferredRows();
        for (const row of batch?.deferred ?? []) {
            if (rowElements.has(row.element) && (!keep || keep.has(row))) row.armed = true;
        }
    }

    /** Drops the staging without arming anything: a replacement opening and teardown remove these rows anyway. */
    function cancelDeferredRows() {
        clearTimeout(mountTimer);
        cancelAnimationFrame(deferredFrame);
        deferredFrame = undefined;
        mountBatch = undefined;
    }

    async function settleFirstStageRow(batch: MountBatch, row: Row) {
        const instance = row.instance;
        batch.pending.set(row, instance);
        try {
            await tick();
            if (mountBatch !== batch || batch.pending.get(row) !== instance) return;
            await instance.whenRendered?.();
        } catch {
            // Failed renders must not strand the older rows either.
        }
        if (mountBatch !== batch || batch.pending.get(row) !== instance) return;
        batch.pending.delete(row);
        if (batch.pending.size === 0) startDeferredArming();
    }

    $effect(() => {
        const scroller = chatBody?.parentElement;
        if (!scroller) return;
        const events = ["wheel", "touchmove", "pointerdown"] as const;
        const armNow = () => armDeferredRowsNow();
        for (const event of events) scroller.addEventListener(event, armNow, { passive: true });
        return () => {
            for (const event of events) scroller.removeEventListener(event, armNow);
        };
    });

    // Rows added above the view (an opening's older rows, a loaded page) stay out of the layout
    // until they have rendered and the reader is not scrolling. Chrome finishes a running scroll
    // animation in this reversed scroller at its distance from the top, so content that grows
    // above the view mid-animation moves the reader up by the grown height.
    const heldRows = new Set<Row>();
    /**
     * The reader is scrolling: from a wheel, scroll, or touch event until `scrollend`, or until 400 ms pass
     * without another of them (the end where `scrollend` is missing), and while a finger is down.
     */
    let readerScrolling = false;
    let touching = false;
    let quietTimer: ReturnType<typeof setTimeout>;
    let releaseFrame: number | undefined;
    let gatedScroller: HTMLElement | undefined;
    // Non-passive: while it is registered, a new wheel or touch scroll waits for this thread, so
    // none can start between the decision to show rows and the commit of their growth.
    const scrollGate = () => {};

    function setScrollGate(on: boolean) {
        const scroller = on ? chatBody?.parentElement : gatedScroller;
        if (!scroller || on === (gatedScroller !== undefined)) return;
        for (const event of ["wheel", "touchstart"] as const) {
            if (on) scroller.addEventListener(event, scrollGate, { passive: false });
            else scroller.removeEventListener(event, scrollGate);
        }
        gatedScroller = on ? scroller : undefined;
    }

    function holdRow(row: Row) {
        row.held = true;
        row.element.classList.add("chat-row-held");
        heldRows.add(row);
        holding = true;
    }

    function showRow(row: Row) {
        row.held = false;
        row.element.classList.remove("chat-row-held");
        heldRows.delete(row);
        // Laid out uncontained first, so the containment observer measures its rendered size.
        row.element.classList.remove("far");
        if (row.instance) {
            observer?.unobserve(row.element);
            observer?.observe(row.element);
        }
    }

    /**
     * Near rows (`nearRows`) whose top is above the view keep their last measured height while the reader
     * scrolls (with `chat-row-locked`, `src/styles.css`), so growth from a late image or a re-render stays
     * out of the layout during the scroll animation. Their content sits at the row's bottom and overflows
     * at its top, the way such growth goes at rest in this reversed scroller, so the
     * release (with the held rows, after the scroll) moves nothing below the row's top. One pass per
     * scroll, at the reader's first wheel, touch move, or scroll key: rows that pass above the view later
     * in the same scroll are not locked.
     */
    const lockedRows = new Set<Row>();
    const nearRows = new Set<Row>();
    let lockPassDone = false;

    function lockRowsAboveView(scroller: HTMLElement) {
        if (lockPassDone || anchor || capturing || suspendTrim) return;
        lockPassDone = true;
        markScrolling();
        const viewTop = scroller.getBoundingClientRect().top;
        // Every read before the first write. The heights are the resize observer's, not a layout read.
        const locks: [Row, number][] = [];
        for (const row of nearRows) {
            const height = rowHeights.get(row.element);
            if (!height || !row.instance || row.held || row.kept || lockedRows.has(row) || isEditing(row)) continue;
            if (row.element.getBoundingClientRect().top < viewTop) locks.push([row, height]);
        }
        for (const [row, height] of locks) {
            lockedRows.add(row);
            row.element.style.height = `${height}px`;
            row.element.classList.add("chat-row-locked");
        }
    }

    function unlockRow(row: Row) {
        if (!lockedRows.delete(row)) return;
        row.element.style.height = "";
        row.element.classList.remove("chat-row-locked");
        // The containment observer skipped the locked row; let it measure the natural size.
        if (row.instance && !row.element.classList.contains("far")) {
            observer?.unobserve(row.element);
            observer?.observe(row.element);
        }
    }

    function unlockRows() {
        lockPassDone = false;
        for (const row of [...lockedRows]) unlockRow(row);
    }

    function releaseHeldRows() {
        cancelAnimationFrame(releaseFrame);
        releaseFrame = undefined;
        setScrollGate(false);
        for (const row of [...heldRows]) showRow(row);
        unlockRows();
        holding = false;
    }

    const rendered = (row: Row) => !!row.instance && row.renderedInstance === row.instance;

    function scheduleRelease() {
        if (releaseFrame !== undefined || readerScrolling || revealBatch || protectedOpeningRow) return;
        if (!lockedRows.size && ![...heldRows].some(rendered)) return;
        setScrollGate(true);
        // The compositor learns of the gate at the next commit, so the rows are shown a frame
        // later, and the gate is lifted a frame after their growth commits. A frame's input and
        // scroll events are dispatched before its animation frame callbacks, so a scroll that
        // started before the gate took effect is seen in time.
        const frame = (step: () => void) => {
            releaseFrame = requestAnimationFrame(() => {
                releaseFrame = undefined;
                step();
            });
        };
        const finish = () => {
            setScrollGate(false);
            scheduleRelease();
        };
        // Keep the gate through the last batch's commit. A new scroll pauses the release
        // even between batches, leaving settleScrolling to resume it.
        const showReadyRows = () => {
            if (readerScrolling) return frame(finish);
            unlockRows();
            let shown = 0;
            for (const row of heldRows) {
                if (!rendered(row)) continue;
                if (shown === ROW_BATCH_SIZE) return frame(showReadyRows);
                showRow(row);
                shown++;
            }
            holding = heldRows.size > 0;
            frame(finish);
        };
        frame(() => frame(showReadyRows));
    }

    async function settleRowRender(row: Row, instance: Row["instance"]) {
        try {
            await tick();
            if (row.instance !== instance || !rowElements.has(row.element)) return;
            await instance.whenRendered?.();
        } catch {
            // A failed render also releases the row's layout hold or opening anchor protection.
        }
        if (row.instance !== instance || !rowElements.has(row.element)) return;
        row.renderedInstance = instance;
        if (protectedOpeningRow === row) {
            applyAnchor();
            clearOpeningProtection();
        }
        const next = revealBatch?.rows[revealBatch.next];
        if (next?.row === row) {
            if (!row.held) settleRevealImages(next);
            advanceReveal();
        }
        if (row.held) scheduleRelease();
    }

    function settleScrolling() {
        clearTimeout(quietTimer);
        if (touching) return;
        readerScrolling = false;
        lockPassDone = false;
        scheduleRelease();
    }

    function markScrolling() {
        readerScrolling = true;
        clearTimeout(quietTimer);
        // Without scrollend (older Safari), quiet input counts as the end.
        quietTimer = setTimeout(settleScrolling, 400);
    }

    $effect(() => {
        const scroller = chatBody?.parentElement;
        if (!scroller) return;
        const settle = settleScrolling;
        const active = () => {
            if (!revealBatch) markScrolling();
        };
        // The last finger can leave the screen outside the scroller (a second finger started there), or
        // on a node a re-render detached, whose touchend reaches only the node itself.
        const lifted = (event: TouchEvent) => {
            if (!touching || event.touches.length > 0) return;
            touching = false;
            active();
        };
        const touch = (event: TouchEvent) => {
            if (revealBatch) return;
            touching = event.touches.length > 0;
            if (event.type === "touchstart") {
                // A TouchList is not iterable in every engine.
                const started = event.changedTouches;
                for (let i = 0; i < (started?.length ?? 0); i++) {
                    for (const end of ["touchend", "touchcancel"] as const)
                        started[i].target.addEventListener(end, lifted, { passive: true, once: true });
                }
            }
            active();
        };
        const events = ["wheel", "touchmove"] as const;
        for (const event of events) scroller.addEventListener(event, active, { passive: true });
        for (const event of ["touchstart", "touchend", "touchcancel"] as const)
            scroller.addEventListener(event, touch, { passive: true });
        for (const event of ["touchend", "touchcancel"] as const)
            window.addEventListener(event, lifted, { passive: true });
        scroller.addEventListener("scrollend", settle);
        return () => {
            clearTimeout(quietTimer);
            readerScrolling = false;
            touching = false;
            unlockRows();
            for (const event of events) scroller.removeEventListener(event, active);
            for (const event of ["touchstart", "touchend", "touchcancel"] as const)
                scroller.removeEventListener(event, touch);
            for (const event of ["touchend", "touchcancel"] as const) window.removeEventListener(event, lifted);
            scroller.removeEventListener("scrollend", settle);
        };
    });

    // Where the transcript stays while its content changes size. "start" keeps a row's top at the top
    // of the scroller, so the newest message reads from its start; "end" keeps the bottom, so a reply
    // being generated stays in view. Input that scrolls the transcript releases it to the reader.
    type ScrollAnchor = { mode: "start"; element: Element } | { mode: "end" };
    let anchor: ScrollAnchor | null = null;

    function updateAnchor(next: ScrollAnchor | null) {
        const previous = anchor;
        anchor = next;
        if (
            protectedOpeningRow &&
            (!next ||
                next.mode !== previous?.mode ||
                (next.mode === "start" && next.element !== protectedOpeningRow.element))
        ) {
            clearOpeningProtection();
        }
    }

    function applyAnchor(keepEditorsVisible = false) {
        const scroller = chatBody?.parentElement;
        if (!anchor || !scroller) return false;
        // An anchor places rows by their natural size.
        unlockRows();
        // A removed row (a deletion's, a reroll's, a write that gave the message a new id) hands
        // following over to the row that is newest now.
        if (anchor.mode === "start" && !anchor.element.isConnected) updateAnchor(latestAnchor() ?? { mode: "end" });
        let topOffset: number | undefined;
        if (anchor.mode === "start") {
            const rect = anchor.element.getBoundingClientRect();
            // The resize observer can align the row once its body gives it a height.
            if (!rect.height) return false;
            // Measured rather than scrollIntoView, which can also scroll the scroller's own ancestors
            // (the document, on mobile). The scroller is reversed: 0 is the bottom, and a row shorter
            // than the view leaves it there.
            topOffset = rect.top - scroller.getBoundingClientRect().top;
        }
        const offset = scroller.scrollTop;
        const target = topOffset === undefined ? 0 : Math.min(0, offset + topOffset);
        if (keepEditorsVisible && wouldClipEditor(scroller, target)) {
            updateAnchor(null);
            return false;
        }
        if (Math.abs(offset - target) >= 1) {
            scroller.scrollTop = target;
            knownOffset = scroller.scrollTop;
        } else {
            knownOffset = offset;
        }
        return true;
    }

    function setAnchor(next: ScrollAnchor | null) {
        updateAnchor(next);
        applyAnchor();
    }

    // The newest row, from its start, or the bottom while its message streams or waits empty for it.
    function latestAnchor(): ScrollAnchor | null {
        const element = chatBody?.firstElementChild;
        if (!element) return null;
        const tail = messages.at(-1);
        const waiting = tailGenerating && tail?.role === "char" && !tail.data;
        return tailStreamed || waiting ? { mode: "end" } : { mode: "start", element };
    }

    const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
    function isScrollKey(event: KeyboardEvent) {
        const target = event.target as HTMLElement | null;
        return (
            scrollKeys.has(event.key) &&
            !target?.closest?.("input, textarea, select, [contenteditable]") &&
            !(event.key === " " && target?.closest?.("button"))
        );
    }

    let openingScroller: HTMLElement | undefined;
    const blockOpeningTouch = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
    };
    const blockOpeningWheel = (event: WheelEvent) => {
        if (event.deltaY !== 0 && !event.ctrlKey) event.preventDefault();
    };
    const blockOpeningKey = (event: KeyboardEvent) => {
        if (isScrollKey(event)) event.preventDefault();
    };

    function setOpeningScrollGuard(scroller?: HTMLElement) {
        if (openingScroller) {
            openingScroller.classList.remove("chat-opening");
            openingScroller.removeEventListener("wheel", blockOpeningWheel);
            openingScroller.removeEventListener("touchmove", blockOpeningTouch);
            openingScroller.removeEventListener("keydown", blockOpeningKey);
        }
        openingScroller = scroller;
        if (scroller) {
            scroller.classList.add("chat-opening");
            scroller.addEventListener("wheel", blockOpeningWheel, { passive: false });
            scroller.addEventListener("touchmove", blockOpeningTouch, { passive: false });
            scroller.addEventListener("keydown", blockOpeningKey);
        }
    }

    $effect(() => {
        const body = chatBody;
        const scroller = body?.parentElement;
        if (!scroller) return;
        const release = () => {
            if (revealBatch) return;
            readerInputs++;
            // At the visibility deadline, an empty newest shell still needs its first alignment.
            if (protectedOpeningRow && anchor) return;
            updateAnchor(null);
        };
        // Input that can start a scroll animation; a scrollbar drag places the view directly.
        const animatedScroll = () => {
            if (revealBatch) return;
            release();
            lockRowsAboveView(scroller);
        };
        // A sideways wheel does not scroll the transcript; a Ctrl wheel zooms.
        const wheel = (event: WheelEvent) => {
            if (event.deltaY === 0) return;
            if (event.ctrlKey) release();
            else animatedScroll();
        };
        // Only a press on the scroller itself (its scrollbar); a click in a row or the composer does not scroll.
        const pointer = (event: PointerEvent) => {
            if (event.target === scroller) release();
        };
        const key = (event: KeyboardEvent) => {
            if (isScrollKey(event)) animatedScroll();
        };
        scroller.addEventListener("wheel", wheel, { passive: true });
        scroller.addEventListener("touchmove", animatedScroll, { passive: true });
        scroller.addEventListener("pointerdown", pointer, { passive: true });
        scroller.addEventListener("keydown", key);
        // Rows render their markdown and images after mounting; the viewport can resize too. Both run
        // before paint, so the anchored position never shows out of place.
        const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => applyAnchor());
        resize?.observe(scroller);
        resize?.observe(body);
        return () => {
            resize?.disconnect();
            scroller.removeEventListener("wheel", wheel);
            scroller.removeEventListener("touchmove", animatedScroll);
            scroller.removeEventListener("pointerdown", pointer);
            scroller.removeEventListener("keydown", key);
        };
    });

    type RevealRow = { row: Row; imagesSettled?: boolean; wait?: AbortController };
    type RevealBatch = { rows: RevealRow[]; next: number };
    let revealBatch: RevealBatch | undefined;
    let revealTimer: ReturnType<typeof setTimeout>;
    let revealFrame: number | undefined;
    let protectedOpeningRow: Row | undefined;

    function clearOpeningProtection() {
        if (!protectedOpeningRow) return;
        protectedOpeningRow = undefined;
        scheduleRelease();
    }

    function finishReveal(align = true) {
        clearTimeout(revealTimer);
        cancelAnimationFrame(revealFrame);
        revealFrame = undefined;
        const batch = revealBatch;
        if (!align) clearOpeningProtection();
        if (!batch) return;
        if (align && anchor && !capturing && !suspendTrim) applyAnchor();
        revealBatch = undefined;
        for (const entry of batch.rows) {
            entry.wait?.abort();
            entry.row.element.classList.remove("chat-row-pending");
        }
        setOpeningScrollGuard();
        revealing = false;
        if (align) scheduleRelease();
    }

    function advanceReveal() {
        if (!revealBatch || revealFrame !== undefined) return;
        revealFrame = requestAnimationFrame(() => {
            revealFrame = undefined;
            const batch = revealBatch;
            if (!batch) return;
            const scroller = chatBody.parentElement;
            while (batch.next < batch.rows.length) {
                const entry = batch.rows[batch.next];
                // Removed rows no longer hold up the newest-to-oldest prefix.
                if (!rowElements.has(entry.row.element)) {
                    batch.next++;
                    continue;
                }
                if (!rendered(entry.row)) return;
                if (entry.row.held) {
                    showRow(entry.row);
                    holding = heldRows.size > 0;
                }
                settleRevealImages(entry);
                if (!entry.imagesSettled) return;
                entry.row.element.classList.remove("chat-row-pending");
                batch.next++;
                applyAnchor();
                // Within a pixel: the start anchor's whole-pixel scrollTop can leave the newest row's
                // fractional top just below the scroller's, and the row above it is off screen, its
                // lazy images unloaded, so waiting on it would hold the reveal until the deadline.
                const top = scroller?.getBoundingClientRect().top;
                if (top !== undefined && entry.row.element.getBoundingClientRect().top < top + 1) {
                    finishReveal();
                    return;
                }
            }
            finishReveal();
        });
    }

    // Waits for the row's unfinished images that intersect the transcript's view. Lazy images outside
    // it (further down a tall newest row, or detached by a re-render) do not load while the row is
    // hidden, and loading later they cannot move what is shown: the anchor holds the view.
    function waitForViewImages(images: HTMLImageElement[], root: Element | null, signal: AbortSignal) {
        return new Promise<void>((resolve) => {
            // An image leaves this map when it finishes; until then it holds its latest intersection,
            // or undefined before its first observation.
            const waiting = new Map<HTMLImageElement, boolean | undefined>();
            const observer =
                typeof IntersectionObserver === "undefined"
                    ? undefined
                    : new IntersectionObserver(
                          (entries) => {
                              for (const entry of entries) {
                                  const image = entry.target as HTMLImageElement;
                                  if (waiting.has(image)) waiting.set(image, entry.isIntersecting);
                              }
                              check();
                          },
                          { root },
                      );
            const finish = (event: Event) => {
                const image = event.target as HTMLImageElement;
                image.removeEventListener("load", finish);
                image.removeEventListener("error", finish);
                observer?.unobserve(image);
                waiting.delete(image);
                check();
            };
            const done = () => {
                observer?.disconnect();
                for (const image of waiting.keys()) {
                    image.removeEventListener("load", finish);
                    image.removeEventListener("error", finish);
                }
                waiting.clear();
                signal.removeEventListener("abort", done);
                resolve();
            };
            // Without an observer every unfinished image counts as in view.
            function check() {
                if (signal.aborted || [...waiting.values()].every((intersecting) => intersecting === false)) done();
            }
            for (const image of images) {
                if (image.complete) continue;
                waiting.set(image, observer ? undefined : true);
                image.addEventListener("load", finish);
                image.addEventListener("error", finish);
                observer?.observe(image);
            }
            signal.addEventListener("abort", done, { once: true });
            check();
        });
    }

    function settleRevealImages(entry: RevealRow) {
        if (entry.wait || entry.imagesSettled) return;
        const images = [...entry.row.element.querySelectorAll("img")].filter((image) => !image.complete);
        if (!images.length) {
            entry.imagesSettled = true;
            return;
        }
        // The row is in layout now. Measure image intersections after restoring the opening's position.
        applyAnchor();
        const wait = new AbortController();
        entry.wait = wait;
        const settled = () => {
            if (wait.signal.aborted) return;
            entry.wait = undefined;
            entry.imagesSettled = true;
            advanceReveal();
        };
        void waitForViewImages(images, chatBody.parentElement, wait.signal).then(settled, settled);
    }

    /**
     * Reveals rendered rows newest first, laying out just enough to fill the view and waiting for their in-view
     * images. The deadline lifts the mask; older rows keep their layout holds and an unrendered newest row
     * keeps its anchor through the first render.
     */
    function startReveal(shown: Row[]) {
        if (capturing || suspendTrim) return;
        cancelAnimationFrame(releaseFrame);
        releaseFrame = undefined;
        setScrollGate(false);
        clearTimeout(quietTimer);
        touching = false;
        readerScrolling = false;
        lockPassDone = false;
        const batch: RevealBatch = { rows: shown.map((row) => ({ row })), next: 0 };
        revealBatch = batch;
        revealing = true;
        for (const entry of batch.rows) entry.row.element.classList.add("chat-row-pending");
        const scroller = chatBody.parentElement;
        setOpeningScrollGuard(scroller ?? undefined);
        if (scroller) scroller.scrollTop = 0;
        knownOffset = 0;
        revealTimer = setTimeout(() => {
            const newest = batch.rows.find((entry) => rowElements.has(entry.row.element))?.row;
            if (
                newest &&
                newest.element === chatBody.firstElementChild &&
                anchor &&
                (anchor.mode === "end" || anchor.element === newest.element || !anchor.element.isConnected) &&
                !rendered(newest)
            ) {
                protectedOpeningRow = newest;
            }
            finishReveal();
        }, 1200);
    }

    // A capture or a suspension (a screenshot, a message jump) shows every mounted row at once and releases the
    // anchor. While `suspendTrim` holds, a new reply never anchors again (with auto-scroll on it sets the indicator).
    $effect(() => {
        if (capturing || suspendTrim) {
            updateAnchor(null);
            armDeferredRowsNow();
            finishReveal(false);
            releaseHeldRows();
        }
    });
    // Names and images update in place; only character identity and portrait affect mounting.
    // Callbacks and the simple character are captured at mount.
    const context = $derived({
        character: currentCharacter,
        image: currentCharacter.image,
        name: currentCharacter.name,
        portrait: (currentCharacter as ClientCharacter).largePortrait ?? false,
        userIcon,
        currentUsername,
        userIconPortrait: userIconPortrait ?? false,
    });

    function isEditing(row: Row) {
        return !!(
            row.instance?.isEditing?.() || row.element.querySelector(".message-edit-area, .partial-edit-overlay")
        );
    }

    /**
     * The containment observer: a row farther than two view heights from the view gets `far`
     * (`content-visibility: auto`, `src/styles.css`), except a held row, a row with an open editor, and every
     * row during a capture.
     */
    let observer: IntersectionObserver | undefined;
    // The first observation follows layout. Use that measured block size as the fallback too:
    // browsers need not remember a size rendered before content-visibility became auto.
    $effect(() => {
        const body = chatBody;
        const capture = capturing;
        if (!body || typeof IntersectionObserver === "undefined") return;
        const root = body.parentElement;
        const observe = () => {
            observer?.disconnect();
            observer = new IntersectionObserver(
                (entries) => {
                    for (const entry of entries) {
                        const element = entry.target as HTMLDivElement;
                        const row = rowElements.get(element);
                        // A held row has no layout yet; it is observed again when shown.
                        if (!row || row.held) continue;
                        if (entry.isIntersecting) nearRows.add(row);
                        else nearRows.delete(row);
                        if (!lockedRows.has(row) && !element.classList.contains("far")) {
                            const style = getComputedStyle(element);
                            const blockSize =
                                entry.boundingClientRect.height -
                                parseFloat(style.borderTopWidth) -
                                parseFloat(style.borderBottomWidth) -
                                parseFloat(style.paddingTop) -
                                parseFloat(style.paddingBottom);
                            element.style.containIntrinsicBlockSize = `auto ${Math.max(0, blockSize)}px`;
                        }
                        element.classList.toggle("far", !capture && !entry.isIntersecting && !isEditing(row));
                    }
                },
                { root, rootMargin: `${2 * (root?.clientHeight ?? 0)}px 0px` },
            );
            for (const row of rows.values()) {
                if (capture) row.element.classList.remove("far");
                if (row.instance) observer.observe(row.element);
            }
        };
        observe();
        const refresh = (element: Element) => {
            const row = rowElements.get(element);
            if (!row?.instance) return;
            row.element.classList.remove("far");
            observer?.unobserve(element);
            observer?.observe(element);
        };
        // The first layout may precede async markdown. Re-observe just the rows whose content
        // changed, after they have laid out uncontained. Otherwise a far row remembers the empty
        // body height and jumps when its parsed text first enters the viewport. Stream chunks
        // produce records only for their own row; this never walks all mounted rows per chunk.
        const mutations = new MutationObserver((records) => {
            const changed = new Set<Element>();
            for (const record of records) {
                const target = record.target instanceof Element ? record.target : record.target.parentElement;
                if (record.type === "attributes" && rowElements.has(target)) continue;
                const element = target?.closest(".chat-message-container");
                if (element) changed.add(element);
            }
            for (const element of changed) refresh(element);
        });
        mutations.observe(body, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["class", "style", "src"],
        });
        const loaded = (event: Event) => {
            const element = (event.target as Element)?.closest?.(".chat-message-container");
            if (element) refresh(element);
        };
        body.addEventListener("load", loaded, true);
        const resize =
            typeof ResizeObserver === "undefined"
                ? undefined
                : new ResizeObserver(() => {
                      observe();
                  });
        if (root) resize?.observe(root);
        return () => {
            resize?.disconnect();
            mutations.disconnect();
            body.removeEventListener("load", loaded, true);
            observer?.disconnect();
            observer = undefined;
        };
    });

    // Every row's height as of the last layout. A remount cannot measure it: by then the old `Chat` may
    // already have dropped its body (a reload pointer replaces `ChatBody` first), and a layout forced in
    // that state would itself set off the browser's scroll anchoring.
    const rowHeights = new WeakMap<Element, number>();
    const rowSizes =
        typeof ResizeObserver === "undefined"
            ? undefined
            : new ResizeObserver((entries) => {
                  for (const entry of entries) {
                      // A locked height is not the row's own.
                      const row = rowElements.get(entry.target);
                      if (row && lockedRows.has(row)) continue;
                      rowHeights.set(entry.target, entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
                  }
              });
    // The scroll offset as of the last scroll event, for the same reason: reading it forces a layout.
    // A scroller that never scrolled is at 0, the bottom.
    let knownOffset = 0;
    // Rows whose kept height still waits for a render, and the reader's scroll inputs so far.
    const keptRows = new Set<Row>();
    let readerInputs = 0;
    let lastScrollInput = 0;
    $effect(() => {
        const scroller = chatBody?.parentElement;
        if (!scroller) return;
        const moved = () => {
            const offset = scroller.scrollTop;
            if (revealBatch || (protectedOpeningRow && anchor)) {
                if (!revealBatch && offset !== knownOffset) markScrolling();
                if (!applyAnchor()) {
                    if (offset !== 0) scroller.scrollTop = 0;
                    knownOffset = scroller.scrollTop;
                }
                return;
            }
            // An anchor write can deliver its scroll event after the reveal has finished.
            if (offset !== knownOffset || readerScrolling) markScrolling();
            if (offset !== knownOffset) lastScrollInput = readerInputs;
            knownOffset = offset;
        };
        scroller.addEventListener("scroll", moved, { passive: true });
        return () => scroller.removeEventListener("scroll", moved);
    });

    let latestEditorOpen = 0;

    async function openInlineEditor(row: Row, reveal = true) {
        const openId = ++latestEditorOpen;
        const scroller = chatBody?.parentElement;
        if (!scroller || capturing || suspendTrim) return;
        // The place is the row's natural top; unlocking moves nothing below it.
        unlockRow(row);
        const offset = scroller.scrollTop;
        const place: EditorPlace = {
            openId,
            top:
                offset >= 0 ? "bottom" : row.element.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
            offset,
            inputs: readerInputs,
            anchor: null,
        };
        row.editorPlace = place;
        await tick();
        const area = row.element.querySelector<HTMLTextAreaElement>("textarea.message-edit-area");
        if (row.editorPlace !== place || place.openId !== latestEditorOpen || !area || !row.element.isConnected) return;
        if (reveal) {
            applyAnchor();
            const view = scroller.getBoundingClientRect();
            const rect = area.getBoundingClientRect();
            const delta =
                rect.top < view.top
                    ? Math.floor(rect.top - view.top)
                    : Math.max(0, Math.ceil(rect.bottom - view.bottom));
            if (rect.height <= view.height && delta && !revealBatch && !(protectedOpeningRow && anchor)) {
                // Only yield an existing anchor if it would clip the editor. The opening's mask still owns its view.
                place.anchor = anchor;
                updateAnchor(null);
                scroller.scrollTop += delta;
            }
        }
        // A queued scroll from mounting or revealing the field is part of opening it.
        place.offset = scroller.scrollTop;
        knownOffset = place.offset;
    }

    function closeInlineEditor(row: Row) {
        const place = row.editorPlace;
        row.editorPlace = undefined;
        const scroller = chatBody?.parentElement;
        if (!place || !scroller || capturing || suspendTrim) return;
        const ownsPlace = place.openId === latestEditorOpen;
        // Only transcript movement counts: a wheel inside the field may scroll just the editor.
        // Check the live offset too in case the last scroll event is still queued.
        if (
            ownsPlace &&
            (lastScrollInput > place.inputs || (readerInputs !== place.inputs && scroller.scrollTop !== place.offset))
        )
            return;
        // Saving can remount Chat. Its replacement finishes this same hold once the saved body renders.
        if (keepRowHeight(row, row.element.getBoundingClientRect().height)) {
            // A superseded editor still holds its height so a save remount cannot apply its usual correction.
            row.kept.editor = ownsPlace ? place : null;
            void settleRowHeight(row, row.instance);
        }
    }

    function wouldClipEditor(scroller: HTMLElement, target: number) {
        const fields = chatBody.querySelectorAll<HTMLTextAreaElement>("textarea.message-edit-area");
        if (!fields.length) return false;
        const view = scroller.getBoundingClientRect();
        const reachable = Math.min(0, Math.max(scroller.clientHeight - scroller.scrollHeight, target));
        const shift = scroller.scrollTop - reachable;
        const visibleHeight = (top: number, bottom: number) =>
            Math.max(0, Math.min(view.bottom, bottom) - Math.max(view.top, top));
        for (const field of fields) {
            const { top, bottom } = field.getBoundingClientRect();
            if (visibleHeight(top + shift, bottom + shift) < visibleHeight(top, bottom)) return true;
        }
        return false;
    }

    /**
     * Keeps a row's height while its `Chat` is mounted again (a text change, a stream's end, a reload),
     * until an instance has rendered. Without it the row is only its shell for a frame or more, the
     * browser's scroll anchoring moves a reader near the bottom there, and nothing brings them back. A
     * remount during the wait keeps the first height and offset; a row never laid out keeps nothing.
     */
    function keepRowHeight(row: Row, height = rowHeights.get(row.element)) {
        if (row.kept) return true;
        if (!height) return false;
        row.kept = { height, scrollTop: knownOffset, inputs: readerInputs };
        keptRows.add(row);
        row.element.style.minHeight = `${height}px`;
        return true;
    }

    /**
     * Lets the row take its new height once this instance has rendered, and puts its top back where it
     * was when the new text is longer or shorter: in this reversed scroller a row's bottom stays and its
     * top moves by the difference. The browser's anchoring does not do that: the remount removed its
     * anchor node, and a `min-height` change on the row suppresses it for that layout. An editor close
     * restores the place from before it opened. Other remounts skip rows above the view and offsets
     * that changed meanwhile. The active anchor and intervening scroll input take precedence.
     */
    async function settleRowHeight(row: Row, instance: Row["instance"]) {
        try {
            await tick();
            await instance.whenRendered?.();
        } catch {
            // A failed render must not keep the old height.
        }
        // A later remount waits for its own instance.
        const kept = row.kept;
        if (row.instance !== instance || !kept) return;
        row.kept = undefined;
        keptRows.delete(row);
        row.element.style.minHeight = "";
        const scroller = chatBody?.parentElement;
        if (anchor || kept.inputs !== readerInputs || !scroller || !row.element.isConnected) return;
        if (
            kept.editor === null ||
            (kept.editor && (kept.editor.openId !== latestEditorOpen || capturing || suspendTrim))
        )
            return;
        // Measured before the offset is read: this layout is where the browser's anchoring answers.
        let rect = row.element.getBoundingClientRect();
        let offset = scroller.scrollTop;
        if (kept.editor) {
            if (kept.editor.anchor) {
                updateAnchor(kept.editor.anchor);
                applyAnchor(true);
                return;
            }
            const target =
                kept.editor.top === "bottom"
                    ? 0
                    : offset + rect.top - scroller.getBoundingClientRect().top - kept.editor.top;
            if (wouldClipEditor(scroller, target)) return;
            scroller.scrollTop = target;
        } else {
            if (offset !== kept.scrollTop || rect.bottom <= scroller.getBoundingClientRect().top) return;
            // A locked row still shows the kept height and the correction needs its natural one. While
            // the reader scrolls it stays locked and grows upward at the release instead.
            if (lockedRows.has(row)) {
                if (readerScrolling) return;
                unlockRow(row);
                rect = row.element.getBoundingClientRect();
                offset = scroller.scrollTop;
            }
            if (rect.bottom <= scroller.getBoundingClientRect().top || Math.abs(rect.height - kept.height) < 1) return;
            scroller.scrollTop = offset + kept.height - rect.height;
        }
        knownOffset = scroller.scrollTop;
        // The rows of the same flush that still wait were kept at the offset this one replaced.
        for (const other of keptRows) if (other.kept.scrollTop === offset) other.kept.scrollTop = knownOffset;
    }

    /**
     * An `$effect.root` for one row. Rows created in one run of the structural effect must not share a parent effect:
     * Svelte before 5.61 keeps such roots linked as neighbours after that effect runs again, and a later flush of
     * several rows then leaves most of them marked as queued, so that nothing reaches those rows any more. Here each
     * root has a parent of its own, which its cleanup keeps Svelte from dropping.
     */
    function rowRoot(run: () => void): () => void {
        let dispose: () => void;
        $effect.pre(() => {
            dispose = $effect.root(run);
            return () => {};
        });
        return dispose;
    }

    function createRow(input: RowInput, initiallyArmed: boolean, held: boolean, ref: ChatRef | null): Row {
        const element = document.createElement("div");
        element.classList.add("chat-message-container");
        let currentInput = $state.raw(input);
        let armed = $state(initiallyArmed);
        const row: Row = {
            held: false,
            element,
            get input() {
                return currentInput;
            },
            set input(value) {
                currentInput = value;
            },
            get armed() {
                return armed;
            },
            set armed(value) {
                armed = value;
            },
            instance: undefined,
            dispose: () => {},
        };
        rowElements.set(element, row);
        nearRows.add(row);
        rowSizes?.observe(element, { box: "border-box" });
        if (held) holdRow(row);
        row.dispose = rowRoot(() => {
            let mountKey: MountKey | undefined;
            let mountedCharacter: AnyClientCharacter;
            let imageSource: string | undefined;
            let imageThumb: 512 | undefined;
            let sent: RowUpdate | undefined;
            /** The mounted instance's last text came while the row was held: leaving the hold is an update too. */
            let mountedHeld = false;
            /** The row's last update brought a part of a reply (`part` below). */
            let mountedPart = false;
            const rowStreamed = $derived(isMessageStreamed(ref, row.input.message.chatId));
            const rowLocked = $derived(isMessageLocked(ref, row.input.message.chatId));
            // A whole reply its generation still locks (`Chat.svelte`'s `held`, by the same rule). Its text changes
            // (a continue's acceptance, the tail's writes) and its release reach the mounted instance as updates, so
            // its body keeps the render it showed; a new instance would have none and show the loading markup.
            const wholeReplyHeld = $derived(row.input.message.data !== "" && rowLocked && !rowStreamed);
            $effect(() => {
                if (!row.armed) return;
                const { message, idx, messageId, absoluteChatIndex, streaming, optimized, mode } = row.input;
                const replyHeld = wholeReplyHeld;
                const ctx = context;
                const data = message.data;
                // The text is a part of a reply: a generation streams it, on this device or on another one, or has ended
                // and its last text is still to come, to the chat or from the chat to this row.
                const part =
                    rowStreamed ||
                    (mountedPart &&
                        (awaitsLastText(ref) || (heldMessageById(ref, messageId) ?? message).data !== data));
                const portrait = message.role === "user" ? ctx.userIconPortrait : ctx.portrait;
                const key: MountKey = {
                    text: streaming || replyHeld ? null : data,
                    // Keep disabled's historical by-content comparison, even for legacy object values.
                    rest: JSON.stringify([
                        portrait,
                        message.disabled ?? false,
                        chatRowReload(reloadChatKey(message.chatId, idx)),
                        message.role,
                    ]),
                };
                const nextImageSource = message.role === "user" ? ctx.userIcon : ctx.image;
                const nextImageThumb = avatarThumb;
                const next: RowUpdate = {
                    message: data,
                    isComment: message.isComment ?? false,
                    messageGenerationInfo: message.generationInfo ?? null,
                    candidateCount: message.candidates?.length ?? 1,
                    candidateIndex: message.selected ?? 0,
                    candidateCarrier: message.chatId === carrierId,
                    rerollIcon: message.chatId === rerollRowId,
                    idx,
                    messageId,
                    absoluteChatIndex,
                    isOptimizedStreamingMessage: optimized,
                    streamingOptimizationMode: mode,
                    rawStreamingText: data,
                    unfinished: part,
                    name: message.role === "user" ? ctx.currentUsername : ctx.name,
                    // Reuse the resolved/pending image on text and name updates, including every
                    // stream chunk. A changed source or size class updates the portrait without remounting Chat.
                    img: untrack(() =>
                        sent && imageSource === nextImageSource && imageThumb === nextImageThumb
                            ? sent.img
                            : getCharImage(nextImageSource, "css", nextImageThumb),
                    ),
                };
                untrack(() => {
                    if (
                        mountKey &&
                        (mountKey.text === key.text || replyHeld || mountedHeld) &&
                        mountKey.rest === key.rest &&
                        mountedCharacter === ctx.character
                    ) {
                        const update: Partial<RowUpdate> = {};
                        for (const field of Object.keys(next) as (keyof RowUpdate)[]) {
                            if (sent[field] !== next[field]) (update as Record<string, unknown>)[field] = next[field];
                        }
                        if (Object.keys(update).length) row.instance.updateRow?.(update);
                    } else {
                        // The text of a reply in the making stays until the next one has rendered (`kept` waits for it too).
                        let previousBody =
                            mountedPart || mountedHeld || row.kept ? row.instance?.currentBody?.() : undefined;
                        const kept = !!row.instance && keepRowHeight(row);
                        if (row.instance) unmount(row.instance);
                        element.classList.remove("far");
                        row.instance = mount(Chat, {
                            target: element,
                            context: rowContexts,
                            props: {
                                ...next,
                                chatRef: ref,
                                // Another reply can cost money: only the row that has the arrows now may ask for one.
                                onReroll: () => row.input.messageId === rerollRowId && onReroll(),
                                unReroll: () => row.input.messageId === rerollRowId && unReroll(),
                                onOpenInlineEditor: (reveal) => void openInlineEditor(row, reveal),
                                onCloseInlineEditor: () => closeInlineEditor(row),
                                onEditing: () => unlockRow(row),
                                get rerollBusy() {
                                    return rerollBusy;
                                },
                                get previousBody() {
                                    return previousBody;
                                },
                                character: createSimpleCharacter(ctx.character),
                                largePortrait: portrait,
                                role: message.role,
                                disabled: message.disabled ?? false,
                            },
                        });
                        previousBody = undefined; // It is only for the body that this mount made.
                        if (kept) void settleRowHeight(row, row.instance);
                        if (mountBatch?.pending.has(row)) void settleFirstStageRow(mountBatch, row);
                        // A replacement instance must settle again while its row is still hidden.
                        const pending = revealBatch?.rows.slice(revealBatch.next).find((entry) => entry.row === row);
                        if (pending) {
                            pending.wait?.abort();
                            pending.wait = undefined;
                            pending.imagesSettled = false;
                        }
                        if (row.held || pending || protectedOpeningRow === row) void settleRowRender(row, row.instance);
                        observer?.unobserve(element);
                        observer?.observe(element);
                    }
                    // Keep the latest equal string after a reload on the same-string comparison path.
                    mountKey = key;
                    mountedHeld = replyHeld;
                    mountedPart = part;
                    mountedCharacter = ctx.character;
                    imageSource = nextImageSource;
                    imageThumb = nextImageThumb;
                    sent = next;
                });
            });
        });
        return row;
    }

    // Detach the offscreen tail in one structural update, then dispose its component instances in
    // small frame budgets. They cannot be interacted with once detached; editor guards run before
    // detachment. Keeping teardown separate avoids repeating the full diff on every removal frame.
    const retired = new Set<Row["instance"]>();
    let retireFrame: number;
    function disposeRetired() {
        const deadline = performance.now() + 4;
        for (const instance of retired) {
            retired.delete(instance);
            unmount(instance);
            if (performance.now() >= deadline) break;
        }
        retireFrame = retired.size ? requestAnimationFrame(disposeRetired) : undefined;
    }

    function removeRow(row: Row, defer = false) {
        row.dispose();
        lockedRows.delete(row);
        keptRows.delete(row);
        rowSizes?.unobserve(row.element);
        nearRows.delete(row);
        observer?.unobserve(row.element);
        rowElements.delete(row.element);
        row.element.remove();
        if (mountBatch) {
            const wasPending = mountBatch.pending.delete(row);
            const deferredIndex = mountBatch.deferred.indexOf(row);
            if (deferredIndex !== -1) mountBatch.deferred.splice(deferredIndex, 1);
            if (mountBatch.pending.size === 0 && mountBatch.deferred.length === 0) cancelDeferredRows();
            else if (wasPending && mountBatch.pending.size === 0) startDeferredArming();
        }
        if (heldRows.delete(row)) holding = heldRows.size > 0;
        if (protectedOpeningRow === row) clearOpeningProtection();
        const pending = revealBatch?.rows.find((entry) => entry.row === row);
        if (pending) {
            pending.wait?.abort();
            row.element.classList.remove("chat-row-pending");
            advanceReveal();
        }
        if (!row.instance) return;
        if (defer) {
            retired.add(row.instance);
            retireFrame ??= requestAnimationFrame(disposeRetired);
        } else {
            unmount(row.instance);
        }
    }

    // Track the array independently of the window/reload/context diff. Text is never an input.
    const activeStreamingIndex = $derived.by(() => {
        void messages.length;
        const chatId = selectedChatId(currentCharacter.chaId);
        const entry = chatId === null ? null : streamingEntry({ chaId: currentCharacter.chaId, chatId });
        if (entry === null || entry.mode === "off") return -1;
        const position = messagePositionOf({ chaId: currentCharacter.chaId, chatId }, entry.messageId);
        if (messages[position]?.chatId === entry.messageId) return position;
        return messages.findIndex((message) => message.chatId === entry.messageId);
    });

    function updateChatBody(
        structure: readonly DeepReadonly<Message>[],
        ref: ChatRef | null,
        streamingId: string | null,
        mode: StreamingDisplayOptimizationMode,
        streamingIndex: number,
        window: number,
        folded: number,
        deferRemoval: boolean,
        end: number | null = null,
    ): boolean {
        const chatKey = ref ? `${ref.chaId}\u0000${ref.chatId}` : "";
        let loadStart = end === null ? structure.length - 1 : Math.min(end, structure.length - 1);
        let loadEnd = loadStart + 1 - window;
        if (folded !== -1) {
            loadStart = folded;
            loadEnd = Math.max(0, folded - window);
        }
        const inputs: { key: string; input: RowInput }[] = [];
        const shownKeys = new Set<string>();
        const startIndex = chatWindow(ref)?.startIndex ?? 0;
        for (let i = loadStart; i >= Math.max(0, loadEnd); i--) {
            const message = structure[i];
            if (!message) continue;
            let key = `${chatKey}\u0000${message.chatId ?? `#${i}`}`;
            if (shownKeys.has(key)) key = `${key}\u0000#${i}`;
            shownKeys.add(key);
            const streaming = streamingId !== null && message.role === "char" && message.chatId === streamingId;
            const input: RowInput = {
                message,
                idx: i,
                messageId: message.chatId,
                absoluteChatIndex: startIndex + i,
                streaming,
                optimized: streaming && i === streamingIndex,
                mode,
            };
            inputs.push({ key, input });
        }
        // Decide deferral before creating effects, including duplicate-id fallback keys.
        const opening = inputs.length > 0 && inputs.every(({ key }) => !rows.has(key));
        // A diff that shows the same rows (a reload, as a module change makes right after a switch,
        // or a context or mode change) keeps an opening's staging; any other diff arms its rows.
        const sameRows = inputs.length === rows.size && inputs.every(({ key }) => rows.has(key));
        // A replacement opening removes the old rows, so their deferred rows are dropped rather than mounted.
        if (opening) cancelDeferredRows();
        else if (!sameRows && mountBatch) {
            const kept = new Set<Row>();
            for (const { key } of inputs) {
                const row = rows.get(key);
                if (row) kept.add(row);
            }
            armDeferredRowsNow(kept);
        }
        if (opening || !inputs.length) finishReveal(false);
        let firstStage = inputs.length;
        // Rows older than every row already shown come in above the view: an opening's older
        // rows, or a loaded page. They are held until rendered and the reader stops scrolling.
        let holdFrom = inputs.length;
        if (!opening && !capturing && !suspendTrim) {
            let oldestShown = -1;
            inputs.forEach(({ key }, index) => {
                if (rows.has(key)) oldestShown = index;
            });
            if (oldestShown !== -1) holdFrom = oldestShown + 1;
        }
        if (opening && !capturing && !suspendTrim) {
            const height = chatBody.parentElement?.clientHeight ?? 0;
            firstStage = 0;
            let estimated = 0;
            while (
                firstStage < inputs.length &&
                firstStage < ROW_BATCH_SIZE &&
                (firstStage < 3 || !height || estimated < height)
            ) {
                // Cheap opening-only estimate: 48px shell plus text, capped at 480px per row.
                estimated += Math.min(480, 48 + inputs[firstStage].input.message.data.length * 0.2);
                firstStage++;
            }
            holdFrom = 1;
        }
        const shown: Row[] = [];
        for (const { key, input } of inputs) {
            let row = rows.get(key);
            if (!row) {
                row = createRow(input, shown.length < firstStage, shown.length >= holdFrom, ref);
                rows.set(key, row);
            } else if (Object.keys(input).some((field) => input[field] !== row.input[field])) {
                row.input = input;
            }
            shown.push(row);
        }
        for (const [key, row] of rows) {
            if (!shownKeys.has(key)) {
                removeRow(row, deferRemoval);
                rows.delete(key);
            }
        }
        let previous: Element | null = null;
        for (const row of shown) {
            const expected = previous ? previous.nextElementSibling : chatBody.firstElementChild;
            if (expected !== row.element) chatBody.insertBefore(row.element, expected);
            previous = row.element;
        }
        if (shown[0] !== protectedOpeningRow) clearOpeningProtection();
        // Arming continues nearest the view first after a same-rows diff that reorders them.
        if (!opening && mountBatch) {
            const deferred = new Set(mountBatch.deferred);
            mountBatch.deferred = shown.filter((row) => deferred.has(row));
        }
        // Only a wholly new window (opening/switching chats) gets a reveal batch.
        if (opening) {
            if (firstStage < shown.length) {
                mountBatch = {
                    pending: new Map(shown.slice(0, firstStage).map((row) => [row, undefined])),
                    deferred: shown.slice(firstStage),
                };
                mountTimer = setTimeout(startDeferredArming, 3000);
            }
            startReveal(shown);
        }
        return opening;
    }

    /**
     * The smaller window an append asks the screen for (`onTrim`), dropping only old rows. Called before changing
     * the DOM, only on an append at the bottom of this same open chat. It keeps at least `CHAT_ROW_CAP` rows, and
     * every visible row plus one load page above it. A fold, a screenshot or jump (`suspendTrim`, an unbounded
     * window), a reader scrolled up from the bottom, or an open editor in a row it would drop blocks the trim.
     */
    function trimWindow(length: number): number | undefined {
        if (
            !onTrim ||
            suspendTrim ||
            !Number.isFinite(loadPages) ||
            Math.min(loadPages, length) <= CHAT_ROW_CAP ||
            chatFoldedStateMessageIndex.index !== -1 ||
            !chatBody.parentElement ||
            chatBody.parentElement.scrollTop <= -4
        )
            return;
        const top = chatBody.parentElement.getBoundingClientRect().top;
        let keep = CHAT_ROW_CAP;
        // Newest first: once a row is entirely above the viewport, the older rows are too.
        for (const element of chatBody.children) {
            const row = rowElements.get(element);
            if (!row) continue;
            if (element.getBoundingClientRect().bottom < top) break;
            keep = Math.max(keep, length - row.input.idx + getAdditionalChatLoadPages(settings.ui));
        }
        if (keep >= loadPages) return;
        for (const row of rows.values()) {
            if (row.input.idx < length - keep && isEditing(row)) return;
        }
        return onTrim(keep);
    }

    onDestroy(() => {
        unlockRows();
        updateAnchor(null);
        cancelDeferredRows();
        finishReveal(false);
        cancelAnimationFrame(releaseFrame);
        setScrollGate(false);
        cancelAnimationFrame(retireFrame);
        for (const instance of retired) unmount(instance);
        retired.clear();
        for (const row of rows.values()) removeRow(row);
        rows.clear();
        rowSizes?.disconnect();
    });

    function checkIfAtBottom() {
        return !chatBody?.parentElement || chatBody.parentElement.scrollTop > -4;
    }

    /**
     * Settles once every mounted row has rendered its current markdown (a jump's or a screenshot's wait). It
     * first mounts deferred rows, ends the reveal, and shows held rows at once, so every row is laid out.
     */
    export async function whenRendered(targetIndex?: number) {
        do {
            armDeferredRowsNow();
            finishReveal(false);
            releaseHeldRows();
            await tick();
            // A pending opening diff can create a batch during this flush.
        } while (mountBatch || revealBatch);
        await Promise.all(
            [...rows.values()]
                .filter((row) => targetIndex === undefined || row.input.idx === targetIndex)
                .map((row) => row.instance?.whenRendered?.()),
        );
    }

    /**
     * Whether the reader follows the newest message: anchored to it, or at the bottom. With
     * `autoScrollToNewMessage`, a reply's anchor, and a swiped reroll's in `DefaultChatScreen.svelte`, applies
     * only while this holds or `alwaysScrollToNewMessage` is on; otherwise a reply sets the new-message indicator.
     */
    export function followsLatest() {
        return anchor !== null || checkIfAtBottom();
    }

    /**
     * Anchors the newest row's start (its bottom while it streams or waits empty) and clears the new-message
     * indicator, wherever the reader is: the new-message button, a followed swiped reroll, and a notification's
     * chat (`ShowLatestMessageStore`) use it.
     */
    export const scrollToLatestMessage = () => {
        if (!chatBody) return;
        hasNewUnreadMessage = false;
        setAnchor(latestAnchor());
    };

    let previousLength = 0;
    let previousChatRoomId: string | null = null;
    let previousTailId: string | undefined;
    let previousTailGenerating = false;
    let previousTailStreamed = false;
    // The newest message of this chat that streamed: its generation's end is the streaming end.
    let streamedTailId: string | undefined;

    // Lock changes in another chat recompute these, but rerun the diff below only when they flip.
    const tailRef = () => {
        const chatId = selectedChatId(currentCharacter.chaId);
        return chatId === null ? null : { chaId: currentCharacter.chaId, chatId };
    };
    const tailGenerating = $derived(isMessageLocked(tailRef(), messages.at(-1)?.chatId));
    // Only chunks count: a whole reply is locked too, and a continue is announced before any text.
    const tailStreamed = $derived(isMessageStreamed(tailRef(), messages.at(-1)?.chatId));

    $effect(() => {
        if (!chatBody) return;
        // Track array identity, length, order, message identity and ids, but never message.data.
        const structure = messages;
        const end = windowEnd;
        const foldedIndex = chatFoldedStateMessageIndex.index;
        const last = foldedIndex !== -1 ? foldedIndex : Math.min(end ?? messages.length - 1, messages.length - 1);
        // Only the active window subscribes to row identity. Stream text is owned by each row.
        for (let i = Math.max(0, last - loadPages); i <= last; i++) {
            void messages[i]?.chatId;
            void messages[i]?.role;
        }
        const ctx = context;
        const currentChatId = selectedChatId(ctx.character.chaId);
        const ref = currentChatId === null ? null : { chaId: ctx.character.chaId, chatId: currentChatId };
        const streaming = ref === null ? null : streamingEntry(ref);
        const streamingId = streaming?.messageId ?? null;
        const mode = streaming !== null ? streaming.mode : (settings.ui.streamingDisplayOptimizationMode ?? "off");
        const streamingIndex = activeStreamingIndex;
        const window = loadPages;
        const folded = chatFoldedStateMessageIndex.index;
        const generating = tailGenerating;
        const streamed = tailStreamed;
        const room = getCurrentChatRoomId();
        const sameRoom = room === previousChatRoomId;
        const append = sameRoom && structure.length > previousLength;
        const tail = structure.at(-1);
        const tailId = tail?.chatId;
        untrack(() => {
            // A new generation of the newest message (a continue) streams or not anew.
            if (!sameRoom || (generating && !previousTailGenerating)) streamedTailId = undefined;
            const streamStarted = streamed && !(sameRoom && previousTailStreamed);
            if (streamed) streamedTailId = tailId;
            // Geometry is read before the DOM update, and only when the decision needs it; a text
            // chunk reaches neither this effect nor the row diff.
            const following = () => anchor !== null || checkIfAtBottom();
            const autoScroll = settings.ui.autoScrollToNewMessage;
            const always = settings.ui.alwaysScrollToNewMessage;
            let next: ScrollAnchor["mode"] | "release" | undefined;
            if (append && tail && tailId !== previousTailId) {
                // A streamed reply starts empty and is followed at the bottom; a reply that arrives
                // whole (locked until the job's tail writes) is shown from its start.
                const placeholder = streamed || (tail.role === "char" && !tail.data);
                if (tail.role !== "char") {
                    // The reader's own send keeps a followed transcript at its bottom.
                    if (anchor) next = "end";
                } else if (!autoScroll) {
                    if (anchor) next = "release";
                } else if (!suspendTrim && (always || following())) {
                    next = placeholder ? "end" : "start";
                } else {
                    hasNewUnreadMessage = true;
                }
            } else if (sameRoom && tail && tailId === previousTailId) {
                if (streamStarted) {
                    // The newest message streams (a continue, or a placeholder appended unlocked).
                    if (anchor) next = "end";
                } else if (previousTailGenerating && !generating) {
                    if (streamedTailId === tailId) {
                        const enabled = autoScroll && (settings.ui.scrollToReplyStartAfterStreaming ?? true);
                        if (enabled && !suspendTrim && (always || following())) next = "start";
                    } else if (anchor) {
                        // A generation that never streamed (a whole reply's tail work, a continue
                        // without streaming, an empty placeholder that failed) ends at its start,
                        // unless the reader has scrolled since.
                        next = "start";
                    }
                }
            }
            const keep = append ? trimWindow(structure.length) : undefined;
            const opened = updateChatBody(
                structure,
                ref,
                streamingId,
                mode,
                streamingIndex,
                keep ?? window,
                folded,
                keep !== undefined,
                end,
            );
            if (opened && end === null && !capturing && !suspendTrim && folded === -1) {
                // Entering a chat shows its newest message from the start, not its end.
                setAnchor(latestAnchor());
            } else if (next === "release") {
                updateAnchor(null);
            } else if (next === "end") {
                setAnchor({ mode: "end" });
            } else if (next === "start") {
                const element = chatBody.firstElementChild;
                if (element) setAnchor({ mode: "start", element });
            }
            previousTailId = tailId;
            previousTailGenerating = generating;
            previousTailStreamed = streamed;
            previousLength = structure.length;
            previousChatRoomId = room;
        });
    });
</script>

<div class="chat-screen-content-width flex flex-col-reverse" bind:this={chatBody}></div>
