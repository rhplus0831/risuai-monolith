import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RESOURCE_EPOCH_HEADER, RESOURCE_KIND } from "../../../../shared/resources.ts";
import { FakeResourceServer } from "./fakeResourceServer";
import { warmMutationGraph } from "./mutationStoresHarness";
import { createResourceSyncLifecycle } from "./resourceSyncLifecycle";
import { materialize } from "./serverKinds";
import { StoreBackedServer } from "./storeBackedServer";

// The save adapter's page lifecycle handlers: a hidden page saves at once, and `beforeunload` asks
// for the browser's warning only while work is unsaved; and the answer to an unload request that
// arrives after the chat's character or work is gone.

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        terminal: vi.fn(async () => undefined),
    },
}));

vi.mock("../serverAuth", () => ({
    authFetch: (path: string, init?: RequestInit) => server.current.fetch(path, init),
    getNodeServerProxyAuth: async () => "signed-token",
}));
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
    language: { resourceReloaded: "reloaded", resourceRestored: "restored" },
    changeLanguage: vi.fn(),
}));
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

type Sync = typeof import("../resourceSync.svelte");
type Client = typeof import("../resourceClient");
type Bootstrap = typeof import("../../bootstrap");
type SettingsViews = typeof import("../settingsViews.svelte");
type ChatModule = typeof import("../chatStore.svelte");
type CharacterStore = typeof import("../characterStore.svelte");
type Selection = typeof import("../selection.svelte");

async function boot() {
    vi.resetModules();
    const fake = new FakeResourceServer();
    // There is no `root` record: the sections and collections are the records the server
    // materializes; the sample edit is `ui.theme`.
    fake.set("presets", "main", [{ name: "p1" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.set("characters", "a", { chaId: "a", name: "Alice", type: "character" });
    await materialize(fake);
    server.current = fake;

    const client: Client = await import("../resourceClient");
    const sync: Sync = await import("../resourceSync.svelte");
    const bootstrap: Bootstrap = await import("../../bootstrap");
    const { settings }: SettingsViews = await import("../settingsViews.svelte");

    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND));
    sync.seedResources(snapshot);
    // The records and the selection (at home), as `loadData` installs them.
    bootstrap.installBootRecords(snapshot);
    fake.requests.length = 0;
    adapters.start(sync);
    await tick();
    await sync.flushResources();
    fake.requests.length = 0;
    return { fake, sync, settings };
}

const adapters = createResourceSyncLifecycle();

beforeAll(() => warmMutationGraph(), 60_000);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.stubGlobal("location", { reload: vi.fn() });
});

afterEach(() => {
    adapters.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close?.();
    server.current = null;
});

const warns = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
};

describe("page lifecycle", () => {
    it("saves at once when the page is hidden, and warns before unload only while work is unsaved", async () => {
        const { fake, settings, sync } = await boot();
        expect(warns()).toBe(false);
        expect(sync.unloadWarning.active).toBe(false);
        settings.ui.theme = "hidden";
        await tick();
        expect(warns()).toBe(true);
        expect(sync.saving.state).toBe(false);
        expect(sync.unloadWarning.active).toBe(true);
        expect(fake.batchCount()).toBe(0);

        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        try {
            document.dispatchEvent(new Event("visibilitychange"));
            // The cycle runs without the 500 ms debounce (never advanced here).
            for (let i = 0; i < 10; i++) {
                await vi.advanceTimersByTimeAsync(1);
            }
        } finally {
            delete (document as any).visibilityState;
        }
        expect(fake.batchCount()).toBe(1);
        expect(fake.data("ui", "main").theme).toBe("hidden");
        expect(warns()).toBe(false);
        expect(sync.unloadWarning.active).toBe(false);
    });

    it("warns before unload while text typed into the popup editor is not saved", async () => {
        const { sync } = await boot();
        const popup = await import("../../popupEditorSession.svelte");
        const saved = popup.startPopupEditorSession("a");
        await tick();
        expect(warns()).toBe(false);

        popup.popUpEditorStore.value = "ab";
        await tick();
        expect(warns()).toBe(true);
        expect(sync.unloadWarning.active).toBe(true);
        popup.popUpEditorStore.value = "a";
        await tick();
        expect(warns()).toBe(false);

        popup.popUpEditorStore.value = "ab";
        popup.closePopupEditorSession(saved.id);
        await tick();
        expect(warns()).toBe(true);
        popup.finishPopupEditorSession(await saved.closed, true);
        await tick();
        expect(warns()).toBe(false);
        expect(sync.unloadWarning.active).toBe(false);
    });

    it("warns before unload while a form's text is kept as an unsaved draft, until it is discarded", async () => {
        await boot();
        const drafts = await import("../../gui/editorDrafts.svelte");
        const form = drafts.createEditorDraftScope();
        form.register(() => ({ label: "Form", base: "a", value: "ab" })).sync();
        form.dispose();
        await tick();
        expect(drafts.editorDrafts.records).toMatchObject([{ value: "ab", state: "preserved" }]);
        expect(warns()).toBe(true);

        drafts.discardEditorDraft(drafts.editorDrafts.records[0].id);
        await tick();
        expect(warns()).toBe(false);
    });
});

