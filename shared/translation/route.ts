import type { MessageTranslation } from "../database.ts";
import { isMessageTranslation } from "./messageTranslation.ts";

/**
 * The stored-translation route: the server runner (`server/src/routes/translate.ts`) and the tab's
 * caller (`src/ts/translator/storedTranslation.svelte.ts`).
 */
export const TRANSLATE_MESSAGE_PATH = "/api/translate/message";

/**
 * `DELETE` here cancels the message's translation run in flight (`TranslateCancelAnswer`); the
 * run's callers get 409 `cancelled` and nothing is written.
 */
export function translateMessageCancelPath(characterId: string, chatId: string, messageId: string): string {
    return `${TRANSLATE_MESSAGE_PATH}/${encodeURIComponent(characterId)}/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}`;
}

/** A cancel's answer: whether the message had a run in flight, which is now ended. */
export type TranslateCancelAnswer = { cancelled: boolean };

/** The body: the message, and the ids the chat displays with (`chatDisplayIds`). */
export interface TranslateMessageBody {
    characterId: string;
    chatId: string;
    messageId: string;
    presetId: string;
    modelPresetId: string;
    personaId: string;
    force?: boolean;
    /**
     * With `force`: the translation the user agreed to replace, by its `translationTextHash` (null: none).
     * A stored hand edit with another text stays, and the request gets 409 `editedTranslation` with the hash
     * of that edit as `edit`. Without this field, `force` replaces any translation.
     */
    replaces?: string | null;
    /**
     * The tab follows a run the server started itself (a send's hand-off). When that run already ended because a
     * token limit cut its answer off, the answer is that failure: nobody asked to pay for it a second time.
     */
    follow?: boolean;
}

/**
 * A 200 answer: `applied` (stored), `ignored` (the text changed during the run; nothing stored), or
 * `fresh` (not forced, and a fresh translation was already stored).
 */
export type TranslateMessageAnswer =
    { outcome: "applied" | "fresh"; translation: MessageTranslation } | { outcome: "ignored"; translation: null };

/** Whether `value` is a `TranslateMessageAnswer`. */
export function isTranslateMessageAnswer(value: unknown): value is TranslateMessageAnswer {
    if (typeof value !== "object" || value === null) {
        return false;
    }
    const answer = value as { outcome?: unknown; translation?: unknown };
    if (answer.outcome === "ignored") {
        return answer.translation === null;
    }
    return (answer.outcome === "applied" || answer.outcome === "fresh") && isMessageTranslation(answer.translation);
}
