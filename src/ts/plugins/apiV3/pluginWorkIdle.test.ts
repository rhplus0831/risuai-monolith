import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `pluginWorkIdle` / `onPluginWorkChange` (`plugin-sandbox.md` Deferred reload): the idle definition a
// deferred reload waits for, collected over the tab's sends (`localSends`), the jobs' plugin work
// (`generationJobs.ts`), the host-side hook invocations still running (a wrapped hook; a provider
// from before its permission prompt), and each loaded sandbox's `isIdle`. The sandbox is mocked
// with a controllable idle flag; the job channel is real.

type CapturedApi = Record<string, (...args: any[]) => any>;

const harness = vi.hoisted(() => ({
    db: { characters: [] as any[], plugins: [] as any[], pluginCustomStorage: undefined as any },
    confirm: vi.fn(async () => true),
}));

vi.mock("./factory", async (original) => ({
    ...(await original<typeof import("./factory")>()),
    SandboxHost: (await import("./tests/controlledSandbox")).ControlledSandbox,
}));
vi.mock("src/ts/storage/database.svelte", () => ({
    getDatabase: () => harness.db,
    setDatabase: vi.fn(),
    setDatabaseLite: vi.fn(),
    getCurrentCharacter: vi.fn(),
    getCurrentChat: vi.fn(),
    setCurrentChat: vi.fn(),
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: harness.confirm,
    }),
);
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async (bytes: Uint8Array) => `h(${new TextDecoder().decode(bytes)})`),
    risuChatParser: vi.fn((text: string) => text),
    risuUnescape: (text: string) => text,
}));
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: () => false,
        getLastGrantTime: () => undefined,
        recordPermissionGrants: vi.fn(async () => undefined),
    }),
);

import {
    executePluginV3,
    getV3PluginInstance,
    startChatInstance,
    loadV3Plugins,
    onPluginActivity,
    onPluginWorkChange,
    pluginBusy,
    pluginWorkIdle,
} from "./v3.svelte";
import { guestStartup, sandboxes } from "./tests/controlledSandbox";
import { pluginsStarted } from "../plugins.svelte";
import { waitForPluginsQuiet } from "../pluginQuiet";
import { noteChannelCallbacks } from "src/ts/network/generationJobs";
import { endJobChannel, handleChannelEvent } from "src/ts/network/jobChannel";
import { beginLocalSend } from "src/ts/process/localSends";
import type { ChatRef } from "src/ts/storage/chatStore.svelte";
import * as chatStore from "src/ts/storage/chatStore.svelte";
import type { Chat } from "../../../../shared/database";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { pluginHooks, type EditFunction, type PluginProviderArgument } from "../pluginHooks";
import { invokeHook } from "./pluginContext";
import { bodyIntercepterStore } from "src/ts/stores.svelte";

installFlatDatabase({ characters: [], plugins: [] });

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

let counter = 0;
let changed: ReturnType<typeof vi.fn<() => void>>;
let unsubscribe: () => void;
const chatA: ChatRef = { chaId: "a", chatId: "a0" };
const chatB: ChatRef = { chaId: "b", chatId: "b0" };
/** The sends begun on the registry, released at the test's end at the latest. */
const releases: (() => void)[] = [];
const send = (ref: ChatRef) => {
    const release = beginLocalSend(ref)!;
    expect(release).not.toBeNull();
    releases.push(release);
    return release;
};

async function makeApi(): Promise<{ api: CapturedApi; plugin: any }> {
    const nextSandbox = sandboxes.length;
    const plugin = { name: `idle-test-${++counter}`, script: `script ${counter}`, version: "3.0" };
    harness.db.plugins = [plugin];
    settings.plugins.push(plugin as any);
    await executePluginV3(plugin as any);
    const api = sandboxes[nextSandbox]?.api;
    expect(api).toBeTruthy();
    return { api, plugin };
}

const argument = (): PluginProviderArgument => ({
    prompt_chat: [{ role: "user", content: "A prompt" }],
    frequency_penalty: 0,
    min_p: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
    top_k: 0,
    top_p: 1,
    temperature: 0.8,
    mode: "model",
    max_tokens: 20,
});

beforeEach(() => {
    sandboxes.length = 0;
    settings.plugins = [];
    harness.confirm.mockReset().mockResolvedValue(true);
    changed = vi.fn<() => void>();
    unsubscribe = onPluginWorkChange(changed);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(pluginWorkIdle()).toBe(true);
});

