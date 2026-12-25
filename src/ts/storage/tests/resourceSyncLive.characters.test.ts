import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeLockManager } from "./fakeLockManager";
import { characterTrashTransport } from "./fakeResourceServer";
import { advanceUntil, settleFlush } from "./flushRetry";
import { warmMutationGraph } from "./mutationStoresHarness";
import { createResourceSyncLifecycle } from "./resourceSyncLifecycle";
import { type ServerFeedEvent, StoreBackedServer } from "./storeBackedServer";

// Live updates for character lifecycle, field patches, and character-order repair over the real
// server store and change feed (split from `resourceSyncLive.test.ts`).

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: {
        error: vi.fn(),
        normal: vi.fn(),
        normalWait: vi.fn(async () => undefined),
        terminal: vi.fn(async () => undefined),
    },
}));

vi.mock("../serverAuth", async () =>
    (await import("./serverAuthMock")).createServerAuthMockForFetch((path, init) => server.current.fetch(path, init)),
);
vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertTerminal: alerts.terminal,
    }),
);
vi.mock("src/lang", () => ({
    language: { resourceReloaded: "reloaded", resourceRestored: "restored", chatGenerating: "generating" },
    changeLanguage: vi.fn<(typeof import("src/lang"))["changeLanguage"]>(),
}));
vi.mock("../../process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("../../parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("../../globalApi.svelte", async () => (await import("../../tests/globalApiMock")).createGlobalApiMock());

type Sync = typeof import("../resourceSync.svelte");
type Client = typeof import("../resourceClient");
type ChatModule = typeof import("../chatStore.svelte");
type Bootstrap = typeof import("../../bootstrap");
type SettingsViews = typeof import("../settingsViews.svelte");
type CharacterStore = typeof import("../characterStore.svelte");
type Selection = typeof import("../selection.svelte");

const m = (id: string, data: string, role: "user" | "char" = "user") => ({ role, data, chatId: id }) as any;
const chat = (id: string, messages: any[] = []) =>
    ({ id, name: id, note: "", localLore: [], message: messages }) as any;
const create = (characterId: string, id: string, messages: any[] = []) => ({
    characterId,
    chatId: id,
    baseRevision: null,
    ops: [{ op: "create", chat: chat(id, messages) }],
});

async function boot(options: { prepare?: (fake: StoreBackedServer) => void } = {}) {
    vi.resetModules();
    const fake = await StoreBackedServer.create({ lock: true, feed: true });
    fake.set("presets", "main", [
        { id: "pa", name: "p1" },
        { id: "pb", name: "p2" },
    ]);
    fake.set("modelPresets", "main", [
        { id: "ma", name: "m1" },
        { id: "mb", name: "m2" },
    ]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.store.applyChanges({
        ops: [
            { kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } },
            { kind: fake.kind("characters"), id: "d", baseRevision: null, data: { chaId: "d", name: "D" } },
        ],
        chats: [
            create("c", "k", [m("a", "A", "char"), m("b", "B", "char"), m("c", "C")]),
            create("c", "j"),
            create("d", "m", [m("x", "X")]),
        ],
    });
    options.prepare?.(fake);
    server.current = fake;

    const client: Client = await import("../resourceClient");
    const sync: Sync = await import("../resourceSync.svelte");
    const chatModule: ChatModule = await import("../chatStore.svelte");
    const bootstrap: Bootstrap = await import("../../bootstrap");
    const { settings }: SettingsViews = await import("../settingsViews.svelte");
    const { characterList }: CharacterStore = await import("../characterStore.svelte");
    const selection: Selection = await import("../selection.svelte");

    const snapshot = await fake.readAllWithChats();
    sync.seedResources(snapshot);
    chatModule.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter("c");
    chatModule.initializeChats();
    const adding = vi.spyOn(window, "addEventListener").mockImplementation(() => {});
    const addingDocument = vi.spyOn(document, "addEventListener").mockImplementation(() => {});
    adapters.start(sync);
    adding.mockRestore();
    addingDocument.mockRestore();
    await tick();
    await sync.flushResources();
    expect(fake.batchCount()).toBe(0);
    fake.requests.length = 0;
    fake.feedEvents.length = 0;

    const live = { paused: false, queue: [] as ServerFeedEvent[] };
    const deliver = (event: ServerFeedEvent) => {
        if (event.type === "change" && event.epoch === client.getResourceEpoch()) {
            sync.noteRemoteChanges(event.changes);
        }
    };
    fake.onFeed = (event) => (live.paused ? live.queue.push(event) : deliver(event));
    const flushFeed = () => {
        for (const event of live.queue.splice(0)) {
            deliver(event);
        }
    };

    const intercept = {
        hold: null as null | ((path: string) => boolean),
        release: null as null | (() => void),
        afterApply: null as null | ((path: string) => void),
        beforeRequest: null as null | ((path: string) => void),
    };
    const real = fake.fetch;
    server.current = Object.assign(Object.create(fake), {
        fetch: async (path: string, init?: RequestInit) => {
            intercept.beforeRequest?.(path);
            const response = real(path, init);
            if (intercept.afterApply) {
                const hook = intercept.afterApply;
                intercept.afterApply = null;
                hook(path);
            }
            if (intercept.hold?.(path)) {
                intercept.hold = null;
                await new Promise<void>((resolve) => (intercept.release = resolve));
            }
            return response;
        },
        close: () => fake.close(),
    });

    const characters = () => characterList() as any[];
    const character = (id = "c") => characters().find((entry: any) => entry.chaId === id);
    const chatIds = (id = "c") => chatModule.chatList(id).map((entry) => entry.id);
    const texts = (chaId: string, chatId: string) =>
        chatModule.findChat({ chaId, chatId })!.message.map((message: any) => message.data);
    return {
        fake,
        sync,
        chat: chatModule,
        selection,
        live,
        flushFeed,
        intercept,
        settings,
        characters,
        character,
        chatIds,
        texts,
    };
}

const adapters = createResourceSyncLifecycle();

beforeAll(() => warmMutationGraph(), 60_000);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.stubGlobal("location", { reload: vi.fn(), protocol: "http:", host: "test" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    adapters.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    server.current?.close();
});

const reads = (fake: StoreBackedServer) => fake.requests.filter((r) => r.path === "/api/resources/read").length;
const characterKind = (fake: StoreBackedServer) => fake.kind("characters");
async function settle(fake: StoreBackedServer) {
    await vi.advanceTimersByTimeAsync(1500);
    const before = { reads: reads(fake), batches: fake.batchCount(), all: fake.requests.length };
    await vi.advanceTimersByTimeAsync(5000);
    expect({ reads: reads(fake), batches: fake.batchCount(), all: fake.requests.length }).toEqual(before);
}
const noNotice = () => {
    expect(alerts.normal).not.toHaveBeenCalled();
    expect(alerts.error).not.toHaveBeenCalled();
};

/** Another writer's write on the server: a field patch of the character at its current revision. */
const patchCharacter = (
    fake: StoreBackedServer,
    id: string,
    patch: { set?: Record<string, unknown>; remove?: string[] },
): string =>
    fake.store.applyChanges({
        ops: [{ kind: fake.kind("characters"), id, baseRevision: fake.record("characters", id)!.revision, patch }],
    }).results[0].revision!;

describe("characters another writer created or deleted", () => {
    it("preserves an unsaved local character when a same-ID live read arrives, until its create conflicts", async () => {
        const { fake, sync, character, chatIds, texts, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "n", baseRevision: null, data: { chaId: "n", name: "Remote" } }],
            chats: [create("n", "remote-chat")],
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();

        const characterStore = await import("../characterStore.svelte");
        characterStore.addCharacter({
            chaId: "n",
            name: "Unsaved import",
            desc: "Local content",
            type: "character",
            chats: [chat("imported", [m("imported-message", "Local history")])],
        });
        await tick();
        intercept.release!();
        await vi.dynamicImportSettled();

        expect(character("n")).toMatchObject({ name: "Unsaved import", desc: "Local content" });
        expect(chatIds("n")).toEqual(["imported"]);
        expect(texts("n", "imported")).toEqual(["Local history"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();

        expect(await sync.flushResources()).toEqual({ discarded: ["characters/n"], refused: [] });
        await settle(fake);
        expect(character("n").name).toBe("Remote");
        expect(chatIds("n")).toEqual(["remote-chat"]);
        expect(fake.chat("n", "imported")).toBeNull();
        expect(alerts.normal).toHaveBeenCalledWith("reloaded");
    });

    it("inserts a new character with its chats, without a write", async () => {
        const { fake, chat, character, chatIds, texts } = await boot();
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "n", baseRevision: null, data: { chaId: "n", name: "N" } }],
            chats: [create("n", "q", [m("y", "Y")])],
        });
        await settle(fake);
        expect(character("n").name).toBe("N");
        expect(chatIds("n")).toEqual(["q"]);
        // The new character's chat arrived as a summary: loaded to read its messages.
        expect(chat.findChat({ chaId: "n", chatId: "q" })).toBeUndefined();
        await chat.ensureChatLoaded({ chaId: "n", chatId: "q" });
        expect(texts("n", "q")).toEqual(["Y"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("holds the empty chat order of a new character created without chats, so this tab's first chat for it is saved without a reload", async () => {
        // Before the fix the empty list left the order unheld: the character never counted as known
        // to the server, and its first chat's create waited forever (nothing saved, no notice).
        const { fake, chat, sync, character, chatIds } = await boot();
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "e", baseRevision: null, data: { chaId: "e", name: "E" } }],
        });
        await settle(fake);
        expect(character("e").name).toBe("E");
        expect(chatIds("e")).toEqual([]);
        expect(fake.order("e")!.ids).toEqual([]);
        expect(chat.heldOrderRevision("e")).toBe(fake.order("e")!.revision);
        expect(fake.batchCount()).toBe(0);

        // Opening it gives it its first chat: saved with the order on the next cycle.
        chat.ensureChat("e");
        const [first] = chatIds("e");
        await sync.flushResources();
        await settle(fake);
        expect(fake.chat("e", first)).not.toBeNull();
        expect(fake.order("e")!.ids).toEqual([first]);
        expect(chat.heldChatRevision({ chaId: "e", chatId: first })).toBe(fake.chat("e", first)!.revision);
        expect(chatIds("e")).toEqual([first]);
        noNotice();
    });

    it("removes a deleted selected character and moves the selection home; a recreation (a new incarnation) is inserted", async () => {
        const { fake, selection, characters, character, chatIds } = await boot();
        fake.store.delete(characterKind(fake), "c", fake.record("characters", "c")!.revision);
        await settle(fake);
        expect(character("c")).toBeUndefined();
        expect(characters().map((entry: any) => entry.chaId)).toEqual(["d"]);
        expect(selection.selectedIndex()).toBe(-1);
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "c", baseRevision: null, data: { chaId: "c", name: "C2" } }],
            chats: [create("c", "k2")],
        });
        await settle(fake);
        expect(character("c").name).toBe("C2");
        expect(chatIds("c")).toEqual(["k2"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("applies a cascaded deletion (the character, its chats, and its order) of a non-selected character", async () => {
        const { fake, characters } = await boot();
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        const event = fake.feedEvents.at(-1) as Extract<ServerFeedEvent, { type: "change" }>;
        expect(event.changes.chats).toEqual([{ characterId: "d", id: "m", revision: null }]);
        await settle(fake);
        expect(characters().map((entry: any) => entry.chaId)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("applies a delayed deletion and then the recreation that followed it", async () => {
        const { fake, character, chatIds, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "d", baseRevision: null, data: { chaId: "d", name: "D2" } }],
            chats: [create("d", "m2")],
        });
        intercept.release!();
        await settle(fake);
        expect(character("d").name).toBe("D2");
        expect(chatIds("d")).toEqual(["m2"]);
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("does not let a delayed deletion answer remove a newer incarnation a job installed meanwhile", async () => {
        const { fake, sync, live, character, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        live.paused = true;
        fake.set("characters", "d", { chaId: "d", name: "D again" });
        const recreated = fake.record("characters", "d")!;
        expect(
            sync.applyHydration({ kind: "characters", id: "d", revision: recreated.revision, data: recreated.data }),
        ).toBe(true);
        intercept.release!();
        await vi.advanceTimersByTimeAsync(0);
        expect(character("d")?.name).toBe("D again");
        live.paused = false;
        live.queue.length = 0;
        await settle(fake);
        expect(character("d")?.name).toBe("D again");
        expect(fake.batchCount()).toBe(0);
    });

    it("keeps a deletion announced while an older update's read was out", async () => {
        const { fake, character, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.set("characters", "d", { chaId: "d", name: "D1" });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        intercept.release!();
        await settle(fake);
        expect(character("d")).toBeUndefined();
        expect(fake.batchCount()).toBe(0);
    });

    it("reads the chat list again for a chat created while a new character's first read was out", async () => {
        const { fake, chatIds, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "e", baseRevision: null, data: { chaId: "e", name: "E" } }],
            chats: [create("e", "e1")],
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        fake.store.applyChanges({ chats: [create("e", "e2")] });
        intercept.release!();
        await settle(fake);
        expect(chatIds("e")).toEqual(["e1", "e2"]);
        expect(fake.batchCount()).toBe(0);
    });

    it("refreshes a chat edited while its new character's first read was out", async () => {
        const { fake, chat, texts, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "e", baseRevision: null, data: { chaId: "e", name: "E" } }],
            chats: [create("e", "e1", [m("t", "first")])],
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        // A message edit: a chat ref only, the order unchanged.
        fake.chatBatch([
            {
                characterId: "e",
                chatId: "e1",
                baseRevision: fake.chat("e", "e1")!.revision,
                ops: [{ op: "setText", id: "t", text: "second" } as any],
            },
        ]);
        intercept.release!();
        await settle(fake);
        // The chat arrived as a summary: the notice that reached the tab while the read was out
        // refreshed its summary (held at the server's revision), without loading it.
        expect(chat.findChat({ chaId: "e", chatId: "e1" })).toBeUndefined();
        expect(chat.heldChatRevision({ chaId: "e", chatId: "e1" })).toBe(fake.chat("e", "e1")!.revision);
        await chat.ensureChatLoaded({ chaId: "e", chatId: "e1" });
        expect(texts("e", "e1")).toEqual(["second"]);
        expect(fake.batchCount()).toBe(0);
    });

    it("settles a character created and deleted before this tab read it: no endless reads", async () => {
        const { fake, live, flushFeed, character } = await boot();
        live.paused = true;
        fake.set("characters", "x", { chaId: "x", name: "X" });
        fake.store.delete(characterKind(fake), "x", fake.record("characters", "x")!.revision);
        flushFeed();
        live.paused = false;
        await settle(fake);
        expect(reads(fake)).toBeLessThanOrEqual(1);
        expect(character("x")).toBeUndefined();
        expect(fake.batchCount()).toBe(0);
    });

    it("does not insert a character whose deletion was announced while its first read was out", async () => {
        const { fake, character, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id: "y", baseRevision: null, data: { chaId: "y", name: "Y" } }],
            chats: [create("y", "y1")],
        });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        // Its answer still holds the character; the deletion arrives before it.
        fake.store.delete(characterKind(fake), "y", fake.record("characters", "y")!.revision);
        intercept.release!();
        await settle(fake);
        expect(character("y")).toBeUndefined();
        expect(fake.batchCount()).toBe(0);
    });

    it("keeps the selected character after an earlier one is removed without writing", async () => {
        const { fake, selection, characters } = await boot();
        selection.selectCharacter("d");
        expect(selection.selection.characterId).toBe("d");
        const batches = fake.batchCount();
        fake.store.delete(characterKind(fake), "c", fake.record("characters", "c")!.revision);
        await settle(fake);
        expect(selection.selection.characterId).toBe("d");
        expect(selection.selectedIndex()).toBe(0);
        expect(characters()[0].chaId).toBe("d");
        expect(fake.batchCount()).toBe(batches);
    });
});

