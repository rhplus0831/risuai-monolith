import { expectNoChatWork } from "./expectNoChatWork";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { flushSync, tick } from "svelte";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../../shared/chats.ts";
import type { Chat, ChatLoreOverride, loreBook } from "../../../../shared/database.ts";
import type { DraftEntry } from "../draftJournal";
import { createFakeLockManager } from "./fakeLockManager";
import { advanceUntil, settleFlush } from "./flushRetry";
import { m, recoverOldDelete, refJ, refK, SAVE_DEBOUNCE_MS } from "./mutationStoresHarness";
import { setupResourceSyncChatsTests, warnsOnUnload, type ChatModule, type Sync } from "./resourceSyncChatsHarness";
import type { StoreBackedServer } from "./storeBackedServer";

// Refused chat writes and concurrent changes to chat membership or order against the real server store.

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

describe("one chat's trouble does not block the rest", () => {
    it("reports every still-refused chat on a later flush without repeating its discard", async () => {
        const { fake, sync, chat, settings } = await boot();
        chat.setMessageText(refK, "a", "draft kept in this tab");
        chat.setChatMeta(refK, { fmIndex: "invalid" as any });
        chat.setChatMeta(refJ, { fmIndex: "also invalid" as any });
        await sync.flushResources();
        expect(alerts.error).toHaveBeenCalledTimes(2);
        // The alert boundary settles immediately in this harness. Start a new discard window.
        await tick();
        alerts.error.mockClear();

        settings.ui.theme = "healthy edit after the refusal";
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(result.refused.sort()).toEqual(["chats/c/j", "chats/c/k"]);
        expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "healthy edit after the refusal" });
        expect(chat.findChat(refK)!.message[0].data).toBe("draft kept in this tab");
        expect(fake.chat("c", "k")!.data.message[0].data).toBe("A");
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("packs a settings edit and a chat edit together again once an isolated HTML 413 quarantined the refused unit", async () => {
        const { fake, sync, chat, settings } = await boot();
        // A proxy in front of the server refuses large bodies with HTML: the refusal names no unit.
        const pass = fake.fetch.bind(fake);
        const sent: { ops: unknown[]; chats: unknown[] }[] = [];
        vi.spyOn(fake, "fetch").mockImplementation(async (path: string, init?: RequestInit) => {
            if (path === "/api/resources/batch") {
                const body = String(init!.body);
                sent.push(JSON.parse(body));
                if (new TextEncoder().encode(body).byteLength > 1024) {
                    return new Response("<html>Request too large</html>", { status: 413 });
                }
            }
            return pass(path, init);
        });
        settings.ui.theme = "z".repeat(4096);
        chat.setChatMeta(refJ, { note: "fits" });
        await vi.advanceTimersByTimeAsync(3000);
        expect(sync.refusedItems()).toEqual([expect.objectContaining({ resourceKind: "ui" })]);
        expect(fake.chat("c", "j")!.data.note).toBe("fits");

        settings.ui.theme = "small again";
        chat.setChatMeta(refJ, { note: "small again" });
        const before = sent.length;
        await vi.advanceTimersByTimeAsync(3000);
        expect(sync.refusedItems()).toEqual([]);
        expect(sent.slice(before)).toMatchObject([{ ops: [{ kind: "ui" }], chats: [{ chatId: "j" }] }]);
        expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "small again" });
        expect(fake.chat("c", "j")!.data.note).toBe("small again");
    });

    it("resolves later flushes with a refused order and keeps its intent for retry or changed ids", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        chat.createChat("c", { id: "n", name: "N", message: [] } as any);
        await sync.flushResources();
        const refuseOrder = async (ids: string[]) => {
            fake.failNext = {
                status: 413,
                body: { error: "order too large" },
                times: 1,
                match: (path) => path === "/api/resources/batch",
            };
            chat.reorderChats("c", ids);
            await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
            expect(sync.refusedItems()).toEqual([
                expect.objectContaining({ kind: "order", chaId: "c", reason: "order too large" }),
            ]);
        };

        await refuseOrder(["j", "k", "n"]);
        const batches = fake.batchCount();
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: ["chats/c"] });
        expect(fake.batchCount()).toBe(batches);
        expect(mirrorIds()).toEqual(["j", "k", "n"]);
        expect(fake.order("c")!.ids).toEqual(["k", "j", "n"]);
        expect(warnsOnUnload()).toBe(true);

        sync.retryRefused(sync.refusedItems()[0].key);
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
        expect(fake.order("c")!.ids).toEqual(["j", "k", "n"]);
        expect(sync.refusedItems()).toEqual([]);

        await refuseOrder(["k", "j", "n"]);
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: ["chats/c"] });
        chat.reorderChats("c", ["n", "k", "j"]);
        await expect(sync.flushResources()).resolves.toEqual({ discarded: [], refused: [] });
        expect(fake.order("c")!.ids).toEqual(["n", "k", "j"]);
        expect(sync.refusedItems()).toEqual([]);
        expect(warnsOnUnload()).toBe(false);
    });

    it("quarantines a chat whose data the server refuses and keeps saving the others and the ui section", async () => {
        // The per-chat quarantine relies on the server naming the group (`chats[i]...`) in every
        // validation error of a chat group, including one found while applying the group (a `meta`
        // patch whose merged result the normalizer refuses).
        const { fake, sync, chat, settings } = await boot();
        expect(warnsOnUnload()).toBe(false);
        chat.setMessageText(refK, "a", "refused draft");
        chat.setChatMeta(refK, { fmIndex: "not a number" as any });
        chat.setChatMeta(refJ, { note: "fine" });
        settings.ui.theme = "section edit";
        const result = await sync.flushResources();
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.error.mock.calls[0][0]).toMatch(/chat k could not be saved: chats\[0\]\.ops\[/);
        expect((fake.chat("c", "j")!.data as any).note).toBe("fine");
        expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "section edit" });
        // The refused value did not land: the chat keeps the server's default (-1).
        expect((fake.chat("c", "k")!.data as any).fmIndex).toBe(-1);
        expectNoChatWork(chat);
        chat.setChatMeta(refJ, { note: "still saving" });
        await sync.flushResources();
        expect((fake.chat("c", "j")!.data as any).note).toBe("still saving");
        expect(warnsOnUnload()).toBe(true);
        expect(chat.findChat(refK)!.message[0].data).toBe("refused draft");
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({
                kind: "chat",
                key: expect.any(String),
                chaId: "c",
                chatId: "k",
                reason: expect.stringMatching(/chats\[0\]\.ops\[/),
            }),
        ]);
        const batches = fake.batchCount();
        await vi.advanceTimersByTimeAsync(30_000);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(batches);
        expect(warnsOnUnload()).toBe(true);

        // Discard reads the server's current copy, including changes made after the refusal.
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [
                    { op: "setText", id: "a", text: "server copy" },
                    { op: "meta", set: { note: "remote note" } },
                ],
            },
        ]);
        const serverCopy = JSON.parse(JSON.stringify(fake.chat("c", "k")!.data));
        await sync.discardRefused(sync.refusedItems()[0].key);
        expect(chat.findChat(refK)).toEqual(serverCopy);
        expect(sync.refusedItems()).toEqual([]);
        expect(warnsOnUnload()).toBe(false);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(batches);
    });

    it("resends the whole refused chat on its held revision after an edit and warns until acceptance", async () => {
        const { fake, sync, chat } = await boot();
        const saved = JSON.parse(JSON.stringify(fake.chat("c", "k")!.data));
        const heldRevision = fake.chat("c", "k")!.revision;
        expect(warnsOnUnload()).toBe(false);
        fake.failNext = {
            status: 413,
            body: { error: "chat too large" },
            times: 1,
            match: (path) => path === "/api/resources/batch",
        };
        chat.setChatMeta(refK, { note: "unsaved note" });
        chat.setMessageText(refK, "a", "unsaved text");
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(warnsOnUnload()).toBe(true);
        expect(sync.refusedItems()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(30_000);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(1);

        chat.appendMessage(refK, m("d", "explicit edit"));
        const expectedChat = {
            ...saved,
            note: "unsaved note",
            message: [
                { ...saved.message[0], data: "unsaved text" },
                ...saved.message.slice(1),
                m("d", "explicit edit"),
            ],
        };
        fake.holdNextBatchResponse = true;
        const flush = sync.flushResources();
        await vi.waitFor(() => expect(fake.releaseBatchResponse).not.toBeNull());
        expect(fake.batchCount()).toBe(2);
        expect(fake.batchBodies()[1].chats).toEqual([
            expect.objectContaining({
                characterId: "c",
                chatId: "k",
                baseRevision: heldRevision,
                ops: [{ op: "replace", chat: expectedChat }],
            }),
        ]);
        expect(warnsOnUnload()).toBe(true);
        fake.releaseBatchResponse!();
        expect(await flush).toEqual({ discarded: [], refused: [] });
        expect(fake.chat("c", "k")!.data).toEqual(expectedChat);
        expect(sync.refusedItems()).toEqual([]);
        expect(warnsOnUnload()).toBe(false);
    });

    it("quarantines a refused chat again after an edit or explicit retry, alerts only once, and sends nothing automatically", async () => {
        const { fake, sync, chat } = await boot();
        chat.setChatMeta(refK, { fmIndex: "not a number" as any });
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        const key = sync.refusedItems()[0].key;
        chat.setMessageText(refK, "a", "still refused");
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(fake.batchCount()).toBe(2);
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({ kind: "chat", key, reason: expect.any(String) }),
        ]);
        expect(warnsOnUnload()).toBe(true);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(30_000);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(2);

        sync.retryRefused(key);
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: ["chats/c/k"] });
        expect(fake.batchCount()).toBe(3);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({ kind: "chat", key, reason: expect.any(String) }),
        ]);
        await vi.advanceTimersByTimeAsync(30_000);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(3);
        expect(warnsOnUnload()).toBe(true);
        await sync.discardRefused(key);
        expect(warnsOnUnload()).toBe(false);
    });

    it("protects a refused chat order until an explicit retry saves it or discard restores the server order", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        const refuseOrder = () => {
            fake.failNext = {
                status: 413,
                body: { error: "order too large" },
                times: 1,
                match: (path) => path === "/api/resources/batch",
            };
        };
        expect(warnsOnUnload()).toBe(false);
        refuseOrder();
        chat.reorderChats("c", ["j", "k"]);
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(sync.refusedItems()).toEqual([
            expect.objectContaining({ kind: "order", key: expect.any(String), chaId: "c", reason: "order too large" }),
        ]);
        expect(warnsOnUnload()).toBe(true);
        expect(fake.order("c")!.ids).toEqual(["k", "j"]);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(fake.batchCount()).toBe(1);
        sync.retryRefused(sync.refusedItems()[0].key);
        expect(warnsOnUnload()).toBe(true);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(2);
        expect(fake.order("c")!.ids).toEqual(["j", "k"]);
        expect(sync.refusedItems()).toEqual([]);
        expect(warnsOnUnload()).toBe(false);

        refuseOrder();
        chat.reorderChats("c", ["k", "j"]);
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(warnsOnUnload()).toBe(true);
        expect(sync.refusedItems()).toHaveLength(1);
        await sync.discardRefused(sync.refusedItems()[0].key);
        expect(mirrorIds()).toEqual(["j", "k"]);
        expect(sync.refusedItems()).toEqual([]);
        expect(warnsOnUnload()).toBe(false);
        await sync.flushResources();
        expect(fake.batchCount()).toBe(3);
    });

    it("defers the conflict of a chat a server job streams into, saves the rest on its own, and reloads the chat once the job ends", async () => {
        const { fake, sync, chat, settings } = await boot();
        chat.applyServerGeneration(refK, { jobId: "J", messageId: "a", generationId: "g", text: "streamed", seq: 0 });
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "meta", set: { note: "remote" } }],
            },
        ]);
        chat.removeMessages(refK, ["b", "c"]);
        chat.setChatMeta(refJ, { note: "j saved" });
        settings.ui.theme = "section saved";
        await expect(sync.flushResources()).rejects.toThrow(/still being generated/);
        // The rest goes out on its own in the next cycle, the save debounce after the refusal.
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
        expect(fake.record("ui", "main")!.data).toMatchObject({ theme: "section saved" });
        expect((fake.chat("c", "j")!.data as any).note).toBe("j saved");
        expect(chat.findChat(refK)!.message.map((message) => message.data)).toEqual(["streamed"]);
        expect(chat.isMessageLocked(refK, "a")).toBe(true);

        chat.endServerJob("J");
        expect(chat.isMessageLocked(refK, "a")).toBe(false);
        const result = await sync.flushResources();
        // The bulk removal is discarded with the reload; the server's copy replaces the chat.
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(chat.findChat(refK)!.message.map((message) => message.data)).toEqual(["A", "B", "C"]);
        expect((chat.findChat(refK) as any).note).toBe("remote");
        expect(alerts.normal).toHaveBeenCalledWith("Not saved in K:\n- Message deletion");
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C"]);
        expectNoChatWork(chat);
    });

    it("re-bases a chat acknowledged on an older revision once it is idle, so a later revision-bound op does not conflict", async () => {
        const { fake, sync, chat } = await boot();
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "setText", id: "b", text: "remote" }],
            },
        ]);
        chat.setChatMeta(refK, { note: "mine" });
        const stale = await sync.flushResources();
        expect(stale.discarded).toEqual([]);
        await vi.waitFor(() => expect(chat.findChat(refK)!.message[1].data).toBe("remote"), { timeout: 5000 });
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect((chat.findChat(refK) as any).note).toBe("mine");
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");

        chat.removeMessages(refK, ["b", "c"]);
        const bulk = await sync.flushResources();
        expect(bulk.discarded).toEqual([]);
        expect(fake.texts("c", "k")).toEqual(["A"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("keeps another tab's text when this tab toggles Disable on an older base, and keeps its variables when this tab merges one: the idle refresh then converges the mirror", async () => {
        const { fake, sync, chat } = await boot();
        chat.setChatMeta(refK, { scriptstate: { $c: "3" } });
        await sync.flushResources();
        // The other tab: a text edit of `a` and a variable, landed; this tab has not read them (its
        // feed is not delivered here), so its base is older when its own writes go out.
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [
                    { op: "setText", id: "a", text: "A by the other tab" },
                    { op: "meta", merge: { scriptstate: { $a: "1" } } },
                ],
            },
        ]);
        expect(chat.findChat(refK)!.message[0].data).toBe("A");
        chat.patchMessage(refK, "a", { disabled: true });
        chat.mergeChatMeta(refK, "scriptstate", { $b: "2" }, ["$c"]);
        const stale = await sync.flushResources();
        expect(stale.discarded).toEqual([]);
        const group = fake.batchBodies().at(-1).chats[0];
        expect(group.ops).toEqual([
            { op: "patchMessage", id: "a", set: { disabled: true } },
            { op: "meta", merge: { scriptstate: { $b: "2" } }, mergeUnset: { scriptstate: ["$c"] } },
        ]);
        // The server holds both tabs' changes.
        expect(fake.chat("c", "k")!.data.message[0]).toEqual({
            ...m("a", "A by the other tab", "char"),
            disabled: true,
        });
        expect((fake.chat("c", "k")!.data as any).scriptstate).toEqual({ $a: "1", $b: "2" });
        // Acknowledged as stale: the idle refresh reads the chat whole, and the mirror converges.
        await vi.waitFor(() => expect(chat.findChat(refK)!.message[0].data).toBe("A by the other tab"), {
            timeout: 5000,
        });
        expect(chat.findChat(refK)!.message[0]).toEqual({ ...m("a", "A by the other tab", "char"), disabled: true });
        expect((chat.findChat(refK) as any).scriptstate).toEqual({ $a: "1", $b: "2" });
        expect(chat.idleChatRefreshes()).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("removes a character another tab deleted, with its chats, and moves the selection home", async () => {
        const { fake, sync, chat, characters, selection } = await boot();
        fake.store.delete(fake.kind("characters"), "c", fake.record("characters", "c")!.revision);
        selection.selectCharacter("c");
        await tick();
        chat.setChatMeta(refK, { note: "edit on a deleted character's chat" });
        const scope = sync.beginMutationScope();
        // The flush settles the captured edit (discarded by its conflict); the character itself goes
        // with the background list read that follows.
        await sync.flushResources();
        await vi.advanceTimersByTimeAsync(1000);
        const result = await sync.flushResources({ scope });
        expect(result.discarded.sort()).toEqual(["characters/c", "chats/c/k"]);
        expect(characters()).toEqual([]);
        expect(selection.selectedIndex()).toBe(-1);
        expectNoChatWork(chat);
        const before = fake.batchCount();
        await sync.flushResources();
        expect(fake.batchCount()).toBe(before);
    });

    it.each(["the character order", "the usage counts", "a setting"] as const)(
        "saves a new character with its chat although another device was first with %s of the same save",
        (theirs) =>
            withRecoveredChanges(async ({ fake, sync, chat, characters, settings, drafts }) => {
                (await import("../../bootstrap")).watchRemoteRecords();
                const { addCharacter } = await import("../characterStore.svelte");
                const { incrementStatic } = await import("../collectionStore.svelte");
                const theirOrder = theirs === "the character order";
                if (theirOrder) {
                    fake.set("characters", "theirs", { chaId: "theirs", name: "Theirs" });
                    fake.set("characterOrder", "main", ["c", "theirs"]);
                } else if (theirs === "the usage counts") {
                    fake.set("statics", "main", { imports: 0, messages: 1 });
                    incrementStatic("imports");
                } else {
                    fake.set("ui", "main", { ...(fake.record("ui", "main")!.data as object), customCSS: "theirs" });
                    settings.ui.theme = "mine";
                }
                addCharacter({
                    chaId: "new",
                    name: "New",
                    chats: [{ id: "first", name: "First", message: [m("x", "Hello"), m("y", "Hi", "char")] }],
                });
                // Two orders do not merge: theirs is kept, which is reported, and the new character is appended.
                expect(await sync.flushResources()).toEqual({
                    discarded: theirOrder ? ["characterOrder/main"] : [],
                    refused: [],
                });
                const order = theirOrder ? ["c", "theirs", "new"] : ["c", "new"];
                await vi.waitFor(() => expect(settings.characterOrder).toEqual(order));
                await sync.flushResources();

                expect(fake.record("characters", "new")!.data).toMatchObject({ name: "New" });
                expect(fake.texts("new", "first")).toEqual(["Hello", "Hi"]);
                expect(fake.record("characterOrder", "main")!.data).toEqual(order);
                expect(characters().map(({ chaId }) => chaId)).toEqual(["c", "new"]);
                expect(chat.findChat({ chaId: "new", chatId: "first" })!.message).toHaveLength(2);
                const filed = await drafts();
                expect(filed.map(({ target }) => target)).toEqual(theirOrder ? ["characterOrder\0main"] : []);
                expect(alerts.error).not.toHaveBeenCalled();
                expect(alerts.normal).not.toHaveBeenCalled();
                for (const draft of filed) expect(await noticed(draft)).toBeNull();
            }),
    );

    it.each([true, false])(
        "removes a new chat with its character another device deleted, and says where to find it (recovered changes kept: %s)",
        async (kept) => {
            const create = async ({ fake, sync, chat, characters }: Awaited<ReturnType<typeof boot>>) => {
                fake.store.delete(fake.kind("characters"), "c", fake.record("characters", "c")!.revision);
                chat.createChat("c", { id: "new", name: "New", message: [m("x", "Hello")] } as any);
                await sync.flushResources();
                await vi.waitFor(() => expect(characters()).toEqual([]));
                expect(sync.refusedItems()).toEqual([]);
            };
            if (kept) {
                await withRecoveredChanges(async (tab) => {
                    await create(tab);
                    expect((await tab.drafts()).map(({ target }) => target)).toEqual(["c\0new"]);
                });
            } else await create(await boot());
            expect(alerts.error.mock.calls).toEqual([
                [kept ? "The character is gone. See Recovered changes" : "The character is gone."],
            ]);
        },
    );

    it("learns about chats another tab created when its own create is acknowledged, and keeps saving", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "r",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "r", name: "R", message: [] } as any }],
            },
        ]);
        chat.createChat("c", { id: "local", name: "L", message: [] } as any);
        await sync.flushResources();
        chat.reorderChats("c", ["local", "k", "j"]);
        chat.setChatMeta(refJ, { note: "must save" });
        const result = await sync.flushResources();
        expect(result.discarded).toEqual([]);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(mirrorIds()).toEqual(fake.order("c")!.ids);
        expect(mirrorIds()).toContain("r");
        expect((fake.chat("c", "j")!.data as any).note).toBe("must save");
        // The refresh after the acknowledgement keeps the reorder queued after it (this client's order
        // first, the other tab's chat after), nothing is discarded, no notice.
        expect(fake.order("c")!.ids).toEqual(["local", "k", "j", "r"]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expectNoChatWork(chat);
    });

    it("discards and reports a reorder the acknowledgement's refresh cannot rebase (a kept chat with work is gone on the server), then that chat's work", async () => {
        const { fake, sync, chat, mirrorIds } = await boot();
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "r",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "r", name: "R", message: [] } as any }],
            },
        ]);
        chat.createChat("c", { id: "local", name: "L", message: [] } as any);
        await sync.flushResources();
        // Before the list is read again: another tab deletes `j`, this tab edits it and reorders.
        fake.deleteChatForever("c", "j");
        chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        chat.reorderChats("c", ["local", "k", "j"]);
        const result = await sync.flushResources();
        // The refresh keeps busy `j`, so the reorder could not be a permutation of the server's list:
        // it is discarded (`chats/c`) with the notice; `j`'s edit then conflicts and is discarded too.
        expect(result.discarded.sort()).toEqual(["chats/c", "chats/c/j"]);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(alerts.error).not.toHaveBeenCalled();
        // The reorder was never sent; the server's order stands.
        expect(fake.batchBodies().flatMap((batch) => batch.chatOrders ?? [])).toEqual([]);
        expect(fake.order("c")!.ids).toEqual(["k", "local", "r"]);
        expect(mirrorIds()).toEqual(["k", "local", "r"]);
        expectNoChatWork(chat);
    });

    async function loseReorderAnswer(
        { fake, sync, chat }: Awaited<ReturnType<typeof boot>>,
        stage: "before commit" | "after commit",
    ) {
        if (stage === "before commit") fake.holdNextBatch = true;
        else fake.holdNextBatchResponse = true;

        // The client loses the answer even though the original request still runs on the server.
        let rejectAnswer!: (error: Error) => void;
        const lostAnswer = new Promise<never>((_, reject) => {
            rejectAnswer = reject;
        });
        const fetch = fake.fetch.bind(fake);
        let original: Promise<Response> | undefined;
        const transport = vi.spyOn(fake, "fetch").mockImplementation((path, init) => {
            const response = fetch(path, init);
            if (path !== "/api/resources/batch" || original) return response;
            original = response;
            return Promise.race([response, lostAnswer]);
        });
        chat.reorderChats("c", ["j", "k"]);
        const flushing = sync.flushResources();
        const settled = vi.fn();
        flushing.then(settled, settled);
        await vi.advanceTimersByTimeAsync(0);
        const release = stage === "before commit" ? fake.releaseBatch : fake.releaseBatchResponse;
        expect(release).toBeTypeOf("function");
        rejectAnswer(new TypeError("reorder answer lost"));
        // The flush does not settle at the lost answer: it waits out its backoff before the resend.
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).not.toHaveBeenCalled();
        expect(fake.batchCount()).toBe(1);
        transport.mockRestore();
        return {
            flushing,
            deliver: async () => {
                release!();
                await original;
            },
        };
    }

    it.each([
        { stage: "after commit", membership: "unchanged membership" },
        { stage: "before commit", membership: "unchanged membership" },
        { stage: "after commit", membership: "sibling create" },
        { stage: "before commit", membership: "sibling create" },
    ] as const)("keeps the newer reorder after a lost answer ($stage, $membership)", async ({ stage, membership }) => {
        const h = await boot();
        const { fake, sync, chat } = h;
        const { flushing, deliver } = await loseReorderAnswer(h, stage);
        expect(fake.order("c")!.ids).toEqual(stage === "after commit" ? ["j", "k"] : ["k", "j"]);

        // The newer reorder comes while the flush waits out its backoff, before the resend.
        chat.reorderChats("c", ["k", "j"]);
        if (membership === "sibling create") {
            chat.createChat("c", { id: "n", name: "New", message: [], note: "", localLore: [] });
        }
        const { discarded, refused } = await (async () => {
            try {
                const retried = await settleFlush(flushing);
                const later = await sync.flushResources();
                return { discarded: [...retried.discarded, ...later.discarded], refused: later.refused };
            } finally {
                await deliver();
            }
        })();
        const result = { discarded, refused };
        const stored = fake.store.readRefs([], { chatCollections: ["c"] }).chatCollections[0];
        const order = stored.order!.ids;
        expect({ ...result, relativeOrder: order.filter((id) => id !== "n") }).toEqual({
            discarded: [],
            refused: [],
            relativeOrder: ["k", "j"],
        });
        const members = stored.chats.map((entry) => entry.id).sort();
        expect(members).toEqual(membership === "sibling create" ? ["j", "k", "n"] : ["j", "k"]);
        expect([...order].sort()).toEqual(members);
    });

    it.each(["different", "equal"])(
        "reports a lost reorder with no newer reorder only when the server order differs (%s)",
        async (serverOrder) => {
            const { fake, sync, chat, mirrorIds } = await boot();
            chat.reorderChats("c", ["j", "k"]);
            fake.dropNextBatchResponse = true;
            const flushing = sync.flushResources();
            // The answer is lost; another tab may reorder while the flush waits out its backoff.
            await vi.advanceTimersByTimeAsync(0);
            expect(fake.batchCount()).toBe(1);
            expect(fake.order("c")!.ids).toEqual(["j", "k"]);
            if (serverOrder === "different") {
                fake.store.applyChanges({
                    chatOrders: [
                        {
                            characterId: "c",
                            baseRevision: fake.order("c")!.revision,
                            ids: ["k", "j"],
                        },
                    ],
                });
            }
            // The resend conflicts in both cases. The authoritative read decides whether
            // the sent order survived, rather than treating every refusal as an acknowledgement.
            expect(await settleFlush(flushing)).toEqual({
                discarded: serverOrder === "different" ? ["chats/c"] : [],
                refused: [],
            });
            const expectedOrder = serverOrder === "different" ? ["k", "j"] : ["j", "k"];
            expect(fake.order("c")!.ids).toEqual(expectedOrder);
            expect(mirrorIds()).toEqual(expectedOrder);
            if (serverOrder === "different") expect(alerts.normal).toHaveBeenCalledWith("reloaded");
            else expect(alerts.normal).not.toHaveBeenCalled();
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        },
    );

    it.each(["create", "delete"])(
        "replays a lost %s first: a create's replay refreshes the order before the queued reorder is sent; a delete's (journaled by an earlier build) is refused and the reorder discarded",
        async (membership) => {
            const { fake, sync, chat, mirrorIds } = await boot((server) => {
                if (membership === "delete")
                    server.chatBatch([
                        {
                            characterId: "c",
                            chatId: "n",
                            baseRevision: null,
                            ops: [{ op: "create", chat: { id: "n", name: "N", message: [] } as any }],
                        },
                    ]);
            });
            if (membership === "create") chat.createChat("c", { id: "n", name: "N", message: [] } as any);
            else recoverOldDelete(chat, { chaId: "c", chatId: "n" });
            // A delete op is never applied (the server answers it `useTrash`): its lost answer is a
            // request that failed in transit.
            if (membership === "create") fake.dropNextBatchResponse = true;
            else fake.failNext = { status: 0, times: 1, match: (path) => path === "/api/resources/batch" };
            const flushing = sync.flushResources();
            // The reorder is queued while the flush waits out its backoff.
            await vi.advanceTimersByTimeAsync(0);
            expect(fake.batchCount()).toBe(1);
            const lost = fake.batchBodies()[0].chats[0];
            const freshOrderRevision = fake.order("c")!.revision;
            const desired = membership === "create" ? ["n", "j", "k"] : ["j", "k"];
            // The reorder comes after the flush began: its discard is reported within this scope.
            const scope = sync.beginMutationScope();
            chat.reorderChats("c", desired);
            fake.requests.length = 0;

            if (membership === "delete") {
                // The replay keeps its id and retry flag; the server refuses it (`useTrash`) and keeps
                // `n`, which comes back, and the reorder queued without it is discarded.
                expect((await settleFlush(flushing)).discarded).toContain("chats/c/n");
                expect(await sync.flushResources({ scope })).toEqual({
                    discarded: ["chats/c/n", "chats/c"],
                    refused: [],
                });
                expect(fake.batchBodies()).toEqual([
                    expect.objectContaining({ chats: [{ ...lost, retry: true }], chatOrders: [] }),
                ]);
                expect(fake.order("c")!.revision).toBe(freshOrderRevision);
                expect(fake.order("c")!.ids).toEqual(["k", "j", "n"]);
                expect(mirrorIds()).toEqual(["k", "j", "n"]);
                expect(alerts.normal).toHaveBeenCalledWith("reloaded");
                expect(alerts.error).not.toHaveBeenCalled();
                expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
                expect(fake.batchCount()).toBe(1);
                return;
            }
            expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            const [replay, reordered] = fake.batchBodies();
            expect(replay.chats).toEqual([{ ...lost, retry: true }]);
            expect(replay.chatOrders ?? []).toEqual([]);
            expect(reordered.chatOrders).toEqual([
                { characterId: "c", baseRevision: freshOrderRevision, ids: desired },
            ]);
            const readIndex = fake.requests.findIndex((request) => request.body?.chatSummaryCollections?.includes("c"));
            const reorderIndex = fake.requests.findIndex((request) => request.body?.chatOrders?.length);
            expect(readIndex).toBeGreaterThan(0);
            expect(reorderIndex).toBeGreaterThan(readIndex);
            expect(fake.order("c")!.ids).toEqual(desired);
            expect(mirrorIds()).toEqual(desired);
            expect(alerts.normal).not.toHaveBeenCalled();
            expect(alerts.error).not.toHaveBeenCalled();
        },
    );

    it("reports the unsent work and the queued reorder of a character another tab deleted (the live update), with the notice", async () => {
        const { fake, sync, chat, characters } = await boot();
        const scope = sync.beginMutationScope();
        chat.appendMessage(refK, m("z", "unsent"));
        chat.reorderChats("c", ["j", "k"]);
        fake.store.delete(fake.kind("characters"), "c", fake.record("characters", "c")!.revision);
        sync.noteRemoteChanges({
            resources: [{ kind: "characters", id: "c", revision: null }],
            chats: [],
            chatOrders: [],
        });
        await vi.advanceTimersByTimeAsync(700);
        const result = await sync.flushResources({ scope });
        expect(result.discarded.sort()).toEqual(["chats/c", "chats/c/k"]);
        expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["reloaded"]);
        expect(characters()).toEqual([]);
        expectNoChatWork(chat);
    });

    it("settles a queued chat delete (journaled by an earlier build) that another tab's deletion of the character fulfils, without a report or notice", async () => {
        const { fake, sync, chat, characters } = await boot();
        const scope = sync.beginMutationScope();
        recoverOldDelete(chat, refJ);
        fake.store.delete(fake.kind("characters"), "c", fake.record("characters", "c")!.revision);
        sync.noteRemoteChanges({
            resources: [{ kind: "characters", id: "c", revision: null }],
            chats: [],
            chatOrders: [],
        });
        await vi.advanceTimersByTimeAsync(700);
        const result = await sync.flushResources({ scope });
        expect(result.discarded).toEqual([]);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expect(characters()).toEqual([]);
        expectNoChatWork(chat);
    });

    it("shows one reload notice when the recovery's chat-list read fails after its discards, and none more on the loss-free retry", async () => {
        const { fake, sync, chat, settings, mirrorIds } = await boot();
        const scope = sync.beginMutationScope();
        settings.ui.theme = "mine";
        fake.set("ui", "main", { ...(fake.record("ui", "main")!.data as object), theme: "theirs" });
        fake.deleteChatForever("c", "j");
        chat.setChatMeta(refJ, { note: "edit of a chat gone on the server" });
        // The conflict read succeeds; the chat-list read after the discards fails.
        let reads = 0;
        fake.failNext = { status: 500, times: 1, match: (path) => path === "/api/resources/read" && ++reads === 2 };
        // Both captured edits were discarded by the conflict, so the flush resolves; the failed list
        // read is the background queue's, retried after its backoff.
        await expect(sync.flushResources()).resolves.toEqual({ discarded: ["ui/main", "chats/c/j"], refused: [] });
        await vi.advanceTimersByTimeAsync(0);
        expect(reads).toBe(2);
        expect(alerts.normal.mock.calls.map(([value]) => value)).toEqual(["reloaded"]);
        expect(settings.ui.theme).toBe("theirs");
        await vi.advanceTimersByTimeAsync(2500);
        const result = await sync.flushResources({ scope });
        expect(result.discarded.sort()).toEqual(["chats/c/j", "ui/main"]);
        expect(alerts.normal).toHaveBeenCalledTimes(1);
        expect(mirrorIds()).toEqual(["k"]);
        expectNoChatWork(chat);
    });
});

