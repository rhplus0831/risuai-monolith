import { expectNoChatWork } from "./expectNoChatWork";
import { expectedMetaEdit } from "./expectedMetaEdit";
import { expectedRemoval, expectedTextEdit, expectedTextPatch } from "./expectedTextEdit";
import { describe, expect, it, vi } from "vitest";
import { CHAT_META_LIST_KEYS, type ChatOp } from "../../../../shared/chats.ts";
import type { Chat, ChatLoreOverride } from "../../../../shared/database.ts";
import { translationSourceHash } from "../../../../shared/translation/hash.ts";
import { recoverOldDelete } from "./mutationStoresHarness";
import { settleFlush } from "./flushRetry";
import { setupResourceSyncChatsTests, warnsOnUnload } from "./resourceSyncChatsHarness";
import { setupChatStoreTests, boot, clone, ids, m, texts, type ServerHolder } from "./chatStoreHarness";
import { StoreBackedServer } from "./storeBackedServer";

// The chat mutation module (`chatStore.svelte.ts`) on a fresh module graph per test, against the real
// server store in memory. Covers conflict recovery, three-way result installation, and save work
// recovered after pagehide.

const serverHolder = vi.hoisted<ServerHolder>(() => ({ current: null }));

vi.mock("../serverAuth", async () =>
    (await import("./chatStoreDependencyMocks")).createChatStoreAuthMock(serverHolder),
);
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupChatStoreTests(serverHolder);

