import { expectedTextEdit } from "./storage/tests/expectedTextEdit";
import { expectedMetaEdit } from "./storage/tests/expectedMetaEdit";
import { get } from "svelte/store";
import { describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../shared/chats.ts";
import type { OocExchange } from "../../shared/ooc.ts";
import { translationSourceHash } from "../../shared/translation/hash.ts";
import type { Chat } from "../../shared/database.ts";
import type { DeepReadonly } from "../../shared/readonly.ts";
import type { DraftEntry, DraftJournal, JournalChatOp, JournalWrite } from "./storage/draftJournal";
import { settleFlush } from "./storage/tests/flushRetry";
import { plain } from "./storage/tests/mutationStoresHarness";
import { writeEntries } from "./storage/tests/journalWrites";
import {
    batchPath,
    drain,
    flush,
    hideUnsent,
    latch,
    openPage,
    ops,
    releases,
    server,
    setupBootstrapJournalRecoveryTests,
    transport,
} from "./tests/bootstrapJournalRecoveryHarness";

const io = vi.hoisted(() => ({
    fetch: null as null | ((path: string, init?: RequestInit) => Promise<Response>),
    alertError: vi.fn(),
}));
vi.mock("./storage/serverAuth", async () =>
    (await import("./tests/bootMocks")).createBootMock("serverAuth", {
        // `authFetch`'s contract: `beforeDispatch` runs after authentication and signing, right before the request.
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return io.fetch!(path, init);
        },
    }),
);
vi.mock("./alert", async () => (await import("./tests/alertMock")).createAlertMock({ alertError: io.alertError }));
vi.mock("./plugins/plugins.svelte", async () => (await import("./tests/bootMocks")).createBootMock("plugins"));
vi.mock("./storage/browserLocalImport", async () =>
    (await import("./tests/bootMocks")).createBootMock("browserLocalImport"),
);
vi.mock("./network/eventFeed", async () => (await import("./tests/bootMocks")).createBootMock("eventFeed"));
vi.mock("./network/pushNotifications", async () =>
    (await import("./tests/bootMocks")).createBootMock("pushNotifications"),
);
vi.mock("./process/serverCommands", async () => (await import("./tests/bootMocks")).createBootMock("serverCommands"));
vi.mock("./observer.svelte", async () => (await import("./tests/bootMocks")).createBootMock("observer"));
vi.mock("./router/router.svelte", async () => (await import("./tests/bootMocks")).createBootMock("router"));

const { boot, reload } = setupBootstrapJournalRecoveryTests(io);

/**
 * Loses the answer of the next batch (the server applies it) and fails every later batch in transit
 * until the test clears `server.failNext`: the flush that sent it keeps resending after each backoff,
 * so an Apply waiting on it gives up at its save deadline.
 */
function loseAnswerAndResends() {
    server.dropNextBatchResponse = true;
    server.beforeNextBatch = () => {
        server.failNext = { status: 0, times: 100, match: batchPath };
    };
}
/** Runs an Apply whose flush resends after `loseAnswerAndResends`: it times out. */
async function expectApplyTimeout(apply: () => Promise<unknown>) {
    const { ResourceFlushTimeoutError } = await import("./storage/resourceFlushWait");
    const batches = server.batchCount();
    await expect(settleFlush(apply())).rejects.toBeInstanceOf(ResourceFlushTimeoutError);
    // The first batch landed; the flush resent it after its backoff, and failed again.
    expect(server.batchCount() - batches).toBeGreaterThan(1);
}

const ref = (chatId = "chat") => ({ chaId: "c", chatId });
const chatGroups = () => server.batchBodies().flatMap((body) => body.chats ?? []);
const chatOrders = () => server.batchBodies().flatMap((body) => body.chatOrders ?? []);
const chatReads = () =>
    server.requests.flatMap((request) => (request.path === "/api/resources/read" ? (request.body?.chats ?? []) : []));
function seedChats(ids = ["chat", "untouched"]) {
    for (const id of ids) {
        server.chatBatch([
            {
                characterId: "c",
                chatId: id,
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            id,
                            name: id,
                            note: "",
                            localLore: [],
                            message: [
                                { chatId: "m", role: "user", data: "before" },
                                { chatId: "n", role: "char", data: "second" },
                            ],
                        },
                    },
                ],
            },
        ]);
    }
}
function remoteChat(ops: ChatOp[], chatId = "chat", groupId?: string) {
    return server.chatBatch([
        {
            characterId: "c",
            chatId,
            baseRevision: server.chat("c", chatId)!.revision,
            ops,
            ...(groupId ? { groupId } : {}),
        },
    ]);
}

async function stageBootWrite(
    write:
        | Omit<Extract<JournalWrite, { scope: "chat" }>, "epoch" | "version">
        | Omit<Extract<JournalWrite, { scope: "order" }>, "epoch" | "version">,
) {
    const page = await openPage();
    expect(await page.journal.start()).toBe(true);
    expect(
        await writeEntries(page.journal, [
            { ...write, epoch: server.store.epoch(), version: page.journal.nextVersion() },
        ]),
    ).toEqual(["written"]);
    const [row] = await page.journal.readOwn();
    return { page, row };
}

describe("Apply preserves refused recovery memory", () => {
    const hypaV3Data = {
        summaries: [{ text: "Memory from the recovery draft", chatMemos: ["m"], isImportant: false }],
    };
    const memoryOp = { op: "meta", set: { hypaV3Data } } satisfies ChatOp;
    const mixedOp = { op: "meta", set: { note: "Recovered note", hypaV3Data } } satisfies ChatOp;

    async function setupDraft(ops: ChatOp[], chatId = "chat") {
        seedChats();
        remoteChat([{ op: "meta", set: { memoryMode: "structuredMemory" } }]);
        const current = await boot();
        await flush();
        const id = await current.journal.putDraft({
            epoch: server.store.epoch(),
            scope: "chat",
            target: `c\0${chatId}`,
            createdAt: Date.now() - 60_000,
            layers: {
                pending: {
                    baseRevision: server.chat("c", chatId)?.revision ?? null,
                    groupId: "recovered-memory-group",
                    ops: ops.map((op) => ({ op })),
                },
            },
        });
        expect(id).not.toBeNull();
        await current.recoveryDrafts.refresh();
        const draft = (await current.journal.listDrafts()).find((entry) => entry.id === id)!;
        expect(draft).toBeDefined();
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { alertToast } = await import("./alert");
        const toast = vi.mocked(alertToast).mockClear();
        server.requests.length = 0;
        return { current, draft, applyRecoveryDraft, toast };
    }

    it("files refused memory before saving the other edits and can apply it after switching to HypaV3", async () => {
        const { current, draft, applyRecoveryDraft, toast } = await setupDraft([mixedOp]);
        await current.chat.ensureChatLoaded(ref());
        const heldMemory = current.chat.findChat(ref())!.hypaV3Data;
        let draftsAtFlush: Awaited<ReturnType<DraftJournal["listDrafts"]>> | undefined;
        io.fetch = async (path, init) => {
            if (batchPath(path)) draftsAtFlush = await current.journal.listDrafts();
            return transport.fetch(path, init);
        };

        expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [], memoryKept: "filed" });
        expect(current.chat.findChat(ref())!.note).toBe("Recovered note");
        expect(current.chat.findChat(ref())!.hypaV3Data).toEqual(heldMemory);
        expect(server.chat("c", "chat")!.data.note).toBe("Recovered note");
        expect(server.chat("c", "chat")!.data).not.toHaveProperty("hypaV3Data");
        expect(toast).not.toHaveBeenCalled();

        const drafts = await current.journal.listDrafts();
        expect(drafts).toHaveLength(1);
        const [filed] = drafts;
        expect(filed.id).not.toBe(draft.id);
        expect(filed).toMatchObject({
            scope: "chat",
            target: "c\0chat",
            epoch: draft.epoch,
            createdAt: draft.createdAt,
            layers: { pending: { value: { ops: [{ op: memoryOp }] } } },
        });
        expect(draftsAtFlush).toHaveLength(2);
        expect(draftsAtFlush).toEqual(expect.arrayContaining([draft, filed]));

        current.chat.setChatMeta(ref(), { memoryMode: "hypaV3" });
        await flush();
        expect(await applyRecoveryDraft(filed)).toEqual({ skipped: [] });
        expect(current.chat.findChat(ref())!.hypaV3Data).toEqual(hypaV3Data);
        expect(server.chat("c", "chat")!.data).toMatchObject({ note: "Recovered note", hypaV3Data });
        expect(await current.journal.listDrafts()).toEqual([]);
    });

    it("keeps a memory-only refusal as the original durable draft", async () => {
        const { current, draft, applyRecoveryDraft } = await setupDraft([memoryOp]);
        const before = plain(server.chat("c", "chat"));

        expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [], memoryKept: "kept" });
        expect(await current.journal.listDrafts()).toEqual([draft]);
        expect(server.chat("c", "chat")).toEqual(before);
        expect(current.chat.findChat(ref())!.hypaV3Data).not.toEqual(hypaV3Data);
        expect(chatGroups()).toEqual([]);
    });

    it.each(["existing", "recreated"] as const)(
        "retries Apply after a lost save response without duplicating refused memory (%s chat)",
        async (kind) => {
            const ops: ChatOp[] =
                kind === "existing"
                    ? [mixedOp]
                    : [
                          {
                              op: "create",
                              chat: {
                                  id: "gone",
                                  name: "Recovered chat",
                                  note: "",
                                  localLore: [],
                                  memoryMode: "structuredMemory",
                                  message: [],
                              },
                          },
                          mixedOp,
                      ];
            const { current, draft, applyRecoveryDraft } = await setupDraft(ops, kind === "existing" ? "chat" : "gone");
            loseAnswerAndResends();

            await expectApplyTimeout(() => applyRecoveryDraft(draft));
            await drain();
            const drafts = await current.journal.listDrafts();
            expect(drafts).toHaveLength(2);
            expect(drafts).toContainEqual(draft);
            const filed = drafts.find((entry) => entry.id !== draft.id)!;
            const chatId = kind === "existing" ? "chat" : draft.id;
            expect(filed).toMatchObject({
                scope: "chat",
                target: `c\0${chatId}`,
                epoch: draft.epoch,
                createdAt: draft.createdAt,
                layers: { pending: { value: { ops: [{ op: memoryOp }] } } },
            });
            expect(server.chat("c", chatId)!.data.note).toBe("Recovered note");
            expect(server.chat("c", chatId)!.data).not.toHaveProperty("hypaV3Data");

            // The old page's save loop kept failing in the background, and reports repeated failures;
            // the reloaded page, with the server answering again, boots without an alert of its own.
            io.alertError.mockClear();
            server.failNext = null;
            const second = await reload();
            const retained = second.recoveryDrafts.entries.find((entry) => entry.id === draft.id)!;
            expect(retained).toBeDefined();
            const freshRecovery = await import("./storage/journalRecovery");
            expect(await freshRecovery.applyRecoveryDraft(retained)).toEqual({ skipped: [], memoryKept: "filed" });
            expect(await second.journal.listDrafts()).toEqual([filed]);
            expect(server.chat("c", chatId)!.data.note).toBe("Recovered note");
            expect(server.chat("c", chatId)!.data).not.toHaveProperty("hypaV3Data");
        },
    );

    it("rejects Apply and keeps the source when refused memory cannot be filed", async () => {
        const { current, draft, applyRecoveryDraft } = await setupDraft([mixedOp]);
        vi.spyOn(current.journal, "putDraft").mockResolvedValueOnce(null);
        const { language } = await import("../lang");

        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.memoryDraftFailed);
        expect(await current.journal.listDrafts()).toEqual([draft]);
        expect(server.chat("c", "chat")!.data).not.toHaveProperty("hypaV3Data");
    });
});

