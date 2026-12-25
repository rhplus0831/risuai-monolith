import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { RisuPlugin } from "./plugins.svelte";

type Api = Record<string, (...args: any[]) => any>;
const harness = vi.hoisted(() => ({
    transpilerLoaded: vi.fn(),
    hosts: [] as any[],
    mcps: [] as string[],
    fetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
}));
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: harness.fetch }),
);
vi.mock("./apiV3/transpiler", async (importOriginal) => {
    harness.transpilerLoaded();
    return importOriginal<typeof import("./apiV3/transpiler")>();
});
vi.mock("./apiV3/factory", () => ({
    SandboxHost: class {
        startup = Promise.resolve("ready");
        result: unknown;
        terminate = vi.fn();
        constructor(readonly api: Api) {
            harness.hosts.push(this);
        }
        run(_iframe: unknown, script: string) {
            this.result = new Function("risuai", script)(this.api);
        }
    },
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: vi.fn(async () => true),
    }),
);
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async () => "hash"),
    risuChatParser: (s: string) => s,
    risuChatParserScoped: (s: string) => s,
    risuUnescape: (s: string) => s,
}));
vi.mock("src/ts/process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: () => [],
    getModuleMcps: () => [...harness.mcps],
}));
vi.mock("./apiV3/permissionStore", async () =>
    (await import("./apiV3/tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: () => true,
        getLastGrantTime: () => Date.now(),
        recordPermissionGrants: vi.fn(),
    }),
);

import { importPlugin, loadPlugins } from "./plugins.svelte";
import { SandboxHost } from "./apiV3/factory";
import { customV3ProviderMetaStore } from "./apiV3/providerMeta";
import {
    createPluginInstanceRecord,
    disposeChatInstance,
    executePluginV3,
    getV3PluginInstance,
    loadV3Plugins,
    makeRisuaiAPIV3,
    runInstanceUnloadCallbacks,
    startChatInstance,
    type PluginInstanceRecord,
} from "./apiV3/v3.svelte";
import {
    createPluginHookSets,
    customProviderStore,
    dropJobHookBindings,
    jobHooks,
    pluginHooks,
    setJobHookBindings,
} from "./pluginHooks";
import { getModelInfo, getModelList, LLMTokenizer, LLMFlags } from "src/ts/model/modellist";
import {
    additionalSettingsMenu,
    additionalFloatingActionButtons,
    additionalHamburgerMenu,
    additionalChatMenu,
    bodyIntercepterStore,
    chatPanelStore,
} from "src/ts/stores.svelte";
import { alertConfirm } from "src/ts/alert";
import * as permissionStore from "./apiV3/permissionStore";
import { getTTSPreprocessors, getTTSPostprocessors } from "src/ts/process/ttsHooks";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import { registeredHooks } from "src/ts/network/jobChannel";
import { registeredCustomPluginMCPs } from "src/ts/process/mcp/pluginmcp";
import { callTool, getTools, initializeMCPs, MCPs, callOnlyMCPs } from "src/ts/process/mcp/mcp";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";

const plugin = (name: string, version = "old", enabled = true): RisuPlugin => ({
    name,
    script: `return ${JSON.stringify(version)}`,
    version: "3.0",
    enabled,
    arguments: {},
    realArg: {},
    customLink: [],
    argMeta: {},
});
const host = (name: string) => getV3PluginInstance(name)!.host as unknown as (typeof harness.hosts)[number];
const providerPlugin = (name: string): RisuPlugin => ({
    ...plugin(name),
    script: `risuai.addProvider(${JSON.stringify(name)}, async () => ({ success: true, content: "reply" }));`,
});
const expectProviders = (names: string[]) => {
    const ids = names.map((name) => `pluginmodel:::${name}`).sort();
    expect(get(customProviderStore).slice().sort()).toEqual([...names].sort());
    expect(customV3ProviderMetaStore.map((model) => model.id).sort()).toEqual(ids);
    expect(
        getModelList({ groupedByProvider: true })
            .filter((group) => group.providerName === "Plugins")
            .flatMap((group) => group.models.map((model) => model.id))
            .sort(),
    ).toEqual(ids);
    expect([...pluginHooks.providers.keys()].sort()).toEqual([...names].sort());
    expect([...pluginHooks.providerOptions.keys()].sort()).toEqual([...names].sort());
};
const metadata = { identifier: "plugin:reload", name: "reload", version: "1", description: "reload" };
const tools = [{ name: "version", description: "version", inputSchema: { type: "object" } }];
const register = (api: Api, value: string) =>
    api.registerMCP(
        metadata,
        async () => tools,
        async () => [{ type: "text", text: value }],
    );
