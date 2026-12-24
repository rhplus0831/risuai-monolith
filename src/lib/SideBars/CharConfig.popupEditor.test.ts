// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";

// `CharConfig`'s fields follow the selected character, which the previous/next character hotkeys
// change while a popup editor stays open. Each field passes its character as the popup's context,
// so a popup opened on one character is preserved after a switch without landing in the next
// one, even when both hold the same text. Mounted over the real records, selection, and popup
// editor; unrelated panels and file loading are doubled.

vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        holdFileSrc: () => ({ src: Promise.resolve(""), release: () => {} }),
        getFileSrc: vi.fn(async () => ""),
    }),
);
vi.mock("src/ts/characters", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/characters")>()),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    countTokens: vi.fn(async () => 0),
}));
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));

import { typeWithPendingChange } from "src/lib/UI/tests/pendingChange";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import { applyRaw, recordData, patchRawCharacter } from "src/ts/storage/records.svelte";
import PromptPresetSettings from "src/lib/Setting/Pages/PromptPresetSettings.svelte";
import { editedPreset } from "src/ts/storage/settingsViews.svelte";
import CharConfig from "./CharConfig.svelte";
import { normalizeCharacter } from "../../../shared/characters";
import { CharConfigSubMenu, closePopupEditorSession, popUpEditorStore } from "src/ts/stores.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import { selectCharacter, selection } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";

let instance: ReturnType<typeof mount> | null = null;

afterEach(() => {
    if (instance) unmount(instance);
    instance = null;
    closePopupEditorSession(popUpEditorStore.sessionId, "unmount");
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    document.body.replaceChildren();
    vi.useRealTimers();
});

it("hides the character editor if a stale selection points to an archived group", () => {
    installFlatDatabaseWithChats({ characters: [{ chaId: "c", type: "character", name: "C", chats: [] }] });
    selectCharacter("c");
    CharConfigSubMenu.set(0);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    expect(target.querySelector("textarea")).not.toBeNull();

    patchRawCharacter("c", [["type", "group"]]);
    // Present a stale selection to exercise the editor's own archive boundary.
    selection.characterId = "c";
    try {
        flushSync();
        expect(target.childElementCount).toBe(0);
    } finally {
        selectCharacter(null);
    }
});

it("shows legacy object toggles as empty text and accepts edits", () => {
    const card = normalizeCharacter({ chaId: "c", name: "C", chats: [], customModuleToggle: "weather=Weather" });
    installFlatDatabaseWithChats({ characters: [card] });
    selectCharacter("c");
    CharConfigSubMenu.set(2);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    const input = [...target.querySelectorAll("textarea")].find((el) => el.value === card.customModuleToggle)!;
    patchRawCharacter("c", [["customModuleToggle", {}]]);
    flushSync();
    expect(input.value).toBe("");
    input.value = "time=Time";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(characterList()[0]).toMatchObject({ customModuleToggle: "time=Time" });
});

it("a field's popup writes the character it opened on; a character switch preserves its text without writing to either character", async () => {
    vi.useFakeTimers();
    const previousPopup = { ...popUpEditorStore };
    try {
        installFlatDatabaseWithChats({
            characters: ["c1", "c2"].map((chaId) => ({
                chaId,
                type: "character",
                name: chaId,
                desc: "",
                chatPage: 0,
                chats: [{ id: `${chaId}-chat`, name: "K", note: "", localLore: [], message: [] }],
            })),
        });
        settings.ui.longPressToPopupEditor = true;
        selectCharacter("c1");
        CharConfigSubMenu.set(0);
        const target = document.createElement("div");
        document.body.append(target);
        instance = mount(CharConfig, { target });
        flushSync();
        // The description is the tab's first field.
        const openDescriptionPopup = () => {
            target
                .querySelector("textarea")!
                .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
            expect(popUpEditorStore).toMatchObject({ open: true, value: "" });
        };
        const closePopupWith = async (text: string) => {
            popUpEditorStore.value = text;
            closePopupEditorSession(popUpEditorStore.sessionId);
            await vi.advanceTimersByTimeAsync(100);
            flushSync();
            await vi.advanceTimersByTimeAsync(0);
            flushSync();
        };
        const descriptions = () => characterList().map((entry) => (entry as { desc: string }).desc);

        openDescriptionPopup();
        popUpEditorStore.value = "typed for c1";
        selectCharacter("c2");
        flushSync();
        await vi.advanceTimersByTimeAsync(100);
        flushSync();
        expect(popUpEditorStore.open).toBe(false);
        expect(descriptions()).toEqual(["", ""]);
        expect(editorDrafts.records).toMatchObject([{ value: "typed for c1", state: "preserved" }]);

        openDescriptionPopup();
        await closePopupWith("typed for c2");
        expect(descriptions()).toEqual(["", "typed for c2"]);
    } finally {
        popUpEditorStore.open = false;
        await vi.advanceTimersByTimeAsync(100);
        Object.assign(popUpEditorStore, previousPopup);
    }
});