const stored = (fake: StoreBackedServer) => fake.chat("c", "k")!.data as unknown as Chat;
/** What another device saves in chat `k`; this tab has not received it. */
const saveElsewhere = (fake: StoreBackedServer, set: Partial<Chat>) =>
    fake.chatBatch([
        { characterId: "c", chatId: "k", baseRevision: fake.chat("c", "k")!.revision, ops: [{ op: "meta", set }] },
    ]);

/** What the notice with Review names of the refused change in `draft`; null for other data than a chat. */
async function noticed({ id }: DraftEntry) {
    // Nothing is told in a second notice.
    expect(alerts.normal).not.toHaveBeenCalled();
    return (await import("../../alert")).refusedDrafts.get(id);
}

/** Runs a test in a browser that files refused changes, which `drafts` lists. */
async function withRecoveredChanges(
    run: (tab: Awaited<ReturnType<typeof boot>> & { drafts: () => Promise<DraftEntry[]> }) => Promise<void>,
    prepare?: (fake: StoreBackedServer) => void,
) {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
    const tab = await boot(prepare);
    const journal = (await import("../draftJournal")).pageDraftJournal();
    expect(await journal.start()).toBe(true);
    const drafts = async () => {
        // A read waits for the write before it, so the draft's own write starts on the timer below.
        await journal.listDrafts();
        await vi.advanceTimersByTimeAsync(500);
        return journal.listDrafts();
    };
    try {
        await run({ ...tab, drafts });
    } finally {
        tab.sync.stopResourceSync();
        await journal.close();
    }
}

