import { get } from "svelte/store";
import { terminalNotice } from "src/ts/alert";
import { popUpEditorStore } from "src/ts/popupEditorSession.svelte";
import { memoPanelOpen, hypaV3ModalOpen } from "src/ts/screenVisibility";
import { chatCheckpointsDialog } from "src/ts/checkpoints/chatCheckpoints.svelte";
import { chatHistoryDialog } from "src/ts/checkpoints/chatHistory.svelte";
import {
    alertStore,
    chatBindingDialog,
    loreBudgetStopDialog,
    openModelPresetList,
    openPersonaList,
    openPresetList,
} from "src/ts/stores.svelte";

export type BindingLayer =
    | "popupEditor"
    | "loreBudgetStopDialog"
    | "personaList"
    | "modelPresetList"
    | "presetList"
    | "historyDialog"
    | "checkpointsDialog"
    | "bindingDialog";

/** Stacking order for panels, plugin overlays, alerts, the popup editor, and terminal notices. */
export const dialogLayerZ = {
    panel: 50,
    plugin: 1000,
    alert: 1100,
    popupEditor: 1101,
    alertAbovePopup: 1102,
    terminal: 1110,
} as const;

/** An open popup editor sits above its parent alert. Other alerts sit above the editor. */
export function alertLayerZIndex(): number {
    return popUpEditorStore.open &&
        (!popUpEditorStore.parentAlert || popUpEditorStore.parentAlert !== alertStore.visibleHandle())
        ? dialogLayerZ.alertAbovePopup
        : dialogLayerZ.alert;
}

export function topEscapeOwner(): BindingLayer | "alert" | "terminal" | "memo" | "memory" | null {
    if (get(terminalNotice) !== null) return "terminal";
    const alert = get(alertStore);
    const hasAlert = alertStore.hasDialogs() || !["none", "toast"].includes(alert.type);
    if (
        popUpEditorStore.open &&
        (!hasAlert ||
            (popUpEditorStore.parentAlert != null && popUpEditorStore.parentAlert === alertStore.visibleHandle()))
    ) {
        return "popupEditor";
    }
    if (hasAlert) return "alert";
    return topBindingLayer() ?? (get(hypaV3ModalOpen) ? "memory" : get(memoPanelOpen) ? "memo" : null);
}

export function editorNavigationBlocked(): boolean {
    return (
        topEscapeOwner() !== null ||
        (typeof document !== "undefined" && document.querySelector('[role="dialog"][aria-modal="true"]') !== null)
    );
}

export function canRestoreLayerFocus(element: HTMLElement): boolean {
    if (!element.isConnected) return false;
    const top = topEscapeOwner();
    if (top === "terminal") return false;
    if (top === "popupEditor") return element.closest("[data-popup-editor]") !== null;
    if (top === "alert") return alertStore.dialogVisible() && element.closest("[data-alert-dialog]") !== null;
    if (element.closest("[data-alert-dialog], [data-popup-editor]")) return false;
    if (top === "memo" || top === "memory") return element.closest('[role="dialog"]') !== null;
    return top === null || element.closest('[role="dialog"]') !== null;
}

/** The open popup editor, or the topmost open chat dialog or picker list in `App.svelte` mount order. */
export function topBindingLayer(): BindingLayer | null {
    // Capture listeners in application panels yield before handling Escape themselves.
    if (popUpEditorStore.open) return "popupEditor";
    if (get(loreBudgetStopDialog)) {
        return "loreBudgetStopDialog";
    }
    if (get(openPersonaList)) {
        return "personaList";
    }
    if (get(openModelPresetList)) {
        return "modelPresetList";
    }
    if (get(openPresetList)) {
        return "presetList";
    }
    if (get(chatHistoryDialog)) {
        return "historyDialog";
    }
    if (get(chatCheckpointsDialog)) {
        return "checkpointsDialog";
    }
    if (get(chatBindingDialog)) {
        return "bindingDialog";
    }
    return null;
}
