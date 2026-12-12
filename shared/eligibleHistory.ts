import type { Message } from "./database.ts";

/**
 * Selects stored history for prompt assembly and context digests without mutating the input.
 * The last `allBefore` marker cuts off itself and everything earlier; a reset also tells callers
 * to omit a greeting they would otherwise add. Kept messages retain their chronological order.
 */

/**
 * The messages a send reads: from the end back to the last `allBefore` message (excluded), skipping
 * disabled ones. `reset` is true when an `allBefore` message cut the history (the greeting is then
 * left out too).
 */
export function eligibleHistory<T extends Pick<Message, "disabled">>(
    messages: readonly T[],
): { messages: T[]; reset: boolean } {
    const eligible: T[] = [];
    let reset = false;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.disabled === true) {
            continue;
        }
        if (message.disabled === "allBefore") {
            reset = true;
            break;
        }
        eligible.push(message);
    }
    eligible.reverse();
    return { messages: eligible, reset };
}

/**
 * The latest turn for Continue, or the named turn when a sender already chose one. A newer
 * message must not redirect an anchored request. Keep the prompt's cutoff, skip comments even
 * when enabled, and let the caller distinguish a user turn from a character reply.
 */
export function continueTurn<T extends Pick<Message, "disabled" | "isComment" | "chatId">>(
    messages: readonly T[],
    messageId?: string,
): T | undefined {
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.disabled === "allBefore") break;
        if (message.disabled === true || message.isComment) continue;
        if (messageId === undefined || message.chatId === messageId) return message;
    }
    return undefined;
}
