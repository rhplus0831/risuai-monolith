import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RisuPlugin } from "../../../shared/plugins.ts";
import { pluginFixture as plugin } from "./tests/pluginsMock";
import { deferred } from "../storage/tests/fakeResourceServer";

const loader = vi.hoisted(() => ({
    loadPlugins: vi.fn<() => Promise<void>>(),
    pluginsStarted: vi.fn<() => Promise<void>>(),
}));

vi.mock("./plugins.svelte", async () => (await import("./tests/pluginsMock")).createPluginLoaderMock(loader));

const offHereKey = "risu-plugins-off-here";

async function deviceWith(stored: string, plugins: RisuPlugin[]) {
    localStorage.setItem(offHereKey, JSON.stringify(stored));
    const { installFlatDatabase } = await import("../storage/tests/installFlatDatabase");
    installFlatDatabase({ plugins });
    return import("./devicePlugins");
}

function receiveOffHere(stored: string) {
    const newValue = JSON.stringify(stored);
    const oldValue = localStorage.getItem(offHereKey);
    localStorage.setItem(offHereKey, newValue);
    window.dispatchEvent(
        new StorageEvent("storage", { key: offHereKey, oldValue, newValue, storageArea: localStorage }),
    );
}

beforeEach(() => {
    vi.resetModules();
    loader.loadPlugins.mockReset().mockResolvedValue(undefined);
    loader.pluginsStarted.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
    localStorage.removeItem(offHereKey);
});

describe("device plugin preferences", () => {
    it("reads malformed stored lists as empty", async () => {
        const notes = plugin("notes");
        const device = await deviceWith('["notes",1]', [notes]);
        const expectEmpty = () => {
            expect(device.pluginOffHere(notes.name)).toBe(false);
            expect(device.pluginLoadsHere(notes)).toBe(true);
            expect(device.withheldPlugins()).toEqual([]);
        };
        expectEmpty();
        for (const malformed of ['["notes"', '{"notes":true}']) {
            receiveOffHere('["notes"]');
            expect(device.pluginOffHere(notes.name)).toBe(true);
            receiveOffHere(malformed);
            expectEmpty();
        }
    });

    it("reads another tab's list and withholds only enabled API 3.0 entries", async () => {
        const notes = plugin("notes", { displayName: "Reading Notes" });
        const search = plugin("search");
        const active = plugin("active");
        const disabled = plugin("disabled", { enabled: false });
        const legacy = plugin("legacy", { version: "2.1" as RisuPlugin["version"] });
        const device = await deviceWith("[]", [notes, search, active, disabled, legacy]);
        expect(device.pluginsWithheldHere()).toBe(false);

        receiveOffHere('["notes","search","disabled","legacy","uninstalled"]');
        expect(device.pluginOffHere("notes")).toBe(true);
        expect(device.withheldPlugins()).toEqual([notes, search]);
        expect(device.withheldPluginNames()).toEqual(["Reading Notes", "search"]);
        expect(device.pluginsWithheldHere()).toBe(true);
        expect([notes, search, active, disabled, legacy].filter(device.pluginLoadsHere)).toEqual([active]);
    });

    it("loads for now and stays withheld until startup settles", async () => {
        const notes = plugin("notes");
        const device = await deviceWith('["notes"]', [notes]);
        const reload = deferred();
        const startup = deferred();
        loader.loadPlugins.mockReturnValueOnce(reload.promise);
        loader.pluginsStarted.mockReturnValueOnce(startup.promise);
        const listener = vi.fn(() => device.withheldPluginNames());
        const unsubscribe = device.onWithheldChange(listener);
        try {
            const resolved = vi.fn();
            const loading = device.loadPluginForNow("notes").then(resolved);
            await vi.dynamicImportSettled();
            expect(loader.loadPlugins).toHaveBeenCalledTimes(1);
            expect(loader.pluginsStarted).not.toHaveBeenCalled();
            expect(device.pluginLoadsHere(notes)).toBe(true);

            reload.resolve();
            await vi.dynamicImportSettled();
            expect(loader.pluginsStarted).toHaveBeenCalledTimes(1);
            expect(device.withheldPluginNames()).toEqual(["notes"]);
            expect(resolved).not.toHaveBeenCalled();
            expect(listener).not.toHaveBeenCalled();

            startup.resolve();
            await loading;
            expect(device.withheldPluginNames()).toEqual([]);
            expect(resolved).toHaveBeenCalledTimes(1);
            expect(listener.mock.results.map(({ value }) => value)).toEqual([[]]);
            expect(JSON.parse(localStorage.getItem(offHereKey)!)).toBe('["notes"]');

            vi.resetModules();
            const nextPage = await import("./devicePlugins");
            expect(nextPage.pluginOffHere(notes.name)).toBe(true);
            expect(nextPage.pluginLoadsHere(notes)).toBe(false);
        } finally {
            unsubscribe();
            reload.resolve();
            startup.resolve();
        }
    });

    it.each(["a local off toggle", "removal by another tab"])(
        "discards a pending load for now after %s",
        async (cancellation) => {
            const notes = plugin("notes");
            const device = await deviceWith('["notes"]', [notes]);
            const oldStartup = deferred();
            const newStartup = deferred();
            loader.pluginsStarted.mockReturnValueOnce(oldStartup.promise).mockReturnValueOnce(newStartup.promise);
            try {
                const oldLoad = device.loadPluginForNow("notes");
                await vi.dynamicImportSettled();
                expect(loader.pluginsStarted).toHaveBeenCalledTimes(1);

                if (cancellation === "a local off toggle") {
                    await device.setPluginOffHere("notes", true);
                } else {
                    receiveOffHere("[]");
                    receiveOffHere('["notes"]');
                }
                expect(device.pluginLoadsHere(notes)).toBe(false);

                const newLoad = device.loadPluginForNow("notes");
                await vi.dynamicImportSettled();
                expect(loader.pluginsStarted).toHaveBeenCalledTimes(2);
                oldStartup.resolve();
                await oldLoad;
                expect(device.withheldPluginNames()).toEqual(["notes"]);

                newStartup.resolve();
                await newLoad;
                expect(device.withheldPluginNames()).toEqual([]);
            } finally {
                oldStartup.resolve();
                newStartup.resolve();
            }
        },
    );
});

