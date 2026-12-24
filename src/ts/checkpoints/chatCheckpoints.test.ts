// @vitest-environment happy-dom
import { tick } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { Chat } from "../../../shared/database.ts";
import { settleFlush } from "../storage/tests/flushRetry";
import { KINDS, warmMutationGraph } from "../storage/tests/mutationStoresHarness";
import { createResourceSyncLifecycle } from "../storage/tests/resourceSyncLifecycle";
import { CheckpointServer, deferred } from "./tests/checkpointServer";

const mocks = vi.hoisted(() => ({
    authFetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    ensureAuth: vi.fn<typeof import("../storage/serverAuth").ensureAuth>(),
    reloadNotice: vi.fn(),
    terminal: vi.fn<(message: string) => Promise<void>>(),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: mocks.authFetch,
        ensureAuth: mocks.ensureAuth,
    }),
);
vi.mock("../alert", async () =>
    (await import("../tests/alertMock")).createAlertMock({
        alertReloadNotice: mocks.reloadNotice,
        alertTerminal: mocks.terminal,
    }),
);
vi.mock("../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../globalApi.svelte", async () => (await import("../tests/globalApiMock")).createGlobalApiMock());

const ref = { chaId: "character/one", chatId: "chat/one" };
const address = { characterId: ref.chaId, chatId: ref.chatId };
const savedStory = {
    message: [{ chatId: "reply", role: "char", data: "At the fork" }],
    note: "Before the journey",
    localLore: [
        {
            key: "gate",
            secondkey: "",
            content: "The gate is closed",
            comment: "Gate",
            alwaysActive: true,
            insertorder: 1,
            mode: "normal",
            selective: false,
        },
    ],
    scriptstate: { stage: "fork" },
    hypaV3Data: { summaries: [{ text: "Reached the fork", chatMemos: ["reply"], isImportant: false }], categories: [] },
} satisfies Partial<Chat>;
const initialChat: Chat = {
    id: ref.chatId,
    name: "Journey",
    ...savedStory,
    bindedPersona: "old-persona",
    promptPresetId: "old-prompt",
    modelPresetId: "old-model",
    togglePresetId: "old-toggles",
    GLGlobalVariables: { bonus: "saved", toggle_light: "0" },
};
const currentBinding = {
    bindedPersona: "current-persona",
    promptPresetId: "current-prompt",
    modelPresetId: "current-model",
    togglePresetId: "current-toggles",
};
let server: CheckpointServer;
let tab: Awaited<ReturnType<typeof bootTab>>;

/** Independent module instances represent tabs, while both transports share the same server. */
async function bootTab(options: { summaries?: boolean } = {}) {
    vi.resetModules();
    const client = await import("../storage/resourceClient");
    const sync = await import("../storage/resourceSync.svelte");
    const chat = await import("../storage/chatStore.svelte");
    const bootstrap = await import("../bootstrap");
    const selection = await import("../storage/selection.svelte");
    const checkpoints = await import("./chatCheckpoints.svelte");
    const { language } = await import("src/lang");
    const snapshot = options.summaries
        ? await client.readKinds(KINDS, { chatSummaries: true })
        : await server.resources.readAllWithChats();
    sync.seedResources(snapshot);
    chat.seedChats((options.summaries ? snapshot.chatSummaries : snapshot.chats) ?? [], snapshot.chatOrders ?? []);
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter(null);
    chat.initializeChats();
    adapters.start(sync);
    await tick();
    await sync.flushResources();
    return { client, sync, chat, checkpoints, language };
}

function remoteEdit(ops: ChatOp[]) {
    return server.resources.chatBatch([
        { ...address, baseRevision: server.resources.chat(ref.chaId, ref.chatId)!.revision, ops },
    ]);
}

async function checkpointThenChange() {
    const saved = await tab.checkpoints.saveCheckpoint(ref, "Fork");
    expect(saved.status).toBe("ok");
    if (saved.status !== "ok") throw new Error("Checkpoint setup failed");
    tab.chat.setMessageText(ref, "reply", "Past the fork");
    tab.chat.setChatMeta(ref, {
        ...currentBinding,
        note: "After the journey",
        localLore: [],
        scriptstate: { stage: "ending" },
        hypaV3Data: { summaries: [], categories: [] },
        GLGlobalVariables: { bonus: "later", ephemeral: "remove on load", toggle_light: "1", toggle_new: "kept" },
    });
    await tab.sync.flushResources();
    return saved.checkpoint;
}

const checkpointRequests = (operation: string) => server.requests.filter((r) => r.path.endsWith(`/${operation}`));
const loadAnswer = () => server.answers.findLast((r) => r.path.endsWith("/load"))!.result;
const texts = (client = tab) => client.chat.findChat(ref)!.message.map((message) => message.data);
/** The notice of a refused message edit, which carries the text here: no recovered changes without Web Locks. */
const refusedEditNotice = ({ language }: typeof tab, text: string) => {
    const { notice, messageText, notKept } = language.chatChangesRefused;
    return `${notice(initialChat.name, `- ${messageText}`)}\n\n${notKept(text)}`;
};

