import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type InlayResource, RESOURCE_KIND } from "../../../../shared/resources.ts";
import { deferred, FakeResourceServer } from "./fakeResourceServer";
import { mutationSync, warmMutationGraph } from "./mutationStoresHarness";
import { materialize } from "./serverKinds";

// The boot-time move of browser-local data to the server (`importBrowserLocalData`): write, verify,
// delete; keep the local entry on any failure or when it changed meanwhile; the server wins when it
// already holds a value, and a local value that differs from it stays here. LocalForage is an in-memory multi-store; the resource routes are the fake
// server; the real save adapter runs on top of it so `flushResources` is exercised too.

const { server, assets, forage, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    assets: new Map<string, Uint8Array>(),
    forage: new Map<string, Map<string, unknown>>(),
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        terminal: vi.fn(async () => undefined),
    },
}));

vi.mock("localforage", () => {
    const instance = (name: string) => {
        const table = forage.get(name) ?? new Map<string, unknown>();
        forage.set(name, table);
        // IndexedDB hands back structured clones: Blobs and Dates survive, references do not.
        const clone = (value: unknown): unknown => {
            if (value instanceof Blob || value === null || typeof value !== "object") {
                return value;
            }
            if (value instanceof Date) {
                return new Date(value.getTime());
            }
            if (Array.isArray(value)) {
                return value.map(clone);
            }
            const copy: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(value)) {
                Object.defineProperty(copy, key, {
                    value: clone(entry),
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }
            return copy;
        };
        return {
            ready: vi.fn(async () => undefined),
            getItem: async (key: string) => clone(table.get(key) ?? null),
            setItem: async (key: string, value: unknown) => {
                table.set(key, clone(value));
            },
            removeItem: async (key: string) => {
                table.delete(key);
            },
            iterate: async (callback: (value: unknown, key: string) => void) => {
                for (const [key, value] of [...table]) {
                    callback(clone(value), key);
                }
            },
        };
    };
    return {
        default: {
            INDEXEDDB: "asyncStorage",
            driver: () => "asyncStorage",
            createInstance: ({ name, storeName }: { name: string; storeName: string }) =>
                instance(`${name}/${storeName}`),
            dropInstance: vi.fn(async ({ name }: { name: string }) => {
                forage.delete(`${name}/dropped`);
                forage.set(`dropped:${name}`, new Map());
            }),
        },
    };
});

vi.mock("../serverAuth", () => ({
    authFetch: async (path: string, init: RequestInit = {}) => {
        if (path === "/api/read" && init.method === "HEAD") {
            const key = Buffer.from(new Headers(init.headers).get("file-path")!, "hex").toString("utf-8");
            const bytes = assets.get(key);
            return new Response(null, {
                status: 200,
                headers: bytes ? { "content-length": String(bytes.byteLength) } : {},
            });
        }
        return server.current.fetch(path, init);
    },
    getNodeServerProxyAuth: async () => "signed-token",
}));

// Exercise the server's media upload limit with byte-sized legacy fixtures.
vi.mock(import("../../../../shared/assetBatch.ts"), async (importOriginal) => ({
    ...(await importOriginal()),
    MAX_BODY_BYTES: 8,
}));

vi.mock("../assetClient", async () =>
    (await import("./assetClientMock")).createAssetClientMock({
        writeAsset: vi.fn(async (key: string, value: Uint8Array) => {
            assets.set(key, new Uint8Array(value));
        }),
        readAsset: vi.fn(async (key: string) => {
            const bytes = assets.get(key);
            return bytes ? Buffer.from(bytes) : null;
        }),
    }),
);

vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertTerminal: alerts.terminal,
    }),
);
vi.mock("src/lang", () => ({
    language: {
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        browserDataKept: {
            message: (items: string) => `kept: ${items}`,
            pluginData: (keys: string, more: number) => `plugin ${keys}+${more}`,
            iris: "iris",
            googleSearch: "google",
        },
    },
    changeLanguage: vi.fn(),
}));
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock(import("src/ts/media"), () => ({ getImageType: vi.fn() }));
vi.mock(import("src/ts/model/modellist"), () => ({ getModelInfo: vi.fn() }));

const table = (name: string) => {
    const existing = forage.get(name) ?? new Map<string, unknown>();
    forage.set(name, existing);
    return existing;
};
const INLAY = "inlay/inlay";
const PLUGIN = "plugin/plugin";
const PERMISSIONS = "plugin_permissions/plugin_permissions";
const IRIS = "iris_dialogues/iris_dialogues";
const GOOGLE = "google-search-credentials/credentials";

async function configureLegacyStores(configure: (name: string, instance: LocalForage) => void) {
    const { default: legacy } = await import("localforage");
    const createInstance = legacy.createInstance.bind(legacy);
    return vi.spyOn(legacy, "createInstance").mockImplementation((options) => {
        const instance = createInstance(options);
        configure(options.name, instance);
        return instance;
    });
}

async function sha256(text: string) {
    return Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");
}

let fake: FakeResourceServer;
let sync: typeof import("../resourceSync.svelte");
let client: typeof import("../resourceClient");
let importer: typeof import("../browserLocalImport");
let permissions: typeof import("../../plugins/apiV3/permissionStore");
let bootstrap: typeof import("../../bootstrap");

