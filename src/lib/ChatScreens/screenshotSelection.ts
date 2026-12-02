import { getContext, setContext } from "svelte";
import { createSubscriber } from "svelte/reactivity";
const selectionContext = Symbol("screenshot-selection");
/** Absent keys have their own subscription, so selecting a row wakes only that row. */
class ScreenshotSelection extends Set<string> {
    private observers = new Map<string, { track: () => void; notify?: () => void }>();
    override has(key: string): boolean {
        let entry = this.observers.get(key);
        if (!entry) {
            entry = { track: () => {} };
            const owned = entry;
            owned.track = createSubscriber((notify) => {
                owned.notify = notify;
                return () => {
                    if (this.observers.get(key) === owned) this.observers.delete(key);
                };
            });
            this.observers.set(key, owned);
        }
        entry.track();
        return super.has(key);
    }
    override add(key: string): this {
        if (!super.has(key)) {
            super.add(key);
            this.observers.get(key)?.notify?.();
        }
        return this;
    }
    override delete(key: string): boolean {
        const changed = super.delete(key);
        if (changed) this.observers.get(key)?.notify?.();
        return changed;
    }
    override clear() {
        for (const key of this) this.delete(key);
    }
}
export function provideScreenshotSelection(): ScreenshotSelection {
    return setContext(selectionContext, new ScreenshotSelection());
}
export function readScreenshotSelection(): ScreenshotSelection | undefined {
    return getContext(selectionContext);
}

/**
 * The chat screenshot's selection mode in `DefaultChatScreen.svelte`: which transcript rows (`.risu-chat`) the
 * reader picked, kept by a key that outlives a row's remount or trim, and the row window that mounts them all
 * again before the capture. A key is `id:<message id>`, or `#<index>` for a row without an id; the greeting
 * (index -1) is `#-1`. The prefix keeps an imported id that itself starts with `#` apart from an index key.
 */

/** The selection key of a rendered row: `id:<data-chat-id>`, or `#<data-chat-index>` when the id is empty. */
export function screenshotRowKey(row: HTMLElement): string {
    const id = row.dataset.chatId;
    return id ? `id:${id}` : `#${row.dataset.chatIndex ?? ""}`;
}

/** The attribute selector that matches a key's row (`.risu-chat` plus this). */
export function screenshotRowSelector(key: string): string {
    return key.startsWith("id:")
        ? `[data-chat-id="${CSS.escape(key.slice(3))}"]`
        : `[data-chat-id=""][data-chat-index="${CSS.escape(key.slice(1))}"]`;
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

/** Build once for a selection operation, then resolve its K keys in O(K). */
export function screenshotMessageIndex(messages: readonly { readonly chatId?: string }[]): Map<string, number> {
    const index = new Map<string, number>();
    for (let i = 0; i < messages.length; i++) {
        const id = messages[i]?.chatId;
        if (id && !index.has(id)) index.set(id, i);
    }
    return index;
}

/** The message index a key names in `messages`: -1 for the greeting, null when the chat no longer holds it. */
export function screenshotKeyIndex(
    key: string,
    messages: readonly { readonly chatId?: string }[],
    indices?: ReadonlyMap<string, number>,
): number | null {
    if (key.startsWith("#")) {
        const index = Number(key.slice(1));
        if (!Number.isInteger(index) || index < -1 || index >= messages.length) return null;
        // An index key stands for a row without an id; a message that gained one since is a different row.
        return index === -1 || !messages[index].chatId ? index : null;
    }
    if (!key.startsWith("id:")) return null;
    const id = key.slice(3);
    const index = (indices ?? screenshotMessageIndex(messages)).get(id) ?? -1;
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
    const indices = screenshotMessageIndex(messages);
    for (const key of arg.keys) {
        const index = screenshotKeyIndex(key, messages, indices);
        if (index === null) continue;
        if (index === -1) window = Math.max(window, messages.length);
        else if (folded === -1) window = Math.max(window, messages.length - index);
        else if (index <= folded) window = Math.max(window, folded - index);
    }
    return window;
}
