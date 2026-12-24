// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sidebar's prompt toggle panel (`Toggles.svelte`): rows from the preset's, the modules' and the
// owner's toggle definitions, written per chat, with the toggle preset controls. The panel holds no
// memory switch (the last test); the per-chat memory control is `ChatMemoryPanel.svelte`.

vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
    getModuleToggles: vi.fn(() => ""),
}));
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { language } from "src/lang";
import { createHypaV3Preset } from "../../../shared/hypaV3Presets.ts";
import { alertConfirm, alertInput } from "src/ts/alert";
import type { TogglePreset } from "../../../shared/togglePresets.ts";
import { selectedCharacter } from "src/ts/storage/characterStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { beginLocalSend } from "src/ts/process/localSends";
import { getModuleToggles } from "src/ts/process/modules";
import {
    assembleChats,
    currentChatRef,
    findChat,
    installChatTrashState,
    seedChats,
    selectChat,
    setChatMeta,
    setChatWorkListener,
    type ChatRef,
} from "src/ts/storage/chatStore.svelte";
import { setRecordWriteListener } from "src/ts/storage/records.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import Toggles from "./Toggles.svelte";

const mounted: ReturnType<typeof mount>[] = [];

function render(chatRef: ChatRef | null = { chaId: "c", chatId: "k" }, presets = true) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(Toggles, { target, props: { chatRef, presets } }));
    flushSync();
    /** The checkbox of the label that carries `name`, or none. */
    const checkbox = (name: string) => {
        const label = [...target.querySelectorAll("label")].find((entry) => entry.textContent?.includes(name));
        return label?.querySelector<HTMLInputElement>("input[type=checkbox]") ?? null;
    };
    return { target, checkbox };
}

beforeEach(() => {
    vi.mocked(alertConfirm).mockReset().mockResolvedValue(false);
    vi.mocked(alertInput).mockReset().mockResolvedValue("");
    vi.mocked(getModuleToggles).mockReturnValue("");
    sessionStorage.clear();
    localStorage.clear();
    installFlatDatabaseWithChats({
        botPresets: [{ id: "toggles", name: "Toggles", customPromptTemplateToggle: "" }],
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                firstMessage: "Hello",
                chatPage: 0,
                chats: [{ id: "k", name: "K", note: "", localLore: [], message: [] }],
            },
        ],
        jailbreakToggle: false,
        togglePresets: [],
    } as any);
    selectCharacter("c");
});