async function boot() {
    mutationSync.stopAll();
    vi.resetModules();
    await materialize(fake);
    client = await import("../resourceClient");
    sync = await import("../resourceSync.svelte");
    importer = await import("../browserLocalImport");
    permissions = await import("../../plugins/apiV3/permissionStore");
    bootstrap = await import("../../bootstrap");
    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND));
    sync.seedResources(snapshot);
    bootstrap.installBootRecords(snapshot);
    mutationSync.start(sync);
    await tick();
    await sync.flushResources();
    fake.requests.length = 0;
}

beforeAll(() => warmMutationGraph(), 60_000);

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.stubGlobal("location", { reload: vi.fn() });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    forage.clear();
    assets.clear();
    fake = new FakeResourceServer();
    fake.set("root", "main", { username: "u" });
    fake.set("presets", "main", [{ name: "p" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.set("characters", "c", { chaId: "c", name: "C", type: "character" });
    server.current = fake;
    // Device-local state, such as the legacy permission import marker, must not leak between cases.
    localStorage.clear();
    localStorage.setItem("risuauth", "stale token");
    await boot();
});

afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("legacy database discovery", () => {
    beforeEach(() => forage.clear());

    it("opens the plugin database while inlay storage is blocked but moves inlays first", async () => {
        vi.stubGlobal("indexedDB", { databases: async () => [{ name: "inlay" }, { name: "plugin" }] });
        table(INLAY).set("sig", { name: "sig", type: "signature", ext: "json", data: "{}" });
        table(PLUGIN).set("safe_plugin_legacy", "data");
        const inlayReady = deferred();
        let pluginReady = false;
        await configureLegacyStores((name, instance) => {
            if (name === "inlay") instance.ready = () => inlayReady.promise;
            if (name === "plugin") {
                instance.ready = async () => {
                    pluginReady = true;
                };
            }
        });
        let signatureAtPluginSave: string | undefined;
        fake.beforeNextBatch = () => {
            signatureAtPluginSave = fake.data<InlayResource>("inlays", "sig")?.text;
        };

        const run = importer.importBrowserLocalData();
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(pluginReady).toBe(true);
            expect(fake.get("inlays", "sig")).toBeNull();
            expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage?.legacy).toBeUndefined();
            expect(table(PLUGIN).get("safe_plugin_legacy")).toBe("data");
        } finally {
            inlayReady.resolve();
            await run;
        }
        expect(signatureAtPluginSave).toBe("{}");
        expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage.legacy).toBe("data");
        expect(table(INLAY).size).toBe(0);
        expect(table(PLUGIN).size).toBe(0);
    });

    it.each([
        {
            name: "skips absent legacy stores and the old cache on an empty IndexedDB boot",
            databases: async () => [],
            seedPlugin: false,
            expectedKeys: [] as string[],
        },
        {
            name: "still imports present databases and drops a listed cache",
            databases: async () => [{ name: "plugin" }, { name: "risuSaveCache" }],
            seedPlugin: true,
            expectedKeys: [PLUGIN, "dropped:risuSaveCache"],
        },
        {
            name: "ignores an empty database listing when LocalForage uses another driver",
            databases: async () => [],
            driver: "localStorageWrapper",
            seedPlugin: true,
        },
        {
            name: "falls back to LocalForage if listing databases fails",
            databases: async () => {
                throw new Error("unavailable");
            },
            seedPlugin: true,
        },
    ])("$name", async ({ databases, driver, seedPlugin, expectedKeys }) => {
        if (driver) {
            const { default: localforage } = await import("localforage");
            vi.spyOn(localforage, "driver").mockReturnValue(driver);
        }
        const list = vi.fn(databases);
        vi.stubGlobal("indexedDB", { databases: list });
        if (seedPlugin) table(PLUGIN).set("safe_plugin_legacy", "data");
        await importer.importBrowserLocalData();
        if (seedPlugin) expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage.legacy).toBe("data");
        else {
            expect(list).toHaveBeenCalledTimes(1);
            expect(localStorage.getItem("risuauth")).toBeNull();
        }
        if (expectedKeys) expect([...forage.keys()]).toEqual(expectedKeys);
    });
});

