// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/process/modules", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("modules", {
        getModuleLorebooks: vi.fn(() => []),
        getModuleAssets: vi.fn(() => []),
    }),
);
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/bootMocks")).createBootMock("parser"));

import { defaultHotkeys } from "src/ts/defaulthotkeys";
import { discardEditorDraft, editorDrafts } from "src/ts/gui/editorDrafts.svelte";
import type { Database } from "src/ts/storage/database.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { closePopupEditorSession, popUpEditorStore } from "src/ts/stores.svelte";
import { toLangName } from "src/ts/util";
import MultiLangInput from "./MultiLangInput.svelte";
import { reactiveProps } from "../tests/reactiveProps.svelte";

const mounted: ReturnType<typeof mount>[] = [];
const initialPopup = { ...popUpEditorStore };

function renderMultiLang(initialValue: string, initialContext: unknown = "char-a", onInput = vi.fn()) {
    const state = reactiveProps({
        value: initialValue,
        popupEditorContext: initialContext,
    });
    const write = vi.fn((next: string) => {
        state.value = next;
    });
    const target = document.createElement("div");
    document.body.appendChild(target);
    const instance = mount(MultiLangInput, {
        target,
        props: {
            get value() {
                return state.value;
            },
            set value(next: string) {
                write(next);
            },
            get popupEditorContext() {
                return state.popupEditorContext;
            },
            onInput,
        },
    });
    mounted.push(instance);
    flushSync();

    const buttons = () => Array.from(target.querySelectorAll<HTMLButtonElement>("button"));
    const tabButtons = () => {
        const all = buttons();
        const plusIndex = all.findIndex((btn) => btn.textContent?.trim() === "+");
        return plusIndex === -1 ? all : all.slice(0, plusIndex);
    };
    const plusButton = () => buttons().find((btn) => btn.textContent?.trim() === "+")!;
    const addPickerButtons = () => {
        const all = buttons();
        const plusIndex = all.findIndex((btn) => btn.textContent?.trim() === "+");
        const pickerContainer = plusIndex === -1 ? null : all[plusIndex].parentElement?.nextElementSibling;
        if (!pickerContainer || pickerContainer.tagName !== "DIV" || pickerContainer.querySelector("textarea")) {
            return [];
        }
        return Array.from(pickerContainer.querySelectorAll<HTMLButtonElement>("button"));
    };
    const textarea = () => target.querySelector<HTMLTextAreaElement>("textarea")!;

    return {
        state,
        write,
        onInput,
        target,
        tabButtons,
        plusButton,
        addPickerButtons,
        textarea,
    };
}

function typeText(textarea: HTMLTextAreaElement, text: string) {
    textarea.value = text;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabase({
        characters: [],
        personas: [],
        hotkeys: structuredClone(defaultHotkeys),
    } as unknown as Database);
    settings.ui.longPressToPopupEditor = true;
});

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
    Object.assign(popUpEditorStore, initialPopup);
    for (const record of editorDrafts.records) discardEditorDraft(record.id);
    vi.useRealTimers();
});

