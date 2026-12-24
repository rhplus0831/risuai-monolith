import { expectNoChatWork } from "./expectNoChatWork";
import { expectedHeld, expectedMetaEdit } from "./expectedMetaEdit";
import { expectedTextEdit } from "./expectedTextEdit";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MAX_OOC_EXCHANGE_BYTES } from "../../../../shared/ooc.ts";
import { StoreBackedServer } from "./storeBackedServer";
import { setupChatStoreTests, boot, clone, m, texts, type ChatModule, type ServerHolder } from "./chatStoreHarness";

// The chat mutation module (`chatStore.svelte.ts`) on a fresh module graph per test, against the real
// server store in memory: the mirror, the queue and its coalescing, membership and selection, and
// the generation lock. The save loop is driven by hand here (`take` → `store.applyChanges` → `ack`);
// `resourceSyncChats.test.ts` runs it for real.

const serverHolder = vi.hoisted<ServerHolder>(() => ({ current: null }));

vi.mock("../serverAuth", async () =>
    (await import("./chatStoreDependencyMocks")).createChatStoreAuthMock(serverHolder),
);
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

setupChatStoreTests(serverHolder);

function assembleSummaries(chat: ChatModule, server: StoreBackedServer) {
    const read = server.store.readKinds([server.kind("characters")], { chatSummaries: true });
    chat.assembleChats([{ chaId: "c" }], read.chatSummaries!, read.chatOrders!);
}

function holdChatRead(server: StoreBackedServer, reply?: Response) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    onTestFinished(release);
    const fetch = server.fetch;
    const read = vi.spyOn(server, "fetch").mockImplementationOnce(async (path, init) => {
        const response = reply ?? (await fetch(path, init));
        await held;
        return response;
    });
    return { read, release };
}

function trashOnServer(server: StoreBackedServer, ref: { chaId: string; chatId: string }) {
    const { chaId: characterId, chatId } = ref;
    const revision = server.chat(characterId, chatId)!.revision;
    const answer = server.store.changeChatTrash(
        "trash",
        { characterId, chatId, revision },
        server.store.epoch(),
        server.chatHeld,
    );
    if ("error" in answer) throw new Error(answer.error);
    return answer;
}

describe("loading chat summaries", () => {
    it.each([900, undefined])(
        "keeps the server tail activity (%s) across an older window and eviction",
        async (time) => {
            const { chat, server, ref, commit } = await boot();
            chat.replaceChat(ref, {
                ...chat.findChat(ref)!,
                message: Array.from({ length: 120 }, (_, index) => ({
                    ...m(`m-${index}`, `Message ${index}`),
                    ...(index === 119 ? (time === undefined ? {} : { time }) : { time: index + 1 }),
                })),
            });
            commit();
            assembleSummaries(chat, server);
            await chat.ensureChatWindowLoaded(ref);
            const read = vi.spyOn(server, "fetch");
            expect(await chat.loadChatWindow(ref, { startIndex: 10, limit: 5 })).toBe(true);
            expect(chat.chatWindow(ref)).toMatchObject({ hasNewer: true, totalMessages: 120 });
            expect(chat.findChat(ref)!.message.at(-1)!.time).toBe(15);

            const { collectHomeRecentCharacters } = await import("src/lib/UI/mainMenuProjection");
            const { characterList } = await import("../characterStore.svelte");
            const current = characterList()[0]!;
            const recent = collectHomeRecentCharacters(
                [
                    { ...current, chaId: "other", lastInteraction: 500 },
                    { ...current, lastInteraction: 777 },
                ],
                { agoFormatter: new Intl.RelativeTimeFormat("en"), unknownText: "", now: 1000 },
            );
            expect(recent.map(({ chaId }) => chaId)).toEqual(["c", "other"]);
            const expected = {
                id: "k",
                name: "K",
                lastMessagePreview: "Message 119",
                ...(time === undefined ? {} : { lastMessageAt: time }),
            };
            expect(chat.characterLastChattedAt("c", 777)).toBe(time ?? 777);
            expect(chat.chatSummaryList("c")).toEqual([expected]);
            expect(chat.chatCoordinates(ref)?.totalMessages).toBe(120);
            expect(chat.withChatsCopy({ chaId: "c", lastInteraction: 777 }, undefined, new Map()).lastInteraction).toBe(
                time ?? 777,
            );
            expect(read).toHaveBeenCalledTimes(1);
            expect(JSON.parse(read.mock.calls[0][1]!.body as string)).not.toHaveProperty("chats");

            for (let index = 0; index <= chat.MAX_LOADED_CHATS; index++) {
                chat.createChat("c", { id: `other-${index}`, name: "Other", note: "", localLore: [], message: [] });
                await chat.ensureChatWindowLoaded({ chaId: "c", chatId: `other-${index}` });
            }
            commit();
            chat.trimLoadedChats();
            expect(chat.findChat(ref)).toBeUndefined();
            expect(chat.chatSummaryList("c").find(({ id }) => id === "k")).toEqual(expected);
            expect(chat.characterLastChattedAt("c", 777)).toBe(time ?? 777);
            expect(read).toHaveBeenCalledTimes(1);
        },
    );

    it("shares a single body request between concurrent callers for the same chat", async () => {
        const { chat, server, ref } = await boot();
        assembleSummaries(chat, server);
        expect(chat.findChat(ref)).toBeUndefined();
        const { read, release } = holdChatRead(server);

        const first = chat.ensureChatLoaded(ref);
        const second = chat.ensureChatLoaded(ref);
        release();
        const [a, b] = await Promise.all([first, second]);

        expect(read).toHaveBeenCalledTimes(1);
        expect(texts(a)).toEqual(["A", "B", "C"]);
        expect(a).toBe(chat.findChat(ref));
        expect(b).toBe(a);
    });

    it.each(["direct", "joined"])("keeps an earlier owner's %s read out of a reassembled summary", async (mode) => {
        const { chat, server, ref } = await boot();
        assembleSummaries(chat, server);
        const { read, release } = holdChatRead(server);

        const window = mode === "joined" ? chat.ensureChatWindowLoaded(ref) : undefined;
        const earlier = chat.ensureChatLoaded(ref);
        expect(read).toHaveBeenCalledTimes(1);
        assembleSummaries(chat, server);
        release();

        if (window) expect(await window).toBeUndefined();
        expect(await earlier).toBeUndefined();
        expect(chat.findChat(ref)).toBeUndefined();
        expect(texts(await chat.ensureChatLoaded(ref))).toEqual(["A", "B", "C"]);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it.each(["reset", "reopen", "add"])("rechecks the list after completing a held window (%s)", async (change) => {
        const { chat, server, ref, character } = await boot();
        expect(await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 })).toBe(true);
        const { read, release } = holdChatRead(server);
        const loading = chat.loadChats("c");
        expect(read).toHaveBeenCalledOnce();
        const added = { id: "j", name: "Other", message: [m("n", "New")], note: "", localLore: [] };
        if (change === "reset") {
            chat.installCharacterChats("c", [added], character());
        } else if (change === "reopen") {
            assembleSummaries(chat, server);
            await chat.ensureChatWindowLoaded(ref);
            expect(await chat.loadChatWindow(ref, { startIndex: 1, limit: 2 })).toBe(true);
        } else {
            server.chatBatch([
                { characterId: "c", chatId: "j", baseRevision: null, ops: [{ op: "create", chat: added }] },
            ]);
            chat.acceptRemoteCollection(
                server.store.readRefs([], { chatSummaryCollections: ["c"] }).chatSummaryCollections![0],
            );
        }
        release();
        const all = await loading;
        if (change !== "add") {
            expect(all).toEqual([]);
            if (change === "reopen") expect(chat.chatWindow(ref)?.hasOlder).toBe(true);
        } else {
            expect(all.map(({ id }) => id)).toEqual(["k", "j"]);
            expect(all.map(texts)).toEqual([["A", "B", "C"], ["New"]]);
            expect(chat.chatsLoaded("c")).toBe(true);
        }
    });

    it("retries a missing body reply overtaken by a newer trash revision without dropping the member", async () => {
        const { chat, server, ref, commit } = await boot();
        chat.createChat("c", { id: "j", name: "Sibling", note: "", localLore: [], message: [] });
        commit();
        assembleSummaries(chat, server);
        const removed = vi.fn();
        onTestFinished(chat.onChatRemoved(removed));
        const target = { characterId: "c", id: "k" };
        const missing = { ...target, revision: null, data: null };
        const { read, release } = holdChatRead(
            server,
            Response.json({ ...server.store.readRefs([]), chats: [missing] }),
        );

        const loaded = chat.ensureChatLoaded(ref);
        const marked = trashOnServer(server, ref);
        chat.installChatTrashState(ref, marked.revision, marked.trashedAt);
        release();

        const installed = await loaded;
        expect(read.mock.calls.map(([, init]) => JSON.parse(init!.body as string).chats)).toEqual([[target], [target]]);
        expect(texts(installed)).toEqual(["A", "B", "C"]);
        expect(removed).not.toHaveBeenCalled();
        expect(chat.chatList("c").map(({ id }) => id)).toEqual(["k", "j"]);
        expect(chat.isActiveChat(ref)).toBe(false);

        // A direct read may load a trashed chat. The bulk loader skips it even from a cold start.
        assembleSummaries(chat, server);
        expect((await chat.loadChats("c")).map(({ id }) => id)).toEqual(["j"]);
        expect(chat.chatsLoaded("c")).toBe(true);
        expect(chat.findChat(ref)).toBeUndefined();
    });

    it("loads a body only once it covers the receipt for a summary edit saved on a stale base", async () => {
        const { chat, server, ref, commit } = await boot();
        assembleSummaries(chat, server);
        const baseRevision = server.chat("c", "k")!.revision;
        server.chatBatch([
            { characterId: "c", chatId: "k", baseRevision, ops: [{ op: "setText", id: "a", text: "Remote" }] },
        ]);
        const beforeReceipt = server.store.readRefs([], { chats: [{ characterId: "c", id: "k" }] });
        chat.setChatMeta(ref, { name: "Saved name" });
        const { result } = commit();
        expect(result.chats).toMatchObject([{ stale: true }]);
        expect(chat.findChat(ref)).toBeUndefined();
        const installVersion = chat.chatInstallVersion(ref);
        const read = vi.spyOn(server, "fetch").mockResolvedValueOnce(Response.json(beforeReceipt));

        const loaded = await chat.ensureChatLoaded(ref);

        expect(read).toHaveBeenCalledTimes(2);
        expect(loaded?.name).toBe("Saved name");
        expect(texts(loaded)).toEqual(["Remote", "B", "C"]);
        expect(loaded).toBe(chat.findChat(ref));
        expect(chat.chatInstallVersion(ref)).toBe(installVersion + 1);
    });

    it("loads messages while preserving an in-flight rename and pin removal from the summary", async () => {
        const { chat, server, ref, take, apply, ack } = await boot();
        const baseRevision = server.chat("c", "k")!.revision;
        server.chatBatch([
            { characterId: "c", chatId: "k", baseRevision, ops: [{ op: "meta", set: { pinned: true } }] },
        ]);
        chat.seedChats([server.chat("c", "k")!], [server.order("c")!]);
        assembleSummaries(chat, server);
        expect(chat.chatEntry(ref)).toHaveProperty("pinned", true);
        expect(chat.pinnedActiveChatIds("c")).toEqual(["k"]);
        chat.setChatMeta(ref, { name: "New name" }, ["pinned"]);
        expect(chat.pinnedActiveChatIds("c")).toEqual([]);
        const saving = take();
        expect(saving.groups).toHaveLength(1);

        const loaded = await chat.ensureChatLoaded(ref);

        expect(texts(loaded)).toEqual(["A", "B", "C"]);
        expect(loaded?.name).toBe("New name");
        expect(loaded).not.toHaveProperty("pinned");
        ack(saving, apply(saving));
    });
});

