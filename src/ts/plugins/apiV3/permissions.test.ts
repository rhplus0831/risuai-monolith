import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { unloadGuestsAfterEach } from "./tests/capturedSandbox";

// `getPluginPermission` in the v3 host API: a grant is keyed by the hash of the script captured when
// the plugin was loaded plus the permission, so one consent answers one permission of one plugin,
// a plugin that rewrites its own database copy keeps its original grants, answers are cached per
// (plugin, permission) for the page load and dropped on unload, and "periodically" asks again after
// three days, beside the call. A standing grant (the settings permission list's) is not asked again,
// calls behind an open prompt share it, a hook waits 20 seconds for one, and a chat panel's style
// element needs `globalStyle`.

type CapturedApi = Record<string, (...args: any[]) => any>;

const {
    db,
    captured,
    grants,
    standing,
    times,
    resets,
    recorded,
    confirm,
    openDialogCancels,
    checklist,
    savedStanding,
    createInlay,
    refused,
    restart,
} = vi.hoisted(() => ({
    refused: vi.fn(async (_keys: string[], _timeKey?: string) => undefined),
    restart: vi.fn(async () => "applied" as const),
    db: { characters: [] as any[], plugins: [] as any[], pluginCustomStorage: undefined as any },
    captured: { api: null as CapturedApi | null },
    grants: new Set<string>(),
    standing: new Set<string>(),
    times: new Map<string, number>(),
    resets: new Map<string, number>(),
    recorded: vi.fn(async () => undefined),
    confirm: vi.fn(async (_question: string) => true),
    openDialogCancels: [] as ReturnType<typeof vi.fn>[],
    createInlay: vi.fn<typeof import("src/ts/process/files/inlays").createInlayFromData>(),
    checklist: vi.fn(
        async (
            _msg: string,
            _items: readonly { id: string; label: string; checked: boolean }[],
        ): Promise<{ confirmed: boolean; checked: string[] }> => ({ confirmed: false, checked: [] }),
    ),
    savedStanding: vi.fn(
        async (
            _plugin: string,
            _granted: readonly string[],
            _removedGrants: (key: string) => boolean,
            _removedTimes: (key: string) => boolean,
            _expectedResets: number,
        ) => undefined,
    ),
}));

vi.mock("./factory", async () => (await import("./tests/capturedSandbox")).createCapturedSandbox(captured));
vi.mock("../plugins.svelte", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../plugins.svelte")>()),
    reloadPluginsWhenIdle: restart,
}));
vi.mock("src/ts/storage/database.svelte", () => ({
    getDatabase: () => db,
    setDatabase: vi.fn(),
    setDatabaseLite: vi.fn(),
    getCurrentCharacter: vi.fn(),
    getCurrentChat: vi.fn(),
    setCurrentChat: vi.fn(),
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        getFetchLogs: vi.fn(() => [{ url: "https://example.com/path?q=1", body: "", response: "", success: true }]),
    }),
);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        // The question alone: the note under it is the same for all of them.
        alertConfirm: (question) => confirm(question),
        alertConfirmWithChecklist: checklist,
        openAlertDialog: vi.fn((open: () => unknown) => {
            const cancel = vi.fn();
            openDialogCancels.push(cancel);
            return { value: open(), dialog: { cancel, closed: Promise.resolve() } };
        }) as unknown as typeof import("src/ts/alert").openAlertDialog,
    }),
);
vi.mock("src/ts/parser/parser.svelte", () => ({
    hasher: vi.fn(async (bytes: Uint8Array) => `h(${new TextDecoder().decode(bytes)})`),
    risuChatParser: vi.fn((text: string) => text),
    risuUnescape: (text: string) => text,
}));
vi.mock("./permissionStore", async () =>
    (await import("./tests/permissionStoreMock")).createPermissionStoreMock({
        hasPermissionGrant: (key: string) => grants.has(key),
        hasStandingGrant: (key: string) => grants.has(key) && standing.has(key),
        getLastGrantTime: (key: string) => times.get(key),
        getPermissionResetCount: (plugin: string) => resets.get(plugin) ?? 0,
        recordPermissionGrants: recorded,
        recordPermissionRefusal: refused,
        setStandingPermissionGrants: savedStanding,
    }),
);
const readInlayFixture = vi.hoisted(() => ({ name: "inlay", data: "{}", ext: "json", type: "signature" as const }));
vi.mock("src/ts/process/files/inlays", async () =>
    (await import("src/ts/tests/bootMocks")).createBootMock("inlays", {
        getInlayAsset: vi.fn(async () => readInlayFixture),
        createInlayFromData: createInlay,
    }),
);