describe("chat text of a tab that is behind another device", () => {
    it.each(["note", "name"] as const)(
        "keeps the %s the other device saved and puts the one typed here under Recovered changes",
        (field) =>
            withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
                saveElsewhere(fake, { [field]: "Theirs" });
                for (const text of ["M", "Mi", "Mine"]) chat.setChatMeta(refK, { [field]: text });
                chat.setMessageText(refK, "b", "Sent along");
                const result = await sync.flushResources();
                expect(stored(fake)[field]).toBe("Theirs");
                expect(result).toEqual({ discarded: ["chats/c/k"], refused: [] });
                expect(chat.findChat(refK)![field]).toBe("Theirs");
                const ops = [
                    { op: "meta", set: { [field]: "Mine" } },
                    { op: "setText", id: "b", text: "Sent along" },
                ];
                expect(await drafts()).toMatchObject([{ target: "c\0k", layers: { resend: { value: { ops } } } }]);

                // The next edit starts from the text this tab shows now.
                chat.setChatMeta(refK, { [field]: "Theirs and mine" });
                expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
                expect(stored(fake)[field]).toBe("Theirs and mine");
            }),
    );

    it("saves a change both devices made, and the message sent beside it, without a word", () =>
        withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
            saveElsewhere(fake, { note: "Ours" });
            chat.setChatMeta(refK, { note: "Ours" });
            chat.appendMessage(refK, m("n", "Sent along"));
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(stored(fake).note).toBe("Ours");
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "Sent along"]);
            expect(alerts.normal).not.toHaveBeenCalled();
            expect(await drafts()).toEqual([]);
        }));

    it("keeps a memo the other device rewrote, and Apply then changes that memo alone", () => {
        const memo = (text: string) => ({ text, createdAt: 1, updatedAt: 1 });
        return withRecoveredChanges(
            async ({ fake, sync, chat, drafts }) => {
                const { saveChatMemo } = await import("../../chatMemos");
                saveElsewhere(fake, { memos: { plot: memo("Theirs"), cast: memo("Cast, theirs") } });
                expect(saveChatMemo(refK, "plot", "Mine", undefined, 2)).toEqual({ ok: true, id: "plot" });
                const result = await sync.flushResources();
                expect(stored(fake).memos).toEqual({ plot: memo("Theirs"), cast: memo("Cast, theirs") });
                expect(result.discarded).toEqual(["chats/c/k"]);
                expect(chat.findChat(refK)!.memos).toEqual(stored(fake).memos);

                const [draft, ...more] = await drafts();
                expect(more).toEqual([]);
                expect(await noticed(draft)).toEqual({ chat: "K", changes: ["Memos"] });
                const { applyRecoveryDraft, recoveryDraftReplacements } = await import("../journalRecovery");
                const { units, names } = await recoveryDraftReplacements(draft);
                expect(names).toEqual(["Memos: Theirs"]);
                await (await import("../recoveryDrafts.svelte")).recoveryDrafts.refresh();
                expect(await noticed(draft)).toBeDefined();
                expect(await applyRecoveryDraft(draft, units)).toEqual({ skipped: [] });
                expect(await noticed(draft)).toBeUndefined();
                const applied = { ...memo("Mine"), updatedAt: 2 };
                expect(stored(fake).memos).toEqual({ plot: applied, cast: memo("Cast, theirs") });
                expect(await drafts()).toEqual([]);
            },
            (fake) => saveElsewhere(fake, { memos: { plot: memo("Plot"), cast: memo("Cast") } }),
        );
    });

    it("keeps a reply rewritten elsewhere while its delete waited here, and Apply leaves the newer text", () =>
        withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
            fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: fake.chat("c", "k")!.revision,
                    ops: [{ op: "setText", id: "c", text: "Rerolled there" }],
                },
            ]);
            chat.removeMessages(refK, ["c"]);
            const result = await sync.flushResources();
            expect(fake.texts("c", "k")).toEqual(["A", "B", "Rerolled there"]);
            expect(result.discarded).toEqual(["chats/c/k"]);
            expect(chat.findChat(refK)!.message.map((message) => message.data)).toEqual(["A", "B", "Rerolled there"]);

            const [draft, ...more] = await drafts();
            expect(more).toEqual([]);
            expect(await noticed(draft)).toEqual({ chat: "K", changes: ["Message deletion"] });
            const { applyRecoveryDraft } = await import("../journalRecovery");
            expect(await applyRecoveryDraft(draft)).toEqual({ skipped: ["remove: c"] });
            expect(fake.texts("c", "k")).toEqual(["A", "B", "Rerolled there"]);
        }));

    it.each(["is held", "is lost", "never arrives"])(
        "saves every edit of a note when the first save %s while the person types on",
        async (outcome) => {
            const { fake, sync, chat } = await boot();
            if (outcome === "is held") fake.holdNextBatchResponse = true;
            if (outcome === "is lost") fake.dropNextBatchResponse = true;
            if (outcome === "never arrives")
                fake.failNext = { status: 0, times: 1, match: (path) => path === "/api/resources/batch" };
            chat.setChatMeta(refK, { note: "One" });
            const flushing = sync.flushResources();
            await advanceUntil(() => fake.batchCount() === 1);
            for (const note of ["One two", "One", "One two three"]) chat.setChatMeta(refK, { note });
            // A reply that ends meanwhile writes the same chat.
            fake.writeJobChatMeta("c", "k", { scriptstate: { $mood: "calm" } });
            fake.releaseBatchResponse?.();
            expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
            expect(await settleFlush(sync.flushResources())).toEqual({ discarded: [], refused: [] });
            expect(stored(fake)).toMatchObject({ note: "One two three", scriptstate: { $mood: "calm" } });
            expect(alerts.normal).not.toHaveBeenCalled();
        },
    );
});