async function stageChatDraft(current: Awaited<ReturnType<typeof boot>>, ops: ChatOp[]) {
    await current.chat.ensureChatLoaded(ref());
    const id = await current.journal.putDraft({
        epoch: server.store.epoch(),
        scope: "chat",
        target: "c\0chat",
        layers: {
            pending: {
                baseRevision: server.chat("c", "chat")!.revision,
                groupId: "original-chat-draft",
                ops: ops.map((op) => ({ op })),
            },
        },
    });
    const draft = (await current.journal.listDrafts()).find((entry) => entry.id === id);
    if (!draft) throw new Error("Missing recovery draft");
    return draft;
}

/** Applies a draft as if the question named, and the user confirmed, all it replaces. */
async function applyConfirmed(entry: DraftEntry) {
    const { applyRecoveryDraft, recoveryDraftReplacements } = await import("./storage/journalRecovery");
    return applyRecoveryDraft(entry, (await recoveryDraftReplacements(entry)).units);
}

it("applies ordered appends, edits and removals using the current version of each message", async () => {
    seedChats();
    const current = await boot();
    const added = { chatId: "new", role: "char" as const, data: "Added" };
    const patched = { ...added, data: "Patched" };
    const replaced = { ...added, data: "Replaced" };
    const conflict = { chatId: "n", role: "char" as const, data: "Conflicting content" };
    const missingAnchor = {
        op: "append",
        anchor: { after: "n" },
        messages: [{ ...added, chatId: "waiting" }],
    } satisfies ChatOp;
    const entry = await stageChatDraft(current, [
        { op: "append", anchor: { after: "m" }, messages: [added] },
        { op: "patchMessage", id: "new", set: { data: patched.data } },
        { op: "append", anchor: { end: true }, messages: [patched, conflict] },
        { op: "setMessage", message: replaced },
        { op: "append", anchor: { end: true }, messages: [replaced] },
        { op: "remove", ids: ["n"] },
        missingAnchor,
        { op: "append", anchor: { end: true }, messages: [{ ...conflict, data: "Appended again" }] },
        { op: "setText", id: "n", text: "Edited after reinsertion" },
    ]);

    expect(await applyConfirmed(entry)).toEqual({
        skipped: ["append: new, n", "append: new", "append: n"],
        kept: true,
    });
    expect(server.chat("c", "chat")!.data.message.map(({ chatId, data }) => [chatId, data])).toEqual([
        ["m", "before"],
        ["new", "Replaced"],
        ["n", "Edited after reinsertion"],
    ]);
    expect(await current.journal.listDrafts()).toMatchObject([
        {
            layers: {
                pending: {
                    value: {
                        ops: [
                            { op: { op: "append", anchor: { end: true }, messages: [conflict] } },
                            { op: missingAnchor },
                        ],
                    },
                },
            },
        },
    ]);
});

describe("Apply of memo pins", () => {
    const memo = { text: "Original", createdAt: 1, updatedAt: 1 };

    it("recovers pin and unpin flags after boot without replacing a concurrent memo edit", async () => {
        seedChats();
        const memos = { a: memo, b: { ...memo, pinned: true } };
        remoteChat([{ op: "meta", merge: { memos } }]);
        const op = { op: "meta", memoPins: { a: true, b: false } } satisfies ChatOp;
        const { page } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                pending: { baseRevision: server.chat("c", "chat")!.revision, groupId: "pin-edit", ops: [{ op }] },
            },
        });
        await boot(page);
        await flush();
        expect(chatGroups()).toEqual([]);
        const [draft] = await page.journal.listDrafts();
        const newer = { ...memo, text: "Newer", updatedAt: 2 };
        server.beforeNextBatch = () => {
            remoteChat([{ op: "meta", merge: { memos: { a: newer } } }]);
        };
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [] });
        expect(chatGroups().flatMap((group) => group.ops)).toEqual([op]);
        expect(server.chat("c", "chat")!.data.memos).toEqual({ a: { ...newer, pinned: true }, b: memo });
        expect(await page.journal.listDrafts()).toEqual([]);
    });

    it("reports and keeps only the flags for missing memos", async () => {
        seedChats();
        remoteChat([{ op: "meta", merge: { memos: { a: memo } } }]);
        const current = await boot();
        await flush();
        const draft = await stageChatDraft(current, [{ op: "meta", memoPins: { a: true, gone: false } }]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const skipped = ["memoPins: gone"];
        expect(await applyRecoveryDraft(draft)).toEqual({ skipped, kept: true });
        expect(server.chat("c", "chat")!.data.memos).toEqual({ a: { ...memo, pinned: true } });
        const [remaining] = await current.journal.listDrafts();
        expect(remaining.scope === "chat" && remaining.layers.pending?.value.ops).toEqual([
            { op: { op: "meta", memoPins: { gone: false } } },
        ]);
        expect(await applyRecoveryDraft(remaining)).toEqual({ skipped, kept: true, applied: false });
        expect(await current.journal.listDrafts()).toEqual([remaining]);
    });
});

describe("Apply after an intervening memory job", () => {
    const recoveredSummary = "Memory from the draft";
    const jobSummary = "Memory from the job";
    const hypaMemory = (text: string) => ({
        chunks: [{ mainChunkID: 1, text }],
        mainChunks: [],
        lastMainChunkID: 1,
    });

    it("keeps a mixed draft when its memory edit is refused and its note saves", async () => {
        seedChats();
        const current = await boot();
        await flush();
        const draft = await stageChatDraft(current, [
            { op: "meta", set: { supaMemoryData: recoveredSummary, note: "Recovered note" } },
        ]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { language } = await import("src/lang");
        server.beforeNextBatch = () => server.writeJobChatMeta("c", "chat", { supaMemoryData: jobSummary });

        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
        expect(server.chat("c", "chat")!.data).toMatchObject({ supaMemoryData: jobSummary, note: "Recovered note" });
        expect(await current.journal.listDrafts()).toEqual([draft]);
        await flush();
        expect(current.chat.findChat(ref())!.supaMemoryData).toBe(jobSummary);
        await expect(applyConfirmed(draft)).resolves.toEqual({ skipped: [] });
        expect(server.chat("c", "chat")!.data.supaMemoryData).toBe(recoveredSummary);
        expect(await current.journal.listDrafts()).toEqual([]);
    });

    it.each(["in the same page", "after reload"])(
        "retries only the refused memory field %s and preserves the newer note",
        async (when) => {
            seedChats();
            const current = await boot();
            await flush();
            const originalOps: ChatOp[] = [
                { op: "meta", set: { supaMemoryData: recoveredSummary, note: "Recovered note" } },
            ];
            const draft = await stageChatDraft(current, originalOps);
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            const { language } = await import("src/lang");
            server.beforeNextBatch = () => server.writeJobChatMeta("c", "chat", { supaMemoryData: jobSummary });

            await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
            expect(server.chat("c", "chat")!.data).toMatchObject({
                supaMemoryData: jobSummary,
                note: "Recovered note",
            });
            await flush();
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "chat",
                    baseRevision: server.chat("c", "chat")!.revision,
                    ops: [{ op: "meta", set: { note: "Other tab's newer note" } }],
                },
            ]);
            const retryPage = when === "after reload" ? await reload() : current;
            if (retryPage === current) expect(current.chat.hydrateChat(server.chat("c", "chat")!)).toBe(true);
            await retryPage.recoveryDrafts.refresh();
            expect(retryPage.recoveryDrafts.entries).toMatchObject([{ id: draft.id }]);
            const [retained] = retryPage.recoveryDrafts.entries;
            const download = vi.spyOn(await import("./globalApi.svelte"), "downloadFile").mockResolvedValue();
            await retryPage.recoveryDrafts.export(retained);
            expect(download).toHaveBeenCalledOnce();
            expect(JSON.parse(download.mock.calls[0][1] as string).drafts[0].layers).toEqual(draft.layers);

            const before = chatGroups().length;
            await expect(applyConfirmed(retained)).resolves.toEqual({ skipped: [] });
            expect(server.chat("c", "chat")!.data).toMatchObject({
                supaMemoryData: recoveredSummary,
                note: "Other tab's newer note",
            });
            expect(
                chatGroups()
                    .slice(before)
                    .flatMap((group) => group.ops),
            ).toEqual([expect.objectContaining({ op: "meta", set: { supaMemoryData: recoveredSummary } })]);
            expect(await retryPage.journal.listDrafts()).toEqual([]);
        },
    );

    it("files an ignored translation when retrying a draft with a refused memory field", async () => {
        seedChats();
        const current = await boot();
        await flush();
        const translation: ChatOp = {
            op: "setTranslation",
            id: "m",
            translation: {
                text: "Recovered translation",
                sourceHash: translationSourceHash("before"),
                targetLanguage: "ko",
                translatedAt: 1,
                edited: true,
            },
        };
        const draft = await stageChatDraft(current, [
            translation,
            { op: "meta", set: { note: "Recovered note", supaMemoryData: recoveredSummary } },
        ]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { language } = await import("src/lang");
        server.beforeNextBatch = () => {
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "chat",
                    baseRevision: server.chat("c", "chat")!.revision,
                    ops: [{ op: "setText", id: "m", text: "Edited source" }],
                },
            ]);
            server.writeJobChatMeta("c", "chat", { supaMemoryData: jobSummary });
        };

        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
        await flush();
        expect(current.chat.hydrateChat(server.chat("c", "chat")!)).toBe(true);
        const before = chatGroups().length;
        await expect(applyConfirmed(draft)).resolves.toEqual({ skipped: ["setTranslation: m"], kept: true });
        const saved = server.chat("c", "chat")!.data;
        expect(saved.supaMemoryData).toBe(recoveredSummary);
        expect(saved.message[0]).toMatchObject({ data: "Edited source" });
        expect(saved.message[0].translation).toBeUndefined();
        const kept = await current.journal.listDrafts();
        expect(kept).toMatchObject([
            { target: draft.target, layers: { pending: { value: { ops: [{ op: translation }] } } } },
        ]);
        expect(kept[0].id).not.toBe(draft.id);
        expect(
            chatGroups()
                .slice(before)
                .flatMap((group) => group.ops),
        ).toEqual([expect.objectContaining({ op: "meta", set: { supaMemoryData: recoveredSummary } })]);
    });

    it.each(["supaMemoryData", "hypaV2Data"] as const)(
        "waits for a held refusal reread before retrying a %s draft",
        async (field) => {
            seedChats();
            const current = await boot();
            await flush();
            const value = (text: string) => (field === "supaMemoryData" ? text : hypaMemory(text));
            const draft = await stageChatDraft(current, [{ op: "meta", set: { [field]: value(recoveredSummary) } }]);
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            const { language } = await import("src/lang");
            const read = latch();
            const release = latch();
            releases.push(release.resolve);
            io.fetch = async (path, init) => {
                if (
                    path === "/api/resources/read" &&
                    JSON.parse(init!.body as string).chats?.some((row: { id: string }) => row.id === "chat")
                ) {
                    read.resolve();
                    await release.promise;
                }
                return transport.fetch(path, init);
            };
            server.beforeNextBatch = () => server.writeJobChatMeta("c", "chat", { [field]: value(jobSummary) });

            await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
            await vi.advanceTimersByTimeAsync(1200);
            await read.promise;
            expect(current.chat.findChat(ref())![field]).toEqual(value(recoveredSummary));
            const retry = applyConfirmed(draft);
            // Observe settlement even if a regression returns before the held read.
            const finished = retry.then(
                () => true,
                () => false,
            );
            await drain();
            expect(await current.journal.listDrafts()).toEqual([draft]);
            expect(server.chat("c", "chat")!.data[field]).toEqual(value(jobSummary));

            release.resolve();
            expect(await finished).toBe(true);
            expect(server.chat("c", "chat")!.data[field]).toEqual(value(recoveredSummary));
            expect(await current.journal.listDrafts()).toEqual([]);
        },
    );

    it("keeps the draft when a reread confirms that the last displayed chat is gone", async () => {
        seedChats(["chat"]);
        const current = await boot();
        await flush();
        const draft = await stageChatDraft(current, [{ op: "meta", set: { supaMemoryData: recoveredSummary } }]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { language } = await import("src/lang");
        const list = latch();
        releases.push(list.resolve);
        io.fetch = async (path, init) => {
            if (path === "/api/resources/read" && JSON.parse(init!.body as string).chatSummaryCollections?.length) {
                await list.promise;
            }
            return transport.fetch(path, init);
        };
        const removed = server.chat("c", "chat")!;
        // The replacement first: a chat is deleted for good only while another is outside the trash.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "replacement",
                baseRevision: null,
                ops: [{ op: "create", chat: { ...removed.data, id: "replacement" } }],
            },
        ]);
        server.deleteChatForever("c", "chat");
        current.chat.markChatStale(ref());
        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.unavailable);
        expect(current.chat.findChat(ref())).toBeDefined();
        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.unavailable);
        expect(await current.journal.listDrafts()).toEqual([draft]);
        expect(server.chat("c", "replacement")!.data.supaMemoryData).toBeUndefined();
    });
});

