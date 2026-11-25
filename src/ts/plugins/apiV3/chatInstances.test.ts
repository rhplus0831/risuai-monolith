import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RisuPlugin } from "../../../../shared/plugins";
import { acceptRemoteChat, forgetCharacterChats } from "../../storage/chatStore.svelte";
import { installFlatDatabaseWithChats } from "../../storage/tests/installFlatDatabase";
import { jobHooks } from "../pluginHooks";
import { reloadPluginsWhenIdle } from "../plugins.svelte";
import { ControlledSandbox, guestStartup, sandboxes } from "./tests/controlledSandbox";
import {
    chatInstanceReady,
    ensureChatInstances,
    getChatInstance,
    getV3PluginInstance,
    loadV3Plugins,
    unbindChatInstances,
} from "./v3.svelte";

vi.mock("./factory", async (original) => ({
    ...(await original<typeof import("./factory")>()),
    SandboxHost: (await import("./tests/controlledSandbox")).ControlledSandbox,
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

const plugin: RisuPlugin = {
    name: "Chat plugin",
    version: "3.0",
    enabled: true,
    chatInstances: true,
    instanceLocalKeys: ["active"],
    script: "",
    arguments: {},
    realArg: {},
    argMeta: {},
    customLink: [],
};
const refs = ["a", "b", "c", "d", "e", "f"].map((chatId) => ({ chaId: "owner", chatId }));
const [a, b, c, d, e, f] = refs;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    sandboxes.length = 0;
    installFlatDatabaseWithChats({
        characters: [
            { chaId: a.chaId, type: "character", chats: refs.map(({ chatId }) => ({ id: chatId, message: [] })) },
        ],
        plugins: [plugin],
    });
});
afterEach(async () => {
    for (const { chatId } of refs) unbindChatInstances(`job-${chatId}`);
    await loadV3Plugins([]);
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
});

it("waits for every main hook entry even after the chat script has settled", async () => {
    await loadV3Plugins([plugin]);
    const main = sandboxes[0].api;
    main.addRisuScriptHandler("output", () => "first");
    main.addRisuScriptHandler("output", () => "second");
    const send = ensureChatInstances(a);
    const [chat] = send.instances;
    const ready = vi.fn();
    void send.wait!.then(ready);
    await chat.start;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    sandboxes[1].api.addRisuScriptHandler("output", () => "one");
    await vi.advanceTimersByTimeAsync(0);
    expect(chatInstanceReady(chat)).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    sandboxes[1].api.addRisuScriptHandler("output", () => "two");
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(chatInstanceReady(chat)).toBe(true);
    expect(send.bind("job-a")).toBe(true);
    expect(await Promise.all(Array.from(jobHooks("editoutput", "job-a"), (hook) => hook("")))).toEqual(["one", "two"]);
    unbindChatInstances("job-a");
    expect(await Promise.all(Array.from(jobHooks("editoutput", "job-a"), (hook) => hook("")))).toEqual([
        "first",
        "second",
    ]);
    main.addRisuScriptHandler("input", () => "new hook");
    expect(ensureChatInstances(a).wait).toBeDefined();
});

it("falls back to the main instances after one 15-second wait and skips later waits", async () => {
    await loadV3Plugins([plugin, { ...plugin, name: "Second plugin" }]);
    sandboxes[0].api.addRisuScriptHandler("output", () => "first main");
    sandboxes[1].api.addRisuScriptHandler("output", () => "second main");
    const send = ensureChatInstances(a);
    const finished = vi.fn();
    void send.wait!.then(finished);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(finished).not.toHaveBeenCalled();
    expect(sandboxes).toHaveLength(4);
    for (const host of sandboxes.slice(2)) expect(host.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalledOnce();
    for (const host of sandboxes.slice(2)) expect(host.terminate).toHaveBeenCalledOnce();
    expect(send.bind("job-a")).toBe(false);
    expect(await Promise.all(Array.from(jobHooks("editoutput", "job-a"), (hook) => hook("")))).toEqual([
        "first main",
        "second main",
    ]);
    const next = ensureChatInstances(b);
    expect(next.wait).toBeUndefined();
    expect(sandboxes).toHaveLength(4);
});

it("starts no chat sandbox when instance-local keys are empty", async () => {
    await loadV3Plugins([{ ...plugin, instanceLocalKeys: [] }]);
    const send = ensureChatInstances(a);
    expect(send.wait).toBeUndefined();
    expect(sandboxes).toHaveLength(1);
});

it("shares a starting sandbox between sends and lets one stop without failing the other", async () => {
    await loadV3Plugins([plugin]);
    let finish!: (value: "ready") => void;
    guestStartup.mockReturnValueOnce(
        new Promise((resolve) => {
            finish = resolve;
        }),
    );
    const controller = new AbortController();
    const first = ensureChatInstances(a, controller.signal);
    const second = ensureChatInstances(a);
    const stopped = vi.fn();
    const ready = vi.fn();
    void first.wait!.then(stopped);
    void second.wait!.then(ready);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toHaveBeenCalledOnce();
    expect(ready).not.toHaveBeenCalled();
    finish("ready");
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(second.bind("job-a")).toBe(true);
    expect(ensureChatInstances(a).instances[0]).toBe(first.instances[0]);
    expect(sandboxes).toHaveLength(2);
});

it("evicts the least recently used idle chat and falls back when all four are bound", async () => {
    await loadV3Plugins([plugin]);
    for (const ref of [a, b, c, d]) {
        const send = ensureChatInstances(ref);
        await send.wait;
        if (ref === a) expect(send.bind("job-a")).toBe(true);
    }
    const busy = sandboxes[2];
    busy.idle = false;
    busy.listener?.();
    ensureChatInstances(c);
    const fifth = ensureChatInstances(e);
    await fifth.wait;
    expect(getChatInstance(plugin.name, d)).toBeUndefined();
    for (const ref of [a, b, c, e]) expect(getChatInstance(plugin.name, ref)).toBeDefined();
    expect(sandboxes[4].terminate).toHaveBeenCalledOnce();
    busy.idle = true;
    busy.listener?.();
    for (const ref of [b, c, e]) expect(ensureChatInstances(ref).bind(`job-${ref.chatId}`)).toBe(true);
    expect(ensureChatInstances(f).bind("job-f")).toBe(false);
    expect(sandboxes).toHaveLength(6);
});

it("keeps a bound chat alive and disposes a reused chat five minutes after its last use", async () => {
    await loadV3Plugins([plugin]);
    const send = ensureChatInstances(a);
    await send.wait;
    expect(send.bind("job-a")).toBe(true);
    expect(send.bind("job-b")).toBe(true);
    unbindChatInstances("job-a");
    await vi.advanceTimersByTimeAsync(600_000);
    const host = sandboxes[1];
    expect(host.terminate).not.toHaveBeenCalled();
    unbindChatInstances("job-b");
    await vi.advanceTimersByTimeAsync(200_000);
    host.idle = false;
    host.listener?.();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(host.terminate).not.toHaveBeenCalled();
    host.idle = true;
    host.listener?.();
    await vi.advanceTimersByTimeAsync(299_999);
    expect(host.terminate).not.toHaveBeenCalled();
    // A send reuses this guest before its preflight flush. That use restarts the idle window.
    expect(ensureChatInstances(a).instances[0]).toBe(send.instances[0]);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(host.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.terminate).toHaveBeenCalledOnce();
    expect(getChatInstance(plugin.name, a)).toBeUndefined();
});

it("disposes just the removed chat and then its siblings when the character goes away", async () => {
    await loadV3Plugins([plugin]);
    await Promise.all([ensureChatInstances(a).wait, ensureChatInstances(b).wait]);
    acceptRemoteChat({ characterId: a.chaId, id: a.chatId, revision: null, data: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(sandboxes[1].terminate).toHaveBeenCalledOnce();
    expect(sandboxes[2].terminate).not.toHaveBeenCalled();
    forgetCharacterChats(a.chaId);
    await vi.advanceTimersByTimeAsync(0);
    expect(sandboxes[2].terminate).toHaveBeenCalledOnce();
    expect(sandboxes[0].terminate).not.toHaveBeenCalled();
});

it("unloads a failed guest, clears its registrations and refuses later starts", async () => {
    await loadV3Plugins([plugin]);
    guestStartup.mockResolvedValueOnce("failed");
    const send = ensureChatInstances(a);
    const host = sandboxes[1];
    const unload = vi.fn();
    host.api.onUnload(unload);
    host.api.addRisuScriptHandler("output", () => "from failed guest");
    await vi.advanceTimersByTimeAsync(0);
    expect(unload).toHaveBeenCalledOnce();
    expect(host.terminate).toHaveBeenCalledOnce();
    host.api.addRisuScriptHandler("output", () => "too late");
    expect(send.instances[0].record.hooks.editoutput.size).toBe(0);
    expect(getChatInstance(plugin.name, a)).toBeUndefined();
    expect(ensureChatInstances(b).instances).toEqual([]);
});

it("defers reload through a chat binding and pending sandbox work, then replaces only the main guest", async () => {
    await loadV3Plugins([plugin]);
    const send = ensureChatInstances(a);
    await send.wait;
    expect(send.bind("job-a")).toBe(true);
    const old = sandboxes[1];
    const reload = reloadPluginsWhenIdle();
    await vi.advanceTimersByTimeAsync(0);
    expect(old.terminate).not.toHaveBeenCalled();
    old.idle = false;
    old.listener?.();
    unbindChatInstances("job-a");
    await vi.advanceTimersByTimeAsync(0);
    expect(old.terminate).not.toHaveBeenCalled();

    // When the replacement guest's script begins running, a send can see the new main
    // instance before the loader has finished installing all guests.
    const during = vi.fn();
    vi.spyOn(ControlledSandbox.prototype, "run").mockImplementationOnce(() => {
        queueMicrotask(() => {
            during(!!getV3PluginInstance(plugin.name), ensureChatInstances(b).instances.length);
        });
    });
    old.idle = true;
    old.listener?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(during).toHaveBeenCalledExactlyOnceWith(true, 0);
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(await reload).toBe("applied");
    expect(sandboxes).toHaveLength(3);
    await ensureChatInstances(a).wait;
    expect(sandboxes).toHaveLength(4);
});