describe("idle refresh work", () => {
    it("reports work exactly when a loaded or summary refresh is eligible", async () => {
        for (const state of ["unmarked", "loaded", "summary", "inflight"] as const) {
            const { chat, server, ref, take } = await boot();
            if (state === "summary") {
                const read = server.store.readKinds([server.kind("characters")], { chatSummaries: true });
                chat.assembleChats([{ chaId: "c" }], read.chatSummaries!, read.chatOrders!);
            }
            if (state === "inflight") {
                chat.setChatMeta(ref, { note: "saving" });
                expect(take().groups).toHaveLength(1);
            }
            if (state !== "unmarked") expect(chat.markChatStale(ref)).toBe(true);

            // Probe first: the full-list readers must not settle anything on its behalf.
            const hasWork = chat.hasIdleRefresh();
            const chats = chat.idleChatRefreshes();
            const summaries = chat.idleSummaryRefreshes();
            expect(chats, state).toEqual(state === "loaded" ? [ref] : []);
            expect(summaries, state).toEqual(state === "summary" ? ["c"] : []);
            expect(hasWork, state).toBe(chats.length > 0 || summaries.length > 0);
        }
    });

    it("drops answered notices even when another stale chat makes the probe return early", async () => {
        const { chat, ref, take, apply, ack, commit } = await boot();
        const other = { chaId: "c", chatId: "j" };
        chat.createChat("c", { id: "j", name: "J", message: [] } as any);
        commit();
        chat.markChatStale(other);
        chat.setChatMeta(ref, { note: "saved" });
        const work = take();
        const answer = apply(work);
        chat.noteRemoteChat(ref, answer.chats[0].revision);
        ack(work, answer);
        expect(chat.chatNoticeSeq(ref)).toBeGreaterThan(0);

        expect(chat.hasIdleRefresh()).toBe(true);

        expect(chat.chatNoticeSeq(ref)).toBe(0);
        expect(chat.idleChatRefreshes()).toEqual([other]);
    });
});

describe("chat membership", () => {
    it("rejects a collection captured before permanent deletion of a chat with a sibling", async () => {
        const { chat, server, ref, commit } = await boot();
        chat.createChat("c", { id: "j", name: "Sibling", note: "", localLore: [], message: [] });
        commit();
        const marked = trashOnServer(server, ref);
        chat.installChatTrashState(ref, marked.revision, marked.trashedAt);
        const [earlier] = server.store.readRefs([], { chatCollections: ["c"] }).chatCollections;
        expect(earlier.chats).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: "k", revision: marked.revision })]),
        );
        const deleted = server.store.changeChatTrash(
            "delete",
            { characterId: "c", chatId: "k", revision: marked.revision },
            server.store.epoch(),
            server.chatHeld,
        );
        expect(deleted).toMatchObject({ revision: marked.revision });
        chat.settleDeletedChat(ref, marked.revision);
        expect(chat.chatList("c").map(({ id }) => id)).toEqual(["j"]);

        expect(chat.applyRemoteCollection(earlier)).toBe(false);
        expect(chat.chatList("c").map(({ id }) => id)).toEqual(["j"]);
        expect(chat.findChat(ref)).toBeUndefined();
    });

    it("follows inserted, removed, replaced, reordered, and recreated chat lists", async () => {
        const { chat, server, ref, character, commit, take } = await boot();
        const at = (chatId: string) => ({ chaId: "c", chatId });
        const input = (id: string) => ({ id, name: id, message: [] });
        // Cache a miss before each insertion or replacement, so an old set cannot hide the write.
        expect(await chat.ensureChatLoaded(at("j"))).toBeUndefined();
        chat.createChat("c", input("j") as any);
        expect((await chat.ensureChatLoaded(at("j")))?.id).toBe("j");
        commit();

        expect(await chat.ensureChatLoaded(at("s"))).toBeUndefined();
        server.chatBatch([
            { characterId: "c", chatId: "s", baseRevision: null, ops: [{ op: "create", chat: input("s") as any }] },
        ]);
        chat.acceptRemoteChat(server.chat("c", "s")!);
        expect(chat.noteRemoteChat(at("s"), null)).toBe("collection");
        expect((await chat.ensureChatLoaded(at("s")))?.id).toBe("s");
        // Another tab deletes `s` for good; a whole read of it finds it gone.
        server.deleteChatForever("c", "s");
        chat.acceptRemoteChat({ characterId: "c", id: "s", revision: null, data: null });
        expect(chat.noteRemoteChat(at("s"), null)).toBe("ignored");
        expect(chat.chatCount("c")).toBe(2);
        expect(await chat.ensureChatLoaded(at("s"))).toBeUndefined();
        expect(take().groups).toEqual([]);

        expect(await chat.ensureChatLoaded(at("replacement"))).toBeUndefined();
        chat.installCharacterChats("c", [input("j"), input("replacement")] as any, character());
        expect(chat.chatCount("c")).toBe(2);
        expect((await chat.ensureChatLoaded(at("replacement")))?.id).toBe("replacement");
        expect(await chat.ensureChatLoaded(ref)).toBeUndefined();

        chat.reorderChats("c", ["replacement", "j"]);
        expect(chat.chatSummaryList("c").map((entry) => entry.id)).toEqual(["replacement", "j"]);
        expect((await chat.ensureChatLoaded(at("j")))?.id).toBe("j");
        expect((await chat.ensureChatLoaded(at("replacement")))?.id).toBe("replacement");

        chat.forgetCharacterChats("c");
        expect(await chat.ensureChatLoaded(at("replacement"))).toBeUndefined();
        chat.installCharacterChats("c", [input("recreated")] as any, character());
        expect((await chat.ensureChatLoaded(at("recreated")))?.id).toBe("recreated");
        expect(await chat.ensureChatLoaded(at("replacement"))).toBeUndefined();
    });

    it("updates reactive refresh readers after a same-length membership replacement", async () => {
        const { chat, server, ref } = await boot();
        const { createProbe } = await import("./reactiveProbe.svelte");
        const { flushSync } = await import("svelte");
        const revision = server.chat("c", "k")!.revision;
        const summary = (id: string) => ({ characterId: "c", id, revision, name: id, fmIndex: -1 });
        const order = (id: string) => ({ characterId: "c", revision, ids: [id] });
        chat.seedChats([summary("k"), summary("j")], [order("j")]);
        chat.assembleChats([{ chaId: "c" }], [summary("j")], [order("j")]);
        chat.markChatStale(ref);
        // k is absent: this read does not subscribe to any loaded-chat field or ids array.
        const probe = createProbe(() => chat.idleChatRefreshes());
        try {
            expect(probe.seen).toEqual([[ref]]);
            expect(probe.derived()).toEqual([ref]);

            expect(chat.applyRemoteCollection({ characterId: "c", order: order("k"), chats: [summary("k")] })).toBe(
                true,
            );
            chat.markChatStale(ref);
            flushSync();

            expect(probe.seen).toEqual([[ref], []]);
            expect(probe.derived()).toEqual([]);
            expect(chat.idleSummaryRefreshes()).toEqual(["c"]);
        } finally {
            probe.dispose();
        }
    });
});

