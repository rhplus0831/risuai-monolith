import { untrack } from "svelte";
import type { SendKeyMode } from "../../../shared/database.ts";
import { isImeComposing } from "../ime";

/**
 * Coordinates bidirectional composer translation and composer keyboard actions. A translation
 * may publish only while it still owns both drafts and the captured chat key; IME composition
 * protects the destination. Both fields share one debounce and cancellation signal per run.
 * Experimental forward translation only clears its destination. Keyboard dispatch leaves composing
 * keys untouched, and callers supply the send and reroll actions. A send waits here for the
 * translation and for files on their way into the composer.
 */

/** One of the two composer text fields coordinated by input translation. */
export type InputTranslationField = "main" | "translation";

/** Only data survives a composer remount or a reload. An absent language means the pair still needs a translation. */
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
    /** The whole composer and where it sends, to compare. A change that was not awaited ends a waiting send. */
    getSubmission?: () => string;
    /** A send that waited in the chat `key` will not go out, for a reason that nothing else tells the person. */
    onSendEnded?: (key: string | null) => void;
};

type TranslationRun = {
    controller: AbortController;
    reverse?: ReverseDraft;
    flush?: () => void;
    /** The provider request (`deps.translate`) is in flight. */
    translating?: boolean;
};

/**
 * `key` is the chat of the press. `translated`: it waits for the reverse translation too, not only for files.
 * `command` tells whether the main box holds slash commands, which wait for no file. `submission` is the composer
 * (`getSubmission`) at the press, with what has arrived for the send since.
 */
type WaitingSend = {
    send: () => unknown;
    key: string | null;
    translated: boolean;
    command: () => boolean;
    submission?: string;
};

/** What the loader of picked or pasted files (`postChatFile`) gets from the composer that waits for them. */
export type AttachmentWait = {
    /** Fires once the files are no longer wanted. */
    signal: AbortSignal;
    /** This many files are on their way. */
    expect(files: number): void;
    /** This many of them failed, which a dialog says at the same time. */
    fail(files: number): void;
};

/**
 * Publishes a translation only while its source, destination draft, and chat still belong to the run.
 * `running` and `sendWaiting` (reactive) describe only the current run: its provider request is in flight
 * (not during the debounce), and a send waits for its result. Cancelling or superseding the run clears both,
 * and a superseded run that settles later cannot clear a newer run's state. `sendHeld` (reactive) covers any
 * waiting send, also one that waits only for files.
 */