describe("a page reload another device asks this host for", () => {
    /** Relays one reload command to this page. Resolves with the reports it sent. */
    async function requestReload(commandId: string) {
        const client: Client = await import("../resourceClient");
        const { hostMode, receiveHostCommand } = await import("../../network/remoteHost");
        const epoch = client.getResourceEpoch();
        const reports: Record<string, unknown>[] = [];
        const send = server.current.fetch.bind(server.current);
        const fetch = vi.spyOn(server.current, "fetch");
        fetch.mockImplementation(async (...args: unknown[]) => {
            const init = args[1] as RequestInit;
            if (!String(args[0]).includes("remote-commands")) return send(...args);
            if (init.method === "GET") {
                return Response.json({ command: { type: "reload", mode: "page" }, attempt: 1, attempted: false });
            }
            const { state, result } = JSON.parse(String(init.body));
            reports.push({ state, ...(result ? { result } : {}) });
            return Response.json({ state, attempt: 1, stopRequested: false });
        });
        hostMode.set(true);
        try {
            await receiveHostCommand({ type: "remoteCommand", epoch, commandId });
        } finally {
            hostMode.set(false);
            fetch.mockRestore();
        }
        return reports;
    }

    it("is not carried out while a plugin storage record is refused, and says why", async () => {
        const { fake, sync } = await boot();
        const { setPluginStorageItem } = await import("../pluginStorageStore.svelte");
        fake.failNext = { status: 400, body: { error: "ops[0]: pluginStorage main: refused" }, times: 1 };
        setPluginStorageItem("notes", "only here");
        await expect(sync.flushResources()).rejects.toMatchObject({ status: 400 });

        expect(await requestReload("while-refused")).toEqual([
            { state: "running" },
            { state: "done", result: { outcome: "notReloaded", reason: "unsavedWork" } },
        ]);
        expect(location.reload).not.toHaveBeenCalled();

        await sync.discardRefused(sync.refusedItems()[0].key);
        expect(await requestReload("once-settled")).toEqual([{ state: "running" }]);
        expect(location.reload).toHaveBeenCalledOnce();
    });

    it("is not carried out while an editor holds unsaved text", async () => {
        await boot();
        const { createEditorDraftScope } = await import("../../gui/editorDrafts.svelte");
        const editor = createEditorDraftScope().register(() => ({ label: "Form", base: "a", value: "ab" }));
        editor.sync();
        await tick();
        expect(await requestReload("while-typing")).toContainEqual({
            state: "done",
            result: { outcome: "notReloaded", reason: "unsavedWork" },
        });
        expect(location.reload).not.toHaveBeenCalled();

        editor.discard();
        await tick();
        await requestReload("once-discarded");
        expect(location.reload).toHaveBeenCalledOnce();
    });

    it("is carried out without a question by the browser while a plugin writes again during each save", async () => {
        const { fake } = await boot();
        const { setPluginStorageItem } = await import("../pluginStorageStore.svelte");
        let writes = 0;
        const write = () => setPluginStorageItem("tick", String(++writes));
        const send = fake.fetch;
        Object.assign(fake, {
            fetch: (...request: Parameters<typeof send>) => {
                if (request[0].includes("/resources/batch")) write();
                return send(...request);
            },
        });
        write();
        await tick();
        const asked: boolean[] = [];
        vi.mocked(location.reload).mockImplementation(() => void asked.push(warns()));
        expect(await requestReload("busy-plugin")).toEqual([{ state: "running" }]);
        expect(asked).toEqual([false]);
    });
});