describe("display install state", () => {
    afterEach(() => vi.clearAllMocks());

    it("advances only when an acknowledgment empties the chat's work and keeps quarantine unacknowledged until discard", async () => {
        const { server, chat, ref, take, apply, ack } = await boot();
        const initial = chat.chatInstallVersion(ref);
        const other = { chaId: "c", chatId: "unrelated" };
        const otherVersion = chat.chatInstallVersion(other);
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
        chat.setMessageText(ref, "a", "first edit");
        expect(chat.chatInstallVersion(ref)).toBe(initial);
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        expect(chat.chatHasUnackedWork(other)).toBe(false);
        const first = take();
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        const firstAnswer = apply(first);
        chat.setMessageText(ref, "b", "second edit");
        ack(first, firstAnswer);
        expect(chat.chatInstallVersion(ref)).toBe(initial);
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        const last = take();
        ack(last, apply(last));
        expect(chat.chatInstallVersion(ref)).toBe(initial + 1);
        expect(chat.chatInstallVersion(other)).toBe(otherVersion);
        expect(chat.chatHasUnackedWork(ref)).toBe(false);

        chat.setMessageText(ref, "a", "refused edit");
        const refused = take();
        chat.quarantineChat(refused.groups[0], "refused");
        expect(chat.chatInstallVersion(ref)).toBe(initial + 1);
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        expect(take().groups).toEqual([]);
        expect(await chat.discardRefusedChat(chat.refusedChatItems()[0].key, () => true)).toBe(true);
        expect(chat.findChat(ref)!.message[0].data).toBe(server.texts("c", "k")[0]);
        expect(chat.chatInstallVersion(ref)).toBe(initial + 2);
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
    });

    it.each(["chat", "order"] as const)(
        "times out discarding a refused %s at the chat read deadline and preserves the refusal and local copy",
        async (kind) => {
            const { server, chat, ref, take, commit } = await boot();
            const { language } = await import("src/lang");
            if (kind === "chat") {
                chat.setMessageText(ref, "a", "refused edit");
                chat.quarantineChat(take().groups[0], "refused");
            } else {
                chat.createChat("c", { id: "j", name: "J", message: [] } as any);
                commit();
                chat.reorderChats("c", ["j", "k"]);
                chat.quarantineChatOrder(take().orders[0], "refused");
            }
            const refused = chat.refusedChatItems();
            expect(refused).toMatchObject([{ kind }]);
            const local = clone(chat.findChat(ref));
            const read = vi.spyOn(server, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
            let failure: unknown;
            const discarding = chat
                .discardRefusedChat(refused[0].key, () => true)
                .catch((error: unknown) => {
                    failure = error;
                    return false;
                });

            const CHAT_READ_DEADLINE_MS = 60_000;
            await vi.advanceTimersByTimeAsync(CHAT_READ_DEADLINE_MS);
            expect(failure).toEqual(new Error(language.chatLoadTimedOut));
            await discarding;
            expect(read).toHaveBeenCalledTimes(1);
            expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true);
            expect(chat.refusedChatItems()).toEqual(refused);
            expect(chat.findChat(ref)).toEqual(local);
            expect(chat.chatList("c").map(({ id }) => id)).toEqual(kind === "chat" ? ["k"] : ["j", "k"]);
        },
    );

    it("does not advance for a stale acknowledgment that only requests a refresh", async () => {
        const { server, chat, ref, commit } = await boot();
        const initial = chat.chatInstallVersion(ref);
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "a", text: "remote edit" }],
            },
        ]);
        chat.setMessageText(ref, "b", "local edit");
        const { result } = commit();
        expect(result.chats[0].stale).toBe(true);
        expect(chat.isChatStale(ref)).toBe(true);
        expect(chat.chatInstallVersion(ref)).toBe(initial);
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
        expect(chat.finishIdleChatRefresh(server.chat("c", "k")!)).toBe(true);
        expect(chat.chatInstallVersion(ref)).toBe(initial + 1);
    });

    it("an idle read that takes while a later idle read of the chat is out leaves the stale mark for that read's copy", async () => {
        const { server, chat, ref } = await boot();
        const copy = server.chat("c", "k")!;
        expect(chat.markChatStale(ref)).toBe(true);
        chat.noteIdleChatRead(ref, 1);
        chat.noteIdleChatRead(ref, 2);
        // The earlier read's copy takes, and the mark stays for the later read.
        expect(chat.finishIdleChatRefresh({ ...copy, readStamp: 1 } as any)).toBe(true);
        expect(chat.isChatStale(ref)).toBe(true);
        expect(chat.finishIdleChatRefresh({ ...copy, readStamp: 2 } as any)).toBe(true);
        expect(chat.isChatStale(ref)).toBe(false);
        // The only read out: its copy ends the mark.
        expect(chat.markChatStale(ref)).toBe(true);
        chat.noteIdleChatRead(ref, 3);
        expect(chat.finishIdleChatRefresh({ ...copy, readStamp: 3 } as any)).toBe(true);
        expect(chat.isChatStale(ref)).toBe(false);
        // The newest read's answer ends the bookkeeping even when the gate ignores its copy: the next
        // lone read's copy does not leave the mark behind.
        chat.noteIdleChatRead(ref, 4);
        expect(chat.finishIdleChatRefresh({ ...copy, readStamp: 4 } as any)).toBe(false);
        expect(chat.markChatStale(ref)).toBe(true);
        chat.noteIdleChatRead(ref, 5);
        expect(chat.finishIdleChatRefresh({ ...copy, readStamp: 5 } as any)).toBe(true);
        expect(chat.isChatStale(ref)).toBe(false);
    });

    it("shows a quiet reply from the final job chat event over an empty accepted buffer without resync", async () => {
        const { server, chat, ref, take } = await boot();
        const write = (text: string) => {
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "c", text }],
                },
            ]);
            return server.chat("c", "k")!;
        };
        const streaming = [{ messageId: "c", generationId: "g", seq: 0 }];
        expect(chat.hydrateChat(write(""), { jobId: "J", streaming })).toBe(true);
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "c", generationId: "g", text: "", seq: 0 });
        expect(chat.findChat(ref)!.message.at(-1)!.data).toBe("");
        expect(chat.isMessageLocked(ref, "c")).toBe(true);
        server.requests.length = 0;

        const baseRevision = chat.heldChatRevision(ref)!;
        const final = write("The completed reply.");
        expect(
            chat.hydrateChatPatch(
                {
                    characterId: "c",
                    id: "k",
                    baseRevision,
                    revision: final.revision,
                    count: 3,
                    messages: [{ after: "b", message: final.data.message.at(-1)! }],
                },
                { jobId: "J", streaming },
            ),
        ).toBe("applied");
        expect(chat.findChat(ref)!.message.at(-1)!.data).toBe("The completed reply.");
        expect(chat.hydrateChat(final, { jobId: "J", streaming: [] })).toBe(true);
        chat.endServerJob("J");
        expect(chat.findChat(ref)!.message.at(-1)!.data).toBe("The completed reply.");
        expect(chat.isMessageLocked(ref, "c")).toBe(false);
        expect(chat.isChatStale(ref)).toBe(false);
        expect(take().groups).toEqual([]);
        expect(server.requests).toEqual([]);
    });

    it("keeps a deferred collection reload unacknowledged after the job unlocks", async () => {
        const { server, chat, ref, take } = await boot();
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "stream", seq: 0 });
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
        // Another tab deletes `k` for good, which needs a sibling outside the trash.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "j",
                baseRevision: null,
                ops: [{ op: "create", chat: { name: "J", message: [] } as any }],
            },
        ]);
        server.deleteChatForever("c", "k");
        chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0]);
        expect(chat.isChatDeferred("c\u0000k")).toBe(true);
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        expect(take().groups).toEqual([]);
        chat.endServerJob("J");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
        expect(chat.chatHasUnackedWork(ref)).toBe(true);
        chat.finishDeferredReload({ characterId: "c", id: "k", revision: null, data: null });
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
    });

    it("advances for remote installs, authoritative patches, job hydration, whole collections, and loaded reads, but not stream chunks", async () => {
        const { server, chat, ref } = await boot();
        const initial = chat.chatInstallVersion(ref);
        const remote = (text: string) => {
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "a", text }],
                },
            ]);
            return server.chat("c", "k")!;
        };
        const other = { chaId: "c", chatId: "unrelated" };
        const otherVersion = chat.chatInstallVersion(other);
        chat.acceptRemoteChat(remote("remote"));
        expect(chat.chatInstallVersion(ref), "remote install").toBe(initial + 1);
        const baseRevision = chat.heldChatRevision(ref)!;
        const patched = remote("patch");
        expect(
            chat.hydrateChatPatch({
                characterId: "c",
                id: "k",
                baseRevision,
                revision: patched.revision,
                count: 3,
                messages: [{ after: null, message: patched.data.message[0] }],
            }),
        ).toBe("applied");
        expect(chat.chatInstallVersion(ref), "authoritative patch").toBe(initial + 2);
        expect(chat.hydrateChat(remote("job"), { jobId: "J", streaming: [] })).toBe(true);
        expect(chat.chatInstallVersion(ref), "job hydration").toBe(initial + 3);
        remote("collection");
        expect(
            chat.applyRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0]),
        ).toBe(true);
        expect(chat.chatInstallVersion(ref), "whole collection install").toBe(initial + 4);
        remote("accepted collection");
        chat.acceptRemoteCollection(server.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0]);
        expect(chat.chatInstallVersion(ref), "accepted whole collection").toBe(initial + 5);
        remote("read");
        expect((await chat.loadChat(ref))!.message[0].data).toBe("read");
        expect(chat.chatInstallVersion(ref), "installed read").toBe(initial + 6);

        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "stream", seq: 0 });
        expect(
            chat.applyServerGenerationChunk(ref, "J", {
                type: "chunk",
                epoch: server.store.epoch(),
                messageId: "a",
                generationId: "g",
                seq: 1,
                base: 0,
                keep: 6,
                text: " chunk",
            }),
        ).toBe(true);
        chat.endServerJob("J");
        expect(chat.findChat(ref)!.message[0].data).toBe("stream chunk");
        expect(chat.chatInstallVersion(ref), "stream chunks and unlock").toBe(initial + 6);
        expect(chat.chatHasUnackedWork(ref)).toBe(false);
        expect(chat.chatInstallVersion(other)).toBe(otherVersion);
        expect(chat.chatHasUnackedWork(other)).toBe(false);
    });
});

