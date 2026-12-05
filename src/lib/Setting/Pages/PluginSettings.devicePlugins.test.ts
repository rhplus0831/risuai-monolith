import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { alertConfirmWithCheckbox } from "src/ts/alert";
import { pluginOffHere, setPluginOffHere } from "src/ts/plugins/devicePlugins";
import { loadPlugins, pluginsStarted, type RisuPlugin } from "src/ts/plugins/plugins.svelte";
import { pluginFixture } from "src/ts/plugins/tests/pluginsMock";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { deferred } from "src/ts/storage/tests/fakeResourceServer";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import type { ItemFolder } from "../../../../shared/itemFolders.ts";
import PluginSettings from "./PluginSettings.svelte";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/plugins/plugins.svelte", async () =>
    (await import("src/ts/plugins/tests/pluginsMock")).createPluginLoaderMock(),
);
vi.mock("src/ts/plugins/apiV3/runtime", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/plugins/apiV3/runtime")>()),
    resetPluginPermissions: vi.fn().mockResolvedValue(undefined),
}));

const offHereKey = "risu-plugins-off-here";
const copy = language.devicePlugins;
let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;
const namesUsed = new Set<string>();

function open(plugins: RisuPlugin[], pluginFolders: ItemFolder[] = []) {
    for (const plugin of plugins) namesUsed.add(plugin.name);
    installFlatDatabase({ characters: [], plugins, pluginFolders });
    instance = mount(PluginSettings, { target });
    flushSync();
}

