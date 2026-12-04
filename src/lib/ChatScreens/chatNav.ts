/** Finds the visible row nearest the viewport's top, independently of reverse-flex scroll offsets. */
export function findVisibleMessageIndex(scroller: HTMLElement): number | null {
    const viewport = scroller.getBoundingClientRect();
    let closest: { index: number; distance: number; top: number } | null = null;
    for (const row of scroller.querySelectorAll<HTMLElement>("[data-chat-index]")) {
        if (!row.isConnected) continue;
        const raw = row.dataset.chatIndex;
        if (raw === undefined || !/^-?\d+$/.test(raw)) continue;
        const index = Number(raw);
        if (!Number.isSafeInteger(index) || index < -1) continue;
        const bounds = row.getBoundingClientRect();
        if (bounds.height <= 0 || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) continue;
        const top = bounds.top - viewport.top;
        const distance = Math.abs(top);
        if (!closest || distance < closest.distance || (distance === closest.distance && top >= 0)) {
            closest = { index, distance, top };
        }
    }
    return closest?.index ?? null;
}

/** Accepts a whole message number and clamps it to the available, one-based range. */
export function clampTurnNumber(raw: string, totalMessages: number): number | null {
    if (!Number.isSafeInteger(totalMessages) || totalMessages < 1 || !/^[+-]?\d+$/.test(raw.trim())) return null;
    const value = Number(raw.trim());
    return Number.isSafeInteger(value) ? Math.max(1, Math.min(totalMessages, value)) : null;
}

export type ChatNavTarget =
    { kind: "greeting" } | { kind: "local"; localIndex: number } | { kind: "loadWindow"; absoluteIndex: number };

/** Steps in chronological order; local -1 always names the greeting, even outside the held window. */
export function computeStepTarget(
    currentLocalIndex: number | null,
    direction: "prev" | "next",
    state: { startIndex: number; loadedCount: number; totalMessages: number; hasGreeting: boolean },
): ChatNavTarget | null {
    const { startIndex, loadedCount, totalMessages, hasGreeting } = state;
    // With no visible row, begin at the held window's nearest end in the requested direction.
    const current =
        currentLocalIndex === null
            ? direction === "prev"
                ? startIndex + loadedCount
                : startIndex - 1
            : currentLocalIndex === -1
              ? -1
              : startIndex + currentLocalIndex;
    const target = current + (direction === "prev" ? -1 : 1);
    if (target === -1 && hasGreeting) return { kind: "greeting" };
    if (target < 0 || target >= totalMessages) return null;
    if (target >= startIndex && target < startIndex + loadedCount) {
        return { kind: "local", localIndex: target - startIndex };
    }
    return { kind: "loadWindow", absoluteIndex: target };
}
