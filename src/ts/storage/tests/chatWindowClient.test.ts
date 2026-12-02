import { afterEach, describe, expect, it, vi } from "vitest";
import { StoreBackedServer } from "./storeBackedServer";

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