describe("recovery of conditional OOC answers", () => {
    const question: OocExchange = { id: "q", segment: "s", question: "Why?", anchorMessageId: "m", time: 1 };
    const answer = { ...question, answer: "Recovered answer" };
    const winner = { ...question, answer: "First answer" };
    const write = (exchange: OocExchange): ChatOp => ({ op: "meta", merge: { oocLog: { q: exchange } } });
    const savedAnswer: ChatOp = { op: "meta", merge: { oocLog: { q: answer } }, ifOocUnanswered: "q" };

    it("retries only refused exchanges after another tab edits the saved exchange and note", async () => {
        seedChats();
        const questions = { q: question, r: { ...question, id: "r" }, s: { ...question, id: "s" } };
        const answered = (id: keyof typeof questions, text: string) => ({ ...questions[id], answer: text });
        const remote = (oocLog: Record<string, OocExchange>, note?: string) =>
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "chat",
                    baseRevision: server.chat("c", "chat")!.revision,
                    ops: [{ op: "meta", merge: { oocLog }, ...(note === undefined ? {} : { set: { note } }) }],
                },
            ]);
        remote({ ...questions, q: answered("q", "First Q"), s: answered("s", "First S") });
        const current = await boot();
        await flush();
        const recoveredAnswer = (id: keyof typeof questions): ChatOp => ({
            op: "meta",
            ifOocUnanswered: id,
            merge: { oocLog: { [id]: answered(id, `Recovered ${id}`) } },
        });
        const draft = await stageChatDraft(current, [
            recoveredAnswer("q"),
            { op: "meta", set: { note: "Recovered note" } },
            recoveredAnswer("r"),
            recoveredAnswer("s"),
        ]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { language } = await import("src/lang");

        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
        await flush();
        expect(server.chat("c", "chat")!.data).toMatchObject({
            note: "Recovered note",
            oocLog: { q: answered("q", "First Q"), r: answered("r", "Recovered r"), s: answered("s", "First S") },
        });
        remote({ ...questions, r: answered("r", "Newer R") }, "Newer note");
        expect(current.chat.hydrateChat(server.chat("c", "chat")!)).toBe(true);
        const before = chatGroups().length;

        await expect(applyRecoveryDraft(draft)).resolves.toEqual({ skipped: [] });
        expect(server.chat("c", "chat")!.data).toMatchObject({
            note: "Newer note",
            oocLog: { q: answered("q", "Recovered q"), r: answered("r", "Newer R"), s: answered("s", "Recovered s") },
        });
        expect(
            chatGroups()
                .slice(before)
                .flatMap((group) => group.ops),
        ).toEqual([expect.objectContaining(recoveredAnswer("q")), expect.objectContaining(recoveredAnswer("s"))]);
        expect(await current.journal.listDrafts()).toEqual([]);
    });

    function seedQuestion(ids?: string[]) {
        seedChats(ids);
        remoteChat([write(question)]);
    }

    it.each(["answered", "removed"] as const)(
        "keeps the OOC draft when Apply finds that the exchange was %s",
        async (state) => {
            seedQuestion();
            const current = await boot();
            await flush();
            const draft = await stageChatDraft(current, [savedAnswer]);
            remoteChat(state === "answered" ? [write(winner)] : [{ op: "meta", mergeUnset: { oocLog: ["q"] } }]);
            const stored = server.chat("c", "chat");
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            const { language } = await import("src/lang");
            await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
            expect(await current.journal.listDrafts()).toEqual([draft]);
            expect(server.chat("c", "chat")).toEqual(stored);

            await flush();
            await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
            expect(await current.journal.listDrafts()).toEqual([draft]);
        },
    );

    it("retires a draft whose exact OOC answer was saved before the first Apply reply was lost", async () => {
        seedQuestion();
        const current = await boot();
        await flush();
        const draft = await stageChatDraft(current, [savedAnswer]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        loseAnswerAndResends();
        await expectApplyTimeout(() => applyRecoveryDraft(draft));
        const saved = server.chat("c", "chat")!;
        expect(saved.data.oocLog?.q).toEqual(answer);
        expect(await current.journal.listDrafts()).toEqual([draft]);

        // The server answers again: the resend lands as the duplicate it is.
        server.failNext = null;
        await flush();
        await expect(applyRecoveryDraft(draft)).resolves.toEqual({ skipped: [] });
        expect(server.chat("c", "chat")).toEqual(saved);
        expect(await current.journal.listDrafts()).toEqual([]);
    });

    it("retires a mixed draft after retry saves the refused memory and verifies the answer that already landed", async () => {
        seedQuestion();
        const current = await boot();
        await flush();
        const draft = await stageChatDraft(current, [
            { op: "meta", set: { supaMemoryData: "Recovered summary" } },
            savedAnswer,
        ]);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        const { language } = await import("src/lang");
        server.beforeNextBatch = () => server.writeJobChatMeta("c", "chat", { supaMemoryData: "Job summary" });
        await expect(applyRecoveryDraft(draft)).rejects.toThrow(language.recoveryDrafts.notSaved);
        expect(server.chat("c", "chat")!.data).toMatchObject({ supaMemoryData: "Job summary", oocLog: { q: answer } });
        expect(await current.journal.listDrafts()).toEqual([draft]);

        await flush();
        await expect(applyConfirmed(draft)).resolves.toEqual({ skipped: [] });
        expect(server.chat("c", "chat")!.data).toMatchObject({
            supaMemoryData: "Recovered summary",
            oocLog: { q: answer },
        });
        expect(await current.journal.listDrafts()).toEqual([]);
    });

    it("replays an offline answer condition separately from edits that save despite the refusal", async () => {
        seedQuestion();
        const first = await boot();
        await flush();
        await first.chat.ensureChatLoaded(ref());
        first.chat.setChatMeta(ref(), { note: "Offline note" });
        first.chat.mergeChatMeta(ref(), "oocLog", { q: answer }, [], "q");
        first.chat.setChatMeta(ref(), { name: "Offline name" });
        await hideUnsent();
        const second = await reload();

        server.dropNextBatchResponse = true;
        server.beforeNextBatch = () => {
            remoteChat([write(winner)]);
        };
        // The flush resends the lost group after its backoff.
        await settleFlush(second.sync.flushResources());
        await flush();
        const [sent, replay] = chatGroups();
        expect(sent.ops).toEqual([
            expectedMetaEdit({ note: "Offline note" }, { note: "" }),
            savedAnswer,
            expectedMetaEdit({ name: "Offline name" }, { name: "chat" }),
        ]);
        expect(replay).toMatchObject({ groupId: sent.groupId, retry: true });
        expect(server.chat("c", "chat")!.data).toMatchObject({
            name: "Offline name",
            note: "Offline note",
            oocLog: { q: winner },
        });
        expect(await second.journal.readOwn()).toEqual([]);
    });

    it("shows each refusal behind an earlier reload notice and ignores a redelivered receipt", async () => {
        seedQuestion();
        const current = await boot();
        await flush();
        await current.chat.ensureChatLoaded(ref());
        await current.chat.ensureChatLoaded(ref("untouched"));
        const { language } = await import("src/lang");
        const { alertReloadNotice } = await import("./alert");
        const notices = await vi.importActual<typeof import("./alert")>("./alert");
        const show = vi.mocked(alertReloadNotice).mockImplementation(notices.alertReloadNotice);
        const visible = () => get(notices.reloadNotice);
        const dismiss = notices.dismissReloadNotice;
        try {
            notices.alertReloadNotice(language.resourceReloaded);
            current.chat.setChatMeta(ref("untouched"), { supaMemoryData: "Old memory edit" });
            current.chat.mergeChatMeta(ref(), "oocLog", { q: answer }, [], "q");
            server.writeJobChatMeta("c", "untouched", { supaMemoryData: "Job summary" });
            remoteChat([write(winner)]);
            const work = current.chat.takeChatWork(new Set());
            const groups = current.chat.chatWorkBody(work).chats.map((group) => JSON.parse(group));
            const receipt = server.chatBatch(groups);
            current.chat.ackChatWork(work, receipt.chats, receipt.chatOrders);
            expect(show.mock.calls).toEqual([[language.memoryEditRefused], [language.ooc.alreadyAnswered]]);
            notices.alertReloadNotice(language.resourceReloaded);
            notices.alertReloadNotice(language.memoryEditRefused);
            notices.alertReloadNotice(language.ooc.alreadyAnswered);
            expect(visible()).toBe(language.resourceReloaded);
            dismiss();
            expect(visible()).toBe(language.memoryEditRefused);
            dismiss();
            expect(visible()).toBe(language.ooc.alreadyAnswered);
            dismiss();
            expect(visible()).toBeNull();

            const duplicate = server.chatBatch(groups.map((group) => ({ ...group, retry: true })));
            current.chat.ackChatWork(work, duplicate.chats, duplicate.chatOrders);
            expect(visible()).toBeNull();
            expect(server.chat("c", "untouched")!.data.supaMemoryData).toBe("Job summary");
            expect(server.chat("c", "chat")!.data.oocLog?.q).toEqual(winner);
        } finally {
            show.mockReset();
            while (visible() !== null) dismiss();
        }
    });
});

