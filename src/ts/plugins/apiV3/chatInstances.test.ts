import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RisuPlugin } from "../../../../shared/plugins";
import { acceptRemoteChat, forgetCharacterChats } from "../../storage/chatStore.svelte";
import { installFlatDatabaseWithChats } from "../../storage/tests/installFlatDatabase";
import { jobHooks, type FingerprintedHook } from "../pluginHooks";
import { reloadPluginsWhenIdle } from "../plugins.svelte";
import { ControlledSandbox, guestStartup, sandboxes } from "./tests/controlledSandbox";
import {
    chatInstanceReady,
    disposeChatInstance,
    ensureChatInstances,
    getChatInstance,
    getV3PluginInstance,
    loadV3Plugins,
    pluginWorkIdle,
    unbindChatInstances,
} from "./v3.svelte";

vi.mock("./factory", async (original) => ({
    ...(await original<typeof import("./factory")>()),
    SandboxHost: (await import("./tests/controlledSandbox")).ControlledSandbox,
}));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
// Script handlers need the replacer permission.
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({ hasPermissionGrant: () => true }),
);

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
const output = (jobId: string) => Promise.all(Array.from(jobHooks("editoutput", jobId), (hook) => hook("")));

function holdUnload(host: ControlledSandbox) {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    host.api.onUnload(() => pending);
    return finish;
}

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
    await main.addRisuScriptHandler("output", () => "first");
    await main.addRisuScriptHandler("output", () => "second");
    const send = ensureChatInstances(a);
    const [chat] = send.instances;
    const ready = vi.fn();
    void send.wait!.then(ready);
    await chat.start;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    await sandboxes[1].api.addRisuScriptHandler("output", () => "one");
    await vi.advanceTimersByTimeAsync(0);
    expect(chatInstanceReady(chat)).toBe(false);
    expect(ready).not.toHaveBeenCalled();
    await sandboxes[1].api.addRisuScriptHandler("output", () => "two");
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
    await main.addRisuScriptHandler("input", () => "new hook");
    expect(ensureChatInstances(a).wait).toBeDefined();
});