describe("conflict recovery", () => {
    it.each(["retry", "edit"] as const)(
        "replays retained operations on a refused window after %s and preserves unseen history",
        async (action) => {
            const { chat, ref, server, take, commit } = await boot();
            expect(await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 })).toBe(true);
            expect(chat.chatWindow(ref)).toMatchObject({ hasOlder: true });
            chat.setMessageText(ref, "b", "retained B");
            chat.quarantineChat(take().groups[0]);
            const refused = chat.refusedChatItems()[0];
            expect(take().groups).toEqual([]);
            if (action === "retry") expect(chat.retryRefusedChat(refused.key)).toBe(true);
            else chat.setMessageText(ref, "c", "edited C");
            const { work } = commit();
            expect(work.groups[0].ops).toEqual([
                expectedTextEdit("b", "B", "retained B"),
                ...(action === "edit" ? [expectedTextEdit("c", "C", "edited C")] : []),
            ]);
            expect(server.texts("c", "k")).toEqual(["A", "retained B", action === "edit" ? "edited C" : "C"]);
            expect(chat.refusedChatItems()).toEqual([]);
        },
    );

    it("retains sent and pending operations without a snapshot when a windowed chat is gone", async () => {
        const { chat, ref, take } = await boot();
        await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 });
        const capture = vi.fn();
        chat.chatJournal.setConflictListener(capture);
        chat.setMessageText(ref, "b", "sent B");
        const work = take();
        chat.setMessageText(ref, "c", "pending C");
        expect(() =>
            chat.recoverChatConflicts(work, new Set(["c\u0000k"]), new Set(), [
                { characterId: "c", id: "k", revision: null, data: null },
            ]),
        ).not.toThrow();
        expect(capture).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                scope: "chat",
                target: "c\u0000k",
                layers: {
                    resend: expect.objectContaining({
                        ops: [expectedTextEdit("b", "B", "sent B")],
                    }),
                    pending: expect.objectContaining({
                        ops: [{ op: expectedTextEdit("c", "C", "pending C"), before: { value: "C" } }],
                    }),
                },
            }),
        );
        expect(capture.mock.calls[0][0].layers.pending).not.toHaveProperty("createSnapshot");
        expect(take().groups).toEqual([]);
    });

    it.each(["windowed", "complete"] as const)(
        "refuses release before changing a %s mirror, queue or refusal while generating",
        async (kind) => {
            const { chat, ref, take, commit, server } = await boot();
            const { language } = await import("src/lang");
            if (kind === "windowed") await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 });
            chat.setMessageText(ref, "b", "retained B");
            chat.quarantineChat(take().groups[0]);
            // In a full chat even an unrelated lock forbids releasing the whole snapshot.
            chat.noteRemoteStreaming([
                {
                    characterId: "c",
                    id: "k",
                    streaming: [{ messageId: kind === "windowed" ? "b" : "a", generationId: "job", seq: 0 }],
                },
            ]);
            const mirror = clone(chat.findChat(ref));
            const refusal = clone(chat.refusedChatItems());
            const intent = clone(chat.chatJournal.project({ scope: "chat", target: "c\u0000k" }));
            for (const edit of [
                () => chat.setMessageText(ref, "c", "must not land"),
                () => chat.appendMessage(ref, m("new", "must not append")),
                () => chat.retryRefusedChat(refusal[0].key),
            ]) {
                expect(edit).toThrow(language.chatGenerating);
                expect(chat.findChat(ref)).toEqual(mirror);
                expect(chat.refusedChatItems()).toEqual(refusal);
                expect(chat.chatJournal.project({ scope: "chat", target: "c\u0000k" })).toEqual(intent);
                expect(take().groups).toEqual([]);
            }
            chat.releaseFeedLocks();
            chat.setMessageText(ref, "c", "admitted C");
            const { work } = commit();
            if (kind === "complete")
                expect(work.groups[0].ops).toEqual([
                    expect.objectContaining({
                        op: "replace",
                        chat: expect.objectContaining({
                            message: [m("a", "A", "char"), m("b", "retained B"), m("c", "admitted C", "char")],
                        }),
                    }),
                ]);
            else expect(work.groups[0].ops.map((op) => op.op)).toEqual(["setText", "setText"]);
            expect(server.texts("c", "k")).toEqual(["A", "retained B", "admitted C"]);
        },
    );

    it.each(["retry", "edit"] as const)(
        "keeps compact refused operations on an oversized loaded chat after %s",
        async (action) => {
            const { chat, ref, server, take } = await boot();
            const { journalValueSize, MAX_JOURNAL_ENTRY_BYTES } = await import("../draftJournal");
            const loaded = clone(server.chat("c", "k")!);
            loaded.data.message[0].data = "x".repeat(MAX_JOURNAL_ENTRY_BYTES);
            expect(chat.hydrateChat(loaded)).toBe(true);
            expect(journalValueSize({ op: "replace", chat: loaded.data })).toBeGreaterThan(MAX_JOURNAL_ENTRY_BYTES);
            chat.setMessageText(ref, "b", "compact refused edit");
            const [sent] = take().groups;
            expect(sent.ops).toEqual([expectedTextEdit("b", "B", "compact refused edit")]);
            chat.quarantineChat(sent);
            expect(take().groups).toEqual([]);
            const expected = [...sent.ops];
            if (action === "retry") expect(chat.retryRefusedChat(chat.refusedChatItems()[0].key)).toBe(true);
            else {
                chat.setMessageText(ref, "c", "new local edit");
                expected.push(expectedTextEdit("c", "C", "new local edit"));
            }
            const pending = take().groups;
            expect(pending).toHaveLength(1);
            expect(pending[0].ops).toEqual(expected);
            expect(journalValueSize(pending[0])).toBeLessThan(4096);
        },
    );

    it("keeps a chat whose create the server refused: quarantined with an alert, not dropped", async () => {
        const { server, chat, records } = await boot();
        const alert = await import("../../alert");
        // The list changes only through its operations; the raw insertion the character module makes,
        // without its normalization.
        records.insertCharacterRecords([{ chaId: "z", name: "Z", chats: [], chatPage: 0 }]);
        const ref = { chaId: "z", chatId: "n" };
        chat.createChat("z", { id: "n", name: "N", message: [m("u", "typed before the refusal")] } as any);
        const work = chat.takeChatWork(new Set(["z"]));
        expect(work.groups.map((group) => group.ops[0].op)).toEqual(["create"]);
        // The character never reached the server, so the create is refused and reads back as gone.
        expect(() => server.store.applyChanges({ chats: work.groups as any })).toThrow(
            server.errors.ResourceBatchConflictError,
        );
        const remote = server.store.readRefs([], { chats: [{ characterId: "z", id: "n" }] }).chats;
        expect(remote[0].revision).toBeNull();
        const result = chat.recoverChatConflicts(work, new Set(["z\u0000n"]), new Set(), remote as any);
        expect([...result.refresh]).toEqual(["z"]);
        expect(alert.alertError).toHaveBeenCalledTimes(1);
        expect(texts(chat.findChat(ref))).toEqual(["typed before the refusal"]);
        // Nothing more is sent for it, and a later collection refresh keeps it in the mirror.
        expectNoChatWork(chat);
        expect(chat.takeChatWork(new Set(["z"])).groups).toEqual([]);
        chat.acceptRemoteCollection({
            characterId: "z",
            order: { characterId: "z", revision: `${server.store.epoch()}:1:1`, ids: [] },
            chats: [],
        });
        expect(texts(chat.findChat(ref))).toEqual(["typed before the refusal"]);
        const beforeEdit = clone(chat.findChat(ref)!);
        chat.setChatMeta(ref, { note: "explicit edit after refusal" });
        const retry = chat.takeChatWork(new Set(["z"]));
        const chats = chat.chatWorkBody(retry).chats.map((text) => JSON.parse(text));
        expect(chats).toEqual([
            expect.objectContaining({
                characterId: "z",
                chatId: "n",
                baseRevision: null,
                ops: [
                    expect.objectContaining({
                        op: "create",
                        chat: { ...beforeEdit, note: "explicit edit after refusal" },
                    }),
                ],
            }),
        ]);
        // Once its parent exists, this is an ordinary create and saves both the draft and the edit.
        server.set("characters", "z", { chaId: "z", name: "Z" });
        const saved = server.store.applyChanges({ chats });
        chat.ackChatWork(retry, saved.chats, saved.chatOrders);
        expect(server.chat("z", "n")!.data).toMatchObject({
            note: "explicit edit after refusal",
            message: [m("u", "typed before the refusal")],
        });
        expect(chat.takeChatWork(new Set(["z"])).groups).toEqual([]);
        expect(alert.alertError).toHaveBeenCalledTimes(1);
    });

    it("points to the refusal banner when a new chat stays because only the server's chat of its id is gone", async () => {
        const { server, chat, take, recover } = await boot();
        const { alertError } = await import("../../alert");
        const { language } = await import("src/lang");
        const ref = { chaId: "c", chatId: "n" };
        const create = (text: string) =>
            ({ id: "n", name: "N", message: [m("u", "Hello"), m("r", text, "char")] }) as any;
        server.chatBatch([
            { characterId: "c", chatId: "n", baseRevision: null, ops: [{ op: "create", chat: create("theirs") }] },
        ]);
        chat.createChat("c", create("mine"));
        // A reply that runs there delays the reload, and the chat is gone by the time it ends.
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "r", generationId: "g", text: "reply", seq: 0 });
        expect(recover(take()).conflicts).toEqual([expect.objectContaining({ kind: "chat", id: "n" })]);
        chat.endServerJob("J");
        server.deleteChatForever("c", "n");
        chat.finishDeferredReload({ characterId: "c", id: "n", revision: null, data: null });

        expect(texts(chat.findChat(ref))).toEqual(["Hello", "reply"]);
        expect(chat.refusedChatItems()).toEqual([
            expect.objectContaining({ chatId: "n", reason: language.chatSaveRefused }),
        ]);
        expect(vi.mocked(alertError).mock.calls).toEqual([[language.chatSaveRefused]]);
    });

    it("recognizes a create whose acknowledgement was lost and sends the edit made meanwhile after it", async () => {
        const { server, chat, take, applyForgotten, recover, commit } = await boot();
        const ref = { chaId: "c", chatId: "n" };
        chat.createChat("c", { id: "n", name: "N", message: [m("x", "old")] } as any);
        const sent = take();
        // Landed, but not remembered by its id: the resend is recognized by its content.
        applyForgotten(sent);
        chat.setMessageText(ref, "x", "newer edit");
        chat.setChatMeta(ref, { note: "newer note" });
        chat.requeueChatWork(sent);
        const retry = take();
        expect(retry.groups.map((group) => group.ops.map((op) => op.op))).toEqual([["create"]]);
        const { conflicts, reloaded } = recover(retry);
        expect(conflicts).toHaveLength(1);
        expect(reloaded).toBe(false);
        const { work } = commit();
        expect(work.groups[0].baseRevision).not.toBeNull();
        expect(work.groups[0].ops.map((op) => op.op)).toEqual(["setText", "meta"]);
        expect(server.texts("c", "n")).toEqual(["newer edit"]);
        expect((server.chat("c", "n")!.data as any).note).toBe("newer note");
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expectNoChatWork(chat);
    });

    it("reloads a chat whose destructive op met an unseen change and reports the discard", async () => {
        const { server, chat, ref, take, recover } = await boot();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "remote" }],
            },
        ]);
        chat.removeMessages(ref, ["b", "c"]);
        chat.setChatMeta(ref, { note: "local note, discarded with the chat" });
        const { reloaded } = recover(take());
        // The refused note has a notice of its own, so the general one is not owed.
        expect(reloaded).toBe(false);
        expect(chat.takeRefusedChanges()).toEqual([
            {
                key: "c\0k",
                change: { chat: "K", changes: ["Message deletion", "Author's Note"] },
                notice: expect.stringMatching(
                    /“K”.*\n- Message deletion\n- Author's Note\n\n[^]*local note, discarded with the chat$/,
                ),
            },
        ]);
        expect(texts(chat.findChat(ref))).toEqual(["remote", "B", "C"]);
        expect((chat.findChat(ref) as any).note).toBe("");
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
        expectNoChatWork(chat);
        expect(server.texts("c", "k")).toEqual(["remote", "B", "C"]);
    });

    it("puts a chat whose delete, recovered from an earlier build's journal, was refused back at its server position", async () => {
        const { server, chat, ref, character, take, recover, commit } = await boot();
        chat.createChat("c", { id: "j", name: "J", message: [] } as any);
        commit();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: "remote edit" }],
            },
        ]);
        recoverOldDelete(chat, ref);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["j"]);
        expect(recover(take()).conflicts).toEqual([
            expect.objectContaining({ kind: "chat", id: "k", reason: "useTrash" }),
        ]);
        // The recovered list brings `k` back as its summary: listed at its server position, in the
        // facade (the loaded chats) only once it is loaded.
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["j"]);
        expect(server.order("c")!.ids).toEqual(["k", "j"]);
        expect(chat.findChat(ref)).toBeUndefined();
        await chat.ensureChatLoaded(ref);
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["k", "j"]);
        expect(texts(chat.findChat(ref))).toEqual(["A", "remote edit", "C"]);
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
        expectNoChatWork(chat);
    });

    it("keeps the older order revision when a create's acknowledgement shows chats it does not know, so the next reorder conflicts instead of being refused", async () => {
        const { server, chat, character, take, apply, commit, recover } = await boot();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "r",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "r", message: [] } as any }],
            },
        ]);
        chat.createChat("c", { id: "local", name: "L", message: [] } as any);
        const { refresh } = commit();
        expect(refresh).toEqual(["c"]);
        chat.reorderChats("c", ["local", "k"]);
        const reorder = take();
        expect(() => apply(reorder)).toThrow(server.errors.ResourceBatchConflictError);
        const { conflicts } = recover(reorder);
        expect(conflicts).toEqual([{ kind: "chatOrder", characterId: "c", revision: expect.any(String) }]);
        // The collection read brings the other tab's chat in (as its summary); the server order
        // stands.
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(server.order("c")!.ids);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "local", "r"]);
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["k", "local"]);
        expectNoChatWork(chat);
    });
});

