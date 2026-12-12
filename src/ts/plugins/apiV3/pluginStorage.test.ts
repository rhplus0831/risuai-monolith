import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unloadGuestsAfterEach } from "./tests/capturedSandbox";

// Cold storage was removed. v3 `pluginStorage` used to keep its values in cold
// storage behind a `pluginCustomStorage._coldplugin` key -> uuid map; it now keeps
// them inline under the reserved `pluginCustomStorage._ownedPluginStorage` sub-object,
// keyed `<plugin name>\u0000<key>`.
// These tests pin the replacement contract:
// - values are isolated from the top level of `pluginCustomStorage`, where the
//   `setDatabase`/`setDatabaseLite` APIs route custom (non-`allowedDbKeys`)
//   properties, so a `pluginStorage` key can neither read nor clobber one,
// - `setItem` JSON-normalizes the value and rejects what the save file cannot
//   hold (BigInt) without touching the database,
// - falsy stored values survive `getItem`; only a missing key yields null.
// The storage functions write the records through `pluginStorageStore.svelte.ts`, so the record
// under test is `settings.pluginStorage` over freshly installed records (per case).

type CapturedApi = Record<string, (...args: any[]) => any>;

const { captured } = vi.hoisted(() => ({
    captured: { api: null as CapturedApi | null },
}));

vi.mock("./factory", async () => (await import("./tests/capturedSandbox")).createCapturedSandbox(captured));

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(async () => true),
    }),
);

// The real parser module installs a module-level `$effect.root` over the selection, which is
// still uninitialized here because the modules import each other. Nothing under test parses CBS.
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async () => ""),
    risuChatParser: vi.fn((text: string) => text),
}));

import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import type { RisuPlugin } from "../../../../shared/plugins.ts";
import { createPluginInstanceRecord, executePluginV3, loadV3Plugins, makeRisuaiAPIV3 } from "./v3.svelte";
import { captureFixedTarget } from "./pluginContext";
import * as pluginStorageStore from "src/ts/storage/pluginStorageStore.svelte";
import { MutationValidationError } from "src/ts/storage/mutationValidation";

unloadGuestsAfterEach(loadV3Plugins);

/** The `pluginStorage` record (the legacy `pluginCustomStorage`), through its view. */
const stored = () => settings.pluginStorage as Record<string, any> | undefined;

/** The loaded plugin's name, the owner of its `pluginStorage` keys. */
let pluginName = "";
const ownKey = (key: string) => `${pluginName}\u0000${key}`;

async function makeApi(): Promise<CapturedApi> {
    captured.api = null;
    pluginName = `pluginStorage-test-${Math.random().toString(36).slice(2)}`;
    // Owned writes need the owner installed (`setOwnedPluginStorageItem`).
    settings.plugins = [{ name: pluginName, script: "", version: "3.0" }] as any;
    await executePluginV3({
        name: pluginName,
        script: "",
        version: "3.0",
    } as any);
    expect(captured.api).not.toBeNull();
    return captured.api!;
}

