import { expectedTextEdit } from "./expectedTextEdit";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../../shared/chats.ts";
import { MAX_OOC_EXCHANGES, oocPrune, type OocExchange } from "../../../../shared/ooc.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../../shared/resources.ts";
import { translationSourceHash } from "../../../../shared/translation/hash.ts";
import { createFakeLockManager } from "./fakeLockManager";
import { settleFlush } from "./flushRetry";
import { m, plain, refJ, refK, SAVE_DEBOUNCE_MS } from "./mutationStoresHarness";
import { setupResourceSyncChatsTests, warnsOnUnload, type ChatModule } from "./resourceSyncChatsHarness";
import type { StoreBackedServer } from "./storeBackedServer";

// The save adapter and chat store against the real server store, from boot through mixed batches,
// flushes, keepalive writes, and message-level repair.

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as StoreBackedServer | null },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined) },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return server.current!.fetch(path, init);
        },
    }),
);
vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
    }),
);
vi.mock("src/lang", async () => (await import("./resourceSyncChatsHarness")).createLanguageMock());
vi.mock("../../process/modules", async () => (await import("./resourceSyncChatsHarness")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("./resourceSyncChatsHarness")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const boot = setupResourceSyncChatsTests(server);

describe("refused metadata writes", () => {
    it("rereads an unseen winning OOC answer and saves the note from the same batch", async () => {
        const question: OocExchange = { id: "q", segment: "s", anchorMessageId: "a", question: "Why?", time: 1 };
        const { fake, sync, chat } = await boot((server) => {
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "meta", merge: { oocLog: { q: question } } }],
                },
            ]);
        });
        const winner = { ...question, answer: "First answer" };
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "meta", ifOocUnanswered: "q", merge: { oocLog: { q: winner } } }],
            },
        ]);
        expect(chat.findChat(refK)!.oocLog?.q).toEqual(question);
        chat.mergeChatMeta(refK, "oocLog", { q: { ...question, answer: "Later answer" } }, [], "q");
        chat.setChatMeta(refK, { note: "Independent note" });

        await sync.flushResources();
        expect(fake.chat("c", "k")!.data).toMatchObject({ note: "Independent note", oocLog: { q: winner } });
        await vi.advanceTimersByTimeAsync(1200);
        expect(chat.findChat(refK)).toMatchObject({ note: "Independent note", oocLog: { q: winner } });
        expect(alerts.normal).toHaveBeenCalledExactlyOnceWith("Answer already stored");
    });

    it.each(["hypaV2Data", "supaMemoryData"] as const)(
        "reports a %s refusal once when its first reply is lost",
        async (field) => {
            const { fake, sync, chat } = await boot();
            const value = (text: string) =>
                field === "supaMemoryData"
                    ? text
                    : { chunks: [{ mainChunkID: 1, text }], mainChunks: [], lastMainChunkID: 1 };
            const baseline = chat.captureChatBaseline(refK);
            fake.writeJobChatMeta("c", "k", { [field]: value("New job memory") });
            chat.applyChatResult(baseline, {
                ...baseline.chat,
                [field]: value("Older edit"),
                note: "Plugin note",
            });
            fake.dropNextBatchResponse = true;
            const flushing = sync.flushResources();
            // The first reply is lost: nothing is reported while the flush waits out its backoff.
            await vi.advanceTimersByTimeAsync(0);
            expect(fake.batchCount()).toBe(1);
            expect(alerts.normal).not.toHaveBeenCalled();
            await settleFlush(flushing);

            const [lost, replay] = fake.batchBodies().flatMap((body) => body.chats ?? []);
            expect(replay).toMatchObject({ groupId: lost.groupId, retry: true });
            const expected = { note: "Plugin note", [field]: value("New job memory") };
            expect(fake.chat("c", "k")!.data).toMatchObject(expected);
            expect(chat.findChat(refK)).toMatchObject(expected);
            expect(alerts.normal).toHaveBeenCalledExactlyOnceWith("Memory edit refused");
            chat.setChatMeta(refK, { [field]: value("Fresh edit") });
            await sync.flushResources();
            expect(fake.chat("c", "k")!.data[field]).toEqual(value("Fresh edit"));
        },
    );
});

