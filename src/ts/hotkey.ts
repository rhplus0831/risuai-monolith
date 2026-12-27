import { isArchivedGroup } from "./storage/archivedGroup";
import { selectCharacter } from "./storage/selection.svelte";
import { characterList, selectedCharacter } from "./storage/characterStore.svelte";
import { settings } from "./storage/settingsViews.svelte";
import { get } from "svelte/store";
import {
    alertMd,
    alertNormal,
    alertSelect,
    alertToast,
    alertWait,
    doingAlert,
    alertRequestLogs,
    terminalNotice,
} from "./alert";
import { pickBinding } from "./storage/chatBindingPick";
import {
    alertStore,
    chatBindingDialog,
    gridOpenStore,
    loreBudgetStopDialog,
    openModelPresetList,
    openPersonaList,
    openPresetList,
    OpenRealmStore,
    PlaygroundStore,
    popUpEditorStore,
    SafeModeStore,
    settingsOpen,
} from "./stores.svelte";
import { language } from "src/lang";
import { updateTextThemeAndCSS } from "./gui/colorscheme";
import { defaultHotkeys } from "./defaulthotkeys";
import { previewChat } from "./process/index.svelte";
import { withheldPreviewNoteMarkdown } from "./plugins/devicePlugins";
import { isChatBusy } from "./process/chatStatus.svelte";
import { currentChatRef } from "./storage/chatStore.svelte";
import { RISU_SIDEBAR_DRAG_TYPE } from "./dragTypes";
import { createDialogKeyGate } from "./alertQueue";
import { chatCheckpointsDialog, checkpointLoadBusy } from "./checkpoints/chatCheckpoints.svelte";
import { chatHistoryBusy, chatHistoryDialog } from "./checkpoints/chatHistory.svelte";
import { topBindingLayer, topEscapeOwner, editorNavigationBlocked, type BindingLayer } from "./gui/dialogLayers";
import { serverDialogKey } from "./gui/serverDialog";
import { closePopupEditorSession } from "./popupEditorSession.svelte";
import { isImeComposing } from "./ime";
import { hostMode } from "./network/remoteHost";
import {
    hasAnyHotkeyModifier,
    hotkeyModifiersMatch,
    isPrimaryHotkeyModifierPressed,
    type HotkeyModifierOptions,
} from "./hotkeyModifiers";

/**
 * Document keyboard shortcuts, quick-menu touches and sidebar-drag scroll gestures installed by
 * src/startApp.ts. Installation is not deduplicated. Dialog answers use src/ts/alertQueue.ts's
 * stroke gate; modal notices, checkpoint loading, text entry and src/ts/gui/dialogLayers.ts limit
 * which actions may run. Actions change the stores in src/ts/stores.svelte.ts or dispatch existing
 * UI controls; chat preset choices go through src/ts/storage/chatBindingPick.ts.
 */

/**
 * Installs the key handling (`startApp`, `src/startApp.ts`). Call it once per document: it does not deduplicate its
 * listeners. The first ones let no key past the window while the dialog about servers is open
 * (`src/ts/gui/serverDialog.ts`). The capture-phase `window` keydown and keyup listeners feed the dialog key gate
 * (`createDialogKeyGate`, `src/ts/alertQueue.ts`). The `document` keydown handler:
 * - runs nothing behind the terminal notice or during IME composition;
 * - while a dialog is shown or queued, stops Escape at the document and runs no hotkey: only Enter and Escape answer
 *   the dialog;
 * - in host mode, keeps those dialog keys but runs no shortcuts, preset changes or layer closing;
 * - while a checkpoint load runs with no dialog, swallows every key;
 * - with no alert up, closes the topmost picker list or chat dialog on Escape (`topBindingLayer`,
 *   `src/ts/gui/dialogLayers.ts`), also from a text field, except that an auto-repeated Escape does not answer
 *   the lore budget stop dialog; any other Escape from a text field (except the input dialog's own field)
 *   returns before the dialog, settings, and grid handling;
 * - otherwise on Escape answers the shown dialog (when the key gate accepts the stroke), then, with no dialog and no
 *   binding layer left, closes settings, else the grid. A handled Escape always stops at its owning layer,
 *   but that stroke never closes the grid;
 * - never fires a plain-key hotkey in a text field;
 * - runs the actions of `onePerPress` once while their shortcut is held, and still keeps the browser's default off.
 */