export function createInputTranslation(deps: InputTranslationDependencies) {
    let active: TranslationRun | undefined;
    let waiting = $state.raw<WaitingSend>();
    /** One entry per pick or paste on its way into the composer of `key`. */
    let arriving = $state.raw<{ key: string; files: number; controller: AbortController }[]>([]);
    const reverseDrafts = deps.reverseDrafts ?? new Map<string | null, ReverseDraft>();
    const composing: Record<InputTranslationField, boolean> = { main: false, translation: false };
    const shown = $state({ running: false, reverse: false });

    /** Mirrors the current run into the reactive state after any change to `active` or its fields. */
    function publish() {
        shown.running = active?.translating === true;
        shown.reverse = active?.reverse !== undefined;
    }

    /** Ends the waiting send, if any, and tells the person. */
    function loseSend() {
        // Untracked: an effect that cancels must not run again for every waiting send.
        const send = untrack(() => waiting);
        waiting = undefined;
        if (send) deps.onSendEnded?.(send.key);
    }

    /** The person changed the composer by hand. A send that no longer matches it ends, and needs no notice. */
    function withdrawSend() {
        if (!heldSend()) waiting = undefined;
    }

    function cancel() {
        const previous = active;
        active = undefined;
        loseSend();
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
            // A second press for the text that has just gone out needs no notice.
            withdrawSend();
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
        if (key === deps.getChatKey()) waiting = undefined;
        if (pair && pair.source === draft.translate && pair.destination === before) {
            pair.destination = after;
            pair.fileTags += marker;
        } else {
            // The user may attach the file before typing in the translation box.
            reverseDrafts.set(key, { source: draft.translate, destination: after, fileTags: marker, language: "" });
        }
    }

    const filesArriving = (key: string | null) =>
        arriving.reduce((files, pick) => files + (pick.key === key ? pick.files : 0), 0);

    /** The waiting send, while the composer still holds what was submitted. */
    const heldSend = () => (waiting && waiting.submission === deps.getSubmission?.() ? waiting : undefined);

    /** Makes a change the waiting send counts on, so that only other changes end it. */
    function supply(change: () => void) {
        const before = waiting;
        const send = heldSend();
        change();
        // A send that another change has ended stays for `release`, which tells the person.
        waiting = send ? { ...send, submission: deps.getSubmission?.() } : before;
    }

    /** Sends what waits once its translation and the files are in. */
    function release() {
        if (!waiting || (waiting.translated && active?.reverse)) return;
        if (filesArriving(deps.getChatKey()) && !waiting.command()) return;
        const send = heldSend();
        if (!send) return loseSend();
        waiting = undefined;
        send.send();
    }

    /**
     * Loads files and puts them into the composer of `key`. A send pressed while they are on their way takes them
     * along. One pressed before did not count on them and ends, and so does one that waits for a file that fails.
     */
    async function attach<T>(key: string, load: (wait: AttachmentWait) => Promise<T>, put: (loaded: T) => void) {
        const controller = new AbortController();
        const { signal } = controller;
        const endSend = () => {
            if (!signal.aborted && key === deps.getChatKey()) waiting = undefined;
        };
        try {
            const loaded = await load({
                signal,
                expect(files) {
                    endSend();
                    arriving = [...arriving, { key, files, controller }];
                },
                fail(files) {
                    endSend();
                    arriving = arriving.map((pick) =>
                        pick.controller === controller ? { ...pick, files: pick.files - files } : pick,
                    );
                },
            });
            if (!signal.aborted) supply(() => put(loaded));
        } catch (error) {
            endSend();
            throw error;
        } finally {
            arriving = arriving.filter((pick) => pick.controller !== controller);
            release();
        }
    }

    /** Gives up the files on their way into the composer of `key`: the way out of an upload that hangs. */
    function dropFiles(key: string | null) {
        waiting = undefined;
        for (const pick of arriving) if (pick.key === key) pick.controller.abort();
        arriving = arriving.filter((pick) => pick.key !== key);
    }

    /**
     * Skip the remaining delay or join the pending reverse request. A failed draft retries on the next press.
     * Files on their way are awaited too; without `translated` only they are. The last press counts. Slash commands
     * (`command`) take no file, work on the chat as it is at the press and are no message that replaces a waiting one.
     */
    function sendTranslated(send: () => unknown, translated = true, command = () => false) {
        const key = deps.getChatKey();
        const retry = reverseDrafts.get(key);
        if (
            translated &&
            !active &&
            retry &&
            retry.language === undefined &&
            deps.getText("translation") === retry.source &&
            deps.getText("main") === retry.destination
        ) {
            waiting = undefined;
            void run(true);
        }
        const awaited = translated && active?.reverse ? active : undefined;
        if (!awaited && command()) return send();
        waiting = undefined;
        if (!awaited && !filesArriving(key)) return send();
        waiting = { send, key, translated, command, submission: deps.getSubmission?.() };
        awaited?.flush?.();
    }

    /** The pair a failed send puts back: `input` is the text of the main box with its attachments behind it. */
    function sentPair(key: string, boxes: InputFields, input: string): ReverseDraft | undefined {
        if (boxes.translate === "") return;
        const pair = reverseDrafts.get(key);
        const matches = pair?.source === boxes.translate && pair.destination === boxes.input;
        return {
            source: boxes.translate,
            destination: input,
            fileTags: (matches ? pair.fileTags : "") + input.slice(boxes.input.length),
            language: matches ? pair.language : "",
        };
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
        // An `input` event can leave the text of the press as it was, for example when a composition ends after it.
        if (heldSend()) return;
        const chatKey = deps.getChatKey();
        const previous = reverseDrafts.get(chatKey);
        waiting = undefined;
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

        let sends = false;
        const failure = { failed: false };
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
                supply(() => deps.setText(destinationField, result));
                sends = !composing[sourceField];
            }
        } catch (error) {
            if (ownsDraft()) {
                deps.onError?.(error);
                failure.failed = true;
            }
        } finally {
            work.translating = false;
            if (active === work) {
                active = undefined;
                // A send does not go out without the translation it waited for. A failure has shown its own dialog.
                if (pair && !sends && waiting?.translated) {
                    if (failure.failed) waiting = undefined;
                    else loseSend();
                }
            }
            publish();
            release();
        }
    }

    return {
        get running() {
            return shown.running;
        },
        get sendWaiting() {
            return shown.reverse && heldSend()?.translated === true;
        },
        get sendHeld() {
            return heldSend() !== undefined;
        },
        /** Whether `send`, as it was passed to `sendTranslated`, is the one that waits (reactive). */
        holds: (send: () => unknown) => heldSend()?.send === send,
        filesArriving,
        attach,
        dropFiles,
        withdrawSend,
        run,
        cancel,
        invalidate,
        consume,
        appendFile,
        sendTranslated,
        sentPair,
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