describe("inlays", () => {
    it("moves a Blob entry and a data-URI entry to the server and deletes them locally", async () => {
        table(INLAY).set("blob-id", {
            name: "b.png",
            ext: "png",
            type: "image",
            width: 2,
            height: 1,
            data: new Blob(["blob"]),
        });
        table(INLAY).set("uri-id", { name: "u.png", ext: "png", type: "image", data: "data:image/png;base64,dXJp" });
        table(INLAY).set("sig-id", { name: "sig", ext: "json", type: "signature", data: '{"s":1}' });
        table(INLAY).set("junk", "not an asset");
        await importer.importBrowserLocalData();
        expect(fake.data<InlayResource>("inlays", "blob-id")).toMatchObject({
            name: "b.png",
            width: 2,
            height: 1,
            asset: `assets/inlay_${await sha256("blob")}.png`,
            size: 4,
            fromBrowser: true,
        });
        expect(fake.data<InlayResource>("inlays", "uri-id")!.asset).toBe(`assets/inlay_${await sha256("uri")}.png`);
        expect(fake.data<InlayResource>("inlays", "sig-id")).toEqual({
            name: "sig",
            ext: "json",
            type: "signature",
            text: '{"s":1}',
            created: expect.any(Number),
            fromBrowser: true,
        });
        expect(assets.size).toBe(2);
        expect([...table(INLAY).keys()]).toEqual(["junk"]);
    });

    it("keeps oversized media without uploading it on either boot and migrates later entries at the limit", async () => {
        const { writeAsset } = await import("../assetClient");
        vi.mocked(writeAsset).mockClear();
        const media = { name: "clip.wav", ext: "wav", type: "audio" };
        const oversized = new Blob(["123456789"]);
        const read = vi.spyOn(oversized, "arrayBuffer");
        table(INLAY).set("over", { ...media, data: oversized });
        table(INLAY).set("over-uri", { ...media, data: "data:audio/wav;base64,MTIzNDU2Nzg5" });
        const key = `assets/inlay_${await sha256("123456789")}.wav`;
        fake.set("inlays", "repair", { ...media, asset: key, size: 9 });
        table(INLAY).set("repair", { ...media, data: oversized });
        table(INLAY).set("fits", { ...media, data: new Blob(["12345678"]) });
        table(INLAY).set("fits-uri", { ...media, data: "data:audio/wav;base64,YWJj\n ZGVmZ2g=" });

        await importer.importBrowserLocalData();
        await boot();
        await importer.importBrowserLocalData();

        expect(read).not.toHaveBeenCalled();
        expect(writeAsset).toHaveBeenCalledTimes(2);
        expect(assets.has(key)).toBe(false);
        expect([...table(INLAY).keys()]).toEqual(["over", "over-uri", "repair"]);
        expect(fake.get("inlays", "over")).toBeNull();
        expect(fake.get("inlays", "over-uri")).toBeNull();
        expect(fake.data<InlayResource>("inlays", "fits")!.size).toBe(8);
        expect(fake.data<InlayResource>("inlays", "fits-uri")!.size).toBe(8);
    });

    it("reports a refused media write and moves the next inlay during the same boot", async () => {
        const { writeAsset, AssetWriteError } = await import("../assetClient");
        const refusal = new AssetWriteError(413);
        vi.mocked(writeAsset).mockRejectedValueOnce(refusal);
        const media = { name: "clip.wav", ext: "wav", type: "audio" };
        table(INLAY).set("refused", { ...media, data: new Blob(["refused"]) });
        table(INLAY).set("next", { ...media, data: new Blob(["next"]) });

        await importer.importBrowserLocalData();

        expect(fake.get("inlays", "next")).not.toBeNull();
        expect([...table(INLAY).keys()]).toEqual(["refused"]);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("refused"), refusal);
    });

    it("keeps the local entry when the write fails and moves it on the next boot", async () => {
        table(INLAY).set("later", { name: "l.png", ext: "png", type: "image", data: new Blob(["later"]) });
        fake.failNext = { status: 500, times: 1, match: (path) => path.includes("/api/resources/inlays/") };
        await importer.importBrowserLocalData();
        expect(fake.get("inlays", "later")).toBeNull();
        expect(table(INLAY).has("later")).toBe(true);
        await importer.importBrowserLocalData();
        expect(fake.get("inlays", "later")).not.toBeNull();
        expect(table(INLAY).has("later")).toBe(false);
    });

    it("keeps a new inlay locally until the next boot repairs a truncated upload", async () => {
        const { writeAsset } = await import("../assetClient");
        vi.mocked(writeAsset).mockImplementationOnce(async (key, bytes) => {
            assets.set(key, bytes.slice(0, 1));
        });
        const local = { name: "clip.wav", ext: "wav", type: "audio", data: new Blob(["clip"]) };
        table(INLAY).set("clip", local);
        const key = `assets/inlay_${await sha256("clip")}.wav`;

        await importer.importBrowserLocalData();
        expect(fake.data("inlays", "clip")).toMatchObject({ asset: key, size: 4 });
        expect(assets.get(key)).toHaveLength(1);
        expect(table(INLAY).get("clip")).toEqual(local);

        await boot();
        await importer.importBrowserLocalData();
        expect(assets.get(key)).toEqual(new TextEncoder().encode("clip"));
        expect(table(INLAY).has("clip")).toBe(false);
    });

    it("lets the server copy win and deletes the local entry only when the media is really there", async () => {
        const key = `assets/inlay_${await sha256("mine")}.png`;
        fake.set("inlays", "dup", { name: "theirs.png", ext: "png", type: "image", asset: key, size: 4 });
        assets.set(key, new TextEncoder().encode("mine"));
        table(INLAY).set("dup", { name: "mine.png", ext: "png", type: "image", data: new Blob(["mine"]) });
        await importer.importBrowserLocalData();
        expect(fake.data<InlayResource>("inlays", "dup")!.name).toBe("theirs.png");
        expect(table(INLAY).has("dup")).toBe(false);
        expect(fake.requests.filter((r) => r.method === "PUT")).toHaveLength(0);
    });

    it("repairs a server inlay whose media is missing from the local bytes, and keeps the local copy when they differ", async () => {
        const key = `assets/inlay_${await sha256("abc")}.wav`;
        fake.set("inlays", "partial", { name: "s.wav", ext: "wav", type: "audio", asset: key, size: 3 });
        fake.set("inlays", "other", {
            name: "o.wav",
            ext: "wav",
            type: "audio",
            asset: "assets/inlay_unknown.wav",
            size: 3,
        });
        table(INLAY).set("partial", { name: "s.wav", ext: "wav", type: "audio", data: new Blob(["abc"]) });
        table(INLAY).set("other", { name: "o.wav", ext: "wav", type: "audio", data: new Blob(["xyz"]) });
        await importer.importBrowserLocalData();
        expect(assets.get(key)).toEqual(new TextEncoder().encode("abc"));
        expect(table(INLAY).has("partial")).toBe(false);
        expect(table(INLAY).has("other")).toBe(true);
        expect(assets.has("assets/inlay_unknown.wav")).toBe(false);
        expect(fake.data<InlayResource>("inlays", "other")!.asset).toBe("assets/inlay_unknown.wav");
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("without its media"));
    });
});