describe("a text edit of a reply with rerolls", () => {
    const reroll = (index: number, data: string) => ({
        id: `reroll-${index}`,
        data,
        scriptstateAfter: { $mood: `${index}` },
    });
    // The first two hold the same text: only the id tells them apart.
    const rerolls = [reroll(0, "C"), reroll(1, "C"), reroll(2, "Third")];
    const write = (fake: StoreBackedServer, ...ops: ChatOp[]) =>
        fake.chatBatch([{ characterId: "c", chatId: "k", baseRevision: fake.chat("c", "k")!.revision, ops }]);
    const reply = (fake: StoreBackedServer) => stored(fake).message.find((message) => message.chatId === "c")!;
    /** Only a whole-chat write can store the copies of the variables that come with a reroll. */
    const open = (fake: StoreBackedServer) => {
        const checkpoint = { before: { $mood: "" }, after: { $mood: "0" } };
        const rows = { candidates: rerolls, selected: 0, scriptstateCheckpoint: checkpoint };
        const { message, ...chat } = stored(fake);
        const messages = message.map((row) => (row.chatId === "c" ? { ...row, ...rows } : row));
        write(fake, { op: "replace", chat: { ...chat, message: messages } });
    };
    const switchTo = (fake: StoreBackedServer, index: number): ChatOp => ({
        op: "selectCandidate",
        messageId: "c",
        candidateId: `reroll-${index}`,
        expect: { candidatesRevision: reply(fake).candidatesRevision! },
    });

    /** What an editor that opens on the reply now names when it saves. */
    const openEditor = async () => {
        const { openMessageEditorDraft } = await import("../messageEditorDrafts.svelte");
        return openMessageEditorDraft(refK, "c", "message", { text: "C", base: "C" }).textExpectation;
    };

    it.each(["in the same save", "while that is being saved", "in an editor that was opened before"])(
        "is saved when a new message is added below: %s",
        async (when) => {
            const { fake, sync, chat } = await boot(open);
            const editor = when === "in an editor that was opened before" ? await openEditor() : undefined;
            if (when === "while that is being saved") fake.holdNextBatchResponse = true;
            chat.appendMessage(refK, m("d", "Next"));
            const saving = when === "in the same save" ? undefined : sync.flushResources();
            if (saving) await advanceUntil(() => fake.batchCount() === 1);
            if (editor) await saving;
            chat.setMessageText(refK, "c", "C, edited", editor);
            fake.releaseBatchResponse?.();
            await saving;
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(fake.texts("c", "k")).toEqual(["A", "B", "C, edited", "Next"]);
            expect(reply(fake)).toMatchObject({
                selected: 0,
                candidates: rerolls.map(({ id, data }) => ({ id, data })),
            });
            expect(alerts.normal).not.toHaveBeenCalled();
        },
    );

    it.each([
        "another device rerolled it",
        "another device switched to another reroll",
        "another device dropped that reroll",
        "another device edited that reroll",
        "this tab shows another reroll since its editor opened",
    ])("waits under Recovered changes when %s", (change) =>
        withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
            let editor: Awaited<ReturnType<typeof openEditor>>;
            if (change.startsWith("this tab")) {
                editor = await openEditor();
                chat.selectCandidate(refK, "c", "reroll-1");
                await sync.flushResources();
            } else if (change.endsWith("rerolled it")) {
                const candidates = [...rerolls, reroll(3, "C")];
                write(fake, { op: "patchMessage", id: "c", set: { data: "C", candidates, selected: 3 } });
            } else if (change.endsWith("dropped that reroll")) {
                write(fake, { op: "patchMessage", id: "c", set: { candidates: rerolls.slice(1), selected: 0 } });
            } else if (change.endsWith("edited that reroll")) {
                write(fake, { op: "setText", id: "c", text: "Theirs" });
            } else write(fake, switchTo(fake, 1));
            const there = structuredClone(reply(fake));
            chat.setMessageText(refK, "c", "C, edited", editor);
            expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: [] });
            expect(reply(fake)).toEqual(there);
            expect(chat.findChat(refK)!.message[2]).toEqual(there);
            const ops = [{ op: "setText", id: "c", text: "C, edited" }];
            expect(await drafts()).toMatchObject([{ layers: { resend: { value: { ops } } } }]);
        }, open),
    );

    it.each(["edited", "dropped"])(
        "changes the reroll it was made on when another device %s one that is not shown",
        async (change) => {
            const { fake, sync, chat } = await boot(open);
            const [first, second, third] = rerolls.map(({ id, data }) => ({ id, data }));
            if (change === "edited") {
                write(fake, switchTo(fake, 1), { op: "setText", id: "c", text: "Theirs" });
                write(fake, switchTo(fake, 0));
            } else
                write(fake, {
                    op: "patchMessage",
                    id: "c",
                    set: { candidates: [rerolls[0], rerolls[2]], selected: 0 },
                });
            chat.setMessageText(refK, "c", "C, edited");
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            const others = change === "edited" ? [{ ...second, data: "Theirs" }, third] : [third];
            const candidates = [{ id: first.id }, ...others];
            expect(reply(fake)).toMatchObject({ data: "C, edited", selected: 0, candidates });
        },
    );

    it.each([false, true])(
        "is saved from an editor opened before the reply had rerolls, once the first is shown again (saw it run: %s)",
        async (running) => {
            const { fake, sync, chat } = await boot();
            const { findMessageEditorDraft } = await import("../messageEditorDrafts.svelte");
            await openEditor();
            const receive = (...streaming: { messageId: string; generationId: string; seq: number }[]) =>
                chat.acceptRemoteChat({
                    ...fake.chat("c", "k")!,
                    streaming,
                    readStamp: chat.issueChatReadStamp(),
                });
            if (running) {
                receive({ messageId: "c", generationId: "reroll", seq: 0 });
                await vi.advanceTimersByTimeAsync(0);
                expect(chat.isMessageLocked(refK, "c")).toBe(true);
            }
            write(fake, {
                op: "patchMessage",
                id: "c",
                set: { data: "Third", candidates: [rerolls[0], rerolls[2]], selected: 1 },
            });
            receive();
            chat.selectCandidate(refK, "c", "reroll-0");
            if (running) await vi.advanceTimersByTimeAsync(0);
            const editor = findMessageEditorDraft(refK, "c", "message");
            chat.setMessageText(refK, "c", "C, edited", editor!.textExpectation);
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(reply(fake)).toMatchObject({ data: "C, edited", selected: 0 });
        },
    );

    it("is saved after a switch in the save that adds and deletes a message below", async () => {
        const { fake, sync, chat } = await boot(open);
        chat.appendMessage(refK, m("d", "Next"));
        chat.removeMessages(refK, ["d"]);
        chat.selectCandidate(refK, "c", "reroll-2");
        chat.setMessageText(refK, "c", "Third, edited");
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(reply(fake)).toMatchObject({ data: "Third, edited", selected: 2 });
    });

    it("leaves the reroll another device switched to when this tab switches from the one before", async () => {
        const { fake, sync, chat } = await boot(open);
        write(fake, switchTo(fake, 1));
        chat.appendMessage(refK, m("d", "Next"));
        chat.removeMessages(refK, ["d"]);
        chat.selectCandidate(refK, "c", "reroll-2");
        await sync.flushResources();
        expect(reply(fake)).toMatchObject({ data: "C", selected: 1 });
        expect(await sync.refreshStaleChat(refK)).toBe(true);
        expect(chat.findChat(refK)).toEqual(stored(fake));
    });

    it("changes the reroll it was made on when this tab shows another one before the save", async () => {
        const { fake, sync, chat } = await boot(open);
        chat.setMessageText(refK, "c", "C, edited");
        chat.selectCandidate(refK, "c", "reroll-1");
        chat.setMessageText(refK, "c", "C, edited otherwise");
        chat.selectCandidate(refK, "c", "reroll-2");
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        const candidates = [{ data: "C, edited" }, { data: "C, edited otherwise" }, { data: "Third" }];
        expect(reply(fake)).toMatchObject({ data: "Third", selected: 2, candidates });
    });
});