describe("boot and mixed batches", () => {
    it("serializes each chat and order once and reuses their measured UTF-8 sizes", async () => {
        const { sync, settings, chat } = await boot();
        const serialize = vi.spyOn(chat, "chatWorkBody");
        const count = vi.spyOn(await import("../utf8ByteLength"), "utf8ByteLength");
        const send = vi.spyOn(await import("../resourceClient"), "applyBatchText");
        settings.ui.theme = "테마";
        chat.setChatMeta(refJ, { note: "메모" });
        chat.setChatMeta(refK, { note: "text ☀️" });
        chat.reorderChats("c", ["j", "k"]);
        await sync.flushResources();
        expect(send).toHaveBeenCalledOnce();
        const [[body, options]] = send.mock.calls;
        expect({
            chats: serialize.mock.calls.flatMap(([work]) => work.groups).length,
            orders: serialize.mock.calls.flatMap(([work]) => work.orders).length,
            wholeCounts: count.mock.calls.filter(([text]) => text === body).length,
        }).toEqual({ chats: 2, orders: 1, wholeCounts: 0 });
        expect(options).toMatchObject({ bodyBytes: Buffer.byteLength(body) });
    });

    it("hydrates the chats without echoing anything back, and keeps chats out of the character record", async () => {
        const { fake, sync, chat, characters, bootBatches, mirrorIds } = await boot();
        expect(bootBatches).toEqual([]);
        expect(mirrorIds()).toEqual(["k", "j"]);
        expect(characters()[0].chatPage).toBe(0);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(0);
        characters()[0].name = "renamed";
        // A wrapper refuses a `chatPage` write; the selection is the chat module's.
        chat.selectChat("c", 1);
        // The write itself queues the character's save (no mark).
        await sync.flushResources();
        const saved = fake.record("characters", "c")!.data as any;
        expect(saved.name).toBe("renamed");
        expect(saved).not.toHaveProperty("chats");
        expect(saved).not.toHaveProperty("chatPage");
    });

    it("stops the dev chat drift interval before another page starts in the same realm", async () => {
        const polls: ReturnType<typeof vi.fn>[] = [];
        const interval = globalThis.setInterval;
        vi.spyOn(globalThis, "setInterval").mockImplementation((handler, delay, ...args) => {
            if (delay === 2000 && typeof handler === "function") {
                const poll = vi.fn(() => handler(...args));
                polls.push(poll);
                return interval(poll, delay);
            }
            return interval(handler, delay, ...args);
        });
        const first = await boot();
        expect(polls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2000);
        expect(polls[0]).toHaveBeenCalledTimes(1);
        first.sync.stopResourceSync();
        first.fake.close();
        // Boot resets the module graph, without clearing the realm's timers as test teardown does.
        const second = await boot();
        try {
            expect(polls).toHaveLength(2);
            await vi.advanceTimersByTimeAsync(2000);
            expect(polls[0]).toHaveBeenCalledTimes(1);
            expect(polls[1]).toHaveBeenCalledTimes(1);
            second.sync.stopResourceSync();
            await vi.advanceTimersByTimeAsync(2000);
            expect(polls[1]).toHaveBeenCalledTimes(1);
        } finally {
            second.sync.stopResourceSync();
        }
    });

    it("sends resource ops, chat groups, and reorders in one request, without touching the character revision", async () => {
        const { fake, sync, chat, settings, mirrorIds } = await boot();
        const characterRevision = fake.record("characters", "c")!.revision;
        settings.ui.theme = "edited";
        chat.appendMessage(refK, m("d", "D"));
        chat.setChatMeta(refJ, { note: "j note" });
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "X")] } as any, { index: 0 });
        chat.reorderChats("c", ["j", "n", "k"]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(fake.batchCount()).toBe(1);
        const [body] = fake.batchBodies();
        expect(body.ops.map((op: any) => op.kind)).toEqual(["ui"]);
        expect(body.chats.map((group: any) => [group.chatId, group.ops.map((op: any) => op.op)])).toEqual([
            ["n", ["create"]],
            ["k", ["append"]],
            ["j", ["meta"]],
        ]);
        expect(body.chatOrders).toHaveLength(1);
        expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "edited" });
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "D"]);
        expect(fake.texts("c", "n")).toEqual(["X"]);
        expect((fake.chat("c", "j")!.data as any).note).toBe("j note");
        expect(fake.order("c")!.ids).toEqual(["j", "n", "k"]);
        expect(mirrorIds()).toEqual(["j", "n", "k"]);
        expect(fake.record("characters", "c")!.revision).toBe(characterRevision);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);
    });

    it("creates a new character's chats exactly once, with the record holding none of them", async () => {
        const { fake, sync, characters } = await boot();
        const characterStore = await import("../characterStore.svelte");
        // The list changes through the character module (a push through the list wrapper is refused).
        characterStore.addCharacter({
            chaId: "d",
            name: "D",
            type: "character",
            chats: [
                { id: "d1", name: "One", message: [m("x", "X")] },
                { name: "Two", message: [] },
            ],
            chatPage: 1,
        });
        fake.holdNextBatchResponse = true;
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        const sent = fake.batchBodies()[0].ops.find((op: any) => op.kind === "characters");
        const sentText = JSON.stringify(sent.data);
        const parse = vi.spyOn(JSON, "parse");
        fake.releaseBatchResponse!();
        await flushing;
        expect(parse.mock.calls.filter(([text]) => text === sentText).length).toBe(0);
        expect(fake.record("characters", "d")!.data).not.toHaveProperty("chats");
        const order = fake.order("d")!;
        expect(order.ids).toHaveLength(2);
        expect(order.ids[0]).toBe("d1");
        expect(fake.texts("d", "d1")).toEqual(["X"]);
        expect(characters()[1].chats.map((entry: any) => entry.id)).toEqual(order.ids);
        const before = fake.batchCount();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(before);
        expect(fake.store.readKinds([fake.kind("characters")], { chats: true }).chats).toHaveLength(4);
    });

    it("does not merge a create: a local new character whose id another tab created conflicts as before", async () => {
        const { fake, sync, characters } = await boot();
        const characterStore = await import("../characterStore.svelte");
        characterStore.addCharacter({ chaId: "n", name: "Local new", type: "character", lastInteraction: 1 });
        await tick();
        fake.set("characters", "n", { chaId: "n", name: "Local new", type: "character", lastInteraction: 2 });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual(["characters/n"]);
        expect(characters().find((entry: any) => entry.chaId === "n").lastInteraction).toBe(2);
    });

    it("keeps imported history as a recovery draft and settles chat work when another tab wins the character create", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const { fake, sync, chat, characters } = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        try {
            const characterStore = await import("../characterStore.svelte");
            const importedMessages = [
                m("imported-user", "Imported question"),
                m("imported-char", "Imported reply", "char"),
            ];
            characterStore.addCharacter({
                chaId: "n",
                name: "Local new",
                type: "character",
                chats: [{ id: "imported", name: "Imported history", message: importedMessages }],
            });
            await tick();
            expect(chat.hasUnsavedChatWork()).toBe(true);
            fake.set("characters", "n", { chaId: "n", name: "Other tab's character", type: "character" });
            fake.chatBatch([
                {
                    characterId: "n",
                    chatId: "remote-chat",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { id: "remote-chat", name: "Other tab's chat", message: [] } as any }],
                },
            ]);

            await expect(sync.flushResources()).resolves.toEqual({ discarded: ["characters/n"], refused: [] });
            expect(characters().find((entry: any) => entry.chaId === "n").name).toBe("Other tab's character");
            expect(fake.order("n")!.ids).toEqual(["remote-chat"]);
            expect(fake.chat("n", "imported")).toBeNull();
            expect(chat.chatDiscardsSince(0)).toEqual([]);
            expect(chat.hasUnsavedChatWork()).toBe(false);
            expect(warnsOnUnload()).toBe(false);

            const batches = fake.batchCount();
            // The chat list refresh and draft journal are scheduled separately from the flush.
            await vi.advanceTimersByTimeAsync(500);
            expect(chat.chatList("n").map(({ id, name }) => ({ id, name }))).toEqual([
                { id: "remote-chat", name: "Other tab's chat" },
            ]);
            const drafts = (await journal.listDrafts()).filter((draft) => draft.scope === "chat");
            expect(drafts).toHaveLength(1);
            const draft = drafts[0];
            expect(draft).toMatchObject({ scope: "chat", target: "n\0imported" });
            if (draft.scope !== "chat") throw new Error("Missing chat recovery draft");
            expect(draft.layers.pending?.value.createSnapshot?.message).toEqual(importedMessages);

            await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
            expect(fake.batchCount()).toBe(batches);
        } finally {
            sync.stopResourceSync();
            await journal.close();
        }
    });

    it("repairs an invalid id before the create and keeps the edit queued meanwhile", async () => {
        const { fake, sync, chat } = await boot();
        const ref = { chaId: "c", chatId: "n" };
        fake.holdNextBatch = true;
        const created = chat.createChat("c", { id: "n", name: "N", message: [m("bad\tid", "old")] } as any);
        const id = created.message[0].chatId!;
        expect(id).not.toBe("bad\tid");
        const first = sync.flushResources();
        await vi.waitFor(() => expect(fake.releaseBatch).not.toBeNull());
        chat.setMessageText(ref, id, "edited during the create");
        fake.releaseBatch!();
        await first;
        const serverId = fake.chat("c", "n")!.data.message[0].chatId as string;
        expect(serverId).toBe(id);
        expect(chat.findChat(ref)!.message[0].chatId).toBe(serverId);
        // The edit goes out in the next cycle: the save debounce after the batch.
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(fake.texts("c", "n")).toEqual(["edited during the create"]);
    });
});