describe("mirror and queue", () => {
    async function bootCandidateReply() {
        const h = await boot(await StoreBackedServer.create({ feed: true }));
        // A by-id write cannot add snapshots to a row holding none; a whole-chat write can.
        const stored = h.server.chat("c", "k")!;
        h.server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: stored.revision,
                ops: [
                    {
                        op: "replace",
                        chat: {
                            ...stored.data,
                            message: stored.data.message.map((message) =>
                                message.chatId === "c"
                                    ? {
                                          ...message,
                                          data: "Second",
                                          candidates: [
                                              { id: "first", data: "First", scriptstateAfter: { $x: "1" } },
                                              { id: "second", data: "Second", scriptstateAfter: { $x: "2" } },
                                          ],
                                          selected: 1,
                                          scriptstateCheckpoint: { before: { $x: "0" }, after: { $x: "2" } },
                                      }
                                    : message,
                            ),
                        },
                    },
                ],
            },
        ]);
        h.chat.acceptRemoteChat(h.server.chat("c", "k")!);
        h.server.requests.length = 0;
        return { ...h, row: () => h.chat.findChat(h.ref)!.message.find((message) => message.chatId === "c")! };
    }

    it("adopts append cleanup from the acknowledgement before ignoring its feed echo", async () => {
        const { server, chat, ref, row, take, apply, ack } = await bootCandidateReply();
        chat.appendMessage(ref, m("next", "Next question"));
        const work = take();
        const result = apply(work);
        expect(row().scriptstateCheckpoint).toEqual({ before: { $x: "0" }, after: { $x: "2" } });
        expect(row().candidatesRevision).toBe(1);

        ack(work, result);
        const expected = {
            ...m("c", "Second", "char"),
            candidates: [
                { id: "first", data: "First" },
                { id: "second", data: "Second" },
            ],
            selected: 1,
            candidatesRevision: 2,
        };
        expect(clone(row())).toEqual(expected);
        expect(server.chat("c", "k")!.data.message.find((message) => message.chatId === "c")).toEqual(expected);

        const event = server.feedEvents.at(-1)!;
        if (event.type !== "change") throw new Error("expected the committed append");
        const change = event.changes.chats[0];
        expect(change.revision).toBe(result.chats[0].revision);
        expect(chat.noteRemoteChat(ref, change.revision, change.rowDelta ?? change.delta ?? change.patch)).toBe(
            "ignored",
        );
        expect(clone(row())).toEqual(expected);
        expect(
            server.requests.filter((request) => request.path === "/api/resources/read" && request.body.chats?.length),
        ).toEqual([]);
    });

    it.each(["after acknowledgement", "while append is in flight"] as const)(
        "keeps cleaned snapshots out of a whole-row edit queued %s",
        async (when) => {
            const { server, chat, ref, row, take, apply, ack, commit } = await bootCandidateReply();
            chat.appendMessage(ref, m("next", "Next question"));
            const append = take();
            const result = apply(append);
            const edit = () => chat.replaceMessage(ref, { ...clone(row()), name: "Edited name" });
            if (when === "while append is in flight") edit();
            ack(append, result);
            if (when === "after acknowledgement") edit();

            const { work } = commit();
            expect(work.groups[0].ops).toMatchObject([
                { op: "setMessage", message: { chatId: "c", name: "Edited name" } },
            ]);
            const stored = server.chat("c", "k")!.data.message.find((message) => message.chatId === "c")!;
            expect(stored).not.toHaveProperty("scriptstateCheckpoint");
            expect(stored.candidates).toEqual([
                { id: "first", data: "First" },
                { id: "second", data: "Second" },
            ]);
            expect(stored).toMatchObject({ name: "Edited name", selected: 1, candidatesRevision: 2 });
            expect(clone(row())).toEqual(stored);
        },
    );

    it("clears server and mirror snapshots when an append and an older whole-row edit share a sent group", async () => {
        const { server, chat, ref, row, take, apply, ack } = await bootCandidateReply();
        const old = clone(row());
        chat.appendMessage(ref, m("next", "Next question"));
        chat.replaceMessage(ref, { ...old, name: "Edited name" });
        const work = take();
        expect(work.groups).toHaveLength(1);
        expect(work.groups[0].ops).toEqual([
            { op: "append", anchor: { end: true }, messages: [m("next", "Next question")] },
            { op: "setMessage", message: { ...old, name: "Edited name" } },
        ]);

        const result = apply(work);
        expect(row().scriptstateCheckpoint).toEqual({ before: { $x: "0" }, after: { $x: "2" } });
        expect(result.chats[0].candidateRows).toEqual([{ id: "c", candidatesRevision: 2, cleared: true }]);
        ack(work, result);

        const expected = {
            ...m("c", "Second", "char"),
            name: "Edited name",
            candidates: [
                { id: "first", data: "First" },
                { id: "second", data: "Second" },
            ],
            selected: 1,
            candidatesRevision: 2,
        };
        expect(server.chat("c", "k")!.data.message.find((message) => message.chatId === "c")).toEqual(expected);
        expect(clone(row())).toEqual(expected);
    });

    it("queues memo entries and removals as a merge and saves them without replacing another writer's memos", async () => {
        const { chat, ref, server, commit } = await boot();
        const old = { text: "Remove me", createdAt: 0, updatedAt: 0 };
        chat.mergeChatMeta(ref, "memos", { old });
        commit();
        const remote = { text: "Other writer", createdAt: 0, updatedAt: 1 };
        server.store.applyChanges({
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "meta", merge: { memos: { remote } } }],
                },
            ],
        });
        const local = { text: "My note", createdAt: 0, updatedAt: 2 };
        chat.mergeChatMeta(ref, "memos", { local }, ["old"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            {
                op: "meta",
                merge: { memos: { local } },
                mergeUnset: { memos: ["old"] },
                expectMemos: expectedHeld({ local: undefined, old }),
            },
        ]);
        expect(server.chat("c", "k")!.data.memos).toEqual({ remote, local });
    });

    it("updates the mirror synchronously from detached copies of the input and the anchor", async () => {
        const { server, chat, ref, commit } = await boot();
        const input = m("x", "X");
        const anchor = { after: "a" };
        const [id] = chat.appendMessage(ref, input, { anchor });
        input.data = "mutated after the call";
        anchor.after = "c";
        expect(id).toBe("x");
        expect(texts(chat.findChat(ref))).toEqual(["A", "X", "B", "C"]);
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([{ op: "append", messages: [m("x", "X")], anchor: { after: "a" } }]);
        expect(server.texts("c", "k")).toEqual(["A", "X", "B", "C"]);
    });

    it("coalesces compatible text edits, metadata patches, and end appends while fencing text after a row replacement", async () => {
        const { server, chat, ref, commit } = await boot();
        chat.setMessageText(ref, "a", "one");
        chat.setMessageText(ref, "a", "two");
        chat.replaceMessage(ref, m("b", "B2"));
        chat.setMessageText(ref, "b", "B3");
        // A field the server does not default (an unset `note` is written as its default, so it would
        // not stay an unset).
        chat.setChatMeta(ref, { scriptstate: { $a: "1" } });
        // Set then unset the same field: only the unset survives, beside the other set.
        chat.setChatMeta(ref, { name: "N" }, ["scriptstate"]);
        chat.appendMessage(ref, m("x", "X"));
        chat.appendMessage(ref, m("y", "Y"));
        const { work } = commit();
        expect(work.groups[0].ops).toEqual([
            expectedTextEdit("a", "A", "two"),
            { op: "setMessage", message: m("b", "B2") },
            expectedTextEdit("b", "B2", "B3"),
            expectedMetaEdit({ name: "N" }, { name: "K" }, ["scriptstate"]),
            { op: "append", messages: [m("x", "X"), m("y", "Y")], anchor: { end: true } },
        ]);
        const saved = server.chat("c", "k")!.data as any;
        expect(saved.name).toBe("N");
        expect(saved).not.toHaveProperty("scriptstate");
        expect(server.texts("c", "k")).toEqual(["two", "B3", "C", "X", "Y"]);
    });

    it("folds repeated lore edits per field and keeps the first journal base and final complete values", async () => {
        const { server, chat, ref, commit } = await boot();
        const lore = (content: string) => [
            { id: "a", content },
            { id: "b", content: "x".repeat(200) },
        ];
        const overrides = (content: string) => lore(content).map((entry) => ({ entry, off: false }));
        chat.setChatMeta(ref, { localLore: lore(""), loreOverrides: overrides("") });
        commit();
        for (const content of ["e", "ed", "edi", "edit"]) chat.setChatMeta(ref, { localLore: lore(content) });
        for (const content of ["e", "ed", "edi", "edit"]) chat.setChatMeta(ref, { loreOverrides: overrides(content) });
        const projection = chat.chatJournal.project({ scope: "chat", target: "c\u0000k" });
        const journal = projection.scope === "chat" ? projection.layers.pending?.ops : undefined;
        const { work } = commit();
        const ops = work.groups[0].ops;
        expect([ops.length, journal?.length]).toEqual([2, 2]);
        expect(ops).toEqual([
            {
                op: "patchLore",
                field: "localLore",
                order: ["a", "b"],
                set: { a: lore("edit")[0] },
                expect: expectedHeld({ a: lore("")[0] }),
            },
            {
                op: "patchLore",
                field: "loreOverrides",
                order: ["a", "b"],
                set: { a: overrides("edit")[0] },
                expect: expectedHeld({ a: overrides("")[0] }),
            },
        ]);
        expect(journal).toEqual([
            { before: { value: { localLore: lore("") } }, op: { op: "meta", set: { localLore: lore("edit") } } },
            {
                before: { value: { loreOverrides: overrides("") } },
                op: { op: "meta", set: { loreOverrides: overrides("edit") } },
            },
        ]);
        expect(server.chat("c", "k")!.data).toMatchObject({
            localLore: lore("edit"),
            loreOverrides: overrides("edit"),
        });

        // The first patch still requires b to exist. Folding a subsequent write to b would lose that check.
        const changed = lore("y".repeat(200));
        chat.setChatMeta(ref, { localLore: changed });
        chat.setChatMeta(ref, { localLore: [changed[0], { id: "b", content: "changed" }] });
        expect(commit().work.groups[0].ops.map(({ op }) => op)).toEqual(["patchLore", "patchLore"]);
    });

    it.each([{ expectCandidateId: "other" }, { expectCandidatesRevision: 1 }])(
        "keeps a later text edit separate when its candidate observation differs: %j",
        async (candidate) => {
            const { server, chat, ref, take, apply } = await boot();
            const first = expectedTextEdit("a", "A", "first");
            const { op, id, text, ...observation } = expectedTextEdit("a", "first", "second");
            const observed = { ...observation, ...candidate };
            chat.setMessageText(ref, "a", first.text);
            chat.setMessageText(ref, id, text, observed);
            const work = take();
            expect(work.groups[0].ops).toEqual([first, { op, id, text, ...observed }]);
            expect(() => apply(work)).toThrow(server.errors.ResourceBatchConflictError);
            expect(server.texts("c", "k")).toEqual(["A", "B", "C"]);
        },
    );

    it("skips an equal metadata patch and refuses the forbidden fields", async () => {
        const { chat, ref, take } = await boot();
        chat.setChatMeta(ref, { name: "K", note: "", localLore: [] });
        expectNoChatWork(chat);
        expect(() => chat.setChatMeta(ref, { id: "other" })).toThrow(/cannot change id/);
        expect(() => chat.setChatMeta(ref, {}, ["message"])).toThrow(/cannot change message/);
        expect(take().groups).toEqual([]);
    });

    it("keeps the first lore override per id, as the server stores them, in the mirror and the queue", async () => {
        const { chat, ref, commit } = await boot();
        const entry = (content: string, id = "owner") => ({ id, key: "gate", content }) as any;
        const first = { entry: entry("first"), off: false };
        const other = { entry: entry("other", "other"), off: true };
        chat.setChatMeta(ref, { loreOverrides: [first, other, { entry: entry("later"), off: true }] });
        expect(chat.findChat(ref)?.loreOverrides).toEqual([first, other]);
        expect(commit().work.groups[0].ops).toEqual([
            {
                op: "patchLore",
                field: "loreOverrides",
                order: ["owner", "other"],
                set: { owner: first, other },
                expect: expectedHeld({ owner: undefined, other: undefined }),
            },
        ]);
        // Repeating an id over the same list is no change.
        chat.setChatMeta(ref, { loreOverrides: [first, other, { entry: entry("again"), off: false }] });
        expectNoChatWork(chat);
        // A whole-chat write too, whichever way it reaches the store.
        const repeated = [first, { entry: entry("later"), off: true }];
        chat.replaceChat(ref, { ...chat.findChat(ref)!, loreOverrides: repeated });
        expect(chat.findChat(ref)?.loreOverrides).toEqual([first]);
        const created = chat.createChat("c", { id: "n", name: "N", message: [], loreOverrides: repeated } as any);
        expect(created.loreOverrides).toEqual([first]);
    });

    it("queues a metadata value that differs from the mirror only in a nested own __proto__ key", async () => {
        const { server, chat, ref, commit } = await boot();
        const stored = () => (server.chat("c", "k")!.data as any).scriptstate;
        chat.setChatMeta(ref, { scriptstate: JSON.parse('{"$a": "1", "__proto__": {"x": 1}}') });
        commit();
        expect(Object.hasOwn(stored(), "__proto__")).toBe(true);
        // Equal to the mirror once its own `__proto__` key is left out (as a `$state.snapshot` does).
        chat.setChatMeta(ref, { scriptstate: { $a: "1" } });
        const { work } = commit();
        expect(work.groups.map((group) => group.ops)).toEqual([
            [{ op: "meta", set: { scriptstate: { $a: "1" } }, unset: [] }],
        ]);
        expect(stored()).toEqual({ $a: "1" });
        expect(Object.hasOwn(stored(), "__proto__")).toBe(false);
        expect(Object.hasOwn((chat.findChat(ref) as any).scriptstate, "__proto__")).toBe(false);
        expectNoChatWork(chat);
    });

    it("removes several messages as one op that needs the current revision", async () => {
        const { server, chat, ref, take } = await boot();
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: "remote edit" }],
            },
        ]);
        chat.removeMessages(ref, ["a", "b"]);
        const work = take();
        expect(work.groups[0].ops).toEqual([{ op: "remove", ids: ["a", "b"] }]);
        expect(() => server.store.applyChanges({ chats: work.groups as any })).toThrow(
            server.errors.ResourceBatchConflictError,
        );
        expect(server.texts("c", "k")).toEqual(["A", "remote edit", "C"]);
    });
});