describe("a chat's own OOC toggles on a tab that is behind another device", () => {
    const own = { oocToggles: { mood: "0", style: "1" } };

    it("leaves them off when the other device turned them off and one is changed here", async () => {
        const { fake, sync, chat } = await boot((fake) => saveElsewhere(fake, own));
        chat.chatJournal.setConflictListener(vi.fn());
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: fake.chat("c", "k")!.revision,
                ops: [{ op: "meta", unset: ["oocToggles"] }],
            },
        ]);
        chat.mergeChatMeta(refK, "oocToggles", { mood: "1" });
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(stored(fake)).not.toHaveProperty("oocToggles");
        expect(chat.findChat(refK)).not.toHaveProperty("oocToggles");
        expect(alerts.normal.mock.calls).toEqual([["Not saved in K:\n- OOC toggles See Recovered changes"]]);
    });

    it("saves one that is changed here beside the other device's, and one changed right after they were turned on", async () => {
        const { fake, sync, chat } = await boot((fake) => saveElsewhere(fake, own));
        saveElsewhere(fake, { oocToggles: { mood: "0", style: "Theirs" } });
        chat.mergeChatMeta(refK, "oocToggles", { mood: "1" });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(fake).oocToggles).toEqual({ mood: "1", style: "Theirs" });

        chat.setChatMeta(refK, {}, ["oocToggles"]);
        await sync.flushResources();
        chat.setChatMeta(refK, { oocToggles: {} });
        const saving = sync.flushResources();
        chat.mergeChatMeta(refK, "oocToggles", { mood: "2" });
        await saving;
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(fake).oocToggles).toEqual({ mood: "2" });
    });
});

