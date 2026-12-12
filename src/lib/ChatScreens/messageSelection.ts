import { MAX_CHAT_MEMO_TEXT } from "../../../shared/chatMemos.ts";
import type { ChatRef } from "src/ts/storage/chatStore.svelte";

/** Branches retain their source's message IDs, so the selection belongs to the displayed chat too. */
export function messageSelectionSource(ref: ChatRef, messageId: string): string {
    return JSON.stringify([ref.chaId, ref.chatId, messageId]);
}

// Minor message buttons live in a popup at every width. Opening it or pressing on touch screens can collapse
// the selection before the click arrives, so keep the last usable selection for a short window.
export function createMessageSelectionTracker({
    document,
    now,
    windowMs = 10_000,
}: {
    document: Document;
    now: () => number;
    windowMs?: number;
}) {
    let record: { source: string; text: string; seenAt: number } | null = null;

    function bodyOf(node: Node | null): Element | null {
        const element = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
        return element?.closest("[data-memo-source]") ?? null;
    }

    function selectionChanged() {
        const selection = document.getSelection();
        if (!selection || selection.isCollapsed) return;
        const body = bodyOf(selection.anchorNode);
        const source = body?.getAttribute("data-memo-source");
        if (!source || body !== bodyOf(selection.focusNode)) {
            record = null;
            return;
        }
        const text = selection.toString();
        if (!text) return;
        record = { source, text, seenAt: now() };
    }

    document.addEventListener("selectionchange", selectionChanged);

    return {
        take(source: string): string {
            if (!record) return "";
            if (now() - record.seenAt > windowMs) {
                record = null;
                return "";
            }
            if (record.source !== source) return "";
            const text = record.text.slice(0, MAX_CHAT_MEMO_TEXT);
            record = null;
            return text;
        },
        dispose() {
            document.removeEventListener("selectionchange", selectionChanged);
            record = null;
        },
    };
}

let tracker: ReturnType<typeof createMessageSelectionTracker> | undefined;

/** Shared for the document's lifetime; individual message rows never remove its listener. */
export function trackMessageSelection(): void {
    tracker ??= createMessageSelectionTracker({ document, now: () => Date.now() });
}

export function takeMessageSelection(source: string): string {
    return tracker?.take(source) ?? "";
}
