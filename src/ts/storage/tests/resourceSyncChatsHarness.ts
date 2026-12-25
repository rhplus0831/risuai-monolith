import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { m, warmMutationGraph } from "./mutationStoresHarness";
import { createResourceSyncLifecycle } from "./resourceSyncLifecycle";
import { StoreBackedServer } from "./storeBackedServer";

const adapters = createResourceSyncLifecycle();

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

export function createLanguageMock() {
    return {
        language: {
            resourceReloaded: "reloaded",
            resourceRestored: "restored",
            memoryEditRefused: "Memory edit refused",
            chatCreateRefused: "The character is gone.",
            chatChangesRefused: {
                notice: (chat: string, changes: string) => `Not saved in ${chat}:\n${changes}`,
                recovered: "See Recovered changes",
                notKept: (text: string) => `Copy it now:\n${text}`,
                messageText: "Message text",
                returnedReply: "Reply brought back",
                deletion: "Message deletion",
                localLore: "Chat lorebook",
                hypaV3Data: "HypaV3 memory",
                other: "Other changes",
            },
            authorNote: "Author's note",
            chatMemos: { title: "Memos" },
            oocToggles: { title: "OOC toggles" },
            openChat: { name: "Chat name" },
            chatLoreOverrides: { title: "Overrides", unnamedEntry: "Unnamed Lore", unnamedFolder: "Unnamed Folder" },
            characterVersions: { field: "Character version" },
            recentChats: { unnamed: "Unnamed chat" },
            recoveryDrafts: {
                appliedNotRemoved: "Applied, but still listed",
                appliedNotFiled: (items: string) => `Only here now:\n${items}`,
            },
            refusedData: { recordKinds: {} },
            unsavedEditorDrafts: { message: "Message" },
            ooc: { alreadyAnswered: "Answer already stored", oocExchangeGone: "Question removed" },
        } satisfies Pick<
            Language,
            | "resourceReloaded"
            | "resourceRestored"
            | "memoryEditRefused"
            | "chatCreateRefused"
            | "chatChangesRefused"
            | "authorNote"
        > & {
            chatMemos: Pick<Language["chatMemos"], "title">;
            oocToggles: Pick<Language["oocToggles"], "title">;
            openChat: Pick<Language["openChat"], "name">;
            chatLoreOverrides: Pick<Language["chatLoreOverrides"], "title" | "unnamedEntry" | "unnamedFolder">;
            characterVersions: Pick<Language["characterVersions"], "field">;
            recentChats: Pick<Language["recentChats"], "unnamed">;
            recoveryDrafts: Pick<Language["recoveryDrafts"], "appliedNotRemoved" | "appliedNotFiled">;
            refusedData: { recordKinds: Partial<Language["refusedData"]["recordKinds"]> };
            unsavedEditorDrafts: Pick<Language["unsavedEditorDrafts"], "message">;
            ooc: Pick<Language["ooc"], "alreadyAnswered" | "oocExchangeGone">;
        },
        changeLanguage: vi.fn<LanguageModule["changeLanguage"]>(),
    };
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

    const snapshot = await fake.readAllWithChats();
    sync.seedResources(snapshot);
    chat.seedChats(snapshot.chats ?? [], snapshot.chatOrders ?? []);
    // `installBootRecords` also assembles the chats into the chat module.
    bootstrap.installBootRecords(snapshot);
    selection.selectCharacter(null);
    chat.initializeChats();
    fake.requests.length = 0;
    adapters.start(sync);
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

    beforeEach(() => {
        localStorage.clear();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.stubGlobal("location", { reload: vi.fn() });
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        adapters.stopAll();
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