describe("HypaV3 memory of a tab that is behind another device", () => {
    const summary = (text: string, extra = {}) => ({ text, chatMemos: ["a"], isImportant: false, ...extra });
    const second = summary("Two", { chatMemos: ["b"] });
    const memory = (...summaries: ReturnType<typeof summary>[]) => ({ summaries, categories: [] });
    const chosen = (...indices: number[]) => ({
        metrics: {
            lastImportantSummaries: indices,
            lastRecentSummaries: [],
            lastSimilarSummaries: [],
            lastRandomSummaries: [],
        },
    });
    const two = memory(summary("One"), second);
    const open = (fake: StoreBackedServer) => saveElsewhere(fake, { memoryMode: "hypaV3", hypaV3Data: two });

    it("keeps the summaries the other device corrected, and Apply saves the rest without the older list", () =>
        withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
            const corrected = memory(summary("One, corrected there"));
            saveElsewhere(fake, { hypaV3Data: corrected });
            const starred = memory(summary("One", { isImportant: true }), second);
            chat.setChatMeta(refK, { hypaV3Data: starred });
            chat.setChatMeta(refK, { note: "Typed in the same chat" });
            const result = await sync.flushResources();
            expect(stored(fake).hypaV3Data).toEqual(corrected);
            expect(result).toEqual({ discarded: ["chats/c/k"], refused: [] });
            expect(chat.findChat(refK)!.hypaV3Data).toEqual(corrected);

            const [draft, ...more] = await drafts();
            expect(more).toEqual([]);
            expect(await noticed(draft)).toEqual({ chat: "K", changes: ["Author's note", "HypaV3 memory"] });
            const { applyRecoveryDraft } = await import("../journalRecovery");
            expect(await applyRecoveryDraft(draft)).toEqual({ skipped: ["meta: hypaV3Data"], kept: true });
            expect(stored(fake)).toMatchObject({ note: "Typed in the same chat", hypaV3Data: corrected });
            // The older list waits alone, and stays there to be exported.
            const [memoryDraft, ...others] = await drafts();
            expect(others).toEqual([]);
            const kept = { op: "meta", set: { hypaV3Data: starred } };
            expect(memoryDraft).toMatchObject({ layers: { pending: { value: { ops: [{ op: kept }] } } } });
            expect(await applyRecoveryDraft(memoryDraft)).toEqual({
                skipped: ["meta: hypaV3Data"],
                kept: true,
                applied: false,
            });
            expect(stored(fake).hypaV3Data).toEqual(corrected);
            expect(await drafts()).toEqual([memoryDraft]);
        }, open));

    it("finishes with a refused list once the chat holds it, as after the same edit made again by hand", () =>
        withRecoveredChanges(async ({ fake, sync, chat, drafts }) => {
            saveElsewhere(fake, { hypaV3Data: memory(summary("One, corrected there"), second) });
            const mine = memory(summary("One, corrected here"), second);
            chat.setChatMeta(refK, { hypaV3Data: mine });
            expect((await sync.flushResources()).discarded).toEqual(["chats/c/k"]);
            chat.setChatMeta(refK, { hypaV3Data: mine });
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
            expect(stored(fake).hypaV3Data).toEqual(mine);

            const [draft, ...more] = await drafts();
            expect(more).toEqual([]);
            const { applyRecoveryDraft } = await import("../journalRecovery");
            expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [] });
            expect(stored(fake).hypaV3Data).toEqual(mine);
            expect(await drafts()).toEqual([]);
        }, open));

    it.each(["is held", "is lost", "never arrives"])(
        "saves every edit of the summaries when the first save %s and a reply rewrites the metrics",
        async (outcome) => {
            const { fake, sync, chat } = await boot(open);
            const edit = (first: string, more = {}) =>
                chat.setChatMeta(refK, { hypaV3Data: memory(summary(first, more), second) });
            if (outcome === "is held") fake.holdNextBatchResponse = true;
            if (outcome === "is lost") fake.dropNextBatchResponse = true;
            if (outcome === "never arrives")
                fake.failNext = { status: 0, times: 1, match: (path) => path === "/api/resources/batch" };
            edit("One, o");
            edit("One, on");
            const flushing = sync.flushResources();
            await advanceUntil(() => fake.batchCount() === 1);
            edit("One, one");
            edit("One, one", { isImportant: true });
            fake.writeJobChatMeta("c", "k", { hypaV3Data: { ...stored(fake).hypaV3Data, ...chosen(1) } });
            fake.releaseBatchResponse?.();
            expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
            expect(await settleFlush(sync.flushResources())).toEqual({ discarded: [], refused: [] });
            expect(stored(fake).hypaV3Data!.summaries).toEqual([summary("One, one", { isImportant: true }), second]);
            expect(alerts.normal).not.toHaveBeenCalled();
        },
    );

    it("saves an edit made once this tab has the summary that a reply added", async () => {
        const { fake, sync, chat } = await boot(open);
        const third = summary("Three", { chatMemos: ["c"] });
        const added = { ...memory(summary("One"), second, third), ...chosen(2) };
        fake.writeJobChatMeta("c", "k", { hypaV3Data: added });
        const { revision } = fake.chat("c", "k")!;
        sync.noteRemoteChanges({ resources: [], chats: [{ characterId: "c", id: "k", revision }], chatOrders: [] });
        await vi.advanceTimersByTimeAsync(700);
        expect(chat.findChat(refK)!.hypaV3Data).toEqual(added);
        const edited = { ...added, summaries: [summary("One, edited"), second, third] };
        chat.setChatMeta(refK, { hypaV3Data: edited });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(fake).hypaV3Data).toEqual(edited);
    });

    it("puts the summary text that was typed into the notice of a browser that keeps no recovered changes", async () => {
        const { fake, sync, chat } = await boot(open);
        saveElsewhere(fake, { hypaV3Data: memory(summary("One, theirs"), second) });
        chat.setChatMeta(refK, { hypaV3Data: memory(summary("One, mine"), second) });
        await sync.flushResources();
        expect(alerts.normal.mock.calls).toEqual([["Not saved in K:\n- HypaV3 memory\n\nCopy it now:\nOne, mine"]]);
    });
});

