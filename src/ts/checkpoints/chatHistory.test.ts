// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    CHAT_HISTORY_IMPORT_PATH,
    type ChatHistoryCaptureSummary,
    type ChatHistoryReadAnswer,
} from "../../../shared/chatHistory.ts";
import type { Chat } from "../../../shared/database.ts";
import { sealHypaV3Data, type StructuredMemoryFileRecords } from "../../../shared/structuredMemory.ts";
import { bootMutations, plain, warmMutationGraph } from "../storage/tests/mutationStoresHarness";
import { deferred } from "./tests/checkpointServer";

const mocks = vi.hoisted(() => ({
    fetch: vi.fn<typeof import("../storage/serverAuth").authFetch>(),
    download: vi.fn<typeof import("../globalApi.svelte").downloadFile>(),
    select: vi.fn<typeof import("../alert").alertSelect>(),
}));
vi.mock("../storage/serverAuth", async () =>
    (await import("../storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.fetch }),
);
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock({ alertSelect: mocks.select }));
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({ downloadFile: mocks.download }),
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
    messageCount: 2,
    userTurns: 0,
    preview: { messages: [{ role: "char", text: "Captured reply" }], summaries: 0, loreEntries: 0, variables: 0 },
};
const receipt = {
    state: "skipped",
    reason: "notAutomatic",
    pages: [],
    refused: [],
    unverified: [],
    warnings: [],
} as const;
const records: StructuredMemoryFileRecords = {
    pages: [],
    events: [],
    threads: [{ id: "captured-thread", title: "Find the key", who: [], state: "open" }],
};
function readAnswer(memoryRows = true, withRecords = memoryRows): ChatHistoryReadAnswer {
    return {
        capture,
        memoryRows,
        envelope: {
            type: "risuChat",
            ver: 2,
            folders: [],
            data: {
                id: "k",
                name: "Captured title",
                pinned: true,
                folderId: "deleted-folder",
                bindingReview: false,
                modelPresetId: "deleted-model",
                bindedPersona: "deleted-persona",
                note: "Captured note",
                localLore: [],
                hypaV3Data: sealHypaV3Data({ summaries: [] }),
                message: [0, 1].map((i) => ({
                    chatId: `reply-${i}`,
                    role: "char",
                    data: `Captured reply ${i}`,
                    generationInfo: { model: "story-model", outputTokens: 12 + i, memory: plain(receipt) },
                    selected: 0,
                    candidates: [0, 1].map((candidate) => ({
                        id: `candidate-${i}-${candidate}`,
                        data: candidate === 0 ? `Captured reply ${i}` : `Alternative ${i}`,
                        generationInfo: { model: "story-model", outputTokens: 12 + i, memory: plain(receipt) },
                    })),
                })),
            },
            ...(withRecords ? { structuredMemory: [{ chatId: "k", ...plain(records) }] } : {}),
        },
    };
}

let b: Awaited<ReturnType<typeof bootMutations>>;
let client: typeof import("./chatHistory.svelte");
let memoryRequests: { characterId: string; chatId: string; body: unknown }[];
let answer: ChatHistoryReadAnswer;

beforeAll(() => warmMutationGraph(() => import("./chatHistory.svelte")), 60_000);
beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    vi.stubGlobal("location", { reload: vi.fn() });
    memoryRequests = [];
    answer = readAnswer();
    b = await bootMutations((server) => {
        mocks.fetch.mockImplementation(async (path, init, options) => {
            options?.beforeDispatch?.();
            if (path === "/api/chat-history/read") return Response.json(answer);
            const restore = path.match(/^\/api\/memory\/structured\/([^/]+)\/([^/]+)\/restore$/);
            if (restore) {
                memoryRequests.push({
                    characterId: decodeURIComponent(restore[1]),
                    chatId: decodeURIComponent(restore[2]),
                    body: JSON.parse(init!.body as string),
                });
                return Response.json({ revision: "restored", restored: true });
            }
            return server.fetch(path, init);
        });
    });
    client = await import("./chatHistory.svelte");
});
afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    b?.fake.close();
});

/** Check every message and candidate, while retaining the other generation metadata. */
function expectFileMemory(chat: Chat, memoryRows: boolean) {
    expect(chat).not.toHaveProperty("hypaV3Data");
    expect(chat.message).toHaveLength(2);
    for (const [i, message] of chat.message.entries()) {
        expect(message.data).toBe(`Captured reply ${i}`);
        expect(message.candidates).toHaveLength(2);
        for (const row of [message, ...message.candidates!]) {
            expect(row.generationInfo).toMatchObject({ model: "story-model", outputTokens: 12 + i });
            if (memoryRows) expect(row.generationInfo).not.toHaveProperty("memory");
            else expect(row.generationInfo?.memory).toEqual(receipt);
        }
    }
}