afterEach(async () => {
    unsubscribe();
    await loadV3Plugins([]);
    for (const release of releases.splice(0)) {
        release();
    }
    vi.restoreAllMocks();
});

describe("pluginWorkIdle", () => {
    it.each(["addRisuReplacer", "addRisuChatListener", "registerBodyIntercepter"] as const)(
        "refuses %s when a granted permission's continuation resumes after unload begins",
        async (method) => {
            vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
            try {
                const { api } = await makeApi();
                const prime = vi.fn<() => Promise<[]>>().mockResolvedValue([]);
                await api.addRisuReplacer("beforeRequest", prime);
                api.removeRisuReplacer("beforeRequest", prime);
                const callback = vi.fn<(...args: unknown[]) => Promise<[]>>().mockResolvedValue([]);
                const pending =
                    method === "registerBodyIntercepter"
                        ? api[method](callback)
                        : api[method](method === "addRisuReplacer" ? "beforeRequest" : "output", callback);
                // Consent is already granted, but each API still yields at its permission await.
                const unloading = loadV3Plugins([]);
                await Promise.all([pending, unloading]);
                expect(pluginHooks.replacerbeforeRequest.size).toBe(0);
                expect(pluginHooks.chatOutput.size).toBe(0);
                expect(bodyIntercepterStore).toEqual([]);
                expect(callback).not.toHaveBeenCalled();
                expect(pluginWorkIdle()).toBe(true);

                const consent = deferred<boolean>();
                const prompted = deferred<void>();
                harness.confirm.mockImplementationOnce(() => {
                    prompted.resolve();
                    return consent.promise;
                });
                const replacement = await makeApi();
                const awaitingConsent =
                    method === "registerBodyIntercepter"
                        ? replacement.api[method](callback)
                        : replacement.api[method](method === "addRisuReplacer" ? "beforeRequest" : "output", callback);
                await prompted.promise;
                const unloadingDuringPrompt = loadV3Plugins([]);
                consent.resolve(true);
                await Promise.all([awaitingConsent, unloadingDuringPrompt]);
                expect(pluginHooks.replacerbeforeRequest.size).toBe(0);
                expect(pluginHooks.chatOutput.size).toBe(0);
                expect(bodyIntercepterStore).toEqual([]);
                expect(callback).not.toHaveBeenCalled();
            } finally {
                vi.clearAllTimers();
                vi.useRealTimers();
            }
        },
    );

    it("is false while a provider awaits its permission prompt, before any guest callback exists", async () => {
        const consent = deferred<boolean>();
        harness.confirm.mockReturnValueOnce(consent.promise);
        const { api } = await makeApi();
        const answer = deferred<{ success: boolean; content: string }>();
        const func = vi.fn(async () => answer.promise);
        api.addProvider("consent-provider", func);
        const hook = pluginHooks.providers.get("consent-provider")!;

        const running = invokeHook(hook, undefined, argument(), new AbortController().signal);
        await vi.waitFor(() => expect(harness.confirm).toHaveBeenCalledTimes(1));
        expect(func).not.toHaveBeenCalled();
        expect(pluginWorkIdle()).toBe(false);

        consent.resolve(true);
        await vi.waitFor(() => expect(func).toHaveBeenCalledTimes(1));
        expect(pluginWorkIdle()).toBe(false);
        changed.mockClear();
        answer.resolve({ success: true, content: "done" });
        await expect(running).resolves.toEqual({ success: true, content: "done" });
        expect(pluginWorkIdle()).toBe(true);
        expect(changed).toHaveBeenCalled();
    });

    it("is false while a wrapped hook runs; a hook that throws synchronously settles at once", async () => {
        const { api } = await makeApi();
        const gate = deferred<string>();
        await api.addRisuScriptHandler("input", () => gate.promise);
        const [handler] = [...pluginHooks.editinput];

        const running = handler("text");
        expect(pluginWorkIdle()).toBe(false);
        changed.mockClear();
        gate.resolve("edited");
        await expect(running).resolves.toBe("edited");
        expect(pluginWorkIdle()).toBe(true);
        expect(changed).toHaveBeenCalled();

        await api.addRisuScriptHandler("output", () => {
            throw new Error("sync failure");
        });
        const [thrower] = [...pluginHooks.editoutput];
        expect(() => thrower("text")).toThrow("sync failure");
        expect(pluginWorkIdle()).toBe(true);
    });

    it("is false while a job channel callback runs, until its answer is sent", async () => {
        const { api, plugin } = await makeApi();
        const answer = deferred<{ success: boolean; content: string }>();
        const func = vi.fn(async () => answer.promise);
        const name = `channel-provider-${plugin.name}`;
        api.addProvider(name, func);
        const send = vi.fn(() => true);
        const flush = vi.spyOn(resourceSync, "flushResources").mockResolvedValue({ discarded: [], refused: [] });
        const jobId = `job-${plugin.name}`;
        try {
            handleChannelEvent(
                jobId,
                {
                    type: "callback",
                    epoch: "epoch-1",
                    jobId,
                    id: `callback-${plugin.name}`,
                    name: "provider",
                    targets: {
                        chatRef: { chaId: "character", chatId: "chat" },
                        presetId: "preset",
                        modelPresetId: "model-preset",
                        personaId: "persona",
                    },
                    revisions: [],
                    payload: { name, argument: argument() },
                    deadline: Date.now() + 10_000,
                },
                { send },
            );
            expect(pluginWorkIdle()).toBe(false);
            await vi.waitFor(() => expect(func).toHaveBeenCalledTimes(1));
            expect(pluginWorkIdle()).toBe(false);
            changed.mockClear();
            answer.resolve({ success: true, content: "answered" });
            await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
            expect(pluginWorkIdle()).toBe(true);
            expect(changed).toHaveBeenCalled();
        } finally {
            endJobChannel(jobId);
            flush.mockRestore();
        }
    });

    it("is false during a send, while a job holds plugin work, or while a sandbox is busy; each notifies", async () => {
        await makeApi();
        const [host] = sandboxes;

        const release = send(chatA);
        expect(pluginWorkIdle()).toBe(false);
        changed.mockClear();
        release();
        expect(pluginWorkIdle()).toBe(true);
        expect(changed).toHaveBeenCalledTimes(1);

        noteChannelCallbacks(1);
        expect(pluginWorkIdle()).toBe(false);
        changed.mockClear();
        noteChannelCallbacks(0);
        expect(pluginWorkIdle()).toBe(true);
        expect(changed).toHaveBeenCalledTimes(1);

        host.idle = false;
        expect(pluginWorkIdle()).toBe(false);
        changed.mockClear();
        host.listener!();
        expect(changed).toHaveBeenCalledTimes(1);
        host.idle = true;
        expect(pluginWorkIdle()).toBe(true);

        // An unloaded sandbox no longer counts, and its unload notifies.
        host.idle = false;
        changed.mockClear();
        await loadV3Plugins([]);
        expect(pluginWorkIdle()).toBe(true);
        expect(changed).toHaveBeenCalled();

        // An unsubscribed listener hears nothing more.
        unsubscribe();
        changed.mockClear();
        noteChannelCallbacks(1);
        noteChannelCallbacks(0);
        send(chatA)();
        expect(changed).not.toHaveBeenCalled();
    });

    it("does not wait for a plugin that was removed from the list, as another device can do", async () => {
        const { plugin } = await makeApi();
        const [host] = sandboxes;
        // The plugin waits for the answer to a question.
        host.idle = false;
        settings.plugins = [{ ...plugin, enabled: false }];
        expect(pluginWorkIdle()).toBe(false);
        settings.plugins = [];
        expect(pluginWorkIdle()).toBe(true);

        // A send goes on with the hooks that it began with.
        const release = send(chatA);
        expect(pluginWorkIdle()).toBe(false);
        release();
        expect(pluginWorkIdle()).toBe(true);
    });

    it("stays busy until the last of two sends ends, and reports idle at that final release", () => {
        const observed: boolean[] = [];
        changed.mockImplementation(() => observed.push(pluginWorkIdle()));
        const releaseA = send(chatA);
        const releaseB = send(chatB);
        expect(pluginWorkIdle()).toBe(false);
        observed.length = 0;

        releaseA();
        expect(pluginWorkIdle()).toBe(false);
        expect(observed).not.toContain(true);

        releaseB();
        expect(pluginWorkIdle()).toBe(true);
        expect(observed.at(-1)).toBe(true);
    });
});