describe("taking chat work", () => {
    it("keeps the newer text edit last when an unsent save is requeued", async () => {
        const { chat, server, ref, take, commit } = await boot();
        chat.setMessageText(ref, "a", "Earlier edit");
        const unsent = take();
        chat.setMessageText(ref, "a", "Later edit");

        chat.requeueChatWork(unsent);
        const { work } = commit();

        expect(work.groups.map(({ ops }) => ops)).toEqual([
            [expectedTextEdit("a", "A", "Earlier edit"), expectedTextEdit("a", "Earlier edit", "Later edit")],
        ]);
        expect(server.texts("c", "k")).toEqual(["Later edit", "B", "C"]);
    });

    const emptyChat = (id: string) => ({ id, name: id, message: [], note: "", localLore: [] });

    it("keeps the sent create and its recovery snapshot detached from later chat and journal edits", async () => {
        const { chat, take } = await boot();
        const ref = { chaId: "c", chatId: "j" };
        chat.createChat("c", { ...emptyChat("j"), message: [m("new", "draft")] });
        const view = chat.chatJournal.project({ scope: "chat", target: "c\u0000j" });
        if (view.scope !== "chat") throw new Error("Expected a chat journal");
        const snapshot = view.layers.pending!.createSnapshot!;
        const [group] = take().groups;
        chat.setMessageText(ref, "new", "later");
        snapshot.message[0].data = "journal";
        expect(JSON.parse(group.expected!).message[0].data).toBe("draft");
        expect(group.ops[0]).toMatchObject({ op: "create", chat: { message: [m("new", "draft")] } });
    });

    it("reprojects a pending create edited after its journal snapshot", async () => {
        const { chat, take } = await boot();
        chat.createChat("c", emptyChat("j"));
        chat.chatJournal.project({ scope: "chat", target: "c\u0000j" });
        chat.setChatMeta({ chaId: "c", chatId: "j" }, { note: "after journal" });
        expect(take().groups[0].ops[0]).toMatchObject({ op: "create", chat: { note: "after journal" } });
    });

    it("takes creates in character and member order with server insertion indexes and order writes", async () => {
        const server = await StoreBackedServer.create();
        for (const [characterId, ids] of [
            ["c", ["saved-first", "saved-last"]],
            ["b", ["saved-b"]],
        ] as const) {
            server.set("characters", characterId, { chaId: characterId, name: characterId });
            server.chatBatch(
                ids.map((chatId) => ({
                    characterId,
                    chatId,
                    baseRevision: null,
                    ops: [{ op: "create" as const, chat: { ...emptyChat(chatId), fmIndex: -1 } }],
                })),
            );
        }
        const { chat, take } = await boot(server);

        // This create is still in flight when the next batch is taken.
        chat.createChat("c", emptyChat("waiting"));
        take();
        chat.createChat("c", emptyChat("retry"));
        const sent = take();
        chat.requeueChatWork(sent);

        chat.createChat("c", emptyChat("tail"));
        chat.createChat("c", emptyChat("middle"));
        chat.createChat("c", emptyChat("head"));
        chat.createChat("b", emptyChat("fresh-b"));
        chat.reorderChats("c", ["head", "saved-last", "retry", "waiting", "middle", "saved-first", "tail"]);
        chat.reorderChats("b", ["fresh-b", "saved-b"]);

        const work = take();
        expect(work.groups.map(({ characterId, chatId, ops: [op] }) => [characterId, chatId, op.op])).toEqual([
            ["b", "fresh-b", "create"],
            ["c", "head", "create"],
            ["c", "retry", "create"],
            ["c", "middle", "create"],
            ["c", "tail", "create"],
        ]);
        expect(work.groups.map(({ ops: [op] }) => (op.op === "create" ? op.index : undefined))).toEqual([
            0, 0, 2, 3, 5,
        ]);
        expect(work.groups[2]).toEqual({ ...sent.groups[0], resent: true });
        expect(work.orders.map(({ characterId, baseRevision, ids }) => ({ characterId, baseRevision, ids }))).toEqual([
            {
                characterId: "c",
                baseRevision: server.order("c")!.revision,
                ids: ["head", "saved-last", "retry", "middle", "saved-first", "tail"],
            },
            { characterId: "b", baseRevision: server.order("b")!.revision, ids: ["fresh-b", "saved-b"] },
        ]);
    });

    it(
        "keeps chat-create work below five times the cost when the queue triples",
        { tags: ["slow"], timeout: 120_000 },
        async () => {
            const { chat, characterStore } = await boot();
            // Count CPU time so a descheduled worker doesn't make one queue look more expensive.
            const cpuUsage =
                process.platform !== "sunos" && typeof process.threadCpuUsage === "function"
                    ? process.threadCpuUsage
                    : process.cpuUsage;
            let sample = 0;

            function timeCreates(count: number) {
                const chaId = `bulk-${sample++}`;
                const chats = Array.from({ length: count }, (_, index) => emptyChat(`chat-${index}`));
                characterStore.addCharacter({ chaId, type: "character", name: chaId, chats });
                try {
                    const creating = new Set([chaId]);
                    const start = cpuUsage();
                    const work = chat.takeChatWork(creating);
                    const { user, system } = cpuUsage(start);
                    expect(work.groups.map(({ chatId }) => chatId)).toEqual(chats.map(({ id }) => id));
                    return user + system;
                } finally {
                    // Retire the in-flight groups as well as the character and its held chats.
                    characterStore.applySyncedCharacter(chaId, null);
                    characterStore.repairCharacterOrder();
                }
            }

            // Warm both sizes in both orders. Alternate the measured pairs to spread compilation and GC.
            const small = { count: 1_000, micros: [] as number[] };
            const large = { count: 3_000, micros: [] as number[] };
            const warmupPairs = 2;
            for (let pair = 0; pair < warmupPairs + 5; pair++) {
                for (const queue of pair % 2 ? [large, small] : [small, large]) {
                    const elapsed = timeCreates(queue.count);
                    if (pair >= warmupPairs) queue.micros.push(elapsed);
                }
            }
            const median = (times: number[]) => times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)];
            const ratio = median(large.micros) / median(small.micros);
            expect(ratio, JSON.stringify({ small, large })).toBeLessThan(5);
        },
    );
});

