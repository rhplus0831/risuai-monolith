// @vitest-environment happy-dom
import { get } from "svelte/store";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    CHAT_HISTORY_IMPORT_PATH,
    type ChatHistoryCaptureSummary,
    type ChatHistoryRestoreAnswer,
} from "../../../shared/chatHistory.ts";
import type { LocalWriter } from "../globalApi.svelte";
import { bootMutations, mutationSync, warmMutationGraph } from "../storage/tests/mutationStoresHarness";
import { deferred } from "./tests/checkpointServer";

const mocks = vi.hoisted(() => ({
    fetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    init: vi.fn<LocalWriter["init"]>(async () => true),
    write: vi.fn<LocalWriter["write"]>(async () => {}),
    close: vi.fn<LocalWriter["close"]>(async () => {}),
    abort: vi.fn<LocalWriter["abort"]>(async () => {}),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.fetch }),
);
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        LocalWriter: class {
            init = mocks.init;
            write = mocks.write;
            close = mocks.close;
            writer = { abort: mocks.abort };
        },
    }),
);
vi.mock("../process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("../parser/parser.svelte", () => ({ risuChatParser: vi.fn((text: string) => text) }));
vi.mock("../process/index.svelte", () => ({}));

const target = { characterId: "c", chatId: "k", characterName: "C", chatName: "Current title" };
const capture: ChatHistoryCaptureSummary = {
    id: "capture-one",
    characterId: "c",
    chatId: "k",
    createdAt: new Date(2025, 2, 4, 17, 26, 38).getTime(),
    reason: "beforeLoss",
    pinned: false,
    hasMemos: false,
    messageCount: 2,
    userTurns: 0,
    preview: { messages: [{ role: "char", text: "Captured reply" }], summaries: 0, loreEntries: 0, variables: 0 },
};
let b: Awaited<ReturnType<typeof bootMutations>>;
let client: typeof import("./chatHistory.svelte");
let answer: ChatHistoryRestoreAnswer;

beforeAll(() => warmMutationGraph(() => import("./chatHistory.svelte")), 60_000);
beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    vi.stubGlobal("location", { reload: vi.fn() });
    answer = { characterId: "c", chatId: "new-chat", name: "Captured title", memoryOutcome: "restored" };
    b = await bootMutations((server) => {
        mocks.fetch.mockImplementation(async (path, init, options) => {
            options?.beforeDispatch?.();
            if (path === "/api/chat-history/restore") return Response.json(answer);
            if (path === "/api/chat-history/download") return new Response('{"type":"risuChat"}');
            return server.fetch(path, init);
        });
    });
    client = await import("./chatHistory.svelte");
});
afterEach(() => {
    mutationSync.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    b?.fake.close();
});