describe("lorebook changes of a tab that is behind another device", () => {
    const entry = (comment: string, extra: Partial<loreBook> = {}): loreBook => ({
        key: comment.toLowerCase(),
        secondkey: "",
        insertorder: 100,
        comment,
        content: `${comment} text`,
        mode: "normal",
        alwaysActive: false,
        selective: false,
        ...extra,
    });
    const off = (comment: string): ChatLoreOverride => ({
        entry: entry(comment, { id: comment.toLowerCase() }),
        off: true,
    });
    it("keeps the other device's switch when a version pick removes this chat's only one", async () => {
        const { fake, sync, chat } = await boot((fake) => saveElsewhere(fake, { loreOverrides: [off("Harbor")] }));
        const drafts = vi.fn();
        chat.chatJournal.setConflictListener(drafts);
        const both = [off("Harbor"), off("Cloud")];
        saveElsewhere(fake, { loreOverrides: both });
        // The version picker's write: the chosen card has no entry for the Harbor switch.
        chat.setChatMeta(refK, { characterVersionId: "v1", fmIndex: 0, loreOverrides: [] });
        const result = await sync.flushResources();
        expect(stored(fake).loreOverrides).toEqual(both);
        expect(stored(fake)).not.toHaveProperty("characterVersionId");
        expect(result.discarded).toEqual(["chats/c/k"]);
        expect(chat.findChat(refK)!.loreOverrides).toEqual(both);
        // The refused change waits as a recovery draft, and one notice says what it was and where it is.
        expect(drafts).toHaveBeenCalledOnce();
        expect(drafts.mock.calls[0][0].layers.resend.ops).toEqual([
            { op: "meta", set: { loreOverrides: [] } },
            { op: "meta", set: { characterVersionId: "v1", fmIndex: 0 }, unset: [] },
        ]);
        expect(alerts.normal.mock.calls).toEqual([
            ["Not saved in K:\n- Overrides: Harbor\n- Character version See Recovered changes"],
        ]);

        // The person can go on: the next change of this chat is saved.
        chat.appendMessage(refK, m("next", "Next message"));
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.texts("c", "k")).toEqual(["A", "B", "C", "Next message"]);
    });

    it("keeps the other device's first switch when this tab makes its own first switch", async () => {
        const { fake, sync, chat } = await boot();
        saveElsewhere(fake, { loreOverrides: [off("Cloud")] });
        chat.setChatMeta(refK, { loreOverrides: [off("Harbor")] });
        const result = await sync.flushResources();
        expect(stored(fake).loreOverrides).toEqual([off("Cloud")]);
        expect(result.discarded).toEqual(["chats/c/k"]);
    });

    it("keeps an entry added on the other device when this tab edits one that has no id yet", async () => {
        const { fake, sync, chat, selection } = await boot((fake) =>
            saveElsewhere(fake, { localLore: [entry("Dragon"), entry("Tower")] }),
        );
        const { useLocalLoreDraft } = await import("../localLoreDraft.svelte");
        selection.selectCharacter("c");
        chat.selectChat("c", "k");
        const draft = useLocalLoreDraft();
        flushSync();
        const elsewhere = [entry("Dragon"), entry("Tower"), entry("Castle", { id: "castle" })];
        saveElsewhere(fake, { localLore: elsewhere });
        draft.value[0].content = "Rewritten on the device that is behind";
        flushSync();
        chat.setChatMeta(refK, { note: "Typed in the same chat" });
        const result = await sync.flushResources();
        expect(stored(fake).localLore).toEqual(elsewhere);
        expect(result.discarded).toEqual(["chats/c/k"]);
        // This browser keeps no recovered changes, so the notice carries what was written.
        expect(alerts.normal.mock.calls).toEqual([
            [
                "Not saved in K:\n- Chat lorebook: Dragon\n- Author's note\n\n" +
                    "Copy it now:\nRewritten on the device that is behind\n\nTyped in the same chat",
            ],
        ]);
        flushSync();
        expect(draft.value).toEqual(elsewhere);
    });

    it.each([
        { elsewhere: "rewritten", id: "dragon" },
        { elsewhere: "deleted", id: "dragon" },
        { elsewhere: "deleted", id: undefined },
    ])("keeps an entry (id: $id) $elsewhere on the other device, and Apply then saves this tab's edit", (theirs) => {
        const dragon = entry("Dragon", theirs.id ? { id: theirs.id } : {});
        const tower = entry("Tower", { id: "tower" });
        return withRecoveredChanges(
            async ({ fake, sync, chat, selection, drafts }) => {
                const { useLocalLoreDraft } = await import("../localLoreDraft.svelte");
                selection.selectCharacter("c");
                chat.selectChat("c", "k");
                const editor = useLocalLoreDraft();
                flushSync();
                const elsewhere = [{ ...tower, content: "Tower, theirs" }];
                if (theirs.elsewhere === "rewritten") elsewhere.unshift({ ...dragon, content: "Theirs" });
                saveElsewhere(fake, { localLore: elsewhere });
                editor.value[0].content = "Mine";
                flushSync();
                const result = await sync.flushResources();
                expect(stored(fake).localLore).toEqual(elsewhere);
                expect(result).toEqual({ discarded: ["chats/c/k"], refused: [] });
                flushSync();
                expect(editor.value).toEqual(elsewhere);

                const [draft, ...more] = await drafts();
                expect(await noticed(draft)).toEqual({ chat: "K", changes: ["Chat lorebook: Dragon"] });
                expect(more).toEqual([]);
                const { applyRecoveryDraft, recoveryDraftReplacements } = await import("../journalRecovery");
                const { units, names } = await recoveryDraftReplacements(draft);
                // Without an id nothing tells that it was there before, and there is no other version to lose.
                expect(names).toEqual(theirs.id ? ["Chat lorebook: Dragon"] : []);
                expect(await applyRecoveryDraft(draft, units)).toEqual({ skipped: [] });
                const mine = { ...dragon, id: theirs.id ?? expect.any(String), content: "Mine" };
                const applied = [mine, { ...tower, content: "Tower, theirs" }];
                // A deleted entry comes back behind the ones the list still has.
                expect(stored(fake).localLore).toEqual(theirs.elsewhere === "deleted" ? applied.reverse() : applied);
                expect(await drafts()).toEqual([]);
            },
            (fake) => saveElsewhere(fake, { localLore: [dragon, tower] }),
        );
    });

    it("keeps an entry the other device rewrote when this tab deletes it, and takes the delete of one that is gone", async () => {
        const [dragon, tower] = [entry("Dragon", { id: "dragon" }), entry("Tower", { id: "tower" })];
        const { fake, sync, chat } = await boot((fake) => saveElsewhere(fake, { localLore: [dragon, tower] }));
        const rewritten = [{ ...dragon, content: "Theirs" }, tower];
        saveElsewhere(fake, { localLore: rewritten });
        chat.setChatMeta(refK, { localLore: [tower] });
        expect(await sync.flushResources()).toEqual({ discarded: ["chats/c/k"], refused: [] });
        expect(stored(fake).localLore).toEqual(rewritten);
        expect(chat.findChat(refK)!.localLore).toEqual(rewritten);

        saveElsewhere(fake, { localLore: [tower] });
        chat.setChatMeta(refK, { localLore: [tower] });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(stored(fake).localLore).toEqual([tower]);
    });

    it.each(["is held", "is lost", "never arrives"])(
        "saves every edit of an entry when the first save %s while the person goes on",
        async (outcome) => {
            const { fake, sync, chat, selection } = await boot((fake) =>
                saveElsewhere(fake, { localLore: [entry("Dragon"), entry("Tower")] }),
            );
            const { useLocalLoreDraft } = await import("../localLoreDraft.svelte");
            selection.selectCharacter("c");
            chat.selectChat("c", "k");
            const { value } = useLocalLoreDraft();
            flushSync();
            const type = (content: string) => {
                value[0].content = content;
                flushSync();
            };
            if (outcome === "is held") fake.holdNextBatchResponse = true;
            if (outcome === "is lost") fake.dropNextBatchResponse = true;
            if (outcome === "never arrives")
                fake.failNext = { status: 0, times: 1, match: (path) => path === "/api/resources/batch" };
            // The first edit gives the entry its id.
            for (const content of ["O", "One"]) type(content);
            const flushing = sync.flushResources();
            await advanceUntil(() => fake.batchCount() === 1);
            for (const content of ["One two", "One", "One two three"]) type(content);
            value.push(entry("Castle"));
            flushSync();
            value[2].content = "Castle, typed";
            flushSync();
            value.splice(1, 1);
            flushSync();
            // A reply that ends meanwhile writes the same chat.
            fake.writeJobChatMeta("c", "k", { scriptstate: { $mood: "calm" } });
            fake.releaseBatchResponse?.();
            expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
            expect(await settleFlush(sync.flushResources())).toEqual({ discarded: [], refused: [] });
            expect(stored(fake).localLore).toMatchObject([
                { comment: "Dragon", content: "One two three" },
                { comment: "Castle", content: "Castle, typed" },
            ]);
            expect(alerts.normal).not.toHaveBeenCalled();
        },
    );

    it("names the entries of a refused change as the lorebook shows them, at most five", async () => {
        const link = (id: string): loreBook => ({ ...entry("", { id }), key: "", mode: "child" });
        const { fake, sync, chat } = await boot((fake) => {
            fake.set("characters", "c", { chaId: "c", name: "C", globalLore: [entry("Gate", { id: "gate" })] });
            saveElsewhere(fake, { localLore: [entry("Tower")] });
        });
        chat.chatJournal.setConflictListener(vi.fn());
        saveElsewhere(fake, { localLore: [entry("Tower"), entry("Castle", { id: "castle" })] });
        const added = [
            link("gate"),
            entry("", { id: "folder", key: "\uf000folder:1", mode: "folder" }),
            entry("", { id: "keyed", key: "moon" }),
            entry("", { id: "blank" }),
            entry("Sixth", { id: "sixth" }),
        ];
        chat.setChatMeta(refK, { localLore: added });
        await sync.flushResources();
        expect(alerts.normal.mock.calls).toEqual([
            [
                "Not saved in K:\n- Chat lorebook: Tower, Gate, Unnamed Folder, moon, Unnamed Lore (+1) " +
                    "See Recovered changes",
            ],
        ]);
    });
});