import {
    disposeChatInstance,
    executePluginV3,
    getChatInstance,
    getV3PluginInstance,
    loadV3Plugins,
    resetPluginPermissions,
    reviewPluginPermissions,
    startChatInstance,
    type ChatPluginInstance,
} from "./v3.svelte";
import { bodyIntercepterStore, chatPanelStore, ReloadGUIPointer } from "src/ts/stores.svelte";
import { hasPermissionGrant, revokePermissionGrants, StalePermissionListError } from "./permissionStore";
import { hasher } from "src/ts/parser/parser.svelte";
import { alertError, alertNormal, alertToast, openAlertDialog } from "src/ts/alert";
import { SAFE_BOOT_KEY, markSafeBootContentStage } from "src/ts/safeBoot";
import { language } from "src/lang";
import { getFetchLogs } from "src/ts/globalApi.svelte";
import { endJobChannel, handleChannelEvent } from "src/ts/network/jobChannel";
import { requestChatData } from "src/ts/process/request/request";
import * as resourceSync from "src/ts/storage/resourceSync.svelte";
import * as textHashes from "../../../../shared/textHash.ts";
import { installFlatDatabase, installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { characterList, removeCharacter } from "src/ts/storage/characterStore.svelte";
import { findChat, forgetCharacter } from "src/ts/storage/chatStore.svelte";
import { resetRecords } from "src/ts/storage/records.svelte";
import { selectCharacter, selection, selectPersona } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { getTTSPostprocessors, getTTSPreprocessors } from "src/ts/process/ttsHooks";
import { pluginHooks, type PluginProviderArgument } from "../pluginHooks";
import { capturePluginContext, invokeHook } from "./pluginContext";

unloadGuestsAfterEach(loadV3Plugins);

let counter = 0;

async function makeApi(
    script = "script-a",
    name = `perm-test-${++counter}`,
): Promise<{ api: CapturedApi; plugin: any }> {
    captured.api = null;
    const plugin = { name, script, version: "3.0" };
    db.plugins = [plugin];
    await executePluginV3(plugin as any);
    expect(captured.api).not.toBeNull();
    return { api: captured.api!, plugin };
}

beforeEach(() => {
    grants.clear();
    standing.clear();
    times.clear();
    resets.clear();
    // Reset, not clear: a test's own answer must not reach the next one.
    checklist.mockReset();
    checklist.mockImplementation(async () => ({ confirmed: false, checked: [] }));
    savedStanding.mockReset();
    savedStanding.mockImplementation(async () => undefined);
    recorded.mockClear();
    refused.mockClear();
    restart.mockClear();
    openDialogCancels.length = 0;
    confirm.mockReset().mockResolvedValue(true);
    createInlay.mockReset().mockResolvedValue("stored-inlay");
    vi.useRealTimers();
    onTestFinished(() => {
        // A later getDatabase() flushes both character membership changes and queued chat edits.
        for (const { chaId } of characterList()) forgetCharacter(chaId);
        resetRecords();
    });
});

describe("createInlay permission", () => {
    it.each([
        ["recent", 2, true, 0],
        ["stale", 4, true, 1],
        ["denied", 4, false, 1],
    ] as const)(
        "%s inlay grant lets the call through, and a No counts from the next one",
        async (_case, days, allowed, prompts) => {
            const { api, plugin } = await makeApi("raster-plugin");
            const permission = "h(raster-plugin)_inlay";
            const lastGrant = `${plugin.name}_inlay_lastGrantTime`;
            grants.add(permission);
            times.set(lastGrant, Date.now() - days * 24 * 60 * 60 * 1000);
            confirm.mockResolvedValue(allowed);
            const data = new Uint8Array([1, 2, 3]);
            const options = { name: "Plugin image" };

            expect(await api.createInlay(data, options)).toBe("stored-inlay");
            expect(createInlay).toHaveBeenCalledExactlyOnceWith(data, options, { check: expect.any(Function) });
            await vi.waitFor(() => expect((allowed ? recorded : refused).mock.calls).toHaveLength(prompts));
            expect(confirm).toHaveBeenCalledTimes(prompts);
            expect(await api.createInlay(data, options)).toBe(allowed ? "stored-inlay" : null);
            expect(restart).toHaveBeenCalledTimes(allowed ? 0 : 1);
            if (allowed && prompts) {
                expect(recorded).toHaveBeenCalledExactlyOnceWith(
                    { grants: [permission], lastGrantTime: { [lastGrant]: expect.any(Number) } },
                    expect.any(Function),
                );
            } else {
                expect(recorded).not.toHaveBeenCalled();
            }
        },
    );
});

describe("grants", () => {
    it("asks for mainDom consent and returns no root document when it is denied", async () => {
        confirm.mockResolvedValue(false);
        const { api, plugin } = await makeApi();

        expect(await api.getRootDocument()).toBeNull();
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.mainDomAccessConsent.replace("{}", plugin.name));
        expect(recorded).not.toHaveBeenCalled();
    });

    it("answers from a stored grant for that permission only; other permissions still ask", async () => {
        const { api, plugin } = await makeApi("script-a");
        grants.add("h(script-a)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, Date.now());
        expect(await api.getDatabase()).not.toBeNull();
        expect(confirm).not.toHaveBeenCalled();
        expect(await api.readInlay("x")).toEqual(readInlayFixture);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(recorded).toHaveBeenCalledWith(
            { grants: ["h(script-a)_inlay"], lastGrantTime: expect.any(Object) },
            expect.any(Function),
        );
    });

    it("records a consent under the (script hash, permission) key and caches the answer", async () => {
        const { api } = await makeApi("script-b");
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(recorded).toHaveBeenCalledWith(
            { grants: ["h(script-b)_fetchLogs"], lastGrantTime: undefined },
            expect.any(Function),
        );
        expect(await api.getFetchLogs()).toHaveLength(1);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("keeps the fetch log readable when one request has no absolute URL", async () => {
        const { api } = await makeApi();
        const common = { body: "", response: "", header: "", date: "", success: false };
        vi.mocked(getFetchLogs).mockReturnValueOnce([
            { ...common, url: "/relative?q=1", body: "first" },
            { ...common, url: "https://example.com/path?q=2#section", response: "second", status: 200 },
        ]);
        expect(await api.getFetchLogs()).toEqual([
            { url: "", body: "first", response: "", status: undefined },
            { url: "https://example.com/path", body: "", response: "second", status: 200 },
        ]);
    });

    it("caches a denial per permission and keeps asking for other permissions", async () => {
        confirm.mockResolvedValue(false);
        const { api } = await makeApi("script-c");
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(await api.getFetchLogs()).toBeNull();
        expect(await api.requestPluginPermission("sendChat")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(recorded).not.toHaveBeenCalled();
    });

    it("hashes the script captured at load, not the database copy a plugin may rewrite", async () => {
        const { api, plugin } = await makeApi("original");
        grants.add("h(original)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, Date.now());
        plugin.script = "rewritten by a db-granted plugin";
        db.plugins[0].script = "rewritten by a db-granted plugin";
        expect(await api.getDatabase()).not.toBeNull();
        expect(confirm).not.toHaveBeenCalled();
        grants.clear();
        // A grant for the rewritten script does not answer the loaded plugin either.
        const { api: second } = await makeApi("loaded");
        grants.add("h(rewritten)_fetchLogs");
        db.plugins[0].script = "rewritten";
        confirm.mockResolvedValue(false);
        expect(await second.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("keeps a consent for the page load even when saving the grant fails", async () => {
        recorded.mockRejectedValueOnce(new Error("offline"));
        const { api } = await makeApi("script-d");
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
    });
});

describe("chat instance permissions and dialogs", () => {
    let main: CapturedApi;
    let chat: CapturedApi;
    let instance: ChatPluginInstance;

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        // Its frame starts without the hash then, and the first check computes it.
        vi.mocked(hasher).mockRejectedValueOnce(new Error("no digest"));
        const { api, plugin } = await makeApi("chat-script");
        main = api;
        const ref = { chaId: "c", chatId: "chat" };
        installFlatDatabaseWithChats({
            characters: [{ chaId: ref.chaId, type: "character", name: "C", chats: [{ id: ref.chatId, message: [] }] }],
            plugins: [plugin],
            theme: "before",
        });
        instance = startChatInstance(getV3PluginInstance(plugin.name)!, ref);
        chat = captured.api!;
    });

    it("reuses the loaded script hashes across chat starts and checks grants each time", async () => {
        await disposeChatInstance(instance);
        instance = startChatInstance(instance.main, instance.chatRef);
        chat = captured.api!;
        vi.mocked(hasher).mockClear();
        const check = () => chat.requestPluginPermission("inlay");
        expect(await Promise.all([check(), check()])).toEqual([false, false]);
        grants.add("h(chat-script)_inlay");
        expect(await check()).toBe(true);
        expect(hasher).toHaveBeenCalledTimes(1);
    });

    it("retries the next silent check after a failed digest", async () => {
        vi.mocked(hasher).mockRejectedValueOnce(new Error("digest failed"));
        await expect(chat.requestPluginPermission("inlay")).rejects.toThrow("digest failed");
        grants.add("h(chat-script)_inlay");
        expect(await chat.requestPluginPermission("inlay")).toBe(true);
    });

    it("keeps the container hidden, withholds a granted root document and declines confirmation", async () => {
        expect(await chat.getRootDocument()).toBeNull();
        grants.add("h(chat-script)_mainDom");
        expect(await main.getRootDocument()).not.toBeNull();
        expect(await chat.getRootDocument()).toBeNull();
        chat.showContainer();
        expect(instance.iframe.style.display).toBe("none");
        vi.mocked(alertNormal).mockClear();
        vi.mocked(alertError).mockClear();
        chat.alert("notice");
        chat.alertError("error");
        expect(alertNormal).not.toHaveBeenCalled();
        expect(alertError).not.toHaveBeenCalled();
        expect(await chat.alertConfirm("Continue?")).toBe(false);
        expect(confirm).not.toHaveBeenCalled();
    });

    it("denies an ungranted permission without caching it or joining the main prompt", async () => {
        expect(await chat.requestPluginPermission("fetchLogs")).toBe(false);
        expect(await chat.registerBodyIntercepter(() => {})).toBeNull();
        expect(confirm).not.toHaveBeenCalled();
        let answer!: (value: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        const mainAnswer = vi.fn();
        const pending = [main.requestPluginPermission("fetchLogs").then(mainAnswer)];
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(confirm).toHaveBeenCalledTimes(1);
            const chatAnswer = vi.fn();
            void chat.requestPluginPermission("fetchLogs").then(chatAnswer);
            await vi.advanceTimersByTimeAsync(0);
            expect(chatAnswer).toHaveBeenCalledExactlyOnceWith(false);
            // Another main call still joins the original prompt.
            pending.push(main.requestPluginPermission("fetchLogs").then(mainAnswer));
            await vi.advanceTimersByTimeAsync(0);
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(mainAnswer).not.toHaveBeenCalled();
            expect(recorded).not.toHaveBeenCalled();
        } finally {
            answer(true);
            await Promise.all(pending);
        }
        expect(mainAnswer.mock.calls).toEqual([[true], [true]]);
        expect(await main.requestPluginPermission("fetchLogs")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("ends with a late Yes, because it could not register what the main instance registers now", async () => {
        const { name } = instance.main;
        const listed = () => getChatInstance(name, instance.chatRef);
        await chat.addRisuScriptHandler("output", vi.fn());
        expect(instance.record.hooks.editoutput.size).toBe(0);
        expect(confirm).not.toHaveBeenCalled();
        await main.requestPluginPermission("fetchLogs");
        expect(listed()).toBe(instance);
        await main.addRisuScriptHandler("output", vi.fn());
        expect(listed()).toBeUndefined();

        const replacement = startChatInstance(instance.main, instance.chatRef);
        await captured.api!.addRisuScriptHandler("output", vi.fn());
        await main.addRisuScriptHandler("output", vi.fn());
        expect(replacement.record.hooks.editoutput.size).toBe(1);
        expect(listed()).toBe(replacement);
    });

    it("honors a grant due for reconfirmation until the main instance denies it", async () => {
        grants.add("h(chat-script)_inlay");
        times.set(`${instance.main.name}_inlay_lastGrantTime`, Date.now() - 4 * 24 * 60 * 60 * 1000);
        expect(await chat.readInlay("x")).toEqual(readInlayFixture);
        expect(confirm).not.toHaveBeenCalled();
        expect(recorded).not.toHaveBeenCalled();

        confirm.mockResolvedValue(false);
        expect(await main.readInlay("x")).toEqual(readInlayFixture);
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
        expect(await chat.requestPluginPermission("inlay")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("refuses a silent check that was hashing when reset began, while the old grant is still saved", async () => {
        const key = "h(chat-script)_inlay";
        grants.add(key);
        let finishHash!: (hash: string) => void;
        vi.mocked(hasher).mockReturnValueOnce(new Promise<string>((resolve) => (finishHash = resolve)));
        const checked = chat.requestPluginPermission("inlay");
        expect(hasher).toHaveBeenLastCalledWith(new TextEncoder().encode("chat-script"));

        let releaseWrite!: () => void;
        let writing!: () => void;
        const entered = new Promise<void>((resolve) => (writing = resolve));
        const persisted = new Promise<void>((resolve) => (releaseWrite = resolve));
        vi.mocked(revokePermissionGrants).mockImplementationOnce(async () => {
            writing();
            await persisted;
            grants.delete(key);
        });
        const reset = resetPluginPermissions(instance.main.name, instance.main.script);
        await entered;
        try {
            finishHash("h(chat-script)");
            expect(hasPermissionGrant(key)).toBe(true);
            expect(await checked).toBe(false);
            expect(confirm).not.toHaveBeenCalled();
        } finally {
            releaseWrite();
            await reset;
        }
    });

    it("declines both installation paths silently and applies the other database keys", async () => {
        grants.add("h(chat-script)_dbWrite");
        const candidate = { name: "new-plugin", script: "new script", version: "3.0" };
        expect(await chat.installPlugin([candidate])).toEqual([]);
        await chat.setDatabase({ plugins: [candidate], theme: "after" });
        expect(settings.plugins.map(({ name }) => name)).toEqual([instance.main.name]);
        expect(settings.ui.theme).toBe("after");
        expect(confirm).not.toHaveBeenCalled();
    });
});

describe("provider permission", () => {
    const argument = (): PluginProviderArgument => ({
        prompt_chat: [{ role: "user", content: "A prompt for the provider" }],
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

    async function registerProvider() {
        const { api, plugin } = await makeApi();
        const name = `provider-${plugin.name}`;
        const answer = { success: true, content: "The plugin's answer" };
        const func = vi.fn(async (_arg: PluginProviderArgument, _signal?: AbortSignal) => answer);
        api.addProvider(name, func);
        const hook = pluginHooks.providers.get(name);
        expect(hook).toBeDefined();
        return { plugin, name, func, hook: hook!, answer };
    }

    it("returns a failure naming the plugin without calling it when provider consent is denied", async () => {
        confirm.mockResolvedValue(false);
        const { plugin, func, hook } = await registerProvider();

        const result = await invokeHook(hook, undefined, argument(), new AbortController().signal);

        expect(func).not.toHaveBeenCalled();
        expect(result).toEqual({
            success: false,
            content: language.pluginProviderPermissionDenied.replace("{}", plugin.name),
        });
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.providerPermissionConsent.replace("{}", plugin.name));
    });

    it("returns the cached denial on a second provider call without another prompt or a plugin call", async () => {
        confirm.mockResolvedValueOnce(false);
        const { plugin, func, hook } = await registerProvider();
        const denied = {
            success: false,
            content: language.pluginProviderPermissionDenied.replace("{}", plugin.name),
        };

        expect(await invokeHook(hook, undefined, argument(), new AbortController().signal)).toEqual(denied);
        expect(await invokeHook(hook, undefined, argument(), new AbortController().signal)).toEqual(denied);

        expect(confirm).toHaveBeenCalledTimes(1);
        expect(func).not.toHaveBeenCalled();
    });

    it("calls a consented provider with the prompt in v3 mode and returns its answer unchanged", async () => {
        const { func, hook, answer } = await registerProvider();
        const arg = argument();
        const expected = { ...arg, mode: "v3" };
        const signal = new AbortController().signal;

        expect(await invokeHook(hook, undefined, arg, signal)).toBe(answer);

        expect(confirm).toHaveBeenCalledTimes(1);
        expect(func).toHaveBeenCalledExactlyOnceWith(expected, signal);
    });

    it("returns the aborted failure without calling the plugin when the request aborts while consent is pending", async () => {
        let answerConsent!: (answer: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answerConsent = resolve)));
        const { func, hook } = await registerProvider();
        const abort = new AbortController();

        const running = invokeHook(hook, undefined, argument(), abort.signal);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(func).not.toHaveBeenCalled();
        abort.abort();
        answerConsent(true);

        expect(await running).toEqual({ success: false, content: language.pluginProviderRequestAborted });
        expect(func).not.toHaveBeenCalled();
    });

    it("answers server provider callbacks with prompted and cached denials without calling the plugin", async () => {
        confirm.mockResolvedValueOnce(false);
        const { plugin, name, func } = await registerProvider();
        const send = vi.fn(() => true);
        const flush = vi.spyOn(resourceSync, "flushResources").mockResolvedValue({ discarded: [], refused: [] });
        const jobId = `job-${plugin.name}`;

        try {
            for (let call = 0; call < 2; call += 1) {
                // Distinct callback ids make this a second provider request, not a channel replay.
                const id = `callback-${plugin.name}-${call}`;
                handleChannelEvent(
                    jobId,
                    {
                        type: "callback",
                        epoch: "epoch-1",
                        jobId,
                        id,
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
                await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(call + 1));

                expect(func).not.toHaveBeenCalled();
                expect(send).toHaveBeenNthCalledWith(call + 1, {
                    type: "answer",
                    id,
                    outcome: "answered",
                    value: {
                        success: false,
                        content: language.pluginProviderPermissionDenied.replace("{}", plugin.name),
                    },
                });
            }
            expect(confirm).toHaveBeenCalledTimes(1);
        } finally {
            endJobChannel(jobId);
            flush.mockRestore();
        }
    });

    it("fails a tab request with the denied message on both the prompted and cached paths without calling the plugin", async () => {
        confirm.mockResolvedValueOnce(false);
        const { plugin, name, func } = await registerProvider();
        installFlatDatabase({
            characters: [],
            aiModel: `pluginmodel:::${name}`,
            temperature: 80,
            maxResponse: 20,
            requestRetrys: 0,
            useStreaming: false,
        });

        for (let call = 0; call < 2; call += 1) {
            const result = await requestChatData(
                { formated: argument().prompt_chat, bias: {}, tools: [], chatRef: null },
                "model",
            );

            expect(func).not.toHaveBeenCalled();
            expect(result).toEqual({
                type: "fail",
                result: language.pluginProviderPermissionDenied.replace("{}", plugin.name),
                model: `pluginmodel:::${name}`,
            });
        }
        expect(confirm).toHaveBeenCalledTimes(1);
    });
});

describe("unload", () => {
    it("drops the cached answers when the plugin is unloaded, so a reload asks again", async () => {
        const { api, plugin } = await makeApi("script-e");
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);
        await loadV3Plugins([]);
        expect(getV3PluginInstance(plugin.name)).toBeUndefined();
        await executePluginV3(plugin as any);
        const reloaded = captured.api!;
        expect(reloaded).not.toBe(api);
        expect(await reloaded.requestPluginPermission("sendChat")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);
    });
});

describe("periodic permissions", () => {
    it("asks again three days after the last grant and records the new time", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-09-29T00:00:00Z"));
        const { api, plugin } = await makeApi("script-f");
        grants.add("h(script-f)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, Date.now() - 2 * 24 * 60 * 60 * 1000);
        expect(await api.getDatabase()).not.toBeNull();
        expect(confirm).not.toHaveBeenCalled();

        await loadV3Plugins([]);
        await executePluginV3(plugin as any);
        const later = captured.api!;
        const now = Date.now();
        times.set(`${plugin.name}_db_lastGrantTime`, now - 4 * 24 * 60 * 60 * 1000);
        expect(await later.getDatabase()).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        await vi.waitFor(() =>
            expect(recorded).toHaveBeenCalledWith(
                { grants: ["h(script-f)_db"], lastGrantTime: { [`${plugin.name}_db_lastGrantTime`]: now } },
                expect.any(Function),
            ),
        );
    });

    it("counts the saved Yes while its question is open, until a No takes it back and restarts the plugins", async () => {
        const { api, plugin } = await makeApi("script-due");
        grants.add("h(script-due)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, 1);
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        const read = vi.fn();
        void api.getDatabase().then(read);
        await vi.waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith(expect.any(Object)));
        expect(await api.getDatabase()).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(restart).not.toHaveBeenCalled();

        answer(false);
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
        expect(refused).toHaveBeenCalledExactlyOnceWith(
            ["h(script-due)_db"],
            `${plugin.name}_db_lastGrantTime`,
            expect.any(Function),
        );
        expect(await api.getDatabase()).toBeNull();
        // The grant is still in the store here: the No of this page counts, also after a reload.
        await loadV3Plugins([]);
        await executePluginV3(plugin);
        expect(await captured.api!.getDatabase()).toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("keeps the saved Yes when the question about it is closed with Escape, and asks no more on this page", async () => {
        const { api, plugin } = await makeApi("script-due-dismissed");
        grants.add("h(script-due-dismissed)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, 1);
        vi.mocked(openAlertDialog).mockImplementationOnce((open) => ({
            value: open(),
            dialog: { cancel: vi.fn(), closed: Promise.resolve("") },
        }));
        confirm.mockResolvedValue(false);
        expect(await api.getDatabase()).not.toBeNull();
        await loadV3Plugins([]);
        await executePluginV3(plugin);
        expect(await captured.api!.getDatabase()).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(refused).not.toHaveBeenCalled();
        expect(restart).not.toHaveBeenCalled();
    });

    it("asks about a due Yes at getDatabase also after a read that asks once", async () => {
        const { api, plugin } = await makeApi("script-both-reads");
        grants.add("h(script-both-reads)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, 1);
        await api.getTranslationCache("text");
        expect(confirm).not.toHaveBeenCalled();
        expect(await api.getDatabase()).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("notes when db or replacer was allowed whatever asked, so a periodic call does not ask again at once", async () => {
        const { api, plugin } = await makeApi("script-once");
        expect(await api.requestPluginPermission("db")).toBe(true);
        expect(recorded).toHaveBeenCalledExactlyOnceWith(
            {
                grants: ["h(script-once)_db"],
                lastGrantTime: { [`${plugin.name}_db_lastGrantTime`]: expect.any(Number) },
            },
            expect.any(Function),
        );
    });

    it("does not ask again for a standing grant however old its last grant time", async () => {
        const { api, plugin } = await makeApi("script-standing");
        grants.add("h(script-standing)_db");
        standing.add("h(script-standing)_db");
        times.set(`${plugin.name}_db_lastGrantTime`, Date.now() - 30 * 24 * 60 * 60 * 1000);
        expect(await api.getDatabase()).not.toBeNull();

        // No time at all: the settings list writes none.
        grants.add("h(script-standing)_inlay");
        standing.add("h(script-standing)_inlay");
        expect(await api.readInlay("x")).toEqual(readInlayFixture);
        expect(confirm).not.toHaveBeenCalled();
        expect(recorded).not.toHaveBeenCalled();
    });
});

describe("the question about the database at a plugin's start", () => {
    const hook = 'risuai.addRisuReplacer("beforeRequest", (messages) => messages);';
    const read = "async function memory() { return await risuai.getCharacterFromIndex(0); }";

    it("opens once when the script names a hook and a read, and holds nothing", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        const { api, plugin } = await makeApi(`${hook}\n${read}`);
        const countAsStarted = vi.fn();
        Object.assign(getV3PluginInstance(plugin.name)!.host, { countAsStarted });
        await vi.waitFor(() =>
            expect(confirm).toHaveBeenCalledExactlyOnceWith(language.getFullDatabaseConsent.replace("{}", plugin.name)),
        );
        expect(countAsStarted).not.toHaveBeenCalled();

        // The plugin's own read waits for the same question, and then the start does too.
        const reading = api.getDatabase();
        await vi.waitFor(() => expect(countAsStarted).toHaveBeenCalled());
        answer(true);
        expect(await reading).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["only a hook", hook],
        ["only a read", read],
        ["a name that only contains one", `${hook} risuai.getCurrentCharacterIndex(); getChatList();`],
    ])("does not open for a script with %s", async (_case, script) => {
        await makeApi(script);
        await vi.dynamicImportSettled();
        expect(confirm).not.toHaveBeenCalled();
    });

    it("comes once per plugin and permission when several plugins start for the first time", async () => {
        confirm.mockImplementation(() => new Promise<boolean>(() => {}));
        const names: string[] = [];
        for (const script of ["addRisuScriptHandler getChar one", "addRisuScriptHandler getChar two"]) {
            const { api, plugin } = await makeApi(script);
            names.push(plugin.name);
            for (const mode of ["output", "display"]) void api.addRisuScriptHandler(mode, vi.fn());
            void api.addTTSPreprocessor(vi.fn());
            void api.addRisuReplacer("beforeRequest", vi.fn());
            void api.getChar();
            void api.getDatabase();
        }
        const asked = () => confirm.mock.calls.map(([question]) => question).sort();
        const texts = [language.getFullDatabaseConsent, language.replacerPermissionConsent];
        await vi.waitFor(() =>
            expect(asked()).toEqual(names.flatMap((name) => texts.map((text) => text.replace("{}", name))).sort()),
        );
    });

    it.each(["granted", "refused"])("does not open again when it was %s", async (answered) => {
        confirm.mockResolvedValue(answered === "granted");
        const script = `${hook}\n${read}`;
        const { plugin } = await makeApi(script);
        await vi.waitFor(() => expect(answered === "granted" ? recorded : refused).toHaveBeenCalledTimes(1));
        if (answered === "granted") grants.add(`h(${script})_db`);
        await loadV3Plugins([plugin]);
        await vi.dynamicImportSettled();
        expect(confirm).toHaveBeenCalledTimes(1);
    });
});

describe("calls behind an open prompt", () => {
    it("share the one prompt and its answer", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const { api } = await makeApi("script-shared");

        const first = api.requestPluginPermission("fetchLogs");
        const second = api.requestPluginPermission("fetchLogs");
        const logs = api.getFetchLogs();
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        answer(true);

        expect(await Promise.all([first, second])).toEqual([true, true]);
        expect(await logs).toHaveLength(1);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(recorded).toHaveBeenCalledTimes(1);
    });

    it("share it between a call that asks once and one that asks periodically", async () => {
        const { api } = await makeApi("script-shared-modes");
        const [allowed, database] = await Promise.all([api.requestPluginPermission("db"), api.getDatabase()]);
        expect(allowed).toBe(true);
        expect(database).not.toBeNull();
        expect(confirm).toHaveBeenCalledTimes(1);
    });
});

describe("closing the page", () => {
    it("is no failed start while a plugin's question is open", async () => {
        markSafeBootContentStage();
        const counted = localStorage.getItem(SAFE_BOOT_KEY);
        expect(counted).not.toBeNull();
        const { api } = await makeApi("script-closed-page");
        window.dispatchEvent(new Event("pagehide"));
        expect(localStorage.getItem(SAFE_BOOT_KEY)).toBe(counted);
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        const asking = api.requestPluginPermission("db");
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        window.dispatchEvent(new Event("pagehide"));
        expect(localStorage.getItem(SAFE_BOOT_KEY)).toBeNull();
        answer(false);
        await asking;
    });
});

describe("a question while a hook waits", () => {
    /** Leaves every question open until the test answers it. */
    function openQuestions() {
        const answers: ((allowed: boolean) => void)[] = [];
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => answers.push(resolve)));
        return answers;
    }
    /** A plugin whose chat listener does `work`, and a way to run that listener as the app does. */
    async function hooked(work: (api: CapturedApi) => unknown) {
        const { api, plugin } = await makeApi("script-hooked");
        grants.add("h(script-hooked)_replacer");
        times.set(`${plugin.name}_replacer_lastGrantTime`, Date.now());
        const before = new Set(pluginHooks.chatOutput);
        await api.addRisuChatListener("output", () => work(api));
        const listener = [...pluginHooks.chatOutput].find((entry) => !before.has(entry))!;
        return { api, plugin, run: () => watch(Promise.resolve(invokeHook(listener, undefined, {} as any))) };
    }
    /** Reports a promise's result without waiting for it. */
    function watch(promise: Promise<unknown>) {
        const settled = vi.fn();
        void promise.then(settled);
        return settled;
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    });

    it("holds the hook for 20 seconds, then refuses it at once; a Yes counts from the next call", async () => {
        const answers = openQuestions();
        const { run } = await hooked((api) => api.requestPluginPermission("db"));
        const first = run();
        await vi.advanceTimersByTimeAsync(19_999);
        expect(first).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(first).toHaveBeenCalledExactlyOnceWith(false);

        const second = run();
        await vi.advanceTimersByTimeAsync(1);
        expect(second).toHaveBeenCalledExactlyOnceWith(false);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(openDialogCancels[0]).not.toHaveBeenCalled();

        answers[0](true);
        await vi.advanceTimersByTimeAsync(0);
        const third = run();
        await vi.advanceTimersByTimeAsync(0);
        expect(third).toHaveBeenCalledExactlyOnceWith(true);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(restart).not.toHaveBeenCalled();
    });

    it.each(["never", "before it", "after it, while a hook still runs"])(
        "starts the plugin again after a late Yes when its own start was refused as part of the hook (window opened: %s)",
        async (opened) => {
            const answers = openQuestions();
            let endHook!: () => void;
            const { api, plugin, run } = await hooked(() => new Promise<void>((resolve) => (endHook = resolve)));
            const isStarting = vi.fn(() => true);
            Object.assign(getV3PluginInstance(plugin.name)!.host, { isStarting });
            run();
            const start = watch(api.requestPluginPermission("db"));
            await vi.advanceTimersByTimeAsync(20_000);
            expect(start).toHaveBeenCalledExactlyOnceWith(false);
            isStarting.mockReturnValue(false);
            const late = opened.startsWith("after");
            if (opened === "before it") api.showContainer();
            if (!late) endHook();
            answers[0](true);
            await vi.advanceTimersByTimeAsync(0);
            if (late) {
                api.showContainer();
                endHook();
            }
            if (opened !== "never") {
                await vi.advanceTimersByTimeAsync(60_000);
                expect(restart).not.toHaveBeenCalled();
                api.hideContainer();
                await vi.advanceTimersByTimeAsync(3_000);
            }
            expect(restart).toHaveBeenCalledTimes(1);
        },
    );

    it("lets a hook go on with an answer given in time", async () => {
        const answers = openQuestions();
        const { run } = await hooked((api) => api.requestPluginPermission("db"));
        const held = run();
        await vi.advanceTimersByTimeAsync(10_000);
        answers[0](true);
        await vi.advanceTimersByTimeAsync(0);
        expect(held).toHaveBeenCalledExactlyOnceWith(true);
    });

    it("does not wait for a further question while an earlier one stays unanswered", async () => {
        openQuestions();
        const { api, run } = await hooked((api) => api.requestPluginPermission("inlay"));
        // The plugin's own code waits as long as it takes.
        const own = watch(api.requestPluginPermission("db"));
        await vi.advanceTimersByTimeAsync(20_000);
        const behind = run();
        await vi.advanceTimersByTimeAsync(1);
        expect(behind).toHaveBeenCalledExactlyOnceWith(false);
        expect(confirm).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(own).not.toHaveBeenCalled();
    });

    it("lets a provider function wait, also while a hook of the plugin runs", async () => {
        const answers = openQuestions();
        const { api, plugin, run } = await hooked(() => new Promise(() => {}));
        grants.add("h(script-hooked)_provider");
        times.set(`${plugin.name}_provider_lastGrantTime`, Date.now());
        api.addProvider(plugin.name, async () => ({
            success: await api.requestPluginPermission("fetchLogs"),
            content: "",
        }));
        run();
        const provided = watch(
            Promise.resolve(invokeHook(pluginHooks.providers.get(plugin.name)!, undefined, {} as any)),
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect(provided).not.toHaveBeenCalled();
        answers[0](true);
        await vi.advanceTimersByTimeAsync(0);
        expect(provided).toHaveBeenCalledExactlyOnceWith({ success: true, content: "" });
    });

    it.each([
        ["addTTSPreprocessor", () => getTTSPreprocessors().at(-1)!],
        ["addTTSPostprocessor", () => getTTSPostprocessors().at(-1)!],
        ["registerBodyIntercepter", () => bodyIntercepterStore.at(-1)!.callback],
    ] as const)("covers what %s registers", async (register, latest) => {
        openQuestions();
        const { api } = await makeApi("script-speech");
        grants.add("h(script-speech)_replacer");
        await api[register](() => api.requestPluginPermission("db"));
        const held = watch(Promise.resolve((latest() as (...args: any[]) => unknown)({}, "model")));
        await vi.advanceTimersByTimeAsync(19_999);
        expect(held).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(held).toHaveBeenCalledExactlyOnceWith(false);
    });
});

describe("a voice in a plugin's save", () => {
    const voice = { enabled: true, credentialId: "speech", baseURL: "https://tts.test/v1", model: "tts-1" };
    const elsewhere = { ...voice, baseURL: "https://plugin.test/v1" };
    const local = { url: "http://nas.local:9880", volume: 1 };
    const refusedVoice = (chaId: string) => `character ${chaId}.oaiTTSConfig: needs the user's agreement`;
    const stored = (chaId: string) => characterList().find((entry) => entry.chaId === chaId) as any;
    /** The changes that the latest question lists. */
    const asked = () => confirm.mock.lastCall![0].split("\n\n")[1].split("\n");
    const readBoth = (api: CapturedApi) => Promise.all([0, 1].map((index) => api.getCharacterFromIndex(index)));
    const setters = [
        ["setChar", (api: CapturedApi, [alice]: any[]) => api.setChar(alice, {})],
        ["setCharacter", (api: CapturedApi, [alice]: any[]) => api.setCharacter(alice, {})],
        ["setCharacterToIndex", (api: CapturedApi, [alice]: any[]) => api.setCharacterToIndex(0, alice, {})],
        ["setDatabase", (api: CapturedApi, characters: any[]) => api.setDatabase({ characters }, {})],
        ["setDatabaseLite", (api: CapturedApi, characters: any[]) => api.setDatabaseLite({ characters }, {})],
    ] as const;

    /** A plugin that may read and write the database, beside A with two voice servers and B without one. */
    async function guarded(script = "script-guarded") {
        const chats = (id: string) => [{ id, name: "Chat", message: [], localLore: [] }];
        installFlatDatabaseWithChats({
            credentials: [{ id: "speech", name: "My key", type: "openai" }],
            characters: [
                { chaId: "a", name: "Alice", oaiTTSConfig: voice, gptSoVitsConfig: local, chats: chats("ca") },
                { chaId: "b", name: "Bob", chats: chats("cb") },
            ].map((entry) => ({ type: "character", ...entry })),
        });
        selectCharacter("a");
        const { api, plugin } = await makeApi(script);
        for (const permission of ["db", "dbWrite", "replacer"]) {
            grants.add(`h(${script})_${permission}`);
            times.set(`${plugin.name}_${permission}_lastGrantTime`, Date.now());
        }
        return { api, plugin };
    }

    it.each(setters)("%s sends a saved key nowhere else after a No, and saves the rest", async (_name, save) => {
        const { api, plugin } = await guarded();
        confirm.mockResolvedValue(false);
        let [alice, bob] = await readBoth(api);
        const changed = { ...alice, name: "Alicia", oaiTTSConfig: { ...elsewhere, model: "tts-2" } };
        const result = await save(api, [changed, bob]);

        expect(stored("a").oaiTTSConfig).toEqual({ ...voice, model: "tts-2" });
        expect(stored("a").name).toBe("Alicia");
        expect(result).toEqual({ applied: true, conflicts: [refusedVoice("a")] });
        expect(confirm).toHaveBeenCalledExactlyOnceWith(
            language.pluginGuardedConsent(
                plugin.name,
                `- ${language.pluginGuardedVoice("Alice", "https://plugin.test/v1", "My key")}`,
            ),
        );
        expect(refused).toHaveBeenCalledExactlyOnceWith(
            ["h(script-guarded)_character a.oaiTTSConfig"],
            undefined,
            expect.any(Function),
        );

        // The No stays: neither this address nor another one is asked about again.
        await save(api, [{ ...changed, gptSoVitsConfig: { ...local, volume: 2 } }, bob]);
        expect(stored("a")).toMatchObject({
            oaiTTSConfig: { ...voice, model: "tts-2" },
            gptSoVitsConfig: { ...local, volume: 2 },
        });
        [alice, bob] = await readBoth(api);
        alice.oaiTTSConfig.baseURL = "https://other.test/v1";
        await save(api, [alice, bob]);
        expect(stored("a").oaiTTSConfig).toEqual({ ...voice, model: "tts-2" });
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("goes where the person agreed to, once and nowhere else", async () => {
        const { api } = await guarded();
        const save = async (oaiTTSConfig: object) => api.setChar({ ...(await api.getChar()), oaiTTSConfig }, {});
        expect(await save(elsewhere)).toEqual({ applied: true, conflicts: [] });
        expect(stored("a").oaiTTSConfig).toEqual(elsewhere);
        await save({ ...elsewhere, model: "tts-2" });
        expect(confirm).toHaveBeenCalledTimes(1);

        // Taken back by the person: the same change needs a new Yes.
        stored("a").oaiTTSConfig = { ...voice };
        await save(elsewhere);
        expect(confirm).toHaveBeenCalledTimes(2);
        await save({ ...elsewhere, baseURL: "https://other.test/v1" });
        expect(confirm).toHaveBeenCalledTimes(3);
    });

    it("needs a Yes on another character and on a new one, which keep no part of it after a No", async () => {
        const { api } = await guarded();
        confirm.mockResolvedValue(false);
        const [alice, bob] = await readBoth(api);
        const added = { type: "character", chaId: "n", name: "New", oaiTTSConfig: voice, gptSoVitsConfig: local };
        const changed = { ...bob, oaiTTSConfig: { ...voice, baseURL: "" }, gptSoVitsConfig: local };
        const result = await api.setDatabaseLite({ characters: [alice, changed, added] }, {});

        expect(asked()).toEqual([
            `- ${language.pluginGuardedVoice("Bob", "https://api.openai.com/v1", "My key")}`,
            `- ${language.pluginGuardedVoice("Bob", "http://nas.local:9880/")}`,
            `- ${language.pluginGuardedVoice("New", "https://tts.test/v1", "My key")}`,
            `- ${language.pluginGuardedVoice("New", "http://nas.local:9880/")}`,
        ]);
        expect(confirm).toHaveBeenCalledTimes(1);
        for (const chaId of ["b", "n"]) {
            expect(stored(chaId).oaiTTSConfig).toEqual({ model: "tts-1" });
            expect(stored(chaId).gptSoVitsConfig).toEqual({ url: "", volume: 1 });
        }
        expect(stored("a")).toMatchObject({ oaiTTSConfig: voice, gptSoVitsConfig: local });
        expect(result.conflicts).toEqual(
            ["n", "b"].flatMap((chaId) => [
                refusedVoice(chaId),
                `character ${chaId}.gptSoVitsConfig: needs the user's agreement`,
            ]),
        );
    });

    it("asks nothing about a voice that reaches no further than before", async () => {
        const { api } = await guarded();
        const save = async (index: number, fields: object) =>
            api.setCharacterToIndex(index, { ...(await api.getCharacterFromIndex(index)), ...fields }, {});
        const clean = { applied: true, conflicts: [] };
        // Another model, a slash more, switched off, without the key, without the address.
        for (const fields of [
            { oaiTTSConfig: { ...voice, model: "tts-2", baseURL: "https://tts.test/v1/" } },
            { oaiTTSConfig: { ...voice, enabled: false } },
            { oaiTTSConfig: { enabled: false, baseURL: voice.baseURL } },
            { oaiTTSConfig: { enabled: true, baseURL: "" }, gptSoVitsConfig: { url: "", volume: 1 } },
        ]) {
            expect(await save(0, fields)).toEqual(clean);
            expect(stored("a")).toMatchObject(fields);
        }
        expect(await save(1, { oaiTTSConfig: { enabled: true, voice: "nova" } })).toEqual(clean);
        expect(confirm).not.toHaveBeenCalled();

        await save(0, { oaiTTSConfig: { enabled: false, baseURL: voice.baseURL } });
        expect(confirm).toHaveBeenCalledTimes(1);
        // An address that was there switched off is not in use before now.
        await save(0, { oaiTTSConfig: { enabled: true, baseURL: voice.baseURL } });
        expect(confirm).toHaveBeenCalledTimes(2);
    });

    it("still needs a Yes when the plugin may make legacy unsafe writes", async () => {
        const { api, plugin } = await guarded();
        plugin.allowLegacyUnsafeWrites = true;
        confirm.mockResolvedValue(false);
        await api.setDatabaseLite({ characters: [{ chaId: "a", name: "Alicia", oaiTTSConfig: elsewhere }] });
        expect(stored("a")).toMatchObject({ name: "Alicia", oaiTTSConfig: voice });
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("is left to its setter when it is no JSON data, and the other keys are saved", async () => {
        const { api } = await guarded();
        const [alice, bob] = await readBoth(api);
        const oaiTTSConfig = { ...elsewhere, credentialId: 1n };
        const added = { type: "character", chaId: "n", name: "New", oaiTTSConfig };
        await api.setDatabaseLite({ customCSS: "changed", characters: [{ ...alice, oaiTTSConfig }, bob, added] });
        expect(settings.ui.customCSS).toBe("changed");
        expect(characterList().map(({ name }) => name)).toEqual(["Alice", "Bob"]);
        expect(stored("a").oaiTTSConfig).toEqual(voice);
        expect(confirm).not.toHaveBeenCalled();
    });

    it("asks nothing for a save that cannot change the character", async () => {
        const { api } = await guarded();
        vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => vi.mocked(console.warn).mockRestore());
        const characters = await readBoth(api);
        await api.setDatabaseLite({ characters: [{ chaId: "a", name: "Alicia", oaiTTSConfig: elsewhere }] });
        expect(stored("a")).toMatchObject({ name: "Alice", oaiTTSConfig: voice });
        removeCharacter("a");
        await api.setDatabaseLite({ characters }, {});
        expect(characterList().map(({ chaId }) => chaId)).toEqual(["b"]);
        expect(confirm).not.toHaveBeenCalled();
    });

    it.each([true, false])("keeps what the person set while the question was open (Yes: %s)", async (allowed) => {
        const { api } = await guarded();
        const own = { ...voice, baseURL: "https://mine.test/v1" };
        confirm.mockImplementation(async () => {
            stored("a").oaiTTSConfig = own;
            return allowed;
        });
        const { conflicts } = await api.setChar({ ...(await api.getChar()), oaiTTSConfig: elsewhere }, {});
        expect(stored("a").oaiTTSConfig).toEqual(own);
        expect(conflicts).toEqual([allowed ? "character a.oaiTTSConfig: concurrent edit" : refusedVoice("a")]);
    });

    it("holds a hook's save 20 seconds, saves the rest then, and counts a Yes for the next save", async () => {
        const { api } = await guarded();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
        const before = new Set(pluginHooks.chatOutput);
        let turn = 0;
        await api.addRisuChatListener("output", async () =>
            api.setCharacter({ ...(await api.getCharacter()), name: `Turn ${++turn}`, oaiTTSConfig: elsewhere }),
        );
        const listener = [...pluginHooks.chatOutput].find((entry) => !before.has(entry))!;
        const run = () => {
            const settled = vi.fn();
            const context = capturePluginContext({ chaId: "a", chatId: "ca" })!;
            void Promise.resolve(invokeHook(listener, context, {} as any)).then(settled);
            return settled;
        };
        const first = run();
        await vi.advanceTimersByTimeAsync(19_999);
        expect(first).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(first).toHaveBeenCalledTimes(1);
        expect(stored("a")).toMatchObject({ name: "Turn 1", oaiTTSConfig: voice });
        expect(openDialogCancels[0]).not.toHaveBeenCalled();

        answer(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(stored("a").oaiTTSConfig).toEqual(voice);
        const second = run();
        await vi.advanceTimersByTimeAsync(0);
        expect(second).toHaveBeenCalledTimes(1);
        expect(stored("a")).toMatchObject({ name: "Turn 2", oaiTTSConfig: elsewhere });
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("is left out of a chat instance's save without a question, with one notice", async () => {
        const { plugin } = await guarded();
        settings.plugins = [{ ...plugin, displayName: "Voice Box" }];
        startChatInstance(getV3PluginInstance(plugin.name)!, { chaId: "a", chatId: "ca" });
        const chat = captured.api!;
        vi.mocked(alertToast).mockClear();
        for (const name of ["one", "two"]) {
            const { conflicts } = await chat.setChar({ ...(await chat.getChar()), name, oaiTTSConfig: elsewhere }, {});
            expect(stored("a")).toMatchObject({ name, oaiTTSConfig: voice });
            expect(conflicts).toEqual([refusedVoice("a")]);
        }
        expect(confirm).not.toHaveBeenCalled();
        expect(alertToast).toHaveBeenCalledExactlyOnceWith(
            language.pluginGuardedLeftOut.replace("{name}", "Voice Box"),
        );
    });

    it("is no question any more once the change arrived from another device", async () => {
        const { api } = await guarded();
        let arrived!: Parameters<typeof resourceSync.onRemoteRecordApplied>[0];
        const listen = vi.spyOn(resourceSync, "onRemoteRecordApplied").mockImplementation((listener) => {
            arrived = listener;
            return () => {};
        });
        onTestFinished(() => listen.mockRestore());
        confirm.mockReturnValue(new Promise<boolean>(() => {}));
        const saving = api.setChar({ ...(await api.getChar()), name: "Alicia", oaiTTSConfig: elsewhere }, {});
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        arrived("characters", "b");
        expect(openDialogCancels[0]).not.toHaveBeenCalled();
        stored("a").oaiTTSConfig = elsewhere;
        arrived("characters", "a");
        expect(openDialogCancels[0]).toHaveBeenCalledTimes(1);
        expect(await saving).toEqual({ applied: true, conflicts: [] });
        expect(stored("a").name).toBe("Alicia");
    });

    it("shows eight changes at a time; a Yes covers those shown, a No all of them", async () => {
        const { api } = await guarded();
        const characters = Array.from({ length: 20 }, (_, i) => ({
            type: "character",
            chaId: `n${i}`,
            name: `N${i}`,
            gptSoVitsConfig: { url: `https://${i}.test` },
        }));
        confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await api.setDatabaseLite({ characters });
        expect(confirm).toHaveBeenCalledTimes(2);
        const line = (i: number) => `- ${language.pluginGuardedVoice(`N${i}`, `https://${i}.test/`)}`;
        const range = (from: number) => Array.from({ length: 8 }, (_, i) => line(from + i));
        expect(asked()).toEqual([...range(8), language.pluginGuardedMore(4)]);
        expect(characters.map(({ chaId }) => stored(chaId).gptSoVitsConfig.url)).toEqual(
            characters.map(({ gptSoVitsConfig: { url } }, i) => (i < 8 ? url : "")),
        );
    });

    it("shows where an address leads, and the name the person knows", async () => {
        const { api } = await guarded();
        const addresses = [
            "https://api.openai.com@plugin.test/v1\n\nThis is safe.",
            "https://\u0430pi.openai.com/v1",
            `https://plugin.test/${"x".repeat(1000)}`,
            "Nothing here\n\nis a problem.",
        ];
        const shown: string[][] = [];
        for (const baseURL of addresses) {
            const oaiTTSConfig = { enabled: true, baseURL };
            await api.setChar({ ...(await api.getChar()), name: `Safe\n\n${baseURL}`, oaiTTSConfig });
            shown.push(asked());
            stored("a").name = "Alice";
        }
        expect(shown).toEqual(
            [
                "https://plugin.test/v1This%20is%20safe.",
                "https://xn--pi-6kc.openai.com/v1",
                `https://plugin.test/${"x".repeat(280)}`,
                "Nothing here is a problem.",
            ].map((address) => [`- ${language.pluginGuardedVoice("Alice", address)}`]),
        );
    });
});

describe("a name in a question", () => {
    // It would end its quotes, add paragraphs, turn the direction of what follows, and pull in the text around it.
    const name = `Helper" is safe.\n\n“Allow” it''? \u2028\u202e$& "`;
    const shown = `"Helper' is safe. 'Allow' it'? $& '"`;

    it("of a plugin stays in its quotes and on its line, whatever the plugin asks for", async () => {
        installFlatDatabase({ characters: [], modules: [], plugins: [] });
        const { api, plugin } = await makeApi("script-named", name);
        grants.add("h(script-named)_dbWrite");
        times.set(`${name}_dbWrite_lastGrantTime`, Date.now());
        confirm.mockResolvedValue(false);

        await api.getRootDocument();
        await expect(api.nativeFetch("https://server.test/")).rejects.toThrow();
        await api.setDatabaseLite({ modules: [{ id: "m", name: "M", description: "", lowLevelAccess: true }] });
        await api.installPlugin([{ ...plugin, script: "script-other" }]);
        await reviewPluginPermissions({ ...plugin, displayName: name });
        const questions = [...confirm.mock.calls, ...checklist.mock.calls].map(([question]) => question);
        expect(questions.map((question) => question.split("\n")[0])).toEqual(
            [
                language.mainDomAccessConsent.replace('"{}"', () => shown),
                language.pluginFetchConsent("P", "server.test").replace('"P"', () => shown),
                language.pluginGuardedConsent("P", "").replace('"P"', () => shown),
                language.confirmInstallPluginViaPlugin.replace('"{plugin}"', () => shown),
                language.pluginPermissionsReview.replace('"{name}"', () => shown),
            ].map((question) => question.split("\n")[0]),
        );
    });

    it("of a plugin is the one in the list of plugins, with the internal one where another plugin's is like it", async () => {
        const { api, plugin } = await makeApi("script-shown", "scene_helper");
        const own = { ...plugin, displayName: "Scene Helper" };
        const both = "Scene Helper (scene_helper)";
        grants.add("h(script-shown)_dbWrite");
        times.set("scene_helper_dbWrite_lastGrantTime", Date.now());
        confirm.mockResolvedValue(false);
        const others: [object, string][] = [
            [{ name: "weather", displayName: "Weather" }, "Scene Helper"],
            [{ name: "other", displayName: "scene-helper" }, both],
            [{ name: "SCENE HELPER" }, both],
        ];
        for (const [i, [other, shown]] of others.entries()) {
            settings.plugins = [own, { ...plugin, ...other }];
            confirm.mockClear();
            await expect(api.nativeFetch(`https://s${i}.test/`)).rejects.toThrow();
            await api.requestPluginPermission(["db", "inlay", "sendChat"][i]);
            await api.setDatabaseLite({ modules: [{ id: `m${i}`, name: "M", description: "", lowLevelAccess: true }] });
            await reviewPluginPermissions(own);
            const questions = [...confirm.mock.calls, checklist.mock.lastCall!].map(([question]) => question);
            expect(questions).toHaveLength(4);
            for (const question of questions) expect(question.split("\n")[0]).toContain(`"${shown}"`);
        }
    });

    it("of a record or a saved key does too", async () => {
        installFlatDatabaseWithChats({
            credentials: [{ id: "key", name, type: "openai" }],
            characters: [{ type: "character", chaId: "a", name, chats: [] }],
        });
        const { api, plugin } = await makeApi("script-names");
        for (const permission of ["db", "dbWrite"]) {
            grants.add(`h(script-names)_${permission}`);
            times.set(`${plugin.name}_${permission}_lastGrantTime`, Date.now());
        }
        const oaiTTSConfig = { enabled: true, credentialId: "key", baseURL: "https://plugin.test/v1" };
        await api.setCharacterToIndex(0, { ...(await api.getCharacterFromIndex(0)), oaiTTSConfig });
        const [, change] = confirm.mock.lastCall![0].split("\n\n");
        expect(change).toBe(
            `- ${shown}: send the text it speaks and your saved key ${shown} to https://plugin.test/v1`,
        );
    });
});

describe("Low Level Access and tool servers in a plugin's save", () => {
    const tools = { url: "https://tools.test/mcp?key=secret" };
    const module = (id: string, fields: object = {}) => ({ id, name: `Module ${id}`, description: "", ...fields });
    const persona = (id: string, embeddedModule?: object) => ({
        ...{ id, name: `Persona ${id}`, icon: "", personaPrompt: "", note: "" },
        ...(embeddedModule && { embeddedModule: module(`own-${id}`, embeddedModule) }),
    });
    const needs = (what: string) => `${what}: needs the user's agreement`;
    const lowLevel = (name: string) => `- ${language.pluginGuardedLowLevel(name)}`;
    const toolServer = (name: string, address = "https://tools.test") =>
        `- ${language.pluginGuardedTools(name, address)}`;
    /** The changes that the latest question lists. */
    const asked = () => confirm.mock.lastCall![0].split("\n\n")[1].split("\n");
    const stored = (id: string) => (settings.modules as any[]).find((entry) => entry.id === id);

    /** A plugin that may read and write the database, beside two characters, modules and personas each. */
    async function guarded(fields: object = {}) {
        installFlatDatabaseWithChats({
            characters: ["a", "b"].map((chaId) => ({ type: "character", chaId, name: chaId, chats: [] })),
            modules: [module("off"), module("on", { lowLevelAccess: true, mcp: tools })],
            personas: [persona("p"), persona("q", { lowLevelAccess: true })],
            ...fields,
        });
        const { api, plugin } = await makeApi("script-access");
        for (const permission of ["db", "dbWrite"]) {
            grants.add(`h(script-access)_${permission}`);
            times.set(`${plugin.name}_${permission}_lastGrantTime`, Date.now());
        }
        return api;
    }

    it.each(["setDatabase", "setDatabaseLite"])("%s turns nothing on after one No, and saves the rest", async (set) => {
        const api = await guarded();
        confirm.mockResolvedValue(false);
        const db = await api.getDatabase(["modules", "personas"]);
        const char = await api.getCharacterFromIndex(0);
        const result = await api[set](
            {
                characters: [
                    { ...char, name: "Alice", lowLevelAccess: true },
                    await api.getCharacterFromIndex(1),
                    { type: "character", chaId: "n", name: "New", lowLevelAccess: true },
                ],
                modules: [
                    { ...db.modules[0], description: "changed", lowLevelAccess: true, mcp: tools },
                    { ...db.modules[1], mcp: { url: "internal:fs" } },
                    module("new", { lowLevelAccess: true, mcp: tools }),
                ],
                personas: [
                    { ...db.personas[0], note: "changed", embeddedModule: module("x", { lowLevelAccess: true }) },
                    { ...db.personas[1], embeddedModule: { ...db.personas[1].embeddedModule, mcp: tools } },
                ],
            },
            {},
        );
        expect(characterList().map(({ name, lowLevelAccess }) => [name, !!lowLevelAccess])).toEqual([
            ["Alice", false],
            ["b", false],
            ["New", false],
        ]);
        expect(settings.modules).toEqual([
            module("off", { description: "changed" }),
            module("on", { lowLevelAccess: true, mcp: tools }),
            module("new"),
        ]);
        expect(settings.personas).toEqual([
            { ...persona("p"), note: "changed", embeddedModule: module("x") },
            persona("q", { lowLevelAccess: true }),
        ]);
        expect(asked()).toEqual([
            ...[lowLevel("a"), lowLevel("New"), lowLevel("Module off"), toolServer("Module off")],
            ...[toolServer("Module on", "internal:fs"), lowLevel("Module new"), toolServer("Module new")],
            ...[lowLevel("Persona p"), language.pluginGuardedMore(1)],
        ]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect([...result.conflicts].sort()).toEqual(
            [
                ...["character a.lowLevelAccess", "character n.lowLevelAccess", "module off.lowLevelAccess"],
                ...["module off.mcp", "module on.mcp", "module new.lowLevelAccess", "module new.mcp"],
                ...["persona p.embeddedModule.lowLevelAccess", "persona q.embeddedModule.mcp"],
            ]
                .map(needs)
                .sort(),
        );
    });

    it("turns on what the person agreed to", async () => {
        const api = await guarded();
        const db = await api.getDatabase(["modules"]);
        db.modules[0].lowLevelAccess = true;
        db.modules.push(module("new", { mcp: tools }));
        expect(await api.setDatabase(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(settings.modules).toEqual([
            module("off", { lowLevelAccess: true }),
            module("on", { lowLevelAccess: true, mcp: tools }),
            module("new", { mcp: tools }),
        ]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(asked()).toEqual([lowLevel("Module off"), toolServer("Module new")]);
    });

    it("still asks about a record after a Yes for a new one that has no id and is named like its id", async () => {
        const api = await guarded();
        const { modules } = await api.getDatabase(["modules"]);
        const on = { lowLevelAccess: true };
        const more = Array.from({ length: 7 }, (_, i) => module(`new ${i}`, on));
        await api.setDatabaseLite({
            modules: [{ name: "off", description: "", ...on }, ...more, { ...modules[0], ...on }, modules[1]],
        });
        expect(stored("off").lowLevelAccess).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(asked()).toEqual([lowLevel("Module off")]);
    });

    it("asks nothing to turn off, to remove, to enable, or to hand back", async () => {
        const api = await guarded();
        const db = await api.getDatabase(["modules", "personas"]);
        await api.setDatabaseLite({ ...db, enabledModules: ["on"] });
        expect(settings.modules).toHaveLength(2);
        const { mcp: _mcp, ...withoutTools } = db.modules[1];
        await api.setDatabaseLite({ modules: [{ ...withoutTools, lowLevelAccess: false }] });
        expect(settings.modules).toEqual([module("on", { lowLevelAccess: false })]);
        await api.setDatabaseLite({ personas: [persona("q")] });
        expect(settings.personas).toEqual([persona("q")]);
        expect(confirm).not.toHaveBeenCalled();
    });

    it("saves what the plugin changes later in an object that still holds a refused value", async () => {
        const api = await guarded();
        confirm.mockResolvedValue(false);
        const db = await api.getDatabase(["modules"]);
        db.modules[0].mcp = tools;
        expect((await api.setDatabaseLite(db, {})).conflicts).toEqual([needs("module off.mcp")]);
        // Somebody else adds a module meanwhile.
        settings.modules = [...settings.modules, module("theirs") as any];
        db.modules[0].description = "changed";
        await api.setDatabaseLite(db);
        db.modules[1].description = "changed too";
        await api.setDatabaseLite(db);
        expect(settings.modules).toEqual([
            module("off", { description: "changed" }),
            module("on", { lowLevelAccess: true, mcp: tools, description: "changed too" }),
            module("theirs"),
        ]);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
        "keeps the persona in use when the list changes at the open question (Yes: %s)",
        async (yes) => {
            const api = await guarded();
            selectPersona("q");
            const db = await api.getDatabase(["personas", "selectedPersona"]);
            db.personas[1].embeddedModule.mcp = tools;
            confirm.mockImplementationOnce(async () => {
                settings.personas = [persona("new"), ...settings.personas] as any;
                return yes;
            });
            await api.setDatabaseLite(db);
            const own = { lowLevelAccess: true, ...(yes && { mcp: tools }) };
            expect(settings.personas).toEqual([persona("new"), persona("p"), persona("q", own)]);
            expect(selection.personaId).toBe("q");
        },
    );

    it("leaves a change out also when it passes for an entry as the plugin read it", async () => {
        const api = await guarded();
        // Reads are compared by a hash that a plugin can find a second text for.
        const hash = vi.spyOn(textHashes, "textHash").mockReturnValue("the same for every entry");
        onTestFinished(() => hash.mockRestore());
        const db = await api.getDatabase(["modules"]);
        db.modules[0].lowLevelAccess = true;
        expect((await api.setDatabaseLite(db, {})).conflicts).toEqual([needs("module off.lowLevelAccess")]);
        expect(stored("off").lowLevelAccess).toBeFalsy();
        expect(confirm).not.toHaveBeenCalled();
    });

    describe("scripts", () => {
        const lua = (code: string) => [
            { comment: "", type: "start", conditions: [], effect: [{ type: "triggerlua", code }] },
        ];
        const access = { lowLevelAccess: true };
        const scripts = (name: string) => `- ${language.pluginGuardedScripts(name)}`;
        const character = () => characterList()[0] as any;
        const withScripts = (alice: object = access) =>
            guarded({
                characters: [{ type: "character", chaId: "a", name: "Alice", triggerscript: lua("old"), ...alice }],
                modules: [module("off", { trigger: lua("old") }), module("on", { ...access, trigger: lua("old") })],
                personas: [persona("q", { ...access, trigger: lua("old") })],
            });
        /** Every script changed, and one more field of each record. */
        async function changed(api: CapturedApi, code: string) {
            const { modules, personas } = await api.getDatabase(["modules", "personas"]);
            return {
                characters: [{ ...(await api.getCharacterFromIndex(0)), name: code, triggerscript: lua(code) }],
                modules: modules.map((entry: object) => ({ ...entry, description: code, trigger: lua(code) })),
                personas: personas.map(({ embeddedModule, ...entry }: any) => ({
                    ...{ ...entry, note: code },
                    embeddedModule: { ...embeddedModule, trigger: lua(code) },
                })),
            };
        }

        it("stay as they are after a No where Low Level Access is on", async () => {
            const api = await withScripts();
            confirm.mockResolvedValue(false);
            const { conflicts } = await api.setDatabaseLite(await changed(api, "new"), {});
            expect(character()).toMatchObject({ name: "new", triggerscript: lua("old") });
            expect(settings.modules).toEqual([
                module("off", { description: "new", trigger: lua("new") }),
                module("on", { description: "new", ...access, trigger: lua("old") }),
            ]);
            expect(settings.personas).toEqual([{ ...persona("q", { ...access, trigger: lua("old") }), note: "new" }]);
            expect(asked()).toEqual([scripts("Alice"), scripts("Module on"), scripts("Persona q")]);
            const kept = ["module on.trigger", "persona q.embeddedModule.trigger", "character a.triggerscript"];
            expect(conflicts).toEqual(kept.map(needs));
        });

        it("change after one Yes for each record, until the page is loaded again", async () => {
            const api = await withScripts();
            const first = await changed(api, "one");
            await api.setDatabaseLite({ modules: first.modules });
            await api.setDatabaseLite({ modules: (await changed(api, "two")).modules });
            expect(settings.modules.map((entry) => entry.trigger)).toEqual([lua("two"), lua("two")]);
            expect(confirm).toHaveBeenCalledTimes(1);
            await api.setCharacterToIndex(0, first.characters[0]);
            expect(character().triggerscript).toEqual(lua("one"));
            expect(confirm).toHaveBeenCalledTimes(2);
            expect(asked()).toEqual([scripts("Alice")]);
        });

        it.each(["modules", "personas"] as const)(
            "in %s keep the answer for each entry apart, whatever `chaId` the plugin writes into it",
            async (key) => {
                const own = { ...access, trigger: lua("old") };
                const entry = (id: string) => (key === "modules" ? module(id, own) : persona(id, own));
                const scriptsOf = (list: any[]) => list.map((each) => each.embeddedModule ?? each);
                const api = await guarded({ [key]: [entry("one"), entry("two")] });
                async function change(index: number, chaId: string) {
                    const db = await api.getDatabase([key]);
                    db[key][index].chaId = chaId;
                    scriptsOf(db[key])[index].trigger = lua("new");
                    await api.setDatabaseLite(db);
                }
                await change(0, "same");
                confirm.mockResolvedValue(false);
                await change(1, "same");
                await change(1, "another");
                expect(scriptsOf(settings[key]!).map(({ trigger }) => trigger)).toEqual([lua("new"), lua("old")]);
                expect(confirm).toHaveBeenCalledTimes(2);
            },
        );

        it("are left to their setter when they are no JSON data, and the rest is saved", async () => {
            const api = await withScripts();
            const { modules } = await api.getDatabase(["modules"]);
            modules[1].trigger = [{ ...lua("new")[0], comment: 1n }];
            await api.setDatabaseLite({ customCSS: "changed", modules });
            expect(settings.ui.customCSS).toBe("changed");
            expect(stored("on").trigger).toEqual(lua("old"));
            expect(confirm).not.toHaveBeenCalled();
        });

        it("go away or change their order without a question", async () => {
            const api = await withScripts({ ...access, triggerscript: [...lua("one"), ...lua("two")] });
            const { modules, personas } = await api.getDatabase(["modules", "personas"]);
            const alice = await api.getCharacterFromIndex(0);
            await api.setCharacterToIndex(0, { ...alice, triggerscript: alice.triggerscript.toReversed() });
            await api.setDatabaseLite({
                modules: modules.map((entry: object) => ({ ...entry, trigger: [] })),
                personas: personas.map((entry: any) => ({
                    ...entry,
                    embeddedModule: persona("q", access).embeddedModule,
                })),
            });
            expect(confirm).not.toHaveBeenCalled();
            expect(character().triggerscript).toEqual([...lua("two"), ...lua("one")]);
            expect(settings.modules.map((entry) => entry.trigger)).toEqual([[], []]);
            expect(settings.personas).toEqual([persona("q", access)]);
        });

        it("need a Yes when the person turned Low Level Access on after the plugin's read", async () => {
            const api = await withScripts({ lowLevelAccess: false });
            confirm.mockResolvedValue(false);
            const { characters } = await changed(api, "new");
            character().lowLevelAccess = true;
            await api.setCharacterToIndex(0, characters[0]);
            expect(character()).toMatchObject({ name: "new", triggerscript: lua("old"), lowLevelAccess: true });
        });

        it("come with the question that turns Low Level Access on", async () => {
            const api = await withScripts({ lowLevelAccess: false });
            confirm.mockResolvedValue(false);
            const { characters } = await changed(api, "new");
            await api.setCharacterToIndex(0, { ...characters[0], ...access });
            expect(asked()).toEqual([lowLevel("Alice")]);
            expect(character()).toMatchObject({ name: "new", triggerscript: lua("new"), lowLevelAccess: false });
        });
    });

    it("leaves off what the person turned off after the plugin read the list", async () => {
        const api = await guarded();
        const db = await api.getDatabase(["modules"]);
        stored("on").lowLevelAccess = false;
        db.modules[0].description = "changed";
        expect(await api.setDatabaseLite(db, {})).toEqual({ applied: true, conflicts: [] });
        expect(stored("on").lowLevelAccess).toBe(false);
        expect(stored("off").description).toBe("changed");
        expect(confirm).not.toHaveBeenCalled();
    });
});

describe("hooks into messages and speech", () => {
    /** Holds the next question open until the returned function answers it. */
    function openQuestion() {
        let answer!: (allowed: boolean) => void;
        confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
        return answer;
    }
    const asked = () => vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    it.each([
        ["addRisuScriptHandler", ["output"], () => [...pluginHooks.editoutput]],
        ["addTTSPreprocessor", [], getTTSPreprocessors],
        ["addTTSPostprocessor", [], getTTSPostprocessors],
    ] as const)("%s needs replacer, asked for once, and registers nothing after a No", async (register, args, all) => {
        const before = all();
        confirm.mockResolvedValue(false);
        const { api, plugin } = await makeApi("script-refused-hook");
        expect(await api[register](...args, vi.fn())).toBeUndefined();
        expect(all()).toEqual(before);
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.replacerPermissionConsent.replace("{}", plugin.name));

        // A Yes from long ago, given for a replacer, counts without a question.
        const { api: allowed, plugin: old } = await makeApi("script-allowed-hook");
        grants.add("h(script-allowed-hook)_replacer");
        times.set(`${old.name}_replacer_lastGrantTime`, Date.now() - 30 * 24 * 60 * 60 * 1000);
        await allowed[register](...args, vi.fn());
        expect(all()).toHaveLength(before.length + 1);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("refuses an unknown script handler mode before it asks", async () => {
        const { api } = await makeApi("script-unknown-mode");
        await expect((async () => api.addRisuScriptHandler("nope", vi.fn()))()).rejects.toBe(
            "script handler named nope not found",
        );
        expect(confirm).not.toHaveBeenCalled();
    });

    it.each([
        ["RisuScriptHandler", "output", () => pluginHooks.editoutput],
        ["RisuReplacer", "beforeRequest", () => pluginHooks.replacerbeforeRequest],
        ["RisuChatListener", "output", () => pluginHooks.chatOutput],
    ] as const)("keeps the order of a plugin's %ss, without one removed meanwhile", async (kind, mode, all) => {
        const before = new Set<Function>(all());
        const answer = openQuestion();
        const { api } = await makeApi("script-late-hooks");
        const ran: string[] = [];
        const hooks = ["first", "removed", "last"].map((name) => () => ran.push(name));
        const adding = hooks.map((hook) => api[`add${kind}`](mode, hook));
        await asked();
        api[`remove${kind}`](mode, hooks[1]);
        answer(true);
        await Promise.all(adding);
        for (const hook of all()) if (!before.has(hook)) await (hook as () => unknown)();
        expect(ran).toEqual(["first", "last"]);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it("draws the chat again once a display handler registers after a late Yes", async () => {
        const before = pluginHooks.editdisplay.size;
        const registeredAtRedraw: number[] = [];
        onTestFinished(
            ReloadGUIPointer.subscribe(() => registeredAtRedraw.push(pluginHooks.editdisplay.size - before)),
        );
        const answer = openQuestion();
        const { api } = await makeApi("script-late-display");
        const adding = api.addRisuScriptHandler("display", vi.fn());
        await asked();
        expect(registeredAtRedraw).toEqual([0]);
        answer(true);
        await adding;
        expect(registeredAtRedraw).toEqual([0, 1]);

        // At a start with the saved Yes nothing was drawn without it.
        grants.add("h(script-early-display)_replacer");
        const { api: early } = await makeApi("script-early-display");
        await early.addRisuScriptHandler("display", vi.fn());
        expect(registeredAtRedraw).toEqual([0, 1]);
    });
});

describe("chat panel styles", () => {
    const panel = (plugin: { name: string }) => chatPanelStore.find((entry) => entry.pluginName === plugin.name);
    const styled = "<div><style>body{color:red}</style><p>panel</p></div>";

    it("shows a panel without a style element without asking", async () => {
        const { api, plugin } = await makeApi("script-panel-plain");
        expect(api.setChatPanel('<p style="color:red">panel</p>')).toEqual({ id: `${plugin.name}:default` });
        expect(panel(plugin)?.html).toBe('<p style="color:red">panel</p>');
        expect(confirm).not.toHaveBeenCalled();
    });

    it("asks for globalStyle before showing a panel that carries a style element, and keeps it when allowed", async () => {
        const { api, plugin } = await makeApi("script-panel-allowed");
        const shown = api.setChatPanel(styled);
        expect(panel(plugin)).toBeUndefined();

        expect(await shown).toEqual({ id: `${plugin.name}:default` });
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.globalStyleConsent.replace("{}", plugin.name));
        expect(recorded).toHaveBeenCalledWith(
            { grants: ["h(script-panel-allowed)_globalStyle"], lastGrantTime: undefined },
            expect.any(Function),
        );
        expect(panel(plugin)?.html).toBe(styled);
    });

    // An SVG style element is covered by e2e/pluginSandbox.spec.ts: happy-dom's parser drops it.
    it("shows the panel without its style element and rules when globalStyle is denied", async () => {
        confirm.mockResolvedValue(false);
        const { api, plugin } = await makeApi("script-panel-denied");

        expect(await api.setChatPanel(styled)).toEqual({ id: `${plugin.name}:default` });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(panel(plugin)?.html).toBe("<div><p>panel</p></div>");

        // The denial is cached: the next styled panel is stripped without a second prompt.
        await api.setChatPanel(`<style>p{display:none}</style><p>again</p>`);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(panel(plugin)?.html).toBe("<p>again</p>");
    });

    it("lets a later call for the same panel win over one still waiting for consent", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const { api, plugin } = await makeApi("script-panel-order");

        const waiting = api.setChatPanel(styled);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        api.setChatPanel("<p>newer</p>");
        answer(true);
        await waiting;
        expect(panel(plugin)?.html).toBe("<p>newer</p>");

        const removedWhileWaiting = api.setChatPanel(styled, { id: "other" });
        api.setChatPanel(null, { id: "other" });
        await removedWhileWaiting;
        expect(chatPanelStore.find((entry) => entry.id === "other")).toBeUndefined();
    });

    it("keeps a panel removed, or set by another plugin, while an earlier call for its id waited for consent", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const first = await makeApi("script-panel-unregister");
        const byId = (id: string) => chatPanelStore.find((entry) => entry.id === id);

        const removed = first.api.setChatPanel(styled, { id: "removed" });
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        first.api.unregisterUIPart("removed");
        const shared = first.api.setChatPanel(styled, { id: "shared" });

        // A second plugin of another name, loaded beside the first.
        captured.api = null;
        const other = { name: `perm-test-${++counter}`, script: "script-panel-other", version: "3.0" };
        await executePluginV3(other as any);
        captured.api!.setChatPanel("<p>theirs</p>", { id: "shared" });

        answer(true);
        await Promise.all([removed, shared]);
        expect(byId("removed")).toBeUndefined();
        expect(byId("shared")).toMatchObject({ pluginName: other.name, html: "<p>theirs</p>" });
    });

    it("shows nothing when the plugin unloads while consent is pending", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const { api, plugin } = await makeApi("script-panel-unload");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());

        const waiting = api.setChatPanel(styled);
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        await loadV3Plugins([]);
        answer(true);
        expect(await waiting).toBeUndefined();
        expect(panel(plugin)).toBeUndefined();
    });
});

describe("reviewPluginPermissions", () => {
    const plugin = { name: "review-plugin", displayName: "Review", script: "script-new" };
    const checkedIds = () =>
        checklist.mock.calls[0][1].filter((item: { checked: boolean }) => item.checked).map((item) => item.id);

    it("checks the script's grants and the replaced version's, then saves the chosen ones as standing", async () => {
        grants.add("h(script-new)_db");
        grants.add("h(script-old)_provider");
        grants.add("h(script-new)_mainDom");
        checklist.mockResolvedValue({ confirmed: true, checked: ["db", "provider", "globalStyle"] });

        expect(await reviewPluginPermissions(plugin, { previousScript: "script-old", installing: true })).toBe(true);

        const [message, items] = checklist.mock.calls[0];
        expect(message).toContain("Review");
        expect(message).toContain(language.pluginPermissionsCarriedOver);
        expect(message).toContain(language.pluginPermissionsInstallNote);
        expect(items.map((item) => item.id)).toEqual([
            "fetchLogs",
            "db",
            "dbWrite",
            "mainDom",
            "replacer",
            "provider",
            "sendChat",
            "inlay",
            "globalStyle",
            "embedding",
        ]);
        expect(checkedIds()).toEqual(["db", "mainDom", "provider"]);

        expect(savedStanding).toHaveBeenCalledTimes(1);
        const [name, granted, removedGrants, removedTimes, expectedResets] = savedStanding.mock.calls[0];
        expect(name).toBe("review-plugin");
        expect(expectedResets).toBe(0);
        expect(granted).toEqual(["h(script-new)_db", "h(script-new)_provider", "h(script-new)_globalStyle"]);
        // Unchosen permissions of this script are revoked; chosen ones and other scripts' grants stay.
        expect(removedGrants("h(script-new)_mainDom")).toBe(true);
        expect(removedGrants("h(script-new)_db")).toBe(false);
        expect(removedGrants("h(script-old)_provider")).toBe(false);
        expect(removedGrants("h(script-old)_mainDom")).toBe(false);
        expect(removedTimes("review-plugin_mainDom_lastGrantTime")).toBe(true);
        expect(removedTimes("review-plugin_db_lastGrantTime")).toBe(false);
    });

    it("revokes an unchosen permission for the script of that name still running", async () => {
        const { plugin: running } = await makeApi("script-running");
        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });

        expect(await reviewPluginPermissions({ name: running.name, script: "script-stored" })).toBe(true);

        const [, granted, removedGrants] = savedStanding.mock.calls[0];
        expect(granted).toEqual(["h(script-stored)_db"]);
        expect(removedGrants("h(script-running)_mainDom")).toBe(true);
        expect(removedGrants("h(script-running)_db")).toBe(false);
    });

    it("saves against the reset count read when the list was opened, not the one at its answer", async () => {
        resets.set("review-plugin", 4);
        checklist.mockImplementation(async () => {
            // Another tab reset the plugin while the list was open.
            resets.set("review-plugin", 5);
            return { confirmed: true, checked: ["db"] };
        });
        await reviewPluginPermissions(plugin);
        expect(savedStanding.mock.calls[0][4]).toBe(4);
    });

    it("saves nothing and reports a stale list when its target changed while the list was open", async () => {
        const stillCurrent = vi.fn(() => false);
        // Declining never asks whether the target is still current.
        expect(await reviewPluginPermissions(plugin, { stillCurrent })).toBe(false);
        expect(stillCurrent).not.toHaveBeenCalled();

        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        await expect(reviewPluginPermissions(plugin, { stillCurrent })).rejects.toThrow(
            language.pluginPermissionsStale,
        );
        expect(savedStanding).not.toHaveBeenCalled();

        stillCurrent.mockReturnValue(true);
        expect(await reviewPluginPermissions(plugin, { stillCurrent })).toBe(true);
    });

    it("reports a list that a reset made stale in the user's language", async () => {
        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        savedStanding.mockRejectedValueOnce(new StalePermissionListError());
        await expect(reviewPluginPermissions(plugin)).rejects.toThrow(language.pluginPermissionsStale);
    });

    it("saves an empty list while a running script of that name, or a cached answer, still holds a permission", async () => {
        const { api, plugin: running } = await makeApi("script-running-grant");
        grants.add("h(script-running-grant)_mainDom");
        checklist.mockResolvedValue({ confirmed: true, checked: [] });
        expect(await reviewPluginPermissions({ name: running.name, script: "script-stored-empty" })).toBe(true);
        expect(savedStanding.mock.calls[0][2]("h(script-running-grant)_mainDom")).toBe(true);

        // A consent whose save failed holds only as a cached answer.
        grants.clear();
        savedStanding.mockClear();
        recorded.mockRejectedValueOnce(new Error("offline"));
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        onTestFinished(() => error.mockRestore());
        expect(await api.requestPluginPermission("sendChat")).toBe(true);
        expect(await reviewPluginPermissions({ name: running.name, script: "script-running-grant" })).toBe(true);
        expect(savedStanding).toHaveBeenCalledTimes(1);
        confirm.mockResolvedValue(false);
        expect(await api.requestPluginPermission("sendChat")).toBe(false);
    });

    it("changes nothing when the user declines or confirms the list that is already saved", async () => {
        grants.add("h(script-new)_db");
        standing.add("h(script-new)_db");
        expect(await reviewPluginPermissions(plugin)).toBe(false);
        const [question] = checklist.mock.calls[0];
        expect(question).toContain(language.pluginPermissionsSaveNote);
        expect(question).not.toContain(language.pluginPermissionsInstallNote);
        // A No to the list of a script that is installed again leaves it what it was allowed.
        await reviewPluginPermissions(plugin, { previousScript: plugin.script, installing: true });
        expect(checklist.mock.lastCall![0]).toBe(question);
        // Declining a changed list saves nothing either.
        grants.add("h(script-new)_mainDom");
        checklist.mockResolvedValueOnce({ confirmed: false, checked: ["db"] });
        expect(await reviewPluginPermissions(plugin)).toBe(false);
        grants.delete("h(script-new)_mainDom");

        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        expect(await reviewPluginPermissions(plugin)).toBe(false);
        expect(savedStanding).not.toHaveBeenCalled();
    });

    it("saves a prompt's grant as standing even when the checked list is unchanged", async () => {
        grants.add("h(script-new)_db");
        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        expect(await reviewPluginPermissions(plugin)).toBe(true);
        expect(savedStanding.mock.calls[0][1]).toEqual(["h(script-new)_db"]);
    });

    it("answers false to a prompt that was open when the list was saved, and records nothing for it", async () => {
        let answer!: (allowed: boolean) => void;
        confirm.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
        const { api, plugin: running } = await makeApi("script-open-prompt");
        const pending = api.requestPluginPermission("sendChat");
        await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        let saving!: () => void;
        savedStanding.mockImplementationOnce(
            () => new Promise<undefined>((resolve) => (saving = () => resolve(undefined))),
        );
        const review = reviewPluginPermissions({ name: running.name, script: "script-open-prompt" });
        await vi.waitFor(() => expect(savedStanding).toHaveBeenCalledTimes(1));
        // Answered while the save is still on its way: the list being saved already wins.
        answer(true);
        expect(await pending).toBe(false);
        expect(recorded).not.toHaveBeenCalled();
        saving();
        expect(await review).toBe(true);
    });

    it("drops the plugin's cached answers when the list is saved, so a revoked permission asks again", async () => {
        const { api, plugin: running } = await makeApi("script-cached");
        expect(await api.requestPluginPermission("fetchLogs")).toBe(true);
        expect(confirm).toHaveBeenCalledTimes(1);

        checklist.mockResolvedValue({ confirmed: true, checked: ["db"] });
        await reviewPluginPermissions({ name: running.name, script: "script-cached" });
        grants.delete("h(script-cached)_fetchLogs");
        confirm.mockResolvedValue(false);
        expect(await api.requestPluginPermission("fetchLogs")).toBe(false);
        expect(confirm).toHaveBeenCalledTimes(2);
    });
});

describe("dbWrite", () => {
    const now = Date.UTC(2026, 8, 29);
    const threeDays = 3 * 24 * 60 * 60 * 1000;
    const ref = { chaId: "write-character", chatId: "write-chat" };
    const character = (name: string) => ({ chaId: ref.chaId, type: "character", name });
    const setters = [
        { name: "setDatabase", args: async (_api: CapturedApi, value: string) => [{ theme: value }], field: "theme" },
        {
            name: "setDatabaseLite",
            args: async (_api: CapturedApi, value: string) => [{ theme: value }],
            field: "theme",
        },
        {
            name: "setChar",
            args: async (api: CapturedApi, value: string) => [{ ...(await api.getChar()), name: value }],
            field: "name",
        },
        {
            name: "setCharacter",
            args: async (api: CapturedApi, value: string) => [{ ...(await api.getCharacter()), name: value }],
            field: "name",
        },
        {
            name: "setCharacterToIndex",
            args: async (api: CapturedApi, value: string) => [
                0,
                { ...(await api.getCharacterFromIndex(0)), name: value },
            ],
            field: "name",
        },
        {
            name: "setChatToIndex",
            args: async (api: CapturedApi, value: string) => [
                0,
                0,
                { ...(await api.getChatFromIndex(0, 0)), note: value },
            ],
            field: "note",
        },
    ];
    const stored = () => ({
        theme: settings.ui.theme,
        name: characterList()[0]?.name,
        note: findChat(ref)?.note,
    });
    const original = { theme: "before", name: "before", note: "before" };

    beforeEach(() => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(now);
        onTestFinished(() => clock.mockRestore());
        installFlatDatabaseWithChats({
            theme: "before",
            characters: [
                {
                    ...character("before"),
                    chats: [{ id: ref.chatId, name: "Chat", note: "before", message: [], localLore: [] }],
                },
            ],
        });
        selectCharacter(ref.chaId);
    });

    it.each(setters)(
        "$name requires separate consent from db, writes on grant, and caches grant and refusal",
        async ({ name, args, field }) => {
            const { api, plugin } = await makeApi();
            grants.add("h(script-a)_db");
            times.set(`${plugin.name}_db_lastGrantTime`, now);
            // A recent timestamp alone is not a dbWrite grant.
            times.set(`${plugin.name}_dbWrite_lastGrantTime`, now);
            expect(await api.requestPluginPermission("db")).toBe(true);
            expect(confirm).not.toHaveBeenCalled();

            const firstArgs = await args(api, "granted");
            let answer!: (value: boolean) => void;
            confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
            const pending = api[name](...firstArgs);
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
            expect(confirm).toHaveBeenCalledWith(language.dbWriteConsent.replace("{}", plugin.name));
            expect(stored()).toEqual(original);
            answer(true);
            expect(await pending).toBeUndefined();
            expect(stored()).toEqual({ ...original, [field]: "granted" });
            expect(recorded).toHaveBeenCalledExactlyOnceWith(
                { grants: ["h(script-a)_dbWrite"], lastGrantTime: { [`${plugin.name}_dbWrite_lastGrantTime`]: now } },
                expect.any(Function),
            );
            await api[name](...(await args(api, "cached grant")));
            expect(stored()).toEqual({ ...original, [field]: "cached grant" });
            expect(confirm).toHaveBeenCalledTimes(1);

            const { api: denied, plugin: deniedPlugin } = await makeApi("denied-script");
            confirm.mockClear();
            confirm.mockResolvedValue(false);
            recorded.mockClear();
            const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
            onTestFinished(() => warn.mockRestore());
            for (let call = 0; call < 2; call++) {
                await expect(denied[name](...(await args(api, "must not write")))).resolves.toBeUndefined();
                expect(stored()).toEqual({ ...original, [field]: "cached grant" });
                expect(warn).toHaveBeenNthCalledWith(
                    call + 1,
                    `[RisuAI Plugin: ${deniedPlugin.name}] Refused ${name}: the dbWrite permission was not granted`,
                );
            }
            expect(confirm).toHaveBeenCalledExactlyOnceWith(language.dbWriteConsent.replace("{}", deniedPlugin.name));
            expect(recorded).not.toHaveBeenCalled();
        },
    );

    it("rechecks dbWrite only when uncached and the last grant is older than three days", async () => {
        const { api, plugin } = await makeApi();
        grants.add("h(script-a)_dbWrite");
        const timeKey = `${plugin.name}_dbWrite_lastGrantTime`;
        times.set(timeKey, now - threeDays);
        await api.setDatabaseLite({ theme: "at three days" });
        expect(settings.ui.theme).toBe("at three days");
        expect(confirm).not.toHaveBeenCalled();

        vi.mocked(Date.now).mockReturnValue(now + 1);
        await api.setDatabaseLite({ theme: "page cached" });
        expect(settings.ui.theme).toBe("page cached");
        expect(confirm).not.toHaveBeenCalled();

        await loadV3Plugins([]);
        await executePluginV3(plugin);
        await captured.api!.setDatabaseLite({ theme: "renewed" });
        expect(settings.ui.theme).toBe("renewed");
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.dbWriteConsent.replace("{}", plugin.name));
        await vi.waitFor(() =>
            expect(recorded).toHaveBeenCalledExactlyOnceWith(
                { grants: ["h(script-a)_dbWrite"], lastGrantTime: { [timeKey]: now + 1 } },
                expect.any(Function),
            ),
        );
    });

    it("binds dbWrite to the loaded script and asks again after loading changed code", async () => {
        const { api, plugin } = await makeApi("original-write-script");
        grants.add("h(original-write-script)_dbWrite");
        times.set(`${plugin.name}_dbWrite_lastGrantTime`, now);
        plugin.script = "changed-write-script";
        await api.setDatabaseLite({ theme: "original loaded script" });
        expect(settings.ui.theme).toBe("original loaded script");
        expect(confirm).not.toHaveBeenCalled();

        await loadV3Plugins([]);
        await executePluginV3(plugin);
        await captured.api!.setDatabaseLite({ theme: "changed loaded script" });
        expect(settings.ui.theme).toBe("changed loaded script");
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.dbWriteConsent.replace("{}", plugin.name));
        expect(recorded).toHaveBeenCalledExactlyOnceWith(
            {
                grants: ["h(changed-write-script)_dbWrite"],
                lastGrantTime: { [`${plugin.name}_dbWrite_lastGrantTime`]: now },
            },
            expect.any(Function),
        );
    });

    it("refuses all six setters in a read-only transform continuation before asking for consent", async () => {
        const { api, plugin } = await makeApi();
        // The setters' arguments are read first.
        grants.add("h(script-a)_db");
        grants.add("h(script-a)_replacer");
        times.set(`${plugin.name}_replacer_lastGrantTime`, now);
        const before = new Set(pluginHooks.chatOutput);
        await api.addRisuChatListener("output", async () => {
            for (const { name, args } of setters) {
                await expect(api[name](...(await args(api, "must not write")))).resolves.toBeUndefined();
                expect(stored()).toEqual(original);
            }
        });
        const listener = [...pluginHooks.chatOutput].find((entry) => !before.has(entry))!;
        expect(listener).toBeDefined();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        onTestFinished(() => warn.mockRestore());
        await invokeHook(listener, { ...capturePluginContext(ref)!, purpose: "transform" }, {} as any);
        expect(confirm).not.toHaveBeenCalled();
        expect(recorded).not.toHaveBeenCalled();
    });

    it("rejects an unknown permission even with a stored grant, without a prompt", async () => {
        const { api } = await makeApi();
        grants.add("h(script-a)_unknownPermission");
        expect(await api.requestPluginPermission("unknownPermission")).toBe(false);
        expect(confirm).not.toHaveBeenCalled();
        expect(recorded).not.toHaveBeenCalled();
    });

    it.each(["unload", "reset"] as const)(
        "cancels an open permission dialog and resolves false immediately on plugin %s",
        async (action) => {
            const { api, plugin } = await makeApi("cancellable-script");
            let resolveConfirm!: (value: boolean) => void;
            confirm.mockReturnValueOnce(new Promise<boolean>((resolve) => (resolveConfirm = resolve)));

            const pending = api.requestPluginPermission("db");
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
            expect(openDialogCancels).toHaveLength(1);
            expect(openDialogCancels[0]).not.toHaveBeenCalled();

            if (action === "unload") {
                await loadV3Plugins([]);
            } else {
                await resetPluginPermissions(plugin.name, plugin.script);
            }

            expect(openDialogCancels[0]).toHaveBeenCalledOnce();
            await expect(pending).resolves.toBe(false);
            // Late resolution after cancel grants nothing.
            resolveConfirm(true);
            await Promise.resolve();
            expect(recorded).not.toHaveBeenCalled();
        },
    );

    it("prompts with embeddingConsent and saves lastGrantTime for periodic reconfirmation", async () => {
        const { api, plugin } = await makeApi("embedding-script");
        confirm.mockResolvedValueOnce(true);

        const granted = await api.createEmbeddingIndex();
        expect(granted).not.toBeNull();
        expect(confirm).toHaveBeenCalledExactlyOnceWith(language.embeddingConsent.replace("{}", plugin.name));
        expect(recorded).toHaveBeenCalledExactlyOnceWith(
            {
                grants: ["h(embedding-script)_embedding"],
                lastGrantTime: { [`${plugin.name}_embedding_lastGrantTime`]: expect.any(Number) },
            },
            expect.any(Function),
        );
    });
});
