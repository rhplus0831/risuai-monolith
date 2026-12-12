import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, MessageTranslation } from "../../../../shared/database";
import { StoreBackedServer } from "./storeBackedServer";
import { boot, setupChatStoreTests, clone, ids } from "./chatStoreHarness";

const { serverHolder } = vi.hoisted(() => ({
    serverHolder: { current: null as StoreBackedServer | null },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => serverHolder.current!.fetch(path, init),
    }),
);
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

describe("windowed chat open, ownership transfer, and lazy heavy metadata", () => {
    afterEach(() => {
        serverHolder.current?.close();
        serverHolder.current = null;
        vi.restoreAllMocks();
    });

    it("loads a bounded window without deep-cloning, omits memos/oocLog until hydrated, pages older slices, and upgrades via ensureFullChatLoaded", async () => {
        vi.resetModules();
        const server = await StoreBackedServer.create();
        serverHolder.current = server;

        const characters = server.kind("characters");
        const messages = Array.from({ length: 120 }, (_, i) => ({
            role: i % 2 === 0 ? "user" : "char",
            data: `msg-${i}`,
            chatId: `m-${i}`,
        }));
        server.store.applyChanges({
            ops: [{ kind: characters, id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "k",
                                name: "Big",
                                note: "",
                                localLore: [],
                                fmIndex: -1,
                                message: messages,
                                memos: { memo1: { text: "Important note", createdAt: 10, updatedAt: 10 } },
                                oocLog: {
                                    ooc1: {
                                        id: "ooc1",
                                        segment: "seg1",
                                        anchorMessageId: null,
                                        question: "Q?",
                                        answer: "A!",
                                        time: 20,
                                    },
                                },
                            } as any,
                        },
                    ],
                },
            ],
        });

        const resourceClient = await import("../resourceClient");
        const origReadRefs = resourceClient.readRefs;
        let stringifiedChatData = false;
        const origStringify = JSON.stringify;
        const readSpy = vi.spyOn(resourceClient, "readRefs").mockImplementation(async (refs, options) => {
            const res = await origReadRefs(refs, options);
            const windowData = res.chatWindows?.[0] && "data" in res.chatWindows[0] ? res.chatWindows[0].data : null;
            if (windowData) {
                vi.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) => {
                    if (value === windowData) stringifiedChatData = true;
                    return (origStringify as (...args: unknown[]) => string)(value, ...rest);
                }) as typeof JSON.stringify);
            }
            return res;
        });

        const chat = await import("../chatStore.svelte");
        const records = await import("../records.svelte");
        const characterStore = await import("../characterStore.svelte");
        const boot = server.store.readKinds([characters], { chatSummaries: true });
        records.initializeRecords(records.takeRecordFields({ characters: boot.kinds.characters.map((r) => r.data) }));
        chat.seedChats(boot.chatSummaries!, boot.chatOrders!);
        chat.assembleChats(characterStore.characterList() as any, boot.chatSummaries!, boot.chatOrders!);

        const ref = { chaId: "c", chatId: "k" };
        const loaded = await chat.ensureChatWindowLoaded(ref);
        expect(loaded).toBeDefined();
        // Bounded initial window (default 30) instead of all 120 messages.
        expect(loaded!.message.length).toBeLessThan(120);
        expect(loaded!.message.at(-1)?.chatId).toBe("m-119");
        // Ownership transfer: decoded response payload was installed without JSON.stringify deep-cloning.
        expect(stringifiedChatData).toBe(false);

        // NET2-10: heavy metadata omitted initially while counts remain accurate.
        const win = chat.chatWindow(ref);
        expect(win?.hasOlder).toBe(true);
        expect(win?.hasNewer).toBe(false);
        expect(win?.omittedMeta).toEqual(["memos", "oocLog"]);
        expect(chat.chatMetaCount(ref, "memos")).toBe(1);
        expect(chat.chatMetaCount(ref, "oocLog")).toBe(1);
        expect(loaded!.memos).toBeUndefined();
        expect(loaded!.oocLog).toBeUndefined();

        // Writing omitted metadata before hydrating must be refused to prevent data loss.
        expect(() => chat.setChatMeta(ref, { memos: {} })).toThrow(/Load memos before writing/);
        expect(() => chat.mergeChatMeta(ref, "oocLog", { set: {} })).toThrow(/Load oocLog before writing/);

        // Hydrating memos via ensureChatMetaLoaded fetches via chatRows without downloading the full transcript.
        const callsBeforeMeta = readSpy.mock.calls.length;
        await chat.ensureChatMetaLoaded(ref, ["memos"]);
        expect(readSpy.mock.calls.length).toBe(callsBeforeMeta + 1);
        expect(readSpy.mock.calls.at(-1)?.[1]?.chatRows?.[0]?.meta).toEqual(["memos"]);
        expect(chat.findChat(ref)?.memos?.memo1?.text).toBe("Important note");
        expect(chat.chatWindow(ref)?.omittedMeta).toEqual(["oocLog"]);

        // Paging older merges contiguously without losing newer messages.
        const beforeLen = chat.findChat(ref)!.message.length;
        const beforeStart = chat.chatWindow(ref)!.startIndex;
        const paged = await chat.loadChatWindow(ref, { beforeIndex: beforeStart, limit: 20 }, true);
        expect(paged).toBe(true);
        expect(chat.findChat(ref)!.message.length).toBe(beforeLen + 20);
        expect(chat.chatWindow(ref)!.startIndex).toBe(beforeStart - 20);

        // ensureFullChatLoaded upgrades to complete transcript + all metadata.
        const full = await chat.ensureFullChatLoaded(ref);
        expect(full?.message).toHaveLength(120);
        expect(full?.oocLog?.ooc1?.answer).toBe("A!");
        expect(chat.chatWindow(ref)).toBeUndefined();
    });
});

