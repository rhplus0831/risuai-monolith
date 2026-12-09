// Shared fakes and their behavior are documented in transformClientHarness.ts.
import {
    setupTransformClientTests,
    ok,
    defaultHandler,
    char,
    settledFlag,
    deferred,
    flush,
    type Handler,
} from "./transformClientHarness";
import { IDBDatabase, IDBFactory } from "fake-indexeddb";
import { setImmediate } from "node:timers";
import type { RisuPlugin } from "../../../../shared/plugins";
import type { TransformMode } from "../../../../shared/transform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = await vi.hoisted(async () => {
    const { createTransformClientMocks } = await import("./transformClientHarness");
    return createTransformClientMocks();
});
const { state } = mocks;

vi.mock("src/lang", mocks.language);
vi.mock("../../alert", mocks.alert);
vi.mock("../../network/generationJobs", mocks.generationJobs);
vi.mock("../../plugins/apiV3/pluginContext", mocks.pluginContext);
vi.mock("../../plugins/pluginHooks", mocks.pluginHooks);
vi.mock("../../globalApi.svelte", mocks.globalApi);
vi.mock("../../storage/chatStore.svelte", mocks.chatStore);
vi.mock("../../stores.svelte", mocks.stores);
vi.mock("../../storage/settingsViews.svelte", mocks.settingsViews);
vi.mock("../../storage/serverAuth", mocks.serverAuth);
vi.mock("../../storage/resourceClient", mocks.resourceClient);
vi.mock("../../storage/records.svelte", mocks.records);

const { newChat, transformPosts, continuePosts } = await setupTransformClientTests(state);

const plugin = (name = "display-plugin", script = "const suffix = 'loaded';"): RisuPlugin => ({
    name,
    script,
    version: "3.0",
    enabled: true,
    arguments: { suffix: "string", count: "int" },
    realArg: { suffix: "one", count: 2 },
    argMeta: {},
    customLink: [],
});
async function loadPluginApi() {
    const { makeRisuaiAPIV3, createPluginInstanceRecord } = await import("../../plugins/apiV3/v3.svelte");
    return (loaded: RisuPlugin) =>
        makeRisuaiAPIV3(
            document.createElement("iframe"),
            loaded,
            { name: loaded.name, script: loaded.script },
            createPluginInstanceRecord(),
        );
}
// Plugins register script handlers using names without the edit prefix.
const display = "display" as TransformMode;