describe("the flush barrier", () => {
    it("saves a 201-entry OOC merge from concurrent pruned writers and the note queued behind it", async () => {
        const segment = { id: "current", anchorMessageId: "c" };
        const exchange = (id: string, time: number): OocExchange => ({
            id,
            segment: "earlier",
            anchorMessageId: "c",
            question: id,
            time,
        });
        const initial = Object.fromEntries(
            Array.from({ length: MAX_OOC_EXCHANGES }, (_, i) => [`old-${i}`, exchange(`old-${i}`, i)]),
        );
        const { fake, sync, chat } = await boot((fake) =>
            fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: fake.chat("c", "k")!.revision,
                    ops: [{ op: "meta", set: { oocLog: initial, oocSegment: segment } }],
                },
            ]),
        );
        try {
            const baseRevision = fake.chat("c", "k")!.revision;
            const removalsA = oocPrune(initial, segment, [])!;
            const removalsB = oocPrune(plain(chat.findChat(refK)!.oocLog), segment, [])!;
            expect(removalsA).toEqual(["old-0"]);
            expect(removalsB).toEqual(removalsA);
            const a = { ...exchange("A", 1000), segment: "current" };
            const b = { ...exchange("B", 1001), segment: "current" };
            // The first writer lands while the tab still holds the same full-log revision.
            fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision,
                    ops: [{ op: "meta", merge: { oocLog: { A: a } }, mergeUnset: { oocLog: removalsA } }],
                },
            ]);
            chat.mergeChatMeta(refK, "oocLog", { B: b }, removalsB);
            fake.holdNextBatch = true;
            const saving = sync.flushResources();
            await vi.waitFor(() => expect(fake.releaseBatch).not.toBeNull());
            chat.setChatMeta(refK, { note: "queued behind the OOC merge" });
            fake.releaseBatch!();
            expect(await saving).toEqual({ discarded: [], refused: [] });
            expect(Object.keys(fake.chat("c", "k")!.data.oocLog)).toHaveLength(201);
            expect(fake.chat("c", "k")!.data.oocLog).toEqual({
                ...Object.fromEntries(Object.entries(initial).filter(([id]) => id !== "old-0")),
                A: a,
                B: b,
            });
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(fake.chat("c", "k")!.data.note).toBe("queued behind the OOC merge");
            expect(sync.refusedItems()).toEqual([]);
            expect(alerts.error).not.toHaveBeenCalled();
        } finally {
            sync.stopResourceSync();
        }
    });

    it("waits for chat work already in flight", async () => {
        const { fake, sync, chat } = await boot();
        fake.holdNextBatch = true;
        chat.setChatMeta(refK, { note: "in flight" });
        const first = sync.flushResources();
        await vi.waitFor(() => expect(fake.releaseBatch).not.toBeNull());
        let secondSettled = false;
        const second = sync.flushResources().then((result) => {
            secondSettled = true;
            return result;
        });
        await vi.advanceTimersByTimeAsync(50);
        expect(secondSettled).toBe(false);
        expect((fake.chat("c", "k")!.data as any).note).toBe("");
        fake.releaseBatch!();
        await first;
        expect((await second).discarded).toEqual([]);
        expect((fake.chat("c", "k")!.data as any).note).toBe("in flight");
    });

    it("keeps a chat edit made during a request queued and sends it in the next cycle", async () => {
        const { fake, sync, chat } = await boot();
        fake.holdNextBatch = true;
        chat.setMessageText(refK, "a", "first");
        const flushed = sync.flushResources();
        await vi.waitFor(() => expect(fake.releaseBatch).not.toBeNull());
        chat.setMessageText(refK, "a", "second");
        chat.setChatMeta(refK, { note: "meanwhile" });
        fake.releaseBatch!();
        await flushed;
        expect(fake.texts("c", "k")[0]).toBe("first");
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(fake.texts("c", "k")[0]).toBe("second");
        expect((fake.chat("c", "k")!.data as any).note).toBe("meanwhile");
        expect(fake.batchCount()).toBe(2);
    });

    it("treats a create whose answer was lost as landed", async () => {
        const { fake, sync, chat } = await boot();
        fake.dropNextBatchResponse = true;
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "old")] } as any);
        const flushing = sync.flushResources();
        // The create's answer is lost; the edit lands while the flush waits out its backoff.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        expect(fake.chat("c", "n")).not.toBeNull();
        chat.setMessageText({ chaId: "c", chatId: "n" }, "x", "newer");
        expect((await settleFlush(flushing)).discarded).toEqual([]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(fake.texts("c", "n")).toEqual(["newer"]);
        expect(alerts.normal).not.toHaveBeenCalled();
    });
});