describe("v3 pluginStorage without cold storage", () => {
    it.each(["setItem", "removeItem", "clear"] as const)(
        "keeps implicit %s last-writer-wins after a remote storage update",
        async (operation) => {
            const api = await makeApi();
            await api._setPluginStorage("key", "before");
            const observed = await api._getPluginStorageEntry("key");
            settings.pluginStorage = {
                _ownedPluginStorage: { [ownKey("key")]: "remote", [ownKey("new-key")]: "remote addition" },
            };
            const write = (guarded: boolean) => {
                switch (operation) {
                    case "setItem":
                        return guarded
                            ? api._setPluginStorage("key", "mine", { expectedVersion: observed.version })
                            : api._setPluginStorage("key", "mine");
                    case "removeItem":
                        return guarded
                            ? api._removePluginStorage("key", { expectedValue: observed.value })
                            : api._removePluginStorage("key");
                    case "clear":
                        return guarded ? api._clearPluginStorage(observed.revision) : api._clearPluginStorage();
                }
            };

            await expect(write(true)).rejects.toBeInstanceOf(MutationValidationError);
            expect(stored()!._ownedPluginStorage[ownKey("key")]).toBe("remote");
            expect(await write(false).catch((error: unknown) => error)).toBeUndefined();
            expect(await api._getPluginStorage("key")).toBe(operation === "setItem" ? "mine" : null);
            expect(await api._getPluginStorage("new-key")).toBe(operation === "clear" ? null : "remote addition");
        },
    );

    it("detaches values returned by getItem and getItemWithVersion", async () => {
        const api = await makeApi();
        await api._setPluginStorage("key", { nested: [1] });
        const value = await api._getPluginStorage("key");
        value.nested.push(2);
        const entry = await api._getPluginStorageEntry("key");
        expect(entry.value).toEqual({ nested: [1] });
        entry.value.nested.push(3);
        expect(await api._getPluginStorage("key")).toEqual({ nested: [1] });
    });

    it("exposes versioned storage reads and guards key writes with an explicit revision", async () => {
        const api = await makeApi();
        await api._setPluginStorage("key", "before");
        expect((await api._getAliases()).pluginStorage.getItemWithVersion).toBe("_getPluginStorageEntry");
        const observed = await api._getPluginStorageEntry("key");
        expect(observed).toEqual({ value: "before", version: expect.any(String), revision: expect.any(Number) });
        pluginStorageStore.setOwnedPluginStorageItem(pluginName, "key", "concurrent");
        await expect(
            api._setPluginStorage("key", "stale", { expectedRevision: observed.revision }),
        ).rejects.toBeInstanceOf(MutationValidationError);
        expect(await api._getPluginStorage("key")).toBe("concurrent");
        const current = await api._getPluginStorageEntry("key");
        await api._setPluginStorage("key", "fresh", { expectedRevision: current.revision });
        expect(await api._getPluginStorage("key")).toBe("fresh");
    });

    it("keeps reserved namespaces on a blind database replacement and refuses a stale observed revision", async () => {
        const api = await makeApi();
        await api._setPluginStorage("key", "owned");
        settings.pluginStorage!._pluginStorage = { legacy: "saved" };
        await api.setDatabase({ pluginCustomStorage: { _ownedPluginStorage: {}, _pluginStorage: ["array"] } });
        expect(stored()!._ownedPluginStorage[ownKey("key")]).toBe("owned");
        expect(stored()!._pluginStorage).toEqual({ legacy: "saved" });
        const observed = await api.getDatabase();
        pluginStorageStore.setOwnedPluginStorageItem(pluginName, "key", "newer");
        const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
        await api.setDatabase(
            {
                __risuPluginStorageRevision: observed.__risuPluginStorageRevision,
                pluginCustomStorage: { _ownedPluginStorage: {} },
            },
            {},
        );
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("Plugin storage changed since it was read"));
        expect(stored()!._ownedPluginStorage[ownKey("key")]).toBe("newer");
        const fresh = await api.getDatabase();
        await api.setDatabase({
            __risuPluginStorageRevision: fresh.__risuPluginStorageRevision,
            pluginCustomStorage: { _ownedPluginStorage: {}, _pluginStorage: undefined },
        });
        expect(stored()!._ownedPluginStorage).toEqual({});
        expect(stored()).not.toHaveProperty("_pluginStorage");
    });

    beforeEach(() => {
        // The records installed as the app installs them (no `pluginStorage` record yet), since the
        // storage functions write the records through the settings views.
        installFlatDatabase({ pluginCustomStorage: undefined });
    });

    afterEach(() => vi.restoreAllMocks());

    it("refreshes enumeration after local writes and clear, preserving visible order and detached key arrays", async () => {
        const api = await makeApi();
        settings.pluginStorage = {
            _ownedPluginStorage: { [ownKey("own")]: 1, [ownKey("shadow")]: null, "other\u0000private": 2 },
            _pluginStorage: { legacy: 1, shadow: 2, tail: 3 },
        };
        const first = await api._keysPluginStorage();
        expect(first).toEqual(["own", "shadow", "legacy", "tail"]);
        // Each ownedPluginStorageKeys call copies the full list, even when the store index is warm.
        // Allow one copy across an indexed traversal. A copy at each step makes it quadratic.
        const copies = vi.spyOn(pluginStorageStore, "ownedPluginStorageKeys");
        for (const [index, key] of first.entries()) {
            expect(await api._lengthPluginStorage()).toBe(first.length);
            expect(await api._keyPluginStorage(index)).toBe(key);
        }
        expect(copies.mock.calls.length).toBeLessThanOrEqual(1);
        copies.mockRestore();

        first.splice(0, first.length, "phantom");
        expect(await api._lengthPluginStorage()).toBe(4);
        expect(await api._keyPluginStorage(0)).toBe("own");
        expect(await api._keysPluginStorage()).toEqual(["own", "shadow", "legacy", "tail"]);

        await api._setPluginStorage("next", 1);
        expect(await api._keyPluginStorage(2)).toBe("next");
        expect(await api._lengthPluginStorage()).toBe(5);
        expect(await api._keysPluginStorage()).toEqual(["own", "shadow", "next", "legacy", "tail"]);

        await api._removePluginStorage("shadow");
        expect(await api._lengthPluginStorage()).toBe(4);
        expect(await api._keysPluginStorage()).toEqual(["own", "next", "legacy", "tail"]);
        expect(await api._keyPluginStorage(4)).toBeNull();

        await api._clearPluginStorage();
        expect(await api._keysPluginStorage()).toEqual([]);
        expect(await api._lengthPluginStorage()).toBe(0);
        expect(await api._keyPluginStorage(0)).toBeNull();
        await api._setPluginStorage("after", 1);
        expect(await api._lengthPluginStorage()).toBe(1);
        expect(await api._keyPluginStorage(0)).toBe("after");
        expect(await api._keysPluginStorage()).toEqual(["after"]);
    });

    it("refreshes enumeration when setDatabase replaces pluginCustomStorage and its clear marker", async () => {
        const api = await makeApi();
        await api._clearPluginStorage();
        await api._setPluginStorage("before", 1);
        expect(await api._keysPluginStorage()).toEqual(["before"]);

        await api.setDatabase({
            __risuPluginStorageRevision: (await api.getDatabase()).__risuPluginStorageRevision,
            pluginCustomStorage: {
                _ownedPluginStorage: { [ownKey("replacement")]: 1 },
                _pluginStorage: { freshLegacy: 2 },
            },
        });

        expect(await api._keyPluginStorage(0)).toBe("replacement");
        expect(await api._lengthPluginStorage()).toBe(2);
        expect(await api._keysPluginStorage()).toEqual(["replacement", "freshLegacy"]);
    });

    it("stores values inline under pluginCustomStorage._ownedPluginStorage, keyed by the plugin, and reads them back", async () => {
        const api = await makeApi();

        await api._setPluginStorage("theme", "dark");
        await api._setPluginStorage("count", 3);
        await api._setPluginStorage("prefs", { nested: { list: [1, "two", null] } });

        expect(stored()).toEqual({
            _ownedPluginStorage: {
                [ownKey("theme")]: "dark",
                [ownKey("count")]: 3,
                [ownKey("prefs")]: { nested: { list: [1, "two", null] } },
            },
        });
        expect(stored()!._coldplugin).toBeUndefined();

        expect(await api._getPluginStorage("theme")).toBe("dark");
        expect(await api._getPluginStorage("count")).toBe(3);
        expect(await api._getPluginStorage("prefs")).toEqual({ nested: { list: [1, "two", null] } });
        expect(await api._getPluginStorage("missing")).toBeNull();
        expect(await api._keysPluginStorage()).toEqual(["theme", "count", "prefs"]);
        expect(await api._lengthPluginStorage()).toBe(3);
        expect(await api._keyPluginStorage(1)).toBe("count");
        expect(await api._keyPluginStorage(99)).toBeNull();
    });

    it("keeps falsy values distinct from a missing key", async () => {
        const api = await makeApi();

        await api._setPluginStorage("zero", 0);
        await api._setPluginStorage("empty", "");
        await api._setPluginStorage("no", false);
        await api._setPluginStorage("nil", null);

        expect(await api._getPluginStorage("zero")).toBe(0);
        expect(await api._getPluginStorage("empty")).toBe("");
        expect(await api._getPluginStorage("no")).toBe(false);
        expect(await api._getPluginStorage("nil")).toBeNull();
        expect(await api._lengthPluginStorage()).toBe(4);
    });

    it("does not read, overwrite, or clear top-level pluginCustomStorage entries", async () => {
        // `setDatabase({ settings: ... })` writes `pluginCustomStorage.settings` at the top
        // level. `characters` is a real DB key that a plugin may plausibly pick as a storage
        // key; it must not land at the top level either, where `setDatabase` would later
        // treat it as a routed custom property.
        settings.pluginStorage = { settings: "legacy", characters: "legacy-list" };
        const api = await makeApi();

        expect(await api._getPluginStorage("settings")).toBeNull();
        expect(await api._lengthPluginStorage()).toBe(0);

        await api._setPluginStorage("settings", { v3: true });
        await api._setPluginStorage("characters", []);

        expect(stored()!.settings).toBe("legacy");
        expect(stored()!.characters).toBe("legacy-list");
        expect(Object.keys(stored()!).sort()).toEqual(["_ownedPluginStorage", "characters", "settings"]);
        expect(await api._keysPluginStorage()).toEqual(["settings", "characters"]);

        await api._removePluginStorage("settings");
        expect(stored()!.settings).toBe("legacy");
        expect(await api._keysPluginStorage()).toEqual(["characters"]);

        await api._clearPluginStorage();
        expect(stored()).toEqual({
            settings: "legacy",
            characters: "legacy-list",
            _ownedPluginStorage: { [pluginName]: { legacyHidden: true } },
        });
        expect(await api._lengthPluginStorage()).toBe(0);
    });

    it("JSON-normalizes stored values", async () => {
        const api = await makeApi();

        await api._setPluginStorage("undef", undefined);
        await api._setPluginStorage("fn", () => 1);
        await api._setPluginStorage("holes", { keep: 1, drop: undefined, when: new Date(0) });

        expect(await api._getPluginStorage("undef")).toBeNull();
        expect(await api._getPluginStorage("fn")).toBeNull();
        expect(await api._getPluginStorage("holes")).toEqual({ keep: 1, when: "1970-01-01T00:00:00.000Z" });
        expect("drop" in stored()!._ownedPluginStorage[ownKey("holes")]).toBe(false);
    });

    it("rejects a BigInt before touching the database so saving cannot break", async () => {
        const api = await makeApi();

        await expect(api._setPluginStorage("counter", 1n)).rejects.toThrow(TypeError);
        expect(stored()).toBeUndefined();

        await api._setPluginStorage("ok", 1);
        await expect(api._setPluginStorage("counter", { big: 2n })).rejects.toThrow(TypeError);
        expect(stored()).toEqual({ _ownedPluginStorage: { [ownKey("ok")]: 1 } });
        expect(() => JSON.stringify(stored())).not.toThrow();
    });

    it("returns a detached copy so a plugin cannot mutate the live database object", async () => {
        const api = await makeApi();

        await api._setPluginStorage("prefs", { a: 1 });
        const read = await api._getPluginStorage("prefs");
        read.a = 2;
        read.injected = true;

        expect(stored()!._ownedPluginStorage[ownKey("prefs")]).toEqual({ a: 1 });
    });
});