describe("MultiLangInput", () => {
    it("performs zero writes on mount, tab switches, adding a draft tab, and switching between empty values", () => {
        for (const initial of ["", "Plain notes", "\n# `en`\nEnglish\n# `ko`\nKorean"]) {
            const view = renderMultiLang(initial, "char-initial");
            expect(view.write).not.toHaveBeenCalled();
            expect(view.onInput).not.toHaveBeenCalled();
            expect(view.state.value).toBe(initial);
        }

        const tagged = renderMultiLang("\n# `en`\nEnglish\n# `ko`\nKorean", "char-tabs");
        const koTab = tagged.tabButtons().find((btn) => btn.textContent?.trim() === toLangName("ko"))!;
        koTab.click();
        flushSync();
        expect(tagged.textarea().value).toBe("Korean");
        expect(tagged.write).not.toHaveBeenCalled();
        expect(tagged.onInput).not.toHaveBeenCalled();

        const empty = renderMultiLang("", "char-empty-1");
        empty.plusButton().click();
        flushSync();
        const jaOption = empty.addPickerButtons().find((btn) => btn.textContent?.trim() === toLangName("ja"))!;
        jaOption.click();
        flushSync();
        expect(empty.write).not.toHaveBeenCalled();

        empty.state.popupEditorContext = "char-empty-2";
        flushSync();
        expect(empty.write).not.toHaveBeenCalled();
        expect(empty.onInput).not.toHaveBeenCalled();
        expect(empty.state.value).toBe("");
    });

    it("resets addingLang and syncs plain and preamble notes across character switches without mutating value", () => {
        const view = renderMultiLang("", "char-1");
        view.plusButton().click();
        flushSync();
        expect(view.addPickerButtons().length).toBeGreaterThan(0);

        view.state.popupEditorContext = "char-2";
        flushSync();
        expect(view.addPickerButtons()).toEqual([]);
        expect(view.write).not.toHaveBeenCalled();

        view.state.value = "Plain creator note";
        view.state.popupEditorContext = "char-3";
        flushSync();
        expect(view.write).not.toHaveBeenCalled();
        expect(view.state.value).toBe("Plain creator note");
        expect(view.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("en")]);
        expect(view.textarea().value).toBe("Plain creator note");

        view.state.value = "Intro preamble\n# `ko`\nKorean note";
        view.state.popupEditorContext = "char-4";
        flushSync();
        expect(view.write).not.toHaveBeenCalled();
        expect(view.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("ko"), toLangName("xx")]);
        expect(view.textarea().value).toBe("Korean note");
        view.tabButtons()
            .find((btn) => btn.textContent?.trim() === toLangName("xx"))!
            .click();
        flushSync();
        expect(view.textarea().value).toBe("Intro preamble");
        expect(view.write).not.toHaveBeenCalled();
    });

    it("edits only the new character's language after switching away from a selected translation", () => {
        const view = renderMultiLang("\n# `en`\nFirst\n# `ko`\n안녕");
        view.tabButtons()[1].click();
        flushSync();
        expect(view.textarea().value).toBe("안녕");

        view.state.popupEditorContext = "char-b";
        view.state.value = "\n# `ja`\nこんにちは";
        flushSync();
        expect(view.textarea().value).toBe("こんにちは");
        expect(view.write).not.toHaveBeenCalled();
        typeText(view.textarea(), "こんばんは");
        expect(view.state.value).toBe("\n# `ja`\nこんばんは");
    });

    it("clears non-final ko while keeping ja, prunes empty draft on tab switch, and writes empty string when clearing the sole language", () => {
        const multi = renderMultiLang("\n# `ko`\n안녕\n# `ja`\nこんにちは", "char-multi");
        expect(multi.textarea().value).toBe("안녕");

        typeText(multi.textarea(), "");
        expect(multi.write).toHaveBeenCalledTimes(1);
        expect(multi.state.value).toBe("\n# `ja`\nこんにちは");
        expect(multi.onInput).toHaveBeenCalledTimes(1);
        expect(multi.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("ko"), toLangName("ja")]);

        const jaTab = multi.tabButtons().find((btn) => btn.textContent?.trim() === toLangName("ja"))!;
        jaTab.click();
        flushSync();
        expect(multi.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("ja")]);
        expect(multi.textarea().value).toBe("こんにちは");
        expect(multi.write).toHaveBeenCalledTimes(1);

        const single = renderMultiLang("\n# `ko`\n안녕", "char-single");
        typeText(single.textarea(), "");
        expect(single.state.value).toBe("");
        expect(single.onInput).toHaveBeenCalledTimes(1);
    });

    it("hides existing languages in the add picker and scopes the textarea popup editor context by language", async () => {
        const view = renderMultiLang("\n# `en`\nShared\n# `ko`\nShared", "char-popup");
        view.plusButton().click();
        flushSync();

        const pickerLabels = view.addPickerButtons().map((btn) => btn.textContent?.trim());
        expect(pickerLabels).not.toContain(toLangName("en"));
        expect(pickerLabels).not.toContain(toLangName("ko"));
        expect(pickerLabels).toContain(toLangName("ja"));

        view.textarea().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(popUpEditorStore.open).toBe(true);
        popUpEditorStore.value = "Edited in English popup";

        const koTab = view.tabButtons().find((btn) => btn.textContent?.trim() === toLangName("ko"))!;
        koTab.click();
        flushSync();
        await tick();

        expect(popUpEditorStore.open).toBe(false);
        expect(view.state.value).toBe("\n# `en`\nShared\n# `ko`\nShared");
        expect(view.textarea().value).toBe("Shared");

        view.textarea().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        flushSync();
        expect(popUpEditorStore.open).toBe(true);
        popUpEditorStore.value = "Edited in Korean popup";
        closePopupEditorSession(popUpEditorStore.sessionId, "accept");
        await tick();
        await tick();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();

        expect(view.textarea().value).toBe("Edited in Korean popup");
        expect(view.state.value).toBe("\n# `en`\nShared\n# `ko`\nEdited in Korean popup");
        expect(view.onInput).toHaveBeenCalledTimes(1);
    });

    it("promotes edited plain notes into an en section and prunes unused draft tabs on tab switch", () => {
        const plain = renderMultiLang("Plain note", "char-plain");
        expect(plain.textarea().value).toBe("Plain note");
        expect(plain.write).not.toHaveBeenCalled();

        typeText(plain.textarea(), "Edited plain note");
        expect(plain.state.value).toBe("\n# `en`\nEdited plain note");

        plain.plusButton().click();
        flushSync();
        const jaOption = plain.addPickerButtons().find((btn) => btn.textContent?.trim() === toLangName("ja"))!;
        jaOption.click();
        flushSync();
        expect(plain.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("en"), toLangName("ja")]);
        expect(plain.state.value).toBe("\n# `en`\nEdited plain note");

        plain
            .tabButtons()
            .find((btn) => btn.textContent?.trim() === toLangName("en"))!
            .click();
        flushSync();
        expect(plain.tabButtons().map((btn) => btn.textContent?.trim())).toEqual([toLangName("en")]);
        expect(plain.textarea().value).toBe("Edited plain note");
        expect(plain.write).toHaveBeenCalledTimes(1);
    });
});