describe("a trashed character's create that the server answers with a conflict", () => {
    /** The clock when the character is added (the server stamps a later one), and the older mark this tab sends. */
    const NOW = Date.UTC(2026, 10, 2, 3, 4, 5, 678);
    const SENT_MARK = NOW - 86_400_000;

    /** Boots with the draft journal and adds trashed character `n` with one chat; the feed stays silent. */
    async function bootWithTrashed() {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        vi.spyOn(navigator, "locks", "get").mockReturnValue(createFakeLockManager());
        const booted = await boot();
        const journal = (await import("../draftJournal")).pageDraftJournal();
        expect(await journal.start()).toBe(true);
        booted.live.paused = true;
        vi.setSystemTime(NOW);
        const characterStore = await import("../characterStore.svelte");
        characterStore.addCharacter({
            chaId: "n",
            name: "Trashed",
            desc: "Local content",
            type: "character",
            trashTime: SENT_MARK,
            chats: [chat("imported", [m("imported-message", "Local history")])],
        });
        const close = async () => {
            booted.sync.stopResourceSync();
            await journal.close();
        };
        return { ...booted, journal, close };
    }

    it("recognizes its own create after a lost answer although the server stamped another mark, and keeps its chats and a later edit", async () => {
        const { fake, sync, journal, close, character, chatIds, texts } = await bootWithTrashed();
        try {
            fake.dropNextBatchResponse = true;
            const flushing = sync.flushResources();
            await advanceUntil(() => fake.record("characters", "n") !== null);
            // The server committed the create with its own clock; the answer never arrived.
            expect(fake.batchCount()).toBe(1);
            expect(fake.dropNextBatchResponse).toBe(false);
            const serverMark = fake.record("characters", "n")!.data.trashTime;
            expect(serverMark).toBeGreaterThanOrEqual(NOW);
            expect(character("n").trashTime).toBe(SENT_MARK);
            character("n").name = "Renamed since";

            expect(await settleFlush(flushing)).toEqual({ discarded: [], refused: [] });
            await settle(fake);
            expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });

            expect(character("n")).toMatchObject({
                name: "Renamed since",
                desc: "Local content",
                trashTime: serverMark,
            });
            expect(chatIds("n")).toEqual(["imported"]);
            expect(texts("n", "imported")).toEqual(["Local history"]);
            expect(fake.record("characters", "n")!.data).toMatchObject({
                name: "Renamed since",
                desc: "Local content",
                trashTime: serverMark,
            });
            expect(fake.order("n")!.ids).toEqual(["imported"]);
            expect(fake.texts("n", "imported")).toEqual(["Local history"]);
            noNotice();
            expect(await journal.listDrafts()).toEqual([]);
        } finally {
            await close();
        }
    });

    it.each([
        {
            title: "holds no trash mark",
            change: { trashTime: undefined },
            expected: { desc: "Local content", trashed: false },
        },
        {
            title: "is trashed but differs in another field",
            change: { desc: "Another writer's content" },
            expected: { desc: "Another writer's content", trashed: true },
        },
    ])("takes the server's copy with a notice and a draft when the record $title", async ({ change, expected }) => {
        const { fake, sync, journal, close, character, chatIds } = await bootWithTrashed();
        try {
            // Another writer takes the id first, with the record this tab sends except for `change`.
            fake.beforeNextBatch = () => {
                const sent = fake
                    .batchBodies()
                    .at(-1)
                    .ops.find((op: any) => op.id === "n").data;
                expect(sent.trashTime).toBe(SENT_MARK);
                fake.store.applyChanges({
                    ops: [{ kind: characterKind(fake), id: "n", baseRevision: null, data: { ...sent, ...change } }],
                    chats: [create("n", "theirs")],
                });
            };
            expect(await settleFlush(sync.flushResources())).toEqual({ discarded: ["characters/n"], refused: [] });
            await settle(fake);

            expect(character("n").desc).toBe(expected.desc);
            const serverMark = fake.record("characters", "n")!.data.trashTime;
            expect(serverMark >= NOW).toBe(expected.trashed);
            expect(character("n").trashTime).toBe(serverMark);
            expect(chatIds("n")).toEqual(["theirs"]);
            const drafts = (await journal.listDrafts()).filter((draft) => draft.scope === "record");
            expect(drafts.map((draft) => draft.target)).toEqual(["characters\0n"]);
            expect((await import("../../alert")).refusedDrafts.get(drafts[0].id)).toBeNull();
            expect(alerts.normal).not.toHaveBeenCalled();
        } finally {
            await close();
        }
    });
});

