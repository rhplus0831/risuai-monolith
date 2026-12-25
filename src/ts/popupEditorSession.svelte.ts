import { onVisibleAlertRemoval, parentAlertForElement, type AlertDialog } from "src/ts/alertQueue";
import { language as uiLanguage } from "src/lang";
import { languageEnglish } from "src/lang/en";
import {
    createEditorDraft,
    preserveEditorDraft,
    restoreEditorDraft,
    savedEditorDraft,
    submitEditorDraft,
    updateEditorDraft,
    type DraftIdentity,
    type DraftSubmission,
} from "src/ts/gui/editorDrafts.svelte";

export type PopupCloseReason = "accept" | "invalidate" | "unmount" | "supersede";
export type PopupResult = { sessionId: number; reason: PopupCloseReason; value: string };
export type PopupSessionHandle = { id: number; draftId: number; closed: Promise<PopupResult> };
type PopupOptions = {
    identity?: DraftIdentity;
    label?: string;
    opener?: HTMLElement | null;
    canAccept?: () => boolean;
    hasBaselineChanged?: () => boolean;
    mayHoldKey?: boolean;
    onUnsaved?: (value: string, reason: PopupCloseReason) => void;
};
const state = $state({
    open: false,
    value: "",
    mode: "default" as "default" | "literal",
    language: "markdown",
    sessionId: 0,
    isReadOnly: undefined as (() => boolean) | undefined,
});
// Queue handles are identity tokens; reactive deep proxies would break their equality.
let parentAlertHandle = $state.raw<AlertDialog | null>(null);
type Session = {
    id: number;
    value: string;
    base: string;
    draftId: number;
    settle: (result: PopupResult) => void;
    isReadOnly?: () => boolean;
    options: PopupOptions;
    parentAlert: AlertDialog | null;
};
let active: Session | undefined;
let nextSessionId = 0;
// Teardown can see pre-flush rune values. Identity and text here remain authoritative in the same turn.
let currentSessionId = 0;
const submissions = new WeakMap<PopupResult, DraftSubmission>();
const accepted = new WeakSet<PopupResult>();

/** Compatibility surface: every write updates the session snapshot before notifying reactive readers. */
export const popUpEditorStore: {
    open: boolean;
    value: string;
    mode: "default" | "literal";
    language: string;
    sessionId: number;
    isReadOnly?: () => boolean;
    parentAlert?: AlertDialog | null;
} = {
    get open() {
        return state.open;
    },
    set open(value: boolean) {
        if (!value && active) closePopupEditorSession(active.id);
        else state.open = value;
    },
    get value() {
        return state.value;
    },
    set value(value: string) {
        if (active) {
            active.value = value;
            updateEditorDraft(active.draftId, value);
        }
        state.value = value;
    },
    get mode() {
        return state.mode;
    },
    set mode(value: typeof state.mode) {
        state.mode = value;
    },
    get language() {
        return state.language;
    },
    set language(value: string) {
        state.language = value;
    },
    get sessionId() {
        return state.sessionId;
    },
    set sessionId(value: number) {
        state.sessionId = value;
    },
    get isReadOnly() {
        return state.isReadOnly;
    },
    set isReadOnly(value: (() => boolean) | undefined) {
        state.isReadOnly = value;
    },
    get parentAlert() {
        return parentAlertHandle;
    },
    set parentAlert(value: AlertDialog | null) {
        parentAlertHandle = value;
    },
};

export function startPopupEditorSession(
    base: string,
    language = "markdown",
    mode: typeof state.mode = "default",
    isReadOnly?: () => boolean,
    options: PopupOptions = {},
): PopupSessionHandle {
    if (active) closePopupEditorSession(active.id, "supersede");
    const id = ++nextSessionId;
    const opener =
        options.opener ??
        (typeof document !== "undefined" && document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null);
    options = { ...options, opener };
    const parentAlert = parentAlertForElement(opener);
    const value = restoreEditorDraft(options.identity, base) ?? base;
    const draftId = createEditorDraft({
        identity: options.identity,
        label: options.label ?? uiLanguage.unsavedEditorDrafts?.unnamed ?? languageEnglish.unsavedEditorDrafts.unnamed,
        base,
        value,
        mayHoldKey: options.mayHoldKey,
    });
    let settle!: Session["settle"];
    const closed = new Promise<PopupResult>((resolve) => {
        settle = resolve;
    });
    active = { id, value, base, draftId, settle, isReadOnly, options, parentAlert };
    currentSessionId = id;
    state.value = value;
    state.mode = mode;
    state.language = mode === "literal" ? "plaintext" : language;
    state.sessionId = id;
    state.isReadOnly = isReadOnly;
    parentAlertHandle = parentAlert;
    state.open = true;
    return { id, draftId, closed };
}

/** Legacy callers still receive a number; new owners await the immutable handle's settlement. */
export function openPopupEditorSession(
    value: string,
    language = "markdown",
    mode: typeof state.mode = "default",
    isReadOnly?: () => boolean,
): number {
    return startPopupEditorSession(value, language, mode, isReadOnly).id;
}
export function isPopupEditorSessionCurrent(sessionId: number): boolean {
    return currentSessionId === sessionId;
}
export function popupEditorOpener(): HTMLElement | null {
    return active?.options.opener ?? null;
}
export function popupEditorSessionValue(sessionId: number): string | undefined {
    return active?.id === sessionId ? active.value : undefined;
}
export function closePopupEditorSession(sessionId: number, reason: PopupCloseReason = "accept"): boolean {
    if (!active || active.id !== sessionId) return false;
    const session = active;
    const canWrite = reason === "accept" && !session.isReadOnly?.() && (session.options.canAccept?.() ?? true);
    const result = Object.freeze({ sessionId, reason, value: session.value });
    if (canWrite) accepted.add(result);
    const submitted = submitEditorDraft(session.draftId);
    if (submitted) submissions.set(result, submitted);
    // Preserve before clearing callbacks or shared state, including a valid accept awaiting its owner.
    preserveEditorDraft(session.draftId, session.options.hasBaselineChanged?.() ?? false);
    active = undefined;
    state.open = false;
    state.isReadOnly = undefined;
    parentAlertHandle = null;
    session.settle(result);
    if (!canWrite && session.value !== session.base) session.options.onUnsaved?.(session.value, reason);
    return true;
}
export function canApplyPopupEditorResult(result: PopupResult): boolean {
    return accepted.has(result);
}
/** Delayed editor events cannot write into a replacement session. */
export function setPopupEditorSessionValue(sessionId: number, value: string): void {
    if (active?.id === sessionId) popUpEditorStore.value = value;
}
export function finishPopupEditorSession(result: PopupResult, committed: boolean): void {
    const submitted = submissions.get(result);
    if (committed && accepted.has(result)) savedEditorDraft(submitted);
    accepted.delete(result);
    submissions.delete(result);
}

// Queue removal runs before its store publishes teardown of the parent alert.
onVisibleAlertRemoval((handle) => {
    if (active?.parentAlert === handle) closePopupEditorSession(active.id, "invalidate");
});