describe("owned transform handler identities", () => {
    const boot = async () => {
        vi.resetModules();
        state.hooks.editdisplay.clear();
        state.hooks.editprocess.clear();
        const client = await import("../transformClient");
        return { client, api: await loadPluginApi() };
    };
    const start = (client: typeof import("../transformClient"), ref: ReturnType<typeof newChat>, mode: TransformMode) =>
        client.serverProcessScript(char(ref.chaId), "row", mode, 0, {}, client.captureTransform(0)!, "message");
    const sentId = async (
        client: typeof import("../transformClient"),
        ref: ReturnType<typeof newChat>,
        mode: TransformMode,
    ) => {
        const before = transformPosts().length;
        const result = start(client, ref, mode);
        await flush();
        await result;
        expect(transformPosts()).toHaveLength(before + 1);
        expect(state.toasts).toEqual([]);
        const id: unknown = transformPosts().at(-1)!.body.handlers;
        expect(typeof id).toBe("string");
        expect(id).not.toBe("");
        return id;
    };
    const scriptMode = (mode: TransformMode) => mode.slice(4) as TransformMode;

    it.each(["editdisplay", "editprocess"] as const)(
        "%s sends the same owned handlers after a page reload with the same loaded scripts and arguments",
        async (mode) => {
            const ref = newChat();
            state.plugins = [plugin(), plugin("second-plugin")];
            const register = (page: Awaited<ReturnType<typeof boot>>) => {
                for (const loaded of state.plugins) {
                    const api = page.api(loaded);
                    api.addRisuScriptHandler(scriptMode(mode), (text: string) => text + "1");
                    api.addRisuScriptHandler(scriptMode(mode), (text: string) => text + "2");
                }
            };
            const first = await boot();
            register(first);
            const before = await sentId(first.client, ref, mode);
            // New module state and fresh API instances/wrappers, with equal persisted values.
            state.plugins = state.plugins.map((loaded) => ({ ...loaded, realArg: { count: 2, suffix: "one" } }));
            const reloaded = await boot();
            register(reloaded);
            expect(await sentId(reloaded.client, ref, mode)).toBe(before);
        },
    );

    it.each([
        "loaded script",
        "live argument",
        "argument after reload",
        "plugin order",
        "same-plugin hook order",
    ] as const)("changes handlers when the %s changes", async (change) => {
        const ref = newChat();
        state.plugins = [plugin(), plugin("second-plugin")];
        let page = await boot();
        let api = page.api(state.plugins[0]);
        const first = (text: string) => text + "1";
        const second = (text: string) => text + "2";
        api.addRisuScriptHandler(display, first);
        const other = change === "plugin order" ? page.api(state.plugins[1]) : api;
        other.addRisuScriptHandler(display, second);
        const before = await sentId(page.client, ref, "editdisplay");
        if (change === "loaded script") {
            // Editing the saved script alone does not replace the running script.
            state.plugins[0] = { ...state.plugins[0], script: "const suffix = 'changed';" };
            expect(await sentId(page.client, ref, "editdisplay")).toBe(before);
        } else if (change === "live argument" || change === "argument after reload") {
            state.plugins[0] = { ...state.plugins[0], realArg: { suffix: "changed", count: 2 } };
        } else {
            api.removeRisuScriptHandler(display, first);
            api.addRisuScriptHandler(display, first);
        }
        if (change === "loaded script" || change === "argument after reload") {
            page = await boot();
            api = page.api(state.plugins[0]);
            api.addRisuScriptHandler(display, first);
            api.addRisuScriptHandler(display, second);
        }
        expect(await sentId(page.client, ref, "editdisplay")).not.toBe(before);
    });

    it("keeps per-document handler ids when an unowned hook accompanies an owned hook", async () => {
        const ref = newChat();
        state.plugins = [plugin()];
        const register = (page: Awaited<ReturnType<typeof boot>>) => {
            page.api(state.plugins[0]).addRisuScriptHandler(display, (text: string) => text);
            state.hooks.editdisplay.add((text: string) => text + "unowned");
        };
        const first = await boot();
        register(first);
        const before = await sentId(first.client, ref, "editdisplay");
        expect(before).toMatch(/^[0-9a-f-]{36}:editdisplay:\d+$/);
        expect(await sentId(first.client, ref, "editdisplay")).toBe(before);
        const reloaded = await boot();
        register(reloaded);
        const after = await sentId(reloaded.client, ref, "editdisplay");
        expect(after).toMatch(/^[0-9a-f-]{36}:editdisplay:\d+$/);
        expect(after).not.toBe(before);
    });

    it.each(["one → two", "one → two → one"])("cancels and retries a continuation after %s", async (change) => {
        const ref = newChat();
        const loaded = plugin();
        state.plugins = [loaded];
        const { client, api: makeApi } = await boot();
        const api = makeApi(loaded);
        const hold = deferred<void>();
        api.addRisuScriptHandler(display, async (text) => {
            await hold.promise;
            return text + (await api.getArgument("suffix"));
        });
        state.handler = (path, body) =>
            path === "/api/transform/continue" && body.texts[0].cancelled
                ? { body: { results: [] } }
                : defaultHandler(path, body);
        const result = start(client, ref, "editdisplay");
        await flush();
        expect(state.hookContexts).toHaveLength(1);
        const final = change === "one → two" ? "two" : "one";
        for (const suffix of final === "two" ? ["two"] : ["two", "one"]) {
            loaded.realArg.suffix = suffix;
            client.notePluginArgumentsChanged();
        }
        hold.resolve();
        await flush();
        const [first, retry] = transformPosts();
        expect(continuePosts()[0]?.body.texts).toEqual([{ id: first.body.targets[0].id, cancelled: true }]);
        expect(transformPosts()).toHaveLength(2);
        expect(first.body.handlers).toMatch(/^[a-f0-9]{64}$/);
        expect(retry.body.handlers === first.body.handlers).toBe(final === "one");
        expect(retry.body.targets[0]).toMatchObject({ source: "row" });
        expect(await result).toEqual({ data: `post(pre(row)${final})`, emoChanged: false });
    });

    it("a render after a plugin reload cannot join a queued batch holding the old callback", async () => {
        const ref = newChat();
        state.plugins = [plugin()];
        const page = await boot();
        const oldApi = page.api(state.plugins[0]);
        const oldHook = (text: string) => text + "old";
        oldApi.addRisuScriptHandler(display, oldHook);
        const before = start(page.client, ref, "editdisplay");
        oldApi.removeRisuScriptHandler(display, oldHook);
        page.api(state.plugins[0]).addRisuScriptHandler(display, (text: string) => text + "new");
        const after = start(page.client, ref, "editdisplay");
        // Both calls are queued before the controlled batch timer fires.
        expect(transformPosts()).toHaveLength(0);
        await flush();
        expect(await before).toEqual({ data: "post(pre(row)old)", emoChanged: false });
        expect(await after).toEqual({ data: "post(pre(row)new)", emoChanged: false });
        expect(transformPosts()).toHaveLength(2);
        expect(transformPosts()[1].body.handlers).toBe(transformPosts()[0].body.handlers);
        expect(state.toasts).toEqual([]);
    });
});

