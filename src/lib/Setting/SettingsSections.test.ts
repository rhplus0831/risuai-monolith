// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// `SettingsSections` renders an ordinary section as a named region (`section` labelled by its `h3`), a
// collapsible one as a closed accordion with its badge, and nothing for a section whose items all hide by
// their conditions. The last block mounts the `Settings.svelte` shell around two stand-in pages.

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/parser/transformClient", () => ({ resetTransformEffects: vi.fn() }));
vi.mock("src/ts/process/index.svelte", () => ({}));

const eagerImports = vi.hoisted(() => [] as string[]);
vi.mock(import("src/ts/setting/displaySettingsData.svelte"), (load) => {
    eagerImports.push("Display data");
    return load();
});
vi.mock(import("src/ts/setting/storageSettingsData"), (load) => {
    eagerImports.push("Storage data");
    return load();
});
vi.mock(import("./Pages/Storage/StorageCleanup.svelte"), (load) => {
    eagerImports.push("Storage panel");
    return load();
});

// The shell's pages: the responsive layout needs to know only which one shows.
vi.mock("./Pages/ModelSettings.svelte", () => ({ default: (anchor: ChildNode) => anchor.before("Model page") }));
vi.mock("./Pages/HotkeySettings.svelte", () => ({ default: (anchor: ChildNode) => anchor.before("Hotkey page") }));

import * as models from "src/ts/model/modellist";
import { language } from "src/lang";
import type { SettingHit } from "src/ts/setting/searchIndex";
import {
    currentJump,
    finishJump,
    jumpVersion,
    openSetting,
    scrollToSetting,
    SETTING_HIGHLIGHT_MS,
} from "src/ts/setting/settingJump.svelte";
import type { SettingItem, SettingSection } from "src/ts/setting/types";
import type { Database } from "src/ts/storage/database.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { MODEL_SETTINGS_MENU, SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
import SettingsSections from "./SettingsSections.svelte";

const mounted: ReturnType<typeof mount>[] = [];

function render(sections: SettingSection[]) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(SettingsSections, { target, props: { sections } }));
    flushSync();
    return target;
}

const check = (id: string, bindKey: "showUnrecommended" | "useExperimental", extra: Partial<SettingItem> = {}) =>
    ({ id, type: "check", fallbackLabel: id, bindKey, ...extra }) as SettingItem;

beforeEach(() => {
    installFlatDatabase({ characters: [], botPresets: [{ id: "a", name: "A" }] } as unknown as Database);
    settings.ui.useExperimental = false;
});

afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
});