describe("plugin storage", () => {
    it("moves JSON values into _safeLocalPluginStorage, keeps non-JSON and differing values local, and lets the server win", async () => {
        fake.set("pluginStorage", "main", { _safeLocalPluginStorage: { shared: "server" } });
        await boot();
        table(PLUGIN).set("safe_plugin_moved", { a: [1] });
        table(PLUGIN).set("safe_plugin_shared", "browser");
        table(PLUGIN).set("safe_plugin_date", new Date());
        table(PLUGIN).set("safe_plugin___proto__", { probe: true });
        table(PLUGIN).set("unrelated", 1);
        await importer.importBrowserLocalData();
        const saved = fake.data("pluginStorage", "main")._safeLocalPluginStorage;
        expect(saved.moved).toEqual({ a: [1] });
        expect(saved.shared).toBe("server");
        expect(Object.hasOwn(saved, "__proto__")).toBe(true);
        expect(saved.__proto__).toEqual({ probe: true });
        expect(saved).not.toHaveProperty("date");
        expect([...table(PLUGIN).keys()].sort()).toEqual(["safe_plugin_date", "safe_plugin_shared", "unrelated"]);
    });

    it("keeps a local value that another tab changed while the import was saving", async () => {
        table(PLUGIN).set("safe_plugin_race", "old");
        fake.beforeNextBatch = () => {
            table(PLUGIN).set("safe_plugin_race", "new");
        };
        await importer.importBrowserLocalData();
        expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage.race).toBe("old");
        expect(table(PLUGIN).get("safe_plugin_race")).toBe("new");
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("changed in this browser"));
    });
});

