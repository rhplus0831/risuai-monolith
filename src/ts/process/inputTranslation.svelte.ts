import type { SendKeyMode } from "../../../shared/database.ts";
import { isImeComposing } from "../ime";
import { sleep } from "../util";

/**
 * Coordinates bidirectional composer translation and composer keyboard actions. A translation
 * may publish only while it still owns both drafts and the captured chat key; IME composition
 * protects the destination. Experimental forward translation clears its destination, while reverse
 * translation waits before translating. Keyboard dispatch uses `src/ts/ime.ts` to leave composing
 * keys untouched, and callers supply the send and reroll actions.
 */

/** One of the two composer text fields coordinated by input translation. */
export type InputTranslationField = "main" | "translation";

type InputTranslationDependencies = {
    translate: (text: string, reverse: boolean) => Promise<string | null | undefined>;
    isExperimental: () => boolean;
    enabled: () => boolean;
    wait?: (milliseconds: number) => Promise<unknown>;
    getText: (field: InputTranslationField) => string;
    setText: (field: InputTranslationField, text: string) => void;
    getChatKey: () => string | null;
};

/** Publishes a translation only while its source, destination draft, and chat still belong to the run. */
export function createInputTranslation(deps: InputTranslationDependencies) {
    let token = 0;
    const composing: Record<InputTranslationField, boolean> = { main: false, translation: false };
    const wait = deps.wait ?? sleep;

    function invalidate() {
        token++;
    }

    function compositionStart(field: InputTranslationField) {
        composing[field] = true;
    }

    function compositionEnd(field: InputTranslationField) {
        composing[field] = false;
    }

    async function run(reverse: boolean) {
        const runToken = ++token;
        if (!deps.enabled()) {
            return;
        }
        const sourceField = reverse ? "translation" : "main";
        const destinationField = reverse ? "main" : "translation";
        const source = deps.getText(sourceField);
        const destination = deps.getText(destinationField);
        const chatKey = deps.getChatKey();
        const experimental = deps.isExperimental();
        const ownsDraft = () =>
            runToken === token &&
            deps.enabled() &&
            deps.getText(sourceField) === source &&
            deps.getText(destinationField) === destination &&
            deps.getChatKey() === chatKey &&
            !composing[destinationField];

        if ((experimental && !reverse) || source === "") {
            if (!composing[destinationField]) {
                deps.setText(destinationField, "");
            }
            return;
        }
        if (experimental) {
            await wait(1500);
            if (!ownsDraft()) {
                return;
            }
        }
        const translated = await deps.translate(source, reverse);
        if (translated && ownsDraft()) {
            deps.setText(destinationField, translated);
        }
    }

    return { run, invalidate, compositionStart, compositionEnd };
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