// An unload request's group leaves the in-flight set when the server confirms its character gone
// (this tab's acknowledged deletion or another writer's) or when an authoritative list discards its
// chat's work; `settleUnloadWork` then ignores the group's late answer instead of holding the
// deleted chat's revision again or queuing its work once more.
describe("a late unload answer after the chat's character or work is gone", () => {
    const refK = { chaId: "c", chatId: "k" };
    const m = (id: string, data: string) => ({ role: "user", data, chatId: id }) as any;
    const chatOf = (id: string, text: string) =>
        ({ id, name: id.toUpperCase(), note: "", localLore: [], message: [m(`${id}-message`, text)] }) as any;

    /**
     * Boots over the real server store with character `c` (chats `k` and `j`), the chat module, and
     * the character module, as `resourceSyncChats.test.ts` does. The keepalive request bypasses
     * `authFetch`. The raw fetch is routed to the fake, and `keepalive` holds each answer. With
     * `keepaliveFails` set the connection drops after the server replies.
     */
    async function bootStore() {
        vi.resetModules();
        const fake = await StoreBackedServer.create();
        fake.set("presets", "main", [{ name: "p1" }]);
        fake.set("modules", "main", []);
        fake.set("plugins", "main", []);
        fake.set("pluginStorage", "main", {});
        fake.store.applyChanges({
            ops: [{ kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                { characterId: "c", chatId: "k", baseRevision: null, ops: [{ op: "create", chat: chatOf("k", "K") }] },
                { characterId: "c", chatId: "j", baseRevision: null, ops: [{ op: "create", chat: chatOf("j", "J") }] },
            ],
        });
        server.current = fake;
        const keepalive: Promise<unknown>[] = [];
        const keepaliveFails = { current: false };
        const rawFetch = vi.fn((path: string, init: RequestInit) => {
            const answer = fake.fetch(path, init);
            const seen = keepaliveFails.current
                ? answer.then(() => {
                      throw new TypeError("Failed to fetch");
                  })
                : answer;
            keepalive.push(seen);
            return seen;
        });
        vi.stubGlobal("fetch", rawFetch);

        const client: Client = await import("../resourceClient");
        const sync: Sync = await import("../resourceSync.svelte");
        const chat: ChatModule = await import("../chatStore.svelte");
        const bootstrap: Bootstrap = await import("../../bootstrap");
        const characterStore: CharacterStore = await import("../characterStore.svelte");
        const selection: Selection = await import("../selection.svelte");

        const snapshot = await fake.readAllWithChats();
        sync.seedResources(snapshot);
        chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
        bootstrap.installBootRecords(snapshot);
        selection.selectCharacter(null);
        chat.initializeChats();
        adapters.start(sync);
        await tick();
        await sync.flushResources();
        fake.requests.length = 0;
        const characters = () => characterStore.characterList() as any[];
        const mirrorIds = () => chat.chatList("c").map((entry) => entry.id);
        return { fake, client, sync, chat, characterStore, rawFetch, keepalive, keepaliveFails, characters, mirrorIds };
    }
    type Booted = Awaited<ReturnType<typeof bootStore>>;

    /** Edits `k` and lets `pagehide` send the edit: the server applies it and holds its answer. */
    async function holdUnloadAnswer(h: Booted) {
        h.chat.setMessageText(refK, "k-message", "unload write");
        h.fake.holdNextBatchResponse = true;
        window.dispatchEvent(new Event("pagehide"));
        expect(h.keepalive).toHaveLength(1);
        expect(new Headers(h.rawFetch.mock.calls[0][1].headers).get(RESOURCE_EPOCH_HEADER)).toBe(h.fake.store.epoch());
        await vi.advanceTimersByTimeAsync(0);
        expect(h.fake.releaseBatchResponse).not.toBeNull();
        expect(h.fake.texts("c", "k")).toEqual(["unload write"]);
        expect(h.chat.hasUnsavedChatWork()).toBe(true);
    }

    /** Lets the held answer reach the page; the request's result callback has run afterwards. */
    async function releaseUnloadAnswer(h: Booted) {
        h.fake.releaseBatchResponse!();
        await h.keepalive[0].catch(() => undefined);
        await vi.advanceTimersByTimeAsync(0);
    }

    it("sends no keepalive for an eligible chat edit on pagehide while the restore notice is open", async () => {
        const { fake, client, chat, rawFetch } = await bootStore();
        alerts.terminal.mockReturnValueOnce(new Promise(() => {}));
        client.prepareUnloadAuth();
        await vi.advanceTimersByTimeAsync(0);
        chat.setMessageText(refK, "k-message", "queued before restore");
        expect(chat.unloadPendingChatWork(client.UNLOAD_BODY_LIMIT)).toHaveLength(1);

        client.epochMismatch("restored-epoch");
        expect(alerts.terminal).toHaveBeenCalledExactlyOnceWith("restored");
        rawFetch.mockClear();
        window.dispatchEvent(new Event("pagehide"));
        expect(rawFetch).not.toHaveBeenCalled();
        expect(fake.texts("c", "k")).toEqual(["K"]);
        expect(location.reload).not.toHaveBeenCalled();
    });

    it("leaves a keepalive group unacknowledged when its success reaches the page after the restore halt", async () => {
        const h = await bootStore();
        alerts.terminal.mockReturnValueOnce(new Promise(() => {}));
        await holdUnloadAnswer(h);
        h.client.epochMismatch("restored-epoch");
        expect(alerts.terminal).toHaveBeenCalledExactlyOnceWith("restored");
        const atHalt = h.chat.heldChatRevision(refK);
        expect(atHalt).not.toBe(h.fake.chat("c", "k")!.revision);
        expect(h.chat.chatHasUnackedWork(refK)).toBe(true);

        await releaseUnloadAnswer(h);
        expect(location.reload).not.toHaveBeenCalled();
        expect(h.chat.heldChatRevision(refK)).toBe(atHalt);
        expect(h.chat.chatHasUnackedWork(refK)).toBe(true);
    });

    /** The late answer changed nothing: no revision of `k`, no work, nothing more sent, no warning. */
    async function expectNothingLeft(h: Booted, batches: number) {
        expect(h.chat.heldChatRevision(refK)).toBeNull();
        expect(h.chat.hasIdleRefresh()).toBe(false);
        expect(h.chat.deferredReloads()).toEqual([]);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(warns()).toBe(false);
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(h.fake.batchCount()).toBe(batches);
    }

    it.each([
        ["succeeded", false],
        ["failed after the server applied it", true],
    ])(
        "ignores the answer of an unload request that %s when this tab's deletion of the character was acknowledged meanwhile: no revision held, nothing queued, and the deletion's flush not held back",
        async (_, fails) => {
            const h = await bootStore();
            h.keepaliveFails.current = fails;
            await holdUnloadAnswer(h);
            expect(warns()).toBe(true);
            expect(h.characterStore.removeCharacter("c")).toBe(true);
            // The deletion goes out and is acknowledged while the unload answer is still in transit;
            // the retired group does not hold the flush barrier.
            expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(h.fake.record("characters", "c")).toBeNull();
            expect(h.fake.chat("c", "k")).toBeNull();
            expect(h.chat.heldChatRevision(refK)).toBeNull();
            expect(h.chat.hasUnsavedChatWork()).toBe(false);
            expect(warns()).toBe(false);
            const batches = h.fake.batchCount();

            // Before the fix the answer held the deleted chat's revision again, and a failed request
            // put its ops back in front of the queue as a resend for a chat the cascade removed.
            await releaseUnloadAnswer(h);
            await expectNothingLeft(h, batches);
            expect(h.characters()).toEqual([]);
            expect(alerts.error).not.toHaveBeenCalled();
        },
    );

    it("ignores the answer when another tab's deletion of the character arrived meanwhile: the request's work was reported as discarded, and no revision comes back", async () => {
        const h = await bootStore();
        const scope = h.sync.beginMutationScope();
        await holdUnloadAnswer(h);
        h.fake.store.delete(h.fake.kind("characters"), "c", h.fake.record("characters", "c")!.revision);
        h.sync.noteRemoteChanges({
            resources: [{ kind: "characters", id: "c", revision: null }],
            chats: [],
            chatOrders: [],
        });
        await vi.advanceTimersByTimeAsync(700);
        // The in-flight group counts as discarded (the request may still answer); its answer then
        // changes nothing.
        expect(await h.sync.flushResources({ scope })).toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(h.characters()).toEqual([]);
        expect(h.chat.heldChatRevision(refK)).toBeNull();
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        const batches = h.fake.batchCount();

        await releaseUnloadAnswer(h);
        await expectNothingLeft(h, batches);
        expect(h.characters()).toEqual([]);
    });

    it("creates a chat re-added under the id while the deletion was in flight at once, without waiting for the unload answer of its deleted incarnation, which then changes nothing", async () => {
        const h = await bootStore();
        await holdUnloadAnswer(h);
        h.fake.holdNextBatch = true;
        expect(h.characterStore.removeCharacter("c")).toBe(true);
        const deleting = h.sync.flushResources();
        await vi.waitFor(() => expect(h.fake.releaseBatch).not.toBeNull());
        h.characterStore.addCharacter({
            chaId: "c",
            name: "Replacement",
            chats: [chatOf("k", "Rewritten transcript")],
        });
        h.fake.releaseBatch!();
        // The acknowledged deletion retires the old `k`'s unload group with the deleted chats, so the
        // replacement's `k` is created with the character in the follow-up cycle (before the fix its
        // create waited for the group in flight under the same key).
        expect(await deleting).toEqual({ discarded: [], refused: [] });
        expect(h.fake.record("characters", "c")!.data.name).toBe("Replacement");
        expect(h.fake.order("c")!.ids).toEqual(["k"]);
        expect(h.fake.texts("c", "k")).toEqual(["Rewritten transcript"]);
        const created = h.fake.chat("c", "k")!.revision;
        expect(h.chat.heldChatRevision(refK)).toBe(created);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        const batches = h.fake.batchCount();

        await releaseUnloadAnswer(h);
        expect(h.chat.heldChatRevision(refK)).toBe(created);
        expect(h.chat.hasIdleRefresh()).toBe(false);
        expect(h.chat.deferredReloads()).toEqual([]);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(warns()).toBe(false);
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(h.fake.batchCount()).toBe(batches);
        expect(h.fake.texts("c", "k")).toEqual(["Rewritten transcript"]);
        expect(h.mirrorIds()).toEqual(["k"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("applies no list over a chat's in-flight unload work (another tab deleted the chat, and a reorder's conflict read the list): the flush waits for the unload answer, the next list read removes the chat, and its revision is not held again", async () => {
        const h = await bootStore();
        const scope = h.sync.beginMutationScope();
        await holdUnloadAnswer(h);
        h.fake.deleteChatForever("c", "k");
        h.chat.reorderChats("c", ["j", "k"]);
        // The list read answered while the unload request is out is not applied: the chat stays.
        const flushing = h.sync.flushResources({ scope });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.mirrorIds()).toContain("k");
        // Once the unload work is answered (acknowledged, so not discarded), a fresh list read removes
        // the chat. The server's order (`[j]`) differs from the sent reorder: that is reported.
        await releaseUnloadAnswer(h);
        expect(await flushing).toEqual({ discarded: ["chats/c"], refused: [] });
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(h.mirrorIds()).toEqual(["j"]);
        expect(h.chat.heldChatRevision(refK)).toBeNull();
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        const batches = h.fake.batchCount();

        await expectNothingLeft(h, batches);
        expect(h.mirrorIds()).toEqual(["j"]);
    });
});