describe("permissions", () => {
    it("does not restore revoked grants on reboot when legacy cleanup left entries in this browser", async () => {
        const cleanupFailure = await configureLegacyStores((name, instance) => {
            if (name === "plugin_permissions") {
                instance.removeItem = async () => {
                    throw new Error("browser cleanup failed");
                };
            }
        });
        table(PERMISSIONS).set("hash_db", true);
        table(PERMISSIONS).set("p_db_lastGrantTime", 10);
        fake.set("pluginPermissions", "main", {
            grants: { other_db: true },
            lastGrantTime: { other_db_lastGrantTime: 20 },
        });

        await importer.importBrowserLocalData();
        cleanupFailure.mockRestore();
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { other_db: true, hash_db: true },
            lastGrantTime: { other_db_lastGrantTime: 20, p_db_lastGrantTime: 10 },
        });
        expect(table(PERMISSIONS).get("hash_db")).toBe(true);
        expect(table(PERMISSIONS).get("p_db_lastGrantTime")).toBe(10);

        await permissions.revokePermissionGrants(
            (key) => key === "hash_db",
            (key) => key === "p_db_lastGrantTime",
        );
        await boot();
        await importer.importBrowserLocalData();

        expect(permissions.hasPermissionGrant("hash_db")).toBe(false);
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { other_db: true },
            lastGrantTime: { other_db_lastGrantTime: 20 },
        });
        expect(
            fake.requests.filter(({ method, path }) => method === "PUT" && path.includes("pluginPermissions")),
        ).toEqual([]);
    });

    it("reloads a grant committed by another writer after the legacy merge", async () => {
        table(PERMISSIONS).set("legacy", true);
        const fetch = fake.fetch;
        let merged = false;
        server.current = {
            fetch: async (path: string, init?: RequestInit) => {
                const response = await fetch(path, init);
                if (path === "/api/resources/pluginPermissions/main" && init?.method === "PUT" && response.ok) {
                    merged = true;
                    // The merge's response contains only its own grant. Another writer commits
                    // before the importer can reload; only that reload can expose this grant.
                    fake.set("pluginPermissions", "main", {
                        grants: { ...fake.data("pluginPermissions", "main").grants, remote: true },
                        lastGrantTime: { remote_lastGrantTime: 99 },
                    });
                }
                return response;
            },
        };

        await importer.importBrowserLocalData();
        expect(merged).toBe(true);
        expect(permissions.hasPermissionGrant("legacy")).toBe(true);
        expect(permissions.hasPermissionGrant("remote")).toBe(true);
        expect(permissions.getLastGrantTime("remote_lastGrantTime")).toBe(99);
        expect(
            fake.requests
                .filter(({ path }) => path === "/api/resources/pluginPermissions/main")
                .map(({ method }) => method),
        ).toEqual(["PUT", "GET"]);
        expect([...table(PERMISSIONS).keys()]).toEqual([]);
    });

    it("merges grants and grant times into the server record and deletes them locally", async () => {
        fake.set("pluginPermissions", "main", { grants: { theirs: true }, lastGrantTime: { t: 50 } });
        table(PERMISSIONS).set("hash_db", true);
        table(PERMISSIONS).set("p_db_lastGrantTime", 10);
        table(PERMISSIONS).set("t", 20);
        table(PERMISSIONS).set("denied", false);
        await importer.importBrowserLocalData();
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { theirs: true, hash_db: true },
            lastGrantTime: { t: 50, p_db_lastGrantTime: 10 },
        });
        expect(permissions.hasPermissionGrant("hash_db")).toBe(true);
        expect(permissions.hasPermissionGrant("theirs")).toBe(true);
        expect([...table(PERMISSIONS).keys()]).toEqual([]);
    });

    it("leaves a No that the server holds, and deletes the old Yes of this browser", async () => {
        fake.set("pluginPermissions", "main", { grants: {}, lastGrantTime: {}, refused: { hash_db: true } });
        await permissions.loadPluginPermissions();
        table(PERMISSIONS).set("hash_db", true);
        table(PERMISSIONS).set("hash_inlay", true);
        await importer.importBrowserLocalData();
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { hash_inlay: true },
            lastGrantTime: {},
            refused: { hash_db: true },
        });
        expect([...table(PERMISSIONS).keys()]).toEqual([]);
    });

    it("keeps the local grants when the server write fails", async () => {
        table(PERMISSIONS).set("hash_db", true);
        fake.failNext = { status: 500, times: 5, match: (path) => path.includes("pluginPermissions") };
        await importer.importBrowserLocalData();
        expect(fake.get("pluginPermissions", "main")).toBeNull();
        expect(table(PERMISSIONS).get("hash_db")).toBe(true);
    });

    it("cleans up legacy permission entries and keeps revocations even when localStorage cannot store the import marker", async () => {
        table(PERMISSIONS).set("hash_db", true);
        table(PERMISSIONS).set("p_db_lastGrantTime", 10);
        const backing = new Map<string, string>([["risuauth", "stale token"]]);
        const setItem = vi.fn((key: string, value: string) => {
            if (key === "risu_legacy_plugin_permissions_imported") {
                throw new DOMException("Quota exceeded", "QuotaExceededError");
            }
            backing.set(key, value);
        });
        vi.stubGlobal("localStorage", {
            getItem: (key: string) => backing.get(key) ?? null,
            setItem,
            removeItem: (key: string) => {
                backing.delete(key);
            },
            clear: () => {
                backing.clear();
            },
            key: (index: number) => [...backing.keys()][index] ?? null,
            get length() {
                return backing.size;
            },
        });

        await importer.importBrowserLocalData();

        expect(setItem).toHaveBeenCalledWith("risu_legacy_plugin_permissions_imported", "1");
        expect(fake.data("pluginPermissions", "main")).toEqual({
            grants: { hash_db: true },
            lastGrantTime: { p_db_lastGrantTime: 10 },
        });
        expect(console.warn).toHaveBeenCalledWith(
            expect.stringContaining("permission-import marker"),
            expect.anything(),
        );
        expect([...table(PERMISSIONS).keys()]).toEqual([]);

        await permissions.revokePermissionGrants(
            (key) => key === "hash_db",
            (key) => key === "p_db_lastGrantTime",
        );
        await boot();
        await importer.importBrowserLocalData();

        expect(permissions.hasPermissionGrant("hash_db")).toBe(false);
        expect(fake.data("pluginPermissions", "main")).toEqual({ grants: {}, lastGrantTime: {} });
    });
});