describe("request caps", () => {
    async function measureOversizedUnit(matches: (part: Record<string, unknown>) => boolean) {
        const sizing = await import("../utf8ByteLength");
        const measure = sizing.utf8ByteLength;
        const oversizedBytes = 100 * 1024 * 1024 - 64 * 1024 - 38 + 1;
        vi.spyOn(sizing, "utf8ByteLength").mockImplementation((text) => {
            if (!text.startsWith("{")) return measure(text);
            let part: Record<string, unknown>;
            try {
                part = JSON.parse(text);
            } catch {
                return measure(text);
            }
            return matches(part) ? oversizedBytes : measure(text);
        });
    }

    it("refuses a character one byte over the framed cap and holds its first chat while settings save", async () => {
        const { fake, sync, settings } = await boot();
        const { addCharacter } = await import("../characterStore.svelte");
        await measureOversizedUnit(
            ({ kind, id, baseRevision }) => kind === "characters" && id === "d" && baseRevision === null,
        );
        addCharacter({
            chaId: "d",
            name: "D",
            type: "character",
            chats: [{ id: "d1", name: "First chat", message: [] }],
        });
        settings.ui.theme = "independent theme";

        await expect(sync.flushResources()).rejects.toMatchObject({ status: 413 });
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({ kind: "record", resourceKind: "characters", id: "d" }),
        ]);
        for (const body of fake.batchBodies()) {
            expect(body.ops).not.toContainEqual(expect.objectContaining({ kind: "characters", id: "d" }));
            expect(body.chats).toEqual([]);
        }
        expect(fake.record("characters", "d")).toBeNull();
        expect(fake.chat("d", "d1")).toBeNull();
        expect(fake.record("ui", "main")!.data.theme).toBe("independent theme");
    });

    it("quarantines a single append one byte over the framed cap while another chat saves", async () => {
        const { fake, sync, chat } = await boot();
        await measureOversizedUnit(
            ({ characterId, chatId, ops }) =>
                characterId === "c" &&
                chatId === "k" &&
                Array.isArray(ops) &&
                ops.length === 1 &&
                ops[0].op === "append",
        );
        chat.appendMessage(refK, m("d", "oversized append"));
        chat.setChatMeta(refJ, { note: "independent edit" });

        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({ kind: "chat", chatId: "k", reason: "The chat k is too large to save" }),
        ]);
        expect(
            fake.batchBodies().flatMap((body) => body.chats.map((group: { chatId: string }) => group.chatId)),
        ).toEqual(["j"]);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(fake.chat("c", "j")!.data.note).toBe("independent edit");
    });

    it("repeats pre-dispatch oversized notices after an edit and Retry without automatic attempts or blocking unrelated saves", async () => {
        const { fake, sync, chat, settings } = await boot();
        const collect = chat.takeChatWork;
        const padding: ChatOp = { op: "meta", set: {} };
        // Simulate an indivisible oversized group at the collection boundary. The real planner
        // checks its existing operation cap, avoiding a 100 MiB byte-cap fixture; quarantine,
        // serialization, explicit release and all unrelated work stay real.
        const oversized = vi.spyOn(chat, "takeChatWork").mockImplementation((...args) => {
            const work = collect(...args);
            return {
                ...work,
                groups: work.groups.map((group) =>
                    group.chatId === "k"
                        ? {
                              ...group,
                              ops: [
                                  ...group.ops,
                                  ...Array<ChatOp>(sync.MAX_BATCH_OPERATIONS + 1 - group.ops.length).fill(padding),
                              ],
                          }
                        : group,
                ),
            };
        });
        chat.setMessageText(refK, "a", "kept draft");
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        const [item] = sync.refusedItems();
        expect(item).toMatchObject({ kind: "chat", chatId: "k", reason: "The chat k is too large to save" });
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith("The chat k is too large to save");
        expect(fake.batchCount()).toBe(0);

        chat.setMessageText(refK, "a", "edited but still oversized");
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(alerts.error).toHaveBeenCalledTimes(2);
        expect(sync.refusedItems()[0].key).toBe(item.key);
        sync.retryRefused(item.key);
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(alerts.error.mock.calls.map(([text]) => text)).toEqual(Array(3).fill("The chat k is too large to save"));
        expect(fake.batchCount()).toBe(0);
        expect(chat.findChat(refK)!.message[0].data).toBe("edited but still oversized");
        expect(fake.texts("c", "k")[0]).toBe("A");

        const attempts = oversized.mock.calls.length;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(oversized).toHaveBeenCalledTimes(attempts);
        expect(fake.batchCount()).toBe(0);
        chat.setChatMeta(refJ, { note: "unrelated save" });
        settings.ui.theme = "unrelated theme";
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: ["chats/c/k"] });
        expect(fake.chat("c", "j")!.data.note).toBe("unrelated save");
        expect(fake.record("ui", "main")!.data.theme).toBe("unrelated theme");
        expect(
            fake
                .batchBodies()
                .flatMap((body) => body.chats ?? [])
                .map((group: { chatId: string }) => group.chatId),
        ).toEqual(["j"]);
        expect(alerts.error).toHaveBeenCalledTimes(3);
    });

    it("sends more than 5,000 unsent ops of one chat over several requests without losing any or blocking other chats", async () => {
        const { fake, sync, chat } = await boot();
        for (let index = 0; index <= 5000; index += 1) {
            if (index % 2 === 1) {
                chat.setChatMeta(refK, { note: `note ${index}` });
            } else {
                chat.setMessageText(refK, "a", `text ${index}`);
            }
        }
        chat.setChatMeta(refJ, { note: "must persist" });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(fake.texts("c", "k")[0]).toBe("text 5000");
        expect((fake.chat("c", "k")!.data as any).note).toBe("note 4999");
        expect((fake.chat("c", "j")!.data as any).note).toBe("must persist");
        const nested = fake
            .batchBodies()
            .map((body) => body.chats.reduce((sum: number, group: any) => sum + group.ops.length, 0));
        expect(nested.length).toBeGreaterThanOrEqual(2);
        expect(Math.max(...nested)).toBeLessThanOrEqual(5000);
        expect(nested.reduce((sum, count) => sum + count, 0)).toBe(5002);
        expect(chat.hasChatWork()).toBe(false);
    });

    it("bases a reorder sent in a later request on the order revision its own earlier request produced", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        chat.reorderChats("c", ["j", "k"]);
        chat.createChat("c", { id: "n", name: "N", message: [] } as any);
        for (let index = 0; index < 4999; index += 1) {
            if (index % 2 === 1) {
                chat.setChatMeta(refK, { note: `note ${index}` });
            } else {
                chat.setMessageText(refK, "a", `text ${index}`);
            }
        }
        expect(mirrorIds()).toEqual(["j", "k", "n"]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalled();
        const bodies = fake.batchBodies();
        expect(bodies.length).toBeGreaterThanOrEqual(2);
        // The create went in an earlier request than the reorder.
        const createRequest = bodies.findIndex((body) => body.chats.some((group: any) => group.chatId === "n"));
        const orderRequest = bodies.findIndex((body) => body.chatOrders.length > 0);
        expect(createRequest).toBeGreaterThanOrEqual(0);
        expect(orderRequest).toBeGreaterThan(createRequest);
        expect(fake.order("c")!.ids).toEqual(["j", "k", "n"]);
        expect(mirrorIds()).toEqual(["j", "k", "n"]);
    });
});

