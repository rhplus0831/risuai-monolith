import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { RESOURCE_KIND } from "../../shared/resources.ts";
import { characterTrashTransport, deferred } from "./storage/tests/fakeResourceServer";
import { StoreBackedServer } from "./storage/tests/storeBackedServer";
import { warmMutationGraph } from "./storage/tests/mutationStoresHarness";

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
        characterTrash: {
            changed: "changed",
            unknown: "unknown",
            notSent: "not sent",
            saving: "saving",
            useTrash: "use trash",
        },
    },
    changeLanguage: vi.fn(),
}));
vi.mock("./process/modules", () => ({
    moduleUpdate: vi.fn(),
    getModules: vi.fn(() => []),
    getModuleLorebooks: vi.fn(() => []),
    getModuleAssets: vi.fn(() => []),
}));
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

async function boot() {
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
    const transport = characterTrashTransport(fake);
    server.current = transport;

    const client: Client = await import("./storage/resourceClient");
    const sync: Sync = await import("./storage/resourceSync.svelte");
    const characters: Characters = await import("./characters");
    const bootstrap: Bootstrap = await import("./bootstrap");
    const characterStore: CharacterStore = await import("./storage/characterStore.svelte");
    const selectionModule: SelectionModule = await import("./storage/selection.svelte");
    vi.spyOn(await import("./util"), "selectMultipleFileHandles").mockImplementation(() => picker.current());

    const snapshot = await client.readKinds(Object.values(RESOURCE_KIND), { chats: true });
    sync.seedResources(snapshot);
    const chat = await import("./storage/chatStore.svelte");
    chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    onTestFinished(() => sync.stopResourceSync());
    // The real boot installs the records; the tab starts at home.
    bootstrap.installBootRecords(snapshot);
    selectionModule.selectCharacter(null);
    fake.requests.length = 0;
    sync.startResourceSync();
    await tick();
    await sync.flushResources();
    fake.requests.length = 0;
    return { fake, sync, characters, chat, transport, characterList: () => characterStore.characterList() as any[] };
}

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
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("trash and restore", () => {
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