it("renders unset selects at option zero and empty text controls from preset, module, and owner definitions", () => {
    activePreset.customPromptTemplateToggle = "mode=Mode=select=First,Second\ntitle=Title=text\nflag=Flag";
    vi.mocked(getModuleToggles).mockReturnValue("module_mode=Module mode=select=Module first,Module second");
    Object.assign(selectedCharacter()!, {
        customModuleToggle: "owner_mode=Owner mode=select=Owner first,Owner second\nnotes=Notes=textarea",
    });
    const { target, checkbox } = render();
    // The toggle selects only: the preset panel's own select (`data-toggle-preset-select`) comes first.
    const selects = [...target.querySelectorAll<HTMLSelectElement>("select:not([data-toggle-preset-select])")];
    expect(selects.map((select) => [select.value, select.selectedOptions[0]?.textContent])).toEqual([
        ["0", "First"],
        ["0", "Module first"],
        ["0", "Owner first"],
    ]);
    // A select cuts a long option short, so its title names the option in full.
    expect(selects.map((select) => select.title)).toEqual(["First", "Module first", "Owner first"]);
    expect(target.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe("");
    expect(target.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("");
    expect(checkbox("Flag")!.checked).toBe(false);

    settings.globalChatVariables = { toggle_title: "legacy title", toggle_notes: "legacy notes", toggle_mode: "1" };
    setChatMeta({ chaId: "c", chatId: "k" }, { GLGlobalVariables: { toggle_title: "", toggle_notes: "" } });
    flushSync();
    expect(selects[0].value).toBe("1");
    expect(selects[0].title).toBe("Second");
    expect(target.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe("");
    expect(target.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("");
});

it("nests rows between keyless group and groupEnd lines and closes a named group at ==groupEnd", () => {
    activePreset.customPromptTemplateToggle = [
        "=Style=group",
        "inside=Inside",
        "==groupEnd",
        "==divider",
        "named=Named=group",
        "nested=Nested",
        "==groupEnd",
        "outside=Outside",
    ].join("\n");
    const { target, checkbox } = render();
    const groupButton = (name: string) =>
        [...target.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === name);
    expect(groupButton("Style")).toBeDefined();
    expect(groupButton("Named")).toBeDefined();
    expect(target.querySelectorAll("hr")).toHaveLength(1);
    // Grouped rows stay hidden in their closed accordions; the row after the last groupEnd does not.
    expect(checkbox("Inside")).toBeNull();
    expect(checkbox("Nested")).toBeNull();
    expect(checkbox("Outside")).not.toBeNull();
    groupButton("Style")!.click();
    flushSync();
    expect(checkbox("Inside")).not.toBeNull();
    expect(checkbox("Nested")).toBeNull();
});

afterEach(() => {
    setChatWorkListener(null);
    setRecordWriteListener(null);
    for (const component of mounted.splice(0)) {
        unmount(component);
    }
    document.body.innerHTML = "";
});

describe("per-chat prompt toggles", () => {
    const ref = { chaId: "c", chatId: "k" };
    const definitions = "flag=Flag\nmode=Mode=select=First,Second\ntitle=Title=text\nnotes=Notes=textarea";
    const legacy = { toggle_flag: "0", toggle_mode: "0", toggle_title: "legacy", toggle_notes: "legacy notes" };
    const change = (input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
    };
    /** Types without leaving the field: the browser fires no `change` event yet. */
    const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
    };
    const unload = () =>
        assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision: "r1", name: "K", fmIndex: -1 }],
            [{ characterId: "c", revision: "o1", ids: ["k"] }],
        );

    it("checkbox, select, text, and textarea edits preserve other chat keys and never write legacy settings", () => {
        activePreset.customPromptTemplateToggle = definitions;
        settings.globalChatVariables = { ...legacy };
        setChatMeta(ref, { GLGlobalVariables: { toggle_keep: "keep me" } });
        const recordsWritten = vi.fn();
        setRecordWriteListener(recordsWritten);
        const { target, checkbox } = render();
        expect(target.querySelector("fieldset")!.disabled).toBe(false);
        expect(target.textContent).not.toContain("Local Toggles");
        expect(target.textContent).not.toContain("📌");

        checkbox("Flag")!.click();
        flushSync();
        expect(findChat(ref)!.GLGlobalVariables).toEqual({ toggle_keep: "keep me", toggle_flag: "1" });
        change(target.querySelector<HTMLSelectElement>("select:not([data-toggle-preset-select])")!, "1");
        change(target.querySelector<HTMLInputElement>('input[type="text"]')!, "chat title");
        change(target.querySelector("textarea")!, "chat notes");
        expect(findChat(ref)!.GLGlobalVariables).toEqual({
            toggle_keep: "keep me",
            toggle_flag: "1",
            toggle_mode: "1",
            toggle_title: "chat title",
            toggle_notes: "chat notes",
        });
        expect(settings.globalChatVariables).toEqual(legacy);
        expect(recordsWritten).not.toHaveBeenCalled();
    });

    it("uses the supplied chat's preset, module, owner definitions and values while another chat is selected", () => {
        installFlatDatabaseWithChats({
            botPresets: [
                { id: "a", name: "A", customPromptTemplateToggle: "title=Title A=text\nflag=Flag A" },
                { id: "b", name: "B", customPromptTemplateToggle: "title=Title B=text\nflag=Flag B" },
            ],
            characters: [
                {
                    chaId: "a",
                    type: "character",
                    name: "A",
                    customModuleToggle: "owner=Owner A",
                    chats: [
                        {
                            id: "a-chat",
                            name: "A",
                            message: [],
                            promptPresetId: "a",
                            GLGlobalVariables: { toggle_title: "A title", toggle_flag: "1" },
                        },
                    ],
                },
                {
                    chaId: "b",
                    type: "character",
                    name: "B",
                    customModuleToggle: "owner=Owner B",
                    chats: [
                        {
                            id: "b-chat",
                            name: "B",
                            message: [],
                            promptPresetId: "b",
                            GLGlobalVariables: { toggle_title: "B title", toggle_flag: "0" },
                        },
                    ],
                },
            ],
        });
        selectCharacter("b");
        const aRef = { chaId: "a", chatId: "a-chat" };
        vi.mocked(getModuleToggles).mockImplementation((target) =>
            target?.chaId === "a" ? "module=Module A" : "module=Module B",
        );
        const { target, checkbox } = render(aRef);
        expect(target.textContent).toContain("Title A");
        expect(target.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe("A title");
        expect(checkbox("Flag A")!.checked).toBe(true);
        expect(checkbox("Module A")).not.toBeNull();
        expect(checkbox("Owner A")).not.toBeNull();
        expect(target.textContent).not.toMatch(/Title B|Flag B|Module B|Owner B/);
        change(target.querySelector<HTMLInputElement>('input[type="text"]')!, "A edited");
        expect(findChat(aRef)!.GLGlobalVariables).toEqual({ toggle_title: "A edited", toggle_flag: "1" });
        expect(findChat({ chaId: "b", chatId: "b-chat" })!.GLGlobalVariables).toEqual({
            toggle_title: "B title",
            toggle_flag: "0",
        });
    });

    it.each(["unloaded", "null"] as const)(
        "disables per-chat inputs for a %s ref but keeps jailbreak enabled, with no memory switch",
        (state) => {
            activePreset.customPromptTemplateToggle = definitions;
            activePreset.jailbreak = "Jailbreak prompt";
            activePreset.promptTemplate = null;
            settings.ui.jailbreakToggle = false;
            settings.globalChatVariables = { ...legacy };
            setChatMeta(ref, { GLGlobalVariables: { toggle_title: "selected chat title" } });
            if (state === "unloaded") unload();
            const { target, checkbox } = render(state === "null" ? null : ref);
            const fieldset = target.querySelector("fieldset")!;
            expect(fieldset.disabled).toBe(true);
            // The four toggle controls; the preset panel's select sits in the same disabled fieldset.
            expect(fieldset.querySelectorAll("input, select:not([data-toggle-preset-select]), textarea")).toHaveLength(
                4,
            );
            expect(target.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe(
                state === "null" ? "selected chat title" : "legacy",
            );
            const jailbreak = checkbox(language.jailbreakToggle)!;
            expect(jailbreak.disabled).toBe(false);
            expect(jailbreak.closest("fieldset[disabled]")).toBeNull();
            jailbreak.click();
            flushSync();
            expect(settings.ui.jailbreakToggle).toBe(true);
            expect(checkbox(language.chatMemory.enabled)).toBeNull();
            expect(selectedCharacter()!.supaMemory).toBeUndefined();
            expect(settings.globalChatVariables).toEqual(legacy);
        },
    );

    it("opening an existing chat and mounting the panel neither seeds defaults nor writes settings", () => {
        activePreset.customPromptTemplateToggle = definitions;
        settings.globalChatVariables = { ...legacy };
        const chatWritten = vi.fn();
        const recordsWritten = vi.fn();
        setChatWorkListener(chatWritten);
        setRecordWriteListener(recordsWritten);
        selectCharacter(null);
        selectChat("c", "k");
        selectCharacter("c");
        render();
        flushSync();
        expect(findChat(ref)!.GLGlobalVariables).toBeUndefined();
        expect(settings.globalChatVariables).toEqual(legacy);
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
    });

    it("ignores an input event when its chat unloaded after render, before the disabled state flushed", () => {
        activePreset.customPromptTemplateToggle = "title=Title=text";
        settings.globalChatVariables = { ...legacy };
        const { target } = render();
        const input = target.querySelector<HTMLInputElement>('input[type="text"]')!;
        const chatWritten = vi.fn();
        const recordsWritten = vi.fn();
        setChatWorkListener(chatWritten);
        setRecordWriteListener(recordsWritten);
        unload();
        expect(findChat(ref)).toBeUndefined();
        change(input, "too late");
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
        expect(settings.globalChatVariables).toEqual(legacy);
        expect(findChat(ref)).toBeUndefined();
        expect(target.querySelector("fieldset")!.disabled).toBe(true);
    });

    it.each(["before the panel shows the next chat", "as the browser removes the focused control"])(
        "saves an edit to the chat it was begun in when it is committed %s",
        (moment) => {
            const next = { chaId: "c", chatId: "j" };
            const stored = { toggle_title: "same title", toggle_notes: "same notes" };
            installFlatDatabaseWithChats({
                botPresets: [{ id: "toggles", name: "Toggles", customPromptTemplateToggle: definitions }],
                characters: [
                    {
                        chaId: "c",
                        type: "character",
                        name: "C",
                        chats: ["k", "j"].map((id) => ({
                            id,
                            name: id,
                            message: [],
                            GLGlobalVariables: { ...stored },
                        })),
                    },
                ],
            });
            selectCharacter("c");
            selectChat("c", "k");
            const target = document.createElement("div");
            document.body.append(target);
            const props = {
                // Live, as the panel's real parents pass it.
                get chatRef() {
                    return currentChatRef();
                },
            };
            mounted.push(mount(Toggles, { target, props }));
            flushSync();
            const controls = () => ({
                flag: target.querySelector<HTMLInputElement>("fieldset input[type=checkbox]")!,
                mode: target.querySelector<HTMLSelectElement>("select:not([data-toggle-preset-select])")!,
                title: target.querySelector<HTMLInputElement>('input[type="text"]')!,
                notes: target.querySelector("textarea")!,
            });
            const begun = controls();
            begun.title.focus();
            const commit = () => {
                begun.flag.checked = true;
                begun.mode.value = "1";
                begun.title.value = "typed title";
                begun.notes.value = "typed notes";
                for (const control of Object.values(begun))
                    control.dispatchEvent(new Event("change", { bubbles: true }));
            };
            if (moment === "before the panel shows the next chat") {
                selectChat("c", "j");
                commit();
            } else {
                // happy-dom fires no change event for a control that is removed while it is edited.
                const remove = Element.prototype.remove;
                const removal = vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
                    if (this.contains(begun.title)) commit();
                    remove.call(this);
                });
                selectChat("c", "j");
                flushSync();
                removal.mockRestore();
            }
            flushSync();

            expect(findChat(ref)!.GLGlobalVariables).toEqual({
                toggle_flag: "1",
                toggle_mode: "1",
                toggle_title: "typed title",
                toggle_notes: "typed notes",
            });
            const shown = controls();
            expect([shown.flag.checked, shown.mode.value, shown.title.value, shown.notes.value]).toEqual([
                false,
                "0",
                "same title",
                "same notes",
            ]);
            // The abandoned controls write nothing to the chat now shown.
            commit();
            expect(findChat(next)!.GLGlobalVariables).toEqual(stored);
        },
    );

    describe("text typed without leaving the field", () => {
        const releases: (() => void)[] = [];
        const stored = () => findChat(ref)!.GLGlobalVariables;

        beforeEach(() => {
            vi.useFakeTimers();
            activePreset.customPromptTemplateToggle = definitions;
        });
        afterEach(() => {
            for (const release of releases.splice(0)) release();
            vi.useRealTimers();
        });

        it.each(
            (["input[type=text]", "textarea"] as const).flatMap((control) =>
                (["pagehide", "beforeunload", "a starting send", "unmount", "a pause"] as const).map((moment) => ({
                    control,
                    moment,
                })),
            ),
        )("is saved from $control on $moment", async ({ control, moment }) => {
            const key = control === "textarea" ? "toggle_notes" : "toggle_title";
            // The save loop listens from boot, before the panel opens, and sends what is queued by then.
            let queuedForSaveLoop: unknown;
            const saveLoop = () => (queuedForSaveLoop = stored());
            for (const event of ["pagehide", "beforeunload"]) {
                window.addEventListener(event, saveLoop);
                releases.push(() => window.removeEventListener(event, saveLoop));
            }
            const { target } = render();
            const input = target.querySelector<HTMLInputElement | HTMLTextAreaElement>(control)!;
            for (const text of ["ty", "typed"]) type(input, text);
            if (moment === "a starting send") {
                releases.push(beginLocalSend(ref)!);
            } else if (moment === "unmount") {
                await unmount(mounted.pop()!);
                await tick();
            } else if (moment === "a pause") {
                vi.advanceTimersByTime(300);
            } else {
                window.dispatchEvent(new Event(moment));
                expect(queuedForSaveLoop).toEqual({ [key]: "typed" });
            }
            expect(stored()).toEqual({ [key]: "typed" });
        });

        it("is one write per pause and stays in the field as typed", () => {
            const chatWritten = vi.fn();
            setChatWorkListener(chatWritten);
            const input = render().target.querySelector<HTMLInputElement>("input[type=text]")!;
            for (const text of ["t", "ty", "typ"]) {
                type(input, text);
                vi.advanceTimersByTime(299);
            }
            expect(chatWritten).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            flushSync();
            expect(chatWritten).toHaveBeenCalledOnce();
            expect(input.value).toBe("typ");
        });

        it("goes to its own key when typing moves on, and is not written again over a later change", () => {
            const { target } = render();
            const title = target.querySelector<HTMLInputElement>("input[type=text]")!;
            type(title, "typed title");
            type(target.querySelector("textarea")!, "typed notes");
            expect(stored()).toEqual({ toggle_title: "typed title" });
            change(title, "typed title!");
            expect(stored()).toEqual({ toggle_title: "typed title!", toggle_notes: "typed notes" });
            const replaced = { toggle_title: "from a preset", toggle_notes: "from a preset" };
            setChatMeta(ref, { GLGlobalVariables: replaced });
            vi.advanceTimersByTime(1000);
            expect(stored()).toEqual(replaced);
        });
    });
});