describe("boot recovery of chat lore changes", () => {
    const entry = (comment: string, id?: string) => ({
        key: comment.toLowerCase(),
        secondkey: "",
        insertorder: 100,
        comment,
        content: `${comment} text`,
        mode: "normal" as const,
        alwaysActive: false,
        selective: false,
        ...(id ? { id } : {}),
    });
    const edited = { ...entry("Dragon", "dragon"), content: "Rewritten before the page closed" };
    const castle = entry("Castle", "castle");
    const storedLore = () => server.chat("c", "chat")!.data.localLore;
    const addElsewhere = () =>
        remoteChat([{ op: "meta", set: { localLore: [entry("Dragon"), entry("Tower"), castle] } }]);

    /** Opens the chat, whose entries have no id unless given, on a page that is current. */
    async function openLore(localLore = [entry("Dragon"), entry("Tower")]) {
        seedChats();
        remoteChat([{ op: "meta", set: { localLore } }]);
        const page = await boot();
        await flush();
        await page.chat.ensureChatLoaded(ref());
        return page;
    }

    it.each(["landed", "lost", "changed elsewhere"] as const)(
        "sends a lore change again as it was when its answer was lost with the page: %s",
        async (outcome) => {
            const first = await openLore();
            io.fetch = async (path, init) => {
                if (!batchPath(path)) return transport.fetch(path, init);
                if (outcome === "landed") await transport.fetch(path, init);
                throw new TypeError("Lost answer");
            };
            first.chat.setChatMeta(ref(), { localLore: [edited, entry("Tower")] });
            await vi.advanceTimersByTimeAsync(500);
            await drain();
            io.fetch = transport.fetch;
            if (outcome === "changed elsewhere") addElsewhere();

            const second = await reload();
            await flush();
            const drafts = await second.journal.listDrafts();
            if (outcome !== "changed elsewhere") {
                expect(storedLore()).toEqual([edited, entry("Tower")]);
                expect(drafts).toEqual([]);
                return;
            }
            expect(storedLore()).toEqual([entry("Dragon"), entry("Tower"), castle]);
            expect(drafts).toHaveLength(1);
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            expect(await applyRecoveryDraft(drafts[0])).toEqual({ skipped: [] });
            expect(storedLore()).toEqual([edited, entry("Tower"), castle]);
            expect(await second.journal.listDrafts()).toEqual([]);
        },
    );

    it("keeps an entry saved elsewhere between the boot and the replay of an unsent lore change", async () => {
        const first = await openLore();
        first.chat.setChatMeta(ref(), { localLore: [edited, entry("Tower")] });
        await hideUnsent();
        const second = await reload();
        addElsewhere();
        await flush();
        expect(storedLore()).toEqual([entry("Dragon"), entry("Tower"), castle]);
        expect(await second.journal.listDrafts()).toMatchObject([{ scope: "chat", target: "c\0chat" }]);
    });

    it.each(["sent", "unsent"])(
        "keeps an entry rewritten elsewhere when a new page sends the %s edit of it",
        async (state) => {
            const dragon = entry("Dragon", "dragon");
            const first = await openLore([dragon, entry("Tower")]);
            if (state === "sent")
                io.fetch = async (path, init) =>
                    batchPath(path) ? Promise.reject(new TypeError("Lost")) : transport.fetch(path, init);
            first.chat.setChatMeta(ref(), { localLore: [edited, entry("Tower")] });
            if (state === "sent") {
                await vi.advanceTimersByTimeAsync(500);
                await drain();
                io.fetch = transport.fetch;
            } else await hideUnsent();
            const second = await reload();
            const theirs = [{ ...dragon, content: "Theirs" }, entry("Tower")];
            remoteChat([{ op: "meta", set: { localLore: theirs } }]);
            await flush();
            expect(storedLore()).toEqual(theirs);
            expect(await second.journal.listDrafts()).toMatchObject([{ scope: "chat", target: "c\0chat" }]);
        },
    );

    it("keeps an entry rewritten elsewhere when an earlier build's row holds the whole list beside another field", async () => {
        const dragon = entry("Dragon", "dragon");
        const theirs = { ...dragon, content: "Theirs" };
        seedChats();
        remoteChat([{ op: "meta", set: { localLore: [dragon] } }]);
        const op = { op: "meta" as const, set: { localLore: [edited], note: "Typed" } };
        const { page } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                pending: {
                    baseRevision: server.chat("c", "chat")!.revision,
                    groupId: "whole-list",
                    ops: [{ op, before: { value: { localLore: [dragon], note: "" } } }],
                },
            },
        });
        const current = await boot(page);
        remoteChat([{ op: "meta", set: { localLore: [theirs] } }]);
        await flush();
        expect(storedLore()).toEqual([theirs]);
        expect(await current.journal.listDrafts()).toMatchObject([{ scope: "chat", target: "c\0chat" }]);
    });
});

describe("boot recovery of the author's note and the chat name", () => {
    const typed = { name: "Named before the page closed", note: "Typed before the page closed" };
    const elsewhere = { name: "Named on the other device", note: "Typed on the other device" };
    const stored = () => {
        const { name, note } = server.chat("c", "chat")!.data;
        return { name, note };
    };
    async function openChat() {
        seedChats();
        const page = await boot();
        await flush();
        await page.chat.ensureChatLoaded(ref());
        return page;
    }

    it.each(["lost", "lost, changed elsewhere", "landed, changed elsewhere"] as const)(
        "sends an edit again whose save had no answer when the page closed: %s",
        async (outcome) => {
            const first = await openChat();
            io.fetch = async (path, init) => {
                if (!batchPath(path)) return transport.fetch(path, init);
                if (outcome.startsWith("landed")) await transport.fetch(path, init);
                throw new TypeError("Lost answer");
            };
            first.chat.setChatMeta(ref(), typed);
            await vi.advanceTimersByTimeAsync(500);
            await drain();
            io.fetch = transport.fetch;
            if (outcome !== "lost") remoteChat([{ op: "meta", set: elsewhere }]);

            const second = await reload();
            await flush();
            expect(stored()).toEqual(outcome === "lost" ? typed : elsewhere);
            const drafts = await second.journal.listDrafts();
            if (outcome !== "lost, changed elsewhere") {
                expect(drafts).toEqual([]);
                return;
            }
            expect(drafts).toHaveLength(1);
            const { recoveryDraftReplacements } = await import("./storage/journalRecovery");
            const { language } = await import("src/lang");
            const { names } = await recoveryDraftReplacements(drafts[0]);
            expect(names.sort()).toEqual([language.authorNote, language.openChat.name]);
            expect(await applyConfirmed(drafts[0])).toEqual({ skipped: [] });
            expect(stored()).toEqual(typed);
            expect(await second.journal.listDrafts()).toEqual([]);
        },
    );

    it("keeps what was saved elsewhere between the boot and the replay of an unsent edit", async () => {
        const first = await openChat();
        first.chat.setChatMeta(ref(), typed);
        await hideUnsent();
        const second = await reload();
        remoteChat([{ op: "meta", set: elsewhere }]);
        await flush();
        expect(stored()).toEqual(elsewhere);
        expect(await second.journal.listDrafts()).toMatchObject([{ scope: "chat", target: "c\0chat" }]);
    });
});

describe("boot recovery of HypaV3 memory", () => {
    const summary = (text: string) => ({ text, chatMemos: ["m"], isImportant: false });
    const memory = (...texts: string[]) => ({ summaries: texts.map(summary) });

    it.each(["sent", "unsent"])(
        "keeps summaries corrected elsewhere, and Apply of the %s older list writes nothing",
        async (state) => {
            seedChats();
            remoteChat([{ op: "meta", set: { memoryMode: "hypaV3", hypaV3Data: memory("One", "Two") } }]);
            const first = await boot();
            await flush();
            await first.chat.ensureChatLoaded(ref());
            if (state === "sent")
                io.fetch = async (path, init) =>
                    batchPath(path) ? Promise.reject(new TypeError("Lost")) : transport.fetch(path, init);
            first.chat.setChatMeta(ref(), { hypaV3Data: memory("One, typed before the page closed", "Two") });
            if (state === "sent") {
                await vi.advanceTimersByTimeAsync(500);
                await drain();
                io.fetch = transport.fetch;
            } else await hideUnsent();
            const second = await reload();
            const corrected = memory("One, corrected there");
            remoteChat([{ op: "meta", set: { hypaV3Data: corrected } }]);
            await flush();
            expect(server.chat("c", "chat")!.data.hypaV3Data).toEqual(corrected);
            const drafts = await second.journal.listDrafts();
            expect(drafts).toHaveLength(1);

            const before = plain(server.chat("c", "chat"));
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            expect(await applyRecoveryDraft(drafts[0])).toEqual({
                skipped: ["meta: hypaV3Data"],
                kept: true,
                applied: false,
            });
            expect(server.chat("c", "chat")).toEqual(before);
            expect(second.chat.findChat(ref())!.hypaV3Data).toEqual(corrected);
            expect(await second.journal.listDrafts()).toEqual(drafts);
        },
    );

    it("applies a recovered list when only a reply's metrics changed since", async () => {
        seedChats();
        const metrics = {
            lastImportantSummaries: [0],
            lastRecentSummaries: [],
            lastSimilarSummaries: [],
            lastRandomSummaries: [],
        };
        remoteChat([{ op: "meta", set: { memoryMode: "hypaV3", hypaV3Data: memory("One") } }]);
        const first = await boot();
        await flush();
        await first.chat.ensureChatLoaded(ref());
        first.chat.setChatMeta(ref(), { hypaV3Data: memory("One, typed before the page closed") });
        await hideUnsent();
        remoteChat([{ op: "meta", set: { hypaV3Data: { ...memory("One"), metrics } } }]);
        const second = await reload();
        await flush();
        const drafts = await second.journal.listDrafts();
        expect(drafts).toHaveLength(1);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        expect(await applyRecoveryDraft(drafts[0])).toEqual({ skipped: [] });
        expect(server.chat("c", "chat")!.data.hypaV3Data).toEqual(memory("One, typed before the page closed"));
        expect(await second.journal.listDrafts()).toEqual([]);
    });
});

describe("boot recovery of single list ids", () => {
    it.each(["unchanged", "landed", "changed elsewhere"])(
        "puts an unsent bookmark change on the list as stored: %s",
        async (state) => {
            const bookmarks = () => server.chat("c", "chat")!.data.bookmarks;
            seedChats();
            remoteChat([{ op: "meta", set: { bookmarks: ["a", "b"] } }]);
            const first = await boot();
            await flush();
            await first.chat.ensureChatLoaded(ref());
            first.chat.patchChatList(ref(), "bookmarks", ["c"], ["a"]);
            await hideUnsent();
            if (state === "landed") remoteChat([{ op: "meta", set: { bookmarks: ["b", "c"] } }]);
            if (state === "changed elsewhere") remoteChat([{ op: "meta", set: { bookmarks: ["a", "b", "x"] } }]);
            const second = await reload();
            await flush();
            const drafts = await second.journal.listDrafts();
            if (state !== "changed elsewhere") {
                expect(bookmarks()).toEqual(["b", "c"]);
                expect(drafts).toEqual([]);
                return;
            }
            expect(bookmarks()).toEqual(["a", "b", "x"]);
            expect(drafts).toHaveLength(1);
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            expect(await applyRecoveryDraft(drafts[0])).toEqual({ skipped: [] });
            expect(bookmarks()).toEqual(["b", "x", "c"]);
            expect(await second.journal.listDrafts()).toEqual([]);
        },
    );
});