const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
        resolve = r;
    });
    return { promise, resolve };
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    installFlatDatabase({ characters: [], plugins: [], modules: [], enabledModules: [] });
    harness.hosts.length = 0;
    harness.mcps = [];
    harness.fetch.mockReset();
});
afterEach(async () => {
    try {
        await loadV3Plugins([]);
        // The MCP owner can install its successor during unload, after the first snapshot.
        await loadV3Plugins([]);
        await initializeMCPs();
    } finally {
        document.querySelectorAll("iframe").forEach((frame) => frame.remove());
        harness.hosts.length = 0;
        vi.restoreAllMocks();
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});

it("stores a disabled TypeScript update as source and transpiles it when enabled", async () => {
    settings.plugins = [
        {
            ...plugin("typed", "original", false),
            scriptLanguage: "typescript",
        },
    ];
    const source = '//@name typed\n//@api 3.0\n//@version 2.0.0\nconst version: string = "updated";\nreturn version;';
    const saved = await importPlugin(source, {
        isUpdate: true,
        originalPluginName: "typed",
        isTypescript: true,
        skipPermissionReview: true,
    });
    expect(saved).toBe(true);
    expect(settings.plugins[0]).toMatchObject({
        script: source,
        scriptLanguage: "typescript",
        enabled: false,
        versionOfPlugin: "2.0.0",
    });
    expect(harness.transpilerLoaded).not.toHaveBeenCalled();
    expect(harness.hosts).toHaveLength(0);

    settings.plugins[0].enabled = true;
    await loadPlugins();
    expect(harness.transpilerLoaded).toHaveBeenCalledTimes(1);
    expect(host("typed").result).toBe("updated");
    expect(settings.plugins[0].script).toBe(source);
});

describe("chat instance registrations", () => {
    const ref = { chaId: "c", chatId: "chat" };
    beforeEach(() => {
        installFlatDatabaseWithChats({
            characters: [{ chaId: ref.chaId, name: "C", type: "character", chats: [{ id: ref.chatId, message: [] }] }],
            plugins: [],
            modules: [],
            enabledModules: [],
        });
    });

    it("terminates a chat guest before its main guest and before the replacement starts", async () => {
        const name = "with-chat";
        settings.plugins = [plugin(name)];
        await loadPlugins();
        const main = host(name);
        await startChatInstance(getV3PluginInstance(name)!, ref).start;
        const chat = harness.hosts[1];
        const entered = deferred();
        const release = deferred();
        chat.api.onUnload(() => {
            entered.resolve();
            return release.promise;
        });
        const startReplacement = vi.spyOn(SandboxHost.prototype, "run");
        settings.plugins = [plugin(name, "replacement")];
        const reload = loadPlugins();
        await entered.promise;
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(chat.terminate).not.toHaveBeenCalled();
            expect(main.terminate).not.toHaveBeenCalled();
            expect(startReplacement).not.toHaveBeenCalled();
        } finally {
            release.resolve();
            await reload;
        }
        expect(chat.terminate).toHaveBeenCalledOnce();
        expect(main.terminate).toHaveBeenCalledOnce();
        expect(startReplacement).toHaveBeenCalledOnce();
        expect(chat.terminate).toHaveBeenCalledBefore(main.terminate);
        expect(chat.terminate).toHaveBeenCalledBefore(startReplacement);
        expect(host(name).result).toBe("replacement");
    });

    it("leaves the main registrations working through chat registration, removal and disposal", async () => {
        const name = "shared-registrations";
        const entry = { ...plugin(name), allowedIPC: [name] };
        settings.plugins = [entry];
        await executePluginV3(entry);
        const main = host(name).api;
        const instance = startChatInstance(getV3PluginInstance(name)!, ref);
        const chat = harness.hosts.at(-1).api;
        const mainCallback = vi.fn(() => "main");
        const chatCallback = vi.fn(() => "chat");

        async function registerParts(api: Api, label: string, callback: typeof mainCallback) {
            expect(api.registerSetting(label, callback, "", "none", "setting")).toEqual({ id: "setting" });
            expect(api.registerButton({ name: label, icon: "", iconType: "none", id: "button" }, callback)).toEqual({
                id: "button",
            });
            expect(api.setChatPanel(`<p>${label}</p>`, { id: "panel" })).toEqual({ id: "panel" });
            await register(api, label);
            await api.addTTSPreprocessor(() => ({ text: label }));
            await api.addTTSPostprocessor(() => ({ mimeType: `audio/${label}` }));
            api.addProvider(label, async () => ({ success: true, content: label }));
            api.addPluginChannelListener("shared", callback);
            return api.registerBodyIntercepter(callback);
        }
        async function expectMainRegistrations() {
            expect(additionalSettingsMenu.map((menu) => menu.callback())).toEqual(["main"]);
            expect(additionalFloatingActionButtons.map((button) => button.callback())).toEqual(["main"]);
            expect(chatPanelStore.map((panel) => panel.html)).toEqual(["<p>main</p>"]);
            expect(await registeredCustomPluginMCPs.get(metadata.identifier)?.callTool("version", {})).toEqual([
                { type: "text", text: "main" },
            ]);
            expect(await Promise.all(bodyIntercepterStore.map((item) => item.callback({}, "model")))).toEqual(["main"]);
            const tts = { ttsMode: "custom", characterId: "c" };
            expect(
                await Promise.all(getTTSPreprocessors().map((process) => process({ ...tts, text: "sample" }))),
            ).toEqual([{ text: "main" }]);
            expect(
                await Promise.all(
                    getTTSPostprocessors().map((process) =>
                        process({ ...tts, audio: new ArrayBuffer(0), mimeType: "audio/wav" }),
                    ),
                ),
            ).toEqual([{ mimeType: "audio/main" }]);
            expect([...pluginHooks.providers.keys()]).toEqual(["main"]);
            mainCallback.mockClear();
            main.postPluginChannelMessage(name, "shared", "message");
            expect(mainCallback).toHaveBeenCalledExactlyOnceWith("message", { sender: name, channel: "shared" });
            expect(chatCallback).not.toHaveBeenCalled();
        }
        try {
            const interceptor = await registerParts(main, "main", mainCallback);
            expect(await registerParts(chat, "chat", chatCallback)).toEqual({ id: expect.any(String) });
            await expectMainRegistrations();
            for (const id of ["setting", "button", "panel"]) chat.unregisterUIPart(id);
            chat.setChatPanel(null, { id: "panel" });
            await chat.unregisterMCP(metadata.identifier);
            chat.unregisterBodyIntercepter(interceptor.id);
            await expectMainRegistrations();
        } finally {
            await disposeChatInstance(instance);
        }
        await expectMainRegistrations();
    });

    it("keeps the chat's three hook kinds private and disposes only its callbacks", async () => {
        const entry = {
            ...plugin("private-hooks"),
            script: `
                risuai.addRisuScriptHandler("output", text => text + " edit");
                return Promise.all([
                    risuai.addRisuReplacer("afterRequest", text => text + " replacement"),
                    risuai.addRisuChatListener("output", event => event.chat.id)
                ]);
            `,
        };
        await executePluginV3(entry);
        const main = host(entry.name);
        await main.result;
        const mainUnload = vi.fn();
        main.api.onUnload(mainUnload);
        const instance = startChatInstance(getV3PluginInstance(entry.name)!, ref);
        const chat = harness.hosts.at(-1);
        const chatUnload = vi.fn();
        try {
            await chat.result;
            chat.api.onUnload(chatUnload);
            for (const kind of ["editoutput", "replacerafterRequest", "chatOutput"] as const) {
                const [mainHook] = pluginHooks[kind];
                const [chatHook] = instance.record.hooks[kind];
                expect(pluginHooks[kind].size, kind).toBe(1);
                expect(instance.record.hooks[kind].size, kind).toBe(1);
                expect(chatHook).not.toBe(mainHook);
            }
            expect(await main.api.requestPluginPermission("fetchLogs")).toBe(true);
            vi.spyOn(permissionStore, "hasPermissionGrant").mockReturnValue(false);
            vi.mocked(alertConfirm).mockClear();
        } finally {
            await disposeChatInstance(instance);
        }
        expect(chatUnload).toHaveBeenCalledTimes(1);
        expect(mainUnload).not.toHaveBeenCalled();
        expect(main.terminate).not.toHaveBeenCalled();
        for (const kind of ["editoutput", "replacerafterRequest", "chatOutput"] as const) {
            expect(instance.record.hooks[kind].size, kind).toBe(0);
            expect(pluginHooks[kind].size, kind).toBe(1);
        }
        expect(await main.api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(alertConfirm).not.toHaveBeenCalled();
        await loadV3Plugins([]);
        expect(mainUnload).toHaveBeenCalledTimes(1);
    });
});

describe("plugin reload lifecycle", () => {
    it("finishes disabling a plugin and restarts its peer despite invalid and throwing unload callbacks", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        settings.plugins = [{ ...plugin("retired"), script: "risuai.onUnload(undefined)" }, plugin("keeper")];
        await loadPlugins();
        const old = host("retired");
        const peer = host("keeper");
        const cleanup = vi.fn();
        old.api.onUnload(() => {
            throw new Error("cleanup failed");
        });
        old.api.onUnload(cleanup);
        await old.api.addRisuReplacer("beforeRequest", vi.fn());
        await old.api.registerBodyIntercepter(vi.fn());
        old.api.registerSetting("Settings", vi.fn());
        expect(pluginHooks.replacerbeforeRequest.size).toBe(1);
        expect(bodyIntercepterStore).toHaveLength(1);
        expect(additionalSettingsMenu).toHaveLength(1);

        settings.plugins[0].enabled = false;
        try {
            await loadPlugins();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("onUnload"));
            expect(error).toHaveBeenCalledWith(expect.stringContaining("unload"), expect.any(Error));
            expect(cleanup).toHaveBeenCalledOnce();
            expect(old.terminate).toHaveBeenCalledOnce();
            expect(getV3PluginInstance("retired")).toBeUndefined();
            expect(pluginHooks.replacerbeforeRequest.size).toBe(0);
            expect(bodyIntercepterStore).toHaveLength(0);
            expect(additionalSettingsMenu).toHaveLength(0);
            expect(peer.terminate).toHaveBeenCalledOnce();
            expect(host("keeper")).not.toBe(peer);
        } finally {
            if (!old.terminate.mock.calls.length) old.terminate();
        }
    });

    it("terminates a guest and finishes reload at the cleanup deadline after an unload callback rejects", async () => {
        const name = "rejecting-cleanup";
        settings.plugins = [plugin(name)];
        await loadPlugins();
        const old = host(name);
        const unload = vi.fn(async () => {
            throw new Error("unload refused");
        });
        old.api.onUnload(unload);
        settings.plugins = [plugin(name, "replacement")];
        const finished = vi.fn();
        void loadPlugins().then(() => finished("applied"), finished);
        try {
            await vi.advanceTimersByTimeAsync(999);
            expect(unload).toHaveBeenCalledOnce();
            expect(old.terminate).not.toHaveBeenCalled();
            expect(finished).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(finished).toHaveBeenCalledExactlyOnceWith("applied");
            expect(old.terminate).toHaveBeenCalledOnce();
            expect(host(name).result).toBe("replacement");
        } finally {
            if (!old.terminate.mock.calls.length) old.terminate();
        }
    });

    it("unloads one instance while the hooks and setting of its same-name sibling still work", async () => {
        const entry = plugin("same-name");
        const main = createPluginInstanceRecord();
        const privateHooks = createPluginHookSets();
        const sibling = createPluginInstanceRecord(privateHooks);
        const calls: string[] = [];
        async function registerInstance(record: PluginInstanceRecord, label: string) {
            const api: Api = makeRisuaiAPIV3(document.createElement("iframe"), entry, entry, record);
            await api.addRisuScriptHandler("output", () => label + " script");
            await api.addRisuReplacer("afterRequest", () => label + " replacer");
            await api.addRisuChatListener("output", () => calls.push(label + " listener"));
            api.registerSetting(label, () => calls.push(label + " setting"));
            api.onUnload(() => calls.push(label + " unload"));
        }
        async function callHooks() {
            for (const script of jobHooks("editoutput", "bound")) calls.push(await script("text"));
            for (const replacer of jobHooks("replacerafterRequest", "bound"))
                calls.push(await replacer("text", "model"));
            for (const listener of jobHooks("chatOutput", "bound"))
                await listener({ char: {}, chat: {}, characterIndex: 0, chatIndex: 0, messageIndex: 0 });
        }

        try {
            await registerInstance(main, "main");
            await registerInstance(sibling, "private");
            setJobHookBindings("bound", new Map([[main.contextOwner, { hooks: privateHooks, alive: () => true }]]));
            await callHooks();
            expect(calls.splice(0)).toEqual(["private script", "private replacer", "private listener"]);

            await runInstanceUnloadCallbacks(sibling);
            expect(additionalSettingsMenu.map((menu) => menu.name)).toEqual(["main"]);
            additionalSettingsMenu[0].callback();
            await callHooks();
            expect(calls.splice(0)).toEqual([
                "private unload",
                "main setting",
                "main script",
                "main replacer",
                "main listener",
            ]);
        } finally {
            dropJobHookBindings("bound");
            await runInstanceUnloadCallbacks(sibling);
            await runInstanceUnloadCallbacks(main);
        }
        expect(calls).toEqual(["main unload"]);
        expect(additionalSettingsMenu).toHaveLength(0);
    });

    it("refuses every hook and UI registration throughout unload and on the replaced instance, while the replacement accepts them", async () => {
        const name = "fenced-instance";
        const entry = { ...plugin(name), allowedIPC: [name] };
        settings.plugins = [entry];
        await executePluginV3(entry);
        const old = host(name);
        const late = vi.fn<(...args: any[]) => any>(() => []);
        const fresh = vi.fn<(...args: any[]) => any>(() => []);
        const storageRegistration = vi.spyOn(resourceSync, "onPluginStorageDiscarded");
        const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
        const menus = [
            additionalSettingsMenu,
            additionalFloatingActionButtons,
            additionalHamburgerMenu,
            additionalChatMenu,
            chatPanelStore,
        ];
        async function registerAll(api: Api, callback: typeof late) {
            api.addProvider(name, callback);
            for (const mode of ["input", "output", "process", "display"])
                await api.addRisuScriptHandler(mode, callback);
            await api.addRisuReplacer("beforeRequest", callback);
            await api.addRisuReplacer("afterRequest", callback);
            await api.addRisuChatListener("output", callback);
            await api.addTTSPreprocessor(callback);
            await api.addTTSPostprocessor(callback);
            await api.registerBodyIntercepter(callback);
            api.registerMCP(metadata, async () => tools, callback);
            api.addPluginChannelListener("events", callback);
            api.onStorageDiscarded(callback);
            api.onUnload(callback);
            api.registerSetting("Setting", callback);
            for (const location of ["action", "chat", "hamburger"])
                api.registerButton({ name: "Button", icon: "", iconType: "none", location }, callback);
            api.setChatPanel("<p>panel</p>");
            return api.createMutationObserver(callback);
        }
        const expectEmpty = () => {
            expectProviders([]);
            for (const key of [
                "editinput",
                "editoutput",
                "editprocess",
                "editdisplay",
                "replacerbeforeRequest",
                "replacerafterRequest",
                "chatOutput",
            ] as const)
                expect.soft(pluginHooks[key].size, key).toBe(0);
            expect.soft(getTTSPreprocessors()).toEqual([]);
            expect.soft(getTTSPostprocessors()).toEqual([]);
            expect.soft(bodyIntercepterStore).toEqual([]);
            for (const menu of menus) expect.soft(menu).toEqual([]);
            expect.soft(registeredCustomPluginMCPs.has(metadata.identifier)).toBe(false);
            expect.soft(storageRegistration).not.toHaveBeenCalled();
            old.api.postPluginChannelMessage(name, "events", "after unload");
            expect.soft(late).not.toHaveBeenCalled();
        };
        const entered = deferred();
        const hold = deferred();
        let duringUnload!: Promise<unknown>;
        old.api.onUnload(() => {
            duringUnload = registerAll(old.api, late);
            entered.resolve();
            return duringUnload.then(() => hold.promise);
        });
        const reloading = loadV3Plugins([entry]);
        try {
            await entered.promise;
            expect(await duringUnload).toBeUndefined();
            expect(old.terminate).not.toHaveBeenCalled();
            expectEmpty();
            // The sandbox stays alive for the entire one-second cleanup allowance.
            await vi.advanceTimersByTimeAsync(999);
            expect(await registerAll(old.api, late)).toBeUndefined();
            expectEmpty();
            await vi.advanceTimersByTimeAsync(1);
            await reloading;
            expect(old.terminate).toHaveBeenCalledTimes(1);
            expect(host(name)).not.toBe(old);
            expect(await registerAll(old.api, late)).toBeUndefined();
            expectEmpty();
            const observer = await registerAll(host(name).api, fresh);
            expect(observer).toBeDefined();
            expectProviders([name]);
            expect(pluginHooks.editinput.size).toBe(1);
            expect(pluginHooks.replacerbeforeRequest.size).toBe(1);
            expect(pluginHooks.chatOutput.size).toBe(1);
            const speech = [getTTSPreprocessors(), getTTSPostprocessors()];
            expect(speech.map((hooks) => hooks.length)).toEqual([1, 1]);
            for (const [hook] of speech) (hook as (context: unknown) => unknown)({});
            expect(fresh).toHaveBeenCalledTimes(2);
            fresh.mockClear();
            expect(bodyIntercepterStore).toHaveLength(1);
            for (const menu of menus) expect(menu).toHaveLength(1);
            expect(storageRegistration).toHaveBeenCalledTimes(1);
            expect(registeredCustomPluginMCPs.has(metadata.identifier)).toBe(true);
            host(name).api.postPluginChannelMessage(name, "events", "new instance");
            expect(fresh).toHaveBeenCalledTimes(1);
            expect(warnings.mock.calls.some(([message]) => String(message).includes("Refused"))).toBe(true);
            await loadV3Plugins([]);
            expect(late).not.toHaveBeenCalled();
            expect(fresh).toHaveBeenCalledTimes(2); // IPC, then the replacement's own unload.
        } finally {
            hold.resolve();
            await reloading;
        }
    });

    it("rejects a failed sandbox start, terminates its host and removes its hook, instance and iframe", async () => {
        const entry = plugin("failed-start");
        const error = new Error("sandbox start failed");
        let iframe!: HTMLIFrameElement;
        vi.spyOn(SandboxHost.prototype, "run").mockImplementation((frame) => {
            iframe = frame as HTMLIFrameElement;
            expect(document.body.contains(iframe)).toBe(true);
            const { api } = harness.hosts[0];
            void api.addRisuScriptHandler("output", (text: string) => text);
            api.registerSetting("failed-start", () => {});
            expect(additionalSettingsMenu).toHaveLength(1);
            throw error;
        });

        try {
            await expect(executePluginV3(entry)).rejects.toBe(error);
            expect.soft(pluginHooks.editoutput.size).toBe(0);
            expect.soft(additionalSettingsMenu).toHaveLength(0);
            expect.soft(getV3PluginInstance(entry.name)).toBeUndefined();
            expect.soft(document.body.contains(iframe)).toBe(false);
            expect.soft(harness.hosts[0].terminate).toHaveBeenCalledTimes(1);
        } finally {
            await loadV3Plugins([]);
        }
    });

    it("removes disabled and deleted providers, including registrations made during unload", async () => {
        const disabled = providerPlugin("disabled-provider");
        const removed = providerPlugin("removed-provider");
        settings.plugins = [disabled, removed, providerPlugin("keeper-provider")];
        await loadPlugins();
        expectProviders([disabled.name, removed.name, "keeper-provider"]);

        const old = host(removed.name);
        const duringUnload = vi.fn(() => {
            expect(old.terminate).not.toHaveBeenCalled();
            old.api.addProvider("unloading-provider", async () => ({ success: true, content: "too late" }));
        });
        old.api.onUnload(duringUnload);
        settings.plugins = [{ ...disabled, enabled: false }, providerPlugin("keeper-provider")];
        await loadPlugins();

        expect(duringUnload).toHaveBeenCalledTimes(1);
        expect(old.terminate).toHaveBeenCalledTimes(1);
        expectProviders(["keeper-provider"]);
    });

    it("lists a startup provider exactly once after two reloads", async () => {
        settings.plugins = [providerPlugin("repeat-provider")];
        await loadPlugins();
        expectProviders(["repeat-provider"]);
        for (let reload = 0; reload < 2; reload++) {
            const old = host("repeat-provider");
            await loadPlugins();
            expect(old.terminate).toHaveBeenCalledTimes(1);
            expect(host("repeat-provider")).not.toBe(old);
            expectProviders(["repeat-provider"]);
        }
    });

    it("replaces a duplicate provider's options and model metadata", async () => {
        settings.plugins = [providerPlugin("duplicate-provider")];
        await loadPlugins();
        const latestModel = {
            name: "Latest model",
            shortName: "Latest",
            fullName: "Latest model version",
            internalID: "latest-backend",
            flags: [],
            parameters: ["temperature"],
            tokenizer: LLMTokenizer.Unknown,
        };
        const latestOptions = { tokenizer: "latest-tokenizer", model: latestModel };
        host("duplicate-provider").api.addProvider(
            "duplicate-provider",
            async () => ({ success: true, content: "latest reply" }),
            latestOptions,
        );

        expectProviders(["duplicate-provider"]);
        expect(pluginHooks.providerOptions.get("duplicate-provider")).toEqual(latestOptions);
        expect(customV3ProviderMetaStore).toEqual([
            expect.objectContaining({ id: "pluginmodel:::duplicate-provider", ...latestModel }),
        ]);
        expect(getModelInfo("pluginmodel:::duplicate-provider")).toMatchObject(latestModel);
    });

    it("rejects invalid new descriptors atomically while valid partial options default and reach job creation", async () => {
        await executePluginV3(plugin("descriptor-owner"));
        const api = host("descriptor-owner").api;
        const callback = vi
            .fn<NonNullable<ReturnType<typeof pluginHooks.providers.get>>>()
            .mockResolvedValue({ success: true, content: "invalid" });
        for (const model of [
            { name: 42 },
            { internalID: {} },
            { flags: ["system"] },
            { parameters: [42] },
            { tokenizer: "unknown" },
        ]) {
            expect(() => api.addProvider("invalid", callback, { tokenizer: "custom", model })).toThrow(
                new TypeError("Invalid plugin provider model descriptor"),
            );
            expectProviders([]);
        }
        expect(callback).not.toHaveBeenCalled();
        api.addProvider("partial", callback, { model: { name: "Partial model" } });
        const descriptor = customV3ProviderMetaStore[0];
        expect(descriptor).toMatchObject({
            id: "pluginmodel:::partial",
            name: "Partial model",
            shortName: "partial",
            fullName: "partial",
            internalID: "pluginmodel:::partial",
            tokenizer: LLMTokenizer.Unknown,
        });
        expect(descriptor.flags).toEqual([LLMFlags.hasFullSystemPrompt]);
        expect(descriptor.parameters).toContain("temperature");
        const { createGenerationJob, releaseGenerationJob } = await import("src/ts/network/generationJobs");
        harness.fetch.mockResolvedValue(Response.json({ jobId: "partial-provider-job" }));
        try {
            await expect(
                createGenerationJob({
                    kind: "send",
                    context: {
                        characterId: "c",
                        chatId: "chat",
                        presetId: null,
                        modelPresetId: null,
                        personaId: null,
                        input: "hello",
                        chatRevision: "r1",
                    },
                }),
            ).resolves.toEqual({ outcome: "created", jobId: "partial-provider-job" });
            const sent = JSON.parse(String(harness.fetch.mock.calls[0][1]?.body));
            expect(sent.hooks.providers).toEqual([{ name: "partial", model: descriptor }]);
        } finally {
            releaseGenerationJob("partial-provider-job");
        }
    });

    it("rejects a provider replacement atomically and keeps its old callback and complete metadata", async () => {
        await executePluginV3(plugin("replacement-owner"));
        const api = host("replacement-owner").api;
        const original = vi
            .fn<NonNullable<ReturnType<typeof pluginHooks.providers.get>>>()
            .mockResolvedValue({ success: true, content: "original reply" });
        const rejected = vi
            .fn<NonNullable<ReturnType<typeof pluginHooks.providers.get>>>()
            .mockResolvedValue({ success: true, content: "rejected reply" });
        const options = { tokenizer: "old-tokenizer", model: { name: "Original model", parameters: ["temperature"] } };
        api.addProvider("preserved", original, options);
        const callback = pluginHooks.providers.get("preserved")!;
        const descriptor = structuredClone(customV3ProviderMetaStore[0]);
        expect(() =>
            api.addProvider("preserved", rejected, {
                tokenizer: "replacement-tokenizer",
                model: { name: "Replacement", flags: ["invalid"] },
            }),
        ).toThrow("Invalid plugin provider model descriptor");
        expectProviders(["preserved"]);
        expect(pluginHooks.providers.get("preserved")).toBe(callback);
        expect(pluginHooks.providerOptions.get("preserved")).toEqual(options);
        expect(customV3ProviderMetaStore).toEqual([descriptor]);
        expect(getModelInfo("pluginmodel:::preserved")).toMatchObject(descriptor);
        await expect(callback({} as Parameters<typeof callback>[0], new AbortController().signal)).resolves.toEqual({
            success: true,
            content: "original reply",
        });
        expect(original).toHaveBeenCalledTimes(1);
        expect(rejected).not.toHaveBeenCalled();
        expect((await registeredHooks()).providers).toEqual([{ name: "preserved", model: descriptor }]);
    });

    it("terminates every old sandbox once and executes both updated scripts", async () => {
        settings.plugins = [plugin("one"), plugin("two")];
        await loadPlugins();
        const old = [host("one"), host("two")];
        settings.plugins = [plugin("one", "new one"), plugin("two", "new two")];
        await loadPlugins();
        for (const instance of old) expect(instance.terminate).toHaveBeenCalledTimes(1);
        expect(host("one").result).toBe("new one");
        expect(host("two").result).toBe("new two");
        expect(harness.hosts.filter((h) => !h.terminate.mock.calls.length)).toHaveLength(2);
    });

    it.each(["disabled", "removed"] as const)(
        "unregisters a %s plugin's sandbox, hooks and warmed MCP client",
        async (state) => {
            settings.plugins = [plugin("keeper"), plugin("retired")];
            await loadPlugins();
            const old = host("retired");
            await old.api.addRisuScriptHandler("output", async () => "retired");
            await old.api.addRisuReplacer("beforeRequest", async () => []);
            await old.api.addRisuChatListener("output", async () => {});
            await register(old.api, "retired");
            harness.mcps = [metadata.identifier];
            expect(await getTools()).toEqual(expect.arrayContaining([expect.objectContaining({ name: "version" })]));
            expect(MCPs[metadata.identifier]).toBeDefined();
            settings.plugins = [
                plugin("keeper"),
                ...(state === "disabled" ? [plugin("retired", "disabled code", false)] : []),
            ];
            await loadPlugins();
            expect(old.terminate).toHaveBeenCalledTimes(1);
            expect(getV3PluginInstance("retired")).toBeUndefined();
            expect(registeredCustomPluginMCPs.has(metadata.identifier)).toBe(false);
            expect(MCPs[metadata.identifier]).toBeUndefined();
            expect(callOnlyMCPs[metadata.identifier]).toBeUndefined();
            expect(pluginHooks.editoutput.size).toBe(0);
            expect(pluginHooks.replacerbeforeRequest.size).toBe(0);
            expect(pluginHooks.chatOutput.size).toBe(0);
            expect(await getTools()).not.toEqual(
                expect.arrayContaining([expect.objectContaining({ name: "version" })]),
            );
        },
    );

    it("keeps a newer registration of the same MCP identifier when its old owner unloads", async () => {
        await executePluginV3(plugin("old-owner"));
        const old = host("old-owner");
        // Spawn the successor during unload: it is not in this reload's old-instance snapshot.
        old.api.onUnload(async () => {
            await executePluginV3(plugin("new-owner"));
            await register(host("new-owner").api, "new");
        });
        await register(old.api, "old");
        harness.mcps = [metadata.identifier];
        await getTools(); // Warm the dispatch registry with the old client.
        await loadV3Plugins([]);
        expect(old.terminate).toHaveBeenCalledTimes(1);
        expect(registeredCustomPluginMCPs.has(metadata.identifier)).toBe(true);
        expect(await callTool("version", {})).toEqual([{ type: "text", text: "new" }]);
    });

    it("serializes overlapping reloads and keeps each caller's captured plugin list", async () => {
        settings.plugins = [plugin("initial")];
        await loadPlugins();
        const entered = deferred(),
            release = deferred();
        host("initial").api.onUnload(() => {
            entered.resolve();
            return release.promise;
        });
        const started = vi.fn();
        // Observe each real sandbox start, including the intermediate queued list.
        const initial = host("initial");
        const run = Object.getPrototypeOf(initial).run;
        vi.spyOn(Object.getPrototypeOf(initial), "run").mockImplementation(function (this: any, ...args: any[]) {
            started(args[1]);
            return run.apply(this, args);
        });
        settings.plugins = [plugin("first", "first snapshot")];
        const first = loadPlugins();
        await entered.promise;
        settings.plugins = [plugin("second", "second snapshot")];
        const second = loadPlugins();
        settings.plugins = [plugin("unrequested")];
        try {
            // Let a non-serialized reload finish if it can; no wall-clock sleep is needed.
            await vi.advanceTimersByTimeAsync(0);
            expect(started).not.toHaveBeenCalled();
        } finally {
            release.resolve();
            await Promise.all([first, second]);
        }
        expect(started.mock.calls.map(([script]) => script)).toEqual([
            plugin("first", "first snapshot").script,
            plugin("second", "second snapshot").script,
        ]);
        expect(getV3PluginInstance("initial")).toBeUndefined();
        expect(getV3PluginInstance("first")).toBeUndefined();
        expect(getV3PluginInstance("unrequested")).toBeUndefined();
        expect(host("second").result).toBe("second snapshot");
        for (const h of harness.hosts.filter((h) => h !== host("second"))) expect(h.terminate).toHaveBeenCalledTimes(1);
    });
});