it.each(["Description", "Main Prompt"] as const)(
    "preserves the %s popup when its real backing field is remotely replaced",
    async (field) => {
        vi.useFakeTimers();
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c",
                    type: "character",
                    name: "C",
                    desc: "stored description",
                    chats: [{ id: "k", name: "K", note: "", localLore: [], message: [] }],
                },
            ],
            botPresets: [{ id: "p", name: "P", mainPrompt: "stored prompt" }],
        });
        selectCharacter("c");
        CharConfigSubMenu.set(0);
        settings.ui.longPressToPopupEditor = true;
        const target = document.createElement("div");
        document.body.append(target);
        settings.ui.useLegacyGUI = true;
        instance = field === "Description" ? mount(CharConfig, { target }) : mount(PromptPresetSettings, { target });
        flushSync();
        const base = field === "Description" ? "stored description" : "stored prompt";
        const textarea = [...target.querySelectorAll("textarea")].find((field) => field.value === base)!;
        expect(textarea).toBeDefined();
        textarea.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(popUpEditorStore).toMatchObject({ open: true, value: base });
        popUpEditorStore.value = "My unsaved text";
        if (field === "Description") patchRawCharacter("c", [["desc", "Remote replacement"]]);
        else {
            const presets = JSON.parse(JSON.stringify(recordData("presets")));
            presets[0].mainPrompt = "Remote replacement";
            applyRaw("presets", presets);
        }
        flushSync();
        await tick();
        expect(popUpEditorStore.open).toBe(false);
        expect(field === "Description" ? (characterList()[0] as { desc: string }).desc : editedPreset.mainPrompt).toBe(
            "Remote replacement",
        );
        expect(textarea.value).toBe("Remote replacement");
        expect(editorDrafts.records).toHaveLength(1);
        expect(editorDrafts.records[0]).toMatchObject({ base, value: "My unsaved text", state: "conflicted" });
    },
);

it.each([
    ["OUT", "typed for c1", { out: "typed for c1" }],
    ["order", "7", { flag: "g<order 7>" }],
] as const)("keeps a regex script's %s edit in its own character when another one is selected", (field, text, edit) => {
    const script = (chaId: string) => ({
        comment: "rule",
        in: "in",
        out: `${chaId} out`,
        type: "editinput",
        flag: "g<order 1>",
        ableFlag: true,
    });
    installFlatDatabaseWithChats({
        characters: ["c1", "c2"].map((chaId) => ({
            chaId,
            type: "character",
            name: chaId,
            customscript: [script(chaId)],
            chats: [{ id: `${chaId}-chat`, name: "K", note: "", localLore: [], message: [] }],
        })),
    });
    selectCharacter("c1");
    CharConfigSubMenu.set(4);
    const target = document.createElement("div");
    document.body.append(target);
    instance = mount(CharConfig, { target });
    flushSync();
    for (const label of ["rule", "FLAGS"]) {
        [...target.querySelectorAll("button")].find((button) => button.textContent.trim() === label)!.click();
        flushSync();
    }
    const box =
        field === "OUT"
            ? [...target.querySelectorAll("textarea")].find((area) => area.value === "c1 out")!
            : target.querySelector<HTMLInputElement>('input[type="number"]')!;
    const change = typeWithPendingChange(box, text);
    selectCharacter("c2");
    flushSync();
    expect(change).toHaveBeenCalledOnce();
    expect(characterList().map((entry) => (entry as { customscript: unknown }).customscript)).toEqual([
        [{ ...script("c1"), ...edit }],
        [script("c2")],
    ]);
});