describe("chat history", () => {
    it("creates a dated, unpinned, reviewed chat in the lineage and restores its captured memory without writing the existing chat", async () => {
        const other = b.characterStore.addCharacter({ name: "Other", type: "character", chats: [] });
        b.selectionModule.selectCharacter(other);
        await b.sync.flushResources();
        const existing = plain(b.fake.chat("c", "k"));
        const character = plain(b.fake.record("characters", "c"));
        const otherChats = plain(b.chat.chatList(other));
        answer.envelope.data.promptPresetId = b.settings.presets[0].id;
        const memory = await import("../process/chatMemoryInherit.svelte");
        const restore = vi.spyOn(memory, "restoreChatMemory");
        const result = await client.newChatFromCapture(target, capture.id);
        expect(result).toMatchObject({ outcome: "ok" });
        if (result.outcome !== "ok") throw new Error("Expected a new chat");
        const name = `Captured title (${new Date(2025, 2, 4, 17, 26, 38).toLocaleString()})`;
        expect(result.name).toBe(name);
        expect(result.chatId).not.toBe("k");
        const created = b.chat.findChat({ chaId: "c", chatId: result.chatId })!;
        expect(created).toMatchObject({
            name,
            note: "Captured note",
            bindingReview: true,
            promptPresetId: answer.envelope.data.promptPresetId,
        });
        for (const field of ["pinned", "folderId", "modelPresetId", "bindedPersona"])
            expect(created).not.toHaveProperty(field);
        expectFileMemory(plain(created), true);
        expect(restore).toHaveBeenCalledExactlyOnceWith(
            "c",
            [{ chatId: result.chatId, name, records: { chatId: "k", ...records } }],
            expect.anything(),
        );
        await b.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(memoryRequests).toEqual([{ characterId: "c", chatId: result.chatId, body: records }]);
        expect(b.fake.chat("c", result.chatId)?.data).toMatchObject({ name, bindingReview: true });
        expect(b.fake.chat("c", "k")).toEqual(existing);
        expect(b.fake.record("characters", "c")).toEqual(character);
        expect(b.chat.chatList(other)).toEqual(otherChats);
    });

    it("gives a permanently deleted chat a fresh id and keeps notAutomatic receipts when the capture has no memory rows", async () => {
        // The captured id is free, as after permanent deletion; another chat of the character remains.
        answer = readAnswer(false);
        answer.capture = { ...capture, chatId: "deleted-chat" };
        answer.envelope.data.id = "deleted-chat";
        expect(b.chat.findChat({ chaId: "c", chatId: "deleted-chat" })).toBeUndefined();
        expect(b.fake.chat("c", "deleted-chat")).toBeNull();
        const result = await client.newChatFromCapture({ ...target, chatId: "deleted-chat" }, capture.id);
        expect(result.outcome).toBe("ok");
        if (result.outcome !== "ok") throw new Error("Expected a new chat");
        expect(result.chatId).not.toBe("deleted-chat");
        expectFileMemory(plain(b.chat.findChat({ chaId: "c", chatId: result.chatId })), false);
        await b.sync.flushResources();
        expect(b.fake.chat("c", "deleted-chat")).toBeNull();
        expect(b.fake.chat("c", result.chatId)).not.toBeNull();
        expect(memoryRequests).toEqual([]);
    });

    it("reports a character deleted during the read and writes nothing after the read completes", async () => {
        const body = deferred<ChatHistoryReadAnswer>();
        const reading = deferred<void>();
        const fetch = mocks.fetch.getMockImplementation()!;
        mocks.fetch.mockImplementation(async (path, init, options) => {
            if (path !== "/api/chat-history/read") return fetch(path, init, options);
            const response = Response.json({});
            vi.spyOn(response, "json").mockImplementation(() => {
                reading.resolve();
                return body.promise;
            });
            return response;
        });
        const pending = client.newChatFromCapture(target, capture.id);
        await reading.promise;
        b.characterStore.removeCharacter("c");
        await b.sync.flushResources();
        const before = b.serverText();
        b.fake.requests.length = 0;
        body.resolve(answer);
        expect(await pending).toEqual({ outcome: "characterGone" });
        await b.sync.flushResources();
        expect(b.serverText()).toBe(before);
        expect(b.fake.requests.filter((request) => request.method === "POST")).toEqual([]);
        expect(b.chat.chatList("c")).toEqual([]);
        expect(memoryRequests).toEqual([]);
    });

    it("refuses to create a chat from a capture owned by an archived group and writes nothing", async () => {
        const groupId = b.characterStore.addCharacter({
            name: "Old group",
            type: "group",
            characters: [],
            chats: [],
        });
        await b.sync.flushResources();
        const before = b.serverText();
        const chatsBefore = b.chat.chatList(groupId).map((chat) => chat.id);
        b.fake.requests.length = 0;
        const groupTarget = { characterId: groupId, chatId: "k", characterName: "Old group", chatName: "Story" };
        expect(await client.newChatFromCapture(groupTarget, capture.id)).toEqual({ outcome: "groupArchived" });
        await b.sync.flushResources();
        expect(b.serverText()).toBe(before);
        expect(b.fake.requests.filter((request) => request.method === "POST")).toEqual([]);
        expect(b.chat.chatList(groupId).map((chat) => chat.id)).toEqual(chatsBefore);
        expect(memoryRequests).toEqual([]);
    });

    it.each([
        { label: "leaves memos out when declined", choice: "0", expectMemos: false },
        { label: "includes memos only on explicit opt-in", choice: "1", expectMemos: true },
    ])("saveCaptureFile asks before exporting private memos and $label", async ({ choice, expectMemos }) => {
        const memos = { "note-1": { text: "Private note", createdAt: 1, updatedAt: 2 } };
        answer = readAnswer(false, false);
        answer.envelope.data.memos = memos;
        mocks.select.mockResolvedValueOnce(choice);
        expect(await client.saveCaptureFile(target, capture.id)).toEqual({ outcome: "ok" });
        expect(mocks.select).toHaveBeenCalledTimes(1);
        const file = JSON.parse(mocks.download.mock.calls[0][1] as string);
        if (expectMemos) expect(file.data.memos).toEqual(memos);
        else expect(file.data).not.toHaveProperty("memos");
    });

    it.each([
        { label: "stored memory", memoryRows: true, withRecords: true },
        { label: "only memory runs", memoryRows: true, withRecords: false },
        { label: "no memory rows", memoryRows: false, withRecords: false },
    ])(
        "saves a v2 chat file with $label after the character is gone, applying the receipt and projection rules",
        async ({ memoryRows, withRecords }) => {
            answer = readAnswer(memoryRows, withRecords);
            b.characterStore.removeCharacter("c");
            await b.sync.flushResources();
            const before = b.serverText();
            expect(await client.saveCaptureFile(target, capture.id)).toEqual({ outcome: "ok" });
            expect(mocks.download).toHaveBeenCalledTimes(1);
            const [name, data] = mocks.download.mock.calls[0];
            expect(name).toMatch(/\.json$/);
            const file = JSON.parse(data as string);
            expect(file).toMatchObject({
                type: "risuChat",
                ver: 2,
                folders: [],
                data: { id: "k", name: "Captured title" },
            });
            expectFileMemory(file.data, memoryRows);
            if (withRecords) expect(file.structuredMemory).toEqual([{ chatId: "k", ...records }]);
            else expect(file).not.toHaveProperty("structuredMemory");
            await b.sync.flushResources();
            expect(b.serverText()).toBe(before);
            expect(memoryRequests).toEqual([]);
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

    it("uploads the original file without replacement and returns the existing capture count", async () => {
        const file = new File(["history"], "history.sqlite");
        mocks.fetch
            .mockReset()
            .mockImplementation(async (path) =>
                path === CHAT_HISTORY_IMPORT_PATH
                    ? Response.json({ error: "replaceRequired", captures: 3 }, { status: 409 })
                    : Response.json({ error: "invalidQuery" }, { status: 400 }),
            );

        expect(await client.importChatHistoryFile(file, false)).toEqual({ outcome: "replaceRequired", captures: 3 });
        expect(mocks.fetch).toHaveBeenCalledOnce();
        expect(mocks.fetch.mock.calls[0][1]?.body).toBe(file);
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

    it("rejects a status answer with the wrong shape", async () => {
        mocks.fetch.mockReset().mockResolvedValueOnce(
            Response.json({
                available: true,
                enabled: true,
                captures: "12",
                lineages: 3,
                countedBytes: 2048,
                fileBytes: 8192,
                lastPass: null,
                overCap: false,
            }),
        );
        expect(await client.readChatHistoryStatus()).toMatchObject({ outcome: "failed", reason: "answer" });
        expect(mocks.fetch.mock.calls[0][0]).toBe("/api/chat-history/status");
    });

    it("keeps the corrupt read error for both actions and neither creates a chat nor downloads a file", async () => {
        const before = b.serverText();
        mocks.fetch.mockImplementation(async () => Response.json({ error: "corrupt" }, { status: 422 }));
        for (const action of [client.newChatFromCapture, client.saveCaptureFile]) {
            const result = await action(target, capture.id);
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
            { path: "/api/chat-history/read", method: "POST", body: { id: capture.id } },
            { path: "/api/chat-history/read", method: "POST", body: { id: capture.id } },
        ]);
        expect(b.chat.chatList("c").map((chat) => chat.id)).toEqual(["k", "j"]);
        expect(mocks.download).not.toHaveBeenCalled();
        expect(b.serverText()).toBe(before);
    });
});
