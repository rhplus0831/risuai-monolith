import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { KINDS, m, warmMutationGraph } from "./mutationStoresHarness";
import { StoreBackedServer } from "./storeBackedServer";

type ServerHolder = { current: StoreBackedServer | null };

export type Sync = typeof import("../resourceSync.svelte");
type Client = typeof import("../resourceClient");
export type ChatModule = typeof import("../chatStore.svelte");
type Bootstrap = typeof import("../../bootstrap");
type SettingsViews = typeof import("../settingsViews.svelte");
type CharacterStore = typeof import("../characterStore.svelte");
type Selection = typeof import("../selection.svelte");

type LanguageModule = typeof import("../../../lang");
type Language = LanguageModule["language"];
type Modules = typeof import("../../process/modules");
type Parser = typeof import("../../parser/parser.svelte");

export function createLanguageMock() {
    return {
        language: {
            resourceReloaded: "reloaded",
            resourceRestored: "restored",
            memoryEditRefused: "Memory edit refused",
            ooc: { alreadyAnswered: "Answer already stored", oocExchangeGone: "Question removed" },
        } satisfies Pick<Language, "resourceReloaded" | "resourceRestored" | "memoryEditRefused"> & {
            ooc: Pick<Language["ooc"], "alreadyAnswered" | "oocExchangeGone">;
        },
        changeLanguage: vi.fn<LanguageModule["changeLanguage"]>(),
    };
}

export function createModulesMock() {
    return {
        moduleUpdate: vi.fn(),
        getModules: vi.fn(() => []),
        getModuleLorebooks: vi.fn(() => []),
        getModuleAssets: vi.fn(() => []),
    } satisfies Pick<Modules, "moduleUpdate" | "getModules" | "getModuleLorebooks" | "getModuleAssets">;
}

export function createParserMock() {
    return {
        risuChatParser: vi.fn((text: string) => text),
    } satisfies Pick<Parser, "risuChatParser">;
}

/**
 * Boots the adapter and the chat module the way `loadData` does: the server holds the collections
 * and a character `c` with chats `k` (messages a, b, c) and `j` (empty); read with chats, seed,
 * install the records (`installBootRecords`, the selection at home), select the chats, start, and
 * let the boot compare pass run (`bootBatches` is what it sent).
 */
async function boot(server: ServerHolder, prepare?: (server: StoreBackedServer) => void) {
    vi.resetModules();
    const fake = await StoreBackedServer.create({ lock: true });
    // The store materialized the sections and collections when it opened; there is no `root` record,
    // and the sample singleton edit of these tests is `ui.theme`.
    fake.set("presets", "main", [{ name: "p1" }]);
    fake.set("modules", "main", []);
    fake.set("plugins", "main", []);
    fake.set("pluginStorage", "main", {});
    fake.store.applyChanges({
        ops: [{ kind: fake.kind("characters"), id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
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
                            name: "K",
                            note: "",
                            localLore: [],
                            message: [m("a", "A", "char"), m("b", "B"), m("c", "C", "char")],
                        } as any,
                    },
                ],
            },
            {
                characterId: "c",
                chatId: "j",
                baseRevision: null,
                ops: [{ op: "create", chat: { id: "j", name: "J", note: "", localLore: [], message: [] } as any }],
            },
        ],
    });
    prepare?.(fake);
    server.current = fake;

    const client: Client = await import("../resourceClient");
    const sync: Sync = await import("../resourceSync.svelte");
    const chat: ChatModule = await import("../chatStore.svelte");
    const bootstrap: Bootstrap = await import("../../bootstrap");
    const { settings }: SettingsViews = await import("../settingsViews.svelte");
    const { characterList }: CharacterStore = await import("../characterStore.svelte");
    const selection: Selection = await import("../selection.svelte");

    const snapshot = await client.readKinds(KINDS, { chats: true });
    sync.seedResources(snapshot);
    chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    // `installBootRecords` also assembles the chats into the chat module.
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter(null);
    chat.initializeChats();
    fake.requests.length = 0;
    sync.startResourceSync();
    await tick();
    await sync.flushResources();
    const bootBatches = fake.batchBodies();
    fake.requests.length = 0;
    /** The character wrappers, with the chat module's compatibility view (`chats`, `chatPage`). */
    const characters = () => characterList() as any[];
    // The membership: a chat another tab created is listed as a summary until it is loaded, so the
    // compatibility view (the loaded chats only) is not the list.
    const mirrorIds = () => chat.chatList("c").map((entry) => entry.id);
    return { fake, client, sync, chat, bootBatches, settings, characters, selection, mirrorIds };
}

export function warnsOnUnload() {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
}

export function setupResourceSyncChatsTests(server: ServerHolder) {
    const originalGlobals = new Map(
        ["location", "indexedDB", "IDBKeyRange", "fetch"].map((key) => [
            key,
            Object.getOwnPropertyDescriptor(globalThis, key),
        ]),
    );

    beforeAll(() => warmMutationGraph(() => import("./reactiveProbe.svelte")), 60_000);

    // Each boot installs a new handler; retired module graphs must not warn for later tests.
    const unloadListeners = new Set<EventListenerOrEventListenerObject>();

    beforeEach(() => {
        const addEventListener = window.addEventListener.bind(window);
        vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
            if (type === "beforeunload" && listener) unloadListeners.add(listener);
            addEventListener(type, listener, options);
        });
        localStorage.clear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.stubGlobal("location", { reload: vi.fn() });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        for (const listener of unloadListeners) window.removeEventListener("beforeunload", listener);
        unloadListeners.clear();
        vi.mocked(window.addEventListener).mockRestore();
        vi.clearAllTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.clearAllMocks();
        for (const [key, descriptor] of originalGlobals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        server.current?.close();
    });

    return (prepare?: (server: StoreBackedServer) => void) => boot(server, prepare);
}