export function initHotkey() {
    for (const type of ["keydown", "keypress", "keyup"] as const) {
        window.addEventListener(type, serverDialogKey, true);
    }

    // Every stroke of Enter and Escape, seen before any element can stop it: a dialog takes a key only
    // from a stroke that began after it appeared (`createDialogKeyGate`).
    const dialogKeys = createDialogKeyGate(alertStore);
    window.addEventListener(
        "keydown",
        (ev) => {
            dialogKeys.keydown(ev);
            if (ev.key !== "Escape" || isImeComposing(ev)) return;
            const owner = topEscapeOwner();
            if (owner === "popupEditor") {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (!ev.repeat && !isImeComposing(ev) && !get(hostMode)) {
                    closePopupEditorSession(popUpEditorStore.sessionId, "accept");
                }
            } else if (owner === "alert") {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                if (!isImeComposing(ev)) {
                    answerDialogKey(ev, null);
                    if (!ev.repeat && !alertStore.hasDialogs() && get(alertStore).type === "progress")
                        alertToast("Alert Closed");
                }
            } else if (ev.repeat) {
                // A held stroke never dismisses a layer revealed by the first Escape.
                ev.preventDefault();
                ev.stopImmediatePropagation();
            }
        },
        true,
    );
    window.addEventListener("keyup", (ev) => dialogKeys.keyup(ev), true);
    window.addEventListener("blur", () => dialogKeys.reset());

    function answerDialogKey(ev: KeyboardEvent, alertInput: HTMLInputElement | null) {
        if (ev.key === "Escape" && alertStore.dialogVisible()) {
            // The shown dialog closes with "" (its caller's dismissal); the toast says so once
            // no other dialog waits.
            if (dialogKeys.accepts(ev)) {
                alertStore.answer("");
                if (!alertStore.hasDialogs()) {
                    alertToast("Alert Closed");
                }
            }
            ev.preventDefault();
        }
        if (ev.key === "Enter" && alertStore.dialogVisible()) {
            const shown = get(alertStore);
            const alertType = shown.type;
            if (ev.target instanceof Element && ev.target.closest("[data-alert-dialog] button")) {
                // A new stroke activates the chosen button; a rejected one cannot click it natively.
                if (!dialogKeys.accepts(ev)) {
                    ev.preventDefault();
                }
            } else if (alertInput || alertType === "ask" || alertType === "normal" || alertType === "error") {
                if (dialogKeys.accepts(ev)) {
                    if (alertType === "ask") {
                        alertStore.answerConfirm(true, shown);
                    } else {
                        alertStore.answer(alertInput ? alertInput.value : "yes", shown);
                    }
                }
                ev.preventDefault();
            }
        }
    }

    document.addEventListener("keydown", async (ev) => {
        // The terminal notice is a modal dialog with its own keys: no shortcut runs behind it.
        if (get(terminalNotice) !== null) {
            return;
        }
        if (isImeComposing(ev)) {
            return;
        }
        if (ev.defaultPrevented) return;
        const hasDialogs = alertStore.hasDialogs();
        const hosting = get(hostMode);
        if (ev.key === "Escape" && hasDialogs) {
            // Panels underneath also listen on window; even a rejected Escape stays with the dialog.
            ev.preventDefault();
            ev.stopPropagation();
        }
        // A checkpoint load holds the modal through its flush and refresh. Alerts above it still
        // handle Enter/Escape below, but no shortcut may send or switch screens behind it.
        const loadingCheckpoint = get(checkpointLoadBusy);
        if (loadingCheckpoint && !hasDialogs) {
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }
        // Escape closes the topmost picker list or binding dialog also from a text field (a preset's
        // rename, or the composer that kept the focus); an alert above it closes first (below).
        const bindingLayer = !hosting && ev.key === "Escape" && !doingAlert() ? topBindingLayer() : null;
        if (bindingLayer) {
            // Lore budget stops open one after another: a held Escape answers only the one it was
            // pressed on, and its repeats still go no further than this layer.
            if (!(bindingLayer === "loreBudgetStopDialog" && ev.repeat)) {
                closeBindingLayer(bindingLayer);
            }
            ev.preventDefault();
            return;
        }
        const alertInput =
            alertStore.dialogVisible() &&
            get(alertStore).type === "input" &&
            ev.target instanceof HTMLInputElement &&
            ev.target.id === "alert-input" &&
            ev.target.closest("[data-alert-dialog]")
                ? ev.target
                : null;
        const alertCheckbox =
            alertStore.dialogVisible() &&
            get(alertStore).type === "ask" &&
            (get(alertStore).confirmCheckbox !== undefined || get(alertStore).confirmChecklist !== undefined) &&
            ev.target instanceof HTMLInputElement &&
            ev.target.type === "checkbox" &&
            ev.target.closest("[data-alert-dialog]");
        const hotkeyModifierOptions: HotkeyModifierOptions = {
            useLegacyMacOSCtrlHotkeys: settings.ui?.useLegacyMacOSCtrlHotkeys ?? false,
        };
        const plainKey = !hasAnyHotkeyModifier(ev, hotkeyModifierOptions);
        if (
            (plainKey || (hasDialogs && ev.shiftKey && ev.key === "Enter")) &&
            isTextEntry(document.activeElement) &&
            !((alertInput || alertCheckbox) && (ev.key === "Enter" || ev.key === "Escape"))
        ) {
            return;
        }

        if (hosting) {
            answerDialogKey(ev, alertInput);
            return;
        }

        // A picker's own shortcut may close it. All underlying actions wait for the editor to leave.
        const owner = topEscapeOwner();
        if (owner && owner !== "alert") {
            const layer = topBindingLayer();
            const action =
                layer === "modelPresetList"
                    ? "modelSelect"
                    : layer === "presetList"
                      ? "presets"
                      : layer === "personaList"
                        ? "persona"
                        : null;
            if (
                action &&
                hotkeyMatches(
                    (settings.hotkeys ?? defaultHotkeys).find((hotkey) => hotkey.action === action),
                    ev,
                    hotkeyModifierOptions,
                )
            ) {
                if (!ev.repeat) closeBindingLayer(layer);
                ev.preventDefault();
                ev.stopPropagation();
            }
            return;
        }

        const hotKeys =
            loadingCheckpoint || hasDialogs ? [] : enabledHotkeys(settings.hotkeys ?? defaultHotkeys, settings.ui);

        // A modal without a store layer can still block navigation. Query the document only
        // once we have a shortcut or layer action to run, including the preset fallback below.
        let checkedModal = owner === "alert";
        let hotkeyRan = false;
        for (const hotkey of hotKeys) {
            let hotKeyRanThisTime = true;

            if (!hotkeyMatches(hotkey, ev, hotkeyModifierOptions)) {
                continue;
            }
            if (!checkedModal && editorNavigationBlocked()) return;
            checkedModal = true;
            if (ev.repeat && onePerPress.has(hotkey.action)) {
                hotkeyRan = true;
                break;
            }
            switch (hotkey.action) {
                case "reroll": {
                    clickQuery(".button-icon-reroll");
                    break;
                }
                case "unreroll": {
                    clickQuery(".button-icon-unreroll");
                    break;
                }
                case "translate": {
                    clickQuery(".button-icon-translate");
                    break;
                }
                case "remove": {
                    clickQuery(".button-icon-remove");
                    break;
                }
                case "edit": {
                    clickQuery(".button-icon-edit");
                    setTimeout(() => {
                        focusQuery(".message-edit-area");
                    }, 100);
                    break;
                }
                case "copy": {
                    clickQuery(".button-icon-copy");
                    break;
                }
                case "focusInput": {
                    hotKeyRanThisTime = focusQuery(".text-input-area");
                    break;
                }
                case "send": {
                    // Sending may advance presetChain; keep the popup editor's bound field stable.
                    if (!popUpEditorStore.open) clickQuery(".button-icon-send");
                    break;
                }
                case "settings": {
                    settingsOpen.set(!get(settingsOpen));
                    break;
                }
                case "home": {
                    selectCharacterFromHotkey(null);
                    break;
                }
                case "presets": {
                    openPresetList.set(!get(openPresetList));
                    break;
                }
                case "persona": {
                    openPersonaList.set(!get(openPersonaList));
                    break;
                }
                case "modelSelect": {
                    openModelPresetList.set(!get(openModelPresetList));
                    break;
                }
                case "toggleCSS": {
                    SafeModeStore.set(!get(SafeModeStore));
                    updateTextThemeAndCSS();
                    break;
                }
                case "prevChar": {
                    // By name; from the first character (or home) there is no previous one.
                    const sorted = sortedByName();
                    const selectedId = selectedCharacter()?.chaId;
                    const currentIndex = sorted.findIndex((v) => v.chaId === selectedId);
                    if (currentIndex <= 0) {
                        return;
                    }
                    selectCharacterFromHotkey(sorted[currentIndex - 1].chaId);
                    break;
                }
                case "nextChar": {
                    // By name; from home it is the first character, from the last there is none.
                    const sorted = sortedByName();
                    const selectedId = selectedCharacter()?.chaId;
                    const currentIndex = sorted.findIndex((v) => v.chaId === selectedId);
                    if (currentIndex >= sorted.length - 1) {
                        return;
                    }
                    selectCharacterFromHotkey(sorted[currentIndex + 1].chaId);
                    break;
                }
                case "quickMenu": {
                    quickMenu();
                    break;
                }
                case "previewRequest": {
                    // The selected chat's request body; refused while that chat has work of its own. It starts
                    // with the note on plugins withheld here, which the preview job ran without.
                    const ref = currentChatRef();
                    if (ref && isChatBusy(ref)) {
                        return false;
                    }
                    alertWait("Loading...");
                    const wait = alertStore.status();
                    ev.preventDefault();
                    ev.stopPropagation();
                    try {
                        const body = await previewChat("previewPrompt", ref ?? undefined);
                        if (body === null) {
                            // Refused or failed: nothing to show.
                            return;
                        }
                        let md = withheldPreviewNoteMarkdown();
                        md += "### Prompt\n";
                        md +=
                            "```json\n" +
                            JSON.stringify(JSON.parse(body), null, 2).replaceAll("```", "\\`\\`\\`") +
                            "\n```\n";
                        alertMd(md);
                    } finally {
                        // A result or an alert has replaced the wait; a silent refusal leaves it to clear.
                        if (wait) {
                            alertStore.clearStatus(wait);
                        }
                    }
                    return;
                }
                case "toggleLog": {
                    alertRequestLogs();
                    break;
                }
                case "quickSettings": {
                    // The quick settings panel is gone; the key stays caught and says where its parts went.
                    alertNormal(language.quickSettingsRemoved);
                    break;
                }
                case "scrollToActiveChar": {
                    if (settings.ui.enableScrollToActiveChar !== false) {
                        window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
                    }
                    break;
                }
                default: {
                    hotKeyRanThisTime = false;
                }
            }

            if (hotKeyRanThisTime) {
                hotkeyRan = true;
                break;
            }
        }

        if (hotkeyRan) {
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }

        const presetKey =
            isPrimaryHotkeyModifierPressed(ev, hotkeyModifierOptions) && !loadingCheckpoint && /^[1-9]$/.test(ev.key);
        if (!checkedModal && (presetKey || ev.key === "Escape") && editorNavigationBlocked()) return;
        if (presetKey) {
            changeToPreset(Number(ev.key) - 1);
            ev.preventDefault();
            ev.stopPropagation();
            return;
        }
        if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.repeat) return;
            if (doingAlert()) {
                answerDialogKey(ev, alertInput);
                return;
            }
            if (get(settingsOpen)) settingsOpen.set(false);
            else if (get(gridOpenStore)) gridOpenStore.set(false);
            return;
        }
        if (ev.key === "Enter") {
            answerDialogKey(ev, alertInput);
        }
    });

    let touchs = 0;
    let touchStartTime = 0;
    //check for triple touch
    document.addEventListener("touchstart", (ev) => {
        if (get(hostMode)) return;
        touchs++;
        if (touchs > 2) {
            if (Date.now() - touchStartTime > 300) {
                return;
            }
            touchs = 0;
            if (doingAlert()) {
                return;
            }
            quickMenu();
        }
        if (touchs === 1) {
            touchStartTime = Date.now();
        }
    });
    document.addEventListener("touchend", (ev) => {
        touchs = 0;
    });

    let lastScrollTime = 0;
    const SCROLL_COOLDOWN = 500;

    document.addEventListener(
        "dragover",
        (ev) => {
            const hotkeyModifierOptions: HotkeyModifierOptions = {
                useLegacyMacOSCtrlHotkeys: settings.ui?.useLegacyMacOSCtrlHotkeys ?? false,
            };
            if (hotkeyModifiersMatch({ ctrl: true, shift: false, alt: false }, ev, hotkeyModifierOptions)) {
                const types = ev.dataTransfer?.types || [];
                const isCharacterDrag = types.includes(RISU_SIDEBAR_DRAG_TYPE);

                if (isCharacterDrag) {
                    if (settings.ui.enableScrollToActiveChar !== false) {
                        const now = Date.now();
                        if (now - lastScrollTime > SCROLL_COOLDOWN) {
                            lastScrollTime = now;
                            window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
                        }
                    }
                }
            }
        },
        true,
    );
}