function holdLoadBody() {
    const fetch = mocks.authFetch.getMockImplementation()!;
    const body = deferred<unknown>();
    const json = vi.fn(() => body.promise);
    mocks.authFetch.mockImplementation(async (path, init, options) => {
        const response = await fetch(path, init, options);
        if (path === "/api/chat-checkpoints/load") vi.spyOn(response, "json").mockImplementation(json);
        return response;
    });
    return { body, json };
}

const adapters = createResourceSyncLifecycle();

beforeAll(() => warmMutationGraph(() => import("./chatCheckpoints.svelte")), 60_000);
beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.stubGlobal("location", { reload: vi.fn() });
    mocks.authFetch.mockReset();
    mocks.ensureAuth.mockReset().mockResolvedValue();
    mocks.reloadNotice.mockReset();
    mocks.terminal.mockReset().mockResolvedValue();
    server = await CheckpointServer.create();
    mocks.authFetch.mockImplementation((path, init, options) => {
        options?.beforeDispatch?.();
        return server.fetch(path, init);
    });
    const resources = server.resources;
    resources.set("presets", "main", [{ name: "Default" }]);
    resources.set("modules", "main", []);
    resources.set("plugins", "main", []);
    resources.set("pluginStorage", "main", {});
    resources.store.applyChanges({
        ops: [{ kind: resources.kind("characters"), id: ref.chaId, baseRevision: null, data: { chaId: ref.chaId } }],
        chats: [
            { ...address, baseRevision: null, ops: [{ op: "create", chat: initialChat }] },
            ...["second", "third"].map((chatId) => ({
                characterId: ref.chaId,
                chatId,
                baseRevision: null,
                ops: [{ op: "create", chat: { name: chatId, message: [], note: "", localLore: [] } }],
            })),
        ],
    });
    tab = await bootTab();
    resources.requests.length = 0;
    mocks.authFetch.mockClear();
});
afterEach(() => {
    adapters.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    server?.close();
});