describe("membership and selection", () => {
    it("validates message data without mutating a valid chat input", async () => {
        const { chat } = await boot();
        const input = { message: [m(undefined, "A"), m("b", "B")] };
        const before = clone(input);
        expect(chat.validateChatInput(input)).toBeUndefined();
        expect(input).toEqual(before);
        expectNoChatWork(chat);
    });

    it("refuses non-string message data during validation", async () => {
        const { chat } = await boot();
        const input = { message: [m(undefined, "A"), { ...m("b", "B"), data: 42 }] };
        const before = clone(input);
        expect(() => chat.validateChatInput(input)).toThrow("message.data must be a string");
        expect(input).toEqual(before);
        expectNoChatWork(chat);
    });

    it("checks a whole plugin result before changing messages or queuing metadata", async () => {
        const { chat, ref, server, commit } = await boot();
        chat.setMessageText(ref, "a", "My unsaved edit");
        const baseline = chat.captureChatBaseline(ref);
        const invalid = [
            { name: 7 },
            { note: [] },
            { localLore: {} },
            { fmIndex: "0" },
            { firstMessageDisabled: 1 },
            { characterVersionId: "." },
            { loreOverrides: [{ entry: { id: "k" } }] },
            { toolCalls: { t: { call: { id: "t", name: "test" }, response: [{}] } } },
            { memos: { m: {} } },
            { oocLog: { q: null } },
            { oocSegment: [] },
            { oocToggles: { a: 1 } },
        ];
        for (const fields of invalid) {
            const result = { ...baseline.chat, ...fields, message: [m("d", "Only the plugin's message")] } as never;
            expect(() => chat.applyChatResult(baseline, result), JSON.stringify(fields)).toThrow(/chat\./);
            expect(() =>
                chat.reconcileCharacterChats("c", [{ ...baseline.chat, ...fields, id: "new" } as never]),
            ).toThrow(/chat\./);
        }
        expect(chat.findChat(ref)).toEqual(baseline.chat);
        expect(chat.chatCount("c")).toBe(1);
        expect(commit().work.groups[0].ops).toEqual([expectedTextEdit("a", "A", "My unsaved edit")]);
        expect(server.texts("c", "k")).toEqual(["My unsaved edit", "B", "C"]);
    });

    it("refuses invalid roles and candidate fields before inserting any messages", async () => {
        const { chat, ref } = await boot();
        const baseline = chat.captureChatBaseline(ref);
        for (const fields of [
            { role: "assistant" },
            { candidates: [] },
            { selected: 0 },
            { scriptstateCheckpoint: {} },
        ]) {
            const message = [m("new", "valid"), { ...m("other", "invalid"), ...fields }];
            const result = { ...baseline.chat, message };
            expect(() => chat.validateChatInput(result)).toThrow(/message\./);
            expect(() => chat.appendMessage(ref, message)).toThrow(/message\./);
            expect(() => chat.applyChatResult(baseline, result)).toThrow(/message\./);
            expect(() => chat.replaceChat(ref, result)).toThrow(/message\./);
        }
        const edited = clone(baseline.chat);
        edited.message[0].data = "first edit";
        edited.message[1].selected = 2;
        expect(() => chat.applyChatResult(baseline, edited)).toThrow(/message.selected/);
        expect(chat.findChat(ref)).toEqual(baseline.chat);
        expectNoChatWork(chat);
    });

    it("rekeys invalid resource ids before optimistic writes and keeps those ids on the server", async () => {
        const { chat, server, ref, commit } = await boot();
        const input = { ...chat.findChat(ref)!, id: ".", message: [m("..", "one"), m("valid/id", "two")] };
        const created = chat.createChat("c", input);
        const [appended] = chat.appendMessage(ref, m("bad\nid", "three"));
        expect(created.id).not.toBe(input.id);
        expect(created.message[0].chatId).not.toBe("..");
        expect(created.message[1].chatId).toBe("valid/id");
        expect(appended).not.toBe("bad\nid");
        commit();
        expect(server.chat("c", created.id!)!.data.message).toEqual(created.message);
        expect(server.chat("c", "k")!.data.message.at(-1)?.chatId).toBe(appended);
    });

    it("refuses malformed memos during input validation", async () => {
        const { chat } = await boot();
        expect(() =>
            chat.validateChatInput({ message: [], memos: { note: { text: 1, createdAt: 0, updatedAt: 1 } } } as never),
        ).toThrow(/memos/);
        expectNoChatWork(chat);
    });

    it("refuses the OOC fields the server would refuse and accepts valid ones during validation", async () => {
        const { chat } = await boot();
        const exchange = { id: "q", segment: "s", anchorMessageId: null, question: "Why?", time: 1 };
        const valid = {
            message: [m("a", "A")],
            oocLog: { q: exchange },
            oocSegment: { id: "s", anchorMessageId: null },
            oocToggles: { ooc: "1" },
        };
        expect(chat.validateChatInput(valid)).toBeUndefined();
        const refused: [object, string][] = [
            [{ oocLog: { q: null } }, "a chat.oocLog entry must be a plain object"],
            [
                { oocLog: { q: { ...exchange, answer: "x".repeat(MAX_OOC_EXCHANGE_BYTES) } } },
                `a chat.oocLog entry must be at most ${MAX_OOC_EXCHANGE_BYTES} bytes`,
            ],
            [{ oocLog: null }, "chat.oocLog must be a plain object"],
            [{ oocSegment: { id: "", anchorMessageId: null } }, "chat.oocSegment must be a plain object"],
            [{ oocToggles: { ooc: 1 } }, "chat.oocToggles must be a plain object with string values"],
        ];
        for (const [fields, error] of refused) {
            expect(() => chat.validateChatInput({ ...valid, ...fields } as any), error).toThrow(error);
        }
        expectNoChatWork(chat);
    });

    it("refuses numeric message data with a plain Error before creating a chat", async () => {
        const { chat, character } = await boot();
        const before = clone(character().chats);
        let failure: unknown;
        try {
            chat.createChat("c", {
                id: "invalid-data",
                name: "Invalid message data",
                note: "",
                localLore: [],
                message: [{ role: "user", data: 123 }],
            } as unknown as Parameters<ChatModule["createChat"]>[1]);
        } catch (error) {
            failure = error;
        }

        expect(failure).toBeInstanceOf(Error);
        expect(failure).toMatchObject({ constructor: Error, message: "message.data must be a string" });
        expect(clone(character().chats)).toEqual(before);
        expect(chat.findChat({ chaId: "c", chatId: "invalid-data" })).toBeUndefined();
        expectNoChatWork(chat);
    });

    it("gives a chat no trash token until its create is acknowledged (never sent, or resent after a failure), and queues nothing for it", async () => {
        const { server, chat, take, commit, open } = await boot();
        const refN = { chaId: "c", chatId: "n" };
        const refP = { chaId: "c", chatId: "p" };
        chat.createChat("c", { id: "n", name: "N", message: [] } as any);
        // The trash client says the chat is still saving and sends nothing.
        expect(chat.chatTrashRevision(refN)).toBeNull();
        expect(chat.isActiveChat(refN)).toBe(true);

        chat.createChat("c", { id: "p", name: "P", message: [] } as any);
        const attempt = take();
        expect(attempt.groups.map((group) => [group.chatId, group.ops[0].op])).toEqual([
            ["n", "create"],
            ["p", "create"],
        ]);
        // The request failed before anything was known to have landed: the creates are in doubt.
        chat.requeueChatWork(attempt);
        expect(chat.chatTrashRevision(refN)).toBeNull();
        expect(chat.chatTrashRevision(refP)).toBeNull();
        const obligations = chat.captureChatObligations();
        // Only the creates go out; nothing deletes either chat.
        const { work } = commit();
        expect(work.groups.map((group) => group.ops.map((op) => op.op))).toEqual([["create"], ["create"]]);
        expect(chat.unsettledChatObligations(obligations)).toEqual([]);
        expect(open()).toEqual([]);
        // Acknowledged: the token is the server's revision.
        expect(chat.chatTrashRevision(refN)).toBe(server.chat("c", "n")!.revision);
        expect(chat.chatTrashRevision(refP)).toBe(server.chat("c", "p")!.revision);
        expect(server.order("c")!.ids).toEqual(["k", "n", "p"]);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "n", "p"]);
        expect(take().groups).toEqual([]);
        expectNoChatWork(chat);
    });

    it("keeps the selection on the chat id through creates, reorders, and permanent deletions, and remembers it for the next boot", async () => {
        const { server, chat, character, commit } = await boot();
        expect(character().chatPage).toBe(0);
        chat.createChat("c", { id: "j", name: "J", message: [] } as any, { select: true });
        expect(character().chatPage).toBe(1);
        chat.reorderChats("c", ["j", "k"]);
        expect(character().chatPage).toBe(0);
        chat.selectChat("c", "k");
        expect(character().chatPage).toBe(1);
        expect(JSON.parse(localStorage.getItem("risu-selected-chats")!)).toEqual({ c: "k" });
        commit();
        expect(server.order("c")!.ids).toEqual(["j", "k"]);

        // A new tab of the same browser starts on the remembered chat, wherever it is in the order.
        const next = await boot(server);
        expect(next.character().chats.map((entry: any) => entry.id)).toEqual(["j", "k"]);
        expect(next.character().chatPage).toBe(1);
        // Another tab deletes the selected chat for good; a whole read of it finds it gone.
        server.deleteChatForever("c", "k");
        next.chat.acceptRemoteChat({ characterId: "c", id: "k", revision: null, data: null });
        expect(next.character().chats.map((entry: any) => entry.id)).toEqual(["j"]);
        expect(next.chat.selectedChatId("c")).toBe("j");
        expect(next.character().chatPage).toBe(0);
        // The last chat outside the trash cannot leave: the server refuses its trash.
        expect(next.chat.activeChatCount("c")).toBe(1);
        expect(() => server.deleteChatForever("c", "j")).toThrow(/lastActiveChat/);
        expect(next.chat.chatList("c").map((entry) => entry.id)).toEqual(["j"]);
    });

    it("follows a remote deletion of the selected chat to the first chat, and gives a chatless character a new one", async () => {
        const { server, chat, character, take, recover, commit } = await boot();
        chat.createChat("c", { id: "j", name: "J", message: [] } as any, { select: true });
        commit();
        expect(character().chatPage).toBe(1);
        server.deleteChatForever("c", "j");
        chat.setChatMeta({ chaId: "c", chatId: "j" }, { note: "edit on a chat another tab deleted" });
        recover(take());
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["k"]);
        expect(character().chatPage).toBe(0);
        expect(chat.chatDiscardsSince(0)).toEqual(["c/j"]);
        expectNoChatWork(chat);

        // A character's last chat outside the trash cannot be deleted for good: another writer
        // deletes the character (its chats go with it) and creates it again under its id, chatless.
        server.store.delete(server.kind("characters"), "c", server.record("characters", "c")!.revision);
        server.set("characters", "c", { chaId: "c", name: "C" });
        chat.setChatMeta({ chaId: "c", chatId: "k" }, { note: "edit on the last chat" });
        recover(take());
        // The character has a fresh chat, and it can be saved.
        expect(character().chats).toHaveLength(1);
        const fresh = character().chats[0].id;
        expect(fresh).not.toBe("k");
        const { work } = commit();
        expect(work.groups.map((group) => [group.chatId, group.ops[0].op])).toEqual([[fresh, "create"]]);
        expect(server.order("c")!.ids).toEqual([fresh]);
    });

    it("assembles chats in the server order and repairs an order naming a missing chat or missing a chat", async () => {
        const { chat } = await boot();
        const characters = [{ chaId: "z", chats: [], chatPage: 3 }] as any[];
        const record = (id: string) => ({
            characterId: "z",
            id,
            revision: "r",
            trashedAt: null,
            data: { id, message: [] } as any,
        });
        chat.assembleChats(
            characters,
            [record("one"), record("two"), record("extra")],
            [{ characterId: "z", revision: "o", ids: ["two", "missing", "one"] }],
        );
        // The chats are held in the module; nothing is written onto the characters.
        expect(chat.chatList("z").map((entry) => entry.id)).toEqual(["two", "one", "extra"]);
        expect(chat.selectedChatIndex("z")).toBe(0);
        expect(characters[0]).toEqual({ chaId: "z", chats: [], chatPage: 3 });
        expect(console.error).toHaveBeenCalledTimes(2);
    });
});