describe("Iris dialogue and Google credentials", () => {
    it("moves a valid dialogue into the ui record and credentials into the secrets record, and deletes them locally", async () => {
        table(IRIS).set("current_dialogue", [{ speaker: "Iris", text: "hi", tip: "t" }]);
        table(GOOGLE).set("google-search-creds", { apiKey: "k", searchEngineId: "e" });
        await importer.importBrowserLocalData();
        expect(fake.data("ui", "main").irisDialogue).toEqual([{ speaker: "Iris", text: "hi", tip: "t" }]);
        expect(fake.data("secrets", "main").googleSearchCredentials).toEqual({ apiKey: "k", searchEngineId: "e" });
        // The key goes through the credential route; the record write carries only the engine id.
        expect(
            fake.requests.filter(({ path }) => path.startsWith("/api/secrets/")).map(({ path, body }) => [path, body]),
        ).toEqual([["/api/secrets/googleSearchCredentials/apiKey", expect.objectContaining({ value: "k" })]]);
        expect(JSON.stringify(fake.batchBodies())).not.toContain('"apiKey"');
        expect(table(IRIS).size).toBe(0);
        expect(table(GOOGLE).size).toBe(0);
    });

    it("keeps invalid shapes local and lets an existing server value win", async () => {
        fake.set("ui", "main", {
            ...fake.data<Record<string, unknown>>("ui", "main")!,
            irisDialogue: [{ speaker: "server", text: "kept" }],
        });
        await boot();
        const local = [{ speaker: "browser", text: "stays here" }];
        table(IRIS).set("current_dialogue", local);
        table(GOOGLE).set("google-search-creds", { apiKey: 1 });
        await importer.importBrowserLocalData();
        expect(fake.data("ui", "main").irisDialogue).toEqual([{ speaker: "server", text: "kept" }]);
        expect(fake.data("secrets", "main").googleSearchCredentials).toBeUndefined();
        expect(table(IRIS).get("current_dialogue")).toEqual(local);
        expect(table(GOOGLE).get("google-search-creds")).toEqual({ apiKey: 1 });
    });
});

describe("Iris dialogue when the save fails (written through the settings views)", () => {
    it("keeps the local dialogue until the server holds it, and deletes it on a later run once it does", async () => {
        const dialogue = [{ speaker: "Iris", text: "hi", tip: "t" }];
        table(IRIS).set("current_dialogue", dialogue);
        fake.failNext = { status: 500, times: 50, match: (path) => path === "/api/resources/batch" };
        // The step's flush retries through its backoffs until its ten attempts run out.
        const run = importer.importBrowserLocalData();
        await vi.advanceTimersByTimeAsync(200_000);
        await run;
        expect(fake.data("ui", "main").irisDialogue).toBeUndefined();
        expect(table(IRIS).get("current_dialogue")).toEqual(dialogue);
        // The ui record holds it (queued): only the server's copy lets the local entry go.
        const { settings } = await import("../settingsViews.svelte");
        expect(JSON.parse(JSON.stringify(settings.ui.irisDialogue))).toEqual(dialogue);

        fake.failNext = null;
        await sync.flushResources();
        expect(fake.data("ui", "main").irisDialogue).toEqual(dialogue);
        await importer.importBrowserLocalData();
        expect(table(IRIS).size).toBe(0);
        expect(fake.data("ui", "main").irisDialogue).toEqual(dialogue);
    });
});

describe("a server without a character", () => {
    it("leaves everything here, the plugin permissions included, and moves it once it has one", async () => {
        fake.delete("characters", "c");
        // Opening the Playground chat creates this record; the library is still empty.
        fake.set("characters", "§playground", { chaId: "§playground", name: "assistant", type: "character" });
        await boot();
        const dialogue = [{ speaker: "You", text: "hi" }];
        const credentials = { apiKey: "k", searchEngineId: "e" };
        table(INLAY).set("pic", { name: "p.png", ext: "png", type: "image", data: new Blob(["pic"]) });
        table(PLUGIN).set("safe_plugin_k", "v");
        table(IRIS).set("current_dialogue", dialogue);
        table(GOOGLE).set("google-search-creds", credentials);
        table(PERMISSIONS).set("hash_db", true);

        await importer.importBrowserLocalData();

        expect([...table(INLAY).keys()]).toEqual(["pic"]);
        expect([...table(PLUGIN)]).toEqual([["safe_plugin_k", "v"]]);
        expect(table(IRIS).get("current_dialogue")).toEqual(dialogue);
        expect(table(GOOGLE).get("google-search-creds")).toEqual(credentials);
        expect(fake.get("inlays", "pic")).toBeNull();
        expect(fake.data("pluginStorage", "main")).toEqual({});
        expect(fake.data("ui", "main").irisDialogue).toBeUndefined();
        expect(fake.data("secrets", "main").googleSearchCredentials).toBeUndefined();
        expect(table(PERMISSIONS).get("hash_db")).toBe(true);
        expect(fake.get("pluginPermissions", "main")).toBeNull();

        // Loading a RisuAI backup replaces every record, gives a new epoch, and reloads the page.
        fake.records.clear();
        fake.restore("imported-epoch");
        fake.set("characters", "c", { chaId: "c", name: "C", type: "character" });
        await boot();
        await importer.importBrowserLocalData();

        expect(fake.data<InlayResource>("inlays", "pic")!.name).toBe("p.png");
        expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage).toEqual({ k: "v" });
        expect(fake.data("ui", "main").irisDialogue).toEqual(dialogue);
        expect(fake.data("secrets", "main").googleSearchCredentials).toEqual(credentials);
        expect(permissions.hasPermissionGrant("hash_db")).toBe(true);
        for (const name of [INLAY, PLUGIN, IRIS, GOOGLE, PERMISSIONS]) {
            expect([name, table(name).size]).toEqual([name, 0]);
        }
    });
});