describe("a reply that a failed reroll left empty", () => {
    const candidates = [
        { id: "first", data: "First" },
        { id: "second", data: "C" },
    ];
    /** Its job could store neither a new reply nor the old one, and the tab has read the chat since. */
    async function failedReroll() {
        const booted = await boot(await StoreBackedServer.create({ lock: true }));
        const { server, chat } = booted;
        const write = (ops: ChatOp[], options?: { jobToken: string }) => {
            const baseRevision = server.chat("c", "k")!.revision;
            server.store.applyChanges({ chats: [{ characterId: "c", chatId: "k", baseRevision, ops }] }, options);
        };
        const { data } = server.chat("c", "k")!;
        const message = [...data.message.slice(0, -1), { ...data.message.at(-1)!, candidates, selected: 1 }];
        write([{ op: "replace", chat: { ...data, message } }]);
        const attempt = { characterId: "c", chatId: "k", messageId: "c", generationId: "g" };
        server.lock!.addToken("job");
        server.lock!.acquire(attempt, { jobId: "J", generationId: "g", token: "job" });
        const begin = { jobToken: "job", rerollAttempt: { ...attempt, action: "begin" } };
        write([{ op: "begin", id: "c", generationId: "g" }], begin);
        write([{ op: "setText", id: "c", text: "", generation: { id: "g", seq: 1 } }], { jobToken: "job" });
        server.lock!.endJob("job");
        chat.acceptRemoteChat(server.chat("c", "k")!);
        expect(texts(chat.findChat(booted.ref))).toEqual(["A", "B", ""]);
        return booted;
    }
    const opNames = ({ groups }: { groups: readonly { ops: readonly ChatOp[] }[] }) =>
        groups.map(({ ops }) => ops.map(({ op }) => op));

    it("keeps the text typed over it when another candidate is chosen before that was saved", async () => {
        const { server, chat, ref, commit } = await failedReroll();
        chat.setMessageText(ref, "c", "My own words");
        chat.selectCandidate(ref, "c", "first");
        expect(opNames(commit().work)).toEqual([["setText", "selectCandidate"]]);
        expect(server.chat("c", "k")!.data.message.at(-1)).toMatchObject({
            data: "First",
            candidates: [...candidates, { data: "My own words" }],
            selected: 0,
        });
    });

    it("is shown with its original again instead of being deleted, even right after an edit", async () => {
        const { server, chat, ref, take, recover } = await failedReroll();
        chat.setMessageText(ref, "c", "x");
        chat.removeMessagesUnasked(ref, ["c"]);
        const work = take();
        expect(opNames(work)).toEqual([["setText", "remove"]]);
        expect(recover(work).conflicts).toHaveLength(1);
        expect(server.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "C"]);
    });
});

describe("discarding a new chat the server refused", () => {
    const bootSync = setupResourceSyncChatsTests(serverHolder);
    const refusals = ["413", "409"] as const;
    const draft = { id: "refused", name: "Refused", message: [m("u", "never saved")] } as any;

    /**
     * Boots the save loop with `refused` refused by the server: in `c`, beside the saved chats `k` and
     * `j`, or as the only chat of the new character `n`, which is itself saved.
     */
    async function refuseCreate(chaId: "c" | "n", refusal: (typeof refusals)[number]) {
        const h = await bootSync();
        const { fake, sync, chat } = h;
        const pass = fake.fetch.bind(fake);
        // Only a batch with the refused create is answered here, and nothing of it is applied. The store
        // answers the rest, so the read after the conflict finds that the chat does not exist.
        vi.spyOn(fake, "fetch").mockImplementation(async (path: string, init?: RequestInit) => {
            const body = path === "/api/resources/batch" ? JSON.parse(String(init!.body)) : null;
            if (!body?.chats?.some((group: { chatId: string }) => group.chatId === draft.id)) return pass(path, init);
            if (refusal === "413") return new Response("<html>Request too large</html>", { status: 413 });
            const conflict = { kind: "chat", characterId: chaId, id: draft.id, revision: null };
            return Response.json({ error: "conflict", conflicts: [conflict] }, { status: 409 });
        });
        if (chaId === "c") chat.createChat("c", draft);
        else (await import("../characterStore.svelte")).addCharacter({ chaId, name: "N", chats: [clone(draft)] });
        await settleFlush(sync.flushResources());
        const list = () => chat.chatList(chaId).map(({ id }) => id);
        expect(list()).toEqual(chaId === "c" ? ["k", "j", draft.id] : [draft.id]);
        expect(sync.refusedItems()).toEqual([expect.objectContaining({ kind: "chat", chaId, chatId: draft.id })]);
        expect(fake.record("characters", chaId)).not.toBeNull();
        expect(fake.chat(chaId, draft.id)).toBeNull();
        expect(warnsOnUnload()).toBe(true);
        const ref = { chaId, chatId: draft.id };
        const hook = chat.captureChatBaseline(ref);
        return {
            ...h,
            list,
            discard: () => sync.discardRefused(sync.refusedItems()[0].key),
            /** A hook that started on the refused chat applies its result only now, and a writer still names it. */
            editLate() {
                chat.applyChatResult(hook, { ...hook.chat, note: "late note" });
                try {
                    chat.setMessageText(ref, "u", "late text");
                } catch {
                    // Refusing a write to a chat that is gone is fine; leaving unsendable work is not.
                }
            },
            async expectSettled() {
                await expect(settleFlush(sync.flushResources())).resolves.toMatchObject({ refused: [] });
                expect(sync.refusedItems()).toEqual([]);
                expect(warnsOnUnload()).toBe(false);
                expect(fake.chat(chaId, draft.id)).toBeNull();
            },
        };
    }

    it.each(refusals)(
        "removes it from the list, keeps the other chats, and saves a waiting one (%s)",
        async (refusal) => {
            const { fake, chat, list, discard, editLate, expectSettled } = await refuseCreate("c", refusal);
            chat.createChat("c", { id: "waiting", name: "Waiting", message: [m("w", "to be sent")] } as any);
            await discard();
            expect(list()).toEqual(["k", "j", "waiting"]);
            editLate();
            await expectSettled();
            expect(list()).toEqual(["k", "j", "waiting"]);
            expect(fake.order("c")!.ids).toEqual(["k", "j", "waiting"]);
            expect(fake.texts("c", "waiting")).toEqual(["to be sent"]);
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        },
    );

    it.each(refusals)(
        "replaces a character's only chat with a selected empty Chat 1 and saves it and later chats (%s)",
        async (refusal) => {
            const { fake, chat, list, discard, editLate, expectSettled } = await refuseCreate("n", refusal);
            await discard();
            expect(chat.chatList("n")).toEqual([expect.objectContaining({ name: "Chat 1" })]);
            const [first] = list();
            expect(first).not.toBe(draft.id);
            expect(chat.selectedChatId("n")).toBe(first);
            expect(chat.findChat({ chaId: "n", chatId: first })!.message).toEqual([]);
            editLate();
            await expectSettled();
            expect(fake.chat("n", first)!.data).toMatchObject({ name: "Chat 1", message: [] });

            chat.createChat("n", { id: "later", name: "Later", message: [m("l", "created later")] } as any);
            await expectSettled();
            expect(fake.texts("n", "later")).toEqual(["created later"]);
            expect(list()).toEqual([first, "later"]);
            expect(fake.order("n")!.ids).toEqual([first, "later"]);
        },
    );

    it.each(refusals)(
        "saves the chat that waited beside a new character's refused first chat (%s)",
        async (refusal) => {
            const { fake, chat, list, discard, expectSettled } = await refuseCreate("n", refusal);
            chat.createChat("n", { id: "waiting", name: "Waiting", message: [m("w", "to be sent")] } as any);
            await discard();
            expect(list()).toEqual(["waiting"]);
            expect(chat.selectedChatId("n")).toBe("waiting");
            await expectSettled();
            expect(fake.texts("n", "waiting")).toEqual(["to be sent"]);
            expect(fake.order("n")!.ids).toEqual(["waiting"]);
        },
    );
});