describe("recovery of held chat windows", () => {
    setupChatStoreTests(serverHolder);
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
    afterEach(() => {
        serverHolder.current?.close();
        serverHolder.current = null;
    });

    async function windowed(start = 100, end = 300, meta: Partial<Omit<Chat, "message">> = {}) {
        const server = await StoreBackedServer.create();
        const rows = Array.from({ length: 300 }, (_, i) => ({
            chatId: `m${i}`,
            role: i === 299 ? ("char" as const) : ("user" as const),
            data: `row ${i}`,
        }));
        server.store.applyChanges({
            ops: [{ kind: server.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats: [
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: null,
                    ops: [
                        { op: "create", chat: { id: "k", name: "K", note: "", localLore: [], ...meta, message: rows } },
                    ],
                },
            ],
        });
        const h = await boot(server);
        expect(await h.chat.loadChatWindow(h.ref, { startIndex: start, limit: end - start })).toBe(true);
        return { ...h, rows };
    }

    it("explains in the selected language why pending writes block loading the full chat", async () => {
        const { chat, ref } = await windowed();
        const locale = await import("src/lang");
        await locale.changeLanguage("ko");
        try {
            chat.setChatMeta(ref, { note: "unsent" });
            await expect(chat.ensureFullChatLoaded(ref)).rejects.toThrow(locale.language.chatLoadPendingWrites);
        } finally {
            await locale.changeLanguage("en");
        }
    });

    it("pages and loads the tail using the held body revision, keeping all held metadata", async () => {
        const meta = {
            name: "Held name",
            note: "Held note",
            supaMemoryData: "Held memory",
            memos: { memo: { text: "Hydrated memo", createdAt: 1, updatedAt: 1 } },
        };
        const { chat, ref, server, rows } = await windowed(100, 180, meta);
        const revision = chat.heldChatRevision(ref);
        const install = chat.chatInstallVersion(ref);
        server.requests.length = 0;

        expect(await chat.loadChatWindow(ref, { beforeIndex: 100, limit: 20 }, true)).toBe(true);
        expect(chat.findChat(ref)).toMatchObject(meta);
        expect(chat.findChat(ref)?.message).toEqual(rows.slice(80, 180));
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 80, omittedMeta: [], memoCount: 1 });
        await chat.ensureChatTailLoaded(ref);
        expect(chat.findChat(ref)).toMatchObject(meta);
        expect(chat.findChat(ref)?.message).toEqual(rows.slice(220));
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 220, hasNewer: false, omittedMeta: [], memoCount: 1 });
        expect(chat.heldChatRevision(ref)).toBe(revision);
        expect(chat.chatInstallVersion(ref)).toBe(install);
        const reads = server.requests.filter(({ path }) => path === "/api/resources/read");
        expect(reads.map(({ body }) => body.chatWindows)).toEqual([
            [expect.objectContaining({ beforeIndex: 100, limit: 20, metaIfNotRevision: revision })],
            [expect.objectContaining({ limit: 80, metaIfNotRevision: revision })],
        ]);
        expect(reads.flatMap(({ body }) => body.chats ?? [])).toEqual([]);
    });

    it("installs a new body after only the trash revision advanced, without joining older rows", async () => {
        const { chat, ref, server, rows } = await windowed(100, 180);
        const bodyRevision = chat.heldChatRevision(ref);
        const install = chat.chatInstallVersion(ref);
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: bodyRevision,
                ops: [{ op: "meta", set: { name: "New body name", note: "New body note" } }],
            },
        ]);
        const revision = server.chat("c", "k")!.revision;
        expect(chat.noteRemoteChat(ref, revision, undefined, { trashedAt: null })).toBe("noticed");
        expect(chat.chatReadRevision(ref)).toBe(revision);
        expect(chat.heldChatRevision(ref)).toBe(bodyRevision);
        server.requests.length = 0;

        expect(await chat.loadChatWindow(ref, { beforeIndex: 100, limit: 20 }, true)).toBe(true);
        expect(chat.findChat(ref)).toMatchObject({ name: "New body name", note: "New body note" });
        expect(chat.findChat(ref)?.message).toEqual(rows.slice(80, 100));
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 80, hasNewer: true });
        expect(chat.heldChatRevision(ref)).toBe(revision);
        expect(chat.chatInstallVersion(ref)).toBe(install + 1);
        expect(server.requests[0].body.chatWindows[0].metaIfNotRevision).toBe(bodyRevision);
    });

    it("installs the window answer's trash state", async () => {
        const { chat, ref, server, rows } = await windowed(100, 180);
        const bodyRevision = chat.heldChatRevision(ref);
        server.chatBatch([
            {
                characterId: "c",
                chatId: "other",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "other", name: "Other", note: "", localLore: [], message: [] } }],
            },
        ]);
        vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
        const trash = server.store.changeChatTrash(
            "trash",
            {
                characterId: "c",
                chatId: "k",
                revision: bodyRevision!,
            },
            server.store.epoch(),
            () => false,
        );
        expect(trash).not.toHaveProperty("error");
        if ("error" in trash) throw new Error(trash.error);

        expect(await chat.loadChatWindow(ref, { startIndex: 220, limit: 80 })).toBe(true);
        expect(chat.isActiveChat(ref)).toBe(false);
        expect(chat.chatTrashRevision(ref)).toBe(trash.revision);
        expect(chat.trashedChatList("c")).toEqual([expect.objectContaining({ id: "k", trashedAt: Date.now() })]);
        expect(chat.heldChatRevision(ref)).toBe(trash.revision);
        expect(chat.findChat(ref)?.message).toEqual(rows.slice(220));
    });

    it.each(["loadChatWindow", "ensureChatTailLoaded"] as const)(
        "%s refuses metadata omitted for a different body revision",
        async (operation) => {
            const { chat, ref, server, rows } = await windowed(100, 180);
            const bodyRevision = chat.heldChatRevision(ref);
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: bodyRevision,
                    ops: [{ op: "meta", set: { name: "New metadata" } }],
                },
            ]);
            const revision = server.chat("c", "k")!.revision;
            const fetch = server.fetch;
            let reads = 0;
            // Deliver a valid rows-only window at a revision whose metadata the tab does not hold.
            // The next response is the ordinary server answer, with the missing metadata.
            vi.spyOn(server, "fetch").mockImplementation(async (path, init) => {
                const response = await fetch(path, init);
                if (path !== "/api/resources/read" || ++reads !== 1) return response;
                const answer = await response.json();
                answer.chatWindows = server.store.readRefs([], {
                    chatWindows: [{ characterId: "c", id: "k", limit: 80, metaIfNotRevision: revision }],
                }).chatWindows;
                expect(answer.chatWindows[0].metaOmitted).toBe(true);
                return Response.json(answer);
            });
            server.requests.length = 0;

            if (operation === "loadChatWindow") {
                expect(await chat.loadChatWindow(ref, { limit: 80 })).toBe(false);
                expect(chat.findChat(ref)).toMatchObject({ name: "K", message: rows.slice(100, 180) });
                expect(chat.heldChatRevision(ref)).toBe(bodyRevision);
                expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 100, hasNewer: true });
                expect(reads).toBe(1);
            } else {
                expect(await chat.ensureChatTailLoaded(ref)).toMatchObject({
                    name: "New metadata",
                    message: rows.slice(220),
                });
                expect(reads).toBe(2);
                expect(chat.heldChatRevision(ref)).toBe(revision);
                expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 220, hasNewer: false });
            }
            expect(server.requests.map(({ body }) => body.chatWindows[0].metaIfNotRevision)).toEqual(
                Array(reads).fill(bodyRevision),
            );
        },
    );

    it("reads a RisuAccess history page from held or detached rows without replacing the window", async () => {
        const { chat, ref, server, rows } = await windowed(100, 180);
        const { tabRisuAccessHostFor } = await import("../../process/mcp/risuaccess/host");
        const host = tabRisuAccessHostFor(ref);
        const char = host.getCharacter("")!;
        if (char.type === "group") throw new Error("Expected a character");
        server.requests.length = 0;
        expect(await host.currentMessages(char, 20, 130)).toEqual(rows.slice(150, 170));
        expect(server.requests).toHaveLength(0);
        expect(await host.currentMessages(char, 20)).toEqual(rows.slice(-20));
        expect(await host.currentMessages(char, 20, 290)).toEqual(rows.slice(0, 10));
        expect(await host.currentMessages(char, 20, 301)).toEqual([]);
        expect(server.requests.map(({ body }) => body.chatWindows)).toEqual([
            [{ characterId: "c", id: "k", limit: 20, omitAllMeta: true }],
            [{ characterId: "c", id: "k", limit: 20, beforeIndex: 10, omitAllMeta: true }],
        ]);
        expect(chat.findChat(ref)?.message).toEqual(rows.slice(100, 180));

        // A feed notice can move the absolute end while the old window remains visible.
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: chat.heldChatRevision(ref),
                ops: [
                    { op: "append", messages: [{ role: "user", chatId: "more", data: "more" }], anchor: { end: true } },
                ],
            },
        ]);
        chat.noteRemoteChat(ref, server.chat("c", "k")!.revision, undefined, { trashedAt: null });
        expect(await host.currentMessages(char, 20, 130)).toEqual(rows.slice(151, 171));
    });

    it("reads detached rows with omitAllMeta without changing the held chat", async () => {
        const { chat, ref, server, rows } = await windowed(100, 180);
        const before = clone({
            body: chat.findChat(ref),
            window: chat.chatWindow(ref),
            revision: chat.heldChatRevision(ref),
        });
        server.requests.length = 0;
        expect(await chat.readDetachedChatRows(ref, { limit: 10 })).toEqual({
            status: "ok",
            revision: before.revision,
            startIndex: 290,
            totalMessages: 300,
            messages: rows.slice(290),
        });
        expect(server.requests.map(({ body }) => body.chatWindows)).toEqual([
            [{ characterId: "c", id: "k", limit: 10, omitAllMeta: true }],
        ]);
        expect({
            body: chat.findChat(ref),
            window: chat.chatWindow(ref),
            revision: chat.heldChatRevision(ref),
        }).toEqual(before);
    });

    it.each(["windowed", "local work", "complete", "chat pin", "character pin", "unpinned"] as const)(
        "admits a job window according to the %s mirror and preserves live stream text",
        async (state) => {
            const { chat, ref, server } = await windowed();
            const client = await import("../resourceClient");
            const sync = await import("../resourceSync.svelte");
            sync.seedResources({ epoch: server.store.epoch(), kinds: {} });
            let release = () => {};
            const cold = ["chat pin", "character pin", "unpinned"].includes(state);
            if (cold) {
                const listed = server.store.readKinds([server.kind("characters")], { chatSummaries: true });
                chat.assembleChats([{ chaId: "c" }], listed.chatSummaries!, listed.chatOrders!);
                expect(chat.findChat(ref)).toBeUndefined();
                expect(chat.hasChatPin(ref)).toBe(false);
                if (state === "chat pin") release = chat.pinChat(ref);
                if (state === "character pin") release = chat.pinChats("c");
                expect(chat.hasChatPin(ref)).toBe(state !== "unpinned");
            }
            if (state === "complete") await chat.ensureFullChatLoaded(ref);
            if (state === "local work") chat.setChatMeta(ref, { note: "unsent local note" });
            const before = clone({ body: chat.findChat(ref), window: chat.chatWindow(ref) });
            const read = vi.spyOn(client, "readRefs");
            const answer = server.store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", limit: 80 }] })
                .chatWindows![0];
            if (!("totalMessages" in answer) || answer.revision === null) throw new Error("Expected window");
            const generation = { jobId: "J", messageId: "m299", generationId: "g" };
            if (state === "windowed") {
                chat.applyServerGeneration(ref, { ...generation, text: "row 299, live and growing", seq: 2 });
            }
            try {
                const outcome = sync.applyWindowHydration(answer, {
                    jobId: "J",
                    streaming: [{ messageId: "m299", generationId: "g", seq: 1 }],
                });
                expect(outcome).toBe(state === "local work" ? "busy" : state === "complete" ? "mismatch" : "applied");
                if (state === "local work" || state === "complete") {
                    expect({ body: chat.findChat(ref), window: chat.chatWindow(ref) }).toEqual(before);
                    expect(chat.isChatStale(ref)).toBe(true);
                } else if (state === "unpinned") {
                    expect(chat.findChat(ref)).toBeUndefined();
                    expect(chat.chatSummaryList("c")).toEqual([
                        expect.objectContaining({ id: "k", lastMessagePreview: "row 299" }),
                    ]);
                } else {
                    expect(ids(chat.findChat(ref))).toEqual(Array.from({ length: 80 }, (_, i) => `m${220 + i}`));
                    expect(chat.chatWindow(ref)).toMatchObject({
                        startIndex: 220,
                        totalMessages: 300,
                        hasNewer: false,
                        omittedMeta: [],
                    });
                    expect(chat.findChat(ref)?.message.at(-1)?.data).toBe(
                        state === "windowed" ? "row 299, live and growing" : "row 299",
                    );
                }
                expect(read).not.toHaveBeenCalled();
            } finally {
                release();
            }
            if (cold) expect(chat.hasChatPin(ref)).toBe(false);
        },
    );

    it("keeps off-window memo and bookmark previews through a reply patch and rechecks them on a window copy", async () => {
        const { chat, ref, server, rows } = await windowed();
        const { chatMemoSourceLine } = await import("../../chatMemos");
        const sources = ["m1", "m2", "gone"];
        await chat.loadChatMessageRows(ref, sources);
        expect(chat.isChatMessageMissing(ref, "gone")).toBe(true);
        expect(chat.isChatMessageMissing(ref, "m1")).toBe(false);
        const first = chat.heldMessageById(ref, "m1");
        expect(first?.data).toBe("row 1");
        const baseRevision = chat.heldChatRevision(ref)!;
        const reply = { ...rows[299], data: "reply checkpoint" };
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision,
                ops: [{ op: "setText", id: "m299", text: reply.data }],
            },
        ]);
        const revision = server.chat("c", "k")!.revision;
        expect(revision).not.toBe(baseRevision);
        expect(
            chat.hydrateChatPatch({
                characterId: "c",
                id: "k",
                baseRevision,
                revision,
                count: 300,
                messages: [{ after: "m298", message: reply }],
            }),
        ).toBe("applied");
        expect(chatMemoSourceLine(ref, "m1")).toMatchObject({ present: true, preview: "row 1" });
        expect(chat.heldMessageById(ref, "m1")).toBe(first);
        server.requests.length = 0;
        await chat.loadChatMessageRows(ref, sources);
        expect(server.requests).toHaveLength(0);

        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: revision,
                ops: [
                    { op: "setText", id: "m1", text: "edited source" },
                    { op: "remove", ids: ["m2"] },
                ],
            },
        ]);
        const answer = server.store.readRefs([], { chatWindows: [{ characterId: "c", id: "k", limit: 80 }] })
            .chatWindows![0];
        if (!("totalMessages" in answer) || answer.revision === null) throw new Error("Expected window");
        expect(chat.hydrateChatWindow(answer, { jobId: "J", streaming: [] })).toBe("applied");
        // Only display readers may still see the old previews until the named rows answer.
        expect(chat.heldMessageById(ref, "m1")).toBeUndefined();
        expect(chatMemoSourceLine(ref, "m1")).toMatchObject({ present: true, preview: "row 1" });
        expect(chat.heldMessageById(ref, "m2", "preview")?.data).toBe("row 2");
        expect(chat.isChatMessageMissing(ref, "gone")).toBe(false);
        expect(chat.isChatMessageMissing(ref, "m2")).toBe(false);
        await chat.loadChatMessageRows(ref, sources);
        expect(chatMemoSourceLine(ref, "m1")).toMatchObject({ present: true, preview: "edited source" });
        expect(chat.heldMessageById(ref, "m2", "preview")).toBeUndefined();
        expect(chatMemoSourceLine(ref, "m2")).toEqual({ present: false });
        expect(chat.isChatMessageMissing(ref, "m2")).toBe(true);
    });

    it("skips source reads for a missing message in a complete transcript", async () => {
        const { chat, ref, server } = await boot();
        server.requests.length = 0;
        await chat.loadChatMessageRows(ref, ["gone"]);
        expect(chat.isChatMessageMissing(ref, "gone")).toBe(true);
        expect(chat.isChatMessageMissing(ref, "a")).toBe(false);
        expect(server.requests).toHaveLength(0);
    });

    it("installs a bounded send tail and leaves a complete mirror complete", async () => {
        const { chat, ref } = await windowed(100, 180);
        const client = await import("../resourceClient");
        const read = vi.spyOn(client, "readRefs");
        const revision = chat.heldChatRevision(ref);
        await chat.ensureChatTailLoaded(ref);
        expect(ids(chat.findChat(ref))).toEqual(Array.from({ length: 80 }, (_, i) => `m${220 + i}`));
        expect(chat.chatWindow(ref)).toMatchObject({ startIndex: 220, hasOlder: true, hasNewer: false });
        expect(read.mock.calls.flatMap(([, options]) => options?.chats ?? [])).toEqual([]);
        expect(read.mock.calls.flatMap(([, options]) => options?.chatWindows ?? [])).toEqual([
            { characterId: "c", id: "k", limit: 80, omitMeta: [], metaIfNotRevision: revision },
        ]);
        await chat.ensureFullChatLoaded(ref);
        read.mockClear();
        await chat.ensureChatTailLoaded(ref);
        expect(chat.chatWindow(ref)).toBeUndefined();
        expect(chat.findChat(ref)?.message).toHaveLength(300);
        expect(read).not.toHaveBeenCalled();
    });

    it("keeps the active generation's latest text over a stored prefix from an equal-revision window", async () => {
        const { chat, ref, server } = await windowed();
        const revision = server.chat("c", "k")!.revision;
        const generation = { jobId: "J", messageId: "m299", generationId: "g" };
        expect(chat.applyServerGeneration(ref, { ...generation, text: "row 299, live", seq: 1 })).toBe(true);
        expect(chat.applyServerGeneration(ref, { ...generation, text: "row 299, live and growing", seq: 2 })).toBe(
            true,
        );
        expect(server.chat("c", "k")!.data.message.at(-1)?.data).toBe("row 299");

        expect(await chat.loadChatWindow(ref, { startIndex: 295, limit: 5 })).toBe(true);

        expect(chat.heldChatRevision(ref)).toBe(revision);
        expect(chat.findChat(ref)?.message.at(-1)).toMatchObject({ chatId: "m299", data: "row 299, live and growing" });
    });

    it("advances the chat install version only when a window adopts a newer revision", async () => {
        const { chat, ref, server } = await windowed();
        const install = chat.chatInstallVersion(ref);
        const query = { startIndex: 295, limit: 5 };
        expect(await chat.loadChatWindow(ref, query)).toBe(true);
        expect(chat.chatInstallVersion(ref)).toBe(install);

        const original = server.chat("c", "k")!;
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: original.revision,
                ops: [{ op: "replace", chat: { ...original.data, name: "Updated from another tab" } }],
            },
        ]);
        const revision = server.chat("c", "k")!.revision;
        expect(revision).not.toBe(original.revision);
        expect(await chat.loadChatWindow(ref, query)).toBe(true);

        expect(chat.findChat(ref)?.name).toBe("Updated from another tab");
        expect(chat.heldChatRevision(ref)).toBe(revision);
        expect(chat.chatInstallVersion(ref)).toBe(install + 1);
    });

    it("counts optimistic append, removal and restoration in tail and middle-window coordinates", async () => {
        for (const end of [200, 300]) {
            const h = await windowed(100, end);
            const { chat, ref, server } = h;
            const expected = (totalMessages: number) => ({ startIndex: 100, totalMessages, partial: true });
            expect(chat.chatCoordinates(ref)).toEqual(expected(300));
            chat.appendMessage(ref, { chatId: "local", role: "user", data: "Local" });
            expect(chat.chatCoordinates(ref)).toEqual(expected(301));
            const removed = clone(chat.findChat(ref)!.message.slice(-2));
            chat.removeMessages(
                ref,
                removed.map((row) => row.chatId!),
            );
            expect(chat.chatCoordinates(ref)).toEqual(expected(299));
            expect(chat.restoreUnsentRemoval(ref, chat.chatOwnerToken(ref.chaId), `m${end - 2}`, removed)).toBe(true);
            expect(chat.chatCoordinates(ref)).toEqual(expected(301));
            server.close();
            serverHolder.current = null;
        }
    });

    it("distinguishes unloaded OOC anchors from gone ones and counts messages beyond the held window", async () => {
        const { chat, ref, server } = await windowed(100, 200);
        const { oocAnchorKnowledge, oocAnchorExists, oocMessagesAfterAnchor } =
            await import("../../ooc/oocSession.svelte");
        chat.setChatMeta(ref, { oocSegment: { id: "segment", anchorMessageId: "m50" } });
        expect(oocAnchorKnowledge(ref)).toEqual({ kind: "unknown" });
        expect(oocAnchorExists(ref)).toBeNull();
        expect(oocMessagesAfterAnchor(ref)).toBeNull();
        chat.setChatMeta(ref, { oocSegment: { id: "segment", anchorMessageId: "m150" } });
        expect(oocAnchorKnowledge(ref)).toEqual({ kind: "present", messagesAfter: 149 });
        expect(oocAnchorExists(ref)).toBe(true);
        expect(oocMessagesAfterAnchor(ref)).toBe(149);
        chat.appendMessage(ref, { chatId: "local", role: "user", data: "Local" });
        expect(oocMessagesAfterAnchor(ref)).toBe(150);
        chat.setChatMeta(ref, { oocSegment: { id: "segment", anchorMessageId: null } });
        expect(oocMessagesAfterAnchor(ref)).toBe(301);
        // A complete transcript can establish absence, rather than merely an unloaded position.
        server.close();
        serverHolder.current = null;
        const complete = await windowed(0, 300);
        const fullOoc = await import("../../ooc/oocSession.svelte");
        complete.chat.setChatMeta(complete.ref, { oocSegment: { id: "segment", anchorMessageId: "missing" } });
        expect(fullOoc.oocAnchorKnowledge(complete.ref)).toEqual({ kind: "gone" });
        expect(fullOoc.oocAnchorExists(complete.ref)).toBe(false);
        expect(fullOoc.oocMessagesAfterAnchor(complete.ref)).toBeNull();
    });

    it.each(["job resource", "idle whole read", "conflict whole read", "deferred whole read"])(
        "keeps a surviving tail anchor after a %s and still permits explicit full hydration",
        async (path) => {
            const h = await windowed();
            const { chat, ref, server, rows } = h;
            if (path === "deferred whole read") {
                chat.applyServerGeneration(ref, {
                    jobId: "J",
                    messageId: "m299",
                    generationId: "g",
                    text: "stream",
                    seq: 0,
                });
                chat.removeMessages(ref, ["m250", "m251"]);
            }
            const replacement = clone(server.chat("c", "k")!.data);
            replacement.message = [
                ...rows.slice(2, 250),
                ...rows.slice(251),
                { chatId: "new", role: "char", data: "New reply" },
            ];
            server.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: server.chat("c", "k")!.revision,
                    ops: [{ op: "replace", chat: replacement }],
                },
            ]);
            const copy = clone(server.chat("c", "k")!);
            if (path === "job resource") expect(chat.hydrateChat(copy, { jobId: "J", streaming: [] })).toBe(true);
            if (path === "idle whole read") {
                chat.noteRemoteChat(ref, copy.revision);
                expect(chat.finishIdleChatRefresh(copy, chat.chatNoticeSeq(ref))).toBe(true);
            }
            if (path === "conflict whole read") chat.acceptRemoteChat(copy);
            if (path === "deferred whole read") {
                h.recover(h.take());
                expect(chat.isChatDeferred("c\u0000k")).toBe(true);
                chat.endServerJob("J");
                chat.finishDeferredReload(copy);
                expect(chat.isChatDeferred("c\u0000k")).toBe(false);
            }
            expect(ids(chat.findChat(ref))).toEqual(
                [...rows.slice(100, 250), ...rows.slice(251), { chatId: "new" }].map((row) => row.chatId),
            );
            expect(chat.chatWindow(ref)).toMatchObject({
                startIndex: 98,
                totalMessages: 298,
                hasOlder: true,
                hasNewer: false,
            });
            expect((await chat.ensureFullChatLoaded(ref))?.message).toHaveLength(298);
            expect(chat.chatWindow(ref)).toBeUndefined();
        },
    );

    it.each([
        { via: "feed", change: "deletions outside the held rows" },
        { via: "job", change: "deletions outside the held rows" },
        { via: "feed", change: "an insertion before the held history" },
        { via: "job", change: "an insertion before the held history" },
    ])("recovers instead of installing $via patches with $change", async ({ via, change }) => {
        const deletion = change === "deletions outside the held rows";
        const { chat, ref, server, rows } = await windowed(100, deletion ? 180 : 300);
        const before = clone(chat.findChat(ref));
        const window = clone(chat.chatWindow(ref));
        const baseRevision = server.chat("c", "k")!.revision;
        const parts = baseRevision.split(":");
        const revision = `${parts[0]}:${parts[1]}:${Number(parts[2]) + 1}`;
        const body = deletion
            ? {
                  baseRevision,
                  count: 80,
                  messages: [],
                  removed: [...rows.slice(0, 100), ...rows.slice(180)].map((row) => row.chatId),
              }
            : {
                  baseRevision,
                  count: 301,
                  messages: [{ after: null, message: { chatId: "new", role: "user" as const, data: "New first row" } }],
              };
        if (via === "job") {
            expect(chat.hydrateChatPatch({ characterId: "c", id: "k", revision, ...body })).toBe("mismatch");
            expect(chat.isChatStale(ref)).toBe(true);
        } else {
            expect(chat.noteRemoteChat(ref, revision, body)).toBe("noticed");
            expect(chat.idleChatRefreshes()).toContainEqual(ref);
        }
        expect(chat.findChat(ref)).toEqual(before);
        expect(chat.chatWindow(ref)).toEqual(window);
        expect(chat.heldChatRevision(ref)).toBe(baseRevision);
    });

    it("preserves message, stored-translation, cached-translation, and partial drafts across window jumps, tail loads, and eviction reopen", async () => {
        const server = await StoreBackedServer.create({ lock: true, feed: true });
        const rows = Array.from({ length: 300 }, (_, i) => ({
            chatId: `m${i}`,
            role: i % 2 === 0 ? ("user" as const) : ("char" as const),
            data: `row ${i}`,
        }));
        const spareCount = 10;
        const chats = [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create" as const,
                        chat: { id: "k", name: "K", note: "", localLore: [], message: rows },
                    },
                ],
            },
            ...Array.from({ length: spareCount }, (_, i) => ({
                characterId: "c",
                chatId: `spare-${i}`,
                baseRevision: null,
                ops: [
                    {
                        op: "create" as const,
                        chat: {
                            id: `spare-${i}`,
                            name: `Spare ${i}`,
                            note: "",
                            localLore: [],
                            message: [{ chatId: `s-${i}`, role: "user" as const, data: `spare ${i}` }],
                        },
                    },
                ],
            })),
        ];
        server.store.applyChanges({
            ops: [{ kind: server.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
            chats,
        });
        const { chat, ref } = await boot(server);
        const drafts = await import("../messageEditorDrafts.svelte");
        expect(await chat.loadChatWindow(ref, { startIndex: 100, limit: 80 })).toBe(true);

        const msgDraft = drafts.openMessageEditorDraft(ref, "m150", "message", {
            text: "Message draft",
            base: "row 150",
        });
        const storedTranslation: MessageTranslation = {
            text: "Translated",
            sourceHash: "h150",
            targetLanguage: "en",
            translatedAt: 1,
            edited: false,
        };
        const translationDraft = drafts.openMessageEditorDraft(ref, "m150", "translation", {
            text: "Stored translation draft",
            base: JSON.stringify(storedTranslation),
            translation: { ref, messageId: "m150", sourceHash: "h150", base: storedTranslation },
        });
        const cacheSession = drafts.openCachedTranslationDraft(ref, "m150", "cache-k", null, "Cached");
        cacheSession.setText("Cached translation draft");
        cacheSession.release();
        const partialSession = drafts.openPartialEditorDraft(ref, "m150", null, "row 150", {
            start: 0,
            end: "row 150".length,
        });
        partialSession.setText("Partial draft");
        partialSession.release();
        flushSync();

        // Jump to another non-overlapping window that excludes m150.
        expect(await chat.loadChatWindow(ref, { startIndex: 200, limit: 40 })).toBe(true);
        flushSync();
        expect(chat.heldMessageById(ref, "m150")).toBeUndefined();
        expect(drafts.findMessageEditorDraft(ref, "m150", "message")).toBe(msgDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "translation")).toBe(translationDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "cache:cache-k")?.text).toBe("Cached translation draft");
        expect(partialSession.draft.open).toBe(true);
        expect(
            drafts.openPartialEditorDraft(ref, "m150", null, "row 150", { start: 0, end: "row 150".length }).draft.text,
        ).toBe("Partial draft");

        // Load the send tail window, still excluding m150.
        await chat.ensureChatTailLoaded(ref);
        flushSync();
        expect(chat.chatWindow(ref)?.hasOlder).toBe(true);
        expect(drafts.findMessageEditorDraft(ref, "m150", "message")).toBe(msgDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "translation")).toBe(translationDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "cache:cache-k")?.text).toBe("Cached translation draft");
        expect(partialSession.draft.open).toBe(true);

        // Evict k from memory by loading > MAX_LOADED_CHATS other chats and trimming.
        chat.selectChat("c", "spare-0");
        for (let i = 0; i < chat.MAX_LOADED_CHATS + 2; i++) {
            await chat.ensureChatWindowLoaded({ chaId: "c", chatId: `spare-${i}` });
        }
        chat.trimLoadedChats();
        flushSync();
        expect(chat.findChat(ref)).toBeUndefined();
        expect(drafts.findMessageEditorDraft(ref, "m150", "message")).toBe(msgDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "translation")).toBe(translationDraft);
        expect(drafts.findMessageEditorDraft(ref, "m150", "cache:cache-k")?.text).toBe("Cached translation draft");
        expect(partialSession.draft.open).toBe(true);

        // Reopen k as a windowed tail: drafts for unloaded m150 must remain intact.
        chat.selectChat("c", "k");
        await chat.ensureChatWindowLoaded(ref);
        flushSync();
        expect(chat.chatWindow(ref)?.hasOlder).toBe(true);
        expect(chat.heldMessageById(ref, "m150")).toBeUndefined();
        expect(drafts.findMessageEditorDraft(ref, "m150", "message")?.text).toBe("Message draft");
        expect(drafts.findMessageEditorDraft(ref, "m150", "translation")?.text).toBe("Stored translation draft");
        expect(drafts.findMessageEditorDraft(ref, "m150", "cache:cache-k")?.text).toBe("Cached translation draft");
        expect(partialSession.draft.open).toBe(true);
    });

    it("drops drafts for deleted messages on local removal, remote patch, full-copy projection, and ensureFullChatLoaded while keeping survivors", async () => {
        const { chat, ref, server, rows } = await windowed(220, 300);
        const drafts = await import("../messageEditorDrafts.svelte");

        const openAllKinds = (id: string, sourceText: string) => {
            const msg = drafts.openMessageEditorDraft(ref, id, "message", { text: `msg:${id}`, base: sourceText });
            const tr: MessageTranslation = {
                text: `tr:${id}`,
                sourceHash: `h:${id}`,
                targetLanguage: "en",
                translatedAt: 1,
                edited: false,
            };
            const storedTr = drafts.openMessageEditorDraft(ref, id, "translation", {
                text: `str:${id}`,
                base: JSON.stringify(tr),
                translation: { ref, messageId: id, sourceHash: `h:${id}`, base: tr },
            });
            const cache = drafts.openCachedTranslationDraft(ref, id, `ck:${id}`, null, "cached");
            cache.setText(`cache:${id}`);
            cache.release();
            const partial = drafts.openPartialEditorDraft(ref, id, null, sourceText, {
                start: 0,
                end: sourceText.length,
            });
            partial.setText(`partial:${id}`);
            partial.release();
            return { msg, storedTr, cache, partial };
        };
        const expectDraftsAlive = (id: string, alive: boolean) => {
            expect(Boolean(drafts.findMessageEditorDraft(ref, id, "message"))).toBe(alive);
            expect(Boolean(drafts.findMessageEditorDraft(ref, id, "translation"))).toBe(alive);
            expect(Boolean(drafts.findMessageEditorDraft(ref, id, `cache:ck:${id}`))).toBe(alive);
        };

        // Open drafts for in-window messages and off-window messages.
        openAllKinds("m250", "row 250");
        openAllKinds("m260", "row 260");
        openAllKinds("m270", "row 270");
        openAllKinds("m280", "row 280");
        openAllKinds("m290", "row 290");
        const offDeletedByProjection = openAllKinds("m10", "row 10");
        const offDeletedBeforeFull = openAllKinds("m20", "row 20");
        const offSurvivor = openAllKinds("m30", "row 30");
        flushSync();

        // 1. Local removeMessages drops only m250.
        chat.removeMessages(ref, ["m250"]);
        flushSync();
        expectDraftsAlive("m250", false);
        expectDraftsAlive("m290", true);
        expectDraftsAlive("m30", true);

        // Settle local removal before applying remote updates.
        const work = chat.takeChatWork(new Set());
        const body = chat.chatWorkBody(work);
        const acked = server.store.applyChanges({
            chats: body.chats.map((t) => JSON.parse(t)),
            chatOrders: body.chatOrders.map((t) => JSON.parse(t)),
        });
        chat.ackChatWork(work, acked.chats, acked.chatOrders);

        // 2. Remote patch with removed drops only m260.
        const revAfterLocal = server.chat("c", "k")!.revision;
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: revAfterLocal,
                ops: [{ op: "remove", ids: ["m260"] }],
            },
        ]);
        const revAfterPatch = server.chat("c", "k")!.revision;
        const serverCountAfterPatch = server.chat("c", "k")!.data.message.length;
        expect(
            chat.noteRemoteChat(ref, revAfterPatch, {
                baseRevision: revAfterLocal,
                count: serverCountAfterPatch,
                messages: [],
                removed: ["m260"],
            }),
        ).toBe("ignored");
        flushSync();
        expectDraftsAlive("m260", false);
        expectDraftsAlive("m290", true);
        expectDraftsAlive("m30", true);

        // 3. Full-copy projection via hydrateChat and acceptRemoteChat drops deleted off-window and in-window entries.
        const currentCopy = clone(server.chat("c", "k")!.data);
        currentCopy.message = currentCopy.message.filter((row) => row.chatId !== "m10" && row.chatId !== "m270");
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: revAfterPatch,
                ops: [{ op: "replace", chat: currentCopy }],
            },
        ]);
        const hydrationCopy = clone(server.chat("c", "k")!);
        expect(chat.hydrateChat(hydrationCopy, { jobId: "J-proj", streaming: [] })).toBe(true);
        flushSync();
        expect(chat.chatWindow(ref)?.hasOlder).toBe(true);
        expect(offDeletedByProjection.partial.draft.open).toBe(false);
        expectDraftsAlive("m10", false);
        expectDraftsAlive("m270", false);
        expectDraftsAlive("m280", true);
        expectDraftsAlive("m290", true);
        expectDraftsAlive("m30", true);

        const nextCopy = clone(server.chat("c", "k")!.data);
        nextCopy.message = nextCopy.message.filter((row) => row.chatId !== "m280");
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: hydrationCopy.revision,
                ops: [{ op: "replace", chat: nextCopy }],
            },
        ]);
        chat.acceptRemoteChat(clone(server.chat("c", "k")!));
        flushSync();
        expect(chat.chatWindow(ref)?.hasOlder).toBe(true);
        expectDraftsAlive("m280", false);
        expectDraftsAlive("m290", true);
        expectDraftsAlive("m30", true);

        // 4. Delete m20 on the server without notifying the tab yet, then upgrade via ensureFullChatLoaded.
        const finalCopy = clone(server.chat("c", "k")!.data);
        finalCopy.message = finalCopy.message.filter((row) => row.chatId !== "m20");
        server.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision: server.chat("c", "k")!.revision,
                ops: [{ op: "replace", chat: finalCopy }],
            },
        ]);
        await chat.ensureFullChatLoaded(ref);
        flushSync();
        expect(chat.chatWindow(ref)).toBeUndefined();
        expect(offDeletedBeforeFull.partial.draft.open).toBe(false);
        expectDraftsAlive("m20", false);
        expect(offSurvivor.partial.draft.open).toBe(true);
        expectDraftsAlive("m30", true);
        expectDraftsAlive("m290", true);
        expect(rows).toHaveLength(300);
    });
});