describe("activity by plugin", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("reports a sibling chat sandbox as busy while guest startup waits only for main instances", async () => {
        const { plugin } = await makeApi();
        const main = getV3PluginInstance(plugin.name)!;
        startChatInstance(main, chatA);
        const startup = deferred<"ready">();
        guestStartup.mockReturnValueOnce(startup.promise);
        const sibling = startChatInstance(main, chatB);
        const host = sandboxes.at(-1)!;
        host.idle = false;
        const started = vi.fn();
        const boot = pluginsStarted().then(started);
        await vi.advanceTimersByTimeAsync(0);
        expect(started).toHaveBeenCalledOnce();
        startup.resolve("ready");
        await Promise.all([boot, sibling.start]);
        // The script returned, but this sandbox still has a pending call.
        expect(pluginBusy(plugin.name)).toBe(true);
        expect(pluginWorkIdle()).toBe(false);
        host.idle = true;
        host.listener!();
        expect(pluginBusy(plugin.name)).toBe(false);
        expect(pluginWorkIdle()).toBe(true);
    });

    it("restarts the plugin's quiet period on a chat sandbox activity report", async () => {
        const { plugin } = await makeApi();
        const chat = startChatInstance(getV3PluginInstance(plugin.name)!, chatA);
        await chat.start;
        const settled = vi.fn();
        const quiet = waitForPluginsQuiet([{ name: plugin.name, quietMs: 1000 }], {
            busy: pluginBusy,
            onActivity: onPluginActivity,
            capMs: 5000,
        }).then(settled);
        await vi.advanceTimersByTimeAsync(900);
        sandboxes.at(-1)!.listener?.();
        await vi.advanceTimersByTimeAsync(999);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toHaveBeenCalledExactlyOnceWith("quiet");
        await quiet;
    });

    it("tracks each plugin's sandbox and overlapping host hooks independently while the total keeps work busy", async () => {
        const a = await makeApi();
        const b = await makeApi();
        const [hostA, hostB] = sandboxes;
        expect(pluginBusy("not-installed")).toBe(false);
        expect(pluginBusy(a.plugin.name)).toBe(false);
        expect(pluginBusy(b.plugin.name)).toBe(false);

        hostA.idle = false;
        expect(pluginBusy(a.plugin.name)).toBe(true);
        expect(pluginBusy(b.plugin.name)).toBe(false);
        expect(pluginWorkIdle()).toBe(false);
        hostA.idle = true;
        hostB.idle = false;
        expect(pluginBusy(a.plugin.name)).toBe(false);
        expect(pluginBusy(b.plugin.name)).toBe(true);
        hostB.idle = true;
        expect(pluginWorkIdle()).toBe(true);

        const first = deferred<string>();
        const second = deferred<string>();
        const other = deferred<string>();
        await a.api.addRisuScriptHandler(
            "input",
            vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise),
        );
        await b.api.addRisuScriptHandler("output", () => other.promise);
        const [input] = pluginHooks.editinput;
        const [output] = pluginHooks.editoutput;
        const runningFirst = input("first");
        const runningSecond = input("second");
        let runningOther: ReturnType<typeof output> | undefined;
        try {
            expect(pluginBusy(a.plugin.name)).toBe(true);
            expect(pluginBusy(b.plugin.name)).toBe(false);
            expect(pluginWorkIdle()).toBe(false);
            first.resolve("first done");
            await runningFirst;
            expect(pluginBusy(a.plugin.name)).toBe(true);
            expect(pluginWorkIdle()).toBe(false);

            runningOther = output("other");
            second.resolve("second done");
            await runningSecond;
            expect(pluginBusy(a.plugin.name)).toBe(false);
            expect(pluginBusy(b.plugin.name)).toBe(true);
            expect(pluginWorkIdle()).toBe(false);

            // An unloaded name is not busy, but its unsettled host hook still holds the total.
            await loadV3Plugins([]);
            expect(pluginBusy(a.plugin.name)).toBe(false);
            expect(pluginBusy(b.plugin.name)).toBe(false);
            expect(pluginWorkIdle()).toBe(false);
            other.resolve("other done");
            await runningOther;
            expect(pluginWorkIdle()).toBe(true);
        } finally {
            first.resolve("cleanup");
            second.resolve("cleanup");
            other.resolve("cleanup");
            await Promise.all([runningFirst, runningSecond, runningOther]);
        }
    });

    it("reports the plugin name on every sandbox report, host-hook settlement, and unload", async () => {
        const a = await makeApi();
        const b = await makeApi();
        const [hostA, hostB] = sandboxes;
        const activity = vi.fn<(name: string) => void>();
        const off = onPluginActivity(activity);
        const gate = deferred<string>();
        let running: ReturnType<EditFunction>;
        try {
            changed.mockClear();
            hostA.listener!();
            hostA.listener!();
            hostB.listener!();
            expect(activity.mock.calls).toEqual([[a.plugin.name], [a.plugin.name], [b.plugin.name]]);
            expect(changed).toHaveBeenCalledTimes(3);

            await a.api.addRisuScriptHandler("input", () => gate.promise);
            const [handler] = pluginHooks.editinput;
            activity.mockClear();
            changed.mockClear();
            running = handler("text");
            expect(activity).not.toHaveBeenCalled();
            gate.resolve("done");
            await running;
            expect(activity.mock.calls).toEqual([[a.plugin.name]]);
            expect(changed).toHaveBeenCalledTimes(1);

            activity.mockClear();
            changed.mockClear();
            await loadV3Plugins([]);
            expect(activity.mock.calls.map(([name]) => name).sort()).toEqual([a.plugin.name, b.plugin.name].sort());
            expect(changed).toHaveBeenCalledTimes(2);
        } finally {
            off();
            gate.resolve("cleanup");
            await running;
        }
    });
});