describe("toggle preset panel", () => {
    const ref = { chaId: "c", chatId: "k" };
    const definitions = "flag=Flag\nmode=Mode=select=First,Second\ntitle=Title=text\nnotes=Notes=textarea";
    const defaults = { flag: "0", mode: "0", title: "", notes: "" };
    const kinds = { flag: "checkbox", mode: "select", title: "text", notes: "textarea" } as const;
    const legacy = { toggle_unrelated: "legacy must survive" };
    const saved = (id = "p", values = defaults): TogglePreset => ({
        id,
        name: `Preset ${id}`,
        values: { ...values },
        kinds: { ...kinds },
        createdAt: 1,
        updatedAt: 2,
    });
    const select = (target: HTMLElement) => target.querySelector<HTMLSelectElement>("[data-toggle-preset-select]")!;
    const button = (target: HTMLElement, action: "save" | "saveAsNew" | "rename" | "remove") =>
        target.querySelector<HTMLButtonElement>(`button[aria-label="${language.togglePresets[action]}"]`)!;
    const state = (target: HTMLElement) => target.querySelector("[data-toggle-preset-state]")?.textContent ?? null;
    const settle = async () => {
        await Promise.resolve();
        await Promise.resolve();
        flushSync();
    };
    const choose = (target: HTMLElement, id: string) => {
        const input = select(target);
        input.value = id;
        input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const unload = () =>
        assembleChats(
            [{ chaId: "c" }],
            [{ characterId: "c", id: "k", revision: "r1", name: "K", fmIndex: -1 }],
            [{ characterId: "c", revision: "o1", ids: ["k"] }],
        );
    function pending<T>() {
        let resolve!: (value: T) => void;
        const promise = new Promise<T>((done) => {
            resolve = done;
        });
        return { promise, resolve };
    }
    function observeWrites() {
        const chatWritten = vi.fn();
        const recordsWritten = vi.fn();
        setChatWorkListener(chatWritten);
        setRecordWriteListener(recordsWritten);
        return { chatWritten, recordsWritten };
    }

    beforeEach(() => {
        activePreset.customPromptTemplateToggle = definitions;
        settings.globalChatVariables = { ...legacy };
        settings.togglePresets = [saved(), saved("q")];
    });

    it("places the localized preset controls first in the chat fieldset only for enabled value-toggle panels", () => {
        activePreset.customPromptTemplateToggle = "help=Help=caption\nrule=Rule=divider";
        const { target } = render();
        expect(target.querySelector("[data-toggle-presets]")).toBeNull();
        activePreset.customPromptTemplateToggle = definitions;
        flushSync();
        const fieldset = target.querySelector("fieldset")!;
        expect(fieldset.firstElementChild).toBe(target.querySelector("[data-toggle-presets]"));
        expect(fieldset.firstElementChild!.textContent).toContain(language.togglePresets.title);
        expect(select(target).getAttribute("aria-label")).toBe(language.togglePresets.title);
        expect([...select(target).options].map(({ value, textContent }) => [value, textContent])).toEqual([
            ["", language.togglePresets.none],
            ["p", "Preset p"],
            ["q", "Preset q"],
        ]);
        for (const action of ["save", "saveAsNew"] as const)
            expect(button(target, action).title).toBe(language.togglePresets[action]);
        expect(button(target, "rename")).toBeNull();
        expect(button(target, "remove")).toBeNull();
        expect(state(target)).toBeNull();
        setChatMeta(ref, { togglePresetId: "p", GLGlobalVariables: { toggle_flag: "1" } });
        const preview = render(ref, false).target;
        expect(preview.querySelector("[data-toggle-presets]")).toBeNull();
        expect(preview.querySelector("[data-toggle-differs]")).toBeNull();
        expect(preview.querySelector("fieldset")!.querySelectorAll("input, select, textarea")).toHaveLength(4);
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(alertInput).not.toHaveBeenCalled();
    });

    it("shows edited, mismatch and deleted states and marks differing rows of all four kinds inside and outside groups", async () => {
        activePreset.customPromptTemplateToggle =
            definitions +
            "\ng=Group=group\ngflag=Group flag\ngmode=Group mode=select=First,Second\ngtitle=Group title=text\ngnotes=Group notes=textarea\ne=End=groupEnd";
        settings.togglePresets = [
            {
                ...saved(),
                values: { ...defaults, gflag: "0", gmode: "0", gtitle: "", gnotes: "" },
                kinds: { ...kinds, gflag: "checkbox", gmode: "select", gtitle: "text", gnotes: "textarea" },
            },
        ];
        setChatMeta(ref, { togglePresetId: "p" });
        const { target } = render();
        [...target.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === "Group")!.click();
        flushSync();
        expect(state(target)).toBeNull();
        expect(target.querySelectorAll("[data-toggle-differs]")).toHaveLength(0);
        for (const action of ["rename", "remove"] as const)
            expect(button(target, action).title).toBe(language.togglePresets[action]);
        setChatMeta(ref, {
            GLGlobalVariables: {
                toggle_flag: "1",
                toggle_mode: "1",
                toggle_title: "changed",
                toggle_notes: "changed",
                toggle_gflag: "1",
                toggle_gmode: "1",
                toggle_gtitle: "changed",
                toggle_gnotes: "changed",
            },
        });
        flushSync();
        expect(state(target)).toBe(language.togglePresets.edited);
        const markers = [...target.querySelectorAll<HTMLElement>("[data-toggle-differs]")];
        expect(markers.map((marker) => marker.parentElement!.textContent!.trim())).toEqual([
            "Flag",
            "Mode",
            "Title",
            "Notes",
            "Group flag",
            "Group mode",
            "Group title",
            "Group notes",
        ]);
        for (const marker of markers) {
            expect(marker.classList.contains("text-draculared")).toBe(true);
            expect(marker.title).toBe(language.togglePresets.differs);
        }
        setChatMeta(ref, { GLGlobalVariables: {} });
        settings.togglePresets[0].kinds.orphan = "text";
        flushSync();
        expect(state(target)).toBe(language.togglePresets.mismatch);
        expect(target.querySelectorAll("[data-toggle-differs]")).toHaveLength(0);
        delete settings.togglePresets[0].values.title;
        settings.togglePresets[0].kinds.flag = "text";
        flushSync();
        expect(
            [...target.querySelectorAll("[data-toggle-differs]")].map((marker) =>
                marker.parentElement!.textContent!.trim(),
            ),
        ).toEqual(["Flag", "Title"]);
        settings.togglePresets = [];
        flushSync();
        // Svelte's select option observer settles after the option list changes.
        await settle();
        expect(state(target)).toBe(language.togglePresets.deleted);
        expect(select(target).value).toBe("p");
        expect([...select(target).options].map(({ value, textContent }) => [value, textContent])).toEqual([
            ["", language.togglePresets.none],
            ["p", language.togglePresets.deleted],
        ]);
        expect(button(target, "rename")).toBeNull();
        expect(button(target, "remove")).toBeNull();
        setChatMeta(ref, {}, ["togglePresetId"]);
        flushSync();
        expect(state(target)).toBeNull();
        expect(target.querySelectorAll("[data-toggle-differs]")).toHaveLength(0);
    });

    it("saves a new named preset, confirms overwrite, and always asks a name for Save as new or a deleted link", async () => {
        const { target } = render();
        const { recordsWritten } = observeWrites();
        vi.mocked(alertInput).mockResolvedValueOnce("  Mine  ");
        button(target, "save").click();
        await settle();
        expect(alertInput).toHaveBeenCalledWith(language.togglePresets.namePrompt);
        expect(alertConfirm).not.toHaveBeenCalled();
        const firstId = findChat(ref)!.togglePresetId!;
        expect(settings.togglePresets[2]).toMatchObject({ id: firstId, name: "Mine", values: defaults, kinds });
        expect(select(target).value).toBe(firstId);
        setChatMeta(ref, { GLGlobalVariables: { toggle_title: "new title", toggle_keep: "keep" } });
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        button(target, "save").click();
        await settle();
        expect(alertConfirm).toHaveBeenCalledWith(language.togglePresets.overwriteConfirm("Mine"));
        expect(settings.togglePresets).toHaveLength(3);
        expect(settings.togglePresets[2].values).toEqual({ ...defaults, title: "new title" });
        expect(state(target)).toBeNull();
        vi.mocked(alertInput).mockResolvedValueOnce("Copy");
        button(target, "saveAsNew").click();
        await settle();
        expect(alertInput).toHaveBeenCalledTimes(2);
        expect(alertConfirm).toHaveBeenCalledTimes(1);
        expect(settings.togglePresets).toHaveLength(4);
        expect(findChat(ref)!.togglePresetId).toBe(settings.togglePresets[3].id);
        expect(findChat(ref)!.togglePresetId).not.toBe(firstId);
        setChatMeta(ref, { togglePresetId: "deleted" });
        flushSync();
        vi.mocked(alertInput).mockResolvedValueOnce("Replacement");
        button(target, "save").click();
        await settle();
        expect(alertInput).toHaveBeenCalledTimes(3);
        expect(settings.togglePresets[4].name).toBe("Replacement");
        expect(findChat(ref)!.togglePresetId).toBe(settings.togglePresets[4].id);
        expect(new Set(recordsWritten.mock.calls.map(([key]) => key))).toEqual(new Set(["togglePresets"]));
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it("prefills Rename and confirms Delete by name, retaining the deleted link and chat values", async () => {
        setChatMeta(ref, { togglePresetId: "p", GLGlobalVariables: { toggle_title: "chat title" } });
        const { target } = render();
        const { chatWritten } = observeWrites();
        vi.mocked(alertInput).mockResolvedValueOnce("  Renamed  ");
        button(target, "rename").click();
        await settle();
        expect(alertInput).toHaveBeenCalledWith(language.togglePresets.namePrompt, [], "Preset p");
        expect(select(target).selectedOptions[0].textContent).toBe("Renamed");
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        button(target, "remove").click();
        await settle();
        expect(alertConfirm).toHaveBeenCalledWith(language.removeConfirm + "Renamed");
        expect(settings.togglePresets).toEqual([saved("q")]);
        expect(findChat(ref)).toMatchObject({ togglePresetId: "p", GLGlobalVariables: { toggle_title: "chat title" } });
        expect(select(target).value).toBe("p");
        expect(state(target)).toBe(language.togglePresets.deleted);
        expect(chatWritten).not.toHaveBeenCalled();
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it("cancelled and blank save or rename dialogs and cancelled overwrite or delete make no writes", async () => {
        setChatMeta(ref, { togglePresetId: "p" });
        const { target } = render();
        const { chatWritten, recordsWritten } = observeWrites();
        for (const action of ["save", "remove", "saveAsNew", "rename"] as const) {
            button(target, action).click();
            await settle();
        }
        for (const action of ["saveAsNew", "rename"] as const) {
            vi.mocked(alertInput).mockResolvedValueOnce(" \n ");
            button(target, action).click();
            await settle();
        }
        expect(alertConfirm).toHaveBeenCalledTimes(2);
        expect(alertInput).toHaveBeenCalledTimes(4);
        expect(settings.togglePresets).toEqual([saved(), saved("q")]);
        expect(select(target).value).toBe("p");
        expect(findChat(ref)!.GLGlobalVariables).toBeUndefined();
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
    });

    it("restores a cancelled choice, applies an accepted choice and unlinks None without changing values", async () => {
        settings.togglePresets[1].values = { flag: "1", mode: "1", title: "from q", notes: "notes" };
        setChatMeta(ref, { togglePresetId: "p", GLGlobalVariables: { toggle_keep: "keep" } });
        const { target } = render();
        const { chatWritten, recordsWritten } = observeWrites();
        choose(target, "q");
        await settle();
        expect(alertConfirm).toHaveBeenCalledWith(language.togglePresets.applyConfirm("Preset q"));
        expect(select(target).value).toBe("p");
        expect(findChat(ref)).toMatchObject({ togglePresetId: "p", GLGlobalVariables: { toggle_keep: "keep" } });
        expect(chatWritten).not.toHaveBeenCalled();
        vi.mocked(alertConfirm).mockResolvedValueOnce(true);
        choose(target, "q");
        await settle();
        const applied = {
            toggle_keep: "keep",
            toggle_flag: "1",
            toggle_mode: "1",
            toggle_title: "from q",
            toggle_notes: "notes",
        };
        expect(findChat(ref)).toMatchObject({ togglePresetId: "q", GLGlobalVariables: applied });
        expect(select(target).value).toBe("q");
        expect(state(target)).toBeNull();
        choose(target, "");
        await settle();
        expect(Object.hasOwn(findChat(ref)!, "togglePresetId")).toBe(false);
        expect(findChat(ref)!.GLGlobalVariables).toEqual(applied);
        expect(select(target).value).toBe("");
        expect(state(target)).toBeNull();
        expect(alertConfirm).toHaveBeenCalledTimes(2);
        expect(recordsWritten).not.toHaveBeenCalled();
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it("applies equal resolved defaults without confirmation even when the preset has missing values and stale keys", async () => {
        settings.togglePresets = [{ ...saved(), values: { stale: "ignore" }, kinds: {} }];
        const { target } = render();
        choose(target, "p");
        await settle();
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(findChat(ref)).toMatchObject({
            togglePresetId: "p",
            GLGlobalVariables: {
                toggle_flag: "0",
                toggle_mode: "0",
                toggle_title: "",
                toggle_notes: "",
            },
        });
        expect(select(target).value).toBe("p");
        expect(state(target)).toBe(language.togglePresets.mismatch);
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it("guards every handler when the chat unloads before an event, without relying on fieldset disabling", async () => {
        setChatMeta(ref, { togglePresetId: "p" });
        const { target } = render();
        const buttons = ["save", "saveAsNew", "rename", "remove"].map(
            (action: "save" | "saveAsNew" | "rename" | "remove") => button(target, action),
        );
        const { chatWritten, recordsWritten } = observeWrites();
        unload();
        expect(findChat(ref)).toBeUndefined();
        // Intentionally dispatch before Svelte flushes; happy-dom also permits these
        // clicks under a disabled fieldset, so only the handlers can refuse them.
        for (const control of buttons) control.click();
        choose(target, "q");
        await settle();
        expect(alertInput).not.toHaveBeenCalled();
        expect(alertConfirm).not.toHaveBeenCalled();
        expect(settings.togglePresets).toEqual([saved(), saved("q")]);
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it("restores the previous selection and writes nothing if its chat unloads during apply confirmation", async () => {
        settings.togglePresets[1].values.title = "different";
        setChatMeta(ref, { togglePresetId: "p" });
        const { target } = render();
        const dialog = pending<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(dialog.promise);
        choose(target, "q");
        expect(alertConfirm).toHaveBeenCalledWith(language.togglePresets.applyConfirm("Preset q"));
        unload();
        await settle();
        const { chatWritten, recordsWritten } = observeWrites();
        dialog.resolve(true);
        await settle();
        expect(select(target).value).toBe("p");
        expect(findChat(ref)).toBeUndefined();
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
        expect(settings.globalChatVariables).toEqual(legacy);
    });

    it.each(["save", "saveAsNew", "rename", "remove"] as const)(
        "refuses %s after the chat unloads during its dialog",
        async (action) => {
            setChatMeta(ref, { togglePresetId: "p" });
            const { target } = render();
            const confirm = pending<boolean>();
            const input = pending<string>();
            vi.mocked(alertConfirm).mockReturnValueOnce(confirm.promise);
            vi.mocked(alertInput).mockReturnValueOnce(input.promise);
            button(target, action).click();
            expect(vi.mocked(alertConfirm).mock.calls.length + vi.mocked(alertInput).mock.calls.length).toBe(1);
            unload();
            const { chatWritten, recordsWritten } = observeWrites();
            confirm.resolve(true);
            input.resolve("New name");
            await settle();
            expect(settings.togglePresets).toEqual([saved(), saved("q")]);
            expect(findChat(ref)).toBeUndefined();
            expect(chatWritten).not.toHaveBeenCalled();
            expect(recordsWritten).not.toHaveBeenCalled();
        },
    );

    it.each(
        (["chat went to the trash", "panel was unmounted"] as const).flatMap((change) =>
            (["apply", "save", "saveAsNew", "rename", "remove"] as const).map((action) => ({ action, change })),
        ),
    )("$action changes nothing when its dialog is answered after the $change", async ({ action, change }) => {
        settings.togglePresets[1].values.title = "different";
        const presets = [saved(), saved("q", { ...defaults, title: "different" })];
        setChatMeta(ref, { togglePresetId: "p", GLGlobalVariables: { toggle_title: "chat title" } });
        const epoch = "11111111-2222-4333-8444-555555555555";
        seedChats([{ characterId: "c", id: "k", revision: `${epoch}:1:1` }], []);
        const { target } = render();
        const confirm = pending<boolean>();
        const input = pending<string>();
        vi.mocked(alertConfirm).mockReturnValueOnce(confirm.promise);
        vi.mocked(alertInput).mockReturnValueOnce(input.promise);
        if (action === "apply") choose(target, "q");
        else button(target, action).click();
        expect(vi.mocked(alertConfirm).mock.calls.length + vi.mocked(alertInput).mock.calls.length).toBe(1);
        const { chatWritten, recordsWritten } = observeWrites();
        if (change === "chat went to the trash") installChatTrashState(ref, `${epoch}:1:2`, 5);
        else unmount(mounted.pop()!);
        chatWritten.mockClear();
        confirm.resolve(true);
        input.resolve("New name");
        await settle();
        expect(settings.togglePresets).toEqual(presets);
        expect(findChat(ref)).toMatchObject({
            togglePresetId: "p",
            GLGlobalVariables: { toggle_title: "chat title" },
        });
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
    });

    it.each(["save", "rename", "remove"] as const)(
        "%s keeps the captured id when the link and preset objects change during the dialog",
        async (action) => {
            setChatMeta(ref, { togglePresetId: "p", GLGlobalVariables: { toggle_title: "capture me" } });
            const { target } = render();
            const confirm = pending<boolean>();
            const input = pending<string>();
            vi.mocked(alertConfirm).mockReturnValueOnce(confirm.promise);
            vi.mocked(alertInput).mockReturnValueOnce(input.promise);
            button(target, action).click();
            if (action === "save")
                expect(alertConfirm).toHaveBeenCalledWith(language.togglePresets.overwriteConfirm("Preset p"));
            if (action === "remove") expect(alertConfirm).toHaveBeenCalledWith(language.removeConfirm + "Preset p");
            if (action === "rename")
                expect(alertInput).toHaveBeenCalledWith(language.togglePresets.namePrompt, [], "Preset p");
            // A fresh collection in a different order and another linked preset must
            // not redirect the outstanding dialog to q or mutate a detached p object.
            settings.togglePresets = [saved("q"), { ...saved(), name: "Remote name" }];
            setChatMeta(ref, { togglePresetId: "q" });
            flushSync();
            confirm.resolve(true);
            input.resolve("Renamed p");
            await settle();
            expect(settings.togglePresets[0]).toEqual(saved("q"));
            if (action === "save") {
                expect(settings.togglePresets[1]).toMatchObject({
                    id: "p",
                    name: "Remote name",
                    values: { ...defaults, title: "capture me" },
                });
                expect(findChat(ref)!.togglePresetId).toBe("p");
            } else if (action === "rename") {
                expect(settings.togglePresets[1]).toMatchObject({ id: "p", name: "Renamed p", values: defaults });
                expect(findChat(ref)!.togglePresetId).toBe("q");
            } else {
                expect(settings.togglePresets).toEqual([saved("q")]);
                expect(findChat(ref)!.togglePresetId).toBe("q");
            }
            expect(settings.globalChatVariables).toEqual(legacy);
        },
    );

    it("re-finds an apply target after confirmation and restores the old selection if that preset was deleted", async () => {
        settings.togglePresets[1].values.title = "before dialog";
        setChatMeta(ref, { togglePresetId: "p" });
        const { target } = render();
        const first = pending<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(first.promise);
        choose(target, "q");
        settings.togglePresets = [saved("q", { ...defaults, title: "after dialog" }), saved()];
        first.resolve(true);
        await settle();
        expect(findChat(ref)).toMatchObject({
            togglePresetId: "q",
            GLGlobalVariables: { toggle_title: "after dialog" },
        });
        const second = pending<boolean>();
        vi.mocked(alertConfirm).mockReturnValueOnce(second.promise);
        choose(target, "p");
        settings.togglePresets = [settings.togglePresets[0]];
        flushSync();
        const { chatWritten, recordsWritten } = observeWrites();
        second.resolve(true);
        await settle();
        expect(select(target).value).toBe("q");
        expect(findChat(ref)!.togglePresetId).toBe("q");
        expect(chatWritten).not.toHaveBeenCalled();
        expect(recordsWritten).not.toHaveBeenCalled();
    });
});

it("selecting a character under alwaysToggleOn writes no memory state", () => {
    const preset = createHypaV3Preset("Automatic", { alwaysToggleOn: true });
    settings.hypaV3Presets.items = [preset];
    settings.hypaV3Presets.selectedId = preset.id;
    selectCharacter(null);
    selectCharacter("c");
    expect(selectedCharacter()).not.toHaveProperty("supaMemory");
    expect(selectedCharacter()).not.toHaveProperty("supaMemoryOnCount");
});
