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

/** Only data survives a composer remount. An absent language means the pair still needs a translation. */
export type ReverseDraft = { source: string; destination: string; fileTags: string; language?: string };

type InputFields = { input: string; translate: string };

type InputTranslationDependencies = {
    reverseDrafts?: Map<string | null, ReverseDraft>;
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
    reverse?: ReverseDraft;
    flush?: () => void;
    send?: () => unknown;
    /** The provider request (`deps.translate`) is in flight. */
    translating?: boolean;
};

/**
 * Publishes a translation only while its source, destination draft, and chat still belong to the run.
 * `running` and `sendWaiting` (reactive) describe only the current run: its provider request is in flight
 * (not during the debounce), and a send waits for its result. Cancelling or superseding the run clears both,
 * and a superseded run that settles later cannot clear a newer run's state.
 */
export function createInputTranslation(deps: InputTranslationDependencies) {
    let active: TranslationRun | undefined;
    const reverseDrafts = deps.reverseDrafts ?? new Map<string | null, ReverseDraft>();
    const composing: Record<InputTranslationField, boolean> = { main: false, translation: false };
    const shown = $state({ running: false, sendWaiting: false });

    /** Mirrors the current run into the reactive state after any change to `active` or its fields. */
    function publish() {
        shown.running = active?.translating === true;
        shown.sendWaiting = active?.send !== undefined;
    }

    function cancel() {
        const previous = active;
        active = undefined;
        publish();
        previous?.flush?.();
        previous?.controller.abort();
    }

    function invalidate() {
        cancel();
        reverseDrafts.delete(deps.getChatKey());
    }

    /** Consume only submitted values. A newer reverse edit may still be waiting to fill the main box. */
    function consume(draft: InputFields, snapshot: InputFields) {
        const key = deps.getChatKey();
        const pair = reverseDrafts.get(key);
        if (draft.input === snapshot.input) {
            draft.input = "";
            if (pair && pair.source === draft.translate && pair.destination === snapshot.input) {
                pair.destination = "";
                pair.fileTags = "";
            }
        }
        if (draft.translate === snapshot.translate) {
            draft.translate = "";
            invalidate();
            // An attachment added during the send's wait still belongs to the next draft.
            if (pair?.fileTags && pair.destination === draft.input && pair.source === snapshot.translate)
                reverseDrafts.set(key, { ...pair, source: "", language: "" });
        }
    }

    /** An inline attachment belongs after the translation. Adding it withdraws an earlier send. */
    function appendFile(key: string, draft: InputFields, marker: string) {
        const pair = reverseDrafts.get(key);
        const before = draft.input;
        const after = before + marker;
        draft.input = after;
        if (draft.input !== after) return; // The originating composer closed.
        if (pair && pair.source === draft.translate && pair.destination === before) {
            pair.destination = after;
            pair.fileTags += marker;
            if (active?.reverse === pair) {
                active.send = undefined;
                publish();
            }
        } else {
            // The user may attach the file before typing in the translation box.
            reverseDrafts.set(key, { source: draft.translate, destination: after, fileTags: marker, language: "" });
        }
    }

    /** Skip the remaining delay or join the pending reverse request. A failed draft retries on the next press. */
    function sendTranslated(send: () => unknown) {
        const retry = reverseDrafts.get(deps.getChatKey());
        if (
            !active &&
            retry &&
            retry.language === undefined &&
            deps.getText("translation") === retry.source &&
            deps.getText("main") === retry.destination
        ) {
            void run(true);
        }
        if (!active?.reverse) return send();
        active.send ??= send;
        publish();
        active.flush?.();
    }

    function matchingOriginal(key: string, input: string, original: string): string | undefined {
        const pair = reverseDrafts.get(key);
        if (
            pair?.language &&
            deps.enabled() &&
            pair.language === deps.getStoredLanguage?.() &&
            pair.destination === input &&
            pair.source === original
        )
            return original + pair.fileTags;
    }

    function compositionStart(field: InputTranslationField) {
        composing[field] = true;
    }

    function compositionEnd(field: InputTranslationField) {
        composing[field] = false;
    }

    async function run(reverse: boolean) {
        const chatKey = deps.getChatKey();
        const previous = reverseDrafts.get(chatKey);
        invalidate();
        if (!deps.enabled()) {
            return;
        }
        const sourceField = reverse ? "translation" : "main";
        const destinationField = reverse ? "main" : "translation";
        const source = deps.getText(sourceField);
        const destination = deps.getText(destinationField);
        const pair: ReverseDraft | undefined = reverse
            ? { source, destination, fileTags: previous?.destination === destination ? previous.fileTags : "" }
            : undefined;
        const experimental = deps.isExperimental();
        if ((experimental && !reverse) || source === "") {
            if (!composing[destinationField]) {
                deps.setText(destinationField, pair?.fileTags ?? "");
                if (pair?.fileTags) reverseDrafts.set(chatKey, { ...pair, destination: pair.fileTags, language: "" });
            }
            return;
        }
        const work: TranslationRun = { controller: new AbortController(), reverse: pair };
        active = work;
        publish();
        const unchanged = () =>
            deps.enabled() &&
            deps.getChatKey() === chatKey &&
            deps.getText(sourceField) === source &&
            deps.getText(destinationField) === (pair?.destination ?? destination);
        const ownsDraft = () => active === work && unchanged() && !composing[destinationField];
        if (pair) reverseDrafts.set(chatKey, pair);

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
            work.translating = true;
            publish();
            const translated = await deps.translate(source, reverse, work.controller.signal, failure);
            if (translated && !failure.failed && ownsDraft()) {
                const result = translated + (pair?.fileTags ?? "");
                if (pair && (language || pair.fileTags)) {
                    pair.destination = result;
                    pair.language = language ?? "";
                } else reverseDrafts.delete(chatKey);
                deps.setText(destinationField, result);
                if (!composing[sourceField]) work.send?.();
            }
        } catch (error) {
            if (ownsDraft()) deps.onError?.(error);
        } finally {
            work.translating = false;
            if (active === work) active = undefined;
            publish();
        }
    }

    return {
        get running() {
            return shown.running;
        },
        get sendWaiting() {
            return shown.sendWaiting;
        },
        run,
        cancel,
        invalidate,
        consume,
        appendFile,
        sendTranslated,
        matchingOriginal,
        compositionStart,
        compositionEnd,
    };
}

type ComposerKeydownOptions = {
    sendKeyMode: SendKeyMode;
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

/** All three composers use the resolved device shortcut and Ctrl+M. Leave composing keys to the IME. */
export function handleComposerKeydown(event: KeyboardEvent, options: ComposerKeydownOptions) {
    if (isImeComposing(event)) {
        return;
    }
    if (event.key.toLocaleLowerCase() === "enter" && sendsOnEnter(event, options.sendKeyMode)) {
        options.send();
        event.preventDefault();
    }
    if (event.key.toLocaleLowerCase() === "m" && event.ctrlKey) {
        options.reroll();
        event.preventDefault();
    }
}
