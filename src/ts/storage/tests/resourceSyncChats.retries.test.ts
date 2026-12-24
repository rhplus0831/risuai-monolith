import { expectNoChatWork } from "./expectNoChatWork";
import { expectedMetaEdit } from "./expectedMetaEdit";
import { expectedTextEdit } from "./expectedTextEdit";
import { describe, expect, it, vi } from "vitest";
import { advanceUntil, settleFlush } from "./flushRetry";
import { m, refJ, refK } from "./mutationStoresHarness";
import { setupResourceSyncChatsTests, type ChatModule, type Sync } from "./resourceSyncChatsHarness";
import type { StoreBackedServer } from "./storeBackedServer";

// Retries of chat writes whose server answers were lost, including character creation and re-addition.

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
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

const boot = setupResourceSyncChatsTests(server);

describe("a new character whose create answer was lost", () => {
    const ref = { chaId: "d", chatId: "d1" };

    async function loseCharacterCreate() {
        // `boot` has no change feed: only the retry's conflict read can acknowledge the create.
        const h = await boot();
        const characterStore = await import("../characterStore.svelte");
        characterStore.addCharacter({
            chaId: "d",
            name: "D",
            chats: [{ id: "d1", name: "First", message: [m("x", "Original")] }],
        });
        h.fake.dropNextBatchResponse = true;
        // The flush that lost the answer waits out its backoff while the test acts.
        const flushing = h.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.fake.batchBodies()).toHaveLength(1);
        const [batch] = h.fake.batchBodies();
        const create = batch.ops.find((op: any) => op.kind === "characters" && op.id === "d");
        expect(create).toMatchObject({ baseRevision: null });
        expect(batch.chats).toEqual([
            expect.objectContaining({
                characterId: "d",
                chatId: "d1",
                ops: [expect.objectContaining({ op: "create" })],
            }),
        ]);
        expect(h.fake.record("characters", "d")!.data).toEqual(create.data);
        expect(h.fake.texts("d", "d1")).toEqual(["Original"]);
        h.fake.requests.length = 0;
        return { ...h, characterStore, create, flushing };
    }

    it("saves later chat edits after adopting a lost character create without a reload", async () => {
        const { fake, sync, chat, create, flushing } = await loseCharacterCreate();
        chat.setMessageText(ref, "x", "Edited after the lost answer");
        chat.setChatMeta(ref, { note: "Keep this note too" });

        expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        // Recreating the landed character on a null base conflicts; the summary read must keep
        // both the lost chat create's resend and the newer edits until this flush saves them.
        expect(fake.batchBodies()[0].ops).toContainEqual(create);
        expect(fake.texts("d", "d1")).toEqual(["Edited after the lost answer"]);
        expect(fake.chat("d", "d1")!.data.note).toBe("Keep this note too");
        expect(chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("saves replacement chats after a removed character's lost create is adopted and its deletion fails, and keeps the dropped chat after them without a delete", async () => {
        const { fake, sync, chat, characterStore, create, flushing } = await loseCharacterCreate();
        expect(characterStore.removeCharacter("d")).toBe(true);
        // Let the lost create's retry conflict first; fail only the delete that follows adoption.
        fake.failNext = {
            status: 500,
            times: 1,
            match: (path) =>
                path === "/api/resources/batch" &&
                fake
                    .batchBodies()
                    .at(-1)
                    .ops.some((op: any) => op.kind === "characters" && op.id === "d" && op.delete),
        };
        // The flush's retry conflicts and adopts the create; the deletion then fails and the flush
        // waits out its backoff again.
        await advanceUntil(() => fake.failNext === null);
        expect(fake.batchBodies()[0].ops).toContainEqual(create);
        expect(fake.record("characters", "d")!.data.name).toBe("D");
        expect(fake.texts("d", "d1")).toEqual(["Original"]);

        characterStore.addCharacter({
            chaId: "d",
            name: "Replacement",
            chats: [{ id: "replacement", name: "Replacement chat", message: [m("r", "Replacement transcript")] }],
        });
        const sentBefore = fake.batchCount();
        // The replacement drops `d1`: the server still holds it, so it stays after the replacement's chats.
        expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        const collection = fake.store.readRefs([], { chatCollections: ["d"] }).chatCollections[0];
        expect(collection.order?.ids).toEqual(["replacement", "d1"]);
        expect(
            collection.chats.map((entry) => ({
                id: entry.id,
                texts: entry.data.message.map((message) => message.data),
            })),
        ).toEqual([
            { id: "d1", texts: ["Original"] },
            { id: "replacement", texts: ["Replacement transcript"] },
        ]);
        const sent = fake.batchBodies().slice(sentBefore);
        expect(sent.flatMap((body) => body.chats ?? []).flatMap((group: any) => group.ops)).not.toContainEqual({
            op: "delete",
        });
        for (const order of sent.flatMap((body) => body.chatOrders ?? [])) {
            expect([...order.ids].sort()).toEqual(["d1", "replacement"]);
        }
        expect(chat.chatList("d").map((entry) => entry.id)).toEqual(["replacement", "d1"]);
        expect(fake.record("characters", "d")!.data.name).toBe("Replacement");
        expect(chat.hasUnsavedChatWork()).toBe(false);
    });
});

// Each case needs more than the 5,000 operations one batch may carry (the server's cap), queued one
// call at a time and applied by the store: about a quarter second of CPU.

describe("group idempotency ids", () => {
    /** The groups of `chatId` the server received, in order (as sent). */
    const groupsOf = (fake: StoreBackedServer, chatId = "k") =>
        fake
            .batchBodies()
            .flatMap((body) => body.chats ?? [])
            .filter((group: any) => group.chatId === chatId);
    const texts = (chat: ChatModule, ref = refK) => chat.findChat(ref)!.message.map((message) => message.data);
    /** Another tab's write on the current revision of `k`, with its own group id. */
    const elsewhere = (fake: StoreBackedServer, ops: any[], groupId: string) =>
        fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision: fake.chat("c", "k")!.revision, ops, groupId }]);

    it("resends a lost group alone, exactly as sent with its id and retry, answered as the duplicate it is; the work typed meanwhile follows in its own group with a new id", async () => {
        const { fake, sync, chat } = await boot();
        chat.appendMessage(refK, m("d", "D"));
        chat.setMessageText(refK, "d", "edited");
        fake.dropNextBatchResponse = true;
        const flushing = sync.flushResources();
        // The answer is lost; the note is typed while the flush waits out its backoff.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "edited"]);
        const [lost] = groupsOf(fake);
        expect(lost.groupId).toEqual(expect.any(String));
        expect(lost.retry).toBeUndefined();
        const landed = fake.chat("c", "k")!.revision;
        chat.setChatMeta(refK, { note: "typed during the flight" });
        expect((await settleFlush(flushing)).discarded).toEqual([]);
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        const sent = groupsOf(fake);
        expect(sent).toHaveLength(3);
        expect(sent[1]).toEqual({ ...lost, retry: true });
        // On the revision the duplicate answer reported (the lost group's), with a fresh id.
        expect(sent[2]).toEqual({
            characterId: "c",
            chatId: "k",
            baseRevision: landed,
            groupId: expect.any(String),
            ops: [expectedMetaEdit({ note: "typed during the flight" }, { note: "" })],
        });
        expect(sent[2].groupId).not.toBe(lost.groupId);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "edited"]);
        expect((fake.chat("c", "k")!.data as any).note).toBe("typed during the flight");
        expect(texts(chat)).toEqual(["A", "B", "C", "edited"]);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(alerts.error).not.toHaveBeenCalled();
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expectNoChatWork(chat);
    });

    it("does not revert another tab's later edit with a replayed setText", async () => {
        const { fake, sync, chat } = await boot();
        chat.setMessageText(refK, "a", "mine");
        fake.dropNextBatchResponse = true;
        const flushing = sync.flushResources();
        // The answer is lost; another tab edits while the flush waits out its backoff.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        elsewhere(fake, [{ op: "setText", id: "a", text: "theirs" }], "other");
        const result = await settleFlush(flushing);
        expect(result.discarded).toEqual([]);
        expect(fake.texts("c", "k")[0]).toBe("theirs");
        expect(groupsOf(fake).map((group: any) => [group.ops[0].text, group.retry])).toEqual([
            ["mine", undefined],
            ["mine", true],
        ]);
        expect(alerts.normal).not.toHaveBeenCalled();
        expectNoChatWork(chat);
    });

    it("keeps the same id, base, and ops over repeated losses", async () => {
        const { fake, sync, chat } = await boot();
        chat.setMessageText(refK, "a", "mine");
        fake.dropNextBatchResponse = true;
        const flushing = sync.flushResources();
        // The resend after the first loss loses its answer too; the flush retries again.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        fake.dropNextBatchResponse = true;
        await advanceUntil(() => fake.batchCount() === 2);
        expect(fake.dropNextBatchResponse).toBe(false);
        expect((await settleFlush(flushing)).discarded).toEqual([]);
        const sent = groupsOf(fake);
        expect(sent.map((group: any) => group.retry)).toEqual([undefined, true, true]);
        expect(
            new Set(sent.map((group: any) => JSON.stringify([group.groupId, group.baseRevision, group.ops]))).size,
        ).toBe(1);
        expect(fake.texts("c", "k")[0]).toBe("mine");
        // Written once: the revision moved by one.
        expect(fake.chat("c", "k")!.revision).toBe(
            sent[0].baseRevision.replace(/:\d+$/, (end: string) => `:${Number(end.slice(1)) + 1}`),
        );
        expectNoChatWork(chat);
    });

    it("keeps a lost group's doubt through a failed recovery read and through another chat's conflict that rolls the batch back", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        chat.setMessageText(refK, "a", "mine");
        fake.dropNextBatchResponse = true;
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        // While the flush waits out its backoff, another tab deletes `j`; this tab edits it: its group
        // conflicts, and the batch (k's resend with it) rolls back. The conflict's read fails the
        // first time; the flush retries after it.
        fake.deleteChatForever("c", "j");
        chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        fake.failNext = { status: 500, times: 1, match: (path) => path === "/api/resources/read" };
        const result = await settleFlush(flushing);
        expect(fake.failNext).toBeNull();
        expect(result.discarded).toEqual(["chats/c/j"]);
        // The list read that removes `j` runs in the background queue.
        await vi.advanceTimersByTimeAsync(1000);
        expect(mirrorIds()).toEqual(["k"]);
        const sent = groupsOf(fake);
        // The first attempt, the one rolled back with the failed read, the one rolled back with j's
        // conflict, and the one answered: the same group every time, in doubt after the loss.
        expect(sent.map((group: any) => group.retry)).toEqual([undefined, true, true, true]);
        expect(
            new Set(sent.map((group: any) => JSON.stringify([group.groupId, group.baseRevision, group.ops]))).size,
        ).toBe(1);
        expect(fake.texts("c", "k")[0]).toBe("mine");
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expectNoChatWork(chat);
    });

    it("replays a committed pagehide write after a lost reply and saves newer work on its revision", async () => {
        const { fake, sync, chat } = await boot();
        const keepalive = vi.fn(async (path: string, init: RequestInit) => {
            await fake.fetch(path, init);
            throw new TypeError("Lost unload response");
        });
        vi.stubGlobal("fetch", keepalive);
        chat.setMessageText(refK, "a", "unload write");
        window.dispatchEvent(new Event("pagehide"));
        expect(keepalive).toHaveBeenCalledExactlyOnceWith(
            "/api/resources/batch",
            expect.objectContaining({ keepalive: true }),
        );
        const [lost] = JSON.parse(keepalive.mock.calls[0][1].body as string).chats;
        expect(lost).toEqual({
            characterId: "c",
            chatId: "k",
            baseRevision: expect.any(String),
            groupId: expect.any(String),
            ops: [expectedTextEdit("a", "A", "unload write")],
        });
        // Settle the failure before the ordinary save debounce can fire.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.texts("c", "k")[0]).toBe("unload write");
        expect(chat.hasChatWorkInDoubt()).toBe(true);
        const landed = fake.chat("c", "k")!.revision;
        chat.setChatMeta(refK, { note: "after the page came back" });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        const sent = groupsOf(fake);
        expect(sent).toEqual([
            lost,
            { ...lost, retry: true },
            expect.objectContaining({
                baseRevision: landed,
                groupId: expect.any(String),
                ops: [expectedMetaEdit({ note: "after the page came back" }, { note: "" })],
            }),
        ]);
        expect(sent[2].groupId).not.toBe(lost.groupId);
        expect((fake.chat("c", "k")!.data as any).note).toBe("after the page came back");
        // The tab holds the revision its writes produced: a current-revision op does not conflict.
        chat.removeMessages(refK, ["b", "c"]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(fake.texts("c", "k")).toEqual(["unload write"]);
    });

    it("settles a lost create recognized by its content together with the rest of its group, resending none of it", async () => {
        const { fake, sync, chat } = await boot();
        const refN = { chaId: "c", chatId: "n" };
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "X")] } as any);
        const sent = chat.takeChatWork(new Set());
        const [group] = sent.groups;
        expect(group.ops.map((op) => op.op)).toEqual(["create"]);
        // A create group that carries more ops (no producer builds one today): they land with it.
        group.ops.push({ op: "setText", id: "x", text: "X" });
        // Landed, but not remembered by its id: the resend meets the ordinary checks and conflicts.
        fake.chatBatch(
            chat.chatWorkBody(sent).chats.map((text) => {
                const { groupId: _groupId, ...landed } = JSON.parse(text);
                return landed;
            }),
        );
        const landed = fake.chat("c", "n")!.revision;
        chat.requeueChatWork(sent, { lost: true });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        // The server got the resend alone and applied nothing more: the setText is not sent again.
        const groups = groupsOf(fake, "n");
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({ groupId: group.groupId, retry: true, ops: group.ops });
        expect(fake.chat("c", "n")!.revision).toBe(landed);
        expect(fake.texts("c", "n")).toEqual(["X"]);
        expect(chat.chatSaveVersion(refN)).toBe(1);
        expectNoChatWork(chat);
        expect(alerts.normal).not.toHaveBeenCalled();
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("takes the ordinary recovery, with the notice, for a retry whose id the chat no longer remembers (expired), instead of repairing its anchor and applying it again", async () => {
        const { fake, sync, chat } = await boot();
        chat.appendMessage(refK, m("d", "D"), { anchor: { after: "b" } });
        chat.setChatMeta(refK, { note: "old" });
        fake.dropNextBatchResponse = true;
        const flushing = sync.flushResources();
        // The answer is lost; the other tab writes while the flush waits out its backoff.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.batchCount()).toBe(1);
        expect(fake.texts("c", "k")).toEqual(["A", "B", "D", "C"]);
        // Another tab removes the anchor and changes the note, then writes enough identified groups
        // for the chat to forget this tab's id.
        elsewhere(
            fake,
            [
                { op: "remove", ids: ["b"] },
                { op: "meta", set: { note: "theirs" } },
            ],
            "other-0",
        );
        for (let index = 1; index <= 100; index += 1) {
            elsewhere(fake, [{ op: "setText", id: "a", text: `a${index}` }], `other-${index}`);
        }
        const result = await settleFlush(flushing);
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(alerts.normal).toHaveBeenCalledWith(
            "Not saved in K:\n- Author's note\n- Other changes\n\nCopy it now:\nD\n\nold",
        );
        const sent = groupsOf(fake);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toEqual({ ...sent[0], retry: true });
        // Neither re-applied nor repaired under a new id: the server keeps the other tab's note, and
        // the mirror shows the server copy.
        expect((fake.chat("c", "k")!.data as any).note).toBe("theirs");
        expect(fake.texts("c", "k")).toEqual(["a100", "D", "C"]);
        expect(texts(chat)).toEqual(["a100", "D", "C"]);
        expect((chat.findChat(refK) as any).note).toBe("theirs");
        expectNoChatWork(chat);
    });
});