describe("generation lock", () => {
    it("refuses to trash a chat with a known generation until the job ends; the trash then keeps it a member outside the active list", async () => {
        const { server, chat, ref, character, take, commit } = await boot();
        const trash = await import("../../checkpoints/chatTrash");
        const { alertError } = await import("../../alert");
        const { language } = await import("src/lang");
        chat.createChat("c", { id: "j", name: "J", message: [] } as any);
        commit();
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g", text: "partial", seq: 0 });

        expect(chat.isChatGenerating(ref)).toBe(true);
        expect(await trash.confirmTrashChat(ref, "K")).toBe(false);
        expect(alertError).toHaveBeenCalledWith(language.chatGenerating);
        expect(character().chats.map((entry: any) => entry.id)).toEqual(["k", "j"]);
        expect(texts(chat.findChat(ref))).toEqual(["partial", "B", "C"]);
        expect(take().groups).toEqual([]);
        expect(server.order("c")!.ids).toEqual(["k", "j"]);
        expect(server.chat("c", "k")!.trashedAt).toBeNull();

        chat.endServerJob("J");
        expect(chat.isChatGenerating(ref)).toBe(false);
        // The trash route's answer, installed as the trash client installs it.
        const answer = server.store.changeChatTrash(
            "trash",
            { characterId: "c", chatId: "k", revision: chat.chatTrashRevision(ref)! },
            server.store.epoch(),
            server.chatHeld,
        );
        if ("error" in answer) throw new Error(answer.error);
        chat.noteRemoteChat(ref, answer.revision, undefined, answer);
        expect(chat.isActiveChat(ref)).toBe(false);
        expect(chat.activeChatList("c").map((entry) => entry.id)).toEqual(["j"]);
        expect(chat.chatList("c").map((entry) => entry.id)).toEqual(["k", "j"]);
        expect(chat.trashedChatList("c")).toEqual([expect.objectContaining({ id: "k", trashedAt: answer.trashedAt })]);
        expect(server.chat("c", "k")).not.toBeNull();
        expect(server.order("c")!.ids).toEqual(["k", "j"]);
        expect(take().groups).toEqual([]);
    });

    it("refuses edits, removals, and a chat replacement touching a message a server job locks, keeps the other messages editable, and keeps the lock until the job ends", async () => {
        const { server, chat, ref, take, commit } = await boot();
        chat.applyServerGeneration(ref, { jobId: "J", messageId: "a", generationId: "g1", text: "partial", seq: 0 });
        expect(chat.findChat(ref)!.message[0].data).toBe("partial");
        // The streamed text is mirror only: nothing is queued for it.
        expect(take().groups).toEqual([]);

        expect(() => chat.setMessageText(ref, "a", "manual")).toThrow(/being generated/);
        expect(() => chat.removeMessages(ref, ["a"])).toThrow(/being generated/);
        expect(() => chat.replaceChat(ref, clone(chat.findChat(ref)))).toThrow(/being generated/);
        chat.setMessageText(ref, "b", "other messages stay editable");
        commit();
        expect(chat.isMessageLocked(ref, "a")).toBe(true);
        chat.endServerJob("J");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
        expect(server.texts("c", "k")).toEqual(["A", "other messages stay editable", "C"]);

        // A late chunk of the ended job changes nothing, and never becomes a manual write.
        expect(
            chat.applyServerGeneration(ref, {
                jobId: "J",
                messageId: "a",
                generationId: "g1",
                text: "late chunk",
                seq: 1,
            }),
        ).toBe(false);
        expect(chat.findChat(ref)!.message[0].data).toBe("partial");
        expect(take().groups).toEqual([]);
    });

    it("defers the reload of a chat a server job streams into until the job ends", async () => {
        const { server, chat, ref, take, recover } = await boot();
        chat.applyServerGeneration(ref, {
            jobId: "J",
            messageId: "a",
            generationId: "g",
            text: "streamed so far",
            seq: 0,
        });
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "meta", set: { note: "remote" } }],
            },
        ]);
        chat.removeMessages(ref, ["b", "c"]);
        const work = take();
        const { conflicts } = recover(work);
        expect(conflicts).toEqual([{ kind: "chat", characterId: "c", id: "k", revision: expect.any(String) }]);
        expect(chat.isChatDeferred("c\u0000k")).toBe(true);
        expect(chat.isMessageLocked(ref, "a")).toBe(true);
        expect(take().groups).toEqual([]);
        expect(chat.deferredReloads()).toEqual([]);
        // The mirror keeps the local state while the job streams.
        expect(texts(chat.findChat(ref))).toEqual(["streamed so far"]);

        chat.endServerJob("J");
        expect(chat.isMessageLocked(ref, "a")).toBe(false);
        expect(chat.deferredReloads()).toEqual([ref]);
        expect(chat.finishDeferredReload(server.chat("c", "k")! as any)).toBeNull();
        expect(chat.isChatDeferred("c\u0000k")).toBe(false);
        // The bulk removal is discarded with the reload; the server's copy replaces the chat.
        expect(texts(chat.findChat(ref))).toEqual(["A", "B", "C"]);
        expect((chat.findChat(ref) as any).note).toBe("remote");
        expect(chat.chatDiscardsSince(0)).toEqual(["c/k"]);
        expectNoChatWork(chat);
    });
});

