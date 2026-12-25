// @vitest-environment happy-dom
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
import { alertConfirm, alertError, alertNormal, alertSelect } from "src/ts/alert";
import { language } from "src/lang";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { settings } from "src/ts/storage/settingsViews.svelte";
import type { loreBook, triggerscript } from "src/ts/storage/database.svelte";
import { applyRaw } from "src/ts/storage/records.svelte";
import { characterList } from "src/ts/storage/characterStore.svelte";
import * as interchangeability from "src/ts/interchangeability";
import ModuleSettings from "./ModuleSettings.svelte";
import * as modules from "src/ts/process/modules";

let instance: ReturnType<typeof mount> | null = null;
let target: HTMLDivElement;

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = null;
    target.remove();
    vi.restoreAllMocks();
});

it("renders modules with a missing name and sorts that name as an empty string", () => {
    installFlatDatabase({
        enabledModules: [],
        modules: [
            { id: "z", name: "Zulu", description: "" },
            { id: "unnamed", description: "" },
            { id: "a", name: "alpha", description: "" },
        ],
    });
    target = document.createElement("div");
    document.body.append(target);

    expect(() => {
        instance = mount(ModuleSettings, { target });
        flushSync();
    }).not.toThrow();
    const rows = [...target.querySelectorAll("span.text-lg")];
    expect(rows).toHaveLength(3);
    expect(rows.slice(1).map((row) => row.textContent)).toEqual(["alpha", "Zulu"]);
});

it.each(["delete", "CharX export", "RisuM export"])(
    "cancels %s if its module disappears during the dialog, preserving the surviving module",
    async (action) => {
        const alpha = { id: "alpha", name: "Alpha", description: "original" };
        const beta = { id: "beta", name: "Beta", description: "keep beta" };
        installFlatDatabase({ modules: [alpha, beta], enabledModules: ["beta"] });
        target = document.createElement("div");
        document.body.append(target);
        instance = mount(ModuleSettings, { target });
        flushSync();
        let answer!: (value: boolean | string) => void;
        const pending = new Promise<boolean | string>((resolve) => (answer = resolve));
        if (action === "delete") vi.mocked(alertConfirm).mockReturnValueOnce(pending as Promise<boolean>);
        else vi.mocked(alertSelect).mockReturnValueOnce(pending as Promise<string>);
        const exportModule = vi.spyOn(modules, "exportModule").mockResolvedValue(undefined);
        const exportModuleLegacy = vi.spyOn(modules, "exportModuleLegacy").mockResolvedValue(undefined);
        const row = [...target.querySelectorAll("span.text-lg")].find(
            (span) => span.textContent === "Alpha",
        )!.parentElement!;
        row.querySelector<HTMLButtonElement>(
            action === "delete" ? "button:has(.lucide-trash)" : "button:has(.lucide-share-2)",
        )!.click();
        expect(action === "delete" ? alertConfirm : alertSelect).toHaveBeenCalled();
        applyRaw("modules", [beta]);
        flushSync();
        answer(action === "delete" ? true : action === "CharX export" ? "0" : "1");
        await tick();
        flushSync();
        expect(settings.modules).toEqual([beta]);
        expect(settings.enabledModules).toEqual(["beta"]);
        expect(exportModule).not.toHaveBeenCalled();
        expect(exportModuleLegacy).not.toHaveBeenCalled();
    },
);

function openCreateMode() {
    installFlatDatabase({ enabledModules: [], modules: [] });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(ModuleSettings, { target });
    flushSync();

    // The empty catalog's first button is the bottom bar's + control.
    target.querySelector<HTMLButtonElement>("button")!.click();
    flushSync();
    expect(target.querySelector("h2")?.textContent).toBe(language.createModule);
}

function typeName(name: string) {
    const input = target.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = name;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}

const finalButton = () => target.querySelector<HTMLButtonElement>("button.mt-6")!;