// A change-feed entry with a `RecordFieldPatch` (another writer's change of some character fields)
// is applied by `applyRemotePatch` without a read when this tab holds exactly its base and has no
// unsent change of the character; anything else is read whole as before. The remote-change
// listeners hear of every patch that changed a field.
describe("field patches another writer committed", () => {
    it("applies a remote field patch at once: no read, no write, no notice, the listener told once; the next local edit writes on the new revision", async () => {
        const { fake, sync, character } = await boot();
        const changed: string[] = [];
        sync.onRemoteRecordApplied((kind, id) => changed.push(`${kind}/${id}`));
        character("d").globalLore = [{ key: "k", content: "mine" }];
        await tick();
        await sync.flushResources();
        await settle(fake);
        const element = character("d");
        const entry = element.globalLore[0];
        const batches = fake.batchCount();
        const patched = patchCharacter(fake, "d", { set: { lastInteraction: 1234 } });
        // Applied inside the feed's delivery, before any cycle, and announced.
        expect(element.lastInteraction).toBe(1234);
        expect(sync.heldRecordRevision("characters", "d")).toBe(patched);
        expect(reads(fake)).toBe(0);
        expect(changed).toEqual(["characters/d"]);
        await settle(fake);
        expect(reads(fake)).toBe(0);
        expect(fake.batchCount()).toBe(batches);
        expect(changed).toEqual(["characters/d"]);
        noNotice();
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        // The untouched subtree's wrapper still writes into the same record, on the patched revision.
        entry.content = "edited after the patch";
        await tick();
        await sync.flushResources();
        const last = fake.batchBodies().at(-1) as any;
        expect(last.ops).toEqual([expect.objectContaining({ kind: "characters", id: "d", baseRevision: patched })]);
        expect(fake.record("characters", "d")!.data).toMatchObject({
            lastInteraction: 1234,
            globalLore: [{ key: "k", content: "edited after the patch" }],
        });
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("applies a patch of other fields raw, a removal included, and tells the listeners", async () => {
        const { fake, sync, character } = await boot();
        const changed: string[] = [];
        sync.onRemoteRecordApplied((kind, id) => changed.push(`${kind}/${id}`));
        fake.set("characters", "d", { ...fake.record("characters", "d")!.data, extra: "x" });
        await settle(fake);
        expect(reads(fake)).toBe(1);
        expect(character("d").extra).toBe("x");
        const patched = patchCharacter(fake, "d", { set: { name: "D2", lastInteraction: 9 }, remove: ["extra"] });
        expect(character("d")).toMatchObject({ name: "D2", lastInteraction: 9 });
        expect(character("d").extra).toBeUndefined();
        expect(sync.heldRecordRevision("characters", "d")).toBe(patched);
        expect(changed).toEqual(["characters/d", "characters/d"]);
        await settle(fake);
        expect(reads(fake)).toBe(1);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("reads the record whole for a patch it cannot take: a base it does not hold, a result that is not one write after the base, a malformed or duplicate field list, a fixed field, or a field the mirror only inherits", async () => {
        const { fake, sync, live, character } = await boot();
        const current = () => fake.record("characters", "d")!;
        const craft = (revision: string, patch: unknown) =>
            sync.noteRemoteChanges({
                resources: [{ kind: "characters", id: "d", revision, patch: patch as never }],
                chats: [],
                chatOrders: [],
            });
        let expectedReads = 0;
        /** Delivers a frame, then checks that the record was read whole and the mirror holds the server's copy. */
        const readWhole = async (revision: string, patch: unknown) => {
            craft(revision, patch);
            expectedReads += 1;
            await settle(fake);
            expect(reads(fake)).toBe(expectedReads);
            expect(sync.heldRecordRevision("characters", "d")).toBe(current().revision);
            expect(character("d").name).toBe(current().data.name);
            expect(fake.batchCount()).toBe(0);
        };
        live.paused = true;
        // A missed frame: the second of two patches names a base this tab never held.
        const first = patchCharacter(fake, "d", { set: { lastInteraction: 1 } });
        patchCharacter(fake, "d", { set: { lastInteraction: 2, name: "N1" } });
        const [missed, second] = live.queue.splice(0) as Extract<ServerFeedEvent, { type: "change" }>[];
        sync.noteRemoteChanges(second.changes);
        expect(character("d").lastInteraction).toBeUndefined();
        expectedReads += 1;
        await settle(fake);
        expect(reads(fake)).toBe(expectedReads);
        expect(character("d")).toMatchObject({ lastInteraction: 2, name: "N1" });
        expect(sync.heldRecordRevision("characters", "d")).toBe(current().revision);
        // The missed frame, delivered late, is older than the held revision: dropped.
        sync.noteRemoteChanges(missed.changes);
        expect(missed.changes.resources[0].revision).toBe(first);
        await settle(fake);
        expect(reads(fake)).toBe(expectedReads);

        // A result two writes after the base this tab holds.
        const held = current().revision;
        fake.set("characters", "d", { ...current().data, name: "N2" });
        fake.set("characters", "d", { ...current().data, name: "N3" });
        live.queue.length = 0;
        await readWhole(current().revision, { baseRevision: held, set: { name: "N3" }, remove: [] });

        // One real write each, announced with a patch this tab must not apply.
        const bad: ((base: string) => unknown)[] = [
            (base) => ({ baseRevision: base, set: { name: "N4" }, remove: ["name"] }),
            (base) => ({ baseRevision: base, set: { name: "N5" }, remove: ["desc", "desc"] }),
            (base) => ({ baseRevision: base, set: { name: "N6", type: "character" }, remove: [] }),
            (base) => ({ baseRevision: base, set: { name: "N7", chats: [] }, remove: [] }),
            (base) => ({ baseRevision: base, set: null, remove: [] }),
            (base) => ({ baseRevision: base, set: { name: "N9" }, remove: "name" }),
            (base) => ({ baseRevision: base, set: { name: "N10", toString: "own" }, remove: [] }),
            (base) => ({ baseRevision: 7, set: { name: "N11" }, remove: [] }),
        ];
        for (const [index, make] of bad.entries()) {
            const base = current().revision;
            fake.set("characters", "d", { ...current().data, name: `N${index + 4}` });
            live.queue.length = 0;
            await readWhole(current().revision, make(base));
        }
        // A real patch of a field the mirror object only inherits (`toString`) is read whole too.
        live.paused = false;
        patchCharacter(fake, "d", { set: { toString: "own", lastInteraction: 77 } });
        expectedReads += 1;
        await settle(fake);
        expect(reads(fake)).toBe(expectedReads);
        expect(sync.heldRecordRevision("characters", "d")).toBe(current().revision);
        expect(character("d").lastInteraction).toBe(77);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.batchCount()).toBe(0);
        noNotice();
    });

    it("leaves a patch alone while this tab has an unsent change of the character; its save merges the remote field through the 409 without a notice and tells the listener", async () => {
        const { fake, sync, character } = await boot();
        const changed: string[] = [];
        sync.onRemoteRecordApplied((kind, id) => changed.push(`${kind}/${id}`));
        character("d").desc = "mine";
        await tick();
        // Another writer's patch of an independent field lands before this tab's debounced save.
        patchCharacter(fake, "d", { set: { lastInteraction: 777 } });
        expect(character("d").lastInteraction).toBeUndefined();
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        expect(fake.record("characters", "d")!.data).toMatchObject({ desc: "mine", lastInteraction: 777 });
        expect(character("d")).toMatchObject({ desc: "mine", lastInteraction: 777 });
        expect(sync.heldRecordRevision("characters", "d")).toBe(fake.record("characters", "d")!.revision);
        // The rejected batch and the merged write; the merge took the server's field, so it is announced.
        expect(fake.batchCount()).toBe(2);
        expect(changed).toEqual(["characters/d"]);
        await settle(fake);
        expect(fake.batchCount()).toBe(2);
        expect(changed).toEqual(["characters/d"]);
        noNotice();
    });

    it("holds a patch that arrives while the character's save is in flight and applies it after the acknowledgement, without a read", async () => {
        const { fake, sync, character, intercept } = await boot();
        let patched = "";
        intercept.afterApply = (path) => {
            expect(path).toBe("/api/resources/batch");
            // Another writer patches right after this tab's save, before its answer arrives.
            patched = patchCharacter(fake, "d", { set: { lastInteraction: 55 } });
        };
        character("d").desc = "mine";
        await settle(fake);
        expect(character("d")).toMatchObject({ desc: "mine", lastInteraction: 55 });
        expect(sync.heldRecordRevision("characters", "d")).toBe(patched);
        expect(fake.record("characters", "d")!.data).toMatchObject({ desc: "mine", lastInteraction: 55 });
        expect(fake.batchCount()).toBe(1);
        expect(reads(fake)).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("keeps the patch of a revision a listing named first (the reconcile after a hello) and applies it in the cycle without a read", async () => {
        const { fake, sync, live, flushFeed, character, intercept } = await boot();
        live.paused = true;
        intercept.hold = (path) => path === "/api/resources/batch";
        character("d").desc = "mine";
        await tick();
        const flushing = sync.flushResources();
        await vi.advanceTimersByTimeAsync(600);
        expect(intercept.release).not.toBeNull();
        // While the save's answer is held: the patch, then the listing that names it, then its frame.
        const patched = patchCharacter(fake, "d", { set: { lastInteraction: 42 } });
        sync.reconcileRemote(fake.store.listRevisions());
        live.paused = false;
        flushFeed();
        expect(character("d").lastInteraction).toBeUndefined();
        intercept.release!();
        await flushing;
        await settle(fake);
        expect(character("d")).toMatchObject({ desc: "mine", lastInteraction: 42 });
        expect(sync.heldRecordRevision("characters", "d")).toBe(patched);
        expect(reads(fake)).toBe(0);
        expect(fake.batchCount()).toBe(1);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("applies a patch that arrived during an older whole read once that read landed, with no second read", async () => {
        const { fake, sync, character, intercept } = await boot();
        intercept.hold = (path) => path === "/api/resources/read";
        fake.set("characters", "d", { ...fake.record("characters", "d")!.data, name: "D remote" });
        await vi.advanceTimersByTimeAsync(100);
        expect(intercept.release).not.toBeNull();
        const patched = patchCharacter(fake, "d", { set: { lastInteraction: 5 } });
        intercept.release!();
        await settle(fake);
        expect(character("d")).toMatchObject({ name: "D remote", lastInteraction: 5 });
        expect(sync.heldRecordRevision("characters", "d")).toBe(patched);
        expect(reads(fake)).toBe(1);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });
});

// After another writer's `characterOrder` reached the mirror (a whole read or the feed's item
// patch), the add-only repair `loadData` registers through `watchRemoteRecords` appends a live
// character this tab holds that the order lacks, confirmed by a read of the server copy, and never
// removes an entry: an id this tab cannot resolve yet keeps its folder. A read answered while a
// newer order arrived (remotely, even with the same text, or locally) is dropped and the repair
// reads again from the newest order.
describe("the character order another writer replaced", () => {
    const FOLDER_ORDER = [
        { id: "f1", name: "F1", data: ["c"] },
        { id: "f2", name: "F2", data: ["d"] },
    ];

    /** The fixture's boot with the order seeded on the server and the real listener registration of `loadData`. */
    async function bootWithOrder(order: unknown) {
        const booted = await boot({ prepare: (fake) => fake.set("characterOrder", "main", order) });
        const bootstrap: Bootstrap = await import("../../bootstrap");
        bootstrap.watchRemoteRecords();
        expect(plainOrder(booted.settings)).toEqual(order);
        return booted;
    }
    const plainOrder = (settings: { characterOrder: unknown }) => JSON.parse(JSON.stringify(settings.characterOrder));
    const serverOrder = (fake: StoreBackedServer) => fake.record("characterOrder", "main")!.data;
    /** The repair's reads: the requests naming character records only (a live update's read names its own kind). */
    const repairReads = (fake: StoreBackedServer) =>
        fake.requests
            .filter((request) => request.path === "/api/resources/read")
            .map((request) => (request.body as { refs?: { kind: string; id: string }[] })?.refs ?? [])
            .filter((refs) => refs.length > 0 && refs.every((ref) => ref.kind === "characters"));
    /** Whether the request just recorded is a repair read (for `intercept.hold`). */
    const lastIsRepairRead = (fake: StoreBackedServer, path: string) => {
        const refs = (fake.requests.at(-1)?.body as { refs?: { kind: string }[] })?.refs ?? [];
        return path === "/api/resources/read" && refs.length > 0 && refs.every((ref) => ref.kind === "characters");
    };
    /** Every write of the order this tab sent, as its data (an order of plain ids is never item-patched). */
    const orderWrites = (fake: StoreBackedServer) =>
        fake.batchBodies().flatMap((batch: any) =>
            (batch.ops as any[])
                .filter((op) => op.kind === "characterOrder")
                .map((op) => {
                    expect(op).not.toHaveProperty("patch");
                    return op.data;
                }),
        );
    /** "Another tab" creates character `e` without this tab hearing of it yet (its feed event waits). */
    const createUnannounced = (fake: StoreBackedServer, live: { paused: boolean }, id: string) => {
        live.paused = true;
        fake.store.applyChanges({
            ops: [{ kind: characterKind(fake), id, baseRevision: null, data: { chaId: id, name: id.toUpperCase() } }],
        });
        live.paused = false;
    };
    /** Lets the repair's read and the save of its append run, then asserts quiescence. */
    const settleRepair = async (fake: StoreBackedServer) => {
        await vi.advanceTimersByTimeAsync(3000);
        await settle(fake);
    };

    it("keeps an id it cannot resolve yet in its folder after a whole-record replacement, writes nothing, and the character then arrives in that folder", async () => {
        const { fake, sync, live, flushFeed, settings, characters } = await bootWithOrder(["c", "d"]);
        createUnannounced(fake, live, "e");
        const replaced = ["c", { id: "f", name: "F", data: ["d", "e"] }];
        fake.set("characterOrder", "main", replaced);
        await settleRepair(fake);
        expect(plainOrder(settings)).toEqual(replaced);
        expect(characters().map((entry) => entry.chaId)).toEqual(["c", "d"]);
        // The order's own read; every character this tab holds is ordered, so the repair reads nothing.
        expect(reads(fake)).toBe(1);
        expect(repairReads(fake)).toEqual([]);
        expect(fake.batchCount()).toBe(0);
        flushFeed();
        await settleRepair(fake);
        expect(characters().map((entry) => entry.chaId)).toEqual(["c", "d", "e"]);
        expect(plainOrder(settings)).toEqual(replaced);
        // What the sidebar then lists: the repair of the next add or remove keeps the folder too.
        const { checkCharOrder } = await import("../characterOrder");
        checkCharOrder();
        expect(plainOrder(settings)).toEqual(replaced);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("applies the feed's item patch of a folder order without a read and keeps the unresolved id in its folder", async () => {
        const { fake, sync, live, flushFeed, settings, characters } = await bootWithOrder(FOLDER_ORDER);
        createUnannounced(fake, live, "e");
        fake.store.applyChanges({
            ops: [
                {
                    kind: fake.kind("characterOrder"),
                    id: "main",
                    baseRevision: fake.record("characterOrder", "main")!.revision,
                    patch: { changes: [{ id: "f2", set: { data: ["d", "e"] } }] },
                },
            ],
        });
        const event = fake.feedEvents.at(-1) as Extract<ServerFeedEvent, { type: "change" }>;
        expect(event.changes.resources[0]).toMatchObject({ kind: "characterOrder", patch: expect.anything() });
        const patched = [FOLDER_ORDER[0], { id: "f2", name: "F2", data: ["d", "e"] }];
        expect(plainOrder(settings)).toEqual(patched);
        await settleRepair(fake);
        expect(reads(fake)).toBe(0);
        expect(fake.batchCount()).toBe(0);
        expect(plainOrder(settings)).toEqual(patched);
        flushFeed();
        await settleRepair(fake);
        expect(characters().map((entry) => entry.chaId)).toEqual(["c", "d", "e"]);
        expect(plainOrder(settings)).toEqual(patched);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("appends a live character this tab holds that another writer's order lacks: one read of the candidate, one order write, nothing echoed", async () => {
        const { fake, sync, settings } = await bootWithOrder(["c", "d"]);
        fake.set("characterOrder", "main", ["c"]);
        await settleRepair(fake);
        expect(repairReads(fake)).toEqual([[{ kind: "characters", id: "d" }]]);
        expect(plainOrder(settings)).toEqual(["c", "d"]);
        expect(serverOrder(fake)).toEqual(["c", "d"]);
        expect(orderWrites(fake)).toEqual([["c", "d"]]);
        expect(fake.batchCount()).toBe(1);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("does not append a saved character whose server record is gone: another tab deleted it with its order entry, and the deletion reaches this tab later", async () => {
        const { fake, sync, live, flushFeed, settings, characters } = await bootWithOrder(["c", "d"]);
        live.paused = true;
        fake.store.delete(characterKind(fake), "d", fake.record("characters", "d")!.revision);
        live.paused = false;
        fake.set("characterOrder", "main", ["c"]);
        await settleRepair(fake);
        expect(repairReads(fake)).toEqual([[{ kind: "characters", id: "d" }]]);
        expect(characters().map((entry) => entry.chaId)).toEqual(["c", "d"]);
        expect(plainOrder(settings)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        flushFeed();
        await settleRepair(fake);
        expect(characters().map((entry) => entry.chaId)).toEqual(["c"]);
        expect(plainOrder(settings)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("does not append a character the server holds as trashed while this tab's copy is still live", async () => {
        const { fake, sync, live, flushFeed, settings, character } = await bootWithOrder(["c", "d"]);
        live.paused = true;
        const trashed = await characterTrashTransport(fake).fetch("/api/character-trash/trash", {
            method: "POST",
            headers: { "x-resource-epoch": fake.store.epoch() },
            body: JSON.stringify({ characterId: "d", revision: fake.record("characters", "d")!.revision }),
        });
        expect(trashed.status).toBe(200);
        const { trashTime } = await trashed.json();
        live.paused = false;
        fake.set("characterOrder", "main", ["c"]);
        await settleRepair(fake);
        expect(repairReads(fake)).toEqual([[{ kind: "characters", id: "d" }]]);
        expect(character("d").trashTime).toBeUndefined();
        expect(plainOrder(settings)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        flushFeed();
        await settleRepair(fake);
        expect(character("d").trashTime).toBe(trashTime);
        expect(plainOrder(settings)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("drops a read answered live while another writer's order (the same text) arrived, reads again, and appends nothing the newer read refuses", async () => {
        const { fake, sync, live, flushFeed, settings, character, intercept } = await bootWithOrder(["c", "d"]);
        intercept.hold = (path) => lastIsRepairRead(fake, path);
        fake.set("characterOrder", "main", ["c"]);
        await vi.advanceTimersByTimeAsync(1500);
        // The repair's read of `d` was answered "live" and is held.
        expect(intercept.release).not.toBeNull();
        expect(repairReads(fake)).toHaveLength(1);
        // Meanwhile another tab trashes `d` (this tab hears of it only later) and writes the same order again.
        live.paused = true;
        const trashed = await characterTrashTransport(fake).fetch("/api/character-trash/trash", {
            method: "POST",
            headers: { "x-resource-epoch": fake.store.epoch() },
            body: JSON.stringify({ characterId: "d", revision: fake.record("characters", "d")!.revision }),
        });
        expect(trashed.status).toBe(200);
        const { trashTime } = await trashed.json();
        live.paused = false;
        fake.set("characterOrder", "main", ["c"]);
        await vi.advanceTimersByTimeAsync(1500);
        expect(sync.heldRecordRevision("characterOrder", "main")).toBe(fake.record("characterOrder", "main")!.revision);
        intercept.release!();
        await settleRepair(fake);
        // The held answer was dropped: a fresh read, which finds `d` trashed, and no order write at all.
        expect(repairReads(fake)).toEqual([[{ kind: "characters", id: "d" }], [{ kind: "characters", id: "d" }]]);
        expect(character("d").trashTime).toBeUndefined();
        expect(plainOrder(settings)).toEqual(["c"]);
        expect(fake.batchCount()).toBe(0);
        flushFeed();
        await settleRepair(fake);
        expect(character("d").trashTime).toBe(trashTime);
        expect(fake.batchCount()).toBe(0);
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });

    it("drops a read answered while this tab changed the order, keeps that edit, and appends to it from a fresh read", async () => {
        const { fake, sync, settings, intercept } = await bootWithOrder(["c", "d"]);
        intercept.hold = (path) => lastIsRepairRead(fake, path);
        fake.set("characterOrder", "main", ["c"]);
        await vi.advanceTimersByTimeAsync(1500);
        expect(intercept.release).not.toBeNull();
        expect(repairReads(fake)).toHaveLength(1);
        const folder = { id: "g", name: "G", color: "", data: ["c"] };
        settings.characterOrder = [folder];
        await tick();
        intercept.release!();
        await settleRepair(fake);
        expect(repairReads(fake)).toEqual([[{ kind: "characters", id: "d" }], [{ kind: "characters", id: "d" }]]);
        expect(plainOrder(settings)).toEqual([folder, "d"]);
        expect(serverOrder(fake)).toEqual([folder, "d"]);
        // No write of the dropped answer's result (`["c", "d"]`): every order this tab sent holds the edit.
        const writes = orderWrites(fake);
        expect(writes.length).toBeGreaterThan(0);
        for (const write of writes) {
            expect(write[0]).toEqual(folder);
        }
        expect(await sync.flushResources()).toEqual({ discarded: [], refused: [] });
        noNotice();
    });
});
