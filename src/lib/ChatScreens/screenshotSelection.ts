/**
 * The chat screenshot's selection mode in `DefaultChatScreen.svelte`: which transcript rows (`.risu-chat`) the
 * reader picked, kept by a key that outlives a row's remount or trim, and the row window that mounts them all
 * again before the capture. A key is the row's message id, or `#<index>` for a row without one; the greeting
 * (index -1) is `#-1`.
 */

/** The selection key of a rendered row: its `data-chat-id`, or `#<data-chat-index>` when the id is empty. */
export function screenshotRowKey(row: HTMLElement): string {
    return row.dataset.chatId || `#${row.dataset.chatIndex ?? ""}`;
}

/**
 * The selection after a click on `key`. A plain click toggles it. A range click (Shift) adds every row from the
 * `anchor` (the row clicked last) to `key` in `ordered` (the rendered rows' keys in DOM order); without an
 * anchor among them it toggles like a plain click.
 */
export function toggleScreenshotRow(
    selected: ReadonlySet<string>,
    key: string,
    options: { range?: boolean; anchor?: string | null; ordered?: readonly string[] } = {},
): Set<string> {
    const next = new Set(selected);
    const ordered = options.ordered ?? [];
    const from = options.range && options.anchor != null ? ordered.indexOf(options.anchor) : -1;
    const to = ordered.indexOf(key);
    if (from !== -1 && to !== -1) {
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(ordered[i]);
        return next;
    }
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
}

/** The message index a key names in `messages`: -1 for the greeting, null when the chat no longer holds it. */
export function screenshotKeyIndex(key: string, messages: readonly { readonly chatId?: string }[]): number | null {
    if (key.startsWith("#")) {
        const index = Number(key.slice(1));
        if (!Number.isInteger(index) || index < -1 || index >= messages.length) return null;
        // An index key stands for a row without an id; a message that gained one since is a different row.
        return index === -1 || !messages[index].chatId ? index : null;
    }
    const index = messages.findIndex((message) => message.chatId === key);
    return index === -1 ? null : index;
}

/**
 * The row window (`loadPages`) that renders every selected row, never smaller than `loadPages`. `Chats.svelte`
 * renders `length - 1` down to `length - loadPages`, or, while folded at `folded`, `folded` down to
 * `folded - loadPages`; the greeting renders once `length <= loadPages`. A row newer than the fold is not shown
 * and adds nothing; neither does a key the chat no longer holds.
 */
export function screenshotSelectionWindow(arg: {
    keys: Iterable<string>;
    messages: readonly { readonly chatId?: string }[];
    loadPages: number;
    folded: number;
}): number {
    const { messages, folded } = arg;
    let window = arg.loadPages;
    for (const key of arg.keys) {
        const index = screenshotKeyIndex(key, messages);
        if (index === null) continue;
        if (index === -1) window = Math.max(window, messages.length);
        else if (folded === -1) window = Math.max(window, messages.length - index);
        else if (index <= folded) window = Math.max(window, folded - index);
    }
    return window;
}