// Only these tests install IndexedDB. Fresh module graphs model reloads while the factory survives.
describe("persisted message display round trips", () => {
    type Page = {
        client: typeof import("../transformClient");
        cache: typeof import("../transformResults");
        resources: typeof import("../../storage/resourceClient");
    };
    type DiskRow = {
        identity: string;
        key: string;
        source: string;
        text: string;
        message: string;
        epoch: string;
        used: number;
    };
    const originalIndexedDB = globalThis.indexedDB;
    let factory: IDBFactory;
    let pages: Page[];
    let pending: Set<Promise<void>>;
    function track(target: IDBRequest | IDBTransaction, events: string[]) {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => (finish = resolve));
        pending.add(done);
        const complete = () => {
            pending.delete(done);
            finish();
        };
        for (const event of events) target.addEventListener(event, complete, { once: true });
    }
    async function drainDisk() {
        for (let i = 0; i < 100; i++) {
            await Promise.all([...pending]);
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (!pending.size) return;
        }
        throw new Error("IndexedDB did not become idle after 100 transaction barriers");
    }
    const value = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    async function rows() {
        const db = await value(factory.open("risu-transform-results", 2));
        try {
            if (!db.objectStoreNames.contains("entries")) return [] as DiskRow[];
            const tx = db.transaction("entries", "readonly");
            const result = await value<DiskRow[]>(tx.objectStore("entries").getAll());
            await drainDisk();
            return result;
        } finally {
            db.close();
        }
    }
    async function boot(): Promise<Page> {
        vi.resetModules();
        const client = await import("../transformClient");
        const cache = await import("../transformResults");
        const resources =
            await vi.importActual<typeof import("../../storage/resourceClient")>("../../storage/resourceClient");
        const page = { client, cache, resources };
        pages.push(page);
        resources.setResourceEpoch("E");
        return page;
    }
    async function ownedHook() {
        const loaded = { ...plugin("persisted-display", "const suffix = 'owned';"), arguments: {}, realArg: {} };
        state.plugins = [loaded];
        state.hooks.editdisplay.clear();
        (await loadPluginApi())(loaded).addRisuScriptHandler(display, (text) => `${text}+owned`);
    }
    const send = (
        page: Page,
        ref: ReturnType<typeof newChat>,
        source = "raw",
        index = 0,
        captured = page.client.captureTransform(index)!,
    ) =>
        page.client.serverProcessScript(
            char(ref.chaId, "simple"),
            source,
            "editdisplay",
            index,
            {},
            captured,
            "message",
        );
    const full: Handler = (_path, body) => ({
        body: {
            results: body.targets.map((target: any) =>
                ok(target.id, "persisted display", {
                    key: "display-key",
                    emotions: [{ name: "happy", image: "happy.png" }],
                }),
            ),
        },
    });

    beforeEach(() => {
        vi.useRealTimers();
        // fake-indexeddb schedules work with real setImmediate; only production clocks are fake.
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        vi.setSystemTime(1_700_000_000_000);
        factory = new IDBFactory();
        pages = [];
        pending = new Set();
        vi.stubGlobal("indexedDB", factory);
        const open = factory.open.bind(factory);
        vi.spyOn(factory, "open").mockImplementation((...args) => {
            const request = open(...args);
            track(request, ["success", "error"]);
            return request;
        });
        const transaction = IDBDatabase.prototype.transaction;
        vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (...args) {
            const tx = transaction.apply(this, args);
            track(tx, ["complete", "abort"]);
            return tx;
        });
    });
    afterEach(async () => {
        for (const page of pages) page.cache.stopTransformResultsPersistence();
        await drainDisk();
        vi.stubGlobal("indexedDB", originalIndexedDB);
    });

    it.each(["no hooks", "owned hooks"] as const)(
        "reloads with %s, displays provisionally, sends knownKey, and accepts same",
        async (hooks) => {
            const ref = newChat();
            const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);
            const first = await boot();
            if (hooks === "owned hooks") await ownedHook();
            state.handler = full;
            const initial = send(first, ref);
            await flush();
            expect(await initial).toEqual({ data: "persisted display", emoChanged: false });
            await drainDisk();
            const stored = await rows();
            expect(stored).toHaveLength(1);
            expect(stored[0]).toMatchObject({
                key: "display-key",
                source: "raw",
                text: "persisted display",
                epoch: "E",
            });
            expect(stored[0]).not.toHaveProperty("emotions");
            first.cache.stopTransformResultsPersistence();

            width.mockReturnValue(900);
            const reloaded = await boot();
            if (hooks === "owned hooks") await ownedHook();
            await drainDisk();
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            state.handler = async (_path, body) => {
                await gate;
                return {
                    body: {
                        results: [],
                        same: body.targets.map((target: any) => ({ id: target.id, key: "display-key" })),
                    },
                };
            };
            const captured = reloaded.client.captureTransform(0)!;
            captured.onProvisional = vi.fn();
            const provisional = settledFlag(send(reloaded, ref, "raw", 0, captured));
            await vi.advanceTimersByTimeAsync(0);
            expect(provisional).toEqual({ done: true, value: { data: "persisted display", emoChanged: false } });
            await flush();
            expect(transformPosts().at(-1)!.body.targets[0].knownKey).toBe("display-key");
            expect(captured.onProvisional).not.toHaveBeenCalled();
            // The first observation owns the hydrated entry's environment even before confirmation.
            width.mockReturnValue(1000);
            const resized = reloaded.client.captureTransform(0)!;
            resized.onProvisional = vi.fn();
            const waiting = settledFlag(send(reloaded, ref, "raw", 0, resized));
            await flush();
            expect(waiting.done).toBe(false);
            expect(transformPosts().at(-1)!.body.targets[0].knownKey).toBe("display-key");
            release();
            await vi.advanceTimersByTimeAsync(0);
            expect(captured.onProvisional).toHaveBeenCalledWith({ replaced: false, mixed: false });
            expect(waiting.value?.data).toBe("persisted display");
            expect(resized.onProvisional).not.toHaveBeenCalled();
            await drainDisk();
            expect((await rows())[0].text).toBe("persisted display");
            expect(state.toasts).toEqual([]);
        },
    );

    it.each(["epochMismatch", "empty epoch"] as const)(
        "%s cancels an in-flight write and forbids later persistence",
        async (stop) => {
            const page = await boot();
            page.cache.replaceTransformResult(
                "kept",
                undefined,
                "message",
                { key: "kept", source: "raw", text: "on disk" },
                true,
            );
            await drainDisk();
            const before = await rows();
            expect(before).toHaveLength(1);
            page.cache.replaceTransformResult(
                "in-flight",
                undefined,
                "message",
                { key: "pending", source: "raw", text: "must not land" },
                true,
            );
            // scheduleFlush starts its transaction in a microtask; IDB requests finish on a later task.
            await Promise.resolve();
            if (stop === "epochMismatch") page.resources.epochMismatch("F");
            else page.resources.setResourceEpoch("");
            page.cache.replaceTransformResult(
                "after-stop",
                undefined,
                "message",
                { key: "late", source: "raw", text: "memory only" },
                true,
            );
            await drainDisk();
            expect(await rows()).toEqual(before);
            expect(page.cache.getTransformResult("after-stop", "raw")).toMatchObject({ text: "memory only" });
        },
    );

    it("Re-render deletes unhydrated variants and leaves another message intact", async () => {
        const ref = newChat();
        const first = await boot();
        state.handler = defaultHandler;
        const initial = [send(first, ref, "raw"), send(first, ref, "edited"), send(first, ref, "neighbor", 1)];
        await flush();
        await Promise.all(initial);
        await drainDisk();
        expect(await rows()).toHaveLength(3);
        first.cache.stopTransformResultsPersistence();
        const reloaded = await boot();
        reloaded.client.rerenderMessage(ref, "m0");
        await drainDisk();
        expect((await rows()).map((row) => row.source)).toEqual(["neighbor"]);
        const fresh = send(reloaded, ref);
        await flush();
        expect((await fresh).data).toBe("<raw>");
        expect(transformPosts().at(-1)!.body.targets[0]).toMatchObject({ noCache: true });
        expect(transformPosts().at(-1)!.body.targets[0].knownKey).toBeUndefined();
    });

    it("keeps other modes, non-message targets, missing ids and unowned handlers off disk", async () => {
        const ref = newChat();
        const page = await boot();
        state.handler = full;
        const cases = [
            ["editprocess", "message", 0],
            ["editdisplay", "background", 0],
            ["editdisplay", "translation", 0],
            ["editdisplay", "text", 0],
            ["editdisplay", "message", -1],
        ] as const;
        for (const [mode, kind, index] of cases) {
            const result = page.client.serverProcessScript(
                char(ref.chaId, "simple"),
                "raw",
                mode,
                index,
                {},
                page.client.captureTransform(index)!,
                kind,
            );
            await flush();
            expect((await result).data).toBe("persisted display");
        }
        state.hooks.editdisplay.add((text) => `${text}+unowned`);
        const unowned = send(page, ref);
        await flush();
        expect((await unowned).data).toBe("persisted display");
        await drainDisk();
        expect(await rows()).toEqual([]);
    });

    it("persists only the confirmed continuation and removes a subsequently failed result", async () => {
        const ref = newChat();
        const page = await boot();
        await ownedHook();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        state.handler = async (path, body) => {
            if (path === "/api/transform/continue") await gate;
            return defaultHandler(path, body);
        };
        const result = settledFlag(send(page, ref));
        await flush();
        expect(continuePosts()).toHaveLength(1);
        expect(result.done).toBe(false);
        await drainDisk();
        expect(await rows()).toEqual([]);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(result.value?.data).toBe("post(pre(raw)+owned)");
        await drainDisk();
        expect((await rows()).map((row) => row.text)).toEqual(["post(pre(raw)+owned)"]);
        state.handler = (_path, body) => ({
            body: { results: body.targets.map((target: any) => ({ id: target.id, ok: false, error: "failed" })) },
        });
        const failed = send(page, ref);
        await flush();
        expect((await failed).data).toBe("raw");
        await drainDisk();
        expect(await rows()).toEqual([]);
    });
});