function checkboxes(label: string) {
    return [...target.querySelectorAll("label")]
        .filter((element) => element.textContent?.trim() === label)
        .map((element) => element.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
}

const loadButtons = () =>
    [...target.querySelectorAll("button")].filter((button) => button.textContent?.trim() === copy.loadForNow);
const banner = () =>
    [...target.querySelectorAll("p")].find((paragraph) => paragraph.textContent?.includes(copy.bannerSends));
const storedList = (names: string[]) => JSON.stringify(JSON.stringify(names));

function receiveDeviceList(names: string[]) {
    for (const name of names) namesUsed.add(name);
    const oldValue = localStorage.getItem(offHereKey);
    const newValue = storedList(names);
    localStorage.setItem(offHereKey, newValue);
    window.dispatchEvent(
        new StorageEvent("storage", { key: offHereKey, oldValue, newValue, storageArea: localStorage }),
    );
    flushSync();
}

async function settlePluginAction() {
    await vi.dynamicImportSettled();
    await tick();
}

beforeEach(() => {
    localStorage.clear();
    vi.mocked(loadPlugins).mockReset().mockResolvedValue(undefined);
    vi.mocked(pluginsStarted).mockReset().mockResolvedValue(undefined);
    vi.mocked(alertConfirmWithCheckbox).mockReset().mockResolvedValue({ confirmed: true, checked: false });
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target.remove();
    for (const name of namesUsed) await setPluginOffHere(name, false);
    namesUsed.clear();
    localStorage.clear();
});

it("keeps the device switch checked until turned back on, even after a temporary load", async () => {
    const notes = pluginFixture("notes", { displayName: "Reading Notes" });
    open([notes]);
    const [offHere] = checkboxes(copy.offHere);
    expect(offHere.checked).toBe(false);
    expect(loadButtons()).toHaveLength(0);
    expect(target.textContent).not.toContain(copy.loadedForNow);
    expect(banner()).toBeUndefined();

    offHere.click();
    await settlePluginAction();
    expect(localStorage.getItem(offHereKey)).toBe(storedList(["notes"]));
    expect(pluginOffHere("notes")).toBe(true);
    expect(settings.plugins[0].enabled).toBe(true);
    expect(banner()?.textContent).toContain(copy.bannerOff("Reading Notes", 1));
    expect(loadButtons()).toHaveLength(1);

    const startup = deferred();
    vi.mocked(pluginsStarted).mockReturnValueOnce(startup.promise);
    try {
        loadButtons()[0].click();
        await settlePluginAction();
        expect(loadButtons()).toHaveLength(1);
        expect(target.textContent).not.toContain(copy.loadedForNow);
        expect(banner()?.textContent).toContain(copy.bannerOff("Reading Notes", 1));
    } finally {
        startup.resolve();
        await settlePluginAction();
    }

    expect(loadButtons()).toHaveLength(0);
    expect(target.textContent).toContain(copy.loadedForNow);
    expect(checkboxes(copy.offHere)[0].checked).toBe(true);
    expect(localStorage.getItem(offHereKey)).toBe(storedList(["notes"]));
    expect(banner()).toBeUndefined();

    checkboxes(copy.offHere)[0].click();
    await settlePluginAction();
    expect(checkboxes(copy.offHere)[0].checked).toBe(false);
    expect(pluginOffHere("notes")).toBe(false);
    expect(localStorage.getItem(offHereKey)).toBe(storedList([]));
    expect(loadButtons()).toHaveLength(0);
    expect(target.textContent).not.toContain(copy.loadedForNow);
});

it("reads and writes the auxiliary switch on the matching record in a folder", () => {
    open(
        [
            pluginFixture("search"),
            pluginFixture("notes", { displayName: "Personal Notes" }),
            pluginFixture("notes", { displayName: "Shared Notes", neededForAuxRequests: true }),
        ],
        [{ id: "tools", name: "Tools", data: ["notes"] }],
    );

    // The folder's second row is the third settings record and shares its name with the first row.
    const switches = checkboxes(copy.neededForAuxRequests);
    expect(switches.map((checkbox) => checkbox.checked)).toEqual([false, true, false]);
    switches[1].click();
    flushSync();
    expect(settings.plugins.map((plugin) => plugin.neededForAuxRequests)).toEqual([undefined, undefined, false]);
    expect(switches[1].checked).toBe(false);

    switches[1].click();
    flushSync();
    expect(settings.plugins.map((plugin) => plugin.neededForAuxRequests)).toEqual([undefined, undefined, true]);
    expect(switches[1].checked).toBe(true);
});

it("updates the banner for other tabs and plugin record changes and offers controls only on supported enabled rows", () => {
    open([
        pluginFixture("notes", { displayName: "Reading Notes" }),
        pluginFixture("search", { neededForAuxRequests: true }),
        pluginFixture("active", { neededForAuxRequests: true }),
        pluginFixture("disabled", { enabled: false, neededForAuxRequests: true }),
        pluginFixture("legacy", { version: "2.1" as RisuPlugin["version"], neededForAuxRequests: true }),
    ]);

    receiveDeviceList(["notes", "search", "disabled", "legacy"]);
    expect(checkboxes(copy.offHere).map((checkbox) => checkbox.checked)).toEqual([true, true, false]);
    expect(checkboxes(copy.neededForAuxRequests)).toHaveLength(3);
    expect(loadButtons()).toHaveLength(2);
    expect(banner()?.textContent).toContain(copy.bannerOff("Reading Notes, search", 2));
    expect(banner()?.textContent).toContain(copy.bannerSends);
    expect(banner()?.textContent).toContain(copy.bannerAux("search", 1));
    expect(banner()?.textContent).toContain(copy.bannerDisplay(2));
    expect(banner()?.compareDocumentPosition(checkboxes(copy.offHere)[0])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    settings.plugins[1].enabled = false;
    flushSync();
    expect(checkboxes(copy.offHere).map((checkbox) => checkbox.checked)).toEqual([true, false]);
    expect(checkboxes(copy.neededForAuxRequests)).toHaveLength(2);
    expect(loadButtons()).toHaveLength(1);
    expect(banner()?.textContent?.trim()).toBe(
        [copy.bannerOff("Reading Notes", 1), copy.bannerSends, copy.bannerDisplay(1)].join(" "),
    );

    settings.plugins[0].enabled = false;
    flushSync();
    expect(banner()).toBeUndefined();
    expect(target.textContent).not.toContain(copy.bannerOff("Reading Notes", 1));
});

it("removes only the uninstalled plugin from the device list and reloads once per uninstall", async () => {
    open([pluginFixture("active"), pluginFixture("notes"), pluginFixture("keep")]);
    receiveDeviceList(["notes", "keep"]);
    const removeFirst = async () => {
        vi.mocked(loadPlugins).mockClear();
        target.querySelector<HTMLButtonElement>(`button[aria-label="${language.pluginRemove}"]`)!.click();
        await settlePluginAction();
        expect(loadPlugins).toHaveBeenCalledTimes(1);
    };

    await removeFirst();
    expect(settings.plugins.map((plugin) => plugin.name)).toEqual(["notes", "keep"]);
    expect(localStorage.getItem(offHereKey)).toBe(storedList(["notes", "keep"]));

    await removeFirst();
    expect(settings.plugins.map((plugin) => plugin.name)).toEqual(["keep"]);
    expect(localStorage.getItem(offHereKey)).toBe(storedList(["keep"]));
    expect(pluginOffHere("notes")).toBe(false);
});
