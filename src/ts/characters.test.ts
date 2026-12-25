import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { RESOURCE_KIND } from "../../shared/resources.ts";
import type { Message } from "../../shared/database.ts";
import { characterTrashTransport, deferred } from "./storage/tests/fakeResourceServer";
import { StoreBackedServer } from "./storage/tests/storeBackedServer";
import { warmMutationGraph } from "./storage/tests/mutationStoresHarness";
import { createResourceSyncLifecycle } from "./storage/tests/resourceSyncLifecycle";

// Trash actions run against the real store so confirmations guard both characters and their chats.
const NOW = 2_000_000_000_000;

const { server, alerts } = vi.hoisted(() => ({
    server: { current: null as any },
    alerts: { error: vi.fn(), normal: vi.fn(), normalWait: vi.fn(async () => undefined), confirm: vi.fn() },
}));

vi.mock("./storage/serverAuth", async () =>
    (await import("./storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: (path, init, options) => {
            options?.beforeDispatch?.();
            return server.current.fetch(path, init);
        },
    }),
);
vi.mock("./alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertError: alerts.error,
        alertNormal: alerts.normal,
        alertReloadNotice: alerts.normal,
        alertNormalWait: alerts.normalWait,
        alertConfirm: alerts.confirm,
    }),
);
vi.mock("src/lang", () => ({
    language: {
        resourceReloaded: "reloaded",
        resourceRestored: "restored",
        removeConfirm: "?",
        removeConfirm2: "?",
        characterCatalog: { duplicateFailed: "Could not duplicate" },
        characterVersions: { duplicateLeftOut: (count: number) => `Left out ${count} pinned chats` },
        characterTrash: {
            confirm: (name: string, days: number) => `Trash ${name} for ${days} days?`,
            changed: "changed",
            unknown: "unknown",
            notSent: "not sent",
            saving: "saving",
            useTrash: "use trash",
        },
    },
    changeLanguage: vi.fn(),
}));
vi.mock("./process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("./parser/parser.svelte", () => ({
    risuChatParser: vi.fn((text: string) => text),
    parseMarkdownSafe: vi.fn(),
}));
vi.mock("./process/index.svelte", () => ({}));
vi.mock("./translator/translator", () => ({ translateHTML: vi.fn() }));
vi.mock("./process/inlayScreen", () => ({ updateInlayScreen: vi.fn() }));
vi.mock("./characterCards", () => ({ importCharacter: vi.fn() }));
// The emotion picker and the save queue are doubled for `addCharEmotion`. The picker is a spy on
// each boot's own `util` module (`boot`): a mocked module outlives `vi.resetModules()`, so a partial
// mock of `util` would keep the readers of the first registry that loaded it (the warm-up's).
const { picker } = vi.hoisted(() => ({ picker: { current: async (): Promise<File[]> => [] } }));
vi.mock("./storage/assetQueue", () => ({
    savePickedFiles: async (files: File[]) => files.map((file) => `key-${file.name}`),
}));

type Sync = typeof import("./storage/resourceSync.svelte");
type Client = typeof import("./storage/resourceClient");
type Characters = typeof import("./characters");
type Bootstrap = typeof import("./bootstrap");
type CharacterStore = typeof import("./storage/characterStore.svelte");
type SelectionModule = typeof import("./storage/selection.svelte");

function character(chaId: string, name: string, extra: Record<string, unknown> = {}) {
    return { chaId, name, type: "character", ...extra };
}

async function boot({
    summaries = false,
    seed,
}: { summaries?: boolean; seed?: (fake: StoreBackedServer) => void } = {}) {
    vi.resetModules();
    const fake = await StoreBackedServer.create();
    onTestFinished(() => fake.close());
    // There is no `root` record; the character order is a collection record of its own.
    fake.set("characterOrder", "main", ["a", "b"]);
    fake.set("presets", "main", [{ name: "p1" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.set("characters", "a", character("a", "Alice"));
    fake.set("characters", "b", character("b", "Bob"));
    fake.chatBatch(
        ["a", "b"].map((characterId) => ({
            characterId,
            chatId: "story",
            baseRevision: null,
            ops: [
                {
                    op: "create",
                    chat: {
                        name: "Story",
                        note: "",
                        localLore: [],
                        message: [{ chatId: "m", role: "user", data: "Keep this story" }],
                    },
                },
            ],
        })),
    );
    seed?.(fake);
    const transport = characterTrashTransport(fake);
    server.current = transport;

    const client: Client = await import("./storage/resourceClient");
    const sync: Sync = await import("./storage/resourceSync.svelte");
    const characters: Characters = await import("./characters");
    const bootstrap: Bootstrap = await import("./bootstrap");
    const characterStore: CharacterStore = await import("./storage/characterStore.svelte");
    const selectionModule: SelectionModule = await import("./storage/selection.svelte");
    vi.spyOn(await import("./util"), "selectMultipleFileHandles").mockImplementation(() => picker.current());

    const snapshot = summaries
        ? await client.readKinds(Object.values(RESOURCE_KIND), { chatSummaries: true })
        : await fake.readAllWithChats();
    sync.seedResources(snapshot);
    const chat = await import("./storage/chatStore.svelte");
    chat.seedChats(snapshot.chatSummaries ?? snapshot.chats ?? [], snapshot.chatOrders ?? []);
    // The real boot installs the records; the tab starts at home.
    bootstrap.installBootRecords(snapshot);
    selectionModule.selectCharacter(null);
    fake.requests.length = 0;
    adapters.start(sync);
    await tick();
    await sync.flushResources();
    fake.requests.length = 0;
    const { settings } = await import("./storage/settingsViews.svelte");
    return {
        fake,
        sync,
        characters,
        chat,
        transport,
        settings,
        characterList: () => characterStore.characterList() as any[],
    };
}

const adapters = createResourceSyncLifecycle();

beforeAll(
    () => warmMutationGraph(() => Promise.all([import("./characters"), import("./storage/records.svelte")])),
    60_000,
);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], now: NOW });
    vi.stubGlobal("location", { reload: vi.fn() });
    alerts.confirm.mockResolvedValue(true);
});