it("stores a new module from its first edit and lists it once after the final button", () => {
    openCreateMode();
    const name = "My new module";
    typeName(name);
    expect(settings.modules.map((module) => module.name)).toEqual([name]);
    expect(finalButton().textContent?.trim()).toBe(language.createModule);

    finalButton().click();
    flushSync();

    expect(settings.modules.map((module) => module.name)).toEqual([name]);
    expect(target.querySelector("h2")?.textContent).toBe(language.modules);
    expect([...target.querySelectorAll("span.text-lg")].map((row) => row.textContent)).toEqual([name]);
});

it("keeps an unfinished module when the page unmounts, and shows it again in the list", async () => {
    openCreateMode();
    typeName("Unfinished module");
    settings.modules[0].lorebook = [{ key: "road", content: "A long road" } as loreBook];

    await unmount(instance!);
    expect(settings.modules).toMatchObject([
        { name: "Unfinished module", lorebook: [{ key: "road", content: "A long road" }] },
    ]);

    instance = mount(ModuleSettings, { target });
    flushSync();
    expect([...target.querySelectorAll("span.text-lg")].map((row) => row.textContent)).toEqual(["Unfinished module"]);
});

it("labels an untouched new module Cancel and takes it away again", () => {
    openCreateMode();

    // Keep the real ModuleMenu: its checkbox binding writes hideIcon: false on mount.
    expect(finalButton().textContent?.trim()).toBe(language.cancel);
    finalButton().click();
    flushSync();

    expect(settings.modules).toHaveLength(0);
    expect(target.querySelector("h2")?.textContent).toBe(language.modules);
    expect(target.textContent).toContain(language.noModules);
});

it("takes an untouched new module away when the page unmounts", async () => {
    openCreateMode();

    await unmount(instance!);
    instance = null;

    expect(settings.modules).toHaveLength(0);
});

function openTriggerTab() {
    [...target.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === language.triggerScript)!
        .click();
    flushSync();
    // The tab starts with the editor's header and one empty event.
    expect(settings.modules[0].trigger).toHaveLength(2);
}

it("takes a new module away after a look at its trigger tab", async () => {
    openCreateMode();
    openTriggerTab();
    expect(finalButton().textContent?.trim()).toBe(language.cancel);

    await unmount(instance!);
    instance = null;

    expect(settings.modules).toHaveLength(0);
});

it.each<[string, (triggers: triggerscript[]) => unknown]>([
    ["a named event", ([, event]) => (event.comment = "Rain starts")],
    ["another event type", ([, event]) => (event.type = "start")],
    ["a step", ([, event]) => event.effect.push({ type: "v2EndIndent", indent: 0 })],
    ["a further event", (triggers) => triggers.push({ comment: "", type: "manual", conditions: [], effect: [] })],
])("keeps a new module with %s in its trigger tab", async (_, write) => {
    openCreateMode();
    openTriggerTab();
    write(settings.modules[0].trigger!);
    flushSync();
    expect(finalButton().textContent?.trim()).toBe(language.createModule);

    await unmount(instance!);
    instance = null;

    expect(settings.modules).toHaveLength(1);
});

it("returns to the catalog when the new module is deleted meanwhile", async () => {
    openCreateMode();
    typeName("Deleted elsewhere");
    await tick();
    settings.modules = [];
    flushSync();

    expect(target.querySelector("h2")?.textContent).toBe(language.modules);
    expect(settings.modules).toHaveLength(0);
});

function openEditMode() {
    installFlatDatabase({
        enabledModules: [],
        modules: [
            { id: "before", name: "Before", description: "keep before" },
            { id: "edited", name: "Edited", description: "original" },
            { id: "after", name: "After", description: "keep after" },
        ],
    });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(ModuleSettings, { target });
    flushSync();
    const row = [...target.querySelectorAll("span.text-lg")].find(
        (span) => span.textContent === "Edited",
    )!.parentElement!;
    row.querySelector<HTMLButtonElement>("button:has(.lucide-square-pen)")!.click();
    flushSync();
    expect(target.querySelector("h2")?.textContent).toBe(language.editModule);
}

const moduleNames = () => settings.modules.map(({ id, name }) => ({ id, name }));