describe("checkpoint request deadlines", () => {
    it("bounds list, policy, save, rename, and delete requests at 30 seconds", async () => {
        const checkpoint = await checkpointThenChange();
        const fetch = mocks.authFetch.getMockImplementation()!;
        const answer = deferred<Response>();
        mocks.authFetch.mockImplementation((path, init, options) => {
            if (!path.startsWith("/api/chat-checkpoints")) return fetch(path, init, options);
            options?.beforeDispatch?.();
            return answer.promise;
        });
        const checkpoints = tab.checkpoints;
        const settled = vi.fn();
        const pending = Object.entries({
            list: checkpoints.listCheckpoints(ref),
            readPolicy: checkpoints.readCheckpointPolicy(ref),
            writePolicy: checkpoints.writeCheckpointPolicy(ref, null),
            save: checkpoints.saveCheckpoint(ref, "Second checkpoint"),
            rename: checkpoints.renameCheckpoint(ref, checkpoint, "New name"),
            delete: checkpoints.deleteCheckpoint(ref, checkpoint),
        }).map(async ([operation, result]) => settled(operation, await result));
        try {
            await vi.advanceTimersByTimeAsync(29_999);
            expect(settled).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            const requestFailure = { status: "error", reason: "request" };
            expect(Object.fromEntries(settled.mock.calls)).toEqual({
                list: requestFailure,
                readPolicy: { status: "unavailable" },
                writePolicy: requestFailure,
                save: requestFailure,
                rename: requestFailure,
                delete: requestFailure,
            });
        } finally {
            answer.resolve(new Response(null, { status: 503 }));
            await Promise.all(pending);
        }
    });

    it("re-reads after a silent restore times out and allows Save As in another chat", async () => {
        const checkpoint = await checkpointThenChange();
        const held = server.holdLoad("answer");
        const readAnswer = deferred();
        const holdRead = vi.fn(() => readAnswer.promise);
        const fetch = mocks.authFetch.getMockImplementation()!;
        mocks.authFetch.mockImplementation(async (path, init, options) => {
            const response = await fetch(path, init, options);
            if (path === "/api/resources/read") await holdRead();
            return response;
        });
        const settled = vi.fn();
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id).then(settled);
        try {
            await held.entered;
            await vi.advanceTimersByTimeAsync(29_999);
            expect(settled).not.toHaveBeenCalled();
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(true);
            expect(texts()).toEqual(["Past the fork"]);

            await vi.advanceTimersByTimeAsync(1);
            expect(holdRead).toHaveBeenCalledOnce();
            // The load's own read still has a full minute after the checkpoint request times out.
            await vi.advanceTimersByTimeAsync(59_999);
            expect(holdRead).toHaveBeenCalledOnce();
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(true);
            expect(settled).not.toHaveBeenCalled();

            readAnswer.resolve();
            await vi.advanceTimersByTimeAsync(0);
            expect(settled).toHaveBeenCalledExactlyOnceWith({ status: "unknown" });
            expect(texts()).toEqual(["At the fork"]);
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(false);

            const other = { chaId: ref.chaId, chatId: "second" };
            expect(await tab.checkpoints.saveCheckpoint(other, "Another chat's checkpoint")).toMatchObject({
                status: "ok",
                checkpoint: { name: "Another chat's checkpoint" },
            });
        } finally {
            readAnswer.resolve();
            held.release();
            await loading;
        }
    });

    it("reports refresh-pending when a restore gets 200 headers but its body misses the same deadline", async () => {
        const checkpoint = await checkpointThenChange();
        const headers = server.holdLoad("answer");
        const { body, json } = holdLoadBody();
        const settled = vi.fn();
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id).then(settled);
        try {
            await headers.entered;
            await vi.advanceTimersByTimeAsync(20_000);
            headers.release();

            await vi.advanceTimersByTimeAsync(9_999);
            expect(json).toHaveBeenCalledOnce();
            expect(settled).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toHaveBeenCalledExactlyOnceWith({
                status: "refresh-pending",
                chatRevision: null,
                safety: null,
            });
            expect(texts()).toEqual(["At the fork"]);
        } finally {
            headers.release();
            body.resolve({});
            await loading;
        }
    });

    it("ignores a late restore body that would otherwise halt on an epoch mismatch", async () => {
        const checkpoint = await checkpointThenChange();
        const { body, json } = holdLoadBody();
        const beforeReload = vi.fn();
        tab.sync.beforeRestoreReload(beforeReload);
        const settled = vi.fn();
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id).then(settled);
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(json).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(30_000);
            const expected = { status: "refresh-pending", chatRevision: null, safety: null };
            expect(settled).toHaveBeenCalledExactlyOnceWith(expected);

            const revision = tab.chat.heldChatRevision(ref);
            remoteEdit([{ op: "setText", id: "reply", text: "Edited after the readback" }]);
            body.resolve({ ...loadAnswer().body, epoch: "another-epoch" });
            await vi.advanceTimersByTimeAsync(0);

            expect(settled).toHaveBeenCalledExactlyOnceWith(expected);
            expect(beforeReload).not.toHaveBeenCalled();
            expect(tab.chat.heldChatRevision(ref)).toBe(revision);
            expect(texts()).toEqual(["At the fork"]);
        } finally {
            body.resolve({});
            await loading;
        }
    });

    it("waits for sign-in before starting the checkpoint deadline", async () => {
        const signIn = deferred();
        mocks.ensureAuth.mockReturnValueOnce(signIn.promise);
        const settled = vi.fn();
        const listing = tab.checkpoints.listCheckpoints(ref).then(settled);
        try {
            await vi.advanceTimersByTimeAsync(60_000);
            expect(settled).not.toHaveBeenCalled();
            expect(server.requests).toHaveLength(0);
        } finally {
            signIn.resolve();
            await listing;
        }
        expect(settled).toHaveBeenCalledExactlyOnceWith({ status: "ok", checkpoints: [] });
    });
});

