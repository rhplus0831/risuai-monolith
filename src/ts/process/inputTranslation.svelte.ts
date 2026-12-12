import type { SendKeyMode } from "../../../shared/database.ts";
import { isImeComposing } from "../ime";

/**
 * Coordinates bidirectional composer translation and composer keyboard actions. A translation
 * may publish only while it still owns both drafts and the captured chat key; IME composition
 * protects the destination. Both fields share one debounce and cancellation signal per run.
 * Experimental forward translation only clears its destination. Keyboard dispatch leaves composing
 * keys untouched, and callers supply the send and reroll actions.
 */

/** One of the two composer text fields coordinated by input translation. */
export type InputTranslationField = "main" | "translation";

type InputTranslationDependencies = {
    translate: (
        text: string,
        reverse: boolean,
        signal: AbortSignal,
        failure: { failed: boolean },
    ) => Promise<string | null | undefined>;
    onError?: (error: unknown) => void;
    isExperimental: () => boolean;
    enabled: () => boolean;
    getText: (field: InputTranslationField) => string;
    setText: (field: InputTranslationField, text: string) => void;
    getChatKey: () => string | null;
    /** The source language of a reverse translation eligible for storage on a message. */
    getStoredLanguage?: () => string;
};

type TranslationRun = {
    controller: AbortController;
    reverse: boolean;
    flush?: () => void;
    send?: () => unknown;
};

/** Publishes a translation only while its source, destination draft, and chat still belong to the run. */
export function createInputTranslation(deps: InputTranslationDependencies) {
    let active: TranslationRun | undefined;
    // Keep one pair per composer until its next edit or send. An unfinished pair can be retried
    // after a chat switch. A completed one records the language it translated from instead.
    const reverseDrafts = new Map<string | null, { source: string; destination: string; language?: string }>();
    const composing: Record<InputTranslationField, boolean> = { main: false, translation: false };

    function cancel() {
        const previous = active;
        active = undefined;
        previous?.flush?.();
        previous?.controller.abort();
    }

    function invalidate() {
        cancel();
        reverseDrafts.delete(deps.getChatKey());
    }

    function forget(matches: (key: string) => boolean) {
        const current = deps.getChatKey();
        if (current && matches(current)) cancel();
        for (const key of reverseDrafts.keys()) {
            if (key && matches(key)) reverseDrafts.delete(key);
        }
    }

    /** Skip the remaining delay or join the pending reverse request. A failed draft retries on the next press. */
    function sendTranslated(send: () => unknown) {
        const retry = reverseDrafts.get(deps.getChatKey());
        if (
            !active &&
            retry &&
            !retry.language &&
            deps.getText("translation") === retry.source &&
            deps.getText("main") === retry.destination
        ) {
            void run(true);
        }
        if (!active?.reverse) return send();
        active.send ??= send;
        active.flush?.();
    }

    function matchesOriginal(key: string, input: string, original: string): boolean {
        const pair = reverseDrafts.get(key);
        return (
            !!pair?.language &&
            deps.enabled() &&
            pair.language === deps.getStoredLanguage?.() &&
            pair.destination === input &&
            pair.source === original
        );
    }

    function compositionStart(field: InputTranslationField) {
        composing[field] = true;
    }

    function compositionEnd(field: InputTranslationField) {
        composing[field] = false;
    }

    async function run(reverse: boolean) {
        invalidate();
        if (!deps.enabled()) {
            return;
        }
        const sourceField = reverse ? "translation" : "main";
        const destinationField = reverse ? "main" : "translation";
        const source = deps.getText(sourceField);
        const destination = deps.getText(destinationField);
        const chatKey = deps.getChatKey();
        const experimental = deps.isExperimental();
        if ((experimental && !reverse) || source === "") {
            if (!composing[destinationField]) {
                deps.setText(destinationField, "");
            }
            return;
        }
        const work: TranslationRun = { controller: new AbortController(), reverse };
        active = work;
        const unchanged = () =>
            deps.enabled() &&
            deps.getChatKey() === chatKey &&
            deps.getText(sourceField) === source &&
            deps.getText(destinationField) === destination;
        const ownsDraft = () => active === work && unchanged() && !composing[destinationField];
        if (reverse) reverseDrafts.set(chatKey, { source, destination });

        try {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, experimental ? 1500 : 300);
                work.flush = () => {
                    clearTimeout(timer);
                    resolve();
                };
            });
            work.flush = undefined;
            if (!ownsDraft() || deps.isExperimental() !== experimental) return;
            const failure = { failed: false };
            const language = reverse ? deps.getStoredLanguage?.() : undefined;
            const translated = await deps.translate(source, reverse, work.controller.signal, failure);
            if (translated && !failure.failed && ownsDraft()) {
                if (language) reverseDrafts.set(chatKey, { source, destination: translated, language });
                else reverseDrafts.delete(chatKey);
                deps.setText(destinationField, translated);
                if (!composing[sourceField]) work.send?.();
            }
        } catch (error) {
            if (ownsDraft()) deps.onError?.(error);
        } finally {
            if (active === work) active = undefined;
        }
    }

    return { run, cancel, invalidate, forget, sendTranslated, matchesOriginal, compositionStart, compositionEnd };
}

type ComposerKeydownOptions = {
    sendWithEnter?: boolean;
    sendKeyMode?: SendKeyMode;
    send: () => unknown;
    reroll: () => unknown;
};

function sendsOnEnter(event: KeyboardEvent, mode: SendKeyMode): boolean {
    switch (mode) {
        case "enter":
            return !event.shiftKey && !event.altKey;
        case "ctrlEnter":
            return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
        case "shiftEnter":
            return event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        case "buttonOnly":
            return false;
    }
}

/**
 * The main composer uses `sendKeyMode`, falling back to Enter with `sendWithEnter` and Shift+Enter
 * without it. Ctrl+M rerolls. Skipped while an IME composes (`isImeComposing`), with no
 * `preventDefault`, so the IME keeps the key.
 */
export function handleMainComposerKeydown(event: KeyboardEvent, options: ComposerKeydownOptions) {
    if (isImeComposing(event)) {
        return;
    }
    const mode = options.sendKeyMode ?? (options.sendWithEnter === false ? "shiftEnter" : "enter");
    if (event.key.toLocaleLowerCase() === "enter" && sendsOnEnter(event, mode)) {
        options.send();
        event.preventDefault();
    }
    if (event.key.toLocaleLowerCase() === "m" && event.ctrlKey) {
        options.reroll();
        event.preventDefault();
    }
}

/**
 * The translation composer uses the same explicit modes as the main composer. Without `sendKeyMode`,
 * Enter without Shift sends only with `sendWithEnter` (no Shift+Enter send without it). Ctrl+M rerolls. Skipped while an IME composes, as `handleMainComposerKeydown` is.
 */
export function handleTranslationComposerKeydown(event: KeyboardEvent, options: ComposerKeydownOptions) {
    if (isImeComposing(event)) {
        return;
    }
    const sends =
        options.sendKeyMode === undefined
            ? options.sendWithEnter && !event.shiftKey
            : sendsOnEnter(event, options.sendKeyMode);
    if (event.key.toLocaleLowerCase() === "enter" && sends) {
        options.send();
        event.preventDefault();
    }
    if (event.key.toLocaleLowerCase() === "m" && event.ctrlKey) {
        options.reroll();
        event.preventDefault();
    }
}