describe("chat history", () => {
    it("requests server creation without mutating local chats or their selection", async () => {
        b.selectionModule.selectCharacter("c");
        b.chat.selectChat("c", "j");
        b.selectionModule.setChatOpen(true);
        const before = b.serverText();
        expect(await client.newChatFromCapture(target, capture)).toEqual({
            outcome: "ok",
            chatId: answer.chatId,
            name: answer.name,
            memoryOutcome: "restored",
        });
        expect(b.serverText()).toBe(before);
        expect(b.chat.chatList("c").map((chat) => chat.id)).toEqual(["k", "j"]);
        expect(b.chat.currentChatRef()).toEqual({ chaId: "c", chatId: "j" });
        expect(b.selection.chatOpen).toBe(true);
        const [path, init] = mocks.fetch.mock.calls.at(-1)!;
        expect(path).toBe("/api/chat-history/restore");
        expect(JSON.parse(init!.body as string)).toEqual({
            id: capture.id,
            createdAtLabel: new Date(capture.createdAt).toLocaleString(),
        });
        expect(init?.signal).toBeUndefined();
    });

    it("reports skipped memory using the existing import notice", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        answer.memoryOutcome = "skipped";
        expect(await client.newChatFromCapture(target, capture)).toMatchObject({
            outcome: "ok",
            memoryOutcome: "skipped",
        });
        const { language } = await import("src/lang");
        expect(get(b.stores.alertStore)).toMatchObject({
            type: "error",
            msg: language.structuredMemory.memoryFile.restoreFailed(answer.name),
        });
    });

    it.each(["characterGone", "groupArchived"] as const)(
        "handles server refusal %s after the local precheck",
        async (error) => {
            mocks.fetch.mockResolvedValueOnce(
                Response.json({ error }, { status: error === "characterGone" ? 404 : 409 }),
            );
            expect(await client.newChatFromCapture(target, capture)).toEqual({ outcome: error });
        },
    );

    it("prechecks a missing character or archived group without requesting restore", async () => {
        expect(await client.newChatFromCapture({ ...target, characterId: "gone" }, capture)).toEqual({
            outcome: "characterGone",
        });
        const groupId = b.characterStore.addCharacter({ name: "Old group", type: "group", characters: [], chats: [] });
        mocks.fetch.mockClear();
        expect(await client.newChatFromCapture({ ...target, characterId: groupId }, capture)).toEqual({
            outcome: "groupArchived",
        });
        expect(mocks.fetch).not.toHaveBeenCalled();
    });

    it.each([
        { choice: "0", includeMemos: false },
        { choice: "1", includeMemos: true },
    ])(
        "prompts before fetching and streams the file with includeMemos=$includeMemos",
        async ({ choice, includeMemos }) => {
            mocks.fetch.mockClear();
            const pending = client.saveCaptureFile(target, { ...capture, hasMemos: true });
            expect(get(b.stores.alertStore).type).toBe("select");
            expect(mocks.fetch).not.toHaveBeenCalled();
            b.stores.alertStore.answer(choice);
            expect(await pending).toEqual({ outcome: "ok" });
            const [path, init] = mocks.fetch.mock.calls[0];
            expect(path).toBe("/api/chat-history/download");
            expect(JSON.parse(init!.body as string)).toEqual({ id: capture.id, includeMemos });
            expect(init?.signal).toBeUndefined();
            const [name, extensions] = mocks.init.mock.calls[0];
            expect(name).toMatch(/^C_.*_chat$/);
            expect(extensions).toEqual(["json"]);
            const bytes = Uint8Array.from(mocks.write.mock.calls.flatMap(([chunk]) => [...chunk]));
            expect(new TextDecoder().decode(bytes)).toBe('{"type":"risuChat"}');
            expect(mocks.close).toHaveBeenCalledOnce();
            expect(b.stores.alertStore.status()).toBeNull();
        },
    );

    it("keeps download cancellation separate from a failed file write", async () => {
        mocks.write.mockImplementationOnce(async () => b.stores.alertStore.status()?.onCancel?.());
        expect(await client.saveCaptureFile(target, capture)).toEqual({ outcome: "cancelled" });
        expect(mocks.abort).toHaveBeenCalledOnce();
        expect(mocks.close).not.toHaveBeenCalled();
        expect(b.stores.alertStore.status()).toBeNull();
    });

    it("downloads after the character is gone without a memo prompt", async () => {
        const pending = client.saveCaptureFile({ ...target, characterId: "gone" }, capture);
        expect(b.stores.alertStore.hasDialogs()).toBe(false);
        expect(await pending).toEqual({ outcome: "ok" });
        expect(mocks.close).toHaveBeenCalledOnce();
    });

    it.each(["download", "restore"])("waits beyond the read deadline for %s", async (action) => {
        const response = deferred<Response>();
        mocks.fetch.mockReturnValueOnce(response.promise);
        const settled = vi.fn();
        const pending = (
            action === "download" ? client.saveCaptureFile(target, capture) : client.newChatFromCapture(target, capture)
        ).then(settled);
        await vi.advanceTimersByTimeAsync(30_001);
        expect(settled).not.toHaveBeenCalled();
        response.resolve(action === "download" ? new Response("{}") : Response.json(answer));
        await pending;
        expect(settled).toHaveBeenCalledWith(expect.objectContaining({ outcome: "ok" }));
    });

    it("returns a clean failure when writing a streamed file fails", async () => {
        mocks.write.mockRejectedValueOnce(new Error("disk full"));
        expect(await client.saveCaptureFile(target, capture)).toEqual({
            outcome: "failed",
            reason: "request",
            error: "disk full",
        });
        expect(mocks.abort).toHaveBeenCalledOnce();
        expect(b.stores.alertStore.status()).toBeNull();
    });

    it.each(["request", "write"])(
        "preserves another operation's wait and Cancel action when the download %s fails",
        async (stage) => {
            const { alertWait } = await import("../alert");
            const onCancel = vi.fn();
            const fail = async () => {
                alertWait("Uploading", undefined, onCancel, { keepAcrossDialogs: true });
                throw new Error("interrupted");
            };
            if (stage === "request") mocks.fetch.mockImplementationOnce(fail);
            else mocks.write.mockImplementationOnce(fail);
            expect(await client.saveCaptureFile(target, capture)).toEqual({
                outcome: "failed",
                reason: "request",
                error: "interrupted",
            });
            expect(get(b.stores.alertStore)).toMatchObject({ type: "wait", msg: "Uploading", onCancel });
        },
    );

    it("requests capture pages, pins and deletion for the specified lineage and capture ids", async () => {
        mocks.fetch.mockReset();
        mocks.fetch
            .mockResolvedValueOnce(Response.json({ captures: [capture], next: 23 }))
            .mockResolvedValueOnce(Response.json({ captures: [], next: null }))
            .mockResolvedValueOnce(Response.json({ capture: { ...capture, pinned: true } }))
            .mockResolvedValueOnce(Response.json({ captures: 1, lineages: 0, pagesRemoved: 2, bytesFreed: 34 }));
        const lineage = { characterId: "character/한", chatId: "chat&one" };
        const first = await client.listChatHistoryCaptures(lineage, undefined, 50);
        expect(first).toMatchObject({ outcome: "ok", value: { next: 23 } });
        await client.listChatHistoryCaptures(lineage, 23, 50);
        await client.pinChatHistoryCapture(capture.id, true);
        await client.deleteChatHistory({ scope: "captures", ids: [capture.id] });
        expect(mocks.fetch).toHaveBeenCalledTimes(4);
        for (const [index, cursor] of [null, "23"].entries()) {
            const [path, init] = mocks.fetch.mock.calls[index];
            const url = new URL(path, "http://test");
            expect(url.pathname).toBe("/api/chat-history/captures");
            expect(Object.fromEntries(url.searchParams)).toEqual({
                ...lineage,
                limit: "50",
                ...(cursor ? { cursor } : {}),
            });
            expect(init?.method ?? "GET").toBe("GET");
        }
        for (const [index, route, body] of [
            [2, "pin", { id: capture.id, pinned: true }],
            [3, "delete", { scope: "captures", ids: [capture.id] }],
        ] as const) {
            const [path, init] = mocks.fetch.mock.calls[index];
            expect(path).toBe(`/api/chat-history/${route}`);
            expect(init?.method).toBe("POST");
            expect(JSON.parse(init!.body as string)).toEqual(body);
        }
    });

    it("waits beyond the read deadline for a bulk delete to commit", async () => {
        const response = deferred<Response>();
        mocks.fetch.mockReturnValueOnce(response.promise);
        const pending = client.deleteChatHistory({ scope: "all" });
        await vi.advanceTimersByTimeAsync(30_001);
        const value = { captures: 10, lineages: 2, pagesRemoved: 6, bytesFreed: 78 };
        response.resolve(Response.json(value));
        expect(await pending).toEqual({ outcome: "ok", value });
    });

    it("posts an empty run body and waits beyond 30 seconds for its result, preserving an already-running refusal", async () => {
        const response = deferred<Response>();
        mocks.fetch.mockReset().mockReturnValueOnce(response.promise);
        const settled = vi.fn();
        const pending = client.runChatHistoryPass().then((result) => {
            settled(result);
            return result;
        });
        await vi.advanceTimersByTimeAsync(30_001);
        expect(mocks.fetch).toHaveBeenCalledTimes(1);
        const [path, init] = mocks.fetch.mock.calls[0];
        expect(path).toBe("/api/chat-history/run");
        expect(init?.method).toBe("POST");
        expect(JSON.parse(init!.body as string)).toEqual({});
        expect(settled).not.toHaveBeenCalled();
        const result = { at: Date.now(), captured: 7, skipped: 2, shortage: false, hookErrors: 1, error: null };
        response.resolve(Response.json({ outcome: "ran", result }));
        expect(await pending).toEqual({ outcome: "ok", value: { outcome: "ran", result } });
        mocks.fetch.mockResolvedValueOnce(Response.json({ error: "running" }, { status: 409 }));
        const busy = await client.runChatHistoryPass();
        expect(busy).toEqual({ outcome: "refused", reason: "running" });
        if (busy.outcome !== "refused") throw new Error("Expected an already-running refusal");
        const { language } = await import("src/lang");
        expect(client.chatHistoryFailureText(busy)).toBe(language.storagePage.chatHistory.dialog.errors.busy);
    });

    it("returns the replacement challenge and sends its generation with the original file on retry", async () => {
        const file = new File(["history"], "history.sqlite");
        const generation = "history-generation_1";
        const imported = { captures: 2, lineages: 1, pages: 3, countedBytes: 42 };
        mocks.fetch
            .mockReset()
            .mockResolvedValueOnce(
                Response.json({ error: "replaceRequired", captures: 3, generation }, { status: 409 }),
            )
            .mockResolvedValueOnce(Response.json(imported));

        expect(await client.importChatHistoryFile(file, false)).toEqual({
            outcome: "replaceRequired",
            captures: 3,
            generation,
        });
        expect(await client.importChatHistoryFile(file, true, generation)).toEqual({ outcome: "ok", value: imported });
        expect(mocks.fetch.mock.calls.map(([path]) => path)).toEqual([
            CHAT_HISTORY_IMPORT_PATH,
            `${CHAT_HISTORY_IMPORT_PATH}?replace=1&generation=${generation}`,
        ]);
        for (const [, init] of mocks.fetch.mock.calls) expect(init?.body).toBe(file);
    });

    it("rejects replacement without a valid generation before uploading and rejects a challenge missing its generation", async () => {
        const file = new File(["history"], "history.sqlite");
        mocks.fetch.mockClear();
        for (const generation of [undefined, "", "bad token"]) {
            expect(await client.importChatHistoryFile(file, true, generation)).toMatchObject({
                outcome: "failed",
                reason: "request",
            });
        }
        expect(mocks.fetch).not.toHaveBeenCalled();

        mocks.fetch.mockResolvedValueOnce(Response.json({ error: "replaceRequired", captures: 3 }, { status: 409 }));
        expect(await client.importChatHistoryFile(file)).toMatchObject({ outcome: "failed", reason: "answer" });
    });

    it("maps an epoch mismatch on restore to its localized refusal", async () => {
        mocks.fetch.mockResolvedValueOnce(Response.json({ error: "epochMismatch" }, { status: 409 }));
        const result = await client.newChatFromCapture(target, capture);
        expect(result).toEqual({ outcome: "refused", reason: "epochMismatch" });
        if (result.outcome !== "refused") throw new Error("Expected an epoch refusal");
        const { language } = await import("src/lang");
        expect(client.chatHistoryFailureText(result)).toBe(
            language.storagePage.chatHistory.dialog.errors.epochMismatch,
        );
    });

    it("sends notConnected=1 only when requested on lineage pages", async () => {
        mocks.fetch.mockReset().mockImplementation(async () => Response.json({ lineages: [], next: null }));
        for (const notConnected of [undefined, false, true]) {
            await client.listChatHistoryLineages({ cursor: 73, limit: 50, notConnected });
            const [path, init] = mocks.fetch.mock.calls.at(-1)!;
            const url = new URL(path, "http://test");
            expect(url.pathname).toBe("/api/chat-history/chats");
            expect(init?.method ?? "GET").toBe("GET");
            expect(Object.fromEntries(url.searchParams)).toEqual({
                cursor: "73",
                limit: "50",
                ...(notConnected ? { notConnected: "1" } : {}),
            });
        }
        expect(mocks.fetch).toHaveBeenCalledTimes(3);
    });

    it.each([{ captures: "12" }, { captures: 12, generation: "bad token" }])(
        "rejects a malformed status answer %o",
        async (fields) => {
            mocks.fetch.mockReset().mockResolvedValueOnce(
                Response.json({
                    available: true,
                    enabled: true,
                    ...fields,
                    lineages: 3,
                    countedBytes: 2048,
                    fileBytes: 8192,
                    lastPass: null,
                    overCap: false,
                }),
            );
            expect(await client.readChatHistoryStatus()).toMatchObject({ outcome: "failed", reason: "answer" });
            expect(mocks.fetch.mock.calls[0][0]).toBe("/api/chat-history/status");
        },
    );

    it("keeps the corrupt read error for both actions and neither creates a chat nor downloads a file", async () => {
        const before = b.serverText();
        mocks.fetch.mockImplementation(async () => Response.json({ error: "corrupt" }, { status: 422 }));
        for (const action of [client.newChatFromCapture, client.saveCaptureFile]) {
            const result = await action(target, capture);
            expect(result).toEqual({ outcome: "refused", reason: "corrupt" });
            if (result.outcome !== "refused") throw new Error("Expected a corrupt capture refusal");
            const { language } = await import("src/lang");
            expect(client.chatHistoryFailureText(result)).toBe(language.storagePage.chatHistory.dialog.errors.corrupt);
        }
        expect(
            mocks.fetch.mock.calls
                .slice(-2)
                .map(([path, init]) => ({ path, method: init?.method, body: JSON.parse(init!.body as string) })),
        ).toEqual([
            {
                path: "/api/chat-history/restore",
                method: "POST",
                body: { id: capture.id, createdAtLabel: new Date(capture.createdAt).toLocaleString() },
            },
            { path: "/api/chat-history/download", method: "POST", body: { id: capture.id, includeMemos: false } },
        ]);
        expect(b.chat.chatList("c").map((chat) => chat.id)).toEqual(["k", "j"]);
        expect(mocks.init).not.toHaveBeenCalled();
        expect(b.serverText()).toBe(before);
    });
});