it("falls back to the main instances after one 15-second wait and skips later waits", async () => {
    await loadV3Plugins([plugin, { ...plugin, name: "Second plugin" }]);
    await sandboxes[0].api.addRisuScriptHandler("output", () => "first main");
    await sandboxes[1].api.addRisuScriptHandler("output", () => "second main");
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

it("starts no chat sandbox when chat instances are disabled despite instance-local keys", async () => {
    await loadV3Plugins([{ ...plugin, chatInstances: false }]);
    const send = ensureChatInstances(a);
    expect(send.instances).toEqual([]);
    expect(send.wait).toBeUndefined();
    expect(sandboxes).toHaveLength(1);
});

it("walks the main hooks when a hook added after chat readiness prevents binding", async () => {
    await loadV3Plugins([plugin]);
    const main = sandboxes[0].api;
    await main.addRisuScriptHandler("output", () => "main");
    const send = ensureChatInstances(a);
    await sandboxes[1].api.addRisuScriptHandler("output", () => "chat");
    await send.wait;
    expect(chatInstanceReady(send.instances[0])).toBe(true);

    await main.addRisuScriptHandler("output", () => "late main");
    expect(send.bind("job-a")).toBe(false);
    expect(await output("job-a")).toEqual(["main", "late main"]);
});

it("keeps the first binding for a job and releases its work in one unbind", async () => {
    await loadV3Plugins([plugin]);
    await sandboxes[0].api.addRisuScriptHandler("output", () => "main");
    const first = ensureChatInstances(a);
    const second = ensureChatInstances(b);
    await sandboxes[1].api.addRisuScriptHandler("output", () => "chat A");
    await sandboxes[2].api.addRisuScriptHandler("output", () => "chat B");
    await Promise.all([first.wait, second.wait]);

    expect(first.bind("job-a")).toBe(true);
    expect(second.bind("job-a")).toBe(false);
    expect(await output("job-a")).toEqual(["chat A"]);
    expect(pluginWorkIdle()).toBe(false);
    unbindChatInstances("job-a");
    expect(await output("job-a")).toEqual(["main"]);
    expect(pluginWorkIdle()).toBe(true);
});

it("walks the main hooks as soon as a bound chat begins disposal", async () => {
    await loadV3Plugins([plugin]);
    await sandboxes[0].api.addRisuScriptHandler("output", () => "main");
    const send = ensureChatInstances(a);
    const guest = sandboxes[1];
    const [instance] = send.instances;
    // Keep a hook in the guest's set until final disposal to exercise the retirement fence.
    instance.record.hooks.editoutput.add(() => "chat");
    await send.wait;
    expect(send.bind("job-a")).toBe(true);
    expect(await output("job-a")).toEqual(["chat"]);

    const finish = holdUnload(guest);
    const disposing = disposeChatInstance(instance);
    try {
        expect(await output("job-a")).toEqual(["main"]);
        expect(guest.terminate).not.toHaveBeenCalled();
    } finally {
        finish();
        await disposing;
    }
});

it("keeps a bound chat serving its job until release when another chat fails startup", async () => {
    await loadV3Plugins([plugin]);
    await sandboxes[0].api.addRisuScriptHandler("output", () => "main");
    const first = ensureChatInstances(a);
    const guest = sandboxes[1];
    await guest.api.addRisuScriptHandler("output", () => "chat A");
    await first.wait;
    expect(first.bind("job-a")).toBe(true);

    guestStartup.mockResolvedValueOnce("failed");
    await ensureChatInstances(b).wait;
    await vi.advanceTimersByTimeAsync(0);
    expect(sandboxes[2].terminate).toHaveBeenCalledOnce();
    expect(guest.terminate).not.toHaveBeenCalled();
    expect(await output("job-a")).toEqual(["chat A"]);

    unbindChatInstances("job-a");
    await vi.advanceTimersByTimeAsync(0);
    expect(guest.terminate).toHaveBeenCalledOnce();
    expect(await output("job-a")).toEqual(["main"]);
});

it("reuses a chat replacement after the old guest finishes disposal", async () => {
    await loadV3Plugins([plugin]);
    const first = ensureChatInstances(a);
    await first.wait;
    const finish = holdUnload(sandboxes[1]);
    const disposing = disposeChatInstance(first.instances[0]);
    const replacement = ensureChatInstances(a);
    finish();
    await disposing;
    await replacement.wait;

    expect(sandboxes[1].terminate).toHaveBeenCalledOnce();
    expect(replacement.instances[0]).not.toBe(first.instances[0]);
    expect(ensureChatInstances(a).instances[0]).toBe(replacement.instances[0]);
    expect(sandboxes).toHaveLength(3);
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
    let fail!: (value: "failed") => void;
    guestStartup.mockReturnValueOnce(new Promise((resolve) => (fail = resolve)));
    const send = ensureChatInstances(a);
    const host = sandboxes[1];
    const unload = vi.fn();
    host.api.onUnload(unload);
    await host.api.addRisuScriptHandler("output", () => "from failed guest");
    expect(send.instances[0].record.hooks.editoutput.size).toBe(1);
    fail("failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(unload).toHaveBeenCalledOnce();
    expect(host.terminate).toHaveBeenCalledOnce();
    await host.api.addRisuScriptHandler("output", () => "too late");
    expect(send.instances[0].record.hooks.editoutput.size).toBe(0);
    expect(getChatInstance(plugin.name, a)).toBeUndefined();
    expect(ensureChatInstances(b).instances).toEqual([]);
});

it("replaces every sandbox on reload but reuses hook digests for unchanged scripts and languages", async () => {
    const first = { ...plugin, name: "First", script: "const a = 1;" };
    const second = { ...plugin, name: "Second", script: "const b = 2;" };
    const register = async (guests = sandboxes.slice(-2)) => {
        for (const guest of guests) await guest.api.addRisuScriptHandler("display", () => "");
        return Array.from(
            jobHooks("editdisplay"),
            (hook: FingerprintedHook) => hook.transformFingerprint?.scriptDigest,
        );
    };
    await loadV3Plugins([plugin, first, second]);
    const mains = sandboxes.slice(-2);
    await ensureChatInstances(a).wait;
    const original = await register(mains);
    expect(original).toHaveLength(2);
    for (const value of original) expect(value).toMatch(/^[a-f0-9]{64}$/);
    const previous = [...sandboxes];
    expect(previous).toHaveLength(6);

    await loadV3Plugins([{ ...first }, { ...second }]);
    for (const guest of previous) expect(guest.terminate).toHaveBeenCalledOnce();
    expect(sandboxes).toHaveLength(8);
    expect(await register()).toEqual(original);

    await loadV3Plugins([
        { ...first, script: "const a = 3;" },
        { ...second, scriptLanguage: "typescript" },
    ]);
    const changed = await register();
    expect(changed).toHaveLength(2);
    for (const value of changed) {
        expect(value).toMatch(/^[a-f0-9]{64}$/);
        expect(original).not.toContain(value);
    }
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
    // The new guest starts once its script is hashed.
    await vi.waitFor(() => expect(during).toHaveBeenCalledExactlyOnceWith(true, 0));
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(await reload).toBe("applied");
    expect(sandboxes).toHaveLength(3);
    await ensureChatInstances(a).wait;
    expect(sandboxes).toHaveLength(4);
});