describe("applyChatResult", () => {
    it("captures a detached baseline and preserves independent changes through a saved round trip", async () => {
        const { chat, ref, server, commit } = await boot();
        chat.setChatMeta(ref, { scriptstate: { $kept: "read", $plugin: "read" } });
        commit();
        const baseline = chat.captureChatBaseline(ref);
        const result = clone(baseline.chat);
        chat.setMessageText(ref, "b", "B meanwhile");
        chat.setChatMeta(ref, { name: "Name meanwhile" });
        chat.mergeChatMeta(ref, "scriptstate", { $kept: "user", $added: "user" });
        result.message[0].data = "A plugin";
        result.scriptstate!.$plugin = "plugin";
        expect(texts(baseline.chat)).toEqual(["A", "B", "C"]);
        expect(baseline.chat.scriptstate).toEqual({ $kept: "read", $plugin: "read" });
        chat.applyChatResult(baseline, result);
        commit();
        expect(server.chat("c", "k")!.data).toMatchObject({
            name: "Name meanwhile",
            scriptstate: { $kept: "user", $plugin: "plugin", $added: "user" },
            message: [
                { chatId: "a", data: "A plugin" },
                { chatId: "b", data: "B meanwhile" },
                { chatId: "c", data: "C" },
            ],
        });
    });

    it("reconciles with supplied read baselines and falls back to current state for an uncached chat", async () => {
        const { chat, ref, server, commit } = await boot();
        const other = { chaId: "c", chatId: "j" };
        chat.createChat("c", { id: "j", name: "J", message: [m("j-a", "J original")] } as any);
        commit();
        const baseline = chat.captureChatBaseline(ref);
        const result = clone(baseline.chat);
        const uncached = clone(chat.captureChatBaseline(other).chat);
        chat.setMessageText(ref, "b", "B meanwhile");
        chat.setMessageText(other, "j-a", "J meanwhile");
        chat.appendMessage(ref, m("d", "D meanwhile"));
        result.message[0].data = "A plugin";
        chat.reconcileCharacterChats("c", [result, uncached], 0, (target) =>
            target.chatId === "k" ? baseline : undefined,
        );
        commit();
        expect(server.texts("c", "k")).toEqual(["A plugin", "B meanwhile", "C", "D meanwhile"]);
        expect(server.texts("c", "j")).toEqual(["J original"]);
    });

    it("applies only what the hook changed, keeping edits, appends, and removals made meanwhile", async () => {
        const { server, chat, ref, commit } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        chat.setMessageText(ref, "b", "B edited meanwhile");
        chat.appendMessage(ref, m("d", "D appended meanwhile"));
        chat.removeMessages(ref, ["c"]);
        const result = clone(baseline.chat);
        result.message[0].data = "A by the hook";
        // The hook also changed c, which was removed meanwhile: that change has nothing to land on.
        result.message[2].data = "C by the hook";
        result.message.push(m("e", "E by the hook"));
        chat.applyChatResult(baseline, result);
        expect(texts(chat.findChat(ref))).toEqual([
            "A by the hook",
            "B edited meanwhile",
            "E by the hook",
            "D appended meanwhile",
        ]);
        const { work } = commit();
        // The hook's change of `a` goes as a patch of the field it changed, not the row.
        expect(work.groups[0].ops.map((op) => op.op)).toEqual([
            "setText",
            "append",
            "remove",
            "patchMessage",
            "append",
        ]);
        expect(work.groups[0].ops[3]).toEqual(expectedTextPatch("a", "A", { data: "A by the hook" }));
        expect(server.texts("c", "k")).toEqual(texts(chat.findChat(ref)));
    });

    it("merges the changed fields into the current message and inserts before the first message", async () => {
        const { server, chat, ref, commit } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        chat.replaceMessage(ref, { ...m("a", "A", "char"), saying: "meanwhile" });
        const result = clone(baseline.chat);
        result.message[0].data = "A changed";
        result.message.unshift(m("z", "Z first"));
        chat.applyChatResult(baseline, result);
        expect(chat.findChat(ref)!.message[1]).toEqual({ ...m("a", "A changed", "char"), saying: "meanwhile" });
        expect(ids(chat.findChat(ref))).toEqual(["z", "a", "b", "c"]);
        const { work } = commit();
        expect(work.groups[0].ops.find((op) => op.op === "append")).toMatchObject({ anchor: { start: true } });
        expect(server.texts("c", "k")).toEqual(["Z first", "A changed", "B", "C"]);
    });

    it("sets and unsets chat fields from the diff, and gives an omitted fmIndex its default", async () => {
        const { server, chat, ref, commit } = await boot();
        // A field the result can unset: `fmIndex` is a chat default (below).
        chat.setChatMeta(ref, { hypaV3Data: { summaries: [] } });
        commit();
        const baseline = chat.captureChatBaseline(ref);
        const result = clone(baseline.chat) as any;
        result.note = "hook note";
        result.scriptstate = { $count: "1" };
        delete result.hypaV3Data;
        // An omitted `fmIndex` gets its default (the character's `firstMsgIndex`, -1), the value it had,
        // so it is not unset and nothing is sent for it.
        delete result.fmIndex;
        chat.applyChatResult(baseline, result);
        const mirror = chat.findChat(ref) as any;
        expect(mirror.note).toBe("hook note");
        expect(mirror.scriptstate).toEqual({ $count: "1" });
        expect(mirror).not.toHaveProperty("hypaV3Data");
        expect(mirror.fmIndex).toBe(-1);
        const { work } = commit();
        // `scriptstate` is a map field: the baseline lacked it (an empty map), so its entry is merged,
        // folded into the same `meta` op as the set and the unset.
        expect(work.groups[0].ops).toEqual([
            {
                ...expectedMetaEdit({ note: "hook note" }, { note: "", hypaV3Data: { summaries: [] } }, ["hypaV3Data"]),
                merge: { scriptstate: { $count: "1" } },
            },
        ]);
        const saved = server.chat("c", "k")!.data as any;
        expect(saved.note).toBe("hook note");
        expect(saved.scriptstate).toEqual({ $count: "1" });
        expect(saved).not.toHaveProperty("hypaV3Data");
        expect(saved.fmIndex).toBe(-1);
    });

    it("replaces the whole chat for a reorder only while nothing changed since the baseline", async () => {
        const { server, chat, ref, commit } = await boot();
        let baseline = chat.captureChatBaseline(ref);
        let result = clone(baseline.chat);
        result.message.reverse();
        chat.applyChatResult(baseline, result);
        expect(ids(chat.findChat(ref))).toEqual(["c", "b", "a"]);
        let { work } = commit();
        expect(work.groups[0].ops.map((op) => op.op)).toEqual(["replace"]);
        expect(server.texts("c", "k")).toEqual(["C", "B", "A"]);

        baseline = chat.captureChatBaseline(ref);
        chat.setChatMeta(ref, { note: "changed meanwhile" });
        result = clone(baseline.chat);
        result.message.reverse();
        result.message[0].data = "A changed by the hook";
        chat.applyChatResult(baseline, result);
        // The order change is dropped with a warning; the text change lands.
        expect(ids(chat.findChat(ref))).toEqual(["c", "b", "a"]);
        expect(chat.findChat(ref)!.message[2].data).toBe("A changed by the hook");
        expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/order change is dropped/));
        ({ work } = commit());
        expect(work.groups[0].ops.map((op) => op.op)).toEqual(["meta", "patchMessage"]);
        expect(server.texts("c", "k")).toEqual(["C", "B", "A changed by the hook"]);
    });

    it("turns an identity-less full replacement into one removal and fresh appends", async () => {
        const { server, chat, ref, commit } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        const result = clone(baseline.chat);
        result.message = [m(undefined, "L1"), m(undefined, "L2", "char")];
        chat.applyChatResult(baseline, result);
        const mirror = chat.findChat(ref)!;
        expect(texts(mirror)).toEqual(["L1", "L2"]);
        expect(ids(mirror).every((id) => typeof id === "string" && id.length > 0)).toBe(true);
        const { work } = commit();
        expect(work.groups[0].ops[0]).toEqual({ op: "remove", ids: ["a", "b", "c"] });
        expect(work.groups[0].ops.slice(1).every((op) => op.op === "append")).toBe(true);
        expect(server.texts("c", "k")).toEqual(["L1", "L2"]);
        expect(server.chat("c", "k")!.data.message.map((message) => message.chatId)).toEqual(ids(mirror));
    });

    it("reconciles a whole character's chats from a plugin: diff by id, create, order, selection; an omitted chat stays a member in its slot", async () => {
        const { server, chat, ref, character, commit, take } = await boot();
        chat.createChat("c", { id: "j", name: "J", message: [] } as any);
        commit();
        const incoming = clone(character().chats) as any[];
        incoming[0].note = "plugin note";
        incoming[0].message[1].data = "B by plugin";
        const fresh = { name: "P", message: [m(undefined, "P1")] };
        chat.reconcileCharacterChats("c", [fresh as any, incoming[0]], 1);
        // The plugin's order fills the slots of the chats it listed; `j`, omitted, keeps its slot.
        const chats = character().chats as any[];
        expect(chats.map((entry) => entry.name)).toEqual(["P", "J", "K"]);
        // `chatPage` indexes the plugin's list: its second chat, `k`.
        expect(chat.selectedChatId("c")).toBe("k");
        expect(character().chatPage).toBe(2);
        expect((chat.findChat(ref) as any).note).toBe("plugin note");
        expect(texts(chat.findChat(ref))).toEqual(["A", "B by plugin", "C"]);
        const { work } = commit();
        expect(work.groups.map((group) => [group.chatId, group.ops.map((op) => op.op)])).toEqual([
            [chats[0].id, ["create"]],
            ["k", ["patchMessage", "meta"]],
        ]);
        expect(work.orders.map((order) => order.ids)).toEqual([[chats[0].id, "j", "k"]]);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual([chats[0].id, "j", "k"]);
        expect(server.order("c")!.ids).toEqual([chats[0].id, "j", "k"]);
        expect(server.chat("c", "j")).not.toBeNull();
        expect(server.texts("c", chats[0].id)).toEqual(["P1"]);
        expect((server.chat("c", "k")!.data as any).note).toBe("plugin note");
        expect(take().groups).toEqual([]);
        expectNoChatWork(chat);
    });

    it.each(["is unsent", "is in flight", "never arrived", "lost its answer"])(
        "saves a script's next rewrite of a message, its rerolls included, while the one before %s",
        async (first) => {
            const { server, chat, ref, take, commit, apply, ack } = await boot();
            const rewrite = (data: string) => {
                const baseline = chat.captureChatBaseline(ref);
                const result: Chat = clone(baseline.chat);
                const candidates = [data, "Other"].map((text) => ({ id: text, data: text }));
                Object.assign(result.message[2], { data, candidates, selected: 0 });
                expect(chat.applyChatResult(baseline, result, [], { strict: true }).conflicts).toEqual([]);
            };
            rewrite("Once");
            const sent = first === "is unsent" ? null : take();
            rewrite("Twice");
            if (sent) {
                const result = first === "never arrived" ? null : apply(sent);
                if (result && first === "is in flight") ack(sent, result);
                else {
                    chat.requeueChatWork(sent, { lost: true });
                    commit();
                }
            }
            commit();
            expect(server.texts("c", "k")).toEqual(["A", "B", "Twice"]);
            expectNoChatWork(chat);
        },
    );

    it("refuses a result that touches a locked message before changing anything", async () => {
        const { chat, ref, take } = await boot();
        // The job's accepted snapshot holds the stored text so far.
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "A", seq: 0 });
        const baseline = chat.captureChatBaseline(ref);
        const result = clone(baseline.chat);
        result.message[0].data = "the hook rewrote the reply";
        result.message[1].data = "and an earlier message";
        (result as any).note = "and the note";
        expect(() => chat.applyChatResult(baseline, result)).toThrow(/being generated/);
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "C"]);
        expect((chat.findChat(ref) as any).note).toBe("");
        expect(take().groups).toEqual([]);
    });

    it("sends a changed message as a patch of only the fields the hook changed (a plugin setChat of one field), so another tab's text survives an older base, and a translation-only change sends nothing", async () => {
        const { server, chat, ref, take, commit } = await boot();
        chat.replaceMessage(ref, { ...m("b", "B"), saying: "old" });
        commit();
        const baseline = chat.captureChatBaseline(ref);
        // Another tab edits `a` meanwhile; this tab's base is older.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "A by the other tab" }],
            },
        ]);
        const result = clone(baseline.chat) as any;
        result.message[0].disabled = true;
        delete result.message[1].saying;
        chat.applyChatResult(baseline, result);
        expect(chat.findChat(ref)!.message[0]).toEqual({ ...m("a", "A", "char"), disabled: true });
        expect(chat.findChat(ref)!.message[1]).toEqual(m("b", "B"));
        const applied = commit();
        expect(applied.work.groups[0].ops).toEqual([
            { op: "patchMessage", id: "a", set: { disabled: true } },
            { op: "patchMessage", id: "b", unset: ["saying"] },
        ]);
        expect(applied.result.chats[0].stale).toBe(true);
        const stored = server.chat("c", "k")!.data.message as any[];
        expect(stored[0]).toEqual({ ...m("a", "A by the other tab", "char"), disabled: true });
        expect(stored[1]).toEqual(m("b", "B"));

        // A result that only carries a translation (the runner's field) changes nothing and sends nothing.
        const again = chat.captureChatBaseline(ref);
        const translated = clone(again.chat) as any;
        translated.message[2].translation = {
            text: "ㄷ",
            sourceHash: translationSourceHash("C"),
            targetLanguage: "ko",
            translatedAt: 1,
        };
        chat.applyChatResult(again, translated);
        expect(chat.findChat(ref)!.message[2]).toEqual(m("c", "C", "char"));
        // Nothing queued (the chat is marked for an idle refresh since its stale acknowledgement).
        expect(take().groups).toEqual([]);
    });

    it("refuses an invalid message change before anything lands, and ignores one of a message removed meanwhile", async () => {
        const { chat, ref, take } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        // A valid first change and an invalid second one: neither lands.
        let result = clone(baseline.chat) as any;
        result.message[0].disabled = true;
        result.message[1].role = "system";
        expect(() => chat.applyChatResult(baseline, result)).toThrow(/role must be user or char/);
        result = clone(baseline.chat) as any;
        result.message[0].disabled = true;
        result.message[1].data = 7;
        expect(() => chat.applyChatResult(baseline, result)).toThrow(/data must be a string/);
        expect(chat.findChat(ref)!.message[0]).toEqual(m("a", "A", "char"));
        expectNoChatWork(chat);
        expect(take().groups).toEqual([]);

        // The hook also mangled `c`, removed meanwhile: that change has nothing to land on, so it
        // does not refuse the result.
        chat.removeMessages(ref, ["c"]);
        result = clone(baseline.chat) as any;
        result.message[0].disabled = true;
        result.message[2].role = "system";
        chat.applyChatResult(baseline, result);
        expect(chat.findChat(ref)!.message[0]).toEqual({ ...m("a", "A", "char"), disabled: true });
        expect(take().groups[0].ops).toEqual([
            expectedRemoval("c", "C"),
            { op: "patchMessage", id: "a", set: { disabled: true } },
        ]);
    });

    it("does not drop a lore switch saved on another device with those a result drops", async () => {
        const { server, chat, ref, take, recover, commit } = await boot();
        const off = (id: string) =>
            ({ entry: { id, comment: id, content: "" }, off: true }) as unknown as ChatLoreOverride;
        const dropAll = () => {
            const baseline = chat.captureChatBaseline(ref);
            const { loreOverrides: _dropped, ...rest } = clone(baseline.chat);
            chat.applyChatResult(baseline, rest);
        };
        chat.setChatMeta(ref, { loreOverrides: [off("phone")] });
        commit();
        const stored = [off("phone"), off("pc")];
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", set: { loreOverrides: stored } }],
            },
        ]);
        dropAll();
        recover(take());
        expect(server.chat("c", "k")!.data.loreOverrides).toEqual(stored);
        expect(chat.findChat(ref)!.loreOverrides).toEqual(stored);
        // The refused change left the newer copy here, so the same result now goes through.
        dropAll();
        commit();
        expect(server.chat("c", "k")!.data.loreOverrides ?? []).toEqual([]);
    });

    it("merges a changed map field entry by entry: a map the baseline lacked counts as empty, removed entries are unset, a dropped map removes only its baseline entries, and a transition from or to a non-map is a whole-field write", async () => {
        const { server, chat, ref, commit } = await boot();
        const saved = () => server.chat("c", "k")!.data as any;
        // No `scriptstate` in the baseline; another tab adds `$b` meanwhile: the hook's `$a` is merged.
        let baseline = chat.captureChatBaseline(ref);
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", merge: { scriptstate: { $b: "2" } } }],
            },
        ]);
        let result = clone(baseline.chat) as any;
        result.scriptstate = { $a: "1" };
        result.GLGlobalVariables = { toggle_x: "1" };
        chat.applyChatResult(baseline, result);
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $a: "1" });
        // Two merges, one per field, folded into one op (set and unset appear once it coalesces).
        expect(commit().work.groups[0].ops).toEqual([
            {
                op: "meta",
                set: {},
                unset: [],
                merge: { scriptstate: { $a: "1" }, GLGlobalVariables: { toggle_x: "1" } },
            },
        ]);
        expect(saved().scriptstate).toEqual({ $b: "2", $a: "1" });
        expect(saved().GLGlobalVariables).toEqual({ toggle_x: "1" });

        // A changed, a removed, and an added entry of a map the baseline had.
        chat.setChatMeta(ref, { scriptstate: { $a: "1", $c: "3" } });
        commit();
        baseline = chat.captureChatBaseline(ref);
        result = clone(baseline.chat) as any;
        result.scriptstate = { $a: "1x", $d: "4" };
        chat.applyChatResult(baseline, result);
        expect((chat.findChat(ref) as any).scriptstate).toEqual({ $a: "1x", $d: "4" });
        expect(commit().work.groups[0].ops).toEqual([
            { op: "meta", merge: { scriptstate: { $a: "1x", $d: "4" } }, mergeUnset: { scriptstate: ["$c"] } },
        ]);
        expect(saved().scriptstate).toEqual({ $a: "1x", $d: "4" });

        // A map replaced by a value that is not one, and a map replacing such a value, are whole-field
        // sets.
        baseline = chat.captureChatBaseline(ref);
        result = clone(baseline.chat) as any;
        result.scriptstate = "text";
        chat.applyChatResult(baseline, result);
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", set: { scriptstate: "text" }, unset: [] }]);
        expect(saved().scriptstate).toBe("text");
        baseline = chat.captureChatBaseline(ref);
        result = clone(baseline.chat) as any;
        result.scriptstate = { $e: "5" };
        chat.applyChatResult(baseline, result);
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", set: { scriptstate: { $e: "5" } }, unset: [] }]);
        expect(saved().scriptstate).toEqual({ $e: "5" });

        // A map the hook dropped (the field deleted, or set to undefined) is an emptied map, as on
        // the server (`applyTriggerChat`): its baseline entries are removed one by one, never the
        // whole field, so an entry another tab added meanwhile survives.
        baseline = chat.captureChatBaseline(ref);
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", merge: { scriptstate: { $f: "6" } } }],
            },
        ]);
        result = clone(baseline.chat) as any;
        delete result.scriptstate;
        chat.applyChatResult(baseline, result);
        expect((chat.findChat(ref) as any).scriptstate).toEqual({});
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", mergeUnset: { scriptstate: ["$e"] } }]);
        expect(saved().scriptstate).toEqual({ $f: "6" });
        chat.mergeChatMeta(ref, "scriptstate", { $g: "7" });
        commit();
        baseline = chat.captureChatBaseline(ref);
        result = clone(baseline.chat) as any;
        result.scriptstate = undefined;
        chat.applyChatResult(baseline, result);
        expect(commit().work.groups[0].ops).toEqual([{ op: "meta", mergeUnset: { scriptstate: ["$g"] } }]);
        expect(saved().scriptstate).toEqual({ $f: "6" });
        // Dropping a map that was already empty queues nothing.
        baseline = chat.captureChatBaseline(ref);
        result = clone(baseline.chat) as any;
        delete result.scriptstate;
        chat.applyChatResult(baseline, result);
        expect(commit().work.groups).toEqual([]);
        expect(saved().scriptstate).toEqual({ $f: "6" });
    });

    it.each(CHAT_META_LIST_KEYS)(
        "sends the ids a result adds to or drops from %s, so those another device changed stay, and a new order whole",
        async (key) => {
            const { server, chat, ref, commit } = await boot();
            const hold = (list: string[]) => {
                chat.setChatMeta(ref, { [key]: list });
                commit();
            };
            const elsewhere = (list: string[]) =>
                server.chatBatch([
                    {
                        characterId: "c",
                        chatId: "k",
                        baseRevision: server.chat("c", "k")!.revision,
                        ops: [{ op: "meta", set: { [key]: list } }],
                    },
                ]);
            const saveResult = (list?: string[]) => {
                const baseline = chat.captureChatBaseline(ref);
                chat.applyChatResult(baseline, { ...clone(baseline.chat), [key]: list });
                commit();
                return (server.chat("c", "k")!.data as any)[key];
            };
            hold(["a", "b"]);
            elsewhere(["b", "pc"]);
            expect(saveResult(["b", "c"])).toEqual(["b", "pc", "c"]);
            // A list the hook dropped is an emptied one, as with a map.
            hold(["a", "b"]);
            elsewhere(["a", "b", "pc"]);
            expect(saveResult()).toEqual(["pc"]);
            hold(["a", "b"]);
            expect(saveResult(["b", "a"])).toEqual(["b", "a"]);
        },
    );

    it("turns a chat's own OOC toggles on and off as a whole, since a chat without the map uses the preset's", async () => {
        const { server, chat, ref, commit } = await boot();
        for (const oocToggles of [{}, { mood: "1" }, {}, undefined]) {
            const baseline = chat.captureChatBaseline(ref);
            const { oocToggles: _previous, ...rest } = clone(baseline.chat);
            chat.applyChatResult(baseline, oocToggles ? { ...rest, oocToggles } : rest);
            expect(chat.findChat(ref)!.oocToggles).toEqual(oocToggles);
            commit();
            expect(server.chat("c", "k")!.data.oocToggles).toEqual(oocToggles);
        }
    });
});