async function quickMenu() {
    const selStr = await alertSelect([language.presets, language.persona, language.cancel]);
    const sel = parseInt(selStr);
    if (sel === 0) {
        openPresetList.set(!get(openPresetList));
    }
    if (sel === 1) {
        openPersonaList.set(!get(openPersonaList));
    }
}

/** As in the sidebar, Home and character switches leave Realm and the playground menu or tool. */
function selectCharacterFromHotkey(chaId: string | null) {
    selectCharacter(chaId);
    PlaygroundStore.set(0);
    OpenRealmStore.set(false);
}

/** Active catalog characters sorted by name for the previous/next hotkeys. */
function sortedByName(): { name: string; chaId: string }[] {
    return characterList()
        .filter((character) => !isArchivedGroup(character) && !character.trashTime)
        .map((v) => ({ name: v.name, chaId: v.chaId }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The keyboard repeats a held shortcut, and each repeat of these would act on one more message. */
const onePerPress = new Set(["remove", "reroll", "send"]);

/**
 * The hotkeys the key handler matches: `scrollToActiveChar` only while its feature is on. The stored
 * list always holds it (the server merges the built-in hotkeys back in), so the filter lives with the
 * readers.
 */
function enabledHotkeys<T extends { action: string }>(
    hotkeys: T[],
    db: { enableScrollToActiveChar?: boolean } | undefined,
): T[] {
    return db?.enableScrollToActiveChar === false
        ? hotkeys.filter((hotkey) => hotkey.action !== "scrollToActiveChar")
        : hotkeys;
}

// Quick Settings only shows a removal notice. Voice and webcam have no dispatchers.
const unlistedHotkeyActions = new Set(["quickSettings", "toggleVoice", "webcam"]);

/** The hotkey table edits the original binding objects without removing hidden actions from storage. */
export function activeHotkeys<T extends { action: string }>(
    hotkeys: T[],
    db: { enableScrollToActiveChar?: boolean } | undefined,
): T[] {
    return enabledHotkeys(hotkeys, db).filter((hotkey) => !unlistedHotkeyActions.has(hotkey.action));
}

/**
 * Whether `ev` is `hotkey`'s stroke. A missing modifier flag means "not held" and is never filled in: the hotkey is
 * the stored record, and a write would save the list.
 */
export function hotkeyMatches(
    hotkey: (typeof settings.hotkeys)[number],
    ev: KeyboardEvent,
    modifierOptions: HotkeyModifierOptions = {},
): boolean {
    if (!hotkey) {
        return false;
    }

    // A missing modifier flag means "not held". The hotkey is the stored record's element, so this
    // only reads it: a write would save the hotkey list.
    const ctrl = hotkey.ctrl ?? false;
    const alt = hotkey.alt ?? false;
    const shift = hotkey.shift ?? false;

    if (!hotkeyModifiersMatch({ ctrl, alt, shift }, ev, modifierOptions)) return false;
    if (hotkey.key.toLowerCase() !== ev.key.toLowerCase()) return false;
    if (!ctrl && !alt && !shift) {
        if (isTextEntry(document.activeElement)) return false;
    }
    return true;
}

/**
 * Whether keys typed into `element` are text, so a plain-key hotkey must not take them: an input, a
 * textarea, editable content, or an EditContext host (Chrome's input element that is neither, as
 * Monaco's would be without `editContext: false`).
 */
function isTextEntry(element: Element | null): boolean {
    if (!element) {
        return false;
    }
    if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
        return true;
    }
    const editable = element.getAttribute("contenteditable");
    if ((element as HTMLElement).isContentEditable || (editable !== null && editable !== "false")) {
        return true;
    }
    return ((element as { editContext?: unknown }).editContext ?? null) !== null;
}

function clickQuery(query: string) {
    let ele = document.querySelector(query) as HTMLElement;
    if (ele) {
        ele.click();
    }
}

function focusQuery(query: string) {
    const target = document.querySelector<HTMLElement>(query);
    if (!target) return false;
    target.focus();
    return document.activeElement === target;
}

function closeBindingLayer(layer: BindingLayer) {
    switch (layer) {
        case "popupEditor":
            closePopupEditorSession(popUpEditorStore.sessionId, "accept");
            break;
        case "loreBudgetStopDialog":
            // Answered as Close through the request, which shows the next waiting stop.
            get(loreBudgetStopDialog)?.resolve("close");
            break;
        case "personaList":
            openPersonaList.set(false);
            break;
        case "modelPresetList":
            openModelPresetList.set(false);
            break;
        case "presetList":
            openPresetList.set(false);
            break;
        case "bindingDialog":
            chatBindingDialog.set(null);
            break;
        case "checkpointsDialog":
            if (!get(checkpointLoadBusy)) chatCheckpointsDialog.set(null);
            break;
        case "historyDialog":
            if (!get(chatHistoryBusy)) chatHistoryDialog.set(null);
            break;
    }
}

/**
 * Ctrl+1..9: picks the prompt preset for the tab's selection, also with a chat open.
 * The number counts the active (not archived) presets in list order, as the list's active view numbers them.
 */
function changeToPreset(num: number) {
    // The popup editor writes its draft back to the field it was opened on when it closes; with a
    // forwarded preset field that is the shown preset, so it must not change meanwhile. Nothing runs
    // behind a picker list or the binding dialog, which may be choosing for another chat.
    if (!doingAlert() && !editorNavigationBlocked()) {
        const pres = settings.presets.filter((preset) => preset.archived !== true);
        if (pres.length > num) {
            if (pickBinding("promptPresetId", pres[num].id, null)) {
                alertToast(`Changed to Preset: ${pres[num].name}`);
            }
        }
    }
}