describe("kept absent chats leave the order", () => {
    /** Boots with a third chat `r` the other tab created: the server order is `k, j, r`. */
    const bootWithR = () =>
        boot((fake) =>
            fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "r",
                    baseRevision: null,
                    ops: [{ op: "create", chat: { id: "r", name: "R", message: [] } as any }],
                },
            ]),
        );
    /** The other tab deletes `j` on its current revision. */
    const deleteElsewhere = (fake: StoreBackedServer) => fake.deleteChatForever("c", "j");
    /** The live update of a change the other tab made to `j` and the order (the socket's frames). */
    const announce = (sync: Sync, fake: StoreBackedServer) =>
        sync.noteRemoteChanges({
            resources: [],
            chats: [{ characterId: "c", id: "j", revision: fake.chat("c", "j")?.revision ?? null }],
            chatOrders: [{ characterId: "c", revision: fake.order("c")!.revision }],
        });
    /** Every reorder the server received, in order (as sent). */
    const sentOrders = (fake: StoreBackedServer) => fake.batchBodies().flatMap((body) => body.chatOrders ?? []);
    const reads = (fake: StoreBackedServer) =>
        fake.requests.filter((request) => request.path === "/api/resources/read");
    /** Quarantines `j` (a meta patch the server refuses); returns a scope begun before the refusal. */
    async function quarantineJ(sync: Sync, chat: ChatModule) {
        const scope = sync.beginMutationScope();
        chat.setChatMeta(refJ, { fmIndex: "not a number" as any });
        const refused = await sync.flushResources({ scope });
        expect(refused.discarded).toEqual(["chats/c/j"]);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.error.mock.calls[0][0]).toMatch(/chat j could not be saved/);
        return scope;
    }

    it("leaves a quarantined chat another tab deleted out of the reorders and create indices once the live update lists the deletion, keeps its draft, and keeps reporting it; a list that places it again lets it back in", async () => {
        const { fake, sync, chat, mirrorIds } = await bootWithR();
        expect(mirrorIds()).toEqual(["k", "j", "r"]);
        const scope = await quarantineJ(sync, chat);
        deleteElsewhere(fake);
        const afterDelete = fake.order("c")!.revision;
        announce(sync, fake);
        await vi.advanceTimersByTimeAsync(700);
        // The list (`applyRemoteCollection`) keeps the quarantined draft after the server's chats.
        expect(mirrorIds()).toEqual(["k", "r", "j"]);
        expect((chat.findChat(refJ) as any).fmIndex).toBe("not a number");
        expect(fake.chat("c", "j")).toBeNull();

        chat.reorderChats("c", ["r", "k", "j"]);
        const first = await sync.flushResources({ scope });
        // The reorder lands without `j`, on the order revision the deletion produced; the quarantine
        // is still the only report, and nothing was reloaded.
        expect(first.discarded).toEqual(["chats/c/j"]);
        expect(sentOrders(fake)).toEqual([{ characterId: "c", baseRevision: afterDelete, ids: ["r", "k"] }]);
        expect(fake.order("c")!.ids).toEqual(["r", "k"]);
        expect(mirrorIds()).toEqual(["r", "k", "j"]);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");

        // A second reorder, on the revision the first produced.
        const afterFirst = fake.order("c")!.revision;
        chat.reorderChats("c", ["k", "j", "r"]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(sentOrders(fake).at(-1)).toEqual({ characterId: "c", baseRevision: afterFirst, ids: ["k", "r"] });
        expect(fake.order("c")!.ids).toEqual(["k", "r"]);

        // A create placed after the absent chat counts only the chats the server holds before it, and
        // its acknowledgement's order (without `j`) is adopted without a list refresh.
        const readsBefore = reads(fake).length;
        chat.createChat("c", { id: "n", name: "N", message: [] } as any, { index: 2 });
        expect(mirrorIds()).toEqual(["k", "j", "n", "r"]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(fake.batchBodies().at(-1).chats[0].ops[0].index).toBe(1);
        expect(fake.order("c")!.ids).toEqual(["k", "n", "r"]);
        expect(reads(fake).length).toBe(readsBefore);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");

        // The other tab creates `j` again under its id: the list places it, so the next reorder
        // includes it (the quarantined draft keeps its copy).
        fake.chatBatch([
            {
                characterId: "c",
                chatId: "j",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "j", name: "J again", message: [] } as any }],
            },
        ]);
        expect(fake.order("c")!.ids).toEqual(["k", "n", "r", "j"]);
        announce(sync, fake);
        await vi.advanceTimersByTimeAsync(700);
        expect(mirrorIds()).toEqual(["k", "n", "r", "j"]);
        expect((chat.findChat(refJ) as any).fmIndex).toBe("not a number");
        const afterRecreate = fake.order("c")!.revision;
        chat.reorderChats("c", ["j", "k", "n", "r"]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(sentOrders(fake).at(-1)).toEqual({
            characterId: "c",
            baseRevision: afterRecreate,
            ids: ["j", "k", "n", "r"],
        });
        expect(fake.order("c")!.ids).toEqual(["j", "k", "n", "r"]);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expectNoChatWork(chat);
    });

    it("sends a reorder queued before the deletion is known with the quarantined chat, which conflicts on the order revision and is reported discarded; the recovery's list marks it, and the next reorder lands without it", async () => {
        const { fake, sync, chat, mirrorIds } = await bootWithR();
        const scope = await quarantineJ(sync, chat);
        deleteElsewhere(fake);
        const afterDelete = fake.order("c")!.revision;
        // Not told yet (the live update is not delivered here): the reorder goes out with `j`.
        chat.reorderChats("c", ["r", "k", "j"]);
        const first = await sync.flushResources({ scope });
        // The sent reorder conflicts (409 on the order revision, never the permutation 400); the
        // server's order differs from the sent one, so it is reported discarded with the notice.
        // `acceptRemoteCollection` keeps the quarantined draft after the server's chats.
        expect(first.discarded).toEqual(["chats/c/j", "chats/c"]);
        expect(sentOrders(fake)).toEqual([
            { characterId: "c", baseRevision: expect.any(String), ids: ["r", "k", "j"] },
        ]);
        expect(sentOrders(fake)[0].baseRevision).not.toBe(afterDelete);
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(fake.order("c")!.ids).toEqual(["k", "r"]);
        expect(fake.order("c")!.revision).toBe(afterDelete);
        expect(mirrorIds()).toEqual(["k", "r", "j"]);
        expect((chat.findChat(refJ) as any).fmIndex).toBe("not a number");

        chat.reorderChats("c", ["r", "k", "j"]);
        const second = await sync.flushResources({ scope });
        // The same scope still names the earlier discarded reorder; this one lands.
        expect(second.discarded).toEqual(["chats/c/j", "chats/c"]);
        expect(sentOrders(fake).at(-1)).toEqual({ characterId: "c", baseRevision: afterDelete, ids: ["r", "k"] });
        expect(fake.order("c")!.ids).toEqual(["r", "k"]);
        expect(mirrorIds()).toEqual(["r", "k", "j"]);
        // No order quarantine (`chatOrderRefused`): the one alert is the chat's.
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expectNoChatWork(chat);
    });

    it("releases a quarantined chat another tab deleted when its draft is discarded here: the chat leaves, and the reorder lands without it", async () => {
        const { fake, sync, chat, mirrorIds } = await bootWithR();
        await quarantineJ(sync, chat);
        deleteElsewhere(fake);
        const afterDelete = fake.order("c")!.revision;
        announce(sync, fake);
        await vi.advanceTimersByTimeAsync(700);
        expect(mirrorIds()).toEqual(["k", "r", "j"]);
        // The explicit discard of the draft leaves the quarantine.
        await sync.discardRefused(sync.refusedItems()[0].key);
        expect(sync.refusedItems()).toEqual([]);
        await vi.advanceTimersByTimeAsync(700);
        expect(mirrorIds()).toEqual(["k", "r"]);
        chat.reorderChats("c", ["r", "k"]);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(chat.heldChatRevision(refJ)).toBeNull();
        expect(sentOrders(fake)).toEqual([{ characterId: "c", baseRevision: afterDelete, ids: ["r", "k"] }]);
        expect(fake.order("c")!.ids).toEqual(["r", "k"]);
        expect(mirrorIds()).toEqual(["r", "k"]);
        expect(chat.hasUnsavedChatWork()).toBe(false);
        expect(alerts.error).toHaveBeenCalledTimes(1);
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
    });

    it("keeps the absence mark when a replayed create's answer (no order result) arrives after an overlapping list read saw the chat deleted, reads the list again, and reorders without it", async () => {
        const { fake, sync, chat, mirrorIds } = await bootWithR();
        // An earlier build's journaled delete, recovered, then created again under its id while the
        // old revision is still held.
        recoverOldDelete(chat, refJ);
        chat.createChat("c", { id: "j", name: "J again", message: [] } as any);
        expect(mirrorIds()).toEqual(["k", "r", "j"]);
        const oldRevision = chat.heldChatRevision(refJ);
        expect(oldRevision).not.toBeNull();
        // The other tab deletes the old `j` first: this tab's delete of it settles against that
        // (dropping the old revision), then its create lands; the create's answer is lost.
        deleteElsewhere(fake);
        fake.dropNextBatchResponse = true;
        const flight = sync.flushResources();
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.dropNextBatchResponse).toBe(false);
        expect(fake.chat("c", "j")!.data.name).toBe("J again");
        expect(fake.order("c")!.ids).toEqual(["k", "r", "j"]);
        expect(chat.heldChatRevision(refJ)).toBeNull();
        const beforeReplay = fake.order("c")!.revision;

        // The flush's resend after its backoff is answered as a duplicate while `j` exists (no order
        // result); its answer is held in transit ...
        fake.holdNextBatchResponse = true;
        await advanceUntil(() => fake.releaseBatchResponse !== null);
        expect(fake.batchBodies().at(-1).chats).toEqual([expect.objectContaining({ chatId: "j", retry: true })]);
        expect(fake.order("c")!.revision).toBe(beforeReplay);
        // ... while the other tab deletes the recreated `j`, and an on-demand summary read (a load
        // of a chat the list does not have) applies that list: `j` is kept (in flight) and marked.
        deleteElsewhere(fake);
        const afterDelete = fake.order("c")!.revision;
        expect(afterDelete).not.toBe(beforeReplay);
        expect(await chat.loadChat({ chaId: "c", chatId: "not-a-chat" })).toBeUndefined();
        expect(chat.heldOrderRevision("c")).toBe(afterDelete);
        expect(mirrorIds()).toEqual(["k", "r", "j"]);
        // The answered resend settles the flush before any background timer runs.
        fake.releaseBatchResponse!();
        expect((await flight).discarded).toEqual([]);
        // The replay's answer holds the create's revision but carries no order listing `j`: the
        // adopted order revision stays the deletion's.
        expect(chat.heldChatRevision(refJ)).not.toBe(oldRevision);
        expect(chat.heldOrderRevision("c")).toBe(afterDelete);
        expect(fake.order("c")!.revision).toBe(afterDelete);

        // The mark stays: the list is read again before the reorder, which leaves `j` out (the
        // refresh removes the idle chat the server no longer has) and lands, never refused.
        const readsBefore = reads(fake).length;
        chat.reorderChats("c", ["r", "k", "j"]);
        expect((await sync.flushResources()).discarded).toEqual([]);
        expect(reads(fake).length).toBe(readsBefore + 1);
        expect(reads(fake).at(-1)!.body.chatSummaryCollections).toEqual(["c"]);
        expect(sentOrders(fake)).toEqual([{ characterId: "c", baseRevision: afterDelete, ids: ["r", "k"] }]);
        expect(fake.order("c")!.ids).toEqual(["r", "k"]);
        expect(mirrorIds()).toEqual(["r", "k"]);
        expect(alerts.error).not.toHaveBeenCalled();
        expect(alerts.normal).not.toHaveBeenCalledWith("reloaded");
        expectNoChatWork(chat);
    });
});

// This tab's deletion of a character settles its chats' work when the deletion is collected
// (`settleCharacterDelete`), but keeps the resends whose group may have landed (`parkedResends`)
// until the server confirms the character gone. A deletion that fails and a re-add of the id then
// reconcile those chats like any the client knows: a landed create is replaced behind its replay
// instead of being forgotten (before the fix a reused id conflicted), and a lost edit's replay keeps
// the replacement's replace off a stale base. The re-add deletes no chat: the chats the server holds
// and the replacement omits stay after the replacement's chats, in an order the server accepts.
