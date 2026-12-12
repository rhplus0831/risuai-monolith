import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOp } from "../../../../shared/chats.ts";
import type { ChannelAnswer, GenerationCallbackEvent, GenerationEvent } from "../../../../shared/jobs.ts";
import {
    revisionDigest,
    type ResourceChangesSince,
    type ResourceReadKindsResult,
} from "../../../../shared/resources.ts";
import { deferred } from "./fakeResourceServer";
import { bootMutations, refJ, refK } from "./mutationStoresHarness";
import type { StoreBackedServer } from "./storeBackedServer";
import type { ChannelTransport } from "../../network/jobChannel";
import { FakeSocket } from "../../network/tests/eventSocket";

// Client-side efficiency regressions: job chatPatch metaFields installation, compact patchText and
// patchLore emission with durable journal forms, callback barrier receipt batch reads, and
// boot-seeded EventFeed reconciliation with replay payload hints.

const { server } = vi.hoisted(() => ({
    server: { current: null as Pick<StoreBackedServer, "fetch" | "close"> | null },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMock({
        authFetch: (path, init) => server.current!.fetch(path, init),
    }),
);
vi.mock("../../alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lang", () => ({
    language: {
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        resourceSaveTimedOut: "save response timed out",
        chatGenerating: "generating",
        chatSaveRefused: "refused",
    },
    changeLanguage: vi.fn(),
}));
vi.mock("../../process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
vi.mock("../../parser/parser.svelte", () => ({ risuChatParser: vi.fn((text: string) => text) }));
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());
vi.mock("../../process/mcp/pluginmcp", () => ({ registeredCustomPluginMCPs: new Map() }));

describe("client delta hydration, compact edits, callback receipts, and boot-seeded event feed", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    });

    afterEach(() => {
        server.current?.close();
        server.current = null;
        vi.useRealTimers();
    });

    it("applies job chatPatch metaFields while preserving unchanged memos and rejects conflicting meta+metaFields", async () => {
        vi.resetModules();
        const { fake, chat } = await bootMutations((s) => {
            server.current = s;
        });
        const transport = await import("../../network/generationJobs");
        const memos: Record<string, { text: string; messageIds: string[]; createdAt: number; updatedAt: number }> = {};
        for (let i = 0; i < 10; i++) {
            memos[`m-${i}`] = { text: "memo-" + "z".repeat(1000), messageIds: [], createdAt: i + 1, updatedAt: i + 1 };
        }
        chat.setChatMeta(refK, { memos, scriptstate: { keep: "ok" } });
        const sync = await import("../resourceSync.svelte");
        await sync.flushResources();
        const baseRevision = chat.heldChatRevision(refK)!;
        const nextRevision = fake.chatBatch([
            {
                characterId: "c",
                chatId: "k",
                baseRevision,
                ops: [{ op: "meta", merge: { scriptstate: { added: "yes" } } }],
            },
        ]).chats[0].revision!;

        const follow = { send: vi.fn<ChannelTransport["send"]>(() => true) };
        transport.applyGenerationEvent(
            "J1",
            refK,
            {
                type: "chatPatch",
                epoch: fake.store.epoch(),
                characterId: "c",
                id: "k",
                baseRevision,
                revision: nextRevision,
                metaFields: { set: {}, remove: [], merge: { scriptstate: { added: "yes" } } },
                count: chat.findChat(refK)!.message.length,
                streaming: [],
            },
            follow,
        );
        expect(chat.heldChatRevision(refK)).toBe(nextRevision);
        expect(chat.findChat(refK)!.scriptstate).toEqual({ keep: "ok", added: "yes" });
        expect(Object.keys(chat.findChat(refK)!.memos ?? {})).toHaveLength(10);
        expect(follow.send).not.toHaveBeenCalled();

        // Both meta and metaFields in one patch mismatches and requests resync without advancing revision.
        const bogusRev = nextRevision.replace(/:(\d+)$/, (_, n) => `:${Number(n) + 1}`);
        transport.applyGenerationEvent(
            "J1",
            refK,
            {
                type: "chatPatch",
                epoch: fake.store.epoch(),
                characterId: "c",
                id: "k",
                baseRevision: nextRevision,
                revision: bogusRev,
                meta: { note: "bad" },
                metaFields: { set: { note: "bad" }, remove: [] },
                count: chat.findChat(refK)!.message.length,
                streaming: [],
            } as unknown as GenerationEvent,
            follow,
        );
        expect(chat.heldChatRevision(refK)).toBe(nextRevision);
        expect(follow.send).toHaveBeenCalledWith({ type: "resync" });
    });

    it("emits compact patchText and patchLore ops while falling back to whole meta.set for id-less lore", async () => {
        vi.resetModules();
        const { fake, chat } = await bootMutations((s) => {
            server.current = s;
        });
        const sync = await import("../resourceSync.svelte");
        const longBody = "start-" + "b".repeat(4000) + "-end";
        const loreWithIds = Array.from({ length: 40 }, (_, i) => ({
            id: `lore-${i}`,
            key: `k${i}`,
            comment: `c${i}`,
            content: "content-" + "y".repeat(300),
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
            mode: "normal" as const,
        }));
        chat.setMessageText(refK, "a", longBody);
        chat.setChatMeta(refK, { localLore: loreWithIds });
        await sync.flushResources();

        const sentOps = (): ChatOp[] =>
            fake.requests
                .filter(({ path }) => path === "/api/resources/batch")
                .flatMap(({ body }) => body.chats?.flatMap(({ ops }: { ops: ChatOp[] }) => ops) ?? []);
        fake.requests.length = 0;
        chat.setMessageText(refK, "a", "start-" + "Z".repeat(5) + "b".repeat(3995) + "-end");
        const updatedLore = loreWithIds.map((entry, index) =>
            index === 10 ? { ...entry, content: "edited-lore-10" } : entry,
        );
        chat.setChatMeta(refK, { localLore: updatedLore });

        // Durable journal layer preserves complete setText / meta intent for recovery.
        const projection = chat.chatJournal.project({ scope: "chat", target: "c\u0000k" });
        const journalPending = projection.scope === "chat" ? projection.layers.pending : undefined;
        expect(journalPending?.ops.map((entry) => entry.op.op)).toEqual(["setText", "meta"]);

        await sync.flushResources();
        const ops = sentOps();
        const textOp = ops.find((op) => op.op === "patchText");
        const loreOp = ops.find((op) => op.op === "patchLore");
        expect(textOp).toBeDefined();
        expect(JSON.stringify(textOp).length).toBeLessThan(400);
        expect(loreOp).toBeDefined();
        expect(JSON.stringify(loreOp).length).toBeLessThan(2000);
        expect(fake.chat("c", "k")!.data.message.find((msg) => msg.chatId === "a")!.data).toBe(
            "start-ZZZZZ" + "b".repeat(3995) + "-end",
        );

        // Repeat the same compact edit with one untouched legacy row in the list.
        const { id: _id, ...legacy } = loreWithIds[0];
        chat.replaceChat(refK, { ...chat.findChat(refK)!, localLore: [legacy, ...loreWithIds.slice(1)] });
        await sync.flushResources();
        fake.requests.length = 0;
        const edited = [legacy, ...updatedLore.slice(1)];
        chat.setChatMeta(refK, { localLore: edited });
        await sync.flushResources();
        expect(sentOps()).toEqual([{ op: "meta", set: { localLore: edited }, unset: [] }]);
        expect(fake.chat("c", "k")!.data.localLore).toEqual(edited);
    });

    it("reads both missing receipts in one request before the hook and skips reads on the next callback", async () => {
        vi.resetModules();
        const { fake, chat, characterList } = await bootMutations((s) => {
            server.current = s;
        });
        const transport = await import("../../network/generationJobs");
        const hooks = await import("../../plugins/pluginHooks");
        const reads = () => fake.requests.filter(({ path }) => path === "/api/resources/read").map(({ body }) => body);

        const charKind = fake.kinds.get("characters")!;
        const currentChar = fake.store.get(charKind, "c")!;
        const nextChar = fake.store.put(
            charKind,
            "c",
            { ...(currentChar.data as object), name: "Updated By Server" },
            currentChar.revision,
        );

        const nextChat = fake.chatBatch([
            {
                characterId: "c",
                chatId: "j",
                baseRevision: fake.chat("c", "j")!.revision,
                ops: [{ op: "meta", set: { name: "Updated Sibling" } }],
            },
        ]).chats[0];

        const hook = (text: string) => `${text}:${characterList()[0].name}:${chat.findChat(refJ)?.name}`;
        hooks.pluginHooks.editoutput.add(hook);
        const callback = (id: string): GenerationCallbackEvent => ({
            type: "callback",
            epoch: fake.store.epoch(),
            id,
            jobId: "J2",
            name: "editoutput",
            targets: { chatRef: refK, presetId: "", modelPresetId: "", personaId: "" },
            revisions: [
                { kind: "chats", id: "k", characterId: "c", revision: fake.chat("c", "k")!.revision },
                { kind: "characters", id: "c", revision: nextChar.revision },
                { kind: "chats", id: "j", characterId: "c", revision: nextChat.revision! },
            ],
            payload: { text: "hi" },
            deadline: Date.now() + 60_000,
        });

        const runCallback = async (id: string) => {
            const answered = deferred();
            const answers: ChannelAnswer[] = [];
            transport.applyGenerationEvent("J2", refK, callback(id), {
                send(message) {
                    if (message.type === "answer") {
                        answers.push(message);
                        answered.resolve();
                    }
                    return true;
                },
            });
            await answered.promise;
            expect(answers).toMatchObject([{ id, outcome: "answered", value: "hi:Updated By Server:Updated Sibling" }]);
        };
        await runCallback("cb-1");
        expect(reads()).toMatchObject([
            { refs: [{ kind: "characters", id: "c" }], chats: [{ characterId: "c", id: "j" }] },
        ]);

        fake.requests.length = 0;
        await runCallback("cb-2");
        expect(reads()).toEqual([]);
    });

    it("seeds EventFeed from boot snapshot to skip initial revision listing and applies replay delta hints on intervening writes", async () => {
        vi.resetModules();
        const browserSocket = globalThis.WebSocket;
        FakeSocket.instances = [];
        vi.stubGlobal("WebSocket", FakeSocket);
        try {
            const { fake, sync } = await bootMutations((s) => {
                server.current = s;
            });
            const requests: string[] = [];
            const originalFetch = fake.fetch.bind(fake);
            server.current = {
                close: () => fake.close(),
                fetch: async (path, init) => {
                    requests.push(path);
                    return originalFetch(path, init);
                },
            };
            type ReplayStore = {
                cursor(): number;
                listChanges(since: number, until: number, epoch: string): ResourceChangesSince;
            };
            const firstStore = fake.store as typeof fake.store & ReplayStore;
            const feed = await import("../../network/eventFeed");
            const epoch = fake.store.epoch();

            // 1. Clean boot -> initial hello matches digest with 0 HTTP requests.
            feed.startEventFeed();
            expect(sync.takeBootEventFeedSeed()).toBeNull();
            await vi.advanceTimersByTimeAsync(0);
            const ws1 = FakeSocket.instances.at(-1)!;
            ws1.open();
            ws1.frame({
                type: "hello",
                epoch,
                cursor: firstStore.cursor(),
                digest: revisionDigest(fake.store.listRevisions()),
                streaming: [],
                memoryTasks: [],
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(requests).toEqual([]);
            feed.stopEventFeed();
            fake.close();

            // 2. Intervening single chat edit between boot snapshot and initial hello replays via ?since=
            //    with retained patch payload and installs without a whole-chat /api/resources/read.
            vi.resetModules();
            FakeSocket.instances = [];
            const second = await bootMutations((s) => {
                server.current = s;
            });
            const secondStore = second.fake.store as typeof second.fake.store & ReplayStore;
            const secondRequests: string[] = [];
            const originalSecondFetch = second.fake.fetch.bind(second.fake);
            server.current = {
                close: () => second.fake.close(),
                fetch: async (path, init) => {
                    secondRequests.push(path);
                    const url = new URL(path, "http://localhost");
                    if (url.pathname === "/api/resources/revisions" && url.searchParams.has("since")) {
                        return Response.json(
                            secondStore.listChanges(
                                Number(url.searchParams.get("since")),
                                Number(url.searchParams.get("until")),
                                url.searchParams.get("epoch") ?? "",
                            ),
                        );
                    }
                    return originalSecondFetch(path, init);
                },
            };
            const feed2 = await import("../../network/eventFeed");
            const secondEpoch = second.fake.store.epoch();
            const bootSnapshot: ResourceReadKindsResult = {
                ...second.fake.store.readKinds([...second.fake.kinds.values()], { chatSummaries: true }),
            };
            const since = bootSnapshot.cursor!;
            second.sync.seedResources(bootSnapshot);
            const baseRev = second.chat.heldChatRevision(refK)!;
            second.fake.chatBatch([
                {
                    characterId: "c",
                    chatId: "k",
                    baseRevision: baseRev,
                    ops: [{ op: "meta", set: { note: "replayed delta note" } }],
                },
            ]);
            const until = secondStore.cursor();
            secondRequests.length = 0;

            feed2.startEventFeed();
            expect(second.sync.takeBootEventFeedSeed()).toBeNull();
            await vi.advanceTimersByTimeAsync(0);
            const ws2 = FakeSocket.instances.at(-1)!;
            ws2.open();
            ws2.frame({
                type: "hello",
                epoch: secondEpoch,
                cursor: until,
                digest: revisionDigest(second.fake.store.listRevisions()),
                streaming: [],
                memoryTasks: [],
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(secondRequests).toEqual([
                `/api/resources/revisions?since=${since}&until=${until}&epoch=${secondEpoch}`,
            ]);
            expect(second.chat.findChat(refK)!.note).toBe("replayed delta note");
            feed2.stopEventFeed();
        } finally {
            vi.stubGlobal("WebSocket", browserSocket);
        }
    });
});
