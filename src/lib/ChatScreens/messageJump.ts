/**
 * The chat screen's jump to a message by id or its greeting: the decisions of `DefaultChatScreen.svelte`'s
 * `scrollToMessageId`, with the component's state and DOM injected so they can be tested without
 * mounting the screen. Every await is followed by an ownership check and a fresh lookup of the
 * message by its id. The screen loads and mounts a bounded neighborhood of the target, including
 * the greeting at -1.
 */

/** A stored message id or the chat's initial greeting. */
export type MessageJumpTarget = string | { greeting: true };

/** Rows rendered past the target when jumping to a message (the context above it). */
const MESSAGE_JUMP_MARGIN = 5;
/** How many times the jump re-plans after the chat changed under it before it gives up. */
const MESSAGE_JUMP_ROUNDS = 5;
/** The row scrolled to first, before images settle: a few messages before the target. */
const PRE_SCROLL_ROWS = 3;

export type MessageJumpOutcome = "done" | "gone" | "loadFailed" | "stopped";

export interface MessageJumpDeps {
    /** The jump still owns the screen: its token is current, its chat selected and shown, the transcript the same. */
    isCurrent(): boolean;
    /** Settles when the jump ends (replaced, cancelled, its chat left): every wait races it. */
    stopped: Promise<void>;
    /** The selected chat's messages (the jump's chat), or null when it is not loaded. */
    messages(): readonly { readonly chatId?: string }[] | null;
    /** `chatFoldedStateMessageIndex.index`: -1 without a fold. */
    foldedIndex(): number;
    /** Clears the fold (`chatFoldedState.data = null`). */
    clearFold(): void;
    loadPages(): number;
    setLoadPages(value: number): void;
    /** Last mounted row in the held slice, or null for an empty chat. */
    setWindowEnd(value: number | null): void;
    /** True when the target can be looked up, false when its window could not be installed. */
    prepareTarget(target: MessageJumpTarget): Promise<boolean>;
    /** Svelte's `tick`. */
    tick(): Promise<void>;
    /** `Chats.whenRendered()`: the rows' deferred mount and reveal. */
    whenRendered(index: number): Promise<void>;
    /** The connected row rendering `index` under this screen's transcript, or null. */
    findRow(index: number): HTMLElement | null;
    /** Scrolls a row to the top of the transcript, at once. */
    scrollTo(row: HTMLElement): void;
    /** Waits (bounded) for the transcript's images, so the final scroll lands after their layout shift. */
    settleImages(): Promise<void>;
    /** Highlights the row (the ring a timer removes). */
    ring(row: HTMLElement): void;
}

/**
 * Brings a message or greeting of the selected chat into view and rings it. The screen prepares
 * the target and mounts its bounded neighborhood. Ownership checks protect every wait.
 * `loadFailed` means preparation failed, `gone` that the chat no longer holds the message, and
 * `stopped` that the jump lost the screen or the row never showed.
 */
export async function runMessageJump(messageId: MessageJumpTarget, deps: MessageJumpDeps): Promise<MessageJumpOutcome> {
    const greeting = typeof messageId !== "string";
    const STOPPED = Symbol("stopped");
    const stopped = deps.stopped.then(() => STOPPED);
    /** Waits, then answers whether the jump still owns the screen; a failed wait counts as settled. */
    const settle = async (wait: Promise<unknown>): Promise<boolean> => {
        const result = await Promise.race([
            wait.then(
                () => undefined,
                () => undefined,
            ),
            stopped,
        ]);
        return result !== STOPPED && deps.isCurrent();
    };
    /** The message's index, found again by id; null when the chat is not loaded, -1 when it is gone. */
    const indexOf = (): number | null => {
        const messages = deps.messages();
        return messages === null ? null : greeting ? -1 : messages.findIndex((message) => message.chatId === messageId);
    };
    /** The row of the target, only when it still renders this message. */
    const targetRow = (index: number): HTMLElement | null => {
        const row = deps.findRow(index);
        return row && (greeting ? row.dataset.chatIndex === "-1" : row.dataset.chatId === messageId) ? row : null;
    };

    const ready = await Promise.race([deps.prepareTarget(messageId).catch(() => false), stopped]);
    if (ready === STOPPED || !deps.isCurrent()) return "stopped";
    if (!ready) return "loadFailed";
    for (let round = 0; round < MESSAGE_JUMP_ROUNDS; round++) {
        if (!deps.isCurrent()) {
            return "stopped";
        }
        let index = indexOf();
        if (index === null) {
            return "stopped";
        }
        if (index === -1 && !greeting) {
            return "gone";
        }
        const length = deps.messages()!.length;
        const boundedSize = Math.max(2 * MESSAGE_JUMP_MARGIN + 1, Math.min(200, deps.loadPages()));
        deps.setWindowEnd(length === 0 ? null : Math.min(length - 1, Math.max(0, index) + Math.floor(boundedSize / 2)));
        if (deps.foldedIndex() !== -1) {
            deps.clearFold();
        }
        if (boundedSize !== deps.loadPages()) {
            deps.setLoadPages(boundedSize);
        }
        if (!(await settle(deps.tick())) || !(await settle(deps.whenRendered(index)))) {
            return "stopped";
        }

        index = indexOf();
        if (index === null) {
            return "stopped";
        }
        if (index === -1 && !greeting) {
            return "gone";
        }
        const row = targetRow(index);
        if (!row) {
            // The chat changed under the jump (a message added before it, a fold set): plan again.
            continue;
        }
        deps.scrollTo(greeting ? row : (deps.findRow(Math.max(0, index - PRE_SCROLL_ROWS)) ?? row));
        if (!(await settle(deps.settleImages()))) {
            return "stopped";
        }

        index = indexOf();
        if (index === null) {
            return "stopped";
        }
        if (index === -1 && !greeting) {
            return "gone";
        }
        const settled = targetRow(index);
        if (!settled) {
            continue;
        }
        deps.scrollTo(settled);
        // Once more after a tick to account for the last layout adjustments.
        if (!(await settle(deps.tick()))) {
            return "stopped";
        }
        index = indexOf();
        if (index === null) {
            return "stopped";
        }
        if (index === -1 && !greeting) {
            return "gone";
        }
        const final = targetRow(index);
        if (!final) {
            continue;
        }
        deps.scrollTo(final);
        deps.ring(final);
        return "done";
    }
    return "stopped";
}
