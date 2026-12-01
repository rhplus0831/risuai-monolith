import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The popup editor is one modal shared by every field that can open it. A session id names the
// opener a given open belongs to: a stale opener (a field that lost its popup to a newer open, or a
// closed popup's own callbacks) can neither close a newer session nor write its text back. The
// module graph beyond the records is mocked as in `stores.simpleCharacter.test.ts`.

vi.mock("./storage/characterStore.svelte", () => ({ selectedCharacter: () => null }));
vi.mock("./storage/chatStore.svelte", async () =>
    (await import("./storage/tests/chatStoreMock")).createChatStoreMock(),
);
vi.mock("./storage/settingsViews.svelte", () => ({
    settings: { modules: [], enabledModules: [] },
    activePreset: { id: "preset", moduleIntergration: "" },
    activePersona: { id: "persona" },
}));
vi.mock("./process/modules", () => ({ moduleUpdate: vi.fn() }));
vi.mock("./parser/parser.svelte", () => ({}));
vi.mock("./alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lang", () => ({ language: {} }));
vi.mock("./network/generationJobs", () => ({ generationClientId: () => "client" }));
vi.mock("./plugins/apiV3/pluginContext", () => ({ capturePluginContext: () => undefined, invokeHook: vi.fn() }));
vi.mock("./plugins/pluginHooks", () => ({ pluginHooks: {} }));
vi.mock("./storage/serverAuth", () => ({ authFetch: vi.fn() }));
vi.mock("./storage/resourceClient", async () =>
    (await import("./storage/tests/resourceClientMock")).createResourceClientMock(),
);
vi.mock("./util", () => ({ checkPersonaBinded: () => undefined }));

import {
    closePopupEditorSession,
    isPopupEditorSessionCurrent,
    openPopupEditorSession,
    popUpEditorStore,
} from "./stores.svelte";
import { createAlertQueue, registerAlertLayer } from "./alertQueue";
import {
    canApplyPopupEditorResult,
    finishPopupEditorSession,
    setPopupEditorSessionValue,
    startPopupEditorSession,
} from "./popupEditorSession.svelte";
import { discardEditorDraft, editorDrafts } from "./gui/editorDrafts.svelte";

const initial = { ...popUpEditorStore };

beforeEach(() => Object.assign(popUpEditorStore, initial));
afterEach(() => {
    Object.assign(popUpEditorStore, initial);
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe("popup editor sessions", () => {
    it("opens with the field's text and language under a fresh id that the store shows as current", () => {
        const first = openPopupEditorSession("first draft", "lua");
        expect(popUpEditorStore).toMatchObject({
            open: true,
            value: "first draft",
            language: "lua",
            mode: "default",
            sessionId: first,
        });
        expect(isPopupEditorSessionCurrent(first)).toBe(true);

        const second = openPopupEditorSession("second draft");
        expect(second).not.toBe(first);
        expect(popUpEditorStore).toMatchObject({ open: true, value: "second draft", language: "markdown" });
        expect(isPopupEditorSessionCurrent(first)).toBe(false);
        expect(isPopupEditorSessionCurrent(second)).toBe(true);
    });

    it("opens the next default session in Markdown after closing a literal session", () => {
        const literal = openPopupEditorSession("Show {{upper::green}}", undefined, "literal");
        expect(popUpEditorStore).toMatchObject({ open: true, mode: "literal", language: "plaintext" });
        expect(closePopupEditorSession(literal)).toBe(true);
        expect(popUpEditorStore.open).toBe(false);

        openPopupEditorSession("New draft");
        expect(popUpEditorStore).toMatchObject({ open: true, mode: "default", language: "markdown" });
    });

    it("closes only the current session, so a stale opener leaves a newer popup open", () => {
        const first = openPopupEditorSession("first draft");
        const second = openPopupEditorSession("second draft");

        expect(closePopupEditorSession(first)).toBe(false);
        expect(popUpEditorStore.open).toBe(true);
        expect(closePopupEditorSession(second)).toBe(true);
        expect(popUpEditorStore.open).toBe(false);
        // The closed session stays the current one until the next open, so its owner can still tell
        // that the popup it opened is the one that closed.
        expect(isPopupEditorSessionCurrent(second)).toBe(true);
    });
});

it.each(["accept", "invalidate", "unmount", "supersede"] as const)(
    "settles %s once with the captured text and an explicit write decision",
    async (reason) => {
        const handle = startPopupEditorSession("base");
        setPopupEditorSessionValue(handle.id, "typed");
        expect(closePopupEditorSession(handle.id, reason)).toBe(true);
        expect(closePopupEditorSession(handle.id, reason)).toBe(false);
        const result = await handle.closed;
        expect(result).toEqual({ sessionId: handle.id, reason, value: "typed" });
        expect(canApplyPopupEditorResult(result)).toBe(reason === "accept");
        expect(canApplyPopupEditorResult({ ...result })).toBe(false);
        expect(editorDrafts.records).toMatchObject([{ base: "base", value: "typed", state: "preserved" }]);
        finishPopupEditorSession(result, true);
        expect(canApplyPopupEditorResult(result)).toBe(false);
        expect(editorDrafts.records).toHaveLength(reason === "accept" ? 0 : 1);
    },
);

it("ignores delayed events from a superseded session and retains its draft after a failed commit", async () => {
    const first = startPopupEditorSession("first");
    setPopupEditorSessionValue(first.id, "first typed");
    const second = startPopupEditorSession("second");
    const rejected = await first.closed;
    expect(rejected).toEqual({ sessionId: first.id, reason: "supersede", value: "first typed" });
    setPopupEditorSessionValue(first.id, "late first event");
    expect(popUpEditorStore.value).toBe("second");
    setPopupEditorSessionValue(second.id, "second typed");
    closePopupEditorSession(second.id);
    const accepted = await second.closed;
    finishPopupEditorSession(accepted, false);
    expect(editorDrafts.records.map((record) => record.value)).toEqual(["first typed", "second typed"]);
});

it("preserves a read-only accept without granting write-back", async () => {
    const unsaved = vi.fn();
    const handle = startPopupEditorSession("base", undefined, undefined, () => true, { onUnsaved: unsaved });
    setPopupEditorSessionValue(handle.id, "typed");
    closePopupEditorSession(handle.id);
    const result = await handle.closed;
    expect(canApplyPopupEditorResult(result)).toBe(false);
    finishPopupEditorSession(result, true);
    expect(editorDrafts.records).toMatchObject([{ value: "typed", state: "preserved" }]);
    expect(unsaved).toHaveBeenCalledExactlyOnceWith("typed", "accept");
});

it("invalidates and preserves a child synchronously before its parent alert tears down", async () => {
    vi.useFakeTimers();
    const queue = createAlertQueue({ type: "none", msg: "" });
    const parent = queue.open({ type: "hypaV2", msg: "" });
    const element = document.createElement("div");
    element.setAttribute("data-alert-dialog", "");
    const opener = document.createElement("textarea");
    element.append(opener);
    document.body.append(element);
    const registration = registerAlertLayer(element, parent);
    const handle = startPopupEditorSession("base", undefined, undefined, undefined, { opener });
    setPopupEditorSessionValue(handle.id, "typed before removal");
    parent.cancel();
    expect(popUpEditorStore.open).toBe(false);
    expect(element.isConnected).toBe(true);
    expect(editorDrafts.records).toMatchObject([{ value: "typed before removal", state: "preserved" }]);
    expect(await handle.closed).toEqual({ sessionId: handle.id, reason: "invalidate", value: "typed before removal" });
    registration.destroy();
});