describe("pagehide", () => {
    it("sends pending by-id work with keepalive requests, one per chat, and a page that survives settles its revision so a later current-revision op does not conflict with its own write", async () => {
        const { fake, sync, chat } = await boot();
        // The unload request bypasses `authFetch` (a pre-signed token, `keepalive`): the raw fetch.
        // Listeners of earlier module graphs stay on the shared window; only this graph's epoch counts.
        const keepalive: RequestInit[] = [];
        vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
            if (new Headers(init.headers).get(RESOURCE_EPOCH_HEADER) === fake.store.epoch()) {
                keepalive.push(init);
            }
            return fake.fetch(path, init);
        });
        chat.setMessageText(refK, "a", "unload write");
        chat.setChatMeta(refJ, { note: "j is not held" });
        const batches = fake.batchCount();

        window.dispatchEvent(new Event("pagehide"));
        // The pending by-id work of each existing chat in its own request.
        expect(keepalive).toHaveLength(2);
        expect(keepalive.map((init) => init.keepalive)).toEqual([true, true]);
        expect(new Headers(keepalive[0].headers).get("risu-auth")).toBe("signed-token");
        // Each with its group id, as every group the tab sends.
        expect(JSON.parse(keepalive[0].body as string)).toEqual({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: expect.any(String),
                    groupId: expect.any(String),
                    ops: [expectedTextEdit("a", "A", "unload write")],
                },
            ],
        });
        expect(JSON.parse(keepalive[1].body as string)).toEqual({
            chats: [
                {
                    characterId: "c",
                    chatId: "j",
                    baseRevision: expect.any(String),
                    groupId: expect.any(String),
                    ops: [{ op: "meta", set: { note: "j is not held" }, unset: [] }],
                },
            ],
        });
        expect(JSON.parse(keepalive[0].body as string).chats[0].groupId).not.toBe(
            JSON.parse(keepalive[1].body as string).chats[0].groupId,
        );
        await vi.waitFor(() => expect(fake.texts("c", "k")[0]).toBe("unload write"));
        await vi.waitFor(() => expect((fake.chat("c", "j")!.data as any).note).toBe("j is not held"));

        // The page survived (back-forward cache): the answers settle k and j, and k's later work
        // goes out on the revision the unload write produced.
        chat.setChatMeta(refK, { note: "after the page came back" });
        await vi.waitFor(() => expect(chat.hasChatWork()).toBe(true));
        await sync.flushResources();
        expect((fake.chat("c", "j")!.data as any).note).toBe("j is not held");
        expect((fake.chat("c", "k")!.data as any).note).toBe("after the page came back");
        const groupsSent = fake
            .batchBodies()
            .slice(batches)
            .flatMap((body) => body.chats ?? [])
            .filter((group: any) => group.chatId === "k");
        // The unload request's group, then the note; the text the unload request carried is not sent again.
        expect(groupsSent.map((group: any) => group.ops.map((op: any) => op.op))).toEqual([["setText"], ["meta"]]);

        // A current-revision op (a bulk removal) needs the current revision (a self-conflict would
        // reload the chat with the notice and discard its work).
        chat.removeMessages(refK, ["b", "c"]);
        const flushed = await sync.flushResources();
        expect(flushed.discarded).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(fake.texts("c", "k")).toEqual(["unload write"]);
    });

    it("sends nothing without pending work, and resumes a chat's saving when the unload request fails", async () => {
        const { fake, sync, chat } = await boot();
        let calls = 0;
        vi.stubGlobal("fetch", (_path: string, init: RequestInit) => {
            if (new Headers(init.headers).get(RESOURCE_EPOCH_HEADER) === fake.store.epoch()) {
                calls += 1;
            }
            return Promise.reject(new TypeError("Failed to fetch"));
        });
        window.dispatchEvent(new Event("pagehide"));
        expect(calls).toBe(0);

        chat.setMessageText(refK, "a", "unload write");
        window.dispatchEvent(new Event("pagehide"));
        expect(calls).toBe(1);
        // A chat whose unload request is out sends nothing until the answer or the failure.
        chat.setChatMeta(refK, { note: "queued behind the unload request" });
        await vi.waitFor(() => expect(chat.hasChatWork()).toBe(true));
        await sync.flushResources();
        expect((fake.chat("c", "k")!.data as any).note).toBe("queued behind the unload request");
        expect(fake.texts("c", "k")[0]).toBe("unload write");
    });
});