describe("unload work (pagehide)", () => {
    const LIMIT = 60 * 1024;

    it("settles a surviving page's answer like an acknowledgement, so the tab's next current-revision op does not conflict with its own write", async () => {
        const { server, chat, ref, take, apply, ack, commit } = await boot();
        chat.setMessageText(ref, "a", "unload write");
        const [request] = chat.unloadPendingChatWork(LIMIT);
        chat.trackUnloadWork(request.work);

        // Queued work of that chat waits for the answer; other chats are not held.
        chat.setChatMeta(ref, { note: "edited while the answer is out" });
        expect(chat.deferredReloads()).toEqual([]);
        expect(chat.hasIdleRefresh()).toBe(false);
        expect(take()).toEqual({ groups: [], orders: [] });
        const answer = server.store.applyChanges(JSON.parse(request.body));
        expect(server.texts("c", "k")[0]).toBe("unload write");
        chat.settleUnloadWork(request.work, answer.chats);
        expect(chat.unloadPendingChatWork(LIMIT)).toHaveLength(1);

        // The note goes out on the revision the unload write produced: not stale.
        const note = commit();
        expect(note.work.groups[0].ops).toEqual([
            expectedMetaEdit({ note: "edited while the answer is out" }, { note: "" }),
        ]);
        expect(note.result.chats[0].stale).toBeUndefined();

        // A current-revision op (a bulk removal) goes out on the revision this tab holds.
        chat.removeMessages(ref, ["b", "c"]);
        const bulk = take();
        expect(bulk.groups[0].baseRevision).toBe(server.chat("c", "k")!.revision);
        ack(bulk, apply(bulk));
        expect(server.texts("c", "k")).toEqual(["unload write"]);
        expectNoChatWork(chat);
    });

    it("keeps the base when the answer is lost or stale", async () => {
        const { server, chat, ref, take, commit, recover } = await boot();
        chat.setMessageText(ref, "a", "unload write");

        // Lost answer (the request failed, or the page did not survive to see it) after the server
        // applied it: the group is resent alone, exactly as sent and with `retry`, and the server
        // answers it as the duplicate it is; the note typed meanwhile follows in its own group on the
        // revision the unload write produced, so nothing is stale, reloaded, or discarded.
        const [lost] = chat.unloadPendingChatWork(LIMIT);
        chat.trackUnloadWork(lost.work);
        const sentBody = JSON.parse(lost.body).chats[0];
        expect(sentBody.groupId).toEqual(expect.any(String));
        expect(sentBody.retry).toBeUndefined();
        const landed = server.store.applyChanges(JSON.parse(lost.body)).chats[0];
        chat.settleUnloadWork(lost.work, null);
        chat.setChatMeta(ref, { note: "after the lost answer" });
        const resend = commit();
        expect(
            resend.work.groups.map((group) => [group.ops, group.baseRevision, group.groupId, group.inDoubt]),
        ).toEqual([[sentBody.ops, sentBody.baseRevision, sentBody.groupId, true]]);
        expect(resend.result.chats[0]).toEqual(landed);
        expect(server.texts("c", "k")[0]).toBe("unload write");
        const note = commit();
        expect(note.work.groups.map((group) => group.ops)).toEqual([
            [expectedMetaEdit({ note: "after the lost answer" }, { note: "" })],
        ]);
        expect(note.work.groups[0].groupId).not.toBe(sentBody.groupId);
        expect(note.result.chats[0].stale).toBeUndefined();
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        expect((chat.findChat(ref) as any).note).toBe("after the lost answer");
        expectNoChatWork(chat);

        // Stale answer (another tab wrote meanwhile): the base stays older, as for any acknowledgement.
        chat.setMessageText(ref, "a", "third");
        const before = server.chat("c", "k")!.revision;
        server.chatBatch([
            { characterId: "c", chatId: "k", baseRevision: before, ops: [{ op: "setText", id: "b", text: "remote" }] },
        ]);
        const [stale] = chat.unloadPendingChatWork(LIMIT);
        chat.trackUnloadWork(stale.work);
        const staleAnswer = server.store.applyChanges(JSON.parse(stale.body));
        expect(staleAnswer.chats[0].stale).toBe(true);
        chat.settleUnloadWork(stale.work, staleAnswer.chats);
        chat.setChatMeta(ref, { note: "still on the old base" });
        expect(commit().result.chats[0].stale).toBe(true);

        // Idle after the stale answers: the chat is read back and re-based without a discard or a
        // notice, so the next revision-bound op applies instead of conflicting.
        expect(chat.idleChatRefreshes()).toEqual([ref]);
        const discardsBefore = chat.chatDiscardsSince(0).length;
        const refreshed = server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] }).chats[0];
        expect(chat.finishIdleChatRefresh(refreshed as any)).toBe(true);
        expect(texts(chat.findChat(ref))).toEqual(["third", "remote", "C"]);
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(chat.chatDiscardsSince(0)).toHaveLength(discardsBefore);
        chat.removeMessages(ref, ["b", "c"]);
        const bulk = commit();
        expect(bulk.result.chats[0].stale).toBeUndefined();
        expect(server.texts("c", "k")).toEqual(["third"]);
    });

    it("takes only whole by-id batches, leaves a chat's request out whole when it does not fit the remaining budget, and skips a chat with a request in flight", async () => {
        const { server, chat, ref, take, apply, ack, commit } = await boot();
        const refJ = { chaId: "c", chatId: "j" };
        const bytes = (body: string) => new TextEncoder().encode(body).length;
        chat.createChat("c", { id: "j", name: "J", note: "", localLore: [], message: [m("x", "X")] } as any);
        commit();
        const long = "long ".repeat(400);
        chat.setMessageText(ref, "a", long);
        // A bulk removal needs the current revision: the whole batch it is in waits for a normal save.
        chat.removeMessages(ref, ["b", "c"]);
        chat.setChatMeta(ref, { note: "after the removal" });
        chat.setChatMeta(refJ, { note: "small" });
        expect(chat.unloadPendingChatWork(LIMIT).map((request) => request.work.groups[0].chatId)).toEqual(["j"]);
        const saved = take();
        expect(saved.groups.find((group) => group.chatId === "k")!.ops.map((op) => op.op)).toEqual([
            "setText",
            "remove",
            "meta",
        ]);
        ack(saved, apply(saved));
        expect(server.texts("c", "k")).toEqual([long]);

        chat.setMessageText(ref, "a", "short");
        chat.setChatMeta(ref, { note: long });
        chat.setChatMeta(refJ, { note: "small again" });
        const both = chat.unloadPendingChatWork(LIMIT);
        expect(both.map((request) => request.work.groups[0].chatId)).toEqual(["k", "j"]);
        const [requestK, requestJ] = both;
        expect(requestK.work.groups[0].ops.map((op) => op.op)).toEqual(["setText", "meta"]);

        // A budget one byte short of k's request: k is left out whole (never a part of its ops), and
        // the next chat that fits still goes.
        const onlyJ = chat.unloadPendingChatWork(bytes(requestK.body) - 1);
        expect(onlyJ.map((request) => request.work.groups[0].chatId)).toEqual(["j"]);
        // Built again: the same request, under the same batch id.
        expect(onlyJ[0].body).toBe(requestJ.body);
        expect(chat.unloadPendingChatWork(bytes(requestJ.body) - 1)).toEqual([]);

        // Sent: the whole batch leaves k's queue, and its answer settles it.
        chat.trackUnloadWork(requestK.work);
        const workJ = take();
        expect(workJ.groups.map((group) => group.chatId)).toEqual(["j"]);
        ack(workJ, apply(workJ));
        const answer = server.store.applyChanges(JSON.parse(requestK.body));
        chat.settleUnloadWork(requestK.work, answer.chats);
        expect(take().groups).toEqual([]);
        expect(server.texts("c", "k")).toEqual(["short"]);

        // A chat with a request in flight is skipped until its answer.
        chat.setChatMeta(ref, { note: "k again" });
        chat.setChatMeta(refJ, { note: "j again" });
        const inflight = take();
        chat.setChatMeta(ref, { note: "k behind the request" });
        chat.setChatMeta(refJ, { note: "j behind the request" });
        expect(chat.unloadPendingChatWork(LIMIT)).toEqual([]);
        ack(inflight, apply(inflight));
        expect(chat.unloadPendingChatWork(LIMIT).map((request) => request.work.groups[0].chatId)).toEqual(["k", "j"]);
    });
});