// A kept chat (quarantined, or behind a delete an earlier build journaled) that an authoritative chat
// list shows gone on the server keeps its draft and held revision but leaves the reorders and
// create indices (`absentChats`), so the server accepts them as permutations.

describe("a deletion that fails after a lost chat group keeps the group for a same-id re-add", () => {
    type CharacterStoreModule = typeof import("../characterStore.svelte");
    const refX = { chaId: "c", chatId: "x" };
    const batchPath = (path: string) => path === "/api/resources/batch";
    const chatOf = (id: string, text: string) =>
        ({ id, name: id.toUpperCase(), note: "", localLore: [], message: [m(`${id}-message`, text)] }) as any;
    /** The replacement: the same id, a new name, the chats given. */
    const replacement = (chats: any[]) => ({ chaId: "c", name: "Replacement", chats });
    /** Every chat group the server received, in order (as sent). */
    const groups = (fake: StoreBackedServer) => fake.batchBodies().flatMap((body) => body.chats ?? []);
    /** The op kinds of each group of `chatId`, in order. */
    const opsOf = (fake: StoreBackedServer, chatId: string) =>
        groups(fake)
            .filter((group: any) => group.chatId === chatId)
            .map((group: any) => group.ops.map((op: any) => op.op));
    /** What the server holds for `c`: the order's ids and each stored chat's first message. */
    const stored = (fake: StoreBackedServer) => {
        const collection = fake.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0];
        return {
            ids: collection.order?.ids,
            texts: Object.fromEntries(collection.chats.map((entry: any) => [entry.id, entry.data.message[0]?.data])),
        };
    };
    /** Boots with the character module (the list changes go through it). */
    async function bootWithCharacters() {
        const h = await boot();
        const characterStore: CharacterStoreModule = await import("../characterStore.svelte");
        return { ...h, characterStore };
    }
    /**
     * Creates `x` and loses the answer of its create (the server applied it); returns the group as
     * sent and the flush, which waits out its backoff before the resend.
     */
    async function loseCreateOfX(h: { fake: StoreBackedServer; sync: Sync; chat: ChatModule }) {
        h.chat.createChat("c", chatOf("x", "Lost create"));
        h.fake.dropNextBatchResponse = true;
        const flushing = h.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.fake.batchCount()).toBe(1);
        expect(h.fake.texts("c", "x")).toEqual(["Lost create"]);
        const lost = groups(h.fake).find((group: any) => group.chatId === "x");
        expect(lost.ops.map((op: any) => op.op)).toEqual(["create"]);
        h.fake.requests.length = 0;
        return { lost, flushing };
    }
    /**
     * Removes `c`; the server fails its deletion (a 500), so the record and its chats stay. The
     * deletion goes out with the retry of `flushing` when given (a flush waiting out its backoff),
     * else with a new flush; returns that flush (`retrying`), unsettled while it waits out its
     * backoff after the failure.
     */
    async function failDeletion(
        h: { fake: StoreBackedServer; sync: Sync; characterStore: CharacterStoreModule },
        flushing?: Promise<unknown>,
    ) {
        h.fake.failNext = { status: 500, times: 1, match: batchPath };
        expect(h.characterStore.removeCharacter("c")).toBe(true);
        const flush = flushing ?? h.sync.flushResources();
        await advanceUntil(() => h.fake.failNext === null);
        expect(h.fake.record("characters", "c")).not.toBeNull();
        h.fake.requests.length = 0;
        return { retrying: flush };
    }

    it("replays a lost chat create when the id is re-added without it; the omitted chats the server holds, the landed one too, stay after the replacement's, and nothing is deleted", async () => {
        const h = await bootWithCharacters();
        const { lost, flushing } = await loseCreateOfX(h);
        const { retrying } = await failDeletion(h, flushing);
        h.characterStore.addCharacter(replacement([chatOf("r", "Replacement transcript")]));
        expect(await settleFlush(retrying)).toEqual({ discarded: [], refused: [] });
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({
            ids: ["r", "k", "j", "x"],
            texts: { r: "Replacement transcript", k: "A", x: "Lost create" },
        });
        expect(h.fake.record("characters", "c")!.data.name).toBe("Replacement");
        // The lost create first, exactly as sent with its id and `retry` (answered as the duplicate it
        // is); no chat is deleted, and the replacement's chat is created once.
        expect(groups(h.fake).find((group: any) => group.chatId === "x")).toEqual({ ...lost, retry: true });
        expect(opsOf(h.fake, "x")).toEqual([["create"]]);
        expect(opsOf(h.fake, "k")).toEqual([]);
        expect(opsOf(h.fake, "j")).toEqual([]);
        expect(opsOf(h.fake, "r")).toEqual([["create"]]);
        expect(h.mirrorIds()).toEqual(["r", "k", "j", "x"]);
        expect(h.chat.heldChatRevision(refX)).toBe(h.fake.chat("c", "x")!.revision);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("replays a lost chat create and then replaces the chat when the id is re-added with it, on the revision the duplicate answer reports; the dropped chats stay after it", async () => {
        const h = await bootWithCharacters();
        const { lost, flushing } = await loseCreateOfX(h);
        const landed = h.fake.chat("c", "x")!.revision;
        const { retrying } = await failDeletion(h, flushing);
        h.characterStore.addCharacter(replacement([chatOf("x", "Rewritten transcript")]));
        // The dropped `k` and `j` are not deleted: they stay after the replacement's `x`.
        expect(await settleFlush(retrying)).toEqual({ discarded: [], refused: [] });
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({ ids: ["x", "k", "j"], texts: { k: "A", x: "Rewritten transcript" } });
        const sentX = groups(h.fake).filter((group: any) => group.chatId === "x");
        expect(sentX).toEqual([
            { ...lost, retry: true },
            {
                characterId: "c",
                chatId: "x",
                baseRevision: landed,
                groupId: expect.any(String),
                omitUnchangedMessageIds: true,
                ops: [{ op: "replace", chat: expect.objectContaining({ id: "x" }) }],
            },
        ]);
        expect(opsOf(h.fake, "k")).toEqual([]);
        expect(opsOf(h.fake, "j")).toEqual([]);
        expect(h.mirrorIds()).toEqual(["x", "k", "j"]);
        expect(h.chat.heldChatRevision(refX)).toBe(h.fake.chat("c", "x")!.revision);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("keeps the lost groups of chats the server holds too: the re-add replays them, then replaces the reused chat on the revision its replay reports and keeps the other", async () => {
        const h = await bootWithCharacters();
        h.chat.setMessageText(refK, "a", "lost edit");
        h.chat.setChatMeta(refJ, { note: "lost note" });
        h.fake.dropNextBatchResponse = true;
        const flushing = h.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.fake.batchCount()).toBe(1);
        expect(h.fake.texts("c", "k")[0]).toBe("lost edit");
        const lostK = groups(h.fake).find((group: any) => group.chatId === "k");
        const lostJ = groups(h.fake).find((group: any) => group.chatId === "j");
        const landedK = h.fake.chat("c", "k")!.revision;
        h.fake.requests.length = 0;
        const { retrying } = await failDeletion(h, flushing);
        h.characterStore.addCharacter(replacement([chatOf("k", "Rewritten transcript")]));
        // The dropped `j` is kept with its replayed note; `k` is replaced.
        expect(await settleFlush(retrying)).toEqual({ discarded: [], refused: [] });
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({ ids: ["k", "j"], texts: { k: "Rewritten transcript" } });
        expect(h.fake.chat("c", "j")!.data.note).toBe("lost note");
        // Before the fix the settled resends were forgotten and the replace went out on the base the
        // lost edit had moved: a conflict, the notice, and the server's copy over the replacement.
        const [replayK, replaceK] = groups(h.fake).filter((group: any) => group.chatId === "k");
        expect(replayK).toEqual({ ...lostK, retry: true });
        expect(replaceK.baseRevision).toBe(landedK);
        expect(opsOf(h.fake, "k")).toEqual([["setText"], ["replace"]]);
        expect(groups(h.fake).find((group: any) => group.chatId === "j")).toEqual({ ...lostJ, retry: true });
        expect(opsOf(h.fake, "j")).toEqual([["meta"]]);
        expect(h.mirrorIds()).toEqual(["k", "j"]);
        expect(h.chat.heldChatRevision(refK)).toBe(h.fake.chat("c", "k")!.revision);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("does not keep a create the server rolled back unanswered (never in doubt, no revision held): the re-add creates the reused id afresh, and the dropped chat the server holds stays after it", async () => {
        const h = await bootWithCharacters();
        // Another tab deletes `j`; this tab's edit of it conflicts and rolls the batch back with x's
        // create, and the conflict's read fails: the create is kept apart, never in doubt.
        h.fake.deleteChatForever("c", "j");
        h.chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        h.chat.createChat("c", chatOf("x", "Rolled back"));
        h.fake.failNext = { status: 500, times: 1, match: (path) => path === "/api/resources/read" };
        const flushing = h.sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(h.fake.failNext).toBeNull();
        expect(h.fake.chat("c", "x")).toBeNull();
        const rolledBack = groups(h.fake).find((group: any) => group.chatId === "x");
        h.fake.requests.length = 0;
        const { retrying } = await failDeletion(h, flushing);
        h.characterStore.addCharacter(replacement([chatOf("x", "Rewritten transcript")]));
        // The create was never in doubt. Nothing is deleted: the dropped `k` stays after `x`, and
        // `j`, gone on the server, leaves with the list.
        expect(await settleFlush(retrying)).toEqual({ discarded: [], refused: [] });
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({ ids: ["x", "k"], texts: { x: "Rewritten transcript", k: "A" } });
        expect(opsOf(h.fake, "k")).toEqual([]);
        expect(opsOf(h.fake, "j")).toEqual([]);
        expect(h.mirrorIds()).toEqual(["x", "k"]);
        // A fresh create of the replacement's chat, never the rolled-back payload or its id.
        const creates = groups(h.fake).filter((group: any) => group.chatId === "x");
        expect(creates.length).toBeGreaterThan(0);
        for (const create of creates) {
            expect(create.retry).toBeUndefined();
            expect(create.groupId).not.toBe(rolledBack.groupId);
            expect(create.ops).toEqual([
                expect.objectContaining({
                    op: "create",
                    chat: expect.objectContaining({
                        message: [expect.objectContaining({ data: "Rewritten transcript" })],
                    }),
                }),
            ]);
        }
        expect(h.chat.heldChatRevision(refX)).toBe(h.fake.chat("c", "x")!.revision);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
    });

    it("drops the kept group when the deletion is acknowledged: a re-add afterwards sends nothing for the deleted chat", async () => {
        const h = await bootWithCharacters();
        const { lost, flushing } = await loseCreateOfX(h);
        expect(h.characterStore.removeCharacter("c")).toBe(true);
        expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
        expect(h.fake.record("characters", "c")).toBeNull();
        expect(h.fake.chat("c", "x")).toBeNull();
        h.characterStore.addCharacter(replacement([chatOf("r", "Replacement transcript")]));
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({ ids: ["r"], texts: { r: "Replacement transcript" } });
        expect(opsOf(h.fake, "x")).toEqual([]);
        expect(groups(h.fake).some((group: any) => group.groupId === lost.groupId)).toBe(false);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("drops the kept group when a conflicting deletion restores the character from the server (its list is authoritative): a later re-add keeps the landed chat without replaying its create", async () => {
        const h = await bootWithCharacters();
        const { lost, flushing } = await loseCreateOfX(h);
        // Another tab edits the character; this tab's deletion conflicts, and the recovery puts the
        // server's character back with its chats, the landed `x` among them.
        h.fake.set("characters", "c", { chaId: "c", name: "Edited elsewhere" });
        expect(h.characterStore.removeCharacter("c")).toBe(true);
        await settleFlush(flushing).catch(() => undefined);
        // The restored character's chats come with the background list read.
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.characters().map((character) => character.name)).toEqual(["Edited elsewhere"]);
        expect(h.mirrorIds().sort()).toEqual(["j", "k", "x"]);
        expect(h.chat.heldChatRevision(refX)).toBe(h.fake.chat("c", "x")!.revision);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        alerts.normal.mockClear();
        h.fake.requests.length = 0;

        const { retrying } = await failDeletion(h);
        h.characterStore.addCharacter(replacement([chatOf("r", "Replacement transcript")]));
        // Nothing is deleted: the server's chats stay after the replacement's.
        expect(await settleFlush(retrying)).toEqual({ discarded: [], refused: [] });
        expect(await h.sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(h.fake)).toEqual({
            ids: ["r", "k", "j", "x"],
            texts: { r: "Replacement transcript", k: "A", x: "Lost create" },
        });
        expect(opsOf(h.fake, "x")).toEqual([]);
        expect(opsOf(h.fake, "k")).toEqual([]);
        expect(opsOf(h.fake, "j")).toEqual([]);
        expect(opsOf(h.fake, "r")).toEqual([["create"]]);
        expect(groups(h.fake).some((group: any) => group.groupId === lost.groupId)).toBe(false);
        expect(h.mirrorIds()).toEqual(["r", "k", "j", "x"]);
        expect(h.chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });
});