describe("v3 instance-local plugin storage", () => {
    function instances(name: string, instanceLocalKeys: string[]) {
        const plugin: RisuPlugin = {
            name,
            script: "",
            version: "3.0",
            enabled: true,
            arguments: {},
            realArg: {},
            customLink: [],
            argMeta: {},
            chatInstances: true,
            instanceLocalKeys,
        };
        installFlatDatabase({ plugins: [plugin], pluginCustomStorage: undefined });
        const main = makeRisuaiAPIV3(document.createElement("iframe"), plugin, plugin, createPluginInstanceRecord());
        const chat = makeRisuaiAPIV3(document.createElement("iframe"), plugin, plugin, createPluginInstanceRecord(), {
            kind: "chat",
            target: captureFixedTarget({ chaId: "character", chatId: "chat" }),
            targetGone: () => {},
        });
        return { main, chat };
    }

    it("keeps listed values private to each instance through writes, enumeration, removal and clear", async () => {
        const name = "instance-storage";
        const { main, chat } = instances(name, ["private-first", "private-second"]);
        const sharedValues = {
            [`${name}\u0000before`]: 1,
            [`${name}\u0000private-first`]: "previously shared",
            [`${name}\u0000after`]: 2,
        };
        settings.pluginStorage = { _ownedPluginStorage: { ...sharedValues } };

        expect(await main._getPluginStorage("private-first")).toBeNull();
        await main._setPluginStorage("private-second", "inserted first");
        await main._setPluginStorage("private-first", "main value");
        expect(await main._getPluginStorage("private-first")).toBe("main value");
        expect(await chat._getPluginStorage("private-first")).toBeNull();
        expect(await chat._getPluginStorage("private-second")).toBeNull();
        expect(stored()).toEqual({ _ownedPluginStorage: sharedValues });

        expect(await main._keysPluginStorage()).toEqual(["before", "after", "private-second", "private-first"]);
        expect(await main._lengthPluginStorage()).toBe(4);
        expect(await Promise.all([0, 1, 2, 3, 4].map((index) => main._keyPluginStorage(index)))).toEqual([
            "before",
            "after",
            "private-second",
            "private-first",
            null,
        ]);
        expect(await chat._keysPluginStorage()).toEqual(["before", "after"]);

        const observed = await main._getPluginStorageEntry("private-first");
        const sibling = await main._getPluginStorageEntry("private-second");
        const sharedBefore = await main._getPluginStorageEntry("after");
        await chat._setPluginStorage("private-first", "chat value");
        const chatEntry = await chat._getPluginStorageEntry("private-first");
        await chat._setPluginStorage("after", 3);
        expect(await main._getPluginStorageEntry("private-first")).toEqual(observed);
        expect(await main._getPluginStorage("after")).toBe(3);
        const sharedAfter = await main._getPluginStorageEntry("after");

        await main._setPluginStorage("private-first", { text: "updated" }, { expectedRevision: observed.revision });
        await expect(
            main._setPluginStorage("private-first", "stale", { expectedValue: observed.value }),
        ).rejects.toBeInstanceOf(MutationValidationError);
        await expect(
            main._setPluginStorage("private-first", "stale", { expectedVersion: observed.version }),
        ).rejects.toBeInstanceOf(MutationValidationError);
        await expect(
            main._removePluginStorage("private-first", { expectedRevision: observed.revision }),
        ).rejects.toBeInstanceOf(MutationValidationError);
        const current = await main._getPluginStorageEntry("private-first");
        expect(current.value).toEqual({ text: "updated" });
        await main._removePluginStorage("private-first", {
            expectedVersion: current.version,
            expectedValue: { text: "updated" },
        });
        expect(await main._getPluginStorage("private-first")).toBeNull();
        expect(await main._keysPluginStorage()).toEqual(["before", "after", "private-second"]);
        expect(stored()!._ownedPluginStorage[`${name}\u0000private-first`]).toBe("previously shared");

        // Editing a sibling changes the instance revision while this key keeps its version.
        const retained = await main._getPluginStorageEntry("private-second");
        expect(retained.version).toBe(sibling.version);
        expect(retained.revision).not.toBe(sibling.revision);

        await expect(main._clearPluginStorage(sharedBefore.revision)).rejects.toBeInstanceOf(MutationValidationError);
        expect(await main._getPluginStorageEntry("private-second")).toEqual(retained);
        expect(await main._getPluginStorageEntry("after")).toEqual(sharedAfter);

        await main._clearPluginStorage(sharedAfter.revision);
        expect(await main._getPluginStorage("private-second")).toBeNull();
        expect(await main._keysPluginStorage()).toEqual([]);
        expect(await chat._keysPluginStorage()).toEqual(["private-first"]);
        expect(await chat._getPluginStorage("private-first")).toBe("chat value");
        expect(await chat._getPluginStorageEntry("private-first")).toEqual(chatEntry);
        for (const key of Object.keys(sharedValues)) {
            expect(stored()!._ownedPluginStorage[key]).toBeUndefined();
        }

        await chat._clearPluginStorage();
        expect(await chat._getPluginStorage("private-first")).toBeNull();
    });

    it("shares Asset Maid's known guard key when the user's list omits it", async () => {
        const { main, chat } = instances("Asset Maid", ["another-key"]);
        const key = "asset_maid:v1:active-instance";

        await main._setPluginStorage(key, "shared guard");

        expect(await chat._getPluginStorage(key)).toBe("shared guard");
        expect(stored()!._ownedPluginStorage[`Asset Maid\u0000${key}`]).toBe("shared guard");
    });
});