describe("a lost delete with the chat created again under its id, and a lost create", () => {
    const refJ = { chaId: "c", chatId: "j" };
    const chatJ = { id: "j", name: "J", note: "", localLore: [], message: [m("x", "X")] } as any;
    /**
     * `k`'s delete recovered from an earlier build's journal with its answer never seen (`landed`:
     * the server no longer has it), then created again under its id.
     */
    async function lostDelete(landed: boolean) {
        const booted = await boot();
        const { server, chat, ref, commit } = booted;
        chat.createChat("c", chatJ);
        commit();
        const sent = recoverOldDelete(chat, ref);
        if (landed) {
            // The server no longer has the chat (a delete that landed before the server refused delete ops).
            server.deleteChatForever("c", "k");
        }
        expect(server.chat("c", "k") === null).toBe(landed);
        const recreated = chat.createChat("c", {
            id: "k",
            name: "K again",
            note: "",
            localLore: [],
            message: [m("n", "N")],
        } as any);
        expect(recreated.id).toBe("k");
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["j", "k"]);
        return { ...booted, sent };
    }

    it("keeps the recreation in the list while the server's list still shows the old chat and sends the delete first (its id, retry); the server refuses it, keeps the old chat, and the recreation is discarded", async () => {
        const { server, chat, ref, take, recover, sent } = await lostDelete(false);
        chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0] as any);
        // The recreation, at the old chat's server position.
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(texts(chat.findChat(ref))).toEqual(["N"]);
        const resend = take();
        expect(resend.groups.map((group) => [group.ops, group.groupId, group.inDoubt])).toEqual([
            [[{ op: "delete" }], sent.groupId, true],
        ]);
        // The server refuses the delete op (`useTrash`), which also covers the retry of one it never
        // applied: the old chat stays, the recreation is discarded, and its create is never sent.
        expect(recover(resend).conflicts).toEqual([
            {
                kind: "chat",
                characterId: "c",
                id: "k",
                revision: server.chat("c", "k")!.revision,
                reason: "useTrash",
            },
        ]);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "C"]);
        expect(server.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(server.order("c")!.ids).toEqual(["k", "j"]);
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
        expect(take().groups).toEqual([]);
        expectNoChatWork(chat);
    });

    it("recognizes the delete as landed when the server no longer has the chat, and the recreation still follows", async () => {
        const { server, chat, take, recover, commit } = await lostDelete(true);
        chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0] as any);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["j", "k"]);
        const { conflicts, reloaded } = recover(take());
        expect(conflicts).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: null }]);
        expect(reloaded).toBe(false);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        const create = commit();
        expect(create.work.groups.map((group) => group.ops[0].op)).toEqual(["create"]);
        expect(server.texts("c", "k")).toEqual(["N"]);
        expectNoChatWork(chat);
    });

    it("gives the recreation no trash token while the unresolved delete waits; the server refuses the resend and the old chat comes back with its own token", async () => {
        const { server, chat, ref, take, recover, sent, open } = await lostDelete(false);
        chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0] as any);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        // The trash client says the chat is still saving and sends nothing.
        expect(chat.chatTrashRevision(ref)).toBeNull();
        const resend = take();
        expect(resend.groups.map((group) => [group.ops, group.groupId, group.inDoubt])).toEqual([
            [[{ op: "delete" }], sent.groupId, true],
        ]);
        // The server refuses the delete op (`useTrash`): the old chat survives on the server and
        // comes back here; the recreation behind it has nothing left to send.
        expect(recover(resend).conflicts).toEqual([
            expect.objectContaining({ kind: "chat", characterId: "c", id: "k", reason: "useTrash" }),
        ]);
        expect(server.texts("c", "k")).toEqual(["A", "B", "C"]);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "C"]);
        expect(chat.chatTrashRevision(ref)).toBe(server.chat("c", "k")!.revision);
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
        expect(take().groups).toEqual([]);
        expectNoChatWork(chat);
        expect(open()).toEqual([]);
    });

    it("reports the recreation discarded when the character is deleted elsewhere", async () => {
        const { chat } = await lostDelete(false);
        expect(chat.forgetCharacter("c", { discard: true })).toBe(true);
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
    });

    it("counts a lost delete without a recreation as fulfilled by the character's deletion elsewhere", async () => {
        const { chat, ref, commit } = await boot();
        chat.createChat("c", chatJ);
        commit();
        recoverOldDelete(chat, ref);
        expect(chat.forgetCharacter("c", { discard: true })).toBe(false);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
    });

    it("recognizes a lost create by its content when the server does not remember its id, settles it, and keeps the work queued behind it", async () => {
        const { server, chat, take, recover, commit } = await boot();
        chat.createChat("c", chatJ);
        const work = take();
        // Applied by a server that recorded no id (dropped): a create that landed unremembered.
        server.store.applyChanges({
            chats: work.groups.map(({ characterId, chatId, baseRevision, ops }) => ({
                characterId,
                chatId,
                baseRevision,
                ops,
            })),
        });
        chat.requeueChatWork(work, { lost: true });
        chat.setChatMeta(refJ, { note: "behind the resend" });
        const resend = take();
        expect(resend.groups.map((group) => [group.ops[0].op, group.groupId, group.inDoubt])).toEqual([
            ["create", work.groups[0].groupId, true],
        ]);
        const { conflicts, reloaded } = recover(resend);
        expect(conflicts).toEqual([
            { kind: "chat", characterId: "c", id: "j", revision: server.chat("c", "j")!.revision },
        ]);
        expect(reloaded).toBe(false);
        expect(chat.chatDiscardsSince(0)).toEqual([]);
        const note = commit();
        expect(note.work.groups.map((group) => group.ops)).toEqual([
            [expectedMetaEdit({ note: "behind the resend" }, { note: "" })],
        ]);
        expect(note.result.chats[0].stale).toBeUndefined();
        expect((server.chat("c", "j")!.data as any).note).toBe("behind the resend");
        expectNoChatWork(chat);
    });
});