describe("new characters", () => {
    it("normalizeNewCharacter gives a new character's chats and messages ids (a default chat when it has none) without queuing anything; adoptCharacter queues the creates once", async () => {
        const { server, chat, records, characterStore, selection } = await boot();
        // The list changes only through its operations: the raw insertion `addCharacter` makes, here
        // without the normalization this case calls by hand. The record holds no chats: they are
        // installed in the chat module first (`installCharacterChats`, as `addCharacter` does).
        for (const character of [
            {
                chaId: "n",
                name: "N",
                chats: [
                    {
                        message: [m(undefined, "hello"), m("dup", "one", "char"), m("dup", "two")],
                        note: "",
                        name: "Chat 1",
                        localLore: [],
                    },
                    { id: "same", message: [], note: "", name: "Second", localLore: [] },
                    { id: "same", message: [], note: "", name: "Third", localLore: [] },
                ],
            },
            { chaId: "e", name: "E", chats: [] },
        ]) {
            chat.installCharacterChats(
                character.chaId,
                character.chats as any,
                character as { firstMsgIndex?: unknown },
            );
            records.insertCharacterRecords([character]);
        }
        chat.normalizeNewCharacter("n");
        chat.normalizeNewCharacter("e");
        const n = characterStore.characterList()[1] as any;
        const e = characterStore.characterList()[2] as any;
        expect(n.chats.map((entry: any) => typeof entry.id)).toEqual(["string", "string", "string"]);
        expect(new Set(n.chats.map((entry: any) => entry.id)).size).toBe(3);
        expect(n.chats[1].id).toBe("same");
        expect(n.chats[0].message.map((message: any) => typeof message.chatId)).toEqual(["string", "string", "string"]);
        expect(new Set(n.chats[0].message.map((message: any) => message.chatId)).size).toBe(3);
        expect(n.chats[0].message[1].chatId).toBe("dup");
        expect(n.chatPage).toBe(0);
        expect(e.chats).toEqual([
            { id: expect.any(String), message: [], note: "", name: "Chat 1", localLore: [], fmIndex: -1 },
        ]);
        expect(e.chatPage).toBe(0);
        selection.selectCharacter("c");
        expect(chat.currentChatRef()).toEqual({ chaId: "c", chatId: "k" });
        selection.selectCharacter("e");
        expect(chat.currentChatRef()).toEqual({ chaId: "e", chatId: e.chats[0].id });
        // Nothing is queued: the creates travel with the character's own create in the save loop.
        expectNoChatWork(chat);
        expect(chat.takeChatWork(new Set(["n", "e"])).groups).toEqual([]);

        chat.adoptCharacter("n");
        chat.adoptCharacter("n");
        chat.adoptCharacter("e");
        const characters = server.kind("characters");
        server.store.applyChanges({
            ops: [
                { kind: characters, id: "n", baseRevision: null, data: { chaId: "n", name: "N" } },
                { kind: characters, id: "e", baseRevision: null, data: { chaId: "e", name: "E" } },
            ],
        });
        const work = chat.takeChatWork(new Set(["n", "e"]));
        expect(work.groups.map((group) => [group.characterId, group.ops.map((op) => op.op)])).toEqual([
            ["e", ["create"]],
            ["n", ["create"]],
            ["n", ["create"]],
            ["n", ["create"]],
        ]);
        const result = server.store.applyChanges({
            chats: work.groups.map(({ characterId, chatId, baseRevision, ops }) => ({
                characterId,
                chatId,
                baseRevision,
                ops,
            })),
        });
        chat.ackChatWork(work, result.chats, result.chatOrders);
        expect(server.order("n")!.ids).toEqual(n.chats.map((entry: any) => entry.id));
        expect(server.texts("n", n.chats[0].id)).toEqual(["hello", "one", "two"]);
        expect(server.order("e")!.ids).toEqual([e.chats[0].id]);
        expectNoChatWork(chat);
        // A second adoption of a character the server knows queues nothing.
        chat.adoptCharacter("n");
        expect(chat.takeChatWork(new Set()).groups).toEqual([]);
    });

    it("hydrates windowed chats in parallel during loadChats and returns empty if the character resets mid-hydration", async () => {
        const { chat, server, commit } = await boot();
        chat.createChat("c", {
            id: "w1",
            name: "W1",
            note: "",
            localLore: [],
            memos: { m1: { text: "memo-1", createdAt: 1, updatedAt: 1 } },
            message: [m("w1-a", "one")],
        });
        chat.createChat("c", {
            id: "w2",
            name: "W2",
            note: "",
            localLore: [],
            memos: { m2: { text: "memo-2", createdAt: 1, updatedAt: 1 } },
            message: [m("w2-a", "two")],
        });
        commit();
        assembleSummaries(chat, server);

        await chat.ensureChatWindowLoaded({ chaId: "c", chatId: "w1" });
        await chat.ensureChatWindowLoaded({ chaId: "c", chatId: "w2" });
        await chat.ensureFullChatLoaded({ chaId: "c", chatId: "k" });
        expect(chat.chatWindow({ chaId: "c", chatId: "w1" })?.omittedMeta).toContain("memos");
        expect(chat.chatWindow({ chaId: "c", chatId: "w2" })?.omittedMeta).toContain("memos");

        const releases: (() => void)[] = [];
        const originalFetch = server.fetch;
        const requestedChatIds: string[] = [];
        const spy = vi.spyOn(server, "fetch").mockImplementation(async (url, init) => {
            const parsed = init?.body
                ? (JSON.parse(init.body as string) as { chats?: { id: string }[]; chatRows?: { id: string }[] })
                : {};
            const entries = [...(parsed.chats ?? []), ...(parsed.chatRows ?? [])];
            if (entries.length) {
                for (const entry of entries) requestedChatIds.push(entry.id);
                await new Promise<void>((resolve) => releases.push(resolve));
            }
            return originalFetch(url, init);
        });

        const loadingAll = chat.loadChats("c");
        await vi.waitFor(() => expect(releases).toHaveLength(2));
        expect(requestedChatIds.sort()).toEqual(["w1", "w2"]);
        for (const release of releases.splice(0)) release();

        const loaded = await loadingAll;
        expect(loaded.map((entry) => entry.id)).toEqual(["k", "w1", "w2"]);
        expect(chat.chatsLoaded("c")).toBe(true);

        // Reset mid-hydration resolves cleanly to [].
        assembleSummaries(chat, server);
        await chat.ensureChatWindowLoaded({ chaId: "c", chatId: "w1" });
        const loadingBeforeReset = chat.loadChats("c");
        await vi.waitFor(() => expect(releases).toHaveLength(1));
        chat.forgetCharacterChats("c");
        for (const release of releases.splice(0)) release();
        expect(await loadingBeforeReset).toEqual([]);
        spy.mockRestore();
    });
});
