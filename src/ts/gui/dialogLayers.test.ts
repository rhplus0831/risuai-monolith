import { get, type Writable } from "svelte/store";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        terminalNotice: (await import("svelte/store")).writable<string | null>(null),
    }),
);

import { terminalNotice } from "src/ts/alert";
import { registerAlertLayer, type AlertDialog } from "src/ts/alertQueue";
import { startPopupEditorSession, closePopupEditorSession, popUpEditorStore } from "src/ts/popupEditorSession.svelte";
import { memoPanelOpen, hypaV3ModalOpen } from "src/ts/screenVisibility";
import { chatCheckpointsDialog } from "src/ts/checkpoints/chatCheckpoints.svelte";
import { chatHistoryDialog } from "src/ts/checkpoints/chatHistory.svelte";
import { loreBudgetStopFixture } from "src/ts/process/tests/loreBudgetStopFixture";
import {
    alertStore,
    chatBindingDialog,
    loreBudgetStopDialog,
    openModelPresetList,
    openPersonaList,
    openPresetList,
} from "src/ts/stores.svelte";
import { discardEditorDraft, editorDrafts } from "./editorDrafts.svelte";
import {
    alertLayerZIndex,
    canRestoreLayerFocus,
    dialogLayerZ,
    editorNavigationBlocked,
    topBindingLayer,
    topEscapeOwner,
} from "./dialogLayers";

const dialogs: AlertDialog[] = [];
function alert() {
    const handle = alertStore.open({ type: "ask", msg: "Continue?" });
    dialogs.push(handle);
    return handle;
}
function layer(attribute: string) {
    const element = document.createElement("div");
    element.setAttribute(attribute, "");
    element.setAttribute("role", "dialog");
    const button = document.createElement("button");
    element.append(button);
    document.body.append(element);
    return { element, button };
}

afterEach(async () => {
    closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
    vi.useFakeTimers();
    for (const dialog of dialogs.splice(0)) dialog.cancel();
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    (terminalNotice as Writable<string | null>).set(null);
    for (const store of [openModelPresetList, openPersonaList, openPresetList, memoPanelOpen, hypaV3ModalOpen])
        store.set(false);
    chatBindingDialog.set(null);
    loreBudgetStopDialog.set(null);
    chatHistoryDialog.set(null);
    chatCheckpointsDialog.set(null);
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    document.body.replaceChildren();
});

it("orders panels, plugins, alerts, popup editors, covering alerts, and terminal notices", () => {
    expect(dialogLayerZ).toEqual({
        panel: 50,
        plugin: 1000,
        alert: 1100,
        popupEditor: 1101,
        alertAbovePopup: 1102,
        terminal: 1110,
    });
    expect(alertLayerZIndex()).toBe(1100);
    expect(topEscapeOwner()).toBeNull();
    expect(topBindingLayer()).toBeNull();
    expect(editorNavigationBlocked()).toBe(false);
});

it("gives a child popup Escape and focus ownership above its visible parent alert", () => {
    const parent = alert();
    const alertLayer = layer("data-alert-dialog");
    registerAlertLayer(alertLayer.element, parent);
    const popup = layer("data-popup-editor");
    startPopupEditorSession("base", undefined, undefined, undefined, { opener: alertLayer.button });
    expect(alertLayerZIndex()).toBe(1100);
    expect(topEscapeOwner()).toBe("popupEditor");
    expect(topBindingLayer()).toBe("popupEditor");
    expect(editorNavigationBlocked()).toBe(true);
    expect(canRestoreLayerFocus(alertLayer.button)).toBe(false);
    expect(canRestoreLayerFocus(popup.button)).toBe(true);
    closePopupEditorSession(popUpEditorStore.sessionId);
    expect(topEscapeOwner()).toBe("alert");
    expect(canRestoreLayerFocus(alertLayer.button)).toBe(true);
    expect(canRestoreLayerFocus(popup.button)).toBe(false);
});

it("gives a covering alert Escape and focus while retaining popup binding compatibility", () => {
    const popup = layer("data-popup-editor");
    startPopupEditorSession("base");
    alert();
    const covering = layer("data-alert-dialog");
    expect(alertLayerZIndex()).toBe(1102);
    expect(topEscapeOwner()).toBe("alert");
    expect(topBindingLayer()).toBe("popupEditor");
    expect(editorNavigationBlocked()).toBe(true);
    expect(canRestoreLayerFocus(popup.button)).toBe(false);
    expect(canRestoreLayerFocus(covering.button)).toBe(true);
    (terminalNotice as Writable<string | null>).set("Session ended");
    expect(topEscapeOwner()).toBe("terminal");
    expect(editorNavigationBlocked()).toBe(true);
    expect(canRestoreLayerFocus(covering.button)).toBe(false);
    expect(canRestoreLayerFocus(popup.button)).toBe(false);
});

it("follows binding layer precedence and restores focus only inside the remaining dialog", () => {
    const ref = { chaId: "character", chatId: "chat" };
    const panel = layer("data-panel");
    const outside = document.createElement("button");
    document.body.append(outside);
    const bindings = [
        [() => chatBindingDialog.set(ref), "bindingDialog"],
        [() => chatCheckpointsDialog.set(ref), "checkpointsDialog"],
        [
            () =>
                chatHistoryDialog.set({
                    characterId: ref.chaId,
                    chatId: ref.chatId,
                    chatName: "Chat",
                    characterName: "Character",
                }),
            "historyDialog",
        ],
        [() => openPresetList.set({ chatRef: ref }), "presetList"],
        [() => openModelPresetList.set({ chatRef: ref }), "modelPresetList"],
        [() => openPersonaList.set({ chatRef: ref }), "personaList"],
        [
            () => loreBudgetStopDialog.set({ ref, stop: loreBudgetStopFixture, messageKept: false, resolve: vi.fn() }),
            "loreBudgetStopDialog",
        ],
    ] as const;
    for (const [open, owner] of bindings) {
        open();
        expect(topBindingLayer()).toBe(owner);
        expect(topEscapeOwner()).toBe(owner);
        expect(editorNavigationBlocked()).toBe(true);
        expect(canRestoreLayerFocus(panel.button)).toBe(true);
        expect(canRestoreLayerFocus(outside)).toBe(false);
    }
});

it.each([
    { store: memoPanelOpen, owner: "memo" },
    { store: hypaV3ModalOpen, owner: "memory" },
] as const)("blocks navigation and contains focus for the $owner modal", ({ store, owner }) => {
    const panel = layer("data-panel");
    const outside = document.createElement("button");
    document.body.append(outside);
    store.set(true);
    expect(get(store)).toBe(true);
    expect(topEscapeOwner()).toBe(owner);
    expect(topBindingLayer()).toBeNull();
    expect(editorNavigationBlocked()).toBe(true);
    expect(canRestoreLayerFocus(panel.button)).toBe(true);
    expect(canRestoreLayerFocus(outside)).toBe(false);
    store.set(false);
    expect(canRestoreLayerFocus(outside)).toBe(true);
    outside.remove();
    expect(canRestoreLayerFocus(outside)).toBe(false);
    panel.element.setAttribute("aria-modal", "true");
    expect(editorNavigationBlocked()).toBe(true);
});