describe("strict plugin chat reconciliation", () => {
    it("refuses a missing baseline while applying a separately read chat", async () => {
        const { chat, ref, server, commit } = await boot();
        chat.createChat("c", { id: "j", name: "J", message: [m("j-a", "original")] } as any);
        commit();
        const other = { chaId: "c", chatId: "j" };
        const baseline = chat.captureChatBaseline(ref);
        const result = { ...clone(baseline.chat), note: "read edit" };
        const unread = clone(chat.findChat(other)!);
        chat.setMessageText(other, "j-a", "remote");
        const conflict = vi.fn();
        chat.reconcileCharacterChats(
            "c",
            [result, unread],
            0,
            (target) => (target.chatId === "k" ? baseline : undefined),
            [],
            { strict: true, membershipVersion: chat.chatMembershipVersion("c"), onConflict: conflict },
        );
        commit();
        expect(server.texts("c", "j")).toEqual(["remote"]);
        expect(server.chat("c", "k")!.data).toMatchObject({ note: "read edit" });
        expect(conflict).toHaveBeenCalledExactlyOnceWith("chat.j.baseline");
    });

    it("retains conflicting text and changed removals while allowing independent edits and baseline removals", async () => {
        const { chat, ref, server, commit } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        chat.setMessageText(ref, "a", "remote A");
        chat.setMessageText(ref, "b", "remote B");
        chat.appendMessage(ref, m("new", "append"));
        const result = clone(baseline.chat);
        result.message = [{ ...result.message[0], data: "plugin A", saying: "plugin speaker" }];
        result.note = "plugin note";
        expect(chat.applyChatResult(baseline, result, [], { strict: true })).toEqual({
            applied: true,
            conflicts: ["message.b.remove", "message.a.data"],
        });
        commit();
        expect(server.chat("c", "k")!.data).toMatchObject({
            note: "plugin note",
            message: [
                { chatId: "a", data: "remote A", saying: "plugin speaker" },
                { chatId: "b", data: "remote B" },
                { chatId: "new", data: "append" },
            ],
        });
    });

    it("never recreates a deleted chat through a result or a character's stale chat list", async () => {
        const { chat, ref } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        chat.acceptRemoteCollection({
            characterId: "c",
            order: { characterId: "c", revision: "epoch:1:2", ids: [] },
            chats: [],
        });
        const copy = { ...clone(baseline.chat), note: "stale" };
        expect(chat.applyChatResult(baseline, copy, [], { strict: true })).toEqual({
            applied: false,
            conflicts: ["target"],
        });
        const conflict = vi.fn();
        chat.reconcileCharacterChats("c", [copy], undefined, () => baseline, [], {
            strict: true,
            knownChatIds: new Set(["k"]),
            membershipVersion: chat.chatMembershipVersion("c"),
            onConflict: conflict,
        });
        expect(chat.findChat(ref)).toBeUndefined();
        expect(chat.takeChatWork(new Set()).groups.filter(({ chatId }) => chatId === "k")).toEqual([]);
        expect(conflict).toHaveBeenCalledExactlyOnceWith("chat.k.deleted");
    });

    it("scopes per-character revision tracking across multi-character reorders and remote deletions", async () => {
        const { chat, server, commit, records, characterStore } = await boot();
        const characters = server.kind("characters");
        server.store.applyChanges({
            ops: [{ kind: characters, id: "other", baseRevision: null, data: { chaId: "other", name: "Other" } }],
            chats: [
                {
                    characterId: "other",
                    chatId: "o1",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "O1", note: "", localLore: [], message: [] } }],
                },
                {
                    characterId: "other",
                    chatId: "o2",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { name: "O2", note: "", localLore: [], message: [] } }],
                },
            ],
        });
        records.insertCharacterRecords([{ chaId: "other", name: "Other", chats: [] } as never]);
        expect(characterStore.characterList().some((entry) => entry.chaId === "other")).toBe(true);
        const readOther = server.store.readRefs([], { chatCollections: ["other"] }).chatCollections[0];
        chat.acceptRemoteCollection(readOther);

        chat.createChat("c", { id: "k2", name: "K2", note: "", localLore: [], message: [] });
        chat.reorderActiveChats("c", ["k2", "k"]);
        commit();
        expect(server.order("c")?.ids).toEqual(["k2", "k"]);
        expect(server.order("other")?.ids).toEqual(["o1", "o2"]);

        chat.acceptRemoteCollection({
            characterId: "other",
            order: { characterId: "other", revision: "epoch:99:2", ids: ["o2"] },
            chats: readOther.chats.filter((entry) => entry.id === "o2"),
        });
        chat.reorderActiveChats("c", ["k", "k2"]);
        commit();
        expect(server.order("c")?.ids).toEqual(["k", "k2"]);
    });
});