describe("boot recovery of chat work", () => {
    it("drafts a candidate selection with a multi-message removal on an unchanged chat", async () => {
        seedChats();
        remoteChat([
            {
                op: "append",
                anchor: { end: true },
                messages: [
                    { chatId: "question", role: "user", data: "Question" },
                    {
                        chatId: "reply",
                        role: "char",
                        data: "First reply",
                        candidates: [
                            { id: "first", data: "First reply" },
                            { id: "second", data: "Second reply" },
                        ],
                        selected: 0,
                    },
                ],
            },
        ]);
        const stored = server.chat("c", "chat")!;
        const reply = stored.data.message.at(-1)!;
        expect(reply.candidates?.map(({ id }) => id)).toEqual(["first", "second"]);
        const { page, row } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                pending: {
                    baseRevision: stored.revision,
                    groupId: "unanswered-selection",
                    ops: [
                        {
                            op: {
                                op: "selectCandidate",
                                messageId: "reply",
                                candidateId: "second",
                                expect: { candidatesRevision: reply.candidatesRevision ?? 0 },
                            },
                        },
                        { op: { op: "remove", ids: ["m", "n"] } },
                    ],
                },
            },
        });

        await boot(page);
        await flush();
        expect(chatGroups()).toEqual([]);
        expect(server.chat("c", "chat")).toEqual(stored);
        expect(await page.journal.listDrafts()).toMatchObject([
            { scope: "chat", target: row.target, layers: row.layers },
        ]);
        expect(await page.journal.readOwn()).toEqual([]);
    });

    it("keeps an unanswered order as a draft when the server has a different newer order", async () => {
        seedChats(["a", "b", "c"]);
        const baseRevision = server.order("c")!.revision;
        const remoteIds = ["c", "b", "a"];
        const { page, row } = await stageBootWrite({
            scope: "order",
            target: "c",
            layers: { sent: { baseRevision, ids: ["b", "a", "c"] } },
        });
        server.store.applyChanges({ chatOrders: [{ characterId: "c", baseRevision, ids: remoteIds }] });

        await boot(page);
        await flush();
        expect(chatOrders()).toEqual([]);
        expect(page.chat.chatList("c").map(({ id }) => id)).toEqual(remoteIds);
        expect(server.order("c")?.ids).toEqual(remoteIds);
        expect(await page.journal.listDrafts()).toMatchObject([{ scope: "order", target: "c", layers: row.layers }]);
        expect(await page.journal.readOwn()).toEqual([]);
    });

    it("keeps both chat layers when the journal cannot preserve the dependent edit as a draft", async () => {
        seedChats();
        const baseRevision = server.chat("c", "chat")!.revision;
        const { page, row } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                resend: {
                    baseRevision,
                    groupId: "sent-edit",
                    seq: 1,
                    inDoubt: true,
                    ops: [{ op: "setText", id: "m", text: "sent" }],
                },
                pending: {
                    baseRevision,
                    groupId: "dependent-edit",
                    ops: [{ op: { op: "setText", id: "m", text: "next" }, before: { value: "sent" } }],
                },
            },
        });
        const move = vi.spyOn(page.journal, "moveToDrafts").mockResolvedValueOnce([null]);

        await boot(page);
        await flush();
        expect(move).toHaveBeenCalledExactlyOnceWith([
            { epoch: row.epoch, scope: "chat", target: row.target, version: row.version, layers: ["pending"] },
        ]);
        expect(chatGroups()).toEqual([]);
        expect(await page.journal.readOwn()).toEqual([row]);
    });

    type Page = Awaited<ReturnType<typeof openPage>>;
    const lore = (comment: string, content: string, id?: string) => ({
        key: "",
        secondkey: "",
        insertorder: 100,
        comment,
        content,
        mode: "normal" as const,
        alwaysActive: true,
        selective: false,
        ...(id ? { id } : {}),
    });
    const summary = (text: string) => ({ text, chatMemos: ["m"], isImportant: false });
    const memo = { text: "stored", createdAt: 1, updatedAt: 1 };
    /** What a crash left unsaved on the `stored` fields, and the next edit, made from what the page shows. */
    const changes: Record<
        "note" | "chat name" | "HypaV3 summary" | "lore entry" | "memo",
        {
            stored: Partial<Chat>;
            left: Omit<Extract<ChatOp, { op: "meta" }>, "op">;
            type: (page: Page, chat: DeepReadonly<Chat>) => unknown;
            saved: object;
        }
    > = {
        note: {
            stored: { note: "stored" },
            left: { set: { note: "stored, recovered" } },
            type: (page, { note }) => page.chat.setChatMeta(ref(), { note: `${note}, typed` }),
            saved: { note: "stored, recovered, typed" },
        },
        "chat name": {
            stored: { name: "stored" },
            left: { set: { name: "stored, recovered" } },
            type: (page, { name }) => page.chat.setChatMeta(ref(), { name: `${name}, typed` }),
            saved: { name: "stored, recovered, typed" },
        },
        "HypaV3 summary": {
            stored: { hypaV3Data: { summaries: [summary("stored"), summary("other")] } },
            left: { set: { hypaV3Data: { summaries: [summary("stored, recovered"), summary("other")] } } },
            type: (page, { hypaV3Data }) =>
                page.chat.setChatMeta(ref(), {
                    hypaV3Data: { summaries: [hypaV3Data!.summaries[0], summary("other, typed")] },
                }),
            saved: { hypaV3Data: { summaries: [summary("stored, recovered"), summary("other, typed")] } },
        },
        "lore entry": {
            stored: { localLore: [lore("Castle", "stored"), lore("Tower", "other")] },
            left: { set: { localLore: [lore("Castle", "stored, recovered", "a"), lore("Tower", "other")] } },
            type: (page, { localLore }) =>
                page.chat.setChatMeta(ref(), { localLore: [localLore[0], lore("Tower", "other, typed", "b")] }),
            saved: {
                localLore: [lore("Castle", "stored, recovered", "a"), lore("Tower", "other, typed", "b")],
            },
        },
        memo: {
            stored: { memos: { a: memo, b: memo } },
            left: { merge: { memos: { a: { ...memo, text: "stored, recovered" } } } },
            type: async (_page, { memos }) =>
                (await import("./chatMemos")).saveChatMemo(ref(), "a", `${memos!.a.text}, typed`),
            saved: { memos: { a: { text: "stored, recovered, typed" }, b: memo } },
        },
    };

    describe.each(["waits", "is on its way"] as const)("while a change sent before the crash %s", (state) => {
        it.each(Object.keys(changes) as (keyof typeof changes)[])(
            "starts the next edit in the opened chat from the recovered %s",
            async (name) => {
                const { stored, left, type, saved } = changes[name];
                seedChats();
                remoteChat([{ op: "meta", set: stored }]);
                const { page } = await stageBootWrite({
                    scope: "chat",
                    target: "c\0chat",
                    layers: {
                        resend: {
                            ops: [{ op: "meta", ...left }],
                            baseRevision: server.chat("c", "chat")!.revision,
                            groupId: "sent",
                            seq: 1,
                            inDoubt: true,
                        },
                    },
                });
                await boot(page);
                if (state === "is on its way") {
                    server.holdNextBatch = true;
                    await vi.advanceTimersByTimeAsync(500);
                    await drain();
                }
                await page.chat.ensureChatWindowLoaded(ref());
                // Left out of the window, never held in part.
                expect(page.chat.findChat(ref())!.memos).toBeUndefined();
                await page.chat.ensureChatMetaLoaded(ref(), ["memos"]);
                await type(page, page.chat.findChat(ref())!);
                server.releaseBatch?.();
                await drain();
                await flush();
                expect(server.chat("c", "chat")!.data).toMatchObject(saved);
                expect(await page.journal.listDrafts()).toEqual([]);
                expect(await page.journal.readOwn()).toEqual([]);
            },
        );
    });

    it.each(Object.keys(changes) as (keyof typeof changes)[])(
        "keeps the recovered %s of a chat changed elsewhere, and files an edit made on the older one",
        async (name) => {
            const { stored, left, type } = changes[name];
            seedChats();
            remoteChat([{ op: "meta", set: stored }]);
            const { page } = await stageBootWrite({
                scope: "chat",
                target: "c\0chat",
                layers: {
                    resend: {
                        ops: [{ op: "meta", ...left }],
                        baseRevision: server.chat("c", "chat")!.revision,
                        groupId: "sent",
                        seq: 1,
                        inDoubt: true,
                    },
                },
            });
            // The page does not show a recovered value in a chat that another device changed meanwhile.
            remoteChat([{ op: "setText", id: "n", text: "remote edit" }]);
            await boot(page);
            server.holdNextBatch = true;
            await vi.advanceTimersByTimeAsync(500);
            await drain();
            await page.chat.ensureChatLoaded(ref());
            await type(page, page.chat.findChat(ref())!);
            server.releaseBatch!();
            await drain();
            await flush();
            const saved = JSON.stringify(server.chat("c", "chat")!.data);
            expect(saved).toContain("stored, recovered");
            expect(saved).not.toContain("typed");
            const drafts = await page.journal.listDrafts();
            expect(drafts).toMatchObject([{ scope: "chat", target: "c\0chat" }]);
            expect(JSON.stringify(drafts)).toContain("typed");
            expect(await page.journal.readOwn()).toEqual([]);
        },
    );

    describe("while a chat cannot be read", () => {
        const pendingEdit = (
            chatId: string,
            text: string,
            ops: JournalChatOp[] = [{ op: { op: "setText", id: "m", text }, before: { value: "before" } }],
        ) => ({
            scope: "chat" as const,
            target: `c\0${chatId}`,
            layers: {
                pending: { baseRevision: server.chat("c", chatId)!.revision, groupId: `unsent-${chatId}`, ops },
            },
        });
        const chatRow = async (page: Awaited<ReturnType<typeof openPage>>, chatId = "chat") =>
            (await page.journal.readOwn()).filter(({ target }) => target === `c\0${chatId}`);

        /** The page a crash left with unsent edits, where whole reads of "chat" go through `read` first. */
        async function crashedPage(read: () => Promise<unknown> | void, ops?: JournalChatOp[]) {
            const reached = latch();
            const ui = server.record("ui", "main")!;
            const page = await openPage();
            expect(await page.journal.start()).toBe(true);
            const epoch = server.store.epoch();
            const theme = JSON.stringify({ ...plain(ui.data), theme: "recovered theme" });
            expect(
                await writeEntries(page.journal, [
                    { ...pendingEdit("chat", "waiting edit", ops), epoch, version: page.journal.nextVersion() },
                    { ...pendingEdit("other", "quick edit"), epoch, version: page.journal.nextVersion() },
                    {
                        epoch,
                        scope: "record",
                        target: "ui\0main",
                        version: page.journal.nextVersion(),
                        layers: { latest: { op: "update", baseRevision: ui.revision, text: theme } },
                    },
                ]),
            ).toEqual(["written", "written", "written"]);
            io.fetch = async (path, init) => {
                const chats = path === "/api/resources/read" ? JSON.parse(init!.body as string).chats : undefined;
                if (chats?.some(({ id }: { id: string }) => id === "chat")) {
                    reached.resolve();
                    await read();
                }
                return transport.fetch(path, init);
            };
            return { page, reached: reached.promise };
        }

        it.each(["fails", "hangs"] as const)(
            "recovers every other edit at the start and that chat's edit once its read works again (%s)",
            async (kind) => {
                seedChats(["chat", "other"]);
                const answer = latch();
                releases.push(answer.resolve);
                let reachable = false;
                const { page, reached } = await crashedPage(() => {
                    if (reachable) return;
                    if (kind === "hangs") return answer.promise;
                    throw new TypeError("Failed to fetch");
                });
                const [waiting] = await chatRow(page);
                const loading = page.loadData();
                await reached;
                await vi.advanceTimersByTimeAsync(5000);
                await loading;

                expect(get(page.stores.loadedStore)).toBe(true);
                expect(page.settings.ui.theme).toBe("recovered theme");
                await flush();
                expect(server.record("ui", "main")!.data.theme).toBe("recovered theme");
                expect(server.texts("c", "other")).toEqual(["quick edit", "second"]);
                expect(await chatRow(page)).toEqual([waiting]);
                expect(page.recoveryDrafts.entries).toEqual([]);
                expect(page.recoveryDrafts.waiting).toBe(1);

                reachable = true;
                answer.resolve();
                await vi.advanceTimersByTimeAsync(60_000);
                await drain();
                await flush();
                expect(server.texts("c", "chat")).toEqual(["waiting edit", "second"]);
                expect(await page.journal.readOwn()).toEqual([]);
                expect(await page.journal.listDrafts()).toEqual([]);
                expect(page.recoveryDrafts.waiting).toBe(0);
            },
        );

        it.each(["edited here", "changed on another device"] as const)(
            "keeps the waiting edit as a draft when its chat was meanwhile %s",
            async (change) => {
                seedChats(["chat", "other"]);
                let reachable = false;
                const { page } = await crashedPage(() => {
                    if (!reachable) throw new TypeError("Failed to fetch");
                });
                const [waiting] = await chatRow(page);
                await boot(page);
                await flush();
                expect(await chatRow(page)).toEqual([waiting]);

                reachable = true;
                if (change === "edited here") {
                    await page.chat.ensureChatLoaded(ref());
                    page.chat.setMessageText(ref(), "m", "typed again");
                } else remoteChat([{ op: "meta", set: { note: "remote note" } }]);
                await vi.advanceTimersByTimeAsync(60_000);
                await drain();
                await flush();
                expect(server.texts("c", "chat")[0]).toBe(change === "edited here" ? "typed again" : "before");
                expect(page.recoveryDrafts.entries).toMatchObject([
                    { scope: "chat", target: waiting.target, changedAt: waiting.createdAt, layers: waiting.layers },
                ]);
                expect(await page.journal.listDrafts()).toHaveLength(1);
                expect(await page.journal.readOwn()).toEqual([]);
                expect(page.recoveryDrafts.waiting).toBe(0);
            },
        );

        it("keeps another device's newer note when this page read the whole chat before it", async () => {
            seedChats(["chat", "other"]);
            let reachable = false;
            const { page } = await crashedPage(() => {
                if (!reachable) throw new TypeError("Failed to fetch");
            }, [{ op: { op: "meta", set: { note: "waiting note" } }, before: { value: { note: "" } } }]);
            const [waiting] = await chatRow(page);
            await boot(page);
            await flush();
            reachable = true;
            await page.chat.ensureChatLoaded(ref());
            // The page gets no word of this change.
            remoteChat([{ op: "meta", set: { note: "newer note" } }]);
            await vi.advanceTimersByTimeAsync(60_000);
            await drain();
            await flush();
            expect(server.chat("c", "chat")!.data.note).toBe("newer note");
            expect(page.chat.findChat(ref())!.note).toBe("newer note");
            expect(await page.journal.listDrafts()).toMatchObject([{ target: waiting.target, layers: waiting.layers }]);
            expect(await page.journal.readOwn()).toEqual([]);
        });

        describe("and its waiting change is recovered later", () => {
            /** Types on once the change is on its way to the server; `release` lets it through. */
            async function typeOn(
                name: keyof typeof changes,
                others: JournalChatOp[] = [],
                first?: (page: Page) => void,
            ) {
                const { stored, left, type } = changes[name];
                seedChats(["chat", "other"]);
                remoteChat([{ op: "meta", set: stored }]);
                let reachable = false;
                const { page } = await crashedPage(() => {
                    if (!reachable) throw new TypeError("Failed to fetch");
                }, [...others, { op: { op: "meta", ...left }, before: { value: stored } }]);
                await boot(page);
                await flush();
                reachable = true;
                await page.chat.ensureChatLoaded(ref());
                server.holdNextBatch = true;
                await vi.advanceTimersByTimeAsync(5500);
                await drain();
                first?.(page);
                await type(page, page.chat.findChat(ref())!);
                return page;
            }
            async function release() {
                server.releaseBatch!();
                await drain();
                await flush();
            }

            it.each(Object.keys(changes) as (keyof typeof changes)[])(
                "starts the next edit from the recovered %s while that is still being saved",
                async (name) => {
                    const page = await typeOn(name);
                    await release();
                    expect(server.chat("c", "chat")!.data).toMatchObject(changes[name].saved);
                    expect(await page.journal.listDrafts()).toEqual([]);
                    expect(await page.journal.readOwn()).toEqual([]);
                },
            );

            it("keeps what was typed on the recovered note in the same draft when the server refuses that", async () => {
                const page = await typeOn("note", [
                    { op: expectedTextEdit("m", "before", "waiting edit"), before: { value: "before" } },
                ]);
                remoteChat([{ op: "setText", id: "m", text: "remote edit" }]);
                await release();
                expect(server.texts("c", "chat")[0]).toBe("remote edit");
                expect(page.chat.findChat(ref())!.note).toBe("stored");
                const drafts = await page.journal.listDrafts();
                expect(drafts).toHaveLength(1);
                expect(await applyConfirmed(drafts[0])).toEqual({ skipped: [] });
                expect(server.chat("c", "chat")!.data).toMatchObject(changes.note.saved);
            });

            it("saves what was typed on the recovered note while a reply that started meanwhile runs", async () => {
                const page = await typeOn("note", [], ({ chat }) => {
                    server.lock!.addToken("job");
                    server.lock!.acquire(
                        { characterId: "c", chatId: "chat", messageId: "n" },
                        { jobId: "job", generationId: "reply", token: "job" },
                    );
                    const streaming = [{ messageId: "n", generationId: "reply", seq: 0 }];
                    chat.noteRemoteStreaming([{ characterId: "c", id: "chat", streaming }]);
                });
                await release();
                expect(server.chat("c", "chat")!.data).toMatchObject(changes.note.saved);
                expect(page.chat.findChat(ref())).toMatchObject(changes.note.saved);
                expect(await page.journal.listDrafts()).toEqual([]);
            });
        });

        it("journals edits made after a failed recovery beside the older ones it left", async () => {
            seedChats(["chat", "other"]);
            const { page } = await crashedPage(() => {});
            const old = await page.journal.readOwn();
            const stalled = latch();
            const release = latch();
            releases.push(release.resolve);
            vi.spyOn(page.journal, "listDrafts").mockImplementationOnce(async () => {
                stalled.resolve();
                await release.promise;
                return [];
            });
            const loading = page.loadData();
            await stalled.promise;
            await vi.advanceTimersByTimeAsync(5000);
            await loading;
            expect(await page.journal.readOwn()).toEqual(old);
            expect(page.recoveryDrafts.waiting).toBe(3);

            await page.chat.ensureChatLoaded(ref());
            page.settings.ui.theme = "typed since";
            page.chat.setMessageText(ref(), "m", "typed since");
            const rows = await hideUnsent();
            const row = (target: string, from = rows) => from.find((entry) => entry.target === target)!;
            expect(JSON.stringify(row("ui\0main").layers)).toContain("typed since");
            expect(JSON.stringify(row("c\0chat").layers)).toContain("typed since");
            expect(row("c\0other")).toEqual(row("c\0other", old));
            const displaced = ["ui\0main", "c\0chat"].map((target) => {
                const { layers, createdAt: changedAt } = row(target, old);
                return expect.objectContaining({ target, layers, changedAt });
            });
            expect(await page.journal.listDrafts()).toEqual(expect.arrayContaining(displaced));
            expect(page.recoveryDrafts.entries).toHaveLength(2);
            expect(page.recoveryDrafts.waiting).toBe(1);

            // The page is lost once more before anything was saved.
            const second = await reload();
            await flush();
            expect(server.record("ui", "main")!.data.theme).toBe("typed since");
            expect(server.texts("c", "chat")[0]).toBe("typed since");
            expect(server.texts("c", "other")[0]).toBe("quick edit");
            expect(second.recoveryDrafts.entries).toEqual(expect.arrayContaining(displaced));
        });

        it("drops the waiting edit when its chat turns out to hold it already", async () => {
            seedChats(["chat", "other"]);
            let reachable = false;
            const { page } = await crashedPage(() => {
                if (!reachable) throw new TypeError("Failed to fetch");
            });
            await boot(page);
            await flush();
            remoteChat([{ op: "setText", id: "m", text: "waiting edit" }]);
            reachable = true;
            await vi.advanceTimersByTimeAsync(60_000);
            await drain();
            expect(await page.journal.readOwn()).toEqual([]);
            expect(await page.journal.listDrafts()).toEqual([]);
            expect(page.recoveryDrafts.waiting).toBe(0);
        });

        it.each(["at the start", "only later"] as const)(
            "recovers an older build's chat deletion and its order together when the chat can be read %s",
            async (when) => {
                seedChats(["chat", "a", "b"]);
                const epoch = server.store.epoch();
                const page = await openPage();
                expect(await page.journal.start()).toBe(true);
                expect(
                    await writeEntries(page.journal, [
                        {
                            epoch,
                            scope: "chat",
                            target: "c\0chat",
                            version: page.journal.nextVersion(),
                            layers: {
                                pending: {
                                    baseRevision: server.chat("c", "chat")!.revision,
                                    groupId: "old-delete",
                                    delete: true,
                                    ops: [{ op: { op: "delete" } }],
                                },
                            },
                        },
                        {
                            epoch,
                            scope: "order",
                            target: "c",
                            version: page.journal.nextVersion(),
                            layers: { latest: { baseRevision: server.order("c")!.revision, ids: ["b", "a"] } },
                        },
                    ]),
                ).toEqual(["written", "written"]);
                const rows = await page.journal.readOwn();
                let reachable = when === "at the start";
                io.fetch = (path, init) => {
                    if (!reachable && path === "/api/resources/read")
                        return Promise.reject(new TypeError("Failed to fetch"));
                    return transport.fetch(path, init);
                };
                await boot(page);
                const ids = () => page.chat.chatList("c").map(({ id }) => id);
                if (reachable) {
                    expect(ids()).toEqual(["b", "a"]);
                    expect(page.recoveryDrafts.entries).toEqual([]);
                    return;
                }
                expect(await page.journal.readOwn()).toEqual(rows);
                reachable = true;
                await vi.advanceTimersByTimeAsync(60_000);
                await drain();
                // The chat is back in the list by then, so nothing is removed without asking.
                expect(ids()).toEqual(["chat", "a", "b"]);
                expect(await page.journal.listDrafts()).toEqual(
                    expect.arrayContaining(rows.map(({ scope, layers }) => expect.objectContaining({ scope, layers }))),
                );
                expect(await page.journal.readOwn()).toEqual([]);
            },
        );
    });

    it("automatically refreshes the displayed chat after an undispatched text edit is recovered and saved", async () => {
        seedChats();
        const edit = { op: "setText" as const, id: "m", text: "recovered text" };
        const { page } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                pending: {
                    baseRevision: server.chat("c", "chat")!.revision,
                    groupId: "unsent-edit",
                    ops: [{ op: edit, before: { value: "before" } }],
                },
            },
        });

        await boot(page);
        expect(page.chat.findChat(ref())?.message[0].data).toBe("before");
        await flush();
        expect(server.texts("c", "chat")).toEqual([edit.text, "second"]);
        expect(page.chat.findChat(ref())?.message[0].data).toBe(edit.text);
    });

    /** Opens a page whose first save, `op` on message `n` from the closed page, waits for the server's answer. */
    async function openWhileOnItsWay(op: ChatOp) {
        const { page } = await stageBootWrite({
            scope: "chat",
            target: "c\0chat",
            layers: {
                resend: {
                    ops: [op],
                    baseRevision: server.chat("c", "chat")!.revision,
                    groupId: "sent",
                    seq: 1,
                    inDoubt: true,
                },
            },
        });
        await boot(page);
        server.holdNextBatch = true;
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        await page.chat.ensureChatLoaded(ref());
        return page;
    }

    it.each([
        ["edit", "save"],
        ["edit", "read after its save"],
        ["switch of rerolls", "save"],
        ["switch of rerolls", "read after its save"],
    ])(
        "deletes a message whose %s from the closed page shows after the %s, and keeps the note",
        async (left, until) => {
            seedChats();
            const rerolls = [
                { id: "one", data: "second" },
                { id: "two", data: "another" },
            ];
            remoteChat([{ op: "patchMessage", id: "n", set: { candidates: rerolls, selected: 0 } }]);
            const { candidatesRevision = 0 } = server.chat("c", "chat")!.data.message[1];
            const page = await openWhileOnItsWay(
                left === "edit"
                    ? { op: "setText", id: "n", text: "edited" }
                    : { op: "selectCandidate", messageId: "n", candidateId: "two", expect: { candidatesRevision } },
            );
            const read = latch();
            if (until !== "save") {
                const fetch = io.fetch!;
                io.fetch = async (path, init) => {
                    if (path === "/api/resources/read") await read.promise;
                    return fetch(path, init);
                };
                server.releaseBatch!();
                await drain();
            }
            expect(page.chat.findChat(ref())!.message[1].data).toBe("second");
            await page.chat.removeMessages(ref(), ["n"]);
            page.chat.setChatMeta(ref(), { note: "typed" });
            if (until === "save") server.releaseBatch!();
            read.resolve();
            await drain();
            await flush();
            expect(server.texts("c", "chat")).toEqual(["before"]);
            expect(server.chat("c", "chat")!.data.note).toBe("typed");
            expect(await page.journal.listDrafts()).toEqual([]);
        },
    );

    it("refuses a delete of that message like any other once the read has shown the edit", async () => {
        seedChats();
        const page = await openWhileOnItsWay({ op: "setText", id: "n", text: "edited" });
        server.releaseBatch!();
        await drain();
        await flush();
        expect(page.chat.findChat(ref())!.message[1].data).toBe("edited");

        // A save on an older revision leaves the chat waiting for the next read, with an unseen text on the server.
        remoteChat([{ op: "setText", id: "n", text: "edited elsewhere" }]);
        const read = latch();
        const fetch = io.fetch!;
        io.fetch = async (path, init) => {
            if (path === "/api/resources/read") await read.promise;
            return fetch(path, init);
        };
        page.chat.setChatMeta(ref(), { note: "typed" });
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        expect(server.chat("c", "chat")!.data.note).toBe("typed");
        await page.chat.removeMessages(ref(), ["n"]);
        await vi.advanceTimersByTimeAsync(500);
        read.resolve();
        await drain();
        await flush();
        expect(server.texts("c", "chat")).toEqual(["before", "edited elsewhere"]);
    });

    it("keeps the closed page's edit when a plugin rewrites the text from before it", async () => {
        seedChats();
        const page = await openWhileOnItsWay({ op: "setText", id: "n", text: "edited" });
        page.chat.patchMessage(ref(), "n", { data: "second, rewritten" });
        server.releaseBatch!();
        await drain();
        await flush();
        expect(server.texts("c", "chat")).toEqual(["before", "edited"]);
        expect(JSON.stringify(await page.journal.listDrafts())).toContain("second, rewritten");
    });

    it("retries a remembered group with its original request and hands the settled chat to the new journal", async () => {
        seedChats();
        const first = await boot();
        await flush();
        await first.chat.ensureChatLoaded(ref());
        const baseRevision = server.chat("c", "chat")!.revision;
        const edit = expectedTextEdit("m", "before", "sent text");
        server.requests.length = 0;
        let earlierAnswer: unknown;
        io.fetch = async (path, init) => {
            const answer = await transport.fetch(path, init);
            if (batchPath(path)) {
                earlierAnswer = await answer.json();
                throw new TypeError("Lost committed answer");
            }
            return answer;
        };
        first.chat.setMessageText(ref(), "m", edit.text);
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        const original = plain(chatGroups()[0]);
        expect(original).toEqual({
            characterId: "c",
            chatId: "chat",
            groupId: expect.any(String),
            baseRevision,
            ops: [edit],
        });
        expect(await first.journal.readOwn()).toMatchObject([
            {
                scope: "chat",
                layers: {
                    resend: {
                        value: {
                            groupId: original.groupId,
                            baseRevision,
                            ops: [edit],
                        },
                    },
                },
            },
        ]);
        // Applying this setText a second time would clobber a later edit; an append would not prove deduplication.
        remoteChat([{ op: "setText", id: "m", text: "remote after commit" }]);
        const current = plain(server.chat("c", "chat"));
        const answers: unknown[] = [];
        io.fetch = async (path, init) => {
            const answer = await transport.fetch(path, init);
            if (batchPath(path)) answers.push(await answer.clone().json());
            return answer;
        };
        const second = await reload();
        expect(chatReads()).toEqual([]);
        await flush();
        expect(chatGroups()).toEqual([{ ...original, retry: true }]);
        expect(answers).toEqual([earlierAnswer]);
        expect(server.chat("c", "chat")).toEqual(current);
        expect(await second.journal.readOwn()).toEqual([]);
        expect(second.recoveryDrafts.entries).toEqual([]);

        await second.chat.ensureChatLoaded(ref());
        second.chat.setMessageText(ref(), "m", "edited on the new page");
        const rows = await hideUnsent();
        expect(rows).toMatchObject([
            {
                scope: "chat",
                target: "c\0chat",
                layers: {
                    pending: {
                        value: {
                            baseRevision: current!.revision,
                            ops: [
                                {
                                    op: { op: "setText", id: "m", text: "edited on the new page" },
                                    before: { value: "remote after commit" },
                                },
                            ],
                        },
                    },
                },
            },
        ]);
    });

    it.each(["before", "landed", "remote", "stale message", "missing message"] as const)(
        "checks an unloaded chat's by-id target at boot: %s",
        async (outcome) => {
            seedChats();
            const first = await boot();
            await flush();
            expect(first.chat.findChat(ref())).toBeUndefined();
            await first.chat.ensureChatLoaded(ref());
            if (outcome === "stale message") {
                first.chat.replaceMessage(ref(), { chatId: "m", role: "user", data: "local" });
            } else first.chat.setMessageText(ref(), "m", "local");
            const rows = await hideUnsent();
            const row = rows.find((entry) => entry.scope === "chat")!;
            expect(row.scope).toBe("chat");
            if (row.scope !== "chat") throw new Error("Missing chat journal row");
            expect(row.layers.resend).toBeUndefined();
            if (outcome === "before") remoteChat([{ op: "meta", set: { note: "unrelated remote edit" } }]);
            if (outcome === "landed") remoteChat([{ op: "setText", id: "m", text: "local" }]);
            if (outcome === "remote") remoteChat([{ op: "setText", id: "m", text: "remote" }]);
            if (outcome === "stale message")
                remoteChat([{ op: "patchMessage", id: "m", set: { saying: "remote speaker" } }]);
            if (outcome === "missing message") remoteChat([{ op: "remove", ids: ["m"] }]);
            const current = plain(server.chat("c", "chat"));
            const second = await reload();
            expect(chatReads()).toEqual([{ characterId: "c", id: "chat" }]);
            expect(second.chat.findChat(ref("untouched"))).toBeUndefined();
            await flush();
            expect(chatGroups()).toEqual([]);
            expect(server.chat("c", "chat")).toEqual(current);
            if (outcome === "landed") {
                expect(second.recoveryDrafts.entries).toEqual([]);
                expect(await second.journal.listDrafts()).toEqual([]);
            } else {
                expect(second.recoveryDrafts.entries).toMatchObject([
                    {
                        scope: "chat",
                        target: row.target,
                        otherEpoch: false,
                        layers: row.layers,
                    },
                ]);
                expect(await second.journal.listDrafts()).toMatchObject([{ scope: "chat", layers: row.layers }]);
                const recovery = await import("./storage/journalRecovery");
                const draft = second.recoveryDrafts.entries[0];
                expect(recovery.recoveryDraftDetails(draft).canApply).toBe(true);
                if (outcome === "remote") {
                    const { language } = await import("src/lang");
                    const { names } = await recovery.recoveryDraftReplacements(draft);
                    expect(names).toEqual([`${language.chatChangesRefused.messageText}: remote`]);
                    await applyConfirmed(draft);
                    await flush();
                    expect(server.texts("c", "chat")).toEqual(["local", "second"]);
                    expect(await second.journal.listDrafts()).toEqual([]);
                }
            }
            expect(await second.journal.readOwn()).toEqual([]);
        },
    );

    it.each(["edit", "append"] as const)(
        "recovers pending %s by the persisted revision and leaves already landed work satisfied",
        async (kind) => {
            const ids = ["unchanged", "changed", "landed"];
            seedChats([...ids, "untouched"]);
            const first = await boot();
            await flush();
            const op: ChatOp =
                kind === "edit"
                    ? expectedTextEdit("m", "before", "Final local text")
                    : {
                          op: "append",
                          anchor: { after: "n" },
                          messages: [{ chatId: "new", role: "char", data: "Never-sent reply" }],
                      };
            for (const id of ids) {
                await first.chat.ensureChatLoaded(ref(id));
                if (op.op === "setText") {
                    first.chat.setMessageText(ref(id), "m", "Intermediate local text");
                    first.chat.setMessageText(ref(id), "m", op.text);
                } else if (op.op === "append") first.chat.appendMessage(ref(id), op.messages, { anchor: op.anchor });
            }
            const rows = (await hideUnsent()).filter((row) => row.scope === "chat");
            expect(rows).toHaveLength(3);
            for (const row of rows) {
                const id = row.target.split("\0")[1];
                expect(row.layers.resend).toBeUndefined();
                expect(row.layers.pending!.value).toMatchObject({
                    baseRevision: server.chat("c", id)!.revision,
                    ops: [{ op, before: kind === "edit" ? { value: "before" } : { absent: true } }],
                });
            }
            const changed = rows.find((row) => row.target === "c\0changed")!;
            const unchanged = rows.find((row) => row.target === "c\0unchanged")!;
            remoteChat([{ op: "meta", set: { note: "Unrelated remote edit" } }], "changed");
            remoteChat([op], "landed");
            const changedServer = plain(server.chat("c", "changed"));
            const landedServer = plain(server.chat("c", "landed"));
            expect(changedServer.revision).not.toBe(changed.layers.pending!.value.baseRevision);

            const second = await reload();
            expect(
                chatReads()
                    .map(({ id }) => id)
                    .sort(),
            ).toEqual([...ids].sort());
            expect(second.chat.findChat(ref("untouched"))).toBeUndefined();
            await flush();
            expect(chatGroups()).toEqual([
                expect.objectContaining({
                    characterId: "c",
                    chatId: "unchanged",
                    ops: [op],
                    baseRevision: unchanged.layers.pending!.value.baseRevision,
                    groupId: unchanged.layers.pending!.value.groupId,
                    retry: true,
                }),
            ]);
            expect(server.texts("c", "unchanged")).toEqual(
                kind === "edit" ? ["Final local text", "second"] : ["before", "second", "Never-sent reply"],
            );
            expect(server.chat("c", "changed")).toEqual(changedServer);
            expect(server.chat("c", "landed")).toEqual(landedServer);
            expect(await second.journal.listDrafts()).toEqual([
                expect.objectContaining({
                    scope: "chat",
                    target: changed.target,
                    layers: changed.layers,
                }),
            ]);
            expect(second.recoveryDrafts.entries).toMatchObject([{ target: changed.target, layers: changed.layers }]);
            expect(await second.journal.readOwn()).toEqual([]);
        },
    );

    it.each([false, true])("recovers an order only if no remote reorder intervened (remote: %s)", async (remote) => {
        seedChats(["a", "b", "c"]);
        const first = await boot();
        await flush();
        const baseRevision = server.order("c")!.revision;
        const localIds = ["b", "a", "c"];
        first.chat.reorderChats("c", localIds);
        const row = (await hideUnsent()).find((entry) => entry.scope === "order")!;
        expect(row).toBeDefined();
        if (remote)
            server.store.applyChanges({
                chatOrders: [{ characterId: "c", baseRevision, ids: ["c", "b", "a"] }],
            });
        const second = await reload();
        expect(second.chat.chatList("c").map((chat) => chat.id)).toEqual(remote ? ["c", "b", "a"] : localIds);
        const drafts = remote ? [{ scope: "order", layers: row.layers }] : [];
        expect(second.recoveryDrafts.entries).toMatchObject(drafts);
        expect(await second.journal.listDrafts()).toMatchObject(drafts);
        await flush();
        expect(chatOrders()).toEqual(remote ? [] : [{ characterId: "c", baseRevision, ids: localIds }]);
        expect(chatReads()).toEqual([]);
        expect(await second.journal.readOwn()).toEqual([]);
    });

    it("journals imported history while another save is outstanding and recovers the original chat after reload", async () => {
        seedChats();
        const first = await boot();
        await flush();
        server.requests.length = 0;
        server.holdNextBatchResponse = true;
        first.settings.ui.theme = "unrelated outstanding save";
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        expect(server.releaseBatchResponse).not.toBeNull();

        first.characters.addCharacter({
            chaId: "new-parent",
            name: "Imported character",
            chats: [
                {
                    id: "original-chat",
                    name: "Imported chat",
                    message: [{ chatId: "imported-message", role: "char", data: "Imported history" }],
                },
            ],
        });
        const rows = await hideUnsent();
        // No save collection for the character can run while the unrelated answer is outstanding.
        expect(ops("characters")).toEqual([]);
        expect(chatGroups()).toEqual([]);
        expect(rows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ scope: "record", target: "characters\0new-parent" }),
                expect.objectContaining({ scope: "chat", target: "new-parent\0original-chat" }),
            ]),
        );
        expect(server.record("characters", "new-parent")).toBeNull();

        first.sync.stopResourceSync();
        server.releaseBatchResponse!();
        await drain();
        const second = await reload();
        expect(second.chat.chatList("new-parent").map((chat) => chat.id)).toEqual(["original-chat"]);
        await flush();
        expect(server.record("characters", "new-parent")!.data).toMatchObject({ name: "Imported character" });
        expect(server.order("new-parent")!.ids).toEqual(["original-chat"]);
        expect(server.chat("new-parent", "original-chat")!.data.message).toEqual([
            { chatId: "imported-message", role: "char", data: "Imported history" },
        ]);
        // Resource operations precede chat groups within a batch, as on the real wire.
        const creates = server
            .batchBodies()
            .flatMap((body) => [
                ...(body.ops ?? [])
                    .filter((op) => op.kind === "characters" && op.id === "new-parent")
                    .map((op) => ({ kind: "character", id: op.id, baseRevision: op.baseRevision })),
                ...(body.chats ?? [])
                    .filter((group) => group.characterId === "new-parent")
                    .map((group) => ({ kind: "chat", id: group.chatId, baseRevision: group.baseRevision })),
            ]);
        expect(creates).toEqual([
            { kind: "character", id: "new-parent", baseRevision: null },
            { kind: "chat", id: "original-chat", baseRevision: null },
        ]);
        expect(second.recoveryDrafts.entries).toEqual([]);
        expect(await second.journal.readOwn()).toEqual([]);
    });

    it("applies a missing chat's snapshot and every newer journaled edit after reload", async () => {
        seedChats();
        const first = await boot();
        await flush();
        const created = first.chat.createChat("c", {
            id: "lost-create",
            name: "Original name",
            note: "Original note",
            localLore: [],
            message: [{ chatId: "original-message", role: "user", data: "Original snapshot" }],
        });
        server.failNext = { status: 0, times: 1, match: batchPath };
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        const target = ref(created.id);
        first.chat.setMessageText(target, "original-message", "Newest edit");
        first.chat.appendMessage(target, { chatId: "appended-message", role: "char", data: "New appended message" });
        first.chat.setChatMeta(target, { name: "Newest name", note: "Newest note" });
        const rows = await hideUnsent();
        expect(rows).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    scope: "chat",
                    target: "c\0lost-create",
                    layers: expect.objectContaining({ resend: expect.any(Object), pending: expect.any(Object) }),
                }),
            ]),
        );
        expect(server.chat("c", "lost-create")).toBeNull();

        const second = await reload();
        const draft = second.recoveryDrafts.entries.find(
            (entry) => entry.scope === "chat" && entry.target === "c\0lost-create",
        )!;
        expect(draft).toBeDefined();
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        expect(await applyRecoveryDraft(draft)).toEqual({ skipped: [] });
        const recoveredIds = server.order("c")!.ids.filter((id) => !["chat", "untouched"].includes(id));
        expect(recoveredIds).toHaveLength(1);
        expect(server.chat("c", recoveredIds[0])!.data).toMatchObject({
            name: "Newest name",
            note: "Newest note",
            message: [
                { chatId: "original-message", role: "user", data: "Newest edit" },
                { chatId: "appended-message", role: "char", data: "New appended message" },
            ],
        });
        expect(await second.journal.listDrafts()).toEqual([]);
        expect(second.recoveryDrafts.entries).toEqual([]);
    });

    it("retries a missing-chat Apply after reload without duplicating its committed create", async () => {
        seedChats();
        const first = await boot();
        await flush();
        const snapshot = {
            id: "gone",
            name: "Recovered story",
            note: "",
            localLore: [],
            message: [{ chatId: "saved-message", role: "char" as const, data: "Saved history" }],
        };
        const id = await first.journal.putDraft({
            epoch: server.store.epoch(),
            scope: "chat",
            target: "c\0gone",
            layers: { pending: { baseRevision: null, groupId: "abandoned-group", ops: [], createSnapshot: snapshot } },
        });
        await first.recoveryDrafts.refresh();
        const draft = first.recoveryDrafts.entries.find((entry) => entry.id === id)!;
        const recovery = await import("./storage/journalRecovery");
        loseAnswerAndResends();
        await expectApplyTimeout(() => recovery.applyRecoveryDraft(draft));
        await drain();
        const recoveredIds = server.order("c")!.ids.filter((chatId) => !["chat", "untouched"].includes(chatId));
        expect(recoveredIds).toHaveLength(1);
        expect(server.texts("c", recoveredIds[0])).toEqual(["Saved history"]);
        expect((await first.journal.listDrafts()).map((entry) => entry.id)).toEqual([id]);

        server.failNext = null;
        const second = await reload();
        const retained = second.recoveryDrafts.entries.find((entry) => entry.id === id)!;
        expect(retained).toBeDefined();
        const freshRecovery = await import("./storage/journalRecovery");
        await freshRecovery.applyRecoveryDraft(retained);
        expect(server.order("c")!.ids.filter((chatId) => !["chat", "untouched"].includes(chatId))).toEqual(
            recoveredIds,
        );
        expect(server.texts("c", recoveredIds[0])).toEqual(["Saved history"]);
        expect(await second.journal.listDrafts()).toEqual([]);
        expect(second.recoveryDrafts.entries).toEqual([]);
    });

    it("times out a stalled on-demand chat load after 60 seconds and lets a fresh read succeed", async () => {
        seedChats();
        const current = await boot();
        await flush();
        expect(current.chat.findChat(ref())).toBeUndefined();
        let reads = 0;
        io.fetch = (path, init) => {
            if (
                path === "/api/resources/read" &&
                JSON.parse(init!.body as string).chatWindows?.some((chat) => chat.id === "chat")
            ) {
                reads += 1;
                // This transport deliberately ignores aborts and never settles the first read.
                if (reads === 1) return new Promise<Response>(() => {});
            }
            return transport.fetch(path, init);
        };
        let outcome: unknown = "pending";
        const stalled = current.chat.ensureChatWindowLoaded(ref()).then(
            () => {
                outcome = "resolved";
            },
            (error: unknown) => {
                outcome = error;
            },
        );
        await vi.advanceTimersByTimeAsync(59_999);
        expect(reads).toBe(1);
        expect(outcome).toBe("pending");
        await vi.advanceTimersByTimeAsync(1);
        expect(outcome).toBeInstanceOf(Error);
        await stalled;
        expect(current.chat.findChat(ref())).toBeUndefined();
        const loaded = await current.chat.loadChat(ref());
        expect(reads).toBe(2);
        expect(loaded?.message.map((message) => message.data)).toEqual(["before", "second"]);
    });

    it.each(["dispatched create", "gone chat", "gone parent"] as const)(
        "preserves work as a draft without inventing a create: %s",
        async (outcome) => {
            seedChats();
            const first = await boot();
            await flush();
            let target = "c\0chat";
            if (outcome === "dispatched create") {
                first.chat.createChat("c", {
                    id: "new-chat",
                    name: "Unanswered",
                    note: "",
                    localLore: [],
                    message: [],
                });
                target = "c\0new-chat";
                server.failNext = { status: 0, times: 1, match: batchPath };
                await vi.advanceTimersByTimeAsync(500);
                await drain();
            } else {
                await first.chat.ensureChatLoaded(ref());
                first.chat.setMessageText(ref(), "m", "local");
                await hideUnsent();
                if (outcome === "gone chat") server.deleteChatForever("c", "chat");
                else server.store.delete(server.kind("characters"), "c", server.record("characters", "c")!.revision);
            }
            const row = (await first.journal.readOwn()).find(
                (entry) => entry.scope === "chat" && entry.target === target,
            )!;
            expect(row).toBeDefined();
            if (outcome === "dispatched create") {
                expect(row).toMatchObject({
                    scope: "chat",
                    layers: {
                        resend: {
                            value: {
                                baseRevision: null,
                                ops: [
                                    expect.objectContaining({
                                        op: "create",
                                        chat: expect.objectContaining({ id: "new-chat" }),
                                    }),
                                ],
                            },
                        },
                    },
                });
                expect(server.chat("c", "new-chat")).toBeNull();
            }
            const second = await reload();
            expect(second.recoveryDrafts.entries).toEqual(
                expect.arrayContaining([expect.objectContaining({ scope: "chat", target, layers: row.layers })]),
            );
            expect(await second.journal.listDrafts()).toEqual(
                expect.arrayContaining([expect.objectContaining({ scope: "chat", target, layers: row.layers })]),
            );
            await flush();
            expect(chatGroups()).toEqual([]);
            expect(await second.journal.readOwn()).toEqual([]);
        },
    );

    it("applies a lore edit lost with its page without dropping lore another device added", async () => {
        seedChats();
        const lore = (id: string, content = id.repeat(200)) => ({ id, key: "", comment: "", content, mode: "normal" });
        const entries = ["a", "b", "c", "d"].map((id) => lore(id));
        const setLore = (localLore: unknown) => ({ op: "meta", set: { localLore } }) as ChatOp;
        remoteChat([setLore(entries)]);
        const first = await boot();
        await first.chat.ensureChatLoaded(ref());
        server.failNext = { status: 0, times: 1, match: batchPath };
        const edited = [lore("a", "edited"), ...entries.slice(2)];
        first.chat.setChatMeta(ref(), { localLore: edited });
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        remoteChat([setLore([...entries, lore("added there")])]);

        // The new page sends the change again as it was. The server refuses it, and it becomes a draft.
        const second = await reload();
        await flush();
        expect(server.chat("c", "chat")!.data.localLore).toEqual([...entries, lore("added there")]);
        expect(second.recoveryDrafts.entries).toHaveLength(1);
        const { applyRecoveryDraft } = await import("./storage/journalRecovery");
        expect(await applyRecoveryDraft(second.recoveryDrafts.entries[0])).toEqual({ skipped: [] });
        expect(server.chat("c", "chat")!.data.localLore).toEqual([...edited, lore("added there")]);
    });

    it.each(["resend", "pending"] as const)(
        "keeps what a recovered bookmark edit replaced until its draft is applied (%s)",
        async (layer) => {
            seedChats();
            remoteChat([{ op: "meta", set: { bookmarks: ["m", "n"] } }]);
            const op = { op: "meta" as const, set: { bookmarks: ["n"] }, unset: [] };
            const before = { value: { bookmarks: ["m", "n"] } };
            const batch = { baseRevision: server.chat("c", "chat")!.revision, groupId: "unsent-bookmarks" };
            const { page } = await stageBootWrite({
                scope: "chat",
                target: "c\0chat",
                layers:
                    layer === "pending"
                        ? { pending: { ...batch, ops: [{ op, before }] } }
                        : { resend: { ...batch, ops: [op], befores: [before], seq: 1, inDoubt: true } },
            });
            server.failNext = { status: 400, times: 1, match: batchPath, body: { error: "chats[0] is refused" } };
            const first = await boot(page);
            await flush();
            expect(first.chat.refusedChatItems()).toHaveLength(1);
            remoteChat([{ op: "meta", set: { bookmarks: ["m", "n", "added there"] } }]);

            io.alertError.mockClear();
            const second = await reload();
            expect(second.recoveryDrafts.entries).toHaveLength(1);
            const { applyRecoveryDraft } = await import("./storage/journalRecovery");
            expect(await applyRecoveryDraft(second.recoveryDrafts.entries[0])).toEqual({ skipped: [] });
            expect(server.chat("c", "chat")!.data.bookmarks).toEqual(["n", "added there"]);
        },
    );

    it("keeps an expired recovered group as refused work and drafts it on the next boot", async () => {
        seedChats();
        const first = await boot();
        await flush();
        await first.chat.ensureChatLoaded(ref());
        const baseRevision = server.chat("c", "chat")!.revision;
        const edit = expectedTextEdit("m", "before", "lost local text");
        server.requests.length = 0;
        server.dropNextBatchResponse = true;
        first.chat.setMessageText(ref(), "m", edit.text);
        await vi.advanceTimersByTimeAsync(500);
        await drain();
        const original = plain(chatGroups()[0]);
        expect(original).toMatchObject({ baseRevision, ops: [edit] });
        // The real server retains the last 100 group results for this chat.
        for (let index = 0; index < 101; index++) {
            remoteChat([{ op: "setText", id: "m", text: `remote ${index}` }], "chat", `remote-group-${index}`);
        }
        const current = plain(server.chat("c", "chat"));
        const second = await reload();
        await flush();
        expect(chatGroups()).toEqual([{ ...original, retry: true }]);
        expect(server.chat("c", "chat")).toEqual(current);
        expect(second.chat.refusedChatItems()).toHaveLength(1);
        const rows = await second.journal.readOwn();
        expect(rows).toMatchObject([
            {
                scope: "chat",
                target: "c\0chat",
                layers: {
                    refused: {
                        value: {
                            ops: [edit],
                            create: false,
                            delete: false,
                            reason: expect.any(String),
                        },
                    },
                },
            },
        ]);
        io.alertError.mockClear();
        const third = await reload();
        expect(third.recoveryDrafts.entries).toMatchObject([
            { scope: "chat", target: "c\0chat", layers: rows[0].layers },
        ]);
        expect(await third.journal.listDrafts()).toMatchObject([{ scope: "chat", layers: rows[0].layers }]);
        await flush();
        expect(chatGroups()).toEqual([]);
        expect(await third.journal.readOwn()).toEqual([]);
    });
});