// A row rendered before its chat's first save has no transform context, so the chat module counts
// the first revision it holds for a chat (`chatSaveVersion`, reactive), and `Chat.svelte` renders
// the chat's rows again when that count moves.

describe("a chat's first save (chatSaveVersion)", () => {
    const refN = { chaId: "c", chatId: "n" };

    it("moves once when a new chat's create is acknowledged (a reactive change), never for the boot seed, a later save, or another chat", async () => {
        const { fake, sync, chat } = await boot();
        // Loaded after the boot's module reset, so the probe and the chat module share one Svelte runtime.
        const { createProbe } = await import("./reactiveProbe.svelte");
        const { flushSync } = await import("svelte");
        expect(chat.chatSaveVersion(refK)).toBe(0);
        chat.setChatMeta(refK, { note: "saved again" });
        await sync.flushResources();
        expect(chat.chatSaveVersion(refK)).toBe(0);

        const probe = createProbe(() => chat.chatSaveVersion(refN));
        fake.holdNextBatch = true;
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "X")] } as any);
        const first = sync.flushResources();
        await vi.waitFor(() => expect(fake.releaseBatch).not.toBeNull());
        expect(chat.heldChatRevision(refN)).toBeNull();
        expect(chat.chatSaveVersion(refN)).toBe(0);
        fake.releaseBatch!();
        await first;
        flushSync();
        expect(chat.heldChatRevision(refN)).not.toBeNull();
        expect(probe.seen).toEqual([0, 1]);

        chat.setMessageText(refN, "x", "Y");
        chat.setChatMeta(refK, { note: "and again" });
        await sync.flushResources();
        flushSync();
        expect(fake.texts("c", "n")).toEqual(["Y"]);
        expect(probe.seen).toEqual([0, 1]);
        expect(chat.chatSaveVersion(refK)).toBe(0);
        expect(chat.chatSaveVersion({ chaId: "c", chatId: "j" })).toBe(0);
        probe.dispose();
    });

    it("moves once for a create whose answer was lost, when the next flush recognizes it as landed", async () => {
        const { fake, sync, chat } = await boot();
        fake.dropNextBatchResponse = true;
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "X")] } as any);
        const flushing = sync.flushResources();
        // The answer is lost: the create is in doubt while the flush waits out its backoff.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        expect(fake.chat("c", "n")).not.toBeNull();
        expect(chat.chatSaveVersion(refN)).toBe(0);
        chat.setMessageText(refN, "x", "after the lost answer");
        expect((await settleFlush(flushing)).discarded).toEqual([]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(fake.texts("c", "n")).toEqual(["after the lost answer"]);
        expect(chat.chatSaveVersion(refN)).toBe(1);
        chat.setMessageText(refN, "x", "later");
        await sync.flushResources();
        expect(chat.chatSaveVersion(refN)).toBe(1);
    });
});

// A by-id edit of a message another tab removed is reported `missing` per op while the rest of its
// group commits (no discard, no notice; the idle read drops the message from the mirror), and an
// append after a removed anchor is re-anchored to the end after the read-back instead of discarding
// the chat's work.