describe("SettingsSections", () => {
    it("renders ordinary sections without loading unrelated settings data or panels", () => {
        render([
            { id: "test.light", labelKey: "settingsSectionLegacy", items: [check("test.unrec", "showUnrecommended")] },
        ]);
        expect(eagerImports).toEqual([]);
    });

    it("resolves just the main model for a section and its controls", () => {
        const lookup = vi.spyOn(models, "getModelInfoForMode");
        try {
            render([
                {
                    id: "test.light",
                    labelKey: "settingsSectionLegacy",
                    items: [check("test.unrec", "showUnrecommended")],
                },
            ]);
            expect(lookup.mock.calls.map(([mode]) => mode)).toEqual(["model"]);
        } finally {
            lookup.mockRestore();
        }
    });

    it("renders an ordinary section as a region labelled by its h3, with its description and items", () => {
        const target = render([
            {
                id: "test.ordinary",
                labelKey: "settingsSectionFeatureAccess",
                descriptionKey: "settingsSectionFeatureAccessDesc",
                items: [check("test.unrec", "showUnrecommended")],
            },
        ]);
        const section = target.querySelector<HTMLElement>('section[data-settings-section="test.ordinary"]')!;
        expect(section).not.toBeNull();
        const heading = section.querySelector("h3")!;
        expect(heading.textContent).toBe(language.settingsSectionFeatureAccess);
        expect(section.getAttribute("aria-labelledby")).toBe(heading.id);
        expect(heading.id).not.toBe("");
        expect(section.textContent).toContain(language.settingsSectionFeatureAccessDesc);
        expect(section.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
    });

    it("renders a collapsible section closed, with its badge, and shows its items once opened", () => {
        const target = render([
            {
                id: "test.legacy",
                labelKey: "settingsSectionLegacy",
                descriptionKey: "settingsSectionLegacyDesc",
                badgeKey: "unrecommended",
                collapsible: true,
                items: [check("test.unrec", "showUnrecommended")],
            },
        ]);
        const wrapper = target.querySelector<HTMLElement>('[data-settings-section="test.legacy"]')!;
        expect(wrapper).not.toBeNull();
        expect(wrapper.querySelector("section")).toBeNull();
        const button = wrapper.querySelector("button")!;
        expect(button.getAttribute("aria-expanded")).toBe("false");
        expect(button.textContent).toContain(language.settingsSectionLegacy);
        expect(button.textContent).toContain(language.unrecommended);
        expect(wrapper.querySelector("input[type=checkbox]")).toBeNull();
        expect(wrapper.textContent).not.toContain(language.settingsSectionLegacyDesc);

        button.click();
        flushSync();
        expect(button.getAttribute("aria-expanded")).toBe("true");
        expect(wrapper.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
        expect(wrapper.textContent).toContain(language.settingsSectionLegacyDesc);
    });

    it("renders nothing for a section whose items all hide, and the section once one shows", () => {
        const hidden = { condition: (ctx: { settings: typeof settings }) => ctx.settings.ui.useExperimental };
        const target = render([
            {
                id: "test.experimental",
                labelKey: "settingsSectionExperimental",
                collapsible: true,
                items: [check("test.exp1", "useExperimental", hidden), check("test.exp2", "useExperimental", hidden)],
            },
            {
                id: "test.hiddenOrdinary",
                labelKey: "settingsSectionRequestsTools",
                items: [check("test.exp3", "useExperimental", hidden)],
            },
        ]);
        expect(target.querySelector("[data-settings-section]")).toBeNull();
        expect(target.textContent).not.toContain(language.settingsSectionExperimental);
        expect(target.querySelector("h3")).toBeNull();

        settings.ui.useExperimental = true;
        flushSync();
        expect(target.querySelector('[data-settings-section="test.experimental"]')).not.toBeNull();
        expect(target.querySelector('section[data-settings-section="test.hiddenOrdinary"]')).not.toBeNull();
    });
});

// A collapsible section the pending jump names (`currentJump()`, read at mount) starts open; the
// jump's finish neither closes it nor drops the row's ring; a later re-creation of the accordion
// (Display switches tabs on one instance) stays closed once the jump finished.
describe("SettingsSections with a search jump", () => {
    const MENU = 6;
    const legacy = (): SettingSection => ({
        id: "test.legacy",
        labelKey: "settingsSectionLegacy",
        collapsible: true,
        items: [check("test.unrec", "showUnrecommended")],
    });
    const experimental = (): SettingSection => ({
        id: "test.experimental",
        labelKey: "settingsSectionExperimental",
        collapsible: true,
        items: [check("test.exp", "useExperimental")],
    });
    const jumpTo = (overrides: Partial<SettingHit>) =>
        openSetting({
            kind: "item",
            id: "test.unrec",
            label: "test.unrec",
            breadcrumb: [],
            target: { menu: MENU, sectionId: "test.legacy" },
            available: true,
            ...overrides,
        });
    const expanded = (target: HTMLElement, id: string) =>
        target.querySelector(`[data-settings-section="${id}"] button`)?.getAttribute("aria-expanded");

    beforeEach(() => {
        vi.useFakeTimers();
        SettingsMenuIndex.set(MENU);
    });

    afterEach(() => {
        finishJump(jumpVersion());
        settingsOpen.set(false);
        SettingsMenuIndex.set(-1);
        vi.useRealTimers();
    });

    it("mounts the named section open and the other closed; both the opening and the ring survive finishJump", async () => {
        const version = jumpTo({});
        const target = render([legacy(), experimental()]);
        expect(expanded(target, "test.legacy")).toBe("true");
        expect(expanded(target, "test.experimental")).toBe("false");

        await expect(scrollToSetting("test.unrec", target)).resolves.toBe(true);
        const ringed = target.querySelector<HTMLElement>('[data-setting-id="test.unrec"] > .ring-2');
        expect(ringed).not.toBeNull();

        finishJump(version);
        flushSync();
        expect(currentJump()).toBeNull();
        expect(expanded(target, "test.legacy")).toBe("true");
        expect(ringed!.isConnected).toBe(true);
        expect(ringed!.classList.contains("ring-primary-500")).toBe(true);
        vi.advanceTimersByTime(SETTING_HIGHLIGHT_MS);
        expect(ringed!.classList.contains("ring-2")).toBe(false);
    });

    it("keeps the named section closed for an unavailable jump, and for a jump to another page", () => {
        jumpTo({ available: false, reason: "hidden" });
        expect(expanded(render([legacy()]), "test.legacy")).toBe("false");

        jumpTo({ target: { menu: MENU + 1, sectionId: "test.legacy" } });
        SettingsMenuIndex.set(MENU);
        expect(expanded(render([legacy()]), "test.legacy")).toBe("false");
    });
});

it("renders DeepL and DeepLX translation credential items as masked inputs that queue secrets writes", async () => {
    const { translationSettingsItems } = await import("src/ts/setting/translationSettingsData");
    const { llmSecretState, setMaskedSecrets } = await import("src/ts/storage/llmSecrets.svelte");
    llmSecretState.queue.splice(0);
    setMaskedSecrets(
        { deeplOptions: { key: { set: true, hint: "ABCD" } }, deeplXOptions: { token: { set: false, hint: "" } } },
        [],
        "secrets",
    );
    settings.memoryTranslateMedia.translator = "en";
    try {
        for (const [id, translatorType, field, hint] of [
            ["lang.deeplKey", "deepl", "deeplOptions", "ABCD"],
            ["lang.deeplXToken", "deeplX", "deeplXOptions", ""],
        ] as const) {
            settings.memoryTranslateMedia.translatorType = translatorType;
            const item = translationSettingsItems.find((item) => item.id === id)!;
            expect(item.type).toBe("credential");
            const target = render([{ id: `test.${id}`, labelKey: "translationSettings", items: [item] }]);
            const input = target.querySelector<HTMLInputElement>("input")!;
            expect(input).not.toBeNull();
            expect(input.type).toBe("password");
            expect(input.value).toBe("");
            expect(target.textContent).toContain(hint ? `${language.secretSet} (…ABCD)` : language.secretNotSet);
            input.value = `typed-${field}`;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
            target.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            flushSync();
            expect(input.value).toBe("");
        }
        expect(llmSecretState.queue.map(({ resourceKind, request }) => ({ resourceKind, request }))).toEqual([
            {
                resourceKind: "secrets",
                request: { kind: "put", path: { kind: "nested", field: "deeplOptions" }, value: "typed-deeplOptions" },
            },
            {
                resourceKind: "secrets",
                request: {
                    kind: "put",
                    path: { kind: "nested", field: "deeplXOptions" },
                    value: "typed-deeplXOptions",
                },
            },
        ]);
    } finally {
        llmSecretState.queue.splice(0);
    }
});

describe("the settings shell's layout", () => {
    const HOTKEY_MENU = 15;
    // Loaded here, so that the sections above run without the shell's module graph.
    let Settings: typeof import("./Settings.svelte").default;
    let initialWidth: number;

    beforeAll(async () => {
        Settings = (await import("./Settings.svelte")).default;
    });

    beforeEach(() => {
        initialWidth = window.innerWidth;
        settingsOpen.set(true);
    });

    afterEach(() => {
        settingsOpen.set(false);
        SettingsMenuIndex.set(-1);
        window.innerWidth = initialWidth;
    });

    async function settlePage() {
        flushSync();
        await vi.dynamicImportSettled();
        flushSync();
    }

    async function open(width: number, menu: number) {
        window.innerWidth = width;
        SettingsMenuIndex.set(menu);
        const target = document.createElement("div");
        document.body.append(target);
        mounted.push(mount(Settings, { target }));
        await settlePage();
        return {
            async resize(width: number) {
                window.innerWidth = width;
                window.dispatchEvent(new Event("resize"));
                await settlePage();
            },
            listShown: () => target.querySelector('input[type="search"]') !== null,
            pageShown: () => target.textContent?.match(/(Model|Hotkey) page/)?.[0] ?? null,
            close() {
                const buttons = target.querySelectorAll("button:has(.lucide-circle-x)");
                expect(buttons).toHaveLength(1);
                (buttons[0] as HTMLButtonElement).click();
                flushSync();
            },
        };
    }

    it("separates the list and the page once the window narrows below 700 px, and close returns to the list", async () => {
        const shell = await open(1024, HOTKEY_MENU);
        expect([shell.listShown(), shell.pageShown()]).toEqual([true, "Hotkey page"]);

        await shell.resize(699);
        expect([shell.listShown(), shell.pageShown()]).toEqual([false, "Hotkey page"]);
        shell.close();
        expect([shell.listShown(), shell.pageShown()]).toEqual([true, null]);
        expect(get(settingsOpen)).toBe(true);
    });

    it("shows the list beside the open page once the window widens to 700 px, and close closes the settings", async () => {
        const shell = await open(699, HOTKEY_MENU);
        expect([shell.listShown(), shell.pageShown()]).toEqual([false, "Hotkey page"]);

        await shell.resize(700);
        expect([shell.listShown(), shell.pageShown()]).toEqual([true, "Hotkey page"]);
        shell.close();
        expect(get(settingsOpen)).toBe(false);
        expect(get(SettingsMenuIndex)).toBe(HOTKEY_MENU);
    });

    it("opens the Model page when the window widens to 700 px with only the list showing", async () => {
        const shell = await open(699, -1);
        expect([shell.listShown(), shell.pageShown()]).toEqual([true, null]);

        await shell.resize(700);
        expect(get(SettingsMenuIndex)).toBe(MODEL_SETTINGS_MENU);
        expect([shell.listShown(), shell.pageShown()]).toEqual([true, "Model page"]);
    });
});