describe("v3 pluginStorage installation", () => {
    it.each([
        { enabled: true, state: "enabled" },
        { enabled: false, state: "disabled" },
    ])("stores values while $state and rejects late writes after uninstall", async ({ enabled }) => {
        const plugin = {
            name: `installed-storage-${enabled ? "enabled" : "disabled"}`,
            script: "",
            version: "3.0" as const,
            enabled,
            arguments: {},
            realArg: {},
            customLink: [],
            argMeta: {},
        };
        installFlatDatabase({ plugins: [plugin], pluginCustomStorage: undefined });
        captured.api = null;
        await executePluginV3(plugin);
        expect(captured.api).not.toBeNull();
        const api = captured.api!;

        await api._setPluginStorage("prefs", { theme: "dark" });
        expect(await api._getPluginStorage("prefs")).toEqual({ theme: "dark" });
        expect(stored()).toEqual({
            _ownedPluginStorage: { [`${plugin.name}\u0000prefs`]: { theme: "dark" } },
        });

        settings.plugins = [];
        await api._removePluginStorage("prefs");
        expect(stored()).toEqual({ _ownedPluginStorage: {} });

        await expect(api._setPluginStorage("prefs", { theme: "late" })).rejects.toThrow(MutationValidationError);
        expect(await api._getPluginStorage("prefs")).toBeNull();
        expect(stored()).toEqual({ _ownedPluginStorage: {} });
    });
});