describe("missing targets and gone anchors", () => {
    const texts = (chat: ChatModule, ref = refK) => chat.findChat(ref)!.message.map((message) => message.data);
    /** Another tab removes `ids` from `k` on the current revision. */
    const removeElsewhere = (fake: StoreBackedServer, ids: string[]) =>
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "remove", ids }],
            },
        ]);
    /** The groups of `k` the server received, in order (as sent). */
    const sentGroups = (fake: StoreBackedServer) =>
        fake
            .batchBodies()
            .flatMap((body) => body.chats ?? [])
            .filter((group: any) => group.chatId === "k");
    /** The groups of `k` the server received, in order (their ops). */
    const sentOps = (fake: StoreBackedServer) => sentGroups(fake).map((group: any) => group.ops);

    it("saves the append of a group whose edit names a message another tab removed, with no discard or notice, and the idle read removes the message from the mirror", async () => {
        const { fake, sync, chat } = await boot();
        removeElsewhere(fake, ["b"]);
        chat.setMessageText(refK, "b", "edit of a removed message");
        chat.appendMessage(refK, m("d", "D"));
        expect(texts(chat)).toEqual(["A", "edit of a removed message", "C", "D"]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(sentOps(fake)).toEqual([
            [
                expectedTextEdit("b", "B", "edit of a removed message"),
                { op: "append", messages: [m("d", "D")], anchor: { end: true } },
            ],
        ]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(alerts.error).not.toHaveBeenCalled();
        // Acknowledged with `b` missing: the chat is stale, and the idle read drops `b`.
        await vi.waitFor(() => expect(texts(chat)).toEqual(["A", "C", "D"]), { timeout: 5000 });
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(chat.hasChatWork()).toBe(false);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
    });

    it("keeps only missing by-id edits as a recovery draft when the rest of the group saves", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const { fake, sync, chat } = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        try {
            removeElsewhere(fake, ["b"]);
            const translation = {
                text: "Lost translation",
                sourceHash: translationSourceHash("Lost replacement"),
                targetLanguage: "ko",
                translatedAt: 1,
            };
            chat.setMessageText(refK, "a", "Saved A");
            chat.setMessageText(refK, "b", "Lost text");
            chat.appendMessage(refK, m("d", "Saved append"));
            chat.replaceMessage(refK, m("b", "Lost replacement"));
            chat.patchMessage(refK, "a", { name: "Saved speaker" });
            chat.patchMessage(refK, "b", { name: "Lost speaker" });
            chat.setChatMeta(refK, { note: "Saved note" });
            expect(chat.setMessageTranslation(refK, "b", translation)).toBe(true);

            const result = await sync.flushResources();
            expect(result.discarded).toEqual([]);
            expect(result.refused).toEqual([]);
            expect(fake.texts("c", "k")).toEqual(["Saved A", "C", "Saved append"]);
            expect(fake.chat("c", "k")!.data.note).toBe("Saved note");
            expect(fake.chat("c", "k")!.data.message[0].name).toBe("Saved speaker");
            expect(alerts.normal).not.toHaveBeenCalled();
            expect(alerts.error).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(500);
            const drafts = await journal.listDrafts();
            expect(drafts).toHaveLength(1);
            const draft = drafts[0];
            expect(draft).toMatchObject({ scope: "chat", target: "c\0k" });
            if (draft.scope !== "chat") throw new Error("Missing chat recovery draft");
            expect(Object.keys(draft.layers)).toEqual(["pending"]);
            expect(draft.layers.pending!.value.ops.map((item) => item.op)).toEqual([
                expectedTextEdit("b", "B", "Lost text"),
                { op: "setMessage", message: m("b", "Lost replacement") },
                { op: "patchMessage", id: "b", set: { name: "Lost speaker" } },
                { op: "setTranslation", id: "b", translation },
            ]);
            expect(chat.chatDiscardsSince(0)).toEqual([]);
            expect(alerts.normal).not.toHaveBeenCalled();
        } finally {
            sync.stopResourceSync();
            await journal.close();
        }
    });

    it("re-anchors an append after a message another tab removed to the end, keeps a later append anchored on it, and retries with no discard or notice", async () => {
        const { fake, sync, chat } = await boot();
        removeElsewhere(fake, ["b"]);
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        chat.appendMessage(refK, m("e", "E"), { anchor: { after: "d" } });
        expect(texts(chat)).toEqual(["A", "B", "D", "E", "C"]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        // The refused group, then the retry: `d` at the end, `e` still after `d`.
        expect(sentOps(fake).map((ops) => ops.map((op: any) => op.anchor))).toEqual([
            [{ after: "b" }, { after: "d" }],
            [{ end: true }, { after: "d" }],
        ]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D", "E"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(alerts.error).not.toHaveBeenCalled();
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        // The idle read puts the mirror in the server's order.
        await vi.waitFor(() => expect(texts(chat)).toEqual(["A", "C", "D", "E"]), { timeout: 5000 });
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(chat.hasChatWork()).toBe(false);
    });

    it("re-anchors the appends queued during the conflict's read-back as well, in order, and sends them after the repaired group in their own group", async () => {
        const { fake, sync, chat } = await boot();
        removeElsewhere(fake, ["b"]);
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        let queued = false;
        fake.failNext = {
            status: 500,
            times: 1,
            match: (path) => {
                if (path === "/api/resources/read" && !queued) {
                    // While the server copy is read back: another append after the gone anchor, and
                    // one after the message the first append inserts.
                    queued = true;
                    chat.appendMessage(refK, m("e", "E"), { anchor: { after: "b" } });
                    chat.appendMessage(refK, m("f", "F"), { anchor: { after: "e" } });
                }
                return false;
            },
        };
        const result = await sync.flushResources();
        fake.failNext = null;
        expect(queued).toBe(true);
        expect(result.discarded).toEqual([]);
        // The refused group, then its repair alone as the chat's resend (a new group id, on the same
        // base); the appends queued during the read-back were re-anchored too and wait behind it.
        const anchors = () => sentOps(fake).map((ops) => ops.map((op: any) => [op.messages[0].chatId, op.anchor]));
        expect(anchors().slice(0, 2)).toEqual([[["d", { after: "b" }]], [["d", { end: true }]]]);
        const [refused, repaired] = sentGroups(fake);
        expect(repaired.groupId).not.toBe(refused.groupId);
        expect(repaired.retry).toBeUndefined();
        expect(repaired.baseRevision).toBe(refused.baseRevision);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D"]);
        // The flush captured its obligations before those appends were queued: the next one sends
        // them, in order, in their own group.
        const later = await sync.flushResources();
        expect(later.discarded).toEqual([]);
        expect(anchors()).toEqual([
            [["d", { after: "b" }]],
            [["d", { end: true }]],
            [
                ["e", { end: true }],
                ["f", { after: "e" }],
            ],
        ]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D", "E", "F"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        await vi.waitFor(() => expect(texts(chat)).toEqual(["A", "C", "D", "E", "F"]), { timeout: 5000 });
        expect(chat.hasChatWork()).toBe(false);
    });

    it("repairs the refused append even when the work queued meanwhile needs the current revision (a bulk removal): that work conflicts on its own later, and only it is discarded with the notice", async () => {
        const { fake, sync, chat } = await boot();
        removeElsewhere(fake, ["b"]);
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        let queued = false;
        fake.failNext = {
            status: 500,
            times: 1,
            match: (path) => {
                if (path === "/api/resources/read" && !queued) {
                    queued = true;
                    chat.removeMessages(refK, ["a", "c"]);
                }
                return false;
            },
        };
        const result = await sync.flushResources();
        fake.failNext = null;
        expect(queued).toBe(true);
        // The repaired append is resent alone and lands; nothing is discarded by it.
        expect(result.discarded).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(
            sentOps(fake)
                .slice(0, 2)
                .map((ops) => ops.map((op: any) => op.op)),
        ).toEqual([["append"], ["append"]]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D"]);
        // The removal goes out in its own group on the revision this tab holds, which is not the
        // current one (the repair's answer was stale): it conflicts, the chat is replaced by the
        // server copy, and only the removal is discarded.
        const later = await sync.flushResources();
        expect(later.discarded).toEqual(["chats/c/k"]);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(sentOps(fake)).toHaveLength(3);
        expect(sentOps(fake)[2]).toEqual([{ op: "remove", ids: ["a", "c"] }]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D"]);
        expect(texts(chat)).toEqual(["A", "C", "D"]);
        expect(chat.hasChatWork()).toBe(false);
    });

    it("repairs a gone anchor once: a retry that conflicts for another reason (an existing id with other content) takes the ordinary recovery", async () => {
        const { fake, sync, chat } = await boot();
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [
                    { op: "remove", ids: ["b"] },
                    { op: "append", messages: [m("d", "theirs")], anchor: { end: true } },
                ],
            },
        ]);
        chat.appendMessage(refK, m("d", "mine"), { anchor: { after: "b" } });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(sentOps(fake).map((ops) => ops.map((op: any) => op.anchor))).toEqual([
            [{ after: "b" }],
            [{ end: true }],
        ]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "theirs"]);
        expect(texts(chat)).toEqual(["A", "C", "theirs"]);
        expect(chat.hasChatWork()).toBe(false);
    });

    it("takes the ordinary recovery when the chat was replaced by another of the same id meanwhile", async () => {
        const { fake, sync, chat } = await boot();
        const revision = fake.chat("c", "k")!.revision;
        fake.deleteChatForever("c", "k");
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "k", name: "K2", message: [m("a", "A"), m("c", "C")] } as any }],
            },
        ]);
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(sentOps(fake)).toHaveLength(1);
        expect(fake.texts("c", "k")).toEqual(["A", "C"]);
        expect(texts(chat)).toEqual(["A", "C"]);
        expect(chat.hasChatWork()).toBe(false);
    });

    it("re-anchors the append of a chat a server job streams into instead of deferring it, keeping the streamed text", async () => {
        const { fake, sync, chat } = await boot();
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "a", generationId: "g", text: "streamed", seq: 0 });
        removeElsewhere(fake, ["b"]);
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(sentOps(fake).map((ops) => ops.map((op: any) => op.anchor))).toEqual([
            [{ after: "b" }],
            [{ end: true }],
        ]);
        expect(fake.texts("c", "k")).toEqual(["A", "C", "D"]);
        // The chat was not replaced: the streamed text and the local order stay until the job ends.
        expect(texts(chat)).toEqual(["streamed", "B", "D", "C"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        chat.endServerJob("J");
        expect((await sync.flushResources()).discarded).toEqual([]);
        // The job's end leaves the chat for the idle read in the next cycle.
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(texts(chat)).toEqual(["A", "C", "D"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(chat.hasChatWork()).toBe(false);
    });

    it("settles a missing target of the unload request as a no-op, and the page that survives removes the message with the idle read", async () => {
        const { fake, sync, chat } = await boot();
        const keepalive: RequestInit[] = [];
        vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
            if (new Headers(init.headers).get(RESOURCE_EPOCH_HEADER) === fake.store.epoch()) {
                keepalive.push(init);
            }
            return fake.fetch(path, init);
        });
        removeElsewhere(fake, ["b"]);
        chat.setMessageText(refK, "b", "unload write of a removed message");
        chat.setChatMeta(refK, { note: "with it" });
        window.dispatchEvent(new Event("pagehide"));
        expect(keepalive).toHaveLength(1);
        await vi.waitFor(() => expect((fake.chat("c", "k")!.data as any).note).toBe("with it"));
        expect(fake.texts("c", "k")).toEqual(["A", "C"]);
        // The page survived: the answer settles the group, nothing is discarded, and the chat is read.
        expect((await sync.flushResources()).discarded).toEqual([]);
        await vi.waitFor(() => expect(texts(chat)).toEqual(["A", "C"]), { timeout: 5000 });
        expect((chat.findChat(refK) as any).note).toBe("with it");
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expect(chat.hasChatWork()).toBe(false);
    });
});