describe("entries that differ from the server's copy", () => {
    const localDialogue = [{ speaker: "You", text: "asked on the phone" }];
    const localCredentials = { apiKey: "phone-key-0123456789", searchEngineId: "phone-engine" };

    beforeEach(async () => {
        fake.set("pluginStorage", "main", { _safeLocalPluginStorage: { k: "server", same: { a: 1, b: [2] } } });
        fake.set("ui", "main", {
            ...fake.data<Record<string, unknown>>("ui", "main")!,
            irisDialogue: [{ speaker: "You", text: "asked on the desktop" }],
        });
        fake.set("secrets", "main", {
            ...fake.data<Record<string, unknown>>("secrets", "main")!,
            googleSearchCredentials: { apiKey: "desktop-key-0123456789", searchEngineId: "desktop-engine" },
        });
        await boot();
        alerts.normalWait.mockClear();
    });

    it("stay in this browser, are named to the user once and are left alone by later boots", async () => {
        table(PLUGIN).set("safe_plugin_k", "phone");
        table(PLUGIN).set("safe_plugin_same", { b: [2], a: 1 });
        table(IRIS).set("current_dialogue", localDialogue);
        table(GOOGLE).set("google-search-creds", localCredentials);

        await importer.importBrowserLocalData();

        expect([...table(PLUGIN)]).toEqual([["safe_plugin_k", "phone"]]);
        expect(table(IRIS).get("current_dialogue")).toEqual(localDialogue);
        expect(table(GOOGLE).get("google-search-creds")).toEqual(localCredentials);
        expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage.k).toBe("server");
        expect(alerts.normalWait).toHaveBeenCalledTimes(1);
        expect(alerts.normalWait).toHaveBeenCalledWith("kept: plugin k+0\niris\ngoogle");

        // The plugin deletes its value on the server. The older copy here must not bring it back.
        fake.set("pluginStorage", "main", { _safeLocalPluginStorage: {} });
        await boot();
        await importer.importBrowserLocalData();
        expect(fake.data("pluginStorage", "main")._safeLocalPluginStorage).toEqual({});
        expect(table(PLUGIN).get("safe_plugin_k")).toBe("phone");
        expect(alerts.normalWait).toHaveBeenCalledTimes(1);
    });

    it("are named again on the next boot when the page closed before the user saw the notice", async () => {
        table(PLUGIN).set("safe_plugin_k", "phone");
        alerts.normalWait.mockReturnValueOnce(new Promise<undefined>(() => {}));
        await importer.importBrowserLocalData();
        await boot();
        await importer.importBrowserLocalData();
        expect(alerts.normalWait).toHaveBeenCalledTimes(2);
        expect(table(PLUGIN).get("safe_plugin_k")).toBe("phone");
    });

    it("does not count a Google key as different when its engine and its last characters match", async () => {
        table(GOOGLE).set("google-search-creds", {
            apiKey: "desktop-key-0123456789",
            searchEngineId: "desktop-engine",
        });
        await importer.importBrowserLocalData();
        expect(table(GOOGLE).size).toBe(0);
        expect(alerts.normalWait).not.toHaveBeenCalled();
    });
});

describe("the run as a whole", () => {
    it("continues after a failed step, drops the old caches, and stops on a restore", async () => {
        table(INLAY).set("broken", { name: "b.png", ext: "png", type: "image", data: new Blob(["b"]) });
        table(GOOGLE).set("google-search-creds", { apiKey: "k", searchEngineId: "e" });
        fake.failNext = { status: 500, times: 1, match: (path) => path.includes("/api/resources/inlays/") };
        await importer.importBrowserLocalData();
        expect(fake.data("secrets", "main").googleSearchCredentials).toEqual({ apiKey: "k", searchEngineId: "e" });
        expect(table(INLAY).has("broken")).toBe(true);
        expect(localStorage.getItem("risuauth")).toBeNull();
        expect(forage.has("dropped:risuSaveCache")).toBe(true);

        table(IRIS).set("current_dialogue", [{ speaker: "a", text: "b" }]);
        fake.restore("restored-epoch");
        await expect(importer.importBrowserLocalData()).rejects.toBeInstanceOf(client.ResourceEpochMismatchError);
        expect(table(INLAY).has("broken")).toBe(true);
        expect(table(IRIS).size).toBe(1);
        expect(alerts.terminal).toHaveBeenCalledWith("restored");
    });
});

it.each([
    {
        step: "plugin storage",
        database: PLUGIN,
        key: "safe_plugin_legacy",
        value: { enabled: true },
    },
    {
        step: "Iris dialogue",
        database: IRIS,
        key: "current_dialogue",
        value: [{ speaker: "Iris", text: "hello" }],
    },
])("ends the $step import wait after 30 seconds of failed saves and keeps the browser copy", async (entry) => {
    const { step, database, key, value } = entry;
    table(database).set(key, value);
    fake.failNext = { status: 503, times: 50, match: (path) => path === "/api/resources/batch" };

    const finished = vi.fn();
    const run = importer.importBrowserLocalData().then(finished);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.requests.filter(({ path }) => path === "/api/resources/batch").length).toBeGreaterThan(1);
    expect(finished).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledOnce();
    await run;
    expect(console.error).toHaveBeenCalledWith(
        `[Import] Moving ${step} to the server failed; it stays in this browser.`,
        expect.any(Error),
    );
    expect(table(database).get(key)).toEqual(value);
});