describe("chat checkpoints over the server store", () => {
    it.each([true, false])(
        "keeps an unloaded list edit's old base through loading (checkpoint restored: %s)",
        async (restored) => {
            tab.chat.setChatMeta(ref, { fmIndex: 1 });
            const saved = await tab.checkpoints.saveCheckpoint(ref, "First greeting");
            if (saved.status !== "ok") throw new Error("Checkpoint setup failed");
            remoteEdit([{ op: "meta", set: { fmIndex: 2 } }]);
            const olderTab = await bootTab({ summaries: true });
            expect(olderTab.chat.findChat(ref)).toBeUndefined();
            const baseRevision = server.resources.chat(ref.chaId, ref.chatId)!.revision;
            olderTab.chat.setChatMeta(ref, { fmIndex: 3 });
            if (restored) {
                const loadingTab = await bootTab();
                expect(await loadingTab.checkpoints.loadCheckpoint(ref, saved.checkpoint.id)).toMatchObject({
                    status: "loaded",
                });
            } else {
                // An ordinary intervening write also makes the edit's base stale, but raises no floor.
                remoteEdit([{ op: "meta", set: { note: "Changed in another tab" } }]);
            }
            expect(server.resources.chat(ref.chaId, ref.chatId)!.revision).not.toBe(baseRevision);
            await olderTab.chat.ensureChatLoaded(ref);
            server.resources.requests.length = 0;
            mocks.reloadNotice.mockClear();

            expect(await olderTab.sync.flushResources()).toEqual({
                discarded: restored ? [`chats/${ref.chaId}/${ref.chatId}`] : [],
                refused: [],
            });
            expect(server.resources.batchBodies()[0].chats[0]).toMatchObject({ ...address, baseRevision });
            expect(server.resources.chat(ref.chaId, ref.chatId)!.data.fmIndex).toBe(restored ? 1 : 3);
            if (restored) expect(mocks.reloadNotice).toHaveBeenCalledWith(olderTab.language.resourceReloaded);
            else expect(mocks.reloadNotice).not.toHaveBeenCalled();
        },
    );

    it("keeps a lost create replay through a collection read so later edits cannot cross a checkpoint restore floor", async () => {
        const created = { chaId: ref.chaId, chatId: "created" };
        tab.chat.createChat(ref.chaId, {
            id: created.chatId,
            name: "Created",
            message: [],
            note: "",
            localLore: [],
            fmIndex: 1,
        });
        server.resources.dropNextBatchResponse = true;
        // The create's answer is lost; the flush waits out its backoff while the other tab works.
        const flushing = tab.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(server.resources.batchCount()).toBe(1);
        const lost = server.resources.batchBodies()[0].chats[0];
        const loadingTab = await bootTab();
        const saved = await loadingTab.checkpoints.saveCheckpoint(created, "First greeting");
        if (saved.status !== "ok") throw new Error("Checkpoint setup failed");
        loadingTab.chat.setChatMeta(created, { fmIndex: 2 });
        await loadingTab.sync.flushResources();
        expect(await loadingTab.checkpoints.loadCheckpoint(created, saved.checkpoint.id)).toMatchObject({
            status: "loaded",
        });

        // The edits below come after the flush began: their discards are reported within this scope.
        const scope = tab.sync.beginMutationScope();
        tab.chat.setChatMeta(created, { fmIndex: 3 });
        const sibling = { chaId: ref.chaId, chatId: "second" };
        tab.chat.setChatMeta(sibling, { note: "Edit on a deleted sibling" });
        server.resources.deleteChatForever(sibling.chaId, sibling.chatId);
        server.resources.requests.length = 0;
        mocks.reloadNotice.mockClear();

        // The flush's retry: the sibling's conflict rolls back the replay batch and requires an
        // authoritative collection read, which runs in the background queue. Whether the replay goes
        // before or after that read, it goes exactly as lost (its id, ops, and base, with `retry`):
        // seeing the created id in the list never acknowledges its lost answer.
        await settleFlush(flushing);
        const result = await tab.sync.flushResources({ scope });
        expect(result.discarded.sort()).toEqual(
            [`chats/${created.chaId}/${created.chatId}`, `chats/${sibling.chaId}/${sibling.chatId}`].sort(),
        );
        await vi.advanceTimersByTimeAsync(1000);
        const readIndex = server.resources.requests.findIndex((request) =>
            request.body?.chatSummaryCollections?.includes(ref.chaId),
        );
        expect(readIndex).toBeGreaterThan(0);
        const replay = server.resources.requests
            .flatMap((request) => request.body?.chats ?? [])
            .find((group) => group.chatId === created.chatId && group.retry);
        expect(replay).toEqual({ ...lost, retry: true });
        expect(server.resources.chat(created.chaId, created.chatId)!.data.fmIndex).toBe(1);
        expect(mocks.reloadNotice).toHaveBeenCalledWith(tab.language.resourceReloaded);
    });

    it("persists policy changes through the service and refuses a missing chat", async () => {
        const policy = { autoEvery: 2, autoKeep: 3 };
        expect(await tab.checkpoints.readCheckpointPolicy(ref)).toEqual({ status: "available", policy: null });
        expect(await tab.checkpoints.writeCheckpointPolicy(ref, policy)).toEqual({ status: "ok", policy });
        expect(server.service.readPolicy({ body: address })).toEqual({
            status: 200,
            body: { epoch: server.store.epoch(), policy },
        });
        expect(await tab.checkpoints.readCheckpointPolicy(ref)).toEqual({ status: "available", policy });
        expect(await tab.checkpoints.writeCheckpointPolicy(ref, null)).toEqual({ status: "ok", policy: null });
        expect(server.service.readPolicy({ body: address }).body.policy).toBeNull();

        const missing = { ...address, chatId: "missing" };
        const query = new URLSearchParams(missing);
        const read = await server.fetch(`/api/chat-checkpoints/policy?${query}`);
        expect(read.status).toBe(404);
        expect(await read.json()).toEqual({ error: "Chat or checkpoint not found" });
        const write = await server.fetch("/api/chat-checkpoints/policy", {
            method: "PUT",
            headers: { "x-resource-epoch": server.store.epoch() },
            body: JSON.stringify({ ...missing, ...policy }),
        });
        expect(write.status).toBe(404);
        expect(await write.json()).toEqual({ error: "Chat or checkpoint not found" });
    });

    it("saves pending message edits before capturing the checkpoint", async () => {
        tab.chat.setMessageText(ref, "reply", "Unsaved draft at the fork");
        expect(server.resources.texts(ref.chaId, ref.chatId)).toEqual(["At the fork"]);
        const result = await tab.checkpoints.saveCheckpoint(ref, "My draft");
        expect(result.status).toBe("ok");
        if (result.status !== "ok") throw new Error("Save failed");
        expect(server.store.checkpoints.compose(ref.chaId, ref.chatId, result.checkpoint.id)?.message).toEqual([
            { chatId: "reply", role: "char", data: "Unsaved draft at the fork" },
        ]);
        expect(checkpointRequests("save")).toHaveLength(1);
        expect(checkpointRequests("save")[0]).toMatchObject({
            method: "POST",
            epoch: server.store.epoch(),
            body: { ...address, name: "My draft" },
        });
    });

    it("rejects deleting a checkpoint with another checkpoint's revision", async () => {
        const first = await tab.checkpoints.saveCheckpoint(ref, "First");
        const second = await tab.checkpoints.saveCheckpoint(ref, "Second");
        if (first.status !== "ok" || second.status !== "ok") throw new Error("Checkpoint setup failed");

        const result = await tab.checkpoints.deleteCheckpoint(ref, {
            id: first.checkpoint.id,
            revision: second.checkpoint.revision,
        });
        expect(result).toEqual({ status: "error", reason: "conflict" });
        expect(await tab.checkpoints.listCheckpoints(ref)).toEqual({
            status: "ok",
            checkpoints: expect.arrayContaining([first.checkpoint, second.checkpoint]),
        });
    });

    it("refuses a checkpoint save when a feed lock arrives during the flush", async () => {
        const flushing = deferred();
        const flushed = deferred<Awaited<ReturnType<typeof tab.sync.flushResources>>>();
        vi.spyOn(tab.sync, "flushResources").mockImplementationOnce(() => {
            flushing.resolve();
            return flushed.promise;
        });
        const saving = tab.checkpoints.saveCheckpoint(ref, "While a reply starts");
        await flushing.promise;
        tab.chat.noteRemoteStreaming([
            {
                characterId: ref.chaId,
                id: ref.chatId,
                streaming: [{ messageId: "reply", generationId: "remote-job", seq: 1 }],
            },
        ]);
        flushed.resolve({ discarded: [], refused: [] });

        expect(await saving).toEqual({ status: "not-sent", reason: "generating" });
        expect(server.requests).toHaveLength(0);
    });

    it.each(["this chat", "its owner's chat order"])(
        "does not save a checkpoint when the flush discards %s",
        async (target) => {
            if (target === "this chat") {
                tab.chat.replaceChat(ref, { ...initialChat, note: "Local replacement" });
                remoteEdit([{ op: "setText", id: "reply", text: "Changed elsewhere" }]);
            } else {
                tab.chat.reorderChats(ref.chaId, ["second", ref.chatId, "third"]);
                server.store.applyChanges({
                    chatOrders: [
                        {
                            characterId: ref.chaId,
                            baseRevision: server.resources.order(ref.chaId)!.revision,
                            ids: ["third", "second", ref.chatId],
                        },
                    ],
                });
            }
            const result = await settleFlush(tab.checkpoints.saveCheckpoint(ref, "Must not capture discarded work"));
            expect(mocks.reloadNotice).toHaveBeenCalledWith(tab.language.resourceReloaded);
            expect(result).toEqual({ status: "not-sent", reason: "discarded" });
            expect(checkpointRequests("save")).toHaveLength(0);
            expect(server.store.checkpoints.list(ref.chaId, ref.chatId)).toEqual([]);
        },
    );

    it("loads story state into the mirror while retaining current bindings and toggles and adopting the answer revision", async () => {
        const checkpoint = await checkpointThenChange();
        const result = await tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        expect(result).toMatchObject({ status: "loaded", chatRevision: loadAnswer().body.chatRevision });
        expect(tab.chat.findChat(ref)).toMatchObject({
            ...savedStory,
            ...currentBinding,
            GLGlobalVariables: { bonus: "saved", toggle_light: "1", toggle_new: "kept" },
        });
        expect(tab.chat.findChat(ref)!.GLGlobalVariables).not.toHaveProperty("ephemeral");
        expect(tab.chat.heldChatRevision(ref)).toBe(loadAnswer().body.chatRevision);
        expect(checkpointRequests("load")).toHaveLength(1);
    });

    it("shows the restored tail when the historical window starts past the checkpoint's end", async () => {
        const checkpoint = await checkpointThenChange();
        tab.chat.appendMessage(
            ref,
            Array.from({ length: 220 }, (_, i) => ({ role: "user" as const, data: "Row", chatId: `m${i}` })),
        );
        await tab.sync.flushResources();
        tab = await bootTab({ summaries: true });
        await tab.chat.ensureChatWindowLoaded(ref);
        expect(await tab.chat.loadChatWindow(ref, { messageId: "m100", limit: 30 })).toBe(true);
        expect(tab.chat.chatWindow(ref)).toMatchObject({ hasOlder: true, hasNewer: true });
        server.resources.requests.length = 0;

        const result = await tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        expect(result).toMatchObject({ status: "loaded", chatRevision: loadAnswer().body.chatRevision });
        expect(tab.chat.isChatBehind(ref)).toBe(false);
        expect(texts()).toEqual(["At the fork"]);
        expect(tab.chat.findChat(ref)?.note).toBe(savedStory.note);
        expect(tab.chat.chatWindow(ref)).toMatchObject({
            startIndex: 0,
            totalMessages: 1,
            hasOlder: false,
            hasNewer: false,
            omittedMeta: ["memos", "oocLog"],
        });
        expect(server.resources.requests.flatMap(({ body }) => body?.chats ?? [])).toEqual([]);
    });

    it.each(["answer first", "feed read first", "feed read settled", "feed read superseded"])(
        "shares a window read for the restored tail while its feed notice is current (%s)",
        async (order) => {
            tab.chat.replaceChat(ref, {
                ...initialChat,
                message: [
                    ...Array.from({ length: 99 }, (_, i) => ({ role: "user" as const, chatId: `m${i}`, data: "Row" })),
                    ...initialChat.message,
                ],
            });
            const checkpoint = await checkpointThenChange();
            tab = await bootTab({ summaries: true });
            await tab.chat.ensureChatWindowLoaded(ref);
            const window = tab.chat.chatWindow(ref);
            expect(window).toMatchObject({ startIndex: 70, totalMessages: 100, hasNewer: false });
            const answer = server.holdLoad("answer");
            const notice = () => {
                const { revision } = server.resources.chat(ref.chaId, ref.chatId)!;
                tab.sync.noteRemoteChanges({
                    resources: [],
                    chats: [{ characterId: ref.chaId, id: ref.chatId, revision, trashedAt: null }],
                    chatOrders: [],
                });
            };
            const edited = order === "feed read superseded";
            const release = deferred();
            const fetch = mocks.authFetch.getMockImplementation()!;
            mocks.authFetch.mockImplementation(async (path, init, options) => {
                const response = await fetch(path, init, options);
                if (path === "/api/resources/read" && JSON.parse(String(init?.body)).chatWindows) await release.promise;
                return response;
            });
            server.resources.requests.length = 0;
            const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
            try {
                await answer.entered;
                if (order === "feed read settled") release.resolve();
                if (order === "answer first") {
                    answer.release();
                    await vi.advanceTimersByTimeAsync(0);
                }
                notice();
                await vi.advanceTimersByTimeAsync(100);
                if (edited) {
                    remoteEdit([{ op: "setText", id: "reply", text: "Edited after restore" }]);
                    notice();
                }
                answer.release();
                await vi.advanceTimersByTimeAsync(0);
            } finally {
                answer.release();
                release.resolve();
            }
            expect(await loading).toMatchObject({ status: "loaded", chatRevision: loadAnswer().body.chatRevision });
            expect(texts().at(-1)).toBe(edited ? "Edited after restore" : "At the fork");
            await vi.advanceTimersByTimeAsync(1000);
            const reads = server.resources.requests.filter(({ path }) => path === "/api/resources/read");
            expect(reads.map(({ body }) => body.chatWindows?.[0]?.tailFromMessageId ?? "whole")).toEqual(
                edited ? ["m70", "m70"] : ["m70"],
            );
            expect(tab.chat.chatWindow(ref)).toEqual(window);
            expect(tab.chat.isChatBehind(ref)).toBe(false);
        },
    );

    it("requires fresh consent when the card loses another entry and keeps the chat revision that was confirmed", async () => {
        const entries = ["West", "East"].map((comment) => ({ ...savedStory.localLore[0], id: comment, comment }));
        const setCard = (globalLore: typeof entries) =>
            server.resources.set("characters", ref.chaId, { chaId: ref.chaId, globalLore });
        setCard(entries);
        tab.chat.setChatMeta(ref, { loreOverrides: entries.map((entry) => ({ entry, off: false })) });
        const checkpoint = await checkpointThenChange();
        tab.chat.setChatMeta(ref, { loreOverrides: [] });
        await tab.sync.flushResources();
        setCard([entries[0]]);
        const load = tab.checkpoints.loadCheckpoint;
        const first = await load(ref, checkpoint.id);
        expect(first).toMatchObject({ status: "orphaned", names: ["East"] });
        if (first.status !== "orphaned") throw new Error("Expected a warning");
        setCard([]);
        const second = await load(ref, checkpoint.id, first.confirmation);
        expect(second).toMatchObject({ status: "orphaned", names: ["West", "East"] });
        if (second.status !== "orphaned") throw new Error("Expected a new warning");
        expect(texts()).toEqual(["Past the fork"]);
        tab.chat.setMessageText(ref, "reply", "Changed during confirmation");
        expect(await load(ref, checkpoint.id, second.confirmation)).toEqual({ status: "error", reason: "conflict" });
        expect(texts()).toEqual(["Changed during confirmation"]);
        const third = await load(ref, checkpoint.id);
        if (third.status !== "orphaned") throw new Error("Expected a warning");
        expect(await load(ref, checkpoint.id, third.confirmation)).toMatchObject({ status: "loaded" });
        expect(texts()).toEqual(["At the fork"]);
        expect(tab.chat.findChat(ref)!.loreOverrides).toEqual([]);
    });

    it("reports a committed load and displays a newer remote edit after the held answer", async () => {
        const checkpoint = await checkpointThenChange();
        const held = server.holdLoad("answer");
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        try {
            await held.entered;
            expect(loadAnswer().status).toBe(200);
            remoteEdit([{ op: "setText", id: "reply", text: "Edited after the load committed" }]);
        } finally {
            held.release();
        }
        expect(await loading).toMatchObject({ status: "loaded", chatRevision: loadAnswer().body.chatRevision });
        expect(texts()).toEqual(["Edited after the load committed"]);
    });

    it("refuses to save while a committed load answer is still pending", async () => {
        const checkpoint = await checkpointThenChange();
        const held = server.holdLoad("answer");
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        try {
            await held.entered;
            expect(loadAnswer().status).toBe(200);
            const savesBefore = checkpointRequests("save").length;
            expect(await tab.checkpoints.saveCheckpoint(ref, "During the load")).toEqual({
                status: "not-sent",
                reason: "busy",
            });
            expect(checkpointRequests("save")).toHaveLength(savesBefore);
        } finally {
            held.release();
            await loading;
        }
    });

    it("releases the load guard at the save deadline without sending a checkpoint request", async () => {
        const checkpoint = await checkpointThenChange();
        const warnsBeforeUnload = () => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };
        const resources = server.resources;
        resources.holdNextBatchResponse = true;
        tab.chat.setMessageText(ref, "reply", "Newer local edit");
        const settled = vi.fn();
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id).then(settled);
        try {
            await vi.advanceTimersByTimeAsync(29_999);
            expect(resources.releaseBatchResponse).not.toBeNull();
            expect(resources.texts(ref.chaId, ref.chatId)).toEqual(["Newer local edit"]);
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(true);
            expect(settled).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toHaveBeenCalledExactlyOnceWith({ status: "not-sent", reason: "saveFailed" });
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(false);
            expect(checkpointRequests("load")).toHaveLength(0);
            expect(warnsBeforeUnload()).toBe(true);
        } finally {
            resources.releaseBatchResponse?.();
            await loading;
            await tab.sync.flushResources();
        }
        expect(checkpointRequests("load")).toHaveLength(0);
        expect(texts()).toEqual(["Newer local edit"]);
        expect(warnsBeforeUnload()).toBe(false);
    });

    it("discards another tab's queued pre-load text edit with a reload notice and shows the loaded chat", async () => {
        const checkpoint = await checkpointThenChange();
        const olderTab = tab;
        const oldRevision = olderTab.chat.heldChatRevision(ref);
        olderTab.chat.setMessageText(ref, "reply", "Queued in the other tab");
        const loadingTab = await bootTab();
        const loaded = await loadingTab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        expect(loaded.status).toBe("loaded");
        expect(texts(loadingTab)).toEqual(["At the fork"]);
        expect(olderTab.chat.heldChatRevision(ref)).toBe(oldRevision);
        const flushed = await olderTab.sync.flushResources();
        expect(flushed.discarded).toContain(`chats/${ref.chaId}/${ref.chatId}`);
        expect(server.resources.batchBodies().at(-1).chats[0]).toMatchObject({
            ...address,
            baseRevision: oldRevision,
            ops: [{ op: "setText", id: "reply", text: "Queued in the other tab" }],
        });
        expect(mocks.reloadNotice).toHaveBeenCalledWith(refusedEditNotice(olderTab, "Queued in the other tab"));
        expect(texts(olderTab)).toEqual(["At the fork"]);
        expect(server.resources.texts(ref.chaId, ref.chatId)).toEqual(["At the fork"]);
        expect(olderTab.chat.heldChatRevision(ref)).toBe(loadAnswer().body.chatRevision);
    });

    it("reports a committed load as refresh pending until an edit made during the held answer is discarded", async () => {
        const checkpoint = await checkpointThenChange();
        const oldRevision = tab.chat.heldChatRevision(ref);
        const held = server.holdLoad("answer");
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        try {
            await held.entered;
            expect(loadAnswer().status).toBe(200);
            expect(server.resources.texts(ref.chaId, ref.chatId)).toEqual(["At the fork"]);
            expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(true);
            tab.chat.setMessageText(ref, "reply", "Typed while the answer was delayed");
        } finally {
            held.release();
        }
        expect(await loading).toMatchObject({
            status: "refresh-pending",
            chatRevision: loadAnswer().body.chatRevision,
        });
        expect(tab.chat.heldChatRevision(ref)).toBe(oldRevision);
        expect(texts()).toEqual(["Typed while the answer was delayed"]);
        expect(mocks.reloadNotice).not.toHaveBeenCalled();
        const flushed = await tab.sync.flushResources();
        expect(flushed.discarded).toContain(`chats/${ref.chaId}/${ref.chatId}`);
        expect(mocks.reloadNotice).toHaveBeenCalledWith(refusedEditNotice(tab, "Typed while the answer was delayed"));
        expect(texts()).toEqual(["At the fork"]);
        expect(tab.chat.heldChatRevision(ref)).toBe(loadAnswer().body.chatRevision);
        expect(checkpointRequests("load")).toHaveLength(1);
        expect(get(tab.checkpoints.checkpointLoadBusy)).toBe(false);
    });

    it("reports a conflict and keeps an edit that commits before the held load request", async () => {
        const checkpoint = await checkpointThenChange();
        const held = server.holdLoad("request");
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        try {
            await held.entered;
            remoteEdit([{ op: "setText", id: "reply", text: "Won the race" }]);
        } finally {
            held.release();
        }
        expect(await loading).toEqual({ status: "error", reason: "conflict" });
        expect(loadAnswer().status).toBe(409);
        expect(texts()).toEqual(["Won the race"]);
        expect(server.resources.texts(ref.chaId, ref.chatId)).toEqual(["Won the race"]);
        expect(server.store.checkpoints.list(ref.chaId, ref.chatId)?.map((row) => row.kind)).toEqual(["manual"]);
        expect(checkpointRequests("load")).toHaveLength(1);
    });

    it("refreshes the chat and reports a definite conflict when a checkpoint load is refused as trashed", async () => {
        const checkpoint = await checkpointThenChange();
        const held = server.holdLoad("request");
        const loading = tab.checkpoints.loadCheckpoint(ref, checkpoint.id);
        let revision: string | null = null;
        try {
            await held.entered;
            const current = server.resources.chat(ref.chaId, ref.chatId)!;
            const answer = server.store.changeChatTrash(
                "trash",
                { ...address, revision: current.revision },
                server.store.epoch(),
                server.resources.chatHeld,
            );
            expect(answer).toMatchObject({ trashedAt: expect.any(Number) });
            revision = answer.revision;
        } finally {
            held.release();
        }
        const result = await loading;
        expect(loadAnswer()).toEqual({ status: 409, body: { reason: "chatTrashed", revision } });
        expect(tab.chat.isActiveChat(ref)).toBe(false);
        expect(result).toEqual({ status: "error", reason: "conflict" });
    });

    it("halts on an epoch mismatch and sends nothing after the reload notice", async () => {
        const acknowledge = deferred();
        mocks.terminal.mockReturnValue(acknowledge.promise);
        const beforeReload = vi.fn();
        tab.sync.beforeRestoreReload(beforeReload);
        tab.client.setResourceEpoch("obsolete-epoch");
        await expect(tab.checkpoints.saveCheckpoint(ref, "Wrong epoch")).rejects.toBeInstanceOf(
            tab.client.ResourceEpochMismatchError,
        );
        expect(server.answers.at(-1)?.result.status).toBe(412);
        expect(beforeReload).toHaveBeenCalledOnce();
        expect(mocks.terminal).toHaveBeenCalledExactlyOnceWith(tab.language.resourceRestored);
        expect(location.reload).not.toHaveBeenCalled();
        const sent = server.requests.length + server.resources.requests.length;
        expect(await tab.checkpoints.saveCheckpoint(ref, "After halt")).toMatchObject({ status: "not-sent" });
        expect(server.requests.length + server.resources.requests.length).toBe(sent);
        expect(server.store.checkpoints.list(ref.chaId, ref.chatId)).toEqual([]);
        acknowledge.resolve();
        await tick();
        expect(location.reload).toHaveBeenCalledOnce();
    });

    it("halts on a successful checkpoint list carrying a different epoch", async () => {
        mocks.authFetch.mockResolvedValueOnce(Response.json({ epoch: "restored-epoch", checkpoints: [] }));

        await expect(tab.checkpoints.listCheckpoints(ref)).rejects.toBeInstanceOf(
            tab.client.ResourceEpochMismatchError,
        );
        expect(mocks.terminal).toHaveBeenCalledExactlyOnceWith(tab.language.resourceRestored);
    });

    it("re-reads after a lost load answer and reports an unknown outcome without retrying", async () => {
        const checkpoint = await checkpointThenChange();
        server.dropLoadAnswer = true;
        expect(await tab.checkpoints.loadCheckpoint(ref, checkpoint.id)).toEqual({ status: "unknown" });
        expect(checkpointRequests("load")).toHaveLength(1);
        expect(texts()).toEqual(["At the fork"]);
        expect(tab.chat.heldChatRevision(ref)).toBe(loadAnswer().body.chatRevision);
        expect(
            server.store.checkpoints.list(ref.chaId, ref.chatId)?.filter((row) => row.kind === "safety"),
        ).toHaveLength(1);
    });
});