describe("auxiliary request refusal", () => {
    it("names only withheld plugins whose auxiliary switch is on, using display names or internal names", async () => {
        const device = await deviceWith('["notes","search","optional","unset","disabled","legacy"]', [
            plugin("notes", { displayName: "Reading Notes", neededForAuxRequests: true }),
            plugin("search", { neededForAuxRequests: true }),
            plugin("optional", { neededForAuxRequests: false }),
            plugin("unset"),
            plugin("disabled", { enabled: false, neededForAuxRequests: true }),
            plugin("legacy", { version: "2.1" as RisuPlugin["version"], neededForAuxRequests: true }),
            plugin("elsewhere", { neededForAuxRequests: true }),
        ]);
        const message = device.auxRequestRefusal();
        expect(message).toContain("Reading Notes");
        expect(message).toContain("search");
        for (const name of ["optional", "unset", "disabled", "legacy", "elsewhere"]) {
            expect(message).not.toContain(name);
        }
        await device.setPluginOffHere("notes", false);
        expect(device.auxRequestRefusal()).not.toContain("Reading Notes");
        expect(device.auxRequestRefusal()).toContain("search");
        await device.setPluginOffHere("search", false);
        expect(device.auxRequestRefusal()).toBeNull();
    });

    it("refuses until a load for now is ready and refuses again when turned off here", async () => {
        const device = await deviceWith("[]", [plugin("notes", { neededForAuxRequests: true })]);
        expect(device.auxRequestRefusal()).toBeNull();
        await device.setPluginOffHere("notes", true);
        const message = device.auxRequestRefusal();
        expect(message).toContain("notes");
        const startup = deferred();
        loader.pluginsStarted.mockReturnValueOnce(startup.promise);
        const loading = device.loadPluginForNow("notes");
        try {
            await vi.dynamicImportSettled();
            expect(loader.pluginsStarted).toHaveBeenCalledOnce();
            expect(device.auxRequestRefusal()).toBe(message);
            startup.resolve();
            await loading;
            expect(device.auxRequestRefusal()).toBeNull();
            await device.setPluginOffHere("notes", true);
            expect(device.auxRequestRefusal()).toBe(message);
        } finally {
            startup.resolve();
            await loading;
        }
    });
});

it("notifies each listener relative to its subscription state and then its last notification", async () => {
    const device = await deviceWith("[]", [plugin("notes")]);
    const { settings } = await import("../storage/settingsViews.svelte");
    await device.setPluginOffHere("notes", true);
    const earlier = vi.fn(() => device.withheldPluginNames());
    const stopEarlier = device.onWithheldChange(earlier);
    // The record changed, but its loader watch has not checked it yet.
    settings.plugins = [plugin("notes", { enabled: false })];
    const later = vi.fn(() => device.withheldPluginNames());
    const stopLater = device.onWithheldChange(later);
    try {
        expect(earlier).not.toHaveBeenCalled();
        expect(later).not.toHaveBeenCalled();
        device.checkWithheldChange();
        expect(earlier.mock.results.map(({ value }) => value)).toEqual([[]]);
        expect(later).not.toHaveBeenCalled();
        device.checkWithheldChange();
        expect(earlier).toHaveBeenCalledOnce();
        settings.plugins = [plugin("notes")];
        device.checkWithheldChange();
        expect(earlier.mock.results.map(({ value }) => value)).toEqual([[], ["notes"]]);
        expect(later.mock.results.map(({ value }) => value)).toEqual([["notes"]]);
        stopEarlier();
        await device.setPluginOffHere("notes", false);
        expect(earlier).toHaveBeenCalledTimes(2);
        expect(later.mock.results.map(({ value }) => value)).toEqual([["notes"], []]);
    } finally {
        stopEarlier();
        stopLater();
    }
});

it("refuses local composer routes while a plugin is withheld and allows relayed routes including empty Send", async () => {
    const device = await deviceWith("[]", [plugin("notes")]);
    expect(
        device.composerSendRefusal({ remoteSend: false, hostMode: false, unanchoredEmptyContinue: true }),
    ).toBeNull();
    await device.setPluginOffHere("notes", true);
    expect(
        device.composerSendRefusal({ remoteSend: true, hostMode: false, unanchoredEmptyContinue: false }),
    ).toBeNull();
    expect(
        device.composerSendRefusal({ remoteSend: false, hostMode: false, unanchoredEmptyContinue: false }),
    ).toContain("notes");
    expect(device.composerSendRefusal({ remoteSend: true, hostMode: true, unanchoredEmptyContinue: false })).toContain(
        "notes",
    );
    expect(device.composerSendRefusal({ remoteSend: true, hostMode: false, unanchoredEmptyContinue: true })).toContain(
        "notes",
    );
});