it.each([
    {
        kind: "pluginStorage",
        database: PLUGIN,
        key: "safe_plugin_legacy",
        value: { enabled: true },
        saved: { _safeLocalPluginStorage: { legacy: { enabled: true } } },
    },
    {
        kind: "ui",
        database: IRIS,
        key: "current_dialogue",
        value: [{ speaker: "Iris", text: "hello" }],
        saved: { irisDialogue: [{ speaker: "Iris", text: "hello" }] },
    },
])(
    "keeps the browser copy after 30 seconds without $kind verification",
    async ({ kind, database, key, value, saved }) => {
        table(database).set(key, value);
        const fetch = fake.fetch;
        const heldVerification = vi.fn(() => new Promise<Response>(() => {}));
        vi.spyOn(fake, "fetch").mockImplementation((path, init) =>
            path === `/api/resources/${kind}/main` && (init?.method ?? "GET") === "GET"
                ? heldVerification()
                : fetch(path, init),
        );

        const finished = vi.fn();
        const rejected = vi.fn();
        void importer.importBrowserLocalData().then(finished, rejected);
        await vi.advanceTimersByTimeAsync(0);
        expect(heldVerification).toHaveBeenCalledTimes(1);
        expect(fake.data(kind, "main")).toMatchObject(saved);

        await vi.advanceTimersByTimeAsync(29_999);
        expect(finished).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(finished).toHaveBeenCalledTimes(1);
        expect(rejected).not.toHaveBeenCalled();
        expect(table(database).get(key)).toEqual(value);
    },
);

describe("the Bergamot model store", () => {
    type Request = { onerror: ((event: Event) => void) | null; onsuccess: unknown; onblocked: unknown };
    const request = (): Request => ({ onerror: null, onsuccess: null, onblocked: null });

    it("asks IndexedDB to delete `firefox-translations-models` without waiting for the request, and swallows its error event", async () => {
        // The request never completes (another tab holds the database open): the import still ends.
        const pending = request();
        const deleteDatabase = vi.fn(() => pending);
        vi.stubGlobal("indexedDB", { deleteDatabase });
        await importer.importBrowserLocalData();
        expect(deleteDatabase).toHaveBeenCalledTimes(1);
        expect(deleteDatabase).toHaveBeenCalledWith("firefox-translations-models");
        // The old caches of the same block were dropped before it.
        expect(localStorage.getItem("risuauth")).toBeNull();
        expect(forage.has("dropped:risuSaveCache")).toBe(true);
        // A later error event is handled: its default (an uncaught error report) is prevented.
        const preventDefault = vi.fn();
        expect(pending.onerror).toBeTypeOf("function");
        pending.onerror!({ preventDefault } as unknown as Event);
        expect(preventDefault).toHaveBeenCalledTimes(1);
    });

    it("ends the import when IndexedDB is missing, or when the delete throws", async () => {
        // happy-dom has no IndexedDB: the plain run is the missing-global case.
        expect(typeof indexedDB).toBe("undefined");
        await expect(importer.importBrowserLocalData()).resolves.toBeUndefined();

        const deleteDatabase = vi.fn(() => {
            throw new DOMException("denied", "SecurityError");
        });
        vi.stubGlobal("indexedDB", { deleteDatabase });
        await expect(importer.importBrowserLocalData()).resolves.toBeUndefined();
        expect(deleteDatabase).toHaveBeenCalledWith("firefox-translations-models");

        // A global whose access itself throws (a sandboxed frame) is a throw inside the guard too.
        Object.defineProperty(globalThis, "indexedDB", {
            configurable: true,
            get() {
                throw new DOMException("denied", "SecurityError");
            },
        });
        try {
            await expect(importer.importBrowserLocalData()).resolves.toBeUndefined();
        } finally {
            delete (globalThis as { indexedDB?: unknown }).indexedDB;
        }
    });
});

describe("sameLocalValue", () => {
    it("compares Blobs by type and bytes and objects structurally", async () => {
        const { sameLocalValue } = importer;
        expect(await sameLocalValue(new Blob(["a"], { type: "x" }), new Blob(["a"], { type: "x" }))).toBe(true);
        expect(await sameLocalValue(new Blob(["a"], { type: "x" }), new Blob(["a"], { type: "y" }))).toBe(false);
        expect(await sameLocalValue(new Blob(["a"]), new Blob(["b"]))).toBe(false);
        expect(await sameLocalValue(new Blob(["a"]), "a")).toBe(false);
        expect(await sameLocalValue({ data: new Blob(["a"]), n: 1 }, { n: 1, data: new Blob(["a"]) })).toBe(true);
        expect(await sameLocalValue({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
        expect(await sameLocalValue({ a: [1] }, { a: [1], b: 2 })).toBe(false);
        expect(await sameLocalValue([1], { 0: 1 })).toBe(false);
        expect(await sameLocalValue(NaN, NaN)).toBe(true);
        expect(await sameLocalValue(null, undefined)).toBe(false);
    });
});