describe("plugin read baseline lifetime", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        localStorage.clear();
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "a",
                    type: "character",
                    name: "A",
                    chats: [
                        {
                            id: "a0",
                            name: "Chat",
                            note: "",
                            localLore: [],
                            message: [{ chatId: "m", role: "user", data: "original" }],
                        },
                    ],
                },
            ],
            plugins: [],
        });
        chatStore.initializeChats();
        selectCharacter("a");
    });

    afterEach(async () => {
        await loadV3Plugins([]);
        selectCharacter(null);
        installFlatDatabase({ characters: [], plugins: [] });
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it("clears the old instance's retained read on unload and gives its replacement a fresh cache", async () => {
        const { api, plugin } = await makeApi();
        const copy: Chat = await api.getChatFromIndex(0, 0);
        chatStore.setMessageText(chatA, "m", "user first");
        copy.note = "plugin first";
        await api.setChatToIndex(0, 0, copy);
        expect(chatStore.findChat(chatA)!.message[0].data).toBe("user first");
        const oldRead: Chat = await api.getChatFromIndex(0, 0);
        await loadV3Plugins([plugin]);
        const replacement = sandboxes.at(-1)!.api;
        expect(replacement).not.toBe(api);
        chatStore.setMessageText(chatA, "m", "after unload");
        await api.setChatToIndex(0, 0, oldRead);
        // Unloaded hosts and replacement hosts cannot reuse the old instance's tokens.
        expect(chatStore.findChat(chatA)!.message[0].data).toBe("after unload");
        chatStore.setMessageText(chatA, "m", "replacement unread");
        await replacement.setChatToIndex(0, 0, oldRead);
        expect(chatStore.findChat(chatA)!.message[0].data).toBe("replacement unread");
        const fresh: Chat = await replacement.getChatFromIndex(0, 0);
        chatStore.setMessageText(chatA, "m", "replacement user edit");
        fresh.note = "replacement plugin edit";
        await replacement.setChatToIndex(0, 0, fresh);
        expect(chatStore.findChat(chatA)!).toMatchObject({
            note: "replacement plugin edit",
            message: [{ data: "replacement user edit" }],
        });
    });

    it("does not recreate an unloaded instance's cache when its pending getter completes", async () => {
        const { api, plugin } = await makeApi();
        const prime: Chat = await api.getChatFromIndex(0, 0);
        chatStore.setMessageText(chatA, "m", "before pending read");
        prime.note = "prime";
        await api.setChatToIndex(0, 0, prime);
        expect(chatStore.findChat(chatA)!.message[0].data).toBe("before pending read");
        const gate = deferred<ReturnType<typeof chatStore.findChat>>();
        vi.spyOn(chatStore, "ensureChatLoaded").mockReturnValueOnce(gate.promise);
        const pending = api.getChatFromIndex(0, 0);
        await loadV3Plugins([plugin]);
        gate.resolve(chatStore.findChat(chatA));
        const late: Chat = await pending;
        chatStore.setMessageText(chatA, "m", "after late getter");
        late.note = "late plugin edit";
        await api.setChatToIndex(0, 0, late);
        expect(chatStore.findChat(chatA)!).toMatchObject({
            note: "prime",
            message: [{ data: "after late getter" }],
        });
        expect(chatStore.hasChatPin(chatA)).toBe(false);
    });
});