afterEach(() => {
    adapters.stopAll();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("trash and restore", () => {
    it("asks once before the trash, saying how long the character can be restored, and twice before deleting for good", async () => {
        const { characters, characterList } = await boot();
        const trashed = () => characterList().find(({ chaId }) => chaId === "b")?.trashTime !== undefined;
        alerts.confirm.mockResolvedValueOnce(false);
        await characters.removeChar("b", "Bob");
        expect(alerts.confirm.mock.calls).toEqual([["Trash Bob for 3 days?"]]);
        expect(trashed()).toBe(false);
        await characters.removeChar("b", "Bob");
        expect(alerts.confirm).toHaveBeenCalledTimes(2);
        expect(trashed()).toBe(true);
        alerts.confirm.mockClear();
        await characters.removeChar("b", "Bob", "permanent");
        expect(alerts.confirm.mock.calls).toEqual([["?Bob"], ["?Bob"]]);
        expect(characterList().map(({ chaId }) => chaId)).toEqual(["a"]);
    });

    it("keeps the active character selected when trashing a background character", async () => {
        const { characters, characterList } = await boot();
        const { selection, selectCharacter } = await import("./storage/selection.svelte");
        selectCharacter("a");

        await characters.removeChar("b", "Bob");

        expect(characterList().find(({ chaId }) => chaId === "b")?.trashTime).toBe(NOW);
        expect(selection.characterId).toBe("a");
    });

    it("adopts server trash time for an unselected character and repairs order without echoing it", async () => {
        const { fake, sync, characters, characterList } = await boot();
        await characters.removeChar("b", "Bob", "normal");
        expect(characterList()[1].trashTime).toBe(NOW);
        await sync.flushResources();
        expect(fake.record("characters", "b")!.data.trashTime).toBe(NOW);
        expect(fake.record("characterOrder", "main")!.data).toEqual(["a"]);
        expect(
            fake
                .batchBodies()
                .flatMap((b) => b.ops ?? [])
                .filter((op) => op.kind === "characters"),
        ).toEqual([]);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("adopts a canonical restore and puts the character back in order without a trashTime edit", async () => {
        const { fake, sync, characters, characterList } = await boot();
        await characters.removeChar("b", "Bob", "normal");
        await sync.flushResources();
        expect(fake.record("characters", "b")!.data.trashTime).toBe(NOW);

        await characters.restoreChar("b");
        expect(characterList()[1].trashTime).toBeUndefined();
        await sync.flushResources();
        expect(fake.record("characters", "b")!.data.trashTime).toBeUndefined();
        expect(fake.record("characterOrder", "main")!.data).toEqual(["a", "b"]);
        expect(
            fake
                .batchBodies()
                .flatMap((b) => b.ops ?? [])
                .filter((op) => op.kind === "characters"),
        ).toEqual([]);
    });
});

// The emotion and portrait writers over the immutable asset lists: each one replaces
// the character's `emotionImages` / `ccAssets` whole through the record, the stored list is frozen,
// the edit is saved, and `addCharEmotion` appends to the latest list of the character found again
// by `chaId` after its awaits (nothing when it is gone meanwhile).
describe("emotion images and portraits", () => {
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
    const icon = (name: string) => ({ type: "icon", uri: `icons/${name}.png`, name, ext: "png" });

    it("rmCharEmotion and addCharEmotion replace the list; the add targets the character's latest list", async () => {
        const { fake, sync, characters, characterList } = await boot();
        const records = await import("./storage/records.svelte");
        const a = () => characterList().find((entry) => entry.chaId === "a");
        a().emotionImages = [
            ["joy", "emotions/joy.png"],
            ["calm", "emotions/calm.png"],
            ["sad", "emotions/sad.png"],
        ];
        await sync.flushResources();
        const before = a().emotionImages;
        expect(records.isFrozenAssetList(before)).toBe(true);
        characters.rmCharEmotion("a", 1);
        expect(a().emotionImages).not.toBe(before);
        expect(records.isFrozenAssetList(a().emotionImages)).toBe(true);
        expect(a().emotionImages[0]).toBe(before[0]);
        expect(plain(a().emotionImages)).toEqual([
            ["joy", "emotions/joy.png"],
            ["sad", "emotions/sad.png"],
        ]);
        await sync.flushResources();
        expect(fake.record("characters", "a")!.data.emotionImages).toEqual([
            ["joy", "emotions/joy.png"],
            ["sad", "emotions/sad.png"],
        ]);

        // The picker resolves after another edit replaced the list: the add appends to the latest one.
        let release: (files: File[]) => void = () => {};
        picker.current = () => new Promise((resolve) => (release = resolve));
        const adding = characters.addCharEmotion("a");
        await Promise.resolve();
        a().emotionImages = [...a().emotionImages, ["meanwhile", "emotions/m.png"]];
        release([new File(["x"], "happy.png"), new File(["y"], "wink.webp")]);
        await adding;
        expect(plain(a().emotionImages)).toEqual([
            ["joy", "emotions/joy.png"],
            ["sad", "emotions/sad.png"],
            ["meanwhile", "emotions/m.png"],
            ["happy", "key-happy.png"],
            ["wink", "key-wink.webp"],
        ]);
        expect(records.isFrozenAssetList(a().emotionImages)).toBe(true);
        await sync.flushResources();
        expect(fake.record("characters", "a")!.data.emotionImages).toEqual(plain(a().emotionImages));

        // A character removed while the picker is open gets nothing, and nothing throws.
        picker.current = () => new Promise((resolve) => (release = resolve));
        const late = characters.addCharEmotion("b");
        await Promise.resolve();
        records.removeCharacterRecords(["b"]);
        release([new File(["z"], "gone.png")]);
        await late;
        expect(characterList().find((entry) => entry.chaId === "b")).toBeUndefined();
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it("changeCharImage and dumpCharImage replace ccAssets and swap the portrait", async () => {
        const { fake, sync, characters, characterList } = await boot();
        const records = await import("./storage/records.svelte");
        const a = () => characterList().find((entry) => entry.chaId === "a");
        a().image = "portrait-0";
        a().ccAssets = [icon("first"), icon("second")];
        await sync.flushResources();
        const before = a().ccAssets;
        expect(records.isFrozenAssetList(before)).toBe(true);
        characters.changeCharImage("a", 0);
        expect(a().image).toBe("icons/first.png");
        expect(plain(a().ccAssets)).toEqual([
            icon("second"),
            { type: "icon", name: "iconx", uri: "portrait-0", ext: "png" },
        ]);
        expect(records.isFrozenAssetList(a().ccAssets)).toBe(true);
        expect(a().ccAssets[0]).toBe(before[1]);
        expect(Object.isFrozen(a().ccAssets[1])).toBe(true);
        await sync.flushResources();
        expect(fake.record("characters", "a")!.data).toMatchObject({
            image: "icons/first.png",
            ccAssets: plain(a().ccAssets),
        });

        // Without a portrait there is nothing to dump; with one, it is appended and the portrait cleared.
        a().image = "";
        const unchanged = a().ccAssets;
        characters.dumpCharImage("a");
        expect(a().ccAssets).toBe(unchanged);
        a().image = "portrait-1";
        characters.dumpCharImage("a");
        expect(a().image).toBe("");
        expect(plain(a().ccAssets)).toEqual([
            icon("second"),
            { type: "icon", name: "iconx", uri: "portrait-0", ext: "png" },
            { type: "icon", name: "iconx", uri: "portrait-1", ext: "png" },
        ]);
        // A character without `ccAssets` yet gets a fresh frozen list.
        const b = () => characterList().find((entry) => entry.chaId === "b");
        b().image = "portrait-b";
        characters.dumpCharImage("b");
        expect(plain(b().ccAssets)).toEqual([{ type: "icon", name: "iconx", uri: "portrait-b", ext: "png" }]);
        expect(records.isFrozenAssetList(b().ccAssets)).toBe(true);
        await sync.flushResources();
        expect(fake.record("characters", "b")!.data.ccAssets).toEqual(plain(b().ccAssets));
    });
});

describe("permanent delete confirmations", () => {
    async function remote(booted: Awaited<ReturnType<typeof boot>>, action: "restore" | "trash", deliver: boolean) {
        const { fake, transport, sync } = booted;
        const response = await transport.fetch(`/api/character-trash/${action}`, {
            method: "POST",
            headers: { "x-resource-epoch": fake.store.epoch() },
            body: JSON.stringify({ characterId: "b", revision: fake.record("characters", "b")!.revision }),
        });
        expect(response.status).toBe(200);
        if (deliver) {
            const record = fake.record("characters", "b")!;
            sync.applyHydration({ kind: "characters", id: "b", ...record });
            await sync.flushResources();
        }
    }

    it.each([
        { retrash: false, deliver: true },
        { retrash: true, deliver: true },
        { retrash: true, deliver: false },
    ])(
        "invalidates the held confirmation after remote restore (retrash=$retrash, delivered=$deliver)",
        async ({ retrash, deliver }) => {
            const state = await boot();
            const { fake, sync, characters } = state;
            await characters.removeChar("b", "Bob", "normal");
            await sync.flushResources();
            const captured = fake.record("characters", "b")!.revision;
            const reached = deferred<void>();
            const confirmation = deferred<boolean>();
            onTestFinished(() => confirmation.resolve(false));
            alerts.confirm.mockResolvedValueOnce(true).mockImplementationOnce(() => {
                reached.resolve();
                return confirmation.promise;
            });
            const removing = characters.removeChar("b", "Bob", "permanent");
            await reached.promise;
            await remote(state, "restore", deliver);
            if (retrash) await remote(state, "trash", deliver);
            const current = fake.record("characters", "b")!.revision;
            expect(current).not.toBe(captured);
            fake.requests.length = 0;
            confirmation.resolve(true);
            await removing;
            await sync.flushResources();
            expect(fake.record("characters", "b")).toMatchObject({ revision: current, data: { name: "Bob" } });
            expect(fake.record("characters", "b")!.data.trashTime).toBe(retrash ? NOW : undefined);
            expect(fake.texts("b", "story")).toEqual(["Keep this story"]);
            const deletes = fake.requests.filter((r) => r.path === "/api/character-trash/delete");
            expect(deletes.map((r) => r.body)).toEqual(deliver ? [] : [{ characterId: "b", revision: captured }]);
            expect(alerts.error).toHaveBeenCalledWith("changed");
            expect(sync.heldRecordRevision("characters", "b")).toBe(current);
        },
    );

    it("treats normal removal of existing trash as idempotent trash, never permanent deletion", async () => {
        const { fake, sync, characters } = await boot();
        await characters.removeChar("b", "Bob", "normal");
        const marked = fake.record("characters", "b")!;
        fake.requests.length = 0;
        vi.setSystemTime(NOW + 1000);
        await characters.removeChar("b", "Bob", "normal");
        await sync.flushResources();
        expect(fake.record("characters", "b")).toEqual(marked);
        expect(fake.texts("b", "story")).toEqual(["Keep this story"]);
        expect(fake.requests.filter((r) => r.path.startsWith("/api/character-trash/")).map((r) => r.path)).toEqual([
            "/api/character-trash/trash",
        ]);
    });

    it.each(["network", "5xx", "unreadable"] as const)(
        "refreshes identity after an uncertain %s delete and never retries against a recreation",
        async (failure) => {
            const { fake, sync, characters, transport, characterList } = await boot();
            await characters.removeChar("b", "Bob", "normal");
            await sync.flushResources();
            const old = fake.record("characters", "b")!.revision;
            const send = vi.fn(async (path: string, init?: RequestInit) => {
                const response = await transport.fetch(path, init);
                if (path !== "/api/character-trash/delete") return response;
                expect(response.status).toBe(200);
                fake.set("characters", "b", { chaId: "b", name: "Recreated Bob", trashTime: NOW });
                fake.chatBatch([
                    {
                        characterId: "b",
                        chatId: "story",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    name: "New",
                                    note: "",
                                    localLore: [],
                                    message: [{ chatId: "new", role: "user", data: "New incarnation" }],
                                },
                            },
                        ],
                    },
                ]);
                if (failure === "network") throw new TypeError("Connection lost");
                return failure === "5xx"
                    ? Response.json({ error: "Unavailable" }, { status: 503 })
                    : new Response("unreadable", { status: 200 });
            });
            server.current = { fetch: send };
            await characters.removeChar("b", "Bob", "permanent");
            await sync.flushResources();
            const current = fake.record("characters", "b")!;
            expect(current.revision).not.toBe(old);
            expect(characterList().find((c) => c.chaId === "b").name).toBe("Recreated Bob");
            expect(sync.heldRecordRevision("characters", "b")).toBe(current.revision);
            expect(fake.texts("b", "story")).toEqual(["New incarnation"]);
            expect(send.mock.calls.filter(([path]) => path === "/api/character-trash/delete")).toHaveLength(1);
            expect(alerts.error).toHaveBeenCalledWith("unknown");
        },
    );
});

describe("character catalog actions", () => {
    it("saves favorite changes only to UI settings and drops the id only on permanent removal", async () => {
        const { fake, sync, characters, settings } = await boot();
        const revision = fake.record("characters", "b")!.revision;
        expect(characters.toggleCharacterFavorite("a")).toBe(true);
        expect(characters.toggleCharacterFavorite("b")).toBe(true);
        expect(settings.ui.characterFavorites).toEqual(["a", "b"]);
        await sync.flushResources();
        expect(fake.record("ui", "main")!.data.characterFavorites).toEqual(["a", "b"]);
        expect(fake.record("characters", "b")!.revision).toBe(revision);
        expect(
            fake
                .batchBodies()
                .flatMap(({ ops }) => ops ?? [])
                .map(({ kind }) => kind),
        ).toEqual(["ui"]);

        expect(characters.toggleCharacterFavorite("b")).toBe(false);
        expect(settings.ui.characterFavorites).toEqual(["a"]);
        expect(characters.toggleCharacterFavorite("b")).toBe(true);
        await characters.removeChar("b", "Bob", "normal");
        expect(settings.ui.characterFavorites).toEqual(["a", "b"]);
        await characters.removeChar("b", "Bob", "permanent");
        await sync.flushResources();
        expect(fake.record("characters", "b")).toBeNull();
        expect(fake.record("ui", "main")!.data.characterFavorites).toEqual(["a"]);
    });

    it("duplicates metadata and complete active chats with new server identities", async () => {
        const messages = Array.from({ length: 120 }, (_, index) => ({
            chatId: `source-${index}`,
            data: `Line ${index}`,
            role: "user" as const,
        }));
        const story = { chaId: "a", chatId: "story" };
        const { fake, sync, characters, chat } = await boot({
            summaries: true,
            seed(fake) {
                fake.set("characters", "a", character("a", "Alice", { desc: "Traveler", firstMessage: "Hello" }));
                fake.chatBatch([
                    {
                        characterId: "a",
                        chatId: "story",
                        baseRevision: fake.chat("a", "story")!.revision,
                        ops: [
                            {
                                op: "replace",
                                chat: {
                                    id: "story",
                                    name: "Story",
                                    note: "Private note",
                                    localLore: [],
                                    pinned: true,
                                    folderId: "folder",
                                    message: messages,
                                },
                            },
                        ],
                    },
                    ...["second", "discarded"].map((id) => ({
                        characterId: "a",
                        chatId: id,
                        baseRevision: null,
                        ops: [{ op: "create" as const, chat: { id, name: id, note: "", localLore: [], message: [] } }],
                    })),
                ]);
                const result = fake.store.changeChatTrash(
                    "trash",
                    {
                        characterId: "a",
                        chatId: "discarded",
                        revision: fake.chat("a", "discarded")!.revision,
                    },
                    fake.store.epoch(),
                    fake.chatHeld,
                );
                expect(result).not.toHaveProperty("error");
            },
        });
        await chat.ensureChatWindowLoaded(story);
        expect(await chat.loadChatWindow(story, { startIndex: 110, limit: 10 })).toBe(true);
        expect(chat.chatWindow(story)?.hasOlder).toBe(true);
        expect(chat.findChat({ chaId: "a", chatId: "second" })).toBeUndefined();
        // A stream blocks completion of a window, so start it after the read and before the snapshot.
        const load = chat.ensureFullChatLoaded;
        vi.spyOn(chat, "ensureFullChatLoaded").mockImplementation(async (ref) => {
            const loaded = await load(ref);
            if (ref.chatId === story.chatId) {
                chat.applyServerGeneration(story, {
                    jobId: "job",
                    messageId: "source-119",
                    generationId: "generation",
                    text: messages[119].data,
                    seq: 1,
                });
            }
            return loaded;
        });

        const id = await characters.duplicateCharacter("a");
        expect(chat.streamingEntry(story)?.messageId).toBe("source-119");
        expect(id).toEqual(expect.any(String));
        expect(["a", "b"]).not.toContain(id);
        await sync.flushResources();
        expect(fake.record("characters", id!)!.data).toMatchObject({
            chaId: id,
            name: "Alice Copy",
            desc: "Traveler",
            firstMessage: "Hello",
        });
        const copy = fake.store.readRefs([], { chatCollections: [id!] }).chatCollections[0];
        expect(copy.chats.map(({ data }) => data.name)).toEqual(["Story", "second"]);
        const [copiedStory, copiedSecond] = copy.chats;
        expect(new Set(copy.chats.map(({ id }) => id)).size).toBe(2);
        for (const record of copy.chats) {
            expect(record.characterId).toBe(id);
            expect(["story", "second", "discarded"]).not.toContain(record.id);
            expect(record.data.id).toBe(record.id);
            for (const field of ["pinned", "folderId", "isStreaming", "activeStreamingDisplayOptimizationMode"]) {
                expect(record.data).not.toHaveProperty(field);
            }
        }
        expect(copiedStory.data.note).toBe("Private note");
        expect(copiedStory.data.message.map(({ data, role }) => ({ data, role }))).toEqual(
            messages.map(({ data, role }) => ({ data, role })),
        );
        const copiedIds = copiedStory.data.message.map(({ chatId }) => chatId);
        expect(new Set(copiedIds).size).toBe(messages.length);
        expect(copiedIds.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
        expect(copiedIds.some((id) => messages.some(({ chatId }) => chatId === id))).toBe(false);
        expect(copiedSecond.data.message).toEqual([]);
        expect(chat.streamingEntry({ chaId: id!, chatId: copiedStory.id })).toBeNull();
        expect(fake.chat("a", "story")!.data).toMatchObject({ pinned: true, folderId: "folder", message: messages });
        expect(alerts.error).not.toHaveBeenCalled();
    });

    async function duplicateMessages(message: Message[]) {
        const { fake, sync, characters } = await boot({
            seed(fake) {
                const original = fake.chat("a", "story")!;
                fake.chatBatch([
                    {
                        characterId: "a",
                        chatId: "story",
                        baseRevision: original.revision,
                        ops: [{ op: "replace", chat: { ...original.data, message } }],
                    },
                ]);
            },
        });
        const id = await characters.duplicateCharacter("a");
        expect(id).toEqual(expect.any(String));
        await sync.flushResources();
        const [copy] = fake.store.readRefs([], { chatCollections: [id!] }).chatCollections[0].chats;
        return { id, copied: copy.data.message, source: fake.chat("a", "story")!.data.message };
    }

    it("remaps only the source character's speaker id in duplicated messages", async () => {
        const { id, copied, source } = await duplicateMessages([
            { chatId: "first", role: "char", data: "Alice speaks", saying: "a" },
            { chatId: "second", role: "char", data: "Bob speaks", saying: "b" },
        ]);

        expect(copied.map(({ saying }) => saying)).toEqual([id, "b"]);
        expect(source.map(({ saying }) => saying)).toEqual(["a", "b"]);
    });

    it("strips memory receipts from duplicated replies and rerolls while preserving generation details", async () => {
        const memory = { state: "recorded", pages: [], refused: [], unverified: [], warnings: [] } as const;
        const replyInfo = { model: "main-model", outputTokens: 12 };
        const rerollInfo = { model: "other-model", outputTokens: 16 };
        const { copied, source } = await duplicateMessages([
            {
                chatId: "reply",
                role: "char",
                data: "Original reply",
                generationInfo: { ...replyInfo, memory },
                candidates: [
                    { id: "selected", data: "Original reply", generationInfo: { ...replyInfo, memory } },
                    { id: "alternate", data: "Alternate reply", generationInfo: { ...rerollInfo, memory } },
                ],
                selected: 0,
            },
        ]);

        expect.soft(copied[0].generationInfo).toEqual(replyInfo);
        expect.soft(copied[0].candidates?.map(({ generationInfo }) => generationInfo)).toEqual([replyInfo, rerollInfo]);
        expect(source[0].generationInfo?.memory).toEqual(memory);
        expect(source[0].candidates?.map(({ generationInfo }) => generationInfo?.memory)).toEqual([memory, memory]);
    });

    it("refuses trashed characters and archived groups before reading their chats", async () => {
        const { fake, characters, sync } = await boot({
            summaries: true,
            seed(fake) {
                fake.set("characters", "b", { chaId: "b", name: "Group", type: "group", characters: ["a"] });
            },
        });
        await characters.removeChar("a", "Alice");
        await sync.flushResources();
        expect(fake.record("characters", "a")!.data.trashTime).toBe(NOW);
        fake.requests.length = 0;
        expect(await characters.duplicateCharacter("a")).toBeNull();
        expect(await characters.duplicateCharacter("b")).toBeNull();
        await sync.flushResources();
        expect(fake.requests).toEqual([]);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    async function holdDuplicate() {
        const fixture = await boot({ summaries: true });
        const { characters, transport } = fixture;
        const readStarted = deferred<Response>();
        const reply = deferred<Response>();
        onTestFinished(() => reply.resolve(Response.json({ error: "Test ended" }, { status: 400 })));
        server.current = {
            async fetch(path: string, init: RequestInit) {
                const response = await transport.fetch(path, init);
                if (path === "/api/resources/read" && JSON.parse(String(init.body)).chats?.length) {
                    readStarted.resolve(response);
                    return reply.promise;
                }
                return response;
            },
        };
        const duplicating = characters.duplicateCharacter("a");
        const heldResponse = await Promise.race([
            readStarted.promise,
            duplicating.then(() => {
                throw new Error("Duplication finished before requesting the chat");
            }),
        ]);
        server.current = transport;
        expect(heldResponse.ok).toBe(true);
        return { ...fixture, duplicating, heldResponse, reply };
    }

    it("ignores a second Duplicate while the source loads but accepts another after completion", async () => {
        const { fake, sync, characters, duplicating, heldResponse, reply } = await holdDuplicate();
        const repeated = characters.duplicateCharacter("a");
        reply.resolve(heldResponse);
        const [first, second] = await Promise.all([duplicating, repeated]);
        expect(first).toEqual(expect.any(String));
        expect(second).toBeNull();

        const expectSaved = async (...copies: string[]) => {
            await sync.flushResources();
            const saved = fake.store.readKinds([fake.kind("characters")], { chats: true });
            const expected = ["a", "b", ...copies].sort();
            expect(saved.kinds.characters.map(({ id }) => id).sort()).toEqual(expected);
            expect(saved.chats?.map(({ characterId }) => characterId).sort()).toEqual(expected);
        };
        await expectSaved(first!);
        const later = await characters.duplicateCharacter("a");
        expect(later).toEqual(expect.any(String));
        expect(later).not.toBe(first);
        await expectSaved(first!, later!);
        expect(alerts.error).not.toHaveBeenCalled();
    });

    it.each(["chat unavailable", "character removed"] as const)("aborts a duplicate when the %s", async (failure) => {
        const { fake, sync, characters, characterList, duplicating, heldResponse, reply } = await holdDuplicate();
        if (failure === "character removed") {
            await characters.removeChar("a", "Alice");
            await characters.removeChar("a", "Alice", "permanent");
            expect(fake.record("characters", "a")).toBeNull();
            reply.resolve(heldResponse);
        } else {
            reply.resolve(Response.json({ error: "Chat read failed" }, { status: 400 }));
        }
        expect(await duplicating).toBeNull();
        expect(alerts.error).toHaveBeenCalledExactlyOnceWith("Could not duplicate");
        await sync.flushResources();
        const ids = failure === "character removed" ? ["b"] : ["a", "b"];
        expect(characterList().map(({ chaId }) => chaId)).toEqual(ids);
        expect(
            fake.store
                .readKinds([fake.kind("characters")], { chats: true })
                .chats?.map(({ characterId }) => characterId),
        ).toEqual(ids);
    });

    it("remaps bookmarks, memos, OOC anchors, and memory message references when duplicating a character", async () => {
        const messages = [
            { role: "user" as const, chatId: "source-0", data: "First" },
            { role: "char" as const, chatId: "source-1", data: "Second" },
        ];
        const { fake, sync, characters } = await boot({
            summaries: true,
            seed(fake) {
                fake.set("characters", "a", character("a", "Alice", { desc: "Traveler", firstMessage: "Hello" }));
                fake.chatBatch([
                    {
                        characterId: "a",
                        chatId: "story",
                        baseRevision: fake.chat("a", "story")!.revision,
                        ops: [
                            {
                                op: "replace",
                                chat: {
                                    id: "story",
                                    name: "Story",
                                    note: "",
                                    localLore: [],
                                    message: messages,
                                    bookmarks: ["source-0"],
                                    bookmarkNames: { "source-0": "Opening" },
                                    memos: {
                                        memo1: {
                                            text: "Keep this",
                                            messageIds: ["source-0", "source-1"],
                                            createdAt: 10,
                                            updatedAt: 20,
                                        },
                                    },
                                    oocSegment: { id: "seg-1", anchorMessageId: "source-1" },
                                    oocLog: {
                                        ex1: {
                                            id: "ex1",
                                            segment: "seg-1",
                                            anchorMessageId: "source-0",
                                            question: "Q",
                                            time: 30,
                                        },
                                    },
                                    supaMemoryData: "source-0\nStored Supa summary",
                                    lastMemory: "source-1",
                                    hypaV2Data: {
                                        lastMainChunkID: 1,
                                        mainChunks: [
                                            {
                                                id: 1,
                                                text: "Chunk",
                                                chatMemos: ["source-0"],
                                                lastChatMemo: "source-0",
                                            },
                                        ],
                                        chunks: [],
                                    },
                                    hypaV3Data: {
                                        summaries: [
                                            { text: "Summary", chatMemos: ["source-0", null], isImportant: false },
                                        ],
                                    },
                                },
                            },
                        ],
                    },
                    {
                        characterId: "a",
                        chatId: "hypa",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: {
                                    id: "hypa",
                                    name: "Hypa",
                                    note: "",
                                    localLore: [],
                                    message: [{ role: "user", chatId: "hypa-src", data: "Line" }],
                                    supaMemoryData: `hypa:\n${JSON.stringify([{ id: "hypa-src", supa: "Remembered", hypa: [] }])}`,
                                    lastMemory: "hypa-src",
                                },
                            },
                        ],
                    },
                ]);
            },
        });

        const id = await characters.duplicateCharacter("a");
        expect(id).toEqual(expect.any(String));
        await sync.flushResources();
        const copiedChats = fake.store.readRefs([], { chatCollections: [id!] }).chatCollections[0].chats;
        const copiedStory = copiedChats.find(({ data }) => data.name === "Story")!.data;
        const copiedHypa = copiedChats.find(({ data }) => data.name === "Hypa")!.data;
        const [newFirst, newSecond] = copiedStory.message.map(({ chatId }) => chatId);
        const [newHypaId] = copiedHypa.message.map(({ chatId }) => chatId);
        expect(newFirst).not.toBe("source-0");
        expect(newSecond).not.toBe("source-1");
        expect(newHypaId).not.toBe("hypa-src");
        expect(copiedStory.bookmarks).toEqual([newFirst]);
        expect(copiedStory.bookmarkNames).toEqual({ [newFirst]: "Opening" });
        expect(copiedStory.memos?.memo1.messageIds).toEqual([newFirst, newSecond]);
        expect(copiedStory.oocSegment).toEqual({ id: "seg-1", anchorMessageId: newSecond });
        expect(copiedStory.oocLog?.ex1.anchorMessageId).toBe(newFirst);
        expect(copiedStory.supaMemoryData).toBe(`${newFirst}\nStored Supa summary`);
        expect(copiedStory.lastMemory).toBe(newSecond);
        expect(copiedHypa.supaMemoryData).toBe(
            `hypa:\n${JSON.stringify([{ id: newHypaId, supa: "Remembered", hypa: [] }])}`,
        );
        expect(copiedHypa.lastMemory).toBe(newHypaId);
        expect(copiedStory.hypaV2Data?.mainChunks[0]).toEqual({
            id: 1,
            text: "Chunk",
            chatMemos: [newFirst],
            lastChatMemo: newFirst,
        });
        expect(copiedStory.hypaV3Data?.summaries[0].chatMemos).toEqual([newFirst, null]);
    });

    it("keeps a full snapshot of an earlier chat when its live window shrinks while a sibling chat is still loading", async () => {
        const messages = Array.from({ length: 120 }, (_, i) => ({
            role: (i % 2 === 0 ? "user" : "char") as "user" | "char",
            chatId: `src-${i}`,
            data: `Turn ${i}`,
        }));
        const secondReadStarted = deferred<void>();
        const releaseSecondRead = deferred<void>();
        onTestFinished(() => releaseSecondRead.resolve());
        const story = { chaId: "a", chatId: "story" };
        const { fake, sync, characters, chat, transport } = await boot({
            summaries: true,
            seed(fake) {
                fake.set("characters", "a", character("a", "Alice"));
                fake.chatBatch([
                    {
                        characterId: "a",
                        chatId: "story",
                        baseRevision: fake.chat("a", "story")!.revision,
                        ops: [
                            {
                                op: "replace",
                                chat: { id: "story", name: "Story", note: "", localLore: [], message: messages },
                            },
                        ],
                    },
                    {
                        characterId: "a",
                        chatId: "second",
                        baseRevision: null,
                        ops: [
                            {
                                op: "create",
                                chat: { id: "second", name: "Second", note: "", localLore: [], message: [] },
                            },
                        ],
                    },
                ]);
            },
        });
        await chat.ensureChatWindowLoaded(story);
        expect(await chat.loadChatWindow(story, { startIndex: 110, limit: 10 })).toBe(true);
        expect(chat.chatWindow(story)?.hasOlder).toBe(true);

        server.current = {
            async fetch(path: string, init: RequestInit) {
                const response = await transport.fetch(path, init);
                if (path === "/api/resources/read") {
                    const parsed = JSON.parse(String(init.body));
                    if (parsed.chats?.some((c: { id: string }) => c.id === "second")) {
                        secondReadStarted.resolve();
                        await releaseSecondRead.promise;
                    }
                }
                return response;
            },
        };

        const duplicating = characters.duplicateCharacter("a");
        await secondReadStarted.promise;
        for (let step = 0; step < 50 && (chat.findChat(story)?.message.length ?? 0) < 120; step++) {
            await tick();
        }
        await tick();
        expect(chat.findChat(story)?.message).toHaveLength(120);
        // Simulate an unrelated view switching "story" back to a partial window before "second" resolves.
        expect(await chat.loadChatWindow(story, { startIndex: 110, limit: 10 })).toBe(true);
        expect(chat.findChat(story)?.message).toHaveLength(10);
        releaseSecondRead.resolve();

        const id = await duplicating;
        expect(id).toEqual(expect.any(String));
        await sync.flushResources();
        const copy = fake.store.readRefs([], { chatCollections: [id!] }).chatCollections[0];
        const copiedStory = copy.chats.find(({ data }) => data.name === "Story")!;
        expect(copiedStory.data.message).toHaveLength(120);
    });
});

it.each([false, true])("duplicates only head chats and reports omissions (all pinned: %s)", async (allPinned) => {
    const version = { id: "v1", label: "Old", characterVersion: "1", createdAt: 1 };
    const b = await boot({
        summaries: true,
        seed(fake) {
            fake.set("characters", "a", character("a", "Head", { desc: "Head card", versions: [version] }));
            fake.chatBatch([
                {
                    characterId: "a",
                    chatId: "story",
                    baseRevision: fake.chat("a", "story")!.revision,
                    ops: [{ op: "meta", set: { characterVersionId: "v1" } }],
                },
                {
                    characterId: "a",
                    chatId: "follow",
                    baseRevision: null,
                    ops: [
                        {
                            op: "create",
                            chat: {
                                id: "follow",
                                name: "Follows head",
                                message: [],
                                note: "",
                                localLore: [],
                                ...(allPinned ? { characterVersionId: "v1" } : {}),
                            },
                        },
                    ],
                },
            ]);
        },
    });
    const source = JSON.stringify(
        b.fake.store.readRefs([{ kind: b.fake.kind("characters"), id: "a" }], { chatCollections: ["a"] }),
    );
    const id = await b.characters.duplicateCharacter("a");
    expect(id).toEqual(expect.any(String));
    expect(id).not.toBe("a");
    await b.sync.flushResources();
    const duplicate = b.fake.record("characters", id!)!.data;
    expect(duplicate).toMatchObject({ name: "Head Copy", desc: "Head card" });
    expect(duplicate).not.toHaveProperty("versions");
    const copied = b.fake.store.readRefs([], { chatCollections: [id!] }).chatCollections[0].chats;
    expect(copied).toHaveLength(1);
    expect(copied[0].data).toMatchObject({ name: allPinned ? "Chat 1" : "Follows head", message: [] });
    expect(copied[0].data).not.toHaveProperty("characterVersionId");
    expect(alerts.normal).toHaveBeenCalledWith(`Left out ${allPinned ? 2 : 1} pinned chats`);
    expect(
        JSON.stringify(
            b.fake.store.readRefs([{ kind: b.fake.kind("characters"), id: "a" }], { chatCollections: ["a"] }),
        ),
    ).toBe(source);
});
