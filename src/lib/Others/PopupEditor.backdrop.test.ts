// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/parser/parser.svelte", () => ({
    ParseMarkdown: vi.fn(async (text: string) => text),
    risuChatParserForDisplay: vi.fn((text: string) => text),
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import * as popupEditorMode from "src/ts/gui/popupEditorMode";
import { startPopupEditorSession } from "src/ts/popupEditorSession.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { closePopupEditorSession, popUpEditorStore } from "src/ts/stores.svelte";
import { press } from "src/ts/tests/pointerPress";
import PopupEditor from "./PopupEditor.svelte";

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    installFlatDatabase({ characters: [] });
    vi.spyOn(popupEditorMode, "readPopupEditorMonaco").mockReturnValue(false);
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    if (popUpEditorStore.open) closePopupEditorSession(popUpEditorStore.sessionId, "invalidate");
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

function open() {
    startPopupEditorSession("Selectable text");
    instance = mount(PopupEditor, { target });
    flushSync();
    const backdrop = target.querySelector<HTMLElement>("[data-popup-editor]")!;
    const textarea = target.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.value).toBe("Selectable text");
    return { backdrop, textarea };
}

it("stays open when a text selection is dragged out of the panel and released over the backdrop", () => {
    const { backdrop, textarea } = open();
    press(textarea, backdrop);
    flushSync();
    expect(popUpEditorStore.open).toBe(true);
});

it("closes when the press starts and ends on the backdrop", () => {
    const { backdrop } = open();
    press(backdrop);
    flushSync();
    expect(popUpEditorStore.open).toBe(false);
});