it("saves live to the module id across removal, insertion, and a replacement copy without overwriting or duplicating modules", async () => {
    openEditMode();
    typeName("Live edit");
    expect(settings.modules.find((module) => module.id === "edited")?.name).toBe("Live edit");

    settings.modules.splice(0, 1);
    flushSync();
    typeName("After removal");
    expect(moduleNames()).toEqual([
        { id: "edited", name: "After removal" },
        { id: "after", name: "After" },
    ]);

    settings.modules.unshift({ id: "inserted", name: "Inserted", description: "keep inserted" });
    flushSync();
    typeName("After insertion");
    expect(moduleNames()).toEqual([
        { id: "inserted", name: "Inserted" },
        { id: "edited", name: "After insertion" },
        { id: "after", name: "After" },
    ]);

    // A whole-list refresh carries new objects and moves the edited module to another position.
    settings.modules = [
        { id: "after", name: "After", description: "keep after" },
        { id: "inserted", name: "Inserted", description: "keep inserted" },
        { id: "edited", name: "Remote name", description: "remote description" },
    ];
    flushSync();
    expect(target.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe("Remote name");
    typeName("After refresh");
    const expected = [
        { id: "after", name: "After" },
        { id: "inserted", name: "Inserted" },
        { id: "edited", name: "After refresh" },
    ];
    expect(moduleNames()).toEqual(expected);
    expect(settings.modules.map((module) => module.description)).toEqual([
        "keep after",
        "keep inserted",
        "remote description",
    ]);
    finalButton().click();
    flushSync();
    expect(moduleNames()).toEqual(expected);

    // Leaving the settings page also keeps the live edit, without a final button click.
    [...target.querySelectorAll("span.text-lg")]
        .find((span) => span.textContent === "After refresh")!
        .parentElement!.querySelector<HTMLButtonElement>("button:has(.lucide-square-pen)")!
        .click();
    flushSync();
    typeName("Kept on leave");
    await unmount(instance!);
    instance = null;
    expect(settings.modules.find((module) => module.id === "edited")?.name).toBe("Kept on leave");
});

it("returns to the catalog without writing when the edited module is deleted", () => {
    openEditMode();
    settings.modules.splice(1, 1);
    flushSync();

    expect(target.querySelector("h2")?.textContent).toBe(language.modules);
    expect(finalButton()).toBeNull();
    expect(moduleNames()).toEqual([
        { id: "before", name: "Before" },
        { id: "after", name: "After" },
    ]);
    expect(settings.modules.map((module) => module.description)).toEqual(["keep before", "keep after"]);
});

describe("character conversion", () => {
    function openConversion() {
        vi.mocked(alertError).mockClear();
        vi.mocked(alertNormal).mockClear();
        installFlatDatabase({
            characters: [],
            enabledModules: [],
            modules: [
                { id: "plain", name: "Plain", description: "" },
                { id: "mcp", name: "Tools", description: "", mcp: { url: "https://mcp.example/" } },
            ],
        });
        target = document.createElement("div");
        document.body.append(target);
        instance = mount(ModuleSettings, { target });
        flushSync();
        // The list's rows have no such icon yet: this is the bottom bar's switch.
        target.querySelector<HTMLButtonElement>("button:has(.lucide-user)")!.click();
        flushSync();
        return (name: string) =>
            [...target.querySelectorAll("span.text-lg")]
                .find((span) => span.textContent === name)!
                .parentElement!.querySelector<HTMLButtonElement>("button:has(.lucide-user)");
    }

    it("converts an ordinary module and offers no conversion for an MCP module", () => {
        const convertButton = openConversion();
        expect(convertButton("Tools")).toBeNull();

        convertButton("Plain")!.click();
        expect(characterList().map((character) => character.name)).toEqual(["Plain"]);
        expect(alertNormal).toHaveBeenCalledExactlyOnceWith(language.successfullyConverted);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("shows a conversion failure and adds no character", () => {
        const convertButton = openConversion();
        const failure = new Error("Unreadable lorebook");
        vi.spyOn(interchangeability, "convertModuleToCharacter").mockImplementationOnce(() => {
            throw failure;
        });

        convertButton("Plain")!.click();
        expect(alertError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(characterList()).toHaveLength(0);
        expect(alertNormal).not.toHaveBeenCalled();
    });
});
